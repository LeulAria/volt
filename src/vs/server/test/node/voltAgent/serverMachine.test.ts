/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { DEFAULT_AWAKE_PREFS, IAwakeState, LidCapability } from '../../../../platform/voltAwake/common/voltAwake.js';
import { UnsupportedLidBackend } from '../../../../platform/voltAwake/node/awakeBackend.js';
import { IAwakePowerHost, VoltAwakeService } from '../../../../platform/voltAwake/node/voltAwakeService.js';
import { awakeChannel } from '../../../node/voltAgent/serverMachine.js';

interface IPage { readonly name: string }

const PREFS = { ...DEFAULT_AWAKE_PREFS, graceMinutes: 0 };

suite('Agent server: Lid-Closed Mode for browser pages', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create() {
		const blocker: boolean[] = [];
		const power: IAwakePowerHost = { onDidChange: Event.None, isOnBattery: () => false, thermal: () => 'unknown', setIdleBlocker: on => blocker.push(on), dispose: () => undefined };
		const service = store.add(new VoltAwakeService(power, new NullLogService(), new UnsupportedLidBackend('no lid')));
		const gone = store.add(new Emitter<{ readonly ctx: IPage }>());
		const channel = awakeChannel<IPage>(service, { onDidRemoveConnection: gone.event }, store.add(new DisposableStore()));
		const state = async () => {
			for (let i = 0; i < 5; i++) {
				await channel.call<LidCapability>({ name: 'probe' }, 'refreshCapability', []);
			}
			return channel.call<IAwakeState>({ name: 'probe' }, 'getState', []);
		};
		return { blocker, channel, gone, state };
	}

	test('each page has its own lease, whatever window id it sends', async () => {
		const { channel, state } = create();
		const phone: IPage = { name: 'phone' };
		const laptop: IPage = { name: 'laptop' };
		// Both send window id 0: neither overwrites the other.
		await channel.call(phone, 'setLease', [0, { working: 1, waitingOnUser: 0 }, PREFS]);
		await channel.call(laptop, 'setLease', [0, { working: 2, waitingOnUser: 0 }, PREFS]);
		assert.strictEqual((await state()).working, 3);
		await channel.call(phone, 'setLease', [0, { working: 0, waitingOnUser: 0 }, PREFS]);
		assert.strictEqual((await state()).working, 2);
	});

	test('a page that disconnects stops keeping the computer awake', async () => {
		const { blocker, channel, gone, state } = create();
		const page: IPage = { name: 'page' };
		await channel.call(page, 'setLease', [7, { working: 1, waitingOnUser: 0 }, PREFS]);
		assert.strictEqual((await state()).tier, 'idle');
		assert.deepStrictEqual(blocker, [true]);
		gone.fire({ ctx: page });
		assert.strictEqual((await state()).tier, 'none');
		assert.deepStrictEqual(blocker, [true, false]);
	});
});
