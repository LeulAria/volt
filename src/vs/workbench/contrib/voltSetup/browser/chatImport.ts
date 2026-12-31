/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter } from '../../../../base/common/async.js';
import { basename } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { agentSourceLabel, IVoltAgentSession, IVoltAgentTranscript, VOLT_AGENT_SESSION_SOURCES, VoltAgentReplyPart, VoltAgentSessionSource } from '../../../../platform/voltEditorImport/common/agentSessions.js';
import { IVoltEditorImportService, IVoltImportedFolder } from '../../../../platform/voltEditorImport/common/voltEditorImport.js';
import { AGENT_HISTORY_FORMAT_VERSION, AgentHistoryRecord, IAgentHistoryService, IAgentImportedChat, IAgentSessionWorkspace } from '../../../services/voltRuntime/common/history/agentHistory.js';
import type { AgentSegment } from '../../voltAgent/browser/blocks/agentBlocks.js';
import type { IAgentAssistantMessage, IAgentUserMessage } from '../../voltAgent/browser/editor/agentEditor.js';
import { assistantSummary } from '../../voltAgent/browser/history/agentHistoryCodec.js';
import { IVoltProjectsService } from '../../voltProjects/common/projects.js';

/** Chats written to the history in one go. */
const BATCH = 8;

/** The chat's id in Volt: the same session always gets the same one, so it is never imported twice. */
export function importedChatId(session: Pick<IVoltAgentSession, 'source' | 'id'>): string {
	return `import-${session.source}-${session.id.replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 128);
}

export function sourceLabel(source: VoltAgentSessionSource): string {
	return agentSourceLabel(source) ?? source;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Where an imported chat goes in Volt's sidebar: where it was in its own app when that has such a
 * place, else to Settled when it has been idle as long as Volt lets a chat of its own sit.
 */
export function importLifecycle(session: Pick<IVoltAgentSession, 'state' | 'updatedAt'>, now: number, autoSettleDays: number): NonNullable<IAgentImportedChat['lifecycle']> {
	const state = session.state;
	if (state?.archived) {
		return { archived: true };
	}
	if (state?.settled) {
		return { settled: true };
	}
	if (state?.snoozedUntil !== undefined && state.snoozedUntil > now) {
		return { snoozed: true, snoozedUntil: state.snoozedUntil };
	}
	if (state?.pinned) {
		return { pinned: true };
	}
	if (state?.active) {
		// Kept in the list by hand there: it stays until it is written to again.
		return { unsettledAt: now };
	}
	return autoSettleDays > 0 && now - session.updatedAt >= autoSettleDays * DAY_MS ? { settled: true } : {};
}

export function lifecycleLabel(lifecycle: NonNullable<IAgentImportedChat['lifecycle']>): string | undefined {
	return lifecycle.archived ? localize('voltImport.archived', "Archived")
		: lifecycle.settled ? localize('voltImport.settled', "Settled")
			: lifecycle.snoozed ? localize('voltImport.snoozed', "Snoozed")
				: lifecycle.pinned ? localize('voltImport.pinned', "Pinned") : undefined;
}

//#region Projects

/** A folder that can become a project, with the chats other agents had in it. */
export interface IImportProject {
	readonly path: string;
	readonly name: string;
	readonly gitRepo: boolean;
	/** Newest first. */
	readonly chats: readonly IVoltAgentSession[];
}

/** Projects with chats first, the most recently used one on top, then the other editors' recent folders in their order. */
export function importProjects(folders: readonly IVoltImportedFolder[], sessions: readonly IVoltAgentSession[]): IImportProject[] {
	const chats = new Map<string, IVoltAgentSession[]>();
	for (const session of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
		const list = chats.get(session.folder);
		if (list) {
			list.push(session);
		} else {
			chats.set(session.folder, [session]);
		}
	}
	return [
		...[...chats].map(([path, list]) => ({ path, name: basename(path) || path, gitRepo: list[0].gitRepo, chats: list })),
		...folders.filter(folder => !chats.has(folder.path)).map(folder => ({ path: folder.path, name: folder.name, gitRepo: folder.gitRepo, chats: [] })),
	];
}

/** The same chats by the app they are from, in the order apps are offered. */
export function importSources(projects: readonly IImportProject[]): { readonly source: VoltAgentSessionSource; readonly chats: readonly IVoltAgentSession[] }[] {
	const chats = projects.flatMap(project => project.chats).sort((a, b) => b.updatedAt - a.updatedAt);
	return VOLT_AGENT_SESSION_SOURCES.map(source => ({ source, chats: chats.filter(chat => chat.source === source) })).filter(group => group.chats.length);
}

export interface IImportFilter {
	readonly source: VoltAgentSessionSource | 'all';
	readonly query: string;
}

/** What the filter leaves: a project whose name or path matches keeps all its chats, else only those that match. */
export function filterProjects(projects: readonly IImportProject[], filter: IImportFilter): IImportProject[] {
	const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
	const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
	const out: IImportProject[] = [];
	for (const project of projects) {
		const ofSource = filter.source === 'all' ? project.chats : project.chats.filter(chat => chat.source === filter.source);
		if (filter.source !== 'all' && !ofSource.length) {
			continue;
		}
		const own = matches(`${project.name} ${project.path}`);
		const chats = own ? ofSource : ofSource.filter(chat => matches(`${chat.title} ${project.name}`));
		if (own || chats.length) {
			out.push(chats === project.chats ? project : { ...project, chats });
		}
	}
	return out;
}

export type CheckState = 'on' | 'mixed' | 'off';

/** What is ticked for import. A chat brings its project; only a project without chats is ticked for itself. */
export class ImportSelection {
	private readonly projects = new Set<string>();
	private readonly chats = new Set<string>();

	constructor(private readonly isAdded: (path: string) => boolean) { }

	chatsState(chats: readonly IVoltAgentSession[]): CheckState {
		const ticked = chats.filter(chat => this.hasChat(chat)).length;
		return !ticked ? 'off' : ticked === chats.length ? 'on' : 'mixed';
	}

	projectState(project: IImportProject): CheckState {
		return project.chats.length ? this.chatsState(project.chats) : this.isAdded(project.path) || this.projects.has(project.path) ? 'on' : 'off';
	}

	hasChat(chat: IVoltAgentSession): boolean {
		return this.chats.has(importedChatId(chat));
	}

	setChats(chats: readonly IVoltAgentSession[], on: boolean): void {
		for (const chat of chats) {
			this.chats[on ? 'add' : 'delete'](importedChatId(chat));
		}
	}

	setProject(project: IImportProject, on: boolean): void {
		if (!project.chats.length) {
			this.projects[on ? 'add' : 'delete'](project.path);
		}
		this.setChats(project.chats, on);
	}

	/** The new projects this brings, and the ticked chats. */
	picked(projects: readonly IImportProject[]): { readonly folders: readonly string[]; readonly chats: readonly IVoltAgentSession[] } {
		return {
			folders: projects.filter(project => !this.isAdded(project.path) && (this.projects.has(project.path) || project.chats.some(chat => this.hasChat(chat)))).map(project => project.path),
			chats: projects.flatMap(project => project.chats.filter(chat => this.hasChat(chat))),
		};
	}
}

//#endregion

//#region Chats

function segment(part: VoltAgentReplyPart): AgentSegment {
	if (part.kind === 'text') {
		return { kind: 'text', text: part.text };
	}
	const detail = part.path ? basename(part.path) : part.detail;
	const row = { ...(detail ? { detail } : {}), ...(part.path ? { path: part.path } : {}), toolName: part.name };
	switch (part.tool) {
		case 'read': return { kind: 'activity', item: { kind: 'read', label: localize('voltImport.read', "Read"), ...row } };
		case 'search': return { kind: 'activity', item: { kind: 'search', label: localize('voltImport.searched', "Searched"), ...row } };
		case 'edit': return { kind: 'activity', item: { kind: 'note', label: localize('voltImport.edited', "Edited"), ...row } };
		case 'run': return { kind: 'activity', item: { kind: 'note', label: localize('voltImport.ran', "Ran"), ...row } };
		case 'other': return { kind: 'activity', item: { kind: 'note', label: part.name, ...row } };
	}
}

/** The chat as Volt's history keeps it, with its own dates. Undefined when nobody wrote anything in it. */
export function chatRecords(session: IVoltAgentSession, transcript: IVoltAgentTranscript, workspace: IAgentSessionWorkspace): AgentHistoryRecord[] | undefined {
	if (!transcript.turns.length) {
		return undefined;
	}
	const { model, resume } = transcript;
	const providerId = transcript.providerId ?? resume?.providerId;
	const createdAt = session.createdAt || transcript.turns[0].at;
	const records: AgentHistoryRecord[] = [
		{ type: 'header', version: AGENT_HISTORY_FORMAT_VERSION, id: importedChatId(session), createdAt, workspace },
		{
			type: 'meta', at: createdAt, agentTitle: session.title, ...(model ? { model } : {}),
			importedFrom: { source: session.source, turns: transcript.turns.length, ...(model ? { model } : {}), ...(providerId ? { providerId } : {}), ...(resume ? { resume } : {}) },
		},
	];
	transcript.turns.forEach((turn, index) => {
		const id = `imported-${index + 1}`;
		const at = turn.at || createdAt;
		const user: IAgentUserMessage = { kind: 'user', id, text: turn.prompt };
		records.push({ type: 'user', turn: id, at, text: turn.prompt, message: user });
		if (!turn.reply.length && index < transcript.turns.length - 1) {
			return;
		}
		// A last prompt nobody answered gets an empty reply: the chat is over, not interrupted and waiting for the user.
		const endedAt = Math.max(at, turn.endedAt);
		const text = turn.reply.flatMap(part => part.kind === 'text' ? [part.text] : []).join('\n\n');
		const reply: IAgentAssistantMessage = {
			kind: 'agent', id, title: '', steps: [], blockState: {}, text, segments: turn.reply.map(segment),
			// Some apps keep no times for the replies: better none than a made-up "Worked for".
			...(endedAt - at >= 1000 ? { startedAt: at, durationMs: endedAt - at } : {}),
			endedAt, outcome: 'done', imported: true,
		};
		const summary = assistantSummary(reply, text);
		records.push({ type: 'agent', turn: id, at: endedAt, final: true, status: 'done', text, ...(summary ? { summary } : {}), message: reply });
	});
	return records;
}

export interface IChatImportResult {
	readonly imported: number;
	readonly failed: number;
}

/** Copies chats into Volt's history. The sessions they come from are only read. */
export async function importChats(
	sessions: readonly IVoltAgentSession[],
	services: { readonly reader: IVoltEditorImportService; readonly history: IAgentHistoryService; readonly projects: IVoltProjectsService },
	autoSettleDays: number,
	onProgress: (done: number) => void,
): Promise<IChatImportResult> {
	let done = 0;
	let imported = 0;
	let failed = 0;
	const now = Date.now();
	const limiter = new Limiter<IAgentImportedChat | undefined>(4);
	try {
		for (let start = 0; start < sessions.length; start += BATCH) {
			const batch = await Promise.all(sessions.slice(start, start + BATCH).map(session => limiter.queue(async () => {
				try {
					const transcript = await services.reader.agentTranscript(session.source, session.id);
					const project = services.projects.add(URI.file(session.folder), { source: 'local' });
					const records = transcript && chatRecords(session, transcript, { id: project.id, label: project.name, folders: [project.uri.fsPath] });
					failed += records ? 0 : 1;
					return records && { records, lifecycle: importLifecycle({ state: session.state, updatedAt: transcript!.turns.at(-1)!.endedAt || session.updatedAt }, now, autoSettleDays) };
				} catch {
					failed++;
					return undefined;
				} finally {
					onProgress(++done);
				}
			})));
			const chats = batch.filter((chat): chat is IAgentImportedChat => !!chat);
			try {
				imported += (await services.history.importChats(chats)).length;
			} catch {
				failed += chats.length;
			}
		}
	} finally {
		limiter.dispose();
	}
	return { imported, failed };
}

//#endregion
