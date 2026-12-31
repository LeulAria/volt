/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { VOLT_TICKET_PROVIDER_LABELS, VoltTicketProvider, youtrackBasePath } from '../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, IVoltTrackerConnectRequest, VOLT_TRACKER_DEFAULT_HOSTS, VOLT_TRACKER_SHAPES } from '../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * What connecting a tracker asks for, as data: the ways to sign in, the boxes to fill, the page
 * where each value is made, and the request the filled boxes become. The dialog draws this and
 * knows nothing about any one tracker; the rules here are pure, so they are tested without a window.
 */

//#region Names

/** How a tracker signs in, in a few words: shown beside a tracker that is not connected. */
export function trackerSignInHint(provider: VoltTicketProvider): string {
	switch (provider) {
		case 'linear': return localize('voltTrackers.hint.linear', "Personal API key");
		case 'jira': return localize('voltTrackers.hint.jira', "Site, email and API token");
		case 'github': return localize('voltTrackers.hint.github', "GitHub CLI login or access token");
		case 'gitlab': return localize('voltTrackers.hint.gitlab', "Access token or GitLab CLI");
		case 'trello': return localize('voltTrackers.hint.trello', "API key and token");
		case 'sentry': return localize('voltTrackers.hint.sentry', "Personal token");
		case 'asana': return localize('voltTrackers.hint.asana', "Personal access token");
		case 'clickup': return localize('voltTrackers.hint.clickup', "Personal API token");
		case 'shortcut': return localize('voltTrackers.hint.shortcut', "API token");
		case 'youtrack': return localize('voltTrackers.hint.youtrack', "Site and permanent token");
		case 'merge': return localize('voltTrackers.hint.merge', "Merge API key and a linked account's token");
	}
}

/** What a tracker calls the things issues live in: Teams, Projects, Repositories, Boards. */
export function trackerContainersLabel(provider: VoltTicketProvider): string {
	return VOLT_TRACKER_SHAPES[provider].container.plural;
}

/** Who a connection belongs to, as the user knows the account. */
export function trackerAccountLabel(connection: IVoltTrackerConnection): string {
	return connection.account?.login || connection.account?.name || connection.account?.email || connection.host;
}

/** "Jira", or "Jira (acme.atlassian.net)" when the tracker is connected more than once. */
export function trackerConnectionLabel(connection: IVoltTrackerConnection, all: readonly IVoltTrackerConnection[]): string {
	const name = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
	return all.filter(other => other.provider === connection.provider).length > 1 ? `${name} (${connection.host})` : name;
}

/** "Merge (Zendesk, ...)" is "Merge" where the name stands alone, as in a title. */
export function trackerName(provider: VoltTicketProvider): string {
	return VOLT_TICKET_PROVIDER_LABELS[provider].replace(/ \(.+\)$/, '');
}

//#endregion

//#region The form

export type TrackerConnectMethod = 'oauth' | 'token' | 'cli';
export type TrackerConnectFieldId = 'host' | 'email' | 'apiKey' | 'token' | 'accountToken';
export type TrackerConnectValues = Partial<Record<TrackerConnectFieldId, string>>;

/** Every box a form can have, in the order they are shown. */
export const TRACKER_CONNECT_FIELDS: readonly TrackerConnectFieldId[] = ['host', 'email', 'apiKey', 'token', 'accountToken'];

/** A page to open in the browser. `label` is the address as a person would read it out. */
export interface ITrackerConnectLink {
	readonly label: string;
	readonly url: string;
}

export interface ITrackerConnectField {
	readonly id: TrackerConnectFieldId;
	readonly label: string;
	readonly placeholder?: string;
	/** Typed hidden, and cleared when the tracker refuses it. */
	readonly secret?: boolean;
	/** One line under the box: what to enter, or what the value needs. */
	readonly hint?: string;
	/** The page where the value is made. */
	readonly link?: ITrackerConnectLink;
}

export interface ITrackerConnectMethodChoice {
	readonly id: TrackerConnectMethod;
	readonly label: string;
	readonly description: string;
}

export interface ITrackerConnectContext {
	/** Volt has an app registered with the tracker, so signing in through the browser is offered. */
	readonly browserSignIn?: boolean;
	/** Who github.com is already connected as through the GitHub CLI. */
	readonly cliAccount?: string;
}

export interface ITrackerConnectForm {
	readonly provider: VoltTicketProvider;
	readonly title: string;
	/** What is needed, in a few words. */
	readonly subtitle: string;
	/** The tracker itself, to sign in to before making a token. Absent until the site is known (Jira, YouTrack). */
	readonly site?: ITrackerConnectLink;
	readonly methods: readonly ITrackerConnectMethodChoice[];
	readonly method: TrackerConnectMethod;
	readonly fields: readonly ITrackerConnectField[];
	/** What happens when there is nothing to type (a browser or command line sign-in). */
	readonly note?: string;
	readonly submitLabel: string;
}

/** `https://Acme.atlassian.net/jira/…` is `acme.atlassian.net`: people paste what their browser shows. */
export function trackerHostOf(value: string): string {
	return value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase();
}

function isHost(host: string): boolean {
	return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/.test(host);
}

const link = (address: string): ITrackerConnectLink => ({ label: address.replace(/[?#].*$/, '').replace(/\/$/, ''), url: `https://${address}` });

/** The boxes a tracker's form starts with: its usual server, where it has one. */
export function trackerConnectDefaults(provider: VoltTicketProvider): TrackerConnectValues {
	const host = VOLT_TRACKER_DEFAULT_HOSTS[provider];
	// Linear, Trello, Asana, ClickUp and Shortcut live on one server each: there is nothing to choose.
	return host && (provider === 'github' || provider === 'gitlab' || provider === 'sentry' || provider === 'merge') ? { host } : {};
}

/** The ways a tracker signs in, the one to start with first. */
export function trackerConnectMethods(provider: VoltTicketProvider, context: ITrackerConnectContext = {}): readonly ITrackerConnectMethodChoice[] {
	const name = trackerName(provider);
	const browser: ITrackerConnectMethodChoice = { id: 'oauth', label: localize('voltTrackers.method.browser', "Sign in with browser"), description: localize('voltTrackers.method.browserDesc', "{0} asks you to approve Volt", name) };
	switch (provider) {
		case 'linear': return [
			...(context.browserSignIn ? [browser] : []),
			{ id: 'token', label: localize('voltTrackers.method.apiKey', "API key"), description: localize('voltTrackers.method.linearKeyDesc', "A personal API key you make in Linear") },
		];
		case 'github': return [
			{
				id: 'cli', label: localize('voltTrackers.method.githubCli', "GitHub CLI login"),
				description: context.cliAccount
					? localize('voltTrackers.method.githubCliConnected', "github.com is already connected as {0}", context.cliAccount)
					: localize('voltTrackers.method.githubCliDesc', "The account gh is signed in to on this computer"),
			},
			{ id: 'token', label: localize('voltTrackers.method.accessToken', "Access token"), description: localize('voltTrackers.method.githubTokenDesc', "A personal access token, also for GitHub Enterprise Server") },
		];
		case 'gitlab': return [
			...(context.browserSignIn ? [browser] : []),
			{ id: 'token', label: localize('voltTrackers.method.accessToken', "Access token"), description: localize('voltTrackers.method.gitlabTokenDesc', "A personal access token with the api scope") },
			{ id: 'cli', label: localize('voltTrackers.method.gitlabCli', "GitLab CLI login"), description: localize('voltTrackers.method.gitlabCliDesc', "The account glab is signed in to on this computer") },
		];
		default: return [{ id: 'token', label: localize('voltTrackers.method.token', "Token"), description: trackerSignInHint(provider) }];
	}
}

/**
 * The form for one tracker as it stands now: what was typed decides some of it (a Jira site on
 * atlassian.net asks for an email, one's own server does not; a link to a token page needs the
 * server's name).
 */
export function trackerConnectForm(provider: VoltTicketProvider, method: TrackerConnectMethod | undefined, values: TrackerConnectValues, context: ITrackerConnectContext = {}): ITrackerConnectForm {
	const name = trackerName(provider);
	const methods = trackerConnectMethods(provider, context);
	const chosen = methods.find(item => item.id === method)?.id ?? methods[0].id;
	const typedHost = trackerHostOf(values.host ?? '');
	const host = isHost(typedHost) ? typedHost : undefined;
	const fields: ITrackerConnectField[] = [];
	let note: string | undefined;
	let site: ITrackerConnectLink | undefined;

	switch (provider) {
		case 'linear':
			site = link('linear.app');
			if (chosen === 'token') {
				fields.push({
					id: 'token', label: localize('voltTrackers.field.linearKey', "Personal API key"), placeholder: 'lin_api_', secret: true,
					hint: localize('voltTrackers.field.linearKeyHint', "In Linear, open Settings, then Security & access, and create a key under Personal API keys."),
					link: link('linear.app/settings/account/security'),
				});
			}
			break;
		case 'jira': {
			// Jira Data Center signs in with a personal access token alone; only Cloud pairs a token with the account's email.
			const cloud = !host || host.endsWith('.atlassian.net');
			site = host ? link(host) : undefined;
			fields.push({
				id: 'host', label: localize('voltTrackers.field.jiraSite', "Jira site"), placeholder: 'acme.atlassian.net',
				hint: localize('voltTrackers.field.jiraSiteHint', "Paste its address from your browser."),
			});
			if (cloud) {
				fields.push({ id: 'email', label: localize('voltTrackers.field.jiraEmail', "Atlassian account email"), placeholder: 'you@acme.com' });
				fields.push({
					id: 'token', label: localize('voltTrackers.field.jiraToken', "API token"), secret: true,
					hint: localize('voltTrackers.field.jiraTokenHint', "Create a token in your Atlassian account, name it Volt, and paste it here."),
					link: link('id.atlassian.com/manage-profile/security/api-tokens'),
				});
			} else {
				fields.push({
					id: 'token', label: localize('voltTrackers.field.jiraPat', "Personal access token"), secret: true,
					hint: localize('voltTrackers.field.jiraPatHint', "In Jira, open your profile, then Personal Access Tokens, and create one."),
					link: { label: `${host}/secure/ViewProfile.jspa`, url: `https://${host}/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens` },
				});
			}
			break;
		}
		case 'github': {
			const server = host ?? 'github.com';
			site = link(server);
			if (chosen === 'cli') {
				note = context.cliAccount
					? localize('voltTrackers.note.githubCliConnected', "github.com is already connected as {0} through the GitHub CLI. Connect again to read the login anew.", context.cliAccount)
					: localize('voltTrackers.note.githubCli', "Volt uses the account the GitHub CLI is signed in to on this computer and keeps no token. Not signed in yet? Run gh auth login in a terminal first.");
			} else {
				fields.push({
					id: 'host', label: localize('voltTrackers.field.githubServer', "GitHub server"), placeholder: 'github.com',
					hint: localize('voltTrackers.field.githubServerHint', "Keep github.com unless you use GitHub Enterprise Server."),
				});
				fields.push({
					id: 'token', label: localize('voltTrackers.field.githubToken', "Personal access token"), placeholder: 'ghp_', secret: true,
					hint: localize('voltTrackers.field.githubTokenHint', "It needs to read and write issues (classic scope: repo)."),
					link: { label: `${server}/settings/tokens`, url: `https://${server}/settings/tokens/new?scopes=repo&description=Volt` },
				});
			}
			break;
		}
		case 'gitlab': {
			const server = host ?? 'gitlab.com';
			site = link(server);
			fields.push({
				id: 'host', label: localize('voltTrackers.field.gitlabServer', "GitLab server"), placeholder: 'gitlab.com',
				hint: localize('voltTrackers.field.gitlabServerHint', "Keep gitlab.com unless your team runs its own."),
			});
			if (chosen === 'token') {
				fields.push({
					id: 'token', label: localize('voltTrackers.field.gitlabToken', "Personal access token"), placeholder: 'glpat-', secret: true,
					hint: localize('voltTrackers.field.gitlabTokenHint', "Give it the api scope."),
					link: { label: `${server}/-/user_settings/personal_access_tokens`, url: `https://${server}/-/user_settings/personal_access_tokens?name=Volt&scopes=api` },
				});
			} else if (chosen === 'cli') {
				note = localize('voltTrackers.note.gitlabCli', "Volt uses the account the GitLab CLI is signed in to on this computer and keeps no token. Not signed in yet? Run glab auth login in a terminal first.");
			}
			break;
		}
		case 'trello': {
			const apiKey = (values.apiKey ?? '').trim();
			site = link('trello.com');
			fields.push({
				id: 'apiKey', label: localize('voltTrackers.field.trelloKey', "API key"), secret: true,
				hint: localize('voltTrackers.field.trelloKeyHint', "Open your Power-Up in Trello's admin page (create one if you have none) and copy the key from its API key tab."),
				link: link('trello.com/power-ups/admin'),
			});
			fields.push({
				id: 'token', label: localize('voltTrackers.field.trelloToken', "Token"), secret: true,
				// Trello makes the token for one API key, so its page needs the key.
				...(/^[0-9a-f]{32}$/i.test(apiKey)
					? {
						hint: localize('voltTrackers.field.trelloTokenHint', "Allow Volt on the page below, then copy the token Trello shows."),
						link: { label: 'trello.com/1/authorize', url: `https://trello.com/1/authorize?expiration=never&name=Volt&scope=read,write&response_type=token&key=${apiKey}` },
					}
					: { hint: localize('voltTrackers.field.trelloTokenWait', "Enter the API key first: the link to its token appears here. The API key page links to it as well.") }),
			});
			break;
		}
		case 'sentry': {
			const server = host ?? 'sentry.io';
			site = link(server);
			fields.push({
				id: 'host', label: localize('voltTrackers.field.sentryServer', "Sentry server"), placeholder: 'sentry.io',
				hint: localize('voltTrackers.field.sentryServerHint', "Keep sentry.io unless you host Sentry yourself."),
			});
			fields.push({
				id: 'token', label: localize('voltTrackers.field.sentryToken', "Personal token"), placeholder: 'sntryu_', secret: true,
				hint: localize('voltTrackers.field.sentryTokenHint', "Give it these scopes: org:read, project:read, member:read, event:read and event:write. Add event:admin to delete issues from Volt."),
				link: { label: `${server}/settings/account/api/auth-tokens`, url: `https://${server}/settings/account/api/auth-tokens/` },
			});
			break;
		}
		case 'asana':
			site = link('app.asana.com');
			fields.push({
				id: 'token', label: localize('voltTrackers.field.asanaToken', "Personal access token"), secret: true,
				hint: localize('voltTrackers.field.asanaTokenHint', "In Asana's developer console, create a personal access token, name it Volt, and paste it here."),
				link: link('app.asana.com/0/my-apps'),
			});
			break;
		case 'clickup':
			site = link('app.clickup.com');
			fields.push({
				id: 'token', label: localize('voltTrackers.field.clickupToken', "Personal API token"), placeholder: 'pk_', secret: true,
				hint: localize('voltTrackers.field.clickupTokenHint', "In ClickUp, open Settings, then Apps, and generate an API token."),
				link: link('app.clickup.com/settings/apps'),
			});
			break;
		case 'shortcut':
			site = link('app.shortcut.com');
			fields.push({
				id: 'token', label: localize('voltTrackers.field.shortcutToken', "API token"), secret: true,
				hint: localize('voltTrackers.field.shortcutTokenHint', "A token belongs to one workspace: create it while that workspace is open."),
				link: link('app.shortcut.com/settings/account/api-tokens'),
			});
			break;
		case 'youtrack':
			site = host ? link(`${host}${youtrackBasePath(host)}`) : undefined;
			fields.push({
				id: 'host', label: localize('voltTrackers.field.youtrackSite', "YouTrack site"), placeholder: 'acme.youtrack.cloud',
				hint: localize('voltTrackers.field.youtrackSiteHint', "Paste its address from your browser."),
			});
			fields.push({
				id: 'token', label: localize('voltTrackers.field.youtrackToken', "Permanent token"), secret: true,
				hint: localize('voltTrackers.field.youtrackTokenHint', "In your YouTrack profile, open Account Security and create a token with the YouTrack scope."),
				...(host ? { link: link(`${host}${youtrackBasePath(host)}/users/me`) } : {}),
			});
			break;
		case 'merge':
			site = link('app.merge.dev');
			fields.push({
				id: 'host', label: localize('voltTrackers.field.mergeServer', "Merge API server"), placeholder: 'api.merge.dev',
				hint: localize('voltTrackers.field.mergeServerHint', "Use api-eu.merge.dev or api-ap.merge.dev for an account in those regions."),
			});
			fields.push({
				id: 'token', label: localize('voltTrackers.field.mergeKey', "Merge API key"), secret: true,
				hint: localize('voltTrackers.field.mergeKeyHint', "Find it in the Merge dashboard under API Keys."),
				link: link('app.merge.dev/keys'),
			});
			fields.push({
				id: 'accountToken', label: localize('voltTrackers.field.mergeAccount', "Linked account token"), secret: true,
				hint: localize('voltTrackers.field.mergeAccountHint', "Each linked account (Zendesk, Azure DevOps and more) connects on its own. Its page in the Merge dashboard shows the token."),
				link: link('app.merge.dev/linked-accounts'),
			});
			break;
	}

	if (chosen === 'oauth') {
		note = localize('voltTrackers.note.browser', "{0} opens in your browser and asks you to approve Volt. There is nothing to copy: this closes by itself when you are done there.", name);
	}
	return {
		provider,
		title: localize('voltTrackers.connectTitle', "Connect {0}", name),
		// One way in: what it takes. Several: which one this is (the menu below says what each means).
		subtitle: methods.length > 1 ? methods.find(item => item.id === chosen)?.label ?? '' : trackerSignInHint(provider),
		...(site ? { site } : {}),
		methods,
		method: chosen,
		fields,
		...(note ? { note } : {}),
		submitLabel: chosen === 'oauth' ? localize('voltTrackers.submit.browser', "Continue in Browser") : localize('voltTrackers.submit.connect', "Connect"),
	};
}

export interface ITrackerConnectProblem {
	readonly field: TrackerConnectFieldId;
	readonly message: string;
}

/** The first box that keeps the form from being sent, and why. */
export function trackerConnectProblem(form: ITrackerConnectForm, values: TrackerConnectValues): ITrackerConnectProblem | undefined {
	for (const field of form.fields) {
		const value = (values[field.id] ?? '').trim();
		if (!value) {
			return { field: field.id, message: localize('voltTrackers.problem.needed', "{0} is needed to connect.", field.label) };
		}
		if (field.id === 'host' && !isHost(trackerHostOf(value))) {
			return { field: field.id, message: localize('voltTrackers.problem.host', "Enter a server address, such as {0}.", field.placeholder ?? 'acme.example.com') };
		}
		if (field.id === 'email' && !/^\S+@\S+\.\S+$/.test(value)) {
			return { field: field.id, message: localize('voltTrackers.problem.email', "Enter the email you sign in to Atlassian with.") };
		}
	}
	return undefined;
}

/**
 * What the filled form asks the tracker service: only the boxes the form shows now are sent, so a
 * value typed for another way of signing in goes nowhere. A browser sign-in is not a request of
 * this kind (it has no credential to hand over): undefined.
 */
export function trackerConnectRequest(form: ITrackerConnectForm, values: TrackerConnectValues): IVoltTrackerConnectRequest | undefined {
	if (form.method === 'oauth') {
		return undefined;
	}
	const shown = new Set(form.fields.map(field => field.id));
	const value = (id: TrackerConnectFieldId) => shown.has(id) ? (values[id] ?? '').trim() : '';
	const host = shown.has('host') ? trackerHostOf(values.host ?? '') : '';
	return {
		provider: form.provider,
		auth: form.method,
		...(host ? { host } : {}),
		...(value('token') ? { token: value('token') } : {}),
		...(value('email') ? { email: value('email') } : {}),
		...(value('apiKey') ? { apiKey: value('apiKey') } : {}),
		...(value('accountToken') ? { accountToken: value('accountToken') } : {}),
	};
}

//#endregion
