/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, IChannelPart, ISocketConnection, newId, parseJson, PLAIN, required, str, strings, VoltChannelBase, words, writeMarkdown } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';
import { IIrcLine, ircText, parseIrcLine } from './irc.js';

/** https://dev.twitch.tv/docs/chat/irc/ and /docs/authentication/ */

const SOCKET = 'wss://irc-ws.chat.twitch.tv:443';
const AUTH = 'https://id.twitch.tv/oauth2';
const REFUSED = 'Twitch refused the token. Make a new one with the scopes chat:read and chat:edit and paste it.';
/** Twitch asks apps to check a token every hour. */
const VALIDATE_MS = 3_600_000;

/** Twitch shows one line. */
function oneLine(markdown: string): string {
	return muteCommand(ircText(writeMarkdown(markdown, PLAIN)).replace(/\s+/g, ' ').trim());
}

/** A message that starts with `/` or `.` is a command. */
function muteCommand(text: string): string {
	return /^[/.]/.test(text) ? `\u200B${text}` : text;
}

class TwitchChannel extends VoltChannelBase {
	private connection: ISocketConnection | undefined;
	private me = { id: '', login: '' };
	private access = '';

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		// 20 messages in 30 seconds, unless the bot moderates the channel.
		super('twitch', 'Twitch', io, { maxLength: 480, maxParts: 5, gapMs: 1600 });
	}

	protected override measure(markdown: string): number {
		return oneLine(markdown).length;
	}

	/** The renewed tokens, kept for the token they came from: a newly pasted one replaces them. */
	private stored(): { readonly access: string; readonly refresh: string } | undefined {
		const stored = parseJson(this.io.vault?.get('tokens'));
		return stored && str(stored.pasted) === required(this.values, 'token', 'The access token') ? { access: str(stored.access), refresh: str(stored.refresh) } : undefined;
	}

	private async validate(token: CancellationToken): Promise<void> {
		this.access ||= this.stored()?.access || required(this.values, 'token', 'The access token').replace(/^oauth:/i, '');
		const check = () => this.request(`${AUTH}/validate`, { headers: { Authorization: `OAuth ${this.access}` } }, token);
		const response = await check().catch(async error => {
			if (!(error instanceof ChannelHttpError) || error.status !== 401) {
				throw error;
			}
			await this.refresh(token);
			return check();
		});
		const scopes = strings(response.body?.scopes);
		if (!scopes.includes('chat:read') || !scopes.includes('chat:edit')) {
			throw new ChannelFatalError('This Twitch token cannot read and write chat. Make one with the scopes chat:read and chat:edit.');
		}
		this.me = { id: str(response.body?.user_id), login: str(response.body?.login).toLowerCase() };
		if (!this.me.login) {
			throw new ChannelFatalError('This is an app token. Twitch chat needs a user token of the bot account.');
		}
	}

	private async refresh(token: CancellationToken): Promise<void> {
		const refresh = this.stored()?.refresh || this.values['refreshToken']?.trim();
		const client = this.values['clientId']?.trim();
		if (!refresh || !client) {
			throw new ChannelFatalError(REFUSED);
		}
		try {
			const { body } = await this.request(`${AUTH}/token`, { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: refresh, client_id: client, client_secret: this.values['clientSecret']?.trim() || undefined } }, token);
			this.access = str(body?.access_token);
			this.io.vault?.set('tokens', JSON.stringify({ pasted: required(this.values, 'token', 'The access token'), access: this.access, refresh: str(body?.refresh_token) || refresh }));
		} catch (error) {
			throw error instanceof ChannelHttpError && [400, 401, 403].includes(error.status) ? new ChannelFatalError(REFUSED) : error;
		}
	}

	protected async run(token: CancellationToken): Promise<void> {
		await this.validate(token);
		try {
			await this.runSocket(SOCKET, undefined, token, {
				open: connection => {
					connection.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
					connection.send(`PASS oauth:${this.access}`);
					connection.send(`NICK ${this.me.login}`);
					void this.every(VALIDATE_MS, connection.token, () => { void this.validate(connection.token).catch(error => connection.fail(error)); });
				},
				message: (data, connection) => {
					for (const text of data.split('\r\n')) {
						const line = parseIrcLine(text);
						if (line) {
							this.onLine(line, connection);
						}
					}
				},
				// Twitch pings about every five minutes.
			}, 720_000);
		} finally {
			this.connection = undefined;
		}
	}

	private onLine(line: IIrcLine, connection: ISocketConnection): void {
		switch (line.command) {
			case 'PING':
				return connection.send(`PONG :${ircText(line.params[0] ?? '')}`);
			case 'RECONNECT':
				return connection.end();
			case '001':
				for (const channel of words(required(this.values, 'channels', 'The channel'))) {
					connection.send(`JOIN #${channel.replace(/^#/, '').toLowerCase()}`);
				}
				this.connection = connection;
				return this.connected(this.me.login);
			case 'NOTICE':
				if (/authentication failed|improperly formatted auth/i.test(line.params[1] ?? '')) {
					connection.fail(new ChannelFatalError(REFUSED));
				}
				return;
			case 'PRIVMSG':
				return this.onMessage(line);
		}
	}

	private onMessage(line: IIrcLine): void {
		const { tags } = line;
		const [channel, raw = ''] = line.params;
		if (!channel || !tags['id'] || !tags['user-id'] || tags['user-id'] === this.me.id) {
			return;
		}
		const text = raw.replace(/^\x01ACTION |\x01$/g, '');
		const name = `@?${escapeRegExp(this.me.login)}`;
		const mentioned = new RegExp(`(^|\\s)@${escapeRegExp(this.me.login)}\\b|^${name}[\\s,:]`, 'i').test(text) || tags['reply-parent-user-id'] === this.me.id;
		// Twitch puts "@name " in front of a reply.
		const reply = tags['reply-parent-display-name'] ? new RegExp(`^@${escapeRegExp(tags['reply-parent-display-name'])}\\s+`, 'i') : undefined;
		this.deliver({
			id: tags['id'],
			conversation: channel,
			thread: tags['reply-thread-parent-msg-id'] || (mentioned ? tags['id'] : undefined),
			from: { id: tags['user-id'], name: tags['display-name'] || line.source },
			text: (reply ? text.replace(reply, '') : text).replace(new RegExp(`^${name}[\\s,:]+|\\s@${escapeRegExp(this.me.login)}\\b`, 'gi'), ''),
			direct: false,
			mentioned,
			at: Number(tags['tmi-sent-ts']) || this.io.now(),
		});
	}

	protected async post(part: IChannelPart): Promise<IVoltChannelSent> {
		if (!this.connection || this.connection.token.isCancellationRequested) {
			throw new ChannelHttpError('Twitch is not connected.', 0);
		}
		if (!/^#\w+$/.test(part.conversation)) {
			throw new Error('This is not a Twitch channel.');
		}
		const reply = part.thread && /^[\w-]+$/.test(part.thread) ? `@reply-parent-msg-id=${part.thread} ` : '';
		this.connection.send(`${reply}PRIVMSG ${part.conversation} :${oneLine(part.markdown)}`);
		return { messageId: newId(), thread: part.thread };
	}
}

export const twitchChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'twitch',
		label: 'Twitch',
		description: localize('voltChannels.twitch.description', "Mention a bot account in your Twitch chat. Codes, requests and answers are public and short."),
		transport: 'outbound',
		fields: [
			{ id: 'channels', label: localize('voltChannels.twitch.channels', "Channel"), description: localize('voltChannels.twitch.channels.where', "The name in twitch.tv/name. Separate several with commas."), placeholder: 'my_channel' },
			{ id: 'token', label: localize('voltChannels.twitch.token', "Access token"), description: localize('voltChannels.twitch.token.where', "A user token of the bot account with the scopes chat:read and chat:edit, such as the one `twitch token -u` prints."), secret: true },
			{ id: 'refreshToken', label: localize('voltChannels.twitch.refreshToken', "Refresh token"), description: localize('voltChannels.twitch.refreshToken.where', "Printed with the access token. Without it you paste a new token when this one ends, after a few hours."), secret: true, optional: true },
			{ id: 'clientId', label: localize('voltChannels.twitch.clientId', "Client ID"), description: localize('voltChannels.twitch.clientId.where', "dev.twitch.tv/console > Applications > your app. Needed to renew the token."), optional: true },
			{ id: 'clientSecret', label: localize('voltChannels.twitch.clientSecret', "Client secret"), description: localize('voltChannels.twitch.clientSecret.where', "On the same page, New Secret. Leave it empty for a public app."), secret: true, optional: true },
		],
		capabilities: { edit: false, buttons: false, threads: true, maxLength: 480 },
		docs: '/docs/tools/chat-apps/twitch',
		pairsInRooms: true,
		preview: true,
	},
	create: (values, io) => new TwitchChannel(values, io),
};
