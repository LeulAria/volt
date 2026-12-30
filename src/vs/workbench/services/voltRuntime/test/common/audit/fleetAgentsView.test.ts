/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FLEET_AGENTS_GROUPS, FLEET_AGENTS_VIEWS, FleetAgentsChip, fleetChipsMatch, fleetFinishedSince, fleetMachineLoad, fleetViewShows, parseFleetAgentsView, parseFleetGroups, startOfDay } from '../../../common/audit/fleetAgentsView.js';
import { IFleetBoardRow } from '../../../common/audit/fleetBoard.js';

suite('Volt fleet agents view', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const NOW = new Date(2026, 5, 10, 15, 30).getTime();
	const row = (id: string, extra: Partial<IFleetBoardRow> = {}): IFleetBoardRow => ({ id, title: `Chat ${id}`, state: 'idle', project: 'volt', repo: 'repo', task: 'Do it', at: NOW, ...extra });

	test('a stored view is read back, anything else is All', () => {
		assert.deepStrictEqual(FLEET_AGENTS_VIEWS.map(parseFleetAgentsView), [...FLEET_AGENTS_VIEWS]);
		assert.deepStrictEqual([parseFleetAgentsView(undefined), parseFleetAgentsView('nope')], ['all', 'all']);
	});

	test('folded groups survive a bad value', () => {
		assert.deepStrictEqual([...parseFleetGroups('["queue","nope","needs"]')], ['needs', 'queue']);
		assert.deepStrictEqual([undefined, '{', '{"a":1}', 'null'].map(stored => parseFleetGroups(stored).size), [0, 0, 0, 0]);
	});

	test('each view shows its group, All shows every one', () => {
		const shown = Object.fromEntries(FLEET_AGENTS_VIEWS.map(view => [view, FLEET_AGENTS_GROUPS.filter(group => fleetViewShows(view, group))]));
		assert.deepStrictEqual(shown, {
			all: ['needs', 'agents', 'subagents', 'queue', 'background'],
			needs: ['needs'],
			working: ['agents'],
			subagents: ['subagents'],
			queue: ['queue'],
			background: ['background'],
		});
	});

	test('chips narrow together', () => {
		const chips = (...ids: FleetAgentsChip[]) => new Set(ids);
		const facts = { repo: 'a', changed: 2, failed: false };
		assert.strictEqual(fleetChipsMatch(facts, chips(), undefined), true);
		assert.strictEqual(fleetChipsMatch(facts, chips('project'), 'a'), true);
		assert.strictEqual(fleetChipsMatch(facts, chips('project'), 'b'), false);
		assert.strictEqual(fleetChipsMatch({ failed: false }, chips('project'), undefined), false, 'no active project matches nothing');
		assert.strictEqual(fleetChipsMatch(facts, chips('project', 'changed'), 'a'), true);
		assert.strictEqual(fleetChipsMatch({ ...facts, changed: 0 }, chips('changed'), 'a'), false);
		assert.strictEqual(fleetChipsMatch(facts, chips('changed', 'failed'), 'a'), false);
		assert.strictEqual(fleetChipsMatch({ failed: true }, chips('failed'), undefined), true);
	});

	test('finished today counts ended runs since midnight', () => {
		const midnight = startOfDay(NOW);
		assert.strictEqual(midnight, new Date(2026, 5, 10).getTime());
		assert.deepStrictEqual(fleetFinishedSince([
			row('done'),
			row('atMidnight', { at: midnight }),
			row('yesterday', { at: midnight - 1 }),
			row('failed', { state: 'failed' }),
			row('interrupted', { state: 'interrupted' }),
			row('working', { state: 'working' }),
			row('neverPrompted', { task: '' }),
		], midnight), { finished: 4, failed: 2 });
	});

	test('a machine shows only the load it reports', () => {
		const GB = 1024 ** 3;
		assert.strictEqual(fleetMachineLoad(undefined), undefined);
		assert.strictEqual(fleetMachineLoad({ online: false, load: { cpu: 0.5 } }), undefined);
		assert.deepStrictEqual(fleetMachineLoad({ online: true, load: {} }), {});
		assert.deepStrictEqual(fleetMachineLoad({ online: true, load: { load1: 6, cpus: 4 } }), { cpu: 1, cpus: 4 });
		assert.deepStrictEqual(fleetMachineLoad({ online: true, load: { load1: 1 } }), {});
		assert.deepStrictEqual(fleetMachineLoad({ online: true, load: { cpu: 0.25, memTotal: 8 * GB, memFree: 6 * GB, running: 0 } }), { cpu: 0.25, memory: 0.25, memoryUsedGb: 2, memoryTotalGb: 8, running: 0 });
	});
});
