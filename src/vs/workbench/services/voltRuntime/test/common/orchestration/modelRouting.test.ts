/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { autoReviewer, handoffBriefNotes, independentReviewers, IRoutingModel, IRoutingOptions, modelMarks, modelTier, reviewIndependenceNote, routingGuide, taskModelGuide } from '../../../common/orchestration/modelRouting.js';
import type { ICouncilSeatHealth } from '../../../common/orchestration/orchestra.js';

function model(providerId: string, id: string, label: string, kind: 'model' | 'agent' = 'agent'): IRoutingModel {
	return { ref: `${providerId}:${id}`, id, label, kind, providerId };
}

const FAMILIES: Record<string, string> = { 'claude-code': 'claude', anthropic: 'claude', codex: 'codex', openai: 'codex' };
const family = (providerId: string) => FAMILIES[providerId] ?? providerId;

const OPUS = model('claude-code', 'claude-opus-5-5', 'Opus 5.5');
const SONNET = model('claude-code', 'claude-sonnet-5-5', 'Sonnet 5.5');
const HAIKU = model('claude-code', 'claude-haiku-5-5', 'Haiku 5.5');
const CODEX = model('codex', 'gpt-6-codex', 'GPT-6 Codex');
const CODEX_MINI = model('codex', 'gpt-6-codex-mini', 'GPT-6 Codex Mini');
const OPENAI_API = model('openai', 'gpt-6', 'GPT-6', 'model');
const GEMINI = model('gemini', 'gemini-3-pro', 'Gemini 3 Pro');
const ALL = [OPUS, SONNET, HAIKU, CODEX, CODEX_MINI, OPENAI_API, GEMINI];

function options(health: Record<string, ICouncilSeatHealth> = {}, blocked: readonly string[] = []): IRoutingOptions<IRoutingModel> {
	return { family, health: item => health[item.providerId], canRun: item => !blocked.includes(item.providerId) };
}

suite('modelRouting', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads a model\'s size from its name, the small words first', () => {
		assert.strictEqual(modelTier(OPUS), 'deep');
		assert.strictEqual(modelTier(GEMINI), 'deep');
		assert.strictEqual(modelTier(HAIKU), 'fast');
		assert.strictEqual(modelTier(CODEX_MINI), 'fast');
		assert.strictEqual(modelTier(model('gemini', 'gemini-3-flash-thinking', 'Gemini 3 Flash Thinking')), 'fast');
		assert.strictEqual(modelTier(SONNET), undefined);
		assert.strictEqual(modelTier(CODEX), undefined);
		// "pro" inside a word is not a tier.
		assert.strictEqual(modelTier(model('x', 'prose-1', 'Prose 1')), undefined);
	});

	test('marks the tier and a provider that cannot take work', () => {
		assert.deepStrictEqual(modelMarks(OPUS, undefined), ['deep']);
		assert.deepStrictEqual(modelMarks(CODEX, { limited: true }), ['out of quota: do not start work on it now']);
		assert.deepStrictEqual(modelMarks(HAIKU, { unverified: true }), ['fast', 'sign-in not confirmed']);
		assert.deepStrictEqual(modelMarks(SONNET, { okAt: 1 }), []);
	});

	test('an independent reviewer is another vendor, usable, not the smallest model, one per vendor', () => {
		assert.deepStrictEqual(independentReviewers(ALL, ['claude-code'], options()).map(item => item.label), ['Gemini 3 Pro', 'GPT-6 Codex']);
		// The API key of the author's vendor is the same view.
		assert.deepStrictEqual(independentReviewers(ALL, ['codex'], options(), 4).map(item => item.label), ['Opus 5.5', 'Gemini 3 Pro']);
		// Out of quota and blocked by the sandbox are left out; a provider seen working comes first.
		assert.deepStrictEqual(independentReviewers(ALL, ['claude-code'], options({ gemini: { limited: true }, codex: { okAt: 5 } })).map(item => item.label), ['GPT-6 Codex']);
		assert.deepStrictEqual(independentReviewers(ALL, ['claude-code'], options({}, ['gemini', 'codex', 'openai'])), []);
		assert.deepStrictEqual(independentReviewers([OPUS, SONNET], ['claude-code'], options()), []);
	});

	test('auto picks a reviewer only among providers seen finishing a run', () => {
		assert.strictEqual(autoReviewer(ALL, ['claude-code'], options()), undefined);
		assert.strictEqual(autoReviewer(ALL, ['claude-code'], options({ codex: { okAt: 5 } }))?.label, 'GPT-6 Codex');
		assert.strictEqual(autoReviewer(ALL, ['claude-code'], options({ codex: { okAt: 5, failedAt: 9 } })), undefined);
		assert.strictEqual(autoReviewer(ALL, ['claude-code'], options({ codex: { okAt: 5, unverified: true } })), undefined);
	});

	test('the guide says what the catalog supports and nothing else', () => {
		const guide = routingGuide(ALL, OPUS, options({ codex: { okAt: 5 } })).join('\n');
		assert.ok(guide.startsWith('Choosing:'));
		assert.ok(guide.includes('"deep"') && guide.includes('"fast"'));
		assert.ok(guide.includes('"GPT-6 Codex" or "Gemini 3 Pro"'), guide);
		assert.ok(guide.includes('fallback_models'));
		assert.deepStrictEqual(routingGuide([SONNET], SONNET, options()), []);
		// One vendor: tiers only.
		const single = routingGuide([OPUS, HAIKU], OPUS, options()).join('\n');
		assert.ok(!single.includes('second opinion') && !single.includes('fallback_models'));
	});

	test('the multitask sentence names the large and small models and the reviewer', () => {
		const guide = taskModelGuide(ALL, OPUS, { family });
		assert.ok(guide?.includes('Opus 5.5, Gemini 3 Pro'), guide);
		assert.ok(guide?.includes('Haiku 5.5, GPT-6 Codex Mini'), guide);
		assert.ok(guide?.includes('another provider'), guide);
		assert.strictEqual(taskModelGuide([SONNET], SONNET, { family }), undefined);
	});

	test('a review on the author\'s vendor is noted when another vendor could take it', () => {
		assert.ok(reviewIndependenceNote(ALL, 'claude-code', ['claude-code'], options())?.includes('"Gemini 3 Pro" or "GPT-6 Codex"'));
		assert.ok(reviewIndependenceNote(ALL, 'anthropic', ['claude-code'], options()));
		assert.strictEqual(reviewIndependenceNote(ALL, 'codex', ['claude-code'], options()), undefined);
		assert.strictEqual(reviewIndependenceNote([OPUS, SONNET], 'claude-code', ['claude-code'], options()), undefined);
		assert.strictEqual(reviewIndependenceNote(ALL, undefined, ['claude-code'], options()), undefined);
	});

	test('a thin handoff brief is told what it leaves out', () => {
		assert.ok(handoffBriefNotes('')[0].includes('no brief'));
		const thin = handoffBriefNotes('Continue the refactor of the parser.');
		assert.strictEqual(thin.length, 1);
		assert.ok(thin[0].includes('what is already done, what is left or how to check the result'), thin[0]);
		assert.deepStrictEqual(handoffBriefNotes('Parser split is done and committed. Left: move the lexer tests, then run npm test until it passes.'), []);
		assert.deepStrictEqual(handoffBriefNotes(Array.from({ length: 50 }, () => 'word').join(' ')), []);
	});
});
