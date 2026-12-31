/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import {
	isTicketRef, IVoltTicket, IVoltTicketCredential, IVoltTicketListRequest, IVoltTicketRef, IVoltTicketRequest, IVoltTicketService, IVoltTicketSummary, ticketKey,
	VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, VoltTicketError, voltTicketErrorCode, voltTicketErrorMessage, VoltTicketProvider,
} from '../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerConnection, IVoltTrackerConnectRequest, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue,
	IVoltTrackerIssueChange, IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerOAuthRequest, IVoltTrackerOAuthStart, IVoltTrackerPage,
	IVoltTrackerWorkspace, trackerConnectionId, VOLT_TRACKER_DEFAULT_HOSTS, VOLT_TRACKER_RELATION_KINDS, VoltTrackerGroupingKind, VoltTrackerHealth, VoltTrackerRelationKind,
} from '../common/voltTrackers.js';
import { MergeTracker } from './trackers/mergeTracker.js';
import { GithubTracker } from './trackers/githubTracker.js';
import { GitlabTracker } from './trackers/gitlabTracker.js';
import { JiraTracker } from './trackers/jiraTracker.js';
import { LinearTracker } from './trackers/linearTracker.js';
import { ITrackerAdapter, ITrackerSession, trackerApiBase } from './trackers/trackerAdapter.js';
import { TrackerOAuth } from './trackers/trackerOAuth.js';
import { createTrackerSession, ITrackerRateLimitInfo, TrackerFetch } from './trackers/trackerSession.js';
import { ITrackerSecret, ITrackerSecretStore, ITrackerVaultRecord, TrackerVault } from './trackers/trackerVault.js';
import { TrelloTracker } from './trackers/trelloTracker.js';
import { SentryTracker } from './trackers/sentryTracker.js';
import { AsanaTracker } from './trackers/asanaTracker.js';
import { ClickupTracker } from './trackers/clickupTracker.js';
import { ShortcutTracker } from './trackers/shortcutTracker.js';
import { YoutrackTracker } from './trackers/youtrackTracker.js';

const CLI_TOKEN_TTL_MS = 5 * 60_000;
const DEFAULT_LIST = 30;
const INTEGRATIONS = 'Volt Settings > Integrations';

export type VoltTicketFetch = TrackerFetch;
/** The token of the `gh` or `glab` login for a host, or undefined when the CLI is not signed in there. */
export type VoltTicketCliToken = (provider: 'github' | 'gitlab', host: string) => Promise<string | undefined>;
export type VoltTrackerAdapters = Record<VoltTicketProvider, ITrackerAdapter>;

/** What is known about a connection only while Volt runs. */
interface ILiveState {
	health?: VoltTrackerHealth;
	problem?: string;
	checkedAt?: number;
	rateLimit?: ITrackerRateLimitInfo;
}

/**
 * Talks to the issue trackers from outside the window (no CORS, the computer's network) and is the
 * only place their credentials live: the vault keeps them, a session puts them on each request as
 * a header, and nothing here hands one back. The window names a connection by its id.
 */
export class VoltTicketService extends Disposable implements IVoltTicketService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections: Event<void> = this._onDidChangeConnections.event;

	protected readonly adapters: VoltTrackerAdapters;
	private readonly vault: TrackerVault;
	private readonly oauth: TrackerOAuth;
	private readonly fetchImpl: VoltTicketFetch;
	private readonly cliToken: VoltTicketCliToken;
	private readonly cliTokens = new Map<string, { readonly at: number; readonly token: Promise<string | undefined> }>();
	private readonly sessions = new Map<string, ITrackerSession>();
	private readonly live = new Map<string, ILiveState>();
	/** The `gh` login on github.com, listed without the user connecting anything. */
	private implicit: IVoltTrackerConnection | undefined;
	private implicitChecked = false;

	constructor(
		env: () => Promise<NodeJS.ProcessEnv>,
		private readonly logService: ILogService,
		secretStore: ITrackerSecretStore,
		fetchImpl?: VoltTicketFetch,
		cliToken?: VoltTicketCliToken,
		adapters?: Partial<VoltTrackerAdapters>,
	) {
		super();
		this.fetchImpl = fetchImpl ?? ((url, init) => fetch(url, init));
		this.cliToken = cliToken ?? ((provider, host) => provider === 'github' ? ghCliToken(env, host) : glabCliToken(env, host));
		this.adapters = {
			github: adapters?.github ?? new GithubTracker(),
			gitlab: adapters?.gitlab ?? new GitlabTracker(),
			linear: adapters?.linear ?? new LinearTracker(),
			jira: adapters?.jira ?? new JiraTracker(),
			trello: adapters?.trello ?? new TrelloTracker(),
			sentry: adapters?.sentry ?? new SentryTracker(),
			asana: adapters?.asana ?? new AsanaTracker(),
			clickup: adapters?.clickup ?? new ClickupTracker(),
			shortcut: adapters?.shortcut ?? new ShortcutTracker(),
			youtrack: adapters?.youtrack ?? new YoutrackTracker(),
			merge: adapters?.merge ?? new MergeTracker(),
		};
		this.vault = new TrackerVault(secretStore, logService);
		this.oauth = new TrackerOAuth(this.vault, logService, this.fetchImpl);
		this._register({ dispose: () => this.oauth.dispose() });
	}

	//#region Connections

	async connections(): Promise<readonly IVoltTrackerConnection[]> {
		const records = await this.vault.records();
		const out: IVoltTrackerConnection[] = [];
		for (const item of records) {
			out.push(await this.publish(item));
		}
		const implicit = await this.implicitConnection(records);
		if (implicit) {
			out.unshift(this.withLive(implicit));
		}
		return out;
	}

	async connect(request: IVoltTrackerConnectRequest): Promise<IVoltTrackerConnection> {
		const provider = request?.provider;
		if (!VOLT_TICKET_PROVIDERS.includes(provider)) {
			throw new VoltTicketError('failed', 'Not a tracker Volt knows.');
		}
		const label = VOLT_TICKET_PROVIDER_LABELS[provider];
		const host = cleanHost(request.host) ?? VOLT_TRACKER_DEFAULT_HOSTS[provider];
		if (!host) {
			throw new VoltTicketError('failed', `Enter your ${label} site, like ${provider === 'youtrack' ? 'acme.youtrack.cloud' : 'acme.atlassian.net'}.`);
		}
		if (!/^[\w.-]+(:\d+)?$/.test(host)) {
			throw new VoltTicketError('failed', `"${host}" is not a server name.`);
		}
		let secret: ITrackerSecret;
		if (request.auth === 'cli') {
			if (provider !== 'github' && provider !== 'gitlab') {
				throw new VoltTicketError('unsupported', `${label} has no command line login Volt can use. Connect it with a token.`);
			}
			this.cliTokens.delete(`${provider}:${host}`);
			secret = {};
		} else {
			const token = request.token?.trim();
			if (!token) {
				throw new VoltTicketError('failed', provider === 'merge' ? 'Enter your Merge API key.' : `Enter a ${provider === 'linear' ? 'personal API key' : 'token'} for ${label}.`);
			}
			const apiKey = request.apiKey?.trim();
			if (provider === 'trello' && !apiKey) {
				throw new VoltTicketError('failed', 'Trello needs its API key as well as the token.');
			}
			const accountToken = request.accountToken?.trim();
			if (provider === 'merge' && !accountToken) {
				throw new VoltTicketError('failed', 'Merge needs the linked account\'s token as well as your API key.');
			}
			const email = request.email?.trim();
			secret = {
				token,
				...(provider === 'jira' && email ? { email } : {}),
				...(provider === 'trello' && apiKey ? { apiKey } : {}),
				...(provider === 'merge' && accountToken ? { accountToken } : {}),
			};
		}
		const draft: ITrackerVaultRecord = {
			connection: { id: trackerConnectionId(provider, host), provider, host, auth: request.auth === 'cli' ? 'cli' : 'token', health: 'ok', connectedAt: Date.now() },
			secret,
		};
		// The tracker is asked who this is before anything is kept: a refused credential stores nothing.
		const account = await this.adapters[provider].account(this.buildSession(draft, undefined, false));
		// One Merge key reaches several linked accounts: each is a connection of its own, named by the account.
		if (provider === 'merge' && !/^[\w-]+$/.test(account.id)) {
			throw new VoltTicketError('failed', 'Merge answered a linked account Volt cannot name.');
		}
		const id = trackerConnectionId(provider, host, account.id);
		const stored: ITrackerVaultRecord = { ...draft, connection: { ...draft.connection, id, account, checkedAt: Date.now() } };
		await this.vault.put(stored);
		this.forget(id);
		this._onDidChangeConnections.fire();
		return this.publish(stored);
	}

	async disconnect(connectionId: string): Promise<void> {
		const stored = await this.vault.record(connectionId);
		if (stored) {
			await this.vault.remove(connectionId);
		}
		if (connectionId === IMPLICIT_ID) {
			// Without this the `gh` login would list it again at once.
			await this.vault.setHidden(connectionId, true);
			this.implicit = undefined;
		} else if (!stored) {
			return;
		}
		this.forget(connectionId);
		this._onDidChangeConnections.fire();
	}

	async check(connectionId: string): Promise<IVoltTrackerConnection> {
		const stored = await this.resolve(connectionId);
		const adapter = this.adapters[stored.connection.provider];
		let account: IVoltTrackerAccount | undefined;
		let health: VoltTrackerHealth = 'ok';
		let problem: string | undefined;
		try {
			account = await adapter.account(this.session(stored));
		} catch (err) {
			health = healthOf(err) ?? 'error';
			problem = voltTicketErrorMessage(err);
		}
		const checkedAt = Date.now();
		const next = (connection: IVoltTrackerConnection): IVoltTrackerConnection => {
			const { problem: _, ...rest } = connection;
			return { ...rest, ...(account ? { account } : {}), health, ...(problem ? { problem } : {}), checkedAt };
		};
		this.live.set(connectionId, { ...this.live.get(connectionId), health, problem, checkedAt });
		if (this.implicit?.id === connectionId && !(await this.vault.record(connectionId))) {
			this.implicit = next(this.implicit);
		} else {
			await this.vault.update(connectionId, next).catch(() => undefined);
		}
		this._onDidChangeConnections.fire();
		return this.publish({ ...stored, connection: next(stored.connection) });
	}

	async startOAuth(request: IVoltTrackerOAuthRequest): Promise<IVoltTrackerOAuthStart> {
		if (!VOLT_TICKET_PROVIDERS.includes(request?.provider)) {
			throw new VoltTicketError('failed', 'Not a tracker Volt knows.');
		}
		return this.oauth.start({ ...request, ...(cleanHost(request.host) ? { host: cleanHost(request.host)! } : {}) });
	}

	async finishOAuth(state: string): Promise<IVoltTrackerConnection> {
		const result = await this.oauth.finish(state);
		const secret: ITrackerSecret = { oauth: { grantId: result.grantId } };
		const targets = result.provider === 'jira'
			? result.sites.map(site => ({ host: site.host, apiBase: site.apiBase as string | undefined }))
			: [{ host: result.host, apiBase: undefined }];
		const made: ITrackerVaultRecord[] = [];
		let failure: unknown;
		for (const target of targets) {
			const id = trackerConnectionId(result.provider, target.host);
			const draft: ITrackerVaultRecord = {
				connection: { id, provider: result.provider, host: target.host, auth: 'oauth', health: 'ok', connectedAt: Date.now() },
				secret,
				...(target.apiBase ? { apiBase: target.apiBase } : {}),
			};
			try {
				const account = await this.adapters[result.provider].account(this.buildSession(draft, undefined, false));
				const stored = { ...draft, connection: { ...draft.connection, account, checkedAt: Date.now() } };
				await this.vault.put(stored);
				this.forget(id);
				made.push(stored);
			} catch (err) {
				failure = err;
			}
		}
		if (!made.length) {
			await this.vault.removeGrant(result.grantId).catch(() => undefined);
			throw failure ?? new VoltTicketError('failed', `${VOLT_TICKET_PROVIDER_LABELS[result.provider]} could not be connected.`);
		}
		this._onDidChangeConnections.fire();
		return this.publish(made[0]);
	}

	cancelOAuth(state: string): Promise<void> {
		return this.oauth.cancel(state);
	}

	async adoptCredentials(credentials: readonly IVoltTicketCredential[]): Promise<void> {
		const given: readonly IVoltTicketCredential[] = Array.isArray(credentials) ? credentials : [];
		for (const credential of given) {
			const provider = credential?.provider;
			if (provider !== 'linear' && provider !== 'jira' && provider !== 'trello' || !credential.token) {
				continue;
			}
			const host = cleanHost(credential.host) ?? VOLT_TRACKER_DEFAULT_HOSTS[provider];
			if (!host) {
				continue;
			}
			try {
				if (await this.vault.record(trackerConnectionId(provider, host))) {
					continue;
				}
				await this.connect({
					provider, auth: 'token', host, token: credential.token,
					...(credential.email ? { email: credential.email } : {}),
					...(credential.apiKey ? { apiKey: credential.apiKey } : {}),
				});
			} catch (err) {
				// Only the tracker's name and the kind of failure: the credential is in the error's neighborhood.
				this.logService.warn(`[volt-tickets] could not adopt the stored ${provider} login (${voltTicketErrorCode(err)})`);
			}
		}
	}

	//#endregion

	//#region The trackers

	async workspaces(connectionId: string): Promise<readonly IVoltTrackerWorkspace[]> {
		return this.call(await this.resolve(connectionId), (adapter, session) => adapter.workspaces(session));
	}

	async containers(connectionId: string, workspaceId?: string, cursor?: string): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		return this.call(await this.resolve(connectionId), (adapter, session) => adapter.containers(session, workspaceId, cursor));
	}

	async groupings(connectionId: string, containerId: string, kind: VoltTrackerGroupingKind): Promise<readonly IVoltTrackerGrouping[]> {
		return this.call(await this.resolve(connectionId), (adapter, session) => adapter.groupings(session, containerId, kind));
	}

	async containerMeta(connectionId: string, containerId: string): Promise<IVoltTrackerContainerMeta> {
		return this.call(await this.resolve(connectionId), (adapter, session) => adapter.containerMeta(session, containerId));
	}

	async issues(query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		// A public GitHub repository's issues read without any login.
		const stored = await this.resolve(query?.connectionId, !!query?.containerId);
		return this.call(stored, (adapter, session) => adapter.issues(session, query));
	}

	async issue(ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		return this.call(await this.resolveRef(ref, true), (adapter, session) => adapter.issue(session, ref));
	}

	async updateIssue(ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		return this.call(await this.resolveRef(ref), (adapter, session) => adapter.updateIssue(session, ref, change));
	}

	async addComment(ref: IVoltTicketRef, body: string): Promise<void> {
		if (typeof body !== 'string' || !body.trim()) {
			throw new VoltTicketError('failed', 'A comment needs some text.');
		}
		return this.call(await this.resolveRef(ref), (adapter, session) => adapter.addComment(session, ref, body));
	}

	async linkPullRequest(ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		if (!/^https:\/\/\S+$/i.test(pullRequest?.url ?? '')) {
			throw new VoltTicketError('failed', 'Not a pull request URL.');
		}
		return this.call(await this.resolveRef(ref), (adapter, session) => adapter.linkPullRequest(session, ref, pullRequest));
	}

	async createIssue(connectionId: string, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (!draft?.title?.trim()) {
			throw new VoltTicketError('failed', 'An issue needs a title.');
		}
		return this.call(await this.resolve(connectionId), (adapter, session) => adapter.createIssue(session, containerId, draft));
	}

	async deleteIssue(ref: IVoltTicketRef): Promise<void> {
		return this.call(await this.resolveRef(ref), (adapter, session) => adapter.deleteIssue(session, ref));
	}

	async linkIssues(ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		if (!VOLT_TRACKER_RELATION_KINDS.includes(kind)) {
			throw new VoltTicketError('failed', 'Not a relation between issues: use blocks, blockedBy, relates or duplicates.');
		}
		const stored = await this.resolveRef(ref);
		if (!isTicketRef(target)) {
			throw new VoltTicketError('failed', 'Not a ticket reference.');
		}
		if (target.provider !== ref.provider || trackerConnectionId(target.provider, target.host, target.scope) !== trackerConnectionId(ref.provider, ref.host, ref.scope)) {
			throw new VoltTicketError('unsupported', `Both issues must be in the same ${VOLT_TICKET_PROVIDER_LABELS[ref.provider]} connection to be related.`);
		}
		if (ticketKey(target) === ticketKey(ref)) {
			throw new VoltTicketError('failed', 'An issue cannot be related to itself.');
		}
		return this.call(stored, (adapter, session) => adapter.linkIssues(session, ref, target, kind));
	}

	read(request: IVoltTicketRequest): Promise<IVoltTicket> {
		return this.issue(request?.ref);
	}

	async list(request: IVoltTicketListRequest): Promise<IVoltTicketSummary[]> {
		const provider = request?.provider;
		if (!VOLT_TICKET_PROVIDERS.includes(provider)) {
			throw new VoltTicketError('failed', 'Not a tracker Volt knows.');
		}
		const limit = Math.max(1, Math.min(100, request.limit ?? DEFAULT_LIST));
		let host = cleanHost(request.host) ?? VOLT_TRACKER_DEFAULT_HOSTS[provider];
		if (!host) {
			// Jira with no site named: the first site connected.
			host = (await this.vault.records()).find(item => item.connection.provider === provider)?.connection.host;
			if (!host) {
				throw notConnected(provider);
			}
		}
		// Merge has a connection per linked account: `scope` names one, else the first on the host.
		const connectionId = provider === 'merge'
			? (await this.vault.records()).find(item => item.connection.provider === provider && item.connection.host === host && (!request.scope || item.connection.id === trackerConnectionId(provider, host!, request.scope)))?.connection.id ?? trackerConnectionId(provider, host, request.scope)
			: trackerConnectionId(provider, host);
		const inRepository = (provider === 'github' || provider === 'gitlab') && !!request.scope;
		const page = await this.issues(inRepository
			? { connectionId, containerId: request.scope!, states: ['open', 'started'], sort: 'updated', limit }
			: { connectionId, assignee: 'me', states: ['open', 'started'], sort: 'updated', limit });
		return page.items.slice(0, limit);
	}

	//#endregion

	//#region Sessions and credentials

	/** Runs one adapter call and keeps the connection's health in step with how it went. */
	private async call<T>(stored: ITrackerVaultRecord, work: (adapter: ITrackerAdapter, session: ITrackerSession) => Promise<T>): Promise<T> {
		const id = stored.connection.id;
		try {
			const result = await work(this.adapters[stored.connection.provider], this.session(stored));
			const health = this.live.get(id)?.health ?? stored.connection.health;
			// The tracker answered with this credential: whatever was wrong before is over.
			if (health !== 'ok') {
				this.setHealth(id, 'ok', undefined);
			}
			return result;
		} catch (err) {
			const health = healthOf(err);
			if (health) {
				this.setHealth(id, health, voltTicketErrorMessage(err));
			}
			throw err;
		}
	}

	/** Records a connection's health for this run; tells the window only when it really changed. */
	private setHealth(connectionId: string, health: VoltTrackerHealth, problem: string | undefined): void {
		if (connectionId.startsWith(ANONYMOUS)) {
			return;
		}
		const state = this.live.get(connectionId);
		if (state?.health === health) {
			// The same trouble again: the first sentence about it stands, and the window is not told twice.
			return;
		}
		this.live.set(connectionId, { ...state, health, problem, checkedAt: Date.now() });
		this._onDidChangeConnections.fire();
	}

	private forget(connectionId: string): void {
		this.sessions.delete(connectionId);
		this.live.delete(connectionId);
	}

	private session(stored: ITrackerVaultRecord): ITrackerSession {
		const id = stored.connection.id;
		let session = this.sessions.get(id);
		if (!session) {
			session = this.buildSession(stored, () => this.implicit?.id === id ? this.implicit.account ?? stored.connection.account : stored.connection.account, true);
			this.sessions.set(id, session);
		}
		return session;
	}

	private buildSession(stored: ITrackerVaultRecord, account: (() => IVoltTrackerAccount | undefined) | undefined, tracked: boolean): ITrackerSession {
		const { id, provider, host } = stored.connection;
		const label = VOLT_TICKET_PROVIDER_LABELS[provider];
		return createTrackerSession({
			connectionId: id.startsWith(ANONYMOUS) ? id.slice(ANONYMOUS.length) : id,
			provider,
			host,
			apiBase: stored.apiBase ?? trackerApiBase(provider, host),
			authorize: () => this.authorize(stored),
			logService: this.logService,
			fetch: this.fetchImpl,
			...(account ? { account } : {}),
			...(tracked ? {
				onRateLimit: (info: ITrackerRateLimitInfo) => { this.live.set(id, { ...this.live.get(id), rateLimit: info }); },
				onAuthFailure: () => this.setHealth(id, 'expired', `${label} refused the credentials. Connect it again.`),
			} : {}),
		});
	}

	/** The connection's credential as request headers. The only place a token is read. */
	private async authorize(stored: ITrackerVaultRecord): Promise<Record<string, string>> {
		const { provider, host, auth, id } = stored.connection;
		const label = VOLT_TICKET_PROVIDER_LABELS[provider];
		const github = { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
		if (id.startsWith(ANONYMOUS)) {
			return github;
		}
		let token: string | undefined;
		if (auth === 'cli') {
			token = await this.cachedCliToken(provider as 'github' | 'gitlab', host);
			if (!token) {
				throw new VoltTicketError('auth', provider === 'github'
					? `The GitHub CLI is not signed in to ${host}. Run \`gh auth login --hostname ${host}\` in a terminal, or connect with a token in ${INTEGRATIONS}.`
					: `The GitLab CLI is not signed in to ${host}. Run \`glab auth login --hostname ${host}\` in a terminal, or connect with a token in ${INTEGRATIONS}.`);
			}
		} else if (auth === 'oauth') {
			token = stored.secret.oauth ? await this.oauth.accessToken(stored.secret.oauth.grantId) : undefined;
		} else {
			token = stored.secret.token;
		}
		if (!token) {
			throw notConnected(provider);
		}
		switch (provider) {
			case 'github': return { ...github, 'Authorization': `Bearer ${token}` };
			// A personal access token has its own header; the tokens of `glab` and of a browser sign-in may be OAuth tokens, which only the bearer form takes.
			case 'gitlab': return auth === 'token' ? { 'PRIVATE-TOKEN': token } : { 'Authorization': `Bearer ${token}` };
			// A personal API key goes as it is; an OAuth token as a bearer token.
			case 'linear': return { 'Authorization': auth === 'oauth' ? `Bearer ${token}` : token };
			case 'jira': return {
				'Authorization': stored.secret.email
					? `Basic ${Buffer.from(`${stored.secret.email}:${token}`).toString('base64')}`
					: `Bearer ${token}`,
			};
			case 'trello': {
				if (!stored.secret.apiKey) {
					throw new VoltTicketError('auth', `${label} needs its API key. Connect it again in ${INTEGRATIONS}.`);
				}
				return { 'Authorization': `OAuth oauth_consumer_key="${stored.secret.apiKey}", oauth_token="${token}"` };
			}
			case 'sentry':
			case 'asana':
			case 'youtrack': return { 'Authorization': `Bearer ${token}` };
			// ClickUp takes a personal token as it is, Shortcut in a header of its own.
			case 'clickup': return { 'Authorization': token };
			case 'shortcut': return { 'Shortcut-Token': token };
			case 'merge': {
				if (!stored.secret.accountToken) {
					throw new VoltTicketError('auth', `${label} needs the linked account's token. Connect it again in ${INTEGRATIONS}.`);
				}
				return { 'Authorization': `Bearer ${token}`, 'X-Account-Token': stored.secret.accountToken };
			}
		}
	}

	private cachedCliToken(provider: 'github' | 'gitlab', host: string): Promise<string | undefined> {
		const key = `${provider}:${host}`;
		const now = Date.now();
		let cached = this.cliTokens.get(key);
		if (!cached || now - cached.at > CLI_TOKEN_TTL_MS) {
			cached = { at: now, token: this.cliToken(provider, host).catch(() => undefined) };
			this.cliTokens.set(key, cached);
		}
		return cached.token;
	}

	/** The `gh` login on github.com as a connection, unless the user made or removed one for it. */
	private async implicitConnection(records: readonly ITrackerVaultRecord[]): Promise<IVoltTrackerConnection | undefined> {
		if (records.some(item => item.connection.id === IMPLICIT_ID) || await this.vault.isHidden(IMPLICIT_ID)) {
			return undefined;
		}
		if (!(await this.cachedCliToken('github', 'github.com'))) {
			this.implicit = undefined;
			return undefined;
		}
		this.implicit ??= { id: IMPLICIT_ID, provider: 'github', host: 'github.com', auth: 'cli', health: 'unknown', connectedAt: Date.now() };
		if (!this.implicitChecked) {
			// Whose login it is, asked once in the background: the list does not wait for the network.
			this.implicitChecked = true;
			this.check(IMPLICIT_ID).catch(() => undefined);
		}
		return this.implicit;
	}

	private async resolve(connectionId: string, anonymousOk = false): Promise<ITrackerVaultRecord> {
		const at = typeof connectionId === 'string' ? connectionId.indexOf(':') : -1;
		const provider = (at > 0 ? connectionId.slice(0, at) : '') as VoltTicketProvider;
		if (!VOLT_TICKET_PROVIDERS.includes(provider)) {
			throw new VoltTicketError('failed', 'Not a tracker connection.');
		}
		const records = await this.vault.records();
		const stored = records.find(item => item.connection.id === connectionId);
		if (stored) {
			return stored;
		}
		const implicit = connectionId === IMPLICIT_ID ? await this.implicitConnection(records) : undefined;
		if (implicit) {
			return { connection: implicit, secret: {} };
		}
		const host = connectionId.slice(at + 1);
		if (anonymousOk && provider === 'github' && /^[\w.-]+$/.test(host)) {
			return { connection: { id: `${ANONYMOUS}${connectionId}`, provider, host, auth: 'cli', health: 'ok', connectedAt: 0 }, secret: {} };
		}
		throw notConnected(provider);
	}

	private resolveRef(ref: IVoltTicketRef, anonymousOk = false): Promise<ITrackerVaultRecord> {
		if (!isTicketRef(ref)) {
			throw new VoltTicketError('failed', 'Not a ticket reference.');
		}
		return this.resolve(trackerConnectionId(ref.provider, ref.host, ref.scope), anonymousOk);
	}

	/** The connection as the window may see it: no secret, with this run's health and rate limit. */
	private async publish(stored: ITrackerVaultRecord): Promise<IVoltTrackerConnection> {
		const grant = stored.secret.oauth ? await this.vault.grant(stored.secret.oauth.grantId) : undefined;
		const c = stored.connection;
		return this.withLive({
			id: c.id, provider: c.provider, host: c.host, auth: c.auth, health: c.health, connectedAt: c.connectedAt,
			...(c.account ? { account: c.account } : {}),
			...(c.problem ? { problem: c.problem } : {}),
			...(c.checkedAt !== undefined ? { checkedAt: c.checkedAt } : {}),
			...(grant?.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
		});
	}

	private withLive(connection: IVoltTrackerConnection): IVoltTrackerConnection {
		const state = this.live.get(connection.id);
		if (!state) {
			return connection;
		}
		const { problem: _, ...rest } = connection;
		const health = state.health ?? connection.health;
		const problem = state.health ? state.problem : connection.problem;
		return {
			...rest,
			health,
			...(problem && health !== 'ok' ? { problem } : {}),
			...(state.checkedAt !== undefined ? { checkedAt: state.checkedAt } : {}),
			...(state.rateLimit ? { rateLimit: state.rateLimit } : {}),
		};
	}

	//#endregion
}

const IMPLICIT_ID = trackerConnectionId('github', 'github.com');
/** Marks the stand-in connection for reading a public GitHub repository with no login. */
const ANONYMOUS = 'anonymous:';

function notConnected(provider: VoltTicketProvider): VoltTicketError {
	return new VoltTicketError('auth', `Connect ${VOLT_TICKET_PROVIDER_LABELS[provider]} first, in ${INTEGRATIONS}.`);
}

function healthOf(err: unknown): VoltTrackerHealth | undefined {
	switch (voltTicketErrorCode(err)) {
		case 'auth': return 'expired';
		case 'rateLimit': return 'rateLimited';
		case 'network': return 'unreachable';
		default: return undefined;
	}
}

/** `https://Acme.atlassian.net/` as `acme.atlassian.net`. */
function cleanHost(value: string | undefined): string | undefined {
	const host = (value ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
	return host || undefined;
}

function run(env: () => Promise<NodeJS.ProcessEnv>, command: string, args: string[]): Promise<string | undefined> {
	return env().then(resolved => new Promise<string | undefined>(resolve => {
		execFile(command, args, { env: resolved, timeout: 10_000, windowsHide: true }, (err, stdout) => {
			resolve(err ? undefined : String(stdout).trim() || undefined);
		});
	}));
}

/** `gh auth token` for the host, with the user's shell environment (GH_TOKEN there wins, as it does for gh). */
async function ghCliToken(env: () => Promise<NodeJS.ProcessEnv>, host: string): Promise<string | undefined> {
	return /^[\w.-]+$/.test(host) ? run(env, 'gh', ['auth', 'token', '--hostname', host]) : undefined;
}

/** The `glab` login's token: newer versions print it with `auth token`, older ones keep it in the config. */
async function glabCliToken(env: () => Promise<NodeJS.ProcessEnv>, host: string): Promise<string | undefined> {
	if (!/^[\w.-]+$/.test(host)) {
		return undefined;
	}
	return await run(env, 'glab', ['auth', 'token', '--hostname', host]) ?? run(env, 'glab', ['config', 'get', 'token', '--host', host]);
}
