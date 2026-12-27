/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createPptxViewer } from 'pptx-vanilla-viewer';
import { fontsReady } from './fonts';
import { post } from './host';
import type { OfficeAnchor, OfficeSelection } from './protocol';
import { AlignLeft, Baseline, Bold, ChartColumn, Highlighter, Image, Italic, Layers, LayoutTemplate, Link, List, ListOrdered, MessageSquare, PaintBucket, PanelRight, Play, Plus, Shapes, SlidersHorizontal, SquarePen, Table2, Type, Underline } from 'lucide';
import { SLIDES_STATUS_LOOK } from './look';
import { showMenu, type MenuItem } from './menu';
import { NativeRibbon } from './ribbon';
import { styleInside, useWindowTheme } from './shadow';
import { askTool, Tool, Toolbar } from './toolbar';
import { boxOf, OfficeView, OpenOptions, pointer, shorten } from './view';

/** The viewer's own color names, from the window's theme. */
const THEME = {
	colors: {
		background: 'var(--vscode-editor-background)',
		foreground: 'var(--vscode-foreground)',
		card: 'var(--volt-office-surface)',
		cardForeground: 'var(--vscode-foreground)',
		popover: 'var(--volt-office-popover)',
		popoverForeground: 'var(--volt-office-popover-foreground)',
		primary: 'var(--vscode-button-background)',
		primaryForeground: 'var(--vscode-button-foreground)',
		secondary: 'var(--volt-office-selected)',
		secondaryForeground: 'var(--vscode-foreground)',
		muted: 'var(--volt-office-surface)',
		mutedForeground: 'var(--vscode-descriptionForeground)',
		accent: 'var(--volt-office-selected)',
		accentForeground: 'var(--vscode-foreground)',
		border: 'var(--volt-office-border)',
		input: 'var(--volt-office-field-border)',
		ring: 'var(--volt-accent)',
	},
	radius: '6px',
};

const OWN_TABS = new Set(['Home', 'Insert', 'Draw', 'Design', 'Transitions', 'Animations', 'Slide Show', 'Record', 'Review', 'View']);

function slidesToolbar(root: HTMLElement, present: () => void, ask: () => void): { readonly bar: Toolbar; readonly ribbon: NativeRibbon; dispose(): void } {
	const ribbon = new NativeRibbon(root.querySelector<HTMLElement>('.pptxv-ribbon')!, () => bar?.refresh());
	const command = (key: string, label: string, icon: Tool['icon'], more: Partial<Tool> = {}): Tool => ({ label, icon, run: anchor => void ribbon.press(key, anchor), state: () => ribbon.state(key), ...more });
	const opens = { opens: true };
	const pick = (key: string, label: string, anchor: HTMLElement): MenuItem => ({ label, disabled: ribbon.state(key).disabled, run: () => void ribbon.press(key, anchor) });
	const separator: MenuItem = { label: '', separator: true };
	const bar: Toolbar = new Toolbar([
		{ keep: 99, tools: [command('New Slide', 'New Slide', Plus, { text: 'Slide' }), command('Layout', 'Slide Layout', LayoutTemplate, opens)] },
		{ keep: 80, advanced: true, tools: [command('Text Box', 'Text Box', Type), command('Shapes', 'Shapes', Shapes, opens), command('Pictures', 'Picture', Image), command('Table', 'Table', Table2, opens), command('Chart', 'Chart', ChartColumn, opens)] },
		{
			keep: 90, tools: [
				command('Font family', 'Font', undefined, { opens: true, width: 80, state: () => ({ ...ribbon.state('Font family'), on: undefined, value: ribbon.value('Font family') || 'Font' }) }),
				command('Font size', 'Font Size', undefined, { opens: true, width: 20, state: () => ({ ...ribbon.state('Font size'), on: undefined, value: ribbon.value('Font size') }) }),
			],
		},
		{ keep: 98, tools: [command('Bold', 'Bold', Bold), command('Italic', 'Italic', Italic), command('Underline', 'Underline', Underline), command('Font Color', 'Text Color', Baseline, opens), command('Text Highlight Color', 'Highlight', Highlighter, opens)] },
		{
			keep: 86, tools: [
				{
					label: 'Align Text', icon: AlignLeft, opens: true, state: () => ({ disabled: ribbon.state('Align left').disabled }),
					run: anchor => showMenu(anchor, [pick('Align left', 'Left', anchor), pick('Align center', 'Center', anchor), pick('Align right', 'Right', anchor), pick('Justify', 'Justify', anchor), separator, pick('Increase Indent', 'Increase Indent', anchor), pick('Decrease Indent', 'Decrease Indent', anchor)]),
				},
				command('Bullet List', 'Bulleted List', List), command('Numbered List', 'Numbered List', ListOrdered),
			],
		},
		{ keep: 84, advanced: true, tools: [command('Shape Fill', 'Shape Fill', PaintBucket, opens), command('Shape Outline', 'Shape Outline', SquarePen, opens), command('Arrange', 'Arrange', Layers, opens)] },
		{ keep: 60, advanced: true, tools: [command('Link', 'Link', Link), command('Quick Styles', 'Quick Styles', SlidersHorizontal, opens)] },
		{
			keep: 82, tools: [{
				label: 'Tools for what is selected', text: 'Selection', opens: true, strong: true,
				run: anchor => showMenu(anchor, ribbon.menus(() => anchor).filter(item => !OWN_TABS.has(item.label))),
				state: () => ({ hidden: !ribbon.contextual(OWN_TABS) }),
			}],
		},
		{
			keep: 100, end: true, tools: [
				command('Comments', 'Comments', MessageSquare),
				command('Toggle inspector panel', 'Properties', PanelRight),
				{ label: 'Present', icon: Play, run: present },
				askTool(ask),
			],
		},
	], () => ribbon.menus(() => bar.element.querySelector<HTMLElement>('[aria-label=More]')!));
	return { bar, ribbon, dispose: () => { ribbon.dispose(); bar.dispose(); } };
}

type Element = { readonly id: string; readonly type?: string; readonly name?: string; readonly text?: string; readonly textSegments?: readonly { text?: string }[] };

function textOf(element: Element): string {
	return shorten(element.text ?? element.textSegments?.map(segment => segment.text ?? '').join('') ?? '');
}

export async function openSlides(root: HTMLElement, options: OpenOptions): Promise<OfficeView> {
	await fontsReady();
	let edited = new Set<number>();
	let selected: string | null = null;
	let replacing = false;
	let settle: ReturnType<typeof setTimeout> | undefined;
	let ready: () => void = () => undefined;
	let failed: (err: Error) => void = () => undefined;
	const loaded = new Promise<void>((resolve, reject) => {
		ready = resolve;
		failed = reject;
	});

	const describe = (elementId: string | null): OfficeSelection => {
		const slide = viewer.getCurrentSlide();
		const element = elementId ? viewer.getElementById(elementId, slide) as Element | undefined : undefined;
		const shape = elementId ? pane.querySelector(`.pptxv-stage [data-element-id="${CSS.escape(elementId)}"]`) : pane.querySelector('.pptxv-stage');
		const text = element ? textOf(element) : '';
		const what = element ? element.name ?? (element.type ? element.type[0].toUpperCase() + element.type.slice(1) : 'Shape') : undefined;
		return {
			label: `Slide ${slide + 1}${what ? ` \u00b7 ${what}` : ''}`,
			quote: text || undefined,
			anchor: { type: 'shape', slide, ...(elementId ? { element: elementId } : {}) },
			at: boxOf(shape?.getBoundingClientRect(), pointer.x, pointer.y),
			picked: options.picking(),
			single: 'right',
		};
	};

	const pane = document.createElement('div');
	pane.className = 'editor-pane';
	root.classList.add('with-toolbar');
	root.append(pane);
	// eslint-disable-next-line local/code-no-dangerous-type-assertions
	const viewer = createPptxViewer(pane, {
		source: options.bytes,
		fileName: options.name,
		editable: !options.readOnly,
		readOnly: options.readOnly,
		googleFonts: false,
		theme: THEME,
		authorName: 'You',
		autosave: false,
		showCompatibilityToasts: false,
		fitPadding: 28,
		customization: {
			capabilities: { share: false, open: false },
		},
		onLoad: () => ready(),
		onError: (error: unknown) => failed(error instanceof Error ? error : new Error(String(error))),
		onChange: () => {
			if (replacing) {
				return;
			}
			edited.add(viewer.getCurrentSlide());
			options.changed();
		},
		onSelectionChange: (elementId: string | null) => {
			clearTimeout(settle);
			post({ type: 'selection', selection: null });
			selected = elementId;
			if (elementId && (options.picking() || pointer.used)) {
				const tell = () => {
					if (pointer.down) {
						settle = setTimeout(tell, 120);
						return;
					}
					post({ type: 'selection', selection: describe(elementId) });
				};
				settle = setTimeout(tell, 120);
			}
		},
		onHyperlinkClick: (link: unknown) => {
			const href = typeof link === 'string' ? link : (link as { href?: string; url?: string })?.href ?? (link as { url?: string })?.url;
			if (href && /^(https?|mailto):/.test(href)) {
				post({ type: 'link', href });
				return false;
			}
			return true;
		},
	} as unknown as Parameters<typeof createPptxViewer>[1]);
	useWindowTheme(pane);
	await loaded;
	const writing = () => pane.querySelector<HTMLElement>('.pptxv-inline-text-editor:focus');
	// Text typed in a shape reaches the deck when the shape is left: until then only this says it changed.
	pane.addEventListener('input', event => {
		if ((event.target as globalThis.Element).closest?.('.pptxv-inline-text-editor')) {
			edited.add(viewer.getCurrentSlide());
			options.changed();
		}
	});
	// With Select on, a click picks what is selected already too, or the slide where it has no shape.
	pane.addEventListener('click', event => {
		if (options.picking() && (event.target as globalThis.Element).closest?.('.pptxv-stage')) {
			clearTimeout(settle);
			settle = setTimeout(() => post({ type: 'selection', selection: describe(selected) }), 180);
		}
	}, true);
	const tools = options.readOnly ? undefined : slidesToolbar(pane, () => void viewer.enterPresentation(), () => post({ type: 'ask', selection: describe(selected) }));
	const status = pane.querySelector('.pptxv-statusbar');
	if (status) {
		styleInside(status, SLIDES_STATUS_LOOK);
	}
	if (tools) {
		root.prepend(tools.bar.element);
		// The slide gets the room; its properties are one click away.
		if (tools.ribbon.state('Toggle inspector panel').on) {
			pane.classList.add('settling');
			void tools.ribbon.press('Toggle inspector panel', tools.bar.element).finally(() => setTimeout(() => pane.classList.remove('settling'), 60));
		}
	}

	return {
		async save() {
			const text = writing();
			if (text) {
				// Asked for in the middle of a text (Cmd+S, leaving the tab, an agent's turn): what is there counts.
				text.blur();
				await new Promise(resolve => setTimeout(resolve, 50));
			}
			const snapshot = await viewer.getSaveSnapshot();
			return { bytes: snapshot.content, settled: () => viewer.acknowledgeSave(snapshot.revision) };
		},
		async replace(bytes) {
			const slide = viewer.getCurrentSlide();
			replacing = true;
			try {
				await viewer.loadFile(bytes);
				viewer.goToSlide(Math.min(slide, viewer.getSlideCount() - 1));
			} finally {
				replacing = false;
			}
		},
		typing: () => !!pane.querySelector('[contenteditable="true"]:focus, textarea:focus, input:focus'),
		async summary() {
			const slides = [...edited].map(index => index + 1).sort((a, b) => a - b);
			edited = new Set();
			return slides.length ? `Edited slide${slides.length > 1 ? 's' : ''} ${slides.slice(0, 8).join(', ')}` : undefined;
		},
		undo: redo => void (redo ? viewer.redo() : viewer.undo()),
		canUndo: redo => redo ? viewer.canRedo() : viewer.canUndo(),
		reveal(anchor: OfficeAnchor) {
			if (anchor.type === 'shape') {
				viewer.goToSlide(anchor.slide);
			}
		},
		async export() {
			await viewer.exportPdf();
		},
		dispose() {
			clearTimeout(settle);
			tools?.dispose();
			viewer.destroy();
		},
	};
}
