/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/gitPage.css';
import './media/integrationsPage.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { fromNow } from '../../../../base/common/date.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, VoltTicketProvider } from '../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, VOLT_TRACKER_SHAPES } from '../../../../platform/voltTickets/common/voltTrackers.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';
import { connectTracker, disconnectTracker, trackerAccountLabel, trackerSignInHint } from '../../voltAgent/browser/tickets/agentTrackerConnect.js';
import { trackerIcon } from '../../voltAgent/browser/tickets/agentTrackerIcons.js';
import {
	IAgentTrackerService, PICK_TRACKER_CONTAINERS_COMMAND_ID, TRACKER_AGENT_WRITES_SETTING, TRACKER_AUTOMATION_FAILURE_SETTING, TRACKER_AUTOMATION_MERGE_SETTING,
	TRACKER_AUTOMATION_PR_LINK_SETTING, TRACKER_AUTOMATION_START_SETTING, TRACKER_BRANCH_TEMPLATE_SETTING,
} from '../../voltAgent/browser/tickets/agentTrackers.js';
import { DEFAULT_TICKET_BRANCH_TEMPLATE, ticketBranchFromTemplate } from '../../voltAgent/common/agentTrackerRules.js';
import { trackerTriggerSummary } from '../../voltAgent/common/agentTrackerTriggers.js';
import { CONFIGURE_TRACKER_TRIGGER_COMMAND_ID, IAgentTrackerTriggerService } from '../../voltAgent/browser/tickets/agentTrackerTriggers.js';
import { IGitPageKit } from './gitPage.js';

/** Trackers that can be connected more than once: one connection per server or site. */
const MANY_SERVERS: ReadonlySet<VoltTicketProvider> = new Set<VoltTicketProvider>(['jira', 'gitlab', 'github', 'sentry', 'youtrack', 'merge']);

function healthText(connection: IVoltTrackerConnection): string {
	switch (connection.health) {
		case 'ok': return localize('voltIntegrations.ok', "Connected");
		case 'expired': return localize('voltIntegrations.expired', "Sign-in expired");
		case 'rateLimited': return connection.rateLimit?.resetAt
			? localize('voltIntegrations.rateLimitedUntil', "Rate limited until {0}", new Date(connection.rateLimit.resetAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))
			: localize('voltIntegrations.rateLimited', "Rate limited");
		case 'unreachable': return localize('voltIntegrations.unreachable', "Unreachable");
		case 'error': return connection.problem || localize('voltIntegrations.error', "Not working");
		default: return localize('voltIntegrations.unknown', "Not checked yet");
	}
}

function authText(connection: IVoltTrackerConnection): string {
	return connection.auth === 'oauth' ? localize('voltIntegrations.viaBrowser', "browser sign-in")
		: connection.auth === 'cli' ? localize('voltIntegrations.viaCli', "{0} CLI login", connection.provider === 'gitlab' ? 'GitLab' : 'GitHub')
			: localize('voltIntegrations.viaToken', "API token");
}

/**
 * Settings > Integrations: the issue trackers Volt is connected to, what is shown from each, what
 * Volt may change on them on its own, and what it changed lately. The page never holds a token:
 * connecting hands it to the tracker service and only the account comes back.
 */
export class IntegrationsPage {

	constructor(
		private readonly kit: IGitPageKit,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTrackerTriggerService private readonly triggers: IAgentTrackerTriggerService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) { }

	private update(key: string, value: unknown): void {
		void this.configurationService.updateValue(key, value).then(() => this.kit.rerender());
	}

	render(): void {
		const kit = this.kit;
		kit.pageHead(
			localize('voltIntegrations.title', "Integrations"),
			localize('voltIntegrations.lead', "Connect the trackers your team uses. Volt lists their issues in Fleet's Tracker tab, starts agents on them, and keeps each ticket in step with the work."),
		);

		kit.sectionLabel(localize('voltIntegrations.trackers', "Issue Trackers"));
		kit.sectionHint(localize('voltIntegrations.trackersHint', "Sign-in details are kept in the system keychain by Volt's background process. This window only ever sees who is connected."));
		const list = append(kit.settingsGroup(), $('.volt-git-hosts.volt-integrations'));
		// Painted in place when a connection, its health or the sync state changes: no page rebuild, no flicker.
		const paint = new RunOnceScheduler(() => kit.isCurrent() && this.paintTrackers(list), 60);
		kit.store.add(paint);
		kit.store.add(this.trackers.onDidChangeConnections(() => paint.schedule()));
		kit.store.add(this.trackers.onDidChangePinned(() => paint.schedule()));
		kit.store.add(this.trackers.onDidChangeSyncing(() => !this.trackers.syncing && paint.schedule()));
		this.paintTrackers(list);
		void this.trackers.whenReady.then(() => paint.schedule());

		kit.sectionLabel(localize('voltIntegrations.triggers', "Triggers"));
		kit.sectionHint(localize('voltIntegrations.triggersHint', "Start agents by themselves. While Volt is open it asks a tracker on a timer, and starts an agent on each open issue that newly matches the trigger's filter. Every issue is started once. Off until you turn one on."));
		const triggerRows = kit.settingsGroup();
		const paintTriggers = new RunOnceScheduler(() => kit.isCurrent() && this.paintTriggers(triggerRows), 60);
		kit.store.add(paintTriggers);
		kit.store.add(this.triggers.onDidChange(() => paintTriggers.schedule()));
		kit.store.add(this.trackers.onDidChangeConnections(() => paintTriggers.schedule()));
		this.paintTriggers(triggerRows);
		void this.trackers.whenReady.then(() => paintTriggers.schedule());

		kit.sectionLabel(localize('voltIntegrations.automation', "Automation"));
		kit.sectionHint(localize('voltIntegrations.automationHint', "What Volt changes on a ticket by itself. Each change follows the tracker's own workflow, shows as a notification, and is listed under Recent Changes."));
		const rules = kit.settingsGroup();
		const rule = (key: string, title: string, desc: string) => {
			const on = !!this.configurationService.getValue<boolean>(key);
			kit.settingRow(rules, title, desc, host => kit.toggle(host, on, title, () => this.update(key, !on)));
		};
		rule(TRACKER_AUTOMATION_START_SETTING, localize('voltIntegrations.ruleStart', "Move to In Progress When an Agent Starts"),
			localize('voltIntegrations.ruleStartDesc', "Starting an agent on a ticket moves it to the tracker's first in-progress status. A ticket already in progress or done stays where it is."));
		rule(TRACKER_AUTOMATION_PR_LINK_SETTING, localize('voltIntegrations.rulePr', "Link Pull Requests to Their Ticket"),
			localize('voltIntegrations.rulePrDesc', "A pull request opened by a ticket's chat is recorded on the ticket: a Linear attachment, a Jira link, a GitHub or GitLab reference, a Trello attachment."));
		rule(TRACKER_AUTOMATION_MERGE_SETTING, localize('voltIntegrations.ruleMerge', "Move to Done When the Pull Request Merges"),
			localize('voltIntegrations.ruleMergeDesc', "Merging that pull request moves the ticket to the tracker's first done status, where its workflow allows the move."));
		rule(TRACKER_AUTOMATION_FAILURE_SETTING, localize('voltIntegrations.ruleFail', "Comment When an Agent Run Fails"),
			localize('voltIntegrations.ruleFailDesc', "A failed run leaves the ticket open and unchanged, and adds one comment saying the run failed."));

		const writes = [
			{ id: 'ask', text: localize('voltIntegrations.writesAsk', "Ask First") },
			{ id: 'allow', text: localize('voltIntegrations.writesAllow', "Allow") },
			{ id: 'never', text: localize('voltIntegrations.writesNever', "Read Only") },
		];
		const mode = this.configurationService.getValue<string>(TRACKER_AGENT_WRITES_SETTING) ?? 'ask';
		const writesTitle = localize('voltIntegrations.agentWrites', "Agent Changes");
		kit.settingRow(rules, writesTitle,
			localize('voltIntegrations.agentWritesDesc', "Whether an agent may change a ticket: status, comments, labels, assignee, priority, pull request links. Replacing a description always asks."),
			host => kit.select(host, writes.map(option => option.text), Math.max(0, writes.findIndex(option => option.id === mode)), writesTitle, index => this.update(TRACKER_AGENT_WRITES_SETTING, writes[index].id)));

		const template = this.configurationService.getValue<string>(TRACKER_BRANCH_TEMPLATE_SETTING) || DEFAULT_TICKET_BRANCH_TEMPLATE;
		const preview = ticketBranchFromTemplate(template, { ref: { provider: 'linear', host: 'linear.app', id: 'VOLT-142' }, title: 'Add session management', labels: [] });
		const branchTitle = localize('voltIntegrations.branch', "Branch Name");
		kit.settingRow(rules, branchTitle,
			localize('voltIntegrations.branchDesc', "The branch made from a ticket. {type} is feature, or fix for a bug; {id} and {title} come from the ticket. Now: {0}", preview),
			host => kit.input(host, template, DEFAULT_TICKET_BRANCH_TEMPLATE, branchTitle, value => {
				const next = value.trim() || DEFAULT_TICKET_BRANCH_TEMPLATE;
				if (next !== template) {
					this.update(TRACKER_BRANCH_TEMPLATE_SETTING, next);
				}
			}));

		kit.sectionLabel(localize('voltIntegrations.recent', "Recent Changes"));
		const recent = append(kit.settingsGroup(), $('.volt-integrations-recent'));
		const paintRecent = () => this.paintRecent(recent);
		kit.store.add(this.trackers.onDidRecordChange(() => kit.isCurrent() && paintRecent()));
		paintRecent();
	}

	private paintTrackers(list: HTMLElement): void {
		clearNode(list);
		const store = this.kit.store;
		for (const provider of VOLT_TICKET_PROVIDERS) {
			const connections = this.trackers.connections.filter(connection => connection.provider === provider);
			const row = append(list, $(`.volt-git-host.volt-integrations-row${connections.length ? '.connected' : ''}`));
			append(row, $('.volt-git-host-icon')).appendChild(trackerIcon(provider, { brand: true }));
			const copy = append(row, $('.volt-git-host-copy'));
			const name = append(copy, $('.volt-git-host-name'));
			// "Merge (Asana, ClickUp, ...)": the name stays short and the trackers behind it lead the description.
			const fullLabel = VOLT_TICKET_PROVIDER_LABELS[provider];
			const split = /^(.+?) \((.+)\)$/.exec(fullLabel);
			const label = append(name, $('span.volt-integrations-name'));
			label.textContent = split ? split[1] : fullLabel;
			const healthy = connections.some(connection => connection.health === 'ok' || connection.health === 'unknown');
			const status = !connections.length ? 'off' : healthy ? 'on' : 'warn';
			append(name, $(`span.volt-git-host-status.volt-integrations-status${status === 'on' ? '.on' : status === 'warn' ? '.warn' : ''}`)).textContent = status === 'off'
				? localize('voltIntegrations.notConnected', "Not connected")
				: status === 'on' ? localize('voltIntegrations.connected', "Connected") : localize('voltIntegrations.needsAttention', "Needs attention");
			const actions = append(row, $('.volt-git-host-actions'));
			const button = (parent: HTMLElement, label: string, icon: ThemeIcon, run: () => Promise<unknown>) => {
				const b = store.add(createVoltButton(parent, 'outline', { supportIcons: true }));
				b.label = `$(${icon.id}) ${label}`;
				store.add(b.onDidClick(() => {
					b.enabled = false;
					void run().finally(() => b.enabled = true);
				}));
			};
			if (!connections.length) {
				const hint = trackerSignInHint(provider);
				append(copy, $('.volt-git-host-desc')).textContent = split ? localize('voltIntegrations.descWith', "{0} \u00b7 {1}", split[2], hint) : hint;
				button(actions, localize('voltIntegrations.connect', "Connect"), Codicon.plug, () => this.instantiationService.invokeFunction(connectTracker, provider));
				continue;
			}
			if (split) {
				append(copy, $('.volt-git-host-desc')).textContent = split[2];
			}
			const plural = VOLT_TRACKER_SHAPES[provider].container.plural;
			for (const connection of connections) {
				const account = append(copy, $('.volt-integrations-connection'));
				const line = append(account, $('.volt-git-host-account.volt-integrations-account'));
				append(line, $(`span.volt-integrations-dot.health-${connection.health}`));
				const synced = this.trackers.lastSyncedAt(connection.id);
				const left = connection.rateLimit && connection.rateLimit.remaining < 500 ? localize('voltIntegrations.requestsLeft', "{0} requests left", connection.rateLimit.remaining.toLocaleString()) : '';
				append(line, $('span.who')).textContent = trackerAccountLabel(connection);
				append(line, $('span.how')).textContent = [
					authText(connection),
					connection.health === 'ok' && synced ? localize('voltIntegrations.synced', "synced {0}", fromNow(synced, true)) : healthText(connection),
					left,
				].filter(Boolean).join(' \u00b7 ');
				const tools = append(account, $('.volt-integrations-connection-actions'));
				const pinned = this.trackers.pinned(connection.id).length;
				button(tools, pinned ? localize('voltIntegrations.pinnedCount', "{0} ({1})", plural, pinned) : localize('voltIntegrations.choose', "Choose {0}", plural), Codicon.listSelection,
					() => this.commandService.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, connection.id));
				if (connection.health === 'expired' && connection.auth !== 'cli') {
					button(tools, localize('voltIntegrations.reconnect', "Reconnect"), Codicon.key, () => this.instantiationService.invokeFunction(connectTracker, provider));
				}
				button(tools, localize('voltIntegrations.check', "Check"), Codicon.refresh, () => this.trackers.check(connection.id).catch(() => undefined));
				// The GitHub CLI's own login is not Volt's to remove.
				if (!(connection.auth === 'cli' && connection.provider === 'github' && connection.host === 'github.com')) {
					button(tools, localize('voltIntegrations.disconnect', "Disconnect"), Codicon.debugDisconnect, () => this.instantiationService.invokeFunction(disconnectTracker, connection.id));
				}
				if (connection.problem && connection.health !== 'ok') {
					append(account, $('.volt-git-host-desc.volt-integrations-problem')).textContent = connection.problem;
				}
			}
			if (MANY_SERVERS.has(provider)) {
				button(actions, provider === 'jira' ? localize('voltIntegrations.addSite', "Add Site") : provider === 'merge' ? localize('voltIntegrations.addAccount', "Add Linked Account") : localize('voltIntegrations.addServer', "Add Server"), Codicon.add, () => this.instantiationService.invokeFunction(connectTracker, provider));
			}
		}
	}

	/** One row per connected tracker: its trigger in a line, a switch, and the form behind Configure. */
	private paintTriggers(host: HTMLElement): void {
		clearNode(host);
		const kit = this.kit;
		const connected = VOLT_TICKET_PROVIDERS.filter(provider => this.trackers.connections.some(connection => connection.provider === provider));
		if (!connected.length) {
			append(host, $('.volt-integrations-recent-empty')).textContent = localize('voltIntegrations.triggersNone', "Connect a tracker above to give it a trigger.");
			return;
		}
		for (const provider of connected) {
			const trigger = this.triggers.triggers[provider];
			const status = this.triggers.status(provider);
			const name = VOLT_TICKET_PROVIDER_LABELS[provider].replace(/ \(.+\)$/, '');
			const state = !trigger.enabled ? localize('voltIntegrations.triggerOff', "Off")
				: status.problem ? status.problem
					: status.polledAt ? localize('voltIntegrations.triggerAsked', "asked {0}: {1} match, {2} running, {3} waiting", fromNow(status.polledAt, true), status.matched, status.running, status.waiting)
						: localize('voltIntegrations.triggerOn', "on, not asked yet");
			kit.settingRow(host, name, `${trackerTriggerSummary(trigger)} \u00b7 ${state}`, control => {
				const configure = kit.store.add(createVoltButton(control, 'outline', { supportIcons: true }));
				configure.label = `$(${Codicon.settingsGear.id}) ${localize('voltIntegrations.triggerConfigure', "Configure")}`;
				kit.store.add(configure.onDidClick(() => void this.commandService.executeCommand(CONFIGURE_TRACKER_TRIGGER_COMMAND_ID, provider)));
				kit.toggle(control, trigger.enabled, localize('voltIntegrations.triggerToggle', "{0} trigger", name), () => void this.triggers.update(provider, { ...trigger, enabled: !trigger.enabled }));
			});
		}
	}

	private paintRecent(host: HTMLElement): void {
		clearNode(host);
		const changes = this.trackers.recentChanges.slice(0, 8);
		if (!changes.length) {
			append(host, $('.volt-integrations-recent-empty')).textContent = localize('voltIntegrations.noChanges', "Volt has not changed any ticket in this session.");
			return;
		}
		const who = { user: localize('voltIntegrations.byYou', "You"), agent: localize('voltIntegrations.byAgent', "Agent"), automation: localize('voltIntegrations.byRule', "Automation") };
		for (const change of changes) {
			const row = append(host, $(`.volt-integrations-change${change.failed ? '.failed' : ''}`));
			append(row, $('span.label')).textContent = change.label;
			append(row, $('span.what')).textContent = change.failed ? localize('voltIntegrations.changeFailed', "{0}: {1}", change.what, change.failed) : change.what;
			append(row, $('span.who')).textContent = who[change.source];
			append(row, $('span.when')).textContent = fromNow(change.at, true);
		}
	}
}
