/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { IUiNode } from '../../../../services/voltRuntime/common/ui/agentUiComponents.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { AgentImageViewer, showAgentImageViewer } from '../composer/agentImageViewer.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { createUiRows, IUiNodeView, IUiRows, IUiViewHost, setIcon, setText, setTone, showUiRefusal, uiIcon, UiViewFactory } from './agentUiViewHost.js';

/**
 * The views the user acts on, and the media ones. A click here never does the thing it names: it
 * goes to the service as an event for the agent (`host.act`), which records the user's decision
 * and is the only way one is made.
 */

function timeLabel(at: number): string {
	return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function makeSwitch(parent: HTMLElement, label: string): { readonly element: HTMLButtonElement; set(on: boolean, disabled?: boolean): void } {
	const element = append(parent, $('button.volt-ui-switch')) as HTMLButtonElement;
	element.type = 'button';
	element.setAttribute('role', 'switch');
	element.setAttribute('aria-label', label);
	append(element, $('span.volt-ui-switch-thumb'));
	return {
		element,
		set(on, disabled = false) {
			element.classList.toggle('on', on);
			element.setAttribute('aria-checked', String(on));
			element.disabled = disabled;
		},
	};
}

//#region Button

const button: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-button');
	const controlHolder = store.add(new MutableDisposable<DisposableStore>());
	let kind = '';
	let current = node;
	const update = (next: IUiNode) => {
		current = next;
		const variant = (typeof next.props.variant === 'string' ? next.props.variant : 'secondary') as VoltButtonKind;
		if (variant !== kind) {
			kind = variant;
			const control = controlHolder.value = new DisposableStore();
			element.replaceChildren();
			const made = control.add(createVoltButton(element, variant, { supportIcons: true }));
			control.add(made.onDidClick(() => {
				if (typeof current.props.href === 'string') {
					host.open(current.props.href);
					return;
				}
				showUiRefusal(element, host.act(current.id, 'press'));
			}));
			control.add(toDisposable(() => made.element.remove()));
			(element as HTMLElement & { voltButton?: typeof made }).voltButton = made;
		}
		const made = (element as HTMLElement & { voltButton?: ReturnType<typeof createVoltButton> }).voltButton!;
		const state = typeof next.props.state === 'string' ? next.props.state : 'idle';
		const icon = state === 'busy' ? 'loading~spin' : state === 'done' ? 'check' : state === 'failed' ? 'error' : uiIcon(next.props.icon)?.id;
		const label = String(next.props.label ?? '').replace(/\$\(/g, '$ (');
		made.label = icon ? `$(${icon}) ${label}` : label;
		made.enabled = !next.props.disabled && state !== 'busy';
		element.dataset.state = state;
		made.element.setAttribute('aria-busy', String(state === 'busy'));
	};
	update(node);
	return { element, update, dispose: () => store.dispose() };
};

//#endregion

//#region Approval

const approval: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-approval.volt-ui-panel');
	element.setAttribute('role', 'group');
	const head = append(element, $('.volt-ui-approval-head'));
	const mark = append(head, $('span.volt-ui-approval-mark'));
	const title = append(head, $('span.volt-ui-approval-title'));
	const detail = append(element, $('.volt-ui-approval-detail'));
	const items = append(element, $('ul.volt-ui-approval-items'));
	const children = append(element, $('.volt-ui-approval-children.volt-ui-stack'));
	const foot = append(element, $('.volt-ui-approval-foot.volt-ui-panel-foot'));
	const typed = append(foot, $('label.volt-ui-approval-typed'));
	const typedHint = append(typed, $('span'));
	const input = append(typed, $('input.volt-ui-input')) as HTMLInputElement;
	input.type = 'text';
	input.autocomplete = 'off';
	input.spellcheck = false;
	append(foot, $('span.volt-ui-spacer'));
	const outcome = append(foot, $('span.volt-ui-approval-outcome'));
	const deny = store.add(createVoltButton(foot, 'secondary'));
	let approve = store.add(createVoltButton(foot, 'primary'));
	let destructive = false;
	let current = node;

	const decide = (event: 'approve' | 'deny') => showUiRefusal(element, host.act(current.id, event, event === 'approve' ? { text: input.value } : undefined));
	const wire = () => store.add(approve.onDidClick(() => decide('approve')));
	wire();
	store.add(deny.onDidClick(() => decide('deny')));

	const sync = () => {
		const need = typeof current.props.require_text === 'string' ? current.props.require_text.trim().toLowerCase() : '';
		approve.enabled = !need || input.value.trim().toLowerCase() === need;
	};
	store.add(addDisposableListener(input, EventType.INPUT, sync));
	store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
		if (e.key === 'Enter' && approve.enabled) {
			e.preventDefault();
			decide('approve');
		}
	}));

	const update = (next: IUiNode) => {
		current = next;
		const decided = host.surface().values[next.id];
		const withdrawn = next.props.state === 'withdrawn';
		const wantDestructive = next.props.destructive === true;
		if (wantDestructive !== destructive) {
			destructive = wantDestructive;
			approve.dispose();
			approve = store.add(createVoltButton(foot, destructive ? 'danger' : 'primary'));
			wire();
		}
		element.classList.toggle('destructive', destructive);
		element.classList.toggle('settled', !!decided || withdrawn);
		element.dataset.decision = decided ? String(decided.value) : withdrawn ? 'withdrawn' : 'pending';
		const approved = decided?.value === 'approved';
		setIcon(mark, decided ? (approved ? Codicon.check : Codicon.circleSlash) : destructive ? Codicon.warning : Codicon.shield);
		setText(title, next.props.title);
		setText(detail, next.props.detail);
		items.replaceChildren();
		for (const item of next.props.items as readonly string[] | undefined ?? []) {
			append(items, $('li')).textContent = item;
		}
		items.style.display = items.childElementCount ? '' : 'none';
		element.setAttribute('aria-label', String(next.props.title));

		const open = !decided && !withdrawn;
		const need = typeof next.props.require_text === 'string' ? next.props.require_text : '';
		typed.style.display = open && need ? '' : 'none';
		typedHint.textContent = need ? localize('voltUi.typeToApprove', "Type \"{0}\" to confirm", need) : '';
		input.setAttribute('aria-label', typedHint.textContent);
		approve.label = String(next.props.approve_label ?? localize('voltUi.approve', "Approve"));
		deny.label = String(next.props.deny_label ?? localize('voltUi.decline', "Decline"));
		approve.element.style.display = open ? '' : 'none';
		deny.element.style.display = open ? '' : 'none';
		setText(outcome, decided
			? (approved ? localize('voltUi.approvedAt', "Approved by you at {0}", timeLabel(decided.at)) : localize('voltUi.declinedAt', "Declined by you at {0}", timeLabel(decided.at)))
			: withdrawn ? localize('voltUi.withdrawn', "No longer needed") : '');
		sync();
	};
	update(node);
	return { element, childHost: children, update, childrenChanged: next => { children.style.display = next.children?.length ? '' : 'none'; }, dispose: () => store.dispose() };
};

//#endregion

//#region Choice

interface IOption { readonly id: string; readonly label: string; readonly detail?: string; readonly icon?: string }
interface IOptionTemplate { readonly row: HTMLElement; readonly mark: HTMLElement; readonly icon: HTMLElement; readonly label: HTMLElement; readonly detail: HTMLElement }

const choice: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-choice');
	element.setAttribute('role', 'group');
	const title = append(element, $('.volt-ui-choice-title'));
	const about = append(element, $('.volt-ui-choice-detail'));
	const card = append(element, $('.volt-ui-card'));
	const foot = append(element, $('.volt-ui-foot'));
	const outcome = append(foot, $('span.volt-ui-outcome'));
	append(foot, $('span.volt-ui-spacer'));
	const submit = store.add(createVoltButton(foot, 'primary'));
	let current = node;
	let picked = new Set<string>(node.props.value as readonly string[] | undefined ?? []);
	let seeded = JSON.stringify(node.props.value ?? []);

	const optionsOf = () => current.props.options as readonly IOption[];
	const locked = () => !!host.surface().values[current.id];
	const pick = (option: IOption) => {
		if (locked()) {
			return;
		}
		if (current.props.multiple) {
			if (!picked.delete(option.id)) {
				picked.add(option.id);
			}
		} else {
			picked = new Set([option.id]);
		}
		draw();
	};
	// The options are rows of the workbench list: arrow keys, Enter and screen reader labels come with it.
	const rows: IUiRows<IOption> = store.add(createUiRows<IOption, IOptionTemplate>(card, host, {
		name: 'options',
		ariaLabel: String(node.props.title ?? localize('voltUi.options', "Options")),
		rowAria: option => `${option.label}${option.detail ? `, ${option.detail}` : ''}, ${picked.has(option.id) ? localize('voltUi.picked', "picked") : localize('voltUi.notPicked', "not picked")}`,
		rowId: option => option.id,
		rowHeight: option => option.detail ? 44 : 30,
		maxHeight: 44 * 7,
		renderTemplate: container => {
			const rowEl = append(container, $('.volt-ui-option'));
			const mark = append(rowEl, $('span.volt-ui-option-mark'));
			const icon = append(rowEl, $('span.volt-ui-option-icon'));
			const main = append(rowEl, $('span.volt-ui-option-main'));
			return { row: rowEl, mark, icon, label: append(main, $('span.volt-ui-option-label')), detail: append(main, $('span.volt-ui-option-detail')) };
		},
		renderRow: (option, _index, template) => {
			const on = picked.has(option.id);
			template.row.classList.toggle('picked', on);
			template.row.classList.toggle('multiple', current.props.multiple === true);
			template.row.classList.toggle('locked', locked());
			template.mark.replaceChildren(...(on ? [renderIcon(current.props.multiple ? Codicon.check : Codicon.circleFilled)] : []));
			setIcon(template.icon, uiIcon(option.icon));
			template.label.textContent = option.label;
			setText(template.detail, option.detail);
		},
		onOpen: pick,
	}));
	// One click picks (the list opens a row on a double click or Enter).
	store.add(addDisposableListener(rows.element, EventType.CLICK, e => {
		const rowEl = (e.target as HTMLElement).closest('.monaco-list-row');
		const option = optionsOf()[rowEl ? Number(rowEl.getAttribute('data-index')) : NaN];
		if (option) {
			pick(option);
		}
	}));
	store.add(submit.onDidClick(() => showUiRefusal(element, host.act(current.id, 'select', [...picked]))));

	const draw = () => {
		const decided = host.surface().values[current.id];
		if (decided && Array.isArray(decided.value)) {
			picked = new Set(decided.value as string[]);
		}
		element.classList.toggle('settled', !!decided);
		setText(title, current.props.title);
		setText(about, current.props.detail);
		element.setAttribute('aria-label', String(current.props.title ?? localize('voltUi.options', "Options")));
		rows.set(optionsOf());
		submit.label = String(current.props.submit_label ?? localize('voltUi.continueLabel', "Continue"));
		submit.enabled = picked.size > 0;
		submit.element.style.display = decided ? 'none' : '';
		setText(outcome, decided ? localize('voltUi.sentAt', "Sent at {0}", timeLabel(decided.at)) : '');
	};
	draw();
	return {
		element,
		update: next => {
			current = next;
			// A new starting value from the agent replaces what was ticked; a redraw for another reason keeps it.
			const seed = JSON.stringify(next.props.value ?? []);
			if (seed !== seeded) {
				seeded = seed;
				picked = new Set(next.props.value as readonly string[] | undefined ?? []);
			}
			draw();
		},
		dispose: () => store.dispose(),
	};
};

//#endregion

//#region Toggle

const toggle: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-toggle');
	const main = append(element, $('.volt-ui-toggle-main'));
	const label = append(main, $('.volt-ui-toggle-label'));
	const detail = append(main, $('.volt-ui-toggle-detail'));
	const control = makeSwitch(element, String(node.props.label ?? ''));
	let current = node;
	const isOn = () => {
		const set = host.surface().values[current.id];
		return set ? set.value === true : current.props.value === true;
	};
	store.add(addDisposableListener(control.element, EventType.CLICK, () => showUiRefusal(element, host.act(current.id, 'toggle', !isOn()))));
	const update = (next: IUiNode) => {
		current = next;
		setText(label, next.props.label);
		setText(detail, next.props.detail);
		control.element.setAttribute('aria-label', String(next.props.label ?? ''));
		control.set(isOn(), next.props.disabled === true);
	};
	update(node);
	return { element, update, dispose: () => store.dispose() };
};

//#endregion

//#region Form

interface IField {
	readonly id: string; readonly label: string; readonly kind: 'text' | 'number' | 'select' | 'toggle' | 'time';
	readonly value?: string | number | boolean; readonly options?: readonly { id: string; label: string; detail?: string }[];
	readonly placeholder?: string; readonly detail?: string; readonly unit?: string; readonly min?: number; readonly max?: number; readonly required?: boolean;
}

const form: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const fieldsStore = store.add(new DisposableStore());
	const element = $('form.volt-ui-form.volt-ui-panel') as HTMLFormElement;
	element.noValidate = true;
	const title = append(append(element, $('.volt-ui-panel-head')), $('span.volt-ui-panel-title'));
	const grid = append(element, $('.volt-ui-form-fields'));
	const foot = append(element, $('.volt-ui-panel-foot'));
	const outcome = append(foot, $('span.volt-ui-outcome'));
	append(foot, $('span.volt-ui-spacer'));
	const cancel = store.add(createVoltButton(foot, 'ghost'));
	const submit = store.add(createVoltButton(foot, 'primary'));
	let current = node;
	let values: Record<string, unknown> = {};
	let built = '';

	const send = () => showUiRefusal(element, host.act(current.id, 'submit', { ...values }));
	store.add(submit.onDidClick(send));
	store.add(cancel.onDidClick(() => showUiRefusal(element, host.act(current.id, 'cancel'))));
	store.add(addDisposableListener(element, EventType.SUBMIT, e => {
		e.preventDefault();
		send();
	}));

	const build = (next: IUiNode, locked: boolean) => {
		fieldsStore.clear();
		grid.replaceChildren();
		const fields = next.props.fields as readonly IField[];
		const sent = host.surface().values[next.id]?.value as Record<string, unknown> | undefined;
		values = {};
		for (const field of fields) {
			values[field.id] = sent?.[field.id] ?? field.value ?? (field.kind === 'toggle' ? false : field.kind === 'select' ? field.options?.[0]?.id : '');
			const rowEl = append(grid, $('.volt-ui-field'));
			const labelWrap = append(rowEl, $('.volt-ui-field-label'));
			const inputId = `volt-ui-${host.surface().id}-${next.id}-${field.id}`.replace(/[^A-Za-z0-9_-]/g, '_');
			const label = append(labelWrap, $('label')) as HTMLLabelElement;
			label.textContent = field.label;
			if (field.required) {
				append(label, $('span.volt-ui-field-required')).textContent = ' *';
			}
			setText(append(labelWrap, $('.volt-ui-field-detail')), field.detail);
			const control = append(rowEl, $('.volt-ui-field-control'));
			if (field.kind === 'toggle') {
				const made = makeSwitch(control, field.label);
				made.set(values[field.id] === true, locked);
				fieldsStore.add(addDisposableListener(made.element, EventType.CLICK, () => {
					values[field.id] = values[field.id] !== true;
					made.set(values[field.id] === true);
				}));
			} else if (field.kind === 'select') {
				const options = field.options ?? [];
				if (locked || !options.length) {
					append(control, $('span.volt-ui-field-static')).textContent = options.find(option => option.id === values[field.id])?.label ?? String(values[field.id] ?? '');
				} else {
					const contextViewService = host.instantiationService.invokeFunction(accessor => accessor.get(IContextViewService));
					createVoltDropdown(control, contextViewService, {
						options: options.map(option => ({ id: option.id, label: option.label, ...(option.detail ? { description: option.detail } : {}) })),
						value: String(values[field.id] ?? options[0].id),
						ariaLabel: field.label,
						align: 'right',
						onChange: id => { values[field.id] = id; },
					}, fieldsStore);
				}
			} else {
				const well = append(control, $('span.volt-ui-inputwell'));
				const input = append(well, $('input.volt-ui-input')) as HTMLInputElement;
				input.id = inputId;
				label.htmlFor = inputId;
				input.type = field.kind === 'number' ? 'number' : field.kind === 'time' ? 'time' : 'text';
				input.value = String(values[field.id] ?? '');
				input.disabled = locked;
				input.autocomplete = 'off';
				if (field.placeholder) {
					input.placeholder = field.placeholder;
				}
				if (field.min !== undefined) {
					input.min = String(field.min);
				}
				if (field.max !== undefined) {
					input.max = String(field.max);
				}
				input.required = !!field.required;
				fieldsStore.add(addDisposableListener(input, EventType.INPUT, () => { values[field.id] = input.value; }));
				setText(append(well, $('span.volt-ui-field-unit')), field.unit);
			}
		}
	};

	const update = (next: IUiNode) => {
		current = next;
		const sent = host.surface().values[next.id];
		const key = `${JSON.stringify(next.props.fields)}|${sent?.at ?? ''}`;
		if (key !== built) {
			built = key;
			build(next, !!sent);
		}
		element.classList.toggle('settled', !!sent);
		setText(title, next.props.title ?? localize('voltUi.form', "Form"));
		element.setAttribute('aria-label', String(next.props.title ?? localize('voltUi.form', "Form")));
		submit.label = String(next.props.submit_label ?? localize('voltUi.save', "Save"));
		cancel.label = String(next.props.cancel_label ?? '');
		submit.element.style.display = sent ? 'none' : '';
		cancel.element.style.display = !sent && next.props.cancel_label ? '' : 'none';
		setText(outcome, sent ? localize('voltUi.sentAt', "Sent at {0}", timeLabel(sent.at)) : '');
	};
	update(node);
	return { element, update, dispose: () => store.dispose() };
};

//#endregion

//#region List

interface IListAction { readonly id: string; readonly label: string; readonly variant?: VoltButtonKind }
interface IListItem {
	readonly id?: string; readonly title: string; readonly detail?: string; readonly value?: string; readonly meter?: number; readonly tone?: string;
	readonly icon?: string; readonly badge?: string; readonly actions?: readonly IListAction[]; readonly done?: boolean;
}
interface IListRow extends IListItem { readonly key: string; readonly rank: number }
interface IListTemplate {
	readonly row: HTMLElement; readonly check: HTMLElement; readonly rank: HTMLElement; readonly icon: HTMLElement; readonly title: HTMLElement; readonly badge: HTMLElement;
	readonly detail: HTMLElement; readonly value: HTMLElement; readonly actions: HTMLElement; readonly meter: HTMLElement; readonly store: DisposableStore;
}

const list: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const rowsStore = store.add(new DisposableStore());
	const element = $('.volt-ui-list.volt-ui-panel');
	const card = append(element, $('.volt-ui-list-body'));
	const empty = append(card, $('.volt-ui-empty'));
	empty.textContent = localize('voltUi.noItems', "Nothing here");
	const foot = append(element, $('.volt-ui-panel-foot'));
	const outcome = append(foot, $('span.volt-ui-outcome'));
	append(foot, $('span.volt-ui-spacer'));
	const submit = store.add(createVoltButton(foot, 'primary'));
	let current = node;
	let picked = new Set<string>(node.props.selected as readonly string[] | undefined ?? []);
	let seeded = JSON.stringify(node.props.selected ?? []);
	let shown = -1;
	let rows: IUiRows<IListRow> | undefined;

	const selectable = () => current.props.select === 'multiple';
	const locked = () => host.surface().values[current.id]?.event === 'select';
	const flip = (item: IListRow) => {
		if (!selectable() || locked() || item.done) {
			return;
		}
		if (!picked.delete(item.key)) {
			picked.add(item.key);
		}
		draw();
	};

	const build = (max: number) => {
		rowsStore.clear();
		rows = rowsStore.add(createUiRows<IListRow, IListTemplate>(card, host, {
			name: 'list',
			ariaLabel: localize('voltUi.list', "List"),
			rowAria: item => [item.title, item.detail, item.value, selectable() ? (picked.has(item.key) ? localize('voltUi.selected', "selected") : localize('voltUi.notSelected', "not selected")) : '', item.done ? localize('voltUi.itemDone', "done") : ''].filter(Boolean).join(', '),
			rowId: item => item.key,
			rowHeight: item => item.detail ? 46 : 30,
			maxHeight: max * 46,
			renderTemplate: container => {
				const rowEl = append(container, $('.volt-ui-item'));
				const check = append(rowEl, $('span.volt-ui-item-check'));
				const rank = append(rowEl, $('span.volt-ui-item-rank'));
				const icon = append(rowEl, $('span.volt-ui-item-icon'));
				const main = append(rowEl, $('span.volt-ui-item-main'));
				const line = append(main, $('span.volt-ui-item-line'));
				const title = append(line, $('span.volt-ui-item-title'));
				const badge = append(line, $('span.volt-ui-badge'));
				const detail = append(main, $('span.volt-ui-item-detail'));
				const meter = append(append(rowEl, $('span.volt-ui-item-meter')), $('i'));
				const value = append(rowEl, $('span.volt-ui-item-value'));
				const actions = append(rowEl, $('span.volt-ui-item-actions'));
				return { row: rowEl, check, rank, icon, title, badge, detail, value, actions, meter, store: rowsStore.add(new DisposableStore()) };
			},
			renderRow: (item, _index, tpl) => {
				tpl.store.clear();
				const on = picked.has(item.key);
				tpl.row.classList.toggle('done', !!item.done);
				tpl.row.classList.toggle('picked', on);
				tpl.row.classList.toggle('locked', locked());
				setTone(tpl.row, item.tone);
				tpl.check.style.display = selectable() ? '' : 'none';
				tpl.check.style.visibility = item.done ? 'hidden' : '';
				tpl.check.replaceChildren(...(on ? [renderIcon(Codicon.check)] : []));
				setText(tpl.rank, current.props.ranked ? String(item.rank) : '');
				setIcon(tpl.icon, item.done ? Codicon.check : uiIcon(item.icon));
				tpl.title.textContent = item.title;
				setText(tpl.badge, item.badge);
				setText(tpl.detail, item.detail);
				setText(tpl.value, item.value);
				tpl.meter.parentElement!.style.display = typeof item.meter === 'number' ? '' : 'none';
				tpl.meter.style.width = `${item.meter ?? 0}%`;
				tpl.actions.replaceChildren();
				for (const action of item.done ? [] : item.actions ?? []) {
					const made = tpl.store.add(createVoltButton(tpl.actions, action.variant ?? 'secondary'));
					made.element.classList.add('volt-ui-row-button');
					made.label = action.label;
					tpl.store.add(made.onDidClick(e => {
						e?.stopPropagation();
						showUiRefusal(element, host.act(current.id, 'action', { item: item.key, action: action.id }));
					}));
				}
			},
			onOpen: flip,
		}));
		store.add(addDisposableListener(rows.element, EventType.CLICK, e => {
			const target = e.target as HTMLElement;
			if (target.closest('.volt-ui-item-actions')) {
				return;
			}
			const rowEl = target.closest('.monaco-list-row');
			const index = rowEl ? Number(rowEl.getAttribute('data-index')) : NaN;
			const item = itemsOf(current)[index];
			if (item) {
				flip(item);
			}
		}));
	};

	const itemsOf = (next: IUiNode): IListRow[] => (next.props.items as readonly IListItem[]).map((item, index) => ({ ...item, key: item.id ?? String(index + 1), rank: index + 1 }));
	store.add(submit.onDidClick(() => showUiRefusal(element, host.act(current.id, 'select', [...picked]))));

	const draw = () => {
		const sent = host.surface().values[current.id];
		if (sent?.event === 'select' && Array.isArray(sent.value)) {
			picked = new Set(sent.value as string[]);
		}
		const max = typeof current.props.shown === 'number' ? Math.round(current.props.shown) : 8;
		if (max !== shown || !rows) {
			shown = max;
			build(max);
		}
		const items = itemsOf(current);
		empty.style.display = items.length ? 'none' : '';
		rows!.set(items);
		const isLocked = sent?.event === 'select';
		foot.style.display = selectable() ? '' : 'none';
		element.classList.toggle('has-foot', selectable());
		submit.label = String(current.props.submit_label ?? localize('voltUi.continueLabel', "Continue"));
		submit.enabled = picked.size > 0;
		submit.element.style.display = isLocked ? 'none' : '';
		setText(outcome, isLocked
			? localize('voltUi.selectedSent', "{0} selected, sent at {1}", picked.size, timeLabel(sent!.at))
			: selectable() ? localize('voltUi.selectedCount', "{0} of {1} selected", picked.size, items.length) : '');
	};
	draw();
	return {
		element,
		update: next => {
			current = next;
			const seed = JSON.stringify(next.props.selected ?? []);
			if (seed !== seeded) {
				seeded = seed;
				picked = new Set(next.props.selected as readonly string[] | undefined ?? []);
			}
			draw();
		},
		dispose: () => store.dispose(),
	};
};

//#endregion

//#region Media and files

/** Files larger than this are shown as a file row, not loaded into the chat. */
const MAX_PREVIEW_BYTES = 96 * 1024 * 1024;

type MediaKind = 'image' | 'video' | 'audio' | 'pdf';

const MEDIA_MIME: Readonly<Record<string, readonly [string, MediaKind]>> = {
	png: ['image/png', 'image'], jpg: ['image/jpeg', 'image'], jpeg: ['image/jpeg', 'image'], gif: ['image/gif', 'image'], webp: ['image/webp', 'image'], avif: ['image/avif', 'image'], svg: ['image/svg+xml', 'image'],
	mp4: ['video/mp4', 'video'], m4v: ['video/mp4', 'video'], webm: ['video/webm', 'video'], mov: ['video/quicktime', 'video'],
	mp3: ['audio/mpeg', 'audio'], wav: ['audio/wav', 'audio'], m4a: ['audio/mp4', 'audio'], ogg: ['audio/ogg', 'audio'], flac: ['audio/flac', 'audio'],
	pdf: ['application/pdf', 'pdf'],
};

function mediaOf(path: string): readonly [string, MediaKind] | undefined {
	return MEDIA_MIME[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
}

interface ILoadedFile { readonly bytes: Uint8Array; readonly url: string; readonly mime: string }

/** A workspace file as an object URL, released with `store`. `'large'` or `'missing'` when it cannot be shown. */
async function loadFile(host: IUiViewHost, path: string, mime: string, store: DisposableStore): Promise<ILoadedFile | 'large' | 'missing'> {
	const fileService = host.instantiationService.invokeFunction(accessor => accessor.get(IFileService));
	const resource = URI.file(path);
	try {
		const stat = await fileService.stat(resource);
		if (stat.size > MAX_PREVIEW_BYTES) {
			return 'large';
		}
		const content = await fileService.readFile(resource);
		if (store.isDisposed) {
			return 'missing';
		}
		const bytes = content.value.buffer;
		const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
		store.add(toDisposable(() => URL.revokeObjectURL(url)));
		return { bytes, url, mime };
	} catch {
		return 'missing';
	}
}

function enlarge(host: IUiViewHost, anchor: HTMLElement, images: readonly { name: string; title: string; file: ILoadedFile }[], index: number): void {
	showAgentImageViewer(options => host.instantiationService.createInstance(AgentImageViewer, options), {
		anchor,
		index,
		images: images.map(image => ({ name: image.name, title: image.title, bytes: image.file.bytes, mime: image.file.mime })),
	});
}

/**
 * A picture's head, like an edit card's in the transcript: the file's own icon and its name (which
 * opens the file), then the caption, quieter. The picture sits under it like a diff under its file.
 */
function mediaHead(parent: HTMLElement, host: IUiViewHost, store: DisposableStore): (path: string, caption: unknown) => void {
	const head = append(parent, $('figcaption.volt-ui-media-head.show-file-icons'));
	const icon = append(head, $('span.volt-ui-media-icon'));
	const name = append(head, $('span.volt-ui-media-name'));
	const note = append(head, $('span.volt-ui-media-note'));
	let current = '';
	store.add(addDisposableListener(name, EventType.CLICK, e => {
		e.stopPropagation();
		if (current) {
			host.open(current);
		}
	}));
	return (path, caption) => {
		current = path;
		icon.className = 'volt-ui-media-icon';
		icon.classList.add(...host.instantiationService.invokeFunction(accessor => getIconClasses(accessor.get(IModelService), accessor.get(ILanguageService), URI.file(path || '/file'), FileKind.FILE)));
		name.textContent = basename(path);
		setAgentTooltip(name, localize('voltUi.openFile', "Open {0}", path));
		setText(note, caption);
		if (typeof caption === 'string' && caption) {
			setAgentTooltip(note, caption);
		}
	};
}

const media: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const loaded = store.add(new MutableDisposable<DisposableStore>());
	const element = $('figure.volt-ui-media');
	const head = mediaHead(element, host, store);
	const frame = append(element, $('.volt-ui-media-frame'));
	let shownPath = '';
	const update = (next: IUiNode) => {
		const path = String(next.props.path ?? '');
		head(path, next.props.caption);
		if (path === shownPath) {
			return;
		}
		shownPath = path;
		const mine = loaded.value = new DisposableStore();
		frame.replaceChildren();
		const known = mediaOf(path);
		const kind = (typeof next.props.kind === 'string' ? next.props.kind : known?.[1]) as MediaKind | undefined;
		const missing = (text: string) => {
			frame.replaceChildren();
			append(frame, $('.volt-ui-empty')).textContent = text;
		};
		if (!kind || !known) {
			missing(localize('voltUi.mediaUnknown', "{0} cannot be previewed here", basename(path)));
			return;
		}
		element.dataset.kind = kind;
		if (kind === 'pdf') {
			// A document opens in Volt's PDF tab beside the chat.
			const card = append(frame, $('button.volt-ui-doc')) as HTMLButtonElement;
			card.type = 'button';
			append(card, $('span.volt-ui-doc-icon')).appendChild(renderIcon(Codicon.filePdf));
			const main = append(card, $('span.volt-ui-doc-main'));
			append(main, $('span.volt-ui-doc-name')).textContent = basename(path);
			append(main, $('span.volt-ui-doc-path')).textContent = path;
			append(card, $('span.volt-ui-doc-open')).textContent = localize('voltUi.open', "Open");
			mine.add(addDisposableListener(card, EventType.CLICK, () => host.open(path)));
			return;
		}
		void loadFile(host, path, known[0], mine).then(file => {
			if (mine.isDisposed) {
				return;
			}
			if (file === 'large') {
				missing(localize('voltUi.mediaLarge', "{0} is too large to preview; open it from the file row", basename(path)));
			} else if (file === 'missing') {
				missing(localize('voltUi.mediaMissing', "{0} was not found", basename(path)));
			} else if (kind === 'image') {
				const image = append(frame, $('img')) as HTMLImageElement;
				image.alt = String(next.props.caption ?? basename(path));
				image.draggable = false;
				image.tabIndex = 0;
				image.src = file.url;
				setAgentTooltip(image, localize('voltUi.enlarge', "Open Larger"));
				const open = () => enlarge(host, element, [{ name: basename(path), title: String(next.props.caption ?? basename(path)), file }], 0);
				mine.add(addDisposableListener(image, EventType.CLICK, open));
				mine.add(addDisposableListener(image, EventType.KEY_DOWN, e => {
					if (e.key === 'Enter') {
						open();
					}
				}));
			} else {
				const player = append(frame, $(kind)) as HTMLMediaElement;
				player.controls = true;
				player.preload = 'metadata';
				player.setAttribute('aria-label', String(next.props.caption ?? basename(path)));
				if (kind === 'video') {
					(player as HTMLVideoElement).playsInline = true;
					player.muted = true;
				}
				player.src = file.url;
			}
		});
	};
	update(node);
	return { element, update, dispose: () => store.dispose() };
};

interface IGalleryItem { readonly path: string; readonly caption?: string }

const gallery: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const loaded = store.add(new MutableDisposable<DisposableStore>());
	const element = $('.volt-ui-gallery');
	element.setAttribute('role', 'list');
	let shown = '';
	const update = (next: IUiNode) => {
		const items = next.props.items as readonly IGalleryItem[];
		element.style.setProperty('--volt-ui-columns', String(typeof next.props.columns === 'number' ? Math.round(next.props.columns) : Math.min(items.length, 3)));
		const key = JSON.stringify(items);
		if (key === shown) {
			return;
		}
		shown = key;
		const mine = loaded.value = new DisposableStore();
		element.replaceChildren();
		const files: ({ name: string; title: string; file: ILoadedFile } | undefined)[] = items.map(() => undefined);
		items.forEach((item, index) => {
			const figure = append(element, $('figure.volt-ui-gallery-item'));
			figure.setAttribute('role', 'listitem');
			mediaHead(figure, host, mine)(item.path, item.caption);
			const frame = append(figure, $('button.volt-ui-gallery-frame')) as HTMLButtonElement;
			frame.type = 'button';
			frame.setAttribute('aria-label', localize('voltUi.enlargeNamed', "Open {0} larger", item.caption ?? basename(item.path)));
			const known = mediaOf(item.path);
			if (known?.[1] !== 'image') {
				append(frame, $('.volt-ui-empty')).textContent = localize('voltUi.notImage', "Not an image");
				frame.disabled = true;
				return;
			}
			void loadFile(host, item.path, known[0], mine).then(file => {
				if (mine.isDisposed) {
					return;
				}
				if (typeof file === 'string') {
					append(frame, $('.volt-ui-empty')).textContent = file === 'large' ? localize('voltUi.tooLarge', "Too large to preview") : localize('voltUi.notFound', "Not found");
					frame.disabled = true;
					return;
				}
				files[index] = { name: basename(item.path), title: item.caption ?? basename(item.path), file };
				const image = append(frame, $('img')) as HTMLImageElement;
				image.alt = item.caption ?? basename(item.path);
				image.draggable = false;
				image.src = file.url;
			});
			mine.add(addDisposableListener(frame, EventType.CLICK, () => {
				const ready = files.filter((entry): entry is NonNullable<typeof entry> => !!entry);
				const at = ready.indexOf(files[index]!);
				if (at >= 0) {
					enlarge(host, element, ready, at);
				}
			}));
		});
	};
	update(node);
	return { element, update, dispose: () => store.dispose() };
};

const file: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('button.volt-ui-file') as HTMLButtonElement;
	element.type = 'button';
	const icon = append(element, $('span.volt-ui-file-icon'));
	const main = append(element, $('span.volt-ui-file-main'));
	const name = append(main, $('span.volt-ui-file-name'));
	const path = append(main, $('span.volt-ui-file-path'));
	const detail = append(element, $('span.volt-ui-file-detail'));
	let current = node;
	store.add(addDisposableListener(element, EventType.CLICK, () => host.open(String(current.props.path ?? ''))));
	const update = (next: IUiNode) => {
		current = next;
		const full = String(next.props.path ?? '');
		const ext = full.slice(full.lastIndexOf('.') + 1).toLowerCase();
		const kind = MEDIA_MIME[ext]?.[1];
		icon.replaceChildren(renderIcon(/[\\/]$/.test(full) || !/\.[A-Za-z0-9]{1,8}$/.test(full) ? Codicon.folder : kind === 'video' ? Codicon.deviceCameraVideo : kind === 'image' ? Codicon.fileMedia : kind === 'audio' ? Codicon.unmute : kind === 'pdf' ? Codicon.filePdf : Codicon.file));
		setText(name, next.props.label ?? basename(full.replace(/[\\/]$/, '')));
		setText(path, full);
		setText(detail, next.props.detail);
		setAgentTooltip(element, localize('voltUi.openFile', "Open {0}", full));
	};
	update(node);
	return { element, update, dispose: () => store.dispose() };
};

//#endregion

export const UI_INPUT_VIEWS: Readonly<Record<string, UiViewFactory>> = { button, approval, choice, toggle, form, list, media, gallery, file };

export type { IUiNodeView };
