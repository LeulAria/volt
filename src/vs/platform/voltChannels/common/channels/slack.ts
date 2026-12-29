/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ChannelApiError, channelBackoff, clipText, IMarkdownDialect, parseJsonObject, renderMarkdown, splitMarkdown, VoltChannelBase, withRateLimit } from '../channelSupport.js';
import { IVoltChannelDescriptor, IVoltChannelIO, IVoltChannelOutgoing, IVoltChannelProvider, IVoltChannelSent, IVoltChannelSocket } from '../voltChannels.js';

/** Slack over Socket Mode (https://docs.slack.dev/apis/events-api/using-socket-mode): Slack talks through a WebSocket Volt opens. */

const API_BASE = 'https://slack.com/api';
const CALL_TIMEOUT_MS = 20_000;
/** Slack greets a new connection within moments; without it the socket is dead. */
const HELLO_TIMEOUT_MS = 20_000;
/** A section holds 3000 characters; escapes need some room. */
const SECTION_TEXT = 2_600;
const SECTION_MAX = 3_000;
/** A clock that jumped this far means the computer slept, and the socket with it. */
const SLEEP_CHECK_MS = 30_000;
const SLEEP_GAP_MS = 90_000;

/** Pasted at api.slack.com/apps > Create New App > From a manifest. No request URL: Socket Mode needs none. */
export const SLACK_MANIFEST = JSON.stringify({
	display_information: { name: 'Volt', description: 'Start and steer Volt chats from Slack.' },
	features: {
		app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
		bot_user: { display_name: 'Volt', always_online: false },
	},
	oauth_config: {
		scopes: {
			bot: ['app_mentions:read', 'channels:history', 'chat:write', 'groups:history', 'im:history', 'users:read'],
		},
	},
	settings: {
		event_subscriptions: { bot_events: ['app_mention', 'message.channels', 'message.groups', 'message.im'] },
		interactivity: { is_enabled: true },
		org_deploy_enabled: false,
		socket_mode_enabled: true,
		token_rotation_enabled: false,
	},
}, undefined, 2);

/**
 * Slack sends an event again unless it is acknowledged within three seconds, so Volt acknowledges it
 * before it records it. If Volt stops in that moment the message is gone: Slack does not send it again
 * and nobody runs it. The sender then sees no "started" reply, which is the sign to send it again.
 */
const descriptor: IVoltChannelDescriptor = {
	kind: 'slack',
	label: 'Slack',
	description: 'Mention @Volt in a channel or message it directly; each thread is one chat.',
	transport: 'outbound',
	fields: [
		{ id: 'appToken', label: 'App-level token', description: 'Basic Information > App-Level Tokens > Generate, with the scope connections:write.', placeholder: 'xapp-...', secret: true },
		{ id: 'botToken', label: 'Bot token', description: 'OAuth & Permissions > Bot User OAuth Token, after you installed the app to your workspace.', placeholder: 'xoxb-...', secret: true },
	],
	capabilities: { edit: true, buttons: true, threads: true, maxLength: 7500 },
	docs: 'https://getvolt.dev/docs/channels/slack',
	manifest: SLACK_MANIFEST,
};

/** Errors that stay until the user changes something in Slack. */
const FATAL: Readonly<Record<string, string>> = {
	invalid_auth: 'Slack does not accept this token. Copy both tokens again.',
	not_authed: 'Slack does not accept this token. Copy both tokens again.',
	account_inactive: 'The app was removed from the workspace. Install it again and copy the new bot token.',
	token_revoked: 'The token was revoked. Install the app again and copy the new token.',
	token_expired: 'The token expired. Turn token rotation off in the app, then install it again.',
	not_allowed_token_type: 'The tokens are swapped: the app-level token starts with xapp-, the bot token with xoxb-.',
	missing_scope: 'The app misses a permission. Paste the manifest again, reinstall the app, and give the app-level token connections:write.',
	socket_mode_disabled: 'Socket Mode is off for this app. Turn it on under Settings > Socket Mode.',
};

/** Reconnecting cannot help. */
class SlackFatalError extends Error { }

const MRKDWN: IMarkdownDialect = {
	escape: text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
	bold: text => `*${text}*`,
	italic: text => `_${text}_`,
	strike: text => `~${text}~`,
	code: text => `\`${text}\``,
	fence: text => `\`\`\`\n${text}\n\`\`\``,
	link: (text, url) => `<${url}|${text.replace(/\|/g, '/')}>`,
};

export function slackMrkdwn(markdown: string): string {
	return renderMarkdown(markdown, MRKDWN);
}

/** Slack's message text as people typed it, with the bot's own mention taken out. */
export function readSlackText(raw: string, botUserId: string): { readonly text: string; readonly mentioned: boolean } {
	let mentioned = false;
	const text = raw.replace(/<([^<>]+)>/g, (_whole, inner: string) => {
		const [target, label] = inner.split('|');
		if (target === `@${botUserId}`) {
			mentioned = true;
			return '';
		}
		if (target.startsWith('@')) {
			return `@${label ?? target.slice(1)}`;
		}
		if (target.startsWith('#')) {
			return `#${label || target.slice(1)}`;
		}
		if (target.startsWith('!')) {
			return label ?? `@${target.slice(1).split('^')[0]}`;
		}
		return label && label !== target && !target.endsWith(label) ? `${label} (${target})` : target.replace(/^mailto:/, '');
	}).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
	return { text: text.replace(/[ \t]{2,}/g, ' ').trim(), mentioned };
}

interface ISlackEvent {
	readonly type?: string;
	readonly subtype?: string;
	readonly channel?: string;
	readonly channel_type?: string;
	readonly user?: string;
	readonly bot_id?: string;
	readonly text?: string;
	readonly ts?: string;
	readonly thread_ts?: string;
}

interface ISlackInteraction {
	readonly type?: string;
	readonly user?: { readonly id?: string; readonly name?: string; readonly username?: string };
	readonly channel?: { readonly id?: string };
	readonly container?: { readonly message_ts?: string; readonly channel_id?: string; readonly thread_ts?: string };
	readonly message?: { readonly thread_ts?: string };
	readonly actions?: readonly { readonly action_id?: string; readonly value?: string; readonly action_ts?: string }[];
}

type SocketEnd = 'refresh' | 'closed';

class SlackChannel extends VoltChannelBase {

	readonly kind = 'slack';
	private readonly appToken: string;
	private readonly botToken: string;
	private readonly base: string;
	private botUserId = '';
	private readonly names = new Map<string, string>();
	/** Events are handed on in the order they came, though looking up a name takes a call. */
	private order: Promise<unknown> = Promise.resolve();
	/** Slack sends an event again when an acknowledgement got lost. */
	private readonly seen = new Set<string>();

	constructor(values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		const appToken = (values.appToken ?? '').trim();
		const botToken = (values.botToken ?? '').trim();
		super(io, [appToken, botToken]);
		this.appToken = appToken;
		this.botToken = botToken;
		this.base = (values.apiBase || API_BASE).replace(/\/+$/, '');
	}

	private async call(method: string, bearer: string, params: Readonly<Record<string, unknown>> = {}, token?: CancellationToken): Promise<Record<string, unknown>> {
		// Read methods take form fields only; the ones that write take JSON too.
		const json = method.startsWith('chat.');
		const response = await this.request(`${this.base}/${method}`, {
			method: 'POST',
			headers: { authorization: `Bearer ${bearer}`, 'content-type': json ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded' },
			body: json ? JSON.stringify(params) : new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString(),
		}, CALL_TIMEOUT_MS, token);
		const body = parseJsonObject(response.text);
		if (response.status === 429 || body?.error === 'ratelimited') {
			const seconds = Number(response.headers.get('retry-after'));
			throw new ChannelApiError('Slack asked to slow down', 429, 'ratelimited', Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined);
		}
		if (body?.ok === true) {
			return body;
		}
		const code = typeof body?.error === 'string' ? body.error : undefined;
		throw new ChannelApiError(code ? `Slack: ${this.redact(code)}` : `Slack answered ${response.status}`, response.status, code);
	}

	protected async run(token: CancellationToken): Promise<void> {
		if (!this.appToken.startsWith('xapp-') || !this.botToken.startsWith('xoxb-')) {
			throw new Error('Slack needs two tokens: the app-level token (xapp-) and the bot token (xoxb-).');
		}
		let attempt = 0;
		let account = '';
		while (!token.isCancellationRequested) {
			try {
				if (!this.botUserId) {
					const me = await this.call('auth.test', this.botToken);
					this.botUserId = String(me.user_id ?? '');
					account = `@${me.user ?? 'volt'}${me.team ? ` in ${me.team}` : ''}`;
				}
				const connected = () => {
					attempt = 0;
					this.setState({ kind: 'connected', account });
				};
				// A refresh opens the next connection before the old one is given up.
				let end: SocketEnd = 'refresh';
				while (end === 'refresh' && !token.isCancellationRequested) {
					end = await this.connection(connected, token);
				}
				if (token.isCancellationRequested) {
					return;
				}
				throw new ChannelApiError('The connection to Slack closed', 0);
			} catch (err) {
				if (token.isCancellationRequested) {
					return;
				}
				const fatal = err instanceof ChannelApiError && err.code ? FATAL[err.code] : undefined;
				if (fatal || err instanceof SlackFatalError) {
					throw new Error(fatal ?? this.describe(err));
				}
				const wait = err instanceof ChannelApiError && err.retryAfterMs !== undefined ? err.retryAfterMs : channelBackoff(attempt);
				attempt++;
				const message = this.describe(err);
				this.io.log(`retrying in ${Math.round(wait / 1000)} s: ${message}`);
				this.setState({ kind: 'retrying', message, at: this.io.now() + wait });
				await this.io.delay(wait, token);
			}
		}
	}

	private old: IVoltChannelSocket | undefined;

	/** One socket, from the ticket that opens it to its end. */
	private async connection(onHello: () => void, token: CancellationToken): Promise<SocketEnd> {
		const opened = await this.call('apps.connections.open', this.appToken, {}, token);
		if (typeof opened.url !== 'string') {
			throw new ChannelApiError('Slack gave no address to connect to', 0);
		}
		const socket = this.io.socket(opened.url);
		const store = new DisposableStore();
		let greeted = false;
		try {
			return await new Promise<SocketEnd>((resolve, reject) => {
				const hello = setTimeout(() => reject(new ChannelApiError('Slack did not answer on the new connection', 0)), HELLO_TIMEOUT_MS);
				let last = Date.now();
				const awake = setInterval(() => {
					const now = Date.now();
					if (now - last > SLEEP_GAP_MS) {
						resolve('refresh');
					}
					last = now;
				}, SLEEP_CHECK_MS);
				store.add({ dispose: () => { clearTimeout(hello); clearInterval(awake); } });
				store.add(token.onCancellationRequested(() => { store.dispose(); resolve('closed'); }));
				store.add(socket.onClose(() => resolve('closed')));
				store.add(socket.onMessage(data => {
					const frame = parseJsonObject(data);
					if (!frame) {
						return;
					}
					switch (frame.type) {
						case 'hello':
							clearTimeout(hello);
							greeted = true;
							this.old?.close(1000);
							this.old = undefined;
							onHello();
							break;
						case 'disconnect':
							if (frame.reason === 'link_disabled') {
								reject(new SlackFatalError(FATAL.socket_mode_disabled));
							} else {
								resolve('refresh');
							}
							break;
						default:
							this.envelope(socket, frame);
					}
				}));
			}).then(end => {
				// It still delivers until the next one is up: whatever comes is taken by both.
				if (end === 'refresh' && greeted) {
					this.old?.close(1000);
					this.old = socket;
					const late = socket.onMessage(data => {
						const frame = parseJsonObject(data);
						if (frame?.envelope_id) {
							this.envelope(socket, frame);
						}
					});
					const gone = socket.onClose(() => { late.dispose(); gone.dispose(); });
				} else {
					socket.close(1000);
				}
				return end;
			});
		} catch (err) {
			socket.close(1000);
			throw err;
		} finally {
			store.dispose();
		}
	}

	override dispose(): void {
		this.old?.close(1000);
		this.old = undefined;
		super.dispose();
	}

	private envelope(socket: IVoltChannelSocket, frame: Record<string, unknown>): void {
		if (typeof frame.envelope_id !== 'string') {
			return;
		}
		// First, before anything that takes time: Slack waits three seconds and then sends it again.
		// A stop between this and the host's record drops the message (see the descriptor).
		socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
		const payload = frame.payload as Record<string, unknown> | undefined;
		if (!payload) {
			return;
		}
		if (frame.type === 'events_api') {
			const id = typeof payload.event_id === 'string' ? payload.event_id : frame.envelope_id;
			if (this.repeated(id)) {
				return;
			}
			this.queue(() => this.handleEvent(payload.event as ISlackEvent | undefined));
		} else if (frame.type === 'interactive' && !this.repeated(frame.envelope_id)) {
			this.queue(() => this.act(payload as ISlackInteraction, frame.envelope_id as string));
		}
	}

	private repeated(id: string): boolean {
		if (this.seen.has(id)) {
			return true;
		}
		this.seen.add(id);
		if (this.seen.size > 500) {
			this.seen.delete(this.seen.values().next().value!);
		}
		return false;
	}

	private queue(run: () => Promise<void>): void {
		this.order = this.order.then(run).catch(err => this.io.log(`could not read an event: ${this.describe(err)}`));
	}

	private async nameOf(id: string): Promise<string> {
		const known = this.names.get(id);
		if (known) {
			return known;
		}
		try {
			const user = (await this.call('users.info', this.botToken, { user: id })).user as { name?: string; real_name?: string; profile?: { display_name?: string } } | undefined;
			const name = user?.profile?.display_name || user?.real_name || user?.name || id;
			this.names.set(id, name);
			return name;
		} catch {
			return id;
		}
	}

	private async handleEvent(event: ISlackEvent | undefined): Promise<void> {
		if (!event?.channel || !event.ts || !event.user || event.bot_id || event.user === this.botUserId || (event.type !== 'message' && event.type !== 'app_mention')) {
			return;
		}
		// Edits, joins and deletions are not something a person said to the bot.
		if (event.subtype && event.subtype !== 'file_share' && event.subtype !== 'thread_broadcast') {
			return;
		}
		const { text, mentioned } = readSlackText(event.text ?? '', this.botUserId);
		const direct = event.channel_type === 'im';
		if (!text && !mentioned) {
			return;
		}
		// A direct message is one conversation unless the person opened a thread in it.
		const thread = event.thread_ts ?? (direct ? undefined : event.ts);
		this._onDidReceive.fire({
			// A mention in a channel arrives as `app_mention` and as `message`: both carry the same time stamp.
			id: `${event.channel}:${event.ts}`,
			conversation: event.channel,
			...(thread ? { thread } : {}),
			from: { id: event.user, name: await this.nameOf(event.user) },
			text,
			direct,
			mentioned: mentioned || event.type === 'app_mention',
			at: Math.round(Number(event.ts) * 1000) || this.io.now(),
		});
	}

	private async act(payload: ISlackInteraction, envelope: string): Promise<void> {
		const action = payload.actions?.[0];
		const conversation = payload.container?.channel_id ?? payload.channel?.id;
		const messageId = payload.container?.message_ts;
		// A link button also reports its click, without a value.
		if (payload.type !== 'block_actions' || !action?.value || !conversation || !messageId || !payload.user?.id) {
			return;
		}
		const thread = payload.container?.thread_ts ?? payload.message?.thread_ts;
		this._onDidAct.fire({
			id: `act:${envelope}`,
			conversation,
			...(thread ? { thread } : {}),
			messageId,
			from: { id: payload.user.id, name: await this.nameOf(payload.user.id) },
			action: action.value,
		});
	}

	private body(message: IVoltChannelOutgoing): Record<string, unknown> {
		const blocks: object[] = splitMarkdown(message.markdown, SECTION_TEXT).map(part => ({ type: 'section', text: { type: 'mrkdwn', text: clipText(slackMrkdwn(part), SECTION_MAX) } }));
		const elements = (message.buttons ?? []).filter(button => button.url || button.action).slice(0, 25).map((button, index) => ({
			type: 'button',
			action_id: `volt_${index}`,
			text: { type: 'plain_text', text: clipText(button.label, 75) },
			...(button.url ? { url: button.url } : { value: button.action }),
			...(button.tone ? { style: button.tone } : {}),
		}));
		if (elements.length) {
			blocks.push({ type: 'actions', elements });
		}
		// `text` is what notifications show; blocks are sent every time so an edit also takes old buttons away.
		return { channel: message.conversation, text: clipText(slackMrkdwn(message.markdown), SECTION_MAX), blocks, unfurl_links: false, unfurl_media: false };
	}

	async send(message: IVoltChannelOutgoing, token?: CancellationToken): Promise<IVoltChannelSent> {
		const sent = await withRateLimit(this.io, this.alive, () => this.call('chat.postMessage', this.botToken, { ...this.body(message), ...(message.thread ? { thread_ts: message.thread } : {}) }, token));
		return { messageId: String(sent.ts), ...(message.thread ? { thread: message.thread } : {}) };
	}

	async edit(messageId: string, message: IVoltChannelOutgoing, token?: CancellationToken): Promise<void> {
		await withRateLimit(this.io, this.alive, () => this.call('chat.update', this.botToken, { ...this.body(message), ts: messageId }, token));
	}
}

export const slackChannel: IVoltChannelProvider = {
	descriptor,
	create: (values, io) => new SlackChannel(values, io),
};
