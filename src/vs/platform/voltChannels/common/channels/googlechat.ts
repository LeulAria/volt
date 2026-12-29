/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { AccessToken, ChannelFatalError, ChannelHttpError, GOOGLE_CHAT, IChannelPart, IChannelRequest, IChannelResponse, Json, JwtVerifier, list, newId, parseJson, required, signJwt, str, utf8Length, WebhookChannelBase, writeMarkdown } from '../channelKit.js';
import { IVoltChannelButton, IVoltChannelIO, IVoltChannelProvider, IVoltChannelRequest, IVoltChannelSent } from '../voltChannels.js';

/** https://developers.google.com/workspace/chat (an app with an HTTP endpoint, not a Workspace add-on) */

const API = 'https://chat.googleapis.com/v1';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CHAT = 'chat@system.gserviceaccount.com';
const SPACE = /^spaces\/[\w-]+$/;
const MESSAGE = /^spaces\/[\w-]+\/messages\/[\w.-]+$/;

class GoogleChatChannel extends WebhookChannelBase {
	private readonly access: AccessToken;
	/** For the audience "Project number": Chat signs with its own keys. */
	private readonly byNumber = this.verifier(`https://www.googleapis.com/service_accounts/v1/jwk/${CHAT}`);
	/** For the audience "HTTP endpoint URL": Google signs, on behalf of Chat. */
	private readonly byAddress = this.verifier('https://www.googleapis.com/oauth2/v3/certs');

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('googlechat', 'Google Chat', io, { maxLength: 4000, maxButtons: 10, gapMs: 1000, editGapMs: 1000 });
		this.access = new AccessToken(() => this.askToken(), io.now);
	}

	private verifier(url: string): JwtVerifier {
		return new JwtVerifier(async () => list((await this.request(url)).body?.keys), () => this.io.now());
	}

	private get account(): { readonly email: string; readonly key: string; readonly project: string } {
		const file = parseJson(required(this.values, 'serviceAccount', 'The service account key'));
		const [email, key] = [str(file?.client_email), str(file?.private_key)];
		if (!email || !key) {
			throw new ChannelFatalError('The service account key is not complete. Paste all of the JSON file Google gave you.');
		}
		return { email, key, project: str(file?.project_id) };
	}

	private get audience(): string {
		return required(this.values, 'audience', 'The authentication audience');
	}

	private async askToken(): Promise<Json | undefined> {
		const { email, key } = this.account;
		const now = Math.floor(this.io.now() / 1000);
		let assertion: string;
		try {
			assertion = await signJwt(key, {}, { iss: email, scope: 'https://www.googleapis.com/auth/chat.bot', aud: TOKEN_URL, iat: now, exp: now + 3600 });
		} catch {
			throw new ChannelFatalError('The private key in the service account key cannot be read. Paste all of the JSON file.');
		}
		try {
			return (await this.request(TOKEN_URL, { method: 'POST', safe: true, form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion } })).body;
		} catch (error) {
			throw error instanceof ChannelHttpError && error.status >= 400 && error.status < 500
				? new ChannelFatalError('Google refused the service account key. Check this computer\'s clock, or create a new key and paste it.') : error;
		}
	}

	private async call(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.request(`${API}/${path}`, { ...init, method, headers: { Authorization: `Bearer ${await this.access.get()}` } }, token);
			} catch (error) {
				if (attempt || !(error instanceof ChannelHttpError) || error.status !== 401) {
					throw error;
				}
				this.access.clear();
			}
		}
	}

	protected async check(token: CancellationToken): Promise<string> {
		const { audience, account } = this;
		if (!/^\d+$/.test(audience) && !/^https:\/\/\S+$/.test(audience)) {
			throw new ChannelFatalError('The authentication audience is the project number, or the https address of the relay.');
		}
		try {
			await this.call('GET', 'spaces?pageSize=1', undefined, token);
		} catch (error) {
			throw error instanceof ChannelHttpError && [401, 403, 404].includes(error.status)
				? new ChannelFatalError('Google Chat does not know this app. Turn on the Google Chat API in the project of the key, and fill in its Configuration page.') : error;
		}
		return account.project || account.email;
	}

	protected async isAuthentic(request: IVoltChannelRequest): Promise<boolean> {
		const jwt = /^Bearer (\S+)$/i.exec(request.headers['authorization'] ?? '')?.[1];
		if (!jwt) {
			return false;
		}
		if (/^\d+$/.test(this.audience)) {
			return !!await this.byNumber.verify(jwt, CHAT, this.audience);
		}
		const proof = await this.byAddress.verify(jwt, 'https://accounts.google.com', this.audience);
		return proof?.claims.email === CHAT && proof.claims.email_verified === true;
	}

	protected override measure(markdown: string): number {
		return utf8Length(writeMarkdown(markdown, GOOGLE_CHAT));
	}

	protected override canShow(button: IVoltChannelButton): boolean {
		return !!button.action || !!button.url;
	}

	protected handle(body: Json): void {
		const message = body.message;
		const space = str(body.space?.name) || str(message?.space?.name);
		const person = body.type === 'MESSAGE' ? message?.sender : body.user;
		const id = str(person?.name);
		if (!SPACE.test(space) || !message || !id || person?.type === 'BOT') {
			return;
		}
		const direct = body.space?.spaceType === 'DIRECT_MESSAGE' || body.space?.type === 'DM';
		const place = { conversation: space, thread: direct ? undefined : str(message.thread?.name) || undefined, from: { id, name: str(person?.displayName) || id } };
		if (body.type === 'CARD_CLICKED') {
			const action = str(list(body.action?.parameters).find(item => item.key === 'action')?.value) || str(body.common?.parameters?.action);
			return this.act({ ...place, id: `${str(message.name)}:${id}:${action}:${str(body.eventTime)}`, messageId: str(message.name), action });
		}
		if (body.type === 'MESSAGE') {
			// In a space Chat only sends what mentions the app; `argumentText` is the text without that.
			this.deliver({ ...place, id: str(message.name), text: str(message.argumentText) || str(message.text), direct, mentioned: true, at: Date.parse(str(message.createTime) || str(body.eventTime)) || this.io.now() });
		}
	}

	private content(part: IChannelPart): object {
		return {
			text: writeMarkdown(part.markdown, GOOGLE_CHAT),
			cardsV2: part.buttons.length ? [{
				cardId: 'choices',
				card: {
					sections: [{
						widgets: [{
							buttonList: {
								buttons: part.buttons.map(button => ({
									text: button.label,
									onClick: button.action ? { action: { function: 'choose', parameters: [{ key: 'action', value: button.action }] } } : { openLink: { url: button.url } },
								})),
							},
						}],
					}],
				},
			}] : [],
		};
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		if (!SPACE.test(part.conversation)) {
			throw new Error('This is not a Google Chat space.');
		}
		const { body } = await this.call('POST', `${part.conversation}/messages?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD&requestId=${newId()}`, {
			// Chat sends one message for one request id.
			safe: true,
			json: { ...this.content(part), ...(part.thread ? { thread: { name: part.thread } } : {}) },
		}, token);
		return { messageId: str(body?.name), thread: part.thread };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		if (!MESSAGE.test(messageId)) {
			throw new Error('This is not a Google Chat message.');
		}
		await this.call('PATCH', `${messageId}?updateMask=text,cardsV2`, { safe: true, json: this.content(part) }, token);
	}
}

export const googleChatChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'googlechat',
		label: 'Google Chat',
		description: localize('voltChannels.googlechat.description', "Mention Volt in a space or message it directly. It needs Google Workspace and a relay."),
		transport: 'webhook',
		fields: [
			{ id: 'serviceAccount', label: localize('voltChannels.googlechat.serviceAccount', "Service account key"), description: localize('voltChannels.googlechat.serviceAccount.where', "Google Cloud console > IAM & Admin > Service Accounts > Keys > Add key > JSON. Paste the whole file."), secret: true },
			{ id: 'audience', label: localize('voltChannels.googlechat.audience', "Authentication audience"), description: localize('voltChannels.googlechat.audience.where', "The project number (Google Cloud console > Dashboard), or the relay address if you chose HTTP endpoint URL."), placeholder: '123456789012' },
		],
		capabilities: { edit: true, buttons: true, threads: true, maxLength: 4000 },
		docs: '/docs/tools/chat-apps/googlechat',
		preview: true,
	},
	create: (values, io) => new GoogleChatChannel(values, io),
};
