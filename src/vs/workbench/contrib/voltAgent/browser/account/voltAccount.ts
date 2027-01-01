/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/voltAccount.css';
import '../media/agentPullRequests.css';
import { $, append, addDisposableListener, getWindow } from '../../../../../base/browser/dom.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../base/browser/ui/contextview/contextview.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { presentContextViewAsSheet } from '../../../../../base/browser/ui/voltMobile/voltContextSheet.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IVoltSiteAccount, IVoltSiteAccountService, IVoltSiteDevice, IVoltSitePairing, IVoltSiteSession, IVoltSiteStatus, VOLT_SITE_CONNECT_COMMAND_ID } from '../../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createHomeAccountIcon } from '../home/agentHomeIcons.js';
import { avatar } from '../pullRequests/agentPullRequestUi.js';
import { renderQrCode } from '../remote/voltQrCode.js';
import { openRemoteModal, renderVoltMark } from '../remote/voltRemoteIntro.js';

/** The site's origin (what the account signed in to, without `/p2p`). */
function siteOrigin(account: IVoltSiteAccount): string {
	return account.url.replace(/\/p2p\/?$/, '');
}

function displayName(account: IVoltSiteAccount): string {
	return account.name ?? account.email;
}

/** The rail's icon: a person outline while signed out, the Google picture (first letter until it loads) once signed in. */
export function createVoltAccountIcon(account: IVoltSiteAccount | undefined): HTMLElement {
	if (!account) {
		return createHomeAccountIcon();
	}
	const icon = $('span.volt-account-picture');
	avatar(icon, displayName(account), account.image, 20, false);
	return icon;
}

export function voltAccountLabel(account: IVoltSiteAccount | undefined): string {
	return account
		? localize('voltAccount.signedInLabel', "{0} (getvolt.dev)", displayName(account))
		: localize('voltAccount.signInLabel', "Sign in to Volt");
}

/** The rail icon's click: sign in while signed out, the account's popover once signed in. */
export function openVoltAccount(accessor: ServicesAccessor, anchor: HTMLElement): void {
	const service = accessor.get(IVoltSiteAccountService);
	if (service.account) {
		accessor.get(IInstantiationService).createInstance(VoltAccountPopover).show(anchor);
	} else {
		showVoltSignIn(accessor.get(ILayoutService).activeContainer, service, accessor.get(ICommandService));
	}
}

/** After a sign-in: the agent server, then the bridge (desktop only; the command is not there in a browser). */
function connectBridge(commandService: ICommandService): Promise<unknown> {
	return CommandsRegistry.getCommand(VOLT_SITE_CONNECT_COMMAND_ID) ? commandService.executeCommand(VOLT_SITE_CONNECT_COMMAND_ID) : Promise.resolve();
}

// ---- Sign in ----------------------------------------------------------------------------------

/** "Sign in to Volt": Continue with Google opens the browser; the card waits for it, with Cancel. */
export function showVoltSignIn(container: HTMLElement, service: IVoltSiteAccountService, commandService: ICommandService): void {
	let closed = false;
	let phase: 'idle' | 'waiting' | 'error' = service.state.signingIn ? 'waiting' : 'idle';
	let error = service.state.available ? '' : localize('voltAccount.notPackaged', "Signing in to getvolt.dev is not in this build of Volt yet.");
	if (error) {
		phase = 'error';
	}
	const modal = openRemoteModal(container, 'volt-account-signin', () => {
		closed = true;
		if (phase === 'waiting') {
			void service.cancelSignIn();
		}
	});
	const { body, store } = modal;
	const mark = append(modal.hero, $('.volt-account-signin-mark'));
	renderVoltMark(mark, 64);
	const title = append(body, $('h2'));
	title.textContent = localize('voltAccount.signInTitle', "Sign in to Volt");
	modal.labelWith(title);
	append(body, $('p.subtitle')).textContent = localize('voltAccount.signInSubtitle', "Use your getvolt.dev account to reach this computer from your phone or any browser.");
	const status = append(body, $('.volt-account-signin-status'));
	status.setAttribute('role', 'status');
	const actions = append(body, $('.actions'));
	const buttons = store.add(new DisposableStore());

	const start = () => {
		phase = 'waiting';
		error = '';
		render();
		service.signIn().then(() => {
			phase = 'idle';
			if (!closed) {
				modal.close();
			}
			void connectBridge(commandService).catch(() => { /* the popover says when the bridge is not up */ });
		}, err => {
			if (closed) {
				return;
			}
			if (isCancellationError(err) || (err instanceof Error && err.name === 'Canceled')) {
				phase = 'idle';
			} else {
				phase = 'error';
				error = err instanceof Error ? err.message : String(err);
			}
			render();
		});
	};

	const render = () => {
		buttons.clear();
		actions.replaceChildren();
		status.replaceChildren();
		status.classList.toggle('error', phase === 'error');
		if (phase === 'waiting') {
			append(status, $('span.volt-account-spinner')).appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
			append(status, $('span')).textContent = localize('voltAccount.waiting', "Finish signing in in your browser…");
			const cancel = buttons.add(createVoltButton(actions, 'secondary'));
			cancel.label = localize('voltAccount.cancel', "Cancel");
			buttons.add(cancel.onDidClick(() => {
				phase = 'idle';
				void service.cancelSignIn();
				render();
			}));
			return;
		}
		if (phase === 'error') {
			append(status, $('span')).textContent = error;
		}
		const primary = buttons.add(createVoltButton(actions, 'primary'));
		primary.label = phase === 'error'
			? localize('voltAccount.tryAgain', "Try again")
			: localize('voltAccount.continueWithGoogle', "Continue with Google");
		primary.enabled = service.state.available;
		buttons.add(primary.onDidClick(start));
		modal.window.requestAnimationFrame(() => primary.focus());
	};
	render();
	// Signed in another way (another window's sign-in finished): nothing left to do here.
	store.add(service.onDidChange(() => {
		if (service.account && !closed) {
			phase = 'idle';
			modal.close();
		}
	}));
}

// ---- The signed-in popover --------------------------------------------------------------------

/** A row of the Devices list: a device connected now, or one paired before. */
interface IDeviceRow {
	readonly id: string;
	readonly deviceId: string;
	readonly name: string;
	readonly detail: string;
	readonly icon: ThemeIcon;
	readonly connected: boolean;
}

const ROW_HEIGHT = 40;
const MAX_ROWS = 5;

function deviceIcon(kind: string | undefined, name: string): ThemeIcon {
	const text = `${kind ?? ''} ${name}`.toLowerCase();
	if (/phone|mobile|ios|android|ipad|tablet/.test(text)) {
		return Codicon.deviceMobile;
	}
	if (/desktop|computer|mac|windows|linux/.test(text)) {
		return Codicon.deviceDesktop;
	}
	return Codicon.globe;
}

/** Connected sessions first (one row per device), then paired devices not connected now. */
export function deviceRows(status: IVoltSiteStatus, now = Date.now()): IDeviceRow[] {
	const rows: IDeviceRow[] = [];
	const seen = new Set<string>();
	const devices = new Map(status.devices.map(device => [device.id, device]));
	const live = (session: IVoltSiteSession) => session.phase !== 'closed';
	for (const session of status.sessions.filter(live)) {
		if (seen.has(session.deviceId) || devices.get(session.deviceId)?.revoked) {
			continue;
		}
		seen.add(session.deviceId);
		const device = devices.get(session.deviceId);
		const name = session.name ?? device?.name ?? session.deviceId;
		rows.push({
			id: `session:${session.sid}`,
			deviceId: session.deviceId,
			name,
			icon: deviceIcon(device?.kind, name),
			connected: true,
			detail: session.phase && session.phase !== 'ready'
				? localize('voltAccount.connecting', "Connecting…")
				: session.relayed
					? localize('voltAccount.relayed', "Connected through a relay")
					: localize('voltAccount.direct', "Connected directly"),
		});
	}
	const paired = status.devices.filter((device: IVoltSiteDevice) => !device.revoked && !seen.has(device.id))
		.sort((a, b) => (b.lastSeenAt ?? b.pairedAt ?? 0) - (a.lastSeenAt ?? a.pairedAt ?? 0));
	for (const device of paired) {
		const seenAt = device.lastSeenAt ? Math.min(device.lastSeenAt, now) : undefined;
		rows.push({
			id: `device:${device.id}`,
			deviceId: device.id,
			name: device.name,
			icon: deviceIcon(device.kind, device.name),
			connected: false,
			detail: seenAt
				? localize('voltAccount.lastSeen', "Last seen {0}", fromNow(seenAt, true))
				: localize('voltAccount.neverConnected', "Paired, not connected yet"),
		});
	}
	return rows;
}

interface IDeviceTemplate {
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly detail: HTMLElement;
	readonly remove: Button;
	readonly store: DisposableStore;
	current: IDeviceRow | undefined;
}

class DeviceDelegate implements IListVirtualDelegate<IDeviceRow> {
	getHeight(): number { return ROW_HEIGHT; }
	getTemplateId(): string { return DeviceRenderer.TEMPLATE_ID; }
}

class DeviceRenderer implements IListRenderer<IDeviceRow, IDeviceTemplate> {
	static readonly TEMPLATE_ID = 'voltAccountDevice';
	readonly templateId = DeviceRenderer.TEMPLATE_ID;

	constructor(private readonly onRemove: (row: IDeviceRow) => void) { }

	renderTemplate(container: HTMLElement): IDeviceTemplate {
		const row = append(container, $('.volt-account-device'));
		const icon = append(row, $('span.volt-account-device-icon'));
		const text = append(row, $('.volt-account-device-text'));
		const name = append(text, $('.volt-account-device-name'));
		const detail = append(text, $('.volt-account-device-detail'));
		const store = new DisposableStore();
		const remove = store.add(createVoltButton(row, 'ghost'));
		remove.label = localize('voltAccount.remove', "Remove");
		const template: IDeviceTemplate = { icon, name, detail, remove, store, current: undefined };
		store.add(remove.onDidClick(e => {
			e?.preventDefault?.();
			e?.stopPropagation?.();
			if (template.current) {
				this.onRemove(template.current);
			}
		}));
		// A press on Remove is not a press on the row.
		store.add(addDisposableListener(remove.element, 'mousedown', e => e.stopPropagation()));
		return template;
	}

	renderElement(element: IDeviceRow, _index: number, template: IDeviceTemplate): void {
		template.current = element;
		template.icon.replaceChildren(renderIcon(element.icon));
		template.icon.classList.toggle('connected', element.connected);
		template.name.textContent = element.name;
		template.detail.textContent = element.detail;
		template.remove.element.setAttribute('aria-label', localize('voltAccount.removeDevice', "Remove {0}", element.name));
	}

	disposeTemplate(template: IDeviceTemplate): void {
		template.store.dispose();
	}
}

/** How long is left, as m:ss. */
export function countdownLabel(msLeft: number): string {
	const seconds = Math.max(0, Math.ceil(msLeft / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The account's popover above the rail icon: who is signed in, Connect a device (a QR code that
 * renews itself), the devices connected now and paired before (Remove), Open getvolt.dev and Sign out.
 */
export class VoltAccountPopover {

	private view: 'main' | 'qr' = 'main';
	private status: IVoltSiteStatus | undefined;
	private statusError = false;
	private pairing: IVoltSitePairing | undefined;
	private pairingError: string | undefined;
	private claimedBy: string | undefined;
	private rerender: (() => void) | undefined;
	private hide: (() => void) | undefined;

	constructor(
		@IVoltSiteAccountService private readonly service: IVoltSiteAccountService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
	) { }

	show(anchor: HTMLElement): void {
		this.contextViewService.showContextView({
			getAnchor: () => anchor,
			anchorPosition: AnchorPosition.ABOVE,
			anchorAlignment: AnchorAlignment.LEFT,
			canRelayout: true,
			render: container => {
				const store = new DisposableStore();
				store.add(presentContextViewAsSheet(container, () => this.contextViewService.hideContextView()));
				const root = append(container, $('.volt-menu.volt-account-popover'));
				root.setAttribute('role', 'dialog');
				root.setAttribute('aria-label', localize('voltAccount.popoverAria', "Volt account"));
				root.tabIndex = -1;
				const content = store.add(new DisposableStore());
				this.rerender = () => {
					content.clear();
					root.replaceChildren();
					if (this.view === 'qr') {
						this.renderQr(root, content);
					} else {
						this.renderMain(root, content);
					}
					this.contextViewService.layout();
				};
				this.hide = () => this.contextViewService.hideContextView();
				this.rerender();
				anchor.classList.add('open');
				anchor.setAttribute('aria-expanded', 'true');
				store.add(addDisposableListener(getWindow(anchor).document, 'mousedown', e => {
					if (e.target instanceof Node && (root.contains(e.target) || anchor.contains(e.target))) {
						return;
					}
					this.hide?.();
				}, true));
				store.add(addDisposableListener(root, 'keydown', e => {
					if (e.key === 'Escape') {
						e.preventDefault();
						if (this.view === 'qr') {
							this.view = 'main';
							this.rerender?.();
							return;
						}
						this.hide?.();
						anchor.focus();
					}
				}));
				store.add(this.service.onDidChange(() => {
					if (!this.service.account) {
						this.hide?.();
						return;
					}
					if (this.view === 'main') {
						this.rerender?.();
					}
					if (this.service.state.bridge === 'online' && !this.status?.devices.length) {
						this.refreshStatus();
					}
				}));
				store.add(this.service.onDidChangeDevices(e => {
					if (e.kind === 'pairing-claimed') {
						this.claimedBy = e.name ?? localize('voltAccount.aDevice', "A device");
						if (this.view === 'qr') {
							this.rerender?.();
						}
					}
					this.refreshStatus();
				}));
				store.add(toDisposable(() => {
					anchor.classList.remove('open');
					anchor.setAttribute('aria-expanded', 'false');
				}));
				getWindow(anchor).requestAnimationFrame(() => root.focus());
				this.refreshStatus();
				return store;
			},
			onHide: () => {
				this.rerender = undefined;
				this.hide = undefined;
			},
		});
	}

	private refreshStatus(): void {
		this.service.status().then(status => {
			this.status = status;
			this.statusError = false;
		}, () => {
			this.statusError = true;
		}).finally(() => {
			if (this.view === 'main') {
				this.rerender?.();
			}
		});
	}

	private renderMain(root: HTMLElement, store: DisposableStore): void {
		const account = this.service.account;
		if (!account) {
			return;
		}
		const state = this.service.state;

		const head = append(root, $('.volt-account-head'));
		avatar(head, displayName(account), account.image, 36, false);
		const who = append(head, $('.volt-account-who'));
		append(who, $('.volt-account-name')).textContent = displayName(account);
		if (account.name) {
			append(who, $('.volt-account-email')).textContent = account.email;
		}

		if (state.bridge !== 'online') {
			const line = append(root, $('.volt-account-bridge'));
			line.setAttribute('role', 'status');
			const text = append(line, $('span.volt-account-bridge-text'));
			let action: string | undefined;
			switch (state.bridge) {
				case 'connecting':
					line.prepend(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
					text.textContent = localize('voltAccount.bridgeConnecting', "Connecting to getvolt.dev…");
					break;
				case 'offline':
					line.prepend(renderIcon(Codicon.warning));
					text.textContent = localize('voltAccount.bridgeOffline', "Can't reach getvolt.dev");
					if (state.bridgeError) {
						line.title = state.bridgeError;
					}
					break;
				case 'needsServer':
					line.prepend(renderIcon(Codicon.info));
					text.textContent = localize('voltAccount.bridgeNeedsServer', "Devices reach this computer through the agent server, which is off.");
					action = localize('voltAccount.turnOn', "Turn On");
					break;
				default:
					line.prepend(renderIcon(Codicon.circleSlash));
					text.textContent = localize('voltAccount.bridgeOff', "Not connected to getvolt.dev");
					action = localize('voltAccount.connect', "Connect");
					break;
			}
			if (action) {
				const button = store.add(createVoltButton(line, 'secondary'));
				button.label = action;
				store.add(button.onDidClick(() => {
					void connectBridge(this.commandService).catch(err => this.notificationService.error(err instanceof Error ? err.message : String(err)));
				}));
			}
		}

		const connect = append(root, $('.volt-account-section.volt-account-connect'));
		const connectButton = store.add(createVoltButton(connect, 'primary'));
		connectButton.label = localize('voltAccount.connectDevice', "Connect a device");
		store.add(connectButton.onDidClick(() => {
			this.view = 'qr';
			this.pairing = undefined;
			this.pairingError = undefined;
			this.claimedBy = undefined;
			this.rerender?.();
			void this.newPairing();
		}));

		append(root, $('.volt-account-sep'));
		append(root, $('.volt-account-heading')).textContent = localize('voltAccount.devices', "Devices");
		const rows = this.status ? deviceRows(this.status) : [];
		if (!rows.length) {
			append(root, $('.volt-account-empty')).textContent = !this.status && !this.statusError
				? localize('voltAccount.loadingDevices', "Loading devices…")
				: localize('voltAccount.noDevices', "No devices yet. Connect your phone or a browser with a QR code.");
		} else {
			this.renderDeviceList(root, rows, store);
		}

		append(root, $('.volt-account-sep'));
		const actions = append(root, $('.volt-account-actions'));
		const open = store.add(createVoltButton(actions, 'secondary'));
		open.label = localize('voltAccount.openSite', "Open getvolt.dev");
		store.add(open.onDidClick(() => {
			void this.openerService.open(URI.parse(siteOrigin(account)), { openExternal: true });
			this.hide?.();
		}));
		const signOut = store.add(createVoltButton(actions, 'ghost'));
		signOut.label = localize('voltAccount.signOut', "Sign out");
		store.add(signOut.onDidClick(() => {
			this.hide?.();
			this.service.signOut().catch(err => this.notificationService.error(localize('voltAccount.signOutFailed', "Could not sign out: {0}", err instanceof Error ? err.message : String(err))));
		}));
	}

	private renderDeviceList(root: HTMLElement, rows: IDeviceRow[], store: DisposableStore): void {
		const host = append(root, $('.volt-account-device-list'));
		const height = Math.min(rows.length, MAX_ROWS) * ROW_HEIGHT;
		host.style.height = `${height}px`;
		const renderer = new DeviceRenderer(row => this.remove(row));
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<IDeviceRow>, 'voltAccountDevices', host, new DeviceDelegate(), [renderer], {
			identityProvider: { getId: (row: IDeviceRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: rows.length > MAX_ROWS,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltAccount.devicesAria', "Devices"),
				getAriaLabel: (row: IDeviceRow) => `${row.name}, ${row.detail}`,
			},
		}));
		list.layout(height);
		list.splice(0, 0, rows);
	}

	private remove(row: IDeviceRow): void {
		this.service.revoke(row.deviceId).then(() => this.refreshStatus(), err => {
			this.notificationService.error(localize('voltAccount.removeFailed', "Could not remove {0}: {1}", row.name, err instanceof Error ? err.message : String(err)));
		});
	}

	private async newPairing(): Promise<void> {
		try {
			this.pairing = await this.service.createPairing();
			this.pairingError = undefined;
		} catch (err) {
			this.pairing = undefined;
			this.pairingError = err instanceof Error ? err.message : String(err);
		}
		if (this.view === 'qr') {
			this.rerender?.();
		}
	}

	private renderQr(root: HTMLElement, store: DisposableStore): void {
		const head = append(root, $('.volt-account-qr-head'));
		const back = store.add(createVoltButton(head, 'ghost'));
		back.element.classList.add('volt-account-back');
		back.element.setAttribute('aria-label', localize('voltAccount.back', "Back"));
		back.element.appendChild(renderIcon(Codicon.chevronLeft));
		store.add(back.onDidClick(() => {
			this.view = 'main';
			this.rerender?.();
		}));
		append(head, $('.volt-account-qr-title')).textContent = localize('voltAccount.connectDevice', "Connect a device");

		const body = append(root, $('.volt-account-qr'));
		const pairing = this.pairing;
		if (!pairing) {
			const wait = append(body, $('.volt-account-qr-placeholder'));
			if (this.pairingError) {
				wait.classList.add('error');
				wait.textContent = this.pairingError;
				const retry = store.add(createVoltButton(body, 'secondary'));
				retry.label = localize('voltAccount.tryAgain', "Try again");
				store.add(retry.onDidClick(() => {
					this.pairingError = undefined;
					this.rerender?.();
					void this.newPairing();
				}));
			} else {
				wait.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
			}
			return;
		}
		renderQrCode(body, pairing.link, 196);
		append(body, $('p.volt-account-qr-hint')).textContent = localize('voltAccount.qrHint', "Scan with your phone's camera, or open getvolt.dev on it and tap Scan QR");
		if (this.claimedBy) {
			const claimed = append(body, $('.volt-account-qr-claimed'));
			claimed.appendChild(renderIcon(Codicon.check));
			append(claimed, $('span')).textContent = localize('voltAccount.claimed', "{0} scanned the code", this.claimedBy);
		}
		const countdown = append(body, $('.volt-account-qr-countdown'));
		const window = getWindow(root);
		let expired = false;
		const tick = () => {
			const left = pairing.expiresAt - Date.now();
			countdown.textContent = localize('voltAccount.expiresIn', "New code in {0}", countdownLabel(left));
			if (left <= 0 && !expired) {
				expired = true;
				// Runs out: a new code in its place (after this render, never inside it).
				window.setTimeout(() => {
					if (this.pairing === pairing) {
						this.pairing = undefined;
						this.rerender?.();
						void this.newPairing();
					}
				}, 0);
			}
		};
		const timer = window.setInterval(tick, 1000);
		store.add(toDisposable(() => window.clearInterval(timer)));
		tick();

		const actions = append(body, $('.volt-account-qr-actions'));
		const copy = store.add(createVoltButton(actions, 'secondary'));
		copy.label = localize('voltAccount.copyLink', "Copy link");
		store.add(copy.onDidClick(async () => {
			await this.clipboardService.writeText(pairing.link);
			copy.label = localize('voltAccount.copied', "Copied");
		}));
	}
}
