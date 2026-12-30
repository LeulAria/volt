/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceCancellation } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import Severity from '../../../../../base/common/severity.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IQuickInputService, IQuickPick, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { providerFamilyLabel } from '../../../../services/voltRuntime/browser/providers/providerBrands.js';
import { IAgentRuntimeService, OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../../services/voltRuntime/common/runtime.js';
import { buildRunScriptPrompt, cleanRunFolder, ICustomRunScript, IKnownRunScript, parseRunScriptAnswer, RUN_SCRIPT_SYSTEM_PROMPT, searchRunEntries } from '../../common/agentRunScripts.js';

const GENERATE_TIMEOUT_MS = 90_000;
/** Project scripts offered as a starting point under the command. */
const MAX_SUGGESTIONS = 40;
/** A longer command is also written out under the input, where it wraps. */
const LONG_COMMAND_CHARS = 72;

export interface IRunStepsHost {
	/** The project's name. */
	readonly name: string;
	scripts(): readonly IKnownRunScript[];
	/** Settles once the scripts are read. */
	ready(): Promise<void>;
	folderExists(folder: string): Promise<boolean>;
	/** The model that writes commands unless another is picked here. */
	modelRef(): string | undefined;
	save(script: ICustomRunScript): void;
	run(script: ICustomRunScript): Promise<void>;
	/** Back to the Run popup. */
	back(): void;
}

interface IStepItem<T> extends IQuickPickItem {
	readonly value: T;
}

type StepRow<T> = IStepItem<T> | IQuickPickSeparator;

/** What a step ends with: a picked row, the back button, or nothing (Escape). */
type StepResult<T> = { readonly value: T; readonly text: string } | 'back' | undefined;

interface IStepOptions<T> {
	readonly title: string;
	readonly step?: number;
	readonly totalSteps?: number;
	readonly placeholder: string;
	readonly text?: string;
	/** The rows for what is typed. */
	rows(text: string): StepRow<T>[];
	/** Why a row cannot be taken, shown under the input; undefined when it can. */
	validate?(value: T): Promise<string | undefined>;
}

interface IDraft {
	readonly id?: string;
	readonly name?: string;
	readonly command?: string;
	readonly folder?: string;
}

const icon = (codicon: { readonly id: string }, label: string) => `$(${codicon.id}) ${label}`;

/**
 * Add Execution and Generate with AI: steps in the quick input, as Git: Clone and Git: Add Remote
 * take theirs. One line to type in, what fits under it, a back arrow and the step's number above.
 */
export class AgentRunSteps {

	/** The model picked in Generate with AI, for as long as the window lives. */
	private static pickedModel: string | undefined;

	constructor(
		private readonly host: IRunStepsHost,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@ICommandService private readonly commandService: ICommandService,
	) { }

	//#region Add Execution

	/** Command, folder, name. `draft` fills them in: an execution being edited, or what AI wrote. */
	async add(draft: IDraft = {}): Promise<void> {
		const title = draft.id ? localize('agentRun.editTitle', "Edit Execution") : localize('agentRun.addExecution', "Add Execution");
		let command = draft.command ?? '';
		let folder = draft.folder ?? '';
		let name = draft.name;
		let step = 1;
		while (step <= 3) {
			if (step === 1) {
				const result = await this.step<IKnownRunScript | string | undefined>({
					title, step, totalSteps: 3, text: command,
					placeholder: localize('agentRun.commandStep', "Type a command, or pick a script to start from"),
					rows: text => this.commandRows(text),
				});
				if (result === 'back') {
					return this.host.back();
				}
				if (!result) {
					return;
				}
				if (result.value === undefined) {
					return this.generate(result.text);
				}
				if (typeof result.value === 'string') {
					command = result.value;
					step = 2;
				} else {
					({ command, folder, name } = result.value);
					step = 3;
				}
			} else if (step === 2) {
				const result = await this.step<string>({
					title, step, totalSteps: 3,
					placeholder: localize('agentRun.folderStep', "Select the folder it runs in, or type a path"),
					rows: text => this.folderRows(text, folder),
					validate: async value => await this.host.folderExists(value) ? undefined : localize('agentRun.noFolder', "{0} is not a folder in {1}.", value, this.host.name),
				});
				if (!result) {
					return;
				}
				if (result !== 'back') {
					folder = result.value;
				}
				step = result === 'back' ? 1 : 3;
			} else {
				const result = await this.step<boolean>({
					title, step, totalSteps: 3, text: name ?? suggestedName(command),
					placeholder: localize('agentRun.nameStep', "Name it"),
					rows: () => [
						{ value: true, label: icon(Codicon.play, localize('agentRun.saveAndRun', "Save and Run")), description: where(command, folder), tooltip: command },
						{ value: false, label: icon(Codicon.save, localize('agentRun.save', "Save")), description: localize('agentRun.saveDesc', "Keep it in My Executions") },
					],
				});
				if (!result) {
					return;
				}
				if (result === 'back') {
					step = 2;
					continue;
				}
				this.finish({ id: draft.id, name: result.text, command, folder }, result.value);
				return;
			}
		}
	}

	private commandRows(text: string): StepRow<IKnownRunScript | string | undefined>[] {
		const typed = text.trim();
		const rows: StepRow<IKnownRunScript | string | undefined>[] = [];
		if (typed) {
			rows.push({ value: typed, label: icon(Codicon.terminal, typed), description: localize('agentRun.useCommand', "Use this command"), tooltip: typed });
		}
		rows.push({ value: undefined, label: icon(Codicon.robot, localize('agentRun.generate', "Generate with AI")), description: typed ? localize('agentRun.generateFrom', "Write the command for \"{0}\"", typed) : localize('agentRun.generateDesc', "Describe it and let the model write the command") });
		const scripts = this.host.scripts();
		const known = (typed ? searchRunEntries(scripts.map(script => ({ label: script.name, detail: `${script.command} ${script.detail}`, source: script.folder, script })), typed, MAX_SUGGESTIONS).map(entry => entry.script) : scripts.slice(0, MAX_SUGGESTIONS));
		if (known.length) {
			rows.push({ type: 'separator', label: localize('agentRun.projectScripts', "project scripts") });
			rows.push(...known.map(script => ({ value: script, label: icon(Codicon.play, script.name), description: where(script.command, script.folder), tooltip: script.detail })));
		}
		return rows;
	}

	private folderRows(text: string, current: string): StepRow<string>[] {
		const typed = cleanRunFolder(text);
		const folders = [...new Set(this.host.scripts().map(script => script.folder).filter(folder => folder && folder !== current))];
		const matching = typed ? folders.filter(folder => folder.toLowerCase().includes(typed.toLowerCase())) : folders;
		const row = (folder: string, description?: string): IStepItem<string> => ({ value: folder, label: icon(folder ? Codicon.folder : Codicon.rootFolder, folder || this.host.name), description });
		const rows: StepRow<string>[] = [];
		if (typed && !matching.includes(typed)) {
			rows.push(row(typed, localize('agentRun.useFolder', "Use this folder")));
		}
		if (!typed) {
			if (current) {
				rows.push(row(current, localize('agentRun.currentFolder', "Current")));
			}
			rows.push(row('', localize('agentRun.projectFolder', "Project folder")));
		}
		if (matching.length) {
			rows.push({ type: 'separator', label: localize('agentRun.scriptFolders', "folders with scripts") }, ...matching.map(folder => row(folder)));
		}
		return rows;
	}

	private finish(draft: Required<Omit<IDraft, 'id'>> & { readonly id?: string }, run: boolean): void {
		const script: ICustomRunScript = { id: draft.id ?? generateUuid(), name: draft.name.trim() || suggestedName(draft.command), command: draft.command, ...(draft.folder ? { folder: draft.folder } : {}) };
		this.host.save(script);
		if (run) {
			void this.host.run(script);
		} else {
			this.host.back();
		}
	}

	/** One step: resolves once a row is taken, with Back, or on Escape. */
	private async step<T>(options: IStepOptions<T>): Promise<StepResult<T>> {
		const store = new DisposableStore();
		const pick = store.add(this.quickInputService.createQuickPick<IStepItem<T>>({ useSeparators: true }));
		const done = new DeferredPromise<StepResult<T>>();
		setUp(pick, options.title, this.quickInputService.backButton);
		pick.step = options.step;
		pick.totalSteps = options.totalSteps;
		pick.placeholder = options.placeholder;
		const show = () => { pick.items = shown(options.rows(pick.value)); };
		pick.value = options.text ?? '';
		if (options.text) {
			pick.valueSelection = [0, options.text.length];
		}
		show();
		store.add(pick.onDidChangeValue(() => {
			pick.validationMessage = undefined;
			show();
		}));
		store.add(pick.onDidTriggerButton(() => done.complete('back')));
		store.add(pick.onDidHide(() => done.complete(undefined)));
		store.add(pick.onDidAccept(async () => {
			const item = pick.selectedItems[0] ?? pick.activeItems[0];
			if (!item) {
				return;
			}
			const text = pick.value;
			const problem = await options.validate?.(item.value);
			if (problem) {
				pick.severity = Severity.Error;
				pick.validationMessage = problem;
				return;
			}
			void done.complete({ value: item.value, text });
		}));
		pick.show();
		// Opened before the project's scripts are in: they join the rows, on the row picked so far.
		pick.busy = true;
		void this.host.ready().then(() => {
			if (!store.isDisposed) {
				const at = pick.items.filter(row => row.type !== 'separator').indexOf(pick.activeItems[0]);
				pick.busy = false;
				show();
				const active = pick.items.filter((row): row is IStepItem<T> => row.type !== 'separator')[at];
				pick.activeItems = active ? [active] : pick.activeItems;
			}
		});
		try {
			return await done.p;
		} finally {
			// The next step takes the window over in the same frame, so it neither closes nor moves.
			setTimeout(() => store.dispose(), 0);
		}
	}

	//#endregion

	//#region Generate with AI

	/** A request, then the command the model wrote for it: run it, keep it, change it or ask again. `now` writes for `request` at once. */
	async generate(request = '', now = true): Promise<void> {
		type Action = 'write' | 'model' | 'setup' | 'stop' | 'saveAndRun' | 'runOnce' | 'save' | 'edit' | { readonly example: string };
		const store = new DisposableStore();
		const pick = store.add(this.quickInputService.createQuickPick<IStepItem<Action>>({ useSeparators: true }));
		setUp(pick, localize('agentRun.generate', "Generate with AI"), this.quickInputService.backButton);
		pick.placeholder = localize('agentRun.describeStep', "Describe what to run");
		let writing: CancellationTokenSource | undefined;
		let written: { readonly name: string; readonly command: string; readonly folder: string } | undefined;
		const say = (text: string | undefined, severity = Severity.Ignore) => {
			pick.severity = severity;
			pick.validationMessage = text;
		};
		const modelRow = (): StepRow<Action>[] => {
			const label = this.modelLabel();
			return [
				{ type: 'separator', label: localize('agentRun.model', "model") },
				label
					? { value: 'model', label: icon(Codicon.settings, label), description: localize('agentRun.changeModel', "Change the model") }
					: { value: 'setup', label: icon(Codicon.gear, localize('agentRun.setUpModel', "Set Up a Model")), description: localize('agentRun.setUpModelDesc', "Opens Volt Settings") },
			];
		};
		const show = () => {
			const text = pick.value.trim();
			if (writing) {
				pick.items = shown<Action>([{ value: 'stop', label: icon(Codicon.debugStop, localize('agentRun.stop', "Stop")), description: localize('agentRun.writing', "{0} is writing the command", this.modelLabel() ?? '') }]);
			} else if (written) {
				pick.items = shown<Action>([
					{ value: 'saveAndRun', label: icon(Codicon.play, localize('agentRun.saveAndRun', "Save and Run")), description: written.name, detail: where(written.command, written.folder), tooltip: written.command },
					{ value: 'runOnce', label: icon(Codicon.terminal, localize('agentRun.runOnce', "Run Once")), description: localize('agentRun.runOnceDesc', "Without keeping it") },
					{ value: 'save', label: icon(Codicon.save, localize('agentRun.save', "Save")), description: localize('agentRun.saveDesc', "Keep it in My Executions") },
					{ value: 'edit', label: icon(Codicon.edit, localize('agentRun.editCommand', "Edit Command")), description: localize('agentRun.editCommandDesc', "Change the command, folder or name") },
					{ type: 'separator' },
					{ value: 'write', label: icon(Codicon.refresh, localize('agentRun.generateAgain', "Generate Again")), description: localize('agentRun.generateAgainDesc', "Or change the description above") },
				]);
			} else if (text) {
				pick.items = shown<Action>([{ value: 'write', label: icon(Codicon.robot, localize('agentRun.write', "Generate")), description: localize('agentRun.writeDesc', "Write the command for \"{0}\"", text) }, ...modelRow()]);
			} else {
				const example = (codicon: { readonly id: string }, label: string): IStepItem<Action> => ({ value: { example: label }, label: icon(codicon, label) });
				pick.items = shown<Action>([
					{ type: 'separator', label: localize('agentRun.examples', "examples") },
					example(Codicon.play, localize('agentRun.exampleDev', "Start the development server")),
					example(Codicon.beaker, localize('agentRun.exampleTest', "Run the unit tests and watch for changes")),
					example(Codicon.package, localize('agentRun.exampleBuild', "Install dependencies, then build for production")),
					...modelRow(),
				]);
			}
		};
		const stop = () => {
			writing?.dispose(true);
			writing = undefined;
			pick.busy = false;
		};
		store.add({ dispose: stop });
		const write = async () => {
			const text = pick.value.trim();
			const ref = this.model();
			if (!text || !ref) {
				return;
			}
			stop();
			const source = writing = new CancellationTokenSource();
			written = undefined;
			say(undefined);
			pick.busy = true;
			show();
			let answer: string | undefined;
			try {
				await this.host.ready();
				answer = await raceCancellation(this.runtime.generateText(buildRunScriptPrompt({
					request: text,
					project: this.host.name,
					system: isMacintosh ? 'macOS' : isWindows ? 'Windows' : 'Linux',
					scripts: this.host.scripts(),
				}), { ref, systemPrompt: RUN_SCRIPT_SYSTEM_PROMPT, timeoutMs: GENERATE_TIMEOUT_MS }), source.token);
			} catch {
				// Said below, like an empty answer.
			}
			if (writing !== source) {
				return;
			}
			stop();
			const parsed = answer ? parseRunScriptAnswer(answer) : undefined;
			if (!parsed || 'error' in parsed) {
				say(parsed ? parsed.error : answer
					? localize('agentRun.badAnswer', "The answer was not a command. Describe it another way.")
					: localize('agentRun.noAnswer', "{0} did not answer. Try again, or change the model.", this.modelLabel() ?? ''), Severity.Error);
			} else {
				written = parsed;
				if (parsed.command.length > LONG_COMMAND_CHARS) {
					say(parsed.command);
				}
			}
			show();
		};

		pick.value = request;
		show();
		store.add(pick.onDidChangeValue(() => {
			stop();
			written = undefined;
			say(undefined);
			show();
		}));
		const done = new DeferredPromise<(() => unknown) | undefined>();
		store.add(pick.onDidTriggerButton(() => done.complete(() => this.host.back())));
		store.add(pick.onDidHide(() => done.complete(undefined)));
		store.add(pick.onDidAccept(() => {
			const action = (pick.selectedItems[0] ?? pick.activeItems[0])?.value;
			const command = written;
			if (typeof action === 'object') {
				pick.value = action.example;
				void write();
			} else if (action === 'write') {
				void write();
			} else if (action === 'stop') {
				stop();
				show();
			} else if (action === 'model') {
				const text = pick.value;
				void done.complete(async () => { if (await this.pickModel()) { await this.generate(text, false); } });
			} else if (action === 'setup') {
				pick.hide();
				void this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID);
			} else if (command && action === 'runOnce') {
				pick.hide();
				void this.host.run({ id: generateUuid(), ...command });
			} else if (command && action === 'edit') {
				void done.complete(() => this.add(command));
			} else if (command && action) {
				if (action === 'saveAndRun') {
					pick.hide();
				}
				void done.complete(undefined);
				this.finish(command, action === 'saveAndRun');
			}
		}));
		pick.show();
		if (request && now) {
			void write();
		}
		const next = await done.p;
		next?.();
		store.dispose();
	}

	private model(): string | undefined {
		const picked = AgentRunSteps.pickedModel;
		return picked && this.runtime.resolveCatalogItem(picked)?.enabled ? picked : this.host.modelRef();
	}

	private modelLabel(): string | undefined {
		const ref = this.model();
		return ref ? this.runtime.resolveCatalogItem(ref)?.label : undefined;
	}

	/** True once a model is picked or Back is pressed: the request comes back up. */
	private async pickModel(): Promise<boolean> {
		const current = this.model();
		const items = this.runtime.listCatalog().filter(item => item.enabled);
		const families = new Map<string, typeof items>();
		for (const item of items) {
			const family = item.qualifier?.trim() || providerFamilyLabel(item.providerId);
			families.set(family, [...families.get(family) ?? [], item]);
		}
		const result = await this.step<string>({
			title: localize('agentRun.generate', "Generate with AI"),
			placeholder: localize('agentRun.modelStep', "Select the model that writes the command"),
			rows: text => [...families].flatMap(([family, models]) => {
				const matching = models.filter(model => `${model.label} ${family}`.toLowerCase().includes(text.trim().toLowerCase()));
				return matching.length ? [
					{ type: 'separator' as const, label: family },
					...matching.map(model => ({ value: model.ref, label: model.label, description: model.ref === current ? localize('agentRun.currentModel', "Current") : undefined })),
				] : [];
			}),
		});
		if (result && result !== 'back') {
			AgentRunSteps.pickedModel = result.value;
		}
		return !!result;
	}

	//#endregion
}

function setUp<T>(pick: IQuickPick<IStepItem<T>, { useSeparators: true }>, title: string, back: IQuickInputService['backButton']): void {
	pick.title = title;
	pick.buttons = [back];
	// Looking something up in another app does not lose what is typed.
	pick.ignoreFocusOut = true;
	// The rows are picked for what is typed here, not filtered by the quick pick.
	pick.matchOnLabel = false;
	pick.sortByLabel = false;
}

function shown<T>(rows: StepRow<T>[]): StepRow<T>[] {
	return rows.map(row => row.type === 'separator' ? row : { ...row, alwaysShow: true });
}

/** `npm run dev`, then the folder when it is not the project's. */
function where(command: string, folder: string): string {
	return folder ? `${command}  ${String.fromCharCode(0xB7)}  ${folder}` : command;
}

/** A first name for a command: what it runs, without the package manager. */
function suggestedName(command: string): string {
	return command.replace(/^(npm|pnpm|yarn|bun)(\s+run)?\s+/, '').slice(0, 40).trim();
}
