/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './agentOfficeTools.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { openAgentPanel } from '../workspace/agentPanels.js';
import { agentToolsSessionOnScreen } from '../workspace/agentSurfaceHost.js';
import { setArtifactChatPrompter } from './agentArtifactComments.js';
import { AgentArtifactEditor } from './agentArtifactEditor.js';
import { AGENT_ARTIFACT_EDITOR_ID, AgentArtifactInput, AgentArtifactInputSerializer } from './agentArtifactInput.js';
import { VOLT_ARTIFACTS_ENABLED_SETTING } from './agentArtifactTracker.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'volt.artifacts',
	title: localize('voltArtifacts', "Volt Artifacts"),
	type: 'object',
	properties: {
		[VOLT_ARTIFACTS_ENABLED_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('voltArtifacts.enabled', "Keep every version of the documents, sheets, slides, images, videos and audio agents produce, and list them under each chat. Versions are stored in Volt's own data folder; the project is not changed."),
		},
	},
});

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(AgentArtifactEditor, AGENT_ARTIFACT_EDITOR_ID, localize('voltArtifacts.editor', "Artifact")),
	[new SyncDescriptor(AgentArtifactInput)]
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(AgentArtifactInput.ID, AgentArtifactInputSerializer);

/** Comments on artifacts go to their chat's own editor, opened if it is not on screen. */
class ArtifactChatContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltArtifactChat';

	constructor(
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(setArtifactChatPrompter(async (chat, text, display) => {
			const sessionId = chat ?? agentToolsSessionOnScreen();
			if (!sessionId) {
				return false;
			}
			const find = (): AgentEditor | undefined => {
				for (const pane of editorService.visibleEditorPanes) {
					if (pane instanceof AgentEditor && pane.sessionId === sessionId) {
						return pane;
					}
				}
				return undefined;
			};
			let editor = find();
			if (!editor) {
				await openAgentPanel(editorGroupsService, instantiationService, sessionId, { preserveFocus: true });
				editor = find();
			}
			editor?.submitPrompt(text, { text: display.text, mentions: display.mentions });
			return !!editor;
		}));
	}
}

registerWorkbenchContribution2(ArtifactChatContribution.ID, ArtifactChatContribution, WorkbenchPhase.AfterRestored);
