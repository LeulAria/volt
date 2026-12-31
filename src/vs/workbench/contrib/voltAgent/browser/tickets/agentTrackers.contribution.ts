/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../voltSettings/browser/voltSettingsEditorInput.js';
import { connectTracker, disconnectTracker, pickTrackerConnection, pickTrackerContainers } from './agentTrackerConnect.js';
import { IAgentTrackerService, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, PICK_TRACKER_CONTAINERS_COMMAND_ID } from './agentTrackers.js';
import { IAgentTrackerTriggerService, POLL_TRACKER_TRIGGERS_COMMAND_ID } from './agentTrackerTriggers.js';

export const CONNECT_TRACKER_COMMAND_ID = 'volt.tickets.connect';
export const DISCONNECT_TRACKER_COMMAND_ID = 'volt.tickets.disconnect';
export const REFRESH_TRACKERS_COMMAND_ID = 'volt.tickets.refresh';

const VOLT_CATEGORY = localize2('volt', "Volt");

function providerArg(value: unknown): VoltTicketProvider | undefined {
	return typeof value === 'string' && (VOLT_TICKET_PROVIDERS as readonly string[]).includes(value) ? value as VoltTicketProvider : undefined;
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: CONNECT_TRACKER_COMMAND_ID, visibility: 'internal', title: localize2('voltTrackers.connectCommand', "Connect Issue Tracker"), category: VOLT_CATEGORY, f1: true, icon: Codicon.plug });
	}
	override async run(accessor: ServicesAccessor, provider?: unknown): Promise<IVoltTrackerConnection | undefined> {
		return accessor.get(IInstantiationService).invokeFunction(connectTracker, providerArg(provider));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, visibility: 'internal', title: localize2('voltTrackers.integrationsCommand', "Issue Tracker Integrations"), category: VOLT_CATEGORY, f1: true, icon: Codicon.plug });
	}
	override async run(accessor: ServicesAccessor, provider?: unknown): Promise<void> {
		const instantiation = accessor.get(IInstantiationService);
		await accessor.get(ICommandService).executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'integrations');
		const named = providerArg(provider);
		if (named) {
			await instantiation.invokeFunction(connectTracker, named);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: PICK_TRACKER_CONTAINERS_COMMAND_ID, visibility: 'internal', title: localize2('voltTrackers.pickContainersTrackerCommand', "Choose Projects to Show in Tracker"), category: VOLT_CATEGORY, f1: true });
	}
	override async run(accessor: ServicesAccessor, connectionId?: unknown): Promise<void> {
		const instantiation = accessor.get(IInstantiationService);
		const connection = await instantiation.invokeFunction(pickTrackerConnection, localize('voltTrackers.pickContainers.which', "Choose What to Show From"), connectionId, true);
		if (connection) {
			await instantiation.invokeFunction(pickTrackerContainers, connection.id);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: DISCONNECT_TRACKER_COMMAND_ID, visibility: 'internal', title: localize2('voltTrackers.disconnectCommand', "Disconnect Issue Tracker"), category: VOLT_CATEGORY, f1: true });
	}
	override async run(accessor: ServicesAccessor, connectionId?: unknown): Promise<void> {
		const instantiation = accessor.get(IInstantiationService);
		// Never a default one: what is disconnected is always named by the user.
		const connection = await instantiation.invokeFunction(pickTrackerConnection, localize('voltTrackers.disconnect.which', "Disconnect Issue Tracker"), connectionId);
		if (connection) {
			await instantiation.invokeFunction(disconnectTracker, connection.id);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: REFRESH_TRACKERS_COMMAND_ID, visibility: 'internal', title: localize2('voltTrackers.refreshCommand', "Refresh Issues"), category: VOLT_CATEGORY, f1: true, icon: Codicon.refresh });
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const trackers = accessor.get(IAgentTrackerService);
		const notifications = accessor.get(INotificationService);
		await trackers.whenReady;
		// Asking each tracker again renews its health; what each connection lists is read again with it.
		const results = await Promise.allSettled(trackers.connections.map(async connection => {
			await trackers.check(connection.id);
			await trackers.workspaces(connection.id, true);
		}));
		const failed = results.find(result => result.status === 'rejected');
		if (failed?.status === 'rejected') {
			notifications.warn(localize('voltTrackers.refreshFailed', "Some issues were not refreshed: {0}", voltTicketErrorMessage(failed.reason)));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: POLL_TRACKER_TRIGGERS_COMMAND_ID, visibility: 'internal', title: localize2('voltTrackers.pollTriggersCommand', "Poll Tracker Triggers Now"), category: VOLT_CATEGORY, f1: true, icon: Codicon.refresh });
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IAgentTrackerTriggerService);
		const notifications = accessor.get(INotificationService);
		const on = VOLT_TICKET_PROVIDERS.filter(provider => service.triggers[provider].enabled);
		if (!on.length) {
			notifications.info(localize('voltTrackers.pollNone', "No tracker trigger is on."));
			return;
		}
		const asked = Date.now();
		await service.pollNow();
		notifications.info(on.map(provider => {
			const status = service.status(provider);
			const label = VOLT_TICKET_PROVIDER_LABELS[provider];
			if (status.polledAt === undefined || status.polledAt < asked) {
				return localize('voltTrackers.pollSkipped', "{0}: not polled. {1}", label, status.problem ?? localize('voltTrackers.pollNotConnected', "Check that it is connected."));
			}
			const started = service.recent.filter(run => run.provider === provider && run.at >= asked && !!run.chatId).length;
			const counts = localize('voltTrackers.pollCounts', "{0}: {1} matched, {2} started.", label, status.matched, started);
			return status.problem ? `${counts} ${status.problem}` : counts;
		}).join(' '));
	}
});
