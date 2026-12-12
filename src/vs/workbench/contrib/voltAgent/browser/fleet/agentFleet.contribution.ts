/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
import { AgentFleetBoardService, IAgentFleetBoardService } from './agentFleetBoardService.js';
import { AgentFleetPage } from './agentFleetPage.js';
import { AGENT_FLEET_PAGE_EDITOR_ID, AgentFleetPageInput, AgentFleetPageInputSerializer, OPEN_FLEET_COMMAND_ID } from './agentFleetPageInput.js';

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
