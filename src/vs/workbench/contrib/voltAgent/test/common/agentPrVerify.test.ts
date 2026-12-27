/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IPrTestsMeta } from '../../common/agentPrTests.js';
import {
	buildLaneFixPrompt,
	buildLanePrompt,
	buildProofPrompt,
	buildProofRedoPrompt,
	buildVisualFixPrompt,
	buildVisualQaPrompt,
	IPrLaneReport,
	IPrProofReport,
	IPrVisualReport,
	parsePrPlan,
	parsePrReport,
	buildPrPlanPrompt,
	prLanesFor,
	prStacks,
	prProjectKinds,
	prReportBusy,
	prReportFile,
} from '../../common/agentPrVerify.js';

const meta: IPrTestsMeta = { repo: 'acme/shop', number: 12, title: 'Cart totals', base: 'main', head: 'fix/cart', headSha: 'abcdef1234567890', provider: 'github' };

suite('agentPrVerify', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('project kinds come from the changed paths, a library when only code changes', () => {
		assert.deepStrictEqual(prProjectKinds(['src/components/Cart.tsx', 'src/styles/cart.css']), ['web']);
		assert.deepStrictEqual(prProjectKinds(['cmd/shop/main.go', 'bin/run.sh']), ['cli']);
		assert.deepStrictEqual(prProjectKinds(['migrations/002_add_total.sql', 'src/models/order.py']), ['data']);
		assert.deepStrictEqual(prProjectKinds(['src/math.ts']), ['library']);
		assert.deepStrictEqual(prProjectKinds(['README.md']), []);
		assert.deepStrictEqual(prProjectKinds(['src/a.ts'], new Set(['vite.config.ts', 'index.html'])), ['web']);
	});

	test('lanes follow the kinds, with the plan, proof, unit and CI always there', () => {
		assert.deepStrictEqual(prLanesFor([]), ['plan', 'proof', 'unit', 'ci']);
		assert.deepStrictEqual(prLanesFor(['web']), ['plan', 'visual', 'proof', 'browser', 'unit', 'ci']);
		assert.deepStrictEqual(prLanesFor(['data', 'cli']), ['plan', 'proof', 'cli', 'data', 'services', 'unit', 'ci']);
		assert.deepStrictEqual(prLanesFor(['api', 'mobile', 'hardware']), ['plan', 'proof', 'api', 'mobile', 'hardware', 'unit', 'ci']);
	});

	test('more kinds: mobile, watch, API, desktop, services, hardware', () => {
		assert.ok(prProjectKinds(['ios/App/ContentView.swift', 'app.json']).includes('mobile'));
		assert.deepStrictEqual(prProjectKinds(['WatchApp Extension/ComplicationController.swift']).slice(0, 2).sort(), ['mobile', 'watch']);
		assert.ok(prProjectKinds(['src/routes/orders.ts', 'openapi.yaml']).includes('api'));
		assert.ok(prProjectKinds(['src-tauri/src/main.rs']).includes('desktop'));
		assert.ok(prProjectKinds(['docker-compose.yml']).includes('services'));
		assert.ok(prProjectKinds(['firmware/led.ino', 'platformio.ini']).includes('hardware'));
	});

	test('stacks come from the changed paths and the root files', () => {
		assert.deepStrictEqual(prStacks(['src/lib.rs']).map(stack => stack.id), ['rust']);
		assert.deepStrictEqual(prStacks(['cmd/main.go']).map(stack => stack.id), ['go']);
		assert.deepStrictEqual(prStacks(['README.md'], new Set(['pubspec.yaml'])).map(stack => stack.id), ['flutter']);
		assert.ok(prStacks(['App.cs']).some(stack => stack.id === 'dotnet'));
		assert.ok(prStacks(['src/Main.java']).some(stack => stack.id === 'java'));
	});

	test('a lane report keeps what could not be checked and the values it needs', () => {
		const report = parsePrReport(JSON.stringify({
			run: 'a', stage: 'done', httpFile: '/r/api/pr-12.http',
			blocked: [{ what: 'Stripe refunds', needs: 'a Stripe test key', kind: 'secret', env: 'STRIPE_KEY' }, { needs: 'no what, dropped' }],
			env: [{ name: 'BASE_URL' }, { name: 'STRIPE_KEY', secret: true }, { name: 'bad name!' }, { name: 'BASE_URL' }],
		}), 'api') as IPrLaneReport;
		assert.deepStrictEqual(report.blocked, [{ what: 'Stripe refunds', needs: 'a Stripe test key', kind: 'secret', env: 'STRIPE_KEY' }]);
		assert.deepStrictEqual(report.env.map(item => [item.name, item.secret]), [['BASE_URL', false], ['STRIPE_KEY', true]]);
		assert.strictEqual(report.httpFile, '/r/api/pr-12.http');
	});

	test('the API prompt writes a .http file with a minted token and the PR environment', () => {
		const prompt = buildLanePrompt('api', { meta, reportPath: '/repo/.git/volt-verify/pr-12/api.json', run: 'r', paths: ['src/routes/orders.ts'], scope: 'integration' }, false);
		assert.ok(prompt.includes('/repo/.git/volt-verify/pr-12/api/pr-12.http'));
		assert.ok(prompt.includes('client.global.set("token"'));
		assert.ok(prompt.includes('"pr-12"'));
		assert.ok(prompt.includes('Scope: how the changed code works with the real systems'));
		assert.ok(prompt.includes('"blocked"'));
	});

	test('the Test Plan reads recommendations, areas and blockers strictly', () => {
		const plan = parsePrPlan('Here you go: {"summary":"Changes the count.","risk":"HIGH","areas":[{"title":"Notes API","why":"returns the count","paths":["server/notes.js"]}],"recommendations":[{"id":"api","title":"Replay the notes API","lane":"api","scope":"integration","priority":"high","why":"clients read it"},{"id":"api","title":"Duplicate id","lane":"unit"},{"title":"No lane, dropped"},{"title":"Bad lane","lane":"moon"}],"blocked":[{"what":"Push","needs":"a device","kind":"device"}]}');
		assert.ok(plan);
		assert.strictEqual(plan.risk, 'high');
		assert.deepStrictEqual(plan.recommendations.map(item => [item.id, item.lane, item.scope]), [['api', 'api', 'integration'], ['api-2', 'unit', 'pr']]);
		assert.strictEqual(plan.areas[0].paths[0], 'server/notes.js');
		assert.strictEqual(plan.blocked[0].kind, 'device');
		assert.strictEqual(parsePrPlan('no json here'), undefined);
		assert.ok(buildPrPlanPrompt(meta, [{ path: 'a.ts', additions: 1, deletions: 0, patch: '+x' }], ['api'], []).includes('--- a.ts'));
	});

	test('report files', () => {
		assert.strictEqual(prReportFile('visual'), 'visual-qa.json');
		assert.strictEqual(prReportFile('proof'), 'proofs.json');
		assert.strictEqual(prReportFile('cli'), 'cli.json');
	});

	test('a visual report reads leniently', () => {
		const report = parsePrReport(JSON.stringify({
			run: 'r1', stage: 'MERGE', url: 'http://localhost:5173/',
			critics: [{ viewport: 'phone', status: 'done', issues: 2 }, { viewport: 'phone', status: 'running' }, { viewport: 'watch' }],
			findings: [
				{ title: 'Top bar covers the score', viewport: 'phone', severity: 'HIGH', box: { x: 10, y: 0, width: 370, height: 48 }, file: 'src/TopBar.tsx', line: '42' },
				{ title: 'Dock covers the radar', viewports: 'all', status: 'fixed', fix: 'moved the dock' },
				{ detail: 'no title, dropped' },
			],
		}), 'visual') as IPrVisualReport;
		assert.strictEqual(report.kind, 'visual');
		assert.strictEqual(report.stage, 'merge');
		assert.deepStrictEqual(report.critics, [{ viewport: 'phone', status: 'done', issues: 2 }]);
		assert.strictEqual(report.findings.length, 2);
		assert.deepStrictEqual(report.findings[0].box, { x: 10, y: 0, w: 370, h: 48 });
		assert.strictEqual(report.findings[0].severity, 'high');
		assert.strictEqual(report.findings[0].line, 42);
		assert.deepStrictEqual(report.findings[1].viewports, ['phone', 'tablet', 'desktop']);
		assert.strictEqual(report.findings[1].id, 2);
		assert.strictEqual(report.findings[1].status, 'fixed');
	});

	test('a half-written report reads as nothing, so the last good one stays', () => {
		assert.strictEqual(parsePrReport('{"run": "r1", "stage": "ru', 'unit'), undefined);
		assert.strictEqual(parsePrReport('', 'visual'), undefined);
	});

	test('lane counts never fall below the cases listed', () => {
		const report = parsePrReport(JSON.stringify({
			run: 'r', stage: 'done', counts: { passed: 40, failed: 0 },
			cases: [{ name: 'a', status: 'fail', detail: 'expected 3' }, { name: 'b', status: 'skip' }, { status: 'pass' }],
		}), 'unit') as IPrLaneReport;
		assert.deepStrictEqual(report.counts, { passed: 40, failed: 1, skipped: 1 });
		assert.strictEqual(report.cases.length, 2);
		assert.strictEqual(prReportBusy(report), false);
		assert.strictEqual(prReportBusy({ ...report, stage: 'run' }), true);
	});

	test('a proof report keeps videos with chapters and capture requests for images', () => {
		const report = parsePrReport(JSON.stringify({
			run: 'p', stage: 'edit', summary: 'Checkout works',
			items: [
				{ id: 'v', kind: 'video', title: 'Walkthrough', path: '/tmp/a.webm', chapters: [{ at: 12, label: 'Pay' }, { at: 0, label: 'Cart' }, { label: 'no time' }] },
				{ kind: 'image', title: 'Cart on a phone', viewport: 'phone', capture: { url: 'http://localhost:5173/cart', width: 390, height: 844 }, side: 'after', group: 'cart' },
				{ kind: 'gif', title: 'unknown kind, dropped' },
			],
		}), 'proof') as IPrProofReport;
		assert.strictEqual(report.kind, 'proof');
		assert.strictEqual(report.items.length, 2);
		assert.deepStrictEqual(report.items[0].chapters, [{ at: 0, label: 'Cart' }, { at: 12, label: 'Pay' }]);
		assert.deepStrictEqual(report.items[1].capture, { url: 'http://localhost:5173/cart', width: 390, height: 844, fullPage: false });
		assert.strictEqual(report.items[1].id, '2');
		assert.strictEqual(report.items[1].side, 'after');
	});

	test('prompts name the report, the run and the worktree', () => {
		const run = { meta, reportPath: '/repo/.git/volt-verify/pr-12/visual-qa.json', run: 'r9', paths: ['src/Cart.tsx'] };
		const visual = buildVisualQaPrompt(run, false);
		assert.ok(visual.includes('/repo/.git/volt-verify/pr-12/visual-qa.json'));
		assert.ok(visual.includes('"run": "r9"'));
		assert.ok(visual.includes('390×844'));
		assert.ok(visual.includes('git worktree add'));
		assert.ok(visual.includes('Leave every finding "open"'));
		assert.ok(buildVisualQaPrompt(run, true).includes('**Fix**'));
		assert.ok(buildLanePrompt('cli', { ...run, worktree: '/tmp/wt' }, false).includes('tmux'));
		assert.ok(buildLanePrompt('cli', { ...run, worktree: '/tmp/wt' }, false).includes('/tmp/wt'));
		assert.ok(buildLanePrompt('data', run, false).includes('malformed'));
		const proof = buildProofPrompt(run, 'Show checkout', '/repo/.git/volt-verify/pr-12/proofs');
		assert.ok(proof.includes('window_record_start'));
		assert.ok(proof.includes('Show checkout'));
		assert.ok(proof.includes('"capture"'));
	});

	test('fix prompts carry only what was picked', () => {
		const visual = parsePrReport(JSON.stringify({ run: 'r', stage: 'done', worktree: '/tmp/wt', findings: [{ title: 'A', status: 'open' }, { title: 'B', status: 'fixed' }, { title: 'C' }] }), 'visual') as IPrVisualReport;
		const all = buildVisualFixPrompt(meta, '/r.json', visual, []);
		assert.ok(all.includes('Fix 1') && all.includes('Fix 3') && !all.includes('Fix 2 '));
		assert.ok(buildVisualFixPrompt(meta, '/r.json', visual, [3]).includes('finding 3'));
		const lane = parsePrReport(JSON.stringify({ run: 'r', stage: 'done', cases: [{ name: 'adds', status: 'fail' }, { name: 'subtracts', status: 'fail', fixed: true }] }), 'unit') as IPrLaneReport;
		const fix = buildLaneFixPrompt(meta, '/u.json', lane, []);
		assert.ok(fix.includes('adds') && !fix.includes('subtracts'));
		const proof = parsePrReport(JSON.stringify({ run: 'p', stage: 'done', items: [{ id: '1', kind: 'video', title: 'Walk' }] }), 'proof') as IPrProofReport;
		assert.ok(buildProofRedoPrompt(meta, '/p.json', proof, [{ item: proof.items[0], note: 'too fast' }]).includes('too fast'));
	});
});
