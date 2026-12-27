/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The pull request view's AI Summary tab and its Deep Dive chat: the prompt that asks a model for
 * one line per changed file, the parser of its answer, and what the Deep Dive chat is told about
 * the pull request it reviews.
 */

export interface IPrSummaryFile {
	readonly path: string;
	readonly previousPath?: string;
	readonly change: string;
	readonly additions: number;
	readonly deletions: number;
	readonly patch?: string;
}

export interface IPrSummaryMeta {
	readonly repo: string;
	readonly number: number;
	readonly title: string;
	readonly body: string;
	readonly base: string;
	readonly head: string;
}

/** How much a reviewer should look at a file: `high` changes behaviour others depend on. */
export type PrSummaryAttention = 'low' | 'medium' | 'high';

export interface IPrFileSummary {
	readonly path: string;
	readonly summary: string;
	readonly attention: PrSummaryAttention;
}

export interface IPrSummary {
	/** Two or three sentences on the pull request as a whole. */
	readonly overview: string;
	readonly files: readonly IPrFileSummary[];
}

/** Files asked about in one request; a larger pull request is split. */
export const PR_SUMMARY_FILES_PER_REQUEST = 24;
const PATCH_CHARS_PER_FILE = 3_500;
const PATCH_CHARS_PER_REQUEST = 60_000;
const BODY_CHARS = 1_500;

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]` : text;
}

/** `files` in groups of {@link PR_SUMMARY_FILES_PER_REQUEST}. */
export function prSummaryBatches<T>(files: readonly T[]): T[][] {
	const batches: T[][] = [];
	for (let i = 0; i < files.length; i += PR_SUMMARY_FILES_PER_REQUEST) {
		batches.push(files.slice(i, i + PR_SUMMARY_FILES_PER_REQUEST));
	}
	return batches;
}

/** Who the model is while it summarizes: without one, a one-shot run answers as a chat title writer. */
export const PR_SUMMARY_SYSTEM_PROMPT = 'You summarize code changes for a reviewer. You have no tools. Answer with the JSON you are asked for and nothing else: no preface, no code fence.';

/** The name of the review skill a summary follows unless the user picks another. */
export const PR_REVIEW_SKILL_NAME = 'volt-review-skill';

/**
 * Volt's review skill: how a summary reads. Short on purpose; the user can pick another skill, or
 * make their own from this one.
 */
export const PR_REVIEW_SKILL_BODY = [
	'# Volt review summary',
	'',
	'Write for a reviewer who has not opened the diff.',
	'',
	'- One sentence per file, 22 words at most. Say what the code does now and why it matters, not which lines moved.',
	'- Keep the context a reviewer needs: the behaviour before and after, who depends on it, what it could break.',
	'- Name the risk when there is one (a changed default, a dropped check, a new failure path). Never invent one.',
	'- Plain words, present tense. No file names, no "this file", no filler, no trailing period.',
	'- Tests: say what they prove. Docs and config: say what a user or a deployment sees differently.',
	'- Overview: two or three sentences on the whole change, ending with the one thing to check first.',
].join('\n');

/** A new skill file made from Volt's review skill. */
export function prReviewSkillFile(name: string): string {
	return [
		'---',
		`name: ${name}`,
		'description: How Volt summarizes a pull request: one clear line per changed file.',
		'---',
		'',
		PR_REVIEW_SKILL_BODY,
		'',
	].join('\n');
}

/** A skill file's instructions: its text without the front matter, clipped. */
export function prSkillInstructions(file: string): string {
	const body = file.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
	return clip(body, 6_000);
}

/** Asks for the overview and one line per file of `files` (one batch of the pull request's), written as `skill` says. */
export function buildPrSummaryPrompt(meta: IPrSummaryMeta, files: readonly IPrSummaryFile[], totalFiles: number, skill: string = PR_REVIEW_SKILL_BODY): string {
	const perFile = Math.max(600, Math.min(PATCH_CHARS_PER_FILE, Math.floor(PATCH_CHARS_PER_REQUEST / Math.max(1, files.length))));
	const blocks = files.map(file => {
		const head = `### ${file.path} (${file.change}${file.previousPath ? `, was ${file.previousPath}` : ''}, +${file.additions} -${file.deletions})`;
		return `${head}\n${file.patch ? clip(file.patch, perFile) : '[no text diff: binary or too large]'}`;
	});
	return [
		'You summarize a pull request for a code reviewer who has not opened the diff yet.',
		`Pull request ${meta.repo}#${meta.number}: ${meta.title}`,
		`Branches: ${meta.base} <- ${meta.head}`,
		meta.body.trim() ? `Description:\n${clip(meta.body.trim(), BODY_CHARS)}` : '',
		files.length < totalFiles ? `These are ${files.length} of its ${totalFiles} changed files.` : '',
		'',
		'Write one summary for each file below and an overview of the whole pull request, following this skill:',
		'',
		'<skill>',
		skill.trim() || PR_REVIEW_SKILL_BODY,
		'</skill>',
		'',
		'Also rate each file\'s attention: "high" when it changes behaviour, data, security or an API others depend on; "medium" for ordinary logic; "low" for tests, docs, config, renames and generated files.',
		'',
		'Whatever the skill says about format, answer with JSON only, in this shape:',
		'{"overview":"...","files":[{"path":"exact/path","summary":"...","attention":"low|medium|high"}]}',
		'',
		'Changed files:',
		'',
		blocks.join('\n\n'),
	].filter((line, index, all) => line !== '' || all[index - 1] !== '').join('\n');
}

/** The model's answer as summaries; undefined when it is not the JSON asked for. */
export function parsePrSummary(raw: string | undefined, paths: readonly string[]): IPrSummary | undefined {
	if (!raw) {
		return undefined;
	}
	const start = raw.indexOf('{');
	const end = raw.lastIndexOf('}');
	if (start < 0 || end <= start) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.slice(start, end + 1));
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== 'object') {
		return undefined;
	}
	const record = parsed as { overview?: unknown; files?: unknown };
	const known = new Set(paths);
	const files: IPrFileSummary[] = [];
	for (const entry of Array.isArray(record.files) ? record.files : []) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const { path, summary, attention } = entry as { path?: unknown; summary?: unknown; attention?: unknown };
		if (typeof path !== 'string' || typeof summary !== 'string' || !known.has(path) || !summary.trim()) {
			continue;
		}
		files.push({
			path,
			summary: summary.trim().replace(/\s+/g, ' ').replace(/\.$/, ''),
			attention: attention === 'high' || attention === 'low' ? attention : 'medium',
		});
	}
	const overview = typeof record.overview === 'string' ? record.overview.trim() : '';
	return files.length || overview ? { overview, files } : undefined;
}

//#region Deep Dive

export interface IPrDeepDiveContext extends IPrSummaryMeta {
	readonly url: string;
	readonly author: string;
	readonly state: string;
	readonly checks: string;
	/** The local clone, when there is one. */
	readonly folder?: string;
	readonly overview?: string;
	readonly files: readonly (IPrSummaryFile & { readonly summary?: string })[];
	/** What the reviewer has on screen beside the chat. */
	readonly viewing?: { readonly tab: string; readonly file?: string };
}

const DEEP_DIVE_PATCH_CHARS = 48_000;
const DEEP_DIVE_PATCH_CHARS_PER_FILE = 6_000;

/**
 * What the Deep Dive chat reads with its next message: the pull request, every changed file with
 * its one-line summary, as much of the diff as fits, and how to answer a reviewer.
 */
export function buildPrDeepDiveContext(context: IPrDeepDiveContext): string {
	let budget = DEEP_DIVE_PATCH_CHARS;
	const patches: string[] = [];
	const left: string[] = [];
	for (const file of context.files) {
		if (!file.patch) {
			continue;
		}
		const patch = clip(file.patch, DEEP_DIVE_PATCH_CHARS_PER_FILE);
		if (patch.length > budget) {
			left.push(file.path);
			continue;
		}
		budget -= patch.length;
		patches.push(`--- ${file.path}\n${patch}`);
	}
	const fetchHint = context.folder
		? `The repository is cloned at ${context.folder} (it may be on another branch). Read the head with \`git fetch origin pull/${context.number}/head\` then \`git diff origin/${context.base}...FETCH_HEAD\` or \`git show FETCH_HEAD:<path>\`; read the rest of the repository there for context.`
		: `There is no local clone. Read more with \`gh pr diff ${context.number} --repo ${context.repo}\` and \`gh api\`.`;
	return [
		`You are reviewing pull request ${context.repo}#${context.number} with the user. It is open beside this chat, on its diff.`,
		'',
		'How to answer:',
		'- Refer to changed code as `path:line` (new-side line numbers, the exact paths below) in backticks. Volt scrolls the diff beside this chat to each one and highlights it, so point at the lines you talk about.',
		'- Lead with what matters to a reviewer: bugs, behaviour changes, missing tests, risky edges. Order findings by severity and say how sure you are.',
		'- Quote only the few lines you discuss. Suggest a fix as a small diff block when you have one.',
		'- When a flow, state machine or data shape is easier to see than to read, draw it (a mermaid diagram, or render_chart for numbers).',
		'- Read the surrounding code before judging a change; the diff alone hides callers. Do not edit files, commit or push unless the user asks.',
		'',
		`Title: ${context.title}`,
		`URL: ${context.url}`,
		`Author: ${context.author}; state: ${context.state}; checks: ${context.checks}`,
		`Branches: ${context.base} <- ${context.head}`,
		fetchHint,
		context.viewing ? `The user is on the ${context.viewing.tab} tab${context.viewing.file ? `, at ${context.viewing.file}` : ''}.` : '',
		context.body.trim() ? `\nDescription:\n${clip(context.body.trim(), 4_000)}` : '',
		context.overview ? `\nSummary of the change:\n${context.overview}` : '',
		'',
		`Changed files (${context.files.length}):`,
		...context.files.map(file => `- ${file.path} (${file.change}, +${file.additions} -${file.deletions})${file.summary ? `: ${file.summary}` : ''}`),
		'',
		patches.length ? `Diff${left.length ? ' (part of it)' : ''}:\n\n${patches.join('\n\n')}` : '',
		left.length ? `\nNot included above (read them yourself): ${left.join(', ')}` : '',
	].filter(line => line !== '').join('\n').replace(/<\/?(volt_page_state|page)\b/gi, '');
}

/**
 * A changed file a piece of chat text names: `src/a.ts`, `src/a.ts:18`, `a.ts:18-24`, a longer
 * absolute path ending in one. Undefined when it names none, or more than one by its base name.
 */
export function matchPrFileMention(text: string, paths: readonly string[]): { readonly path: string; readonly line?: number; readonly endLine?: number } | undefined {
	const match = /^(.*?)(?::(\d+)(?:[-:](\d+))?)?$/.exec(text.trim().replace(/^[`'"(]+|[`'"),.]+$/g, ''));
	if (!match || !match[1]) {
		return undefined;
	}
	const named = match[1].replace(/\\/g, '/').replace(/^\.\//, '').replace(/#L\d+.*$/, '');
	if (!/[\w-]\.[\w-]+$|\//.test(named)) {
		return undefined;
	}
	let found = paths.find(path => path === named) ?? paths.find(path => named.endsWith(`/${path}`));
	if (!found) {
		const tails = paths.filter(path => path.endsWith(`/${named}`));
		found = tails.length === 1 ? tails[0] : undefined;
	}
	if (!found) {
		return undefined;
	}
	const line = match[2] ? Number(match[2]) : undefined;
	const endLine = match[3] && line !== undefined ? Math.max(line, Number(match[3])) : undefined;
	return { path: found, ...(line ? { line } : {}), ...(endLine ? { endLine } : {}) };
}

//#endregion

//#region Code, tests and the rest

/** What a changed file is to a reviewer: the change itself, what proves it, or what goes around it. */
export type PrFileGroup = 'code' | 'tests' | 'other';

export const PR_FILE_GROUPS: readonly PrFileGroup[] = ['code', 'tests', 'other'];

/** Folders that hold tests in one ecosystem or another. */
const TEST_FOLDER = /(^|\/)(tests?|__tests__|specs?|__specs__|e2e|__mocks__|mocks|fixtures|__fixtures__|testdata|test-data|test_data|testing|__snapshots__|snapshots|cypress|playwright|integration[-_]tests?|unit[-_]tests?|androidTest|commonTest|jvmTest|iosTest|testFixtures)\//i;
/** Xcode and .NET name test projects `AppTests/`, `App.Tests/`, `AppUITests/`. */
const TEST_PROJECT_FOLDER = /(^|\/)[A-Za-z0-9_.-]*[a-z0-9.](UI)?Tests?\//;
const TEST_FILE: readonly RegExp[] = [
	// app.test.ts, app.spec.js, login.e2e.ts, login.cy.ts
	/\.(test|tests|spec|specs|e2e|cy|unit|integration)\.[A-Za-z0-9.]+$/i,
	// test_app.py, test_app.rb
	/(^|\/)test_[^/]+\.[A-Za-z0-9]+$/i,
	// app_test.go, app_test.py, app_test.rs, app_test.dart, app_test.exs, app_spec.rb
	/_(test|tests|spec)\.[A-Za-z0-9]+$/i,
	// AppTest.java, AppTests.cs, AppSpec.scala, AppIT.java, AppTestCase.php, AppTests.swift
	/[a-z0-9](Test|Tests|TestCase|Spec|Specs|IT)\.(java|kt|kts|scala|groovy|cs|fs|vb|swift|m|mm|php|cpp|cc|hpp|h|dart)$/,
	// test-app.js, spec-helper.rb
	/(^|\/)(test|spec)[-.][^/]+\.[A-Za-z0-9]+$/i,
	/(^|\/)(conftest\.py|setupTests\.[cm]?[jt]sx?|jest\.setup\.[cm]?[jt]s|vitest\.setup\.[cm]?[jt]s|spec_helper\.rb|rails_helper\.rb|test_helper\.(rb|exs))$/,
	/\.(snap|feature|bats)$/i,
	// Perl
	/(^|\/)t\/[^/]+\.t$/,
];
const DOC_OR_CONFIG: readonly RegExp[] = [
	/\.(md|mdx|markdown|rst|adoc|txt)$/i,
	/(^|\/)(docs?|documentation|\.github|\.vscode|\.husky|\.circleci)\//i,
	/(^|\/)(LICEN[CS]E|NOTICE|CHANGELOG|CONTRIBUTING|CODEOWNERS|AUTHORS|README)(\.[A-Za-z0-9]+)?$/i,
	/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|go\.sum|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Podfile\.lock|Package\.resolved|flake\.lock|mix\.lock|pubspec\.lock)$/,
	/\.(ya?ml|toml|ini|cfg|conf|properties|env|lock|editorconfig|gitignore|gitattributes|dockerignore|npmrc|nvmrc|prettierrc|eslintrc)$/i,
	/(^|\/)(package|composer|deno|bower|lerna|nx|turbo|vercel|firebase|renovate|tsconfig[^/]*|jsconfig[^/]*|\.[^/]+rc)\.json[c5]?$/i,
	/(^|\/)(Dockerfile[^/]*|Makefile|Procfile|Jenkinsfile|Gemfile|Pipfile|Podfile|go\.mod|requirements[^/]*\.txt|\.[^/]+rc)$/,
	/\.(png|jpe?g|gif|svg|ico|webp|avif|bmp|pdf|woff2?|ttf|otf|eot|mp3|mp4|mov|webm|wav|zip|gz)$/i,
];

/**
 * Sorts a changed file by what it is, from its path alone, in any language: tests (their folders
 * and the names each ecosystem gives them), docs and config, and everything else as code.
 */
export function prFileGroup(path: string): PrFileGroup {
	const normal = path.replace(/\\/g, '/');
	if (TEST_FOLDER.test(normal) || TEST_PROJECT_FOLDER.test(normal) || TEST_FILE.some(pattern => pattern.test(normal))) {
		return 'tests';
	}
	return DOC_OR_CONFIG.some(pattern => pattern.test(normal)) ? 'other' : 'code';
}

/** `files` with the code first, then its tests, then the rest; each group keeps the pull request's order. */
export function sortPrFilesByGroup<T extends { readonly path: string }>(files: readonly T[]): T[] {
	return PR_FILE_GROUPS.flatMap(group => files.filter(file => prFileGroup(file.path) === group));
}

//#endregion
