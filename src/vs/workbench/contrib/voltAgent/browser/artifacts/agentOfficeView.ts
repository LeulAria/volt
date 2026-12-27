/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, dirname, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { artifactExtension, IVoltArtifact, IVoltArtifactVersion } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { OfficeAnchor, OfficeKind, OfficePin, OfficeSelection, ViewMessage } from '../../common/officeProtocol.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { OfficeWebview } from './officeWebview.js';

const KINDS: Readonly<Record<string, OfficeKind>> = {
	xlsx: 'sheet', xls: 'sheet', ods: 'sheet', csv: 'sheet',
	pptx: 'slides', ppt: 'slides',
	docx: 'doc', doc: 'doc',
	pdf: 'pdf',
};

/** Old and foreign formats open, but are saved as the format Office writes now. */
const CONVERTED: Readonly<Record<string, string>> = { xls: 'xlsx', ppt: 'pptx', doc: 'docx' };

/** A finished edit becomes a version once the user has left it alone this long. */
const VERSION_AFTER_MS = 3 * 60_000;
/** An open sheet on this many bytes would hold the window for seconds. */
const MAX_BYTES = 80 * 1024 * 1024;

export function officeKind(name: string): OfficeKind | undefined {
	return KINDS[artifactExtension(name)];
}

export function convertsTo(name: string): string | undefined {
	return CONVERTED[artifactExtension(name)];
}

export function officeFits(version: IVoltArtifactVersion): boolean {
	return !!officeKind(version.fileName) && (officeKind(version.fileName) === 'pdf' || version.size <= MAX_BYTES);
}

async function sha256(bytes: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
	return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The files open in an editor now, so an agent's tool first has what the user typed in them. */
const openViews = new Map<string, AgentOfficeView>();

export async function flushOpenOffice(file: URI): Promise<void> {
	await openViews.get(file.toString())?.settle();
}

/** Every tool in the editors' toolbars, not only the everyday ones: the agent does the rest. */
const ADVANCED_TOOLS_KEY = 'volt.office.advancedTools';

export type OfficeSaveState = 'saved' | 'saving' | 'failed';

/**
 * A workbook, deck, document or PDF open in its editor. The current version is the project's own file:
 * edits are written to it as they are made, and become a version when the user is done with them (they
 * leave the tab, press Cmd+S, or stop for a while), so a version is a piece of work and not a keystroke.
 * An older version is read-only.
 */
export class AgentOfficeView extends Disposable {

	private readonly _onDidSelect = this._register(new Emitter<OfficeSelection | undefined>());
	readonly onDidSelect: Event<OfficeSelection | undefined> = this._onDidSelect.event;
	/** "Ask the agent about this" in the editor's own menu. */
	private readonly _onDidAsk = this._register(new Emitter<OfficeSelection>());
	readonly onDidAsk = this._onDidAsk.event;
	private readonly _onDidPickPin = this._register(new Emitter<number>());
	readonly onDidPickPin = this._onDidPickPin.event;
	private readonly _onDidChangeState = this._register(new Emitter<void>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private readonly _onDidOpen = this._register(new Emitter<void>());
	readonly onDidOpen = this._onDidOpen.event;
	private readonly _onDidFail = this._register(new Emitter<string>());
	readonly onDidFail = this._onDidFail.event;

	readonly kind: OfficeKind;
	readonly editable: boolean;
	/** Whether edits have been made here at all: only then does the bar talk about saving. */
	edited = false;
	opened = false;
	state: OfficeSaveState = 'saved';
	canUndo = false;
	canRedo = false;

	private readonly page: OfficeWebview;
	private readonly file: URI;
	/** What the file holds, as this view last read or wrote it. */
	private hash: string | undefined;
	/** The file's stamp then: a write on top of someone else's is noticed. */
	private stat: { readonly mtime: number; readonly etag: string } | undefined;
	private unversioned = false;
	private dirty = false;
	private flushes = 0;
	private readonly flushed = new Map<number, (summary: string | undefined) => void>();
	private converting: ((bytes: Uint8Array) => void) | undefined;
	private writing: Promise<unknown> = Promise.resolve();
	private readonly idle = this._register(new RunOnceScheduler(() => void this.commit(), VERSION_AFTER_MS));
	private readonly reload = this._register(new RunOnceScheduler(() => void this.readAgain(), 60));

	constructor(
		private readonly host: HTMLElement,
		root: URI,
		private readonly artifact: IVoltArtifact,
		private version: IVoltArtifactVersion,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ILogService private readonly logService: ILogService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.kind = officeKind(version.fileName)!;
		const current = version.id === artifact.currentVersionId;
		this.editable = current && this.kind !== 'pdf' && !convertsTo(version.fileName);
		this.file = artifacts.fileResource(artifact);
		this.page = this._register(instantiationService.createInstance(OfficeWebview, host, root));
		this._register(this.page.onDidReceive(message => this.receive(message)));
		if (current) {
			this._register(fileService.watch(this.file));
			this._register(fileService.onDidFilesChange(e => {
				if (e.contains(this.file)) {
					this.reload.schedule();
				}
			}));
		}
		if (this.editable) {
			const key = this.file.toString();
			openViews.set(key, this);
			this._register(toDisposable(() => openViews.get(key) === this && openViews.delete(key)));
		}
		void this.open(current);
	}

	private async open(current: boolean): Promise<void> {
		try {
			const bytes = await this.read(current);
			if (this._store.isDisposed) {
				return;
			}
			this.page.post({ type: 'open', kind: this.kind, name: this.version.fileName, bytes, readOnly: !this.editable, dark: this.page.dark, advanced: this.storageService.getBoolean(ADVANCED_TOOLS_KEY, StorageScope.PROFILE, false) });
		} catch (err) {
			this._onDidFail.fire(err instanceof Error ? err.message : String(err));
		}
	}

	/** The project's file when this is the current version and the file is there, else the stored copy. */
	private async read(current: boolean): Promise<Uint8Array> {
		if (current) {
			try {
				const content = await this.fileService.readFile(this.file);
				this.stat = content;
				this.hash = await sha256(content.value.buffer);
				return content.value.buffer;
			} catch {
				// Deleted from the project: its last version is still here, and an edit brings the file back.
			}
		}
		const stored = (await this.fileService.readFile(this.artifacts.versionResource(this.version))).value.buffer;
		this.hash = this.version.contentHash;
		return stored;
	}

	/** Someone else wrote the file (an agent mid-turn, another program): show it. */
	private async readAgain(): Promise<void> {
		if (this.dirty || this._store.isDisposed) {
			return;
		}
		const before = this.hash;
		const content = await this.fileService.readFile(this.file).catch(() => undefined);
		if (!content || this.dirty || this._store.isDisposed) {
			return;
		}
		const hash = await sha256(content.value.buffer);
		if (hash === before || hash === this.hash || this.dirty) {
			return;
		}
		this.hash = hash;
		this.stat = content;
		this.page.post({ type: 'open', kind: this.kind, name: this.version.fileName, bytes: content.value.buffer, readOnly: !this.editable, dark: this.page.dark, again: true });
	}

	/** What was typed is in the file. */
	async settle(): Promise<void> {
		if (this.dirty) {
			await this.flush();
		}
	}

	/** Whether this view already shows `version` of `artifact`: what it saved itself is not opened again. */
	adopt(artifact: IVoltArtifact, version: IVoltArtifactVersion): boolean {
		if (artifact.id !== this.artifact.id || this._store.isDisposed) {
			return false;
		}
		const current = version.id === artifact.currentVersionId;
		if (this.editable ? !current : version.id !== this.version.id) {
			return false;
		}
		if (version.id !== this.version.id) {
			this.version = version;
			if (version.contentHash !== this.hash) {
				this.reload.schedule();
			}
		}
		return true;
	}

	private receive(message: ViewMessage): void {
		switch (message.type) {
			case 'opened':
				this.logService.trace(`[volt artifacts] opened ${this.version.fileName} in ${message.ms}ms`);
				this.opened = true;
				this._onDidOpen.fire();
				break;
			case 'failed':
				this._onDidFail.fire(message.message);
				break;
			case 'dirty':
				this.dirty = message.dirty;
				if (message.dirty) {
					this.edited = true;
					this.setState('saving');
				}
				break;
			case 'history':
				this.canUndo = message.undo;
				this.canRedo = message.redo;
				this._onDidChangeState.fire();
				break;
			case 'save':
				this.writing = this.write(message.bytes).then(ok => {
					this.page.post({ type: 'stored', seq: message.seq, ok });
					if (ok && message.asked) {
						void this.commit();
					}
				});
				break;
			case 'flushed':
				this.flushed.get(message.id)?.(message.summary);
				this.flushed.delete(message.id);
				break;
			case 'converted':
				this.converting?.(message.bytes);
				break;
			case 'selection':
				this._onDidSelect.fire(message.selection ?? undefined);
				break;
			case 'ask':
				this._onDidAsk.fire(message.selection);
				break;
			case 'advanced':
				this.storageService.store(ADVANCED_TOOLS_KEY, message.on, StorageScope.PROFILE, StorageTarget.USER);
				break;
			case 'reveal-pin':
				this._onDidPickPin.fire(message.number);
				break;
			case 'link':
				void this.openerService.open(message.href, { openExternal: true, fromUserGesture: true });
				break;
			case 'download':
				void this.download(message.name, message.bytes);
				break;
		}
	}

	private setState(state: OfficeSaveState): void {
		if (this.state !== state) {
			this.state = state;
			this._onDidChangeState.fire();
		}
	}

	private async write(bytes: Uint8Array): Promise<boolean> {
		if (!this.editable) {
			return false;
		}
		const hash = await sha256(bytes);
		if (hash === this.hash) {
			this.setState('saved');
			return true;
		}
		try {
			const data = VSBuffer.wrap(bytes);
			try {
				this.stat = await this.fileService.writeFile(this.file, data, this.stat ? { mtime: this.stat.mtime, etag: this.stat.etag } : undefined);
			} catch (err) {
				if (toFileOperationResult(err as Error) !== FileOperationResult.FILE_MODIFIED_SINCE) {
					throw err;
				}
				// Changed underneath by someone else: theirs is kept as a version before the user's goes on top.
				await this.artifacts.saveVersion(this.artifact, localize('voltArtifacts.meanwhile', "Changed while you were editing"));
				this.stat = await this.fileService.writeFile(this.file, data);
			}
			this.hash = hash;
			this.unversioned = true;
			this.idle.schedule();
			this.setState('saved');
			return true;
		} catch (err) {
			this.logService.error(`[volt artifacts] could not save ${this.file.toString()}`, err);
			this.setState('failed');
			this.notificationService.error(localize('voltArtifacts.saveFailed', "Could not save {0}: {1}", basename(this.file), err instanceof Error ? err.message : String(err)));
			return false;
		}
	}

	/** Everything typed so far is in the file. Answers what changed since the last version. */
	private async flush(): Promise<string | undefined> {
		const id = ++this.flushes;
		const summary = await Promise.race([
			new Promise<string | undefined>(resolve => {
				this.flushed.set(id, resolve);
				this.page.post({ type: 'flush', id });
			}),
			timeout(8000).then(() => undefined),
		]);
		await this.writing;
		return summary;
	}

	/** The edits made here since the last version become one. */
	async commit(): Promise<void> {
		if (!this.edited || (!this.dirty && !this.unversioned)) {
			return;
		}
		const summary = await this.flush();
		if (!this.unversioned) {
			return;
		}
		this.unversioned = false;
		this.idle.cancel();
		try {
			await this.artifacts.saveVersion(this.artifact, summary ?? localize('voltArtifacts.editedHere', "Edited in Volt"));
		} catch (err) {
			this.unversioned = true;
			this.logService.warn('[volt artifacts] could not keep a version of the edits', err);
		}
	}

	/** Lets go of the page once the last edits are safe; hidden until then. */
	release(): void {
		this.host.classList.add('volt-office-leaving');
		void this.commit().catch(() => undefined).finally(() => {
			this.dispose();
			this.host.remove();
		});
	}

	/** Writes an old `.xls` or `.ppt` as the format it can be edited in, beside it. */
	async convert(): Promise<URI | undefined> {
		const extension = convertsTo(this.version.fileName);
		if (!extension) {
			return undefined;
		}
		const bytes = await new Promise<Uint8Array>(resolve => {
			this.converting = resolve;
			this.page.post({ type: 'convert' });
		});
		const name = basename(this.file).replace(/\.[^.]+$/, '');
		let target = joinPath(dirname(this.file), `${name}.${extension}`);
		for (let n = 2; await this.fileService.exists(target); n++) {
			target = joinPath(dirname(this.file), `${name} ${n}.${extension}`);
		}
		await this.fileService.writeFile(target, VSBuffer.wrap(bytes));
		return target;
	}

	private async download(name: string, bytes: Uint8Array): Promise<void> {
		const target = await this.fileDialogService.showSaveDialog({
			title: localize('voltArtifacts.saveTitle', "Download {0}", name),
			defaultUri: joinPath(await this.fileDialogService.defaultFilePath(), name),
		});
		if (target) {
			await this.fileService.writeFile(target, VSBuffer.wrap(bytes));
		}
	}

	export(format: 'pdf' | 'csv'): void {
		this.page.post({ type: 'export', format });
	}

	undo(redo: boolean): void {
		this.page.post({ type: 'undo', redo });
	}

	pick(on: boolean): void {
		this.page.post({ type: 'pick', on });
	}

	reveal(anchor: OfficeAnchor): void {
		this.page.post({ type: 'reveal', anchor });
	}

	pins(pins: readonly OfficePin[]): void {
		this.page.post({ type: 'pins', pins });
	}

	focus(): void {
		this.page.focus();
	}
}

/** Two versions against each other in the editors' page: cells for a workbook, slides for a deck. */
export class AgentOfficeCompare extends Disposable implements IDisposable {

	private readonly _onDidOpen = this._register(new Emitter<void>());
	readonly onDidOpen = this._onDidOpen.event;
	private readonly _onDidFail = this._register(new Emitter<string>());
	readonly onDidFail = this._onDidFail.event;

	constructor(
		host: HTMLElement,
		root: URI,
		before: { readonly version: IVoltArtifactVersion; readonly label: string },
		after: { readonly version: IVoltArtifactVersion; readonly label: string },
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentArtifactService artifacts: IAgentArtifactService,
		@IFileService fileService: IFileService,
	) {
		super();
		const pane = append(host, $('.volt-artifact-fill'));
		const page = this._register(instantiationService.createInstance(OfficeWebview, pane, root));
		this._register(page.onDidReceive(message => {
			if (message.type === 'opened') {
				this._onDidOpen.fire();
			} else if (message.type === 'failed') {
				this._onDidFail.fire(message.message);
			}
		}));
		const read = async (version: IVoltArtifactVersion) => (await fileService.readFile(artifacts.versionResource(version))).value.buffer;
		void Promise.all([read(before.version), read(after.version)]).then(([was, is]) => page.post({
			type: 'compare', kind: officeKind(after.version.fileName)!, before: was, after: is,
			beforeName: before.version.fileName, afterName: after.version.fileName, beforeLabel: before.label, afterLabel: after.label, dark: page.dark,
		}), err => this._onDidFail.fire(String(err)));
	}
}

/** Whether two versions are compared by their cells or slides. */
export function comparesInOffice(name: string): boolean {
	return ['xlsx', 'xls', 'ods', 'pptx'].includes(artifactExtension(name));
}
