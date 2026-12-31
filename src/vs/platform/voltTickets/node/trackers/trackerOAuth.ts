/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes } from 'crypto';
import * as http from 'http';
import { AddressInfo } from 'net';
import { ILogService } from '../../../log/common/log.js';
import { VOLT_TICKET_PROVIDER_LABELS, VoltTicketError, VoltTicketProvider } from '../../common/voltTickets.js';
import { IVoltTrackerOAuthRequest, IVoltTrackerOAuthStart, VOLT_TRACKER_DEFAULT_HOSTS } from '../../common/voltTrackers.js';
import { list, record, text } from './trackerAdapter.js';
import { TrackerFetch } from './trackerSession.js';
import { ITrackerOAuthGrant, TrackerVault } from './trackerVault.js';

/**
 * The port the sign-in's redirect listens on first, so an app can be registered with one exact
 * redirect URL (`http://127.0.0.1:47823/callback`); Atlassian and GitLab accept nothing but an
 * exact match. Another free port is taken when this one is busy.
 */
export const TRACKER_OAUTH_PORT = 47823;
export const TRACKER_OAUTH_PATH = '/callback';
export const TRACKER_OAUTH_TIMEOUT_MS = 5 * 60_000;
/** A token this close to its end is renewed before it is used. */
const REFRESH_AHEAD_MS = 60_000;
const HTTP_TIMEOUT_MS = 20_000;

interface IOAuthProviderConfig {
	readonly authorizeUrl: string;
	readonly tokenUrl: string;
	readonly scope: string;
	readonly pkce: boolean;
	/** How the token endpoint takes its parameters. */
	readonly body: 'form' | 'json';
	readonly needsSecret: boolean;
	readonly extra?: Readonly<Record<string, string>>;
}

function providerConfig(provider: VoltTicketProvider, host: string): IOAuthProviderConfig {
	switch (provider) {
		case 'linear':
			return { authorizeUrl: 'https://linear.app/oauth/authorize', tokenUrl: 'https://api.linear.app/oauth/token', scope: 'read,write', pkce: true, body: 'form', needsSecret: false };
		case 'gitlab':
			return { authorizeUrl: `https://${host}/oauth/authorize`, tokenUrl: `https://${host}/oauth/token`, scope: 'api', pkce: true, body: 'form', needsSecret: false };
		case 'jira':
			return {
				authorizeUrl: 'https://auth.atlassian.com/authorize', tokenUrl: 'https://auth.atlassian.com/oauth/token',
				scope: 'read:jira-work write:jira-work read:jira-user offline_access', pkce: false, body: 'json', needsSecret: true,
				extra: { audience: 'api.atlassian.com', prompt: 'consent' },
			};
		case 'github':
			throw new VoltTicketError('unsupported', 'GitHub Issues has no browser sign-in in Volt. Use the GitHub CLI login (`gh auth login`) or a personal access token.');
		case 'trello':
			throw new VoltTicketError('unsupported', 'Trello has no browser sign-in in Volt. Connect it with an API key and a token.');
		case 'merge':
			throw new VoltTicketError('unsupported', 'Merge has no browser sign-in in Volt. Connect it with your Merge API key and a linked account\'s token.');
		case 'sentry':
		case 'asana':
		case 'clickup':
		case 'shortcut':
		case 'youtrack':
			throw new VoltTicketError('unsupported', `${VOLT_TICKET_PROVIDER_LABELS[provider]} has no browser sign-in in Volt. Connect it with a token.`);
	}
}

/** A Jira site an Atlassian grant reaches. */
export interface ITrackerOAuthSite {
	readonly cloudId: string;
	readonly host: string;
	readonly name: string;
	readonly apiBase: string;
}

export interface ITrackerOAuthResult {
	readonly provider: VoltTicketProvider;
	readonly host: string;
	/** Where the grant is kept in the vault. */
	readonly grantId: string;
	/** Jira only: one connection is made per site. */
	readonly sites: readonly ITrackerOAuthSite[];
}

interface IPending {
	readonly server: http.Server;
	readonly timer: ReturnType<typeof setTimeout>;
	readonly result: Promise<ITrackerOAuthResult>;
	readonly reject: (err: Error) => void;
}

const DONE_PAGE = (title: string, line: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Volt</title><style>body{font:14px system-ui,sans-serif;margin:18vh auto;max-width:28em;padding:0 1.5em;color:#1f1f1f;background:#fff}@media(prefers-color-scheme:dark){body{color:#ccc;background:#1f1f1f}}h1{font-size:16px;font-weight:600;margin:0 0 .5em}p{margin:0}</style></head><body><h1>${title}</h1><p>${line}</p></body></html>`;

/**
 * Browser sign-in: the authorization-code flow with PKCE (S256) and a redirect to a server on
 * this computer's loopback address. Also renews the tokens it got, keeping each new refresh token
 * (the trackers rotate them: an old one stops working once used).
 */
export class TrackerOAuth {

	private readonly pending = new Map<string, IPending>();
	private readonly refreshing = new Map<string, Promise<string>>();

	constructor(
		private readonly vault: TrackerVault,
		private readonly logService: ILogService,
		private readonly fetchImpl: TrackerFetch = (url, init) => fetch(url, init),
		private readonly now: () => number = () => Date.now(),
	) { }

	async start(request: IVoltTrackerOAuthRequest): Promise<IVoltTrackerOAuthStart> {
		const label = VOLT_TICKET_PROVIDER_LABELS[request.provider];
		const host = (request.host ?? VOLT_TRACKER_DEFAULT_HOSTS[request.provider] ?? 'atlassian.com').toLowerCase();
		const config = providerConfig(request.provider, host);
		if (!/^[\w.-]+(:\d+)?$/.test(host)) {
			throw new VoltTicketError('failed', `"${host}" is not a server name.`);
		}
		if (!request.clientId?.trim()) {
			throw new VoltTicketError('failed', `Signing in to ${label} through the browser needs the client ID of an OAuth app registered with it.`);
		}
		if (config.needsSecret && !request.clientSecret) {
			throw new VoltTicketError('failed', `${label} needs the client secret of the OAuth app as well as its client ID.`);
		}

		const state = randomBytes(24).toString('base64url');
		const verifier = randomBytes(48).toString('base64url');
		const server = http.createServer();
		const port = await listen(server);
		const redirectUri = `http://127.0.0.1:${port}${TRACKER_OAUTH_PATH}`;

		let settle!: { resolve: (result: ITrackerOAuthResult) => void; reject: (err: Error) => void };
		const result = new Promise<ITrackerOAuthResult>((resolve, reject) => { settle = { resolve, reject }; });
		// Nothing may be waiting yet when the sign-in fails: finishOAuth reads the rejection later.
		result.catch(() => undefined);
		const close = () => {
			clearTimeout(timer);
			server.close();
			server.closeAllConnections?.();
		};
		const timer = setTimeout(() => {
			close();
			settle.reject(new VoltTicketError('failed', `The sign-in to ${label} was not finished in time. Start it again.`));
		}, TRACKER_OAUTH_TIMEOUT_MS);
		this.pending.set(state, { server, timer, result, reject: err => { close(); settle.reject(err); } });

		let used = false;
		server.on('request', (req, res) => {
			const url = new URL(req.url ?? '/', redirectUri);
			const page = (status: number, title: string, line: string) => {
				res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'close' });
				res.end(DONE_PAGE(title, line));
			};
			if (req.method !== 'GET' || url.pathname !== TRACKER_OAUTH_PATH) {
				res.writeHead(404, { 'Connection': 'close' }).end();
				return;
			}
			if (used || url.searchParams.get('state') !== state) {
				page(400, 'This sign-in link is not valid', 'Start the sign-in again from Volt.');
				return;
			}
			used = true;
			const code = url.searchParams.get('code');
			if (!code) {
				page(400, 'The sign-in was not completed', 'You can close this tab and return to Volt.');
				close();
				const denied = url.searchParams.get('error') === 'access_denied';
				settle.reject(new VoltTicketError(denied ? 'auth' : 'failed', denied ? `${label} was not connected: the request was declined.` : `${label} did not complete the sign-in. Start it again.`));
				return;
			}
			// The page answers once the code is a token, so it does not say "connected" for a sign-in the tracker then refuses.
			this.exchange(request, host, config, { code, verifier, redirectUri }).then(result => {
				page(200, `Signed in to ${label}`, 'You can close this tab and return to Volt.');
				close();
				settle.resolve(result);
			}, err => {
				page(400, 'The sign-in was not completed', 'Return to Volt to see what went wrong.');
				close();
				settle.reject(err);
			});
		});

		const params = new URLSearchParams({
			...config.extra,
			client_id: request.clientId.trim(),
			redirect_uri: redirectUri,
			response_type: 'code',
			scope: config.scope,
			state,
			...(config.pkce ? { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' } : {}),
		});
		return { state, url: `${config.authorizeUrl}?${params.toString()}` };
	}

	/** Resolves once the tracker called back and the code became a grant in the vault. */
	async finish(state: string): Promise<ITrackerOAuthResult> {
		const pending = this.pending.get(state);
		if (!pending) {
			throw new VoltTicketError('failed', 'There is no sign-in under way. Start it again.');
		}
		try {
			return await pending.result;
		} finally {
			this.pending.delete(state);
		}
	}

	async cancel(state: string): Promise<void> {
		const pending = this.pending.get(state);
		if (pending) {
			this.pending.delete(state);
			pending.reject(new VoltTicketError('failed', 'The sign-in was canceled.'));
		}
	}

	dispose(): void {
		for (const state of [...this.pending.keys()]) {
			void this.cancel(state);
		}
	}

	/** The grant's access token, renewed first when it is at its end. One renewal runs per grant at a time. */
	async accessToken(grantId: string): Promise<string> {
		const running = this.refreshing.get(grantId);
		if (running) {
			return running;
		}
		const grant = await this.vault.grant(grantId);
		if (!grant) {
			throw new VoltTicketError('auth', 'The sign-in is gone. Connect the tracker again in Volt Settings > Integrations.');
		}
		if (grant.expiresAt === undefined || grant.expiresAt - this.now() > REFRESH_AHEAD_MS) {
			return grant.accessToken;
		}
		if (!grant.refreshToken) {
			throw new VoltTicketError('auth', `The sign-in to ${VOLT_TICKET_PROVIDER_LABELS[grant.provider]} has expired. Connect it again in Volt Settings > Integrations.`);
		}
		const renewal = this.refresh(grantId, grant).finally(() => this.refreshing.delete(grantId));
		this.refreshing.set(grantId, renewal);
		return renewal;
	}

	private async refresh(grantId: string, grant: ITrackerOAuthGrant): Promise<string> {
		const config = providerConfig(grant.provider, 'unused');
		const answer = await this.token(grant.provider, grant.tokenUrl, config.body, {
			grant_type: 'refresh_token',
			refresh_token: grant.refreshToken!,
			client_id: grant.clientId,
			...(grant.clientSecret ? { client_secret: grant.clientSecret } : {}),
		});
		// The tracker rotates the refresh token: the new one replaces the old at once.
		await this.vault.putGrant(grantId, {
			...grant,
			accessToken: answer.accessToken,
			...(answer.refreshToken ? { refreshToken: answer.refreshToken } : {}),
			...(answer.expiresAt !== undefined ? { expiresAt: answer.expiresAt } : {}),
		});
		return answer.accessToken;
	}

	private async exchange(request: IVoltTrackerOAuthRequest, host: string, config: IOAuthProviderConfig, callback: { code: string; verifier: string; redirectUri: string }): Promise<ITrackerOAuthResult> {
		const clientId = request.clientId.trim();
		const answer = await this.token(request.provider, config.tokenUrl, config.body, {
			grant_type: 'authorization_code',
			code: callback.code,
			redirect_uri: callback.redirectUri,
			client_id: clientId,
			...(request.clientSecret ? { client_secret: request.clientSecret } : {}),
			...(config.pkce ? { code_verifier: callback.verifier } : {}),
		});
		const sites = request.provider === 'jira' ? await this.jiraSites(answer.accessToken) : [];
		const grantId = randomBytes(12).toString('base64url');
		await this.vault.putGrant(grantId, {
			provider: request.provider,
			clientId,
			...(request.clientSecret ? { clientSecret: request.clientSecret } : {}),
			accessToken: answer.accessToken,
			...(answer.refreshToken ? { refreshToken: answer.refreshToken } : {}),
			...(answer.expiresAt !== undefined ? { expiresAt: answer.expiresAt } : {}),
			tokenUrl: config.tokenUrl,
		});
		return { provider: request.provider, host, grantId, sites };
	}

	private async token(provider: VoltTicketProvider, url: string, body: 'form' | 'json', params: Record<string, string>): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: number }> {
		const label = VOLT_TICKET_PROVIDER_LABELS[provider];
		let response: Response;
		try {
			response = await this.fetchImpl(url, {
				method: 'POST',
				headers: { 'Accept': 'application/json', 'User-Agent': 'Volt', 'Content-Type': body === 'json' ? 'application/json' : 'application/x-www-form-urlencoded' },
				body: body === 'json' ? JSON.stringify(params) : new URLSearchParams(params).toString(),
				signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
			});
		} catch {
			throw new VoltTicketError('network', `${label} could not be reached to sign in. Check the connection and try again.`);
		}
		const json = record(await response.json().catch(() => undefined));
		const accessToken = text(json.access_token);
		if (!response.ok || !accessToken) {
			// The answer is not logged or shown: only its error code, which names no secret.
			const code = text(json.error).replace(/[^\w.-]/g, '').slice(0, 60);
			this.logService.warn(`[volt-tickets] ${label} refused a token request (${response.status}${code ? `, ${code}` : ''})`);
			throw new VoltTicketError('auth', code === 'invalid_grant' || params.grant_type === 'refresh_token'
				? `The sign-in to ${label} has expired. Connect it again in Volt Settings > Integrations.`
				: `${label} refused the sign-in${code ? ` (${code})` : ''}. Check the OAuth app's client ID${params.client_secret ? ', secret' : ''} and redirect URL.`);
		}
		const refreshToken = text(json.refresh_token);
		const expiresIn = Number(json.expires_in);
		return {
			accessToken,
			...(refreshToken ? { refreshToken } : {}),
			...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresAt: this.now() + expiresIn * 1000 } : {}),
		};
	}

	private async jiraSites(accessToken: string): Promise<ITrackerOAuthSite[]> {
		let response: Response;
		try {
			response = await this.fetchImpl('https://api.atlassian.com/oauth/token/accessible-resources', {
				headers: { 'Accept': 'application/json', 'User-Agent': 'Volt', 'Authorization': `Bearer ${accessToken}` },
				signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
			});
		} catch {
			throw new VoltTicketError('network', 'Jira could not be reached to list your sites. Check the connection and try again.');
		}
		if (!response.ok) {
			throw new VoltTicketError('auth', `Jira would not list the sites this sign-in reaches (it answered ${response.status}).`);
		}
		const sites: ITrackerOAuthSite[] = [];
		for (const item of list(await response.json().catch(() => undefined))) {
			const site = record(item);
			const cloudId = text(site.id);
			let host = '';
			try {
				host = new URL(text(site.url)).hostname.toLowerCase();
			} catch {
				// A resource without a site URL is not a Jira site.
			}
			if (cloudId && host && /^[\w-]+$/.test(cloudId)) {
				sites.push({ cloudId, host, name: text(site.name) || host, apiBase: `https://api.atlassian.com/ex/jira/${cloudId}` });
			}
		}
		if (!sites.length) {
			throw new VoltTicketError('notFound', 'The sign-in reaches no Jira site. Pick a site on the consent page, or ask its admin for access.');
		}
		return sites;
	}
}

/** Listens on the loopback address only: the well-known port, or any free one when it is taken. */
function listen(server: http.Server): Promise<number> {
	const attempt = (port: number) => new Promise<number>((resolve, reject) => {
		const failed = (err: Error) => reject(err);
		server.once('error', failed);
		server.listen(port, '127.0.0.1', () => {
			server.removeListener('error', failed);
			resolve((server.address() as AddressInfo).port);
		});
	});
	return attempt(TRACKER_OAUTH_PORT).catch(() => attempt(0)).catch(() => {
		throw new VoltTicketError('failed', 'Volt could not open a local port for the sign-in.');
	});
}
