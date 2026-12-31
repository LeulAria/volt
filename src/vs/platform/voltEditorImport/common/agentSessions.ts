/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Chats other coding agents keep on this machine, read so they can be brought into Volt:
 *
 * - Claude Code: `~/.claude/projects/<folder>/<id>.jsonl`
 * - Codex: `~/.codex/sessions/<y>/<m>/<d>/rollout-<time>-<id>.jsonl`, titles in `session_index.jsonl`
 * - Grok: `~/.grok/sessions/<folder>/<id>/{summary.json,chat_history.jsonl}`
 * - Synara: `~/.synara/userdata/state.sqlite`
 * - Cursor, Gemini CLI, Pi, Antigravity and T3 Code: `agentSessionFormats.ts`
 *
 * Pure parsing. Volt runs the same CLIs, so their folders also hold the sessions behind Volt's own
 * chats: those are told apart here and never offered.
 */

export type VoltAgentSessionSource = 'claude' | 'codex' | 'cursor' | 't3code' | 'grok' | 'antigravity' | 'gemini' | 'pi' | 'synara';

/** In the order they are offered. */
export const VOLT_AGENT_SESSION_SOURCES: readonly VoltAgentSessionSource[] = ['claude', 'codex', 'cursor', 't3code', 'synara', 'grok', 'antigravity', 'gemini', 'pi'];

/** The app's own name; undefined for a source this version does not know. */
export function agentSourceLabel(source: string): string | undefined {
	switch (source as VoltAgentSessionSource) {
		case 'claude': return 'Claude Code';
		case 'codex': return 'Codex';
		case 'cursor': return 'Cursor';
		case 't3code': return 'T3 Code';
		case 'grok': return 'Grok Build';
		case 'antigravity': return 'Antigravity';
		case 'gemini': return 'Gemini CLI';
		case 'pi': return 'Pi';
		case 'synara': return 'Synara';
		default: return undefined;
	}
}

/** Where the chat sits in its own app's list. */
export interface IVoltSessionState {
	readonly archived?: boolean;
	readonly settled?: boolean;
	readonly pinned?: boolean;
	readonly snoozedUntil?: number;
	/** The user keeps it in the active list there. */
	readonly active?: boolean;
}

export interface IVoltAgentSession {
	readonly source: VoltAgentSessionSource;
	/** The session's id in its own app. */
	readonly id: string;
	readonly title: string;
	/** The project folder (the repository's main checkout for a session that ran in a worktree). On disk now. */
	readonly folder: string;
	readonly gitRepo: boolean;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly state?: IVoltSessionState;
}

export type VoltAgentToolKind = 'read' | 'edit' | 'run' | 'search' | 'other';

export type VoltAgentReplyPart =
	| { readonly kind: 'text'; readonly text: string }
	| { readonly kind: 'tool'; readonly tool: VoltAgentToolKind; readonly name: string; readonly detail?: string; readonly path?: string };

export interface IVoltAgentTurn {
	readonly prompt: string;
	readonly at: number;
	readonly endedAt: number;
	readonly reply: readonly VoltAgentReplyPart[];
}

export interface IVoltAgentTranscript {
	readonly turns: readonly IVoltAgentTurn[];
	/** The model that answered last, as its app names it. */
	readonly model?: string;
	/** Volt's agent that stands for the one that answered; the chat opens on it. */
	readonly providerId?: string;
	/** The CLI session a Volt agent can carry on from: Volt's agent id and the CLI's session id. */
	readonly resume?: { readonly providerId: string; readonly sessionId: string };
}

/** What the start of a session file says about it. */
export interface ISessionHead {
	readonly cwd?: string;
	readonly createdAt?: number;
	readonly firstPrompt?: string;
	/** Not a chat the user had in that app: started by Volt or a script, or another session's subagent. */
	readonly skip?: boolean;
}

export type Json = Record<string, unknown>;

const MAX_TEXT = 200_000;
const MAX_DETAIL = 160;

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		// A torn or cut line.
		return undefined;
	}
}

function parseLine(line: string): Json | undefined {
	return line.startsWith('{') ? parseJson(line) as Json | undefined : undefined;
}

export function* jsonLines(text: string): Iterable<Json> {
	let start = 0;
	while (start < text.length) {
		let end = text.indexOf('\n', start);
		if (end < 0) {
			end = text.length;
		}
		const value = parseLine(text.slice(start, end));
		if (value) {
			yield value;
		}
		start = end + 1;
	}
}

export function record(value: unknown): Json | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

export function str(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

export function time(value: unknown): number | undefined {
	const at = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
	return Number.isFinite(at) && at > 0 ? at : undefined;
}

function clip(text: string, max = MAX_TEXT): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Context an app wraps into the prompt for the model: never something the user typed. */
const INJECTED = /<(system-reminder|ide_opened_file|ide_selection|environment_context|user_instructions|user_info|turn_aborted|permissions instructions|collaboration_mode|skills_instructions|apps_instructions|plugins_instructions|git_status|volt_workspace|timestamp|image_files|attached_files|external_links|system_notification|available_subagent_types|available_subagent_models|mcp_meta_tools|mcp_server_catalog|mcp_file_system|dynamic_tools|dynamic_tool_catalog|agent_transcripts|agent_skills|always_applied_workspace_rules|rules)\b[^>]*>[\s\S]*?<\/\1>/g;
/** Whole messages that are the app talking to itself. */
const NOT_TYPED = /^\s*(?:<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|bash-input|bash-stdout|bash-stderr|skill|subagent_notification)\b|Caveat: The messages below|\[Request interrupted by user|# AGENTS\.md instructions)/;

/** The prompt as the user typed it, or '' when there was none. */
export function typedPrompt(raw: string): string {
	// Grok and Cursor wrap what was typed, below their own context.
	const query = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(raw);
	if (query) {
		return clip(query[1]);
	}
	if (NOT_TYPED.test(raw)) {
		return '';
	}
	let text = raw.replace(INJECTED, '');
	// Codex's editor extension puts the open files above it.
	const request = /^# Context from my IDE setup:[\s\S]*?^## My request for Codex:\s*$/m.exec(text);
	if (request) {
		text = text.slice(request.index + request[0].length);
	}
	return clip(text.trim());
}

/** A one-line title from a prompt. */
export function titleFromPrompt(prompt: string): string {
	const lines = prompt.replace(/\[(?:Image|Video|File)\b[^\]\n]*\]/g, ' ').split('\n').map(part => part.replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ').trim());
	const line = lines.find(part => part) ?? (prompt.trim() ? 'Image' : '');
	return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
}

export function contentText(content: unknown, kinds: readonly string[]): string {
	if (typeof content === 'string') {
		return content;
	}
	if (!Array.isArray(content)) {
		return '';
	}
	const parts: string[] = [];
	for (const block of content) {
		const item = record(block);
		if (item && kinds.includes(String(item.type)) && typeof item.text === 'string' && (!NOT_TYPED.test(item.text) || item.text.includes('<user_query>'))) {
			// Codex marks each pasted image with an opening and a closing tag of its own.
			const text = item.text.replace(/^<image\b[^>]*>$|^<\/image>$/, '');
			if (text) {
				parts.push(text);
			}
		} else if (item && (item.type === 'image' || item.type === 'input_image')) {
			parts.push('[Image]');
		}
	}
	return parts.join('\n');
}

//#region Tools

const TOOL_KINDS: readonly (readonly [RegExp, VoltAgentToolKind])[] = [
	[/^(?:read|read_file|read_file_v2|view|view_file|notebookread|cat)$/i, 'read'],
	[/^(?:edit|write|multiedit|notebookedit|apply_patch|write_file|edit_file|search_replace|str_replace.*|strreplace|create_file|replace|delete|delete_file|edit_file_v2|write_to_file|replace_file_content|multi_replace_file_content)$/i, 'edit'],
	[/^(?:bash|shell|shell_command|local_shell|exec|exec_command|run_terminal_c(?:md|ommand)|terminal|powershell|run_shell_command|run_terminal_command_v2|run_command)$/i, 'run'],
	[/^(?:grep|glob|search|ls|list_dir|list_directory|codebase_search|file_search|websearch|web_search|webfetch|web_fetch|toolsearch|find|grep_search|read_many_files|google_web_search|find_by_name|semanticsearch|semantic_search_full|glob_file_search|ripgrep_raw_search|search_web|read_url_content)$/i, 'search'],
];

/** One tool call as a transcript row: what it was, and on what. */
export function toolPart(name: string, rawInput: unknown): VoltAgentReplyPart {
	let input: unknown = rawInput;
	if (typeof rawInput === 'string') {
		try {
			input = JSON.parse(rawInput);
		} catch {
			// A plain-text input (Codex's apply_patch).
		}
	}
	const args = record(input) ?? {};
	const tool = TOOL_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? 'other';
	const patched = typeof input === 'string' ? /^\*\*\* (?:Update|Add|Delete) File: (.+)$/m.exec(input)?.[1].trim() : undefined;
	const path = tool === 'read' || tool === 'edit'
		? str(args.file_path) ?? str(args.path) ?? str(args.target_file) ?? str(args.notebook_path) ?? str(args.targetFile) ?? str(args.TargetFile) ?? str(args.AbsolutePath) ?? str(args.relativeWorkspacePath) ?? patched
		: undefined;
	const command = Array.isArray(args.command) ? args.command.filter(part => typeof part === 'string').at(-1) : args.command;
	const detail = path ?? str(args.description) ?? str(command) ?? str(args.cmd) ?? str(args.CommandLine) ?? str(args.pattern) ?? str(args.Query) ?? str(args.query) ?? str(args.url) ?? str(args.prompt)
		?? (typeof input === 'string' && !patched ? input : undefined);
	const line = detail?.split('\n').find(part => part.trim())?.trim();
	return { kind: 'tool', tool, name, ...(line ? { detail: clip(line, MAX_DETAIL) } : {}), ...(path ? { path } : {}) };
}

//#endregion

/** Collects turns: a prompt opens one, everything the agent says or does goes into the open one. */
export class TurnBuilder {
	private readonly built: { prompt: string; at: number; endedAt: number; reply: VoltAgentReplyPart[]; key?: string }[] = [];
	model: string | undefined;

	get length(): number {
		return this.built.length;
	}

	/** When the latest turn was last heard from. */
	get lastAt(): number | undefined {
		return this.built.at(-1)?.endedAt;
	}

	prompt(text: string, at: number, key?: string): void {
		this.built.push({ prompt: text, at, endedAt: at, reply: [], key });
	}

	add(part: VoltAgentReplyPart, at: number | undefined): void {
		const turn = this.built.at(-1);
		if (!turn) {
			return;
		}
		turn.endedAt = Math.max(turn.endedAt, at ?? 0);
		turn.reply.push(part.kind === 'text' ? { kind: 'text', text: clip(part.text) } : part);
	}

	/** Keeps the first `count` turns (the user went back and wrote something else). */
	cut(count: number): void {
		this.built.length = Math.max(0, Math.min(this.built.length, count));
	}

	indexOfKey(key: string): number {
		return this.built.findIndex(turn => turn.key === key);
	}

	done(): IVoltAgentTranscript {
		return {
			turns: this.built.map(({ prompt, at, endedAt, reply }) => ({ prompt, at, endedAt, reply })),
			...(this.model ? { model: this.model } : {}),
		};
	}
}

/** Turns without times of their own, laid out from the chat's first moment to its last. How long each took is not known. */
export function spread(transcript: IVoltAgentTranscript, createdAt: number, updatedAt: number): IVoltAgentTranscript {
	const last = transcript.turns.length - 1;
	return {
		...transcript, turns: transcript.turns.map((turn, i) => {
			const at = last ? Math.round(createdAt + i * Math.max(0, updatedAt - createdAt) / last) : updatedAt;
			return { ...turn, at, endedAt: at };
		})
	};
}

//#region Claude Code

function claudePrompt(entry: Json): string {
	if (entry.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary || entry.toolUseResult !== undefined) {
		return '';
	}
	const origin = str(record(entry.origin)?.kind);
	return origin && origin !== 'human' ? '' : typedPrompt(contentText(record(entry.message)?.content, ['text']));
}

export function claudeHead(text: string): ISessionHead {
	let cwd: string | undefined;
	let createdAt: number | undefined;
	let firstPrompt: string | undefined;
	let entrypoint: string | undefined;
	for (const entry of jsonLines(text)) {
		cwd ??= str(entry.cwd);
		entrypoint ??= str(entry.entrypoint);
		createdAt ??= time(entry.timestamp);
		firstPrompt ??= claudePrompt(entry) || undefined;
		if (cwd && entrypoint && firstPrompt) {
			break;
		}
	}
	// `sdk-*`: started through the Agent SDK or `claude -p`, as Volt's own chats and scripts are.
	return { cwd, createdAt, firstPrompt, skip: !!entrypoint?.startsWith('sdk') };
}

/** The newest title in the end of a session file: the user's own name for it, else the generated one. */
export function claudeTitle(tail: string): string | undefined {
	let custom: string | undefined;
	let generated: string | undefined;
	for (const entry of jsonLines(tail)) {
		custom = entry.type === 'custom-title' ? str(entry.customTitle) ?? custom : custom;
		generated = entry.type === 'ai-title' ? str(entry.aiTitle) ?? generated : generated;
	}
	return custom ?? generated;
}

/** When a session was last written to by its app: a file's own date also moves when something copies or touches it. */
export function lastEntryTime(tail: string): number | undefined {
	let last: number | undefined;
	for (const entry of jsonLines(tail)) {
		const at = time(entry.timestamp);
		last = at !== undefined && at > (last ?? 0) ? at : last;
	}
	return last;
}

export function claudeTranscript(text: string): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	const parents = new Map<string, string>();
	for (const entry of jsonLines(text)) {
		const uuid = str(entry.uuid);
		const parent = str(entry.parentUuid) ?? str(entry.logicalParentUuid);
		if (uuid && parent) {
			parents.set(uuid, parent);
		}
		const at = time(entry.timestamp);
		const prompt = claudePrompt(entry);
		if (prompt) {
			// Going back to an earlier message branches the file: turns that are not above this prompt were replaced.
			for (let above = parent, steps = 0; above && steps < 100_000; above = parents.get(above), steps++) {
				const index = turns.indexOfKey(above);
				if (index >= 0) {
					turns.cut(index + 1);
					break;
				}
			}
			turns.prompt(prompt, at ?? 0, uuid);
			continue;
		}
		const message = record(entry.message);
		if (entry.type !== 'assistant' || entry.isSidechain || !message || message.model === '<synthetic>') {
			continue;
		}
		turns.model = str(message.model) ?? turns.model;
		for (const block of Array.isArray(message.content) ? message.content : []) {
			const item = record(block);
			if (item?.type === 'text' && str(item.text)?.trim()) {
				turns.add({ kind: 'text', text: String(item.text) }, at);
			} else if (item?.type === 'tool_use' && str(item.name)) {
				turns.add(toolPart(String(item.name), item.input), at);
			}
		}
	}
	return turns.done();
}

//#endregion

//#region Codex

function codexPrompt(entry: Json): string {
	const payload = record(entry.payload);
	return entry.type === 'response_item' && payload?.type === 'message' && payload.role === 'user' ? typedPrompt(contentText(payload.content, ['input_text', 'text'])) : '';
}

export function codexHead(text: string): ISessionHead {
	let head: ISessionHead | undefined;
	for (const entry of jsonLines(text)) {
		if (!head) {
			const meta = record(entry.payload);
			if (entry.type !== 'session_meta' || !meta) {
				return { skip: true };
			}
			// An object as `source` is a subagent of another session, `exec` a script's one-off run.
			const interactive = typeof meta.source === 'string' && meta.source !== 'exec';
			head = {
				cwd: str(meta.cwd),
				createdAt: time(meta.timestamp) ?? time(entry.timestamp),
				skip: !interactive || /^volt/i.test(str(meta.originator) ?? ''),
			};
			if (head.skip) {
				return head;
			}
			continue;
		}
		const firstPrompt = codexPrompt(entry);
		if (firstPrompt) {
			return { ...head, firstPrompt };
		}
	}
	return head ?? { skip: true };
}

/** Thread names by session id; a later line renames. */
export function codexTitles(index: string): Map<string, string> {
	const titles = new Map<string, string>();
	for (const entry of jsonLines(index)) {
		const id = str(entry.id);
		const name = str(entry.thread_name)?.trim();
		if (id && name && !name.startsWith('[Volt]')) {
			titles.set(id, name);
		}
	}
	return titles;
}

export function codexTranscript(text: string): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	for (const entry of jsonLines(text)) {
		const payload = record(entry.payload);
		if (!payload) {
			continue;
		}
		const at = time(entry.timestamp);
		if (entry.type === 'turn_context') {
			turns.model = str(payload.model) ?? turns.model;
		} else if (entry.type === 'event_msg' && payload.type === 'thread_rolled_back' && typeof payload.num_turns === 'number') {
			turns.cut(turns.length - payload.num_turns);
		} else if (entry.type === 'response_item') {
			const prompt = codexPrompt(entry);
			if (prompt) {
				turns.prompt(prompt, at ?? 0);
			} else if (payload.type === 'message' && payload.role === 'assistant') {
				const said = contentText(payload.content, ['output_text', 'text']).trim();
				if (said) {
					turns.add({ kind: 'text', text: said }, at);
				}
			} else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
				turns.add(toolPart(str(payload.name) ?? 'tool', payload.arguments ?? payload.input), at);
			} else if (payload.type === 'local_shell_call') {
				turns.add(toolPart('local_shell', payload.action), at);
			}
		}
	}
	return turns.done();
}

//#endregion

//#region Grok

export interface IGrokSummary {
	readonly cwd?: string;
	readonly title?: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly model?: string;
	/** Holds more than the setup messages every session starts with. */
	readonly started: boolean;
}

export function grokSummary(raw: string): IGrokSummary | undefined {
	const value = parseLine(raw.trim());
	if (!value) {
		return undefined;
	}
	return {
		cwd: str(record(value.info)?.cwd),
		title: str(value.generated_title)?.trim() || str(value.session_summary)?.trim(),
		createdAt: time(value.created_at),
		updatedAt: time(value.last_active_at) ?? time(value.updated_at),
		model: str(value.current_model_id),
		started: typeof value.num_chat_messages === 'number' && value.num_chat_messages > 2,
	};
}

/** Grok does not note which app started a session: Volt's have its tool server or its notes in the first messages. */
export function grokHead(text: string): ISessionHead {
	if (/\[Volt\] |<volt_workspace\b|You are Volt's |MCP server connected:(?:\\n|\n)- volt \(/.test(text)) {
		return { skip: true };
	}
	for (const entry of jsonLines(text)) {
		const firstPrompt = entry.type === 'user' && !entry.synthetic_reason ? typedPrompt(contentText(entry.content, ['text'])) : '';
		if (firstPrompt) {
			return { firstPrompt };
		}
	}
	return {};
}

/** Its messages carry no times, so turns are spread between the session's first and last. */
export function grokTranscript(text: string, createdAt: number, updatedAt: number): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	for (const entry of jsonLines(text)) {
		if (entry.type === 'user' && !entry.synthetic_reason) {
			const prompt = typedPrompt(contentText(entry.content, ['text']));
			if (prompt) {
				turns.prompt(prompt, 0);
			}
		} else if (entry.type === 'assistant') {
			turns.model = str(entry.model_id) ?? turns.model;
			const said = contentText(entry.content, ['text']).trim();
			if (said) {
				turns.add({ kind: 'text', text: said }, undefined);
			}
			for (const call of Array.isArray(entry.tool_calls) ? entry.tool_calls : []) {
				const item = record(call);
				if (str(item?.name)) {
					turns.add(toolPart(String(item!.name), item!.arguments), undefined);
				}
			}
		}
	}
	return spread(turns.done(), createdAt, updatedAt);
}

//#endregion

//#region Synara

export interface ISynaraMessage {
	readonly role: string;
	readonly text: string;
	readonly created_at: string;
	readonly updated_at?: string;
}

/** The CLI session under a Synara thread, from its saved resume cursor. */
export function synaraResume(providerId: string | undefined, cursor: unknown): IVoltAgentTranscript['resume'] {
	const value = typeof cursor === 'string' ? parseLine(cursor) : undefined;
	const sessionId = str(value?.resume) ?? str(value?.sessionId) ?? str(value?.threadId);
	return providerId && sessionId ? { providerId, sessionId } : undefined;
}

export function synaraTranscript(messages: readonly ISynaraMessage[], modelSelection: unknown): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	turns.model = typeof modelSelection === 'string' ? str(parseLine(modelSelection)?.model) : undefined;
	for (const message of messages) {
		const at = time(message.created_at) ?? 0;
		if (message.role === 'user') {
			const prompt = typedPrompt(message.text);
			if (prompt) {
				turns.prompt(prompt, at);
			}
		} else if (message.role === 'assistant' && message.text.trim()) {
			turns.add({ kind: 'text', text: message.text }, time(message.updated_at) ?? at);
		}
	}
	return turns.done();
}

//#endregion

/** The checkout a worktree's `.git` file (`gitdir: /repo/.git/worktrees/x`) belongs to. */
export function mainCheckout(gitFile: string): string | undefined {
	const dir = /^gitdir:\s*(.+?)\s*$/m.exec(gitFile)?.[1];
	return dir ? /^(.*?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(dir)?.[1] : undefined;
}
