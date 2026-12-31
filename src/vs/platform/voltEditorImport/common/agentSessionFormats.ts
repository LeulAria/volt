/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { contentText, ISessionHead, IVoltAgentTranscript, IVoltSessionState, Json, jsonLines, parseJson, record, spread, str, time, toolPart, TurnBuilder, typedPrompt } from './agentSessions.js';

/**
 * More agents' chat files (see `agentSessions.ts`):
 *
 * - Cursor: `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`; older chats in the
 *   editor's `state.vscdb` (`composerData:<id>`, `bubbleId:<id>:<bubble>`)
 * - Gemini CLI: `~/.gemini/tmp/<project>/chats/session-*.json[l]` (chatRecordingTypes.ts in google-gemini/gemini-cli)
 * - Pi: `~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl` (docs/session-format.md in earendil-works/pi)
 * - Antigravity: `~/.gemini/antigravity*\/conversations/<id>.db`, protobuf steps in SQLite. Its older
 *   `.pb` files are encrypted by the app and are not read.
 * - T3 Code: `~/.t3/userdata/statev2.sqlite`, before that `state.sqlite`
 */

/** Volt's own runs of these CLIs open with one of its notes, or are its Tab predictor. */
const VOLT_RUN = /\[Volt\] |<volt_workspace\b|You are Volt's /;

export function isVoltRun(text: string): boolean {
	return VOLT_RUN.test(text);
}

//#region Cursor

/** `Tuesday, Sep 22, 2026, 9:15 PM (UTC+9)`, as Cursor stamps each prompt. */
export function cursorTime(text: string): number | undefined {
	const match = /<timestamp>\s*(?:\w+,\s*)?(\w+ \d+, \d+), (\d+:\d+ [AP]M) \(UTC(?:([+-])(\d+)(?::(\d+))?)?\)/.exec(text);
	if (!match) {
		return undefined;
	}
	const [, date, clock, sign, hours, minutes] = match;
	return time(`${date} ${clock} GMT${sign ? `${sign}${hours.padStart(2, '0')}${(minutes ?? '00').padStart(2, '0')}` : ''}`);
}

export function cursorHead(text: string): ISessionHead {
	for (const entry of jsonLines(text)) {
		if (entry.role === 'user') {
			const raw = contentText(record(entry.message)?.content, ['text']);
			const firstPrompt = typedPrompt(raw);
			if (firstPrompt || isVoltRun(raw)) {
				return { firstPrompt, createdAt: cursorTime(raw), skip: isVoltRun(raw) };
			}
		}
	}
	return {};
}

export function cursorTranscript(text: string, createdAt: number, updatedAt: number): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	let stamped = false;
	for (const entry of jsonLines(text)) {
		const content = record(entry.message)?.content;
		if (entry.role === 'user') {
			const raw = contentText(content, ['text']);
			const prompt = typedPrompt(raw);
			if (prompt) {
				const at = cursorTime(raw);
				stamped ||= at !== undefined;
				turns.prompt(prompt, at ?? turns.lastAt ?? createdAt);
			}
		} else if (entry.role === 'assistant') {
			for (const block of Array.isArray(content) ? content : []) {
				const item = record(block);
				if (item?.type === 'text' && str(item.text)?.trim()) {
					turns.add({ kind: 'text', text: String(item.text) }, undefined);
				} else if (item?.type === 'tool_use' && str(item.name)) {
					turns.add(toolPart(String(item.name), item.input), undefined);
				}
			}
		}
	}
	return stamped ? turns.done() : spread(turns.done(), createdAt, updatedAt);
}

/** The workspace folder's name in `~/.cursor/projects`: every run of other characters is one dash. */
export function cursorFolderName(path: string): string {
	return path.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export interface ICursorComposer {
	readonly id: string;
	readonly name?: string;
	readonly folder?: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly archived: boolean;
	readonly subagent: boolean;
}

/** One entry of the editor's chat list (`composerHeaders`). */
export function cursorComposer(value: unknown): ICursorComposer | undefined {
	const header = record(typeof value === 'string' ? parseJson(value) : value);
	const id = str(header?.composerId);
	if (!header || !id) {
		return undefined;
	}
	const uri = record(record(header.workspaceIdentifier)?.uri);
	return {
		id,
		name: str(header.name)?.trim(),
		folder: str(uri?.fsPath) ?? str(uri?.path),
		createdAt: time(header.createdAt),
		updatedAt: time(header.lastUpdatedAt),
		archived: header.isArchived === true,
		subagent: !!record(header.subagentInfo) || header.isDraft === true,
	};
}

/** The messages of a chat kept in the editor's database, oldest first. */
export function cursorBubbleIds(composerData: string): string[] {
	const headers = record(parseJson(composerData))?.fullConversationHeadersOnly;
	return Array.isArray(headers) ? headers.map(header => str(record(header)?.bubbleId)).filter((id): id is string => !!id) : [];
}

export function cursorBubbles(composerData: string, bubbles: readonly (string | undefined)[], createdAt: number, updatedAt: number): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	turns.model = str(record(record(parseJson(composerData))?.modelConfig)?.modelName);
	for (const raw of bubbles) {
		const bubble = raw ? record(parseJson(raw)) : undefined;
		const text = str(bubble?.text) ?? '';
		if (bubble?.type === 1) {
			const prompt = typedPrompt(text);
			if (prompt) {
				turns.prompt(prompt, 0);
			}
		} else if (bubble?.type === 2) {
			if (text.trim()) {
				turns.add({ kind: 'text', text }, undefined);
			}
			const tool = record(bubble.toolFormerData);
			if (str(tool?.name)) {
				turns.add(toolPart(String(tool!.name), tool!.rawArgs ?? tool!.params), undefined);
			}
		}
	}
	return spread(turns.done(), createdAt, updatedAt);
}

//#endregion

//#region Gemini CLI

export interface IGeminiSession {
	readonly id: string;
	readonly projectHash?: string;
	readonly folder?: string;
	readonly title?: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly subagent: boolean;
	readonly transcript: IVoltAgentTranscript;
}

function geminiText(content: unknown): string {
	if (typeof content === 'string') {
		return content;
	}
	return (Array.isArray(content) ? content : [content]).map(part => typeof part === 'string' ? part : str(record(part)?.text) ?? (record(part)?.inlineData ? '[Image]' : '')).filter(Boolean).join('\n');
}

/** One session file: a single JSON document in older versions, records appended as JSONL since. */
export function geminiSession(text: string): IGeminiSession | undefined {
	let meta: Json = {};
	let messages: Json[] = [];
	const whole = record(parseJson(text));
	if (whole && Array.isArray(whole.messages)) {
		meta = whole;
		messages = whole.messages.map(record).filter((message): message is Json => !!message);
	} else {
		for (const entry of jsonLines(text)) {
			const set = record(entry.$set);
			const patch = record(entry.$patch);
			if (set) {
				meta = { ...meta, ...set };
				if (Array.isArray(set.messages)) {
					messages = set.messages.map(record).filter((message): message is Json => !!message);
				}
			} else if (typeof entry.$rewindTo === 'string') {
				// Back to just before that message.
				const index = messages.findIndex(message => message.id === entry.$rewindTo);
				messages.length = Math.max(0, index);
			} else if (patch) {
				const removed = new Set(Array.isArray(patch.removeIds) ? patch.removeIds : []);
				messages = messages.filter(message => !removed.has(message.id));
			} else if (str(entry.id) && str(entry.type)) {
				const index = messages.findIndex(message => message.id === entry.id);
				if (index >= 0) {
					messages[index] = entry;
				} else {
					messages.push(entry);
				}
			} else if (str(entry.sessionId)) {
				meta = { ...entry, ...meta };
			}
		}
	}
	const id = str(meta.sessionId);
	if (!id) {
		return undefined;
	}
	const turns = new TurnBuilder();
	for (const message of messages) {
		const at = time(message.timestamp);
		if (message.type === 'user') {
			const prompt = typedPrompt(geminiText(message.displayContent ?? message.content));
			if (prompt && !/^\/(?:quit|exit|clear|help|model|auth|stats)\b/.test(prompt)) {
				turns.prompt(prompt, at ?? 0);
			}
		} else if (message.type === 'gemini') {
			turns.model = str(message.model) ?? turns.model;
			const said = geminiText(message.content).trim();
			if (said) {
				turns.add({ kind: 'text', text: said }, at);
			}
			for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
				const item = record(call);
				if (str(item?.name)) {
					turns.add(toolPart(String(item!.name), item!.args), time(item!.timestamp) ?? at);
				}
			}
		}
	}
	return {
		id,
		projectHash: str(meta.projectHash),
		folder: Array.isArray(meta.directories) ? str(meta.directories[0]) : undefined,
		title: str(meta.summary)?.trim(),
		createdAt: time(meta.startTime),
		updatedAt: time(meta.lastUpdated),
		subagent: meta.kind === 'subagent',
		transcript: turns.done(),
	};
}

//#endregion

//#region Pi

export function piHead(text: string): ISessionHead & { readonly id?: string } {
	let head: (ISessionHead & { readonly id?: string }) | undefined;
	for (const entry of jsonLines(text)) {
		if (!head) {
			if (entry.type !== 'session') {
				return { skip: true };
			}
			head = { id: str(entry.id), cwd: str(entry.cwd), createdAt: time(entry.timestamp) };
			continue;
		}
		const message = record(entry.message);
		if (entry.type === 'message' && message?.role === 'user') {
			const raw = contentText(message.content, ['text']);
			const firstPrompt = typedPrompt(raw);
			if (firstPrompt || isVoltRun(raw)) {
				return { ...head, firstPrompt, skip: isVoltRun(raw) };
			}
		}
	}
	return head ?? { skip: true };
}

/** The name given with `/name`, the latest one. */
export function piTitle(text: string): string | undefined {
	let title: string | undefined;
	for (const entry of jsonLines(text)) {
		title = entry.type === 'session_info' ? str(entry.name)?.trim() : title;
	}
	return title;
}

/** Entries form a tree; the chat is the path from the last one up. */
export function piTranscript(text: string): IVoltAgentTranscript {
	const entries: Json[] = [];
	const byId = new Map<string, Json>();
	for (const entry of jsonLines(text)) {
		if (entry.type !== 'session') {
			entries.push(entry);
			if (str(entry.id)) {
				byId.set(String(entry.id), entry);
			}
		}
	}
	let path = entries;
	const last = entries.at(-1);
	if (last && str(last.id)) {
		path = [];
		for (let entry: Json | undefined = last, steps = 0; entry && steps <= entries.length; steps++) {
			path.unshift(entry);
			entry = str(entry.parentId) ? byId.get(String(entry.parentId)) : undefined;
		}
	}
	const turns = new TurnBuilder();
	for (const entry of path) {
		const message = record(entry.message);
		if (entry.type !== 'message' || !message) {
			continue;
		}
		const at = time(message.timestamp) ?? time(entry.timestamp);
		if (message.role === 'user') {
			const prompt = typedPrompt(contentText(message.content, ['text']));
			if (prompt) {
				turns.prompt(prompt, at ?? 0);
			}
		} else if (message.role === 'assistant') {
			turns.model = str(message.model) ?? turns.model;
			for (const block of Array.isArray(message.content) ? message.content : []) {
				const item = record(block);
				if (item?.type === 'text' && str(item.text)?.trim()) {
					turns.add({ kind: 'text', text: String(item.text) }, at);
				} else if (item?.type === 'toolCall' && str(item.name)) {
					turns.add(toolPart(String(item.name), item.arguments), at);
				}
			}
		}
	}
	return turns.done();
}

//#endregion

//#region Antigravity

type ProtoValue = number | Uint8Array;

/** The fields of one protobuf message, undecoded; undefined when the bytes are not one. */
function protoFields(bytes: Uint8Array): Map<number, ProtoValue[]> | undefined {
	const fields = new Map<number, ProtoValue[]>();
	let offset = 0;
	const varint = () => {
		let value = 0;
		for (let scale = 1; ; scale *= 128) {
			if (offset >= bytes.length || scale > 2 ** 63) {
				throw new Error('cut');
			}
			const byte = bytes[offset++];
			value += (byte & 127) * scale;
			if (byte < 128) {
				return value;
			}
		}
	};
	try {
		while (offset < bytes.length) {
			const key = varint();
			const field = Math.floor(key / 8);
			let value: ProtoValue;
			switch (key % 8) {
				case 0: value = varint(); break;
				case 1: value = bytes.subarray(offset, offset += 8); break;
				case 2: { const length = varint(); value = bytes.subarray(offset, offset += length); break; }
				case 5: value = bytes.subarray(offset, offset += 4); break;
				default: return undefined;
			}
			if (!field || offset > bytes.length) {
				return undefined;
			}
			fields.set(field, [...fields.get(field) ?? [], value]);
		}
	} catch {
		return undefined;
	}
	return fields;
}

function protoMessage(parent: Map<number, ProtoValue[]> | undefined, field: number): Map<number, ProtoValue[]> | undefined {
	const value = parent?.get(field)?.[0];
	return value instanceof Uint8Array ? protoFields(value) : undefined;
}

function protoText(parent: Map<number, ProtoValue[]> | undefined, field: number): string {
	const value = parent?.get(field)?.[0];
	return value instanceof Uint8Array ? VSBuffer.wrap(value).toString() : '';
}

/** Step kinds: what the user wrote, and what the model said and called. The rest are the calls' results. */
const ANTIGRAVITY_USER = 14;
const ANTIGRAVITY_MODEL = 15;

export interface IAntigravityStep {
	readonly step_type: number;
	readonly step_payload: Uint8Array | null;
}

export function antigravityTranscript(steps: readonly IAntigravityStep[]): IVoltAgentTranscript & { readonly voltRun: boolean } {
	const turns = new TurnBuilder();
	let voltRun = false;
	for (const step of steps) {
		const payload = step.step_payload ? protoFields(step.step_payload) : undefined;
		if (!payload) {
			continue;
		}
		const seconds = protoMessage(protoMessage(payload, 5), 1)?.get(1)?.[0];
		const at = typeof seconds === 'number' ? seconds * 1000 : undefined;
		if (step.step_type === ANTIGRAVITY_USER) {
			const raw = protoText(protoMessage(payload, 19), 2);
			voltRun ||= isVoltRun(raw);
			const prompt = typedPrompt(raw);
			if (prompt) {
				turns.prompt(prompt, at ?? turns.lastAt ?? 0);
			}
		} else if (step.step_type === ANTIGRAVITY_MODEL) {
			const response = protoMessage(payload, 20);
			const said = protoText(response, 1).trim();
			if (said) {
				turns.add({ kind: 'text', text: said }, at);
			}
			for (const call of response?.get(7) ?? []) {
				const fields = call instanceof Uint8Array ? protoFields(call) : undefined;
				const name = protoText(fields, 2);
				if (name) {
					turns.add(toolPart(name, protoText(fields, 3)), at);
				}
			}
		}
	}
	return { ...turns.done(), voltRun };
}

/** The workspace folder in a conversation's own metadata, as a `file://` URI. */
export function antigravityWorkspace(blob: Uint8Array): string | undefined {
	const uri = protoText(protoMessage(protoFields(blob), 1), 1);
	return uri.startsWith('file://') ? uri : undefined;
}

//#endregion

//#region T3 Code

/** Volt's agent id for a T3 Code or Synara provider. */
const THREAD_AGENTS: Readonly<Record<string, string>> = {
	claudeAgent: 'claude-code', claude: 'claude-code', codex: 'codex', grok: 'grok', cursor: 'cursor-acp', cursorAgent: 'cursor-acp', opencode: 'opencode', pi: 'pi', antigravity: 'antigravity', gemini: 'antigravity',
};

export function threadAgent(provider: unknown): string | undefined {
	return typeof provider === 'string' && Object.prototype.hasOwnProperty.call(THREAD_AGENTS, provider) ? THREAD_AGENTS[provider] : undefined;
}

/** Where a thread sits in T3 Code's (and Synara's) sidebar. */
export function threadState(fields: { readonly archivedAt?: unknown; readonly settledAt?: unknown; readonly settledOverride?: unknown; readonly snoozedUntil?: unknown; readonly pinned?: unknown }, now: number): IVoltSessionState | undefined {
	const snoozedUntil = time(fields.snoozedUntil);
	const settled = fields.settledOverride === 'settled' || (fields.settledOverride !== 'active' && !!fields.settledAt);
	const state = {
		...(fields.archivedAt ? { archived: true } : {}),
		...(settled ? { settled: true } : {}),
		...(!settled && snoozedUntil && snoozedUntil > now ? { snoozedUntil } : {}),
		...(fields.pinned && !settled ? { pinned: true } : {}),
		// Kept in the list by hand there: it is not settled for its age here.
		...(fields.settledOverride === 'active' ? { active: true } : {}),
	};
	return Object.keys(state).length ? state : undefined;
}

export interface IT3Thread {
	readonly id: string;
	readonly title?: string;
	readonly projectId?: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly model?: string;
	readonly providerId?: string;
	readonly state?: IVoltSessionState;
	/** The CLI session it was imported from by T3 Code itself. */
	readonly importedId?: string;
	/** A subagent's thread, or a deleted one. */
	readonly hidden: boolean;
}

export function t3Thread(payload: string, now: number): IT3Thread | undefined {
	const thread = record(parseJson(payload));
	const id = str(thread?.id);
	if (!thread || !id) {
		return undefined;
	}
	return {
		id,
		title: str(thread.title)?.trim(),
		projectId: str(thread.projectId),
		createdAt: time(thread.createdAt),
		updatedAt: time(thread.updatedAt),
		model: str(record(thread.modelSelection)?.model),
		providerId: threadAgent(record(thread.modelSelection)?.instanceId) ?? threadAgent(thread.providerInstanceId),
		state: threadState({ ...thread, pinned: thread.pinnedAt }, now),
		importedId: /^import:[^:]+:(?:.*:)?([0-9a-f-]{36})$/i.exec(id)?.[1],
		hidden: !!thread.deletedAt || !!record(thread.lineage)?.parentThreadId,
	};
}

/** One row of a thread: a message, or a tool call between them. */
export interface IT3Row {
	readonly kind: string;
	readonly text: string | null;
	readonly at: string;
	readonly name: string | null;
	readonly path: string | null;
}

export function t3Transcript(rows: readonly IT3Row[], model: string | undefined): IVoltAgentTranscript {
	const turns = new TurnBuilder();
	turns.model = model;
	for (const row of rows) {
		const at = time(row.at);
		switch (row.kind) {
			case 'user': {
				const prompt = typedPrompt(row.text ?? '');
				if (prompt) {
					turns.prompt(prompt, at ?? 0);
				}
				break;
			}
			case 'assistant':
				if (row.text?.trim()) {
					turns.add({ kind: 'text', text: row.text }, at);
				}
				break;
			case 'command_execution': turns.add(toolPart('shell', { command: row.text ?? '' }), at); break;
			case 'file_change': turns.add(toolPart('edit', { file_path: row.path ?? '' }), at); break;
			case 'web_search': turns.add(toolPart('web_search', row.text ?? ''), at); break;
			case 'dynamic_tool': turns.add(toolPart(row.name ?? 'tool', row.text ?? ''), at); break;
		}
	}
	return turns.done();
}

//#endregion
