/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, IChannelPart, IChannelRequest, IChannelResponse, isSignedBody, Json, list, newId, PLAIN, RecentMap, required, str, WebhookChannelBase, writeMarkdown } from '../channelKit.js';
import { IVoltChannelButton, IVoltChannelIO, IVoltChannelProvider, IVoltChannelRequest, IVoltChannelSent } from '../voltChannels.js';

/** https://developers.line.biz/en/reference/messaging-api/ */

const API = 'https://api.line.me/v2/bot';
const WEBHOOK = { signatureHeader: 'x-line-signature', signaturePrefix: '', signatureEncoding: 'base64', secretField: 'channelSecret' } as const;

class LineChannel extends WebhookChannelBase {
	private me = '';
	private readonly names = new RecentMap<string>(500);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('line', 'LINE', io, { maxLength: 5000, buttonText: 160, maxButtons: 4, gapMs: 300 });
	}

	private call(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${API}/${path}`, { ...init, method, headers: { ...init?.headers, Authorization: `Bearer ${required(this.values, 'token', 'The channel access token')}` } }, token);
	}

	protected async check(token: CancellationToken): Promise<string> {
		required(this.values, 'channelSecret', 'The channel secret');
		try {
			const { body } = await this.call('GET', 'info', undefined, token);
			this.me = str(body?.userId);
			return str(body?.displayName) || str(body?.basicId) || 'LINE';
		} catch (error) {
			throw error instanceof ChannelHttpError && (error.status === 401 || error.status === 403)
				? new ChannelFatalError('LINE refused the channel access token. Issue a new one under Messaging API and paste it.') : error;
		}
	}

	protected isAuthentic(request: IVoltChannelRequest): Promise<boolean> {
		return isSignedBody(required(this.values, 'channelSecret', 'The channel secret'), request.rawBody ?? request.body, request.headers[WEBHOOK.signatureHeader], 'base64');
	}

	protected override measure(markdown: string): number {
		return writeMarkdown(markdown, PLAIN).length;
	}

	protected override canShow(button: IVoltChannelButton): boolean {
		return !!button.action && button.action.length <= 300 && button.label.length <= 20;
	}

	protected async handle(body: Json): Promise<void> {
		for (const event of list(body.events)) {
			await this.onEvent(event);
		}
	}

	private async onEvent(event: Json): Promise<void> {
		const person = str(event.source?.userId);
		const group = str(event.source?.groupId) || str(event.source?.roomId);
		// In standby another service answers. Someone who has not agreed to LINE's terms has no id.
		if (!person || person === this.me || event.mode === 'standby' || (event.type !== 'message' && event.type !== 'postback')) {
			return;
		}
		const conversation = group || person;
		const place = { id: str(event.webhookEventId) || str(event.message?.id), conversation, from: { id: person, name: await this.nameOf(person, str(event.source?.type), group) } };
		if (event.type === 'postback') {
			const action = str(event.postback?.data);
			return this.act({ ...place, messageId: this.messageOf(action), action });
		}
		const mentions = list(event.message?.mention?.mentionees).filter(item => item.isSelf === true);
		let text = event.message?.type === 'text' ? str(event.message.text) : '';
		for (const { index, length } of mentions.map(item => ({ index: Number(item.index), length: Number(item.length) })).sort((a, b) => b.index - a.index)) {
			text = text.slice(0, index) + text.slice(index + length);
		}
		this.deliver({ ...place, text, direct: !group, mentioned: !group || mentions.length > 0, at: Number(event.timestamp) || this.io.now() });
	}

	private async nameOf(person: string, type: string, group: string): Promise<string> {
		let name = this.names.get(person);
		if (name === undefined) {
			const id = encodeURIComponent(person);
			try {
				const { body } = await this.call('GET', group ? `${type === 'room' ? 'room' : 'group'}/${encodeURIComponent(group)}/member/${id}` : `profile/${id}`, { timeoutMs: 5000, safe: false });
				name = str(body?.displayName);
			} catch {
				// The name is only shown.
			}
			this.names.set(person, name || person);
		}
		return name || person;
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const text = writeMarkdown(part.markdown, PLAIN);
		const key = newId();
		try {
			const { body } = await this.call('POST', 'message/push', {
				// With the key LINE sends it once, however often it is asked.
				headers: { 'X-Line-Retry-Key': key },
				safe: true,
				json: {
					to: part.conversation,
					messages: [part.buttons.length ? {
						type: 'template',
						altText: text,
						template: { type: 'buttons', text, actions: part.buttons.map(button => ({ type: 'postback', label: button.label, data: button.action })) },
					} : { type: 'text', text }],
				},
			}, token);
			return { messageId: str(body?.sentMessages?.[0]?.id) || key };
		} catch (error) {
			if (error instanceof ChannelHttpError && error.status === 409) {
				// An earlier try had arrived after all.
				return { messageId: key };
			}
			throw error;
		}
	}
}

export const lineChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'line',
		label: 'LINE',
		description: localize('voltChannels.line.description', "Message Volt from LINE, alone or in a group. It needs a LINE Official Account and a relay."),
		transport: 'webhook',
		fields: [
			{ id: 'token', label: localize('voltChannels.line.token', "Channel access token"), description: localize('voltChannels.line.token.where', "LINE Developers Console > your channel > Messaging API > Channel access token (long-lived) > Issue."), secret: true },
			{ id: 'channelSecret', label: localize('voltChannels.line.channelSecret', "Channel secret"), description: localize('voltChannels.line.channelSecret.where', "LINE Developers Console > your channel > Basic settings. Volt checks each delivery with it."), secret: true },
		],
		capabilities: { edit: false, buttons: true, threads: false, maxLength: 5000 },
		docs: '/docs/tools/chat-apps/line',
		preview: true,
		webhook: WEBHOOK,
	},
	create: (values, io) => new LineChannel(values, io),
};
