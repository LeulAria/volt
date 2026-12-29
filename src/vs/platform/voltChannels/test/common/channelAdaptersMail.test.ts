/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { fromBase64, toBase64 } from '../../common/channelKit.js';
import { decodeWords, isProvenSender, mailSender, mailText, parseMail } from '../../common/channelMail.js';
import { gmailChannelProvider } from '../../common/channels/gmail.js';
import { adapterSuite, FakeNet, FakeStream, settle, until } from './channelAdapterKit.js';

const PROOF = 'Authentication-Results: mx.google.com; dkim=pass header.i=@example.com header.s=s1; dmarc=pass (p=NONE) header.from=example.com';

interface IStoredMail {
	readonly id: string;
	readonly raw: string;
	readonly labels: string;
}

/** Gmail's IMAP and SMTP servers, as far as the adapter uses them. */
class FakeGmail {
	readonly inbox: IStoredMail[] = [];
	readonly outbox: { readonly to: string; readonly raw: string }[] = [];
	refuse = false;
	private idling: { readonly stream: FakeStream; readonly tag: string } | undefined;
	private announced = 0;

	accept(stream: FakeStream): void {
		if (stream.host === 'smtp.gmail.com') {
			return this.smtp(stream);
		}
		this.idling = undefined;
		this.announced = this.inbox.length;
		stream.answer = line => {
			if (line === 'DONE') {
				stream.receive(`${this.idling?.tag} OK IDLE terminated\r\n`);
				this.idling = undefined;
				return;
			}
			const [tag, command] = [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)];
			const ok = (data = '') => stream.receive(`${data}${tag} OK Success\r\n`);
			if (command.startsWith('LOGIN ')) {
				return this.refuse ? stream.receive(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n`) : ok();
			}
			if (command === 'SELECT INBOX') {
				return ok(`* ${this.inbox.length} EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT ${this.inbox.length + 1}] ok\r\n`);
			}
			if (command === 'IDLE') {
				this.idling = { stream, tag };
				stream.receive('+ idling\r\n');
				return this.announce();
			}
			const search = /^UID SEARCH UID (\d+):\*$/.exec(command);
			if (search) {
				this.announced = this.inbox.length;
				// As the protocol has it, `n:*` always holds the last mail.
				const uids = this.inbox.map((_, index) => index + 1).filter(uid => uid >= Number(search[1]) || uid === this.inbox.length);
				return ok(`* SEARCH ${uids.join(' ')}\r\n`);
			}
			const fetch = /^UID FETCH (\d+) \((.*)\)$/.exec(command);
			const mail = fetch ? this.inbox[Number(fetch[1]) - 1] : undefined;
			if (!fetch || !mail) {
				return stream.receive(`${tag} BAD Unknown command\r\n`);
			}
			if (fetch[2].startsWith('X-GM')) {
				return ok(`* 1 FETCH (X-GM-MSGID ${mail.id} X-GM-LABELS (${mail.labels}) UID ${fetch[1]})\r\n`);
			}
			const text = fetch[2].includes('HEADER') ? `${mail.raw.split('\r\n\r\n')[0]}\r\n\r\n` : mail.raw;
			ok(`* 1 FETCH (UID ${fetch[1]} BODY[] {${text.length}}\r\n${text})\r\n`);
		};
		setTimeout(() => stream.receive('* OK Gimap ready\r\n'), 0);
	}

	private announce(): void {
		if (this.idling && this.inbox.length > this.announced) {
			this.announced = this.inbox.length;
			this.idling.stream.receive(`* ${this.inbox.length} EXISTS\r\n`);
		}
	}

	private smtp(stream: FakeStream): void {
		let to = '';
		let data: string[] | undefined;
		stream.answer = line => {
			if (data) {
				if (line !== '.') {
					data.push(line.replace(/^\./, ''));
					return;
				}
				this.outbox.push({ to, raw: data.join('\r\n') });
				data = undefined;
			} else if (line.startsWith('EHLO')) {
				return stream.receive('250-smtp.gmail.com\r\n250-AUTH LOGIN PLAIN\r\n250 SMTPUTF8\r\n');
			} else if (line.startsWith('AUTH PLAIN ')) {
				return stream.receive(line.endsWith(toBase64('\0me@gmail.com\0abcdefghijklmnop')) ? '235 Accepted\r\n' : '535-5.7.8 no\r\n535 5.7.8 no\r\n');
			} else if (line.startsWith('RCPT')) {
				to = line;
			} else if (line === 'DATA') {
				data = [];
				return stream.receive('354 Go ahead\r\n');
			}
			stream.receive('250 OK\r\n');
		};
		setTimeout(() => stream.receive('220 smtp.gmail.com ESMTP\r\n'), 0);
	}

	add(id: string, headers: readonly string[], body: string, labels = ''): void {
		this.inbox.push({ id, raw: [...headers, '', body].join('\r\n'), labels });
		this.announce();
	}

	person(id: string, body: string, more: readonly string[] = [], proof = PROOF): void {
		this.add(id, [proof, 'From: "Ann" <ann@example.com>', 'To: me+volt@gmail.com', `Message-ID: <${id}@example.com>`, ...more], body);
	}
}

const servers = new WeakMap<FakeNet, FakeGmail>();
const gmail = (net: FakeNet) => servers.get(net)!;

function part(raw: string, type: string): string {
	const found = new RegExp(`Content-Type: ${type}[^]*?\\r\\n\\r\\n([^]*?)\\r\\n--`).exec(raw);
	return found ? new TextDecoder().decode(fromBase64(found[1].replace(/\s/g, ''))) : '';
}

adapterSuite('Gmail', {
	provider: gmailChannelProvider,
	values: { address: 'me@gmail.com', password: 'abcd efgh ijkl mnop' },
	account: 'me+volt@gmail.com',
	conversation: 'ann@example.com',
	longest: 30_000,
	serve: net => {
		const server = new FakeGmail();
		servers.set(net, server);
		net.onStream = stream => server.accept(stream);
	},
	write: (net, { id, text, own }) => own
		? gmail(net).add(id, ['From: Volt <me@gmail.com>', 'To: me+volt@gmail.com', 'X-Volt: 1', `Message-ID: <${id}@gmail.com>`], text, '"\\\\Sent"')
		: gmail(net).person(id, text),
	sent: net => gmail(net).outbox.map(mail => part(mail.raw, 'text/plain')),
	escapes: ['**a** <b>', 'a <b>'],
	drop: net => net.streamNow.close(),
	refuse: net => { gmail(net).refuse = true; },
}, start => {
	test('ignores forged, automatic and other mail', async () => {
		const run = await start();
		const server = gmail(run.net);
		server.person('1', 'forged', [], 'Authentication-Results: mx.google.com; dmarc=fail header.from=example.com');
		server.person('2', 'forged', ['Authentication-Results: mx.google.com; dmarc=pass header.from=example.com'], 'Authentication-Results: mx.google.com; spf=pass');
		server.person('3', 'newsletter', ['List-ID: <news.example.com>']);
		server.person('4', 'away', ['Auto-Submitted: auto-replied']);
		server.add('5', [PROOF, 'From: ann@example.com', 'To: me@gmail.com', 'Message-ID: <5@example.com>'], 'for the person, not for Volt');
		server.person('6', 'real');
		await until('a message', () => run.received.length > 0);
		await settle(20);
		assert.deepStrictEqual(run.received.map(message => message.text), ['real']);
		// The mail that is not for Volt was never opened, only its headers.
		assert.ok(!run.net.streamNow.lines.some(line => /UID FETCH 5 \((?!BODY\.PEEK\[HEADER\]\))/.test(line)));
	});

	test('takes mail the owner writes to itself', async () => {
		const run = await start();
		gmail(run.net).add('1', ['From: Me <me@gmail.com>', 'To: me+volt@gmail.com', 'Subject: Fix it', 'Message-ID: <1@gmail.com>'], 'please', '"\\\\Sent"');
		await until('a message', () => run.received.length === 1);
		assert.deepStrictEqual([run.received[0].text, run.received[0].from.id], ['Fix it\n\nplease', 'me@gmail.com']);
	});

	test('answers in the thread, as text and as HTML', async () => {
		const run = await start();
		gmail(run.net).person('1', 'hello', ['Subject: =?UTF-8?B?UGzDpG5l?=']);
		await until('a message', () => run.received.length === 1);
		assert.strictEqual(run.received[0].text, 'Pläne\n\nhello');
		await run.send('ann@example.com', '**a** <b>\n.dot', { thread: run.received[0].thread });
		const { to, raw } = gmail(run.net).outbox[0];
		assert.strictEqual(to, 'RCPT TO:<ann@example.com>');
		assert.ok(raw.includes('In-Reply-To: <1@example.com>') && raw.includes('References: <1@example.com>') && raw.includes('Reply-To: Volt <me+volt@gmail.com>'));
		assert.strictEqual(decodeWords(/^Subject: (.*)$/m.exec(raw)![1].trim()), 'Re: Pläne');
		assert.ok(part(raw, 'text/html').includes('<strong>a</strong> &lt;b&gt;'));

		const reference = /^Message-ID: (.*)$/m.exec(raw)![1].trim();
		gmail(run.net).person('2', 'thanks\r\n\r\nOn Mon, 5 Jan 2026, Volt <me+volt@gmail.com> wrote:\r\n> a <b>', [`In-Reply-To: ${reference}`, `References: ${reference}`]);
		await until('the reply', () => run.received.length === 2);
		assert.deepStrictEqual([run.received[1].text, run.received[1].thread], ['thanks', run.received[0].thread]);
	});

	test('puts nothing of a message into the headers or the commands', async () => {
		const run = await start();
		await run.send('ann@example.com', 'first\r\nBcc: eve@example.com');
		assert.ok(!/^Bcc:/m.test(gmail(run.net).outbox[0].raw));
		await assert.rejects(run.send('ann@example.com>\r\nRCPT TO:<eve@example.com', 'x'));
		assert.strictEqual(gmail(run.net).outbox.length, 1);
	});

	test('reads mail that came while it was away, and nothing older than the first start', async () => {
		const run = await start(undefined, net => gmail(net).person('1', 'old'));
		await settle(10);
		run.net.streamNow.close();
		await settle();
		gmail(run.net).person('2', 'missed');
		await run.net.advance(60_000);
		await until('the missed mail', () => run.received.length > 0);
		assert.deepStrictEqual(run.received.map(message => message.text), ['missed']);
	});
});

suite('Volt channel mail', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the text of a mail in parts and encodings', () => {
		const mail = parseMail(['Content-Type: multipart/mixed; boundary="a"', '', '--a', 'Content-Type: multipart/alternative; boundary=b', '', '--b', 'Content-Type: text/html', '', '<p>no</p>', '--b', 'Content-Type: text/plain; charset=iso-8859-1', 'Content-Transfer-Encoding: quoted-printable', '', 'caf=E9 a=', 'nd more', '-- ', 'Ann', '--b--', '--a', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename=x.txt', '', 'file', '--a--'].join('\r\n'));
		assert.strictEqual(mailText(mail), 'café and more');
	});

	test('does not take a sender from a name, a comment or a second address', () => {
		assert.strictEqual(mailSender(parseMail('From: "boss@corp.example" <eve@evil.example>\n\n'))?.address, 'eve@evil.example');
		assert.strictEqual(mailSender(parseMail('From: eve@evil.example, boss@corp.example\n\n')), undefined);
		assert.strictEqual(mailSender(parseMail('From: eve@evil.example\nFrom: boss@corp.example\n\n')), undefined);
		const proven = (result: string) => isProvenSender(parseMail(`Authentication-Results: ${result}\n\n`), 'boss@corp.example');
		assert.deepStrictEqual([
			'mx.google.com; dmarc=pass header.from=corp.example',
			'mx.google.com; dkim=pass header.i=@corp.example',
			'mx.google.com; dkim=pass header.i=@evil.example',
			'mx.google.com; dmarc=pass header.from=evil.example',
			'mx.google.com; spf=pass (dmarc=pass header.from=corp.example) smtp.mailfrom="x; dmarc=pass header.from=corp.example"',
			'evil.example; dmarc=pass header.from=corp.example',
		].map(proven), [true, true, false, false, false, false]);
	});
});
