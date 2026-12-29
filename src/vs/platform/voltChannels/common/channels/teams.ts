/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { AccessToken, ChannelFatalError, ChannelHttpError, HTML, IChannelPart, IChannelResponse, Json, JwtVerifier, list, parseJson, required, StoredMap, str, strings, utf8Length, WebhookChannelBase, writeMarkdown } from '../channelKit.js';
import { IVoltChannelButton, IVoltChannelIO, IVoltChannelProvider, IVoltChannelRequest, IVoltChannelSent } from '../voltChannels.js';

/** https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference */

const ISSUER = 'https://api.botframework.com';
const KEYS = 'https://login.botframework.com/v1/.well-known/keys';
const DEFAULT_SERVICE = 'https://smba.trafficmanager.net/teams';
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const THREAD = ';messageid=';

/** The bot's token goes to this address, so only Microsoft's own are used. */
function serviceAddress(value: string): string | undefined {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && !url.port && !url.username && /(^|\.)(smba\.trafficmanager\.net|botframework\.com)$/.test(url.hostname)
			? `${url.origin}${url.pathname}`.replace(/\/+$/, '') : undefined;
	} catch {
		return undefined;
	}
}

/** The words of a message: without the mention of the bot, and with other mentions as `@name`. */
function messageText(activity: Json, bot: string): string {
	let text = str(activity.text);
	for (const mention of list(activity.entities).filter(entity => entity.type === 'mention' && str(entity.mentioned?.id) === bot)) {
		text = text.replace(str(mention.text), '');
	}
	return text.replace(/<at[^>]*>([^<]*)<\/at>/g, '@$1').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

class TeamsChannel extends WebhookChannelBase {
	private readonly access: AccessToken;
	private readonly verifier: JwtVerifier;
	/** Where a conversation is served. */
	private readonly services: StoredMap<string>;

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('teams', 'Microsoft Teams', io, { maxLength: 20_000, maxButtons: 6, gapMs: 1000, editGapMs: 1500 });
		this.services = new StoredMap(io, 'services');
		this.access = new AccessToken(() => this.askToken(), io.now);
		this.verifier = new JwtVerifier(async () => list((await this.request(KEYS)).body?.keys), io.now);
	}

	private guid(field: string, label: string): string {
		const value = required(this.values, field, label).toLowerCase();
		if (!GUID.test(value)) {
			throw new ChannelFatalError(`${label} is not valid. It looks like 00000000-0000-0000-0000-000000000000.`);
		}
		return value;
	}

	private get appId(): string {
		return this.guid('appId', 'The app ID');
	}

	private get tenantId(): string {
		return this.guid('tenantId', 'The tenant ID');
	}

	private async askToken(): Promise<Json | undefined> {
		const form = { grant_type: 'client_credentials', client_id: this.appId, client_secret: required(this.values, 'secret', 'The client secret'), scope: `${ISSUER}/.default` };
		try {
			return (await this.request(`https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`, { method: 'POST', safe: true, form })).body;
		} catch (error) {
			throw error instanceof ChannelHttpError && error.status >= 400 && error.status < 500
				? new ChannelFatalError('Microsoft refused the app ID, tenant ID or client secret. A secret ends after some months: create a new one and paste its value.') : error;
		}
	}

	protected async check(): Promise<string> {
		// Asked for anew, so a secret that ended is noticed.
		this.access.clear();
		await this.access.get();
		return this.appId;
	}

	protected async isAuthentic(request: IVoltChannelRequest): Promise<boolean> {
		const jwt = /^Bearer (\S+)$/i.exec(request.headers['authorization'] ?? '')?.[1];
		const proof = jwt ? await this.verifier.verify(jwt, ISSUER, this.appId) : undefined;
		if (!proof || !strings(proof.key.endorsements).includes('msteams')) {
			return false;
		}
		// The token vouches for the address answers go to; the body must name the same one.
		const body = parseJson(request.rawBody ? new TextDecoder().decode(request.rawBody) : request.body);
		const claimed = str(proof.claims.serviceurl) || str(proof.claims.serviceUrl);
		return !!claimed && str(body?.serviceUrl) === claimed;
	}

	protected handle(activity: Json): void {
		const service = serviceAddress(str(activity.serviceUrl));
		const [conversation, thread] = str(activity.conversation?.id).split(THREAD);
		const tenant = str(activity.channelData?.tenant?.id) || str(activity.conversation?.tenantId);
		const [person, bot] = [str(activity.from?.id), str(activity.recipient?.id)];
		if (activity.type !== 'message' || activity.channelId !== 'msteams' || !service || !conversation || !person || person === bot || person === `28:${this.appId}` || tenant.toLowerCase() !== this.tenantId) {
			return;
		}
		if (this.services.get(conversation) !== service) {
			this.services.set(conversation, service);
		}
		const direct = activity.conversation?.conversationType === 'personal';
		// Ids count within one conversation.
		const place = { id: `${conversation}/${str(activity.id)}`, conversation, thread: thread || undefined, from: { id: str(activity.from?.aadObjectId) || person, name: str(activity.from?.name) || person } };
		const action = str(activity.value?.volt);
		if (action) {
			return this.act({ ...place, messageId: str(activity.replyToId) || this.messageOf(action), action });
		}
		const mentioned = direct || list(activity.entities).some(entity => entity.type === 'mention' && str(entity.mentioned?.id) === bot);
		this.deliver({ ...place, text: messageText(activity, bot), direct, mentioned, at: Date.parse(str(activity.timestamp)) || this.io.now() });
	}

	protected override measure(markdown: string): number {
		return utf8Length(writeMarkdown(markdown, HTML));
	}

	protected override canShow(button: IVoltChannelButton): boolean {
		return !!button.action || !!button.url;
	}

	private async call(method: string, part: IChannelPart, path: string, token: CancellationToken): Promise<IChannelResponse> {
		const service = this.services.get(part.conversation) ?? DEFAULT_SERVICE;
		const conversation = encodeURIComponent(part.thread ? `${part.conversation}${THREAD}${part.thread}` : part.conversation);
		const json = {
			type: 'message',
			// Teams reads this as simple HTML, where the text of an answer can be escaped for sure.
			textFormat: 'xml',
			text: writeMarkdown(part.markdown, HTML),
			attachments: part.buttons.length ? [{
				contentType: 'application/vnd.microsoft.card.adaptive',
				content: {
					type: 'AdaptiveCard',
					version: '1.4',
					body: [],
					actions: part.buttons.map(button => button.action ? { type: 'Action.Submit', title: button.label, data: { volt: button.action } } : { type: 'Action.OpenUrl', title: button.label, url: button.url }),
				},
			}] : [],
		};
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.request(`${service}/v3/conversations/${conversation}/activities${path}`, { method, json, safe: method === 'PUT', headers: { Authorization: `Bearer ${await this.access.get()}` } }, token);
			} catch (error) {
				if (attempt || !(error instanceof ChannelHttpError) || error.status !== 401) {
					throw error;
				}
				this.access.clear();
			}
		}
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const { body } = await this.call('POST', part, '', token);
		return { messageId: str(body?.id), thread: part.thread };
	}

	protected override async patch(messageId: string, part: IChannelPart, token: CancellationToken): Promise<void> {
		await this.call('PUT', part, `/${encodeURIComponent(messageId)}`, token);
	}
}

export const teamsChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'teams',
		label: 'Microsoft Teams',
		description: localize('voltChannels.teams.description', "Mention Volt in a channel or message it directly. It needs an Azure bot in your organization and a relay."),
		transport: 'webhook',
		fields: [
			{ id: 'appId', label: localize('voltChannels.teams.appId', "App ID"), description: localize('voltChannels.teams.appId.where', "Azure portal > your Azure Bot > Configuration > Microsoft App ID."), placeholder: '00000000-0000-0000-0000-000000000000' },
			{ id: 'tenantId', label: localize('voltChannels.teams.tenantId', "Tenant ID"), description: localize('voltChannels.teams.tenantId.where', "On the same page: App Tenant ID. Volt only listens to this organization."), placeholder: '00000000-0000-0000-0000-000000000000' },
			{ id: 'secret', label: localize('voltChannels.teams.secret', "Client secret"), description: localize('voltChannels.teams.secret.where', "On the same page: Manage Password > New client secret. Copy the Value, not the Secret ID."), secret: true },
		],
		capabilities: { edit: true, buttons: true, threads: true, maxLength: 20_000 },
		docs: '/docs/tools/chat-apps/teams',
		preview: true,
	},
	create: (values, io) => new TeamsChannel(values, io),
};
