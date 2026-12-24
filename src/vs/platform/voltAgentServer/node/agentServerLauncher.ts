/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile, spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as http from 'http';
import { homedir, networkInterfaces } from 'os';
import { dirname, join, sep } from '../../../base/common/path.js';
import { IAgentServerRuntimeInfo, IVoltExtensionHostTicket, IVoltLocalLink, VOLT_DESKTOP_EXTENSIONS_DIR_ENV, VOLT_EXTHOST_TICKET_PATH, VOLT_LOCAL_LINK_PATH, VOLT_SANDBOX_WORKLOADS_PATH } from '../common/protocol.js';
import type { ISandboxWorkloadInfo } from '../../voltSandbox/common/sandboxWorkloads.js';
import { IVoltAgentServerEndpoint } from '../common/agentServerService.js';
import { childEnvFromHost } from '../../voltHelpers/common/childEnv.js';
import { agentServerPaths, IAgentServerPaths, isProcessAlive, readAgentServerRuntime, readAgentServerToken } from './agentServerFiles.js';
import { installLaunchdJob, restartLaunchdJob, uninstallLaunchdJob } from './launchd.js';
import { nodeHelperHeapFlags } from '../../../base/node/voltNodeHelperHeap.js';

const START_TIMEOUT_MS = 30_000;
/** A Bun server listens in well under a second; one that has not after this falls back to Node. */
const BUN_START_TIMEOUT_MS = 10_000;
const START_POLL_MS = 20;
const STOP_TIMEOUT_MS = 5_000;
/** How long a server that is alive but does not answer gets before it counts as stuck. */
const UNRESPONSIVE_GRACE_MS = 20_000;

/** The address phones reach this Mac at: the first private IPv4 address on a real interface. */
export function localNetworkAddress(): string | undefined {
	const candidates: string[] = [];
	for (const [name, addresses] of Object.entries(networkInterfaces())) {
		for (const address of addresses ?? []) {
			if (address.family === 'IPv4' && !address.internal && !/^(utun|bridge|awdl|llw|vmnet|docker)/.test(name)) {
				candidates.push(address.address);
			}
		}
	}
	return candidates.find(ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) ?? candidates[0];
}

/**
 * The server's command line. `--disable-sigusr1` keeps SIGUSR1 from opening an inspector, which any
 * same-user process could otherwise send to take over the server (B-19, HOST-SIG-1; verified on
 * Electron 37's Node 22.19 under `ELECTRON_RUN_AS_NODE`). A build from sources keeps the signal
 * for debugging when `VOLT_AGENT_SERVER_INSPECT=1` is set. `--expose-gc` lets the server collect its
 * heap once it goes quiet (see ServerMemoryReducer). The young generation is capped while chats stream
 * (see nodeHelperHeapFlags).
 */
export function agentServerProgram(electronPath: string, entry: string, userDataDir: string, network: boolean, env: NodeJS.ProcessEnv = process.env): string[] {
	const debuggable = !!env['VSCODE_DEV'] && env['VOLT_AGENT_SERVER_INSPECT'] === '1';
	const program = [electronPath, ...(debuggable ? [] : ['--disable-sigusr1']), '--expose-gc', ...nodeHelperHeapFlags(), entry, '--user-data-dir', userDataDir];
	if (network) {
		program.push('--host', '0.0.0.0');
	}
	return program;
}

/** The Bun AOT build of the server (build/volt/bun/buildAgentServer.mjs), next to its JS entry in `out/`. */
export const BUN_AGENT_SERVER_NAME = process.platform === 'win32' ? 'volt-agent-server.exe' : 'volt-agent-server';

/**
 * Whether to run the Bun executable: `VOLT_AGENT_SERVER_RUNTIME=bun|node` decides; otherwise a
 * packaged build uses it when it ships one. A build from sources needs `bun`: its server restarts on
 * changed `out/` files (restartWhenStale), which a compiled executable would not pick up.
 */
export function wantsBunAgentServer(hasExecutable: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
	const forced = env['VOLT_AGENT_SERVER_RUNTIME'];
	if (forced === 'bun' || forced === 'node') {
		return forced === 'bun' && hasExecutable;
	}
	return hasExecutable && !env['VSCODE_DEV'];
}

/**
 * The Bun executable's command line. It needs none of the Node flags: Bun has no SIGUSR1 inspector,
 * collects its heap with `Bun.gc` (see ServerMemoryReducer), and JavaScriptCore sizes its own heap.
 */
export function bunAgentServerProgram(executable: string, userDataDir: string, network: boolean): string[] {
	const program = [executable, '--user-data-dir', userDataDir];
	if (network) {
		program.push('--host', '0.0.0.0');
	}
	return program;
}

export interface IAgentServerLauncherOptions {
	readonly userDataDir: string;
	/** The Volt build the server code is loaded from (holds `out/volt-agent-server-main.js`). */
	readonly appRoot: string;
	/** An Electron binary of the app's version, run as Node so native modules match. */
	readonly electronPath: string;
	/** The build's commit (packaged builds): a server from another build is replaced. */
	readonly commit?: string;
	/**
	 * The desktop's extensions folder (`--extensions-dir`): the server finds the extensions it runs
	 * in sandboxed hosts (P6) and serves the browser there, so both see the same installs.
	 */
	readonly extensionsDir?: string;
	readonly log: (message: string) => void;
}

/**
 * Starts, finds and restarts one profile's agent server. Volt's main process and the standalone
 * Volt Agents app both use it, so either one can bring the server up and the other reuses it.
 */
export class AgentServerLauncher {

	readonly paths: IAgentServerPaths;
	private starting: Promise<IVoltAgentServerEndpoint> | undefined;
	/** The Bun executable did not come up once: this app runs the Node server from then on. */
	private bunFailed = false;

	constructor(private readonly options: IAgentServerLauncherOptions) {
		this.paths = agentServerPaths(options.userDataDir);
	}

	private get appRoot(): string {
		return this.options.appRoot;
	}

	private get entry(): string {
		return join(this.appRoot, 'out', 'volt-agent-server-main.js');
	}

	ensureRunning(): Promise<IVoltAgentServerEndpoint> {
		this.starting ??= this.doEnsure().finally(() => this.starting = undefined);
		return this.starting;
	}

	private async doEnsure(): Promise<IVoltAgentServerEndpoint> {
		let running = await this.healthy();
		if (!running) {
			running = await this.settleUnresponsive();
		}
		const network = await this.networkAccess();
		const sameBuild = !!running && running.appRoot === this.appRoot && (running.commit ?? undefined) === (this.options.commit ?? undefined);
		if (running && sameBuild && (running.host !== '127.0.0.1') === network) {
			return this.endpoint(running);
		}
		if (running) {
			// One server per profile: two would both write the chats' history.
			this.options.log(`[volt agent server] the running server (pid ${running.pid}) is from ${running.appRoot}${running.commit ? ` at ${running.commit}` : ''}; replacing it with this build's`);
			await this.stopProcess(running.pid);
		}
		const before = running?.pid;
		await this.start();
		return this.endpoint(await this.waitForStartOrNode(before));
	}

	async restart(): Promise<IVoltAgentServerEndpoint> {
		const before = (await readAgentServerRuntime(this.paths))?.pid;
		if (this.useLaunchd() && !await this.bunExecutable()) {
			await restartLaunchdJob(this.paths.label).catch(() => this.start());
		} else {
			if (before) {
				await this.stopProcess(before);
			}
			await this.start();
		}
		return this.endpoint(await this.waitForStartOrNode(before));
	}

	/** The Bun executable, when this start should use it. */
	private async bunExecutable(): Promise<string | undefined> {
		if (this.bunFailed) {
			return undefined;
		}
		const executable = join(this.appRoot, 'out', BUN_AGENT_SERVER_NAME);
		const exists = await fs.access(executable).then(() => true, () => false);
		return wantsBunAgentServer(exists) ? executable : undefined;
	}

	/**
	 * {@link waitForStart}, and when a Bun server does not come up, the Node server instead: the
	 * Bun build is a faster, smaller copy of the same code, never the only way to get chats.
	 */
	private async waitForStartOrNode(previousPid: number | undefined): Promise<IAgentServerRuntimeInfo> {
		const bun = !!await this.bunExecutable();
		try {
			return await this.waitForStart(previousPid, bun ? BUN_START_TIMEOUT_MS : START_TIMEOUT_MS);
		} catch (err) {
			if (!bun) {
				throw err;
			}
			this.options.log(`[volt agent server] the Bun server did not start; starting the Node server (see ${this.paths.logFile})`);
			this.bunFailed = true;
			const stuck = await readAgentServerRuntime(this.paths);
			if (stuck && stuck.pid !== previousPid) {
				await this.stopProcess(stuck.pid);
			}
			await this.start();
			return this.waitForStart(previousPid);
		}
	}

	/** Asks a server to stop (it flushes its history first), then makes sure it is gone. */
	private async stopProcess(pid: number): Promise<void> {
		if (!isProcessAlive(pid)) {
			return;
		}
		try {
			process.kill(pid, 'SIGTERM');
		} catch {
			return;
		}
		const deadline = Date.now() + STOP_TIMEOUT_MS;
		while (Date.now() < deadline && isProcessAlive(pid)) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		if (isProcessAlive(pid)) {
			try {
				process.kill(pid, 'SIGKILL');
			} catch {
				// gone meanwhile
			}
		}
	}

	async stop(): Promise<void> {
		if (this.useLaunchd()) {
			await uninstallLaunchdJob(this.paths.label);
		}
		const info = await readAgentServerRuntime(this.paths);
		if (info && isProcessAlive(info.pid)) {
			process.kill(info.pid, 'SIGTERM');
		}
	}

	async setNetworkAccess(enabled: boolean): Promise<IVoltAgentServerEndpoint> {
		await fs.mkdir(this.paths.dir, { recursive: true });
		await fs.writeFile(this.networkFile, JSON.stringify({ network: enabled }), { mode: 0o600 });
		return this.restart();
	}

	/** The endpoint of the server that is up now, without starting one. */
	async current(): Promise<IVoltAgentServerEndpoint | undefined> {
		const running = await this.healthy();
		return running ? this.endpoint(running) : undefined;
	}

	private get networkFile(): string {
		return join(this.paths.dir, 'network.json');
	}

	/** Whether the user let phones on the network reach the server (off until they pair one). */
	private async networkAccess(): Promise<boolean> {
		try {
			return JSON.parse(await fs.readFile(this.networkFile, 'utf8')).network === true;
		} catch {
			return false;
		}
	}

	private async start(): Promise<void> {
		const network = await this.networkAccess();
		const bun = await this.bunExecutable();
		const program = bun ? bunAgentServerProgram(bun, this.paths.userDataDir, network) : agentServerProgram(this.options.electronPath, this.entry, this.paths.userDataDir, network);
		// The compile cache halves a warm start (the server strips it from what it runs, see agentServerMain).
		const env: Record<string, string> = bun
			// The Bun server forks its helpers on this Electron as Node and reads `out/` (see volt-agent-server-main).
			? { HOME: process.env.HOME ?? '', VOLT_NODE_RUNTIME: this.options.electronPath, VOLT_AGENT_SERVER_OUT: join(this.appRoot, 'out') }
			: { ELECTRON_RUN_AS_NODE: '1', HOME: process.env.HOME ?? '', NODE_COMPILE_CACHE: this.paths.compileCacheDir };
		if (bun) {
			this.options.log(`[volt agent server] running the Bun build ${bun}`);
		}
		if (process.env['VSCODE_DEV']) {
			env['VSCODE_DEV'] = '1';
			env['NODE_ENV'] = 'development';
		}
		if (this.options.extensionsDir) {
			env[VOLT_DESKTOP_EXTENSIONS_DIR_ENV] = this.options.extensionsDir;
		}
		if (process.env['VOLT_AGENT_SERVER_LOG']) {
			env['VOLT_AGENT_SERVER_LOG'] = process.env['VOLT_AGENT_SERVER_LOG'];
		}
		if (this.useLaunchd()) {
			if (!bun) {
				this.options.log(`[volt agent server] starting ${this.paths.label} with launchd`);
				await installLaunchdJob({ label: this.paths.label, program, env, workingDirectory: this.appRoot, logFile: this.paths.logFile });
				return;
			}
			// macOS privacy control (TCC) answers for a launchd job's program: the Bun executable is not
			// Volt.app, has no Desktop/Documents access, and nothing can ask the user for it, so every
			// read of a project there by the server or its helpers would hang. Started by the app, the
			// server is Volt's, like a build from a protected folder (below). An older job of the Node
			// server goes first, or launchd would bring that one back next to this one.
			await uninstallLaunchdJob(this.paths.label).catch(() => undefined);
		}
		// Its own process group: quitting the app that started it does not stop it.
		this.options.log(`[volt agent server] starting ${this.paths.label} as a detached process`);
		await fs.mkdir(dirname(this.paths.logFile), { recursive: true });
		const log = await fs.open(this.paths.logFile, 'a');
		// The app's own environment minus its plumbing and secrets: the main process's IPC socket
		// (`VSCODE_IPC_HOOK`) must not reach the server or anything it starts (B-38).
		const child = spawn(program[0], program.slice(1), { env: { ...childEnvFromHost(process.env), ...env }, cwd: this.appRoot, detached: true, stdio: ['ignore', log.fd, log.fd] });
		child.unref();
		await log.close();
	}

	/**
	 * launchd keeps the server alive across crashes and logins. A launchd job is its own app to
	 * macOS privacy control, so when Volt runs from a protected folder (a dev checkout on the
	 * Desktop) the job could not read its own code without a prompt; Volt then starts the server
	 * itself, and it inherits Volt's access. `VOLT_AGENT_SERVER_LAUNCHD=1|0` overrides.
	 */
	private useLaunchd(): boolean {
		const forced = process.env['VOLT_AGENT_SERVER_LAUNCHD'];
		if (forced === '1' || forced === '0') {
			return forced === '1' && process.platform === 'darwin';
		}
		if (process.platform !== 'darwin') {
			return false;
		}
		const home = homedir();
		const protectedRoots = ['Desktop', 'Documents', 'Downloads', join('Library', 'Mobile Documents')].map(folder => join(home, folder) + sep);
		return !protectedRoots.some(root => (this.appRoot + sep).startsWith(root));
	}

	/**
	 * A server process that is alive but does not answer must not get a second server next to it:
	 * both would run the same chats and write the same history. It may be suspended (the Mac is
	 * waking up, a debugger, `kill -STOP`) or busy; wait for it. A suspended one is left alone (the
	 * caller retries later); one that stays stuck while running is killed, so a new one can start.
	 */
	private async settleUnresponsive(): Promise<IAgentServerRuntimeInfo | undefined> {
		const info = await readAgentServerRuntime(this.paths);
		if (!info || !isProcessAlive(info.pid)) {
			return undefined;
		}
		const deadline = Date.now() + UNRESPONSIVE_GRACE_MS;
		while (Date.now() < deadline) {
			await new Promise(resolve => setTimeout(resolve, 500));
			if (!isProcessAlive(info.pid)) {
				return undefined;
			}
			const answering = await this.healthy();
			if (answering) {
				return answering;
			}
		}
		if (await isProcessSuspended(info.pid)) {
			this.options.log(`[volt agent server] the server (pid ${info.pid}) is suspended; waiting for it instead of starting another`);
			throw new Error(`The Volt agent server (pid ${info.pid}) is suspended.`);
		}
		this.options.log(`[volt agent server] the server (pid ${info.pid}) has not answered for ${UNRESPONSIVE_GRACE_MS / 1000}s; replacing it`);
		try {
			process.kill(info.pid, 'SIGKILL');
		} catch {
			// gone meanwhile
		}
		return undefined;
	}

	/** The server described by runtime.json, if it is alive and answers with our token. */
	private async healthy(): Promise<IAgentServerRuntimeInfo | undefined> {
		const [info, token] = await Promise.all([readAgentServerRuntime(this.paths), readAgentServerToken(this.paths)]);
		if (!info || !token || !isProcessAlive(info.pid)) {
			return undefined;
		}
		return await this.probe(info, token) ? info : undefined;
	}

	private probe(info: IAgentServerRuntimeInfo, token: string): Promise<boolean> {
		return new Promise(resolve => {
			// `port` is plain HTTP on loopback whatever else the server listens on (network devices use `tlsPort`).
			const req = http.get({ host: info.host === 'localhost' ? 'localhost' : '127.0.0.1', port: info.port, path: '/health', headers: { Authorization: `Bearer ${token}` }, timeout: 2_000 }, res => {
				res.resume();
				resolve(res.statusCode === 200);
			});
			req.on('error', () => resolve(false));
			req.on('timeout', () => {
				req.destroy();
				resolve(false);
			});
		});
	}

	private async waitForStart(previousPid: number | undefined, timeoutMs = START_TIMEOUT_MS): Promise<IAgentServerRuntimeInfo> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const info = await this.healthy();
			if (info && info.pid !== previousPid && info.appRoot === this.appRoot && (info.commit ?? undefined) === (this.options.commit ?? undefined)) {
				return info;
			}
			// A start takes a few hundred ms; a coarse poll added up to its own period to every cold start.
			await new Promise(resolve => setTimeout(resolve, START_POLL_MS));
		}
		throw new Error(`The Volt agent server did not start. See ${this.paths.logFile}.`);
	}

	private async endpoint(info: IAgentServerRuntimeInfo): Promise<IVoltAgentServerEndpoint> {
		const token = await readAgentServerToken(this.paths);
		if (!token) {
			throw new Error('The Volt agent server has no token.');
		}
		const network = info.host !== '127.0.0.1';
		const host = network ? '127.0.0.1' : info.host;
		return {
			url: `ws://${host}:${info.port}/ws`,
			token,
			port: info.port,
			pid: info.pid,
			// No token in it: a browser signs in with a one-time link ({@link createLocalWebLink}) or a pairing code.
			webUrl: `http://${host}:${info.port}/`,
			network,
		};
	}

	/**
	 * P6: a one-time ticket the desktop's sandboxed extension host connects to the workbench server
	 * with, plus where to connect. Made with the server's own token over loopback, like a sign-in link.
	 */
	async createExtensionHostTicket(extensionsDir?: string): Promise<IVoltExtensionHostTicket & { readonly port: number }> {
		const info = await this.ensureRunning().then(() => this.healthy());
		const token = await readAgentServerToken(this.paths);
		if (!info || !token) {
			throw new Error('The Volt agent server is not running.');
		}
		const host = info.host === 'localhost' ? 'localhost' : '127.0.0.1';
		// The app's own extension folder: an extension installed the normal way is found there (P6).
		const body = extensionsDir ? JSON.stringify({ extensionsDir }) : '';
		const ticket = await new Promise<IVoltExtensionHostTicket>((resolve, reject) => {
			const req = http.request(`http://${host}:${info.port}${VOLT_EXTHOST_TICKET_PATH}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) }, timeout: 5_000 }, res => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', chunk => body += chunk);
				res.on('end', () => {
					try {
						const parsed = JSON.parse(body) as Partial<IVoltExtensionHostTicket>;
						if (res.statusCode === 200 && typeof parsed.ticket === 'string' && typeof parsed.connectionToken === 'string' && typeof parsed.globalStorageHome === 'string') {
							resolve({ ticket: parsed.ticket, connectionToken: parsed.connectionToken, globalStorageHome: parsed.globalStorageHome, expiresAt: Number(parsed.expiresAt) });
							return;
						}
					} catch {
						// below
					}
					reject(new Error(res.statusCode === 404 ? 'This Volt agent server can\'t run sandboxed extensions (it is older, or has no workbench).' : `The Volt agent server refused an extension host ticket (${res.statusCode}).`));
				});
			});
			req.on('error', reject);
			req.on('timeout', () => req.destroy(new Error('The Volt agent server did not answer.')));
			req.end(body);
		});
		return { ...ticket, port: info.port };
	}

	/** The running server's sandboxed hosts (P6). Never starts it: none when it isn't running or can't say. */
	async sandboxWorkloads(): Promise<readonly ISandboxWorkloadInfo[]> {
		const body = await this.askRunning('GET', VOLT_SANDBOX_WORKLOADS_PATH) as { workloads?: unknown } | undefined;
		return Array.isArray(body?.workloads) ? body.workloads as ISandboxWorkloadInfo[] : [];
	}

	async stopSandboxWorkload(id: string): Promise<boolean> {
		const body = await this.askRunning('POST', `${VOLT_SANDBOX_WORKLOADS_PATH}/stop?id=${encodeURIComponent(id)}`) as { stopped?: unknown } | undefined;
		return body?.stopped === true;
	}

	/** One JSON request to the server with its own token, only when it already runs; undefined on any failure. */
	private async askRunning(method: 'GET' | 'POST', path: string): Promise<unknown> {
		const info = await this.healthy();
		const token = info && await readAgentServerToken(this.paths);
		if (!info || !token) {
			return undefined;
		}
		const host = info.host === 'localhost' ? 'localhost' : '127.0.0.1';
		return new Promise(resolve => {
			const req = http.request(`http://${host}:${info.port}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Length': '0' }, timeout: 5_000 }, res => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', chunk => body += chunk);
				res.on('end', () => {
					try {
						resolve(res.statusCode === 200 ? JSON.parse(body) : undefined);
					} catch {
						resolve(undefined);
					}
				});
			});
			req.on('error', () => resolve(undefined));
			req.on('timeout', () => req.destroy());
			req.end();
		});
	}

	/**
	 * A link that signs this computer's browser in once: `http://127.0.0.1:<port><path>#local=<nonce>`.
	 * The nonce is single use and valid for a minute, and only a holder of the server's own token
	 * (this app, `npx volt-run`) can make one. A server from before nonces gets the plain address.
	 */
	async createLocalWebLink(path = '/'): Promise<string> {
		const info = await this.ensureRunning().then(() => this.healthy());
		const token = await readAgentServerToken(this.paths);
		if (!info || !token) {
			throw new Error('The Volt agent server is not running.');
		}
		const base = `http://${info.host === 'localhost' ? 'localhost' : '127.0.0.1'}:${info.port}`;
		const link = await new Promise<IVoltLocalLink | undefined>((resolve, reject) => {
			const req = http.request(`${base}${VOLT_LOCAL_LINK_PATH}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Length': '0' }, timeout: 5_000 }, res => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', chunk => body += chunk);
				res.on('end', () => {
					if (res.statusCode === 404) {
						resolve(undefined);
						return;
					}
					try {
						const parsed = JSON.parse(body) as Partial<IVoltLocalLink>;
						if (res.statusCode === 200 && typeof parsed.nonce === 'string') {
							resolve({ nonce: parsed.nonce, expiresAt: Number(parsed.expiresAt) });
							return;
						}
					} catch {
						// below
					}
					reject(new Error(`The Volt agent server refused a sign-in link (${res.statusCode}).`));
				});
			});
			req.on('error', reject);
			req.on('timeout', () => req.destroy(new Error('The Volt agent server did not answer.')));
			req.end();
		});
		return link ? `${base}${path}#local=${link.nonce}` : `${base}${path}`;
	}
}

/** Whether the process is stopped (`T` in ps: SIGSTOP, a debugger), not merely slow. */
function isProcessSuspended(pid: number): Promise<boolean> {
	if (process.platform === 'win32') {
		return Promise.resolve(false);
	}
	return new Promise(resolve => execFile('ps', ['-o', 'stat=', '-p', String(pid)], (err, stdout) => resolve(!err && stdout.trim().startsWith('T'))));
}
