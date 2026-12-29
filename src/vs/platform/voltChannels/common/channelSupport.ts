/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { IVoltChannel, IVoltChannelAction, IVoltChannelIO, IVoltChannelMessage, IVoltChannelOutgoing, IVoltChannelSent, VoltChannelKind, VoltChannelState } from './voltChannels.js';

/** What most channels share: hiding tokens, backoff, splitting long text and writing Markdown in an app's dialect. */

const TOKEN_SHAPES = /\bbot\d{5,}:[\w-]{10,}|\b\d{6,}:[\w-]{20,}|\bx(?:ox[a-z]|app)-[\w-]{6,}/g;

/** Text that is safe to show or log: the given secrets, and anything shaped like a bot token, taken out. */
export function redactSecrets(text: string, secrets: Iterable<string> = []): string {
	let result = text;
	for (const secret of secrets) {
		if (secret.length >= 6) {
			result = result.split(secret).join('[hidden]').split(encodeURIComponent(secret)).join('[hidden]');
		}
	}
	return result.replace(TOKEN_SHAPES, '[hidden]');
}

/** 1 s, 2 s, 4 s ... up to a minute. */
export function channelBackoff(attempt: number): number {
	return Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6));
}

/** A failed call to the app's API. */
export class ChannelApiError extends Error {
	constructor(
		message: string,
		/** HTTP status, or 0 when nothing answered. */
		readonly status: number,
		/** The app's own error name. */
		readonly code?: string,
		readonly retryAfterMs?: number,
	) {
		super(message);
	}
}

/** Runs a call again when the app asks to slow down (429), as long as it asks for. */
export async function withRateLimit<T>(io: IVoltChannelIO, token: CancellationToken, run: () => Promise<T>, tries = 3): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await run();
		} catch (err) {
			if (!(err instanceof ChannelApiError) || err.status !== 429 || attempt >= tries - 1 || token.isCancellationRequested) {
				throw err;
			}
			await io.delay(err.retryAfterMs ?? channelBackoff(attempt), token);
		}
	}
}

/** The plumbing of a channel: events, state, and a token that ends with it. */
export abstract class VoltChannelBase extends Disposable implements IVoltChannel {

	abstract readonly kind: VoltChannelKind;

	private readonly _onDidChangeState = this._register(new Emitter<VoltChannelState>());
	readonly onDidChangeState = this._onDidChangeState.event;
	protected readonly _onDidReceive = this._register(new Emitter<IVoltChannelMessage>());
	readonly onDidReceive = this._onDidReceive.event;
	protected readonly _onDidAct = this._register(new Emitter<IVoltChannelAction>());
	readonly onDidAct = this._onDidAct.event;

	private _state: VoltChannelState = { kind: 'off' };
	private started = false;
	private readonly lifetime = new CancellationTokenSource();

	constructor(protected readonly io: IVoltChannelIO, private readonly secrets: readonly string[]) {
		super();
		this._register(toDisposable(() => this.lifetime.dispose(true)));
	}

	get state(): VoltChannelState {
		return this._state;
	}

	/** Cancelled when the channel is disposed. */
	protected get alive(): CancellationToken {
		return this.lifetime.token;
	}

	protected setState(state: VoltChannelState): void {
		if (!this.alive.isCancellationRequested) {
			this._state = state;
			this._onDidChangeState.fire(state);
		}
	}

	protected redact(text: string): string {
		return redactSecrets(text, this.secrets);
	}

	protected describe(err: unknown): string {
		return this.redact(err instanceof Error ? err.message : String(err)).slice(0, 300);
	}

	start(): void {
		if (this.started || this.alive.isCancellationRequested) {
			return;
		}
		this.started = true;
		this.setState({ kind: 'connecting' });
		this.run(this.alive).catch(err => this.setState({ kind: 'error', message: this.describe(err) }));
	}

	/** Connects and stays connected until the token ends. Throwing means the user has to act. */
	protected abstract run(token: CancellationToken): Promise<void>;
	abstract send(message: IVoltChannelOutgoing, token?: CancellationToken): Promise<IVoltChannelSent>;
	abstract edit(messageId: string, message: IVoltChannelOutgoing, token?: CancellationToken): Promise<void>;

	/** One HTTP call with a time limit, ended with the channel. Network failures become {@link ChannelApiError} with status 0. */
	protected async request(url: string, init: { readonly method?: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string }, timeoutMs: number, token: CancellationToken = CancellationToken.None): Promise<{ readonly status: number; readonly headers: { get(name: string): string | null }; readonly text: string }> {
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), timeoutMs);
		const listeners = new DisposableStore();
		for (const ends of [this.alive, token]) {
			listeners.add(ends.onCancellationRequested(() => {
				listeners.dispose();
				abort.abort();
			}));
		}
		try {
			const response = await this.io.fetch(url, { ...init, signal: abort.signal });
			return { status: response.status, headers: response.headers, text: await response.text() };
		} catch (err) {
			throw new ChannelApiError(abort.signal.aborted ? 'No answer in time' : this.describe(err), 0);
		} finally {
			clearTimeout(timer);
			listeners.dispose();
		}
	}
}

/** JSON as an object, or undefined for anything else (a proxy's HTML page). */
export function parseJsonObject(text: string): Record<string, unknown> | undefined {
	try {
		const value = JSON.parse(text);
		return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

//#region Text

/** Cuts text to `max` characters, never inside a surrogate pair. */
export function clipText(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	let end = Math.max(0, max - 1);
	const code = text.charCodeAt(end - 1);
	if (code >= 0xD800 && code <= 0xDBFF) {
		end--;
	}
	return `${text.slice(0, end)}…`;
}

/** Splits Markdown into parts of at most `max` characters, at paragraphs or lines where it can, with code fences closed and opened again. */
export function splitMarkdown(markdown: string, max: number): string[] {
	const parts: string[] = [];
	let rest = markdown.trim();
	let fence = '';
	while (rest) {
		const prefix = fence ? `${fence}\n` : '';
		if (prefix.length + rest.length <= max) {
			parts.push(prefix + rest);
			break;
		}
		// Room for the fence that may have to be closed.
		const room = Math.max(1, max - prefix.length - 4);
		const window = rest.slice(0, room);
		const paragraph = window.lastIndexOf('\n\n');
		const line = window.lastIndexOf('\n');
		const space = window.lastIndexOf(' ');
		let at = [paragraph, line, space].find(index => index > room / 2) ?? room;
		const code = rest.charCodeAt(at - 1);
		if (at > 1 && code >= 0xD800 && code <= 0xDBFF) {
			at--;
		}
		const piece = rest.slice(0, at);
		for (const match of piece.matchAll(/^```([^\n`]{0,20})[^\n]*$/gm)) {
			fence = fence ? '' : `\`\`\`${match[1].trim()}`;
		}
		parts.push(`${prefix}${piece.trimEnd()}${fence ? '\n```' : ''}`);
		rest = fence ? rest.slice(at).replace(/^\n/, '') : rest.slice(at).trimStart();
	}
	return parts;
}

/** How an app writes the few things Markdown marks. Every function gets text that is already escaped. */
export interface IMarkdownDialect {
	escape(text: string): string;
	bold(text: string): string;
	italic(text: string): string;
	strike(text: string): string;
	code(text: string): string;
	fence(text: string, language: string): string;
	link(text: string, url: string): string;
}

const INLINE = /\\([\\`*_~[\]<])|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^\n]+?)\*\*|~~([^\n]+?)~~|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(?<!\w)_([^_\s][^_\n]*?)_(?!\w)/g;

function renderInline(text: string, dialect: IMarkdownDialect): string {
	let result = '';
	let last = 0;
	for (const match of text.matchAll(INLINE)) {
		const [whole, literal, code, label, url, bold, strike, star, underscore] = match;
		result += dialect.escape(text.slice(last, match.index));
		last = match.index + whole.length;
		if (literal !== undefined) {
			result += dialect.escape(literal);
		} else if (code !== undefined) {
			result += dialect.code(dialect.escape(code));
		} else if (label !== undefined) {
			result += dialect.link(dialect.escape(label), dialect.escape(url));
		} else if (bold !== undefined) {
			result += dialect.bold(renderInline(bold, dialect));
		} else if (strike !== undefined) {
			result += dialect.strike(renderInline(strike, dialect));
		} else {
			result += dialect.italic(renderInline(star ?? underscore, dialect));
		}
	}
	return result + dialect.escape(text.slice(last));
}

/** Markdown (bold, italic, code, fences, links, lists, headings) in an app's dialect, with everything else escaped. */
export function renderMarkdown(markdown: string, dialect: IMarkdownDialect): string {
	const out: string[] = [];
	let fence: { readonly language: string; readonly lines: string[] } | undefined;
	const close = () => {
		if (fence) {
			out.push(dialect.fence(dialect.escape(fence.lines.join('\n')), fence.language));
			fence = undefined;
		}
	};
	for (const line of markdown.split(/\r?\n/)) {
		const mark = /^\s*```\s*([\w+#.-]*)/.exec(line);
		if (mark) {
			if (fence) {
				close();
			} else {
				fence = { language: mark[1], lines: [] };
			}
			continue;
		}
		if (fence) {
			fence.lines.push(line);
			continue;
		}
		const heading = /^#{1,6}\s+(.*)$/.exec(line);
		const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
		out.push(heading ? dialect.bold(renderInline(heading[1].replace(/\*\*/g, ''), dialect))
			: bullet ? `${bullet[1]}• ${renderInline(bullet[2], dialect)}`
				: renderInline(line, dialect));
	}
	close();
	return out.join('\n');
}

//#endregion
