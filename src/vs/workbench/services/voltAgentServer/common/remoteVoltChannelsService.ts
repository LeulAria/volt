/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { VoltChannelKind } from '../../../../platform/voltChannels/common/voltChannels.js';
import { CHANNELS_CHANGED_NOTICE, IVoltChannelCatalogEntry, IVoltChannelConnectOptions, IVoltChannelsService, IVoltChannelsState } from '../../../../platform/voltChannels/common/voltChannelsService.js';
import { IAgentServerClientService } from './agentServerClient.js';

/** Chat apps as a window sees them: the agent server holds the connections, so they work with no window open. */
export class RemoteVoltChannelsService extends Disposable implements IVoltChannelsService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	constructor(@IAgentServerClientService private readonly client: IAgentServerClientService) {
		super();
		this._register(client.onServerEvent(event => {
			if ((event as { readonly kind?: string } | undefined)?.kind === CHANNELS_CHANGED_NOTICE) {
				this._onDidChange.fire();
			}
		}));
		this._register(client.onDidResync(() => this._onDidChange.fire()));
	}

	private async call<T>(method: string, ...args: unknown[]): Promise<T> {
		await this.client.whenReady;
		return this.client.call<T>(`channels.${method}`, ...args);
	}

	catalog(): Promise<readonly IVoltChannelCatalogEntry[]> {
		return this.call('catalog');
	}

	getState(): Promise<IVoltChannelsState> {
		return this.call('getState');
	}

	connect(kind: VoltChannelKind, values: Readonly<Record<string, string>>, options?: IVoltChannelConnectOptions): Promise<void> {
		return this.call('connect', kind, values, options);
	}

	disconnect(kind: VoltChannelKind): Promise<void> {
		return this.call('disconnect', kind);
	}

	setDefaultProject(kind: VoltChannelKind, projectId: string | undefined): Promise<void> {
		return this.call('setDefaultProject', kind, projectId);
	}

	approve(kind: VoltChannelKind, personId: string): Promise<void> {
		return this.call('approve', kind, personId);
	}

	approveCode(code: string): Promise<void> {
		return this.call('approveCode', code);
	}

	makeOwner(kind: VoltChannelKind, personId: string): Promise<void> {
		return this.call('makeOwner', kind, personId);
	}

	makeMember(kind: VoltChannelKind, personId: string): Promise<void> {
		return this.call('makeMember', kind, personId);
	}

	setPersonProjects(kind: VoltChannelKind, personId: string, projectIds: readonly string[]): Promise<void> {
		return this.call('setPersonProjects', kind, personId, projectIds);
	}

	block(kind: VoltChannelKind, personId: string): Promise<void> {
		return this.call('block', kind, personId);
	}
}

/** For windows that run their agents themselves: a connection would end with the window, so there is none. */
export class UnavailableVoltChannelsService implements IVoltChannelsService {

	declare readonly _serviceBrand: undefined;

	readonly onDidChange = Event.None;

	private refuse(): Promise<never> {
		return Promise.reject(new Error(localize('voltChannels.needsServer', "Chat apps need Volt's agent server. Turn it on in Settings, then reload the window.")));
	}

	async catalog(): Promise<readonly IVoltChannelCatalogEntry[]> {
		return [];
	}

	async getState(): Promise<IVoltChannelsState> {
		return { available: false, connections: [], people: [] };
	}

	connect(): Promise<void> {
		return this.refuse();
	}

	disconnect(): Promise<void> {
		return this.refuse();
	}

	setDefaultProject(): Promise<void> {
		return this.refuse();
	}

	approve(): Promise<void> {
		return this.refuse();
	}

	approveCode(): Promise<void> {
		return this.refuse();
	}

	makeOwner(): Promise<void> {
		return this.refuse();
	}

	makeMember(): Promise<void> {
		return this.refuse();
	}

	setPersonProjects(): Promise<void> {
		return this.refuse();
	}

	block(): Promise<void> {
		return this.refuse();
	}
}
