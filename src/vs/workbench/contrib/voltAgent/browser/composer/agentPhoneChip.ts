/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentPhoneChip.css';
import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IVoltPairedDevice, IVoltPairingCode, IVoltPairingUrl } from '../../../../../platform/voltAgentServer/common/protocol.js';
import { IAgentServerClientService } from '../../../../services/voltAgentServer/common/agentServerClient.js';
import { IVoltFeatureModule, IVoltFeatureModuleService } from '../../../voltCustomize/browser/voltFeatureModules.js';
import { IVoltRemoteDevicesModule, REMOTE_DEVICES_FEATURE_ID } from '../../../voltRemoteDevices/common/voltRemoteDevices.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { renderQrCode } from '../remote/voltQrCode.js';

/** Whether chats offer "Steer from your phone" above the composer. */
export const STEER_FROM_PHONE_SETTING = 'volt.agent.steerFromPhone';

/** Pair a Phone or Browser… (agentServerClient.contribution.ts): turns the server on first when agents run in the window. */
const PAIR_DEVICE_COMMAND_ID = 'volt.agentServer.pairDevice';

const SHOW_DELAY_MS = 300;
const HIDE_DELAY_MS = 220;
const POLL_MS = 1500;
/** A code with less left than this is replaced. */
const CODE_MIN_LEFT_MS = 20_000;
const QR_SIZE = 156;

/**
 * The link to put in the QR code: one that works from anywhere before one that needs this Wi-Fi,
 * and Tailscale last (the phone needs it too). Undefined when only this computer can open any.
 */
export function pickPhoneLink(urls: readonly IVoltPairingUrl[]): IVoltPairingUrl | undefined {
	return urls.find(url => url.via === 'relay')
		?? urls.find(url => url.via === 'link')
		?? urls.find(url => url.via === 'cloudflare')
		?? urls.find(url => url.kind === 'lan' && !url.via)
		?? urls.find(url => url.via === 'ssh')
		?? urls.find(url => url.kind === 'tailnet');
}

/** Where the phone has to be for the link to work. */
export function phoneLinkReach(link: IVoltPairingUrl): string {
	if (link.via === 'relay') {
		return localize('voltAgent.phone.relay', "Works from anywhere through Volt Relay.");
	}
	if (link.via === 'link') {
		return localize('voltAgent.phone.link', "Works from anywhere through Volt Link.");
	}
	if (link.via === 'cloudflare') {
		return localize('voltAgent.phone.tunnel', "Works from anywhere.");
	}
	if (link.kind === 'tailnet') {
		return localize('voltAgent.phone.tailnet', "Your phone needs Tailscale on.");
	}
	return link.via ? localize('voltAgent.phone.ssh', "Works wherever your server does.") : localize('voltAgent.phone.lan', "Your phone needs to be on this Wi-Fi.");
}

/**
 * "Steer from your phone" in the row above the composer, once a chat is underway. Its card shows a
 * QR code that pairs the phone, or how to set that up. Hovering peeks at it; a click keeps it open.
 * Nothing is asked of the server (and no code is made) until the card opens.
 */
export class AgentPhoneChip extends Disposable {

	readonly element: HTMLButtonElement;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly card = $('.volt-phone-card');
	private readonly shown = this._register(new MutableDisposable<DisposableStore>());
	private readonly content = this._register(new DisposableStore());
	private showHandle: number | undefined;
	private hideHandle: number | undefined;
	private pinned = false;
	private code: IVoltPairingCode | undefined;
	/** The server run the code was made in. */
	private codeEpoch: string | undefined;
	/** Undefined while the first answer is on its way. */
	private link: IVoltPairingUrl | null | undefined;
	private known: ReadonlySet<string> | undefined;
	private paired: IVoltPairedDevice | undefined;
	private copied = false;
	private rendered = '';
	private ticking = false;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ILayoutService private readonly layoutService: ILayoutService,
	) {
		super();
		this.element = $('button.volt-agent-composer-chip.phone.volt-browser-dock-chip') as HTMLButtonElement;
		this.element.type = 'button';
		this.element.appendChild(renderIcon(Codicon.deviceMobile));
		append(this.element, $('span.volt-agent-composer-chip-label')).textContent = localize('voltAgent.phone.chip', "Steer from your phone");
		this.element.setAttribute('aria-haspopup', 'dialog');
		this.element.setAttribute('aria-expanded', 'false');
		this.element.classList.toggle('hidden', !this.visible);
		this.card.setAttribute('role', 'dialog');
		this.card.setAttribute('aria-label', localize('voltAgent.phone.chip', "Steer from your phone"));

		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(STEER_FROM_PHONE_SETTING)) {
				this.element.classList.toggle('hidden', !this.visible);
				if (!this.visible) {
					this.hide();
				}
				this._onDidChange.fire();
			}
		}));
		this._register(addDisposableListener(this.element, 'mouseenter', () => this.scheduleShow()));
		this._register(addDisposableListener(this.element, 'mouseleave', () => this.scheduleHide()));
		this._register(addDisposableListener(this.element, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (this.pinned) {
				this.hide();
				return;
			}
			this.pinned = true;
			this.show();
		}));
		this._register(addDisposableListener(this.card, 'mouseenter', () => this.cancelHide()));
		this._register(addDisposableListener(this.card, 'mouseleave', () => this.scheduleHide()));
		this._register(toDisposable(() => this.hide()));
	}

	/** Off in a browser: that is already the other device. */
	get visible(): boolean {
		return !isWeb && this.configurationService.getValue<boolean>(STEER_FROM_PHONE_SETTING) !== false;
	}

	private get client(): IAgentServerClientService | undefined {
		return this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentServerClientService));
	}

	private scheduleShow(): void {
		this.cancelHide();
		if (this.shown.value || this.showHandle !== undefined) {
			return;
		}
		this.showHandle = getWindow(this.element).setTimeout(() => {
			this.showHandle = undefined;
			this.show();
		}, SHOW_DELAY_MS);
	}

	private scheduleHide(): void {
		this.cancelShow();
		if (!this.shown.value || this.pinned || this.hideHandle !== undefined) {
			return;
		}
		this.hideHandle = getWindow(this.element).setTimeout(() => {
			this.hideHandle = undefined;
			this.hide();
		}, HIDE_DELAY_MS);
	}

	private cancelShow(): void {
		if (this.showHandle !== undefined) {
			getWindow(this.element).clearTimeout(this.showHandle);
			this.showHandle = undefined;
		}
	}

	private cancelHide(): void {
		if (this.hideHandle !== undefined) {
			getWindow(this.element).clearTimeout(this.hideHandle);
			this.hideHandle = undefined;
		}
	}

	hide(): void {
		this.cancelShow();
		this.cancelHide();
		this.pinned = false;
		this.shown.clear();
		this.content.clear();
		this.card.remove();
		this.element.classList.remove('open');
		this.element.setAttribute('aria-expanded', 'false');
	}

	private show(): void {
		this.cancelShow();
		this.cancelHide();
		if (this.shown.value || !this.element.isConnected) {
			return;
		}
		const store = new DisposableStore();
		this.shown.value = store;
		const win = getWindow(this.element);
		this.known = undefined;
		this.paired = undefined;
		this.rendered = '';
		this.element.classList.add('open');
		this.element.setAttribute('aria-expanded', 'true');
		(this.element.closest('.monaco-workbench') ?? win.document.body).appendChild(this.card);
		this.render();
		const timer = win.setInterval(() => void this.tick(), POLL_MS);
		store.add(toDisposable(() => win.clearInterval(timer)));
		store.add(addDisposableListener(win, 'resize', () => this.place()));
		store.add(addDisposableListener(win.document, 'mousedown', e => {
			const target = e.target as Node | null;
			if (target && !this.card.contains(target) && !this.element.contains(target)) {
				this.hide();
			}
		}, true));
		store.add(addDisposableListener(win.document, 'keydown', e => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				this.hide();
				this.element.focus();
			}
		}, true));
		const client = this.client;
		if (client) {
			// Codes live in the server's memory: one made before it restarted would be refused.
			store.add(client.onDidConnect(() => {
				this.code = undefined;
				void this.tick();
			}));
			if (this.codeEpoch !== client.connection.serverEpoch) {
				this.code = undefined;
			}
		}
		void this.tick();
	}

	/** Reads what the card needs: a code while it is fresh, and whether a phone has used it. */
	private async tick(): Promise<void> {
		if (this.ticking || this.paired) {
			return;
		}
		const store = this.shown.value;
		const client = this.client;
		if (!client?.isReady) {
			// Agents run in the window, or the server is still starting: setting it up is the way on.
			this.link = null;
			this.render();
			return;
		}
		this.ticking = true;
		try {
			const devices = await client.call<readonly IVoltPairedDevice[]>('pairing.devices');
			if (this.known) {
				this.paired = devices.find(device => device.role === 'device' && !this.known!.has(device.id));
			} else {
				this.known = new Set(devices.map(device => device.id));
			}
			if (this.paired) {
				this.code = undefined;
			} else if (!this.code || this.code.expiresAt - Date.now() < CODE_MIN_LEFT_MS || !this.link) {
				this.codeEpoch = client.connection.serverEpoch;
				this.code = await client.call<IVoltPairingCode>('pairing.createCode');
			}
			this.link = this.code ? pickPhoneLink(this.code.urls) ?? null : null;
		} catch {
			// The server is restarting: what is shown stays until the next try, except a card with nothing yet.
			this.link ??= null;
		} finally {
			this.ticking = false;
		}
		if (store && store === this.shown.value) {
			this.render();
		}
	}

	private render(): void {
		if (!this.shown.value) {
			return;
		}
		const key = JSON.stringify([this.link, this.paired?.id, this.copied]);
		if (key === this.rendered) {
			return;
		}
		this.rendered = key;
		this.content.clear();
		const card = this.card;
		card.replaceChildren();
		const { link, paired } = this;

		const scene = append(card, $('.volt-phone-scene'));
		append(scene, $('.sun'));
		append(scene, $('.ridge.far'));
		append(scene, $('.ridge.near'));
		if (paired) {
			append(scene, $('.done')).appendChild(renderIcon(Codicon.check));
		} else if (link) {
			renderQrCode(append(scene, $('.tile')), link.url, QR_SIZE, true);
		} else {
			this.renderPhone(scene, link === undefined);
		}

		const hide = append(scene, $('button.dismiss')) as HTMLButtonElement;
		hide.type = 'button';
		hide.setAttribute('aria-label', localize('voltAgent.phone.hide', "Hide this chip"));
		setAgentTooltip(hide, localize('voltAgent.phone.hideTip', "Hide this chip. Turn it back on with \"Steer From Phone\" in Settings."));
		hide.appendChild(renderIcon(Codicon.close));
		this.content.add(addDisposableListener(hide, 'click', () => void this.configurationService.updateValue(STEER_FROM_PHONE_SETTING, false)));

		append(card, $('.title')).textContent = paired
			? localize('voltAgent.phone.paired', "{0} is paired", paired.label)
			: localize('voltAgent.phone.chip', "Steer from your phone");
		append(card, $('.detail')).textContent = paired
			? localize('voltAgent.phone.pairedDetail', "Open this chat on it to follow the agent, answer its questions and send the next message.")
			: link
				? localize('voltAgent.phone.scan', "Scan with your camera to follow this chat, answer its questions and send messages. {0}", phoneLinkReach(link))
				: localize('voltAgent.phone.setUpDetail', "Follow this chat, answer the agent's questions and send the next message while you are away from your desk.");

		const actions = append(card, $('.buttons'));
		if (paired) {
			this.button(actions, 'primary', localize('voltAgent.phone.doneButton', "Done"), () => this.hide());
		} else if (link) {
			this.button(actions, 'primary', this.copied ? localize('voltAgent.phone.copied', "Copied") : localize('voltAgent.phone.copy', "Copy Link"), () => this.copy(link.url));
			this.button(actions, 'secondary', localize('voltAgent.phone.more', "More Ways"), () => void this.openAddDevice());
		} else if (link === null) {
			this.button(actions, 'primary', localize('voltAgent.phone.start', "Get Started"), () => void this.openAddDevice());
		} else {
			this.button(actions, 'primary', localize('voltAgent.phone.preparing', "Preparing Your Code"), () => undefined).enabled = false;
		}
		this.place();
	}

	private button(parent: HTMLElement, kind: 'primary' | 'secondary', label: string, run: () => void) {
		const button = this.content.add(createVoltButton(parent, kind));
		button.label = label;
		this.content.add(button.onDidClick(run));
		return button;
	}

	/** Before there is a code: a phone following the chat. */
	private renderPhone(scene: HTMLElement, waiting: boolean): void {
		const phone = append(scene, $('.phone'));
		append(phone, $('.island'));
		append(phone, $('.bubble.mine'));
		append(phone, $('.line'));
		append(phone, $('.line.short'));
		append(phone, $('.bubble'));
		append(phone, $('.line'));
		append(phone, $('.input'));
		phone.classList.toggle('waiting', waiting);
	}

	private async copy(url: string): Promise<void> {
		await this.clipboardService.writeText(url);
		this.copied = true;
		this.render();
		const win = getWindow(this.element);
		const timer = win.setTimeout(() => {
			this.copied = false;
			this.render();
		}, 1600);
		this.shown.value?.add(toDisposable(() => {
			win.clearTimeout(timer);
			this.copied = false;
		}));
	}

	/** Every way to connect, right over the chat. */
	private async openAddDevice(): Promise<void> {
		this.hide();
		if (this.client?.isReady) {
			const modules = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltFeatureModuleService));
			const module = await modules.activate<IVoltFeatureModule & IVoltRemoteDevicesModule>(REMOTE_DEVICES_FEATURE_ID);
			if (module) {
				module.showAddDevice(this.instantiationService, this.layoutService.activeContainer);
				return;
			}
		}
		await this.commandService.executeCommand(PAIR_DEVICE_COMMAND_ID);
	}

	/** Above the chip, its left edge on the chip's, inside the window. */
	private place(): void {
		const win = getWindow(this.element);
		const rect = this.element.getBoundingClientRect();
		const { offsetWidth: width, offsetHeight: height } = this.card;
		const above = rect.top - height - 8;
		this.card.style.left = `${Math.max(8, Math.min(rect.left, win.innerWidth - width - 8))}px`;
		this.card.style.top = `${above >= 8 ? above : Math.min(rect.bottom + 8, win.innerHeight - height - 8)}px`;
	}
}
