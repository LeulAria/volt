/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, IChannelPart, IChannelRequest, IChannelResponse, IMarkdownDialect, Json, list, parseJson, PLAIN, RecentMap, required, serverUrl, str, utf8Length, VoltChannelBase, writeMarkdown } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelPerson, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://docs.bsky.app/docs/api/chat-bsky-convo-get-log and /chat-bsky-convo-send-message */

const POLL_MS = 3000;
const IDLE_POLL_MS = 10_000;
/** After this long without a message it asks less often. */
const IDLE_AFTER_MS = 10 * 60_000;
const NO_MESSAGES = 'This app password cannot read direct messages. Make a new one and check "Allow access to your direct messages".';

/** Links as `label (address)`; the address becomes a link of its own through a facet. */
const BLUESKY: IMarkdownDialect = PLAIN;

/** Bluesky has no marks in the text: links are ranges, counted in UTF-8 bytes. */
function linkFacets(text: string): object[] {
	return [...text.matchAll(/https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g)].map(match => {
		const start = utf8Length(text.slice(0, match.index));
		return {
			index: { byteStart: start, byteEnd: start + utf8Length(match[0]) },
			features: [{ $type: 'app.bsky.richtext.facet#link', uri: match[0] }],
		};
	});
}

interface ISession {
	readonly handle: string;
	readonly did: string;
	readonly host: string;
	readonly access: string;
	readonly refresh: string;
}

class BlueskyChannel extends VoltChannelBase {
	private session: ISession | undefined;
	private renewing: Promise<void> | undefined;
	private readonly convos = new RecentMap<{ readonly direct: boolean; readonly names: Readonly<Record<string, string>> }>(300);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		// 1,000 graphemes; characters are never fewer.
		super('bluesky', 'Bluesky', io, { maxLength: 1000, maxParts: 8, gapMs: 700 });
	}

	private get service(): string {
		return serverUrl(this.values['service'] || 'https://bsky.social', 'Bluesky service');
	}

	private get handle(): string {
		return required(this.values, 'handle', 'The handle').replace(/^@/, '').toLowerCase();
	}

	protected override measure(markdown: string): number {
		return writeMarkdown(markdown, BLUESKY).length;
	}

	private keep(body: Json | undefined): void {
		const service = list(body?.didDoc?.service).find(item => str(item.id).endsWith('#atproto_pds'));
		const host = str(service?.serviceEndpoint);
		this.session = {
			handle: this.handle, did: str(body?.did), access: str(body?.accessJwt), refresh: str(body?.refreshJwt),
			host: /^https:\/\/[\w.-]+$/.test(host) ? host : this.session?.host ?? this.service,
		};
		if (!this.session.did || !this.session.access) {
			throw new ChannelFatalError('This address does not answer like a Bluesky service.');
		}
		this.io.vault?.set('session', JSON.stringify(this.session));
	}

	private async signIn(token: CancellationToken): Promise<void> {
		try {
			this.keep((await this.request(`${this.service}/xrpc/com.atproto.server.createSession`, { method: 'POST', json: { identifier: this.handle, password: required(this.values, 'password', 'The app password') } }, token)).body);
		} catch (error) {
			throw error instanceof ChannelHttpError && [400, 401].includes(error.status) ? new ChannelFatalError('Bluesky refused the handle and app password. Make a new app password and paste it.') : error;
		}
	}

	private renew(token: CancellationToken): Promise<void> {
		// A refresh token works once, so two calls that find the session ended share one renewal.
		return this.renewing ??= (async () => {
			try {
				const { host, refresh } = this.session!;
				this.keep((await this.request(`${host}/xrpc/com.atproto.server.refreshSession`, { method: 'POST', headers: { Authorization: `Bearer ${refresh}` } }, token)).body);
			} catch (error) {
				if (!(error instanceof ChannelHttpError) || ![400, 401].includes(error.status)) {
					throw error;
				}
				await this.signIn(token);
			} finally {
				this.renewing = undefined;
			}
		})();
	}

	private async chat(method: string, name: string, init: IChannelRequest | undefined, token: CancellationToken): Promise<IChannelResponse> {
		for (let attempt = 0; ; attempt++) {
			if (!this.session) {
				await this.signIn(token);
			}
			const { host, access } = this.session!;
			try {
				return await this.request(`${host}/xrpc/chat.bsky.convo.${name}`, {
					...init, method, code: body => `${str(body?.error)}${/bad token (scope|method)/i.test(str(body?.message)) ? '.scope' : ''}`,
					headers: { Authorization: `Bearer ${access}`, 'atproto-proxy': 'did:web:api.bsky.chat#bsky_chat' },
				}, token);
			} catch (error) {
				if (!(error instanceof ChannelHttpError)) {
					throw error;
				}
				if (error.code?.endsWith('.scope') || error.code === 'XRPCNotSupported') {
					throw new ChannelFatalError(NO_MESSAGES);
				}
				if (attempt || !(error.code === 'ExpiredToken' || error.code === 'InvalidToken' || error.status === 401)) {
					throw error;
				}
				await this.renew(token);
			}
		}
	}

	protected async run(token: CancellationToken): Promise<void> {
		if (!this.session) {
			const stored = parseJson(this.io.vault?.get('session'));
			if (stored?.handle === this.handle && str(stored.access) && str(stored.did)) {
				this.session = { handle: this.handle, did: str(stored.did), host: str(stored.host), access: str(stored.access), refresh: str(stored.refresh) };
			}
		}
		let cursor = this.io.memory.get('cursor');
		let heard = this.io.now();
		while (!token.isCancellationRequested) {
			const { body } = await this.chat('GET', `getLog${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, token);
			this.connected(this.handle);
			const logs = list(body?.logs);
			// The first time, what was written before Volt came is not for it.
			for (const log of cursor ? logs : []) {
				if (log.$type === 'chat.bsky.convo.defs#logCreateMessage' && log.message) {
					heard = this.io.now();
					await this.onMessage(str(log.convoId), log.message, token);
				}
			}
			const next = str(body?.cursor);
			if (next && next !== cursor) {
				cursor = next;
				this.io.memory.set('cursor', cursor);
			}
			await this.wait(this.io.now() - heard > IDLE_AFTER_MS ? IDLE_POLL_MS : POLL_MS, token);
		}
	}

	private async convo(id: string, token: CancellationToken) {
		let known = this.convos.get(id);
		if (!known) {
			const members = list((await this.chat('GET', `getConvo?convoId=${encodeURIComponent(id)}`, undefined, token)).body?.convo?.members);
			known = { direct: members.length <= 2, names: Object.fromEntries(members.map(member => [str(member.did), str(member.displayName) || str(member.handle)])) };
			this.convos.set(id, known);
		}
		return known;
	}

	private async onMessage(convoId: string, message: Json, token: CancellationToken): Promise<void> {
		const sender = str(message.sender?.did);
		if (!convoId || !sender || sender === this.session?.did) {
			return;
		}
		const { direct, names } = await this.convo(convoId, token);
		const from: IVoltChannelPerson = { id: sender, name: names[sender] || sender };
		const text = str(message.text);
		const mention = `@${this.handle}`;
		this.deliver({
			id: str(message.id),
			conversation: convoId,
			from,
			text: text.split(mention).join(''),
			direct,
			mentioned: direct || text.toLowerCase().includes(mention),
			at: Date.parse(str(message.sentAt)) || this.io.now(),
		});
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const text = writeMarkdown(part.markdown, BLUESKY);
		const facets = linkFacets(text);
		const sent = await this.chat('POST', 'sendMessage', { json: { convoId: part.conversation, message: { text, ...(facets.length ? { facets } : {}) } } }, token);
		return { messageId: str(sent.body?.id) };
	}
}

export const blueskyChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'bluesky',
		label: 'Bluesky',
		description: localize('voltChannels.bluesky.description', "Send a direct message to a bot account. Volt looks for new messages every few seconds."),
		transport: 'outbound',
		fields: [
			{ id: 'handle', label: localize('voltChannels.bluesky.handle', "Handle"), description: localize('voltChannels.bluesky.handle.where', "The bot account's name."), placeholder: 'volt-bot.bsky.social' },
			{ id: 'password', label: localize('voltChannels.bluesky.password', "App password"), description: localize('voltChannels.bluesky.password.where', "Settings > Privacy and security > App passwords. Check \"Allow access to your direct messages\"."), placeholder: 'xxxx-xxxx-xxxx-xxxx', secret: true },
			{ id: 'service', label: localize('voltChannels.bluesky.service', "Service address"), description: localize('voltChannels.bluesky.service.where', "Change it only if the account is on another server."), default: 'https://bsky.social', optional: true },
		],
		capabilities: { edit: false, buttons: false, threads: false, maxLength: 1000 },
		docs: '/docs/tools/chat-apps/bluesky',
		preview: true,
	},
	create: (values, io) => new BlueskyChannel(values, io),
};
