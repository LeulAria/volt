/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './googleFormulas';
import { compareWorkbooks, displayText, formatRange, getCellAt, loadWorkbook, mountEditor, parseRange, type Workbook } from 'xlsx-vanilla-viewer';
import { fontsReady } from './fonts';
import { post } from './host';
import type { OfficeAnchor, OfficeSelection } from './protocol';
import { AlignLeft, ArrowDownAZ, Baseline, Bold, ChartColumn, DecimalsArrowLeft, DecimalsArrowRight, Funnel, Grid2x2, Image, Italic, Link, MessageSquare, PaintBucket, PaintRoller, Percent, Search, Sigma, SquareFunction, Strikethrough, Table2, TableCellsMerge, Underline, WrapText } from 'lucide';
import { SHEET_LOOK, STATUS_LOOK, ZOOM_LOOK } from './look';
import { MenuItem, showMenu } from './menu';
import { NativeRibbon } from './ribbon';
import { styleInside, useWindowTheme } from './shadow';
import { askTool, Tool, Toolbar } from './toolbar';
import { around, boxOf, OfficeView, OpenOptions, pointer, shorten } from './view';

/** What the cells of `ref` show, row by row, for the agent and the comment. */
function valuesOf(workbook: Workbook | undefined, sheet: number, ref: string): string {
	const target = workbook?.sheets[sheet];
	const range = target && parseRange(ref.split(',')[0]);
	if (!target || !range) {
		return '';
	}
	const rows: string[] = [];
	for (let row = range.start.row; row <= Math.min(range.end.row, range.start.row + 11); row++) {
		const cells: string[] = [];
		for (let col = range.start.col; col <= Math.min(range.end.col, range.start.col + 7); col++) {
			const cell = getCellAt(target, { row, col });
			cells.push(cell ? `${displayText(workbook!, cell)}${cell.formula ? ` (=${cell.formula})` : ''}` : '');
		}
		if (cells.some(Boolean)) {
			rows.push(cells.join(' | '));
		}
	}
	return rows.join(' / ');
}

/** Numbers sit at the right of their cell, text at the left. */
function numeric(workbook: Workbook | undefined, sheet: number, ref: string): boolean {
	const range = parseRange(ref);
	const cell = range && workbook?.sheets[sheet] && getCellAt(workbook.sheets[sheet], range.start);
	return !!cell && /^[-+(]?[^A-Za-z]*\d/.test(displayText(workbook!, cell));
}

interface Command {
	readonly checked?: (context: unknown) => boolean;
	readonly value?: (context: unknown) => string;
}

/** The part of the editor its own ribbon is made from. */
interface EditorCore {
	readonly ctx: unknown;
	readonly commands: { get(id: string): Command | undefined; run(id: string, argument?: unknown): Promise<boolean>; isEnabled(id: string): boolean };
}

const OWN_TABS = new Set(['Home', 'Insert', 'Draw', 'Page Layout', 'Formulas', 'Data', 'Review', 'View']);

function sheetToolbar(element: HTMLElement, ask: () => void): { readonly bar: Toolbar; dispose(): void } {
	const core = (element as unknown as { core: EditorCore }).core;
	const native = element.shadowRoot!.querySelector<HTMLElement>('.xve-ribbon')!;
	const ribbon = new NativeRibbon(native, () => bar?.refresh());
	const enabled = (id: string) => core.commands.isEnabled(id);
	const checked = (id: string) => {
		try {
			return core.commands.get(id)?.checked?.(core.ctx);
		} catch {
			return undefined;
		}
	};
	const value = (id: string) => {
		try {
			return core.commands.get(id)?.value?.(core.ctx) ?? '';
		} catch {
			return '';
		}
	};
	const command = (id: string, label: string, icon: Tool['icon'], more: Partial<Tool> = {}): Tool => ({ label, icon, run: () => void core.commands.run(id), state: () => ({ disabled: !enabled(id), on: checked(id) }), ...more });
	/** Opens the picker the ribbon has for a command. */
	const picker = (id: string, label: string, icon: Tool['icon'], more: Partial<Tool> = {}): Tool => ({ label, icon, opens: true, run: anchor => void ribbon.press(`[data-command="${id}"]`, anchor), state: () => ({ disabled: !enabled(id) }), ...more });
	const pick = (id: string, label: string, shortcut?: string): MenuItem => ({ label, shortcut, disabled: !enabled(id), ...(checked(id) !== undefined ? { checked: checked(id) } : {}), run: () => void core.commands.run(id) });
	const separator: MenuItem = { label: '', separator: true };
	const menu = (label: string, icon: Tool['icon'], items: () => MenuItem[]): Tool => ({ label, icon, opens: true, run: anchor => showMenu(anchor, items()) });

	const bar: Toolbar = new Toolbar([
		{
			keep: 92, tools: [
				picker('home.font-name', 'Font', undefined, { width: 84, state: () => ({ disabled: !enabled('home.font-name'), value: value('home.font-name') }) }),
				picker('home.font-size', 'Font Size', undefined, { width: 20, state: () => ({ disabled: !enabled('home.font-size'), value: value('home.font-size') }) }),
			],
		},
		{ keep: 100, tools: [command('home.bold', 'Bold', Bold), command('home.italic', 'Italic', Italic), command('home.underline', 'Underline', Underline), command('home.strikethrough', 'Strikethrough', Strikethrough)] },
		{ keep: 96, tools: [picker('home.font-color', 'Text Color', Baseline, { run: anchor => void ribbon.press('Font Color options', anchor) }), picker('home.fill-color', 'Fill Color', PaintBucket, { run: anchor => void ribbon.press('Fill Color options', anchor) }), picker('home.borders', 'Borders', Grid2x2, { run: anchor => void ribbon.press('Borders options', anchor) })] },
		{
			keep: 84, tools: [
				menu('Align', AlignLeft, () => [
					pick('home.align-left', 'Left'), pick('home.align-center', 'Center'), pick('home.align-right', 'Right'), separator,
					pick('home.align-top', 'Top'), pick('home.align-middle', 'Middle'), pick('home.align-bottom', 'Bottom'), separator,
					pick('home.indent-increase', 'Increase Indent'), pick('home.indent-decrease', 'Decrease Indent'),
				]),
				command('home.wrap-text', 'Wrap Text', WrapText),
				menu('Merge Cells', TableCellsMerge, () => [pick('home.merge-center', 'Merge and Center'), pick('home.merge-across', 'Merge Across'), pick('home.merge-cells', 'Merge Cells'), separator, pick('home.unmerge', 'Unmerge')]),
			],
		},
		{
			keep: 88, advanced: true, tools: [
				picker('home.number-format', 'Number Format', undefined, { width: 62, state: () => ({ disabled: !enabled('home.number-format'), value: value('home.number-format') }) }),
				command('home.percent', 'Percent', Percent),
				command('home.decimal-decrease', 'Fewer Decimals', DecimalsArrowLeft),
				command('home.decimal-increase', 'More Decimals', DecimalsArrowRight),
			],
		},
		{
			keep: 80, advanced: true, tools: [
				menu('Functions', Sigma, () => [
					pick('home.autosum', 'Sum'), pick('home.autosum-average', 'Average'), pick('home.autosum-count', 'Count'), pick('home.autosum-max', 'Max'), pick('home.autosum-min', 'Min'), separator,
					pick('formulas.insert-function', 'All Functions...'), pick('formulas.name-manager', 'Named Ranges...'), separator,
					pick('formulas.trace-precedents', 'Trace Precedents'), pick('formulas.trace-dependents', 'Trace Dependents'), pick('formulas.error-checking', 'Check for Errors...'), pick('formulas.show-formulas', 'Show Formulas'),
				]),
				command('data.filter', 'Filter', Funnel),
				menu('Sort', ArrowDownAZ, () => [pick('data.sort-asc', 'Sort A to Z'), pick('data.sort-desc', 'Sort Z to A'), pick('data.sort-custom', 'Custom Sort...'), separator, pick('data.remove-duplicates', 'Remove Duplicates...'), pick('data.text-to-columns', 'Split Text to Columns...'), pick('data.validation', 'Data Validation...')]),
			],
		},
		{
			keep: 76, advanced: true, tools: [
				menu('Insert Chart', ChartColumn, () => [
					pick('insert.chart-column', 'Column'), pick('insert.chart-bar', 'Bar'), pick('insert.chart-line', 'Line'), pick('insert.chart-area', 'Area'), pick('insert.chart-pie', 'Pie'), pick('insert.chart-scatter', 'Scatter'), separator,
					pick('insert.chart', 'All Charts...'), separator,
					pick('insert.sparkline-line', 'Line Sparkline...'), pick('insert.sparkline-column', 'Column Sparkline...'),
				]),
				menu('Tables', Table2, () => [pick('insert.table', 'Table...'), pick('insert.pivot-table', 'Pivot Table...'), pick('insert.recommended-pivot-tables', 'Suggested Pivot Tables...'), separator, pick('insert.slicer', 'Slicer...'), pick('insert.timeline', 'Timeline...'), separator, pick('home.format-as-table', 'Table Style...')]),
			],
		},
		{ keep: 60, advanced: true, tools: [command('insert.link', 'Insert Link', Link), command('insert.pictures', 'Insert Picture', Image), command('home.format-painter', 'Copy Formatting', PaintRoller)] },
		{
			keep: 72, advanced: true, tools: [
				menu('Format', SquareFunction, () => [
					pick('format.cells', 'Format Cells...'), separator,
					pick('home.cf-new-rule', 'Conditional Formatting...'), pick('home.cf-color-scale', 'Color Scale'), pick('home.cf-data-bar', 'Data Bars'), pick('home.cf-icon-set', 'Icon Set'), pick('home.cf-manage', 'Manage Rules...'), separator,
					pick('view.freeze-panes', 'Freeze Here'), pick('view.freeze-top-row', 'Freeze Top Row'), pick('view.freeze-first-column', 'Freeze First Column'), pick('view.unfreeze', 'Unfreeze'), separator,
					pick('format.hide-rows', 'Hide Rows'), pick('format.unhide-rows', 'Unhide Rows'), pick('format.hide-columns', 'Hide Columns'), pick('format.unhide-columns', 'Unhide Columns'), pick('format.autofit-columns', 'Fit Column Width'), separator,
					pick('home.clear-formats', 'Clear Formatting'),
				]),
			].map(tool => ({ ...tool, text: 'Format', icon: undefined })),
		},
		{
			keep: 82, tools: [{
				label: 'Tools for what is selected', text: 'Selection', opens: true, strong: true,
				run: anchor => showMenu(anchor, ribbon.menus(() => anchor).filter(item => !OWN_TABS.has(item.label))),
				state: () => ({ hidden: !ribbon.contextual(OWN_TABS) }),
			}],
		},
		{ keep: 100, end: true, tools: [command('home.find', 'Find and Replace', Search, { run: () => void core.commands.run('home.replace') }), command('review.show-comments', 'Comments', MessageSquare), askTool(ask)] },
	], () => ribbon.menus(() => bar.element.querySelector<HTMLElement>('[aria-label=More]')!));
	return { bar, dispose: () => { ribbon.dispose(); bar.dispose(); } };
}

export async function openSheet(root: HTMLElement, options: OpenOptions): Promise<OfficeView> {
	await fontsReady();
	const csv = /\.(csv|tsv)$/i.test(options.name);
	const extension = /\.([^.]+)$/.exec(options.name)?.[1].toLowerCase() ?? 'xlsx';
	let selection: { sheet: number; ref: string; active: string } | undefined;
	/** The file as the last version has it, read again only when a version is described. */
	let base = options.bytes;
	let latest = options.bytes;
	let replacing = false;

	// eslint-disable-next-line prefer-const
	let tools: ReturnType<typeof sheetToolbar> | undefined;
	/** Where the selected cells are: under the headers the grid marks. */
	const selectedBox = () => {
		const grid = editor.element.shadowRoot;
		const marked = [...grid?.querySelectorAll('.xg-hd-sel') ?? []].map(header => header.getBoundingClientRect()).filter(rect => rect.width && rect.height);
		const left = Math.min(...marked.map(rect => rect.left));
		const top = Math.min(...marked.map(rect => rect.top));
		// Column headers are along the top, row headers down the left.
		const across = around(marked.filter(rect => rect.top <= top + 1 && rect.left > left + 1));
		const down = around(marked.filter(rect => rect.left <= left + 1 && rect.top > top + 1));
		return across && down ? new DOMRect(across.left, down.top, across.width, down.height) : undefined;
	};
	const describe = (picked: boolean, ref = selection?.ref, sheet = selection?.sheet ?? 0): OfficeSelection | undefined => {
		const workbook = editor.element.workbook;
		const name = workbook?.sheets[sheet]?.name;
		if (!ref || !name) {
			return undefined;
		}
		return {
			label: `${name}!${ref}`,
			quote: shorten(valuesOf(workbook, sheet, ref), 700),
			anchor: { type: 'cells', sheet: name, ref },
			at: boxOf(selectedBox(), pointer.x, pointer.y),
			picked,
			...(/[:,]/.test(ref) ? {} : { single: numeric(workbook, sheet, ref) ? 'left' : 'right' }),
		};
	};

	const pane = document.createElement('div');
	pane.className = 'editor-pane';
	root.classList.add('with-toolbar');
	root.append(pane);
	const editor = mountEditor(pane, {
		fileName: options.name,
		readOnly: options.readOnly,
		theme: options.dark ? 'dark' : 'light',
		authorName: 'You',
		googleFonts: false,
		customization: {
			// One place saves and shares: the artifact's own tab.
			capabilities: { share: false, open: false, save: false },
			contextMenu: {
				extraCommands: [{
					id: 'volt.ask',
					label: 'Ask the agent about this...',
					onSelect: context => {
						const about = describe(true, context.ref, context.sheet);
						if (about) {
							post({ type: 'ask', selection: about });
						}
					},
				}],
			},
		},
		onDirtyChange: dirty => dirty && !replacing && options.changed(),
		onWorkbookChange: () => {
			tools?.bar.refresh();
			if (editor?.dirty && !replacing) {
				options.changed();
			}
		},
		onFileCommand: event => {
			const command: string = event.detail.command;
			if (['save', 'saveAs', 'open', 'new', 'share', 'close'].includes(command)) {
				event.preventDefault();
				if (command.startsWith('save')) {
					options.save();
				}
			}
		},
		onSelectionChange: detail => {
			selection = detail;
			tools?.bar.refresh();
			clearTimeout(settle);
			post({ type: 'selection', selection: null });
			settle = setTimeout(tell, 180);
		},
	});
	let settle: ReturnType<typeof setTimeout> | undefined;
	const tell = () => {
		if (pointer.down) {
			settle = setTimeout(tell, 120);
			return;
		}
		// Selected by a hand, not by the keys, an agent or going back to a comment.
		if ((selection && pointer.used) || options.picking()) {
			post({ type: 'selection', selection: describe(options.picking()) ?? null });
		}
	};
	// An old format says it will be converted when saved: here it is a copy, made by the tab's own button.
	styleInside(editor.element, options.readOnly ? `${SHEET_LOOK} .xve-toasts { display: none !important; }` : SHEET_LOOK);
	useWindowTheme(editor.element);
	const status = editor.element.shadowRoot?.querySelector('.xve-status');
	if (status) {
		styleInside(status, STATUS_LOOK);
	}
	const zoom = editor.element.shadowRoot?.querySelector('office-ui-zoom-slider');
	if (zoom) {
		styleInside(zoom, ZOOM_LOOK);
	}
	await editor.load(options.bytes, options.name);
	const ask = () => {
		const about = describe(true);
		if (about) {
			post({ type: 'ask', selection: about });
		}
	};
	tools = options.readOnly ? undefined : sheetToolbar(editor.element, ask);
	// With Select on, the cell already selected is picked by a click too: nothing changes for the grid to tell.
	editor.element.addEventListener('click', () => {
		if (options.picking()) {
			clearTimeout(settle);
			settle = setTimeout(tell, 180);
		}
	});
	if (tools) {
		root.prepend(tools.bar.element);
	}
	editor.markClean();

	return {
		async save() {
			const bytes = await editor.saveBytes(csv ? 'csv' : extension === 'ods' ? 'ods' : 'xlsx');
			latest = bytes;
			return { bytes, settled: () => editor.markClean() };
		},
		async replace(bytes) {
			replacing = true;
			try {
				await editor.element.replaceContent(bytes);
				base = latest = bytes;
				editor.markClean();
			} finally {
				replacing = false;
			}
		},
		typing: () => (editor.element as unknown as { getToolbarProps?(): { editing?: boolean } }).getToolbarProps?.().editing === true,
		async summary() {
			if (latest === base) {
				return undefined;
			}
			const [before, now] = await Promise.all([loadWorkbook(base, { fileName: options.name }), loadWorkbook(latest, { fileName: options.name })]);
			base = latest;
			const changes = compareWorkbooks(before, now, { categories: ['enteredValue', 'formula', 'sheet'], maxDifferences: 200 });
			const parts = changes.sheets.filter(sheet => sheet.cells.length).map(sheet => {
				const where = sheet.ranges.slice(0, 3).map(range => formatRange(range.range)).join(', ');
				return `${sheet.name} ${where}${sheet.ranges.length > 3 ? ` and ${sheet.ranges.length - 3} more` : ''}`;
			});
			for (const change of changes.workbook) {
				if (change.kind === 'sheetAdded') {
					parts.push(`new sheet ${change.sheet}`);
				}
			}
			return parts.length ? `Edited ${parts.slice(0, 3).join('; ')}` : 'Edited formatting';
		},
		theme: dark => editor.update({ theme: dark ? 'dark' : 'light' }),
		undo: redo => void (redo ? editor.redo() : editor.undo()),
		canUndo: redo => redo ? editor.canRedo() : editor.canUndo(),
		reveal(anchor: OfficeAnchor) {
			if (anchor.type === 'cells') {
				const index = editor.element.workbook?.sheets.findIndex(sheet => sheet.name === anchor.sheet) ?? -1;
				if (index >= 0) {
					editor.setActiveSheet(index);
					editor.select(anchor.ref);
				}
			}
		},
		async export(format) {
			const name = options.name.replace(/\.[^.]+$/, '');
			if (format === 'csv') {
				post({ type: 'download', name: `${name}.csv`, bytes: await editor.saveBytes('csv') });
				return;
			}
			const { exportXlsxPdf } = await import('ooxml-core/xlsx/pdf-export');
			const workbook = await loadWorkbook(await editor.saveBytes('xlsx'), { fileName: `${name}.xlsx` });
			const pdf = await exportXlsxPdf(workbook as never, { fileName: options.name });
			post({ type: 'download', name: `${name}.pdf`, bytes: (pdf instanceof Uint8Array ? pdf : (pdf as { bytes: Uint8Array }).bytes) });
		},
		dispose() {
			clearTimeout(settle);
			tools?.dispose();
			editor.destroy();
		},
	};
}
