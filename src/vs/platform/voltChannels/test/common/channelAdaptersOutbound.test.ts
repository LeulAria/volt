/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { parseJson, str, utf8Length } from '../../common/channelKit.js';
import { discordChannelProvider } from '../../common/channels/discord.js';
import { ircChannelProvider } from '../../common/channels/irc.js';
import { matrixChannelProvider } from '../../common/channels/matrix.js';
import { mattermostChannelProvider } from '../../common/channels/mattermost.js';
import { ntfyChannelProvider } from '../../common/channels/ntfy.js';
import { rocketChatChannelProvider } from '../../common/channels/rocketchat.js';
import { twitchChannelProvider } from '../../common/channels/twitch.js';
import { zulipChannelProvider } from '../../common/channels/zulip.js';
import { adapterSuite, FakeNet, settle, until } from './channelAdapterKit.js';

const MUTED = '@\u200B';
let ids = 0;
const nextId = () => String(++ids + 5000);

function discordMessage(net: FakeNet, data: object): void {
	net.socketNow.receive({ op: 0, t: 'MESSAGE_CREATE', s: 5, d: { type: 0, channel_id: '10', guild_id: '1', author: { id: '7', username: 'ann' }, mentions: [{ id: '99' }], timestamp: '2026-01-01T00:00:00Z', ...data } });
}

adapterSuite('Discord', {
	provider: discordChannelProvider,
	values: { token: 'discord-secret' },
	account: 'volt',
	conversation: '10',
	longest: 2000,
	serve: net => {
		net.on('GET', /\/gateway\/bot$/, { json: { url: 'wss://gateway.discord.gg' } });
		net.on('POST', /\/channels\/\w+\/messages$/, () => ({ json: { id: nextId() } }));
		net.on('POST', /\/threads$/, { json: { id: '1' } });
		net.on('PATCH', /\/messages\//, {});
		net.on('POST', /\/callback$/, { status: 204 });
		net.onSocket = socket => {
			socket.answer = data => {
				const op = parseJson(data)?.op;
				if (Number(op) === 2) {
					socket.receive({ op: 0, t: 'READY', s: 1, d: { session_id: 's1', resume_gateway_url: 'wss://resume.discord.gg', user: { id: '99', username: 'volt' } } });
					socket.receive({ op: 0, t: 'GUILD_CREATE', s: 2, d: { channels: [{ id: '10', type: 0 }], threads: [{ id: '11', type: 11, parent_id: '10' }] } });
				} else if (Number(op) === 6) {
					socket.receive({ op: 0, t: 'RESUMED', s: 6, d: {} });
				}
			};
			setTimeout(() => socket.receive({ op: 10, d: { heartbeat_interval: 41250 } }), 0);
		};
	},
	write: (net, { id, text, own }) => discordMessage(net, { id, content: `<@99> ${text}`, ...(own ? { author: { id: '99', username: 'volt', bot: true } } : {}) }),
	sent: net => net.to('POST', /\/messages$/).map(call => str(call.json.content)),
	edited: net => net.to('PATCH', /\/messages\//).map(call => str(call.json.content)),
	escapes: ['hi @everyone', 'hi @everyone'],
	drop: net => net.socketNow.close(1006),
	refuse: net => net.on('GET', /\/gateway\/bot$/, { status: 401, json: { code: 0 } }),
}, start => {
	test('opens a thread for a mention, and lets no text notify anyone', async () => {
		const run = await start();
		await run.send('10', 'answer @everyone', { thread: '9001', buttons: [{ label: 'Allow', action: 'a:1' }] });
		assert.strictEqual(run.net.to('POST', /messages\/9001\/threads$/).length, 1);
		const [call] = run.net.to('POST', /channels\/9001\/messages$/);
		assert.deepStrictEqual([call.json.allowed_mentions, call.json.components?.[0]?.components?.[0]?.custom_id], [{ parse: [] }, 'a:1']);
		run.net.socketNow.receive({ op: 0, t: 'INTERACTION_CREATE', s: 7, d: { id: 'i1', token: 'tok', type: 3, channel_id: '11', guild_id: '1', message: { id: '55' }, member: { user: { id: '7', username: 'ann' } }, data: { custom_id: 'a:1' } } });
		await until('a press', () => run.acted.length === 1);
		assert.deepStrictEqual(run.acted, [{ id: 'i1', conversation: '10', thread: '11', messageId: '55', from: { id: '7', name: 'ann', isBot: false }, action: 'a:1' }]);
		assert.strictEqual(run.net.to('POST', /interactions\/i1\/tok\/callback$/).length, 1);
	});

	test('resumes its session, and says what to turn on when an intent is missing', async () => {
		const run = await start();
		run.net.socketNow.close(1006);
		await run.net.advance(60_000);
		await until('a resume', () => run.net.socketNow.sent.some(data => Number(parseJson(data)?.op) === 6));
		run.net.socketNow.close(4014);
		await until('an error', () => run.channel.state.kind === 'error');
		assert.ok(run.channel.state.kind === 'error' && run.channel.state.message.includes('Message Content Intent'));
	});
});

adapterSuite('Matrix', {
	provider: matrixChannelProvider,
	values: { server: 'https://matrix.example', token: 'matrix-secret' },
	account: '@volt:example',
	conversation: '!room:example',
	longest: 12_000,
	length: utf8Length,
	serve: net => {
		net.on('GET', /account\/whoami$/, { json: { user_id: '@volt:example' } });
		net.on('GET', /displayname$/, { json: { displayname: 'Volt' } });
		net.on('GET', /\/sync\?/, call => call.url.includes('since=') ? net.poll(call) : { json: { next_batch: 's0' } });
		net.on('PUT', /\/send\/m\.room\.message\//, () => ({ json: { event_id: `$${nextId()}` } }));
	},
	write: (net, { id, text, own }) => net.push({
		next_batch: `s${id}`, rooms: { join: { '!room:example': { summary: { 'm.joined_member_count': 2 }, timeline: { events: [{ type: 'm.room.message', event_id: `$${id}`, sender: own ? '@volt:example' : '@ann:example', origin_server_ts: 5, content: { msgtype: 'm.text', body: text } }] } } } },
	}),
	sent: net => net.to('PUT', /\/send\//).filter(call => !call.json['m.new_content']).map(call => str(call.json.formatted_body).replace(/<br>/g, '\n')),
	edited: net => net.to('PUT', /\/send\//).filter(call => call.json['m.new_content']).map(call => str(call.json['m.new_content'].formatted_body)),
	escapes: ['**a** <b> & `x<y`', '<strong>a</strong> &lt;b&gt; &amp; <code>x&lt;y</code>'],
	drop: net => net.push({}),
	refuse: net => net.on('GET', /account\/whoami$/, { status: 401, json: { errcode: 'M_UNKNOWN_TOKEN' } }),
}, start => {
	test('says once in a room that it cannot read encrypted messages', async () => {
		const run = await start();
		for (const batch of ['a', 'b']) {
			run.net.push({ next_batch: batch, rooms: { join: { '!x:example': { timeline: { events: [{ type: 'm.room.encrypted', event_id: `$${batch}`, sender: '@ann:example' }] } } } } });
			await settle(8);
		}
		assert.strictEqual(run.net.to('PUT', /\/send\//).length, 1);
		assert.strictEqual(run.net.stored.get('since'), 'b');
	});

	test('answers in the thread', async () => {
		const run = await start();
		await run.send('!room:example', 'answer', { thread: '$root' });
		const relation = run.net.to('PUT', /\/send\//)[0].json['m.relates_to'];
		assert.deepStrictEqual([relation.rel_type, relation.event_id], ['m.thread', '$root']);
	});
});

adapterSuite('Mattermost', {
	provider: mattermostChannelProvider,
	values: { server: 'https://chat.example', token: 'mattermost-secret' },
	account: 'volt',
	conversation: 'c1',
	longest: 4000,
	serve: net => {
		net.on('GET', /\/users\/me$/, { json: { id: 'me', username: 'volt' } });
		net.on('POST', /\/posts$/, () => ({ status: 201, json: { id: nextId() } }));
		net.on('PUT', /\/patch$/, {});
		net.onSocket = socket => socket.answer = data => {
			if (data.includes('authentication_challenge')) {
				socket.receive({ status: 'OK', seq_reply: 1 });
				socket.receive({ event: 'hello', data: {} });
			}
		};
	},
	write: (net, { id, text, own }) => net.socketNow.receive({ event: 'posted', data: { channel_type: 'O', sender_name: '@ann', mentions: '["me"]', post: JSON.stringify({ id, user_id: own ? 'me' : 'u1', channel_id: 'c1', root_id: '', message: `@volt ${text}`, create_at: 5 }) } }),
	sent: net => net.to('POST', /\/posts$/).map(call => str(call.json.message)),
	edited: net => net.to('PUT', /\/patch$/).map(call => str(call.json.message)),
	escapes: ['hi @all', `hi ${MUTED}all`],
	drop: net => net.socketNow.close(1006),
	refuse: net => net.on('GET', /\/users\/me$/, { status: 401 }),
}, start => {
	test('takes a number as the choice it stands for', async () => {
		const run = await start();
		const sent = await run.send('c1', 'Run it?', { thread: 'root', buttons: [{ label: 'Allow', action: 'yes' }, { label: 'Deny', action: 'no' }] });
		assert.strictEqual(run.net.to('POST', /\/posts$/)[0].json.message, 'Run it?\n\nReply with a number:\n1. Allow\n2. Deny');
		run.net.socketNow.receive({ event: 'posted', data: { channel_type: 'O', sender_name: '@ann', post: JSON.stringify({ id: 'n1', user_id: 'u1', channel_id: 'c1', root_id: 'root', message: '2', create_at: 5 }) } });
		await until('a choice', () => run.acted.length === 1);
		assert.deepStrictEqual([run.acted[0].action, run.acted[0].messageId, run.received.length], ['no', sent.messageId, 0]);
	});

	test('waits when the server asks to slow down', async () => {
		const run = await start();
		let first = true;
		run.net.on('POST', /\/posts$/, () => {
			const reply = first ? { status: 429, headers: { 'retry-after': '2' } } : { json: { id: 'p1' } };
			first = false;
			return reply;
		});
		assert.strictEqual((await run.send('c1', 'hi')).messageId, 'p1');
		assert.strictEqual(run.net.to('POST', /\/posts$/).length, 2);
	});
});

adapterSuite('Zulip', {
	provider: zulipChannelProvider,
	values: { server: 'https://org.zulip.example', email: 'volt-bot@org.zulip.example', key: 'zulip-secret' },
	account: 'Volt',
	conversation: '3',
	longest: 9000,
	serve: net => {
		net.on('GET', /\/users\/me$/, { json: { user_id: 99, full_name: 'Volt' } });
		net.on('GET', /\/users\/\d+$/, { json: { user: { is_bot: false } } });
		net.on('POST', /\/register$/, { json: { queue_id: 'q', last_event_id: -1 } });
		net.on('GET', /\/events\?/, call => net.poll(call));
		net.on('POST', /\/messages$/, () => ({ json: { id: Number(nextId()) } }));
		net.on('PATCH', /\/messages\/\d+$/, {});
	},
	write: (net, { id, text, own }) => net.push({ events: [{ id: ++ids, type: 'message', flags: ['mentioned'], message: { id: Number(id), type: 'stream', stream_id: 3, subject: 'Fix', sender_id: own ? 99 : 7, sender_full_name: 'Ann', content: `@**Volt** ${text}`, timestamp: 5 } }] }),
	sent: net => net.to('POST', /\/messages$/).map(call => call.form.get('content') ?? ''),
	edited: net => net.to('PATCH', /\/messages\//).map(call => call.form.get('content') ?? ''),
	escapes: ['hi @**all**', `hi ${MUTED}**all**`],
	drop: net => net.push({ code: 'BAD_EVENT_QUEUE_ID' }, 400),
	refuse: net => net.on('GET', /\/users\/me$/, { status: 401 }),
}, start => {
	test('keeps a topic as the thread', async () => {
		const run = await start();
		run.net.push({ events: [{ id: 1, type: 'message', flags: ['mentioned'], message: { id: 1, type: 'stream', stream_id: 3, subject: 'Fix', sender_id: 7, content: 'go', timestamp: 5 } }] });
		await until('a message', () => run.received.length === 1);
		assert.deepStrictEqual([run.received[0].conversation, run.received[0].thread], ['3', 'Fix']);
		await run.send('3', 'done', { thread: 'Fix' });
		assert.strictEqual(run.net.to('POST', /\/messages$/)[0].form.get('topic'), 'Fix');
	});
});

adapterSuite('Rocket.Chat', {
	provider: rocketChatChannelProvider,
	values: { server: 'https://rocket.example', userId: 'me', token: 'rocket-secret' },
	account: 'volt',
	conversation: 'r1',
	longest: 5000,
	serve: net => {
		net.on('GET', /\/me$/, { json: { _id: 'me', username: 'volt' } });
		net.on('POST', /chat\.postMessage$/, () => ({ json: { message: { _id: nextId() } } }));
		net.on('POST', /chat\.update$/, {});
		net.onSocket = socket => socket.answer = data => {
			const frame = parseJson(data);
			const answers: Record<string, object> = { connect: { msg: 'connected' }, method: { msg: 'result', id: 'login', result: {} }, sub: { msg: 'ready', subs: ['messages'] } };
			if (answers[str(frame?.msg)]) {
				socket.receive(answers[str(frame?.msg)]);
			}
		};
	},
	write: (net, { id, text, own }) => net.socketNow.receive({ msg: 'changed', collection: 'stream-room-messages', fields: { args: [{ _id: id, rid: 'r1', msg: `@volt ${text}`, u: { _id: own ? 'me' : 'u1', username: 'ann' }, mentions: [{ _id: 'me' }], ts: { $date: 5 } }, { roomType: 'c' }] } }),
	sent: net => net.to('POST', /chat\.postMessage$/).map(call => str(call.json.text)),
	edited: net => net.to('POST', /chat\.update$/).map(call => str(call.json.text)),
	escapes: ['hi @here', `hi ${MUTED}here`],
	drop: net => net.socketNow.close(1006),
	refuse: net => net.on('GET', /\/me$/, { status: 401 }),
});

const ircLines = (net: FakeNet) => net.streams.flatMap(stream => stream.lines).filter(line => line.startsWith('PRIVMSG '));

adapterSuite('IRC', {
	provider: ircChannelProvider,
	values: { server: 'irc.example', nick: 'volt', password: 'irc-secret', channels: '#team' },
	account: 'volt',
	conversation: '#team',
	longest: 380,
	length: utf8Length,
	serve: net => net.onStream = stream => {
		stream.answer = line => {
			if (line.startsWith('CAP LS')) {
				stream.receive(':s CAP * LS * :multi-prefix\r\n:s CAP * LS :sasl=PLAIN message-tags account-tag server-time\r\n');
			} else if (line.startsWith('CAP REQ')) {
				stream.receive(':s CAP * ACK :sasl message-tags\r\n');
			} else if (line === 'AUTHENTICATE PLAIN') {
				stream.receive('AUTHENTICATE +\r\n');
			} else if (line.startsWith('AUTHENTICATE ')) {
				stream.receive(':s 903 volt :ok\r\n');
			} else if (line === 'CAP END') {
				stream.receive(':s 001 volt :Welcome\r\n');
			}
		};
	},
	write: (net, { id, text, own }) => net.streamNow.receive(`@msgid=${id};account=ann;time=2026-01-01T00:00:00Z :${own ? 'volt' : 'ann'}!a@h PRIVMSG #team :volt: ${text}\r\n`),
	sent: net => ircLines(net).map(line => line.replace(/^PRIVMSG \S+ :/, '')),
	escapes: ['**a**\x01 b', '\x02a\x02 b'],
	drop: net => net.streamNow.close(),
	refuse: net => {
		const serve = net.onStream!;
		net.onStream = stream => {
			serve(stream);
			const answer = stream.answer!;
			stream.answer = line => /^AUTHENTICATE (?!PLAIN)/.test(line) ? stream.receive(':s 904 volt :failed\r\n') : answer(line);
		};
	},
}, start => {
	test('joins its channels over TLS and logs in with the account', async () => {
		const run = await start();
		const { host, port, tls, lines } = run.net.streamNow;
		assert.deepStrictEqual([host, port, tls], ['irc.example', 6697, true]);
		assert.ok(lines.includes(`AUTHENTICATE ${Buffer.from('\0volt\0irc-secret').toString('base64')}`) && lines.includes('JOIN #team'));
	});

	test('does not listen to someone without an account, and a text cannot start a command', async () => {
		const run = await start();
		run.net.streamNow.receive(':bob!b@h PRIVMSG #team :volt: hello\r\n:bob!b@h PRIVMSG #team :volt: hello\r\n');
		await settle();
		assert.deepStrictEqual([run.received.length, run.net.streamNow.lines.filter(line => line.startsWith('NOTICE bob ')).length], [0, 1]);
		await run.send('#team', 'one\rQUIT\n\ntwo');
		assert.deepStrictEqual(ircLines(run.net), ['PRIVMSG #team :one', 'PRIVMSG #team :QUIT', 'PRIVMSG #team :two']);
		await assert.rejects(run.send('#team\r\nQUIT', 'x'));
	});
});

const twitchSent = (net: FakeNet) => net.sockets.flatMap(socket => socket.sent).filter(line => line.includes('PRIVMSG '));

adapterSuite('Twitch', {
	provider: twitchChannelProvider,
	values: { channels: 'my_channel', token: 'twitch-secret', refreshToken: 'refresh-secret', clientId: 'client' },
	account: 'voltbot',
	conversation: '#my_channel',
	longest: 480,
	serve: net => {
		net.on('GET', /\/validate$/, { json: { login: 'voltbot', user_id: '99', scopes: ['chat:read', 'chat:edit'] } });
		net.onSocket = socket => socket.answer = data => {
			if (data.startsWith('NICK')) {
				socket.receive(':tmi.twitch.tv 001 voltbot :Welcome\r\n');
			}
		};
	},
	write: (net, { id, text, own }) => net.socketNow.receive(`@id=${id};user-id=${own ? '99' : '7'};display-name=Ann;tmi-sent-ts=5 :ann!ann@ann PRIVMSG #my_channel :@voltbot ${text}\r\n`),
	sent: net => twitchSent(net).map(line => line.replace(/^.*?PRIVMSG \S+ :/, '')),
	escapes: ['/ban ann\r\nPRIVMSG #x :y', '\u200B/ban ann PRIVMSG #x :y'],
	drop: net => net.socketNow.close(1006),
	refuse: net => {
		net.on('GET', /\/validate$/, { status: 401 });
		net.on('POST', /\/token$/, { status: 400 });
	},
}, start => {
	test('renews the token and keeps the new one in the secret store', async () => {
		const run = await start(undefined, net => {
			net.on('GET', /\/validate$/, call => call.headers.Authorization === 'OAuth fresh' ? { json: { login: 'voltbot', user_id: '99', scopes: ['chat:read', 'chat:edit'] } } : { status: 401 });
			net.on('POST', /\/token$/, { json: { access_token: 'fresh', refresh_token: 'next' } });
		});
		assert.ok(run.net.socketNow.sent.includes('PASS oauth:fresh'));
		assert.deepStrictEqual([parseJson(run.net.kept.get('tokens'))?.refresh, run.net.stored.size], ['next', 0]);
	});

	test('answers in the reply thread', async () => {
		const run = await start();
		run.net.socketNow.receive('@id=m2;user-id=7;display-name=Ann;reply-thread-parent-msg-id=m1;reply-parent-user-id=99;reply-parent-display-name=VoltBot :ann!a@a PRIVMSG #my_channel :@VoltBot go on\r\n');
		await until('a message', () => run.received.length === 1);
		assert.deepStrictEqual([run.received[0].thread, run.received[0].text, run.received[0].mentioned], ['m1', 'go on', true]);
		await run.send('#my_channel', 'ok', { thread: 'm1' });
		assert.deepStrictEqual(twitchSent(run.net), ['@reply-parent-msg-id=m1 PRIVMSG #my_channel :ok']);
	});
});

adapterSuite('ntfy', {
	provider: ntfyChannelProvider,
	values: { server: 'https://ntfy.sh', topic: 'long-secret-topic' },
	account: 'ntfy.sh',
	conversation: 'topic',
	longest: 4096,
	length: utf8Length,
	serve: net => {
		net.on('GET', /\/auth$/, { json: { success: true } });
		net.on('POST', /ntfy\.sh$/, () => ({ json: { id: nextId() } }));
		net.onSocket = socket => setTimeout(() => socket.receive({ event: 'open' }), 0);
	},
	write: (net, { id, text, own }) => net.socketNow.receive({ event: 'message', id, message: text, time: 5, ...(own ? { tags: ['volt'] } : {}) }),
	sent: net => net.to('POST', /ntfy\.sh$/).map(call => str(call.json.message)),
	escapes: ['**a** `b`', '**a** `b`'],
	drop: net => net.socketNow.close(1006),
	refuse: net => net.on('GET', /\/auth$/, { status: 403 }),
}, start => {
	test('never shows the topic or takes it for a person, and picks up where it stopped', async () => {
		const run = await start();
		run.net.socketNow.receive({ event: 'message', id: 'last', message: 'hi', time: 5 });
		await until('a message', () => run.received.length === 1);
		assert.ok(run.received[0].from.anonymous && !JSON.stringify(run.received).includes('long-secret-topic'));
		run.net.socketNow.close(1006);
		await run.net.advance(60_000);
		assert.ok(run.net.socketNow.url.endsWith('/ws?since=last'));
	});
});
