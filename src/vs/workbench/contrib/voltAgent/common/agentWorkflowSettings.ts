/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { CHAT_BUDGET_USD_SETTING } from '../../../services/voltRuntime/common/audit/chatBudget.js';
import { COMPACT_CHIP_THRESHOLD_SETTING, COMPACT_OLD_THREADS_SETTING } from '../../../services/voltRuntime/common/compaction.js';
import { HANDOFF_BUDGET_PERCENT_SETTING, HANDOFF_DEFAULT_MAX_TOKENS, HANDOFF_DEFAULT_PERCENT, HANDOFF_MAX_TOKENS_SETTING, HANDOFF_MIN_TOKENS } from '../../../services/voltRuntime/common/contextHandoff.js';
import { DEFAULT_ORCH_LIMITS, ORCH_BUDGET_TOKENS_SETTING, ORCH_BUDGET_USD_SETTING, ORCH_DEFAULT_BUDGET_USD, ORCH_KEEP_WORKING_SETTING, ORCH_LIMIT_MAX, ORCH_MAX_PARALLEL_SETTING, ORCH_MAX_PARALLEL_TOTAL_SETTING, ORCH_MAX_PER_CALL_SETTING, ORCH_MAX_TEAM_AGENTS_SETTING, ORCH_RESUME_AFTER_RESTART_SETTING, ORCH_ROLE_MODELS_SETTING, ORCH_SUBAGENT_SANDBOX_SETTING, ORCH_WARM_SUBAGENTS_SETTING } from '../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { ORCH_MACHINE_CAPACITY_SETTING } from '../../../services/voltRuntime/common/orchestration/machineCapacity.js';
import { ORCHESTRA_COUNCIL_MODERATOR_SETTING, ORCHESTRA_COUNCIL_PARTICIPANTS_SETTING } from '../../../services/voltRuntime/common/orchestration/orchestra.js';
import { LIMIT_AUTO_RESUME_SETTING, LIMIT_STOP_CLAUDE_SETTING } from '../../../services/voltRuntime/common/orchestration/limitRecovery.js';
import { LEARN_FROM_RUNS_SETTING } from '../../../services/voltRuntime/common/harness/experience.js';
import { EVIDENCE_GATE_SETTING, PROOF_REVIEW_SETTING } from '../../../services/voltRuntime/common/harness/evidenceObserver.js';
import { PROMPT_CACHE_KEEPALIVE_SETTING } from '../../../services/voltRuntime/common/deepseek/loop.js';

export { ORCH_MAX_PARALLEL_SETTING as AGENT_MULTITASK_MAX_PARALLEL_SETTING, ORCH_MAX_PARALLEL_TOTAL_SETTING as AGENT_MULTITASK_MAX_PARALLEL_TOTAL_SETTING, ORCH_MAX_PER_CALL_SETTING as AGENT_MULTITASK_MAX_PER_CALL_SETTING, ORCH_RESUME_AFTER_RESTART_SETTING as AGENT_RESUME_AFTER_RESTART_SETTING, ORCH_KEEP_WORKING_SETTING as AGENT_KEEP_WORKING_SETTING, COMPACT_OLD_THREADS_SETTING as AGENT_COMPACT_OLD_THREADS_SETTING, LIMIT_AUTO_RESUME_SETTING as AGENT_AUTO_RESUME_AFTER_LIMIT_SETTING };

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	id: 'volt.agent.workflow',
	title: localize('voltAgent.workflowConfigTitle', "Agent Workflow"),
	type: 'object',
	properties: {
		[ORCH_KEEP_WORKING_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.keepWorking', "Keep agents working until the task is done. When a chat's work stops part way (an error past the quick retries, an agent that crashed or stopped responding, Volt restarting or crashing, many automatic wake-ups in a row), Volt restarts it on its own: after 15 seconds, then waiting longer each time, at most 30 minutes apart, for as long as it takes. A turn that ends with its plan unfinished continues while it makes progress. Stopping a chat, or sending it something else, ends this. Usage limits are handled by their own settings."),
		},
		[LEARN_FROM_RUNS_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.learnFromRuns', "Learn from finished work. After a long run, or one that got past errors, Volt reads what it did and keeps at most one lesson backed by what happened (a command this project really needs, the fix for an error that came back) as a project memory, so later chats do not pay to discover it again. Usually nothing is kept. Each reflection is one small request to the chat's model."),
		},
		[PROMPT_CACHE_KEEPALIVE_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.promptCacheKeepAlive', "Keep Claude's prompt cache warm while a run waits. Claude keeps a chat's prompt cached for five minutes; when a long command, a delegated task or your approval holds the run longer, Volt reads the prompt again shortly before it expires (at most six times per wait), so the next step costs a tenth of the input price instead of a full rewrite of the cache."),
		},
		[EVIDENCE_GATE_SETTING]: {
			type: 'string',
			enum: ['substantial', 'always', 'off'],
			enumDescriptions: [
				localize('voltAgent.evidenceGate.substantial', "Substantial runs (a large request, one that names a check, or one that has changed several files) can only finish once their checks pass after the last edit. Quick edits finish at once."),
				localize('voltAgent.evidenceGate.always', "Every run that changes files is held to its receipt."),
				localize('voltAgent.evidenceGate.off', "Nothing is held back. Runs still get a receipt of what was checked."),
			],
			default: 'substantial',
			markdownDescription: localize('voltAgent.evidenceGate', "Proof of done. Volt turns each request into a short list of what \"done\" means (your own criteria, the project's own check, the change itself), and when an agent says it has finished, checks each item against what actually ran after its last edit. A check that failed, went stale or never ran sends the agent back with the exact gap and the command that closes it, a few times at most. Each run that checked something ends with a receipt showing each item and its proof."),
		},
		[PROOF_REVIEW_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.proofReview', "Get a second opinion before a substantial run finishes. Once its checks pass, one small request to the chat's model reads the request and the diff with a clean context (none of the agent's own reasoning) and says whether every requested change is really made. A miss sends the agent back once. It is shown on the run's receipt."),
		},
		[ORCH_RESUME_AFTER_RESTART_SETTING]: {
			type: 'string',
			enum: ['off', 'subagents', 'all'],
			enumDescriptions: [
				localize('voltAgent.resumeAfterRestart.off', "Nothing continues by itself. Interrupted chats and delegated tasks show Resume."),
				localize('voltAgent.resumeAfterRestart.subagents', "Delegated tasks that were running continue, so the chat waiting for their reports gets them. Your own chats show Resume."),
				localize('voltAgent.resumeAfterRestart.all', "Every chat and delegated task that was running continues at once, from its last finished step."),
			],
			default: 'all',
			description: localize('voltAgent.resumeAfterRestart', "What continues on its own when Volt restarts while agents are working. A turn continues through at most two restarts in a row."),
		},
		[ORCH_MAX_PARALLEL_SETTING]: {
			type: 'number',
			default: 0,
			minimum: 0,
			maximum: ORCH_LIMIT_MAX.runningPerParent,
			description: localize('voltAgent.multitaskMaxParallel', "How many multitask agents and subagents one chat runs at once. More wait their turn and start as others finish. Each one is its own agent session, so more at once costs more memory and usage. 0 (the default): what this machine runs comfortably, as Volt measured it (Settings > Orchestration)."),
		},
		[ORCH_MAX_PARALLEL_TOTAL_SETTING]: {
			type: 'number',
			default: 0,
			minimum: 0,
			maximum: ORCH_LIMIT_MAX.runningTotal,
			description: localize('voltAgent.multitaskMaxParallelTotal', "How many multitask agents and subagents run at once across all chats. Never fewer than one chat's limit. 0 (the default): the most this machine can run, as Volt measured it (Settings > Orchestration)."),
		},
		[ORCH_MACHINE_CAPACITY_SETTING]: {
			type: 'object',
			default: null,
			// Per machine: a synced laptop's numbers must not size a workstation's swarms.
			scope: ConfigurationScope.MACHINE,
			properties: {
				recommended: { type: 'number', minimum: 1, description: localize('voltAgent.capacity.recommended', "Agents at once that leave room for your own work: the default for one request.") },
				max: { type: 'number', minimum: 1, description: localize('voltAgent.capacity.max', "The most agents at once before this machine slows down: past it Volt asks first.") },
			},
			markdownDescription: localize('voltAgent.machineCapacity', "How many agents this machine can run at once. Volt measures it on first launch from memory and cores; edit `recommended` and `max` to change them, or use **Measure again** in Settings > Orchestration. A request for more agents at once than `recommended` asks you how many to run at a time."),
		},
		[ORCH_MAX_TEAM_AGENTS_SETTING]: {
			type: 'number',
			default: DEFAULT_ORCH_LIMITS.maxTeamAgents,
			minimum: 1,
			maximum: ORCH_LIMIT_MAX.teamAgents,
			description: localize('voltAgent.maxAgentsPerRequest', "The most agents one request may start as a team or council (spawn 30 agents, half Claude and half Codex). They run as many at a time as the machine allows; the rest wait their turn."),
		},
		[ORCHESTRA_COUNCIL_PARTICIPANTS_SETTING]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			markdownDescription: localize('voltAgent.councilParticipants', "The models a council asks when the request names none, as the model picker names them (`Claude Opus 5.5`, `codex:gpt-6-sol`). Empty: one model of each connected provider, at most four."),
		},
		[ORCHESTRA_COUNCIL_MODERATOR_SETTING]: {
			type: 'string',
			default: '',
			markdownDescription: localize('voltAgent.councilModerator', "The model that writes a council's final decision when the request names none. Empty: the chat's own model."),
		},
		[ORCH_MAX_PER_CALL_SETTING]: {
			type: 'number',
			default: DEFAULT_ORCH_LIMITS.spawnsPerCall,
			minimum: 1,
			maximum: ORCH_LIMIT_MAX.spawnsPerCall,
			description: localize('voltAgent.multitaskMaxPerCall', "How many multitask agents or subagents an agent can start in one go (one delegate_task call). It starts the rest once those report. Those over the running limits wait their turn."),
		},
		[ORCH_BUDGET_USD_SETTING]: {
			type: 'number',
			default: ORCH_DEFAULT_BUDGET_USD,
			minimum: 0,
			description: localize('voltAgent.multitaskBudgetUsd', "What the subagents of one request may spend together, in US dollars (the agent's reported cost, else list price). Off (0) unless you set one. When it is reached, Volt asks above the composer whether to go on: the chat and the subagents already running keep working, and subagents not started yet wait for your answer."),
		},
		[CHAT_BUDGET_USD_SETTING]: {
			type: 'number',
			default: 0,
			minimum: 0,
			description: localize('voltAgent.chatBudgetUsd', "A budget for one chat, in US dollars (the agent's reported cost, else list price, with what its Volt subagents reported). When a chat's total cost passes this amount, Volt asks above the composer whether to go on: the running turn is never stopped, and the next message and queued ones wait for your answer. Off (0) unless you set one."),
		},
		[ORCH_SUBAGENT_SANDBOX_SETTING]: {
			type: 'string',
			enum: ['inherit', 'confine'],
			enumDescriptions: [
				localize('voltAgent.subagentSandbox.inherit', "A subagent is never sandboxed less than the chat that started it: the stricter level, network only when both allow it, and only the folders and hosts the parent has."),
				localize('voltAgent.subagentSandbox.confine', "As inherit, and every subagent is at least confined to its checkout, even when the parent chat runs without a sandbox. Research and review subagents run read-only."),
			],
			default: 'inherit',
			description: localize('voltAgent.subagentSandbox', "How subagents are sandboxed (agents that run in the OS sandbox: Claude Code, Codex, Cursor and other ACP agents)."),
		},
		[ORCH_WARM_SUBAGENTS_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.warmSubagents', "Start the subagents' agents while a chat is still writing its delegate_task call, so subagents started together do not each wait for an agent to start (5-20 seconds for Claude Code on a busy machine). Up to three extra agent processes run for at most 90 seconds when a call starts fewer subagents."),
		},
		[ORCH_BUDGET_TOKENS_SETTING]: {
			type: 'number',
			default: 0,
			minimum: 0,
			description: localize('voltAgent.multitaskBudgetTokens', "The same limit in tokens (input, output and cache writes; cache reads are not counted), for models Volt has no price for. 0 turns it off."),
		},
		[ORCH_ROLE_MODELS_SETTING]: {
			type: 'object',
			default: {},
			additionalProperties: { type: 'string' },
			properties: {
				default: { type: 'string', description: localize('voltAgent.roleModels.default', "Model for roles not listed here.") },
				research: { type: 'string', description: localize('voltAgent.roleModels.research', "Model for research tasks (read-only).") },
				review: { type: 'string', description: localize('voltAgent.roleModels.review', "Model for reviews (read-only). A model from another vendor than the one that wrote the code gives a real second opinion.") },
				implementation: { type: 'string', description: localize('voltAgent.roleModels.implementation', "Model for implementation tasks.") },
				test: { type: 'string', description: localize('voltAgent.roleModels.test', "Model for test tasks.") },
				design: { type: 'string', description: localize('voltAgent.roleModels.design', "Model for UI and design tasks.") },
				general: { type: 'string', description: localize('voltAgent.roleModels.general', "Model for general tasks.") },
			},
			markdownDescription: localize('voltAgent.multitaskRoleModels', "The model a subagent runs on when its agent asks for `model: \"auto\"`, by task role. Values are models as the model picker names them (`claude-code:claude-haiku-5-5`, `codex:gpt-6-sol`, or a label such as `Sonnet 5.5`). A role without an entry uses `default`, else the chat's model."),
		},
		[LIMIT_AUTO_RESUME_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.autoResumeAfterLimit', "When a provider's usage limit stops a chat, continue it on its own once the limit resets (\"Continue where you left off\"). Without a reset time, Volt checks again with a growing delay. Each chat's banner can cancel or ask for it."),
		},
		[LIMIT_STOP_CLAUDE_SETTING]: {
			type: 'boolean',
			default: true,
			description: localize('voltAgent.stopAtClaudeLimit', "When Claude's usage limit stops a chat, stop there: the chat does not continue on its own or check again, and the Claude subagents still working in it are stopped, so Volt sends nothing more on the account. Resume from the chat's banner. Volt cannot turn off extra usage on your Claude account; with it on, Claude keeps going on credit without reporting a limit."),
		},
		[COMPACT_OLD_THREADS_SETTING]: {
			type: 'boolean',
			default: false,
			description: localize('voltAgent.compactOldThreads', "Compact a large chat (100K tokens or more) before sending into it after it sat idle for over an hour. The provider's prompt cache has expired by then, so resending the whole history costs the most."),
		},
		[COMPACT_CHIP_THRESHOLD_SETTING]: {
			type: 'number',
			default: 80,
			minimum: 1,
			maximum: 100,
			description: localize('voltAgent.compactChipThreshold', "How full the context window must be (percent) before the composer offers \"Compact first\". A click arms it: your next message compacts the conversation first (the agent's own /compact when it has one, else Volt's handoff summary in a fresh session)."),
		},
		[HANDOFF_BUDGET_PERCENT_SETTING]: {
			type: 'number',
			default: HANDOFF_DEFAULT_PERCENT,
			minimum: 1,
			maximum: 50,
			description: localize('voltAgent.handoffBudgetPercent', "When a chat moves to another model or provider (or a fork starts), the share of the new model's context window the conversation handoff may take. Recent turns go verbatim, older ones condensed; never more than a third of the window."),
		},
		[HANDOFF_MAX_TOKENS_SETTING]: {
			type: 'number',
			default: HANDOFF_DEFAULT_MAX_TOKENS,
			minimum: HANDOFF_MIN_TOKENS,
			description: localize('voltAgent.handoffMaxTokens', "The most tokens a conversation handoff to another model may take, whatever its context window."),
		},
	},
});
