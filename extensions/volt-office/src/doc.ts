/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mountEditor } from 'docx-vanilla-viewer';
import { fontsReady } from './fonts';
import { post } from './host';
import type { OfficeAnchor, OfficeSelection } from './protocol';
import { AlignLeft, Baseline, Bold, ChartColumn, Highlighter, Image, Italic, Link, List, ListOrdered, MessageSquare, PaintRoller, PenLine, RemoveFormatting, Search, Strikethrough, Table2, Underline } from 'lucide';
import { DOC_LOOK, DOC_STATUS_LOOK, ZOOM_LOOK } from './look';
import { MenuItem, showMenu } from './menu';
import { NativeRibbon } from './ribbon';
import { styleInside, useWindowTheme } from './shadow';
import { askTool, Tool, Toolbar } from './toolbar';
import { boxOf, OfficeView, OpenOptions, pointer, shorten } from './view';

/** A command of the ribbon, by what it says it does. */
const action = (value: Record<string, string>) => `[data-action='${JSON.stringify(value)}']`;

const OWN_TABS = new Set(['Home', 'Insert', 'Draw', 'Design', 'Layout', 'References', 'Mailings', 'Review', 'View', 'Developer']);

function documentToolbar(element: HTMLElement, ask: () => void): { readonly bar: Toolbar; dispose(): void } {
	const ribbon = new NativeRibbon(element.shadowRoot!.querySelector<HTMLElement>('office-ui-ribbon')!, () => bar?.refresh());
	const command = (key: string, label: string, icon: Tool['icon'], more: Partial<Tool> = {}): Tool => ({ label, icon, run: anchor => void ribbon.press(key, anchor), state: () => ribbon.state(key), ...more });
	const pick = (key: string, label: string, anchor: HTMLElement): MenuItem => {
		const state = ribbon.state(key);
		return { label, disabled: state.disabled, ...(state.on !== undefined ? { checked: state.on } : {}), run: () => void ribbon.press(key, anchor) };
	};
	const separator: MenuItem = { label: '', separator: true };
	const styles = ['Normal', 'Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Heading 3', 'Quote', 'List Paragraph'];
	const bar: Toolbar = new Toolbar([
		{
			keep: 90, tools: [{
				label: 'Style', opens: true, width: 68,
				run: anchor => showMenu(anchor, [...styles.map(style => pick(style, style, anchor)), separator, pick('More styles', 'All Styles...', anchor)]),
				state: () => ({ value: styles.find(style => ribbon.state(style).on) ?? 'Style' }),
			}],
		},
		{
			keep: 92, tools: [
				command('Font family', 'Font', undefined, { opens: true, width: 84, state: () => ({ ...ribbon.state('Font family'), on: undefined, value: ribbon.value('Font family') }) }),
				command('Font size', 'Font Size', undefined, { opens: true, width: 20, state: () => ({ ...ribbon.state('Font size'), on: undefined, value: ribbon.value('Font size') }) }),
			],
		},
		{
			keep: 100, tools: [
				command(action({ type: 'format', key: 'bold' }), 'Bold', Bold), command(action({ type: 'format', key: 'italic' }), 'Italic', Italic),
				command(action({ type: 'format', key: 'underline' }), 'Underline', Underline), command(action({ type: 'format', key: 'strike' }), 'Strikethrough', Strikethrough),
			],
		},
		{ keep: 94, tools: [command('Font color options', 'Text Color', Baseline, { opens: true }), command('Text highlight options', 'Highlight', Highlighter, { opens: true })] },
		{
			keep: 86, tools: [
				{
					label: 'Align', icon: AlignLeft, opens: true, run: anchor => showMenu(anchor, [
						...(['left', 'center', 'right', 'justify'] as const).map(value => pick(action({ type: 'align', value }), value === 'justify' ? 'Justify' : `Align ${value[0].toUpperCase()}${value.slice(1)}`, anchor)), separator,
						pick(action({ type: 'paragraph', key: 'indent', value: 'increase' }), 'Increase Indent', anchor), pick(action({ type: 'paragraph', key: 'indent', value: 'decrease' }), 'Decrease Indent', anchor), separator,
						pick(action({ type: 'formatDialog', kind: 'paragraph' }), 'Spacing and Paragraph...', anchor),
					]),
				},
				command(action({ type: 'list', key: 'bullet' }), 'Bulleted List', List), command(action({ type: 'list', key: 'number' }), 'Numbered List', ListOrdered),
			],
		},
		{
			keep: 80, advanced: true, tools: [
				command(action({ type: 'tablePicker' }), 'Insert Table', Table2, { opens: true }), command(action({ type: 'insertPicture' }), 'Insert Picture', Image),
				command(action({ type: 'formatDialog', kind: 'insertChart' }), 'Insert Chart', ChartColumn), command(action({ type: 'link' }), 'Insert Link', Link),
			],
		},
		{ keep: 70, advanced: true, tools: [command(action({ type: 'formatPainter' }), 'Copy Formatting', PaintRoller), command(action({ type: 'clear' }), 'Clear Formatting', RemoveFormatting)] },
		{
			keep: 82, tools: [{
				label: 'Tools for what is selected', text: 'Selection', opens: true, strong: true,
				run: anchor => showMenu(anchor, ribbon.menus(() => anchor).filter(item => !OWN_TABS.has(item.label))),
				state: () => ({ hidden: !ribbon.contextual(OWN_TABS) }),
			}],
		},
		{
			keep: 100, end: true, tools: [
				command(action({ type: 'search' }), 'Find', Search), command(action({ type: 'review', key: 'trackChanges' }), 'Track Changes', PenLine), command(action({ type: 'comments', key: 'toggle' }), 'Comments', MessageSquare), askTool(ask),
			],
		},
	], () => ribbon.menus(() => bar.element.querySelector<HTMLElement>('[aria-label=More]')!));
	return { bar, dispose: () => { ribbon.dispose(); bar.dispose(); } };
}

export async function openDocument(root: HTMLElement, options: OpenOptions): Promise<OfficeView> {
	await fontsReady();
	let settle: ReturnType<typeof setTimeout> | undefined;
	let replacing = false;
	const pane = document.createElement('div');
	pane.className = 'editor-pane';
	root.classList.add('with-toolbar');
	root.append(pane);
	const editor = mountEditor(pane, {
		fileName: options.name,
		readOnly: options.readOnly,
		theme: options.dark ? 'dark' : 'light',
		reviewAuthor: 'You',
		onDirtyChange: dirty => dirty && !replacing && options.changed(),
		onDocumentChange: () => !replacing && options.changed(),
		onFileCommand: event => {
			const command = (event.detail as { command?: string }).command ?? '';
			if (['save', 'saveAs', 'open', 'new', 'share', 'close'].includes(command)) {
				event.preventDefault();
				if (command.startsWith('save')) {
					options.save();
				}
			}
		},
		onSelectionChange: () => {
			clearTimeout(settle);
			post({ type: 'selection', selection: null });
			settle = setTimeout(tell, 180);
		},
	});
	/** Rects inside the page are given at its own scale, not the one it is shown at. */
	const onScreen = (rect: DOMRect) => {
		const paper = editor.element.shadowRoot?.querySelector('.dve-paper');
		const scale = paper && Number(getComputedStyle(paper).zoom) || 1;
		return new DOMRect(rect.x * scale, rect.y * scale, rect.width * scale, rect.height * scale);
	};
	const selected = (): OfficeSelection | undefined => {
		const shadow = editor.element.shadowRoot as (ShadowRoot & { getSelection?(): Selection | null }) | null;
		const range = shadow?.getSelection?.() ?? document.getSelection();
		const quote = shorten(range?.toString() ?? '');
		if (!quote) {
			return undefined;
		}
		const page = editor.getPage();
		return { label: `Page ${page}`, quote, anchor: { type: 'text', quote, page }, at: boxOf(range instanceof Selection && range.rangeCount ? onScreen(range.getRangeAt(0).getBoundingClientRect()) : undefined, pointer.x, pointer.y), picked: options.picking() };
	};
	const tell = () => {
		if (pointer.down) {
			settle = setTimeout(tell, 120);
			return;
		}
		const selection = selected();
		if (selection) {
			post({ type: 'selection', selection });
		}
	};
	// With Select on, a click picks the paragraph it is in; dragging picks a passage as always.
	editor.element.addEventListener('click', event => {
		const block = options.picking() ? event.composedPath().find((node): node is HTMLElement => node instanceof HTMLElement && node.matches('.ProseMirror p, .ProseMirror :is(h1, h2, h3, h4, h5, h6)')) : undefined;
		const quote = block && !selected() ? shorten(block.textContent ?? '', 700) : '';
		if (block && quote) {
			clearTimeout(settle);
			settle = setTimeout(() => {
				const page = editor.getPage();
				post({ type: 'selection', selection: { label: `Page ${page}`, quote, anchor: { type: 'text', quote, page }, at: boxOf(onScreen(block.getBoundingClientRect()), pointer.x, pointer.y), picked: true } });
			}, 180);
		}
	});
	styleInside(editor.element, DOC_LOOK);
	useWindowTheme(editor.element);
	const status = editor.element.shadowRoot?.querySelector('office-ui-status-bar');
	if (status) {
		styleInside(status, DOC_STATUS_LOOK);
	}
	const zoom = editor.element.shadowRoot?.querySelector('office-ui-zoom-slider');
	if (zoom) {
		styleInside(zoom, ZOOM_LOOK);
	}
	await editor.load(options.bytes);
	editor.markClean();
	const tools = options.readOnly ? undefined : documentToolbar(editor.element, () => post({ type: 'ask', selection: selected() ?? { label: `Page ${editor.getPage()}`, anchor: { type: 'text', quote: '', page: editor.getPage() }, at: boxOf(undefined), picked: true } }));
	if (tools) {
		root.prepend(tools.bar.element);
	}
	return {
		async save() {
			const bytes = new Uint8Array(await (await editor.save()).arrayBuffer());
			return { bytes, settled: () => editor.markClean() };
		},
		async replace(bytes) {
			replacing = true;
			try {
				await (editor.element as unknown as { replaceContent(bytes: Uint8Array): Promise<void> }).replaceContent(bytes);
				editor.markClean();
			} finally {
				replacing = false;
			}
		},
		theme: dark => editor.update({ theme: dark ? 'dark' : 'light' }),
		undo: redo => void (redo ? editor.redo() : editor.undo()),
		canUndo: redo => redo ? editor.canRedo() : editor.canUndo(),
		reveal(anchor: OfficeAnchor) {
			if (anchor.type === 'text' && anchor.page) {
				editor.goToPage(anchor.page);
			}
		},
		async export() {
			const { automationTools } = await import('ooxml-core/automation');
			const tool = automationTools.docx.find(candidate => candidate.name === 'docx_export_pdf');
			if (tool?.kind === 'export') {
				const { bytes } = await tool.run(new Uint8Array(await (await editor.save()).arrayBuffer()), {});
				post({ type: 'download', name: options.name.replace(/\.[^.]+$/, '.pdf'), bytes });
			}
		},
		dispose() {
			clearTimeout(settle);
			tools?.dispose();
			editor.destroy();
		},
	};
}
