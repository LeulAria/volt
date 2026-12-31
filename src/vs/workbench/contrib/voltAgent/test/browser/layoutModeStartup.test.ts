/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { stampLayoutModeChrome } from '../../../../browser/parts/titlebar/agentLayoutChrome.js';
import { AGENT_LEFT_SIDEBAR_HIDDEN_KEY, agentNeedsSidebarDrawer, agentSavedSidebarWidth, agentStartupSidebarWidth, agentWindowKeepsOwnSidebarChoice, clearWindowSidebarHidden, markNewEmptyWindowSidebarHidden, readAgentLeftSidebarHidden, readStoredLayoutModeValue, writeAgentLeftSidebarHidden } from '../../../../browser/parts/titlebar/layoutModeStartup.js';
import { StorageScope } from '../../../../../platform/storage/common/storage.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { isAgentPartsSplash } from '../../../../../platform/theme/common/themeService.js';

suite('Layout mode startup', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('stored mode wins over sidebar side', () => {
		assert.strictEqual(readStoredLayoutModeValue('agent', false), 'agent');
		assert.strictEqual(readStoredLayoutModeValue('ide', true), 'ide');
	});

	test('falls back to sidebar side when nothing is stored', () => {
		assert.strictEqual(readStoredLayoutModeValue('', true), 'agent');
		assert.strictEqual(readStoredLayoutModeValue('', false), 'ide');
	});

	test('keeps a saved agent list width and clamps it to the window', () => {
		assert.strictEqual(agentStartupSidebarWidth(360, false, { min: 180, max: 420, fallback: 290 }), 360);
		assert.strictEqual(agentStartupSidebarWidth(800, false, { min: 180, max: 420, fallback: 290 }), 420);
		assert.strictEqual(agentStartupSidebarWidth(40, false, { min: 180, max: 420, fallback: 290 }), 290);
	});

	test('uses zero width when the agent list is hidden', () => {
		assert.strictEqual(agentStartupSidebarWidth(360, true, { min: 180, max: 420, fallback: 290 }), 0);
	});

	test('a phone-sized window keeps the column width saved for a wider one', () => {
		const limits = { min: 150, fallback: 348 };
		// A 353px window shows at most 150px of list, and the 348px column stays the saved width.
		assert.strictEqual(agentStartupSidebarWidth(348, false, { min: 150, max: 150, fallback: 230 }), 150);
		assert.strictEqual(agentSavedSidebarWidth(348, limits), 348);
		assert.strictEqual(agentSavedSidebarWidth(520, limits), 520);
		// A width below the list's minimum was never a column the user chose: the default instead.
		assert.strictEqual(agentSavedSidebarWidth(135, limits), 348);
		assert.strictEqual(agentSavedSidebarWidth(0, limits), 348);
	});

	test('the browser window follows the profile, not a New Window\'s closed list', () => {
		assert.strictEqual(agentWindowKeepsOwnSidebarChoice(false, false), true);
		assert.strictEqual(agentWindowKeepsOwnSidebarChoice(true, true), true);
		assert.strictEqual(agentWindowKeepsOwnSidebarChoice(true, false), false);

		const storage = new TestStorageService();
		try {
			// What an earlier build saved for the browser's window: closed, as for a New Window.
			markNewEmptyWindowSidebarHidden(storage);
			assert.strictEqual(readAgentLeftSidebarHidden(storage), true);
			clearWindowSidebarHidden(storage);
			assert.strictEqual(readAgentLeftSidebarHidden(storage), false);
			assert.strictEqual(storage.get(AGENT_LEFT_SIDEBAR_HIDDEN_KEY, StorageScope.WORKSPACE), undefined);

			// The list the user closed is the profile's choice, and stays closed.
			writeAgentLeftSidebarHidden(storage, true);
			clearWindowSidebarHidden(storage);
			assert.strictEqual(readAgentLeftSidebarHidden(storage), true);
		} finally {
			storage.dispose();
		}
	});

	test('the list is a drawer only when the chat (and the tools) would not fit beside it', () => {
		// Chat alone needs 480 beside the 290 list.
		assert.strictEqual(agentNeedsSidebarDrawer(1000, 290, false), false);
		assert.strictEqual(agentNeedsSidebarDrawer(770, 290, false), false);
		assert.strictEqual(agentNeedsSidebarDrawer(769, 290, false), true);
		// With the tools open, chat and tools need 600 beside it.
		assert.strictEqual(agentNeedsSidebarDrawer(1000, 290, true), false);
		assert.strictEqual(agentNeedsSidebarDrawer(890, 290, true), false);
		assert.strictEqual(agentNeedsSidebarDrawer(889, 290, true), true);
		// The files sidebar beside the tabs adds its own width: a 1200px window still keeps the list.
		assert.strictEqual(agentNeedsSidebarDrawer(1200, 260, true, 300), false);
		assert.strictEqual(agentNeedsSidebarDrawer(1159, 260, true, 300), true);
		// A window with no size yet never counts as narrow.
		assert.strictEqual(agentNeedsSidebarDrawer(0, 290, true), false);
	});

	test('stamps agent chrome before the first paint', () => {
		const root = document.createElement('div');

		stampLayoutModeChrome(root, true, 290, 35);

		assert.strictEqual(root.dataset.voltLayoutMode, 'agent');
		assert.strictEqual(root.classList.contains('volt-layout-agent'), true);
		assert.strictEqual(root.classList.contains('volt-agent-left-collapsed'), false);
		assert.strictEqual(root.classList.contains('volt-primary-sidebar-toggle-in-titlebar'), false);
		assert.strictEqual(root.style.getPropertyValue('--volt-agent-sidebar-width'), '290px');
		assert.strictEqual(root.style.getPropertyValue('--volt-agent-titlebar-height'), '35px');

		stampLayoutModeChrome(root, true, 0, 35);

		assert.strictEqual(root.classList.contains('volt-agent-left-collapsed'), true);
		assert.strictEqual(root.classList.contains('volt-primary-sidebar-toggle-in-titlebar'), true);
		assert.strictEqual(root.style.getPropertyValue('--volt-agent-sidebar-width'), '0px');
	});

	test('keeps a saved agent splash from being treated as an IDE sidebar', () => {
		const layoutInfo = {
			sideBarSide: 'right',
			editorPartMinWidth: 220,
			titleBarHeight: 35,
			activityBarWidth: 0,
			sideBarWidth: 0,
			auxiliaryBarWidth: 290,
			statusBarHeight: 0,
			windowBorder: false,
			windowBorderRadius: undefined,
			modernUI: false,
			modernUICompact: false,
			partBounds: undefined,
		};

		assert.strictEqual(isAgentPartsSplash(layoutInfo), true);
		assert.strictEqual(isAgentPartsSplash({ ...layoutInfo, agentLayout: true, sideBarWidth: 334 }), true);
		assert.strictEqual(isAgentPartsSplash({ ...layoutInfo, agentLayout: false }), false);
		assert.strictEqual(isAgentPartsSplash({ ...layoutInfo, sideBarSide: 'left' }), false);
	});

	test('stamps ide chrome without agent offsets', () => {
		const root = document.createElement('div');
		stampLayoutModeChrome(root, true, 290, 35);

		stampLayoutModeChrome(root, false, 0);

		assert.strictEqual(root.dataset.voltLayoutMode, 'ide');
		assert.strictEqual(root.classList.contains('volt-layout-agent'), false);
		assert.strictEqual(root.style.getPropertyValue('--volt-agent-sidebar-width'), '');
		assert.strictEqual(root.style.getPropertyValue('--volt-agent-titlebar-height'), '');
	});
});
