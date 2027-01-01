/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The top of Settings on a phone: who is signed in, the computer this is, and the workbench's tools as
// tiles a thumb reaches. On getvolt.dev the account is the page's (voltHost.ts), and a tap on it
// offers what the page can do with it (switch computer, devices, sign out); a workbench opened straight
// from its computer has no account, so the row names the computer's address instead. Above it all,
// while the page is not installed as an app, "Install Volt" (voltMobileInstall.ts).

import { $, addDisposableListener, append } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { getVoltHost, IVoltHost, IVoltHostAction } from '../../../../../../base/browser/ui/voltMobile/voltHost.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IVoltSettingsPhoneHeader } from '../../../../voltSettings/browser/settingsPhoneHeader.js';
import { OPEN_AGENT_USAGE_COMMAND_ID } from '../../../../voltUsage/common/voltUsage.js';
import { showVoltMenu } from '../../ui/menu/voltMenu.js';
import { INSTALL_ROW_HEIGHT, offersInstall, renderInstallRow } from './voltMobileInstall.js';
import { showMobileMorePage } from './voltMobileMore.js';
import { CLEAR_MOBILE_SCREEN_COMMAND_ID, TOGGLE_MOBILE_TERMINAL_COMMAND_ID } from './voltMobileNavigation.js';

interface ITool {
	readonly label: string;
	readonly icon: ThemeIcon;
	/** None opens the page with the rest of them. */
	readonly command?: string;
	/** The command opens a side bar view, which Settings would cover. */
	readonly view?: boolean;
}

const TOOLS: readonly ITool[] = [
	{ label: localize('voltMobile.tool.terminal', "Terminal"), icon: Codicon.terminal, command: TOGGLE_MOBILE_TERMINAL_COMMAND_ID },
	{ label: localize('voltMobile.tool.files', "Files"), icon: Codicon.files, command: 'workbench.view.explorer', view: true },
	{ label: localize('voltMobile.tool.search', "Search"), icon: Codicon.search, command: 'workbench.view.search', view: true },
	{ label: localize('voltMobile.tool.changes', "Changes"), icon: Codicon.sourceControl, command: 'workbench.view.scm', view: true },
	{ label: localize('voltMobile.tool.debug', "Run"), icon: Codicon.debugAlt, command: 'workbench.view.debug', view: true },
	{ label: localize('voltMobile.tool.extensions', "Extensions"), icon: Codicon.extensions, command: 'workbench.view.extensions', view: true },
	{ label: localize('voltMobile.tool.usage', "Usage"), icon: Codicon.graph, command: OPEN_AGENT_USAGE_COMMAND_ID },
	{ label: localize('voltMobile.tool.more', "More"), icon: Codicon.ellipsis },
];

const PROFILE_HEIGHT = 68;
const TILES_HEIGHT = 144;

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

export class VoltMobileProfile implements IVoltSettingsPhoneHeader {

	private readonly _onDidChangeHeight = new Emitter<void>();
	/** "Install Volt" came or went. */
	readonly onDidChangeHeight: Event<void> = this._onDidChangeHeight.event;

	get height(): number {
		return PROFILE_HEIGHT + TILES_HEIGHT + (offersInstall(getVoltHost(mainWindow)?.install?.state) ? INSTALL_ROW_HEIGHT : 0);
	}

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notificationService: INotificationService,
	) { }

	render(container: HTMLElement): IDisposable {
		const store = new DisposableStore();
		const root = append(container, $('.volt-mobile-profile'));
		store.add(toDisposable(() => root.remove()));

		const host = getVoltHost(mainWindow);
		if (host?.install) {
			store.add(renderInstallRow(root, { install: host.install, notify: message => this.notificationService.info(message) }));
			// Installed meanwhile, or the browser said late that it can be: Settings draws this header again, at its new height.
			store.add(addDisposableListener(host.events, 'install', () => this._onDidChangeHeight.fire()));
		}
		const row = append(root, $('button.volt-mobile-profile-row.volt-tap-click')) as HTMLButtonElement;
		row.type = 'button';
		const draw = () => {
			row.replaceChildren();
			const account = host?.account;
			const picture = append(row, $('span.volt-mobile-profile-picture'));
			if (account?.image) {
				const image = append(picture, $('img')) as HTMLImageElement;
				image.alt = '';
				image.referrerPolicy = 'no-referrer';
				// Offline, or a picture that moved: the letter instead of a broken image.
				image.onerror = () => picture.textContent = profileInitial(account.name, account.email);
				image.src = account.image;
			} else if (account) {
				picture.textContent = profileInitial(account.name, account.email);
			} else {
				picture.appendChild(renderIcon(Codicon.deviceDesktop));
			}
			const text = append(row, $('span.volt-mobile-profile-text'));
			append(text, $('span.volt-mobile-profile-name')).textContent = account?.name || account?.email || localize('voltMobile.profile.direct', "Your computer");
			append(text, $('span.volt-mobile-profile-detail')).textContent = account ? [account.name ? account.email : undefined, account.computer].filter(Boolean).join(' · ') : mainWindow.location.host;
			const hasActions = profileActions(host).length > 0;
			if (hasActions) {
				row.appendChild(renderIcon(Codicon.chevronRight));
			}
			row.disabled = !hasActions;
		};
		draw();
		if (host) {
			store.add(addDisposableListener(host.events, 'account', draw));
			store.add(addDisposableListener(row, 'click', () => this.showActions(row, profileActions(host), id => host.run(id))));
		}

		const tiles = append(root, $('.volt-mobile-tools'));
		for (const tool of TOOLS) {
			const tile = append(tiles, $('button.volt-mobile-tool.volt-tap-click.volt-touch-card')) as HTMLButtonElement;
			tile.type = 'button';
			append(tile, $('span.volt-mobile-tool-icon')).appendChild(renderIcon(tool.icon));
			append(tile, $('span.volt-mobile-tool-label')).textContent = tool.label;
			store.add(addDisposableListener(tile, 'click', () => {
				if (tool.command) {
					// A side bar view opens under Settings: Settings leaves first, as it does for a tab of the bar.
					const first = tool.view ? this.commandService.executeCommand(CLEAR_MOBILE_SCREEN_COMMAND_ID) : Promise.resolve();
					first.then(() => this.commandService.executeCommand(tool.command!)).catch(error => this.notificationService.error(error));
				} else {
					this.instantiationService.invokeFunction(showMobileMorePage);
				}
			}));
		}
		return store;
	}

	private showActions(anchor: HTMLElement, actions: readonly IVoltHostAction[], run: (id: string) => void): void {
		const items = (danger: boolean) => actions.filter(action => !!action.danger === danger).map(action => ({
			id: action.id,
			label: action.label,
			icon: action.icon ? ThemeIcon.fromId(action.icon) : undefined,
			data: action.id,
		}));
		showVoltMenu<string>(this.contextViewService, {
			anchor,
			ariaLabel: localize('voltMobile.profile.actions', "Account"),
			sections: [{ id: 'account', items: items(false) }, { id: 'leave', items: items(true) }].filter(section => section.items.length),
			onPick: item => run(item.data),
		});
	}
}
