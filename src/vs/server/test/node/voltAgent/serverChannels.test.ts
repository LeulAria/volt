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
import { ChannelWorld, until } from '../../../../platform/voltChannels/test/common/channelTestKit.js';
import { IVoltChannelCatalogEntry, IVoltChannelsState } from '../../../../platform/voltChannels/common/voltChannelsService.js';
import { IAccessRequest } from '../../../../workbench/services/voltRuntime/common/access/accessTypes.js';
import { IAgentHistoryService, IAgentSessionTranscript } from '../../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../workbench/services/voltRuntime/common/orchestration/orchestrator.js';
import { allSpaces, IVoltProjectSpacesService, resolveProjectHandle } from '../../../../workbench/services/voltRuntime/common/projectSpaces.js';
import { IAgentRuntimeService } from '../../../../workbench/services/voltRuntime/common/runtime.js';
import { IVoltProjectRecord, IVoltSessionContextService } from '../../../../workbench/services/voltRuntime/common/sessionContext.js';
import { channelProjects, channelResultRenderer, chatsWithOpenWork, isReversibleRequest, ServerChannels } from '../../../node/voltAgent/serverChannels.js';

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
		const channels = disposables.add(new ServerChannels(protocol, { dir, environmentId: 'env', whenReady: Promise.resolve(), attachChat: () => undefined },
			quiet as unknown as IAgentHistoryService, quiet as unknown as IAgentOrchestratorService, quiet as unknown as IAgentRuntimeService, quiet as unknown as IVoltSessionContextService,
			{} as IVoltProjectSpacesService, {} as IConfigurationService, {} as IStorageService, {} as IProductService, { get: async () => undefined } as unknown as ISecretStorageService, new NullLogService()));
		const call = async (ctx: IAgentServerCallContext, method: string, ...params: unknown[]) => methods.get(`channels.${method}`)!(ctx, ...params);

		for (const method of methods.keys()) {
			await assert.rejects(call(device, method.split('.')[1], 'telegram', '1', 'owner'), /Only Volt on this computer/);
		}
		const catalog = await call(owner, 'catalog') as IVoltChannelCatalogEntry[];
		assert.deepStrictEqual(catalog.map(item => item.kind), ['telegram', 'slack', 'discord', 'gmail', 'whatsapp', 'teams', 'googlechat', 'signal', 'matrix', 'mattermost', 'zulip', 'rocketchat', 'line', 'messenger', 'irc', 'twitch', 'mastodon', 'bluesky', 'ntfy', 'imessage']);
		assert.deepStrictEqual(catalog.filter(item => item.stage === 'beta').map(item => item.kind), ['telegram', 'slack', 'discord']);
		assert.deepStrictEqual(catalog.filter(item => item.unavailable).map(item => item.kind), ['imessage']);
		await assert.rejects(call(owner, 'connect', 'imessage', {}), /no public way/);
		assert.deepStrictEqual(await call(owner, 'getState') as IVoltChannelsState, { available: true, connections: [], people: [] });
		await assert.rejects(call(owner, 'connect', 'telegram', {}), /needs a value/);
		// Whoever nobody approved cannot be let in or promoted, whatever else is passed.
		await assert.rejects(call(owner, 'approve', 'telegram', '1', 'owner'), /not waiting/);
		await assert.rejects(call(owner, 'makeOwner', 'telegram', '1'), /Approve that person first/);
		await assert.rejects(call(owner, 'makeOwner', 'telegram'), /Expected text/);
		assert.strictEqual(channels.active, false);
		await channels.flush();
		assert.deepStrictEqual(await fs.readdir(dir), []);
		await fs.rm(dir, { recursive: true, force: true });
	});

	test('a finished turn reaches the chat app as what changed, the checks, the files and Open in Volt', async () => {
		const turn = (id: string, text: string, segments: unknown[]) => ({ id, assistant: { type: 'agent', turn: id, at: 1, final: true, status: 'idle', text, message: { kind: 'agent', segments } } });
		let world: ChannelWorld | undefined;
		const history = {
			readTranscript: async (chatId: string) => chatId !== 'agent-1' ? undefined : {
				turns: [
					turn('older', 'Something else.', []),
					turn(world!.chats.started[0].turnId, 'I will look first. Fixed the login test.', [
						{ kind: 'text', text: 'I will look first.' },
						{ kind: 'block', block: { type: 'file', id: 'f1', path: 'src/login.ts', verb: 'Edited', status: 'complete', additions: 3, deletions: 1, expanded: false } },
						{ kind: 'block', block: { type: 'terminal', id: 't1', command: 'npm test', output: '', exitCode: 0, status: 'complete', expanded: false } },
						{ kind: 'text', text: 'Fixed the login test.' },
					]),
				],
			} as unknown as IAgentSessionTranscript,
		};
		const w = world = disposables.add(new ChannelWorld({ render: channelResultRenderer(history) }));
		await w.connectTelegram();
		w.telegram.message('Fix the login test');
		await until('a chat', () => w.chats.started.length === 1);
		await w.idle();
		w.chats.finish('agent-1');
		await until('a result', () => w.telegram.posted.length === 2);
		await w.idle();
		assert.deepStrictEqual(w.telegram.posted[1].text.split('\n'), [
			'Fixed the login test.',
			'',
			'Checks: 1 passed',
			'Files changed: 1 (<code>login.ts</code>)',
			'',
			`<a href="${w.chats.link('agent-1', w.chats.started[0].turnId).replace(/&/g, '&amp;')}">Open in Volt</a>`,
		]);
		assert.strictEqual(w.telegram.posted.length, 2);
	});

	test('a turn that is not in the transcript has no result, not the last turn\'s', async () => {
		const transcript = { turns: [{ id: 'other', assistant: { type: 'agent', turn: 'other', at: 1, final: true, status: 'idle', text: 'Something else.' } }] } as unknown as IAgentSessionTranscript;
		const render = channelResultRenderer({ readTranscript: async () => transcript });
		const options = { maxLength: 1_000, openUrl: 'https://getvolt.dev/open' };
		assert.strictEqual(await render('agent-1', 'missing', options), undefined);
		assert.match((await render('agent-1', 'other', options))!, /^Something else\./);
	});

	test('a change in history touches only chats a thread waits on', () => {
		const binding = (chatId: string, open: boolean) => ({ kind: 'slack' as const, conversation: 'C', chatId, startedBy: 'U', at: 1, ...(open ? { open: { turnId: 't' } } : {}) });
		assert.deepStrictEqual(chatsWithOpenWork([binding('a', false), binding('b', true), binding('c', false)]), ['b']);
	});

	test('handles name one project or none', () => {
		const project = (id: string, displayName: string) => ({ id, displayName, root: `/${id}`, authority: '' }) as unknown as IVoltProjectRecord;
		const projects = [project('a', 'My Shop'), project('b', 'Café – Über.App')];
		// The spaces' own resolver, so a handle means the same in a chat app as in Volt.
		const { resolve, get } = channelProjects({ projects }, { resolveHandle: text => resolveProjectHandle(allSpaces([], projects), text) });
		assert.deepStrictEqual(resolve('#my-shop add a cart'), { id: 'a', name: 'My Shop' });
		assert.deepStrictEqual(resolve('fix the header in #cafe-uber-app'), { id: 'b', name: 'Café – Über.App' });
		assert.deepStrictEqual([resolve('#nope add a cart'), resolve('add a cart'), resolve('issue #12'), get('gone')], [undefined, undefined, undefined, undefined]);
	});

	test('a button never allows what cannot be undone', () => {
		const allowed = (action: IAccessRequest['action'], risk: IAccessRequest['risk'], destructive = false) => isReversibleRequest({ action, risk, ...(destructive ? { destructive: 'deletes files' } : {}) });
		assert.deepStrictEqual([allowed('edit', 'medium'), allowed('read', 'low'), allowed('search', 'safe'), allowed('question', 'low')], [true, true, true, true]);
		// A low risk does not make it something Volt can take back.
		assert.deepStrictEqual([allowed('shell', 'low'), allowed('shell', 'safe'), allowed('web', 'safe'), allowed('web', 'medium')], [false, false, false, false]);
		assert.deepStrictEqual([allowed('edit', 'medium', true), allowed('edit', 'high'), allowed('shell', 'medium'), allowed('read', 'critical'), allowed('shell', 'safe', true)], [false, false, false, false, false]);
	});
});
