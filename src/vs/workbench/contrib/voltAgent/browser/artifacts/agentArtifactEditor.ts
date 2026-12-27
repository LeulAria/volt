/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentArtifacts.css';
import { $, addDisposableListener, append, Dimension } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { isMacintosh, isWeb } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { artifactExtension, isPageFile, IVoltArtifact, IVoltArtifactVersion, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { VoltAnnotationsSendButton } from '../chrome/voltAnnotations.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';
import { IAgentArtifactActions } from './agentArtifactActions.js';
import { AgentArtifactComments } from './agentArtifactComments.js';
import { AGENT_ARTIFACT_EDITOR_ID, AgentArtifactInput, IArtifactView } from './agentArtifactInput.js';
import { versionDescription, versionsNewestFirst } from './agentArtifactModel.js';
import { AgentArtifactPreview, ArtifactPreviewMode, hasSourceView, takesComments } from './agentArtifactPreview.js';
import { convertsTo } from './agentOfficeView.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { AgentArtifactMade } from './agentArtifactMade.js';
import { AgentArtifactVersionList, artifactTime } from './agentArtifactVersions.js';

/** Below this width the version list covers too much of the preview. */
const HISTORY_MIN_WIDTH = 520;

/**
 * An artifact in a tab: its preview, a stepper through its versions, and the history beside it.
 * Older versions are read-only and say so; Restore makes one current again as a new version.
 */
export class AgentArtifactEditor extends EditorPane {

	static readonly ID = AGENT_ARTIFACT_EDITOR_ID;

	private root!: HTMLElement;
	private bar!: HTMLElement;
	private historyHost!: HTMLElement;
	private empty!: HTMLElement;
	private preview!: AgentArtifactPreview;
	private versions!: AgentArtifactVersionList;
	private made!: AgentArtifactMade;
	private comments!: AgentArtifactComments;
	/** Select is on: clicking something in the file picks it to comment on. */
	private picking = false;
	private readonly inputStore = this._register(new DisposableStore());
	private readonly barStore = this._register(new MutableDisposable<DisposableStore>());
	/** What the bar shows, so a change elsewhere does not draw it again under the pointer. */
	private barKey: string | undefined;
	private mode: ArtifactPreviewMode = 'preview';

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storage: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IAgentArtifactActions private readonly actions: IAgentArtifactActions,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super(AgentArtifactEditor.ID, group, telemetryService, themeService, storage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.volt-artifact-editor'));
		this.root.tabIndex = -1;
		this.bar = append(this.root, $('.volt-artifact-bar'));
		const main = append(this.root, $('.volt-artifact-main'));
		const stage = append(main, $('.volt-artifact-stage'));
		this.preview = this._register(this.instantiationService.createInstance(AgentArtifactPreview, append(stage, $('.volt-artifact-stage-content')), this.group));
		this.comments = this._register(this.instantiationService.createInstance(AgentArtifactComments, stage, anchor => this.preview.reveal(anchor)));
		this._register(this.preview.onDidSelect(selection => this.comments.select(selection)));
		this._register(this.preview.onDidAsk(selection => this.comments.open(selection)));
		this._register(this.preview.onDidPickPin(number => this.comments.openNumber(number)));
		this._register(this.preview.onDidChangeOffice(() => {
			this.preview.pins(this.comments.pins());
			this.draw();
		}));
		this._register(this.comments.onDidChange(() => {
			this.preview.pins(this.comments.pins());
			this.draw();
		}));
		const side = append(main, $('.volt-artifact-history'));
		append(side, $('.volt-artifact-history-title')).textContent = localize('voltArtifacts.history', "Version History");
		this.historyHost = side;
		this.versions = this._register(this.instantiationService.createInstance(AgentArtifactVersionList, append(side, $('.volt-artifact-history-list'))));
		this.made = this._register(this.instantiationService.createInstance(AgentArtifactMade, append(side, $('.volt-artifact-made'))));
		this._register(this.versions.onDidPick(version => this.pick(version)));
		this.empty = append(this.root, $('.volt-artifact-gone'));
		// Alt+Left and Alt+Right step through the versions, as Back and Forward.
		this._register(addDisposableListener(this.root, 'keydown', e => {
			const event = new StandardKeyboardEvent(e);
			if (event.altKey && !event.ctrlKey && !event.metaKey && (event.keyCode === KeyCode.LeftArrow || event.keyCode === KeyCode.RightArrow)) {
				event.preventDefault();
				event.stopPropagation();
				this.step(event.keyCode === KeyCode.LeftArrow ? -1 : 1);
			}
		}));
	}

	private get artifactInput(): AgentArtifactInput | undefined {
		return this.input instanceof AgentArtifactInput ? this.input : undefined;
	}

	override async setInput(input: AgentArtifactInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		this.inputStore.clear();
		this.mode = 'preview';
		this.barKey = undefined;
		this.setPicking(false);
		this.inputStore.add(input.onDidChangeView(() => this.draw()));
		this.inputStore.add(this.artifacts.onDidChange(() => this.draw()));
		await this.artifacts.whenReady();
		if (!token.isCancellationRequested && this.input === input) {
			this.draw();
		}
	}

	override clearInput(): void {
		this.inputStore.clear();
		this.comments.hide();
		this.preview.clear();
		this.barStore.clear();
		super.clearInput();
	}

	private get historyShown(): boolean {
		// Closed until asked for, in every tab: the file gets the room.
		return this.artifactInput?.view.history ?? false;
	}

	private update(view: IArtifactView): void {
		const input = this.artifactInput;
		if (input) {
			input.view = view;
		}
	}

	/** Shows `version`; the current one is followed as new ones are made. */
	private pick(version: IVoltArtifactVersion): void {
		const input = this.artifactInput;
		if (!input?.artifact) {
			return;
		}
		const versionId = version.id === input.artifact.currentVersionId ? undefined : version.id;
		const { compareWith, history } = input.view;
		this.update({ history, versionId, ...(compareWith && compareWith !== version.id ? { compareWith } : {}) });
	}

	private step(by: -1 | 1): void {
		const input = this.artifactInput;
		const version = input?.version;
		const next = version && input.artifact!.versions[input.artifact!.versions.indexOf(version) + by];
		if (next) {
			this.pick(next);
		}
	}

	private draw(): void {
		const input = this.artifactInput;
		const artifact = input?.artifact;
		const version = input?.version;
		this.root.classList.toggle('gone', !artifact);
		if (!input || !artifact || !version) {
			this.preview.clear();
			this.empty.textContent = localize('voltArtifacts.deleted', "This artifact and its history have been deleted.");
			return;
		}
		const against = input.view.compareWith ? artifact.versions.find(candidate => candidate.id === input.view.compareWith && candidate !== version) : undefined;
		this.root.classList.toggle('older', version.id !== artifact.currentVersionId);
		this.root.classList.toggle('with-history', this.historyShown);
		this.versions.show(artifact, version);
		this.made.show(version);
		this.comments.show(artifact, version);
		this.layoutHistory();
		if (against) {
			// The earlier one on the left, whichever was picked first.
			const [before, after] = against.versionNumber < version.versionNumber ? [against, version] : [version, against];
			this.preview.compare(artifact, before, after);
		} else {
			this.preview.show(artifact, version, hasSourceView(version.fileName) ? this.mode : 'preview');
			this.reveal();
		}
		// After the preview: it says whether the file has an editor open.
		this.drawBar(artifact, version, against);
	}

	/** Goes to the place the tab was opened at, once. */
	private reveal(): void {
		const input = this.artifactInput;
		const at = input?.view.at;
		if (input && at && (this.preview.office?.opened ?? true)) {
			const { at: _, ...view } = input.view;
			this.preview.reveal(at);
			input.view = view;
		}
	}

	private drawBar(artifact: IVoltArtifact, version: IVoltArtifactVersion, against: IVoltArtifactVersion | undefined): void {
		const office = against ? undefined : this.preview.office;
		const batch = this.comments.items().length;
		const key = JSON.stringify([artifact.name, office && [office.editable, office.edited, office.state, office.canUndo, office.canRedo], this.picking, batch > 0, artifact.versions.map(candidate => candidate.id), artifact.currentVersionId, version.id, against?.id, this.mode, this.historyShown]);
		if (key === this.barKey) {
			this.send?.setCount(batch);
			return;
		}
		this.barKey = key;
		const store = this.barStore.value = new DisposableStore();
		this.bar.replaceChildren();
		const older = version.id !== artifact.currentVersionId;
		const index = artifact.versions.indexOf(version);
		const options = versionsNewestFirst(artifact).map(candidate => ({
			id: candidate.id,
			label: candidate.id === artifact.currentVersionId ? localize('voltArtifacts.currentLabel', "{0} (current)", versionLabel(candidate)) : versionLabel(candidate),
			description: `${versionDescription(artifact, candidate)} \u00b7 ${artifactTime(candidate.createdAt)}`,
		}));

		const left = append(this.bar, $('.volt-artifact-bar-left'));
		const stepper = append(left, $('.volt-artifact-stepper'));
		createVoltDropdown(stepper, this.contextViewService, {
			options, value: version.id, width: 320,
			ariaLabel: localize('voltArtifacts.version', "Version"),
			onChange: id => {
				const picked = artifact.versions.find(candidate => candidate.id === id);
				if (picked) {
					this.pick(picked);
				}
			},
		}, store);
		if (against) {
			append(left, $('span.volt-artifact-against')).textContent = localize('voltArtifacts.comparedWith', "compared with");
			createVoltDropdown(left, this.contextViewService, {
				options: options.filter(option => option.id !== version.id), value: against.id, width: 320,
				ariaLabel: localize('voltArtifacts.compareVersion', "Compare with"),
				onChange: id => this.update({ ...this.artifactInput!.view, compareWith: id }),
			}, store);
		} else {
			const what = append(left, $('span.volt-artifact-what'));
			what.textContent = versionDescription(artifact, version);
			setAgentTooltip(what, `${versionDescription(artifact, version)} \u00b7 ${new Date(version.createdAt).toLocaleString()}`);
			if (office?.edited) {
				// While the user edits, whether it is saved matters more than what the version was.
				what.classList.toggle('failed', office.state === 'failed');
				what.textContent = office.state === 'saving' ? localize('voltArtifacts.saving', "Saving...")
					: office.state === 'failed' ? localize('voltArtifacts.notSaved', "Not saved")
						: localize('voltArtifacts.saved', "Saved");
				setAgentTooltip(what, localize('voltArtifacts.savedHint', "Edits go to the file as you make them, and become a version when you press {0}, stop for a while or leave this tab.", isMacintosh ? '\u2318S' : 'Ctrl+S'));
			}
		}

		const right = append(this.bar, $('.volt-artifact-bar-right'));
		if (office?.editable) {
			this.iconButton(right, Codicon.discard, localize('voltArtifacts.undo', "Undo"), store, () => office.undo(false)).disabled = !office.canUndo;
			this.iconButton(right, Codicon.redo, localize('voltArtifacts.redo', "Redo"), store, () => office.undo(true)).disabled = !office.canRedo;
		}
		const converts = !against && !older && office ? convertsTo(version.fileName) : undefined;
		if (office && converts) {
			const convert = store.add(createVoltButton(right, 'primary'));
			convert.label = localize('voltArtifacts.convert', "Edit as .{0}", converts);
			setAgentTooltip(convert.element, localize('voltArtifacts.convertHint', "Saves a copy beside {0} in the current format and opens it. The original stays as it is.", artifact.name));
			store.add(convert.onDidClick(() => void this.actions.convert(artifact, office)));
		}
		if (!against && this.mode === 'preview' && takesComments(version.fileName)) {
			const pick = this.iconButton(right, Codicon.inspect, this.picking ? localize('voltArtifacts.stopSelecting', "Stop Selecting") : localize('voltArtifacts.select', "Select to Comment"), store, () => this.setPicking(!this.picking));
			pick.classList.toggle('on', this.picking);
			pick.setAttribute('aria-pressed', String(this.picking));
			this.send = store.add(this.instantiationService.createInstance(VoltAnnotationsSendButton, right, {
				items: () => this.comments.items(),
				onSend: () => void this.comments.send(),
				onOpen: id => this.comments.openItem(id),
				onRemove: id => this.comments.remove(id),
				onClear: () => this.comments.clear(),
				countLabel: count => count === 1 ? localize('voltArtifacts.oneComment', "1 comment") : localize('voltArtifacts.comments', "{0} comments", count),
				sendHint: localize('voltArtifacts.sendComments', "Send comments to the agent"),
				listHint: localize('voltArtifacts.listComments', "Show Comments"),
			}));
			this.send.setCount(batch);
		}
		if (!against && hasSourceView(version.fileName)) {
			const source = this.mode === 'source';
			const toggle = this.iconButton(right, Codicon.code, source ? localize('voltArtifacts.showPreview', "Show Preview") : localize('voltArtifacts.showSource', "Show Source"), store, () => {
				this.mode = source ? 'preview' : 'source';
				this.draw();
			});
			toggle.classList.toggle('on', source);
			toggle.setAttribute('aria-pressed', String(source));
		}
		if (older && !against) {
			const restore = store.add(createVoltButton(right, 'outline', { supportIcons: true }));
			restore.label = `$(${Codicon.discard.id}) ${localize('voltArtifacts.restore', "Restore")}`;
			setAgentTooltip(restore.element, localize('voltArtifacts.restoreHint', "Make {0} current again, as a new version", versionLabel(version)));
			store.add(restore.onDidClick(async () => {
				if (await this.actions.restore(artifact, version)) {
					this.update({ history: this.artifactInput?.view.history });
				}
			}));
		}
		if (artifact.versions.length > 1) {
			const compare = this.iconButton(right, Codicon.diff, against ? localize('voltArtifacts.stopComparing', "Stop Comparing") : localize('voltArtifacts.compare', "Compare Versions"), store, () => {
				const { versionId, history } = this.artifactInput!.view;
				// An older version is compared with the current one; the current one with the one before it.
				this.update({ versionId, history, ...(against ? {} : { compareWith: older ? artifact.currentVersionId : artifact.versions[index - 1].id }) });
			});
			compare.classList.toggle('on', !!against);
			compare.setAttribute('aria-pressed', String(!!against));
		}
		if (!against) {
			this.drawExport(right, artifact, version, store);
		}
		const history = this.iconButton(right, Codicon.history, localize('voltArtifacts.history', "Version History"), store, () => {
			const shown = !this.historyShown;
			this.update({ ...this.artifactInput!.view, history: shown });
		});
		history.classList.toggle('on', this.historyShown);
		history.setAttribute('aria-pressed', String(this.historyShown));
		const more = this.iconButton(right, Codicon.ellipsis, localize('voltArtifacts.more', "More Actions"), store, () => this.contextMenuService.showContextMenu({
			getAnchor: () => more,
			getActions: () => this.actions.menu(artifact, older ? version : undefined),
		}));
	}

	private send: VoltAnnotationsSendButton | undefined;

	private setPicking(on: boolean): void {
		this.picking = on;
		this.preview.pick(on);
		if (!on) {
			this.comments.hide();
		}
		if (this.artifactInput) {
			this.draw();
		}
	}

	/** Copy (Markdown) or Download, with the other formats the file can be taken in under the arrow. */
	private drawExport(parent: HTMLElement, artifact: IVoltArtifact, version: IVoltArtifactVersion, store: DisposableStore): void {
		const extension = artifactExtension(version.fileName);
		const markdown = extension === 'md' || extension === 'markdown';
		const office = this.preview.office;
		type Way = { readonly id: string; readonly label: string; readonly run: () => unknown };
		const download: Way = { id: 'download', label: markdown ? localize('voltArtifacts.downloadMd', "Download as MD") : localize('voltArtifacts.downloadAs', "Download as {0}", extension.toUpperCase()), run: () => this.actions.download(artifact, version) };
		const ways: Way[] = [download];
		if (markdown) {
			ways.push(
				{ id: 'pdf', label: localize('voltArtifacts.printPdf', "Print as PDF"), run: async () => this.actions.printMarkdown(artifact, version, await this.preview.currentText(artifact, version)) },
				{ id: 'artifact', label: localize('voltArtifacts.saveAsArtifact', "Save as Artifact"), run: async () => this.actions.saveAsArtifact(artifact, await this.preview.currentText(artifact, version)) },
			);
		}
		if (office && office.kind !== 'pdf') {
			ways.push({ id: 'pdf', label: localize('voltArtifacts.exportPdf', "Export as PDF"), run: () => office.export('pdf') });
		}
		if (isPageFile(version.fileName) && !isWeb) {
			ways.push({ id: 'pptx', label: localize('voltArtifacts.exportPowerPoint', "Export as PowerPoint"), run: () => this.actions.exportPowerPoint(artifact) });
		}
		if (office?.kind === 'sheet' && extension !== 'csv') {
			ways.push({ id: 'csv', label: localize('voltArtifacts.exportCsv', "Export Sheet as CSV"), run: () => office.export('csv') });
		}
		if (!markdown && ways.length === 1) {
			this.iconButton(parent, Codicon.desktopDownload, localize('voltArtifacts.menu.download', "Download"), store, download.run);
			return;
		}
		const split = append(parent, $('.volt-artifact-split'));
		if (markdown) {
			const copy = append(split, $('button.main')) as HTMLButtonElement;
			copy.type = 'button';
			copy.textContent = localize('voltArtifacts.copy', "Copy");
			store.add(addDisposableListener(copy, 'click', async () => {
				await this.clipboardService.writeText(await this.preview.currentText(artifact, version));
				copy.textContent = localize('voltArtifacts.copied', "Copied");
				store.add(disposableTimeout(() => copy.textContent = localize('voltArtifacts.copy', "Copy"), 1200));
			}));
		} else {
			const main = append(split, $('button.main')) as HTMLButtonElement;
			main.type = 'button';
			main.appendChild(renderIcon(Codicon.desktopDownload));
			main.setAttribute('aria-label', download.label);
			setAgentTooltip(main, download.label);
			store.add(addDisposableListener(main, 'click', () => void download.run()));
		}
		const more = append(split, $('button.more')) as HTMLButtonElement;
		more.type = 'button';
		more.appendChild(renderIcon(Codicon.chevronDown));
		more.setAttribute('aria-label', localize('voltArtifacts.formats', "Other Formats"));
		more.setAttribute('aria-haspopup', 'menu');
		store.add(addDisposableListener(more, 'click', () => showVoltMenu<Way>(this.contextViewService, {
			anchor: more,
			position: 'below',
			align: 'right',
			gap: 6,
			width: 200,
			ariaLabel: localize('voltArtifacts.formats', "Other Formats"),
			sections: () => [{ id: 'formats', items: ways.map(way => ({ id: way.id, label: way.label, data: way })) }],
			onPick: picked => void picked.data.run(),
		})));
	}

	private iconButton(parent: HTMLElement, icon: ThemeIcon, label: string, store: DisposableStore, run: () => unknown): HTMLButtonElement {
		const button = append(parent, $('button.volt-artifact-icon')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		store.add(addDisposableListener(button, 'click', () => void run()));
		return button;
	}

	override focus(): void {
		super.focus();
		if (this.preview?.office) {
			this.preview.office.focus();
		} else {
			this.root.focus();
		}
	}

	override layout(dimension: Dimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.root.classList.toggle('narrow', dimension.width < HISTORY_MIN_WIDTH);
		this.layoutHistory();
		this.preview.layout();
	}

	private layoutHistory(): void {
		if (this.historyHost.clientHeight) {
			this.versions.layout();
		}
	}
}
