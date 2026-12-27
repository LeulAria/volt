/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltArtifactMade } from '../../../../platform/voltArtifacts/common/voltArtifacts.js';

const MAX_STEPS = 240;
/** More steps than this are read by place, not one by one. */
const MANY_STEPS = 9;
/** "3. update_element: {...}": what the engine answered to a step, with its own ids. */
const ENGINE_ANSWER = /^\d+\. \w+(?::|$)|^[[{"\]}]/;
const MAX_LINES = 12;
const MAX_TEXT = 240;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const short = (value: string) => value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 3)}...` : value;

/**
 * What one of Volt's own tools did to a file, read from its call and its answer. The answer is what the
 * agent was told, so the history shows the same facts and the same open problems, whoever hosts the chat.
 */
export function madeFromTool(tool: string, args: Record<string, unknown>, text: string | undefined): { readonly path: string; readonly made: IVoltArtifactMade } | undefined {
	if (!text) {
		return undefined;
	}
	const [first, ...rest] = text.split('\n').map(line => line.trim()).filter(Boolean);
	if (tool === 'office_edit') {
		const path = /^(?:Changed|Made) (.+)$/.exec(first ?? '')?.[1];
		const steps = typeof args.steps === 'string' ? parse(args.steps) : args.steps;
		return path ? { path, made: { tool, steps: (Array.isArray(steps) ? steps : []).slice(0, MAX_STEPS).map(describeStep), facts: rest.filter(line => !ENGINE_ANSWER.test(line)).slice(0, MAX_LINES).map(short) } } : undefined;
	}
	const lines = [first ?? '', ...rest];
	const at = lines.findIndex(line => /^(?:Wrote|Exported|Saved)\b/.test(line));
	const written = at < 0 ? undefined : /^(?:Wrote|Exported|Saved)(?: to)? ((?:\/|[A-Za-z]:\\).+?\.[A-Za-z0-9]{2,5})(?=[:,.\s]|$):? ?(.*)$/.exec(lines[at]);
	if (!written) {
		return undefined;
	}
	const [, path, how] = written;
	if (tool !== 'motion_render') {
		return { path, made: { tool, facts: [how, ...lines.slice(at + 1)].filter(Boolean).slice(0, MAX_LINES).map(short) } };
	}
	const facts: string[] = how ? [how.replace(/\.$/, '')] : [], problems: string[] = [];
	let source: string | undefined, checked: boolean | undefined;
	for (const line of lines.slice(at + 1)) {
		const from = /^From (.+)\.$/.exec(line);
		if (from) {
			source = from[1];
		} else if (/^Checked: /.test(line)) {
			checked = true;
		} else if (/^Not checked/.test(line)) {
			checked = false;
		} else if (/^\d+\. /.test(line)) {
			problems.push(short(line.replace(/^\d+\. /, '')));
		} else if (!/^The page logged/.test(line)) {
			facts.push(short(line));
		}
	}
	return { path, made: { tool, ...(source ? { source } : {}), facts: facts.slice(0, MAX_LINES), ...(checked === undefined ? {} : { checked, problems }) } };
}

/** Two calls on one file in a turn, as one record: every step, and what the last call said. */
export function mergeMade(before: IVoltArtifactMade | undefined, next: IVoltArtifactMade): IVoltArtifactMade {
	const steps = [...(before?.steps ?? []), ...(next.steps ?? [])].slice(-MAX_STEPS);
	return { ...next, ...(steps.length ? { steps } : {}) };
}

/** A long list of steps by where they were done, in order: "Slide 3: 14 changes". A short one stays as it is. */
export function stepsByPlace(steps: readonly string[]): readonly string[] {
	if (steps.length <= MANY_STEPS) {
		return steps;
	}
	const places = new Map<string, string[]>();
	for (const step of steps) {
		const [what, where] = step.split(/: (.*)/s);
		const first = where?.split(', ')[0];
		const place = first && !first.startsWith('"') ? `${first.charAt(0).toUpperCase()}${first.slice(1)}` : what;
		places.set(place, [...places.get(place) ?? [], step]);
	}
	return [...places].map(([place, list]) => list.length === 1 ? list[0] : `${place}: ${list.length} changes`);
}

/** `setCells` on `Sales`, three cells: "Set cells: Sales, B2, C2, D2". */
function describeStep(step: unknown): string {
	if (!isRecord(step) || typeof step.do !== 'string') {
		return '';
	}
	const words = step.do.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^docx_|^pptx_|^xlsx_/, '').replace(/_/g, ' ').toLowerCase();
	const args = isRecord(step.args) ? step.args : {};
	const where: string[] = [];
	if (typeof args.slideIndex === 'number') {
		where.push(`slide ${args.slideIndex + 1}`);
	}
	if (typeof args.page === 'number') {
		where.push(`page ${args.page}`);
	}
	for (const key of ['sheet', 'name', 'at', 'range', 'ranges', 'ref', 'type', 'title', 'find', 'text']) {
		const value = args[key];
		if (typeof value === 'string' && value) {
			where.push(key === 'text' || key === 'title' || key === 'find' ? `"${value.slice(0, 60)}"` : value);
		}
	}
	if (isRecord(args.cells)) {
		const cells = Object.keys(args.cells);
		where.push(cells.length > 4 ? `${cells[0]} to ${cells[cells.length - 1]} (${cells.length} cells)` : cells.join(', '));
	}
	return short(`${words.charAt(0).toUpperCase()}${words.slice(1)}${where.length ? `: ${where.slice(0, 4).join(', ')}` : ''}`);
}

function parse(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}
