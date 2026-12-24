/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/notes.css';
import { $, addDisposableListener, append, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { INoteMeta, NoteFont, noteHtmlToMarkdown, NoteTextCase } from '../../common/notes/notesModel.js';
import { looksLikeMarkdown } from '../../common/scratchBoard/scratchHtml.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { AgentImageViewer, showAgentImageViewer } from '../composer/agentImageViewer.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { IScratchAttachment } from '../scratchBoard/scratchAgentBridge.js';
import { registerScratchFonts } from '../scratchBoard/scratchExport.js';
import { scratchIcon } from '../scratchBoard/scratchIcons.js';
import { liftNestedBlocks, markdownToRichHtml, pastedHtmlToRich } from '../scratchBoard/scratchRichText.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { NoteAgentWriter } from './notesAgentWriter.js';
import { addNoteToChat, chatBesideNote, INoteChatPayload, openNoteInNewChat, sendNoteToNewChat } from './notesChat.js';
import { NoteDrawingOverlay, NoteDrawings } from './notesDrawing.js';
import { INoteFormatState, NoteBlockStyle, NoteFormatter, NoteList, NoteMark } from './notesFormat.js';
import { APPLY_PLAN_NOTE_COMMAND_ID, OPEN_NOTES_COMMAND_ID } from './notesInput.js';
import { drawingFigureHtml, imageFigureHtml, NOTE_COLORS, NoteAlign, NoteColor, NoteSize, serializeNoteDom, setNoteHtml, trustedNoteHtml } from './notesRichText.js';
import { INoteAgentEdit, IVoltNotesService } from './notesService.js';
import { noteDisplayTitle, NotesSidebar } from './notesSidebar.js';

const SIDEBAR_KEY = 'volt.notes.sidebar';
const SIDEBAR_WIDTH = 248;
/** Narrower than this, the notes list is put away unless the user opened it. */
const SIDEBAR_AUTO_MIN_WIDTH = 620;
const SAVE_DELAY_MS = 200;
const PLAN_SYNC_DELAY_MS = 700;
/** After a write, the agent counts as still writing for this long even when its chat's state is unknown. */
const AGENT_LINGER_MS = 20_000;
const MIN_IMAGE_WIDTH = 80;
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif']);
const IMAGE_EXTENSION_MIMES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' };

const STYLE_LABELS: Readonly<Record<NoteBlockStyle, string>> = {
	title: localize('voltNotes.style.title', "Title"),
	heading: localize('voltNotes.style.heading', "Heading"),
	subheading: localize('voltNotes.style.subheading', "Subheading"),
	body: localize('voltNotes.style.body', "Body"),
	mono: localize('voltNotes.style.mono', "Monospaced"),
	quote: localize('voltNotes.style.quote', "Quote"),
};

const FONT_LABELS: Readonly<Record<NoteFont, string>> = {
	sans: localize('voltNotes.font.sans', "Default"),
	serif: localize('voltNotes.font.serif', "Serif"),
	mono: localize('voltNotes.font.mono', "Mono"),
	hand: localize('voltNotes.font.hand', "Handwritten"),
};

const COLOR_LABELS: Readonly<Record<NoteColor, string>> = {
	red: localize('voltNotes.color.red', "Red"),
	orange: localize('voltNotes.color.orange', "Orange"),
	yellow: localize('voltNotes.color.yellow', "Yellow"),
	green: localize('voltNotes.color.green', "Green"),
	blue: localize('voltNotes.color.blue', "Blue"),
	purple: localize('voltNotes.color.purple', "Purple"),
	gray: localize('voltNotes.color.gray', "Gray"),
};

const MOD = isMacintosh ? '⌘' : 'Ctrl+';
const SHIFT_MOD = isMacintosh ? '⇧⌘' : 'Ctrl+Shift+';

export interface INotesPageHost {
	/** The note on the page changed: the tab remembers it. */
	readonly onDidOpenNote: (noteId: string) => void;
}

interface IToolbarRefs {
	style: HTMLElement;
	marks: Map<NoteMark, HTMLButtonElement>;
	lists: Map<NoteList, HTMLButtonElement>;
	link: HTMLButtonElement;
	pin: HTMLButtonElement;
	full: HTMLButtonElement;
}

/**
 * The Notes page: the notes list, a formatting bar, and the note as one long page to type on.
 * A note takes text styles, lists and checklists, tables, images and drawings; any part of it can
 * be handed to a chat.
 */
export class NotesPage extends Disposable {

	private readonly element: HTMLElement;
	private readonly sidebar: NotesSidebar;
	private readonly main: HTMLElement;
	private readonly planBar: HTMLElement;
	private readonly scroller: HTMLElement;
	private readonly doc: HTMLElement;
	private readonly selectionBar: HTMLElement;
	private readonly selectionAddToChat: HTMLElement;
	private readonly formatter: NoteFormatter;
	private readonly drawings: NoteDrawings;
	private readonly agentWriter: NoteAgentWriter;
	private readonly agentPresenceScheduler: RunOnceScheduler;
	private readonly refs: IToolbarRefs;
	private readonly saveScheduler: RunOnceScheduler;
	private readonly planScheduler: RunOnceScheduler;
	private readonly selectionFrame = this._register(new MutableDisposable());
	private readonly overlay = this._register(new MutableDisposable<NoteDrawingOverlay>());
	private readonly planBarStore = this._register(new DisposableStore());

	private noteId: string | undefined;
	private dirty = false;
	private lastSaved = '';
	private opening: Promise<void> = Promise.resolve();
	private wanted: string | undefined;
	private creating: Promise<string | undefined> | undefined;
	private width = 0;
	private height = 0;
	private visible = true;
	private pointerSelecting = false;
	/** The user's own choice for the notes list; unset follows the page's width. */
	private sidebarChoice: boolean | undefined;

	constructor(
		parent: HTMLElement,
		private readonly host: INotesPageHost,
		@IVoltNotesService private readonly notes: IVoltNotesService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		const stored = storageService.get(SIDEBAR_KEY, StorageScope.PROFILE);
		this.sidebarChoice = stored === 'open' ? true : stored === 'closed' ? false : undefined;

		this.element = append(parent, $('.vn-page'));
		this.sidebar = this._register(instantiationService.createInstance(NotesSidebar, this.element, {
			activeNoteId: () => this.noteId,
			openNote: id => void this.openNote(id),
			newNote: () => void this.createAndOpen(),
			deleteNote: id => void this.deleteNote(id),
		}));
		this.main = append(this.element, $('.vn-main'));
		const toolbar = append(this.main, $('.vn-toolbar'));
		toolbar.setAttribute('role', 'toolbar');
		toolbar.setAttribute('aria-label', localize('voltNotes.toolbar', "Formatting"));
		this.planBar = append(this.main, $('.vn-plan-bar.hidden'));
		this.scroller = append(this.main, $('.vn-scroll'));
		this.doc = append(this.scroller, $('.vn-doc'));
		this.doc.contentEditable = 'true';
		this.doc.spellcheck = true;
		this.doc.setAttribute('role', 'textbox');
		this.doc.setAttribute('aria-multiline', 'true');
		this.doc.setAttribute('aria-label', localize('voltNotes.pageAria', "Note"));
		this.doc.style.setProperty('--vn-placeholder', JSON.stringify(localize('voltNotes.placeholder', "Title")));
		this.selectionBar = append(this.main, $('.vn-selection-bar'));
		this.selectionBar.setAttribute('role', 'toolbar');

		this.formatter = new NoteFormatter(this.doc);
		this.agentWriter = this._register(new NoteAgentWriter(this.scroller, this.doc));
		this.agentPresenceScheduler = this._register(new RunOnceScheduler(() => this.syncAgentPresence(), AGENT_LINGER_MS + 500));
		this.drawings = this._register(instantiationService.createInstance(NoteDrawings));
		this.refs = this.buildToolbar(toolbar);
		this.selectionAddToChat = this.buildSelectionBar();

		this.saveScheduler = this._register(new RunOnceScheduler(() => this.saveNow(), SAVE_DELAY_MS));
		this.planScheduler = this._register(new RunOnceScheduler(() => this.syncPlan(false), PLAN_SYNC_DELAY_MS));

		this.installEditing();
		this._register(this.notes.onDidChangeIndex(() => this.onIndexChanged()));
		this._register(this.notes.onDidChangeNoteOnDisk(id => {
			if (id === this.noteId && !this.dirty) {
				void this.reloadFromDisk();
			}
		}));
		this._register(this.notes.onWillAgentEdit(id => {
			if (id === this.noteId) {
				// What the user typed goes in first, so the agent writes on top of it.
				this.agentWriter.finish();
				this.saveNow();
			}
		}));
		this._register(this.notes.onDidAgentEdit(e => void this.onAgentEdit(e)));
		this._register(this.history.onDidChange(() => {
			if (this.noteId && this.notes.agentActivity(this.noteId)) {
				this.syncAgentPresence();
			}
		}));
		try {
			this.doc.ownerDocument.execCommand('defaultParagraphSeparator', false, 'p');
			this.doc.ownerDocument.execCommand('styleWithCSS', false, 'false');
		} catch {
			// Older engines ignore these.
		}
	}

	override dispose(): void {
		this.saveNow();
		super.dispose();
	}

	// ---- Which note ------------------------------------------------------------------------

	/** Shows `noteId` when it still exists, else the note last opened, the newest, or a new one. */
	async show(noteId: string | undefined): Promise<void> {
		await this.notes.whenReady;
		if (this._store.isDisposed) {
			return;
		}
		const id = this.pick(noteId) ?? await this.newNote();
		if (id) {
			await this.openNote(id);
		}
	}

	private pick(preferred: string | undefined, exclude?: string): string | undefined {
		const usable = (id: string | undefined) => !!id && id !== exclude && !!this.notes.getNote(id);
		if (usable(preferred)) {
			return preferred;
		}
		if (usable(this.notes.index.lastOpened)) {
			return this.notes.index.lastOpened;
		}
		return this.notes.index.notes.filter(meta => !meta.deleted && meta.id !== exclude).sort((a, b) => b.edited - a.edited)[0]?.id;
	}

	private newNote(): Promise<string | undefined> {
		if (!this.creating) {
			const creating = this.notes.createNote().then(id => id, err => {
				this.logService.error('[volt notes] could not create a note', err);
				this.notificationService.error(localize('voltNotes.createFailed', "Could not create a note."));
				return undefined;
			});
			this.creating = creating;
			void creating.finally(() => {
				if (this.creating === creating) {
					this.creating = undefined;
				}
			});
		}
		return this.creating;
	}

	/** New Note: an untouched empty note is reused, so pressing it twice does not pile up blanks. */
	async createAndOpen(): Promise<void> {
		this.saveNow();
		const current = this.noteId ? this.notes.getNote(this.noteId) : undefined;
		if (current && !current.title && !current.excerpt && !this.lastSaved) {
			this.focus();
			return;
		}
		const id = await this.newNote();
		if (id) {
			await this.openNote(id);
			this.focus();
		}
	}

	openNote(noteId: string): Promise<void> {
		this.wanted = noteId;
		this.opening = this.opening.then(async () => {
			if (this.wanted !== noteId || this._store.isDisposed || noteId === this.noteId) {
				return;
			}
			this.saveNow();
			const html = await this.notes.readNote(noteId);
			if (this.wanted !== noteId || this._store.isDisposed) {
				return;
			}
			if (html === undefined || !this.notes.getNote(noteId)) {
				this.notificationService.error(localize('voltNotes.openFailed', "Could not open the note."));
				return;
			}
			this.closeDrawing();
			this.noteId = noteId;
			this.lastSaved = html;
			this.dirty = false;
			this.render(html);
			this.scroller.scrollTop = 0;
			this.notes.setLastOpened(noteId);
			this.host.onDidOpenNote(noteId);
			this.sidebar.syncSelection();
			this.refreshChrome();
			this.refreshToolbar();
			this.syncAgentPresence();
		});
		return this.opening;
	}

	private render(html: string): void {
		this.agentWriter.finish();
		this.agentWriter.stopWaiting();
		setNoteHtml(this.doc, html);
		if (!this.doc.firstChild) {
			// A new note starts on its title line.
			const title = this.doc.ownerDocument.createElement('h1');
			title.appendChild(this.doc.ownerDocument.createElement('br'));
			this.doc.appendChild(title);
		}
		this.hydrateFigures();
		this.syncBlank();
	}

	private async reloadFromDisk(): Promise<void> {
		const id = this.noteId;
		const html = id ? await this.notes.readNote(id) : undefined;
		if (!id || id !== this.noteId || html === undefined || this.dirty || html === this.lastSaved) {
			return;
		}
		const top = this.scroller.scrollTop;
		this.lastSaved = html;
		this.render(html);
		this.scroller.scrollTop = top;
	}

	// ---- An agent writing ------------------------------------------------------------------

	/** The page's HTML with every word in it: a section still being typed out is completed first. */
	private currentHtml(): string {
		this.agentWriter.finish();
		return serializeNoteDom(this.doc);
	}

	/** An agent changed the note on the page: the change is drawn as it is written. */
	private async onAgentEdit(e: INoteAgentEdit): Promise<void> {
		if (e.noteId !== this.noteId) {
			return;
		}
		const html = await this.notes.readNote(e.noteId);
		if (html === undefined || e.noteId !== this.noteId || this._store.isDisposed) {
			return;
		}
		if (html !== this.lastSaved || this.dirty) {
			const top = this.scroller.scrollTop;
			this.lastSaved = html;
			this.dirty = false;
			this.saveScheduler.cancel();
			this.render(html);
			this.scroller.scrollTop = top;
		}
		if (e.sectionId && this.visible) {
			this.agentWriter.play(e.sectionId, e.author, () => this.syncAgentPresence());
			return;
		}
		if (!e.sectionId) {
			this.agentWriter.revealOutline();
		}
		this.syncAgentPresence();
	}

	/** While the agent's chat is still working, its caret waits on the next section to write. */
	private syncAgentPresence(): void {
		if (this.agentWriter.playing) {
			return;
		}
		const activity = this.noteId && this.visible ? this.notes.agentActivity(this.noteId) : undefined;
		const fresh = !!activity && Date.now() - activity.at < AGENT_LINGER_MS;
		const running = !!activity?.sessionId && this.history.get(activity.sessionId)?.status === 'running';
		const writing = !!activity && (fresh || running);
		this.agentWriter.wait(writing ? activity.author : undefined);
		if (writing) {
			this.agentPresenceScheduler.schedule();
		} else {
			this.agentPresenceScheduler.cancel();
		}
	}

	private onIndexChanged(): void {
		this.refreshChrome();
		const id = this.noteId;
		if (!id || this.notes.getNote(id) || this.wanted) {
			return;
		}
		// The note on the page was deleted (here or in another window): the next one takes its place.
		this.noteId = undefined;
		this.dirty = false;
		const next = this.pick(undefined, id);
		if (next) {
			void this.openNote(next);
		} else {
			void this.newNote().then(created => {
				if (created) {
					void this.openNote(created);
				}
			});
		}
	}

	private async deleteNote(id: string): Promise<void> {
		const meta = this.notes.getNote(id);
		if (!meta) {
			return;
		}
		if (id === this.noteId) {
			this.saveNow();
		}
		await this.notes.deleteNote(id);
		this.notificationService.prompt(Severity.Info, localize('voltNotes.deleted', "Deleted \"{0}\".", noteDisplayTitle(meta)), [{
			label: localize('voltNotes.undoDelete', "Undo"),
			run: () => void this.notes.restoreNote(id).then(restored => {
				if (restored) {
					void this.openNote(id);
				}
			}),
		}]);
	}

	private meta(): INoteMeta | undefined {
		return this.noteId ? this.notes.getNote(this.noteId) : undefined;
	}

	// ---- Saving ----------------------------------------------------------------------------

	private markEdited(): void {
		this.agentWriter.finish();
		this.dirty = true;
		this.saveScheduler.schedule();
		this.syncBlank();
	}

	private saveNow(): void {
		this.saveScheduler.cancel();
		const id = this.noteId;
		if (!id || !this.dirty) {
			return;
		}
		this.dirty = false;
		const html = this.currentHtml();
		if (html === this.lastSaved) {
			return;
		}
		this.lastSaved = html;
		this.notes.saveNote(id, html);
		if (this.notes.getNote(id)?.plan) {
			this.planScheduler.schedule();
		}
	}

	private syncBlank(): void {
		const first = this.doc.firstElementChild;
		this.doc.classList.toggle('vn-blank', this.doc.children.length === 1 && !!first && !(first.textContent ?? '').replace(/\u200B/g, '').trim() && !first.querySelector('img, figure'));
	}

	/** A plan note's text goes back to the plan card it was opened from. */
	private syncPlan(approve: boolean): void {
		const meta = this.meta();
		if (!meta?.plan) {
			return;
		}
		this.planScheduler.cancel();
		const markdown = noteHtmlToMarkdown(this.currentHtml());
		void this.commandService.executeCommand(APPLY_PLAN_NOTE_COMMAND_ID, meta.plan.sessionId, meta.plan.blockId, markdown, approve).then(applied => {
			if (approve && applied === false) {
				this.notificationService.warn(localize('voltNotes.planGone', "The chat this plan came from is no longer open. Use Send to start a new chat with it."));
			}
		});
	}

	// ---- Toolbar ---------------------------------------------------------------------------

	private tool(parent: HTMLElement, icon: string | undefined, label: string, shortcut: string | undefined, run: (button: HTMLButtonElement) => void, text?: string): HTMLButtonElement {
		const button = append(parent, $('button.vn-tool')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label, shortcut);
		if (icon) {
			button.appendChild(scratchIcon(button.ownerDocument, icon, { size: 16 }));
		}
		if (text !== undefined) {
			button.classList.add('vn-tool-text');
			append(button, $('span.vn-tool-label')).textContent = text;
			button.appendChild(scratchIcon(button.ownerDocument, 'chevron-down', { size: 12 }));
		}
		// The page keeps its selection: the button never takes focus.
		this._register(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			run(button);
		}));
		return button;
	}

	private strokeTool(parent: HTMLElement, paths: readonly string[], label: string, shortcut: string | undefined, run: () => void): HTMLButtonElement {
		const button = this.tool(parent, undefined, label, shortcut, run);
		const doc = button.ownerDocument;
		const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('width', '16');
		svg.setAttribute('height', '16');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '1.75');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		for (const d of paths) {
			const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
			path.setAttribute('d', d);
			svg.appendChild(path);
		}
		button.appendChild(svg);
		return button;
	}

	private buildToolbar(toolbar: HTMLElement): IToolbarRefs {
		const group = () => append(toolbar, $('.vn-tool-group'));
		const marks = new Map<NoteMark, HTMLButtonElement>();
		const lists = new Map<NoteList, HTMLButtonElement>();

		const start = group();
		this.tool(start, 'panel-left', localize('voltNotes.toggleList', "Notes List"), undefined, () => this.toggleSidebar());
		this.tool(start, 'file-plus', localize('voltNotes.new', "New Note"), undefined, () => void this.createAndOpen());

		const type = group();
		const styleButton = this.tool(type, undefined, localize('voltNotes.style', "Text Style"), undefined, button => this.showStyleMenu(button), STYLE_LABELS.body);
		this.tool(type, 'type', localize('voltNotes.font', "Typeface"), undefined, button => this.showFontMenu(button));
		this.tool(type, 'font-medium', localize('voltNotes.size', "Text Size"), undefined, button => this.showSizeMenu(button));

		const inline = group();
		marks.set('bold', this.tool(inline, 'bold', localize('voltNotes.bold', "Bold"), `${MOD}B`, () => this.edit(() => this.formatter.toggleMark('bold'))));
		marks.set('italic', this.tool(inline, 'italic', localize('voltNotes.italic', "Italic"), `${MOD}I`, () => this.edit(() => this.formatter.toggleMark('italic'))));
		marks.set('underline', this.tool(inline, 'underline', localize('voltNotes.underline', "Underline"), `${MOD}U`, () => this.edit(() => this.formatter.toggleMark('underline'))));
		marks.set('strike', this.tool(inline, 'strikethrough', localize('voltNotes.strike', "Strikethrough"), `${SHIFT_MOD}X`, () => this.edit(() => this.formatter.toggleMark('strike'))));
		marks.set('code', this.tool(inline, 'code', localize('voltNotes.code', "Inline Code"), `${MOD}E`, () => this.edit(() => this.formatter.toggleMark('code'))));
		this.tool(inline, 'case-sensitive', localize('voltNotes.case', "Letter Case"), undefined, button => this.showCaseMenu(button));
		this.tool(inline, 'baseline', localize('voltNotes.textColor', "Text Colour"), undefined, button => this.showColorMenu(button, 'data-color'));
		this.tool(inline, 'highlighter', localize('voltNotes.highlight', "Highlight"), undefined, button => this.showColorMenu(button, 'data-highlight'));

		const blocks = group();
		lists.set('bullets', this.tool(blocks, 'list', localize('voltNotes.bullets', "Bulleted List"), `${SHIFT_MOD}8`, () => this.edit(() => this.formatter.toggleList('bullets'))));
		lists.set('numbers', this.tool(blocks, 'list-ordered', localize('voltNotes.numbers', "Numbered List"), `${SHIFT_MOD}7`, () => this.edit(() => this.formatter.toggleList('numbers'))));
		lists.set('checklist', this.tool(blocks, 'list-checks', localize('voltNotes.checklist', "Checklist"), `${SHIFT_MOD}L`, () => this.edit(() => this.formatter.toggleList('checklist'))));
		this.strokeTool(blocks, ['M21 5H11', 'M21 12H11', 'M21 19H11', 'm7 8-4 4 4 4'], localize('voltNotes.outdent', "Indent Less"), '⇧Tab', () => this.edit(() => this.formatter.indent(true)));
		this.strokeTool(blocks, ['M21 5H11', 'M21 12H11', 'M21 19H11', 'm3 8 4 4-4 4'], localize('voltNotes.indent', "Indent More"), 'Tab', () => this.edit(() => this.formatter.indent(false)));
		this.tool(blocks, 'text-align-start', localize('voltNotes.align', "Alignment"), undefined, button => this.showAlignMenu(button));

		const insert = group();
		const link = this.tool(insert, 'link', localize('voltNotes.link', "Link"), `${MOD}K`, () => void this.askLink());
		this.tool(insert, 'image', localize('voltNotes.image', "Image"), undefined, () => void this.pickImages());
		this.tool(insert, 'pencil', localize('voltNotes.draw', "Drawing"), undefined, () => void this.insertDrawing());
		this.tool(insert, 'table', localize('voltNotes.table', "Table"), undefined, () => this.edit(() => this.formatter.insertTable()));
		this.tool(insert, 'minus', localize('voltNotes.divider', "Divider"), undefined, () => this.edit(() => this.formatter.insertDivider()));

		append(toolbar, $('.vn-tool-spacer'));

		const end = group();
		const send = append(end, $('.vn-send'));
		const sendButton = this._register(createVoltButton(send, 'secondary'));
		sendButton.label = localize('voltNotes.send', "Send");
		this._register(addDisposableListener(sendButton.element, 'mousedown', e => e.preventDefault()));
		this._register(sendButton.onDidClick(() => this.showSendMenu(sendButton.element, false)));
		const pin = this.tool(end, 'pin', localize('voltNotes.pin', "Pin Note"), undefined, () => this.togglePin());
		const full = this.tool(end, 'maximize-2', localize('voltNotes.fullPage', "Open as Full Page"), undefined, () => this.openFullPage());
		this.tool(end, 'ellipsis', localize('voltNotes.more', "More"), undefined, button => this.showMoreMenu(button));

		return { style: styleButton.querySelector<HTMLElement>('.vn-tool-label')!, marks, lists, link, pin, full };
	}

	private refreshToolbar(): void {
		const state: INoteFormatState = this.formatter.state();
		this.refs.style.textContent = STYLE_LABELS[state.block];
		for (const [mark, button] of this.refs.marks) {
			button.classList.toggle('active', state.marks.has(mark));
		}
		for (const [list, button] of this.refs.lists) {
			button.classList.toggle('active', state.list === list);
		}
		this.refs.link.classList.toggle('active', !!state.link);
	}

	private refreshChrome(): void {
		const meta = this.meta();
		this.refs.pin.classList.toggle('active', !!meta?.pinned);
		setAgentTooltip(this.refs.pin, meta?.pinned ? localize('voltNotes.unpin', "Unpin Note") : localize('voltNotes.pin', "Pin Note"));
		this.refs.full.classList.toggle('hidden', !this.besideChat());
		const font = meta?.font ?? 'sans';
		if (font === 'hand') {
			registerScratchFonts(this.doc.ownerDocument);
		}
		this.doc.setAttribute('data-note-font', font);
		this.renderPlanBar(meta);
	}

	private renderPlanBar(meta: INoteMeta | undefined): void {
		const plan = meta?.plan;
		const key = plan ? `${plan.sessionId}:${plan.blockId}` : '';
		if (this.planBar.getAttribute('data-plan') === key) {
			return;
		}
		this.planBar.setAttribute('data-plan', key);
		this.planBarStore.clear();
		this.planBar.replaceChildren();
		this.planBar.classList.toggle('hidden', !plan);
		if (!plan) {
			this.relayout();
			return;
		}
		const label = append(this.planBar, $('.vn-plan-label'));
		label.appendChild(scratchIcon(label.ownerDocument, 'list-checks', { size: 14 }));
		append(label, $('span')).textContent = localize('voltNotes.planBar', "Plan from a chat. What you change here changes the plan there.");
		const actions = append(this.planBar, $('.vn-plan-actions'));
		const open = this.planBarStore.add(createVoltButton(actions, 'ghost'));
		open.label = localize('voltNotes.planOpenChat', "Show Chat");
		this.planBarStore.add(open.onDidClick(() => void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, plan.sessionId)));
		const approve = this.planBarStore.add(createVoltButton(actions, 'primary'));
		approve.label = localize('voltNotes.planApprove', "Approve & Implement");
		this.planBarStore.add(approve.onDidClick(() => {
			this.saveNow();
			this.syncPlan(true);
		}));
		this.relayout();
	}

	// ---- Menus -----------------------------------------------------------------------------

	/** A menu on a toolbar button; the pick runs on the selection the page had when it opened. */
	private menu<T>(anchor: HTMLElement, ariaLabel: string, items: readonly IVoltMenuItem<T>[], onPick: (data: T) => void, width = 220): void {
		const saved = this.formatter.range()?.cloneRange();
		showVoltMenu<T>(this.contextViewService, {
			anchor,
			ariaLabel,
			width,
			sections: [{ id: 'main', items }],
			onPick: item => {
				this.doc.focus({ preventScroll: true });
				if (saved) {
					this.formatter.select(saved);
				}
				onPick(item.data);
			},
		});
	}

	/** Runs an edit on the page, then saves and updates what the toolbar shows. */
	private edit(run: () => void): void {
		run();
		this.afterEdit();
	}

	private afterEdit(): void {
		// The list commands leave a new list inside the paragraph it replaced.
		liftNestedBlocks(this.doc);
		this.hydrateFigures();
		this.markEdited();
		this.refreshToolbar();
		this.scheduleSelectionBar();
	}

	private showStyleMenu(anchor: HTMLElement): void {
		const current = this.formatter.state().block;
		const styles: readonly NoteBlockStyle[] = ['title', 'heading', 'subheading', 'body', 'mono', 'quote'];
		const keys: Readonly<Record<NoteBlockStyle, string>> = { title: 'T', heading: 'H', subheading: 'J', body: 'B', mono: 'M', quote: '' };
		this.menu<NoteBlockStyle>(anchor, localize('voltNotes.style', "Text Style"), styles.map(style => ({
			id: style,
			label: STYLE_LABELS[style],
			checked: style === current,
			className: `vn-style-item vn-style-${style}`,
			keybinding: keys[style] ? `${SHIFT_MOD}${keys[style]}` : undefined,
			data: style,
		})), style => this.edit(() => this.formatter.setBlockStyle(style)));
	}

	private showFontMenu(anchor: HTMLElement): void {
		const hasSelection = this.formatter.state().hasSelection;
		const noteFont = this.meta()?.font ?? 'sans';
		const fonts: readonly NoteFont[] = ['sans', 'serif', 'mono', 'hand'];
		this.menu<NoteFont>(anchor, localize('voltNotes.font', "Typeface"), fonts.map(font => ({
			id: font,
			label: FONT_LABELS[font],
			detail: hasSelection ? undefined : localize('voltNotes.fontWhole', "Whole note"),
			checked: !hasSelection && font === noteFont,
			className: `vn-font-item vn-font-${font}`,
			data: font,
		})), font => {
			if (font === 'hand') {
				registerScratchFonts(this.doc.ownerDocument);
			}
			if (hasSelection) {
				this.edit(() => this.formatter.setSpanAttribute('data-font', font));
			} else if (this.noteId) {
				this.notes.setFont(this.noteId, font);
			}
		});
	}

	private showSizeMenu(anchor: HTMLElement): void {
		const sizes: readonly { readonly id: NoteSize | 'normal'; readonly label: string }[] = [
			{ id: 'small', label: localize('voltNotes.size.small', "Small") },
			{ id: 'normal', label: localize('voltNotes.size.normal', "Normal") },
			{ id: 'large', label: localize('voltNotes.size.large', "Large") },
			{ id: 'huge', label: localize('voltNotes.size.huge', "Huge") },
		];
		this.menu<NoteSize | 'normal'>(anchor, localize('voltNotes.size', "Text Size"), sizes.map(size => ({ id: size.id, label: size.label, data: size.id })),
			size => this.edit(() => this.formatter.setSpanAttribute('data-size', size === 'normal' ? undefined : size)), 180);
	}

	private showCaseMenu(anchor: HTMLElement): void {
		const cases: readonly { readonly id: NoteTextCase; readonly label: string }[] = [
			{ id: 'upper', label: localize('voltNotes.case.upper', "UPPERCASE") },
			{ id: 'lower', label: localize('voltNotes.case.lower', "lowercase") },
			{ id: 'title', label: localize('voltNotes.case.title', "Capitalize Each Word") },
			{ id: 'sentence', label: localize('voltNotes.case.sentence', "Sentence case") },
		];
		this.menu<NoteTextCase>(anchor, localize('voltNotes.case', "Letter Case"), cases.map(item => ({ id: item.id, label: item.label, data: item.id })),
			mode => this.edit(() => this.formatter.setCase(mode)));
	}

	private showColorMenu(anchor: HTMLElement, attribute: 'data-color' | 'data-highlight'): void {
		const swatch = (color: NoteColor | undefined) => () => {
			const el = $('span.vn-swatch');
			if (color) {
				el.setAttribute(attribute === 'data-color' ? 'data-color' : 'data-highlight', color);
			}
			return el;
		};
		const items: IVoltMenuItem<NoteColor | undefined>[] = [
			{ id: 'none', label: attribute === 'data-color' ? localize('voltNotes.color.default', "Default") : localize('voltNotes.highlight.none', "No Highlight"), icon: swatch(undefined), data: undefined },
			...NOTE_COLORS.map(color => ({ id: color, label: COLOR_LABELS[color], icon: swatch(color), data: color })),
		];
		this.menu<NoteColor | undefined>(anchor, attribute === 'data-color' ? localize('voltNotes.textColor', "Text Colour") : localize('voltNotes.highlight', "Highlight"), items,
			color => this.edit(() => this.formatter.setSpanAttribute(attribute, color)), 180);
	}

	private showAlignMenu(anchor: HTMLElement): void {
		const current = this.formatter.state().align;
		const aligns: readonly { readonly id: NoteAlign; readonly label: string; readonly icon: string }[] = [
			{ id: 'left', label: localize('voltNotes.align.left', "Left"), icon: 'text-align-start' },
			{ id: 'center', label: localize('voltNotes.align.center', "Centre"), icon: 'text-align-center' },
			{ id: 'right', label: localize('voltNotes.align.right', "Right"), icon: 'text-align-end' },
		];
		this.menu<NoteAlign>(anchor, localize('voltNotes.align', "Alignment"), aligns.map(item => ({
			id: item.id,
			label: item.label,
			icon: () => scratchIcon(this.doc.ownerDocument, item.icon, { size: 16 }),
			checked: item.id === current,
			data: item.id,
		})), align => this.edit(() => this.formatter.setAlign(align)), 180);
	}

	private showMoreMenu(anchor: HTMLElement): void {
		type More = 'copy' | 'export' | 'delete';
		const icon = (name: string) => () => scratchIcon(this.doc.ownerDocument, name, { size: 16 });
		this.menu<More>(anchor, localize('voltNotes.more', "More"), [
			{ id: 'copy', label: localize('voltNotes.copyMarkdown', "Copy as Markdown"), icon: icon('copy'), data: 'copy' },
			{ id: 'export', label: localize('voltNotes.exportMarkdown', "Export as Markdown"), icon: icon('download'), data: 'export' },
			{ id: 'delete', label: localize('voltNotes.delete', "Delete Note"), icon: icon('trash-2'), data: 'delete' },
		], action => {
			switch (action) {
				case 'copy':
					void this.clipboardService.writeText(noteHtmlToMarkdown(this.currentHtml()));
					return;
				case 'export':
					void this.exportMarkdown();
					return;
				case 'delete':
					if (this.noteId) {
						void this.deleteNote(this.noteId);
					}
					return;
			}
		});
	}

	private async exportMarkdown(): Promise<void> {
		const meta = this.meta();
		const name = `${(meta?.title || 'note').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'note'}.md`;
		const defaultFolder = await this.fileDialogService.defaultFilePath();
		const target = await this.fileDialogService.showSaveDialog({
			title: localize('voltNotes.exportTitle', "Export Note"),
			defaultUri: defaultFolder.with({ path: `${defaultFolder.path.replace(/\/$/, '')}/${name}` }),
			filters: [{ name: 'Markdown', extensions: ['md'] }],
		});
		if (!target) {
			return;
		}
		try {
			await this.fileService.writeFile(target, VSBuffer.fromString(`${noteHtmlToMarkdown(this.currentHtml())}\n`));
		} catch (err) {
			this.notificationService.error(localize('voltNotes.exportFailed', "Could not export the note: {0}", err instanceof Error ? err.message : String(err)));
		}
	}

	private togglePin(): void {
		const meta = this.meta();
		if (meta) {
			this.notes.setPinned(meta.id, !meta.pinned);
		}
	}

	private openFullPage(): void {
		this.saveNow();
		void this.commandService.executeCommand(OPEN_NOTES_COMMAND_ID, this.noteId);
	}

	private besideChat(): boolean {
		return !!this.element.closest('.volt-agent-tools-part, .volt-agent-tools-area');
	}

	private async askLink(): Promise<void> {
		const saved = this.formatter.range()?.cloneRange();
		const current = this.formatter.state().link;
		const url = await this.quickInputService.input({
			prompt: localize('voltNotes.linkPrompt', "Link address (empty removes the link)"),
			value: current ?? 'https://',
			validateInput: async value => !value.trim() || /^(https?:\/\/|mailto:)\S+$/i.test(value.trim()) ? undefined : localize('voltNotes.linkInvalid', "Enter an http, https or mailto address"),
		});
		if (url === undefined) {
			return;
		}
		this.doc.focus({ preventScroll: true });
		if (saved) {
			this.formatter.select(saved);
		}
		this.edit(() => this.formatter.setLink(url.trim()));
	}

	// ---- Sending to a chat -----------------------------------------------------------------

	/** The note (or the selected part of it) as Markdown with its pictures. */
	private async payload(selectionOnly: boolean): Promise<INoteChatPayload | undefined> {
		const holder = this.doc.ownerDocument.createElement('div');
		const range = selectionOnly ? this.formatter.range() : undefined;
		if (selectionOnly) {
			if (!range || range.collapsed) {
				return undefined;
			}
			holder.appendChild(range.cloneContents());
		} else {
			holder.append(...Array.from(this.doc.childNodes).map(node => node.cloneNode(true)));
		}
		const images: IScratchAttachment[] = [];
		for (const figure of Array.from(holder.querySelectorAll('figure'))) {
			const assetId = figure.getAttribute('data-asset');
			const boardId = figure.getAttribute('data-board');
			if (assetId) {
				const bytes = await this.notes.readAsset(assetId);
				if (bytes) {
					images.push({ name: assetId, mime: figure.getAttribute('data-mime') ?? 'image/png', bytes: bytes.buffer });
				}
			} else if (boardId) {
				const png = await this.drawings.png(boardId, this.doc);
				if (png) {
					images.push({ name: `drawing-${images.length + 1}.png`, mime: 'image/png', bytes: png });
				}
			}
		}
		const text = noteHtmlToMarkdown(serializeNoteDom(holder));
		if (!text && !images.length) {
			return undefined;
		}
		const title = noteDisplayTitle(this.meta() ?? { title: '' });
		return { text, title, images };
	}

	private async send(selectionOnly: boolean, how: 'add' | 'send' | 'open' | 'implement'): Promise<void> {
		this.saveNow();
		const payload = await this.payload(selectionOnly);
		if (!payload) {
			this.notificationService.info(selectionOnly ? localize('voltNotes.nothingSelected', "Select some of the note first.") : localize('voltNotes.emptyNote', "This note is empty."));
			return;
		}
		const beside = this.instantiationService.invokeFunction(accessor => chatBesideNote(accessor, this.element));
		try {
			switch (how) {
				case 'add':
					if (beside) {
						addNoteToChat(beside, payload);
					}
					return;
				case 'open':
					await this.instantiationService.invokeFunction(accessor => openNoteInNewChat(accessor, payload));
					return;
				case 'send':
				case 'implement': {
					const text = how === 'implement' ? `${localize('voltNotes.implementPrompt', "Implement this plan:")}\n\n${payload.text}` : payload.text;
					const sessionId = await this.instantiationService.invokeFunction(accessor => sendNoteToNewChat(accessor, { ...payload, text }, beside));
					this.notificationService.prompt(Severity.Info, localize('voltNotes.sent', "Sent to a new chat."), [{
						label: localize('voltNotes.openChat', "Open Chat"),
						run: () => void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, sessionId),
					}]);
					return;
				}
			}
		} catch (err) {
			this.logService.error('[volt notes] could not send to a chat', err);
			this.notificationService.error(localize('voltNotes.sendFailed', "Could not send to a chat: {0}", err instanceof Error ? err.message : String(err)));
		}
	}

	private showSendMenu(anchor: HTMLElement, selectionOnly: boolean): void {
		type How = 'add' | 'send' | 'open' | 'implement';
		const beside = this.besideChat();
		const icon = (name: string) => () => scratchIcon(this.doc.ownerDocument, name, { size: 16 });
		const items: IVoltMenuItem<How>[] = [];
		if (beside) {
			items.push({ id: 'add', label: selectionOnly ? localize('voltNotes.addSelection', "Add Selection to Chat") : localize('voltNotes.addNote', "Add Note to Chat"), detail: localize('voltNotes.addDetail', "Into the chat beside this note"), icon: icon('message-square-plus'), data: 'add' });
		}
		items.push(
			{ id: 'send', label: localize('voltNotes.sendNew', "Send to New Chat"), detail: localize('voltNotes.sendNewDetail', "Starts now, you stay here"), icon: icon('chat-send'), data: 'send' },
			{ id: 'open', label: localize('voltNotes.openNew', "Open in New Chat"), detail: localize('voltNotes.openNewDetail', "As a draft to add to"), icon: icon('external-link'), data: 'open' },
			{ id: 'implement', label: localize('voltNotes.implement', "Implement as a Plan"), detail: localize('voltNotes.implementDetail', "A new chat builds it"), icon: icon('list-checks'), data: 'implement' },
		);
		const saved = this.formatter.range()?.cloneRange();
		showVoltMenu<How>(this.contextViewService, {
			anchor,
			ariaLabel: localize('voltNotes.send', "Send"),
			width: 320,
			align: 'right',
			sections: [{ id: 'main', items }],
			onPick: item => {
				if (saved) {
					this.formatter.select(saved);
				}
				void this.send(selectionOnly, item.data);
			},
		});
	}

	// ---- Selection bar ---------------------------------------------------------------------

	private buildSelectionBar(): HTMLElement {
		const bar = this.selectionBar;
		const mark = (icon: string, label: string, which: NoteMark) => {
			const button = this.tool(bar, icon, label, undefined, () => this.edit(() => this.formatter.toggleMark(which)));
			button.setAttribute('data-mark', which);
		};
		mark('bold', localize('voltNotes.bold', "Bold"), 'bold');
		mark('italic', localize('voltNotes.italic', "Italic"), 'italic');
		mark('underline', localize('voltNotes.underline', "Underline"), 'underline');
		this.tool(bar, 'highlighter', localize('voltNotes.highlight', "Highlight"), undefined, button => this.showColorMenu(button, 'data-highlight'));
		append(bar, $('span.vn-selection-divider'));
		const action = (label: string, shortcut: string | undefined, run: () => void) => {
			const button = append(bar, $('button.vn-selection-action')) as HTMLButtonElement;
			button.type = 'button';
			append(button, $('span')).textContent = label;
			if (shortcut) {
				append(button, $('span.vn-selection-key')).textContent = shortcut;
			}
			this._register(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
			this._register(addDisposableListener(button, 'click', e => {
				e.preventDefault();
				run();
			}));
			return button;
		};
		const add = action(localize('voltNotes.addToChat', "Add to Chat"), `${MOD}L`, () => void this.send(true, 'add'));
		action(localize('voltNotes.sendNew', "Send to New Chat"), undefined, () => void this.send(true, 'send'));
		const more = action(localize('voltNotes.moreChat', "More"), undefined, () => this.showSendMenu(more, true));
		more.appendChild(scratchIcon(more.ownerDocument, 'chevron-down', { size: 12 }));
		return add;
	}

	private scheduleSelectionBar(): void {
		this.selectionFrame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => this.layoutSelectionBar());
	}

	private layoutSelectionBar(): void {
		const range = this.pointerSelecting || !this.visible || this.overlay.value ? undefined : this.formatter.range();
		const figure = range ? this.figureOf(range) : undefined;
		for (const selected of Array.from(this.doc.querySelectorAll('figure.vn-selected'))) {
			if (selected !== figure) {
				selected.classList.remove('vn-selected');
			}
		}
		figure?.classList.add('vn-selected');
		if (!range || range.collapsed || !range.toString().trim()) {
			this.selectionBar.classList.remove('visible');
			return;
		}
		const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
		const first = rects[0] ?? range.getBoundingClientRect();
		const last = rects.at(-1) ?? first;
		const bounds = this.main.getBoundingClientRect();
		const view = this.scroller.getBoundingClientRect();
		if (last.bottom < view.top || first.top > view.bottom) {
			this.selectionBar.classList.remove('visible');
			return;
		}
		this.selectionAddToChat.classList.toggle('hidden', !this.besideChat());
		const state = this.formatter.state();
		for (const button of Array.from(this.selectionBar.querySelectorAll<HTMLElement>('[data-mark]'))) {
			button.classList.toggle('active', state.marks.has(button.getAttribute('data-mark') as NoteMark));
		}
		this.selectionBar.classList.add('visible');
		const width = this.selectionBar.offsetWidth;
		const height = this.selectionBar.offsetHeight;
		let top = first.top - height - 8;
		if (top < view.top + 4) {
			top = last.bottom + 8;
		}
		const left = Math.max(bounds.left + 8, Math.min(first.left, bounds.right - width - 8));
		this.selectionBar.style.left = `${Math.round(left - bounds.left)}px`;
		this.selectionBar.style.top = `${Math.round(top - bounds.top)}px`;
	}

	/** The figure a selection is exactly on (a clicked picture). */
	private figureOf(range: Range): HTMLElement | undefined {
		if (range.collapsed || range.startContainer !== range.endContainer || range.endOffset - range.startOffset !== 1) {
			return undefined;
		}
		const node = range.startContainer.childNodes[range.startOffset];
		return isHTMLElement(node) && node.tagName === 'FIGURE' ? node : undefined;
	}

	// ---- Editing ---------------------------------------------------------------------------

	private installEditing(): void {
		const doc = this.doc;
		const win = getWindow(doc);
		this._register(addDisposableListener(doc, 'input', e => this.onInput(e as InputEvent)));
		this._register(addDisposableListener(doc, 'keydown', e => this.onKeyDown(e)));
		this._register(addDisposableListener(doc, 'paste', e => this.onPaste(e)));
		this._register(addDisposableListener(doc, 'drop', e => this.onDrop(e)));
		this._register(addDisposableListener(doc, 'dragover', e => {
			if (e.dataTransfer?.types.includes('Files')) {
				e.preventDefault();
			}
		}));
		this._register(addDisposableListener(doc, 'pointerdown', e => this.onPointerDown(e)));
		this._register(addDisposableListener(doc, 'dblclick', e => this.onDoubleClick(e)));
		this._register(addDisposableListener(doc, 'click', e => {
			const link = (e.target as Element | null)?.closest?.('a');
			if (link && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				const href = link.getAttribute('href');
				if (href) {
					void this.commandService.executeCommand('vscode.open', href);
				}
			}
		}));
		this._register(addDisposableListener(doc.ownerDocument, 'selectionchange', () => {
			if (!this.visible) {
				return;
			}
			const selection = win.getSelection();
			if (selection?.anchorNode && doc.contains(selection.anchorNode)) {
				this.refreshToolbar();
				this.scheduleSelectionBar();
			} else if (this.selectionBar.classList.contains('visible') && !this.selectionBar.contains(doc.ownerDocument.activeElement)) {
				this.scheduleSelectionBar();
			}
		}));
		this._register(addDisposableListener(win, 'pointerup', () => {
			if (this.pointerSelecting) {
				this.pointerSelecting = false;
				this.scheduleSelectionBar();
			}
		}, true));
		this._register(addDisposableListener(this.scroller, 'scroll', () => {
			if (this.selectionBar.classList.contains('visible')) {
				this.scheduleSelectionBar();
			}
		}));
		// Clicking the empty page under the text puts the caret on its last line.
		this._register(addDisposableListener(this.scroller, 'mousedown', e => {
			if (e.target !== this.scroller) {
				return;
			}
			e.preventDefault();
			this.focusEnd();
		}));
	}

	private onInput(e: InputEvent): void {
		if (e.inputType === 'insertText' && e.data === ' ') {
			this.formatter.applyTypedMarkdown();
		} else if (e.inputType === 'insertParagraph') {
			// A new checklist line starts unchecked, whatever the line above was.
			const range = this.formatter.range();
			const item = range ? (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer as Element : range.startContainer.parentElement)?.closest('li[data-checked="true"]') : undefined;
			if (item && !(item.textContent ?? '').trim()) {
				item.setAttribute('data-checked', 'false');
			}
		}
		// Typing in a placeholder makes the line the user's: the agent no longer writes over it.
		const at = this.formatter.range()?.startContainer;
		const placeholder = (at?.nodeType === Node.ELEMENT_NODE ? at as Element : at?.parentElement)?.closest('[data-pending]');
		if (placeholder) {
			placeholder.removeAttribute('data-pending');
			this.syncAgentPresence();
		}
		this.afterEdit();
	}

	private onKeyDown(e: KeyboardEvent): void {
		const doc = this.doc.ownerDocument;
		const mod = isMacintosh ? e.metaKey : e.ctrlKey;
		const handled = (run: () => void) => {
			e.preventDefault();
			e.stopPropagation();
			run();
		};
		const key = e.key.toLowerCase();
		if (mod && !e.altKey) {
			if (!e.shiftKey) {
				switch (key) {
					case 'b': return handled(() => this.edit(() => this.formatter.toggleMark('bold')));
					case 'i': return handled(() => this.edit(() => this.formatter.toggleMark('italic')));
					case 'u': return handled(() => this.edit(() => this.formatter.toggleMark('underline')));
					case 'e': return handled(() => this.edit(() => this.formatter.toggleMark('code')));
					case 'k': return handled(() => void this.askLink());
					case 'z': return handled(() => {
						doc.execCommand('undo');
						this.afterEdit();
					});
					case 'a': return handled(() => {
						const range = doc.createRange();
						range.selectNodeContents(this.doc);
						this.formatter.select(range);
					});
					case 's': return handled(() => this.saveNow());
					case 'l':
						if (this.formatter.state().hasSelection && this.besideChat()) {
							return handled(() => void this.send(true, 'add'));
						}
						return;
				}
			} else {
				switch (key) {
					case 'x': return handled(() => this.edit(() => this.formatter.toggleMark('strike')));
					case 'z': return handled(() => {
						doc.execCommand('redo');
						this.afterEdit();
					});
					case '7': case '&': return handled(() => this.edit(() => this.formatter.toggleList('numbers')));
					case '8': case '*': return handled(() => this.edit(() => this.formatter.toggleList('bullets')));
					case 'l': return handled(() => this.edit(() => this.formatter.toggleList('checklist')));
					case 't': return handled(() => this.edit(() => this.formatter.setBlockStyle('title')));
					case 'h': return handled(() => this.edit(() => this.formatter.setBlockStyle('heading')));
					case 'j': return handled(() => this.edit(() => this.formatter.setBlockStyle('subheading')));
					case 'b': return handled(() => this.edit(() => this.formatter.setBlockStyle('body')));
					case 'm': return handled(() => this.edit(() => this.formatter.setBlockStyle('mono')));
				}
			}
			return;
		}
		if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
			const range = this.formatter.range();
			const at = range ? (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer as Element : range.startContainer.parentElement) : null;
			if (at?.closest('li')) {
				return handled(() => this.edit(() => this.formatter.indent(e.shiftKey)));
			}
			if (!e.shiftKey) {
				return handled(() => {
					doc.execCommand('insertText', false, '\t');
					this.afterEdit();
				});
			}
			return handled(() => undefined);
		}
		if (e.key === 'Enter' && !e.shiftKey) {
			const figure = this.selectedFigure();
			if (figure?.hasAttribute('data-board')) {
				return handled(() => void this.openDrawing(figure));
			}
		}
	}

	private selectedFigure(): HTMLElement | undefined {
		const range = this.formatter.range();
		return range ? this.figureOf(range) : undefined;
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.button !== 0) {
			return;
		}
		const target = e.target as HTMLElement | null;
		const handle = target?.closest<HTMLElement>('.vn-figure-resize');
		const figure = target?.closest<HTMLElement>('figure');
		if (handle && figure) {
			this.resizeImage(figure, e);
			return;
		}
		if (figure && this.doc.contains(figure)) {
			e.preventDefault();
			this.doc.focus({ preventScroll: true });
			const range = this.doc.ownerDocument.createRange();
			range.selectNode(figure);
			this.formatter.select(range);
			if (target?.closest('.vn-figure-action')) {
				void this.activateFigure(figure);
			}
			return;
		}
		// The checkbox sits in the list's margin, left of the item's text.
		const item = target?.closest<HTMLElement>('li[data-checked]');
		if (item && this.doc.contains(item) && target === item) {
			const rect = item.getBoundingClientRect();
			if (e.clientX < rect.left + 4) {
				e.preventDefault();
				item.setAttribute('data-checked', item.getAttribute('data-checked') === 'true' ? 'false' : 'true');
				this.markEdited();
				return;
			}
		}
		this.pointerSelecting = true;
		this.selectionBar.classList.remove('visible');
	}

	private onDoubleClick(e: MouseEvent): void {
		const figure = (e.target as HTMLElement | null)?.closest<HTMLElement>('figure');
		if (figure && this.doc.contains(figure)) {
			e.preventDefault();
			void this.activateFigure(figure);
		}
	}

	private activateFigure(figure: HTMLElement): Promise<void> {
		return figure.hasAttribute('data-board') ? this.openDrawing(figure) : this.viewImage(figure);
	}

	private onPaste(e: ClipboardEvent): void {
		const data = e.clipboardData;
		if (!data) {
			return;
		}
		const files = Array.from(data.files).filter(file => IMAGE_MIMES.has(file.type));
		if (files.length) {
			e.preventDefault();
			void this.insertImageFiles(files);
			return;
		}
		const html = data.getData('text/html');
		const text = data.getData('text/plain');
		const doc = this.doc.ownerDocument;
		if (html) {
			e.preventDefault();
			const rich = pastedHtmlToRich(html, doc);
			if (rich) {
				doc.execCommand('insertHTML', false, trustedNoteHtml(rich) as unknown as string);
			} else if (text) {
				doc.execCommand('insertText', false, text);
			}
			this.afterEdit();
			return;
		}
		if (text && looksLikeMarkdown(text)) {
			e.preventDefault();
			doc.execCommand('insertHTML', false, trustedNoteHtml(markdownToRichHtml(text, doc)) as unknown as string);
			this.afterEdit();
		}
	}

	private onDrop(e: DragEvent): void {
		const files = Array.from(e.dataTransfer?.files ?? []).filter(file => IMAGE_MIMES.has(file.type));
		if (!files.length) {
			return;
		}
		e.preventDefault();
		const position = (this.doc.ownerDocument as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null }).caretPositionFromPoint?.(e.clientX, e.clientY);
		if (position && this.doc.contains(position.offsetNode)) {
			const range = this.doc.ownerDocument.createRange();
			range.setStart(position.offsetNode, position.offset);
			range.collapse(true);
			this.formatter.select(range);
		}
		void this.insertImageFiles(files);
	}

	// ---- Images ----------------------------------------------------------------------------

	private async pickImages(): Promise<void> {
		const saved = this.formatter.range()?.cloneRange();
		const resources = await this.fileDialogService.showOpenDialog({
			title: localize('voltNotes.pickImages', "Add Images"),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: true,
			filters: [{ name: localize('voltNotes.imageFilter', "Images"), extensions: Object.keys(IMAGE_EXTENSION_MIMES) }],
		});
		if (!resources?.length) {
			return;
		}
		this.doc.focus({ preventScroll: true });
		if (saved) {
			this.formatter.select(saved);
		}
		for (const resource of resources) {
			const extension = resource.path.split('.').pop()?.toLowerCase() ?? '';
			const mime = IMAGE_EXTENSION_MIMES[extension];
			if (!mime) {
				continue;
			}
			try {
				const bytes = (await this.fileService.readFile(resource)).value.buffer;
				await this.insertImage(bytes, mime);
			} catch (err) {
				this.logService.warn('[volt notes] could not read an image', err);
				this.notificationService.error(localize('voltNotes.imageFailed', "Could not add the image."));
			}
		}
	}

	private async insertImageFiles(files: readonly File[]): Promise<void> {
		for (const file of files) {
			try {
				await this.insertImage(new Uint8Array(await file.arrayBuffer()), file.type);
			} catch (err) {
				this.logService.warn('[volt notes] could not add a pasted image', err);
				this.notificationService.error(localize('voltNotes.imageFailed', "Could not add the image."));
			}
		}
	}

	private async insertImage(bytes: Uint8Array, mime: string): Promise<void> {
		const noteId = this.noteId;
		const assetId = await this.notes.putAsset(bytes, mime);
		if (noteId !== this.noteId) {
			return;
		}
		this.formatter.insertBlockHtml(imageFigureHtml(assetId, mime));
		this.afterEdit();
	}

	private async viewImage(figure: HTMLElement): Promise<void> {
		const assetId = figure.getAttribute('data-asset');
		const mime = figure.getAttribute('data-mime') ?? 'image/png';
		const bytes = assetId ? await this.notes.readAsset(assetId) : undefined;
		if (!assetId || !bytes) {
			return;
		}
		showAgentImageViewer(options => this.instantiationService.createInstance(AgentImageViewer, options), {
			anchor: this.element,
			images: [{ name: assetId, title: localize('voltNotes.imageTitle', "Image in {0}", noteDisplayTitle(this.meta() ?? { title: '' })), bytes: bytes.buffer, mime }],
			index: 0,
			// Marked up in the viewer (arrows, boxes, crop): the note takes the new picture.
			onSave: (_index, edited, editedMime) => {
				void this.notes.putAsset(edited, editedMime).then(nextId => {
					if (!figure.isConnected) {
						return;
					}
					figure.setAttribute('data-asset', nextId);
					figure.setAttribute('data-mime', editedMime);
					figure.removeAttribute('data-ready');
					this.afterEdit();
				});
			},
		});
	}

	private resizeImage(figure: HTMLElement, e: PointerEvent): void {
		e.preventDefault();
		e.stopPropagation();
		const handle = e.target as HTMLElement;
		const startX = e.clientX;
		const startWidth = figure.getBoundingClientRect().width;
		const max = this.doc.clientWidth;
		handle.setPointerCapture(e.pointerId);
		const store = new DisposableStore();
		store.add(addDisposableListener(handle, 'pointermove', move => {
			const width = Math.round(Math.max(MIN_IMAGE_WIDTH, Math.min(max, startWidth + (move.clientX - startX))));
			figure.setAttribute('data-width', String(width));
			figure.style.width = `${width}px`;
		}));
		const end = () => {
			store.dispose();
			this.markEdited();
		};
		store.add(addDisposableListener(handle, 'pointerup', end));
		store.add(addDisposableListener(handle, 'pointercancel', end));
	}

	// ---- Figures ---------------------------------------------------------------------------

	/** Draws what figures show (the picture, its handles) for every figure not drawn yet. */
	private hydrateFigures(): void {
		for (const figure of Array.from(this.doc.querySelectorAll<HTMLElement>('figure:not([data-ready])'))) {
			figure.setAttribute('data-ready', 'true');
			figure.contentEditable = 'false';
			figure.replaceChildren();
			figure.style.width = '';
			if (figure.hasAttribute('data-board')) {
				this.hydrateDrawing(figure);
			} else if (figure.hasAttribute('data-asset')) {
				this.hydrateImage(figure);
			} else {
				figure.remove();
			}
		}
	}

	private hydrateImage(figure: HTMLElement): void {
		figure.classList.add('vn-figure', 'vn-image');
		const assetId = figure.getAttribute('data-asset')!;
		const mime = figure.getAttribute('data-mime') ?? 'image/png';
		const width = Number(figure.getAttribute('data-width'));
		if (width >= MIN_IMAGE_WIDTH) {
			figure.style.width = `${width}px`;
		}
		const img = append(figure, $('img')) as HTMLImageElement;
		img.draggable = false;
		img.alt = '';
		const view = append(figure, $('span.vn-figure-action'));
		view.appendChild(scratchIcon(view.ownerDocument, 'maximize-2', { size: 14 }));
		setAgentTooltip(view, localize('voltNotes.viewImage', "View and Mark Up"));
		append(figure, $('span.vn-figure-resize'));
		void this.notes.assetUrl(assetId, mime).then(url => {
			if (url && figure.isConnected) {
				img.src = url;
			} else if (!url) {
				figure.classList.add('vn-missing');
				figure.textContent = localize('voltNotes.imageMissing', "This image is missing.");
			}
		});
	}

	private hydrateDrawing(figure: HTMLElement): void {
		figure.classList.add('vn-figure', 'vn-drawing');
		const boardId = figure.getAttribute('data-board')!;
		const body = append(figure, $('.vn-drawing-body'));
		const action = append(figure, $('span.vn-figure-action'));
		action.appendChild(scratchIcon(action.ownerDocument, 'pencil', { size: 14 }));
		append(action, $('span')).textContent = localize('voltNotes.editDrawing', "Edit Drawing");
		const placeholder = (text: string) => {
			body.replaceChildren();
			const empty = append(body, $('.vn-drawing-empty'));
			empty.appendChild(scratchIcon(empty.ownerDocument, 'pencil', { size: 18 }));
			append(empty, $('span')).textContent = text;
		};
		placeholder(localize('voltNotes.drawingLoading', "Drawing"));
		void this.drawings.picture(boardId, this.doc).then(picture => {
			if (!figure.isConnected || figure.getAttribute('data-board') !== boardId) {
				return;
			}
			if (!picture) {
				placeholder(this.drawings.exists(boardId)
					? localize('voltNotes.drawingEmpty', "Empty drawing. Double-click to draw.")
					: localize('voltNotes.drawingGone', "This drawing's board was deleted."));
				return;
			}
			body.replaceChildren();
			const img = append(body, $('img')) as HTMLImageElement;
			img.draggable = false;
			img.alt = localize('voltNotes.drawingAlt', "Drawing");
			img.src = picture.url;
			img.style.width = `${Math.round(picture.width)}px`;
		});
	}

	// ---- Drawings --------------------------------------------------------------------------

	private async insertDrawing(): Promise<void> {
		const noteId = this.noteId;
		let boardId: string;
		try {
			boardId = await this.drawings.create(this.meta()?.title ?? '');
		} catch (err) {
			this.logService.error('[volt notes] could not start a drawing', err);
			this.notificationService.error(localize('voltNotes.drawingFailed', "Could not start a drawing."));
			return;
		}
		if (noteId !== this.noteId) {
			return;
		}
		const figure = this.formatter.insertBlockHtml(drawingFigureHtml(boardId));
		this.afterEdit();
		if (figure) {
			await this.openDrawing(figure);
		}
	}

	private async openDrawing(figure: HTMLElement): Promise<void> {
		const boardId = figure.getAttribute('data-board');
		if (!boardId || this.overlay.value) {
			return;
		}
		if (!this.drawings.exists(boardId)) {
			this.notificationService.info(localize('voltNotes.drawingGone', "This drawing's board was deleted."));
			return;
		}
		this.saveNow();
		this.selectionBar.classList.remove('visible');
		const overlay = this.instantiationService.createInstance(NoteDrawingOverlay, this.main, boardId, () => {
			if (this.overlay.value === overlay) {
				this.overlay.clear();
			}
			this.main.classList.remove('vn-drawing-open');
			// The picture in the note is drawn again from the board.
			for (const shown of Array.from(this.doc.querySelectorAll<HTMLElement>('figure[data-board]'))) {
				if (shown.getAttribute('data-board') === boardId) {
					shown.removeAttribute('data-ready');
				}
			}
			this.hydrateFigures();
			this.focus();
		});
		this.overlay.value = overlay;
		this.main.classList.add('vn-drawing-open');
		this.relayout();
		try {
			await overlay.open();
		} catch (err) {
			this.logService.error('[volt notes] could not open the drawing', err);
			this.closeDrawing();
			this.notificationService.error(localize('voltNotes.drawingOpenFailed', "Could not open the drawing."));
		}
	}

	private closeDrawing(): void {
		if (this.overlay.value) {
			this.overlay.clear();
			this.main.classList.remove('vn-drawing-open');
		}
	}

	// ---- Layout ----------------------------------------------------------------------------

	private sidebarOpen(): boolean {
		return this.sidebarChoice ?? this.width >= SIDEBAR_AUTO_MIN_WIDTH;
	}

	private toggleSidebar(): void {
		this.sidebarChoice = !this.sidebarOpen();
		this.storageService.store(SIDEBAR_KEY, this.sidebarChoice ? 'open' : 'closed', StorageScope.PROFILE, StorageTarget.USER);
		this.relayout();
	}

	layout(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.relayout();
	}

	private relayout(): void {
		if (!this.width || !this.height) {
			return;
		}
		const open = this.sidebarOpen();
		const side = open ? Math.min(SIDEBAR_WIDTH, Math.round(this.width * 0.45)) : 0;
		this.element.classList.toggle('vn-side-closed', !open);
		this.sidebar.element.style.width = `${side}px`;
		this.sidebar.layout(this.height);
		this.overlay.value?.layout(this.width - side, this.height);
		this.refs.full.classList.toggle('hidden', !this.besideChat());
		if (this.selectionBar.classList.contains('visible')) {
			this.scheduleSelectionBar();
		}
		this.agentWriter.relayout();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) {
			this.agentWriter.finish();
			this.agentWriter.stopWaiting();
			this.saveNow();
			this.selectionBar.classList.remove('visible');
		} else {
			this.sidebar.refresh();
			this.refreshChrome();
			// The note may have been edited in another Notes tab while this one was hidden.
			void this.reloadFromDisk().then(() => this.syncAgentPresence());
		}
	}

	focus(): void {
		if (this.overlay.value) {
			return;
		}
		if (!this.formatter.range()) {
			this.focusEnd();
		} else {
			this.doc.focus({ preventScroll: true });
		}
	}

	private focusEnd(): void {
		this.doc.focus({ preventScroll: true });
		const range = this.doc.ownerDocument.createRange();
		range.selectNodeContents(this.doc);
		range.collapse(false);
		this.formatter.select(range);
	}
}
