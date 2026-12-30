/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { check, DESKTOP_ENTRY, registrations, report, sideEffectImports, WEB_ENTRY } from './webParity.mjs';

test('registrations: services, contributions and hooks, not registry members or declarations', () => {
	const found = registrations(`
		// registerSingleton(ICommented, X);
		registerSingleton(IVoltCanvasService, VoltCanvasService, InstantiationType.Delayed);
		registerMainProcessRemoteService(
			IVoltGitService, 'voltGit');
		registerServerService<IVoltUsageService>(IVoltUsageService, CHANNEL);
		registerDesktopOnly(IVoltAwakeService, localize('volt.web.awake', "Lid-Closed Mode"));
		registerWorkbenchContribution2(AgentMotionContribution.ID, AgentMotionContribution, WorkbenchPhase.Eventually);
		registerMachineCapacity(async accessor => undefined);
		registerAction2(class extends Action2 { });
		CommandsRegistry.registerCommand('x', () => undefined);
		this.hostTools.registerToolProvider(provider);
		function registerDesktopOnly<T>(id: ServiceIdentifier<T>, what: string): void { }
	`);
	assert.deepEqual([...found.keys].sort(), ['contribution:AgentMotionContribution', 'hook:registerMachineCapacity', 'service:IVoltAwakeService', 'service:IVoltCanvasService', 'service:IVoltGitService', 'service:IVoltUsageService']);
	assert.deepEqual([...found.desktopOnly], [['IVoltAwakeService', 'Lid-Closed Mode']]);
	assert.equal(found.actions, 1);
});

test('side-effect imports only, outside comments', () => {
	assert.deepEqual(sideEffectImports(`import './a.js';\n// import './b.js';\nimport { x } from './c.js';\n/* import './d.js'; */\n\timport '../e.contribution.js';`), ['./a.js', '../e.contribution.js']);
});

function repo(t, files) {
	const root = mkdtempSync(path.join(os.tmpdir(), 'volt-web-parity-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const [file, source] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		writeFileSync(path.join(root, file), source);
	}
	return root;
}

const W = 'src/vs/workbench';
const FILES = {
	[DESKTOP_ENTRY]: `import './contrib/upstream/thing.js';\nimport './contrib/voltAgent/browser/shared.contribution.js';\nimport './contrib/voltAgent/electron-browser/git.contribution.js';\nimport './contrib/voltAgent/electron-browser/awake.contribution.js';\nimport './contrib/voltAgent/electron-browser/chrome.contribution.js';\nimport './contrib/voltAgent/electron-browser/stats.contribution.js';`,
	[WEB_ENTRY]: `import './contrib/voltAgent/browser/web/voltWorkbenchWeb.contribution.js';`,
	[`${W}/contrib/voltAgent/browser/web/voltWorkbenchWeb.contribution.ts`]: `import '../shared.contribution.js';\nregisterServerService(IVoltGitService, 'voltGit');\nregisterDesktopOnly(IVoltAwakeService, localize('a', "Lid-Closed Mode"));`,
	[`${W}/contrib/voltAgent/browser/shared.contribution.ts`]: `registerSingleton(IShared, Shared);`,
	[`${W}/contrib/voltAgent/electron-browser/git.contribution.ts`]: `registerMainProcessRemoteService(IVoltGitService, 'voltGit');`,
	[`${W}/contrib/voltAgent/electron-browser/awake.contribution.ts`]: `import './nested.js';\nregisterMainProcessRemoteService(IVoltAwakeService, 'voltAwake');\nregisterWorkbenchContribution2(AwakeContribution.ID, AwakeContribution, 1);`,
	[`${W}/contrib/voltAgent/electron-browser/nested.ts`]: `registerWorkbenchContribution2(NestedContribution.ID, NestedContribution, 1);`,
	[`${W}/contrib/voltAgent/electron-browser/chrome.contribution.ts`]: `registerWorkbenchContribution2(ChromeContribution.ID, ChromeContribution, 1);`,
	[`${W}/contrib/voltAgent/electron-browser/stats.contribution.ts`]: `registerSystemStatsReader(() => undefined);`,
};

test('each desktop Volt module is shared, answered, desktop-only with a reason, or a gap', t => {
	const root = repo(t, FILES);
	const result = check({ root, allow: { 'contrib/voltAgent/electron-browser/chrome.contribution.ts': { '*': { desktopOnly: 'No native window in a tab.' } } } });
	assert.deepEqual(result.modules.map(module => [module.module.split('/').pop(), module.status]), [
		['shared.contribution.ts', 'shared'],
		['git.contribution.ts', 'web'],
		['awake.contribution.ts', 'desktop-only'],
		['chrome.contribution.ts', 'desktop-only'],
		['stats.contribution.ts', 'gap'],
		// Found through awake.contribution.ts's own import.
		['nested.ts', 'gap'],
	]);
	// The contribution beside a service the web marks desktop-only goes with it.
	assert.deepEqual(result.modules[2].items.map(item => [item.key, item.status]), [['contribution:AwakeContribution', 'desktop-only'], ['service:IVoltAwakeService', 'desktop-only']]);
	assert.deepEqual(result.gaps.flatMap(module => module.items.map(item => item.key)), ['hook:registerSystemStatsReader', 'contribution:NestedContribution']);
	assert.match(report(result), /FAIL: 2 gaps in 2 modules/);
});

test('a counterpart named in the allow-list must be in the web modules; unused and empty entries fail', t => {
	const root = repo(t, { ...FILES, [`${W}/contrib/voltAgent/browser/web/voltWorkbenchWeb.contribution.ts`]: `${FILES[`${W}/contrib/voltAgent/browser/web/voltWorkbenchWeb.contribution.ts`]}\nregisterSystemStatsReader(() => fromServer());\nregisterWorkbenchContribution2(WebNested.ID, WebNested, 1);` });
	const allow = {
		'contrib/voltAgent/electron-browser/chrome.contribution.ts': { '*': { desktopOnly: 'No native window in a tab.' } },
		'contrib/voltAgent/electron-browser/nested.ts': { 'contribution:NestedContribution': { web: 'WebNested.ID', why: 'the web reads it from the server' } },
	};
	const ok = check({ root, allow });
	assert.deepEqual([ok.gaps, ok.stale, ok.empty], [[], [], []]);
	assert.match(report(ok), /OK: everything the desktop registers has an answer on the web\./);

	const wrong = check({ root, allow: { ...allow, 'contrib/voltAgent/electron-browser/nested.ts': { 'contribution:NestedContribution': { web: 'NotThere' } } } });
	assert.equal(wrong.gaps.length, 1);
	const stale = check({ root, allow: { ...allow, 'contrib/voltAgent/electron-browser/gone.ts': { '*': { desktopOnly: 'x' } } } });
	assert.deepEqual(stale.stale, ['contrib/voltAgent/electron-browser/gone.ts *']);
	const empty = check({ root, allow: { ...allow, 'contrib/voltAgent/electron-browser/chrome.contribution.ts': { '*': { desktopOnly: ' ' } } } });
	assert.deepEqual(empty.empty, ['contrib/voltAgent/electron-browser/chrome.contribution.ts *']);
});
