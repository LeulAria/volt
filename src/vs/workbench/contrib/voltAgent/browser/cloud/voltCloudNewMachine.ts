/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IVoltRelayService } from '../../../../../platform/voltRelay/common/voltRelay.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputButton, IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { CloudConnectMethod, CloudConnectVia, ICloudInstanceType, ICloudSetupCheck, ICloudSetupStatus, IVoltCloudService, CloudInstanceCategory } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { connectViaDescription, connectViaLabel, VOLT_RELAY_CONNECT_COMMAND, categoryLabel, describeInstanceType, formatHourly, groupInstanceTypes, normalizeLifetimeHours, VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, VOLT_CLOUD_LIFETIME_HOURS, VOLT_CLOUD_LIFETIME_NEVER } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import '../media/voltCloudFlow.css';
import { removeAnsiEscapeCodes } from '../../../../../base/common/strings.js';
import { awsIconDataUri, brandIconDataUri, cloudFormationIconDataUri, serverIconDataUri } from './cloudIcons.js';
import { findClaudeSetupToken, isClaudeSetupToken } from '../../../../../platform/voltCloud/common/cloudBootstrap.js';
import { ITerminalInstance, ITerminalService } from '../../../terminal/browser/terminal.js';

/** What the popover ends with: the size, where and for how long. `hours` 0: until it is removed. */
export interface INewMachineChoice {
	readonly instanceType: string;
	readonly region: string;
	readonly hours: number;
}

export interface INewMachineFlowOptions {
	/** The draft prompt: the size that fits it is listed first. */
	readonly prompt?: string;
	/** Open on the setup list even when everything passes. */
	readonly showSetup?: boolean;
}

const BACK: unique symbol = Symbol('back');
type Back = typeof BACK;

const TAILSCALE_KEYS_URL = 'https://login.tailscale.com/admin/settings/keys';
const TAILSCALE_OAUTH_URL = 'https://login.tailscale.com/admin/settings/oauth';
const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
const AWS_CLI_INSTALL_URL = 'https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html';
const DEVICE_AGENT_COMMAND = 'npx volt-run --host 0.0.0.0';
const CLAUDE_SETUP_TOKEN_COMMAND = 'claude setup-token';
const REGIONS = ['us-east-1', 'us-east-2', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-southeast-1', 'ap-northeast-1'];

type IconTone = 'ok' | 'error' | 'warn' | 'accent' | 'muted';

/** A row's icon: a codicon in the list's icon column, so every row lines up, in the tone of what it says. */
function icon(codicon: ThemeIcon, tone?: IconTone): string {
	return `${ThemeIcon.asClassName(codicon)} volt-qp-icon${tone ? ` volt-qp-${tone}` : ''}`;
}

/** The AWS mark for a row that stands for the provider. An image: one fill per theme. */
function awsIconPath(): { dark: URI; light: URI } {
	return { dark: URI.parse(awsIconDataUri('#d4d4d4')), light: URI.parse(awsIconDataUri('#3b3b3b')) };
}

type IconPath = { dark: URI; light: URI };

/** The server mark of the size step. */
function serverIconPath(): IconPath {
	return { dark: URI.parse(serverIconDataUri('#ffffff')), light: URI.parse(serverIconDataUri('#3b3b3b')) };
}

/** The AWS CloudFormation mark: its own colours, the same in both themes. */
function cloudFormationIconPath(): IconPath {
	const uri = URI.parse(cloudFormationIconDataUri());
	return { dark: uri, light: uri };
}

/** A provider's brand mark (Claude, Codex); undefined when it has none that fits an image. */
function brandIconPath(providerId: string): IconPath | undefined {
	const dark = brandIconDataUri(providerId, '#d4d4d4');
	const light = brandIconDataUri(providerId, '#3b3b3b');
	return dark && light ? { dark: URI.parse(dark), light: URI.parse(light) } : undefined;
}

/** A row about Claude: its mark, or a key where the mark cannot be drawn. */
function claudeIcon(): { iconPath: IconPath } | { iconClass: string } {
	const iconPath = brandIconPath('claude');
	return iconPath ? { iconPath } : { iconClass: icon(Codicon.key) };
}

/** A check whose row shows what it is about and not its state: the state then follows the label. */
function checkBrandIcon(check: ICloudSetupCheck): IconPath | undefined {
	switch (check.id) {
		case 'cloudformation.stack': return cloudFormationIconPath();
		case 'claude.token': return brandIconPath('claude');
		default: return undefined;
	}
}

const CATEGORY_ICONS: Record<CloudInstanceCategory, ThemeIcon> = {
	burstable: Codicon.pulse,
	general: Codicon.server,
	compute: Codicon.chip,
	memory: Codicon.layers,
	storage: Codicon.database,
	gpu: Codicon.circuitBoard,
};

/**
 * Rows drawn as bars while a list loads (voltCloudFlow.css), laid out as the rows that follow: an
 * icon, a name, a description. Never a choice. `loading` is what a screen reader hears for them.
 */
function skeletonItems(count: number, loading: string): IQuickPickItem[] {
	const rows: IQuickPickItem[] = [];
	for (let i = 0; i < count; i++) {
		rows.push({
			label: '\u00a0',
			ariaLabel: loading,
			iconClass: 'volt-qp-skeleton-icon',
			iconClasses: ['volt-qp-skeleton', `volt-qp-skeleton-${i % 4}`],
			alwaysShow: true,
			pickable: false,
			noHover: true,
		});
	}
	return rows;
}

interface IActionItem extends IQuickPickItem {
	readonly action: string;
	readonly check?: ICloudSetupCheck;
	readonly value?: string;
}

interface IPickOptions<T extends IQuickPickItem> {
	readonly title: string;
	readonly step?: number;
	readonly totalSteps?: number;
	readonly placeholder: string;
	/** The placeholder while the items load. */
	readonly loading?: string;
	/** How many placeholder rows stand in for the list while it loads; none when it is there at once. */
	readonly skeleton?: number;
	/** No hover repeating a row's description and detail: the rows show them. */
	readonly noHover?: boolean;
	/** While it loads, the popover shows its progress bar. `auto`: answer with this item without asking. */
	readonly items: Promise<{ readonly items: readonly (T | IQuickPickSeparator)[]; readonly active?: T; readonly auto?: T }>;
	readonly back?: boolean;
}

interface IInputOptions {
	readonly title: string;
	readonly step?: number;
	readonly totalSteps?: number;
	readonly prompt: string;
	readonly placeholder?: string;
	readonly password?: boolean;
	/** A button beside Back, e.g. the page that makes the key. */
	readonly link?: { readonly tooltip: string; readonly url: string };
	validate(value: string): string | undefined;
}

/** A change under way: the setup list shows its progress bar until the new checks are in. */
interface INext {
	readonly status: Promise<ICloudSetupStatus>;
}

/** Wrapped, so an async step hands the promise on instead of waiting for it with no popover open. */
function next(status: Promise<ICloudSetupStatus>): INext {
	status.catch(() => undefined);
	return { status };
}

function lifetimeLabel(hours: number): string {
	return hours === VOLT_CLOUD_LIFETIME_NEVER ? localize('voltCloud.new.never', "Never")
		: hours === 1 ? localize('voltCloud.new.hour', "1 hour")
			: localize('voltCloud.new.hours', "{0} hours", hours);
}

function methodLabel(method: CloudConnectMethod | undefined): string {
	switch (method) {
		case 'cloudformation': return localize('voltCloud.new.methodStack', "CloudFormation role");
		case 'cli': return localize('voltCloud.new.methodCli', "AWS CLI");
		case 'accessKeys': return localize('voltCloud.new.methodKeys', "Access keys");
		case 'deviceAgent': return localize('voltCloud.new.methodDevice', "Volt Device Agent");
		default: return localize('voltCloud.new.methodNone', "Not chosen");
	}
}

/** AWS can launch: every needed check passes, and the method is an AWS one. */
function canLaunch(setup: ICloudSetupStatus): boolean {
	return setup.ready && setup.method !== 'deviceAgent';
}

/**
 * New AWS Machine, as a Quick Open style popover: what is left to set up (each fixed in the popover),
 * then the size, then the region and the lifetime with the Launch row. Resolves what to launch, or
 * undefined when it was dismissed. It launches nothing itself.
 */
export class NewMachineFlow {

	private totalSteps = 2;
	/** The terminal `claude setup-token` runs in, while it is open. */
	private claudeShell: ITerminalInstance | undefined;

	constructor(
		@IVoltCloudService private readonly cloud: IVoltCloudService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IOpenerService private readonly opener: IOpenerService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@ICommandService private readonly commands: ICommandService,
		@IVoltRelayService private readonly relay: IVoltRelayService,
		@ITerminalService private readonly terminals: ITerminalService,
	) { }

	async run(options: INewMachineFlowOptions = {}): Promise<INewMachineChoice | undefined> {
		let setup = await this.setupStep(this.cloud.getSetup(), !options.showSetup);
		while (setup) {
			const type = await this.sizeStep(setup, options.prompt);
			if (type === BACK) {
				setup = await this.setupStep(Promise.resolve(setup), false);
				continue;
			}
			if (!type) {
				return undefined;
			}
			const choice = await this.reviewStep(setup, type);
			if (choice !== BACK) {
				return choice;
			}
		}
		return undefined;
	}

	/** Connect a Computer: the command the other computer runs. */
	async connectComputer(): Promise<void> {
		const picked = await this.pick<IActionItem>({
			title: localize('voltCloud.connect.title', "Connect a Computer"),
			placeholder: localize('voltCloud.connect.placeholder', "Run chats on your own Mac, PC or server"),
			items: Promise.resolve({
				items: [
					{
						action: 'copy',
						label: localize('voltCloud.connect.copy', "Copy the Command"),
						iconClass: icon(Codicon.copy),
						description: DEVICE_AGENT_COMMAND,
						detail: localize('voltCloud.connect.copyDetail', "Run it on the other computer, then open its pairing link on this one."),
					},
					{
						action: 'method',
						label: localize('voltCloud.connect.method', "Use Volt Device Agent Instead of AWS"),
						iconClass: icon(Codicon.deviceDesktop),
						detail: localize('voltCloud.connect.methodDetail', "Machines are your own computers. No AWS account is needed."),
					},
				],
			}),
		});
		if (picked === BACK || !picked) {
			return;
		}
		if (picked.action === 'copy') {
			await this.clipboard.writeText(DEVICE_AGENT_COMMAND);
			this.notifications.info(localize('voltCloud.connect.copied', "Copied. Run {0} on the other computer.", DEVICE_AGENT_COMMAND));
		} else {
			await this.cloud.setMethod('deviceAgent').catch(error => this.notifications.error(toErrorMessage(error)));
			await this.connectComputer();
		}
	}

	// Step 1: setup

	/** Shows what is left until AWS can launch. Resolves the setup once the user continues with it ready. */
	private async setupStep(pending: Promise<ICloudSetupStatus>, auto: boolean): Promise<ICloudSetupStatus | undefined> {
		/** `pending` is a plain check, not a fix: when it fails there is nothing to fall back to. */
		let plainCheck = true;
		for (; ;) {
			let setup: ICloudSetupStatus | undefined;
			const loading = pending;
			const continueItem: IActionItem = {
				action: 'continue',
				label: localize('voltCloud.new.continue', "Choose a Size"),
				iconPath: serverIconPath(),
				description: localize('voltCloud.new.continueDetail', "Setup is complete"),
			};
			const picked = await this.pick<IActionItem>({
				title: localize('voltCloud.new.setupTitle', "Set Up AWS Machines"),
				step: this.totalSteps === 3 ? 1 : undefined,
				totalSteps: this.totalSteps === 3 ? 3 : undefined,
				placeholder: localize('voltCloud.new.setupPlaceholder', "Pick a step to fix it"),
				loading: localize('voltCloud.new.checkingSetup', "Checking AWS and how machines connect…"),
				skeleton: 6,
				noHover: true,
				items: loading.then(status => {
					setup = status;
					const ready = canLaunch(status);
					if (!ready) {
						this.totalSteps = 3;
					}
					// A relay machine without a Claude token would start with Claude signed out: show the list, with that row, once.
					const claudeMissing = status.checks.some(check => check.id === 'claude.token' && !check.ok);
					if (ready && auto && !claudeMissing) {
						return { items: [continueItem], auto: continueItem };
					}
					const items = this.setupItems(status, ready ? continueItem : undefined);
					return { items, active: items.find((item): item is IActionItem => item.type !== 'separator') };
				}),
			}).catch(error => {
				this.notifications.error(localize('voltCloud.new.checkFailed', "Could not check the AWS setup: {0}", toErrorMessage(error)));
				return 'failed' as const;
			});
			auto = false;
			if (picked === 'failed') {
				// A fix was refused (e.g. a key that is not one): back to the list as it was.
				if (plainCheck) {
					return undefined;
				}
				plainCheck = true;
				pending = this.cloud.getSetup();
				continue;
			}
			plainCheck = false;
			if (picked === BACK || !picked || !setup) {
				return undefined;
			}
			if (picked.action === 'continue') {
				return setup;
			}
			const fixed = await this.fix(picked, setup);
			plainCheck = !fixed;
			pending = fixed?.status ?? Promise.resolve(setup);
		}
	}

	private setupItems(setup: ICloudSetupStatus, continueItem: IActionItem | undefined): (IActionItem | IQuickPickSeparator)[] {
		const row = (check: ICloudSetupCheck): IActionItem => {
			const state = check.ok ? Codicon.passFilled : check.optional ? Codicon.warning : Codicon.error;
			const brand = checkBrandIcon(check);
			return {
				action: 'check',
				check,
				// A row with a brand mark keeps its state beside the name.
				label: brand ? `${check.label} $(${state.id})` : check.label,
				...(brand ? { iconPath: brand } : { iconClass: icon(state, check.ok ? 'ok' : check.optional ? 'warn' : 'error') }),
				description: check.detail,
				detail: check.ok ? undefined : check.fix,
			};
		};
		const blocking = setup.checks.filter(check => !check.ok && !check.optional);
		const warnings = setup.checks.filter(check => !check.ok && check.optional);
		const passed = setup.checks.filter(check => check.ok);
		const items: (IActionItem | IQuickPickSeparator)[] = [];
		if (continueItem) {
			items.push(continueItem);
		}
		if (setup.method === 'deviceAgent') {
			items.push({
				action: 'method',
				label: localize('voltCloud.new.needsAws', "Choose how Volt signs in to AWS"),
				iconClass: icon(Codicon.error, 'error'),
				description: localize('voltCloud.new.needsAwsDetail', "Volt Device Agent is selected"),
				detail: localize('voltCloud.new.needsAwsFix', "A new AWS machine needs an AWS sign-in: the AWS CLI, access keys or the CloudFormation role."),
			});
		}
		if (blocking.length) {
			items.push({ type: 'separator', label: localize('voltCloud.new.toDo', "To do") }, ...blocking.map(row));
		}
		if (warnings.length) {
			items.push({ type: 'separator', label: localize('voltCloud.new.warnings', "Optional") }, ...warnings.map(row));
		}
		if (passed.length) {
			items.push({ type: 'separator', label: localize('voltCloud.new.done', "Done") }, ...passed.map(row));
		}
		items.push(
			{ type: 'separator', label: localize('voltCloud.new.settings', "Settings") },
			{ action: 'method', label: localize('voltCloud.new.signIn', "AWS Sign-In"), iconPath: awsIconPath(), description: setup.method === 'cli' && setup.identity?.profile ? `${methodLabel(setup.method)} · ${setup.identity.profile}` : methodLabel(setup.method) },
			{ action: 'via', label: localize('voltCloud.new.via', "How Machines Connect"), iconClass: icon(Codicon.plug), description: connectViaLabel(setup.via) },
			...(setup.via === 'relay' || setup.via === 'link' ? [{
				action: 'claude', label: localize('voltCloud.new.claude', "Claude on Machines"), ...claudeIcon(),
				description: setup.claude?.token ? localize('voltCloud.new.claudeSaved', "Setup token saved") : localize('voltCloud.new.claudeNone', "Not signed in"),
			} satisfies IActionItem] : []),
			setup.via === 'link'
				? {
					// Its download address is set in Settings > Cloud Machines; here it only says how it stands.
					action: 'recheck', label: localize('voltCloud.new.link', "Volt Link"), iconClass: icon(Codicon.link),
					description: setup.link?.sidecarUrl && setup.link.sidecarSha256 ? localize('voltCloud.new.linkSet', "Direct and encrypted, no Tailscale") : localize('voltCloud.new.linkNone', "Set its download address in Settings"),
				}
				: setup.via === 'relay'
					? {
						action: 'relay', label: localize('voltCloud.new.relay', "Volt Relay"), iconClass: icon(Codicon.cloud),
						description: setup.relay.url?.replace(/^https?:\/\//, '') ?? localize('voltCloud.new.relayNone', "Not connected"),
					}
					: {
						action: 'tailscale', label: localize('voltCloud.new.tailscaleJoin', "Tailscale Key"), iconClass: icon(Codicon.key),
						description: setup.tailscale.join === 'oauthClient' ? localize('voltCloud.new.joinOAuth', "OAuth client")
							: setup.tailscale.join === 'authKey' ? localize('voltCloud.new.joinKey', "Auth key")
								: localize('voltCloud.new.joinNone', "Not set"),
					},
			{ action: 'recheck', label: localize('voltCloud.new.checkAgain', "Check Again"), iconClass: icon(Codicon.refresh) },
		);
		return items;
	}

	/** Does what a setup row stands for; resolves the checks to show next, when it changed something. */
	private async fix(item: IActionItem, setup: ICloudSetupStatus): Promise<INext | undefined> {
		switch (item.action) {
			case 'recheck':
				return next(this.cloud.getSetup(true));
			case 'method':
				return this.methodStep(setup);
			case 'tailscale':
				return this.tailscaleStep();
			case 'via':
				return this.viaStep(setup);
			case 'relay':
				return this.relayStep();
			case 'claude':
				return this.claudeStep(setup);
		}
		const check = item.check;
		if (check?.id === 'claude.token') {
			return this.claudeStep(setup);
		}
		if (!check || check.ok) {
			return undefined;
		}
		switch (check.id) {
			case 'relay.url':
				// Not connected: connect. Anything else (not public, not reachable, too old) is fixed outside Volt.
				return setup.relay.url ? next(this.cloud.getSetup(true)) : this.relayStep();
			case 'tailscale.join':
				return this.tailscaleStep();
			case 'tailscale.running':
				if (!setup.tailscale.installed) {
					await this.opener.open(URI.parse(TAILSCALE_DOWNLOAD_URL));
				}
				return next(this.cloud.getSetup(true));
			case 'aws.cli':
				await this.opener.open(URI.parse(AWS_CLI_INSTALL_URL));
				return undefined;
			case 'aws.identity':
			case 'ec2.describeInstanceTypes':
			case 'ec2.runInstances':
			case 'cloudformation.stack':
				return this.methodStep(setup);
		}
		return next(this.cloud.getSetup(true));
	}

	private get fixStep(): { step?: number; totalSteps?: number } {
		return this.totalSteps === 3 ? { step: 1, totalSteps: 3 } : {};
	}

	/** Volt Link, Volt Relay or Tailscale for new machines. */
	private async viaStep(setup: ICloudSetupStatus): Promise<INext | undefined> {
		const row = (via: CloudConnectVia, codicon: ThemeIcon): IActionItem => ({
			action: 'via', value: via,
			label: connectViaLabel(via),
			iconClass: via === setup.via ? icon(codicon, 'accent') : icon(codicon),
			description: via === setup.via ? localize('voltCloud.new.viaCurrent', "Selected") : via === 'link' ? localize('voltCloud.new.viaRecommended', "Recommended") : undefined,
			detail: via === 'relay' && !setup.relay.url
				? localize('voltCloud.new.viaRelayNone', "No Tailscale. Run volt-relay on a server you own, then connect Volt to it here.")
				: connectViaDescription(via),
		});
		const picked = await this.pick<IActionItem>({
			title: localize('voltCloud.new.viaTitle', "How Machines Connect"),
			...this.fixStep,
			placeholder: localize('voltCloud.new.viaPlaceholder', "How a new machine reaches this Mac"),
			back: true,
			items: Promise.resolve({ items: [row('link', Codicon.link), row('relay', Codicon.cloud), row('tailscale', Codicon.lock)] }),
		});
		if (picked === BACK || !picked) {
			return undefined;
		}
		const via: CloudConnectVia = picked.value === 'link' ? 'link' : picked.value === 'relay' ? 'relay' : 'tailscale';
		const status = this.cloud.setConnectVia(via);
		if (via === 'relay' && !setup.relay.url) {
			await status.catch(() => undefined);
			return await this.relayStep() ?? next(status);
		}
		return next(status);
	}

	/** Connect to Volt Relay… (the same flow as in Run on), then the checks again. */
	private async relayStep(): Promise<INext | undefined> {
		await this.commands.executeCommand(VOLT_RELAY_CONNECT_COMMAND);
		const state = await this.relay.getState().catch(() => undefined);
		return state?.url ? next(this.cloud.setRelay(state.url)) : undefined;
	}

	/**
	 * Claude Code on Volt Relay machines: a setup-token from `claude setup-token`, saved encrypted on
	 * this computer. Each launch hands it to that machine once, through SSM.
	 */
	private async claudeStep(setup: ICloudSetupStatus): Promise<INext | undefined> {
		const title = localize('voltCloud.new.claudeTitle', "Claude on New Machines");
		for (; ;) {
			const items: IActionItem[] = [
				{
					action: 'paste',
					label: setup.claude?.token ? localize('voltCloud.new.claudeReplace', "Replace the Setup Token") : localize('voltCloud.new.claudePaste', "Paste a Setup Token"),
					...claudeIcon(),
					description: 'sk-ant-oat01-…',
					detail: localize('voltCloud.new.claudePasteDetail', "Kept encrypted on this Mac. Each new machine gets it once, through SSM, and its runner signs Claude Code in with it."),
				},
				{
					action: 'create',
					label: localize('voltCloud.new.claudeCreate', "Create One in a Terminal…"),
					iconClass: icon(Codicon.terminal),
					description: CLAUDE_SETUP_TOKEN_COMMAND,
					detail: localize('voltCloud.new.claudeCreateDetail', "Runs claude setup-token: sign in with your Claude account, copy the token it prints, then paste it here."),
				},
			];
			if (setup.claude?.token) {
				items.push({
					action: 'remove',
					label: localize('voltCloud.new.claudeRemove', "Remove the Saved Token"),
					iconClass: icon(Codicon.trash),
					detail: localize('voltCloud.new.claudeRemoveDetail', "New machines start with Claude signed out. Machines already running keep theirs until they end."),
				});
			}
			const picked = await this.pick<IActionItem>({
				title,
				...this.fixStep,
				placeholder: localize('voltCloud.new.claudePlaceholder', "How Claude Code signs in on a new machine"),
				back: true,
				items: Promise.resolve({ items }),
			});
			if (picked === BACK || !picked) {
				return undefined;
			}
			if (picked.action === 'remove') {
				return next(this.cloud.setClaudeToken(undefined));
			}
			if (picked.action === 'create') {
				const created = await this.createClaudeToken(title);
				if (created === BACK) {
					continue;
				}
				if (!created) {
					return undefined;
				}
				if (created !== 'paste') {
					this.notifications.info(localize('voltCloud.new.claudeCaptured', "Claude setup token saved for new machines. It stays encrypted on this Mac."));
					return next(this.cloud.setClaudeToken(created));
				}
			}
			const token = await this.input({
				title,
				...this.fixStep,
				prompt: localize('voltCloud.new.claudePrompt', "Paste the token claude setup-token printed. It is kept encrypted on this Mac."),
				placeholder: 'sk-ant-oat01-…',
				password: true,
				validate: value => isClaudeSetupToken(value.replace(/\s+/g, '')) ? undefined : localize('voltCloud.new.claudeInvalid', "A setup token starts with sk-ant-oat and has nothing after it"),
			});
			// Pasted, or given up: the terminal that printed the token goes either way.
			this.closeClaudeShell();
			if (token === BACK) {
				continue;
			}
			return token ? next(this.cloud.setClaudeToken(token)) : undefined;
		}
	}

	/**
	 * Runs `claude setup-token` in a terminal and waits on it: the token is taken from the terminal
	 * the moment Claude prints it, so nothing has to be copied. Resolves the token, 'paste' when the
	 * user would rather paste it, BACK, or undefined when dismissed.
	 */
	private closeClaudeShell(): void {
		const shell = this.claudeShell;
		this.claudeShell = undefined;
		if (shell && !shell.isDisposed) {
			shell.clearBuffer();
			shell.dispose();
		}
	}

	private async createClaudeToken(title: string): Promise<string | 'paste' | Back | undefined> {
		let terminal: ITerminalInstance | undefined;
		try {
			terminal = await this.terminals.createTerminal({
				// Transient: the terminal prints the token, so a window reload must not bring it back.
				config: { name: localize('voltCloud.new.claudeTerminal', "Claude setup token"), isTransient: true },
			});
			this.claudeShell = terminal;
			this.terminals.setActiveInstance(terminal);
			await this.terminals.revealActiveTerminal();
			terminal.sendText(CLAUDE_SETUP_TOKEN_COMMAND, true);
		} catch {
			await this.clipboard.writeText(CLAUDE_SETUP_TOKEN_COMMAND);
			this.notifications.info(localize('voltCloud.new.claudeCopied', "Copied {0}. Run it in a terminal, then paste the token here.", CLAUDE_SETUP_TOKEN_COMMAND));
			return 'paste';
		}
		const shell = terminal;
		return new Promise(resolve => {
			const store = new DisposableStore();
			const picker = store.add(this.quickInput.createQuickPick<IActionItem>());
			picker.title = title;
			picker.step = this.fixStep.step;
			picker.totalSteps = this.fixStep.totalSteps;
			picker.placeholder = localize('voltCloud.new.claudeWaiting', "Sign in with Claude in your browser. Volt picks up the token when the terminal prints it.");
			picker.ignoreFocusOut = true;
			picker.sortByLabel = false;
			picker.busy = true;
			picker.buttons = [this.quickInput.backButton];
			picker.items = [
				{
					action: 'paste',
					label: localize('voltCloud.new.claudeDonePaste', "Done, Paste the Token"),
					...claudeIcon(),
					detail: localize('voltCloud.new.claudeDonePasteDetail', "When the terminal shows the token but Volt did not pick it up."),
				},
				{
					action: 'show',
					label: localize('voltCloud.new.claudeShow', "Show the Terminal"),
					iconClass: icon(Codicon.terminal),
					detail: localize('voltCloud.new.claudeShowDetail', "Where claude setup-token runs and prints the sign-in link."),
				},
			];
			let done = false;
			const finish = (value: string | 'paste' | Back | undefined) => {
				if (!done) {
					done = true;
					resolve(value);
					store.dispose();
					// Kept only for a paste: the token is read off it. Any other way out ends it.
					if (value !== 'paste') {
						this.closeClaudeShell();
					}
				}
			};
			// The last few KB of what Claude printed, without escape codes: the token is near the end.
			let output = '';
			store.add(shell.onData(data => {
				output = (output + removeAnsiEscapeCodes(data)).slice(-16_384);
				const token = findClaudeSetupToken(output);
				if (token) {
					// Saved now: the token does not stay on screen, or in the terminal's scrollback.
					finish(token);
				}
			}));
			store.add(shell.onExit(() => {
				picker.busy = false;
				picker.placeholder = localize('voltCloud.new.claudeExited', "claude setup-token ended. Paste the token if it printed one.");
			}));
			store.add(picker.onDidAccept(() => {
				const item = picker.selectedItems[0] ?? picker.activeItems[0];
				if (item?.action === 'paste') {
					finish('paste');
				} else if (item?.action === 'show') {
					this.terminals.setActiveInstance(shell);
					void this.terminals.revealActiveTerminal();
				}
			}));
			store.add(picker.onDidTriggerButton(() => finish(BACK)));
			store.add(picker.onDidHide(() => finish(undefined)));
			picker.show();
		});
	}

	/** How new machines join the tailnet: a pasted auth key, or an OAuth client that mints one per machine. */
	private async tailscaleStep(): Promise<INext | undefined> {
		const title = localize('voltCloud.new.tailscaleTitle', "Tailscale Key for New Machines");
		for (; ;) {
			const picked = await this.pick<IActionItem>({
				title,
				...this.fixStep,
				placeholder: localize('voltCloud.new.tailscalePlaceholder', "How a new machine joins your tailnet"),
				back: true,
				items: Promise.resolve({
					items: [
						{
							action: 'authKey',
							label: localize('voltCloud.new.pasteKey', "Paste an Auth Key"),
							iconClass: icon(Codicon.key),
							description: 'tskey-auth-…',
							detail: localize('voltCloud.new.pasteKeyDetail', "Quickest. One key, used for the next machine."),
						},
						{
							action: 'createKey',
							label: localize('voltCloud.new.createKey', "Create One in Tailscale…"),
							iconClass: icon(Codicon.linkExternal),
							detail: localize('voltCloud.new.createKeyDetail', "Opens Settings > Keys. Choose Generate auth key, copy it, then paste it here."),
						},
						{
							action: 'oauth',
							label: localize('voltCloud.new.oauth', "Use an OAuth Client"),
							iconClass: icon(Codicon.verified),
							detail: localize('voltCloud.new.oauthDetail', "Set once. Volt makes a one-off key for every machine (scope auth_keys, tag:volt-worker)."),
						},
					],
				}),
			});
			if (picked === BACK || !picked) {
				return undefined;
			}
			if (picked.action === 'createKey') {
				await this.opener.open(URI.parse(TAILSCALE_KEYS_URL));
				continue;
			}
			if (picked.action === 'authKey') {
				const key = await this.input({
					title,
					...this.fixStep,
					prompt: localize('voltCloud.new.keyPrompt', "Paste a Tailscale auth key (tskey-auth-…). It is kept encrypted on this Mac."),
					placeholder: 'tskey-auth-…',
					password: true,
					link: { tooltip: localize('voltCloud.new.createKeyTip', "Create One in Tailscale"), url: TAILSCALE_KEYS_URL },
					validate: value => /^tskey-auth-[A-Za-z0-9_-]+$/.test(value) ? undefined : localize('voltCloud.new.keyInvalid', "An auth key starts with tskey-auth-"),
				});
				if (key === BACK) {
					continue;
				}
				return key ? next(this.cloud.setTailscaleAuthKey(key)) : undefined;
			}
			const link = { tooltip: localize('voltCloud.new.createOAuthTip', "Create an OAuth Client in Tailscale"), url: TAILSCALE_OAUTH_URL };
			const required = (value: string) => value ? undefined : localize('voltCloud.new.required', "Enter a value");
			const clientId = await this.input({ title, ...this.fixStep, prompt: localize('voltCloud.new.clientId', "OAuth client ID"), link, validate: required });
			if (clientId === BACK) {
				continue;
			}
			if (!clientId) {
				return undefined;
			}
			const secret = await this.input({ title, ...this.fixStep, prompt: localize('voltCloud.new.clientSecret', "OAuth client secret (tskey-client-…). It is kept encrypted on this Mac."), placeholder: 'tskey-client-…', password: true, link, validate: required });
			if (secret === BACK) {
				continue;
			}
			return secret ? next(this.cloud.setTailscaleOAuthClient(clientId, secret)) : undefined;
		}
	}

	/** How Volt signs in to AWS. */
	private async methodStep(setup: ICloudSetupStatus): Promise<INext | undefined> {
		const title = localize('voltCloud.new.methodTitle', "AWS Sign-In");
		const current = (method: CloudConnectMethod) => setup.method === method ? localize('voltCloud.new.current', "Current") : undefined;
		for (; ;) {
			const picked = await this.pick<IActionItem>({
				title,
				...this.fixStep,
				placeholder: localize('voltCloud.new.methodPlaceholder', "How Volt reaches your AWS account"),
				back: true,
				items: Promise.resolve({
					items: [
						{
							action: 'cli', label: localize('voltCloud.new.cli', "AWS CLI Profile"), iconClass: icon(Codicon.terminal), description: current('cli'),
							detail: localize('voltCloud.new.cliDetail', "Uses the AWS CLI as it is signed in on this Mac: a profile, SSO or aws login."),
						},
						{
							action: 'cloudformation', label: localize('voltCloud.new.stack', "CloudFormation Role"), iconPath: cloudFormationIconPath(), description: current('cloudformation') ?? localize('voltCloud.new.recommended', "Recommended"),
							detail: localize('voltCloud.new.stackDetail', "A stack makes a narrow role only for Volt's machines; Volt signs in to it."),
						},
						{
							action: 'accessKeys', label: localize('voltCloud.new.keys', "Access Keys"), iconClass: icon(Codicon.key), description: current('accessKeys'),
							detail: localize('voltCloud.new.keysDetail', "An access key ID and secret you paste. Kept encrypted on this Mac."),
						},
						{
							action: 'deviceAgent', label: localize('voltCloud.new.device', "Volt Device Agent"), iconClass: icon(Codicon.deviceDesktop), description: current('deviceAgent'),
							detail: localize('voltCloud.new.deviceDetail', "A computer you already own runs Volt. No AWS account, and no new AWS machines."),
						},
					],
				}),
			});
			if (picked === BACK || !picked) {
				return undefined;
			}
			switch (picked.action) {
				case 'cli': {
					const profile = await this.profileStep(setup);
					if (profile === BACK) {
						continue;
					}
					return profile === undefined ? undefined : next(this.cloud.setMethod('cli', { profile }));
				}
				case 'accessKeys': {
					const id = await this.input({
						title, ...this.fixStep,
						prompt: localize('voltCloud.new.keyId', "AWS access key ID"),
						placeholder: 'AKIA…',
						validate: value => /^(AKIA|ASIA)[0-9A-Z]{16}$/.test(value) ? undefined : localize('voltCloud.new.keyIdInvalid', "An access key ID is AKIA or ASIA and 16 more letters or digits"),
					});
					if (id === BACK) {
						continue;
					}
					if (!id) {
						return undefined;
					}
					const secret = await this.input({
						title, ...this.fixStep,
						prompt: localize('voltCloud.new.keySecret', "AWS secret access key. It is kept encrypted on this Mac."),
						password: true,
						validate: value => value.length >= 30 ? undefined : localize('voltCloud.new.keySecretInvalid', "A secret access key is 40 characters"),
					});
					if (secret === BACK) {
						continue;
					}
					return secret ? next(this.cloud.setAccessKeys(id, secret)) : undefined;
				}
				case 'cloudformation': {
					const stack = await this.stackStep();
					if (stack === BACK) {
						continue;
					}
					return stack;
				}
				case 'deviceAgent':
					return next(this.cloud.setMethod('deviceAgent'));
			}
		}
	}

	private async profileStep(setup: ICloudSetupStatus): Promise<string | Back | undefined> {
		const active = setup.method === 'cli' ? setup.identity?.profile ?? '' : undefined;
		const items: IActionItem[] = [
			{ action: 'profile', value: '', label: localize('voltCloud.new.defaultProfile', "Default"), iconClass: icon(Codicon.account), description: localize('voltCloud.new.defaultProfileDetail', "The CLI's own default credentials") },
			...setup.profiles.filter(profile => profile !== 'default').map(profile => ({ action: 'profile', value: profile, label: profile, iconClass: icon(Codicon.account) })),
		];
		const picked = await this.pick<IActionItem>({
			title: localize('voltCloud.new.profileTitle', "AWS CLI Profile"),
			...this.fixStep,
			placeholder: setup.cli.installed
				? localize('voltCloud.new.profilePlaceholder', "The profile Volt runs the AWS CLI with")
				: localize('voltCloud.new.profileNoCli', "The AWS CLI is not installed yet; pick a profile for when it is"),
			back: true,
			items: Promise.resolve({ items, active: items.find(item => item.value === active) }),
		});
		return picked === BACK ? BACK : picked?.value;
	}

	private async stackStep(): Promise<INext | Back | undefined> {
		for (; ;) {
			const picked = await this.pick<IActionItem>({
				title: localize('voltCloud.new.stackTitle', "CloudFormation Role"),
				...this.fixStep,
				placeholder: localize('voltCloud.new.stackPlaceholder', "Create the Volt stack, then use it"),
				back: true,
				items: Promise.resolve({
					items: [
						{
							action: 'deploy', label: localize('voltCloud.new.stackDeploy', "Create the Stack with the AWS CLI"), iconClass: icon(Codicon.cloudUpload),
							detail: localize('voltCloud.new.stackDeployDetail', "Needs the AWS CLI signed in as a user who may create IAM roles. Takes a minute or two."),
						},
						{
							action: 'console', label: localize('voltCloud.new.stackConsole', "Create It in the AWS Console…"), iconClass: icon(Codicon.linkExternal),
							detail: localize('voltCloud.new.stackConsoleDetail', "Opens CloudFormation with the stack's name filled in; upload the template Volt wrote."),
						},
						{
							action: 'use', label: localize('voltCloud.new.stackUse', "Use the Stack"), iconClass: icon(Codicon.pass),
							detail: localize('voltCloud.new.stackUseDetail', "The stack exists: sign in through its role."),
						},
					],
				}),
			});
			if (picked === BACK) {
				return BACK;
			}
			if (!picked) {
				return undefined;
			}
			if (picked.action === 'console') {
				try {
					const stack = await this.cloud.cloudFormation();
					await this.clipboard.writeText(stack.templatePath);
					this.notifications.info(localize('voltCloud.new.stackTemplate', "The template is at {0} (path copied).", stack.templatePath));
					await this.opener.open(URI.parse(stack.consoleUrl));
				} catch (error) {
					this.notifications.error(toErrorMessage(error));
				}
				continue;
			}
			if (picked.action === 'deploy') {
				return next(this.cloud.deployCloudFormation().then(() => this.cloud.setMethod('cloudformation')));
			}
			return next(this.cloud.setMethod('cloudformation'));
		}
	}

	// Step 2: size

	private async sizeStep(setup: ICloudSetupStatus, prompt: string | undefined): Promise<ICloudInstanceType | Back | undefined> {
		interface ISizeItem extends IQuickPickItem { readonly size: ICloudInstanceType }
		const item = (size: ICloudInstanceType, recommended?: string): ISizeItem => ({
			size,
			label: size.type,
			...(recommended === undefined ? { iconClass: icon(CATEGORY_ICONS[size.category] ?? Codicon.vm) } : { iconPath: serverIconPath() }),
			description: describeInstanceType(size),
			detail: recommended || undefined,
		});
		const picked = await this.pick<ISizeItem>({
			title: localize('voltCloud.new.sizeTitle', "New AWS Machine: Size"),
			step: this.totalSteps - 1,
			totalSteps: this.totalSteps,
			placeholder: localize('voltCloud.new.sizePlaceholder', "Search sizes (t4g.large, 8 GiB, gpu)"),
			loading: localize('voltCloud.new.loadingSizes', "Loading sizes and prices in {0}…", setup.region),
			skeleton: 8,
			back: true,
			items: Promise.all([
				this.cloud.listInstanceTypes(setup.region),
				prompt?.trim() ? this.cloud.recommend(prompt, setup.region).catch(() => undefined) : Promise.resolve(undefined),
			]).then(([types, recommendation]) => {
				const items: (ISizeItem | IQuickPickSeparator)[] = [];
				const recommended = recommendation ? types.find(type => type.type === recommendation.type) : undefined;
				if (recommended && recommendation) {
					items.push({ type: 'separator', label: localize('voltCloud.new.recommendedFor', "Recommended for this prompt") }, item(recommended, recommendation.reason));
				}
				for (const group of groupInstanceTypes(types)) {
					items.push({ type: 'separator', label: categoryLabel(group.category) }, ...group.types.map(type => item(type)));
				}
				return { items, active: items.find((candidate): candidate is ISizeItem => candidate.type !== 'separator') };
			}),
		}).catch((error): Back => {
			this.notifications.error(localize('voltCloud.new.sizesFailed', "Could not list the sizes in {0}: {1}", setup.region, toErrorMessage(error)));
			return BACK;
		});
		return picked === BACK ? BACK : picked?.size;
	}

	// Step 3: region, lifetime, launch

	private async reviewStep(setup: ICloudSetupStatus, picked: ICloudInstanceType): Promise<INewMachineChoice | Back | undefined> {
		let type = picked;
		let region = setup.region;
		let hours = normalizeLifetimeHours(this.storage.getNumber(VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, StorageScope.APPLICATION));
		const title = localize('voltCloud.new.reviewTitle', "New AWS Machine: Region and Lifetime");
		const step = { step: this.totalSteps, totalSteps: this.totalSteps };
		/** A region change under way: the list waits for the size's price there. */
		let checking: Promise<void> | undefined;
		for (; ;) {
			let launch: IActionItem | undefined;
			const pending = checking;
			checking = undefined;
			const choice = await this.pick<IActionItem>({
				title,
				...step,
				placeholder: localize('voltCloud.new.reviewPlaceholder', "Launch, or change the region or the lifetime"),
				loading: pending ? localize('voltCloud.new.checkingRegion', "Checking the size and its price in the new region…") : undefined,
				skeleton: pending ? 3 : undefined,
				back: true,
				items: (pending ?? Promise.resolve()).then(() => {
					const price = formatHourly(type.pricePerHour);
					const ends = hours === VOLT_CLOUD_LIFETIME_NEVER
						? localize('voltCloud.new.endsNever', "runs until you remove it")
						: localize('voltCloud.new.endsAfter', "ends after {0}", lifetimeLabel(hours));
					launch = {
						action: 'launch',
						label: localize('voltCloud.new.launch', "Launch {0} in {1}", type.type, region),
						iconClass: icon(Codicon.rocket, 'accent'),
						description: price ? localize('voltCloud.new.about', "about {0}", price) : undefined,
						detail: localize('voltCloud.new.launchDetail', "{0} · {1}. AWS bills it by the hour.", describeInstanceType(type), ends),
					};
					return {
						items: [
							launch,
							{ type: 'separator', label: localize('voltCloud.new.options', "Options") },
							{ action: 'region', label: localize('voltCloud.new.region', "Region"), iconClass: icon(Codicon.globe), description: region },
							{ action: 'lifetime', label: localize('voltCloud.new.lifetime', "Lifetime"), iconClass: icon(Codicon.watch), description: lifetimeLabel(hours) },
						],
						active: launch,
					};
				}),
			});
			if (choice === BACK) {
				return BACK;
			}
			if (!choice) {
				return undefined;
			}
			if (choice.action === 'launch') {
				return { instanceType: type.type, region, hours };
			}
			if (choice.action === 'lifetime') {
				const items: IActionItem[] = VOLT_CLOUD_LIFETIME_HOURS.map(value => ({
					action: 'hours', value: String(value), label: lifetimeLabel(value),
					iconClass: value === VOLT_CLOUD_LIFETIME_NEVER ? icon(Codicon.circleSlash) : icon(Codicon.watch),
					description: value === VOLT_CLOUD_LIFETIME_NEVER ? localize('voltCloud.new.neverDetail', "It runs, and bills, until you remove it") : undefined,
					detail: undefined,
				}));
				const lifetime = await this.pick<IActionItem>({
					title: localize('voltCloud.new.lifetimeTitle', "Lifetime"), ...step, back: true,
					placeholder: localize('voltCloud.new.lifetimePlaceholder', "When the machine ends on its own"),
					items: Promise.resolve({ items, active: items.find(item => item.value === String(hours)) }),
				});
				if (lifetime !== BACK && lifetime) {
					hours = Number(lifetime.value);
				} else if (!lifetime) {
					return undefined;
				}
				continue;
			}
			const regions: IActionItem[] = (REGIONS.includes(setup.region) ? REGIONS : [setup.region, ...REGIONS]).map(value => ({
				action: 'region', value, label: value,
				iconClass: value === region ? icon(Codicon.location, 'accent') : icon(Codicon.globe),
				description: value === setup.region ? localize('voltCloud.new.defaultRegion', "Default") : undefined,
				detail: undefined,
			}));
			const moved = await this.pick<IActionItem>({
				title: localize('voltCloud.new.regionTitle', "Region"), ...step, back: true,
				placeholder: localize('voltCloud.new.regionPlaceholder', "Where the machine runs"),
				items: Promise.resolve({ items: regions, active: regions.find(item => item.value === region) }),
			});
			if (!moved) {
				return undefined;
			}
			if (moved === BACK || !moved.value || moved.value === region) {
				continue;
			}
			// The size's price, and whether it exists at all, depend on the region. The next list waits for it.
			const target = moved.value;
			const wanted = type.type;
			checking = this.cloud.listInstanceTypes(target).then(types => {
				const there = types.find(candidate => candidate.type === wanted);
				if (!there) {
					this.notifications.warn(localize('voltCloud.new.notInRegion', "{0} is not offered in {1}.", wanted, target));
					return;
				}
				type = there;
				region = target;
			}, error => {
				this.notifications.error(localize('voltCloud.new.sizesFailed', "Could not list the sizes in {0}: {1}", target, toErrorMessage(error)));
			});
		}
	}

	// The popover itself

	private pick<T extends IQuickPickItem>(o: IPickOptions<T>): Promise<T | Back | undefined> {
		return new Promise((resolve, reject) => {
			const store = new DisposableStore();
			const picker = store.add(this.quickInput.createQuickPick<T>({ useSeparators: true }));
			picker.title = o.title;
			picker.step = o.step;
			picker.totalSteps = o.totalSteps;
			picker.placeholder = o.loading ?? o.placeholder;
			// Stays while the user fetches a key from a browser.
			picker.ignoreFocusOut = true;
			picker.matchOnDescription = true;
			picker.matchOnDetail = true;
			picker.sortByLabel = false;
			picker.buttons = o.back ? [this.quickInput.backButton] : [];
			// One loading indicator: the placeholder rows when the popover has them, the progress bar otherwise.
			picker.busy = !o.skeleton;
			// A new popover shows the rows of the one before it until it gets its own: give it rows now,
			// placeholders while the list loads.
			const placeholders = o.skeleton ? skeletonItems(o.skeleton, o.loading ?? o.placeholder) as T[] : [];
			picker.items = placeholders;
			let done = false;
			const finish = (settle: () => void) => {
				if (!done) {
					done = true;
					settle();
					store.dispose();
				}
			};
			store.add(picker.onDidAccept(() => {
				const item = picker.selectedItems[0] ?? picker.activeItems[0];
				if (item && !placeholders.includes(item)) {
					finish(() => resolve(item));
				}
			}));
			store.add(picker.onDidTriggerButton(() => finish(() => resolve(BACK))));
			store.add(picker.onDidHide(() => finish(() => resolve(undefined))));
			picker.show();
			o.items.then(loaded => {
				if (done) {
					return;
				}
				if (loaded.auto) {
					const auto = loaded.auto;
					finish(() => resolve(auto));
					return;
				}
				picker.placeholder = o.placeholder;
				if (o.noHover) {
					for (const item of loaded.items) {
						if (item.type !== 'separator') {
							item.noHover = true;
						}
					}
				}
				picker.items = loaded.items;
				if (loaded.active) {
					picker.activeItems = [loaded.active];
				}
				picker.busy = false;
			}, error => finish(() => reject(error)));
		});
	}

	private input(o: IInputOptions): Promise<string | Back | undefined> {
		return new Promise(resolve => {
			const store = new DisposableStore();
			const box = store.add(this.quickInput.createInputBox());
			box.title = o.title;
			box.step = o.step;
			box.totalSteps = o.totalSteps;
			box.prompt = o.prompt;
			box.placeholder = o.placeholder;
			box.password = !!o.password;
			box.ignoreFocusOut = true;
			const linkButton: IQuickInputButton | undefined = o.link ? { iconClass: ThemeIcon.asClassName(Codicon.linkExternal), tooltip: o.link.tooltip } : undefined;
			box.buttons = linkButton ? [this.quickInput.backButton, linkButton] : [this.quickInput.backButton];
			let done = false;
			const finish = (value: string | Back | undefined) => {
				if (!done) {
					done = true;
					resolve(value);
					store.dispose();
				}
			};
			store.add(box.onDidChangeValue(() => box.validationMessage = undefined));
			store.add(box.onDidAccept(() => {
				const value = box.value.trim();
				const problem = o.validate(value);
				if (problem) {
					box.validationMessage = problem;
					return;
				}
				finish(value);
			}));
			store.add(box.onDidTriggerButton(button => {
				if (button === linkButton && o.link) {
					void this.opener.open(URI.parse(o.link.url));
				} else {
					finish(BACK);
				}
			}));
			store.add(box.onDidHide(() => finish(undefined)));
			box.show();
		});
	}
}
