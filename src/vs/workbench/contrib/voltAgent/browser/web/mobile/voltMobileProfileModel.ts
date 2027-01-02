/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the top of a phone's Settings shows (voltMobileProfile.ts draws it): which cards and groups,
// how tall they are together, and the words for the computer and its connection. Settings keeps the
// profile as one row of its list, so its height has to be known before it is drawn.

import { IVoltHost, IVoltHostAction } from '../../../../../../base/browser/ui/voltMobile/voltHost.js';
import { localize } from '../../../../../../nls.js';
import { PersistentConnectionEventType } from '../../../../../../platform/remote/common/remoteAgentConnection.js';
import { IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { listedChats } from './voltMobileHomeModel.js';
import { INSTALL_ROW_HEIGHT, offersInstall } from './voltMobileInstall.js';

/** The host page's action that leaves this computer for another one, or for pairing a new one. */
export const PROFILE_SWITCH_ACTION = 'switch';

/** The first letter to stand in for a picture. */
export function profileInitial(name: string | undefined, email: string | undefined): string {
	return ((name || email || '').trim()[0] ?? '?').toUpperCase();
}

/** What the account menu lists: installing has a row of its own above the account, where the page says whether it can be. */
export function profileActions(host: Pick<IVoltHost, 'actions' | 'install'> | undefined): readonly IVoltHostAction[] {
	if (!host) {
		return [];
	}
	return host.install ? host.actions.filter(action => action.id !== 'install') : host.actions;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * What the computer is called: the name the page has for it, else the address the workbench was
 * opened at. An address that only means "this machine" names nothing.
 */
export function computerName(computer: string | undefined, hostname: string | undefined): string {
	const named = computer?.trim();
	if (named) {
		return named;
	}
	const address = hostname?.trim();
	if (address && !LOOPBACK.has(address.toLowerCase())) {
		return address;
	}
	return localize('voltMobile.profile.thisComputer', "This computer");
}

/** The workbench's connection to its computer: up, down and being tried again, or given up. */
export type VoltMobileComputerState = 'connected' | 'reconnecting' | 'offline';

/** The state a change of the connection leaves it in. */
export function computerStateAfter(event: PersistentConnectionEventType): VoltMobileComputerState {
	switch (event) {
		case PersistentConnectionEventType.ConnectionGain: return 'connected';
		case PersistentConnectionEventType.ReconnectionPermanentFailure: return 'offline';
		default: return 'reconnecting';
	}
}

export interface IVoltMobileComputerStatus {
	readonly label: string;
	/** The text button at the card's end: tries again now, or loads the page again once it gave up. */
	readonly action?: string;
}

export function computerStatus(state: VoltMobileComputerState): IVoltMobileComputerStatus {
	switch (state) {
		case 'connected': return { label: localize('voltMobile.profile.connected', "Connected") };
		case 'reconnecting': return { label: localize('voltMobile.profile.reconnecting', "Reconnecting"), action: localize('voltMobile.profile.retry', "Retry") };
		case 'offline': return { label: localize('voltMobile.profile.offline', "Offline"), action: localize('voltMobile.profile.reload', "Reload") };
	}
}

/** How many chats the computer has: the ones Home lists under All chats. */
export function profileChatCount(sessions: readonly IAgentSessionMeta[], isChild: (session: IAgentSessionMeta) => boolean): number {
	return listedChats(sessions, isChild).filter(session => !session.archived).length;
}

export function profileChatsLine(count: number): string {
	return count === 1 ? localize('voltMobile.profile.chat', "1 chat") : localize('voltMobile.profile.chats', "{0} chats", count);
}

/** The rows of the group named after the computer: each opens a page about it. */
export const PROFILE_COMPUTER_ROWS = 3;

export interface IVoltMobileProfileLayout {
	/** "Install Volt" stands above everything. */
	readonly install: boolean;
	/** Who is signed in. */
	readonly account: boolean;
	/** The "Computers" group: only a page around the workbench knows of other computers. */
	readonly computers: boolean;
	/** "Pair another computer", where the page can leave this computer for another. */
	readonly pair: IVoltHostAction | undefined;
	/** The "Account" group's rows, in the page's order. */
	readonly accountActions: readonly IVoltHostAction[];
}

/**
 * Without a host (the workbench opened straight from its computer) there is the computer's card and
 * its group, and who is signed in when the computer itself is signed in to getvolt.dev
 * (`computerSignedIn`); a host adds its account, the computers and what the account can do.
 */
export function profileLayout(host: Pick<IVoltHost, 'account' | 'actions' | 'install'> | undefined, computerSignedIn = false): IVoltMobileProfileLayout {
	const actions = profileActions(host);
	const pair = actions.find(action => action.id === PROFILE_SWITCH_ACTION);
	return {
		install: offersInstall(host?.install?.state),
		account: !!host?.account || computerSignedIn,
		computers: !!host,
		pair,
		accountActions: actions.filter(action => action !== pair),
	};
}

/** Every part's height (voltMobileWorkbench.css, "The profile"): a part's own room is counted with it. */
export const PROFILE_METRICS = {
	/** The account's card (80px) and the 8px under it. */
	account: 88,
	computer: 72,
	/** A group's label: 20px above, a 16px line, 8px to the group. */
	label: 44,
	row: 56,
	rowGap: 2,
	/** The note under "Computers": 8px above two 18px lines. */
	note: 44,
	/** Room before Settings' own list. */
	foot: 12,
} as const;

function groupHeight(rows: number): number {
	return rows > 0 ? PROFILE_METRICS.label + rows * PROFILE_METRICS.row + (rows - 1) * PROFILE_METRICS.rowGap : 0;
}

/** As tall as what the layout draws. */
export function profileHeight(layout: IVoltMobileProfileLayout): number {
	let height = PROFILE_METRICS.computer + groupHeight(PROFILE_COMPUTER_ROWS) + PROFILE_METRICS.foot;
	if (layout.install) {
		height += INSTALL_ROW_HEIGHT;
	}
	if (layout.account) {
		height += PROFILE_METRICS.account;
	}
	if (layout.computers) {
		height += groupHeight(layout.pair ? 2 : 1) + (layout.pair ? PROFILE_METRICS.note : 0);
	}
	return height + groupHeight(layout.accountActions.length);
}
