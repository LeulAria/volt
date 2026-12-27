/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Check, ChevronRight, type IconNode } from 'lucide';

export interface MenuItem {
	readonly label: string;
	readonly run?: () => void;
	readonly disabled?: boolean;
	readonly checked?: boolean;
	readonly shortcut?: string;
	/** A group's name above its items. */
	readonly heading?: boolean;
	readonly separator?: boolean;
	/** Asked for when the submenu opens. */
	readonly items?: () => readonly MenuItem[] | Promise<readonly MenuItem[]>;
}

export function svg(icon: IconNode, size = 16): SVGSVGElement {
	const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
		element.setAttribute(name, String(value));
	}
	for (const [tag, attributes] of icon) {
		const child = document.createElementNS('http://www.w3.org/2000/svg', tag);
		for (const [name, value] of Object.entries(attributes)) {
			child.setAttribute(name, String(value));
		}
		element.append(child);
	}
	return element;
}

let open: { close(): void } | undefined;

export function closeMenu(): void {
	open?.close();
}

/** A menu as the window draws its own: compact rows, hover opens submenus, arrows and Enter work. */
export function showMenu(anchor: HTMLElement, items: readonly MenuItem[], align: 'left' | 'right' = 'left'): void {
	const again = anchor.classList.contains('open');
	closeMenu();
	if (again) {
		return;
	}
	const levels: HTMLElement[] = [];
	const before = document.activeElement;
	anchor.classList.add('open');
	anchor.setAttribute('aria-expanded', 'true');

	const drop = (from: number) => {
		levels.splice(from).forEach(level => level.remove());
		levels[from - 1]?.querySelectorAll('.item.open').forEach(item => item.classList.remove('open'));
	};
	const close = () => {
		drop(0);
		anchor.classList.remove('open');
		anchor.setAttribute('aria-expanded', 'false');
		window.removeEventListener('pointerdown', outside, true);
		window.removeEventListener('blur', close);
		window.removeEventListener('resize', close);
		window.removeEventListener('keydown', onKey, true);
		open = undefined;
	};
	const outside = (event: Event) => {
		if (!event.composedPath().some(node => levels.includes(node as HTMLElement) || node === anchor)) {
			close();
		}
	};
	const rows = () => [...levels[levels.length - 1]?.querySelectorAll<HTMLElement>('.item:not([aria-disabled=true])') ?? []];
	const focus = (row: HTMLElement | undefined) => {
		levels[levels.length - 1]?.querySelectorAll('.item.focused').forEach(item => item.classList.remove('focused'));
		row?.classList.add('focused');
		row?.scrollIntoView({ block: 'nearest' });
	};
	const onKey = (event: KeyboardEvent) => {
		const list = rows();
		const at = list.findIndex(row => row.classList.contains('focused'));
		switch (event.key) {
			case 'Escape': close(); (before as HTMLElement | null)?.focus?.(); break;
			case 'ArrowDown': focus(list[(at + 1) % list.length]); break;
			case 'ArrowUp': focus(list[(at - 1 + list.length) % list.length]); break;
			case 'ArrowRight': if (list[at]?.dataset.sub) { list[at].click(); } break;
			case 'ArrowLeft': if (levels.length > 1) { drop(levels.length - 1); } break;
			case 'Enter': list[at]?.click(); break;
			default: return;
		}
		event.preventDefault();
		event.stopPropagation();
	};

	const show = (from: DOMRect, level: number, list: readonly MenuItem[], side: boolean) => {
		drop(level);
		const menu = document.createElement('div');
		menu.className = 'menu';
		menu.setAttribute('role', 'menu');
		// A press here must not take the selection the command is about.
		menu.addEventListener('mousedown', event => event.preventDefault());
		for (const item of list) {
			if (item.separator) {
				menu.append(Object.assign(document.createElement('div'), { className: 'separator' }));
				continue;
			}
			const row = document.createElement('div');
			row.className = item.heading ? 'heading' : 'item';
			if (item.heading) {
				row.textContent = item.label;
				menu.append(row);
				continue;
			}
			row.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
			row.setAttribute('aria-disabled', String(!!item.disabled));
			if (item.checked !== undefined) {
				row.setAttribute('aria-checked', String(item.checked));
			}
			const mark = document.createElement('span');
			mark.className = 'mark';
			if (item.checked) {
				mark.append(svg(Check, 14));
			}
			const label = document.createElement('span');
			label.className = 'label';
			label.textContent = item.label;
			row.append(mark, label);
			if (item.shortcut) {
				row.append(Object.assign(document.createElement('span'), { className: 'shortcut', textContent: item.shortcut }));
			}
			if (item.items) {
				row.dataset.sub = '1';
				const arrow = document.createElement('span');
				arrow.className = 'arrow';
				arrow.append(svg(ChevronRight, 14));
				row.append(arrow);
			}
			const openSub = async () => {
				if (row.classList.contains('open')) {
					return;
				}
				drop(level + 1);
				row.classList.add('open');
				const sub = await item.items!();
				if (row.isConnected && row.classList.contains('open')) {
					show(row.getBoundingClientRect(), level + 1, sub.length ? sub : [{ label: 'Nothing here now', disabled: true }], true);
				}
			};
			let hover: ReturnType<typeof setTimeout> | undefined;
			row.addEventListener('pointerenter', () => {
				focus(row);
				hover = setTimeout(() => item.items ? void openSub() : drop(level + 1), 130);
			});
			row.addEventListener('pointerleave', () => clearTimeout(hover));
			row.addEventListener('click', () => {
				if (item.disabled) {
					return;
				}
				if (item.items) {
					void openSub();
					return;
				}
				close();
				item.run?.();
			});
			menu.append(row);
		}
		document.body.append(menu);
		levels.push(menu);
		const { offsetWidth: width, offsetHeight: height } = menu;
		const left = side ? (from.right + width > innerWidth - 4 ? from.left - width + 2 : from.right - 2) : align === 'right' ? from.right - width : from.left;
		menu.style.left = `${Math.max(4, Math.min(left, innerWidth - width - 4))}px`;
		menu.style.top = `${Math.max(4, Math.min(side ? from.top - 4 : from.bottom + 4, innerHeight - height - 4))}px`;
	};

	open = { close };
	window.addEventListener('pointerdown', outside, true);
	window.addEventListener('blur', close);
	window.addEventListener('resize', close);
	window.addEventListener('keydown', onKey, true);
	show(anchor.getBoundingClientRect(), 0, items, false);
}
