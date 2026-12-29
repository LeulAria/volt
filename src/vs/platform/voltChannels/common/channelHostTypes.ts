/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import type { IChannelLedgerOptions } from './channelLedger.js';
import type { IChannelPairingOptions } from './channelPeople.js';
import type { VoltChannelRole } from './channelStore.js';
import type { IVoltChannelIO, IVoltChannelProvider, VoltChannelKind } from './voltChannels.js';

/** What the channel host needs from the rest of Volt. The agent server implements these; tests stand in. */

export interface IChannelProject {
	readonly id: string;
	readonly name: string;
}

export interface IChannelProjects {
	/** The project a message names with a `#handle`; undefined when it names none, or it is not clear which. */
	resolve(text: string): IChannelProject | undefined;
	get(id: string): IChannelProject | undefined;
}

export interface IChannelPrompt {
	/** What the agent reads: the message, wrapped and labelled. */
	readonly text: string;
	/** What the chat shows. */
	readonly display: string;
	readonly sender: { readonly name: string; readonly role: VoltChannelRole; readonly app: string };
}

export interface IChannelChatStart {
	readonly chatId: string;
	readonly turnId: string;
	readonly title: string;
	readonly project: IChannelProject;
	readonly prompt: IChannelPrompt;
	/** `person` is the app's stable id of who asked. */
	readonly origin: { readonly kind: VoltChannelKind; readonly conversation: string; readonly thread?: string; readonly person: string };
}

export interface IChannelChatStatus {
	readonly title: string;
	readonly archived: boolean;
	/** Nothing runs, waits or is queued, and Volt is not about to start it again. */
	readonly settled: boolean;
	/** The running turn. */
	readonly activeTurnId?: string;
	/** Why it is not going on (a usage limit), in a few words. */
	readonly note?: string;
	readonly last?: { readonly turnId: string; readonly outcome: 'done' | 'failed' | 'cancelled' | 'interrupted' };
}

/** Something a chat waits for a person on. */
export type ChannelPending =
	| {
		readonly kind: 'approval';
		readonly id: string;
		/** One line: what is asked. */
		readonly summary: string;
		/** Low enough a risk, and can be undone: only then may a button in an app answer it. */
		readonly reversible: boolean;
		/** Everything the answer would allow, for the hash. */
		readonly args: string;
	}
	| {
		readonly kind: 'question';
		readonly id: string;
		readonly prompt: string;
		/** One question with one choice; empty when it has to be answered in Volt. */
		readonly options: readonly { readonly id: string; readonly label: string }[];
		readonly allowText: boolean;
		readonly args: string;
	};

export interface IChannelChats {
	/** Ids of root chats whose state may have changed. */
	readonly onDidChange: Event<readonly string[]>;
	newId(): string;
	/** Makes the chat's stored state available to {@link status}. */
	load(chatId: string): Promise<void>;
	/** Undefined when the chat was deleted. */
	status(chatId: string): IChannelChatStatus | undefined;
	start(request: IChannelChatStart): Promise<void>;
	/** Through the chat's own queue: steers the running turn when it takes messages, else runs next. */
	send(chatId: string, prompt: IChannelPrompt, turnId: string): Promise<'started' | 'queued' | 'steered' | 'rejected'>;
	pending(chatId: string): readonly ChannelPending[];
	/** False when nothing waits for it any more. */
	decide(chatId: string, requestId: string, allow: boolean): boolean;
	answer(chatId: string, requestId: string, answer: { readonly optionId?: string; readonly text?: string }): boolean;
	link(chatId: string, turnId?: string): string;
}

export interface IChannelResultOptions {
	/** The room the app leaves for the message. */
	readonly maxLength: number;
	/** Where Open in Volt goes. */
	readonly openUrl: string;
}

/** A finished turn as Markdown that ends with Open in Volt. Undefined when there is nothing to tell. */
export type ChannelResultRenderer = (chatId: string, turnId: string, options: IChannelResultOptions) => Promise<string | undefined>;

export interface IChannelMissionControlRequest {
	readonly kind: VoltChannelKind;
	readonly person: { readonly id: string; readonly name: string; readonly role: VoltChannelRole };
	readonly prompt: IChannelPrompt;
}

/** A message that names no project. Mission Control answers it, or says where it belongs. */
export type ChannelMissionControl = (request: IChannelMissionControlRequest) => Promise<{ readonly reply: string } | { readonly project: string } | undefined>;

export interface IChannelSecrets {
	get(key: string): Promise<string | undefined>;
	set(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
}

/** A connected app that has to be delivered to at a public address. */
export interface IChannelWebhookApp {
	readonly kind: VoltChannelKind;
	readonly label: string;
	/** The headers the app is recognized by; they must arrive unchanged. Lower case. */
	readonly headers: readonly string[];
	/** The word the app sends once to check the address. */
	readonly verifyToken?: string;
}

export interface IChannelLease extends IDisposable {
	/** Another Volt took it over. */
	readonly onDidLose: Event<void>;
}

export interface IChannelLeases {
	/** Undefined while another Volt on this computer uses the same bot. */
	acquire(kind: VoltChannelKind, secrets: readonly string[]): Promise<IChannelLease | undefined>;
}

export interface IChannelHostOptions extends IChannelPairingOptions, IChannelLedgerOptions {
	readonly providers: readonly IVoltChannelProvider[];
	readonly chats: IChannelChats;
	readonly projects: IChannelProjects;
	readonly render: ChannelResultRenderer;
	readonly secrets: IChannelSecrets;
	readonly leases: IChannelLeases;
	/** `redact` takes the connection's tokens out of anything logged; `vault` keeps the tokens it renews by itself. */
	readonly createIO: (memory: IVoltChannelIO['memory'], redact: (text: string) => string, vault: NonNullable<IVoltChannelIO['vault']>) => IVoltChannelIO;
	readonly log: (message: string) => void;
}
