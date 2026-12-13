/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler, Sequencer } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileOperationError, FileOperationResult, FileSystemProviderCapabilities, IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { emptyNotesIndex, INoteDocument, INoteMeta, INotePlanLink, INotesIndex, mergeNotesIndex, NoteFont, noteTitleAndExcerpt, parseNoteDocument, parseNotesIndex } from '../../common/notes/notesModel.js';

export const IVoltNotesService = createDecorator<IVoltNotesService>('voltNotesService');

export interface INoteCreateOptions {
	readonly html?: string;
	readonly plan?: INotePlanLink;
	readonly font?: NoteFont;
	/** The chat whose agent is writing it. */
	readonly sessionId?: string;
}

/** An agent changed a note (note_write): the page showing it draws the change as it is written. */
export interface INoteAgentEdit {
	readonly noteId: string;
	/** The section written; unset when only the outline was laid down. */
	readonly sectionId?: string;
	/** Who writes, for the cursor's label ("Claude"). */
	readonly author: string;
	readonly sessionId?: string;
	readonly at: number;
}

/** How long after its last write an agent still counts as writing a note (while its chat runs). */
export const NOTE_AGENT_ACTIVE_MS = 240_000;

/**
 * The user's notes: `User/voltNotes/` holds `index.json`, one `notes/<id>.json` per note, pasted
 * images in `assets/` and deleted notes in `trash/`. Saves follow edits by a third of a second,
 * land atomically, and are flushed before the window closes.
 */
export interface IVoltNotesService {
	readonly _serviceBrand: undefined;
	readonly whenReady: Promise<void>;
	readonly index: INotesIndex;
	readonly onDidChangeIndex: Event<void>;
	/** Another window saved this note. */
	readonly onDidChangeNoteOnDisk: Event<string>;
	/** An agent is about to change this note: a page showing it hands over what the user typed. */
	readonly onWillAgentEdit: Event<string>;
	readonly onDidAgentEdit: Event<INoteAgentEdit>;
	getNote(id: string): INoteMeta | undefined;
	/** The note an agent's chat last wrote in. */
	findSessionNote(sessionId: string): INoteMeta | undefined;
	/**
	 * An agent's change: `edit` gets the note's HTML as it is now (what the user typed included) and
	 * returns the new one, with the section it wrote. Resolves false when the note cannot be read.
	 */
	agentEdit(id: string, edit: (html: string) => { readonly html: string; readonly sectionId?: string }, info: { readonly author: string; readonly sessionId?: string }): Promise<boolean>;
	/** The agent's latest write in this note, if it was moments ago. */
	agentActivity(id: string): INoteAgentEdit | undefined;
	createNote(options?: INoteCreateOptions): Promise<string>;
	/** The note's HTML: what was last given to `saveNote`, else what is on disk. Undefined when it cannot be read. */
	readNote(id: string): Promise<string | undefined>;
	/** Takes the note's new HTML; its title and excerpt follow at once, the file shortly after. */
	saveNote(id: string, html: string): void;
	setPinned(id: string, pinned: boolean): void;
	setFont(id: string, font: NoteFont): void;
	setLastOpened(id: string): void;
	/** Moves the note to the trash. */
	deleteNote(id: string): Promise<void>;
	/** Brings back a note deleted in this window. */
	restoreNote(id: string): Promise<boolean>;
	/** The note opened from a chat's plan card, if it still exists. */
	findPlanNote(sessionId: string, blockId: string): INoteMeta | undefined;
	putAsset(bytes: Uint8Array, mime: string): Promise<string>;
	readAsset(assetId: string): Promise<VSBuffer | undefined>;
	/** A blob: URL for an image element, cached for the window's life. */
	assetUrl(assetId: string, mime: string): Promise<string | undefined>;
	flush(): Promise<void>;
}

const ROOT = 'voltNotes';
const INDEX_FILE = 'index.json';
const SAVE_DELAY_MS = 350;
const INDEX_SAVE_DELAY_MS = 300;

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
	'image/avif': 'avif',
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function isNotFound(err: unknown): boolean {
	return err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND;
}

class VoltNotesService extends Disposable implements IVoltNotesService {

	declare readonly _serviceBrand: undefined;

	private readonly root: URI;
	private readonly indexFile: URI;
	private readonly atomic: boolean;
	private _index: INotesIndex = emptyNotesIndex();
	private indexDirty = false;
	private indexLastWritten: string | undefined;
	private readonly indexSequencer = new Sequencer();
	private readonly indexScheduler: RunOnceScheduler;
	private readonly indexReloadScheduler: RunOnceScheduler;
	/** HTML waiting to be written, by note. */
	private readonly pending = new Map<string, string>();
	/** What this window last wrote or read, by note: a file change that matches it is our own. */
	private readonly known = new Map<string, string>();
	private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly writes = new Map<string, Promise<void>>();
	private readonly assetUrls = new Map<string, Promise<string | undefined>>();
	private readonly agentEdits = new Map<string, INoteAgentEdit>();
	readonly whenReady: Promise<void>;

	private readonly _onDidChangeIndex = this._register(new Emitter<void>());
	readonly onDidChangeIndex = this._onDidChangeIndex.event;
	private readonly _onDidChangeNoteOnDisk = this._register(new Emitter<string>());
	readonly onDidChangeNoteOnDisk = this._onDidChangeNoteOnDisk.event;
	private readonly _onWillAgentEdit = this._register(new Emitter<string>());
	readonly onWillAgentEdit = this._onWillAgentEdit.event;
	private readonly _onDidAgentEdit = this._register(new Emitter<INoteAgentEdit>());
	readonly onDidAgentEdit = this._onDidAgentEdit.event;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super();
		this.root = joinPath(environmentService.userRoamingDataHome, ROOT);
		this.indexFile = joinPath(this.root, INDEX_FILE);
		this.atomic = fileService.hasCapability(this.root, FileSystemProviderCapabilities.FileAtomicWrite);
		this.indexScheduler = this._register(new RunOnceScheduler(() => void this.saveIndex(), INDEX_SAVE_DELAY_MS));
		this.indexReloadScheduler = this._register(new RunOnceScheduler(() => void this.reloadIndex(), 150));
		this.whenReady = this.init();
		this._register(lifecycleService.onWillShutdown(e => e.join(this.flush(), { id: 'voltNotes', label: localize('voltNotes.saving', "Saving notes") })));
		this._register(toDisposable(() => {
			for (const timer of this.saveTimers.values()) {
				clearTimeout(timer);
			}
			for (const url of this.assetUrls.values()) {
				void url.then(u => u && URL.revokeObjectURL(u));
			}
		}));
	}

	private noteFile(id: string): URI {
		return joinPath(this.root, 'notes', `${id}.json`);
	}

	private trashFile(id: string): URI {
		return joinPath(this.root, 'trash', `${id}.json`);
	}

	private async init(): Promise<void> {
		try {
			await this.fileService.createFolder(joinPath(this.root, 'notes'));
		} catch {
			// Exists already.
		}
		await this.reloadIndex();
		this._register(this.fileService.watch(this.root, { recursive: true, excludes: ['**/assets/**', '**/trash/**'] }));
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.contains(this.indexFile)) {
				this.indexReloadScheduler.schedule();
			}
			for (const id of this.known.keys()) {
				if (!this.pending.has(id) && e.contains(this.noteFile(id))) {
					void this.checkNoteOnDisk(id);
				}
			}
		}));
	}

	get index(): INotesIndex {
		return this._index;
	}

	getNote(id: string): INoteMeta | undefined {
		return this._index.notes.find(meta => meta.id === id && !meta.deleted);
	}

	findPlanNote(sessionId: string, blockId: string): INoteMeta | undefined {
		return this._index.notes.find(meta => !meta.deleted && meta.plan?.sessionId === sessionId && meta.plan.blockId === blockId);
	}

	findSessionNote(sessionId: string): INoteMeta | undefined {
		return this._index.notes.filter(meta => !meta.deleted && meta.sessionId === sessionId).sort((a, b) => b.edited - a.edited)[0];
	}

	agentActivity(id: string): INoteAgentEdit | undefined {
		const last = this.agentEdits.get(id);
		return last && Date.now() - last.at < NOTE_AGENT_ACTIVE_MS ? last : undefined;
	}

	async agentEdit(id: string, edit: (html: string) => { readonly html: string; readonly sectionId?: string }, info: { readonly author: string; readonly sessionId?: string }): Promise<boolean> {
		await this.whenReady;
		if (!this.getNote(id)) {
			return false;
		}
		this._onWillAgentEdit.fire(id);
		const html = await this.readNote(id);
		if (html === undefined) {
			return false;
		}
		const next = edit(html);
		this.saveNote(id, next.html);
		if (info.sessionId && this.getNote(id)?.sessionId !== info.sessionId) {
			const sessionId = info.sessionId;
			this.updateMeta(id, meta => ({ ...meta, sessionId }));
		}
		const event: INoteAgentEdit = { noteId: id, author: info.author, at: Date.now(), ...(info.sessionId ? { sessionId: info.sessionId } : {}), ...(next.sectionId ? { sectionId: next.sectionId } : {}) };
		this.agentEdits.set(id, event);
		this._onDidAgentEdit.fire(event);
		return true;
	}

	private setIndex(next: INotesIndex): void {
		this._index = next;
		this.indexDirty = true;
		this.indexScheduler.schedule();
		this._onDidChangeIndex.fire();
	}

	private updateMeta(id: string, update: (meta: INoteMeta) => INoteMeta): void {
		const current = this._index.notes.find(meta => meta.id === id);
		if (!current) {
			return;
		}
		const next = update(current);
		if (next !== current) {
			this.setIndex({ ...this._index, notes: this._index.notes.map(meta => meta === current ? next : meta) });
		}
	}

	private async readIndexFromDisk(): Promise<{ readonly index: INotesIndex; readonly text: string } | undefined> {
		try {
			const text = (await this.fileService.readFile(this.indexFile)).value.toString();
			return { index: parseNotesIndex(JSON.parse(text)), text };
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn('[volt notes] could not read the notes index', err);
			}
			return undefined;
		}
	}

	/** Takes in what another window wrote to the index. */
	private async reloadIndex(): Promise<void> {
		const disk = await this.readIndexFromDisk();
		if (!disk || disk.text === this.indexLastWritten) {
			return;
		}
		const merged = mergeNotesIndex(this._index, disk.index, Date.now());
		if (JSON.stringify(merged) !== JSON.stringify(this._index)) {
			this._index = merged;
			this._onDidChangeIndex.fire();
		}
		this.indexLastWritten = disk.text;
	}

	private saveIndex(): Promise<void> {
		return this.indexSequencer.queue(async () => {
			if (!this.indexDirty) {
				return;
			}
			this.indexDirty = false;
			try {
				const disk = await this.readIndexFromDisk();
				const merged = disk ? mergeNotesIndex(this._index, disk.index, Date.now()) : this._index;
				if (JSON.stringify(merged) !== JSON.stringify(this._index)) {
					this._index = merged;
					this._onDidChangeIndex.fire();
				}
				const text = JSON.stringify(merged, undefined, '\t');
				if (text !== disk?.text) {
					await this.writeAtomic(this.indexFile, text);
				}
				this.indexLastWritten = text;
			} catch (err) {
				this.logService.error('[volt notes] could not save the notes index; retrying', err);
				this.indexDirty = true;
				this.indexScheduler.schedule(2000);
			}
		});
	}

	private async writeAtomic(file: URI, content: string): Promise<void> {
		await this.fileService.writeFile(file, VSBuffer.fromString(content), this.atomic ? { atomic: { postfix: '.vsctmp' } } : undefined);
	}

	async createNote(options: INoteCreateOptions = {}): Promise<string> {
		await this.whenReady;
		const id = generateUuid();
		const now = Date.now();
		const html = options.html ?? '';
		const { title, excerpt } = noteTitleAndExcerpt(html);
		const meta: INoteMeta = {
			id, title, excerpt, created: now, edited: now,
			...(options.font && options.font !== 'sans' ? { font: options.font } : {}),
			...(options.plan ? { plan: options.plan } : {}),
			...(options.sessionId ? { sessionId: options.sessionId } : {}),
		};
		this.known.set(id, html);
		this.setIndex({ ...this._index, notes: [...this._index.notes, meta] });
		this.pending.set(id, html);
		await this.writeNote(id);
		return id;
	}

	async readNote(id: string): Promise<string | undefined> {
		await this.whenReady;
		const pending = this.pending.get(id);
		if (pending !== undefined) {
			return pending;
		}
		const html = await this.readNoteFromDisk(id);
		if (html !== undefined) {
			this.known.set(id, html);
		}
		return html;
	}

	private async readNoteFromDisk(id: string): Promise<string | undefined> {
		try {
			const text = (await this.fileService.readFile(this.noteFile(id))).value.toString();
			return parseNoteDocument(JSON.parse(text), id)?.html;
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn(`[volt notes] could not read note ${id}`, err);
			}
			return undefined;
		}
	}

	private async checkNoteOnDisk(id: string): Promise<void> {
		const html = await this.readNoteFromDisk(id);
		if (html !== undefined && !this.pending.has(id) && html !== this.known.get(id)) {
			this.known.set(id, html);
			this._onDidChangeNoteOnDisk.fire(id);
		}
	}

	saveNote(id: string, html: string): void {
		if (!this.getNote(id) || (this.pending.get(id) ?? this.known.get(id)) === html) {
			return;
		}
		this.pending.set(id, html);
		const { title, excerpt } = noteTitleAndExcerpt(html);
		this.updateMeta(id, meta => ({ ...meta, title, excerpt, edited: Date.now() }));
		const timer = this.saveTimers.get(id);
		if (timer) {
			clearTimeout(timer);
		}
		this.saveTimers.set(id, setTimeout(() => void this.writeNote(id), SAVE_DELAY_MS));
	}

	/** Writes the note's pending HTML; writes of one note never overlap, and a failed one is tried again. */
	private writeNote(id: string): Promise<void> {
		const timer = this.saveTimers.get(id);
		if (timer) {
			clearTimeout(timer);
			this.saveTimers.delete(id);
		}
		const run = (this.writes.get(id) ?? Promise.resolve()).then(async () => {
			const html = this.pending.get(id);
			if (html === undefined) {
				return;
			}
			const document: INoteDocument = { version: 1, id, html, updated: Date.now() };
			try {
				await this.writeAtomic(this.noteFile(id), JSON.stringify(document, undefined, '\t'));
				this.known.set(id, html);
				if (this.pending.get(id) === html) {
					this.pending.delete(id);
				}
			} catch (err) {
				this.logService.error(`[volt notes] could not save note ${id}; retrying`, err);
				if (!this.saveTimers.has(id) && !this._store.isDisposed) {
					this.saveTimers.set(id, setTimeout(() => void this.writeNote(id), 2000));
				}
			}
		});
		this.writes.set(id, run);
		return run;
	}

	setPinned(id: string, pinned: boolean): void {
		this.updateMeta(id, meta => {
			if (!!meta.pinned === pinned) {
				return meta;
			}
			const { pinned: _pinned, ...rest } = meta;
			return pinned ? { ...rest, pinned: true } : rest;
		});
	}

	setFont(id: string, font: NoteFont): void {
		this.updateMeta(id, meta => {
			if ((meta.font ?? 'sans') === font) {
				return meta;
			}
			const { font: _font, ...rest } = meta;
			return font === 'sans' ? rest : { ...rest, font };
		});
	}

	setLastOpened(id: string): void {
		if (this._index.lastOpened !== id && this.getNote(id)) {
			this.setIndex({ ...this._index, lastOpened: id });
		}
	}

	async deleteNote(id: string): Promise<void> {
		if (!this.getNote(id)) {
			return;
		}
		await this.writeNote(id);
		this.pending.delete(id);
		this.updateMeta(id, meta => ({ ...meta, deleted: Date.now() }));
		try {
			await this.fileService.move(this.noteFile(id), this.trashFile(id), true);
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn(`[volt notes] could not move note ${id} to the trash`, err);
			}
		}
		await this.saveIndex();
	}

	async restoreNote(id: string): Promise<boolean> {
		const meta = this._index.notes.find(m => m.id === id);
		if (!meta?.deleted) {
			return false;
		}
		try {
			await this.fileService.move(this.trashFile(id), this.noteFile(id), false);
		} catch (err) {
			this.logService.warn(`[volt notes] could not bring note ${id} back`, err);
			return false;
		}
		this.updateMeta(id, current => {
			const { deleted: _deleted, ...rest } = current;
			return { ...rest, edited: Date.now() };
		});
		return true;
	}

	async putAsset(bytes: Uint8Array, mime: string): Promise<string> {
		const hash = (await sha256Hex(bytes)).slice(0, 32);
		const assetId = `${hash}.${MIME_EXTENSIONS[mime] ?? 'bin'}`;
		const file = joinPath(this.root, 'assets', assetId);
		if (!(await this.fileService.exists(file))) {
			await this.fileService.writeFile(file, VSBuffer.wrap(bytes), this.atomic ? { atomic: { postfix: '.vsctmp' } } : undefined);
		}
		return assetId;
	}

	async readAsset(assetId: string): Promise<VSBuffer | undefined> {
		if (!/^[A-Za-z0-9._-]+$/.test(assetId)) {
			return undefined;
		}
		try {
			return (await this.fileService.readFile(joinPath(this.root, 'assets', assetId))).value;
		} catch {
			return undefined;
		}
	}

	assetUrl(assetId: string, mime: string): Promise<string | undefined> {
		let url = this.assetUrls.get(assetId);
		if (!url) {
			url = this.readAsset(assetId).then(buffer => buffer ? URL.createObjectURL(new Blob([buffer.buffer as Uint8Array<ArrayBuffer>], { type: mime })) : undefined);
			this.assetUrls.set(assetId, url);
			void url.then(u => {
				if (!u) {
					this.assetUrls.delete(assetId);
				}
			});
		}
		return url;
	}

	async flush(): Promise<void> {
		await Promise.all([...this.pending.keys()].map(id => this.writeNote(id)));
		this.indexScheduler.cancel();
		await this.saveIndex();
	}
}

registerSingleton(IVoltNotesService, VoltNotesService, InstantiationType.Delayed);
