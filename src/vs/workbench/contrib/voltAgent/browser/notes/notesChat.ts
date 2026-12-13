/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../../base/common/uuid.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IAgentDisplayMention } from '../composer/agentMentions.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { IScratchAgentBridge, IScratchAttachment } from '../scratchBoard/scratchAgentBridge.js';
import { openAgentPanel } from '../workspace/agentPanels.js';
import { attachSessionToProject } from '../workspace/agentShell.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

/** A note, or the part of it that is selected, on its way to a chat. */
export interface INoteChatPayload {
	/** Markdown. */
	readonly text: string;
	/** Names the new chat. */
	readonly title: string;
	readonly images: readonly IScratchAttachment[];
}

/** The chat a note sits beside (the note is a tab in that chat's right panel). */
export function chatBesideNote(accessor: ServicesAccessor, element: HTMLElement): AgentEditor | undefined {
	if (!element.closest('.volt-agent-tools-part, .volt-agent-tools-area')) {
		return undefined;
	}
	const pane = accessor.get(IEditorGroupsService).mainPart.activeGroup.activeEditorPane;
	return pane instanceof AgentEditor && pane.input instanceof AgentEditorInput ? pane : undefined;
}

/** The project a note's chats run in: the chat's beside it, else the one the window has selected. */
function projectIdFor(accessor: ServicesAccessor, beside: AgentEditor | undefined): string | undefined {
	const sessionContext = accessor.get(IVoltSessionContextService);
	const binding = beside?.input instanceof AgentEditorInput ? sessionContext.bindingFor(beside.input.sessionId) : undefined;
	if (binding) {
		return sessionContext.getProject(binding.projectId)?.scratch ? undefined : binding.projectId;
	}
	const active = sessionContext.activeProject;
	return active && !active.scratch ? active.id : undefined;
}

/** Starts a new chat with the text as its first message; the note stays on screen. Resolves with the chat's id. */
export function sendNoteToNewChat(accessor: ServicesAccessor, payload: INoteChatPayload, beside: AgentEditor | undefined): Promise<string> {
	return accessor.get(IScratchAgentBridge).send({
		instruction: payload.text,
		context: '',
		attachments: payload.images,
		modelRef: undefined,
		projectId: projectIdFor(accessor, beside),
		title: payload.title,
	});
}

/** Opens a new chat with the text in its composer, not sent: the user adds what they want done. */
export async function openNoteInNewChat(accessor: ServicesAccessor, payload: INoteChatPayload): Promise<void> {
	const editorGroupsService = accessor.get(IEditorGroupsService);
	const sessionContext = accessor.get(IVoltSessionContextService);
	const workspace = accessor.get(IAgentWorkspaceService);
	const history = accessor.get(IAgentHistoryService);
	const instantiationService = accessor.get(IInstantiationService);
	const input = await openAgentPanel(editorGroupsService, instantiationService, undefined);
	const project = sessionContext.activeProject;
	if (project) {
		attachSessionToProject(sessionContext, workspace, history, input.sessionId, project);
	}
	const pane = editorGroupsService.mainPart.activeGroup.activeEditorPane;
	if (pane instanceof AgentEditor && pane.input === input) {
		const mentions: IAgentDisplayMention[] = payload.images.map(image => ({
			kind: 'image',
			label: image.name,
			image: { id: `image-${generateUuid()}`, mime: image.mime, bytes: image.bytes, name: image.name },
		}));
		pane.prefillDraft(payload.text, mentions.length ? mentions : undefined);
	}
}

/** Adds the text under what the chat's composer already holds. */
export function addNoteToChat(pane: AgentEditor, payload: INoteChatPayload): void {
	pane.appendToDraft(payload.text);
}
