/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findLast } from '../../../base/common/arraysFind.js';
import { Sequencer } from '../../../base/common/async.js';
import { VoltChannelKind } from './voltChannels.js';

/** Where the store's files live. `append` and `write` resolve once the bytes are safe. */
export interface IChannelFiles {
	read(name: string): Promise<string | undefined>;
	/** Replaces the file as a whole: a reader never sees half of it. */
	write(name: string, text: string): Promise<void>;
	append(name: string, text: string): Promise<void>;
}

/** A connected app. Its secrets are in the secret store and never here. */
export interface IChannelConnectionRecord {
	readonly kind: VoltChannelKind;
	/** New for every connect: another bot may number its deliveries like the last one did. */
	readonly id: string;
	/** The non-secret fields. */
	readonly values: Readonly<Record<string, string>>;
	readonly defaultProject?: string;
	readonly at: number;
}

export type VoltChannelRole = 'owner' | 'member';

export interface IChannelPersonRecord {
	readonly kind: VoltChannelKind;
	/** The app's stable id. The name is only shown: people can change theirs. */
	readonly id: string;
	readonly name: string;
	readonly role: VoltChannelRole;
	readonly state: 'pending' | 'approved' | 'blocked';
	/** While pending: the code the person was shown, and when it stops working. */
	readonly code?: string;
	readonly codeExpiresAt?: number;
	/** Projects (ids) a member may start work in besides the app's own. An owner may use every project. */
	readonly projects?: readonly string[];
	readonly at: number;
}

/** A thread and the root chat that works on it. */
export interface IChannelBindingRecord {
	readonly kind: VoltChannelKind;
	readonly conversation: string;
	readonly thread?: string;
	readonly chatId: string;
	/** Who started the thread (their stable id): a member steers only their own. */
	readonly startedBy: string;
	readonly startedMessageId?: string;
	readonly at: number;
	/** The chat was archived and the thread was told. */
	readonly closedAt?: number;
	/** Work asked for in the thread that has no result there yet. */
	readonly open?: IChannelOpenWork;
}

export interface IChannelOpenWork {
	/** The turn the thread's "started" message stands for. */
	readonly turnId: string;
	/** The chat's last finished turn when it was asked: a result has to be newer. */
	readonly after?: string;
	/** Messages that joined it since. */
	readonly added?: number;
}

/** One question or approval that waits for a button. Single use. */
export interface IChannelLedgerRecord {
	readonly id: string;
	readonly kind: 'approval' | 'question';
	/** What each button's opaque id stands for: `allow`, `deny` or an option's id. */
	readonly choices: Readonly<Record<string, string>>;
	/** Who asked for the work. */
	readonly senderId: string;
	readonly channel: VoltChannelKind;
	readonly conversation: string;
	readonly thread?: string;
	readonly chatId: string;
	readonly requestId: string;
	/** Of what is asked: a request that changed under its id is refused. */
	readonly argsHash: string;
	readonly expiresAt: number;
	readonly usedAt?: number;
}

/**
 * How far an outgoing message got.
 * - `intent`: about to be sent. Found after a crash, it may have arrived: it is not sent again.
 * - `unsure`: the app did not answer. The same.
 * - `retry`: the app certainly did not take it.
 */
export type ChannelOutState = 'intent' | 'sent' | 'unsure' | 'retry' | 'failed';

export interface IChannelOutRecord {
	readonly state: ChannelOutState;
	readonly messageId?: string;
	readonly thread?: string;
}

type LogEntry =
	| { readonly t: 'seen'; readonly k: string }
	| { readonly t: 'out'; readonly k: string; readonly s: ChannelOutState; readonly m?: string; readonly th?: string }
	| { readonly t: 'mem'; readonly k: string; readonly v?: string };

interface IStoreTables {
	readonly connections: IChannelConnectionRecord[];
	readonly people: IChannelPersonRecord[];
	readonly bindings: IChannelBindingRecord[];
	readonly ledger: IChannelLedgerRecord[];
}

type Table = keyof IStoreTables;

export const CHANNEL_STORE_VERSION = 1;
const LOG_FILE = 'channels.log';
const TABLE_FILES: Readonly<Record<Table, string>> = {
	connections: 'channel-connections.json',
	people: 'channel-people.json',
	bindings: 'channel-threads.json',
	ledger: 'channel-approvals.json',
};
export const CHANNEL_STORE_FILES: readonly string[] = [LOG_FILE, ...Object.values(TABLE_FILES)];

export interface IChannelStoreLimits {
	readonly seen: number;
	readonly out: number;
	readonly people: number;
	readonly bindings: number;
	readonly ledger: number;
	/** Log lines before it is rewritten with only what is kept. */
	readonly lines: number;
}

const DEFAULT_LIMITS: IChannelStoreLimits = { seen: 5_000, out: 3_000, people: 500, bindings: 1_000, ledger: 300, lines: 20_000 };

const isText = (value: unknown): value is string => typeof value === 'string';

function hasText(item: unknown, ...keys: string[]): boolean {
	return !!item && typeof item === 'object' && keys.every(key => isText((item as Record<string, unknown>)[key]));
}

const VALID: Readonly<Record<Table, (item: unknown) => boolean>> = {
	connections: item => hasText(item, 'kind', 'id') && !!(item as IChannelConnectionRecord).values && typeof (item as IChannelConnectionRecord).values === 'object',
	people: item => hasText(item, 'kind', 'id', 'name') && ['owner', 'member'].includes((item as IChannelPersonRecord).role) && ['pending', 'approved', 'blocked'].includes((item as IChannelPersonRecord).state)
		&& ((item as IChannelPersonRecord).projects === undefined || (Array.isArray((item as IChannelPersonRecord).projects) && (item as IChannelPersonRecord).projects!.every(isText))),
	bindings: item => hasText(item, 'kind', 'conversation', 'chatId', 'startedBy'),
	ledger: item => hasText(item, 'id', 'channel', 'conversation', 'chatId', 'requestId', 'argsHash', 'senderId') && !!(item as IChannelLedgerRecord).choices,
};

/** Drops the oldest of a map's entries past `max`. */
function trim(map: Map<string, unknown> | Set<string>, max: number): void {
	for (const key of map.keys()) {
		if (map.size <= max) {
			return;
		}
		map.delete(key);
	}
}

/** Drops the oldest items that may go until one more fits in `max`. False, with nothing dropped, when too few may. */
function makeRoom<T>(items: T[], max: number, mayGo: (item: T) => boolean): boolean {
	const excess = items.length + 1 - max;
	if (excess <= 0) {
		return true;
	}
	const going = new Set(items.filter(mayGo).slice(0, excess));
	if (going.size < excess) {
		return false;
	}
	items.splice(0, items.length, ...items.filter(item => !going.has(item)));
	return true;
}

/**
 * What channels remember: small versioned tables, and one append-only log for what must be on disk
 * before anything happens (a delivery that was taken, a message about to go out). Every write goes
 * through one queue, so an app's own position is never saved ahead of the delivery it covers.
 */
export class ChannelStore {

	private readonly queue = new Sequencer();
	private readonly limits: IChannelStoreLimits;
	private readonly tables: IStoreTables = { connections: [], people: [], bindings: [], ledger: [] };
	private readonly seen = new Set<string>();
	private readonly outgoing = new Map<string, IChannelOutRecord>();
	private readonly memory = new Map<string, string>();
	private lines = 0;
	private loaded: Promise<void> | undefined;

	constructor(private readonly files: IChannelFiles, limits: Partial<IChannelStoreLimits> = {}) {
		this.limits = { ...DEFAULT_LIMITS, ...limits };
	}

	/** Reads the files once. Throws for files of a newer Volt, which must not be overwritten. */
	load(): Promise<void> {
		return this.loaded ??= this.queue.queue(() => this.read());
	}

	private async read(): Promise<void> {
		for (const table of Object.keys(TABLE_FILES) as Table[]) {
			const text = await this.files.read(TABLE_FILES[table]);
			if (!text) {
				continue;
			}
			let data: { readonly version?: unknown; readonly items?: unknown } | undefined;
			try {
				data = JSON.parse(text);
			} catch {
				// Kept for a person to look at. Starting empty is safe: nobody is approved.
				await this.files.write(`${TABLE_FILES[table]}.unreadable`, text);
				continue;
			}
			if (typeof data?.version === 'number' && data.version > CHANNEL_STORE_VERSION) {
				throw new Error(`${TABLE_FILES[table]} was written by a newer version of Volt`);
			}
			(this.tables[table] as unknown[]).push(...(Array.isArray(data?.items) ? data.items : []).filter(VALID[table]));
		}
		const log = await this.files.read(LOG_FILE) ?? '';
		for (const line of log.split('\n')) {
			if (line) {
				this.lines++;
				try {
					this.apply(JSON.parse(line) as LogEntry);
				} catch {
					// The last line of a write that a crash cut short.
				}
			}
		}
		if (log && !log.endsWith('\n') || this.lines > this.limits.lines) {
			await this.compact();
		}
	}

	private apply(entry: LogEntry): void {
		if (!isText(entry?.k)) {
			return;
		}
		switch (entry.t) {
			case 'seen':
				this.seen.add(entry.k);
				trim(this.seen, this.limits.seen);
				return;
			case 'out':
				this.outgoing.delete(entry.k);
				this.outgoing.set(entry.k, { state: entry.s, messageId: entry.m, thread: entry.th });
				trim(this.outgoing, this.limits.out);
				return;
			case 'mem':
				if (entry.v === undefined) {
					this.memory.delete(entry.k);
				} else {
					this.memory.set(entry.k, entry.v);
				}
		}
	}

	private log(entry: LogEntry): Promise<void> {
		return this.queue.queue(async () => {
			await this.files.append(LOG_FILE, `${JSON.stringify(entry)}\n`);
			if (++this.lines > this.limits.lines) {
				await this.compact();
			}
		});
	}

	private async compact(): Promise<void> {
		const entries: LogEntry[] = [
			...[...this.seen].map((k): LogEntry => ({ t: 'seen', k })),
			...[...this.outgoing].map(([k, record]): LogEntry => ({ t: 'out', k, s: record.state, m: record.messageId, th: record.thread })),
			...[...this.memory].map(([k, v]): LogEntry => ({ t: 'mem', k, v })),
		];
		await this.files.write(LOG_FILE, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
		this.lines = entries.length;
	}

	/** Records a delivery on disk. False when it was recorded before: it must not act again. */
	async take(key: string): Promise<boolean> {
		if (this.seen.has(key)) {
			return false;
		}
		const entry: LogEntry = { t: 'seen', k: key };
		this.apply(entry);
		try {
			await this.log(entry);
		} catch (err) {
			this.seen.delete(key);
			throw err;
		}
		return true;
	}

	out(key: string): IChannelOutRecord | undefined {
		return this.outgoing.get(key);
	}

	async setOut(key: string, record: IChannelOutRecord): Promise<void> {
		const entry: LogEntry = { t: 'out', k: key, s: record.state, m: record.messageId, th: record.thread };
		this.apply(entry);
		await this.log(entry);
	}

	remembered(key: string): string | undefined {
		return this.memory.get(key);
	}

	async remember(key: string, value: string | undefined): Promise<void> {
		const entry: LogEntry = { t: 'mem', k: key, v: value };
		this.apply(entry);
		await this.log(entry);
	}

	private save(table: Table): Promise<void> {
		return this.queue.queue(() => this.files.write(TABLE_FILES[table], JSON.stringify({ version: CHANNEL_STORE_VERSION, items: this.tables[table] }, undefined, '\t')));
	}

	/** Resolves once everything asked so far is written. */
	flush(): Promise<void> {
		return this.queue.queue(async () => undefined);
	}

	//#region Tables

	get connections(): readonly IChannelConnectionRecord[] {
		return this.tables.connections;
	}

	setConnection(record: IChannelConnectionRecord): Promise<void> {
		this.put('connections', record, item => item.kind === record.kind);
		return this.save('connections');
	}

	/** Forgets an app with its people, threads and waiting approvals: ids of another server or workspace may be the same. */
	async removeConnection(kind: VoltChannelKind): Promise<void> {
		this.drop('connections', item => item.kind === kind);
		this.drop('people', item => item.kind === kind);
		this.drop('bindings', item => item.kind === kind);
		this.drop('ledger', item => item.channel === kind);
		// People first: a crash in between must not leave access behind.
		await Promise.all([this.save('people'), this.save('bindings'), this.save('ledger'), this.save('connections')]);
	}

	get people(): readonly IChannelPersonRecord[] {
		return this.tables.people;
	}

	person(kind: VoltChannelKind, id: string): IChannelPersonRecord | undefined {
		return this.tables.people.find(item => item.kind === kind && item.id === id);
	}

	/** False when the list is full of people the owner decided about: someone new is refused, nobody is forgotten. */
	async setPerson(record: IChannelPersonRecord): Promise<boolean> {
		if (!this.person(record.kind, record.id) && !makeRoom(this.tables.people, this.limits.people, item => item.state === 'pending')) {
			return false;
		}
		this.put('people', record, item => item.kind === record.kind && item.id === record.id);
		await this.save('people');
		return true;
	}

	removePeople(match: (item: IChannelPersonRecord) => boolean): Promise<void> {
		return this.drop('people', match) ? this.save('people') : Promise.resolve();
	}

	get bindings(): readonly IChannelBindingRecord[] {
		return this.tables.bindings;
	}

	/** The newest chat of a thread: "new task:" in an app without threads puts a second one on it. */
	binding(kind: VoltChannelKind, conversation: string, thread: string | undefined): IChannelBindingRecord | undefined {
		return findLast(this.tables.bindings, item => item.kind === kind && item.conversation === conversation && item.thread === thread);
	}

	bindingOf(chatId: string): IChannelBindingRecord | undefined {
		return this.tables.bindings.find(item => item.chatId === chatId);
	}

	/** False when every thread kept still waits for a result: a new one is refused, none is forgotten. */
	async setBinding(record: IChannelBindingRecord): Promise<boolean> {
		const at = this.tables.bindings.findIndex(item => item.chatId === record.chatId);
		if (at >= 0) {
			this.tables.bindings[at] = record;
		} else if (makeRoom(this.tables.bindings, this.limits.bindings, item => !item.open)) {
			this.tables.bindings.push(record);
		} else {
			return false;
		}
		await this.save('bindings');
		return true;
	}

	removeBinding(chatId: string): Promise<void> {
		return this.drop('bindings', item => item.chatId === chatId) ? this.save('bindings') : Promise.resolve();
	}

	get ledger(): readonly IChannelLedgerRecord[] {
		return this.tables.ledger;
	}

	setLedger(record: IChannelLedgerRecord): Promise<void> {
		this.put('ledger', record, item => item.id === record.id);
		this.tables.ledger.splice(0, Math.max(0, this.tables.ledger.length - this.limits.ledger));
		return this.save('ledger');
	}

	private put<T extends Table>(table: T, record: IStoreTables[T][number], same: (item: IStoreTables[T][number]) => boolean): void {
		this.drop(table, same);
		(this.tables[table] as IStoreTables[T][number][]).push(record);
	}

	private drop<T extends Table>(table: T, match: (item: IStoreTables[T][number]) => boolean): boolean {
		const items = this.tables[table] as IStoreTables[T][number][];
		const kept = items.filter(item => !match(item));
		const changed = kept.length !== items.length;
		items.splice(0, items.length, ...kept);
		return changed;
	}

	//#endregion
}
