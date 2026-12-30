/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { app, session, webContents, type WebContents } from 'electron';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { IVoltDevServer, IVoltLocalServer, IVoltPlayground, IVoltPlaygroundRequest, IVoltPlaygroundUpdate } from '../common/browserAgent.js';
import { BrowserPlaygrounds, listLocalServers } from '../node/browserPlaygrounds.js';
import { DevServers } from '../node/devServers.js';
import { BrowserDevToolsBridge } from './browserDevToolsBridge.js';
import { IVoltCookieSite, IVoltCookieSource } from '../common/browserCookies.js';
import { IVoltBrowserService, VOLT_BROWSER_PARTITION } from '../common/voltBrowser.js';
import { listCookieSites, listCookieSources } from '../node/browserCookieReader.js';
import { ISandboxBrowserRules } from '../common/sandboxBrowser.js';
import { SandboxBrowserSessions } from './sandboxBrowserSessions.js';
import { VoltBrowserPages } from './voltBrowserPages.js';
import { NETWORK_BROKER_SETTING, readNetworkBrokerMode } from '../../voltSandbox/common/networkBrokerSetting.js';

export class VoltBrowserMainService extends VoltBrowserPages implements IVoltBrowserService {

	declare readonly _serviceBrand: undefined;

	private readonly playgrounds: BrowserPlaygrounds;
	private readonly devServers: DevServers;
	/** DevTools docked in a browser tab's pane, relayed to the page's debugger. */
	private readonly devtools: BrowserDevToolsBridge;
	private shellEnv: Promise<NodeJS.ProcessEnv> | undefined;
	/** Sandboxed chats' own browser profiles: signed out, the chat's network rules (B-16). */
	private readonly sandboxSessions: SandboxBrowserSessions;

	constructor(
		@ILogService private readonly logService: ILogService,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
	) {
		super({
			info: message => logService.info(message),
			warn: (message, error) => logService.warn(message, error),
			trace: (message, error) => logService.trace(message, error),
		});
		this.sandboxSessions = new SandboxBrowserSessions(message => this.logService.info(message), () => readNetworkBrokerMode(this.configurationService.getValue(NETWORK_BROKER_SETTING)));
		this.playgrounds = new BrowserPlaygrounds(message => this.logService.info(message));
		// Started from the Dock, the main process lacks the user's PATH (nvm, Homebrew); a dev server needs it.
		this.devServers = new DevServers(() => this.shellEnv ??= getResolvedShellEnv(this.configurationService, this.logService, this.environmentMainService.args, process.env).then(env => ({ ...process.env, ...env }), () => process.env), message => this.logService.info(message));
		// Volt's own emulation, mocks and color scheme ride the same debugger: closing DevTools keeps it for them.
		// Letting go also drops what DevTools turned on (breakpoints, domains) once they close.
		this.devtools = new BrowserDevToolsBridge((message, error) => this.logService.warn(message, error), page => !this.pages.has(page.id) && (this.userSchemes.get(page.id) ?? 'system') === 'system');
		lifecycleMainService.onWillShutdown(event => {
			this.devtools.dispose();
			this.sandboxSessions.dispose();
			event.join('voltPlaygrounds', this.playgrounds.dispose());
			event.join('voltDevServers', this.devServers.dispose());
		});
	}

	setSandboxBrowserRules(partition: string, rules: ISandboxBrowserRules): Promise<void> {
		return this.sandboxSessions.setRules(partition, rules);
	}

	async attachDevTools(webContentsId: number, devtoolsWebContentsId: number): Promise<boolean> {
		const page = this.browserPage(webContentsId);
		const host = this.browserPage(devtoolsWebContentsId);
		// Both in the same window: a page cannot pull another window's view in as its DevTools.
		if (!page || !host || page === host || page.hostWebContents !== host.hostWebContents) {
			return false;
		}
		try {
			if (page.isDevToolsOpened()) {
				page.closeDevTools();
			}
			await this.devtools.open(page, host);
			return true;
		} catch (err) {
			this.logService.warn('[volt] docking browser DevTools failed', err);
			return false;
		}
	}

	async inspectInDevTools(webContentsId: number, x: number, y: number): Promise<boolean> {
		const page = this.browserPage(webContentsId);
		return page ? this.devtools.inspect(page, x, y) : false;
	}

	listLocalServers(): Promise<IVoltLocalServer[]> {
		return listLocalServers(new Set(app.getAppMetrics().map(metric => metric.pid)));
	}

	createPlayground(request: IVoltPlaygroundRequest): Promise<IVoltPlayground> {
		return this.playgrounds.create(request);
	}

	updatePlayground(update: IVoltPlaygroundUpdate): Promise<IVoltPlayground> {
		return this.playgrounds.update(update);
	}

	async listPlaygrounds(sessionId?: string): Promise<IVoltPlayground[]> {
		return this.playgrounds.list(sessionId);
	}

	deletePlaygrounds(selector: { readonly id?: string; readonly sessionId?: string }): Promise<IVoltPlayground[]> {
		return this.playgrounds.delete(selector);
	}

	startDevServer(cwd: string, command: string, waitMs: number): Promise<IVoltDevServer> {
		return this.devServers.start(cwd, command, Math.max(0, Math.min(60_000, waitMs)));
	}

	async listDevServers(): Promise<IVoltDevServer[]> {
		return this.devServers.list();
	}

	async stopDevServer(pid: number): Promise<boolean> {
		return this.devServers.stop(pid);
	}

	listCookieSources(): Promise<IVoltCookieSource[]> {
		return listCookieSources();
	}

	async listCookieSites(sourceId: string): Promise<IVoltCookieSite[]> {
		const source = (await listCookieSources()).find(candidate => candidate.id === sourceId);
		if (!source) {
			throw new Error('That browser profile is no longer there.');
		}
		return listCookieSites(source);
	}

	/** Only pages of the in-app browser (the shared profile or a sandboxed chat's): any other web contents is out of reach. */
	protected browserPage(id: number): WebContents | undefined {
		const contents = webContents.fromId(id);
		if (!contents || contents.isDestroyed() || contents.getType() !== 'webview') {
			return undefined;
		}
		return contents.session === session.fromPartition(VOLT_BROWSER_PARTITION) || this.sandboxSessions.isSandboxPage(contents) ? contents : undefined;
	}
}
