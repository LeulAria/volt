/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Json, parseJson } from '../../common/channelKit.js';
import { IVoltChannel, IVoltChannelAction, IVoltChannelIO, IVoltChannelMessage, IVoltChannelProvider, IVoltChannelRequest, IVoltChannelSocket, IVoltChannelStream, VoltChannelState } from '../../common/voltChannels.js';

/** Lets promises, WebCrypto and zero timers run. */
export async function settle(rounds = 4): Promise<void> {
	for (let i = 0; i < rounds; i++) {
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
}

export async function until(what: string | (() => string), done: () => boolean): Promise<void> {
	for (let i = 0; i < 300; i++) {
		if (done()) {
			return;
		}
		await settle(1);
	}
	throw new Error(`did not happen: ${typeof what === 'string' ? what : what()}`);
}

export interface ICall {
	readonly method: string;
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
	/** The body as JSON; an empty object for any other body. */
	readonly json: Json;
	readonly form: URLSearchParams;
	readonly signal: AbortSignal | undefined;
}

export interface IReply {
	readonly status?: number;
	readonly json?: unknown;
	readonly headers?: Readonly<Record<string, string>>;
}

export class FakeSocket extends Disposable implements IVoltChannelSocket {
	readonly open = this._register(new Emitter<void>());
	private readonly message = this._register(new Emitter<string>());
	private readonly closed = this._register(new Emitter<{ code: number; reason: string }>());
	readonly onOpen = this.open.event;
	readonly onMessage = this.message.event;
	readonly onClose = this.closed.event;
	readonly sent: string[] = [];
	/** Plays the server: called with each frame the channel sends. */
	answer: ((data: string) => void) | undefined;

	constructor(readonly url: string, readonly headers: Readonly<Record<string, string>>) {
		super();
	}

	send(data: string): void {
		this.sent.push(data);
		queueMicrotask(() => this.answer?.(data));
	}

	close(code = 1000): void {
		this.closed.fire({ code, reason: '' });
	}

	receive(frame: object | string): void {
		this.message.fire(typeof frame === 'string' ? frame : JSON.stringify(frame));
	}
}

export class FakeStream extends Disposable implements IVoltChannelStream {
	private readonly data = this._register(new Emitter<string>());
	private readonly closed = this._register(new Emitter<void>());
	readonly onData = this.data.event;
	readonly onClose = this.closed.event;
	written = '';
	private pending = '';
	/** Plays the server: called with each line the channel writes, without its end. */
	answer: ((line: string) => void) | undefined;

	constructor(readonly host: string, readonly port: number, readonly tls: boolean) {
		super();
	}

	get lines(): string[] {
		return this.written.split(/\r?\n/).filter(Boolean);
	}

	write(data: string): void {
		this.written += data;
		this.pending += data;
		for (let end = this.pending.indexOf('\n'); end >= 0; end = this.pending.indexOf('\n')) {
			const line = this.pending.slice(0, end).replace(/\r$/, '');
			this.pending = this.pending.slice(end + 1);
			queueMicrotask(() => this.answer?.(line));
		}
	}

	receive(text: string): void {
		this.data.fire(text);
	}

	close(): void {
		this.closed.fire();
	}
}

/** The internet an adapter sees, with a clock that only moves when told to. */
export class FakeNet extends Disposable implements IVoltChannelIO {
	private time = 1_800_000_000_000;
	private readonly waiting = new Set<{ readonly at: number; readonly done: () => void }>();
	private readonly routes: { readonly method: string; readonly url: RegExp; readonly reply: (call: ICall, match: RegExpExecArray) => IReply | Promise<IReply> }[] = [];
	readonly calls: ICall[] = [];
	readonly sockets: FakeSocket[] = [];
	readonly streams: FakeStream[] = [];
	readonly logs: string[] = [];
	readonly stored = new Map<string, string>();
	readonly kept = new Map<string, string>();
	onSocket: ((socket: FakeSocket) => void) | undefined;
	onStream: ((stream: FakeStream) => void) | undefined;
	/** The channel on this internet, for apps that call it. */
	channel: IVoltChannel | undefined;
	private readonly queue: IReply[] = [];
	private wake: (() => void) | undefined;

	readonly memory = this.store(this.stored);
	readonly vault = this.store(this.kept);

	private store(map: Map<string, string>): IVoltChannelIO['memory'] {
		return { get: key => map.get(key), set: (key, value) => { value === undefined ? map.delete(key) : map.set(key, value); } };
	}

	/** Later routes win, so a test can replace one. */
	on(method: string, url: RegExp, reply: IReply | ((call: ICall, match: RegExpExecArray) => IReply | Promise<IReply>)): void {
		this.routes.unshift({ method, url, reply: typeof reply === 'function' ? reply : () => reply });
	}

	/** The app calls the webhook. Returns the status it was answered with. */
	async call(body: object | string, headers: Readonly<Record<string, string>>, more: Partial<IVoltChannelRequest> = {}): Promise<number> {
		const answer = await this.channel!.receive!({ method: 'POST', query: {}, headers, body: typeof body === 'string' ? body : JSON.stringify(body), ...more });
		return answer.status;
	}

	/** An answer for the next long poll. */
	push(json: unknown, status = 200): void {
		this.queue.push({ json, status });
		this.wake?.();
	}

	/** A long poll: waits for {@link push}. */
	async poll(call: ICall): Promise<IReply> {
		while (!this.queue.length) {
			await new Promise<void>((resolve, reject) => {
				this.wake = resolve;
				call.signal?.addEventListener('abort', () => reject(new Error('aborted')));
			});
		}
		return this.queue.shift()!;
	}

	/** The calls to an address, newest last. */
	to(method: string, url: RegExp): ICall[] {
		return this.calls.filter(call => call.method === method && url.test(call.url));
	}

	get socketNow(): FakeSocket {
		return this.sockets[this.sockets.length - 1];
	}

	get streamNow(): FakeStream {
		return this.streams[this.streams.length - 1];
	}

	async fetch(url: string, init: Parameters<IVoltChannelIO['fetch']>[1]): ReturnType<IVoltChannelIO['fetch']> {
		const body = init?.body ?? '';
		const call: ICall = { method: init?.method ?? 'GET', url, headers: init?.headers ?? {}, body, json: parseJson(body) ?? {}, form: new URLSearchParams(body), signal: init?.signal };
		this.calls.push(call);
		for (const route of this.routes) {
			const match = route.method === call.method ? route.url.exec(url) : null;
			if (match) {
				const reply = await route.reply(call, match);
				return { status: reply.status ?? 200, headers: { get: name => reply.headers?.[name] ?? null }, text: async () => typeof reply.json === 'string' ? reply.json : JSON.stringify(reply.json ?? {}) };
			}
		}
		return { status: 404, headers: { get: () => null }, text: async () => '{}' };
	}

	socket(url: string, headers: Readonly<Record<string, string>> = {}): FakeSocket {
		const socket = this._register(new FakeSocket(url, headers));
		this.sockets.push(socket);
		this.onSocket?.(socket);
		queueMicrotask(() => socket.open.fire());
		return socket;
	}

	async connect(host: string, port: number, tls: boolean): Promise<FakeStream> {
		const stream = this._register(new FakeStream(host, port, tls));
		this.streams.push(stream);
		this.onStream?.(stream);
		return stream;
	}

	now = (): number => this.time;

	delay = (ms: number, token: CancellationToken): Promise<void> => new Promise(resolve => {
		if (token.isCancellationRequested) {
			return resolve();
		}
		const item = { at: this.time + ms, done: () => { this.waiting.delete(item); listener.dispose(); resolve(); } };
		const listener = token.onCancellationRequested(() => item.done());
		this.waiting.add(item);
	});

	log(message: string): void {
		this.logs.push(message);
	}

	async advance(ms: number): Promise<void> {
		this.time += ms;
		[...this.waiting].filter(item => item.at <= this.time).forEach(item => item.done());
		await settle();
	}

	/** Waits for work that paces itself by the clock. */
	async finish<T>(work: Promise<T>): Promise<T> {
		let ended = false;
		const mark = () => { ended = true; };
		work.then(mark, mark);
		for (let i = 0; i < 200 && !ended; i++) {
			await settle(2);
			if (!ended) {
				await this.advance(400);
			}
		}
		assert.ok(ended, 'the work did not finish');
		return work;
	}
}

/** One channel on a fake internet, and what it reported. */
export class ChannelRun extends Disposable {
	readonly channel: IVoltChannel;
	readonly received: IVoltChannelMessage[] = [];
	readonly acted: IVoltChannelAction[] = [];
	readonly states: VoltChannelState[] = [];

	constructor(provider: IVoltChannelProvider, values: Readonly<Record<string, string>>, readonly net: FakeNet) {
		super();
		this.channel = this._register(provider.create(values, net));
		net.channel = this.channel;
		this._register(this.channel.onDidReceive(message => this.received.push(message)));
		this._register(this.channel.onDidAct(action => this.acted.push(action)));
		this._register(this.channel.onDidChangeState(state => this.states.push(state)));
	}

	async connected(): Promise<void> {
		this.channel.start();
		await until(() => `connected: ${JSON.stringify(this.channel.state)}`, () => this.channel.state.kind === 'connected');
		await settle();
	}

	send(conversation: string, markdown: string, more: { readonly thread?: string; readonly buttons?: readonly { readonly label: string; readonly action?: string; readonly url?: string }[] } = {}) {
		return this.net.finish(this.channel.send({ conversation, markdown, ...more }));
	}
}

export interface IAdapterCase {
	readonly provider: IVoltChannelProvider;
	readonly values: Readonly<Record<string, string>>;
	/** The app's name for the bot. */
	readonly account: string;
	/** A conversation messages can be sent to. */
	readonly conversation: string;
	/** Prepares the server, so that a started channel connects by itself, again and again. */
	serve(net: FakeNet): void;
	/** A person (or the bot itself, with `own`) writes something the bot should hear. */
	write(net: FakeNet, message: { readonly id: string; readonly text: string; readonly own?: boolean }): void | Promise<void>;
	/** The texts the server was asked to send, oldest first. */
	sent(net: FakeNet): string[];
	/** The texts of changed messages; absent for an app that cannot edit. */
	edited?(net: FakeNet): string[];
	/** Markdown with something the app would misread, and how it must arrive. */
	readonly escapes: readonly [markdown: string, sent: string];
	/** Longest message, as the app counts. */
	readonly longest: number;
	readonly length?: (text: string) => number;
	/** The connection is lost; absent for webhook apps, which hold none. */
	drop?(net: FakeNet): void;
	/** The app no longer accepts the credentials. */
	refuse(net: FakeNet): void;
}

/** What every adapter must do, whatever its protocol. */
export function adapterSuite(name: string, test_: IAdapterCase, more?: (start: (values?: Readonly<Record<string, string>>, prepare?: (net: FakeNet) => void) => Promise<ChannelRun>) => void): void {
	suite(`Volt channel: ${name}`, () => {
		const store = new DisposableStore();
		// A connection ends a moment after its channel, so this comes before the check for leaks.
		teardown(async () => {
			store.clear();
			await settle();
		});
		ensureNoDisposablesAreLeakedInTestSuite();

		function create(values = test_.values, prepare?: (net: FakeNet) => void): ChannelRun {
			const net = store.add(new FakeNet());
			test_.serve(net);
			prepare?.(net);
			return store.add(new ChannelRun(test_.provider, values, net));
		}

		async function start(values = test_.values, prepare?: (net: FakeNet) => void): Promise<ChannelRun> {
			const run = create(values, prepare);
			await run.connected();
			return run;
		}

		test('connects and names the bot, and never logs a secret or a text', async () => {
			const run = await start();
			assert.deepStrictEqual(run.channel.state, { kind: 'connected', account: test_.account });
			await test_.write(run.net, { id: '9001', text: 'private words' });
			await until('a message', () => run.received.length === 1);
			test_.drop?.(run.net);
			await settle();
			const told = JSON.stringify([run.net.logs, run.states]);
			for (const field of test_.provider.descriptor.fields.filter(item => item.secret && test_.values[item.id])) {
				assert.ok(!told.includes(test_.values[field.id]), field.id);
			}
			assert.ok(!told.includes('private words'));
		});

		test('reports what people write once, and not what it wrote itself', async () => {
			const run = await start();
			await test_.write(run.net, { id: '9001', text: 'hello' });
			await until('a message', () => run.received.length === 1);
			await test_.write(run.net, { id: '9001', text: 'hello' });
			await test_.write(run.net, { id: '9002', text: 'mine', own: true });
			await test_.write(run.net, { id: '9003', text: 'again' });
			await until('the last message', () => run.received.some(message => message.text === 'again'));
			assert.deepStrictEqual(run.received.map(message => message.text), ['hello', 'again']);
			assert.ok(run.received.every(message => message.from.id && message.conversation && message.at > 0 && (message.direct || message.mentioned)));
		});

		test('sends, and edits or sends anew', async () => {
			const run = await start();
			const sent = await run.send(test_.conversation, 'one');
			assert.ok(sent.messageId);
			assert.deepStrictEqual(test_.sent(run.net), ['one']);
			await run.net.finish(run.channel.edit(sent.messageId, { conversation: test_.conversation, markdown: 'two' }));
			assert.strictEqual(!!test_.edited, test_.provider.descriptor.capabilities.edit);
			assert.deepStrictEqual([test_.sent(run.net), test_.edited?.(run.net)], test_.edited ? [['one'], ['two']] : [['one', 'two'], undefined]);
		});

		test('escapes what the app would misread', async () => {
			const run = await start();
			await run.send(test_.conversation, test_.escapes[0]);
			assert.deepStrictEqual(test_.sent(run.net), [test_.escapes[1]]);
		});

		test('cuts a long answer into messages that fit', async () => {
			const run = await start();
			const max = test_.provider.descriptor.capabilities.maxLength;
			await run.send(test_.conversation, Array.from({ length: Math.ceil(max * 1.6 / 20) }, (_, index) => `line ${String(index).padStart(6, '0')} é words`).join('\n'));
			const texts = test_.sent(run.net);
			assert.ok(texts.length > 1, `${texts.length} messages`);
			for (const text of texts) {
				assert.ok((test_.length?.(text) ?? text.length) <= test_.longest, `${text.length} is too long`);
			}
			assert.ok(texts[0].includes('line 000000') && texts.join('\n').includes('line 000001'));
		});

		if (test_.drop) {
			test('connects again after a lost connection', async () => {
				const run = await start();
				test_.drop!(run.net);
				await until('the loss', () => run.states.length > 2);
				for (let i = 0; i < 20 && run.channel.state.kind !== 'connected'; i++) {
					await run.net.advance(10_000);
				}
				assert.strictEqual(run.channel.state.kind, 'connected');
				await test_.write(run.net, { id: '9005', text: 'back' });
				await until('a message', () => run.received.length === 1);
			});
		}

		test('stops, without trying again, when the credentials are refused', async () => {
			const run = create();
			test_.refuse(run.net);
			run.channel.start();
			await until(() => `an error: ${JSON.stringify(run.channel.state)}`, () => run.channel.state.kind === 'error');
			const tries = () => run.net.calls.length + run.net.sockets.length + run.net.streams.length;
			const before = tries();
			await run.net.advance(3_600_000);
			await run.net.advance(3_600_000);
			assert.strictEqual(tries(), before);
		});

		more?.(start);
	});
}
