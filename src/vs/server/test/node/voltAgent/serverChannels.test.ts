/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { AgentServerMethod, AgentServerProtocol, IAgentServerCallContext } from '../../../../platform/voltAgentServer/common/protocolServer.js';
import { IVoltChannelCatalogEntry, IVoltChannelsState } from '../../../../platform/voltChannels/common/voltChannelsService.js';
import { IAccessRequest } from '../../../../workbench/services/voltRuntime/common/access/accessTypes.js';
import { IAgentHistoryService } from '../../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../workbench/services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../workbench/services/voltRuntime/common/runtime.js';
import { IVoltProjectRecord, IVoltSessionContextService } from '../../../../workbench/services/voltRuntime/common/sessionContext.js';
import { isReversibleRequest, projectHandle, resolveProjectHandle, ServerChannels } from '../../../node/voltAgent/serverChannels.js';

suite('Volt agent server: chat apps', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const owner = { client: { role: 'owner' } } as IAgentServerCallContext;
	const device = { client: { role: 'device' } } as IAgentServerCallContext;

	test('only Volt on this computer sets them up, and nothing connects by itself', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'volt-server-channels-'));
		const methods = new Map<string, AgentServerMethod>();
		const protocol = {
			registerMethods: (service: string, table: Record<string, AgentServerMethod>) => {
				Object.entries(table).forEach(([name, method]) => methods.set(`${service}.${name}`, method));
				return toDisposable(() => methods.clear());
			},
			publish: () => 0,
		} as unknown as AgentServerProtocol;
		const quiet = { onDidChange: Event.None, onDidChangeQuestions: Event.None, onDidChangeAccess: Event.None, projects: [] };
		const channels = disposables.add(new ServerChannels(protocol, { dir, environmentId: 'env', whenReady: Promise.resolve() },
			quiet as unknown as IAgentHistoryService, quiet as unknown as IAgentOrchestratorService, quiet as unknown as IAgentRuntimeService, quiet as unknown as IVoltSessionContextService,
			{} as ConstructorParameters<typeof ServerChannels>[6], {} as IConfigurationService, {} as IStorageService, {} as IProductService, { get: async () => undefined } as unknown as ISecretStorageService, new NullLogService()));
		const call = async (ctx: IAgentServerCallContext, method: string, ...params: unknown[]) => methods.get(`channels.${method}`)!(ctx, ...params);

		for (const method of methods.keys()) {
			await assert.rejects(call(device, method.split('.')[1], 'telegram', '1', 'owner'), /Only Volt on this computer/);
		}
		assert.deepStrictEqual((await call(owner, 'catalog') as IVoltChannelCatalogEntry[]).map(item => [item.kind, item.stage]), [['telegram', 'beta'], ['slack', 'beta']]);
		assert.deepStrictEqual(await call(owner, 'getState') as IVoltChannelsState, { available: true, connections: [], people: [] });
		await assert.rejects(call(owner, 'connect', 'telegram', {}), /needs a value/);
		await assert.rejects(call(owner, 'approve', 'telegram', '1', 'admin'), /owner or member/);
		assert.strictEqual(channels.active, false);
		await channels.flush();
		assert.deepStrictEqual(await fs.readdir(dir), []);
		await fs.rm(dir, { recursive: true, force: true });
	});

	test('handles name one project or none', () => {
		const project = (id: string, displayName: string) => ({ id, displayName, root: `/${id}`, authority: '' }) as unknown as IVoltProjectRecord;
		const projects = [project('a', 'My Shop'), project('b', 'api'), project('c', 'API')];
		assert.strictEqual(projectHandle('  Café – Über.App '), 'cafe-uber-app');
		assert.deepStrictEqual(resolveProjectHandle(projects, 'my-shop'), { id: 'a', name: 'My Shop' });
		assert.deepStrictEqual([resolveProjectHandle(projects, 'api'), resolveProjectHandle(projects, 'nope'), resolveProjectHandle(projects, '-')], [undefined, undefined, undefined]);
	});

	test('a button never allows what cannot be undone', () => {
		const allowed = (action: IAccessRequest['action'], risk: IAccessRequest['risk'], destructive = false) => isReversibleRequest({ action, risk, ...(destructive ? { destructive: 'deletes files' } : {}) });
		assert.deepStrictEqual([allowed('edit', 'medium'), allowed('read', 'low'), allowed('shell', 'low')], [true, true, true]);
		assert.deepStrictEqual([allowed('edit', 'medium', true), allowed('edit', 'high'), allowed('shell', 'medium'), allowed('read', 'critical'), allowed('shell', 'safe', true)], [false, false, false, false, false]);
	});
});
