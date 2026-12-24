/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Action, Separator } from '../../../../../base/common/actions.js';
import { fromNow, safeIntl } from '../../../../../base/common/date.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { language } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { groupNotes, INoteMeta, NoteGroupId } from '../../common/notes/notesModel.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { scratchIcon } from '../scratchBoard/scratchIcons.js';
import { IVoltNotesService } from './notesService.js';

type NotesRow =
	| { readonly kind: 'group'; readonly id: string; readonly label: string }
	| { readonly kind: 'note'; readonly id: string; readonly meta: INoteMeta };

const GROUP_HEIGHT = 26;
const NOTE_HEIGHT = 50;

function groupLabel(group: NoteGroupId): string {
	switch (group) {
		case 'pinned': return localize('voltNotes.group.pinned', "Pinned");
		case 'today': return localize('voltNotes.group.today', "Today");
		case 'yesterday': return localize('voltNotes.group.yesterday', "Yesterday");
		case 'week': return localize('voltNotes.group.week', "Previous 7 Days");
		case 'month': return localize('voltNotes.group.month', "Previous 30 Days");
		case 'older': return localize('voltNotes.group.older', "Older");
	}
}

export function noteDisplayTitle(meta: Pick<INoteMeta, 'title'>): string {
	return meta.title || localize('voltNotes.untitled', "New Note");
}

function noteDate(edited: number, now: number): string {
	const day = new Date(now);
	day.setHours(0, 0, 0, 0);
	if (edited >= day.getTime()) {
		return safeIntl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).value.format(edited);
	}
	if (now - edited < 7 * 86_400_000) {
		return fromNow(edited, true);
	}
	return safeIntl.DateTimeFormat(language, { dateStyle: 'medium' }).value.format(edited);
}

class NotesDelegate implements IListVirtualDelegate<NotesRow> {
	getHeight(row: NotesRow): number {
		return row.kind === 'group' ? GROUP_HEIGHT : NOTE_HEIGHT;
	}
	getTemplateId(row: NotesRow): string {
		return row.kind;
	}
}

class GroupRenderer implements IListRenderer<NotesRow, HTMLElement> {
	readonly templateId = 'group';
	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.vn-list-group'));
	}
	renderElement(row: NotesRow, _index: number, template: HTMLElement): void {
		template.textContent = row.kind === 'group' ? row.label : '';
	}
	disposeTemplate(): void { }
}

interface INoteTemplate {
	readonly title: HTMLElement;
	readonly pin: HTMLElement;
	readonly date: HTMLElement;
	readonly excerpt: HTMLElement;
}

class NoteRenderer implements IListRenderer<NotesRow, INoteTemplate> {
	readonly templateId = 'note';
	renderTemplate(container: HTMLElement): INoteTemplate {
		const row = append(container, $('.vn-list-note'));
		const head = append(row, $('.vn-list-note-head'));
		const title = append(head, $('span.vn-list-note-title'));
		const pin = append(head, $('span.vn-list-note-pin'));
		pin.appendChild(scratchIcon(pin.ownerDocument, 'pin', { size: 12 }));
		const line = append(row, $('.vn-list-note-line'));
		const date = append(line, $('span.vn-list-note-date'));
		const excerpt = append(line, $('span.vn-list-note-excerpt'));
		return { title, pin, date, excerpt };
	}
	renderElement(row: NotesRow, _index: number, template: INoteTemplate): void {
		if (row.kind !== 'note') {
			return;
		}
		template.title.textContent = noteDisplayTitle(row.meta);
		template.pin.classList.toggle('hidden', !row.meta.pinned);
		template.date.textContent = noteDate(row.meta.edited, Date.now());
		template.excerpt.textContent = row.meta.excerpt || (row.meta.plan ? localize('voltNotes.planExcerpt', "Plan") : localize('voltNotes.noText', "No additional text"));
	}
	disposeTemplate(): void { }
}

export interface INotesSidebarHost {
	readonly activeNoteId: () => string | undefined;
	readonly openNote: (id: string) => void;
	readonly newNote: () => void;
	readonly deleteNote: (id: string) => void;
}

/** The notes list: a search field, New Note, then the notes by day with pinned ones first. */
export class NotesSidebar extends Disposable {

	readonly element: HTMLElement;
	private readonly search: HTMLInputElement;
	private readonly listHost: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly list: WorkbenchList<NotesRow>;
	private rows: NotesRow[] = [];
	private height = 0;

	constructor(
		parent: HTMLElement,
		private readonly host: INotesSidebarHost,
		@IVoltNotesService private readonly notes: IVoltNotesService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super();
		this.element = append(parent, $('.vn-side'));
		const head = append(this.element, $('.vn-side-head'));
		const field = append(head, $('.vn-side-search'));
		field.appendChild(scratchIcon(field.ownerDocument, 'search', { size: 14 }));
		this.search = append(field, $('input')) as HTMLInputElement;
		this.search.type = 'text';
		this.search.placeholder = localize('voltNotes.search', "Search notes");
		this.search.setAttribute('aria-label', this.search.placeholder);
		this.search.spellcheck = false;
		this._register(addDisposableListener(this.search, 'input', () => this.refresh()));
		this._register(addDisposableListener(this.search, 'keydown', e => {
			if (e.key === 'Escape' && this.search.value) {
				e.stopPropagation();
				this.search.value = '';
				this.refresh();
			} else if (e.key === 'ArrowDown') {
				e.preventDefault();
				this.list.domFocus();
				this.list.focusFirst();
			}
		}));
		const add = append(head, $('button.vn-icon-button')) as HTMLButtonElement;
		add.type = 'button';
		add.appendChild(scratchIcon(add.ownerDocument, 'file-plus', { size: 16 }));
		add.setAttribute('aria-label', localize('voltNotes.new', "New Note"));
		setAgentTooltip(add, localize('voltNotes.new', "New Note"));
		this._register(addDisposableListener(add, 'click', () => this.host.newNote()));

		this.listHost = append(this.element, $('.vn-side-list'));
		this.empty = append(this.element, $('.vn-side-empty.hidden'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<NotesRow>, 'voltNotesList', this.listHost, new NotesDelegate(), [new GroupRenderer(), new NoteRenderer()], {
			identityProvider: { getId: (row: NotesRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltNotes.listAria', "Notes"),
				getAriaLabel: (row: NotesRow) => row.kind === 'group' ? row.label : noteDisplayTitle(row.meta),
			},
		}));
		this._register(this.list.onDidOpen(e => {
			if (e.element?.kind === 'note') {
				this.host.openNote(e.element.id);
			}
		}));
		this._register(this.list.onContextMenu(e => {
			const row = e.element;
			if (row?.kind !== 'note') {
				return;
			}
			const meta = row.meta;
			this.contextMenuService.showContextMenu({
				getAnchor: () => e.anchor,
				getActions: () => [
					new Action('voltNotes.pin', meta.pinned ? localize('voltNotes.unpin', "Unpin Note") : localize('voltNotes.pin', "Pin Note"), undefined, true, async () => this.notes.setPinned(meta.id, !meta.pinned)),
					new Separator(),
					new Action('voltNotes.delete', localize('voltNotes.delete', "Delete Note"), undefined, true, async () => this.host.deleteNote(meta.id)),
				],
			});
		}));
		this._register(this.notes.onDidChangeIndex(() => this.refresh()));
		this.refresh();
	}

	refresh(): void {
		const query = this.search.value;
		const rows: NotesRow[] = [];
		for (const section of groupNotes(this.notes.index, query, Date.now())) {
			rows.push({ kind: 'group', id: `group:${section.group}`, label: groupLabel(section.group) });
			for (const meta of section.notes) {
				rows.push({ kind: 'note', id: meta.id, meta });
			}
		}
		this.rows = rows;
		this.list.splice(0, this.list.length, rows);
		this.empty.classList.toggle('hidden', rows.length > 0);
		this.empty.textContent = query.trim() ? localize('voltNotes.noMatches', "No notes match") : localize('voltNotes.noNotes', "No notes yet");
		this.syncSelection();
	}

	/** Marks the note on the page as the selected row. */
	syncSelection(): void {
		const active = this.host.activeNoteId();
		const index = active ? this.rows.findIndex(row => row.kind === 'note' && row.id === active) : -1;
		this.list.setSelection(index >= 0 ? [index] : []);
	}

	focusSearch(): void {
		this.search.focus();
		this.search.select();
	}

	layout(height: number): void {
		this.height = Math.max(0, height - 44);
		this.listHost.style.height = `${this.height}px`;
		this.list.layout(this.height);
	}
}
