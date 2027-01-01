/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/voltAccount.css';
import { $, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IVoltSiteAccountService, IVoltSiteAccountState, IVoltSitePairing, VOLT_SITE_CONNECT_COMMAND_ID, VoltSiteBridgeState } from '../../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { renderQrCode } from '../remote/voltQrCode.js';

/**
 * Volt Connect: a phone or a browser reaches this computer through getvolt.dev, signed in to the
 * same account. What the account menu, Add a device and "Steer from your phone" share of it: the
 * QR panel with its pairing code ({@link VoltConnectQr}), what to say while this computer is not
 * reachable ({@link voltBridgeNotice}) and how to get it there ({@link connectVoltBridge}).
 */

const QR_SIZE = 196;

/** After a sign-in: the agent server, then the bridge (desktop only; the command is not there in a browser). */
export function connectVoltBridge(commandService: ICommandService): Promise<unknown> {
	return CommandsRegistry.getCommand(VOLT_SITE_CONNECT_COMMAND_ID) ? commandService.executeCommand(VOLT_SITE_CONNECT_COMMAND_ID) : Promise.resolve();
}

/** Whether a sign-in ended because it was cancelled (here, or from another window). */
export function isVoltSignInCancelled(err: unknown): boolean {
	return isCancellationError(err) || (err instanceof Error && err.name === 'Canceled');
}

export interface IVoltBridgeNotice {
	readonly icon: ThemeIcon;
	readonly text: string;
	/** The button that gets it going (Turn On, Connect). None while it connects or retries by itself. */
	readonly action?: string;
	/** Why, in the bridge's own words. */
	readonly detail?: string;
}

/** What to say while this computer is not reachable through getvolt.dev. Undefined once it is. */
export function voltBridgeNotice(state: IVoltSiteAccountState): IVoltBridgeNotice | undefined {
	switch (state.bridge) {
		case 'online':
			return undefined;
		case 'connecting':
			return { icon: ThemeIcon.modify(Codicon.loading, 'spin'), text: localize('voltAccount.bridgeConnecting', "Connecting to getvolt.dev…") };
		case 'offline':
			return { icon: Codicon.warning, text: localize('voltAccount.bridgeOffline', "Can't reach getvolt.dev"), detail: state.bridgeError };
		case 'needsServer':
			return { icon: Codicon.info, text: localize('voltAccount.bridgeNeedsServer', "Devices reach this computer through the agent server, which is off."), action: localize('voltAccount.turnOn', "Turn On") };
		default:
			return { icon: Codicon.circleSlash, text: localize('voltAccount.bridgeOff', "Not connected to getvolt.dev"), action: localize('voltAccount.connect', "Connect") };
	}
}

/** How long is left, as m:ss. */
export function countdownLabel(msLeft: number): string {
	const seconds = Math.max(0, Math.ceil(msLeft / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface IVoltConnectQrOptions {
	/** The code's side, in px. */
	readonly size?: number;
	/** False where the host has its own Copy button (it copies {@link VoltConnectQr.link}). */
	readonly copy?: boolean;
}

/**
 * The QR code that pairs a device through getvolt.dev, with all of its pairing code's life in one
 * place: it asks the account's bridge for a code when made, shows who scanned it, counts down and
 * puts a new code in its place when the time runs out, and offers Try again when no code could be
 * made. A host appends {@link element} and disposes this when it stops showing it.
 */
export class VoltConnectQr extends Disposable {

	readonly element = $('.volt-account-qr');

	private readonly _onDidChange = this._register(new Emitter<void>());
	/** It drew again: its height, or {@link link}, may have changed. */
	readonly onDidChange = this._onDidChange.event;

	private readonly _onDidClaim = this._register(new Emitter<string>());
	/** A device scanned the code: its name. */
	readonly onDidClaim = this._onDidClaim.event;

	private readonly content = this._register(new DisposableStore());
	private pairing: IVoltSitePairing | undefined;
	private error: string | undefined;
	private claimedBy: string | undefined;
	/** Goes up with every request, so the answer to an older one is dropped. */
	private request = 0;
	private bridge: VoltSiteBridgeState;

	constructor(
		private readonly options: IVoltConnectQrOptions,
		@IVoltSiteAccountService private readonly service: IVoltSiteAccountService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super();
		this.bridge = service.state.bridge;
		this._register(service.onDidChangeDevices(e => {
			if (e.kind === 'pairing-claimed' && this.pairing) {
				this.claimedBy = e.name ?? localize('voltAccount.aDevice', "A device");
				this.render();
				this._onDidClaim.fire(this.claimedBy);
			}
		}));
		this._register(service.onDidChange(() => {
			const bridge = service.state.bridge;
			const cameOnline = bridge === 'online' && this.bridge !== 'online';
			this.bridge = bridge;
			// No code could be made while this computer was not reachable: now one can.
			if (cameOnline && this.error) {
				void this.refresh();
			}
		}));
		void this.refresh();
	}

	/** What the code holds, once there is one. */
	get link(): string | undefined {
		return this.pairing?.link;
	}

	/** A new code in place of the one shown (or of the error). */
	async refresh(): Promise<void> {
		const request = ++this.request;
		this.pairing = undefined;
		this.error = undefined;
		this.claimedBy = undefined;
		this.render();
		let pairing: IVoltSitePairing | undefined;
		let error: string | undefined;
		try {
			pairing = await this.service.createPairing();
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		}
		if (request !== this.request || this._store.isDisposed) {
			return;
		}
		this.pairing = pairing;
		this.error = error;
		this.render();
	}

	private render(): void {
		this.content.clear();
		const body = this.element;
		body.replaceChildren();
		const size = this.options.size ?? QR_SIZE;
		const pairing = this.pairing;
		if (!pairing) {
			const wait = append(body, $('.volt-account-qr-placeholder'));
			if (this.error) {
				wait.classList.add('error');
				wait.setAttribute('role', 'alert');
				wait.textContent = this.error;
				const retry = this.content.add(createVoltButton(body, 'secondary'));
				retry.label = localize('voltAccount.tryAgain', "Try again");
				this.content.add(retry.onDidClick(() => void this.refresh()));
			} else {
				// As large as the code that takes its place, so nothing moves when it arrives.
				wait.style.width = wait.style.height = `${size}px`;
				wait.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
			}
			this._onDidChange.fire();
			return;
		}
		renderQrCode(body, pairing.link, size);
		append(body, $('p.volt-account-qr-hint')).textContent = localize('voltAccount.qrHint', "Scan with your phone's camera, or open getvolt.dev on it and tap Scan QR");
		if (this.claimedBy) {
			const claimed = append(body, $('.volt-account-qr-claimed'));
			claimed.setAttribute('role', 'status');
			claimed.appendChild(renderIcon(Codicon.check));
			append(claimed, $('span')).textContent = localize('voltAccount.claimed', "{0} scanned the code", this.claimedBy);
		}
		const countdown = append(body, $('.volt-account-qr-countdown'));
		const window = getWindow(body);
		let expired = false;
		const tick = () => {
			const left = pairing.expiresAt - Date.now();
			countdown.textContent = localize('voltAccount.expiresIn', "New code in {0}", countdownLabel(left));
			if (left <= 0 && !expired) {
				expired = true;
				// Runs out: a new code in its place (after this render, never inside it).
				const renew = window.setTimeout(() => {
					if (this.pairing === pairing) {
						void this.refresh();
					}
				}, 0);
				this.content.add(toDisposable(() => window.clearTimeout(renew)));
			}
		};
		const timer = window.setInterval(tick, 1000);
		this.content.add(toDisposable(() => window.clearInterval(timer)));
		tick();

		if (this.options.copy !== false) {
			const actions = append(body, $('.volt-account-qr-actions'));
			const copy = this.content.add(createVoltButton(actions, 'secondary'));
			copy.label = localize('voltAccount.copyLink', "Copy link");
			this.content.add(copy.onDidClick(async () => {
				await this.clipboardService.writeText(pairing.link);
				copy.label = localize('voltAccount.copied', "Copied");
			}));
		}
		this._onDidChange.fire();
	}
}
