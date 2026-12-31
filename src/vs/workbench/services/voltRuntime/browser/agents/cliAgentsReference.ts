/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ICliAgentDefinition, probeClaudeAuth, probeCodexAuth, probeFxAuth, probeGrokAuth, probeKimiAuth, probeMuseAuth, probeOpenCodeAuth, probePiAuth } from './cliAgents.js';

/**
 * The hand-written agent list from before providers became manifest data (spec H.12, M2). Kept for
 * one release as the reference `cliAgentParity.test.ts` deep-equals `CLI_AGENTS` (built from
 * `extensions/volt-provider-*`) against; nothing runs from it. Delete it, and the test's reference
 * side, in the release after M2.
 */
export const CLI_AGENT_DEFINITIONS: readonly ICliAgentDefinition[] = [
	{
		id: 'codex',
		label: 'Codex',
		commands: ['codex'],
		versionArgs: ['--version'],
		// Codex has no `acp` subcommand. `codex acp` starts the TUI, which exits with
		// "stdin is not a terminal" when Volt pipes stdio. The adapter speaks ACP for it.
		acpArgs: [],
		acpAdapter: { command: 'codex-acp', package: '@agentclientprotocol/codex-acp@1.13.1' },
		probeAuth: probeCodexAuth,
	},
	{
		id: 'claude-code',
		label: 'Claude',
		commands: ['claude'],
		versionArgs: ['--version'],
		// Claude Code has no `acp` subcommand; the official adapter speaks ACP for it.
		acpArgs: [],
		// 0.119.2 (Agent SDK 0.3.355) ships Claude Code 2.1.355. From 2.1.339 on the CLI is compiled ahead of
		// time (Bun AOT), which cuts the idle memory of every chat's Claude Code process. Do not go below
		// 0.106.0: 0.81.2 reported Haiku 5.5 at 35-130x its list cost.
		acpAdapter: { command: 'claude-agent-acp', package: '@agentclientprotocol/claude-agent-acp@0.119.2' },
		// Claude Code turns its to-do tools (TodoWrite / TaskCreate) on only for older models, so Opus 5.5
		// and newer had no list to show in the Tasks card. This switch turns them on for every model.
		// MCP_TOOL_TIMEOUT: Claude Code gives up on an MCP tool after 60 s, below Volt's long-polls
		// (TASK_WAIT_LONG_MS): a lead waiting for its subagents got "The operation timed out." every minute.
		// CLAUDE_CODE_MCP_STARTUP_WAIT_MS=0: Claude Code's first command otherwise waits for every MCP server
		// still connecting (up to MCP_TIMEOUT), the account's claude.ai connectors included, which it fetches
		// over the network 0.4 s after the session is ready and connects 0.4-0.7 s later: a message sent 0.4-1.1 s
		// after a stopped chat's agent came back waited until about 1.1 s after ready (round 5, chain 4). The host
		// setting makes the first command wait only for servers it requires (Volt's own, named in the session's
		// allow rules: CLAUDE_SESSION_OPTIONS); the connectors' tools join the session when they connect, as
		// they do for a message sent the moment the agent is ready.
		// CLAUDE_CODE_HOOKS_SAME_THREAD=1: Claude Code (2.1.322) runs a plugin's hook module in a Worker, a second
		// JS heap in every CLI: Volt's prompt-rewriting module (volt-lazy-tools) cost each chat's CLI about 45 MB
		// (ADEMark A7, round 7). On the CLI's own thread the module makes byte-identical requests.
		acpEnv: { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', MCP_TOOL_TIMEOUT: '300000', CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '0', CLAUDE_CODE_HOOKS_SAME_THREAD: '1' },
		probeAuth: probeClaudeAuth,
	},
	{
		id: 'cursor-acp',
		label: 'Cursor',
		commands: ['cursor-agent', 'agent'],
		versionArgs: ['--version'],
		acpArgs: ['acp'],
		earlyAccess: true,
	},
	{
		id: 'grok',
		label: 'Grok',
		commands: ['grok'],
		versionArgs: ['--version'],
		// `grok acp` is not a command. ACP is `grok agent stdio`.
		acpArgs: ['agent', 'stdio'],
		earlyAccess: true,
		probeAuth: probeGrokAuth,
	},
	{
		id: 'opencode',
		label: 'OpenCode',
		// OpenCode 2's npm package also installs `opencode2`; its installer replaces `opencode` itself.
		// `--version` prints "opencode v2.0.26" on 2 and "1.19.0" on 1. ACP is `opencode acp` on both.
		commands: ['opencode', 'opencode2'],
		versionArgs: ['--version'],
		acpArgs: ['acp'],
		probeAuth: probeOpenCodeAuth,
	},
	{
		id: 'pi',
		label: 'Pi',
		commands: ['pi'],
		versionArgs: ['--version'],
		// Pi speaks its own JSON-lines RPC (`pi --mode rpc`), not ACP; the pi-acp adapter drives it
		// with the same login and settings.
		acpArgs: [],
		acpAdapter: { command: 'pi-acp', package: 'pi-acp@0.0.34' },
		earlyAccess: true,
		probeAuth: probePiAuth,
	},
	{
		id: 'antigravity',
		label: 'Antigravity',
		commands: ['agy'],
		versionArgs: ['--version'],
		acpArgs: ['acp'],
	},
	{
		id: 'kimi',
		label: 'Kimi Code',
		commands: ['kimi'],
		versionArgs: ['--version'],
		acpArgs: ['acp'],
		probeAuth: probeKimiAuth,
	},
	{
		id: 'muse',
		label: 'Muse Code',
		commands: ['muse'],
		versionArgs: ['--version'],
		acpArgs: ['acp'],
		probeAuth: probeMuseAuth,
	},
	{
		id: 'fx',
		label: 'fx',
		commands: ['fx'],
		versionArgs: ['--version'],
		acpArgs: ['acp'],
		earlyAccess: true,
		probeAuth: probeFxAuth,
	},
];

/** The sign-in commands from before M2 (`claude login` is a prompt; Claude Code's login is `claude auth login`). */
export const CLI_LOGIN_COMMANDS_REFERENCE: Readonly<Record<string, string>> = {
	'claude-code': 'claude auth login',
	codex: 'codex login',
	'cursor-acp': 'cursor-agent login',
	opencode: 'opencode auth login',
	fx: 'fx login',
};
