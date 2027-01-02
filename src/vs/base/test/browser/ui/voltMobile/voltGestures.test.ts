/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../browser/window.js';
import { claimVoltGesture, ownsHorizontalDrag, releaseVoltGesture, voltGestureOwner, voltRubberBand, voltSurfaceOpen } from '../../../../browser/ui/voltMobile/voltGestures.js';
import { springTranslate, VoltSprings } from '../../../../browser/ui/voltMobile/voltMotion.js';
import { openVoltSurface, resetVoltSurfacesForTesting } from '../../../../browser/ui/voltMobile/voltSurfaces.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Volt phone gestures and motion', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		releaseVoltGesture('a');
		releaseVoltGesture('b');
	});

	test('one gesture owns a touch until it lets go', () => {
		assert.strictEqual(claimVoltGesture('a'), true);
		assert.strictEqual(claimVoltGesture('a'), true, 'claiming again keeps it');
		assert.strictEqual(claimVoltGesture('b'), false, 'another gesture waits');
		assert.strictEqual(voltGestureOwner(), 'a');
		releaseVoltGesture('b');
		assert.strictEqual(voltGestureOwner(), 'a', 'only the owner can let it go');
		releaseVoltGesture('a');
		assert.strictEqual(claimVoltGesture('b'), true);
	});

	suite('surfaces', () => {
		teardown(() => resetVoltSurfacesForTesting());

		test('an open sheet or menu stops page gestures', () => {
			assert.strictEqual(voltSurfaceOpen(), false);
			const entry = openVoltSurface({ dismiss: () => { }, dismissible: true });
			assert.strictEqual(voltSurfaceOpen(), true);
			entry.dispose();
			assert.strictEqual(voltSurfaceOpen(), false);
		});
	});

	test('text and sideways scrollers keep a sideways drag; plain content gives it to the page', () => {
		const root = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(root);
		try {
			const plain = root.appendChild(mainWindow.document.createElement('div'));
			const input = root.appendChild(mainWindow.document.createElement('input'));
			const editor = root.appendChild(mainWindow.document.createElement('div'));
			editor.className = 'monaco-editor';
			const inEditor = editor.appendChild(mainWindow.document.createElement('span'));
			const chips = root.appendChild(mainWindow.document.createElement('div'));
			chips.style.cssText = 'width: 100px; overflow-x: auto; white-space: nowrap';
			const chip = chips.appendChild(mainWindow.document.createElement('span'));
			chip.style.cssText = 'display: inline-block; width: 400px; height: 10px';

			assert.strictEqual(ownsHorizontalDrag(plain, -1, root), false);
			assert.strictEqual(ownsHorizontalDrag(input, -1, root), true);
			assert.strictEqual(ownsHorizontalDrag(inEditor, 1, root), true, 'inside the editor counts as the editor');
			// At its start a row of chips can scroll further when the finger goes left, not when it goes right.
			chips.scrollLeft = 0;
			assert.strictEqual(ownsHorizontalDrag(chip, -1, root), true);
			assert.strictEqual(ownsHorizontalDrag(chip, 1, root), false, 'at its start, a swipe to the right is the page\'s');
			chips.scrollLeft = chips.scrollWidth;
			assert.strictEqual(ownsHorizontalDrag(chip, -1, root), false, 'at its end, a swipe to the left is the page\'s');
			assert.strictEqual(ownsHorizontalDrag(chip, 1, root), true);
		} finally {
			root.remove();
		}
	});

	test('past its limit the finger moves the page less and less, never past limit + dimension', () => {
		assert.strictEqual(voltRubberBand(120, 400, 400), 120, 'within the limit it is 1:1');
		assert.strictEqual(voltRubberBand(-120, 400, 400), -120);
		const a = voltRubberBand(100, 0, 400);
		const b = voltRubberBand(200, 0, 400);
		assert.ok(a > 0 && a < 100, 'resists from the first pixel at the last tab');
		assert.ok(b > a && b - a < a, 'each pixel further moves it less');
		assert.ok(voltRubberBand(100000, 0, 400) < 400);
		assert.strictEqual(voltRubberBand(-100, 0, 400), -a, 'the same either way');
	});

	test('a spring settle ends at rest with no transform left, and stopping it mid-way leaves the element where it is', async () => {
		const element = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		try {
			const settle = springTranslate(element, 'x', 200, 0, { velocity: -1500, spring: VoltSprings.snappy });
			await settle.finished;
			assert.strictEqual(element.style.transform, '', 'at 0 the inline transform is cleared');
			assert.strictEqual(element.getAnimations().length, 0, 'the animation is dropped at the end');

			const moving = springTranslate(element, 'x', 0, 300, { keep: true, opacity: [1, 0] });
			const at = moving.stop();
			assert.ok(at >= 0 && at <= 300, `stopped between from and to (${at})`);
			assert.strictEqual(new DOMMatrixReadOnly(element.style.transform).m41, at, 'the element stays where it stopped');
			assert.strictEqual(element.getAnimations().length, 0);
			assert.strictEqual(moving.stop(), at, 'a second stop says where the first one left it');
		} finally {
			element.remove();
		}
	});
});
