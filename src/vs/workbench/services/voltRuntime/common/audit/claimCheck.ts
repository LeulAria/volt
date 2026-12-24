/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { bareCommand, clipLine, ITurnCommand, ITurnEvidence, samePath, shellPieces } from './turnEvidence.js';

/**
 * Claim check. An agent's final answer makes claims ("tests pass", "committed", "updated
 * `cart.ts`"). Each one is matched against what the turn actually did: the command that proves it,
 * with its exit code, or nothing. "Tests pass" with no test run on record, or after a run that
 * failed, is the failure this exists to show.
 *
 * Pure, and deliberately one-sided: a sentence only counts as a claim when it plainly asserts that
 * something was done or passed. Plans, advice, negations and hedges are left alone, because a false
 * "no evidence" badge costs more trust than a missed claim.
 */

export type ClaimKind = 'test' | 'typecheck' | 'lint' | 'build' | 'commit' | 'push' | 'pullRequest' | 'install' | 'browser' | 'edit';

/**
 * - `proven`: the matching action ran and succeeded (for a check: after the turn's last edit).
 * - `failed`: it ran, and its last run failed.
 * - `stale`: it passed, but before a later edit, so it says nothing about the code as it is.
 * - `missing`: nothing in this turn did it.
 */
export type ClaimStatus = 'proven' | 'failed' | 'stale' | 'missing';

export interface IClaim {
	readonly kind: ClaimKind;
	/** The sentence that makes the claim, clipped. */
	readonly text: string;
	/** An `edit` claim's file, as the agent wrote it. */
	readonly subject?: string;
}

export interface IClaimVerdict extends IClaim {
	readonly status: ClaimStatus;
	/** The command that proves or disproves it. */
	readonly command?: string;
	/** The tool call the evidence came from, when it has an id. */
	readonly callId?: string;
	/** Why it has this status, in a few words. */
	readonly detail?: string;
}

export interface IClaimReport {
	readonly verdicts: readonly IClaimVerdict[];
	readonly proven: number;
	/** Claims the turn's record contradicts or does not back: failed, stale and missing. */
	readonly unbacked: number;
}

const MAX_CLAIMS = 10;
const MAX_EDIT_CLAIMS = 6;
const TEXT_CHARS = 140;
const COMMAND_CHARS = 100;

/** Kinds whose proof is a project check: an edit after the run makes it stale. */
const CHECK_KINDS: ReadonlySet<ClaimKind> = new Set<ClaimKind>(['test', 'typecheck', 'lint', 'build', 'browser']);

const PM = '(?:npm|pnpm|yarn|bun)';

/** How a command piece shows it is a check, a git action, an install. Tested on the piece without `sudo`, env and `npx`. */
const COMMAND_KINDS: readonly (readonly [ClaimKind, RegExp])[] = [
	['test', new RegExp(`^${PM}\\s+(?:run\\s+)?(?:test|t)\\b|^${PM}\\s+run\\s+[\\w:.-]*(?:test|spec|e2e)[\\w:.-]*|^(?:jest|vitest|mocha|ava|pytest|rspec|phpunit|ctest|tox|nox)\\b|^(?:playwright|cypress)\\s+(?:test|run)\\b|^go\\s+test\\b|^cargo\\s+(?:nextest|test)\\b|^(?:\\./)?(?:mvnw?|gradlew?)\\b.*\\b(?:test|verify|check)\\b|^dotnet\\s+test\\b|^python3?\\s+-m\\s+(?:pytest|unittest)\\b|^make\\s+(?:test|check)\\b|^(?:\\./)?scripts/test\\.sh\\b|^node\\s+--test\\b|^(?:swift|deno|bun|zig|mix|flutter|dart)\\s+test\\b|^xcodebuild\\b.*\\btest\\b|^rails\\s+test\\b|^bundle\\s+exec\\s+(?:rspec|rake\\s+test)\\b`, 'i')],
	['typecheck', new RegExp(`^(?:tsc|tsgo|vue-tsc|mypy|pyright)\\b|^flow\\s+check\\b|^cargo\\s+check\\b|^go\\s+vet\\b|^${PM}\\s+run\\s+[\\w:.-]*(?:typecheck|type-check|check-types|tsc|types)[\\w:.-]*`, 'i')],
	['lint', new RegExp(`^(?:eslint|ruff|rubocop|stylelint|golangci-lint|oxlint|flake8|pylint|shellcheck|ktlint|swiftlint)\\b|^biome\\s+(?:check|lint|ci)\\b|^prettier\\b.*--check\\b|^cargo\\s+clippy\\b|^${PM}\\s+run\\s+[\\w:.-]*lint[\\w:.-]*|^${PM}\\s+lint\\b|^make\\s+lint\\b`, 'i')],
	['build', new RegExp(`^${PM}\\s+run\\s+[\\w:.-]*(?:build|compile)[\\w:.-]*|^(?:yarn|pnpm|bun)\\s+build\\b|^(?:vite|next|nuxt|astro|rollup|tsup|turbo|ng|expo)\\s+(?:run\\s+)?build\\b|^(?:webpack|esbuild|gulp)\\b|^cargo\\s+build\\b|^go\\s+build\\b|^(?:\\./)?mvnw?\\b.*\\b(?:compile|package|install)\\b|^(?:\\./)?gradlew?\\b.*\\b(?:build|assemble\\w*)\\b|^dotnet\\s+build\\b|^make(?:\\s+(?:all|build))?\\s*$|^xcodebuild\\b|^swift\\s+build\\b|^docker\\s+(?:compose\\s+)?build\\b|^tsc\\s+(?:-b|--build)\\b`, 'i')],
	['commit', /^git\s+(?:-[cC]\s+\S+\s+)*commit\b/],
	['push', /^git\s+(?:-[cC]\s+\S+\s+)*push\b/],
	['pullRequest', /^gh\s+pr\s+create\b|^glab\s+mr\s+create\b/],
	['install', new RegExp(`^${PM}\\s+(?:install|i|add|ci)\\b|^pip3?\\s+install\\b|^cargo\\s+add\\b|^go\\s+get\\b|^brew\\s+install\\b|^bundle\\s+install\\b|^poetry\\s+(?:add|install)\\b|^uv\\s+(?:add|sync|pip\\s+install)\\b|^pod\\s+install\\b`, 'i')],
];

/** Tools that count as looking at the running app: Volt's browser and device tools, Playwright and Chrome MCP servers. */
const BROWSER_TOOL = /browser_|device_(?:snapshot|act|screenshot)|screenshot|playwright|puppeteer|chrome|window_capture|attach_proof/i;
const PULL_REQUEST_TOOL = /create_pull_request|pull_request_create|open_pr\b|pr_create/i;

/** The kinds of proof one command line gives: a test run that compiled also proves the build. */
export function commandProves(command: string): ClaimKind[] {
	const kinds = new Set<ClaimKind>();
	for (const piece of shellPieces(command)) {
		const bare = bareCommand(piece);
		for (const [kind, pattern] of COMMAND_KINDS) {
			if (pattern.test(bare)) {
				kinds.add(kind);
			}
		}
	}
	return [...kinds];
}

/** A sentence that says what was not done, what should be done, or what failed: never a claim. */
const NOT_A_CLAIM = /\b(?:not|never|unable|cannot|can't|couldn't|didn't|doesn't|don't|haven't|hasn't|wasn't|weren't|isn't|aren't|won't|wouldn't|should|would|will|shall|might|may|could|must|need(?:s|ed)? to|want(?:s|ed)? to|going to|about to|to verify|to confirm|you can|please|if you|once you|when you|before you|after you|let me|i'll|i will|recommend|suggest|todo|next steps?|remaining|left to|still need|fail(?:s|ed|ing|ure|ures)?|broken|pending|untested|unverified|skipp?ed|expected to|supposed to|make sure|ensure|try)\b|without\s+(?:running|testing|verifying|checking|building)|\?\s*$/i;

/** How a sentence asserts each kind. */
const CLAIM_PATTERNS: readonly (readonly [ClaimKind, RegExp])[] = [
	['test', /\b(?:tests?|specs?|test suite|suite)\b[^.;]*\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?)\b|\bpass(?:es|ed|ing)?\b[^.;]*\b(?:tests?|specs?)\b|\b\d+\s*(?:\/\s*\d+\s*)?(?:tests?\s+|specs?\s+)?pass(?:ed|ing)\b|\b(?:ran|re-?ran|executed)\s+(?:the\s+|all\s+|all the\s+)?(?:unit\s+|e2e\s+|integration\s+|full\s+)?(?:tests?|test suite)\b/i],
	['typecheck', /\btype[- ]?check(?:s|ed|ing)?\b[^.;]*\b(?:clean|pass(?:es|ed)?|green|succeed(?:s|ed)?|no errors)\b|\bno\s+(?:type|typescript|ts|typing)\s+errors\b|\b(?:tsc|tsgo|mypy|pyright)\b[^.;]*\b(?:clean|pass(?:es|ed)?|no errors|succeed(?:s|ed)?)\b|\btypes?\s+(?:are\s+)?(?:clean|check out)\b/i],
	['lint', /\blint(?:s|er|ing)?\b[^.;]*\b(?:clean|pass(?:es|ed)?|green|no (?:errors|warnings|issues|problems))\b|\bno\s+lint(?:er|ing)?\s+(?:errors|warnings|issues|problems)\b|\beslint\b[^.;]*\b(?:clean|pass(?:es|ed)?|no (?:errors|warnings))\b/i],
	['build', /\bbuild\b[^.;]*\b(?:pass(?:es|ed)?|succeed(?:s|ed)?|success(?:ful(?:ly)?)?|green|clean|completes?d?)\b|\bbuil(?:ds|t)\s+(?:cleanly|successfully|fine|without errors)\b|\bcompil(?:es|ed)\s+(?:cleanly|successfully|fine|without errors)\b|\b(?:it|code|project|everything|app)\s+compiles\b/i],
	['commit', /\b(?:i(?:'ve| have)?\s+)?commit+ed\b|\b(?:created|made|added)\s+(?:a|the|one|two|three|\d+)\s+(?:new\s+|separate\s+)?commits?\b/i],
	['push', /\bpushed\b(?!\s+back)/i],
	['pullRequest', /\b(?:opened|created|raised|submitted|filed)\s+(?:a\s+|the\s+)?(?:draft\s+)?(?:pull request|pr|merge request)\b|\b(?:pull request|pr)\s+(?:#\d+\s+)?(?:is\s+)?(?:open|opened|created|up|raised)\b/i],
	['install', /\binstalled\s+(?:the\s+|all\s+|new\s+|its\s+)?(?:dependenc(?:y|ies)|packages?|modules?|`[^`]+`)/i],
	['browser', /\b(?:verified|checked|confirmed|tested|looked at|viewed)\b[^.;]*\b(?:in the browser|in a browser|on screen|visually|screenshot|in the simulator|on the device|in the preview)\b/i],
];

const EDIT_VERB = /\b(?:updated|edited|modified|changed|fixed|added|created|deleted|removed|renamed|rewrote|refactored|wrote|patched|moved)\b/i;
/** A file named in backticks: a path-like token ending in an extension. */
const BACKTICK_FILE = /`([A-Za-z0-9_@~./\\[\]()-]*[A-Za-z0-9_\])-]\.[A-Za-z][A-Za-z0-9]{0,7})(?::\d+(?:-\d+)?)?`/g;

/** The answer's sentences, without code fences, tables' rule lines and list markers. */
function sentences(text: string): string[] {
	const prose = text.replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '');
	const out: string[] = [];
	for (const line of prose.split('\n')) {
		const clean = line.replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/, '').replace(/\*\*|__/g, '').trim();
		if (!clean) {
			continue;
		}
		// A period inside backticks (`cart.ts`) or a version number does not end a sentence.
		for (const sentence of clean.split(/(?<=[.!?])\s+(?=[A-Z`"'(\d])/)) {
			if (sentence.trim()) {
				out.push(sentence.trim());
			}
		}
	}
	return out;
}

/** The claims a final answer makes: at most one per kind, and one per file it says it changed. */
export function extractClaims(text: string): IClaim[] {
	const claims: IClaim[] = [];
	const seen = new Set<ClaimKind>();
	const files = new Set<string>();
	for (const sentence of sentences(text)) {
		if (sentence.length > 400 || NOT_A_CLAIM.test(sentence)) {
			continue;
		}
		for (const [kind, pattern] of CLAIM_PATTERNS) {
			if (!seen.has(kind) && pattern.test(sentence)) {
				seen.add(kind);
				claims.push({ kind, text: clipLine(sentence, TEXT_CHARS) });
			}
		}
		if (EDIT_VERB.test(sentence)) {
			for (const match of sentence.matchAll(BACKTICK_FILE)) {
				const subject = match[1];
				if (files.size < MAX_EDIT_CLAIMS && !files.has(subject) && !/^\d+(?:\.\d+)+$/.test(subject)) {
					files.add(subject);
					claims.push({ kind: 'edit', text: clipLine(sentence, TEXT_CHARS), subject });
				}
			}
		}
	}
	return claims.slice(0, MAX_CLAIMS);
}

/** Output that says a run failed, for agents that do not report an exit code. */
const FAILURE_OUTPUT = /\b[1-9]\d*\s+(?:failed|failing|errors?)\b|\bFAIL(?:ED|URE)?\b|error TS\d+|npm ERR!|Traceback \(most recent call last\)|\bpanic:|BUILD FAILED|\bfatal:|command not found|\bError: /;

function commandFailed(command: ITurnCommand): boolean {
	if (command.exitCode !== undefined) {
		return command.exitCode !== 0;
	}
	return FAILURE_OUTPUT.test(command.output ?? '');
}

function exitDetail(command: ITurnCommand): string {
	return command.exitCode !== undefined ? `exit ${command.exitCode}` : 'no exit code reported';
}

/** Kinds a claim accepts as proof: "it compiles" is also shown by a type check or a test run that built it. */
function accepted(kind: ClaimKind): readonly ClaimKind[] {
	return kind === 'build' ? ['build', 'typecheck', 'test'] : [kind];
}

/** Each claim of the turn's final answer with what the turn's record says about it. */
export function checkClaims(evidence: ITurnEvidence): IClaimReport {
	const claims = extractClaims(evidence.finalText);
	const proofs = evidence.commands.map(command => ({ command, kinds: commandProves(command.command) }));
	const lastEdit = evidence.files.reduce((last, file) => Math.max(last, file.order), -1);

	const verdicts = claims.map((claim): IClaimVerdict => {
		if (claim.kind === 'edit') {
			const subject = claim.subject ?? '';
			const file = evidence.files.find(candidate => samePath(candidate.path, subject));
			if (file) {
				return { ...claim, status: 'proven', ...(file.callId ? { callId: file.callId } : {}), detail: `${file.verb} in this turn` };
			}
			const base = subject.split(/[\\/]/).pop() ?? subject;
			const by = evidence.commands.find(command => command.command.includes(base) && !commandFailed(command));
			if (by) {
				return { ...claim, status: 'proven', command: clipLine(by.command, COMMAND_CHARS), ...(by.callId ? { callId: by.callId } : {}), detail: 'changed by a command' };
			}
			return { ...claim, status: 'missing', detail: 'No edit to this file in this turn' };
		}

		const kinds = accepted(claim.kind);
		const runs = proofs.filter(proof => proof.kinds.some(kind => kinds.includes(kind))).map(proof => proof.command);
		if (claim.kind === 'browser' || claim.kind === 'pullRequest') {
			const pattern = claim.kind === 'browser' ? BROWSER_TOOL : PULL_REQUEST_TOOL;
			const tool = evidence.tools.filter(candidate => pattern.test(candidate.name) && candidate.ok).pop();
			if (tool && !runs.length) {
				const stale = CHECK_KINDS.has(claim.kind) && tool.order < lastEdit;
				return { ...claim, status: stale ? 'stale' : 'proven', ...(tool.callId ? { callId: tool.callId } : {}), detail: stale ? 'Looked before the last edit' : tool.name };
			}
		}
		const last = runs.at(-1);
		if (!last) {
			return { ...claim, status: 'missing', detail: 'Nothing in this turn ran it' };
		}
		const base = { ...claim, command: clipLine(last.command, COMMAND_CHARS), ...(last.callId ? { callId: last.callId } : {}) };
		if (last.running) {
			return { ...base, status: 'missing', detail: 'Still running when the turn ended' };
		}
		if (commandFailed(last)) {
			return { ...base, status: 'failed', detail: exitDetail(last) };
		}
		if (CHECK_KINDS.has(claim.kind) && last.order < lastEdit) {
			return { ...base, status: 'stale', detail: 'Ran before the last edit' };
		}
		return { ...base, status: 'proven', detail: exitDetail(last) };
	});

	const proven = verdicts.filter(verdict => verdict.status === 'proven').length;
	return { verdicts, proven, unbacked: verdicts.length - proven };
}
