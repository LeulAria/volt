/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// This browser's session with one computer: the peer connection, and Volt's own client running
// on top of it. The client is the one the phone app uses (`@volt/client-core`); here its socket
// and its few HTTP requests are streams of the peer connection instead of network connections.

import { type ISavedEnvironment, type IWebSocketLike, VoltClient } from '@volt/client-core';
import { PeerLink } from '../client/link.mjs';
import { watchWake } from '../client/reconnect.mjs';
import { unb64u } from '../shared/bytes.mjs';
import { SignalClient } from '../client/signal.mjs';
import { api } from './api';
import { API_BASE } from './env';
import { clientStorage, type IDeviceIdentity, type IKnownComputer, knownComputer, saveComputer } from './storage';

/** A name no resolver answers: requests to it never leave the page except through the peer connection. */
const PEER_HOST_SUFFIX = '.peer.volt.invalid';

interface IGrant {
	readonly token: string;
	readonly deviceId: string;
	readonly environmentId: string;
	readonly label: string;
	readonly expiresAt: number;
}

const sessionsByOrigin = new Map<string, RemoteSession>();
const nativeFetch = globalThis.fetch.bind(globalThis);

/** `fetch` for the whole page: a request to a computer's peer address goes through its connection. */
function installFetch(): void {
	if ((globalThis.fetch as unknown as { voltPeer?: boolean }).voltPeer) {
		return;
	}
	const wrapped = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		const match = /^https:\/\/([a-z0-9-]+\.peer\.volt\.invalid)(\/[^#]*)?/i.exec(url);
		const session = match ? sessionsByOrigin.get(match[1].toLowerCase()) : undefined;
		if (!match) {
			return nativeFetch(input, init);
		}
		if (!session) {
			return Promise.reject(new TypeError('Not connected to that computer.'));
		}
		const headers: Record<string, string> = {};
		new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined)).forEach((value, name) => { headers[name] = value; });
		const body = init?.body;
		return session.link.fetch(match[2] ?? '/', {
			method: init?.method ?? 'GET',
			headers,
			body: typeof body === 'string' || body instanceof Uint8Array || body instanceof ArrayBuffer ? body : body === undefined || body === null ? undefined : String(body),
			...(init?.signal ? { signal: init.signal } : {}),
		});
	};
	(wrapped as unknown as { voltPeer: boolean }).voltPeer = true;
	globalThis.fetch = wrapped as typeof fetch;
}

let signalClient: SignalClient | undefined;
let signalWake: (() => void) | undefined;
let iceCache: { servers: RTCIceServer[]; until: number } | undefined;

/** How the control plane signals (`/api/config`), remembered so a launch does not ask before it can start. */
const TRANSPORT_KEY = 'volt-web.signal';
/** The relay's addresses, for this tab, until they run out: a reload does not ask again. */
const ICE_KEY = 'volt-web.ice';

function rememberedTransport(): 'ws' | 'http' | undefined {
	try {
		const saved = localStorage.getItem(TRANSPORT_KEY);
		return saved === 'ws' || saved === 'http' ? saved : undefined;
	} catch {
		return undefined;
	}
}

/** The page's one signaling socket, shared by every connection it makes. */
export function signaling(identity: IDeviceIdentity): SignalClient {
	if (!signalClient) {
		const remembered = rememberedTransport();
		signalClient = new SignalClient({
			// The control plane says which transport (`/api/config`): getvolt.dev signals over HTTP.
			// What it said last time is used at once; it is asked again behind the launch.
			base: API_BASE,
			...(remembered ? { transport: remembered } : {}),
			url: `${location.origin.replace(/^http/, 'ws')}${API_BASE}/api/signal`,
			identity,
			checkSession: () => api.session().then(() => true, err => (err as { status?: number }).status !== 401),
		});
		signalClient.start();
		void api.config().then(config => {
			const transport = config.signal === 'http' ? 'http' : 'ws';
			try {
				localStorage.setItem(TRANSPORT_KEY, transport);
			} catch {
				// no storage here: asked each time
			}
			// It changed since it was remembered: this page signals the old way until it is loaded again.
		}, () => undefined);
		// The network came back or changed, the tab is looked at again, the page came out of the
		// back/forward cache: do not sit out a long wait, or a poll begun before it. Watched once,
		// for whichever client the page has.
		signalWake ??= watchWake(() => signalClient?.nudge());
	}
	return signalClient;
}

export function stopSignaling(): void {
	signalClient?.stop();
	signalClient = undefined;
	iceCache = undefined;
	try {
		sessionStorage.removeItem(ICE_KEY);
	} catch {
		// nothing kept
	}
}

async function iceServers(): Promise<RTCIceServer[]> {
	if (!iceCache) {
		try {
			const saved = JSON.parse(sessionStorage.getItem(ICE_KEY) ?? 'null') as { servers: RTCIceServer[]; until: number } | null;
			if (saved && Array.isArray(saved.servers) && typeof saved.until === 'number') {
				iceCache = saved;
			}
		} catch {
			// nothing usable kept
		}
	}
	if (iceCache && iceCache.until > Date.now()) {
		return iceCache.servers;
	}
	try {
		const { iceServers: servers, ttl } = await api.ice();
		iceCache = { servers, until: Date.now() + Math.max(30, ttl / 2) * 1000 };
		try {
			sessionStorage.setItem(ICE_KEY, JSON.stringify(iceCache));
		} catch {
			// kept for this page only
		}
		return servers;
	} catch {
		return [];
	}
}

export interface IRemoteSessionOptions {
	readonly identity: IDeviceIdentity;
	readonly computer: IKnownComputer;
	/** The ticket of a QR code: first connection only. */
	readonly pairing?: { readonly pairId: string; readonly secret: string };
	readonly relayOnly?: boolean;
	/** Run Volt's own client (`@volt/client-core`) on the connection. False when the computer's workbench is shown instead. */
	readonly client?: boolean;
}

export class RemoteSession {

	readonly link: PeerLink;
	client: VoltClient | undefined;
	computer: IKnownComputer;
	private readonly origin: string;
	private readonly listeners = new Set<() => void>();
	private disposed = false;
	private regranted = 0;

	constructor(private readonly options: IRemoteSessionOptions) {
		installFetch();
		this.computer = options.computer;
		// The id is case sensitive and a host name is not: name the computer by the id's bytes in hex.
		this.origin = `${[...unb64u(options.computer.id)].map(byte => byte.toString(16).padStart(2, '0')).join('')}${PEER_HOST_SUFFIX}`;
		sessionsByOrigin.set(this.origin, this);
		this.link = new PeerLink({
			signal: signaling(options.identity),
			identity: options.identity,
			desktop: { id: options.computer.id, publicKey: options.computer.publicKey, name: options.computer.name },
			...(options.pairing ? { pairing: options.pairing } : {}),
			wantGrant: () => !this.computer.environment?.token,
			iceServers,
			name: options.identity.name,
			kind: options.identity.kind,
			...(options.relayOnly ? { relayOnly: true } : {}),
		});
		this.link.onGrant((grant: IGrant) => void this.onGrant(grant));
		this.link.onState(state => {
			if (state === 'ready') {
				void this.onReady();
			}
			this.changed();
		});
		// Registered after signaling's own watcher (`signaling` above), so signaling asks again first
		// and the link's new offer is answered through a poll that is alive.
		this.offWake = watchWake(reason => {
			this.link.nudge(reason);
			if (document.visibilityState === 'visible') {
				this.client?.resume();
			}
		});
	}

	private readonly offWake: () => void;

	start(): void {
		this.link.start();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private changed(): void {
		this.listeners.forEach(listener => listener());
	}

	private async onGrant(grant: IGrant): Promise<void> {
		const environment: ISavedEnvironment = {
			environmentId: grant.environmentId,
			label: grant.label || this.computer.name,
			token: grant.token,
			tokenExpiresAt: grant.expiresAt,
			deviceId: grant.deviceId,
			role: 'device',
			routes: [{ baseUrl: `https://${this.origin}`, kind: 'public' }],
			addedAt: Date.now(),
		};
		await this.saveComputer({ environment });
		// A client built on the old token cannot use the new one: make it again.
		this.client?.dispose();
		this.client = undefined;
		this.startClient();
		this.changed();
	}

	/** The Volt device token the computer gave this browser, if any. */
	get token(): string | undefined {
		return this.computer.environment?.token;
	}

	/** The computer renewed the token (the workbench's session cookie): keep the new one. */
	async setToken(token: string): Promise<void> {
		const environment = this.computer.environment;
		if (environment && environment.token !== token) {
			await this.saveComputer({ environment: { ...environment, token } });
			this.changed();
		}
	}

	/** Asks the computer for a new token and resolves when it came (or after `timeoutMs`). */
	regrant(timeoutMs = 15_000): Promise<boolean> {
		const before = this.token;
		this.link.requestGrant();
		return new Promise(resolve => {
			const timer = setTimeout(() => { off(); resolve(false); }, timeoutMs);
			const off = this.onChange(() => {
				if (this.token && this.token !== before) {
					clearTimeout(timer);
					off();
					resolve(true);
				}
			});
		});
	}

	private async onReady(): Promise<void> {
		await this.saveComputer({ name: this.link.desktopName ?? this.computer.name, lastConnectedAt: Date.now() });
		this.startClient();
	}

	private async saveComputer(patch: Partial<IKnownComputer>): Promise<void> {
		// What is stored may be newer than what this session started with (the token was refreshed).
		const stored = await knownComputer(this.computer.id).catch(() => undefined);
		this.computer = { ...(stored ?? this.computer), ...this.computer, ...patch };
		await saveComputer(this.computer);
	}

	private startClient(): void {
		const environment = this.computer.environment;
		if (this.disposed || this.client || !environment?.token || this.options.client === false) {
			return;
		}
		const client = this.client = new VoltClient({
			environment,
			clientKind: 'web',
			clientId: this.options.identity.id,
			storage: clientStorage(this.computer.id),
			resolveBaseUrl: async () => `https://${this.origin}`,
			createSocket: url => this.link.socket(new URL(url).pathname) as unknown as IWebSocketLike,
			onDidChangeEnvironment: next => void this.saveComputer({ environment: next }),
		});
		client.subscribe('status', () => {
			const status = client.getStatus().connection;
			// Volt on the computer no longer takes this browser's token (it ran out, or the entry was
			// removed and made again): a browser the computer still trusts is given a new one.
			if (status.phase === 'blocked' && status.error?.code === 'Unauthorized' && this.client === client && this.regranted < 2) {
				this.regranted++;
				this.link.requestGrant();
			}
			this.changed();
		});
		void client.start();
		this.changed();
	}

	dispose(): void {
		this.disposed = true;
		this.offWake();
		this.client?.dispose();
		this.client = undefined;
		this.link.close();
		sessionsByOrigin.delete(this.origin);
	}
}
