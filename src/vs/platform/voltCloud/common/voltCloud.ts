/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/**
 * Cloud machines: disposable computers that run Volt's own agent server, launched and watched from
 * this Mac. The main process owns them (it runs the AWS CLI, Tailscale and SSH); windows ask it
 * over IPC. Nothing here carries a credential in a record: secrets live in the main process,
 * encrypted with the OS keychain, and leave it only as a short-lived connection for one machine.
 */
export const IVoltCloudService = createDecorator<IVoltCloudService>('voltCloudService');
export const VOLT_CLOUD_CHANNEL_NAME = 'voltCloud';

/** How Volt reaches the user's AWS account. */
export type CloudConnectMethod =
	/** A CloudFormation stack makes a narrow, tag-scoped role; Volt signs in to it. Recommended. */
	| 'cloudformation'
	/** The AWS CLI as it is set up on this Mac (a profile, SSO or `aws login`). */
	| 'cli'
	/** An access key and secret the user pastes; kept encrypted, used only as the CLI's env. Avoid. */
	| 'accessKeys'
	/** The user's own computer running `npx volt-run`; no AWS at all. */
	| 'deviceAgent';

/** How a new machine connects back to this computer. */
export type CloudConnectVia =
	/**
	 * Volt Link: this computer and the machine talk directly, end-to-end encrypted, through the
	 * `volt-link` sidecar (a relay only when no direct path opens). No Tailscale, no account. Recommended.
	 */
	| 'link'
	/** The machine connects out to the user's Volt Relay over TLS and pairs with a single-use code. No Tailscale. */
	| 'relay'
	/** The machine joins the user's tailnet; Volt reaches its server over it. */
	| 'tailscale';

export interface ICloudSetupCheck {
	readonly id: string;
	readonly label: string;
	readonly ok: boolean;
	/** What was found, in a few words ("2.31.32", "Denied", "Not set"). */
	readonly detail?: string;
	/** What to do when it is not ok, in one short line. */
	readonly fix?: string;
	/** The long explanation (the account's own words, the exact steps), for a hover. */
	readonly help?: string;
	/** A check that does not block launching (e.g. the outside reaper). */
	readonly optional?: boolean;
}

export interface ICloudIdentity {
	readonly account: string;
	readonly arn: string;
	readonly profile?: string;
	readonly region: string;
}

export interface ICloudSetupStatus {
	readonly method: CloudConnectMethod | undefined;
	readonly cli: { readonly installed: boolean; readonly version?: string; readonly supportsLogin: boolean };
	readonly identity?: ICloudIdentity;
	readonly profiles: readonly string[];
	readonly region: string;
	readonly tailscale: {
		readonly installed: boolean;
		readonly running: boolean;
		readonly tailnet?: string;
		/** How workers get their one-off join key. */
		readonly join: 'oauthClient' | 'authKey' | undefined;
	};
	/** The way in use: the user's choice, else Tailscale when its join key is set, else Volt Relay. */
	readonly via: CloudConnectVia;
	/** The relay this Volt is paired with, as the windows last reported it. */
	readonly relay: { readonly url?: string; readonly reachable: boolean };
	/** Volt Link: where a new machine gets the sidecar, and the relays it may fall back to. No secret. */
	readonly link?: ICloudLinkSettings;
	/** Whether a Claude setup-token is saved for new Volt Relay and Volt Link machines (never the token). */
	readonly claude: { readonly token: boolean };
	/**
	 * The desktop view of new machines (TailRemote, over the tailnet): whether the user wants it, and
	 * whether a launch can give it (a tailnet join key is set). Machines get it when both hold.
	 */
	readonly desktop?: { readonly enabled: boolean; readonly available: boolean };
	/** The checks of the way in use only. */
	readonly checks: readonly ICloudSetupCheck[];
	/** Every non-optional check passed. */
	readonly ready: boolean;
	readonly checkedAt: number;
}

/** What a new Volt Link machine installs the sidecar from. All public. */
export interface ICloudLinkSettings {
	/** Relay URLs (https) both ends use when no direct path opens; empty: the sidecar's default relays. */
	readonly relays: readonly string[];
	/** The https address of the `volt-link` sidecar tarball. */
	readonly sidecarUrl?: string;
	/** SHA-256 of that tarball, 64 hex characters. */
	readonly sidecarSha256?: string;
}

/** A Volt Link machine's link, as this computer last saw it. Its endpoint id is public. */
export interface ICloudMachineLink {
	/** The machine's link endpoint id. */
	readonly id: string;
	/** `direct`: peer to peer. `relay`: through a relay, still end-to-end encrypted. Unset: not connected. */
	readonly path?: 'direct' | 'relay';
	/** Round trip in milliseconds on that path. */
	readonly rttMs?: number;
}

export type CloudInstanceCategory = 'burstable' | 'general' | 'compute' | 'memory' | 'storage' | 'gpu';

export interface ICloudInstanceType {
	readonly type: string;
	readonly family: string;
	readonly category: CloudInstanceCategory;
	readonly vcpus: number;
	readonly memoryGiB: number;
	readonly arch: 'arm64' | 'x86_64';
	readonly gpu?: string;
	/** On-demand Linux USD per hour in the region, when the Price List API answered. */
	readonly pricePerHour?: number;
}

export interface ICloudRecommendation {
	readonly type: string;
	/** One sentence the picker shows next to it ("Builds and browser tests: 2 vCPU, 8 GiB"). */
	readonly reason: string;
	/** What the prompt asked for, as tags ("browser", "docker", "build"). */
	readonly signals: readonly string[];
}

export type CloudMachineState =
	| 'requested' | 'provisioning' | 'booting' | 'joining' | 'installing'
	| 'ready' | 'busy' | 'idle'
	| 'stopping' | 'stopped' | 'resuming'
	| 'terminating' | 'terminated' | 'failed';

export interface ICloudLaunchStep {
	readonly id: string;
	readonly label: string;
	readonly state: 'pending' | 'active' | 'done' | 'failed' | 'skipped';
	readonly startedAt?: number;
	readonly endedAt?: number;
	readonly note?: string;
}

export interface ICloudMachine {
	/** Short worker id, e.g. "w3f9a1c"; also the `worker` tag. */
	readonly id: string;
	/** Shown name, e.g. "AWS · t4g.large". */
	readonly name: string;
	readonly provider: 'aws' | 'device';
	readonly region?: string;
	readonly instanceType?: string;
	readonly instanceId?: string;
	readonly state: CloudMachineState;
	readonly error?: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	/** Hard expiry; enforced inside the VM, by the main process and (when allowed) by EventBridge. */
	readonly expiresAt?: number;
	/** How it connects; absent on machines from before the choice existed (Tailscale). */
	readonly via?: CloudConnectVia;
	/** Its tailnet name; with Volt Relay, the name its runner takes on the relay. */
	readonly tailnetHost?: string;
	readonly tailnetIp?: string;
	/** Volt Link machines: the machine's endpoint id and the path in use ("direct, 23 ms"). */
	readonly link?: ICloudMachineLink;
	/**
	 * Launched with a desktop view: a headless desktop session streamed by TailRemote, reachable at
	 * `tailnetHost` from devices on the same tailnet. A Volt Relay machine with it is on the tailnet too.
	 */
	readonly desktop?: boolean;
	readonly serverPort?: number;
	/** The folder chats use on the machine, e.g. /home/volt/work. */
	readonly workspacePath?: string;
	readonly pricePerHour?: number;
	/** The chat that launched it, if any. */
	readonly chatId?: string;
	readonly steps: readonly ICloudLaunchStep[];
	/** The chats that ran on it (reported by its windows), newest first; kept after it is gone. */
	readonly chats?: readonly ICloudMachineChat[];
}

/** A chat that ran on a machine, as its window last saw it. */
export interface ICloudMachineChat {
	/** The chat's id on the machine's Volt server. */
	readonly id: string;
	readonly title: string;
	readonly updatedAt: number;
	/** The project folder on the machine. */
	readonly workspacePath?: string;
	/** When it was last copied to this Mac's chat history. */
	readonly broughtHomeAt?: number;
}

export interface ICloudFetchChatsResult {
	/** The chats now in this Mac's history (ids as on the machine). */
	readonly chatIds: readonly string[];
	/** Chats that could not be copied, with why. */
	readonly failed: readonly { readonly id: string; readonly error: string }[];
}

export interface ICloudLaunchRequest {
	readonly instanceType: string;
	readonly region?: string;
	/** Hard lifetime in hours: 1 to 24, or 0 for none (the default: it runs until stopped or terminated, and has no `expiresAt`). */
	readonly hours?: number;
	readonly diskGiB?: number;
	readonly chatId?: string;
	/**
	 * With Volt Relay: a single-use runner pairing code the window got from the relay (POST
	 * /api/pairings). Kept encrypted until it is in SSM; never in the machine's record.
	 */
	readonly relayPairingCode?: string;
	/** The desktop view for this machine; unset: the setting (on by default). It needs a tailnet join key either way. */
	readonly desktop?: boolean;
	/** Same token, same machine: a retried launch never starts a second VM. */
	readonly idempotencyToken: string;
}

/**
 * How a window reaches one machine's Volt server. Short-lived; ask again on reconnect.
 *
 * Every address is this Mac's loopback: the main process keeps one tunnel per machine that
 * speaks TLS to the server's own listener (port + 2) and checks its certificate against the
 * SHA-256 pinned at install, so no token crosses plain HTTP to another address.
 */
export interface ICloudMachineConnection {
	/** ws://127.0.0.1:<tunnel port>/ws?voltTicket=<one-time ticket>: the agent protocol, with `token`. */
	readonly url: string;
	/** http://127.0.0.1:<tunnel port>: the server's pages and the VS Code remote server under /code. */
	readonly httpUrl: string;
	readonly tunnelPort: number;
	/** The server's owner token: the agent socket's first frame. */
	readonly token: string;
	/** The VS Code remote server's connection token (the handshake's `auth`). */
	readonly workbenchToken: string;
	readonly workspacePath: string;
	/** The machine's tailnet name, for display and dev-server URLs. */
	readonly host: string;
	/** The machine's tailnet address; `127.0.0.1` for a Volt Link machine (everything goes through loopback forwards). */
	readonly tailnetIp: string;
}

/** Where a machine's desktop shows: a page on the tailnet, so this computer must be on it. */
export interface ICloudDesktopAccess {
	/** TailRemote's page on the machine's tailnet name, with its token when it uses one. Open it as a top-level page (it refuses frames). */
	readonly url: string;
	/** The machine's tailnet name, e.g. `volt-w3f9a1c.tail1234.ts.net`. */
	readonly host: string;
}

/**
 * The tunnel serves a connection only when its first HTTP request carries a single-use ticket in
 * the query (`voltTicket=`). It strips the ticket and adds the machine's `volt-session` cookie
 * itself, so the paired device token never leaves the main process.
 */
export const VOLT_TUNNEL_TICKET_QUERY = 'voltTicket';

/**
 * Volt in a browser opens a machine under this path of the agent server it is signed in to
 * (`/machine/<id>/code/`): the server forwards to the machine over the pinned connection and signs
 * the requests in itself, so the page never holds the machine's session.
 */
export const VOLT_MACHINE_PROXY_PATH = '/machine';

/** The path a proxied machine's workbench is under in the browser (`/machine/<id>/code`), as the proxy tells the machine. */
export const VOLT_MACHINE_PROXY_PREFIX_HEADER = 'X-Forwarded-Prefix';

/** The machine a page under `/machine/<id>/` shows, from its path. */
export function machineIdOfProxyPath(pathname: string | undefined): string | undefined {
	return /^\/machine\/(w[0-9a-f]{6})(?:\/|$)/.exec(pathname ?? '')?.[1];
}

/**
 * The agent socket's token of a page whose server knows it by its session cookie alone (a machine's
 * page behind the proxy, and that page's connection home): the socket's upgrade carried the cookie.
 */
export const VOLT_SESSION_SOCKET_TOKEN = 'volt-session-cookie';

/** The methods of {@link IVoltCloudService} a browser page may call on the agent server (the owner's only). */
export const VOLT_CLOUD_REMOTE_METHODS: readonly (keyof IVoltCloudService)[] = [
	'getSetup', 'setMethod', 'setAccessKeys', 'setTailscaleOAuthClient', 'setTailscaleAuthKey', 'setConnectVia', 'setRelay', 'noteRelayRunner',
	'cloudFormation', 'deployCloudFormation', 'listInstanceTypes', 'recommend', 'listMachines', 'launch', 'stop', 'resume', 'terminate', 'extend',
	'agentSignInStatus', 'beginAgentSignIn', 'completeAgentSignIn', 'cancelAgentSignIn', 'fetchWorkspace', 'workspaceStatus', 'noteChats', 'fetchChats',
	'setClaudeToken', 'setLink', 'setDesktopView', 'desktopAccess',
];

/** Agents whose CLI signs in on the machine itself, with the provider's own flow. */
export type CloudAgent = 'claude';

export interface ICloudAgentSignIn {
	readonly signedIn: boolean;
	/** "Claude Max · you@example.com", or why it failed. */
	readonly detail?: string;
}

/** The remote authority of a machine window: `volt-machine+<id>`, as VS Code's `ssh-remote+<host>`. */
export const VOLT_MACHINE_AUTHORITY_PREFIX = 'volt-machine';

export function machineAuthority(id: string): string {
	return `${VOLT_MACHINE_AUTHORITY_PREFIX}+${id}`;
}

export function machineIdOfAuthority(authority: string | undefined): string | undefined {
	const match = authority ? /^volt-machine\+(w[0-9a-f]{6})$/.exec(authority) : null;
	return match?.[1];
}

export interface IVoltCloudService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeMachine: Event<ICloudMachine>;
	readonly onDidChangeSetup: Event<ICloudSetupStatus>;

	getSetup(refresh?: boolean): Promise<ICloudSetupStatus>;
	setMethod(method: CloudConnectMethod, options?: { readonly profile?: string; readonly region?: string }): Promise<ICloudSetupStatus>;
	/** Kept encrypted with the OS keychain; never written in the clear. */
	setAccessKeys(accessKeyId: string, secretAccessKey: string): Promise<ICloudSetupStatus>;
	/** Tailscale OAuth client with the auth_keys scope and tag:volt-worker: Volt mints one ephemeral key per worker. */
	setTailscaleOAuthClient(clientId: string, clientSecret: string): Promise<ICloudSetupStatus>;
	/** One one-off key for the next launch only. */
	setTailscaleAuthKey(authKey: string): Promise<ICloudSetupStatus>;
	/**
	 * The user's Claude setup-token (from `claude setup-token`) for new Volt Relay and Volt Link machines, kept
	 * encrypted on this computer; undefined removes it. Each launch puts it in SSM for that machine
	 * only, which reads it once for its runner.
	 */
	setClaudeToken(token: string | undefined): Promise<ICloudSetupStatus>;
	/** Volt Link, Volt Relay or Tailscale for new machines. Machines that already run keep their way. */
	setConnectVia(via: CloudConnectVia): Promise<ICloudSetupStatus>;
	/**
	 * Volt Link: where new machines download the sidecar (https, with its SHA-256) and the relays to
	 * fall back to. An omitted field keeps its value; an empty string or list clears it.
	 */
	setLink(link: { readonly relays?: readonly string[]; readonly sidecarUrl?: string; readonly sidecarSha256?: string }): Promise<ICloudSetupStatus>;
	/** Whether new machines get a desktop view (TailRemote over the tailnet) when a tailnet join key is set. On by default. */
	setDesktopView(enabled: boolean): Promise<ICloudSetupStatus>;
	/** The relay this Volt is paired with (its URL only, never a token), reported by a window. */
	setRelay(url: string | undefined): Promise<ICloudSetupStatus>;
	/** A window saw the machine's runner on the relay (online or not). Volt Relay machines only. */
	noteRelayRunner(id: string, online: boolean): Promise<void>;
	/** The stack template and the console page to create it from. */
	cloudFormation(): Promise<{ readonly template: string; readonly templatePath: string; readonly consoleUrl: string; readonly stackName: string }>;
	/** Creates the stack with the CLI when the account allows it. */
	deployCloudFormation(): Promise<ICloudSetupStatus>;

	listInstanceTypes(region?: string): Promise<readonly ICloudInstanceType[]>;
	recommend(prompt: string, region?: string): Promise<ICloudRecommendation>;

	listMachines(): Promise<readonly ICloudMachine[]>;
	launch(request: ICloudLaunchRequest): Promise<ICloudMachine>;
	stop(id: string): Promise<ICloudMachine>;
	resume(id: string): Promise<ICloudMachine>;
	terminate(id: string): Promise<ICloudMachine>;
	extend(id: string, hours: number): Promise<ICloudMachine>;
	connection(id: string): Promise<ICloudMachineConnection | undefined>;
	/**
	 * The page that shows a machine's desktop (TailRemote), for a machine launched with a desktop view.
	 * Reads TailRemote's own link over Tailscale SSH. Throws, in the user's terms, when Tailscale is
	 * not connected on this computer, the machine is not on the tailnet, or its desktop is not up.
	 */
	desktopAccess(id: string): Promise<ICloudDesktopAccess>;
	/** A fresh single-use ticket (60 s) for one more tunnel connection. */
	tunnelTicket(id: string): Promise<string>;
	/** Whether an agent's CLI on the machine is signed in (Claude Code: `claude auth status`). */
	agentSignInStatus(id: string, agent: CloudAgent): Promise<ICloudAgentSignIn>;
	/**
	 * Starts the agent's own sign-in on the machine in the background (Claude Code: `claude auth login`
	 * in a pseudo-terminal over Tailscale SSH) and returns the page the user signs in on. The login
	 * completes on the machine; Volt never stores what passes through.
	 */
	beginAgentSignIn(id: string, agent: CloudAgent): Promise<{ readonly url: string; readonly needsCode: boolean }>;
	/** Hands the code from the sign-in page to the waiting login on the machine. */
	completeAgentSignIn(id: string, agent: CloudAgent, code: string): Promise<ICloudAgentSignIn>;
	cancelAgentSignIn(id: string, agent: CloudAgent): Promise<void>;
	/**
	 * Makes one of the machine's loopback ports reachable on this Mac's loopback (the same port when
	 * it is free), over Tailscale SSH (Volt Link machines: over the link), as VS Code Remote forwards ports. Only the port asked for; the
	 * machine routes nothing else.
	 */
	forwardPort(id: string, remotePort: number): Promise<{ readonly localPort: number }>;
	/** Copies a folder from the machine to this Mac as a git bundle (commits included). */
	fetchWorkspace(id: string, remotePath: string, localPath: string): Promise<{ readonly localPath: string; readonly head: string; readonly files: number }>;
	/** Whether a folder on the machine has work that is not pushed (uncommitted changes or commits no remote has). */
	workspaceStatus(id: string, remotePath: string): Promise<{ readonly uncommitted: number; readonly unpushed: number; readonly hasRemote: boolean } | undefined>;
	/** Merges the chats a machine window saw into the machine's record (by id). */
	noteChats(id: string, chats: readonly ICloudMachineChat[]): Promise<void>;
	/**
	 * Copies chats (all of the machine's when `chatIds` is omitted) from the machine's Volt server into
	 * this Mac's chat history: the thread, its context and attachments, so they open here after the
	 * machine is gone. Chats already copied are refreshed.
	 */
	fetchChats(id: string, chatIds?: readonly string[]): Promise<ICloudFetchChatsResult>;
}
