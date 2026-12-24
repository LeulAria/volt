/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import '../../common/agentAuditSettings.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { IAgentPinnedRulesService } from './agentPinnedRules.js';

export const PIN_RULE_COMMAND_ID = 'volt.agent.pinRule';
export const CLEAR_PINNED_RULES_COMMAND_ID = 'volt.agent.clearPinnedRules';

function activeChat(accessor: ServicesAccessor, sessionId: unknown): string | undefined {
	if (typeof sessionId === 'string' && sessionId) {
		return sessionId;
	}
	const active = accessor.get(IEditorService).activeEditor;
	return active instanceof AgentEditorInput ? active.sessionId : undefined;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: PIN_RULE_COMMAND_ID,
			visibility: 'public',
			title: localize2('voltAgent.pins.pinCommand', "Pin a Rule for This Chat"),
			category: localize2('volt', "Volt"),
			f1: true,
			icon: Codicon.pinned,
		});
	}

	override async run(accessor: ServicesAccessor, sessionId?: unknown, text?: unknown): Promise<void> {
		const chatId = activeChat(accessor, sessionId);
		const pins = accessor.get(IAgentPinnedRulesService);
		const notifications = accessor.get(INotificationService);
		if (!chatId) {
			notifications.info(localize('voltAgent.pins.noChat', "Open a chat to pin a rule for it."));
			return;
		}
		const value = typeof text === 'string' ? text : await accessor.get(IQuickInputService).input({
			title: localize('voltAgent.pins.inputTitle', "Pin a Rule for This Chat"),
			placeHolder: localize('voltAgent.pins.inputPlaceholder', "For example: never touch the migrations folder"),
			prompt: localize('voltAgent.pins.inputPrompt', "The agent gets pinned rules again after its context is compacted, and each turn is checked against them."),
		});
		if (value?.trim() && !pins.add(chatId, value)) {
			notifications.info(localize('voltAgent.pins.already', "That rule is already pinned."));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLEAR_PINNED_RULES_COMMAND_ID,
			visibility: 'public',
			title: localize2('voltAgent.pins.clearCommand', "Unpin All Rules for This Chat"),
			category: localize2('volt', "Volt"),
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor, sessionId?: unknown): void {
		const chatId = activeChat(accessor, sessionId);
		if (chatId) {
			accessor.get(IAgentPinnedRulesService).clear(chatId);
		}
	}
});
