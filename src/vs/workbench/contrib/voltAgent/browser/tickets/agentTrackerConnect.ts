/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import Severity from '../../../../../base/common/severity.js';
import { localize } from '../../../../../nls.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, IVoltTrackerContainer, VOLT_TRACKER_SHAPES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { trackerAccountLabel, trackerContainersLabel } from '../../common/agentTrackerConnectForm.js';
import { TrackerConnectDialog } from './agentTrackerConnectDialog.js';
import { IAgentTrackerService, ITrackerPinnedContainer } from './agentTrackers.js';

export { trackerAccountLabel, trackerConnectionLabel, trackerContainersLabel, trackerSignInHint } from '../../common/agentTrackerConnectForm.js';

//#region Connect

/**
 * Connects a tracker in a dialog of its own: the list of trackers when none is named, then that
 * tracker's form (see {@link TrackerConnectDialog}). Resolves when the dialog closes, with the
 * connection made or undefined.
 */
export function connectTracker(accessor: ServicesAccessor, provider?: VoltTicketProvider): Promise<IVoltTrackerConnection | undefined> {
	const instantiationService = accessor.get(IInstantiationService);
	const layoutService = accessor.get(ILayoutService);
	const named = provider && VOLT_TICKET_PROVIDERS.includes(provider) ? provider : undefined;
	return new Promise<IVoltTrackerConnection | undefined>(resolve => {
		const dialog = instantiationService.createInstance(TrackerConnectDialog, layoutService.activeContainer, named);
		Event.once(dialog.onDidClose)(resolve);
	});
}

/** Forgets a connection after the user agrees. Nothing changes on the tracker. Resolves to whether it was disconnected. */
export async function disconnectTracker(accessor: ServicesAccessor, connectionId: string): Promise<boolean> {
	const trackers = accessor.get(IAgentTrackerService);
	const dialogs = accessor.get(IDialogService);
	const notifications = accessor.get(INotificationService);
	const connection = trackers.connection(connectionId);
	if (!connection) {
		return false;
	}
	const name = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
	const { confirmed } = await dialogs.confirm({
		type: 'warning',
		message: localize('voltTrackers.disconnect.message', "Disconnect {0} ({1} on {2})?", name, trackerAccountLabel(connection), connection.host),
		detail: connection.auth === 'cli'
			? localize('voltTrackers.disconnect.detailCli', "Volt stops showing its issues and forgets which {0} you chose. Nothing in {1} changes, and the command line login stays signed in.", trackerContainersLabel(connection.provider).toLowerCase(), name)
			: localize('voltTrackers.disconnect.detail', "Volt forgets the sign-in it keeps for this account and which {0} you chose. Nothing in {1} changes: issues, comments and links stay as they are.", trackerContainersLabel(connection.provider).toLowerCase(), name),
		primaryButton: localize('voltTrackers.disconnect.button', "Disconnect"),
	});
	if (!confirmed) {
		return false;
	}
	try {
		await trackers.disconnect(connectionId);
		return true;
	} catch (err) {
		notifications.error(localize('voltTrackers.disconnect.failed', "{0} was not disconnected: {1}", name, voltTicketErrorMessage(err)));
		return false;
	}
}

//#endregion

//#region What to show

interface IContainerPick extends IQuickPickItem {
	readonly container: ITrackerPinnedContainer;
}

function pinnedOf(container: IVoltTrackerContainer): ITrackerPinnedContainer {
	return {
		id: container.id,
		name: container.name,
		...(container.key ? { key: container.key } : {}),
		...(container.workspaceId ? { workspaceId: container.workspaceId } : {}),
		groupingKinds: container.groupingKinds,
	};
}

/**
 * Asks which teams, projects, repositories or boards of a connection the explorer shows. The
 * list fills workspace by workspace as the tracker answers; what is checked while it fills stays checked.
 */
export async function pickTrackerContainers(accessor: ServicesAccessor, connectionId: string): Promise<void> {
	const trackers = accessor.get(IAgentTrackerService);
	const quickInput = accessor.get(IQuickInputService);
	const connection = trackers.connection(connectionId);
	if (!connection) {
		return;
	}
	const shape = VOLT_TRACKER_SHAPES[connection.provider];
	const store = new DisposableStore();
	const picker = store.add(quickInput.createQuickPick<IContainerPick>({ useSeparators: true }));
	picker.title = localize('voltTrackers.containers.title', "Choose {0} to Show", shape.container.plural);
	picker.placeholder = localize('voltTrackers.containers.placeholder', "Filter {0} on {1}", shape.container.plural.toLowerCase(), connection.host);
	picker.canSelectMany = true;
	picker.matchOnDescription = true;
	picker.ignoreFocusOut = true;
	picker.keepScrollPosition = true;
	picker.busy = true;

	// What is checked, by id: pinned before, then whatever the user checks while the list still fills.
	const chosen = new Map<string, ITrackerPinnedContainer>(trackers.pinned(connectionId).map(container => [container.id, container]));
	const seen = new Set<string>();
	const sections: { readonly label: string; readonly containers: readonly IVoltTrackerContainer[] }[] = [];
	let complete = false;
	let rendering = false;
	let closed = false;

	const render = () => {
		const items: (IContainerPick | IQuickPickSeparator)[] = [];
		const selected: IContainerPick[] = [];
		for (const section of sections) {
			if (!section.containers.length) {
				continue;
			}
			if (section.label) {
				items.push({ type: 'separator', label: section.label });
			}
			for (const container of section.containers) {
				const item: IContainerPick = { label: container.name, description: container.key !== container.name ? container.key : undefined, container: pinnedOf(container) };
				items.push(item);
				if (chosen.has(container.id)) {
					selected.push(item);
				}
			}
		}
		// Setting items and selection fires the selection event; only the user's own checks count.
		rendering = true;
		picker.items = items;
		picker.selectedItems = selected;
		rendering = false;
	};

	store.add(picker.onDidChangeSelection(selection => {
		if (rendering) {
			return;
		}
		// With a filter typed, rows out of sight keep their check: only what is listed is weighed.
		const picked = new Set(selection.map(item => item.container.id));
		for (const item of picker.items) {
			if (item.type === 'separator') {
				continue;
			}
			if (picked.has(item.container.id)) {
				chosen.set(item.container.id, item.container);
			} else {
				chosen.delete(item.container.id);
			}
		}
	}));

	const done = new Promise<boolean>(resolve => {
		store.add(picker.onDidAccept(() => {
			resolve(true);
			picker.hide();
		}));
		store.add(picker.onDidHide(() => {
			closed = true;
			resolve(false);
		}));
	});
	picker.show();

	const add = (label: string, containers: readonly IVoltTrackerContainer[]) => {
		const fresh = containers.filter(container => !container.archived && !seen.has(container.id));
		fresh.forEach(container => seen.add(container.id));
		sections.push({ label, containers: fresh });
		if (!closed) {
			render();
		}
	};
	const load = async () => {
		try {
			const workspaces = await trackers.workspaces(connectionId);
			if (!workspaces.length) {
				add('', await trackers.containers(connectionId));
			}
			for (const workspace of workspaces) {
				if (closed) {
					return;
				}
				try {
					add(`${shape.workspace.singular}: ${workspace.name}`, await trackers.containers(connectionId, workspace.id));
				} catch (err) {
					// One workspace that cannot be read does not hide the others.
					picker.validationMessage = localize('voltTrackers.containers.partial', "{0} could not be read: {1}", workspace.name, voltTicketErrorMessage(err));
					picker.severity = Severity.Warning;
				}
			}
			complete = true;
			if (!seen.size && !closed) {
				picker.placeholder = localize('voltTrackers.containers.none', "This account has no {0} on {1}", shape.container.plural.toLowerCase(), connection.host);
			}
		} catch (err) {
			if (!closed) {
				picker.validationMessage = voltTicketErrorMessage(err);
				picker.severity = Severity.Error;
			}
		} finally {
			picker.busy = false;
		}
	};
	void load();

	try {
		if (await done) {
			// Accepted before the tracker finished answering: what was pinned and not listed yet stays pinned.
			const kept = [...chosen.values()].filter(container => seen.has(container.id) || !complete);
			trackers.setPinned(connectionId, kept);
		}
	} finally {
		store.dispose();
	}
}

interface IConnectionPick extends IQuickPickItem {
	readonly connectionId: string;
}

/** The connection a command acts on: the one named, the only one, the explorer's tab when `preferActive`, else it asks. */
export async function pickTrackerConnection(accessor: ServicesAccessor, title: string, connectionId?: unknown, preferActive = false): Promise<IVoltTrackerConnection | undefined> {
	const trackers = accessor.get(IAgentTrackerService);
	const quickInput = accessor.get(IQuickInputService);
	const notifications = accessor.get(INotificationService);
	await trackers.whenReady;
	const all = trackers.connections;
	if (typeof connectionId === 'string' && connectionId) {
		return trackers.connection(connectionId);
	}
	if (!all.length) {
		notifications.info(localize('voltTrackers.noneConnected', "No issue tracker is connected."));
		return undefined;
	}
	if (all.length === 1) {
		return all[0];
	}
	const active = preferActive && trackers.activeConnectionId ? trackers.connection(trackers.activeConnectionId) : undefined;
	if (active) {
		return active;
	}
	const picked = await quickInput.pick<IConnectionPick>(all.map(connection => ({
		connectionId: connection.id,
		label: VOLT_TICKET_PROVIDER_LABELS[connection.provider],
		description: localize('voltTrackers.accountOn', "{0} on {1}", trackerAccountLabel(connection), connection.host),
	})), { title });
	return picked ? trackers.connection(picked.connectionId) : undefined;
}

//#endregion
