/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { changesSheetFacts, changesSheetModel, gitActionIcon, pullRequestSheetFacts } from '../../browser/composer/agentComposerSheets.js';
import { ComposerSurface, composerSurfaceDesktop, composerSurfaceIsSheet, composerSurfacePresentation } from '../../browser/composer/agentComposerSurfaces.js';
import { IContextUsageSnapshot } from '../../browser/context/agentContextUsage.js';
import { ISessionUsageSummary, ISessionUsageTurn } from '../../browser/context/agentSessionUsage.js';
import { contextSheetFacts, sessionSheetFacts, sessionSheetMetric, sessionSheetSummaryText, sessionSheetTurns } from '../../browser/context/agentUsageSheets.js';
import { formatCost } from '../../browser/usage/agentUsageFormat.js';
import { Codicon } from '../../../../../base/common/codicons.js';

const SURFACES: readonly ComposerSurface[] = ['contextUsage', 'sessionUsage', 'branch', 'environment', 'access', 'pullRequest', 'changes', 'gitOptions', 'agents', 'terminals', 'waiting', 'limit', 'overflow'];

const PHONE = { compact: true, touch: true };
const NARROW_DESKTOP = { compact: true, touch: false };
const TABLET = { compact: false, touch: true };
const DESKTOP = { compact: false, touch: false };

suite('Agent composer surfaces: sheet or popover', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('on a phone every chip opens a bottom sheet', () => {
		for (const surface of SURFACES) {
			assert.strictEqual(composerSurfacePresentation(surface, PHONE), 'sheet', surface);
			assert.strictEqual(composerSurfacePresentation(surface, NARROW_DESKTOP), 'sheet', `${surface} in a phone-sized window with a mouse`);
		}
	});

	test('on a desktop nothing changes', () => {
		for (const surface of SURFACES) {
			assert.strictEqual(composerSurfacePresentation(surface, DESKTOP), 'desktop', surface);
		}
	});

	test('on a touch tablet only what needs a hover becomes a sheet', () => {
		const sheets = SURFACES.filter(surface => composerSurfacePresentation(surface, TABLET) === 'sheet');
		assert.deepStrictEqual(sheets, ['branch', 'environment', 'pullRequest']);
	});

	test('the desktop keeps cards for usage, a hover card for the pull request and menus for the lists', () => {
		assert.strictEqual(composerSurfaceDesktop('contextUsage'), 'card');
		assert.strictEqual(composerSurfaceDesktop('sessionUsage'), 'card');
		assert.strictEqual(composerSurfaceDesktop('pullRequest'), 'hover');
		assert.strictEqual(composerSurfaceDesktop('branch'), 'tooltip');
		assert.strictEqual(composerSurfaceDesktop('changes'), 'action');
		for (const surface of ['access', 'gitOptions', 'agents', 'terminals', 'waiting', 'limit', 'overflow'] as const) {
			assert.strictEqual(composerSurfaceDesktop(surface), 'menu', surface);
		}
	});

	test('without the phone viewport installed nothing is a sheet', () => {
		for (const surface of SURFACES) {
			assert.strictEqual(composerSurfaceIsSheet(surface), false, surface);
		}
	});
});

function snapshot(overrides: Partial<IContextUsageSnapshot> = {}): IContextUsageSnapshot {
	return {
		used: 98_000,
		limit: 200_000,
		remaining: 102_000,
		percent: 49,
		estimated: false,
		draft: 0,
		items: [
			{ id: 'system', label: 'System prompt', tokens: 12_000, color: '#111111' },
			{ id: 'tools', label: 'Tools', tokens: 26_000, color: '#222222' },
			{ id: 'messages', label: 'Messages', tokens: 60_000, color: '#333333' },
		] as IContextUsageSnapshot['items'],
		models: [],
		modelName: 'Claude Opus 5.5',
		compacted: false,
		fitsOn: 0,
		...overrides,
	};
}

suite('Agent usage sheets: context', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the share is the figure, with the tokens behind it under it', () => {
		const facts = contextSheetFacts(snapshot());
		assert.strictEqual(facts.hero, '49%');
		assert.strictEqual(facts.caption, '98K of 200K tokens');
		assert.strictEqual(facts.tone, undefined);
	});

	test('the bar is what fills the window, with the unused part after it', () => {
		const facts = contextSheetFacts(snapshot());
		assert.deepStrictEqual(facts.segments?.map(segment => [segment.weight, segment.color]), [[12_000, '#111111'], [26_000, '#222222'], [60_000, '#333333']]);
		assert.strictEqual(facts.segmentsRest, 102_000);
	});

	test('rows: the model and the window first, then a row per part', () => {
		const [window, parts] = contextSheetFacts(snapshot()).sections ?? [];
		assert.deepStrictEqual(window.rows.map(row => [row.label, row.value]), [['Model', 'Claude Opus 5.5'], ['Window', '200K tokens'], ['Used', '98K'], ['Free', '102K']]);
		assert.deepStrictEqual(parts.rows.map(row => [row.label, row.value, row.swatch]), [['System prompt', '12K', '#111111'], ['Tools', '26K', '#222222'], ['Messages', '60K', '#333333']]);
	});

	test('a nearly full window warns, a full one is critical', () => {
		assert.strictEqual(contextSheetFacts(snapshot({ percent: 79 })).tone, undefined);
		assert.strictEqual(contextSheetFacts(snapshot({ percent: 80 })).tone, 'warn');
		assert.strictEqual(contextSheetFacts(snapshot({ percent: 95 })).tone, 'critical');
	});

	test('an estimate says so, and a part with nothing in it has no segment', () => {
		const facts = contextSheetFacts(snapshot({
			estimated: true,
			modelName: undefined,
			items: [{ id: 'system', label: 'System prompt', tokens: 0, color: '#111111' }, { id: 'messages', label: 'Messages', tokens: 400, color: '#333333' }] as IContextUsageSnapshot['items'],
		}));
		assert.strictEqual(facts.segments?.length, 1);
		assert.ok(facts.footnote);
		const window = facts.sections?.[0].rows ?? [];
		assert.deepStrictEqual(window.map(row => row.label), ['Window', 'Used', 'Free'], 'no Model row without a model name');
		assert.strictEqual(window[1].value, '~98K');
	});
});

function turn(index: number, overrides: Partial<ISessionUsageTurn> = {}): ISessionUsageTurn {
	return {
		index,
		turnId: `turn-${index}`,
		prompt: `Prompt ${index}`,
		modelKey: 'opus',
		modelLabel: 'Claude Opus 5.5',
		tokens: { input: 1_000, cacheRead: 2_000, cacheWrite: 0, output: 500 },
		total: 3_500,
		costUsd: 0.25,
		reported: true,
		running: false,
		uncounted: false,
		partial: false,
		...overrides,
	};
}

function summary(turns: readonly ISessionUsageTurn[], overrides: Partial<ISessionUsageSummary> = {}): ISessionUsageSummary {
	return {
		turns,
		models: [{ key: 'opus', label: 'Claude Opus 5.5', turns: turns.length, tokens: { input: 3_000, cacheRead: 6_000, cacheWrite: 0, output: 1_500 }, total: 10_500, costUsd: 0.75, unpricedTurns: 0 }],
		tokens: { input: 3_000, cacheRead: 6_000, cacheWrite: 0, output: 1_500 },
		total: 10_500,
		costUsd: 0.75,
		costByKind: { input: 0.3, cacheRead: 0.05, cacheWrite: 0, output: 0.4 },
		unpricedTurns: 0,
		reportedTurns: turns.length,
		running: false,
		uncountedTurns: 0,
		partialTurns: 0,
		...overrides,
	};
}

suite('Agent usage sheets: session', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const three = [turn(1), turn(2), turn(3)];

	test('the cost leads when the session has a price, with tokens and turns under it', () => {
		const facts = sessionSheetFacts(summary(three), undefined);
		assert.strictEqual(facts.hero, formatCost(0.75));
		assert.strictEqual(facts.caption, '10.5K tokens \u00b7 3 turns');
	});

	test('tokens lead when asked for, and always without a price', () => {
		assert.strictEqual(sessionSheetMetric(summary(three), undefined), 'cost');
		assert.strictEqual(sessionSheetMetric(summary(three), 'tokens'), 'tokens');
		const unpriced = summary(three, { unpricedTurns: 3, costUsd: 0 });
		assert.strictEqual(sessionSheetMetric(unpriced, 'cost'), 'tokens');
		const facts = sessionSheetFacts(unpriced, 'cost');
		assert.strictEqual(facts.hero, '10.5K');
		assert.strictEqual(facts.caption, '3 turns');
		assert.strictEqual(sessionSheetFacts(summary(three), 'tokens').caption, `${formatCost(0.75)} \u00b7 3 turns`);
	});

	test('a running session says its figures are so far', () => {
		assert.ok(sessionSheetFacts(summary(three, { running: true }), undefined).caption?.endsWith('so far'));
	});

	test('the bar is by token kind in the metric shown, skipping kinds with nothing', () => {
		const byCost = sessionSheetFacts(summary(three), 'cost').segments ?? [];
		assert.deepStrictEqual(byCost.map(segment => [segment.className, segment.weight]), [['kind-input', 0.3], ['kind-cache-read', 0.05], ['kind-output', 0.4]]);
		const byTokens = sessionSheetFacts(summary(three), 'tokens').segments ?? [];
		assert.deepStrictEqual(byTokens.map(segment => [segment.className, segment.weight]), [['kind-input', 3_000], ['kind-cache-read', 6_000], ['kind-output', 1_500]]);
	});

	test('rows per token kind and per model, and the budget first when one is set', () => {
		const sections = sessionSheetFacts(summary(three), undefined, { budgetUsd: 5, spentUsd: 0.75 }).sections ?? [];
		assert.strictEqual(sections.length, 3);
		assert.deepStrictEqual(sections[0].rows.map(row => [row.label, row.value]), [['Budget', `${formatCost(0.75)} of ${formatCost(5)}`]]);
		assert.deepStrictEqual(sections[1].rows.map(row => [row.label, row.value]), [
			['Input', `3K \u00b7 ${formatCost(0.3)}`],
			['Cache read', `6K \u00b7 ${formatCost(0.05)}`],
			['Cache write', '0'],
			['Output', `1.5K \u00b7 ${formatCost(0.4)}`],
		]);
		assert.deepStrictEqual(sections[2].rows.map(row => [row.label, row.value]), [['Claude Opus 5.5', `3 turns \u00b7 10.5K \u00b7 ${formatCost(0.75)}`]]);
		assert.strictEqual(sessionSheetFacts(summary(three), undefined).sections?.length, 2, 'no budget row without a budget');
	});

	test('the latest turns come first, capped, in the metric shown', () => {
		const turns = sessionSheetTurns(summary(three), undefined, 2);
		assert.deepStrictEqual(turns.map(row => [row.index, row.turnId, row.title, row.value]), [[3, 'turn-3', 'Prompt 3', formatCost(0.25)], [2, 'turn-2', 'Prompt 2', formatCost(0.25)]]);
		assert.deepStrictEqual(sessionSheetTurns(summary(three), 'tokens').map(row => row.value), ['3.5K', '3.5K', '3.5K']);
	});

	test('a turn with no count or no price shows a dash, and a running one says so', () => {
		const rows = sessionSheetTurns(summary([turn(1, { costUsd: undefined }), turn(2, { running: true, uncounted: true, prompt: '' })]), undefined);
		assert.strictEqual(rows[1].value, '\u2014');
		assert.strictEqual(rows[0].title, 'Turn 2', 'a prompt with no text falls back to its number');
		assert.ok(rows[0].meta.endsWith('running'));
		assert.strictEqual(sessionSheetTurns(summary([turn(1, { uncounted: true })]), 'tokens')[0].value, '\u2014');
	});

	test('the copied summary has the total, the token kinds and the models', () => {
		const lines = sessionSheetSummaryText(summary(three)).split('\n');
		assert.strictEqual(lines.length, 6);
		assert.ok(lines[0].includes('10.5K') && lines[0].includes(formatCost(0.75)) && lines[0].includes('3 turns'), lines[0]);
		assert.strictEqual(lines[1], 'Input: 3K');
		assert.ok(lines[5].startsWith('Claude Opus 5.5: 3 turns'), lines[5]);
	});
});

suite('Agent composer sheets: changes and pull request', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the changes lead with lines added and removed', () => {
		const facts = changesSheetFacts({ insertions: 120, deletions: 14, files: 5, branch: 'volt/sheets' });
		assert.strictEqual(facts.hero, '+120 \u221214');
		assert.strictEqual(facts.caption, '5 files changed, not committed');
		assert.deepStrictEqual(facts.segments?.map(segment => segment.weight), [120, 14]);
		assert.deepStrictEqual(facts.sections?.[0].rows.map(row => [row.label, row.value]), [['Added', '120 lines'], ['Removed', '14 lines'], ['Files', '5'], ['Branch', 'volt/sheets']]);
	});

	test('only additions, one file, no branch', () => {
		const facts = changesSheetFacts({ insertions: 3, deletions: 0, files: 1 });
		assert.strictEqual(facts.hero, '+3');
		assert.strictEqual(facts.caption, '1 file changed, not committed');
		assert.strictEqual(facts.sections?.[0].rows.length, 3);
	});

	test('tiles: Review, the next git step with its progress, then More', () => {
		const model = changesSheetModel({
			anchor: undefined!,
			stats: () => ({ insertions: 1, deletions: 1, files: 1 }),
			review: () => undefined,
			quick: () => ({ label: 'Commit & Push', disabled: false, kind: 'run', action: 'commitPush' }),
			runQuick: async () => true,
			more: () => undefined,
		});
		assert.deepStrictEqual(model.tiles?.map(tile => [tile.id, tile.label, !!tile.progress, !!tile.disabled]), [['review', 'Review', false, false], ['quick', 'Commit & Push', true, false], ['more', 'More', false, false]]);
	});

	test('a git step that cannot run is disabled and says why; no repository, no tile', () => {
		const options = {
			anchor: undefined!,
			stats: () => ({ insertions: 1, deletions: 0, files: 1 }),
			review: () => undefined,
			runQuick: async () => false,
			more: () => undefined,
		};
		const blocked = changesSheetModel({ ...options, quick: () => ({ label: 'Push', disabled: true, kind: 'hint', hint: 'No remote' }) });
		const quick = blocked.tiles?.find(tile => tile.id === 'quick');
		assert.strictEqual(quick?.disabled, true);
		assert.strictEqual(quick?.disabledReason, 'No remote');
		assert.deepStrictEqual(changesSheetModel({ ...options, quick: () => undefined }).tiles?.map(tile => tile.id), ['review', 'more']);
	});

	test('a git step draws the Commit chip\'s icon for it', () => {
		assert.strictEqual(gitActionIcon('commit'), Codicon.gitCommit);
		assert.strictEqual(gitActionIcon('commitPush'), Codicon.cloudUpload);
		assert.strictEqual(gitActionIcon('pull'), Codicon.cloudDownload);
		assert.strictEqual(gitActionIcon('commitPushPr'), Codicon.gitPullRequestCreate);
		assert.strictEqual(gitActionIcon(undefined), Codicon.gitCommit);
	});

	test('a pull request not read yet shows its number', () => {
		const facts = pullRequestSheetFacts(42, undefined);
		assert.strictEqual(facts.hero, '#42');
		assert.ok(facts.caption);
		assert.strictEqual(facts.sections, undefined);
	});
});
