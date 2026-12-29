/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { compareFileNames } from '../../../../../base/common/comparers.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { toLocalResource } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { artifactSessions, currentArtifactVersion, IVoltArtifact, IVoltArtifactsChange, IVoltArtifactStore, IVoltArtifactVersion } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ArtifactGrouping, ArtifactSorting } from './agentArtifactModel.js';

export const IAgentArtifactService = createDecorator<IAgentArtifactService>('voltAgentArtifactService');

const GROUPING_KEY = 'volt.artifacts.grouping';
const SORTING_KEY = 'volt.artifacts.sorting';

/** An artifact a turn made or changed, and the version it left. */
export interface IAgentTurnArtifact {
	readonly artifact: IVoltArtifact;
	readonly version: IVoltArtifactVersion;
	/** The number of the version it left, deleted since: `version` is the current one then. */
	readonly deleted?: number;
}

/** The artifacts as this window shows them: a copy of the store's records, always readable at once. */
export interface IAgentArtifactService {
	readonly _serviceBrand: undefined;
	/** Artifacts or how they are listed changed. */
	readonly onDidChange: Event<void>;
	readonly grouping: ArtifactGrouping;
	readonly sorting: ArtifactSorting;
	setGrouping(grouping: ArtifactGrouping): void;
	setSorting(sorting: ArtifactSorting): void;

	/** Resolves once the store's records are here. */
	whenReady(): Promise<void>;
	get(artifactId: string): IVoltArtifact | undefined;
	/** Every artifact. Reads the store again when the first read failed; rejects when that fails too. */
	listAll(): Promise<readonly IVoltArtifact[]>;
	/** The artifacts any of these chats made or changed. */
	ofSessions(sessionIds: readonly string[]): readonly IVoltArtifact[];
	/** What one turn (a user message's id) of a chat left, each artifact at its last version of that turn. */
	ofTurn(sessionId: string, messageId: string): readonly IAgentTurnArtifact[];
	/** A version's stored content, as this window reads it. */
	versionResource(version: IVoltArtifactVersion): URI;
	/** The file in the project. */
	fileResource(artifact: IVoltArtifact): URI;

	/** The artifact a file is. */
	atPath(path: string): IVoltArtifact | undefined;
	/** Starts the history of `file`: in the chat of `from`, the file it was made from, when there is one. */
	add(file: URI, from: Pick<IVoltArtifact, 'rootPath' | 'sessionId'>, description: string): Promise<IVoltArtifact | undefined>;
	/** What the file holds now as a new version, made by the user in Volt; nothing when it is what the current one holds. */
	saveVersion(artifact: IVoltArtifact, description: string): Promise<void>;
	restore(artifactId: string, versionId: string): Promise<IVoltArtifact>;
	deleteVersion(artifactId: string, versionId: string): Promise<IVoltArtifact>;
	deleteArtifact(artifactId: string): Promise<void>;
	rename(artifactId: string, name: string): Promise<IVoltArtifact>;
	/** Writes a version's content to a file of its own. */
	exportVersion(version: IVoltArtifactVersion, target: URI): Promise<void>;
}

export class AgentArtifactService extends Disposable implements IAgentArtifactService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly artifacts = new Map<string, IVoltArtifact>();
	/** By chat, made again after a change: the sidebar asks for every chat it lists. */
	private bySession: Map<string, IVoltArtifact[]> | undefined;
	private readonly ready: Promise<void>;
	/** The store was read: `artifacts` is all there is. */
	private loaded = false;

	constructor(
		@IVoltArtifactStore private readonly store: IVoltArtifactStore,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IPathService private readonly pathService: IPathService,
		@IFileService private readonly fileService: IFileService,
		@ILogService logService: ILogService,
	) {
		super();
		this._register(store.onDidChange(change => this.apply(change)));
		this.ready = this.load().catch(err => logService.warn('[volt artifacts] could not read the artifacts', err));
	}

	private async load(): Promise<void> {
		const all = await this.store.list();
		this.loaded = true;
		this.apply({ changed: all, removed: [] });
	}

	async listAll(): Promise<readonly IVoltArtifact[]> {
		await this.ready;
		if (!this.loaded) {
			await this.load();
		}
		return [...this.artifacts.values()];
	}

	private apply(change: IVoltArtifactsChange): void {
		if (change.reset) {
			this.artifacts.clear();
		}
		for (const artifact of change.changed) {
			const known = this.artifacts.get(artifact.id);
			// The first list may land after a change that is newer.
			if (!known || known.updatedAt <= artifact.updatedAt) {
				this.artifacts.set(artifact.id, artifact);
			}
		}
		for (const id of change.removed) {
			this.artifacts.delete(id);
		}
		this.bySession = undefined;
		if (change.reset || change.changed.length || change.removed.length) {
			this._onDidChange.fire();
		}
	}

	whenReady(): Promise<void> {
		return this.ready;
	}

	get grouping(): ArtifactGrouping {
		return this.storageService.get(GROUPING_KEY, StorageScope.APPLICATION, 'folder') as ArtifactGrouping;
	}

	setGrouping(grouping: ArtifactGrouping): void {
		this.storageService.store(GROUPING_KEY, grouping, StorageScope.APPLICATION, StorageTarget.USER);
		this._onDidChange.fire();
	}

	get sorting(): ArtifactSorting {
		return this.storageService.get(SORTING_KEY, StorageScope.APPLICATION, 'modified') as ArtifactSorting;
	}

	setSorting(sorting: ArtifactSorting): void {
		this.storageService.store(SORTING_KEY, sorting, StorageScope.APPLICATION, StorageTarget.USER);
		this._onDidChange.fire();
	}

	get(artifactId: string): IVoltArtifact | undefined {
		return this.artifacts.get(artifactId);
	}

	private sessionIndex(): Map<string, IVoltArtifact[]> {
		if (!this.bySession) {
			this.bySession = new Map();
			for (const artifact of this.artifacts.values()) {
				for (const session of artifactSessions(artifact)) {
					const list = this.bySession.get(session);
					if (list) {
						list.push(artifact);
					} else {
						this.bySession.set(session, [artifact]);
					}
				}
			}
		}
		return this.bySession;
	}

	ofSessions(sessionIds: readonly string[]): readonly IVoltArtifact[] {
		const index = this.sessionIndex();
		if (sessionIds.length === 1) {
			return index.get(sessionIds[0]) ?? [];
		}
		return [...new Set(sessionIds.flatMap(id => index.get(id) ?? []))];
	}

	ofTurn(sessionId: string, messageId: string): readonly IAgentTurnArtifact[] {
		const found: IAgentTurnArtifact[] = [];
		for (const artifact of this.sessionIndex().get(sessionId) ?? []) {
			const version = artifact.versions.findLast(candidate => candidate.sessionId === sessionId && candidate.messageId === messageId && candidate.origin === 'agent');
			const deleted = version ? undefined : artifact.deletedVersions?.findLast(candidate => candidate.sessionId === sessionId && candidate.messageId === messageId);
			if (version) {
				found.push({ artifact, version });
			} else if (deleted) {
				found.push({ artifact, version: currentArtifactVersion(artifact), deleted: deleted.versionNumber });
			}
		}
		return found.sort((a, b) => compareFileNames(a.artifact.name, b.artifact.name));
	}

	versionResource(version: IVoltArtifactVersion): URI {
		return this.toResource(version.storagePath);
	}

	fileResource(artifact: IVoltArtifact): URI {
		return this.toResource(artifact.originalPath);
	}

	/** The store's paths are on the computer the agents run on; a browser window reads them through its server. */
	private toResource(path: string): URI {
		return toLocalResource(URI.file(path), this.environmentService.remoteAuthority, this.pathService.defaultUriScheme);
	}

	atPath(path: string): IVoltArtifact | undefined {
		for (const artifact of this.artifacts.values()) {
			if (artifact.originalPath === path) {
				return artifact;
			}
		}
		return undefined;
	}

	async add(file: URI, from: Pick<IVoltArtifact, 'rootPath' | 'sessionId'>, description: string): Promise<IVoltArtifact | undefined> {
		const made = await this.store.capture({ path: file.fsPath, ...(from.rootPath ? { rootPath: from.rootPath } : {}), origin: 'external', ...(from.sessionId ? { sessionId: from.sessionId } : {}), changeDescription: description });
		if (made) {
			this.apply({ changed: [made.artifact], removed: [] });
		}
		return made?.artifact;
	}

	async saveVersion(artifact: IVoltArtifact, description: string): Promise<void> {
		await this.store.capture({ path: artifact.originalPath, origin: 'external', changeDescription: description });
	}

	restore(artifactId: string, versionId: string): Promise<IVoltArtifact> {
		return this.store.restore(artifactId, versionId);
	}

	deleteVersion(artifactId: string, versionId: string): Promise<IVoltArtifact> {
		return this.store.deleteVersion(artifactId, versionId);
	}

	deleteArtifact(artifactId: string): Promise<void> {
		return this.store.deleteArtifact(artifactId);
	}

	rename(artifactId: string, name: string): Promise<IVoltArtifact> {
		return this.store.rename(artifactId, name);
	}

	async exportVersion(version: IVoltArtifactVersion, target: URI): Promise<void> {
		if (target.scheme === Schemas.file && !isWeb) {
			// Copied on disk by the store: a video is not read into this window, and the copy can be edited.
			await this.store.exportVersion(version.artifactId, version.id, target.fsPath);
			return;
		}
		await this.fileService.writeFile(target, (await this.fileService.readFile(this.versionResource(version))).value);
	}
}

registerSingleton(IAgentArtifactService, AgentArtifactService, InstantiationType.Delayed);
