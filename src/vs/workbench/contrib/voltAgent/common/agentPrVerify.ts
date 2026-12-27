/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/*
 * Verifying a pull request the way the project needs it (the pull request view's Tests tab).
 *
 * The project's kind decides the lanes: a UI gets visual QA (screens recorded at phone, tablet and
 * desktop sizes, a critic per screen, their reports merged into numbered fixes, each fix shown
 * before and after) and browser end-to-end tests; a command line gets end-to-end runs in tmux; data
 * code gets suites over many shapes and volumes of data; every project gets its unit tests and CI.
 *
 * The review agent does the work in a temporary worktree of the head and writes its progress to
 * one JSON report per lane, in the clone's `.git/volt-verify/pr-<n>/` (never committed). The tab
 * reads those reports; Volt captures the before and after screens itself.
 */

import { extractJsonObject, IPrTestsMeta, oneLine, prLine, worktreeSteps } from './agentPrTests.js';

//#region Lanes

export type PrProjectKind = 'web' | 'mobile' | 'watch' | 'api' | 'cli' | 'desktop' | 'data' | 'services' | 'hardware' | 'library';

export const PR_PROJECT_KINDS: readonly PrProjectKind[] = ['web', 'mobile', 'watch', 'api', 'cli', 'desktop', 'data', 'services', 'hardware', 'library'];

export type PrLaneId = 'plan' | 'visual' | 'proof' | 'browser' | 'api' | 'mobile' | 'cli' | 'data' | 'services' | 'hardware' | 'unit' | 'ci';

/** The lanes the agent runs and reports on (the Test Plan is written by the model, CI comes from the host). */
export type PrAgentLaneId = Exclude<PrLaneId, 'ci' | 'plan'>;

/** Agent lanes that report cases (every agent lane but visual QA and proofs). */
export type PrCaseLaneId = Exclude<PrAgentLaneId, 'visual' | 'proof'>;

export const PR_LANES: readonly PrLaneId[] = ['plan', 'visual', 'proof', 'browser', 'api', 'mobile', 'cli', 'data', 'services', 'hardware', 'unit', 'ci'];
export const PR_AGENT_LANES: readonly PrAgentLaneId[] = ['visual', 'proof', 'browser', 'api', 'mobile', 'cli', 'data', 'services', 'hardware', 'unit'];

/** The lanes each kind of project brings; the Test Plan, proof recordings, unit tests and CI come with every project. */
export const PR_KIND_LANES: Record<PrProjectKind, readonly PrLaneId[]> = {
	web: ['visual', 'browser'],
	mobile: ['mobile'],
	watch: ['mobile'],
	api: ['api'],
	cli: ['cli'],
	desktop: [],
	data: ['data', 'services'],
	services: ['services'],
	hardware: ['hardware'],
	library: [],
};

const WEB_PATH: readonly RegExp[] = [
	/\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html|htm|erb|hbs|ejs|twig|blade\.php|razor|cshtml)$/i,
	/(^|\/)(components?|pages|views?|layouts?|ui|widgets|templates|app\/routes|public|static|styles?)\//i,
];
const MOBILE_PATH: readonly RegExp[] = [
	/(^|\/)(ios|android|mobile|app\/src\/main|screens?)\//i,
	/\.(swift|kt|kts|dart|xib|storyboard)$/i,
	/(^|\/)(app\.json|app\.config\.(js|ts)|eas\.json|pubspec\.yaml|AndroidManifest\.xml|Info\.plist|Podfile|nativescript\.config\.ts)$/i,
	/(^|\/)[^/]*\.xcodeproj\//i,
];
const WATCH_PATH: readonly RegExp[] = [/watch(kit|os)|watch ?app|complication/i];
const API_PATH: readonly RegExp[] = [
	/(^|\/)(api|apis|routes?|router|controllers?|handlers?|endpoints?|resolvers?|graphql|rpc|server|services?)\//i,
	/(^|\/)(urls|views|routes?|router|server)\.(py|ts|js|go|rb|rs|java|kt|cs)$/i,
	/(openapi|swagger)\.(ya?ml|json)$/i,
	/\.(proto|graphql|gql)$/i,
	/Controller\.(java|kt|cs)$/,
];
const CLI_PATH: readonly RegExp[] = [
	/(^|\/)(bin|cmd|cli|commands?)\//i,
	/(^|\/)(cli|__main__|argparse|args|command|commands)\.[A-Za-z]+$/i,
	/(^|\/)[^/]*cli[^/]*\.(ts|js|mjs|py|go|rs|rb)$/i,
	/\.(sh|bash|zsh|fish|ps1)$/i,
];
const DESKTOP_PATH: readonly RegExp[] = [
	/(^|\/)(src-tauri|electron|desktop|main-process)\//i,
	/\.(xaml|axaml)$/i,
	/(^|\/)(MainWindow|Form\d*|App)\.(cs|xaml\.cs)$/,
];
const DATA_PATH: readonly RegExp[] = [
	/\.(sql|prisma|parquet|csv|tsv|avro|ipynb|dbml)$/i,
	/(^|\/)(migrations?|migrate|schemas?|models?|pipelines?|etl|dags?|jobs|seeds?|fixtures|db|database|warehouse|dbt|transforms?|ingest(ion)?)\//i,
	/(^|\/)[^/]*(schema|migration|pipeline|etl|loader|parser|serializer|transform)[^/]*\.[A-Za-z]+$/i,
];
const SERVICES_PATH: readonly RegExp[] = [
	/(^|\/)(docker-compose|compose)(\.[\w-]+)?\.ya?ml$/i,
	/(^|\/)Dockerfile(\.[\w-]+)?$/,
	/(^|\/)(k8s|kubernetes|helm|charts|deploy|infra|terraform)\//i,
	/(postgres|mongo|redis|mysql|kafka|rabbit|elastic|queue|cache)/i,
];
const HARDWARE_PATH: readonly RegExp[] = [
	/\.(ino|dts|dtsi|ld|hex|uf2)$/i,
	/(^|\/)(firmware|embedded|hal|drivers|boards?|mcu)\//i,
	/(^|\/)(platformio\.ini|prj\.conf|CMakeLists\.txt|sdkconfig|Kconfig)$/i,
];
const CODE_PATH = /\.(ts|js|mjs|cjs|py|go|rs|rb|java|kt|swift|cs|cpp|cc|c|h|hpp|php|dart|ex|exs|scala|lua)$/i;

const KIND_PATHS: readonly (readonly [PrProjectKind, readonly RegExp[]])[] = [
	['web', WEB_PATH], ['mobile', MOBILE_PATH], ['watch', WATCH_PATH], ['api', API_PATH], ['cli', CLI_PATH],
	['desktop', DESKTOP_PATH], ['data', DATA_PATH], ['services', SERVICES_PATH], ['hardware', HARDWARE_PATH],
];

/** Root files that say what a repository is, worth half a changed file each. */
const KIND_ROOTS: Record<Exclude<PrProjectKind, 'library'>, readonly string[]> = {
	web: ['index.html', 'vite.config.ts', 'vite.config.js', 'next.config.js', 'next.config.mjs', 'svelte.config.js', 'astro.config.mjs', 'nuxt.config.ts', 'angular.json'],
	mobile: ['app.json', 'eas.json', 'pubspec.yaml', 'Podfile', 'nativescript.config.ts', 'android', 'ios'],
	watch: [],
	api: ['openapi.yaml', 'openapi.json', 'swagger.yaml', 'manage.py', 'nest-cli.json'],
	cli: [],
	desktop: ['src-tauri', 'electron-builder.yml', 'forge.config.js'],
	data: ['dbt_project.yml', 'alembic.ini', 'schema.prisma'],
	services: ['docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'Dockerfile'],
	hardware: ['platformio.ini', 'prj.conf', 'sdkconfig'],
};

/**
 * What kind of project the change is in, from the paths it touches (and, when known, the
 * repository's root files): most likely first. A change with code but no other shape is a library.
 */
export function prProjectKinds(paths: readonly string[], rootNames?: ReadonlySet<string>): PrProjectKind[] {
	const score: Record<PrProjectKind, number> = { web: 0, mobile: 0, watch: 0, api: 0, cli: 0, desktop: 0, data: 0, services: 0, hardware: 0, library: 0 };
	let code = 0;
	for (const raw of paths) {
		const path = raw.replace(/\\/g, '/');
		for (const [kind, patterns] of KIND_PATHS) {
			if (patterns.some(pattern => pattern.test(path))) {
				score[kind]++;
			}
		}
		if (CODE_PATH.test(path)) {
			code++;
		}
	}
	if (rootNames) {
		for (const [kind, names] of Object.entries(KIND_ROOTS) as [PrProjectKind, readonly string[]][]) {
			for (const name of names) {
				if (rootNames.has(name)) {
					score[kind] += 0.5;
				}
			}
		}
	}
	// A watch app is also a mobile app; Swift and Kotlin alone do not make one.
	if (score.watch >= 1) {
		score.mobile = Math.max(score.mobile, 1);
	}
	const kinds = PR_PROJECT_KINDS.filter(kind => kind !== 'library' && score[kind] >= 1).sort((a, b) => score[b] - score[a]);
	if (!kinds.length && code) {
		return ['library'];
	}
	return kinds;
}

export interface IPrStack {
	readonly id: string;
	readonly label: string;
	/** How its tests usually run, for the prompts. */
	readonly runs: string;
}

const STACKS: readonly (IPrStack & { readonly roots: readonly string[]; readonly paths: RegExp })[] = [
	{ id: 'node', label: 'Node.js', runs: 'npm/pnpm/yarn/bun test (the lockfile says which)', roots: ['package.json'], paths: /\.(ts|tsx|js|jsx|mjs|cjs)$/i },
	{ id: 'python', label: 'Python', runs: 'pytest, or python -m unittest; uv/poetry/pip for dependencies', roots: ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'], paths: /\.py$/i },
	{ id: 'rust', label: 'Rust', runs: 'cargo test (cargo nextest when configured), cargo clippy', roots: ['Cargo.toml'], paths: /\.rs$/i },
	{ id: 'go', label: 'Go', runs: 'go test ./... (-race for concurrency), go vet', roots: ['go.mod'], paths: /\.go$/i },
	{ id: 'java', label: 'Java', runs: './mvnw test or ./gradlew test', roots: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'mvnw', 'gradlew'], paths: /\.java$/i },
	{ id: 'kotlin', label: 'Kotlin', runs: './gradlew test (connectedAndroidTest on an emulator for Android)', roots: ['build.gradle.kts', 'settings.gradle.kts'], paths: /\.kts?$/i },
	{ id: 'dotnet', label: 'C# / .NET', runs: 'dotnet test', roots: ['global.json', 'Directory.Build.props'], paths: /\.(cs|csproj|sln|fs|vb)$/i },
	{ id: 'swift', label: 'Swift', runs: 'swift test, or xcodebuild test on a simulator destination', roots: ['Package.swift', 'Podfile'], paths: /\.swift$/i },
	{ id: 'flutter', label: 'Flutter / Dart', runs: 'flutter test, flutter drive / integration_test on a simulator', roots: ['pubspec.yaml'], paths: /\.dart$/i },
	{ id: 'expo', label: 'Expo / React Native', runs: 'jest, then npx expo run:ios|android or Maestro/Detox flows on a simulator', roots: ['app.json', 'eas.json', 'metro.config.js'], paths: /(^|\/)(app\.json|metro\.config\.js|eas\.json)$/i },
	{ id: 'nativescript', label: 'NativeScript', runs: 'ns test ios|android, ns run on a simulator', roots: ['nativescript.config.ts'], paths: /nativescript\.config\.ts$/i },
	{ id: 'ruby', label: 'Ruby', runs: 'bundle exec rspec or rails test', roots: ['Gemfile'], paths: /\.rb$/i },
	{ id: 'php', label: 'PHP', runs: 'vendor/bin/phpunit or php artisan test', roots: ['composer.json'], paths: /\.php$/i },
	{ id: 'elixir', label: 'Elixir', runs: 'mix test', roots: ['mix.exs'], paths: /\.exs?$/i },
	{ id: 'cpp', label: 'C / C++', runs: 'cmake --build && ctest, or make test', roots: ['CMakeLists.txt', 'meson.build'], paths: /\.(c|cc|cpp|h|hpp)$/i },
];

/** The languages and frameworks a change is in, from its paths and the repository's root files. */
export function prStacks(paths: readonly string[], rootNames?: ReadonlySet<string>): IPrStack[] {
	return STACKS.filter(stack => paths.some(path => stack.paths.test(path)) || stack.roots.some(name => rootNames?.has(name)))
		.filter(stack => stack.id !== 'kotlin' || paths.some(path => /\.kts?$/i.test(path)))
		.map(({ id, label, runs }) => ({ id, label, runs }));
}

/** The lanes for these kinds, in the tab's order; proof recordings, unit tests and CI are always there. */
export function prLanesFor(kinds: readonly PrProjectKind[]): PrLaneId[] {
	const wanted = new Set<PrLaneId>(['plan', 'proof', 'unit', 'ci']);
	for (const kind of kinds) {
		for (const lane of PR_KIND_LANES[kind]) {
			wanted.add(lane);
		}
	}
	return PR_LANES.filter(lane => wanted.has(lane));
}

//#endregion

//#region Reports

export type PrViewportId = 'phone' | 'tablet' | 'desktop';

export interface IPrViewport {
	readonly id: PrViewportId;
	readonly width: number;
	readonly height: number;
}

/** The screens visual QA records, as the agent and Volt both size them. */
export const PR_VIEWPORTS: readonly IPrViewport[] = [
	{ id: 'phone', width: 390, height: 844 },
	{ id: 'tablet', width: 820, height: 1180 },
	{ id: 'desktop', width: 1440, height: 900 },
];

export type PrVisualStage = 'setup' | 'record' | 'critique' | 'merge' | 'fix' | 'done' | 'failed';
export type PrLaneStage = 'setup' | 'run' | 'report' | 'fix' | 'done' | 'failed';

export const PR_VISUAL_STAGES: readonly PrVisualStage[] = ['setup', 'record', 'critique', 'merge', 'fix', 'done'];
export const PR_LANE_STAGES: readonly PrLaneStage[] = ['setup', 'run', 'report', 'fix', 'done'];

export type PrSeverity = 'high' | 'medium' | 'low';
export type PrFindingStatus = 'open' | 'fixing' | 'fixed' | 'wontfix';

export interface IPrBox {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

export interface IPrVisualFinding {
	readonly id: number;
	readonly title: string;
	readonly viewports: readonly PrViewportId[];
	readonly severity: PrSeverity;
	readonly detail: string;
	/** Where it shows in the top-of-page screenshot of the first viewport, in CSS pixels. */
	readonly box?: IPrBox;
	readonly file?: string;
	readonly line?: number;
	readonly status: PrFindingStatus;
	/** What the fix changed, once fixed. */
	readonly fix?: string;
}

export interface IPrCritic {
	readonly viewport: PrViewportId;
	readonly status: 'pending' | 'running' | 'done';
	readonly issues: number;
}

export interface IPrVisualReport {
	readonly kind: 'visual';
	readonly run: string;
	readonly stage: PrVisualStage;
	readonly note?: string;
	readonly url?: string;
	readonly worktree?: string;
	readonly critics: readonly IPrCritic[];
	readonly findings: readonly IPrVisualFinding[];
	readonly error?: string;
}

export type PrCaseStatus = 'pass' | 'fail' | 'skip';

export interface IPrCase {
	readonly name: string;
	readonly status: PrCaseStatus;
	readonly detail?: string;
	readonly file?: string;
	readonly line?: number;
	readonly ms?: number;
	/** Fixed by the agent after the run. */
	readonly fixed?: boolean;
}

export interface IPrCounts {
	readonly passed: number;
	readonly failed: number;
	readonly skipped: number;
}

export interface IPrLaneReport {
	readonly kind: 'lane';
	readonly run: string;
	readonly stage: PrLaneStage;
	readonly note?: string;
	readonly worktree?: string;
	readonly commands: readonly string[];
	readonly summary?: string;
	/** Counted over every case run, also the passing ones the report leaves out. */
	readonly counts: IPrCounts;
	readonly cases: readonly IPrCase[];
	/** What the agent could not check here, and what it would take. */
	readonly blocked: readonly IPrBlocker[];
	/** Environment values the checks read (API lane): set ones are filled in. */
	readonly env: readonly IPrEnvVar[];
	/** The `.http` file the API lane wrote, to open in Volt Client. */
	readonly httpFile?: string;
	readonly error?: string;
}

export type PrBlockerKind = 'secret' | 'device' | 'service' | 'data' | 'tool' | 'access' | 'other';

export interface IPrBlocker {
	readonly what: string;
	readonly needs: string;
	readonly kind: PrBlockerKind;
	/** The environment variable that would unblock it, when one would. */
	readonly env?: string;
}

export interface IPrEnvVar {
	readonly name: string;
	readonly description?: string;
	readonly secret: boolean;
	readonly required: boolean;
}

export type PrProofStage = 'setup' | 'record' | 'edit' | 'done' | 'failed';
export const PR_PROOF_STAGES: readonly PrProofStage[] = ['setup', 'record', 'edit', 'done'];

export interface IPrChapter {
	/** Seconds into the video. */
	readonly at: number;
	readonly label: string;
}

/** A screenshot Volt takes for the agent: its in-app browser at `url`, at this size. */
export interface IPrCaptureRequest {
	readonly url: string;
	readonly width: number;
	readonly height: number;
	readonly fullPage?: boolean;
}

export interface IPrProofItem {
	readonly id: string;
	readonly kind: 'video' | 'image';
	readonly title: string;
	readonly caption?: string;
	/** The file, once it exists (the agent saved it, or Volt captured it). */
	readonly path?: string;
	/** For an image the agent cannot save itself: Volt captures it into the proofs folder. */
	readonly capture?: IPrCaptureRequest;
	readonly viewport?: PrViewportId;
	/** Which side of a before/after pair. */
	readonly side?: 'before' | 'after';
	/** Items with the same group show side by side (a before/after pair). */
	readonly group?: string;
	readonly chapters: readonly IPrChapter[];
}

export interface IPrProofReport {
	readonly kind: 'proof';
	readonly run: string;
	readonly stage: PrProofStage;
	readonly note?: string;
	readonly request?: string;
	readonly worktree?: string;
	readonly summary?: string;
	readonly items: readonly IPrProofItem[];
	readonly error?: string;
}

export type PrReport = IPrVisualReport | IPrLaneReport | IPrProofReport;

/** The report file of each lane, in `.git/volt-verify/pr-<n>/`. */
export function prReportFile(lane: PrAgentLaneId): string {
	return lane === 'visual' ? 'visual-qa.json' : lane === 'proof' ? 'proofs.json' : `${lane}.json`;
}

function str(value: unknown, max = 400): string | undefined {
	const text = oneLine(value, max);
	return text || undefined;
}

function num(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
	const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
	return allowed.find(item => item === text);
}

function arr(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

const VIEWPORT_IDS: readonly PrViewportId[] = ['phone', 'tablet', 'desktop'];

function viewportsOf(value: unknown): PrViewportId[] {
	const raw = Array.isArray(value) ? value : [value];
	const out: PrViewportId[] = [];
	for (const item of raw) {
		const id = oneOf(item, [...VIEWPORT_IDS, 'all'] as const);
		if (id === 'all') {
			return [...VIEWPORT_IDS];
		}
		if (id && !out.includes(id)) {
			out.push(id);
		}
	}
	return out;
}

function boxOf(value: unknown): IPrBox | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const x = num(record.x), y = num(record.y), w = num(record.w ?? record.width), h = num(record.h ?? record.height);
	return x !== undefined && y !== undefined && w !== undefined && h !== undefined && w > 0 && h > 0 ? { x: Math.max(0, x), y: Math.max(0, y), w, h } : undefined;
}

/**
 * A report the agent wrote, read leniently: unknown fields go, missing ones get defaults, and a
 * half-written file (the agent is still writing it) reads as undefined, so the last good one stays.
 */
export function parsePrReport(text: string, lane: PrAgentLaneId): PrReport | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		value = extractJsonObject(text);
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const run = str(record.run, 80) ?? 'run';
	const note = str(record.note, 300);
	const worktree = str(record.worktree, 500);
	const error = str(record.error, 600);
	if (lane === 'visual') {
		const findings: IPrVisualFinding[] = [];
		arr(record.findings).forEach((item, index) => {
			if (!item || typeof item !== 'object') {
				return;
			}
			const finding = item as Record<string, unknown>;
			const title = str(finding.title, 160);
			if (!title) {
				return;
			}
			const viewports = viewportsOf(finding.viewports ?? finding.viewport);
			findings.push({
				id: num(finding.id) ?? index + 1,
				title,
				viewports: viewports.length ? viewports : ['desktop'],
				severity: oneOf(finding.severity, ['high', 'medium', 'low'] as const) ?? 'medium',
				detail: str(finding.detail, 600) ?? '',
				box: boxOf(finding.box),
				file: str(finding.file, 300),
				line: num(finding.line),
				status: oneOf(finding.status, ['open', 'fixing', 'fixed', 'wontfix'] as const) ?? 'open',
				fix: str(finding.fix, 400),
			});
		});
		const critics: IPrCritic[] = [];
		for (const item of arr(record.critics)) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const critic = item as Record<string, unknown>;
			const viewport = oneOf(critic.viewport, VIEWPORT_IDS);
			if (viewport && !critics.some(other => other.viewport === viewport)) {
				critics.push({ viewport, status: oneOf(critic.status, ['pending', 'running', 'done'] as const) ?? 'pending', issues: Math.max(0, Math.round(num(critic.issues) ?? 0)) });
			}
		}
		return {
			kind: 'visual',
			run,
			stage: oneOf(record.stage, ['setup', 'record', 'critique', 'merge', 'fix', 'done', 'failed'] as const) ?? 'setup',
			note,
			url: str(record.url, 500),
			worktree,
			critics,
			findings,
			error,
		};
	}
	if (lane === 'proof') {
		const items: IPrProofItem[] = [];
		arr(record.items).forEach((raw, index) => {
			if (!raw || typeof raw !== 'object') {
				return;
			}
			const item = raw as Record<string, unknown>;
			const title = str(item.title, 160);
			const kind = oneOf(item.kind, ['video', 'image'] as const);
			if (!title || !kind) {
				return;
			}
			const capture = item.capture && typeof item.capture === 'object' ? item.capture as Record<string, unknown> : undefined;
			const captureUrl = capture ? str(capture.url, 500) : undefined;
			const chapters: IPrChapter[] = [];
			for (const entry of arr(item.chapters)) {
				if (entry && typeof entry === 'object') {
					const at = num((entry as Record<string, unknown>).at);
					const label = str((entry as Record<string, unknown>).label, 120);
					if (at !== undefined && label) {
						chapters.push({ at: Math.max(0, at), label });
					}
				}
			}
			items.push({
				id: str(item.id, 40) ?? String(index + 1),
				kind,
				title,
				caption: str(item.caption, 400),
				path: str(item.path, 600),
				capture: captureUrl && kind === 'image' ? {
					url: captureUrl,
					width: Math.min(3840, Math.max(200, Math.round(num(capture!.width) ?? 1440))),
					height: Math.min(4000, Math.max(200, Math.round(num(capture!.height) ?? 900))),
					fullPage: capture!.fullPage === true || capture!.full_page === true,
				} : undefined,
				viewport: oneOf(item.viewport, VIEWPORT_IDS),
				side: oneOf(item.side, ['before', 'after'] as const),
				group: str(item.group, 60),
				chapters: chapters.sort((a, b) => a.at - b.at),
			});
		});
		return {
			kind: 'proof',
			run,
			stage: oneOf(record.stage, ['setup', 'record', 'edit', 'done', 'failed'] as const) ?? 'setup',
			note,
			request: str(record.request, 600),
			worktree,
			summary: str(record.summary, 600),
			items,
			error,
		};
	}
	const cases: IPrCase[] = [];
	for (const item of arr(record.cases)) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const entry = item as Record<string, unknown>;
		const name = str(entry.name, 200);
		if (!name) {
			continue;
		}
		cases.push({
			name,
			status: oneOf(entry.status, ['pass', 'fail', 'skip'] as const) ?? 'pass',
			detail: str(entry.detail, 600),
			file: str(entry.file, 300),
			line: num(entry.line),
			ms: num(entry.ms),
			fixed: entry.fixed === true,
		});
	}
	const blocked: IPrBlocker[] = [];
	for (const item of arr(record.blocked)) {
		if (item && typeof item === 'object') {
			const entry = item as Record<string, unknown>;
			const what = str(entry.what, 200);
			if (what) {
				blocked.push({ what, needs: str(entry.needs, 300) ?? '', kind: oneOf(entry.kind, ['secret', 'device', 'service', 'data', 'tool', 'access', 'other'] as const) ?? 'other', env: str(entry.env, 80) });
			}
		}
	}
	const env: IPrEnvVar[] = [];
	for (const item of arr(record.env)) {
		if (item && typeof item === 'object') {
			const entry = item as Record<string, unknown>;
			const name = str(entry.name, 80);
			if (name && /^[\w.-]+$/.test(name) && !env.some(other => other.name === name)) {
				env.push({ name, description: str(entry.description, 200), secret: entry.secret === true, required: entry.required !== false });
			}
		}
	}
	const counts = record.counts && typeof record.counts === 'object' ? record.counts as Record<string, unknown> : {};
	const counted = (key: 'passed' | 'failed' | 'skipped', status: PrCaseStatus) => Math.max(num(counts[key]) ?? 0, cases.filter(item => item.status === status).length);
	return {
		kind: 'lane',
		run,
		stage: oneOf(record.stage, ['setup', 'run', 'report', 'fix', 'done', 'failed'] as const) ?? 'setup',
		note,
		worktree,
		commands: arr(record.commands).map(item => str(item, 300)).filter((item): item is string => !!item).slice(0, 12),
		summary: str(record.summary, 600),
		counts: { passed: counted('passed', 'pass'), failed: counted('failed', 'fail'), skipped: counted('skipped', 'skip') },
		cases,
		blocked,
		env,
		httpFile: str(record.httpFile ?? record.http_file, 600),
		error,
	};
}

/** A run that is still going (the agent has not written `done` or `failed`). */
export function prReportBusy(report: PrReport | undefined): boolean {
	return !!report && report.stage !== 'done' && report.stage !== 'failed';
}

//#endregion

//#region Skill

/** The built-in verification skill the Tests tab's skill picker starts on. */
export const PR_VERIFY_SKILL_NAME = 'volt-verify-skill';

export const PR_VERIFY_SKILL = [
	'Verify like a careful reviewer who has to sign off on this change.',
	'- Test what the pull request changes first, then what it could break around it.',
	'- Prefer real runs over reading code: start the app, drive it, run the suites.',
	'- Every finding names where (file:line, screen, command) and how bad (high, medium, low).',
	'- Say plainly what you could not check and why. Never mark something passed you did not run.',
	'- Keep reports short: one line per case or finding; the detail goes in "detail".',
].join('\n');

/** A prompt with the picked verification skill's instructions after it. */
export function withVerifySkill(prompt: string, skill: { readonly name: string; readonly text: string } | undefined): string {
	return skill?.text.trim() ? `${prompt}\n\nFollow this verification skill (${skill.name}):\n${skill.text.trim()}` : prompt;
}

//#endregion

//#region Prompts

const REPORT_RULES = [
	'Write the report as one JSON object with your file tool, replacing the whole file each time (never append), and update it at every step so the user watches progress in Volt\'s Tests tab. Keep "run" the same for the whole run.',
	'Do not commit, push or open pull requests. Leave the user\'s own checkout untouched.',
];

function reportHeader(reportPath: string, run: string): string {
	return `Report file: \`${reportPath}\` (create its folder if needed). Use "run": "${run}".`;
}

function visualSchema(): string {
	return [
		'```json',
		'{',
		'  "run": "<the run id above>",',
		'  "stage": "setup | record | critique | merge | fix | done | failed",',
		'  "note": "one short line on what you are doing now",',
		'  "url": "http://localhost:5173/  (the app\'s address, once it serves)",',
		'  "worktree": "/abs/path/of/the/worktree",',
		'  "critics": [{ "viewport": "phone | tablet | desktop", "status": "pending | running | done", "issues": 0 }],',
		'  "findings": [{',
		'    "id": 1,',
		'    "title": "Top bar covers the score",',
		'    "viewports": ["phone"],',
		'    "severity": "high | medium | low",',
		'    "detail": "what is wrong and why it matters, one or two sentences",',
		'    "box": { "x": 0, "y": 0, "w": 0, "h": 0 },',
		'    "file": "src/components/TopBar.tsx", "line": 42,',
		'    "status": "open | fixing | fixed | wontfix",',
		'    "fix": "what you changed (once fixed)"',
		'  }],',
		'  "error": "only when stage is failed"',
		'}',
		'```',
	].join('\n');
}

function laneSchema(): string {
	return [
		'```json',
		'{',
		'  "run": "<the run id above>",',
		'  "stage": "setup | run | report | fix | done | failed",',
		'  "note": "one short line on what you are doing now",',
		'  "worktree": "/abs/path/of/the/worktree",',
		'  "commands": ["the commands you ran"],',
		'  "summary": "two sentences: what was checked and what it found",',
		'  "counts": { "passed": 0, "failed": 0, "skipped": 0 },',
		'  "cases": [{ "name": "what the case checks", "status": "pass | fail | skip", "detail": "for a failure: the assertion or error", "file": "path", "line": 1, "ms": 0, "fixed": false }],',
		'  "blocked": [{ "what": "what you could not check", "needs": "what it would take (a key, a device, a service, data)", "kind": "secret | device | service | data | tool | access | other", "env": "ENV_NAME when a value would unblock it" }],',
		'  "error": "only when stage is failed"',
		'}',
		'```',
		'List every failing and skipped case, and the passing ones that matter for this change (at most 40 cases); "counts" covers all of them.',
	].join('\n');
}

export interface IPrVerifyRun {
	readonly meta: IPrTestsMeta;
	readonly reportPath: string;
	readonly run: string;
	readonly paths: readonly string[];
	/** A worktree a previous run left, to reuse. */
	readonly worktree?: string;
	/** The languages and frameworks found, so the agent uses the right runners. */
	readonly stacks?: readonly IPrStack[];
	readonly scope?: PrScope;
	/** What the Test Plan asked this lane to look at. */
	readonly focus?: readonly string[];
}

export type PrScope = 'pr' | 'feature' | 'integration' | 'e2e';

export const PR_SCOPES: readonly PrScope[] = ['pr', 'feature', 'integration', 'e2e'];

const SCOPE_TEXT: Record<PrScope, string> = {
	pr: 'Scope: only what this pull request changes.',
	feature: 'Scope: the whole feature this pull request belongs to, including the code it calls and that calls it.',
	integration: 'Scope: how the changed code works with the real systems around it (databases, queues, other services, the API it serves or calls).',
	e2e: 'Scope: end to end, from what a user does to what they get back, across every layer the change touches.',
};

/** The lines every lane prompt carries: stack, scope and the Test Plan's focus. */
function context(run: IPrVerifyRun): string[] {
	return [
		run.stacks?.length ? `Stack: ${run.stacks.map(stack => `${stack.label} (${stack.runs})`).join('; ')}. Run what can run locally here; install toolchains only with the repository's own tooling.` : undefined,
		run.scope ? SCOPE_TEXT[run.scope] : undefined,
		run.focus?.length ? `The Test Plan asked to cover:\n${run.focus.map(item => `- ${item}`).join('\n')}` : undefined,
		'If something cannot be checked here (a secret or API key, a paid service, production data, a real device, a simulator runtime that is not installed such as watchOS, special hardware), do not fake it: list it under "blocked" with what it would take, and go on with the rest.',
	].filter((line): line is string => !!line);
}

/** The environment the API lane's variables live in, in the clone's http-client env files. */
export function prEnvName(meta: Pick<IPrTestsMeta, 'number'>): string {
	return `pr-${meta.number}`;
}

function envName(run: IPrVerifyRun): string {
	return prEnvName(run.meta);
}

/** Beside the report: `<report dir>/api/pr-<n>.http`. */
function httpFileFor(run: IPrVerifyRun): string {
	const dir = run.reportPath.replace(/[\\/][^\\/]*$/, '');
	return `${dir}/api/pr-${run.meta.number}.http`;
}

function files(paths: readonly string[], max = 30): string {
	return paths.slice(0, max).map(path => `- ${path}`).join('\n') + (paths.length > max ? `\n- … and ${paths.length - max} more` : '');
}

function worktree(run: IPrVerifyRun): string {
	return run.worktree
		? `Work in the worktree a previous run left at \`${run.worktree}\` if it still exists (update it to the head with \`git -C <worktree> checkout --detach ${run.meta.headSha}\` after fetching); otherwise make a new one:\n\n${worktreeSteps(run.meta)}`
		: worktreeSteps(run.meta);
}

/**
 * Visual QA as the "automate visual QA" workflow runs it: record the app at phone, tablet and
 * desktop sizes, one critic per screen, merge their reports into numbered fixes, then report or fix.
 */
export function buildVisualQaPrompt(run: IPrVerifyRun, autoFix: boolean): string {
	const sizes = PR_VIEWPORTS.map(viewport => `${viewport.id} ${viewport.width}×${viewport.height}`).join(', ');
	return [
		`Run visual QA on ${prLine(run.meta)}: record its screens at several sizes, critique each one, merge the reports into numbered fixes${autoFix ? ' and fix them' : ''}.`,
		'',
		reportHeader(run.reportPath, run.run),
		'',
		...context(run),
		'',
		'1. **Set up** (stage "setup"). ' + worktree(run).replace(/\n/g, '\n   '),
		'   Keep the worktree when you are done: the user may ask you to fix findings later. Install what the app needs and start its dev server in the background (a terminal you can leave running).',
		'2. **Record** (stage "record", with "url" and "worktree"). Open the app in Volt\'s in-app browser (browser_navigate) on the screens these files change:',
		'   ' + files(run.paths).replace(/\n/g, '\n   '),
		`   Capture each screen at ${sizes}: browser_resize to the size, then browser_screenshot of the viewport at the top of the page (and full_page for long pages). Volt records its own copies of the same screens for the user once you reach "critique", so leave the app running at "url".`,
		'3. **Critique** (stage "critique"). Act as an independent critic for each size in turn, set its critic to "running" then "done" with its issue count. Look for overlapping or covered elements, clipped or overflowing text, horizontal scroll, controls too small to tap on the phone, broken alignment or spacing, unreadable contrast, missing states, and console errors.',
		'4. **Merge** (stage "merge"). Merge the critics\' reports: one finding per real problem (a problem seen at several sizes is one finding listing those viewports), numbered from 1 by severity. "box" is the problem\'s rectangle in CSS pixels in the top-of-page screenshot of its first viewport (leave it out when the problem is not in that first screen). Point "file" and "line" at the code that causes it.',
		autoFix
			? '5. **Fix** (stage "fix"). Fix the findings one at a time in the worktree, highest severity first: set "status" to "fixing", change the code, check it in the browser at the finding\'s sizes, then set "status" to "fixed" with "fix". Mark one "wontfix" (with why in "fix") only when it is not a real problem. Make sure the running app shows each fix (reload; restart the dev server if needed), because Volt captures the screens again for the after view.'
			: '5. Leave every finding "open": the user picks which to fix from the Tests tab.',
		'6. Set stage "done" and tell me, in a few lines: how many findings at which sizes, and the worst one. On a dead end, set stage "failed" with "error".',
		'',
		'The report\'s shape:',
		visualSchema(),
		'',
		...REPORT_RULES,
	].join('\n');
}

/** Fix some of visual QA's findings (all the open ones when `ids` is empty). */
export function buildVisualFixPrompt(meta: IPrTestsMeta, reportPath: string, report: IPrVisualReport, ids: readonly number[]): string {
	const findings = report.findings.filter(finding => ids.length ? ids.includes(finding.id) : finding.status === 'open');
	return [
		`Fix ${findings.length === 1 ? `finding ${findings[0].id}` : `these ${findings.length} findings`} from the visual QA of ${prLine(meta)}:`,
		...findings.map(finding => `- Fix ${finding.id} (${finding.viewports.join(', ')}, ${finding.severity}): ${finding.title}. ${finding.detail}${finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ''})` : ''}`),
		'',
		report.worktree ? `Work in the worktree \`${report.worktree}\`; its app should still run at ${report.url ?? 'the url in the report'} (start it again if not).` : `Make a temporary worktree of the head first:\n\n${worktreeSteps(meta)}`,
		`Update \`${reportPath}\` as you go: stage "fix", each finding "fixing" then "fixed" with "fix" (what you changed). Check every fix in Volt's in-app browser at the finding's sizes, and make sure the running app shows it (Volt captures the screens again for the after view). Then set stage "done". Keep every other field of the report as it is.`,
		'',
		...REPORT_RULES,
	].join('\n');
}

const LANE_BRIEFS: Record<PrCaseLaneId, (run: IPrVerifyRun) => string[]> = {
	api: run => [
		`Test the API that ${prLine(run.meta)} changes, so the reviewer can replay every request in Volt Client.`,
		files(run.paths),
		'',
		`Write the requests to \`${httpFileFor(run)}\` in the JetBrains HTTP Client format Volt Client reads: one request per block, separated by \`###\` lines with a name (\`### Create order\`), every host, id and secret as a \`{{variable}}\`. Mint what later requests need with a response handler, e.g. after the login request:`,
		'```http',
		'> {%',
		'  client.global.set("token", response.body.token);',
		'  client.test("logs in", () => client.assert(response.status === 200));',
		'%}',
		'```',
		'then send `Authorization: Bearer {{token}}`. Put a `client.test` in every request for what it must return (status, shape, the field the change is about), and cover the error paths (missing auth, bad input, not found, conflicts).',
		`Read values from the environment "${envName(run)}"; never write a secret into the .http file. List every variable the requests need under "env" (name, description, secret: true for keys and passwords). Values already in the clone's http-client.private.env.json under "${envName(run)}" are set; for a missing secret, add a "blocked" entry with "env" naming it and skip those requests.`,
		'Start the server from the worktree (with its database in a container when it needs one), then send every request: with the volt ide tool\'s http capability when it is there, else curl. One case per request: its name, status, and for a failure what came back. Set "httpFile" to the file\'s path.',
	],
	mobile: run => [
		`Test ${prLine(run.meta)} on a mobile simulator or emulator, as a user would.`,
		files(run.paths),
		'',
		'Find what the app is built with (Expo or React Native, Flutter, NativeScript, native iOS with Xcode, native Android with Gradle, a watchOS target) and build it from the worktree. Use Volt\'s device tools so it shows beside this chat: device_list (pick an iOS simulator for iOS, an Android emulator for Android; never open Simulator.app), device_boot, device_install_app or device_launch_app, then device_snapshot and device_act to tap, type, scroll and check the screens these files change. For Expo use `npx expo run:ios|android` (or Expo Go for a JS-only change); for Flutter `flutter run -d <device>`; for native iOS `xcodebuild -scheme <scheme> -destination "platform=iOS Simulator,name=<device>"`; for Android `./gradlew installDebug`.',
		'Run the platform\'s own tests too (jest, flutter test, XCTest, ./gradlew test, Maestro or Detox flows when the repository has them). A watchOS target needs a watchOS simulator runtime: when it is not installed, put it under "blocked" (kind "tool"). Anything that needs a real device (Bluetooth, NFC, camera, push notifications, in-app purchases) goes under "blocked" (kind "device"). One case per screen or flow.',
	],
	services: run => [
		`Run the integration tests of ${prLine(run.meta)} against real services in containers.`,
		files(run.paths),
		'',
		'Find the services the change talks to (Postgres, MySQL, MongoDB, Redis, Kafka, RabbitMQ, Elasticsearch, S3 via MinIO, others) from its config, docker-compose files and code. Start each in a throwaway container (the volt docker_ensure tool when it is there, else `docker run -d --rm` on a free port, or the repository\'s compose file with a project name of its own), point the app at them with environment variables, apply migrations and seed data, then run the integration tests and the changed paths against them: reads, writes, transactions, constraint violations, reconnects. Stop and remove every container you started. One case per behaviour. When Docker is not available, say so under "blocked" (kind "tool").',
	],
	hardware: run => [
		`Test the firmware or hardware-facing code in ${prLine(run.meta)} in a simulator.`,
		files(run.paths),
		'',
		'Build it from the worktree with its own toolchain (PlatformIO, Arduino CLI, Zephyr west, ESP-IDF, CMake with the board\'s toolchain). Run what runs off the board: host-side unit tests (`pio test -e native`, ctest), and the firmware in an emulator when one fits (QEMU, Renode, Wokwi CLI, simavr). Drive inputs and check outputs, timing and error handling. What needs the physical board, a sensor or an oscilloscope goes under "blocked" (kind "device") with what a person should check. One case per behaviour.',
	],
	browser: run => [
		`Write and run browser end-to-end tests for ${prLine(run.meta)}, covering the user flows these files change:`,
		files(run.paths),
		'',
		'Start the app from the worktree and drive each flow in Volt\'s in-app browser with browser_run: real clicks and typing, and assert steps that wait for what the user should see (text, values, no console errors, no failed requests, no overflow). Cover the happy path, empty and long input, wrong input, and going back. One case per flow. If the repository already has a browser test runner (Playwright, Cypress), also add the flows there in its style and run them.',
	],
	cli: run => [
		`Write and run end-to-end tests of the command line in ${prLine(run.meta)}, covering the commands these files change:`,
		files(run.paths),
		'',
		'Build it in the worktree and drive the CLI in a tmux session (`tmux new-session -d -s pr-check`, `tmux send-keys`, `tmux capture-pane -p`), so interactive prompts, colours and progress output are exercised as a user sees them. For each command: typical input, edge cases (empty, very long, unicode, paths with spaces), bad input (unknown flags, missing arguments, wrong types), and piping. Check output, exit codes and error messages. One case per command and input.',
	],
	data: run => [
		`Test how ${prLine(run.meta)} handles data, with many kinds and volumes of it. These files change how data is read, stored or transformed:`,
		files(run.paths),
		'',
		'In the worktree, generate data sets for the changed code: empty, typical, edge values (nulls, unicode, very long fields, dates at boundaries), malformed (missing fields, wrong types, bad encodings), and large (enough rows to show time and memory: put the time in "ms"). For migrations, apply and roll back on a copy. Run the changed code or its tests over each. One case per data set.',
	],
	unit: run => [
		`Run the unit and integration tests of ${prLine(run.meta)} and report them.`,
		run.paths.length ? `The pull request changes these tests; run them first, then the suites that cover the changed code:\n${files(run.paths)}` : 'Find the suites that cover the changed code and run them.',
		'',
		'Install what the tests need in the worktree and run the repository\'s own test commands (its README, package scripts, CI workflows say how). One case per failing test with its assertion and file:line; count the rest.',
	],
};

/** Browser end-to-end, CLI, data or unit tests, run by the review agent into the lane's report. */
export function buildLanePrompt(lane: PrCaseLaneId, run: IPrVerifyRun, autoFix: boolean): string {
	return [
		...LANE_BRIEFS[lane](run),
		'',
		...context(run),
		'',
		reportHeader(run.reportPath, run.run),
		'',
		`Stages: "setup" while you make the worktree and install (${run.worktree ? 'reuse the one below if it exists' : 'see below'}), "run" while cases run, "report" once every case is in${autoFix ? ', "fix" while you fix the failures the pull request caused (set "fixed": true on each and run it again)' : ''}, then "done" (or "failed" with "error").`,
		'',
		worktree(run),
		'Keep the worktree when you are done: the user may ask you to fix failures later.',
		'',
		'The report\'s shape:',
		laneSchema(),
		'',
		...REPORT_RULES,
		'Then tell me in a few lines what passed, what failed and why.',
	].join('\n');
}

/** Fix a lane's failing cases (all of them when `names` is empty). */
export function buildLaneFixPrompt(meta: IPrTestsMeta, reportPath: string, report: IPrLaneReport, names: readonly string[]): string {
	const failing = report.cases.filter(item => item.status === 'fail' && !item.fixed && (!names.length || names.includes(item.name)));
	return [
		`Fix ${failing.length === 1 ? 'this failing case' : `these ${failing.length} failing cases`} of ${prLine(meta)}:`,
		...failing.map(item => `- ${item.name}${item.detail ? `: ${item.detail}` : ''}${item.file ? ` (${item.file}${item.line ? `:${item.line}` : ''})` : ''}`),
		'',
		report.worktree ? `Work in the worktree \`${report.worktree}\`.` : `Make a temporary worktree of the head first:\n\n${worktreeSteps(meta)}`,
		'For each: find the root cause, say whether the pull request caused it, fix the code (not the test, unless the test is wrong), and run the case again.',
		`Update \`${reportPath}\`: stage "fix" while you work, set "fixed": true on each case you fixed and its new "status", then stage "done". Keep every other field as it is.`,
		'',
		...REPORT_RULES,
	].join('\n');
}

//#endregion

//#region Proofs

export type PrProofPreset = 'walkthrough' | 'screens' | 'beforeAfter' | 'repro';

/** What each preset asks the proof to show. */
export const PR_PROOF_PRESETS: Record<PrProofPreset, string> = {
	walkthrough: 'A narrated walkthrough video of the change: start where a user starts, go through every flow the pull request changes, and end on the result. One chapter per flow.',
	screens: 'A screenshot of every screen the pull request changes, at phone, tablet and desktop sizes (viewport phone 390×844, tablet 820×1180, desktop 1440×900).',
	beforeAfter: 'Before and after: the same screens and flows on the base branch and on the head, side by side. Give each pair the same "group", the base side "before" and the head side "after".',
	repro: 'Proof that the bug this pull request fixes is fixed: a short video reproducing it on the base branch, and the same steps on the head showing it no longer happens.',
};

function proofSchema(): string {
	return [
		'```json',
		'{',
		'  "run": "<the run id above>",',
		'  "stage": "setup | record | edit | done | failed",',
		'  "note": "one short line on what you are doing now",',
		'  "request": "what the user asked the proof to show",',
		'  "worktree": "/abs/path/of/the/worktree",',
		'  "summary": "two sentences a reviewer reads first: what the proof shows",',
		'  "items": [',
		'    { "id": "1", "kind": "video", "title": "Checkout flow on the head", "caption": "what to watch for", "path": "/abs/path/to/proofs/walkthrough.webm",',
		'      "chapters": [{ "at": 0, "label": "Open the cart" }, { "at": 12.5, "label": "Pay" }] },',
		'    { "id": "2", "kind": "image", "title": "Cart on a phone", "caption": "the total no longer wraps", "viewport": "phone",',
		'      "capture": { "url": "http://localhost:5173/cart", "width": 390, "height": 844, "fullPage": false }, "side": "after", "group": "cart" }',
		'  ],',
		'  "error": "only when stage is failed"',
		'}',
		'```',
	].join('\n');
}

/**
 * Proof the change works, recorded for the reviewer: videos the agent records of Volt's window
 * (window_record_start / window_record_stop) and screenshots Volt captures for it.
 */
export function buildProofPrompt(run: IPrVerifyRun, request: string, proofsDir: string): string {
	return [
		`Record proof for ${prLine(run.meta)} so a reviewer can see it work without running it.`,
		'',
		`What the proof should show: ${request}`,
		'',
		reportHeader(run.reportPath, run.run),
		`Put every file in \`${proofsDir}\`.`,
		'',
		'1. **Set up** (stage "setup"). ' + worktree(run).replace(/\n/g, '\n   '),
		'   Keep the worktree when you are done. Start the app (or build the CLI) from it in the background. For a before/after, make a second worktree of the base branch the same way and run it on another port.',
		'2. **Record** (stage "record"). The changed files:',
		'   ' + files(run.paths).replace(/\n/g, '\n   '),
		'   - Videos: open the app in Volt\'s in-app browser (browser_navigate; a CLI in a terminal), start window_record_start with a max_seconds that fits, go through the steps at a calm pace with browser_run (pause a second on each result), then window_record_stop. It returns the .webm path: copy the file into the folder above and list it as a "video" item with chapters (seconds into the video, one per step). Keep each video under two minutes.',
		'   - Screenshots: you cannot save the images your screenshot tool returns, so list each one as an "image" item with "capture" (url, width, height, fullPage) and leave out "path". Once you reach stage "edit", Volt opens each url in this chat\'s browser at that size and captures it into the folder, so record every video before "edit" and leave the app running when you finish.',
		'   Add each item to the report as soon as it exists, so the reviewer watches the proof arrive.',
		'3. **Edit** (stage "edit"). Give every item a title a reviewer understands and a caption that says what to look at. Order the items the way a reviewer should watch them. Write "summary".',
		'4. Set stage "done" and tell me in a few lines what the proof shows. On a dead end, set stage "failed" with "error".',
		'',
		'The report\'s shape:',
		proofSchema(),
		'',
		...REPORT_RULES,
	].join('\n');
}

/** Redo the proof items the reviewer flagged, with their notes. */
export function buildProofRedoPrompt(meta: IPrTestsMeta, reportPath: string, report: IPrProofReport, flagged: readonly { readonly item: IPrProofItem; readonly note: string }[]): string {
	return [
		`The reviewer flagged ${flagged.length === 1 ? 'one proof item' : `${flagged.length} proof items`} of ${prLine(meta)}:`,
		...flagged.map(({ item, note }) => `- Item ${item.id} (${item.kind}, "${item.title}"): ${note || 'redo it'}`),
		'',
		report.worktree ? `Work in the worktree \`${report.worktree}\` (start the app again if it stopped).` : `Make a temporary worktree of the head first:\n\n${worktreeSteps(meta)}`,
		'If a note shows a real problem in the change, say so first and propose the fix. Otherwise record those items again the same way as before (videos with window_record_start/stop, images as "capture" requests), replace them in the report under the same ids, and keep every other field as it is.',
		`Report: \`${reportPath}\`. Stage "record" while you work, then "done".`,
		'',
		...REPORT_RULES,
	].join('\n');
}

//#endregion

//#region Test Plan

export type PrPriority = 'high' | 'medium' | 'low';

/** A check the Test Plan recommends; nothing runs until the user picks it. */
export interface IPrRecommendation {
	readonly id: string;
	readonly title: string;
	/** Which lane runs it. */
	readonly lane: PrAgentLaneId;
	readonly scope: PrScope;
	readonly priority: PrPriority;
	/** Why the change needs it: what could break. */
	readonly why: string;
}

export interface IPrAffectedArea {
	readonly title: string;
	readonly why: string;
	readonly paths: readonly string[];
}

export interface IPrTestPlan {
	readonly summary: string;
	readonly risk: PrPriority;
	readonly areas: readonly IPrAffectedArea[];
	readonly recommendations: readonly IPrRecommendation[];
	readonly blocked: readonly IPrBlocker[];
}

export const PR_PLAN_SYSTEM_PROMPT = [
	'You plan how to verify a pull request for a code reviewer.',
	'You answer with one JSON object and nothing else: no prose before or after it, no code fence.',
].join(' ');

export interface IPrPlanFile {
	readonly path: string;
	readonly additions: number;
	readonly deletions: number;
	readonly patch?: string;
}

const PLAN_PATCH_BUDGET = 24_000;

/**
 * Asks for the checks this change needs beyond its own tests: what it can affect (callers, other
 * services, data, clients), the checks to run for each, scoped to the PR, the feature, the
 * integrations or end to end, and what cannot be checked here.
 */
export function buildPrPlanPrompt(meta: IPrTestsMeta, files: readonly IPrPlanFile[], kinds: readonly PrProjectKind[], stacks: readonly IPrStack[]): string {
	let budget = PLAN_PATCH_BUDGET;
	const diffs: string[] = [];
	for (const file of files) {
		if (!file.patch || budget <= 0) {
			continue;
		}
		const patch = file.patch.length > budget ? `${file.patch.slice(0, budget)}\n…` : file.patch;
		budget -= patch.length;
		diffs.push(`--- ${file.path}\n${patch}`);
	}
	return [
		`Plan the verification of ${prLine(meta)}.`,
		meta.body ? `Its description:\n${oneLine(meta.body, 1200)}` : undefined,
		'',
		`Project kinds: ${kinds.join(', ') || 'unknown'}. Stack: ${stacks.map(stack => stack.label).join(', ') || 'unknown'}.`,
		'Changed files:',
		...files.map(file => `- ${file.path} (+${file.additions} \u2212${file.deletions})`),
		diffs.length ? `\nDiffs (cut to fit):\n${diffs.join('\n\n')}` : undefined,
		'',
		'Think about what this change can affect beyond the lines it touches: callers of changed functions, other modules and services, the API contract and its clients, stored data and migrations, configuration, performance, security, other platforms (web, mobile, watch, desktop), and the tests that should exist.',
		'',
		'Answer with this JSON:',
		'{',
		'  "summary": "two sentences: what the change does and where the risk is",',
		'  "risk": "high | medium | low",',
		'  "areas": [{ "title": "an affected area", "why": "how the change reaches it", "paths": ["files"] }],',
		'  "recommendations": [{ "id": "short-kebab-id", "title": "the check, imperative", "lane": "visual | proof | browser | api | mobile | cli | data | services | hardware | unit", "scope": "pr | feature | integration | e2e", "priority": "high | medium | low", "why": "what could break without it" }],',
		'  "blocked": [{ "what": "a check that cannot run here", "needs": "what it would take", "kind": "secret | device | service | data | tool | access | other", "env": "ENV_NAME when a value would unblock it" }]',
		'}',
		'Give 3 to 10 recommendations, most important first, each something an agent can do in a worktree of the head. Pick the lane that runs it. Leave out checks CI already covers unless they failed.',
	].filter(line => line !== undefined).join('\n');
}

const LANE_IDS: readonly PrAgentLaneId[] = ['visual', 'proof', 'browser', 'api', 'mobile', 'cli', 'data', 'services', 'hardware', 'unit'];

/** The plan in a model's answer, read leniently; undefined when it holds none. */
export function parsePrPlan(text: string): IPrTestPlan | undefined {
	const value = extractJsonObject(text);
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const recommendations: IPrRecommendation[] = [];
	const seen = new Set<string>();
	arr(record.recommendations).forEach((item, index) => {
		if (!item || typeof item !== 'object') {
			return;
		}
		const entry = item as Record<string, unknown>;
		const title = str(entry.title, 200);
		const lane = oneOf(entry.lane, LANE_IDS);
		if (!title || !lane) {
			return;
		}
		let id = (str(entry.id, 60) ?? `check-${index + 1}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
		while (seen.has(id)) {
			id = `${id}-${index + 1}`;
		}
		seen.add(id);
		recommendations.push({ id, title, lane, scope: oneOf(entry.scope, PR_SCOPES) ?? 'pr', priority: oneOf(entry.priority, ['high', 'medium', 'low'] as const) ?? 'medium', why: str(entry.why, 400) ?? '' });
	});
	const areas: IPrAffectedArea[] = [];
	for (const item of arr(record.areas)) {
		if (item && typeof item === 'object') {
			const entry = item as Record<string, unknown>;
			const title = str(entry.title, 160);
			if (title) {
				areas.push({ title, why: str(entry.why, 400) ?? '', paths: arr(entry.paths).map(path => str(path, 300)).filter((path): path is string => !!path).slice(0, 8) });
			}
		}
	}
	const blocked: IPrBlocker[] = [];
	for (const item of arr(record.blocked)) {
		if (item && typeof item === 'object') {
			const entry = item as Record<string, unknown>;
			const what = str(entry.what, 200);
			if (what) {
				blocked.push({ what, needs: str(entry.needs, 300) ?? '', kind: oneOf(entry.kind, ['secret', 'device', 'service', 'data', 'tool', 'access', 'other'] as const) ?? 'other', env: str(entry.env, 80) });
			}
		}
	}
	const summary = str(record.summary, 600);
	if (!summary && !recommendations.length) {
		return undefined;
	}
	return { summary: summary ?? '', risk: oneOf(record.risk, ['high', 'medium', 'low'] as const) ?? 'medium', areas: areas.slice(0, 12), recommendations: recommendations.slice(0, 12), blocked: blocked.slice(0, 12) };
}

//#endregion

//#region AI mode

/** What a sample runs: a lane of the tab (its report shows the result), the Test Plan, or a free question to the agent. */
export type PrSampleLane = PrAgentLaneId | 'plan' | 'chat';

const SAMPLE_LANES: readonly PrSampleLane[] = [...LANE_IDS, 'plan', 'chat'];

/** One thing to ask the Tests tab's agent, written for this pull request. */
export interface IPrTestSample {
	readonly id: string;
	/** Imperative, a few words: "Test the CLI's new --json flag". */
	readonly title: string;
	/** One line on what it checks or produces. */
	readonly detail: string;
	readonly lane: PrSampleLane;
	/** What the agent is asked, in full. */
	readonly request: string;
}

export const PR_SAMPLES_SYSTEM_PROMPT = [
	'You suggest what a code reviewer could ask a testing agent to do for one pull request.',
	'You answer with one JSON object and nothing else: no prose before or after it, no code fence.',
].join(' ');

/** Asks for 4 to 6 requests that fit this change: tests to run, proof to record, APIs to call. */
export function buildPrSamplesPrompt(meta: IPrTestsMeta, files: readonly IPrPlanFile[], kinds: readonly PrProjectKind[], stacks: readonly IPrStack[], lanes: readonly PrLaneId[]): string {
	let budget = 8_000;
	const diffs: string[] = [];
	for (const file of files) {
		if (!file.patch || budget <= 0) {
			continue;
		}
		const patch = file.patch.length > budget ? `${file.patch.slice(0, budget)}\n…` : file.patch;
		budget -= patch.length;
		diffs.push(`--- ${file.path}\n${patch}`);
	}
	const usable = lanes.filter(lane => (SAMPLE_LANES as readonly string[]).includes(lane));
	return [
		`Suggest what to ask a testing agent for ${prLine(meta)}.`,
		meta.body ? `Its description:\n${oneLine(meta.body, 600)}` : undefined,
		`Project kinds: ${kinds.join(', ') || 'unknown'}. Stack: ${stacks.map(stack => stack.label).join(', ') || 'unknown'}.`,
		'Changed files:',
		...files.slice(0, 40).map(file => `- ${file.path} (+${file.additions} \u2212${file.deletions})`),
		diffs.length ? `\nDiffs (cut to fit):\n${diffs.join('\n\n')}` : undefined,
		'',
		'The agent works in a worktree of the head and can: run the suites, drive the app in a browser at phone/tablet/desktop sizes, drive a CLI in tmux, call the API with chained requests (mint a token, keep it in a variable), build a mobile app on a simulator, run services in containers, record a proof video or screenshots, compare the base branch with the head.',
		`Lanes it can report into: ${usable.join(', ')}, plus "plan" (what else the change can affect) and "chat" (an answer in the chat, no report).`,
		'',
		'Answer with this JSON:',
		'{ "samples": [{ "title": "imperative, at most 6 words, naming this change\'s real thing (a command, a screen, an endpoint)", "detail": "one short line: what it checks or produces", "lane": "one lane above", "request": "the full request to the agent, two or three sentences, specific to these files" }] }',
		'Give 4 to 6 samples, most useful first, each different in kind (a test run, a proof video or before/after screenshots, an edge case, an API or CLI check, a risk the change could cause). Never suggest something this project cannot do.',
	].filter(line => line !== undefined).join('\n');
}

/** The samples in a model's answer, read leniently; undefined when it holds none. */
export function parsePrSamples(text: string): IPrTestSample[] | undefined {
	const value = extractJsonObject(text);
	const list = value && typeof value === 'object' && !Array.isArray(value) ? arr((value as Record<string, unknown>).samples) : [];
	const samples: IPrTestSample[] = [];
	for (const item of list) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const entry = item as Record<string, unknown>;
		const title = str(entry.title, 80);
		const request = str(entry.request, 800);
		if (!title || !request) {
			continue;
		}
		samples.push({ id: `s${samples.length + 1}`, title, detail: str(entry.detail, 160) ?? '', lane: oneOf(entry.lane, SAMPLE_LANES) ?? 'chat', request });
	}
	return samples.length ? samples.slice(0, 6) : undefined;
}

/** Samples that fit the lanes when the model gives none. */
export function fallbackPrSamples(meta: Pick<IPrTestsMeta, 'number'>, lanes: readonly PrLaneId[]): IPrTestSample[] {
	const all: Record<PrAgentLaneId | 'plan', Omit<IPrTestSample, 'id' | 'lane'>> = {
		plan: { title: 'Find what else this can break', detail: 'Callers, services, data and clients the change reaches', request: `Find what pull request #${meta.number} can affect beyond the lines it changes, and which checks it needs.` },
		unit: { title: 'Run the tests that cover it', detail: 'The changed tests first, then the suites around them', request: 'Run the tests that cover the changed code, the changed tests first, and report every failure with its cause.' },
		proof: { title: 'Record a walkthrough video', detail: 'A short video of every flow the change touches', request: PR_PROOF_PRESETS.walkthrough },
		visual: { title: 'Check every screen size', detail: 'Phone, tablet and desktop, with numbered fixes', request: 'Check the screens this change touches at phone, tablet and desktop sizes and list what looks wrong.' },
		browser: { title: 'Click through the changed flows', detail: 'Real clicks and typing, edge input, going back', request: 'Drive the flows this change touches in the browser, including empty, long and wrong input.' },
		api: { title: 'Call every changed endpoint', detail: 'Chained requests in Volt Client, with auth', request: 'Call every endpoint this change touches as replayable requests, including the error paths.' },
		cli: { title: 'Try the commands in a terminal', detail: 'Typical, edge and bad input, exit codes', request: 'Run the commands this change touches in tmux with typical, edge and bad input, and check output and exit codes.' },
		mobile: { title: 'Run it on a simulator', detail: 'Build the app and tap through the changed screens', request: 'Build the app on a simulator and go through the screens this change touches.' },
		data: { title: 'Feed it odd and large data', detail: 'Empty, malformed and large inputs, with timings', request: 'Run the changed data code over empty, edge, malformed and large data sets, with timings.' },
		services: { title: 'Test against real services', detail: 'Databases and queues in throwaway containers', request: 'Run the integration paths of this change against its services in throwaway containers.' },
		hardware: { title: 'Run the firmware in a simulator', detail: 'Host tests and an emulator run', request: 'Build the firmware and run its host tests and an emulator run for the changed code.' },
	};
	const order: (PrAgentLaneId | 'plan')[] = ['unit', 'proof', 'visual', 'browser', 'api', 'cli', 'mobile', 'services', 'data', 'hardware', 'plan'];
	return order.filter(lane => lane === 'plan' || lanes.includes(lane)).slice(0, 5).map((lane, index) => ({ id: `f${index + 1}`, lane, ...all[lane] }));
}

/**
 * What the Tests tab's agent reads with every message in AI mode: where each lane's report goes and
 * its shape, so a request typed in the chat lands in the tab as results.
 */
export function buildAiModeGuide(meta: IPrTestsMeta, reportDir: string, lanes: readonly PrLaneId[]): string {
	const agentLanes = lanes.filter((lane): lane is PrAgentLaneId => LANE_IDS.includes(lane as PrAgentLaneId));
	return [
		`This chat is the testing agent of Volt's Tests tab for ${prLine(meta)}. The tab shows results the agent writes as JSON reports, one per lane, in \`${reportDir}\`:`,
		...agentLanes.map(lane => `- ${lane}: \`${reportDir}/${prReportFile(lane)}\``),
		'For a request to test, check, record or reproduce something, pick the lane that fits, work in a worktree of the head, and write that lane\'s report as you go (replace the whole file each time, a new "run" id per request). Lane reports use this shape (visual QA and proofs add "critics"/"findings" and "items"; reuse an existing report\'s shape when unsure):',
		laneSchema(),
		'Proof items (videos and screenshots) go in the proof lane\'s report under "items", with files in the report folder\'s `proofs/` folder.',
		'A question about the change needs no report: answer in the chat.',
	].join('\n');
}

//#endregion
