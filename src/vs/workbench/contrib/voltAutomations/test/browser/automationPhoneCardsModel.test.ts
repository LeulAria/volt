/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAutomation } from '../../../../services/voltRuntime/common/automations/automations.js';
import { automationPhoneCard, automationPhoneCardNext, automationPhoneCards } from '../../browser/automationPhoneCardsModel.js';

type Trigger = IAutomation['triggers'][number];
type Run = IAutomation['runs'][number];

const trigger = (id: string, provider: Trigger['provider']) => ({ id, provider }) as unknown as Trigger;

function automation(id: string, extra: Partial<IAutomation> = {}): IAutomation {
	return {
		id, name: `Automation ${id}`, instructions: 'Do the thing', enabled: true, triggers: [], repositories: [], tools: [],
		createdAt: 1, updatedAt: 2, createdBy: 'You', nextRuns: {}, runs: [], runCount: 0, ...extra,
	};
}

suite('Volt Automations: the phone\'s cards', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a card says when its automation runs next: a time, an event, by hand, or off', () => {
		const scheduled = automation('a', { triggers: [trigger('t1', 'schedule'), trigger('t2', 'schedule')], nextRuns: { t1: 9000, t2: 4000 } });
		assert.deepStrictEqual(automationPhoneCardNext(scheduled), { kind: 'at', at: 4000 }, 'the soonest of its schedules');
		assert.deepStrictEqual(automationPhoneCardNext(automation('b', { triggers: [trigger('t', 'github')] })), { kind: 'event' });
		assert.deepStrictEqual(automationPhoneCardNext(automation('c')), { kind: 'manual' });
		// Off: it says so, whatever its schedule was.
		assert.deepStrictEqual(automationPhoneCardNext({ ...scheduled, enabled: false }), { kind: 'off' });
	});

	test('a card carries the switch, the icon of what starts it, and whether it runs now', () => {
		const pinned = { ...automation('a', { name: 'Review pull requests', triggers: [trigger('t1', 'github'), trigger('t2', 'schedule')], nextRuns: { t2: 500 } }), pinned: true };
		const card = automationPhoneCard(pinned);
		assert.deepStrictEqual(card, {
			id: 'a', name: 'Review pull requests', enabled: true, running: false, pinned: true,
			// Its schedule leads: the card's next line is a time.
			provider: 'schedule',
			next: { kind: 'at', at: 500 },
		});
		assert.strictEqual(automationPhoneCard(automation('b', { triggers: [trigger('t', 'slack'), trigger('u', 'github')] })).provider, 'slack', 'else its first trigger\'s tool');
		assert.strictEqual(automationPhoneCard(automation('c')).provider, 'manual');

		const off = automationPhoneCard(automation('d', { enabled: false }));
		assert.strictEqual(off.enabled, false);
		assert.deepStrictEqual(off.next, { kind: 'off' });
		assert.strictEqual(off.pinned, false);

		const running = automationPhoneCard(automation('e', { runs: [{ id: 'r', status: 'running', startedAt: 1 } as unknown as Run] }));
		assert.strictEqual(running.running, true);
		const finished = automationPhoneCard(automation('f', { runs: [{ id: 'r', status: 'succeeded', startedAt: 1, endedAt: 2 } as unknown as Run] }));
		assert.strictEqual(finished.running, false);
	});

	test('the cards keep the page\'s order', () => {
		assert.deepStrictEqual(automationPhoneCards([automation('z'), automation('a'), automation('m')]).map(card => card.id), ['z', 'a', 'm']);
		assert.deepStrictEqual(automationPhoneCards([]), []);
	});
});
