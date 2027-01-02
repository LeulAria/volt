/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The top of Settings on a phone: who is signed in, the computer this is and how its connection is,
// the computers to switch between, and the pages about this computer (its devices, its models, its
// MCP servers). On getvolt.dev the account is the page's (voltHost.ts): a tap on it offers what the
// page can do with it, and the same actions stand as rows under "Computers" and "Account". A
// workbench opened straight from its computer has no account, so only the computer's card and its
// group show. Above it all, while the page is not installed as an app, "Install Volt"
// (voltMobileInstall.ts). What shows and how tall it is: voltMobileProfileModel.ts.

import { $, addDisposableListener, append } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { getVoltHost, IVoltHost, IVoltHostAction } from '../../../../../../base/browser/ui/voltMobile/voltHost.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ProxyChannel } from '../../../../../../base/parts/ipc/common/ipc.js';
import { onUnexpectedError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { PersistentConnectionEventType } from '../../../../../../platform/remote/common/remoteAgentConnection.js';
import { IVoltComputerAccountService, IVoltSiteAccount, VOLT_COMPUTER_ACCOUNT_CHANNEL_NAME } from '../../../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { IAgentHistoryService } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { OPEN_AGENT_RESOURCES_COMMAND_ID } from '../../../../voltAgentResources/common/voltAgentResources.js';
import { IVoltSettingsPhoneHeader } from '../../../../voltSettings/browser/settingsPhoneHeader.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../../voltSettings/browser/voltSettingsEditorInput.js';
import { showVoltMenu } from '../../ui/menu/voltMenu.js';
import { renderInstallRow } from './voltMobileInstall.js';
import { computerName, computerStateAfter, computerStatus, profileActions, profileChatCount, profileChatsLine, profileHeight, profileInitial, profileLayout, VoltMobileComputerState } from './voltMobileProfileModel.js';

const RELOAD_WINDOW_COMMAND_ID = 'workbench.action.reloadWindow';

/**
 * On what does nothing under a finger (a label, the computer's name, the note): the profile is one
 * tall row of Settings' list, and a touch there would otherwise ripple across all of it
 * (voltTouchFeedback.ts).
 */
const STILL = 'volt-no-ripple';

/** One row of a group: an icon on its tile, a label over an optional quieter line, and what ends the row. */
interface IProfileItem {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly detail?: string;
	/** A chevron for a row that opens a page, a check for the one in use. */
	readonly end?: ThemeIcon;
	/** Leaves or removes something: its words are red. */
	readonly danger?: boolean;
	/** Without it the row only says something. */
	readonly run?: () => void;
}

export class VoltMobileProfile extends Disposable implements IVoltSettingsPhoneHeader {

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	/** "Install Volt" came or went, or the page's account did. */
	readonly onDidChangeHeight: Event<void> = this._onDidChangeHeight.event;

	private readonly _onDidChangeConnection = this._register(new Emitter<void>());

	/** The connection to the computer, as its last change left it; up until it says otherwise. */
	private connection: VoltMobileComputerState = 'connected';
	/** Cuts the wait before the next try short, while there is one. */
	private skipWait: (() => void) | undefined;

	/** The account this computer is signed in to getvolt.dev with, read from the agent server. */
	private computerAccount: IVoltSiteAccount | undefined;

	get height(): number {
		return profileHeight(profileLayout(getVoltHost(mainWindow), !!this.computerAccount));
	}

	constructor(
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
	) {
		super();
		// Followed from the start, not from when Settings is first shown: a connection lost on another
		// tab is still lost when this one opens.
		const connection = remoteAgentService.getConnection();
		if (connection) {
			// Who the computer is signed in as, for a workbench opened without getvolt.dev's page around it.
			const accounts = ProxyChannel.toService<IVoltComputerAccountService>(connection.getChannel(VOLT_COMPUTER_ACCOUNT_CHANNEL_NAME));
			accounts.getAccount().then(account => {
				if (account && !this._store.isDisposed) {
					this.computerAccount = account;
					this._onDidChangeHeight.fire();
				}
			}, () => { /* an agent server from before the channel: no account to show */ });
			this._register(connection.onDidStateChange(e => {
				this.connection = computerStateAfter(e.type);
				this.skipWait = undefined;
				if (e.type === PersistentConnectionEventType.ReconnectionWait) {
					const wait = e;
					this.skipWait = () => wait.skipWait();
				}
				this._onDidChangeConnection.fire();
			}));
		}
	}

	render(container: HTMLElement): IDisposable {
		const store = new DisposableStore();
		const root = append(container, $('.volt-mobile-profile'));
		store.add(toDisposable(() => root.remove()));

		const host = getVoltHost(mainWindow);
		const drawnHeight = this.height;
		if (host?.install) {
			store.add(renderInstallRow(root, { install: host.install, notify: message => this.notificationService.info(message) }));
			// Installed meanwhile, or the browser said late that it can be: Settings draws this header again, at its new height.
			store.add(addDisposableListener(host.events, 'install', () => this._onDidChangeHeight.fire()));
		}

		const body = append(root, $('.volt-mobile-profile-body'));
		const drawn = store.add(new DisposableStore());
		const draw = () => {
			drawn.clear();
			body.replaceChildren();
			this.renderBody(body, host, drawn);
		};
		draw();
		if (host) {
			store.add(addDisposableListener(host.events, 'account', () => {
				// Signed in or out, or another set of actions: Settings gives the header its new height
				// and draws it again. The same parts with other words are drawn here.
				if (this.height !== drawnHeight) {
					this._onDidChangeHeight.fire();
				} else {
					draw();
				}
			}));
		}
		return store;
	}

	private renderBody(body: HTMLElement, host: IVoltHost | undefined, store: DisposableStore): void {
		const layout = profileLayout(host, !!this.computerAccount);
		const computer = computerName(host?.account?.computer, mainWindow.location.hostname);

		if (host?.account) {
			const actions = profileActions(host);
			this.renderAccount(body, host.account, actions, id => host.run(id), store);
		} else if (layout.account && this.computerAccount) {
			// The computer's own account: nothing to do with it from here (signing out is on the computer).
			this.renderAccount(body, this.computerAccount, [], () => { }, store);
		}
		this.renderComputer(body, computer, store);

		if (host && layout.computers) {
			const group = this.group(body, localize('voltMobile.profile.computers', "Computers"));
			this.item(group, { icon: Codicon.deviceDesktop, label: computer, end: Codicon.check }, store);
			const pair = layout.pair;
			if (pair) {
				this.item(group, { icon: Codicon.add, label: localize('voltMobile.profile.pair', "Pair another computer"), run: () => host.run(pair.id) }, store);
				append(body, $(`.volt-mobile-profile-note.${STILL}`)).textContent = localize('voltMobile.profile.computersNote', "Chats run on your computer. Pair as many as you like and switch between them here.");
			}
		}

		const pages = this.group(body, computer);
		this.item(pages, {
			icon: Codicon.deviceMobile,
			label: localize('voltMobile.profile.devices', "Devices"),
			detail: localize('voltMobile.profile.devicesDetail', "Paired phones and browsers"),
			end: Codicon.chevronRight,
			run: () => this.open(OPEN_VOLT_SETTINGS_COMMAND_ID, 'devices'),
		}, store);
		this.item(pages, {
			icon: Codicon.plug,
			label: localize('voltMobile.profile.models', "Models and providers"),
			end: Codicon.chevronRight,
			run: () => this.open(OPEN_VOLT_SETTINGS_COMMAND_ID, 'providers'),
		}, store);
		this.item(pages, {
			icon: Codicon.server,
			label: localize('voltMobile.profile.mcp', "MCP servers"),
			detail: localize('voltMobile.profile.mcpDetail', "Tools your agents can use"),
			end: Codicon.chevronRight,
			run: () => this.open(OPEN_AGENT_RESOURCES_COMMAND_ID, 'integrations'),
		}, store);

		if (host && layout.accountActions.length) {
			const group = this.group(body, localize('voltMobile.profile.account', "Account"));
			for (const action of layout.accountActions) {
				this.item(group, {
					icon: action.icon ? ThemeIcon.fromId(action.icon) : Codicon.circleSmall,
					label: action.label,
					danger: action.danger,
					run: () => host.run(action.id),
				}, store);
			}
		}
	}

	/** Who is signed in: the picture, the name and the address. A tap offers what can be done with the account, if anything. */
	private renderAccount(parent: HTMLElement, account: { readonly name?: string; readonly email?: string; readonly image?: string }, actions: readonly IVoltHostAction[], run: (id: string) => void, store: DisposableStore): void {
		const card = append(parent, $('button.volt-mobile-profile-account.volt-tap-click.volt-touch-card')) as HTMLButtonElement;
		card.type = 'button';
		const picture = append(card, $('span.volt-mobile-profile-picture'));
		const initial = profileInitial(account?.name, account?.email);
		if (account?.image) {
			const image = append(picture, $('img')) as HTMLImageElement;
			image.alt = '';
			image.referrerPolicy = 'no-referrer';
			// Offline, or a picture that moved: the letter instead of a broken image.
			image.onerror = () => picture.textContent = initial;
			image.src = account.image;
		} else {
			picture.textContent = initial;
		}
		const text = append(card, $('span.volt-mobile-profile-text'));
		append(text, $('span.volt-mobile-profile-name')).textContent = account?.name || account?.email || localize('voltMobile.profile.signedIn', "Signed in");
		if (account?.name && account.email) {
			append(text, $('span.volt-mobile-profile-email')).textContent = account.email;
		}
		card.disabled = actions.length === 0;
		if (actions.length) {
			card.appendChild(renderIcon(Codicon.chevronRight));
			store.add(addDisposableListener(card, 'click', () => this.showActions(card, actions, run)));
		}
	}

	/** The computer: its name, whether the workbench reaches it, and how many chats it has. */
	private renderComputer(parent: HTMLElement, name: string, store: DisposableStore): void {
		const card = append(parent, $('.volt-mobile-profile-computer'));
		const main = append(card, $(`span.volt-mobile-profile-computer-main.${STILL}`));
		append(main, $('span.volt-mobile-profile-computer-icon')).appendChild(renderIcon(Codicon.deviceDesktop));
		const text = append(main, $('span.volt-mobile-profile-text'));
		append(text, $('span.volt-mobile-profile-name')).textContent = name;
		const line = append(text, $('span.volt-mobile-profile-status'));
		append(line, $('span.volt-mobile-profile-dot'));
		const label = append(line, $('span.volt-mobile-profile-status-label'));
		const chats = append(line, $('span.volt-mobile-profile-chats'));
		const retry = append(card, $('button.volt-mobile-profile-retry.volt-tap-click')) as HTMLButtonElement;
		retry.type = 'button';

		const syncStatus = () => {
			const status = computerStatus(this.connection);
			// The dot's colour (voltMobileWorkbench.css).
			card.dataset.state = this.connection;
			label.textContent = status.label;
			retry.textContent = status.action ?? '';
			retry.style.display = status.action ? '' : 'none';
		};
		syncStatus();
		store.add(this._onDidChangeConnection.event(syncStatus));
		store.add(addDisposableListener(retry, 'click', () => this.retryConnection()));

		const syncChats = () => chats.textContent = profileChatsLine(this.chatCount());
		syncChats();
		// A burst of changes (a turn streaming) counts once.
		const countSoon = store.add(new RunOnceScheduler(syncChats, 300));
		store.add(this.history.onDidChange(() => countSoon.schedule()));
	}

	/** As Home's card does: tries again now, or loads the page again once the connection gave up. */
	private retryConnection(): void {
		voltHaptic('tick');
		if (this.connection === 'offline') {
			this.open(RELOAD_WINDOW_COMMAND_ID);
			return;
		}
		this.skipWait?.();
	}

	/** The chats Home counts under All chats. */
	private chatCount(): number {
		const all = this.history.list({ includeArchived: true, inWindow: true });
		const known = new Set(all.map(session => session.id));
		return profileChatCount(all, session => {
			if (session.subagent || this.history.isSubagentSession?.(session.id)) {
				return true;
			}
			// A side chat is reached from its chat, while that chat is still there.
			const parent = session.parentId ?? this.history.sessionParent(session.id);
			return !!parent && known.has(parent);
		});
	}

	private open(command: string, ...args: unknown[]): void {
		this.commandService.executeCommand(command, ...args).then(undefined, onUnexpectedError);
	}

	/** A label on the content line and, under it, the group its rows go in (voltMobile.css, "Segmented lists"). */
	private group(parent: HTMLElement, label: string): HTMLElement {
		append(parent, $(`.volt-mobile-profile-label.${STILL}`)).textContent = label;
		return append(parent, $('.volt-seg-group.volt-mobile-profile-group'));
	}

	private item(group: HTMLElement, item: IProfileItem, store: DisposableStore): void {
		let row: HTMLElement;
		const run = item.run;
		if (run) {
			const button = append(group, $('button.volt-mobile-profile-item.volt-tap-click')) as HTMLButtonElement;
			button.type = 'button';
			store.add(addDisposableListener(button, 'click', run));
			row = button;
		} else {
			row = append(group, $(`.volt-mobile-profile-item.${STILL}`));
		}
		row.classList.toggle('danger', !!item.danger);
		append(row, $('span.volt-seg-tile')).appendChild(renderIcon(item.icon));
		const text = append(row, $('span.volt-mobile-profile-item-text'));
		append(text, $('span.volt-mobile-profile-item-label')).textContent = item.label;
		if (item.detail) {
			append(text, $('span.volt-mobile-profile-item-detail')).textContent = item.detail;
		}
		if (item.end) {
			append(row, $('span.volt-mobile-profile-item-end')).appendChild(renderIcon(item.end));
		}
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
