/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64 } from '../../../../../base/common/buffer.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { acpAdapterPreload } from '../../common/claudeAcpPatch.js';
import { voltExec } from '../../common/execContext.js';
import { antigravityModelsToInfo, parseAntigravityModelLines } from '../../common/models/antigravityModels.js';
import { fxModelsToInfo, fxSignedIn, IFxStatus, parseFxModelIds, parseFxStatus } from '../../common/models/fxModels.js';
import { grokModelsToInfo, IGrokCachedModel, parseGrokModelLines } from '../../common/models/grokModels.js';
import { parseOpenCodeAuthList, parseOpenCodeModelLines } from '../../common/models/harnessCatalog.js';
import { isSignInNotice } from '../../common/acpNotices.js';
import { providerFamily } from '../providers/providerFamily.js';
import { IDetectResult, IModelInfo } from '../../common/providers.js';
import { builtinAgentDefinitions, IVoltAgentDefinitionData } from '../../../voltPlugins/common/voltAgentDefinitions.js';
import type { VoltAgentAuthProbe } from '../../../voltPlugins/common/voltContributions.js';

/** A separate ACP server for a CLI that has no ACP mode of its own. It drives the CLI with the same login. */
export interface IAcpAdapter {
	/** Executable name when the adapter is installed globally. */
	readonly command: string;
	/** Pinned npm package run through npx otherwise. */
	readonly package: string;
}

export interface ICliAgentDefinition {
	readonly id: string;
	readonly label: string;
	/** Executables to look for, in order of preference. */
	readonly commands: readonly string[];
	readonly versionArgs: readonly string[];
	/** Arguments that put the CLI into Agent Client Protocol mode. */
	readonly acpArgs: readonly string[];
	readonly earlyAccess?: boolean;
	readonly acpAdapter?: IAcpAdapter;
	/** Extra environment for the ACP process. */
	readonly acpEnv?: Readonly<Record<string, string>>;
	/** Reads the CLI's own config to work out who is signed in. `command` is the executable that was found. */
	readonly probeAuth?: (stdio: IVoltStdioService, command?: string) => Promise<{ account?: string; plan?: string } | undefined>;
}

const CLI_TIMEOUT_MS = 4000;
const MODEL_LIST_TIMEOUT_MS = 15_000;

/**
 * Runs a short lived command and returns its stdout, or undefined if it failed or timed out.
 *
 * Listeners go on before the spawn: the IPC event subscription is lazy, so a fast command
 * (a `cat` of an auth file, a `--version`) can print and exit before a listener attached
 * after `spawn()` resolves, and its output would be lost.
 */
export async function runCli(stdio: IVoltStdioService, command: string, args: readonly string[], timeoutMs = CLI_TIMEOUT_MS): Promise<string | undefined> {
	let id: string | undefined;
	let output = '';
	const early = new Map<string, string>();
	const exitedEarly = new Set<string>();
	let finish: (value: string | undefined) => void = () => { };
	const done = new Promise<string | undefined>(resolve => {
		let settled = false;
		finish = value => {
			if (!settled) {
				settled = true;
				resolve(value);
			}
		};
	});
	const dataListener = stdio.onData(e => {
		if (id === undefined) {
			early.set(e.id, (early.get(e.id) ?? '') + e.data);
		} else if (e.id === id) {
			output += e.data;
		}
	});
	const exitListener = stdio.onExit(e => {
		if (id === undefined) {
			exitedEarly.add(e.id);
		} else if (e.id === id) {
			finish(output);
		}
	});
	try {
		try {
			// Detection, versions, model lists and sign-in: Volt's own questions, for no chat.
			id = await stdio.spawn({ command, args: [...args], ...voltExec('probe') });
		} catch {
			return undefined;
		}
		output = early.get(id) ?? '';
		early.clear();
		if (exitedEarly.has(id)) {
			return output;
		}
		const spawned = id;
		const timer = setTimeout(() => {
			void stdio.kill(spawned);
			finish(output || undefined);
		}, timeoutMs);
		try {
			return await done;
		} finally {
			clearTimeout(timer);
		}
	} finally {
		dataListener.dispose();
		exitListener.dispose();
	}
}

/**
 * Grok's ACP server is `grok agent stdio`. Profiles saved before that was known still
 * say `acp`, which prints the TUI help and never lists a model.
 */
export function grokAcpArgs(args: readonly string[]): string[] {
	if (args.length === 0 || (args.length === 1 && args[0] === 'acp')) {
		return ['agent', 'stdio'];
	}
	return [...args];
}

/**
 * What to spawn for an ACP session. A profile still pointing at the bare CLI of an agent that
 * needs an adapter (including stored `claude acp` and `codex acp` profiles) launches the adapter
 * instead; a custom command is left alone. Stored `grok acp` is rewritten to `grok agent stdio`.
 *
 * `adapterOnPath`: the adapter's path when `which` found it on PATH (a global install), `true` when it is
 * known to be there but its path is not, `false` otherwise. An adapter Volt has a preload for (Claude's, see
 * claudeAcpPatch.ts: Node's compile cache and the after-turn patches) runs on `node --import <preload>` from
 * any known path, a global install as much as npx's copy; a path-less `true` runs it by name, unpatched.
 */
export function acpLaunchFor(def: ICliAgentDefinition | undefined, command: string, args: readonly string[], adapterOnPath: boolean | string, adapterBin?: string): { command: string; args: string[] } {
	const launchArgs = def?.id === 'grok' ? grokAcpArgs(args) : args;
	const adapter = def?.acpAdapter;
	if (!adapter || !def.commands.includes(command)) {
		return { command, args: [...launchArgs] };
	}
	// A known file (a global install, or the copy npx installed earlier) is started directly: npx itself costs
	// 0.5-1.5 s per spawn. Its `node` is the one its `#!/usr/bin/env node` line would find, with Volt's load hook
	// for the work the adapter does between a prompt and its model request (see claudeAcpPatch.ts).
	const bin = typeof adapterOnPath === 'string' ? adapterOnPath : adapterOnPath ? undefined : adapterBin;
	if (bin) {
		const preload = acpAdapterPreload(adapter.package);
		return preload ? { command: 'node', args: ['--import', preload, bin] } : { command: bin, args: [] };
	}
	if (adapterOnPath) {
		return { command: adapter.command, args: [] };
	}
	// The adapter version is pinned, so a cached copy is the right one: --prefer-offline skips the
	// registry round trip npx makes on every spawn (a cold start of seconds, a failure offline).
	// Off Windows the shell still looks in npx's cache first (see npxCachedLaunchScript).
	return isWindows ? { command: 'npx.cmd', args: ['-y', '--prefer-offline', adapter.package] } : { command: '/bin/sh', args: ['-c', npxCachedLaunchScript(adapter), adapter.command] };
}

/**
 * The adapter's entry file when `launch` is `node --import <preload> <entry>` ({@link acpLaunchFor} for an
 * adapter Volt has a preload for, Claude's): such an adapter may serve several chats from one process
 * (`acpSharedHostSource.ts`). Undefined for every other launch: a process per chat.
 */
export function acpSharedHostEntry(def: ICliAgentDefinition | undefined, launch: { readonly command: string; readonly args: readonly string[] }): string | undefined {
	const adapter = def?.acpAdapter;
	if (!adapter || launch.command !== 'node' || launch.args.length !== 3 || launch.args[0] !== '--import' || launch.args[1] !== acpAdapterPreload(adapter.package)) {
		return undefined;
	}
	return launch.args[2];
}

/**
 * `npx -y <pkg>` stays alive as the adapter's parent for the whole session (about 250 MB RSS per
 * agent) and re-resolves the package on every launch. Once npx has installed the pinned version,
 * exec its bin from the npx cache instead, so the shell becomes the adapter itself. Falls back to
 * npx when the cache has no matching install (first run, custom cache, cleared cache).
 */
export function npxCachedLaunchScript(adapter: IAcpAdapter): string {
	const at = adapter.package.lastIndexOf('@');
	const name = at > 0 ? adapter.package.slice(0, at) : adapter.package;
	const version = at > 0 ? adapter.package.slice(at + 1) : '';
	const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
	return [
		`for root in "\${npm_config_cache:-$HOME/.npm}"/_npx/*; do`,
		`  bin="$root/node_modules/.bin/"${quote(adapter.command)}`,
		`  pkg="$root/node_modules/"${quote(name)}"/package.json"`,
		`  if [ -x "$bin" ] && grep -q '"version": *"'${quote(version)}'"' "$pkg" 2>/dev/null; then exec "$bin" "$@"; fi`,
		'done',
		`exec npx -y --prefer-offline ${quote(adapter.package)} "$@"`,
	].join('\n');
}

/** How long a failed lookup of the adapter's npx copy holds; the next npx run may install it. */
const ADAPTER_BIN_MISS_TTL_MS = 60_000;
const adapterBins = new WeakMap<IVoltStdioService, Map<string, { readonly at: number; readonly bin: Promise<string | undefined> }>>();

/**
 * The executable of the pinned adapter in npx's cache (`<npm cache>/_npx/<hash>/node_modules/.bin`),
 * the very copy `npx -y --prefer-offline <package>` would run. Looked up once per window; a miss
 * is asked again after a minute. Undefined on Windows (its bin is a `.cmd` shim) and when npx
 * has not installed this version yet. {@link forgetAcpAdapterBin} drops a path that went away.
 */
export function resolveAcpAdapterBin(stdio: IVoltStdioService, adapter: IAcpAdapter): Promise<string | undefined> {
	let cache = adapterBins.get(stdio);
	if (!cache) {
		cache = new Map();
		adapterBins.set(stdio, cache);
	}
	const cached = cache.get(adapter.package);
	if (cached) {
		return cached.bin.then(bin => {
			if (bin || Date.now() - cached.at < ADAPTER_BIN_MISS_TTL_MS || cache.get(adapter.package) !== cached) {
				return bin;
			}
			cache.delete(adapter.package);
			return resolveAcpAdapterBin(stdio, adapter);
		});
	}
	const entry = { at: Date.now(), bin: findNpxAdapterBin(stdio, adapter).catch(() => undefined) };
	cache.set(adapter.package, entry);
	return entry.bin;
}

/**
 * Whether a global install of `adapter` at `version` is older than the version Volt pins. Only for an adapter
 * Volt has a preload for (Claude's): it brings its own Claude Code, so an old global one would keep every chat
 * on that old CLI whatever the pin says. False when either version is not a plain `x.y.z`.
 */
export function acpAdapterOutdated(adapter: IAcpAdapter, version: string | undefined): boolean {
	if (!acpAdapterPreload(adapter.package)) {
		return false;
	}
	const parse = (value: string | undefined) => /^(\d+)\.(\d+)\.(\d+)/.exec(value ?? '')?.slice(1).map(Number);
	const found = parse(version);
	const pinned = parse(adapter.package.slice(adapter.package.lastIndexOf('@') + 1));
	if (!found || !pinned) {
		return false;
	}
	const at = pinned.findIndex((part, i) => part !== found[i]);
	return at >= 0 && found[at] < pinned[at];
}

/** Forgets a resolved adapter path (the file is gone: npx's cache was cleaned). */
export function forgetAcpAdapterBin(stdio: IVoltStdioService, adapter: IAcpAdapter): void {
	adapterBins.get(stdio)?.delete(adapter.package);
}

async function findNpxAdapterBin(stdio: IVoltStdioService, adapter: IAcpAdapter): Promise<string | undefined> {
	const at = adapter.package.lastIndexOf('@');
	const name = at > 0 ? adapter.package.slice(0, at) : '';
	const version = at > 0 ? adapter.package.slice(at + 1) : '';
	// The values go into a shell command: only plain package names, versions and executable names.
	if (isWindows || !name || !/^[\w.-]+$/.test(version) || !/^(@[\w.-]+\/)?[\w.-]+$/.test(name) || !/^[\w.-]+$/.test(adapter.command)) {
		return undefined;
	}
	const versionPattern = `"version"[[:space:]]*:[[:space:]]*"${version.replace(/\./g, '\\.')}"`;
	// npx records the spec it installed in `_npx.packages`; the installed package must be that version too.
	const script = [
		'cache="${npm_config_cache:-$HOME/.npm}"',
		'for dir in "$cache"/_npx/*; do',
		`  bin="$dir/node_modules/.bin/${adapter.command}"`,
		`  if [ -x "$bin" ] && grep -qF '"${adapter.package}"' "$dir/package.json" 2>/dev/null && grep -qE '${versionPattern}' "$dir/node_modules/${name}/package.json" 2>/dev/null; then`,
		'    printf "%s" "$bin"',
		'    exit 0',
		'  fi',
		'done',
	].join('\n');
	const output = (await runCli(stdio, '/bin/sh', ['-c', script]))?.trim();
	return output && output.startsWith('/') && !output.includes('\n') ? output : undefined;
}

/** Reads a file below the user's home directory through the shell, since the renderer has no home path. */
export async function readHomeFile(stdio: IVoltStdioService, posixPath: string): Promise<string | undefined> {
	const output = isWindows
		? await runCli(stdio, 'cmd', ['/c', `type "%USERPROFILE%\\${posixPath.replace(/\//g, '\\')}"`])
		: await runCli(stdio, '/bin/sh', ['-c', `cat "$HOME/${posixPath}" 2>/dev/null`]);
	const trimmed = output?.trim();
	return trimmed || undefined;
}

async function readHomeJson<T>(stdio: IVoltStdioService, posixPath: string): Promise<T | undefined> {
	const raw = await readHomeFile(stdio, posixPath);
	if (!raw) {
		return undefined;
	}
	try {
		return JSON.parse(raw) as T;
	} catch {
		return undefined;
	}
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
	const segment = token.split('.')[1];
	if (!segment) {
		return undefined;
	}
	const base64 = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
	try {
		return JSON.parse(decodeBase64(base64).toString()) as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

function titleCase(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

export async function probeCodexAuth(stdio: IVoltStdioService): Promise<{ account?: string; plan?: string } | undefined> {
	const auth = await readHomeJson<{ tokens?: { id_token?: string } }>(stdio, '.codex/auth.json');
	const idToken = auth?.tokens?.id_token;
	if (!idToken) {
		return undefined;
	}
	const payload = decodeJwtPayload(idToken);
	if (!payload) {
		return undefined;
	}
	const claims = payload['https://api.openai.com/auth'] as { chatgpt_plan_type?: string } | undefined;
	const planType = claims?.chatgpt_plan_type;
	return {
		account: typeof payload.email === 'string' ? payload.email : undefined,
		plan: planType ? `ChatGPT ${titleCase(planType)} Subscription` : undefined,
	};
}

export async function probeClaudeAuth(stdio: IVoltStdioService): Promise<{ account?: string; plan?: string } | undefined> {
	const config = await readHomeJson<{ oauthAccount?: { emailAddress?: string } }>(stdio, '.claude.json');
	const credentials = await readHomeJson<{ claudeAiOauth?: { subscriptionType?: string } }>(stdio, '.claude/.credentials.json');
	const account = config?.oauthAccount?.emailAddress;
	const subscription = credentials?.claudeAiOauth?.subscriptionType;
	if (!account && !subscription) {
		return undefined;
	}
	return {
		account,
		plan: subscription ? `Claude ${titleCase(subscription)} Subscription` : undefined,
	};
}

async function probeHomeConfig(stdio: IVoltStdioService, posixPath: string, account: string, plan: string): Promise<{ account?: string; plan?: string } | undefined> {
	const raw = await readHomeFile(stdio, posixPath);
	if (!raw) {
		return undefined;
	}
	return { account, plan };
}

export async function probeKimiAuth(stdio: IVoltStdioService): Promise<{ account?: string; plan?: string } | undefined> {
	return probeHomeConfig(stdio, '.kimi-code/config.toml', 'kimi', 'Kimi Code');
}

export async function probeMuseAuth(stdio: IVoltStdioService): Promise<{ account?: string; plan?: string } | undefined> {
	return probeHomeConfig(stdio, '.config/muse/settings.json', 'muse', 'Muse Code');
}

export async function probeGrokAuth(stdio: IVoltStdioService): Promise<{ account?: string; plan?: string } | undefined> {
	return probeHomeConfig(stdio, '.grok/auth.json', 'grok.com', 'Signed in');
}

/** `grok models`, enriched from the CLI's model cache when it has effort and context. */
export async function listGrokModels(stdio: IVoltStdioService, command: string): Promise<IModelInfo[]> {
	const [output, cache] = await Promise.all([
		runCli(stdio, command, ['models'], MODEL_LIST_TIMEOUT_MS),
		readHomeJson<{ models?: Record<string, { info?: { name?: string; description?: string; context_window?: number; hidden?: boolean; reasoning_effort?: string; reasoning_efforts?: { value?: string; default?: boolean }[] } }> }>(stdio, '.grok/models_cache.json'),
	]);
	const cached: Record<string, IGrokCachedModel> = {};
	for (const [id, entry] of Object.entries(cache?.models ?? {})) {
		const info = entry?.info;
		if (!info || info.hidden) {
			continue;
		}
		const efforts = (info.reasoning_efforts ?? []).flatMap(effort => effort.value ? [effort.value] : []);
		cached[id] = {
			name: info.name,
			description: info.description,
			contextWindow: info.context_window,
			defaultEffort: info.reasoning_effort,
			...(efforts.length ? { efforts } : {}),
		};
	}
	return grokModelsToInfo(parseGrokModelLines(output ?? ''), cached);
}

async function readFxStatus(stdio: IVoltStdioService, command: string): Promise<IFxStatus | undefined> {
	return parseFxStatus(await runCli(stdio, command, ['status', '--json']) ?? '');
}

/** `fx status --json` names the login (`fx login`, `codex`, an API key); `missing` when signed out. */
export async function probeFxAuth(stdio: IVoltStdioService, command = 'fx'): Promise<{ account?: string; plan?: string } | undefined> {
	const status = await readFxStatus(stdio, command);
	if (!fxSignedIn(status)) {
		return undefined;
	}
	return { plan: `Signed in with ${status?.auth}` };
}

/**
 * `fx models --json`, with the model `fx status` reports first. Both are plain commands: an ACP
 * probe would leave a saved session behind in `~/.fx/sessions`. Empty when fx is signed out.
 */
export async function listFxModels(stdio: IVoltStdioService, command: string): Promise<IModelInfo[]> {
	const status = await readFxStatus(stdio, command);
	if (fxSignedIn(status) === false) {
		return [];
	}
	const ids = parseFxModelIds(await runCli(stdio, command, ['models', '--json'], MODEL_LIST_TIMEOUT_MS) ?? '');
	return fxModelsToInfo(ids, status?.model);
}

/** Synara's discovery path: `agy models` rather than a throwaway ACP session. */
export async function listAntigravityModels(stdio: IVoltStdioService, command: string): Promise<IModelInfo[]> {
	const output = await runCli(stdio, command, ['models'], MODEL_LIST_TIMEOUT_MS);
	return antigravityModelsToInfo(parseAntigravityModelLines(output ?? ''));
}

/**
 * Who OpenCode is signed in to. OpenCode 1 keeps credentials in `auth.json`; OpenCode 2 imports
 * that file once into its database and never writes it again, so a sign-in made with 2 is only
 * known to `opencode auth list`. The file is read first (no process), the CLI asked otherwise.
 */
export async function probeOpenCodeAuth(stdio: IVoltStdioService, command = 'opencode'): Promise<{ account?: string; plan?: string } | undefined> {
	const auth = await readHomeJson<Record<string, unknown>>(stdio, '.local/share/opencode/auth.json');
	let upstream = auth ? Object.keys(auth).length : 0;
	if (!upstream) {
		upstream = parseOpenCodeAuthList(await runCli(stdio, command, ['auth', 'list', '--format', 'json']) ?? '') ?? 0;
	}
	if (!upstream) {
		return undefined;
	}
	return {
		account: 'opencode',
		plan: `${upstream} upstream provider${upstream === 1 ? '' : 's'} connected through OpenCode`,
	};
}

/** Pi keeps the providers it is signed in to in `~/.pi/agent/auth.json`, keyed by provider. */
export async function probePiAuth(stdio: IVoltStdioService): Promise<{ account?: string; plan?: string } | undefined> {
	const auth = await readHomeJson<Record<string, unknown>>(stdio, '.pi/agent/auth.json');
	const providers = auth ? Object.keys(auth).length : 0;
	if (!providers) {
		return undefined;
	}
	return {
		account: 'pi',
		plan: `${providers} provider${providers === 1 ? '' : 's'} signed in through Pi`,
	};
}

/** The core sign-in probes a provider's manifest names (`contributes.voltAgents[].authProbe`). */
export const CLI_AUTH_PROBES: Readonly<Record<VoltAgentAuthProbe, NonNullable<ICliAgentDefinition['probeAuth']>>> = {
	claude: probeClaudeAuth,
	codex: probeCodexAuth,
	grok: probeGrokAuth,
	opencode: probeOpenCodeAuth,
	pi: probePiAuth,
	kimi: probeKimiAuth,
	muse: probeMuseAuth,
	fx: probeFxAuth,
};

/** A definition from its manifest data, with the core probe it names. */
export function cliAgentFromData(data: IVoltAgentDefinitionData): ICliAgentDefinition {
	return {
		id: data.id,
		label: data.label,
		commands: data.commands,
		versionArgs: data.versionArgs,
		acpArgs: data.acpArgs,
		...(data.earlyAccess ? { earlyAccess: true } : {}),
		...(data.acpAdapter ? { acpAdapter: data.acpAdapter } : {}),
		...(data.acpEnv ? { acpEnv: data.acpEnv } : {}),
		...(data.authProbe ? { probeAuth: CLI_AUTH_PROBES[data.authProbe] } : {}),
	};
}

const CLI_AGENT_DATA = builtinAgentDefinitions();

/**
 * The agent CLIs Volt runs, built from the built-in provider extensions' manifests
 * (`contributes.voltAgents`, spec H.12). `cliAgentsReference.ts` keeps the hand-written list for
 * one release, as the parity test's reference.
 */
export const CLI_AGENTS: readonly ICliAgentDefinition[] = CLI_AGENT_DATA.map(cliAgentFromData);

/**
 * OpenCode's model command. Empty when the CLI is missing or nobody is signed in. OpenCode 2's
 * `models` starts (and leaves running) its shared background server unless told `--standalone`;
 * OpenCode 1 has no such flag, so a listing that comes back empty is asked again without it.
 */
export async function listOpenCodeModels(stdio: IVoltStdioService, command = 'opencode'): Promise<IModelInfo[]> {
	const auth = await probeOpenCodeAuth(stdio, command).catch(() => undefined);
	if (!auth) {
		return [];
	}
	const standalone = parseOpenCodeModelLines(await runCli(stdio, command, ['models', '--standalone'], MODEL_LIST_TIMEOUT_MS) ?? '');
	if (standalone.length) {
		return standalone;
	}
	return parseOpenCodeModelLines(await runCli(stdio, command, ['models'], MODEL_LIST_TIMEOUT_MS) ?? '');
}

/** By id, the first of an id winning as a scan of `CLI_AGENTS` would: looked up for every provider of every session listed (84 ms of the agent server's profile as a scan). */
const CLI_AGENTS_BY_ID = new Map<string, ICliAgentDefinition>();
for (const def of CLI_AGENTS) {
	if (!CLI_AGENTS_BY_ID.has(def.id)) {
		CLI_AGENTS_BY_ID.set(def.id, def);
	}
}

export function cliAgentDefinition(providerId: string): ICliAgentDefinition | undefined {
	return CLI_AGENTS_BY_ID.get(providerId);
}

/**
 * Commands that actually start a sign-in, from the manifests' `login`. `claude login` is a prompt,
 * not a command; Claude Code's login is `claude auth login`.
 */
export const CLI_LOGIN_COMMANDS: Readonly<Record<string, string>> = Object.fromEntries(CLI_AGENT_DATA.flatMap(data => data.login ? [[data.id, data.login.join(' ')]] : []));

export interface ICliLogin {
	readonly providerId: string;
	readonly label: string;
	readonly command: string;
}

/** Login for a sign-in notice. The named CLI wins; otherwise the chat's current provider. */
export function cliLoginForNotice(title: string, description: string | undefined, providerId: string | undefined): ICliLogin | undefined {
	if (!isSignInNotice(title, description)) {
		return undefined;
	}
	const text = `${title}\n${description ?? ''}`;
	const named = CLI_AGENTS.find(def => mentionsCli(text, def));
	const def = named ?? cliAgentForProvider(providerId);
	const command = def ? CLI_LOGIN_COMMANDS[def.id] : undefined;
	if (!def || !command) {
		return undefined;
	}
	return { providerId: def.id, label: def.label, command };
}

function mentionsCli(text: string, def: ICliAgentDefinition): boolean {
	const tokens = [def.label, ...def.commands.filter(command => command !== 'agent')];
	return tokens.some(token => new RegExp(`\\b${escapeRegExp(token)}\\b`, 'i').test(text));
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cliAgentForProvider(providerId: string | undefined): ICliAgentDefinition | undefined {
	if (!providerId) {
		return undefined;
	}
	return cliAgentDefinition(providerId) ?? CLI_AGENTS.find(def => providerFamily(def.id) === providerFamily(providerId));
}

/** Pulls a semver-ish token out of `--version` output, which is rarely just the number. */
function parseVersion(output: string | undefined): string | undefined {
	const match = output?.match(/\d+\.\d+(\.\d+)?([-.][0-9A-Za-z]+)*/);
	return match ? `v${match[0]}` : undefined;
}

export async function detectCliAgent(stdio: IVoltStdioService, def: ICliAgentDefinition, preferredCommand?: string): Promise<IDetectResult> {
	const candidates = preferredCommand ? [preferredCommand, ...def.commands] : def.commands;
	let command: string | undefined;
	let path: string | undefined;
	for (const candidate of candidates) {
		const resolved = await stdio.which(candidate);
		if (resolved) {
			command = candidate;
			path = resolved;
			break;
		}
	}

	if (!command) {
		return {
			available: false,
			detail: `Not installed - ${def.commands[0]} was not found on PATH.`,
		};
	}

	const [version, auth] = await Promise.all([
		runCli(stdio, command, def.versionArgs).then(parseVersion),
		def.probeAuth?.(stdio, command).catch(() => undefined) ?? Promise.resolve(undefined),
	]);

	if (auth?.account || auth?.plan) {
		const detail = [auth.account ? `Authenticated as ${auth.account}` : 'Authenticated', auth.plan].filter(Boolean).join(' - ');
		return { available: true, authenticated: true, version, path, account: auth.account, plan: auth.plan, detail };
	}

	return {
		available: true,
		authenticated: false,
		version,
		path,
		detail: 'Available - Installed and ready, but authentication could not be verified.',
	};
}
