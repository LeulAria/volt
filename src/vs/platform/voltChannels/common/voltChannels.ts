/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { IDisposable } from '../../../base/common/lifecycle.js';

/**
 * Chat apps as doors to Volt. A channel only moves messages: it connects outward (no public address),
 * reports what people write, and sends or edits messages. Who may command agents, which chat a thread
 * steers, what is sent and which approvals are allowed is decided once, in the channel host, for all
 * of them. A new app is one new file with an `IVoltChannel`, registered in the channel catalog.
 *
 * Incoming text is data. A channel never interprets it.
 */

export type VoltChannelKind =
	| 'telegram' | 'slack' | 'discord' | 'whatsapp' | 'gmail'
	| 'matrix' | 'mattermost' | 'signal' | 'zulip' | 'rocketchat' | 'irc' | 'twitch'
	| 'teams' | 'googlechat' | 'line' | 'imessage' | 'messenger' | 'bluesky' | 'mastodon' | 'ntfy';

/** One value the user pastes to connect (a token, an address). */
export interface IVoltChannelField {
	readonly id: string;
	readonly label: string;
	/** Where to find it, in one line. */
	readonly description?: string;
	readonly placeholder?: string;
	/** Kept in the secret store and never shown again, logged, or put in settings or chat history. */
	readonly secret?: boolean;
	readonly optional?: boolean;
	readonly default?: string;
}

export interface IVoltChannelCapabilities {
	/** A sent message can be changed in place. */
	readonly edit: boolean;
	readonly buttons: boolean;
	/** Replies stay together under one message or topic. Without it a direct message is one thread. */
	readonly threads: boolean;
	readonly maxLength: number;
}

/** What the catalog knows about an app before it is connected. */
export interface IVoltChannelDescriptor {
	readonly kind: VoltChannelKind;
	readonly label: string;
	/** What connecting it gives, in one sentence. */
	readonly description: string;
	/** `outbound`: works behind any router. `webhook`: the app only delivers to a public address (a relay or tunnel). */
	readonly transport: 'outbound' | 'webhook';
	readonly fields: readonly IVoltChannelField[];
	readonly capabilities: IVoltChannelCapabilities;
	/** The setup page under getvolt.dev/docs. */
	readonly docs: string;
	/** Something to paste in the app's console (Slack's app manifest). */
	readonly manifest?: string;
	/** An app Volt supports in an early form; the settings page says so. */
	readonly preview?: boolean;
	/** Why it cannot be connected. The app is listed, without fields, so people find the reason. */
	readonly unavailable?: string;
	/**
	 * No direct message reaches the bot, so someone new gets their code where they named it. Others can read
	 * it there, which gives them nothing: a code only tells the owner, in Volt, which account wrote.
	 */
	readonly pairsInRooms?: boolean;
	/** How a relay checks this app's deliveries before it holds them. Only with `transport: 'webhook'`. */
	readonly webhook?: IVoltChannelWebhook;
}

export interface IVoltChannelWebhook {
	/** The header with the HMAC-SHA256 of the raw body. */
	readonly signatureHeader: string;
	readonly signaturePrefix: string;
	readonly signatureEncoding: 'hex' | 'base64';
	/** The field whose value is the signing secret. */
	readonly secretField: string;
	/** The field with the word the app sends once, in a GET, to check the address (Meta's verify token). */
	readonly verifyField?: string;
}

/** A webhook delivery for {@link IVoltChannel.receive}. */
export interface IVoltChannelRequest {
	readonly method: string;
	/** Names in lower case. */
	readonly headers: Readonly<Record<string, string>>;
	readonly query: Readonly<Record<string, string>>;
	/** The body exactly as it arrived: the signature covers its bytes. */
	readonly body: string;
	/** The bytes of the body, where the host still has them: checked, and read, instead of `body`. */
	readonly rawBody?: Uint8Array;
	/** The relay checked the signature too. Channels still check it themselves, so a relay passes the signature header on. */
	readonly verified?: boolean;
}

export interface IVoltChannelResponse {
	readonly status: number;
	/** Plain text. */
	readonly body?: string;
}

export interface IVoltChannelPerson {
	/** The app's own stable id. Names can be changed by the person, so they never decide access. */
	readonly id: string;
	readonly name: string;
	readonly isBot?: boolean;
	/** The app cannot tell who wrote (ntfy): `id` stands for the whole topic. Never pair it or treat it as the owner. */
	readonly anonymous?: boolean;
}

export interface IVoltChannelMessage {
	/** The app's id for this delivery: the host drops one it has seen. */
	readonly id: string;
	/** Where to answer: a room, channel or direct message. */
	readonly conversation: string;
	/** The thread in it; absent when the app has none and the conversation itself is the thread. */
	readonly thread?: string;
	readonly from: IVoltChannelPerson;
	/** Plain text, with the bot's own mention taken out. */
	readonly text: string;
	/** A one to one conversation with the bot. */
	readonly direct: boolean;
	/** It names the bot. In a room, a message that does not and is in no known thread is ignored. */
	readonly mentioned: boolean;
	readonly at: number;
}

/** A button press. `action` is what the button was sent with. */
export interface IVoltChannelAction {
	readonly id: string;
	readonly conversation: string;
	readonly thread?: string;
	readonly messageId: string;
	readonly from: IVoltChannelPerson;
	readonly action: string;
}

export interface IVoltChannelButton {
	readonly label: string;
	/** Comes back in `IVoltChannelAction.action`. At most 60 characters (Telegram's limit is 64 bytes). */
	readonly action?: string;
	/** Opens a link instead. */
	readonly url?: string;
	readonly tone?: 'primary' | 'danger';
}

export interface IVoltChannelOutgoing {
	readonly conversation: string;
	readonly thread?: string;
	/** Markdown (bold, italic, code, fences, links, lists). The channel writes it in its app's own dialect, escaped. */
	readonly markdown: string;
	readonly buttons?: readonly IVoltChannelButton[];
}

export interface IVoltChannelSent {
	readonly messageId: string;
	/** The thread replies to this message arrive in, when the app starts one from it. */
	readonly thread?: string;
}

export type VoltChannelState =
	| { readonly kind: 'off' }
	| { readonly kind: 'connecting' }
	/** `account`: the bot's name, as people address it. */
	| { readonly kind: 'connected'; readonly account: string }
	| { readonly kind: 'retrying'; readonly message: string; readonly at: number }
	/** Needs the user (a revoked token, a missing permission): it does not retry by itself. */
	| { readonly kind: 'error'; readonly message: string };

export interface IVoltChannel extends IDisposable {
	readonly kind: VoltChannelKind;
	readonly state: VoltChannelState;
	readonly onDidChangeState: Event<VoltChannelState>;
	readonly onDidReceive: Event<IVoltChannelMessage>;
	readonly onDidAct: Event<IVoltChannelAction>;
	/** Connects and keeps itself connected, with backoff, until disposed. */
	start(): void;
	send(message: IVoltChannelOutgoing, token?: CancellationToken): Promise<IVoltChannelSent>;
	/** Changes a sent message in place; apps without `edit` send a new one. */
	edit(messageId: string, message: IVoltChannelOutgoing, token?: CancellationToken): Promise<void>;
	/** A delivery for an app with `transport: 'webhook'`: checked, answered, and reported through the events above. */
	receive?(request: IVoltChannelRequest): Promise<IVoltChannelResponse>;
}

/** What a channel may use, so tests can stand in for the network and the clock. */
export interface IVoltChannelIO {
	fetch(url: string, init?: { readonly method?: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string; readonly signal?: AbortSignal }): Promise<{ readonly status: number; readonly headers: { get(name: string): string | null }; text(): Promise<string> }>;
	/** Opens a WebSocket; undefined where the host has none. */
	socket(url: string, headers?: Readonly<Record<string, string>>): IVoltChannelSocket;
	/** Opens a TLS (or plain) line-based connection, for IRC, IMAP and SMTP. */
	connect(host: string, port: number, tls: boolean): Promise<IVoltChannelStream>;
	now(): number;
	delay(ms: number, token: CancellationToken): Promise<void>;
	/** Never pass message text, tokens or addresses that hold one. */
	log(message: string): void;
	/** Small state a channel needs after a restart (an update offset, a session to resume). */
	readonly memory: { get(key: string): string | undefined; set(key: string, value: string | undefined): void };
	/** The same, in the secret store: tokens an app renews by itself (Twitch, Bluesky). Without it they last until Volt restarts. */
	readonly vault?: { get(key: string): string | undefined; set(key: string, value: string | undefined): void };
}

export interface IVoltChannelSocket {
	readonly onOpen: Event<void>;
	readonly onMessage: Event<string>;
	readonly onClose: Event<{ readonly code: number; readonly reason: string }>;
	send(data: string): void;
	close(code?: number): void;
}

export interface IVoltChannelStream {
	/** Text as it arrives, decoded as UTF-8 across chunks; not cut into lines, and line ends are kept. */
	readonly onData: Event<string>;
	readonly onClose: Event<void>;
	write(data: string): void;
	close(): void;
}

/** One file per app exports this; the catalog lists them all. */
export interface IVoltChannelProvider {
	readonly descriptor: IVoltChannelDescriptor;
	/** `values`: the fields by id, secrets included. */
	create(values: Readonly<Record<string, string>>, io: IVoltChannelIO): IVoltChannel;
}
