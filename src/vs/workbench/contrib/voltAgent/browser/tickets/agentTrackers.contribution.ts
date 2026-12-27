/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../../services/statusbar/browser/statusbar.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../voltSettings/browser/voltSettingsEditorInput.js';
import { connectTracker, disconnectTracker, pickTrackerConnection, pickTrackerContainers, trackerAccountLabel, trackerConnectionLabel, trackerContainersLabel } from './agentTrackerConnect.js';
import { IAgentTrackerService, OPEN_ISSUE_EXPLORER_COMMAND_ID, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, PICK_TRACKER_CONTAINERS_COMMAND_ID } from './agentTrackers.js';

export const CONNECT_TRACKER_COMMAND_ID = 'volt.tickets.connect';
export const DISCONNECT_TRACKER_COMMAND_ID = 'volt.tickets.disconnect';
export const REFRESH_TRACKERS_COMMAND_ID = 'volt.tickets.refresh';

const VOLT_CATEGORY = localize2('volt', "Volt");

function providerArg(value: unknown): VoltTicketProvider | undefined {
	return typeof value === 'string' && (VOLT_TICKET_PROVIDERS as readonly string[]).includes(value) ? value as VoltTicketProvider : undefined;
}

/** A connection's health in a few words, for the status bar's tooltip and the Integrations page. */
export function trackerHealthText(connection: IVoltTrackerConnection): string {
	switch (connection.health) {
		case 'ok': return localize('voltTrackers.health.ok', "Connected");
		case 'expired': return localize('voltTrackers.health.expired', "Sign-in expired");
		case 'rateLimited': return connection.rateLimit?.resetAt
			? localize('voltTrackers.health.rateLimitedUntil', "Rate limited until {0}", new Date(connection.rateLimit.resetAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))
			: localize('voltTrackers.health.rateLimited', "Rate limited");
		case 'unreachable': return localize('voltTrackers.health.unreachable', "Unreachable");
		case 'error': return connection.problem || localize('voltTrackers.health.error', "Not working");
		default: return localize('voltTrackers.health.unknown', "Not checked yet");
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: CONNECT_TRACKER_COMMAND_ID, title: localize2('voltTrackers.connectCommand', "Connect Issue Tracker"), category: VOLT_CATEGORY, f1: true, icon: Codicon.plug });
	}
	override async run(accessor: ServicesAccessor, provider?: unknown): Promise<IVoltTrackerConnection | undefined> {
		return accessor.get(IInstantiationService).invokeFunction(connectTracker, providerArg(provider));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, title: localize2('voltTrackers.integrationsCommand', "Issue Tracker Integrations"), category: VOLT_CATEGORY, f1: true, icon: Codicon.plug });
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
		super({ id: PICK_TRACKER_CONTAINERS_COMMAND_ID, title: localize2('voltTrackers.pickContainersCommand', "Choose Projects to Show in Issues"), category: VOLT_CATEGORY, f1: true });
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
		super({ id: DISCONNECT_TRACKER_COMMAND_ID, title: localize2('voltTrackers.disconnectCommand', "Disconnect Issue Tracker"), category: VOLT_CATEGORY, f1: true });
	}
	override async run(accessor: ServicesAccessor, connectionId?: unknown): Promise<void> {
		const instantiation = accessor.get(IInstantiationService);
		// Never the explorer's tab by default: what is disconnected is always named by the user.
		const connection = await instantiation.invokeFunction(pickTrackerConnection, localize('voltTrackers.disconnect.which', "Disconnect Issue Tracker"), connectionId);
		if (connection) {
			await instantiation.invokeFunction(disconnectTracker, connection.id);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: REFRESH_TRACKERS_COMMAND_ID, title: localize2('voltTrackers.refreshCommand', "Refresh Issues"), category: VOLT_CATEGORY, f1: true, icon: Codicon.refresh });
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

/**
 * The status bar's word on issue tracking, there only once a tracker is connected: which tracker
 * the explorer shows, a spinner while anything is read, and a warning when a connection needs the user.
 */
class TrackerStatusContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltTrackerStatus';
	private static readonly ENTRY_ID = 'volt.tickets.status';

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IStatusbarService private readonly statusbar: IStatusbarService,
	) {
		super();
		this._register(trackers.onDidChangeConnections(() => this.update()));
		this._register(trackers.onDidChangeSyncing(() => this.update()));
		this._register(trackers.onDidRecordChange(() => this.update()));
		void trackers.whenReady.then(() => this.update());
	}

	private update(): void {
		const connections = this.trackers.connections;
		if (!connections.length) {
			this.entry.clear();
			return;
		}
		const active = (this.trackers.activeConnectionId ? this.trackers.connection(this.trackers.activeConnectionId) : undefined) ?? connections[0];
		const troubled = connections.some(connection => connection.health !== 'ok' && connection.health !== 'unknown');
		const name = trackerConnectionLabel(active, connections);
		const icon = troubled ? '$(warning)' : this.trackers.syncing ? '$(sync~spin)' : '$(issues)';
		const entry: IStatusbarEntry = {
			name: localize('voltTrackers.status.name', "Issue Trackers"),
			text: `${icon} ${name}`,
			ariaLabel: troubled
				? localize('voltTrackers.status.ariaTrouble', "Issue trackers: {0}, a connection needs attention", name)
				: localize('voltTrackers.status.aria', "Issue trackers: {0}", name),
			tooltip: this.tooltip(connections),
			command: OPEN_ISSUE_EXPLORER_COMMAND_ID,
			kind: troubled ? 'warning' : undefined,
		};
		if (this.entry.value) {
			this.entry.value.update(entry);
		} else {
			// Left and far along: it sits after the branch and problems, among the quiet entries.
			this.entry.value = this.statusbar.addEntry(entry, TrackerStatusContribution.ENTRY_ID, StatusbarAlignment.LEFT, -100);
		}
	}

	private tooltip(connections: readonly IVoltTrackerConnection[]): MarkdownString {
		const text = new MarkdownString('', { supportThemeIcons: true });
		for (const connection of connections) {
			const synced = this.trackers.lastSyncedAt(connection.id);
			const pinned = this.trackers.pinned(connection.id).length;
			text.appendMarkdown(`**${VOLT_TICKET_PROVIDER_LABELS[connection.provider]}** `);
			text.appendText(localize('voltTrackers.accountOn', "{0} on {1}", trackerAccountLabel(connection), connection.host));
			text.appendMarkdown('  \n');
			text.appendText([
				trackerHealthText(connection),
				synced ? localize('voltTrackers.status.synced', "synced {0}", fromNow(synced, true)) : undefined,
				localize('voltTrackers.status.pinned', "{0} {1} shown", pinned, trackerContainersLabel(connection.provider).toLowerCase()),
			].filter(Boolean).join(' \u00b7 '));
			text.appendMarkdown('\n\n');
		}
		const last = this.trackers.recentChanges[0];
		if (last) {
			text.appendMarkdown('---\n\n');
			text.appendText(localize('voltTrackers.status.lastChange', "Last change by Volt: {0} {1}, {2}", last.label, last.what, fromNow(last.at, true)));
		}
		return text;
	}
}

registerWorkbenchContribution2(TrackerStatusContribution.ID, TrackerStatusContribution, WorkbenchPhase.AfterRestored);
