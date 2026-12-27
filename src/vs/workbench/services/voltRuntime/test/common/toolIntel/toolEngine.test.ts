/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ITrajectoryRequest, ITrajectoryToolRun } from '../../../common/harness/trajectory.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolResult } from '../../../common/hostTools.js';
import { auditToolUse, shellInsteadOf } from '../../../common/toolIntel/toolAudit.js';
import { LONG_RESULT, planBatch, ToolEngine } from '../../../common/toolIntel/toolEngine.js';
import { classifyFailure, repairArgs } from '../../../common/toolIntel/toolFailures.js';
import { TOOL_INTEL_TOOLS } from '../../../common/toolIntel/toolIntelTools.js';
import { learnedFallbacks, newLedger, readLedger } from '../../../common/toolIntel/toolLedger.js';
import { catalogEntry, routeTools } from '../../../common/toolIntel/toolRouter.js';

const TOOLS: readonly IVoltHostToolInfo[] = [
	...TOOL_INTEL_TOOLS,
	{ name: 'find_symbol', title: 'Find Symbol', description: 'Finds where symbols are declared.', inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, limit: { type: 'integer' } } } },
	{ name: 'instant_grep', title: 'Search', description: 'Searches text in the code.', inputSchema: { type: 'object', required: ['pattern'], properties: { pattern: { type: 'string' }, mode: { type: 'string', enum: ['files', 'content'] }, globs: { type: 'array', items: { type: 'string' } } } } },
	{ name: 'code_nav', title: 'Code', description: 'References and callers of a symbol.', inputSchema: { type: 'object', properties: { op: { type: 'string' }, symbol: { type: 'string' } } } },
	{ name: 'browser_navigate', title: 'Open Page', description: 'Opens a page.', inputSchema: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } } },
	{ name: 'desktop_act', title: 'Desktop', description: 'Clicks in an app.', inputSchema: { type: 'object', properties: { app: { type: 'string' } } } },
];
const AGENT: IVoltHostToolCall = { sessionId: 'chat', source: 'mcp' };

suite('Volt tool engine', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(run: (name: string, args: Record<string, unknown>) => IVoltHostToolResult | Promise<IVoltHostToolResult>, refusal: (name: string) => string | undefined = () => undefined) {
		const ran: [string, Record<string, unknown>][] = [];
		let now = 1_000_000;
		const engine: ToolEngine = store.add(new ToolEngine({
			listTools: () => TOOLS, refusal, invoke: (name, args, call) => engine.invoke(name, args, call),
			run: async (name, args) => { ran.push([name, args]); now += 10; return run(name, args); },
		}, () => now, async () => { }));
		return { engine, ran, call: (name: string, args: Record<string, unknown>, call = AGENT) => engine.invoke(name, args, call), later: (ms: number) => { now += ms; } };
	}

	test('puts right only what can be meant one way', async () => {
		const { ran, call, engine } = setup(() => ({ text: 'ok' }));
		await call('instant_grep', { Pattern: 'x', mode: 'Files', globs: '["*.ts"]' });
		await call('find_symbol', { query: 'Foo', limit: '5' });
		assert.deepStrictEqual(ran, [['instant_grep', { pattern: 'x', mode: 'files', globs: ['*.ts'] }], ['find_symbol', { query: 'Foo', limit: 5 }]]);
		assert.strictEqual(engine.ledger.saved.repaired, 2);
		assert.deepStrictEqual(repairArgs(TOOLS[5].inputSchema, { pattern: 'x', mode: 'lines' }, () => undefined).issues.length, 1, 'an unknown option is reported, never guessed');
	});

	test('says what a call should have been, and does not run the same mistake a third time', async () => {
		const { ran, call } = setup(() => ({ error: 'Missing required property "query".' }));
		const first = await call('find_symbol', { name: 'Foo' });
		assert.ok(first.error?.startsWith('Missing required') && first.error.includes('find_symbol takes: query*: string, limit: integer'));
		await call('find_symbol', { name: 'Foo' });
		const third = await call('find_symbol', { name: 'Foo' });
		assert.strictEqual(ran.length, 2);
		assert.ok(third.error?.includes('was not run again'));
	});

	test('an unknown tool is answered with the closest names', async () => {
		const { call } = setup(name => ({ error: `Unknown tool ${name}` }));
		assert.ok((await call('browser_open', {})).error?.includes('Closest: browser_navigate'));
	});

	test('two equal reads at once run once; other chats and writes do not share', async () => {
		const gate = new DeferredPromise<void>();
		const { ran, call, engine } = setup(async () => { await gate.p; return { text: 'found' }; });
		const all = [call('find_symbol', { query: 'A' }), call('find_symbol', { query: 'A' }), call('find_symbol', { query: 'A' }, { ...AGENT, sessionId: 'other' }), call('desktop_act', { app: 'x' }), call('desktop_act', { app: 'x' })];
		await gate.complete();
		assert.deepStrictEqual((await Promise.all(all)).map(result => result.text), ['found', 'found', 'found', 'found', 'found']);
		assert.strictEqual(ran.length, 4);
		assert.strictEqual(engine.ledger.saved.shared, 1);
	});

	test('tries a dropped connection again for a read, never for a change or a refusal', async () => {
		let times = 0;
		const { ran, call } = setup(name => name === 'find_symbol' && ++times === 2 ? { text: 'ok' } : { error: name === 'code_nav' ? 'The sandbox does not allow this connection: ECONNREFUSED' : 'connect ECONNREFUSED 127.0.0.1' });
		assert.strictEqual((await call('find_symbol', { query: 'A' })).text, 'ok');
		await call('desktop_act', { app: 'Notes' });
		await call('code_nav', { op: 'callers' });
		assert.deepStrictEqual(ran.map(([name]) => name), ['find_symbol', 'find_symbol', 'desktop_act', 'code_nav']);
	});

	test('keeps a long result and gives it back in parts, to its own chat only', async () => {
		const long = Array.from({ length: 6000 }, (_, i) => `line ${i + 1} of the result`).join('\n');
		const { call } = setup(() => ({ text: long }));
		const result = await call('instant_grep', { pattern: 'line' });
		assert.ok(result.text!.length < LONG_RESULT && result.text!.startsWith('line 1 of') && result.text!.endsWith('line 6000 of the result'));
		const id = /"id": "(\w+)"/.exec(result.text!)![1];
		assert.ok((await call('tool_output', { id, from: 3000, lines: 2 })).text!.endsWith('line 3000 of the result\nline 3001 of the result'));
		assert.ok((await call('tool_output', { id, grep: 'LINE 4321 ' })).text!.includes('4321: line 4321'));
		assert.ok((await call('tool_output', { id }, { ...AGENT, sessionId: 'other' })).error);
		assert.strictEqual((await call('instant_grep', { pattern: 'line' }, { sessionId: 'chat', source: 'native' })).text, long, 'Volt\'s own callers get results as they are');
	});

	test('a batch runs reads together, changes in order, and passes results on', async () => {
		const log: string[] = [];
		const { call } = setup(async (name, args) => {
			log.push(`> ${name} ${String(args.query ?? args.symbol ?? args.url ?? args.app)}`);
			await Promise.resolve();
			log.push(`< ${name}`);
			return name === 'find_symbol' ? { text: JSON.stringify({ items: [{ name: 'Foo' }] }) } : name === 'code_nav' && args.symbol === 'bad' ? { error: 'There is no symbol bad' } : { text: `did ${name}` };
		});
		const result = await call('tool_batch', {
			calls: [
				{ id: 'a', tool: 'find_symbol', args: { query: 'F' } }, { id: 'b', tool: 'code_nav', args: { op: 'callers', symbol: '{{a.items.0.name}}' } }, { id: 'c', tool: 'code_nav', args: { symbol: 'bad' } },
				{ id: 'd', tool: 'browser_navigate', args: { url: 'one' } }, { id: 'e', tool: 'desktop_act', args: { app: '{{c}}' } }, { id: 'f', tool: 'desktop_act', args: { app: 'two' } },
			]
		});
		assert.deepStrictEqual(log.filter(line => line.startsWith('>')), ['> find_symbol F', '> code_nav bad', '> code_nav Foo', '> browser_navigate one', '> desktop_act two']);
		assert.ok(log.indexOf('< browser_navigate') < log.indexOf('> desktop_act two') && log.indexOf('> code_nav bad') < log.indexOf('< find_symbol'));
		assert.ok(result.text!.startsWith('4 of 6 calls worked.') && result.text!.includes('## e: desktop_act\nNot run: it needs c, which did not work.'));
	});

	test('a batch that cannot run says why before anything runs', () => {
		const wrong = (calls: unknown) => planBatch(calls) as string;
		assert.ok(wrong([]).includes('calls'));
		assert.ok(wrong([{ tool: 'ask_question' }]).includes('call it alone'));
		assert.ok(wrong([{ id: 'a', tool: 'x', args: { v: '{{b}}' } }, { id: 'b', tool: 'x' }]).includes('Put it first'));
		assert.ok(wrong([{ id: 'a', tool: 'x', after: ['z'] }]).includes('not in the batch'));
		assert.ok(wrong(Array.from({ length: 21 }, () => ({ tool: 'x' }))).includes('at most 20'));
		assert.ok(wrong([{ id: 'a', tool: 'tool_batch' }]).includes('call it alone'));
	});

	test('learns a renamed argument and a working alternative, and never a way round a refusal', async () => {
		const { engine, ran, call, later } = setup((name, args) => {
			if (name === 'find_symbol') { return args.query === undefined ? { error: 'find_symbol needs `query`.' } : args.query === 'hidden' ? { error: 'There is no symbol hidden' } : { text: 'ok' }; }
			if (name === 'browser_navigate') { return { error: 'The user did not allow this page.' }; }
			return { text: 'ok' };
		});
		for (const symbol of ['One', 'Two']) {
			await call('find_symbol', { needle: symbol });
			await call('find_symbol', { query: symbol });
			later(1000);
		}
		ran.length = 0;
		await call('find_symbol', { needle: 'Three' });
		assert.deepStrictEqual(ran, [['find_symbol', { query: 'Three' }]]);
		for (let i = 0; i < 2; i++) {
			await call('find_symbol', { query: 'hidden' });
			await call('desktop_act', { app: 'hidden' });
			await call('instant_grep', { pattern: 'hidden' });
			await call('browser_navigate', { url: 'https://example.com' });
			await call('instant_grep', { pattern: 'https://example.com' });
		}
		assert.deepStrictEqual(learnedFallbacks(engine.ledger, 'find_symbol', 'not-found'), ['instant_grep'], 'desktop_act reaches further than the tool that failed, so it is not learned');
		assert.deepStrictEqual(Object.keys(engine.ledger.switches).filter(key => key.startsWith('browser_navigate')), []);
		assert.ok((await call('find_symbol', { query: 'hidden' })).error?.includes('instant_grep has worked here'));
	});

	test('measures tool_find by what is used next, and keeps only counts and names', async () => {
		const { engine, call } = setup(() => ({ text: 'ok' }));
		const found = await call('tool_find', { task: 'who calls this function' });
		assert.ok(found.text!.startsWith('1. code_nav'));
		await call('code_nav', { op: 'callers', symbol: 'secretName' });
		assert.deepStrictEqual(engine.ledger.found, { asked: 1, used: 1, first: 1 });
		assert.ok(!JSON.stringify(engine.ledger).includes('secretName'));
		assert.deepStrictEqual(readLedger(JSON.stringify(engine.ledger)), JSON.parse(JSON.stringify(engine.ledger)));
		assert.deepStrictEqual(readLedger('{"version":1,"tools":{"a b<":{"ok":1}},"switches":{"x|y":4}}'), newLedger());
		const report = JSON.parse((await call('tool_report', { format: 'json' })).text!) as { calls: number };
		assert.strictEqual(report.calls, 2);
	});

	test('a tool this chat may not use, or that keeps failing, ranks lower', () => {
		const ledger = newLedger(), entries = TOOLS.map(catalogEntry), top = (refusal?: (name: string) => string | undefined) => routeTools('search text in code', entries, { ledger, refusal }, 1)[0].entry.name;
		assert.strictEqual(top(), 'instant_grep');
		assert.notStrictEqual(top(name => name === 'instant_grep' ? 'no' : undefined), 'instant_grep');
	});

	test('tells failures apart', () => {
		const cases: [string, string][] = [
			['Missing required property "path".', 'arguments'], ['op is look, find, get or capture.', 'internal'], ['kind is one of sheet, check.', 'arguments'], ['The user did not allow sending this.', 'denied'], ['x was not run: it is in a credential folder. A sandboxed chat reads files only in its workspace', 'denied'],
			['Unknown tool foo', 'unknown-tool'], ['There is no file /a/b.html.', 'not-found'], ['ENOENT: no such file or directory', 'not-found'], ['Volt did not answer in time.', 'timeout'], ['/a.html exists already. Give a new path.', 'conflict'], ['The in-app browser is not available in this window.', 'unavailable'], ['Cancelled.', 'cancelled'], ['Something odd', 'internal'],
		];
		assert.deepStrictEqual(cases.map(([text]) => classifyFailure(text)), cases.map(([, kind]) => kind));
	});

	test('audits an agent\'s own tools: repeats, shell in place of a tool, the same failure, reads one by one', () => {
		let at = 0;
		const run = (name: string, args: unknown, result: string, isError = false): ITrajectoryToolRun => ({ callId: `${at}`, name, args, startedAt: at += 10, endedAt: at + 5, durationMs: 5, result, isError });
		const request = (...toolRuns: ITrajectoryToolRun[]) => ({ runId: 'r', toolRuns, startedAt: at }) as unknown as ITrajectoryRequest;
		const audit = auditToolUse([
			request(run('Read', { file_path: '/a.ts' }, 'A'), run('Read', { file_path: '/b.ts' }, 'B')),
			request(run('Read', { file_path: '/a.ts' }, 'A')),
			request(run('Edit', { file_path: '/a.ts' }, 'done')),
			request(run('Read', { file_path: '/a.ts' }, 'A2')),
			request(run('Bash', { command: 'grep -rn foo src' }, 'x')),
			request(run('Bash', { command: 'npm test | tail -5' }, 'fail', true)), request(run('Bash', { command: 'npm test | tail -5' }, 'fail', true)),
			request(run('mcp__volt__code_nav', { symbol: 'a' }, '1')), request(run('Grep', { pattern: 'bbbb' }, '2')), request(run('Read', { file_path: '/c.ts' }, '3')), request(run('Read', { file_path: '/d.ts' }, '4')),
		]);
		assert.deepStrictEqual(audit.findings.map(finding => [finding.issue, finding.tool]), [['repeated', 'Read'], ['shell', 'Bash'], ['failed-again', 'Bash'], ['one-by-one', 'Read']]);
		assert.deepStrictEqual([audit.calls, audit.failed, audit.together], [12, 2, { answers: 11, several: 1 }]);
		assert.deepStrictEqual(['cat a.ts', 'find . -name "*.ts"', 'git log | head', 'npm test', 'cd /x && rg foo'].map(shellInsteadOf), ['the file reading tool', 'find_files', undefined, undefined, 'instant_grep']);
	});
});
