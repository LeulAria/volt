/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import './channelConnectDialog.css';
import { $, addDisposableListener, append, getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IVoltChannelCatalogEntry, IVoltChannelConnection, IVoltChannelsService, IVoltChannelsState } from '../../../../../platform/voltChannels/common/voltChannelsService.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { renderChannelIcon } from './channelBrandIcons.js';
import { CHANNEL_PEOPLE_COMMAND_ID, channelDocsUrl, channelNextStep, channelPills, channelStatus, forgetsPeople, IChannelPill, missingChannelField, pendingPeople } from './channelModel.js';

/** When the form opens from the list of apps: it shows in the list's overlay, with a way back. */
export interface IChannelFormHost {
	readonly overlay: HTMLElement;
	/** Back to the list of apps. */
	back(): void;
	/** Closes the list too. */
	close(): void;
}

/** An app's badges as small pills. */
export function renderChannelPills(parent: HTMLElement, pills: readonly IChannelPill[]): void {
	for (const pill of pills) {
		const element = append(parent, $(`span.volt-channel-pill.${pill.kind}`));
		const icon = pill.kind === 'outbound' ? Codicon.globe : pill.kind === 'webhook' ? Codicon.radioTower : undefined;
		if (icon) {
			append(element, $(ThemeIcon.asCSSSelector(icon))).setAttribute('aria-hidden', 'true');
		}
		append(element, $('span')).textContent = pill.label;
	}
}

/**
 * One chat app: what to paste to connect it, and once it is connected, how it is doing. The same
 * dialog opens from the list of apps and from the app's row in the Library.
 */
export class ChannelConnectDialog extends Disposable {

	private readonly dialog: HTMLElement;
	private readonly status: HTMLElement;
	private readonly statusLabel: HTMLElement;
	private readonly statusProblem: HTMLElement;
	private readonly address: HTMLElement;
	private readonly addressValue: HTMLElement;
	private readonly form: HTMLElement;
	private readonly next: HTMLElement;
	private readonly forgets: HTMLElement;
	private readonly error: HTMLElement;
	private readonly inputs = new Map<string, HTMLInputElement>();

	private readonly close: Button;
	private readonly people: Button;
	private readonly edit: Button;
	private readonly submitButton: Button;

	private connection: IVoltChannelConnection | undefined;
	/** The fields show: before connecting, and again after Edit. */
	private editing: boolean;
	private busy = false;
	private defaultProject: string;
	private reads = 0;
	private readonly previousFocus = getActiveElement();

	constructor(
		host: HTMLElement,
		private readonly entry: IVoltChannelCatalogEntry,
		state: IVoltChannelsState,
		private readonly embed: IChannelFormHost | undefined,
		@IVoltChannelsService private readonly channels: IVoltChannelsService,
		@IVoltSessionContextService sessionContext: IVoltSessionContextService,
		@IContextViewService contextViewService: IContextViewService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IOpenerService openerService: IOpenerService,
		@ICommandService commandService: ICommandService,
	) {
		super();
		this.connection = state.connections.find(({ kind }) => kind === entry.kind);
		this.editing = !this.connection || this.connection.state.kind === 'error';
		this.defaultProject = this.connection?.defaultProject ?? '';

		const overlay = embed?.overlay ?? append(host, $('.volt-customize-dialog-overlay'));
		this.dialog = append(overlay, $('.volt-customize-dialog.volt-channel-dialog.volt-channel-form'));
		this._register(toDisposable(() => {
			// In the list's overlay the list puts focus back itself.
			if (embed) {
				this.dialog.remove();
				return;
			}
			overlay.remove();
			if (isHTMLElement(this.previousFocus) && this.previousFocus.isConnected) {
				this.previousFocus.focus();
			}
		}));
		this.dialog.classList.toggle('embedded', !!embed);
		this.dialog.setAttribute('role', 'dialog');
		this.dialog.setAttribute('aria-modal', 'true');
		this.dialog.setAttribute('aria-label', entry.label);
		this.dialog.tabIndex = -1;

		const header = append(this.dialog, $('.volt-channel-dialog-header'));
		if (embed) {
			const back = this.button(header, 'ghost', '', () => embed.back());
			back.icon = Codicon.arrowLeft;
			back.element.classList.add('volt-channel-dialog-back');
			back.element.setAttribute('aria-label', localize('voltChannels.back', "Back to all chat apps"));
			back.setTitle(localize('voltChannels.back', "Back to all chat apps"));
		}
		renderChannelIcon(header, entry.kind).classList.add('selected');
		const heading = append(header, $('.volt-channel-dialog-heading'));
		const title = append(heading, $('.volt-customize-dialog-title'));
		append(title, $('span.volt-channel-dialog-name')).textContent = entry.label;
		renderChannelPills(append(title, $('span.volt-channel-pills')), channelPills(entry));
		append(heading, $('.volt-channel-dialog-description')).textContent = entry.description;

		const body = append(this.dialog, $('.volt-customize-dialog-body'));

		this.status = append(body, $('.volt-channel-dialog-status'));
		this.status.setAttribute('role', 'status');
		append(this.status, $('span.volt-channel-dialog-dot')).setAttribute('aria-hidden', 'true');
		const words = append(this.status, $('.volt-channel-dialog-status-words'));
		this.statusLabel = append(words, $('div'));
		this.statusProblem = append(words, $('.volt-channel-dialog-hint'));

		this.address = append(body, $('.volt-channel-dialog-block'));
		append(this.address, $('.volt-channel-dialog-label')).textContent = localize('voltChannels.address', "Webhook address");
		append(this.address, $('.volt-channel-dialog-hint')).textContent = localize('voltChannels.addressHint', "Enter it in {0}'s console. It is a password: who knows it can send to it.", entry.label);
		const addressRow = append(this.address, $('.volt-channel-dialog-copy-row'));
		this.addressValue = append(addressRow, $('code'));
		this.copyButton(addressRow, () => this.connection?.webhook?.url ?? '', localize('voltChannels.copyAddress', "Copy webhook address"));

		this.form = append(body, $('.volt-channel-dialog-form'));
		if (entry.manifest) {
			const block = append(this.form, $('.volt-channel-dialog-block'));
			append(block, $('.volt-channel-dialog-label')).textContent = localize('voltChannels.manifest', "App manifest");
			append(block, $('.volt-channel-dialog-hint')).textContent = localize('voltChannels.manifestHint', "Create an app from a manifest in {0} and paste this. It sets the permissions Volt needs.", entry.label);
			const row = append(block, $('.volt-channel-dialog-copy-row'));
			const manifest = append(row, $('pre'));
			manifest.textContent = entry.manifest;
			manifest.tabIndex = 0;
			manifest.setAttribute('aria-label', localize('voltChannels.manifest', "App manifest"));
			this.copyButton(row, () => entry.manifest ?? '', localize('voltChannels.copyManifest', "Copy app manifest"));
		}
		for (const field of entry.fields) {
			const block = append(this.form, $('label.volt-channel-dialog-block'));
			append(block, $('.volt-channel-dialog-label')).textContent = field.optional ? localize('voltChannels.optional', "{0} (optional)", field.label) : field.label;
			const input = append(block, $('input.volt-customize-dialog-input')) as HTMLInputElement;
			input.type = field.secret ? 'password' : 'text';
			input.autocomplete = field.secret ? 'new-password' : 'off';
			input.spellcheck = false;
			input.value = field.secret ? '' : this.connection?.values[field.id] ?? field.default ?? '';
			input.placeholder = field.placeholder ?? '';
			input.setAttribute('aria-label', field.label);
			if (field.description) {
				input.setAttribute('aria-description', field.description);
				append(block, $('.volt-channel-dialog-hint')).textContent = field.description;
			}
			this._register(addDisposableListener(input, 'input', () => {
				this.error.textContent = '';
				input.removeAttribute('aria-invalid');
				this.render();
			}));
			this.inputs.set(field.id, input);
		}
		this.forgets = append(this.form, $('.volt-channel-dialog-hint'));
		this.forgets.textContent = localize('voltChannels.forgets', "Another server or account means other people, so Volt forgets who you approved and the threads it knows.");

		const projects = sessionContext.projects.filter(project => !project.scratch);
		const project = append(body, $('.volt-channel-dialog-block'));
		append(project, $('.volt-channel-dialog-label')).textContent = localize('voltChannels.defaultProject', "Default project");
		append(project, $('.volt-channel-dialog-hint')).textContent = localize('voltChannels.defaultProjectHint', "Where new work goes when a message names no project.");
		createVoltDropdown(project, contextViewService, {
			ariaLabel: localize('voltChannels.defaultProject', "Default project"),
			value: this.defaultProject,
			options: [
				{ id: '', label: localize('voltChannels.askProject', "None: Volt asks in the app") },
				...projects.map(({ id, displayName }) => ({ id, label: displayName })),
				// Kept as it is until the user picks another.
				...(this.defaultProject && !projects.some(({ id }) => id === this.defaultProject) ? [{ id: this.defaultProject, label: localize('voltChannels.projectClosed', "A project that is not open now") }] : []),
			],
			onChange: id => {
				this.defaultProject = id;
				if (this.connection) {
					this.run(() => this.channels.setDefaultProject(entry.kind, id || undefined));
				}
			},
		}, this._store);

		this.next = append(body, $('.volt-customize-dialog-subtitle'));
		this.error = append(body, $('.volt-customize-dialog-error'));
		this.error.setAttribute('role', 'alert');

		const footer = append(this.dialog, $('.volt-customize-dialog-footer'));
		const guide = this._register(createVoltButton(footer, 'ghost', { supportIcons: true, title: channelDocsUrl(entry) }));
		guide.label = `$(book) ${localize('voltChannels.setupGuide', "Setup Guide")}`;
		guide.element.classList.add('volt-channel-dialog-link');
		this._register(guide.onDidClick(() => void openerService.open(URI.parse(channelDocsUrl(entry)))));
		const buttons = append(footer, $('.volt-channel-dialog-buttons'));
		this.close = this.button(buttons, 'secondary', '', () => this.closeAll());
		this.people = this.button(buttons, 'secondary', '', () => void commandService.executeCommand(CHANNEL_PEOPLE_COMMAND_ID, entry.kind));
		this.edit = this.button(buttons, 'secondary', localize('voltChannels.edit', "Edit"), () => {
			this.editing = true;
			this.render();
			this.focus();
		});
		this.submitButton = this.button(buttons, 'primary', '', () => void this.submit());

		this._register(addDisposableListener(this.dialog, 'keydown', e => this.onKeyDown(e)));
		this._register(addDisposableListener(overlay, 'mousedown', e => {
			// What was typed is not lost to a click beside the dialog.
			if (e.target === overlay && ![...this.inputs.values()].some(input => input.type === 'password' && input.value)) {
				e.preventDefault();
				this.closeAll();
			}
		}));
		this._register(channels.onDidChange(() => void this.refresh()));
		this.render(state);
		this.focus();
		// Something may have changed since the caller read it.
		void this.refresh();
	}

	/** Closes the form, and the list it came from. */
	private closeAll(): void {
		if (this.embed) {
			this.embed.close();
		} else {
			this.dispose();
		}
	}

	private button(parent: HTMLElement, kind: VoltButtonKind, label: string, run: () => void): Button {
		const button = this._register(createVoltButton(parent, kind));
		button.label = label;
		this._register(button.onDidClick(run));
		return button;
	}

	private copyButton(parent: HTMLElement, text: () => string, ariaLabel: string): void {
		const copy = localize('voltChannels.copy', "Copy");
		const reset = this._register(new MutableDisposable());
		const button = this.button(parent, 'secondary', copy, () => this.run(async () => {
			await this.clipboard.writeText(text());
			button.label = localize('voltChannels.copied', "Copied");
			reset.value = disposableTimeout(() => button.label = copy, 1500);
		}));
		button.element.setAttribute('aria-label', ariaLabel);
	}

	private focus(): void {
		const first = this.editing ? this.inputs.values().next().value : undefined;
		(first ?? this.dialog).focus();
	}

	private values(): Record<string, string> {
		return Object.fromEntries([...this.inputs].map(([id, input]) => [id, input.value]));
	}

	private async refresh(): Promise<void> {
		const read = ++this.reads;
		try {
			const state = await this.channels.getState();
			if (read === this.reads && !this._store.isDisposed) {
				this.connection = state.connections.find(({ kind }) => kind === this.entry.kind);
				if (!this.connection) {
					this.editing = true;
				}
				this.render(state);
			}
		} catch (error) {
			this.fail(error);
		}
	}

	/** Shows what is known now. Without `state` only what the form itself decides. */
	private render(state?: IVoltChannelsState): void {
		const { connection } = this;
		const status = connection && channelStatus(connection);
		this.status.classList.toggle('hidden', !status);
		this.status.classList.toggle('ok', status?.tone === 'ok');
		this.status.classList.toggle('needs-you', status?.tone === 'needsYou');
		// A live region: only a change may be read out.
		setText(this.statusLabel, status?.label ?? '');
		setText(this.statusProblem, status?.problem ?? '');
		this.address.classList.toggle('hidden', !connection?.webhook?.url);
		setText(this.addressValue, connection?.webhook?.url ?? '');

		this.form.classList.toggle('hidden', !this.editing);
		this.forgets.classList.toggle('hidden', !forgetsPeople(this.entry.fields, this.values(), connection));
		for (const field of this.entry.fields) {
			if (field.secret && connection) {
				this.inputs.get(field.id)!.placeholder = localize('voltChannels.secretSaved', "Saved. Leave empty to keep it.");
			}
		}

		if (state) {
			const waiting = pendingPeople(state, this.entry.kind).length;
			this.people.label = waiting ? localize('voltChannels.peopleWaiting', "People ({0} waiting)", waiting) : localize('voltChannels.people', "People");
			const known = state.people.some(person => person.kind === this.entry.kind);
			setText(this.next, status?.tone === 'ok' && !known ? channelNextStep(this.entry) : '');
			this.next.classList.toggle('hidden', !this.next.textContent);
		}
		this.people.element.classList.toggle('hidden', !connection);
		this.edit.element.classList.toggle('hidden', this.editing);
		this.submitButton.element.classList.toggle('hidden', !this.editing);
		this.submitButton.label = connection ? localize('voltChannels.reconnect', "Save and Reconnect") : localize('voltChannels.connect', "Connect");
		this.submitButton.enabled = !this.busy;
		this.close.label = connection ? localize('voltChannels.close', "Close") : localize('voltChannels.cancel', "Cancel");
		this.dialog.classList.toggle('busy', this.busy);
	}

	private async submit(): Promise<void> {
		if (this.busy || !this.editing) {
			return;
		}
		const values = this.values();
		const missing = missingChannelField(this.entry.fields, values, !!this.connection);
		if (missing) {
			this.error.textContent = localize('voltChannels.missing', "Enter a value for {0}.", missing.label);
			const input = this.inputs.get(missing.id);
			input?.setAttribute('aria-invalid', 'true');
			input?.focus();
			return;
		}
		this.busy = true;
		this.error.textContent = '';
		this.render();
		try {
			await this.channels.connect(this.entry.kind, values, this.defaultProject ? { defaultProject: this.defaultProject } : undefined);
			if (this._store.isDisposed) {
				return;
			}
			// Secrets do not stay in the page.
			for (const field of this.entry.fields) {
				if (field.secret) {
					this.inputs.get(field.id)!.value = '';
				}
			}
			this.editing = false;
			this.dialog.focus();
			await this.refresh();
		} catch (error) {
			this.fail(error);
		} finally {
			this.busy = false;
			if (!this._store.isDisposed) {
				this.render();
			}
		}
	}

	private run(work: () => Promise<void>): void {
		this.error.textContent = '';
		work().catch(error => this.fail(error));
	}

	private fail(error: unknown): void {
		if (!this._store.isDisposed) {
			this.error.textContent = error instanceof Error ? error.message : String(error);
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			this.closeAll();
		} else if (e.key === 'Enter' && !e.isComposing && isHTMLElement(e.target) && e.target.tagName === 'INPUT') {
			e.preventDefault();
			e.stopPropagation();
			void this.submit();
		} else if (e.key === 'Tab') {
			// Focus stays in the dialog.
			const stops = [...this.dialog.querySelectorAll<HTMLElement>('input, button, pre, a.monaco-button')].filter(element => element.offsetParent && element.tabIndex >= 0 && !element.classList.contains('disabled'));
			const at = stops.indexOf(getActiveElement() as HTMLElement);
			if (stops.length && (e.shiftKey ? at <= 0 : at === stops.length - 1)) {
				e.preventDefault();
				stops[e.shiftKey ? stops.length - 1 : 0].focus();
			}
		}
	}
}

function setText(element: HTMLElement, text: string): void {
	if (element.textContent !== text) {
		element.textContent = text;
	}
	element.classList.toggle('hidden', !text);
}
