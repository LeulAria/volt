/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, IntervalTimer, timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../base/common/objects.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, IVoltTrackerIssue, IVoltTrackerIssueQuery } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltProjectRecord, IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { runModelRef } from '../../common/agentRunModel.js';
import { addTrackerTriggerKeys, isTrackerTriggerChatWorking, isTrackerTriggerLeaseFree, ITrackerTrigger, ITrackerTriggerAnswer, ITrackerTriggerLease, matchesTrackerTrigger, mergeTrackerTriggerAnswers, readTrackerTriggers, selectTrackerTriggerStarts, TRACKER_TRIGGER_LEASE_MS, TRACKER_TRIGGER_MAX_RUNNING, TRACKER_TRIGGER_POLL_LIMIT, TRACKER_TRIGGERS_SETTING, trackerTriggerQueries, trackerTriggerScope, trackerTriggerSkips, writeTrackerTrigger } from '../../common/agentTrackerTriggers.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { startChatOnTicket } from './agentTicketActions.js';
import { IAgentTicketService } from './agentTicketService.js';
import { ticketProject } from './agentTrackerAutomation.js';
import { IAgentTrackerService } from './agentTrackers.js';
import { IAgentTrackerTriggerService, ITrackerTriggerRun, ITrackerTriggerStatus } from './agentTrackerTriggers.js';

// All in application storage: it outlives a restart and every window sees it.
const LEASE_KEY = 'volt.tickets.triggers.lease';
const HANDLED_KEY = 'volt.tickets.triggers.handled';
const SEEN_KEY = 'volt.tickets.triggers.seen';
const STARTED_KEY = 'volt.tickets.triggers.started';
const RECENT_KEY = 'volt.tickets.triggers.recent';
const STATUS_KEY = 'volt.tickets.triggers.status';

const FIRST_POLL_DELAY_MS = 5_000;
/** How often a window renews the lease, or looks whether it may take it. */
const HEARTBEAT_MS = 60_000;
/** Storage reaches the other windows in about 100 ms: after this, the last to write the lease has it. */
const LEASE_SETTLE_MS = 1_500;
/** Pages of 50 read when a place is watched for the first time, so its older issues are not news later. */
const FIRST_READ_PAGES = 10;
const SEEN_MAX = 10_000;
const STARTED_MAX = 200;
const RECENT_MAX = 30;

/** The places a trigger watches, and the issues that matched already when each was first read. */
interface ISeen {
	readonly scopes: readonly string[];
	readonly existing: readonly string[];
}

interface IStarted {
	readonly provider: VoltTicketProvider;
	readonly id: string;
	readonly at: number;
}

type StoredStatus = Omit<ITrackerTriggerStatus, 'polling' | 'nextPollAt'>;

/** What became of one match. `skipped`: another window handled it. `blocked`: it waits, others may start. `stop`: nothing more is started in this poll. */
type StartOutcome = { readonly kind: 'started' | 'skipped' | 'blocked' | 'stop'; readonly problem?: string };

export class AgentTrackerTriggerService extends Disposable implements IAgentTrackerTriggerService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private current: Record<VoltTicketProvider, ITrackerTrigger>;
	private runs: readonly ITrackerTriggerRun[];
	private readonly statuses = new Map<VoltTicketProvider, ITrackerTriggerStatus>();

	private readonly windowId = generateUuid();
	/** This window holds the lease: it alone has poll timers. */
	private leads = false;
	private beating = false;
	private readonly heartbeat = this._register(new IntervalTimer());
	private readonly timers = this._register(new DisposableMap<VoltTicketProvider>());
	private readonly polls = new Map<VoltTicketProvider, Promise<void>>();
	private ready = false;
	private readonly whenReady: Promise<void>;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.current = readTrackerTriggers(this.configurationService.getValue(TRACKER_TRIGGERS_SETTING));
		this.runs = this.readList<ITrackerTriggerRun>(RECENT_KEY);
		this.loadStatuses();

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(TRACKER_TRIGGERS_SETTING)) {
				this.readTriggers();
			}
		}));
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, LEASE_KEY, this._store)(() => {
			// Another window took the lease (its user asked for a poll): this one stops.
			if (this.leads && !this.ownsLease()) {
				this.setLeads(false);
			}
		}));
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, RECENT_KEY, this._store)(() => {
			this.runs = this.readList<ITrackerTriggerRun>(RECENT_KEY);
			this._onDidChange.fire();
		}));
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, STATUS_KEY, this._store)(() => {
			// The window that polls writes it; the others show it.
			if (!this.leads) {
				this.loadStatuses();
				this._onDidChange.fire();
			}
		}));
		this._register(this.storageService.onWillSaveState(e => {
			if (e.reason === WillSaveStateReason.SHUTDOWN) {
				this.releaseLease();
			}
		}));
		this._register(this.trackers.onDidChangeConnections(() => this.schedule()));
		this._register(this.history.onDidChange(() => this.updateRunning()));

		this.whenReady = Promise.all([this.trackers.whenReady, this.tickets.whenReady, this.history.whenReady]).then(() => {
			if (!this._store.isDisposed) {
				this.ready = true;
				this.applyTriggers();
			}
		});
		this.whenReady.catch(err => this.logService.error('[tracker triggers] not started', err));
	}

	override dispose(): void {
		this.releaseLease();
		super.dispose();
	}

	//#region What the settings page reads and writes

	get triggers(): Readonly<Record<VoltTicketProvider, ITrackerTrigger>> {
		return this.current;
	}

	get recent(): readonly ITrackerTriggerRun[] {
		return this.runs;
	}

	status(provider: VoltTicketProvider): ITrackerTriggerStatus {
		return this.statuses.get(provider) ?? { provider, polling: false, matched: 0, running: 0, waiting: 0 };
	}

	async update(provider: VoltTicketProvider, trigger: ITrackerTrigger): Promise<void> {
		const value = writeTrackerTrigger(this.configurationService.getValue(TRACKER_TRIGGERS_SETTING), provider, trigger);
		await this.configurationService.updateValue(TRACKER_TRIGGERS_SETTING, value, ConfigurationTarget.USER);
	}

	async pollNow(provider?: VoltTicketProvider): Promise<void> {
		await this.whenReady;
		const asked = (provider ? [provider] : VOLT_TICKET_PROVIDERS).filter(item => this.current[item].enabled);
		if (!asked.length || this._store.isDisposed) {
			return;
		}
		// The user asked this window, so this window does it, whichever had the lease.
		if (!this.leads && !await this.claimLease(true)) {
			return;
		}
		await Promise.all(asked.map(item => this.poll(item)));
	}

	//#endregion

	//#region Triggers and timers

	private get enabled(): VoltTicketProvider[] {
		return VOLT_TICKET_PROVIDERS.filter(provider => this.current[provider].enabled);
	}

	private readTriggers(): void {
		const next = readTrackerTriggers(this.configurationService.getValue(TRACKER_TRIGGERS_SETTING));
		const changed = VOLT_TICKET_PROVIDERS.filter(provider => !equals(this.current[provider], next[provider]));
		if (!changed.length) {
			return;
		}
		// A trigger that did not change stays the same object: a poll under way compares it.
		for (const provider of VOLT_TICKET_PROVIDERS) {
			if (!changed.includes(provider)) {
				next[provider] = this.current[provider];
			}
		}
		this.current = next;
		for (const provider of changed) {
			this.timers.deleteAndDispose(provider);
		}
		if (this.ready) {
			this.applyTriggers();
		}
		this._onDidChange.fire();
	}

	/** Starts or stops what the triggers need. With every one off there is no timer and no request. */
	private applyTriggers(): void {
		this.forgetSeen();
		const off = VOLT_TICKET_PROVIDERS.filter(provider => !this.current[provider].enabled && this.statuses.has(provider));
		if (off.length) {
			for (const provider of off) {
				this.statuses.delete(provider);
				this.timers.deleteAndDispose(provider);
			}
			this.saveStatuses();
		}
		if (!this.enabled.length) {
			this.heartbeat.cancel();
			this.releaseLease();
			this.beating = false;
			return;
		}
		if (!this.beating) {
			this.beating = true;
			this.heartbeat.cancelAndSet(() => void this.beat(), HEARTBEAT_MS);
			void this.beat();
		}
		this.schedule();
	}

	/** Gives every trigger that can be polled its timer, and takes it from those that cannot. */
	private schedule(): void {
		if (!this.ready || !this.leads) {
			return;
		}
		for (const provider of VOLT_TICKET_PROVIDERS) {
			if (!this.canPoll(provider)) {
				this.timers.deleteAndDispose(provider);
				if (this.status(provider).nextPollAt !== undefined) {
					this.setStatus(provider, { nextPollAt: undefined });
				}
			} else if (!this.timers.has(provider) && !this.polls.has(provider)) {
				this.setTimer(provider, FIRST_POLL_DELAY_MS);
			}
		}
	}

	/**
	 * A connection that failed or hit its limit keeps its timer, and is checked again at the next tick:
	 * nothing else would notice that it works again. One whose sign-in ended waits for the user.
	 */
	private canPoll(provider: VoltTicketProvider): boolean {
		return this.current[provider].enabled && this.trackers.connections.some(connection => connection.provider === provider && connection.health !== 'expired');
	}

	private setTimer(provider: VoltTicketProvider, delay: number): void {
		this.timers.set(provider, disposableTimeout(() => void this.poll(provider), delay));
		this.setStatus(provider, { nextPollAt: Date.now() + delay });
	}

	//#endregion

	//#region One window only

	private readLease(): ITrackerTriggerLease | undefined {
		const lease = this.readJson(LEASE_KEY) as Partial<ITrackerTriggerLease> | undefined;
		return typeof lease?.owner === 'string' && typeof lease.until === 'number' ? { owner: lease.owner, until: lease.until } : undefined;
	}

	private ownsLease(): boolean {
		const lease = this.readLease();
		return lease?.owner === this.windowId && lease.until > Date.now();
	}

	private writeLease(): void {
		this.store(LEASE_KEY, { owner: this.windowId, until: Date.now() + TRACKER_TRIGGER_LEASE_MS } satisfies ITrackerTriggerLease);
	}

	private async beat(): Promise<void> {
		if (this.leads && this.readLease()?.owner === this.windowId) {
			this.writeLease();
			return;
		}
		this.setLeads(false);
		await this.claimLease(false);
	}

	/** Takes the lease when it is free (`force`: in any case). Two windows may write at once, so it is read back before it counts. */
	private async claimLease(force: boolean): Promise<boolean> {
		if (!force && !isTrackerTriggerLeaseFree(this.readLease(), this.windowId, Date.now())) {
			return false;
		}
		this.writeLease();
		await timeout(LEASE_SETTLE_MS);
		if (this._store.isDisposed || !this.enabled.length || !this.ownsLease()) {
			return false;
		}
		this.setLeads(true);
		return true;
	}

	private setLeads(leads: boolean): void {
		if (this.leads === leads) {
			return;
		}
		this.leads = leads;
		if (leads) {
			this.updateRunning();
			this.schedule();
		} else {
			this.timers.clearAndDisposeAll();
			this.loadStatuses();
			this._onDidChange.fire();
		}
	}

	private releaseLease(): void {
		if (this.readLease()?.owner === this.windowId) {
			this.storageService.remove(LEASE_KEY, StorageScope.APPLICATION);
		}
		this.leads = false;
		this.timers.clearAndDisposeAll();
	}

	//#endregion

	//#region A poll

	private poll(provider: VoltTicketProvider): Promise<void> {
		const running = this.polls.get(provider);
		if (running) {
			return running;
		}
		const trigger = this.current[provider];
		this.setStatus(provider, { polling: true });
		const poll = this.runPoll(provider, trigger).catch(err => {
			this.logService.error(`[tracker triggers] ${provider}: the poll failed`, err);
			this.setStatus(provider, { polledAt: Date.now(), problem: voltTicketErrorMessage(err) });
		}).finally(() => {
			this.polls.delete(provider);
			if (this._store.isDisposed) {
				return;
			}
			if (this.leads && this.canPoll(provider)) {
				// A trigger changed meanwhile is asked again soon, with what it is now.
				this.setTimer(provider, this.current[provider] === trigger ? trigger.pollInterval * 1000 : FIRST_POLL_DELAY_MS);
			}
			this.setStatus(provider, { polling: false });
		});
		this.polls.set(provider, poll);
		return poll;
	}

	/** The trigger is as it was when the poll began, and this window still has the lease. */
	private holds(provider: VoltTicketProvider, trigger: ITrackerTrigger): boolean {
		return !this._store.isDisposed && this.current[provider] === trigger && this.leads && this.ownsLease();
	}

	private async runPoll(provider: VoltTicketProvider, trigger: ITrackerTrigger): Promise<void> {
		const store = new DisposableStore();
		try {
			const connections = this.trackers.connections.filter(connection => connection.provider === provider);
			const problems: string[] = [];
			if (!connections.length) {
				problems.push(localize('voltTriggers.notConnected', "{0} is not connected.", VOLT_TICKET_PROVIDER_LABELS[provider]));
			}
			const known = this.readSeen(provider);
			const watched: string[] = [];
			const answers: ITrackerTriggerAnswer<IVoltTrackerIssue>[] = [];
			for (const connection of connections) {
				const pinned = this.trackers.pinned(connection.id);
				const queries = trackerTriggerQueries(connection.id, pinned, trigger.filter);
				watched.push(...queries.map(query => trackerTriggerScope(query, trigger.filter)));
				if (!pinned.length && trigger.filter.assignee !== 'me') {
					problems.push(localize('voltTriggers.nothingPinned', "Only issues assigned to you are read until you choose which {0} projects to show.", VOLT_TICKET_PROVIDER_LABELS[provider]));
				}
				const unusable = await this.checkHealth(connection);
				if (unusable) {
					problems.push(unusable);
					continue;
				}
				for (const query of queries) {
					const scope = trackerTriggerScope(query, trigger.filter);
					try {
						const issues = await this.readIssues(query, !known.scopes.includes(scope), store);
						answers.push({ scope, matches: issues.filter(issue => matchesTrackerTrigger(issue, trigger.filter, connection.account)) });
					} catch (err) {
						// The rest of this connection would most likely fail the same way: it waits for the next tick.
						problems.push(voltTicketErrorMessage(err));
						break;
					}
				}
			}
			if (!this.holds(provider, trigger)) {
				return;
			}

			const { matches, existing } = mergeTrackerTriggerAnswers(answers, known.scopes);
			const answered = answers.map(answer => answer.scope);
			const seen: ISeen = {
				scopes: watched.filter(scope => known.scopes.includes(scope) || answered.includes(scope)),
				existing: addTrackerTriggerKeys(known.existing, existing.filter(key => !known.existing.includes(key)), SEEN_MAX),
			};
			this.writeSeen(provider, seen);

			const { started, waiting, problem } = await this.startMatches(provider, trigger, matches, seen);
			if (problem) {
				problems.push(problem);
			}
			this.logService.info(`[tracker triggers] ${provider}: ${matches.length} matched, ${started} started, ${waiting} waiting`);
			if (this.current[provider] === trigger) {
				this.setStatus(provider, { polledAt: Date.now(), matched: matches.length, running: this.runningCount(provider), waiting, problem: problems.length ? [...new Set(problems)].join(' ') : undefined });
			}
		} finally {
			store.dispose();
		}
	}

	/** Why a connection cannot be asked now. One that failed earlier is checked once; one at its limit is left alone until the limit resets. */
	private async checkHealth(connection: IVoltTrackerConnection): Promise<string | undefined> {
		const label = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
		if (connection.health === 'ok' || connection.health === 'unknown') {
			return undefined;
		}
		if (connection.health === 'expired') {
			return localize('voltTriggers.expired', "The sign-in to {0} has ended. Connect it again.", label);
		}
		const resetAt = connection.rateLimit?.resetAt;
		if (connection.health === 'rateLimited' && resetAt !== undefined && resetAt > Date.now()) {
			return localize('voltTriggers.rateLimited', "{0} is limiting requests until {1}.", label, new Date(resetAt).toLocaleTimeString());
		}
		try {
			const checked = await this.trackers.check(connection.id);
			return checked.health === 'ok' || checked.health === 'unknown' ? undefined : checked.problem ?? localize('voltTriggers.unreachable', "{0} could not be reached.", label);
		} catch (err) {
			return voltTicketErrorMessage(err);
		}
	}

	/** The newest matches of one place; every one of them (within reason) when it is read for the first time. */
	private async readIssues(query: IVoltTrackerIssueQuery, first: boolean, store: DisposableStore): Promise<readonly IVoltTrackerIssue[]> {
		// Held until the poll ends: the project of an issue is found through the list it is in.
		const list = store.add(this.trackers.query(query));
		const asked = Date.now();
		await list.refresh();
		if (!list.problem && (list.at === undefined || list.at < asked)) {
			// The answer was dropped (the connection went meanwhile): what the list has is from before.
			throw new Error(localize('voltTriggers.notAnswered', "The issues could not be read. Volt asks again at the next poll."));
		}
		for (let page = 1; first && page < FIRST_READ_PAGES && list.hasMore && !list.problem; page++) {
			await list.loadMore();
		}
		if (list.problem) {
			throw new Error(list.problem);
		}
		// Later pages someone scrolled to are not read again with the first: only the first is news.
		return first ? list.issues : list.issues.slice(0, TRACKER_TRIGGER_POLL_LIMIT);
	}

	//#endregion

	//#region Starting

	private async startMatches(provider: VoltTicketProvider, trigger: ITrackerTrigger, matches: readonly IVoltTrackerIssue[], seen: ISeen): Promise<{ readonly started: number; readonly waiting: number; readonly problem?: string }> {
		const drafts = trigger.start === 'draft';
		const blocked = new Set<string>();
		let started = 0;
		let problem: string | undefined;
		// Everything is read again for each issue: another window or the user may have got there first.
		const select = (maxRunning: number) => selectTrackerTriggerStarts({
			matches: matches.filter(issue => !blocked.has(issue.key)),
			handled: trackerTriggerSkips(this.readList<string>(HANDLED_KEY), seen.existing, trigger.startExisting),
			withChat: new Set(matches.filter(issue => this.tickets.sessionsFor(issue.key).length).map(issue => issue.key)),
			// Drafts do not work, so none count; one poll still makes no more than this many.
			running: drafts ? started : this.runningCount(provider),
			maxRunning,
		});
		if (!drafts && select(1 + this.runningCount(provider)).start.length && !runModelRef(this.runtime, this.configurationService, {})) {
			return { started, waiting: select(0).waiting, problem: localize('voltTriggers.noModel', "No model is connected for the agents to run on.") };
		}
		while (true) {
			const next = select(drafts ? TRACKER_TRIGGER_MAX_RUNNING : trigger.maxRunning);
			const issue = next.start.at(0);
			if (!issue) {
				return { started, waiting: next.waiting + blocked.size, problem };
			}
			const outcome = await this.startOne(provider, trigger, issue);
			problem ??= outcome.problem;
			if (outcome.kind === 'stop') {
				return { started, waiting: select(0).waiting + blocked.size, problem };
			}
			if (outcome.kind === 'started') {
				started++;
			} else if (outcome.kind === 'blocked') {
				blocked.add(issue.key);
			}
		}
	}

	private async startOne(provider: VoltTicketProvider, trigger: ITrackerTrigger, issue: IVoltTrackerIssue): Promise<StartOutcome> {
		const project = await this.projectFor(trigger, issue);
		if (!project) {
			return { kind: 'blocked', problem: localize('voltTriggers.noProject', "{0} matches, but Volt does not know which project it belongs to. Start it once by hand, or set the trigger's project.", issue.label) };
		}
		const drafts = trigger.start === 'draft';
		if (!drafts) {
			try {
				// Read before it counts as handled: a tracker that does not answer now is asked at the next tick.
				await this.tickets.read(issue.ref);
			} catch (err) {
				return { kind: 'stop', problem: localize('voltTriggers.notRead', "{0} could not be read: {1}", issue.label, voltTicketErrorMessage(err)) };
			}
		}
		if (!this.holds(provider, trigger)) {
			return { kind: 'stop' };
		}
		const handled = this.readList<string>(HANDLED_KEY);
		if (handled.includes(issue.key)) {
			return { kind: 'skipped' };
		}
		// Handled before it is started: a crash in between loses a start, it never makes two.
		this.store(HANDLED_KEY, addTrackerTriggerKeys(handled, [issue.key]));
		const run = { at: Date.now(), provider, label: issue.label, title: issue.title };
		try {
			await this.storageService.flush();
			const chatId = await this.instantiationService.invokeFunction(startChatOnTicket, project.root, project.displayName, issue.ref, { draft: drafts, background: true, summary: { label: issue.label, title: issue.title } });
			if (!chatId) {
				throw new Error(localize('voltTriggers.noChat', "The chat was not made."));
			}
			if (!drafts) {
				this.store(STARTED_KEY, [...this.readList<IStarted>(STARTED_KEY), { provider, id: chatId, at: Date.now() }].slice(-STARTED_MAX));
			}
			this.record({ ...run, chatId });
			this.notify(provider, issue.label, chatId, drafts);
			return { kind: 'started' };
		} catch (err) {
			const reason = voltTicketErrorMessage(err);
			this.record({ ...run, problem: reason });
			// What stopped this one would stop the next: they wait rather than fail one after another.
			return { kind: 'stop', problem: localize('voltTriggers.notStarted', "{0} was not started: {1}", issue.label, reason) };
		}
	}

	private async projectFor(trigger: ITrackerTrigger, issue: IVoltTrackerIssue): Promise<IVoltProjectRecord | undefined> {
		const folder = trigger.project ? URI.file(trigger.project) : undefined;
		const named = folder && this.sessionContext.projects.find(project => isEqual(project.root, folder));
		return named ?? this.instantiationService.invokeFunction(ticketProject, issue.ref, undefined);
	}

	private record(run: ITrackerTriggerRun): void {
		this.runs = [run, ...this.readList<ITrackerTriggerRun>(RECENT_KEY)].slice(0, RECENT_MAX);
		this.store(RECENT_KEY, this.runs);
		this._onDidChange.fire();
	}

	private notify(provider: VoltTicketProvider, label: string, chatId: string, drafts: boolean): void {
		const tracker = VOLT_TICKET_PROVIDER_LABELS[provider];
		this.notificationService.prompt(Severity.Info,
			drafts
				? localize('voltTriggers.drafted', "Drafted a chat for {0} from the {1} trigger", label, tracker)
				: localize('voltTriggers.started', "Started an agent on {0} from the {1} trigger", label, tracker),
			[{ label: localize('voltTriggers.openChat', "Open Chat"), run: () => void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, chatId) }]);
	}

	private runningCount(provider: VoltTicketProvider): number {
		const now = Date.now();
		return this.readList<IStarted>(STARTED_KEY).filter(chat => chat.provider === provider
			&& (!!this.orchestrator.getThread(chat.id)?.active || isTrackerTriggerChatWorking(chat.at, this.history.get(chat.id)?.status, now))).length;
	}

	private updateRunning(): void {
		if (!this.leads) {
			return;
		}
		for (const provider of this.enabled) {
			const running = this.runningCount(provider);
			if (running !== this.status(provider).running) {
				this.setStatus(provider, { running });
			}
		}
	}

	//#endregion

	//#region Kept in storage

	private setStatus(provider: VoltTicketProvider, change: Partial<ITrackerTriggerStatus>): void {
		if (this._store.isDisposed) {
			return;
		}
		if (this.current[provider].enabled) {
			this.statuses.set(provider, { ...this.status(provider), ...change });
		} else {
			this.statuses.delete(provider);
		}
		if (this.leads) {
			this.saveStatuses();
		}
		this._onDidChange.fire();
	}

	private saveStatuses(): void {
		const stored = [...this.statuses.values()].map(({ polling: _polling, nextPollAt: _nextPollAt, ...rest }): StoredStatus => rest);
		const text = JSON.stringify(stored);
		if (text !== this.storageService.get(STATUS_KEY, StorageScope.APPLICATION)) {
			this.storageService.store(STATUS_KEY, text, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
	}

	private loadStatuses(): void {
		this.statuses.clear();
		for (const status of this.readList<StoredStatus>(STATUS_KEY)) {
			if (this.current[status.provider]?.enabled) {
				this.statuses.set(status.provider, { ...status, polling: this.polls.has(status.provider) });
			}
		}
	}

	private readAllSeen(): Partial<Record<VoltTicketProvider, ISeen>> {
		return this.readJson(SEEN_KEY) as Partial<Record<VoltTicketProvider, ISeen>> | undefined ?? {};
	}

	private readSeen(provider: VoltTicketProvider): ISeen {
		const seen = this.readAllSeen()[provider];
		return seen && Array.isArray(seen.scopes) && Array.isArray(seen.existing) ? seen : { scopes: [], existing: [] };
	}

	private writeSeen(provider: VoltTicketProvider, seen: ISeen): void {
		this.store(SEEN_KEY, { ...this.readAllSeen(), [provider]: seen });
	}

	/** A trigger that is off forgets what it saw: turned on again, what matches by then is not news. */
	private forgetSeen(): void {
		const all = this.readAllSeen();
		const off = VOLT_TICKET_PROVIDERS.filter(provider => all[provider] && !this.current[provider].enabled);
		if (off.length) {
			for (const provider of off) {
				delete all[provider];
			}
			this.store(SEEN_KEY, all);
		}
	}

	private store(key: string, value: object): void {
		this.storageService.store(key, JSON.stringify(value), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private readJson(key: string): object | undefined {
		try {
			const value: unknown = JSON.parse(this.storageService.get(key, StorageScope.APPLICATION, 'null'));
			return value && typeof value === 'object' ? value : undefined;
		} catch {
			return undefined;
		}
	}

	private readList<T>(key: string): readonly T[] {
		const value = this.readJson(key);
		return Array.isArray(value) ? value as T[] : [];
	}

	//#endregion
}

/** Makes the service when the window has settled: triggers run whether or not anything shows them. */
export class AgentTrackerTriggerStarter implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltTrackerTriggers';

	constructor(@IAgentTrackerTriggerService _triggers: IAgentTrackerTriggerService) { }
}
