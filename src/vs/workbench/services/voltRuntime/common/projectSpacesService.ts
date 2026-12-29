/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Queue, RunOnceScheduler } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { FileOperationError, FileOperationResult, FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { createSpace, IVoltProjectSpace, IVoltProjectSpaceDraft, IVoltProjectSpacePatch, IVoltProjectSpacesService, parseSpaces, serializeSpaces, updateSpace } from './projectSpaces.js';

/** Under the user data folder. A folder of its own, so watching it hears nothing else. */
export const PROJECT_SPACES_FOLDER = 'voltProjects';
export const PROJECT_SPACES_FILE = 'spaces.json';

/** Another window or the agent server wrote between our read and our write: read again and redo. */
const MAX_WRITE_TRIES = 8;

interface ISpacesOnDisk {
	readonly spaces: readonly IVoltProjectSpace[];
	/** Unset when there is no file yet. */
	readonly version?: { readonly mtime: number; readonly etag: string };
}

/**
 * Every change is made on what the file says now, never on this process's copy, and is written only
 * over the version it was made on. So a window and the agent server changing different projects at
 * the same moment keep both changes.
 */
export class VoltProjectSpacesService extends Disposable implements IVoltProjectSpacesService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly folder: URI;
	private readonly file: URI;
	private readonly queue = this._register(new Queue<unknown>());
	private readonly reload = this._register(new RunOnceScheduler(() => void this.queue.queue(() => this.readAgain()), 50));

	private list: readonly IVoltProjectSpace[] = [];
	private shown = serializeSpaces([]);

	readonly whenReady: Promise<void>;

	constructor(
		@IEnvironmentService environmentService: IEnvironmentService,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.folder = joinPath(environmentService.userRoamingDataHome, PROJECT_SPACES_FOLDER);
		this.file = joinPath(this.folder, PROJECT_SPACES_FILE);
		this.whenReady = this.queue.queue(() => this.start()) as Promise<void>;
	}

	get spaces(): readonly IVoltProjectSpace[] {
		return this.list;
	}

	get(id: string): IVoltProjectSpace | undefined {
		return this.list.find(space => space.id === id);
	}

	spaceOfChat(sessionId: string): IVoltProjectSpace | undefined {
		let found: IVoltProjectSpace | undefined;
		for (const space of this.list) {
			if (space.chats.includes(sessionId) && (!found || space.updatedAt >= found.updatedAt)) {
				found = space;
			}
		}
		return found;
	}

	create(draft: IVoltProjectSpaceDraft): Promise<IVoltProjectSpace> {
		const id = `space-${generateUuid()}`;
		return this.change(spaces => {
			const made = createSpace(spaces, draft, id, Date.now());
			return { spaces: made.spaces, result: made.space };
		});
	}

	update(id: string, patch: IVoltProjectSpacePatch): Promise<IVoltProjectSpace> {
		return this.change(spaces => {
			const changed = updateSpace(spaces, id, patch, Date.now());
			return { spaces: changed.spaces, result: changed.space };
		});
	}

	remove(id: string): Promise<void> {
		return this.change(spaces => ({ spaces: spaces.filter(space => space.id !== id), result: undefined }));
	}

	private async start(): Promise<void> {
		try {
			await this.fileService.createFolder(this.folder);
		} catch (err) {
			this.logService.warn('[volt projects] could not make the projects folder', err);
		}
		if (this._store.isDisposed) {
			return;
		}
		this._register(this.fileService.watch(this.folder));
		this._register(this.fileService.onDidFilesChange(event => {
			if (event.affects(this.file)) {
				this.reload.schedule();
			}
		}));
		await this.readAgain();
	}

	private async readAgain(): Promise<void> {
		try {
			this.show((await this.read()).spaces);
		} catch (err) {
			// Half written by another program, or damaged: keep showing what was read last.
			this.logService.warn('[volt projects] could not read the projects file', err);
		}
	}

	private async read(): Promise<ISpacesOnDisk> {
		try {
			const content = await this.fileService.readFile(this.file);
			return { spaces: parseSpaces(content.value.toString()), version: { mtime: content.mtime, etag: content.etag } };
		} catch (err) {
			if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				return { spaces: [] };
			}
			throw err;
		}
	}

	private change<T>(edit: (spaces: readonly IVoltProjectSpace[]) => { readonly spaces: readonly IVoltProjectSpace[]; readonly result: T }): Promise<T> {
		return this.queue.queue(async () => {
			for (let attempt = 1; ; attempt++) {
				// A file that cannot be read is not overwritten: the user's projects may still be in it.
				const disk = await this.read();
				const { spaces, result } = edit(disk.spaces);
				try {
					await this.write(serializeSpaces(spaces), disk.version);
				} catch (err) {
					if (attempt < MAX_WRITE_TRIES && err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_MODIFIED_SINCE) {
						continue;
					}
					throw err;
				}
				this.show(spaces);
				return result;
			}
		}) as Promise<T>;
	}

	private async write(text: string, over: ISpacesOnDisk['version']): Promise<void> {
		const content = VSBuffer.fromString(text);
		if (!over) {
			// Fails when another process made the file meanwhile.
			await this.fileService.createFile(this.file, content, { overwrite: false });
			return;
		}
		const atomic = this.fileService.hasCapability(this.file, FileSystemProviderCapabilities.FileAtomicWrite) ? { atomic: { postfix: '.vsctmp' } } : {};
		await this.fileService.writeFile(this.file, content, { ...atomic, mtime: over.mtime, etag: over.etag });
	}

	private show(spaces: readonly IVoltProjectSpace[]): void {
		const text = serializeSpaces(spaces);
		if (text !== this.shown) {
			this.shown = text;
			this.list = spaces;
			this._onDidChange.fire();
		}
	}
}
