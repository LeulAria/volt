/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISessionPatch, ISessionState, SessionPatcher, SessionTopicData } from '../../../../../platform/voltAgentServer/common/sessionPatch.js';
import { IAgentServerClientService, IAgentServerResync } from '../../../../services/voltAgentServer/common/agentServerClient.js';
import type { IAgentAssistantMessage, IAgentMessage, IAgentUserMessage } from '../../browser/editor/agentEditor.js';
import { IAgentSessionChange } from '../../browser/editor/agentSessionController.js';
import { RemoteAgentSessionControl } from '../../browser/editor/remoteAgentSessionControl.js';

function reply(id: string, text: string, streaming = true): IAgentAssistantMessage {
	return {
		kind: 'agent', id, title: '', steps: [], blockState: {}, startedAt: 1,
		segments: [{ kind: 'text', text }],
		activity: { status: 'Thinking', expanded: false, streaming, items: [] },
	} as unknown as IAgentAssistantMessage;
}

/** The server side of one chat as a test sees it: its messages, a patcher, and a client. */
class FakeServer {
	messages: IAgentMessage[] = [{ kind: 'user', id: 't1', text: 'hi' } as IAgentMessage];
	readonly patcher = new SessionPatcher('s1');
	readonly calls: { method: string; args: unknown[] }[] = [];
	readonly onSessionEvent = new Emitter<SessionTopicData>();
	readonly onDidResync = new Emitter<IAgentServerResync>();
	/** Patches published while the next `session.open` is in flight. */
	duringOpen: (() => void) | undefined;
	/** Publishes patches as edits (what Volt's windows get) instead of whole messages. */
	compact = false;
	/** While set, `session.open` waits for it. */
	openGate: Promise<void> | undefined;

	constructor() {
		this.patcher.reset(this.json());
	}

	json(): unknown[] {
		return JSON.parse(JSON.stringify(this.messages));
	}

	/** The server changed its messages: publish what changed. */
	publish(): ISessionPatch | undefined {
		const patches = this.patcher.diffPatches(this.json());
		const patch = this.compact ? patches?.compact : patches?.full;
		if (patch) {
			this.onSessionEvent.fire({ type: 'patch', ...patch });
		}
		return patch;
	}

	client(): IAgentServerClientService {
		return {
			whenReady: Promise.resolve(),
			isReady: true,
			onSessionEvent: this.onSessionEvent.event,
			onDidResync: this.onDidResync.event,
			onDidChangeState: Event.None,
			call: async (method: string, ...args: unknown[]) => {
				this.calls.push({ method, args });
				if (method === 'session.open') {
					await this.openGate;
					const state: ISessionState = { id: 's1', rev: this.patcher.rev, messages: this.json(), running: true };
					const during = this.duringOpen;
					this.duringOpen = undefined;
					during?.();
					return state;
				}
				return undefined;
			},
			send: (method: string, ...args: unknown[]) => void this.calls.push({ method, args }),
		} as unknown as IAgentServerClientService;
	}

	dispose(): void {
		this.onSessionEvent.dispose();
		this.onDidResync.dispose();
	}
}

/** A history that holds no attachments: the transcripts of these tests name none. */
const noStoredImages = { getAttachment: async () => undefined } as never;

suite('RemoteAgentSessionControl', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setUp(disposables: Pick<DisposableStore, 'add'>) {
		const server = new FakeServer();
		disposables.add({ dispose: () => server.dispose() });
		const host = { sessionId: 's1', messages: [] as IAgentMessage[], contextUsed: undefined as number | undefined, contextWindow: undefined as number | undefined, recordAssistant: () => { } };
		const control = disposables.add(new RemoteAgentSessionControl(host as never, server.client(), noStoredImages));
		const changes: IAgentSessionChange['kind'][] = [];
		disposables.add(control.onDidChange(change => changes.push(change.kind)));
		return { server, host, control, changes };
	}

	test('loads the transcript into the input and applies patches that raced the open', async () => {
		const { server, host, control } = setUp(store);
		server.duringOpen = () => {
			// The answer is computed, then a patch goes out before the client has it.
			server.messages.push(reply('t1', 'Hel'));
			server.publish();
		};
		await control.loadTranscript();
		assert.deepStrictEqual(host.messages.map(m => m.kind), ['user', 'agent']);
		assert.strictEqual((host.messages[1] as IAgentAssistantMessage).segments[0].kind, 'text');
	});

	test('patches apply in place: untouched messages and objects keep their identity', async () => {
		const { server, host, control, changes } = setUp(store);
		server.messages.push(reply('t1', 'He'));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		const user = host.messages[0];
		const agent = host.messages[1] as IAgentAssistantMessage;
		const segments = agent.segments;
		(server.messages[1] as IAgentAssistantMessage).segments = [{ kind: 'text', text: 'Hello' }];
		server.publish();
		assert.strictEqual(host.messages[0], user);
		assert.strictEqual(host.messages[1], agent);
		assert.strictEqual(agent.segments, segments);
		assert.deepStrictEqual(agent.segments[0], { kind: 'text', text: 'Hello' });
		assert.deepStrictEqual(changes, ['render']);
	});

	test('chats on one client share one listener, and each hears only its own events', async () => {
		const server = new FakeServer();
		store.add({ dispose: () => server.dispose() });
		let subscriptions = 0;
		const client = {
			...server.client(),
			onSessionEvent: (listener: (data: SessionTopicData) => void) => {
				subscriptions++;
				return server.onSessionEvent.event(listener);
			},
		} as IAgentServerClientService;
		const hostOf = (sessionId: string) => ({ sessionId, messages: [] as IAgentMessage[], contextUsed: undefined, contextWindow: undefined, recordAssistant: () => { } });
		const first = new RemoteAgentSessionControl(hostOf('s1') as never, client, noStoredImages);
		const second = new RemoteAgentSessionControl(hostOf('s2') as never, client, noStoredImages);
		const heard: string[] = [];
		const listeners = new DisposableStore();
		listeners.add(first.onDidChange(() => heard.push('s1')));
		listeners.add(second.onDidChange(() => heard.push('s2')));
		await first.loadTranscript();
		server.messages.push(reply('t1', 'Hi'));
		server.publish();
		assert.deepStrictEqual(heard, ['s1']);
		assert.strictEqual(subscriptions, 1);
		first.dispose();
		assert.ok(server.onSessionEvent.hasListeners(), 'the other chat still listens');
		second.dispose();
		listeners.dispose();
		assert.ok(!server.onSessionEvent.hasListeners(), 'the listener goes with the last chat');
	});

	test('a missed patch reopens the chat and catches up', async () => {
		const { server, host, control } = setUp(store);
		await control.loadTranscript();
		server.messages.push(reply('t1', 'one'));
		server.patcher.diff(server.json()); // lost on the way
		(server.messages[1] as IAgentAssistantMessage).segments = [{ kind: 'text', text: 'two' }];
		server.publish();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(server.calls.filter(c => c.method === 'session.open').length, 2);
		assert.deepStrictEqual((host.messages[1] as IAgentAssistantMessage).segments, [{ kind: 'text', text: 'two' }]);
	});

	test('a resync (the server restarted) reopens the chat', async () => {
		const { server, host, control, changes } = setUp(store);
		server.messages.push(reply('t1', 'partial'));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		// After the restart the reply was settled from history.
		server.messages[1] = reply('t1', 'partial', false);
		server.onDidResync.fire({ newEpoch: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual((host.messages[1] as IAgentAssistantMessage).activity?.streaming, false);
		assert.ok(changes.includes('runEnd'), 'the view learns the run is over');
	});

	test('what the reader opened stays open when the reply streams on', async () => {
		const { server, host, control } = setUp(store);
		const agent = reply('t1', 'x');
		agent.segments.push({ kind: 'block', block: { type: 'tool', id: 'b1', expanded: false } } as never);
		server.messages.push(agent);
		server.patcher.reset(server.json());
		await control.loadTranscript();
		const local = host.messages[1] as IAgentAssistantMessage;
		local.blockState['b1'] = { expanded: true };
		(local.segments[1] as { block: { expanded: boolean } }).block.expanded = true;
		(server.messages[1] as IAgentAssistantMessage).segments[0] = { kind: 'text', text: 'xy' };
		server.publish();
		assert.deepStrictEqual(local.blockState['b1'], { expanded: true });
		assert.strictEqual((local.segments[1] as { block: { expanded: boolean } }).block.expanded, true);
	});

	test('edits stream a reply in place and keep what the reader opened', async () => {
		const { server, host, control, changes } = setUp(store);
		server.compact = true;
		const agent = reply('t1', 'He');
		agent.segments.push({ kind: 'block', block: { type: 'tool', id: 'b1', expanded: false, output: 'o'.repeat(2000) } } as never);
		server.messages.push(agent);
		server.patcher.reset(server.json());
		await control.loadTranscript();
		const local = host.messages[1] as IAgentAssistantMessage;
		const segments = local.segments;
		local.blockState['b1'] = { expanded: true };
		(local.segments[1] as { block: { expanded: boolean } }).block.expanded = true;
		(server.messages[1] as IAgentAssistantMessage).segments[0] = { kind: 'text', text: 'Hello' };
		(server.messages[1] as IAgentAssistantMessage).blockState = { b1: { expanded: false } };
		const patch = server.publish()!;
		assert.ok(patch.edit?.length && !patch.set.length, 'sent as edits');
		assert.strictEqual(host.messages[1], local);
		assert.strictEqual(local.segments, segments);
		assert.deepStrictEqual(local.segments[0], { kind: 'text', text: 'Hello' });
		assert.deepStrictEqual(local.blockState['b1'], { expanded: true });
		assert.strictEqual((local.segments[1] as { block: { expanded: boolean } }).block.expanded, true);
		assert.deepStrictEqual(changes, ['render']);
	});

	test('an edit that does not fit what the window holds reloads the chat', async () => {
		const { server, host, control } = setUp(store);
		server.compact = true;
		server.messages.push(reply('t1', 'a reply that is long enough for edits'));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		(host.messages[1] as IAgentAssistantMessage).segments[0] = { kind: 'text', text: 'drifted' };
		(server.messages[1] as IAgentAssistantMessage).segments[0] = { kind: 'text', text: 'a reply that is long enough for edits, and more' };
		server.publish();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(server.calls.filter(c => c.method === 'session.open').length, 2);
		assert.deepStrictEqual((host.messages[1] as IAgentAssistantMessage).segments[0], { kind: 'text', text: 'a reply that is long enough for edits, and more' });
	});

	test('the chat on screen is told to the server; after a reconnect it reloads first and the rest take turns', async () => {
		const server = new FakeServer();
		store.add({ dispose: () => server.dispose() });
		const client = server.client();
		const controls = Array.from({ length: 7 }, (_, n) => store.add(new RemoteAgentSessionControl({ sessionId: `s${n}`, messages: [], contextUsed: undefined, contextWindow: undefined, recordAssistant: () => { } } as never, client, noStoredImages)));
		for (const control of controls) {
			await control.loadTranscript();
		}
		const shown = controls[6].watch();
		assert.deepStrictEqual(server.calls.filter(c => c.method === 'session.watch').map(c => c.args[0]), [['s6']]);

		let release!: () => void;
		server.openGate = new Promise(resolve => release = resolve);
		const before = server.calls.length;
		server.onDidResync.fire({ newEpoch: true });
		const reopened = () => server.calls.slice(before).filter(c => c.method === 'session.open').length;
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(reopened(), 1 + 4, 'the shown chat, then four of the others at a time');
		release();
		server.openGate = undefined;
		for (let i = 0; i < 20 && reopened() < 7; i++) {
			await new Promise(resolve => setTimeout(resolve, 0));
		}
		assert.strictEqual(reopened(), 7);

		shown.dispose();
		assert.deepStrictEqual(server.calls.filter(c => c.method === 'session.watch').map(c => c.args[0]), [['s6'], []]);
	});

	test('a sent prompt shows at once; the server\'s turn takes over the same rows', async () => {
		const { server, host, control, changes } = setUp(store);
		server.messages.push(reply('t1', 'done', false));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		control.showPendingTurn({ turnId: 't2', text: 'next', mode: 'Agent' });
		assert.deepStrictEqual(host.messages.map(m => m.id), ['t1', 't1', 't2', 't2']);
		assert.deepStrictEqual(changes, ['turnStart']);
		assert.ok(control.isPendingTurn('t2') && control.isRunning, 'Enter now queues behind it');
		const [user, pending] = host.messages.slice(2);

		// A patch from before the turn started applies to the server's messages; the rows stay last.
		(server.messages[1] as IAgentAssistantMessage).segments = [{ kind: 'text', text: 'done!' }];
		server.publish();
		assert.deepStrictEqual(host.messages.map(m => m.id), ['t1', 't1', 't2', 't2']);
		assert.deepStrictEqual((host.messages[1] as IAgentAssistantMessage).segments, [{ kind: 'text', text: 'done!' }]);

		server.messages.push({ kind: 'user', id: 't2', text: 'next' } as IAgentMessage, reply('t2', 'Hi'));
		server.publish();
		assert.strictEqual(host.messages.length, 4);
		assert.strictEqual(host.messages[2], user, 'the prompt on screen is the server\'s now');
		assert.strictEqual(host.messages[3], pending);
		assert.deepStrictEqual((host.messages[3] as IAgentAssistantMessage).segments, [{ kind: 'text', text: 'Hi' }]);
		assert.strictEqual(control.isPendingTurn('t2'), false);

		// Later patches find the transcript where the server has it.
		(server.messages[3] as IAgentAssistantMessage).segments = [{ kind: 'text', text: 'Hi there' }];
		server.publish();
		assert.deepStrictEqual((host.messages[3] as IAgentAssistantMessage).segments, [{ kind: 'text', text: 'Hi there' }]);
		assert.strictEqual(server.calls.filter(c => c.method === 'session.open').length, 1, 'no reopen');
	});

	test('a pending turn the server did not start goes away; none is shown over a live reply', async () => {
		const { server, host, control, changes } = setUp(store);
		server.messages.push(reply('t1', 'done', false));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		control.showPendingTurn({ turnId: 't2', text: 'next', mode: 'Agent' });
		control.dropPendingTurn('t2');
		assert.deepStrictEqual(host.messages.map(m => m.id), ['t1', 't1']);
		assert.deepStrictEqual(changes, ['turnStart', 'render']);

		server.messages[1] = reply('t1', 'working');
		server.publish();
		control.showPendingTurn({ turnId: 't3', text: 'later', mode: 'Agent' });
		assert.deepStrictEqual(host.messages.map(m => m.id), ['t1', 't1']);
		assert.strictEqual(control.isPendingTurn('t3'), false);
	});

	test('a pending turn survives a reopen and is handed over by it', async () => {
		const { server, host, control } = setUp(store);
		server.messages.push(reply('t1', 'done', false));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		control.showPendingTurn({ turnId: 't2', text: 'next', mode: 'Agent' });
		const user = host.messages[2];
		server.messages.push({ kind: 'user', id: 't2', text: 'next' } as IAgentMessage, reply('t2', 'Hi'));
		server.patcher.diff(server.json()); // lost on the way: the next patch does not fit
		(server.messages[3] as IAgentAssistantMessage).segments = [{ kind: 'text', text: 'Hi!' }];
		server.publish();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(host.messages.map(m => m.id), ['t1', 't1', 't2', 't2']);
		assert.strictEqual(host.messages[2], user);
		assert.strictEqual(control.isPendingTurn('t2'), false);
	});

	test('a view\'s own change to the transcript goes to the server; lifecycle events pass through', async () => {
		const { server, host, control, changes } = setUp(store);
		server.messages.push(reply('t1', 'working'));
		server.patcher.reset(server.json());
		await control.loadTranscript();
		let idle = 0;
		store.add(control.onDidBecomeIdle(() => idle++));
		assert.ok(control.isRunning);
		const stopped = host.messages[1] as IAgentAssistantMessage;
		control.forwardRecord({ kind: 'assistant', message: stopped, final: true, status: 'cancelled' });
		control.forwardRecord({ kind: 'truncate', messageId: 't1' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(server.calls.filter(c => c.method !== 'session.open').map(c => [c.method, c.args[0]]), [['session.recordAssistant', 's1'], ['session.truncate', 's1']]);
		server.onSessionEvent.fire({ type: 'change', id: 's1', change: { kind: 'runEnd', aborted: true } });
		server.onSessionEvent.fire({ type: 'idle', id: 's1' });
		server.onSessionEvent.fire({ type: 'idle', id: 'other' });
		assert.deepStrictEqual(changes, ['runEnd']);
		assert.strictEqual(idle, 1);
	});
	test('reads each stored image a transcript names once and puts its bytes in place', async () => {
		const image = (id: string) => ({ id, mime: 'image/png', ref: 'volt-attachment:aa.png', bytes: { $att: 'volt-attachment:aa.png' } });
		const messages = [1, 2, 3].map(n => ({ kind: 'user', id: `t${n}`, text: 'look', mentions: [{ label: 'a.png', kind: 'image', image: image(`i${n}`) }] }));
		const client = {
			whenReady: Promise.resolve(),
			onSessionEvent: Event.None,
			onDidResync: Event.None,
			onDidChangeState: Event.None,
			call: async (method: string) => method === 'session.open' ? { id: 's1', rev: 0, messages, running: false } : undefined,
			send: () => { },
		} as unknown as IAgentServerClientService;
		const reads: string[] = [];
		const bytes = new Uint8Array([1, 2, 3]);
		const history = { getAttachment: async (ref: string) => { reads.push(ref); return { bytes, mime: 'image/png' }; } } as never;
		const host = { sessionId: 's1', messages: [] as IAgentMessage[], contextUsed: undefined, contextWindow: undefined, recordAssistant: () => { } };
		const control = store.add(new RemoteAgentSessionControl(host as never, client, history));
		await control.loadTranscript();
		const loaded = host.messages.map(message => (message as IAgentUserMessage).mentions?.[0].image?.bytes);
		assert.deepStrictEqual(loaded, [bytes, bytes, bytes]);
		assert.strictEqual(reads.length, 3, 'the history service shares the reads of one reference');
	});
});
