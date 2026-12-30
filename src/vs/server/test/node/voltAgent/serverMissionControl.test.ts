/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync, promises as fs } from 'fs';
import { tmpdir } from 'os';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AgentServerMethod, AgentServerRole, IAgentServerCallContext } from '../../../../platform/voltAgentServer/common/protocolServer.js';
import { IAgentHistoryService } from '../../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { MISSION_CONTROL_ROLE, sessionRole } from '../../../../workbench/services/voltRuntime/common/orchestration/missionControl.js';
import { ServerMissionControl } from '../../../node/voltAgent/serverMissionControl.js';

suite('Agent server Mission Control', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(dir: string) {
		const methods = new Map<string, AgentServerMethod>();
		const bound: [string, string][] = [];
		const titles: (string | undefined)[] = [];
		const history = {
			whenReady: Promise.resolve(),
			get: () => titles.length ? { title: titles[0] } : undefined,
			open: () => ({ setMeta: (meta: { title?: string }) => titles.push(meta.title) }),
		} as unknown as IAgentHistoryService;
		const control = store.add(new ServerMissionControl({
			registerMethods: (namespace, added) => {
				Object.entries(added).forEach(([name, method]) => methods.set(`${namespace}.${name}`, method));
				return Disposable.None;
			},
		}, { dir, bindScratch: (id, folder) => bound.push([id, folder]) }, history));
		const call = async (role: AgentServerRole) => methods.get('missionControl.session')!({ client: { role } } as IAgentServerCallContext);
		return { control, bound, titles, call };
	}

	test('one chat, in its own folder and no project, with the same id after a restart', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'volt-mission-control-'));
		try {
			const first = create(dir);
			const id = await first.call('owner');
			assert.strictEqual(await first.call('owner'), id);
			assert.deepStrictEqual(first.bound, [[id, join(dir, 'mission-control')]]);
			assert.ok(existsSync(join(dir, 'mission-control')));
			assert.strictEqual(first.titles.length, 1);
			assert.strictEqual(sessionRole(String(id)), MISSION_CONTROL_ROLE);
			first.control.dispose();
			assert.strictEqual(sessionRole(String(id)), undefined);

			const second = create(dir);
			// The role stands before anything asks for the chat: a queued turn may run first.
			assert.strictEqual(sessionRole(String(id)), MISSION_CONTROL_ROLE);
			assert.strictEqual(await second.call('owner'), id);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	test('a paired device opens the same chat', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'volt-mission-control-'));
		try {
			const { call, bound } = create(dir);
			assert.strictEqual(await call('device'), await call('owner'));
			assert.strictEqual(bound.length, 1);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
