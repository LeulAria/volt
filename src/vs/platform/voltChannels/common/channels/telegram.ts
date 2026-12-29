/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ChannelApiError, channelBackoff, clipText, IMarkdownDialect, parseJsonObject, renderMarkdown, VoltChannelBase, withRateLimit } from '../channelSupport.js';
import { IVoltChannelButton, IVoltChannelDescriptor, IVoltChannelIO, IVoltChannelOutgoing, IVoltChannelPerson, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** Telegram over long polling (https://core.telegram.org/bots/api#getupdates): works behind any router. */

const API_BASE = 'https://api.telegram.org';
/** How long Telegram holds a poll open when nothing arrives. */
const POLL_SECONDS = 50;
const CALL_TIMEOUT_MS = 20_000;
/** A message holds 4096 characters after its markup is read; some room is left for escapes. */
const MAX_TEXT = 4096;
const OFFSET_KEY = 'offset';

const descriptor: IVoltChannelDescriptor = {
	kind: 'telegram',
	label: 'Telegram',
	description: 'Message your own bot to start chats, ask what is working and approve steps from your phone.',
	transport: 'outbound',
	fields: [
		{ id: 'token', label: 'Bot token', description: 'Open @BotFather in Telegram, send /newbot, and copy the token it answers with.', placeholder: '123456789:AA...', secret: true },
	],
	capabilities: { edit: true, buttons: true, threads: true, maxLength: 3900 },
	docs: 'https://getvolt.dev/docs/channels/telegram',
};

interface ITelegramUser {
	readonly id: number;
	readonly is_bot?: boolean;
	readonly first_name?: string;
	readonly last_name?: string;
	readonly username?: string;
}

interface ITelegramEntity {
	readonly type: string;
	readonly offset: number;
	readonly length: number;
	readonly user?: ITelegramUser;
}

interface ITelegramMessage {
	readonly message_id: number;
	readonly message_thread_id?: number;
	readonly is_topic_message?: boolean;
	readonly from?: ITelegramUser;
	readonly chat: { readonly id: number; readonly type: string };
	readonly date?: number;
	readonly text?: string;
	readonly caption?: string;
	readonly entities?: readonly ITelegramEntity[];
	readonly caption_entities?: readonly ITelegramEntity[];
	readonly reply_to_message?: ITelegramMessage;
}

interface ITelegramUpdate {
	readonly update_id: number;
	readonly message?: ITelegramMessage;
	readonly callback_query?: { readonly id: string; readonly from: ITelegramUser; readonly message?: ITelegramMessage; readonly data?: string };
}

const HTML: IMarkdownDialect = {
	escape: text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
	bold: text => `<b>${text}</b>`,
	italic: text => `<i>${text}</i>`,
	strike: text => `<s>${text}</s>`,
	code: text => `<code>${text}</code>`,
	fence: (text, language) => language ? `<pre><code class="language-${language.replace(/[^\w+#.-]/g, '')}">${text}</code></pre>` : `<pre>${text}</pre>`,
	link: (text, url) => `<a href="${url}">${text}</a>`,
};

export function telegramHtml(markdown: string): string {
	return renderMarkdown(markdown, HTML);
}

/** What a message says to the bot: its text without the bot's name, and whether it named the bot. Offsets are UTF-16 units, as in JavaScript. */
export function readTelegramText(message: Pick<ITelegramMessage, 'text' | 'caption' | 'entities' | 'caption_entities'>, bot: { readonly id: number; readonly username?: string }): { readonly text: string; readonly mentioned: boolean; readonly forOtherBot: boolean } {
	let text = message.text ?? message.caption ?? '';
	const entities = (message.text !== undefined ? message.entities : message.caption_entities) ?? [];
	const name = bot.username?.toLowerCase();
	let mentioned = false;
	let forOtherBot = false;
	for (const entity of [...entities].sort((a, b) => b.offset - a.offset)) {
		const part = text.slice(entity.offset, entity.offset + entity.length);
		const cut = (keep: string) => text = text.slice(0, entity.offset) + keep + text.slice(entity.offset + entity.length);
		if (entity.type === 'mention' && name && part.toLowerCase() === `@${name}` || entity.type === 'text_mention' && entity.user?.id === bot.id) {
			mentioned = true;
			cut('');
		} else if (entity.type === 'bot_command' && part.includes('@')) {
			const [command, target] = part.split('@');
			if (target.toLowerCase() === name) {
				mentioned = true;
				cut(command);
			} else if (entity.offset === 0) {
				forOtherBot = true;
			}
		}
	}
	return { text: text.replace(/[ \t]{2,}/g, ' ').trim(), mentioned, forOtherBot };
}

function person(user: ITelegramUser): IVoltChannelPerson {
	const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);
	return { id: String(user.id), name: user.username ? `${name} (@${user.username})` : name, ...(user.is_bot ? { isBot: true } : {}) };
}

class TelegramChannel extends VoltChannelBase {

	readonly kind = 'telegram';
	private readonly token: string;
	private readonly base: string;
	private me: ITelegramUser | undefined;

	constructor(values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		const token = (values.token ?? '').trim();
		super(io, [token]);
		this.token = token;
		// Only the host sets it, and only in a development build (a fake server in tests).
		this.base = (values.apiBase || API_BASE).replace(/\/+$/, '');
	}

	private async call<T>(method: string, params: object, token?: CancellationToken, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
		const response = await this.request(`${this.base}/bot${this.token}/${method}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(params),
		}, timeoutMs, token);
		const body = parseJsonObject(response.text);
		if (body?.ok === true) {
			return body.result as T;
		}
		const retryAfter = (body?.parameters as { retry_after?: number } | undefined)?.retry_after;
		const status = typeof body?.error_code === 'number' ? body.error_code : response.status;
		throw new ChannelApiError(this.redact(typeof body?.description === 'string' ? body.description : `Telegram answered ${response.status}`), status, undefined, typeof retryAfter === 'number' ? retryAfter * 1000 : undefined);
	}

	protected async run(token: CancellationToken): Promise<void> {
		if (!/^\d+:[\w-]+$/.test(this.token)) {
			throw new Error('That is not a bot token. Copy the whole line @BotFather sent, such as 123456789:AA...');
		}
		let attempt = 0;
		while (!token.isCancellationRequested) {
			try {
				this.me ??= await this.call<ITelegramUser>('getMe', {});
				await this.poll(token, () => attempt = 0);
			} catch (err) {
				if (token.isCancellationRequested) {
					return;
				}
				attempt = await this.recover(err, attempt, token);
			}
		}
	}

	/** Waits (or fixes the cause) and returns the next attempt number; throws when only the user can fix it. */
	private async recover(err: unknown, attempt: number, token: CancellationToken): Promise<number> {
		const status = err instanceof ChannelApiError ? err.status : -1;
		if (status === 401 || status === 404) {
			throw new Error('Telegram does not accept this token. Get a new one from @BotFather and connect again.');
		}
		if (status === 403) {
			throw new Error(this.describe(err));
		}
		let message = this.describe(err);
		if (status === 409) {
			// A bot is read by one program at a time, and not at all while a webhook is set.
			if (/webhook/i.test(message)) {
				try {
					await this.call('deleteWebhook', { drop_pending_updates: false });
					this.io.log('removed the webhook that kept the bot from being read');
					return attempt;
				} catch (inner) {
					message = this.describe(inner);
				}
			} else {
				message = 'Another program is reading this bot. Stop it, or make a new bot for Volt.';
			}
		}
		const wait = err instanceof ChannelApiError && err.retryAfterMs !== undefined ? err.retryAfterMs : channelBackoff(attempt);
		this.io.log(`retrying in ${Math.round(wait / 1000)} s: ${message}`);
		this.setState({ kind: 'retrying', message, at: this.io.now() + wait });
		await this.io.delay(wait, token);
		return attempt + 1;
	}

	private async poll(token: CancellationToken, onSuccess: () => void): Promise<void> {
		const account = this.me?.username ? `@${this.me.username}` : this.me?.first_name ?? 'bot';
		// The first poll answers at once, so "connected" means Telegram really lets Volt read.
		let wait = 0;
		while (!token.isCancellationRequested) {
			const offset = Number(this.io.memory.get(OFFSET_KEY)) || undefined;
			const updates = await this.call<readonly ITelegramUpdate[]>('getUpdates', {
				...(offset ? { offset } : {}),
				timeout: wait,
				allowed_updates: ['message', 'callback_query'],
			}, token, (wait + 15) * 1000);
			if (token.isCancellationRequested) {
				return;
			}
			onSuccess();
			wait = POLL_SECONDS;
			if (this.state.kind !== 'connected') {
				this.setState({ kind: 'connected', account });
			}
			for (const update of updates) {
				try {
					this.handleUpdate(update);
				} catch (err) {
					this.io.log(`could not read an update: ${this.describe(err)}`);
				}
				// Saved after it was handed on: a crash in between delivers it again, and the host drops repeats.
				this.io.memory.set(OFFSET_KEY, String(update.update_id + 1));
			}
		}
	}

	private threadOf(message: ITelegramMessage): string | undefined {
		return message.is_topic_message && message.message_thread_id ? String(message.message_thread_id) : undefined;
	}

	private handleUpdate(update: ITelegramUpdate): void {
		const press = update.callback_query;
		if (press) {
			// Without an answer the button keeps spinning.
			this.call('answerCallbackQuery', { callback_query_id: press.id }).catch(err => this.io.log(`could not answer a button: ${this.describe(err)}`));
			if (press.message && press.data) {
				const thread = this.threadOf(press.message);
				this._onDidAct.fire({ id: `cb${press.id}`, conversation: String(press.message.chat.id), ...(thread ? { thread } : {}), messageId: String(press.message.message_id), from: person(press.from), action: press.data });
			}
			return;
		}
		const message = update.message;
		if (!message?.from || !this.me) {
			return;
		}
		const { text, mentioned, forOtherBot } = readTelegramText(message, this.me);
		if (!text || forOtherBot) {
			return;
		}
		const thread = this.threadOf(message);
		this._onDidReceive.fire({
			id: `${message.chat.id}:${message.message_id}`,
			conversation: String(message.chat.id),
			...(thread ? { thread } : {}),
			from: person(message.from),
			text,
			direct: message.chat.type === 'private',
			// In a topic every message "replies" to the one that opened it, so only a real reply to the bot counts.
			mentioned: mentioned || message.reply_to_message?.from?.id === this.me.id,
			at: (message.date ?? 0) * 1000 || this.io.now(),
		});
	}

	private body(message: IVoltChannelOutgoing, plain: boolean): object {
		const button = (value: IVoltChannelButton) => ({ text: clipText(value.label, 60), ...(value.url ? { url: value.url } : { callback_data: value.action ?? '' }) });
		const buttons = (message.buttons ?? []).filter(value => value.url || value.action);
		const rows: object[][] = [];
		for (const value of buttons) {
			// Two short buttons share a row; a long answer gets its own.
			const last = rows[rows.length - 1];
			if (last?.length === 1 && value.label.length <= 18 && (last[0] as { text: string }).text.length <= 18) {
				last.push(button(value));
			} else {
				rows.push([button(value)]);
			}
		}
		return {
			chat_id: /^-?\d+$/.test(message.conversation) ? Number(message.conversation) : message.conversation,
			...(plain ? { text: clipText(message.markdown, MAX_TEXT) } : { text: telegramHtml(message.markdown), parse_mode: 'HTML' }),
			link_preview_options: { is_disabled: true },
			reply_markup: { inline_keyboard: rows },
		};
	}

	/** Sends with markup, and as plain text when Telegram cannot read the markup. */
	private async write<T>(method: string, extra: object, message: IVoltChannelOutgoing, token: CancellationToken): Promise<T> {
		const run = (plain: boolean) => withRateLimit(this.io, this.alive, () => this.call<T>(method, { ...this.body(message, plain), ...extra }, token));
		try {
			return await run(false);
		} catch (err) {
			if (err instanceof ChannelApiError && err.status === 400 && /parse entities|too long/i.test(err.message)) {
				return run(true);
			}
			throw err;
		}
	}

	async send(message: IVoltChannelOutgoing, token = CancellationToken.None): Promise<IVoltChannelSent> {
		const sent = await this.write<ITelegramMessage>('sendMessage', message.thread ? { message_thread_id: Number(message.thread) } : {}, message, token);
		return { messageId: String(sent.message_id), ...(message.thread ? { thread: message.thread } : {}) };
	}

	async edit(messageId: string, message: IVoltChannelOutgoing, token = CancellationToken.None): Promise<void> {
		try {
			await this.write('editMessageText', { message_id: Number(messageId) }, message, token);
		} catch (err) {
			if (!(err instanceof ChannelApiError && /message is not modified/i.test(err.message))) {
				throw err;
			}
		}
	}
}

export const telegramChannel: IVoltChannelProvider = {
	descriptor,
	create: (values, io) => new TelegramChannel(values, io),
};
