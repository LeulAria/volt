/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelHttpError, IChannelPart, Json, list, PLAIN, RecentMap, required, str, writeMarkdown } from '../channelKit.js';
import { META_WEBHOOK, MetaChannelBase } from '../channelMeta.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://developers.facebook.com/docs/messenger-platform */

class MessengerChannel extends MetaChannelBase {
	private readonly names = new RecentMap<string>(500);

	constructor(values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('messenger', 'Messenger', values, io, { maxLength: 2000, buttonText: 640 });
	}

	private get pageId(): string {
		return encodeURIComponent(required(this.values, 'pageId', 'The Page ID'));
	}

	protected async check(token: CancellationToken): Promise<string> {
		const { body } = await this.identity(`${this.pageId}?fields=name`, token);
		return str(body?.name) || 'Messenger';
	}

	protected override measure(markdown: string): number {
		return writeMarkdown(markdown, PLAIN).length;
	}

	protected async handle(body: Json): Promise<void> {
		for (const entry of list(body.entry)) {
			// One app can serve several Pages; the others are not this channel's.
			if (body.object === 'page' && str(entry.id) === this.pageId) {
				for (const event of list(entry.messaging)) {
					await this.onEvent(event);
				}
			}
		}
	}

	private async onEvent(event: Json): Promise<void> {
		const id = str(event.sender?.id);
		if (!id || id === this.pageId || event.message?.is_echo || (!event.message && !event.postback)) {
			return;
		}
		const from = { id, name: await this.nameOf(id) };
		const pressed = str(event.postback?.payload);
		if (pressed) {
			return this.act({ id: str(event.postback?.mid) || `${id}:${str(event.timestamp)}`, conversation: id, messageId: this.messageOf(pressed), from, action: pressed });
		}
		this.deliver({ id: str(event.message?.mid), conversation: id, from, text: str(event.message?.text), direct: true, mentioned: true, at: Number(event.timestamp) || this.io.now() });
	}

	private async nameOf(id: string): Promise<string> {
		let name = this.names.get(id);
		if (name === undefined) {
			try {
				const { body } = await this.graph('GET', `${encodeURIComponent(id)}?fields=first_name,last_name`, { timeoutMs: 5000, safe: false });
				name = [str(body?.first_name), str(body?.last_name)].filter(Boolean).join(' ');
			} catch {
				// Meta gives names only to apps it reviewed for that.
			}
			this.names.set(id, name || id);
		}
		return name || id;
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const text = writeMarkdown(part.markdown, PLAIN);
		try {
			const { body } = await this.graph('POST', `${this.pageId}/messages`, {
				json: {
					recipient: { id: part.conversation },
					messaging_type: 'RESPONSE',
					message: part.buttons.length ? {
						attachment: { type: 'template', payload: { template_type: 'button', text, buttons: part.buttons.map(button => ({ type: 'postback', title: button.label, payload: button.action })) } },
					} : { text },
				},
			}, token);
			return { messageId: str(body?.message_id) };
		} catch (error) {
			throw error instanceof ChannelHttpError && error.code === '10'
				? new ChannelHttpError('Messenger only takes an answer within 24 hours of the person\'s last message, from an app with pages_messaging.', error.status, error.code) : error;
		}
	}
}

export const messengerChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'messenger',
		label: 'Messenger',
		description: localize('voltChannels.messenger.description', "Message a Facebook Page of yours and Volt answers. It needs a Meta app and a relay."),
		transport: 'webhook',
		fields: [
			{ id: 'pageId', label: localize('voltChannels.messenger.pageId', "Page ID"), description: localize('voltChannels.messenger.pageId.where', "Meta App Dashboard > Messenger > Messenger API Settings, below the Page's name."), placeholder: '102290129340398' },
			{ id: 'token', label: localize('voltChannels.messenger.token', "Page access token"), description: localize('voltChannels.messenger.token.where', "On the same page: Generate access tokens > Generate, next to the Page."), secret: true },
			{ id: 'appSecret', label: localize('voltChannels.messenger.appSecret', "App secret"), description: localize('voltChannels.messenger.appSecret.where', "Meta App Dashboard > App settings > Basic > App secret. Volt checks each delivery with it."), secret: true },
			{ id: 'verifyToken', label: localize('voltChannels.messenger.verifyToken', "Verify token"), description: localize('voltChannels.messenger.verifyToken.where', "A long word you make up. Type the same one under Configure webhooks."), secret: true },
		],
		capabilities: { edit: false, buttons: true, threads: false, maxLength: 2000 },
		docs: '/docs/tools/chat-apps/messenger',
		preview: true,
		webhook: META_WEBHOOK,
	},
	create: (values, io) => new MessengerChannel(values, io),
};
