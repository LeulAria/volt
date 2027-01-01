/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

type Child = Node | string | number | false | null | undefined;
type Props = Record<string, unknown>;

/**
 * Makes an element. `class`, `text` and `on<event>` are handled; `data-*`, `aria-*` and other
 * names become attributes. Text is always set as text, never as markup.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(props ?? {})) {
		if (value === undefined || value === null || value === false) {
			continue;
		}
		if (name === 'class') {
			element.className = String(value);
		} else if (name === 'text') {
			element.textContent = String(value);
		} else if (name.startsWith('on') && typeof value === 'function') {
			element.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
		} else if (name === 'value' || name === 'disabled' || name === 'checked' || name === 'hidden') {
			(element as unknown as Record<string, unknown>)[name] = value;
		} else {
			element.setAttribute(name, value === true ? '' : String(value));
		}
	}
	append(element, children);
	return element;
}

export function append(parent: Node, children: readonly Child[]): void {
	for (const child of children) {
		if (child === false || child === null || child === undefined) {
			continue;
		}
		parent.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
	}
}

export function clear(element: Element): void {
	element.replaceChildren();
}

export function replace(element: Element, ...children: Child[]): void {
	clear(element);
	append(element, children);
}

/** `3 min ago`, `yesterday`, a date. */
export function ago(at: number | undefined, now = Date.now()): string {
	if (!at) {
		return 'never';
	}
	const seconds = Math.max(0, Math.round((now - at) / 1000));
	if (seconds < 45) {
		return 'just now';
	}
	if (seconds < 3600) {
		return `${Math.round(seconds / 60)} min ago`;
	}
	if (seconds < 86400) {
		return `${Math.round(seconds / 3600)} h ago`;
	}
	if (seconds < 172800) {
		return 'yesterday';
	}
	return new Date(at).toLocaleDateString();
}

export function bytesLabel(bytes: number | undefined): string {
	if (bytes === undefined) {
		return '';
	}
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
