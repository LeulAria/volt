/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, htmlToText, IChannelPart, IChannelRequest, IChannelResponse, Json, list, muteMentions, newId, parseJson, PLAIN, required, serverUrl, socketUrl, StoredMap, str, VoltChannelBase, writeMarkdown } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://docs.joinmastodon.org/methods/streaming/ and /methods/statuses/ */

/** Every server counts a link as this long. */
const LINK_LENGTH = 23;

class MastodonChannel extends VoltChannelBase {
	private me = { id: '', name: '' };
	private maxLength = 500;
	/** A post to the first post of its conversation. */
	private readonly roots: StoredMap<string>;
	/** The first post to the newest one, which an answer replies to. */
	private readonly newest: StoredMap<string>;

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('mastodon', 'Mastodon', io, { maxLength: 500, maxParts: 6, gapMs: 1000, editGapMs: 5000 });
		this.roots = new StoredMap(io, 'roots', 500);
		this.newest = new StoredMap(io, 'newest');
	}

	private get server(): string {
		return serverUrl(this.values['server'], 'Mastodon server');
	}

	private get headers(): Record<string, string> {
		return { Authorization: `Bearer ${required(this.values, 'token', 'The access token')}` };
	}

	private api(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${this.server}${path}`, { ...init, method, headers: { ...this.headers, ...init?.headers } }, token);
	}

	private write(markdown: string): string {
		// Naming someone else would show them the private post.
		return muteMentions(writeMarkdown(markdown, PLAIN));
	}

	protected override measure(markdown: string): number {
		// Room for "@name@server " in front. A server may allow less than usual, or more.
		const length = Array.from(this.write(markdown).replace(/https?:\/\/\S+/g, 'x'.repeat(LINK_LENGTH))).length + 60;
		return Math.ceil(length * 500 / this.maxLength);
	}

	protected async run(token: CancellationToken): Promise<void> {
		let streaming: string;
		try {
			const me = (await this.api('GET', '/api/v1/accounts/verify_credentials', undefined, token)).body;
			this.me = { id: str(me?.id), name: str(me?.username) };
			if (!this.me.id) {
				throw new ChannelFatalError('This address does not answer like a Mastodon server.');
			}
			const configuration = await this.api('GET', '/api/v2/instance', undefined, token).then(response => response.body?.configuration, () => undefined);
			this.maxLength = Math.max(200, Number(configuration?.statuses?.max_characters) || 500);
			streaming = str(configuration?.urls?.streaming);
			await this.catchUp(token);
		} catch (error) {
			if (error instanceof ChannelHttpError && error.status === 401) {
				throw new ChannelFatalError('Mastodon refused the access token. Copy it again from Preferences > Development > your application.');
			}
			if (error instanceof ChannelHttpError && error.status === 403) {
				throw new ChannelFatalError('The access token lacks a permission. The application needs read:accounts, read:statuses, read:notifications and write:statuses.');
			}
			throw error;
		}
		// The token goes to the server's own streaming host only.
		const base = /^wss:\/\/[\w.-]+(:\d+)?\/?$/.test(streaming) ? streaming.replace(/\/$/, '') : socketUrl(this.server);
		await this.runSocket(`${base}/api/v1/streaming?stream=user:notification`, this.headers, token, {
			open: async () => {
				this.connected(this.me.name);
				// What came between the first look and now.
				await this.catchUp(token);
			},
			message: data => {
				const frame = parseJson(data);
				if (frame?.event === 'notification') {
					this.onNotification(parseJson(str(frame.payload)));
				}
			},
		}, 120_000);
	}

	private async catchUp(token: CancellationToken): Promise<void> {
		const since = this.io.memory.get('since');
		const { body } = await this.api('GET', `/api/v1/notifications?types[]=mention&limit=${since ? 40 : 1}${since ? `&since_id=${encodeURIComponent(since)}` : ''}`, undefined, token);
		const found = list(body);
		if (!since) {
			// The first time, what was written before Volt came is not for it.
			this.io.memory.set('since', str(found[0]?.id) || '0');
			return;
		}
		found.reverse().forEach(notification => this.onNotification(notification));
	}

	private onNotification(notification: Json | undefined): void {
		const status = notification?.status;
		if (notification?.type !== 'mention' || !status || !str(status.id)) {
			return;
		}
		this.io.memory.set('since', str(notification.id));
		const from = status.account;
		if (!from || str(from.id) === this.me.id || this.roots.get(str(status.id))) {
			return;
		}
		const root = this.roots.get(str(status.in_reply_to_id)) ?? str(status.id);
		this.roots.set(str(status.id), root);
		this.newest.set(root, str(status.id));
		const text = htmlToText(str(status.content));
		this.deliver({
			id: str(status.id),
			conversation: str(from.acct),
			thread: root,
			from: { id: str(from.id), name: str(from.display_name) || str(from.acct), isBot: String(from.bot) === 'true' },
			text: text.replace(new RegExp(`(^|\\s)@${escapeRegExp(this.me.name)}(@[\\w.-]+)?(?![\\w])`, 'gi'), '$1'),
			direct: status.visibility === 'direct',
			mentioned: true,
			at: Date.parse(str(status.created_at)) || this.io.now(),
		});
	}

	private body(part: IChannelPart): string {
		if (!/^[\w.-]+(@[\w.:-]+)?$/.test(part.conversation)) {
			throw new Error('This is not a Mastodon account.');
		}
		return `@${part.conversation} ${this.write(part.markdown)}`;
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const reply = part.thread && (this.newest.get(part.thread) ?? part.thread);
		const sent = await this.api('POST', '/api/v1/statuses', {
			// Always private, also when the question was public.
			json: { status: this.body(part), visibility: 'direct', ...(reply ? { in_reply_to_id: reply } : {}) },
			headers: { 'Idempotency-Key': newId() }, safe: true,
		}, token);
		const messageId = str(sent.body?.id);
		const thread = part.thread ?? messageId;
		this.roots.set(messageId, thread);
		this.newest.set(thread, messageId);
		return { messageId, thread };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		await this.api('PUT', `/api/v1/statuses/${encodeURIComponent(messageId)}`, { json: { status: this.body(part) }, safe: true }, token);
	}
}

export const mastodonChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'mastodon',
		label: 'Mastodon',
		description: localize('voltChannels.mastodon.description', "Mention a bot account in a private post. Volt always answers privately, to you alone."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.mastodon.server', "Server address"), description: localize('voltChannels.mastodon.server.where', "The server the bot account is on."), placeholder: 'https://mastodon.social' },
			{ id: 'token', label: localize('voltChannels.mastodon.token', "Access token"), description: localize('voltChannels.mastodon.token.where', "Signed in as the bot: Preferences > Development > New application, then open the application."), secret: true },
		],
		capabilities: { edit: true, buttons: false, threads: true, maxLength: 500 },
		docs: '/docs/tools/chat-apps/mastodon',
		preview: true,
	},
	create: (values, io) => new MastodonChannel(values, io),
};
