/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ChannelServer, IMessagePassingProtocol, IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { VOLT_RENDER_HELPER_CONTROL_CHANNEL } from '../../common/voltRenderHelper.js';
import { IRenderHelperProcess, VoltRenderHelper } from '../../node/renderHelper.js';

/** A helper process that is not one: the same base64 messages, answered by a channel server here. */
class FakeHelper {
	readonly calls: string[] = [];
	readonly ticks = new Emitter<number>();
	busy = false;
	killed = false;
	private readonly toChild = new Emitter<string>();
	private readonly toParent = new Emitter<string>();
	private readonly exited = new Emitter<string>();
	private readonly server: ChannelServer<string>;
	readonly process: IRenderHelperProcess;

	constructor() {
		const protocol: IMessagePassingProtocol = {
			// A pipe: what the helper says arrives later (its first message is sent as it starts, before anyone listens here).
			send: buffer => {
				const message = Buffer.from(buffer.buffer).toString('base64');
				queueMicrotask(() => this.toParent.fire(message));
			},
			onMessage: Event.map(this.toChild.event, message => VSBuffer.wrap(Buffer.from(message, 'base64'))),
		};
		this.server = new ChannelServer(protocol, 'helper');
		const work: IServerChannel<string> = {
			call: async <T>(_ctx: string, command: string, arg?: unknown): Promise<T> => {
				this.calls.push(`${command}:${JSON.stringify(arg)}`);
				if (command === 'hang') {
					return new Promise<T>(() => { });
				}
				return `${command} done` as T;
			},
			listen: <T>(_ctx: string, event: string): Event<T> => {
				assert.strictEqual(event, 'onTick');
				return this.ticks.event as Event<unknown> as Event<T>;
			},
		};
		this.server.registerChannel('work', work);
		this.server.registerChannel(VOLT_RENDER_HELPER_CONTROL_CHANNEL, {
			call: async <T>(): Promise<T> => this.busy as T,
			listen: () => Event.None,
		});
		this.process = {
			send: message => {
				if (!this.killed) {
					// A pipe: the message arrives later.
					queueMicrotask(() => this.toChild.fire(message));
				}
			},
			onMessage: this.toParent.event,
			onExit: this.exited.event,
			kill: () => this.exit('killed'),
		};
	}

	exit(why: string): void {
		if (!this.killed) {
			this.killed = true;
			this.exited.fire(why);
		}
	}

	dispose(): void {
		this.server.dispose();
		this.ticks.dispose();
		this.toChild.dispose();
		this.toParent.dispose();
		this.exited.dispose();
	}
}

suite('Volt render helper (agent server side)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(idleMs = 60_000): { helper: VoltRenderHelper; started: FakeHelper[] } {
		const started: FakeHelper[] = [];
		const fakes = store.add(new DisposableStore());
		const helper = store.add(new VoltRenderHelper({
			idleMs,
			start: () => {
				const fake = fakes.add(new FakeHelper());
				started.push(fake);
				return fake.process;
			},
		}));
		return { helper, started };
	}

	test('starts with the first call and is reused by the next', async () => {
		const { helper, started } = setup();
		const channel = helper.getChannel('work');
		assert.strictEqual(helper.isRunning, false);
		assert.strictEqual(started.length, 0, 'getting a channel starts nothing');
		assert.strictEqual(await channel.call('capture', [{ width: 600 }]), 'capture done');
		assert.strictEqual(await channel.call('printPdf', [1]), 'printPdf done');
		assert.strictEqual(started.length, 1);
		assert.deepStrictEqual(started[0].calls, ['capture:[{"width":600}]', 'printPdf:[1]']);
	});

	test('a sticky command starts nothing; every helper gets its last arguments when it starts', async () => {
		const { helper, started } = setup();
		const channel = helper.getChannel('work', { sticky: ['setTheme'] });
		await channel.call('setTheme', ['dark']);
		await channel.call('setTheme', ['light']);
		assert.strictEqual(started.length, 0);
		await channel.call('run');
		assert.deepStrictEqual(started[0].calls, ['setTheme:["light"]', 'run:undefined']);
		// While it runs, a change goes straight to it.
		await channel.call('setTheme', ['blue']);
		assert.strictEqual(started[0].calls.at(-1), 'setTheme:["blue"]');
	});

	test('a helper that died is replaced by the next call, and what ran in it fails', async () => {
		const { helper, started } = setup();
		const channel = helper.getChannel('work');
		await channel.call('one');
		const hanging = channel.call('hang').then(() => 'answered', () => 'failed');
		await timeout(5);
		started[0].exit('crashed');
		assert.strictEqual(await hanging, 'failed');
		assert.strictEqual(helper.isRunning, false);
		assert.strictEqual(await channel.call('two'), 'two done');
		assert.strictEqual(started.length, 2);
		assert.deepStrictEqual(started[1].calls, ['two:undefined']);
	});

	test('events come from whichever helper runs, and listening starts none', async () => {
		const { helper, started } = setup();
		const channel = helper.getChannel('work');
		const seen: number[] = [];
		store.add(channel.listen<number>('onTick')(value => seen.push(value)));
		assert.strictEqual(started.length, 0);
		await channel.call('one');
		await timeout(5);
		started[0].ticks.fire(1);
		await timeout(5);
		started[0].exit('crashed');
		await channel.call('two');
		await timeout(5);
		started[1].ticks.fire(2);
		await timeout(5);
		assert.deepStrictEqual(seen, [1, 2]);
	});

	test('stops when idle, but not with a page open or after a pinning call', async () => {
		const { helper, started } = setup(15);
		const channel = helper.getChannel('work', { pin: ['address'] });
		await channel.call('one');
		started[0].busy = true;
		await timeout(60);
		assert.strictEqual(helper.isRunning, true, 'a page is open in it');
		started[0].busy = false;
		await timeout(60);
		assert.strictEqual(helper.isRunning, false);
		assert.strictEqual(started[0].killed, true);

		await channel.call('address');
		await timeout(60);
		assert.strictEqual(helper.isRunning, true, 'a film is served from it');
		assert.strictEqual(started.length, 2);
	});

	test('closing it stops the helper and refuses more work', async () => {
		const { helper, started } = setup();
		const channel = helper.getChannel('work');
		await channel.call('one');
		helper.dispose();
		assert.strictEqual(started[0].killed, true);
		await assert.rejects(() => channel.call('two'));
		assert.strictEqual(started.length, 1);
	});
});
