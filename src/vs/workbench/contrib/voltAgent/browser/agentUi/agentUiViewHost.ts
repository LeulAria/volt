/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getCodiconFontCharacters } from '../../../../../base/common/codiconsUtil.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IUiNode, UiActivityState } from '../../../../services/voltRuntime/common/ui/agentUiComponents.js';
import { IUiSurface } from '../../../../services/voltRuntime/common/ui/agentUiState.js';
import type { IVisualHostContext } from '../visuals/agentVisuals.js';

/** What a component's view may do: read its surface, report what the user did, open things. Never more. */
export interface IUiViewHost {
	readonly instantiationService: IInstantiationService;
	readonly chatId: string;
	/** The chat's link and copy handlers, and what charts need. */
	context(): IVisualHostContext;
	surface(): IUiSurface;
	/** The user did something to a component. Returns why it was refused, if it was. */
	act(nodeId: string, event: string, value?: unknown): string | undefined;
	/** Opens an http(s) URL or a file path; anything else is ignored. */
	open(target: string): void;
	copy(text: string): void;
	/** Called once a second while the surface is on screen (elapsed clocks). */
	onTick(listener: () => void): IDisposable;
	/** What the user folded or opened, kept while the window lives. */
	folded(nodeId: string): boolean | undefined;
	setFolded(nodeId: string, folded: boolean): void;
}

/** One component on screen. Built once; `update` applies a changed node without rebuilding what did not change. */
export interface IUiNodeView extends IDisposable {
	readonly element: HTMLElement;
	/** Where child components go, for the ones that take them. */
	readonly childHost?: HTMLElement;
	update(node: IUiNode): void;
	/** `count` log lines were added at the end. */
	appended?(node: IUiNode, count: number): void;
	/** The child list changed (after the children were placed). */
	childrenChanged?(node: IUiNode): void;
}

export type UiViewFactory = (node: IUiNode, host: IUiViewHost) => IUiNodeView;

//#region Small pieces shared by the component views

let knownIcons: { [id: string]: number } | undefined;

/** The codicon an agent named, when there is one by that name. */
export function uiIcon(name: unknown): ThemeIcon | undefined {
	if (typeof name !== 'string' || !/^[a-z0-9-]{1,40}$/.test(name)) {
		return undefined;
	}
	knownIcons ??= getCodiconFontCharacters();
	return Object.prototype.hasOwnProperty.call(knownIcons, name) ? ThemeIcon.fromId(name) : undefined;
}

export function setIcon(host: HTMLElement, icon: ThemeIcon | undefined): void {
	host.replaceChildren();
	if (icon) {
		host.appendChild(renderIcon(icon));
	}
	host.style.display = icon ? '' : 'none';
}

export function setText(element: HTMLElement, text: unknown): void {
	const value = typeof text === 'string' ? text : text === undefined || text === null ? '' : String(text);
	if (element.textContent !== value) {
		element.textContent = value;
	}
	element.style.display = value ? '' : 'none';
}

/** `tone-*` on an element, replacing the one it had. */
export function setTone(element: HTMLElement, tone: unknown): void {
	for (const name of [...element.classList]) {
		if (name.startsWith('tone-')) {
			element.classList.remove(name);
		}
	}
	if (typeof tone === 'string' && tone) {
		element.classList.add(`tone-${tone}`);
	}
}

export interface IUiStateLook {
	readonly icon: ThemeIcon;
	readonly label: string;
	/** Work is going on: the label shimmers and the mark turns. */
	readonly live: boolean;
	readonly tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
}

export function uiStateLook(state: UiActivityState): IUiStateLook {
	switch (state) {
		case 'queued': return { icon: Codicon.circleLargeOutline, label: localize('voltUi.state.queued', "Queued"), live: false, tone: 'neutral' };
		case 'preparing': return { icon: ThemeIcon.modify(Codicon.loading, 'spin'), label: localize('voltUi.state.preparing', "Preparing"), live: true, tone: 'info' };
		case 'running': return { icon: ThemeIcon.modify(Codicon.loading, 'spin'), label: localize('voltUi.state.running', "Running"), live: true, tone: 'info' };
		case 'waiting_input': return { icon: Codicon.commentDiscussion, label: localize('voltUi.state.waitingInput', "Waiting for input"), live: false, tone: 'warning' };
		case 'awaiting_approval': return { icon: Codicon.shield, label: localize('voltUi.state.awaitingApproval', "Awaiting approval"), live: false, tone: 'warning' };
		case 'paused': return { icon: Codicon.debugPause, label: localize('voltUi.state.paused', "Paused"), live: false, tone: 'neutral' };
		case 'completed': return { icon: Codicon.check, label: localize('voltUi.state.completed', "Completed"), live: false, tone: 'success' };
		case 'failed': return { icon: Codicon.error, label: localize('voltUi.state.failed', "Failed"), live: false, tone: 'danger' };
		case 'cancelled': return { icon: Codicon.circleSlash, label: localize('voltUi.state.cancelled', "Cancelled"), live: false, tone: 'neutral' };
	}
}

export function uiClock(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(seconds / 60);
	if (minutes >= 60) {
		return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	}
	return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

export function uiEta(seconds: number): string {
	if (seconds < 60) {
		return localize('voltUi.eta.seconds', "about {0}s left", Math.max(1, Math.round(seconds)));
	}
	if (seconds < 3600) {
		return localize('voltUi.eta.minutes', "about {0} min left", Math.round(seconds / 60));
	}
	return localize('voltUi.eta.hours', "about {0}h {1}m left", Math.floor(seconds / 3600), Math.round((seconds % 3600) / 60));
}

/** A message under a component for what the user tried and could not do; gone after a few seconds. */
export function showUiRefusal(parent: HTMLElement, message: string | undefined): void {
	parent.querySelector(':scope > .volt-ui-refusal')?.remove();
	if (!message) {
		return;
	}
	const note = append(parent, $('.volt-ui-refusal'));
	note.setAttribute('role', 'alert');
	note.textContent = message;
	setTimeout(() => note.remove(), 6000);
}

//#endregion

//#region Rows

export interface IUiRowsOptions<T, TTemplate> {
	/** Names the list to the list service and to CSS (`volt-ui-rows-<name>`). */
	readonly name: string;
	readonly ariaLabel: string;
	readonly rowAria: (row: T) => string;
	readonly rowId: (row: T, index: number) => string;
	readonly rowHeight: (row: T) => number;
	/** Rows shown before the list scrolls. */
	readonly maxHeight: number;
	renderTemplate(container: HTMLElement): TTemplate;
	renderRow(row: T, index: number, template: TTemplate): void;
	/** Enter or a double click on a row. */
	readonly onOpen?: (row: T) => void;
}

export interface IUiRows<T> extends IDisposable {
	readonly element: HTMLElement;
	readonly length: number;
	set(rows: readonly T[]): void;
	/** Adds rows at the end, keeping the newest in view when the list was at its end. */
	push(rows: readonly T[]): void;
}

/**
 * A run of rows in a component, as the workbench list: keyboard, focus and screen reader labels
 * come with it, and only the rows on screen exist in the DOM, however long the log or table is.
 */
export function createUiRows<T, TTemplate>(parent: HTMLElement, host: IUiViewHost, options: IUiRowsOptions<T, TTemplate>): IUiRows<T> {
	const store = new DisposableStore();
	const element = append(parent, $(`.volt-ui-rows.volt-ui-rows-${options.name}`));
	let rows: T[] = [];
	let indexOf = new Map<T, number>();
	const delegate: IListVirtualDelegate<T> = {
		getHeight: row => options.rowHeight(row),
		getTemplateId: () => options.name,
	};
	const renderer: IListRenderer<T, TTemplate> = {
		templateId: options.name,
		renderTemplate: container => options.renderTemplate(container),
		renderElement: (row, index, template) => options.renderRow(row, index, template),
		disposeTemplate: () => { },
	};
	const list = store.add(host.instantiationService.createInstance(WorkbenchList<T>, `voltUi.${options.name}`, element, delegate, [renderer], {
		identityProvider: { getId: (row: T) => options.rowId(row, indexOf.get(row) ?? 0) },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => options.ariaLabel,
			getAriaLabel: (row: T) => options.rowAria(row),
		},
	}));
	if (options.onOpen) {
		const open = options.onOpen;
		store.add(list.onDidOpen(e => e.element !== undefined && open(e.element)));
	}
	let height = -1;
	const fit = () => {
		let total = 0;
		for (const row of rows) {
			total += options.rowHeight(row);
			if (total >= options.maxHeight) {
				total = options.maxHeight;
				break;
			}
		}
		if (total !== height) {
			height = total;
			element.style.height = `${total}px`;
		}
		list.layout(total);
	};
	store.add(toDisposable(() => element.remove()));
	return {
		element,
		get length() { return rows.length; },
		set(next) {
			rows = [...next];
			indexOf = new Map(rows.map((row, index) => [row, index]));
			fit();
			list.splice(0, list.length, rows);
		},
		push(added) {
			if (!added.length) {
				return;
			}
			const atEnd = list.scrollTop + list.renderHeight >= list.scrollHeight - 4;
			const from = rows.length;
			rows.push(...added);
			added.forEach((row, index) => indexOf.set(row, from + index));
			fit();
			list.splice(from, 0, [...added]);
			if (atEnd) {
				list.scrollTop = list.scrollHeight;
			}
		},
		dispose: () => store.dispose(),
	};
}

//#endregion
