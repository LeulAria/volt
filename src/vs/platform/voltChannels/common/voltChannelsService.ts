/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { VoltChannelRole } from './channelStore.js';
import type { IVoltChannelDescriptor, VoltChannelKind, VoltChannelState } from './voltChannels.js';

export type { VoltChannelRole } from './channelStore.js';

export const IVoltChannelsService = createDecorator<IVoltChannelsService>('voltChannelsService');

/** A chat app Volt can connect to, as the Connected page lists it. */
export interface IVoltChannelCatalogEntry extends IVoltChannelDescriptor {
	/** How far it was checked. */
	readonly stage: 'beta' | 'preview';
}

export interface IVoltChannelWebhookState {
	/** The address to enter in the app's console. */
	readonly url?: string;
	/** Why deliveries do not arrive now. */
	readonly problem?: string;
}

export interface IVoltChannelConnection {
	readonly kind: VoltChannelKind;
	readonly label: string;
	readonly state: VoltChannelState;
	/** Why the last result did not arrive as it should, to show next to the state. */
	readonly problem?: string;
	/** For an app that only delivers to a public address. */
	readonly webhook?: IVoltChannelWebhookState;
	/** The project new work goes to when a message names none (a project's id). */
	readonly defaultProject?: string;
	/** The fields that are not secret, to fill the form again. */
	readonly values: Readonly<Record<string, string>>;
}

export interface IVoltChannelMember {
	readonly kind: VoltChannelKind;
	/** The app's stable id. Decide by this, never by the name. */
	readonly id: string;
	readonly name: string;
	readonly role: VoltChannelRole;
	readonly state: 'pending' | 'approved' | 'blocked';
	/** While pending: the code the person sees in the app, to compare. */
	readonly code?: string;
	readonly codeExpiresAt?: number;
	/** Projects (ids) a member may start work in besides the app's default one. An owner may use every project. */
	readonly projects?: readonly string[];
	readonly at: number;
}

export interface IVoltChannelsState {
	/** False where no agent server runs: apps need one. */
	readonly available: boolean;
	readonly connections: readonly IVoltChannelConnection[];
	readonly people: readonly IVoltChannelMember[];
}

export interface IVoltChannelConnectOptions {
	readonly defaultProject?: string;
}

/**
 * Chat apps as Volt's windows see them. The agent server holds the connections; only Volt on this
 * computer (and its browser, signed in as the owner) may call these.
 */
export interface IVoltChannelsService {
	readonly _serviceBrand: undefined;
	/** Connections, people or codes changed: read {@link getState} again. */
	readonly onDidChange: Event<void>;
	catalog(): Promise<readonly IVoltChannelCatalogEntry[]>;
	getState(): Promise<IVoltChannelsState>;
	/** `values`: the descriptor's fields by id. A secret left out keeps the one saved before. */
	connect(kind: VoltChannelKind, values: Readonly<Record<string, string>>, options?: IVoltChannelConnectOptions): Promise<void>;
	/** Also forgets the app's people, threads and tokens. */
	disconnect(kind: VoltChannelKind): Promise<void>;
	setDefaultProject(kind: VoltChannelKind, projectId: string | undefined): Promise<void>;
	/** Approves someone waiting, always as a member. */
	approve(kind: VoltChannelKind, personId: string): Promise<void>;
	/** The same, by the code the person reads out. */
	approveCode(code: string): Promise<void>;
	/**
	 * Makes an approved person an owner: they steer every task and answer approvals. Confirm it with the
	 * user first, showing the app and the stable id, since anyone can take any name.
	 */
	makeOwner(kind: VoltChannelKind, personId: string): Promise<void>;
	makeMember(kind: VoltChannelKind, personId: string): Promise<void>;
	/** Replaces the projects a member may name besides the app's default one. */
	setPersonProjects(kind: VoltChannelKind, personId: string, projectIds: readonly string[]): Promise<void>;
	block(kind: VoltChannelKind, personId: string): Promise<void>;
}

/** On the agent server's `server` topic: something changed. It says no more, since other devices hear it too. */
export const CHANNELS_CHANGED_NOTICE = 'channels.changed';
