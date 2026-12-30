/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn, type ChildProcess } from 'child_process';
import { randomBytes, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import { createServer, type Server, type Socket } from 'net';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { createRandomIPCHandle } from '../../../base/parts/ipc/node/ipc.net.js';
import { IVoltDevServer, IVoltEmulation, IVoltLocalServer, IVoltMockHit, IVoltMockRoute, IVoltPlayground, IVoltPlaygroundRequest, IVoltPlaygroundUpdate } from '../common/browserAgent.js';
import { IVoltCookieImportRequest, IVoltCookieImportResult, IVoltCookieSite, IVoltCookieSource } from '../common/browserCookies.js';
import { BROWSER_ENGINE_DATA_ENV, BROWSER_ENGINE_PIPE_ENV, BROWSER_ENGINE_TOKEN_ENV, BROWSER_ENGINE_VIEW_CALLS, BrowserEnginePeer, IBrowserEngineStatus, IBrowserEngineViewEvent, IBrowserEngineViewOptions, IVoltBrowserEngineService } from '../common/browserEngine.js';
import { ISandboxBrowserRules } from '../common/sandboxBrowser.js';
import { IVoltBrowserService, IVoltSiteData, VoltBrowserColorScheme, VoltBrowserDataKind, VoltSiteDataKind } from '../common/voltBrowser.js';
import { listCookieSites, listCookieSources } from './browserCookieReader.js';
import { BrowserPlaygrounds, listLocalServers } from './browserPlaygrounds.js';
import { DevServers } from './devServers.js';

/** The engine has this long to start and say hello. */
const START_TIMEOUT_MS = 20_000;
/** With no page open for this long, the engine process ends; the next page starts it again. */
const IDLE_EXIT_MS = 3 * 60_000;

export interface IBrowserEngineHostOptions {
	/** Volt's Electron binary (`process.execPath` of the agent server). */
	readonly execPath: string;
	/** Arguments before Volt's own: the app folder in a checkout, nothing in a release. */
	readonly execArgs: readonly string[];
	/** The engine's profile folder (cookies, cache), apart from the desktop app's. */
	readonly dataDir: string;
	readonly log: (message: string) => void;
	/** Starts the process; tests give a fake engine. */
	readonly spawn?: (env: NodeJS.ProcessEnv) => { readonly pid?: number; kill(): void; onExit(listener: (reason: string) => void): void };
}

interface IRunningEngine {
	readonly peer: BrowserEnginePeer;
	readonly pid: number | undefined;
	stop(): void;
}

/**
 * The browser engine as the agent server sees it: starts Volt's Electron binary as the engine
 * (browserEngineMain) when a page is first asked for, talks to it over a pipe only that process
 * is told the secret of, and ends it when no page has been open for a while.
 */
export class BrowserEngineHost extends Disposable implements IVoltBrowserEngineService {

	declare readonly _serviceBrand: undefined;

	private engine: Promise<IRunningEngine> | undefined;
	private failure: string | undefined;
	private readonly views = new Map<string, Emitter<IBrowserEngineViewEvent>>();
	private readonly open = new Set<string>();
	private idleTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly options: IBrowserEngineHostOptions) {
		super();
		this._register({ dispose: () => this.stop() });
	}

	async status(): Promise<IBrowserEngineStatus> {
		try {
			await this.running();
			return { available: true };
		} catch (err) {
			return { available: false, reason: err instanceof Error ? err.message : String(err) };
		}
	}

	async createView(viewId: string, options: IBrowserEngineViewOptions): Promise<number> {
		const engine = await this.running();
		this.open.add(viewId);
		this.touch();
		try {
			return await engine.peer.call<number>('view.create', viewId, options);
		} catch (err) {
			this.open.delete(viewId);
			this.touch();
			throw err;
		}
	}

	async destroyView(viewId: string): Promise<void> {
		this.views.get(viewId)?.dispose();
		this.views.delete(viewId);
		if (!this.open.delete(viewId)) {
			return;
		}
		this.touch();
		const engine = await this.engine?.catch(() => undefined);
		await engine?.peer.call('view.destroy', viewId).catch(() => undefined);
	}

	async callView(viewId: string, method: string, args: unknown[]): Promise<unknown> {
		if (!BROWSER_ENGINE_VIEW_CALLS.has(method)) {
			throw new Error(`The browser engine has no ${method}.`);
		}
		if (!this.open.has(viewId)) {
			throw new Error('That browser page is closed.');
		}
		return (await this.running()).peer.call('view.call', viewId, method, args);
	}

	onViewEvent(viewId: string): Event<IBrowserEngineViewEvent> {
		return this.emitter(viewId).event;
	}

	/** A page call of `IVoltBrowserService` (its session, its DevTools protocol). */
	async callPage<T>(method: string, args: unknown[]): Promise<T> {
		return (await this.running()).peer.call<T>('page', method, args);
	}

	/** The engine's processes, when it runs: they are Volt's own, not the user's dev servers. */
	async pids(): Promise<number[]> {
		const engine = await this.engine?.catch(() => undefined);
		return engine ? engine.peer.call<number[]>('pids').catch(() => []) : [];
	}

	private emitter(viewId: string): Emitter<IBrowserEngineViewEvent> {
		let emitter = this.views.get(viewId);
		if (!emitter) {
			emitter = new Emitter<IBrowserEngineViewEvent>();
			this.views.set(viewId, emitter);
		}
		return emitter;
	}

	private touch(): void {
		if (this.idleTimer !== undefined) {
			clearTimeout(this.idleTimer);
			this.idleTimer = undefined;
		}
		if (!this.open.size && this.engine) {
			this.idleTimer = setTimeout(() => this.stop(), IDLE_EXIT_MS);
			(this.idleTimer as unknown as { unref?(): void }).unref?.();
		}
	}

	private stop(): void {
		if (this.idleTimer !== undefined) {
			clearTimeout(this.idleTimer);
			this.idleTimer = undefined;
		}
		const engine = this.engine;
		this.engine = undefined;
		void engine?.then(running => running.stop(), () => undefined);
	}

	private running(): Promise<IRunningEngine> {
		if (!this.engine) {
			const starting = this.start();
			this.engine = starting;
			starting.catch(err => {
				this.failure = err instanceof Error ? err.message : String(err);
				this.options.log(`[volt browser engine] did not start: ${this.failure}`);
				if (this.engine === starting) {
					this.engine = undefined;
				}
			});
		}
		return this.engine;
	}

	/** Why the engine last failed to start, if it did. */
	get lastFailure(): string | undefined {
		return this.failure;
	}

	private async start(): Promise<IRunningEngine> {
		await fs.mkdir(this.options.dataDir, { recursive: true, mode: 0o700 });
		const pipe = createRandomIPCHandle();
		const token = randomBytes(24).toString('hex');
		const server: Server = createServer();
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(pipe, () => resolve());
		});
		const env: NodeJS.ProcessEnv = { ...process.env, [BROWSER_ENGINE_PIPE_ENV]: pipe, [BROWSER_ENGINE_TOKEN_ENV]: token, [BROWSER_ENGINE_DATA_ENV]: this.options.dataDir };
		// A real Electron main process, not Node: the agent server itself runs with this set.
		delete env['ELECTRON_RUN_AS_NODE'];
		delete env['ELECTRON_NO_ATTACH_CONSOLE'];
		const child = (this.options.spawn ?? (childEnv => this.spawnEngine(childEnv)))(env);

		return new Promise<IRunningEngine>((resolve, reject) => {
			let settled = false;
			let connection: Socket | undefined;
			let peer: BrowserEnginePeer | undefined;
			// This start, as `running()` holds it (set before the first await above resolved).
			const self = this.engine;
			const gone = (reason: string) => {
				server.close();
				connection?.destroy();
				peer?.close(reason);
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					reject(new Error(reason));
					return;
				}
				// Running pages are gone with it: say so, and let the next page start a new engine.
				if (this.engine === self) {
					this.engine = undefined;
				}
				for (const viewId of this.open) {
					this.views.get(viewId)?.fire({ type: 'engine-gone', detail: { reason } });
				}
				this.open.clear();
			};
			const timer = setTimeout(() => {
				child.kill();
				gone('The browser engine did not start in time.');
			}, START_TIMEOUT_MS);
			child.onExit(reason => gone(`The browser engine ended (${reason}).`));
			server.on('connection', socket => {
				if (connection) {
					socket.destroy();
					return;
				}
				connection = socket;
				let greeted = false;
				const local: BrowserEnginePeer = new BrowserEnginePeer({ send: bytes => socket.write(bytes) }, {
					event: (name, args) => {
						if (!greeted) {
							// Only the process that was given the secret is the engine.
							const said = Buffer.from(String(args[0] ?? ''));
							const expected = Buffer.from(token);
							if (name !== 'hello' || said.length !== expected.length || !timingSafeEqual(said, expected)) {
								socket.destroy();
								return;
							}
							greeted = true;
							settled = true;
							clearTimeout(timer);
							// One engine, one connection: nothing else may connect to the pipe.
							server.close();
							this.failure = undefined;
							this.options.log(`[volt browser engine] running (pid ${child.pid ?? '?'})`);
							resolve({ peer: local, pid: child.pid, stop: () => { socket.destroy(); child.kill(); } });
							return;
						}
						if (name === 'view') {
							this.views.get(String(args[0]))?.fire(args[1] as IBrowserEngineViewEvent);
						} else if (name === 'log') {
							this.options.log(`[volt browser engine] ${String(args[0])}`);
						}
					},
				});
				peer = local;
				socket.on('data', chunk => {
					try {
						local.receive(chunk);
					} catch {
						socket.destroy();
					}
				});
				socket.on('error', () => undefined);
				socket.on('close', () => {
					if (connection === socket && greeted) {
						child.kill();
						gone('The browser engine closed its connection.');
					} else if (connection === socket) {
						connection = undefined;
					}
				});
			});
		});
	}

	private spawnEngine(env: NodeJS.ProcessEnv): { readonly pid?: number; kill(): void; onExit(listener: (reason: string) => void): void } {
		const args = [...this.options.execArgs];
		if (process.platform === 'linux') {
			// A server with no display still paints offscreen pages; root cannot use Chromium's sandbox.
			if (!env['DISPLAY'] && !env['WAYLAND_DISPLAY']) {
				args.push('--ozone-platform=headless');
			}
			if (process.getuid?.() === 0) {
				args.push('--no-sandbox');
			}
		}
		const child: ChildProcess = spawn(this.options.execPath, args, { env, stdio: 'ignore', detached: false, windowsHide: true });
		return {
			pid: child.pid,
			kill: () => { child.kill(); },
			onExit: listener => {
				child.once('error', err => listener(err.message));
				child.once('exit', (code, signal) => listener(signal ? `signal ${signal}` : `code ${code}`));
			},
		};
	}
}

/**
 * `IVoltBrowserService` for the workbench in a browser tab, in the agent server: what needs a page
 * goes to the engine, the rest (playgrounds, dev servers, other browsers' cookie stores) runs here
 * as it does in the desktop's main process.
 */
export class ServerVoltBrowserService extends Disposable implements IVoltBrowserService {

	declare readonly _serviceBrand: undefined;

	private readonly playgrounds: BrowserPlaygrounds;
	private readonly devServers: DevServers;

	constructor(
		private readonly engine: BrowserEngineHost,
		env: () => Promise<NodeJS.ProcessEnv>,
		log: (message: string) => void,
	) {
		super();
		this.playgrounds = new BrowserPlaygrounds(log);
		this.devServers = new DevServers(env, log);
		this._register({
			dispose: () => {
				void this.playgrounds.dispose();
				void this.devServers.dispose();
			}
		});
	}

	setSandboxBrowserRules(partition: string, rules: ISandboxBrowserRules): Promise<void> {
		return this.engine.callPage('setSandboxBrowserRules', [partition, rules]);
	}
	clearData(kind: VoltBrowserDataKind): Promise<void> {
		return this.engine.callPage('clearData', [kind]);
	}
	siteData(webContentsId: number): Promise<IVoltSiteData | undefined> {
		return this.engine.callPage('siteData', [webContentsId]);
	}
	clearSiteData(webContentsId: number, kinds: readonly VoltSiteDataKind[]): Promise<boolean> {
		return this.engine.callPage('clearSiteData', [webContentsId, kinds]);
	}
	setColorScheme(webContentsId: number, scheme: VoltBrowserColorScheme): Promise<boolean> {
		return this.engine.callPage('setColorScheme', [webContentsId, scheme]);
	}
	importCookies(request: IVoltCookieImportRequest): Promise<IVoltCookieImportResult> {
		return this.engine.callPage('importCookies', [request]);
	}
	setFocusEmulation(webContentsId: number, enabled: boolean): Promise<boolean> {
		return this.engine.callPage('setFocusEmulation', [webContentsId, enabled]);
	}
	setNetworkMocks(webContentsId: number, routes: readonly IVoltMockRoute[]): Promise<boolean> {
		return this.engine.callPage('setNetworkMocks', [webContentsId, routes]);
	}
	getMockHits(webContentsId: number): Promise<IVoltMockHit[]> {
		return this.engine.callPage('getMockHits', [webContentsId]);
	}
	emulate(webContentsId: number, emulation: IVoltEmulation, reset?: boolean): Promise<IVoltEmulation | undefined> {
		return this.engine.callPage('emulate', [webContentsId, emulation, reset]);
	}
	captureFullPage(webContentsId: number, maxHeight?: number): Promise<{ dataUrl: string; width: number; height: number; clipped: boolean } | undefined> {
		return this.engine.callPage('captureFullPage', maxHeight === undefined ? [webContentsId] : [webContentsId, maxHeight]);
	}

	// DevTools dock in a `<webview>` of the desktop window; a browser tab has none.
	async attachDevTools(): Promise<boolean> {
		return false;
	}
	async inspectInDevTools(): Promise<boolean> {
		return false;
	}

	async listLocalServers(): Promise<IVoltLocalServer[]> {
		return listLocalServers(new Set([process.pid, ...await this.engine.pids()]));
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
}
