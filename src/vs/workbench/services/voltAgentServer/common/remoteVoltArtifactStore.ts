/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IVoltArtifact, IVoltArtifactCapture, IVoltArtifactCaptureResult, IVoltArtifactsChange, IVoltArtifactStore } from '../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IAgentServerClientService } from './agentServerClient.js';

/** The agent server's artifact store, where the agents that fill it run. */
export class RemoteVoltArtifactStore extends Disposable implements IVoltArtifactStore {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<IVoltArtifactsChange>());
	readonly onDidChange = this._onDidChange.event;

	constructor(
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@ILogService logService: ILogService,
	) {
		super();
		this._register(client.onServerEvent(event => {
			const data = event as { kind?: string; change?: IVoltArtifactsChange };
			if (data.kind === 'artifacts.changed' && data.change) {
				this._onDidChange.fire(data.change);
			}
		}));
		this._register(client.onDidResync(() => {
			this.list().then(changed => this._onDidChange.fire({ changed, removed: [], reset: true }), err => logService.warn('[volt artifacts] could not read the artifacts from the agent server', err));
		}));
	}

	async list(): Promise<readonly IVoltArtifact[]> {
		await this.client.whenReady;
		return this.client.call('artifacts.list');
	}

	capture(request: IVoltArtifactCapture): Promise<IVoltArtifactCaptureResult | undefined> {
		return this.client.call('artifacts.capture', request);
	}

	restore(artifactId: string, versionId: string): Promise<IVoltArtifact> {
		return this.client.call('artifacts.restore', artifactId, versionId);
	}

	deleteVersion(artifactId: string, versionId: string): Promise<IVoltArtifact> {
		return this.client.call('artifacts.deleteVersion', artifactId, versionId);
	}

	deleteArtifact(artifactId: string): Promise<void> {
		return this.client.call('artifacts.deleteArtifact', artifactId);
	}

	rename(artifactId: string, name: string): Promise<IVoltArtifact> {
		return this.client.call('artifacts.rename', artifactId, name);
	}

	exportVersion(artifactId: string, versionId: string, target: string): Promise<void> {
		return this.client.call('artifacts.exportVersion', artifactId, versionId, target);
	}

	// The server looks for changes itself, around the turns it runs.
	async reconcile(): Promise<void> { }
	async changedUnder(): Promise<readonly string[]> { return []; }
	async changedAmong(): Promise<readonly string[]> { return []; }
	async hold(): Promise<string | undefined> { return undefined; }
	async release(): Promise<void> { }
}
