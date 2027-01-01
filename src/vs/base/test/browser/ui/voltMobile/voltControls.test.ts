/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../browser/window.js';
import { nextVoltAsyncButtonState, VoltAsyncButton, voltAsyncButtonAcceptsTap, VoltAsyncButtonEvent, VoltAsyncButtonState } from '../../../../browser/ui/voltMobile/voltAsyncButton.js';
import { voltRulerIndexAt, voltRulerKeyIndex, voltRulerPosition, voltRulerShowsLabel, VoltTickRuler } from '../../../../browser/ui/voltMobile/voltTickRuler.js';
import { DeferredPromise } from '../../../../common/async.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Volt async button', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function walk(events: readonly VoltAsyncButtonEvent[], from: VoltAsyncButtonState = 'idle'): VoltAsyncButtonState {
		return events.reduce((state, event) => nextVoltAsyncButtonState(state, event), from);
	}

	test('a tap runs, the end shows a check, and the check gives way to rest', () => {
		assert.strictEqual(walk(['start']), 'busy');
		assert.strictEqual(walk(['start', 'resolve']), 'success');
		assert.strictEqual(walk(['start', 'resolve', 'settle']), 'idle');
	});

	test('a failure shows an error, which a tap retries', () => {
		assert.strictEqual(walk(['start', 'reject']), 'error');
		assert.strictEqual(walk(['start', 'reject', 'settle']), 'idle');
		assert.strictEqual(walk(['start', 'reject', 'start']), 'busy');
	});

	test('one tap is one run: no second start while it runs or while the check shows', () => {
		assert.strictEqual(walk(['start', 'start']), 'busy');
		assert.strictEqual(walk(['start', 'resolve', 'start']), 'success');
		assert.strictEqual(voltAsyncButtonAcceptsTap('idle'), true);
		assert.strictEqual(voltAsyncButtonAcceptsTap('busy'), false);
		assert.strictEqual(voltAsyncButtonAcceptsTap('success'), false);
		assert.strictEqual(voltAsyncButtonAcceptsTap('error'), true);
	});

	test('an end that has nothing to show goes straight to rest', () => {
		assert.strictEqual(walk(['start', 'cancel']), 'idle');
	});

	test('events that do not belong to a state leave it alone', () => {
		assert.strictEqual(walk(['resolve']), 'idle');
		assert.strictEqual(walk(['reject']), 'idle');
		assert.strictEqual(walk(['settle']), 'idle');
		assert.strictEqual(walk(['cancel']), 'idle');
		assert.strictEqual(walk(['start', 'settle']), 'busy');
		assert.strictEqual(walk(['start', 'resolve', 'reject']), 'success');
		assert.strictEqual(walk(['start', 'reject', 'resolve']), 'error');
	});

	function createButton(run: () => Promise<unknown> | unknown): { button: VoltAsyncButton; element: HTMLButtonElement } {
		const element = mainWindow.document.createElement('button');
		element.textContent = 'Compact now';
		mainWindow.document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));
		const button = store.add(new VoltAsyncButton(element, { run, bindClick: false }));
		return { button, element };
	}

	test('the button is busy and takes no second tap while its action runs, then shows the check', async () => {
		const pending = new DeferredPromise<void>();
		let runs = 0;
		const { button, element } = createButton(() => {
			runs++;
			return pending.p;
		});
		const first = button.trigger();
		assert.strictEqual(button.state, 'busy');
		assert.ok(element.classList.contains('is-busy'));
		assert.strictEqual(element.getAttribute('aria-busy'), 'true');
		assert.strictEqual(element.getAttribute('aria-disabled'), 'true');
		await button.trigger();
		assert.strictEqual(runs, 1, 'the second tap did not run the action again');
		await pending.complete();
		await first;
		assert.strictEqual(button.state, 'success');
		assert.ok(element.classList.contains('is-success'));
		assert.strictEqual(element.getAttribute('aria-busy'), 'false');
	});

	test('its width is locked while it works and released at rest', async () => {
		const { button, element } = createButton(() => false);
		const width = element.offsetWidth;
		const states: VoltAsyncButtonState[] = [];
		const widths: string[] = [];
		store.add(button.onDidChangeState(state => {
			states.push(state);
			widths.push(element.style.width);
		}));
		await button.trigger();
		assert.deepStrictEqual(states, ['busy', 'idle'], 'resolving to false ends with neither a check nor an error');
		assert.deepStrictEqual(widths, [width > 0 ? `${width}px` : '', '']);
	});

	test('a failure shows the error text in the button and allows a retry', async () => {
		let fail = true;
		const { button, element } = createButton(async () => {
			if (fail) {
				throw new Error('No network\nat fetch');
			}
		});
		await button.trigger();
		assert.strictEqual(button.state, 'error');
		assert.ok(element.classList.contains('is-error'));
		assert.strictEqual(element.querySelector('.volt-async-button-message')?.textContent, 'No network', 'one line, no stack');
		assert.strictEqual(element.getAttribute('aria-disabled'), null, 'a failed button can be tapped again');
		fail = false;
		await button.trigger();
		assert.strictEqual(button.state, 'success');
	});

	test('disposing it gives the button back as it was', () => {
		const element = mainWindow.document.createElement('button');
		element.textContent = 'Push';
		const button = new VoltAsyncButton(element, { run: () => undefined, bindClick: false });
		assert.strictEqual(element.childElementCount, 1);
		button.dispose();
		assert.strictEqual(element.childElementCount, 0);
		assert.strictEqual(element.className, '');
		assert.strictEqual(element.textContent, 'Push');
	});
});

suite('Volt tick ruler', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('values sit evenly between the ends', () => {
		assert.strictEqual(voltRulerPosition(0, 4), 0);
		assert.strictEqual(voltRulerPosition(3, 4), 1);
		assert.strictEqual(voltRulerPosition(1, 3), 0.5);
		assert.strictEqual(voltRulerPosition(0, 1), 0.5, 'a lone value sits in the middle');
	});

	test('a point picks the nearest value', () => {
		// 300px wide, four values at 0, 100, 200 and 300.
		assert.strictEqual(voltRulerIndexAt(0, 300, 4, 0), 0);
		assert.strictEqual(voltRulerIndexAt(49, 300, 4, 0), 0);
		assert.strictEqual(voltRulerIndexAt(51, 300, 4, 0), 1);
		assert.strictEqual(voltRulerIndexAt(160, 300, 4, 0), 2);
		assert.strictEqual(voltRulerIndexAt(300, 300, 4, 0), 3);
	});

	test('a point past an end picks that end', () => {
		assert.strictEqual(voltRulerIndexAt(-40, 300, 4, 0), 0);
		assert.strictEqual(voltRulerIndexAt(900, 300, 4, 0), 3);
		assert.strictEqual(voltRulerIndexAt(10, 300, 1, 0), 0);
	});

	test('the ends are inset by the ruler\'s edge', () => {
		// 336px wide with 18px at each end: the values are at 18, 118, 218 and 318.
		assert.strictEqual(voltRulerIndexAt(18, 336, 4), 0);
		assert.strictEqual(voltRulerIndexAt(118, 336, 4), 1);
		assert.strictEqual(voltRulerIndexAt(170, 336, 4), 2);
		assert.strictEqual(voltRulerIndexAt(330, 336, 4), 3);
	});

	test('arrow keys step and stop at the ends; Home and End jump', () => {
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowRight', 4), 2);
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowUp', 4), 2);
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowLeft', 4), 0);
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowDown', 4), 0);
		assert.strictEqual(voltRulerKeyIndex(3, 'ArrowRight', 4), 3);
		assert.strictEqual(voltRulerKeyIndex(0, 'ArrowLeft', 4), 0);
		assert.strictEqual(voltRulerKeyIndex(2, 'Home', 4), 0);
		assert.strictEqual(voltRulerKeyIndex(0, 'End', 4), 3);
		assert.strictEqual(voltRulerKeyIndex(1, 'Enter', 4), undefined);
	});

	test('left and right swap in a right-to-left layout; up and down do not', () => {
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowRight', 4, true), 0);
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowLeft', 4, true), 2);
		assert.strictEqual(voltRulerKeyIndex(1, 'ArrowUp', 4, true), 2);
	});

	test('a few values all show their names; many show every other one and both ends', () => {
		assert.deepStrictEqual([0, 1, 2, 3].map(index => voltRulerShowsLabel(index, 4)), [true, true, true, true]);
		assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6].map(index => voltRulerShowsLabel(index, 7)), [true, false, true, false, true, false, true]);
		// An even count: the name beside the last one gives way to it.
		assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(index => voltRulerShowsLabel(index, 6)), [true, false, true, false, false, true]);
	});

	const EFFORT = [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'max', label: 'Max' }];

	function createRuler(value: string | undefined, picks: string[]): VoltTickRuler {
		const ruler = store.add(new VoltTickRuler({ choices: EFFORT, value, ariaLabel: 'Effort', onDidPick: picked => picks.push(picked) }));
		mainWindow.document.body.appendChild(ruler.element);
		store.add(toDisposable(() => ruler.element.remove()));
		return ruler;
	}

	test('it is a slider that reads its value by name', () => {
		const ruler = createRuler('medium', []);
		const el = ruler.element;
		assert.strictEqual(el.getAttribute('role'), 'slider');
		assert.strictEqual(el.getAttribute('aria-valuemin'), '0');
		assert.strictEqual(el.getAttribute('aria-valuemax'), '3');
		assert.strictEqual(el.getAttribute('aria-valuenow'), '1');
		assert.strictEqual(el.getAttribute('aria-valuetext'), 'Medium');
		assert.strictEqual(el.tabIndex, 0);
		assert.strictEqual(el.querySelectorAll('.volt-tick-ruler-tick.major').length, 4);
		assert.strictEqual(el.querySelectorAll('.volt-tick-ruler-tick.major.selected').length, 1);
		assert.strictEqual(el.querySelector('.volt-tick-ruler-label.selected')?.textContent, 'Medium');
	});

	test('arrow keys pick the next value and say so once', () => {
		const picks: string[] = [];
		const ruler = createRuler('medium', picks);
		ruler.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.deepStrictEqual(picks, ['high']);
		assert.strictEqual(ruler.value, 'high');
		assert.strictEqual(ruler.element.getAttribute('aria-valuetext'), 'High');
		ruler.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		ruler.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.deepStrictEqual(picks, ['high', 'max'], 'at the end, a further step picks nothing');
	});

	test('with no value yet, the first arrow picks the lowest', () => {
		const picks: string[] = [];
		const ruler = createRuler(undefined, picks);
		assert.strictEqual(ruler.element.getAttribute('aria-valuenow'), null);
		ruler.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.deepStrictEqual(picks, ['low']);
	});

	test('setValue shows a value without reporting a pick', () => {
		const picks: string[] = [];
		const ruler = createRuler('low', picks);
		ruler.setValue('max');
		assert.strictEqual(ruler.element.getAttribute('aria-valuetext'), 'Max');
		assert.deepStrictEqual(picks, []);
	});
});
