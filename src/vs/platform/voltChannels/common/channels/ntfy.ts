/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, IChannelPart, list, parseJson, required, serverUrl, socketUrl, str, strings, utf8Length, VoltChannelBase } from '../channelKit.js';
import { IVoltChannelButton, IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://docs.ntfy.sh/subscribe/api/ and /publish/ */

/** The topic is a password, so it is never used as an id, which is stored in the open. */
const TOPIC_ID = 'topic';
/** Marks what Volt wrote: everything in a topic comes back to everyone who listens, Volt too. */
const OWN_TAG = 'volt';

class NtfyChannel extends VoltChannelBase {
	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		// A longer message (4,096 bytes) becomes an attachment.
		super('ntfy', 'ntfy', io, { maxLength: 3900, maxButtons: 3, maxParts: 4, gapMs: 500 });
	}

	private get server(): string {
		return serverUrl(this.values['server'] || 'https://ntfy.sh', 'ntfy server');
	}

	private get topic(): string {
		const topic = required(this.values, 'topic', 'The topic');
		if (!/^[\w-]{1,64}$/.test(topic)) {
			throw new ChannelFatalError('A topic has letters, digits, - and _ only, and at most 64 of them.');
		}
		return topic;
	}

	private get headers(): Record<string, string> {
		const token = this.values['token']?.trim();
		return token ? { Authorization: `Bearer ${token}` } : {};
	}

	protected override measure(markdown: string): number {
		return utf8Length(markdown);
	}

	protected async run(token: CancellationToken): Promise<void> {
		const { server, topic } = this;
		try {
			// A refused WebSocket does not say why, so access is checked first.
			await this.request(`${server}/${topic}/auth`, { headers: this.headers }, token);
		} catch (error) {
			throw error instanceof ChannelHttpError && [401, 403].includes(error.status) ? new ChannelFatalError('The ntfy server does not let Volt use this topic. Check the topic and the access token.') : error;
		}
		const since = this.io.memory.get('since');
		await this.runSocket(`${socketUrl(server)}/${topic}/ws${since ? `?since=${encodeURIComponent(since)}` : ''}`, this.headers, token, {
			message: data => {
				const event = parseJson(data);
				if (event?.event === 'open') {
					return this.connected(new URL(server).host);
				}
				if (event?.event !== 'message' || !str(event.id)) {
					return;
				}
				this.io.memory.set('since', str(event.id));
				if (strings(event.tags).includes(OWN_TAG)) {
					return;
				}
				this.deliver({
					id: str(event.id),
					conversation: TOPIC_ID,
					from: { id: TOPIC_ID, name: 'ntfy', anonymous: true },
					text: str(event.message),
					direct: true,
					mentioned: true,
					at: Number(event.time) * 1000 || this.io.now(),
				});
			},
		}, 180_000);
	}

	protected override canShow(button: IVoltChannelButton): boolean {
		// A press would come from "the topic", so only links are offered.
		return !!button.url && /^[a-z][\w+.-]*:/i.test(button.url);
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const sent = await this.request(this.server, {
			method: 'POST', headers: this.headers,
			json: {
				topic: this.topic, title: 'Volt', message: part.markdown, markdown: true, tags: [OWN_TAG],
				...(part.buttons.length ? { actions: list(part.buttons).map(button => ({ action: 'view', label: str(button.label), url: str(button.url) })) } : {}),
			},
		}, token);
		return { messageId: str(sent.body?.id) };
	}
}

export const ntfyChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'ntfy',
		label: 'ntfy',
		description: localize('voltChannels.ntfy.description', "Get Volt's messages as notifications on your phone and write back to the same topic. ntfy does not say who wrote, so a topic cannot approve anything."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.ntfy.server', "Server address"), description: localize('voltChannels.ntfy.server.where', "ntfy.sh or your own server."), placeholder: 'https://ntfy.sh', default: 'https://ntfy.sh' },
			{ id: 'topic', label: localize('voltChannels.ntfy.topic', "Topic"), description: localize('voltChannels.ntfy.topic.where', "The topic you subscribed to in the ntfy app. Anyone who knows it can read and write, so make it long and random."), secret: true },
			{ id: 'token', label: localize('voltChannels.ntfy.token', "Access token"), description: localize('voltChannels.ntfy.token.where', "For a reserved topic: Account > Access tokens in the ntfy web app."), placeholder: 'tk_...', secret: true, optional: true },
		],
		// An edit would ring the phone again.
		capabilities: { edit: false, buttons: false, threads: false, maxLength: 3900 },
		docs: '/docs/tools/chat-apps/ntfy',
		preview: true,
	},
	create: (values, io) => new NtfyChannel(values, io),
};
