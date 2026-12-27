/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILogService } from '../../../log/common/log.js';
import { VOLT_TICKET_PROVIDERS, VoltTicketProvider } from '../../common/voltTickets.js';
import { IVoltTrackerConnection } from '../../common/voltTrackers.js';

/** Where the vault's one document is kept: encrypted on disk, or in the system's keychain. */
export interface ITrackerSecretStore {
	read(): Promise<string | undefined>;
	write(text: string): Promise<void>;
}

/** What a connection signs in with. Never leaves the process that holds the vault. */
export interface ITrackerSecret {
	/** A personal access token or API key. */
	readonly token?: string;
	/** Jira Cloud: the account's email (basic auth). */
	readonly email?: string;
	/** Trello: the API key the token belongs to. */
	readonly apiKey?: string;
	/** Merge: the linked account's token (`X-Account-Token`); `token` is the Merge API key. */
	readonly accountToken?: string;
	/** The grant ({@link ITrackerOAuthGrant}) the connection's token comes from. */
	readonly oauth?: { readonly grantId: string };
}

/**
 * One browser sign-in. Kept apart from the connections because one Atlassian grant covers every
 * Jira site the user picked: each site is a connection, all of them renew through this.
 */
export interface ITrackerOAuthGrant {
	readonly provider: VoltTicketProvider;
	readonly clientId: string;
	readonly clientSecret?: string;
	readonly accessToken: string;
	readonly refreshToken?: string;
	/** When the access token ends (ms); undefined when the tracker named no end. */
	readonly expiresAt?: number;
	readonly tokenUrl: string;
}

export interface ITrackerVaultRecord {
	/** The connection as the window sees it, minus what is only known while running (the rate limit). */
	readonly connection: IVoltTrackerConnection;
	readonly secret: ITrackerSecret;
	/** Where the API is when it is not the host's own (Jira through the Atlassian gateway). */
	readonly apiBase?: string;
}

interface IVaultData {
	readonly version: 1;
	connections: ITrackerVaultRecord[];
	grants: Record<string, ITrackerOAuthGrant>;
	/** Connections Volt would list on its own (the `gh` login) that the user disconnected. */
	hidden: string[];
}

const empty = (): IVaultData => ({ version: 1, connections: [], grants: {}, hidden: [] });

/** Whether a vault document holds anything that must not be written in the clear. */
export function trackerVaultHoldsSecrets(text: string): boolean {
	try {
		const data = JSON.parse(text) as Partial<IVaultData>;
		return Object.keys(data.grants ?? {}).length > 0 || (data.connections ?? []).some(item => Object.keys(item?.secret ?? {}).length > 0);
	} catch {
		return true;
	}
}

/**
 * The connections and their secrets, as one document in an {@link ITrackerSecretStore}. Loaded
 * once; every change is written whole, one write after the other. A change that cannot be written
 * is not kept in memory either, so what the vault says is what is stored.
 */
export class TrackerVault {

	private data: Promise<IVaultData> | undefined;
	private chain: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly store: ITrackerSecretStore,
		private readonly logService: ILogService,
	) { }

	async records(): Promise<readonly ITrackerVaultRecord[]> {
		return (await this.load()).connections;
	}

	async record(connectionId: string): Promise<ITrackerVaultRecord | undefined> {
		return (await this.load()).connections.find(item => item.connection.id === connectionId);
	}

	/** Adds the record, or replaces the one of the same connection. */
	put(record: ITrackerVaultRecord): Promise<void> {
		return this.change(data => {
			const replaced = data.connections.find(item => item.connection.id === record.connection.id);
			data.connections = [...data.connections.filter(item => item.connection.id !== record.connection.id), record];
			data.hidden = data.hidden.filter(id => id !== record.connection.id);
			dropUnusedGrants(data, replaced);
		});
	}

	/** Changes what a stored connection says about itself. Resolves false when there is no such connection. */
	async update(connectionId: string, change: (connection: IVoltTrackerConnection) => IVoltTrackerConnection): Promise<boolean> {
		let found = false;
		await this.change(data => {
			data.connections = data.connections.map(item => {
				if (item.connection.id !== connectionId) {
					return item;
				}
				found = true;
				return { ...item, connection: { ...change(item.connection), id: item.connection.id } };
			});
			return found;
		});
		return found;
	}

	/** Forgets the connection, its secret, and its grant when no other connection uses it. */
	remove(connectionId: string): Promise<void> {
		return this.change(data => {
			const removed = data.connections.find(item => item.connection.id === connectionId);
			data.connections = data.connections.filter(item => item.connection.id !== connectionId);
			dropUnusedGrants(data, removed);
			return !!removed;
		});
	}

	async grant(grantId: string): Promise<ITrackerOAuthGrant | undefined> {
		return (await this.load()).grants[grantId];
	}

	putGrant(grantId: string, grant: ITrackerOAuthGrant): Promise<void> {
		return this.change(data => {
			data.grants = { ...data.grants, [grantId]: grant };
		});
	}

	removeGrant(grantId: string): Promise<void> {
		return this.change(data => {
			if (!(grantId in data.grants) || data.connections.some(item => item.secret.oauth?.grantId === grantId)) {
				return false;
			}
			const { [grantId]: _, ...rest } = data.grants;
			data.grants = rest;
			return true;
		});
	}

	async isHidden(connectionId: string): Promise<boolean> {
		return (await this.load()).hidden.includes(connectionId);
	}

	setHidden(connectionId: string, hidden: boolean): Promise<void> {
		return this.change(data => {
			if (data.hidden.includes(connectionId) === hidden) {
				return false;
			}
			data.hidden = hidden ? [...data.hidden, connectionId] : data.hidden.filter(id => id !== connectionId);
			return true;
		});
	}

	private load(): Promise<IVaultData> {
		this.data ??= this.store.read().then(text => this.parse(text), () => {
			this.logService.warn('[volt-tickets] the stored tracker connections could not be read; starting with none');
			return empty();
		});
		return this.data;
	}

	private parse(text: string | undefined): IVaultData {
		if (!text) {
			return empty();
		}
		try {
			const raw = JSON.parse(text) as Partial<IVaultData> | null;
			if (!raw || typeof raw !== 'object' || !Array.isArray(raw.connections)) {
				throw new Error('not a vault');
			}
			const connections = raw.connections.filter((item): item is ITrackerVaultRecord => {
				const connection = item?.connection;
				return !!connection && typeof connection.id === 'string' && typeof connection.host === 'string'
					&& VOLT_TICKET_PROVIDERS.includes(connection.provider) && !!item.secret && typeof item.secret === 'object';
			});
			const grants = raw.grants && typeof raw.grants === 'object' ? { ...raw.grants } : {};
			return { version: 1, connections, grants, hidden: Array.isArray(raw.hidden) ? raw.hidden.filter(id => typeof id === 'string') : [] };
		} catch {
			// The content is not logged: it is, or was, credentials.
			this.logService.warn('[volt-tickets] the stored tracker connections are damaged; starting with none');
			return empty();
		}
	}

	/** Runs `mutate` on a copy and keeps it only once written. `mutate` returns false when it changed nothing. */
	private change(mutate: (data: IVaultData) => boolean | void): Promise<void> {
		const work = async () => {
			const current = await this.load();
			const next: IVaultData = { version: 1, connections: [...current.connections], grants: { ...current.grants }, hidden: [...current.hidden] };
			if (mutate(next) === false) {
				return;
			}
			await this.store.write(JSON.stringify(next));
			this.data = Promise.resolve(next);
		};
		const next = this.chain.then(work, work);
		this.chain = next.catch(() => undefined);
		return next;
	}
}

function dropUnusedGrants(data: IVaultData, gone: ITrackerVaultRecord | undefined): void {
	const grantId = gone?.secret.oauth?.grantId;
	if (grantId && !data.connections.some(item => item.secret.oauth?.grantId === grantId)) {
		const { [grantId]: _, ...rest } = data.grants;
		data.grants = rest;
	}
}
