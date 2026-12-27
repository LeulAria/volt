/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { HostMessage } from './protocol';
import type { OfficeView } from './view';

type Compare = Extract<HostMessage, { type: 'compare' }>;

function element<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
	const made = document.createElement(tag);
	made.className = className;
	if (text !== undefined) {
		made.textContent = text;
	}
	parent.append(made);
	return made;
}

/** What changed between two versions: cell by cell for a workbook, slide by slide for a deck. */
export async function openCompare(root: HTMLElement, message: Compare): Promise<OfficeView> {
	root.className = 'compare';
	if (message.kind === 'sheet') {
		await sheets(root, message);
	} else {
		await slides(root, message);
	}
	return { dispose: () => undefined };
}

async function sheets(root: HTMLElement, message: Compare): Promise<void> {
	const { compareWorkbooks, formatAddress, formatValue, loadWorkbook } = await import('xlsx-vanilla-viewer');
	const [before, after] = await Promise.all([loadWorkbook(message.before, { fileName: message.beforeName }), loadWorkbook(message.after, { fileName: message.afterName })]);
	const result = compareWorkbooks(before, after, { maxDifferences: 2000 });
	const top = element(root, 'div', 'top');
	element(top, 'b', '', result.count ? `${result.count}${result.truncated ? '+' : ''} change${result.count === 1 ? '' : 's'}` : 'No changes');
	element(top, 'span', '', result.count ? 'Values, formulas, formats, sheets, names, tables and validation' : 'The cells of these versions are the same.');
	const table = () => {
		const made = element(root, 'table');
		const head = element(element(made, 'thead'), 'tr');
		['Cell', message.beforeLabel, message.afterLabel].forEach(label => element(head, 'th', '', label));
		return element(made, 'tbody');
	};
	const show = (side: { value: unknown; formula?: string; style?: { numFmt?: string } }) => {
		if (side.formula) {
			return `=${side.formula}`;
		}
		const value = side.value as { error?: string } | string | number | boolean | null;
		if (value === null || value === undefined) {
			return '';
		}
		if (typeof value === 'object') {
			return value.error ?? '';
		}
		try {
			const text = formatValue(value, side.style?.numFmt ?? 'General') as unknown;
			return typeof text === 'string' ? text : (text as { text?: string })?.text ?? String(value);
		} catch {
			return String(value);
		}
	};
	if (result.workbook.length) {
		element(root, 'h3', '', 'Workbook');
		const body = table();
		for (const change of result.workbook) {
			const line = element(body, 'tr');
			const what = 'sheet' in change ? change.sheet : 'name' in change ? change.name : change.to;
			element(line, 'td', '', what);
			const [was, is] = change.kind === 'sheetAdded' || change.kind === 'nameAdded' ? ['', 'Added'] : change.kind === 'sheetRemoved' || change.kind === 'nameRemoved' ? ['Removed', '']
				: change.kind === 'sheetRenamed' ? [change.from, change.to] : change.kind === 'sheetMoved' ? [`Position ${change.from + 1}`, `Position ${change.to + 1}`] : ['Changed', 'Changed'];
			element(line, 'td', was ? 'before' : '', was);
			element(line, 'td', is ? 'after' : '', is);
		}
	}
	for (const sheet of result.sheets) {
		if (!sheet.cells.length && !sheet.structure.length) {
			continue;
		}
		element(root, 'h3', '', sheet.name);
		const body = table();
		for (const change of sheet.structure) {
			const line = element(body, 'tr');
			element(line, 'td', '', change.kind.replace(/([A-Z])/g, ' $1').replace(/^./, first => first.toUpperCase()));
			element(line, 'td');
			element(line, 'td');
		}
		for (const change of sheet.cells) {
			const line = element(body, 'tr');
			element(line, 'td', '', formatAddress(change.address));
			const format = change.kind === 'format';
			const was = format ? 'Format' : show(change.before);
			const is = format ? `New ${(change.attributes ?? ['format']).map(name => name.replace(/([A-Z])/g, ' $1').toLowerCase()).join(', ')}` : show(change.after);
			element(line, 'td', was ? 'before' : '', was).title = was;
			element(line, 'td', is ? 'after' : '', is).title = is;
		}
	}
}

async function slides(root: HTMLElement, message: Compare): Promise<void> {
	const { pptxTools } = await import('ooxml-core/pptx/automation');
	const run = async (name: string, bytes: Uint8Array, input: unknown) => {
		const tool = pptxTools.find(candidate => candidate.name === name);
		if (tool?.kind !== 'read') {
			throw new Error(`${name} is missing`);
		}
		return await tool.run(bytes, input) as Record<string, unknown>;
	};
	const read = async (bytes: Uint8Array) => {
		const count = Number((await run('get_metadata', bytes, {})).slideCount) || 0;
		return Promise.all(Array.from({ length: count }, async (_, slideIndex) => {
			const slide = await run('get_slide', bytes, { slideIndex }) as { notes?: string; elements?: { type: string; text?: string }[] };
			const { svg } = await run('export_slide_svg', bytes, { slideIndex, includePictures: true }) as { svg: string };
			const words = (slide.elements ?? []).map(item => item.text ?? '').filter(Boolean);
			return { svg, notes: slide.notes ?? '', words, title: words[0] ?? '' };
		}));
	};
	const [before, after] = await Promise.all([read(message.before), read(message.after)]);
	type Slide = typeof before[number];

	// Slides pair in order: the same picture first, then the same title or enough shared text.
	const alike = (a: Slide, b: Slide) => {
		if (a.svg === b.svg) {
			return 3;
		}
		if (a.title && a.title === b.title) {
			return 2;
		}
		const words = new Set(a.words.join(' ').split(/\s+/));
		const shared = b.words.join(' ').split(/\s+/).filter(word => words.has(word)).length;
		return shared > 0 && shared >= Math.min(words.size, 4) / 2 ? 1 : 0;
	};
	const best: number[][] = Array.from({ length: before.length + 1 }, () => new Array(after.length + 1).fill(0));
	for (let i = before.length - 1; i >= 0; i--) {
		for (let j = after.length - 1; j >= 0; j--) {
			const same = alike(before[i], after[j]);
			best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], same ? same + best[i + 1][j + 1] : 0);
		}
	}
	const pairs: [Slide | undefined, Slide | undefined, number][] = [];
	for (let i = 0, j = 0; i < before.length || j < after.length;) {
		const same = i < before.length && j < after.length ? alike(before[i], after[j]) : 0;
		if (same && best[i][j] === same + best[i + 1][j + 1]) {
			pairs.push([before[i++], after[j++], j]);
		} else if (j >= after.length || (i < before.length && best[i][j] === best[i + 1][j])) {
			// A slide replaced in place reads as one change, not as one gone and one new.
			const replaced = j < after.length && best[i][j] === best[i + 1][j + 1];
			pairs.push([before[i++], replaced ? after[j++] : undefined, replaced ? j : i]);
		} else {
			pairs.push([undefined, after[j++], j]);
		}
	}

	const changed = pairs.filter(([a, b]) => a?.svg !== b?.svg || a?.notes !== b?.notes);
	const top = element(root, 'div', 'top');
	element(top, 'b', '', changed.length ? `${changed.length} slide${changed.length === 1 ? '' : 's'} changed` : 'No slides changed');
	element(top, 'span', '', `${message.beforeLabel} \u2192 ${message.afterLabel}`);
	const picture = (parent: HTMLElement, slide: Slide | undefined) => {
		const frame = element(parent, 'div', `slide${slide ? '' : ' none'}`, slide ? undefined : 'Not in this version');
		if (slide) {
			// As an image: the file's own markup never runs in this page.
			const image = element(frame, 'img');
			image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(slide.svg)}`;
			image.alt = slide.title;
		}
	};
	for (const [a, b, number] of [...changed, ...pairs.filter(pair => !changed.includes(pair))]) {
		const isChanged = a?.svg !== b?.svg || a?.notes !== b?.notes;
		const row = element(root, 'div', `pair${isChanged ? ' changed' : ''}`);
		element(row, 'span', 'n', String(number));
		picture(row, a);
		picture(row, b);
		const gone = a && b ? a.words.filter(words => !b.words.includes(words)) : [];
		const fresh = a && b ? b.words.filter(words => !a.words.includes(words)) : [];
		const notes: string[] = !a ? ['New slide'] : !b ? ['Removed'] : !isChanged ? ['Unchanged'] : [
			...(fresh.length ? [`Now says: ${fresh.join('; ').slice(0, 220)}`] : []),
			...(gone.length ? [`No longer says: ${gone.join('; ').slice(0, 220)}`] : []),
			...(a.notes !== b.notes ? ['Speaker notes changed'] : []),
			...(!fresh.length && !gone.length && a.svg !== b.svg ? ['Layout or style changed'] : []),
		];
		element(row, 'div', 'what', notes.join('. '));
	}
}
