/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IOptimisticCommand, isFinalCommandState, OptimisticCommand, OptimisticCommandState } from '../../common/optimistic/optimisticCommand.js';
import { OptimisticEntityStore } from '../../common/optimistic/optimisticEntityStore.js';
import { RemoteCommandQueue, RemoteCommandTimeoutError, retryDelay } from '../../common/optimistic/remoteCommandQueue.js';
import { VoltOptimisticService } from '../../common/optimistic/voltOptimistic.js';

interface IChat {
	readonly title: string;
	readonly pinned?: boolean;
	readonly archived?: boolean;
}

class Disconnected extends Error { }
class Refused extends Error { }
class Stale extends Error { }

/** Lets promise callbacks (and the zero timers behind them) run: a fixed number of turns, no state is read. */
async function settle(rounds = 3): Promise<void> {
	if (rounds > 0) {
		await timeout(0);
		await settle(rounds - 1);
	}
}

suite('Volt optimistic layer', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('command lifecycle', () => {

		test('a command walks created → optimistic → sent → acknowledged and stops there', () => {
			const command = new OptimisticCommand({ kind: 'k', key: 'a', payload: 1 });
			assert.strictEqual(command.state.get(), OptimisticCommandState.Created);
			assert.strictEqual(command.idempotencyKey, command.opId);
			assert.ok(command.transition(OptimisticCommandState.Optimistic));
			assert.ok(command.transition(OptimisticCommandState.Sent));
			assert.ok(command.transition(OptimisticCommandState.Acknowledged));
			assert.ok(isFinalCommandState(command.state.get()));
			// A late failure or a second ack changes nothing.
			assert.strictEqual(command.transition(OptimisticCommandState.Failed), false);
			assert.strictEqual(command.transition(OptimisticCommandState.Acknowledged), false);
			assert.strictEqual(command.state.get(), OptimisticCommandState.Acknowledged);
		});

		test('a failure leads to a retry, a rollback or a conflict, never straight to an ack', () => {
			const command = new OptimisticCommand({ kind: 'k', key: 'a', payload: 1 });
			command.transition(OptimisticCommandState.Optimistic);
			command.transition(OptimisticCommandState.Sent);
			assert.ok(command.transition(OptimisticCommandState.Failed));
			assert.strictEqual(command.transition(OptimisticCommandState.Acknowledged), false);
			assert.ok(command.transition(OptimisticCommandState.Retrying));
			assert.ok(command.transition(OptimisticCommandState.Sent));
			assert.ok(command.transition(OptimisticCommandState.Failed));
			assert.ok(command.transition(OptimisticCommandState.RolledBack));
			assert.ok(isFinalCommandState(command.state.get()));
		});
	});

	suite('entity store', () => {

		function chats(): OptimisticEntityStore<string, IChat> {
			const store = new OptimisticEntityStore<string, IChat>('test');
			disposables.add(store);
			return store;
		}

		test('what is shown is the server value with the pending ops applied in order', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'op1', chat => chat && { ...chat, pinned: true });
			store.apply('a', 'op2', chat => chat && { ...chat, title: `${chat.title}!` });
			assert.deepStrictEqual(store.get('a'), { title: 'one!', pinned: true });
			assert.deepStrictEqual(store.authoritative('a'), { title: 'one' });
			assert.strictEqual(store.pendingCount.get(), 2);
		});

		test('a server update under pending ops is rebased: neither side overwrites the other', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'pin', chat => chat && { ...chat, pinned: true });
			// Another window renamed the chat meanwhile.
			store.setAuthoritative('a', { title: 'renamed elsewhere' }, 2);
			assert.deepStrictEqual(store.get('a'), { title: 'renamed elsewhere', pinned: true });
		});

		test('acks in any order remove only their own op', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'pin', chat => chat && { ...chat, pinned: true });
			store.apply('a', 'archive', chat => chat && { ...chat, archived: true });
			// The later one is answered first.
			assert.ok(store.ack('archive', { value: { title: 'one', archived: true }, version: 2 }));
			assert.deepStrictEqual(store.get('a'), { title: 'one', archived: true, pinned: true });
			assert.ok(store.isPending('pin'));
			assert.ok(store.ack('pin', { value: { title: 'one', archived: true, pinned: true }, version: 3 }));
			assert.deepStrictEqual(store.get('a'), { title: 'one', archived: true, pinned: true });
			assert.strictEqual(store.pendingCount.get(), 0);
		});

		test('a second ack for the same op, and an ack for an unknown one, do nothing', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'pin', chat => chat && { ...chat, pinned: true });
			assert.ok(store.ack('pin', { value: { title: 'one', pinned: true }, version: 2 }));
			let changes = 0;
			disposables.add(store.onDidChange(() => changes++));
			// The repeat carries an older picture of the chat: it must not be applied.
			assert.strictEqual(store.ack('pin', { value: { title: 'stale' }, version: 9 }), false);
			assert.strictEqual(store.ack('never-made'), false);
			assert.ok(store.wasSettled('pin'));
			assert.strictEqual(store.wasSettled('never-made'), false);
			assert.deepStrictEqual(store.get('a'), { title: 'one', pinned: true });
			assert.strictEqual(store.version('a'), 2);
			assert.strictEqual(changes, 0);
		});

		test('server updates that are not newer than what is held are ignored', () => {
			const store = chats();
			assert.ok(store.setAuthoritative('a', { title: 'v3' }, 3));
			assert.strictEqual(store.setAuthoritative('a', { title: 'v2, late' }, 2), false);
			assert.strictEqual(store.setAuthoritative('a', { title: 'v3 again' }, 3), false);
			assert.deepStrictEqual(store.get('a'), { title: 'v3' });
			assert.ok(store.setAuthoritative('a', { title: 'v4' }, 4));
			assert.strictEqual(store.version('a'), 4);
			// An ack carrying an old version removes its op and leaves the newer state.
			store.apply('a', 'op', chat => chat && { ...chat, pinned: true });
			assert.ok(store.ack('op', { value: { title: 'v1' }, version: 1 }));
			assert.deepStrictEqual(store.get('a'), { title: 'v4' });
		});

		test('an op that fails goes alone: a later op that succeeded and server updates since are kept', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'rename', chat => chat && { ...chat, title: 'two' });
			store.apply('a', 'pin', chat => chat && { ...chat, pinned: true });
			// The later op is done by the server; then the earlier one is refused.
			store.ack('pin', { value: { title: 'one', pinned: true }, version: 2 });
			assert.deepStrictEqual(store.get('a'), { title: 'two', pinned: true });
			assert.ok(store.reject('rename'));
			// Not the state from before the rename (`{ title: 'one' }`, unpinned): the pin stays.
			assert.deepStrictEqual(store.get('a'), { title: 'one', pinned: true });
			assert.strictEqual(store.reject('rename'), false);
		});

		test('a failed op leaves the ops still pending after it applied', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'archive', chat => chat && { ...chat, archived: true });
			store.apply('a', 'rename', chat => chat && { ...chat, title: 'two' });
			store.reject('archive');
			assert.deepStrictEqual(store.get('a'), { title: 'two' });
			assert.ok(store.isPending('rename'));
		});

		test('a delete shows at once and comes back when it is refused', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'delete', () => undefined);
			assert.strictEqual(store.get('a'), undefined);
			store.reject('delete');
			assert.deepStrictEqual(store.get('a'), { title: 'one' });
		});

		test('a conflict is told once and takes its op away', () => {
			const store = chats();
			const conflicts: string[] = [];
			disposables.add(store.onDidConflict(conflict => conflicts.push(`${conflict.key}:${conflict.opId}`)));
			store.setAuthoritative('a', { title: 'one' }, 1);
			store.apply('a', 'rename', chat => chat && { ...chat, title: 'mine' });
			assert.ok(store.conflict('rename', 'changed elsewhere'));
			assert.strictEqual(store.conflict('rename'), false);
			assert.deepStrictEqual(conflicts, ['a:rename']);
			assert.deepStrictEqual(store.get('a'), { title: 'one' });
		});

		test('an answered op can stay shown until the server state that has it arrives', async () => {
			const store = chats();
			// Pull mode: the server's values live elsewhere (a mirror); the store only holds the ops.
			let mirror: IChat = { title: 'one' };
			store.apply('a', 'pin', chat => chat && { ...chat, pinned: true });
			assert.deepStrictEqual(store.project('a', mirror), { title: 'one', pinned: true });
			// The answer comes before the mirror is updated: no step back to unpinned in between.
			assert.ok(store.ack('pin', { awaitAuthoritativeMs: 10_000 }));
			assert.deepStrictEqual(store.project('a', mirror), { title: 'one', pinned: true });
			assert.strictEqual(store.ack('pin', { awaitAuthoritativeMs: 10_000 }), false);
			mirror = { title: 'one', pinned: true };
			store.authoritativeChanged('a');
			assert.strictEqual(store.hasPending('a'), false);
			assert.strictEqual(store.project('a', mirror), mirror);

			// The state never arrives (the change changed nothing there): the op goes after the wait.
			store.apply('b', 'pin2', chat => chat && { ...chat, pinned: true });
			store.ack('pin2', { awaitAuthoritativeMs: 5 });
			assert.ok(store.hasPending('b'));
			await timeout(20);
			assert.strictEqual(store.hasPending('b'), false);
		});

		test('readers of one entity are not run for changes to another', () => {
			const store = chats();
			store.setAuthoritative('a', { title: 'a' }, 1);
			store.setAuthoritative('b', { title: 'b' }, 1);
			const seen: (string | undefined)[] = [];
			const a = store.visible('a');
			disposables.add(autorun(reader => seen.push(a.read(reader)?.title)));
			store.apply('b', 'op', chat => chat && { ...chat, title: 'b2' });
			store.setAuthoritative('b', { title: 'b3' }, 2);
			assert.deepStrictEqual(seen, ['a']);
			store.apply('a', 'op2', chat => chat && { ...chat, title: 'a2' });
			assert.deepStrictEqual(seen, ['a', 'a2']);
		});

		test('an entity with nothing pending and nothing from the server is not kept', () => {
			const store = chats();
			store.apply('gone', 'op', () => ({ title: 'new' }));
			assert.deepStrictEqual(store.pendingKeys(), ['gone']);
			store.reject('op');
			assert.deepStrictEqual(store.pendingKeys(), []);
			assert.strictEqual(store.get('gone'), undefined);
			assert.strictEqual(store.hasPending(), false);
		});
	});

	suite('command queue', () => {

		function queueOf(options: ConstructorParameters<typeof RemoteCommandQueue>[0] = {}): RemoteCommandQueue {
			return disposables.add(new RemoteCommandQueue({ backoffBaseMs: 1, backoffMaxMs: 4, random: () => 1, isDisconnect: err => err instanceof Disconnected, ...options }));
		}

		test('one key is sent in order, one at a time; other keys go beside it', async () => {
			const queue = queueOf();
			const log: string[] = [];
			const gates = new Map<string, DeferredPromise<string>>();
			const send = (key: string, name: string) => queue.enqueue<string>({
				kind: name, key, run: () => {
					log.push(`start ${name}`);
					const gate = new DeferredPromise<string>();
					gates.set(name, gate);
					return gate.p;
				},
			});
			const a1 = send('a', 'a1');
			const a2 = send('a', 'a2');
			const b1 = send('b', 'b1');
			// The first of each key is on the wire before enqueue returned; a2 waits for a1.
			assert.deepStrictEqual(log, ['start a1', 'start b1']);
			assert.strictEqual(a1.command.state.get(), OptimisticCommandState.Sent);
			assert.strictEqual(a2.command.state.get(), OptimisticCommandState.Optimistic);
			assert.strictEqual(queue.pendingCount.get(), 3);
			assert.deepStrictEqual(queue.pendingFor('a').map(command => command.kind), ['a1', 'a2']);
			await gates.get('b1')!.complete('b1 done');
			assert.strictEqual(await b1.result, 'b1 done');
			await settle();
			assert.deepStrictEqual(log, ['start a1', 'start b1']);
			await gates.get('a1')!.complete('a1 done');
			assert.strictEqual(await a1.result, 'a1 done');
			await settle();
			assert.deepStrictEqual(log, ['start a1', 'start b1', 'start a2']);
			await gates.get('a2')!.complete('a2 done');
			assert.strictEqual(await a2.result, 'a2 done');
			assert.strictEqual(a2.command.state.get(), OptimisticCommandState.Acknowledged);
			assert.strictEqual(queue.pendingCount.get(), 0);
		});

		test('a retryable failure is sent again with the same idempotency key, after a backoff', async () => {
			const queue = queueOf();
			const keys: string[] = [];
			const states: OptimisticCommandState[] = [];
			let calls = 0;
			const handle = queue.enqueue<string>({
				kind: 'pin', key: 'a', idempotencyKey: 'idem-1',
				isRetryable: err => err instanceof Refused === false,
				run: async command => {
					keys.push(`${command.idempotencyKey}#${command.attempt}`);
					if (++calls < 3) {
						throw new Error('busy');
					}
					return 'ok';
				},
			});
			disposables.add(autorun(reader => states.push(handle.command.state.read(reader))));
			assert.strictEqual(await handle.result, 'ok');
			assert.deepStrictEqual(keys, ['idem-1#1', 'idem-1#2', 'idem-1#3']);
			assert.strictEqual(handle.command.attempt, 3);
			assert.strictEqual(handle.command.error, undefined);
			assert.strictEqual(states.at(-1), OptimisticCommandState.Acknowledged);
			assert.ok(states.includes(OptimisticCommandState.Retrying));
		});

		test('an error that is not retryable fails at once; the commands behind it still go', async () => {
			const queue = queueOf();
			const failed: string[] = [];
			disposables.add(queue.onDidFail(command => failed.push(command.kind)));
			let calls = 0;
			const refused = queue.enqueue<void>({
				kind: 'archive', key: 'a', run: async () => {
					calls++;
					throw new Refused('not allowed');
				},
			});
			const later = queue.enqueue<string>({ kind: 'pin', key: 'a', run: async () => 'pinned' });
			await assert.rejects(refused.result, Refused);
			assert.strictEqual(calls, 1);
			assert.strictEqual(refused.command.state.get(), OptimisticCommandState.Failed);
			assert.ok(refused.command.error instanceof Refused);
			assert.strictEqual(await later.result, 'pinned');
			assert.deepStrictEqual(failed, ['archive']);
			assert.deepStrictEqual(queue.failed.get().map(command => command.kind), ['archive']);
		});

		test('a send that is not answered in time is retried, then fails for good after its attempts', async () => {
			const queue = queueOf({ timeoutMs: 5, maxAttempts: 2 });
			let calls = 0;
			const slow = queue.enqueue<string>({
				kind: 'slow', key: 'a', run: () => {
					calls++;
					return calls === 1 ? new Promise<string>(() => { }) : Promise.resolve('second try');
				},
			});
			assert.strictEqual(await slow.result, 'second try');
			assert.strictEqual(calls, 2);

			const never = queue.enqueue<string>({ kind: 'never', key: 'b', run: () => new Promise<string>(() => { }) });
			await assert.rejects(never.result, RemoteCommandTimeoutError);
			assert.strictEqual(never.command.attempt, 2);
			assert.strictEqual(never.command.state.get(), OptimisticCommandState.Failed);
		});

		test('while the server cannot be reached commands wait; they go out, in order, when it is back', async () => {
			const online = observableValue<boolean>('online', false);
			const queue = queueOf({ online });
			const log: string[] = [];
			const first = queue.enqueue<void>({ kind: 'first', key: 'a', run: async () => { log.push('first'); } });
			const second = queue.enqueue<void>({ kind: 'second', key: 'a', run: async () => { log.push('second'); } });
			await timeout(15);
			assert.deepStrictEqual(log, []);
			assert.strictEqual(first.command.state.get(), OptimisticCommandState.Optimistic);
			assert.strictEqual(first.command.attempt, 0);
			online.set(true, undefined);
			await Promise.all([first.result, second.result]);
			assert.deepStrictEqual(log, ['first', 'second']);
		});

		test('a send lost with the connection is sent again when it is back, however long that takes', async () => {
			const online = observableValue<boolean>('online', true);
			const queue = queueOf({ online, maxAttempts: 1 });
			const sends: string[] = [];
			let drops = 3;
			const handle = queue.enqueue<string>({
				kind: 'submit', key: 'chat', idempotencyKey: 'turn-1',
				run: async command => {
					sends.push(command.idempotencyKey);
					if (drops-- > 0) {
						online.set(false, undefined);
						throw new Disconnected();
					}
					return 'started';
				},
			});
			for (let i = 0; i < 3; i++) {
				await timeout(10);
				// Still waiting: not failed, not dropped, though it may send only once (`maxAttempts`).
				assert.strictEqual(handle.command.state.get(), OptimisticCommandState.Retrying);
				assert.strictEqual(queue.failed.get().length, 0);
				online.set(true, undefined);
			}
			assert.strictEqual(await handle.result, 'started');
			// Every send carried the same key, so a server that saw an earlier one acts once.
			assert.deepStrictEqual(sends, ['turn-1', 'turn-1', 'turn-1', 'turn-1']);
			assert.strictEqual(handle.command.attempt, 1);
			assert.strictEqual(handle.command.sends, 4);
		});

		test('a command that failed for good can be retried by hand or let go', async () => {
			const queue = queueOf({ maxAttempts: 1 });
			const shown = new Set<string>();
			let serverUp = false;
			const make = (name: string) => queue.enqueue<string>({
				kind: name, key: 'a', label: name,
				apply: () => shown.add(name),
				settle: () => shown.delete(name),
				run: async () => {
					if (!serverUp) {
						throw new Refused('down');
					}
					return `${name} done`;
				},
			});
			const one = make('one');
			const two = make('two');
			assert.deepStrictEqual([...shown], ['one', 'two']);
			await assert.rejects(one.result);
			await assert.rejects(two.result);
			// Their effects are off screen; both wait in `failed`.
			assert.deepStrictEqual([...shown], []);
			assert.deepStrictEqual(queue.failed.get().map(command => command.kind), ['one', 'two']);

			serverUp = true;
			const again = queue.retry<string>(one.command.opId);
			assert.deepStrictEqual([...shown], ['one']);
			assert.strictEqual(await again, 'one done');
			assert.strictEqual(one.command.state.get(), OptimisticCommandState.Acknowledged);
			assert.deepStrictEqual([...shown], []);
			assert.strictEqual(queue.retry(one.command.opId), undefined);

			assert.ok(queue.dismiss(two.command.opId));
			assert.strictEqual(two.command.state.get(), OptimisticCommandState.RolledBack);
			assert.strictEqual(queue.dismiss(two.command.opId), false);
			assert.deepStrictEqual(queue.failed.get(), []);
		});

		test('a conflict ends the command and is told once', async () => {
			const queue = queueOf();
			const conflicts: IOptimisticCommand[] = [];
			disposables.add(queue.onDidConflict(command => conflicts.push(command)));
			const outcomes: string[] = [];
			const handle = queue.enqueue<void>({
				kind: 'rename', key: 'a',
				isConflict: err => err instanceof Stale,
				settle: (_command, outcome) => outcomes.push(outcome),
				run: async () => { throw new Stale(); },
			});
			await assert.rejects(handle.result, Stale);
			assert.strictEqual(handle.command.state.get(), OptimisticCommandState.Conflict);
			assert.strictEqual(conflicts.length, 1);
			assert.deepStrictEqual(outcomes, ['conflict']);
			assert.deepStrictEqual(queue.failed.get(), []);
			assert.strictEqual(queue.retry(handle.command.opId), undefined);
		});

		test('disposing ends what was waiting without sending it', async () => {
			const queue = new RemoteCommandQueue();
			const gate = new DeferredPromise<void>();
			let sent = 0;
			const running = queue.enqueue<void>({ kind: 'running', key: 'a', run: () => { sent++; return gate.p; } });
			const waiting = queue.enqueue<void>({ kind: 'waiting', key: 'a', run: async () => { sent++; } });
			queue.dispose();
			await assert.rejects(waiting.result, CancellationError);
			await gate.complete();
			await assert.rejects(running.result, CancellationError);
			assert.strictEqual(sent, 1);
			await assert.rejects(queue.enqueue<void>({ kind: 'late', key: 'a', run: async () => { sent++; } }).result, CancellationError);
			assert.strictEqual(sent, 1);
		});

		test('retries wait longer each time, within the cap, spread by the jitter', () => {
			assert.strictEqual(retryDelay(1, 100, 1000, () => 1), 100);
			assert.strictEqual(retryDelay(2, 100, 1000, () => 1), 200);
			assert.strictEqual(retryDelay(3, 100, 1000, () => 1), 400);
			assert.strictEqual(retryDelay(9, 100, 1000, () => 1), 1000);
			assert.strictEqual(retryDelay(3, 100, 1000, () => 0), 200);
			const spread = retryDelay(3, 100, 1000, () => 0.5);
			assert.ok(spread > 200 && spread < 400);
		});
	});

	suite('service', () => {

		function service(): VoltOptimisticService {
			return disposables.add(new VoltOptimisticService({ backoffBaseMs: 1, backoffMaxMs: 2, random: () => 1 }));
		}

		test('a change shows before the server answers, and the server state takes over with the answer', async () => {
			const optimistic = service();
			const store = optimistic.store<IChat>('chats');
			assert.strictEqual(optimistic.store<IChat>('chats'), store);
			store.setAuthoritative('a', { title: 'one' }, 1);
			const gate = new DeferredPromise<IChat>();
			const pinned = optimistic.change<IChat, IChat>({
				store, entity: 'a', kind: 'pin',
				reduce: chat => chat && { ...chat, pinned: true },
				authoritative: value => ({ value, version: 2 }),
				run: () => gate.p,
			});
			assert.deepStrictEqual(store.get('a'), { title: 'one', pinned: true });
			assert.deepStrictEqual(store.authoritative('a'), { title: 'one' });
			await gate.complete({ title: 'one', pinned: true });
			await pinned;
			assert.deepStrictEqual(store.authoritative('a'), { title: 'one', pinned: true });
			assert.strictEqual(store.hasPending('a'), false);
		});

		test('with the server slow, two changes show at once; the first failing leaves the second', async () => {
			const optimistic = service();
			const store = optimistic.store<IChat>('chats');
			store.setAuthoritative('a', { title: 'one' }, 1);
			const renameGate = new DeferredPromise<void>();
			const pinGate = new DeferredPromise<void>();
			const rename = optimistic.change<IChat, void>({ store, entity: 'a', lane: 'a:title', kind: 'rename', reduce: chat => chat && { ...chat, title: 'two' }, run: () => renameGate.p });
			const pin = optimistic.change<IChat, void>({ store, entity: 'a', lane: 'a:pin', kind: 'pin', reduce: chat => chat && { ...chat, pinned: true }, run: () => pinGate.p });
			// Both are on screen although neither call has been answered.
			assert.deepStrictEqual(store.get('a'), { title: 'two', pinned: true });
			// The later one succeeds first; the server's state comes with its own update.
			await pinGate.complete();
			await pin;
			store.setAuthoritative('a', { title: 'one', pinned: true }, 2);
			assert.deepStrictEqual(store.get('a'), { title: 'two', pinned: true });
			await renameGate.error(new Refused('no'));
			await assert.rejects(rename, Refused);
			// The rename went back; the pin that succeeded after it was made stays.
			assert.deepStrictEqual(store.get('a'), { title: 'one', pinned: true });
		});

		test('commands wait for the connection and are sent again when a send was lost with it', async () => {
			const optimistic = service();
			const online = observableValue<boolean>('online', false);
			optimistic.setConnection({ online, isDisconnect: err => err instanceof Disconnected });
			assert.strictEqual(optimistic.online.get(), false);
			const store = optimistic.store<IChat>('chats');
			store.setAuthoritative('a', { title: 'one' }, 1);
			const sends: string[] = [];
			let drop = true;
			const handle = optimistic.changeWithHandle<IChat, void>({
				store, entity: 'a', kind: 'archive', idempotencyKey: 'archive-a',
				reduce: chat => chat && { ...chat, archived: true },
				run: async command => {
					sends.push(command.idempotencyKey);
					if (drop) {
						drop = false;
						online.set(false, undefined);
						throw new Disconnected();
					}
				},
			});
			// Offline: shown, not sent.
			assert.deepStrictEqual(store.get('a'), { title: 'one', archived: true });
			await timeout(10);
			assert.deepStrictEqual(sends, []);
			online.set(true, undefined);
			await timeout(10);
			// Sent, lost with the connection: still shown, waiting for it.
			assert.deepStrictEqual(sends, ['archive-a']);
			assert.deepStrictEqual(store.get('a'), { title: 'one', archived: true });
			online.set(true, undefined);
			await handle.result;
			assert.deepStrictEqual(sends, ['archive-a', 'archive-a']);
			assert.strictEqual(handle.command.state.get(), OptimisticCommandState.Acknowledged);
			assert.strictEqual(store.hasPending('a'), false);
		});

		test('a conflict takes the change back and the store tells it once', async () => {
			const optimistic = service();
			const store = optimistic.store<IChat>('chats');
			const conflicts: string[] = [];
			disposables.add(store.onDidConflict(conflict => conflicts.push(conflict.key)));
			store.setAuthoritative('a', { title: 'one' }, 1);
			const rename = optimistic.change<IChat, void>({
				store, entity: 'a', kind: 'rename',
				reduce: chat => chat && { ...chat, title: 'mine' },
				isConflict: err => err instanceof Stale,
				run: async () => { throw new Stale(); },
			});
			await assert.rejects(rename, Stale);
			assert.deepStrictEqual(conflicts, ['a']);
			assert.deepStrictEqual(store.get('a'), { title: 'one' });
		});
	});
});
