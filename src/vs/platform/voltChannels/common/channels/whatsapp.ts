/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelHttpError, IChannelPart, Json, list, required, str, WHATSAPP, writeMarkdown } from '../channelKit.js';
import { META_WEBHOOK, MetaChannelBase } from '../channelMeta.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://developers.facebook.com/documentation/business-messaging/whatsapp (Cloud API, the official one) */

/** Meta's own id for a person, such as `US.13491208655302741918`. Someone with a username has no visible number. */
const USER_ID = /^[A-Z]{2}\.[\w.]+$/;

class WhatsAppChannel extends MetaChannelBase {
	constructor(values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('whatsapp', 'WhatsApp', values, io, { maxLength: 4096, buttonText: 1024 });
	}

	private get phoneNumberId(): string {
		return encodeURIComponent(required(this.values, 'phoneNumberId', 'The phone number ID'));
	}

	protected async check(token: CancellationToken): Promise<string> {
		const { body } = await this.identity(`${this.phoneNumberId}?fields=display_phone_number,verified_name`, token);
		return str(body?.display_phone_number) || str(body?.verified_name) || 'WhatsApp';
	}

	protected override measure(markdown: string): number {
		return writeMarkdown(markdown, WHATSAPP).length;
	}

	protected handle(body: Json): void {
		for (const change of list(body.entry).flatMap(entry => list(entry.changes))) {
			const value = change.field === 'messages' ? change.value : undefined;
			// One app can serve several numbers; the others are not this channel's.
			if (str(value?.metadata?.phone_number_id) === this.phoneNumberId) {
				list(value?.messages).forEach(message => this.onMessage(message, value!));
			}
		}
	}

	private onMessage(message: Json, value: Json): void {
		const id = str(message.from_user_id) || str(message.from);
		// Groups are answered nowhere: the API sends to people only.
		if (!id || message.group_id || str(message.from) === str(value.metadata?.display_phone_number).replace(/\D/g, '')) {
			return;
		}
		const contact = list(value.contacts).find(item => item.user_id === id || item.wa_id === message.from);
		const from = { id, name: str(contact?.profile?.name) || str(contact?.profile?.username) || id };
		const place = { id: str(message.id), conversation: id, from };
		const pressed = str(message.interactive?.button_reply?.id) || str(message.button?.payload);
		if (pressed) {
			return this.act({ ...place, messageId: str(message.context?.id), action: pressed });
		}
		this.deliver({ ...place, text: str(message.text?.body), direct: true, mentioned: true, at: Number(message.timestamp) * 1000 || this.io.now() });
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const text = writeMarkdown(part.markdown, WHATSAPP);
		try {
			const sent = await this.graph('POST', `${this.phoneNumberId}/messages`, {
				json: {
					messaging_product: 'whatsapp',
					recipient_type: 'individual',
					...(USER_ID.test(part.conversation) ? { recipient: part.conversation } : { to: part.conversation }),
					...(part.buttons.length ? {
						type: 'interactive',
						interactive: { type: 'button', body: { text }, action: { buttons: part.buttons.map(button => ({ type: 'reply', reply: { id: button.action, title: button.label } })) } },
					} : { type: 'text', text: { body: text, preview_url: false } }),
				},
			}, token);
			return { messageId: str(sent.body?.messages?.[0]?.id) };
		} catch (error) {
			throw error instanceof ChannelHttpError && error.code === '131047'
				? new ChannelHttpError('WhatsApp only takes an answer within 24 hours of the person\'s last message.', error.status, error.code) : error;
		}
	}
}

export const whatsAppChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'whatsapp',
		label: 'WhatsApp',
		description: localize('voltChannels.whatsapp.description', "Message a WhatsApp Business number of yours. It uses Meta's official Cloud API and needs a relay."),
		transport: 'webhook',
		fields: [
			{ id: 'phoneNumberId', label: localize('voltChannels.whatsapp.phoneNumberId', "Phone number ID"), description: localize('voltChannels.whatsapp.phoneNumberId.where', "Meta App Dashboard > WhatsApp > API Setup, below the number. It is not the number itself."), placeholder: '106540352242922' },
			{ id: 'token', label: localize('voltChannels.whatsapp.token', "Access token"), description: localize('voltChannels.whatsapp.token.where', "Business Settings > System users > Generate token. The one in API Setup ends after a day."), secret: true },
			{ id: 'appSecret', label: localize('voltChannels.whatsapp.appSecret', "App secret"), description: localize('voltChannels.whatsapp.appSecret.where', "Meta App Dashboard > App settings > Basic > App secret. Volt checks each delivery with it."), secret: true },
			{ id: 'verifyToken', label: localize('voltChannels.whatsapp.verifyToken', "Verify token"), description: localize('voltChannels.whatsapp.verifyToken.where', "A long word you make up. Type the same one in WhatsApp > Configuration > Webhook."), secret: true },
		],
		capabilities: { edit: false, buttons: true, threads: false, maxLength: 4096 },
		docs: '/docs/tools/chat-apps/whatsapp',
		preview: true,
		webhook: META_WEBHOOK,
	},
	create: (values, io) => new WhatsAppChannel(values, io),
};
