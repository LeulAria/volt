/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import '../media/agentTrackerConnectDialog.css';
import { $, addDisposableListener, append, clearNode, getActiveElement, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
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
const PICK_ROW_HEIGHT = 48;

const METHOD_ICONS: Record<TrackerConnectMethod, ThemeIcon> = { oauth: Codicon.globe, token: Codicon.key, cli: Codicon.terminal };

interface IFieldParts {
	readonly block: HTMLElement;
	readonly label: HTMLElement;
	readonly input: HTMLInputElement;
	readonly reveal: HTMLButtonElement;
	readonly hint: HTMLElement;
	readonly link: HTMLAnchorElement;
	readonly linkLabel: HTMLElement;
	readonly problem: HTMLElement;
}

interface IPickTemplate {
	readonly row: HTMLElement;
	readonly logo: HTMLElement;
	readonly name: HTMLElement;
	readonly hint: HTMLElement;
}

class PickDelegate implements IListVirtualDelegate<VoltTicketProvider> {
	getHeight(): number {
		return PICK_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return PickRenderer.TEMPLATE_ID;
	}
}

class PickRenderer implements IListRenderer<VoltTicketProvider, IPickTemplate> {
	static readonly TEMPLATE_ID = 'voltTrackerConnectPick';
	readonly templateId = PickRenderer.TEMPLATE_ID;

	constructor(private readonly describe: (provider: VoltTicketProvider) => { readonly text: string; readonly connected: boolean }) { }

	renderTemplate(container: HTMLElement): IPickTemplate {
		const row = append(container, $('.volt-tracker-connect-row'));
		const logo = append(row, $('span.volt-tracker-connect-row-logo'));
		const copy = append(row, $('.volt-tracker-connect-row-copy'));
		const name = append(copy, $('.volt-tracker-connect-row-name'));
		const hint = append(copy, $('.volt-tracker-connect-row-hint'));
		append(row, $('span.volt-tracker-connect-row-chevron')).appendChild(renderIcon(Codicon.chevronRight));
		return { row, logo, name, hint };
	}

	renderElement(provider: VoltTicketProvider, _index: number, template: IPickTemplate): void {
		const { text, connected } = this.describe(provider);
		template.logo.replaceChildren(trackerLogo(provider, 28));
		template.name.textContent = trackerName(provider);
		template.hint.textContent = text;
		template.row.classList.toggle('connected', connected);
	}

	disposeTemplate(): void { }
}

/**
 * Connects one tracker. With no tracker named it first lists them all, each with its logo. The
 * form then shows whose it is at the top (the tracker's logo and name, and its own address to sign
 * in to), one box per thing to enter, and under each box the page where that value is made, as a
 * link that opens in the browser.
 *
 * A secret typed here goes to the tracker service and nowhere else: it is not kept past the
 * dialog, logged or shown again, and a refused one is cleared from its box.
 */
export class TrackerConnectDialog extends Disposable {

	private readonly _onDidClose = this._register(new Emitter<IVoltTrackerConnection | undefined>());
	/** Fires once, with the connection made (undefined when none was). */
	readonly onDidClose: Event<IVoltTrackerConnection | undefined> = this._onDidClose.event;

	private readonly dialog: HTMLElement;
	private readonly back: HTMLButtonElement;
	private readonly logo: HTMLElement;
	private readonly title: HTMLElement;
	private readonly subtitle: HTMLElement;
	private readonly site: HTMLAnchorElement;
	private readonly siteLabel: HTMLElement;
	private readonly body: HTMLElement;
	private readonly footer: HTMLElement;
	/** What the shown view owns: its list, dropdown, buttons and listeners. */
	private readonly viewStore = this._register(new DisposableStore());
	private readonly previousFocus = getActiveElement();

	private view: 'pick' | 'form' | 'done' = 'pick';
	private provider: VoltTicketProvider | undefined;
	private method: TrackerConnectMethod | undefined;
	private values: TrackerConnectValues = {};
	private connection: IVoltTrackerConnection | undefined;
	private busy = false;
	/** A browser sign-in under way: resolving it stops the waiting. */
	private waiting: DeferredPromise<undefined> | undefined;
	private closed = false;

	// The form's own parts, rebuilt with the form.
	private readonly fields = new Map<TrackerConnectFieldId, IFieldParts>();
	private note: HTMLElement | undefined;
	private keychain: HTMLElement | undefined;
	private error: HTMLElement | undefined;
	private submitButton: Button | undefined;
	private cancelButton: Button | undefined;
	private siteUrl: string | undefined;

	constructor(
		host: HTMLElement,
		named: VoltTicketProvider | undefined,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		const overlay = append(host, $('.volt-customize-dialog-overlay'));
		this._register(toDisposable(() => {
			overlay.remove();
			if (isHTMLElement(this.previousFocus) && this.previousFocus.isConnected) {
				this.previousFocus.focus();
			}
		}));
		this.dialog = append(overlay, $('.volt-customize-dialog.volt-tracker-connect'));
		this.dialog.setAttribute('role', 'dialog');
		this.dialog.setAttribute('aria-modal', 'true');
		this.dialog.tabIndex = -1;

		const head = append(this.dialog, $('.volt-tracker-connect-head'));
		this.back = append(head, $('button.volt-customize-icon-button.volt-tracker-connect-back')) as HTMLButtonElement;
		this.back.type = 'button';
		this.back.appendChild(renderIcon(Codicon.arrowLeft));
		this.back.setAttribute('aria-label', localize('voltTrackers.dialog.back', "All trackers"));
		setAgentTooltip(this.back, localize('voltTrackers.dialog.back', "All trackers"));
		this._register(addDisposableListener(this.back, 'click', () => !this.busy && this.show('pick')));
		this.logo = append(head, $('span.volt-tracker-connect-logo'));
		const titles = append(head, $('.volt-tracker-connect-titles'));
		this.title = append(titles, $('.volt-tracker-connect-title'));
		this.title.id = 'volt-tracker-connect-title';
		this.dialog.setAttribute('aria-labelledby', this.title.id);
		this.subtitle = append(titles, $('.volt-tracker-connect-subtitle'));
		this.site = append(head, $('a.volt-tracker-connect-link.volt-tracker-connect-site')) as HTMLAnchorElement;
		this.siteLabel = append(this.site, $('span'));
		this.site.appendChild(renderIcon(Codicon.linkExternal));
		this.linkBehavior(this.site, () => this.siteUrl, this._store);

		this.body = append(this.dialog, $('.volt-tracker-connect-body'));
		this.footer = append(this.dialog, $('.volt-customize-dialog-footer.volt-tracker-connect-footer'));

		this._register(addDisposableListener(this.dialog, 'keydown', e => this.onKeyDown(e)));
		this._register(addDisposableListener(overlay, 'mousedown', e => {
			// What was typed is not lost to a click beside the dialog.
			if (e.target === overlay && !this.busy && !this.values.token && !this.values.apiKey && !this.values.accountToken && !this.values.email) {
				e.preventDefault();
				this.close();
			}
		}));
		this._register(this.trackers.onDidChangeConnections(() => this.view === 'pick' && this.show('pick')));

		if (named) {
			this.choose(named, false);
		} else {
			this.show('pick');
		}
	}

	override dispose(): void {
		this.close();
	}

	/** Closes the dialog and reports what was connected. Safe to call more than once. */
	private close(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.waiting?.complete(undefined);
		this.values = {};
		this._onDidClose.fire(this.connection);
		super.dispose();
	}

	//#region Views

	private choose(provider: VoltTicketProvider, fromPick: boolean): void {
		this.provider = provider;
		this.method = undefined;
		this.values = trackerConnectDefaults(provider);
		this.back.classList.toggle('hidden', !fromPick);
		this.show('form');
	}

	private show(view: 'pick' | 'form' | 'done'): void {
		this.view = view;
		this.viewStore.clear();
		this.fields.clear();
		this.note = this.keychain = this.error = undefined;
		this.submitButton = this.cancelButton = undefined;
		clearNode(this.body);
		clearNode(this.footer);
		this.dialog.classList.toggle('pick', view === 'pick');
		this.dialog.classList.toggle('done', view === 'done');
		if (view === 'pick') {
			this.back.classList.add('hidden');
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

	/** A link that opens its page in the browser, by click or by Enter and Space. */
	private linkBehavior(anchor: HTMLAnchorElement, url: () => string | undefined, store: DisposableStore): void {
		anchor.tabIndex = 0;
		anchor.setAttribute('role', 'link');
		const open = () => {
			const target = url();
			if (target) {
				// The browser the user is signed in to, not a tab inside Volt.
				void this.openerService.open(URI.parse(target), { openExternal: true });
			}
		};
		store.add(addDisposableListener(anchor, 'click', e => {
			e.preventDefault();
			open();
		}));
		store.add(addDisposableListener(anchor, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				e.stopPropagation();
				open();
			}
		}));
	}

	private setLink(anchor: HTMLAnchorElement, label: HTMLElement, target: ITrackerConnectLink | undefined): void {
		anchor.classList.toggle('hidden', !target);
		if (target && label.textContent !== target.label) {
			label.textContent = target.label;
			anchor.setAttribute('aria-label', localize('voltTrackers.dialog.openLink', "Open {0} in your browser", target.label));
			setAgentTooltip(anchor, localize('voltTrackers.dialog.openLink', "Open {0} in your browser", target.label));
		}
	}

	private setHead(logo: HTMLElement, title: string, subtitle: string, site: ITrackerConnectLink | undefined): void {
		this.logo.replaceChildren(logo);
		if (this.title.textContent !== title) {
			this.title.textContent = title;
		}
		if (this.subtitle.textContent !== subtitle) {
			this.subtitle.textContent = subtitle;
		}
		this.siteUrl = site?.url;
		this.setLink(this.site, this.siteLabel, site);
	}

	//#endregion

	//#region Which tracker

	private renderPick(): void {
		const plug = $('span.volt-tracker-logo');
		plug.appendChild(renderIcon(Codicon.plug));
		this.setHead(plug, localize('voltTrackers.dialog.pickTitle', "Connect a Tracker"), localize('voltTrackers.dialog.pickLead', "Volt lists its work in Fleet and starts agents on it."), undefined);

		const connections = this.trackers.connections;
		const describe = (provider: VoltTicketProvider) => {
			const mine = connections.filter(connection => connection.provider === provider);
			if (mine.length) {
				return { connected: true, text: localize('voltTrackers.dialog.connectedAs', "Connected as {0}", mine.map(trackerAccountLabel).join(', ')) };
			}
			// "Merge (Zendesk, ...)": what is behind it says more here than how it signs in.
			return { connected: false, text: /\((.+)\)$/.exec(VOLT_TICKET_PROVIDER_LABELS[provider])?.[1] ?? trackerSignInHint(provider) };
		};

		const host = append(this.body, $('.volt-tracker-connect-list'));
		// Room for the head and the foot: the list scrolls when the window is short.
		const height = Math.max(PICK_ROW_HEIGHT * 3, Math.min(VOLT_TICKET_PROVIDERS.length * PICK_ROW_HEIGHT, getWindow(host).innerHeight - 220));
		host.style.height = `${height}px`;
		const list = this.viewStore.add(this.instantiationService.createInstance(WorkbenchList<VoltTicketProvider>, 'voltTrackerConnectPick', host, new PickDelegate(), [new PickRenderer(describe)], {
			identityProvider: { getId: (provider: VoltTicketProvider) => provider },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTrackers.dialog.pickAria', "Trackers to connect"),
				getAriaLabel: (provider: VoltTicketProvider) => `${trackerName(provider)}: ${describe(provider).text}`,
			},
		}));
		list.layout(height, host.clientWidth || undefined);
		list.splice(0, 0, [...VOLT_TICKET_PROVIDERS]);
		this.viewStore.add(list.onDidOpen(e => {
			if (e.element) {
				this.choose(e.element, true);
			}
		}));
		list.setFocus([0]);
		list.domFocus();

		this.button(this.footer, 'ghost', localize('voltTrackers.dialog.manage', "Manage in Settings"), () => {
			this.close();
			void this.commandService.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID);
		});
		const buttons = append(this.footer, $('.volt-tracker-connect-buttons'));
		this.button(buttons, 'secondary', localize('voltTrackers.dialog.cancel', "Cancel"), () => this.close());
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

	private renderForm(): void {
		const form = this.form();
		this.method = form.method;

		if (form.methods.length > 1) {
			const row = append(this.body, $('.volt-tracker-connect-method'));
			append(row, $('.volt-tracker-connect-label')).textContent = localize('voltTrackers.dialog.signInWith', "Sign in with");
			createVoltDropdown(row, this.contextViewService, {
				ariaLabel: localize('voltTrackers.dialog.signInWith', "Sign in with"),
				value: form.method,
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
			const block = append(this.body, $('.volt-tracker-connect-field.hidden'));
			const label = append(block, $('label.volt-tracker-connect-label')) as HTMLLabelElement;
			const row = append(block, $('.volt-tracker-connect-input'));
			const input = append(row, $('input.volt-customize-dialog-input')) as HTMLInputElement;
			input.id = `volt-tracker-connect-${id}`;
			label.htmlFor = input.id;
			input.spellcheck = false;
			input.autocomplete = 'off';
			input.value = this.values[id] ?? '';
			const reveal = append(row, $('button.volt-tracker-connect-reveal')) as HTMLButtonElement;
			reveal.type = 'button';
			reveal.appendChild(renderIcon(Codicon.eye));
			const hint = append(block, $('.volt-tracker-connect-hint'));
			hint.id = `${input.id}-hint`;
			input.setAttribute('aria-describedby', hint.id);
			const link = append(block, $('a.volt-tracker-connect-link')) as HTMLAnchorElement;
			const linkLabel = append(link, $('span'));
			link.appendChild(renderIcon(Codicon.linkExternal));
			const problem = append(block, $('.volt-tracker-connect-problem'));
			problem.setAttribute('role', 'alert');
			this.fields.set(id, { block, label, input, reveal, hint, link, linkLabel, problem });

			this.viewStore.add(addDisposableListener(input, 'input', () => {
				this.values = { ...this.values, [id]: input.value };
				problem.textContent = '';
				block.classList.remove('invalid');
				if (this.error) {
					this.error.textContent = '';
				}
				this.syncForm();
			}));
			this.viewStore.add(addDisposableListener(reveal, 'click', () => {
				const shown = input.type === 'password';
				input.type = shown ? 'text' : 'password';
				reveal.replaceChildren(renderIcon(shown ? Codicon.eyeClosed : Codicon.eye));
				this.labelReveal(reveal, !shown);
				input.focus();
			}));
			this.linkBehavior(link, () => this.form().fields.find(field => field.id === id)?.link?.url, this.viewStore);
		}

		this.note = append(this.body, $('.volt-tracker-connect-note.hidden'));
		this.error = append(this.body, $('.volt-customize-dialog-error.volt-tracker-connect-error'));
		this.error.setAttribute('role', 'alert');
		this.keychain = append(this.body, $('.volt-tracker-connect-keychain.hidden'));
		this.keychain.appendChild(renderIcon(Codicon.lock));
		append(this.keychain, $('span')).textContent = localize('voltTrackers.dialog.keychain', "Kept in your system keychain. This window only ever sees who is connected.");

		this.button(this.footer, 'ghost', localize('voltTrackers.dialog.guide', "Setup Guide"), () => void this.openerService.open(URI.parse(SETUP_GUIDE), { openExternal: true }));
		const buttons = append(this.footer, $('.volt-tracker-connect-buttons'));
		this.cancelButton = this.button(buttons, 'secondary', '', () => this.waiting ? this.waiting.complete(undefined) : this.close());
		this.submitButton = this.button(buttons, 'primary', '', () => void this.submit());

		this.syncForm();
		this.focusForm();
	}

	private labelReveal(reveal: HTMLButtonElement, hidden: boolean): void {
		const text = hidden ? localize('voltTrackers.dialog.show', "Show") : localize('voltTrackers.dialog.hide', "Hide");
		reveal.setAttribute('aria-label', text);
		setAgentTooltip(reveal, text);
	}

	/** Brings what is on screen in line with what was typed, in place: no box is rebuilt while it is typed in. */
	private syncForm(): void {
		const form = this.form();
		this.setHead(trackerLogo(form.provider, 36), form.title, form.subtitle, form.site);
		for (const id of TRACKER_CONNECT_FIELDS) {
			const parts = this.fields.get(id);
			if (!parts) {
				continue;
			}
			const field = form.fields.find(item => item.id === id);
			parts.block.classList.toggle('hidden', !field);
			if (!field) {
				continue;
			}
			if (parts.label.textContent !== field.label) {
				parts.label.textContent = field.label;
			}
			parts.input.placeholder = field.placeholder ?? '';
			if (!!field.secret !== parts.block.classList.contains('secret')) {
				parts.block.classList.toggle('secret', !!field.secret);
				parts.input.type = field.secret ? 'password' : 'text';
				parts.input.autocomplete = field.secret ? 'new-password' : 'off';
				this.labelReveal(parts.reveal, true);
			}
			if (parts.hint.textContent !== (field.hint ?? '')) {
				parts.hint.textContent = field.hint ?? '';
			}
			parts.hint.classList.toggle('hidden', !field.hint);
			this.setLink(parts.link, parts.linkLabel, field.link);
			parts.input.disabled = this.busy;
		}
		if (this.note) {
			const text = this.waiting ? localize('voltTrackers.dialog.waiting', "Waiting for {0} in your browser. Finish signing in there: this closes by itself.", trackerName(form.provider)) : form.note ?? '';
			if (this.note.textContent !== text) {
				this.note.textContent = text;
			}
			this.note.classList.toggle('hidden', !text);
		}
		this.keychain?.classList.toggle('hidden', !form.fields.some(field => field.secret));
		if (this.submitButton) {
			this.submitButton.label = this.waiting ? `$(loading~spin) ${localize('voltTrackers.dialog.waitingButton', "Waiting for Browser")}`
				: this.busy ? `$(loading~spin) ${localize('voltTrackers.dialog.connecting', "Connecting")}` : form.submitLabel;
			this.submitButton.enabled = !this.busy;
		}
		if (this.cancelButton) {
			this.cancelButton.label = this.waiting ? localize('voltTrackers.dialog.stopWaiting', "Stop Waiting") : localize('voltTrackers.dialog.cancel', "Cancel");
			this.cancelButton.enabled = !this.busy || !!this.waiting;
		}
		this.back.disabled = this.busy;
		this.dialog.classList.toggle('busy', this.busy);
	}

	/** The first empty box, or the first box, or the dialog when the form has none. */
	private focusForm(): void {
		const shown = TRACKER_CONNECT_FIELDS.map(id => this.fields.get(id)).filter((parts): parts is IFieldParts => !!parts && !parts.block.classList.contains('hidden'));
		(shown.find(parts => !parts.input.value)?.input ?? shown[0]?.input ?? this.submitButton?.element ?? this.dialog).focus();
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
				parts.block.classList.add('invalid');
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
					throw new Error(localize('voltTrackers.dialog.noBrowser', "Volt has no browser sign-in for {0} in this build. Use a token instead.", trackerName(form.provider)));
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
		const name = trackerName(connection.provider);
		const containers = trackerContainersLabel(connection.provider);
		this.back.classList.add('hidden');
		const logo = trackerLogo(connection.provider, 36);
		logo.classList.add('with-check');
		append(logo, $('span.volt-tracker-connect-check')).appendChild(renderIcon(Codicon.check));
		this.setHead(logo, localize('voltTrackers.dialog.doneTitle', "{0} connected", name), localize('voltTrackers.dialog.doneAs', "Signed in as {0} on {1}", trackerAccountLabel(connection), connection.host), undefined);

		const next = append(this.body, $('.volt-tracker-connect-next'));
		next.setAttribute('role', 'status');
		next.textContent = localize('voltTrackers.dialog.doneNext', "Next, choose which {0} Volt lists. You can change this any time in Settings, under Integrations.", containers.toLowerCase());

		append(this.footer, $('span'));
		const buttons = append(this.footer, $('.volt-tracker-connect-buttons'));
		this.button(buttons, 'secondary', localize('voltTrackers.dialog.done', "Done"), () => this.close());
		const choose = this.button(buttons, 'primary', localize('voltTrackers.dialog.choose', "Choose {0}", containers), () => {
			this.close();
			void this.commandService.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, connection.id);
		});
		choose.element.focus();
	}

	//#endregion

	private onKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			if (this.waiting) {
				this.waiting.complete(undefined);
			} else if (!this.busy) {
				this.close();
			}
		} else if (e.key === 'Enter' && !e.isComposing && isHTMLElement(e.target) && e.target.tagName === 'INPUT') {
			e.preventDefault();
			e.stopPropagation();
			void this.submit();
		} else if (e.key === 'Tab') {
			// Focus stays in the dialog.
			const stops = [...this.dialog.querySelectorAll<HTMLElement>('input, button, a[role="link"], a.monaco-button, .monaco-list')]
				.filter(element => element.offsetParent && element.tabIndex >= 0 && !element.classList.contains('disabled') && !(element as HTMLButtonElement).disabled);
			const at = stops.indexOf(getActiveElement() as HTMLElement);
			if (stops.length && (e.shiftKey ? at <= 0 : at === stops.length - 1)) {
				e.preventDefault();
				stops[e.shiftKey ? stops.length - 1 : 0].focus();
			}
		}
	}
}
