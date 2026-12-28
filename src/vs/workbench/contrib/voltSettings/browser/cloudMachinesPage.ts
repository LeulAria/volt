/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, disposableWindowInterval, getWindow } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { IManagedHover } from '../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename, joinPath } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { getInputBoxStyle } from '../../../../platform/theme/browser/defaultStyles.js';
import { CloudConnectMethod, CloudConnectVia, ICloudMachine, ICloudSetupCheck, ICloudSetupStatus, IVoltCloudService } from '../../../../platform/voltCloud/common/voltCloud.js';
import { connectViaDescription, connectViaLabel, describeMachineLink, VOLT_RELAY_CONNECT_COMMAND, describeMachine, isLiveMachine, isMachineUsable, machineLabel, normalizeLifetimeHours, VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, VOLT_CLOUD_LIFETIME_HOURS, VOLT_CLOUD_LIFETIME_NEVER, VOLT_CLOUD_OPEN_MACHINE_COMMAND_ID, VOLT_CLOUD_TERMINATE_COMMAND_ID } from '../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { settingsTextInputBackground, settingsTextInputBorder, settingsTextInputForeground } from '../../preferences/common/settingsEditorColorRegistry.js';
import { createVoltButton, VoltButtonKind } from '../../voltAgent/browser/chrome/voltButton.js';
import { createAwsIcon } from '../../voltAgent/browser/cloud/cloudIcons.js';
import { createVoltDropdown, IVoltDropdownOption } from '../../voltAgent/browser/ui/dropdown/voltDropdown.js';

export interface ICloudMachinesPageHost {
	/** Cleared before every render of the page. */
	readonly store: DisposableStore;
	target(): HTMLElement;
	sectionLabel(label: string): void;
	settingsGroup(): HTMLElement;
	settingRow(parent: HTMLElement, title: string, desc: string | undefined, renderControl?: (host: HTMLElement) => void): HTMLElement;
	/** The page is the one on screen. */
	isCurrent(): boolean;
	rerender(): void;
}

const REGIONS = ['us-east-1', 'us-east-2', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-southeast-1', 'ap-northeast-1'];
const DEVICE_AGENT_COMMAND = 'npx volt-run --host 0.0.0.0';
const TAILSCALE_OAUTH_URL = 'https://login.tailscale.com/admin/settings/oauth';
const TAILSCALE_KEYS_URL = 'https://login.tailscale.com/admin/settings/keys';
const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
const AWS_CLI_URL = 'https://aws.amazon.com/cli/';
/** The tag a join key must carry (TAILSCALE_WORKER_TAG in the main process). */
const TAILSCALE_WORKER_TAG = 'tag:volt-worker';

const CHECK_ROW_HEIGHT = 32;
/** A row that needs attention: the name, and one line saying what to do. */
const CHECK_FIX_ROW_HEIGHT = 50;
const MACHINE_ROW_HEIGHT = 48;

/** "•••6859": enough of the account to recognise it, not enough to copy from a screenshot. */
function maskAccount(account: string): string {
	return `•••${account.slice(-4)}`;
}

/** A Volt button drawn outlined, with a codicon before its label. */
function actionButton(store: DisposableStore, parent: HTMLElement, icon: ThemeIcon, label: string, kind: VoltButtonKind = 'secondary', small = false): Button {
	const button = store.add(createVoltButton(parent, kind, { supportIcons: true }));
	button.element.classList.add('volt-cloud-outlined');
	button.element.classList.toggle('volt-button-small', small);
	button.label = `$(${icon.id}) ${label}`;
	return button;
}

// Setup checks

interface ICheckAction {
	readonly icon: ThemeIcon;
	readonly label: string;
	run(): void;
}

function needsFix(check: ICloudSetupCheck): boolean {
	return !check.ok && !!check.fix;
}

function checkStateLabel(check: ICloudSetupCheck): string {
	return check.ok
		? localize('voltCloud.checkPassed', "Passed")
		: check.optional ? localize('voltCloud.checkOptional', "Optional, not set up") : localize('voltCloud.checkFailed', "Needs attention");
}

/** The short status on the right: what was found, and that a failing check is optional. */
function checkStatus(check: ICloudSetupCheck): string {
	const detail = check.detail ?? '';
	return !check.ok && check.optional
		? detail ? localize('voltCloud.checkOptionalDetail', "{0} (optional)", detail) : localize('voltCloud.checkOptionalOnly', "Optional")
		: detail;
}

/** Everything about a check, for its hover: the long explanation never sits in the row. */
function checkHover(check: ICloudSetupCheck): string {
	const status = checkStatus(check);
	return [status ? `${check.label}: ${status}` : check.label, check.ok ? undefined : check.fix, check.help].filter(Boolean).join('\n\n');
}

class CheckDelegate implements IListVirtualDelegate<ICloudSetupCheck> {
	getHeight(check: ICloudSetupCheck): number {
		return needsFix(check) ? CHECK_FIX_ROW_HEIGHT : CHECK_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return CheckRenderer.TEMPLATE_ID;
	}
}

interface ICheckTemplate {
	readonly store: DisposableStore;
	readonly element: DisposableStore;
	readonly row: HTMLElement;
	readonly hover: IManagedHover;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly detail: HTMLElement;
	readonly fix: HTMLElement;
	readonly action: Button;
}

class CheckRenderer implements IListRenderer<ICloudSetupCheck, ICheckTemplate> {
	static readonly TEMPLATE_ID = 'voltCloudCheck';
	readonly templateId = CheckRenderer.TEMPLATE_ID;

	constructor(private readonly hoverService: IHoverService, private readonly actionOf: (check: ICloudSetupCheck) => ICheckAction | undefined) { }

	renderTemplate(container: HTMLElement): ICheckTemplate {
		const store = new DisposableStore();
		const row = append(container, $('.volt-cloud-check-row'));
		const icon = append(row, $('span.volt-cloud-check-icon'));
		const copy = append(row, $('.volt-cloud-check-copy'));
		const label = append(copy, $('.volt-cloud-check-label'));
		const fix = append(copy, $('.volt-cloud-check-fix'));
		const detail = append(row, $('span.volt-cloud-check-detail'));
		const action = actionButton(store, append(row, $('.volt-cloud-check-action')), Codicon.arrowRight, '', 'secondary', true);
		return {
			store,
			element: store.add(new DisposableStore()),
			row,
			hover: store.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), row, '')),
			icon, label, detail, fix, action,
		};
	}

	renderElement(check: ICloudSetupCheck, _index: number, template: ICheckTemplate): void {
		template.element.clear();
		const state = check.ok ? 'pass' : check.optional ? 'warning' : 'error';
		template.icon.className = `volt-cloud-check-icon ${state}`;
		template.icon.replaceChildren(renderIcon(check.ok ? Codicon.pass : check.optional ? Codicon.warning : Codicon.error));
		template.label.textContent = check.label;
		template.detail.textContent = checkStatus(check);
		const fix = needsFix(check);
		template.row.classList.toggle('with-fix', fix);
		template.fix.textContent = fix ? check.fix ?? '' : '';
		template.fix.style.display = fix ? '' : 'none';
		template.hover.update(checkHover(check));

		const action = this.actionOf(check);
		template.action.element.style.display = action ? '' : 'none';
		if (action) {
			template.action.label = `$(${action.icon.id}) ${action.label}`;
			template.element.add(template.action.onDidClick(() => action.run()));
		}
	}

	disposeElement(_check: ICloudSetupCheck, _index: number, template: ICheckTemplate): void {
		template.element.clear();
	}

	disposeTemplate(template: ICheckTemplate): void {
		template.store.dispose();
	}
}

/** One choice of a radio group: a title, an optional tag after it, and one line under it. */
interface IRadioOption<T extends string> {
	readonly id: T;
	readonly title: string;
	readonly badge?: string;
	readonly desc: string;
}

// Machines

interface IMachineActions {
	open(machine: ICloudMachine): void;
	stop(machine: ICloudMachine, button: Button): void;
	resume(machine: ICloudMachine, button: Button): void;
	extend(machine: ICloudMachine, button: Button): void;
	terminate(machine: ICloudMachine): void;
}

class MachineDelegate implements IListVirtualDelegate<ICloudMachine> {
	getHeight(): number {
		return MACHINE_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return MachineRenderer.TEMPLATE_ID;
	}
}

interface IMachineTemplate {
	readonly store: DisposableStore;
	readonly element: DisposableStore;
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly desc: HTMLElement;
	readonly open: Button;
	readonly power: Button;
	readonly extend: Button;
	readonly terminate: Button;
}

function describeMachineRow(machine: ICloudMachine): string {
	return [describeMachine(machine, Date.now()), machine.region, isLiveMachine(machine.state) ? describeMachineLink(machine) : undefined].filter(Boolean).join(' · ');
}

class MachineRenderer implements IListRenderer<ICloudMachine, IMachineTemplate> {
	static readonly TEMPLATE_ID = 'voltCloudMachine';
	readonly templateId = MachineRenderer.TEMPLATE_ID;

	constructor(private readonly actions: IMachineActions) { }

	renderTemplate(container: HTMLElement): IMachineTemplate {
		const store = new DisposableStore();
		const row = append(container, $('.volt-cloud-machine-row'));
		const icon = append(row, $('span.volt-cloud-machine-icon'));
		const copy = append(row, $('.volt-cloud-machine-copy'));
		const label = append(copy, $('.volt-cloud-machine-label'));
		const desc = append(copy, $('.volt-cloud-machine-desc'));
		const actions = append(row, $('.volt-cloud-machine-actions'));
		return {
			store,
			element: store.add(new DisposableStore()),
			row, icon, label, desc,
			open: actionButton(store, actions, Codicon.window, localize('voltCloud.openWindow', "Open Window"), 'secondary', true),
			power: actionButton(store, actions, Codicon.debugPause, localize('voltCloud.stop', "Stop"), 'secondary', true),
			extend: actionButton(store, actions, Codicon.watch, localize('voltCloud.extend', "Extend 1h"), 'secondary', true),
			terminate: actionButton(store, actions, Codicon.trash, localize('voltCloud.terminate', "Terminate"), 'danger', true),
		};
	}

	renderElement(machine: ICloudMachine, _index: number, template: IMachineTemplate): void {
		template.element.clear();
		template.row.classList.toggle('ended', !isLiveMachine(machine.state));
		template.icon.replaceChildren(machine.provider === 'aws' ? createAwsIcon(18) : renderIcon(Codicon.vm));
		template.label.textContent = machineLabel(machine);
		template.desc.textContent = describeMachineRow(machine);

		const live = isLiveMachine(machine.state);
		const usable = isMachineUsable(machine.state);
		const stopped = machine.state === 'stopped';
		const show = (button: Button, visible: boolean) => {
			button.element.style.display = visible ? '' : 'none';
			button.enabled = true;
		};
		show(template.open, usable);
		show(template.power, usable || stopped);
		// A machine set to Never has no deadline to move.
		show(template.extend, (usable || stopped) && machine.expiresAt !== undefined);
		show(template.terminate, live && machine.state !== 'terminating');
		template.power.label = stopped
			? `$(${Codicon.debugStart.id}) ${localize('voltCloud.resume', "Resume")}`
			: `$(${Codicon.debugPause.id}) ${localize('voltCloud.stop', "Stop")}`;

		template.element.add(template.open.onDidClick(() => this.actions.open(machine)));
		template.element.add(template.power.onDidClick(() => stopped ? this.actions.resume(machine, template.power) : this.actions.stop(machine, template.power)));
		template.element.add(template.extend.onDidClick(() => this.actions.extend(machine, template.extend)));
		template.element.add(template.terminate.onDidClick(() => this.actions.terminate(machine)));
	}

	disposeElement(_machine: ICloudMachine, _index: number, template: IMachineTemplate): void {
		template.element.clear();
	}

	disposeTemplate(template: IMachineTemplate): void {
		template.store.dispose();
	}
}

/** Live machines first, then the newest. */
function orderMachines(machines: readonly ICloudMachine[]): ICloudMachine[] {
	return [...machines].sort((a, b) => Number(isLiveMachine(b.state)) - Number(isLiveMachine(a.state)) || b.createdAt - a.createdAt);
}

/**
 * Volt Settings > Cloud Machines: how Volt reaches the user's AWS account, how workers connect
 * back (Volt Relay, or the tailnet), what is still missing before a launch, and the machines themselves. Desktop only: the
 * main process owns the cloud service, and the editor makes this page only where it exists.
 *
 * Secrets typed here go straight to the main process and their fields are emptied; nothing typed
 * is kept, logged or shown again.
 */
export class CloudMachinesPage extends Disposable {

	private readonly cloud: IVoltCloudService;
	private readonly commands: ICommandService;
	private readonly notifications: INotificationService;
	private readonly clipboard: IClipboardService;
	private readonly opener: IOpenerService;
	private readonly fileDialogs: IFileDialogService;
	private readonly files: IFileService;
	private readonly storage: IStorageService;
	private readonly contextView: IContextViewService;
	private readonly hover: IHoverService;
	private readonly nativeHost: INativeHostService | undefined;

	private setup: ICloudSetupStatus | undefined;
	private machines: readonly ICloudMachine[] = [];
	/** What the account answered when the stack could not be created; shown until the next try. */
	private deployError: string | undefined;
	/** Redraws the machines list; set while the page is on screen with machines. */
	private refreshMachines: (() => void) | undefined;
	/** The join method whose fields the Tailscale card shows; what is saved until the user picks. */
	private joinMethod: 'oauthClient' | 'authKey' | undefined;
	/** Brings the Tailscale card's key field, or the Create the role row, on screen; set per render. */
	private revealJoinKey: (() => void) | undefined;
	private revealStack: (() => void) | undefined;

	constructor(private readonly instantiationService: IInstantiationService, private readonly host: ICloudMachinesPageHost) {
		super();
		const services = instantiationService.invokeFunction(accessor => ({
			cloud: accessor.get(IVoltCloudService),
			commands: accessor.get(ICommandService),
			notifications: accessor.get(INotificationService),
			clipboard: accessor.get(IClipboardService),
			opener: accessor.get(IOpenerService),
			fileDialogs: accessor.get(IFileDialogService),
			files: accessor.get(IFileService),
			storage: accessor.get(IStorageService),
			contextView: accessor.get(IContextViewService),
			hover: accessor.get(IHoverService),
			nativeHost: accessor.getIfExists(INativeHostService),
		}));
		this.cloud = services.cloud;
		this.commands = services.commands;
		this.notifications = services.notifications;
		this.clipboard = services.clipboard;
		this.opener = services.opener;
		this.fileDialogs = services.fileDialogs;
		this.files = services.files;
		this.storage = services.storage;
		this.contextView = services.contextView;
		this.hover = services.hover;
		this.nativeHost = services.nativeHost;

		this._register(this.cloud.onDidChangeSetup(setup => this.applySetup(setup)));
		this._register(this.cloud.onDidChangeMachine(machine => {
			const had = this.machines.length > 0;
			this.machines = [machine, ...this.machines.filter(other => other.id !== machine.id)];
			if (!this.host.isCurrent()) {
				return;
			}
			// The first machine replaces the empty state; after that only the list redraws.
			if (had && this.refreshMachines) {
				this.refreshMachines();
			} else if (this.setup) {
				this.host.rerender();
			}
		}));
	}

	async render(isCurrent: () => boolean): Promise<void> {
		if (!this.setup) {
			const loading = append(this.host.target(), $('.volt-settings-section-hint'));
			loading.textContent = localize('voltCloud.loadingSetup', "Checking AWS and how machines connect");
			try {
				[this.setup, this.machines] = await Promise.all([this.cloud.getSetup(), this.cloud.listMachines()]);
			} catch (error) {
				loading.textContent = toErrorMessage(error);
				return;
			}
			if (!isCurrent()) {
				return;
			}
			loading.remove();
		} else {
			// Drawn from what is known; the list catches up if a machine changed while the page was away.
			void this.cloud.listMachines().then(machines => {
				const changed = machines.length !== this.machines.length;
				this.machines = machines;
				if (!isCurrent()) {
					return;
				}
				if (changed) {
					this.host.rerender();
				} else {
					this.refreshMachines?.();
				}
			}, () => undefined);
		}
		const setup = this.setup;
		this.revealJoinKey = undefined;
		this.revealStack = undefined;
		this.renderConnect(setup);
		this.renderVia(setup);
		if (setup.via === 'tailscale') {
			this.renderTailscale(setup);
		}
		this.renderChecks(setup);
		this.renderMachines();
		this.renderDefaults(setup);
	}

	private applySetup(setup: ICloudSetupStatus): void {
		this.setup = setup;
		if (this.host.isCurrent()) {
			this.host.rerender();
		}
	}

	// Building blocks

	private group(): HTMLElement {
		const group = this.host.settingsGroup();
		group.classList.add('volt-settings-cloud');
		return group;
	}

	private button(parent: HTMLElement, icon: ThemeIcon, label: string, kind: VoltButtonKind = 'secondary'): Button {
		return actionButton(this.host.store, parent, icon, label, kind);
	}

	private dropdown<T extends string>(parent: HTMLElement, options: readonly IVoltDropdownOption<T>[], value: T, ariaLabel: string, onChange: (value: T) => void): void {
		createVoltDropdown(parent, this.contextView, { options, value, ariaLabel, onChange }, this.host.store);
	}

	/** A labelled text field in a form block; `onEnter` saves the form from the keyboard. */
	private input(parent: HTMLElement, label: string, placeholder: string, secret: boolean, onEnter: () => void): InputBox {
		const field = append(parent, $('.volt-settings-field'));
		append(field, $('label')).textContent = label;
		const box = this.host.store.add(new InputBox(append(field, $('.volt-settings-control')), this.contextView, {
			placeholder,
			ariaLabel: label,
			type: secret ? 'password' : 'text',
			inputBoxStyles: getInputBoxStyle({ inputBackground: settingsTextInputBackground, inputForeground: settingsTextInputForeground, inputBorder: settingsTextInputBorder }),
		}));
		box.inputElement.autocomplete = 'off';
		box.inputElement.spellcheck = false;
		this.host.store.add(addDisposableListener(box.inputElement, 'keydown', event => {
			if (event.key === 'Enter') {
				event.preventDefault();
				onEnter();
			}
		}));
		return box;
	}

	private note(parent: HTMLElement, text: string, kind?: 'error'): HTMLElement {
		const note = append(parent, $('.volt-cloud-note'));
		note.classList.toggle('error', kind === 'error');
		if (kind === 'error') {
			note.setAttribute('role', 'alert');
		}
		note.textContent = text;
		return note;
	}

	/** Runs an action with its button disabled; a failure goes to `onError`, or to a notification. */
	private async run(button: Button | undefined, action: () => Promise<unknown>, onError?: (message: string) => void): Promise<void> {
		if (button) {
			button.enabled = false;
		}
		try {
			await action();
		} catch (error) {
			const message = toErrorMessage(error);
			onError ? onError(message) : this.notifications.error(message);
		} finally {
			if (button) {
				button.enabled = true;
			}
		}
	}

	/** Region and profile are options of the method, so both need one chosen (see the report's contract gaps). */
	private setMethod(method: CloudConnectMethod, options?: { readonly profile?: string; readonly region?: string }): void {
		void this.run(undefined, async () => this.applySetup(await this.cloud.setMethod(method, options)), message => {
			this.notifications.error(message);
			// The radio moved before the call: put it back on what is in use.
			if (this.host.isCurrent()) {
				this.host.rerender();
			}
		});
	}

	/**
	 * A radio group: each row is a radio, the whole row clicks. Arrows move between rows, Space or
	 * Enter picks the focused one (picking applies at once, so moving does not pick).
	 */
	private radios<T extends string>(parent: HTMLElement, ariaLabel: string, options: readonly IRadioOption<T>[], value: T | undefined, onSelect: (id: T) => void): void {
		const group = append(parent, $('.volt-cloud-radios'));
		group.setAttribute('role', 'radiogroup');
		group.setAttribute('aria-label', ariaLabel);
		let current = value;
		const rows: HTMLElement[] = [];
		const sync = () => rows.forEach((row, index) => {
			const checked = options[index].id === current;
			row.classList.toggle('checked', checked);
			row.setAttribute('aria-checked', String(checked));
			row.tabIndex = checked || (current === undefined && index === 0) ? 0 : -1;
		});
		const select = (index: number) => {
			rows[index].focus();
			if (options[index].id === current) {
				return;
			}
			current = options[index].id;
			sync();
			onSelect(current);
		};
		options.forEach((option, index) => {
			const row = append(group, $('.volt-cloud-radio'));
			row.setAttribute('role', 'radio');
			append(row, $('span.volt-cloud-radio-mark'));
			const copy = append(row, $('.volt-cloud-radio-copy'));
			const title = append(copy, $('.volt-cloud-radio-title'));
			append(title, $('span')).textContent = option.title;
			if (option.badge) {
				append(title, $('span.volt-cloud-radio-badge')).textContent = option.badge;
			}
			append(copy, $('.volt-cloud-radio-desc')).textContent = option.desc;
			rows.push(row);
			this.host.store.add(addDisposableListener(row, 'click', () => select(index)));
			this.host.store.add(addDisposableListener(row, 'keydown', event => {
				const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
				if (step) {
					event.preventDefault();
					rows[(index + step + rows.length) % rows.length].focus();
				} else if (event.key === ' ' || event.key === 'Enter') {
					event.preventDefault();
					select(index);
				}
			}));
		});
		sync();
	}

	private openExternal(url: string): void {
		void this.opener.open(URI.parse(url), { openExternal: true });
	}

	private regionOptions(current: string): IVoltDropdownOption<string>[] {
		const regions = REGIONS.includes(current) || !current ? REGIONS : [current, ...REGIONS];
		return regions.map(region => ({ id: region, label: region }));
	}

	// Connect AWS

	private renderConnect(setup: ICloudSetupStatus): void {
		this.host.sectionLabel(localize('voltCloud.connect', "Connect AWS"));
		this.radios<CloudConnectMethod>(this.group(), localize('voltCloud.connect', "Connect AWS"), [
			{
				id: 'cloudformation',
				title: localize('voltCloud.methodCloudFormation', "CloudFormation role"),
				badge: localize('voltCloud.badgeRecommended', "Recommended"),
				desc: localize('voltCloud.methodCloudFormationDesc', "One-time authorization: a stack creates a narrow role scoped to Volt's resources."),
			},
			{
				id: 'cli',
				title: localize('voltCloud.methodCli', "AWS CLI"),
				badge: localize('voltCloud.badgeDeveloper', "Developer-oriented"),
				desc: localize('voltCloud.methodCliDesc', "Uses the AWS CLI as it is signed in on this Mac: a profile, SSO or aws login."),
			},
			{
				id: 'accessKeys',
				title: localize('voltCloud.methodAccessKeys', "Access keys"),
				badge: localize('voltCloud.badgeAvoid', "Avoid"),
				desc: localize('voltCloud.methodAccessKeysDesc', "An access key ID and secret you paste here."),
			},
			{
				id: 'deviceAgent',
				title: localize('voltCloud.methodDeviceAgent', "Volt Device Agent"),
				badge: localize('voltCloud.badgeOwnDevices', "Best for your own devices"),
				desc: localize('voltCloud.methodDeviceAgentDesc', "A computer you already own runs Volt's agent server. No AWS account."),
			},
		], setup.method, method => this.setMethod(method));

		switch (setup.method) {
			case 'cloudformation': this.renderCloudFormation(setup); break;
			case 'cli': this.renderCli(setup); break;
			case 'accessKeys': this.renderAccessKeys(setup); break;
			case 'deviceAgent': this.renderDeviceAgent(); break;
		}
	}

	private identityText(setup: ICloudSetupStatus): string | undefined {
		const identity = setup.identity;
		if (!identity) {
			return undefined;
		}
		const masked = maskAccount(identity.account);
		return localize('voltCloud.identity', "Account {0} as {1}", masked, identity.arn.split(identity.account).join(masked));
	}

	private renderIdentityRow(group: HTMLElement, setup: ICloudSetupStatus): void {
		this.host.settingRow(
			group,
			localize('voltCloud.signedIn', "Signed in"),
			this.identityText(setup) ?? localize('voltCloud.notSignedIn', "Not signed in. Check Setup lists what is missing."),
		);
	}

	private renderCloudFormation(setup: ICloudSetupStatus): void {
		const group = this.group();
		this.renderIdentityRow(group, setup);
		const row = this.host.settingRow(
			group,
			localize('voltCloud.stack', "Create the role"),
			localize('voltCloud.stackDesc', "Deploy the stack from here, or upload the template in the AWS Console."),
			control => {
				control.classList.add('volt-cloud-actions');
				const deploy = this.button(control, Codicon.cloudUpload, localize('voltCloud.deployCli', "Deploy with AWS CLI"));
				this.host.store.add(deploy.onDidClick(() => {
					this.deployError = undefined;
					void this.run(deploy, async () => this.applySetup(await this.cloud.deployCloudFormation()), message => {
						// The account's own words: which action it denied, on which resource.
						this.deployError = message;
						if (this.host.isCurrent()) {
							this.host.rerender();
						}
					});
				}));
				const openConsole = this.button(control, Codicon.linkExternal, localize('voltCloud.openConsole', "Open in AWS Console"));
				this.host.store.add(openConsole.onDidClick(() => void this.run(openConsole, async () => {
					const stack = await this.cloud.cloudFormation();
					await this.opener.open(URI.parse(stack.consoleUrl), { openExternal: true });
					// The console asks for the template as a file: show where Volt saved it.
					await this.nativeHost?.showItemInFolder(stack.templatePath);
				})));
				const save = this.button(control, Codicon.save, localize('voltCloud.saveTemplate', "Save Template…"));
				this.host.store.add(save.onDidClick(() => void this.run(save, async () => {
					const stack = await this.cloud.cloudFormation();
					const name = basename(URI.file(stack.templatePath));
					const target = await this.fileDialogs.showSaveDialog({
						title: localize('voltCloud.saveTemplateTitle', "Save CloudFormation Template"),
						defaultUri: joinPath(await this.fileDialogs.defaultFilePath(), name),
					});
					if (target) {
						await this.files.writeFile(target, VSBuffer.fromString(stack.template));
					}
				})));
			},
		);
		row.classList.add('volt-cloud-stack-row');
		this.revealStack = () => row.scrollIntoView({ block: 'center', behavior: 'smooth' });
		if (this.deployError) {
			this.note(group, this.deployError, 'error');
		}
	}

	private renderCli(setup: ICloudSetupStatus): void {
		const group = this.group();
		this.host.settingRow(
			group,
			localize('voltCloud.cli', "AWS CLI"),
			setup.cli.installed
				? localize('voltCloud.cliVersion', "Version {0}", setup.cli.version ?? localize('voltCloud.unknown', "unknown"))
				: localize('voltCloud.cliMissing', "Not installed. Install the AWS CLI, then Check Setup."),
		);
		this.renderIdentityRow(group, setup);
		this.host.settingRow(group, localize('voltCloud.profile', "Profile"), localize('voltCloud.profileDesc', "The AWS CLI profile Volt runs as."), control => {
			if (!setup.profiles.length) {
				append(control, $('span.volt-cloud-muted')).textContent = localize('voltCloud.noProfiles', "No profiles found");
				return;
			}
			const current = setup.identity?.profile && setup.profiles.includes(setup.identity.profile) ? setup.identity.profile : setup.profiles[0];
			this.dropdown(control, setup.profiles.map(profile => ({ id: profile, label: profile })), current, localize('voltCloud.profile', "Profile"), profile => this.setMethod('cli', { profile, region: setup.region }));
		});
		this.host.settingRow(group, localize('voltCloud.region', "Region"), localize('voltCloud.regionDesc', "Where machines launch."), control => {
			this.dropdown(control, this.regionOptions(setup.region), setup.region, localize('voltCloud.region', "Region"), region => this.setMethod('cli', { profile: setup.identity?.profile, region }));
		});
		if (setup.cli.installed && !setup.cli.supportsLogin) {
			this.note(group, localize('voltCloud.cliLogin', "Update the AWS CLI to 2.32 or later to sign in with `aws login` (no access keys)."));
		}
	}

	private renderAccessKeys(setup: ICloudSetupStatus): void {
		const group = this.group();
		if (setup.identity) {
			this.renderIdentityRow(group, setup);
		}
		const form = append(group, $('.volt-cloud-form'));
		this.note(form, localize('voltCloud.accessKeysNote', "Long-lived keys. Stored encrypted with your system keychain and used only by the AWS CLI on this Mac. Prefer CloudFormation or the AWS CLI."));
		const submit = () => {
			const id = keyId.value.trim();
			const secret = keySecret.value.trim();
			if (!id || !secret) {
				(id ? keySecret : keyId).focus();
				return;
			}
			// Out of the page before the call returns: the main process is the only keeper.
			keyId.value = '';
			keySecret.value = '';
			void this.run(save, async () => this.applySetup(await this.cloud.setAccessKeys(id, secret)));
		};
		const keyId = this.input(form, localize('voltCloud.accessKeyId', "Access key ID"), 'AKIA', true, submit);
		const keySecret = this.input(form, localize('voltCloud.secretAccessKey', "Secret access key"), '', true, submit);
		const save = this.button(append(form, $('.volt-settings-actions')), Codicon.key, localize('voltCloud.saveKeys', "Save Keys"));
		this.host.store.add(save.onDidClick(submit));
	}

	private renderDeviceAgent(): void {
		const group = this.group();
		this.host.settingRow(
			group,
			localize('voltCloud.deviceInstall', "Start Volt on the other computer"),
			localize('voltCloud.deviceInstallDesc', "On the other computer run the command, then open its pairing link here."),
			control => {
				control.classList.add('volt-cloud-actions');
				const code = append(control, $('code.volt-cloud-command'));
				code.textContent = DEVICE_AGENT_COMMAND;
				const copy = this.button(control, Codicon.copy, localize('voltCloud.copy', "Copy"));
				copy.element.setAttribute('aria-label', localize('voltCloud.copyCommand', "Copy the command"));
				this.host.store.add(copy.onDidClick(() => void this.clipboard.writeText(DEVICE_AGENT_COMMAND)));
				// TODO(volt-cloud): pair with the other computer from here (enter its pairing link or code and
				// register it as a `device` machine). 'volt.agentServer.pairDevice' pairs a device INTO this Mac,
				// which is the other direction, so it is not offered.
			},
		);
	}

	// How machines connect

	private renderVia(setup: ICloudSetupStatus): void {
		const title = localize('voltCloud.via', "How machines connect");
		this.host.sectionLabel(title);
		const group = this.group();
		this.radios<CloudConnectVia>(group, title, [
			{ id: 'link', title: connectViaLabel('link'), badge: localize('voltCloud.badgeRecommended', "Recommended"), desc: connectViaDescription('link') },
			{ id: 'relay', title: connectViaLabel('relay'), badge: localize('voltCloud.badgeNoTailscale', "No Tailscale"), desc: connectViaDescription('relay') },
			{ id: 'tailscale', title: connectViaLabel('tailscale'), desc: connectViaDescription('tailscale') },
		], setup.via, via => void this.run(undefined, async () => this.applySetup(await this.cloud.setConnectVia(via)), message => {
			this.notifications.error(message);
			if (this.host.isCurrent()) {
				this.host.rerender();
			}
		}));
		if (setup.via === 'link') {
			this.renderLink(group, setup);
			return;
		}
		if (setup.via !== 'relay') {
			return;
		}
		const url = setup.relay.url;
		this.host.settingRow(
			group,
			localize('voltCloud.relay', "Relay"),
			url
				? url.replace(/^https?:\/\//, '')
				: localize('voltCloud.relayNone', "Not connected. Run volt-relay on a server you own, then paste its pairing link."),
			control => {
				if (url) {
					const value = append(control, $('span.volt-cloud-current'));
					value.classList.toggle('set', setup.relay.reachable);
					if (setup.relay.reachable) {
						value.appendChild(renderIcon(Codicon.check));
					}
					append(value, $('span')).textContent = setup.relay.reachable ? localize('voltCloud.relayReachable', "Reachable") : localize('voltCloud.relayUnreachable', "See Check setup");
				} else {
					const connect = this.button(control, Codicon.plug, localize('voltCloud.connectRelay', "Connect to Volt Relay…"), 'primary');
					this.host.store.add(connect.onDidClick(() => this.connectRelay()));
				}
			},
		);
	}

	/** Volt Link: where a new machine downloads the sidecar, its SHA-256, and the relays to fall back to. All public. */
	private renderLink(group: HTMLElement, setup: ICloudSetupStatus): void {
		const link = setup.link;
		const set = !!link?.sidecarUrl && !!link.sidecarSha256;
		this.host.settingRow(
			group,
			localize('voltCloud.linkSidecar', "Volt Link for new machines"),
			link?.sidecarUrl
				? link.sidecarUrl.replace(/^https:\/\//, '')
				: localize('voltCloud.linkSidecarNone', "Not set. A new machine downloads Volt Link from an https address and checks its SHA-256."),
			control => {
				const value = append(control, $('span.volt-cloud-current'));
				value.classList.toggle('set', set);
				if (set) {
					value.appendChild(renderIcon(Codicon.check));
				}
				append(value, $('span')).textContent = set ? localize('voltCloud.linkSet', "Set") : localize('voltCloud.linkNotSet', "See Check setup");
			},
		);
		const form = append(group, $('.volt-cloud-form'));
		append(form, $('.volt-cloud-form-title')).textContent = localize('voltCloud.linkFormTitle', "Where machines get Volt Link");
		const submit = () => {
			const sidecarUrl = url.value.trim();
			const sidecarSha256 = sha.value.trim();
			if (!sidecarUrl || !sidecarSha256) {
				(sidecarUrl ? sha : url).focus();
				return;
			}
			const list = relays.value.split(/[\s,]+/).map(relay => relay.trim()).filter(Boolean);
			void this.run(save, async () => this.applySetup(await this.cloud.setLink({ sidecarUrl, sidecarSha256, relays: list })));
		};
		const url = this.input(form, localize('voltCloud.linkUrl', "Download address"), 'https://', false, submit);
		const sha = this.input(form, localize('voltCloud.linkSha', "SHA-256"), '', false, submit);
		const relays = this.input(form, localize('voltCloud.linkRelays', "Relays (optional, separated by spaces)"), 'https://', false, submit);
		url.value = link?.sidecarUrl ?? '';
		sha.value = link?.sidecarSha256 ?? '';
		relays.value = (link?.relays ?? []).join(' ');
		const save = this.button(append(form, $('.volt-settings-actions')), Codicon.check, localize('voltCloud.linkSave', "Save"));
		this.host.store.add(save.onDidClick(submit));
	}

	/** The same flow as Run on > Connect to Volt Relay…; the page redraws when the relay is reported. */
	private connectRelay(): void {
		void this.commands.executeCommand(VOLT_RELAY_CONNECT_COMMAND).then(undefined, error => this.notifications.error(error instanceof Error ? error.message : String(error)));
	}

	// Tailscale

	private renderTailscale(setup: ICloudSetupStatus): void {
		this.host.sectionLabel(localize('voltCloud.tailscale', "Tailscale"));
		const tailscale = setup.tailscale;
		const group = this.group();
		this.host.settingRow(
			group,
			localize('voltCloud.tailscaleStatus', "This Mac"),
			!tailscale.installed
				? localize('voltCloud.tailscaleMissing', "Tailscale is not installed")
				: !tailscale.running
					? localize('voltCloud.tailscaleStopped', "Installed, not connected")
					: tailscale.tailnet
						? localize('voltCloud.tailscaleRunning', "Connected as {0}", tailscale.tailnet)
						: localize('voltCloud.tailscaleRunningNoName', "Connected"),
			control => {
				append(control, $('span.volt-cloud-muted')).textContent = localize('voltCloud.joinMethod', "Join method");
				const value = append(control, $('span.volt-cloud-current'));
				value.classList.toggle('set', !!tailscale.join);
				if (tailscale.join) {
					value.appendChild(renderIcon(Codicon.check));
				}
				append(value, $('span')).textContent = tailscale.join === 'oauthClient'
					? localize('voltCloud.joinOAuth', "OAuth client")
					: tailscale.join === 'authKey'
						? localize('voltCloud.joinAuthKey', "Auth key")
						: localize('voltCloud.joinNone', "Not set");
			},
		);

		const join = append(group, $('.volt-cloud-form'));
		const joinTitle = localize('voltCloud.joinTitle', "How machines join your tailnet");
		append(join, $('.volt-cloud-form-title')).textContent = joinTitle;
		const method = this.joinMethod ?? tailscale.join ?? 'oauthClient';
		const panels: Record<'oauthClient' | 'authKey', HTMLElement> = { oauthClient: $('.volt-cloud-join'), authKey: $('.volt-cloud-join') };
		const show = (chosen: 'oauthClient' | 'authKey') => {
			panels.oauthClient.style.display = chosen === 'oauthClient' ? '' : 'none';
			panels.authKey.style.display = chosen === 'authKey' ? '' : 'none';
		};
		this.radios<'oauthClient' | 'authKey'>(join, joinTitle, [
			{
				id: 'oauthClient',
				title: localize('voltCloud.oauthTitle', "OAuth client"),
				badge: localize('voltCloud.badgeRecommended', "Recommended"),
				desc: localize('voltCloud.oauthDesc', "Saved once. Volt makes a single-use key for each machine."),
			},
			{
				id: 'authKey',
				title: localize('voltCloud.authKeyTitle', "One-off auth key"),
				desc: localize('voltCloud.authKeyDesc', "A key you paste. Only the next machine uses it."),
			},
		], method, chosen => {
			this.joinMethod = chosen;
			show(chosen);
		});
		join.append(panels.oauthClient, panels.authKey);
		show(method);

		/** One line saying what to make in Tailscale, the tag it needs, and the page that makes it. */
		const help = (panel: HTMLElement, text: string, url: string) => {
			const line = append(panel, $('.volt-cloud-join-help'));
			const copy = append(line, $('.volt-cloud-note'));
			append(copy, $('span')).textContent = text;
			append(copy, $('code.volt-cloud-chip')).textContent = TAILSCALE_WORKER_TAG;
			const open = this.button(line, Codicon.linkExternal, localize('voltCloud.openTailscale', "Open Tailscale"));
			this.host.store.add(open.onDidClick(() => this.openExternal(url)));
		};

		help(panels.oauthClient, localize('voltCloud.oauthHelp', "Create an OAuth client with the Auth Keys write scope and the tag"), TAILSCALE_OAUTH_URL);
		const submitOAuth = () => {
			const id = clientId.value.trim();
			const secret = clientSecret.value.trim();
			if (!id || !secret) {
				(id ? clientSecret : clientId).focus();
				return;
			}
			clientId.value = '';
			clientSecret.value = '';
			void this.run(saveOAuth, async () => this.applySetup(await this.cloud.setTailscaleOAuthClient(id, secret)));
		};
		const clientId = this.input(panels.oauthClient, localize('voltCloud.clientId', "Client ID"), '', false, submitOAuth);
		const clientSecret = this.input(panels.oauthClient, localize('voltCloud.clientSecret', "Client secret"), 'tskey-client-', true, submitOAuth);
		const saveOAuth = this.button(append(panels.oauthClient, $('.volt-settings-actions')), Codicon.key, localize('voltCloud.saveOAuth', "Save OAuth Client"));
		this.host.store.add(saveOAuth.onDidClick(submitOAuth));

		help(panels.authKey, localize('voltCloud.authKeyHelp', "Create a key with Reusable off, Ephemeral on and the tag"), TAILSCALE_KEYS_URL);
		const submitKey = () => {
			const value = key.value.trim();
			if (!value) {
				key.focus();
				return;
			}
			key.value = '';
			void this.run(saveKey, async () => this.applySetup(await this.cloud.setTailscaleAuthKey(value)));
		};
		const key = this.input(panels.authKey, localize('voltCloud.authKey', "Auth key"), 'tskey-auth-', true, submitKey);
		const saveKey = this.button(append(panels.authKey, $('.volt-settings-actions')), Codicon.key, localize('voltCloud.saveAuthKey', "Save Auth Key"));
		this.host.store.add(saveKey.onDidClick(submitKey));

		this.revealJoinKey = () => {
			join.scrollIntoView({ block: 'center', behavior: 'smooth' });
			(panels.authKey.style.display === 'none' ? clientId : key).inputElement.focus({ preventScroll: true });
		};
	}

	/** What a failing check's row offers to do about it; most have only their hover. */
	private checkAction(check: ICloudSetupCheck): ICheckAction | undefined {
		if (check.ok) {
			return undefined;
		}
		switch (check.id) {
			case 'relay.url':
				return this.setup?.relay.url ? undefined : { icon: Codicon.plug, label: localize('voltCloud.connectRelayShort', "Connect"), run: () => this.connectRelay() };
			case 'tailscale.join':
				return this.revealJoinKey && { icon: Codicon.key, label: localize('voltCloud.addKey', "Add Key"), run: () => this.revealJoinKey?.() };
			case 'tailscale.running':
				return this.setup?.tailscale.installed ? undefined : { icon: Codicon.linkExternal, label: localize('voltCloud.download', "Download"), run: () => this.openExternal(TAILSCALE_DOWNLOAD_URL) };
			case 'aws.cli':
				return { icon: Codicon.linkExternal, label: localize('voltCloud.download', "Download"), run: () => this.openExternal(AWS_CLI_URL) };
			case 'cloudformation.stack':
				return this.revealStack && { icon: Codicon.arrowUp, label: localize('voltCloud.createRole', "Create Role"), run: () => this.revealStack?.() };
			default:
				return undefined;
		}
	}

	// Check setup

	private renderChecks(setup: ICloudSetupStatus): void {
		this.host.sectionLabel(localize('voltCloud.checkSetup', "Check setup"));
		const group = this.group();
		const failing = setup.checks.filter(check => !check.ok && !check.optional).length;
		const head = append(group, $('.volt-cloud-checks-head'));
		const status = append(head, $('.volt-cloud-checks-status'));
		status.classList.toggle('ready', setup.ready);
		status.setAttribute('role', 'status');
		status.appendChild(renderIcon(setup.ready ? Codicon.pass : Codicon.info));
		append(status, $('span')).textContent = setup.ready
			? localize('voltCloud.ready', "Ready to launch")
			: failing === 1
				? localize('voltCloud.oneToFix', "1 check needs attention")
				: failing > 1
					? localize('voltCloud.manyToFix', "{0} checks need attention", failing)
					: localize('voltCloud.notChecked', "Not ready yet");
		const check = this.button(head, Codicon.refresh, localize('voltCloud.checkAgain', "Check Again"));
		this.host.store.add(check.onDidClick(() => void this.run(check, async () => this.applySetup(await this.cloud.getSetup(true)))));

		if (!setup.checks.length) {
			return;
		}
		const delegate = new CheckDelegate();
		const height = setup.checks.reduce((sum, item) => sum + delegate.getHeight(item), 0);
		const listHost = append(group, $('.volt-cloud-list.volt-cloud-checks'));
		listHost.style.height = `${height}px`;
		const list = this.host.store.add(this.instantiationService.createInstance(WorkbenchList<ICloudSetupCheck>, 'voltCloudSetupChecks', listHost, delegate, [new CheckRenderer(this.hover, item => this.checkAction(item))], {
			identityProvider: { getId: (item: ICloudSetupCheck) => item.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			supportDynamicHeights: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltCloud.checksAria', "Setup checks"),
				getAriaLabel: (item: ICloudSetupCheck) => [item.label, checkStateLabel(item), item.detail, item.ok ? undefined : item.fix, item.help].filter(Boolean).join(', '),
			},
		}));
		list.layout(height);
		list.splice(0, 0, [...setup.checks]);
	}

	// Machines

	private renderMachines(): void {
		this.host.sectionLabel(localize('voltCloud.machines', "Machines"));
		if (!this.machines.length) {
			append(this.host.target(), $('.volt-settings-empty')).textContent = localize('voltCloud.noMachines', "No machines yet. Pick New AWS Machine in Run on under the composer.");
			return;
		}
		const group = this.group();
		const listHost = append(group, $('.volt-cloud-list.volt-cloud-machines'));
		const update = (machine: ICloudMachine) => {
			this.machines = this.machines.map(other => other.id === machine.id ? machine : other);
			this.refreshMachines?.();
		};
		const actions: IMachineActions = {
			open: machine => void this.run(undefined, () => this.commands.executeCommand(VOLT_CLOUD_OPEN_MACHINE_COMMAND_ID, machine.id)),
			stop: (machine, button) => void this.run(button, async () => update(await this.cloud.stop(machine.id))),
			resume: (machine, button) => void this.run(button, async () => update(await this.cloud.resume(machine.id))),
			extend: (machine, button) => void this.run(button, async () => update(await this.cloud.extend(machine.id, 1))),
			// The command asks before it terminates.
			terminate: machine => void this.run(undefined, () => this.commands.executeCommand(VOLT_CLOUD_TERMINATE_COMMAND_ID, machine.id)),
		};
		const list = this.host.store.add(this.instantiationService.createInstance(WorkbenchList<ICloudMachine>, 'voltCloudMachines', listHost, new MachineDelegate(), [new MachineRenderer(actions)], {
			identityProvider: { getId: (machine: ICloudMachine) => machine.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltCloud.machinesAria', "Cloud machines"),
				getAriaLabel: (machine: ICloudMachine) => `${machineLabel(machine)}, ${describeMachineRow(machine)}`,
			},
		}));
		const refresh = () => {
			const ordered = orderMachines(this.machines);
			const height = ordered.length * MACHINE_ROW_HEIGHT;
			listHost.style.height = `${height}px`;
			list.layout(height);
			list.splice(0, list.length, ordered);
		};
		refresh();
		this.refreshMachines = refresh;
		this.host.store.add(toDisposable(() => {
			if (this.refreshMachines === refresh) {
				this.refreshMachines = undefined;
			}
		}));
		// "3h 12m left" counts down while the page is open.
		this.host.store.add(disposableWindowInterval(getWindow(listHost), refresh, 60_000));
	}

	// Defaults

	private renderDefaults(setup: ICloudSetupStatus): void {
		this.host.sectionLabel(localize('voltCloud.defaults', "Defaults"));
		const group = this.group();
		this.host.settingRow(group, localize('voltCloud.defaultRegion', "Default region"), localize('voltCloud.defaultRegionDesc', "Where new machines launch unless the launch names another."), control => {
			const method = setup.method;
			if (!method) {
				append(control, $('span.volt-cloud-muted')).textContent = localize('voltCloud.regionNeedsMethod', "{0} (pick a method under Connect AWS to change it)", setup.region);
				return;
			}
			this.dropdown(control, this.regionOptions(setup.region), setup.region, localize('voltCloud.defaultRegion', "Default region"), region => this.setMethod(method, { profile: setup.identity?.profile, region }));
		});
		this.host.settingRow(group, localize('voltCloud.defaultLifetime', "Default lifetime"), localize('voltCloud.defaultLifetimeDesc', "How long a new machine runs before it stops itself. Never keeps it running until you stop it."), control => {
			// The contract's setMethod options carry no lifetime, so it is kept here; the launcher reads the same key.
			const current = normalizeLifetimeHours(this.storage.getNumber(VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, StorageScope.APPLICATION));
			const options = VOLT_CLOUD_LIFETIME_HOURS.map(hours => ({
				id: String(hours),
				label: hours === VOLT_CLOUD_LIFETIME_NEVER
					? localize('voltCloud.never', "Never")
					: hours === 1 ? localize('voltCloud.hour', "1 hour") : localize('voltCloud.hours', "{0} hours", hours),
			}));
			this.dropdown(control, options, String(current), localize('voltCloud.defaultLifetime', "Default lifetime"), hours => {
				this.storage.store(VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, Number(hours), StorageScope.APPLICATION, StorageTarget.USER);
			});
		});
		this.host.settingRow(
			group,
			localize('voltCloud.costs', "Costs"),
			localize('voltCloud.costsDesc', "Machines bill by the second while running. A machine set to Never keeps billing until you stop or terminate it. One with a lifetime stops itself at its expiry."),
		);
	}
}
