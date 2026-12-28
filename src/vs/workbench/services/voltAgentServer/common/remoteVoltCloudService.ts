/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { CloudAgent, CloudConnectMethod, CloudConnectVia, ICloudAgentSignIn, ICloudDesktopAccess, ICloudFetchChatsResult, ICloudInstanceType, ICloudLaunchRequest, ICloudMachine, ICloudMachineChat, ICloudMachineConnection, ICloudRecommendation, ICloudSetupStatus, IVoltCloudService } from '../../../../platform/voltCloud/common/voltCloud.js';
import { IAgentServerClientService } from './agentServerClient.js';

/** The server's cloud notices on the `server` topic (see ServerCloud). */
interface ICloudNotice {
	readonly kind?: string;
	readonly machine?: ICloudMachine;
	readonly setup?: ICloudSetupStatus;
}

/** What this needs of an agent server connection (the page's own, or a machine page's connection home). */
export type ICloudServerClient = Pick<IAgentServerClientService, 'call' | 'onServerEvent'>;

/**
 * Cloud machines as a browser page sees them: the agent server runs the service the desktop runs
 * in its main process, and this calls it (the owner's page only). A machine's tokens stay in the
 * server: its window is the server's `/machine/<id>/` proxy, so there is no connection to hand out.
 */
export class RemoteVoltCloudService extends Disposable implements IVoltCloudService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeMachine = this._register(new Emitter<ICloudMachine>());
	readonly onDidChangeMachine: Event<ICloudMachine> = this._onDidChangeMachine.event;
	private readonly _onDidChangeSetup = this._register(new Emitter<ICloudSetupStatus>());
	readonly onDidChangeSetup: Event<ICloudSetupStatus> = this._onDidChangeSetup.event;

	constructor(private readonly client: ICloudServerClient) {
		super();
		this._register(client.onServerEvent(event => {
			const notice = event as ICloudNotice;
			if (notice?.kind === 'cloud.machine' && notice.machine) {
				this._onDidChangeMachine.fire(notice.machine);
			} else if (notice?.kind === 'cloud.setup' && notice.setup) {
				this._onDidChangeSetup.fire(notice.setup);
			}
		}));
	}

	private call<T>(method: keyof IVoltCloudService, ...args: unknown[]): Promise<T> {
		return this.client.call<T>('cloud.call', method, args);
	}

	getSetup(refresh?: boolean): Promise<ICloudSetupStatus> { return this.call('getSetup', refresh); }
	setMethod(method: CloudConnectMethod, options?: { readonly profile?: string; readonly region?: string }): Promise<ICloudSetupStatus> { return this.call('setMethod', method, options); }
	setAccessKeys(accessKeyId: string, secretAccessKey: string): Promise<ICloudSetupStatus> { return this.call('setAccessKeys', accessKeyId, secretAccessKey); }
	setTailscaleOAuthClient(clientId: string, clientSecret: string): Promise<ICloudSetupStatus> { return this.call('setTailscaleOAuthClient', clientId, clientSecret); }
	setTailscaleAuthKey(authKey: string): Promise<ICloudSetupStatus> { return this.call('setTailscaleAuthKey', authKey); }
	setConnectVia(via: CloudConnectVia): Promise<ICloudSetupStatus> { return this.call('setConnectVia', via); }
	setRelay(url: string | undefined): Promise<ICloudSetupStatus> { return this.call('setRelay', url); }
	setClaudeToken(token: string | undefined): Promise<ICloudSetupStatus> { return this.call('setClaudeToken', token); }
	setLink(link: { readonly relays?: readonly string[]; readonly sidecarUrl?: string; readonly sidecarSha256?: string }): Promise<ICloudSetupStatus> { return this.call('setLink', link); }
	setDesktopView(enabled: boolean): Promise<ICloudSetupStatus> { return this.call('setDesktopView', enabled); }
	desktopAccess(id: string): Promise<ICloudDesktopAccess> { return this.call('desktopAccess', id); }
	noteRelayRunner(id: string, online: boolean): Promise<void> { return this.call('noteRelayRunner', id, online); }
	cloudFormation(): Promise<{ readonly template: string; readonly templatePath: string; readonly consoleUrl: string; readonly stackName: string }> { return this.call('cloudFormation'); }
	deployCloudFormation(): Promise<ICloudSetupStatus> { return this.call('deployCloudFormation'); }
	listInstanceTypes(region?: string): Promise<readonly ICloudInstanceType[]> { return this.call('listInstanceTypes', region); }
	recommend(prompt: string, region?: string): Promise<ICloudRecommendation> { return this.call('recommend', prompt, region); }
	listMachines(): Promise<readonly ICloudMachine[]> { return this.call('listMachines'); }
	launch(request: ICloudLaunchRequest): Promise<ICloudMachine> { return this.call('launch', request); }
	stop(id: string): Promise<ICloudMachine> { return this.call('stop', id); }
	resume(id: string): Promise<ICloudMachine> { return this.call('resume', id); }
	terminate(id: string): Promise<ICloudMachine> { return this.call('terminate', id); }
	extend(id: string, hours: number): Promise<ICloudMachine> { return this.call('extend', id, hours); }
	agentSignInStatus(id: string, agent: CloudAgent): Promise<ICloudAgentSignIn> { return this.call('agentSignInStatus', id, agent); }
	beginAgentSignIn(id: string, agent: CloudAgent): Promise<{ readonly url: string; readonly needsCode: boolean }> { return this.call('beginAgentSignIn', id, agent); }
	completeAgentSignIn(id: string, agent: CloudAgent, code: string): Promise<ICloudAgentSignIn> { return this.call('completeAgentSignIn', id, agent, code); }
	cancelAgentSignIn(id: string, agent: CloudAgent): Promise<void> { return this.call('cancelAgentSignIn', id, agent); }
	fetchWorkspace(id: string, remotePath: string, localPath: string): Promise<{ readonly localPath: string; readonly head: string; readonly files: number }> { return this.call('fetchWorkspace', id, remotePath, localPath); }
	workspaceStatus(id: string, remotePath: string): Promise<{ readonly uncommitted: number; readonly unpushed: number; readonly hasRemote: boolean } | undefined> { return this.call('workspaceStatus', id, remotePath); }
	noteChats(id: string, chats: readonly ICloudMachineChat[]): Promise<void> { return this.call('noteChats', id, chats); }
	fetchChats(id: string, chatIds?: readonly string[]): Promise<ICloudFetchChatsResult> { return this.call('fetchChats', id, chatIds); }

	/** A machine's tokens stay in the agent server: a browser opens the machine through its proxy. */
	async connection(_id: string): Promise<ICloudMachineConnection | undefined> {
		return undefined;
	}

	async tunnelTicket(_id: string): Promise<string> {
		throw new Error('A browser opens a machine through the agent server, not through a tunnel ticket.');
	}

	/** In a browser a machine's port is a path of the agent server (`/machine/<id>/port/<port>/`), not a local port. */
	async forwardPort(_id: string, _remotePort: number): Promise<{ readonly localPort: number }> {
		throw new Error('A browser reaches a machine\'s ports through the agent server.');
	}
}
