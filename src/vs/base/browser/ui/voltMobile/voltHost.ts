/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The page Volt's workbench is embedded in, when that page is getvolt.dev/connect: the workbench
// runs in a frame there, and a frame is not told about the screen's safe areas, its fold, or an
// on-screen keyboard. The page reads them and keeps them on `window.__voltHost`, together with who
// is signed in on the site (docs/volt/p2p-getvolt.md, "The page around the workbench"). Everywhere
// else (the desktop, a workbench opened directly) there is no host and every reader gets undefined.

export interface IVoltHostRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface IVoltHostViewport {
	readonly safe: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
	/** The screen's parts on each side of a fold, in the page's pixels; one or none when it lies flat. */
	readonly segments: readonly IVoltHostRect[];
}

export interface IVoltHostAction {
	readonly id: string;
	readonly label: string;
	/** A codicon's id. */
	readonly icon?: string;
	readonly danger?: boolean;
}

export interface IVoltHostAccount {
	readonly name?: string;
	readonly email?: string;
	readonly image?: string;
	/** The computer this workbench runs on. */
	readonly computer?: string;
}

/**
 * Whether the page is installed as an app: it is (`installed`), the browser has a prompt the page can
 * open (`promptable`), it is an iPhone or iPad where the person adds it from the Share menu
 * (`manual-ios`), or there is nothing to offer (`unsupported`).
 */
export type VoltHostInstallState = 'installed' | 'promptable' | 'manual-ios' | 'unsupported';

/** What came of asking: the person's answer to the browser's prompt, or there was no prompt to open. */
export type VoltHostInstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface IVoltHostInstall {
	readonly state: VoltHostInstallState;
	/** Opens the browser's install prompt. Call it from a tap: the browser refuses it otherwise. */
	prompt(): Promise<VoltHostInstallOutcome>;
}

export interface IVoltHost {
	readonly version: 1;
	readonly viewport: IVoltHostViewport;
	readonly account: IVoltHostAccount | undefined;
	/** What the account can do from here (switch computer, devices, sign out). */
	readonly actions: readonly IVoltHostAction[];
	/** Installing the page as an app. Absent on a page that does not follow it (an older one). */
	readonly install?: IVoltHostInstall;
	/** Fires `viewport`, `account`, and `install` when the install state changes. */
	readonly events: EventTarget;
	/** The workbench lays itself out inside the safe areas: the page gives it the whole screen. */
	edgeToEdge(): void;
	run(actionId: string): void;
}

/** The host page's side, or undefined when the workbench is not embedded in one. */
export function getVoltHost(targetWindow: Window): IVoltHost | undefined {
	try {
		if (targetWindow.parent === targetWindow) {
			return undefined;
		}
		const host = (targetWindow.parent as Window & { __voltHost?: IVoltHost }).__voltHost;
		return host?.version === 1 ? host : undefined;
	} catch {
		// A page of another origin: not ours.
		return undefined;
	}
}
