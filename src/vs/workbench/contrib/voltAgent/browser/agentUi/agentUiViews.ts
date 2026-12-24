/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IUiNode, UiStepState } from '../../../../services/voltRuntime/common/ui/agentUiComponents.js';
import { activityState, isLiveUiState, isTerminalUiState, IUiStepView, uiDuration, uiStepViews } from '../../../../services/voltRuntime/common/ui/agentUiState.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { mountChart } from '../visuals/agentVisuals.js';
import { createUiRows, IUiNodeView, IUiRows, IUiViewHost, setIcon, setText, setTone, showUiRefusal, uiClock, uiEta, uiIcon, uiStateLook, UiViewFactory } from './agentUiViewHost.js';

/**
 * The views of the layout, text, progress and data components. Each builds its DOM once and its
 * `update` writes only what a changed node changed, so a progress tick moves one bar and a log
 * line adds one row. Nothing here reads markup from the agent: every string lands in textContent.
 */

function plain(element: HTMLElement, update: (node: IUiNode) => void, store?: IDisposable, extra?: Partial<IUiNodeView>): IUiNodeView {
	return { element, update, dispose: () => store?.dispose(), ...extra };
}

//#region Layout

const stack: UiViewFactory = node => {
	const element = $('.volt-ui-stack');
	const update = (next: IUiNode) => {
		element.dataset.gap = typeof next.props.gap === 'string' ? next.props.gap : 'normal';
	};
	update(node);
	return plain(element, update, undefined, { childHost: element });
};

const row: UiViewFactory = node => {
	const element = $('.volt-ui-row');
	const update = (next: IUiNode) => {
		element.dataset.align = typeof next.props.align === 'string' ? next.props.align : 'start';
	};
	update(node);
	return plain(element, update, undefined, { childHost: element });
};

const grid: UiViewFactory = node => {
	const element = $('.volt-ui-grid');
	const update = (next: IUiNode) => {
		element.style.setProperty('--volt-ui-columns', String(typeof next.props.columns === 'number' ? Math.round(next.props.columns) : 3));
	};
	update(node);
	return plain(element, update, undefined, { childHost: element });
};

const section: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-section');
	const head = append(element, $('button.volt-ui-section-head')) as HTMLButtonElement;
	head.type = 'button';
	const chevron = append(head, $('span.volt-ui-section-chevron'));
	chevron.appendChild(renderIcon(Codicon.chevronRight));
	const iconEl = append(head, $('span.volt-ui-section-icon'));
	const title = append(head, $('span.volt-ui-section-title'));
	const detail = append(head, $('span.volt-ui-section-detail'));
	const body = append(element, $('.volt-ui-fold'));
	const inner = append(body, $('.volt-ui-fold-inner.volt-ui-stack'));
	let current = node;
	const draw = () => {
		const folded = host.folded(current.id) ?? current.props.collapsed === true;
		element.classList.toggle('open', !folded);
		head.setAttribute('aria-expanded', String(!folded));
		inner.inert = folded;
		setIcon(iconEl, uiIcon(current.props.icon));
		setText(title, current.props.title);
		setText(detail, current.props.detail);
	};
	store.add(addDisposableListener(head, EventType.CLICK, () => {
		host.setFolded(current.id, element.classList.contains('open'));
		draw();
	}));
	draw();
	return plain(element, next => {
		current = next;
		draw();
	}, store, { childHost: inner });
};

const divider: UiViewFactory = () => {
	const element = $('.volt-ui-divider');
	element.setAttribute('role', 'separator');
	return plain(element, () => { });
};

//#endregion

//#region Text and facts

const text: UiViewFactory = node => {
	const element = $('.volt-ui-text');
	const update = (next: IUiNode) => {
		element.dataset.variant = typeof next.props.variant === 'string' ? next.props.variant : 'body';
		if (next.props.variant === 'title') {
			element.setAttribute('role', 'heading');
			element.setAttribute('aria-level', '3');
		} else {
			element.removeAttribute('role');
			element.removeAttribute('aria-level');
		}
		setTone(element, next.props.tone);
		setText(element, next.props.text);
	};
	update(node);
	return plain(element, update);
};

const badge: UiViewFactory = node => {
	const element = $('span.volt-ui-badge');
	const iconEl = append(element, $('span.volt-ui-badge-icon'));
	const label = append(element, $('span'));
	const update = (next: IUiNode) => {
		setTone(element, next.props.tone);
		setIcon(iconEl, uiIcon(next.props.icon));
		setText(label, next.props.label);
	};
	update(node);
	return plain(element, update);
};

interface IPair { label: string; value: string; tone?: string; mono?: boolean; copy?: boolean; href?: string }

const keyvalue: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('dl.volt-ui-keyvalue');
	const rows = store.add(new DisposableStore());
	const update = (next: IUiNode) => {
		rows.clear();
		element.replaceChildren();
		// Facts read as a grid of cells; one column keeps label and value on a line.
		element.dataset.columns = String(next.props.columns === 1 ? 1 : 2);
		for (const pair of next.props.items as readonly IPair[]) {
			const item = append(element, $('.volt-ui-keyvalue-item'));
			append(item, $('dt')).textContent = pair.label;
			const value = append(item, $('dd'));
			value.classList.toggle('mono', !!pair.mono);
			setTone(value, pair.tone);
			if (pair.href) {
				const link = append(value, $('a.volt-ui-link')) as HTMLAnchorElement;
				link.textContent = pair.value;
				link.tabIndex = 0;
				link.setAttribute('role', 'link');
				const open = () => host.open(pair.href!);
				rows.add(addDisposableListener(link, EventType.CLICK, open));
				rows.add(addDisposableListener(link, EventType.KEY_DOWN, e => {
					if (e.key === 'Enter') {
						open();
					}
				}));
			} else {
				append(value, $('span')).textContent = pair.value;
			}
			if (pair.copy) {
				const copy = append(value, $('button.volt-ui-icon-button')) as HTMLButtonElement;
				copy.type = 'button';
				copy.appendChild(renderIcon(Codicon.copy));
				copy.setAttribute('aria-label', localize('voltUi.copyValue', "Copy {0}", pair.label));
				setAgentTooltip(copy, localize('voltUi.copy', "Copy"));
				rows.add(addDisposableListener(copy, EventType.CLICK, () => host.copy(pair.value)));
			}
		}
	};
	update(node);
	return plain(element, update, store);
};

const callout: UiViewFactory = node => {
	const element = $('.volt-ui-callout');
	const iconEl = append(element, $('span.volt-ui-callout-icon'));
	const main = append(element, $('.volt-ui-callout-main'));
	const title = append(main, $('.volt-ui-callout-title'));
	const body = append(main, $('.volt-ui-callout-text'));
	const children = append(main, $('.volt-ui-callout-children.volt-ui-stack'));
	const update = (next: IUiNode) => {
		const tone = typeof next.props.tone === 'string' ? next.props.tone : 'neutral';
		setTone(element, tone);
		const fallback = tone === 'danger' ? Codicon.error : tone === 'warning' ? Codicon.warning : tone === 'success' ? Codicon.check : Codicon.lightbulb;
		setIcon(iconEl, uiIcon(next.props.icon) ?? fallback);
		element.setAttribute('role', tone === 'danger' || tone === 'warning' ? 'alert' : 'note');
		setText(title, next.props.title);
		setText(body, next.props.text);
	};
	update(node);
	return plain(element, update, undefined, { childHost: children });
};

const code: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-code');
	const head = append(element, $('.volt-ui-code-head'));
	const title = append(head, $('span.volt-ui-code-title'));
	const copy = append(head, $('button.volt-ui-icon-button')) as HTMLButtonElement;
	copy.type = 'button';
	copy.appendChild(renderIcon(Codicon.copy));
	copy.setAttribute('aria-label', localize('voltUi.copyCode', "Copy code"));
	setAgentTooltip(copy, localize('voltUi.copy', "Copy"));
	const pre = append(element, $('pre.volt-ui-code-body'));
	pre.tabIndex = 0;
	let current = node;
	store.add(addDisposableListener(copy, EventType.CLICK, () => host.copy(String(current.props.text ?? ''))));
	const update = (next: IUiNode) => {
		current = next;
		setText(title, next.props.title ?? next.props.language ?? localize('voltUi.code', "Code"));
		if (pre.textContent !== next.props.text) {
			pre.textContent = String(next.props.text ?? '');
		}
	};
	update(node);
	return plain(element, update, store);
};

//#endregion

//#region Progress and execution

interface ILogLine { readonly n: number; readonly text: string }

const LOG_ROW_HEIGHT = 18;

function createLogRows(parent: HTMLElement, host: IUiViewHost, shown: number, ariaLabel: string): IUiRows<ILogLine> {
	return createUiRows<ILogLine, HTMLElement>(parent, host, {
		name: 'log',
		ariaLabel,
		rowAria: line => line.text,
		rowId: line => String(line.n),
		rowHeight: () => LOG_ROW_HEIGHT,
		maxHeight: shown * LOG_ROW_HEIGHT,
		renderTemplate: container => append(container, $('.volt-ui-log-line')),
		renderRow: (line, _index, template) => {
			template.textContent = line.text || ' ';
			template.classList.toggle('error', /\b(error|failed|fail|fatal)\b/i.test(line.text) && !/\b0 (errors|failed)\b/i.test(line.text));
			template.classList.toggle('ok', /^\s*(pass|ok|done|success)\b|\u2713/i.test(line.text));
		},
		onOpen: line => host.copy(line.text),
	});
}

function logLinesOf(node: IUiNode, from = 0): ILogLine[] {
	const lines = node.props.lines as readonly string[] | undefined ?? [];
	const dropped = node.meta?.dropped ?? 0;
	return lines.slice(from).map((line, index) => ({ n: dropped + from + index, text: line }));
}

const log: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-log');
	const head = append(element, $('.volt-ui-log-head'));
	const prompt = append(head, $('span.volt-ui-log-prompt'));
	prompt.textContent = '$';
	const title = append(head, $('span.volt-ui-log-title'));
	const count = append(head, $('span.volt-ui-log-count'));
	const copy = append(head, $('button.volt-ui-icon-button')) as HTMLButtonElement;
	copy.type = 'button';
	copy.appendChild(renderIcon(Codicon.copy));
	copy.setAttribute('aria-label', localize('voltUi.copyLog', "Copy output"));
	setAgentTooltip(copy, localize('voltUi.copy', "Copy"));
	const empty = append(element, $('.volt-ui-log-empty'));
	empty.textContent = localize('voltUi.logEmpty', "No output yet");
	let current = node;
	let shown = 0;
	let rows: IUiRows<ILogLine> | undefined;
	const rowsStore = store.add(new DisposableStore());
	store.add(addDisposableListener(copy, EventType.CLICK, () => host.copy((current.props.lines as readonly string[] | undefined ?? []).join('\n'))));
	const frame = (next: IUiNode) => {
		current = next;
		element.dataset.variant = next.props.variant === 'terminal' ? 'terminal' : 'log';
		prompt.style.display = next.props.variant === 'terminal' && next.props.title ? '' : 'none';
		setText(title, next.props.title ?? localize('voltUi.output', "Output"));
		const total = (next.props.lines as readonly string[] | undefined)?.length ?? 0;
		setText(count, total ? (total === 1 ? localize('voltUi.oneLine', "1 line") : localize('voltUi.lines', "{0} lines", total + (next.meta?.dropped ?? 0))) : '');
		empty.style.display = total ? 'none' : '';
		const want = typeof next.props.rows === 'number' ? Math.round(next.props.rows) : 10;
		if (!rows || want !== shown) {
			rowsStore.clear();
			shown = want;
			rows = rowsStore.add(createLogRows(element, host, want, String(next.props.title ?? localize('voltUi.output', "Output"))));
			rows.set(logLinesOf(next));
			return true;
		}
		return false;
	};
	frame(node);
	return plain(element, next => {
		if (!frame(next)) {
			rows!.set(logLinesOf(next));
		}
	}, store, {
		appended: (next, added) => {
			const total = (next.props.lines as readonly string[] | undefined)?.length ?? 0;
			if (frame(next)) {
				return;
			}
			// Lines dropped from the start shift every row: draw the list again.
			if (rows!.length + added === total) {
				rows!.push(logLinesOf(next, total - added));
			} else {
				rows!.set(logLinesOf(next));
			}
		},
	});
};

const STEP_ROW_HEIGHT = 26;

interface IStepTemplate { readonly row: HTMLElement; readonly mark: HTMLElement; readonly label: HTMLElement; readonly detail: HTMLElement; readonly time: HTMLElement }

function stepIcon(state: UiStepState): ThemeIcon {
	switch (state) {
		case 'done': return Codicon.check;
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'failed': return Codicon.close;
		case 'skipped': return Codicon.dash;
		default: return Codicon.circleLargeOutline;
	}
}

function stepWord(state: UiStepState): string {
	switch (state) {
		case 'done': return localize('voltUi.step.done', "done");
		case 'running': return localize('voltUi.step.running', "in progress");
		case 'failed': return localize('voltUi.step.failed', "failed");
		case 'skipped': return localize('voltUi.step.skipped', "skipped");
		default: return localize('voltUi.step.pending', "not started");
	}
}

interface IStepRow extends IUiStepView { readonly index: number; readonly live: boolean }

function createStepRows(parent: HTMLElement, host: IUiViewHost, ariaLabel: string): IUiRows<IStepRow> {
	return createUiRows<IStepRow, IStepTemplate>(parent, host, {
		name: 'steps',
		ariaLabel,
		rowAria: step => `${step.label}, ${stepWord(step.state)}${step.detail ? `, ${step.detail}` : ''}`,
		rowId: step => String(step.index),
		rowHeight: () => STEP_ROW_HEIGHT,
		maxHeight: 12 * STEP_ROW_HEIGHT,
		renderTemplate: container => {
			const rowEl = append(container, $('.volt-ui-step'));
			return { row: rowEl, mark: append(rowEl, $('span.volt-ui-step-mark')), label: append(rowEl, $('span.volt-ui-step-label')), detail: append(rowEl, $('span.volt-ui-step-detail')), time: append(rowEl, $('span.volt-ui-step-time')) };
		},
		renderRow: (step, _index, template) => {
			template.row.dataset.state = step.state;
			template.row.classList.toggle('live', step.live && step.state === 'running');
			template.mark.replaceChildren(renderIcon(stepIcon(step.state)));
			template.label.textContent = step.label;
			setText(template.detail, step.detail);
			setText(template.time, step.duration);
		},
	});
}

function stepRowsOf(node: IUiNode, live: boolean): IStepRow[] {
	return uiStepViews(node).map((step, index) => ({ ...step, index, live }));
}

const steps: UiViewFactory = (node, host) => {
	const element = $('.volt-ui-steps');
	const rows = createStepRows(element, host, localize('voltUi.stages', "Stages"));
	const update = (next: IUiNode) => rows.set(stepRowsOf(next, true));
	update(node);
	return plain(element, update, rows);
};

const progress: UiViewFactory = node => {
	const element = $('.volt-ui-progress');
	const head = append(element, $('.volt-ui-progress-head'));
	const label = append(head, $('span.volt-ui-progress-label'));
	const detail = append(head, $('span.volt-ui-progress-detail'));
	const percent = append(head, $('span.volt-ui-progress-percent'));
	const track = append(element, $('.volt-ui-bar'));
	track.setAttribute('role', 'progressbar');
	track.setAttribute('aria-valuemin', '0');
	track.setAttribute('aria-valuemax', '100');
	const fill = append(track, $('i'));
	const update = (next: IUiNode) => {
		const value = typeof next.props.value === 'number' ? next.props.value : undefined;
		setTone(element, next.props.tone);
		setText(label, next.props.label);
		const eta = typeof next.props.eta === 'number' && value !== undefined && value < 100 ? uiEta(next.props.eta) : '';
		setText(detail, [next.props.detail, eta].filter(Boolean).join(' \u00b7 '));
		setText(percent, value === undefined ? '' : `${Math.round(value)}%`);
		element.classList.toggle('indeterminate', value === undefined);
		element.classList.toggle('full', value !== undefined && value >= 100);
		fill.style.width = value === undefined ? '' : `${value}%`;
		if (value === undefined) {
			track.removeAttribute('aria-valuenow');
		} else {
			track.setAttribute('aria-valuenow', String(Math.round(value)));
		}
		track.setAttribute('aria-label', String(next.props.label ?? localize('voltUi.progress', "Progress")));
	};
	update(node);
	return plain(element, update);
};

const status: UiViewFactory = node => {
	const element = $('.volt-ui-status');
	const mark = append(element, $('span.volt-ui-status-mark'));
	const label = append(element, $('span.volt-ui-status-label'));
	const detail = append(element, $('span.volt-ui-status-detail'));
	let shown: string | undefined;
	const update = (next: IUiNode) => {
		const state = activityState(next);
		const look = uiStateLook(state);
		if (shown !== state) {
			shown = state;
			mark.replaceChildren(renderIcon(look.icon));
			element.dataset.state = state;
			setTone(element, look.tone);
		}
		element.classList.toggle('live', look.live);
		label.classList.toggle('volt-ui-shimmer', look.live);
		setText(label, next.props.label);
		setText(detail, next.props.detail ?? (look.live || state === 'completed' ? '' : look.label));
		element.setAttribute('aria-label', `${next.props.label}, ${look.label}`);
	};
	update(node);
	return plain(element, update);
};

const activity: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-activity');
	const head = append(element, $('.volt-ui-activity-head'));
	head.tabIndex = 0;
	head.setAttribute('role', 'button');
	const mark = append(head, $('span.volt-ui-activity-mark'));
	const title = append(head, $('span.volt-ui-activity-title'));
	const note = append(head, $('span.volt-ui-activity-note'));
	append(head, $('span.volt-ui-activity-spacer'));
	const summary = append(head, $('span.volt-ui-activity-summary'));
	const time = append(head, $('span.volt-ui-activity-time'));
	const actions = append(head, $('span.volt-ui-activity-actions'));
	const chevron = append(head, $('span.volt-ui-activity-chevron'));
	chevron.appendChild(renderIcon(Codicon.chevronRight));
	const bar = append(element, $('.volt-ui-activity-bar'));
	const fill = append(bar, $('i'));
	const fold = append(element, $('.volt-ui-fold'));
	const details = append(fold, $('.volt-ui-fold-inner.volt-ui-activity-details'));
	const stepHost = append(details, $('.volt-ui-activity-steps'));
	const logHost = append(details, $('.volt-ui-activity-log'));
	const children = append(element, $('.volt-ui-activity-children.volt-ui-stack'));

	const buttons = store.add(new DisposableStore());
	const ticking = store.add(new DisposableStore());
	let stepRows: IUiRows<IStepRow> | undefined;
	let logRows: IUiRows<ILogLine> | undefined;
	let current = node;
	let markKey = '';
	let buttonKey = '';
	let wasTerminal = isTerminalUiState(activityState(node));

	const ask = (event: string) => showUiRefusal(element, host.act(current.id, event));

	const clock = () => {
		const meta = current.meta ?? {};
		const state = activityState(current);
		if (meta.startedAt === undefined) {
			setText(time, '');
			return;
		}
		if (meta.endedAt !== undefined) {
			setText(time, uiDuration(meta.endedAt - meta.startedAt));
		} else if (isLiveUiState(state) && !meta.stalled) {
			const eta = typeof current.props.eta === 'number' ? ` \u00b7 ${uiEta(current.props.eta)}` : '';
			setText(time, `${uiClock(Date.now() - meta.startedAt)}${eta}`);
		} else {
			setText(time, '');
		}
	};

	const draw = () => {
		const state = activityState(current);
		const meta = current.meta ?? {};
		const look = uiStateLook(state);
		const live = look.live && !meta.stalled;
		const terminal = isTerminalUiState(state);
		element.dataset.state = meta.stalled ? 'stalled' : state;
		element.classList.toggle('live', live);
		setTone(element, meta.stalled ? 'neutral' : look.tone);

		// The agent's own icon while the work goes on; how it ended once it has.
		const custom = uiIcon(current.props.icon);
		const icon = meta.stalled ? Codicon.debugPause : live || state === 'queued' ? custom ?? look.icon : state === 'completed' ? Codicon.check : look.icon;
		const key = `${icon.id}:${live}`;
		if (key !== markKey) {
			markKey = key;
			mark.replaceChildren(renderIcon(icon));
			mark.classList.toggle('spinner', live && !custom);
			mark.classList.toggle('pulse', live && !!custom);
		}
		// Finishing draws the mark in once.
		if (terminal && !wasTerminal) {
			mark.classList.remove('settle');
			void mark.offsetWidth;
			mark.classList.add('settle');
		}
		wasTerminal = terminal;

		setText(title, current.props.title);
		title.classList.toggle('volt-ui-shimmer', live);
		const word = meta.requested === 'cancel' ? localize('voltUi.cancelling', "Cancelling")
			: meta.requested ? localize('voltUi.asked', "Asked the agent")
				: meta.stalled ? localize('voltUi.stalled', "Stopped before finishing")
					: live || state === 'completed' ? '' : look.label;
		setText(note, [word, terminal ? '' : current.props.note].filter(Boolean).join(' \u00b7 '));
		setText(summary, terminal ? current.props.summary ?? (state === 'failed' ? current.props.note : '') : '');

		const percent = typeof current.props.percent === 'number' ? current.props.percent : undefined;
		const showBar = percent !== undefined && !terminal;
		bar.classList.toggle('shown', showBar);
		fill.style.width = `${showBar ? percent : state === 'completed' ? 100 : 0}%`;

		const stepViews = stepRowsOf(current, live);
		const lines = current.props.lines as readonly string[] | undefined ?? [];
		const hasDetails = stepViews.length > 0 || lines.length > 0;
		if (stepViews.length) {
			stepRows ??= store.add(createStepRows(stepHost, host, localize('voltUi.stagesOf', "Stages of {0}", String(current.props.title))));
			stepRows.set(stepViews);
		}
		stepHost.style.display = stepViews.length ? '' : 'none';
		if (lines.length && !logRows) {
			logRows = store.add(createLogRows(logHost, host, 8, localize('voltUi.outputOf', "Output of {0}", String(current.props.title))));
			logRows.set(logLinesOf(current));
		}
		logHost.style.display = lines.length ? '' : 'none';

		// Open while it works, folded once it is over unless it failed; the user's own choice wins.
		const folded = host.folded(current.id) ?? (typeof current.props.expanded === 'boolean' ? !current.props.expanded : !(hasDetails && (live || state === 'failed' || !!meta.stalled || state === 'paused')));
		const open = hasDetails && !folded;
		element.classList.toggle('open', open);
		element.classList.toggle('has-details', hasDetails);
		details.inert = !open;
		if (hasDetails) {
			head.setAttribute('aria-expanded', String(open));
		} else {
			head.removeAttribute('aria-expanded');
		}
		head.setAttribute('aria-label', `${current.props.title}, ${meta.stalled ? localize('voltUi.stalled', "Stopped before finishing") : look.label}`);

		const want = [
			meta.stalled && !meta.requested ? 'continue' : '',
			current.props.cancellable && !terminal && meta.requested !== 'cancel' ? 'cancel' : '',
			current.props.retryable && (state === 'failed' || state === 'cancelled') && !meta.requested ? 'retry' : '',
		].filter(Boolean).join(',');
		if (want !== buttonKey) {
			buttonKey = want;
			buttons.clear();
			actions.replaceChildren();
			for (const event of want ? want.split(',') : []) {
				const button = buttons.add(createVoltButton(actions, 'ghost'));
				button.element.classList.add('volt-ui-activity-action');
				button.label = event === 'cancel' ? localize('voltUi.cancel', "Cancel") : event === 'retry' ? localize('voltUi.retry', "Retry") : localize('voltUi.continue', "Continue");
				buttons.add(button.onDidClick(e => {
					e?.stopPropagation();
					ask(event);
				}));
			}
		}

		ticking.clear();
		clock();
		if (live && meta.startedAt !== undefined) {
			ticking.add(host.onTick(clock));
		}
	};

	const toggle = () => {
		if (!element.classList.contains('has-details')) {
			return;
		}
		host.setFolded(current.id, element.classList.contains('open'));
		draw();
	};
	store.add(addDisposableListener(head, EventType.CLICK, e => {
		if (!(e.target as HTMLElement).closest('.volt-ui-activity-actions')) {
			toggle();
		}
	}));
	store.add(addDisposableListener(head, EventType.KEY_DOWN, e => {
		if ((e.key === 'Enter' || e.key === ' ') && e.target === head) {
			e.preventDefault();
			toggle();
		}
	}));
	draw();
	return {
		element,
		childHost: children,
		update: next => {
			const lines = (next.props.lines as readonly string[] | undefined)?.length ?? 0;
			const redrawLog = !!logRows && logRows.length !== lines;
			current = next;
			draw();
			if (redrawLog) {
				logRows!.set(logLinesOf(next));
			}
		},
		appended: (next, added) => {
			current = next;
			const lines = next.props.lines as readonly string[] | undefined ?? [];
			if (!logRows) {
				draw();
				return;
			}
			if (logRows.length + added === lines.length) {
				logRows.push(logLinesOf(next, lines.length - added));
			} else {
				logRows.set(logLinesOf(next));
			}
		},
		childrenChanged: next => {
			current = next;
			children.style.display = next.children?.length ? '' : 'none';
		},
		dispose: () => store.dispose(),
	};
};

//#endregion

//#region Data and analysis

const stat: UiViewFactory = node => {
	const element = $('.volt-ui-stat');
	const label = append(element, $('.volt-ui-stat-label'));
	const iconEl = append(label, $('span.volt-ui-stat-icon'));
	const labelText = append(label, $('span'));
	const line = append(element, $('.volt-ui-stat-line'));
	const value = append(line, $('span.volt-ui-stat-value'));
	const unit = append(line, $('span.volt-ui-stat-unit'));
	const delta = append(line, $('span.volt-ui-stat-delta'));
	const detail = append(element, $('.volt-ui-stat-detail'));
	const update = (next: IUiNode) => {
		setTone(element, next.props.tone);
		setIcon(iconEl, uiIcon(next.props.icon));
		setText(labelText, next.props.label);
		setText(value, next.props.value);
		setText(unit, next.props.unit);
		setText(delta, next.props.delta);
		delta.classList.toggle('down', typeof next.props.delta === 'string' && /^\s*[-\u2212]/.test(next.props.delta));
		setText(detail, next.props.detail);
		element.setAttribute('aria-label', `${next.props.label}: ${next.props.value}${next.props.unit ? ` ${next.props.unit}` : ''}`);
	};
	update(node);
	return plain(element, update);
};

const CHART_SLOTS = ['blue', 'purple', 'green', 'orange', 'yellow', 'red'];

function grouped(value: number): string {
	return Math.abs(value) >= 100 || Number.isInteger(value) ? Math.round(value).toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

interface ISegment { label: string; value: number; display?: string; tone?: string }

const breakdown: UiViewFactory = node => {
	const element = $('.volt-ui-breakdown');
	const head = append(element, $('.volt-ui-breakdown-head'));
	const title = append(head, $('span.volt-ui-breakdown-title'));
	const total = append(head, $('span.volt-ui-breakdown-total'));
	const bar = append(element, $('.volt-ui-breakdown-bar'));
	bar.setAttribute('role', 'img');
	const legend = append(element, $('.volt-ui-breakdown-legend'));
	const update = (next: IUiNode) => {
		const segments = next.props.segments as readonly ISegment[];
		const unit = typeof next.props.unit === 'string' ? next.props.unit : '';
		const sum = segments.reduce((all, segment) => all + segment.value, 0);
		const whole = typeof next.props.total === 'number' && next.props.total > sum ? next.props.total : sum;
		const rest = whole - sum;
		const say = (value: number, display?: string) => display ?? `${grouped(value)}${unit ? ` ${unit}` : ''}`;
		setText(title, next.props.title);
		setText(total, whole > 0 ? (rest > 0 ? localize('voltUi.breakdown.of', "{0} of {1}", say(sum), say(whole)) : say(whole)) : '');
		head.style.display = next.props.title || whole > 0 ? '' : 'none';
		const parts = segments.map((segment, index) => ({ ...segment, slot: segment.tone ? '' : CHART_SLOTS[index % CHART_SLOTS.length] }));
		// The bar keeps its segments and only moves their widths, so a changing count glides.
		while (bar.childElementCount > parts.length + 1) {
			bar.lastElementChild!.remove();
		}
		while (bar.childElementCount < parts.length + 1) {
			append(bar, $('i'));
		}
		const cells = Array.from(bar.children) as HTMLElement[];
		parts.forEach((part, index) => {
			const cell = cells[index];
			cell.className = part.tone ? `tone-${part.tone}` : '';
			cell.style.setProperty('--volt-ui-seg', part.slot ? `var(--vscode-charts-${part.slot})` : '');
			cell.style.flexGrow = String(whole > 0 ? part.value / whole : 0);
			cell.classList.toggle('none', !part.value);
		});
		const last = cells[parts.length];
		last.className = 'rest';
		last.style.flexGrow = String(whole > 0 ? rest / whole : sum ? 0 : 1);
		last.classList.toggle('none', rest <= 0 && sum > 0);
		bar.setAttribute('aria-label', parts.map(part => `${part.label} ${say(part.value, part.display)}`).join(', '));
		legend.replaceChildren();
		for (const part of parts) {
			const item = append(legend, $('.volt-ui-breakdown-item'));
			const dot = append(item, $('i'));
			dot.className = part.tone ? `tone-${part.tone}` : '';
			dot.style.setProperty('--volt-ui-seg', part.slot ? `var(--vscode-charts-${part.slot})` : '');
			append(item, $('span.volt-ui-breakdown-label')).textContent = part.label;
			append(item, $('span.volt-ui-breakdown-value')).textContent = say(part.value, part.display);
		}
		if (rest > 0 && typeof next.props.rest === 'string') {
			const item = append(legend, $('.volt-ui-breakdown-item'));
			append(item, $('i.rest'));
			append(item, $('span.volt-ui-breakdown-label')).textContent = next.props.rest;
			append(item, $('span.volt-ui-breakdown-value')).textContent = say(rest);
		}
	};
	update(node);
	return plain(element, update);
};

const chart: UiViewFactory = (node, host) => {
	const element = $('.volt-ui-chart');
	let drawn = '';
	const update = (next: IUiNode) => {
		const spec = JSON.stringify(next.props.spec);
		if (spec === drawn) {
			return;
		}
		drawn = spec;
		element.replaceChildren();
		// The chart engine checks the spec itself and draws its own message for one it cannot read.
		mountChart(append(element, $('.volt-ui-chart-host')), `ui:${host.chatId}:${host.surface().id}:${next.id}:${spec.length}:${hash(spec)}`, next.props.spec, host.context(), false);
	};
	update(node);
	return plain(element, update);
};

function hash(text: string): number {
	let h = 0;
	for (let i = 0; i < text.length; i++) {
		h = (h * 31 + text.charCodeAt(i)) | 0;
	}
	return h;
}

interface IColumn { key: string; label: string; align?: string; format?: string; width?: number }
interface IRowAction { id: string; label: string; variant?: 'primary' | 'secondary' | 'ghost' | 'danger' }

export function formatUiCell(value: unknown, format: string | undefined): string {
	if (value === undefined || value === null || value === '') {
		return '';
	}
	const n = typeof value === 'number' ? value : Number(value);
	if (format && format !== 'text' && format !== 'code' && Number.isFinite(n) && (typeof value === 'number' || /^\s*-?[\d.]+\s*$/.test(String(value)))) {
		switch (format) {
			case 'bytes': {
				const units = ['B', 'KB', 'MB', 'GB', 'TB'];
				let size = Math.abs(n);
				let unit = 0;
				while (size >= 1024 && unit < units.length - 1) {
					size /= 1024;
					unit++;
				}
				return `${n < 0 ? '-' : ''}${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
			}
			case 'number': return grouped(n);
			case 'percent': return `${grouped(n)}%`;
			case 'duration': return n < 1000 ? `${Math.round(n)} ms` : uiDuration(n);
		}
	}
	return typeof value === 'boolean' ? (value ? localize('voltUi.yes', "Yes") : localize('voltUi.no', "No")) : String(value);
}

const TABLE_ROW_HEIGHT = 28;
const ACTION_WIDTH = 78;

interface ITableRow { readonly index: number; readonly values: Readonly<Record<string, unknown>> }
interface ITableTemplate { readonly row: HTMLElement; readonly store: DisposableStore }

const table: UiViewFactory = (node, host) => {
	const store = new DisposableStore();
	const element = $('.volt-ui-table');
	const head = append(element, $('.volt-ui-table-head'));
	head.setAttribute('aria-hidden', 'true');
	const empty = append(element, $('.volt-ui-empty'));
	empty.textContent = localize('voltUi.noRows', "Nothing to show");
	const rowsStore = store.add(new DisposableStore());
	let rows: IUiRows<ITableRow> | undefined;
	let current = node;
	let layoutKey = '';

	const columnsOf = (next: IUiNode) => next.props.columns as readonly IColumn[];
	const actionsOf = (next: IUiNode) => next.props.actions as readonly IRowAction[] | undefined ?? [];
	const template = (next: IUiNode) => `${columnsOf(next).map(column => `minmax(0, ${column.width ?? 1}fr)`).join(' ')}${actionsOf(next).length ? ` ${actionsOf(next).length * ACTION_WIDTH}px` : ''}`;

	const build = (next: IUiNode) => {
		rowsStore.clear();
		const shown = typeof next.props.shown === 'number' ? Math.round(next.props.shown) : 8;
		rows = rowsStore.add(createUiRows<ITableRow, ITableTemplate>(element, host, {
			name: 'table',
			ariaLabel: localize('voltUi.table', "Table"),
			rowAria: item => columnsOf(current).map(column => `${column.label}: ${formatUiCell(item.values[column.key], column.format)}`).join(', '),
			rowId: item => String(item.values.id ?? item.index),
			rowHeight: () => TABLE_ROW_HEIGHT,
			maxHeight: shown * TABLE_ROW_HEIGHT,
			renderTemplate: container => ({ row: append(container, $('.volt-ui-table-row')), store: rowsStore.add(new DisposableStore()) }),
			renderRow: (item, _index, tpl) => {
				tpl.store.clear();
				tpl.row.replaceChildren();
				tpl.row.style.gridTemplateColumns = template(current);
				for (const column of columnsOf(current)) {
					const cell = append(tpl.row, $('span.volt-ui-table-cell'));
					cell.textContent = formatUiCell(item.values[column.key], column.format);
					cell.classList.toggle('right', column.align === 'right');
					cell.classList.toggle('mono', column.format === 'code');
					cell.classList.toggle('num', !!column.format && column.format !== 'text' && column.format !== 'code');
				}
				if (actionsOf(current).length) {
					const cell = append(tpl.row, $('span.volt-ui-table-actions'));
					for (const action of actionsOf(current)) {
						const button = tpl.store.add(createVoltButton(cell, action.variant ?? 'ghost'));
						button.element.classList.add('volt-ui-row-button');
						button.label = action.label;
						tpl.store.add(button.onDidClick(e => {
							e?.stopPropagation();
							showUiRefusal(element, host.act(current.id, 'action', { row: item.index, action: action.id }));
						}));
					}
				}
			},
		}));
	};

	const update = (next: IUiNode) => {
		current = next;
		const key = `${template(next)}|${next.props.shown}|${JSON.stringify(next.props.columns)}|${JSON.stringify(next.props.actions ?? [])}`;
		if (key !== layoutKey) {
			layoutKey = key;
			head.replaceChildren();
			head.style.gridTemplateColumns = template(next);
			for (const column of columnsOf(next)) {
				const cell = append(head, $('span.volt-ui-table-cell'));
				cell.textContent = column.label;
				cell.classList.toggle('right', column.align === 'right');
			}
			if (actionsOf(next).length) {
				append(head, $('span'));
			}
			build(next);
		}
		const data = (next.props.rows as readonly Record<string, unknown>[]).map((values, index) => ({ index, values }));
		empty.style.display = data.length ? 'none' : '';
		rows!.set(data);
	};
	update(node);
	return plain(element, update, store);
};

interface ICompareItem { label: string; before: string; after: string; delta?: string; tone?: string }

const compare: UiViewFactory = node => {
	const element = $('.volt-ui-compare');
	element.setAttribute('role', 'table');
	const update = (next: IUiNode) => {
		element.replaceChildren();
		const header = append(element, $('.volt-ui-compare-row.head'));
		header.setAttribute('role', 'row');
		append(header, $('span'));
		append(header, $('span')).textContent = String(next.props.before_label ?? localize('voltUi.before', "Before"));
		append(header, $('span'));
		append(header, $('span')).textContent = String(next.props.after_label ?? localize('voltUi.after', "After"));
		append(header, $('span'));
		for (const item of next.props.items as readonly ICompareItem[]) {
			const line = append(element, $('.volt-ui-compare-row'));
			line.setAttribute('role', 'row');
			append(line, $('span.volt-ui-compare-label')).textContent = item.label;
			append(line, $('span.volt-ui-compare-before')).textContent = item.before;
			append(line, $('span.volt-ui-compare-arrow')).appendChild(renderIcon(Codicon.arrowRight));
			append(line, $('span.volt-ui-compare-after')).textContent = item.after;
			const delta = append(line, $('span.volt-ui-compare-delta'));
			setTone(delta, item.tone);
			// Kept even when empty: every row has the same five cells.
			delta.textContent = item.delta ?? '';
		}
	};
	update(node);
	return plain(element, update);
};

//#endregion

export const UI_BASIC_VIEWS: Readonly<Record<string, UiViewFactory>> = {
	stack, row, grid, section, divider,
	text, badge, keyvalue, callout, code,
	activity, progress, steps, status, log,
	stat, breakdown, chart, table, compare,
};
