/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { CONFIRM_DESTRUCTIVE_SETTING } from '../../../services/voltRuntime/common/audit/sideEffects.js';

/** The card under a finished reply: its claims against what it did, what cannot be undone, rules it broke. */
export const AGENT_TURN_AUDIT_SETTING = 'volt.agent.audit.turnAudit';

/** Standing rules stated in a prompt ("never touch the lockfile") are pinned to the chat as they are sent. */
export const AGENT_PIN_RULES_SETTING = 'volt.agent.audit.pinRules';

/** Destructive commands (force push, deletes outside the project, dropped tables) ask first in every access mode. */
export const AGENT_CONFIRM_DESTRUCTIVE_SETTING = CONFIRM_DESTRUCTIVE_SETTING;

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	id: 'volt.agent.audit',
	title: localize('voltAgent.auditConfigTitle', "Agent Audit"),
	type: 'object',
	properties: {
		[AGENT_TURN_AUDIT_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.audit.turnAudit', "Show an audit under each finished reply: every claim in the answer (\"tests pass\", \"committed\") with the command that proves it or \"no evidence\", what the turn did that a checkpoint cannot undo (pushes, deploys, deletes outside the project), and pinned rules it broke."),
		},
		[AGENT_PIN_RULES_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.audit.pinRules', "Pin standing rules you state in a chat (\"never touch the migrations folder\", \"always use pnpm\"). Pinned rules show above the composer, are sent to the agent again after its context is compacted, and each turn is checked against them. Off: rules are pinned only when you add them yourself."),
		},
		[AGENT_CONFIRM_DESTRUCTIVE_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.audit.confirmDestructive', "Ask before an agent runs a command that destroys something Volt cannot bring back (a force push, a delete outside the project, dropping database data, destroying cloud resources), in every access mode including Full Access. \"Always\" is not offered for these."),
		},
	},
});
