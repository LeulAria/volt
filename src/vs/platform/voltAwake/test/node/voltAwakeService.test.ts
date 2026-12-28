/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { AwakeThermalState, DEFAULT_AWAKE_PREFS, IAwakePrefs, LidCapability, parsePmsetBattery, parseSysfsBatteries, parseWin32Battery } from '../../common/voltAwake.js';
import { IAwakeLidBackend } from '../../node/awakeBackend.js';
import { AwakeExec } from '../../node/awakeExec.js';
import { idleBlockerCommand, ServerPowerHost } from '../../node/awakeServerPower.js';
import { IAwakePowerHost, VoltAwakeService } from '../../node/voltAwakeService.js';

class FakePower implements IAwakePowerHost {
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;
	onBattery = false;
	percent: number | undefined;
	readsBattery = false;
	heat: AwakeThermalState = 'nominal';
	blocker: boolean[] = [];
	isOnBattery(): boolean { return this.onBattery; }
	thermal(): AwakeThermalState { return this.heat; }
	get batteryPercent(): (() => number | undefined) | undefined { return this.readsBattery ? () => this.percent : undefined; }
	setIdleBlocker(on: boolean): void { this.blocker.push(on); }
	fire(): void { this._onDidChange.fire(); }
	dispose(): void { this._onDidChange.dispose(); }
}

class FakeBackend implements IAwakeLidBackend {
	readonly onDidChangeLid = Event.None;
	capability: LidCapability = { kind: 'ready' };
	calls: string[] = [];
	async probe(): Promise<LidCapability> { return this.capability; }
	async reconcile(): Promise<void> { this.calls.push('reconcile'); }
	async hold(): Promise<boolean> { this.calls.push('hold'); return true; }
	async renew(): Promise<void> { this.calls.push('renew'); }
	async release(): Promise<void> { this.calls.push('release'); }
	async setUp(): Promise<void> { this.calls.push('setUp'); }
	async removeSetup(): Promise<void> { this.calls.push('removeSetup'); }
	dispose(): void { }
}

const NO_GRACE: IAwakePrefs = { ...DEFAULT_AWAKE_PREFS, graceMinutes: 0 };

/** Waits until the service has applied what it was told (its work is queued). */
async function settled(service: VoltAwakeService): Promise<void> {
	for (let i = 0; i < 5; i++) {
		await service.refreshCapability();
	}
}

suite('Volt awake service (shared by the app and the agent server)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(power = new FakePower(), backend = new FakeBackend()) {
		return { power, backend, service: store.add(new VoltAwakeService(power, new NullLogService(), backend)) };
	}

	test('a working lease holds idle sleep and the lid; an idle one lets go', async () => {
		const { power, backend, service } = create();
		await service.setLease(1, { working: 1, waitingOnUser: 0 }, NO_GRACE);
		await settled(service);
		assert.strictEqual((await service.getState()).tier, 'lid');
		assert.deepStrictEqual(power.blocker, [true]);
		assert.ok(backend.calls.includes('hold'));

		await service.setLease(1, { working: 0, waitingOnUser: 0 }, NO_GRACE);
		await settled(service);
		assert.strictEqual((await service.getState()).tier, 'none');
		assert.deepStrictEqual(power.blocker, [true, false]);
		assert.ok(backend.calls.includes('release'));
	});

	test('a window that goes away stops counting; the others still hold', async () => {
		const { service } = create();
		await service.setLease(1, { working: 1, waitingOnUser: 0 }, NO_GRACE);
		await service.setLease(2, { working: 2, waitingOnUser: 0 }, NO_GRACE);
		await settled(service);
		assert.strictEqual((await service.getState()).working, 3);
		service.dropWindow(2);
		await settled(service);
		assert.strictEqual((await service.getState()).working, 1);
		service.dropWindow(1);
		await settled(service);
		assert.strictEqual((await service.getState()).tier, 'none');
	});

	test('the host\'s own battery reading wins over what a window reports', async () => {
		const power = new FakePower();
		power.readsBattery = true;
		power.onBattery = true;
		power.percent = 80;
		const { service } = create(power);
		// A phone at 5% reports its own battery: it is not the computer's.
		await service.setLease(1, { working: 1, waitingOnUser: 0, batteryPercent: 5 }, NO_GRACE);
		await settled(service);
		const state = await service.getState();
		assert.strictEqual(state.tier, 'lid');
		assert.strictEqual(state.batteryPercent, 80);

		power.percent = 10;
		power.fire();
		await settled(service);
		const low = await service.getState();
		assert.strictEqual(low.blockedBy, 'battery');
		assert.strictEqual(low.tier, 'idle');
	});

	test('without a host reading, the lowest battery the windows report counts', async () => {
		const power = new FakePower();
		power.onBattery = true;
		const { service } = create(power);
		await service.setLease(1, { working: 1, waitingOnUser: 0, batteryPercent: 60 }, NO_GRACE);
		await service.setLease(2, { working: 0, waitingOnUser: 0, batteryPercent: 12 }, NO_GRACE);
		await settled(service);
		assert.strictEqual((await service.getState()).blockedBy, 'battery');
	});

	test('releaseAll lets go of everything', async () => {
		const { power, backend, service } = create();
		await service.setLease(1, { working: 1, waitingOnUser: 0 }, NO_GRACE);
		await settled(service);
		backend.calls = [];
		await service.releaseAll();
		assert.deepStrictEqual(power.blocker, [true, false]);
		assert.ok(backend.calls.includes('release'));
	});
});

suite('Volt awake: the agent server\'s power host', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('pmset, sysfs and Win32_Battery readings', () => {
		assert.deepStrictEqual(parsePmsetBattery('Now drawing from \'Battery Power\'\n -InternalBattery-0 (id=1234)\t73%; discharging; 4:10 remaining present: true\n'), { onBattery: true, batteryPercent: 73 });
		assert.deepStrictEqual(parsePmsetBattery('Now drawing from \'AC Power\'\n -InternalBattery-0 (id=1234)\t100%; charged; 0:00 remaining present: true\n'), { onBattery: false, batteryPercent: 100 });
		assert.deepStrictEqual(parsePmsetBattery('Now drawing from \'AC Power\'\n'), { onBattery: false, batteryPercent: undefined });
		assert.deepStrictEqual(parseSysfsBatteries([{ status: 'Discharging\n', capacity: '41\n' }, { status: 'Full\n', capacity: '100\n' }]), { onBattery: true, batteryPercent: 41 });
		assert.deepStrictEqual(parseSysfsBatteries([]), { onBattery: false, batteryPercent: undefined });
		assert.deepStrictEqual(parseWin32Battery('1 55\r\n'), { onBattery: true, batteryPercent: 55 });
		assert.deepStrictEqual(parseWin32Battery('2 90\r\n'), { onBattery: false, batteryPercent: 90 });
		assert.deepStrictEqual(parseWin32Battery(''), { onBattery: false, batteryPercent: undefined });
	});

	test('the idle blocker ends with the server on every OS', () => {
		assert.deepStrictEqual(idleBlockerCommand('darwin', 42), { file: '/usr/bin/caffeinate', args: ['-i', '-w', '42'] });
		assert.ok(idleBlockerCommand('linux', 42)!.args.includes('--pid=42'));
		assert.ok(idleBlockerCommand('win32', 42)!.args.at(-1)!.includes('Get-Process -Id 42'));
		assert.strictEqual(idleBlockerCommand('aix', 42), undefined);
	});

	test('reads the battery with pmset and starts the blocker once', async () => {
		const commands: string[] = [];
		const exec: AwakeExec = async (file, args) => {
			commands.push([file, ...args].join(' '));
			return { code: 0, stdout: 'Now drawing from \'Battery Power\'\n -InternalBattery-0 (id=1)\t18%; discharging;\n', stderr: '', timedOut: false };
		};
		const started: string[] = [];
		let killed = 0;
		const host = new ServerPowerHost(new NullLogService(), {
			platform: 'darwin',
			exec,
			spawnBlocker: file => {
				started.push(file);
				return { exitCode: null, kill: () => { killed++; return true; }, on() { return this; } } as never;
			},
		});
		assert.strictEqual(host.isOnBattery(), false);
		await host.refresh();
		assert.deepStrictEqual(commands, ['/usr/bin/pmset -g batt']);
		assert.strictEqual(host.isOnBattery(), true);
		assert.strictEqual(host.batteryPercent(), 18);
		host.setIdleBlocker(true);
		host.setIdleBlocker(true);
		assert.deepStrictEqual(started, ['/usr/bin/caffeinate']);
		host.setIdleBlocker(false);
		assert.strictEqual(killed, 1);
		host.dispose();
	});
});
