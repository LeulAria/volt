/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import Severity from '../../../../../base/common/severity.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, IVoltTrackerConnectRequest, IVoltTrackerContainer, trackerConnectionId, VOLT_TRACKER_DEFAULT_HOSTS, VOLT_TRACKER_SHAPES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentTrackerService, ITrackerPinnedContainer, PICK_TRACKER_CONTAINERS_COMMAND_ID } from './agentTrackers.js';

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

/** `https://Acme.atlassian.net/jira/\u2026` is `acme.atlassian.net`: people paste what their browser shows. */
function hostOf(value: string): string {
	return value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase();
}

function invalidHost(host: string): string | undefined {
	return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/.test(host) ? undefined : localize('voltTrackers.badHost', "Enter a server address, such as {0}.", 'acme.atlassian.net');
}

//#region Steps

/** What a step ended with: go on, go back, stay (ask again), or stop the whole flow. */
type StepResult = 'next' | 'back' | 'stay' | 'cancel';

interface IStepFrame {
	readonly title: string;
	readonly step: number;
	readonly totalSteps: number;
	readonly canGoBack: boolean;
}

interface IInputStep extends IStepFrame {
	readonly prompt: string;
	readonly placeholder?: string;
	readonly value?: string;
	readonly password?: boolean;
	validate?(value: string): string | undefined;
	/** Runs with the box busy and disabled. A returned text keeps the step open as its error. */
	submit?(value: string): Promise<string | undefined>;
}

const BACK = Symbol('back');

function askInput(quickInput: IQuickInputService, step: IInputStep): Promise<string | typeof BACK | undefined> {
	const store = new DisposableStore();
	const box = store.add(quickInput.createInputBox());
	box.title = step.title;
	box.step = step.step;
	box.totalSteps = step.totalSteps;
	box.prompt = step.prompt;
	box.placeholder = step.placeholder;
	box.password = !!step.password;
	box.value = step.value ?? '';
	box.ignoreFocusOut = true;
	box.buttons = step.canGoBack ? [quickInput.backButton] : [];
	return new Promise<string | typeof BACK | undefined>(resolve => {
		let submitting = false;
		store.add(box.onDidTriggerButton(button => {
			if (button === quickInput.backButton && !submitting) {
				resolve(BACK);
			}
		}));
		store.add(box.onDidChangeValue(() => box.validationMessage = undefined));
		store.add(box.onDidAccept(async () => {
			if (submitting) {
				return;
			}
			const value = box.value.trim();
			const problem = value ? step.validate?.(value) : localize('voltTrackers.required', "This is needed to connect.");
			if (problem) {
				box.validationMessage = problem;
				box.severity = Severity.Error;
				return;
			}
			if (!step.submit) {
				resolve(value);
				return;
			}
			submitting = true;
			box.busy = true;
			box.enabled = false;
			let failure: string | undefined;
			try {
				failure = await step.submit(value);
			} catch (err) {
				failure = voltTicketErrorMessage(err);
			}
			submitting = false;
			box.busy = false;
			box.enabled = true;
			if (failure === undefined) {
				resolve(value);
				return;
			}
			// A refused secret is not left sitting in the box.
			if (step.password) {
				box.value = '';
			}
			box.validationMessage = failure;
			box.severity = Severity.Error;
		}));
		store.add(box.onDidHide(() => resolve(undefined)));
		box.show();
	}).finally(() => store.dispose());
}

interface IChoice<T> extends IQuickPickItem {
	readonly choice: T;
}

interface IChoiceStep<T> extends IStepFrame {
	readonly placeholder: string;
	readonly choices: readonly IChoice<T>[];
	/** Runs with the picker busy and disabled. A returned text keeps the step open as its error. */
	submit?(choice: T): Promise<string | undefined>;
}

function askChoice<T>(quickInput: IQuickInputService, step: IChoiceStep<T>): Promise<T | typeof BACK | undefined> {
	const store = new DisposableStore();
	const picker = store.add(quickInput.createQuickPick<IChoice<T>>());
	picker.title = step.title;
	picker.step = step.step;
	picker.totalSteps = step.totalSteps;
	picker.placeholder = step.placeholder;
	picker.ignoreFocusOut = true;
	picker.matchOnDescription = true;
	picker.items = [...step.choices];
	picker.buttons = step.canGoBack ? [quickInput.backButton] : [];
	return new Promise<T | typeof BACK | undefined>(resolve => {
		let submitting = false;
		store.add(picker.onDidTriggerButton(button => {
			if (button === quickInput.backButton && !submitting) {
				resolve(BACK);
			}
		}));
		store.add(picker.onDidAccept(async () => {
			const picked = picker.selectedItems[0] ?? picker.activeItems[0];
			if (!picked || submitting) {
				return;
			}
			if (!step.submit) {
				resolve(picked.choice);
				return;
			}
			submitting = true;
			picker.busy = true;
			picker.enabled = false;
			picker.validationMessage = undefined;
			let failure: string | undefined;
			try {
				failure = await step.submit(picked.choice);
			} catch (err) {
				failure = voltTicketErrorMessage(err);
			}
			submitting = false;
			picker.busy = false;
			picker.enabled = true;
			if (failure === undefined) {
				resolve(picked.choice);
				return;
			}
			picker.validationMessage = failure;
			picker.severity = Severity.Error;
		}));
		store.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	}).finally(() => store.dispose());
}

/** Runs the steps in order; a step going back shows the one before it, and the first going back leaves the flow. */
async function runSteps(steps: readonly (() => Promise<StepResult>)[]): Promise<'done' | 'back' | 'cancel'> {
	let index = 0;
	while (index < steps.length) {
		const result = await steps[index]();
		if (result === 'cancel') {
			return 'cancel';
		}
		if (result === 'back') {
			if (index === 0) {
				return 'back';
			}
			index--;
		} else if (result === 'next') {
			index++;
		}
	}
	return 'done';
}

//#endregion

//#region Connect

type Method = 'oauth' | 'token' | 'cli';

class ConnectFlow {

	connection: IVoltTrackerConnection | undefined;
	private readonly title: string;
	private readonly name: string;

	constructor(
		private readonly provider: VoltTicketProvider,
		/** A tracker picked from the list can be gone back to. */
		private readonly fromPick: boolean,
		private readonly trackers: IAgentTrackerService,
		private readonly quickInput: IQuickInputService,
		private readonly notifications: INotificationService,
		private readonly progress: IProgressService,
	) {
		this.name = VOLT_TICKET_PROVIDER_LABELS[provider];
		this.title = localize('voltTrackers.connectTitle', "Connect {0}", this.name);
	}

	run(): Promise<'done' | 'back' | 'cancel'> {
		switch (this.provider) {
			case 'linear': return this.linear();
			case 'jira': return this.jira();
			case 'github': return this.github();
			case 'gitlab': return this.gitlab();
			case 'trello': return this.trello();
			case 'merge': return this.merge();
			default: return this.token();
		}
	}

	private token(): Promise<'done' | 'back' | 'cancel'> {
		const provider = this.provider;
		return runSteps([() => this.input({
			...this.frame(1, 1),
			prompt: localize('voltTrackers.token', "{0} token.", this.name),
			password: true,
			submit: token => this.connect({ provider, auth: 'token', token }),
		}, () => undefined)]);
	}

	private frame(step: number, totalSteps: number): IStepFrame {
		return { title: this.title, step, totalSteps, canGoBack: step > 1 || this.fromPick };
	}

	/** Hands the credential to the service, which checks it with the tracker. The text returned is why it was refused. */
	private async connect(request: IVoltTrackerConnectRequest): Promise<string | undefined> {
		try {
			this.connection = await this.trackers.connect(request);
			return undefined;
		} catch (err) {
			return voltTicketErrorMessage(err);
		}
	}

	private async input(step: IInputStep, onValue: (value: string) => void): Promise<StepResult> {
		const value = await askInput(this.quickInput, step);
		if (value === BACK) {
			return 'back';
		}
		if (value === undefined) {
			return 'cancel';
		}
		onValue(value);
		return 'next';
	}

	private async choice<T>(step: IChoiceStep<T>, onValue: (value: T) => void): Promise<StepResult> {
		const value = await askChoice(this.quickInput, step);
		if (value === BACK) {
			return 'back';
		}
		if (value === undefined) {
			return 'cancel';
		}
		onValue(value);
		return 'next';
	}

	/**
	 * Signs in through the browser. The quick input is closed meanwhile, so what waits is a
	 * notification the user can cancel. Cancelling stops the waiting; a sign-in finished in the
	 * browser afterwards still connects.
	 */
	private async browser(clientId: string, host?: string): Promise<StepResult> {
		const cancellation = new CancellationTokenSource();
		try {
			const signIn = this.trackers.connectWithOAuth({ provider: this.provider, clientId, ...(host ? { host } : {}) });
			// A sign-in that fails after the user stopped waiting has nobody to tell.
			signIn.catch(() => undefined);
			const cancelled = new Promise<undefined>(resolve => cancellation.token.onCancellationRequested(() => resolve(undefined)));
			this.connection = await this.progress.withProgress({
				location: ProgressLocation.Notification,
				title: localize('voltTrackers.waitingBrowser', "Waiting for {0} in your browser", this.name),
				cancellable: true,
			}, () => Promise.race([signIn, cancelled]), () => cancellation.cancel());
			return this.connection ? 'next' : 'stay';
		} catch (err) {
			this.notifications.error(localize('voltTrackers.browserFailed', "{0} was not connected: {1}", this.name, voltTicketErrorMessage(err)));
			return 'stay';
		} finally {
			cancellation.dispose();
		}
	}

	private linear(): Promise<'done' | 'back' | 'cancel'> {
		const clientId = this.trackers.oauthClientId('linear');
		const total = clientId ? 2 : 1;
		let method: Method = 'token';
		const steps: (() => Promise<StepResult>)[] = [];
		if (clientId) {
			steps.push(() => this.choice<Method>({
				...this.frame(1, total),
				placeholder: localize('voltTrackers.linear.how', "How do you want to sign in to Linear?"),
				choices: [
					{ choice: 'oauth', label: localize('voltTrackers.browserSignIn', "Sign in with browser"), description: localize('voltTrackers.linear.browserDesc', "Linear asks you to approve Volt"), iconClass: ThemeIcon.asClassName(Codicon.globe) },
					{ choice: 'token', label: localize('voltTrackers.apiKey', "API key"), description: localize('voltTrackers.linear.keyDesc', "A personal API key you make in Linear"), iconClass: ThemeIcon.asClassName(Codicon.key) },
				],
			}, value => method = value));
			steps.push(() => method === 'oauth' ? this.browser(clientId).then(result => result === 'stay' ? 'back' : result) : this.linearKey(2, total));
		} else {
			steps.push(() => this.linearKey(1, total));
		}
		return runSteps(steps);
	}

	private linearKey(step: number, total: number): Promise<StepResult> {
		return this.input({
			...this.frame(step, total),
			prompt: localize('voltTrackers.linear.key', "Linear API key. Make one in Linear Settings > Security & access > Personal API keys."),
			placeholder: 'lin_api_',
			password: true,
			submit: token => this.connect({ provider: 'linear', auth: 'token', token }),
		}, () => undefined);
	}

	private jira(): Promise<'done' | 'back' | 'cancel'> {
		let host = '';
		let email = '';
		const cloud = () => host.endsWith('.atlassian.net');
		return runSteps([
			() => this.input({
				...this.frame(1, 3),
				prompt: localize('voltTrackers.jira.site', "Your Jira site. Paste its address from the browser."),
				placeholder: 'acme.atlassian.net',
				value: host,
				validate: value => invalidHost(hostOf(value)),
			}, value => host = hostOf(value)),
			// Jira Data Center signs in with a personal access token alone; only Cloud pairs a token with the account's email.
			() => cloud()
				? this.input({
					...this.frame(2, 3),
					prompt: localize('voltTrackers.jira.email', "The email of your Atlassian account on {0}.", host),
					placeholder: 'you@acme.com',
					value: email,
					validate: value => /^\S+@\S+$/.test(value) ? undefined : localize('voltTrackers.jira.badEmail', "Enter the email you sign in to Atlassian with."),
				}, value => email = value)
				: this.input({
					...this.frame(2, 2),
					prompt: localize('voltTrackers.jira.pat', "Personal access token for {0}. Make one in your Jira profile > Personal Access Tokens.", host),
					password: true,
					submit: token => this.connect({ provider: 'jira', auth: 'token', host, token }),
				}, () => undefined),
			() => cloud()
				? this.input({
					...this.frame(3, 3),
					prompt: localize('voltTrackers.jira.token', "Jira API token. Make one at id.atlassian.com > Security > API tokens."),
					password: true,
					submit: token => this.connect({ provider: 'jira', auth: 'token', host, email, token }),
				}, () => undefined)
				: Promise.resolve<StepResult>('next'),
		]);
	}

	private github(): Promise<'done' | 'back' | 'cancel'> {
		let method: Method = 'cli';
		let host = VOLT_TRACKER_DEFAULT_HOSTS.github ?? 'github.com';
		const existing = this.trackers.connection(trackerConnectionId('github', 'github.com'));
		return runSteps([
			() => this.choice<Method>({
				...this.frame(1, 3),
				placeholder: localize('voltTrackers.github.how', "How do you want to sign in to GitHub?"),
				choices: [
					{
						choice: 'cli',
						label: localize('voltTrackers.github.cli', "Use GitHub CLI login"),
						description: existing
							? localize('voltTrackers.github.cliConnected', "github.com is already connected as {0}", trackerAccountLabel(existing))
							: localize('voltTrackers.github.cliDesc', "The account gh is signed in to on this computer; Volt keeps no token"),
						iconClass: ThemeIcon.asClassName(Codicon.terminal),
					},
					{ choice: 'token', label: localize('voltTrackers.accessToken', "Access token"), description: localize('voltTrackers.github.tokenDesc', "A personal access token, also for GitHub Enterprise Server"), iconClass: ThemeIcon.asClassName(Codicon.key) },
				],
				// The CLI login needs nothing typed, so it connects from this step and its failure shows here.
				submit: async choice => choice === 'cli' ? this.connect({ provider: 'github', auth: 'cli' }) : undefined,
			}, value => method = value),
			() => method === 'cli' ? Promise.resolve<StepResult>('next') : this.input({
				...this.frame(2, 3),
				prompt: localize('voltTrackers.github.host', "GitHub server. Keep github.com unless you use GitHub Enterprise Server."),
				placeholder: 'github.com',
				value: host,
				validate: value => invalidHost(hostOf(value)),
			}, value => host = hostOf(value)),
			() => method === 'cli' ? Promise.resolve<StepResult>('next') : this.input({
				...this.frame(3, 3),
				prompt: localize('voltTrackers.github.token', "Access token for {0}. It needs to read and write issues (classic scope: repo).", host),
				placeholder: 'ghp_',
				password: true,
				submit: token => this.connect({ provider: 'github', auth: 'token', host, token }),
			}, () => undefined),
		]);
	}

	private gitlab(): Promise<'done' | 'back' | 'cancel'> {
		let method: Method = 'token';
		let host = VOLT_TRACKER_DEFAULT_HOSTS.gitlab ?? 'gitlab.com';
		const clientId = this.trackers.oauthClientId('gitlab');
		const choices: IChoice<Method>[] = [
			...(clientId ? [{ choice: 'oauth' as const, label: localize('voltTrackers.browserSignIn', "Sign in with browser"), description: localize('voltTrackers.gitlab.browserDesc', "GitLab asks you to approve Volt"), iconClass: ThemeIcon.asClassName(Codicon.globe) }] : []),
			{ choice: 'token', label: localize('voltTrackers.accessToken', "Access token"), description: localize('voltTrackers.gitlab.tokenDesc', "A personal access token with the api scope"), iconClass: ThemeIcon.asClassName(Codicon.key) },
			{ choice: 'cli', label: localize('voltTrackers.gitlab.cli', "Use GitLab CLI login"), description: localize('voltTrackers.gitlab.cliDesc', "The account glab is signed in to on this computer; Volt keeps no token"), iconClass: ThemeIcon.asClassName(Codicon.terminal) },
		];
		return runSteps([
			() => this.input({
				...this.frame(1, 3),
				prompt: localize('voltTrackers.gitlab.host', "GitLab server. Keep gitlab.com unless your team runs its own."),
				placeholder: 'gitlab.com',
				value: host,
				validate: value => invalidHost(hostOf(value)),
			}, value => host = hostOf(value)),
			() => this.choice<Method>({
				...this.frame(2, 3),
				placeholder: localize('voltTrackers.gitlab.how', "How do you want to sign in to {0}?", host),
				choices,
				submit: async choice => choice === 'cli' ? this.connect({ provider: 'gitlab', auth: 'cli', host }) : undefined,
			}, value => method = value),
			() => {
				if (method === 'cli') {
					return Promise.resolve<StepResult>('next');
				}
				if (method === 'oauth' && clientId) {
					return this.browser(clientId, host).then(result => result === 'stay' ? 'back' : result);
				}
				return this.input({
					...this.frame(3, 3),
					prompt: localize('voltTrackers.gitlab.token', "Access token for {0} with the api scope. Make one in GitLab > Preferences > Access tokens.", host),
					placeholder: 'glpat-',
					password: true,
					submit: token => this.connect({ provider: 'gitlab', auth: 'token', host, token }),
				}, () => undefined);
			},
		]);
	}

	private trello(): Promise<'done' | 'back' | 'cancel'> {
		let apiKey = '';
		return runSteps([
			() => this.input({
				...this.frame(1, 2),
				prompt: localize('voltTrackers.trello.key', "Trello API key. Find it at trello.com/power-ups/admin, in your Power-Up's API key tab."),
				value: apiKey,
				password: true,
			}, value => apiKey = value),
			() => this.input({
				...this.frame(2, 2),
				prompt: localize('voltTrackers.trello.token', "Trello token for that key. The API key page links to it."),
				password: true,
				submit: token => this.connect({ provider: 'trello', auth: 'token', apiKey, token }),
			}, () => undefined),
		]);
	}

	/** Merge: the API key of the Merge account, then the token of one linked account (each is a connection of its own). */
	private merge(): Promise<'done' | 'back' | 'cancel'> {
		let host = VOLT_TRACKER_DEFAULT_HOSTS.merge ?? 'api.merge.dev';
		let token = '';
		return runSteps([
			() => this.input({
				...this.frame(1, 3),
				prompt: localize('voltTrackers.merge.host', "Merge API server: api.merge.dev, or api-eu.merge.dev / api-ap.merge.dev for an account in those regions."),
				value: host,
			}, value => host = value.trim() || host),
			() => this.input({
				...this.frame(2, 3),
				prompt: localize('voltTrackers.merge.key', "Merge API key. Find it in the Merge dashboard under API Keys."),
				value: token,
				password: true,
			}, value => token = value),
			() => this.input({
				...this.frame(3, 3),
				prompt: localize('voltTrackers.merge.account', "Account token of the linked account (Asana, ClickUp, Zendesk and more). The Merge dashboard shows it on the linked account's page."),
				password: true,
				submit: accountToken => this.connect({ provider: 'merge', auth: 'token', host, token, accountToken }),
			}, () => undefined),
		]);
	}
}

interface IProviderPick extends IQuickPickItem {
	readonly provider: VoltTicketProvider;
}

/**
 * Connects an issue tracker: asks which one when none is named, then for what that tracker signs
 * in with. A secret typed here goes to the tracker service and nowhere else: it is not kept by
 * this flow, logged or shown again.
 */
export async function connectTracker(accessor: ServicesAccessor, provider?: VoltTicketProvider): Promise<IVoltTrackerConnection | undefined> {
	const trackers = accessor.get(IAgentTrackerService);
	const quickInput = accessor.get(IQuickInputService);
	const notifications = accessor.get(INotificationService);
	const progress = accessor.get(IProgressService);
	const commands = accessor.get(ICommandService);
	const named = provider && VOLT_TICKET_PROVIDERS.includes(provider) ? provider : undefined;

	for (; ;) {
		let chosen = named;
		if (!chosen) {
			const picked = await quickInput.pick<IProviderPick>(VOLT_TICKET_PROVIDERS.map(candidate => {
				const connected = trackers.connections.filter(connection => connection.provider === candidate);
				return {
					provider: candidate,
					label: VOLT_TICKET_PROVIDER_LABELS[candidate],
					description: connected.length
						? localize('voltTrackers.pick.connected', "Connected as {0}", connected.map(trackerAccountLabel).join(', '))
						: trackerSignInHint(candidate),
				};
			}), {
				title: localize('voltTrackers.pick.title', "Connect Issue Tracker"),
				placeHolder: localize('voltTrackers.pick.placeholder', "Which tracker holds your issues?"),
			});
			if (!picked) {
				return undefined;
			}
			chosen = picked.provider;
		}
		const flow = new ConnectFlow(chosen, !named, trackers, quickInput, notifications, progress);
		const result = await flow.run();
		if (result === 'back' && !named) {
			continue;
		}
		const connection = result === 'done' ? flow.connection : undefined;
		if (!connection) {
			return undefined;
		}
		const name = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
		notifications.prompt(Severity.Info, localize('voltTrackers.connected', "{0} connected as {1}", name, trackerAccountLabel(connection)), [{
			label: localize('voltTrackers.choose', "Choose {0}", trackerContainersLabel(connection.provider)),
			run: () => void commands.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, connection.id),
		}]);
		return connection;
	}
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
