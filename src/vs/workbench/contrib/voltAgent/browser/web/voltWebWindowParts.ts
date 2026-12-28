/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a desktop window gets from Electron and a browser tab does itself: images on the clipboard,
// diagnostics, the language servers' budget, the window's last screen for the next start, and reloading when the code changed
// (development).

// The tab's scope (Open in New Window), which the snapshot below is kept by.
import './voltWebWindows.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IVoltDiagnosticsService } from '../../../../../platform/voltDiagnostics/common/voltDiagnostics.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../../services/environment/browser/environmentService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { ITimerService } from '../../../../services/timer/browser/timerService.js';
import { IAgentServerClientService } from '../../../../services/voltAgentServer/common/agentServerClient.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IVoltCodeIndexService } from '../../../../../platform/voltCodeIndex/common/voltCodeIndex.js';
import { LspBudgetController } from '../../../../services/voltRuntime/browser/lspBudgetController.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { VoltDiagnosticsWindow } from '../../../voltDiagnostics/browser/voltDiagnosticsWindow.js';
import { IVoltImageClipboardService } from '../../common/voltImageClipboard.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { saveWebWindowSnapshot } from '../../../../../platform/voltWindowSnapshot/browser/webWindowSnapshot.js';
import { voltWindowSnapshotKey } from '../../../../../platform/voltWindowSnapshot/common/windowSnapshot.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IVoltWindowScopeService } from '../../../../services/voltWindowScope/common/voltWindowScope.js';
import { AgentWindowSnapshot } from '../window/agentWindowSnapshot.js';

//#region Images on the clipboard

/**
 * Copy Image, the scratch board's and the image viewer's: the browser's own clipboard takes a PNG
 * (the desktop writes it in its main process). Pasting an image into the composer reads the paste
 * event's files, as on the desktop.
 */
class WebImageClipboardService implements IVoltImageClipboardService {
	declare readonly _serviceBrand: undefined;

	async writePng(png: VSBuffer): Promise<void> {
		const win = mainWindow as Window & typeof globalThis;
		if (typeof win.ClipboardItem !== 'function' || typeof win.navigator.clipboard?.write !== 'function') {
			throw new Error('This browser cannot put an image on the clipboard.');
		}
		await win.navigator.clipboard.write([new win.ClipboardItem({ 'image/png': new Blob([png.buffer as Uint8Array<ArrayBuffer>], { type: 'image/png' }) })]);
	}
}

registerSingleton(IVoltImageClipboardService, WebImageClipboardService, InstantiationType.Delayed);

//#endregion

//#region Diagnostics

/** The tab's id in its spans and stall reports: the desktop's window ids are small, these are not. */
function tabId(): number {
	return 100_000 + Math.floor(Math.random() * 900_000);
}

/** As a desktop window: spans for agent turns and startup, and stalls, sent to the agent server, which exports them. */
class WebDiagnosticsContribution extends VoltDiagnosticsWindow {
	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IVoltDiagnosticsService diagnostics: IVoltDiagnosticsService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
		@IAgentOrchestratorService orchestrator: IAgentOrchestratorService,
		@ITimerService timerService: ITimerService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@ICommandService commandService: ICommandService,
		@ILogService logService: ILogService,
	) {
		super(tabId(), configurationService, diagnostics, runtime, orchestrator, timerService, lifecycleService, layoutService, commandService, logService);
	}
}

registerWorkbenchContribution2(WebDiagnosticsContribution.ID, WebDiagnosticsContribution, WorkbenchPhase.AfterRestored);

//#endregion

//#region Language servers

/**
 * Settings > Code Intelligence > LSP, as a desktop window: each tab is a workbench whose extension host (tsserver,
 * rust-analyzer...) runs on the computer, so a tab left in the background outside the budget stops its language
 * servers until it is back in front. The agent server ranks the tabs. Every tab counts as local: its project is on
 * the computer whose server the tab is open on.
 */
class WebLspBudgetController extends LspBudgetController {
	constructor(
		@IVoltCodeIndexService codeIndex: IVoltCodeIndexService,
		@IHostService hostService: IHostService,
		@IExtensionService extensionService: IExtensionService,
		@IConfigurationService configurationService: IConfigurationService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService logService: ILogService,
	) {
		super({ windowId: tabId(), remote: false }, codeIndex, hostService, extensionService, configurationService, runtime, lifecycleService, logService);
	}
}

registerWorkbenchContribution2(LspBudgetController.ID, WebLspBudgetController, WorkbenchPhase.Eventually);

//#endregion

//#region Window snapshot

/**
 * The tab's last screen, kept in the browser's own storage and painted by the next load before
 * the workbench starts (code/browser/workbench/workbench.ts), as the desktop paints a window's.
 */
class WebWindowSnapshotContribution extends AgentWindowSnapshot {

	protected readonly key: string;
	// The browser's storage is written at once.
	protected override readonly storesLater = false;

	constructor(
		@IVoltWindowScopeService private readonly windowScope: IVoltWindowScopeService,
		@IWorkspaceContextService contextService: IWorkspaceContextService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IEditorService editorService: IEditorService,
		@IThemeService themeService: IThemeService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IHostService hostService: IHostService,
		@ILogService logService: ILogService,
	) {
		super(layoutService, editorService, themeService, lifecycleService, hostService, logService);
		this.key = voltWindowSnapshotKey({ voltWindowScope: windowScope.scope, workspace: { id: contextService.getWorkspace().id } });
	}

	protected async store(_key: string, snapshot: string | undefined): Promise<void> {
		saveWebWindowSnapshot(mainWindow, this.windowScope.scope, snapshot);
	}
}

registerWorkbenchContribution2(WebWindowSnapshotContribution.ID, WebWindowSnapshotContribution, WorkbenchPhase.BlockRestore);

//#endregion

//#region Dev reload

/**
 * Tells a restarted agent server from a connection that came back. A welcome says `newEpoch` for
 * this page's first connection and for a server that restarted; only the second is a restart.
 */
export class ServerRestartDetector {

	/** `connected`: the page's first connection was welcomed already. */
	constructor(private connected: boolean) { }

	didWelcome(welcome: { readonly newEpoch: boolean }): boolean {
		const restarted = this.connected && welcome.newEpoch;
		this.connected = true;
		return restarted;
	}
}

/**
 * Development only: the agent server restarts when `out/` changes (it exits with 75 and comes
 * back with the new code). The page it serves is then the old code: it reloads, as the desktop's
 * dev window applies the change.
 */
class WebDevReloadContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltWebDevReload';

	constructor(
		@IAgentServerClientService client: IAgentServerClientService,
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@ILogService logService: ILogService,
	) {
		super();
		if (environmentService.isBuilt) {
			return;
		}
		const detector = new ServerRestartDetector(client.isReady);
		this._register(client.connection.onDidWelcome(welcome => {
			if (detector.didWelcome(welcome)) {
				logService.info('[volt] the agent server restarted with new code: reloading the page');
				mainWindow.location.reload();
			}
		}));
	}
}

registerWorkbenchContribution2(WebDevReloadContribution.ID, WebDevReloadContribution, WorkbenchPhase.AfterRestored);

//#endregion
