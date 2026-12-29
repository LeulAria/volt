/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { getLayoutMode, isAgentDrawerMode, isAgentSidebarShowing, revealAgentSidePanel } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { AGENT_SIDEBAR_RAIL_CLASS } from '../../../../browser/parts/titlebar/layoutModeStartup.js';
import { setAgentSidebarIconsFolded } from '../sidebar/agentSidebarRail.js';
import { AgentFleetBoardService, IAgentFleetBoardService } from './agentFleetBoardService.js';
import { AgentFleetPage } from './agentFleetPage.js';
import './agentFleetProcessesService.js';
import { AGENT_FLEET_PAGE_EDITOR_ID, AgentFleetPageInput, AgentFleetPageInputSerializer, OPEN_FLEET_COMMAND_ID } from './agentFleetPageInput.js';
import { AgentTicketPageInput } from '../tickets/agentTicketPageInput.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { OPEN_MISSION_CONTROL_COMMAND_ID } from '../home/agentIconColumn.js';
import { IVoltMissionControlService } from '../../../../services/voltAgentServer/common/voltMissionControlService.js';
import { fleetAskSession, guideFleetAskSession } from './fleetAskSession.js';

// Window side only: the board reads this window's chats and answers its requests.
registerSingleton(IAgentFleetBoardService, AgentFleetBoardService, InstantiationType.Delayed);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(AgentFleetPage, AGENT_FLEET_PAGE_EDITOR_ID, localize('voltFleet.editorLabel', "Fleet")),
	[new SyncDescriptor(AgentFleetPageInput)],
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(AgentFleetPageInput.TypeID, AgentFleetPageInputSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_FLEET_COMMAND_ID, visibility: 'public', title: localize2('voltFleet.open', "Show Fleet"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.inbox });
	}
	/** A page in the main panel, like Usage and Pull Requests. */
	override async run(accessor: ServicesAccessor): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const existing = editorService.editors.find((editor): editor is AgentFleetPageInput => editor instanceof AgentFleetPageInput);
		if (existing && editorService.activeEditor === existing) {
			return;
		}
		await editorService.openEditor(existing ?? accessor.get(IInstantiationService).createInstance(AgentFleetPageInput), { pinned: true });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_MISSION_CONTROL_COMMAND_ID, visibility: 'public', title: localize2('voltMissionControl.open', "Show Mission Control"), category: localize2('volt', "Volt"), f1: true });
	}
	/** The agent server's own chat, in the main area. A window that runs its agents itself shows Fleet's Ask chat. */
	override async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		const instantiationService = accessor.get(IInstantiationService);
		const sessionId = await accessor.get(IVoltMissionControlService).session() ?? instantiationService.invokeFunction(inner => {
			const id = fleetAskSession(inner);
			guideFleetAskSession(inner, id, 'agents');
			return id;
		});
		await commandService.executeCommand(OPEN_AGENT_COMMAND_ID, sessionId);
	}
});

/** Set while Fleet is on screen and this hid the left sidebar for it: leaving Fleet brings the sidebar back. */
const FLEET_HID_SIDEBAR_KEY = 'volt.fleet.hidSidebar';
/** The stored mark when the list was folded to its icon column, not hidden. */
const FLEET_FOLDED_TO_ICONS = 'icons';

/**
 * Fleet lists every agent itself, so the left sidebar's chat list beside it would say the same
 * thing twice. While Fleet is the page on screen the list folds to its icon column (the icons
 * stay, to go elsewhere from), or hides when it has no icon column; it comes back with the next
 * page or chat, unless the user had it folded or hidden already.
 * The mark is stored, so a window closed on Fleet still restores the sidebar after a restart.
 */
class AgentFleetSidebarContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAgentFleetSidebar';

	constructor(
		@IEditorService private readonly editorService: IEditorService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this._register(this.editorService.onDidActiveEditorChange(() => {
			// The ticket page switches between one ticket alone and the full page in place: follow it.
			const active = this.editorService.activeEditor;
			this.ticketTarget.value = active instanceof AgentTicketPageInput ? active.onDidChangeTarget(() => this.sync()) : undefined;
			this.sync();
		}));
		this.sync();
	}

	private readonly ticketTarget = this._register(new MutableDisposable());

	private sync(): void {
		// The ticket page lists the tickets on its own left: the chat list beside it folds too. Not when it
		// shows one ticket alone, opened from that ticket's group in the chat list: the list stays.
		const active = this.editorService.activeEditor;
		const onFleet = active instanceof AgentFleetPageInput || (active?.resource?.scheme === Schemas.voltTicket && !(active instanceof AgentTicketPageInput && active.target?.detailOnly));
		// The width the list had when Fleet hid it; 0: Fleet did not hide it.
		const stored = this.storageService.get(FLEET_HID_SIDEBAR_KEY, StorageScope.WORKSPACE);
		const folded = stored === FLEET_FOLDED_TO_ICONS;
		const hidAt = stored === undefined || folded ? 0 : Number(stored) > 0 ? Number(stored) : 1;
		if (onFleet) {
			// The agent layout's chat list (the part on the left there); a narrow window's drawer is already out of the way.
			if (getLayoutMode(this.layoutService) === 'agent' && !isAgentDrawerMode(this.layoutService) && isAgentSidebarShowing(this.layoutService)) {
				if (setAgentSidebarIconsFolded(true)) {
					this.storageService.store(FLEET_HID_SIDEBAR_KEY, FLEET_FOLDED_TO_ICONS, StorageScope.WORKSPACE, StorageTarget.MACHINE);
				} else if (!this.layoutService.mainContainer.classList.contains(AGENT_SIDEBAR_RAIL_CLASS)) {
					// No icon column to fold to. (Already a rail, of icons or projects: it stays.)
					this.storageService.store(FLEET_HID_SIDEBAR_KEY, Math.max(1, this.layoutService.getSize(Parts.AUXILIARYBAR_PART).width), StorageScope.WORKSPACE, StorageTarget.MACHINE);
					this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
				}
			}
			return;
		}
		// No page at all (the window is still restoring, or the last tab just closed): wait for the next one.
		if (folded && this.editorService.activeEditor) {
			this.storageService.remove(FLEET_HID_SIDEBAR_KEY, StorageScope.WORKSPACE);
			// A no-op when the user opened the list out themselves meanwhile.
			setAgentSidebarIconsFolded(false);
			return;
		}
		if (hidAt > 0 && this.editorService.activeEditor) {
			this.storageService.remove(FLEET_HID_SIDEBAR_KEY, StorageScope.WORKSPACE);
			if (getLayoutMode(this.layoutService) === 'agent') {
				revealAgentSidePanel(this.layoutService);
				// A part shown again can come back narrower than it was: give it the width it had.
				const size = this.layoutService.getSize(Parts.AUXILIARYBAR_PART);
				if (hidAt > 1 && size.width !== hidAt) {
					this.layoutService.setSize(Parts.AUXILIARYBAR_PART, { width: hidAt, height: size.height });
				}
			}
		}
	}
}

registerWorkbenchContribution2(AgentFleetSidebarContribution.ID, AgentFleetSidebarContribution, WorkbenchPhase.AfterRestored);
