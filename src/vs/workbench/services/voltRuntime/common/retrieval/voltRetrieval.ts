/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { buildVoltLink, parseVoltLink } from '../../../../../platform/voltLinks/common/voltLinks.js';

/**
 * Retrieval over everything Volt holds, behind `volt_search` and `volt_read`: one in-memory inverted
 * index, ranked by BM25 with boosts for exact names, recency and state. No model, no embeddings, no
 * network. Nothing is read before the first search; after it, change events mark a source as moved
 * on and only the items that differ are indexed again.
 */

export const VOLT_RETRIEVAL_KINDS = [
	'chat', 'project', 'ticket', 'pr', 'artifact', 'note', 'board', 'design', 'automation', 'run', 'rule', 'skill', 'memory', 'setting', 'command', 'process',
] as const;
export type VoltRetrievalKind = typeof VOLT_RETRIEVAL_KINDS[number];

export function isVoltRetrievalKind(value: unknown): value is VoltRetrievalKind {
	return (VOLT_RETRIEVAL_KINDS as readonly unknown[]).includes(value);
}

/** What people call each kind: indexed with its items, so "the ticket about login" prefers tickets. */
const KIND_WORDS: Readonly<Record<VoltRetrievalKind, string>> = {
	chat: 'chat thread conversation agent',
	project: 'project repo repository workspace folder',
	ticket: 'ticket issue bug task',
	pr: 'pr pull request review',
	artifact: 'artifact page chart plan',
	note: 'note doc',
	board: 'scratch board whiteboard diagram',
	design: 'design canvas mockup',
	automation: 'automation schedule recurring',
	run: 'automation run',
	rule: 'rule instruction',
	skill: 'skill',
	memory: 'memory remembered fact',
	setting: 'setting preference option how change turn',
	command: 'command action shortcut how',
	process: 'process server terminal port',
};

export interface IVoltRetrievalItem {
	/** Names the item for `volt_read` and in answers: a `volt://` link where Volt has one ({@link voltRef}). */
	readonly ref: string;
	readonly kind: VoltRetrievalKind;
	readonly title: string;
	/** Ids, handles, paths and ports: a query that names one finds this item first. */
	readonly keys?: readonly string[];
	/** Searchable body, and where the snippet comes from. Clipped to {@link MAX_ITEM_TEXT}. */
	readonly text?: string;
	/** The project's name, for the `project` filter and the result line. */
	readonly project?: string;
	/** Other names the project filter takes (its folder, its handle). */
	readonly projectKeys?: readonly string[];
	/** In words, as shown: "running", "needs you", "open", "failed". */
	readonly state?: string;
	/** When it last changed. */
	readonly at?: number;
	/** The chat it belongs to: a chat that may not see that chat does not see the item. */
	readonly chat?: string;
	/** Parked by the user (archived, done): ranked below the rest. */
	readonly parked?: boolean;
}

export interface IVoltRetrievalTextHit {
	readonly ref: string;
	readonly score: number;
	readonly snippet?: string;
	/** What `volt_read` takes to land there (a turn). */
	readonly part?: string;
}

export interface IVoltRetrievalSource {
	readonly kind: VoltRetrievalKind;
	/** Everything there is. Returning the same object for an unchanged item saves comparing it. */
	list(): readonly IVoltRetrievalItem[] | Promise<readonly IVoltRetrievalItem[]>;
	/** Something changed: `list` is read again before the next search. */
	readonly onDidChange?: Event<unknown>;
	/** Text too large to index twice, from an index the source already has (what chats said). */
	search?(query: string, limit: number): readonly IVoltRetrievalTextHit[] | Promise<readonly IVoltRetrievalTextHit[]>;
	/** One item in full. Undefined: it is gone. */
	read(item: IVoltRetrievalItem, part: string | undefined): Promise<string | undefined>;
}

export interface IVoltRetrievalFilter {
	readonly kinds?: readonly VoltRetrievalKind[];
	readonly project?: string;
	readonly state?: string;
	/** Changed at or after this time. */
	readonly since?: number;
	/** What the asking chat may see. */
	readonly visible?: (item: IVoltRetrievalItem) => boolean;
}

export interface IVoltRetrievalQuery extends IVoltRetrievalFilter {
	readonly query: string;
	readonly limit?: number;
	readonly offset?: number;
	readonly now?: number;
}

export interface IVoltRetrievalHit {
	readonly item: IVoltRetrievalItem;
	readonly score: number;
	readonly snippet?: string;
	readonly part?: string;
}

export interface IVoltRetrievalResult {
	readonly hits: readonly IVoltRetrievalHit[];
	readonly total: number;
	/** Kinds that had not answered in time: what was found may be incomplete. */
	readonly pending: readonly VoltRetrievalKind[];
}

export const VOLT_SEARCH_DEFAULT_RESULTS = 8;
export const VOLT_SEARCH_MAX_RESULTS = 25;
/** Characters of an item's body that are indexed. */
export const MAX_ITEM_TEXT = 4_000;
/** A source that takes longer goes on loading behind the search. */
const SOURCE_WAIT_MS = 2_500;

//#region Refs

/** The one written ref of an item: a `volt://` link for what Volt can open by link, `kind:id` for the rest. */
export function voltRef(kind: VoltRetrievalKind, id: string): string {
	switch (kind) {
		case 'chat': return buildVoltLink({ kind: 'session', id });
		case 'project': return buildVoltLink({ kind: 'project', id });
		case 'artifact': return buildVoltLink({ kind: 'artifact', id });
	}
	return `${kind}:${id}`;
}

/** A ref as an agent hands it back: a link with extras, in Markdown, or bare. */
function canonicalRef(raw: string): { readonly ref: string; readonly part?: string } {
	const text = (/\]\(([^)]+)\)/.exec(raw)?.[1] ?? raw).trim().replace(/^[`<"']+|[`>"'.,]+$/g, '');
	const link = parseVoltLink(text);
	if (!link) {
		return { ref: text };
	}
	switch (link.kind) {
		case 'session': return { ref: buildVoltLink({ kind: 'session', id: link.id }), ...(link.turn ? { part: link.turn } : {}) };
		case 'ticket': return { ref: buildVoltLink({ kind: 'ticket', tracker: link.tracker, key: link.key }) };
		case 'pr': return { ref: buildVoltLink({ kind: 'pr', owner: link.owner, repo: link.repo, number: link.number }) };
		case 'project': return { ref: buildVoltLink({ kind: 'project', id: link.id }) };
		case 'artifact': return { ref: buildVoltLink({ kind: 'artifact', id: link.id }) };
	}
	return { ref: text };
}

//#endregion

//#region Words

const STOP_WORDS = new Set('a an and any are as at be been but by can could did do does for from had has have i in into is it its me my of on or our please should so some that the their them then there these they this those to up us was we were what when where which who why will with would you your about how'.split(' '));

/** Words people use for each other's: a match on one counts for less than the word itself. */
const SYNONYM_GROUPS = [
	'shortcut keybinding hotkey', 'theme color colour dark appearance', 'delete remove', 'login auth authentication signin', 'error failure crash', 'fix repair',
	'fast speed performance slow latency', 'notification alert', 'config configuration setting preference', 'schedule recurring cron', 'run launch start', 'picture image screenshot',
	'permission approval access', 'model provider', 'font text', 'payment billing checkout', 'waiting blocked',
];

const synonyms = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
	const words = group.split(' ').map(stem);
	for (const word of words) {
		synonyms.set(word, [...synonyms.get(word) ?? [], ...words.filter(other => other !== word)]);
	}
}

/** Folds the endings of a word, so "caching", "cached" and "cache" meet. */
export function stem(word: string): string {
	let out = word;
	if (out.length > 4 && out.endsWith('ies')) {
		out = `${out.slice(0, -3)}y`;
	} else if (out.length > 3 && out.endsWith('s') && !out.endsWith('ss') && !out.endsWith('us')) {
		out = out.slice(0, -1);
	}
	const ending = /(ing|ed)$/.exec(out)?.[0];
	if (ending && out.length - ending.length >= 3) {
		out = out.slice(0, -ending.length);
		if (/([bdgmnprt])\1$/.test(out)) {
			out = out.slice(0, -1);
		}
	}
	return out.length > 3 && out.endsWith('e') ? out.slice(0, -1) : out;
}

const WORD = /[\p{L}\p{N}]+/gu;
const CJK = /[぀-ヿ㐀-鿿가-힯]/;

/** The words of a text, camelCase and paths split, endings folded. */
export function words(text: string): string[] {
	const out: string[] = [];
	for (const match of text.matchAll(WORD)) {
		const raw = match[0];
		if (CJK.test(raw)) {
			// No spaces between words: overlapping pairs stand for them.
			for (let i = 0; i < Math.max(1, raw.length - 1); i++) {
				out.push(raw.slice(i, i + 2));
			}
			continue;
		}
		const lower = raw.toLowerCase();
		out.push(stem(lower));
		if (raw !== lower && /\p{Ll}\p{Lu}/u.test(raw)) {
			for (const part of raw.split(/(?<=\p{Ll})(?=\p{Lu})/u)) {
				out.push(stem(part.toLowerCase()));
			}
		}
	}
	return out;
}

const normal = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

/** One edit (or two neighbours swapped) apart. */
function nearly(a: string, b: string): boolean {
	if (Math.abs(a.length - b.length) > 1) {
		return false;
	}
	let i = 0;
	while (i < a.length && a[i] === b[i]) {
		i++;
	}
	if (a.length === b.length) {
		return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
	}
	return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

//#endregion

const K1 = 1.2;
const B = 0.5;
const TITLE_WEIGHT = 3;
const KEY_WEIGHT = 2;
const LABEL_WEIGHT = 0.6;
const EXACT_KEY = 18;
const EXACT_TITLE = 12;
const TITLE_PHRASE = 5;
/** What the best text hit of a source adds. */
const TEXT_HIT = 9;
const DAY = 24 * 60 * 60_000;

interface IDoc {
	readonly item: IVoltRetrievalItem;
	readonly terms: readonly string[];
	readonly keys: readonly string[];
	readonly length: number;
	readonly title: string;
}

/** The index itself: add, replace and remove items by ref; rank them for a query. */
export class VoltRetrievalIndex {

	private readonly docs: (IDoc | undefined)[] = [];
	private readonly free: number[] = [];
	private readonly byRef = new Map<string, number>();
	private readonly postings = new Map<string, Map<number, number>>();
	/** Terms by their first two letters, for prefixes and typos. */
	private readonly buckets = new Map<string, Set<string>>();
	private readonly byKey = new Map<string, Set<number>>();
	private totalLength = 0;

	get size(): number {
		return this.byRef.size;
	}

	/** Terms held: goes back down as items are removed. */
	get termCount(): number {
		return this.postings.size;
	}

	get(ref: string): IVoltRetrievalItem | undefined {
		const at = this.byRef.get(ref);
		return at === undefined ? undefined : this.docs[at]?.item;
	}

	/** The item a ref, a key or an exact title names. */
	resolve(raw: string): { readonly item: IVoltRetrievalItem; readonly part?: string } | undefined {
		const { ref, part } = canonicalRef(raw);
		const direct = this.get(ref);
		if (direct) {
			return { item: direct, ...(part ? { part } : {}) };
		}
		const keyed = this.byKey.get(normal(ref));
		return keyed?.size === 1 ? { item: this.docs[[...keyed][0]]!.item } : undefined;
	}

	set(item: IVoltRetrievalItem): void {
		this.delete(item.ref);
		const weights = new Map<string, number>();
		const add = (text: string | undefined, weight: number) => {
			for (const word of text ? words(text) : []) {
				weights.set(word, (weights.get(word) ?? 0) + weight);
			}
		};
		add(item.title, TITLE_WEIGHT);
		for (const key of item.keys ?? []) {
			add(key, KEY_WEIGHT);
		}
		add(item.text?.slice(0, MAX_ITEM_TEXT), 1);
		add(item.project, LABEL_WEIGHT);
		add(item.state, LABEL_WEIGHT);
		add(KIND_WORDS[item.kind], LABEL_WEIGHT);
		const id = this.free.pop() ?? this.docs.length;
		let length = 0;
		for (const [term, weight] of weights) {
			let posting = this.postings.get(term);
			if (!posting) {
				this.postings.set(term, posting = new Map());
				const head = term.slice(0, 2);
				const bucket = this.buckets.get(head);
				if (bucket) {
					bucket.add(term);
				} else {
					this.buckets.set(head, new Set([term]));
				}
			}
			posting.set(id, weight);
			length += weight;
		}
		const keys = new Set<string>();
		for (const key of item.keys ?? []) {
			keys.add(normal(key));
			const tail = key.split(/[\\/]/).pop();
			if (tail && tail !== key) {
				keys.add(normal(tail));
			}
		}
		for (const key of keys) {
			const holders = this.byKey.get(key);
			if (holders) {
				holders.add(id);
			} else {
				this.byKey.set(key, new Set([id]));
			}
		}
		this.docs[id] = { item, terms: [...weights.keys()], keys: [...keys], length, title: normal(item.title) };
		this.byRef.set(item.ref, id);
		this.totalLength += length;
	}

	delete(ref: string): boolean {
		const id = this.byRef.get(ref);
		const doc = id === undefined ? undefined : this.docs[id];
		if (id === undefined || !doc) {
			return false;
		}
		for (const term of doc.terms) {
			const posting = this.postings.get(term);
			posting?.delete(id);
			if (posting && !posting.size) {
				this.postings.delete(term);
				const head = term.slice(0, 2);
				const bucket = this.buckets.get(head);
				bucket?.delete(term);
				if (bucket && !bucket.size) {
					this.buckets.delete(head);
				}
			}
		}
		for (const key of doc.keys) {
			const holders = this.byKey.get(key);
			holders?.delete(id);
			if (holders && !holders.size) {
				this.byKey.delete(key);
			}
		}
		this.byRef.delete(ref);
		this.docs[id] = undefined;
		this.free.push(id);
		this.totalLength -= doc.length;
		return true;
	}

	/** The indexed terms a query word stands for, with how much a match on each counts. */
	private expand(term: string): Map<string, number> {
		const out = new Map<string, number>();
		if (this.postings.has(term)) {
			out.set(term, 1);
		}
		const bucket = this.buckets.get(term.slice(0, 2));
		if (term.length >= 3) {
			for (const candidate of bucket ?? []) {
				if (candidate !== term && candidate.startsWith(term)) {
					out.set(candidate, 0.6);
				}
			}
		}
		for (const other of synonyms.get(term) ?? []) {
			if (!out.has(other) && this.postings.has(other)) {
				out.set(other, 0.5);
			}
		}
		if (!out.size && term.length >= 4) {
			for (const candidate of bucket ?? []) {
				if (nearly(term, candidate)) {
					out.set(candidate, 0.5);
				}
			}
		}
		return out;
	}

	query(request: IVoltRetrievalQuery, textHits: ReadonlyMap<string, IVoltRetrievalTextHit> = new Map()): { readonly hits: IVoltRetrievalHit[]; readonly total: number } {
		const now = request.now ?? Date.now();
		const accepts = filterOf(request);
		const phrase = normal(request.query);
		const all = [...new Set(words(request.query))];
		const asked = all.filter(term => !STOP_WORDS.has(term));
		const terms = asked.length ? asked : all;
		const scores = new Map<number, number>();
		const covered = new Map<number, number>();
		const count = this.byRef.size;
		const average = this.totalLength / Math.max(1, count) || 1;
		let wanted = 0;
		for (const term of terms) {
			const best = new Map<number, number>();
			let rarity = Math.log(1 + count);
			for (const [candidate, factor] of this.expand(term)) {
				const posting = this.postings.get(candidate)!;
				const idf = Math.log(1 + (count - posting.size + 0.5) / (posting.size + 0.5));
				if (factor === 1) {
					rarity = idf;
				}
				for (const [id, tf] of posting) {
					const score = factor * idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * this.docs[id]!.length / average));
					if (score > (best.get(id) ?? 0)) {
						best.set(id, score);
					}
				}
			}
			wanted += rarity;
			for (const [id, score] of best) {
				scores.set(id, (scores.get(id) ?? 0) + score);
				covered.set(id, (covered.get(id) ?? 0) + rarity);
			}
		}
		const lift = (id: number, by: number) => scores.set(id, (scores.get(id) ?? 0) + by);
		for (const [id, score] of scores) {
			// An item with all the words beats one that repeats a single one.
			scores.set(id, score * (0.35 + 0.65 * Math.min(1, (covered.get(id) ?? 0) / (wanted || 1))));
		}
		for (const name of new Set([phrase, ...phrase.split(' ').map(word => word.replace(/^[("'`@]+|[)"'`,.?!:]+$/g, ''))])) {
			for (const id of (name && !STOP_WORDS.has(name) && this.byKey.get(name)) || []) {
				lift(id, EXACT_KEY);
			}
		}
		const maxText = Math.max(0, ...[...textHits.values()].map(hit => hit.score)) || 1;
		for (const [ref, hit] of textHits) {
			const id = this.byRef.get(ref);
			if (id !== undefined) {
				lift(id, TEXT_HIT * hit.score / maxText);
			}
		}
		if (!phrase) {
			for (const id of this.byRef.values()) {
				scores.set(id, 1);
			}
		}
		const ranked: { readonly doc: IDoc; readonly score: number }[] = [];
		for (const [id, base] of scores) {
			const doc = this.docs[id]!;
			if (!accepts(doc.item)) {
				continue;
			}
			let score = base;
			if (phrase) {
				score += doc.title === phrase ? EXACT_TITLE : phrase.length > 3 && doc.title.includes(phrase) ? TITLE_PHRASE : 0;
			}
			const age = doc.item.at ? Math.max(0, now - doc.item.at) / DAY : undefined;
			score *= 1 + (age === undefined ? 0 : 0.3 * Math.exp(-age / 14));
			score *= doc.item.parked ? 0.6 : isLiveState(doc.item.state) ? 1.15 : 1;
			ranked.push({ doc, score });
		}
		ranked.sort((a, b) => b.score - a.score || (b.doc.item.at ?? 0) - (a.doc.item.at ?? 0) || (a.doc.item.ref < b.doc.item.ref ? -1 : 1));
		const offset = Math.max(0, request.offset ?? 0);
		const limit = Math.max(1, Math.min(VOLT_SEARCH_MAX_RESULTS, request.limit ?? VOLT_SEARCH_DEFAULT_RESULTS));
		return {
			total: ranked.length,
			hits: ranked.slice(offset, offset + limit).map(({ doc, score }) => {
				const text = textHits.get(doc.item.ref);
				const snippet = text?.snippet ?? snippetOf(doc.item.text, terms);
				return { item: doc.item, score, ...(snippet ? { snippet } : {}), ...(text?.part ? { part: text.part } : {}) };
			}),
		};
	}
}

/** Work going on, or waiting on the user. */
function isLiveState(state: string | undefined): boolean {
	return !!state && /^(running|needs you|failed)/.test(state);
}

function filterOf(filter: IVoltRetrievalFilter): (item: IVoltRetrievalItem) => boolean {
	const kinds = filter.kinds?.length ? new Set(filter.kinds) : undefined;
	const project = filter.project ? normal(filter.project).replace(/^#/, '').replace(/[\\/]+$/, '') : undefined;
	const state = filter.state ? normal(filter.state) : undefined;
	return item => {
		if (kinds && !kinds.has(item.kind)) {
			return false;
		}
		if (project && ![item.project, ...item.projectKeys ?? []].some(name => !!name && normal(name).replace(/^#/, '') === project)) {
			return false;
		}
		if (state && !(item.state && normal(item.state).includes(state))) {
			return false;
		}
		if (filter.since !== undefined && !(item.at !== undefined && item.at >= filter.since)) {
			return false;
		}
		return filter.visible ? filter.visible(item) : true;
	};
}

const SNIPPET_CHARS = 90;

/** The stretch of a text where the most query words meet. */
function snippetOf(text: string | undefined, terms: readonly string[]): string | undefined {
	const body = text?.slice(0, MAX_ITEM_TEXT).replace(/\s+/g, ' ').trim();
	if (!body) {
		return undefined;
	}
	const asked = new Set(terms);
	const found: { readonly at: number; readonly term: string }[] = [];
	for (const match of body.matchAll(WORD)) {
		const term = words(match[0]).find(word => asked.has(word));
		if (term) {
			found.push({ at: match.index, term });
		}
	}
	let start = 0;
	let best = 0;
	for (let i = 0; i < found.length; i++) {
		const seen = new Set<string>();
		for (let j = i; j < found.length && found[j].at - found[i].at < SNIPPET_CHARS - 20; j++) {
			seen.add(found[j].term);
		}
		if (seen.size > best) {
			best = seen.size;
			start = found[i].at;
		}
	}
	const from = start > 12 ? body.lastIndexOf(' ', start - 8) + 1 : 0;
	return `${from > 0 ? '…' : ''}${body.slice(from, from + SNIPPET_CHARS).trim()}${from + SNIPPET_CHARS < body.length ? '…' : ''}`;
}

//#region Sources

interface ISourceState {
	readonly source: IVoltRetrievalSource;
	readonly items: Map<string, IVoltRetrievalItem>;
	stale: boolean;
	loading: Promise<void> | undefined;
	listener: IDisposable | undefined;
}

function sameItem(a: IVoltRetrievalItem, b: IVoltRetrievalItem): boolean {
	return a === b || (a.title === b.title && a.text === b.text && a.state === b.state && a.at === b.at && a.project === b.project && a.parked === b.parked && a.chat === b.chat
		&& a.kind === b.kind && a.keys?.join('\n') === b.keys?.join('\n') && a.projectKeys?.join('\n') === b.projectKeys?.join('\n'));
}

/** Keeps the index in step with its sources, and answers searches and reads. */
export class VoltRetrieval extends Disposable {

	private readonly index = new VoltRetrievalIndex();
	private readonly sources = new Set<ISourceState>();

	constructor(private readonly onError: (kind: VoltRetrievalKind, error: unknown) => void = () => { }, private readonly waitMs = SOURCE_WAIT_MS) {
		super();
		this._register(toDisposable(() => {
			for (const state of this.sources) {
				state.listener?.dispose();
			}
			this.sources.clear();
		}));
	}

	/** Items held: 0 until the first search. */
	get size(): number {
		return this.index.size;
	}

	register(source: IVoltRetrievalSource): IDisposable {
		const state: ISourceState = { source, items: new Map(), stale: true, loading: undefined, listener: undefined };
		this.sources.add(state);
		return toDisposable(() => {
			if (this.sources.delete(state)) {
				state.listener?.dispose();
				for (const ref of state.items.keys()) {
					this.index.delete(ref);
				}
			}
		});
	}

	private refresh(state: ISourceState): Promise<void> | undefined {
		if (state.loading) {
			return state.loading;
		}
		if (!state.stale) {
			return undefined;
		}
		state.stale = false;
		state.listener ??= state.source.onDidChange?.(() => { state.stale = true; });
		const apply = (items: readonly IVoltRetrievalItem[]) => {
			if (!this.sources.has(state)) {
				return;
			}
			const gone = new Set(state.items.keys());
			for (const item of items) {
				gone.delete(item.ref);
				const before = state.items.get(item.ref);
				if (!before || !sameItem(before, item)) {
					this.index.set(item);
				}
				state.items.set(item.ref, item);
			}
			for (const ref of gone) {
				state.items.delete(ref);
				this.index.delete(ref);
			}
		};
		const failed = (error: unknown) => {
			// What it said before stays; the next search asks again.
			state.stale = true;
			this.onError(state.source.kind, error);
		};
		try {
			const listed = state.source.list();
			if (!(listed instanceof Promise)) {
				apply(listed);
				return undefined;
			}
			return state.loading = listed.then(apply).catch(failed).finally(() => { state.loading = undefined; });
		} catch (error) {
			failed(error);
			return undefined;
		}
	}

	/** Brings the kinds asked for up to date; returns those that did not answer in time. */
	private async refreshAll(kinds: readonly VoltRetrievalKind[] | undefined): Promise<VoltRetrievalKind[]> {
		const states = [...this.sources].filter(state => !kinds?.length || kinds.includes(state.source.kind));
		const loading = states.map(state => this.refresh(state)).filter((load): load is Promise<void> => !!load);
		if (loading.length) {
			await raceTimeout(Promise.all(loading), this.waitMs);
		}
		return [...new Set(states.filter(state => state.loading).map(state => state.source.kind))];
	}

	async search(request: IVoltRetrievalQuery): Promise<IVoltRetrievalResult> {
		const pending = await this.refreshAll(request.kinds);
		const texts = new Map<string, IVoltRetrievalTextHit>();
		if (request.query.trim()) {
			await Promise.all([...this.sources].filter(state => state.source.search && (!request.kinds?.length || request.kinds.includes(state.source.kind))).map(async state => {
				try {
					for (const hit of await raceTimeout(Promise.resolve(state.source.search!(request.query, 60)), this.waitMs) ?? []) {
						texts.set(hit.ref, hit);
					}
				} catch (error) {
					this.onError(state.source.kind, error);
				}
			}));
		}
		return { ...this.index.query(request, texts), pending };
	}

	/** The item a ref names and its text, or undefined when there is none the caller may see. */
	async read(ref: string, part: string | undefined, visible?: (item: IVoltRetrievalItem) => boolean): Promise<{ readonly item: IVoltRetrievalItem; readonly text: string } | undefined> {
		await this.refreshAll(undefined);
		const found = this.index.resolve(ref);
		if (!found || (visible && !visible(found.item))) {
			return undefined;
		}
		const state = [...this.sources].find(candidate => candidate.items.has(found.item.ref));
		const text = await state?.source.read(found.item, part ?? found.part);
		return text === undefined ? undefined : { item: found.item, text };
	}
}

//#endregion

//#region What the agent reads

/** Roughly the tokens of a text, as the budgets here count them. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

/** One result line stays under this many characters (about 40 tokens). */
export const MAX_RESULT_CHARS = 158;

const clipTo = (text: string, chars: number) => text.length <= chars ? text : `${text.slice(0, Math.max(1, chars - 1)).trimEnd()}…`;

export function compactAge(at: number, now: number): string {
	const minutes = Math.max(0, Math.round((now - at) / 60_000));
	return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 48 * 60 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

/** `chat · Fix checkout totals · running · 3h · shop · "…tax is added twice…" · volt://session/…` */
export function formatHit(hit: IVoltRetrievalHit, now: number): string {
	const { item } = hit;
	const one = (text: string) => text.replace(/\s+/g, ' ').trim();
	const ref = `${item.ref}${hit.part ? ` part ${hit.part}` : ''}`;
	const room = Math.max(24, MAX_RESULT_CHARS - ref.length - 3);
	const facts = [item.state ? clipTo(one(item.state), 16) : undefined, item.at ? compactAge(item.at, now) : undefined, item.project && item.kind !== 'project' ? clipTo(one(item.project), 18) : undefined].filter(Boolean).join(' · ');
	const head = `${item.kind} · `;
	let line = head + clipTo(one(item.title) || 'Untitled', Math.max(12, Math.min(60, room - head.length - facts.length - 3)));
	line += facts ? ` · ${facts}` : '';
	const left = room - line.length - 5;
	if (hit.snippet && left >= 16 && normal(hit.snippet) !== normal(item.title)) {
		line += ` · "${clipTo(one(hit.snippet), left)}"`;
	}
	return `${line} · ${ref}`;
}

export function formatResults(result: IVoltRetrievalResult, request: IVoltRetrievalQuery): string {
	const now = request.now ?? Date.now();
	const offset = request.offset ?? 0;
	const waiting = result.pending.length ? `\nStill loading: ${result.pending.join(', ')}. Search again for those.` : '';
	if (!result.hits.length) {
		return `${offset ? 'No more results.' : 'Nothing found. Try fewer or other words, or drop a filter.'}${waiting}`;
	}
	const next = offset + result.hits.length;
	const more = next < result.total ? `\n${result.total - next} more: same call with more:"${next}".` : '';
	return `${result.hits.map(hit => formatHit(hit, now)).join('\n')}${more}${waiting}`;
}

/** Characters `volt_read` returns at once (about 1,500 tokens). */
export const VOLT_READ_CHARS = 6_000;

/** A long text a page at a time; `part` is the page, from 1. */
export function pageOf(text: string, part: string | undefined, chars = VOLT_READ_CHARS): string {
	const body = text.trim();
	if (body.length <= chars) {
		return body;
	}
	const pages = Math.ceil(body.length / chars);
	const page = Math.max(1, Math.min(pages, Math.floor(Number(part)) || 1));
	return `${body.slice((page - 1) * chars, page * chars)}\n[part ${page} of ${pages}${page < pages ? `; the next is part:"${page + 1}"` : ''}]`;
}

//#endregion
