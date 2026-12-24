/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildAgentUsage, buildSessionUsage, buildToolUsage, ISessionUsageMessage, ISessionUsageTask, sessionModelIds } from '../../browser/context/agentSessionUsage.js';

const OPUS = { input: 4e-6, output: 2e-5, cacheRead: 2e-7, cacheWrite: 5e-6 };
const rates = (id: string) => id === 'claude-opus-5' ? OPUS : undefined;

suite('Agent session usage', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('sums turns per model, prefers the reported cost and prices the rest at list rates', () => {
		const messages: ISessionUsageMessage[] = [
			{ kind: 'user', id: 't1', text: 'Fix the build\nand more' },
			{ kind: 'agent', id: 't1', model: { ref: 'claude:opus', id: 'claude-opus-5', label: 'Opus 5' }, spend: { input: 1000, output: 500, cacheRead: 10000, cacheWrite: 2000 } },
			{ kind: 'user', id: 't2', text: 'Again' },
			{ kind: 'agent', id: 't2', model: { ref: 'claude:opus', id: 'claude-opus-5', label: 'Opus 5' }, spend: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.5 },
			{ kind: 'user', id: 't3', text: 'Use Cursor' },
			{ kind: 'agent', id: 't3', model: { ref: 'cursor:auto', id: 'auto', label: 'Auto' }, spend: { input: 300, output: 50, cacheRead: 0, cacheWrite: 0 } },
			{ kind: 'user', id: 't4', text: 'Stopped' },
			{ kind: 'agent', id: 't4' },
		];
		const summary = buildSessionUsage(messages, { rates });

		assert.strictEqual(summary.turns.length, 3, 'a reply with no usage is not a turn');
		const [first, second, third] = summary.turns;
		assert.strictEqual(first.prompt, 'Fix the build');
		assert.strictEqual(first.index, 1);
		const listCost = 1000 * 4e-6 + 500 * 2e-5 + 10000 * 2e-7 + 2000 * 5e-6;
		assert.ok(Math.abs((first.costUsd ?? 0) - listCost) < 1e-12);
		assert.strictEqual(first.reported, false);
		assert.strictEqual(second.costUsd, 0.5);
		assert.strictEqual(second.reported, true);
		assert.ok(Math.abs(Object.values(second.costByKind!).reduce((a, b) => a + b, 0) - 0.5) < 1e-12, 'the reported cost is split in list-rate proportion');
		assert.strictEqual(third.costUsd, undefined);
		assert.strictEqual(third.index, 3);

		assert.strictEqual(summary.unpricedTurns, 1);
		assert.strictEqual(summary.reportedTurns, 1);
		assert.strictEqual(summary.total, 13500 + 200 + 350);
		assert.deepStrictEqual(summary.models.map(model => [model.label, model.turns, model.unpricedTurns]), [['Opus 5', 2, 0], ['Auto', 1, 1]]);
		assert.ok(Math.abs(summary.costUsd - (listCost + 0.5)) < 1e-12);
	});

	test('a running Claude turn has a cost before its tokens, and counts that miss most of the cost are flagged', () => {
		const opus = { ref: 'claude:opus', id: 'claude-opus-5', label: 'Opus 5' };
		const running: ISessionUsageMessage[] = [
			{ kind: 'user', id: 't1', text: 'Explore' },
			{ kind: 'agent', id: 't1', model: opus, costUsd: 5.29, activity: { streaming: true } },
		];
		const live = buildSessionUsage(running, { rates });
		assert.strictEqual(live.turns.length, 1);
		assert.strictEqual(live.running, true);
		assert.strictEqual(live.uncountedTurns, 1);
		assert.deepStrictEqual([live.turns[0].running, live.turns[0].uncounted, live.turns[0].partial], [true, true, false]);
		assert.strictEqual(live.costUsd, 5.29);

		// It ended: the main loop's counts price at a few cents of the $6.83 (background subagents report cost only).
		const ended: ISessionUsageMessage[] = [
			{ kind: 'user', id: 't1', text: 'Explore' },
			{ kind: 'agent', id: 't1', model: opus, costUsd: 6.83, spend: { input: 4, output: 1601, cacheRead: 44_653, cacheWrite: 20_157 }, activity: { streaming: false } },
			{ kind: 'user', id: 't2', text: 'Next' },
			{ kind: 'agent', id: 't2', model: opus, costUsd: 0.2, spend: { input: 6, output: 287, cacheRead: 32_044, cacheWrite: 30_709 } },
		];
		const done = buildSessionUsage(ended, { rates });
		assert.strictEqual(done.running, false);
		assert.deepStrictEqual(done.turns.map(turn => turn.partial), [true, false]);
		assert.strictEqual(done.partialTurns, 1);
		assert.strictEqual(done.uncountedTurns, 0);
	});

	test('replies recorded before turns kept their model count under the chat model, from their last usage report', () => {
		const messages: ISessionUsageMessage[] = [
			{ kind: 'user', id: 't1', text: 'hi' },
			{ kind: 'agent', id: 't1', tokensIn: 10, tokensOut: 20, tokensCache: 30 },
		];
		const options = { rates, fallbackModel: { ref: 'claude:opus' }, describe: () => ({ id: 'claude-opus-5', label: 'Opus 5' }) };
		const summary = buildSessionUsage(messages, options);
		assert.deepStrictEqual(summary.turns[0].tokens, { input: 10, cacheRead: 30, cacheWrite: 0, output: 20 });
		assert.strictEqual(summary.turns[0].modelLabel, 'Opus 5');
		assert.deepStrictEqual(sessionModelIds(messages, options), ['claude-opus-5']);
	});

	const usage = (input: number, output: number, costUsd?: number, priced?: 'reported' | 'list') => ({ tokens: input + output, input, output, cacheRead: 0, cacheWrite: 0, ...(costUsd !== undefined ? { costUsd } : {}), ...(priced ? { priced } : {}) });

	test('by agent: the chat, then its subagents depth first; Volt subagents add to the total, harness ones are inside the chat', () => {
		const summary = buildSessionUsage([
			{ kind: 'user', id: 't1', text: 'Build it' },
			{ kind: 'agent', id: 't1', model: { ref: 'claude:opus', id: 'claude-opus-5', label: 'Opus 5' }, spend: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 }, costUsd: 2 },
		], { rates });
		const tasks: ISessionUsageTask[] = [
			// Another chat's task is left out.
			{ id: 't-x', source: 'volt', parentId: 'other', childId: 'other-child', title: 'Elsewhere', state: 'completed', usage: usage(9, 9, 9, 'reported'), createdAt: 0 },
			{ id: 't-b', source: 'volt', parentId: 'chat', childId: 'child-b', title: 'Write tests', modelLabel: 'Sonnet', state: 'running', usage: usage(300, 100, 0.25, 'list'), createdAt: 2 },
			{ id: 't-a', source: 'volt', parentId: 'chat', childId: 'child-a', title: 'Research', modelLabel: 'Grok', state: 'completed', usage: usage(2000, 400, 1.5, 'reported'), createdAt: 1 },
			{ id: 't-a1', source: 'volt', parentId: 'child-a', childId: 'child-a1', title: 'Read docs', state: 'completed', usage: usage(50, 50, 0.1, 'reported'), createdAt: 3 },
			{ id: 'call-1', source: 'harness', parentId: 'chat', title: 'Explore', kind: 'explore', state: 'completed', createdAt: 4 },
			{ id: 't-c', source: 'volt', parentId: 'chat', childId: 'child-c', title: 'Not started', state: 'queued', createdAt: 5 },
		];
		const agents = buildAgentUsage(summary, 'chat', tasks);

		assert.deepStrictEqual(agents.rows.map(row => [row.key, row.depth, row.tokens, row.costUsd, row.priced]), [
			['self', 0, 1500, 2, undefined],
			['t-a', 0, 2400, 1.5, 'reported'],
			['t-a1', 1, 100, 0.1, 'reported'],
			['t-b', 0, 400, 0.25, 'list'],
			['call-1', 0, undefined, undefined, undefined],
			['t-c', 0, undefined, undefined, undefined],
		]);
		const [self, research, , tests, explore, queued] = agents.rows;
		assert.deepStrictEqual([self.self, self.includesUnreported, self.title], [true, true, '']);
		assert.deepStrictEqual([research.title, research.modelLabel, research.state, research.childId, research.parentId, research.taskId], ['Research', 'Grok', 'completed', 'child-a', 'chat', 't-a']);
		assert.strictEqual(tests.state, 'running');
		assert.deepStrictEqual([explore.unreported, explore.source, explore.kind], [true, 'harness', 'explore']);
		assert.strictEqual(queued.unreported, undefined, 'a Volt task with no usage yet is not a harness subagent');

		// The chat's turns do not hold the Volt subagents' spend: the total adds them.
		assert.strictEqual(agents.tokens, 1500 + 2400 + 100 + 400);
		assert.ok(Math.abs(agents.costUsd - (2 + 1.5 + 0.1 + 0.25)) < 1e-12);
		assert.ok(Math.abs(agents.subagentCostUsd - 1.85) < 1e-12);
		assert.deepStrictEqual([agents.priced, agents.voltSubagents, agents.unreportedSubagents], [true, 4, 1]);
	});

	test('by agent: a harness subagent that reports usage comes off the chat row; with no tasks the chat stands alone', () => {
		const summary = buildSessionUsage([
			{ kind: 'user', id: 't1', text: 'Go' },
			{ kind: 'agent', id: 't1', model: { ref: 'claude:opus', id: 'claude-opus-5', label: 'Opus 5' }, spend: { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 1 },
		], { rates });
		const alone = buildAgentUsage(summary, 'chat', []);
		assert.deepStrictEqual(alone.rows, [{ key: 'self', self: true, title: '', depth: 0, tokens: 1000, costUsd: 1 }]);
		assert.deepStrictEqual([alone.tokens, alone.costUsd, alone.subagentCostUsd, alone.priced], [1000, 1, 0, true]);

		const split = buildAgentUsage(summary, 'chat', [{ id: 'call-1', source: 'harness', parentId: 'chat', title: 'Explore', state: 'completed', usage: usage(300, 100, 0.4, 'reported') }]);
		assert.deepStrictEqual(split.rows.map(row => [row.key, row.tokens, row.costUsd, row.includesUnreported, row.unreported]), [
			['self', 600, 0.6, undefined, undefined],
			['call-1', 400, 0.4, undefined, undefined],
		]);
		// It was inside the chat's turn already: the total does not count it twice.
		assert.deepStrictEqual([split.tokens, split.costUsd], [1000, 1]);

		// No priced turn: the chat row has no cost, and a priced subagent still gives the total one.
		const unpriced = buildSessionUsage([{ kind: 'user', id: 't1', text: 'Go' }, { kind: 'agent', id: 't1', model: { ref: 'cursor:auto', id: 'auto' }, spend: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } }], { rates });
		assert.strictEqual(buildAgentUsage(unpriced, 'chat', []).priced, false);
		const withTask = buildAgentUsage(unpriced, 'chat', [{ id: 't-a', source: 'volt', parentId: 'chat', childId: 'c', title: 'A', state: 'completed', usage: usage(1, 1, 0.5, 'list') }]);
		assert.deepStrictEqual([withTask.rows[0].costUsd, withTask.priced, withTask.costUsd], [undefined, true, 0.5]);
	});

	test('by tool: calls, failures and output size per tool, largest first', () => {
		const messages: ISessionUsageMessage[] = [
			{ kind: 'user', id: 't1', text: 'Fix', segments: [{ kind: 'block', block: { type: 'terminal', output: 'ignored: not a reply' } }] },
			{
				kind: 'agent', id: 't1', segments: [
					{ kind: 'text' },
					{ kind: 'thought' },
					{ kind: 'block', block: { type: 'terminal', status: 'complete', output: 'x'.repeat(4000), exitCode: 0 } },
					{ kind: 'block', block: { type: 'terminal', status: 'complete', output: 'x'.repeat(401), exitCode: 2 } },
					{ kind: 'block', block: { type: 'file', status: 'complete', input: 'y'.repeat(100), modified: 'z'.repeat(9999), output: 'ok' } },
					{ kind: 'block', block: { type: 'file', status: 'error', modified: 'z'.repeat(50) } },
					{ kind: 'block', block: { type: 'tool', status: 'complete', name: 'mcp__volt__browser_snapshot', output: 's'.repeat(800) } },
					{ kind: 'block', block: { type: 'tool', status: 'error', name: 'browser_snapshot' } },
					{ kind: 'block', block: { type: 'markdown', status: 'complete', output: 'not a tool' } },
					{ kind: 'activity', item: { kind: 'read', result: 'r'.repeat(1200) } },
					{ kind: 'activity', item: { kind: 'read', toolName: 'Read', text: 'r'.repeat(40), error: 'missing' } },
					{ kind: 'activity', item: { kind: 'search', text: 'q'.repeat(8) } },
					{ kind: 'activity', item: { kind: 'thought', text: 'thinking is not tool output' } },
					{ kind: 'activity', item: { kind: 'wait', toolName: 'wait_tasks', result: 'w'.repeat(20) } },
				],
			},
		];
		const rows = buildToolUsage(messages, { label: raw => raw === 'wait_tasks' ? 'Waited for tasks' : undefined });
		assert.deepStrictEqual(rows.map(row => [row.key, row.label, row.calls, row.errors, row.chars, row.estimatedTokens]), [
			['terminal', 'Terminal', 2, 1, 4401, 1101],
			['read', 'Read', 2, 1, 1240, 310],
			['browser_snapshot', 'Browser snapshot', 2, 1, 800, 200],
			['edit', 'Edit', 2, 1, 152, 38],
			['wait_tasks', 'Waited for tasks', 1, 0, 20, 5],
			['search', 'Search', 1, 0, 8, 2],
		]);
		assert.deepStrictEqual(buildToolUsage([{ kind: 'agent', id: 't1' }]), []);
	});
});
