/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { MenuItem } from './menu';
import type { ToolState } from './toolbar';

const POPUPS = new CSSStyleSheet();
// The ribbon is unseen, what it opens is not.
POPUPS.replaceSync('[popover], [role=menu], [role=listbox], [role=dialog], .menu, .popover, .popup, .panel, .gallery { visibility: visible; pointer-events: auto; }');

const BUTTONS = 'button, select, [role=combobox], [role=button]';

function* walk(root: ParentNode): Generator<HTMLElement> {
	for (const element of root.querySelectorAll<HTMLElement>('*')) {
		yield element;
		if (element.shadowRoot) {
			yield* walk(element.shadowRoot);
		}
	}
}

/** What a control is called: its own label, without the hint some add on a second line. */
function nameOf(element: HTMLElement): string {
	return (element.getAttribute('aria-label') || element.title || element.textContent || '').split('\n')[0].replace(/\s*\((Ctrl|Alt|Shift|Cmd|F\d)[^)]*\)\s*$/, '').replace(/\.\.\.$|\u2026$/, '').trim();
}

/** Tabs the toolbar and the artifact's own tab already cover, or that speak about another product. */
const LEFT_OUT = new Set(['File', 'Help', 'Add-ins', 'Record', 'Mailings']);

/**
 * The engine's own ribbon, kept laid out but unseen (main.css, shadow styles): every command, its state and its
 * pickers live there. The toolbar presses its buttons; a picker opens under the tool that was pressed,
 * as the ribbon is first moved so that its button is there.
 */
export class NativeRibbon {

	private readonly found = new Map<string, HTMLElement>();
	private readonly observer: MutationObserver;
	private readonly watched = new WeakSet<Node>();
	private pending = false;

	constructor(
		/** The element that is moved. */
		private readonly ribbon: HTMLElement,
		private readonly changed: () => void,
	) {
		this.observer = new MutationObserver(records => {
			if (records.some(record => record.type === 'childList')) {
				this.found.clear();
			}
			if (!this.pending) {
				this.pending = true;
				queueMicrotask(() => {
					this.pending = false;
					this.changed();
				});
			}
		});
		this.watch(this.ribbon);
	}

	private watch(root: Element | ShadowRoot): void {
		if (this.watched.has(root)) {
			return;
		}
		this.watched.add(root);
		if (root instanceof ShadowRoot) {
			root.adoptedStyleSheets = [...root.adoptedStyleSheets, POPUPS];
		}
		this.observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'aria-pressed', 'aria-checked', 'aria-disabled', 'aria-selected', 'hidden', 'value'] });
	}

	private *all(): Generator<HTMLElement> {
		if (this.ribbon.shadowRoot) {
			this.watch(this.ribbon.shadowRoot);
			yield* walk(this.ribbon.shadowRoot);
		}
		for (const element of walk(this.ribbon)) {
			if (element.shadowRoot) {
				this.watch(element.shadowRoot);
			}
			yield element;
		}
	}

	/** A control by its name, or as `[data-command="..."]` or `[data-action='...']` for engines that mark them. */
	find(key: string): HTMLElement | undefined {
		if (!this.found.size) {
			// One walk for all of them: the toolbar asks for dozens at a time.
			for (const element of this.all()) {
				if (!element.matches(BUTTONS)) {
					continue;
				}
				const { command, action } = element.dataset;
				for (const name of [command && `[data-command="${command}"]`, action && `[data-action='${action}']`, nameOf(element)]) {
					if (name && !this.found.has(name)) {
						this.found.set(name, element);
					}
				}
			}
		}
		return this.found.get(key);
	}

	state(key: string): ToolState {
		const element = this.find(key);
		const pressed = element?.getAttribute('aria-pressed') ?? element?.getAttribute('aria-checked');
		return {
			disabled: !element || (element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true',
			...(pressed ? { on: pressed === 'true' } : {}),
		};
	}

	value(key: string): string {
		const element = this.find(key);
		if (!element) {
			return '';
		}
		if (element instanceof HTMLSelectElement) {
			return element.selectedOptions[0]?.textContent?.trim() ?? '';
		}
		const input = element instanceof HTMLInputElement ? element : element.querySelector('input') ?? element.shadowRoot?.querySelector('input');
		return (input?.value ?? (element as unknown as { value?: string }).value ?? element.textContent ?? '').trim();
	}

	private tabs(): HTMLElement[] {
		return [...this.all()].filter(element => element.getAttribute('role') === 'tab' && !element.hidden && element.style.display !== 'none');
	}

	private async show(tab: HTMLElement): Promise<void> {
		if (tab.getAttribute('aria-selected') !== 'true') {
			tab.click();
			await new Promise(resolve => setTimeout(resolve, 30));
		}
	}

	/** Presses a control as if it were `anchor`. */
	async press(key: string | HTMLElement, anchor: HTMLElement): Promise<void> {
		let element = typeof key === 'string' ? this.find(key) : key;
		if (!element) {
			return;
		}
		if (!element.getClientRects().length) {
			// On a tab that is not the open one: its controls have no place until it is.
			for (const tab of this.tabs()) {
				await this.show(tab);
				element = typeof key === 'string' ? this.find(key) : element;
				if (element?.getClientRects().length) {
					break;
				}
			}
		}
		if (!element) {
			return;
		}
		const at = anchor.getBoundingClientRect();
		const own = element.getBoundingClientRect();
		const frame = this.ribbon.getBoundingClientRect();
		this.ribbon.style.left = `${this.ribbon.offsetLeft + at.left - own.left}px`;
		this.ribbon.style.top = `${this.ribbon.offsetTop + at.bottom - own.bottom}px`;
		void frame;
		if (element instanceof HTMLSelectElement) {
			element.showPicker();
			return;
		}
		element.click();
	}

	/** Every command, by tab and group: what the More menu shows. */
	menus(anchor: () => HTMLElement): MenuItem[] {
		return this.tabs().map(tab => ({ tab, label: nameOf(tab) })).filter(({ label }) => label && label !== 'Home' && !LEFT_OUT.has(label)).map(({ tab, label }): MenuItem => ({
			label,
			items: async () => {
				await this.show(tab);
				const items: MenuItem[] = [];
				let group = '';
				const seen = new Set<string>();
				for (const element of this.all()) {
					if (!element.matches(BUTTONS) || !element.getClientRects().length || getComputedStyle(element).display === 'none' || element.closest('[popover], [role=menu], [role=listbox], [role=tablist], .pptxv-primary-menu, .pptxv-ribbon-primary')) {
						continue;
					}
					const name = nameOf(element);
					const section = this.groupOf(element);
					if (!name || /^(More tabs|Collapse the ribbon|Ribbon Display Options|Comments|Share|Editing mode|Edit)$/.test(name) || seen.has(`${section}/${name}`) || (section && name === `${section} options`) || LEFT_OUT.has(section)) {
						continue;
					}
					seen.add(`${section}/${name}`);
					if (section !== group) {
						group = section;
						if (items.length) {
							items.push({ label: '', separator: true });
						}
					}
					const pressed = element.getAttribute('aria-pressed');
					items.push({
						label: element.hasAttribute('aria-haspopup') || element instanceof HTMLSelectElement ? `${name}...` : name,
						disabled: (element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true',
						...(pressed ? { checked: pressed === 'true' } : {}),
						run: () => void this.press(element, anchor()),
					});
				}
				return items;
			},
		}));
	}

	private groupOf(element: HTMLElement): string {
		for (let node: Node | null = element; node && node !== this.ribbon; node = node.parentNode ?? (node as ShadowRoot).host ?? null) {
			if (node instanceof HTMLElement && (node.matches('.ribbon-group, .pptxv-rgroup, pptx-ui-ribbon-group, [role=group]'))) {
				return node.dataset.label || node.getAttribute('aria-label') || node.querySelector('.pptxv-rgroup-label')?.textContent?.trim() || '';
			}
		}
		return '';
	}

	/** Tabs that show only for what is selected (a chart, a table). */
	contextual(always: ReadonlySet<string>): string | undefined {
		const tab = this.tabs().map(nameOf).find(name => name && !always.has(name) && !LEFT_OUT.has(name));
		return tab;
	}

	dispose(): void {
		this.observer.disconnect();
	}
}
