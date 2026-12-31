/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { withNodeRuntimeEnv } from '../../../../base/node/voltBunRuntime.js';
import { bunAgentServerProgram, wantsBunAgentServer } from '../../node/agentServerLauncher.js';

suite('Volt agent server: the Bun AOT build', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a packaged build runs the Bun executable when it ships one', () => {
		assert.strictEqual(wantsBunAgentServer(true, {}), true);
		assert.strictEqual(wantsBunAgentServer(false, {}), false, 'no executable, the Node server');
	});

	test('a build from sources runs it only when asked, since its server reloads from out/', () => {
		assert.strictEqual(wantsBunAgentServer(true, { VSCODE_DEV: '1' }), false);
		assert.strictEqual(wantsBunAgentServer(true, { VSCODE_DEV: '1', VOLT_AGENT_SERVER_RUNTIME: 'bun' }), true);
		assert.strictEqual(wantsBunAgentServer(false, { VOLT_AGENT_SERVER_RUNTIME: 'bun' }), false, 'asked, but not built');
		assert.strictEqual(wantsBunAgentServer(true, { VOLT_AGENT_SERVER_RUNTIME: 'node' }), false, 'node wins');
	});

	test('its command line carries no Node flags', () => {
		assert.deepStrictEqual(bunAgentServerProgram('/app/out/volt-agent-server', '/data', false), ['/app/out/volt-agent-server', '--user-data-dir', '/data']);
		assert.deepStrictEqual(bunAgentServerProgram('/x', '/data', true).slice(-2), ['--host', '0.0.0.0']);
	});

	test('a fork keeps its environment under Node (Electron adds ELECTRON_RUN_AS_NODE itself)', () => {
		const env = { A: '1' };
		assert.strictEqual(withNodeRuntimeEnv(env), env);
	});
});
