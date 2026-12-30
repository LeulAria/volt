/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Which instance type suits a task, from the words of its prompt. Pure: no AWS, no clock.

import type { CloudInstanceCategory, ICloudInstanceType, ICloudRecommendation } from './voltCloud.js';

/** What Volt launches when the prompt says nothing about size. */
export const DEFAULT_INSTANCE_TYPE = 't4g.large';

interface ISignal {
	readonly id: string;
	/** How the reason names it ("browser tests"). */
	readonly label: string;
	readonly pattern: RegExp;
}

// Whole words, any case. `c++` and `fine-tun…` are not words to \b, so they carry their own edges.
const SIGNALS: readonly ISignal[] = [
	{ id: 'gpu', label: 'GPU work', pattern: /\b(train|training|cuda|gpus?|pytorch|llm fine-?tun\w*|fine-?tun\w*)\b/i },
	{ id: 'build', label: 'heavy builds', pattern: /\b(compil\w*|rust|cargo|webpack|monorepo|android|gradle)\b|(^|[^\w])c\+\+/i },
	{ id: 'docker', label: 'containers', pattern: /\b(docker|containers?|compose|kubernetes)\b/i },
	{ id: 'browser', label: 'browser tests', pattern: /\b(browsers?|playwright|puppeteer|selenium|e2e|chrome|cypress)\b/i },
	{ id: 'database', label: 'a database', pattern: /\b(postgres|postgresql|mysql|redis|databases?|elasticsearch)\b/i },
	{ id: 'simple', label: 'static web app', pattern: /\b(html|todo|static|landing|scripts?|simple|small)\b/i },
	{ id: 'x86', label: 'x86', pattern: /\b(x86|x86_64|amd64|intel|windows|wine)\b/i },
];

/** "build" alone is how people say "make"; it means a heavy build only when nothing says the task is small. */
const BUILD_VERB = /\b(build|builds|building)\b/i;

interface INeeds {
	vcpus: number;
	memoryGiB: number;
	category?: CloudInstanceCategory;
	arch?: 'x86_64';
}

/** The tags a prompt carries, in a fixed order. */
export function promptSignals(prompt: string): string[] {
	const found = SIGNALS.filter(signal => signal.pattern.test(prompt)).map(signal => signal.id);
	if (!found.includes('build') && !found.includes('simple') && BUILD_VERB.test(prompt)) {
		found.splice(found.includes('gpu') ? 1 : 0, 0, 'build');
	}
	return found;
}

function needsOf(signals: readonly string[]): INeeds {
	const has = (id: string) => signals.includes(id);
	// The default is t4g.large's size; a task that says it is small may go one size down.
	const needs: INeeds = has('simple') ? { vcpus: 2, memoryGiB: 4 } : { vcpus: 2, memoryGiB: 8 };
	if (has('browser')) {
		needs.memoryGiB = Math.max(needs.memoryGiB, 8);
	}
	if (has('build')) {
		needs.vcpus = Math.max(needs.vcpus, 4);
		needs.memoryGiB = Math.max(needs.memoryGiB, 8);
		needs.category = 'compute';
	}
	if (has('database')) {
		needs.memoryGiB = Math.max(needs.memoryGiB, 16);
		needs.category = 'memory';
	}
	if (has('docker')) {
		// Containers on top of something that already wants memory: one step up.
		needs.memoryGiB = has('browser') || has('build') || has('database') ? Math.max(16, needs.memoryGiB) : Math.max(8, needs.memoryGiB);
	}
	if (has('gpu')) {
		needs.vcpus = Math.max(needs.vcpus, 4);
		needs.memoryGiB = Math.max(needs.memoryGiB, 8);
		needs.category = 'gpu';
	}
	if (has('x86')) {
		needs.arch = 'x86_64';
	}
	return needs;
}

/** Cheapest first; without a price, smallest first. */
function cost(type: ICloudInstanceType): number {
	return type.pricePerHour ?? (type.vcpus * 0.02 + type.memoryGiB * 0.005 + (type.category === 'gpu' ? 1 : 0) + (type.arch === 'arm64' ? 0 : 0.001));
}

function cheapest(types: readonly ICloudInstanceType[]): ICloudInstanceType | undefined {
	return [...types].sort((a, b) => cost(a) - cost(b) || a.vcpus - b.vcpus || a.memoryGiB - b.memoryGiB || a.type.localeCompare(b.type))[0];
}

/** How far a type is from a wanted size, in doublings. */
function distance(type: ICloudInstanceType, needs: INeeds): number {
	return Math.abs(Math.log2(type.vcpus / needs.vcpus)) + Math.abs(Math.log2(type.memoryGiB / needs.memoryGiB));
}

function pick(types: readonly ICloudInstanceType[], needs: INeeds): ICloudInstanceType | undefined {
	// A GPU is never picked by accident: it costs ten times the rest.
	const pool = needs.category === 'gpu' ? types : types.filter(type => type.category !== 'gpu');
	const archPools = needs.arch
		? [pool.filter(type => type.arch === needs.arch)]
		: [pool.filter(type => type.arch === 'arm64'), pool];
	for (const candidates of archPools) {
		const fits = candidates.filter(type => type.vcpus >= needs.vcpus && type.memoryGiB >= needs.memoryGiB);
		const inCategory = needs.category ? fits.filter(type => type.category === needs.category) : [];
		const best = cheapest(inCategory.length ? inCategory : needs.category === 'gpu' ? [] : fits);
		if (best) {
			return best;
		}
	}
	// Nothing is big enough (or nothing has the architecture or a GPU): the closest size there is.
	const rest = (needs.arch ? types.filter(type => type.arch === needs.arch) : []).length ? types.filter(type => type.arch === needs.arch) : types;
	const wanted = needs.category === 'gpu' && rest.some(type => type.category === 'gpu') ? rest.filter(type => type.category === 'gpu') : rest;
	return [...wanted].sort((a, b) => distance(a, needs) - distance(b, needs) || cost(a) - cost(b))[0];
}

function formatGiB(memoryGiB: number): string {
	return `${Number.isInteger(memoryGiB) ? memoryGiB : memoryGiB.toFixed(1)} GiB`;
}

function describe(signals: readonly string[], type: ICloudInstanceType): string {
	const labels = SIGNALS.filter(signal => signals.includes(signal.id) && signal.id !== 'x86').map(signal => signal.label);
	// "Static web app with browser tests", "Heavy builds, containers and a database".
	const simple = labels.indexOf('static web app');
	let what: string;
	if (!labels.length) {
		what = 'General development';
	} else if (simple !== -1 && labels.length > 1) {
		const others = labels.filter((_, index) => index !== simple);
		what = `Static web app with ${others.length > 1 ? `${others.slice(0, -1).join(', ')} and ${others[others.length - 1]}` : others[0]}`;
	} else {
		what = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels[0];
	}
	what = what.charAt(0).toUpperCase() + what.slice(1);
	const size = [`${type.vcpus} vCPU`, formatGiB(type.memoryGiB)];
	if (type.gpu) {
		size.push(type.gpu);
	}
	if (signals.includes('x86')) {
		size.push('x86');
	}
	if (type.pricePerHour !== undefined) {
		size.push(`about $${type.pricePerHour.toFixed(2)}/h`);
	}
	return `${what}: ${size.join(', ')}`;
}

/**
 * The type to offer first for a prompt. Prefers arm64 (cheaper for the same size) unless the prompt
 * needs x86. Always one of `types`; with an empty list, the default's name and a reason that says so.
 */
export function recommendInstance(prompt: string, types: readonly ICloudInstanceType[]): ICloudRecommendation {
	const signals = promptSignals(prompt);
	if (!types.length) {
		return { type: DEFAULT_INSTANCE_TYPE, reason: 'The instance list is not loaded yet', signals };
	}
	if (!signals.length) {
		const fallback = types.find(type => type.type === DEFAULT_INSTANCE_TYPE);
		if (fallback) {
			return { type: fallback.type, reason: describe(signals, fallback), signals };
		}
	}
	const best = pick(types, needsOf(signals)) ?? types[0];
	return { type: best.type, reason: describe(signals, best), signals };
}
