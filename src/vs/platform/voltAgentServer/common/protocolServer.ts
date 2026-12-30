/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { AgentServerEventLog, IEventLogLimits } from './eventLog.js';
import {
	AGENT_SERVER_PROTOCOL_VERSION, AgentServerCapability, AgentServerClientFrame, AgentServerCloseCode, AgentServerRemoteError, AgentServerTopic, DEFAULT_TOPICS,
	hearsTopic, IAgentServerCall, IAgentServerHello, IAgentServerReturn, IAgentServerSnapshot, IAgentServerWelcome, isValidHello, parseFrame, toAgentServerError
} from './protocol.js';

/** A topic whose last client left this recently still has its events logged: that client may resume. */
export const UNHEARD_GRACE_MS = 2 * 60_000;

/** One accepted socket, whatever carries it (WebSocket in production, in-memory in tests). */
export interface IServerSocket {
	send(text: string): void;
	close(code: number, reason: string): void;
	/** Bytes queued and not yet written; used to cut off clients that can't keep up. */
	readonly bufferedAmount: number;
	readonly onMessage: Event<string>;
	readonly onClose: Event<void>;
}

/**
 * Who a token belongs to. `owner`: the server's own token (Volt windows, the browser on this
 * machine). `device`: a phone or browser paired with a one-time code; it can use every chat but
 * cannot pair or revoke other devices.
 */
export type AgentServerRole = 'owner' | 'device';

export interface IAgentServerAuth {
	readonly role: AgentServerRole;
	/** The paired device the token was issued to. */
	readonly deviceId?: string;
	/** What the token may do; the server's own token and owner sessions may do everything. */
	readonly scopes?: readonly AgentServerTokenScope[];
	/** When the token stops working unless it is refreshed (`/api/auth/refresh`). */
	readonly expiresAt?: number;
}

/**
 * `agent`: the socket and the browser workbench (chats, files, terminals). `usage`: only another
 * machine's read of this one's usage (`/api/usage`).
 */
export type AgentServerTokenScope = 'agent' | 'usage';

export interface IAgentServerClientInfo {
	readonly connectionId: number;
	readonly kind: IAgentServerHello['client']['kind'];
	readonly clientId: string;
	readonly capabilities: readonly AgentServerCapability[];
	readonly connectedAt: number;
	readonly role: AgentServerRole;
	readonly deviceId?: string;
}

/** What a method handler gets besides its params. */
export interface IAgentServerCallContext {
	readonly client: IAgentServerClientInfo;
}

export type AgentServerMethod = (ctx: IAgentServerCallContext, ...params: unknown[]) => unknown;

export interface IAgentServerProtocolOptions {
	readonly token: string;
	/** Other tokens the server accepts (paired devices). The server's own `token` is always `owner`. */
	readonly authorize?: (token: string) => IAgentServerAuth | undefined;
	readonly epoch: string;
	readonly serverVersion: string;
	readonly pid: number;
	/** The full replicated state; taken synchronously so no event can slip between it and the stream. */
	readonly snapshot: () => Omit<IAgentServerSnapshot, 'seq' | 'epoch'>;
	readonly logLimits?: IEventLogLimits;
	/** A client whose unsent bytes exceed this is disconnected and resumes later. */
	readonly maxBufferedBytes?: number;
	/** A socket that hasn't said hello by then is closed. */
	readonly helloTimeoutMs?: number;
	readonly now?: () => number;
}

interface IClient {
	readonly info: IAgentServerClientInfo;
	readonly socket: IServerSocket;
	readonly topics: ReadonlySet<AgentServerTopic>;
	/** The seq of the last event sent to this client (the next one's `after`). */
	lastSent: number;
}

export interface IClientCallOptions {
	/** Clients it accepts (the window that has the chat open) come before the others. */
	readonly prefer?: (connectionId: number) => boolean;
	/** Rejects with code `Timeout` when the client has not answered by then. */
	readonly timeoutMs?: number;
}

interface IPendingClientCall {
	readonly resolve: (value: unknown) => void;
	readonly reject: (err: unknown) => void;
	readonly connectionId: number;
}

/** Results whose JSON their method already has (see {@link withResultJson}). */
const resultJson = new WeakMap<object, string>();

/**
 * Marks a method's result as already serialized: `json` must be exactly `JSON.stringify(result)`.
 * The return frame is then built around it instead of serializing the result again; a transcript
 * returned by `session.open` was the largest single cost in the server while chats opened.
 */
export function withResultJson<T extends object>(result: T, json: string): T {
	resultJson.set(result, json);
	return result;
}

/** Compares token strings without leaking where they differ through timing. */
export function tokensEqual(a: string, b: string): boolean {
	let diff = a.length ^ b.length;
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
	}
	return diff === 0;
}

/**
 * The server half of the protocol: authenticates sockets, welcomes them with a replay or a
 * snapshot, publishes sequenced events to every client, routes calls to registered methods, and
 * calls clients that advertised a capability.
 */
export class AgentServerProtocol extends Disposable {

	readonly log: AgentServerEventLog;
	private readonly clients = new Map<number, IClient>();
	/** Listeners of every accepted socket, said hello or not; released on close or dispose. */
	private readonly socketListeners = new Map<number, IDisposable[]>();
	private readonly methods = new Map<string, AgentServerMethod>();
	private readonly pendingClientCalls = new Map<number, IPendingClientCall>();
	private nextConnectionId = 1;
	private nextClientCallId = 1;
	private readonly now: () => number;
	/** When a client last heard each topic (see {@link publishIfHeard}). */
	private readonly heardAt = new Map<AgentServerTopic, number>();
	/** The newest `seq` after which an event of the topic was dropped unheard. */
	private readonly droppedAfter = new Map<AgentServerTopic, number>();

	private readonly _onDidChangeClients = this._register(new Emitter<void>());
	readonly onDidChangeClients: Event<void> = this._onDidChangeClients.event;

	constructor(private readonly options: IAgentServerProtocolOptions) {
		super();
		this.log = new AgentServerEventLog(options.epoch, options.logLimits);
		this.now = options.now ?? Date.now;
	}

	get epoch(): string {
		return this.options.epoch;
	}

	listClients(): IAgentServerClientInfo[] {
		return [...this.clients.values()].map(client => client.info);
	}

	registerMethod(name: string, method: AgentServerMethod): IDisposable {
		this.methods.set(name, method);
		return toDisposable(() => {
			if (this.methods.get(name) === method) {
				this.methods.delete(name);
			}
		});
	}

	registerMethods(service: string, methods: Record<string, AgentServerMethod>): IDisposable {
		const disposables = Object.entries(methods).map(([name, method]) => this.registerMethod(`${service}.${name}`, method));
		return toDisposable(() => disposables.forEach(d => d.dispose()));
	}

	hasMethod(name: string): boolean {
		return this.methods.has(name);
	}

	/** Appends an event to the log and sends it to every client subscribed to its topic. */
	publish(topic: AgentServerTopic, data: unknown): number {
		const stored = this.log.append(topic, data);
		for (const client of this.clients.values()) {
			if (hearsTopic(client.topics, topic)) {
				this.sendEvent(client, stored.seq, stored.text);
			}
		}
		return stored.seq;
	}

	/**
	 * Publishes `data()` only when the topic has a client to go to, now or lately (one that left
	 * less than {@link UNHEARD_GRACE_MS} ago may resume). Otherwise the event is neither built nor
	 * logged, and a client that later resumes across it is sent a snapshot instead of a replay.
	 */
	publishIfHeard(topic: AgentServerTopic, data: () => unknown): number | undefined {
		const now = this.now();
		let heard = false;
		for (const client of this.clients.values()) {
			if (hearsTopic(client.topics, topic)) {
				heard = true;
				break;
			}
		}
		if (heard) {
			this.heardAt.set(topic, now);
		} else if (now - (this.heardAt.get(topic) ?? -Infinity) >= UNHEARD_GRACE_MS) {
			this.droppedAfter.set(topic, this.log.seq);
			return undefined;
		}
		return this.publish(topic, data());
	}

	/**
	 * The newest connected client that can do `capability`, preferring desktop windows. With
	 * `prefer`, a client it accepts (the window that has the chat open) comes before the others.
	 */
	clientWith(capability: AgentServerCapability, prefer?: (connectionId: number) => boolean): IAgentServerClientInfo | undefined {
		if (prefer) {
			const preferred = this.bestClient(capability, prefer);
			if (preferred) {
				return preferred;
			}
		}
		return this.bestClient(capability);
	}

	private bestClient(capability: AgentServerCapability, filter?: (connectionId: number) => boolean): IAgentServerClientInfo | undefined {
		let best: IAgentServerClientInfo | undefined;
		for (const { info } of this.clients.values()) {
			if (!info.capabilities.includes(capability) || (filter && !filter(info.connectionId))) {
				continue;
			}
			if (!best || (info.kind === 'desktop' && best.kind !== 'desktop') || (info.kind === best.kind && info.connectedAt >= best.connectedAt)) {
				best = info;
			}
		}
		return best;
	}

	/** Calls a client that advertised `capability`. Rejects when none is connected or it drops. */
	callClient<T>(capability: AgentServerCapability, method: string, params: readonly unknown[], options?: IClientCallOptions): Promise<T> {
		const target = this.clientWith(capability, options?.prefer);
		return this.callConnection<T>(target?.connectionId ?? -1, method, params, options?.timeoutMs);
	}

	/**
	 * Calls one connected client (the one that offered what is being asked for). With `timeoutMs`,
	 * a window that never answers (a hung renderer) rejects with code `Timeout` instead of waiting forever.
	 */
	callConnection<T>(connectionId: number, method: string, params: readonly unknown[], timeoutMs?: number): Promise<T> {
		const client = this.clients.get(connectionId);
		if (!client) {
			return Promise.reject(new AgentServerRemoteError('NoClient', `No Volt window is connected that can handle ${method}. Open Volt and try again.`));
		}
		return new Promise<T>((resolve, reject) => {
			const id = this.nextClientCallId++;
			const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
				if (this.pendingClientCalls.delete(id)) {
					reject(new AgentServerRemoteError('Timeout', `The Volt window did not answer ${method} within ${Math.round(timeoutMs / 1000)}s.`));
				}
			}, timeoutMs);
			const settle = <A>(fn: (arg: A) => void) => (arg: A) => {
				clearTimeout(timer);
				fn(arg);
			};
			this.pendingClientCalls.set(id, { resolve: settle(resolve as (value: unknown) => void), reject: settle(reject), connectionId: client.info.connectionId });
			const frame: IAgentServerCall = { t: 'call', id, method, params };
			this.sendText(client, JSON.stringify(frame));
		});
	}

	/**
	 * Takes ownership of a new socket; it must say hello first. `session`: who the socket's upgrade
	 * request was signed in as (a browser's session cookie), for a page that was given no token: its
	 * hello carries `sessionToken` instead.
	 */
	accept(socket: IServerSocket, session?: { readonly auth: IAgentServerAuth; readonly sessionToken: string }): void {
		const connectionId = this.nextConnectionId++;
		let client: IClient | undefined;
		const timer = setTimeout(() => {
			if (!client) {
				socket.close(AgentServerCloseCode.BadHello, 'no hello');
			}
		}, this.options.helloTimeoutMs ?? 10_000);
		const listeners: IDisposable[] = [];
		this.socketListeners.set(connectionId, listeners);
		listeners.push(socket.onMessage(text => {
			if (!client) {
				client = this.onHello(connectionId, socket, text, session);
				if (client) {
					clearTimeout(timer);
				}
				return;
			}
			this.onClientFrame(client, text);
		}));
		listeners.push(toDisposable(() => clearTimeout(timer)));
		listeners.push(socket.onClose(() => {
			this.releaseSocket(connectionId);
			if (client && this.clients.get(connectionId) === client) {
				this.clients.delete(connectionId);
				this.noteHeard(client);
				for (const [id, call] of this.pendingClientCalls) {
					if (call.connectionId === connectionId) {
						this.pendingClientCalls.delete(id);
						call.reject(new AgentServerRemoteError('Disconnected', 'The Volt window that was handling this call disconnected.'));
					}
				}
				this._onDidChangeClients.fire();
			}
		}));
	}

	private releaseSocket(connectionId: number): void {
		const listeners = this.socketListeners.get(connectionId);
		this.socketListeners.delete(connectionId);
		listeners?.forEach(l => l.dispose());
	}

	/** Disconnects the clients `filter` picks (a revoked device). */
	closeWhere(filter: (info: IAgentServerClientInfo) => boolean, code: number, reason: string): number {
		let closed = 0;
		for (const client of [...this.clients.values()]) {
			if (filter(client.info)) {
				client.socket.close(code, reason);
				closed++;
			}
		}
		return closed;
	}

	/** Closes every client (the server is stopping). */
	closeAll(reason = 'server shutting down'): void {
		for (const client of [...this.clients.values()]) {
			client.socket.close(AgentServerCloseCode.ShuttingDown, reason);
		}
	}

	private onHello(connectionId: number, socket: IServerSocket, text: string, session?: { readonly auth: IAgentServerAuth; readonly sessionToken: string }): IClient | undefined {
		const frame = parseFrame<AgentServerClientFrame>(text);
		if (!isValidHello(frame)) {
			socket.close(AgentServerCloseCode.BadHello, 'expected hello');
			return undefined;
		}
		const auth: IAgentServerAuth | undefined = tokensEqual(frame.token, this.options.token) ? { role: 'owner' }
			: session && tokensEqual(frame.token, session.sessionToken) ? session.auth
				: this.options.authorize?.(frame.token);
		if (!auth) {
			socket.close(AgentServerCloseCode.Unauthorized, 'bad token');
			return undefined;
		}
		if (frame.protocol !== AGENT_SERVER_PROTOCOL_VERSION) {
			socket.close(AgentServerCloseCode.ProtocolMismatch, `server speaks protocol ${AGENT_SERVER_PROTOCOL_VERSION}`);
			return undefined;
		}
		const client: IClient = {
			info: {
				connectionId,
				kind: frame.client.kind,
				clientId: frame.client.id,
				capabilities: [...(frame.client.capabilities ?? [])],
				connectedAt: this.now(),
				role: auth.role,
				...(auth.deviceId ? { deviceId: auth.deviceId } : {}),
			},
			socket,
			topics: new Set(frame.client.topics ?? DEFAULT_TOPICS),
			lastSent: 0,
		};
		// Welcome and replay synchronously: nothing else runs on this thread in between, so the
		// client sees every event exactly once whether it resumed or loaded the snapshot.
		const decision = this.log.resume(frame.resume);
		// Events of its topics were dropped while nobody heard them: replaying the rest would leave a hole.
		const missed = [...client.topics].some(topic => hearsTopic(client.topics, topic) && (this.droppedAfter.get(topic) ?? -1) >= (frame.resume?.seq ?? Infinity));
		if (decision.kind === 'replay' && !missed) {
			const welcome: IAgentServerWelcome = { t: 'welcome', epoch: this.log.epoch, seq: this.log.seq, resumed: true, serverVersion: this.options.serverVersion, pid: this.options.pid };
			socket.send(JSON.stringify(welcome));
			client.lastSent = frame.resume!.seq;
			for (const stored of decision.events) {
				if (hearsTopic(client.topics, stored.topic)) {
					this.sendEvent(client, stored.seq, stored.text);
				}
			}
		} else {
			const snapshot: IAgentServerSnapshot = { ...this.options.snapshot(), seq: this.log.seq, epoch: this.log.epoch };
			const welcome: IAgentServerWelcome = { t: 'welcome', epoch: this.log.epoch, seq: this.log.seq, resumed: false, snapshot, serverVersion: this.options.serverVersion, pid: this.options.pid };
			socket.send(JSON.stringify(welcome));
			client.lastSent = this.log.seq;
		}
		this.clients.set(connectionId, client);
		this._onDidChangeClients.fire();
		return client;
	}

	private onClientFrame(client: IClient, text: string): void {
		const frame = parseFrame<AgentServerClientFrame>(text);
		if (!frame) {
			return;
		}
		if (frame.t === 'call') {
			void this.onCall(client, frame);
		} else if (frame.t === 'ret') {
			this.onClientReturn(client, frame);
		}
	}

	private async onCall(client: IClient, call: IAgentServerCall): Promise<void> {
		let ret: IAgentServerReturn;
		let json: string | undefined;
		const method = typeof call.method === 'string' ? this.methods.get(call.method) : undefined;
		if (!method) {
			ret = { t: 'ret', id: call.id, ok: false, error: { code: 'NoMethod', message: `Unknown method ${String(call.method)}.` } };
		} else {
			try {
				const result = await method({ client: client.info }, ...(Array.isArray(call.params) ? call.params : []));
				ret = { t: 'ret', id: call.id, ok: true, result };
				json = result !== null && typeof result === 'object' ? resultJson.get(result) : undefined;
			} catch (err) {
				ret = { t: 'ret', id: call.id, ok: false, error: toAgentServerError(err) };
			}
		}
		if (this.clients.get(client.info.connectionId) === client) {
			if (json === undefined) {
				this.sendText(client, JSON.stringify(ret));
			} else {
				// The frame without its result, then the result's JSON as its last key (where `ret` has it).
				const head = JSON.stringify({ t: 'ret', id: call.id, ok: true });
				this.sendText(client, `${head.slice(0, -1)},"result":${json}}`);
			}
		}
	}

	private onClientReturn(client: IClient, ret: IAgentServerReturn): void {
		const pending = this.pendingClientCalls.get(ret.id);
		if (!pending || pending.connectionId !== client.info.connectionId) {
			return;
		}
		this.pendingClientCalls.delete(ret.id);
		if (ret.ok) {
			pending.resolve(ret.result);
		} else {
			pending.reject(new AgentServerRemoteError(ret.error?.code ?? 'Error', ret.error?.message ?? 'The client call failed.'));
		}
	}

	/** Sends a stored event frame with this client's `after` spliced in (no re-serialization). */
	private sendEvent(client: IClient, seq: number, text: string): void {
		const after = client.lastSent;
		client.lastSent = seq;
		this.sendText(client, `{"after":${after},${text.slice(1)}`);
	}

	private sendText(client: IClient, text: string): void {
		const max = this.options.maxBufferedBytes ?? 32 * 1024 * 1024;
		if (client.socket.bufferedAmount > max) {
			// It resumes from its last applied event once it reconnects.
			this.clients.delete(client.info.connectionId);
			this.noteHeard(client);
			client.socket.close(AgentServerCloseCode.Overflow, 'client too slow');
			this._onDidChangeClients.fire();
			return;
		}
		client.socket.send(text);
	}

	/** A client that leaves heard its topics until now: their events stay logged a while for its resume. */
	private noteHeard(client: IClient): void {
		const now = this.now();
		for (const topic of client.topics) {
			if (hearsTopic(client.topics, topic)) {
				this.heardAt.set(topic, now);
			}
		}
	}

	override dispose(): void {
		this.closeAll();
		for (const call of this.pendingClientCalls.values()) {
			call.reject(new AgentServerRemoteError('ShuttingDown', 'The agent server is stopping.'));
		}
		this.pendingClientCalls.clear();
		for (const connectionId of [...this.socketListeners.keys()]) {
			this.releaseSocket(connectionId);
		}
		this.clients.clear();
		super.dispose();
	}
}
