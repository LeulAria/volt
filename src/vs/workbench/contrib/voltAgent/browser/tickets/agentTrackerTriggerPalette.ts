/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTrackerConnectPalette.css';
import { $, addDisposableListener, append, clearNode, EventHelper } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem, IQuickWidget } from '../../../../../platform/quickinput/common/quickInput.js';
import { VOLT_TICKET_PROVIDERS, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { VOLT_TRACKER_CAPABILITIES, VOLT_TRACKER_SHAPES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { trackerName } from '../../common/agentTrackerConnectForm.js';
import {
	ITrackerTrigger, readTrackerTrigger, TRACKER_TRIGGER_INTERVALS, TRACKER_TRIGGERS_SETTING, trackerTriggerFilterSummary, trackerTriggerIntervalLabel, trackerTriggerSummary, TrackerTriggerAssignee,
	TrackerTriggerStart,
} from '../../common/agentTrackerTriggers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { trackerLogo } from './agentTrackerIcons.js';
import { IAgentTrackerService } from './agentTrackers.js';
import { CONFIGURE_TRACKER_TRIGGER_COMMAND_ID, IAgentTrackerTriggerService } from './agentTrackerTriggers.js';

/** A form's draft: the names typed as text, turned into lists when it is saved. */
interface IDraft {
	pollInterval: number;
	assignee: TrackerTriggerAssignee;
	labels: string;
	priorities: string;
	types: string;
	text: string;
	start: TrackerTriggerStart;
	maxRunning: number;
	startExisting: boolean;
	project: string;
}

/**
 * One tracker's trigger, in the Command Palette's window like the form that connects a tracker:
 * what to take (the filter), how often to ask, and what to do with a match. Saving writes the
 * `volt.tickets.triggers` setting; the same form turns the trigger on and off.
 */
export class TrackerTriggerPalette extends Disposable {

	private readonly widget: IQuickWidget;
	private readonly root = $('.volt-tracker-palette.form.trigger');
	private readonly head = append(this.root, $('.volt-tracker-palette-head'));
	private readonly body = append(this.root, $('.volt-tracker-palette-body'));
	private readonly foot = append(this.root, $('.volt-tracker-palette-foot'));
	private readonly viewStore = this._register(new DisposableStore());
	private readonly draft: IDraft;
	private enabled: boolean;
	private subtitle: HTMLElement | undefined;
	private status: HTMLElement | undefined;
	private first: HTMLElement | undefined;
	private saveProblem: string | undefined;

	constructor(
		private readonly provider: VoltTicketProvider,
		@IAgentTrackerTriggerService private readonly triggers: IAgentTrackerTriggerService,
		@IQuickInputService quickInputService: IQuickInputService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IPreferencesService private readonly preferencesService: IPreferencesService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
	) {
		super();
		const trigger = triggers.triggers[provider];
		this.enabled = trigger.enabled;
		this.draft = {
			pollInterval: trigger.pollInterval,
			assignee: trigger.filter.assignee,
			labels: trigger.filter.labels.join(', '),
			priorities: trigger.filter.priorities.join(', '),
			types: trigger.filter.types.join(', '),
			text: trigger.filter.text,
			start: trigger.start,
			maxRunning: trigger.maxRunning,
			startExisting: trigger.startExisting,
			project: trigger.project ?? '',
		};

		// Escape leaves from anywhere in here. Caught on the way down: a focused button would only blur on it.
		this._register(addDisposableListener(this.root, 'keydown', e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this.widget.hide();
			} else if (e.key === 'Enter' && !e.isComposing && (e.target as HTMLElement).tagName === 'INPUT') {
				EventHelper.stop(e, true);
				void this.save(true);
			}
		}, true));
		this._register(addDisposableListener(this.root, 'mousedown', e => {
			if (!(e.target as HTMLElement).closest('input, a, button, .monaco-button, .volt-tracker-palette-field')) {
				e.preventDefault();
			}
		}));

		this.widget = this._register(quickInputService.createQuickWidget());
		this.widget.widget = this.root;
		// A menu of this form takes the focus for a moment: the form stays.
		this.widget.ignoreFocusOut = true;
		this._register(this.widget.onDidHide(() => this.dispose()));
		this._register(triggers.onDidChange(() => this.paintStatus()));
	}

	open(): void {
		this.widget.show();
		this.render();
		this.first?.focus();
	}

	/** The trigger the form holds now. */
	private trigger(enabled: boolean): ITrackerTrigger {
		const { draft } = this;
		return readTrackerTrigger({
			enabled,
			pollInterval: draft.pollInterval,
			filter: { assignee: draft.assignee, labels: draft.labels, priorities: draft.priorities, types: draft.types, text: draft.text },
			start: draft.start,
			maxRunning: draft.maxRunning,
			startExisting: draft.startExisting,
			project: draft.project,
		});
	}

	private button(parent: HTMLElement, kind: VoltButtonKind, label: string, run: () => void): Button {
		const button = this.viewStore.add(createVoltButton(parent, kind, { supportIcons: true }));
		button.label = label;
		this.viewStore.add(button.onDidClick(run));
		return button;
	}

	private row(label: string): HTMLElement {
		const row = append(this.body, $('.volt-tracker-palette-field'));
		append(row, $('.volt-tracker-palette-label')).textContent = label;
		return append(row, $('.volt-tracker-palette-value'));
	}

	/** A row whose value is one of a few choices. */
	private choice<T extends string>(label: string, value: T, options: readonly { readonly id: T; readonly label: string; readonly description?: string }[], onChange: (value: T) => void, hint?: string): void {
		const host = this.row(label);
		const dropdown = createVoltDropdown(host, this.contextViewService, {
			ariaLabel: label,
			value,
			align: 'left',
			options,
			onChange: id => {
				onChange(id);
				this.paintSubtitle();
			},
		}, this.viewStore);
		this.first ??= dropdown.element;
		if (hint) {
			append(host, $('.volt-tracker-palette-hint')).textContent = hint;
		}
	}

	/** A row whose value is typed. */
	private text(label: string, key: 'labels' | 'priorities' | 'types' | 'text', placeholder: string, hint: string): void {
		const host = this.row(label);
		const line = append(host, $('.volt-tracker-palette-input'));
		const input = append(line, $('input')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.placeholder = placeholder;
		input.value = this.draft[key];
		input.setAttribute('aria-label', label);
		append(host, $('.volt-tracker-palette-hint')).textContent = hint;
		this.viewStore.add(addDisposableListener(input, 'input', () => {
			this.draft[key] = input.value;
			this.paintSubtitle();
		}));
		this.viewStore.add(addDisposableListener(host.parentElement!, 'mousedown', e => {
			if (!(e.target as HTMLElement).closest('input')) {
				e.preventDefault();
				input.focus();
			}
		}));
	}

	private render(): void {
		const { provider, draft } = this;
		const name = trackerName(provider);
		const shape = VOLT_TRACKER_SHAPES[provider];
		const issues = shape.issue.plural.toLowerCase();
		this.viewStore.clear();
		this.first = undefined;
		clearNode(this.head);
		clearNode(this.body);
		clearNode(this.foot);

		append(this.head, $('span.volt-tracker-palette-logo')).appendChild(trackerLogo(provider, 20));
		append(this.head, $('span.volt-tracker-palette-title')).textContent = localize('voltTriggers.form.title', "{0} Trigger", name);
		this.subtitle = append(this.head, $('span.volt-tracker-palette-subtitle'));
		const close = append(this.head, $('button.volt-tracker-palette-icon-button')) as HTMLButtonElement;
		close.type = 'button';
		close.appendChild(renderIcon(Codicon.close));
		close.setAttribute('aria-label', localize('voltTriggers.form.close', "Close"));
		setAgentTooltip(close, localize('voltTriggers.form.close', "Close"));
		this.viewStore.add(addDisposableListener(close, 'click', () => this.widget.hide()));

		this.choice(localize('voltTriggers.form.every', "Ask {0} every", name), String(draft.pollInterval),
			[...new Set([...TRACKER_TRIGGER_INTERVALS, draft.pollInterval])].sort((a, b) => a - b).map(seconds => ({ id: String(seconds), label: trackerTriggerIntervalLabel(seconds) })),
			id => draft.pollInterval = Number(id),
			localize('voltTriggers.form.everyHint', "Volt asks only while it is open."));

		this.choice<TrackerTriggerAssignee>(localize('voltTriggers.form.assignee', "Take {0}", issues), draft.assignee, [
			{ id: 'me', label: localize('voltTriggers.form.assignee.me', "Assigned to me") },
			{ id: 'unassigned', label: localize('voltTriggers.form.assignee.unassigned', "Assigned to nobody") },
			{ id: 'anyone', label: localize('voltTriggers.form.assignee.anyone', "Whoever they are assigned to") },
		], id => draft.assignee = id);

		if (VOLT_TRACKER_CAPABILITIES[provider].supportsLabels) {
			this.text(localize('voltTriggers.form.labels', "With the labels"), 'labels', 'agent',
				localize('voltTriggers.form.labelsHint', "Separate several with commas: every one must be on the issue. Labelling an issue in {0} is then how you hand it to an agent.", name));
		}
		if (VOLT_TRACKER_CAPABILITIES[provider].supportsPriorities) {
			this.text(localize('voltTriggers.form.priorities', "With the priority"), 'priorities', localize('voltTriggers.form.prioritiesPlaceholder', "Any"),
				localize('voltTriggers.form.prioritiesHint', "By its name in {0}, such as Urgent, High. Several are separated with commas: any one of them.", name));
		}
		this.text(localize('voltTriggers.form.types', "Of the type"), 'types', localize('voltTriggers.form.typesPlaceholder', "Any"),
			localize('voltTriggers.form.typesHint', "By name, such as Bug."));
		this.text(localize('voltTriggers.form.text', "Title has"), 'text', localize('voltTriggers.form.textPlaceholder', "Any title"),
			localize('voltTriggers.form.textHint', "Words that must all be in the title."));

		this.choice<TrackerTriggerStart>(localize('voltTriggers.form.start', "When one matches"), draft.start, [
			{ id: 'run', label: localize('voltTriggers.form.start.run', "Start the agent"), description: localize('voltTriggers.form.start.runDesc', "A chat is made in the issue's project and begins work at once") },
			{ id: 'draft', label: localize('voltTriggers.form.start.draft', "Draft the chat"), description: localize('voltTriggers.form.start.draftDesc', "The task waits in the chat's composer until you send it") },
		], id => draft.start = id);

		this.choice(localize('voltTriggers.form.max', "At the same time"), String(draft.maxRunning),
			[1, 2, 3, 5, 10].concat([1, 2, 3, 5, 10].includes(draft.maxRunning) ? [] : [draft.maxRunning]).sort((a, b) => a - b)
				.map(count => ({ id: String(count), label: count === 1 ? localize('voltTriggers.form.max.one', "1 agent") : localize('voltTriggers.form.max.many', "{0} agents", count) })),
			id => draft.maxRunning = Number(id),
			localize('voltTriggers.form.maxHint', "More matches wait until one of them finishes."));

		this.choice(localize('voltTriggers.form.existing', "{0} that match now", shape.issue.plural), draft.startExisting ? 'start' : 'skip', [
			{ id: 'skip', label: localize('voltTriggers.form.existing.skip', "Leave them"), description: localize('voltTriggers.form.existing.skipDesc', "Only issues that come to match after the trigger is on are started") },
			{ id: 'start', label: localize('voltTriggers.form.existing.start', "Start on them too"), description: localize('voltTriggers.form.existing.startDesc', "The backlog that matches is worked through, a few at a time") },
		], id => draft.startExisting = id === 'start');

		const projects = this.sessionContext.projects.filter(project => !project.scratch);
		this.choice(localize('voltTriggers.form.project', "Work in"), draft.project, [
			{ id: '', label: localize('voltTriggers.form.project.auto', "The issue's own project"), description: localize('voltTriggers.form.project.autoDesc', "Its repository, or the project Volt remembers for its {0}", shape.container.singular.toLowerCase()) },
			...projects.map(project => ({ id: project.root.fsPath, label: project.displayName })),
			...(draft.project && !projects.some(project => project.root.fsPath === draft.project) ? [{ id: draft.project, label: localize('voltTriggers.form.project.closed', "A project that is not open now") }] : []),
		], id => draft.project = id);

		this.status = append(this.foot, $('.volt-tracker-palette-keychain'));
		const buttons = append(this.foot, $('.volt-tracker-palette-buttons'));
		this.button(buttons, 'ghost', localize('voltTriggers.form.json', "Edit in settings.json"), () => {
			this.widget.hide();
			// Shown, not edited: placing the cursor for an edit adds a line, and a file with unsaved changes cannot be written by the form.
			void this.preferencesService.openUserSettings({ jsonEditor: true, revealSetting: { key: TRACKER_TRIGGERS_SETTING } });
		});
		if (this.enabled) {
			this.button(buttons, 'secondary', localize('voltTriggers.form.off', "Turn Off"), () => void this.save(false));
			this.button(buttons, 'primary', localize('voltTriggers.form.save', "Save"), () => void this.save(true));
		} else {
			this.button(buttons, 'primary', localize('voltTriggers.form.on', "Turn On"), () => void this.save(true));
		}
		this.paintSubtitle();
		this.paintStatus();
	}

	private paintSubtitle(): void {
		if (this.subtitle) {
			this.subtitle.textContent = trackerTriggerFilterSummary(this.trigger(this.enabled).filter);
		}
	}

	/** The bottom line: off, or when the tracker was last asked and what came of it. */
	private paintStatus(): void {
		if (!this.status || this._store.isDisposed) {
			return;
		}
		const status = this.triggers.status(this.provider);
		const text = this.saveProblem ? localize('voltTriggers.form.notSaved', "Not saved: {0}", this.saveProblem)
			: !this.enabled ? localize('voltTriggers.form.statusOff', "Off: nothing is asked or started")
				: status.problem ? status.problem
					: status.polling ? localize('voltTriggers.form.statusPolling', "Asking {0} now", trackerName(this.provider))
						: status.polledAt ? localize('voltTriggers.form.statusPolled', "Asked {0}: {1} match, {2} running, {3} waiting", fromNow(status.polledAt, true), status.matched, status.running, status.waiting)
							: localize('voltTriggers.form.statusOn', "On: not asked yet");
		clearNode(this.status);
		this.status.appendChild(renderIcon(this.saveProblem ? Codicon.error : !this.enabled ? Codicon.circleSlash : status.problem ? Codicon.warning : Codicon.pulse));
		append(this.status, $('span')).textContent = text;
		setAgentTooltip(this.status, text);
	}

	private async save(enabled: boolean): Promise<void> {
		try {
			await this.triggers.update(this.provider, this.trigger(enabled));
		} catch (err) {
			// Settings that cannot be written (settings.json has unsaved changes, or is not valid) say why.
			this.saveProblem = err instanceof Error ? err.message : String(err);
			this.paintStatus();
			return;
		}
		if (!this._store.isDisposed) {
			this.widget.hide();
		}
	}
}

interface ITriggerPick extends IQuickPickItem {
	readonly provider: VoltTicketProvider;
}

/**
 * Opens a tracker's trigger form: the tracker named, the only one connected, or the one picked
 * from the connected trackers.
 */
export async function configureTrackerTrigger(accessor: ServicesAccessor, provider?: VoltTicketProvider): Promise<void> {
	const instantiationService = accessor.get(IInstantiationService);
	const trackers = accessor.get(IAgentTrackerService);
	const triggers = accessor.get(IAgentTrackerTriggerService);
	const quickInput = accessor.get(IQuickInputService);
	const notifications = accessor.get(INotificationService);
	let chosen = provider && VOLT_TICKET_PROVIDERS.includes(provider) ? provider : undefined;
	if (!chosen) {
		await trackers.whenReady;
		const connected = VOLT_TICKET_PROVIDERS.filter(candidate => trackers.connections.some(connection => connection.provider === candidate));
		if (!connected.length) {
			notifications.info(localize('voltTriggers.noTracker', "Connect a tracker first: a trigger asks a connected tracker for its issues."));
			return;
		}
		chosen = connected.length === 1 ? connected[0] : (await quickInput.pick<ITriggerPick>(connected.map(candidate => {
			const trigger = triggers.triggers[candidate];
			return { provider: candidate, label: trackerName(candidate), description: trigger.enabled ? trackerTriggerSummary(trigger) : localize('voltTriggers.off', "Off") };
		}), { title: localize('voltTriggers.pickTitle', "Configure Tracker Trigger"), placeHolder: localize('voltTriggers.pickPlaceholder', "Which tracker's trigger?") }))?.provider;
	}
	if (chosen) {
		instantiationService.createInstance(TrackerTriggerPalette, chosen).open();
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: CONFIGURE_TRACKER_TRIGGER_COMMAND_ID, visibility: 'internal', title: localize2('voltTriggers.configureCommand', "Configure Tracker Trigger"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.zap });
	}
	override run(accessor: ServicesAccessor, provider?: unknown): Promise<void> {
		return configureTrackerTrigger(accessor, typeof provider === 'string' ? provider as VoltTicketProvider : undefined);
	}
});
