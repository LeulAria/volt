/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/**
 * Volt's getvolt.dev account (docs/volt/p2p-getvolt.md section 6). The main process drives the
 * `volt-peer` CLI (apps/volt-web/bin/volt-peer.mjs): it signs in, keeps the P2P bridge (`serve`)
 * running while signed in, and asks the bridge for pairing codes, devices and removals. Windows
 * reach it through {@link IVoltSiteAccountService}, which keeps the account at hand.
 */

export const VOLT_SITE_ACCOUNT_CHANNEL_NAME = 'voltSiteAccount';

/** The site's address: its control plane is `<site>/p2p`, its browser client `<site>/connect`. */
/**
 * The agent server's read of the account this computer signed in to getvolt.dev with, for a browser
 * workbench (it has no main process to ask). It carries the account's address, name and picture only,
 * never the computer's session token.
 */
export const VOLT_COMPUTER_ACCOUNT_CHANNEL_NAME = 'voltComputerAccount';

export interface IVoltComputerAccountService {
	/** Undefined while the computer is signed out. */
	getAccount(): Promise<IVoltSiteAccount | undefined>;
}

export const VOLT_SITE_URL_SETTING = 'volt.account.siteUrl';
export const VOLT_SITE_DEFAULT_URL = 'https://getvolt.dev';

/** Turns the agent server on when it is off (asks first), starts it and then the bridge. Desktop only. */
export const VOLT_SITE_CONNECT_COMMAND_ID = 'volt.account.connectBridge';

/** The site's origin from the setting's value: no trailing slash, the default for anything that is not http(s). */
export function voltSiteUrl(value: unknown): string {
	const text = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
	return /^https?:\/\/[^\s/]+/.test(text) ? text : VOLT_SITE_DEFAULT_URL;
}

export interface IVoltSiteAccount {
	readonly email: string;
	readonly name?: string;
	/** The Google picture. */
	readonly image?: string;
	/** The control plane the computer signed in to (`<site>/p2p`). */
	readonly url: string;
}

/**
 * The bridge between this computer and the site:
 * - `off`: not running (signed out, or stopped),
 * - `needsServer`: the agent server is off, so devices would have nothing to reach,
 * - `connecting` / `online`: reaching the site / reachable by devices,
 * - `offline`: the site can not be reached (it retries), or the bridge stopped and restarts.
 */
export type VoltSiteBridgeState = 'off' | 'needsServer' | 'connecting' | 'online' | 'offline';

export interface IVoltSiteAccountState {
	/** False when this build has no `volt-peer` (release packaging is not done yet). */
	readonly available: boolean;
	readonly account: IVoltSiteAccount | undefined;
	/** A sign-in waits on the browser. */
	readonly signingIn: boolean;
	readonly bridge: VoltSiteBridgeState;
	/** Why the bridge is offline, in the CLI's words. */
	readonly bridgeError?: string;
}

export interface IVoltSiteSession {
	readonly sid: string;
	readonly deviceId: string;
	readonly name?: string;
	/** `connecting`, `handshake`, `challenged`, `ready`, `closed`. */
	readonly phase?: string;
	/** Through a TURN relay rather than directly. */
	readonly relayed?: boolean;
	readonly startedAt?: number;
}

export interface IVoltSiteDevice {
	readonly id: string;
	readonly name: string;
	readonly kind?: string;
	readonly pairedAt?: number;
	readonly lastSeenAt?: number;
	readonly revoked: boolean;
}

export interface IVoltSiteStatus {
	readonly account: IVoltSiteAccount | undefined;
	readonly deviceId?: string;
	readonly name?: string;
	readonly signaling?: string;
	readonly sessions: readonly IVoltSiteSession[];
	readonly devices: readonly IVoltSiteDevice[];
}

export interface IVoltSitePairing {
	readonly pairId?: string;
	/** `<site>/connect#v=1&…`: what the QR code holds. */
	readonly link: string;
	readonly expiresAt: number;
}

/** What the bridge said happened: a device connected or left, or a pairing code was scanned. */
export interface IVoltSiteDeviceEvent {
	readonly kind: 'session' | 'session-closed' | 'pairing-claimed';
	readonly deviceId?: string;
	readonly name?: string;
}

export const IVoltSiteAccountMainService = createDecorator<IVoltSiteAccountMainService>('voltSiteAccountMainService');

/** The main process's side (the channel's shape). */
export interface IVoltSiteAccountMainService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeState: Event<IVoltSiteAccountState>;
	readonly onDidChangeDevices: Event<IVoltSiteDeviceEvent>;
	getState(): Promise<IVoltSiteAccountState>;
	/** Opens the browser to sign in; resolves once the CLI has the session. Rejects when cancelled. */
	signIn(): Promise<IVoltSiteAccount>;
	cancelSignIn(): Promise<void>;
	/** Stops the bridge, ends the session on the site and forgets it here. */
	signOut(): Promise<void>;
	/** Starts the bridge when signed in and the agent server is on (it starts the server too). */
	startBridge(): Promise<void>;
	/** A one-time pairing code from the running bridge. */
	createPairing(): Promise<IVoltSitePairing>;
	status(): Promise<IVoltSiteStatus>;
	revoke(deviceId: string): Promise<void>;
}

export const IVoltSiteAccountService = createDecorator<IVoltSiteAccountService>('voltSiteAccountService');

/** The window's side: the main process's service with the account at hand. */
export interface IVoltSiteAccountService {
	readonly _serviceBrand: undefined;
	/** Undefined while signed out (and until the first state arrives). */
	readonly account: IVoltSiteAccount | undefined;
	readonly state: IVoltSiteAccountState;
	readonly onDidChange: Event<void>;
	readonly onDidChangeDevices: Event<IVoltSiteDeviceEvent>;
	signIn(): Promise<IVoltSiteAccount>;
	cancelSignIn(): Promise<void>;
	signOut(): Promise<void>;
	startBridge(): Promise<void>;
	createPairing(): Promise<IVoltSitePairing>;
	status(): Promise<IVoltSiteStatus>;
	revoke(deviceId: string): Promise<void>;
}

const INITIAL_STATE: IVoltSiteAccountState = { available: true, account: undefined, signingIn: false, bridge: 'off' };

/** {@link IVoltSiteAccountService} over the main process's service (a channel proxy in a window). */
export class VoltSiteAccountClient extends Disposable implements IVoltSiteAccountService {

	declare readonly _serviceBrand: undefined;

	private _state = INITIAL_STATE;
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	readonly onDidChangeDevices: Event<IVoltSiteDeviceEvent>;

	constructor(private readonly main: IVoltSiteAccountMainService) {
		super();
		this.onDidChangeDevices = main.onDidChangeDevices;
		this._register(main.onDidChangeState(state => this.update(state)));
		main.getState().then(state => this.update(state), () => { /* the main process is going away */ });
	}

	get state(): IVoltSiteAccountState { return this._state; }
	get account(): IVoltSiteAccount | undefined { return this._state.account; }

	private update(state: IVoltSiteAccountState): void {
		this._state = state;
		this._onDidChange.fire();
	}

	async signIn(): Promise<IVoltSiteAccount> {
		const account = await this.main.signIn();
		// The state event may still be on its way; the account is known now.
		if (!this._state.account) {
			this.update({ ...this._state, account, signingIn: false });
		}
		return account;
	}

	cancelSignIn(): Promise<void> { return this.main.cancelSignIn(); }
	signOut(): Promise<void> { return this.main.signOut(); }
	startBridge(): Promise<void> { return this.main.startBridge(); }
	createPairing(): Promise<IVoltSitePairing> { return this.main.createPairing(); }
	status(): Promise<IVoltSiteStatus> { return this.main.status(); }
	revoke(deviceId: string): Promise<void> { return this.main.revoke(deviceId); }
}
