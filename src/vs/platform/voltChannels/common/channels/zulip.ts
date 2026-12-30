/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, IChannelPart, IChannelRequest, IChannelResponse, Json, list, muteMentions, RecentMap, required, serverUrl, str, strings, toBase64, VoltChannelBase } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://zulip.com/api/register-queue, /get-events, /send-message */

const DIRECT = 'dm:';

class ZulipChannel extends VoltChannelBase {
	private me: { readonly id: number; readonly name: string } | undefined;
	private readonly bots = new RecentMap<boolean>(500);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('zulip', 'Zulip', io, { maxLength: 9000, gapMs: 200, editGapMs: 1000 });
	}

	private api(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		const user = `${required(this.values, 'email', 'The bot email')}:${required(this.values, 'key', 'The API key')}`;
		return this.request(`${serverUrl(this.values['server'], 'Zulip organization')}/api/v1${path}`, { ...init, method, headers: { Authorization: `Basic ${toBase64(user)}` } }, token);
	}

	protected override measure(markdown: string): number {
		return muteMentions(markdown).length;
	}

	protected async run(token: CancellationToken): Promise<void> {
		let queue: Json | undefined;
		try {
			const me = (await this.api('GET', '/users/me', undefined, token)).body;
			if (typeof me?.user_id !== 'number') {
				throw new ChannelFatalError('This address does not answer like a Zulip organization.');
			}
			this.me = { id: me.user_id, name: str(me.full_name) };
			queue = (await this.api('POST', '/register', { form: { event_types: '["message"]', apply_markdown: 'false' } }, token)).body;
		} catch (error) {
			throw error instanceof ChannelHttpError && error.status === 401 ? new ChannelFatalError('Zulip refused the bot email and API key. Copy both again from Personal settings > Bots.') : error;
		}
		this.connected(this.me.name);
		let last = Number(queue?.last_event_id);
		while (!token.isCancellationRequested) {
			let events: Json[];
			try {
				events = list((await this.api('GET', `/events?queue_id=${encodeURIComponent(str(queue?.queue_id))}&last_event_id=${last}`, { timeoutMs: 120_000 }, token)).body?.events);
			} catch (error) {
				if (error instanceof ChannelHttpError && error.code === 'BAD_EVENT_QUEUE_ID') {
					// It expired while the computer slept: a new one is registered.
					return;
				}
				throw error;
			}
			for (const event of events) {
				last = Math.max(last, Number(event.id));
				if (event.type === 'message') {
					await this.onMessage(event.message, strings(event.flags));
				}
			}
		}
	}

	private async isBot(id: number): Promise<boolean> {
		let bot = this.bots.get(String(id));
		if (bot === undefined) {
			bot = await this.api('GET', `/users/${id}`).then(response => !!response.body?.user?.is_bot, () => false);
			this.bots.set(String(id), bot);
		}
		return bot;
	}

	private async onMessage(message: Json, flags: readonly string[]): Promise<void> {
		if (!this.me || !message || message.sender_id === this.me.id || await this.isBot(Number(message.sender_id))) {
			return;
		}
		const privately = message.type === 'private' || message.type === 'direct';
		const others = privately ? list(message.display_recipient).map(user => Number(user.id)).filter(id => id !== this.me!.id).sort((a, b) => a - b) : [];
		const mention = new RegExp(`@\\*\\*${escapeRegExp(this.me.name)}(\\|\\d+)?\\*\\*`, 'g');
		this.deliver({
			id: str(message.id),
			conversation: privately ? `${DIRECT}${others.join(',')}` : str(message.stream_id),
			thread: privately ? undefined : str(message.subject),
			from: { id: str(message.sender_id), name: str(message.sender_full_name) },
			text: str(message.content).replace(mention, ''),
			direct: privately && others.length === 1,
			mentioned: privately && others.length === 1 || flags.includes('mentioned'),
			at: Number(message.timestamp) * 1000 || this.io.now(),
		});
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const direct = part.conversation.startsWith(DIRECT);
		const thread = direct ? undefined : part.thread || 'Volt';
		// `private` and `stream` are the older names, which every server version takes.
		const sent = await this.api('POST', '/messages', {
			form: direct
				? { type: 'private', to: `[${part.conversation.slice(DIRECT.length)}]`, content: muteMentions(part.markdown) }
				: { type: 'stream', to: part.conversation, topic: thread, content: muteMentions(part.markdown) },
		}, token);
		return { messageId: str(sent.body?.id), thread };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		await this.api('PATCH', `/messages/${messageId}`, { form: { content: muteMentions(part.markdown) }, safe: true }, token);
	}
}

export const zulipChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'zulip',
		label: 'Zulip',
		description: localize('voltChannels.zulip.description', "Mention a bot in a channel or message it directly. Each topic is one task."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.zulip.server', "Organization address"), placeholder: 'https://example.zulipchat.com' },
			{ id: 'email', label: localize('voltChannels.zulip.email', "Bot email"), description: localize('voltChannels.zulip.email.where', "Personal settings > Bots."), placeholder: 'volt-bot@example.zulipchat.com' },
			{ id: 'key', label: localize('voltChannels.zulip.key', "API key"), description: localize('voltChannels.zulip.key.where', "Next to the bot email."), secret: true },
		],
		capabilities: { edit: true, buttons: false, threads: true, maxLength: 9000 },
		docs: '/docs/tools/chat-apps/zulip',
		preview: true,
	},
	create: (values, io) => new ZulipChannel(values, io),
};
