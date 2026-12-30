/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IVoltChannel, IVoltChannelAction, IVoltChannelButton, IVoltChannelIO, IVoltChannelMessage, IVoltChannelOutgoing, IVoltChannelRequest, IVoltChannelResponse, IVoltChannelSent, VoltChannelKind, VoltChannelState } from './voltChannels.js';

/**
 * What the chat-app adapters share: the connect loop with backoff, HTTP that waits out rate limits,
 * splitting long answers, coalesced edits, and Markdown in each app's dialect. An adapter adds only
 * its protocol. Messages in errors, states and logs never hold a token, an address or message text.
 */

// #region Small helpers

/** Needs the user: a wrong token, a missing permission. The channel stops until it is set up again. */
export class ChannelFatalError extends Error { }

/** The app refused one call. `code` is the app's own error code, when it gave one. */
export class ChannelHttpError extends Error {
	constructor(message: string, readonly status: number, readonly code?: string) {
		super(message);
	}
}

/** Full jitter: many Volts that lost the same server do not come back in one wave. */
export function backoffDelay(attempt: number, random = Math.random, baseMs = 1000, maxMs = 60_000): number {
	const ceiling = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 16));
	return Math.round(ceiling / 2 + random() * ceiling / 2);
}

/** Seconds or an HTTP date, as milliseconds to wait. */
export function parseRetryAfter(value: string | null | undefined, now: number): number | undefined {
	if (!value) {
		return undefined;
	}
	const seconds = Number(value);
	if (Number.isFinite(seconds)) {
		return Math.max(0, Math.ceil(seconds * 1000));
	}
	const date = Date.parse(value);
	return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** Remembers the last ids only, so a channel that runs for months does not grow. */
export class SeenIds {
	private readonly ids = new Set<string>();

	constructor(private readonly max = 1000) { }

	/** True the first time an id is added. */
	add(id: string): boolean {
		if (this.ids.has(id)) {
			return false;
		}
		this.ids.add(id);
		if (this.ids.size > this.max) {
			this.ids.delete(this.ids.values().next().value!);
		}
		return true;
	}
}

/** A map that forgets its oldest entry. */
export class RecentMap<T> {
	private readonly map: Map<string, T>;

	constructor(private readonly max = 500, entries: Iterable<[string, T]> = []) {
		this.map = new Map(entries);
	}

	get(key: string): T | undefined {
		return this.map.get(key);
	}

	set(key: string, value: T): void {
		this.map.delete(key);
		this.map.set(key, value);
		if (this.map.size > this.max) {
			this.map.delete(this.map.keys().next().value!);
		}
	}

	toJSON(): [string, T][] {
		return [...this.map];
	}
}

/** A {@link RecentMap} that survives a restart, in the channel's memory. */
export class StoredMap<T> {
	private readonly map: RecentMap<T>;

	constructor(private readonly io: IVoltChannelIO, private readonly key: string, max = 200) {
		const stored = parseJson(io.memory.get(key));
		this.map = new RecentMap<T>(max, Array.isArray(stored) ? stored.filter((entry): entry is [string, T] => Array.isArray(entry) && typeof entry[0] === 'string') : []);
	}

	get(key: string): T | undefined {
		return this.map.get(key);
	}

	set(key: string, value: T): void {
		this.map.set(key, value);
		this.io.memory.set(this.key, JSON.stringify(this.map));
	}
}

export interface IJsonNode {
	readonly [key: string]: Json;
	readonly [index: number]: Json;
}

/**
 * Parsed JSON of unknown shape: any member can be named, and may be missing, so read it with `?.` and
 * through `str`, `list`, `Number` or `typeof`.
 */
export type Json = IJsonNode | (string & IJsonNode) | (number & IJsonNode) | (boolean & IJsonNode);

/** Undefined for anything that is not JSON: a proxy's HTML error page must not throw. */
export function parseJson(text: string | undefined): Json | undefined {
	if (!text) {
		return undefined;
	}
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

export function str(value: unknown): string {
	return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

export function list(value: unknown): Json[] {
	return Array.isArray(value) ? value : [];
}

export function strings(value: unknown): string[] {
	return list(value).map(str);
}

export function form(values: Readonly<Record<string, string | undefined>>): string {
	return Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined)
		.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
}

export function utf8(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

export function utf8Length(text: string): number {
	return utf8(text).byteLength;
}

export function toBase64(data: string | Uint8Array): string {
	return encodeBase64(VSBuffer.wrap(typeof data === 'string' ? utf8(data) : data));
}

export function toBase64Url(data: string | Uint8Array): string {
	return encodeBase64(VSBuffer.wrap(typeof data === 'string' ? utf8(data) : data), false, true);
}

export function fromBase64(text: string): Uint8Array {
	return decodeBase64(text.replace(/[^A-Za-z0-9+/_=-]/g, '')).buffer;
}

export function escapeRegExp(text: string): string {
	return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

export function isLocalHost(host: string): boolean {
	return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function isPrivateHost(host: string): boolean {
	return isLocalHost(host) || /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local');
}

/**
 * The server address a person typed, without a trailing slash. Plain http is accepted on the own
 * machine or network only: the token travels with every call.
 */
export function serverUrl(value: string | undefined, what: string): string {
	const text = (value ?? '').trim();
	let url: URL;
	try {
		url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
	} catch {
		throw new ChannelFatalError(`The ${what} address is not valid. It looks like https://chat.example.com.`);
	}
	if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateHost(url.hostname))) {
		throw new ChannelFatalError(`The ${what} address must start with https://.`);
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function socketUrl(url: string): string {
	return url.replace(/^http/, 'ws');
}

export function required(values: Readonly<Record<string, string>>, id: string, label: string): string {
	const value = values[id]?.trim();
	if (!value) {
		throw new ChannelFatalError(`${label} is missing.`);
	}
	return value;
}

/** Splits "a, b c" into its parts. */
export function words(value: string | undefined): string[] {
	return (value ?? '').split(/[\s,;]+/).filter(Boolean);
}

function own(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

export async function hmacSha256(secret: string, body: string | Uint8Array): Promise<Uint8Array> {
	const key = await globalThis.crypto.subtle.importKey('raw', own(utf8(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, own(typeof body === 'string' ? utf8(body) : body)));
}

/** A JWT signed with a service account's PKCS#8 key (RS256). */
export async function signJwt(privateKeyPem: string, header: object, claims: object): Promise<string> {
	const der = fromBase64(privateKeyPem.replace(/-----[^-]+-----/g, ''));
	const key = await globalThis.crypto.subtle.importKey('pkcs8', own(der), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
	const content = `${toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...header }))}.${toBase64Url(JSON.stringify(claims))}`;
	const signature = await globalThis.crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, own(utf8(content)));
	return `${content}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Compares all of it whatever differs, so the time taken tells a forger nothing. */
export function sameSecret(a: string, b: string): boolean {
	let difference = a.length ^ b.length;
	for (let i = 0; i < b.length; i++) {
		difference |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
	}
	return difference === 0;
}

/** Whether `given` is the HMAC-SHA256 of the raw body, written the way the app writes it. */
export async function isSignedBody(secret: string, body: string | Uint8Array, given: string | undefined, encoding: 'hex' | 'base64', prefix = ''): Promise<boolean> {
	if (!secret || !given?.startsWith(prefix)) {
		return false;
	}
	const digest = await hmacSha256(secret, body);
	return sameSecret(given.slice(prefix.length), encoding === 'hex' ? hex(digest) : toBase64(digest));
}

const KEYS_FRESH_MS = 24 * 3_600_000;
const KEYS_RETRY_MS = 5 * 60_000;
const CLOCK_SKEW_S = 300;

/** Checks RS256 tokens against the public keys their issuer publishes (as JWKs). */
export class JwtVerifier {
	private keys: readonly Json[] = [];
	private fetchedAt = -Infinity;

	constructor(private readonly fetchKeys: () => Promise<readonly Json[]>, private readonly now: () => number) { }

	/** The claims and the key that signed them; undefined for anything not signed, expired, or meant for someone else. */
	async verify(jwt: string, issuer: string, audience: string): Promise<{ readonly claims: Json; readonly key: Json } | undefined> {
		const [head, payload, signature, ...more] = jwt.split('.');
		if (!head || !payload || !signature || more.length) {
			return undefined;
		}
		let header: Json | undefined;
		let claims: Json | undefined;
		let signed: Uint8Array;
		try {
			header = parseJson(new TextDecoder().decode(fromBase64(head)));
			claims = parseJson(new TextDecoder().decode(fromBase64(payload)));
			signed = fromBase64(signature);
		} catch {
			return undefined;
		}
		const now = this.now() / 1000;
		if (header?.alg !== 'RS256' || !str(header.kid) || claims?.iss !== issuer || claims.aud !== audience
			|| !(Number(claims.exp) > now - CLOCK_SKEW_S) || Number(claims.nbf ?? claims.iat ?? 0) > now + CLOCK_SKEW_S) {
			return undefined;
		}
		const find = () => this.keys.find(key => key?.kid === header.kid && key?.kty === 'RSA');
		const age = this.now() - this.fetchedAt;
		if (age > KEYS_FRESH_MS || (!find() && age > KEYS_RETRY_MS)) {
			this.keys = await this.fetchKeys();
			this.fetchedAt = this.now();
		}
		const key = find();
		if (!key) {
			return undefined;
		}
		const publicKey = await globalThis.crypto.subtle.importKey('jwk', { kty: 'RSA', n: str(key.n), e: str(key.e), alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
		const valid = await globalThis.crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, own(signed), own(utf8(`${head}.${payload}`)));
		return valid ? { claims, key } : undefined;
	}
}

/** An access token that lasts an hour or so, asked for again shortly before it ends. */
export class AccessToken {
	private value: { readonly token: string; readonly until: number } | undefined;

	constructor(private readonly ask: () => Promise<Json | undefined>, private readonly now: () => number) { }

	async get(): Promise<string> {
		if (!this.value || this.now() >= this.value.until) {
			const answer = await this.ask();
			const token = str(answer?.access_token);
			if (!token) {
				throw new Error('The answer held no access token.');
			}
			this.value = { token, until: this.now() + Math.max(60, (Number(answer?.expires_in) || 3600) - 300) * 1000 };
		}
		return this.value.token;
	}

	clear(): void {
		this.value = undefined;
	}
}

export function hex(bytes: Uint8Array): string {
	return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };

/** The text of simple HTML (a Mastodon post, an HTML-only mail). */
export function htmlToText(html: string): string {
	return html
		.replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, '')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, '\n')
		.replace(/<[^>]*>/g, '')
		.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
			if (name[0] !== '#') {
				return ENTITIES[name.toLowerCase()] ?? all;
			}
			const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
			return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '';
		})
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

// #endregion

// #region Markdown

/** How one app writes each piece. `text` escapes; the others get text that is already written. */
export interface IMarkdownDialect {
	text(text: string): string;
	bold(inner: string): string;
	italic(inner: string): string;
	strike(inner: string): string;
	/** Raw code, not escaped yet. */
	code(code: string): string;
	fence(code: string, language: string): string;
	link(label: string, url: string): string;
	heading(inner: string): string;
	item(inner: string, indent: string, marker: string): string;
	quote(inner: string): string;
	/** Joins the written lines; HTML has its own breaks. */
	readonly newline?: string;
}

const same = (text: string) => text;
const linkText = (label: string, url: string) => label === url || !label ? url : `${label} (${url})`;

/** No formatting: links keep their address, code keeps its text. */
export const PLAIN: IMarkdownDialect = {
	text: same, bold: same, italic: same, strike: same, code: same,
	fence: code => code,
	link: linkText,
	heading: same,
	item: (inner, indent, marker) => `${indent}${marker === '-' ? '•' : marker} ${inner}`,
	quote: inner => `> ${inner}`,
};

/** Google Chat: `*bold*`, `_italic_`, `<url|label>`. A `<` in text would start a mention or a link. */
export const GOOGLE_CHAT: IMarkdownDialect = {
	...PLAIN,
	text: text => text.replace(/</g, '<\u200B'),
	bold: inner => `*${inner}*`,
	italic: inner => `_${inner}_`,
	strike: inner => `~${inner}~`,
	code: code => `\`${code}\``,
	fence: code => `\`\`\`\n${code}\n\`\`\``,
	link: (label, url) => `<${url}|${label.replace(/[|>]/g, ' ')}>`,
	heading: inner => `*${inner}*`,
};

/** WhatsApp: the same marks, and links are written out. */
export const WHATSAPP: IMarkdownDialect = {
	...GOOGLE_CHAT,
	text: same,
	link: linkText,
	fence: code => `\`\`\`${code}\`\`\``,
};

export function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export const HTML: IMarkdownDialect = {
	text: escapeHtml,
	bold: inner => `<strong>${inner}</strong>`,
	italic: inner => `<em>${inner}</em>`,
	strike: inner => `<del>${inner}</del>`,
	code: code => `<code>${escapeHtml(code)}</code>`,
	fence: (code, language) => `<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ''}>${escapeHtml(code)}</code></pre>`,
	link: (label, url) => `<a href="${escapeHtml(url)}">${label}</a>`,
	heading: inner => `<strong>${inner}</strong>`,
	item: (inner, indent, marker) => `${'&nbsp;'.repeat(indent.length)}${marker === '-' ? '•' : marker} ${inner}`,
	quote: inner => `<blockquote>${inner}</blockquote>`,
	newline: '<br>',
};

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\[([^\]\n]*)\]\(((?:https?|mailto|volt[\w-]*):[^\s)]+)\)|(\*\*|__)(?=\S)([\s\S]*?\S)\5|~~(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([^*\n]*[^\s*])\*|(?<![\w_])_(?=[^\s_])([^_\n]*[^\s_])_(?![\w_])|\\([\\`*_{}[\]()#+\-.!~>|])/g;

function writeInline(text: string, to: IMarkdownDialect): string {
	let out = '';
	let last = 0;
	for (const match of text.matchAll(INLINE)) {
		out += to.text(text.slice(last, match.index));
		last = match.index + match[0].length;
		if (match[2] !== undefined) {
			out += to.code(match[2]);
		} else if (match[4] !== undefined) {
			out += to.link(to.text(match[3]) || to.text(match[4]), match[4]);
		} else if (match[6] !== undefined) {
			out += to.bold(writeInline(match[6], to));
		} else if (match[7] !== undefined) {
			out += to.strike(writeInline(match[7], to));
		} else if (match[8] !== undefined || match[9] !== undefined) {
			out += to.italic(writeInline(match[8] ?? match[9], to));
		} else {
			out += to.text(match[10]);
		}
	}
	return out + to.text(text.slice(last));
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;

/** Markdown in an app's own dialect. */
export function writeMarkdown(markdown: string, to: IMarkdownDialect): string {
	const out: string[] = [];
	const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
	for (let i = 0; i < lines.length; i++) {
		const fence = FENCE.exec(lines[i]);
		if (fence) {
			const code: string[] = [];
			while (++i < lines.length && !lines[i].trimStart().startsWith(fence[1])) {
				code.push(lines[i]);
			}
			out.push(to.fence(code.join('\n'), fence[2]));
			continue;
		}
		const heading = /^#{1,6}\s+(.*?)\s*#*$/.exec(lines[i]);
		const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
		const quote = /^>\s?(.*)$/.exec(lines[i]);
		out.push(heading ? to.heading(writeInline(heading[1].replace(/\*\*/g, ''), to))
			: item ? to.item(writeInline(item[3], to), item[1], /\d/.test(item[2]) ? item[2] : '-')
				: quote ? to.quote(writeInline(quote[1], to))
					: writeInline(lines[i], to));
	}
	return out.join(to.newline ?? '\n');
}

/**
 * Stops `@all` and `@name` in an agent's text from notifying anyone, without changing how it looks.
 * An address keeps the `@` of its path (`https://example.social/@name`), so links still work.
 */
export function muteMentions(text: string): string {
	return text.replace(/https?:\/\/\S+|@(?=[\w*])/g, found => found === '@' ? '@\u200B' : found.replace(/(?<![\w/=])@(?=[\w*])/g, '@\u200B'));
}

function largest(low: number, high: number, fits: (n: number) => boolean): number {
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (fits(middle)) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	return low;
}

/**
 * Cuts Markdown into messages of at most `max`, measured as the app will count them. It cuts between
 * lines, and a code fence that is cut is closed and opened again, so every part reads right alone.
 */
export function splitMarkdown(markdown: string, max: number, measure: (markdown: string) => number = text => text.length): string[] {
	const text = markdown.replace(/\r\n?/g, '\n').trim();
	if (!text) {
		return [];
	}
	if (measure(text) <= max) {
		return [text];
	}
	const parts: string[] = [];
	const lines = text.split('\n');
	/** The fence line this part starts inside of. */
	let fence = '';
	while (lines.length) {
		const build = (count: number) => {
			const taken = lines.slice(0, count);
			let open = fence;
			for (const line of taken) {
				const match = FENCE.exec(line);
				if (match) {
					open = open ? '' : `${match[1]}${match[2]}`;
				}
			}
			const body = `${fence ? `${fence}\n` : ''}${taken.join('\n')}${open ? `\n${/^(`+|~+)/.exec(open)![0]}` : ''}`;
			return { body, open };
		};
		let count = largest(0, lines.length, n => n === 0 || measure(build(n).body) <= max);
		if (count === 0) {
			// One line is longer than a message: cut it at a space, never inside a surrogate pair.
			const line = lines[0];
			let cut = largest(1, line.length - 1, n => {
				lines[0] = line.slice(0, n);
				return measure(build(1).body) <= max;
			});
			const space = line.lastIndexOf(' ', cut);
			if (space > cut / 2) {
				cut = space + 1;
			}
			if (cut > 1 && /[\uD800-\uDBFF]/.test(line[cut - 1])) {
				cut--;
			}
			lines[0] = line.slice(0, cut);
			lines.splice(1, 0, line.slice(cut));
			count = 1;
		} else if (count < lines.length) {
			// Prefer the last blank line, when it does not leave the part half empty.
			for (let i = count - 1; i > count / 2; i--) {
				if (!lines[i].trim() && !build(i).open) {
					count = i;
					break;
				}
			}
		}
		const { body, open } = build(count);
		if (body.trim()) {
			parts.push(body.replace(/^\n+|\s+$/g, ''));
		}
		lines.splice(0, count);
		while (!open && lines.length && !lines[0].trim()) {
			lines.shift();
		}
		fence = open;
	}
	return parts;
}

// #endregion

// #region Channel

export interface IChannelRequest {
	readonly method?: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly json?: unknown;
	readonly form?: Readonly<Record<string, string | undefined>>;
	readonly body?: string;
	/** Aborted after this long. */
	readonly timeoutMs?: number;
	/** Doing it twice changes nothing (a read, or a send with an idempotency key): network errors are retried. */
	readonly safe?: boolean;
	/** The app's error code in a refused call's body. */
	readonly code?: (body: Json | undefined) => unknown;
}

export interface IChannelResponse {
	readonly status: number;
	readonly body: Json | undefined;
	readonly text: string;
	readonly header: (name: string) => string | null;
}

export interface IChannelLimits {
	readonly maxLength: number;
	/** Longest text that may carry buttons; a longer one gets them in a message of its own. */
	readonly buttonText?: number;
	readonly maxButtons?: number;
	/** An answer is cut after this many messages, with a hint to open Volt. */
	readonly maxParts?: number;
	/** Between two messages in one conversation. */
	readonly gapMs?: number;
	readonly editGapMs?: number;
}

/** One message as the app gets it: Markdown that already fits. */
export interface IChannelPart {
	readonly conversation: string;
	readonly thread?: string;
	readonly markdown: string;
	readonly buttons: readonly IVoltChannelButton[];
}

const CUT_NOTE = '… The rest is in Volt.';
const MAX_RATE_WAIT_MS = 60_000;

export abstract class VoltChannelBase extends Disposable implements IVoltChannel {
	private readonly _onDidChangeState = this._register(new Emitter<VoltChannelState>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private readonly _onDidReceive = this._register(new Emitter<IVoltChannelMessage>());
	readonly onDidReceive = this._onDidReceive.event;
	private readonly _onDidAct = this._register(new Emitter<IVoltChannelAction>());
	readonly onDidAct = this._onDidAct.event;

	private _state: VoltChannelState = { kind: 'off' };
	get state(): VoltChannelState { return this._state; }

	/** Cancelled when the channel is disposed. */
	protected readonly alive: CancellationToken;
	protected readonly seen = new SeenIds();
	private started = false;
	private healthy = false;
	/** The messages after the first of an answer that needed several, by the first one's id. */
	private readonly rest = new RecentMap<string[]>(200);
	private readonly firstOf = new RecentMap<string>(500);
	private readonly edits = new Map<string, { latest: IVoltChannelOutgoing | undefined; readonly done: Promise<void> }>();
	private readonly editedAt = new RecentMap<number>(200);
	private readonly sending = new Map<string, Promise<void>>();
	private readonly sentAt = new RecentMap<number>(200);
	/** What the numbers under a message stand for, by the place they can be answered in. */
	private readonly choices = new RecentMap<{ readonly messageId: string; readonly actions: readonly string[] } | undefined>(200);
	/** The message each button is on, for apps that report a press without it. */
	private readonly messageOfAction = new RecentMap<string>(500);

	constructor(readonly kind: VoltChannelKind, protected readonly label: string, protected readonly io: IVoltChannelIO, protected readonly limits: IChannelLimits) {
		super();
		const source = new CancellationTokenSource();
		this.alive = source.token;
		this._register(toDisposable(() => source.dispose(true)));
	}

	/** One connection: resolves when it ended and should be opened again, throws when it failed. */
	protected abstract run(token: CancellationToken): Promise<void>;
	protected abstract post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent>;
	/** Changes a message. Absent when the app cannot. */
	protected patch?(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void>;
	/** The length of Markdown as the app counts it once written in its dialect. */
	protected measure(markdown: string): number {
		return markdown.length;
	}
	/** Buttons the app cannot show are written into the text. */
	protected canShow(_button: IVoltChannelButton): boolean {
		return false;
	}

	override dispose(): void {
		super.dispose();
		this._state = { kind: 'off' };
	}

	start(): void {
		if (!this.started && !this.alive.isCancellationRequested) {
			this.started = true;
			void this.loop();
		}
	}

	private async loop(): Promise<void> {
		let attempt = 0;
		while (!this.alive.isCancellationRequested) {
			this.healthy = false;
			this.setState({ kind: 'connecting' });
			let failure: unknown;
			const source = new CancellationTokenSource(this.alive);
			try {
				await this.run(source.token);
			} catch (error) {
				failure = error;
			} finally {
				source.dispose(true);
			}
			if (this.alive.isCancellationRequested) {
				return;
			}
			if (failure instanceof ChannelFatalError) {
				this.io.log(`${this.label}: stopped, needs setup`);
				this.setState({ kind: 'error', message: failure.message });
				return;
			}
			if (this.healthy) {
				attempt = 0;
			}
			// An ordinary end after a working connection (a server asking to reconnect) is not a failure.
			const wait = !failure && this.healthy ? 0 : failure instanceof RateLimitError ? Math.max(failure.waitMs, 1000) : backoffDelay(attempt++);
			if (wait) {
				const message = failure instanceof ChannelHttpError || failure instanceof RateLimitError ? failure.message : `Lost the connection to ${this.label}.`;
				this.io.log(`${this.label}: reconnecting in ${Math.round(wait / 1000)} s`);
				this.setState({ kind: 'retrying', message, at: this.io.now() + wait });
				await this.wait(wait, this.alive);
			}
		}
	}

	private setState(state: VoltChannelState): void {
		if (!this.alive.isCancellationRequested) {
			this._state = state;
			this._onDidChangeState.fire(state);
		}
	}

	protected connected(account: string): void {
		this.healthy = true;
		if (this._state.kind !== 'connected' || this._state.account !== account) {
			this.setState({ kind: 'connected', account });
		}
	}

	/** A delay that ends early, without throwing, when the token is cancelled. */
	protected async wait(ms: number, token: CancellationToken): Promise<void> {
		try {
			await this.io.delay(ms, token);
		} catch {
			// Cancelled: the caller looks at the token.
		}
	}

	protected deliver(message: IVoltChannelMessage): void {
		const text = message.text.trim();
		if (this.alive.isCancellationRequested || !text || message.from.isBot || !this.seen.add(`m:${message.id}`)) {
			return;
		}
		const choices = /^\d{1,2}$/.test(text) ? this.choices.get(placeKey(message.conversation, message.thread)) : undefined;
		const action = choices?.actions[Number(text) - 1];
		if (choices && action && !message.from.anonymous) {
			return this.act({ id: message.id, conversation: message.conversation, thread: message.thread, messageId: choices.messageId, from: message.from, action });
		}
		this._onDidReceive.fire({ ...message, text });
	}

	/** The message a button was sent on. */
	protected messageOf(action: string): string {
		return this.messageOfAction.get(action) ?? '';
	}

	/** Remembers what can be pressed, or answered with a number, on a message. */
	private noteButtons(message: IVoltChannelOutgoing, sent: IVoltChannelSent, edited: boolean): void {
		const buttons = (message.buttons ?? []).filter(button => button.action);
		buttons.forEach(button => this.messageOfAction.set(button.action!, sent.messageId));
		const shown = this.shownButtons(message);
		const actions = buttons.filter(button => !shown.includes(button)).map(button => button.action!);
		for (const place of new Set([placeKey(message.conversation, message.thread), placeKey(message.conversation, sent.thread)])) {
			if (actions.length) {
				this.choices.set(place, { messageId: sent.messageId, actions });
			} else if (edited && this.choices.get(place)?.messageId === sent.messageId) {
				this.choices.set(place, undefined);
			}
		}
	}

	protected act(action: IVoltChannelAction): void {
		if (!this.alive.isCancellationRequested && action.action && !action.from.isBot && !action.from.anonymous && this.seen.add(`a:${action.id}`)) {
			this._onDidAct.fire({ ...action, messageId: this.firstOf.get(action.messageId) ?? action.messageId });
		}
	}

	// #region Sending

	/** The buttons the app shows as such. The others are written out, as links and numbered choices. */
	private shownButtons(message: IVoltChannelOutgoing): IVoltChannelButton[] {
		return (message.buttons ?? []).filter(button => this.canShow(button)).slice(0, this.limits.maxButtons ?? Infinity);
	}

	/** The messages one answer becomes, with the buttons on the last. */
	protected parts(message: IVoltChannelOutgoing): IChannelPart[] {
		const shown = this.shownButtons(message);
		const links = (message.buttons ?? []).filter(button => !shown.includes(button) && button.url).map(button => `[${button.label}](${button.url})`);
		const choices = (message.buttons ?? []).filter(button => !shown.includes(button) && button.action).map(button => button.label);
		const markdown = [message.markdown, links.join('\n'), choices.length ? `Reply with a number:\n${choices.map((choice, index) => `${index + 1}. ${choice}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
		const measure = (text: string) => this.measure(text);
		let texts = splitMarkdown(markdown, this.limits.maxLength, measure);
		const maxParts = this.limits.maxParts ?? 20;
		if (texts.length > maxParts) {
			const last = splitMarkdown(texts[maxParts - 1], this.limits.maxLength - CUT_NOTE.length - 8, measure)[0];
			texts = [...texts.slice(0, maxParts - 1), `${last}\n\n${CUT_NOTE}`];
		}
		if (shown.length && (!texts.length || (this.limits.buttonText !== undefined && measure(texts[texts.length - 1]) > this.limits.buttonText))) {
			texts.push('Choose one:');
		}
		return texts.map((text, index) => ({ conversation: message.conversation, thread: message.thread, markdown: text, buttons: index === texts.length - 1 ? shown : [] }));
	}

	async send(message: IVoltChannelOutgoing, token: CancellationToken = CancellationToken.None): Promise<IVoltChannelSent> {
		// One after the other in a conversation, so the parts of two answers do not mix.
		const before = this.sending.get(message.conversation) ?? Promise.resolve();
		const result = before.then(() => this.sendParts(message, token));
		const settled = result.then(() => undefined, () => undefined);
		this.sending.set(message.conversation, settled);
		void settled.then(() => {
			if (this.sending.get(message.conversation) === settled) {
				this.sending.delete(message.conversation);
			}
		});
		return result;
	}

	private async sendParts(message: IVoltChannelOutgoing, token: CancellationToken): Promise<IVoltChannelSent> {
		const parts = this.parts(message);
		if (!parts.length) {
			throw new Error('There is no text to send.');
		}
		let first: IVoltChannelSent | undefined;
		const more: string[] = [];
		for (const part of parts) {
			const sent = await this.postPaced(first?.thread && !part.thread ? { ...part, thread: first.thread } : part, token);
			if (first) {
				more.push(sent.messageId);
				this.firstOf.set(sent.messageId, first.messageId);
			}
			first ??= sent;
		}
		if (more.length) {
			this.rest.set(first!.messageId, more);
		}
		this.noteButtons(message, first!, false);
		return first!;
	}

	private async postPaced(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const wait = (this.sentAt.get(part.conversation) ?? -Infinity) + (this.limits.gapMs ?? 0) - this.io.now();
		if (wait > 0) {
			await this.wait(wait, token);
		}
		this.checkSend(token);
		const sent = await this.post(part, token);
		this.sentAt.set(part.conversation, this.io.now());
		return sent;
	}

	private checkSend(token: CancellationToken): void {
		if (token.isCancellationRequested || this.alive.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	/** Edits that arrive faster than the app allows become one: only the newest text is sent. */
	async edit(messageId: string, message: IVoltChannelOutgoing, token: CancellationToken = CancellationToken.None): Promise<void> {
		this.checkSend(token);
		if (!this.patch) {
			await this.send(message, token);
			return;
		}
		const running = this.edits.get(messageId);
		if (running) {
			running.latest = message;
			return running.done;
		}
		const run = async () => {
			await Promise.resolve();
			try {
				for (let next = entry.latest; next; next = entry.latest) {
					const wait = (this.editedAt.get(messageId) ?? -Infinity) + (this.limits.editGapMs ?? 1000) - this.io.now();
					if (wait > 0) {
						await this.wait(wait, this.alive);
						this.checkSend(CancellationToken.None);
						next = entry.latest ?? next;
					}
					entry.latest = undefined;
					await this.editParts(messageId, next);
					this.editedAt.set(messageId, this.io.now());
				}
			} finally {
				this.edits.delete(messageId);
			}
		};
		const entry: { latest: IVoltChannelOutgoing | undefined; done: Promise<void> } = { latest: message, done: undefined! };
		entry.done = run();
		this.edits.set(messageId, entry);
		return entry.done;
	}

	private async editParts(messageId: string, message: IVoltChannelOutgoing): Promise<void> {
		const parts = this.parts(message);
		const ids = [messageId, ...this.rest.get(messageId) ?? []];
		for (let i = 0; i < parts.length; i++) {
			if (ids[i]) {
				await this.patch!(ids[i], parts[i], this.alive);
			} else {
				const sent = await this.postPaced(parts[i], this.alive);
				ids.push(sent.messageId);
				this.firstOf.set(sent.messageId, messageId);
				this.rest.set(messageId, ids.slice(1));
			}
		}
		// The new text is shorter: what is left of the old one must not stay.
		for (const id of ids.slice(Math.max(parts.length, 1))) {
			await this.patch!(id, { conversation: message.conversation, thread: message.thread, markdown: '…', buttons: [] }, this.alive);
		}
		this.rest.set(messageId, ids.slice(1));
		this.noteButtons(message, { messageId, thread: message.thread }, true);
	}

	// #endregion

	// #region Network

	/**
	 * A call that waits out a rate limit (429) and tries again. A send that failed in the network is
	 * not repeated unless it is `safe`: twice is worse than an error.
	 */
	protected async request(url: string, init: IChannelRequest = {}, token: CancellationToken = this.alive): Promise<IChannelResponse> {
		const safe = init.safe ?? (init.method ?? 'GET') === 'GET';
		for (let attempt = 0; ; attempt++) {
			let response: IChannelResponse | undefined;
			try {
				response = await this.fetchOnce(url, init, token);
			} catch (error) {
				if (token.isCancellationRequested || this.alive.isCancellationRequested) {
					throw new CancellationError();
				}
				// The original error can hold the address, and an address can hold a token.
				if (!safe || attempt >= 2) {
					throw new ChannelHttpError(`Could not reach ${this.label}.`, 0);
				}
			}
			if (response && response.status !== 429 && !(safe && response.status >= 500 && attempt < 2)) {
				if (response.status >= 200 && response.status < 300) {
					return response;
				}
				const code = str(init.code?.(response.body) ?? response.body?.errcode ?? response.body?.code ?? response.body?.id ?? response.body?.error?.code ?? response.body?.error);
				throw new ChannelHttpError(`${this.label} refused the call (${response.status}).`, response.status, /^[\w.:-]{1,80}$/.test(code) ? code : undefined);
			}
			const asked = response?.status === 429 ? this.rateWait(response) : undefined;
			const wait = asked ?? backoffDelay(attempt);
			if (attempt >= 4 || wait > MAX_RATE_WAIT_MS) {
				throw response?.status === 429 ? new RateLimitError(`${this.label} asked to slow down.`, wait) : new ChannelHttpError(`${this.label} has a problem (${response?.status ?? 0}).`, response?.status ?? 0);
			}
			await this.wait(wait, token);
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
		}
	}

	/** How long a 429 asks to wait. */
	protected rateWait(response: IChannelResponse): number | undefined {
		const seconds = response.body?.retry_after ?? response.body?.['retry-after'];
		return parseRetryAfter(response.header('retry-after'), this.io.now()) ?? (typeof seconds === 'number' ? Math.ceil(seconds * 1000) : undefined);
	}

	private async fetchOnce(url: string, init: IChannelRequest, token: CancellationToken): Promise<IChannelResponse> {
		const store = new DisposableStore();
		const controller = new AbortController();
		store.add(token.onCancellationRequested(() => controller.abort()));
		store.add(this.alive.onCancellationRequested(() => controller.abort()));
		const timer = new CancellationTokenSource();
		store.add(toDisposable(() => timer.dispose(true)));
		void this.wait(init.timeoutMs ?? 30_000, timer.token).then(() => {
			if (!timer.token.isCancellationRequested) {
				controller.abort();
			}
		});
		try {
			const body = init.json !== undefined ? JSON.stringify(init.json) : init.form ? form(init.form) : init.body;
			const response = await this.io.fetch(url, {
				method: init.method ?? 'GET',
				headers: {
					...(init.json !== undefined ? { 'Content-Type': 'application/json' } : init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
					...init.headers,
				},
				body,
				signal: controller.signal,
			});
			const text = await response.text();
			return { status: response.status, text, body: parseJson(text), header: name => response.headers.get(name) };
		} finally {
			store.dispose();
		}
	}

	/** Runs `work` every `ms` until the token is cancelled. */
	protected async every(ms: number, token: CancellationToken, work: () => void): Promise<void> {
		while (!token.isCancellationRequested) {
			await this.wait(ms, token);
			if (!token.isCancellationRequested) {
				work();
			}
		}
	}

	/**
	 * Runs one WebSocket until it closes. `silenceMs`: closed when nothing arrives for that long, for
	 * a connection that died without a word (a laptop that slept).
	 */
	protected runSocket(url: string, headers: Readonly<Record<string, string>> | undefined, token: CancellationToken, handler: ISocketHandler, silenceMs?: number): Promise<{ readonly code: number; readonly reason: string }> {
		const store = new DisposableStore();
		const live = new CancellationTokenSource(token);
		store.add(toDisposable(() => live.dispose(true)));
		return new Promise<{ code: number; reason: string }>((resolve, reject) => {
			const socket = this.io.socket(url, headers);
			let heard = this.io.now();
			const connection: ISocketConnection = {
				token: live.token,
				send: data => socket.send(typeof data === 'string' ? data : JSON.stringify(data)),
				end: (code = 4000) => {
					socket.close(code);
					resolve({ code, reason: '' });
				},
				fail: error => {
					socket.close(4000);
					reject(error);
				},
			};
			const guard = (work: () => void | Promise<void>) => {
				try {
					void Promise.resolve(work()).catch(error => connection.fail(error));
				} catch (error) {
					connection.fail(error);
				}
			};
			store.add(token.onCancellationRequested(() => connection.end(1000)));
			store.add(socket.onOpen(() => guard(() => handler.open?.(connection))));
			store.add(socket.onMessage(data => {
				heard = this.io.now();
				guard(() => handler.message(data, connection));
			}));
			store.add(socket.onClose(event => resolve(event)));
			if (silenceMs) {
				void this.every(silenceMs / 2, live.token, () => {
					if (this.io.now() - heard > silenceMs) {
						connection.end();
					}
				});
			}
		}).finally(() => store.dispose());
	}

	// #endregion
}

function placeKey(conversation: string, thread: string | undefined): string {
	return JSON.stringify([conversation, thread ?? '']);
}

const CHECK_EVERY_MS = 3_600_000;

/** An app that delivers to a public address. The channel checks each delivery itself, whoever passed it on. */
export abstract class WebhookChannelBase extends VoltChannelBase {
	/** Asks the app who this is, which also tests the token. */
	protected abstract check(token: CancellationToken): Promise<string>;
	/** Whether the app itself sent this. */
	protected abstract isAuthentic(request: IVoltChannelRequest): Promise<boolean>;
	protected abstract handle(body: Json): void | Promise<void>;
	/** The word Meta's apps repeat in a GET when the address is set up. */
	protected get verifyToken(): string | undefined {
		return undefined;
	}

	protected async run(token: CancellationToken): Promise<void> {
		while (!token.isCancellationRequested) {
			this.connected(await this.check(token));
			await this.wait(CHECK_EVERY_MS, token);
		}
	}

	async receive(request: IVoltChannelRequest): Promise<IVoltChannelResponse> {
		if (this.alive.isCancellationRequested) {
			return { status: 503 };
		}
		if (request.method === 'GET' && this.verifyToken) {
			const challenge = request.query['hub.challenge'] ?? '';
			return request.query['hub.mode'] === 'subscribe' && sameSecret(request.query['hub.verify_token'] ?? '', this.verifyToken) && /^[\w-]{1,200}$/.test(challenge)
				? { status: 200, body: challenge } : { status: 403 };
		}
		if (request.method !== 'POST') {
			return { status: 405 };
		}
		try {
			if (!await this.isAuthentic(request)) {
				this.io.log(`${this.label}: refused a delivery that was not signed by the app`);
				return { status: 401 };
			}
			const body = parseJson(request.rawBody ? new TextDecoder().decode(request.rawBody) : request.body);
			if (!body) {
				return { status: 400 };
			}
			await this.handle(body);
			return { status: 200, body: '{}' };
		} catch {
			// The app sends it again.
			return { status: 503 };
		}
	}
}

export class RateLimitError extends Error {
	constructor(message: string, readonly waitMs: number) {
		super(message);
	}
}

export interface ISocketConnection {
	/** Cancelled when this connection ends. */
	readonly token: CancellationToken;
	send(data: string | object): void;
	/** Closes it and lets the channel connect again. */
	end(code?: number): void;
	fail(error: unknown): void;
}

export interface ISocketHandler {
	open?(connection: ISocketConnection): void | Promise<void>;
	message(data: string, connection: ISocketConnection): void | Promise<void>;
}

export function newId(): string {
	return generateUuid();
}

// #endregion
