/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../path/common/pathService.js';
import { allSpaces, IResolvedProjectHandle, IVoltProjectSpace, IVoltProjectSpacePatch, IVoltProjectSpacesService, parseSpaces, resolveProjectHandle, serializeSpaces, spaceReadRoots, updateSpace } from './projectSpaces.js';
import { IVoltSessionContextService } from './sessionContext.js';

/** Beside the project registry (`volt.agent.projects`). Holds only the spaces the user edited. */
export const PROJECT_SPACES_KEY = 'volt.agent.projectSpaces';

/** What the in-process service and the agent server's client answer alike, from the list each one has. */
export abstract class AbstractProjectSpacesService extends Disposable implements IVoltProjectSpacesService {

	declare readonly _serviceBrand: undefined;

	protected readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private list: readonly IVoltProjectSpace[] | undefined;

	constructor(protected readonly sessionContext: IVoltSessionContextService) {
		super();
		this._register(sessionContext.onDidChangeProjects(() => this.changed()));
	}

	protected abstract readSpaces(): readonly IVoltProjectSpace[];
	abstract update(id: string, patch: IVoltProjectSpacePatch): Promise<IVoltProjectSpace>;

	protected changed(): void {
		this.list = undefined;
		this._onDidChange.fire();
	}

	get spaces(): readonly IVoltProjectSpace[] {
		return this.list ??= this.readSpaces();
	}

	spaceOfProject(projectId: string): IVoltProjectSpace | undefined {
		return this.spaces.find(space => space.projectIds[0] === projectId);
	}

	spaceOfChat(sessionId: string): IVoltProjectSpace | undefined {
		const projectId = this.sessionContext.bindingFor(sessionId)?.projectId;
		return projectId ? this.spaceOfProject(projectId) : undefined;
	}

	readRootsOfChat(sessionId: string): readonly URI[] {
		const space = this.spaceOfChat(sessionId);
		return space ? spaceReadRoots(space, id => this.sessionContext.getProject(id)) : [];
	}

	resolveHandle(text: string): IResolvedProjectHandle {
		return resolveProjectHandle(this.spaces, text);
	}
}

export class VoltProjectSpacesService extends AbstractProjectSpacesService {

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IVoltSessionContextService sessionContext: IVoltSessionContextService,
		@IPathService private readonly pathService: IPathService,
	) {
		super(sessionContext);
		// Another window's edit.
		const listeners = this._register(new DisposableStore());
		this._register(storageService.onDidChangeValue(StorageScope.APPLICATION, PROJECT_SPACES_KEY, listeners)(e => {
			if (e.external) {
				this.changed();
			}
		}));
	}

	private stored(): IVoltProjectSpace[] {
		return parseSpaces(this.storageService.get(PROJECT_SPACES_KEY, StorageScope.APPLICATION));
	}

	protected readSpaces(): readonly IVoltProjectSpace[] {
		return allSpaces(this.stored(), this.sessionContext.projects);
	}

	/** Made on what storage holds now, so another window's edit of another space is kept. */
	async update(id: string, patch: IVoltProjectSpacePatch): Promise<IVoltProjectSpace> {
		const stored = this.stored();
		const next = updateSpace(stored, allSpaces(stored, this.sessionContext.projects), id, patch, {
			home: this.pathService.userHome({ preferLocal: true }).path,
			project: projectId => this.sessionContext.getProject(projectId),
		});
		this.storageService.store(PROJECT_SPACES_KEY, serializeSpaces(next.stored), StorageScope.APPLICATION, StorageTarget.USER);
		this.changed();
		return next.space;
	}
}

registerSingleton(IVoltProjectSpacesService, VoltProjectSpacesService, InstantiationType.Delayed);
