/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { parse as parseJsonc } from '../../../../../base/common/json.js';
import { basename, dirname, isEqualOrParent, joinPath, relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { QueryBuilder } from '../../../../services/search/common/queryBuilder.js';
import { ISearchService } from '../../../../services/search/common/search.js';

/** What a project knows how to run, by its build tool or package manager. */
export type ProjectScriptTool =
	| 'npm' | 'deno' | 'go' | 'cargo' | 'python' | 'django' | 'make' | 'just' | 'task' | 'gradle' | 'maven' | 'dotnet'
	| 'flutter' | 'dart' | 'swift' | 'composer' | 'laravel' | 'ruby' | 'rails' | 'mix' | 'compose' | 'cmake' | 'zig' | 'stack' | 'cabal';

export interface IProjectScript {
	readonly name: string;
	/** What it does: the script's command line, or a short note (Install). */
	readonly detail: string;
	/** The shell command that runs it from the project folder. */
	readonly run: string;
	/** The same command, to run in its manifest's folder. */
	readonly command: string;
	/** Not one of the project's own scripts (npm's Install, a dependency install): drawn quieter. */
	readonly extra?: boolean;
}

/** One file that defines scripts: a package.json (a monorepo has several), go.mod, a Makefile, Cargo.toml, … */
export interface IProjectScriptPackage {
	/** Its path from the project folder (`package.json`, `apps/web/package.json`). */
	readonly label: string;
	/** The manifest's folder, from the project folder ('' at its root). */
	readonly dir: string;
	readonly resource: URI;
	readonly scripts: readonly IProjectScript[];
}

export interface IProjectScriptGroup {
	readonly tool: ProjectScriptTool;
	readonly label: string;
	readonly packages: readonly IProjectScriptPackage[];
}

/** How many manifests one read looks at, all tools together (this repo has about 170 package.json files outside its ignore files). */
const MAX_MANIFESTS = 600;
const MAX_PARSED_NAMES = 100;

/** A word as one shell argument: as is when plain (`dev`, `test:unit`, `apps/web`), else single-quoted. */
export function shellWord(word: string): string {
	return /^[\w:.@/+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** `command` run in `dir` (relative to the project folder), in a subshell so the terminal stays where it was. */
export function inFolder(dir: string, command: string): string {
	return dir ? `(cd ${shellWord(dir)} && ${command})` : command;
}

//#region Parsers

/** The string entries of a JSON (or JSONC) object's `key`, like package.json's scripts or deno.json's tasks. */
export function parseJsonEntries(content: string, key: string): { readonly name: string; readonly command: string }[] | undefined {
	let parsed: unknown;
	try {
		parsed = parseJsonc(content);
	} catch {
		return undefined;
	}
	const raw = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>)[key] : undefined;
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const entries = Object.entries(raw as Record<string, unknown>)
		.map(([name, value]) => ({ name, command: typeof value === 'string' ? value : Array.isArray(value) ? value.filter(part => typeof part === 'string').join(' && ') : typeof value === 'object' && value && typeof (value as { command?: unknown }).command === 'string' ? (value as { command: string }).command : '' }))
		.filter(entry => entry.command);
	return entries.length ? entries : undefined;
}

/** The scripts of a package.json, or undefined when it is not one or has none. */
export function parsePackageScripts(content: string): { readonly name: string; readonly command: string }[] | undefined {
	return parseJsonEntries(content, 'scripts');
}

function addName(names: string[], name: string): boolean {
	if (!names.includes(name)) {
		names.push(name);
	}
	return names.length < MAX_PARSED_NAMES;
}

/**
 * A Makefile's targets, in file order: rule names at the start of a line, not special targets
 * (`.PHONY`), pattern rules (`%.o`), variables (`A := b`) or file paths.
 */
export function parseMakeTargets(content: string): string[] {
	const targets: string[] = [];
	for (const line of content.split(/\r?\n/)) {
		const match = /^([A-Za-z0-9_][A-Za-z0-9_.-]*(?:\s+[A-Za-z0-9_][A-Za-z0-9_.-]*)*)\s*:(?![:=])/.exec(line);
		if (match && !match[1].split(/\s+/).every(target => addName(targets, target))) {
			break;
		}
	}
	return targets;
}

/** A justfile's recipes: `name args…:` at the start of a line, not settings, aliases or assignments. */
export function parseJustRecipes(content: string): string[] {
	const recipes: string[] = [];
	for (const line of content.split(/\r?\n/)) {
		if (/^(set|alias|export|import|mod)\s/.test(line)) {
			continue;
		}
		const match = /^@?([A-Za-z_][\w-]*)(?:\s+[^:]*)?:(?!=)/.exec(line);
		if (match && !addName(recipes, match[1])) {
			break;
		}
	}
	return recipes;
}

/** A Taskfile's tasks: the keys one level under `tasks:`. */
export function parseTaskfileTasks(content: string): string[] {
	const tasks: string[] = [];
	let inTasks = false;
	let indent: number | undefined;
	for (const line of content.split(/\r?\n/)) {
		if (/^tasks:\s*$/.test(line)) {
			inTasks = true;
			continue;
		}
		if (!inTasks || !line.trim() || /^\s*#/.test(line)) {
			continue;
		}
		const lead = /^(\s*)/.exec(line)![1].length;
		if (lead === 0) {
			break;
		}
		indent ??= lead;
		const match = lead === indent ? /^\s*['"]?([\w:.-]+)['"]?:/.exec(line) : null;
		if (match && !addName(tasks, match[1])) {
			break;
		}
	}
	return tasks;
}

/** A Rakefile's tasks: `task :name`, `task name:`, `task "name"`. */
export function parseRakeTasks(content: string): string[] {
	const tasks: string[] = [];
	for (const match of content.matchAll(/^\s*task\s+(?::([\w:]+)|['"]([\w:]+)['"]|([\w]+):)/gm)) {
		if (!addName(tasks, match[1] ?? match[2] ?? match[3])) {
			break;
		}
	}
	return tasks;
}

/** The keys of a TOML table (`[project.scripts]`), up to the next table. */
export function parseTomlTableKeys(content: string, table: string): string[] {
	const keys: string[] = [];
	let inTable = false;
	for (const line of content.split(/\r?\n/)) {
		const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
		if (header) {
			inTable = header[1].trim() === table;
			continue;
		}
		const key = inTable ? /^\s*["']?([\w.:-]+)["']?\s*=/.exec(line) : null;
		if (key && !addName(keys, key[1])) {
			break;
		}
	}
	return keys;
}

//#endregion

/** A tool's manifest found in the project, and what reading it needs. */
interface IManifestContext {
	readonly manifest: URI;
	/** The manifest's folder, from the project folder ('' at its root). */
	readonly dir: string;
	read(): Promise<string>;
	/** Whether `name` exists beside the manifest (or, failing that, at the project folder for lockfiles). */
	exists(name: string, orProjectRoot?: boolean): Promise<boolean>;
}

/** A script as its detector finds it: `run` is for its own folder until readProjectScripts places it. */
type IDetectedScript = Omit<IProjectScript, 'command'>;

interface IToolDetector {
	readonly tool: ProjectScriptTool;
	readonly label: string;
	/** File names (or `*.ext`) that mark it, at any depth. */
	readonly files: readonly string[];
	/** Only the outermost manifest of a tree counts (a Gradle or Cargo workspace's modules are not projects of their own). */
	readonly outermost?: boolean;
	scripts(context: IManifestContext): Promise<IDetectedScript[] | undefined>;
}

const cmd = (name: string, run: string, extra?: boolean): IDetectedScript => ({ name, detail: run, run, extra });
const named = (names: readonly string[], prefix: string): IDetectedScript[] => names.map(name => cmd(name, `${prefix} ${shellWord(name)}`));

async function firstExisting(context: IManifestContext, candidates: readonly (readonly [string, string])[], fallback: string, orProjectRoot = true): Promise<string> {
	for (const [file, value] of candidates) {
		if (await context.exists(file, orProjectRoot)) {
			return value;
		}
	}
	return fallback;
}

const DETECTORS: readonly IToolDetector[] = [
	{
		tool: 'npm', label: localize('voltAgent.scripts.npm', "NPM Scripts"), files: ['package.json'],
		async scripts(context) {
			const scripts = parsePackageScripts(await context.read());
			if (!scripts) {
				return undefined;
			}
			const runner = await firstExisting(context, [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']], 'npm');
			return [
				...scripts.map(script => ({ name: script.name, detail: script.command, run: `${runner} run ${shellWord(script.name)}` })),
				{ name: 'install', detail: localize('voltAgent.scripts.install', "install dependencies from package.json"), run: `${runner} install`, extra: true },
			];
		},
	},
	{
		tool: 'deno', label: localize('voltAgent.scripts.deno', "Deno Tasks"), files: ['deno.json', 'deno.jsonc'],
		async scripts(context) {
			return parseJsonEntries(await context.read(), 'tasks')?.map(task => ({ name: task.name, detail: task.command, run: `deno task ${shellWord(task.name)}` }));
		},
	},
	{
		tool: 'go', label: localize('voltAgent.scripts.go', "Go"), files: ['go.mod'],
		async scripts() {
			return [cmd('run', 'go run .'), cmd('build', 'go build ./...'), cmd('test', 'go test ./...'), cmd('vet', 'go vet ./...'), cmd('tidy', 'go mod tidy', true)];
		},
	},
	{
		tool: 'cargo', label: localize('voltAgent.scripts.cargo', "Cargo"), files: ['Cargo.toml'], outermost: true,
		async scripts() {
			return ['run', 'build', 'test', 'check', 'clippy', 'fmt'].map(name => cmd(name, `cargo ${name}`));
		},
	},
	{
		tool: 'python', label: localize('voltAgent.scripts.python', "Python"), files: ['pyproject.toml', 'requirements.txt'],
		async scripts(context) {
			const file = basename(context.manifest);
			if (file === 'requirements.txt') {
				// A pyproject.toml beside it speaks for the project.
				return await context.exists('pyproject.toml') ? undefined : [cmd('install', 'pip install -r requirements.txt', true)];
			}
			const content = await context.read();
			const manager = await firstExisting(context, [['uv.lock', 'uv'], ['poetry.lock', 'poetry'], ['pdm.lock', 'pdm']], /\[tool\.poetry\]/.test(content) ? 'poetry' : 'pip');
			const run = manager === 'pip' ? '' : `${manager} run `;
			const scripts: IDetectedScript[] = [
				...named(parseTomlTableKeys(content, 'project.scripts'), run.trim() || ''),
				...named(parseTomlTableKeys(content, 'tool.poetry.scripts'), 'poetry run'),
				...named(parseTomlTableKeys(content, 'tool.pdm.scripts'), 'pdm run'),
				...named(parseTomlTableKeys(content, 'tool.poe.tasks'), 'poe'),
				...named(parseTomlTableKeys(content, 'tool.hatch.envs.default.scripts'), 'hatch run'),
			].map(script => script.run.startsWith(' ') ? { ...script, run: script.run.trim(), detail: script.detail.trim() } : script);
			if (/pytest/.test(content)) {
				scripts.push(cmd('test', `${run}pytest`));
			}
			scripts.push(cmd('install', manager === 'uv' ? 'uv sync' : manager === 'poetry' ? 'poetry install' : manager === 'pdm' ? 'pdm install' : 'pip install -e .', true));
			return scripts;
		},
	},
	{
		tool: 'django', label: localize('voltAgent.scripts.django', "Django"), files: ['manage.py'],
		async scripts(context) {
			const python = await firstExisting(context, [['uv.lock', 'uv run python'], ['poetry.lock', 'poetry run python']], 'python');
			return ['runserver', 'migrate', 'makemigrations', 'test', 'shell', 'createsuperuser'].map(name => cmd(name, `${python} manage.py ${name}`));
		},
	},
	{
		tool: 'make', label: localize('voltAgent.scripts.make', "Make Targets"), files: ['Makefile', 'makefile', 'GNUmakefile'],
		async scripts(context) {
			const targets = parseMakeTargets(await context.read());
			return targets.length ? named(targets, 'make') : undefined;
		},
	},
	{
		tool: 'just', label: localize('voltAgent.scripts.just', "Just Recipes"), files: ['justfile', 'Justfile', '.justfile'],
		async scripts(context) {
			const recipes = parseJustRecipes(await context.read());
			return recipes.length ? named(recipes, 'just') : undefined;
		},
	},
	{
		tool: 'task', label: localize('voltAgent.scripts.task', "Taskfile Tasks"), files: ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml', 'taskfile.yaml'],
		async scripts(context) {
			const tasks = parseTaskfileTasks(await context.read());
			return tasks.length ? named(tasks, 'task') : undefined;
		},
	},
	{
		tool: 'gradle', label: localize('voltAgent.scripts.gradle', "Gradle"), files: ['settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts'], outermost: true,
		async scripts(context) {
			const content = await context.read();
			const gradle = await context.exists('gradlew') ? './gradlew' : 'gradle';
			const tasks = ['build', 'test', 'clean'];
			if (/com\.android\.application/.test(content)) {
				tasks.unshift('installDebug', 'assembleDebug');
			}
			if (/org\.springframework\.boot/.test(content)) {
				tasks.unshift('bootRun');
			} else if (/\bapplication\b/.test(content)) {
				tasks.unshift('run');
			}
			return tasks.map(task => cmd(task, `${gradle} ${task}`)).concat(cmd('tasks', `${gradle} tasks`, true));
		},
	},
	{
		tool: 'maven', label: localize('voltAgent.scripts.maven', "Maven"), files: ['pom.xml'], outermost: true,
		async scripts(context) {
			const content = await context.read();
			const mvn = await context.exists('mvnw') ? './mvnw' : 'mvn';
			const goals = ['compile', 'test', 'package', 'clean install'];
			if (/spring-boot/.test(content)) {
				goals.unshift('spring-boot:run');
			}
			return goals.map(goal => cmd(goal, `${mvn} ${goal}`));
		},
	},
	{
		tool: 'dotnet', label: localize('voltAgent.scripts.dotnet', ".NET"), files: ['*.csproj', '*.fsproj', '*.vbproj'],
		async scripts(context) {
			const project = shellWord(basename(context.manifest));
			return [cmd('run', `dotnet run --project ${project}`), cmd('watch', `dotnet watch --project ${project}`), cmd('build', `dotnet build ${project}`), cmd('test', `dotnet test ${project}`), cmd('restore', `dotnet restore ${project}`, true)];
		},
	},
	{
		tool: 'flutter', label: localize('voltAgent.scripts.flutter', "Flutter"), files: ['pubspec.yaml'],
		async scripts(context) {
			const content = await context.read();
			// Plain Dart packages have the Dart group below instead.
			if (!/sdk:\s*flutter/.test(content)) {
				return undefined;
			}
			return [cmd('run', 'flutter run'), cmd('test', 'flutter test'), cmd('analyze', 'flutter analyze'), cmd('build apk', 'flutter build apk'), cmd('build ios', 'flutter build ios'), cmd('pub get', 'flutter pub get', true)];
		},
	},
	{
		tool: 'dart', label: localize('voltAgent.scripts.dart', "Dart"), files: ['pubspec.yaml'],
		async scripts(context) {
			if (/sdk:\s*flutter/.test(await context.read())) {
				return undefined;
			}
			return [cmd('run', 'dart run'), cmd('test', 'dart test'), cmd('analyze', 'dart analyze'), cmd('pub get', 'dart pub get', true)];
		},
	},
	{
		tool: 'swift', label: localize('voltAgent.scripts.swift', "Swift"), files: ['Package.swift'],
		async scripts() {
			return [cmd('run', 'swift run'), cmd('build', 'swift build'), cmd('test', 'swift test'), cmd('resolve', 'swift package resolve', true)];
		},
	},
	{
		tool: 'composer', label: localize('voltAgent.scripts.composer', "Composer Scripts"), files: ['composer.json'],
		async scripts(context) {
			const scripts = parseJsonEntries(await context.read(), 'scripts') ?? [];
			return [
				...scripts.map(script => ({ name: script.name, detail: script.command, run: `composer run-script ${shellWord(script.name)}` })),
				cmd('install', 'composer install', true),
			];
		},
	},
	{
		tool: 'laravel', label: localize('voltAgent.scripts.laravel', "Laravel"), files: ['artisan'],
		async scripts() {
			return ['serve', 'migrate', 'test', 'tinker', 'queue:work', 'route:list'].map(name => cmd(name, `php artisan ${name}`));
		},
	},
	{
		tool: 'rails', label: localize('voltAgent.scripts.rails', "Rails"), files: ['config.ru'],
		async scripts(context) {
			if (!await context.exists('bin/rails')) {
				return undefined;
			}
			return [cmd('server', 'bin/rails server'), cmd('console', 'bin/rails console'), cmd('test', 'bin/rails test'), cmd('db:migrate', 'bin/rails db:migrate'), cmd('routes', 'bin/rails routes', true)];
		},
	},
	{
		tool: 'ruby', label: localize('voltAgent.scripts.ruby', "Ruby"), files: ['Rakefile', 'Gemfile'],
		async scripts(context) {
			if (basename(context.manifest) === 'Gemfile') {
				return [cmd('install', 'bundle install', true)];
			}
			const tasks = parseRakeTasks(await context.read());
			return tasks.length ? named(tasks, 'bundle exec rake') : undefined;
		},
	},
	{
		tool: 'mix', label: localize('voltAgent.scripts.mix', "Mix"), files: ['mix.exs'], outermost: true,
		async scripts(context) {
			const phoenix = /:phoenix\b/.test(await context.read());
			return [...(phoenix ? [cmd('phx.server', 'mix phx.server')] : []), cmd('test', 'mix test'), cmd('compile', 'mix compile'), cmd('format', 'mix format'), cmd('deps.get', 'mix deps.get', true)];
		},
	},
	{
		tool: 'compose', label: localize('voltAgent.scripts.compose', "Docker Compose"), files: ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'],
		async scripts(context) {
			const file = shellWord(basename(context.manifest));
			return [cmd('up', `docker compose -f ${file} up`), cmd('up -d', `docker compose -f ${file} up -d`), cmd('down', `docker compose -f ${file} down`), cmd('build', `docker compose -f ${file} build`), cmd('logs', `docker compose -f ${file} logs -f`)];
		},
	},
	{
		tool: 'cmake', label: localize('voltAgent.scripts.cmake', "CMake"), files: ['CMakeLists.txt'], outermost: true,
		async scripts() {
			return [cmd('configure', 'cmake -S . -B build'), cmd('build', 'cmake --build build'), cmd('test', 'ctest --test-dir build')];
		},
	},
	{
		tool: 'zig', label: localize('voltAgent.scripts.zig', "Zig"), files: ['build.zig'],
		async scripts() {
			return [cmd('run', 'zig build run'), cmd('build', 'zig build'), cmd('test', 'zig build test')];
		},
	},
	{
		tool: 'stack', label: localize('voltAgent.scripts.stack', "Stack"), files: ['stack.yaml'],
		async scripts() {
			return [cmd('run', 'stack run'), cmd('build', 'stack build'), cmd('test', 'stack test')];
		},
	},
	{
		tool: 'cabal', label: localize('voltAgent.scripts.cabal', "Cabal"), files: ['*.cabal'],
		async scripts(context) {
			// Stack drives the project when it has a stack.yaml.
			if (await context.exists('stack.yaml')) {
				return undefined;
			}
			return [cmd('run', 'cabal run'), cmd('build', 'cabal build'), cmd('test', 'cabal test')];
		},
	},
];

/** Whether file name `name` is one of a detector's `files` (`*.csproj` by extension). */
function matchesFile(name: string, files: readonly string[]): boolean {
	return files.some(file => file.startsWith('*.') ? name.endsWith(file.slice(1)) && name.length > file.length - 1 : name === file);
}

async function readText(fileService: IFileService, resource: URI): Promise<string> {
	try {
		return (await fileService.readFile(resource, { limits: { size: 2 * 1024 * 1024 } })).value.toString();
	} catch {
		return '';
	}
}

/**
 * Every tool manifest in a project, as the IDE's NPM Scripts finds package.json files but within its
 * ignore files (.gitignore, files.exclude, search.exclude), so dependencies and ignored clones stay out.
 * Shallowest first, then by path.
 */
async function findManifests(instantiationService: IInstantiationService, folder: URI): Promise<URI[]> {
	const [searchService, fileService] = instantiationService.invokeFunction(accessor => [accessor.get(ISearchService), accessor.get(IFileService)] as const);
	const names = [...new Set(DETECTORS.flatMap(detector => detector.files))];
	const query = instantiationService.createInstance(QueryBuilder).file([folder], {
		_reason: 'voltProjectScripts',
		includePattern: names.map(name => `**/${name}`),
		excludePattern: [{ pattern: ['**/node_modules/**', '**/vendor/**', '**/.venv/**', '**/venv/**', '**/target/**', '**/Pods/**', '**/.dart_tool/**', '**/.gradle/**', '**/__pycache__/**'] }],
		maxResults: MAX_MANIFESTS,
	});
	const source = new CancellationTokenSource();
	const timer = setTimeout(() => source.cancel(), 10_000);
	try {
		const found = (await searchService.fileSearch(query, source.token)).results.map(match => match.resource);
		const depth = (uri: URI) => (relativePath(folder, uri) ?? '').split('/').length;
		return found.sort((a, b) => depth(a) - depth(b) || a.path.localeCompare(b.path));
	} catch {
		// No search here: the manifests at the project folder itself.
		const top: URI[] = [];
		for (const name of names.filter(name => !name.startsWith('*'))) {
			const resource = joinPath(folder, name);
			if (await fileService.exists(resource)) {
				top.push(resource);
			}
		}
		return top;
	} finally {
		clearTimeout(timer);
		source.dispose();
	}
}

/**
 * Everything `folder` can run, a group per tool in a fixed order (NPM Scripts, Deno, Go, Cargo, Python,
 * …), each with a package per manifest; empty for a project with none (a new, empty project).
 */
export async function readProjectScripts(instantiationService: IInstantiationService, folder: URI): Promise<IProjectScriptGroup[]> {
	const fileService = instantiationService.invokeFunction(accessor => accessor.get(IFileService));
	const manifests = await findManifests(instantiationService, folder);
	const contents = new Map<string, Promise<string>>();
	const groups: IProjectScriptGroup[] = [];
	for (const detector of DETECTORS) {
		const own = manifests.filter(manifest => matchesFile(basename(manifest), detector.files));
		const packages: IProjectScriptPackage[] = [];
		const taken: URI[] = [];
		for (const manifest of own) {
			const folderOf = dirname(manifest);
			// A workspace's modules: the outermost manifest speaks for the tree (and for its own folder's other names).
			if (detector.outermost && taken.some(outer => isEqualOrParent(folderOf, outer))) {
				continue;
			}
			const dir = relativePath(folder, folderOf) ?? '';
			const context: IManifestContext = {
				manifest,
				dir,
				read: () => {
					let content = contents.get(manifest.toString());
					if (!content) {
						content = readText(fileService, manifest);
						contents.set(manifest.toString(), content);
					}
					return content;
				},
				exists: async (name, orProjectRoot) => await fileService.exists(joinPath(folderOf, name)) || (!!orProjectRoot && !!dir && await fileService.exists(joinPath(folder, name))),
			};
			const scripts = await detector.scripts(context);
			if (!scripts?.length) {
				continue;
			}
			taken.push(folderOf);
			packages.push({
				label: relativePath(folder, manifest) ?? basename(manifest),
				dir,
				resource: manifest,
				scripts: scripts.map(script => ({ ...script, command: script.run, run: inFolder(dir, script.run) })),
			});
		}
		if (packages.length) {
			groups.push({ tool: detector.tool, label: detector.label, packages });
		}
	}
	return groups;
}
