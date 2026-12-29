/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ChannelFatalError, ChannelHttpError, IChannelPart, isLocalHost, Json, list, newId, parseJson, PLAIN, required, str, VoltChannelBase, writeMarkdown } from '../channelKit.js';
import { TextStream } from '../channelStream.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

/** https://github.com/AsamK/signal-cli/blob/master/man/signal-cli-jsonrpc.5.adoc: JSON lines over TCP. */

const CALL_MS = 60_000;
const GROUP = 'group:';
const USER = 'user:';

/** Signal has no marks in the text: styles are ranges, counted in UTF-16 units. */
function styled(markdown: string): { readonly text: string; readonly styles: string[] } {
	// Private-use characters mark the ranges while the text is written, and are taken out after.
	const names = ['BOLD', 'ITALIC', 'STRIKETHROUGH', 'MONOSPACE'];
	const mark = (index: number) => (inner: string) => `${String.fromCharCode(0xE000 + index)}${inner}${String.fromCharCode(0xE010 + index)}`;
	// allow-any-unicode-next-line
	const written = writeMarkdown(markdown.replace(/[-]/g, ''), { ...PLAIN, bold: mark(0), heading: mark(0), italic: mark(1), strike: mark(2), code: mark(3), fence: mark(3) });
	const starts: number[][] = names.map(() => []);
	const styles: string[] = [];
	let text = '';
	for (const char of written) {
		const code = char.charCodeAt(0);
		if (code >= 0xE000 && code < 0xE004) {
			starts[code - 0xE000].push(text.length);
		} else if (code >= 0xE010 && code < 0xE014) {
			const start = starts[code - 0xE010].pop() ?? text.length;
			if (text.length > start) {
				styles.push(`${start}:${text.length - start}:${names[code - 0xE010]}`);
			}
		} else {
			text += char;
		}
	}
	return { text, styles };
}

class SignalChannel extends VoltChannelBase {
	private stream: TextStream | undefined;
	private me = '';
	private readonly calls = new Map<string, (answer: Json | undefined) => void>();

	constructor(private readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO) {
		super('signal', 'Signal', io, { maxLength: 2000, maxParts: 10, gapMs: 700 });
	}

	private get account(): string {
		const account = required(this.values, 'account', 'The phone number').replace(/[\s()-]/g, '');
		if (!/^\+\d{6,15}$/.test(account)) {
			throw new ChannelFatalError('Write the phone number with its country code, such as +15551234567.');
		}
		return account;
	}

	protected override measure(markdown: string): number {
		return styled(markdown).text.length;
	}

	protected async run(token: CancellationToken): Promise<void> {
		const { account } = this;
		const [, host, port] = /^(?:tcp:\/\/)?(\[::1\]|[^:/\s]+):(\d{1,5})$/.exec(this.values['address']?.trim() || '127.0.0.1:7583') ?? [];
		if (!host || !isLocalHost(host)) {
			// The connection is not encrypted and has no password.
			throw new ChannelFatalError('The address of signal-cli must be on this computer, such as 127.0.0.1:7583.');
		}
		let stream: TextStream;
		try {
			stream = await TextStream.open(this.io, host.replace(/[[\]]/g, ''), Number(port), false, token);
		} catch {
			throw new ChannelHttpError('signal-cli is not running on this computer. Start its daemon and Volt connects by itself.', 0);
		}
		this.stream = stream;
		try {
			const ready = this.identify(account, token);
			// Read below; a failure ends the reading.
			let failure: unknown;
			ready.catch(error => {
				failure = error;
				stream.dispose();
			});
			while (!token.isCancellationRequested) {
				let line: string | undefined;
				try {
					line = await stream.line(CALL_MS);
				} catch (error) {
					throw failure ?? error;
				}
				if (line) {
					this.onLine(parseJson(line), account);
				}
			}
		} finally {
			this.stream = undefined;
			stream.dispose();
			for (const done of [...this.calls.values()]) {
				done(undefined);
			}
		}
	}

	private async identify(account: string, token: CancellationToken): Promise<void> {
		const answer = await this.call('getUserStatus', { account, recipient: [account] }, token);
		this.me = str(list(answer)[0]?.uuid);
		if (!this.me) {
			throw new ChannelFatalError('signal-cli does not know this phone number. Register or link it first.');
		}
		this.connected(account);
	}

	private async call(method: string, params: object, token: CancellationToken): Promise<Json | undefined> {
		const stream = this.stream;
		if (!stream?.open) {
			throw new ChannelHttpError('Signal is not connected.', 0);
		}
		const id = newId();
		const answer = await new Promise<Json | undefined>(resolve => {
			const done = (value: Json | undefined) => {
				listener.dispose();
				this.calls.delete(id);
				resolve(value);
			};
			const listener = token.onCancellationRequested(() => done(undefined));
			this.calls.set(id, done);
			void this.wait(CALL_MS, this.alive).then(() => done(undefined));
			stream.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
		});
		if (!answer) {
			throw new ChannelHttpError('signal-cli did not answer.', 0);
		}
		if (answer.error) {
			const code = Number(answer.error.code);
			// -1 user error, -32602 wrong parameters: the account is not registered here.
			throw method === 'getUserStatus' && [-1, -32602].includes(code)
				? new ChannelFatalError('signal-cli has no account with this phone number. Register or link it first.')
				: new ChannelHttpError(`Signal refused the call (${code || 0}).`, code || 0);
		}
		return answer.result;
	}

	private onLine(frame: Json | undefined, account: string): void {
		const done = this.calls.get(str(frame?.id));
		if (done) {
			return done(frame);
		}
		if (frame?.method !== 'receive') {
			return;
		}
		const params = frame.params?.result ?? frame.params;
		const envelope = params?.envelope;
		const data = envelope?.dataMessage;
		const sender = str(envelope?.sourceUuid);
		if (!data || !sender || sender === this.me || (params.account && params.account !== account)) {
			return;
		}
		const group = str(data.groupInfo?.groupId);
		const mentions = list(data.mentions).filter(mention => mention.uuid === this.me);
		let text = str(data.message);
		// Each mention stands as one placeholder character in the text.
		for (const mention of [...mentions].sort((a, b) => Number(b.start) - Number(a.start))) {
			text = text.slice(0, Number(mention.start)) + text.slice(Number(mention.start) + (Number(mention.length) || 1));
		}
		this.deliver({
			id: `${sender}:${str(data.timestamp) || str(envelope.timestamp)}`,
			conversation: group ? `${GROUP}${group}` : `${USER}${sender}`,
			from: { id: sender, name: str(envelope.sourceName) || str(envelope.sourceNumber) || sender },
			text,
			direct: !group,
			mentioned: !group || mentions.length > 0,
			at: Number(data.timestamp) || this.io.now(),
		});
	}

	protected async post(part: IChannelPart, token: CancellationToken): Promise<IVoltChannelSent> {
		const { text, styles } = styled(part.markdown);
		const group = part.conversation.startsWith(GROUP);
		const sent = await this.call('send', {
			account: this.account, message: text, ...(styles.length ? { textStyle: styles } : {}),
			...(group ? { groupId: part.conversation.slice(GROUP.length) } : { recipient: [part.conversation.replace(USER, '')] }),
		}, token);
		return { messageId: str(sent?.timestamp) };
	}
}

export const signalChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'signal',
		label: 'Signal',
		description: localize('voltChannels.signal.description', "Write to a Signal number of its own. Needs the free signal-cli helper running on this computer."),
		transport: 'outbound',
		fields: [
			{ id: 'account', label: localize('voltChannels.signal.account', "Phone number"), description: localize('voltChannels.signal.account.where', "The number signal-cli is registered with. Use one of its own, not yours."), placeholder: '+15551234567' },
			{ id: 'address', label: localize('voltChannels.signal.address', "signal-cli address"), description: localize('voltChannels.signal.address.where', "Where `signal-cli daemon --tcp` listens on this computer."), default: '127.0.0.1:7583', optional: true },
		],
		// Signal allows few edits of one message, so an answer is sent when it is ready.
		capabilities: { edit: false, buttons: false, threads: false, maxLength: 2000 },
		docs: '/docs/tools/chat-apps/signal',
		preview: true,
	},
	create: (values, io) => new SignalChannel(values, io),
};
