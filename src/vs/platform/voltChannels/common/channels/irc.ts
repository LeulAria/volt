/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, escapeRegExp, IChannelPart, IMarkdownDialect, newId, PLAIN, required, SeenIds, toBase64, utf8Length, VoltChannelBase, words, writeMarkdown } from '../channelKit.js';
import { TextStream } from '../channelStream.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://modern.ircdocs.horse and https://ircv3.net/irc/ (SASL PLAIN, account-tag, message-tags) */

export interface IIrcLine {
	readonly tags: Readonly<Record<string, string>>;
	/** The nick, or the server. */
	readonly source: string;
	readonly command: string;
	readonly params: readonly string[];
}

const TAG_ESCAPES: Readonly<Record<string, string>> = { ':': ';', s: ' ', '\\': '\\', r: '\r', n: '\n' };

export function parseIrcLine(line: string): IIrcLine | undefined {
	const match = /^(?:@(\S+) +)?(?::(\S+) +)?(\S+)(.*)$/.exec(line);
	if (!match) {
		return undefined;
	}
	const tags: Record<string, string> = Object.create(null);
	for (const tag of (match[1] ?? '').split(';').filter(Boolean)) {
		const at = tag.indexOf('=');
		tags[at < 0 ? tag : tag.slice(0, at)] = at < 0 ? '' : tag.slice(at + 1).replace(/\\(.?)/g, (_all, name: string) => TAG_ESCAPES[name] ?? name);
	}
	const params: string[] = [];
	let rest = match[4].trimStart();
	while (rest) {
		if (rest[0] === ':') {
			params.push(rest.slice(1));
			break;
		}
		const space = rest.indexOf(' ');
		params.push(space < 0 ? rest : rest.slice(0, space));
		rest = space < 0 ? '' : rest.slice(space).trimStart();
	}
	return { tags, source: (match[2] ?? '').split('!')[0], command: match[3].toUpperCase(), params };
}

/** A line break would start a command of its own. */
export function ircText(text: string): string {
	return text.replace(/[\r\n\0]+/g, ' ');
}

const IRC: IMarkdownDialect = {
	...PLAIN,
	text: text => text.replace(/[\x00-\x09\x0B-\x1F]/g, ''),
	bold: inner => `\x02${inner}\x02`,
	italic: inner => `\x1D${inner}\x1D`,
	heading: inner => `\x02${inner}\x02`,
};

/** A line is 512 bytes with the command, the target and the sender's own address in it. */
const LINE_BYTES = 380;
const LINE_GAP_MS = 700;
const SILENCE_MS = 150_000;
const LOG_IN_NOTICE = 'Volt only listens to people who are logged in to an account on this network, because anyone can take a nick.';

function cutLine(line: string): string[] {
	const out: string[] = [];
	let current = '';
	for (const word of line.split(/(?<= )/)) {
		for (const piece of utf8Length(word) > LINE_BYTES ? word : [word]) {
			if (utf8Length(current + piece) > LINE_BYTES) {
				out.push(current);
				current = '';
			}
			current += piece;
		}
	}
	return [...out, current].filter(text => text.trim());
}

class IrcChannel extends VoltChannelBase {
	private stream: TextStream | undefined;
	private nick = '';
	private readonly told = new SeenIds(200);

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		// Every line is a message of its own, so long answers are cut early.
		super('irc', 'IRC', io, { maxLength: 1500, maxParts: 4, gapMs: LINE_GAP_MS });
	}

	protected override measure(markdown: string): number {
		// Every line is sent alone, so many short ones are as long as a few full ones.
		const text = writeMarkdown(markdown, IRC);
		return Math.max(utf8Length(text), text.split('\n').length * 180);
	}

	protected async run(token: CancellationToken): Promise<void> {
		const host = required(this.values, 'server', 'The server');
		const port = Number(this.values['port'] || 6697);
		if (!/^[\w.-]+$/.test(host) || !(port > 0 && port < 65536)) {
			throw new ChannelFatalError('The server is a name such as irc.libera.chat, and the port a number.');
		}
		this.nick = required(this.values, 'nick', 'The nick');
		if (/[\s:@!#]/.test(this.nick)) {
			throw new ChannelFatalError('This nick has a character IRC does not allow.');
		}
		const stream = await TextStream.open(this.io, host, port, true, token);
		this.stream = stream;
		try {
			const password = this.values['password']?.trim();
			const offered: string[] = [];
			stream.write('CAP LS 302\r\n');
			stream.write(`NICK ${this.nick}\r\nUSER volt 0 * :Volt\r\n`);
			while (!token.isCancellationRequested) {
				let text = await stream.line(SILENCE_MS);
				if (text === undefined) {
					stream.write('PING :volt\r\n');
					text = await stream.line(30_000);
					if (text === undefined) {
						throw new Error('silent');
					}
				}
				const line = parseIrcLine(text);
				switch (line?.command) {
					case 'PING':
						stream.write(`PONG :${ircText(line.params[0] ?? '')}\r\n`);
						break;
					case 'CAP':
						this.onCapabilities(line, offered, password, stream);
						break;
					case 'AUTHENTICATE':
						if (line.params[0] === '+' && password) {
							const account = this.values['account']?.trim() || this.nick;
							const secret = toBase64(`\0${account}\0${password}`);
							for (let at = 0; at <= secret.length; at += 400) {
								stream.write(`AUTHENTICATE ${secret.slice(at, at + 400) || '+'}\r\n`);
							}
						}
						break;
					case '903':
						stream.write('CAP END\r\n');
						break;
					case '902': case '904': case '905': case '464':
						throw new ChannelFatalError('The IRC server refused the account and password.');
					case '465':
						throw new ChannelFatalError('The IRC server does not let this account in.');
					case '432':
						throw new ChannelFatalError('The IRC server does not accept this nick. Choose another.');
					case '433':
						this.nick += '_';
						stream.write(`NICK ${this.nick}\r\n`);
						break;
					case '001':
						this.nick = line.params[0] || this.nick;
						for (const channel of words(this.values['channels'])) {
							stream.write(`JOIN ${/^[#&]/.test(channel) ? channel : `#${channel}`}\r\n`);
						}
						this.connected(this.nick);
						break;
					case 'NICK':
						if (line.source === this.nick && line.params[0]) {
							this.nick = line.params[0];
						}
						break;
					case 'PRIVMSG':
						this.onMessage(line);
						break;
				}
			}
		} finally {
			this.stream = undefined;
			stream.dispose();
		}
	}

	private onCapabilities(line: IIrcLine, offered: string[], password: string | undefined, stream: TextStream): void {
		const kind = line.params[1];
		if (kind === 'LS') {
			offered.push(...words(line.params[line.params.length - 1]).map(name => name.split('=')[0]));
			if (line.params[2] === '*' && line.params.length > 3) {
				return;
			}
			if (password && !offered.includes('sasl')) {
				throw new ChannelFatalError('This IRC server has no SASL login. Leave the password empty.');
			}
			const wanted = ['message-tags', 'account-tag', 'server-time', ...(password ? ['sasl'] : [])].filter(name => offered.includes(name));
			stream.write(wanted.length ? `CAP REQ :${wanted.join(' ')}\r\n` : 'CAP END\r\n');
		} else if (kind === 'ACK' && password) {
			stream.write('AUTHENTICATE PLAIN\r\n');
		} else if (kind === 'ACK' || kind === 'NAK') {
			stream.write('CAP END\r\n');
		}
	}

	private onMessage(line: IIrcLine): void {
		const [target, raw = ''] = line.params;
		// \x01 starts a client's own question (CTCP), not something a person wrote.
		if (!target || !line.source || line.source.toLowerCase() === this.nick.toLowerCase() || raw.startsWith('\x01')) {
			return;
		}
		const direct = target.toLowerCase() === this.nick.toLowerCase();
		const name = escapeRegExp(this.nick);
		const mentioned = direct || new RegExp(`(^|[^\\w-])${name}(?![\\w-])`, 'i').test(raw);
		const account = line.tags['account'];
		if (!account) {
			if (mentioned && this.told.add(line.source)) {
				this.stream?.write(`NOTICE ${line.source} :${LOG_IN_NOTICE}\r\n`);
			}
			return;
		}
		this.deliver({
			id: line.tags['msgid'] || newId(),
			conversation: direct ? line.source : target,
			from: { id: `account:${account.toLowerCase()}`, name: line.source },
			text: raw.replace(/\x03(\d{1,2}(,\d{1,2})?)?|[\x00-\x1F]/g, '').replace(new RegExp(`^\\s*@?${name}[:,]?\\s+`, 'i'), ''),
			direct,
			mentioned,
			at: Date.parse(line.tags['time'] ?? '') || this.io.now(),
		});
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		if (!/^[^\s:,\0][^\s,\0]*$/.test(part.conversation)) {
			throw new Error('This is not an IRC channel or nick.');
		}
		const lines = writeMarkdown(part.markdown, IRC).split('\n').flatMap(cutLine);
		for (const [index, line] of lines.entries()) {
			if (index) {
				await this.wait(LINE_GAP_MS, token);
			}
			if (!this.stream?.open || token.isCancellationRequested) {
				throw new ChannelHttpError('IRC is not connected.', 0);
			}
			this.stream.write(`PRIVMSG ${part.conversation} :${ircText(line)}\r\n`);
		}
		return { messageId: newId() };
	}
}

export const ircChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'irc',
		label: 'IRC',
		description: localize('voltChannels.irc.description', "Say Volt's nick in an IRC channel or message it directly. Only people logged in to an account are heard."),
		transport: 'outbound',
		fields: [
			{ id: 'server', label: localize('voltChannels.irc.server', "Server"), description: localize('voltChannels.irc.server.where', "The network's address. The connection is always encrypted (TLS)."), placeholder: 'irc.libera.chat', default: 'irc.libera.chat' },
			{ id: 'port', label: localize('voltChannels.irc.port', "Port"), description: localize('voltChannels.irc.port.where', "The network's TLS port."), default: '6697', optional: true },
			{ id: 'nick', label: localize('voltChannels.irc.nick', "Nick"), description: localize('voltChannels.irc.nick.where', "The name people call Volt by."), placeholder: 'volt-bot' },
			{ id: 'account', label: localize('voltChannels.irc.account', "Account"), description: localize('voltChannels.irc.account.where', "The account you registered with NickServ. Leave it empty when it is the nick."), optional: true },
			{ id: 'password', label: localize('voltChannels.irc.password', "Account password"), description: localize('voltChannels.irc.password.where', "The password you gave NickServ when you registered the nick."), secret: true, optional: true },
			{ id: 'channels', label: localize('voltChannels.irc.channels', "Channels"), description: localize('voltChannels.irc.channels.where', "The channels Volt joins, separated by commas."), placeholder: '#my-team', optional: true },
		],
		capabilities: { edit: false, buttons: false, threads: false, maxLength: 1500 },
		docs: '/docs/tools/chat-apps/irc',
		preview: true,
	},
	create: (values, io) => new IrcChannel(values, io),
};
