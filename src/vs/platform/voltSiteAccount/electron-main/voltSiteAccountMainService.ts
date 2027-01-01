/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { promises } from 'fs';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IVoltAgentServerMainService, VOLT_AGENT_SERVER_ENABLED_SETTING } from '../../voltAgentServer/common/agentServerService.js';
import { IVoltSiteAccount, IVoltSiteAccountMainService, IVoltSiteAccountState, IVoltSitePairing, IVoltSiteStatus, VOLT_SITE_URL_SETTING, voltSiteUrl } from '../common/voltSiteAccount.js';
import { VoltSiteAccountService } from '../node/voltSiteAccountService.js';

/** Where a development checkout has the CLI. Release builds do not package it yet. */
const PEER_SCRIPT = ['apps', 'volt-web', 'bin', 'volt-peer.mjs'];

/** After launch, so reading the account does not compete with the first window. */
const INITIALIZE_DELAY_MS = 2_000;

/**
 * The getvolt.dev account in Volt's main process: runs `volt-peer` with Volt's own Node
 * (`ELECTRON_RUN_AS_NODE`), state in `<userData>/agentServer/peer`, and keeps its bridge running
 * while signed in, with or without a window.
 */
export class VoltSiteAccountMainService extends Disposable implements IVoltSiteAccountMainService {

	declare readonly _serviceBrand: undefined;

	private readonly inner: VoltSiteAccountService;

	constructor(
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@ILogService logService: ILogService,
		@IVoltAgentServerMainService agentServer: IVoltAgentServerMainService,
	) {
		super();
		const script = join(environmentMainService.appRoot, ...PEER_SCRIPT);
		const userDataDir = environmentMainService.userDataPath;
		this.inner = this._register(new VoltSiteAccountService({
			scriptPath: script,
			exists: path => promises.access(path).then(() => true, () => false),
			stateDir: join(userDataDir, 'agentServer', 'peer'),
			userDataDir,
			siteUrl: () => voltSiteUrl(configurationService.getValue(VOLT_SITE_URL_SETTING)),
			spawn: args => spawn(process.execPath, [script, ...args], {
				env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
				stdio: ['ignore', 'pipe', 'pipe'],
				windowsHide: true,
			}),
			ensureAgentServer: async () => {
				if (configurationService.getValue<boolean>(VOLT_AGENT_SERVER_ENABLED_SETTING) === false) {
					return false;
				}
				await agentServer.ensureRunning();
				return true;
			},
			log: { info: message => logService.info(message), warn: message => logService.warn(message) },
		}));
		const timer = setTimeout(() => void this.inner.initialize(), INITIALIZE_DELAY_MS);
		this._register({ dispose: () => clearTimeout(timer) });
		this._register(lifecycleMainService.onWillShutdown(e => e.join('voltSiteAccount', this.inner.shutdown())));
	}

	get onDidChangeState() { return this.inner.onDidChangeState; }
	get onDidChangeDevices() { return this.inner.onDidChangeDevices; }

	async getState(): Promise<IVoltSiteAccountState> {
		await this.inner.initialize();
		return this.inner.getState();
	}

	async signIn(): Promise<IVoltSiteAccount> {
		await this.inner.initialize();
		return this.inner.signIn();
	}

	cancelSignIn(): Promise<void> { return this.inner.cancelSignIn(); }
	signOut(): Promise<void> { return this.inner.signOut(); }
	startBridge(): Promise<void> { return this.inner.startBridge(); }
	createPairing(): Promise<IVoltSitePairing> { return this.inner.createPairing(); }
	status(): Promise<IVoltSiteStatus> { return this.inner.status(); }
	revoke(deviceId: string): Promise<void> { return this.inner.revoke(deviceId); }
}
