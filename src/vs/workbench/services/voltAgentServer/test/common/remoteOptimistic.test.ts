/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CollectionMirror } from '../../../../../platform/voltAgentServer/common/collections.js';
import { AgentServerConnectionState } from '../../../../../platform/voltAgentServer/common/connection.js';
import { AgentServerRemoteError } from '../../../../../platform/voltAgentServer/common/protocol.js';
import { IAgentSessionMeta } from '../../../voltRuntime/common/history/agentHistory.js';
import { VoltOptimisticService } from '../../../voltRuntime/common/optimistic/voltOptimistic.js';
import { IOrchSubmitResult } from '../../../voltRuntime/common/orchestration/orchestrator.js';
import { IAgentServerClientService } from '../../common/agentServerClient.js';
import { RemoteAgentHistoryService } from '../../common/remoteAgentHistoryService.js';
import { RemoteAgentOrchestratorService } from '../../common/remoteAgentOrchestratorService.js';
import { RemoteAgentRuntimeService } from '../../common/remoteAgentRuntimeService.js';

interface ICall {
	readonly method: string;
	readonly args: readonly unknown[];
	readonly answer: DeferredPromise<unknown>;
}

/**
 * An agent server that answers only when the test says so: every call is held, as on a slow link,
 * and its collections change only when the test publishes them.
 */
class SlowServer {

	readonly mirror = new CollectionMirror();
	readonly calls: ICall[] = [];
	private readonly state = new Emitter<AgentServerConnectionState>();
	private readonly connection = { isOpen: true };

	constructor(store: Pick<DisposableStore, 'add'>) {
		store.add(this.state);
		store.add({ dispose: () => this.mirror.dispose() });
	}

	client(): IAgentServerClientService {
		return {
			mirror: this.mirror,
			whenReady: Promise.resolve(),
			isReady: true,
			connection: this.connection,
			onDidChangeState: this.state.event,
			onDidChangeCollection: this.mirror.onDidChange,
			onDidResync: Event.None,
			onDidConnect: Event.None,
			onSessionEvent: Event.None,
			onRuntimeEvent: Event.None,
			onHostToolsEvent: Event.None,
			onServerEvent: Event.None,
			call: (method: string, ...args: unknown[]) => {
				const answer = new DeferredPromise<unknown>();
				this.calls.push({ method, args, answer });
				return answer.p;
			},
			send: (method: string, ...args: unknown[]) => {
				this.calls.push({ method, args, answer: new DeferredPromise<unknown>() });
			},
			registerHandler: () => ({ dispose() { } }),
		} as unknown as IAgentServerClientService;
	}

	publish(col: string, put: Record<string, unknown>, del?: readonly string[]): void {
		this.mirror.applyDelta({ col, put, del });
	}

	/** The socket drops: calls on their way are rejected as the connection does it. */
	drop(): void {
		this.connection.isOpen = false;
		this.state.fire('connecting');
		for (const call of this.calls) {
			if (!call.answer.isSettled) {
				void call.answer.error(new AgentServerRemoteError('Disconnected', 'dropped'));
			}
		}
	}

	reconnect(): void {
		this.connection.isOpen = true;
		this.state.fire('open');
	}

	named(method: string): ICall[] {
		return this.calls.filter(call => call.method === method);
	}
}

function chat(id: string, extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id, title: id.toUpperCase(), createdAt: 1, updatedAt: 1, workspaceId: 'w', workspaceLabel: 'w', turnCount: 1, preview: '', status: 'idle', ...extra } as IAgentSessionMeta;
}

/** Lets promise callbacks (and the zero timers behind them) run: a fixed number of turns, no state is read. */
async function turns(count = 4): Promise<void> {
	if (count > 0) {
		await timeout(0);
		await turns(count - 1);
	}
}

suite('Remote agent services: optimistic changes', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const server = new SlowServer(disposables);
		const optimistic = disposables.add(new VoltOptimisticService({ backoffBaseMs: 1, backoffMaxMs: 2 }));
		return { server, optimistic, client: server.client() };
	}

	function historyOf(client: IAgentServerClientService, optimistic: VoltOptimisticService): RemoteAgentHistoryService {
		const workspace = { getWorkspace: () => ({ id: 'w', folders: [], configuration: undefined }) };
		const environment = { userRoamingDataHome: URI.file('/user') };
		const scope = { onDidChange: Event.None, showsSession: () => true, claimSession: () => { } };
		return disposables.add(new RemoteAgentHistoryService(client, workspace as never, environment as never, scope as never, optimistic));
	}

	test('pin and archive show before the server answers, and stay until its index arrives', async () => {
		const { server, optimistic, client } = setup();
		server.publish('history', { a: chat('a'), b: chat('b') });
		const history = historyOf(client, optimistic);
		let changes = 0;
		disposables.add(history.onDidChange(() => changes++));

		const pinned = history.setPinned('a', true);
		// No answer yet: the list already has it, and was told once.
		assert.strictEqual(history.get('a')?.pinned, true);
		assert.strictEqual(history.list().find(meta => meta.id === 'a')?.pinned, true);
		assert.strictEqual(changes, 1);
		assert.deepStrictEqual(server.calls.map(call => [call.method, ...call.args]), [['history.setPinned', 'a', true]]);

		// A second change to the same chat shows on top of the first and waits its turn on the wire.
		const archived = history.setArchived('a', true);
		assert.deepStrictEqual([history.get('a')?.archived, history.get('a')?.pinned], [true, false]);
		assert.strictEqual(server.calls.length, 1);
		assert.strictEqual(history.get('b')?.archived, undefined);

		// The server answers the pin; its index follows a moment later. Nothing steps back in between.
		await server.calls[0].answer.complete(undefined);
		await pinned;
		await turns();
		assert.deepStrictEqual([history.get('a')?.archived, history.get('a')?.pinned], [true, false]);
		assert.deepStrictEqual(server.calls.map(call => call.method), ['history.setPinned', 'history.setArchived']);
		server.publish('history', { a: chat('a', { pinned: true }) });
		assert.deepStrictEqual([history.get('a')?.archived, history.get('a')?.pinned], [true, false]);

		await server.calls[1].answer.complete(undefined);
		await archived;
		assert.strictEqual(history.get('a')?.archived, true, 'answered, index not here yet');
		server.publish('history', { a: chat('a', { archived: true, pinned: false }) });
		assert.strictEqual(optimistic.store('history').hasPending(), false);
		assert.deepStrictEqual(history.get('a'), chat('a', { archived: true, pinned: false }));
	});

	test('a change the server refuses goes back alone; a later one that it took stays', async () => {
		const { server, optimistic, client } = setup();
		server.publish('history', { a: chat('a') });
		const history = historyOf(client, optimistic);

		const renamed = history.rename('a', 'Mine');
		const pinned = history.setPinned('a', true);
		assert.deepStrictEqual([history.get('a')?.title, history.get('a')?.pinned], ['Mine', true]);

		await server.calls[0].answer.error(new AgentServerRemoteError('Error', 'The chat is read-only.'));
		await assert.rejects(renamed, /read-only/);
		// The name is the server's again; the pin, made after it, is untouched and now on its way.
		assert.deepStrictEqual([history.get('a')?.title, history.get('a')?.pinned], ['A', true]);
		await turns();
		assert.deepStrictEqual(server.calls.map(call => call.method), ['history.rename', 'history.setPinned']);
		await server.calls[1].answer.complete(undefined);
		await pinned;
		server.publish('history', { a: chat('a', { pinned: true }) });
		assert.deepStrictEqual(history.get('a'), chat('a', { pinned: true }));
		assert.deepStrictEqual(optimistic.commands.failed.get().map(command => command.kind), ['history.rename']);
	});

	test('a deleted chat leaves the lists at once and is back when the delete fails', async () => {
		const { server, optimistic, client } = setup();
		server.publish('history', { a: chat('a'), b: chat('b') });
		const history = historyOf(client, optimistic);

		const deleted = history.delete('a');
		assert.deepStrictEqual(history.list().map(meta => meta.id), ['b']);
		assert.strictEqual(history.get('a'), undefined);
		assert.strictEqual(history.has('a'), false);
		await server.calls[0].answer.error(new AgentServerRemoteError('Error', 'busy'));
		await assert.rejects(deleted, /busy/);
		assert.deepStrictEqual(history.list().map(meta => meta.id).sort(), ['a', 'b']);
		assert.strictEqual(history.has('a'), true);
	});

	test('Mark All as Read reads at once; each chat is the server\'s again once its index has it', async () => {
		const { server, optimistic, client } = setup();
		server.publish('history', { a: chat('a', { unread: true }), b: chat('b', { unread: true }), c: chat('c') });
		const history = historyOf(client, optimistic);

		const read = history.markAllRead();
		assert.deepStrictEqual(history.list().filter(meta => meta.unread), []);
		await server.calls[0].answer.complete(undefined);
		await read;
		assert.deepStrictEqual(history.list().filter(meta => meta.unread), []);
		server.publish('history', { a: chat('a'), b: chat('b') });
		assert.strictEqual(optimistic.store('history').hasPending(), false);
	});

	test('a change lost with the connection is sent again when it is back, and shows all along', async () => {
		const { server, optimistic, client } = setup();
		server.publish('history', { a: chat('a') });
		const history = historyOf(client, optimistic);

		const pinned = history.setPinned('a', true);
		server.drop();
		await turns();
		assert.strictEqual(history.get('a')?.pinned, true);
		assert.strictEqual(server.calls.length, 1, 'nothing is sent while the connection is down');
		assert.deepStrictEqual(optimistic.commands.failed.get(), []);

		server.reconnect();
		await turns();
		assert.deepStrictEqual(server.calls.map(call => [call.method, ...call.args]), [['history.setPinned', 'a', true], ['history.setPinned', 'a', true]]);
		await server.calls[1].answer.complete(undefined);
		await pinned;
		assert.strictEqual(history.get('a')?.pinned, true);
	});

	test('a draft is written once typing stops, the newest only; a cleared one goes at once', async () => {
		const { server, optimistic, client } = setup();
		server.publish('history', { a: chat('a') });
		const history = historyOf(client, optimistic);
		const handle = history.open('a');

		for (const text of ['h', 'he', 'hel', 'hell', 'hello']) {
			handle.saveDraft({ text, mentions: [], queue: [] } as never);
		}
		assert.strictEqual(server.calls.length, 0, 'typing sends nothing');
		// Leaving the chat writes what was typed last, before the flush.
		const flushed = handle.flush();
		await turns();
		assert.deepStrictEqual(server.calls.map(call => [call.method, (call.args[1] as { text?: string } | undefined)?.text]), [['history.handle.saveDraft', 'hello']]);
		await server.calls[0].answer.complete(undefined);
		await turns();
		assert.deepStrictEqual(server.calls.map(call => call.method), ['history.handle.saveDraft', 'history.handle.flush']);
		await server.calls[1].answer.complete(undefined);
		await flushed;

		// Sent: the draft is cleared on the server now, not after a pause.
		handle.saveDraft({ text: 'again', mentions: [], queue: [] } as never);
		handle.saveDraft(undefined);
		await turns();
		assert.deepStrictEqual(server.calls.slice(2).map(call => [call.method, call.args[1]]), [['history.handle.saveDraft', undefined]]);
		await server.calls[2].answer.complete(undefined);
	});

	test('a model picked reads back at once and does not step back while the server catches up', async () => {
		const { server, optimistic, client } = setup();
		server.publish('runtime', { activeCatalogRef: 'model-1', modelOptions: { 'model-1': { reasoning: 'low' } } });
		const runtime = disposables.add(new RemoteAgentRuntimeService(client, optimistic));
		let activeChanges = 0;
		disposables.add(runtime.onDidChangeActiveCatalog(() => activeChanges++));

		const picked = runtime.setActiveCatalogRef('model-2');
		assert.strictEqual(runtime.getActiveCatalogRef(), 'model-2');
		assert.strictEqual(activeChanges, 1);
		// A second pick before the first was answered: the last one is what shows, and what the server ends on.
		const pickedAgain = runtime.setActiveCatalogRef('model-3');
		assert.strictEqual(runtime.getActiveCatalogRef(), 'model-3');
		assert.strictEqual(server.calls.length, 1);

		await server.calls[0].answer.complete(undefined);
		await picked;
		await turns();
		server.publish('runtime', { activeCatalogRef: 'model-2' });
		assert.strictEqual(runtime.getActiveCatalogRef(), 'model-3', 'the server is one pick behind: the newer pick still shows');
		assert.deepStrictEqual(server.calls.map(call => call.args[0]), ['model-2', 'model-3']);
		await server.calls[1].answer.complete(undefined);
		await pickedAgain;
		assert.strictEqual(runtime.getActiveCatalogRef(), 'model-3');
		server.publish('runtime', { activeCatalogRef: 'model-3' });
		assert.strictEqual(optimistic.store('runtime').hasPending(), false);
		assert.strictEqual(runtime.getActiveCatalogRef(), 'model-3');

		// Effort changes the same way, and leaves other models' options alone.
		const effort = runtime.setModelOptions('model-3', { reasoning: 'high' } as never);
		assert.deepStrictEqual(runtime.getModelOptions('model-3'), { reasoning: 'high' });
		assert.deepStrictEqual(runtime.getModelOptions('model-1'), { reasoning: 'low' });
		await server.calls[2].answer.error(new AgentServerRemoteError('Error', 'no such option'));
		await assert.rejects(effort, /no such option/);
		assert.deepStrictEqual(runtime.getModelOptions('model-3'), {});
	});

	test('queue commands of one chat go out in order with an id, and the same id again after a drop', async () => {
		const { server, optimistic, client } = setup();
		const orchestrator = disposables.add(new RemoteAgentOrchestratorService(client, optimistic));

		const removed = orchestrator.dispatch({ type: 'queue.remove', threadId: 't1', itemId: 'q1' });
		const cleared = orchestrator.dispatch({ type: 'queue.clear', threadId: 't1' });
		const other = orchestrator.dispatch({ type: 'queue.clear', threadId: 't2' });
		// The first of each chat is on the wire before dispatch returned; the second of t1 waits.
		assert.deepStrictEqual(server.calls.map(call => (call.args[0] as { type: string; threadId: string }).threadId), ['t1', 't2']);
		const id = (server.calls[0].args[0] as { id?: string }).id;
		assert.ok(id);

		server.drop();
		await turns();
		server.reconnect();
		await turns();
		const resent = server.calls.slice(2).map(call => call.args[0] as { type: string; threadId: string; id: string });
		assert.deepStrictEqual(resent.map(command => [command.type, command.threadId]).sort(), [['queue.clear', 't2'], ['queue.remove', 't1']]);
		assert.strictEqual(resent.find(command => command.threadId === 't1')?.id, id, 'the orchestrator keeps a receipt per id: the repeat acts once');

		for (const call of server.calls.slice(2)) {
			await call.answer.complete([]);
		}
		await Promise.all([removed, other]);
		await turns();
		assert.deepStrictEqual((server.calls.at(-1)!.args[0] as { type: string }).type, 'queue.clear');
		await server.calls.at(-1)!.answer.complete([]);
		await cleared;
	});

	test('a prompt sent as the connection drops is sent again, not lost and not started twice', async () => {
		const { server, optimistic, client } = setup();
		const orchestrator = disposables.add(new RemoteAgentOrchestratorService(client, optimistic));

		const sent = orchestrator.submit('t1', { text: 'hello' }, 'auto', 'turn-1');
		assert.deepStrictEqual(server.calls.map(call => [call.method, ...call.args]), [['orchestrator.submit', 't1', { text: 'hello' }, 'auto', 'turn-1', 'submit:turn-1']]);
		let result: IOrchSubmitResult | undefined;
		void sent.then(value => result = value);

		server.drop();
		await turns();
		assert.strictEqual(result, undefined, 'still on its way: the composer does not get it back');
		assert.strictEqual(server.calls.length, 1);

		server.reconnect();
		await turns();
		assert.deepStrictEqual(server.calls[1].args, ['t1', { text: 'hello' }, 'auto', 'turn-1', 'submit:turn-1']);
		// The first send had arrived: the server says so, and the chat shows what became of it.
		server.publish('orch.threads', { t1: { id: 't1', queue: [], active: { id: 'turn-1' } } });
		await server.calls[1].answer.complete({ outcome: 'duplicate' });
		assert.deepStrictEqual(await sent, { outcome: 'started' });
	});
});
