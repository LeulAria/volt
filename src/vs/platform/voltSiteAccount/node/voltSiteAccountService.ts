/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IVoltSiteAccount, IVoltSiteAccountState, IVoltSiteDevice, IVoltSiteDeviceEvent, IVoltSitePairing, IVoltSiteSession, IVoltSiteStatus, VoltSiteBridgeState } from '../common/voltSiteAccount.js';

/** A running `volt-peer` (a `child_process` child in Volt, a fake in tests). */
export interface IVoltPeerChild {
	readonly stdout: NodeJS.ReadableStream | null;
	readonly stderr: NodeJS.ReadableStream | null;
	on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	on(event: 'error', listener: (err: Error) => void): unknown;
	kill(signal?: NodeJS.Signals): boolean;
}

export interface IVoltPeerLog {
	info(message: string): void;
	warn(message: string): void;
}

export interface IVoltSiteAccountOptions {
	/** `volt-peer.mjs`; undefined: this build does not ship it. */
	readonly scriptPath: string | undefined;
	/** Whether the script is really there (checked once, when the service starts). */
	exists?(path: string): Promise<boolean>;
	/** `<userData>/agentServer/peer`. */
	readonly stateDir: string;
	readonly userDataDir: string;
	/** The site's origin (`https://getvolt.dev`), read each time it is needed. */
	siteUrl(): string;
	/** Runs `volt-peer` with these arguments (after the script). */
	spawn(args: readonly string[]): IVoltPeerChild;
	/** Starts the agent server when it is on; false when it is off (the bridge would have nothing to reach). */
	ensureAgentServer(): Promise<boolean>;
	readonly log: IVoltPeerLog;
	/** How long before restarting a bridge that stopped, after `attempt` failures in a row. */
	restartDelay?(attempt: number): number;
}

/** `serve` exits with this when the site no longer accepts the computer's session. */
export const VOLT_PEER_SIGNED_OUT_EXIT = 3;

const NOT_PACKAGED = 'Signing in to getvolt.dev is not in this build of Volt yet: volt-peer is only in a development checkout.';
const NOT_RUNNING = /bridge is not running/i;

function defaultRestartDelay(attempt: number): number {
	return Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6));
}

// ---- Parsing the CLI's output -----------------------------------------------------------------

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

function num(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** The last line of `stdout` that is a JSON object (the CLI may print a sentence before it). */
export function parseJsonOutput(stdout: string): Record<string, unknown> | undefined {
	const lines = stdout.split(/\r?\n/);
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i].trim();
		if (!line.startsWith('{')) {
			continue;
		}
		try {
			const value = record(JSON.parse(line));
			if (value) {
				return value;
			}
		} catch {
			// not JSON after all
		}
	}
	return undefined;
}

/** An account from `whoami` (`{ url, email, name, image }`) or `login`'s `user` (with the base it signed in to). */
export function toAccount(value: unknown, url?: string): IVoltSiteAccount | undefined {
	const data = record(value);
	const email = str(data?.email);
	const at = str(data?.url) ?? url;
	if (!data || !email || !at) {
		return undefined;
	}
	return { email, url: at, ...(str(data.name) ? { name: str(data.name) } : {}), ...(str(data.image) ? { image: str(data.image) } : {}) };
}

function toSession(value: unknown): IVoltSiteSession | undefined {
	const data = record(value);
	const sid = str(data?.sid);
	const deviceId = str(data?.deviceId);
	if (!data || !sid || !deviceId) {
		return undefined;
	}
	return {
		sid, deviceId,
		...(str(data.name) ? { name: str(data.name) } : {}),
		...(str(data.phase) ? { phase: str(data.phase) } : {}),
		...(typeof data.relayed === 'boolean' ? { relayed: data.relayed } : {}),
		...(num(data.startedAt) !== undefined ? { startedAt: num(data.startedAt) } : {}),
	};
}

function toDevice(value: unknown): IVoltSiteDevice | undefined {
	const data = record(value);
	const id = str(data?.id);
	if (!data || !id) {
		return undefined;
	}
	return {
		id,
		name: str(data.name) ?? id,
		revoked: data.revoked === true,
		...(str(data.kind) ? { kind: str(data.kind) } : {}),
		...(num(data.pairedAt) !== undefined ? { pairedAt: num(data.pairedAt) } : {}),
		...(num(data.lastSeenAt) !== undefined ? { lastSeenAt: num(data.lastSeenAt) } : {}),
	};
}

/** `status --json`: malformed entries are dropped, not fatal. */
export function toStatus(value: unknown): IVoltSiteStatus {
	const data = record(value) ?? {};
	const list = <T>(items: unknown, map: (item: unknown) => T | undefined): T[] => Array.isArray(items) ? items.map(map).filter((item): item is T => !!item) : [];
	return {
		account: toAccount(data.account),
		...(str(data.deviceId) ? { deviceId: str(data.deviceId) } : {}),
		...(str(data.name) ? { name: str(data.name) } : {}),
		...(str(data.signaling) ? { signaling: str(data.signaling) } : {}),
		sessions: list(data.sessions, toSession),
		devices: list(data.devices, toDevice),
	};
}

/** `pair --json`. */
export function toPairing(value: unknown): IVoltSitePairing | undefined {
	const data = record(value);
	const link = str(data?.link);
	const expiresAt = num(data?.expiresAt) ?? (str(data?.expiresAt) ? Date.parse(str(data?.expiresAt)!) : undefined);
	if (!data || !link || !/^https?:\/\//.test(link) || expiresAt === undefined || !Number.isFinite(expiresAt)) {
		return undefined;
	}
	return { link, expiresAt, ...(str(data.pairId) ? { pairId: str(data.pairId) } : {}) };
}

/** What the bridge's signaling state means here. */
export function bridgeStateOf(signaling: string): VoltSiteBridgeState | 'signedOut' {
	switch (signaling) {
		case 'online': return 'online';
		case 'connecting': return 'connecting';
		case 'signed-out': return 'signedOut';
		default: return 'offline';
	}
}

/** One line of `serve --json`. */
export type VoltPeerServeEvent =
	| { readonly event: 'signal-state'; readonly value: string }
	| { readonly event: 'session'; readonly session: IVoltSiteSession | undefined }
	| { readonly event: 'session-closed'; readonly deviceId?: string }
	| { readonly event: 'pairing-claimed'; readonly deviceId?: string; readonly name?: string };

export function parseServeEvent(line: string): VoltPeerServeEvent | undefined {
	const data = parseJsonOutput(line);
	switch (data?.event) {
		case 'signal-state': return str(data.value) ? { event: 'signal-state', value: str(data.value)! } : undefined;
		case 'session': return { event: 'session', session: toSession(data.session) };
		case 'session-closed': return { event: 'session-closed', ...(str(data.deviceId) ? { deviceId: str(data.deviceId) } : {}) };
		case 'pairing-claimed': return { event: 'pairing-claimed', ...(str(data.deviceId) ? { deviceId: str(data.deviceId) } : {}), ...(str(data.name) ? { name: str(data.name) } : {}) };
		default: return undefined;
	}
}

/** The CLI's error line without its `volt-peer: ` prefix. */
export function cliError(stderr: string, code: number | null): string {
	const lines = stderr.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	const last = [...lines].reverse().find(line => line.startsWith('volt-peer:')) ?? lines[lines.length - 1];
	return last ? last.replace(/^volt-peer:\s*/, '') : `volt-peer stopped (exit code ${code ?? 'none'}).`;
}

function onLines(stream: NodeJS.ReadableStream | null, listener: (line: string) => void): void {
	if (!stream) {
		return;
	}
	let rest = '';
	stream.setEncoding?.('utf8');
	stream.on('data', (chunk: string | Buffer) => {
		rest += chunk.toString();
		let index: number;
		while ((index = rest.indexOf('\n')) >= 0) {
			listener(rest.slice(0, index));
			rest = rest.slice(index + 1);
		}
	});
	stream.on('end', () => {
		if (rest) {
			listener(rest);
			rest = '';
		}
	});
}

interface IRunResult {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

// ---- The service --------------------------------------------------------------------------------

/**
 * The account and the bridge. `serve` runs while signed in: started when the account is known (at
 * startup or after a sign-in), restarted with backoff when it fails, stopped on sign-out and on
 * dispose. Its exit code 3 means the site signed the computer out, so the account is cleared.
 */
export class VoltSiteAccountService extends Disposable {

	private state: IVoltSiteAccountState;
	private scriptPath: string | undefined;
	private readonly _onDidChangeState = this._register(new Emitter<IVoltSiteAccountState>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private readonly _onDidChangeDevices = this._register(new Emitter<IVoltSiteDeviceEvent>());
	readonly onDidChangeDevices = this._onDidChangeDevices.event;

	private login: { readonly child: IVoltPeerChild; readonly result: Promise<IVoltSiteAccount>; cancelled: boolean } | undefined;
	private serve: { readonly child: IVoltPeerChild; stopping: boolean; readonly exited: Promise<void> } | undefined;
	private starting: Promise<void> | undefined;
	private restartTimer: ReturnType<typeof setTimeout> | undefined;
	private failures = 0;
	private disposed = false;
	private initialized: Promise<void> | undefined;

	constructor(private readonly options: IVoltSiteAccountOptions) {
		super();
		this.scriptPath = options.scriptPath;
		this.state = { available: !!options.scriptPath, account: undefined, signingIn: false, bridge: 'off' };
	}

	/** Reads the saved account and starts the bridge when there is one. */
	initialize(): Promise<void> {
		this.initialized ??= this.doInitialize();
		return this.initialized;
	}

	private async doInitialize(): Promise<void> {
		if (this.scriptPath && this.options.exists && !await this.options.exists(this.scriptPath)) {
			this.scriptPath = undefined;
			this.setState({ available: false });
		}
		if (!this.scriptPath) {
			this.options.log.info(`[volt account] ${NOT_PACKAGED}`);
			return;
		}
		try {
			const result = await this.run(['whoami', '--state', this.options.stateDir, '--json']);
			const account = result.code === 0 ? toAccount(parseJsonOutput(result.stdout)?.account) : undefined;
			if (result.code !== 0) {
				this.options.log.warn(`[volt account] whoami failed: ${cliError(result.stderr, result.code)}`);
			}
			if (account && !this.state.account) {
				this.setState({ account });
			}
		} catch (err) {
			this.options.log.warn(`[volt account] could not run volt-peer: ${err instanceof Error ? err.message : String(err)}`);
		}
		if (this.state.account) {
			// Not awaited: starting the agent server can take a while, and the account is known now.
			void this.startBridge().catch(err => this.options.log.warn(`[volt account] could not start the bridge: ${err instanceof Error ? err.message : String(err)}`));
		}
	}

	getState(): IVoltSiteAccountState {
		return this.state;
	}

	private setState(change: Partial<IVoltSiteAccountState>): void {
		const next: IVoltSiteAccountState = { ...this.state, ...change };
		if (next.bridge !== 'offline' || next.bridgeError === undefined) {
			// Only an offline bridge has a reason.
			delete (next as { bridgeError?: string }).bridgeError;
		}
		const same = next.available === this.state.available && next.signingIn === this.state.signingIn && next.bridge === this.state.bridge
			&& next.bridgeError === this.state.bridgeError && JSON.stringify(next.account) === JSON.stringify(this.state.account);
		this.state = next;
		if (!same) {
			this._onDidChangeState.fire(next);
		}
	}

	private script(): string {
		if (!this.scriptPath) {
			throw new Error(NOT_PACKAGED);
		}
		return this.scriptPath;
	}

	private base(): string {
		return `${this.options.siteUrl().replace(/\/+$/, '')}/p2p`;
	}

	/** Runs a short command to its end. */
	private run(args: readonly string[]): Promise<IRunResult> {
		this.script();
		return new Promise<IRunResult>((resolve, reject) => {
			const child = this.options.spawn(args);
			let stdout = '';
			let stderr = '';
			child.stdout?.on('data', (chunk: string | Buffer) => { stdout += chunk.toString(); });
			child.stderr?.on('data', (chunk: string | Buffer) => { stderr += chunk.toString(); });
			child.on('error', reject);
			child.on('exit', code => resolve({ code, stdout, stderr }));
		});
	}

	// ---- Sign in and out ------------------------------------------------------------------------

	signIn(): Promise<IVoltSiteAccount> {
		if (this.login) {
			return this.login.result;
		}
		this.script();
		const base = this.base();
		const child = this.options.spawn(['login', '--url', base, '--state', this.options.stateDir, '--json']);
		let stdout = '';
		let stderr = '';
		child.stdout?.on('data', (chunk: string | Buffer) => { stdout += chunk.toString(); });
		child.stderr?.on('data', (chunk: string | Buffer) => { stderr += chunk.toString(); });
		const result = new Promise<IVoltSiteAccount>((resolve, reject) => {
			const done = (error: Error | undefined, account?: IVoltSiteAccount) => {
				const cancelled = login.cancelled;
				if (this.login === login) {
					this.login = undefined;
				}
				if (cancelled) {
					this.setState({ signingIn: false });
					reject(new CancellationError());
				} else if (error || !account) {
					this.setState({ signingIn: false });
					reject(error ?? new Error('Signing in did not finish.'));
				} else {
					this.setState({ signingIn: false, account });
					resolve(account);
					void this.startBridge().catch(err => this.options.log.warn(`[volt account] could not start the bridge: ${err instanceof Error ? err.message : String(err)}`));
				}
			};
			child.on('error', err => done(err));
			child.on('exit', code => {
				if (code !== 0) {
					done(new Error(cliError(stderr, code)));
					return;
				}
				const output = parseJsonOutput(stdout);
				const account = toAccount(output?.user, base);
				done(account ? undefined : new Error('volt-peer signed in but did not say who.'), account);
			});
		});
		const login: { readonly child: IVoltPeerChild; readonly result: Promise<IVoltSiteAccount>; cancelled: boolean } = { child, result, cancelled: false };
		this.login = login;
		this.setState({ signingIn: true });
		return result;
	}

	async cancelSignIn(): Promise<void> {
		const login = this.login;
		if (login) {
			login.cancelled = true;
			login.child.kill('SIGTERM');
		}
	}

	async signOut(): Promise<void> {
		await this.cancelSignIn();
		await this.stopBridge();
		this.setState({ account: undefined, bridge: 'off' });
		if (this.scriptPath) {
			const result = await this.run(['logout', '--state', this.options.stateDir]);
			if (result.code !== 0) {
				this.options.log.warn(`[volt account] logout: ${cliError(result.stderr, result.code)}`);
			}
		}
	}

	// ---- The bridge -----------------------------------------------------------------------------

	startBridge(): Promise<void> {
		if (!this.state.account || this.serve || this.disposed) {
			return Promise.resolve();
		}
		this.starting ??= this.doStartBridge().finally(() => this.starting = undefined);
		return this.starting;
	}

	private async doStartBridge(): Promise<void> {
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = undefined;
		}
		this.script();
		if (!await this.options.ensureAgentServer()) {
			this.setState({ bridge: 'needsServer' });
			return;
		}
		if (!this.state.account || this.serve || this.disposed) {
			return;
		}
		const child = this.options.spawn(['serve', '--user-data-dir', this.options.userDataDir, '--state', this.options.stateDir, '--json']);
		let lastError = '';
		let exit!: () => void;
		const serve = { child, stopping: false, exited: new Promise<void>(resolve => exit = resolve) };
		this.serve = serve;
		this.setState({ bridge: 'connecting' });
		onLines(child.stdout, line => this.onServeLine(line));
		onLines(child.stderr, line => {
			if (line.trim()) {
				lastError = line;
				this.options.log.info(`[volt-peer] ${line}`);
			}
		});
		let ended = false;
		const end = (code: number | null, error?: Error) => {
			if (ended) {
				return;
			}
			ended = true;
			if (this.serve === serve) {
				this.serve = undefined;
			}
			exit();
			if (serve.stopping || this.disposed) {
				return;
			}
			if (code === VOLT_PEER_SIGNED_OUT_EXIT) {
				this.options.log.info('[volt account] the site signed this computer out');
				this.setState({ account: undefined, bridge: 'off' });
				return;
			}
			// Volt did not ask it to stop, and the account still stands: whatever ended it (a crash, a
			// signal, the agent server going away), devices should reach this computer again.
			const reason = code === 0 ? 'it exited' : error?.message ?? cliError(lastError, code);
			this.options.log.warn(`[volt account] the bridge stopped: ${reason}`);
			this.setState({ bridge: 'offline', bridgeError: reason });
			this.scheduleRestart();
		};
		child.on('error', err => end(null, err));
		child.on('exit', code => end(code));
	}

	private scheduleRestart(): void {
		if (this.restartTimer || this.disposed || !this.state.account) {
			return;
		}
		const delay = (this.options.restartDelay ?? defaultRestartDelay)(this.failures++);
		this.restartTimer = setTimeout(() => {
			this.restartTimer = undefined;
			void this.startBridge().catch(err => this.options.log.warn(`[volt account] could not restart the bridge: ${err instanceof Error ? err.message : String(err)}`));
		}, delay);
	}

	private onServeLine(line: string): void {
		const event = parseServeEvent(line);
		if (!event) {
			return;
		}
		switch (event.event) {
			case 'signal-state': {
				const bridge = bridgeStateOf(event.value);
				if (bridge === 'signedOut') {
					// The exit (code 3) clears the account.
					return;
				}
				if (bridge === 'online') {
					this.failures = 0;
				}
				this.setState({ bridge, ...(bridge === 'offline' ? { bridgeError: undefined } : {}) });
				return;
			}
			case 'session':
				this._onDidChangeDevices.fire({ kind: 'session', ...(event.session ? { deviceId: event.session.deviceId, ...(event.session.name ? { name: event.session.name } : {}) } : {}) });
				return;
			case 'session-closed':
				this._onDidChangeDevices.fire({ kind: 'session-closed', ...(event.deviceId ? { deviceId: event.deviceId } : {}) });
				return;
			case 'pairing-claimed':
				this._onDidChangeDevices.fire({ kind: 'pairing-claimed', ...(event.deviceId ? { deviceId: event.deviceId } : {}), ...(event.name ? { name: event.name } : {}) });
				return;
		}
	}

	private async stopBridge(): Promise<void> {
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = undefined;
		}
		this.failures = 0;
		await this.starting?.catch(() => undefined);
		const serve = this.serve;
		if (!serve) {
			return;
		}
		serve.stopping = true;
		serve.child.kill('SIGTERM');
		const killer = setTimeout(() => serve.child.kill('SIGKILL'), 3_000);
		await serve.exited;
		clearTimeout(killer);
	}

	// ---- Asking the running bridge --------------------------------------------------------------

	/** Asks the bridge, waiting a little for it while it starts (its socket opens once it is up). */
	private async ask(args: readonly string[]): Promise<IRunResult> {
		for (let attempt = 0; ; attempt++) {
			const result = await this.run([...args, '--state', this.options.stateDir]);
			const waiting = result.code !== 0 && NOT_RUNNING.test(result.stderr) && !!this.serve && attempt < 10;
			if (!waiting) {
				return result;
			}
			await new Promise(resolve => setTimeout(resolve, 1_000));
		}
	}

	async createPairing(): Promise<IVoltSitePairing> {
		if (!this.state.account) {
			throw new Error('Sign in to getvolt.dev first.');
		}
		if (!this.serve) {
			await this.startBridge();
		}
		if (this.state.bridge === 'needsServer') {
			throw new Error('Turn on the agent server first: devices reach this computer through it.');
		}
		const result = await this.ask(['pair', '--json']);
		if (result.code !== 0) {
			throw new Error(cliError(result.stderr, result.code));
		}
		const pairing = toPairing(parseJsonOutput(result.stdout));
		if (!pairing) {
			throw new Error('volt-peer did not return a pairing code.');
		}
		return pairing;
	}

	async status(): Promise<IVoltSiteStatus> {
		const fallback: IVoltSiteStatus = { account: this.state.account, sessions: [], devices: [] };
		if (!this.state.account || !this.serve) {
			return fallback;
		}
		const result = await this.ask(['status', '--json']);
		if (result.code !== 0) {
			this.options.log.warn(`[volt account] status: ${cliError(result.stderr, result.code)}`);
			return fallback;
		}
		const status = toStatus(parseJsonOutput(result.stdout));
		return status.account ? status : { ...status, account: this.state.account };
	}

	async revoke(deviceId: string): Promise<void> {
		// Never a flag: the CLI would read `--state …` as one.
		if (!/^[A-Za-z0-9][\w.:-]{0,199}$/.test(deviceId)) {
			throw new Error('That is not a device id.');
		}
		const result = await this.ask(['revoke', deviceId]);
		if (result.code !== 0) {
			throw new Error(cliError(result.stderr, result.code));
		}
		this._onDidChangeDevices.fire({ kind: 'session-closed', deviceId });
	}

	/** Stops the bridge and a sign-in that waits (on quit). */
	async shutdown(): Promise<void> {
		this.disposed = true;
		await this.cancelSignIn();
		await this.stopBridge();
	}

	override dispose(): void {
		this.disposed = true;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
		}
		this.login?.child.kill('SIGTERM');
		this.serve?.child.kill('SIGTERM');
		super.dispose();
	}
}
