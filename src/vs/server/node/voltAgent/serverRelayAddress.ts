/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { Event } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IVoltRelayConnectStatus, IVoltTunnelStatus } from '../../../platform/voltAgentServer/common/protocol.js';
import { writeFileAtomic } from '../../../platform/voltAgentServer/node/agentServerFiles.js';
import { IVoltRelayState } from '../../../platform/voltRelay/common/voltRelay.js';

const RETRY_MS = 15_000;

interface IRelayAddressFile {
	readonly on?: boolean;
	/** The tunnel was opened for the relay, so turning the relay off closes it too. */
	readonly ownsTunnel?: boolean;
}

/** What this needs of `VoltRelayService`. */
export interface IRelayAddressRelay {
	readonly onDidChangeState: Event<IVoltRelayState>;
	getState(): Promise<IVoltRelayState>;
	request<T>(method: string, path: string, body?: unknown): Promise<T>;
}

/** What this needs of the Cloudflare tunnel (`ServerTunnels`). */
export interface IRelayAddressTunnel {
	readonly onDidChange: Event<void>;
	current(): IVoltTunnelStatus | undefined;
	/** Volt Link, when it runs: its gateway address is published instead of the Cloudflare tunnel's while it has one. */
	link?(): IVoltTunnelStatus | undefined;
	start(): Promise<unknown>;
	stop(): Promise<void>;
}

export interface IServerRelayAddressOptions {
	/** Where `relayAddress.json` lives (the server's own folder). */
	readonly dir: string;
	readonly environmentId: () => string;
	readonly label: string;
	readonly relay: IRelayAddressRelay;
	readonly tunnel: IRelayAddressTunnel;
	readonly logService: ILogService;
}

/**
 * This computer's fixed link on Volt Relay. Devices' traffic goes through a Cloudflare tunnel,
 * whose address changes each time it restarts; the relay keeps a link that never changes and says
 * where the tunnel is now. So a QR code or a paired phone keeps finding this computer from any
 * network, and the relay carries neither the traffic nor a pairing code.
 */
export class ServerRelayAddress extends Disposable {

	private config: IRelayAddressFile = {};
	private state: IVoltRelayState = { status: 'off' };
	private link: string | undefined;
	private error: string | undefined;
	/** `<relay url> <tunnel url>` the link was last pointed at, to publish only what changed. */
	private published: string | undefined;
	private publishing: Promise<void> | undefined;
	private again = false;
	private retry: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly options: IServerRelayAddressOptions) {
		super();
		this._register(options.relay.onDidChangeState(state => {
			const reconnected = state.status === 'online' && this.state.status !== 'online';
			this.state = state;
			if (reconnected) {
				// The relay may have been reset or replaced meanwhile: tell it again.
				this.published = undefined;
			}
			this.publish();
		}));
		this._register(options.tunnel.onDidChange(() => this.publish()));
		this._register(toDisposable(() => clearTimeout(this.retry)));
	}

	private get file(): string {
		return join(this.options.dir, 'relayAddress.json');
	}

	/** Picks up where the server left off. */
	async resume(): Promise<void> {
		this.state = await this.options.relay.getState();
		try {
			const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as IRelayAddressFile;
			this.config = parsed && typeof parsed === 'object' ? parsed : {};
		} catch {
			return;
		}
		this.publish();
	}

	/** The link for pairing codes, once it leads here. */
	url(): string | undefined {
		return this.status().state === 'on' ? this.link : undefined;
	}

	status(): IVoltRelayConnectStatus {
		const { url, relayName, status } = this.state;
		const base = { paired: status !== 'off', ...(url ? { host: url.replace(/^https?:\/\//, '') } : {}), ...(relayName ? { name: relayName } : {}) };
		if (!this.config.on || status === 'off') {
			return { ...base, state: 'off' };
		}
		const tunnel = this.tunnel();
		if (tunnel?.state === 'error') {
			return { ...base, state: 'error', error: tunnel.error ?? 'The tunnel stopped.' };
		}
		if (status === 'offline') {
			return { ...base, state: 'error', error: this.state.error ?? 'The relay does not answer.' };
		}
		if (this.error) {
			return { ...base, state: 'error', error: this.error };
		}
		if (tunnel?.state === 'on' && this.link && this.published === this.target()) {
			return { ...base, state: 'on', link: this.link };
		}
		return { ...base, state: 'starting' };
	}

	async start(): Promise<IVoltRelayConnectStatus> {
		this.state = await this.options.relay.getState();
		if (this.state.status === 'off') {
			throw new Error('Connect Volt to a relay first.');
		}
		const tunnel = this.tunnel();
		const needsTunnel = tunnel?.state !== 'on' && tunnel?.state !== 'starting';
		this.config = { on: true, ownsTunnel: needsTunnel || !!this.config.ownsTunnel };
		this.error = undefined;
		await this.save();
		if (needsTunnel) {
			await this.options.tunnel.start();
		}
		this.publish();
		return this.status();
	}

	async stop(): Promise<void> {
		const { on, ownsTunnel } = this.config;
		this.config = {};
		this.error = undefined;
		this.published = undefined;
		clearTimeout(this.retry);
		await this.save();
		if (on && this.state.status !== 'off') {
			await this.options.relay.request('DELETE', '/address').catch(err => this.options.logService.info('[volt agent server] could not clear the relay link', err instanceof Error ? err.message : err));
		}
		if (ownsTunnel) {
			await this.options.tunnel.stop();
		}
	}

	/** The user started or stopped the Cloudflare tunnel itself: it is theirs now. */
	async tunnelTaken(stopped: boolean): Promise<void> {
		if (!this.config.on) {
			return;
		}
		this.config = { on: true, ownsTunnel: false };
		if (stopped) {
			await this.stop();
		} else {
			await this.save();
		}
	}

	/** Where devices are sent: Volt Link's gateway while it is up, else the Cloudflare tunnel. */
	private tunnel(): IVoltTunnelStatus | undefined {
		const link = this.options.tunnel.link?.();
		return link?.state === 'on' && link.url ? link : this.options.tunnel.current();
	}

	private target(): string | undefined {
		const tunnel = this.tunnel();
		// Not before the tunnel was seen answering (or that check gave up): a device that asks for its
		// new name too early is told there is none, and remembers that for a while.
		return tunnel?.state === 'on' && tunnel.url && tunnel.reachable !== undefined && this.state.url ? `${this.state.url} ${tunnel.url}` : undefined;
	}

	private publish(): void {
		clearTimeout(this.retry);
		if (this.publishing) {
			this.again = true;
			return;
		}
		const target = this.target();
		const url = this.tunnel()?.url;
		if (!this.config.on || this.state.status !== 'online' || !target || !url || this.published === target) {
			return;
		}
		this.publishing = (async () => {
			try {
				const { link } = await this.options.relay.request<{ link?: string }>('PUT', '/address', { url, environmentId: this.options.environmentId(), name: this.options.label });
				if (!link || !this.config.on) {
					return;
				}
				this.link = link;
				this.published = target;
				this.error = undefined;
				this.options.logService.info('[volt agent server] the relay link points to this computer');
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				this.error = /^No route /.test(message) ? 'This relay is too old for this. Update it to the relay that ships with this Volt, then try again.' : message;
				this.options.logService.warn('[volt agent server] could not publish the relay link:', message);
				this.retry = setTimeout(() => this.publish(), RETRY_MS);
			}
		})().finally(() => {
			this.publishing = undefined;
			if (this.again) {
				this.again = false;
				this.publish();
			}
		});
	}

	private async save(): Promise<void> {
		try {
			await fs.mkdir(this.options.dir, { recursive: true, mode: 0o700 });
			await writeFileAtomic(this.file, JSON.stringify(this.config, undefined, '\t'), 0o600);
		} catch (err) {
			this.options.logService.warn('[volt agent server] could not save the relay link', err);
		}
	}
}
