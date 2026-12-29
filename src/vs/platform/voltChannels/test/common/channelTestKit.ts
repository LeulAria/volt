/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { buildVoltOpenUrl } from '../../../voltLinks/common/voltLinks.js';
import { ChannelHost } from '../../common/channelHost.js';
import { ChannelPending, IChannelChats, IChannelChatStart, IChannelChatStatus, IChannelHostOptions, IChannelPrompt } from '../../common/channelHostTypes.js';
import { ChannelStore, IChannelFiles, IChannelStoreLimits } from '../../common/channelStore.js';
import { slackChannel } from '../../common/channels/slack.js';
import { telegramChannel } from '../../common/channels/telegram.js';
import { IVoltChannelIO, IVoltChannelSocket } from '../../common/voltChannels.js';

export const TELEGRAM_TOKEN = '123456789:AAsecretsecretsecretsecretsecret';
export const SLACK_APP_TOKEN = 'xapp-1-secretsecret';
export const SLACK_BOT_TOKEN = 'xoxb-1-secretsecret';

/** Lets promises and zero timers run. */
export async function settle(rounds = 5): Promise<void> {
	for (let i = 0; i < rounds; i++) {
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
}

export async function until(what: string, done: () => boolean): Promise<void> {
	for (let i = 0; i < 400; i++) {
		if (done()) {
			return;
		}
		await new Promise<void>(resolve => setTimeout(resolve, 2));
	}
	throw new Error(`did not happen: ${what}`);
}

/** A clock that only moves when told to. */
export class FakeClock {

	private time = 1_800_000_000_000;
	private readonly waiting = new Set<{ readonly at: number; readonly done: () => void }>();

	now = (): number => this.time;

	delay = (ms: number, token: CancellationToken): Promise<void> => new Promise(resolve => {
		if (token.isCancellationRequested) {
			return resolve();
		}
		const item = { at: this.time + ms, done: () => { this.waiting.delete(item); listener.dispose(); resolve(); } };
		const listener = token.onCancellationRequested(() => item.done());
		this.waiting.add(item);
	});

	async advance(ms: number): Promise<void> {
		this.time += ms;
		[...this.waiting].filter(item => item.at <= this.time).forEach(item => item.done());
		await settle();
	}
}

/** The files a restart finds again. */
export class MemoryFiles implements IChannelFiles {

	readonly files = new Map<string, string>();
	/** Every version of every file ever written: a token must not have been there even once. */
	readonly history: string[] = [];

	async read(name: string): Promise<string | undefined> {
		return this.files.get(name);
	}

	async write(name: string, text: string): Promise<void> {
		this.history.push(text);
		this.files.set(name, text);
	}

	async append(name: string, text: string): Promise<void> {
		this.history.push(text);
		this.files.set(name, (this.files.get(name) ?? '') + text);
	}
}

/** What a chat app has: it outlives a restart of Volt. */
export interface IPosted {
	readonly id: string;
	readonly thread?: string;
	text: string;
	buttons: { readonly label: string; readonly action?: string; readonly url?: string }[];
}

type FetchInit = Parameters<IVoltChannelIO['fetch']>[1];

const answer = (body: object, status = 200) => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

/** Telegram's API as far as the adapter uses it, over the fake IO. */
export class FakeTelegram {

	private updates: { readonly update_id: number }[] = [];
	private updateId = 100;
	private messageId = 0;
	private wake: (() => void)[] = [];
	readonly posted: IPosted[] = [];
	/** Answers the next calls of a method with an error instead. */
	readonly failures: { readonly method: string; readonly status: number; readonly drop?: boolean }[] = [];
	polls = 0;

	private push(update: object): void {
		this.updates.push({ update_id: ++this.updateId, ...update });
		this.wake.splice(0).forEach(wake => wake());
	}

	message(text: string, from = 1, options: { readonly chat?: number; readonly type?: string; readonly topic?: number; readonly id?: number; readonly mention?: boolean; readonly name?: string } = {}): number {
		const id = options.id ?? ++this.messageId;
		const body = options.mention ? `@volt_bot ${text}` : text;
		this.push({
			message: {
				message_id: id, date: 1, text: body, chat: { id: options.chat ?? from, type: options.type ?? 'private' }, from: { id: from, first_name: options.name ?? `Person ${from}` },
				...(options.mention ? { entities: [{ type: 'mention', offset: 0, length: 9 }] } : {}),
				...(options.topic ? { is_topic_message: true, message_thread_id: options.topic } : {}),
			},
		});
		return id;
	}

	press(action: string, message: IPosted, from = 1, chat = 1): void {
		this.push({ callback_query: { id: `q${this.updateId}`, from: { id: from, first_name: `Person ${from}` }, data: action, message: { message_id: Number(message.id), chat: { id: chat, type: 'private' }, ...(message.thread ? { is_topic_message: true, message_thread_id: Number(message.thread) } : {}) } } });
	}

	async fetch(url: string, init: FetchInit): Promise<Awaited<ReturnType<IVoltChannelIO['fetch']>>> {
		const [, token, method] = /\/bot([^/]+)\/(\w+)$/.exec(url) ?? [];
		if (token !== TELEGRAM_TOKEN) {
			return answer({ ok: false, error_code: 401, description: 'Unauthorized' }, 401);
		}
		const params = JSON.parse(init?.body ?? '{}');
		const at = this.failures.findIndex(item => item.method === method);
		const failure = at >= 0 ? this.failures.splice(at, 1)[0] : undefined;
		if (failure && !failure.drop) {
			return answer({ ok: false, error_code: failure.status, description: 'Simulated' }, failure.status);
		}
		const buttons = () => ((params.reply_markup?.inline_keyboard ?? []) as { text: string; callback_data?: string; url?: string }[][]).flat().map(item => ({ label: item.text, action: item.callback_data, url: item.url }));
		switch (method) {
			case 'getMe':
				return answer({ ok: true, result: { id: 99, username: 'volt_bot', first_name: 'Volt' } });
			case 'getUpdates': {
				this.polls++;
				this.updates = this.updates.filter(update => update.update_id >= (params.offset ?? 0));
				if (!this.updates.length && params.timeout) {
					await new Promise<void>((resolve, reject) => {
						this.wake.push(resolve);
						init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
					});
				}
				return answer({ ok: true, result: this.updates });
			}
			case 'sendMessage': {
				const message: IPosted = { id: String(++this.messageId + 1_000), text: params.text, buttons: buttons(), ...(params.message_thread_id ? { thread: String(params.message_thread_id) } : {}) };
				this.posted.push(message);
				if (failure?.drop) {
					throw new Error('socket hang up');
				}
				return answer({ ok: true, result: { message_id: Number(message.id) } });
			}
			case 'editMessageText': {
				const message = this.posted.find(item => item.id === String(params.message_id));
				if (message) {
					message.text = params.text;
					message.buttons = buttons();
				}
				return answer({ ok: true, result: {} });
			}
		}
		return answer({ ok: true, result: true });
	}

	/** A dropped long poll. */
	breakPoll(): void {
		this.failures.push({ method: 'getUpdates', status: 502 });
		this.wake.splice(0).forEach(wake => wake());
	}
}

export class FakeSocket extends Disposable implements IVoltChannelSocket {
	private readonly open = this._register(new Emitter<void>());
	private readonly message = this._register(new Emitter<string>());
	private readonly closed = this._register(new Emitter<{ code: number; reason: string }>());
	readonly onOpen = this.open.event;
	readonly onMessage = this.message.event;
	readonly onClose = this.closed.event;
	readonly sent: string[] = [];

	send(data: string): void {
		this.sent.push(data);
	}

	close(code = 1000): void {
		this.closed.fire({ code, reason: '' });
	}

	receive(frame: object): void {
		this.message.fire(JSON.stringify(frame));
	}
}

/** Slack's Web API and Socket Mode as far as the adapter uses them. */
export class FakeSlack {

	readonly sockets: FakeSocket[] = [];
	readonly posted: IPosted[] = [];
	private ts = 0;
	private envelope = 0;

	async fetch(url: string, init: FetchInit): Promise<Awaited<ReturnType<IVoltChannelIO['fetch']>>> {
		const method = url.split('/').pop();
		const bearer = init?.headers?.authorization;
		if (bearer !== `Bearer ${method === 'apps.connections.open' ? SLACK_APP_TOKEN : SLACK_BOT_TOKEN}`) {
			return answer({ ok: false, error: 'invalid_auth' });
		}
		switch (method) {
			case 'auth.test': return answer({ ok: true, user_id: 'UBOT', user: 'volt', team: 'Team' });
			case 'apps.connections.open': return answer({ ok: true, url: 'wss://slack.test/link' });
			case 'users.info': {
				const id = new URLSearchParams(init?.body).get('user')!;
				return answer({ ok: true, user: { name: id, real_name: `Person ${id}` } });
			}
			case 'chat.postMessage': {
				const body = JSON.parse(init!.body!);
				const message: IPosted = { id: `post.${++this.ts}`, text: body.text, buttons: this.buttons(body), ...(body.thread_ts ? { thread: body.thread_ts } : {}) };
				this.posted.push(message);
				return answer({ ok: true, ts: message.id });
			}
			case 'chat.update': {
				const body = JSON.parse(init!.body!);
				const message = this.posted.find(item => item.id === body.ts);
				if (message) {
					message.text = body.text;
					message.buttons = this.buttons(body);
				}
				return answer({ ok: true });
			}
		}
		return answer({ ok: false, error: 'unknown_method' });
	}

	private buttons(body: { blocks: { type: string; elements?: { text: { text: string }; value?: string; url?: string }[] }[] }): IPosted['buttons'] {
		return body.blocks.filter(block => block.type === 'actions').flatMap(block => block.elements ?? []).map(item => ({ label: item.text.text, action: item.value, url: item.url }));
	}

	get socket(): FakeSocket {
		return this.sockets.at(-1)!;
	}

	/** A message as Slack delivers it: its envelope is new each time, the event id is not. */
	message(text: string, user: string, ts: string, options: { readonly thread?: string; readonly event?: string; readonly type?: string } = {}): void {
		this.socket.receive({ type: 'events_api', envelope_id: `e${++this.envelope}`, payload: { event_id: options.event ?? `Ev${this.envelope}`, event: { type: options.type ?? 'message', channel: 'C1', channel_type: 'channel', user, text, ts, ...(options.thread ? { thread_ts: options.thread } : {}) } } });
	}

	press(action: string, message: IPosted, user: string): void {
		this.socket.receive({ type: 'interactive', envelope_id: `e${++this.envelope}`, payload: { type: 'block_actions', user: { id: user }, container: { message_ts: message.id, channel_id: 'C1', thread_ts: message.thread }, actions: [{ value: action }] } });
	}
}

interface IFakeChat {
	title: string;
	archived: boolean;
	active?: string;
	last?: { turnId: string; outcome: 'done' | 'failed' | 'cancelled' | 'interrupted' };
	pending: ChannelPending[];
}

/** Volt's chats. Like the real ones they outlive a restart, so one instance serves several hosts. */
export class FakeChats extends Disposable implements IChannelChats {

	private readonly _onDidChange = this._register(new Emitter<readonly string[]>());
	readonly onDidChange = this._onDidChange.event;
	readonly chats = new Map<string, IFakeChat>();
	readonly started: IChannelChatStart[] = [];
	readonly sent: { readonly chatId: string; readonly prompt: IChannelPrompt; readonly turnId: string }[] = [];
	readonly decided: string[] = [];
	readonly answered: string[] = [];

	newId(): string {
		return `agent-${this.chats.size + 1}`;
	}

	async load(): Promise<void> { }

	status(chatId: string): IChannelChatStatus | undefined {
		const chat = this.chats.get(chatId);
		return chat && { title: chat.title, archived: chat.archived, settled: !chat.active, activeTurnId: chat.active, last: chat.last };
	}

	async start(request: IChannelChatStart): Promise<void> {
		this.started.push(request);
		this.chats.set(request.chatId, { title: request.title, archived: false, active: request.turnId, pending: [] });
	}

	async send(chatId: string, prompt: IChannelPrompt, turnId: string): Promise<'started' | 'steered'> {
		this.sent.push({ chatId, prompt, turnId });
		const chat = this.chats.get(chatId)!;
		chat.archived = false;
		if (chat.active) {
			return 'steered';
		}
		chat.active = turnId;
		return 'started';
	}

	pending(chatId: string): readonly ChannelPending[] {
		return this.chats.get(chatId)?.pending ?? [];
	}

	private take(chatId: string, requestId: string): boolean {
		const chat = this.chats.get(chatId);
		const at = chat?.pending.findIndex(item => item.id === requestId) ?? -1;
		if (at >= 0) {
			chat!.pending.splice(at, 1);
		}
		return at >= 0;
	}

	decide(chatId: string, requestId: string, allow: boolean): boolean {
		return this.take(chatId, requestId) && !!this.decided.push(`${requestId}:${allow ? 'allow' : 'deny'}`);
	}

	answer(chatId: string, requestId: string, value: { readonly optionId?: string; readonly text?: string }): boolean {
		return this.take(chatId, requestId) && !!this.answered.push(`${requestId}:${value.optionId ?? 'text'}`);
	}

	link(chatId: string, turnId?: string): string {
		return buildVoltOpenUrl({ kind: 'session', id: chatId, turn: turnId });
	}

	ask(chatId: string, pending: ChannelPending): void {
		this.chats.get(chatId)!.pending.push(pending);
		this._onDidChange.fire([chatId]);
	}

	finish(chatId: string, outcome: 'done' | 'failed' | 'cancelled' | 'interrupted' = 'done'): void {
		const chat = this.chats.get(chatId)!;
		chat.last = { turnId: chat.active!, outcome };
		chat.active = undefined;
		this._onDidChange.fire([chatId]);
	}

	change(chatId: string): void {
		this._onDidChange.fire([chatId]);
	}
}

/** A Volt with chat apps, that can be stopped and started again on the same files, chats and apps. */
export class ChannelWorld extends Disposable {

	readonly clock = new FakeClock();
	readonly files = new MemoryFiles();
	readonly secrets = new Map<string, string>();
	readonly telegram = new FakeTelegram();
	readonly slack = new FakeSlack();
	readonly chats = this._register(new FakeChats());
	readonly logs: string[] = [];
	/** Whether another Volt holds the bot. */
	leased = false;
	result = 'All tests pass.';
	private ids = 0;
	private readonly run = this._register(new DisposableStore());
	host!: ChannelHost;
	store!: ChannelStore;

	constructor(private readonly overrides: Partial<IChannelHostOptions> = {}, private readonly limits: Partial<IChannelStoreLimits> = {}) {
		super();
		this.boot();
	}

	private boot(): void {
		const count = new Map<string, number>();
		this.store = new ChannelStore(this.files, this.limits);
		this.host = this.run.add(new ChannelHost(this.store, {
			now: this.clock.now,
			newCode: () => `ABCD${String(1000 + ++this.ids)}`,
			normalizeCode: code => code.toUpperCase().replace(/[^A-Z0-9]/g, ''),
			limiter: {
				blocked: source => (count.get(source) ?? 0) >= 3,
				fail: source => { count.set(source, (count.get(source) ?? 0) + 1); return true; },
			},
			randomId: () => `id-${++this.ids}`,
			digest: text => `${text.length}-${[...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7).toString(16)}`,
			providers: [telegramChannel, slackChannel],
			chats: this.chats,
			projects: {
				resolve: text => /(?:^|\s)#shop\b/.test(text) ? { id: 'p-shop', name: 'Shop' } : undefined,
				get: id => id === 'p-shop' || id === 'p-volt' ? { id, name: id } : undefined,
			},
			render: async (_chatId, _turnId, { openUrl }) => this.result && `${this.result}\n\n[Open in Volt](${openUrl})`,
			secrets: {
				get: async key => this.secrets.get(key),
				set: async (key, value) => { this.secrets.set(key, value); },
				delete: async key => { this.secrets.delete(key); },
			},
			leases: { acquire: async () => this.leased ? undefined : { onDidLose: Event.None, dispose: () => undefined } },
			createIO: memory => ({
				fetch: (url, init) => url.includes('slack.com') ? this.slack.fetch(url, init) : this.telegram.fetch(url, init),
				socket: () => {
					const socket = this._register(new FakeSocket());
					this.slack.sockets.push(socket);
					return socket;
				},
				connect: () => Promise.reject(new Error('not used')),
				now: this.clock.now,
				delay: this.clock.delay,
				log: message => this.logs.push(message),
				memory,
			}),
			log: message => this.logs.push(message),
			...this.overrides,
		}));
	}

	private readonly states = new Map<string, string>();

	/** The process ends without a chance to finish anything. */
	stop(): void {
		this.run.clear();
	}

	/** A new process on the same files, with Telegram connected. */
	async restart(): Promise<void> {
		this.stop();
		await settle();
		this.boot();
		await this.host.start();
		await this.whenConnected('telegram');
	}

	state(kind: string): string | undefined {
		return this.states.get(kind);
	}

	async refresh(): Promise<void> {
		for (const connection of (await this.host.getState()).connections) {
			this.states.set(connection.kind, connection.state.kind);
		}
	}

	async idle(): Promise<void> {
		await settle();
		await this.host.whenIdle();
		await settle();
	}

	async connectTelegram(owner = '1'): Promise<void> {
		await this.host.connect('telegram', { token: TELEGRAM_TOKEN }, { defaultProject: 'p-volt' });
		await this.whenConnected('telegram');
		await this.store.setPerson({ kind: 'telegram', id: owner, name: 'Owner', role: 'owner', state: 'approved', at: 0 });
	}

	async connectSlack(): Promise<void> {
		await this.host.connect('slack', { appToken: SLACK_APP_TOKEN, botToken: SLACK_BOT_TOKEN }, { defaultProject: 'p-volt' });
		await until('a socket', () => this.slack.sockets.length > 0);
		await settle();
		this.slack.socket.receive({ type: 'hello' });
		await this.whenConnected('slack');
		await this.store.setPerson({ kind: 'slack', id: 'UOWNER', name: 'Owner', role: 'owner', state: 'approved', at: 0 });
		await this.store.setPerson({ kind: 'slack', id: 'UMEMBER', name: 'Member', role: 'member', state: 'approved', at: 0 });
	}

	async whenConnected(kind: string): Promise<void> {
		for (let i = 0; i < 400; i++) {
			await this.refresh();
			if (this.state(kind) === 'connected') {
				return this.idle();
			}
			await settle(1);
		}
		throw new Error(`${kind} did not connect: ${this.state(kind)}`);
	}
}
