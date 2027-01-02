/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../browser/window.js';
import { presentContextViewAsSheet } from '../../../../browser/ui/voltMobile/voltContextSheet.js';
import { DomScrollableElement } from '../../../../browser/ui/scrollbar/scrollableElement.js';
import { findHorizontalScroller } from '../../../../browser/ui/voltMobile/voltDragScroll.js';
import { installVoltFocusGuard, VOLT_FOCUS_INTENT_MS, voltAllowsFocus, voltFocusForUser, voltOpensKeyboard } from '../../../../browser/ui/voltMobile/voltFocusGuard.js';
import { installVoltNativeTouch, isVoltNativeField, VoltNativeTouch, voltNativeTouch } from '../../../../browser/ui/voltMobile/voltNativeTouch.js';
import { ScrollbarVisibility } from '../../../../common/scrollable.js';
import { isIconButton } from '../../../../browser/ui/voltMobile/voltTouchFeedback.js';
import { dismissAllVoltSurfaces, openVoltSurface, openVoltSurfaceCount, resetVoltSurfacesForTesting } from '../../../../browser/ui/voltMobile/voltSurfaces.js';
import { getVoltLayoutInsets, getVoltVerticalFold, getVoltViewport, isVoltCompact, isVoltTouchTablet, VoltFormFactor, voltFold, voltFormFactor, voltTouchRowHeight } from '../../../../browser/ui/voltMobile/voltViewport.js';
import { installVoltTapClick } from '../../../../browser/ui/voltMobile/voltTapClick.js';
import { EventType as TouchEventType, GestureEvent } from '../../../../browser/touch.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Volt mobile primitives', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('viewport', () => {
		test('is off until the browser workbench installs it', () => {
			assert.strictEqual(getVoltViewport(), undefined);
			assert.strictEqual(isVoltCompact(), false);
			assert.deepStrictEqual(getVoltLayoutInsets(), { top: 0, right: 0, bottom: 0, left: 0 });
			assert.strictEqual(voltTouchRowHeight(22), 22, 'tree rows keep their desktop height off a phone');
			assert.strictEqual(isVoltTouchTablet(), false);
			assert.strictEqual(getVoltVerticalFold(), undefined);
		});

		test('a narrow window is a phone, whatever points at it', () => {
			assert.strictEqual(voltFormFactor(390, 844, true), VoltFormFactor.Phone);
			assert.strictEqual(voltFormFactor(560, 900, false), VoltFormFactor.Phone);
		});

		test('a phone on its side stays a phone', () => {
			assert.strictEqual(voltFormFactor(844, 390, true), VoltFormFactor.Phone);
			// A desktop window that short is still a desktop.
			assert.strictEqual(voltFormFactor(844, 390, false), VoltFormFactor.Desktop);
		});

		test('any touch screen wider than a phone is a tablet, a 13-inch iPad on its side too', () => {
			assert.strictEqual(voltFormFactor(820, 1180, true), VoltFormFactor.Tablet);
			assert.strictEqual(voltFormFactor(1366, 1024, true), VoltFormFactor.Tablet);
			assert.strictEqual(voltFormFactor(1440, 900, false), VoltFormFactor.Desktop);
		});

		test('an open foldable is a tablet, not a phone', () => {
			// Galaxy Z Fold open: 884x1104 with a finger.
			assert.strictEqual(voltFormFactor(884, 1104, true), VoltFormFactor.Tablet);
		});
	});

	suite('fold', () => {
		test('two segments side by side fold down the middle', () => {
			const fold = voltFold([{ x: 0, y: 0, width: 540, height: 720 }, { x: 560, y: 0, width: 540, height: 720 }], 1100, 720);
			assert.deepStrictEqual(fold, { axis: 'vertical', start: 540, end: 560 });
		});

		test('one above the other fold across, in either order', () => {
			const fold = voltFold([{ x: 0, y: 380, width: 720, height: 340 }, { x: 0, y: 0, width: 720, height: 360 }], 720, 720);
			assert.deepStrictEqual(fold, { axis: 'horizontal', start: 360, end: 380 });
		});

		test('a flat screen, or a half too small to use, has no fold', () => {
			assert.strictEqual(voltFold([], 1100, 720), undefined);
			assert.strictEqual(voltFold([{ x: 0, y: 0, width: 1100, height: 720 }], 1100, 720), undefined);
			assert.strictEqual(voltFold([{ x: 0, y: 0, width: 100, height: 720 }, { x: 100, y: 0, width: 1000, height: 720 }], 1100, 720), undefined);
		});
	});

	suite('context view sheet', () => {
		test('leaves a popover anchored when the window is not a phone', () => {
			const parent = mainWindow.document.createElement('div');
			const view = mainWindow.document.createElement('div');
			view.className = 'context-view';
			parent.appendChild(view);
			let hidden = 0;
			const sheet = presentContextViewAsSheet(view, () => hidden++);
			assert.ok(!view.classList.contains('volt-phone-sheet'));
			assert.strictEqual(parent.querySelector('.volt-phone-sheet-backdrop'), null);
			assert.strictEqual(openVoltSurfaceCount(), 0);
			sheet.dispose();
			assert.strictEqual(hidden, 0);
		});
	});

	suite('touch feedback', () => {
		const control = (classes: string[], text = '') => ({
			classList: { contains: (name: string) => classes.includes(name) },
			textContent: text,
		}) as unknown as HTMLElement;

		test('a small square control without text is an icon button', () => {
			assert.strictEqual(isIconButton(control([]), { width: 28, height: 28 }), true);
			assert.strictEqual(isIconButton(control([]), { width: 36, height: 28 }), true);
		});

		test('labels, wide controls and rows are not', () => {
			assert.strictEqual(isIconButton(control([], 'Send'), { width: 28, height: 28 }), false);
			assert.strictEqual(isIconButton(control([]), { width: 120, height: 28 }), false);
			assert.strictEqual(isIconButton(control([]), { width: 64, height: 64 }), false);
			assert.strictEqual(isIconButton(control(['monaco-list-row']), { width: 28, height: 28 }), false);
		});

		test('explicit classes decide', () => {
			assert.strictEqual(isIconButton(control(['volt-touch-icon'], 'x'), { width: 120, height: 44 }), true);
			assert.strictEqual(isIconButton(control(['volt-touch-card']), { width: 28, height: 28 }), false);
		});
	});

	suite('drag scroll', () => {
		let root: HTMLElement;
		setup(() => {
			root = mainWindow.document.createElement('div');
			mainWindow.document.body.appendChild(root);
		});
		teardown(() => root.remove());

		/** A row 100px wide holding 300px of chips, with `overflow` sideways. */
		const row = (overflow: string) => {
			const element = root.appendChild(document.createElement('div'));
			element.style.cssText = `width: 100px; overflow-x: ${overflow}; white-space: nowrap;`;
			const chip = element.appendChild(document.createElement('button'));
			chip.style.cssText = 'display: inline-block; width: 300px;';
			return { element, chip };
		};

		test('finds the row a chip scrolls in', () => {
			const { element, chip } = row('auto');
			assert.strictEqual(findHorizontalScroller(chip, root), element);
		});

		test('skips rows that clip or have nothing more to show', () => {
			assert.strictEqual(findHorizontalScroller(row('hidden').chip, root), undefined);
			const { element, chip } = row('auto');
			chip.style.width = '50px';
			assert.strictEqual(findHorizontalScroller(chip, root), undefined, `${element.scrollWidth}`);
		});

		test('leaves text fields alone', () => {
			const { element } = row('auto');
			const input = element.appendChild(document.createElement('input'));
			assert.strictEqual(findHorizontalScroller(input, root), undefined);
		});
	});

	suite('tap click', () => {
		const sleep = () => new Promise(resolve => setTimeout(resolve, 5));

		/** A Tap as Gesture sends it: one event, dispatched to each target that holds the finger. */
		const tap = (initialTarget: Element, ...targets: Element[]) => {
			const event = mainWindow.document.createEvent('CustomEvent') as unknown as GestureEvent;
			event.initEvent(TouchEventType.Tap, false, true);
			event.initialTarget = initialTarget;
			event.pageX = 10;
			event.pageY = 10;
			for (const target of targets) {
				target.dispatchEvent(event);
			}
			return event;
		};

		function fixture() {
			const root = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			const view = root.appendChild(mainWindow.document.createElement('div'));
			const button = view.appendChild(mainWindow.document.createElement('button'));
			const label = button.appendChild(mainWindow.document.createElement('span'));
			let clicks = 0;
			button.addEventListener('click', () => clicks++);
			return { root, view, button, label, clicks: () => clicks };
		}

		test('a tap a view took sends its click to the plain button under the finger', async () => {
			const f = fixture();
			const bridge = installVoltTapClick(f.root, () => true);
			try {
				tap(f.label, f.view);
				await sleep();
				assert.strictEqual(f.clicks(), 1);
			} finally {
				bridge.dispose();
				f.root.remove();
			}
		});

		test('no click when the control answers taps itself, a handler took the tap, or it is off', async () => {
			const f = fixture();
			let enabled = true;
			const bridge = installVoltTapClick(f.root, () => enabled);
			try {
				tap(f.label, f.button, f.view);
				await sleep();
				assert.strictEqual(f.clicks(), 0, 'the button is a gesture target of its own');

				f.view.addEventListener(TouchEventType.Tap, e => e.preventDefault(), { once: true });
				tap(f.label, f.view);
				await sleep();
				assert.strictEqual(f.clicks(), 0, 'a handler prevented the tap');

				f.button.disabled = true;
				tap(f.label, f.view);
				await sleep();
				assert.strictEqual(f.clicks(), 0, 'disabled');
				f.button.disabled = false;

				enabled = false;
				tap(f.label, f.view);
				await sleep();
				assert.strictEqual(f.clicks(), 0, 'not a touch-first window');
			} finally {
				bridge.dispose();
				f.root.remove();
			}
		});
	});

	suite('surfaces', () => {
		teardown(() => resetVoltSurfacesForTesting());

		test('each surface stacks above the last; closing one hands the top back', () => {
			const first = openVoltSurface({ dismiss: () => { }, dismissible: true });
			const second = openVoltSurface({ dismiss: () => { }, dismissible: true });
			assert.ok(second.zIndex > first.zIndex);
			assert.strictEqual(second.isTop(), true);
			assert.strictEqual(first.isTop(), false);
			second.dispose();
			assert.strictEqual(first.isTop(), true);
			first.dispose();
			assert.strictEqual(openVoltSurfaceCount(), 0);
		});

		test('closing everything dismisses the newest first', () => {
			const order: string[] = [];
			const entries: { dispose(): void }[] = [];
			for (const name of ['sheet', 'page']) {
				const entry = openVoltSurface({ dismiss: () => { order.push(name); entry.dispose(); }, dismissible: true });
				entries.push(entry);
			}
			dismissAllVoltSurfaces();
			assert.deepStrictEqual(order, ['page', 'sheet']);
			assert.strictEqual(openVoltSurfaceCount(), 0);
		});

		test('disposing twice is harmless', () => {
			const entry = openVoltSurface({ dismiss: () => { }, dismissible: false });
			entry.dispose();
			entry.dispose();
			assert.strictEqual(openVoltSurfaceCount(), 0);
		});
	});

	suite('focus guard', () => {
		let root: HTMLElement;
		setup(() => {
			root = mainWindow.document.createElement('div');
			mainWindow.document.body.appendChild(root);
		});
		teardown(() => root.remove());

		const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className = ''): HTMLElementTagNameMap[K] => {
			const element = parent.appendChild(mainWindow.document.createElement(tag));
			element.className = className;
			return element;
		};
		const NOW = 10_000;
		const tapped = (target: Element, ago = 50) => ({ pointer: { target, time: NOW - ago } });

		test('what opens no keyboard always takes focus', () => {
			const checkbox = add(root, 'input');
			checkbox.type = 'checkbox';
			const readOnly = add(root, 'input');
			readOnly.readOnly = true;
			const noKeyboard = add(root, 'input');
			noKeyboard.inputMode = 'none';
			for (const element of [add(root, 'button'), add(root, 'div'), checkbox, readOnly, noKeyboard]) {
				assert.strictEqual(voltOpensKeyboard(element), false, element.outerHTML);
				assert.strictEqual(voltAllowsFocus(element, null, {}, NOW), true, element.outerHTML);
			}
		});

		test('a field nobody touched is refused: a picker opening, focus handed back after a menu', () => {
			const input = add(root, 'input');
			const area = add(root, 'textarea');
			const editable = add(root, 'div');
			editable.setAttribute('contenteditable', 'true');
			const opener = add(root, 'button');
			for (const field of [input, area, editable]) {
				assert.strictEqual(voltOpensKeyboard(field), true, field.outerHTML);
				assert.strictEqual(voltAllowsFocus(field, null, {}, NOW), false, 'no intent');
				assert.strictEqual(voltAllowsFocus(field, opener, tapped(opener), NOW), false, 'a tap on what opened it');
			}
		});

		test('a tap on the field, its frame or its label opens the keyboard, for a moment', () => {
			const box = add(root, 'div', 'monaco-inputbox');
			const frame = add(box, 'div', 'ibwrapper');
			const input = add(frame, 'input');
			input.id = 'volt-focus-guard-field';
			const label = add(root, 'label');
			label.htmlFor = input.id;
			assert.strictEqual(voltAllowsFocus(input, null, tapped(input), NOW), true, 'the field');
			assert.strictEqual(voltAllowsFocus(input, null, tapped(box), NOW), true, 'its frame');
			assert.strictEqual(voltAllowsFocus(input, null, tapped(label), NOW), true, 'its label');
			assert.strictEqual(voltAllowsFocus(input, null, tapped(input, VOLT_FOCUS_INTENT_MS), NOW), true, 'at the limit');
			assert.strictEqual(voltAllowsFocus(input, null, tapped(input, VOLT_FOCUS_INTENT_MS + 1), NOW), false, 'too long ago');
			assert.strictEqual(voltAllowsFocus(input, null, { pointer: { target: input, time: NOW + 5 } }, NOW), false, 'a clock that went back');
		});

		test('a tap in the code editor focuses its hidden textarea; a tap on a tab does not', () => {
			const tab = add(root, 'div', 'tab');
			const editor = add(root, 'div', 'monaco-editor');
			const lines = add(editor, 'div', 'view-lines');
			const hidden = add(editor, 'textarea', 'inputarea');
			assert.strictEqual(voltAllowsFocus(hidden, null, tapped(lines), NOW), true);
			assert.strictEqual(voltAllowsFocus(hidden, null, tapped(tab), NOW), false);
			// Already typing there: the editor moves focus between its own parts freely.
			const find = add(add(editor, 'div', 'monaco-inputbox'), 'input');
			assert.strictEqual(voltAllowsFocus(find, hidden, {}, NOW), true);
			assert.strictEqual(voltAllowsFocus(hidden, hidden, {}, NOW), true);
		});

		test('a control beside a field is not the field, unless focus just left the field for it', () => {
			const composer = add(root, 'div', 'volt-agent-composer');
			const field = add(composer, 'textarea');
			const send = add(composer, 'button');
			const padding = add(composer, 'div');
			assert.strictEqual(voltAllowsFocus(field, null, tapped(padding), NOW), true, 'the composer around the field');
			// The composer's field can be a code editor of its own: the composer around it still counts.
			const hidden = add(add(composer, 'div', 'monaco-editor'), 'textarea', 'inputarea');
			assert.strictEqual(voltAllowsFocus(hidden, null, tapped(padding), NOW), true, 'an editor inside the composer');
			assert.strictEqual(voltAllowsFocus(hidden, send, tapped(send), NOW), false, 'Send beside it');
			assert.strictEqual(voltAllowsFocus(field, send, tapped(send), NOW), false, 'Send with the keyboard down');
			assert.strictEqual(voltAllowsFocus(field, send, { ...tapped(send), blur: { target: field, time: NOW - 80 } }, NOW), true, 'Send while typing');
			assert.strictEqual(voltAllowsFocus(field, send, { blur: { target: field, time: NOW - 5000 } }, NOW), false, 'long after');
			const other = add(root, 'input');
			assert.strictEqual(voltAllowsFocus(other, send, { blur: { target: field, time: NOW - 80 } }, NOW), false, 'another field');
		});

		test('a key press is the person asking', () => {
			const input = add(root, 'input');
			assert.strictEqual(voltAllowsFocus(input, null, { keyTime: NOW - 100 }, NOW), true);
			assert.strictEqual(voltAllowsFocus(input, null, { keyTime: NOW - 5000 }, NOW), false);
		});

		test('installed, focus() and select() on an untouched field do nothing; a tap, a bypass or turning it off lets them through', () => {
			const opener = add(root, 'button');
			const input = add(root, 'input');
			input.value = 'main';
			const nativeFocus = mainWindow.HTMLElement.prototype.focus;
			let enabled = true;
			const guard = installVoltFocusGuard(mainWindow, () => enabled);
			try {
				opener.focus();
				assert.strictEqual(mainWindow.document.activeElement, opener, 'buttons take focus');
				input.focus();
				input.select();
				assert.strictEqual(mainWindow.document.activeElement, opener, 'the field is refused');

				voltFocusForUser(input);
				assert.strictEqual(mainWindow.document.activeElement, input, 'asked for by name');
				opener.focus();

				input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
				input.focus();
				assert.strictEqual(mainWindow.document.activeElement, input, 'tapped');

				enabled = false;
				opener.focus();
				opener.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
				input.focus();
				assert.strictEqual(mainWindow.document.activeElement, input, 'off: the desktop');
			} finally {
				guard.dispose();
			}
			assert.strictEqual(mainWindow.HTMLElement.prototype.focus, nativeFocus, 'disposed: the browser\'s own focus()');
		});

		test('a refused field under a sheet lets go of the keyboard: the sheet takes focus', () => {
			const under = add(root, 'input');
			const sheet = add(root, 'div', 'volt-sheet');
			sheet.tabIndex = -1;
			const search = add(sheet, 'input');
			const guard = installVoltFocusGuard(mainWindow, () => true);
			try {
				voltFocusForUser(under);
				assert.strictEqual(mainWindow.document.activeElement, under);
				// Long enough ago that neither the bypass's focus nor a key counts.
				search.focus();
				assert.strictEqual(mainWindow.document.activeElement, sheet);
			} finally {
				guard.dispose();
			}
		});
	});

	suite('native touch', () => {
		let root: HTMLElement;
		setup(() => {
			root = mainWindow.document.createElement('div');
			mainWindow.document.body.appendChild(root);
		});
		teardown(() => root.remove());

		/** A box 100px tall holding 400px of content, with `overflow` down. */
		const box = (overflow: string, className = '') => {
			const element = root.appendChild(document.createElement('div'));
			element.className = className;
			element.style.cssText = `height: 100px; overflow-y: ${overflow};`;
			const content = element.appendChild(document.createElement('div'));
			content.style.height = '400px';
			return { element, content };
		};

		test('a text field is the browser\'s; the code editor\'s hidden one is not', () => {
			const input = root.appendChild(document.createElement('input'));
			assert.strictEqual(voltNativeTouch(input, root), VoltNativeTouch.Field);
			assert.strictEqual(isVoltNativeField(input), true);
			const editor = root.appendChild(document.createElement('div'));
			editor.className = 'monaco-editor';
			const hidden = editor.appendChild(document.createElement('textarea'));
			assert.strictEqual(isVoltNativeField(hidden), false);
			assert.strictEqual(voltNativeTouch(hidden, root), undefined);
			assert.strictEqual(voltNativeTouch(root.appendChild(document.createElement('button')), root), undefined);
		});

		test('content in a native scroller pans natively; clipped or fitting content does not', () => {
			assert.strictEqual(voltNativeTouch(box('auto').content, root), VoltNativeTouch.Scroll);
			assert.strictEqual(voltNativeTouch(box('scroll').content, root), VoltNativeTouch.Scroll);
			assert.strictEqual(voltNativeTouch(box('hidden').content, root), undefined);
			const fits = box('auto');
			fits.content.style.height = '50px';
			assert.strictEqual(voltNativeTouch(fits.content, root), undefined);
		});

		test('what scrolls itself keeps its touches, inside a native scroller too', () => {
			const page = box('auto');
			/** A VS Code list `height` px tall holding `rowsHeight` px of rows. */
			const listIn = (parent: HTMLElement, height: number, rowsHeight: number) => {
				const list = parent.appendChild(document.createElement('div'));
				list.className = 'monaco-list';
				list.style.cssText = `height: ${height}px; overflow: hidden;`;
				const scrollable = list.appendChild(document.createElement('div'));
				scrollable.className = 'monaco-scrollable-element';
				const rows = scrollable.appendChild(document.createElement('div'));
				rows.className = 'monaco-list-rows';
				rows.style.height = `${rowsHeight}px`;
				return rows.appendChild(document.createElement('div'));
			};
			assert.strictEqual(voltNativeTouch(listIn(page.content, 60, 300), root), undefined, 'a list with more rows than it shows');
			// A list as tall as its rows is a section of the page: the page scrolls under a finger on it.
			assert.strictEqual(voltNativeTouch(listIn(page.content, 60, 60), root), VoltNativeTouch.Scroll, 'a list that fits');
			assert.strictEqual(voltNativeTouch(listIn(root, 60, 60), root), undefined, 'a list that fits, with nothing scrolling around it');
			// A button on the page, outside the list, is in the page's own scroller.
			assert.strictEqual(voltNativeTouch(page.content.appendChild(document.createElement('button')), root), VoltNativeTouch.Scroll);
			// The chat's thread scrolls by its own touch handling.
			const thread = box('auto', 'monaco-scrollable-element touch-scrolling');
			assert.strictEqual(voltNativeTouch(thread.content, root), undefined);
		});

		test('a long press in a field keeps the platform\'s menu: the workbench never hears of it', () => {
			const input = root.appendChild(document.createElement('input'));
			const button = root.appendChild(document.createElement('button'));
			const heard: EventTarget[] = [];
			const listener = (e: Event) => {
				heard.push(e.target!);
				e.preventDefault();
			};
			root.addEventListener('contextmenu', listener);
			let enabled = true;
			const native = installVoltNativeTouch(root, () => enabled);
			try {
				const press = (target: HTMLElement) => {
					const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
					target.dispatchEvent(event);
					return event.defaultPrevented;
				};
				assert.strictEqual(press(input), false, 'the field\'s menu is the platform\'s');
				assert.strictEqual(press(button), true, 'a button\'s is the workbench\'s');
				enabled = false;
				assert.strictEqual(press(input), true, 'off: as on the desktop');
				assert.deepStrictEqual(heard, [button, input]);
			} finally {
				native.dispose();
				root.removeEventListener('contextmenu', listener);
			}
		});
	});

	suite('scrolling under a finger', () => {
		let root: HTMLElement;
		setup(() => {
			root = mainWindow.document.createElement('div');
			mainWindow.document.body.appendChild(root);
		});
		teardown(() => root.remove());

		const scrollable = (options: { vertical?: ScrollbarVisibility; horizontal?: ScrollbarVisibility }) => {
			const element = document.createElement('div');
			element.style.cssText = 'width: 100px; height: 100px;';
			const content = element.appendChild(document.createElement('div'));
			content.style.cssText = 'width: 300px; height: 400px;';
			const scroll = new DomScrollableElement(element, options);
			root.appendChild(scroll.getDomNode());
			scroll.scanDomNode();
			return { element, scroll };
		};

		test('the axes that show a scrollbar are the ones a finger scrolls', () => {
			const page = scrollable({ vertical: ScrollbarVisibility.Auto, horizontal: ScrollbarVisibility.Hidden });
			const strip = scrollable({ vertical: ScrollbarVisibility.Hidden, horizontal: ScrollbarVisibility.Visible });
			const both = scrollable({});
			try {
				assert.deepStrictEqual([page.element.classList.contains('volt-touch-scroll-y'), page.element.classList.contains('volt-touch-scroll-x')], [true, false]);
				assert.deepStrictEqual([strip.element.classList.contains('volt-touch-scroll-y'), strip.element.classList.contains('volt-touch-scroll-x')], [false, true]);
				assert.deepStrictEqual([both.element.classList.contains('volt-touch-scroll-y'), both.element.classList.contains('volt-touch-scroll-x')], [true, true]);
			} finally {
				page.scroll.dispose();
				strip.scroll.dispose();
				both.scroll.dispose();
			}
		});

		test('the scroll position follows the element when the browser scrolls it', async () => {
			const { element, scroll } = scrollable({ vertical: ScrollbarVisibility.Auto, horizontal: ScrollbarVisibility.Hidden });
			try {
				const seen: number[] = [];
				// Position changes only: a size the element reports first is not a scroll.
				const listener = scroll.onScroll(e => { if (e.scrollTopChanged) { seen.push(e.scrollTop); } });
				// The element is looked at in the frame after its scroll event.
				const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => setTimeout(resolve, 0)));
				// What voltMobile.css does on a touch screen, and a finger after it.
				element.style.overflowY = 'auto';
				element.scrollTop = 120;
				element.dispatchEvent(new Event('scroll'));
				await nextFrame();
				assert.strictEqual(scroll.getScrollPosition().scrollTop, 120);
				assert.deepStrictEqual(seen, [120]);
				assert.strictEqual(element.scrollTop, 120, 'the element is left where the finger put it');

				// The model still drives the element, and hearing of its own change is not a new one.
				scroll.setScrollPosition({ scrollTop: 40 });
				element.dispatchEvent(new Event('scroll'));
				await nextFrame();
				assert.strictEqual(element.scrollTop, 40);
				assert.deepStrictEqual(seen, [120, 40]);
				listener.dispose();
			} finally {
				scroll.dispose();
			}
		});
	});
});
