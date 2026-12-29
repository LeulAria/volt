/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, IChannelPart, IChannelRequest, IChannelResponse, ISocketConnection, Json, list, newId, parseJson, RecentMap, required, str, VoltChannelBase } from '../channelKit.js';
import { IVoltChannelButton, IVoltChannelIO, IVoltChannelPerson, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://docs.discord.com/developers/events/gateway and /resources/message */

const API = 'https://discord.com/api/v10';
/** GUILDS, GUILD_MESSAGES, DIRECT_MESSAGES, MESSAGE_CONTENT. */
const INTENTS = 1 | 512 | 4096 | 32768;
const THREAD_TYPES = [10, 11, 12];
const FATAL_CLOSE: Readonly<Record<number, string>> = {
	4004: 'Discord refused the bot token. Reset it in the Developer Portal and paste the new one.',
	4010: 'Discord refused the connection (invalid shard).',
	4011: 'This bot is in too many servers for one connection.',
	4012: 'Discord no longer accepts this version of the connection. Update Volt.',
	4013: 'Discord refused the connection (invalid intents). Update Volt.',
	4014: 'Turn on Message Content Intent for the bot: Developer Portal > Bot > Privileged Gateway Intents. Then connect again.',
};

interface IDiscordSession {
	readonly id: string;
	readonly url: string;
	seq: number | null;
}

class DiscordChannel extends VoltChannelBase {
	private session: IDiscordSession | undefined;
	private me: { readonly id: string; readonly name: string } | undefined;
	/** Channel id to the channel its messages belong to; a thread has a parent. */
	private readonly channels = new RecentMap<{ readonly parent?: string }>(1000);
	/** Messages that have a thread; the thread has the message's id. */
	private readonly threads = new RecentMap<boolean>(1000);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('discord', 'Discord', io, { maxLength: 2000, maxButtons: 5, gapMs: 250, editGapMs: 1200 });
	}

	private api(method: string, path: string, json?: unknown, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${API}${path}`, {
			...init, method, json, headers: { Authorization: `Bot ${required(this.values, 'token', 'The bot token')}`, 'User-Agent': 'DiscordBot (https://getvolt.dev, 1.0)' },
		}, token);
	}

	protected async run(token: CancellationToken): Promise<void> {
		let url = this.session?.url;
		if (!url) {
			try {
				url = str((await this.api('GET', '/gateway/bot', undefined, undefined, token)).body?.url);
			} catch (error) {
				throw error instanceof ChannelHttpError && error.status === 401 ? new ChannelFatalError(FATAL_CLOSE[4004]) : error;
			}
		}
		let acknowledged = true;
		const heartbeat = (connection: ISocketConnection) => {
			if (!acknowledged) {
				// The connection is dead. Any code but 1000 and 1001 keeps the session.
				return connection.end(4000);
			}
			acknowledged = false;
			connection.send({ op: 1, d: this.session?.seq ?? null });
		};
		const closed = await this.runSocket(`${url}/?v=10&encoding=json`, undefined, token, {
			message: async (data, connection) => {
				const frame = parseJson(data);
				switch (frame?.op) {
					case 10: {
						const interval = Number(frame.d?.heartbeat_interval) || 41250;
						void this.wait(interval * Math.random(), connection.token).then(() => {
							if (!connection.token.isCancellationRequested) {
								heartbeat(connection);
								void this.every(interval, connection.token, () => heartbeat(connection));
							}
						});
						const secret = required(this.values, 'token', 'The bot token');
						connection.send(this.session
							? { op: 6, d: { token: secret, session_id: this.session.id, seq: this.session.seq } }
							: { op: 2, d: { token: secret, intents: INTENTS, properties: { os: 'volt', browser: 'volt', device: 'volt' } } });
						return;
					}
					case 11:
						acknowledged = true;
						return;
					case 1:
						acknowledged = true;
						return heartbeat(connection);
					case 7:
						return connection.end(4000);
					case 9:
						if (!frame.d) {
							this.session = undefined;
							// Discord asks for a pause of 1 to 5 seconds before a new identify.
							await this.wait(1000 + Math.random() * 4000, connection.token);
						}
						return connection.end(4000);
					case 0:
						return this.dispatch(frame);
				}
			},
		});
		if (FATAL_CLOSE[closed.code]) {
			throw new ChannelFatalError(FATAL_CLOSE[closed.code]);
		}
		if ([1000, 1001, 4003, 4007, 4009].includes(closed.code)) {
			this.session = undefined;
		}
	}

	private async dispatch(frame: Json): Promise<void> {
		if (this.session && typeof frame.s === 'number') {
			this.session.seq = frame.s;
		}
		const data = frame.d;
		switch (frame.t) {
			case 'READY':
				this.me = { id: str(data.user?.id), name: str(data.user?.username) };
				this.session = { id: str(data.session_id), url: /^wss:\/\/[\w.-]+\.discord\.gg/.test(str(data.resume_gateway_url)) ? str(data.resume_gateway_url) : 'wss://gateway.discord.gg', seq: typeof frame.s === 'number' ? frame.s : null };
				return this.connected(this.me.name);
			case 'RESUMED':
				return this.connected(this.me?.name ?? 'Volt');
			case 'GUILD_CREATE':
				for (const channel of [...list(data.channels), ...list(data.threads)]) {
					this.learn(channel);
				}
				return;
			case 'CHANNEL_CREATE': case 'THREAD_CREATE':
				return this.learn(data);
			case 'MESSAGE_CREATE':
				return this.onMessage(data);
			case 'INTERACTION_CREATE':
				return this.onInteraction(data);
		}
	}

	private learn(channel: Json | undefined): void {
		const thread = THREAD_TYPES.includes(Number(channel?.type));
		this.channels.set(str(channel?.id), thread ? { parent: str(channel?.parent_id) } : {});
		if (thread) {
			this.threads.set(str(channel?.id), true);
		}
	}

	private async placeOf(channelId: string, direct: boolean): Promise<{ conversation: string; thread?: string }> {
		if (!direct && !this.channels.get(channelId)) {
			try {
				this.learn((await this.api('GET', `/channels/${channelId}`)).body);
			} catch {
				// Not allowed to look: treated as an ordinary channel.
			}
		}
		const parent = this.channels.get(channelId)?.parent;
		return parent ? { conversation: parent, thread: channelId } : { conversation: channelId };
	}

	private async onMessage(data: Json): Promise<void> {
		// Types 0 and 19 are what people write and reply; the others are "X joined" and such.
		if (!this.me || !data?.author || data.author.id === this.me.id || data.author.bot || data.webhook_id || ![0, 19].includes(Number(data.type ?? 0))) {
			return;
		}
		const direct = !data.guild_id;
		const mentioned = list(data.mentions).some(user => user.id === this.me!.id);
		const place = await this.placeOf(str(data.channel_id), direct);
		this.deliver({
			id: str(data.id),
			...place,
			// A thread made from a message has the message's id: the answer opens it.
			thread: place.thread ?? (mentioned && !direct ? str(data.id) : undefined),
			from: this.person(data.author),
			text: str(data.content).replace(new RegExp(`<@!?${this.me.id}>`, 'g'), ''),
			direct,
			mentioned: mentioned || direct,
			at: Date.parse(str(data.timestamp)) || this.io.now(),
		});
	}

	private person(user: Json): IVoltChannelPerson {
		return { id: str(user?.id), name: str(user?.global_name) || str(user?.username), isBot: !!user?.bot };
	}

	private async onInteraction(data: Json): Promise<void> {
		if (data?.type !== 3) {
			return;
		}
		// Discord shows "interaction failed" when this takes more than three seconds, so it goes first.
		const acknowledged = this.request(`${API}/interactions/${encodeURIComponent(str(data.id))}/${encodeURIComponent(str(data.token))}/callback`, { method: 'POST', json: { type: 6 }, timeoutMs: 3000 })
			.catch(() => this.io.log('Discord: a button press was not acknowledged in time'));
		const place = await this.placeOf(str(data.channel_id), !data.guild_id);
		this.act({ id: str(data.id), ...place, messageId: str(data.message?.id), from: this.person(data.member?.user ?? data.user), action: str(data.data?.custom_id) });
		await acknowledged;
	}

	protected override canShow(button: IVoltChannelButton): boolean {
		return !!(button.url ? /^https?:/.test(button.url) : button.action);
	}

	private body(part: IChannelPart): object {
		return {
			content: part.markdown,
			// An agent's text never notifies anyone.
			allowed_mentions: { parse: [] },
			components: part.buttons.length ? [{
				type: 1, components: part.buttons.map(button => ({
					type: 2, label: button.label.slice(0, 80),
					...(button.url ? { style: 5, url: button.url } : { style: button.tone === 'primary' ? 1 : button.tone === 'danger' ? 4 : 2, custom_id: button.action }),
				})),
			}] : [],
		};
	}

	/** Where a message goes: the thread, opened first when it is not there yet, or the channel. */
	private async target(part: IChannelPart, token: CancellationToken): Promise<{ channel: string; reply?: string }> {
		if (!part.thread) {
			return { channel: part.conversation };
		}
		const known = this.threads.get(part.thread);
		if (known === undefined) {
			try {
				await this.api('POST', `/channels/${part.conversation}/messages/${part.thread}/threads`, { name: this.threadName(part.markdown) }, undefined, token);
				this.threads.set(part.thread, true);
			} catch (error) {
				if (!(error instanceof ChannelHttpError) || !error.status) {
					throw error;
				}
				// 160004: it exists already. Otherwise the bot may not open threads here, and replies in the channel.
				this.threads.set(part.thread, error.code === '160004');
			}
		}
		return this.threads.get(part.thread) ? { channel: part.thread } : { channel: part.conversation, reply: part.thread };
	}

	private threadName(markdown: string): string {
		return markdown.split('\n')[0].replace(/[*_`#>[\]]/g, '').trim().slice(0, 80) || 'Volt';
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const { channel, reply } = await this.target(part, token);
		const sent = await this.api('POST', `/channels/${channel}/messages`, {
			...this.body(part), nonce: newId().slice(0, 25), enforce_nonce: true,
			...(reply ? { message_reference: { message_id: reply, fail_if_not_exists: false } } : {}),
		}, { safe: true }, token);
		return { messageId: str(sent.body?.id), thread: part.thread };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		const { channel } = await this.target(part, token);
		await this.api('PATCH', `/channels/${channel}/messages/${messageId}`, this.body(part), { safe: true }, token);
	}
}

export const discordChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'discord',
		label: 'Discord',
		description: localize('voltChannels.discord.description', "Mention your bot in a server or message it directly. Each request gets its own thread."),
		transport: 'outbound',
		fields: [
			{ id: 'token', label: localize('voltChannels.discord.token', "Bot token"), description: localize('voltChannels.discord.token.where', "Developer Portal > your app > Bot > Reset Token."), secret: true },
		],
		capabilities: { edit: true, buttons: true, threads: true, maxLength: 2000 },
		docs: '/docs/tools/chat-apps/discord',
	},
	create: (values, io) => new DiscordChannel(values, io),
};
