/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { hostname } from 'os';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { basename, join } from '../../../base/common/path.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IVoltLinkPeer, IVoltLinkTunnelOptions, IVoltTunnelStatus } from '../../../platform/voltAgentServer/common/protocol.js';
import { ChildLedger } from '../../../platform/voltStdio/node/childLedger.js';

/** How long the sidecar may take to say `ready` before it counts as failed. */
const START_TIMEOUT_MS = 45_000;
/** A sidecar that was up and stopped is started again, waiting longer each time, up to this many tries. */
const MAX_RESTARTS = 6;
/** Peers are asked for this often, and only while someone keeps reading the status. */
const PEERS_POLL_MS = 10_000;
/** After `{"cmd":"stop"}` the sidecar has this long to leave before it is killed. */
const STOP_GRACE_MS = 3_000;

export const LINK_NOT_INSTALLED = 'Volt Link is not installed with this build';

export interface ILinkSidecar {
	readonly file: string;
	/** Arguments before the sidecar's own (the script, when it runs with this program's Node). */
	readonly args: readonly string[];
	readonly env: NodeJS.ProcessEnv;
}

/**
 * Where the `volt-link` sidecar is: `VOLT_LINK_BIN` when set, else the one in a dev checkout
 * (`<app root>/apps/volt-link/bin/volt-link.mjs`). Scripts run with this program's own Node.
 */
export async function findLinkSidecar(env: NodeJS.ProcessEnv, appRoot: string | undefined): Promise<ILinkSidecar | undefined> {
	const withNode = (script: string): ILinkSidecar => ({ file: process.execPath, args: [script], env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} });
	const named = env.VOLT_LINK_BIN?.trim();
	if (named) {
		return /\.[cm]?js$/i.test(named) ? withNode(named) : { file: named, args: [], env: {} };
	}
	if (appRoot) {
		const script = join(appRoot, 'apps', 'volt-link', 'bin', 'volt-link.mjs');
		if (await fs.access(script).then(() => true, () => false)) {
			return withNode(script);
		}
	}
	return undefined;
}

/** `voltlink://<endpoint id>?relay=..&secret=..&code=..&name=..`; every query part is optional. */
export function linkTicket(id: string, parts: { relay?: string; secret?: string; code?: string; name?: string }): string {
	const query = (['relay', 'secret', 'code', 'name'] as const).filter(key => !!parts[key]).map(key => `${key}=${encodeURIComponent(parts[key]!)}`);
	return `voltlink://${id}${query.length ? `?${query.join('&')}` : ''}`;
}

/** Relays and the gateway for the sidecar: what was saved for this computer, else the environment's. */
export function linkSettings(env: NodeJS.ProcessEnv, saved: IVoltLinkTunnelOptions | undefined): { relays: string[]; gateway?: string } {
	const relays = saved?.relays ?? (env.VOLT_LINK_RELAYS ?? '').split(',').map(relay => relay.trim()).filter(Boolean);
	const gateway = saved?.gateway ?? (env.VOLT_LINK_GATEWAY?.trim() || undefined);
	return { relays: [...relays], ...(gateway ? { gateway } : {}) };
}

/** Checks what a client sent before the sidecar is started with it. */
export function validLinkOptions(value: IVoltLinkTunnelOptions | undefined): IVoltLinkTunnelOptions {
	const result: { relays?: string[]; gateway?: string } = {};
	if (value?.relays !== undefined) {
		if (!Array.isArray(value.relays) || value.relays.length > 8) {
			throw new Error('Give up to 8 relay addresses.');
		}
		result.relays = value.relays.map(relay => {
			let url: URL | undefined;
			try {
				url = new URL(String(relay).trim());
			} catch {
				// reported below
			}
			if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
				throw new Error('A relay address must be an http:// or https:// URL.');
			}
			return url.href;
		});
	}
	if (value?.gateway !== undefined && value.gateway !== '') {
		const gateway = String(value.gateway).trim();
		if (!/^voltlink:\/\/[A-Za-z0-9]+(\?[^\s]*)?$/.test(gateway) || gateway.length > 1024) {
			throw new Error('The gateway must be a voltlink:// ticket.');
		}
		result.gateway = gateway;
	}
	return result;
}

export interface IServerLinkOptions {
	/** The sidecar's state folder (its key and the devices it trusts). */
	readonly dir: string;
	readonly appRoot?: string;
	/** The server's environment: VOLT_LINK_BIN, and what the sidecar runs with. */
	readonly env: NodeJS.ProcessEnv;
	readonly relays: readonly string[];
	readonly gateway?: string;
	/** The loopback port of the tunnel listener, never the server's main port. */
	readonly port: () => Promise<number>;
	readonly ledger: ChildLedger;
	readonly logService: ILogService;
	readonly changed: () => void;
	/** Whether this computer reaches the server through the gateway's address. */
	readonly check?: (url: string) => Promise<{ reachable: boolean; note?: string }>;
	readonly peersPollMs?: number;
}

/**
 * Runs the `volt-link serve` sidecar: this computer's own encrypted peer-to-peer endpoint. It
 * forwards to the tunnel listener, speaks JSON lines (events out, commands in) and is started
 * again when it drops. Invite secrets and tickets go over its stdin and into the status only:
 * never into its arguments or the log.
 */
export class ServerLink extends Disposable {

	private child: ChildProcess | undefined;
	private state: IVoltTunnelStatus['state'] = 'starting';
	private error: string | undefined;
	private note: string | undefined;
	private reachable: boolean | undefined;
	private id: string | undefined;
	private relay: string | undefined;
	private gatewayUrl: string | undefined;
	private peers: IVoltLinkPeer[] = [];
	/** The invite made with the last pairing code, until it is used or runs out. */
	private invitation: { readonly secret: string; readonly code: string; readonly expiresAt: number; sent: boolean } | undefined;
	private lines: string[] = [];
	private restarts = 0;
	private stopped = false;
	private startTimer: ReturnType<typeof setTimeout> | undefined;
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private pollTimer: ReturnType<typeof setInterval> | undefined;
	private watchedAt = 0;

	constructor(private readonly options: IServerLinkOptions) {
		super();
		this._register(toDisposable(() => this.kill()));
	}

	private get pollMs(): number {
		return this.options.peersPollMs ?? PEERS_POLL_MS;
	}

	get current(): IVoltTunnelStatus {
		const invitation = this.invitation?.sent && this.invitation.expiresAt > Date.now() ? this.invitation : undefined;
		const on = this.state === 'on';
		return {
			kind: 'link',
			state: this.state,
			...(on && this.gatewayUrl ? { url: this.gatewayUrl } : {}),
			...(this.error ? { error: this.error } : {}),
			...(on && this.gatewayUrl && this.reachable !== undefined ? { reachable: this.reachable } : {}),
			...(this.note ? { note: this.note } : {}),
			...(this.id ? {
				link: {
					id: this.id,
					...(this.relay ? { relay: this.relay } : {}),
					...(on && invitation ? { ticket: linkTicket(this.id, { relay: this.relay, secret: invitation.secret, code: invitation.code, name: hostname() }) } : {}),
					...(on && this.gatewayUrl ? { gatewayUrl: this.gatewayUrl } : {}),
					peers: this.peers,
				}
			} : {}),
		};
	}

	async start(): Promise<void> {
		this.lines = [];
		let sidecar: ILinkSidecar;
		let port: number;
		try {
			const found = await findLinkSidecar(this.options.env, this.options.appRoot);
			if (!found) {
				throw new Error(LINK_NOT_INSTALLED);
			}
			sidecar = found;
			port = await this.options.port();
		} catch (err) {
			this.fail(err instanceof Error ? err.message : String(err));
			return;
		}
		if (this.stopped) {
			return;
		}
		const args = [
			...sidecar.args, 'serve', '--dir', this.options.dir, '--forward', `127.0.0.1:${port}`, '--name', hostname(),
			...this.options.relays.flatMap(relay => ['--relay', relay]),
			...(this.options.gateway ? ['--gateway', this.options.gateway] : []),
		];
		// The arguments stay out of the log: only where it forwards to.
		this.options.logService.info(`[volt agent server] starting Volt Link (${basename(sidecar.args[0] ?? sidecar.file)}), forwarding to 127.0.0.1:${port}`);
		// Its own process group, recorded: a server killed outright does not leave it running.
		const child = this.child = spawn(sidecar.file, args, { env: { ...this.options.env, ...sidecar.env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
		this.options.ledger.add(child.pid, 'volt-link');
		child.stdin?.on('error', () => { /* it left while a command was on its way */ });
		const reader = (handle: (line: string) => void) => {
			let buffer = '';
			return (chunk: Buffer) => {
				buffer += chunk.toString('utf8');
				const parts = buffer.split(/\r?\n/);
				buffer = parts.pop() ?? '';
				for (const line of parts) {
					if (line.trim()) {
						handle(line.trim());
					}
				}
			};
		};
		child.stdout?.on('data', reader(line => this.onEvent(child, line)));
		child.stderr?.on('data', reader(line => this.remember(line)));
		child.once('error', err => this.onExit(child, err.message));
		child.once('exit', code => this.onExit(child, `exit code ${code}`));
		this.startTimer = setTimeout(() => {
			if (this.child === child && this.state !== 'on') {
				this.remember('Volt Link did not come up in time.');
				child.kill('SIGTERM');
			}
		}, START_TIMEOUT_MS);
	}

	/**
	 * A new pairing code: the sidecar gets a single-use invite that runs out with it, and the
	 * status a ticket carrying both. Sent once the sidecar is ready.
	 */
	invite(code: string, expiresAt: number): void {
		this.invitation = { secret: randomBytes(32).toString('base64url'), code, expiresAt, sent: false };
		this.sendInvite();
		this.options.changed();
	}

	/** Closes a device's connections and forgets it. False when the sidecar is not running. */
	revoke(id: string): boolean {
		if (!/^[A-Za-z0-9]{16,128}$/.test(id) || !this.send({ cmd: 'revoke', id })) {
			return false;
		}
		this.peers = this.peers.filter(peer => peer.id !== id);
		this.options.changed();
		return true;
	}

	/** Someone is looking at the status: keep the peers current for as long as they keep looking. */
	watch(): void {
		this.watchedAt = Date.now();
		if (this.pollTimer || this.stopped) {
			return;
		}
		this.send({ cmd: 'peers' });
		this.pollTimer = setInterval(() => {
			if (Date.now() - this.watchedAt > this.pollMs * 3) {
				clearInterval(this.pollTimer);
				this.pollTimer = undefined;
			} else {
				this.send({ cmd: 'peers' });
			}
		}, this.pollMs);
	}

	private send(command: object): boolean {
		const stdin = this.child?.stdin;
		if (!stdin || !stdin.writable || this.state !== 'on') {
			return false;
		}
		stdin.write(`${JSON.stringify(command)}\n`);
		return true;
	}

	private sendInvite(): void {
		const invitation = this.invitation;
		if (!invitation || invitation.sent || invitation.expiresAt <= Date.now()) {
			return;
		}
		invitation.sent = this.send({ cmd: 'invite', secret: invitation.secret, expiresAt: invitation.expiresAt, grants: ['volt'] });
	}

	private remember(line: string): void {
		this.lines.push(line.slice(0, 400));
		if (this.lines.length > 30) {
			this.lines.shift();
		}
	}

	private fail(error: string): void {
		this.state = 'error';
		this.error = error;
		this.note = undefined;
		this.reachable = undefined;
		this.gatewayUrl = undefined;
		this.options.changed();
	}

	private onEvent(child: ChildProcess, line: string): void {
		if (this.child !== child) {
			return;
		}
		let event: { event?: unknown;[key: string]: unknown };
		try {
			event = JSON.parse(line);
		} catch {
			return;
		}
		if (!event || typeof event !== 'object') {
			return;
		}
		switch (event.event) {
			case 'ready': {
				if (typeof event.id !== 'string' || !event.id) {
					return;
				}
				clearTimeout(this.startTimer);
				this.restarts = 0;
				this.id = event.id;
				this.relay = typeof event.relay === 'string' && event.relay ? event.relay : undefined;
				this.state = 'on';
				this.error = undefined;
				this.note = undefined;
				this.options.logService.info('[volt agent server] Volt Link is up');
				if (this.invitation) {
					// A sidecar that started again has forgotten the invite of the code still on screen.
					this.invitation.sent = false;
					this.sendInvite();
				}
				if (this.pollTimer) {
					this.send({ cmd: 'peers' });
				}
				break;
			}
			case 'gateway': {
				const url = event.state === 'on' && typeof event.url === 'string' ? baseUrl(event.url) : undefined;
				this.gatewayUrl = url;
				this.reachable = undefined;
				this.note = !url && typeof event.error === 'string' && event.error ? `The gateway is not connected: ${event.error.slice(0, 200)}` : undefined;
				if (url && this.options.check) {
					void this.options.check(url).then(result => {
						if (this.gatewayUrl === url && this.child === child) {
							this.reachable = result.reachable;
							this.note = result.note;
							this.options.changed();
						}
					}, () => undefined);
				} else if (url) {
					this.reachable = true;
				}
				break;
			}
			case 'paired': {
				if (typeof event.id !== 'string') {
					return;
				}
				// Invites are single use: the ticket on screen is spent.
				this.invitation = undefined;
				this.upsert({ id: event.id, label: label(event.label), connected: false });
				break;
			}
			case 'peer': {
				const peer = readPeer(event);
				if (!peer) {
					return;
				}
				this.upsert(peer);
				break;
			}
			case 'peers': {
				if (!Array.isArray(event.peers)) {
					return;
				}
				this.peers = event.peers.map(readPeer).filter((peer): peer is IVoltLinkPeer => !!peer);
				break;
			}
			case 'error': {
				if (typeof event.message === 'string') {
					this.remember(event.message);
				}
				return;
			}
			default:
				return;
		}
		this.options.changed();
	}

	private upsert(peer: IVoltLinkPeer): void {
		const at = this.peers.findIndex(known => known.id === peer.id);
		this.peers = at < 0 ? [...this.peers, peer] : this.peers.map((known, index) => index === at ? { ...known, ...peer } : known);
	}

	private onExit(child: ChildProcess, reason: string): void {
		if (this.child !== child) {
			return;
		}
		this.child = undefined;
		this.options.ledger.delete(child.pid);
		clearTimeout(this.startTimer);
		if (this.stopped) {
			return;
		}
		const wasUp = this.state === 'on';
		const why = this.lines[this.lines.length - 1] || `Volt Link stopped (${reason}).`;
		this.options.logService.warn(`[volt agent server] Volt Link stopped (${reason}): ${why}`);
		this.peers = this.peers.map(peer => ({ id: peer.id, label: peer.label, connected: false }));
		// One that worked and dropped comes back; one that never came up has a problem to fix.
		if ((wasUp || this.restarts > 0) && this.restarts < MAX_RESTARTS) {
			this.restarts++;
			this.state = 'starting';
			this.note = 'Reconnecting…';
			this.reachable = undefined;
			this.gatewayUrl = undefined;
			this.options.changed();
			this.retryTimer = setTimeout(() => void this.start(), Math.min(30_000, 2_000 * 2 ** (this.restarts - 1)));
			return;
		}
		this.fail(why);
	}

	private kill(): void {
		const child = this.child;
		if (child?.pid) {
			// Asked to leave first (it closes its connections), killed when it has not left in time.
			if (!this.send({ cmd: 'stop' })) {
				child.kill('SIGTERM');
			}
			const pid = child.pid;
			const force = setTimeout(() => {
				if (child.exitCode === null && child.signalCode === null) {
					try {
						process.kill(-pid, 'SIGKILL');
					} catch {
						child.kill('SIGKILL');
					}
				}
			}, STOP_GRACE_MS);
			// Recorded until it is gone: a server that exits within those seconds still has it swept.
			child.once('exit', () => {
				clearTimeout(force);
				this.options.ledger.delete(pid);
			});
		}
		this.stopped = true;
		this.child = undefined;
		clearTimeout(this.startTimer);
		clearTimeout(this.retryTimer);
		clearInterval(this.pollTimer);
		this.pollTimer = undefined;
	}
}

function label(value: unknown): string {
	return typeof value === 'string' && value ? value.slice(0, 80) : 'Device';
}

function readPeer(value: unknown): IVoltLinkPeer | undefined {
	const raw = value as { id?: unknown; label?: unknown; connected?: unknown; path?: unknown; rttMs?: unknown } | undefined;
	if (!raw || typeof raw.id !== 'string' || !raw.id) {
		return undefined;
	}
	return {
		id: raw.id,
		label: label(raw.label),
		connected: raw.connected === true,
		...(raw.path === 'direct' || raw.path === 'relay' ? { path: raw.path } : {}),
		...(typeof raw.rttMs === 'number' && Number.isFinite(raw.rttMs) ? { rttMs: raw.rttMs } : {}),
	};
}

/** `https://host` of what the gateway said, or undefined when it is not a web address. */
function baseUrl(value: string): string | undefined {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' || url.protocol === 'http:' ? `${url.protocol}//${url.host}` : undefined;
	} catch {
		return undefined;
	}
}
