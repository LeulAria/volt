/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTrackerConnectPalette.css';
import { $, addDisposableListener, append, clearNode, EventHelper, getWindow } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickWidget } from '../../../../../platform/quickinput/common/quickInput.js';
import { quickInputListFocusBackground, quickInputListFocusForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, trackerConnectionId } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import {
	ITrackerConnectForm, ITrackerConnectLink, TRACKER_CONNECT_FIELDS, trackerAccountLabel, trackerConnectDefaults, trackerConnectForm, trackerConnectProblem, trackerConnectRequest,
	trackerContainersLabel, trackerHostOf, trackerName, trackerSignInHint, TrackerConnectFieldId, TrackerConnectMethod, TrackerConnectValues,
} from '../../common/agentTrackerConnectForm.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { trackerLogo } from './agentTrackerIcons.js';
import { IAgentTrackerService, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, PICK_TRACKER_CONTAINERS_COMMAND_ID } from './agentTrackers.js';

/** Where the steps for every tracker are written out. */
const SETUP_GUIDE = 'https://getvolt.dev/docs/tools/tickets#connect-a-tracker';
const PICK_ROW_HEIGHT = 30;
const LOGO_SIZE = 20;

const METHOD_ICONS: Record<TrackerConnectMethod, ThemeIcon> = { oauth: Codicon.globe, token: Codicon.key, cli: Codicon.terminal };

interface IFieldParts {
	readonly row: HTMLElement;
	readonly label: HTMLElement;
	readonly input: HTMLInputElement;
	readonly reveal: HTMLButtonElement;
	readonly hint: HTMLElement;
	readonly link: HTMLAnchorElement;
	readonly linkLabel: HTMLElement;
	readonly problem: HTMLElement;
}

interface IPickEntry {
	readonly provider: VoltTicketProvider;
	readonly name: string;
	readonly detail: string;
	readonly connected: boolean;
}

interface IPickTemplate {
	readonly row: HTMLElement;
	readonly logo: HTMLElement;
	readonly name: HTMLElement;
	readonly detail: HTMLElement;
}

class PickDelegate implements IListVirtualDelegate<IPickEntry> {
	getHeight(): number {
		return PICK_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return PickRenderer.TEMPLATE_ID;
	}
}

class PickRenderer implements IListRenderer<IPickEntry, IPickTemplate> {
	static readonly TEMPLATE_ID = 'voltTrackerPalettePick';
	readonly templateId = PickRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IPickTemplate {
		const row = append(container, $('.volt-tracker-palette-row'));
		const logo = append(row, $('span.volt-tracker-palette-row-logo'));
		const name = append(row, $('span.volt-tracker-palette-row-name'));
		const detail = append(row, $('span.volt-tracker-palette-row-detail'));
		return { row, logo, name, detail };
	}

	renderElement(entry: IPickEntry, _index: number, template: IPickTemplate): void {
		template.logo.replaceChildren(trackerLogo(entry.provider, LOGO_SIZE));
		template.name.textContent = entry.name;
		template.detail.textContent = entry.detail;
		template.row.classList.toggle('connected', entry.connected);
	}

	disposeTemplate(): void { }
}

/**
 * Connects a tracker from the Command Palette's own window (the quick input), so it opens where
 * every other picker opens and looks like one.
 *
 * With no tracker named it starts as a search line over the trackers, each row with its logo. A
 * tracker's form keeps that shape: the line at the top says whose it is (logo, name, and the
 * tracker's own address to sign in to), and each thing to enter is a row with its box, what to
 * enter, and the page where the value is made as a link that opens in the browser.
 *
 * A secret typed here goes to the tracker service and nowhere else: it is not kept past this
 * window, logged or shown again, and a refused one is cleared from its box.
 */
export class TrackerConnectPalette extends Disposable {

	private readonly _onDidClose = this._register(new Emitter<IVoltTrackerConnection | undefined>());
	/** Fires once, with the connection made (undefined when none was). */
	readonly onDidClose: Event<IVoltTrackerConnection | undefined> = this._onDidClose.event;

	private readonly widget: IQuickWidget;
	private readonly root = $('.volt-tracker-palette');
	private readonly head: HTMLElement;
	private readonly body: HTMLElement;
	private readonly foot: HTMLElement;
	/** What the shown view owns: its list, dropdown, buttons and listeners. */
	private readonly viewStore = this._register(new DisposableStore());

	private view: 'pick' | 'form' | 'done' = 'pick';
	private provider: VoltTicketProvider | undefined;
	private fromPick = false;
	private method: TrackerConnectMethod | undefined;
	private values: TrackerConnectValues = {};
	private connection: IVoltTrackerConnection | undefined;
	private busy = false;
	/** A browser sign-in under way: resolving it stops the waiting. */
	private waiting: DeferredPromise<undefined> | undefined;
	private closed = false;

	// The form's own parts, rebuilt with the form.
	private readonly fields = new Map<TrackerConnectFieldId, IFieldParts>();
	private logo: HTMLElement | undefined;
	private title: HTMLElement | undefined;
	private subtitle: HTMLElement | undefined;
	private site: HTMLAnchorElement | undefined;
	private siteLabel: HTMLElement | undefined;
	private siteUrl: string | undefined;
	private note: HTMLElement | undefined;
	private keychain: HTMLElement | undefined;
	private error: HTMLElement | undefined;
	private submitButton: Button | undefined;
	private stopButton: Button | undefined;

	constructor(
		private readonly named: VoltTicketProvider | undefined,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IQuickInputService quickInputService: IQuickInputService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this.head = append(this.root, $('.volt-tracker-palette-head'));
		this.body = append(this.root, $('.volt-tracker-palette-body'));
		this.foot = append(this.root, $('.volt-tracker-palette-foot'));

		// Escape leaves from anywhere in here. Caught on the way down: a focused button would only blur on it,
		// and with the focus gone no key reaches this window again.
		this._register(addDisposableListener(this.root, 'keydown', e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this.leave();
			}
		}, true));
		// A click on a bare spot keeps the focus where it was, for the same reason.
		this._register(addDisposableListener(this.root, 'mousedown', e => {
			if (!(e.target as HTMLElement).closest('input, a, button, .monaco-button, .monaco-list, .volt-tracker-palette-field')) {
				e.preventDefault();
			}
		}));

		this.widget = this._register(quickInputService.createQuickWidget());
		this.widget.widget = this.root;
		this._register(this.widget.onDidHide(() => this.close()));
		this._register(this.trackers.onDidChangeConnections(() => this.view === 'pick' && !this.closed && this.show('pick')));
	}

	/** Opens it: on the named tracker's form, or on the list of trackers. */
	open(): void {
		this.widget.show();
		if (this.named) {
			this.choose(this.named, false);
		} else {
			this.show('pick');
		}
	}

	/** Escape and the close button: stops waiting for the browser first, and waits for a connect under way. */
	private leave(): void {
		if (this.waiting) {
			this.waiting.complete(undefined);
		} else if (!this.busy) {
			this.widget.hide();
		}
	}

	/** Reports what was connected and goes away. Safe to call more than once. */
	private close(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.waiting?.complete(undefined);
		this.values = {};
		this._onDidClose.fire(this.connection);
		this.dispose();
	}

	//#region Views

	private choose(provider: VoltTicketProvider, fromPick: boolean): void {
		this.provider = provider;
		this.fromPick = fromPick;
		this.method = undefined;
		this.values = trackerConnectDefaults(provider);
		this.show('form');
	}

	private show(view: 'pick' | 'form' | 'done'): void {
		this.view = view;
		this.viewStore.clear();
		this.fields.clear();
		this.logo = this.title = this.subtitle = this.siteLabel = this.note = this.keychain = this.error = undefined;
		this.site = undefined;
		this.submitButton = this.stopButton = undefined;
		clearNode(this.head);
		clearNode(this.body);
		clearNode(this.foot);
		this.root.classList.toggle('pick', view === 'pick');
		this.root.classList.toggle('form', view === 'form');
		this.root.classList.toggle('done', view === 'done');
		// Making a token means a trip to the browser: the form is still here on the way back.
		this.widget.ignoreFocusOut = view !== 'pick';
		if (view === 'pick') {
			this.renderPick();
		} else if (view === 'form') {
			this.renderForm();
		} else {
			this.renderDone();
		}
	}

	private button(parent: HTMLElement, kind: VoltButtonKind, label: string, run: () => void): Button {
		const button = this.viewStore.add(createVoltButton(parent, kind, { supportIcons: true }));
		button.label = label;
		this.viewStore.add(button.onDidClick(run));
		return button;
	}

	private iconButton(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement {
		const button = append(parent, $('button.volt-tracker-palette-icon-button')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		this.viewStore.add(addDisposableListener(button, 'click', run));
		return button;
	}

	/** A link that opens its page in the browser, by click or by Enter and Space. */
	private link(parent: HTMLElement, url: () => string | undefined): { readonly anchor: HTMLAnchorElement; readonly label: HTMLElement } {
		const anchor = append(parent, $('a.volt-tracker-palette-link')) as HTMLAnchorElement;
		const label = append(anchor, $('span'));
		anchor.appendChild(renderIcon(Codicon.linkExternal));
		anchor.tabIndex = 0;
		anchor.setAttribute('role', 'link');
		const open = () => {
			const target = url();
			if (target) {
				// The browser the user is signed in to, not a tab inside Volt.
				void this.openerService.open(URI.parse(target), { openExternal: true });
			}
		};
		this.viewStore.add(addDisposableListener(anchor, 'click', e => {
			e.preventDefault();
			open();
		}));
		this.viewStore.add(addDisposableListener(anchor, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				EventHelper.stop(e, true);
				open();
			}
		}));
		return { anchor, label };
	}

	private setLink(anchor: HTMLAnchorElement, label: HTMLElement, target: ITrackerConnectLink | undefined): void {
		anchor.classList.toggle('hidden', !target);
		if (target && label.textContent !== target.label) {
			label.textContent = target.label;
			const says = localize('voltTrackers.palette.openLink', "Open {0} in your browser", target.label);
			anchor.setAttribute('aria-label', says);
			setAgentTooltip(anchor, says);
		}
	}

	//#endregion

	//#region Which tracker

	private renderPick(): void {
		append(this.head, $('span.volt-tracker-palette-search-icon')).appendChild(renderIcon(Codicon.search));
		const search = append(this.head, $('input.volt-tracker-palette-search')) as HTMLInputElement;
		search.type = 'text';
		search.spellcheck = false;
		search.placeholder = localize('voltTrackers.palette.search', "Connect a tracker");
		search.setAttribute('aria-label', search.placeholder);
		this.iconButton(this.head, Codicon.settingsGear, localize('voltTrackers.palette.manage', "Manage in Settings"), () => {
			this.widget.hide();
			void this.commandService.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID);
		});

		const connections = this.trackers.connections;
		const entries: IPickEntry[] = VOLT_TICKET_PROVIDERS.map(provider => {
			const mine = connections.filter(connection => connection.provider === provider);
			// "Merge (Zendesk, ...)": what is behind it says more here than how it signs in.
			const behind = /\((.+)\)$/.exec(VOLT_TICKET_PROVIDER_LABELS[provider])?.[1];
			return {
				provider,
				name: trackerName(provider),
				connected: mine.length > 0,
				detail: mine.length ? localize('voltTrackers.palette.connectedAs', "Connected as {0}", mine.map(trackerAccountLabel).join(', ')) : behind ?? trackerSignInHint(provider),
			};
		});

		const host = append(this.body, $('.volt-tracker-palette-list'));
		const empty = append(this.body, $('.volt-tracker-palette-empty.hidden'));
		empty.textContent = localize('voltTrackers.palette.none', "No tracker matches");
		const list = this.viewStore.add(this.instantiationService.createInstance(WorkbenchList<IPickEntry>, 'voltTrackerPalettePick', host, new PickDelegate(), [new PickRenderer()], {
			identityProvider: { getId: (entry: IPickEntry) => entry.provider },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTrackers.palette.pickAria', "Trackers to connect"),
				getAriaLabel: (entry: IPickEntry) => `${entry.name}, ${entry.detail}`,
			},
			// The search line keeps the focus, so its row is drawn as the Command Palette draws its own.
			overrideStyles: { listInactiveFocusBackground: quickInputListFocusBackground, listFocusBackground: quickInputListFocusBackground, listFocusForeground: quickInputListFocusForeground },
		}));
		const render = () => {
			const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
			const shown = entries.filter(entry => words.every(word => `${entry.name} ${entry.detail} ${VOLT_TICKET_PROVIDER_LABELS[entry.provider]}`.toLowerCase().includes(word)));
			// Room for the rest of the window: the list scrolls when it is short.
			const height = Math.min(shown.length * PICK_ROW_HEIGHT, Math.max(PICK_ROW_HEIGHT * 4, Math.floor(getWindow(host).innerHeight * 0.6 / PICK_ROW_HEIGHT) * PICK_ROW_HEIGHT));
			host.style.height = `${height}px`;
			host.classList.toggle('hidden', !shown.length);
			empty.classList.toggle('hidden', !!shown.length);
			list.layout(height, host.clientWidth || undefined);
			list.splice(0, list.length, shown);
			if (shown.length) {
				list.setFocus([0]);
			}
		};
		this.viewStore.add(list.onDidOpen(e => {
			if (e.element) {
				this.choose(e.element.provider, true);
			}
		}));
		this.viewStore.add(list.onDidFocus(() => search.focus()));
		this.viewStore.add(addDisposableListener(search, 'input', render));
		this.viewStore.add(addDisposableListener(search, 'keydown', browserEvent => {
			const e = new StandardKeyboardEvent(browserEvent);
			switch (e.keyCode) {
				case KeyCode.DownArrow: list.focusNext(1, true); break;
				case KeyCode.UpArrow: list.focusPrevious(1, true); break;
				case KeyCode.PageDown: void list.focusNextPage(); break;
				case KeyCode.PageUp: void list.focusPreviousPage(); break;
				case KeyCode.Enter: {
					const focused = list.getFocusedElements()[0];
					if (browserEvent.isComposing || !focused) {
						return;
					}
					this.choose(focused.provider, true);
					break;
				}
				default: return;
			}
			const at = list.getFocus()[0];
			if (at !== undefined && this.view === 'pick') {
				list.reveal(at);
			}
			EventHelper.stop(browserEvent, true);
		}));
		render();
		search.focus();
	}

	//#endregion

	//#region The form

	private form(): ITrackerConnectForm {
		const provider = this.provider!;
		const cli = provider === 'github' ? this.trackers.connection(trackerConnectionId('github', 'github.com')) : undefined;
		return trackerConnectForm(provider, this.method, this.values, {
			browserSignIn: !!this.trackers.oauthClientId(provider),
			...(cli?.auth === 'cli' ? { cliAccount: trackerAccountLabel(cli) } : {}),
		});
	}

	/** The top line of a tracker's form and of its "connected" view: whose it is. */
	private renderIdentity(): void {
		if (this.fromPick && this.view === 'form') {
			this.iconButton(this.head, Codicon.arrowLeft, localize('voltTrackers.palette.back', "All trackers"), () => !this.busy && this.show('pick'));
		}
		this.logo = append(this.head, $('span.volt-tracker-palette-logo'));
		this.title = append(this.head, $('span.volt-tracker-palette-title'));
		this.subtitle = append(this.head, $('span.volt-tracker-palette-subtitle'));
		const site = this.link(this.head, () => this.siteUrl);
		site.anchor.classList.add('volt-tracker-palette-site');
		this.site = site.anchor;
		this.siteLabel = site.label;
		// The form stays open when the window loses focus, so the mouse needs a way out as well as Escape.
		this.iconButton(this.head, Codicon.close, localize('voltTrackers.palette.close', "Close"), () => this.leave());
	}

	private setIdentity(logo: HTMLElement, title: string, subtitle: string, site: ITrackerConnectLink | undefined): void {
		this.logo?.replaceChildren(logo);
		if (this.title && this.title.textContent !== title) {
			this.title.textContent = title;
		}
		if (this.subtitle && this.subtitle.textContent !== subtitle) {
			this.subtitle.textContent = subtitle;
		}
		this.siteUrl = site?.url;
		if (this.site && this.siteLabel) {
			this.setLink(this.site, this.siteLabel, site);
		}
	}

	private renderForm(): void {
		const form = this.form();
		this.method = form.method;
		this.renderIdentity();

		if (form.methods.length > 1) {
			const row = append(this.body, $('.volt-tracker-palette-field'));
			append(row, $('.volt-tracker-palette-label')).textContent = localize('voltTrackers.palette.signInWith', "Sign in with");
			const value = append(row, $('.volt-tracker-palette-value'));
			createVoltDropdown(value, this.contextViewService, {
				ariaLabel: localize('voltTrackers.palette.signInWith', "Sign in with"),
				value: form.method,
				align: 'left',
				options: form.methods.map(method => ({ id: method.id, label: method.label, description: method.description, icon: METHOD_ICONS[method.id] })),
				onChange: id => {
					if (!this.busy && id !== this.method) {
						this.method = id;
						this.show('form');
					}
				},
			}, this.viewStore);
		}

		// Every box the form can have, in order; the ones this way of signing in does not use stay hidden.
		for (const id of TRACKER_CONNECT_FIELDS) {
			const row = append(this.body, $('.volt-tracker-palette-field.hidden'));
			const label = append(row, $('label.volt-tracker-palette-label')) as HTMLLabelElement;
			const value = append(row, $('.volt-tracker-palette-value'));
			const line = append(value, $('.volt-tracker-palette-input'));
			const input = append(line, $('input')) as HTMLInputElement;
			input.id = `volt-tracker-palette-${id}`;
			label.htmlFor = input.id;
			input.spellcheck = false;
			input.autocomplete = 'off';
			input.value = this.values[id] ?? '';
			const reveal = append(line, $('button.volt-tracker-palette-icon-button.volt-tracker-palette-reveal')) as HTMLButtonElement;
			reveal.type = 'button';
			reveal.appendChild(renderIcon(Codicon.eye));
			const hint = append(value, $('.volt-tracker-palette-hint'));
			hint.id = `${input.id}-hint`;
			input.setAttribute('aria-describedby', hint.id);
			const link = this.link(value, () => this.form().fields.find(field => field.id === id)?.link?.url);
			const problem = append(value, $('.volt-tracker-palette-problem'));
			problem.setAttribute('role', 'alert');
			this.fields.set(id, { row, label, input, reveal, hint, link: link.anchor, linkLabel: link.label, problem });

			this.viewStore.add(addDisposableListener(input, 'input', () => {
				this.values = { ...this.values, [id]: input.value };
				problem.textContent = '';
				row.classList.remove('invalid');
				if (this.error) {
					this.error.textContent = '';
				}
				this.syncForm();
			}));
			this.viewStore.add(addDisposableListener(input, 'keydown', e => {
				if (e.key === 'Enter' && !e.isComposing) {
					EventHelper.stop(e, true);
					void this.submit();
				}
			}));
			// A click anywhere on the row lands in its box, as a click on a palette row picks the row.
			this.viewStore.add(addDisposableListener(row, 'mousedown', e => {
				const target = e.target as HTMLElement;
				if (!target.closest('input, a, button')) {
					e.preventDefault();
					input.focus();
				}
			}));
			this.viewStore.add(addDisposableListener(reveal, 'click', () => {
				const show = input.type === 'password';
				input.type = show ? 'text' : 'password';
				reveal.replaceChildren(renderIcon(show ? Codicon.eyeClosed : Codicon.eye));
				this.labelReveal(reveal, !show);
				input.focus();
			}));
		}

		this.note = append(this.body, $('.volt-tracker-palette-note.hidden'));
		this.error = append(this.body, $('.volt-tracker-palette-error'));
		this.error.setAttribute('role', 'alert');

		this.keychain = append(this.foot, $('.volt-tracker-palette-keychain'));
		this.keychain.appendChild(renderIcon(Codicon.lock));
		append(this.keychain, $('span')).textContent = localize('voltTrackers.palette.keychain', "Kept in your system keychain");
		setAgentTooltip(this.keychain, localize('voltTrackers.palette.keychainMore', "Volt's background process keeps it in the system keychain. This window only ever sees who is connected."));
		const buttons = append(this.foot, $('.volt-tracker-palette-buttons'));
		this.button(buttons, 'ghost', localize('voltTrackers.palette.guide', "Setup Guide"), () => void this.openerService.open(URI.parse(SETUP_GUIDE), { openExternal: true }));
		this.stopButton = this.button(buttons, 'secondary', localize('voltTrackers.palette.stopWaiting', "Stop Waiting"), () => this.waiting?.complete(undefined));
		this.submitButton = this.button(buttons, 'primary', '', () => void this.submit());

		this.syncForm();
		this.focusForm();
	}

	private labelReveal(reveal: HTMLButtonElement, hidden: boolean): void {
		const text = hidden ? localize('voltTrackers.palette.show', "Show") : localize('voltTrackers.palette.hide', "Hide");
		reveal.setAttribute('aria-label', text);
		setAgentTooltip(reveal, text);
	}

	/** Brings what is on screen in line with what was typed, in place: no box is rebuilt while it is typed in. */
	private syncForm(): void {
		const form = this.form();
		this.setIdentity(trackerLogo(form.provider, LOGO_SIZE), form.title, form.subtitle, form.site);
		for (const id of TRACKER_CONNECT_FIELDS) {
			const parts = this.fields.get(id);
			if (!parts) {
				continue;
			}
			const field = form.fields.find(item => item.id === id);
			parts.row.classList.toggle('hidden', !field);
			if (!field) {
				continue;
			}
			if (parts.label.textContent !== field.label) {
				parts.label.textContent = field.label;
			}
			parts.input.placeholder = field.placeholder ?? '';
			if (!!field.secret !== parts.row.classList.contains('secret')) {
				parts.row.classList.toggle('secret', !!field.secret);
				parts.input.type = field.secret ? 'password' : 'text';
				parts.input.autocomplete = field.secret ? 'new-password' : 'off';
				this.labelReveal(parts.reveal, true);
			}
			if (parts.hint.textContent !== (field.hint ?? '')) {
				parts.hint.textContent = field.hint ?? '';
			}
			parts.hint.classList.toggle('hidden', !field.hint);
			this.setLink(parts.link, parts.linkLabel, field.link);
			// Read-only, not disabled, while it connects: a disabled box drops the focus, and Escape with it.
			parts.input.readOnly = this.busy;
		}
		if (this.note) {
			const text = this.waiting ? localize('voltTrackers.palette.waiting', "Waiting for {0} in your browser. Finish signing in there: this closes by itself.", trackerName(form.provider)) : form.note ?? '';
			if (this.note.textContent !== text) {
				this.note.textContent = text;
			}
			this.note.classList.toggle('hidden', !text);
		}
		this.keychain?.classList.toggle('hidden', !form.fields.some(field => field.secret));
		if (this.submitButton) {
			this.submitButton.label = this.waiting ? `$(loading~spin) ${localize('voltTrackers.palette.waitingButton', "Waiting for Browser")}`
				: this.busy ? `$(loading~spin) ${localize('voltTrackers.palette.connecting', "Connecting")}` : form.submitLabel;
			this.submitButton.enabled = !this.busy;
		}
		this.stopButton?.element.classList.toggle('hidden', !this.waiting);
		this.root.classList.toggle('busy', this.busy);
	}

	/** The first empty box, or the first box, or the button when the form has none. */
	private focusForm(): void {
		const shown = TRACKER_CONNECT_FIELDS.map(id => this.fields.get(id)).filter((parts): parts is IFieldParts => !!parts && !parts.row.classList.contains('hidden'));
		(shown.find(parts => !parts.input.value)?.input ?? shown[0]?.input ?? this.submitButton?.element)?.focus();
	}

	private fail(message: string): void {
		if (this.error && !this.closed) {
			this.error.textContent = message;
		}
	}

	private async submit(): Promise<void> {
		if (this.busy || this.view !== 'form' || !this.provider) {
			return;
		}
		const form = this.form();
		const problem = trackerConnectProblem(form, this.values);
		if (problem) {
			const parts = this.fields.get(problem.field);
			if (parts) {
				parts.problem.textContent = problem.message;
				parts.row.classList.add('invalid');
				parts.input.focus();
			}
			return;
		}
		this.busy = true;
		this.fail('');
		try {
			let connection: IVoltTrackerConnection | undefined;
			if (form.method === 'oauth') {
				const clientId = this.trackers.oauthClientId(form.provider);
				if (!clientId) {
					throw new Error(localize('voltTrackers.palette.noBrowser', "Volt has no browser sign-in for {0} in this build. Use a token instead.", trackerName(form.provider)));
				}
				const host = form.fields.some(field => field.id === 'host') ? trackerHostOf(this.values.host ?? '') : '';
				const signIn = this.trackers.connectWithOAuth({ provider: form.provider, clientId, ...(host ? { host } : {}) });
				// A sign-in that fails after the user stopped waiting has nobody to tell.
				signIn.catch(() => undefined);
				this.waiting = new DeferredPromise<undefined>();
				this.syncForm();
				connection = await Promise.race([signIn, this.waiting.p]);
			} else {
				this.syncForm();
				connection = await this.trackers.connect(trackerConnectRequest(form, this.values)!);
			}
			if (this.closed) {
				return;
			}
			if (connection) {
				this.connection = connection;
				// Nothing typed outlives the connection.
				this.values = {};
				this.busy = false;
				this.waiting = undefined;
				this.show('done');
			}
		} catch (err) {
			// A refused secret is not left sitting in its box.
			for (const field of form.fields) {
				if (field.secret) {
					this.values = { ...this.values, [field.id]: '' };
					const parts = this.fields.get(field.id);
					if (parts) {
						parts.input.value = '';
					}
				}
			}
			this.fail(voltTicketErrorMessage(err));
		} finally {
			this.busy = false;
			this.waiting = undefined;
			if (!this.closed && this.view === 'form') {
				this.syncForm();
				if (this.error?.textContent) {
					this.focusForm();
				}
			}
		}
	}

	//#endregion

	//#region Connected

	private renderDone(): void {
		const connection = this.connection!;
		const containers = trackerContainersLabel(connection.provider);
		this.renderIdentity();
		const logo = trackerLogo(connection.provider, LOGO_SIZE);
		append(logo, $('span.volt-tracker-palette-check')).appendChild(renderIcon(Codicon.check));
		this.setIdentity(logo, localize('voltTrackers.palette.doneTitle', "{0} connected", trackerName(connection.provider)), localize('voltTrackers.palette.doneAs', "Signed in as {0} on {1}", trackerAccountLabel(connection), connection.host), undefined);

		const next = append(this.body, $('.volt-tracker-palette-note'));
		next.setAttribute('role', 'status');
		next.textContent = localize('voltTrackers.palette.doneNext', "Next, choose which {0} Volt lists. You can change this any time in Settings, under Integrations.", containers.toLowerCase());

		append(this.foot, $('span'));
		const buttons = append(this.foot, $('.volt-tracker-palette-buttons'));
		this.button(buttons, 'secondary', localize('voltTrackers.palette.done', "Done"), () => this.widget.hide());
		const choose = this.button(buttons, 'primary', localize('voltTrackers.palette.choose', "Choose {0}", containers), () => {
			this.widget.hide();
			void this.commandService.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, connection.id);
		});
		choose.element.focus();
	}

	//#endregion
}
