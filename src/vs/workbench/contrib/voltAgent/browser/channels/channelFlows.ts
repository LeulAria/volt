/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { escapeIcons } from '../../../../../base/common/iconLabels.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltChannelCatalogEntry, IVoltChannelConnection, IVoltChannelMember, IVoltChannelsService, IVoltChannelsState } from '../../../../../platform/voltChannels/common/voltChannelsService.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { showCustomizeConfirmDialog } from '../customize/agentCustomizeDialogs.js';
import { ChannelConnectDialog } from './channelConnectDialog.js';
import { CHANNEL_GROUPS, channelBadges, channelCodeText, channelDocsUrl, channelGroup, channelGroupLabel, channelStatus, personActions, PersonAction, personDetail, sortPeople } from './channelModel.js';

interface IEntryItem extends IQuickPickItem {
	readonly entry: IVoltChannelCatalogEntry;
}

interface IConnectionItem extends IQuickPickItem {
	readonly connection: IVoltChannelConnection;
}

interface IPersonItem extends IQuickPickItem {
	readonly person: IVoltChannelMember;
}

interface IActionItem extends IQuickPickItem {
	readonly action: PersonAction;
}

interface IProjectItem extends IQuickPickItem {
	readonly project: string | undefined;
}

/** What the chat app commands do. Each is a few steps the user can leave with Escape. */
export class ChannelFlows {

	constructor(
		@IVoltChannelsService private readonly channels: IVoltChannelsService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IOpenerService private readonly opener: IOpenerService,
		@ILayoutService private readonly layout: ILayoutService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
	) { }

	connect(kind?: string): Promise<void> {
		return this.guard(async state => {
			const catalog = await this.channels.catalog();
			const entry = kind ? catalog.find(item => item.kind === kind) : await this.pickEntry(catalog, state);
			if (!entry) {
				return;
			}
			if (entry.unavailable) {
				this.notifications.prompt(Severity.Info, localize('voltChannels.unavailableReason', "{0} is not available. {1}", entry.label, entry.unavailable), [
					{ label: localize('voltChannels.readMore', "Read More"), run: () => void this.opener.open(channelDocsUrl(entry)) },
				]);
				return;
			}
			// It ends itself when closed.
			this.instantiationService.createInstance(ChannelConnectDialog, this.layout.activeContainer, entry, state);
		});
	}

	setDefaultProject(kind?: string): Promise<void> {
		return this.guard(async state => {
			const connection = await this.connection(state, kind, localize('voltChannels.whichProject', "Set the default project of which app?"));
			if (!connection) {
				return;
			}
			const picked = await this.quickInput.pick<IProjectItem>([
				{ label: localize('voltChannels.askProject', "None: Volt asks in the app"), project: undefined },
				...this.projects().map(({ id, displayName, root }) => ({ label: escapeIcons(displayName), description: root.path, project: id })),
			].map(item => item.project === connection.defaultProject ? { ...item, detail: localize('voltChannels.current', "Current") } : item), {
				placeHolder: localize('voltChannels.projectPlaceholder', "Where new work from {0} goes when a message names no project", connection.label),
				matchOnDescription: true,
			});
			if (picked) {
				await this.channels.setDefaultProject(connection.kind, picked.project);
			}
		});
	}

	disconnect(kind?: string): Promise<void> {
		return this.guard(async state => {
			const connection = await this.connection(state, kind, localize('voltChannels.whichDisconnect', "Disconnect which app?"));
			if (connection && await showCustomizeConfirmDialog(this.layout.activeContainer, {
				title: localize('voltChannels.disconnectTitle', "Disconnect {0}?", connection.label),
				message: localize('voltChannels.disconnectMessage', "Volt forgets its tokens, the people you approved and the threads it knows. Your chats stay."),
				confirmLabel: localize('voltChannels.disconnect', "Disconnect"),
				destructive: true,
			})) {
				await this.channels.disconnect(connection.kind);
			}
		});
	}

	/** The people, then what to do with the one picked, and back to the people. */
	people(kind?: string): Promise<void> {
		return this.guard(async first => {
			let state = first;
			for (; ;) {
				const person = await this.pickPerson(state, kind);
				if (!person) {
					return;
				}
				const action = await this.pickAction(person);
				if (action) {
					try {
						await this.act(person, action);
					} catch (error) {
						// The code ran out, say: the list shows how things are now.
						this.notifications.error(error);
					}
				}
				state = await this.channels.getState();
			}
		});
	}

	private async guard(run: (state: IVoltChannelsState) => Promise<void>): Promise<void> {
		try {
			const state = await this.channels.getState();
			if (!state.available) {
				this.notifications.info(localize('voltChannels.noServer', "Chat apps are not available in this window: Volt's agent server is not running."));
				return;
			}
			await run(state);
		} catch (error) {
			this.notifications.error(error);
		}
	}

	private projects() {
		return this.sessionContext.projects.filter(project => !project.scratch);
	}

	private async pickEntry(catalog: readonly IVoltChannelCatalogEntry[], state: IVoltChannelsState): Promise<IVoltChannelCatalogEntry | undefined> {
		const items: (IEntryItem | IQuickPickSeparator)[] = [];
		for (const group of CHANNEL_GROUPS) {
			const entries = catalog.filter(entry => channelGroup(entry, state.connections) === group);
			if (entries.length) {
				items.push({ type: 'separator', label: channelGroupLabel(group) });
				items.push(...entries.map(entry => {
					const connection = state.connections.find(item => item.kind === entry.kind);
					return { label: entry.label, description: connection ? channelStatus(connection).label : channelBadges(entry), detail: entry.description, entry };
				}));
			}
		}
		return (await this.quickInput.pick(items, { placeHolder: localize('voltChannels.connectPlaceholder', "Connect a chat app to start and steer chats from it"), matchOnDescription: true, matchOnDetail: true }))?.entry;
	}

	private async connection(state: IVoltChannelsState, kind: string | undefined, placeHolder: string): Promise<IVoltChannelConnection | undefined> {
		if (kind) {
			return state.connections.find(connection => connection.kind === kind);
		}
		if (!state.connections.length) {
			this.notifications.info(localize('voltChannels.noneConnected', "No chat app is connected."));
			return undefined;
		}
		return (await this.quickInput.pick<IConnectionItem>(state.connections.map(connection => ({ label: connection.label, description: channelStatus(connection).label, connection })), { placeHolder }))?.connection;
	}

	/** A list that follows who writes while it is open: a code appears here moments after the person got it. */
	private pickPerson(first: IVoltChannelsState, kind: string | undefined): Promise<IVoltChannelMember | undefined> {
		return new Promise(resolve => {
			const store = new DisposableStore();
			const pick = store.add(this.quickInput.createQuickPick<IPersonItem>({ useSeparators: true }));
			pick.matchOnDescription = true;
			pick.matchOnDetail = true;
			const show = (state: IVoltChannelsState) => {
				const app = state.connections.find(connection => connection.kind === kind)?.label;
				pick.title = app ? localize('voltChannels.peopleTitle', "People in {0}", app) : localize('voltChannels.peopleTitleAll', "People in your chat apps");
				const people = sortPeople(state.people.filter(person => !kind || person.kind === kind));
				pick.placeholder = people.length
					? localize('voltChannels.peoplePlaceholder', "Choose someone to approve, block or change")
					: localize('voltChannels.noPeople', "Nobody yet. Who writes to Volt in a direct message gets a code and shows up here.");
				const active = pick.activeItems[0]?.person;
				const items: (IPersonItem | IQuickPickSeparator)[] = [];
				let group: IVoltChannelMember['state'] | undefined;
				for (const person of people) {
					if (person.state !== group) {
						group = person.state;
						items.push({ type: 'separator', label: this.peopleGroup(group) });
					}
					items.push({
						label: escapeIcons(person.name),
						// The name is whatever the person typed in the app; the id is not.
						description: escapeIcons(kind ? person.id : `${this.appLabel(state, person.kind)} · ${person.id}`),
						detail: escapeIcons(personDetail(person, id => this.sessionContext.getProject(id)?.displayName, at => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))),
						person,
					});
				}
				pick.items = items;
				const again = active && items.find((item): item is IPersonItem => item.type !== 'separator' && item.person.kind === active.kind && item.person.id === active.id);
				if (again) {
					pick.activeItems = [again];
				}
			};
			let reads = 0;
			store.add(this.channels.onDidChange(async () => {
				const read = ++reads;
				const state = await this.channels.getState().catch(() => undefined);
				if (state && read === reads && !store.isDisposed) {
					show(state);
				}
			}));
			store.add(pick.onDidAccept(() => {
				const [picked] = pick.selectedItems;
				if (picked) {
					resolve(picked.person);
					pick.hide();
				}
			}));
			store.add(pick.onDidHide(() => {
				resolve(undefined);
				store.dispose();
			}));
			show(first);
			pick.show();
		});
	}

	private peopleGroup(state: IVoltChannelMember['state']): string {
		switch (state) {
			case 'pending': return localize('voltChannels.peoplePending', "Waiting for you");
			case 'approved': return localize('voltChannels.peopleApproved', "Approved");
			case 'blocked': return localize('voltChannels.peopleBlocked', "Blocked");
		}
	}

	private appLabel(state: IVoltChannelsState, kind: string): string {
		return state.connections.find(connection => connection.kind === kind)?.label ?? kind;
	}

	private async pickAction(person: IVoltChannelMember): Promise<PersonAction | undefined> {
		const items = personActions(person).map((action): IActionItem => ({ action, ...this.actionWords(person, action) }));
		return (await this.quickInput.pick(items, {
			title: `${escapeIcons(person.name)} (${escapeIcons(person.id)})`,
			placeHolder: person.state === 'pending' && person.code
				? localize('voltChannels.compareCode', "Approve only if they see the code {0}", channelCodeText(person.code))
				: localize('voltChannels.actionPlaceholder', "Choose what to do"),
		}))?.action;
	}

	private actionWords(person: IVoltChannelMember, action: PersonAction): { label: string; detail: string } {
		switch (action) {
			case 'approve': return {
				label: person.state === 'blocked' ? localize('voltChannels.unblock', "Unblock and Approve") : localize('voltChannels.approve', "Approve"),
				detail: localize('voltChannels.approveDetail', "As a member: they can start and steer their own work in the default project"),
			};
			case 'block': return { label: localize('voltChannels.block', "Block"), detail: localize('voltChannels.blockDetail', "Volt does not answer them any more") };
			case 'makeOwner': return { label: localize('voltChannels.makeOwner', "Make Owner"), detail: localize('voltChannels.makeOwnerDetail', "They steer every task, in every project, and answer approvals. Volt asks you to confirm") };
			case 'makeMember': return { label: localize('voltChannels.makeMember', "Make Member"), detail: localize('voltChannels.makeMemberDetail', "They keep their own work and stop answering approvals") };
			case 'projects': return { label: localize('voltChannels.allowedProjects', "Allowed Projects"), detail: localize('voltChannels.allowedProjectsDetail', "Projects they may start work in besides the default one") };
		}
	}

	private async act(person: IVoltChannelMember, action: PersonAction): Promise<void> {
		const { kind, id } = person;
		switch (action) {
			case 'approve': return this.channels.approve(kind, id);
			case 'block': return this.channels.block(kind, id);
			case 'makeMember': return this.channels.makeMember(kind, id);
			case 'makeOwner': {
				const app = this.appLabel(await this.channels.getState(), kind);
				if (await showCustomizeConfirmDialog(this.layout.activeContainer, {
					title: localize('voltChannels.ownerTitle', "Make {0} an owner?", person.name),
					message: localize('voltChannels.ownerMessage', "In {0}, the account with the id {1}. An owner steers every task in every project and answers approvals, so agents run commands on their word. Anyone can take any name: check that the id is theirs.", app, id),
					confirmLabel: localize('voltChannels.makeOwner', "Make Owner"),
					cautious: true,
				})) {
					await this.channels.makeOwner(kind, id);
				}
				return;
			}
			case 'projects': {
				const items = this.projects().map(({ id: project, displayName, root }): IProjectItem => ({ label: escapeIcons(displayName), description: root.path, project, picked: person.projects?.includes(project) }));
				if (!items.length) {
					this.notifications.info(localize('voltChannels.noProjects', "No project is open in Volt."));
					return;
				}
				const picked = await this.quickInput.pick(items, {
					canPickMany: true,
					matchOnDescription: true,
					title: localize('voltChannels.projectsTitle', "Allowed projects for {0}", escapeIcons(person.name)),
					placeHolder: localize('voltChannels.projectsPlaceholder', "Projects they may start work in besides the default one"),
				});
				if (picked) {
					await this.channels.setPersonProjects(kind, id, picked.map(item => item.project).filter(project => project !== undefined));
				}
			}
		}
	}
}
