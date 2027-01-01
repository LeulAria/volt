/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { VOLT_LAYOUTS_EXTENSION_POINT, VOLT_LOOKS_EXTENSION_POINT, VOLT_PLAYGROUND_MARKER, voltCustomizeAgentsMd, voltPlaygroundDraft } from '../../common/voltCustomizeDocs.js';
import {
	IVoltLayout, IVoltLook, mergeVoltCustomize, parseVoltCustomizeJson, resolveVoltCustomize, splitVoltCustomizeId, validateVoltLayout, validateVoltLook,
	VOLT_BUILTIN_LAYOUTS, VOLT_BUILTIN_LOOKS, voltCustomizeOverrides, voltCustomizeSlug, voltLayoutStateKey, voltLayoutWindowState, VoltSettingScopeLookup,
} from '../../common/voltCustomizeModel.js';
import { clampVoltLookValue, VOLT_LOOK_TOKENS, voltLookCssVariable, voltLookCssVariables, voltLookTargetSetting, voltLookToken } from '../../common/voltLookTokens.js';
import { defaultVoltSlotPlacement, IVoltSlotItem, moveVoltSlotItem, resetVoltIconColumn, resolveVoltSlotPlacement, unplacedVoltSlotItems, VoltSlotService } from '../../common/voltSlots.js';
import { decodeVoltContextDrag, encodeVoltContextDrag, voltPartContext, voltPartIdFromContext } from '../../common/voltCustomizeContext.js';
import { allVoltCustomizeParts } from '../../common/voltCustomizeParts.js';

const scopeOf: VoltSettingScopeLookup = id => id === 'workbench.tree.indent' ? 'window' : id === 'update.mode' ? 'other' : 'unknown';

suite('Volt customize: look tokens', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('CSS variable names are kebab case under --volt-look-', () => {
		assert.strictEqual(voltLookCssVariable('composer.radius'), '--volt-look-composer-radius');
		assert.strictEqual(voltLookCssVariable('chat.userBubblePaddingY'), '--volt-look-chat-user-bubble-padding-y');
		assert.strictEqual(voltLookCssVariable('chat.inlineCodeFontSize'), '--volt-look-chat-inline-code-font-size');
	});

	test('token ids and CSS variables are unique', () => {
		const ids = VOLT_LOOK_TOKENS.map(entry => entry.id);
		assert.strictEqual(new Set(ids).size, ids.length);
		assert.strictEqual(new Set(ids.map(voltLookCssVariable)).size, ids.length);
		for (const entry of VOLT_LOOK_TOKENS) {
			assert.ok(entry.default >= entry.minimum && entry.default <= entry.maximum, entry.id);
		}
	});

	test('values are clamped and strings with px are read', () => {
		const radius = voltLookToken('composer.radius')!;
		assert.strictEqual(clampVoltLookValue(radius, 12), 12);
		assert.strictEqual(clampVoltLookValue(radius, '14px'), 14);
		assert.strictEqual(clampVoltLookValue(radius, 500), radius.maximum);
		assert.strictEqual(clampVoltLookValue(radius, -3), 0);
		assert.strictEqual(clampVoltLookValue(radius, 'round'), undefined);
		assert.strictEqual(clampVoltLookValue(radius, Number.NaN), undefined);
	});

	test('an untouched Volt sets no CSS variable', () => {
		const defaults = new Map(VOLT_LOOK_TOKENS.map(entry => [`volt.look.${entry.id}`, entry.default]));
		assert.strictEqual(voltLookCssVariables(id => defaults.get(id)).size, 0);
		const changed = voltLookCssVariables(id => id === 'volt.look.composer.radius' ? 12 : id === 'volt.look.chat.lineHeight' ? 1.7 : defaults.get(id));
		assert.deepStrictEqual([...changed], [['--volt-look-chat-line-height', '1.7'], ['--volt-look-composer-radius', '12px']]);
	});

	test('aliases point at the settings that own them', () => {
		assert.strictEqual(voltLookTargetSetting('chat.width'), 'volt.chat.width');
		assert.strictEqual(voltLookTargetSetting('composer.radius'), 'volt.look.composer.radius');
		assert.strictEqual(voltLookTargetSetting('nope'), undefined);
	});
});

suite('Volt customize: files', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('JSON with comments and trailing commas parses; errors carry a position', () => {
		assert.deepStrictEqual(parseVoltCustomizeJson('{ // a look\n "tokens": { "composer.radius": 12, }, }').value, { tokens: { 'composer.radius': 12 } });
		const broken = parseVoltCustomizeJson('{\n "tokens": { "composer.radius": }\n}');
		assert.strictEqual(broken.value, undefined);
		assert.match(broken.errors[0], /^line 2, column \d+: /);
		assert.deepStrictEqual(parseVoltCustomizeJson('[1]').errors, ['The file must hold one JSON object.']);
	});

	test('a look keeps good values and reports the rest', () => {
		const { value, errors } = validateVoltLook({
			label: 'Ocean',
			tokens: { 'composer.radius': 99, 'chat.width': 'wide', 'chat.gutter': 'wide', 'nope.token': 1 },
			colors: { 'sideBar.background': '#0b2a57', 'editor.background': 'blue', 'bad id!': '#000000' },
			settings: { 'workbench.tree.indent': 12, 'update.mode': 'none', 'made.up': 1 },
		}, scopeOf);
		assert.deepStrictEqual(value.tokens, { 'composer.radius': 40, 'chat.width': 'wide' });
		assert.deepStrictEqual(value.colors, { 'sideBar.background': '#0b2a57' });
		assert.deepStrictEqual(value.settings, { 'workbench.tree.indent': 12 });
		assert.strictEqual(errors.length, 6);
		assert.ok(errors.some(error => error.includes('"tokens.chat.gutter" must be a number')));
		assert.ok(errors.some(error => error.includes('applies to the whole app')));
	});

	test('a layout reads its window state and rejects unknown fields', () => {
		const { value, errors } = validateVoltLayout({
			label: 'Desk',
			sidebar: { visible: false, width: 260 },
			filesSidebar: { open: true, view: 'scm' },
			rightPanel: { open: true, commands: ['a.b'] },
			chat: { width: 'wide' },
			bottomPanel: {},
		}, scopeOf);
		assert.deepStrictEqual(value.sidebar, { visible: false, width: 260, rail: undefined });
		assert.deepStrictEqual(value.filesSidebar, { open: true, view: 'scm' });
		assert.deepStrictEqual(errors, [`"bottomPanel" is not a layout field. Fields: label, description, extends, look, tokens, colors, settings, sidebar, chat, filesSidebar, rightPanel, slots, preview.`]);
		assert.strictEqual(validateVoltLayout({ sidebar: { width: 40 } }, scopeOf).errors.length, 1);
		assert.strictEqual(validateVoltLayout({ filesSidebar: { view: 'terminal' } }, scopeOf).errors.length, 1);
	});
});

suite('Volt customize: inheritance and overrides', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('merge: objects key by key, null removes, anything else replaces', () => {
		assert.deepStrictEqual(
			mergeVoltCustomize({ tokens: { a: 1, b: 2 }, colors: { x: '#000000' }, label: 'Base' }, { tokens: { b: 3, a: null }, label: 'Mine' }),
			{ tokens: { b: 3 }, colors: { x: '#000000' }, label: 'Mine' },
		);
	});

	test('extends chains merge parent first and report loops and missing parents', () => {
		const files: Record<string, IVoltLayout> = {
			'ext/board': { label: 'Board', sidebar: { visible: true, width: 240 }, tokens: { 'composer.radius': 8 } },
			'home/mine': { extends: 'ext/board', sidebar: { width: 300 }, tokens: { 'chat.gutter': 30 } },
			'home/loop-a': { extends: 'home/loop-b' },
			'home/loop-b': { extends: 'home/loop-a' },
			'home/orphan': { extends: 'ext/gone', label: 'Orphan' },
		};
		const mine = resolveVoltCustomize('home/mine', id => files[id]);
		assert.deepStrictEqual(mine.chain, ['home/mine', 'ext/board']);
		assert.deepStrictEqual(mine.value, { label: 'Board', sidebar: { visible: true, width: 300 }, tokens: { 'composer.radius': 8, 'chat.gutter': 30 } });
		assert.match(resolveVoltCustomize('home/loop-a', id => files[id]).errors[0], /extends it back/);
		const orphan = resolveVoltCustomize('home/orphan', id => files[id]);
		assert.deepStrictEqual(orphan.value, { label: 'Orphan' });
		assert.match(orphan.errors[0], /not installed/);
		assert.strictEqual(resolveVoltCustomize('home/none', id => files[id]).value, undefined);
	});

	test('overrides: tokens become settings, colors become colorCustomizations, the look wins', () => {
		const layout: IVoltLayout = { chat: { width: 'wide' }, tokens: { 'composer.radius': 8, 'chat.gutter': 30 }, colors: { 'sideBar.background': '#111111' } };
		const look: IVoltLook = { tokens: { 'composer.radius': 24, 'font.ui': 'Inter' }, colors: { 'editor.background': '#222222' }, settings: { 'workbench.tree.indent': 12 } };
		assert.deepStrictEqual(voltCustomizeOverrides(layout, look), {
			'volt.look.composer.radius': 24,
			'volt.look.chat.gutter': 30,
			'volt.chat.width': 'wide',
			'volt.appearance.uiFontFamily': 'Inter',
			'workbench.tree.indent': 12,
			'workbench.colorCustomizations': { 'sideBar.background': '#111111', 'editor.background': '#222222' },
		});
		assert.deepStrictEqual(voltCustomizeOverrides(undefined, undefined), {});
	});

	test('the default layout and Volt with nothing picked set nothing', () => {
		const builtin = VOLT_BUILTIN_LAYOUTS.find(entry => entry.name === 'default')!.value;
		assert.deepStrictEqual(voltCustomizeOverrides(builtin, undefined), {});
		assert.deepStrictEqual(voltLayoutWindowState(builtin), { sidebarVisible: undefined, sidebarWidth: undefined, sidebarRail: undefined, filesSidebarOpen: undefined, filesSidebarView: undefined, rightPanelOpen: undefined, rightPanelCommands: undefined });
	});

	test('Volt\'s own looks and layouts are valid files', () => {
		for (const entry of VOLT_BUILTIN_LOOKS) {
			assert.deepStrictEqual(validateVoltLook(entry.value as Record<string, unknown>, scopeOf).errors, [], entry.name);
		}
		for (const entry of VOLT_BUILTIN_LAYOUTS) {
			assert.deepStrictEqual(validateVoltLayout(entry.value as Record<string, unknown>, scopeOf).errors, [], entry.name);
		}
	});

	test('the window state key changes with the file, not with the window', () => {
		const a = voltLayoutStateKey('home/desk', voltLayoutWindowState({ sidebar: { visible: true } }));
		assert.strictEqual(a, voltLayoutStateKey('home/desk', voltLayoutWindowState({ sidebar: { visible: true }, tokens: { 'chat.gutter': 4 } })));
		assert.notStrictEqual(a, voltLayoutStateKey('home/desk', voltLayoutWindowState({ sidebar: { visible: false } })));
	});

	test('ids and slugs', () => {
		assert.deepStrictEqual(splitVoltCustomizeId('acme.board/board'), { source: 'acme.board', name: 'board' });
		assert.strictEqual(splitVoltCustomizeId('nope'), undefined);
		assert.strictEqual(voltCustomizeSlug('  My Blue Volt! '), 'my-blue-volt');
		assert.strictEqual(voltCustomizeSlug('???'), 'untitled');
	});
});

suite('Volt customize: slots', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// Volt's pages start in the sidebar's icon column, Settings at its bottom; the footer starts empty.
	// Fleet is first: it shows the chats that wait on you, as the Inbox did.
	const pages = ['volt.fleet', 'volt.chats', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.usage', 'volt.extensionsView'];

	test('every item starts in its own slot', () => {
		const placement = defaultVoltSlotPlacement();
		assert.deepStrictEqual(placement['sidebar.header'], ['volt.filter', 'volt.collapseAll', 'volt.openWorkspace', 'volt.newChat']);
		assert.deepStrictEqual(placement['activityBar.top'], pages);
		assert.deepStrictEqual(placement['activityBar.bottom'], ['volt.settings', 'volt.account']);
		assert.deepStrictEqual(placement['sidebar.footer'], []);
		assert.deepStrictEqual(placement.hidden, []);
	});

	test('a named item moves; the rest keep their slot and order', () => {
		const placement = resolveVoltSlotPlacement({ 'sidebar.header': ['volt.settings', 'volt.newChat'], hidden: ['volt.automations'] });
		assert.deepStrictEqual(placement['sidebar.header'], ['volt.settings', 'volt.newChat', 'volt.filter', 'volt.collapseAll', 'volt.openWorkspace']);
		assert.deepStrictEqual(placement['activityBar.top'], pages.filter(id => id !== 'volt.automations'));
		assert.deepStrictEqual(placement.hidden, ['volt.automations']);
	});

	test('unknown ids are dropped and an item is placed once', () => {
		const placement = resolveVoltSlotPlacement({ 'sidebar.header': ['volt.settings', 'nope'], 'sidebar.footer': ['volt.settings'] });
		assert.deepStrictEqual(placement['sidebar.header'].filter(id => id === 'volt.settings').length, 1);
		assert.ok(!placement['sidebar.footer'].includes('volt.settings'));
		assert.ok(!Object.values(placement).flat().includes('nope'));
	});

	test('layouts validate slots and items', () => {
		const ok = validateVoltLayout({ slots: { 'sidebar.header': ['volt.settings'] } }, scopeOf);
		assert.deepStrictEqual(ok.errors, []);
		assert.deepStrictEqual(ok.value.slots, { 'sidebar.header': ['volt.settings'] });
		const bad = validateVoltLayout({ slots: { 'titlebar.left': ['volt.settings'], 'sidebar.footer': ['volt.gear'] } }, scopeOf);
		assert.strictEqual(bad.errors.length, 2);
		assert.match(bad.errors[0], /is not a slot/);
		assert.match(bad.errors[1], /is not an item/);
	});

	test('the activity bar starts with Volt\'s pages; the files sidebar\'s views wait unplaced', () => {
		const placement = defaultVoltSlotPlacement();
		assert.deepStrictEqual(placement['activityBar.top'], pages);
		assert.deepStrictEqual(placement['activityBar.bottom'], ['volt.settings', 'volt.account']);
		assert.deepStrictEqual(unplacedVoltSlotItems(placement), ['volt.explorer', 'volt.search', 'volt.sourceControl', 'volt.runAndDebug', 'volt.pullRequests', 'volt.extensions']);
	});

	test('Fleet, Pull Requests and Usage can be hidden and moved like any other page', () => {
		const hidden = moveVoltSlotItem(defaultVoltSlotPlacement(), undefined, 'volt.fleet', 'hidden');
		const without = resolveVoltSlotPlacement(undefined, () => true, [], hidden);
		assert.deepStrictEqual(without['activityBar.top'], pages.filter(id => id !== 'volt.fleet'));
		assert.deepStrictEqual(without.hidden, ['volt.fleet']);
		const moved = moveVoltSlotItem(without, hidden, 'volt.fleet', 'activityBar.top', 'volt.extensionsView');
		assert.deepStrictEqual(resolveVoltSlotPlacement(undefined, () => true, [], moved)['activityBar.top'], ['volt.chats', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.usage', 'volt.fleet', 'volt.extensionsView']);
	});

	test('a saved column order from before keeps its order, and the new items join their neighbours', () => {
		const user = { 'activityBar.top': ['volt.fleet', 'volt.chats'] };
		const placement = resolveVoltSlotPlacement(undefined, () => true, [], user);
		assert.deepStrictEqual(placement['activityBar.top'], ['volt.fleet', 'volt.chats', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.usage', 'volt.extensionsView']);
		assert.deepStrictEqual(user, { 'activityBar.top': ['volt.fleet', 'volt.chats'] });
		// Every page the column had before, in an order of the user's own.
		const old = resolveVoltSlotPlacement(undefined, () => true, [], { 'activityBar.top': ['volt.extensionsView', 'volt.usage', 'volt.chats', 'volt.automations'] });
		assert.deepStrictEqual(old['activityBar.top'], ['volt.library', 'volt.extensionsView', 'volt.usage', 'volt.fleet', 'volt.chats', 'volt.pullRequestsPage', 'volt.automations']);
	});

	test('a saved layout that names Mission Control, which is gone, resolves without it, and what is stored stays as it was', () => {
		const saved: { user: Record<string, string[]>; top: string[]; hidden: string[] }[] = [
			{ user: { 'activityBar.top': ['volt.missionControl'] }, top: pages, hidden: [] },
			{ user: { hidden: ['volt.missionControl', 'volt.usage'] }, top: pages.filter(id => id !== 'volt.usage'), hidden: ['volt.usage'] },
			{
				user: { 'activityBar.top': ['volt.missionControl', 'volt.automations', 'volt.chats'] },
				top: ['volt.pullRequestsPage', 'volt.automations', 'volt.fleet', 'volt.chats', 'volt.library', 'volt.usage', 'volt.extensionsView'],
				hidden: [],
			},
		];
		for (const { user, top, hidden } of saved) {
			const before = JSON.stringify(user);
			for (const placement of [resolveVoltSlotPlacement(undefined, () => true, [], user), resolveVoltSlotPlacement(user)]) {
				assert.deepStrictEqual(placement['activityBar.top'], top, before);
				assert.deepStrictEqual(placement.hidden, hidden, before);
			}
			assert.strictEqual(JSON.stringify(user), before);
		}
	});

	test('a saved layout that names the Inbox, which is gone, resolves without it, and what is stored stays as it was', () => {
		const saved: { user: Record<string, string[]>; top: string[]; hidden: string[] }[] = [
			// A column the user arranged when the Inbox was on top: Fleet stays where they put it.
			{ user: { 'activityBar.top': ['volt.inbox', 'volt.chats', 'volt.fleet', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.usage', 'volt.extensionsView'] }, top: ['volt.chats', 'volt.fleet', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.usage', 'volt.extensionsView'], hidden: [] },
			// Hiding the Inbox never hides Fleet.
			{ user: { hidden: ['volt.inbox'] }, top: pages, hidden: [] },
			{ user: { 'sidebar.footer': ['volt.inbox', 'volt.newChat'] }, top: pages, hidden: [] },
		];
		for (const { user, top, hidden } of saved) {
			const before = JSON.stringify(user);
			for (const placement of [resolveVoltSlotPlacement(undefined, () => true, [], user), resolveVoltSlotPlacement(user)]) {
				assert.deepStrictEqual(placement['activityBar.top'], top, before);
				assert.deepStrictEqual(placement.hidden, hidden, before);
				assert.ok(!Object.values(placement).flat().includes('volt.inbox'), before);
			}
			assert.strictEqual(JSON.stringify(user), before);
		}
		assert.ok(!unplacedVoltSlotItems(defaultVoltSlotPlacement()).includes('volt.inbox'));
	});

	test('a saved Skills & Plugins button is read as Library, and what is stored stays as it was', () => {
		const user = { 'activityBar.top': ['volt.customize', 'volt.chats'] };
		assert.deepStrictEqual(resolveVoltSlotPlacement(undefined, () => true, [], user)['activityBar.top'], ['volt.library', 'volt.fleet', 'volt.chats', 'volt.pullRequestsPage', 'volt.automations', 'volt.usage', 'volt.extensionsView']);
		assert.deepStrictEqual(user, { 'activityBar.top': ['volt.customize', 'volt.chats'] });
		assert.deepStrictEqual(resolveVoltSlotPlacement({ hidden: ['volt.customize'] }).hidden, ['volt.library']);
		// Library's own place wins over the old name's, and it shows once.
		const both = resolveVoltSlotPlacement(undefined, () => true, [], { 'sidebar.header': ['volt.customize'], 'activityBar.bottom': ['volt.library'] });
		assert.deepStrictEqual(both['activityBar.bottom'], ['volt.library', 'volt.settings', 'volt.account']);
		assert.ok(!Object.values(both).flat().includes('volt.customize'));
		assert.strictEqual(Object.values(both).flat().filter(id => id === 'volt.library').length, 1);
		// Moving Library from there leaves the old name without effect.
		const next = moveVoltSlotItem(resolveVoltSlotPlacement(undefined, () => true, [], user), user, 'volt.library', 'hidden');
		assert.deepStrictEqual(resolveVoltSlotPlacement(undefined, () => true, [], next).hidden, ['volt.library']);
		assert.strictEqual(resetVoltIconColumn({ 'sidebar.header': ['volt.customize'] }), undefined);
		const service = new VoltSlotService();
		assert.ok(!service.items.some(item => item.id === 'volt.customize'), 'nothing offers it as a button');
		service.dispose();
	});

	test('a feature that is turned off leaves the column, and the rest keeps its order', () => {
		const without = (...off: string[]) => resolveVoltSlotPlacement(undefined, id => !off.includes(id))['activityBar.top'];
		assert.deepStrictEqual(without('volt.automations'), pages.filter(id => id !== 'volt.automations'));
		assert.deepStrictEqual(without('volt.library'), pages.filter(id => id !== 'volt.library'));
		assert.deepStrictEqual(without('volt.fleet', 'volt.usage'), ['volt.chats', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.extensionsView']);
		// Library's and Usage's neighbour is off: they go last, still after Automations.
		assert.deepStrictEqual(without('volt.extensionsView'), pages.filter(id => id !== 'volt.extensionsView'));
	});

	test('Reset Icon Column puts the column back and leaves the other slots alone', () => {
		const next = resetVoltIconColumn({
			'activityBar.top': ['volt.library', 'volt.fleet', 'acme.button'],
			'activityBar.bottom': [],
			'titlebar.right': ['volt.settings', 'volt.usage', 'acme.chip'],
			hidden: ['volt.inbox', 'volt.newChat'],
		});
		assert.deepStrictEqual(next, { 'titlebar.right': ['acme.chip'], hidden: ['volt.newChat'] });
		const placement = resolveVoltSlotPlacement(undefined, () => true, [], next);
		assert.deepStrictEqual(placement['activityBar.top'], pages);
		assert.deepStrictEqual(placement['activityBar.bottom'], ['volt.settings', 'volt.account']);
		assert.strictEqual(resetVoltIconColumn({ 'activityBar.top': ['volt.library'], hidden: ['volt.inbox'] }), undefined);
		assert.strictEqual(resetVoltIconColumn(undefined), undefined);
	});

	test('volt/vscode puts VS Code\'s activity bar together above Volt\'s pages, Settings at its bottom', () => {
		const vscode = VOLT_BUILTIN_LAYOUTS.find(entry => entry.name === 'vscode')!.value;
		const placement = resolveVoltSlotPlacement(vscode.slots);
		assert.deepStrictEqual(placement['activityBar.top'], ['volt.explorer', 'volt.search', 'volt.sourceControl', 'volt.runAndDebug', 'volt.pullRequests', 'volt.extensions', ...pages]);
		assert.deepStrictEqual(placement['activityBar.bottom'], ['volt.settings', 'volt.account']);
		assert.deepStrictEqual(placement['sidebar.footer'], []);
		assert.deepStrictEqual(unplacedVoltSlotItems(placement), []);
	});

	test('any button can join the activity bar', () => {
		const placement = resolveVoltSlotPlacement({ 'activityBar.top': ['volt.newChat', 'volt.explorer'], 'activityBar.bottom': ['volt.usage'] });
		assert.deepStrictEqual(placement['activityBar.top'], ['volt.newChat', 'volt.explorer', ...pages.filter(id => id !== 'volt.usage')]);
		assert.deepStrictEqual(placement['activityBar.bottom'], ['volt.usage', 'volt.settings', 'volt.account']);
		assert.deepStrictEqual(placement['sidebar.header'], ['volt.filter', 'volt.collapseAll', 'volt.openWorkspace']);
	});

	const pluginItems: IVoltSlotItem[] = [
		{ id: 'acme.chip', label: 'Chip', description: 'A plugin chip', defaultSlot: 'composer.chips', extensionId: 'acme.ext', kind: 'chip' },
		{ id: 'acme.button', label: 'Button', description: 'A plugin button', defaultSlot: 'titlebar.right', extensionId: 'acme.ext' },
	];

	test('plugin items start in the slot their manifest names', () => {
		const placement = resolveVoltSlotPlacement(undefined, () => true, pluginItems);
		assert.deepStrictEqual(placement['composer.chips'], ['acme.chip']);
		assert.deepStrictEqual(placement['titlebar.right'], ['acme.button']);
		assert.deepStrictEqual(placement['activityBar.top'], pages);
	});

	test('the user\'s moves win over the layout\'s', () => {
		const layout = { 'sidebar.header': ['volt.settings'] };
		const user = { 'titlebar.right': ['volt.settings', 'acme.chip'] };
		const placement = resolveVoltSlotPlacement(layout, () => true, pluginItems, user);
		assert.deepStrictEqual(placement['titlebar.right'], ['volt.settings', 'acme.chip', 'acme.button']);
		assert.ok(!placement['sidebar.header'].includes('volt.settings'));
		assert.deepStrictEqual(placement['composer.chips'], []);
	});

	test('moving an item writes the full lists of the slots it left and joined', () => {
		const placement = resolveVoltSlotPlacement(undefined, () => true, pluginItems);
		const next = moveVoltSlotItem(placement, undefined, 'volt.settings', 'titlebar.right', 'acme.button');
		assert.deepStrictEqual(next['titlebar.right'], ['volt.settings', 'acme.button']);
		assert.deepStrictEqual(next['activityBar.bottom'], ['volt.account']);
		const placed = resolveVoltSlotPlacement(undefined, () => true, pluginItems, next);
		assert.deepStrictEqual(placed['titlebar.right'], ['volt.settings', 'acme.button']);
		// Reordering within a slot, and hiding.
		const reordered = moveVoltSlotItem(placed, next, 'acme.button', 'titlebar.right', 'volt.settings');
		assert.deepStrictEqual(reordered['titlebar.right'], ['acme.button', 'volt.settings']);
		const hidden = resolveVoltSlotPlacement(undefined, () => true, pluginItems, moveVoltSlotItem(placed, next, 'acme.chip', 'hidden'));
		assert.deepStrictEqual(hidden.hidden, ['acme.chip']);
		assert.deepStrictEqual(hidden['composer.chips'], []);
	});

	// `before` is read the same way for Volt's own items and extra ones; these stand in for a new built-in page.
	const newPages: IVoltSlotItem[] = [
		{ id: 'test.first', label: 'First', description: 'A new page above another new one', defaultSlot: 'activityBar.top', before: 'test.inbox' },
		{ id: 'test.inbox', label: 'Inbox', description: 'A new page above Chats', defaultSlot: 'activityBar.top', before: 'volt.chats' },
	];

	test('a new user gets an anchored item right before its anchor', () => {
		const placement = resolveVoltSlotPlacement(undefined, () => true, newPages);
		// Fleet shares the anchor and comes first in Volt's order.
		assert.deepStrictEqual(placement['activityBar.top'], ['volt.fleet', 'test.first', 'test.inbox', ...pages.slice(1)]);
	});

	test('in a saved layout an unplaced item joins its anchor, and the stored lists are left alone', () => {
		const user = { 'activityBar.top': ['volt.usage', 'volt.chats', 'volt.fleet'] };
		const placement = resolveVoltSlotPlacement(undefined, () => true, newPages, user);
		assert.deepStrictEqual(placement['activityBar.top'], ['volt.usage', 'test.first', 'test.inbox', 'volt.chats', 'volt.fleet', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.extensionsView']);
		assert.deepStrictEqual(user, { 'activityBar.top': ['volt.usage', 'volt.chats', 'volt.fleet'] });
		// The layout's own place for it wins over the anchor.
		const placed = resolveVoltSlotPlacement({ 'activityBar.top': ['volt.chats', 'test.inbox'] }, () => true, newPages);
		assert.deepStrictEqual(placed['activityBar.top'], ['volt.fleet', 'volt.chats', 'test.first', 'test.inbox', 'volt.pullRequestsPage', 'volt.automations', 'volt.library', 'volt.usage', 'volt.extensionsView']);
	});

	test('without its anchor in the slot, an item goes last as before', () => {
		const inbox = [newPages[1]];
		const rest = pages.filter(id => id !== 'volt.chats');
		const elsewhere: Record<string, string[]>[] = [{ hidden: ['volt.chats'] }, { 'sidebar.header': ['volt.chats'] }];
		for (const slots of elsewhere) {
			assert.deepStrictEqual(resolveVoltSlotPlacement(slots, () => true, inbox)['activityBar.top'], [...rest, 'test.inbox']);
		}
		assert.deepStrictEqual(resolveVoltSlotPlacement(undefined, id => id !== 'volt.chats', inbox)['activityBar.top'], [...rest, 'test.inbox'], 'the anchor is turned off');
	});

	test('an anchored item that is turned off goes nowhere; anchors in a circle still place each item once', () => {
		const off = resolveVoltSlotPlacement(undefined, id => id !== 'test.inbox', newPages);
		assert.deepStrictEqual(off['activityBar.top'], [...pages, 'test.first']);
		const circle: IVoltSlotItem[] = [
			{ id: 'a', label: 'a', description: '', defaultSlot: 'titlebar.left', before: 'b' },
			{ id: 'b', label: 'b', description: '', defaultSlot: 'titlebar.left', before: 'a' },
			{ id: 'c', label: 'c', description: '', defaultSlot: 'titlebar.left', before: 'c' },
		];
		assert.deepStrictEqual([...resolveVoltSlotPlacement(undefined, () => true, circle)['titlebar.left']].sort(), ['a', 'b', 'c']);
	});

	test('the slot service adds plugin items and the user\'s moves to the layout\'s slots', () => {
		const service = new VoltSlotService();
		let changes = 0;
		const listener = service.onDidChange(() => changes++);
		service.setPluginItems(pluginItems);
		assert.deepStrictEqual(service.placement['composer.chips'], ['acme.chip']);
		service.setUserSlots({ 'chat.dock': ['acme.chip'] });
		assert.deepStrictEqual(service.placement['chat.dock'], ['acme.chip']);
		// A plugin can't take a built-in item's id.
		service.setPluginItems([...pluginItems, { id: 'volt.settings', label: 'Fake', description: 'x', defaultSlot: 'titlebar.left' }]);
		assert.deepStrictEqual(service.placement['titlebar.left'], []);
		assert.ok(changes >= 2);
		listener.dispose();
		service.dispose();
	});

	test('a child layout replaces a parent\'s list for the slots it names', () => {
		const files: Record<string, IVoltLayout> = {
			'ext/a': { slots: { 'sidebar.header': ['volt.newChat'], hidden: ['volt.usage'] } },
			'home/b': { extends: 'ext/a', slots: { 'sidebar.header': ['volt.settings'] } },
		};
		assert.deepStrictEqual(resolveVoltCustomize('home/b', id => files[id]).value?.slots, { 'sidebar.header': ['volt.settings'], hidden: ['volt.usage'] });
	});
});

suite('Volt customize: devtools context', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a dragged part round-trips and bad data is ignored', () => {
		const drag = { label: 'Message box', value: '<volt_part id="composer">x</volt_part>' };
		assert.deepStrictEqual(decodeVoltContextDrag(encodeVoltContextDrag(drag)), drag);
		assert.strictEqual(decodeVoltContextDrag('not json'), undefined);
		assert.strictEqual(decodeVoltContextDrag(JSON.stringify({ label: 1 })), undefined);
		assert.strictEqual(decodeVoltContextDrag(undefined), undefined);
	});

	test('a chip\'s block gives back the part it came from', () => {
		const composer = allVoltCustomizeParts().find(part => part.id === 'composer')!;
		assert.strictEqual(voltPartIdFromContext(voltPartContext(composer, () => undefined)), 'composer');
		assert.strictEqual(voltPartIdFromContext('<volt_part id="volt.settings" label="Settings">'), 'volt.settings');
		assert.strictEqual(voltPartIdFromContext('```browser_element\n{}\n```'), undefined);
		assert.strictEqual(voltPartIdFromContext(undefined), undefined);
	});

	test('a part\'s context names its element, current values, colors and slot items', () => {
		const composer = allVoltCustomizeParts().find(part => part.id === 'composer')!;
		const text = voltPartContext(composer, setting => setting === 'volt.look.composer.radius' ? 12 : undefined);
		assert.ok(text.startsWith('<volt_part id="composer" label="Message box">'));
		assert.ok(text.includes('`.volt-agent-input-box`'));
		assert.ok(text.includes('composer.radius = 12 (default 20'));
		assert.ok(text.includes('--volt-look-composer-radius'));
		const header = allVoltCustomizeParts().find(part => part.id === 'sidebar.header')!;
		assert.ok(voltPartContext(header, () => undefined, ['volt.settings']).includes('volt.settings (Settings)'));
	});

	test('every part names known tokens and a selector', () => {
		for (const part of allVoltCustomizeParts()) {
			assert.ok(part.selector, part.id);
			for (const id of part.tokens ?? []) {
				assert.ok(voltLookTargetSetting(id), `${part.id}: ${id}`);
			}
		}
	});
});

suite('Volt customize: docs and drafts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('AGENTS.md names every token, the paths and the escape hatch', () => {
		const text = voltCustomizeAgentsMd({ home: '/Users/me/.volt/customize', settings: '/Users/me/settings.json', keybindings: '/Users/me/keybindings.json' });
		for (const entry of VOLT_LOOK_TOKENS) {
			assert.ok(text.includes(`\`${entry.id}\``), entry.id);
			assert.ok(text.includes(voltLookCssVariable(entry.id)), entry.id);
		}
		assert.ok(text.includes('/Users/me/settings.json'));
		assert.ok(text.includes('Reset Customizations'));
		assert.ok(text.includes(VOLT_LOOKS_EXTENSION_POINT) && text.includes(VOLT_LAYOUTS_EXTENSION_POINT));
	});

	test('a draft is an extension that starts from the layout and look in use', () => {
		const files = voltPlaygroundDraft('Blue Sidebar', 'volt/review', 'volt/soft');
		const manifest = JSON.parse(files['package.json']);
		assert.strictEqual(manifest.name, 'blue-sidebar');
		assert.strictEqual(manifest.publisher, 'local');
		assert.deepStrictEqual(manifest.contributes[VOLT_LOOKS_EXTENSION_POINT], [{ id: 'blue-sidebar', label: 'Blue Sidebar', path: './look.json' }]);
		assert.deepStrictEqual(manifest[VOLT_PLAYGROUND_MARKER], { baseLayout: 'volt/review', baseLook: 'volt/soft' });
		assert.strictEqual(JSON.parse(files['layout.json']).extends, 'volt/review');
		assert.strictEqual(JSON.parse(files['look.json']).extends, 'volt/soft');
		assert.deepStrictEqual(validateVoltLook(JSON.parse(files['look.json']), scopeOf).errors, []);
		assert.deepStrictEqual(validateVoltLayout(JSON.parse(files['layout.json']), scopeOf).errors, []);
		assert.strictEqual(files['CLAUDE.md'], '@AGENTS.md\n');
	});
});
