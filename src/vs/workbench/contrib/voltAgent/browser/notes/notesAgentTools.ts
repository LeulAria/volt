/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolProvider, IVoltHostToolResult, IVoltVisualRef } from '../../../../services/voltRuntime/common/hostTools.js';
import { INoteMeta } from '../../common/notes/notesModel.js';
import { openInChatTools } from '../workspace/agentSurfaceHost.js';
import { addNoteOutline, describeNoteForAgent, INoteSection, NOTE_HINT_MAX, NOTE_OUTLINE_MAX, noteSections, noteSkeletonHtml, normalizeSectionId, writeNoteSection } from './notesAgentDoc.js';
import { NotesEditor } from './notesEditor.js';
import { NotesEditorInput } from './notesInput.js';
import { IVoltNotesService } from './notesService.js';
import { noteDisplayTitle } from './notesSidebar.js';

export const NOTE_WRITE_TOOL_NAME = 'note_write';
export const NOTE_READ_TOOL_NAME = 'note_read';

const MAX_MARKDOWN = 60_000;
const MAX_TITLE = 120;

export const NOTE_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: NOTE_WRITE_TOOL_NAME,
		title: 'Wrote in a note',
		group: 'visuals',
		approvalInReadOnlyModes: 'writes in your notes',
		description: [
			'Write a document in a note beside the chat (Volt Notes: a rich-text page the user reads, edits, formats and sends back to you), where the user watches you write it. Use it when the user asks you to write something they will read and keep that is not a file of the project: a spec, a PRD, a proposal, a brief, a report, a plan, an essay, a script for a talk or video, a letter. For a README, docs or any file that belongs in the repo, write the file instead.',
			'Work in two steps, like a writer. First call it with `title` and `outline` (one short line per section saying what it will cover, 3 to 12 sections): the note opens beside the chat with the title and a grey placeholder per section, so the user sees the whole plan at once. Then call it once per section, in order, with `section` (the id you got back: "s1", "s2", ...) and `markdown`: that section is typed into its place while the user watches. Do your research for a section before you write it, and write each section in its own call rather than all at once: the visible progress is the point.',
			'A section\'s markdown starts with its heading (`## Pitch`) and takes paragraphs, bold and italic, lists, checklists (`- [ ]`), tables, quotes and code. Write real content, not a summary of what you would write. The note\'s title is its first line, so do not repeat it.',
			'To change a section later, call it again with the same `section`: the new text takes its place. `markdown` without `section` adds a new section at the end; `outline` without `title` adds more sections to write. A short document can go in one call (`title` and `markdown`).',
			'Later calls go to the note this chat started; pass `noteId` to write in another. Keep your chat reply to a line or two: the user reads the note, so never repeat its text in the reply.',
		].join('\n'),
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'Starts a new note with this title. Leave it out on later calls.' },
				outline: { type: 'array', items: { type: 'string' }, description: 'The sections to come, one short line each ("Why now: the rent laws, verified with sources"). Shown as grey placeholders until written.' },
				section: { type: 'string', description: 'The section to write or rewrite: an id from the outline ("s2").' },
				markdown: { type: 'string', description: 'The section\'s text as Markdown, starting with its `## Heading`.' },
				noteId: { type: 'string', description: 'A note other than the one this chat is writing. Usually leave it out.' },
			},
		},
	},
	{
		name: NOTE_READ_TOOL_NAME,
		title: 'Read a note',
		group: 'visuals',
		description: 'Read a note from Volt Notes as Markdown, as it is now (the user edits notes too): each section you can rewrite with note_write is marked with its id, and sections not written yet show as [to write: ...]. Without noteId it reads the note this chat is writing, else the note the user last opened. Read before you revise a note the user may have changed.',
		inputSchema: {
			type: 'object',
			properties: {
				noteId: { type: 'string', description: 'A note id from note_write or an earlier note_read. Usually leave it out.' },
			},
		},
	},
];

/** The cursor's label: the agent family behind a chat's model ("Claude"), not the model's version. */
export function noteAuthorForModel(model: string | undefined): string {
	const name = (model ?? '').toLowerCase();
	if (/claude|opus|sonnet|haiku|fable|mythos/.test(name)) {
		return 'Claude';
	}
	if (/grok/.test(name)) {
		return 'Grok';
	}
	if (/gemini|antigravity/.test(name)) {
		return 'Gemini';
	}
	if (/codex|gpt|openai/.test(name)) {
		return 'Codex';
	}
	if (/cursor|composer/.test(name)) {
		return 'Cursor';
	}
	return 'Agent';
}

function strings(value: unknown, max: number, maxLength: number): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((item): item is string => typeof item === 'string').map(item => item.replace(/\s+/g, ' ').trim().slice(0, maxLength)).filter(Boolean).slice(0, max);
}

function listSections(sections: readonly INoteSection[]): string {
	return sections.map(section => `${section.id} (${section.label.slice(0, 80)})`).join(', ');
}

/** Serves note_write and note_read on Volt's MCP server. */
export class NotesToolProvider extends Disposable implements IVoltHostToolProvider {

	readonly tools = NOTE_TOOLS;

	/** `sessionId:noteId` of the notes already shown to their chat: closing the tab keeps it closed. */
	private readonly shown = new Set<string>();

	constructor(
		@IVoltNotesService private readonly notes: IVoltNotesService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
	}

	async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		try {
			switch (name) {
				case NOTE_WRITE_TOOL_NAME: return await this.write(args, call);
				case NOTE_READ_TOOL_NAME: return await this.read(args, call);
			}
			return { error: `Unknown tool ${name}` };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	private recent(): string {
		const notes = this.notes.index.notes.filter(meta => !meta.deleted && meta.title).sort((a, b) => b.edited - a.edited).slice(0, 8);
		return notes.length ? ` Recent notes: ${notes.map(meta => `"${meta.title.slice(0, 60)}" (${meta.id})`).join(', ')}.` : '';
	}

	private named(noteId: unknown): INoteMeta | undefined {
		if (typeof noteId !== 'string' || !noteId.trim()) {
			return undefined;
		}
		const meta = this.notes.getNote(noteId.trim());
		if (!meta) {
			throw new Error(`There is no note ${noteId}.${this.recent()}`);
		}
		return meta;
	}

	private author(call: IVoltHostToolCall | undefined): string {
		const session = call?.sessionId ? this.history.get(call.sessionId) : undefined;
		return noteAuthorForModel(session?.model);
	}

	private async read(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		await this.notes.whenReady;
		const lastOpened = this.notes.index.lastOpened;
		const meta = this.named(args.noteId)
			?? (call?.sessionId ? this.notes.findSessionNote(call.sessionId) : undefined)
			?? (lastOpened ? this.notes.getNote(lastOpened) : undefined);
		if (!meta) {
			return { text: `This chat has no note yet. note_write with a title starts one.${this.recent()}` };
		}
		const html = await this.notes.readNote(meta.id);
		if (html === undefined) {
			return { error: `Could not read the note ${meta.id}.` };
		}
		const markdown = describeNoteForAgent(html, mainWindow.document);
		return { text: `Note "${noteDisplayTitle(meta)}" (noteId ${meta.id})${markdown ? `:\n\n${markdown}` : ' is empty.'}` };
	}

	private async write(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		await this.notes.whenReady;
		const doc = mainWindow.document;
		const sessionId = call?.sessionId;
		const title = typeof args.title === 'string' ? args.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : '';
		const outline = strings(args.outline, NOTE_OUTLINE_MAX, NOTE_HINT_MAX);
		const markdown = typeof args.markdown === 'string' ? args.markdown.trim() : '';
		if (markdown.length > MAX_MARKDOWN) {
			return { error: `markdown is ${markdown.length} characters; write at most ${MAX_MARKDOWN} per call (one section per call).` };
		}
		const sectionGiven = args.section !== undefined && args.section !== null && args.section !== '';
		const sectionId = sectionGiven ? normalizeSectionId(args.section) : undefined;
		if (sectionGiven && !sectionId) {
			return { error: `section must be an id from the outline, like "s2"; got ${JSON.stringify(args.section)}.` };
		}
		if (sectionId && !markdown) {
			return { error: `Pass the text of section ${sectionId} as markdown.` };
		}
		if (!title && !outline.length && !markdown) {
			return { error: 'Nothing to write: pass title and outline to start a note, or section and markdown to write a section.' };
		}

		const author = this.author(call);
		const info = { author, ...(sessionId ? { sessionId } : {}) };
		let meta = this.named(args.noteId);
		let started = false;
		if (!meta && title) {
			const byline = [new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }), author === 'Agent' ? '' : author].filter(Boolean).join(' · ');
			const id = await this.notes.createNote({ html: noteSkeletonHtml(title, byline, outline), ...(sessionId ? { sessionId } : {}) });
			meta = this.notes.getNote(id);
			started = true;
		}
		meta ??= sessionId ? this.notes.findSessionNote(sessionId) : undefined;
		if (!meta) {
			return { error: `This chat has no note yet: pass title (and outline) to start one, or noteId to write in an existing note.${this.recent()}` };
		}
		const noteId = meta.id;

		// On screen first, so the user sees the writing from its first word.
		if (sessionId && !this.shown.has(`${sessionId}:${noteId}`)) {
			this.shown.add(`${sessionId}:${noteId}`);
			await this.show(sessionId, noteId);
		}

		let written: { readonly sectionId: string; readonly how: string } | undefined;
		let problem: string | undefined;
		const ok = await this.notes.agentEdit(noteId, html => {
			let next = !started && outline.length ? addNoteOutline(html, outline, doc) : html;
			if (!markdown) {
				return { html: next };
			}
			const result = writeNoteSection(next, sectionId, markdown, doc);
			if (!result) {
				const known = noteSections(next, doc);
				problem = sectionId
					? `The note has no section ${sectionId}. ${known.length ? `Its sections: ${listSections(known)}.` : 'It has no sections; leave section out to add one at the end.'}`
					: 'markdown has nothing to write.';
				return { html };
			}
			next = result.html;
			written = { sectionId: result.sectionId, how: result.how };
			return { html: next, sectionId: result.sectionId };
		}, info);
		if (!ok) {
			return { error: `Could not read the note ${noteId}.` };
		}
		if (problem) {
			return { error: problem };
		}

		const html = await this.notes.readNote(noteId) ?? '';
		const sections = noteSections(html, doc);
		const pending = sections.filter(section => section.pending);
		const name = noteDisplayTitle(this.notes.getNote(noteId) ?? meta);
		const did = started
			? `Started the note "${name}" beside the chat${outline.length ? ` with ${outline.length} sections to write` : ''}${written ? ` and wrote section ${written.sectionId}` : ''}.`
			: written
				? `${written.how === 'rewritten' ? 'Rewrote' : 'Wrote'} section ${written.sectionId} of "${name}"${outline.length ? ` and added ${outline.length} sections to write` : ''}.`
				: `Added ${outline.length} sections to write to "${name}".`;
		const next = pending.length
			? `Still to write: ${listSections(pending)}. Write the next one with note_write { section: "${pending[0].id}", markdown } (start it with its ## heading), one section per call.`
			: sections.length ? 'Every section is written. To revise one, call note_write with its section id.' : '';
		const visual: IVoltVisualRef = { kind: 'note', ref: `volt-note:${noteId}`, title: name, note: noteId };
		return {
			text: `${did} noteId ${noteId}. ${next} The user watches the note being written and can edit it; do not repeat its text in your reply.`.replace(/\s+/g, ' '),
			visual,
		};
	}

	/** The note as a tab beside its chat; the composer keeps the focus. */
	private async show(sessionId: string, noteId: string): Promise<void> {
		const input = this.instantiationService.createInstance(NotesEditorInput);
		input.noteId = noteId;
		const pane = await openInChatTools(input, sessionId, { pinned: true, preserveFocus: true });
		if (pane instanceof NotesEditor) {
			await pane.openNote(noteId);
		} else if (!pane) {
			input.dispose();
		}
	}
}
