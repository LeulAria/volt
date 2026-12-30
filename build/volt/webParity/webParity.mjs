/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Checks that Volt in a browser has what the desktop app has. The desktop entry
// (workbench.desktop.main.ts) imports Volt contributions the web entry cannot load as they are
// (they talk to Electron's main process), so each one must have an answer on the web:
//
//   - the same module is imported for the web (workbench.web.main.internal.ts, or
//     voltWorkbenchWeb.contribution.ts and what it imports), or
//   - everything it registers is registered for the web too: a service with registerSingleton or
//     registerServerService, a workbench contribution by its class, a hook (registerSomething)
//     by a call to the same hook, or
//   - it is marked desktop-only: registerDesktopOnly(IService, ...) in the web contribution (the
//     contributions of a module whose services are all marked so go with them), or an entry with
//     a reason in allow.json.
//
// Anything else is a gap, and the check exits with code 1.
//
//   node build/volt/webParity/webParity.mjs            the report
//   node build/volt/webParity/webParity.mjs --json     the same as JSON
//   node build/volt/webParity/webParity.mjs --gaps     only the gaps

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const DESKTOP_ENTRY = 'src/vs/workbench/workbench.desktop.main.ts';
export const WEB_ENTRY = 'src/vs/workbench/workbench.web.main.internal.ts';
export const ALLOW_FILE = 'build/volt/webParity/allow.json';

/** A Volt module, by its path: contrib/voltAgent, services/voltRuntime, .../voltWorkbenchWeb... */
const isVolt = file => /volt/i.test(file);

/** Side-effect imports of a source (`import './x.js';`), as given. Imports inside comments do not count. */
export function sideEffectImports(source) {
	const code = stripComments(source);
	return [...code.matchAll(/^\s*import\s+'([^']+)';/gm)].map(match => match[1]);
}

export function stripComments(source) {
	return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * What a module registers, as keys: `service:IVoltGitService`, `contribution:AgentMotionContribution`,
 * `hook:registerMachineCapacity`. `desktopOnly` holds the services given to registerDesktopOnly.
 * @param {string} source
 */
export function registrations(source) {
	const code = stripComments(source);
	const keys = new Set();
	/** @type {Map<string, string>} */
	const desktopOnly = new Map();
	let actions = 0;
	// Calls of a function by its own name. `registry.registerCommand(...)` and the like are members of
	// VS Code's registries, shared by every module, and say nothing about parity.
	for (const match of code.matchAll(/(?<![.\w$])(register[A-Z]\w*)\s*(?:<[^>()]*>)?\s*\(\s*([A-Za-z_$][\w$]*)?(\.ID\b)?/g)) {
		const [, fn, arg, id] = match;
		// A declaration (`function registerX(`, `export function registerX<T>(`) is not a call.
		if (/\bfunction\s*$/.test(code.slice(Math.max(0, match.index - 12), match.index))) {
			continue;
		}
		switch (fn) {
			case 'registerSingleton':
			case 'registerServerService':
			case 'registerMainProcessRemoteService':
			case 'registerSharedProcessRemoteService':
				if (arg) {
					keys.add(`service:${arg}`);
				}
				break;
			case 'registerDesktopOnly':
				if (arg) {
					keys.add(`service:${arg}`);
					desktopOnly.set(arg, /localize\(\s*'[^']*'\s*,\s*"([^"]*)"/.exec(code.slice(match.index, match.index + 400))?.[1] ?? '');
				}
				break;
			case 'registerWorkbenchContribution2':
				if (arg && id) {
					keys.add(`contribution:${arg}`);
				}
				break;
			case 'registerAction2':
				actions++;
				break;
			default:
				keys.add(`hook:${fn}`);
		}
	}
	return { keys, desktopOnly, actions };
}

/**
 * The modules an entry loads through side-effect imports, itself included when `includeEntry`.
 * @param {string} root the repository
 * @param {string[]} entries repo-relative .ts files
 * @returns {Map<string, string>} repo-relative file to its source
 */
export function reach(root, entries) {
	/** @type {Map<string, string>} */
	const seen = new Map();
	const queue = [...entries];
	while (queue.length) {
		const file = queue.shift();
		if (seen.has(file) || !existsSync(path.join(root, file))) {
			continue;
		}
		const source = readFileSync(path.join(root, file), 'utf8');
		seen.set(file, source);
		for (const spec of sideEffectImports(source)) {
			if (!spec.startsWith('.') || !spec.endsWith('.js')) {
				continue;
			}
			queue.push(path.posix.join(path.posix.dirname(file), spec).replace(/\.js$/, '.ts'));
		}
	}
	return seen;
}

/**
 * @param {{ root?: string, allow?: Record<string, Record<string, { desktopOnly?: string, web?: string, why?: string }>> }} [o]
 */
export function check(o = {}) {
	const root = o.root ?? REPO_ROOT;
	const allow = o.allow ?? JSON.parse(readFileSync(path.join(root, ALLOW_FILE), 'utf8')).modules;
	const read = file => readFileSync(path.join(root, file), 'utf8');

	// The web: the Volt modules the web entry imports, and everything those import.
	const webRoots = sideEffectImports(read(WEB_ENTRY)).filter(isVolt).map(spec => path.posix.join(path.posix.dirname(WEB_ENTRY), spec).replace(/\.js$/, '.ts'));
	const web = reach(root, webRoots);
	const webKeys = new Set();
	/** @type {Map<string, string>} */
	const webDesktopOnly = new Map();
	let webText = '';
	for (const source of web.values()) {
		const found = registrations(source);
		found.keys.forEach(key => webKeys.add(key));
		found.desktopOnly.forEach((label, service) => webDesktopOnly.set(service, label));
		webText += stripComments(source);
	}

	// The desktop: each Volt import of the desktop entry, with the modules it pulls in.
	const desktopRoots = sideEffectImports(read(DESKTOP_ENTRY)).filter(isVolt).map(spec => path.posix.join(path.posix.dirname(DESKTOP_ENTRY), spec).replace(/\.js$/, '.ts'));
	const desktop = reach(root, desktopRoots);

	/** @type {{ module: string, status: 'shared' | 'web' | 'desktop-only' | 'gap', items: { key: string, status: 'web' | 'desktop-only' | 'gap', detail: string }[] }[]} */
	const modules = [];
	const usedAllow = new Set();
	for (const [file, source] of desktop) {
		const name = file.replace(/^src\/vs\/workbench\//, '');
		if (web.has(file)) {
			modules.push({ module: name, status: 'shared', items: [] });
			continue;
		}
		const rules = allow[name] ?? {};
		const whole = rules['*'];
		const found = registrations(source);
		const keys = [...found.keys].sort();
		if (!keys.length) {
			// Nothing this check can match by name (commands, listeners): it needs a word in allow.json.
			keys.push('module');
		}
		// A module whose every service is desktop-only on the web: the contributions beside them drive those services.
		const services = keys.filter(key => key.startsWith('service:')).map(key => key.slice('service:'.length));
		const allDesktopOnly = services.length > 0 && services.every(service => webDesktopOnly.has(service));
		const items = keys.map(key => {
			const rule = rules[key] ?? whole;
			const [kind, id] = key.split(':');
			if (kind === 'contribution' && allDesktopOnly && !webKeys.has(key) && !rule) {
				return { key, status: /** @type {const} */ ('desktop-only'), detail: `drives ${services.join(', ')}, desktop-only on the web` };
			}
			if (kind === 'service' && webDesktopOnly.has(id)) {
				return { key, status: /** @type {const} */ ('desktop-only'), detail: `registerDesktopOnly: ${webDesktopOnly.get(id)}` };
			}
			if (key !== 'module' && (webKeys.has(key) || (kind === 'hook' && new RegExp(`(?<![.\\w$])${id}\\s*\\(`).test(webText)))) {
				return { key, status: /** @type {const} */ ('web'), detail: '' };
			}
			if (rule) {
				usedAllow.add(`${name}\n${rules[key] ? key : '*'}`);
				if (rule.web) {
					return webText.includes(rule.web)
						? { key, status: /** @type {const} */ ('web'), detail: `${rule.web}${rule.why ? `: ${rule.why}` : ''}` }
						: { key, status: /** @type {const} */ ('gap'), detail: `allow.json says the web has "${rule.web}", but the web entry's modules do not` };
				}
				if (rule.desktopOnly) {
					return { key, status: /** @type {const} */ ('desktop-only'), detail: rule.desktopOnly };
				}
			}
			return { key, status: /** @type {const} */ ('gap'), detail: key === 'module' ? 'not imported for the web, and nothing in it is matched by name' : 'not registered for the web' };
		});
		const status = items.some(item => item.status === 'gap') ? 'gap' : items.every(item => item.status === 'desktop-only') ? 'desktop-only' : 'web';
		modules.push({ module: name, status, items });
	}

	// An allow.json entry nothing uses hides nothing, but it will mislead the next reader.
	const stale = [];
	for (const [name, rules] of Object.entries(allow)) {
		for (const key of Object.keys(rules)) {
			if (!usedAllow.has(`${name}\n${key}`)) {
				stale.push(`${name} ${key}`);
			}
		}
	}
	const empty = Object.entries(allow).flatMap(([name, rules]) => Object.entries(rules).filter(([, rule]) => !rule.web && !(rule.desktopOnly ?? '').trim()).map(([key]) => `${name} ${key}`));
	return { modules, stale, empty, gaps: modules.filter(module => module.status === 'gap') };
}

export function report(result, { gapsOnly = false } = {}) {
	const lines = [];
	const mark = { shared: '=', web: '+', 'desktop-only': '-', gap: '!' };
	const count = status => result.modules.filter(module => module.status === status).length;
	lines.push(`Volt web parity: ${result.modules.length} desktop modules (from ${DESKTOP_ENTRY})`);
	lines.push(`  = ${count('shared')} imported for the web as they are   + ${count('web')} answered on the web   - ${count('desktop-only')} desktop-only, with a reason   ! ${count('gap')} with gaps`);
	lines.push('');
	for (const module of result.modules) {
		if (gapsOnly && module.status !== 'gap') {
			continue;
		}
		lines.push(`${mark[module.status]} ${module.module}`);
		for (const item of module.items) {
			if (gapsOnly && item.status !== 'gap') {
				continue;
			}
			lines.push(`    ${mark[item.status]} ${item.key}${item.detail ? `  (${item.detail})` : ''}`);
		}
	}
	if (result.stale.length) {
		lines.push('', 'allow.json entries nothing uses (remove them):', ...result.stale.map(entry => `  ${entry}`));
	}
	if (result.empty.length) {
		lines.push('', 'allow.json entries without a reason:', ...result.empty.map(entry => `  ${entry}`));
	}
	const gapItems = result.gaps.reduce((sum, module) => sum + module.items.filter(item => item.status === 'gap').length, 0);
	lines.push('', gapItems || result.stale.length || result.empty.length
		? `FAIL: ${gapItems} gap${gapItems === 1 ? '' : 's'} in ${result.gaps.length} module${result.gaps.length === 1 ? '' : 's'}. Register each for the web (voltWorkbenchWeb.contribution.ts), mark it registerDesktopOnly, or give it a reason in ${ALLOW_FILE}.`
		: 'OK: everything the desktop registers has an answer on the web.');
	return lines.join('\n');
}

if (process.argv[1] === import.meta.filename) {
	const result = check();
	console.log(process.argv.includes('--json') ? JSON.stringify(result, undefined, '\t') : report(result, { gapsOnly: process.argv.includes('--gaps') }));
	process.exitCode = result.gaps.length || result.stale.length || result.empty.length ? 1 : 0;
}
