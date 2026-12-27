/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import type { ICloudMachine } from '../../../../../../platform/voltCloud/common/voltCloud.js';
import { connectViaLabel, machineHasWindow, machineStateLabel, relayPairingError, describeMachine, formatHours, formatRunDuration, formatUsd, isEndedMachine, machineRunCost, machineSendBlock, machineTotals, normalizeLifetimeHours, VOLT_CLOUD_DEFAULT_LIFETIME_HOURS, VOLT_CLOUD_LIFETIME_HOURS } from '../../../common/cloud/cloudMachines.js';

const HOUR = 3_600_000;

function machine(patch: Partial<ICloudMachine> = {}): ICloudMachine {
	return {
		id: 'w000001',
		name: 'AWS · t4g.medium',
		provider: 'aws',
		instanceType: 't4g.medium',
		state: 'ready',
		createdAt: 0,
		updatedAt: 0,
		pricePerHour: 0.04,
		steps: [],
		...patch,
	};
}

suite('cloud machines: run cost', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a live machine is billed until now', () => {
		const cost = machineRunCost(machine({ createdAt: HOUR, updatedAt: 2 * HOUR }), 4 * HOUR);
		assert.strictEqual(cost.hours, 3);
		assert.ok(Math.abs(cost.usd! - 0.12) < 1e-9);
	});

	test('an ended machine is billed until its last update', () => {
		for (const state of ['terminated', 'stopped', 'failed'] as const) {
			const cost = machineRunCost(machine({ state, createdAt: HOUR, updatedAt: 2 * HOUR }), 100 * HOUR);
			assert.strictEqual(cost.hours, 1, state);
			assert.ok(isEndedMachine(state));
		}
		assert.ok(!isEndedMachine('terminating'));
	});

	test('billing starts at the first step that started, else at createdAt', () => {
		const steps = [
			{ id: 'a', label: 'A', state: 'pending' as const },
			{ id: 'b', label: 'B', state: 'done' as const, startedAt: 3 * HOUR, endedAt: 4 * HOUR },
			{ id: 'c', label: 'C', state: 'done' as const, startedAt: 2 * HOUR },
		];
		assert.strictEqual(machineRunCost(machine({ state: 'terminated', createdAt: HOUR, updatedAt: 5 * HOUR, steps }), 9 * HOUR).hours, 3);
		assert.strictEqual(machineRunCost(machine({ state: 'terminated', createdAt: HOUR, updatedAt: 5 * HOUR }), 9 * HOUR).hours, 4);
	});

	test('no price, no money; a clock that went back, no negative time', () => {
		const cost = machineRunCost(machine({ pricePerHour: undefined, createdAt: 0 }), 2 * HOUR);
		assert.deepStrictEqual(cost, { hours: 2, usd: undefined });
		assert.strictEqual(machineRunCost(machine({ state: 'terminated', createdAt: 5 * HOUR, updatedAt: HOUR }), 9 * HOUR).hours, 0);
	});

	test('since counts only the part of the run after it', () => {
		const run = machine({ state: 'terminated', createdAt: HOUR, updatedAt: 5 * HOUR, pricePerHour: 1 });
		assert.strictEqual(machineRunCost(run, 9 * HOUR, 3 * HOUR).usd, 2);
		assert.strictEqual(machineRunCost(run, 9 * HOUR, 6 * HOUR).usd, 0);
		assert.strictEqual(machineRunCost(run, 9 * HOUR, 0).usd, 4);
	});

	test('totals add every run, and say what ran this month', () => {
		const totals = machineTotals([
			machine({ id: 'w1', state: 'ready', createdAt: 8 * HOUR, pricePerHour: 1 }),
			machine({ id: 'w2', state: 'terminated', createdAt: HOUR, updatedAt: 3 * HOUR, pricePerHour: 2 }),
			machine({ id: 'w3', state: 'failed', createdAt: HOUR, updatedAt: 2 * HOUR, pricePerHour: undefined }),
		], 10 * HOUR, 2 * HOUR);
		assert.deepStrictEqual(totals, { running: 1, usd: 6, hours: 5, monthUsd: 4, count: 3, unpriced: 1 });
		assert.deepStrictEqual(machineTotals([], 0, 0), { running: 0, usd: 0, hours: 0, monthUsd: 0, count: 0, unpriced: 0 });
	});

	test('money, durations and hours read short', () => {
		assert.strictEqual(formatUsd(0), '$0.00');
		assert.strictEqual(formatUsd(0.001), '<$0.01');
		assert.strictEqual(formatUsd(0.044), '$0.04');
		assert.strictEqual(formatUsd(12.5), '$12.50');
		assert.strictEqual(formatRunDuration(20_000), '<1m');
		assert.strictEqual(formatRunDuration(12 * 60_000), '12m');
		assert.strictEqual(formatRunDuration(HOUR + 2 * 60_000), '1h 02m');
		assert.strictEqual(formatHours(1.26), '1.3');
		assert.strictEqual(formatHours(120.4), '120');
	});

	test('the default lifetime is Never, and a stored value outside the offered ones falls back to it', () => {
		assert.strictEqual(VOLT_CLOUD_DEFAULT_LIFETIME_HOURS, 0);
		assert.strictEqual(VOLT_CLOUD_LIFETIME_HOURS[0], 0);
		assert.strictEqual(normalizeLifetimeHours(undefined), 0);
		assert.strictEqual(normalizeLifetimeHours(0), 0);
		assert.strictEqual(normalizeLifetimeHours(4), 4);
		assert.strictEqual(normalizeLifetimeHours(24), 24);
		assert.strictEqual(normalizeLifetimeHours(3), 0);
		assert.strictEqual(normalizeLifetimeHours(Number.NaN), 0);
		// A machine with no expiry shows no time left.
		assert.strictEqual(describeMachine(machine({ state: 'ready' }), HOUR), 'Ready · $0.04/h');
		assert.strictEqual(describeMachine(machine({ state: 'ready', expiresAt: 3 * HOUR }), HOUR), 'Ready · $0.04/h · 2h 0m left');
	});

	test('send waits for a machine that is starting, and refuses one that is gone', () => {
		const target = { machineId: 'w1' };
		const m = (state: ICloudMachine['state']) => machine({ id: 'w1', provider: 'aws', instanceType: 't4g.medium', state });
		assert.strictEqual(machineSendBlock(target, m('installing')), 'Waiting for AWS · t4g.medium to start (Installing Volt)');
		assert.strictEqual(machineSendBlock(target, m('resuming')), 'Waiting for AWS · t4g.medium to start (Resuming)');
		assert.strictEqual(machineSendBlock(target, m('terminated')), 'AWS · t4g.medium is Terminated. Pick another machine in Run on');
		assert.strictEqual(machineSendBlock(target, m('stopped')), 'AWS · t4g.medium is Stopped. Pick another machine in Run on');
		assert.strictEqual(machineSendBlock(target, m('failed')), 'AWS · t4g.medium is Failed. Pick another machine in Run on');
		for (const state of ['ready', 'busy', 'idle'] as const) {
			assert.strictEqual(machineSendBlock(target, m(state)), undefined);
		}
		// A size to launch sends (that launches it), and so does no machine target at all.
		assert.strictEqual(machineSendBlock({ instanceType: 't4g.medium' }, undefined), undefined);
		assert.strictEqual(machineSendBlock(undefined, m('installing')), undefined);
		assert.strictEqual(machineSendBlock(target, undefined), undefined);
	});

	test('a Volt Relay machine names the relay while it connects, and has no window', () => {
		assert.strictEqual(machineStateLabel('joining'), 'Joining your tailnet');
		assert.strictEqual(machineStateLabel('joining', 'tailscale'), 'Joining your tailnet');
		assert.strictEqual(machineStateLabel('joining', 'relay'), 'Connecting to Volt Relay');
		assert.strictEqual(machineStateLabel('ready', 'relay'), 'Ready');
		assert.match(describeMachine(machine({ state: 'joining', via: 'relay' }), 0), /^Connecting to Volt Relay( · |$)/);
		assert.strictEqual(machineHasWindow(machine({ via: 'relay' })), false);
		assert.strictEqual(machineHasWindow(machine({ via: 'tailscale' })), true);
		assert.strictEqual(machineHasWindow(machine()), true, 'machines from before the choice joined the tailnet');
		assert.deepStrictEqual([connectViaLabel('relay'), connectViaLabel('tailscale')], ['Volt Relay', 'Tailscale']);
	});

	test('a relay that cannot add machines is told apart from other failures', () => {
		assert.strictEqual(relayPairingError('Admin token only.'), 'Your relay is too old to add machines from Volt. Update it, then launch again.');
		assert.strictEqual(relayPairingError('fetch failed'), 'The relay did not give a pairing code for the new machine: fetch failed');
	});
});
