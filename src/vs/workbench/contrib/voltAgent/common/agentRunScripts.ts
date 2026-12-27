/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IAgentRunScript } from './agentRunTargets.js';

/** An execution the user added to a project from the Run popup (or let AI write). */
export interface ICustomRunScript {
	readonly id: string;
	readonly name: string;
	readonly command: string;
	/** Relative to the project folder; its root when unset. */
	readonly folder?: string;
}

const WEB_NAME_RE = /^(dev|start|serve|preview|web|storybook|runserver|server|phx\.server|bootRun)$/;
const WEB_COMMAND_RE = /\b(vite|next\s+(dev|start)|nuxt|astro|webpack(-dev-server|\s+serve)|react-scripts\s+start|ng\s+serve|parcel|http-server|live-server|storybook|vue-cli-service\s+serve|docusaurus\s+start|wrangler\s+dev|runserver|http\.server|(npm|pnpm|yarn|bun)(\s+run)?\s+(dev|start|serve|preview))\b/i;

/** Whether a script serves a page, so the local address it prints opens in Volt's browser. */
export function isWebScript(name: string, command: string): boolean {
	return WEB_NAME_RE.test(name) || WEB_COMMAND_RE.test(command);
}

export function customRunScript(script: ICustomRunScript): IAgentRunScript {
	return {
		id: `custom:${script.id}`,
		label: script.name,
		description: script.folder ?? '',
		stack: 'shell',
		devices: isWebScript('', script.command) ? ['browser'] : [],
		command: script.command,
		...(script.folder ? { cwd: script.folder } : {}),
	};
}

export interface IRunSearchable {
	readonly label: string;
	readonly detail?: string;
	/** The file it comes from (`apps/web/package.json`). */
	readonly source?: string;
}

/** The entries with every word of `query`, best first: the name before the command, the project's own before a nested package's. */
export function searchRunEntries<T extends IRunSearchable>(entries: readonly T[], query: string, limit: number): T[] {
	const text = query.trim().toLowerCase();
	const words = text.split(/\s+/).filter(Boolean);
	const scored: { readonly entry: T; readonly score: number; readonly byName: boolean }[] = [];
	for (const entry of entries) {
		const label = entry.label.toLowerCase();
		const all = `${label}\n${entry.detail ?? ''}\n${entry.source ?? ''}`.toLowerCase();
		if (!words.every(word => all.includes(word))) {
			continue;
		}
		let score = label === text ? 100 : 0;
		for (const word of words) {
			const at = label.indexOf(word);
			score += at === 0 ? 40 : at > 0 && /[^a-z0-9]/.test(label[at - 1]) ? 30 : at > 0 ? 20 : 0;
		}
		const byName = words.some(word => label.includes(word) || !!entry.detail?.toLowerCase().includes(word));
		scored.push({ entry, byName, score: score - (entry.source?.split('/').length ?? 1) });
	}
	// Only its folder matched ("dev" in devenv/): shown when nothing else did.
	const named = scored.filter(item => item.byName);
	// Array.sort is stable: equal ones keep the popup's order.
	return (named.length ? named : scored).sort((a, b) => b.score - a.score).slice(0, limit).map(item => item.entry);
}

/** A script the model may build on: what it runs and where. */
export interface IKnownRunScript {
	readonly name: string;
	readonly folder: string;
	readonly command: string;
	readonly detail: string;
}

const MAX_KNOWN_SCRIPTS_CHARS = 14_000;

export const RUN_SCRIPT_SYSTEM_PROMPT = [
	'You write one shell command that runs what the user asks for in their project.',
	'Prefer the project\'s own scripts over a new command. Chain steps with && on one line. Never invent a script or a file.',
	'Answer with JSON only, no code fence and no other text: {"name": "short title, 2-4 words", "command": "the command", "folder": "folder to run it in, relative to the project, or an empty string for its root"}.',
	'If the request cannot be done with a command, answer {"error": "one short sentence saying why"}.',
].join('\n');

export function buildRunScriptPrompt(options: { readonly request: string; readonly project: string; readonly system: string; readonly scripts: readonly IKnownRunScript[] }): string {
	const lines: string[] = [];
	let size = 0;
	// The project's own scripts come first, so what is cut is deep in a monorepo.
	for (const script of [...options.scripts].sort((a, b) => depth(a.folder) - depth(b.folder))) {
		const line = `[${script.folder || '.'}] ${script.command}${script.detail && script.detail !== script.command ? `  # ${script.detail.slice(0, 120)}` : ''}`;
		size += line.length + 1;
		if (size > MAX_KNOWN_SCRIPTS_CHARS) {
			break;
		}
		lines.push(line);
	}
	return [
		`Project: ${options.project}`,
		`System: ${options.system}`,
		lines.length ? `Scripts it has, as [folder] command:\n${lines.join('\n')}` : 'It has no scripts Volt knows of.',
		`Request: ${options.request}`,
	].join('\n\n');
}

function depth(folder: string): number {
	return folder ? folder.split('/').length : 0;
}

export type RunScriptAnswer = { readonly name: string; readonly command: string; readonly folder: string } | { readonly error: string };

/** The model's answer, or undefined when it is not one. */
export function parseRunScriptAnswer(text: string): RunScriptAnswer | undefined {
	const start = text.indexOf('{');
	const end = text.lastIndexOf('}');
	if (start < 0 || end <= start) {
		return undefined;
	}
	let parsed: { name?: unknown; command?: unknown; folder?: unknown; error?: unknown };
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return undefined;
	}
	const word = (value: unknown) => typeof value === 'string' ? value.replace(/\s*\r?\n\s*/g, ' ').trim() : '';
	const command = word(parsed.command);
	if (!command) {
		return word(parsed.error) ? { error: word(parsed.error) } : undefined;
	}
	return { name: word(parsed.name) || command.slice(0, 40), command, folder: cleanRunFolder(word(parsed.folder)) };
}

/** A folder as typed, from the project folder: no `./`, no slash at its end. */
export function cleanRunFolder(folder: string): string {
	return folder.trim().replace(/^(\.\/)+/, '').replace(/^\.$/, '').replace(/(.)\/+$/, '$1');
}
