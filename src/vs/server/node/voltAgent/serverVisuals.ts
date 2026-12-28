/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as http from 'http';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { IChannel, IServerChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IVoltPlayground, IVoltPlaygroundRequest, IVoltPlaygroundUpdate } from '../../../platform/voltBrowser/common/browserAgent.js';
import { IVoltPlaygroundStore, parsePlaygroundServerPath, VOLT_PLAYGROUNDS_CHANNEL_NAME } from '../../../platform/voltBrowser/common/playgrounds.js';
import { BrowserPlaygrounds } from '../../../platform/voltBrowser/node/browserPlaygrounds.js';
import { VOLT_MOTION_CHANNEL_NAME } from '../../../platform/voltMotion/common/voltMotion.js';
import { IRenderHelperProcess, startRenderHelperProcess, VoltRenderHelper } from '../../../platform/voltRenderHelper/node/renderHelper.js';
import { VOLT_VISUAL_PREVIEW_CHANNEL_NAME } from '../../../platform/voltVisualPreview/common/voltVisualPreview.js';

export interface IServerVisualsOptions {
	/** The Electron binary the agent server runs in (as Node): the render helper is the same binary as itself. */
	readonly execPath: string;
	/** The checkout in dev, the app's `Resources/app` when packaged. */
	readonly appRoot: string;
	readonly userDataDir: string;
	readonly log: (message: string) => void;
	/** Tests: a helper that is not a process. */
	readonly startHelper?: () => IRenderHelperProcess;
	readonly helperIdleMs?: number;
}

/** What a channel registers on (the workbench server's socket server, or a test's map). */
export interface IChannelRegistry {
	registerChannel(name: string, channel: IServerChannel<never>): void;
}

/** A channel of the render helper as one the workbench's pages can call. */
function fromHelper(channel: IChannel): IServerChannel<never> {
	return {
		call: (_ctx, command, arg, token) => channel.call(command, arg, token),
		listen: (_ctx, event, arg) => channel.listen(event, arg),
	};
}

/**
 * The agents' visual tools for the browser workbench: what the desktop's main process does for a
 * window. Pages, PDFs and films are drawn by the render helper (Volt's own Chromium, started with
 * the first call); playgrounds are kept here and served on this server's own port, under a path
 * that carries each one's secret.
 */
export class ServerVisuals extends Disposable implements IVoltPlaygroundStore {

	private readonly helper: VoltRenderHelper;
	private _playgrounds: BrowserPlaygrounds | undefined;

	constructor(private readonly options: IServerVisualsOptions) {
		super();
		this.helper = this._register(new VoltRenderHelper({
			start: options.startHelper ?? (() => startRenderHelperProcess({ execPath: options.execPath, appRoot: options.appRoot, dataDir: join(options.userDataDir, 'render-helper'), log: options.log })),
			idleMs: options.helperIdleMs,
			log: options.log,
		}));
		this._register(toDisposable(() => void this._playgrounds?.dispose()));
	}

	private get playgrounds(): BrowserPlaygrounds {
		return this._playgrounds ??= new BrowserPlaygrounds(this.options.log);
	}

	/** Whether the render helper is up (it starts with the first page to draw). */
	get helperRunning(): boolean {
		return this.helper.isRunning;
	}

	registerChannels(registry: IChannelRegistry, store: DisposableStore): void {
		registry.registerChannel(VOLT_VISUAL_PREVIEW_CHANNEL_NAME, fromHelper(this.helper.getChannel(VOLT_VISUAL_PREVIEW_CHANNEL_NAME)));
		// The film player's theme is the window's and comes with every page load: kept for the helper, not a reason to start it.
		// A film's player is read by a browser tab straight from the helper: once one has an address, the helper stays.
		registry.registerChannel(VOLT_MOTION_CHANNEL_NAME, fromHelper(this.helper.getChannel(VOLT_MOTION_CHANNEL_NAME, { sticky: ['setTheme'], pin: ['address'] })));
		const playgrounds: IVoltPlaygroundStore = {
			createPlayground: request => this.createPlayground(request),
			updatePlayground: update => this.updatePlayground(update),
			listPlaygrounds: sessionId => this.listPlaygrounds(sessionId),
			deletePlaygrounds: selector => this.deletePlaygrounds(selector),
		};
		registry.registerChannel(VOLT_PLAYGROUNDS_CHANNEL_NAME, ProxyChannel.fromService(playgrounds, store));
	}

	//#region Playgrounds

	createPlayground(request: IVoltPlaygroundRequest): Promise<IVoltPlayground> {
		return this.playgrounds.create(request);
	}

	updatePlayground(update: IVoltPlaygroundUpdate): Promise<IVoltPlayground> {
		return this.playgrounds.update(update);
	}

	async listPlaygrounds(sessionId?: string): Promise<IVoltPlayground[]> {
		return this._playgrounds?.list(sessionId) ?? [];
	}

	async deletePlaygrounds(selector: { readonly id?: string; readonly sessionId?: string }): Promise<IVoltPlayground[]> {
		return this._playgrounds?.delete(selector) ?? [];
	}

	/**
	 * Answers `<VOLT_PLAYGROUND_HTTP_PATH>/<id>/<secret>/<file>`; resolves false for any other path.
	 * The secret in the path lets the request in (a page's own scripts, styles and fetches carry it
	 * with their relative addresses); opening the page itself also takes the owner's session
	 * (`signedIn`). The page is an agent's and gets an origin of its own (a sandbox), so it reads
	 * neither this server's cookies nor its API as the signed-in user.
	 */
	async handleHttp(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, signedIn: () => boolean): Promise<boolean> {
		const at = parsePlaygroundServerPath(pathname);
		if (!at) {
			return false;
		}
		const refuse = (status: number, text: string) => {
			res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(text);
			return true;
		};
		const document = req.headers['sec-fetch-dest'] === 'document' || (req.headers['sec-fetch-dest'] === undefined && /text\/html/.test(req.headers.accept ?? ''));
		if (document && !signedIn()) {
			return refuse(401, 'Sign in to Volt first.');
		}
		// Its own (opaque) origin, as on the desktop where each playground has its own port. Scripts and
		// fetches from there are cross-origin to this server, so the answers say any origin may read them:
		// the secret in the path is what protects them.
		res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock');
		res.setHeader('Access-Control-Allow-Origin', '*');
		res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
		res.setHeader('X-Content-Type-Options', 'nosniff');
		res.setHeader('Referrer-Policy', 'no-referrer');
		if (req.method === 'OPTIONS') {
			res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE', 'Access-Control-Allow-Headers': String(req.headers['access-control-request-headers'] ?? '*'), 'Access-Control-Max-Age': '600' }).end();
			return true;
		}
		if (!this._playgrounds || !await this._playgrounds.serveAt(at.id, at.secret, at.file, req, res)) {
			return refuse(404, 'No such playground.');
		}
		return true;
	}

	//#endregion
}
