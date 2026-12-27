/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { AgentServerProtocol, IAgentServerCallContext } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { fromWire, toWire } from '../../../platform/voltAgentServer/common/wire.js';
import { IVoltArtifactCapture, IVoltArtifactStore } from '../../../platform/voltArtifacts/common/voltArtifacts.js';
import { AgentArtifactTracker } from '../../../workbench/contrib/voltAgent/browser/artifacts/agentArtifactTracker.js';

/**
 * The files the server's agents produce, with their versions: found here as turns end, so a chat
 * that runs with no window open keeps its history too. Windows list and change it through these
 * methods and are told of every change (`artifacts.changed` on the `server` topic).
 */
export class ServerArtifacts extends Disposable {

	constructor(
		protocol: AgentServerProtocol,
		@IVoltArtifactStore store: IVoltArtifactStore,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(instantiationService.createInstance(AgentArtifactTracker));
		this._register(store.onDidChange(change => protocol.publish('server', toWire({ kind: 'artifacts.changed', change }))));
		this._register(protocol.registerMethods('artifacts', {
			list: () => store.list().then(toWire),
			restore: (_ctx, artifactId, versionId) => store.restore(String(artifactId), String(versionId)).then(toWire),
			deleteVersion: (_ctx, artifactId, versionId) => store.deleteVersion(String(artifactId), String(versionId)).then(toWire),
			deleteArtifact: async (_ctx, artifactId) => {
				await store.deleteArtifact(String(artifactId));
				return true;
			},
			rename: (_ctx, artifactId, name) => store.rename(String(artifactId), String(name)).then(toWire),
			// These name any path on this computer: a paired phone or browser has no say in that.
			capture: (ctx, request) => {
				this.ownerOnly(ctx);
				return store.capture(fromWire<IVoltArtifactCapture>(request)).then(toWire);
			},
			exportVersion: async (ctx, artifactId, versionId, target) => {
				this.ownerOnly(ctx);
				await store.exportVersion(String(artifactId), String(versionId), String(target));
				return true;
			},
		}));
	}

	private ownerOnly(ctx: IAgentServerCallContext): void {
		if (ctx.client.role !== 'owner') {
			throw Object.assign(new Error('Only Volt on this computer can write files by path.'), { code: 'Forbidden' });
		}
	}
}
