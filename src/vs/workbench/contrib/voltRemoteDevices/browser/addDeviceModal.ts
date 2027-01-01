/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/addDeviceModal.css';
import { $, addDisposableListener, append, clearNode, EventType, isKeyboardEvent } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { VOLT_ALLOW_NETWORK_COMMAND_ID as ALLOW_NETWORK_COMMAND_ID } from '../../../../platform/voltAgentServer/common/agentServerService.js';
import { IVoltConnectStatus, IVoltLinkPeer, IVoltPairedDevice, IVoltPairingCode, IVoltSshTunnelOptions, IVoltTunnelStatus, VoltTunnelKind } from '../../../../platform/voltAgentServer/common/protocol.js';
import { IVoltSiteAccountService, IVoltSiteAccountState } from '../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { IAgentServerClientService } from '../../../services/voltAgentServer/common/agentServerClient.js';
import { connectVoltBridge, isVoltSignInCancelled, voltBridgeNotice, VoltConnectQr } from '../../voltAgent/browser/account/voltConnectQr.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';
import { IRemoteModal, openRemoteModal, renderVoltMark } from '../../voltAgent/browser/remote/voltRemoteIntro.js';
import { renderQrCode } from '../../voltAgent/browser/remote/voltQrCode.js';
import { createVoltDropdown } from '../../voltAgent/browser/ui/dropdown/voltDropdown.js';
import type { VoltConnectionKind } from '../common/voltRemoteDevices.js';

type SshMode = 'reverse' | 'forward';

const POLL_MS = 1500;
const ROW_HEIGHT = 52;
const PEER_ROW_HEIGHT = 28;
const QR_SIZE = 180;
const DEFAULT_SSH_PORT = 8799;
const SVG_NS = 'http://www.w3.org/2000/svg';
const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download';
const CLOUDFLARED_DOWNLOAD = 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
const MAC_SHARING_SETTINGS = 'x-apple.systempreferences:com.apple.Sharing-Settings.extension';
const SPIN = ThemeIcon.modify(Codicon.loading, 'spin');

export function kindLabel(device: IVoltPairedDevice): string {
	const kind = device.kind === 'web' ? localize('devices.kindWeb', "Browser") : device.kind === 'tablet' ? localize('devices.kindTablet', "Tablet") : localize('devices.kindPhone', "Phone");
	return [kind, device.model, device.os].filter(Boolean).join(' · ');
}

/** Tailscale's nine dots. */
function tailscaleGlyph(): SVGElement {
	const document = mainWindow.document;
	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.classList.add('volt-tailscale-glyph');
	const bright = new Set([3, 4, 5, 7]);
	for (let i = 0; i < 9; i++) {
		const dot = document.createElementNS(SVG_NS, 'circle');
		dot.setAttribute('cx', String(3 + (i % 3) * 5));
		dot.setAttribute('cy', String(3 + Math.floor(i / 3) * 5));
		dot.setAttribute('r', '1.7');
		dot.setAttribute('fill', 'currentColor');
		dot.setAttribute('opacity', bright.has(i) ? '1' : '0.3');
		svg.appendChild(dot);
	}
	return svg;
}

/** Cloudflare's cloud, as an outline to sit with the codicons. */
function cloudflareGlyph(): SVGElement {
	const document = mainWindow.document;
	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '18');
	svg.setAttribute('height', '18');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.25');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	for (const d of ['M13.031 7.007c2.469 -.007 3.295 1.293 3.969 2.993c4 0 4.994 3.825 5 6h-20c-.001 -1.64 1.36 -2.954 3 -3c0 -1.5 1 -3 3 -3c.66 -1.942 2.562 -2.986 5.031 -2.993z', 'M12 13h6', 'M17 10l-2.5 6']) {
		const path = document.createElementNS(SVG_NS, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}

/** How a Volt Link peer is connected, in a few words: "direct, 12 ms", "relay", "not connected". */
export function linkPeerPath(peer: IVoltLinkPeer): string {
	if (!peer.connected) {
		return localize('addDevice.peerOffline', "not connected");
	}
	const path = peer.path === 'relay' ? localize('addDevice.peerRelay', "relay") : peer.path === 'direct' ? localize('addDevice.peerDirect', "direct") : localize('addDevice.peerConnected', "connected");
	return peer.rttMs === undefined ? path : localize('addDevice.peerRtt', "{0}, {1} ms", path, Math.round(peer.rttMs));
}

/**
 * The ticket as it may be shown: `voltlink://<first 8 of the id>...`. The ticket itself carries a
 * single-use invite, so it only ever goes to the clipboard.
 */
export function maskLinkTicket(id: string): string {
	return `voltlink://${id.slice(0, 8)}...`;
}

/** The Volt mark: Volt Connect is Volt's own way in. */
function voltGlyph(): SVGElement {
	return renderVoltMark(mainWindow.document.createElement('span'), 26);
}

/**
 * Writes `text` with each of `secrets` in it (addresses, host names, the account) in a span the
 * CSS blurs until hovered, so a shared screen does not show them.
 */
function appendPrivateText(parent: HTMLElement, text: string, secrets: readonly string[]): void {
	const found = secrets.filter(secret => secret.length > 2 && text.includes(secret)).sort((a, b) => b.length - a.length);
	if (!found.length) {
		parent.append(text);
		return;
	}
	const pattern = new RegExp(found.map(secret => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		const at = match.index ?? 0;
		if (at > last) {
			parent.append(text.slice(last, at));
		}
		append(parent, $('span.volt-private')).textContent = match[0];
		last = at + match[0].length;
	}
	if (last < text.length) {
		parent.append(text.slice(last));
	}
}

//#region The connection list

/**
 * What Add Device lists: Volt Connect (through getvolt.dev, with the Volt account), then the ways
 * in through the agent server. Volt Link and Volt Relay stay connection kinds of the agent server,
 * but are not offered here.
 */
export type AddDeviceKind = VoltConnectionKind | 'connect';

type ConnectionTone = 'ready' | 'off' | 'busy' | 'error';

interface IConnectionItem {
	readonly kind: AddDeviceKind;
	readonly label: string;
	readonly description: string;
	readonly icon: ThemeIcon | (() => SVGElement);
	/** A word beside the label (Recommended). */
	readonly badge?: string;
	/** Its state on this computer, on the right of the row. */
	readonly tone: ConnectionTone;
	readonly statusText: string;
}

interface IConnectionTemplate {
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly description: HTMLElement;
	readonly status: HTMLElement;
}

class ConnectionDelegate implements IListVirtualDelegate<IConnectionItem> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return ConnectionRenderer.TEMPLATE_ID;
	}
}

class ConnectionRenderer implements IListRenderer<IConnectionItem, IConnectionTemplate> {
	static readonly TEMPLATE_ID = 'voltConnection';
	readonly templateId = ConnectionRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IConnectionTemplate {
		const row = append(container, $('.volt-connect-row'));
		const icon = append(row, $('span.volt-connect-icon'));
		const text = append(row, $('span.volt-connect-text'));
		return {
			icon,
			label: append(text, $('span.volt-connect-label')),
			description: append(text, $('span.volt-connect-desc')),
			status: append(row, $('span.volt-connect-status')),
		};
	}

	renderElement(item: IConnectionItem, _index: number, template: IConnectionTemplate): void {
		template.icon.replaceChildren(ThemeIcon.isThemeIcon(item.icon) ? renderIcon(item.icon) : item.icon());
		template.label.textContent = item.label;
		if (item.badge) {
			append(template.label, $('span.volt-connect-badge')).textContent = item.badge;
		}
		template.description.textContent = item.description;
		template.status.className = `volt-connect-status ${item.tone}`;
		template.status.replaceChildren();
		if (item.statusText) {
			if (item.tone === 'busy') {
				template.status.appendChild(renderIcon(SPIN));
			} else {
				append(template.status, $('span.dot'));
			}
			append(template.status, $('span')).textContent = item.statusText;
		}
	}

	disposeTemplate(): void { }
}

type ConnectionDef = Pick<IConnectionItem, 'kind' | 'label' | 'description' | 'icon' | 'badge'>;

const VOLT_CONNECT: ConnectionDef = { kind: 'connect', label: localize('addDevice.connect', "Volt Connect"), description: localize('addDevice.connectDesc', "Through getvolt.dev, direct and encrypted. Sign in with Google."), icon: voltGlyph, badge: localize('addDevice.recommended', "Recommended") };

const CONNECTIONS: readonly ConnectionDef[] = [
	{ kind: 'lan', label: localize('addDevice.lan', "Same Wi-Fi"), description: localize('addDevice.lanDesc', "Phones and computers on this network"), icon: Codicon.radioTower },
	{ kind: 'tailscale', label: 'Tailscale', description: localize('addDevice.tailscaleDesc', "Your own devices, from any network"), icon: tailscaleGlyph },
	{ kind: 'cloudflare', label: localize('addDevice.cloudflare', "Cloudflare Tunnel"), description: localize('addDevice.cloudflareDesc', "A private https link, no account needed"), icon: cloudflareGlyph },
	{ kind: 'ssh', label: localize('addDevice.ssh', "SSH Tunnel"), description: localize('addDevice.sshDesc', "Through a server you can SSH into"), icon: Codicon.terminal },
];

/**
 * The ways Add Device offers, in order: Volt Connect first where this Volt has a getvolt.dev
 * account (the desktop app; a browser workbench has none), then the ways through the agent server.
 */
export function addDeviceKinds(hasAccount: boolean): AddDeviceKind[] {
	return [...(hasAccount ? [VOLT_CONNECT] : []), ...CONNECTIONS].map(connection => connection.kind);
}

/** The way Add Device opens on: the one asked for when it is offered, the first one otherwise. */
export function resolveAddDeviceKind(kind: AddDeviceKind | undefined, hasAccount: boolean): AddDeviceKind {
	const kinds = addDeviceKinds(hasAccount);
	return kind && kinds.includes(kind) ? kind : kinds[0];
}

/** Volt Connect on this computer, in a word: signed out, connecting, ready. */
function voltConnectState(state: IVoltSiteAccountState): Pick<IConnectionItem, 'tone' | 'statusText'> {
	if (!state.account) {
		return state.signingIn
			? { tone: 'busy', statusText: localize('addDevice.statusSigningIn', "Signing in") }
			: { tone: 'off', statusText: localize('addDevice.statusSignedOut', "Signed out") };
	}
	switch (state.bridge) {
		case 'online': return { tone: 'ready', statusText: localize('addDevice.statusReady', "Ready") };
		case 'connecting': return { tone: 'busy', statusText: localize('addDevice.statusConnecting', "Connecting") };
		case 'offline': return { tone: 'error', statusText: localize('addDevice.statusOffline', "Offline") };
		default: return { tone: 'off', statusText: localize('addDevice.statusOff', "Off") };
	}
}

function tunnelState(tunnel: Pick<IVoltTunnelStatus, 'state'> | undefined): Pick<IConnectionItem, 'tone' | 'statusText'> | undefined {
	switch (tunnel?.state) {
		case 'on': return { tone: 'ready', statusText: localize('addDevice.statusOn', "On") };
		case 'starting': return { tone: 'busy', statusText: localize('addDevice.statusStarting', "Starting") };
		case 'error': return { tone: 'error', statusText: localize('addDevice.statusError', "Stopped") };
		default: return undefined;
	}
}

/** What each way in needs on this computer, in a word or two. */
function connectionState(kind: VoltConnectionKind, status: IVoltConnectStatus | undefined): Pick<IConnectionItem, 'tone' | 'statusText'> {
	if (!status) {
		return { tone: 'off', statusText: '' };
	}
	const ready = { tone: 'ready' as const, statusText: localize('addDevice.statusReady', "Ready") };
	const off = { tone: 'off' as const, statusText: localize('addDevice.statusOff', "Off") };
	switch (kind) {
		case 'link':
			return tunnelState(status.tunnels.find(tunnel => tunnel.kind === 'link')) ?? off;
		case 'lan':
			return status.network && status.lanAddress ? ready : off;
		case 'relay':
			return !status.relay?.paired ? { tone: 'off', statusText: localize('addDevice.statusNotConnected', "Not connected") } : tunnelState(status.relay) ?? off;
		case 'tailscale':
			return !status.tailscale.installed ? { tone: 'off', statusText: localize('addDevice.statusNotInstalled', "Not installed") }
				: !status.tailscale.running ? { tone: 'off', statusText: localize('addDevice.statusSignedOut', "Signed out") }
					: status.network ? ready : off;
		case 'cloudflare':
			return tunnelState(status.tunnels.find(tunnel => tunnel.kind === 'cloudflare'))
				?? (status.cloudflared.installed ? off : { tone: 'off', statusText: localize('addDevice.statusNotInstalled', "Not installed") });
		case 'ssh':
			return tunnelState(status.tunnels.find(tunnel => tunnel.kind === 'ssh')) ?? off;
	}
}

//#endregion

//#region Steps

type StepState = 'done' | 'current' | 'todo' | 'error';

interface IStepAction {
	readonly label: string;
	readonly kind?: 'primary' | 'secondary' | 'ghost';
	readonly run: () => unknown;
}

interface IStepDef {
	readonly title: string;
	/** Whether this step is behind the user. */
	readonly done: boolean;
	/** Under the title while it is the step to do. */
	readonly detail?: string;
	/** Under the title once it is done. */
	readonly doneDetail?: string;
	readonly actions?: readonly IStepAction[];
	/** Buttons on the step once it is done (Stop Tunnel). */
	readonly doneActions?: readonly IStepAction[];
	/** It failed: why. */
	readonly error?: string;
	/** Working on it (a tunnel starting, an install): shown with a spinner instead of the buttons. */
	readonly working?: string;
	/** Buttons while it is working (Cancel, for a sign-in waiting on the browser). */
	readonly workingActions?: readonly IStepAction[];
	/** A warning on a done step (the tunnel is up but not reachable from outside). */
	readonly warning?: string;
	/** A command to copy (`ssh -L`). */
	readonly command?: string;
	/** The last step: waits for a device while it is the one to do. */
	readonly waits?: boolean;
}

interface IStep extends IStepDef {
	readonly state: StepState;
}

/** The steps for a way in, as a checklist: what is done, the one to do now, and what comes after. */
interface IView {
	readonly steps: readonly IStep[];
	/** Set when the connection works: a code's link can be shown for it. */
	readonly route?: string;
}

/** Done steps, then the first step not done (current, or failed), then the rest still to do. */
function sequence(defs: readonly IStepDef[]): IStep[] {
	let reached = false;
	return defs.map(def => {
		if (def.done && !reached) {
			return { ...def, state: 'done' as const };
		}
		if (!reached) {
			reached = true;
			return { ...def, state: def.error ? 'error' as const : 'current' as const };
		}
		return { ...def, state: 'todo' as const };
	});
}

//#endregion

//#region Volt Link peers

interface IPeerTemplate {
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly path: HTMLElement;
}

class PeerDelegate implements IListVirtualDelegate<IVoltLinkPeer> {
	getHeight(): number {
		return PEER_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return PeerRenderer.TEMPLATE_ID;
	}
}

class PeerRenderer implements IListRenderer<IVoltLinkPeer, IPeerTemplate> {
	static readonly TEMPLATE_ID = 'voltLinkPeer';
	readonly templateId = PeerRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IPeerTemplate {
		const row = append(container, $('.volt-link-peer-row'));
		return { icon: append(row, $('span.volt-link-peer-icon')), label: append(row, $('span.volt-link-peer-label')), path: append(row, $('span.volt-link-peer-path')) };
	}

	renderElement(peer: IVoltLinkPeer, _index: number, template: IPeerTemplate): void {
		template.icon.replaceChildren(renderIcon(peer.path === 'relay' ? Codicon.cloud : Codicon.arrowSwap));
		template.label.textContent = peer.label || peer.id.slice(0, 8);
		template.path.textContent = linkPeerPath(peer);
	}

	disposeTemplate(): void { }
}

//#endregion

export interface IAddDeviceOptions {
	/** The way it opens on. One that is not offered (Volt Link, Volt Relay) opens on the first way instead. */
	readonly kind?: AddDeviceKind;
	/** A device paired (the Devices page lists it), or scanned Volt Connect's code. */
	readonly onDidPair?: () => void;
	readonly onDidClose?: () => void;
}

/**
 * Add Device: pick how the phone or browser reaches this computer from a list (Volt Connect, this
 * Wi-Fi, Tailscale, a Cloudflare tunnel, SSH), follow its steps right here, then scan the QR code on
 * the left or open the link. Turns green when the device pairs. Codes renew on their own while open.
 */
export function showAddDeviceModal(container: HTMLElement, instantiationService: IInstantiationService, options: IAddDeviceOptions = {}): void {
	instantiationService.createInstance(AddDeviceModal, container, options);
}

class AddDeviceModal {

	private readonly modal: IRemoteModal;
	private readonly store: DisposableStore;
	private readonly list: WorkbenchList<IConnectionItem>;
	/** The getvolt.dev account: undefined in a browser workbench, which has none (and so no Volt Connect). */
	private readonly account: IVoltSiteAccountService | undefined;
	private readonly connections: readonly ConnectionDef[];
	private kind: AddDeviceKind;
	/** Volt Connect's code while it is the picked way and this computer is reachable: it makes and renews its own. */
	private connectQr: { readonly qr: VoltConnectQr; readonly store: DisposableStore } | undefined;
	/** Who scanned Volt Connect's code. */
	private connectClaimed: string | undefined;
	private signingIn = false;
	private sshMode: SshMode = 'reverse';
	private status: IVoltConnectStatus | undefined;
	private statusError: string | undefined;
	private code: IVoltPairingCode | undefined;
	/** The route the current code was made for: a code without its link is not made again for it. */
	private codeRoute: string | undefined;
	private creatingCode = false;
	private known: Set<string> | undefined;
	private paired: IVoltPairedDevice | undefined;
	private busy: string | undefined;
	private actionError: string | undefined;
	private restarting = false;
	private copied: 'link' | 'command' | 'ticket' | false = false;
	/** Goes up when Volt Link's ticket changes, so its Copy button copies the current one (the ticket itself is kept out of the render key). */
	private ticketVersion = 0;
	private ticketSeen: string | undefined;
	private peerList: WorkbenchList<IVoltLinkPeer> | undefined;
	private peersListed = '';
	/** The link and the ssh command show as dots until their eye is clicked. */
	private readonly revealed = new Set<'link' | 'command'>();
	private ssh: { target: string; remotePort: string; publicUrl: string } = { target: '', remotePort: String(DEFAULT_SSH_PORT), publicUrl: '' };
	private sshPrefilled = false;
	/** What is pasted into the relay's field, and whether that field is on screen. */
	private relayLink = '';
	private relayForm = false;
	private rendered = '';
	private listed = '';
	private readonly renderStore = new DisposableStore();
	private readonly formStore = new DisposableStore();

	private readonly heroStage: HTMLElement;
	private readonly form: HTMLElement;
	private readonly steps: HTMLElement;
	private readonly link: HTMLElement;
	private readonly peers: HTMLElement;
	private readonly actions: HTMLElement;

	constructor(
		container: HTMLElement,
		private readonly options: IAddDeviceOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@IContextViewService private readonly contextView: IContextViewService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IOpenerService private readonly opener: IOpenerService,
		@ICommandService private readonly commands: ICommandService,
	) {
		this.account = instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltSiteAccountService));
		this.connections = this.account ? [VOLT_CONNECT, ...CONNECTIONS] : CONNECTIONS;
		this.kind = resolveAddDeviceKind(options.kind, !!this.account);
		this.modal = openRemoteModal(container, 'volt-add-device', () => options.onDidClose?.(), { split: true });
		this.store = this.modal.store;
		this.store.add(this.renderStore);
		this.store.add(this.formStore);
		this.store.add(toDisposable(() => this.connectQr?.store.dispose()));
		const { body, hero } = this.modal;

		this.heroStage = append(hero, $('.stage'));

		const head = append(body, $('.head'));
		const title = append(head, $('h2'));
		title.textContent = localize('addDevice.title', "Add a device");
		this.modal.labelWith(title);
		append(head, $('p.subtitle')).textContent = localize('addDevice.subtitle', "Choose how your phone or browser reaches this computer, then scan the code.");

		append(body, $('.section-label')).textContent = localize('addDevice.connectOver', "Connect over");
		const listHost = append(body, $('.volt-connect-list'));
		listHost.style.height = `${this.connections.length * ROW_HEIGHT}px`;
		this.list = this.store.add(instantiationService.createInstance(WorkbenchList<IConnectionItem>, 'voltAddDeviceConnections', listHost, new ConnectionDelegate(), [new ConnectionRenderer()], {
			identityProvider: { getId: (item: IConnectionItem) => item.kind },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('addDevice.connectionsAria', "How the device connects"),
				getAriaLabel: (item: IConnectionItem) => item.statusText ? `${item.label}, ${item.statusText}` : item.label,
			},
		}));
		this.list.layout(this.connections.length * ROW_HEIGHT);
		this.updateList();
		const index = this.connections.findIndex(connection => connection.kind === this.kind);
		this.list.setSelection([index]);
		this.list.setFocus([index]);
		this.store.add(this.list.onDidOpen(e => e.element && this.pick(e.element.kind)));
		// Arrow keys move the selection too: the steps follow the row in focus.
		this.store.add(this.list.onDidChangeFocus(e => {
			const item = e.elements[0];
			if (item && e.browserEvent && isKeyboardEvent(e.browserEvent)) {
				this.list.setSelection([...e.indexes]);
				this.pick(item.kind);
			}
		}));

		const detail = append(body, $('.detail'));
		this.form = append(detail, $('.connect-form'));
		this.steps = append(detail, $('ol.volt-connect-steps'));
		this.link = append(detail, $('.connect-link'));
		this.peers = append(detail, $('.volt-link-peers.empty'));
		this.actions = append(body, $('.actions'));

		this.renderForm();
		this.render(true);
		const timer = this.modal.window.setInterval(() => void this.tick(), POLL_MS);
		const clock = this.modal.window.setInterval(() => this.updateExpiry(), 1000);
		this.store.add(toDisposable(() => {
			this.modal.window.clearInterval(timer);
			this.modal.window.clearInterval(clock);
		}));
		// Codes live in the server's memory: one made before it restarted would be refused.
		this.store.add(this.client.onDidConnect(() => {
			this.code = undefined;
			void this.tick();
		}));
		// Signed in, signed out, this computer reachable or not: Volt Connect's row and steps follow.
		if (this.account) {
			this.store.add(this.account.onDidChange(() => {
				this.updateList();
				this.render();
			}));
		}
		this.modal.window.requestAnimationFrame(() => this.list.domFocus());
		void this.start();
	}

	private get closed(): boolean {
		return this.store.isDisposed;
	}

	private pick(kind: AddDeviceKind): void {
		if (kind === this.kind) {
			return;
		}
		this.kind = kind;
		this.actionError = undefined;
		this.renderForm();
		this.render(true);
		this.updatePeers();
		void this.tick();
	}

	private updateList(): void {
		const account = this.account;
		const items = this.connections.map(connection => ({
			...connection,
			...(connection.kind !== 'connect' ? connectionState(connection.kind, this.status) : account ? voltConnectState(account.state) : { tone: 'off' as const, statusText: '' }),
		}));
		const key = JSON.stringify(items.map(item => [item.tone, item.statusText]));
		if (key === this.listed) {
			return;
		}
		this.listed = key;
		this.list.splice(0, this.list.length, items);
	}

	private async start(): Promise<void> {
		try {
			await this.client.whenReady;
			const devices = await this.client.call<readonly IVoltPairedDevice[]>('pairing.devices');
			this.known = new Set(devices.map(device => device.id));
		} catch {
			this.known = new Set();
		}
		await this.tick();
	}

	private async tick(): Promise<void> {
		if (this.closed) {
			return;
		}
		try {
			this.status = await this.client.call<IVoltConnectStatus>('connect.status');
			this.statusError = undefined;
			this.restarting = false;
		} catch (err) {
			// While the server restarts (network access changed) calls fail for a few seconds.
			this.statusError = this.restarting ? undefined : toErrorMessage(err);
		}
		if (this.closed) {
			return;
		}
		// `ssh -L` from another computer forwards to the tunnel listener: open it for the command.
		if (this.kind === 'ssh' && this.sshMode === 'forward' && this.status?.remoteLogin && !this.status.tunnelPort) {
			try {
				const tunnelPort = await this.client.call<number>('connect.listener');
				this.status = { ...this.status, tunnelPort };
			} catch (err) {
				this.actionError = toErrorMessage(err);
			}
		}
		this.prefillSsh();
		if (this.kind === 'relay' && this.relayForm !== this.needsRelayLink()) {
			this.renderForm();
		}
		await this.ensureCode();
		await this.watchPairing();
		if (this.closed) {
			return;
		}
		this.updateList();
		this.render();
		this.updatePeers();
	}

	/**
	 * Who is connected over Volt Link and how ("MacBook: direct, 12 ms"): one line, or a list when
	 * there are more. Kept apart from `render`, since the latency changes with every poll.
	 */
	private updatePeers(): void {
		const tunnel = this.tunnel('link');
		const peers = this.kind === 'link' && tunnel?.state === 'on' ? (tunnel.link?.peers ?? []).filter(peer => peer.connected) : [];
		const key = JSON.stringify(peers.map(peer => [peer.id, peer.label, peer.path, peer.rttMs === undefined ? undefined : Math.round(peer.rttMs)]));
		if (key === this.peersListed) {
			return;
		}
		this.peersListed = key;
		this.peers.classList.toggle('empty', !peers.length);
		this.peers.classList.toggle('single', peers.length === 1);
		let line = this.peers.querySelector<HTMLElement>('.volt-link-peer-line');
		let host = this.peers.querySelector<HTMLElement>('.volt-link-peer-list');
		if (!line || !host) {
			append(this.peers, $('.block-label')).textContent = localize('addDevice.peersLabel', "Connected over Volt Link");
			line = append(this.peers, $('.volt-link-peer-line'));
			host = append(this.peers, $('.volt-link-peer-list'));
		}
		line.textContent = peers.length === 1 ? localize('addDevice.peerLine', "{0}: {1}", peers[0].label || peers[0].id.slice(0, 8), linkPeerPath(peers[0])) : '';
		const rows = peers.length > 1 ? peers : [];
		if (rows.length && !this.peerList) {
			this.peerList = this.store.add(this.instantiationService.createInstance(WorkbenchList<IVoltLinkPeer>, 'voltAddDeviceLinkPeers', host, new PeerDelegate(), [new PeerRenderer()], {
				identityProvider: { getId: (peer: IVoltLinkPeer) => peer.id },
				multipleSelectionSupport: false,
				horizontalScrolling: false,
				alwaysConsumeMouseWheel: false,
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('addDevice.peersAria', "Devices connected over Volt Link"),
					getAriaLabel: (peer: IVoltLinkPeer) => `${peer.label}, ${linkPeerPath(peer)}`,
				},
			}));
		}
		host.style.height = `${rows.length * PEER_ROW_HEIGHT}px`;
		if (this.peerList) {
			this.peerList.layout(rows.length * PEER_ROW_HEIGHT);
			this.peerList.splice(0, this.peerList.length, rows);
		}
	}

	/** The SSH fields start from the tunnel used last time. */
	private prefillSsh(): void {
		if (this.sshPrefilled || !this.status) {
			return;
		}
		this.sshPrefilled = true;
		const saved = this.status.tunnels.find(tunnel => tunnel.kind === 'ssh')?.ssh;
		if (saved) {
			this.ssh = { target: saved.target, remotePort: String(saved.remotePort), publicUrl: saved.publicUrl ?? '' };
		}
		if (this.kind === 'ssh') {
			this.renderForm();
		}
	}

	private tunnel(kind: VoltTunnelKind): IVoltTunnelStatus | undefined {
		return this.status?.tunnels.find(tunnel => tunnel.kind === kind);
	}

	/** The pairing link for the picked connection, from the code's links. */
	private linkFor(code: IVoltPairingCode | undefined): string | undefined {
		if (!code) {
			return undefined;
		}
		const status = this.status;
		switch (this.kind) {
			case 'connect':
				// Volt Connect's code is getvolt.dev's, not the agent server's: its panel holds the link.
				return undefined;
			case 'link':
				return code.urls.find(url => url.via === 'link')?.url;
			case 'lan': {
				const lan = code.urls.filter(url => url.kind === 'lan' && !url.via);
				return (lan.find(url => status?.lanAddress && url.url.includes(`//${status.lanAddress}:`)) ?? lan[0])?.url;
			}
			case 'tailscale':
				return code.urls.find(url => url.kind === 'tailnet')?.url;
			case 'relay':
				return code.urls.find(url => url.via === 'relay')?.url;
			case 'cloudflare':
				return code.urls.find(url => url.via === 'cloudflare')?.url;
			case 'ssh':
				if (this.sshMode === 'forward') {
					return status?.tunnelPort ? `http://localhost:${status.tunnelPort}/pair#code=${code.code}` : undefined;
				}
				return code.urls.find(url => url.via === 'ssh')?.url;
		}
	}

	private async ensureCode(): Promise<void> {
		const route = this.view().route;
		if (!route || this.creatingCode || this.paired || this.closed) {
			return;
		}
		const fresh = !!this.code && this.code.expiresAt - Date.now() > 15_000;
		if (fresh && (this.linkFor(this.code) || this.codeRoute === route)) {
			return;
		}
		this.creatingCode = true;
		try {
			this.code = await this.client.call<IVoltPairingCode>('pairing.createCode');
			this.codeRoute = route;
			this.copied = false;
		} catch (err) {
			this.actionError = toErrorMessage(err);
		} finally {
			this.creatingCode = false;
		}
	}

	/** A device that was not there when the dialog opened has paired. */
	private async watchPairing(): Promise<void> {
		if (!this.code || !this.known || this.paired) {
			return;
		}
		try {
			const devices = await this.client.call<readonly IVoltPairedDevice[]>('pairing.devices');
			const added = devices.find(device => !this.known!.has(device.id) && device.role === 'device');
			if (added) {
				this.paired = added;
				this.code = undefined;
				this.options.onDidPair?.();
			}
		} catch {
			// next tick
		}
	}

	private async act(label: string, run: () => Promise<unknown>): Promise<void> {
		this.busy = label;
		this.actionError = undefined;
		this.render();
		try {
			await run();
		} catch (err) {
			this.actionError = toErrorMessage(err);
		} finally {
			this.busy = undefined;
		}
		await this.tick();
	}

	private open(url: string): void {
		void this.opener.open(URI.parse(url), { openExternal: true });
	}

	private allowNetwork(label: string): IStepAction[] {
		if (!CommandsRegistry.getCommand(ALLOW_NETWORK_COMMAND_ID)) {
			return [];
		}
		return [{
			label, kind: 'primary', run: () => this.act(localize('addDevice.restarting', "Restarting Volt's server…"), async () => {
				this.restarting = true;
				await this.commands.executeCommand(ALLOW_NETWORK_COMMAND_ID);
			}),
		}];
	}

	private allowDetail(): string {
		return CommandsRegistry.getCommand(ALLOW_NETWORK_COMMAND_ID)
			? localize('addDevice.allowDetail', "Volt restarts its server to listen on the network. Running chats pause and can be resumed.")
			: localize('addDevice.allowOnComputer', "Allow it from Volt on the computer it runs on.");
	}

	private scanStep(done: boolean, detail: string): IStepDef {
		return { title: localize('addDevice.scan', "Scan the code with your phone"), done, detail, waits: true };
	}

	private tunnelStep(tunnel: IVoltTunnelStatus | undefined, start: () => Promise<unknown>, startDetail: string, startingText: string): IStepDef {
		const state = tunnel?.state ?? 'off';
		const startAction = { label: localize('addDevice.startTunnel', "Start Tunnel"), kind: 'primary' as const, run: () => this.act(startingText, start) };
		const stop = { label: localize('addDevice.stopTunnel', "Stop"), kind: 'ghost' as const, run: () => this.act(localize('addDevice.stopping', "Stopping the tunnel…"), () => this.client.call('connect.stop', tunnel?.kind)) };
		return {
			title: state === 'on' ? localize('addDevice.tunnelOpen', "Tunnel open") : localize('addDevice.startTheTunnel', "Start the tunnel"),
			done: state === 'on',
			detail: startDetail,
			doneDetail: tunnel?.url?.replace(/^https?:\/\//, ''),
			warning: tunnel?.reachable === false ? tunnel.note : undefined,
			actions: state === 'error' ? [{ ...startAction, label: localize('addDevice.tryAgain', "Try Again") }] : [startAction],
			doneActions: [stop],
			error: state === 'error' ? tunnel?.error : undefined,
			working: state === 'starting' ? (tunnel?.note ?? startingText) : undefined,
		};
	}

	/** Whether the picked way shows a code a device can scan now. */
	private hasCode(): boolean {
		return this.kind === 'connect' ? !!this.connectQr?.qr.link : !!this.linkFor(this.code);
	}

	/**
	 * Volt Connect's code lives while it is the picked way, the account is signed in and this
	 * computer is reachable through getvolt.dev. Its panel makes and renews the code itself.
	 */
	private syncConnectQr(): void {
		const state = this.kind === 'connect' && !this.paired ? this.account?.state : undefined;
		if (!state?.account || state.bridge !== 'online') {
			this.connectQr?.store.dispose();
			this.connectQr = undefined;
			return;
		}
		if (this.connectQr) {
			return;
		}
		// A new code: nobody has scanned it yet.
		this.connectClaimed = undefined;
		const store = new DisposableStore();
		const qr = store.add(this.instantiationService.createInstance(VoltConnectQr, { size: QR_SIZE }));
		store.add(qr.onDidChange(() => this.render()));
		store.add(qr.onDidClaim(name => {
			this.connectClaimed = name;
			this.options.onDidPair?.();
			this.render();
		}));
		this.connectQr = { qr, store };
	}

	private async signIn(): Promise<void> {
		const account = this.account;
		if (!account || this.signingIn) {
			return;
		}
		this.signingIn = true;
		this.actionError = undefined;
		this.render();
		try {
			await account.signIn();
			// The agent server, then the bridge: the next step ticks itself off once this computer is reachable.
			await connectVoltBridge(this.commands);
		} catch (err) {
			if (!isVoltSignInCancelled(err)) {
				this.actionError = toErrorMessage(err);
			}
		} finally {
			this.signingIn = false;
		}
		this.render();
	}

	/** Volt Connect: sign in, have this computer reachable through getvolt.dev, scan. Nothing of it waits on the agent server's status. */
	private connectView(): IView {
		const state = this.account?.state;
		if (!state) {
			return { steps: [] };
		}
		const account = state.account;
		const notice = voltBridgeNotice(state);
		const waiting = !account && (this.signingIn || state.signingIn);
		const signIn: IStepDef = {
			title: account ? localize('addDevice.connectSignedIn', "Signed in to Volt") : localize('addDevice.connectSignIn', "Sign in to Volt"),
			done: !!account,
			detail: localize('addDevice.connectSignInDetail', "Use your getvolt.dev account. Your browser opens to sign in with Google."),
			doneDetail: account?.email,
			actions: state.available ? [{ label: this.actionError ? localize('addDevice.tryAgain', "Try Again") : localize('addDevice.connectGoogle', "Continue with Google"), kind: 'primary', run: () => this.signIn() }] : [],
			error: state.available ? undefined : localize('addDevice.connectNotPackaged', "Signing in to getvolt.dev is not in this build of Volt yet."),
			working: waiting ? localize('addDevice.connectWaiting', "Finish signing in in your browser…") : undefined,
			workingActions: [{ label: localize('addDevice.connectCancel', "Cancel"), run: () => this.account?.cancelSignIn() }],
		};
		const offline = state.bridge === 'offline' && notice
			? (notice.detail ? localize('addDevice.connectOfflineWhy', "{0} ({1}). Volt keeps trying.", notice.text, notice.detail) : localize('addDevice.connectOffline', "{0}. Volt keeps trying.", notice.text))
			: undefined;
		const reach: IStepDef = {
			title: notice ? localize('addDevice.connectReach', "Connect this computer to getvolt.dev") : localize('addDevice.connectReached', "This computer is on getvolt.dev"),
			done: !notice,
			detail: notice?.text,
			doneDetail: localize('addDevice.connectReachedDetail', "Devices connect to it directly and encrypted. getvolt.dev only introduces them."),
			actions: notice?.action ? [{ label: notice.action, kind: 'primary', run: () => this.act(localize('addDevice.connectStarting', "Connecting to getvolt.dev…"), () => connectVoltBridge(this.commands)) }] : [],
			error: offline,
			working: state.bridge === 'connecting' ? notice?.text : undefined,
		};
		const scan: IStepDef = this.connectClaimed
			? {
				title: localize('addDevice.connectClaimed', "{0} scanned the code", this.connectClaimed),
				done: true,
				doneDetail: localize('addDevice.connectClaimedDetail', "It opens Volt from this computer once it is signed in to the same account. Remove it in the account menu, under Devices."),
			}
			: this.scanStep(false, localize('addDevice.connectScan', "Or open getvolt.dev on the phone and tap Scan QR. Works from any network."));
		return { steps: sequence([signIn, reach, scan]) };
	}

	private view(): IView {
		const kind = this.kind;
		if (kind === 'connect') {
			return this.connectView();
		}
		const status = this.status;
		if (!status) {
			return {
				steps: [{
					state: this.statusError ? 'error' : 'current',
					title: localize('addDevice.checking', "Checking this computer"),
					done: false,
					...(this.statusError ? { error: this.statusError } : { working: localize('addDevice.checkingDetail', "Looking for Wi-Fi, Tailscale and tunnels…") }),
				}],
			};
		}
		switch (kind) {
			case 'link': {
				const tunnel = this.tunnel('link');
				const state = tunnel?.state ?? 'off';
				const on = state === 'on';
				const gateway = !!tunnel?.link?.gatewayUrl;
				const turningOn = localize('addDevice.linkStarting', "Starting this computer's encrypted link");
				return {
					steps: sequence([
						{
							title: on ? localize('addDevice.linkOn', "Volt Link is on") : localize('addDevice.linkTurnOn', "Turn on Volt Link"),
							done: on,
							detail: localize('addDevice.linkTurnOnDetail', "Your devices connect straight to this computer, encrypted end to end. A relay carries the connection only when no direct path exists, and cannot read it."),
							doneDetail: tunnel?.note ?? localize('addDevice.linkOnDetail', "Only devices you pair can connect."),
							actions: [{ label: state === 'error' ? localize('addDevice.tryAgain', "Try Again") : localize('addDevice.linkTurnOnButton', "Turn On"), kind: 'primary', run: () => this.act(turningOn, () => this.client.call('connect.start', 'link')) }],
							doneActions: [{ label: localize('addDevice.linkTurnOff', "Turn Off"), kind: 'ghost', run: () => this.act(localize('addDevice.linkStopping', "Turning Volt Link off"), () => this.client.call('connect.stop', 'link')) }],
							error: state === 'error' ? (tunnel?.error ?? tunnel?.note ?? localize('addDevice.linkFailed', "Volt Link stopped.")) : undefined,
							working: state === 'starting' ? (tunnel?.note ?? turningOn) : undefined,
						},
						gateway
							? this.scanStep(false, localize('addDevice.linkScan', "Works from any network, on Wi-Fi or mobile data."))
							: { title: localize('addDevice.linkOther', "Connect another computer"), done: false, detail: localize('addDevice.linkOtherDetail', "Run the command below on it. It pairs over the encrypted link."), waits: true },
					]),
					route: on && tunnel?.link ? `link:${tunnel.link.id}:${tunnel.link.gatewayUrl ?? ''}` : undefined,
				};
			}
			case 'lan': {
				const noLan = status.network && !status.lanAddress;
				return {
					steps: sequence([
						{
							title: localize('addDevice.allowLan', "Allow connections on this network"),
							done: status.network && !!status.lanAddress,
							detail: this.allowDetail(),
							doneDetail: localize('addDevice.lanListening', "Listening at {0}", `${status.lanAddress}:${status.port}`),
							actions: this.allowNetwork(localize('addDevice.allow', "Allow")),
							error: noLan ? localize('addDevice.noLan', "This computer is not on a local network. Join Wi-Fi, or pick Tailscale or a tunnel.") : undefined,
						},
						this.scanStep(false, localize('addDevice.lanScan', "Or open the link in a browser on the same Wi-Fi.")),
					]),
					route: status.network && status.lanAddress ? `lan:${status.lanAddress}` : undefined,
				};
			}
			case 'tailscale': {
				const tailscale = status.tailscale;
				const name = tailscale.dnsName ?? tailscale.ip ?? '';
				const checkAgain = { label: localize('addDevice.checkAgain', "Check Again"), run: () => this.tick() };
				return {
					steps: sequence([
						{
							title: localize('addDevice.tsInstall', "Install Tailscale"),
							done: tailscale.installed,
							detail: localize('addDevice.tsInstallDetail', "On this computer and on your phone."),
							actions: [{ label: localize('addDevice.getTailscale', "Get Tailscale"), kind: 'primary', run: () => this.open(TAILSCALE_DOWNLOAD) }, checkAgain],
						},
						{
							title: localize('addDevice.tsSignIn', "Sign in to Tailscale"),
							done: tailscale.running,
							detail: localize('addDevice.tsSignInDetail', "Open Tailscale on this computer and sign in."),
							doneDetail: tailscale.tailnet ? localize('addDevice.tsSignedIn', "{0} on {1}", name, tailscale.tailnet) : name,
							actions: [checkAgain],
						},
						{
							title: localize('addDevice.tsAllow', "Allow connections from your tailnet"),
							done: status.network,
							detail: this.allowDetail(),
							doneDetail: localize('addDevice.tsListening', "Listening at {0}", `${tailscale.ip ?? name}:${status.port}`),
							actions: this.allowNetwork(localize('addDevice.allow', "Allow")),
						},
						this.scanStep(false, localize('addDevice.tsScan', "Turn on Tailscale on the phone, signed in to the same account.")),
					]),
					route: tailscale.running && status.network && tailscale.ip ? `tailnet:${tailscale.ip}` : undefined,
				};
			}
			case 'relay': {
				const relay = status.relay;
				const state = relay?.state ?? 'off';
				const turnOn = localize('addDevice.relayStarting', "Opening an encrypted tunnel and pointing your link at it…");
				const start = { label: state === 'error' ? localize('addDevice.tryAgain', "Try Again") : localize('addDevice.relayTurnOn', "Turn On"), kind: 'primary' as const, run: () => this.act(turnOn, () => this.client.call('connect.start', 'relay')) };
				return {
					steps: sequence([
						{
							title: localize('addDevice.relayConnect', "Connect to your Volt Relay"),
							done: !!relay?.paired,
							detail: localize('addDevice.relayConnectDetail', "Run \"volt-relay pair\" where your relay runs, then paste the link it prints above."),
							doneDetail: relay?.host,
							actions: [{ label: localize('addDevice.relayConnectButton', "Connect"), kind: 'primary', run: () => this.act(localize('addDevice.relayConnecting', "Connecting to the relay…"), () => this.connectRelay()) }],
						},
						...(this.tunnel('cloudflare')?.state === 'on' || status.cloudflared.installed ? [] : [this.cloudflaredStep(status)]),
						{
							title: state === 'on' ? localize('addDevice.relayOn', "Your link is on") : localize('addDevice.relayTurnOnTitle', "Turn on your link"),
							done: state === 'on',
							detail: localize('addDevice.relayTurnOnDetail', "The relay keeps one link for this computer. Your chats go through an encrypted tunnel, not the relay, and only devices you pair can connect."),
							doneDetail: localize('addDevice.relayOnDetail', "It keeps working when the network or the tunnel changes."),
							actions: [start],
							doneActions: [{ label: localize('addDevice.relayTurnOff', "Turn Off"), kind: 'ghost', run: () => this.act(localize('addDevice.relayStopping', "Turning the link off…"), () => this.client.call('connect.stop', 'relay')) }],
							error: state === 'error' ? relay?.error : undefined,
							working: state === 'starting' ? turnOn : undefined,
						},
						this.scanStep(false, localize('addDevice.relayScan', "Works from any network, on Wi-Fi or mobile data.")),
					]),
					route: state === 'on' ? relay?.link : undefined,
				};
			}
			case 'cloudflare': {
				const tunnel = this.tunnel('cloudflare');
				return {
					steps: sequence([
						this.cloudflaredStep(status),
						this.tunnelStep(tunnel, () => this.client.call('connect.start', 'cloudflare'),
							localize('addDevice.cfStartDetail', "Cloudflare gives this computer a random https address. Only devices you pair can use it."),
							localize('addDevice.cfStarting', "Opening a tunnel through Cloudflare…")),
						this.scanStep(false, localize('addDevice.cfScan', "Works from any network. Scan again if the tunnel restarts: its address changes.")),
					]),
					route: tunnel?.state === 'on' ? tunnel.url : undefined,
				};
			}
			case 'ssh': {
				if (this.sshMode === 'forward') {
					const command = status.tunnelPort ? `ssh -N -L ${status.tunnelPort}:127.0.0.1:${status.tunnelPort} ${status.user}@${status.hostname}` : undefined;
					return {
						steps: sequence([
							{
								title: localize('addDevice.remoteLogin', "Turn on Remote Login"),
								done: status.remoteLogin,
								detail: localize('addDevice.remoteLoginDetail', "System Settings > General > Sharing, so the other computer can SSH in."),
								actions: [{ label: localize('addDevice.openSharing', "Open Sharing Settings"), kind: 'primary', run: () => this.open(MAC_SHARING_SETTINGS) }, { label: localize('addDevice.checkAgain', "Check Again"), run: () => this.tick() }],
							},
							{
								title: localize('addDevice.forwardRun', "On the other computer, run this and open the link"),
								done: false,
								detail: localize('addDevice.forwardDetail', "Keep the command running while you use Volt there."),
								command,
								waits: true,
								working: command ? undefined : localize('addDevice.preparing', "Preparing…"),
							},
						]),
						route: command ? `forward:${status.tunnelPort}` : undefined,
					};
				}
				const tunnel = this.tunnel('ssh');
				return {
					steps: sequence([
						this.tunnelStep(tunnel, () => this.client.call('connect.start', 'ssh', this.sshOptions()),
							localize('addDevice.sshStartDetail', "Volt runs ssh -R with your keys, never a password, and reconnects when the network changes."),
							localize('addDevice.sshStarting', "Connecting to {0}…", this.ssh.target || localize('addDevice.server', "the server"))),
						this.scanStep(false, localize('addDevice.sshScan', "Works from anywhere that can reach your server.")),
					]),
					route: tunnel?.state === 'on' ? tunnel.url : undefined,
				};
			}
		}
	}

	private cloudflaredStep(status: IVoltConnectStatus): IStepDef {
		const cloudflared = status.cloudflared;
		return {
			title: localize('addDevice.cfInstall', "Install cloudflared"),
			done: cloudflared.installed || this.tunnel('cloudflare')?.state === 'on',
			detail: localize('addDevice.cfInstallDetail', "A small free tool from Cloudflare. No account or domain needed."),
			actions: cloudflared.canInstall
				? [{ label: localize('addDevice.installCf', "Install"), kind: 'primary', run: () => this.act(localize('addDevice.installing', "Installing with Homebrew…"), () => this.client.call('connect.installCloudflared')) }]
				: [{ label: localize('addDevice.downloadCf', "Download"), kind: 'primary', run: () => this.open(CLOUDFLARED_DOWNLOAD) }, { label: localize('addDevice.checkAgain', "Check Again"), run: () => this.tick() }],
			working: cloudflared.installing ? localize('addDevice.installing', "Installing with Homebrew…") : undefined,
			error: cloudflared.installError,
		};
	}

	private needsRelayLink(): boolean {
		return this.kind === 'relay' && !!this.status && !this.status.relay?.paired;
	}

	private async connectRelay(): Promise<void> {
		const link = this.relayLink.trim();
		if (!link) {
			throw new Error(localize('addDevice.relayNeedLink', "Paste the link from \"volt-relay pair\" first."));
		}
		await this.client.call('relay.connect', link);
		this.relayLink = '';
		// Connected: the link is the next thing wanted, so it turns on right away.
		if (this.status?.cloudflared.installed) {
			await this.client.call('connect.start', 'relay');
		}
	}

	private sshOptions(): IVoltSshTunnelOptions {
		const target = this.ssh.target.trim();
		if (!target) {
			throw new Error(localize('addDevice.sshNeedTarget', "Enter the server to connect to."));
		}
		return { target, remotePort: Number(this.ssh.remotePort) || DEFAULT_SSH_PORT, ...(this.ssh.publicUrl.trim() ? { publicUrl: this.ssh.publicUrl.trim() } : {}) };
	}

	/** The relay's or the SSH fields: made again only when what they are for changes, so typing is kept. */
	private renderForm(): void {
		this.formStore.clear();
		clearNode(this.form);
		this.relayForm = this.needsRelayLink();
		this.form.classList.toggle('empty', this.kind !== 'ssh' && !this.relayForm);
		if (this.kind !== 'ssh' && !this.relayForm) {
			return;
		}
		const field = (label: string) => {
			const row = append(this.form, $('.field'));
			append(row, $('label.field-label')).textContent = label;
			return append(row, $('.field-control'));
		};
		if (this.relayForm) {
			const label = localize('addDevice.relayLink', "Relay link");
			// A pairing link signs in to the relay: shown as dots.
			const box = this.formStore.add(new InputBox(append(field(label), $('.volt-add-device-input')), this.contextView, { type: 'password', placeholder: 'https://relay.example.com/#pair=ABCD-EFGH', ariaLabel: label, inputBoxStyles: defaultInputBoxStyles }));
			box.value = this.relayLink;
			this.formStore.add(box.onDidChange(value => this.relayLink = value));
			this.formStore.add(addDisposableListener(box.inputElement, EventType.KEY_DOWN, e => {
				if (e.key === 'Enter' && !this.busy) {
					e.preventDefault();
					void this.act(localize('addDevice.relayConnecting', "Connecting to the relay…"), () => this.connectRelay());
				}
			}));
			return;
		}
		createVoltDropdown<SshMode>(field(localize('addDevice.sshMode', "Direction")), this.contextView, {
			options: [
				{ id: 'reverse', label: localize('addDevice.sshReverse', "Through my server"), description: localize('addDevice.sshReverseDesc', "This computer opens a tunnel to your server; devices open the server's address"), icon: Codicon.server },
				{ id: 'forward', label: localize('addDevice.sshForward', "From a computer that can SSH here"), description: localize('addDevice.sshForwardDesc', "The other computer forwards a port to this one with ssh -L"), icon: Codicon.remote },
			],
			value: this.sshMode,
			ariaLabel: localize('addDevice.sshModeAria', "SSH direction"),
			width: 360,
			onChange: value => {
				this.sshMode = value;
				this.actionError = undefined;
				this.renderForm();
				this.render(true);
				void this.tick();
			},
		}, this.formStore);
		if (this.sshMode === 'forward') {
			return;
		}
		const input = (control: HTMLElement, label: string, value: string, placeholder: string, set: (value: string) => void) => {
			const box = this.formStore.add(new InputBox(append(control, $('.volt-add-device-input')), this.contextView, { placeholder, ariaLabel: label, inputBoxStyles: defaultInputBoxStyles }));
			box.value = value;
			this.formStore.add(box.onDidChange(next => set(next)));
			return box;
		};
		const serverControl = field(localize('addDevice.sshServer', "Server"));
		const server = input(serverControl, localize('addDevice.sshServer', "Server"), this.ssh.target, 'you@server.example.com', value => this.ssh.target = value);
		const hosts = this.status?.sshHosts ?? [];
		if (hosts.length) {
			createVoltDropdown<string>(serverControl, this.contextView, {
				options: [{ id: '', label: localize('addDevice.sshSaved', "Saved") }, ...hosts.map(host => ({ id: host, label: host, icon: Codicon.server }))],
				value: '',
				ariaLabel: localize('addDevice.sshSavedAria', "Pick a host from ~/.ssh/config"),
				align: 'right',
				width: 240,
				onChange: host => {
					if (host) {
						this.ssh.target = host;
						server.value = host;
					}
				},
			}, this.formStore);
		}
		const pair = field(localize('addDevice.sshPort', "Server port"));
		pair.classList.add('pair');
		input(pair, localize('addDevice.sshPort', "Server port"), this.ssh.remotePort, String(DEFAULT_SSH_PORT), value => this.ssh.remotePort = value.replace(/\D/g, ''));
		input(pair, localize('addDevice.sshPublic', "Public address"), this.ssh.publicUrl, localize('addDevice.sshPublicPlaceholder', "Public URL (optional)"), value => this.ssh.publicUrl = value);
	}

	/** Paints what changed: the left panel, the steps and the link (the list and the form keep themselves). */
	private render(force = false): void {
		if (this.closed) {
			return;
		}
		this.syncConnectQr();
		const view = this.withProgress(this.view());
		const link = this.linkFor(this.code);
		const ticket = this.kind === 'link' ? this.tunnel('link')?.link?.ticket : undefined;
		if (ticket !== this.ticketSeen) {
			this.ticketSeen = ticket;
			this.ticketVersion++;
		}
		const key = JSON.stringify([this.kind, this.sshMode, view, link, this.code?.code, this.paired?.id, this.copied, [...this.revealed], this.ticketVersion, !!this.connectQr, this.hasCode(), this.connectClaimed]);
		if (!force && key === this.rendered) {
			return;
		}
		this.rendered = key;
		this.renderStore.clear();
		this.renderHero(view, link);
		this.renderSteps(view);
		this.renderLink(link);
		this.renderActions();
	}

	/** The step being worked on shows what is running, or what went wrong; a paired device ticks off the last one. */
	private withProgress(view: IView): IView {
		const steps = view.steps.map(step => {
			if (this.paired) {
				return step.waits
					? { ...step, state: 'done' as const, title: localize('addDevice.pairedTitle', "{0} paired", this.paired.label), doneDetail: localize('addDevice.pairedDetail', "It has its own key. Rename or remove it in Settings > Devices.") }
					: { ...step, state: 'done' as const };
			}
			if (step.state !== 'current' && step.state !== 'error') {
				return step;
			}
			if (this.busy) {
				return { ...step, state: 'current' as const, error: undefined, working: this.busy, workingActions: undefined };
			}
			if (this.actionError) {
				return { ...step, state: 'error' as const, error: this.actionError };
			}
			return step;
		});
		return { ...view, steps };
	}

	private renderHero(view: IView, link: string | undefined): void {
		const stage = this.heroStage;
		clearNode(stage);
		stage.classList.toggle('paired', !!this.paired);
		if (this.paired) {
			append(stage, $('.paired-mark')).appendChild(renderIcon(Codicon.check));
			append(stage, $('.paired-name')).textContent = this.paired.label;
			append(stage, $('.paired-detail')).textContent = localize('addDevice.pairedJustNow', "{0} · Paired just now", kindLabel(this.paired));
			return;
		}
		if (this.connectQr) {
			// Volt Connect: the same panel as the account menu's Connect a device (the code, who scanned it, its renewal, Copy link).
			stage.appendChild(this.connectQr.qr.element);
			return;
		}
		const forward = this.kind === 'ssh' && this.sshMode === 'forward';
		const showQr = !!link && !forward;
		const tile = append(stage, $('.qr-tile'));
		if (showQr) {
			renderQrCode(tile, link!, QR_SIZE, true);
		} else {
			tile.classList.add('placeholder');
			append(tile, $('.ghost'));
			const icon = forward ? Codicon.terminal : view.steps.some(step => step.working) ? SPIN : Codicon.lock;
			append(tile, $('.badge')).appendChild(renderIcon(icon));
		}
		const caption = append(stage, $('.caption'));
		if (showQr) {
			append(caption, $('span.live-dot'));
		}
		append(caption, $('span')).textContent = showQr
			? localize('addDevice.heroScan', "Scan with your phone's camera")
			: forward && link
				? localize('addDevice.heroForward', "Open the link on the other computer")
				: this.linkWithoutGateway()
					? localize('addDevice.heroLinkComputer', "Run the command on the other computer")
					: localize('addDevice.heroSteps', "Finish the steps to get a code");
		const code = this.code;
		if (code && link) {
			const codeBlock = append(stage, $('.hero-code'));
			append(codeBlock, $('.hero-code-label')).textContent = localize('addDevice.orCode', "Or enter the code");
			append(codeBlock, $('.hero-code-value')).textContent = code.code.replace(/(.{4})(?=.)/g, '$1 ');
			append(codeBlock, $('.expiry'));
			this.updateExpiry();
		}
		// A network link carries the pin of this server's own certificate (`fp=`): the phone shows
		// the same fingerprint before pairing, for the user to compare.
		if (code?.fingerprint && link?.includes('&fp=')) {
			const block = append(stage, $('.hero-fingerprint'));
			append(block, $('.hero-fingerprint-label')).textContent = localize('addDevice.fingerprint', "Certificate SHA-256");
			const value = append(block, $('.hero-fingerprint-value'));
			value.setAttribute('aria-label', code.fingerprint);
			value.title = code.fingerprint;
			const bytes = code.fingerprint.split(':');
			for (let i = 0; i < bytes.length; i += 8) {
				append(value, $('span')).textContent = bytes.slice(i, i + 8).join(':');
			}
		}
	}

	private renderSteps(view: IView): void {
		const list = this.steps;
		clearNode(list);
		view.steps.forEach((step, index) => {
			const item = append(list, $(`li.step.${step.state}`));
			const marker = append(item, $('span.step-marker'));
			if (step.state === 'done') {
				marker.appendChild(renderIcon(Codicon.check));
			} else if (step.state === 'current' && (step.working || (step.waits && !this.paired && this.hasCode()))) {
				marker.appendChild(renderIcon(SPIN));
			} else if (step.state === 'error') {
				marker.textContent = '!';
			} else {
				marker.textContent = String(index + 1);
			}
			const body = append(item, $('.step-body'));
			append(body, $('.step-title')).textContent = step.title;
			const detail = step.state === 'done' ? step.doneDetail
				: step.state === 'error' ? step.error
					: step.state === 'current' ? (step.working ?? (step.waits && this.hasCode() ? localize('addDevice.waiting', "Waiting for a device…") : step.detail))
						: undefined;
			const secrets = this.secrets();
			if (detail) {
				appendPrivateText(append(body, $('.step-detail')), detail, secrets);
			}
			if (step.state === 'current' && step.waits && step.detail && this.hasCode()) {
				appendPrivateText(append(body, $('.step-detail')), step.detail, secrets);
			}
			if (step.state === 'done' && step.warning) {
				const warning = append(body, $('.step-warning'));
				warning.appendChild(renderIcon(Codicon.warning));
				appendPrivateText(append(warning, $('span')), step.warning, secrets);
			}
			if ((step.state === 'current' || step.state === 'error') && step.command) {
				this.renderSecretField(append(body, $('.step-command')), 'command', step.command, Codicon.terminal, localize('addDevice.copy', "Copy"));
			}
			const actions = step.state === 'done' ? step.doneActions : step.state === 'current' || step.state === 'error' ? (step.working ? step.workingActions : step.actions) : undefined;
			if (actions?.length && !this.paired) {
				const host = append(step.state === 'done' ? item : body, $(step.state === 'done' ? '.step-side' : '.step-actions'));
				for (const action of actions) {
					const button = this.renderStore.add(createVoltButton(host, action.kind ?? 'secondary'));
					button.label = action.label;
					this.renderStore.add(button.onDidClick(() => void action.run()));
				}
			}
		});
	}

	private renderLink(link: string | undefined): void {
		clearNode(this.link);
		const linkStatus = this.kind === 'link' && this.tunnel('link')?.state === 'on' ? this.tunnel('link')?.link : undefined;
		const show = !!link && !!this.code && !this.paired;
		this.link.classList.toggle('empty', !show && (!linkStatus || !!this.paired));
		if (linkStatus && !this.paired) {
			// Volt Link: the phone's link (through a gateway), then the command for another computer.
			append(this.link, $('.block-label')).textContent = localize('addDevice.linkPhone', "Phone or browser");
			if (show) {
				this.renderSecretField(append(this.link, $('.link-box')), 'link', link!, Codicon.link, localize('addDevice.copyLink', "Copy Link"));
			} else if (!linkStatus.gatewayUrl) {
				append(this.link, $('.block-note')).textContent = localize('addDevice.linkNoGateway', "Phones and browsers need a Volt Link gateway. Another computer connects with the command below.");
			} else {
				append(this.link, $('.block-note')).textContent = localize('addDevice.linkMakingCode', "Making a pairing code");
			}
			append(this.link, $('.block-label')).textContent = localize('addDevice.linkComputer', "Another computer");
			const box = append(this.link, $('.link-box.volt-secret-field'));
			append(box, $('span.secret-icon')).appendChild(renderIcon(Codicon.terminal));
			const ticket = linkStatus.ticket;
			append(box, $('span.secret-value')).textContent = `npx volt-link connect ${maskLinkTicket(linkStatus.id)}`;
			const copy = this.renderStore.add(createVoltButton(box, 'secondary'));
			copy.label = this.copied === 'ticket' ? localize('addDevice.copied', "Copied") : localize('addDevice.copy', "Copy");
			copy.enabled = !!ticket;
			this.renderStore.add(copy.onDidClick(() => ticket && this.copy('ticket', `npx volt-link connect '${ticket}'`)));
			append(this.link, $('.block-note')).textContent = ticket
				? localize('addDevice.linkTicketNote', "Copy puts the whole command on the clipboard. It holds a single-use invite: paste it only on your own computer.")
				: localize('addDevice.linkNoTicket', "Waiting for an invite from Volt Link");
			return;
		}
		if (!show) {
			return;
		}
		this.renderSecretField(append(this.link, $('.link-box')), 'link', link!, Codicon.link, localize('addDevice.copyLink', "Copy Link"));
	}

	/** Volt Link is on with no gateway: there is no link for a phone, only the command for a computer. */
	private linkWithoutGateway(): boolean {
		const tunnel = this.kind === 'link' ? this.tunnel('link') : undefined;
		return tunnel?.state === 'on' && !!tunnel.link && !tunnel.link.gatewayUrl;
	}

	private async copy(id: 'link' | 'command' | 'ticket', value: string): Promise<void> {
		await this.clipboard.writeText(value);
		this.copied = id;
		this.render();
		const timer = this.modal.window.setTimeout(() => {
			this.copied = false;
			this.render();
		}, 1600);
		this.renderStore.add(toDisposable(() => this.modal.window.clearTimeout(timer)));
	}

	/** Addresses, host names and the account: blurred in the steps until hovered. */
	private secrets(): string[] {
		const status = this.status;
		// The Volt account's address too (Volt Connect's first step), whether or not the agent server has answered.
		const email = this.account?.account?.email;
		if (!status) {
			return email ? [email] : [];
		}
		const hosts = status.tunnels.flatMap(tunnel => [tunnel.url?.replace(/^https?:\/\//, ''), tunnel.ssh?.target, tunnel.ssh?.publicUrl?.replace(/^https?:\/\//, '')]);
		return [email, status.lanAddress, status.tailscale.ip, status.tailscale.dnsName, status.tailscale.tailnet, status.hostname, status.relay?.host, this.ssh.target.trim(), ...hosts]
			.filter((value): value is string => !!value);
	}

	/**
	 * A value to copy (the pairing link, the ssh command), shown as dots like a password until its
	 * eye is clicked. Copying works either way.
	 */
	private renderSecretField(box: HTMLElement, id: 'link' | 'command', value: string, icon: ThemeIcon, copyLabel: string): void {
		box.classList.add('volt-secret-field');
		const shown = this.revealed.has(id);
		append(box, $('span.secret-icon')).appendChild(renderIcon(icon));
		const text = append(box, $('span.secret-value'));
		text.classList.toggle('masked', !shown);
		text.textContent = shown ? value : '•'.repeat(Math.min(value.length, 32));
		text.title = shown ? value : '';
		const eye = append(box, $('button.secret-eye')) as HTMLButtonElement;
		eye.type = 'button';
		const eyeLabel = shown ? localize('addDevice.hide', "Hide") : localize('addDevice.show', "Show");
		eye.title = eyeLabel;
		eye.setAttribute('aria-label', eyeLabel);
		eye.setAttribute('aria-pressed', String(shown));
		eye.appendChild(renderIcon(shown ? Codicon.eyeClosed : Codicon.eye));
		this.renderStore.add(addDisposableListener(eye, EventType.CLICK, () => {
			if (shown) {
				this.revealed.delete(id);
			} else {
				this.revealed.add(id);
			}
			this.render();
		}));
		const copy = this.renderStore.add(createVoltButton(box, 'secondary'));
		copy.label = this.copied === id ? localize('addDevice.copied', "Copied") : copyLabel;
		this.renderStore.add(copy.onDidClick(() => this.copy(id, value)));
	}

	private updateExpiry(): void {
		const expiry = this.heroStage.querySelector<HTMLElement>('.expiry');
		const code = this.code;
		if (!expiry || !code) {
			return;
		}
		const left = Math.max(0, code.expiresAt - Date.now());
		const minutes = Math.floor(left / 60_000);
		const seconds = Math.floor((left % 60_000) / 1000);
		expiry.textContent = left ? localize('addDevice.expires', "Expires in {0}:{1}", minutes, String(seconds).padStart(2, '0')) : localize('addDevice.renewing', "Making a new code…");
	}

	private renderActions(): void {
		clearNode(this.actions);
		append(this.actions, $('span.footnote')).textContent = localize('addDevice.footnote', "Each device gets its own key. Codes work once.");
		// Volt Connect's code was scanned: it is used up, like a code a device paired with.
		const claimed = this.kind === 'connect' && !!this.connectClaimed && !this.paired;
		if (this.paired || claimed) {
			const another = this.renderStore.add(createVoltButton(this.actions, 'secondary'));
			another.label = localize('addDevice.another', "Add Another");
			this.renderStore.add(another.onDidClick(() => {
				if (claimed) {
					this.connectClaimed = undefined;
					void this.connectQr?.qr.refresh();
					this.render(true);
					return;
				}
				this.known?.add(this.paired!.id);
				this.paired = undefined;
				this.render(true);
				void this.tick();
			}));
		}
		const done = this.renderStore.add(createVoltButton(this.actions, this.paired || claimed ? 'primary' : 'secondary'));
		done.label = localize('addDevice.done', "Done");
		this.renderStore.add(done.onDidClick(() => this.modal.close()));
	}
}
