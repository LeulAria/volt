/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildLandingProjectList, cloudMachineOfRunner, cloudRunnerLabel, isEndedCloudRunner, landingWorkspaceName } from '../../browser/home/agentLandingModel.js';

suite('Agent landing chrome', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('prefers the folder name for a single-folder workspace', () => {
		assert.strictEqual(landingWorkspaceName({ folderName: 'volt', workspaceLabel: 'volt (Workspace)' }), 'volt');
		assert.strictEqual(landingWorkspaceName({ workspaceLabel: 'volt' }), 'volt');
		assert.strictEqual(landingWorkspaceName({}), '');
	});

	test('prefers the workspace label for multi-root workspaces', () => {
		assert.strictEqual(landingWorkspaceName({
			folderName: 'apps',
			workspaceLabel: 'volt',
			multiRoot: true,
		}), 'volt');
		assert.strictEqual(landingWorkspaceName({
			folderName: 'apps',
			multiRoot: true,
		}), 'apps');
	});

	test('puts the current project first and drops duplicate recents', () => {
		const current = { uri: URI.file('/tmp/volt'), name: 'volt', current: true, workspace: false };
		const other = { uri: URI.file('/tmp/app'), name: 'app', current: false, workspace: false };
		const dup = { uri: URI.file('/tmp/volt'), name: 'volt-dup', current: false, workspace: false };
		assert.deepStrictEqual(
			buildLandingProjectList(current, [dup, other]).map(project => project.name),
			['volt', 'app'],
		);
		assert.deepStrictEqual(
			buildLandingProjectList(undefined, [other]).map(project => project.name),
			['app'],
		);
	});

	test('labels a cloud machine\'s runner as AWS and its size', () => {
		const machines = [
			{ id: 'w9924d2', state: 'running', instanceType: 't4g.medium', tailnetHost: 'volt-w9924d2' },
			{ id: 'w1111aa', state: 'running' },
		];
		assert.strictEqual(cloudMachineOfRunner('volt-w9924d2', machines)?.id, 'w9924d2');
		assert.strictEqual(cloudMachineOfRunner('volt-w1111aa', machines)?.id, 'w1111aa');
		assert.strictEqual(cloudRunnerLabel('volt-w9924d2', machines), 'AWS · t4g.medium');
		assert.strictEqual(cloudRunnerLabel('volt-w1111aa', machines), 'AWS · volt-w1111aa');
		assert.strictEqual(cloudRunnerLabel('volt-wabc123', []), 'AWS · volt-wabc123');
		assert.strictEqual(cloudRunnerLabel('studio-mac', machines), undefined);
	});

	test('hides the offline runner of a machine that ended, and only that', () => {
		const machines = [
			{ id: 'w9b14fa', state: 'terminated', tailnetHost: 'volt-w9b14fa' },
			{ id: 'w9924d2', state: 'running', tailnetHost: 'volt-w9924d2' },
			{ id: 'w7777ff', state: 'failed' },
		];
		assert.strictEqual(isEndedCloudRunner({ name: 'volt-w9b14fa', online: false }, machines), true);
		assert.strictEqual(isEndedCloudRunner({ name: 'volt-w7777ff', online: false }, machines), true);
		// No record anymore: the name alone says it was a cloud machine's.
		assert.strictEqual(isEndedCloudRunner({ name: 'volt-w000000', online: false }, machines), true);
		// A live machine's runner between heartbeats, an online one, another computer's.
		assert.strictEqual(isEndedCloudRunner({ name: 'volt-w9924d2', online: false }, machines), false);
		assert.strictEqual(isEndedCloudRunner({ name: 'volt-w9b14fa', online: true }, machines), false);
		assert.strictEqual(isEndedCloudRunner({ name: 'studio-mac', online: false }, machines), false);
	});
});
