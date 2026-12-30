/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IThreadChannelSource } from '../../../../services/voltRuntime/common/orchestration/agentFleet.js';
import { newLink } from '../../common/agentPullRequests.js';
import { IVoltTaskLookups, projectVoltTask } from '../../common/voltTask.js';

function chat(extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id: 'c', title: 'Fix login', createdAt: 1, updatedAt: 10, workspaceId: 'w', workspaceLabel: 'volt', turnCount: 2, preview: 'c', status: 'done', ...extra };
}

suite('Volt task projection', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a typed chat is a task with nothing filled in', () => {
		assert.deepStrictEqual(projectVoltTask(chat(), {}), {
			id: 'c', title: 'Fix login', state: 'done', source: { kind: 'prompt' },
			workers: { chat: 'c', subagents: [] }, place: { folders: [] }, result: { pullRequests: [], artifacts: 0 },
		});
	});

	test('workers, place and result come from the lookups', () => {
		const repo = { host: 'github.com', owner: 'o', name: 'r' };
		const runGroup = { id: 'g', title: 'Fix login', chats: ['c', 'd'] };
		const task = projectVoltTask(chat({ model: 'opus', workspaceFolder: '/a', workspaceFolders: ['/a', '/b'], worktreePath: '/wt', worktreeBranch: 'volt/x', machine: { id: 'm', label: 'Box' } }), {
			subagents: () => ['s1', 's2'],
			runGroup: () => runGroup,
			project: () => ({ id: 'p', name: 'Volt' }),
			artifactCount: () => 3,
			pullRequests: () => [newLink(repo, 12, 'https://github.com/o/r/pull/12', 'created', 1), newLink(repo, 13, 'https://github.com/o/r/pull/13', 'dismissed', 1)],
		});
		assert.deepStrictEqual(task?.workers, { chat: 'c', model: 'opus', subagents: ['s1', 's2'], runGroup });
		assert.deepStrictEqual(task?.place, { project: { id: 'p', name: 'Volt' }, folders: ['/a', '/b'], worktree: { path: '/wt', branch: 'volt/x' }, machine: { id: 'm', label: 'Box' } });
		assert.strictEqual(task?.result.artifacts, 3);
		assert.deepStrictEqual(task?.result.pullRequests.map(pr => [pr.number, pr.url]), [[12, 'https://github.com/o/r/pull/12']], 'a dismissed link is not a result');
	});

	test('the source is what started the chat, not what was attached later', () => {
		const channel: IThreadChannelSource = { kind: 'channel', channel: 'slack', conversation: 'C1', thread: '1.2', person: 'U1' };
		const all: IVoltTaskLookups = {
			origin: () => ({ id: 'c', source: channel, at: 1 }),
			automation: () => ({ id: 'a', name: 'Nightly' }),
			ticket: () => ({ key: 'linear.app/ENG-12', ref: { provider: 'linear', host: 'linear.app', id: 'ENG-12' } }),
			link: () => 'https://example.com/x',
		};
		const source = (deps: IVoltTaskLookups) => projectVoltTask(chat(), deps)?.source;
		assert.deepStrictEqual(source(all), channel);
		assert.deepStrictEqual(source({ ...all, origin: () => ({ id: 'c', by: 'parent', at: 1 }) }), { kind: 'automation', id: 'a', name: 'Nightly' });
		assert.deepStrictEqual(source({ ticket: all.ticket, link: all.link }), { kind: 'ticket', key: 'linear.app/ENG-12', label: 'ENG-12' });
		assert.deepStrictEqual(source({ link: all.link }), { kind: 'link', url: 'https://example.com/x' });
	});

	test('the state is one of four, with the reason as its detail', () => {
		const line = (extra: Partial<IAgentSessionMeta>) => {
			const task = projectVoltTask(chat(extra), {});
			return [task?.state, task?.detail];
		};
		assert.deepStrictEqual(line({ status: 'running', attention: 'approval', summary: 'Editing' }), ['needsAttention', 'Waiting for your approval']);
		assert.deepStrictEqual(line({ attention: 'question' }), ['needsAttention', 'Waiting for your answer']);
		assert.deepStrictEqual(line({ status: 'error', summary: 'Rate limited' }), ['needsAttention', 'Rate limited']);
		assert.deepStrictEqual(line({ status: 'error' }), ['needsAttention', 'Failed']);
		assert.deepStrictEqual(line({ status: 'interrupted' }), ['needsAttention', 'Interrupted']);
		assert.deepStrictEqual(line({ status: 'running', lastPrompt: 'Fix it' }), ['working', 'Fix it']);
		assert.deepStrictEqual(line({ status: 'cancelled' }), ['done', 'Stopped']);
		assert.deepStrictEqual(line({ summary: 'Fixed it.' }), ['done', 'Fixed it.']);
		assert.deepStrictEqual(line({ status: 'idle', turnCount: 0 }), ['draft', undefined]);
	});

	test('a subagent is a worker, never a task', () => {
		assert.strictEqual(projectVoltTask(chat({ subagent: true }), {}), undefined);
	});
});
