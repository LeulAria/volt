/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { VOLT_MACHINE_AUTHORITY_PREFIX } from '../../../../platform/voltCloud/common/voltCloud.js';
import { allSpaces, IVoltProjectSpace, IVoltProjectSpacePatch } from '../../voltRuntime/common/projectSpaces.js';
import { AbstractProjectSpacesService } from '../../voltRuntime/common/projectSpacesService.js';
import { IVoltSessionContextService } from '../../voltRuntime/common/sessionContext.js';
import { IAgentServerClientService } from './agentServerClient.js';

/**
 * The agent server's project spaces, replicated beside its projects (the `spaces` entry of the
 * `projects` collection). The server gives out every handle, so all clients show the same ones.
 */
export class RemoteVoltProjectSpacesService extends AbstractProjectSpacesService {

	/** The answer to an edit made here, until the server's list has it. */
	private readonly edited = new Map<string, IVoltProjectSpace>();

	constructor(
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@IVoltSessionContextService sessionContext: IVoltSessionContextService,
	) {
		super(sessionContext);
		this._register(client.onDidChangeCollection(e => {
			if (e.col === 'projects') {
				this.edited.clear();
				this.changed();
			}
		}));
	}

	protected readSpaces(): readonly IVoltProjectSpace[] {
		// A project registered here a moment ago, or an older server, has none yet: derived like the server will.
		const server = this.client.mirror.get<readonly IVoltProjectSpace[]>('projects', 'spaces') ?? [];
		return allSpaces(server.map(space => this.edited.get(space.id) ?? space), this.sessionContext.projects);
	}

	async update(id: string, patch: IVoltProjectSpacePatch): Promise<IVoltProjectSpace> {
		// A machine window names the machine's files `vscode-remote:`; its server names them `file:`, as with project folders.
		const assets = patch.assets?.map(asset => asset.scheme === Schemas.vscodeRemote && asset.authority.startsWith(`${VOLT_MACHINE_AUTHORITY_PREFIX}+`) ? asset.with({ scheme: Schemas.file, authority: '' }) : asset);
		const space = await this.client.call<IVoltProjectSpace>('projectSpaces.update', id, { ...patch, ...(assets ? { assets } : {}) });
		if (!this._store.isDisposed) {
			this.edited.set(id, space);
			this.changed();
		}
		return space;
	}
}
