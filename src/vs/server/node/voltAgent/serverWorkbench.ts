/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { existsSync, promises as fs, readdirSync } from 'fs';
import type * as http from 'http';
import type { Socket } from 'net';
import { cpus, homedir, hostname, tmpdir, totalmem } from 'os';
import { promisify } from 'util';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { parse as parseJsonc } from '../../../base/common/json.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../base/common/network.js';
import { dirname, extname, isAbsolute, join, normalize, sep } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { IServerChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { WebIconThemeResolver } from './serverIconTheme.js';
import { IServerMachine, registerServerMachine } from './serverMachine.js';
import { checkStaticFiles, parseStaticCheck, STATIC_CHECK_MAX_BYTES } from './serverStaticCheck.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { parseArgs } from '../../../platform/environment/node/argv.js';
import { VOLT_EXTERNAL_MCP_CHANNEL_NAME } from '../../../platform/voltExternalMcp/common/voltExternalMcp.js';
import { externalMcpChannel } from '../../../platform/voltExternalMcp/node/voltExternalMcpChannel.js';
import { EXTERNAL_MCP_FILE_NAME, VoltExternalMcpServer } from '../../../platform/voltExternalMcp/node/voltExternalMcpServer.js';
import { ILogService } from '../../../platform/log/common/log.js';
import product from '../../../platform/product/common/product.js';
import { RemoteAgentConnectionContext } from '../../../platform/remote/common/remoteAgentEnvironment.js';
import { VOLT_ACCOUNTS_CHANNEL_NAME } from '../../../platform/voltAccounts/common/voltAccounts.js';
import { VOLT_COMPUTER_ACCOUNT_CHANNEL_NAME } from '../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { VoltComputerAccountService } from '../../../platform/voltSiteAccount/node/voltComputerAccount.js';
import { VoltAccountsService } from '../../../platform/voltAccounts/node/voltAccountsService.js';
import { IAgentServerAuth } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { machineIdOfProxyPath, VOLT_MACHINE_PROXY_PATH, VOLT_MACHINE_PROXY_PREFIX_HEADER, VOLT_SESSION_SOCKET_TOKEN } from '../../../platform/voltCloud/common/voltCloud.js';
import { IVoltExtensionHostTicket, VOLT_DESKTOP_EXTENSIONS_DIR_ENV, VOLT_EXTHOST_TICKET_QUERY } from '../../../platform/voltAgentServer/common/protocol.js';
import type { ISandboxWorkloadInfo } from '../../../platform/voltSandbox/common/sandboxWorkloads.js';
import { IRequestService } from '../../../platform/request/common/request.js';
import { RequestChannel } from '../../../platform/request/common/requestIpc.js';
import { VOLT_HTTP_LOAD_CHANNEL_NAME } from '../../../platform/voltHttp/common/voltHttpLoad.js';
import { VOLT_HTTP_STREAMS_CHANNEL_NAME } from '../../../platform/voltHttp/common/voltHttpStreams.js';
import { VOLT_HTTP_TRANSPORT_CHANNEL_NAME } from '../../../platform/voltHttp/common/voltHttpTransport.js';
import { VoltHttpLoadService } from '../../../platform/voltHttp/node/voltHttpLoadService.js';
import { VOLT_DIAGNOSTICS_CHANNEL_NAME } from '../../../platform/voltDiagnostics/common/voltDiagnostics.js';
import { VoltDiagnosticsServerService } from '../../../platform/voltDiagnostics/node/voltDiagnosticsServerService.js';
import { VoltTabScopes } from '../../../platform/voltWindowScope/common/voltTabScopes.js';
import { VOLT_WINDOW_SCOPES_CHANNEL_NAME } from '../../../platform/voltWindowScope/common/voltWindowScope.js';
import { VoltHttpNodeTransport } from '../../../platform/voltHttp/node/voltHttpNodeTransport.js';
import { VoltHttpStreamsService } from '../../../platform/voltHttp/node/voltHttpStreamsService.js';
import { VOLT_FS_BROWSE_CHANNEL_NAME } from '../../../platform/voltFsBrowse/common/voltFsBrowse.js';
import { VoltFsBrowseService } from '../../../platform/voltFsBrowse/node/voltFsBrowseService.js';
import { IVoltGitService, VOLT_GIT_CHANNEL_NAME } from '../../../platform/voltGit/common/voltGit.js';
import { IVoltCodeIndexService, VOLT_CODE_INDEX_CHANNEL_NAME } from '../../../platform/voltCodeIndex/common/voltCodeIndex.js';
import { BrowserEngineHost, ServerVoltBrowserService } from '../../../platform/voltBrowser/node/browserEngineHost.js';
import { IBrowserEngineViewOptions, VOLT_BROWSER_ENGINE_CHANNEL_NAME } from '../../../platform/voltBrowser/common/browserEngine.js';
import { VOLT_BROWSER_CHANNEL_NAME } from '../../../platform/voltBrowser/common/voltBrowser.js';
import { VOLT_EDITOR_IMPORT_CHANNEL_NAME } from '../../../platform/voltEditorImport/common/voltEditorImport.js';
import { ServerBrowserProxy } from './serverBrowserProxy.js';
import { VoltEditorImportService } from '../../../platform/voltEditorImport/node/voltEditorImportService.js';
import { VOLT_LOCAL_VOICE_CHANNEL_NAME } from '../../../platform/voltLocalVoice/common/voltLocalVoice.js';
import { nodeLocalVoiceHost } from '../../../platform/voltLocalVoice/node/voltLocalVoiceNodeHost.js';
import { VoltLocalVoiceService } from '../../../platform/voltLocalVoice/node/voltLocalVoiceService.js';
import { VOLT_SKILLS_DIRECTORY_CHANNEL_NAME } from '../../../platform/voltMarketplace/common/voltMarketplace.js';
import { VoltSkillsDirectoryService } from '../../../platform/voltMarketplace/node/voltSkillsDirectoryService.js';
import { VOLT_SOURCE_CONTROL_HOSTS_SETTING } from '../../../platform/voltPullRequests/common/voltPrHosts.js';
import { IVoltPullRequestService, VOLT_PULL_REQUEST_CHANNEL_NAME } from '../../../platform/voltPullRequests/common/voltPullRequests.js';
import { VoltPullRequestService } from '../../../platform/voltPullRequests/node/voltPullRequestService.js';
import { VOLT_TICKET_CHANNEL_NAME } from '../../../platform/voltTickets/common/voltTickets.js';
import { VoltTicketService } from '../../../platform/voltTickets/node/voltTicketService.js';
import { ISecretStorageService } from '../../../platform/secrets/common/secrets.js';
import { IVoltExecRequest, IVoltSandboxedMcpRequest, IVoltStdioSpawnOptions, VOLT_STDIO_CHANNEL_NAME } from '../../../platform/voltStdio/common/voltStdio.js';
import { VoltStdioService } from '../../../platform/voltStdio/node/voltStdioService.js';
import { VOLT_STORAGE_CHANNEL_NAME } from '../../../platform/voltStorage/common/voltStorage.js';
import { IVoltStorageLayout } from '../../../platform/voltStorage/common/voltStorageRules.js';
import { VoltStorageService } from '../../../platform/voltStorage/node/voltStorageService.js';
import { VOLT_USAGE_CHANNEL_NAME } from '../../../platform/voltUsage/common/voltUsage.js';
import { VoltUsageService } from '../../../platform/voltUsage/node/voltUsageService.js';
import { VOLT_DEVICES_CHANNEL_NAME } from '../../../platform/voltDevices/common/voltDevices.js';
import { SERVER_DEVICE_STREAM_PATH, ServerVoltDevicesService } from '../../../platform/voltDevices/node/serverDevicesService.js';
import { VOLT_VOICE_CHAT_CHANNEL_NAME } from '../../../platform/voltVoiceChat/common/voltVoiceChat.js';
import { VoltVoiceChatService } from '../../../platform/voltVoiceChat/node/voltVoiceChatService.js';
import type { IServerAPI, IServerEmbedder } from '../remoteExtensionHostAgentServer.js';
import { ServerExtensionSandbox } from './serverExtensionSandbox.js';
import { ServerVisuals } from './serverVisuals.js';
import { COMPRESSIBLE } from './serverCompression.js';
import { ServerParsedArgs, serverOptions } from '../serverEnvironmentService.js';
import type { SocketServer } from '../serverServices.js';

/** Where the workbench lives on the agent server's port (`/` is the sign-in page, serverSignIn.ts). */
export const WORKBENCH_BASE_PATH = '/code';
/** `POST` with the device token as a bearer: the cookies that open the workbench. `DELETE` signs out. */
export const WORKBENCH_SESSION_PATH = '/api/workbench/session';

const SESSION_COOKIE = 'volt-session';
const CONNECTION_TOKEN_COOKIE = 'vscode-tkn';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
/** A session token with less than this left is renewed on the next page load. */
const SESSION_RENEW_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;

/** The checkout in dev, the app's Resources/app when packaged. */
const APP_ROOT = dirname(FileAccess.asFileUri('').fsPath);

/** Settings that describe the desktop's window, not the workbench in a tab. */
const DESKTOP_ONLY_SETTING_PREFIXES = ['window.', 'update.', 'volt.agentServer.', 'remote.', 'keyboard.dispatch'];

export interface IServerWorkbenchOptions {
	/** The desktop's user data dir (holds `User/settings.json`). */
	readonly userDataDir: string;
	/** The agent server's own folder (`<userDataDir>/agentServer`). */
	readonly serverDir: string;
	readonly label: string;
	readonly environmentId: () => string;
	/** Whose device token this is; undefined once revoked or expired. */
	readonly authorize: (token: string) => IAgentServerAuth | undefined;
	/** The device's next token (the session cookie is renewed with it before it expires). */
	readonly refresh?: (token: string) => Promise<{ readonly token: string; readonly expiresAt: number } | undefined>;
	readonly resolveEnv: () => Promise<NodeJS.ProcessEnv>;
	readonly git: IVoltGitService;
	/** The code index (instant grep) the agents here use; the browser's settings page shows it. */
	readonly codeIndex?: IVoltCodeIndexService;
	/** Serves a file with the agent server's caching and compression. Resolves false when it is missing. */
	readonly sendFile: (req: http.IncomingMessage, res: http.ServerResponse, file: string, immutable: boolean) => Promise<boolean>;
	/** The machine's usage reader, shared with the agent server's `/api/usage` (other machines read it there). */
	readonly usage?: VoltUsageService;
	/** Voice chat keys and call transcripts, shared with paired phones' voice calls (`voice.*` over /ws). */
	readonly voiceChat?: VoltVoiceChatService;
	/** The agent server's pull request service, shared with paired phones' git screens. */
	readonly pullRequests?: IVoltPullRequestService;
	/**
	 * The agent server's stdio service, whose T2 plugin hosts (Memory) browser windows share: one
	 * host per plugin on this machine-side process, not one more for the workbench (H.6).
	 */
	readonly plugins?: VoltStdioService;
	/** The agent server's own listeners: ports the Browser tab's proxy never shows. */
	readonly ownPorts?: () => readonly number[];
}

/** The stdio channel's T2 plugin calls and event (`IVoltStdioService`). */
const PLUGIN_COMMANDS: ReadonlySet<string> = new Set(['pluginAvailability', 'invokePluginTool', 'pluginContext', 'pluginStatus', 'restartPlugin']);

/**
 * Volt's workbench in the browser, as code-server does it: VS Code's own server (remote extension
 * host, terminals, files, the web client) runs inside the agent server, under {@link WORKBENCH_BASE_PATH}.
 * It starts with the first page load. Only paired devices get in: every request and socket carries
 * the device's token in an http-only cookie, checked against the paired devices each time, so a
 * removed device is locked out at once. The agent UI talks to the agent server over `/ws`, the
 * same as the desktop with the agent server on; Volt's machine-side services (processes, git,
 * folders, pull requests, usage) are channels on the workbench's remote connection.
 */
export class ServerWorkbench extends Disposable {

	private server: Promise<IServerAPI> | undefined;
	/** The desktop's file icon theme, found among the extensions on this computer for the page to load. */
	private readonly iconThemes = new WebIconThemeResolver(join(APP_ROOT, 'extensions'));
	private connectionToken: Promise<string> | undefined;
	/** The remote connection's sockets, by the device whose cookie opened them. */
	private readonly sockets = new Map<Socket, string>();
	private readonly isBuilt = !process.env['VSCODE_DEV'];
	private readonly _onDidAddDeviceSocket = this._register(new Emitter<void>());
	/** A paired device opened a workbench connection: the device sweep must run. */
	readonly onDidAddDeviceSocket: Event<void> = this._onDidAddDeviceSocket.event;

	/** Workbench connections opened by paired devices (the device sweep runs while there are any). */
	get deviceSockets(): number {
		return this.sockets.size;
	}

	constructor(
		private readonly options: IServerWorkbenchOptions,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
	) {
		super();
	}

	/** Whether this build carries the web workbench (a dev checkout always does once compiled). */
	get available(): boolean {
		const page = this.isBuilt ? 'workbench.html' : 'workbench-dev.html';
		return existsSync(join(APP_ROOT, 'out', 'vs', 'code', 'browser', 'workbench', page));
	}

	//#region HTTP

	/** The computer's local ports for the Browser tab (`/proxy/<port>/...`), for paired devices only. */
	private readonly browserProxy = new ServerBrowserProxy({
		isOwner: req => !!this.signedInAuth(req),
		sameOrigin,
		ownPorts: () => this.options.ownPorts?.() ?? [],
		ownCookies: [SESSION_COOKIE, CONNECTION_TOKEN_COOKIE],
	});

	/** Answers the workbench's routes. Resolves false for any other path. */
	async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
		if (this.browserProxy.handleHttp(req, res)) {
			return true;
		}
		const url = new URL(req.url ?? '/', 'http://localhost');
		if (url.pathname === WORKBENCH_SESSION_PATH) {
			await this.handleSession(req, res);
			return true;
		}
		if (url.pathname !== WORKBENCH_BASE_PATH && !url.pathname.startsWith(`${WORKBENCH_BASE_PATH}/`)) {
			return false;
		}
		// An agent's playground page and its files (each request carries the playground's secret in its path).
		if (await this.visuals.handleHttp(req, res, url.pathname, () => !!this.signedInAuth(req))) {
			return true;
		}
		if (!this.available) {
			res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('This Volt build does not include the browser workbench.');
			return true;
		}
		const signedIn = this.signedInAuth(req);
		const pageLoad = req.method === 'GET' && /text\/html/.test(req.headers.accept ?? '');
		if (!signedIn) {
			// A page load goes through the sign-in page (pairing or the local session), which comes back here.
			if (pageLoad) {
				res.writeHead(302, { Location: `/?next=${encodeURIComponent(url.pathname + url.search)}`, 'Cache-Control': 'no-store' }).end();
			} else {
				res.writeHead(401, { 'Content-Type': 'text/plain' }).end('Sign in to Volt first.');
			}
			return true;
		}
		// Past half its life, a page load renews the session's token and reloads with the new cookie
		// (the page hands it to the agent socket), so a browser in use never runs into the expiry.
		if (pageLoad && signedIn.auth.expiresAt && this.options.refresh && signedIn.auth.expiresAt - Date.now() < SESSION_RENEW_WITHIN_MS) {
			const next = await this.options.refresh(signedIn.token).catch(() => undefined);
			if (next) {
				res.writeHead(302, { Location: url.pathname + url.search, 'Cache-Control': 'no-store', 'Set-Cookie': sessionCookie(req, next.token) }).end();
				return true;
			}
		}
		// A device's live stream (video, touches), from the signed-in page only; another site's page cannot write to it.
		if (url.pathname.startsWith(`${SERVER_DEVICE_STREAM_PATH}/`)) {
			if (req.method === 'GET' || req.method === 'HEAD' || sameOrigin(req)) {
				this.devices.forward(req, res);
			} else {
				res.writeHead(403).end();
			}
			return true;
		}
		// A browser that keeps a dev build's files asks which of them changed, all in one request.
		if (url.pathname === `${WORKBENCH_BASE_PATH}/static-check`) {
			await this.handleStaticCheck(req, res);
			return true;
		}
		// The workbench's own files: served here, compressed and (in a release) cached for good.
		const staticFiles = this.staticFiles(url.pathname) ?? this.builtinExtensionFile(url, req);
		if (staticFiles && (req.method === 'GET' || req.method === 'HEAD')) {
			if (staticFiles === 'forbidden') {
				res.writeHead(403).end();
				return true;
			}
			for (const file of staticFiles) {
				if (await this.options.sendFile(req, res, file, this.isBuilt)) {
					return true;
				}
			}
			res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
			return true;
		}
		try {
			const server = await this.ensureServer();
			// The device's session cookie let it in. VS Code's own check reads the first `vscode-tkn`
			// cookie, and cookies ignore the port, so another Volt server on this host (whose page set
			// one under /code) would lock this one out: it gets this server's token instead.
			req.headers.cookie = withCookie(req.headers.cookie, CONNECTION_TOKEN_COOKIE, await this.ensureConnectionToken());
			await server.handleRequest(req, res);
		} catch (err) {
			this.logService.error('[volt agent server] the workbench server failed to start', err);
			if (!res.headersSent) {
				res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`The workbench could not start: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		return true;
	}

	/**
	 * P6: a single-use ticket (a minute) the desktop app's sandboxed extension hosts connect with,
	 * in place of a browser's session cookie. Only the server's own token gets one (agentServerMain).
	 */
	async issueExtensionHostTicket(extensionsDir?: string): Promise<IVoltExtensionHostTicket> {
		if (extensionsDir) {
			await this.addLocalExtensionsDir(extensionsDir);
		}
		const now = Date.now();
		for (const [ticket, expiresAt] of this.tickets) {
			if (expiresAt <= now) {
				this.tickets.delete(ticket);
			}
		}
		const ticket = randomBytes(24).toString('base64url');
		const expiresAt = now + 60_000;
		this.tickets.set(ticket, expiresAt);
		return { ticket, connectionToken: await this.ensureConnectionToken(), globalStorageHome: join(this.options.serverDir, 'workbench', 'data', 'User', 'globalStorage'), expiresAt };
	}

	private readonly tickets = new Map<string, number>();

	/** The sandboxed hosts the workbench windows started here (P6: the desktop's sandboxed extensions). None before any. */
	async sandboxWorkloads(): Promise<readonly ISandboxWorkloadInfo[]> {
		return this._stdio ? this._stdio.sandboxWorkloads() : [];
	}

	async stopSandboxWorkload(id: string): Promise<boolean> {
		return !!id && !!this._stdio && this._stdio.stopSandboxWorkload(id);
	}

	/**
	 * P6: extension folders of desktop apps on this computer (their main process names its own when
	 * it asks for a ticket, with the server's token). Their opted-in extensions are found there: the
	 * host's policy reads only that one extension's folder. An absolute, existing folder, by its real path.
	 */
	private readonly localExtensionsDirs = new Set<string>();

	private async addLocalExtensionsDir(dir: string): Promise<void> {
		if (!isAbsolute(dir) || this.localExtensionsDirs.size >= 8) {
			return;
		}
		const real = await fs.realpath(dir).catch(() => undefined);
		if (real && (await fs.stat(real).catch(() => undefined))?.isDirectory()) {
			this.localExtensionsDirs.add(real);
		}
	}

	private consumeTicket(ticket: string): boolean {
		const expiresAt = this.tickets.get(ticket);
		this.tickets.delete(ticket);
		return expiresAt !== undefined && expiresAt > Date.now();
	}

	/** The remote connection's sockets (management, extension host, terminals). False for any other path. */
	handleUpgrade(req: http.IncomingMessage, socket: Socket): boolean {
		if (this.browserProxy.handleUpgrade(req, socket)) {
			return true;
		}
		const url = new URL(req.url ?? '/', 'http://localhost');
		const ticket = url.searchParams.get(VOLT_EXTHOST_TICKET_QUERY);
		if (ticket !== null && (url.pathname === WORKBENCH_BASE_PATH || url.pathname.startsWith(`${WORKBENCH_BASE_PATH}/`))) {
			// The desktop app's sandboxed extension host (P6): its ticket stands in for the session
			// cookie, once, from this computer only. The workbench server's own handshake still checks
			// its connection token.
			const remote = req.socket.remoteAddress ?? '';
			if (!this.available || !this.consumeTicket(ticket) || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
				socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
				return true;
			}
			this.ensureServer().then(server => server.handleUpgrade(req, socket), err => {
				this.logService.error('[volt agent server] the workbench server failed to start', err);
				socket.destroy();
			});
			return true;
		}
		if (url.pathname !== WORKBENCH_BASE_PATH && !url.pathname.startsWith(`${WORKBENCH_BASE_PATH}/`)) {
			return false;
		}
		const signedIn = this.signedInAuth(req);
		if (!this.available || !signedIn || !sameOrigin(req)) {
			socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
			return true;
		}
		// Remembered by device, so its connections close when the device is removed or expires.
		const deviceId = signedIn.auth.deviceId;
		if (deviceId) {
			this.sockets.set(socket, deviceId);
			socket.once('close', () => this.sockets.delete(socket));
			this._onDidAddDeviceSocket.fire();
		}
		if (url.pathname.startsWith(`${SERVER_DEVICE_STREAM_PATH}/`)) {
			this.devices.forwardUpgrade(req, socket);
			return true;
		}
		this.ensureServer().then(server => server.handleUpgrade(req, socket), err => {
			this.logService.error('[volt agent server] the workbench server failed to start', err);
			socket.destroy();
		});
		return true;
	}

	/** Closes the workbench connections of devices that are no longer paired or whose token expired. */
	closeInactive(isActive: (deviceId: string) => boolean): number {
		let closed = 0;
		for (const [socket, deviceId] of this.sockets) {
			if (!isActive(deviceId)) {
				this.sockets.delete(socket);
				socket.destroy();
				closed++;
			}
		}
		return closed;
	}

	/** Whether the request carries a paired device's session cookie (the sign-in page sends it on). */
	signedIn(req: http.IncomingMessage): boolean {
		return !!this.signedInAuth(req);
	}

	/** Who the request's session cookie signs it in as, while that device is still paired. */
	sessionAuth(req: http.IncomingMessage): IAgentServerAuth | undefined {
		return this.signedInAuth(req)?.auth;
	}

	/** The paired device's token from the session cookie, while that device is still paired. */
	private signedInToken(req: http.IncomingMessage): string | undefined {
		return this.signedInAuth(req)?.token;
	}

	private signedInAuth(req: http.IncomingMessage): { readonly token: string; readonly auth: IAgentServerAuth } | undefined {
		const token = readCookie(req, SESSION_COOKIE);
		const auth = token ? this.options.authorize(token) : undefined;
		return token && auth ? { token, auth } : undefined;
	}

	private async handleSession(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		const secure = isSecure(req) ? '; Secure' : '';
		// Signing in or out changes state: only this server's own page may do it (an Origin is required).
		if (!sameOrigin(req)) {
			res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'forbidden' }));
			return;
		}
		if (req.method === 'DELETE') {
			// The connection token cookies older builds set (the page gets its token from its configuration).
			const tokenCookies = ['/', WORKBENCH_BASE_PATH].map(path => `${CONNECTION_TOKEN_COOKIE}=; Path=${path}; SameSite=Lax; Max-Age=0${secure}`);
			res.writeHead(204, { 'Set-Cookie': [`${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`, ...tokenCookies] }).end();
			return;
		}
		if (req.method !== 'POST') {
			res.writeHead(405, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'method_not_allowed' }));
			return;
		}
		const header = req.headers.authorization ?? '';
		const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
		if (!token || !this.options.authorize(token)) {
			res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized', message: 'This device is not paired with Volt any more.' }));
			return;
		}
		if (!this.available) {
			res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unavailable', message: 'This Volt build does not include the browser workbench.' }));
			return;
		}
		res.writeHead(200, {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			'Set-Cookie': sessionCookie(req, token),
		}).end(JSON.stringify({ path: `${WORKBENCH_BASE_PATH}/` }));
		// Warm the server while the browser follows the link.
		void this.ensureServer().catch(() => undefined);
	}

	/**
	 * `/code/<quality>-<commit>/static/<path>` → the file under the app root. A packaged app keeps
	 * its node modules (the terminal's, the grammars') in an archive Electron reads as a folder.
	 */
	private staticFiles(pathname: string): readonly string[] | 'forbidden' | undefined {
		const match = /^\/code\/[^/]+\/static\/(.+)$/.exec(pathname);
		if (!match) {
			return undefined;
		}
		let relative: string;
		try {
			relative = decodeURIComponent(match[1]);
		} catch {
			return 'forbidden';
		}
		const file = normalize(join(APP_ROOT, relative));
		if (!file.startsWith(APP_ROOT + sep)) {
			return 'forbidden';
		}
		const modules = join(APP_ROOT, 'node_modules') + sep;
		if (this.isBuilt && file.startsWith(modules)) {
			const rest = file.slice(modules.length);
			return [file, join(APP_ROOT, 'node_modules.asar', rest), join(APP_ROOT, 'node_modules.asar.unpacked', rest)];
		}
		return [file];
	}

	/**
	 * `POST /code/static-check` `{ files: [[path under the static folder, kept tag], …] }` →
	 * `{ changed, gone }` (serverStaticCheck.ts). The signed-in page's own question only: it reads
	 * nothing but whether the workbench's own files are still the ones the browser keeps.
	 */
	private async handleStaticCheck(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body)); };
		if (req.method !== 'POST') {
			json(405, { error: 'method_not_allowed' });
			return;
		}
		if (!sameOrigin(req)) {
			json(403, { error: 'forbidden' });
			return;
		}
		const chunks: Buffer[] = [];
		let size = 0;
		try {
			for await (const chunk of req) {
				size += (chunk as Buffer).length;
				if (size > STATIC_CHECK_MAX_BYTES) {
					json(413, { error: 'too_large' });
					return;
				}
				chunks.push(chunk as Buffer);
			}
		} catch {
			return;
		}
		const files = parseStaticCheck(Buffer.concat(chunks).toString('utf8'));
		if (!files) {
			json(400, { error: 'bad_request' });
			return;
		}
		json(200, await checkStaticFiles(files, path => {
			const found = this.staticFiles(`${WORKBENCH_BASE_PATH}/-/static/${path}`);
			return found === 'forbidden' ? undefined : found;
		}));
	}

	/**
	 * A built-in extension's text file the workbench itself reads (`vscode-remote-resource` under the
	 * app's own extensions), served like the static files: compressed. VS Code's server sends them as
	 * they are, so a phone's first launch downloaded the icon theme's 451 KB of JSON. Requests from
	 * another origin (the web worker extension host) still go to VS Code's server, which answers
	 * them with the CORS headers they need.
	 */
	private builtinExtensionFile(url: URL, req: http.IncomingMessage): readonly string[] | undefined {
		const path = url.searchParams.get('path');
		if (!/^\/code\/[^/]+\/vscode-remote-resource$/.test(url.pathname) || req.headers.origin || !path?.startsWith('/')) {
			return undefined;
		}
		const file = normalize(path);
		return file.startsWith(join(APP_ROOT, 'extensions') + sep) && COMPRESSIBLE.has(extname(file)) ? [file] : undefined;
	}

	//#endregion

	//#region The VS Code server

	private ensureConnectionToken(): Promise<string> {
		this.connectionToken ??= (async () => {
			const file = join(this.options.serverDir, 'workbench-token');
			try {
				const existing = (await fs.readFile(file, 'utf8')).trim();
				if (/^[0-9A-Za-z_-]{32,}$/.test(existing)) {
					return existing;
				}
			} catch {
				// first start
			}
			const token = randomBytes(32).toString('base64url');
			await fs.mkdir(this.options.serverDir, { recursive: true });
			await fs.writeFile(file, token, { mode: 0o600 });
			return token;
		})();
		return this.connectionToken;
	}

	/** Started once; a start that failed is tried again on the next request. */
	private ensureServer(): Promise<IServerAPI> {
		if (!this.server) {
			const started = this.startServer();
			started.catch(() => {
				if (this.server === started) {
					this.server = undefined;
				}
			});
			this.server = started;
		}
		return this.server;
	}

	private async startServer(): Promise<IServerAPI> {
		const dataDir = join(this.options.serverDir, 'workbench');
		const args = parseArgs([], serverOptions) as ServerParsedArgs;
		args['server-base-path'] = WORKBENCH_BASE_PATH;
		args['connection-token'] = await this.ensureConnectionToken();
		args['accept-server-license-terms'] = true;
		args['server-data-dir'] = dataDir;
		args['user-data-dir'] = join(dataDir, 'data');
		// The desktop's extensions, so the browser has the same ones and the desktop's sandboxed
		// extensions are found (P6): the folder the app said it uses, else the default one.
		args['extensions-dir'] = desktopExtensionsDir();
		args['builtin-extensions-dir'] = join(APP_ROOT, 'extensions');
		args['telemetry-level'] = 'off';
		if ((await this.desktopSettings())['security.workspace.trust.enabled'] === false) {
			args['disable-workspace-trust'] = true;
		}
		for (const dir of [dataDir, args['user-data-dir'], join(args['user-data-dir'], 'User'), join(args['user-data-dir'], 'Machine'), args['extensions-dir']]) {
			await fs.mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => undefined);
		}
		this.logService.info(`[volt agent server] starting the browser workbench (${this.isBuilt ? 'release' : 'dev'}) under ${WORKBENCH_BASE_PATH}`);
		const { createServer } = await import('../remoteExtensionHostAgentServer.js');
		const embedder: IServerEmbedder = {
			registerChannels: socketServer => this.registerChannels(socketServer),
			webConfiguration: req => this.webConfiguration(req),
			// P2/P6: opted-in extensions run alone in sandboxed hosts, under the same supervisor as this server's other hosts.
			extensionHostSandbox: new ServerExtensionSandbox(() => this.stdio().sandboxedExtensionHosts(), { bootstrapFork: FileAccess.asFileUri('bootstrap-fork').fsPath, home: homedir(), localExtensionDirs: () => [...this.localExtensionsDirs] }, this.logService),
		};
		const server = await createServer(null, args, dataDir, embedder);
		this._register(toDisposable(() => server.dispose()));
		return server;
	}

	/** Processes the workbench windows start, sandboxed or not (sandboxed extension hosts too). */
	private stdio(): WorkbenchStdioService {
		this._stdio ??= this._register(new WorkbenchStdioService(this.logService, this.configurationService, this.options.userDataDir));
		return this._stdio;
	}

	private _stdio: WorkbenchStdioService | undefined;

	private get voiceChat(): VoltVoiceChatService {
		this._voiceChat ??= this.options.voiceChat ?? new VoltVoiceChatService(this.options.resolveEnv, this.logService, join(this.options.userDataDir, 'volt-voice'));
		return this._voiceChat;
	}

	private _voiceChat: VoltVoiceChatService | undefined;

	private machine: IServerMachine | undefined;

	/** Before the server stops: the computer may sleep again. */
	async releaseMachine(): Promise<void> {
		await this.machine?.release();
	}

	/** Simulators and emulators on this computer: the engines the desktop keeps in its main process. */
	private get devices(): ServerVoltDevicesService {
		this._devices ??= new ServerVoltDevicesService(this.options.resolveEnv, this.logService, this.options.userDataDir);
		return this._devices;
	}

	private _devices: ServerVoltDevicesService | undefined;

	/** The agents' visual tools for the pages here: drawn pages, PDFs, films, playgrounds (the desktop's main process has them). */
	private get visuals(): ServerVisuals {
		this._visuals ??= this._register(new ServerVisuals({ execPath: process.execPath, appRoot: APP_ROOT, userDataDir: this.options.userDataDir, log: message => this.logService.info(message) }));
		return this._visuals;
	}

	private _visuals: ServerVisuals | undefined;

	/** Volt's machine-side services, for the workbench windows (the desktop gets them from its main process). */
	private registerChannels(socketServer: SocketServer<RemoteAgentConnectionContext>): void {
		const store = this._register(new DisposableStore());
		const { resolveEnv, git, codeIndex, userDataDir } = this.options;

		// Each window's processes stop when its connection goes, as a desktop window's do when it closes.
		const stdio = this.stdio();
		const owners = new WeakMap<RemoteAgentConnectionContext, string>();
		let nextOwner = 0;
		const ownerOf = (ctx: RemoteAgentConnectionContext) => {
			let owner = owners.get(ctx);
			if (!owner) {
				owner = `workbench:${++nextOwner}`;
				owners.set(ctx, owner);
			}
			return owner;
		};
		store.add(socketServer.onDidRemoveConnection(connection => {
			const owner = owners.get(connection.ctx);
			if (owner) {
				stdio.release(owner);
			}
		}));
		socketServer.registerChannel(VOLT_STDIO_CHANNEL_NAME, stdioChannel(stdio, ownerOf, store, this.options.plugins));

		socketServer.registerChannel(VOLT_GIT_CHANNEL_NAME, ProxyChannel.fromService(git, store));
		if (codeIndex) {
			socketServer.registerChannel(VOLT_CODE_INDEX_CHANNEL_NAME, ProxyChannel.fromService(codeIndex, store));
		}
		socketServer.registerChannel(VOLT_FS_BROWSE_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltFsBrowseService()), store));
		const pullRequests = this.options.pullRequests ?? store.add(new VoltPullRequestService(resolveEnv, this.logService, 'gh', {
			hostSettings: () => this.configurationService.getValue(VOLT_SOURCE_CONTROL_HOSTS_SETTING),
		}));
		socketServer.registerChannel(VOLT_PULL_REQUEST_CHANNEL_NAME, ProxyChannel.fromService(pullRequests, store));
		socketServer.registerChannel(VOLT_TICKET_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltTicketService(resolveEnv, this.logService, {
			// The tracker connections live in the server's own secret storage (the keychain on macOS), never in the browser.
			read: () => this.secretStorageService.get('volt.trackers.connections'),
			write: text => this.secretStorageService.set('volt.trackers.connections', text),
		})), store));
		const usage = this.options.usage ?? new VoltUsageService(resolveEnv, this.logService, join(userDataDir, 'volt-usage'));
		socketServer.registerChannel(VOLT_USAGE_CHANNEL_NAME, ProxyChannel.fromService(usage, store));
		// Voice chat in the browser: the same keys and call transcripts as the desktop (one folder per machine).
		socketServer.registerChannel(VOLT_VOICE_CHAT_CHANNEL_NAME, ProxyChannel.fromService(this.voiceChat, store));
		// Downloaded voices, from the folder the desktop uses (~/.volt/voices): the engine runs here and the page plays what it makes.
		socketServer.registerChannel(VOLT_LOCAL_VOICE_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltLocalVoiceService(nodeLocalVoiceHost(this.logService), this.logService)), store));
		socketServer.registerChannel(VOLT_DEVICES_CHANNEL_NAME, ProxyChannel.fromService(this.devices, store));
		// The same saved Claude accounts as the desktop (one store per machine). Automatic switching
		// stays with the desktop's main process, so two processes never switch at once.
		const accounts = store.add(new VoltAccountsService({ autoSwitch: false }, this.configurationService, this.logService, usage));
		socketServer.registerChannel(VOLT_ACCOUNTS_CHANNEL_NAME, ProxyChannel.fromService(accounts, store));
		socketServer.registerChannel(VOLT_SKILLS_DIRECTORY_CHANNEL_NAME, ProxyChannel.fromService(new VoltSkillsDirectoryService(), store));
		socketServer.registerChannel(VOLT_STORAGE_CHANNEL_NAME, ProxyChannel.fromService(new VoltStorageService(storageLayout(userDataDir), resolveEnv, this.logService, {
			// The desktop app has these open while it runs; only it can clear them.
			chromiumCache: desktopClears,
			codeCache: desktopClears,
			browserCache: desktopClears,
			browserData: desktopClears,
		}), store));
		socketServer.registerChannel(VOLT_EDITOR_IMPORT_CHANNEL_NAME, ProxyChannel.fromService(new VoltEditorImportService(this.logService), store));
		// Volt Client in the browser: requests, live connections and load tests go out from this
		// computer, as they do from the desktop's main process (no CORS, the computer's network).
		socketServer.registerChannel(VOLT_HTTP_TRANSPORT_CHANNEL_NAME, new RequestChannel(new VoltHttpNodeTransport() as unknown as IRequestService));
		socketServer.registerChannel(VOLT_HTTP_STREAMS_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltHttpStreamsService()), store));
		socketServer.registerChannel(VOLT_HTTP_LOAD_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltHttpLoadService()), store));
		// Lid-Closed Mode, desktop computer use and the System meters: the desktop main process's work, on this computer.
		this.machine = registerServerMachine(socketServer, userDataDir, this.logService, store);
		// Who this computer is signed in to getvolt.dev as, for the browser workbench's Settings (no token).
		socketServer.registerChannel(VOLT_COMPUTER_ACCOUNT_CHANNEL_NAME, ProxyChannel.fromService(new VoltComputerAccountService(userDataDir), store));
		// Connected agents: Volt's MCP server for outside agents, on loopback as the desktop app hosts it (which may run beside this server).
		const externalMcp = externalMcpChannel<RemoteAgentConnectionContext>(store.add(new VoltExternalMcpServer(this.logService, { file: join(userDataDir, EXTERNAL_MCP_FILE_NAME), shared: true })), store);
		store.add(socketServer.onDidRemoveConnection(connection => externalMcp.release(connection.ctx)));
		socketServer.registerChannel(VOLT_EXTERNAL_MCP_CHANNEL_NAME, externalMcp.channel);
		// Open in New Window in the browser: each tab's scope, held here as the desktop's main process holds its windows'.
		const tabScopes = store.add(new VoltTabScopes<RemoteAgentConnectionContext>(this.logService));
		socketServer.registerChannel(VOLT_WINDOW_SCOPES_CHANNEL_NAME, tabScopes.channel());
		store.add(socketServer.onDidRemoveConnection(connection => tabScopes.detach(connection.ctx)));
		// The tabs' spans and stalls: exported and logged as the desktop's main process does for its windows.
		socketServer.registerChannel(VOLT_DIAGNOSTICS_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltDiagnosticsServerService({
			applicationName: product.applicationName,
			version: product.version,
			quality: product.quality,
			commit: product.commit,
			log: (level, message) => level === 'warn' ? this.logService.warn(`[volt diagnostics] ${message}`) : this.logService.info(`[volt diagnostics] ${message}`),
		}, this.configurationService)), store));

		// The in-app browser: a browser tab has no `<webview>`, so its pages run in the browser engine
		// (Volt's Electron binary with offscreen pages) and the tab draws them. A window's pages close
		// with its connection.
		const engine = store.add(new BrowserEngineHost({
			execPath: process.execPath,
			execArgs: this.isBuilt ? [] : [APP_ROOT],
			dataDir: join(this.options.serverDir, 'browser-engine'),
			log: message => this.logService.info(message),
		}));
		socketServer.registerChannel(VOLT_BROWSER_CHANNEL_NAME, ProxyChannel.fromService(store.add(new ServerVoltBrowserService(engine, resolveEnv, message => this.logService.info(message))), store));
		const viewOwners = new Map<string, RemoteAgentConnectionContext>();
		store.add(socketServer.onDidRemoveConnection(connection => {
			for (const [viewId, owner] of [...viewOwners]) {
				if (owner === connection.ctx) {
					viewOwners.delete(viewId);
					void engine.destroyView(viewId);
				}
			}
		}));
		socketServer.registerChannel(VOLT_BROWSER_ENGINE_CHANNEL_NAME, browserEngineChannel(engine, viewOwners));

		// The agents' visual tools: pages measured, screenshotted and printed, films drawn, playgrounds kept.
		this.visuals.registerChannels(socketServer, store);
	}

	/**
	 * What the page starts with: the desktop's settings as defaults (theme, fonts, editor), the
	 * agent layout, Volt's product identity, and which paired environment this is, with the device
	 * token the page signed in with (its session cookie), so the agent UI connects without a
	 * second sign-in.
	 */
	private async webConfiguration(req: http.IncomingMessage): Promise<Record<string, unknown>> {
		const settings = await this.desktopSettings();
		const defaults: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(settings)) {
			if (!DESKTOP_ONLY_SETTING_PREFIXES.some(prefix => key.startsWith(prefix))) {
				defaults[key] = value;
			}
		}
		// The agent window: the agent list on the left, the primary side bar on the right.
		defaults['workbench.sideBar.location'] = 'right';
		// Volt Dark, as on the desktop (VS Code's web default is the light theme).
		defaults['workbench.colorTheme'] ??= 'Volt Dark';
		// The desktop's title (a browser's adds the server's address).
		const proxied = proxyPrefix(req);
		defaults['window.title'] ??= '${dirty}${activeEditorShort}${separator}${rootName}${separator}${profileName}${separator}${appName}';
		// The desktop's file icons: its theme's extension is given to the page as a built-in, so the
		// Explorer shows the same icons whatever the page's own extension scan finds. A theme that is
		// nowhere on this computer gives way to Volt's coloured icons rather than to Seti.
		const iconTheme = await this.iconThemes.resolve(settings['workbench.iconTheme'], [join(APP_ROOT, '.build', 'builtInExtensions'), desktopExtensionsDir(), ...this.localExtensionsDirs]);
		if (iconTheme.theme) {
			defaults['workbench.iconTheme'] = iconTheme.theme;
		}
		const authority = pageAuthority(req);
		return {
			...(iconTheme.extensionFolder && authority ? { additionalBuiltinExtensions: [URI.file(iconTheme.extensionFolder).with({ scheme: Schemas.vscodeRemote, authority }).toJSON()] } : {}),
			// VS Code's connection token, given to signed-in pages only (a cookie would clash with other servers on this host).
			connectionToken: await this.ensureConnectionToken(),
			configurationDefaults: defaults,
			// The first frame in the desktop's colors, before the theme loads (no white flash).
			initialColorTheme: initialColorTheme(settings['workbench.colorTheme']),
			productConfiguration: productForWeb(),
			// The desktop's remote button: the icon alone, the computer in its tooltip.
			windowIndicator: { label: '$(remote)', tooltip: `Volt on ${this.options.label}` },
			voltAgentServer: {
				environmentId: this.options.environmentId(),
				// Behind another Volt's machine proxy the page lives under that Volt's `/machine/<id>`: its
				// agent socket goes there too, signed in by the session cookie the proxy adds, so the page
				// is never given this server's device token.
				wsPath: `${proxied ?? ''}/ws`,
				deviceToken: proxied ? VOLT_SESSION_SOCKET_TOKEN : this.signedInToken(req),
				userHome: homedir(),
				// The machine's temp folder: where the agents' captured screens are saved, as on the desktop.
				tmpDir: tmpdir(),
				// The desktop's user data dir: the agent server's log is under it.
				userDataDir: this.options.userDataDir,
				// What the desktop reads from its main process: the title bar's machine name, and the
				// memory and cores Settings > Orchestration sizes agent runs by.
				machine: { name: await computerName(), totalMemMb: totalmem() / (1024 * 1024), cpus: cpus().length || 1, cpuModel: cpus()[0]?.model?.trim(), platform: process.platform, arch: process.arch },
			},
		};
	}

	private async desktopSettings(): Promise<Record<string, unknown>> {
		try {
			const parsed = parseJsonc(await fs.readFile(join(this.options.userDataDir, 'User', 'settings.json'), 'utf8'));
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}

	//#endregion
}

/** The name the computer goes by (the Mac's Sharing name), as the desktop's main process reads it. */
async function computerName(): Promise<string> {
	if (process.platform === 'darwin') {
		try {
			const { stdout } = await promisify(execFile)('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 2000 });
			if (stdout.trim()) {
				return stdout.trim();
			}
		} catch {
			// The host name below.
		}
	}
	return (process.env['COMPUTERNAME'] || hostname()).trim();
}

const desktopClears = () => Promise.reject(new Error('The Volt desktop app clears this (it is open while Volt runs). Use Settings > Storage there.'));

/**
 * The desktop's folders, for Settings > Storage. The log folder in use is the newest one (the
 * desktop's current session); it is read each time, since the desktop may have restarted since.
 */
function storageLayout(userDataDir: string): IVoltStorageLayout {
	const logs = join(userDataDir, 'logs');
	return {
		userDataPath: userDataDir,
		userRoamingPath: join(userDataDir, 'User'),
		get logsSessionPath() {
			try {
				const sessions = readdirSync(logs, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
				return join(logs, sessions.at(-1) ?? '');
			} catch {
				return logs;
			}
		},
		worktreesRoot: join(homedir(), '.volt', 'worktrees'),
		commit: product.commit,
	};
}

/** {@link VoltStdioService} for workbench windows: what a window started stops with it. */
class WorkbenchStdioService extends VoltStdioService {
	release(owner: string): void {
		this.killOwnedBy(owner);
	}
}

/**
 * As the desktop's channel: `spawn` and `exec` record the window, and output goes only to it. T2
 * plugin calls go to `plugins` (the agent server's stdio service) when given.
 */
/** The engine's pages for the workbench windows: a window reaches only the pages it opened. */
export function browserEngineChannel(engine: BrowserEngineHost, owners: Map<string, RemoteAgentConnectionContext>): IServerChannel<RemoteAgentConnectionContext> {
	const own = (ctx: RemoteAgentConnectionContext, viewId: unknown): string => {
		if (typeof viewId !== 'string' || owners.get(viewId) !== ctx) {
			throw new Error('That browser page is not this window\'s.');
		}
		return viewId;
	};
	return {
		async call<T>(ctx: RemoteAgentConnectionContext, command: string, arg?: unknown): Promise<T> {
			const args = Array.isArray(arg) ? arg : [];
			switch (command) {
				case 'status': return await engine.status() as T;
				case 'createView': {
					const viewId = args[0];
					if (typeof viewId !== 'string' || !/^[\w-]{8,64}$/.test(viewId) || owners.has(viewId)) {
						throw new Error('Bad browser page id.');
					}
					owners.set(viewId, ctx);
					try {
						return await engine.createView(viewId, args[1] as IBrowserEngineViewOptions) as T;
					} catch (err) {
						owners.delete(viewId);
						throw err;
					}
				}
				case 'destroyView': {
					const viewId = own(ctx, args[0]);
					owners.delete(viewId);
					return await engine.destroyView(viewId) as T;
				}
				case 'callView': return await engine.callView(own(ctx, args[0]), String(args[1]), Array.isArray(args[2]) ? args[2] : []) as T;
			}
			throw new Error(`Unknown browser engine call ${command}.`);
		},
		listen<T>(ctx: RemoteAgentConnectionContext, event: string, arg?: unknown): Event<T> {
			if (event !== 'onViewEvent' || typeof arg !== 'string' || !/^[\w-]{8,64}$/.test(arg)) {
				throw new Error(`Unknown browser engine event ${event}.`);
			}
			// Listening comes before creating (so no event is missed): the id is this window's from here on.
			const owner = owners.get(arg);
			if (owner && owner !== ctx) {
				throw new Error('That browser page is not this window\'s.');
			}
			return engine.onViewEvent(arg) as Event<unknown> as Event<T>;
		},
	};
}

export function stdioChannel(service: VoltStdioService, ownerOf: (ctx: RemoteAgentConnectionContext) => string, store: DisposableStore, plugins?: VoltStdioService): IServerChannel<RemoteAgentConnectionContext> {
	const proxied = ProxyChannel.fromService(service, store);
	const pluginsProxied = plugins ? ProxyChannel.fromService(plugins, store) : undefined;
	return {
		call<T>(ctx: RemoteAgentConnectionContext, command: string, arg?: unknown, token?: CancellationToken): Promise<T> {
			if (pluginsProxied && PLUGIN_COMMANDS.has(command)) {
				return pluginsProxied.call<T>(ctx, command, arg, token);
			}
			if (command === 'spawn') {
				return service.spawnFor(ownerOf(ctx), (arg as [IVoltStdioSpawnOptions])[0]) as Promise<unknown> as Promise<T>;
			}
			if (command === 'exec') {
				return service.execFor(ownerOf(ctx), (arg as [IVoltExecRequest])[0]) as Promise<unknown> as Promise<T>;
			}
			if (command === 'spawnSandboxedMcp') {
				return service.spawnSandboxedMcpFor(ownerOf(ctx), (arg as [IVoltSandboxedMcpRequest])[0]) as Promise<unknown> as Promise<T>;
			}
			if ((command === 'approveSandboxDenial' || command === 'refuseSandboxDenial') && service.ownerOf((arg as [string])[0]) !== ownerOf(ctx)) {
				// A client answers only its own agents' denials.
				return Promise.resolve((command === 'approveSandboxDenial' ? { ok: false, epoch: 0, reason: 'not this client\'s agent' } : false) as T);
			}
			return proxied.call<T>(ctx, command, arg, token);
		},
		listen<T>(ctx: RemoteAgentConnectionContext, event: string, arg?: unknown): Event<T> {
			if (event === 'onData') {
				return Event.filter(service.onData, e => service.ownerOf(e.id) === ownerOf(ctx)) as Event<unknown> as Event<T>;
			}
			if (event === 'onExit') {
				return Event.filter(service.onExit, e => service.ownerOf(e.id) === ownerOf(ctx)) as Event<unknown> as Event<T>;
			}
			if (pluginsProxied && event === 'onDidChangePlugins') {
				return pluginsProxied.listen<T>(ctx, event, arg);
			}
			return proxied.listen<T>(ctx, event, arg);
		},
	};
}

/** Volt Dark's or Volt Light's chrome, by the desktop's theme. */
function initialColorTheme(theme: unknown): { readonly themeType: 'dark' | 'light'; readonly colors: Record<string, string> } {
	const light = typeof theme === 'string' && /light/i.test(theme);
	const [background, chrome, foreground] = light ? ['#FCFCFC', '#F3F3F3', '#141414'] : ['#181818', '#141414', '#F0F0F0'];
	return {
		themeType: light ? 'light' : 'dark',
		colors: {
			'editor.background': background,
			'editor.foreground': foreground,
			'foreground': foreground,
			'titleBar.activeBackground': chrome,
			'activityBar.background': chrome,
			'sideBar.background': chrome,
			'statusBar.background': chrome,
			'panel.background': chrome,
			'editorGroupHeader.tabsBackground': chrome,
		},
	};
}

/** The product the page shows (name, icons, data folder), not the server's dev defaults. */
function productForWeb(): Record<string, unknown> {
	const keys = ['nameShort', 'nameLong', 'applicationName', 'dataFolderName', 'urlProtocol', 'version', 'commit', 'quality', 'date', 'licenseUrl', 'reportIssueUrl', 'documentationUrl', 'extensionsGallery', 'linkProtectionTrustedDomains'] as const;
	const result: Record<string, unknown> = {};
	for (const key of keys) {
		const value = (product as unknown as Record<string, unknown>)[key];
		if (value !== undefined) {
			result[key] = value;
		}
	}
	return result;
}

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
	const header = req.headers.cookie;
	if (!header) {
		return undefined;
	}
	for (const part of header.split(';')) {
		const index = part.indexOf('=');
		if (index > 0 && part.slice(0, index).trim() === name) {
			const value = part.slice(index + 1).trim();
			try {
				return decodeURIComponent(value);
			} catch {
				return value;
			}
		}
	}
	return undefined;
}

/** The cookie header with exactly one `name` cookie, set to `value`. */
function withCookie(header: string | undefined, name: string, value: string): string {
	const others = (header ?? '').split(';').map(part => part.trim()).filter(part => part && !part.startsWith(`${name}=`));
	return [...others, `${name}=${value}`].join('; ');
}

/** Over TLS here (the network listener), or behind a tunnel that terminates HTTPS. */
/** `/machine/<id>` when the request came through another Volt's machine proxy (cloudMachineProxy.ts). */
/** The desktop's extensions folder: the one the app said it uses, else the default one. */
function desktopExtensionsDir(): string {
	return process.env[VOLT_DESKTOP_EXTENSIONS_DIR_ENV] || join(homedir(), product.dataFolderName, 'extensions');
}

/** The remote authority the page is given for this request (as webClientServer.ts works it out). */
function pageAuthority(req: http.IncomingMessage): string | undefined {
	const first = (name: string) => {
		const value = req.headers[name];
		return Array.isArray(value) ? value[0] : value;
	};
	const host = first('x-original-host') || first('x-forwarded-host') || req.headers.host;
	const port = first('x-forwarded-port');
	if (!host || !port) {
		return host;
	}
	const colon = host.indexOf(':');
	return `${colon === -1 ? host : host.substring(0, colon)}:${port}`;
}

function proxyPrefix(req: http.IncomingMessage): string | undefined {
	const header = req.headers[VOLT_MACHINE_PROXY_PREFIX_HEADER.toLowerCase()];
	const value = Array.isArray(header) ? header[0] : header;
	const id = machineIdOfProxyPath(value);
	return id && value === `${VOLT_MACHINE_PROXY_PATH}/${id}${WORKBENCH_BASE_PATH}` ? `${VOLT_MACHINE_PROXY_PATH}/${id}` : undefined;
}

function isSecure(req: http.IncomingMessage): boolean {
	return !!(req.socket as Socket & { encrypted?: boolean }).encrypted || req.headers['x-forwarded-proto'] === 'https';
}

function sessionCookie(req: http.IncomingMessage, token: string): string {
	return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}${isSecure(req) ? '; Secure' : ''}`;
}

/**
 * Requests from another site's page (which would carry the cookies) are refused, and so are
 * requests with no Origin at all: browsers always send one on these routes, other programs don't,
 * and a missing Origin is never taken for this server's own page.
 */
function sameOrigin(req: http.IncomingMessage): boolean {
	const origin = req.headers.origin;
	if (!origin) {
		return false;
	}
	try {
		return new URL(origin).host === req.headers.host;
	} catch {
		return false;
	}
}
