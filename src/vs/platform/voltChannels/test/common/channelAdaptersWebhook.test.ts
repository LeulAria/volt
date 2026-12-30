/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { signJwt, str, toBase64, utf8Length } from '../../common/channelKit.js';
import { googleChatChannelProvider } from '../../common/channels/googlechat.js';
import { lineChannelProvider } from '../../common/channels/line.js';
import { messengerChannelProvider } from '../../common/channels/messenger.js';
import { teamsChannelProvider } from '../../common/channels/teams.js';
import { whatsAppChannelProvider } from '../../common/channels/whatsapp.js';
import { CHAT_APP_PROVIDERS } from '../../common/chatAppProviders.js';
import { adapterSuite, FakeNet } from './channelAdapterKit.js';

let ids = 0;
const nextId = () => String(++ids + 5000);

async function hmac(secret: string, body: string): Promise<Uint8Array> {
	const { subtle } = globalThis.crypto;
	const key = await subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await subtle.sign('HMAC', key, new TextEncoder().encode(body)));
}

async function metaSignature(body: string, secret = 'app-secret'): Promise<Record<string, string>> {
	return { 'x-hub-signature-256': `sha256=${Array.from(await hmac(secret, body), byte => byte.toString(16).padStart(2, '0')).join('')}` };
}

/** A delivery signed as Meta signs it. */
async function meta(net: FakeNet, body: object, secret?: string): Promise<number> {
	return net.call(body, await metaSignature(JSON.stringify(body), secret));
}

async function accepted(status: Promise<number>): Promise<void> {
	assert.strictEqual(await status, 200);
}

/** A key pair as Google and Microsoft use to sign what they send. */
interface ISigner {
	readonly pem: string;
	readonly jwk: object;
}

let signerOnce: Promise<ISigner> | undefined;

function signer(): Promise<ISigner> {
	return signerOnce ??= (async () => {
		const { subtle } = globalThis.crypto;
		const pair = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
		const { n, e } = await subtle.exportKey('jwk', pair.publicKey);
		return {
			pem: `-----BEGIN PRIVATE KEY-----\n${toBase64(new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey)))}\n-----END PRIVATE KEY-----\n`,
			jwk: { kty: 'RSA', kid: 'k1', n, e, endorsements: ['msteams'] },
		};
	})();
}

async function bearer(net: FakeNet, claims: object, kid = 'k1'): Promise<Record<string, string>> {
	const now = Math.floor(net.now() / 1000);
	return { authorization: `Bearer ${await signJwt((await signer()).pem, { kid }, { iat: now, exp: now + 3600, ...claims })}` };
}

// #region WhatsApp

const ANN = 'US.13491208655302741918';

function whatsApp(message: object, numberId = '1055'): object {
	return {
		object: 'whatsapp_business_account',
		entry: [{ id: 'w1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '+1 555-010', phone_number_id: numberId }, contacts: [{ user_id: ANN, profile: { name: 'Ann' } }], messages: [{ timestamp: '1800000000', type: 'text', ...message }] } }] }],
	};
}

adapterSuite('WhatsApp', {
	provider: whatsAppChannelProvider,
	values: { phoneNumberId: '1055', token: 'meta-token', appSecret: 'app-secret', verifyToken: 'verify-word' },
	account: '+1 555-010',
	conversation: ANN,
	longest: 4096,
	serve: net => {
		net.on('GET', /\/1055\?fields=/, { json: { display_phone_number: '+1 555-010', verified_name: 'Volt' } });
		net.on('POST', /\/1055\/messages$/, () => ({ json: { messages: [{ id: `wamid.${nextId()}` }] } }));
	},
	write: (net, { id, text, own }) => accepted(meta(net, whatsApp({ id: `wamid.${id}`, text: { body: text }, ...(own ? { from: '1555010' } : { from_user_id: ANN }) }))),
	sent: net => net.to('POST', /\/messages$/).map(call => str(call.json.text?.body) || str(call.json.interactive?.body?.text)),
	escapes: ['**a** and *b*', '*a* and _b_'],
	refuse: net => net.on('GET', /\/1055\?/, { status: 401, json: { error: { code: 190 } } }),
}, start => {
	test('takes only what Meta signed, and confirms the address to it', async () => {
		const run = await start();
		const message = whatsApp({ id: 'wamid.1', from: '4917000', text: { body: 'hello' } });
		assert.strictEqual(await meta(run.net, message, 'other'), 401);
		assert.strictEqual(await run.net.call(message, {}), 401);
		assert.strictEqual(run.received.length, 0);
		const confirm = (word: string) => run.channel.receive!({ method: 'GET', headers: {}, body: '', query: { 'hub.mode': 'subscribe', 'hub.verify_token': word, 'hub.challenge': '123' } });
		assert.deepStrictEqual([await confirm('verify-word'), await confirm('wrong')], [{ status: 200, body: '123' }, { status: 403 }]);
	});

	test('checks the bytes that came, not a copy of the text', async () => {
		const run = await start();
		const text = JSON.stringify(whatsApp({ id: 'wamid.1', from: '4917000', text: { body: 'bytes' } }));
		assert.strictEqual(await run.net.call('changed on the way', await metaSignature(text), { rawBody: new TextEncoder().encode(text) }), 200);
		assert.deepStrictEqual(run.received.map(message => message.text), ['bytes']);
	});

	test('shows choices as buttons and reports which was pressed', async () => {
		const run = await start();
		await run.send('4917000', 'Run it?', { buttons: [{ label: 'Allow', action: 'a:1' }, { label: 'Deny', action: 'a:2' }] });
		const { json } = run.net.to('POST', /\/messages$/)[0];
		assert.deepStrictEqual([json.to, json.recipient, json.interactive?.action?.buttons], ['4917000', undefined, [{ type: 'reply', reply: { id: 'a:1', title: 'Allow' } }, { type: 'reply', reply: { id: 'a:2', title: 'Deny' } }]]);
		await meta(run.net, whatsApp({ id: 'wamid.2', from: '4917000', type: 'interactive', context: { id: 'wamid.sent' }, interactive: { type: 'button_reply', button_reply: { id: 'a:1', title: 'Allow' } } }));
		assert.deepStrictEqual(run.acted.map(action => [action.action, action.messageId, action.from.id]), [['a:1', 'wamid.sent', '4917000']]);
	});

	test('sends to a person without a visible number, and leaves other numbers of the app alone', async () => {
		const run = await start();
		await run.send(ANN, 'hi');
		const { json } = run.net.to('POST', /\/messages$/)[0];
		assert.deepStrictEqual([json.recipient, json.to], [ANN, undefined]);
		await meta(run.net, whatsApp({ id: 'wamid.3', from: '4917000', text: { body: 'other' } }, '2066'));
		assert.strictEqual(run.received.length, 0);
	});

	test('says why an answer after a day is not taken', async () => {
		const run = await start(undefined, net => net.on('POST', /\/messages$/, { status: 400, json: { error: { code: 131047 } } }));
		await assert.rejects(run.send('4917000', 'late'), /24 hours/);
	});
});

// #endregion

// #region Messenger

const messenger = (event: object, page = '77') => ({ object: 'page', entry: [{ id: page, messaging: [{ sender: { id: 'p1' }, recipient: { id: page }, timestamp: 1_800_000_000_000, ...event }] }] });

adapterSuite('Messenger', {
	provider: messengerChannelProvider,
	values: { pageId: '77', token: 'page-token', appSecret: 'app-secret', verifyToken: 'verify-word' },
	account: 'Volt Page',
	conversation: 'p1',
	longest: 2000,
	serve: net => {
		net.on('GET', /\/77\?fields=name$/, { json: { name: 'Volt Page' } });
		net.on('GET', /\/p1\?fields=/, { json: { first_name: 'Ann', last_name: 'Lee' } });
		net.on('POST', /\/77\/messages$/, () => ({ json: { message_id: `m_${nextId()}` } }));
	},
	write: (net, { id, text, own }) => accepted(meta(net, messenger({ message: { mid: `m_${id}`, text, ...(own ? { is_echo: true } : {}) }, ...(own ? { sender: { id: '77' }, recipient: { id: 'p1' } } : {}) }))),
	sent: net => net.to('POST', /\/messages$/).map(call => str(call.json.message?.text) || str(call.json.message?.attachment?.payload?.text)),
	escapes: ['**a** <b>', 'a <b>'],
	refuse: net => net.on('GET', /\/77\?/, { status: 400, json: { error: { code: 190 } } }),
}, start => {
	test('shows choices as buttons and reports which was pressed', async () => {
		const run = await start();
		const sent = await run.send('p1', 'Run it?', { buttons: [{ label: 'Allow', action: 'a:1' }] });
		assert.deepStrictEqual(run.net.to('POST', /\/messages$/)[0].json.message?.attachment?.payload?.buttons, [{ type: 'postback', title: 'Allow', payload: 'a:1' }]);
		await meta(run.net, messenger({ postback: { mid: 'm_9', title: 'Allow', payload: 'a:1' } }));
		assert.deepStrictEqual(run.acted.map(action => [action.action, action.messageId, action.from.name]), [['a:1', sent.messageId, 'Ann Lee']]);
	});

	test('leaves other Pages and unsigned deliveries alone', async () => {
		const run = await start();
		await meta(run.net, messenger({ message: { mid: 'm_1', text: 'other' } }, '88'));
		assert.strictEqual(await meta(run.net, messenger({ message: { mid: 'm_2', text: 'forged' } }), 'wrong'), 401);
		assert.strictEqual(run.received.length, 0);
	});
});

// #endregion

// #region LINE

async function line(net: FakeNet, event: object): Promise<number> {
	const body = { destination: 'Ubot', events: [{ mode: 'active', timestamp: 1_800_000_000_000, source: { type: 'user', userId: 'Uann' }, ...event }] };
	return net.call(body, { 'x-line-signature': toBase64(await hmac('line-secret', JSON.stringify(body))) });
}

adapterSuite('LINE', {
	provider: lineChannelProvider,
	values: { token: 'line-token', channelSecret: 'line-secret' },
	account: 'Volt',
	conversation: 'Uann',
	longest: 5000,
	serve: net => {
		net.on('GET', /\/bot\/info$/, { json: { userId: 'Ubot', displayName: 'Volt' } });
		net.on('GET', /\/(profile|member)\/Uann$/, { json: { displayName: 'Ann' } });
		net.on('POST', /\/message\/push$/, () => ({ json: { sentMessages: [{ id: nextId() }] } }));
	},
	write: (net, { id, text, own }) => accepted(line(net, { type: 'message', webhookEventId: id, message: { id, type: 'text', text }, ...(own ? { source: { type: 'user', userId: 'Ubot' } } : {}) })),
	sent: net => net.to('POST', /\/push$/).map(call => str(call.json.messages?.[0]?.text) || str(call.json.messages?.[0]?.template?.text)),
	escapes: ['**a** [b](https://example.com)', 'a b (https://example.com)'],
	refuse: net => net.on('GET', /\/bot\/info$/, { status: 401 }),
}, start => {
	test('knows in a group whether it was mentioned', async () => {
		const run = await start();
		const source = { type: 'group', groupId: 'C1', userId: 'Uann' };
		await line(run.net, { type: 'message', webhookEventId: 'e1', source, message: { id: '1', type: 'text', text: '@Volt go on', mention: { mentionees: [{ index: 0, length: 5, isSelf: true }] } } });
		await line(run.net, { type: 'message', webhookEventId: 'e2', source, message: { id: '2', type: 'text', text: 'lunch?' } });
		assert.deepStrictEqual(run.received.map(({ conversation, text, direct, mentioned, from }) => [conversation, text, direct, mentioned, from.name]), [['C1', 'go on', false, true, 'Ann'], ['C1', 'lunch?', false, false, 'Ann']]);
	});

	test('sends once, also when the answer to the first try was lost', async () => {
		let tries = 0;
		const run = await start(undefined, net => net.on('POST', /\/push$/, () => {
			if (!tries++) {
				throw new Error('lost');
			}
			return { status: 409 };
		}));
		assert.ok((await run.send('Uann', 'hi')).messageId);
		assert.strictEqual(new Set(run.net.to('POST', /\/push$/).map(call => call.headers['X-Line-Retry-Key'])).size, 1);
		assert.strictEqual(tries, 2);
	});

	test('puts choices under a short text of their own when the answer is long', async () => {
		const run = await start();
		const sent = await run.send('Uann', 'long '.repeat(60), { buttons: [{ label: 'Allow', action: 'a:1' }] });
		const [, second] = run.net.to('POST', /\/push$/).map(call => call.json.messages?.[0]);
		assert.deepStrictEqual([second.type, second.template?.actions], ['template', [{ type: 'postback', label: 'Allow', data: 'a:1' }]]);
		await line(run.net, { type: 'postback', webhookEventId: 'e3', postback: { data: 'a:1' } });
		assert.deepStrictEqual(run.acted.map(action => [action.action, action.messageId]), [['a:1', sent.messageId]]);
	});
});

// #endregion

// #region Google Chat

const CHAT = 'chat@system.gserviceaccount.com';
const googleValues: Record<string, string> = { serviceAccount: '', audience: '123456789012' };

const googleEvent = (event: object) => ({ type: 'MESSAGE', eventTime: '2026-01-01T00:00:00Z', space: { name: 'spaces/A1', spaceType: 'SPACE' }, user: { name: 'users/7', displayName: 'Ann', type: 'HUMAN' }, ...event });
const google = async (net: FakeNet, event: object, claims: object = {}) => net.call(googleEvent(event), await bearer(net, { iss: CHAT, aud: '123456789012', ...claims }));

suite('Volt channel: Google Chat setup', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	suiteSetup(async () => {
		googleValues.serviceAccount = JSON.stringify({ project_id: 'volt-chat', client_email: 'volt@volt-chat.iam.gserviceaccount.com', private_key: (await signer()).pem });
	});
	test('has every app once, each with its page in the docs', () => {
		assert.strictEqual(new Set(CHAT_APP_PROVIDERS.map(provider => provider.descriptor.kind)).size, 18);
		for (const { descriptor } of CHAT_APP_PROVIDERS) {
			assert.strictEqual(descriptor.docs, `/docs/tools/chat-apps/${descriptor.kind}`);
		}
	});
});

adapterSuite('Google Chat', {
	provider: googleChatChannelProvider,
	values: googleValues,
	account: 'volt-chat',
	conversation: 'spaces/A1',
	longest: 4000,
	length: utf8Length,
	serve: net => {
		net.on('POST', /oauth2\.googleapis\.com\/token$/, { json: { access_token: 'google-access', expires_in: 3600 } });
		net.on('GET', /\/v1\/spaces\?/, { json: {} });
		net.on('GET', /\/jwk\/|\/oauth2\/v3\/certs$/, async () => ({ json: { keys: [(await signer()).jwk] } }));
		net.on('POST', /\/spaces\/A1\/messages\?/, () => ({ json: { name: `spaces/A1/messages/${nextId()}` } }));
		net.on('PATCH', /\/spaces\/A1\/messages\//, {});
	},
	write: (net, { id, text, own }) => accepted(google(net, { message: { name: `spaces/A1/messages/${id}`, text: `@Volt ${text}`, argumentText: ` ${text}`, sender: { name: own ? 'users/99' : 'users/7', displayName: 'Ann', type: own ? 'BOT' : 'HUMAN' }, thread: { name: 'spaces/A1/threads/T1' } } })),
	sent: net => net.to('POST', /\/messages\?/).map(call => str(call.json.text)),
	edited: net => net.to('PATCH', /\/messages\//).map(call => str(call.json.text)),
	escapes: ['**a** <users/all>', '*a* <​users/all>'],
	refuse: net => net.on('POST', /\/token$/, { status: 400, json: { error: 'invalid_grant' } }),
}, start => {
	const message = { message: { name: 'spaces/A1/messages/1', text: 'hi', sender: { name: 'users/7', type: 'HUMAN' } } };

	test('takes only what Google Chat signed for this project', async () => {
		const run = await start();
		assert.deepStrictEqual([
			await run.net.call(googleEvent(message), {}),
			await google(run.net, message, { aud: '999' }),
			await google(run.net, message, { iss: 'https://accounts.google.com' }),
			await google(run.net, message, { exp: 1 }),
		], [401, 401, 401, 401]);
		assert.strictEqual(run.received.length, 0);
	});

	test('with the address as audience, takes only the Chat account', async () => {
		const run = await start({ ...googleValues, audience: 'https://relay.example/hook' });
		const claims = { iss: 'https://accounts.google.com', aud: 'https://relay.example/hook', email_verified: true };
		assert.strictEqual(await google(run.net, message, { ...claims, email: 'eve@evil.example' }), 401);
		assert.strictEqual(await google(run.net, message, { ...claims, email: CHAT }), 200);
		assert.strictEqual(run.received.length, 1);
	});

	test('answers in the thread with buttons, and reports which was pressed', async () => {
		const run = await start();
		await run.send('spaces/A1', 'Run it?', { thread: 'spaces/A1/threads/T1', buttons: [{ label: 'Allow', action: 'a:1' }] });
		const { json, url, headers } = run.net.to('POST', /\/messages\?/)[0];
		assert.ok(url.includes('messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD') && headers.Authorization === 'Bearer google-access');
		const action = json.cardsV2?.[0]?.card?.sections?.[0]?.widgets?.[0]?.buttonList?.buttons?.[0]?.onClick?.action;
		assert.deepStrictEqual([json.thread, action?.parameters], [{ name: 'spaces/A1/threads/T1' }, [{ key: 'action', value: 'a:1' }]]);
		await google(run.net, { type: 'CARD_CLICKED', message: { name: 'spaces/A1/messages/5', thread: { name: 'spaces/A1/threads/T1' }, sender: { type: 'BOT' } }, action: { actionMethodName: 'choose', parameters: action.parameters } });
		assert.deepStrictEqual(run.acted.map(({ action, messageId, thread, from }) => [action, messageId, thread, from.id]), [['a:1', 'spaces/A1/messages/5', 'spaces/A1/threads/T1', 'users/7']]);
	});
});

// #endregion

// #region Microsoft Teams

const APP = '11111111-2222-3333-4444-555555555555';
const TENANT = '99999999-2222-3333-4444-555555555555';
const SERVICE = 'https://smba.trafficmanager.net/emea/';

const teamsActivity = (activity: object) => ({
	type: 'message', channelId: 'msteams', serviceUrl: SERVICE, timestamp: '2026-01-01T00:00:00Z', from: { id: '29:ann', name: 'Ann', aadObjectId: 'ann-id' }, recipient: { id: `28:${APP}`, name: 'Volt' },
	conversation: { id: '19:team@thread.tacv2;messageid=100', conversationType: 'channel', tenantId: TENANT }, entities: [{ type: 'mention', mentioned: { id: `28:${APP}` }, text: '<at>Volt</at>' }], ...activity,
});
const teams = async (net: FakeNet, activity: object, claims: object = {}) => net.call(teamsActivity(activity), await bearer(net, { iss: 'https://api.botframework.com', aud: APP, serviceurl: SERVICE, ...claims }));

adapterSuite('Microsoft Teams', {
	provider: teamsChannelProvider,
	values: { appId: APP, tenantId: TENANT, secret: 'teams-secret' },
	account: APP,
	conversation: '19:team@thread.tacv2',
	longest: 20_000,
	length: utf8Length,
	serve: net => {
		net.on('POST', new RegExp(`login\\.microsoftonline\\.com/${TENANT}/oauth2/v2\\.0/token$`), { json: { access_token: 'teams-access', expires_in: 3600 } });
		net.on('GET', /login\.botframework\.com\/v1\/\.well-known\/keys$/, async () => ({ json: { keys: [(await signer()).jwk] } }));
		net.on('POST', /\/activities$/, () => ({ status: 201, json: { id: nextId() } }));
		net.on('PUT', /\/activities\//, {});
	},
	write: (net, { id, text, own }) => accepted(teams(net, { id, text: `<at>Volt</at> ${text}`, ...(own ? { from: { id: `28:${APP}` } } : {}) })),
	sent: net => net.to('POST', /\/activities$/).map(call => str(call.json.text).replace(/<br>/g, '\n')),
	edited: net => net.to('PUT', /\/activities\//).map(call => str(call.json.text)),
	escapes: ['**a** <at>all</at> &', '<strong>a</strong> &lt;at&gt;all&lt;/at&gt; &amp;'],
	refuse: net => net.on('POST', /\/token$/, { status: 401, json: { error: 'invalid_client' } }),
}, start => {
	test('takes only what Microsoft signed for this bot, this service and this organization', async () => {
		const run = await start();
		const message = { id: '1', text: 'hi' };
		assert.deepStrictEqual([
			await run.net.call(teamsActivity(message), {}),
			await teams(run.net, message, { aud: TENANT }),
			await teams(run.net, message, { serviceurl: 'https://smba.trafficmanager.net/amer/' }),
			await teams(run.net, { ...message, serviceUrl: 'https://evil.example/' }),
		], [401, 401, 401, 401]);
		// Signed, but not to be listened to.
		await teams(run.net, { ...message, conversation: { id: '19:x', conversationType: 'personal', tenantId: APP } });
		await teams(run.net, { ...message, serviceUrl: 'https://evil.example/' }, { serviceurl: 'https://evil.example/' });
		assert.strictEqual(run.received.length, 0);
	});

	test('answers in the thread, at the address the message came from', async () => {
		const run = await start();
		await teams(run.net, { id: '1', text: '<at>Volt</at> ask <at>Bo</at> a &lt; b' });
		const [{ conversation, thread, text, from }] = run.received;
		assert.deepStrictEqual([conversation, thread, text, from.id], ['19:team@thread.tacv2', '100', 'ask @Bo a < b', 'ann-id']);
		const sent = await run.send(conversation, 'Run it?', { thread, buttons: [{ label: 'Allow', action: 'a:1' }] });
		const { url, json } = run.net.to('POST', /\/activities$/)[0];
		assert.strictEqual(url, `https://smba.trafficmanager.net/emea/v3/conversations/${encodeURIComponent('19:team@thread.tacv2;messageid=100')}/activities`);
		assert.deepStrictEqual(json.attachments?.[0]?.content?.actions, [{ type: 'Action.Submit', title: 'Allow', data: { volt: 'a:1' } }]);
		await teams(run.net, { id: '2', text: undefined, entities: [], value: { volt: 'a:1' }, replyToId: sent.messageId });
		assert.deepStrictEqual(run.acted.map(action => [action.action, action.messageId, action.from.id]), [['a:1', sent.messageId, 'ann-id']]);
	});
});

// #endregion
