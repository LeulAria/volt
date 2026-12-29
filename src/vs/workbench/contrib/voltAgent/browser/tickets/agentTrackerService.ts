/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer, RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltTicketRef, IVoltTicketService, ticketKey, ticketLabel, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import {
	IVoltTrackerConnection, IVoltTrackerConnectRequest, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange,
	IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerOAuthRequest, IVoltTrackerWorkspace, trackerConnectionId, VOLT_TRACKER_CAPABILITIES, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import {
	IAgentTrackerService, ITrackerAutomationRules, ITrackerChangeRecord, ITrackerIssueList, ITrackerPinnedContainer, ITrackerRead, TRACKER_AUTOMATION_FAILURE_SETTING,
	TRACKER_AUTOMATION_MERGE_SETTING, TRACKER_AUTOMATION_PR_LINK_SETTING, TRACKER_AUTOMATION_START_SETTING, TRACKER_OAUTH_CLIENTS_SETTING, TrackerChangeError, TrackerChangeSource,
} from './agentTrackers.js';
import { ICachedContainerMeta, packIssueCache, parseIssueCache } from '../../common/agentIssueCache.js';
import { applyIssueChange, IKnownIssueFields, PendingIssueChanges } from '../../common/agentIssueChanges.js';

const ACTIVE_CONNECTION_KEY = 'volt.tickets.activeConnection';
const PINNED_KEY = 'volt.tickets.pinned';
/** What the trackers last answered, for the next run to show at once. */
const ISSUE_CACHE_KEY = 'volt.tickets.issueCache';
const ISSUE_CACHE_SAVE_DELAY_MS = 5_000;

const STRUCTURE_FRESH_MS = 10 * 60_000;
const GROUPINGS_FRESH_MS = 2 * 60_000;
const ISSUE_FRESH_MS = 60_000;
const LIST_FRESH_MS = 60_000;
const CONTAINERS_MAX = 400;
const LISTS_MAX = 60;
const DETAILS_MAX = 300;
const CHANGES_MAX = 50;
const SYNCING_OFF_DELAY_MS = 150;
const OAUTH_TIMEOUT_MS = 5 * 60_000;

interface ICached<T> {
	value?: T;
	at?: number;
	reading?: Promise<T>;
	problem?: string;
	/** Kept from an earlier run with its long texts cut (see `cutCachedIssue`). */
	cut?: boolean;
}

/** The query without the parts that say which page: two views on one query share its list. */
export function trackerQueryKey(query: IVoltTrackerIssueQuery): string {
	const assignee = typeof query.assignee === 'object' ? `id:${query.assignee.id}` : query.assignee ?? '';
	return JSON.stringify([
		query.connectionId, query.workspaceId ?? '', query.containerId ?? '', query.grouping ? `${query.grouping.kind}:${query.grouping.id}` : '', assignee,
		[...(query.states ?? [])].sort(), (query.search ?? '').trim().toLowerCase(), [...(query.labels ?? [])].sort(), query.updatedSince ?? 0, query.sort ?? '',
	]);
}

/** One query's issues, shared by every view that asked for it. */
class SharedIssueList {
	issues: readonly IVoltTrackerIssue[] = [];
	loading = false;
	refreshing = false;
	total: number | undefined;
	problem: string | undefined;
	cursor: string | undefined;
	/** When it was last asked for, answered or not. */
	at: number | undefined;
	/** When `issues` were read. */
	readAt: number | undefined;
	refs = 0;
	/** Pages read so far. */
	pages = 0;
	/** Raised when the connection goes: an answer to an older read is dropped. */
	generation = 0;
	reading: Promise<void> | undefined;
	readonly onDidChange = new Emitter<void>();

	constructor(readonly key: string, readonly query: IVoltTrackerIssueQuery) { }

	get stale(): boolean {
		return this.at === undefined || Date.now() - this.at >= LIST_FRESH_MS;
	}
}

export class AgentTrackerService extends Disposable implements IAgentTrackerService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections = this._onDidChangeConnections.event;
	private readonly _onDidChangePinned = this._register(new Emitter<string>());
	readonly onDidChangePinned = this._onDidChangePinned.event;
	private readonly _onDidChangeIssues = this._register(new Emitter<readonly string[]>());
	readonly onDidChangeIssues = this._onDidChangeIssues.event;
	private readonly _onDidRecordChange = this._register(new Emitter<ITrackerChangeRecord>());
	readonly onDidRecordChange = this._onDidRecordChange.event;
	private readonly _onDidChangeSyncing = this._register(new Emitter<void>());
	readonly onDidChangeSyncing = this._onDidChangeSyncing.event;

	readonly whenReady: Promise<void>;

	private known: readonly IVoltTrackerConnection[] = [];
	connectionsProblem: string | undefined;
	/** The user's changes not answered yet. Lists and details hold what the tracker said; views get these on top. */
	private readonly pending = new PendingIssueChanges();
	/** The answer each waiting change will get, shared by the changes that joined it. */
	private readonly waiting = new Map<number, Promise<IVoltTrackerIssueDetail>>();
	/** Issues being deleted: no list shows them. */
	private readonly deleting = new Set<string>();
	private readonly saveCache = this._register(new RunOnceScheduler(() => this.storeCache(), ISSUE_CACHE_SAVE_DELAY_MS));
	private readonly structure = new Map<string, ICached<unknown>>();
	private readonly details = new Map<string, ICached<IVoltTrackerIssueDetail>>();
	private readonly lists = new Map<string, SharedIssueList>();
	/** Changes to one issue run one after another. */
	private readonly changing = new Map<string, Promise<unknown>>();
	private readonly synced = new Map<string, number>();
	private changes: ITrackerChangeRecord[] = [];
	private inFlight = 0;
	private isSyncing = false;
	private readonly syncingOff = this._register(new RunOnceScheduler(() => this.setSyncing(false), SYNCING_OFF_DELAY_MS));
	private readonly poll = this._register(new IntervalTimer());

	constructor(
		@IVoltTicketService private readonly api: IVoltTicketService,
		@IStorageService private readonly storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IHostService private readonly hostService: IHostService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IProductService private readonly productService: IProductService,
	) {
		super();
		this.loadCache();
		this._register(this.storageService.onWillSaveState(() => {
			if (this.saveCache.isScheduled()) {
				this.saveCache.cancel();
				this.storeCache();
			}
		}));
		this.whenReady = this.loadConnections();
		this._register(this.api.onDidChangeConnections(() => void this.loadConnections()));
		// Lists on screen catch up once a minute, and at once when the window is looked at again.
		this.poll.cancelAndSet(() => this.refreshShownLists(), LIST_FRESH_MS);
		this._register(this.hostService.onDidChangeFocus(focused => {
			if (focused) {
				this.refreshShownLists();
			}
		}));
		this._register({
			dispose: () => {
				for (const list of this.lists.values()) {
					list.onDidChange.dispose();
				}
			}
		});
	}

	//#region Kept between runs

	private loadCache(): void {
		const cache = parseIssueCache(this.storageService.get(ISSUE_CACHE_KEY, StorageScope.PROFILE));
		this.known = cache.connections;
		// Oldest first, as if they had been read in that order.
		for (const { query, issues, total, cursor, at } of [...cache.lists].reverse()) {
			const list = new SharedIssueList(trackerQueryKey(query), query);
			list.issues = issues;
			list.total = total;
			list.cursor = cursor;
			list.at = list.readAt = at;
			list.pages = 1;
			this.lists.set(list.key, list);
		}
		for (const { detail, at, cut } of [...cache.details].reverse()) {
			this.details.set(detail.key, { value: detail, at, ...(cut ? { cut } : {}) });
		}
		for (const { connectionId, containerId, meta, at } of cache.metas) {
			this.structure.set(['meta', connectionId, containerId].join('\n'), { value: meta, at });
		}
	}

	private storeCache(): void {
		const metas: ICachedContainerMeta[] = [];
		for (const [key, entry] of this.structure) {
			const [kind, connectionId, containerId] = key.split('\n');
			if (kind === 'meta' && entry.value !== undefined && entry.at !== undefined) {
				metas.push({ connectionId, containerId, meta: entry.value as IVoltTrackerContainerMeta, at: entry.at });
			}
		}
		this.storageService.store(ISSUE_CACHE_KEY, packIssueCache({
			connections: this.known,
			lists: [...this.lists.values()].flatMap(list => list.readAt === undefined ? [] : [{
				query: list.query, issues: list.issues, at: list.readAt,
				...(list.total !== undefined ? { total: list.total } : {}), ...(list.cursor && list.pages === 1 ? { cursor: list.cursor } : {}),
			}]),
			details: [...this.details.values()].flatMap(entry => entry.value && entry.at !== undefined ? [{ detail: entry.value, at: entry.at, ...(entry.cut ? { cut: true } : {}) }] : []),
			metas,
		}), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private scheduleSave(): void {
		if (!this.saveCache.isScheduled()) {
			this.saveCache.schedule();
		}
	}

	//#endregion

	//#region Connections

	get connections(): readonly IVoltTrackerConnection[] {
		return this.known;
	}

	reloadConnections(): Promise<void> {
		return this.loadConnections();
	}

	private async loadConnections(): Promise<void> {
		let read: readonly IVoltTrackerConnection[];
		try {
			read = await this.api.connections();
		} catch (err) {
			this.connectionsProblem = voltTicketErrorMessage(err);
			this._onDidChangeConnections.fire();
			return;
		}
		const failed = this.connectionsProblem !== undefined;
		this.connectionsProblem = undefined;
		const sorted = [...read].sort((a, b) => VOLT_TICKET_PROVIDERS.indexOf(a.provider) - VOLT_TICKET_PROVIDERS.indexOf(b.provider) || a.host.localeCompare(b.host));
		if (JSON.stringify(sorted) !== JSON.stringify(this.known)) {
			const gone = this.known.filter(before => !sorted.some(item => item.id === before.id));
			this.known = sorted;
			for (const connection of gone) {
				this.dropCache(connection.id);
			}
			this.scheduleSave();
			this._onDidChangeConnections.fire();
		} else if (failed) {
			this._onDidChangeConnections.fire();
		}
	}

	connection(connectionId: string): IVoltTrackerConnection | undefined {
		return this.known.find(item => item.id === connectionId);
	}

	connectionFor(ref: IVoltTicketRef): IVoltTrackerConnection | undefined {
		const host = ref.host.toLowerCase();
		if (ref.provider === 'merge') {
			// A connection per linked account: another account's connection cannot read this ticket.
			const id = trackerConnectionId(ref.provider, host, ref.scope);
			return this.known.find(item => item.id === id);
		}
		return this.known.find(item => item.provider === ref.provider && item.host.toLowerCase() === host) ?? this.known.find(item => item.provider === ref.provider);
	}

	async connect(request: IVoltTrackerConnectRequest): Promise<IVoltTrackerConnection> {
		const connection = await this.api.connect(request);
		await this.loadConnections();
		return connection;
	}

	async connectWithOAuth(request: IVoltTrackerOAuthRequest): Promise<IVoltTrackerConnection> {
		const start = await this.api.startOAuth(request);
		await this.openerService.open(URI.parse(start.url), { openExternal: true });
		let timer: Timeout | undefined;
		// A sign-in page nobody finished: stop listening for its callback after a while.
		const abandoned = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => {
				void this.api.cancelOAuth(start.state).catch(() => undefined);
				reject(new Error(localize('voltTrackers.oauthTimedOut', "The sign-in was not finished in the browser. Try connecting again.")));
			}, OAUTH_TIMEOUT_MS);
		});
		try {
			const connection = await Promise.race([this.api.finishOAuth(start.state), abandoned]);
			await this.loadConnections();
			return connection;
		} catch (err) {
			throw new Error(voltTicketErrorMessage(err));
		} finally {
			clearTimeout(timer);
		}
	}

	oauthClientId(provider: VoltTicketProvider): string | undefined {
		const fromSettings = this.configurationService.getValue<unknown>(TRACKER_OAUTH_CLIENTS_SETTING);
		const fromProduct = (this.productService as unknown as Record<string, unknown>).voltTrackerOAuthClients;
		for (const source of [fromSettings, fromProduct]) {
			const id = source && typeof source === 'object' ? (source as Record<string, unknown>)[provider] : undefined;
			if (typeof id === 'string' && id.trim()) {
				return id.trim();
			}
		}
		return undefined;
	}

	async disconnect(connectionId: string): Promise<void> {
		await this.api.disconnect(connectionId);
		const pins = this.readPins();
		if (pins[connectionId]) {
			delete pins[connectionId];
			this.storageService.store(PINNED_KEY, JSON.stringify(pins), StorageScope.PROFILE, StorageTarget.USER);
			this._onDidChangePinned.fire(connectionId);
		}
		this.dropCache(connectionId);
		await this.loadConnections();
	}

	async check(connectionId: string): Promise<IVoltTrackerConnection> {
		const connection = await this.track(connectionId, this.api.check(connectionId));
		await this.loadConnections();
		return connection;
	}

	private dropCache(connectionId: string): void {
		for (const key of [...this.structure.keys()]) {
			if (key.split('\n')[1] === connectionId) {
				this.structure.delete(key);
			}
		}
		for (const [key, entry] of [...this.details]) {
			if (entry.value?.connectionId === connectionId) {
				this.details.delete(key);
			}
		}
		for (const [key, list] of [...this.lists]) {
			if (list.query.connectionId === connectionId) {
				list.generation++;
				list.issues = [];
				list.at = list.readAt = undefined;
				list.reading = undefined;
				list.loading = list.refreshing = false;
				if (list.refs === 0) {
					list.onDidChange.dispose();
					this.lists.delete(key);
				} else {
					list.onDidChange.fire();
				}
			}
		}
		this.synced.delete(connectionId);
		this.scheduleSave();
	}

	//#endregion

	//#region What the user chose to see

	get activeConnectionId(): string | undefined {
		const stored = this.storageService.get(ACTIVE_CONNECTION_KEY, StorageScope.PROFILE);
		return stored && this.connection(stored) ? stored : undefined;
	}

	set activeConnectionId(connectionId: string | undefined) {
		if (connectionId) {
			this.storageService.store(ACTIVE_CONNECTION_KEY, connectionId, StorageScope.PROFILE, StorageTarget.USER);
		} else {
			this.storageService.remove(ACTIVE_CONNECTION_KEY, StorageScope.PROFILE);
		}
	}

	private readPins(): Record<string, ITrackerPinnedContainer[]> {
		const pins: Record<string, ITrackerPinnedContainer[]> = {};
		try {
			const parsed = JSON.parse(this.storageService.get(PINNED_KEY, StorageScope.PROFILE) ?? '{}') as unknown;
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return pins;
			}
			for (const [connectionId, list] of Object.entries(parsed as Record<string, unknown>)) {
				if (!Array.isArray(list)) {
					continue;
				}
				pins[connectionId] = list.flatMap((item: Record<string, unknown> | null): ITrackerPinnedContainer[] => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string' ? [{
					id: item.id,
					name: item.name,
					...(typeof item.key === 'string' ? { key: item.key } : {}),
					...(typeof item.workspaceId === 'string' ? { workspaceId: item.workspaceId } : {}),
					groupingKinds: Array.isArray(item.groupingKinds) ? item.groupingKinds.filter((kind): kind is VoltTrackerGroupingKind => typeof kind === 'string') : [],
				}] : []);
			}
		} catch {
			// Unreadable: nothing pinned.
		}
		return pins;
	}

	pinned(connectionId: string): readonly ITrackerPinnedContainer[] {
		return this.readPins()[connectionId] ?? [];
	}

	setPinned(connectionId: string, containers: readonly ITrackerPinnedContainer[]): void {
		const pins = this.readPins();
		pins[connectionId] = containers.map(item => ({ id: item.id, name: item.name, ...(item.key ? { key: item.key } : {}), ...(item.workspaceId ? { workspaceId: item.workspaceId } : {}), groupingKinds: [...item.groupingKinds] }));
		this.storageService.store(PINNED_KEY, JSON.stringify(pins), StorageScope.PROFILE, StorageTarget.USER);
		this._onDidChangePinned.fire(connectionId);
	}

	//#endregion

	//#region Reads

	/** Counts a read for `syncing` and notes when the connection last answered. */
	private track<T>(connectionId: string, read: Promise<T>): Promise<T> {
		this.inFlight++;
		this.syncingOff.cancel();
		this.setSyncing(true);
		const settle = () => {
			if (--this.inFlight === 0) {
				// Reads often follow one another: staying on between them keeps the spinner from flickering.
				this.syncingOff.schedule();
			}
		};
		read.then(() => {
			this.synced.set(connectionId, Date.now());
			settle();
		}, settle);
		return read;
	}

	private setSyncing(syncing: boolean): void {
		if (this.isSyncing !== syncing) {
			this.isSyncing = syncing;
			this._onDidChangeSyncing.fire();
		}
	}

	get syncing(): boolean {
		return this.isSyncing;
	}

	lastSyncedAt(connectionId: string): number | undefined {
		return this.synced.get(connectionId);
	}

	/**
	 * A cached read: a fresh answer is given at once, a read under way is shared, and a stale answer
	 * is read again (the `known*` getters give the old one meanwhile; it also stands when the read fails).
	 */
	private cached<T>(connectionId: string, parts: readonly string[], freshMs: number, force: boolean | undefined, read: () => Promise<T>): Promise<T> {
		const key = [parts[0], connectionId, ...parts.slice(1)].join('\n');
		let entry = this.structure.get(key) as ICached<T> | undefined;
		if (!entry) {
			entry = {};
			this.structure.set(key, entry);
		}
		const cache = entry;
		if (cache.reading) {
			return cache.reading;
		}
		if (!force && cache.value !== undefined && cache.at !== undefined && Date.now() - cache.at < freshMs) {
			return Promise.resolve(cache.value);
		}
		const reading = this.track(connectionId, read()).then(value => {
			cache.value = value;
			cache.at = Date.now();
			cache.problem = undefined;
			if (parts[0] === 'meta') {
				this.scheduleSave();
			}
			return value;
		}, err => {
			cache.problem = voltTicketErrorMessage(err);
			if (cache.value !== undefined && !force) {
				return cache.value;
			}
			throw new Error(cache.problem);
		}).finally(() => cache.reading = undefined);
		cache.reading = reading;
		return reading;
	}

	private knownValue<T>(connectionId: string, parts: readonly string[]): T | undefined {
		return (this.structure.get([parts[0], connectionId, ...parts.slice(1)].join('\n')) as ICached<T> | undefined)?.value;
	}

	workspaces(connectionId: string, force?: boolean): Promise<readonly IVoltTrackerWorkspace[]> {
		return this.cached(connectionId, ['workspaces'], STRUCTURE_FRESH_MS, force, () => this.api.workspaces(connectionId));
	}

	containers(connectionId: string, workspaceId?: string, force?: boolean): Promise<readonly IVoltTrackerContainer[]> {
		return this.cached(connectionId, ['containers', workspaceId ?? ''], STRUCTURE_FRESH_MS, force, async () => {
			const all: IVoltTrackerContainer[] = [];
			const seen = new Set<string>();
			let cursor: string | undefined;
			do {
				const page = await this.api.containers(connectionId, workspaceId, cursor);
				all.push(...page.items.filter(item => !seen.has(item.id) && !!seen.add(item.id)));
				// A tracker answering the cursor it was given would never end.
				cursor = page.cursor && page.cursor !== cursor && page.items.length ? page.cursor : undefined;
			} while (cursor && all.length < CONTAINERS_MAX);
			return all.slice(0, CONTAINERS_MAX);
		});
	}

	groupings(connectionId: string, containerId: string, kind: VoltTrackerGroupingKind, force?: boolean): Promise<readonly IVoltTrackerGrouping[]> {
		return this.cached(connectionId, ['groupings', containerId, kind], GROUPINGS_FRESH_MS, force, () => this.api.groupings(connectionId, containerId, kind));
	}

	knownGroupings(connectionId: string, containerId: string, kind: VoltTrackerGroupingKind): readonly IVoltTrackerGrouping[] | undefined {
		return this.knownValue(connectionId, ['groupings', containerId, kind]);
	}

	containerMeta(connectionId: string, containerId: string, force?: boolean): Promise<IVoltTrackerContainerMeta> {
		return this.cached(connectionId, ['meta', containerId], STRUCTURE_FRESH_MS, force, () => this.api.containerMeta(connectionId, containerId));
	}

	knownContainerMeta(connectionId: string, containerId: string): IVoltTrackerContainerMeta | undefined {
		return this.knownValue(connectionId, ['meta', containerId]);
	}

	//#endregion

	//#region Issue lists

	query(query: IVoltTrackerIssueQuery): ITrackerIssueList {
		const { cursor: _cursor, ...firstPage } = query;
		const key = trackerQueryKey(query);
		let shared = this.lists.get(key);
		if (shared) {
			// Most recently used last.
			this.lists.delete(key);
		} else {
			shared = new SharedIssueList(key, firstPage);
		}
		this.lists.set(key, shared);
		this.trimLists();
		const list = shared;
		list.refs++;
		if (list.stale) {
			void this.refreshList(list);
		}
		let disposed = false;
		const shown = () => this.shownIssues(list);
		return {
			query: list.query,
			get issues() { return shown(); },
			get at() { return list.readAt; },
			get loading() { return list.loading; },
			get refreshing() { return list.refreshing; },
			get hasMore() { return !!list.cursor; },
			get total() { return list.total; },
			get problem() { return list.problem; },
			onDidChange: list.onDidChange.event,
			loadMore: () => disposed ? Promise.resolve() : this.loadMoreOf(list),
			refresh: () => disposed ? Promise.resolve() : this.refreshList(list),
			dispose: () => {
				if (!disposed) {
					disposed = true;
					// What is on its way still fills the cache, for the next time it shows.
					list.refs--;
				}
			},
		};
	}

	/** The list as views see it: the tracker's rows with the changes not answered yet on top. */
	private shownIssues(list: SharedIssueList): readonly IVoltTrackerIssue[] {
		const issues = this.deleting.size ? list.issues.filter(issue => !this.deleting.has(issue.key)) : list.issues;
		return this.pending.overlayAll(issues, issue => this.knownFields(issue));
	}

	/** Rows of a read asked at `mark`, without those a change or a deletion has overtaken since. */
	private current(items: readonly IVoltTrackerIssue[], mark: number): readonly IVoltTrackerIssue[] {
		return items.flatMap(item => this.pending.outdated(item.key, mark) ? this.details.get(item.key)?.value ?? [] : [item]);
	}

	private trimLists(): void {
		for (const [key, list] of this.lists) {
			if (this.lists.size <= LISTS_MAX) {
				break;
			}
			if (list.refs === 0 && !list.reading) {
				list.onDidChange.dispose();
				this.lists.delete(key);
			}
		}
	}

	private refreshShownLists(): void {
		if (!this.hostService.hasFocus) {
			return;
		}
		for (const list of this.lists.values()) {
			if (list.refs > 0 && list.stale) {
				void this.refreshList(list);
			}
		}
	}

	private refreshList(list: SharedIssueList): Promise<void> {
		if (list.reading) {
			return list.reading;
		}
		const generation = list.generation;
		const mark = this.pending.mark();
		list.loading = list.issues.length === 0 && list.readAt === undefined;
		list.refreshing = !list.loading;
		list.onDidChange.fire();
		const reading = this.track(list.query.connectionId, this.api.issues(list.query)).then(page => {
			if (generation !== list.generation) {
				return;
			}
			const items = this.current(page.items, mark);
			const first = new Set(page.items.map(item => item.key));
			// Later pages stay when page one still meets them; a list that moved on entirely starts over.
			if (list.pages > 1 && list.issues.some(item => first.has(item.key))) {
				list.issues = [...items, ...list.issues.filter(item => !first.has(item.key))];
			} else {
				list.issues = items;
				list.cursor = page.cursor;
				list.pages = 1;
			}
			list.total = page.total;
			list.problem = undefined;
			list.at = list.readAt = Date.now();
			this.scheduleSave();
		}, err => {
			if (generation === list.generation) {
				list.problem = voltTicketErrorMessage(err);
				// Not asked again until the next round.
				list.at = Date.now();
			}
		}).finally(() => {
			if (generation === list.generation) {
				list.reading = undefined;
				list.loading = list.refreshing = false;
				list.onDidChange.fire();
			}
		});
		list.reading = reading;
		return reading;
	}

	private async loadMoreOf(list: SharedIssueList): Promise<void> {
		await list.reading;
		const cursor = list.cursor;
		if (!cursor) {
			return;
		}
		const generation = list.generation;
		const mark = this.pending.mark();
		list.refreshing = true;
		list.onDidChange.fire();
		const reading = this.track(list.query.connectionId, this.api.issues({ ...list.query, cursor })).then(page => {
			if (generation !== list.generation) {
				return;
			}
			const have = new Set(list.issues.map(item => item.key));
			list.issues = [...list.issues, ...this.current(page.items, mark).filter(item => !have.has(item.key))];
			list.cursor = page.cursor && page.cursor !== cursor ? page.cursor : undefined;
			list.pages++;
			list.total = page.total ?? list.total;
			list.problem = undefined;
		}, err => {
			if (generation === list.generation) {
				list.problem = voltTicketErrorMessage(err);
			}
		}).finally(() => {
			if (generation === list.generation) {
				list.reading = undefined;
				list.refreshing = false;
				list.onDidChange.fire();
			}
		});
		list.reading = reading;
		return reading;
	}

	/** Puts `issue` in place of its row in every list (`undefined`: nothing changes). */
	private replaceInLists(key: string, replace: (issue: IVoltTrackerIssue) => IVoltTrackerIssue | undefined): void {
		for (const list of this.lists.values()) {
			const index = list.issues.findIndex(item => item.key === key);
			const next = index >= 0 ? replace(list.issues[index]) : undefined;
			if (next) {
				list.issues = [...list.issues.slice(0, index), next, ...list.issues.slice(index + 1)];
				list.onDidChange.fire();
			}
		}
	}

	//#endregion

	//#region One issue

	private detailEntry(key: string): ICached<IVoltTrackerIssueDetail> {
		let entry = this.details.get(key);
		if (entry) {
			this.details.delete(key);
		} else {
			entry = {};
		}
		this.details.set(key, entry);
		for (const [oldest, old] of this.details) {
			if (this.details.size <= DETAILS_MAX) {
				break;
			}
			if (!old.reading && oldest !== key) {
				this.details.delete(oldest);
			}
		}
		return entry;
	}

	issue(ref: IVoltTicketRef): ITrackerRead<IVoltTrackerIssueDetail> {
		const entry = this.detailEntry(ticketKey(ref));
		// A failed read waits its turn, so a page that repaints does not ask a tracker that is down over and over.
		if (!entry.reading && (entry.at === undefined || (entry.cut && !entry.problem) || Date.now() - entry.at >= ISSUE_FRESH_MS)) {
			void this.readIssue(ref, true).catch(() => undefined);
		}
		return { value: entry.value && this.shown(entry.value), loading: !!entry.reading, ...(entry.cut ? { cut: true } : {}), ...(entry.problem ? { problem: entry.problem } : {}), ...(entry.at !== undefined ? { at: entry.at } : {}) };
	}

	knownIssue(ref: IVoltTicketRef): IVoltTrackerIssue | IVoltTrackerIssueDetail | undefined {
		const key = ticketKey(ref);
		const known = this.details.get(key)?.value ?? this.rowOf(key);
		return known && this.shown(known);
	}

	private rowOf(key: string): IVoltTrackerIssue | undefined {
		for (const list of this.lists.values()) {
			const row = list.issues.find(item => item.key === key);
			if (row) {
				return row;
			}
		}
		return undefined;
	}

	private shown<T extends IVoltTrackerIssue>(issue: T): T {
		return this.pending.overlay(issue, item => this.knownFields(item));
	}

	/** What names a change to the issue: its own next statuses, then what its container has. */
	private knownFields(issue: IVoltTrackerIssue): IKnownIssueFields {
		const container = issue.container?.id;
		const meta = container ? this.knownContainerMeta(issue.connectionId, container) : undefined;
		return {
			statuses: [...(this.details.get(issue.key)?.value?.transitions ?? []), ...(meta?.statuses ?? [])],
			...(meta ? { labels: meta.labels, members: meta.members, priorities: meta.priorities } : {}),
			...(container ? { groupings: kind => this.knownGroupings(issue.connectionId, container, kind) } : {}),
		};
	}

	readIssue(ref: IVoltTicketRef, force?: boolean): Promise<IVoltTrackerIssueDetail> {
		const key = ticketKey(ref);
		const entry = this.detailEntry(key);
		if (entry.reading) {
			return entry.reading;
		}
		if (!force && entry.value && !entry.cut && entry.at !== undefined && Date.now() - entry.at < ISSUE_FRESH_MS) {
			return Promise.resolve(this.shown(entry.value));
		}
		const connectionId = this.connectionFor(ref)?.id ?? '';
		const mark = this.pending.mark();
		const reading = this.track(connectionId, this.api.issue(ref)).then(detail => {
			// A change answered meanwhile shows its own answer.
			if (!this.pending.outdated(key, mark)) {
				this.storeDetail(key, detail);
			}
			return this.shown(this.details.get(key)?.value ?? detail);
		}, err => {
			entry.problem = voltTicketErrorMessage(err);
			entry.at = Date.now();
			this._onDidChangeIssues.fire([key]);
			throw new Error(entry.problem);
		}).finally(() => entry.reading = undefined);
		entry.reading = reading;
		return reading;
	}

	private storeDetail(key: string, detail: IVoltTrackerIssueDetail): void {
		const entry = this.detailEntry(key);
		entry.value = detail;
		entry.cut = undefined;
		entry.at = Date.now();
		entry.problem = undefined;
		this.replaceInLists(key, () => detail);
		this.scheduleSave();
		this._onDidChangeIssues.fire([key]);
	}

	/** What views show of the issue changed, though the tracker said nothing new. */
	private fireShown(key: string): void {
		for (const list of this.lists.values()) {
			if (list.issues.some(item => item.key === key)) {
				list.onDidChange.fire();
			}
		}
		this._onDidChangeIssues.fire([key]);
	}

	//#endregion

	//#region Changes

	get automation(): ITrackerAutomationRules {
		const on = (setting: string, fallback: boolean) => {
			const value = this.configurationService.getValue<unknown>(setting);
			return typeof value === 'boolean' ? value : fallback;
		};
		return {
			startMovesToStarted: on(TRACKER_AUTOMATION_START_SETTING, false),
			pullRequestLinksToTicket: on(TRACKER_AUTOMATION_PR_LINK_SETTING, true),
			mergeMovesToDone: on(TRACKER_AUTOMATION_MERGE_SETTING, false),
			failureComments: on(TRACKER_AUTOMATION_FAILURE_SETTING, false),
		};
	}

	get recentChanges(): readonly ITrackerChangeRecord[] {
		return this.changes;
	}

	private record(ref: IVoltTicketRef, label: string | undefined, what: string, source: TrackerChangeSource, sessionId: string | undefined, failed?: string): void {
		const change: ITrackerChangeRecord = { at: Date.now(), source, ticketKey: ticketKey(ref), label: label ?? ticketLabel(ref), what, ...(sessionId ? { sessionId } : {}), ...(failed ? { failed } : {}) };
		this.changes = [change, ...this.changes].slice(0, CHANGES_MAX);
		this._onDidRecordChange.fire(change);
	}

	/** Runs `work` after the changes to the issue already under way. */
	private serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
		const run = (this.changing.get(key) ?? Promise.resolve()).then(work, work);
		const settled = run.catch(() => undefined).finally(() => {
			if (this.changing.get(key) === settled) {
				this.changing.delete(key);
			}
		});
		this.changing.set(key, settled);
		return run;
	}

	private describe(change: IVoltTrackerIssueChange, after: IVoltTrackerIssue): string {
		const parts: string[] = [];
		if (change.statusId !== undefined) {
			parts.push(localize('voltTrackers.did.moved', "moved to {0}", after.status.name));
		}
		if (change.assigneeIds) {
			parts.push(after.assignees.length ? localize('voltTrackers.did.assigned', "assigned to {0}", after.assignees.join(', ')) : localize('voltTrackers.did.unassigned', "unassigned"));
		}
		if (change.addLabelIds?.length || change.removeLabelIds?.length) {
			parts.push(localize('voltTrackers.did.labels', "changed labels"));
		}
		if (change.priorityId !== undefined) {
			parts.push(after.priority ? localize('voltTrackers.did.priority', "set priority to {0}", after.priority.name) : localize('voltTrackers.did.noPriority', "cleared the priority"));
		}
		if (change.grouping) {
			const name = after.groupings.find(item => item.kind === change.grouping!.kind)?.name;
			parts.push(name ? localize('voltTrackers.did.grouped', "moved into {0}", name) : localize('voltTrackers.did.ungrouped', "took out of its {0}", change.grouping.kind));
		}
		if (change.title !== undefined) {
			parts.push(localize('voltTrackers.did.renamed', "renamed"));
		}
		if (change.description !== undefined) {
			parts.push(localize('voltTrackers.did.described', "replaced the description"));
		}
		if (change.dueAt !== undefined) {
			parts.push(change.dueAt === null ? localize('voltTrackers.did.noDue', "cleared the due date") : localize('voltTrackers.did.due', "set the due date"));
		}
		return parts.join(', ') || localize('voltTrackers.did.updated', "updated");
	}

	updateIssue(ref: IVoltTicketRef, change: IVoltTrackerIssueChange, source: TrackerChangeSource, sessionId?: string): Promise<IVoltTrackerIssueDetail> {
		const key = ticketKey(ref);
		const { id, merged } = this.pending.add(key, change, `${source}\n${sessionId ?? ''}`);
		const joined = merged ? this.waiting.get(id) : undefined;
		if (joined) {
			this.fireShown(key);
			return joined;
		}
		const answered = this.serialized(key, async () => {
			this.waiting.delete(id);
			const sent = this.pending.send(key, id) ?? change;
			try {
				const answer = await this.track(this.connectionFor(ref)?.id ?? '', this.api.updateIssue(ref, sent));
				this.pending.settle(key, id, true);
				this.storeDetail(key, answer);
				this.record(ref, answer.label, this.describe(sent, answer), source, sessionId);
				return answer;
			} catch (err) {
				const problem = voltTicketErrorMessage(err);
				this.pending.settle(key, id, false);
				this.fireShown(key);
				const before = this.details.get(key)?.value ?? this.rowOf(key);
				this.record(ref, before?.label, before ? this.describe(sent, applyIssueChange(before, sent, this.knownFields(before))) : localize('voltTrackers.did.updated', "updated"), source, sessionId, problem);
				throw new TrackerChangeError(problem, sent);
			}
		});
		this.waiting.set(id, answered);
		this.fireShown(key);
		return answered;
	}

	/** Runs a change that the cache cannot show ahead of time, records it, and reads the issue again. */
	private act(ref: IVoltTicketRef, what: string, source: TrackerChangeSource, sessionId: string | undefined, work: () => Promise<void>): Promise<void> {
		const key = ticketKey(ref);
		return this.serialized(key, async () => {
			const label = this.details.get(key)?.value?.label;
			try {
				await this.track(this.connectionFor(ref)?.id ?? '', work());
			} catch (err) {
				const problem = voltTicketErrorMessage(err);
				this.record(ref, label, what, source, sessionId, problem);
				throw new Error(problem);
			}
			this.record(ref, label, what, source, sessionId);
			if (this.details.get(key)?.value) {
				void this.api.issue(ref).then(detail => this.storeDetail(key, detail), () => undefined);
			}
		});
	}

	addComment(ref: IVoltTicketRef, body: string, source: TrackerChangeSource, sessionId?: string): Promise<void> {
		return this.act(ref, localize('voltTrackers.did.commented', "commented"), source, sessionId, () => this.api.addComment(ref, body));
	}

	linkPullRequest(ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }, source: TrackerChangeSource, sessionId?: string): Promise<void> {
		const number = /\/(?:pull|merge_requests|pull-requests|pulls)\/(\d+)/.exec(pullRequest.url)?.[1];
		const what = number ? localize('voltTrackers.did.linkedPr', "linked pull request #{0}", number) : localize('voltTrackers.did.linkedPrUrl', "linked a pull request");
		return this.act(ref, what, source, sessionId, () => this.api.linkPullRequest(ref, pullRequest));
	}

	async createIssue(connectionId: string, containerId: string, draft: IVoltTrackerIssueDraft, source: TrackerChangeSource): Promise<IVoltTrackerIssueDetail> {
		let created: IVoltTrackerIssueDetail;
		try {
			created = await this.track(connectionId, this.api.createIssue(connectionId, containerId, draft));
		} catch (err) {
			throw new Error(voltTicketErrorMessage(err));
		}
		this.storeDetail(created.key, created);
		this.record(created.ref, created.label, localize('voltTrackers.did.created', "created"), source, undefined);
		// Where it belongs in each list is the tracker's to say.
		for (const list of this.lists.values()) {
			if (list.query.connectionId === connectionId && (!list.query.containerId || list.query.containerId === containerId)) {
				list.at = undefined;
				if (list.refs > 0) {
					void this.refreshList(list);
				}
			}
		}
		return created;
	}

	deleteIssue(ref: IVoltTicketRef, source: TrackerChangeSource, sessionId?: string): Promise<void> {
		const key = ticketKey(ref);
		// GitHub and Merge delete nothing: the issue is closed, and the record says which it was.
		const deletes = VOLT_TRACKER_CAPABILITIES[ref.provider].supportsDelete;
		const what = deletes ? localize('voltTrackers.did.deleted', "deleted")
			: ref.provider === 'github' ? localize('voltTrackers.did.closedNotPlanned', "closed as not planned") : localize('voltTrackers.did.closed', "closed");
		this.deleting.add(key);
		this.fireShown(key);
		return this.serialized(key, async () => {
			const before = this.details.get(key)?.value;
			const label = (before ?? this.rowOf(key))?.label;
			try {
				await this.track(this.connectionFor(ref)?.id ?? '', this.api.deleteIssue(ref));
			} catch (err) {
				const problem = voltTicketErrorMessage(err);
				this.deleting.delete(key);
				this.fireShown(key);
				this.record(ref, label, what, source, sessionId, problem);
				throw new Error(problem);
			}
			this.deleting.delete(key);
			this.pending.outdate(key);
			for (const list of this.lists.values()) {
				if (list.issues.some(item => item.key === key)) {
					list.issues = list.issues.filter(item => item.key !== key);
					if (list.total !== undefined) {
						list.total = Math.max(0, list.total - 1);
					}
					list.onDidChange.fire();
				}
			}
			this.scheduleSave();
			this.record(ref, label, what, source, sessionId);
			if (deletes) {
				this.details.delete(key);
				this._onDidChangeIssues.fire([key]);
			} else if (before) {
				// It still exists, closed: what its details show is read again.
				void this.api.issue(ref).then(detail => this.storeDetail(key, detail), () => undefined);
			}
		});
	}

	linkIssues(ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind, source: TrackerChangeSource, sessionId?: string): Promise<void> {
		const other = this.details.get(ticketKey(target))?.value?.label ?? ticketLabel(target);
		const what = kind === 'blocks' ? localize('voltTrackers.did.blocks', "marked as blocking {0}", other)
			: kind === 'blockedBy' ? localize('voltTrackers.did.blockedBy', "marked as blocked by {0}", other)
				: kind === 'duplicates' ? localize('voltTrackers.did.duplicates', "marked as a duplicate of {0}", other)
					: localize('voltTrackers.did.relates', "related to {0}", other);
		return this.act(ref, what, source, sessionId, () => this.api.linkIssues(ref, target, kind));
	}

	//#endregion
}
