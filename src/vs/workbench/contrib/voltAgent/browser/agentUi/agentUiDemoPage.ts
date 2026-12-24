/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentUiDemo.css';
import { $, append, Dimension, getWindow } from '../../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IUiDemo, IUiDemoDriver, UI_DEMOS } from '../../../../services/voltRuntime/common/ui/agentUiDemos.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createVoltDropdown, IVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { IAgentUiService } from './agentUiService.js';
import { AgentUiSurfaceView, createUiSurfaceView } from './agentUiSurfaceView.js';

export const OPEN_UI_DEMOS_COMMAND_ID = 'volt.agentUi.openDemos';
const UI_DEMO_EDITOR_ID = 'workbench.editor.voltAgentUiDemos';
const UI_DEMO_INPUT_ID = 'workbench.input.voltAgentUiDemos';

export class AgentUiDemoInput extends EditorInput {

	static readonly TypeID = UI_DEMO_INPUT_ID;

	readonly resource = URI.from({ scheme: 'volt-ui-demos', path: 'demos' });

	override get typeId(): string {
		return AgentUiDemoInput.TypeID;
	}

	override get editorId(): string | undefined {
		return UI_DEMO_EDITOR_ID;
	}

	private title: string | undefined;

	/** The tab carries the name the agent gave what it is showing ("Disk analysis"). */
	override getName(): string {
		return this.title ?? localize('voltUiDemo.tab', "Live Workspace");
	}

	setTitle(title: string): void {
		if (title && title !== this.title) {
			this.title = title;
			this._onDidChangeLabel.fire();
		}
	}

	override getIcon(): ThemeIcon {
		return Codicon.layout;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof AgentUiDemoInput;
	}
}

class AgentUiDemoInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return true;
	}
	serialize(): string {
		return '{}';
	}
	deserialize(instantiationService: IInstantiationService): EditorInput {
		return instantiationService.createInstance(AgentUiDemoInput);
	}
}

/** A picture the video demo can show as its poster frame, drawn here so no file ships with Volt. */
function drawPoster(win: Window): Promise<Uint8Array | undefined> {
	const canvas = win.document.createElement('canvas');
	canvas.width = 1280;
	canvas.height = 720;
	const context = canvas.getContext('2d');
	if (!context) {
		return Promise.resolve(undefined);
	}
	const sky = context.createLinearGradient(0, 0, 1280, 720);
	sky.addColorStop(0, '#0b1020');
	sky.addColorStop(0.55, '#1b2a55');
	sky.addColorStop(1, '#e0703a');
	context.fillStyle = sky;
	context.fillRect(0, 0, 1280, 720);
	context.fillStyle = 'rgba(255, 214, 150, 0.9)';
	context.beginPath();
	context.arc(930, 470, 90, 0, Math.PI * 2);
	context.fill();
	context.fillStyle = '#0a0d18';
	context.beginPath();
	context.moveTo(0, 720);
	context.lineTo(0, 520);
	context.lineTo(260, 380);
	context.lineTo(470, 540);
	context.lineTo(700, 420);
	context.lineTo(980, 580);
	context.lineTo(1280, 470);
	context.lineTo(1280, 720);
	context.closePath();
	context.fill();
	context.fillStyle = 'rgba(255, 255, 255, 0.94)';
	context.font = '600 64px -apple-system, "Segoe UI", sans-serif';
	context.fillText('Acme Promo', 72, 150);
	context.font = '400 28px -apple-system, "Segoe UI", sans-serif';
	context.fillStyle = 'rgba(255, 255, 255, 0.7)';
	context.fillText('3840 x 2160  \u00b7  00:04', 74, 198);
	return new Promise(resolve => canvas.toBlob(blob => {
		if (!blob) {
			resolve(undefined);
			return;
		}
		void blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), () => resolve(undefined));
	}, 'image/png'));
}

/**
 * Live Workspace: the five demonstration workflows, played in a chat-like column through the same
 * ui_* tool calls an agent makes. The surfaces are the real ones (the service's state, the
 * transcript's views); only the work behind them is simulated.
 */
export class AgentUiDemoPage extends EditorPane {

	static readonly ID = UI_DEMO_EDITOR_ID;

	private scroller!: HTMLElement;
	private heading!: HTMLElement;
	private thread!: HTMLElement;
	private dropdown: IVoltDropdown<string> | undefined;
	private readonly run = this._register(new MutableDisposable<IDisposable>());
	private current = UI_DEMOS[0];
	private runs = 0;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentUiService private readonly ui: IAgentUiService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
	) {
		super(AgentUiDemoPage.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		const root = append(parent, $('.volt-ui-demo'));
		const bar = append(root, $('.volt-ui-demo-bar'));
		const heading = append(bar, $('.volt-ui-demo-heading'));
		this.heading = append(heading, $('h2'));
		append(heading, $('span')).textContent = localize('voltUiDemo.subtitle', "Simulated work, real components. Nothing on this machine is read or changed.");
		const controls = append(bar, $('.volt-ui-demo-controls'));
		this.dropdown = createVoltDropdown(controls, this.contextViewService, {
			options: UI_DEMOS.map(demo => ({ id: demo.id, label: demo.title, description: demo.prompt })),
			value: this.current.id,
			ariaLabel: localize('voltUiDemo.pick', "Workflow"),
			align: 'right',
			width: 340,
			onChange: id => this.start(UI_DEMOS.find(demo => demo.id === id) ?? UI_DEMOS[0]),
		}, this._store);
		const again = this._register(createVoltButton(controls, 'secondary'));
		again.label = localize('voltUiDemo.again', "Run Again");
		this._register(again.onDidClick(() => this.start(this.current)));
		this.scroller = append(root, $('.volt-ui-demo-scroll'));
		this.thread = append(this.scroller, $('.volt-ui-demo-thread'));
		this.start(this.current);
	}

	/** Plays a workflow from the top, as its own short-lived chat. */
	start(demo: IUiDemo): void {
		this.current = demo;
		this.dropdown?.set(demo.id);
		const store = new DisposableStore();
		this.run.value = store;
		this.thread.replaceChildren();
		const chatId = `volt-ui-demo:${demo.id}:${++this.runs}`;
		const source = store.add(new CancellationTokenSource());
		store.add(toDisposable(() => source.cancel()));
		// Views go first, then the chat's surfaces.
		store.add(this.ui.openLocalChat(chatId));
		const views = store.add(new DisposableStore());

		append(this.thread, $('.volt-ui-demo-prompt')).textContent = demo.prompt;
		// The page and its tab are named by the agent: the title it gives the surface it shows.
		const name = (title: string) => {
			this.heading.textContent = title;
			if (this.input instanceof AgentUiDemoInput) {
				this.input.setTitle(title);
			}
		};
		name(demo.title);
		const follow = () => {
			if (this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight < 240) {
				this.scroller.scrollTop = this.scroller.scrollHeight;
			}
		};
		const shown = new Map<string, AgentUiSurfaceView>();
		store.add(this.ui.onDidChange(change => {
			if (change.chatId !== chatId) {
				return;
			}
			if (!shown.has(change.surface)) {
				const view = views.add(createUiSurfaceView(this.instantiationService, chatId, change.surface, { instantiationService: this.instantiationService, sessionId: chatId }));
				shown.set(change.surface, view);
				if (shown.size === 1) {
					name(this.ui.get(chatId, change.surface)?.title || demo.title);
				}
				append(this.thread, $('.volt-agent-block.volt-agent-ui')).appendChild(view.element);
			}
			getWindow(this.scroller).requestAnimationFrame(follow);
		}));

		const win = getWindow(this.scroller);
		const driver: IUiDemoDriver = {
			call: async (name, args) => {
				if (source.token.isCancellationRequested) {
					throw new CancellationError();
				}
				const result = await this.ui.invoke(name, args, { chatId, token: source.token });
				if (source.token.isCancellationRequested) {
					throw new CancellationError();
				}
				if (result.error) {
					throw new Error(`${name}: ${result.error}`);
				}
				return result.text ?? '';
			},
			sleep: ms => new Promise<void>((resolve, reject) => {
				if (source.token.isCancellationRequested) {
					reject(new CancellationError());
					return;
				}
				const handle = win.setTimeout(() => {
					listener.dispose();
					resolve();
				}, ms);
				const listener = source.token.onCancellationRequested(() => {
					win.clearTimeout(handle);
					listener.dispose();
					reject(new CancellationError());
				});
			}),
			say: text => {
				append(this.thread, $('.volt-ui-demo-say')).textContent = text;
				follow();
			},
			asset: async name => {
				try {
					const bytes = await drawPoster(win);
					if (!bytes) {
						return undefined;
					}
					const target = joinPath(this.environmentService.cacheHome, 'volt-ui-demo', name);
					await this.fileService.writeFile(target, VSBuffer.wrap(bytes));
					return target.fsPath;
				} catch (err) {
					this.logService.warn('[volt ui demo] could not write the poster', err);
					return undefined;
				}
			},
		};
		void demo.run(driver).then(undefined, err => {
			if (!isCancellationError(err)) {
				this.logService.warn(`[volt ui demo] ${demo.id} stopped`, err);
				const note = append(this.thread, $('.volt-ui-demo-say.error'));
				note.textContent = err instanceof Error ? err.message : String(err);
			}
		});
	}

	override layout(_dimension: Dimension): void {
		// The page lays itself out with CSS.
	}

	override focus(): void {
		super.focus();
		this.scroller?.focus();
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(AgentUiDemoPage, UI_DEMO_EDITOR_ID, localize('voltUiDemo.editorLabel', "Live Workspace")),
	[new SyncDescriptor(AgentUiDemoInput)],
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(AgentUiDemoInput.TypeID, AgentUiDemoInputSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_UI_DEMOS_COMMAND_ID, visibility: 'public', title: localize2('voltUiDemo.open', "Show Live Workspace Demos"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.layout });
	}
	/** Opens beside the chat, like any tab. An argument names the workflow to play: disk, deploy, tests, video or automation. */
	override async run(accessor: ServicesAccessor, demoId?: string): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const existing = editorService.editors.find((editor): editor is AgentUiDemoInput => editor instanceof AgentUiDemoInput);
		const pane = await editorService.openEditor(existing ?? accessor.get(IInstantiationService).createInstance(AgentUiDemoInput), { pinned: true });
		const demo = typeof demoId === 'string' ? UI_DEMOS.find(item => item.id === demoId) : undefined;
		if (demo && pane instanceof AgentUiDemoPage) {
			pane.start(demo);
		}
	}
});
