/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IShellLaunchConfig } from '../../../../../platform/terminal/common/terminal.js';
import { ITerminalInstance } from '../../../terminal/browser/terminal.js';
import { persistsAgentTerminal, serializeAgentTerminal } from '../../browser/terminals/agentTerminalsEditor.js';

suite('Agent Terminals tab: what a restart keeps', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function terminal(props: Partial<ITerminalInstance> & { shellLaunchConfig?: IShellLaunchConfig }): ITerminalInstance {
		return { isDisposed: false, shouldPersist: false, title: 'zsh', processId: undefined, shellLaunchConfig: {}, ...props } as unknown as ITerminalInstance;
	}

	test('saves the folder the shell is in, so a shell that cannot reattach starts there', () => {
		const saved = serializeAgentTerminal(terminal({ persistentProcessId: 4, shouldPersist: true, processId: 900, cwd: '/repo/src/deep', initialCwd: '/repo' }));
		assert.strictEqual(saved.id, 4);
		assert.strictEqual(saved.cwd, '/repo/src/deep');
	});

	test('a restored terminal that has not reported a folder yet keeps the one it was restored with', () => {
		const restoring = terminal({ shellLaunchConfig: { attachPersistentProcess: { id: 2, cwd: '/repo/src' } as IShellLaunchConfig['attachPersistentProcess'], cwd: '/repo/src' } });
		assert.strictEqual(persistsAgentTerminal(restoring), true, 'still starting: dropping it would save the tab as empty');
		const saved = serializeAgentTerminal(restoring);
		assert.strictEqual(saved.id, 2);
		assert.strictEqual(saved.cwd, '/repo/src');
	});

	test('a fresh shell that replaced a lost one is kept with its folder', () => {
		const fresh = terminal({ shellLaunchConfig: { cwd: '/repo/src' } });
		assert.strictEqual(persistsAgentTerminal(fresh), true);
		assert.deepStrictEqual({ id: serializeAgentTerminal(fresh).id, cwd: serializeAgentTerminal(fresh).cwd }, { id: -1, cwd: '/repo/src' });
	});

	test('ended, transient and running-but-unpersisted terminals are not kept', () => {
		assert.strictEqual(persistsAgentTerminal(terminal({ isDisposed: true, persistentProcessId: 1, shouldPersist: true })), false);
		assert.strictEqual(persistsAgentTerminal(terminal({ shellLaunchConfig: { isTransient: true } })), false);
		assert.strictEqual(persistsAgentTerminal(terminal({ persistentProcessId: 3, shouldPersist: false })), false);
	});
});
