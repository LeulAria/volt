/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { constants, createReadStream, promises as fs } from 'fs';
import { homedir } from 'os';
import { Sequencer, SequencerByKey } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { basename, dirname, extname, join, normalize, sep } from '../../../base/common/path.js';
import { isLinux } from '../../../base/common/platform.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { ILogService } from '../../log/common/log.js';
import {
	artifactExtension, artifactKind, artifactMime, currentArtifactVersion, isArtifactFile, isSkippedFolder, IVoltArtifact, IVoltArtifactCapture, IVoltArtifactCaptureResult, IVoltArtifactMade, IVoltArtifactsChange, IVoltArtifactStore, IVoltArtifactVersion,
	VoltArtifactOrigin,
} from '../common/voltArtifacts.js';

/** Larger files are left where they are: copying them would take the disk. Copy-on-write disks (APFS, Btrfs) share the blocks. */
const MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024;

const FORMAT_VERSION = 1;

/** A held copy is only for a turn's length; larger files are not worth it where the disk cannot share blocks. */
const MAX_HELD_BYTES = 512 * 1024 * 1024;
/** A scan stops here: a project this large has its artifacts found by name instead. */
const SCAN_MAX_FOLDERS = 80_000;
const SCAN_BUDGET_MS = 10_000;
const SCAN_PARALLEL = 32;

/** An artifact as its record file keeps it. */
interface IStoredArtifact extends IVoltArtifact {
	/** The project file when its content was last known to be the current version's: unchanged, it need not be read again. */
	readonly source?: { readonly mtimeMs: number; readonly size: number };
	/** The next version's number: a deleted version's is not given out again. */
	readonly nextVersion: number;
}

/** Content on its way into the store: a private copy, already hashed. */
interface IStaged {
	readonly path: string;
	readonly hash: string;
	readonly size: number;
	/** The project file's stat from before the copy; a write during it leaves them unequal, and the next look reads it again. */
	readonly source?: { readonly mtimeMs: number; readonly size: number };
}

function hashFile(path: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = createHash('sha256');
		createReadStream(path, { highWaterMark: 1024 * 1024 })
			.on('data', chunk => hash.update(chunk))
			.on('error', reject)
			.on('end', () => resolve(hash.digest('hex')));
	});
}

async function exists(path: string): Promise<boolean> {
	return fs.access(path).then(() => true, () => false);
}

/** The same file by another spelling (`/tmp` and `/private/tmp`, letter case on macOS and Windows) has one key. */
function pathKey(path: string): string {
	return isLinux ? path : path.toLowerCase();
}

/**
 * Version history for the files agents produce, kept as Git keeps blobs and commits:
 *
 *     objects/ab/<sha256>.<ext>   the content of a version, read-only, once per content
 *     artifacts/<id>.json         one artifact and its versions
 *     staging/                    copies being hashed
 *
 * Content is copied into staging first and hashed there, so what a version records is what was
 * hashed even while the agent is still writing. Records and objects are then changed one at a time
 * ({@link commits}); a record is replaced by rename, after the object it names is in place. A crash
 * can leave a stray staging file or object behind, never a version without its bytes.
 */
export class VoltArtifactStore extends Disposable implements IVoltArtifactStore {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<IVoltArtifactsChange>());
	readonly onDidChange = this._onDidChange.event;

	private readonly artifacts = new Map<string, IStoredArtifact>();
	private readonly byPath = new Map<string, string>();
	private readonly commits = new Sequencer();
	/** One capture, restore or rename at a time per file: two chats writing it make two versions, in order. */
	private readonly files = new SequencerByKey<string>();
	private loading: Promise<void> | undefined;

	constructor(
		private readonly root: string,
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	//#region Reading

	async list(): Promise<readonly IVoltArtifact[]> {
		await this.load();
		return [...this.artifacts.values()].map(publicArtifact);
	}

	private load(): Promise<void> {
		return this.loading ??= this.doLoad().catch(err => {
			// Tried again on the next call.
			this.loading = undefined;
			throw err;
		});
	}

	private async doLoad(): Promise<void> {
		for (const folder of ['objects', 'artifacts']) {
			await fs.mkdir(join(this.root, folder), { recursive: true });
		}
		// Copies a crash left half way.
		await fs.rm(join(this.root, 'staging'), { recursive: true, force: true }).catch(() => undefined);
		await fs.mkdir(join(this.root, 'staging'), { recursive: true });
		const names = (await fs.readdir(join(this.root, 'artifacts'))).filter(name => name.endsWith('.json'));
		await Promise.all(names.map(async name => {
			try {
				const record = JSON.parse(await fs.readFile(join(this.root, 'artifacts', name), 'utf8')) as { version?: number; artifact?: IStoredArtifact };
				const artifact = record.artifact;
				if (record.version !== FORMAT_VERSION || !artifact?.id || !artifact.versions?.length) {
					throw new Error('not an artifact record');
				}
				// The profile may have moved since (a restored backup, another user name).
				const versions = artifact.versions.map(version => ({ ...version, storagePath: this.objectPath(version.contentHash, version.fileName) }));
				this.remember({ ...artifact, versions });
			} catch (err) {
				this.logService.warn(`[volt artifacts] could not read ${name}`, err);
			}
		}));
	}

	private remember(artifact: IStoredArtifact): void {
		const before = this.artifacts.get(artifact.id);
		if (before && this.byPath.get(pathKey(before.originalPath)) === artifact.id) {
			this.byPath.delete(pathKey(before.originalPath));
		}
		this.artifacts.set(artifact.id, artifact);
		this.byPath.set(pathKey(artifact.originalPath), artifact.id);
	}

	private at(path: string): IStoredArtifact | undefined {
		const id = this.byPath.get(pathKey(path));
		return id ? this.artifacts.get(id) : undefined;
	}

	private require(artifactId: string): IStoredArtifact {
		const artifact = this.artifacts.get(artifactId);
		if (!artifact) {
			throw new Error(localize('voltArtifacts.gone', "This artifact is no longer in the history."));
		}
		return artifact;
	}

	private requireVersion(artifact: IStoredArtifact, versionId: string): IVoltArtifactVersion {
		const version = artifact.versions.find(candidate => candidate.id === versionId);
		if (!version) {
			throw new Error(localize('voltArtifacts.versionGone', "This version of {0} has been deleted.", artifact.name));
		}
		return version;
	}

	//#endregion

	//#region Versions

	async capture(request: IVoltArtifactCapture): Promise<IVoltArtifactCaptureResult | undefined> {
		await this.load();
		const path = await this.realPath(request.path);
		return this.files.queue(pathKey(path), () => this.doCapture(path, request));
	}

	private async doCapture(path: string, request: IVoltArtifactCapture): Promise<IVoltArtifactCaptureResult | undefined> {
		const known = this.at(path);
		const stat = await fs.stat(path).catch(() => undefined);
		if (!stat?.isFile() || !stat.size) {
			return undefined;
		}
		if (known?.source && known.source.mtimeMs === stat.mtimeMs && known.source.size === stat.size) {
			return { artifact: publicArtifact(known) };
		}
		if (stat.size > MAX_FILE_BYTES) {
			this.logService.info(`[volt artifacts] ${path} is too large to keep versions of (${stat.size} bytes)`);
			return undefined;
		}
		const staged = await this.stage(path, { mtimeMs: stat.mtimeMs, size: stat.size });
		let before: IStaged | undefined;
		try {
			before = known ? undefined : await this.stageBefore(request.before);
			if (before && before.hash === staged.hash) {
				// Written again with the same content: nobody produced anything.
				return undefined;
			}
			const moved = known || before ? undefined : await this.movedFrom(path, staged.hash);
			return await this.commits.queue(async () => {
				const now = Date.now();
				let artifact = this.at(path) ?? (moved ? this.artifacts.get(moved.id) : undefined);
				if (artifact && currentArtifactVersion(artifact).contentHash === staged.hash) {
					const same: IStoredArtifact = { ...artifact, originalPath: path, name: basename(path), source: staged.source };
					await this.write(same);
					if (same.originalPath !== artifact.originalPath) {
						this._onDidChange.fire({ changed: [publicArtifact(same)], removed: [] });
					}
					return { artifact: publicArtifact(same) };
				}
				if (!artifact) {
					artifact = {
						id: generateUuid(),
						name: basename(path),
						kind: artifactKind(path) ?? 'other',
						mimeType: artifactMime(path),
						originalPath: path,
						...(request.rootPath ? { rootPath: await this.realPath(request.rootPath) } : {}),
						currentVersionId: '',
						createdAt: now,
						updatedAt: now,
						...(request.sessionId ? { sessionId: request.sessionId } : {}),
						versions: [],
						nextVersion: 1,
					};
					if (before) {
						artifact = await this.addVersion(artifact, before, path, { origin: 'original' }, now);
					}
				}
				const next = await this.addVersion(artifact, staged, path, request, now);
				await this.write(next);
				this._onDidChange.fire({ changed: [publicArtifact(next)], removed: [] });
				return { artifact: publicArtifact(next), version: currentArtifactVersion(next) };
			});
		} finally {
			await this.discard(staged);
			await this.discard(before);
		}
	}

	/** Runs in {@link commits}. */
	private async addVersion(artifact: IStoredArtifact, staged: IStaged, path: string, details: { readonly origin: VoltArtifactOrigin; readonly sessionId?: string; readonly messageId?: string; readonly changeDescription?: string; readonly made?: IVoltArtifactMade; readonly restoredFrom?: number }, now: number): Promise<IStoredArtifact> {
		const version: IVoltArtifactVersion = {
			id: generateUuid(),
			artifactId: artifact.id,
			versionNumber: artifact.nextVersion,
			...(artifact.currentVersionId ? { parentVersionId: artifact.currentVersionId } : {}),
			fileName: basename(path),
			storagePath: await this.keepObject(staged, path),
			mimeType: artifactMime(path),
			size: staged.size,
			contentHash: staged.hash,
			createdAt: now,
			origin: details.origin,
			...(details.sessionId ? { sessionId: details.sessionId } : {}),
			...(details.messageId ? { messageId: details.messageId } : {}),
			...(details.changeDescription ? { changeDescription: details.changeDescription } : {}),
			...(details.made ? { made: details.made } : {}),
			...(details.restoredFrom ? { restoredFrom: details.restoredFrom } : {}),
		};
		return { ...artifact, name: basename(path), originalPath: path, currentVersionId: version.id, updatedAt: now, versions: [...artifact.versions, version], nextVersion: artifact.nextVersion + 1, source: staged.source };
	}

	/** An artifact whose file is gone and whose content is what `path` holds: the file was moved or renamed. */
	private async movedFrom(path: string, hash: string): Promise<IStoredArtifact | undefined> {
		for (const artifact of this.artifacts.values()) {
			if (currentArtifactVersion(artifact).contentHash === hash && artifactExtension(artifact.originalPath) === artifactExtension(path) && !await exists(artifact.originalPath)) {
				return artifact;
			}
		}
		return undefined;
	}

	async reconcile(rootPath: string): Promise<void> {
		await this.load();
		const root = pathKey(await this.realPath(rootPath)) + sep;
		const inside = [...this.artifacts.values()].filter(artifact => pathKey(artifact.originalPath).startsWith(root));
		await Promise.all(inside.map(artifact => this.capture({ path: artifact.originalPath, origin: 'external' }).catch(err => this.logService.warn(`[volt artifacts] could not look at ${artifact.originalPath}`, err))));
	}

	async restore(artifactId: string, versionId: string): Promise<IVoltArtifact> {
		await this.load();
		const path = this.require(artifactId).originalPath;
		return this.files.queue(pathKey(path), async () => {
			this.requireVersion(this.require(artifactId), versionId);
			// What the file holds now may be the user's own edit, in no version yet.
			await this.doCapture(path, { path, origin: 'external' });
			const artifact = this.require(artifactId);
			const version = this.requireVersion(artifact, versionId);
			const staged = await this.stage(version.storagePath);
			try {
				if (staged.hash !== version.contentHash) {
					throw new Error(localize('voltArtifacts.damaged', "The stored copy of {0} v{1} is damaged and was not restored.", artifact.name, version.versionNumber));
				}
				await this.replaceFile(staged.path, path);
				const stat = await fs.stat(path);
				const source = { mtimeMs: stat.mtimeMs, size: stat.size };
				return await this.commits.queue(async () => {
					const latest = this.require(artifactId);
					// Restoring what is already current only puts the file back.
					const next = currentArtifactVersion(latest).contentHash === staged.hash
						? { ...latest, source }
						: await this.addVersion(latest, { ...staged, source }, path, { origin: 'restore', restoredFrom: version.versionNumber }, Date.now());
					await this.write(next);
					this._onDidChange.fire({ changed: [publicArtifact(next)], removed: [] });
					return publicArtifact(next);
				});
			} finally {
				await this.discard(staged);
			}
		});
	}

	async deleteVersion(artifactId: string, versionId: string): Promise<IVoltArtifact> {
		await this.load();
		return this.commits.queue(async () => {
			const artifact = this.require(artifactId);
			const version = this.requireVersion(artifact, versionId);
			if (version.id === artifact.currentVersionId) {
				throw new Error(localize('voltArtifacts.current', "The current version cannot be deleted. Restore another version first, or delete the artifact."));
			}
			const { versionNumber, sessionId, messageId } = version;
			const next: IStoredArtifact = {
				...artifact,
				versions: artifact.versions.filter(candidate => candidate !== version),
				deletedVersions: [...artifact.deletedVersions ?? [], { versionNumber, ...(sessionId ? { sessionId } : {}), ...(messageId ? { messageId } : {}) }],
			};
			await this.write(next);
			await this.dropObjects([version]);
			this._onDidChange.fire({ changed: [publicArtifact(next)], removed: [] });
			return publicArtifact(next);
		});
	}

	async deleteArtifact(artifactId: string): Promise<void> {
		await this.load();
		await this.commits.queue(async () => {
			const artifact = this.require(artifactId);
			await fs.rm(this.recordPath(artifactId), { force: true });
			this.artifacts.delete(artifactId);
			if (this.byPath.get(pathKey(artifact.originalPath)) === artifactId) {
				this.byPath.delete(pathKey(artifact.originalPath));
			}
			await this.dropObjects(artifact.versions);
			this._onDidChange.fire({ changed: [], removed: [artifactId] });
		});
	}

	async rename(artifactId: string, name: string): Promise<IVoltArtifact> {
		await this.load();
		const from = this.require(artifactId).originalPath;
		// The type stays: a PDF renamed to "Offer" is "Offer.pdf".
		const typed = name.trim();
		const fileName = extname(typed).toLowerCase() === extname(from).toLowerCase() ? typed : typed + extname(from);
		if (!typed || typed.startsWith('.') || /[\\/:\0]/.test(typed)) {
			throw new Error(localize('voltArtifacts.badName', "\"{0}\" is not a valid file name.", name));
		}
		return this.files.queue(pathKey(from), async () => {
			const to = join(dirname(from), fileName);
			if (to !== from) {
				if (pathKey(to) !== pathKey(from) && await exists(to)) {
					throw new Error(localize('voltArtifacts.nameTaken', "A file named {0} already exists here.", fileName));
				}
				// A file already gone from the project: only the history is renamed.
				if (await exists(from)) {
					await fs.rename(from, to);
				}
			}
			return this.commits.queue(async () => {
				const next: IStoredArtifact = { ...this.require(artifactId), originalPath: to, name: fileName };
				await this.write(next);
				this._onDidChange.fire({ changed: [publicArtifact(next)], removed: [] });
				return publicArtifact(next);
			});
		});
	}

	async exportVersion(artifactId: string, versionId: string, target: string): Promise<void> {
		await this.load();
		const version = this.requireVersion(this.require(artifactId), versionId);
		const staged = await this.stage(version.storagePath);
		try {
			await this.replaceFile(staged.path, normalize(target));
		} finally {
			await this.discard(staged);
		}
	}

	//#endregion

	//#region Looking for changes

	async changedUnder(rootPath: string, since: number): Promise<readonly string[]> {
		const found: string[] = [];
		// Named as the caller names the project, which may reach it through a link.
		const queue = [normalize(rootPath)];
		const deadline = Date.now() + SCAN_BUDGET_MS;
		let folders = 0;
		const scan = async (folder: string) => {
			const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
			const files: string[] = [];
			for (const entry of entries) {
				// Links are not followed: what they point at is found where it is.
				if (entry.isDirectory()) {
					if (!isSkippedFolder(entry.name)) {
						queue.push(join(folder, entry.name));
					}
				} else if (entry.isFile() && isArtifactFile(entry.name)) {
					files.push(join(folder, entry.name));
				}
			}
			if (files.length) {
				found.push(...await this.changedAmong(files, since));
			}
		};
		while (queue.length && folders < SCAN_MAX_FOLDERS && Date.now() < deadline) {
			const batch = queue.splice(0, SCAN_PARALLEL);
			folders += batch.length;
			await Promise.all(batch.map(scan));
		}
		if (queue.length) {
			this.logService.info(`[volt artifacts] stopped looking through ${rootPath} after ${folders} folders`);
		}
		return found;
	}

	async changedAmong(paths: readonly string[], since: number): Promise<readonly string[]> {
		const changed = await Promise.all(paths.map(async path => {
			const stat = await fs.stat(path).catch(() => undefined);
			// A file moved into place keeps its write time; its change time tells.
			return stat?.isFile() && stat.size && Math.max(stat.mtimeMs, stat.ctimeMs) >= since ? path : undefined;
		}));
		return changed.filter(path => path !== undefined);
	}

	async hold(path: string): Promise<string | undefined> {
		await this.load();
		const real = await this.realPath(path);
		const stat = await fs.stat(real).catch(() => undefined);
		if (!stat?.isFile() || !stat.size || stat.size > MAX_HELD_BYTES || this.at(real)) {
			return undefined;
		}
		const copy = join(this.root, 'staging', generateUuid());
		await fs.copyFile(real, copy, constants.COPYFILE_FICLONE);
		return copy;
	}

	async release(copies: readonly string[]): Promise<void> {
		const staging = join(this.root, 'staging') + sep;
		await Promise.all(copies.filter(copy => normalize(copy).startsWith(staging)).map(copy => fs.rm(copy, { force: true }).catch(() => undefined)));
	}

	//#endregion

	//#region Files

	/** The path with links in its folder followed; the file itself may be gone. */
	private async realPath(path: string): Promise<string> {
		const plain = normalize(path.startsWith('~/') ? join(homedir(), path.slice(2)) : path).replace(/(?<=[^\\/:])[\\/]+$/, '');
		try {
			return join(await fs.realpath(dirname(plain)), basename(plain));
		} catch {
			return plain;
		}
	}

	private objectPath(hash: string, fileName: string): string {
		return join(this.root, 'objects', hash.slice(0, 2), `${hash}.${artifactExtension(fileName) || 'bin'}`);
	}

	private recordPath(artifactId: string): string {
		return join(this.root, 'artifacts', `${artifactId}.json`);
	}

	private async stage(path: string, source?: IStaged['source']): Promise<IStaged> {
		const copy = join(this.root, 'staging', generateUuid());
		try {
			await fs.copyFile(path, copy, constants.COPYFILE_FICLONE);
			// A copy keeps the original's permissions: one of a read-only object could not be replaced on Windows.
			await fs.chmod(copy, 0o600);
			return { path: copy, hash: await hashFile(copy), size: (await fs.stat(copy)).size, source };
		} catch (err) {
			await fs.rm(copy, { force: true }).catch(() => undefined);
			throw err;
		}
	}

	private async stageBefore(before: IVoltArtifactCapture['before']): Promise<IStaged | undefined> {
		if (!before) {
			return undefined;
		}
		if ('path' in before) {
			return this.stage(before.path).catch(() => undefined);
		}
		const bytes = 'text' in before ? Buffer.from(before.text, 'utf8') : Buffer.from(before.base64, 'base64');
		if (!bytes.length) {
			return undefined;
		}
		const copy = join(this.root, 'staging', generateUuid());
		await fs.writeFile(copy, bytes);
		return { path: copy, hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
	}

	private async discard(staged: IStaged | undefined): Promise<void> {
		if (staged) {
			await fs.rm(staged.path, { force: true }).catch(() => undefined);
		}
	}

	/** Moves staged content into the objects, unless they have it. Runs in {@link commits}. */
	private async keepObject(staged: IStaged, path: string): Promise<string> {
		const object = this.objectPath(staged.hash, path);
		if (!await exists(object)) {
			await fs.mkdir(dirname(object), { recursive: true });
			await fs.chmod(staged.path, 0o444);
			await fs.rename(staged.path, object);
		}
		return object;
	}

	/** Removes the content of deleted versions no other version has. Runs in {@link commits}. */
	private async dropObjects(versions: readonly IVoltArtifactVersion[]): Promise<void> {
		const used = new Set<string>();
		for (const artifact of this.artifacts.values()) {
			for (const version of artifact.versions) {
				used.add(version.storagePath);
			}
		}
		for (const path of new Set(versions.map(version => version.storagePath))) {
			if (!used.has(path)) {
				await fs.chmod(path, 0o600).catch(() => undefined);
				await fs.rm(path, { force: true }).catch(err => this.logService.warn(`[volt artifacts] could not remove ${path}`, err));
			}
		}
	}

	/** Runs in {@link commits}. */
	private async write(artifact: IStoredArtifact): Promise<void> {
		const path = this.recordPath(artifact.id);
		const temp = `${path}.${generateUuid()}.tmp`;
		await fs.writeFile(temp, JSON.stringify({ version: FORMAT_VERSION, artifact }), { flush: true });
		await fs.rename(temp, path);
		this.remember(artifact);
	}

	/** Puts `from`'s content at `to` in one step: a reader sees the old file or the new one, never half of it. */
	private async replaceFile(from: string, to: string): Promise<void> {
		await fs.mkdir(dirname(to), { recursive: true });
		const mode = await fs.stat(to).then(stat => stat.mode & 0o777, () => 0o644);
		const temp = join(dirname(to), `.${basename(to)}.${generateUuid().slice(0, 8)}.tmp`);
		try {
			await fs.copyFile(from, temp, constants.COPYFILE_FICLONE);
			await fs.chmod(temp, mode);
			await fs.rename(temp, to);
		} catch (err) {
			await fs.rm(temp, { force: true }).catch(() => undefined);
			throw err;
		}
	}

	//#endregion
}

function publicArtifact(artifact: IStoredArtifact): IVoltArtifact {
	const { source: _source, nextVersion: _nextVersion, ...rest } = artifact;
	return rest;
}
