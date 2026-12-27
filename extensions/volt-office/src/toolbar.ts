/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChevronDown, Ellipsis, MessageSquarePlus, type IconNode } from 'lucide';
import { post } from './host';
import { MenuItem, showMenu, svg } from './menu';

export interface ToolState {
	readonly disabled?: boolean;
	readonly on?: boolean;
	/** What a value tool (the font) shows. */
	readonly value?: string;
	/** The color under the icon of a color tool. */
	readonly color?: string;
	/** Not shown now (a chart's commands without a chart). */
	readonly hidden?: boolean;
}

export interface Tool {
	readonly label: string;
	readonly icon?: IconNode;
	/** Words beside the icon, or instead of it. */
	readonly text?: string;
	/** Width of a value tool. */
	readonly width?: number;
	/** Opens something: a chevron says so. */
	readonly opens?: boolean;
	readonly strong?: boolean;
	readonly run: (anchor: HTMLElement) => void;
	readonly state?: () => ToolState;
}

export interface ToolGroup {
	readonly tools: readonly Tool[];
	/** Groups with a lower number go into the More menu first when the bar is narrow. */
	readonly keep: number;
	/** Shown only with Show Advanced Tools on; agents have them all either way. */
	readonly advanced?: boolean;
	/** At the right end. */
	readonly end?: boolean;
}

/** The way to every tool there is: say what to change, with `@` for the tools by name. */
export function askTool(run: () => void): Tool {
	return { label: 'Ask the Agent to Change This', icon: MessageSquarePlus, text: 'Ask Agent', run };
}

/** Show Advanced Tools, kept by the window for every file. */
export const advancedTools = { on: false, changed: undefined as (() => void) | undefined };

/**
 * The one row of tools above an editor, drawn as the window's own toolbars are. What does not fit goes into
 * the More menu, which also holds every other command of the editor.
 */
export class Toolbar {

	readonly element = document.createElement('div');
	private readonly start = document.createElement('div');
	private readonly end = document.createElement('div');
	private readonly more: HTMLButtonElement;
	private readonly groups: { readonly group: ToolGroup; readonly element: HTMLElement; readonly buttons: { readonly tool: Tool; readonly element: HTMLButtonElement; readonly value?: HTMLElement; readonly swatch?: HTMLElement }[] }[] = [];
	private readonly observer: ResizeObserver;
	private frame = 0;

	constructor(groups: readonly ToolGroup[], private readonly everything: () => readonly MenuItem[]) {
		this.element.className = 'toolbar';
		this.element.setAttribute('role', 'toolbar');
		this.start.className = 'start';
		this.end.className = 'end';
		// The end first: with every tool shown it floats, and the rows below take the whole width.
		this.element.append(this.end, this.start);
		// The document keeps its selection and its caret.
		this.element.addEventListener('mousedown', event => event.preventDefault());
		for (const group of groups) {
			const element = document.createElement('div');
			element.className = 'group';
			(group.end ? this.end : this.start).append(element);
			const buttons = group.tools.map(tool => {
				const button = document.createElement('button');
				button.type = 'button';
				button.className = `tool${tool.strong ? ' strong' : ''}`;
				button.title = tool.label;
				button.setAttribute('aria-label', tool.label);
				let value: HTMLElement | undefined;
				let swatch: HTMLElement | undefined;
				if (tool.icon) {
					button.append(svg(tool.icon));
				}
				if (tool.width) {
					value = Object.assign(document.createElement('span'), { className: 'value' });
					value.style.width = `${tool.width}px`;
					button.append(value);
				} else if (tool.text) {
					button.append(Object.assign(document.createElement('span'), { className: 'text', textContent: tool.text }));
				}
				if (tool.state && tool.state().color !== undefined) {
					swatch = Object.assign(document.createElement('span'), { className: 'swatch' });
					button.append(swatch);
				}
				if (tool.opens) {
					button.classList.add('opens');
					button.setAttribute('aria-haspopup', 'menu');
					button.append(svg(ChevronDown, 12));
				}
				button.addEventListener('click', () => tool.run(button));
				element.append(button);
				return { tool, element: button, value, swatch };
			});
			this.groups.push({ group, element, buttons });
		}
		this.more = document.createElement('button');
		this.more.type = 'button';
		this.more.className = 'tool';
		this.more.title = 'More';
		this.more.setAttribute('aria-label', 'More');
		this.more.setAttribute('aria-haspopup', 'menu');
		this.more.append(svg(Ellipsis));
		this.more.addEventListener('click', () => showMenu(this.more, this.moreItems(), 'right'));
		this.start.append(this.more);
		this.observer = new ResizeObserver(() => this.fit());
		this.observer.observe(this.element);
		advancedTools.changed = () => this.fit();
		this.draw();
	}

	private moreItems(): readonly MenuItem[] {
		const items = (left: typeof this.groups) => left.flatMap(({ buttons }) => buttons.filter(({ tool }) => !tool.state?.().hidden).map(({ tool }): MenuItem => {
			const state = tool.state?.();
			return { label: tool.label, disabled: state?.disabled, ...(state?.on !== undefined ? { checked: state.on } : {}), run: () => tool.run(this.more) };
		}));
		const folded = items(this.groups.filter(({ group, element }) => element.classList.contains('out') && (advancedTools.on || !group.advanced)));
		const advanced = advancedTools.on ? [] : items(this.groups.filter(({ group }) => group.advanced));
		const separator: MenuItem = { label: '', separator: true };
		return [
			...folded, ...(folded.length ? [separator] : []),
			...(advanced.length ? [{ label: 'Common Tools', items: () => advanced }] : []),
			...this.everything(), separator,
			{
				label: 'Show Advanced Tools', checked: advancedTools.on, run: () => {
					advancedTools.on = !advancedTools.on;
					post({ type: 'advanced', on: advancedTools.on });
					this.fit();
				},
			},
		];
	}

	/** Reads every tool's state again, once per frame however often it is asked. */
	refresh(): void {
		if (!this.frame) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.draw();
			});
		}
	}

	private draw(): void {
		let changed = false;
		for (const { buttons } of this.groups) {
			for (const { tool, element, value, swatch } of buttons) {
				const state = tool.state?.() ?? {};
				element.disabled = !!state.disabled;
				element.classList.toggle('on', !!state.on);
				if (state.on !== undefined) {
					element.setAttribute('aria-pressed', String(state.on));
				}
				if (element.hidden !== !!state.hidden) {
					element.hidden = !!state.hidden;
					changed = true;
				}
				if (value && value.textContent !== (state.value ?? '')) {
					value.textContent = state.value ?? '';
				}
				if (swatch) {
					swatch.style.background = state.color ?? '';
				}
			}
		}
		if (changed) {
			this.fit();
		}
	}

	private fit(): void {
		const order = this.groups.filter(({ group }) => !group.end).sort((a, b) => a.group.keep - b.group.keep);
		order.forEach(({ group, element }) => element.classList.toggle('out', !!group.advanced && !advancedTools.on));
		// Asked to be seen: they take the rows they need instead of folding.
		this.element.classList.toggle('advanced', advancedTools.on);
		if (advancedTools.on) {
			return;
		}
		for (const { element } of order.filter(({ element }) => !element.classList.contains('out'))) {
			if (this.start.scrollWidth <= this.start.clientWidth) {
				break;
			}
			element.classList.add('out');
		}
		// A wide group that went may have left room for a smaller one that went before it.
		for (const { element } of order.filter(({ group, element }) => !group.advanced && element.classList.contains('out')).reverse()) {
			element.classList.remove('out');
			element.classList.toggle('out', this.start.scrollWidth > this.start.clientWidth);
		}
	}

	dispose(): void {
		cancelAnimationFrame(this.frame);
		this.observer.disconnect();
		this.element.remove();
	}
}
