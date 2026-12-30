/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AgentServerMethod, AgentServerRole, IAgentServerCallContext } from '../../../../platform/voltAgentServer/common/protocolServer.js';
import { toWire } from '../../../../platform/voltAgentServer/common/wire.js';
import { IVoltProjectSpace, IVoltProjectSpacePatch } from '../../../../workbench/services/voltRuntime/common/projectSpaces.js';
import { registerProjectSpaces } from '../../../node/voltAgent/serverProjectSpaces.js';

suite('Agent server project spaces', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('only the owner changes what a project\'s chats may read', async () => {
		const updates: [string, IVoltProjectSpacePatch][] = [];
		const methods = new Map<string, AgentServerMethod>();
		let published = 0;
		store.add(registerProjectSpaces({
			registerMethods: (namespace, added) => {
				Object.entries(added).forEach(([name, method]) => methods.set(`${namespace}.${name}`, method));
				return Disposable.None;
			},
		}, {
			update: async (id, patch) => {
				updates.push([id, patch]);
				return { id } as IVoltProjectSpace;
			},
		}, () => published++));
		assert.deepStrictEqual([...methods.keys()], ['projectSpaces.update']);
		const call = async (role: AgentServerRole) => methods.get('projectSpaces.update')!({ client: { role } } as IAgentServerCallContext, 'space-a', toWire({ assets: [URI.file('/x/brand.pdf')] }));
		await assert.rejects(call('device'), (err: Error & { code?: string }) => err.code === 'Forbidden');
		assert.deepStrictEqual([updates.length, published], [0, 0]);
		await call('owner');
		assert.deepStrictEqual([updates.length, published, updates[0][0], URI.isUri(updates[0][1].assets?.[0])], [1, 1, 'space-a', true]);
	});
});
