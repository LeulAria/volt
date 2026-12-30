/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ICouncilSeatHealth } from './orchestra.js';

/**
 * What a lead needs to choose a model for a subagent or a handoff, beyond the names: how large each
 * model is, which providers cannot take work right now, and which model gives an independent review.
 * A lead used to get the list alone (`list_models`), so it kept every part on its own model or
 * picked by name recognition, and started work on providers that had just run out of quota.
 *
 * Everything here is derived from what Volt already holds (the catalog and the orchestration's own
 * history): no model call, and no table of model names to keep current.
 */

/** A provider's largest model, or its smallest. Most models are neither. */
export type ModelTier = 'deep' | 'fast';

export interface IRoutingModel {
	readonly ref: string;
	readonly id: string;
	readonly label: string;
	readonly qualifier?: string;
	readonly kind: 'model' | 'agent';
	readonly providerId: string;
}

export interface IRoutingOptions<T extends IRoutingModel> {
	/** Providers that are one vendor (`providerFamily`): Codex and an OpenAI key are the same view. */
	readonly family: (providerId: string) => string;
	/** What Volt last saw of the model's provider (`councilSeatHealth`). */
	readonly health?: (item: T) => ICouncilSeatHealth | undefined;
	/** False for a model this chat may not start (a weaker sandbox than the chat's). */
	readonly canRun?: (item: T) => boolean;
}

// Checked before DEEP: "flash-thinking" and "o3-mini-high" are small models.
const FAST_WORDS = /\b(?:haiku|mini|nano|flash|lite|small|tiny|fast|instant|spark)\b/;
const DEEP_WORDS = /\b(?:opus|fable|mythos|pro|ultra|max|heavy|thinking|reasoner|deep)\b/;

/**
 * The model's size as its name says it ("Haiku 4.5", "gpt-5-mini", "Gemini 2.5 Pro"). Providers
 * name their line-up this way, so the words hold for models released after this was written; a
 * name that says nothing gets no tier and nothing is claimed about it.
 */
export function modelTier(item: Pick<IRoutingModel, 'id' | 'label' | 'qualifier'>): ModelTier | undefined {
	const name = `${item.id} ${item.label} ${item.qualifier ?? ''}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
	return FAST_WORDS.test(name) ? 'fast' : DEEP_WORDS.test(name) ? 'deep' : undefined;
}

/** Why work should not start on the model now, or undefined when nothing speaks against it. */
export function modelUnavailable(health: ICouncilSeatHealth | undefined): string | undefined {
	return health?.limited ? 'out of quota' : health?.cannotStart ? 'could not start in this sandbox' : undefined;
}

/** The marks `list_models` shows after a model: its tier, then what Volt saw of its provider. */
export function modelMarks(item: IRoutingModel, health: ICouncilSeatHealth | undefined): string[] {
	const tier = modelTier(item);
	const unavailable = modelUnavailable(health);
	return [
		...(tier ? [tier] : []),
		...(unavailable ? [`${unavailable}: do not start work on it now`] : health?.unverified ? ['sign-in not confirmed'] : []),
	];
}

/**
 * Models that give a second opinion on work done by `authors` (provider ids): another vendor, able
 * to take work now, not a provider's smallest model. One per vendor; those Volt saw finish a run
 * come first, then harnesses (they read the code) before plain models, then the larger model.
 * Judges rate their own vendor's answers higher (VOLT-ORCHESTRATION-RESEARCH.md section 9), so a review on
 * the author's model is the weakest one available.
 */
export function independentReviewers<T extends IRoutingModel>(items: readonly T[], authors: readonly (string | undefined)[], options: IRoutingOptions<T>, max = 2): T[] {
	const taken = new Set(authors.filter((provider): provider is string => !!provider).map(options.family));
	const seen = (item: T) => {
		const health = options.health?.(item);
		return health?.okAt !== undefined && (health.failedAt === undefined || health.okAt > health.failedAt) ? 0 : health?.failedAt !== undefined || health?.unverified ? 2 : 1;
	};
	const ranked = items
		.map((item, index) => ({ item, index }))
		.filter(({ item }) => !taken.has(options.family(item.providerId))
			&& modelTier(item) !== 'fast'
			&& !modelUnavailable(options.health?.(item))
			&& (options.canRun?.(item) ?? true))
		.sort((a, b) => seen(a.item) - seen(b.item)
			|| (a.item.kind === 'agent' ? 0 : 1) - (b.item.kind === 'agent' ? 0 : 1)
			|| (modelTier(a.item) === 'deep' ? 0 : 1) - (modelTier(b.item) === 'deep' ? 0 : 1)
			|| a.index - b.index)
		.map(entry => entry.item);
	const picked: T[] = [];
	for (const item of ranked) {
		if (picked.length < max && !picked.some(other => options.family(other.providerId) === options.family(item.providerId))) {
			picked.push(item);
		}
	}
	return picked;
}

/**
 * The reviewer `model: "auto"` gets when the user set no model for reviews: an independent one that
 * Volt has seen finish a run on this machine (so signed in and working), or undefined to stay on
 * the caller's model. Never a provider Volt has not seen work: a review that fails to start costs
 * more than one on the same model.
 */
export function autoReviewer<T extends IRoutingModel>(items: readonly T[], authors: readonly (string | undefined)[], options: IRoutingOptions<T>): T | undefined {
	return independentReviewers(items, authors, options, 4).find(item => {
		const health = options.health?.(item);
		return health?.okAt !== undefined && !health.unverified && (health.failedAt === undefined || health.okAt > health.failedAt);
	});
}

function quoted(items: readonly IRoutingModel[]): string {
	return items.map(item => `"${item.label}"`).join(' or ');
}

/**
 * How to choose among the listed models, for `list_models`: what the tiers are for, who reviews
 * this chat's work, where not to start work, and what a fallback buys. Lines appear only when the
 * catalog gives them something to say.
 */
export function routingGuide<T extends IRoutingModel>(items: readonly T[], current: T | undefined, options: IRoutingOptions<T>): string[] {
	const lines: string[] = [];
	const tiers = new Set(items.map(modelTier));
	if (tiers.has('deep') || tiers.has('fast')) {
		lines.push([
			'- Size, read from the model\'s name:',
			...(tiers.has('deep') ? ['"deep" is a provider\'s largest model (a design decision, a hard bug, a risky refactor, the final check);'] : []),
			...(tiers.has('fast') ? ['"fast" its smallest (searches, mechanical edits over many files, running checks);'] : []),
			'unmarked models suit everyday implementation. Give each part the smallest model that will get it right.',
		].join(' '));
	}
	const reviewers = current ? independentReviewers(items, [current.providerId], options) : [];
	if (reviewers.length) {
		lines.push(`- A review or second opinion on work done in this chat: ${quoted(reviewers)}, a different provider than the one that wrote it. A model reviewing its own provider's work rates it too well.`);
	}
	const families = new Set(items.filter(item => !modelUnavailable(options.health?.(item))).map(item => options.family(item.providerId)));
	if (families.size > 1) {
		lines.push('- A long task: name a model of another provider in `fallback_models`, so a usage limit moves the task instead of ending it.');
	}
	return lines.length ? ['Choosing:', ...lines] : [];
}

/**
 * The sentence a multitask lead gets with the model names (`buildAcpLead`): which are large, which
 * small, and who reviews. Undefined when the names say nothing and one vendor is connected.
 */
export function taskModelGuide<T extends IRoutingModel>(items: readonly T[], current: T | undefined, options: IRoutingOptions<T>): string | undefined {
	const labels = (tier: ModelTier) => [...new Set(items.filter(item => modelTier(item) === tier).map(item => item.label))].slice(0, 6);
	const deep = labels('deep');
	const fast = labels('fast');
	const reviewers = current ? independentReviewers(items, [current.providerId], options) : [];
	const parts = [
		...(deep.length ? [`largest (a design decision, a hard bug, the final check): ${deep.join(', ')}`] : []),
		...(fast.length ? [`smallest (searches, mechanical edits, running checks): ${fast.join(', ')}`] : []),
		...(reviewers.length ? [`a review of your own work goes to another provider (${quoted(reviewers)})`] : []),
	];
	return parts.length ? `Choose per part, the smallest model that will get it right: ${parts.join('; ')}.` : undefined;
}

/**
 * The note for a review that runs on the vendor that wrote the work, when another could take it.
 * Advice in the call's result, like the other brief notes: the review still runs.
 */
export function reviewIndependenceNote<T extends IRoutingModel>(items: readonly T[], reviewer: string | undefined, authors: readonly (string | undefined)[], options: IRoutingOptions<T>): string | undefined {
	const wrote = new Set(authors.filter((provider): provider is string => !!provider).map(options.family));
	if (!reviewer || !wrote.has(options.family(reviewer))) {
		return undefined;
	}
	const others = independentReviewers(items, [...authors, reviewer], options);
	return others.length
		? `this review runs on the provider that wrote the work, which rates its own work too well: for a check that must hold, run it on ${quoted(others)}.`
		: undefined;
}

/** A handoff brief shorter than this is checked for what the next model cannot work without. */
const HANDOFF_THIN_WORDS = 40;

/**
 * What a handoff brief leaves out. The next model gets the brief and a condensed conversation, not
 * the reasoning behind it, so a brief of a line or two sends it over the same ground again.
 */
export function handoffBriefNotes(brief: string): string[] {
	const words = brief.trim().split(/\s+/).filter(Boolean).length;
	if (!words) {
		return ['there is no brief, so the next model starts from the condensed conversation alone: call handoff again with the goal, what is done, what is left, how to check it, and what not to redo.'];
	}
	if (words >= HANDOFF_THIN_WORDS) {
		return [];
	}
	const missing = [
		...(/\b(?:done|finished|completed|already|so far|implemented|fixed|changed|wrote)\b/i.test(brief) ? [] : ['what is already done']),
		...(/\b(?:left|remaining|next|still|todo|to do|then|needs?)\b/i.test(brief) ? [] : ['what is left']),
		...(/\b(?:test|check|verify|run|passes|build|compile)\w*\b/i.test(brief) ? [] : ['how to check the result']),
	];
	return missing.length ? [`the brief is ${words} words and does not say ${missing.join(', ').replace(/, ([^,]*)$/, ' or $1')}: call handoff again with a fuller brief (it replaces this one), or the next model goes over the same ground.`] : [];
}
