/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Volt Link on this computer: its link identity, and one `volt-link connect` child per cloud
// machine. A child holds the end-to-end encrypted connection to the machine and opens listeners on
// this computer's loopback for the machine's Volt server, its sshd and single ports. Nothing here
// reads, prints or passes a key: the sidecar keeps this computer's key in its own folder (0700),
// and a machine's key exists here only for the moment its endpoint id is derived.

import { ChildProcess, spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { isLinkEndpointId, linkRelays, linkTicket } from '../common/cloudConnect.js';

const LOOPBACK = '127.0.0.1';

/** What the machine's sidecar serves: its Volt server, its sshd, or one loopback port. */
export type CloudLinkTarget = 'volt' | 'ssh' | `port:${number}`;

/** One line of a `volt-link` child's output, as far as this computer uses it. */
export type CloudLinkEvent =
	| { readonly event: 'ready'; readonly id: string }
	| { readonly event: 'listening'; readonly target: string; readonly host: string; readonly port: number }
	| { readonly event: 'path'; readonly path: 'direct' | 'relay'; readonly rttMs?: number }
	| { readonly event: 'closed'; readonly reason: string }
	| { readonly event: 'error'; readonly message: string };

/**
 * A line of the sidecar's stdout as an event, or undefined for anything else (another event, a
 * line that is not JSON, a listener that is not on loopback).
 */
export function parseLinkEvent(line: string): CloudLinkEvent | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (typeof value !== 'object' || value === null) {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const text = (key: string) => typeof record[key] === 'string' ? record[key] as string : undefined;
	switch (record['event']) {
		case 'ready': {
			const id = text('id');
			return id && isLinkEndpointId(id) ? { event: 'ready', id } : undefined;
		}
		case 'listening': {
			const target = text('target');
			const host = text('host');
			const port = record['port'];
			// Only loopback listeners are ever used: a forward must not be reachable from the network.
			if (!target || !/^(?:volt|ssh|port:\d{1,5})$/.test(target) || (host !== LOOPBACK && host !== 'localhost' && host !== '::1') || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
				return undefined;
			}
			return { event: 'listening', target, host, port };
		}
		case 'path': {
			const path = record['path'];
			if (path !== 'direct' && path !== 'relay') {
				return undefined;
			}
			const rttMs = record['rttMs'];
			return { event: 'path', path, ...(typeof rttMs === 'number' && Number.isFinite(rttMs) && rttMs >= 0 ? { rttMs } : {}) };
		}
		case 'closed':
			return { event: 'closed', reason: (text('reason') ?? '').slice(0, 300) };
		case 'error':
			return { event: 'error', message: (text('message') ?? '').slice(0, 300) };
	}
	return undefined;
}

/** The arguments of `volt-link connect` for a machine: its Volt server and sshd on loopback ports of this computer. */
export function linkConnectArgs(sidecar: string, dir: string, machineLinkId: string, relays: readonly string[], label?: string): string[] {
	const usable = linkRelays(relays);
	return [
		sidecar, 'connect', linkTicket(machineLinkId, usable), '--dir', dir,
		'--target', 'volt', '--target', 'ssh',
		...usable.flatMap(url => ['--relay', url]),
		...(label && /^[A-Za-z0-9 ._-]{1,60}$/.test(label) ? ['--label', label] : []),
	];
}

/** The stdin line that asks a `connect` child for one more loopback listener. */
export function linkForwardCommand(remotePort: number, localPort?: number): string {
	if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
		throw new Error(`Not a port: ${remotePort}`);
	}
	return `${JSON.stringify({ cmd: 'forward', target: `port:${remotePort}`, listen: `${LOOPBACK}:${localPort ?? 0}` })}\n`;
}

/**
 * The SSH options that reach a machine's sshd through its link: this computer's loopback port, the
 * machine's own key and a known-hosts file of its own (the port changes, so the host key is kept
 * under the machine's name, not under `127.0.0.1:<port>`).
 */
export function linkSshArgs(o: { readonly machineId: string; readonly port: number; readonly keyFile: string; readonly knownHostsFile: string; readonly user: string }): string[] {
	return [
		'-p', String(o.port), '-i', o.keyFile,
		'-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
		'-o', `HostKeyAlias=volt-${o.machineId}`, '-o', `UserKnownHostsFile=${o.knownHostsFile}`, '-o', 'StrictHostKeyChecking=accept-new',
		'-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'LogLevel=ERROR',
		`${o.user}@${LOOPBACK}`,
	];
}

/** The child's environment: this process's, as Node, without what would point Electron elsewhere. */
function sidecarEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (!/^(VSCODE_|ELECTRON_)/.test(key)) {
			env[key] = value;
		}
	}
	env['ELECTRON_RUN_AS_NODE'] = '1';
	return env;
}

/** Runs the sidecar to its end and gives the last JSON object it printed. Its stderr is kept out of errors' way: only its last line. */
function runSidecar(execPath: string, args: readonly string[], timeoutMs: number): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const child = spawn(execPath, [...args], { env: sidecarEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8').on('data', chunk => stdout = (stdout + chunk).slice(-16_000));
		child.stderr.setEncoding('utf8').on('data', chunk => stderr = (stderr + chunk).slice(-2_000));
		const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
		child.once('error', error => {
			clearTimeout(timer);
			reject(error);
		});
		child.once('close', code => {
			clearTimeout(timer);
			for (const line of stdout.trim().split('\n').reverse()) {
				try {
					const value: unknown = JSON.parse(line);
					if (typeof value === 'object' && value !== null) {
						return resolve(value as Record<string, unknown>);
					}
				} catch {
					// not the answer
				}
			}
			reject(new Error(`Volt Link did not answer${code ? ` (exit ${code})` : ''}${stderr.trim() ? `: ${stderr.trim().split('\n').pop()}` : ''}`));
		});
	});
}

/** The link to one machine: a `volt-link connect` child, its loopback ports and the path it is on. */
export class CloudLinkConnection extends Disposable {

	private readonly _onDidChangePath = this._register(new Emitter<void>());
	/** The path or its round trip changed, or the link dropped. */
	readonly onDidChangePath: Event<void> = this._onDidChangePath.event;
	private readonly _onDidClose = this._register(new Emitter<string>());
	/** The child ended; this connection is of no more use. */
	readonly onDidClose: Event<string> = this._onDidClose.event;
	private readonly _onDidListen = this._register(new Emitter<void>());

	private readonly ports = new Map<string, number>();
	private buffer = '';
	private _path: 'direct' | 'relay' | undefined;
	private _rttMs: number | undefined;
	private _closed: string | undefined;
	private lastError = '';

	constructor(private readonly child: ChildProcess, private readonly log?: (text: string) => void) {
		super();
		child.stdout?.setEncoding('utf8').on('data', (chunk: string) => this.read(chunk));
		// The sidecar's log names no secret (contract), but only its last line is kept, for an error.
		child.stderr?.setEncoding('utf8').on('data', (chunk: string) => this.lastError = (this.lastError + chunk).slice(-600));
		child.stdin?.on('error', () => undefined);
		child.once('error', error => this.closed(error.message));
		child.once('exit', (code, signal) => this.closed(this.lastError.trim().split('\n').pop() || `Volt Link ended (${signal ?? `exit ${code}`})`));
	}

	get path(): 'direct' | 'relay' | undefined { return this._path; }
	get rttMs(): number | undefined { return this._rttMs; }
	get isClosed(): boolean { return this._closed !== undefined; }

	private read(chunk: string): void {
		this.buffer += chunk;
		for (; ;) {
			const end = this.buffer.indexOf('\n');
			if (end < 0) {
				break;
			}
			const line = this.buffer.slice(0, end);
			this.buffer = this.buffer.slice(end + 1);
			const event = parseLinkEvent(line);
			if (event) {
				this.handle(event);
			}
		}
		// A line this long is not an event.
		if (this.buffer.length > 64_000) {
			this.buffer = '';
		}
	}

	private handle(event: CloudLinkEvent): void {
		switch (event.event) {
			case 'listening':
				this.ports.set(event.target, event.port);
				this._onDidListen.fire();
				break;
			case 'path':
				if (this._path !== event.path || this._rttMs !== event.rttMs) {
					this._path = event.path;
					this._rttMs = event.rttMs;
					this._onDidChangePath.fire();
				}
				break;
			case 'closed':
				// The child reconnects by itself; until it does, there is no path.
				this.log?.(`link closed: ${event.reason}`);
				if (this._path !== undefined) {
					this._path = undefined;
					this._rttMs = undefined;
					this._onDidChangePath.fire();
				}
				break;
			case 'error':
				this.lastError = event.message;
				this.log?.(`link error: ${event.message}`);
				break;
		}
	}

	private closed(reason: string): void {
		if (this._closed !== undefined) {
			return;
		}
		this._closed = reason;
		this._path = undefined;
		this._rttMs = undefined;
		this.ports.clear();
		this._onDidListen.fire();
		this._onDidClose.fire(reason);
	}

	/** This computer's loopback port for a target, once the child listens on it. */
	port(target: CloudLinkTarget, timeoutMs: number = 20_000): Promise<number> {
		return new Promise((resolve, reject) => {
			const check = () => {
				const port = this.ports.get(target);
				if (port !== undefined || this._closed !== undefined) {
					clearTimeout(timer);
					listener.dispose();
					if (port !== undefined) {
						resolve(port);
					} else {
						reject(new Error(`Volt Link is not running: ${this._closed}`));
					}
					return true;
				}
				return false;
			};
			const listener = this._onDidListen.event(() => check());
			const timer = setTimeout(() => {
				listener.dispose();
				reject(new Error(`Volt Link did not open ${target} on this computer.`));
			}, timeoutMs);
			check();
		});
	}

	/**
	 * Makes one of the machine's loopback ports reachable on this computer's loopback (`localPort`
	 * when given and free on the child's side). The same remote port asked twice gives the same listener.
	 */
	async forward(remotePort: number, localPort?: number, timeoutMs: number = 15_000): Promise<number> {
		const target: CloudLinkTarget = `port:${remotePort}`;
		const existing = this.ports.get(target);
		if (existing !== undefined) {
			return existing;
		}
		if (this._closed !== undefined || !this.child.stdin?.writable) {
			throw new Error('Volt Link is not running.');
		}
		this.child.stdin.write(linkForwardCommand(remotePort, localPort));
		return this.port(target, timeoutMs);
	}

	override dispose(): void {
		if (this._closed === undefined) {
			// It closes its listeners and the connection on "stop"; the signal is for a child that does not read.
			try {
				this.child.stdin?.end(`${JSON.stringify({ cmd: 'stop' })}\n`);
			} catch {
				// already gone
			}
			const child = this.child;
			const timer = setTimeout(() => child.kill('SIGKILL'), 2_000);
			child.once('exit', () => clearTimeout(timer));
			child.kill();
			this.closed('stopped');
		}
		super.dispose();
	}
}

/** This computer's side of Volt Link for cloud machines. */
export class CloudLink {

	private ownId: Promise<string> | undefined;

	/**
	 * @param dir this computer's link identity (`<userData>/voltCloud/link`, 0700).
	 * @param sidecar the `volt-link` program (bin/volt-link.mjs).
	 * @param execPath what runs it: this process's executable, as Node.
	 */
	constructor(
		readonly dir: string,
		readonly sidecar: string,
		private readonly execPath: string = process.execPath,
	) { }

	/** The sidecar this computer runs: `VOLT_LINK_BIN`, else the one in the app. */
	static sidecarPath(appRoot: string): string {
		return process.env['VOLT_LINK_BIN'] || join(appRoot, 'apps', 'volt-link', 'bin', 'volt-link.mjs');
	}

	async available(): Promise<boolean> {
		return fs.access(this.sidecar).then(() => true, () => false);
	}

	/** This computer's link endpoint id (public). The sidecar makes the key on first use. */
	id(): Promise<string> {
		this.ownId ??= (async () => {
			await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
			await fs.chmod(this.dir, 0o700);
			return this.readId(['id', '--dir', this.dir]);
		})();
		this.ownId.catch(() => this.ownId = undefined);
		return this.ownId;
	}

	private async readId(args: readonly string[]): Promise<string> {
		const answer = await runSidecar(this.execPath, [this.sidecar, ...args], 20_000);
		const id = answer['id'];
		if (!isLinkEndpointId(id)) {
			throw new Error('Volt Link did not give an endpoint id.');
		}
		return id;
	}

	/**
	 * A new machine's link key (32 bytes) and the endpoint id it gives. The key touches the disk for
	 * the moment the sidecar derives the id: a 0600 file in a 0700 folder of its own, overwritten and
	 * removed before this returns. The caller owns the returned key and clears it when done.
	 */
	async newMachineKey(): Promise<{ readonly key: Buffer; readonly id: string }> {
		const key = randomBytes(32);
		const dir = await fs.mkdtemp(join(tmpdir(), 'volt-link-key-'));
		const file = join(dir, 'link.key');
		try {
			await fs.chmod(dir, 0o700);
			await fs.writeFile(file, key, { mode: 0o600, flag: 'wx' });
			return { key, id: await this.readId(['id', '--dir', dir, '--key-file', file]) };
		} catch (error) {
			key.fill(0);
			throw error;
		} finally {
			// Shred: the bytes are overwritten before the name goes.
			await fs.writeFile(file, randomBytes(32), { mode: 0o600 }).catch(() => undefined);
			await fs.rm(dir, { recursive: true, force: true });
		}
	}

	/** Dials a machine. The child keeps the link up and reconnects by itself until it is disposed. */
	async connect(machineLinkId: string, relays: readonly string[], label?: string, log?: (text: string) => void): Promise<CloudLinkConnection> {
		await this.id();
		const child = spawn(this.execPath, linkConnectArgs(this.sidecar, this.dir, machineLinkId, relays, label), { env: sidecarEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
		return new CloudLinkConnection(child, log);
	}
}
