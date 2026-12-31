/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { VOLT_TICKET_PROVIDER_LABELS, VoltTicketProvider, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerContainerMeta, IVoltTrackerIssueDetail, IVoltTrackerLabel, IVoltTrackerPriority, IVoltTrackerUser, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { IParsedIssueLine, parseIssueLine, rankedPriorities } from '../../common/agentIssueLine.js';
import { avatarHue, drawGlyph, drawPriority, initials } from './agentFleetIssueModel.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { IAgentTrackerService } from './agentTrackers.js';

/**
 * New issue, in two steps beside a live preview of the card it makes. Step one asks for the title in
 * one line and reads `p1`-`p4`, `#label` and `@person` out of it as you type; Enter goes on to the
 * details (where, description, assignees, labels, priority, start an agent), Cmd+Enter creates it at
 * once. The preview on the left shows the issue as it will be.
 */

const LAST_CONTAINER_KEY = 'volt.fleet.issues.lastContainer';
const START_KEY = 'volt.fleet.issues.startOnCreate';
/** People and labels shown as chips before the rest go behind "More". */
const CHIP_LIMIT = 14;

interface IWhere {
	readonly id: string;
	readonly connectionId: string;
	readonly containerId: string;
	readonly provider: VoltTicketProvider;
	readonly name: string;
}

interface IDraft {
	description: string;
	priorityId?: string;
	assigneeIds: string[];
	labelIds: string[];
	startAgent: boolean;
}

export interface IFleetIssueCreated {
	readonly issue: IVoltTrackerIssueDetail;
	readonly startAgent: boolean;
	/** The tracker can delete what was just made, so the toast can offer Undo. */
	readonly canDelete: boolean;
}

function face(name: string): HTMLElement {
	const el = $('span.volt-fleet-avatar');
	el.textContent = initials(name);
	el.style.setProperty('--volt-avatar-hue', String(avatarHue(name)));
	return el;
}

function labelDot(color: string | undefined): HTMLElement {
	const dot = $('span.volt-fleet-label-dot');
	if (color && /^#?[0-9a-f]{6}$/i.test(color)) {
		dot.style.setProperty('--volt-label-color', color.startsWith('#') ? color : `#${color}`);
	}
	return dot;
}

export class AgentFleetIssueComposer extends Disposable {

	readonly element: HTMLElement;
	private readonly box: HTMLElement;
	private readonly previewCard: HTMLElement;
	private readonly side: HTMLElement;
	private readonly stepStore = this._register(new DisposableStore());
	private readonly places = new Map<string, IWhere>();
	private chosen: string | undefined;
	private step: 1 | 2 = 1;
	private line = '';
	/** Step two's title, edited there as plain text (what the line asked for is already in the fields). */
	private title: string | undefined;
	private readonly draft: IDraft;
	/** Fields picked by hand in step two win over what the line says. */
	private touched = { priority: false, assignees: false, labels: false };
	private busy = false;
	/** Continue or Create Issue, at the foot of the step shown. */
	private primary: ReturnType<typeof createVoltButton> | undefined;
	/** Where the error of a create goes, and the field a step starts in. */
	private problem: HTMLElement | undefined;
	private focusTarget: HTMLElement | undefined;

	constructor(
		parent: HTMLElement,
		private readonly onCreated: (created: IFleetIssueCreated) => void,
		private readonly onClose: () => void,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.draft = { description: '', assigneeIds: [], labelIds: [], startAgent: this.storage.getBoolean(START_KEY, StorageScope.PROFILE, true) };
		this.element = append(parent, $('.volt-fleet-issue-composer-overlay.two-step-overlay'));
		this._register(toDisposable(() => this.element.remove()));
		this.box = append(this.element, $('.volt-fleet-issue-composer.two-step'));
		this.box.setAttribute('role', 'dialog');
		this.box.setAttribute('aria-modal', 'true');
		this.box.setAttribute('aria-label', localize('voltFleetIssueComposer.aria', "New issue"));
		const preview = append(this.box, $('.preview'));
		this.previewCard = append(preview, $('.preview-card'));
		this.previewCard.setAttribute('aria-hidden', 'true');
		this.side = append(this.box, $('.side'));

		this._register(addDisposableListener(this.element, EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(addDisposableListener(this.element, EventType.MOUSE_DOWN, e => {
			if (e.target === this.element) {
				this.onClose();
			}
		}));
		this.readPlaces();
		this.chosen = this.storage.get(LAST_CONTAINER_KEY, StorageScope.PROFILE);
		this.choose(this.chosen && this.places.has(this.chosen) ? this.chosen : this.places.keys().next().value);
		this.paint();
	}

	focus(): void {
		(this.focusTarget ?? this.primary?.element)?.focus();
	}

	//#region Places and meta

	private readPlaces(): void {
		const add = (connectionId: string, provider: VoltTicketProvider, container: { readonly id: string; readonly name: string; readonly key?: string }) => {
			const id = `${connectionId}|${container.id}`;
			this.places.set(id, { id, connectionId, containerId: container.id, provider, name: container.key && container.key !== container.name && !container.key.includes('/') ? `${container.name} \u00b7 ${container.key}` : container.name });
		};
		for (const connection of this.trackers.connections) {
			if (!VOLT_TRACKER_CAPABILITIES[connection.provider].supportsCreate) {
				continue;
			}
			const pinned = this.trackers.pinned(connection.id);
			for (const container of pinned) {
				add(connection.id, connection.provider, container);
			}
			if (pinned.length) {
				continue;
			}
			void this.trackers.containers(connection.id).then(containers => {
				if (this._store.isDisposed) {
					return;
				}
				const had = this.places.size;
				for (const container of containers.filter(item => !item.archived).slice(0, 40)) {
					add(connection.id, connection.provider, container);
				}
				if (!had && this.places.size) {
					this.choose(this.chosen && this.places.has(this.chosen) ? this.chosen : this.places.keys().next().value);
				}
				this.paint();
			}, () => undefined);
		}
	}

	private get where(): IWhere | undefined {
		return this.chosen ? this.places.get(this.chosen) : undefined;
	}

	private get meta(): IVoltTrackerContainerMeta | undefined {
		const where = this.where;
		return where && this.trackers.knownContainerMeta(where.connectionId, where.containerId);
	}

	private get me(): IVoltTrackerUser | undefined {
		const where = this.where;
		return where && this.trackers.connection(where.connectionId)?.account;
	}

	private choose(id: string | undefined): void {
		if (id === this.chosen && this.meta) {
			return;
		}
		this.chosen = id;
		this.draft.priorityId = undefined;
		this.draft.assigneeIds = [];
		this.draft.labelIds = [];
		this.touched = { priority: false, assignees: false, labels: false };
		const where = this.where;
		if (where && !this.trackers.knownContainerMeta(where.connectionId, where.containerId)) {
			void this.trackers.containerMeta(where.connectionId, where.containerId).then(() => {
				if (!this._store.isDisposed && this.chosen === id) {
					this.paint();
				}
			}, () => undefined);
		}
	}

	//#endregion

	//#region What will be made

	private parsed(): IParsedIssueLine {
		return parseIssueLine(this.line, this.meta, this.me);
	}

	/** The draft as it would be sent: what was picked by hand, else what the line says. */
	private resolved(): { readonly title: string; readonly priority?: IVoltTrackerPriority; readonly assignees: readonly IVoltTrackerUser[]; readonly labels: readonly IVoltTrackerLabel[] } {
		const parsed = this.parsed();
		const meta = this.meta;
		const priority = this.touched.priority ? meta?.priorities.find(item => item.id === this.draft.priorityId) : parsed.priority;
		const assignees = this.touched.assignees ? (meta?.members ?? []).filter(item => this.draft.assigneeIds.includes(item.id)) : parsed.people;
		const labels = this.touched.labels ? (meta?.labels ?? []).filter(item => this.draft.labelIds.includes(item.id)) : parsed.labels;
		const title = this.step === 2 && this.title !== undefined ? this.title.trim() : parsed.title;
		return { title, ...(priority ? { priority } : {}), assignees, labels };
	}

	/** Step two starts from what the line said. */
	private adoptParsed(): void {
		const parsed = this.parsed();
		if (!this.touched.priority) {
			this.draft.priorityId = parsed.priority?.id;
		}
		if (!this.touched.assignees) {
			this.draft.assigneeIds = parsed.people.map(item => item.id);
		}
		if (!this.touched.labels) {
			this.draft.labelIds = parsed.labels.map(item => item.id);
		}
		this.touched = { priority: true, assignees: true, labels: true };
		this.title = parsed.title;
	}

	//#endregion

	//#region Painting

	private paint(): void {
		this.paintPreview();
		this.paintSide();
	}

	private paintPreview(): void {
		const card = this.previewCard;
		clearNode(card);
		const where = this.where;
		const { title, priority, assignees, labels } = this.resolved();
		const head = append(card, $('.where'));
		if (where) {
			head.appendChild(trackerIcon(where.provider));
			append(head, $('span.name')).textContent = where.name;
			append(head, $('span.muted')).textContent = VOLT_TICKET_PROVIDER_LABELS[where.provider];
		} else {
			append(head, $('span.muted')).textContent = localize('voltFleetIssueComposer.noWhere', "Pick where it goes");
		}
		const titleRow = append(card, $('.title-row'));
		drawGlyph(append(titleRow, $('span')), 'backlog');
		const titleEl = append(titleRow, $('span.title'));
		titleEl.textContent = title || localize('voltFleetIssueComposer.yourIssue', "Your issue");
		titleEl.classList.toggle('placeholder', !title);
		if (this.draft.description.trim()) {
			append(card, $('p.description')).textContent = this.draft.description.trim();
		}
		const props = append(card, $('.props'));
		const row = (name: string) => {
			const el = append(props, $('.prop'));
			append(el, $('span.name')).textContent = name;
			return append(el, $('span.value'));
		};
		const assignee = row(localize('voltFleetIssueComposer.assignee', "Assignee"));
		if (assignees.length) {
			const faces = append(assignee, $('span.faces'));
			for (const person of assignees.slice(0, 3)) {
				faces.appendChild(face(person.name));
			}
			append(assignee, $('span')).textContent = assignees[0].name;
			if (assignees.length > 1) {
				append(assignee, $('span.muted')).textContent = `+${assignees.length - 1}`;
			}
		} else {
			assignee.appendChild(renderIcon(Codicon.account));
			append(assignee, $('span.muted')).textContent = localize('voltFleetIssueComposer.nobody', "No assignee");
		}
		const priorityEl = row(localize('voltFleetIssueComposer.priority', "Priority"));
		drawPriority(append(priorityEl, $('span')), priority?.rank, priority?.name);
		const priorityName = append(priorityEl, $('span'));
		priorityName.textContent = priority?.name ?? localize('voltFleetIssueComposer.noPriority', "No priority");
		priorityName.classList.toggle('muted', !priority);
		const labelsEl = row(localize('voltFleetIssueComposer.labels', "Labels"));
		if (labels.length) {
			for (const label of labels.slice(0, 3)) {
				const chip = append(labelsEl, $('span.label-chip'));
				chip.appendChild(labelDot(label.color));
				append(chip, $('span')).textContent = label.name;
			}
			if (labels.length > 3) {
				append(labelsEl, $('span.muted')).textContent = `+${labels.length - 3}`;
			}
		} else {
			labelsEl.appendChild(renderIcon(Codicon.tag));
			append(labelsEl, $('span.muted')).textContent = localize('voltFleetIssueComposer.noLabels', "No labels");
		}
		const agent = row(localize('voltFleetIssueComposer.agent', "Agent"));
		agent.appendChild(renderIcon(this.draft.startAgent ? Codicon.play : Codicon.circleSlash));
		const agentText = append(agent, $('span'));
		agentText.textContent = this.draft.startAgent ? localize('voltFleetIssueComposer.agentStarts', "Starts once it is created") : localize('voltFleetIssueComposer.agentLater', "Not yet");
		agentText.classList.toggle('muted', !this.draft.startAgent);
	}

	private paintSide(): void {
		this.stepStore.clear();
		clearNode(this.side);
		const store = this.stepStore;
		const top = append(this.side, $('.top'));
		if (this.step === 2) {
			const back = append(top, $('button.volt-fleet-issues-icon.back')) as HTMLButtonElement;
			back.type = 'button';
			back.appendChild(renderIcon(Codicon.chevronLeft));
			back.setAttribute('aria-label', localize('voltFleetIssueComposer.back', "Back"));
			setAgentTooltip(back, localize('voltFleetIssueComposer.back', "Back"));
			store.add(addDisposableListener(back, EventType.CLICK, () => this.go(1)));
		}
		const progress = append(top, $('.progress'));
		progress.setAttribute('role', 'progressbar');
		progress.setAttribute('aria-valuemin', '1');
		progress.setAttribute('aria-valuemax', '2');
		progress.setAttribute('aria-valuenow', String(this.step));
		append(progress, $('span.on'));
		append(progress, $(this.step === 2 ? 'span.on' : 'span'));
		append(top, $('span.step')).textContent = `${this.step}/2`;
		const close = append(top, $('button.volt-fleet-issues-icon')) as HTMLButtonElement;
		close.type = 'button';
		close.appendChild(renderIcon(Codicon.close));
		close.setAttribute('aria-label', localize('voltFleetIssueComposer.close', "Close"));
		setAgentTooltip(close, localize('voltFleetIssueComposer.close', "Close"), 'Esc');
		store.add(addDisposableListener(close, EventType.CLICK, () => this.onClose()));

		const body = append(this.side, $('.body'));
		if (this.step === 1) {
			this.paintStepOne(body, store);
		} else {
			this.paintStepTwo(body, store);
		}
		const foot = append(this.side, $('.foot'));
		const problem = append(foot, $('p.problem'));
		problem.setAttribute('role', 'alert');
		this.problem = problem;
		const button = store.add(createVoltButton(foot, 'primary'));
		this.primary = button;
		button.element.classList.add('volt-fleet-issue-composer-create');
		const hasTitle = !!this.resolved().title;
		if (this.step === 1) {
			this.syncContinue();
			store.add(button.onDidClick(() => this.go(2)));
		} else {
			button.label = this.busy ? localize('voltFleetIssueComposer.creating', "Creating\u2026") : localize('voltFleetIssueComposer.create', "Create Issue");
			button.enabled = hasTitle && !!this.where && !this.busy;
			append(button.element, $('span.kbd')).textContent = isMacintosh ? '\u2318\u21b5' : 'Ctrl+\u21b5';
			store.add(button.onDidClick(() => void this.submit(problem)));
		}
	}

	/** Step one's button says what it waits for until the line has a title. */
	private syncContinue(): void {
		const hasTitle = !!this.parsed().title;
		if (this.primary && this.step === 1) {
			this.primary.label = hasTitle ? localize('voltFleetIssueComposer.continue', "Continue") : localize('voltFleetIssueComposer.typeFirst', "Type an issue to continue");
			this.primary.enabled = hasTitle;
		}
	}

	private paintStepOne(body: HTMLElement, store: DisposableStore): void {
		append(body, $('h2')).textContent = localize('voltFleetIssueComposer.what', "What needs doing?");
		append(body, $('p.lead')).textContent = localize('voltFleetIssueComposer.whatHint', "Type it in one line. Priorities p1\u2013p4, #label and @person are read as you type.");
		const field = append(body, $('label.field'));
		append(field, $('span.field-label')).textContent = localize('voltFleetIssueComposer.issue', "Issue");
		const input = append(field, $('input.line')) as HTMLInputElement;
		input.type = 'text';
		input.value = this.line;
		input.placeholder = localize('voltFleetIssueComposer.linePlaceholder', "Fix the login redirect p2 #bug @me");
		input.spellcheck = false;
		this.focusTarget = input;
		const found = append(body, $('.found'));
		const paintFound = () => {
			clearNode(found);
			const parsed = this.parsed();
			const tokens: HTMLElement[] = [];
			if (parsed.priority) {
				const token = $('span.token');
				drawPriority(append(token, $('span')), parsed.priority.rank, parsed.priority.name);
				append(token, $('span')).textContent = parsed.priority.name;
				tokens.push(token);
			}
			for (const label of parsed.labels) {
				const token = $('span.token');
				token.appendChild(labelDot(label.color));
				append(token, $('span')).textContent = label.name;
				tokens.push(token);
			}
			for (const person of parsed.people) {
				const token = $('span.token');
				token.appendChild(face(person.name));
				append(token, $('span')).textContent = person.name;
				tokens.push(token);
			}
			if (tokens.length) {
				append(found, $('span.muted')).textContent = localize('voltFleetIssueComposer.read', "Read");
				found.append(...tokens);
				return;
			}
			append(found, $('span.muted')).textContent = localize('voltFleetIssueComposer.try', "Try");
			for (const hint of ['p1', '#bug', '@me']) {
				append(found, $('code')).textContent = hint;
			}
		};
		paintFound();
		const where = this.where;
		const keys = append(body, $('p.keys'));
		const kbd = (value: string) => { append(keys, $('kbd')).textContent = value; };
		keys.append(localize('voltFleetIssueComposer.press', "Press") + ' ');
		kbd('Enter');
		keys.append(' ' + localize('voltFleetIssueComposer.toDetails', "to add details, or") + ' ');
		kbd(isMacintosh ? '\u2318' : 'Ctrl');
		kbd('Enter');
		keys.append(' ' + (where ? localize('voltFleetIssueComposer.straightIn', "to create it straight away in {0}.", where.name) : localize('voltFleetIssueComposer.straight', "to create it straight away.")));
		store.add(addDisposableListener(input, EventType.INPUT, () => {
			this.line = input.value;
			paintFound();
			this.paintPreview();
			this.syncContinue();
		}));
		getWindow(input).setTimeout(() => {
			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		}, 0);
	}

	private paintStepTwo(body: HTMLElement, store: DisposableStore): void {
		append(body, $('h2')).textContent = localize('voltFleetIssueComposer.details', "Add the details");
		append(body, $('p.lead')).textContent = localize('voltFleetIssueComposer.detailsHint', "Filled in from what you typed. Change anything before you create it.");
		const section = (label: string) => {
			const el = append(body, $('.section'));
			append(el, $('span.field-label')).textContent = label;
			return el;
		};
		const whereEl = section(localize('voltFleetIssueComposer.where', "Create in"));
		const options = [...this.places.values()].map(where => ({ id: where.id, label: where.name, description: VOLT_TICKET_PROVIDER_LABELS[where.provider], icon: () => trackerIcon(where.provider) }));
		if (options.length && this.chosen) {
			createVoltDropdown(whereEl, this.contextViewService, {
				options,
				value: this.chosen,
				searchFrom: 8,
				ariaLabel: localize('voltFleetIssueComposer.where', "Create in"),
				onChange: value => {
					this.choose(value);
					this.paint();
				},
			}, store);
		} else {
			append(whereEl, $('p.muted')).textContent = this.trackers.connections.length ? localize('voltFleetIssueComposer.loadingPlaces', "Reading your teams and projects\u2026") : localize('voltFleetIssueComposer.connectFirst', "Connect a tracker first");
		}

		const title = section(localize('voltFleetIssueComposer.titleLabel', "Title"));
		const titleInput = append(title, $('input.text')) as HTMLInputElement;
		titleInput.type = 'text';
		titleInput.value = this.title ?? '';
		this.focusTarget = titleInput;
		store.add(addDisposableListener(titleInput, EventType.INPUT, () => {
			this.title = titleInput.value;
			this.paintPreview();
			if (this.primary) {
				this.primary.enabled = !!this.title.trim() && !!this.where && !this.busy;
			}
		}));

		const descriptionEl = section(localize('voltFleetIssueComposer.description', "Description"));
		const description = append(descriptionEl, $('textarea')) as HTMLTextAreaElement;
		description.rows = 3;
		description.value = this.draft.description;
		description.placeholder = localize('voltFleetIssueComposer.descriptionPlaceholder', "What should the agent know? Steps, links, the expected result\u2026");
		store.add(addDisposableListener(description, EventType.INPUT, () => {
			this.draft.description = description.value;
			this.paintPreview();
		}));

		const where = this.where;
		const meta = this.meta;
		const capabilities = where && VOLT_TRACKER_CAPABILITIES[where.provider];
		if (where && !meta) {
			append(body, $('p.muted.loading')).textContent = localize('voltFleetIssueComposer.loadingMeta', "Reading the people, labels and priorities of {0}\u2026", where.name);
		}
		if (capabilities?.supportsAssignees && meta?.members.length) {
			const el = section(localize('voltFleetIssueComposer.assignees', "Assignees"));
			const me = this.me;
			const people = [...meta.members].sort((a, b) => Number(b.id === me?.id) - Number(a.id === me?.id));
			this.chipPicker(el, store, people.map(person => ({
				id: person.id,
				label: person.id === me?.id ? localize('voltFleetIssueComposer.me', "Me") : person.name,
				...(person.login ? { description: person.login } : {}),
				icon: () => face(person.name),
			})), this.draft.assigneeIds, !!capabilities.supportsMultipleAssignees, ids => {
				this.draft.assigneeIds = ids;
			}, localize('voltFleetIssueComposer.assignees', "Assignees"));
		}
		if (capabilities?.supportsLabels && meta?.labels.length) {
			const el = section(localize('voltFleetIssueComposer.labels', "Labels"));
			this.chipPicker(el, store, meta.labels.map(label => ({ id: label.id, label: label.name, icon: () => labelDot(label.color) })), this.draft.labelIds, true, ids => {
				this.draft.labelIds = ids;
			}, localize('voltFleetIssueComposer.labels', "Labels"));
		}
		const priorities = rankedPriorities(meta);
		if (capabilities?.supportsPriorities && priorities.length) {
			const el = section(localize('voltFleetIssueComposer.priority', "Priority"));
			const group = append(el, $('.segmented'));
			group.setAttribute('role', 'radiogroup');
			group.setAttribute('aria-label', localize('voltFleetIssueComposer.priority', "Priority"));
			for (const priority of priorities.slice(0, 5)) {
				const button = append(group, $('button.segment')) as HTMLButtonElement;
				button.type = 'button';
				button.setAttribute('role', 'radio');
				const on = this.draft.priorityId === priority.id;
				button.classList.toggle('on', on);
				button.setAttribute('aria-checked', String(on));
				drawPriority(append(button, $('span')), priority.rank, priority.name);
				append(button, $('span')).textContent = priority.name;
				store.add(addDisposableListener(button, EventType.CLICK, () => {
					this.draft.priorityId = on ? undefined : priority.id;
					this.paint();
				}));
			}
		}

		const agent = append(body, $('button.volt-fleet-switch.agent-switch')) as HTMLButtonElement;
		agent.type = 'button';
		agent.setAttribute('role', 'switch');
		append(agent, $('span.track')).appendChild($('span.knob'));
		const words = append(agent, $('span.words'));
		append(words, $('span.label')).textContent = localize('voltFleetIssueComposer.startAgent', "Start an agent on it");
		append(words, $('span.muted')).textContent = localize('voltFleetIssueComposer.startAgentHint', "Opens a chat with the issue drafted in its composer. Nothing is sent.");
		agent.classList.toggle('on', this.draft.startAgent);
		agent.setAttribute('aria-checked', String(this.draft.startAgent));
		store.add(addDisposableListener(agent, EventType.CLICK, () => {
			this.draft.startAgent = !this.draft.startAgent;
			agent.classList.toggle('on', this.draft.startAgent);
			agent.setAttribute('aria-checked', String(this.draft.startAgent));
			this.paintPreview();
		}));
		getWindow(body).setTimeout(() => (this.title?.trim() ? description : titleInput).focus(), 0);
	}

	/** Chips to tick (people with faces, labels with dots), the first few shown and the rest behind More. */
	private chipPicker(parent: HTMLElement, store: DisposableStore, items: readonly { readonly id: string; readonly label: string; readonly description?: string; readonly icon: () => HTMLElement }[], picked: readonly string[], multiple: boolean, onChange: (ids: string[]) => void, title: string): void {
		const chips = append(parent, $('.chips'));
		const toggle = (id: string) => {
			const next = picked.includes(id) ? picked.filter(item => item !== id) : multiple ? [...picked, id] : [id];
			onChange(next);
			this.paint();
		};
		// Picked chips first, so one picked from More is seen.
		const ordered = [...items.filter(item => picked.includes(item.id)), ...items.filter(item => !picked.includes(item.id))];
		for (const item of ordered.slice(0, CHIP_LIMIT)) {
			const chip = append(chips, $('button.pick')) as HTMLButtonElement;
			chip.type = 'button';
			const on = picked.includes(item.id);
			chip.classList.toggle('on', on);
			chip.setAttribute('aria-pressed', String(on));
			chip.appendChild(item.icon());
			append(chip, $('span')).textContent = item.label;
			if (on) {
				chip.appendChild(renderIcon(Codicon.check)).classList.add('check');
			}
			if (item.description) {
				setAgentTooltip(chip, item.description);
			}
			store.add(addDisposableListener(chip, EventType.CLICK, () => toggle(item.id)));
		}
		if (items.length > CHIP_LIMIT) {
			const more = append(chips, $('button.pick.more')) as HTMLButtonElement;
			more.type = 'button';
			more.appendChild(renderIcon(Codicon.search));
			append(more, $('span')).textContent = localize('voltFleetIssueComposer.more', "{0} more", items.length - CHIP_LIMIT);
			store.add(addDisposableListener(more, EventType.CLICK, () => {
				type Pick = { readonly id: string };
				showVoltMenu<Pick>(this.contextViewService, {
					anchor: more,
					width: 260,
					ariaLabel: title,
					search: { placeholder: title },
					sections: [{ id: 'all', items: items.map((item): IVoltMenuItem<Pick> => ({ id: item.id, label: item.label, ...(item.description ? { description: item.description } : {}), icon: item.icon, checked: picked.includes(item.id), data: { id: item.id } })) }],
					onPick: pick => pick.data && toggle(pick.data.id),
				});
			}));
		}
	}

	//#endregion

	//#region Actions

	private go(step: 1 | 2): void {
		if (step === 2 && !this.parsed().title) {
			return;
		}
		if (step === 2) {
			this.adoptParsed();
		} else {
			// Back on the line, what it says counts again.
			this.touched = { priority: false, assignees: false, labels: false };
			this.title = undefined;
		}
		this.step = step;
		this.paint();
	}

	private onKeyDown(e: KeyboardEvent): void {
		const mod = isMacintosh ? e.metaKey : e.ctrlKey;
		if (e.key === 'Escape') {
			EventHelper.stop(e, true);
			if (this.step === 2) {
				this.go(1);
			} else {
				this.onClose();
			}
		} else if (e.key === 'Enter' && mod) {
			EventHelper.stop(e, true);
			if (this.step === 1) {
				this.adoptParsed();
			}
			void this.submit(this.problem);
		} else if (e.key === 'Enter' && this.step === 1 && (e.target as HTMLElement | null)?.classList.contains('line')) {
			EventHelper.stop(e, true);
			this.go(2);
		}
	}

	private async submit(problem: HTMLElement | undefined): Promise<void> {
		const where = this.where;
		const { title, priority, assignees, labels } = this.resolved();
		const text = title.trim();
		if (!text) {
			this.box.classList.add('shake');
			getWindow(this.box).setTimeout(() => this.box.classList.remove('shake'), 300);
			return;
		}
		if (!where) {
			if (problem) {
				problem.textContent = localize('voltFleetIssueComposer.pickWhere', "Pick where it goes");
			}
			return;
		}
		if (this.busy) {
			return;
		}
		this.busy = true;
		this.paintSide();
		this.storage.store(LAST_CONTAINER_KEY, where.id, StorageScope.PROFILE, StorageTarget.USER);
		this.storage.store(START_KEY, this.draft.startAgent, StorageScope.PROFILE, StorageTarget.USER);
		try {
			const issue = await this.trackers.createIssue(where.connectionId, where.containerId, {
				title: text,
				...(this.draft.description.trim() ? { description: this.draft.description.trim() } : {}),
				...(priority ? { priorityId: priority.id } : {}),
				...(assignees.length ? { assigneeIds: assignees.map(item => item.id) } : {}),
				...(labels.length ? { labelIds: labels.map(item => item.id) } : {}),
			}, 'user');
			this.onCreated({ issue, startAgent: this.draft.startAgent, canDelete: VOLT_TRACKER_CAPABILITIES[where.provider].supportsDelete });
		} catch (err) {
			this.busy = false;
			if (this._store.isDisposed) {
				return;
			}
			this.paintSide();
			if (this.problem) {
				this.problem.textContent = voltTicketErrorMessage(err);
			}
		}
	}

	//#endregion
}
