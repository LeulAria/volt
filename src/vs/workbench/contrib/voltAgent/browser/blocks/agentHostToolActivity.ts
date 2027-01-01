/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isJobWatchToolName, WATCH_JOB_TOOL_NAME } from '../../../../services/voltRuntime/common/jobs/jobWatch.js';
import { isTimerToolName, TIMER_CANCEL_TOOL_NAME, TIMER_SET_TOOL_NAME } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { isProgressToolName } from '../../../../services/voltRuntime/common/jobs/agentProgress.js';
import { isTasksMetaToolName } from '../../../../services/voltRuntime/common/jobs/agentTaskMeta.js';
import { isProofToolName } from '../../../../services/voltRuntime/common/audit/proofClip.js';
import { isUiToolName, UI_ASK_TOOL_NAME, UI_AWAIT_TOOL_NAME, UI_COMPONENTS_TOOL_NAME, UI_READ_TOOL_NAME, UI_RENDER_TOOL_NAME } from '../../../../services/voltRuntime/common/ui/agentUiTools.js';
import { isMemoryToolName } from '../../../../services/voltRuntime/common/memory/voltMemory.js';
import { AGENT_TASK_TOOLS, bareTaskToolName } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { describeLocator, parseLocator } from '../../../../services/voltRuntime/common/tools/browserRun.js';
import { TERMINAL_START_TOOL_NAME, TERMINAL_TOOLS as MANAGED_TERMINAL_TOOLS, TERMINAL_SEND_TOOL_NAME, APP_OPEN_TOOL_NAME } from '../../../../services/voltRuntime/common/terminalTools.js';
import { TASK_WATCH_TOOL_NAME, WATCHED_TASK_TOOLS } from '../../../../services/voltRuntime/common/terminals/watchedTasks.js';

/** The terminal tools and the watched task tools: rows named by their title. */
const TERMINAL_TOOLS = [...MANAGED_TERMINAL_TOOLS, ...WATCHED_TASK_TOOLS];
import { TICKET_TOOL_NAMES, ASK_QUESTION_TOOL_NAME, AWAIT_ANSWERS_TOOL_NAME, BROWSER_COMPARE_IMAGE_TOOL_NAME, COMMIT_PLAN_TOOL_NAMES, BROWSER_DEVTOOLS_TOOL_NAME, CANVAS_READ_TOOL_NAME, CANVAS_RENDER_TOOL_NAME, CANVAS_UPDATE_TOOL_NAME, BROWSER_NETWORK_TOOL_NAME, humanizeToolName, IMAGE_INSPECT_TOOL_NAME, isBrowserToolName, isRawToolName, MOCKUPS_TOOL_NAME, PREVIEW_HTML_TOOL_NAME, PULL_REQUEST_TOOL_NAMES, RENDER_CHART_TOOL_NAME, RENDER_HTML_TOOL_NAME, SCREENS_TOOL_NAME, splitMcpToolName, THREAD_TOOL_NAMES, VOLT_HOST_TOOLS, voltHostToolName } from '../../../../services/voltRuntime/common/hostTools.js';

/** How one of Volt's own MCP tools reads in the activity trail, the way Cursor words its browser actions. */
export interface IHostToolActivity {
	readonly tool: string;
	readonly label: string;
	readonly detail?: string;
	/** The question tool shows as the tray and the Answers card, not as a row. */
	readonly hidden?: boolean;
}

function parseRecord(input: string | undefined): Record<string, unknown> | undefined {
	if (!input?.trim().startsWith('{')) {
		return undefined;
	}
	try {
		const value = JSON.parse(input) as unknown;
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

function text(value: unknown, max = 80): string | undefined {
	const raw = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined;
	const clean = raw?.replace(/\s+/g, ' ').trim();
	if (!clean) {
		return undefined;
	}
	return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/**
 * The host tool behind a tool call and its arguments. Cursor starts the call as a bare "MCP: tool"
 * and later sends `{ providerIdentifier: 'volt', toolName, args }`; Claude names it
 * `mcp__volt__<tool>` and sends the arguments themselves.
 */
export function hostToolCall(name: string | undefined, title: string | undefined, input: string | undefined): { tool: string; args: Record<string, unknown> } | undefined {
	const rec = parseRecord(input);
	// Codex titles an MCP call with the call itself: `{"server":"volt","tool":"…","arguments":{…}}`.
	const codex = [parseRecord(title), parseRecord(name), rec].find(candidate => candidate?.server === 'volt' && typeof candidate.tool === 'string');
	if (codex) {
		const tool = voltHostToolName(codex.tool as string);
		const args = codex.arguments && typeof codex.arguments === 'object' && !Array.isArray(codex.arguments) ? codex.arguments as Record<string, unknown> : {};
		return tool ? { tool, args } : undefined;
	}
	const wrapped = rec && typeof rec.toolName === 'string' && (rec.providerIdentifier === 'volt' || rec.args !== undefined);
	const tool = voltHostToolName(name, title) ?? (wrapped ? voltHostToolName(rec.toolName as string) : undefined);
	if (!tool) {
		return undefined;
	}
	const args = wrapped && rec.args && typeof rec.args === 'object' ? rec.args as Record<string, unknown> : (rec && !wrapped ? rec : {});
	return { tool, args };
}

/** Volt's own tool behind a raw name (`mcp__volt__terminal_start`, `volt__terminal_start`, `volt: terminal_start`, `terminal_start`), if it is one. */
function terminalToolName(raw: string | undefined): string | undefined {
	const value = (raw ?? '').trim();
	const tail = value.includes(':') ? value.slice(value.lastIndexOf(':') + 1).trim() : value;
	const id = tail.replace(/^(?:mcp__volt__|volt__)/i, '').toLowerCase();
	return TERMINAL_TOOLS.some(tool => tool.name === id) ? id : undefined;
}

/**
 * A tool's raw name in words, so the transcript never shows `mcp__volt__wait_tasks`,
 * `volt__wait_tasks` or `list_dir`: Volt's tools read as their own title ("Waited for tasks",
 * "Started terminal"), others as their name spelled out ("mcp__aws-docs__search_docs" reads
 * "Search docs"). Undefined for a title that is already words ("Read file").
 */
export function friendlyToolTitle(raw: string | undefined): string | undefined {
	const value = (raw ?? '').trim();
	if (!value) {
		return undefined;
	}
	const terminal = terminalToolName(value);
	if (terminal) {
		return TERMINAL_TOOLS.find(tool => tool.name === terminal)?.title;
	}
	const split = splitMcpToolName(value);
	if (!split && !isRawToolName(value)) {
		return undefined;
	}
	const tool = split?.tool ?? value;
	const task = bareTaskToolName(tool);
	if (task) {
		return AGENT_TASK_TOOLS.find(info => info.name === task)?.title;
	}
	const host = voltHostToolName(tool);
	return (host ? VOLT_HOST_TOOLS.find(info => info.name === host)?.title : undefined) ?? humanizeToolName(tool);
}

/**
 * A tool named inside another call (a tool_batch's calls), always in words: "mcp__volt__find_files"
 * and "find_files" read "Find files", a Volt tool reads as its own title. Words stay as they are.
 */
export function toolNameInWords(raw: string | undefined): string {
	const value = (raw ?? '').trim();
	const friendly = friendlyToolTitle(value);
	if (friendly) {
		return friendly;
	}
	if (!/^[A-Za-z][\w.-]*$/.test(value)) {
		return value;
	}
	const host = voltHostToolName(value);
	return (host ? VOLT_HOST_TOOLS.find(info => info.name === host)?.title : undefined) ?? humanizeToolName(value);
}

/** Tool names a row lists at once before it says how many more there are. */
const BATCH_NAMES_SHOWN = 5;

/** "Workspace status, Find files, Instant grep": each tool once, in the order called; "+2 more" past the first five. */
function wordedToolList(names: readonly string[]): string | undefined {
	const unique = [...new Set(names.map(name => toolNameInWords(name)).filter(name => !!name))];
	if (!unique.length) {
		return undefined;
	}
	const more = unique.length - BATCH_NAMES_SHOWN;
	return more > 0 ? `${unique.slice(0, BATCH_NAMES_SHOWN).join(', ')}, +${more} more` : unique.join(', ');
}

/**
 * The tools of a tool_batch row, in words. Saved chats hold the row's detail as the raw names
 * ("mcp__volt__workspace_status, mcp__volt__find_files"): the call's own arguments win, else the
 * saved names are reworded.
 */
export function toolBatchDetail(args: Record<string, unknown> | undefined, saved?: string): string | undefined {
	const calls = Array.isArray(args?.calls) ? args.calls as { readonly tool?: unknown }[] : [];
	const named = calls.map(call => text(call?.tool, 80)).filter((name): name is string => !!name);
	if (named.length) {
		return wordedToolList(named);
	}
	if (!saved) {
		return undefined;
	}
	const listed = saved.split(/,\s*/).map(name => name.trim()).filter(name => !!name);
	// "+2 more" and a name cut short with "…" are not tool names: leave such a list as it was written.
	return listed.some(name => /^\+\d+ more$/.test(name) || name.endsWith('…')) ? saved : wordedToolList(listed);
}

/** A Volt tool row's detail as it is drawn: a tool_batch lists its tools in words, every other row keeps its own. */
export function hostToolRowDetail(tool: string | undefined, args: Record<string, unknown> | undefined, detail: string | undefined): string | undefined {
	return tool === 'tool_batch' ? toolBatchDetail(args, detail) ?? detail : detail;
}

/** How one call of a tool_batch ended. */
export type ToolBatchCallState = 'ok' | 'failed' | 'skipped';

export interface IToolBatchCall {
	/** The call's id in the batch ("1", "status"). */
	readonly id: string;
	/** The tool as the agent named it. */
	readonly tool: string;
	/** The tool in words. */
	readonly name: string;
	readonly state: ToolBatchCallState;
	/** What it returned, why it failed, or why it was not run. */
	readonly message: string;
}

export interface IToolBatchResult {
	readonly worked: number;
	readonly total: number;
	readonly calls: readonly IToolBatchCall[];
}

const BATCH_HEAD_RE = /^(\d+) of (\d+) calls? worked\.?$/;
const BATCH_CALL_RE = /^## ([^\s:]+): (\S+?)(?: \(its picture is shown if it is the first\))?$/;

/**
 * A tool_batch result as its calls. The tool writes "2 of 3 calls worked." and then, per call,
 * "## <id>: <tool>" over what it returned, "FAILED: <why>" or "Not run: <why>." (toolEngine.ts).
 * Undefined when the text is not that shape (a call's own output held a line that reads like a
 * heading, or the count does not match): the caller shows the text as it is.
 */
export function parseToolBatchResult(raw: string | undefined): IToolBatchResult | undefined {
	const lines = (raw ?? '').replace(/\r\n?/g, '\n').trim().split('\n');
	const head = BATCH_HEAD_RE.exec(lines[0]?.trim() ?? '');
	if (!head) {
		return undefined;
	}
	const sections: { readonly id: string; readonly tool: string; readonly body: string[] }[] = [];
	for (const line of lines.slice(1)) {
		const call = BATCH_CALL_RE.exec(line);
		if (call) {
			sections.push({ id: call[1], tool: call[2], body: [] });
		} else if (sections.length) {
			sections[sections.length - 1].body.push(line);
		} else if (line.trim()) {
			return undefined;
		}
	}
	const worked = Number(head[1]);
	const total = Number(head[2]);
	if (!sections.length || sections.length !== total || new Set(sections.map(section => section.id)).size !== total) {
		return undefined;
	}
	const calls = sections.map((section): IToolBatchCall => {
		const body = section.body.join('\n').trim();
		const failed = /^FAILED:\s*/.exec(body);
		const skipped = failed ? null : /^Not run:\s*/.exec(body);
		return {
			id: section.id,
			tool: section.tool,
			name: toolNameInWords(section.tool),
			state: failed ? 'failed' : skipped ? 'skipped' : 'ok',
			message: failed ? body.slice(failed[0].length) : skipped ? body.slice(skipped[0].length) : body,
		};
	});
	// The header counts the calls that worked: a different count means the sections were misread.
	return calls.filter(call => call.state === 'ok').length === worked ? { worked, total, calls } : undefined;
}

/** The managed terminal tools as rows: what started, what was typed, which app opened. */
export function describeTerminalToolActivity(name: string | undefined, title: string | undefined, input: string | undefined): { label: string; detail?: string } | undefined {
	const tool = terminalToolName(name) ?? terminalToolName(title);
	const label = tool && TERMINAL_TOOLS.find(info => info.name === tool)?.title;
	if (!tool || !label) {
		return undefined;
	}
	const args = parseRecord(input) ?? {};
	switch (tool) {
		case TERMINAL_START_TOOL_NAME:
		case TASK_WATCH_TOOL_NAME: return { label, detail: text(args.command, 80) };
		case TERMINAL_SEND_TOOL_NAME: return { label, detail: text(args.text, 60) };
		case APP_OPEN_TOOL_NAME: return { label, detail: text(args.target, 80) };
		default: return { label };
	}
}

/**
 * How a Volt tool that is no browser action counts in the trail: the commit review and watched jobs
 * are waits (`wait`), pull request, thread and memory tools are plain steps (`tool`). Undefined for
 * the browser, device and design tools, which count as browser actions.
 */
export function hostToolStepKind(tool: string | undefined): 'wait' | 'tool' | undefined {
	if (!tool) {
		return undefined;
	}
	if (isJobWatchToolName(tool) || isTimerToolName(tool)) {
		return 'wait';
	}
	if ((COMMIT_PLAN_TOOL_NAMES as readonly string[]).includes(tool)) {
		return tool === 'rename_branch' ? 'tool' : 'wait';
	}
	if ((PULL_REQUEST_TOOL_NAMES as readonly string[]).includes(tool) || (TICKET_TOOL_NAMES as readonly string[]).includes(tool) || (THREAD_TOOL_NAMES as readonly string[]).includes(tool) || isMemoryToolName(tool) || isProofToolName(tool)) {
		return 'tool';
	}
	// The interface an agent shows is drawn in the reply; waiting on it is a wait.
	if (isUiToolName(tool)) {
		return tool === UI_AWAIT_TOOL_NAME ? 'wait' : 'tool';
	}
	// Progress, and the media and Studio tools, touch no page.
	if (isProgressToolName(tool) || isTasksMetaToolName(tool) || tool === 'media_inspect' || tool.startsWith('video_') || tool.startsWith('studio_') || tool.startsWith('motion_') || tool.startsWith('office_') || tool.startsWith('tool_')) {
		return 'tool';
	}
	return undefined;
}

export function describeHostToolActivity(name: string | undefined, title: string | undefined, input: string | undefined): IHostToolActivity | undefined {
	const call = hostToolCall(name, title, input);
	if (!call) {
		return undefined;
	}
	const { tool, args } = call;
	if (tool === ASK_QUESTION_TOOL_NAME || tool === AWAIT_ANSWERS_TOOL_NAME) {
		return { tool, label: 'Asked questions', hidden: true };
	}
	// Design and debugging tools added after the browser actions below.
	if (tool === BROWSER_COMPARE_IMAGE_TOOL_NAME) {
		return { tool, label: 'Compared with design', detail: text(args.reference_path, 120) };
	}
	if (tool === BROWSER_NETWORK_TOOL_NAME) {
		return { tool, label: 'Read network' };
	}
	if (tool === BROWSER_DEVTOOLS_TOOL_NAME) {
		switch (args.action) {
			case 'storage': return { tool, label: 'Read site storage', detail: text(args.filter, 60) };
			case 'clear': return { tool, label: 'Cleared site data', detail: Array.isArray(args.what) ? args.what.filter((item): item is string => typeof item === 'string').join(', ') : undefined };
			case 'set_storage': return { tool, label: args.value === undefined ? 'Removed storage key' : 'Set storage key', detail: text(args.key, 60) };
			case 'hard_reload': return { tool, label: 'Hard reloaded page' };
			case 'inspect': return { tool, label: 'Inspected element', detail: text(args.selector, 60) ?? text(args.ref, 20) };
			case 'performance': return { tool, label: 'Measured performance' };
			default: return { tool, label: 'Opened DevTools' };
		}
	}
	if ((TICKET_TOOL_NAMES as readonly string[]).includes(tool)) {
		if (tool === 'log_ticket') {
			return { tool, label: 'Logged to ticket', detail: text(args.title, 80) };
		}
		const ticket = text(args.ticket, 80);
		return { tool, label: tool === 'link_ticket' ? 'Linked ticket' : tool === 'unlink_ticket' ? 'Unlinked ticket' : 'Read ticket', detail: ticket };
	}
	if ((PULL_REQUEST_TOOL_NAMES as readonly string[]).includes(tool)) {
		const which = typeof args.number === 'number' || (typeof args.number === 'string' && args.number) ? `#${args.number}` : text(args.url, 80);
		switch (tool) {
			case 'link_pull_request': return { tool, label: 'Linked pull request', detail: which };
			case 'unlink_pull_request': return { tool, label: 'Unlinked pull request', detail: which };
			case 'watch_pull_request': return { tool, label: 'Watching pull request', detail: which };
			case 'unwatch_pull_request': return { tool, label: 'Stopped watching', detail: which };
			default: return { tool, label: 'Listed pull requests' };
		}
	}
	if (isTasksMetaToolName(tool)) {
		// The Tasks card shows what it changed (which tasks can go to another agent, the order).
		return { tool, label: 'Described tasks', detail: args.order === 'sequential' ? 'in order' : args.order === 'free' ? 'any order' : undefined };
	}
	if (isProgressToolName(tool)) {
		// The stage it moved to shows in the side toolbar; the transcript keeps one quiet line.
		return { tool, label: args.done === true ? 'Finished progress' : 'Updated progress', detail: text(args.note, 60) ?? text(args.title, 60) };
	}
	if (isTimerToolName(tool)) {
		// "Set timer · Check deploy · every 1h": what it is for, then when, as the agent wrote it.
		const when = text(args.every, 20) ? `every ${text(args.every, 20)}` : text(args.after, 20) ? `in ${text(args.after, 20)}` : Array.isArray(args.delays) ? args.delays.filter(delay => typeof delay === 'string').slice(0, 4).join(', then ') : undefined;
		return tool === TIMER_SET_TOOL_NAME
			? { tool, label: 'Set timer', detail: [text(args.title, 60), when].filter(Boolean).join(' \u00b7 ') || undefined }
			: tool === TIMER_CANCEL_TOOL_NAME
				? { tool, label: 'Cancelled timer', detail: text(args.id, 20) }
				: { tool, label: 'Listed timers' };
	}
	if (isProofToolName(tool)) {
		return { tool, label: 'Attached proof', detail: text(args.title, 80) };
	}
	if (isUiToolName(tool)) {
		// The surface itself shows every update: the trail keeps one line for showing it and none for each change.
		switch (tool) {
			case UI_RENDER_TOOL_NAME: return { tool, label: 'Showed interface', detail: text(args.title, 80) ?? text(args.id, 40) };
			case UI_COMPONENTS_TOOL_NAME: return { tool, label: 'Read UI components', detail: text(args.component, 60) ?? text(args.recipe, 40) };
			case UI_READ_TOOL_NAME: return { tool, label: 'Read interface', detail: text(args.surface, 40) };
			case UI_ASK_TOOL_NAME: return { tool, label: 'Asked you', detail: text(args.question, 80) };
			default: return { tool, label: tool === UI_AWAIT_TOOL_NAME ? 'Waited for you' : 'Updated interface', detail: text(args.title, 60), hidden: true };
		}
	}
	if (isJobWatchToolName(tool)) {
		return tool === WATCH_JOB_TOOL_NAME
			? { tool, label: 'Watching job', detail: text(args.title, 60) ?? text(args.check, 80) }
			: { tool, label: 'Stopped watching job', detail: text(args.id, 20) };
	}
	if ((COMMIT_PLAN_TOOL_NAMES as readonly string[]).includes(tool)) {
		switch (tool) {
			case 'propose_commits': {
				const count = Array.isArray(args.commits) ? args.commits.length : 0;
				return { tool, label: 'Proposed commits', detail: count ? `${count} commit${count === 1 ? '' : 's'}` : undefined };
			}
			case 'await_commits': return { tool, label: 'Waiting for commit review' };
			default: return { tool, label: 'Renamed branch', detail: text(args.name, 80) };
		}
	}
	if ((THREAD_TOOL_NAMES as readonly string[]).includes(tool)) {
		return describeThreadActivity(tool, args);
	}
	if (isMemoryToolName(tool)) {
		switch (tool) {
			case 'memory_list': return { tool, label: 'Checked memories' };
			case 'memory_read': return { tool, label: 'Recalled memory', detail: text(args.name, 80) };
			case 'memory_write': return { tool, label: 'Saved memory', detail: text(args.name, 80) };
			case 'skill_write': return { tool, label: 'Saved skill', detail: text(args.name, 80) };
			default: return { tool, label: 'Deleted memory', detail: text(args.name, 80) };
		}
	}
	const device = describeDeviceActivity(tool, args);
	if (device) {
		return device;
	}
	if (tool === IMAGE_INSPECT_TOOL_NAME) {
		return { tool, label: 'Inspected image', detail: text(args.path, 120) };
	}
	if (tool === 'video_suggest_cuts') {
		const count = Array.isArray(args.cuts) ? args.cuts.length : 0;
		return { tool, label: count ? `Suggested ${count} cut${count === 1 ? '' : 's'}` : 'Suggested cuts', detail: text(args.path, 120) };
	}
	if (tool === 'video_edit_read') {
		return { tool, label: 'Read video edit', detail: text(args.path, 120) };
	}
	if (tool === 'video_edit_apply') {
		return { tool, label: args.export === true ? 'Exported video' : 'Edited video', detail: text(args.path, 120) };
	}
	if (tool === 'office_help') {
		return { tool, label: 'Read Office steps', detail: text(args.format, 20) };
	}
	if (tool === 'office_read') {
		return { tool, label: 'Read document', detail: text(args.path, 120) };
	}
	if (tool === 'office_edit') {
		const count = Array.isArray(args.steps) ? args.steps.length : 0;
		return { tool, label: args.create === true ? 'Made document' : count ? `Made ${count} change${count === 1 ? '' : 's'}` : 'Edited document', detail: text(args.path, 120) };
	}
	if (tool === 'office_file') {
		return { tool, label: { show: 'Opened document', versions: 'Listed versions', restore: 'Restored version', compare: 'Compared versions', export: 'Exported document' }[text(args.op, 20) ?? ''] ?? 'Opened document', detail: text(args.path, 120) };
	}
	if (tool === 'tool_find') {
		return { tool, label: 'Looked for a tool', detail: text(args.task, 100) ?? text(args.name, 60) };
	}
	if (tool === 'tool_batch') {
		// "Ran 3 tools together · Workspace status, Find files, Instant grep": the tools in words, never `mcp__volt__find_files`.
		const calls = Array.isArray(args.calls) ? args.calls.length : 0;
		return { tool, label: `Ran ${calls} tool${calls === 1 ? '' : 's'} together`, detail: toolBatchDetail(args) };
	}
	if (tool === 'tool_output') {
		return { tool, label: 'Read more of a long result', detail: text(args.grep, 80) };
	}
	if (tool === 'tool_report') {
		return { tool, label: 'Read tool use report' };
	}
	if (tool === 'motion_guide') {
		return { tool, label: 'Read craft guide', detail: text(args.topic, 40) };
	}
	if (tool === 'motion_assets') {
		const op = text(args.op, 20) ?? '';
		const label = { look: 'Studied photos', find: 'Searched assets', get: 'Got asset', capture: 'Captured page' }[op] ?? 'Looked up references';
		return { tool, label, detail: text(args.query, 80) ?? text(args.id, 80) ?? text(args.url, 100) ?? (Array.isArray(args.urls) ? `${args.urls.length} page${args.urls.length === 1 ? '' : 's'}` : undefined) };
	}
	if (tool === 'motion_open') {
		return { tool, label: args.template === undefined ? 'Opened film' : 'Started film', detail: text(args.path, 120) };
	}
	if (tool === 'motion_render') {
		const kind = text(args.kind, 20) ?? '';
		const label = { sheet: 'Looked at frames', check: 'Checked film', image: 'Rendered image', video: 'Rendered video', play: 'Played scene', site: 'Exported site' }[kind] ?? 'Rendered film';
		return { tool, label, detail: text(args.path, 120) ?? text(args.job, 40) };
	}
	if (tool === 'studio_open') {
		return { tool, label: Array.isArray(args.media) && args.media.length ? 'Made Studio project' : 'Opened Studio project', detail: text(args.path ?? (Array.isArray(args.media) ? args.media[0] : undefined), 120) };
	}
	if (tool === 'studio_read') {
		return { tool, label: 'Read timeline', detail: text(args.project, 120) };
	}
	if (tool === 'studio_capabilities') {
		return { tool, label: 'Read Studio capabilities' };
	}
	if (tool === 'studio_apply') {
		return { tool, label: args.propose === true ? 'Proposed timeline edit' : 'Edited timeline', detail: text(args.note, 120) ?? text(args.project, 120) };
	}
	if (tool === 'studio_history') {
		const action = text(args.action, 20);
		return { tool, label: action === 'undo' ? 'Undid timeline edit' : action === 'revert' ? 'Reverted timeline edit' : action === 'checkpoint' ? 'Saved timeline checkpoint' : action === 'restore' ? 'Restored timeline checkpoint' : 'Read timeline history', detail: text(args.name, 80) ?? text(args.project, 120) };
	}
	if (tool === 'studio_render') {
		const kind = text(args.kind, 20);
		return { tool, label: kind === 'export' ? 'Exported timeline' : kind === 'preview' ? 'Rendered preview' : kind === 'sheet' ? 'Rendered timeline frames' : 'Rendered timeline frame', detail: text(args.project, 120) };
	}
	if (tool === 'studio_analyze') {
		return { tool, label: typeof args.asset === 'string' ? 'Found shot changes' : args.scenes === true ? 'Measured sound and shots' : 'Measured timeline sound', detail: text(args.asset, 80) ?? text(args.project, 120) };
	}
	if (tool === 'media_inspect') {
		return { tool, label: /\.pdf$/i.test(text(args.path, 400) ?? '') ? 'Inspected PDF' : 'Inspected media', detail: text(args.path, 120) };
	}
	// The visual itself shows above the reply; the row only records that it was made.
	if (tool === RENDER_CHART_TOOL_NAME) {
		return { tool, label: 'Rendered chart', detail: text(args.title, 80) };
	}
	if (tool === RENDER_HTML_TOOL_NAME) {
		return { tool, label: 'Rendered page', detail: text(args.title, 80) };
	}
	if (tool === PREVIEW_HTML_TOOL_NAME) {
		return { tool, label: 'Previewed page', detail: typeof args.width === 'number' ? `${args.width}px` : undefined };
	}
	if (tool === MOCKUPS_TOOL_NAME) {
		const count = Array.isArray(args.options) ? args.options.length : 0;
		return { tool, label: count ? `Showed ${count} mockup${count === 1 ? '' : 's'}` : 'Showed mockups', detail: text(args.title, 80) };
	}
	if (tool === CANVAS_RENDER_TOOL_NAME) {
		const count = Array.isArray(args.frames) ? args.frames.length : 0;
		return { tool, label: count ? `Designed ${count} screen${count === 1 ? '' : 's'}` : 'Designed canvas', detail: text(args.title, 80) };
	}
	if (tool === CANVAS_UPDATE_TOOL_NAME) {
		return { tool, label: 'Updated canvas', detail: text(args.title, 80) };
	}
	if (tool === CANVAS_READ_TOOL_NAME) {
		return { tool, label: 'Read canvas', detail: Array.isArray(args.frames) ? args.frames.filter(frame => typeof frame === 'string').slice(0, 4).join(', ') : undefined };
	}
	if (tool === SCREENS_TOOL_NAME) {
		if (typeof args.job === 'string' && !args.title) {
			return { tool, label: 'Capturing screens' };
		}
		const count = Array.isArray(args.screens) ? args.screens.length : 0;
		return { tool, label: count > 1 ? `Captured ${count} screens` : 'Captured screens', detail: text(args.title, 80) ?? text(args.url, 80) ?? text(args.device, 60) };
	}
	const agentBrowser = describeAgentBrowserTool(tool, args);
	if (agentBrowser) {
		return agentBrowser;
	}
	if (!isBrowserToolName(tool)) {
		return undefined;
	}
	const target = parseLocator(args.target);
	const element = text(args.element) ?? (target ? describeLocator(target) : undefined);
	switch (tool) {
		case 'browser_navigate':
			return { tool, label: 'Navigated to', detail: text(args.url, 120) };
		case 'browser_snapshot':
			return { tool, label: 'Read page' };
		case 'browser_act': {
			const steps = stepCount(args);
			return { tool, label: args.run ? 'Ran saved flows' : 'Acted on page', detail: args.run ? [args.run].flat().join(', ') : steps ? `${steps} step${steps === 1 ? '' : 's'}` : undefined };
		}
		case 'browser_click':
			return { tool, label: args.doubleClick === true ? 'Double-clicked' : 'Clicked', detail: element ?? text(args.ref) };
		case 'browser_type': {
			const typed = text(args.text, 40);
			return { tool, label: 'Typed', detail: [typed ? `"${typed}"` : undefined, element ? `into ${element}` : undefined].filter(Boolean).join(' ') || undefined };
		}
		case 'browser_press_key':
			return { tool, label: 'Pressed', detail: text(args.key) };
		case 'browser_hover':
			return { tool, label: 'Hovered', detail: element ?? text(args.ref) };
		case 'browser_select_option': {
			const values = Array.isArray(args.values) ? args.values.map(value => String(value)).join(', ') : undefined;
			return { tool, label: 'Selected', detail: [text(values, 40), element ? `in ${element}` : undefined].filter(Boolean).join(' ') || undefined };
		}
		case 'browser_scroll': {
			const dy = typeof args.deltaY === 'number' ? args.deltaY : 0;
			return { tool, label: 'Scrolled', detail: element ?? (dy < 0 ? 'up' : 'down') };
		}
		case 'browser_resize':
			return args.reset === true || !(typeof args.width === 'number' && typeof args.height === 'number')
				? { tool, label: 'Reset viewport' }
				: { tool, label: 'Resized browser to', detail: `${args.width}×${args.height}` };
		case 'browser_wait_for': {
			const target = text(args.text) ?? text(args.textGone);
			if (target) {
				return { tool, label: args.text ? 'Waited for' : 'Waited for removal of', detail: `"${target}"` };
			}
			return { tool, label: 'Waited', detail: typeof args.time === 'number' ? `${args.time}s` : undefined };
		}
		case 'browser_evaluate':
			return { tool, label: 'Evaluated', detail: text(args.expression, 60) };
		case 'browser_console_messages':
			return { tool, label: 'Read console' };
		case 'browser_navigate_back':
			return { tool, label: 'Went back' };
		case 'browser_reload':
			return { tool, label: 'Reloaded page' };
		case 'browser_screenshot':
			return { tool, label: 'Took screenshot' };
	}
}

/** Scripted runs, mocks, emulation, audits and playgrounds, in the words a reader would use. */
function describeAgentBrowserTool(tool: string, args: Record<string, unknown>): IHostToolActivity | undefined {
	switch (tool) {
		case 'browser_run': {
			const steps = Array.isArray(args.steps) ? args.steps.length : 0;
			const asserts = Array.isArray(args.steps) ? args.steps.filter(step => step && typeof step === 'object' && /^(assert|expect|verify)$/i.test(String((step as Record<string, unknown>).action ?? ''))).length : 0;
			return { tool, label: 'Ran browser test', detail: `${steps} step${steps === 1 ? '' : 's'}${asserts ? `, ${asserts} check${asserts === 1 ? '' : 's'}` : ''}` };
		}
		case 'browser_status': return { tool, label: 'Checked browser' };
		case 'browser_mock': {
			const routes = Array.isArray(args.routes) ? args.routes.map(route => text((route as Record<string, unknown>)?.url, 40)).filter(Boolean) : [];
			return args.clear === true && !routes.length ? { tool, label: 'Cleared network mocks' } : { tool, label: 'Mocked', detail: routes.join(', ') || undefined };
		}
		case 'browser_emulate': return { tool, label: args.reset === true ? 'Reset emulation' : 'Emulated', detail: ['color_scheme', 'network', 'timezone', 'locale'].map(key => text(args[key])).filter(Boolean).join(', ') || (args.reduced_motion === true ? 'reduced motion' : undefined) };
		case 'browser_audit': return { tool, label: 'Audited page', detail: Array.isArray(args.checks) ? args.checks.join(', ') : undefined };
		case 'browser_import_cookies': return { tool, label: 'Asked to import cookies', detail: Array.isArray(args.sites) ? args.sites.map(site => text(site, 40)).filter(Boolean).join(', ') || undefined : undefined };
		case 'playground_create': return { tool, label: 'Created playground', detail: text(args.title, 60) };
		case 'playground_update': return { tool, label: 'Updated playground', detail: text(args.id) };
		case 'playground_list': return { tool, label: 'Listed playgrounds' };
		case 'playground_delete': return { tool, label: 'Deleted playground', detail: args.all === true ? 'all' : text(args.id) };
	}
	return undefined;
}

/** A chat id as a short tag (`…3f9a1c`); the row's result names the chat in full. */
function chatTag(value: unknown): string | undefined {
	const id = typeof value === 'string' ? value.replace(/^volt:\/\/session\//i, '').trim() : '';
	return id ? (id.length > 10 ? `…${id.slice(-6)}` : id) : undefined;
}

/** The orchestration tools: what the agent did to other chats, in the words of the sidebar. */
function describeThreadActivity(tool: string, args: Record<string, unknown>): IHostToolActivity {
	const chat = chatTag(args.thread_id);
	switch (tool) {
		case 'orchestrator_capabilities':
			return { tool, label: 'Read orchestration options' };
		case 'fleet_status':
			return { tool, label: 'Checked every project', detail: text(args.project, 60) };
		case 'fleet_find':
			return { tool, label: 'Searched Volt for context', detail: text(args.query ?? args.file ?? (args.port !== undefined ? `port ${String(args.port)}` : undefined), 60) };
		case 'volt_read':
			return { tool, label: 'Read from Volt', detail: text(typeof args.handle === 'string' ? args.handle.replace(/^volt[a-z-]*:\/\//i, '') : undefined, 60) };
		case 'thread_inspect':
			return { tool, label: chat ? (args.screenshot === true ? 'Captured chat\'s browser' : 'Inspected chat') : 'Inspected this chat', detail: chat };
		case 'thread_group': {
			const labels: Record<string, string> = { create: 'Made chat group', add: 'Added chats to group', remove: 'Removed chats from group', rename: 'Renamed chat group', delete: 'Deleted chat group' };
			return { tool, label: labels[String(args.action)] ?? 'Listed chat groups', detail: text(args.name ?? args.group, 60) };
		}
		case 'thread_list':
			return { tool, label: 'Listed chats', detail: text(args.query, 60) ?? (Array.isArray(args.status) ? args.status.join(', ') : undefined) };
		case 'thread_search':
			return { tool, label: 'Searched chats', detail: text(args.query, 60) ? `"${text(args.query, 60)}"` : undefined };
		case 'thread_read':
			return { tool, label: chat ? 'Read chat' : 'Read this chat', detail: chat };
		case 'thread_send':
			return { tool, label: args.mode === 'interrupt' || args.mode === 'restart' ? 'Interrupted chat with' : args.wait === true ? 'Asked chat' : 'Messaged chat', detail: text(args.message, 80) };
		case 'thread_wait': {
			const count = (Array.isArray(args.thread_ids) ? args.thread_ids.length : 0) + (args.thread_id ? 1 : 0);
			return { tool, label: count > 1 ? `Waited for ${count} chats` : 'Waited for chat', detail: count > 1 ? undefined : chatTag(args.thread_id ?? (Array.isArray(args.thread_ids) ? args.thread_ids[0] : undefined)) };
		}
		case 'thread_interrupt':
			return { tool, label: 'Stopped chat', detail: text(args.reason, 60) ?? chat };
		case 'thread_fork':
			return { tool, label: chat ? 'Forked chat' : 'Forked this chat', detail: [text(args.title, 50), text(args.model, 40)].filter(Boolean).join(' · ') || undefined };
		case 'thread_merge_back':
			return { tool, label: args.apply === true ? 'Merged chat back' : 'Sent fork summary', detail: chat };
		case 'thread_launch': {
			const models = Array.isArray(args.models) ? args.models.length : 0;
			return { tool, label: models > 1 ? `Launched ${models} chats` : 'Launched chat', detail: text(args.title, 60) };
		}
		case 'thread_update': {
			const labels: Record<string, string> = { rename: 'Renamed chat', pin: 'Pinned chat', unpin: 'Unpinned chat', archive: 'Archived chat', unarchive: 'Unarchived chat', settle: 'Settled chat', unsettle: 'Unsettled chat', snooze: 'Snoozed chat', unsnooze: 'Woke chat', mark_unread: 'Marked chat unread', mark_read: 'Marked chat read' };
			return { tool, label: labels[String(args.action)] ?? 'Updated chat', detail: args.action === 'rename' ? text(args.title, 60) : chat };
		}
		case 'thread_configure':
			return { tool, label: 'Switched chat model', detail: text(args.model, 60) };
		case 'queue_list':
			return { tool, label: 'Read queue', detail: chat };
		case 'queue_edit':
			return { tool, label: 'Edited queued message', detail: text(args.text, 60) };
		case 'queue_cancel':
			return { tool, label: args.all === true ? 'Cleared queue' : 'Removed queued message', detail: chat };
		case 'queue_reorder':
			return { tool, label: 'Reordered queue', detail: chat };
		case 'queue_send_now':
			return { tool, label: 'Sent queued message now', detail: chat };
		case 'queue_resume':
			return { tool, label: 'Resumed queue', detail: chat };
		case 'worktree_status':
			return { tool, label: 'Read checkout', detail: chat };
		case 'worktree_list':
			return { tool, label: 'Listed worktrees' };
		case 'worktree_handoff':
			return { tool, label: 'Moved chat', detail: chat };
	}
	return { tool, label: tool };
}

/** Steps in an act call: script lines (not comments) or JSON steps. */
function stepCount(args: Record<string, unknown>): number {
	if (typeof args.script === 'string') {
		return args.script.split('\n').filter(line => line.trim() && !/^\s*(#|\/\/)/.test(line)).length;
	}
	return Array.isArray(args.steps) ? args.steps.length : 0;
}

/** Simulator, emulator and window capture tools. */
function describeDeviceActivity(tool: string, args: Record<string, unknown>): IHostToolActivity | undefined {
	const device = text(args.device);
	const at = typeof args.x === 'number' && typeof args.y === 'number' ? `${Math.round(args.x)}, ${Math.round(args.y)}` : undefined;
	switch (tool) {
		case 'device_list': return { tool, label: 'Listed devices', detail: text(args.host) };
		case 'device_boot': return { tool, label: 'Booted', detail: device };
		case 'device_shutdown': return { tool, label: 'Shut down', detail: device };
		case 'device_screenshot': return { tool, label: 'Took device screenshot', detail: device };
		case 'device_snapshot': return { tool, label: 'Read device screen', detail: device };
		case 'device_act': {
			const steps = stepCount(args);
			return { tool, label: 'Acted on device', detail: [steps ? `${steps} step${steps === 1 ? '' : 's'}` : undefined, device ? `on ${device}` : undefined].filter(Boolean).join(' ') || undefined };
		}
		case 'device_tap': return { tool, label: 'Tapped', detail: [at, device ? `on ${device}` : undefined].filter(Boolean).join(' ') || undefined };
		case 'device_swipe': return { tool, label: 'Swiped', detail: device };
		case 'device_type': {
			const typed = text(args.text, 40);
			return { tool, label: 'Typed', detail: typed ? `"${typed}"` : undefined };
		}
		case 'device_press_button': return { tool, label: 'Pressed', detail: text(args.button) };
		case 'device_install_app': return { tool, label: 'Installed', detail: text(args.path, 120) };
		case 'device_launch_app': return { tool, label: 'Launched', detail: text(args.app, 120) };
		case 'device_set_posture': return { tool, label: 'Changed posture to', detail: args.posture === 'halfOpen' ? 'half open' : text(args.posture) };
		case 'desktop_apps': return { tool, label: 'Listed desktop apps' };
		case 'desktop_snapshot': return { tool, label: 'Read desktop app', detail: text(args.app) };
		case 'desktop_act': {
			const lines = stepCount(args);
			return { tool, label: 'Acted on desktop app', detail: [text(args.app), lines ? `${lines} step${lines === 1 ? '' : 's'}` : undefined].filter(Boolean).join(' · ') || undefined };
		}
		case 'window_list': return { tool, label: 'Listed windows' };
		case 'window_capture': return { tool, label: 'Captured window', detail: text(args.window) };
		case 'window_record_start': return { tool, label: 'Started recording', detail: text(args.window) };
		case 'window_record_stop': return { tool, label: 'Stopped recording' };
	}
	return undefined;
}

/** Two argument sets name the same call: the agent's echo of a host call may drop or reorder keys. */
export function sameHostToolArgs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const key of keys) {
		if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
			return false;
		}
	}
	return true;
}
