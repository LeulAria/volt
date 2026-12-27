/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The pull request view's Tests tab, without the DOM: its CI checks in order, the tests the pull
 * request changes and the code it changes without them, the Testing Map the model writes (which
 * suites cover the change, what each verifies, how to run them, what is left untested), the test
 * commands a repository's files point at, and the prompts that ask the review agent to explain a
 * failing check, run the suites in a worktree or verify the change the way the project needs.
 */

//#region Checks

export type PrTestCheckState = 'pending' | 'success' | 'failure' | 'skipped' | 'neutral' | 'cancelled';

export interface IPrTestCheck {
	readonly name: string;
	readonly workflow?: string;
	readonly state: PrTestCheckState;
	readonly url?: string;
	readonly summary?: string;
	readonly required?: boolean;
}

export interface IPrCheckStats {
	readonly failing: number;
	readonly running: number;
	readonly passed: number;
	readonly skipped: number;
}

const CHECK_ORDER: Record<PrTestCheckState, number> = { failure: 0, pending: 1, success: 2, neutral: 3, skipped: 3, cancelled: 3 };

/** Failing first, then running, then passed, then skipped; required ones first within each, then by name. */
export function sortPrChecks<T extends IPrTestCheck>(checks: readonly T[]): T[] {
	return [...checks].sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state]
		|| Number(!!b.required) - Number(!!a.required)
		|| checkName(a).localeCompare(checkName(b)));
}

export function prCheckStats(checks: readonly IPrTestCheck[]): IPrCheckStats {
	let failing = 0, running = 0, passed = 0, skipped = 0;
	for (const check of checks) {
		switch (check.state) {
			case 'failure': failing++; break;
			case 'pending': running++; break;
			case 'success': passed++; break;
			default: skipped++;
		}
	}
	return { failing, running, passed, skipped };
}

function checkName(check: IPrTestCheck): string {
	return check.workflow ? `${check.workflow} / ${check.name}` : check.name;
}

//#endregion

//#region Pull request

/** What the prompts need to know about the pull request. */
export interface IPrTestsMeta {
	readonly repo: string;
	readonly number: number;
	readonly title: string;
	readonly body?: string;
	readonly base: string;
	readonly head: string;
	readonly headSha: string;
	/** Absent means GitHub. */
	readonly provider?: string;
}

/** The ref a host keeps a pull request's head under, for `git fetch origin <ref>`. */
export function prHeadRef(meta: Pick<IPrTestsMeta, 'number' | 'head' | 'provider'>): string {
	switch (meta.provider) {
		case undefined:
		case 'github':
		case 'gitea':
		case 'forgejo':
			return `pull/${meta.number}/head`;
		case 'gitlab':
			return `merge-requests/${meta.number}/head`;
		default:
			return meta.head;
	}
}

//#endregion

//#region Files

export interface IPrTestsFile {
	readonly path: string;
	readonly additions: number;
	readonly deletions: number;
	readonly status?: string;
}

/** Markers each ecosystem puts in a test file's name, stripped to find what it tests. */
const STEM_MARKERS: readonly RegExp[] = [
	/\.(test|tests|spec|specs|e2e|cy|unit|integration)$/i,
	/^test_/i,
	/_(test|tests|spec)$/i,
	/(?<=[a-z0-9])(Test|Tests|TestCase|Spec|Specs|IT)$/,
	/^(test|spec)[-.]/i,
];

/**
 * What a file is about, from its name: `src/auth/Session.test.tsx`, `tests/test_session.py`,
 * `session_test.go` and `SessionTests.swift` are all `session`.
 */
export function prTestStem(path: string): string {
	let name = path.replace(/\\/g, '/').split('/').pop() ?? path;
	// The extension goes: `a.test.ts` keeps `a.test`, `a.ts` keeps `a`.
	const lastDot = name.lastIndexOf('.');
	if (lastDot > 0) {
		name = name.slice(0, lastDot);
	}
	let changed = true;
	while (changed) {
		changed = false;
		for (const marker of STEM_MARKERS) {
			const next = name.replace(marker, '');
			if (next && next !== name) {
				name = next;
				changed = true;
			}
		}
	}
	return name.replace(/[-_.]/g, '').toLowerCase();
}

/**
 * The code files whose name no changed test file shares: where a reviewer should ask what proves
 * the change works. `group` sorts a path into code, tests or the rest (prFileGroup).
 */
export function prUntestedCode<T extends IPrTestsFile>(files: readonly T[], group: (path: string) => 'code' | 'tests' | 'other'): T[] {
	const tested = new Set(files.filter(file => group(file.path) === 'tests').map(file => prTestStem(file.path)));
	return files.filter(file => group(file.path) === 'code' && file.status !== 'removed' && file.status !== 'deleted' && !tested.has(prTestStem(file.path)));
}

//#endregion

//#region Testing Map

export type PrTestSuiteKind = 'unit' | 'integration' | 'e2e' | 'other';

export interface IPrTestSuite {
	readonly name: string;
	readonly kind: PrTestSuiteKind;
	readonly files: readonly string[];
	readonly verifies: string;
	readonly run?: string;
}

export interface IPrTestGap {
	readonly path: string;
	readonly risk: string;
	readonly suggestion: string;
}

export interface IPrTestMap {
	readonly suites: readonly IPrTestSuite[];
	readonly howToRun: readonly string[];
	readonly gaps: readonly IPrTestGap[];
}

export const PR_TESTS_SYSTEM_PROMPT = [
	'You are a senior engineer reviewing the test coverage of a pull request, the way a TESTING.md would describe it.',
	'You read the changed files and their diffs and map the test suites that cover the change: unit, integration and end-to-end.',
	'You answer with one JSON object and nothing else: no prose before or after it, no Markdown fences.',
].join(' ');

/** A file the Testing Map prompt shows: its group, counts and (trimmed) diff. */
export interface IPrTestMapFile extends IPrTestsFile {
	readonly group: 'code' | 'tests' | 'other';
	readonly patch?: string;
}

const MAP_PATCH_BUDGET = 60_000;
const MAP_PATCH_PER_FILE = 6_000;

export function buildPrTestMapPrompt(meta: IPrTestsMeta, files: readonly IPrTestMapFile[], detectedCommands: readonly string[] = []): string {
	const lines: string[] = [
		`Pull request #${meta.number} in ${meta.repo}: ${meta.title}`,
		`It merges ${meta.head} into ${meta.base}.`,
	];
	const body = meta.body?.trim();
	if (body) {
		lines.push('', 'Description:', body.length > 2_000 ? `${body.slice(0, 2_000)}…` : body);
	}
	if (detectedCommands.length) {
		lines.push('', 'Test commands the repository defines:', ...detectedCommands.map(command => `- ${command}`));
	}
	lines.push('', 'Changed files (group, +added \u2212removed):');
	for (const file of files) {
		lines.push(`- [${file.group}] ${file.path} (+${file.additions} \u2212${file.deletions})${file.status ? ` ${file.status}` : ''}`);
	}
	// Tests first: they say what is verified. Then the code they should cover.
	let budget = MAP_PATCH_BUDGET;
	const withPatch = [...files.filter(file => file.group === 'tests'), ...files.filter(file => file.group === 'code')].filter(file => file.patch);
	if (withPatch.length) {
		lines.push('', 'Diffs:');
		for (const file of withPatch) {
			if (budget <= 0) {
				lines.push('(more diffs left out)');
				break;
			}
			const patch = file.patch!.length > Math.min(MAP_PATCH_PER_FILE, budget) ? `${file.patch!.slice(0, Math.min(MAP_PATCH_PER_FILE, budget))}\n…` : file.patch!;
			budget -= patch.length;
			lines.push(`--- ${file.path}`, patch);
		}
	}
	lines.push(
		'',
		'Write the Testing Map of this pull request as JSON with this shape:',
		'{"suites":[{"name":"...","kind":"unit|integration|e2e|other","files":["path"],"verifies":"one line","run":"command"}],"howToRun":["command"],"gaps":[{"path":"path","risk":"one line","suggestion":"one line"}]}',
		'- suites: the test suites this pull request adds or changes, or that cover the code it changes. Group test files by suite; "files" are paths from the list above. "verifies" says in one plain line what the suite proves. "run" is the command that runs just that suite.',
		'- howToRun: one to three commands that run all the relevant tests.',
		'- gaps: changed code that no test covers, riskiest first, at most six. "risk" says what could break unnoticed; "suggestion" names the test to write.',
		'- Use an empty list where there is nothing to say. Do not invent files or commands the repository does not have.',
	);
	return lines.join('\n');
}

const SUITE_KINDS: readonly PrTestSuiteKind[] = ['unit', 'integration', 'e2e', 'other'];

export function oneLine(value: unknown, max = 240): string {
	if (typeof value !== 'string') {
		return '';
	}
	const text = value.replace(/\s+/g, ' ').trim();
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The JSON object in a model's answer: a fenced block, or from the first `{` to its last `}`. */
export function extractJsonObject(text: string): unknown {
	const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/.exec(text);
	const candidates = fence ? [fence[1], text] : [text];
	for (const candidate of candidates) {
		const start = candidate.indexOf('{');
		const end = candidate.lastIndexOf('}');
		if (start < 0 || end <= start) {
			continue;
		}
		try {
			const value = JSON.parse(candidate.slice(start, end + 1));
			if (value && typeof value === 'object' && !Array.isArray(value)) {
				return value;
			}
		} catch {
			// try the next candidate
		}
	}
	return undefined;
}

/**
 * The Testing Map from the model's answer, or undefined when it holds none. Paths the pull
 * request does not change are matched by their tail (`session.ts` to `src/session.ts`) or kept
 * as written (a suite may live outside the change).
 */
export function parsePrTestMap(text: string, paths: readonly string[]): IPrTestMap | undefined {
	const value = extractJsonObject(text) as { suites?: unknown; howToRun?: unknown; gaps?: unknown } | undefined;
	if (!value || (!Array.isArray(value.suites) && !Array.isArray(value.gaps))) {
		return undefined;
	}
	const known = new Set(paths);
	const resolve = (raw: unknown): string | undefined => {
		const path = typeof raw === 'string' ? raw.trim().replace(/^\.\//, '').replace(/^[ab]\//, '') : '';
		if (!path) {
			return undefined;
		}
		if (known.has(path)) {
			return path;
		}
		const tails = paths.filter(candidate => candidate.endsWith(`/${path}`));
		return tails.length === 1 ? tails[0] : path;
	};
	const suites: IPrTestSuite[] = [];
	for (const raw of Array.isArray(value.suites) ? value.suites : []) {
		if (!raw || typeof raw !== 'object') {
			continue;
		}
		const suite = raw as Record<string, unknown>;
		const name = oneLine(suite.name, 80);
		if (!name) {
			continue;
		}
		const kind = typeof suite.kind === 'string' && (SUITE_KINDS as readonly string[]).includes(suite.kind.toLowerCase()) ? suite.kind.toLowerCase() as PrTestSuiteKind : 'other';
		const files = (Array.isArray(suite.files) ? suite.files : []).map(resolve).filter((path): path is string => !!path);
		const run = oneLine(suite.run, 300);
		suites.push({ name, kind, files: [...new Set(files)], verifies: oneLine(suite.verifies), ...(run ? { run } : {}) });
	}
	const howToRun = (Array.isArray(value.howToRun) ? value.howToRun : typeof value.howToRun === 'string' ? [value.howToRun] : [])
		.map(command => oneLine(command, 300)).filter(Boolean).slice(0, 5);
	const gaps: IPrTestGap[] = [];
	for (const raw of Array.isArray(value.gaps) ? value.gaps : []) {
		if (!raw || typeof raw !== 'object') {
			continue;
		}
		const gap = raw as Record<string, unknown>;
		const path = resolve(gap.path);
		const risk = oneLine(gap.risk);
		if (!path || !risk) {
			continue;
		}
		gaps.push({ path, risk, suggestion: oneLine(gap.suggestion) });
	}
	return { suites, howToRun, gaps: gaps.slice(0, 8) };
}

//#endregion

//#region Test commands

/** The repository's root as far as finding its test commands goes. */
export interface IPrRepoRoot {
	/** Names of the files and folders at the root. */
	readonly names: ReadonlySet<string>;
	/** Contents of the few files whose text decides the command (package.json, Makefile, pubspec.yaml, composer.json). */
	readonly contents: { readonly [name: string]: string | undefined };
}

/** Root files whose text detectPrTestCommands reads. */
export const PR_TEST_MARKER_CONTENTS: readonly string[] = ['package.json', 'Makefile', 'pubspec.yaml', 'composer.json'];

export interface IPrTestCommand {
	/** "npm test", "Go", "pytest". */
	readonly label: string;
	readonly command: string;
	/** What a fresh worktree needs first (installing dependencies), when anything. */
	readonly setup?: string;
}

const NPM_DEFAULT_TEST = /no test specified/;

function parseJson(text: string | undefined): Record<string, unknown> | undefined {
	if (!text) {
		return undefined;
	}
	try {
		const value = JSON.parse(text);
		return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

function quote(path: string): string {
	return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

function dirOf(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash < 0 ? '.' : path.slice(0, slash);
}

/**
 * The commands that run a repository's tests, from the files at its root (and, without a clone,
 * from the languages of the changed tests). Changed tests narrow the command where the runner
 * takes files or packages (pytest, go test, rspec).
 */
export function detectPrTestCommands(root: IPrRepoRoot | undefined, changedPaths: readonly string[]): IPrTestCommand[] {
	const names = root?.names ?? new Set<string>();
	const has = (name: string) => names.has(name);
	const changed = changedPaths.map(path => path.replace(/\\/g, '/'));
	const commands: IPrTestCommand[] = [];
	const add = (command: IPrTestCommand) => {
		if (!commands.some(existing => existing.command === command.command)) {
			commands.push(command);
		}
	};

	// JavaScript and TypeScript.
	const pkg = parseJson(root?.contents['package.json']);
	if (pkg) {
		const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
		const setup = pm === 'pnpm' ? 'pnpm install --frozen-lockfile' : pm === 'yarn' ? 'yarn install --frozen-lockfile' : pm === 'bun' ? 'bun install' : has('package-lock.json') ? 'npm ci' : 'npm install';
		const scripts = (pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}) as Record<string, unknown>;
		if (typeof scripts.test === 'string' && !NPM_DEFAULT_TEST.test(scripts.test)) {
			add({ label: `${pm} test`, command: `${pm} test`, setup });
		}
		for (const name of Object.keys(scripts).filter(name => /^test[:-]/.test(name)).slice(0, 4)) {
			add({ label: `${pm} run ${name}`, command: `${pm} run ${name}`, setup });
		}
	} else if (has('deno.json') || has('deno.jsonc')) {
		add({ label: 'deno test', command: 'deno test' });
	}

	// Python.
	const pyTests = changed.filter(path => /\.py$/.test(path) && /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path));
	if (has('pytest.ini') || has('pyproject.toml') || has('setup.cfg') || has('tox.ini') || has('conftest.py') || has('setup.py') || (!root && pyTests.length)) {
		add({ label: 'pytest', command: pyTests.length ? `python -m pytest ${pyTests.slice(0, 12).map(quote).join(' ')}` : 'python -m pytest' });
	}

	// Go.
	const goDirs = [...new Set(changed.filter(path => path.endsWith('.go')).map(dirOf))];
	if (has('go.mod') || (!root && goDirs.length)) {
		add({ label: 'go test', command: goDirs.length && goDirs.length <= 8 ? `go test ${goDirs.map(dir => quote(dir === '.' ? '.' : `./${dir}`)).join(' ')}` : 'go test ./...' });
	}

	// Rust.
	if (has('Cargo.toml') || (!root && changed.some(path => path.endsWith('.rs')))) {
		add({ label: 'cargo test', command: 'cargo test' });
	}

	// Ruby.
	const specs = changed.filter(path => /_spec\.rb$/.test(path));
	if (has('Gemfile') || (!root && changed.some(path => path.endsWith('.rb')))) {
		if (has('.rspec') || has('spec') || specs.length) {
			add({ label: 'rspec', command: specs.length ? `bundle exec rspec ${specs.slice(0, 12).map(quote).join(' ')}` : 'bundle exec rspec', setup: 'bundle install' });
		} else {
			add({ label: 'rake test', command: 'bundle exec rake test', setup: 'bundle install' });
		}
	}

	// JVM.
	if (has('gradlew') || has('build.gradle') || has('build.gradle.kts')) {
		add({ label: 'gradle test', command: has('gradlew') ? './gradlew test' : 'gradle test' });
	} else if (has('pom.xml')) {
		add({ label: 'mvn test', command: has('mvnw') ? './mvnw test' : 'mvn test' });
	}

	// .NET.
	if ([...names].some(name => /\.(sln|csproj|fsproj|vbproj)$/.test(name)) || (!root && changed.some(path => /\.(cs|fs)$/.test(path)))) {
		add({ label: 'dotnet test', command: 'dotnet test' });
	}

	// Swift.
	if (has('Package.swift')) {
		add({ label: 'swift test', command: 'swift test' });
	}

	// Elixir.
	if (has('mix.exs')) {
		add({ label: 'mix test', command: 'mix test', setup: 'mix deps.get' });
	}

	// PHP.
	const composer = parseJson(root?.contents['composer.json']);
	if (composer) {
		const scripts = (composer.scripts && typeof composer.scripts === 'object' ? composer.scripts : {}) as Record<string, unknown>;
		add({ label: scripts.test ? 'composer test' : 'phpunit', command: scripts.test ? 'composer test' : 'vendor/bin/phpunit', setup: 'composer install' });
	}

	// Dart and Flutter.
	const pubspec = root?.contents['pubspec.yaml'];
	if (pubspec !== undefined) {
		const flutter = /^\s*flutter\s*:/m.test(pubspec);
		add({ label: flutter ? 'flutter test' : 'dart test', command: flutter ? 'flutter test' : 'dart test', setup: flutter ? 'flutter pub get' : 'dart pub get' });
	}

	// A Makefile's own test target, when nothing more specific was found.
	const makefile = root?.contents['Makefile'];
	if (!commands.length && makefile && /^test\s*:/m.test(makefile)) {
		add({ label: 'make test', command: 'make test' });
	}

	return commands;
}

//#endregion

//#region Verification

export type PrVerifyKind = 'ui' | 'cli' | 'data';

const UI_PATH: readonly RegExp[] = [
	/\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html|htm|erb|hbs|ejs|twig|blade\.php|razor|cshtml|xib|storyboard|swiftui)$/i,
	/(^|\/)(components?|pages|views?|screens?|layouts?|ui|widgets|templates|app\/routes|routes)\//i,
	/View(Controller)?\.(swift|kt|java)$/,
];
const CLI_PATH: readonly RegExp[] = [
	/(^|\/)(bin|cmd|cli|commands?)\//i,
	/(^|\/)(cli|main|__main__|argparse|args|command|commands)\.[A-Za-z]+$/i,
	/(^|\/)[^/]*cli[^/]*\.(ts|js|mjs|py|go|rs|rb)$/i,
	/\.(sh|bash|zsh|fish|ps1)$/i,
];
const DATA_PATH: readonly RegExp[] = [
	/\.(sql|prisma|parquet|csv|tsv|avro|proto|ipynb|dbml)$/i,
	/(^|\/)(migrations?|migrate|schemas?|models?|pipelines?|etl|dags?|jobs|seeds?|fixtures|db|database|warehouse|dbt|transforms?|ingest(ion)?)\//i,
	/(^|\/)[^/]*(schema|migration|pipeline|etl|loader|parser|serializer|transform)[^/]*\.[A-Za-z]+$/i,
];

/**
 * How the change should be checked beyond its tests, from the paths it touches: a UI in a
 * browser, a command line in a terminal, data code over many shapes of data. Most likely first.
 */
export function classifyPrVerification(paths: readonly string[]): PrVerifyKind[] {
	const score: Record<PrVerifyKind, number> = { ui: 0, cli: 0, data: 0 };
	for (const raw of paths) {
		const path = raw.replace(/\\/g, '/');
		if (UI_PATH.some(pattern => pattern.test(path))) {
			score.ui++;
		}
		if (CLI_PATH.some(pattern => pattern.test(path))) {
			score.cli++;
		}
		if (DATA_PATH.some(pattern => pattern.test(path))) {
			score.data++;
		}
	}
	return (Object.keys(score) as PrVerifyKind[]).filter(kind => score[kind] > 0).sort((a, b) => score[b] - score[a]);
}

//#endregion

//#region Prompts

export function prLine(meta: IPrTestsMeta): string {
	return `pull request #${meta.number} in ${meta.repo} ("${meta.title}", ${meta.head} into ${meta.base}, head ${meta.headSha.slice(0, 12)})`;
}

export function worktreeSteps(meta: IPrTestsMeta): string {
	return [
		`Never switch, stash or modify the user's own checkout. Check out the pull request's head in a temporary git worktree instead:`,
		'```sh',
		`git fetch origin ${prHeadRef(meta)}`,
		`git worktree add --detach "$(mktemp -d)/pr-${meta.number}" FETCH_HEAD`,
		'```',
		`and work only inside that folder. Remove it with \`git worktree remove --force <folder>\` when you are done.`,
	].join('\n');
}

export function buildCheckWhyPrompt(meta: IPrTestsMeta, check: IPrTestCheck): string {
	return [
		`The check "${checkName(check)}" failed on ${prLine(meta)}.`,
		check.summary ? `It reported: ${oneLine(check.summary, 400)}` : undefined,
		check.url ? `Its page: ${check.url}` : undefined,
		'',
		`Read its logs (for GitHub Actions: \`gh run view <run-id> --log-failed\`, or \`gh pr checks ${meta.number}\` to find the run), find the root cause, and tell me:`,
		'1. Why it failed, quoting the lines of the log that show it.',
		'2. Whether this pull request caused it or it is flaky / unrelated.',
		'3. The fix, as a concrete change with file:line. Do not push anything.',
	].filter(line => line !== undefined).join('\n');
}

export function buildFixChecksPrompt(meta: IPrTestsMeta, checks: readonly IPrTestCheck[]): string {
	return [
		`These checks fail on ${prLine(meta)}:`,
		...checks.map(check => `- ${checkName(check)}${check.required ? ' (required)' : ''}${check.summary ? `: ${oneLine(check.summary, 200)}` : ''}${check.url ? ` (${check.url})` : ''}`),
		'',
		`For each one, read its logs (\`gh run view <run-id> --log-failed\`; \`gh pr checks ${meta.number}\` lists the runs), find the root cause, and say whether the pull request caused it or it is flaky.`,
		'Then propose the smallest fix for each real failure, as a diff with file:line. Do not push anything.',
	].join('\n');
}

export function buildRunTestsPrompt(meta: IPrTestsMeta, commands: readonly IPrTestCommand[], testFiles: readonly string[]): string {
	return [
		`Run the tests of ${prLine(meta)} and report the results.`,
		'',
		worktreeSteps(meta),
		'',
		commands.length
			? `Then, inside the worktree, install what the tests need and run the suites that cover the change. The repository points at:\n${commands.map(command => `- \`${command.command}\`${command.setup ? ` (after \`${command.setup}\`)` : ''}`).join('\n')}`
			: 'Then, inside the worktree, find how this repository runs its tests (its README, package scripts, CI workflows), install what they need and run the suites that cover the change.',
		testFiles.length ? `The pull request changes these tests; run them first:\n${testFiles.slice(0, 20).map(path => `- ${path}`).join('\n')}` : undefined,
		'',
		'Report:',
		'- A table: suite or command | passed | failed | skipped | time.',
		'- Every failure with its test name, file:line and the assertion or error, and whether the pull request caused it.',
		'- Anything you could not run, and why.',
	].filter(line => line !== undefined).join('\n');
}

/**
 * A shell command line that checks the head out in a temporary worktree and runs `commands`
 * there, leaving the user's checkout as it is. POSIX shells (bash, zsh).
 */
export function buildRunTestsCommandLine(meta: IPrTestsMeta, commands: readonly IPrTestCommand[]): string {
	const setups = [...new Set(commands.map(command => command.setup).filter((setup): setup is string => !!setup))];
	const run = commands.length ? commands.map(command => command.command).join(' ; ') : 'echo "No test command found; run the tests here."';
	return [
		`WT="$(mktemp -d)/pr-${meta.number}"`,
		`git fetch origin ${quote(prHeadRef(meta))}`,
		'git worktree add --detach "$WT" FETCH_HEAD',
		'cd "$WT"',
		...setups,
		`{ ${run} ; }`,
	].join(' && ') + ` ; echo ; echo "Worktree: $WT (remove: git worktree remove --force \\"$WT\\")"`;
}

export function buildWriteTestPrompt(meta: IPrTestsMeta, gap: IPrTestGap): string {
	return [
		`In ${prLine(meta)}, \`${gap.path}\` changes without a test.`,
		`Risk: ${gap.risk}`,
		gap.suggestion ? `Suggested test: ${gap.suggestion}` : undefined,
		'',
		'Write that test in the style of the repository\'s existing tests (same framework, folder and naming), run it in a temporary worktree of the pull request\'s head (never the user\'s checkout), and show me the test and its result.',
	].filter(line => line !== undefined).join('\n');
}

export function buildUntestedPrompt(meta: IPrTestsMeta, paths: readonly string[]): string {
	return [
		`In ${prLine(meta)}, these code files change without any test change:`,
		...paths.slice(0, 30).map(path => `- ${path}`),
		'',
		'For each, say whether existing tests already cover the change (name them) or what could break unnoticed. Then propose the missing tests, riskiest first, in the style of the repository\'s existing tests.',
	].join('\n');
}

export function buildVerifyPrompt(meta: IPrTestsMeta, kind: PrVerifyKind, paths: readonly string[]): string {
	const files = paths.slice(0, 20).map(path => `- ${path}`).join('\n');
	const common = worktreeSteps(meta);
	switch (kind) {
		case 'ui':
			return [
				`Verify the UI changes of ${prLine(meta)} end to end in a browser.`,
				'',
				common,
				'',
				'Start the app from the worktree, open it in Volt\'s browser and go through the screens these files change:',
				files,
				'',
				'Check each at a phone size (390×844) and a desktop size (1440×900): it renders, the main flows work, nothing overlaps or overflows, and the console has no errors. Try empty, long and wrong input. Report what works, what breaks (with screenshots), and the file:line to fix.',
			].join('\n');
		case 'cli':
			return [
				`Verify the command-line changes of ${prLine(meta)} end to end in a terminal.`,
				'',
				common,
				'',
				'Build it in the worktree and drive the CLI in a terminal (a tmux session if it is interactive). These files change:',
				files,
				'',
				'Run the commands they affect with typical input, edge cases (empty, very long, unicode, paths with spaces) and bad input (unknown flags, missing arguments, wrong types). Check the output, exit codes and error messages. Report a table of command | expected | actual, and the file:line of anything wrong.',
			].join('\n');
		case 'data':
			return [
				`Verify the data handling of ${prLine(meta)} over varied data.`,
				'',
				common,
				'',
				'These files change how data is read, stored or transformed:',
				files,
				'',
				'Run the changed code (or its tests) over empty input, typical input, malformed input (missing fields, wrong types, bad encodings, nulls) and large input (enough rows to show the time and memory it takes). For migrations, apply and roll back on a copy. Report what each shape of data does, and the file:line of anything that breaks or slows down.',
			].join('\n');
	}
}

//#endregion
