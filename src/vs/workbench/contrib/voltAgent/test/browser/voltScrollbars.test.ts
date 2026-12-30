/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { installVoltScrollbars, OVERLAY_SCROLLBARS_CLASS, scrollAxesOf, visibleBox } from '../../browser/chrome/voltScrollbars.js';

suite('Volt scrollbars', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a style scrolls on the axes it lets overflow scroll', () => {
		const style = { scrollbarWidth: 'auto', marker: '' };
		assert.deepStrictEqual(scrollAxesOf({ ...style, overflowX: 'hidden', overflowY: 'auto' }), { x: false, y: true });
		assert.deepStrictEqual(scrollAxesOf({ ...style, overflowX: 'scroll', overflowY: 'auto' }), { x: true, y: true });
		assert.deepStrictEqual(scrollAxesOf({ ...style, overflowX: 'auto', overflowY: 'hidden' }), { x: true, y: false });
		// VS Code's own scrollables hide their content's overflow: nothing for us to add.
		assert.strictEqual(scrollAxesOf({ ...style, overflowX: 'hidden', overflowY: 'hidden' }), undefined);
		assert.strictEqual(scrollAxesOf({ ...style, overflowX: 'visible', overflowY: 'clip' }), undefined);
	});

	test('an element that hides its bar on purpose gets none of ours', () => {
		const scrolling = { overflowX: 'auto', overflowY: 'hidden' };
		// A tab strip: `scrollbar-width: none`.
		assert.strictEqual(scrollAxesOf({ ...scrolling, scrollbarWidth: 'none', marker: '' }), undefined);
		// The same said with the marker, for engines where the stylesheet hides every bar that way.
		assert.strictEqual(scrollAxesOf({ ...scrolling, scrollbarWidth: undefined, marker: ' none ' }), undefined);
		// There, `none` is the stylesheet's and says nothing about the element.
		assert.deepStrictEqual(scrollAxesOf({ ...scrolling, scrollbarWidth: undefined, marker: '' }), { x: true, y: false });
	});

	test('the part of a box that shows is what every clipping ancestor leaves of it', () => {
		const box = { left: 100, top: 100, right: 300, bottom: 400 };
		assert.deepStrictEqual(visibleBox(box, []), box);
		// Scrolled half out of its pane, which is cut by the window on the right.
		assert.deepStrictEqual(visibleBox(box, [{ left: 0, top: 250, right: 1000, bottom: 900 }, { left: 0, top: 0, right: 260, bottom: 800 }]), { left: 100, top: 250, right: 260, bottom: 400 });
		// Scrolled out altogether.
		assert.strictEqual(visibleBox(box, [{ left: 0, top: 400, right: 1000, bottom: 900 }]), undefined);
	});

	suite('in a window', () => {

		function mount(): HTMLElement {
			const container = mainWindow.document.createElement('div');
			container.className = 'monaco-workbench';
			container.style.cssText = 'position:absolute;left:0;top:0;width:600px;height:400px;';
			mainWindow.document.body.appendChild(container);
			store.add({ dispose: () => container.remove() });
			return container;
		}

		function scroller(parent: HTMLElement, css: string): HTMLElement {
			const element = mainWindow.document.createElement('div');
			element.style.cssText = `width:200px;height:100px;${css}`;
			const content = mainWindow.document.createElement('div');
			content.style.cssText = 'width:600px;height:500px;';
			element.appendChild(content);
			parent.appendChild(element);
			return element;
		}

		const bars = (container: HTMLElement) => container.querySelectorAll('.volt-overlay-scrollbar-layer > .volt-overlay-scrollbar').length;

		test('marks the window and puts VS Code\'s scrollbar over an element once it scrolls', () => {
			const container = mount();
			const scrollbars = store.add(installVoltScrollbars(container));
			assert.ok(container.classList.contains(OVERLAY_SCROLLBARS_CLASS));
			const element = scroller(container, 'overflow:auto;');
			assert.strictEqual(bars(container), 0);
			element.dispatchEvent(new Event('scroll'));
			assert.strictEqual(bars(container), 1);
			// It is VS Code's widget, with both of its bars.
			const widget = container.querySelector('.volt-overlay-scrollbar')!;
			assert.ok(widget.classList.contains('monaco-scrollable-element'));
			assert.ok(widget.querySelector('.scrollbar.vertical > .slider') && widget.querySelector('.scrollbar.horizontal > .slider'));
			// Scrolling again reuses it.
			element.dispatchEvent(new Event('scroll'));
			assert.strictEqual(bars(container), 1);
			scrollbars.dispose();
			assert.ok(!container.classList.contains(OVERLAY_SCROLLBARS_CLASS));
			assert.strictEqual(container.querySelector('.volt-overlay-scrollbar-layer'), null);
		});

		test('leaves alone what hides its bar, what does not scroll natively and what VS Code already scrolls', () => {
			const container = mount();
			store.add(installVoltScrollbars(container));
			const strip = scroller(container, 'overflow:auto;scrollbar-width:none;');
			const marked = scroller(container, 'overflow:auto;--volt-scrollbar:none;');
			const clipped = scroller(container, 'overflow:hidden;');
			const wrapper = mainWindow.document.createElement('div');
			wrapper.className = 'monaco-scrollable-element';
			container.appendChild(wrapper);
			const managed = scroller(wrapper, 'overflow:auto;');
			for (const element of [strip, marked, clipped, managed]) {
				element.dispatchEvent(new Event('scroll'));
			}
			assert.strictEqual(bars(container), 0);
		});
	});
});
