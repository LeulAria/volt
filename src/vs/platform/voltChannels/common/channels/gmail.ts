/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, HTML, IChannelPart, newId, parseJson, PLAIN, required, str, StoredMap, toBase64, VoltChannelBase, writeMarkdown } from '../channelKit.js';
import { decodeWords, IMail, isAutomaticMail, isProvenSender, mailAddresses, mailHeader, mailHeaders, mailSender, mailText, parseMail } from '../channelMail.js';
import { TextStream } from '../channelStream.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://developers.google.com/workspace/gmail/imap/imap-smtp and /imap/imap-extensions; RFC 3501, 2177 (IDLE), 5321 */

const ANSWER_MS = 60_000;
/** Gmail ends an IDLE after about ten minutes. */
const IDLE_MS = 9 * 60_000;
/** Attachments come after the text: only the first part of a mail is read. */
const READ_BYTES = 300_000;
/** After a long time away, older mail is left alone. */
const MAX_CATCH_UP = 300;
const REFUSED = 'Gmail refused the address and app password. Make a new app password at myaccount.google.com/apppasswords and paste it.';

interface IMailThread {
	readonly subject: string;
	/** The mails of the thread that a reply names, newest last. */
	readonly references: readonly string[];
}

/** One conversation with the IMAP server. */
class ImapSession {
	constructor(private readonly stream: TextStream) { }

	/**
	 * Runs one command and returns all the server said. The end is found by a tag nobody can guess, so
	 * text in a mail cannot pass for an answer of the server.
	 */
	async run(command: string): Promise<string> {
		const tag = `V${newId().replace(/-/g, '')}`;
		this.stream.write(`${tag} ${command}\r\n`);
		return this.finish(tag);
	}

	private async finish(tag: string): Promise<string> {
		const end = new RegExp(`(?:^|\\n)${tag} (OK|NO|BAD)([^\\r\\n]*)\\r?\\n`);
		const text = await this.stream.take(buffer => {
			const match = buffer.includes(tag) ? end.exec(buffer) : null;
			return match ? match.index + match[0].length : 0;
		}, ANSWER_MS);
		const result = text === undefined ? undefined : end.exec(text);
		if (text === undefined || !result) {
			throw new Error('Gmail did not answer.');
		}
		if (result[1] !== 'OK') {
			throw new ImapRefusal(result[2]);
		}
		return text.slice(0, result.index + 1);
	}

	/** Waits until new mail arrived, or it is time to ask again. */
	async idle(): Promise<void> {
		const tag = `V${newId().replace(/-/g, '')}`;
		this.stream.write(`${tag} IDLE\r\n`);
		for (let line = await this.stream.line(IDLE_MS); line !== undefined; line = await this.stream.line(IDLE_MS)) {
			if (/^\* \d+ EXISTS/i.test(line)) {
				break;
			}
			if (line.startsWith(`${tag} `)) {
				throw new Error('Gmail ended the wait.');
			}
			if (/^\* BYE/i.test(line)) {
				throw new Error('Gmail closed the connection.');
			}
		}
		this.stream.write('DONE\r\n');
		await this.finish(tag);
	}
}

class ImapRefusal extends Error { }

function quoted(text: string): string {
	return `"${text.replace(/["\\]/g, '\\$&')}"`;
}

function headerText(text: string): string {
	return text.replace(/[\r\n\0]+/g, ' ').trim();
}

/** A subject or name in ASCII, cut into words of at most 75 characters. */
function encodeWords(text: string): string {
	const clean = headerText(text);
	if (/^[\x20-\x7E]*$/.test(clean) && !clean.includes('=?')) {
		return clean;
	}
	const words: string[] = [];
	const characters = Array.from(clean);
	for (let at = 0; at < characters.length; at += 10) {
		words.push(`=?UTF-8?B?${toBase64(characters.slice(at, at + 10).join(''))}?=`);
	}
	return words.join('\r\n ');
}

function encodedPart(type: string, text: string): string {
	return `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${toBase64(text).replace(/.{76}/g, '$&\r\n')}\r\n`;
}

/** Gmail ignores dots and case in its own addresses. */
function sameAddress(address: string): string {
	const [name, domain] = address.toLowerCase().split('@');
	return /^(gmail|googlemail)\.com$/.test(domain) ? `${name.replace(/\./g, '')}@gmail.com` : `${name}@${domain}`;
}

class GmailChannel extends VoltChannelBase {
	/** The first mail of a thread to what a reply needs. */
	private readonly threads: StoredMap<IMailThread>;
	/** A mail to the first mail of its thread. */
	private readonly roots: StoredMap<string>;

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('gmail', 'Gmail', io, { maxLength: 30_000, maxParts: 3, gapMs: 1000 });
		this.threads = new StoredMap(io, 'threads');
		this.roots = new StoredMap(io, 'roots', 1000);
	}

	private get address(): string {
		const address = required(this.values, 'address', 'The Gmail address').toLowerCase();
		if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(address)) {
			throw new ChannelFatalError('The Gmail address is not valid. It looks like you@gmail.com.');
		}
		return address;
	}

	/** Mail to this address is for Volt; the rest of the mailbox is not read. */
	private get voltAddress(): string {
		const tag = this.values['tag']?.trim() || 'volt';
		if (!/^[\w-]{1,30}$/.test(tag)) {
			throw new ChannelFatalError('The word after the plus can have letters, digits, - and _ only.');
		}
		return this.address.replace('@', `+${tag.toLowerCase()}@`);
	}

	private get password(): string {
		// Google shows it in four groups; the spaces are not part of it.
		return required(this.values, 'password', 'The app password').replace(/\s+/g, '');
	}

	protected async run(token: CancellationToken): Promise<void> {
		const { address, voltAddress, password } = this;
		const stream = await TextStream.open(this.io, 'imap.gmail.com', 993, true, token);
		try {
			if (!/^\* OK/i.test(await stream.line(ANSWER_MS) ?? '')) {
				throw new Error('Gmail did not greet.');
			}
			const imap = new ImapSession(stream);
			try {
				await imap.run(`LOGIN ${quoted(address)} ${quoted(password)}`);
			} catch (error) {
				throw error instanceof ImapRefusal && /AUTHENTICATIONFAILED|credentials|password|ALERT\] (?!Too many)/i.test(error.message) ? new ChannelFatalError(REFUSED) : error;
			}
			const selected = await imap.run('SELECT INBOX');
			const validity = /\[UIDVALIDITY (\d+)\]/i.exec(selected)?.[1] ?? '';
			const next = Number(/\[UIDNEXT (\d+)\]/i.exec(selected)?.[1] ?? 1);
			const stored = parseJson(this.io.memory.get('cursor'));
			// The first time, and when Gmail numbered the mailbox anew, only later mail counts.
			let last = str(stored?.validity) === validity && typeof stored?.uid === 'number' ? stored.uid : next - 1;
			const keep = (uid: number) => {
				last = uid;
				this.io.memory.set('cursor', JSON.stringify({ validity, uid }));
			};
			keep(last);
			this.connected(voltAddress);
			while (!token.isCancellationRequested) {
				const found = await imap.run(`UID SEARCH UID ${last + 1}:*`);
				const uids = [...found.matchAll(/^\* SEARCH([\d ]*)/gim)].flatMap(match => match[1].split(' ')).map(Number)
					.filter(uid => uid > last).sort((a, b) => a - b).slice(-MAX_CATCH_UP);
				for (const uid of uids) {
					await this.read(imap, uid, address, voltAddress);
					keep(uid);
				}
				// Mail that came during the search is announced once, in its answer.
				if (!uids.length && !/^\* \d+ EXISTS/im.test(found)) {
					await imap.idle();
				}
			}
		} finally {
			stream.dispose();
		}
	}

	/** The mail in the answer to a FETCH of one text. */
	private literal(answer: string): IMail {
		const start = /^\* \d+ FETCH [^\r\n]*\{\d+\}\r?\n/im.exec(answer);
		return parseMail(start ? answer.slice(start.index + start[0].length, answer.lastIndexOf(')')) : '');
	}

	private async read(imap: ImapSession, uid: number, address: string, voltAddress: string): Promise<void> {
		const head = this.literal(await imap.run(`UID FETCH ${uid} (BODY.PEEK[HEADER])`));
		const to = ['to', 'cc', 'delivered-to'].flatMap(name => mailHeaders(head, name)).flatMap(mailAddresses).map(sameAddress);
		const sender = mailSender(head);
		if (!to.includes(sameAddress(voltAddress)) || !sender || mailHeader(head, 'x-volt') || isAutomaticMail(head)) {
			return;
		}
		// Asked for alone, so the answer holds nothing the sender wrote.
		const facts = await imap.run(`UID FETCH ${uid} (X-GM-MSGID X-GM-LABELS)`);
		const id = /X-GM-MSGID (\d+)/i.exec(facts)?.[1];
		const own = sameAddress(sender.address) === sameAddress(address) && /X-GM-LABELS \([^\r\n]*\\\\?Sent\b/i.test(facts);
		if (!id || (!own && !isProvenSender(head, sender.address))) {
			this.io.log('Gmail: left out a mail whose sender could not be checked');
			return;
		}
		const mail = this.literal(await imap.run(`UID FETCH ${uid} (BODY.PEEK[]<0.${READ_BYTES}>)`));
		const messageId = /<[^<>\s]+>/.exec(mailHeader(head, 'message-id'))?.[0] ?? `<${id}@mail.gmail.com>`;
		const references = [...mailHeader(head, 'references').matchAll(/<[^<>\s]+>/g), ...mailHeader(head, 'in-reply-to').matchAll(/<[^<>\s]+>/g)].map(match => match[0]);
		const root = [...references].reverse().map(reference => this.roots.get(reference)).find(Boolean) ?? references[0] ?? messageId;
		const subject = decodeWords(mailHeader(head, 'subject'));
		this.note(root, messageId, subject);
		const text = mailText(mail);
		this.deliver({
			id,
			conversation: sender.address,
			thread: root,
			from: { id: sameAddress(sender.address), name: sender.name },
			text: references.length ? text : [subject, text].filter(Boolean).join('\n\n'),
			direct: true,
			mentioned: true,
			at: this.io.now(),
		});
	}

	private note(root: string, messageId: string, subject: string): void {
		this.roots.set(root, root);
		this.roots.set(messageId, root);
		const known = this.threads.get(root);
		this.threads.set(root, { subject: known?.subject ?? subject, references: [...known?.references ?? [], messageId].slice(-10) });
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		if (!/^[^\s<>@"\\]+@[\w-]+(\.[\w-]+)+$/.test(part.conversation)) {
			throw new Error('This is not a mail address.');
		}
		const thread = part.thread ? this.threads.get(part.thread) : undefined;
		const messageId = `<${newId()}.volt@${this.address.split('@')[1]}>`;
		const text = writeMarkdown(part.markdown, PLAIN);
		const subject = thread?.subject ? thread.subject.replace(/^(re:\s*)*/i, 'Re: ') : text.split('\n')[0].slice(0, 80);
		const references = [...new Set([...part.thread && /^<[^<>\s]+>$/.test(part.thread) ? [part.thread] : [], ...thread?.references ?? []])];
		const boundary = `volt-${newId()}`;
		await this.deliverMail(part.conversation, [
			`From: Volt <${this.address}>`,
			// Gmail writes its own address in From; answers must come to Volt's.
			`Reply-To: Volt <${this.voltAddress}>`,
			`To: <${part.conversation}>`,
			`Subject: ${encodeWords(subject)}`,
			`Date: ${new Date(this.io.now()).toUTCString().replace('GMT', '+0000')}`,
			`Message-ID: ${messageId}`,
			...(references.length ? [`In-Reply-To: ${references[references.length - 1]}`, `References: ${references.join('\r\n ')}`] : []),
			'Auto-Submitted: auto-replied',
			'X-Volt: 1',
			'MIME-Version: 1.0',
			`Content-Type: multipart/alternative; boundary="${boundary}"`,
			'',
			`--${boundary}`,
			`${encodedPart('text/plain', text)}--${boundary}`,
			`${encodedPart('text/html', writeMarkdown(part.markdown, HTML))}--${boundary}--`,
		].join('\r\n'), token);
		const root = part.thread ?? messageId;
		this.note(root, messageId, subject);
		return { messageId, thread: root };
	}

	private async deliverMail(to: string, mail: string, token: CancellationToken): Promise<void> {
		const stream = await TextStream.open(this.io, 'smtp.gmail.com', 465, true, token);
		try {
			const expect = async (code: string, command?: string) => {
				if (command !== undefined) {
					stream.write(`${command}\r\n`);
				}
				for (; ;) {
					const line = await stream.line(ANSWER_MS);
					if (line === undefined) {
						throw new Error('Gmail did not answer.');
					}
					if (/^\d{3}-/.test(line)) {
						continue;
					}
					if (!line.startsWith(code)) {
						throw new Error(line.startsWith('535') ? REFUSED : `Gmail did not take the mail (${/^\d{3}/.exec(line)?.[0] ?? '?'}).`);
					}
					return;
				}
			};
			await expect('220');
			await expect('250', 'EHLO volt.local');
			await expect('235', `AUTH PLAIN ${toBase64(`\0${this.address}\0${this.password}`)}`);
			await expect('250', `MAIL FROM:<${this.address}>`);
			await expect('250', `RCPT TO:<${to}>`);
			await expect('354', 'DATA');
			await expect('250', `${mail.replace(/^\./gm, '..')}\r\n.`);
			stream.write('QUIT\r\n');
		} finally {
			stream.dispose();
		}
	}
}

export const gmailChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'gmail',
		label: 'Gmail',
		description: localize('voltChannels.gmail.description', "Mail your address with +volt before the @, and Volt answers in the same thread. It leaves the rest of your mail alone."),
		transport: 'outbound',
		fields: [
			{ id: 'address', label: localize('voltChannels.gmail.address', "Gmail address"), placeholder: 'you@gmail.com' },
			{ id: 'password', label: localize('voltChannels.gmail.password', "App password"), description: localize('voltChannels.gmail.password.where', "myaccount.google.com/apppasswords. It needs 2-Step Verification. Your normal password does not work."), placeholder: 'abcd efgh ijkl mnop', secret: true },
			{ id: 'tag', label: localize('voltChannels.gmail.tag', "Word after the plus"), description: localize('voltChannels.gmail.tag.where', "Volt reads mail to you+volt@gmail.com only. Change the word if you already use it."), default: 'volt', optional: true },
		],
		capabilities: { edit: false, buttons: false, threads: true, maxLength: 30_000 },
		docs: '/docs/tools/chat-apps/gmail',
		preview: true,
	},
	create: (values, io) => new GmailChannel(values, io),
};
