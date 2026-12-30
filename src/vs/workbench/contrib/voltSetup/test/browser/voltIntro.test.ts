/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltImportedEditor } from '../../../../../platform/voltEditorImport/common/voltEditorImport.js';
import { IAgentSetupState } from '../../browser/agentSetupService.js';
import { countAgents, INTRO_REEL, INTRO_STEPS, recentFolders } from '../../browser/voltIntro.js';

function agent(id: string, installed: boolean, signIn: IAgentSetupState['signIn']['kind']): IAgentSetupState {
	return { id, label: id, earlyAccess: false, installed, signIn: { kind: signIn }, info: undefined };
}

suite('Volt intro', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('seven steps, the welcome first and the end last', () => {
		assert.deepStrictEqual(INTRO_STEPS, ['welcome', 'agents', 'projects', 'parallel', 'phone', 'pair', 'done']);
	});

	test('the welcome reel shows each Volt screen once', () => {
		const screens = INTRO_REEL.map(frame => frame.screen);
		assert.ok(screens.length >= 8);
		assert.strictEqual(new Set(screens).size, screens.length);
	});

	test('agents: ready includes installed ones Volt cannot ask, sign-in only those that say signed out', () => {
		assert.deepStrictEqual(countAgents([
			agent('codex', true, 'signedIn'),
			agent('grok', true, 'unknown'),
			agent('antigravity', true, 'signedOut'),
			agent('kimi', false, 'unknown'),
			'checking',
		]), { ready: 2, signIn: 1, missing: 1, checking: 1 });
		assert.deepStrictEqual(countAgents([]), { ready: 0, signIn: 0, missing: 0, checking: 0 });
	});

	test('recent folders: each path once, the first editor wins, gone folders left out, order kept', () => {
		const editors: IVoltImportedEditor[] = [
			{
				id: 'vscode', label: 'VS Code', folders: [
					{ path: '/w/shop', name: 'shop', exists: true, gitRepo: true },
					{ path: '/w/old', name: 'old', exists: false, gitRepo: false },
					{ path: '/w/api', name: 'api', exists: true, gitRepo: true },
				],
			},
			{
				id: 'cursor', label: 'Cursor', folders: [
					{ path: '/w/api', name: 'api', exists: true, gitRepo: false },
					{ path: '/w/site', name: 'site', exists: true, gitRepo: false },
				],
			},
		];
		const folders = recentFolders(editors);
		assert.deepStrictEqual(folders.map(folder => folder.path), ['/w/shop', '/w/api', '/w/site']);
		assert.strictEqual(folders[1].gitRepo, true);
		assert.deepStrictEqual(recentFolders([]), []);
	});
});
