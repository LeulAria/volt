/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, HTML, IChannelPart, IChannelRequest, IChannelResponse, Json, list, newId, PLAIN, RecentMap, required, serverUrl, str, strings, utf8Length, VoltChannelBase, writeMarkdown } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://spec.matrix.org/latest/client-server-api/. Unencrypted rooms only. */

const FILTER = JSON.stringify({ presence: { types: [] }, account_data: { types: [] }, room: { ephemeral: { types: [] }, account_data: { types: [] }, state: { types: [], lazy_load_members: true }, timeline: { limit: 50, types: ['m.room.message', 'm.room.encrypted', 'm.room.member'] } } });
const ENCRYPTED_NOTICE = 'Volt cannot read encrypted rooms. Make a room with encryption turned off and invite Volt there.';

class MatrixChannel extends VoltChannelBase {
	private me = '';
	private displayName = '';
	private readonly memberCount = new RecentMap<number>(500);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		// An event holds at most 65,536 bytes, with the text in it twice (and four times in an edit).
		super('matrix', 'Matrix', io, { maxLength: 12_000, gapMs: 300, editGapMs: 1500 });
	}

	private api(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${serverUrl(this.values['server'], 'homeserver')}/_matrix/client/v3${path}`, {
			...init, method, headers: { Authorization: `Bearer ${required(this.values, 'token', 'The access token')}` },
		}, token);
	}

	protected override measure(markdown: string): number {
		return utf8Length(markdown);
	}

	protected async run(token: CancellationToken): Promise<void> {
		try {
			this.me = str((await this.api('GET', '/account/whoami', undefined, token)).body?.user_id);
			if (!this.me) {
				throw new ChannelFatalError('This address does not answer like a Matrix homeserver.');
			}
			this.displayName = await this.api('GET', `/profile/${encodeURIComponent(this.me)}/displayname`, undefined, token).then(response => str(response.body?.displayname), () => '');
			let since = this.io.memory.get('since');
			if (!since) {
				// The first time, what was written before Volt came is not for it.
				since = str((await this.sync(undefined, token))?.next_batch);
				this.io.memory.set('since', since);
			}
			this.connected(this.me);
			while (!token.isCancellationRequested) {
				const body = await this.sync(since, token);
				const next = str(body?.next_batch);
				if (!next) {
					throw new ChannelHttpError('Matrix sent an answer Volt does not understand.', 0);
				}
				for (const roomId of Object.keys(body?.rooms?.invite ?? {})) {
					await this.api('POST', `/join/${encodeURIComponent(roomId)}`, { json: {} }, token).catch(() => this.io.log('Matrix: could not join a room'));
				}
				for (const [roomId, room] of Object.entries<Json>(body?.rooms?.join ?? {})) {
					await this.onRoom(roomId, room);
				}
				since = next;
				this.io.memory.set('since', since);
			}
		} catch (error) {
			if (error instanceof ChannelHttpError && (error.code === 'M_UNKNOWN_TOKEN' || error.code === 'M_MISSING_TOKEN' || error.status === 401)) {
				throw new ChannelFatalError('The homeserver no longer accepts this access token. Sign the bot in again and paste the new token.');
			}
			throw error;
		}
	}

	private async sync(since: string | undefined, token: CancellationToken): Promise<Json | undefined> {
		const query = `filter=${encodeURIComponent(FILTER)}&timeout=${since ? 30_000 : 0}${since ? `&since=${encodeURIComponent(since)}` : ''}`;
		return (await this.api('GET', `/sync?${query}`, { timeoutMs: 60_000 }, token)).body;
	}

	private async onRoom(roomId: string, room: Json): Promise<void> {
		const joined = room.summary?.['m.joined_member_count'];
		if (typeof joined === 'number') {
			this.memberCount.set(roomId, joined + (Number(room.summary['m.invited_member_count']) || 0));
		}
		for (const event of list(room.timeline?.events)) {
			if (event.type === 'm.room.member') {
				if (typeof joined !== 'number') {
					this.memberCount.set(roomId, 0);
				}
			} else if (event.sender === this.me || typeof event.sender !== 'string') {
				continue;
			} else if (event.type === 'm.room.encrypted') {
				await this.onEncrypted(roomId);
			} else if (event.type === 'm.room.message') {
				await this.onMessage(roomId, event);
			}
		}
	}

	/** Said once in a room. */
	private async onEncrypted(roomId: string): Promise<void> {
		const key = `encrypted:${roomId}`;
		if (!this.io.memory.get(key)) {
			this.io.memory.set(key, '1');
			await this.put(roomId, { msgtype: 'm.notice', body: ENCRYPTED_NOTICE }, this.alive).catch(() => undefined);
		}
	}

	private async isDirect(roomId: string): Promise<boolean> {
		let count = this.memberCount.get(roomId);
		if (!count) {
			count = await this.api('GET', `/rooms/${encodeURIComponent(roomId)}/joined_members`).then(response => Object.keys(response.body?.joined ?? {}).length, () => 0);
			this.memberCount.set(roomId, count);
		}
		return count === 2;
	}

	private async onMessage(roomId: string, event: Json): Promise<void> {
		const content = event.content ?? {};
		const relation = content['m.relates_to'];
		// Bots write notices; an edit of an old message is not a new request.
		if (content.msgtype !== 'm.text' || relation?.rel_type === 'm.replace') {
			return;
		}
		const names = [this.me, this.displayName].filter(Boolean).map(escapeRegExp).join('|');
		let text = str(content.body);
		if (relation?.['m.in_reply_to']) {
			// Older clients put the message they answer on top, as a quote.
			text = text.replace(/^(> .*\n)+\n/, '');
		}
		const direct = await this.isDirect(roomId);
		const mentioned = strings(content['m.mentions']?.user_ids).includes(this.me) || text.includes(this.me) || str(content.formatted_body).includes(`matrix.to/#/${this.me}`);
		const thread = relation?.rel_type === 'm.thread' ? str(relation.event_id) : mentioned && !direct ? str(event.event_id) : undefined;
		this.deliver({
			id: str(event.event_id),
			conversation: roomId,
			thread,
			from: { id: str(event.sender), name: str(event.sender).replace(/^@|:.*$/g, '') },
			text: mentioned ? text.replace(new RegExp(`^\\s*@?(${names})[:,]?\\s+`, 'i'), '').split(this.me).join('') : text,
			direct,
			mentioned: mentioned || direct,
			at: Number(event.origin_server_ts) || this.io.now(),
		});
	}

	private async put(roomId: string, content: object, token: CancellationToken): Promise<string> {
		const sent = await this.api('PUT', `/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${newId()}`, { json: content, safe: true }, token);
		return str(sent.body?.event_id);
	}

	private content(part: IChannelPart): object {
		return { msgtype: 'm.text', body: writeMarkdown(part.markdown, PLAIN), format: 'org.matrix.custom.html', formatted_body: writeMarkdown(part.markdown, HTML), 'm.mentions': {} };
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const messageId = await this.put(part.conversation, {
			...this.content(part),
			...(part.thread ? { 'm.relates_to': { rel_type: 'm.thread', event_id: part.thread, is_falling_back: true, 'm.in_reply_to': { event_id: part.thread } } } : {}),
		}, token);
		return { messageId, thread: part.thread ?? messageId };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		const content = this.content(part);
		await this.put(part.conversation, { ...content, body: `* ${writeMarkdown(part.markdown, PLAIN)}`, 'm.new_content': content, 'm.relates_to': { rel_type: 'm.replace', event_id: messageId } }, token);
	}
}

export const matrixChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'matrix',
		label: 'Matrix',
		description: localize('voltChannels.matrix.description', "Talk to Volt from Element or any Matrix app, in rooms without encryption."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.matrix.server', "Homeserver"), description: localize('voltChannels.matrix.server.where', "The server the bot account is on."), placeholder: 'https://matrix.org', default: 'https://matrix.org' },
			{ id: 'token', label: localize('voltChannels.matrix.token', "Access token"), description: localize('voltChannels.matrix.token.where', "Element, signed in as the bot: All Settings > Help & About > Access Token."), secret: true },
		],
		capabilities: { edit: true, buttons: false, threads: true, maxLength: 12_000 },
		docs: '/docs/tools/chat-apps/matrix',
		preview: true,
	},
	create: (values, io) => new MatrixChannel(values, io),
};
