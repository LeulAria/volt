/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './googleFormulas';
import type { AutomationTool } from 'ooxml-core/automation';
import { type CellAddress, type CellRange, createEditSession, createWorkbook, type EditSession, forEachCell, formatAddress, formatRange, getCellAt, isCellError, loadWorkbook, parseAddress, parseRange, type PivotAggregate, saveWorkbook, type Workbook } from 'xlsx-vanilla-viewer';
import type { DeckSpec } from './deck';
import type { OfficeToolCall } from './protocol';

export interface ToolResult {
	readonly text?: string;
	readonly error?: string;
	readonly bytes?: Uint8Array;
	/** A PNG data URL. */
	readonly image?: string;
	/** The copy asked for by its key is gone: send the bytes. */
	readonly missing?: boolean;
}

interface EngineApi {
	readonly methods: Record<string, { readonly sig: string; readonly doc?: string }>;
	readonly types: Record<string, string>;
}

const MAX_TEXT = 24_000;

/** Methods of the engine that are not edits an agent makes: macros, undo and the editor's own wiring. */
const HIDDEN = new Set(['assignButtonMacro', 'assignDrawingMacro', 'prepareButtonMacroRename', 'bindNewVbaProject', 'recoverWorksheetModules', 'insertLocalObject', 'batch', 'undo', 'redo', 'canUndo', 'canRedo', 'undoLabel', 'redoLabel', 'onChange', 'applyExternal', 'setAutoRecalc', 'autoRecalc', 'prepareCalculation', 'calculateSheet', 'calculateNow', 'editChartEx', 'validate', 'copy', 'copyAreas', 'cut', 'paste', 'setInk', 'addInk', 'calc', 'workbook', 'calculation', 'arrayFormulas']);

let api: Promise<EngineApi> | undefined;
const engineApi = () => api ??= fetch(new URL('./api.json', import.meta.url).href).then(response => response.json());

function clip(value: unknown): string {
	const text = typeof value === 'string' ? value : JSON.stringify(value);
	return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[cut at ${MAX_TEXT} of ${text.length} characters: read a smaller part]` : text;
}

type Office = Exclude<OfficeToolCall['format'], 'pdf'>;

/** Files as they were last read or written, by the host's key: the next call on one parses nothing again. */
const kept = new Map<string, { readonly bytes: Uint8Array; readonly workbook?: Workbook }>();

function keep(key: string | undefined, bytes: Uint8Array, workbook?: Workbook): void {
	if (key) {
		kept.delete(key);
		kept.set(key, { bytes, ...(workbook ? { workbook } : {}) });
		for (const old of [...kept.keys()].slice(0, -4)) {
			kept.delete(old);
		}
	}
}

async function toolsFor(format: Office): Promise<readonly AutomationTool[]> {
	if (format === 'pptx') {
		return (await import('ooxml-core/pptx/automation')).pptxTools as readonly AutomationTool[];
	}
	const { automationTools } = await import('ooxml-core/automation');
	return automationTools[format];
}

//#region Help

const XLSX_HELP = `Workbook steps for office_edit: { "do": <name>, "args": { <parameter>: <value> } }. \`sheet\` takes a sheet name or a zero-based index; ranges and cells take A1 text ("B2:D9"). Row and column numbers are zero-based.
Write cells with setCells: { "do": "setCells", "args": { "sheet": "Revenue", "cells": { "A1": "Month", "B2": "=SUM(B3:B9)", "C2": "12%" } } }. Text is read as if typed: "=..." is a formula (Excel and Google Sheets functions), "2026-01-31" a date, "'007" text.
Formats: { "do": "applyStyle", "args": { "sheet": "Revenue", "ranges": "A1:H1", "patch": { "font": { "bold": true, "color": { "rgb": "FFFFFF" } }, "fill": { "type": "pattern", "pattern": "solid", "fgColor": { "rgb": "1F4E79" } }, "numFmt": "$#,##0", "alignment": { "horizontal": "center" } } } }.
Chart: { "do": "chart", "args": { "sheet": "Summary", "type": "column", "title": "Revenue", "categories": "Summary!A4:A7", "series": [{ "name": "Revenue", "values": "Summary!B4:B7" }], "at": "A10:G26" } } (type: column, bar, line, area, pie, doughnut, scatter; "stacked": true).
Pivot table: { "do": "pivot", "args": { "sheet": "Pivot", "at": "A3", "source": "Revenue!A1:H49", "rows": ["Region"], "columns": ["Status"], "values": [{ "field": "Revenue", "summary": "sum" }] } }.
Every other step is one of these; ask office_help with their names for the parameters:`;

const DECK_HELP = `A NEW deck: one step { "do": "deck", "args": { style, brand, date, accent, slides } } with create: true sets every slide on one grid with embedded typefaces; say what each slide is, not where its boxes go. Afterwards other steps change single objects.
style: paper (warm white, orange), noir (black, amber), editorial (cream, serif), swiss (white, blue), dusk (navy, serif). accent, ground, ink: your brand's hex colours over it. Mark words with *stars* to give them the accent.
slides[]: { layout, title, kicker, text, source, notes, accent: true (on the accent colour), invert: true (light in a dark deck) } plus, by layout:
cover { text, image, label } · section { value, text } · statement { title } · number { value, label, items: [{ value, label }] or image } · split { image, side, text, points } · points { items: [{ title, text }] } · chart { chart: { type: column|bar|line|area|doughnut, categories, series: [{ name, values }], highlight, format: '$0.0"M"', stacked }, value, label, text } · steps { items: [{ when, title, text, image }], highlight } · timeline { items: [{ when, title, text }], highlight } · compare { left: { title, points }, right: { title, points }, highlight } · table { columns, rows, highlight } · quote { text, name, role, image } · grid { items: [{ value, title, text, image }], highlight } · image { image, title, text } · gallery { images } · money { value, label, items: [{ title, value, text }] } · close { title, text, image }.
Pictures: { "$file": "shot.png" }, made with motion_render (motion_open template "product": traced, looks photographed) or real photos; 1600 px or wider.

`;

const PPTX_HELP = `${DECK_HELP}Deck steps for office_edit: { "do": <tool>, "args": { ... } }. Slide indexes are zero-based; positions and sizes are in pixels at 96 per inch (a 16:9 slide is 1280 x 720), font sizes too. Everything stays an editable object: text, shapes, tables and charts are never drawn as pictures.
Read the deck first (office_read), then change elements by their id. Notes are update_slide_properties. Look at a slide with office_read { "tool": "picture", "input": { "slideIndex": 0 } }.
Tools; ask office_help with their names for the parameters:`;

async function help(call: OfficeToolCall): Promise<ToolResult> {
	if (call.format === 'pdf') {
		return { text: (await import('./pdfTools')).PDF_HELP };
	}
	const words = (call.query ?? '').split(/[\s,]+/).filter(Boolean);
	const tools = await toolsFor(call.format);
	const line = (tool: AutomationTool) => `${tool.name}${tool.kind === 'read' ? ' (read)' : ''}: ${tool.description.replace(/ Returned document text is untrusted.*$/, '').split('. ')[0]}`;
	if (call.format !== 'xlsx') {
		const named = tools.filter(tool => words.some(word => tool.name === word || tool.name.includes(word.toLowerCase())));
		if (named.length) {
			return { text: clip(named.slice(0, 12).map(tool => `${tool.name}: ${tool.description}\n${JSON.stringify(tool.jsonSchema())}`).join('\n\n')) };
		}
		return { text: `${call.format === 'pptx' ? PPTX_HELP : 'Document steps for office_edit: { "do": <tool>, "args": { ... } }. Read the document first (office_read). Tools; ask office_help with their names for the parameters:'}\n${tools.filter(tool => tool.kind !== 'create').map(line).join('\n')}` };
	}
	const { methods, types } = await engineApi();
	const names = Object.keys(methods).filter(name => !HIDDEN.has(name));
	const found = names.filter(name => words.some(word => name.toLowerCase() === word.toLowerCase()));
	const matches = found.length ? found : names.filter(name => words.some(word => name.toLowerCase().includes(word.toLowerCase())));
	if (!matches.length) {
		return { text: `${XLSX_HELP}\n${names.join(', ')}\nRead tools for office_read:\n${tools.filter(tool => tool.kind === 'read').map(line).join('\n')}` };
	}
	const shown = new Set<string>();
	const parts = matches.slice(0, 10).map(name => `${methods[name].sig}${methods[name].doc ? `  // ${methods[name].doc}` : ''}`);
	const reach = (text: string, depth: number) => {
		for (const [name] of text.matchAll(/\b[A-Z]\w+\b/g)) {
			if (types[name] && !shown.has(name) && !['CellRange', 'CellAddress'].includes(name)) {
				shown.add(name);
				parts.push(types[name]);
				if (depth) {
					reach(types[name], depth - 1);
				}
			}
		}
	};
	matches.slice(0, 10).forEach(name => reach(methods[name].sig, 2));
	return { text: clip(parts.join('\n')) };
}

//#endregion

//#region Workbooks

/** `(a: T, b?: { c: U })` as names and types. */
function parameters(sig: string): { name: string; type: string }[] {
	const open = sig.indexOf('(');
	const out: { name: string; type: string }[] = [];
	let depth = 0;
	let start = open + 1;
	for (let i = open; i < sig.length; i++) {
		const c = sig[i];
		if ('([{<'.includes(c)) {
			depth++;
		} else if (')]}'.includes(c) || (c === '>' && sig[i - 1] !== '=')) {
			depth--;
		}
		if ((c === ',' && depth === 1) || depth === 0) {
			const part = sig.slice(start, i).replace(/\/\*\*[\s\S]*?\*\//g, '').trim();
			const match = /^(\w+)\??:\s*([\s\S]+)$/.exec(part);
			if (match) {
				out.push({ name: match[1], type: match[2].trim() });
			}
			start = i + 1;
			if (depth === 0) {
				break;
			}
		}
	}
	return out;
}

function sheetIndex(workbook: Workbook, value: unknown): number {
	if (typeof value === 'number') {
		if (!workbook.sheets[value]) {
			throw new Error(`There is no sheet ${value}. Sheets: ${workbook.sheets.map((sheet, index) => `${index} "${sheet.name}"`).join(', ')}`);
		}
		return value;
	}
	const index = workbook.sheets.findIndex(sheet => sheet.name.toLowerCase() === String(value ?? workbook.sheets[0].name).toLowerCase());
	if (index < 0) {
		throw new Error(`There is no sheet "${String(value)}". Sheets: ${workbook.sheets.map(sheet => `"${sheet.name}"`).join(', ')}`);
	}
	return index;
}

function range(text: unknown): CellRange {
	const found = typeof text === 'string' ? parseRange(text.replace(/^.*!/, '').replace(/\$/g, '')) : text as CellRange;
	if (!found) {
		throw new Error(`${JSON.stringify(text)} is not a range like "B2:D9".`);
	}
	return found;
}

function cell(text: unknown): CellAddress {
	const found = typeof text === 'string' ? parseAddress(text.replace(/^.*!/, '').replace(/\$/g, '')) : text as CellAddress;
	if (!found) {
		throw new Error(`${JSON.stringify(text)} is not a cell like "B2".`);
	}
	return found;
}

/** A1 text where the engine wants addresses, also inside the objects its types describe. */
function coerce(value: unknown, type: string, types: Record<string, string>, depth = 0): unknown {
	if (typeof value === 'string') {
		if (/\bCellRange\[\]|CellRange\b.*\[\]/.test(type)) {
			return value.split(',').map(part => range(part.trim()));
		}
		if (/\bCellRange\b/.test(type) && !/\bstring\b/.test(type)) {
			return range(value);
		}
		if (/\bCellAddress\b/.test(type) && !/\bstring\b/.test(type)) {
			return cell(value);
		}
		return value;
	}
	if (Array.isArray(value)) {
		const inner = type.replace(/^readonly /, '').replace(/\[\]$/, '');
		return value.map(item => coerce(item, inner, types, depth));
	}
	if (value && typeof value === 'object' && depth < 5) {
		const name = [...type.matchAll(/\b[A-Z]\w+\b/g)].map(match => match[0]).find(candidate => types[candidate]?.includes('{'));
		const text = name ? types[name] : '';
		return Object.fromEntries(Object.entries(value).map(([key, item]) => {
			const property = new RegExp(`\\b${key}\\??:\\s*([^;]+);`).exec(text)?.[1] ?? '';
			return [key, property ? coerce(item, property, types, depth + 1) : item];
		}));
	}
	return value;
}

const names = (value: unknown): string[] => (Array.isArray(value) ? value : value ? [value] : []).map(String);

const CHART_TYPES: Readonly<Record<string, string>> = { column: 'column', bar: 'bar', line: 'line', area: 'area', pie: 'pie', doughnut: 'doughnut', scatter: 'scatter' };

const quoted = (name: string) => /^[A-Za-z_][\w.]*$/.test(name) ? name : `'${name.replace(/'/g, '\'\'')}'`;

function addChart(session: EditSession, args: Record<string, unknown>): unknown {
	const sheet = sheetIndex(session.workbook, args.sheet);
	const own = session.workbook.sheets[sheet].name;
	const reference = (value: unknown) => {
		const text = String(value ?? '').replace(/^=/, '');
		const bang = text.lastIndexOf('!');
		const name = bang >= 0 ? text.slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, '\'') : own;
		sheetIndex(session.workbook, name);
		const { start, end } = range(text.slice(bang + 1));
		return `${quoted(name)}!${formatAddress(start).replace(/([A-Z]+)(\d+)/, '$$$1$$$2')}:${formatAddress(end).replace(/([A-Z]+)(\d+)/, '$$$1$$$2')}`;
	};
	const type = String(args.type ?? 'column').toLowerCase();
	const chartType = CHART_TYPES[type];
	if (!chartType) {
		throw new Error(`There is no chart type "${type}": ${Object.keys(CHART_TYPES).join(', ')}.`);
	}
	const at = range(args.at ?? 'H2:O18');
	const series = (Array.isArray(args.series) ? args.series : []) as { name?: string; values?: string; color?: string }[];
	if (!series.length) {
		throw new Error('A chart needs series: [{ "name": "Revenue", "values": "Sheet!B2:B9" }].');
	}
	const read = (reference: string) => {
		const bang = reference.lastIndexOf('!');
		const from = session.workbook.sheets[sheetIndex(session.workbook, reference.slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, '\''))];
		const area = range(reference.slice(bang + 1));
		const values: unknown[] = [];
		for (let row = area.start.row; row <= area.end.row; row++) {
			for (let col = area.start.col; col <= area.end.col; col++) {
				values.push(getCellAt(from, { row, col })?.value ?? null);
			}
		}
		return values;
	};
	const categories = args.categories ? reference(args.categories) : undefined;
	// eslint-disable-next-line local/code-no-dangerous-type-assertions
	return session.addChart(sheet, {
		chartType,
		...(args.stacked ? { grouping: 'stacked', barOverlap: 100 } : {}),
		...(args.title ? { title: String(args.title) } : {}),
		showLegend: series.length > 1 || type === 'pie' || type === 'doughnut',
		legendPosition: 'b',
		series: series.map(item => {
			const valuesRef = reference(item.values);
			return {
				...(item.name ? { name: item.name } : {}),
				valuesRef,
				values: read(valuesRef).map(value => typeof value === 'number' ? value : null),
				...(categories ? { categoriesRef: categories } : {}),
				categories: categories ? read(categories).map(value => typeof value === 'number' ? value : String(value ?? '')) : [],
				...(item.color ? { color: { rgb: item.color.replace('#', '').toUpperCase() } } : {}),
			};
		}),
		anchor: { from: { ...at.start, colOffset: 0, rowOffset: 0 }, to: { row: at.end.row + 1, col: at.end.col + 1, colOffset: 0, rowOffset: 0 } },
	} as Parameters<EditSession['addChart']>[1]);
}

function addPivot(session: EditSession, args: Record<string, unknown>): unknown {
	const source = String(args.source ?? '');
	const bang = source.lastIndexOf('!');
	const sourceSheet = sheetIndex(session.workbook, bang >= 0 ? source.slice(0, bang).replace(/^'|'$/g, '') : args.sheet);
	const area = range(source.slice(bang + 1));
	const wanted = String(args.sheet ?? 'Pivot');
	let sheet = session.workbook.sheets.findIndex(candidate => candidate.name.toLowerCase() === wanted.toLowerCase());
	if (sheet < 0) {
		sheet = session.addSheet(wanted);
	}
	const [rowField, secondRowField, ...moreRowFields] = names(args.rows);
	const [columnField, ...moreColumnFields] = names(args.columns);
	const values = (Array.isArray(args.values) ? args.values : [args.values]).filter(Boolean).map(value => typeof value === 'string' ? { field: value } : value as { field: string; summary?: string; caption?: string });
	if (!rowField || !values.length) {
		throw new Error('A pivot table needs rows and values, by their column headings.');
	}
	const [first, ...rest] = values;
	const filter = names(args.filters)[0];
	const from = session.workbook.sheets[sourceSheet].name;
	return session.createPivotTable(sheet, cell(args.at ?? 'A3'), {
		source: `${quoted(from)}!${formatRange(area)}`,
		rowField,
		...(secondRowField ? { secondRowField } : {}),
		...(moreRowFields.length ? { moreRowFields } : {}),
		...(columnField ? { columnField } : {}),
		...(moreColumnFields.length ? { moreColumnFields } : {}),
		...(filter ? { pageFilter: { field: filter } } : {}),
		valueField: first.field,
		aggregate: (first.summary ?? 'sum') as PivotAggregate,
		...(rest.length ? { additionalValues: rest.map(value => ({ field: value.field, aggregate: (value.summary ?? 'sum') as PivotAggregate, ...(value.caption ? { caption: value.caption } : {}) })) } : {}),
		...(args.name ? { name: String(args.name) } : {}),
		...(args.numberFormat ? { valueNumberFormat: String(args.numberFormat) } : {}),
	});
}

async function editWorkbook(call: OfficeToolCall, bytes: Uint8Array | undefined): Promise<ToolResult> {
	const { methods, types } = await engineApi();
	const workbook = bytes ? kept.get(call.key ?? '')?.workbook ?? await loadWorkbook(bytes) : createWorkbook();
	// Changed in place from here on: a failed step must not leave half of it for the next call.
	kept.delete(call.key ?? '');
	const session = createEditSession(workbook);
	const said: string[] = [];
	for (const [index, step] of (call.steps ?? []).entries()) {
		const args = (step.args ?? {}) as Record<string, unknown> | unknown[];
		const named = Array.isArray(args) ? {} : args;
		try {
			let result: unknown;
			if (step.do === 'setCells') {
				const sheet = sheetIndex(workbook, named.sheet);
				const cells = Object.entries((named.cells ?? {}) as Record<string, unknown>);
				session.batch('Write cells', () => cells.forEach(([address, text]) => {
					const at = cell(address);
					session.setCellInput(sheet, at.row, at.col, text === null ? '' : String(text));
				}));
				result = `${cells.length} cells`;
			} else if (step.do === 'chart') {
				result = addChart(session, named);
			} else if (step.do === 'pivot') {
				result = addPivot(session, named);
			} else {
				const method = Object.prototype.hasOwnProperty.call(methods, step.do) && !HIDDEN.has(step.do) ? methods[step.do] : undefined;
				if (!method) {
					throw new Error(`there is no step "${step.do}". office_help lists them.`);
				}
				const wanted = parameters(method.sig);
				const unknown = Object.keys(named).filter(key => !wanted.some(parameter => parameter.name === key));
				if (unknown.length) {
					throw new Error(`no parameter ${unknown.join(', ')}. It is ${method.sig}`);
				}
				const values = wanted.map((parameter, position) => {
					const value = Array.isArray(args) ? args[position] : named[parameter.name];
					return parameter.name === 'sheet' && value !== undefined ? sheetIndex(workbook, value) : coerce(value, parameter.type, types);
				});
				while (values.length && values[values.length - 1] === undefined) {
					values.pop();
				}
				result = (session as unknown as Record<string, (...values: unknown[]) => unknown>)[step.do](...values);
			}
			said.push(`${index + 1}. ${step.do}${result === undefined ? '' : `: ${clip(result).slice(0, 400)}`}`);
		} catch (err) {
			// Nothing is written: the file stays as it was.
			return { error: `Step ${index + 1} (${step.do}) failed, so nothing was changed: ${err instanceof Error ? err.message : String(err)}` };
		}
	}
	session.calculateNow({ full: true });
	const errors: string[] = [];
	for (const sheet of workbook.sheets) {
		forEachCell(sheet, (value, row, col) => {
			if (value.formula && isCellError(value.value) && errors.length < 20) {
				errors.push(`${sheet.name}!${formatAddress({ row, col })} ${value.value.error} (=${value.formula})`);
			}
		});
	}
	// A cell in a loop shows 0 and no error, so it is named apart.
	const circular = session.calc.circularCells().slice(0, 20).map(at => `${workbook.sheets[at.sheet]?.name}!${formatAddress(at)}`);
	const problems = [
		...(errors.length ? [`Formulas with errors now: ${errors.join('; ')}`] : []),
		...(circular.length ? [`Circular formulas (they refer to themselves and show 0): ${circular.join(', ')}`] : []),
	];
	const saved = await saveWorkbook(workbook, 'xlsx') as unknown as Uint8Array | Blob;
	const written = saved instanceof Blob ? new Uint8Array(await saved.arrayBuffer()) : saved;
	keep(call.key, written, workbook);
	return {
		bytes: written,
		text: `${said.join('\n')}\n${problems.length ? problems.join('\n') : 'Every formula calculates.'}`,
	};
}

//#endregion

/** Loaded without `decode()`, which waits for the page to be seen. */
function loadImage(source: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error('The picture could not be drawn.'));
		image.src = source;
	});
}

async function picture(bytes: Uint8Array, input: unknown): Promise<ToolResult> {
	const tool = (await toolsFor('pptx')).find(candidate => candidate.name === 'export_slide_svg');
	const slideIndex = Number((input as { slideIndex?: unknown } | undefined)?.slideIndex ?? 0);
	if (tool?.kind !== 'read') {
		throw new Error('Slides cannot be drawn in this version.');
	}
	const { svg } = await tool.run(bytes, { slideIndex, includePictures: true }) as { svg: string };
	const faces = await (await import('./deckFonts')).deckFontStyles(svg);
	const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(faces ? svg.replace(/(<svg[^>]*>)/, `$1<style>${faces}</style>`) : svg)}`);
	const canvas = document.createElement('canvas');
	canvas.width = image.naturalWidth || 1280;
	canvas.height = image.naturalHeight || 720;
	canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
	return { text: `Slide ${slideIndex + 1}`, image: canvas.toDataURL('image/png') };
}

/** A workbook as a person would skim it: each sheet's rows with formulas, a filled-down formula named once. */
async function overview(workbook: Workbook, rows: number): Promise<string> {
	const { displayText, formulaToR1C1 } = await import('xlsx-vanilla-viewer');
	// Files written by scripts hold formulas without results.
	createEditSession(workbook).calculateNow({ full: true });
	const out: string[] = [];
	for (const [index, sheet] of workbook.sheets.entries()) {
		const lines = new Map<number, string[]>();
		const above = new Map<number, string>();
		let last = 0;
		let hidden = 0;
		forEachCell(sheet, (value, row, col) => {
			if (value.value === null && !value.formula) {
				return;
			}
			last = Math.max(last, row);
			if (row >= rows || col > 40) {
				hidden++;
				return;
			}
			const name = formatAddress({ row: 0, col }).replace(/\d+$/, '');
			let text = displayText(workbook, value);
			if (value.formula) {
				let relative = value.formula;
				try {
					relative = formulaToR1C1(value.formula, { row, col });
				} catch {
					// Kept as it is written.
				}
				text = above.get(col) === relative ? `${text} (same formula)` : `${text} (=${value.formula})`;
				above.set(col, relative);
			} else {
				above.delete(col);
			}
			lines.set(row, [...lines.get(row) ?? [], `${name}:${text}`]);
		});
		const extras = [
			...(sheet.tables ?? []).map(table => `table ${table.name} ${formatRange(table.range)}`),
			...(sheet.pivotTables ?? []).map(pivot => `pivot ${pivot.name}`),
			...((sheet as { drawings?: { kind: string }[] }).drawings ?? []).map((drawing, at) => `${drawing.kind} #${at}`),
		];
		out.push(`--- Sheet ${index} "${sheet.name}", ${last + 1} rows${extras.length ? `. Has ${extras.join(', ')}` : ''}`);
		for (const [row, cells] of [...lines].sort((a, b) => a[0] - b[0])) {
			out.push(`${row + 1} ${cells.join(' | ')}`);
		}
		if (hidden) {
			out.push(`[${hidden} more cells: xlsx_read_range, or input { "rows": ${Math.min(last + 1, 500)} }]`);
		}
	}
	if (workbook.definedNames?.length) {
		out.push(`Names: ${workbook.definedNames.map(name => `${name.name} = ${(name as { refersTo?: string; formula?: string }).refersTo ?? (name as { formula?: string }).formula ?? ''}`).join('; ')}`);
	}
	return out.join('\n');
}

async function read(call: OfficeToolCall, bytes: Uint8Array): Promise<ToolResult> {
	if (call.format === 'pdf') {
		return (await import('./pdfTools')).readPdf(bytes, call.tool, (call.input ?? {}) as Record<string, unknown>);
	}
	const tools = await toolsFor(call.format);
	const run = async (name: string, input: unknown) => {
		const tool = tools.find(candidate => candidate.name === name);
		if (tool?.kind !== 'read') {
			throw new Error(`There is no read tool "${name}" for .${call.format}: ${tools.filter(candidate => candidate.kind === 'read').map(candidate => candidate.name).join(', ')}${call.format === 'pptx' ? ', picture' : ''}`);
		}
		return tool.run(bytes, input ?? {});
	};
	if (call.tool === 'picture' && call.format === 'pptx') {
		return picture(bytes, call.input);
	}
	if (call.tool) {
		return { text: clip(await run(call.tool, call.input)) };
	}
	// Without a tool: what is in it.
	if (call.format === 'xlsx') {
		return { text: clip(await overview(kept.get(call.key ?? '')?.workbook ?? await loadWorkbook(bytes), Number((call.input as { rows?: unknown } | undefined)?.rows) || 40)) };
	}
	if (call.format === 'docx') {
		return { text: clip(await run('docx_inspect', {})) };
	}
	const { slideCount } = await run('get_metadata', {}) as { slideCount: number };
	const slides = [];
	for (let slideIndex = 0; slideIndex < Math.min(slideCount, 40); slideIndex++) {
		const slide = await run('get_slide', { slideIndex }) as { notes?: string; elements?: { id: string; type: string; x: number; y: number; width: number; height: number; text?: string; chartType?: string; cells?: unknown }[] };
		slides.push(`--- Slide ${slideIndex}${slide.notes ? ` (notes: ${slide.notes.slice(0, 200)})` : ''}`);
		for (const item of slide.elements ?? []) {
			slides.push(`${item.id} ${item.type} ${item.x},${item.y} ${item.width}x${item.height}${item.chartType ? ` ${item.chartType}` : ''}${item.text ? ` "${item.text.slice(0, 300)}"` : ''}${item.cells ? ` ${JSON.stringify(item.cells).slice(0, 400)}` : ''}`);
		}
	}
	return { text: clip(`${slideCount} slides, 1280 x 720 unless said otherwise. Element: id type x,y size text\n${slides.join('\n')}`) };
}

async function editWithTools(call: OfficeToolCall & { readonly format: Office }, start: Uint8Array): Promise<ToolResult> {
	const tools = await toolsFor(call.format);
	let bytes = start;
	const said: string[] = [];
	for (const [index, step] of (call.steps ?? []).entries()) {
		const tool = tools.find(candidate => candidate.name === step.do);
		try {
			if (step.do === 'deck' && call.format === 'pptx') {
				if (index) {
					throw new Error('deck sets every slide: it comes first, other steps change what it made');
				}
				const made = await (await import('./deck')).makeDeck((step.args ?? {}) as unknown as DeckSpec);
				bytes = made.bytes;
				said.push(made.said);
				continue;
			}
			if (tool?.kind !== 'edit') {
				throw new Error(`there is no step "${step.do}". office_help lists them.`);
			}
			const { bytes: next, outputExtension: _, ...report } = await tool.run(bytes, step.args ?? {});
			bytes = next ?? bytes;
			const text = JSON.stringify(report);
			said.push(`${index + 1}. ${step.do}${next ? '' : ' (nothing to change)'}${text === '{}' ? '' : `: ${text.slice(0, 500)}`}`);
		} catch (err) {
			return { error: `Step ${index + 1} (${step.do}) failed, so nothing was changed: ${err instanceof Error ? err.message : String(err)}` };
		}
	}
	return { text: said.join('\n'), bytes };
}

async function blank(format: Office): Promise<Uint8Array> {
	if (format === 'pptx') {
		const { PptxHandler } = await import('ooxml-core/pptx');
		const { handler, data } = await PptxHandler.createBlank({ title: 'Presentation' });
		return handler.save(data.slides);
	}
	const { automationTools } = await import('ooxml-core/automation');
	const tool = automationTools.docx.find(candidate => candidate.name === 'docx_create');
	if (tool?.kind !== 'create') {
		throw new Error('A blank document cannot be made in this version.');
	}
	return tool.run({ paragraphs: [''] });
}

async function exportFile(call: OfficeToolCall, bytes: Uint8Array): Promise<ToolResult> {
	if (call.format === 'xlsx' && call.to === 'csv') {
		const workbook = await loadWorkbook(bytes);
		const { sheetToCsv } = await import('xlsx-vanilla-viewer');
		const sheet = sheetIndex(workbook, (call.input as { sheet?: unknown } | undefined)?.sheet ?? workbook.activeSheet ?? 0);
		return { bytes: new TextEncoder().encode(sheetToCsv(workbook, sheet)), text: `Sheet ${workbook.sheets[sheet].name}` };
	}
	if (call.to === 'png') {
		const at = Number((call.input as { at?: unknown } | undefined)?.at ?? (call.format === 'pdf' ? 1 : 0));
		const drawn = call.format === 'pdf' ? await (await import('./pdfTools')).pdfPicture(bytes, at) : await picture(bytes, { slideIndex: at });
		return { bytes: new Uint8Array(await (await fetch(drawn.image!)).arrayBuffer()), text: drawn.text };
	}
	switch (call.format) {
		case 'xlsx': {
			const { exportXlsxPdf } = await import('ooxml-core/xlsx/pdf-export');
			const made = await exportXlsxPdf(await loadWorkbook(bytes) as never) as Uint8Array | { bytes: Uint8Array };
			return { bytes: made instanceof Uint8Array ? made : made.bytes };
		}
		case 'pptx': return { bytes: (await (await import('ooxml-core/pptx/pdf-export')).exportPptxFilePdf(bytes)).bytes };
		case 'docx': {
			const tool = (await toolsFor('docx')).find(candidate => candidate.name === 'docx_export_pdf');
			return tool?.kind === 'export' ? { bytes: (await tool.run(bytes, {})).bytes } : { error: 'Word files cannot be exported in this version.' };
		}
		default: return { error: 'It is a PDF already.' };
	}
}

/** The changed slides or pages in one picture, so looking does not take another call. */
async function lookAt(call: OfficeToolCall, bytes: Uint8Array): Promise<string | undefined> {
	const shown = (call.look ?? []).slice(0, 12);
	if (!shown.length || (call.format !== 'pptx' && call.format !== 'pdf')) {
		return undefined;
	}
	const pictures = await Promise.all(shown.map(async at => loadImage((call.format === 'pdf' ? await (await import('./pdfTools')).pdfPicture(bytes, at) : await picture(bytes, { slideIndex: at })).image!)));
	if (pictures.length === 1) {
		return pictures[0].src;
	}
	const columns = pictures.length > 6 ? 3 : 2;
	const width = columns === 3 ? 640 : 760;
	const height = Math.round(Math.max(...pictures.map(image => width * image.naturalHeight / image.naturalWidth)));
	const canvas = document.createElement('canvas');
	canvas.width = columns * width + 12;
	canvas.height = Math.ceil(pictures.length / columns) * (height + 12) - 12;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#808080';
	context.fillRect(0, 0, canvas.width, canvas.height);
	pictures.forEach((image, index) => context.drawImage(image, (index % columns) * (width + 12), Math.floor(index / columns) * (height + 12), width, width * image.naturalHeight / image.naturalWidth));
	return canvas.toDataURL('image/png');
}

export async function runTool(call: OfficeToolCall, sent: Uint8Array | undefined): Promise<ToolResult> {
	if (call.op === 'help') {
		return help(call);
	}
	const bytes = sent ?? (call.op === 'create' ? undefined : kept.get(call.key ?? '')?.bytes);
	if (!bytes && call.op !== 'create') {
		return { missing: true };
	}
	if (call.op === 'read' || call.op === 'export') {
		if (sent) {
			keep(call.key, sent);
		}
		return call.op === 'read' ? read(call, bytes!) : exportFile(call, bytes!);
	}
	const start = call.op === 'create' ? undefined : bytes;
	const result = call.format === 'xlsx' ? await editWorkbook(call, start)
		: call.format === 'pdf' ? await (await import('./pdfTools')).editPdf(call.steps ?? [], start)
			: await editWithTools({ ...call, format: call.format }, start ?? await blank(call.format));
	if (!result.bytes) {
		return result;
	}
	if (call.format !== 'xlsx') {
		keep(call.key, result.bytes);
	}
	const image = await lookAt(call, result.bytes).catch(() => undefined);
	return image ? { ...result, image } : result;
}
