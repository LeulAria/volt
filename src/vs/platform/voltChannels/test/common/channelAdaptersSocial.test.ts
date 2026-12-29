/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseJson, str } from '../../common/channelKit.js';
import { blueskyChannelProvider } from '../../common/channels/bluesky.js';
import { iMessageChannelProvider } from '../../common/channels/imessage.js';
import { mastodonChannelProvider } from '../../common/channels/mastodon.js';
import { signalChannelProvider } from '../../common/channels/signal.js';
import { adapterSuite, ChannelRun, FakeNet, settle, until } from './channelAdapterKit.js';

let ids = 0;
const nextId = () => String(++ids + 5000);
const written = (text: string) => text.replace(/^@ann@example\.social /, '');
const mention = (id: string, text: string, more: object = {}) => ({
	id: `n${id}`, type: 'mention', status: { id, content: `<p><span>@<b>volt</b></span> ${text}</p>`, visibility: 'direct', created_at: '2026-01-01T00:00:00Z', account: { id: '7', acct: 'ann@example.social', display_name: 'Ann' }, ...more },
});

adapterSuite('Mastodon', {
	provider: mastodonChannelProvider,
	values: { server: 'https://example.social', token: 'mastodon-secret' },
	account: 'volt',
	conversation: 'ann@example.social',
	longest: 500,
	serve: net => {
		net.on('GET', /verify_credentials$/, { json: { id: '99', username: 'volt' } });
		net.on('GET', /\/api\/v2\/instance$/, { json: { configuration: { urls: { streaming: 'wss://stream.example.social' }, statuses: { max_characters: 500 } } } });
		net.on('GET', /\/notifications\?/, { json: [] });
		net.on('POST', /\/statuses$/, () => ({ json: { id: nextId() } }));
		net.on('PUT', /\/statuses\//, {});
	},
	write: (net, { id, text, own }) => net.socketNow.receive({ stream: ['user:notification'], event: 'notification', payload: JSON.stringify(mention(id, text, own ? { account: { id: '99', acct: 'volt' } } : {})) }),
	sent: net => net.to('POST', /\/statuses$/).map(call => written(str(call.json.status))),
	edited: net => net.to('PUT', /\/statuses\//).map(call => written(str(call.json.status))),
	escapes: ['**hi** @bob@example.social', 'hi @​bob@​example.social'],
	drop: net => net.socketNow.close(1006),
	refuse: net => net.on('GET', /verify_credentials$/, { status: 401 }),
}, start => {
	test('answers a public question privately, below the newest post of the conversation', async () => {
		const run = await start();
		run.net.socketNow.receive({ event: 'notification', payload: JSON.stringify(mention('1', 'go', { visibility: 'public' })) });
		run.net.socketNow.receive({ event: 'notification', payload: JSON.stringify(mention('2', 'more', { in_reply_to_id: '1' })) });
		await until('two messages', () => run.received.length === 2);
		assert.deepStrictEqual(run.received.map(message => [message.thread, message.direct]), [['1', false], ['1', true]]);
		await run.send('ann@example.social', 'done', { thread: '1' });
		const [call] = run.net.to('POST', /\/statuses$/);
		assert.deepStrictEqual([call.json.visibility, call.json.in_reply_to_id, !!call.headers['Idempotency-Key']], ['direct', '2', true]);
	});

	test('reads what came while it was away, and nothing from before the first start', async () => {
		const run = await start(undefined, net => net.on('GET', /\/notifications\?/, call => ({ json: call.url.includes('since_id=') ? [mention('4', 'missed')] : [mention('3', 'old')] })));
		await until('a message', () => run.received.length === 1);
		assert.deepStrictEqual(run.received.map(message => message.text), ['missed']);
	});
});

const session = { did: 'did:plc:bot', accessJwt: 'access-1', refreshJwt: 'refresh-1', didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example' }] } };

adapterSuite('Bluesky', {
	provider: blueskyChannelProvider,
	values: { handle: 'volt.example', password: 'bluesky-secret', service: 'https://bsky.social' },
	account: 'volt.example',
	conversation: 'convo1',
	longest: 1000,
	serve: net => {
		net.stored.set('cursor', 'c0');
		net.on('POST', /createSession$/, { json: session });
		net.on('GET', /getLog\?/, call => net.poll(call));
		net.on('GET', /getConvo\?/, { json: { convo: { members: [{ did: 'did:plc:bot', handle: 'volt.example' }, { did: 'did:plc:ann', handle: 'ann.example' }] } } });
		net.on('POST', /sendMessage$/, () => ({ json: { id: nextId() } }));
		net.push({ logs: [], cursor: 'c1' });
	},
	write: async (net, { id, text, own }) => {
		net.push({ cursor: `c${id}`, logs: [{ $type: 'chat.bsky.convo.defs#logCreateMessage', convoId: 'convo1', message: { id, text, sender: { did: own ? 'did:plc:bot' : 'did:plc:ann' }, sentAt: '2026-01-01T00:00:00Z' } }] });
		await net.advance(3000);
	},
	sent: net => net.to('POST', /sendMessage$/).map(call => str(call.json.message?.text)),
	escapes: ['**é** [docs](https://a.example/x)', 'é docs (https://a.example/x)'],
	drop: net => {
		net.push({ error: 'InternalServerError' }, 400);
		net.push({ logs: [], cursor: 'c2' });
		void net.advance(3000);
	},
	refuse: net => net.on('POST', /createSession$/, { status: 401, json: { error: 'AuthenticationRequired' } }),
}, start => {
	test('links by bytes, through the account\'s own server', async () => {
		const run = await start();
		await run.send('convo1', 'é https://a.example/x.');
		const [call] = run.net.to('POST', /sendMessage$/);
		assert.deepStrictEqual(call.json.message?.facets?.[0]?.index, { byteStart: 3, byteEnd: 22 });
		assert.ok(call.url.startsWith('https://pds.example/') && call.headers['atproto-proxy']);
	});

	test('renews an ended session once, and keeps it in the secret store', async () => {
		const run = await start();
		run.net.on('POST', /sendMessage$/, call => call.headers.Authorization === 'Bearer access-2' ? { json: { id: 'm' } } : { status: 400, json: { error: 'ExpiredToken' } });
		run.net.on('POST', /refreshSession$/, { json: { ...session, accessJwt: 'access-2', refreshJwt: 'refresh-2' } });
		await Promise.all([run.send('convo1', 'a'), run.send('convo2', 'b')]);
		assert.deepStrictEqual([run.net.to('POST', /refreshSession$/).length, parseJson(run.net.kept.get('session'))?.refresh], [1, 'refresh-2']);
		assert.ok(![...run.net.stored.values()].join().includes('access'));
	});

	test('says which box to check when the password cannot read messages', async () => {
		const run = await start();
		run.net.push({ error: 'InvalidToken', message: 'Bad token scope' }, 400);
		await run.net.advance(3000);
		await until('an error', () => run.channel.state.kind === 'error');
		assert.ok(JSON.stringify(run.channel.state).includes('Allow access to your direct messages'));
	});
});

const signalSent = (net: FakeNet) => net.streams.flatMap(stream => stream.lines).map(line => parseJson(line)).filter(call => call?.method === 'send').map(call => call!.params);

adapterSuite('Signal', {
	provider: signalChannelProvider,
	values: { account: '+1 555 1234567', address: '127.0.0.1:7583' },
	account: '+15551234567',
	conversation: 'user:u-ann',
	longest: 2000,
	serve: net => net.onStream = stream => stream.answer = line => {
		const call = parseJson(line);
		const result = call?.method === 'send' ? { timestamp: Number(nextId()) } : [{ recipient: '+15551234567', uuid: 'u-bot' }];
		stream.receive(`${JSON.stringify({ jsonrpc: '2.0', id: call?.id, result })}\n`);
	},
	write: (net, { id, text, own }) => net.streamNow.receive(`${JSON.stringify({ jsonrpc: '2.0', method: 'receive', params: { account: '+15551234567', envelope: { sourceUuid: own ? 'u-bot' : 'u-ann', sourceName: 'Ann', dataMessage: { timestamp: Number(id), message: text } } } })}\n`),
	sent: net => signalSent(net).map(params => str(params.message)),
	escapes: ['**é** a `b*c`', 'é a b*c'],
	drop: net => net.streamNow.close(),
	refuse: net => net.onStream = stream => stream.answer = line => stream.receive(`${JSON.stringify({ id: parseJson(line)?.id, error: { code: -1, message: 'User is not registered' } })}\n`),
}, start => {
	test('writes styles as ranges, and answers in the group it was mentioned in', async () => {
		const run = await start();
		run.net.streamNow.receive(`${JSON.stringify({ method: 'receive', params: { envelope: { sourceUuid: 'u-ann', dataMessage: { timestamp: 5, message: '￼ go', groupInfo: { groupId: 'g==' }, mentions: [{ uuid: 'u-bot', start: 0, length: 1 }] } } } })}\n`);
		await until('a message', () => run.received.length === 1);
		assert.deepStrictEqual([run.received[0].conversation, run.received[0].text, run.received[0].mentioned, run.received[0].direct], ['group:g==', 'go', true, false]);
		await run.send('group:g==', 'a **bold** `x`');
		assert.deepStrictEqual([signalSent(run.net)[0].groupId, signalSent(run.net)[0].textStyle], ['g==', ['2:4:BOLD', '7:1:MONOSPACE']]);
	});

	test('talks to this computer only', async () => {
		await assert.rejects(start({ account: '+15551234567', address: 'signal.example:7583' }), /must be on this computer/);
	});
});

suite('Volt channel: iMessage', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('is listed with the reason it cannot connect', async () => {
		const net = new FakeNet();
		const run = new ChannelRun(iMessageChannelProvider, {}, net);
		run.channel.start();
		await settle();
		assert.deepStrictEqual([run.channel.state.kind, !!iMessageChannelProvider.descriptor.unavailable, iMessageChannelProvider.descriptor.fields.length], ['error', true, 0]);
		run.dispose();
		net.dispose();
	});
});
