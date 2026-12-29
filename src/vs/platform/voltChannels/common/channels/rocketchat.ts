/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, IChannelPart, IChannelRequest, IChannelResponse, Json, list, muteMentions, parseJson, RecentMap, required, serverUrl, socketUrl, str, VoltChannelBase } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://developer.rocket.chat/apidocs (realtime: DDP over /websocket; sending: REST) */

const REFUSED = 'Rocket.Chat refused the token and user ID. Make a new personal access token and paste both.';

class RocketChatChannel extends VoltChannelBase {
	private me: { readonly id: string; readonly name: string } | undefined;
	private readonly roomTypes = new RecentMap<string>(500);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('rocketchat', 'Rocket.Chat', io, { maxLength: 4500, gapMs: 500, editGapMs: 2000 });
	}

	private get server(): string {
		return serverUrl(this.values['server'], 'Rocket.Chat server');
	}

	private api(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${this.server}/api/v1${path}`, {
			...init, method, headers: { 'X-Auth-Token': required(this.values, 'token', 'The personal access token'), 'X-User-Id': required(this.values, 'userId', 'The user ID') },
		}, token);
	}

	protected override measure(markdown: string): number {
		return muteMentions(markdown).length;
	}

	protected async run(token: CancellationToken): Promise<void> {
		try {
			const me = (await this.api('GET', '/me', undefined, token)).body;
			this.me = { id: str(me?._id), name: str(me?.username) };
			if (!this.me.id) {
				throw new ChannelFatalError('This address does not answer like a Rocket.Chat server.');
			}
		} catch (error) {
			throw error instanceof ChannelHttpError && error.status === 401 ? new ChannelFatalError(REFUSED) : error;
		}
		await this.runSocket(`${socketUrl(this.server)}/websocket`, undefined, token, {
			open: connection => {
				connection.send({ msg: 'connect', version: '1', support: ['1'] });
				void this.every(30_000, connection.token, () => connection.send({ msg: 'ping' }));
			},
			message: (data, connection) => {
				const frame = parseJson(data);
				switch (frame?.msg) {
					case 'connected':
						return connection.send({ msg: 'method', method: 'login', id: 'login', params: [{ resume: required(this.values, 'token', 'The personal access token') }] });
					case 'ping':
						return connection.send({ msg: 'pong', ...(frame.id ? { id: frame.id } : {}) });
					case 'result':
						if (frame.id === 'login') {
							if (frame.error) {
								return connection.fail(new ChannelFatalError(REFUSED));
							}
							connection.send({ msg: 'sub', id: 'messages', name: 'stream-room-messages', params: ['__my_messages__', false] });
						}
						return;
					case 'ready':
						return this.connected(this.me!.name);
					case 'nosub':
						return connection.fail(new ChannelHttpError('Rocket.Chat did not accept the subscription to messages.', 0));
					case 'changed':
						if (frame.collection === 'stream-room-messages') {
							return this.onMessage(frame.fields?.args?.[0], str(frame.fields?.args?.[1]?.roomType));
						}
				}
			},
		}, 90_000);
	}

	private async roomType(roomId: string, given: string): Promise<string> {
		let type = given || this.roomTypes.get(roomId);
		if (type === undefined) {
			type = await this.api('GET', `/rooms.info?roomId=${encodeURIComponent(roomId)}`).then(response => str(response.body?.room?.t), () => '');
		}
		this.roomTypes.set(roomId, type!);
		return type!;
	}

	private async onMessage(message: Json, givenType: string): Promise<void> {
		// `t` marks system messages; an edited one arrives again with `editedAt`.
		if (!this.me || !message?._id || !message.u?._id || message.u._id === this.me.id || message.bot || message.t || message.editedAt) {
			return;
		}
		const direct = await this.roomType(str(message.rid), givenType) === 'd';
		const mentioned = direct || list(message.mentions).some(user => user._id === this.me!.id);
		this.deliver({
			id: str(message._id),
			conversation: str(message.rid),
			thread: str(message.tmid) || (mentioned && !direct ? str(message._id) : undefined),
			from: { id: str(message.u._id), name: str(message.u.name) || str(message.u.username) },
			text: str(message.msg).replace(new RegExp(`(^|\\s)@${escapeRegExp(this.me.name)}(?![\\w.-])`, 'g'), '$1'),
			direct,
			mentioned,
			at: Number(message.ts?.$date) || this.io.now(),
		});
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const sent = await this.api('POST', '/chat.postMessage', { json: { roomId: part.conversation, text: muteMentions(part.markdown), ...(part.thread ? { tmid: part.thread } : {}) } }, token);
		const messageId = str(sent.body?.message?._id);
		return { messageId, thread: part.thread ?? messageId };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		await this.api('POST', '/chat.update', { json: { roomId: part.conversation, msgId: messageId, text: muteMentions(part.markdown) }, safe: true }, token);
	}
}

export const rocketChatChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'rocketchat',
		label: 'Rocket.Chat',
		description: localize('voltChannels.rocketchat.description', "Mention a bot user on your Rocket.Chat server, or message it directly."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.rocketchat.server', "Server address"), placeholder: 'https://chat.example.com' },
			{ id: 'userId', label: localize('voltChannels.rocketchat.userId', "User ID"), description: localize('voltChannels.rocketchat.userId.where', "Shown with the token.") },
			{ id: 'token', label: localize('voltChannels.rocketchat.token', "Personal access token"), description: localize('voltChannels.rocketchat.token.where', "Profile > Personal Access Tokens. It is shown once."), secret: true },
		],
		capabilities: { edit: true, buttons: false, threads: true, maxLength: 4500 },
		docs: '/docs/tools/chat-apps/rocketchat',
		preview: true,
	},
	create: (values, io) => new RocketChatChannel(values, io),
};
