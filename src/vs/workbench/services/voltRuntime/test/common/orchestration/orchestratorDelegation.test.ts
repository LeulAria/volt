/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AGENT_TASK_TOOLS, buildTaskPrompt, contractFromArgs, delegateArgsWithAliases, describeSpend, describeTask, lintTaskBrief, matchTaskModel, namedSubagentCount, placeholderBriefRefusal, requestAsksForSubagents, resolveChatTaskRefs, subagentReport, subagentSpareCount, subagentSpareKinds, taskWaitMs, titleFromBrief, withUpstreamReports } from '../../../common/orchestration/agentTasks.js';
import { DEFAULT_ORCH_LIMITS, IOrchLimits, IOrchTask, IOrchTaskUsage, readOrchLimits } from '../../../common/orchestration/orchestrator.js';
import { compactEnvelope, extractRoot, ORCH_EVENT_PROMPT_CHARS, parseRootSnapshot } from '../../../common/orchestration/orchestratorCodec.js';
import { budgetQuestions } from '../../../common/audit/budgetQuestions.js';
import { decideOrch, isDeliverable } from '../../../common/orchestration/orchestratorDecider.js';
import { buildParentCapsule, userRequests } from '../../../common/orchestration/taskContext.js';
import { foldSpend, seedSpendTracker, spendUsage } from '../../../common/orchestration/taskSpend.js';
import { OrchSim } from './orchestratorSim.js';

function usage(costUsd: number, tokens = 1_000): IOrchTaskUsage {
	return { tokens, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, costUsd, priced: 'reported' };
}

suite('Volt orchestrator: handoff contract and context', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the contract reaches the child prompt, with owned files, the digest, the budget and fixed report headings', () => {
		const contract = contractFromArgs({ goal: 'Dark mode toggle works', constraints: ['Keep the public API'], done_when: ['npm test passes'], files: ['src/theme.ts'] });
		assert.deepStrictEqual(contract, { goal: 'Dark mode toggle works', constraints: ['Keep the public API'], doneWhen: ['npm test passes'], files: ['src/theme.ts'] });
		assert.strictEqual(contractFromArgs({ task: 'x' }), undefined, 'no contract fields, no contract');

		const text = buildTaskPrompt('Add the toggle to the header.', {
			role: 'implementation', depth: 1, isolation: 'shared', contract, scope: ['src/header/'],
			capsule: '<parent_context>\nthe user wants dark mode\n</parent_context>', budget: { requestLeftUsd: 12.5, taskUsd: 2 }, after: ['t-aaaaaa'],
		});
		assert.ok(text.includes('<goal>\nDark mode toggle works\n</goal>'));
		assert.ok(text.includes('<owned_files>\n- src/header/\n</owned_files>'));
		assert.ok(text.includes('<read_first>\n- src/theme.ts\n</read_first>'));
		assert.ok(text.includes('<done_when>\n- npm test passes\n</done_when>'));
		assert.ok(text.includes('may change only them: src/header/'));
		assert.ok(text.includes('this task may spend up to $2.00; the subagents of this request have $12.50 left'));
		assert.ok(text.includes('This task waited for t-aaaaaa'));
		assert.ok(text.indexOf('<parent_context>') < text.indexOf('<task>'), 'the digest comes before the brief');
		assert.ok(text.trimEnd().endsWith('and "## Open issues" only when something is left or uncertain.'), 'the report format is the last thing it reads');
		assert.ok(text.includes('"## Changes"') && text.includes('each done_when check: met or not met'));
		assert.ok(text.includes('Keep it as short as the facts allow'), 'reports are short: the parent rereads each in every later request');
		assert.ok(text.includes('If the brief says what to report or in what form (a format, a length, "only X"), report exactly that, with no headings. Otherwise use these headings'), 'a brief that sets the answer\'s form gets that form, not the headings');
		assert.ok(text.includes('Use them as your brief says; where it says nothing, treat their claims as leads to check'), 'upstream reports are used as the brief says (a "using only these answers" brief is not told to re-check them)');

		const review = buildTaskPrompt('Review it.', { role: 'review', depth: 1, isolation: 'shared', scope: ['src/header/'] });
		assert.ok(review.includes('"## Findings"'));
		assert.ok(!review.includes('<owned_files>'), 'a read-only task owns nothing');
	});

	test('brief notes point at the gaps that send a child exploring, and never block', () => {
		assert.deepStrictEqual(lintTaskBrief('Fix the bug in src/app.ts where save fails on empty titles.', 'implementation', { doneWhen: ['the save test passes'] }, undefined, 'brief'), []);
		const notes = lintTaskBrief('Make the settings page faster.', 'implementation', undefined, undefined, 'brief');
		assert.strictEqual(notes.length, 2);
		assert.ok(notes[0].startsWith('no done_when'));
		assert.ok(notes[1].startsWith('no files named'));
		assert.ok(lintTaskBrief('Check it.', 'research', undefined, undefined, 'none')[0].includes('context is none'));
		// A brief that names its file is specific enough: no push for done_when (it only made the next payload longer).
		assert.deepStrictEqual(lintTaskBrief('Add formatReceipt to src/money.ts as SPEC.md says.', 'implementation', undefined, undefined, 'brief'), []);
	});

	test('a placeholder brief (a stray call) is refused with the way to the tool the chat meant; short real briefs start', () => {
		for (const stray of ['noop', 'No-op', ' test ', 'placeholder.', 'TODO']) {
			assert.match(placeholderBriefRefusal(stray) ?? '', /is not a brief, so no subagent started.*select:mcp__volt__<name>/, stray);
		}
		for (const real of ['Q1', 'Fix a.ts', 'Test the login flow', 'Run the tests', 'x']) {
			assert.strictEqual(placeholderBriefRefusal(real), undefined, real);
		}
	});

	test('a single-task call names this chat\'s earlier tasks by position, as a `tasks` call does', () => {
		const tasks = [{ id: 't-aaaaaa' }, { id: 't-bbbbbb' }];
		assert.deepStrictEqual(resolveChatTaskRefs(['1'], tasks), ['t-aaaaaa'], 'a reviewer started after its writer: after ["1"]');
		assert.deepStrictEqual(resolveChatTaskRefs([2, 't-cccccc'], tasks), ['t-bbbbbb', 't-cccccc'], 'numbers and task ids together');
		assert.deepStrictEqual(resolveChatTaskRefs('1', tasks), ['t-aaaaaa'], 'one string');
		assert.deepStrictEqual(resolveChatTaskRefs(['3'], tasks), ['3'], 'a position with no task is left for the decider to refuse');
		assert.deepStrictEqual(resolveChatTaskRefs(['1', 't-aaaaaa'], tasks), ['t-aaaaaa'], 'one task named twice waits once');
		assert.deepStrictEqual(resolveChatTaskRefs(undefined, tasks), []);
	});

	test('the spares warmed for a delegate_task call follow the request: read-only, editing, or both', () => {
		assert.deepStrictEqual(subagentSpareKinds(true, 'Answer four questions about src. Do not edit any file.', 3), { work: 0, readonly: 3 });
		assert.deepStrictEqual(subagentSpareKinds(true, 'Fix the three bugs with three subagents. Each subagent fixes only its own file.', 3), { work: 3, readonly: 0 });
		assert.deepStrictEqual(subagentSpareKinds(true, 'A writer adds formatReceipt; a reviewer (never edits files) checks it. Do not edit files yourself.', 3), { work: 2, readonly: 1 }, 'the parent not editing does not make the work read-only');
		assert.deepStrictEqual(subagentSpareKinds(false, 'Fix it.', 3), { work: 0, readonly: 3 }, 'an Ask or Plan chat delegates read-only work only');
		assert.deepStrictEqual(subagentSpareKinds(true, undefined, 3), { work: 3, readonly: 0 });
		assert.deepStrictEqual(subagentSpareKinds(true, 'This is a read-only audit.', 3), { work: 0, readonly: 3 });
		assert.deepStrictEqual(subagentSpareKinds(true, '1. Writer: add formatReceipt to src/money.ts.\n2. Reviewer (never edits files): review all of src/money.ts.\nDo not edit files yourself.', 3), { work: 2, readonly: 1 }, 'one read-only part is not a read-only request');
		assert.deepStrictEqual(subagentSpareKinds(true, 'Each subagent fixes only its own file and must not edit the tests or any other file.', 3), { work: 3, readonly: 0 });
	});

	test('as many spares as the request names parts or agents, within the cap', () => {
		assert.strictEqual(subagentSpareCount('Use Volt\'s delegate_task to run the four work items in parallel, one subagent per item.', 3, 4), 4);
		assert.strictEqual(subagentSpareCount('Work on them in parallel with up to 4 agents, one agent per item.', 3, 4), 4);
		assert.strictEqual(subagentSpareCount('Fix the three bugs with three subagents.', 3, 4), 3);
		assert.strictEqual(subagentSpareCount('Run two agents in parallel on it.', 3, 4), 2);
		assert.strictEqual(subagentSpareCount('Split it into six parallel tasks.', 3, 4), 4, 'capped');
		assert.strictEqual(subagentSpareCount('Answer four questions about src.', 3, 4), 3, 'questions are not parts');
		assert.strictEqual(subagentSpareCount('Delegate each file to its own agent.', 3, 4), 3);
		assert.strictEqual(subagentSpareCount(undefined, 3, 4), 3);
		// Worktree spares are made only for the parts a request names (one worktree task alone warms none).
		assert.strictEqual(namedSubagentCount('Do it in a worktree with a subagent.'), undefined);
		assert.strictEqual(namedSubagentCount('Split it into six parallel tasks.'), 6);
	});

	test('a request that asks for subagents outright warms their agents with the run', () => {
		for (const text of ['Fix the three bugs with three subagents.', 'Use Volt\'s delegate_task: ONE call with four tasks.', 'Do it with a writer sub-agent and a reviewer.', 'Run two agents in parallel on it.', 'Delegate each file to its own agent.']) {
			assert.strictEqual(requestAsksForSubagents(text), true, text);
		}
		for (const text of [undefined, '', 'Reply with exactly: OK', 'Fix the failing test in src/pricing.ts.', 'Run the tests in parallel.', 'What is a user agent string?']) {
			assert.strictEqual(requestAsksForSubagents(text), false, String(text));
		}
	});

	test('a waiting task tool call of a Claude parent blocks longer', () => {
		// Up to 4 min per call (under fetch's 5 min); other agents stay under cursor-agent's 60 s.
		assert.deepStrictEqual([taskWaitMs(true), taskWaitMs(false)], [240_000, 45_000]);
	});

	test('delegate_task, wait_tasks and message_task are always loaded in top-level chats, and delegate_task stays short', () => {
		const byName = new Map<string, (typeof AGENT_TASK_TOOLS)[number]>(AGENT_TASK_TOOLS.map(tool => [tool.name, tool]));
		for (const name of ['delegate_task', 'wait_tasks', 'message_task']) {
			assert.strictEqual(byName.get(name)?.alwaysLoad, 'top', name);
		}
		assert.strictEqual(byName.get('task_status')?.alwaysLoad, undefined);
		// In every request of a top-level chat: 5.7 KB, 2,078 tokens in round 3; 1.9 KB in round 4; 2.1 KB since round 6
		// (the brief and any=true lines, about 40 tokens, for a shorter lead on multi-part requests).
		const size = ['delegate_task', 'wait_tasks', 'message_task'].reduce((sum, name) => sum + JSON.stringify({ name: `mcp__volt__${name}`, description: byName.get(name)!.description, input_schema: byName.get(name)!.inputSchema }).length, 0);
		assert.ok(size < 2_100, `${size} characters`);
		// The options that are not typed in the schema are still named, so a task that needs one finds it.
		const delegate = byName.get('delegate_task')!;
		const typed = Object.keys((delegate.inputSchema as { properties: object }).properties);
		// isolation stays typed: named only in the description, leads made their own git worktrees instead.
		assert.deepStrictEqual((delegate.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties.isolation?.enum, ['shared', 'worktree']);
		for (const option of ['task', 'title', 'role', 'after', 'model', 'models', 'previous_task_id', 'isolation', 'wait', 'goal', 'scope', 'files', 'constraints', 'done_when', 'verify', 'context', 'budget_usd', 'fallback_models']) {
			assert.ok(typed.includes(option) || delegate.description.includes(option), option);
		}
		assert.match(delegate.description, /one call each, in one message/);
		// One subagent per call: a `tasks` list held every part back until the whole list was written.
		assert.ok(!typed.includes('tasks') && !/in one call/.test(delegate.description));
	});

	test('a subagent\'s report is its final message, unless that message is not the report', () => {
		const notes = 'Reading pricing.ts first.';
		const report = '## Outcome\nDone.\n\n## Changes\n- src/pricing.ts: pct / 100';
		assert.strictEqual(subagentReport(`${notes}\n\n${report}`, report), report, 'notes between tool calls stay out of the report');
		assert.strictEqual(subagentReport(report, report), undefined, 'the whole reply is the report');
		assert.strictEqual(subagentReport(`${notes}\n\n${report}\n\nAll tests pass.`, 'All tests pass.'), `${report}\n\nAll tests pass.`, 'a last line after one more check does not drop the report written before it');
		assert.strictEqual(subagentReport(`${report}\n\nAll tests pass.`, 'All tests pass.'), undefined);
		assert.strictEqual(subagentReport(`${notes}\n\nFixed it: pct / 100.`, 'Fixed it: pct / 100.'), 'Fixed it: pct / 100.', 'no report headings: the final message');
		assert.strictEqual(subagentReport(notes, ''), undefined, 'no text after the last tool call: the whole reply');
	});

	test('the parent capsule carries the user\'s request, the plan, the latest reply and the siblings, within its budget', () => {
		const capsule = buildParentCapsule({
			parentTitle: 'Dark "mode"',
			requests: ['first ask', 'second ask', 'Add dark mode to every page'],
			lastReply: 'I will split this into header and settings work.',
			plan: [{ content: 'Header toggle', status: 'in_progress' }, { content: 'Settings page', status: 'pending' }, { content: 'Read theme.ts', status: 'completed' }],
			siblings: [{ id: 't-111111', title: 'Settings page', role: 'implementation', state: 'running', modelLabel: 'GPT-6-Astra', scope: ['src/settings/'] }, { id: 't-222222', title: 'Find colors', role: 'research', state: 'completed', result: 'Colors live in theme.ts' }],
		}, 'brief')!;
		assert.ok(capsule.startsWith('<parent_context chat="Dark \'mode\'">'));
		assert.ok(capsule.includes('<user_request>\nAdd dark mode to every page\n</user_request>'));
		assert.ok(capsule.includes('- first ask') && capsule.includes('- second ask'));
		assert.ok(capsule.includes('- [~] Header toggle') && capsule.includes('- [x] Read theme.ts'));
		assert.ok(capsule.includes('t-111111 "Settings page" (implementation, GPT-6-Astra): running; owns src/settings/'));
		assert.ok(capsule.includes('found: Colors live in theme.ts'));
		assert.ok(capsule.endsWith('</parent_context>'));
		assert.strictEqual(buildParentCapsule({ requests: ['x'], siblings: [] }, 'none'), undefined);

		const huge = buildParentCapsule({ requests: ['x'.repeat(50_000)], siblings: [] }, 'brief')!;
		assert.ok(huge.length <= 9_000 && huge.endsWith('</parent_context>'), 'a huge paste is clipped and the block still closes');
		// A request that spells out every part (ADEMark's C1 is 5.4K characters) reaches the subagent whole.
		const spec = buildParentCapsule({ requests: [`Ship the four work items below.\n${'W1. '.padEnd(5_300, 'x')}\nRun npm test.`], siblings: [] }, 'brief')!;
		assert.ok(spec.includes('Run npm test.\n</user_request>'), 'a 5.4K request is not cut');
	});

	test('the user\'s requests leave out Volt\'s own turns and blocks', () => {
		assert.deepStrictEqual(userRequests([
			{ role: 'user', content: '<volt_workspace source="x">tabs</volt_workspace>\nRefactor the router' },
			{ role: 'assistant', content: 'On it' },
			{ role: 'user', content: '[Volt] Delegated task "Find colors" completed.\n<task_results>...</task_results>' },
			{ role: 'user', content: '[Volt] When a visual helps, render it.\nAnd add tests' },
			{ role: 'user', content: '   ' },
		]), ['Refactor the router', 'And add tests']);
	});

	test('a dependent task gets its upstream reports; spend reads in dollars and tokens', () => {
		const upstream = { id: 't-abcdef', title: 'Find "colors"', state: 'completed', result: 'Colors live in theme.ts', modelLabel: 'Haiku 4.5' } as IOrchTask;
		const text = withUpstreamReports('brief', [upstream]);
		assert.ok(text.startsWith('brief\n\n<upstream_reports>'));
		assert.ok(text.includes('<report task_id="t-abcdef" title="Find \'colors\'" status="completed" model="Haiku 4.5">\nColors live in theme.ts\n</report>'));
		assert.strictEqual(withUpstreamReports('brief', []), 'brief');

		assert.strictEqual(describeSpend(undefined, DEFAULT_ORCH_LIMITS), undefined);
		assert.strictEqual(describeSpend({ usd: 4.2, tokens: 1_500_000, since: 0 }, { budgetUsd: 25, budgetTokens: 0 }), 'Subagent spend this request: $4.20 of $25.00 (1.5M tokens).');
		assert.ok(describeSpend({ usd: 30, tokens: 10, since: 0, capped: { at: 1, reason: 'x' } }, { budgetUsd: 25, budgetTokens: 0 })!.includes('The user stopped the subagents at the budget'));
	});

	test('a task\'s spend folds per-call reports, turn totals and Claude\'s cumulative cost', () => {
		let tracker = seedSpendTracker(undefined);
		// Volt's own loop: one report per model call, with `used`.
		tracker = foldSpend(tracker, 'r1', { type: 'usage', input: 100, output: 20, used: 120 });
		tracker = foldSpend(tracker, 'r1', { type: 'usage', input: 150, output: 30, used: 300 });
		assert.deepStrictEqual(spendUsage(tracker, undefined), { tokens: 300, input: 250, output: 50, cacheRead: 0, cacheWrite: 0 });
		// An ACP turn total replaces the run's sum; its occupancy updates spend nothing.
		tracker = foldSpend(tracker, 'r2', { type: 'usage', input: 0, output: 0, used: 40_000, costUsd: 0.5 });
		tracker = foldSpend(tracker, 'r2', { type: 'usage', input: 1_000, output: 200, cache: 30_000 });
		tracker = foldSpend(tracker, 'r2', { type: 'usage', input: 0, output: 0, used: 41_000, costUsd: 0.8 });
		const reported = spendUsage(tracker, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 });
		assert.strictEqual(reported.tokens, 1_500, 'cache reads do not count toward tokens');
		assert.strictEqual(reported.cacheRead, 30_000);
		assert.strictEqual(reported.costUsd, 0.8, 'the agent\'s own cost wins over list price');
		assert.strictEqual(reported.priced, 'reported');
		// A new agent session reports a smaller cumulative cost: all of it is new.
		tracker = foldSpend(tracker, 'r3', { type: 'usage', input: 0, output: 0, used: 10, costUsd: 0.1 });
		assert.strictEqual(spendUsage(tracker, undefined).costUsd, 0.9);

		const listed = spendUsage(foldSpend(seedSpendTracker(undefined), 'r1', { type: 'usage', input: 1_000_000, output: 100_000 }), { input: 3e-6, output: 15e-6, cacheRead: 3e-7, cacheWrite: 3.75e-6 });
		assert.deepStrictEqual([listed.costUsd, listed.priced], [4.5, 'list']);
		// A restart continues from what the task already spent.
		assert.strictEqual(spendUsage(seedSpendTracker(usage(2, 5_000)), undefined).costUsd, 2);
	});

	test('limits read the budget settings: none by default', () => {
		assert.strictEqual(readOrchLimits(() => undefined).budgetUsd, 0);
		assert.strictEqual(readOrchLimits(key => key === 'volt.agent.multitask.budgetUsd' ? 0 : undefined).budgetUsd, 0);
		assert.strictEqual(readOrchLimits(key => key === 'volt.agent.multitask.budgetTokens' ? 2_000_000.7 : undefined).budgetTokens, 2_000_000);
		assert.strictEqual(readOrchLimits(key => key === 'volt.agent.multitask.budgetUsd' ? -3 : undefined).budgetUsd, 0);
	});
});

suite('Volt orchestrator: budgets, dependencies and fallbacks', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const budget: IOrchLimits = { ...DEFAULT_ORCH_LIMITS, budgetUsd: 10 };

	/** Two running subagents of root, the request over its $10 budget, one more waiting. */
	function reached(): { sim: OrchSim; a: string; b: string; nested: string; held: string } {
		const sim = new OrchSim(budget);
		sim.submit('root', 'build it');
		sim.start('root');
		const a = sim.spawn('root', 'part a').taskId!;
		const b = sim.spawn('root', 'part b').taskId!;
		sim.start(sim.childOf(a));
		sim.start(sim.childOf(b));
		// The child of `a` delegates once more: depth 2.
		const nested = sim.spawn(sim.childOf(a), 'part a, piece 1').taskId!;
		sim.run({ type: 'task.usage', taskId: a, usage: usage(3) });
		sim.run({ type: 'task.usage', taskId: a, usage: usage(4) });
		assert.strictEqual(sim.thread('root').spend?.usd, 4, 'totals, not increments: a repeat adds only the growth');
		sim.run({ type: 'task.usage', taskId: b, usage: usage(5) });
		assert.ok(!sim.thread('root').spend?.ask);
		sim.run({ type: 'task.usage', taskId: nested, usage: usage(1.5) });
		const held = sim.spawn('root', 'part c').taskId!;
		return { sim, a, b, nested, held };
	}

	test('a reached budget asks and stops nothing: what runs goes on, what has not started waits', () => {
		const { sim, a, b, nested, held } = reached();
		assert.strictEqual(sim.thread('root').spend?.ask?.reason, 'This request\'s subagents spent $10.50 of their $10.00 budget.', 'the nested task\'s spend counts for the root too');
		assert.deepStrictEqual([a, b, nested].map(id => sim.state.tasks[id].state), ['running', 'running', 'running']);
		assert.strictEqual(sim.thread('root').active?.phase, 'running', 'the parent chat goes on');
		assert.strictEqual(sim.state.tasks[held].state, 'queued');
		const [question] = budgetQuestions(sim.state, 'root', budget);
		assert.deepStrictEqual(
			[question.kind, question.spent, question.cap, question.step, question.running, question.held, question.top.map(item => item.usd), question.dismissed],
			['request', 10.5, 10, 10, 3, 1, [5, 4, 1.5], false]);
	});

	test('Continue allows one more budget and starts what waited; the next crossing asks again', () => {
		const { sim, a, held } = reached();
		const saved = parseRootSnapshot(JSON.parse(JSON.stringify(extractRoot(sim.state, 'root', [], 1))));
		assert.deepStrictEqual(saved?.threads.find(thread => thread.id === 'root')?.spend, sim.thread('root').spend, 'the question survives a restart');
		sim.run({ type: 'budget.answer', threadId: 'root', answer: 'continue' });
		assert.strictEqual(sim.state.tasks[held].state, 'running');
		assert.deepStrictEqual([sim.thread('root').spend?.ask, sim.thread('root').spend?.allowedUsd], [undefined, 20.5]);
		assert.deepStrictEqual(budgetQuestions(sim.state, 'root', budget), []);
		sim.run({ type: 'task.usage', taskId: a, usage: usage(13.9) });
		assert.ok(!sim.thread('root').spend?.ask);
		sim.run({ type: 'task.usage', taskId: a, usage: usage(14) });
		assert.ok(sim.thread('root').spend?.ask?.reason.includes('$20.50 of their $20.50'));
	});

	test('Continue after a restart starts the subagents that were still waiting', () => {
		const { sim, held } = reached();
		sim.run({ type: 'recover' });
		assert.strictEqual(sim.thread(sim.childOf(held)).pause, 'interrupted');
		assert.ok(sim.thread('root').spend?.ask, 'the question is still open');
		sim.run({ type: 'budget.answer', threadId: 'root', answer: 'continue' });
		assert.strictEqual(sim.state.tasks[held].state, 'running');
		assert.ok(sim.thread(sim.childOf(held)).active, 'its brief went out');
	});

	test('Stop ends the subagents only, and no more start until the user\'s next message', () => {
		const { sim, a, b, nested, held } = reached();
		sim.run({ type: 'budget.answer', threadId: 'root', answer: 'stop' });
		assert.deepStrictEqual([a, b, held].map(id => sim.state.tasks[id].state), ['failed', 'failed', 'failed']);
		assert.ok(sim.state.tasks[a].error?.startsWith('Stopped by the user at the budget. This request\'s subagents spent $10.50'));
		assert.strictEqual(sim.state.tasks[nested].state, 'cancelled', 'a deeper task is cancelled, so its stopped parent does not wake for it');
		assert.strictEqual(sim.state.threads[sim.childOf(a)].active?.phase, 'cancelling');
		assert.strictEqual(sim.thread('root').active?.phase, 'running', 'the parent chat goes on');
		assert.ok(sim.spawn('root', 'part d').rejected?.includes('no more subagents until their next message'));

		// The root's notification turn delivers the failures and says why.
		sim.settle(sim.childOf(a), 'cancelled');
		sim.settle(sim.childOf(b), 'cancelled');
		sim.complete('root');
		const notification = sim.thread('root').active;
		assert.strictEqual(notification?.kind, 'notification');
		assert.ok(notification?.prompt.text.includes('The user stopped the subagents at the budget'));
		sim.complete('root');

		sim.submit('root', 'go on, spend more');
		assert.strictEqual(sim.thread('root').spend, undefined, 'the user\'s next message starts a new count');
		assert.ok(!sim.spawn('root', 'part d').rejected);
	});

	test('a dismissed question stays away until another subagent has to wait', () => {
		const { sim, a, held } = reached();
		sim.run({ type: 'budget.answer', threadId: 'root', answer: 'dismiss' });
		sim.run({ type: 'task.usage', taskId: a, usage: usage(6) });
		assert.strictEqual(budgetQuestions(sim.state, 'root', budget)[0].dismissed, true);
		assert.strictEqual(sim.state.tasks[held].state, 'queued');
		sim.run({ type: 'budget.answer', threadId: 'root', answer: 'reopen' });
		assert.strictEqual(budgetQuestions(sim.state, 'root', budget)[0].dismissed, false);
		sim.run({ type: 'budget.answer', threadId: 'root', answer: 'dismiss' });
		sim.spawn('root', 'part d');
		assert.strictEqual(budgetQuestions(sim.state, 'root', budget)[0].dismissed, false);
	});

	test('the question closes by itself once no subagent is left, and an answer to it then is refused', () => {
		const { sim, a, b, nested, held } = reached();
		sim.run({ type: 'task.cancel', taskId: held });
		sim.complete(sim.childOf(nested), 'done', 'ok');
		// The nested report wakes `a` for one more turn before it reports itself.
		for (const id of [a, b]) {
			while (sim.thread(sim.childOf(id)).active) {
				sim.complete(sim.childOf(id), 'done', 'ok');
			}
		}
		assert.deepStrictEqual([nested, a, b, held].map(id => sim.state.tasks[id].state), ['completed', 'completed', 'completed', 'cancelled']);
		assert.strictEqual(sim.thread('root').spend?.ask, undefined);
		assert.ok(decideOrch(sim.state, { type: 'budget.answer', threadId: 'root', answer: 'stop', id: 'late', at: sim.now }, budget).rejected);
	});

	test('without a budget nothing is asked, however much is spent', () => {
		const sim = new OrchSim({ ...DEFAULT_ORCH_LIMITS });
		sim.submit('root', 'go');
		sim.start('root');
		const task = sim.spawn('root', 'big job').taskId!;
		sim.run({ type: 'task.usage', taskId: task, usage: usage(500) });
		assert.strictEqual(sim.thread('root').spend?.ask, undefined);
		assert.strictEqual(sim.state.tasks[task].state, 'running');
	});

	test('a task\'s own budget asks about that task only', () => {
		const sim = new OrchSim(budget);
		sim.submit('root', 'go');
		sim.start('root');
		const capped = sim.spawn('root', 'small job', { budgetUsd: 1 }).taskId!;
		const other = sim.spawn('root', 'other job').taskId!;
		sim.run({ type: 'task.usage', taskId: capped, usage: usage(1.2) });
		assert.strictEqual(sim.state.tasks[capped].state, 'running');
		assert.ok(!sim.thread('root').spend?.ask);
		assert.deepStrictEqual(budgetQuestions(sim.state, 'root', budget).map(question => [question.kind, question.taskId, question.spent, question.cap]), [['task', capped, 1.2, 1]]);
		sim.run({ type: 'budget.answer', threadId: 'root', taskId: capped, answer: 'continue' });
		assert.deepStrictEqual([sim.state.tasks[capped].budgetUsd, sim.state.tasks[capped].budgetAsk], [2.2, undefined]);
		sim.run({ type: 'task.usage', taskId: capped, usage: usage(2.5) });
		sim.run({ type: 'budget.answer', threadId: 'root', taskId: capped, answer: 'stop' });
		assert.strictEqual(sim.state.tasks[capped].state, 'failed');
		assert.ok(sim.state.tasks[capped].error?.includes('of its $2.20 budget'));
		assert.strictEqual(sim.state.tasks[other].state, 'running');
	});

	test('a task with `after` waits without a slot, then starts with the reports it waited for', () => {
		const sim = new OrchSim({ ...DEFAULT_ORCH_LIMITS, runningPerParent: 1 });
		sim.submit('root', 'go');
		sim.start('root');
		const research = sim.spawn('root', 'find the colors').taskId!;
		const change = sim.spawn('root', 'apply the colors', { after: [research] }).taskId!;
		assert.strictEqual(sim.state.tasks[research].state, 'running');
		assert.strictEqual(sim.state.tasks[change].state, 'queued');
		assert.ok(describeTask(sim.state.tasks[change], sim.now, { includeResult: false }).includes(`waits for: ${research}`));

		sim.complete(sim.childOf(research), 'done', 'Colors live in theme.ts');
		assert.strictEqual(sim.state.tasks[change].state, 'running');
		const brief = sim.thread(sim.childOf(change)).active!;
		assert.ok(brief.prompt.text.includes('<upstream_reports>'));
		assert.ok(brief.prompt.text.includes('Colors live in theme.ts'));

		assert.ok(sim.spawn('root', 'x', { after: ['t-nope'] }).rejected?.includes('not a task of this chat'));
	});

	test('the parts of one delegate_task call wake the parent once, with every report; other tasks still report on their own', () => {
		const sim = new OrchSim();
		sim.submit('root', 'go');
		sim.start('root');
		const parts = ['a', 'b', 'c'].map(name => sim.spawn('root', `part ${name}`, { batch: 'b-1' }).taskId!);
		const solo = sim.spawn('root', 'unrelated work').taskId!;
		assert.strictEqual(sim.state.tasks[parts[0]].batch, 'b-1');
		assert.strictEqual(sim.state.tasks[solo].batch, undefined);
		sim.complete('root');
		sim.complete(sim.childOf(parts[0]), 'done', 'report A');
		sim.complete(sim.childOf(parts[1]), 'done', 'report B');
		assert.strictEqual(sim.thread('root').active, undefined, 'two of three parts done: no wake-up yet');
		assert.strictEqual(isDeliverable(sim.state, sim.state.tasks[parts[0]]), false);
		assert.strictEqual(sim.state.tasks[parts[0]].delivery, 'pending');
		sim.complete(sim.childOf(solo), 'done', 'solo report');
		assert.deepStrictEqual(sim.thread('root').active?.taskIds, [solo], 'a task from another call is not held back');
		sim.complete('root');
		sim.complete(sim.childOf(parts[2]), 'failed', '');
		const wake = sim.thread('root').active;
		assert.deepStrictEqual([...wake?.taskIds ?? []].sort(), [...parts].sort(), 'a failed part ends the wait like a finished one');
		assert.ok(wake?.prompt.text.includes('report A') && wake.prompt.text.includes('report B'));

		// The batch id survives a save and load, so a restart does not split the parts up.
		const loaded = parseRootSnapshot(JSON.parse(JSON.stringify(extractRoot(sim.state, 'root', [], sim.now))))!;
		assert.strictEqual(loaded.tasks.find(item => item.id === parts[1])!.batch, 'b-1');
	});

	test('a part waiting for the user, or for a slot, behaves as the batch says: the first does not hold the others, the second does', () => {
		const sim = new OrchSim({ ...DEFAULT_ORCH_LIMITS, runningPerParent: 2 });
		sim.submit('root', 'go');
		sim.start('root');
		const [asking, working, later] = ['asks', 'works', 'later'].map(name => sim.spawn('root', `part ${name}`, { batch: 'b-1' }).taskId!);
		assert.strictEqual(sim.state.tasks[later].state, 'queued', 'over the per-chat limit');
		sim.complete('root');
		sim.start(sim.childOf(asking));
		sim.run({ type: 'input.opened', threadId: sim.childOf(asking), inputId: 'q', kind: 'question' });
		assert.strictEqual(sim.state.tasks[asking].state, 'waiting');
		sim.complete(sim.childOf(working), 'done', 'worked');
		assert.strictEqual(sim.state.tasks[later].state, 'running', 'the freed slot goes to the queued part');
		assert.strictEqual(sim.thread('root').active, undefined, 'a part that has not run yet holds the report back');
		sim.complete(sim.childOf(later), 'done', 'later done');
		assert.deepStrictEqual([...sim.thread('root').active?.taskIds ?? []].sort(), [working, later].sort(), 'the part waiting for the user does not hold the rest');
	});

	test('a task whose upstream failed does not start, and says why', () => {
		const sim = new OrchSim();
		sim.submit('root', 'go');
		sim.start('root');
		const first = sim.spawn('root', 'migrate the schema').taskId!;
		const second = sim.spawn('root', 'update the queries', { after: [first] }).taskId!;
		sim.complete(sim.childOf(first), 'failed', '');
		assert.strictEqual(sim.state.tasks[second].state, 'failed');
		assert.ok(sim.state.tasks[second].error?.startsWith(`Not started: it waited for ${first}`));
		assert.strictEqual(sim.thread(sim.childOf(second)).active, undefined, 'nothing ran');
	});

	test('a failed run goes on in the same chat on the next fallback model, and the task keeps its id', () => {
		const sim = new OrchSim();
		sim.submit('root', 'go');
		sim.start('root');
		const id = sim.spawn('root', 'write the parser', { modelRef: 'claude-code:claude-opus-5-5', modelLabel: 'Opus 5.5', fallbacks: [{ ref: 'codex:gpt-6-astra', label: 'GPT-6-Astra' }] }).taskId!;
		const child = sim.childOf(id);
		sim.start(child);
		sim.settle(child, 'failed', undefined, 'You have hit your limit');
		const task = sim.state.tasks[id];
		assert.strictEqual(task.state, 'running');
		assert.strictEqual(task.modelRef, 'codex:gpt-6-astra');
		assert.deepStrictEqual(task.failedOn, ['Opus 5.5']);
		assert.deepStrictEqual(task.fallbacks, []);
		const retry = sim.thread(child).active!;
		assert.strictEqual(retry.prompt.modelRef, 'codex:gpt-6-astra');
		assert.ok(retry.prompt.text.startsWith('[Volt subagent] The attempt on Opus 5.5 failed: You have hit your limit.'));
		assert.strictEqual(sim.thread(child).modelRef, 'codex:gpt-6-astra');

		// Out of fallbacks: the next failure reports to the parent as before.
		sim.start(child);
		sim.settle(child, 'failed', undefined, 'boom');
		assert.strictEqual(sim.state.tasks[id].state, 'failed');
		assert.strictEqual(sim.state.tasks[id].delivery, 'pending');
	});

	test('contract, dependencies, spend and fallbacks survive a save and load', () => {
		const sim = new OrchSim(budget);
		sim.submit('root', 'go');
		sim.start('root');
		const first = sim.spawn('root', 'one').taskId!;
		const second = sim.spawn('root', 'two', { after: [first], budgetUsd: 3, contract: { goal: 'g', doneWhen: ['d'] }, fallbacks: [{ ref: 'x:y', label: 'Y' }] }).taskId!;
		sim.run({ type: 'task.usage', taskId: first, usage: usage(2) });
		const loaded = parseRootSnapshot(JSON.parse(JSON.stringify(extractRoot(sim.state, 'root', [], sim.now))))!;
		const task = loaded.tasks.find(item => item.id === second)!;
		assert.deepStrictEqual([task.after, task.budgetUsd, task.contract, task.fallbacks], [[first], 3, { goal: 'g', doneWhen: ['d'] }, [{ ref: 'x:y', label: 'Y' }]]);
		assert.deepStrictEqual(loaded.tasks.find(item => item.id === first)!.usage, usage(2));
		assert.strictEqual(loaded.threads.find(thread => thread.id === 'root')!.spend?.usd, 2);
	});
});

suite('Volt orchestrator: what agents write into delegate_task', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('Claude Code\'s Agent-tool names (prompt, description) count as task and title, at the top and in tasks entries', () => {
		assert.deepStrictEqual(delegateArgsWithAliases({ prompt: 'Fix a.js', description: 'Fix a' }), { task: 'Fix a.js', title: 'Fix a', description: 'Fix a' });
		assert.deepStrictEqual(delegateArgsWithAliases({ tasks: [{ prompt: 'one' }, { task: 'two', prompt: 'ignored' }, 'bad'] }).tasks, [{ task: 'one' }, { task: 'two', prompt: 'ignored' }, 'bad']);
		assert.deepStrictEqual(delegateArgsWithAliases({ task: 'kept', title: 'T' }), { task: 'kept', title: 'T' });
	});

	test('a model named the way agents write it finds the catalog entry, and an unknown one finds nothing', () => {
		const items = [
			{ ref: 'agent:seed-claude-code:claude-haiku-4-5-20251001', id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', providerLabel: 'Claude', providerId: 'claude-code' },
			{ ref: 'agent:seed-claude-code:claude-sonnet-5-5', id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', qualifier: 'Medium', providerLabel: 'Claude', providerId: 'claude-code' },
			{ ref: 'agent:seed-cursor:sonnet-5-5', id: 'sonnet-5-5', label: 'Sonnet 5.5', providerLabel: 'Cursor', providerId: 'cursor-acp' },
			{ ref: 'agent:seed-grok:grok-4.7', id: 'grok-4.7', label: 'Grok 4.7', providerLabel: 'Grok', providerId: 'grok' },
		];
		const ref = (value: string) => matchTaskModel(items, value)?.ref;
		assert.strictEqual(ref('Claude Haiku 4.5'), items[0].ref);
		assert.strictEqual(ref('claude-haiku-4-5'), items[0].ref);
		assert.strictEqual(ref('Haiku 4.5'), items[0].ref);
		assert.strictEqual(ref('Sonnet 5.5 Medium'), items[1].ref);
		assert.strictEqual(ref('Cursor Sonnet 5.5'), items[2].ref, 'the provider the name mentions wins');
		assert.strictEqual(ref('grok-4.7'), items[3].ref);
		assert.strictEqual(ref('GPT 9'), undefined);
		assert.strictEqual(ref('4.5'), items[0].ref, 'a bare fragment still matches by substring, as before');
	});

	test('a task title skips the "In <path>:" a brief opens with', () => {
		assert.strictEqual(titleFromBrief('In /private/tmp/repo: edit src/a.js so charge() throws'), 'Edit src/a.js so charge() throws');
		assert.strictEqual(titleFromBrief('Working in ~/code/app, review the auth flow'), 'Review the auth flow');
		assert.strictEqual(titleFromBrief('In this repo, nothing to strip'), 'In this repo, nothing to strip');
	});

	test('the saved audit trail keeps long prompts short and leaves other events as they are', () => {
		const long = 'x'.repeat(ORCH_EVENT_PROMPT_CHARS * 5);
		const turn = { seq: 1, at: 1, commandId: 'c', event: { type: 'turn.dispatched' as const, threadId: 't', turn: { id: 'u', kind: 'brief' as const, prompt: { text: long, display: { text: 'shown' } }, at: 1, phase: 'dispatching' as const } } };
		const compact = compactEnvelope(turn);
		const text = compact.event.type === 'turn.dispatched' ? compact.event.turn.prompt.text : '';
		assert.ok(text.length < ORCH_EVENT_PROMPT_CHARS + 40 && text.endsWith(`[${long.length} chars]`), text.slice(-30));
		assert.strictEqual(turn.event.turn.prompt.text, long, 'the live event is not changed');
		const short = { seq: 2, at: 1, commandId: 'c', event: { type: 'turn.cancelled' as const, threadId: 't', turnId: 'u' } };
		assert.strictEqual(compactEnvelope(short as never), short);
	});
});
