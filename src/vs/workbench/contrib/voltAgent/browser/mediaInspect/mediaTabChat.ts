/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { shownAgentChat } from '../editor/agentShownChat.js';
import { agentToolsSessionOnScreen, isAgentToolEditorOpen, isPseudoToolsSession, liveAgentToolsPart, openInAgentTools, openInChatTools, revealAgentToolEditor } from '../workspace/agentSurfaceHost.js';

/**
 * The media tabs (video, Studio) live in a chat's right panel, beside its conversation. These
 * helpers answer the two questions they all ask: which chat owns this tab (what it sends goes
 * there, and its programs run in that chat's sandbox), and how to open another media tab beside
 * the same chat instead of over it.
 */

/** The chat whose tools hold `group`; undefined for a tab in the plain IDE layout or a page's panel. */
export function chatOwningTab(group: IEditorGroup | undefined, editorService: IEditorService): string | undefined {
	if (!group) {
		return undefined;
	}
	const candidates = new Set<string>();
	for (const id of [agentToolsSessionOnScreen(), shownAgentChat()]) {
		if (id) {
			candidates.add(id);
		}
	}
	for (const pane of editorService.visibleEditorPanes) {
		if (pane instanceof AgentEditor) {
			candidates.add(pane.sessionId);
		}
	}
	for (const id of candidates) {
		if (!isPseudoToolsSession(id) && liveAgentToolsPart(id)?.groups.some(candidate => candidate.id === group.id)) {
			return id;
		}
	}
	return undefined;
}

/** The chat pane to hand a reference to: the tab's own chat when it is on screen, else the chat shown. */
export function chatPaneForTab(group: IEditorGroup | undefined, editorService: IEditorService): AgentEditor | undefined {
	const panes = editorService.visibleEditorPanes.filter(pane => pane instanceof AgentEditor) as unknown as AgentEditor[];
	const owner = chatOwningTab(group, editorService);
	const shown = shownAgentChat();
	return panes.find(pane => pane.sessionId === owner) ?? panes.find(pane => pane.sessionId === shown) ?? panes[0];
}

/**
 * Opens a media tab beside a chat, never over it: in `chatId`'s tools when given (on screen, or as
 * a background tab of that chat), else in the tools of the chat on screen; only a window with no
 * chat (the IDE layout) gets it as a normal editor. A tab already open in some chat's tools is
 * shown where it is.
 */
export async function openMediaTab(editorService: IEditorService, input: EditorInput, editorId: string, chatId: string | undefined, options?: IEditorOptions): Promise<IEditorPane | undefined> {
	const resource: URI | undefined = input.resource;
	// Only a tab that is really open is shown where it is: revealAgentToolEditor also answers true
	// when all it did was open an empty panel.
	if (isAgentToolEditorOpen(input) && revealAgentToolEditor(input)) {
		return editorService.visibleEditorPanes.find(pane => pane.input?.resource?.toString() === resource?.toString());
	}
	const opened = (chatId && !isPseudoToolsSession(chatId) ? openInChatTools(input, chatId, { pinned: true, ...options }) : undefined) ?? openInAgentTools(input, chatId, { pinned: true, ...options });
	if (opened) {
		return opened;
	}
	return resource
		? editorService.openEditor({ resource, options: { override: editorId, pinned: true, ...options } })
		: editorService.openEditor(input, { pinned: true, ...options });
}
