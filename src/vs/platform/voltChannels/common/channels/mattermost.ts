/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, IChannelPart, IChannelRequest, IChannelResponse, Json, muteMentions, parseJson, parseRetryAfter, required, serverUrl, socketUrl, str, strings, VoltChannelBase } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://developers.mattermost.com/api-documentation/ (websocket: api/v4/websocket) */

const REFUSED = 'Mattermost refused the token. Make a new one for the bot account and paste it.';

class MattermostChannel extends VoltChannelBase {
	private me: { readonly id: string; readonly name: string } | undefined;

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		// 4,000 characters fit every server, whatever its database allows.
		super('mattermost', 'Mattermost', io, { maxLength: 4000, gapMs: 200, editGapMs: 1000 });
	}

	private get server(): string {
		return serverUrl(this.values['server'], 'Mattermost server');
	}

	private api(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${this.server}/api/v4${path}`, { ...init, method, headers: { Authorization: `Bearer ${required(this.values, 'token', 'The bot token')}` } }, token);
	}

	protected override rateWait(response: IChannelResponse): number | undefined {
		return super.rateWait(response) ?? parseRetryAfter(response.header('x-ratelimit-reset'), this.io.now());
	}

	protected override measure(markdown: string): number {
		return muteMentions(markdown).length;
	}

	protected async run(token: CancellationToken): Promise<void> {
		try {
			const me = (await this.api('GET', '/users/me', undefined, token)).body;
			this.me = { id: str(me?.id), name: str(me?.username) };
			if (!this.me.id) {
				throw new ChannelFatalError('This address does not answer like a Mattermost server.');
			}
		} catch (error) {
			throw error instanceof ChannelHttpError && error.status === 401 ? new ChannelFatalError(REFUSED) : error;
		}
		let seq = 1;
		await this.runSocket(`${socketUrl(this.server)}/api/v4/websocket`, undefined, token, {
			open: connection => {
				connection.send({ seq: seq++, action: 'authentication_challenge', data: { token: required(this.values, 'token', 'The bot token') } });
				void this.every(30_000, connection.token, () => connection.send({ seq: seq++, action: 'ping' }));
			},
			message: (data, connection) => {
				const frame = parseJson(data);
				if (frame?.seq_reply === 1 && frame.status === 'FAIL') {
					connection.fail(new ChannelFatalError(REFUSED));
				} else if (frame?.event === 'hello') {
					this.connected(this.me!.name);
				} else if (frame?.event === 'posted') {
					this.onPosted(frame.data);
				}
			},
		}, 90_000);
	}

	private onPosted(data: Json | undefined): void {
		const post = parseJson(str(data?.post));
		const fromBot = [post?.props?.from_bot, post?.props?.from_webhook].some(value => String(value) === 'true');
		// A type is set on system messages ("joined the channel").
		if (!this.me || !post || post.user_id === this.me.id || fromBot || post.type) {
			return;
		}
		const direct = data?.channel_type === 'D';
		const name = new RegExp(`(^|[^\\w@])@${escapeRegExp(this.me.name)}(?![\\w-]|\\.\\w)`, 'gi');
		const mentioned = direct || strings(parseJson(str(data?.mentions))).includes(this.me.id) && name.test(str(post.message));
		name.lastIndex = 0;
		this.deliver({
			id: str(post.id),
			conversation: str(post.channel_id),
			thread: str(post.root_id) || (mentioned && !direct ? str(post.id) : undefined),
			from: { id: str(post.user_id), name: str(data?.sender_name).replace(/^@/, '') },
			text: str(post.message).replace(name, '$1'),
			direct,
			mentioned,
			at: Number(post.create_at) || this.io.now(),
		});
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const sent = await this.api('POST', '/posts', { json: { channel_id: part.conversation, message: muteMentions(part.markdown), root_id: part.thread ?? '' } }, token);
		const messageId = str(sent.body?.id);
		return { messageId, thread: part.thread ?? messageId };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		await this.api('PUT', `/posts/${messageId}/patch`, { json: { message: muteMentions(part.markdown) }, safe: true }, token);
	}
}

export const mattermostChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'mattermost',
		label: 'Mattermost',
		description: localize('voltChannels.mattermost.description', "Mention a bot account on your Mattermost server, or message it directly."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.mattermost.server', "Server address"), placeholder: 'https://chat.example.com' },
			{ id: 'token', label: localize('voltChannels.mattermost.token', "Bot token"), description: localize('voltChannels.mattermost.token.where', "Integrations > Bot Accounts > Add Bot Account. It is shown once."), secret: true },
		],
		capabilities: { edit: true, buttons: false, threads: true, maxLength: 4000 },
		docs: '/docs/tools/chat-apps/mattermost',
		preview: true,
	},
	create: (values, io) => new MattermostChannel(values, io),
};
