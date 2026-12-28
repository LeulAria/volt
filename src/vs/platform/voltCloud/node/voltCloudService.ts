/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Cloud machines, owned by one process on this computer (the desktop's main process, or the agent
// server for Volt in a browser): it runs the AWS CLI, Tailscale and SSH, keeps the records (no
// secrets) in its own folder and the secrets encrypted beside them. Every state
// change is written to disk before the next thing is done to the machine, so a quit at any point
// leaves a record that the next start can reconcile with what AWS has.

import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { createConnection, createServer } from 'net';
import { createWriteStream, promises as fs } from 'fs';
import { gzipSync } from 'zlib';
import { homedir, hostname, tmpdir } from 'os';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import type { ICommonEncryptionService } from '../../encryption/common/encryptionService.js';
import { ILogService } from '../../log/common/log.js';
import { asArray, asNumber, asRecord, asString, at, reviveCatalog } from '../common/cloudCatalog.js';
import { checksForVia, cloudRelayUrl, describeLink, IRelayProbe, isConnectVia, isLinkSha256, linkChecks, linkRelays, linkSidecarUrl, parseLinkRelays, RELAY_RUNNER_FILES_PATH, relayCheck, resolveConnectVia } from '../common/cloudConnect.js';
import { bootstrapScript, CLOUD_ADMIN_USER, CLOUD_AGENT_USER, CLOUD_CLAUDE_TOKEN_FILE, CLOUD_CLAUDE_TOKEN_PARAMETER, CLOUD_LINK_KEY_PARAMETER, ICloudBootstrapLink, CLOUD_DESKTOP_ACCESS_FILE, CLOUD_DESKTOP_STATE_FILE, desktopViewerUrl, isClaudeSetupToken, CLOUD_EXPIRY_FILE, CLOUD_GUARD_COMMAND, CLOUD_JOIN_KEY_PARAMETER, CLOUD_RELAY_CODE_PARAMETER, CLOUD_SERVER_PORT, CLOUD_SERVER_TOKEN_FILE, CLOUD_STAGE_FILE, CLOUD_WORKSPACE_PATH, redactCredentials, scanForCredentials } from '../common/cloudBootstrap.js';
import { CLOUD_FABRIC_ENV, CLOUD_FABRIC_TAG, CLOUD_PARAMETER_ROOT, CLOUD_REAPER_ROLE, CLOUD_SCHEDULE_GROUP, CLOUD_STACK_NAME, CLOUD_WORKER_ROLE, cloudFormationTemplate, consoleUrl } from '../common/cloudFormation.js';
import { canTransition, CloudLaunchStepId, CloudMachinePatch, failCurrentStep, isLaunchingState, isTerminalState, isUsableState, newLaunchSteps, stepActive, stepDone, stepNote, transition } from '../common/cloudLifecycle.js';
import { recommendInstance } from '../common/cloudRecommend.js';
import { CloudConnectMethod, CloudConnectVia, CloudMachineState, ICloudIdentity, ICloudInstanceType, ICloudLaunchRequest, ICloudLaunchStep, ICloudMachine, ICloudMachineConnection, ICloudRecommendation, ICloudSetupCheck, ICloudSetupStatus, IVoltCloudService, VOLT_TUNNEL_TICKET_QUERY, CloudAgent, ICloudAgentSignIn, ICloudMachineChat, ICloudFetchChatsResult, ICloudDesktopAccess, ICloudLinkSettings, ICloudMachineLink } from '../common/voltCloud.js';
import { AwsCliError, fetchCatalog, findExecutable, IAwsOptions, IProcessResult, isAwsError, runAws, runProcess, toolPath } from './awsCli.js';
import { runHostGit } from '../../voltGit/node/hostGit.js';
import { pinnedRequest } from '../../voltListeners/node/listenerTls.js';
import { CloudSecretKey, CloudSecretStore, machineTokenKey, writeFileAtomic } from './cloudSecrets.js';
import { CloudTunnel, ICloudTunnelTarget } from './cloudTunnel.js';
import { CloudLink, CloudLinkConnection, linkSshArgs } from './cloudLink.js';
import { chatListScript, chatTarScript, parseChatList, planChatFetch } from '../common/cloudChats.js';
import { importChatArchive } from './cloudChatImport.js';
import { findPeer, mintAuthKey, peerIPv4, TAILSCALE_WORKER_TAG, tailscaleStatus } from './tailscale.js';

const SETUP_CACHE_MS = 60_000;
const CATALOG_CACHE_MS = 24 * 60 * 60 * 1000;
/** 0: no lifetime. The machine runs until it is stopped or terminated. */
const DEFAULT_HOURS = 0;
const MAX_HOURS = 24;
const DEFAULT_DISK_GIB = 30;
const LOGIN_MIN_VERSION = [2, 32, 0];
/** User-data up to this many bytes is sent as text; above it, gzipped (EC2's limit is 16384 bytes). */
const USER_DATA_PLAIN_MAX = 15_000;
const UBUNTU_AMI_PARAMETER = '/aws/service/canonical/ubuntu/server/24.04/stable/current';

interface ISettings {
	method?: CloudConnectMethod;
	profile?: string;
	region?: string;
	/** The stack's manager role, once the stack is known to exist. */
	roleArn?: string;
	/** What the last launch learned about the outside reaper ("scheduled", or why not). */
	reaper?: string;
	/** How new machines connect; unset: Tailscale when its join key is set, else Volt Relay. */
	via?: CloudConnectVia;
	/** The relay this Volt is paired with, as a window reported it. No token. */
	relayUrl?: string;
	/** Whether new machines get a desktop view when a tailnet join key is set; unset: yes. */
	desktop?: boolean;
	/** Volt Link: where a new machine downloads the sidecar (https), its SHA-256, and the relays. All public. */
	linkSidecarUrl?: string;
	linkSidecarSha256?: string;
	linkRelays?: string[];
}

/**
 * Where a machine answers from this computer: its tailnet address, or (Volt Link) the loopback
 * ports its link child listens on for the machine's sshd and its Volt server's TLS listener.
 */
type MachineAddress = string | { readonly machineId: string; readonly sshPort: number; readonly voltPort: number };

const LOOPBACK = '127.0.0.1';
const LINK_MACHINE_EXPIRY = 'A machine on Volt Link keeps the lifetime it was launched with (this computer has no administrator on it). Launch with Never to have no limit.';

/** A relay runner that was online this recently still counts as online (windows report every few seconds). */
const RELAY_ONLINE_MS = 45_000;
const RELAY_MACHINE = 'This machine connects through Volt Relay: it takes work from Run on, and has no window, terminal, port forwarding or file copy of its own.';
/** The single-use relay pairing code of a launch, until it is in SSM. */
const relayCodeKey = (id: string) => `machine.${id}.relayCode`;

/** What Volt made for a machine, to find and delete it later. No secret. */
interface IMachineInternal {
	idempotencyToken?: string;
	arch?: 'arm64' | 'x86_64';
	diskGiB?: number;
	hours?: number;
	securityGroupId?: string;
	/** Launched with the stack's shared worker role instead of a role of its own. */
	sharedRole?: boolean;
	reaper?: 'scheduled' | 'skipped';
	/** Found in the account, not launched by this Volt. */
	adopted?: boolean;
	/** Volt Relay machines: the relay the machine pairs with. */
	relayUrl?: string;
	/** Volt Relay and Volt Link machines: launched with the user's Claude setup-token (in SSM until the machine reads it). */
	claudeToken?: boolean;
	/** Volt Link machines: the relays the machine was told to fall back to (public URLs). */
	linkRelays?: string[];
	/** Volt Relay machines with a desktop view: a tailnet join key was put in SSM for it. */
	desktopKey?: boolean;
	/** The tailnet address whose old SSH host key was dropped for this machine's desktop. */
	desktopIp?: string;
	/** The server's TLS listener (its plain port answers on the machine's loopback only). */
	tlsPort?: number;
	/** SHA-256 of the server's certificate, base64url, read over SSH when the machine was set up. */
	pin?: string;
}

/** The secrets of one machine's server, beside its owner token. */
const deviceTokenKey = (id: string) => `machine.${id}.deviceToken`;
const workbenchTokenKey = (id: string) => `machine.${id}.workbenchToken`;

interface IMachineRecord {
	machine: ICloudMachine;
	internal: IMachineInternal;
}

/** The machine left the state an operation was working in (it was terminated meanwhile). */
class Superseded extends Error { }

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function message(error: unknown): string {
	return redactCredentials(error instanceof Error ? error.message : String(error));
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff) {
			return diff;
		}
	}
	return 0;
}

/** A path as one single-quoted shell word for the remote side. */
function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Where the host process keeps the machines, and how it encrypts their secrets. */
export interface IVoltCloudServiceOptions {
	/** The records, settings, known hosts and the encrypted secrets live here. */
	readonly dir: string;
	/** This computer's chat history (`agentSessions`), where a machine's chats are brought. */
	readonly chatHistoryRoot: string;
	/** The desktop: the OS keychain through Electron. The agent server: a key in its own secret storage. */
	readonly encryption: Pick<ICommonEncryptionService, 'encrypt' | 'decrypt'>;
	/** Volt's install or checkout folder: Volt Link's program (apps/volt-link) is found under it. */
	readonly appRoot: string;
}

export class VoltCloudService extends Disposable implements IVoltCloudService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeMachine = this._register(new Emitter<ICloudMachine>());
	readonly onDidChangeMachine: Event<ICloudMachine> = this._onDidChangeMachine.event;
	private readonly _onDidChangeSetup = this._register(new Emitter<ICloudSetupStatus>());
	readonly onDidChangeSetup: Event<ICloudSetupStatus> = this._onDidChangeSetup.event;

	private readonly dir: string;
	private readonly machinesFile: string;
	private readonly settingsFile: string;
	private readonly knownHostsFile: string;
	/** This computer's chat history (`agentSessions`), where a machine's chats are brought. */
	private readonly chatHistoryRoot: string;
	private readonly secrets: CloudSecretStore;
	/** This computer's side of Volt Link: its identity, and the sidecar that dials machines. */
	private readonly linkHost: CloudLink;
	/** One link child per Volt Link machine in use. */
	private readonly links = new Map<string, Promise<CloudLinkConnection>>();

	private settings: ISettings = {};
	private readonly records = new Map<string, IMachineRecord>();
	private readonly loaded: Promise<void>;
	private persistQueue: Promise<void> = Promise.resolve();

	private setup: ICloudSetupStatus | undefined;
	private setupInFlight: Promise<ICloudSetupStatus> | undefined;
	private readonly catalogs = new Map<string, Promise<readonly ICloudInstanceType[]>>();
	private assumed: { readonly roleArn: string; readonly env: Record<string, string>; readonly expiresAt: number } | undefined;
	private awsPath: string | undefined;
	private region: string | undefined;

	/** One operation per machine at a time (a second terminate waits for the first). */
	private readonly operations = new Map<string, Promise<unknown>>();
	private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** One loopback tunnel per machine in use, made on the first connection. */
	private readonly tunnels = new Map<string, CloudTunnel>();
	/** When a window last saw each Volt Relay machine's runner online. */
	private readonly relayOnline = new Map<string, number>();
	private disposed = false;

	constructor(
		options: IVoltCloudServiceOptions,
		protected readonly logService: ILogService,
	) {
		super();
		this.dir = options.dir;
		this.machinesFile = join(this.dir, 'machines.json');
		this.settingsFile = join(this.dir, 'settings.json');
		this.knownHostsFile = join(this.dir, 'known_hosts');
		this.chatHistoryRoot = options.chatHistoryRoot;
		this.secrets = new CloudSecretStore(join(this.dir, 'secrets.json'), options.encryption);
		this.linkHost = new CloudLink(join(this.dir, 'link'), CloudLink.sidecarPath(options.appRoot));

		this.loaded = this.load();
		// Nothing here talks to AWS at start, except to look after machines that are still alive.
		let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
		this.loaded.then(() => {
			if (!this.disposed && [...this.records.values()].some(record => !isTerminalState(record.machine.state))) {
				reconcileTimer = setTimeout(() => this.reconcile().catch(error => this.logService.warn(`[volt cloud] could not reconcile machines: ${message(error)}`)), 5_000);
			}
		});
		this._register({
			dispose: () => {
				this.disposed = true;
				clearTimeout(reconcileTimer);
				for (const timer of this.expiryTimers.values()) {
					clearTimeout(timer);
				}
				this.expiryTimers.clear();
				for (const tunnel of this.tunnels.values()) {
					tunnel.dispose();
				}
				this.tunnels.clear();
				for (const opening of this.links.values()) {
					opening.then(link => link.dispose(), () => undefined);
				}
				this.links.clear();
			}
		});
	}

	// --- records

	private async load(): Promise<void> {
		try {
			const settings = asRecord(JSON.parse(await fs.readFile(this.settingsFile, 'utf8')));
			const method = settings?.['method'];
			this.settings = {
				method: method === 'cloudformation' || method === 'cli' || method === 'accessKeys' || method === 'deviceAgent' ? method : undefined,
				profile: asString(settings?.['profile']),
				region: asString(settings?.['region']),
				roleArn: asString(settings?.['roleArn']),
				reaper: asString(settings?.['reaper']),
				via: isConnectVia(settings?.['via']) ? settings['via'] : undefined,
				relayUrl: asString(settings?.['relayUrl']),
				...(typeof settings?.['desktop'] === 'boolean' ? { desktop: settings['desktop'] } : {}),
				linkSidecarUrl: asString(settings?.['linkSidecarUrl']),
				linkSidecarSha256: asString(settings?.['linkSidecarSha256']),
				linkRelays: linkRelays(asArray(settings?.['linkRelays']).filter((url): url is string => typeof url === 'string')),
			};
		} catch {
			// no settings yet
		}
		try {
			for (const entry of asArray(at(JSON.parse(await fs.readFile(this.machinesFile, 'utf8')), 'machines'))) {
				const machine = asRecord(at(entry, 'machine'));
				const id = asString(machine?.['id']);
				if (machine && id && typeof machine['state'] === 'string' && Array.isArray(machine['steps'])) {
					this.records.set(id, { machine: machine as unknown as ICloudMachine, internal: (asRecord(at(entry, 'internal')) ?? {}) as IMachineInternal });
				}
			}
		} catch {
			// no machines yet
		}
	}

	private persist(): Promise<void> {
		const run = this.persistQueue.then(() => writeFileAtomic(this.machinesFile, JSON.stringify({ version: 1, machines: [...this.records.values()] }, undefined, '\t')));
		this.persistQueue = run.catch(error => this.logService.error(`[volt cloud] could not save machines.json: ${message(error)}`));
		return run;
	}

	private async saveSettings(change: Partial<ISettings>): Promise<void> {
		this.settings = { ...this.settings, ...change };
		await writeFileAtomic(this.settingsFile, JSON.stringify(this.settings, undefined, '\t'));
	}

	private record(id: string): IMachineRecord {
		const record = this.records.get(id);
		if (!record) {
			throw new Error(`There is no cloud machine "${id}".`);
		}
		return record;
	}

	/** Changes a machine, writes it to disk, then tells the windows. */
	private async change(id: string, update: (machine: ICloudMachine) => ICloudMachine, internal?: Partial<IMachineInternal>): Promise<ICloudMachine> {
		const record = this.record(id);
		record.machine = update(record.machine);
		if (internal) {
			record.internal = { ...record.internal, ...internal };
		}
		if (!isUsableState(record.machine.state)) {
			this.closeTunnel(id);
		}
		await this.persist();
		this._onDidChangeMachine.fire(record.machine);
		return record.machine;
	}

	private closeTunnel(id: string): void {
		this.tunnels.get(id)?.dispose();
		this.tunnels.delete(id);
	}

	// --- Volt Link

	/** What new Volt Link machines install and fall back to: the test rig's environment, else the settings. */
	private linkSettings(): ICloudLinkSettings {
		const relays = process.env['VOLT_LINK_RELAYS'] !== undefined ? parseLinkRelays(process.env['VOLT_LINK_RELAYS']) : linkRelays(this.settings.linkRelays);
		const sidecarUrl = process.env['VOLT_LINK_SIDECAR_URL'] || this.settings.linkSidecarUrl;
		const sidecarSha256 = (process.env['VOLT_LINK_SIDECAR_SHA256'] || this.settings.linkSidecarSha256)?.trim().toLowerCase();
		return { relays, ...(sidecarUrl ? { sidecarUrl } : {}), ...(sidecarSha256 ? { sidecarSha256 } : {}) };
	}

	private linkReady(): boolean {
		const link = this.linkSettings();
		return !!linkSidecarUrl(link.sidecarUrl) && isLinkSha256(link.sidecarSha256);
	}

	/** A Volt Link machine's SSH key and host key, in a folder of its own that only the user reads. */
	private linkKeys(id: string): { readonly dir: string; readonly keyFile: string; readonly knownHostsFile: string } {
		const dir = join(this.dir, 'keys', id);
		return { dir, keyFile: join(dir, 'id_ed25519'), knownHostsFile: join(dir, 'known_hosts') };
	}

	/**
	 * A new ed25519 key pair for one machine. The private half stays in its 0600 file here (ssh reads
	 * it from there; it is never in a record, an argument or a log); the public half is returned.
	 */
	private async createSshKey(id: string): Promise<string> {
		const { dir, keyFile } = this.linkKeys(id);
		await fs.rm(dir, { recursive: true, force: true });
		await fs.mkdir(dir, { recursive: true, mode: 0o700 });
		await fs.chmod(join(this.dir, 'keys'), 0o700);
		const made = await runProcess('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `volt-${id}`, '-f', keyFile], { timeoutMs: 20_000, env: { ...process.env, PATH: toolPath() } });
		if (made.code !== 0) {
			throw new Error(`The SSH key for the machine could not be made: ${redactCredentials(made.stderr.trim().split('\n').pop() ?? 'ssh-keygen failed')}`);
		}
		await fs.chmod(keyFile, 0o600);
		const [type, key] = (await fs.readFile(`${keyFile}.pub`, 'utf8')).trim().split(/\s+/);
		if (type !== 'ssh-ed25519' || !key) {
			throw new Error('ssh-keygen did not make an ed25519 key.');
		}
		return `${type} ${key}`;
	}

	/** The machine's link child, started on first use. One that ended is replaced on the next call. */
	private link(id: string): Promise<CloudLinkConnection> {
		const existing = this.links.get(id);
		if (existing) {
			return existing;
		}
		const open = async (): Promise<CloudLinkConnection> => {
			const record = this.record(id);
			const linkId = record.machine.link?.id;
			if (!linkId || this.disposed) {
				throw new Error('This machine has no Volt Link.');
			}
			const label = `Volt on ${hostname().replace(/\.local$/, '').replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 50) || 'this computer'}`;
			const connection = await this.linkHost.connect(linkId, record.internal.linkRelays ?? [], label, text => this.logService.info(`[volt cloud] ${id}: ${text}`));
			if (this.links.get(id) !== opening) {
				connection.dispose();
				throw new Error('The machine is not running.');
			}
			connection.onDidChangePath(() => this.noteLink(id, connection));
			connection.onDidClose(reason => {
				if (this.links.get(id) === opening) {
					this.logService.warn(`[volt cloud] ${id}: Volt Link ended: ${redactCredentials(reason)}`);
					this.links.delete(id);
					// Its loopback ports are gone with it; the next use dials again.
					this.closeTunnel(id);
					this.noteLink(id, undefined);
				}
			});
			return connection;
		};
		const opening = open();
		this.links.set(id, opening);
		opening.catch(() => {
			if (this.links.get(id) === opening) {
				this.links.delete(id);
			}
		});
		return opening;
	}

	private closeLink(id: string): void {
		const opening = this.links.get(id);
		this.links.delete(id);
		opening?.then(link => link.dispose(), () => undefined);
		this.closeTunnel(id);
		this.noteLink(id, undefined);
	}

	/** Keeps the machine's record in step with its link ("direct, 23 ms"). Small moves of the round trip are not written. */
	private noteLink(id: string, connection: CloudLinkConnection | undefined): void {
		const record = this.records.get(id);
		const before = record?.machine.link;
		if (!record || !before || this.disposed) {
			return;
		}
		const path = connection?.path;
		const rttMs = path && connection?.rttMs !== undefined ? Math.round(connection.rttMs) : undefined;
		if (before.path === path && (rttMs === before.rttMs || (rttMs !== undefined && before.rttMs !== undefined && Math.abs(rttMs - before.rttMs) < Math.max(5, before.rttMs * 0.2)))) {
			return;
		}
		const next: ICloudMachineLink = { id: before.id, ...(path ? { path } : {}), ...(rttMs !== undefined ? { rttMs } : {}) };
		this.change(id, machine => ({ ...machine, link: next })).catch(error => this.logService.warn(`[volt cloud] ${id}: could not record its link: ${message(error)}`));
	}

	/** Where a machine answers. Throws, in the user's terms, when it does not (or has no way in). */
	private async address(id: string, states: (state: CloudMachineState) => boolean = isUsableState): Promise<MachineAddress> {
		const machine = this.record(id).machine;
		if (machine.via === 'relay') {
			throw new Error(RELAY_MACHINE);
		}
		if (!states(machine.state)) {
			throw new Error('The machine is not running.');
		}
		if (machine.via === 'link') {
			const link = await this.link(id);
			const [sshPort, voltPort] = await Promise.all([link.port('ssh'), link.port('volt')]);
			return { machineId: id, sshPort, voltPort };
		}
		if (!machine.tailnetIp) {
			throw new Error('The machine is not running.');
		}
		return machine.tailnetIp;
	}

	private move(id: string, next: CloudMachineState, patch?: CloudMachinePatch, internal?: Partial<IMachineInternal>): Promise<ICloudMachine> {
		return this.change(id, machine => transition(machine, next, patch), internal);
	}

	private steps(id: string, update: (steps: readonly ICloudLaunchStep[]) => ICloudLaunchStep[]): Promise<ICloudMachine> {
		return this.change(id, machine => ({ ...machine, steps: update(machine.steps), updatedAt: Date.now() }));
	}

	/** Runs one operation on a machine after the one before it. */
	private exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
		const run = (this.operations.get(id) ?? Promise.resolve()).catch(() => undefined).then(operation);
		const tail = run.catch(() => undefined).finally(() => {
			if (this.operations.get(id) === tail) {
				this.operations.delete(id);
			}
		});
		this.operations.set(id, tail);
		return run;
	}

	// --- the AWS CLI

	private async awsFile(): Promise<string> {
		this.awsPath ??= await findExecutable('aws');
		return this.awsPath ?? 'aws';
	}

	/** The account as the user set it up: a profile, or the pasted keys. */
	private async baseOptions(): Promise<IAwsOptions> {
		const base: IAwsOptions = { file: await this.awsFile(), log: text => this.logService.info(text) };
		if (this.settings.method === 'accessKeys') {
			const [id, secret] = await Promise.all([this.secrets.get(CloudSecretKey.AwsAccessKeyId), this.secrets.get(CloudSecretKey.AwsSecretAccessKey)]);
			if (!id || !secret) {
				throw new AwsCliError({ kind: 'noCredentials', message: 'No AWS access key is stored.' });
			}
			return { ...base, env: { AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret } };
		}
		return this.settings.profile ? { ...base, profile: this.settings.profile } : base;
	}

	/** What launches run as: the stack's manager role when that is the method, else the base. */
	private async options(): Promise<IAwsOptions> {
		const base = await this.baseOptions();
		const roleArn = this.settings.method === 'cloudformation' ? this.settings.roleArn : undefined;
		if (!roleArn) {
			return base;
		}
		if (!this.assumed || this.assumed.roleArn !== roleArn || this.assumed.expiresAt - Date.now() < 5 * 60_000) {
			const answer = await runAws(['sts', 'assume-role', '--role-arn', roleArn, '--role-session-name', 'volt-desktop', '--duration-seconds', '3600'], base);
			const id = asString(at(answer, 'Credentials', 'AccessKeyId'));
			const secret = asString(at(answer, 'Credentials', 'SecretAccessKey'));
			const token = asString(at(answer, 'Credentials', 'SessionToken'));
			if (!id || !secret || !token) {
				throw new Error('AWS did not return credentials for the Volt role.');
			}
			this.assumed = { roleArn, env: { AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret, AWS_SESSION_TOKEN: token }, expiresAt: Date.now() + 3600_000 };
		}
		return { file: base.file, log: base.log, env: this.assumed.env };
	}

	private async aws(args: readonly string[], o: { readonly region?: string; readonly text?: boolean; readonly timeoutMs?: number; readonly base?: boolean } = {}): Promise<unknown> {
		const options = o.base ? await this.baseOptions() : await this.options();
		return runAws(args, { ...options, region: o.region ?? await this.defaultRegion(), text: o.text, timeoutMs: o.timeoutMs });
	}

	/** The region launches use: the chosen one, the environment's, the profile's, then us-east-1. */
	private async defaultRegion(): Promise<string> {
		if (this.settings.region) {
			return this.settings.region;
		}
		if (!this.region) {
			let configured = process.env['AWS_REGION'] || process.env['AWS_DEFAULT_REGION'];
			if (!configured && this.settings.method !== 'accessKeys') {
				try {
					const base = await this.baseOptions();
					configured = String(await runAws(['configure', 'get', 'region'], { ...base, text: true, log: undefined, timeoutMs: 10_000 })).trim();
				} catch {
					configured = undefined;
				}
			}
			this.region = configured && /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(configured) ? configured : 'us-east-1';
		}
		return this.region;
	}

	// --- setup

	async getSetup(refresh?: boolean): Promise<ICloudSetupStatus> {
		await this.loaded;
		if (!refresh && this.setup && Date.now() - this.setup.checkedAt < SETUP_CACHE_MS) {
			return this.setup;
		}
		this.setupInFlight ??= this.checkSetup().then(status => {
			this.setup = status;
			this._onDidChangeSetup.fire(status);
			return status;
		}).finally(() => this.setupInFlight = undefined);
		return this.setupInFlight;
	}

	private async checkSetup(): Promise<ICloudSetupStatus> {
		const method = this.settings.method;
		const needsAws = method !== 'deviceAgent';
		const checks: ICloudSetupCheck[] = [];
		const denied = (error: unknown) => isAwsError(error, 'denied') ? `denied: ${error.action ?? 'this action'}` : message(error);

		// The CLI itself.
		this.awsPath = await findExecutable('aws');
		let version: string | undefined;
		if (this.awsPath) {
			const result = await runProcess(this.awsPath, ['--version'], { timeoutMs: 15_000, env: { ...process.env, PATH: toolPath() } });
			version = /aws-cli\/(\d+\.\d+\.\d+)/.exec(`${result.stdout} ${result.stderr}`)?.[1];
		}
		const installed = !!this.awsPath && !!version;
		const supportsLogin = !!version && compareVersions(version.split('.').map(Number), LOGIN_MIN_VERSION) >= 0;
		checks.push({
			id: 'aws.cli', label: 'AWS CLI', ok: installed, optional: !needsAws,
			...(installed ? { detail: version } : { detail: 'Not installed', fix: 'Run "brew install awscli", then Check Again', help: 'Install the AWS CLI: run "brew install awscli", or download it from https://aws.amazon.com/cli/. Then choose Check Again.' }),
		});

		this.region = undefined;
		const region = await this.defaultRegion();
		const [tailscale, profiles, hasOAuth, hasAuthKey] = await Promise.all([
			tailscaleStatus(),
			installed ? this.aws(['configure', 'list-profiles'], { text: true, base: true, timeoutMs: 10_000 }).then(text => String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean), () => []) : Promise.resolve([]),
			Promise.all([this.secrets.has(CloudSecretKey.TailscaleOAuthClientId), this.secrets.has(CloudSecretKey.TailscaleOAuthClientSecret)]).then(([id, secret]) => id && secret),
			this.secrets.has(CloudSecretKey.TailscaleAuthKey),
		]);

		let identity: ICloudIdentity | undefined;
		if (installed) {
			// Who Volt is in the account.
			try {
				const who = await this.aws(['sts', 'get-caller-identity'], { base: true, timeoutMs: 20_000 });
				const account = asString(at(who, 'Account'));
				const arn = asString(at(who, 'Arn'));
				if (account && arn) {
					identity = { account, arn, region, ...(this.settings.profile ? { profile: this.settings.profile } : {}) };
				}
				const maskedArn = arn?.replace(/(\d{8})(\d{4})/, (_m, _hidden: string, last: string) => `${String.fromCharCode(0x2022).repeat(3)}${last}`);
				checks.push({
					id: 'aws.identity', label: 'Signed in to AWS', ok: !!identity, optional: !needsAws,
					detail: account && arn ? `${String.fromCharCode(0x2022).repeat(3)}${account.slice(-4)} ${String.fromCharCode(0xb7)} ${arn.split(/[:/]/).pop()}` : 'No identity',
					...(maskedArn ? { help: maskedArn } : {}),
				});
			} catch (error) {
				const kind = isAwsError(error) ? error.kind : 'other';
				const login = `${supportsLogin ? 'aws login' : 'aws sso login'}${this.settings.profile ? ` --profile ${this.settings.profile}` : ''}`;
				const fix = method === 'accessKeys'
					? 'Paste an access key ID and secret'
					: kind === 'expiredToken'
						? `Run "${login}", then Check Again`
						: `Run "${supportsLogin ? 'aws login' : 'aws configure'}", then Check Again`;
				const help = method === 'accessKeys'
					? 'Paste an access key id and secret access key of an IAM user, or choose another way to connect.'
					: kind === 'expiredToken'
						? `Your AWS session has expired. Run "${login}" in a terminal, then choose Check Again.`
						: `Sign in with the AWS CLI: run "${supportsLogin ? 'aws login' : 'aws configure'}" in a terminal (or "aws configure sso" for IAM Identity Center), then choose Check Again.`;
				checks.push({
					id: 'aws.identity', label: 'Signed in to AWS', ok: false, optional: !needsAws,
					detail: kind === 'noCredentials' ? 'No credentials' : kind === 'expiredToken' ? 'Session expired' : 'Failed',
					fix, help: kind === 'noCredentials' || kind === 'expiredToken' ? help : `${help}\n\n${message(error)}`,
				});
			}
		}
		checks.push({ id: 'aws.region', label: 'Region', ok: true, optional: !needsAws, detail: region });

		if (identity) {
			const [stack, describe, run, workerRole] = await Promise.all([
				this.checkStack(region),
				this.aws(['ec2', 'describe-instance-types', '--instance-types', 't3.medium'], { region }).then(() => undefined, error => error),
				this.checkRunInstances(region),
				this.aws(['iam', 'get-role', '--role-name', CLOUD_WORKER_ROLE], { base: true }).then(() => 'exists', error => isAwsError(error, 'notFound') ? 'missing' : denied(error)),
			]);
			checks.push(describe === undefined
				? { id: 'ec2.describeInstanceTypes', label: 'List instance types', ok: true, detail: 'Allowed' }
				: { id: 'ec2.describeInstanceTypes', label: 'List instance types', ok: false, detail: isAwsError(describe, 'denied') ? 'Denied' : 'Failed', fix: 'Allow ec2:DescribeInstanceTypes, or use the Volt stack', help: `${denied(describe)}\n\nAllow ec2:DescribeInstanceTypes and ec2:DescribeInstanceTypeOfferings for this AWS user, or create the Volt stack (Recommended) and connect with it.` });
			checks.push(run);
			const usesStack = method === 'cloudformation';
			checks.push({
				id: 'iam.createRole', label: 'Role for each machine', ok: true, optional: true,
				detail: usesStack ? (workerRole === 'exists' ? 'Role exists' : workerRole === 'missing' ? 'Role missing' : 'Not checked') : 'Checked at first launch',
				help: usesStack
					? `${CLOUD_WORKER_ROLE}: ${workerRole}`
					: 'iam:CreateRole cannot be tested without creating a role; the first launch will tell.',
			});
			checks.push({
				id: 'cloudformation.stack', label: 'Volt stack (CloudFormation)', ok: stack.exists, optional: !usesStack,
				detail: stack.detail,
				...(stack.exists ? {} : {
					fix: stack.denied ? 'Ask the account owner to create the stack' : 'Create the role under Connect AWS',
					help: stack.denied
						? `This AWS user may not use CloudFormation (${stack.why ?? stack.detail}). Ask the account owner to create the "${CLOUD_STACK_NAME}" stack from the template, or connect with the AWS CLI instead.`
						: `${stack.why ? `${stack.why}\n\n` : ''}Create the "${CLOUD_STACK_NAME}" stack: choose Deploy with AWS CLI under Connect AWS, or upload the template in the AWS console.`
				}),
			});
			checks.push({
				id: 'scheduler.reaper', label: 'Stop timer outside this Mac', ok: this.settings.reaper === undefined || this.settings.reaper === 'scheduled', optional: true,
				detail: this.settings.reaper === undefined ? 'Not tried yet' : this.settings.reaper === 'scheduled' ? 'Scheduled' : this.settings.reaper.includes('denied') ? 'Denied' : 'Skipped',
				...(this.settings.reaper && this.settings.reaper !== 'scheduled'
					? { fix: 'Allow scheduler:CreateSchedule, or use the Volt stack', help: `${this.settings.reaper}\n\nAllow iam:PassRole to scheduler.amazonaws.com and scheduler:CreateSchedule for this AWS user, or create the Volt stack. Without it a machine with a lifetime still powers itself off at its expiry, and Volt ends it while it is open.` }
					: { help: 'AWS ends a machine at its expiry even when Volt is closed. Machines with a lifetime also power themselves off at their expiry. A machine set to Never has no timer.' }),
			});
		}

		// The relay: a machine with no inbound rule connects out to it.
		const join = hasOAuth ? 'oauthClient' : hasAuthKey ? 'authKey' : undefined;
		const via = resolveConnectVia(this.settings.via, join, this.linkReady());
		const relayUrl = this.settings.relayUrl;
		const probe = via === 'relay' && cloudRelayUrl(relayUrl) ? await this.probeRelay(cloudRelayUrl(relayUrl)!) : undefined;
		checks.push(relayCheck(relayUrl, probe, !needsAws));
		// Volt Link: the sidecar on this computer, and the one a new machine downloads.
		const linkSettings = this.linkSettings();
		checks.push(...linkChecks(linkSettings, { found: await this.linkHost.available(), path: this.linkHost.sidecar }, !needsAws));
		// Claude on a relay machine: the runner has no window to sign in from, so it takes a setup-token.
		// On a Volt Link machine the token is optional: signing in from the machine's window works too.
		const hasClaudeToken = await this.secrets.has(CloudSecretKey.ClaudeToken);
		if (via === 'relay' || via === 'link') {
			checks.push({
				id: 'claude.token', label: 'Claude on new machines', ok: hasClaudeToken, optional: true,
				detail: hasClaudeToken ? 'Setup token saved' : 'Not signed in',
				...(hasClaudeToken
					? { help: `Each new machine gets this token once, through SSM, for its ${via === 'link' ? 'Volt server' : 'runner'}. Claude Code runs there signed in to your account.` }
					: {
						fix: 'Add a Claude token (claude setup-token)',
						help: via === 'link'
							? 'Run "claude setup-token" in a terminal, sign in, and paste the token it prints. Each new machine gets it once, through SSM. Without it you sign in to Claude from the machine\'s window.'
							: 'Run "claude setup-token" in a terminal, sign in, and paste the token it prints. Each new machine gets it once, through SSM. Without it, Run on lists the machine with Claude signed out.',
					}),
			});
		}

		// The desktop view of a relay machine: the one thing that still needs the tailnet.
		const wantsDesktop = this.settings.desktop !== false;
		if (via === 'relay') {
			const ok = wantsDesktop && !!join && tailscale.running;
			checks.push({
				id: 'desktop.tailnet', label: 'Desktop view (TailRemote)', ok, optional: true,
				detail: !wantsDesktop ? 'Off' : !join ? 'No tailnet join key' : !tailscale.running ? (tailscale.installed ? 'Tailscale not connected' : 'Tailscale not installed') : (tailscale.tailnet ?? 'On'),
				...(ok
					? { help: 'New machines also join your tailnet and show their desktop there with TailRemote. Volt Relay keeps their tasks. Open Desktop on a machine shows it; nothing of it is reachable from the internet.' }
					: !wantsDesktop
						? { help: 'The desktop view is turned off: new machines get no desktop.' }
						: !join
							? { fix: 'Add a Tailscale auth key or OAuth client', help: `TailRemote only connects devices on one tailnet. Add a Tailscale OAuth client (scope "Auth Keys" write, tag ${TAILSCALE_WORKER_TAG}) or paste one auth key, and new machines join your tailnet for their desktop. Without it machines still take Run on tasks through Volt Relay.` }
							: { fix: tailscale.installed ? 'Open Tailscale and connect' : 'Install Tailscale and sign in', help: 'The desktop of a machine shows only on devices on your tailnet. Install Tailscale from https://tailscale.com/download on this computer and sign in to the same tailnet.' }),
			});
		}

		// The tailnet: how Volt reaches a machine that has no inbound rule at all.
		checks.push({
			id: 'tailscale.running', label: 'Tailscale on this computer', ok: tailscale.running, optional: !needsAws,
			detail: tailscale.running ? (tailscale.tailnet ?? 'Connected') : tailscale.installed ? 'Not connected' : 'Not installed',
			...(tailscale.running ? {} : tailscale.installed
				? { fix: 'Open Tailscale and connect' }
				: { fix: 'Install Tailscale and sign in', help: 'Install Tailscale from https://tailscale.com/download and sign in.' }),
		});
		checks.push({
			id: 'tailscale.join', label: 'Tailnet join key', ok: !!join, optional: !needsAws,
			detail: join === 'oauthClient' ? 'OAuth client' : join === 'authKey' ? 'Auth key (next launch)' : 'Not set',
			...(join ? { help: join === 'oauthClient' ? 'Volt makes one single-use key for each machine with the OAuth client.' : 'One auth key, used by the next launch only.' } : { fix: 'Add a Tailscale auth key or OAuth client', help: `Add a Tailscale OAuth client (Settings > OAuth clients: scope "Auth Keys" write, tag ${TAILSCALE_WORKER_TAG}), or paste one auth key from https://login.tailscale.com/admin/settings/keys with Reusable off, Ephemeral on, Pre-approved on and the tag ${TAILSCALE_WORKER_TAG}.` }),
		});
		const hasWorkerTag = tailscale.peers.some(peer => peer.tags.includes(TAILSCALE_WORKER_TAG));
		checks.push({
			id: 'tailscale.tag', label: `Tailnet policy has ${TAILSCALE_WORKER_TAG}`, ok: true, optional: true,
			detail: hasWorkerTag ? 'Tag seen on the tailnet' : 'Not checked',
			help: hasWorkerTag ? `A machine with ${TAILSCALE_WORKER_TAG} is on the tailnet.` : `This cannot be checked from here: the policy must define ${TAILSCALE_WORKER_TAG} and let you SSH to it as "${CLOUD_AGENT_USER}" and "${CLOUD_ADMIN_USER}".`,
		});

		const used = checksForVia(checks, via);
		return {
			method,
			cli: { installed, ...(version ? { version } : {}), supportsLogin },
			...(identity ? { identity } : {}),
			profiles,
			region,
			tailscale: { installed: tailscale.installed, running: tailscale.running, ...(tailscale.tailnet ? { tailnet: tailscale.tailnet } : {}), join },
			via,
			relay: { ...(relayUrl ? { url: relayUrl } : {}), reachable: !!probe?.reachable },
			link: linkSettings,
			claude: { token: hasClaudeToken },
			desktop: { enabled: wantsDesktop, available: !!join },
			checks: used,
			ready: used.every(check => check.ok || check.optional),
			checkedAt: Date.now(),
		};
	}

	/** Whether the relay answers from this computer, and hands out its runner. No token is sent. */
	private async probeRelay(url: string): Promise<IRelayProbe> {
		const get = async (path: string) => {
			const response = await fetch(`${url}${path}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8_000) });
			return response.ok ? await response.json() as unknown : undefined;
		};
		try {
			const health = await get('/healthz');
			if (at(health, 'ok') !== true) {
				return { reachable: false, servesRunner: false, error: 'it is not a Volt Relay' };
			}
			const runner = await get(RELAY_RUNNER_FILES_PATH).catch(() => undefined);
			return { reachable: true, servesRunner: !!asRecord(at(runner, 'files')) };
		} catch (error) {
			return { reachable: false, servesRunner: false, error: message(error) };
		}
	}

	async setConnectVia(via: CloudConnectVia): Promise<ICloudSetupStatus> {
		await this.loaded;
		if (!isConnectVia(via)) {
			throw new Error('Machines connect over Volt Link, through Volt Relay or over Tailscale.');
		}
		await this.saveSettings({ via });
		return this.invalidate();
	}

	async setLink(link: { readonly relays?: readonly string[]; readonly sidecarUrl?: string; readonly sidecarSha256?: string }): Promise<ICloudSetupStatus> {
		await this.loaded;
		const change: Partial<ISettings> = {};
		if (typeof link?.sidecarUrl === 'string') {
			const url = link.sidecarUrl.trim();
			if (url && !linkSidecarUrl(url)) {
				throw new Error('The Volt Link download must be an https address of a file, without a query or credentials.');
			}
			change.linkSidecarUrl = url || undefined;
		}
		if (typeof link?.sidecarSha256 === 'string') {
			const sha = link.sidecarSha256.trim().toLowerCase();
			if (sha && !isLinkSha256(sha)) {
				throw new Error('That is not a SHA-256 (64 hex characters).');
			}
			change.linkSidecarSha256 = sha || undefined;
		}
		if (Array.isArray(link?.relays)) {
			const given = [...new Set(link.relays.map(url => String(url).trim().replace(/\/+$/, '')).filter(Boolean))];
			const usable = linkRelays(given);
			if (usable.length !== given.length) {
				throw new Error('A Volt Link relay is an https address (at most four).');
			}
			change.linkRelays = usable;
		}
		await this.saveSettings(change);
		return this.invalidate();
	}

	async setDesktopView(enabled: boolean): Promise<ICloudSetupStatus> {
		await this.loaded;
		await this.saveSettings({ desktop: !!enabled });
		return this.invalidate();
	}

	async setRelay(url: string | undefined): Promise<ICloudSetupStatus> {
		await this.loaded;
		const next = url?.trim().replace(/\/+$/, '') || undefined;
		if (next !== undefined && !/^https?:\/\/[^\s@?#]+$/.test(next)) {
			throw new Error('That is not a relay address.');
		}
		if (next === this.settings.relayUrl) {
			return this.getSetup();
		}
		await this.saveSettings({ relayUrl: next });
		return this.invalidate();
	}

	async noteRelayRunner(id: string, online: boolean): Promise<void> {
		await this.loaded;
		if (this.records.get(id)?.machine.via !== 'relay') {
			return;
		}
		if (online) {
			this.relayOnline.set(id, Date.now());
		} else {
			this.relayOnline.delete(id);
		}
	}

	private relayRunnerOnline(id: string): boolean {
		return Date.now() - (this.relayOnline.get(id) ?? 0) < RELAY_ONLINE_MS;
	}

	private async checkStack(region: string): Promise<{ exists: boolean; denied: boolean; detail: string; why?: string }> {
		try {
			const stacks = await this.aws(['cloudformation', 'describe-stacks', '--stack-name', CLOUD_STACK_NAME], { region, base: true });
			const stack = asArray(at(stacks, 'Stacks'))[0];
			const status = asString(at(stack, 'StackStatus')) ?? 'unknown';
			const roleArn = asArray(at(stack, 'Outputs')).map(output => at(output, 'OutputKey') === 'RoleArn' ? asString(at(output, 'OutputValue')) : undefined).find(Boolean);
			const exists = /^(CREATE|UPDATE|UPDATE_ROLLBACK)_COMPLETE$/.test(status) && !!roleArn;
			if (exists && roleArn !== this.settings.roleArn) {
				await this.saveSettings({ roleArn });
			}
			return { exists, denied: false, detail: status };
		} catch (error) {
			if (isAwsError(error, 'notFound')) {
				return { exists: false, denied: false, detail: 'Not created' };
			}
			if (isAwsError(error, 'denied')) {
				return { exists: false, denied: true, detail: 'Denied', why: `denied: ${error.action ?? 'cloudformation:DescribeStacks'}` };
			}
			return { exists: false, denied: false, detail: 'Failed', why: message(error) };
		}
	}

	/** `run-instances --dry-run`: AWS checks the permission and launches nothing. */
	private async checkRunInstances(region: string): Promise<ICloudSetupCheck> {
		const label = 'Launch instances';
		try {
			const ami = await this.ubuntuImage(region, 'arm64');
			await this.aws(['ec2', 'run-instances', '--dry-run', '--image-id', ami, '--instance-type', 't4g.large',
				'--tag-specifications', `ResourceType=instance,Tags=[${this.tags('w000000')}]`, `ResourceType=volume,Tags=[${this.tags('w000000')}]`], { region });
			return { id: 'ec2.runInstances', label, ok: false, detail: 'Dry run not refused', fix: 'Choose Check Again' };
		} catch (error) {
			if (isAwsError(error, 'dryRunOk')) {
				return { id: 'ec2.runInstances', label, ok: true, detail: 'Allowed (dry run)' };
			}
			const why = isAwsError(error, 'denied') ? `denied: ${error.action ?? 'ec2:RunInstances'}` : message(error);
			return { id: 'ec2.runInstances', label, ok: false, detail: isAwsError(error, 'denied') ? 'Denied' : 'Failed', fix: 'Allow ec2:RunInstances, or use the Volt stack', help: `${why}\n\nAllow ec2:RunInstances, ec2:CreateTags and ssm:GetParameter (for the Ubuntu image id) for this AWS user, or create the Volt stack (Recommended) and connect with it.` };
		}
	}

	private async invalidate(): Promise<ICloudSetupStatus> {
		this.setup = undefined;
		this.assumed = undefined;
		this.region = undefined;
		return this.getSetup(true);
	}

	async setMethod(method: CloudConnectMethod, options?: { readonly profile?: string; readonly region?: string }): Promise<ICloudSetupStatus> {
		await this.loaded;
		if (options?.profile !== undefined && options.profile && !/^[\w.@:/+=-]{1,128}$/.test(options.profile)) {
			throw new Error('That is not an AWS profile name.');
		}
		if (options?.region !== undefined && options.region && !/^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(options.region)) {
			throw new Error('That is not an AWS region.');
		}
		await this.saveSettings({
			method,
			...(options?.profile !== undefined ? { profile: options.profile || undefined } : {}),
			...(options?.region !== undefined ? { region: options.region || undefined } : {}),
		});
		return this.invalidate();
	}

	async setAccessKeys(accessKeyId: string, secretAccessKey: string): Promise<ICloudSetupStatus> {
		await this.loaded;
		const id = accessKeyId.trim();
		const secret = secretAccessKey.trim();
		if (!/^(AKIA|ASIA)[0-9A-Z]{16}$/.test(id) || secret.length < 30) {
			throw new Error('That does not look like an AWS access key id and secret access key.');
		}
		await this.secrets.set(CloudSecretKey.AwsAccessKeyId, id);
		await this.secrets.set(CloudSecretKey.AwsSecretAccessKey, secret);
		await this.saveSettings({ method: 'accessKeys' });
		return this.invalidate();
	}

	async setTailscaleOAuthClient(clientId: string, clientSecret: string): Promise<ICloudSetupStatus> {
		await this.loaded;
		if (!clientId.trim() || !clientSecret.trim()) {
			throw new Error('Enter the OAuth client id and its secret.');
		}
		await this.secrets.set(CloudSecretKey.TailscaleOAuthClientId, clientId.trim());
		await this.secrets.set(CloudSecretKey.TailscaleOAuthClientSecret, clientSecret.trim());
		return this.invalidate();
	}

	async setTailscaleAuthKey(authKey: string): Promise<ICloudSetupStatus> {
		await this.loaded;
		const key = authKey.trim();
		if (!/^tskey-auth-[A-Za-z0-9_-]+$/.test(key)) {
			throw new Error('That is not a Tailscale auth key (it starts with "tskey-auth-").');
		}
		await this.secrets.set(CloudSecretKey.TailscaleAuthKey, key);
		return this.invalidate();
	}

	async setClaudeToken(token: string | undefined): Promise<ICloudSetupStatus> {
		await this.loaded;
		const value = token?.replace(/\s+/g, '') ?? '';
		if (!value) {
			await this.secrets.delete(CloudSecretKey.ClaudeToken);
			return this.invalidate();
		}
		// A token read off a terminal can pick up neighbouring words; the shape catches that before a machine gets it.
		if (!isClaudeSetupToken(value)) {
			throw new Error('That is not a Claude setup token. Run "claude setup-token" and paste the token it prints (it starts with "sk-ant-oat").');
		}
		await this.secrets.set(CloudSecretKey.ClaudeToken, value);
		return this.invalidate();
	}

	async cloudFormation(): Promise<{ readonly template: string; readonly templatePath: string; readonly consoleUrl: string; readonly stackName: string }> {
		await this.loaded;
		const template = cloudFormationTemplate();
		const templatePath = join(this.dir, `${CLOUD_STACK_NAME}.template.json`);
		await writeFileAtomic(templatePath, template, 0o644);
		return { template, templatePath, consoleUrl: consoleUrl(await this.defaultRegion(), CLOUD_STACK_NAME), stackName: CLOUD_STACK_NAME };
	}

	async deployCloudFormation(): Promise<ICloudSetupStatus> {
		const { templatePath } = await this.cloudFormation();
		const region = await this.defaultRegion();
		try {
			await this.aws(['cloudformation', 'deploy', '--stack-name', CLOUD_STACK_NAME, '--template-file', templatePath,
				'--capabilities', 'CAPABILITY_NAMED_IAM', '--no-fail-on-empty-changeset', '--tags', `${CLOUD_FABRIC_TAG}=${CLOUD_FABRIC_ENV}`], { region, base: true, text: true, timeoutMs: 10 * 60_000 });
		} catch (error) {
			if (isAwsError(error, 'denied')) {
				throw new Error(`This AWS user may not create the stack (denied: ${error.action ?? 'cloudformation:CreateChangeSet'}). Ask the account owner to create it from the template, or connect with the AWS CLI instead.`);
			}
			throw new Error(`The stack could not be created: ${message(error)}`);
		}
		await this.saveSettings({ method: 'cloudformation' });
		return this.invalidate();
	}

	// --- instance types

	async listInstanceTypes(region?: string): Promise<readonly ICloudInstanceType[]> {
		await this.loaded;
		const where = region ?? await this.defaultRegion();
		if (!/^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(where)) {
			throw new Error('That is not an AWS region.');
		}
		let pending = this.catalogs.get(where);
		if (!pending) {
			pending = this.loadCatalog(where);
			this.catalogs.set(where, pending);
			// A failed or day-old answer is asked for again.
			pending.then(() => setTimeout(() => this.catalogs.delete(where), 10 * 60_000), () => this.catalogs.delete(where));
		}
		return pending;
	}

	private async loadCatalog(region: string): Promise<readonly ICloudInstanceType[]> {
		const file = join(this.dir, `catalog-${region}.json`);
		let cached: ICloudInstanceType[] = [];
		try {
			const saved: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
			cached = reviveCatalog(at(saved, 'types'));
			if (cached.length && Date.now() - (asNumber(at(saved, 'fetchedAt')) ?? 0) < CATALOG_CACHE_MS) {
				return cached;
			}
		} catch {
			// not cached
		}
		try {
			const types = await fetchCatalog(region, await this.options());
			if (types.length) {
				await writeFileAtomic(file, JSON.stringify({ fetchedAt: Date.now(), region, types }), 0o600);
			}
			return types;
		} catch (error) {
			if (cached.length) {
				this.logService.warn(`[volt cloud] using the saved instance list for ${region}: ${message(error)}`);
				return cached;
			}
			throw new Error(isAwsError(error, 'denied') ? `AWS refused to list instance types (denied: ${error.action ?? 'ec2:DescribeInstanceTypes'}).` : `The instance list could not be loaded: ${message(error)}`);
		}
	}

	async recommend(prompt: string, region?: string): Promise<ICloudRecommendation> {
		return recommendInstance(prompt, await this.listInstanceTypes(region));
	}

	// --- machines

	async listMachines(): Promise<readonly ICloudMachine[]> {
		await this.loaded;
		return [...this.records.values()].map(record => record.machine).sort((a, b) => b.createdAt - a.createdAt);
	}

	private names(id: string) {
		return {
			host: `volt-${id}`,
			/** Role, instance profile, security group, reaper schedule. */
			resource: `volt-fabric-${CLOUD_FABRIC_ENV}-${id}`,
			paramPrefix: `${CLOUD_PARAMETER_ROOT}/${CLOUD_FABRIC_ENV}/${id}`,
		};
	}

	private tags(id: string): string {
		return `{Key=${CLOUD_FABRIC_TAG},Value=${CLOUD_FABRIC_ENV}},{Key=worker,Value=${id}},{Key=Name,Value=volt-${id}}`;
	}

	private async ubuntuImage(region: string, arch: 'arm64' | 'x86_64'): Promise<string> {
		const answer = await this.aws(['ssm', 'get-parameter', '--name', `${UBUNTU_AMI_PARAMETER}/${arch === 'arm64' ? 'arm64' : 'amd64'}/hvm/ebs-gp3/ami-id`], { region });
		const ami = asString(at(answer, 'Parameter', 'Value'));
		if (!ami || !/^ami-[0-9a-f]+$/.test(ami)) {
			throw new Error('AWS did not return the Ubuntu 24.04 image id.');
		}
		return ami;
	}

	async launch(request: ICloudLaunchRequest): Promise<ICloudMachine> {
		await this.loaded;
		if (!request.idempotencyToken) {
			throw new Error('A launch needs an idempotency token.');
		}
		// Same token, same machine: a retried launch never starts a second VM.
		const existing = [...this.records.values()].find(record => record.internal.idempotencyToken === request.idempotencyToken);
		if (existing) {
			return existing.machine;
		}
		const hours = request.hours ?? DEFAULT_HOURS;
		// 0: no lifetime; nothing stops the machine but the user.
		if (!Number.isFinite(hours) || (hours !== 0 && (hours < 1 || hours > MAX_HOURS))) {
			throw new Error(`A cloud machine lives between 1 and ${MAX_HOURS} hours, or 0 for no limit.`);
		}
		const diskGiB = request.diskGiB ?? DEFAULT_DISK_GIB;
		if (!Number.isInteger(diskGiB) || diskGiB < 16 || diskGiB > 500) {
			throw new Error('The disk must be between 16 and 500 GiB.');
		}
		const region = request.region ?? await this.defaultRegion();
		const type = (await this.listInstanceTypes(region)).find(candidate => candidate.type === request.instanceType);
		if (!type) {
			throw new Error(`${request.instanceType} is not an instance type Volt offers in ${region}.`);
		}
		const hasJoin = await this.secrets.has(CloudSecretKey.TailscaleOAuthClientSecret) || await this.secrets.has(CloudSecretKey.TailscaleAuthKey);
		const via = resolveConnectVia(this.settings.via, hasJoin ? 'authKey' : undefined, this.linkReady());
		const relayUrl = via === 'relay' ? cloudRelayUrl(this.settings.relayUrl) : undefined;
		if (via === 'link') {
			if (!this.linkReady()) {
				throw new Error('Machines connect over Volt Link, and Volt does not know where a new machine downloads it. Enter the Volt Link download address and its SHA-256 in Settings > Cloud Machines, or switch to Volt Relay or Tailscale there.');
			}
			if (!await this.linkHost.available()) {
				throw new Error(`Volt Link was not found on this computer (${this.linkHost.sidecar}). Reinstall Volt, or switch to Volt Relay or Tailscale in Settings > Cloud Machines.`);
			}
		} else if (via === 'relay') {
			if (!relayUrl) {
				throw new Error(this.settings.relayUrl
					? `A machine in AWS cannot reach ${this.settings.relayUrl}: the relay needs a public https address.`
					: 'Machines connect through Volt Relay, and this Volt is not connected to one. Choose Connect to Volt Relay first, or switch to Tailscale in Settings > Cloud Machines.');
			}
			if (!request.relayPairingCode || !/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(request.relayPairingCode)) {
				throw new Error('The relay did not give a pairing code for the new machine. Check that Volt is connected to the relay, then launch again.');
			}
		} else if (!hasJoin) {
			throw new Error(`Machines need a way to join your tailnet first: add a Tailscale OAuth client or paste one auth key (tag ${TAILSCALE_WORKER_TAG}), or switch to Volt Relay in Settings > Cloud Machines.`);
		}
		// A second call with the token may have arrived while the list loaded.
		const raced = [...this.records.values()].find(record => record.internal.idempotencyToken === request.idempotencyToken);
		if (raced) {
			return raced.machine;
		}

		// The desktop view needs the tailnet: a relay machine gets it only when a join key is set.
		// A Volt Link machine is on no tailnet, so it has no desktop view.
		const desktop = via !== 'link' && hasJoin && (request.desktop ?? this.settings.desktop ?? true);
		let id: string;
		do {
			id = `w${randomBytes(3).toString('hex')}`;
		} while (this.records.has(id));
		const now = Date.now();
		const machine: ICloudMachine = {
			id,
			name: `AWS · ${type.type}`,
			provider: 'aws',
			region,
			instanceType: type.type,
			state: 'requested',
			createdAt: now,
			updatedAt: now,
			...(hours > 0 ? { expiresAt: now + hours * 3600_000 } : {}),
			via,
			...(via === 'relay' ? {} : { serverPort: CLOUD_SERVER_PORT }),
			...(desktop ? { desktop } : {}),
			workspacePath: CLOUD_WORKSPACE_PATH,
			...(type.pricePerHour !== undefined ? { pricePerHour: type.pricePerHour } : {}),
			...(request.chatId ? { chatId: request.chatId } : {}),
			steps: newLaunchSteps(via),
		};
		if (via === 'relay' && request.relayPairingCode) {
			await this.secrets.set(relayCodeKey(id), request.relayPairingCode);
		}
		const claudeToken = (!!relayUrl || via === 'link') && await this.secrets.has(CloudSecretKey.ClaudeToken);
		this.records.set(id, { machine, internal: { idempotencyToken: request.idempotencyToken, arch: type.arch, diskGiB, hours, ...(relayUrl ? { relayUrl } : {}), ...(claudeToken ? { claudeToken } : {}), ...(desktop && relayUrl ? { desktopKey: true } : {}) } });
		await this.persist();
		this._onDidChangeMachine.fire(machine);
		this.armExpiry(id);
		// The launch goes on in the background; the windows follow it through onDidChangeMachine.
		this.exclusive(id, () => this.runLaunch(id)).catch(error => this.logService.error(`[volt cloud] launch of ${id} ended unexpectedly: ${message(error)}`));
		return machine;
	}

	/** Throws when the machine is no longer in one of `states` (someone terminated it meanwhile). */
	private expect(id: string, states: (state: CloudMachineState) => boolean): IMachineRecord {
		const record = this.records.get(id);
		if (this.disposed || !record || !states(record.machine.state)) {
			throw new Superseded();
		}
		return record;
	}

	private async poll<T>(id: string, states: (state: CloudMachineState) => boolean, intervalMs: number, timeoutMs: number, what: string, probe: () => Promise<T | undefined>): Promise<T> {
		const deadline = Date.now() + timeoutMs;
		for (; ;) {
			this.expect(id, states);
			const found = await probe();
			if (found !== undefined) {
				this.expect(id, states);
				return found;
			}
			if (Date.now() > deadline) {
				throw new Error(what);
			}
			await sleep(intervalMs);
		}
	}

	private async fail(id: string, error: unknown): Promise<void> {
		const record = this.records.get(id);
		if (error instanceof Superseded || !record || !canTransition(record.machine.state, 'failed')) {
			return;
		}
		const text = isAwsError(error, 'denied') ? `AWS refused: ${error.action ?? 'an action'} is not allowed for this user. ${error.message}` : message(error);
		this.logService.error(`[volt cloud] ${id} failed: ${text}`);
		await this.change(id, machine => ({ ...transition(machine, 'failed', { error: text }), steps: failCurrentStep(machine.steps, text) }));
	}

	private async runLaunch(id: string): Promise<void> {
		/** A Volt Link machine's key, from its making until it is in SSM. */
		let linkKey: Buffer | undefined;
		try {
			const record = this.expect(id, state => state === 'requested');
			const { machine, internal } = record;
			const region = machine.region ?? await this.defaultRegion();
			const names = this.names(id);
			await this.steps(id, steps => stepActive(steps, CloudLaunchStepId.Launch, 'Preparing'));
			await this.move(id, 'provisioning');

			const shared = this.settings.method === 'cloudformation' && !!this.settings.roleArn;
			// A relay machine with a desktop view also joins the tailnet. Without a key it launches without the desktop.
			const desktopKey = internal.relayUrl && machine.desktop
				? await this.joinKey(id).catch(error => {
					this.logService.warn(`[volt cloud] ${id}: no tailnet key for its desktop view: ${message(error)}`);
					return undefined;
				})
				: undefined;
			const desktop = !!machine.desktop && (!internal.relayUrl || !!desktopKey);
			if (!desktop && machine.desktop) {
				await this.change(id, current => ({ ...current, desktop: false }), { desktopKey: false });
			}
			// Volt Link: the machine's key is made here, so this computer knows the endpoint id it will dial
			// before the machine exists. Only that id (public) is kept; the key goes to SSM and nowhere else.
			let link: ICloudBootstrapLink | undefined;
			if (machine.via === 'link') {
				const settings = this.linkSettings();
				const sidecarUrl = linkSidecarUrl(settings.sidecarUrl);
				if (!sidecarUrl || !isLinkSha256(settings.sidecarSha256)) {
					throw new Error('Volt does not know where a new machine downloads Volt Link. Enter its address and SHA-256 in Settings > Cloud Machines.');
				}
				const [ownerId, made, sshPublicKey] = await Promise.all([this.linkHost.id(), this.linkHost.newMachineKey(), this.createSshKey(id)]);
				linkKey = made.key;
				link = { ownerId, relays: settings.relays, sidecarUrl, sidecarSha256: settings.sidecarSha256, sshPublicKey };
				await this.change(id, current => ({ ...current, link: { id: made.id } }), { linkRelays: [...settings.relays] });
				this.expect(id, state => state === 'provisioning');
			}
			const [ami, vpc, who, joinKey, claudeToken] = await Promise.all([
				this.ubuntuImage(region, internal.arch ?? 'arm64'),
				this.aws(['ec2', 'describe-vpcs', '--filters', 'Name=isDefault,Values=true'], { region }).then(answer => asString(at(asArray(at(answer, 'Vpcs'))[0], 'VpcId'))),
				this.aws(['sts', 'get-caller-identity'], { region }),
				internal.relayUrl ? this.relayCode(id) : linkKey ? Promise.resolve(linkKey.toString('base64')) : this.joinKey(id),
				internal.claudeToken ? this.secrets.get(CloudSecretKey.ClaudeToken) : Promise.resolve(undefined),
			]);
			const keyParameter = internal.relayUrl ? CLOUD_RELAY_CODE_PARAMETER : link ? CLOUD_LINK_KEY_PARAMETER : CLOUD_JOIN_KEY_PARAMETER;
			if (!vpc) {
				throw new Error(`${region} has no default VPC. Create one with "aws ec2 create-default-vpc --region ${region}", or pick another region.`);
			}
			const arn = asString(at(who, 'Arn')) ?? '';
			const account = asString(at(who, 'Account')) ?? '';
			const partition = arn.split(':')[1] || 'aws';
			this.expect(id, state => state === 'provisioning');

			// The role, the firewall and the join key do not depend on each other.
			await this.change(id, current => current, { sharedRole: shared });
			const [, securityGroupId] = await Promise.all([
				shared ? Promise.resolve() : this.createWorkerRole(names.resource, id, `arn:${partition}:ssm:${region}:${account}:parameter${names.paramPrefix}/*`),
				this.aws(['ec2', 'create-security-group', '--group-name', names.resource, '--description', 'Volt cloud machine: no inbound', '--vpc-id', vpc,
					'--tag-specifications', `ResourceType=security-group,Tags=[${this.tags(id)}]`], { region }).then(answer => asString(at(answer, 'GroupId'))),
				this.putJoinKey(region, `${names.paramPrefix}/${keyParameter}`, joinKey),
				// Same rules as the join key: a SecureString only this machine's role reads, deleted once read.
				claudeToken ? this.putJoinKey(region, `${names.paramPrefix}/${CLOUD_CLAUDE_TOKEN_PARAMETER}`, claudeToken) : Promise.resolve(),
				desktopKey ? this.putJoinKey(region, `${names.paramPrefix}/${CLOUD_JOIN_KEY_PARAMETER}`, desktopKey) : Promise.resolve(),
			]);
			if (!securityGroupId) {
				throw new Error('AWS did not return the security group.');
			}
			await this.change(id, current => current, { securityGroupId });
			// The link key is in SSM now; this computer keeps none of it.
			linkKey?.fill(0);
			// A pasted key is for one launch: it is in SSM now, where only this machine's role reads it.
			if (!link) {
				await this.secrets.delete(internal.relayUrl ? relayCodeKey(id) : CloudSecretKey.TailscaleAuthKey);
			}
			if (desktopKey) {
				await this.secrets.delete(CloudSecretKey.TailscaleAuthKey);
			}

			const script = bootstrapScript({ workerId: id, host: names.host, region, paramPrefix: names.paramPrefix, hours: machine.expiresAt === undefined ? 0 : Math.max(0.05, (machine.expiresAt - Date.now()) / 3600_000), port: machine.serverPort, ...(internal.relayUrl ? { relayUrl: internal.relayUrl } : {}), ...(link ? { link } : {}), ...(claudeToken ? { claudeToken: true } : {}), ...(desktop ? { desktop: true } : {}) });
			if (scanForCredentials(script).length || script.includes(joinKey) || (claudeToken && script.includes(claudeToken)) || (desktopKey && script.includes(desktopKey))) {
				throw new Error('The worker script looks like it holds a credential; nothing was launched.');
			}
			await this.steps(id, steps => stepNote(steps, CloudLaunchStepId.Launch, `Starting ${machine.instanceType}`));
			const instanceId = await this.runInstances(id, region, {
				ami, instanceType: machine.instanceType ?? '', profile: shared ? CLOUD_WORKER_ROLE : names.resource,
				securityGroupId, diskGiB: internal.diskGiB ?? DEFAULT_DISK_GIB, script,
			});
			await this.change(id, current => ({ ...current, instanceId, tailnetHost: names.host, steps: stepActive(stepDone(current.steps, CloudLaunchStepId.Launch, instanceId), CloudLaunchStepId.Boot) }));
			await this.move(id, 'booting');
			// From outside too, when the account allows it. Never in the way of the launch.
			this.scheduleReaper(id, { region, account, partition, instanceId, shared }).catch(error => this.logService.warn(`[volt cloud] reaper for ${id}: ${message(error)}`));

			await this.watchLaunch(id);
		} catch (error) {
			await this.fail(id, error);
		} finally {
			linkKey?.fill(0);
		}
	}

	/** The single-use code the worker pairs its runner with, as the launching window got it from the relay. */
	private async relayCode(id: string): Promise<string> {
		const code = await this.secrets.get(relayCodeKey(id));
		if (!code) {
			throw new Error('There is no relay pairing code for this machine. Launch it again.');
		}
		return code;
	}

	/** The single-use key the worker joins the tailnet with. */
	private async joinKey(id: string): Promise<string> {
		const [clientId, clientSecret] = await Promise.all([this.secrets.get(CloudSecretKey.TailscaleOAuthClientId), this.secrets.get(CloudSecretKey.TailscaleOAuthClientSecret)]);
		if (clientId && clientSecret) {
			return mintAuthKey(clientId, clientSecret, TAILSCALE_WORKER_TAG, 30 * 60, `volt worker ${id}`);
		}
		const key = await this.secrets.get(CloudSecretKey.TailscaleAuthKey);
		if (!key) {
			throw new Error(`There is no Tailscale key for this machine. Add an OAuth client or paste one auth key (tag ${TAILSCALE_WORKER_TAG}).`);
		}
		return key;
	}

	/** To SSM as a SecureString through a file only the user reads: never an argument, never user-data. */
	private async putJoinKey(region: string, name: string, key: string): Promise<void> {
		const file = join(this.dir, `join-${randomBytes(8).toString('hex')}.tmp`);
		try {
			await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
			await fs.writeFile(file, key, { mode: 0o600 });
			// Untagged: some accounts' boundaries deny ssm:AddTagsToResource. The path names the worker.
			await this.aws(['ssm', 'put-parameter', '--name', name, '--type', 'SecureString', '--overwrite', '--value', `file://${file}`], { region });
		} finally {
			await fs.rm(file, { force: true });
		}
	}

	private async createWorkerRole(name: string, id: string, parameterArn: string): Promise<void> {
		const trust = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'ec2.amazonaws.com' }, Action: 'sts:AssumeRole' }] });
		const policy = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['ssm:GetParameter', 'ssm:DeleteParameter'], Resource: parameterArn }] });
		const exists = (error: unknown) => {
			if (!(isAwsError(error) && error.code === 'EntityAlreadyExists')) {
				throw error;
			}
		};
		await this.aws(['iam', 'create-role', '--role-name', name, '--assume-role-policy-document', trust,
			'--tags', `Key=${CLOUD_FABRIC_TAG},Value=${CLOUD_FABRIC_ENV}`, `Key=worker,Value=${id}`]).catch(exists);
		await this.aws(['iam', 'put-role-policy', '--role-name', name, '--policy-name', 'worker-params', '--policy-document', policy]);
		// Untagged: some accounts' boundaries deny iam:TagInstanceProfile. Its name carries the worker id.
		await this.aws(['iam', 'create-instance-profile', '--instance-profile-name', name]).catch(exists);
		await this.aws(['iam', 'add-role-to-instance-profile', '--instance-profile-name', name, '--role-name', name]).catch(error => {
			if (!(isAwsError(error) && error.code === 'LimitExceeded')) {
				throw error;
			}
		});
	}

	private async runInstances(id: string, region: string, o: { ami: string; instanceType: string; profile: string; securityGroupId: string; diskGiB: number; script: string }): Promise<string> {
		// EC2 takes 16 KB of user-data. A script near that (a relay machine with a desktop view) goes
		// gzipped, which cloud-init unpacks; the CLI base64-encodes either file.
		const zipped = Buffer.byteLength(o.script) > USER_DATA_PLAIN_MAX;
		const userData = join(this.dir, `user-data-${id}.sh${zipped ? '.gz' : ''}`);
		if (zipped) {
			await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
			await fs.writeFile(userData, gzipSync(o.script, { level: 9 }), { mode: 0o600 });
		} else {
			await writeFileAtomic(userData, o.script, 0o600);
		}
		try {
			for (let attempt = 1; ; attempt++) {
				this.expect(id, state => state === 'provisioning');
				try {
					const answer = await this.aws(['ec2', 'run-instances',
						'--image-id', o.ami, '--instance-type', o.instanceType, '--count', '1',
						// The same token on every retry: AWS starts one instance, whatever happens here.
						'--client-token', this.names(id).resource,
						'--iam-instance-profile', `Name=${o.profile}`,
						'--security-group-ids', o.securityGroupId,
						'--metadata-options', 'HttpTokens=required,HttpPutResponseHopLimit=1,HttpEndpoint=enabled',
						'--instance-initiated-shutdown-behavior', 'terminate',
						'--block-device-mappings', `DeviceName=/dev/sda1,Ebs={VolumeSize=${o.diskGiB},VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}`,
						'--tag-specifications', `ResourceType=instance,Tags=[${this.tags(id)}]`, `ResourceType=volume,Tags=[${this.tags(id)}]`, `ResourceType=network-interface,Tags=[${this.tags(id)}]`,
						'--user-data', `${zipped ? 'fileb' : 'file'}://${userData}`], { region, timeoutMs: 90_000 });
					const instanceId = asString(at(asArray(at(answer, 'Instances'))[0], 'InstanceId'));
					if (!instanceId) {
						throw new Error('AWS did not return the instance.');
					}
					return instanceId;
				} catch (error) {
					// A new instance profile takes a few seconds to be visible to EC2.
					if (attempt < 6 && isAwsError(error) && /instance profile|iamInstanceProfile/i.test(error.message)) {
						await sleep(5_000);
						continue;
					}
					throw error;
				}
			}
		} finally {
			await fs.rm(userData, { force: true });
		}
	}

	/** The rest of a launch is watching; it can be picked up again after a restart of Volt. */
	private async watchLaunch(id: string): Promise<void> {
		const launching = isLaunchingState;
		let record = this.expect(id, launching);
		const region = record.machine.region ?? await this.defaultRegion();
		const instanceId = record.machine.instanceId;
		const names = this.names(id);
		if (!instanceId) {
			throw new Error('Volt closed before the instance was launched.');
		}

		if (record.machine.state === 'booting') {
			await this.poll(id, launching, 2_500, 5 * 60_000, 'The instance did not start running in 5 minutes.', async () => {
				const state = await this.instanceState(region, instanceId);
				if (state === 'terminated' || state === 'shutting-down' || state === 'missing') {
					throw new Error('AWS ended the instance while it was starting (out of capacity, or a limit of the account).');
				}
				return state === 'running' ? true : undefined;
			});
			await this.steps(id, steps => stepActive(stepDone(steps, CloudLaunchStepId.Boot), CloudLaunchStepId.Join, record.machine.via === 'relay' ? 'Waiting for the machine to pair with your relay' : record.machine.via === 'link' ? 'Waiting for the machine over Volt Link' : 'Waiting for the machine on your tailnet'));
			await this.move(id, 'joining');
		}

		record = this.expect(id, launching);
		if (record.machine.via === 'relay') {
			return this.watchRelayLaunch(id, region, names.paramPrefix);
		}
		const viaLink = record.machine.via === 'link';
		if (viaLink && record.machine.state === 'joining') {
			// The machine installs the sidecar, reads its key and serves; this computer dials its endpoint id.
			const parameter = `${names.paramPrefix}/${CLOUD_LINK_KEY_PARAMETER}`;
			let keyGone = false;
			await this.poll(id, launching, 3_000, 12 * 60_000, 'This computer could not reach the machine over Volt Link in 12 minutes. Check that the Volt Link download address and its SHA-256 are right, and that this computer is online.', async () => {
				const link = await this.link(id);
				if (!link.path) {
					return undefined;
				}
				// The machine deletes the key right after reading it; connected with the key still there is not done.
				keyGone ||= await this.aws(['ssm', 'get-parameter', '--name', parameter], { region }).then(() => false, error => isAwsError(error, 'notFound'));
				return keyGone ? true : undefined;
			});
			const link = await this.link(id);
			const seen: ICloudMachineLink = { id: this.record(id).machine.link?.id ?? '', ...(link.path ? { path: link.path } : {}), ...(link.rttMs !== undefined ? { rttMs: Math.round(link.rttMs) } : {}) };
			await this.change(id, machine => ({ ...machine, link: seen, steps: stepActive(stepDone(machine.steps, CloudLaunchStepId.Join, describeLink(seen)), CloudLaunchStepId.Install) }));
			await this.move(id, 'installing');
		} else if (record.machine.state === 'joining') {
			const parameter = `${names.paramPrefix}/${CLOUD_JOIN_KEY_PARAMETER}`;
			let keyGone = false;
			const ip = await this.poll(id, launching, 3_000, 10 * 60_000, `The machine did not join your tailnet in 10 minutes. Check that the tailnet policy defines ${TAILSCALE_WORKER_TAG} and that the key was single-use, ephemeral, pre-approved and tagged.`, async () => {
				const peer = findPeer(await tailscaleStatus(), names.host);
				const address = peer?.online ? peerIPv4(peer) : undefined;
				if (!address) {
					return undefined;
				}
				// The worker deletes the key right after reading it; joined with the key still there is not done.
				keyGone ||= await this.aws(['ssm', 'get-parameter', '--name', parameter], { region }).then(() => false, error => isAwsError(error, 'notFound'));
				return keyGone ? address : undefined;
			});
			await this.forgetHostKey(ip);
			await this.change(id, machine => ({ ...machine, tailnetIp: ip, steps: stepActive(stepDone(machine.steps, CloudLaunchStepId.Join, ip), CloudLaunchStepId.Install) }));
			await this.move(id, 'installing');
		}

		record = this.expect(id, launching);
		const tailnetIp = record.machine.tailnetIp;
		if (!viaLink && !tailnetIp) {
			throw new Error('The machine has no tailnet address.');
		}
		/** Asked each time: a link child that restarted listens on other ports. */
		const where = (): Promise<MachineAddress | undefined> => viaLink ? this.address(id, launching).catch(() => undefined) : Promise.resolve(tailnetIp);
		if (record.machine.steps.find(step => step.id === CloudLaunchStepId.Install)?.state !== 'done') {
			let shown = '';
			await this.poll(id, launching, 5_000, 15 * 60_000, 'Volt was not installed on the machine in 15 minutes.', async () => {
				const at = await where();
				if (at === undefined) {
					return undefined;
				}
				// The agent's user appears partway through; until then the admin user reads the file.
				// (Over Volt Link the agent's user is there first, and is the only one this computer signs in as.)
				let result = await this.ssh(CLOUD_AGENT_USER, at, `cat ${CLOUD_STAGE_FILE}`);
				if (result.code !== 0 && typeof at === 'string') {
					result = await this.ssh(CLOUD_ADMIN_USER, at, `cat ${CLOUD_STAGE_FILE}`);
				}
				const stage = result.code === 0 ? result.stdout.trim().split('\n').pop()?.trim() ?? '' : '';
				if (stage.startsWith('failed:')) {
					throw new Error(`The machine could not be set up: ${stage.slice('failed:'.length).trim()}.`);
				}
				if (stage === 'ready') {
					return true;
				}
				const note = stage.replace(/^installing:\s*/, '');
				if (note && note !== shown) {
					shown = note;
					await this.steps(id, steps => stepNote(steps, CloudLaunchStepId.Install, note.charAt(0).toUpperCase() + note.slice(1)));
				}
				return undefined;
			});
			await this.steps(id, steps => stepActive(stepDone(steps, CloudLaunchStepId.Install, ''), CloudLaunchStepId.Server));
		}

		const port = this.record(id).machine.serverPort ?? CLOUD_SERVER_PORT;
		const at = await where();
		if (at === undefined) {
			throw new Error('This computer lost the machine\'s Volt Link while it was being set up.');
		}
		await this.readServerAccess(id, at, port);
		await this.poll(id, launching, 1_000, 60_000, 'The Volt server on the machine did not answer.', async () => {
			const now = await where();
			return now !== undefined && await this.healthy(id, now) ? true : undefined;
		});
		await this.change(id, machine => ({ ...machine, steps: stepDone(stepDone(machine.steps, CloudLaunchStepId.Server, viaLink ? `Volt Link, ${describeLink(machine.link)}` : `${tailnetIp}:${this.record(id).internal.tlsPort ?? port}`), CloudLaunchStepId.Ready) }));
		await this.move(id, 'ready');
	}

	/**
	 * A Volt Relay machine has no address this computer can reach, so there is nothing to read its
	 * progress from. Two things are visible: the pairing code leaving SSM (the machine read it), and
	 * its runner coming online on the relay, which the bootstrap starts last (a window reports it).
	 */
	private async watchRelayLaunch(id: string, region: string, paramPrefix: string): Promise<void> {
		const launching = isLaunchingState;
		if (this.expect(id, launching).machine.state === 'joining') {
			const parameter = `${paramPrefix}/${CLOUD_RELAY_CODE_PARAMETER}`;
			await this.poll(id, launching, 3_000, 10 * 60_000, 'The machine did not read its pairing code in 10 minutes. Check that its role may read the SSM parameter.', async () =>
				this.relayRunnerOnline(id) || await this.aws(['ssm', 'get-parameter', '--name', parameter], { region }).then(() => false, error => isAwsError(error, 'notFound')) ? true : undefined);
			await this.steps(id, steps => stepActive(stepDone(steps, CloudLaunchStepId.Join, 'Pairing code read'), CloudLaunchStepId.Install, 'System packages, Node.js, agent CLIs and Volt'));
			await this.move(id, 'installing');
		}
		await this.poll(id, launching, 2_000, 20 * 60_000, 'The machine\'s runner did not come online on your relay in 20 minutes. Keep a Volt window open while it starts, and check that the relay is reachable from AWS and still paired with this Volt.', async () => this.relayRunnerOnline(id) ? true : undefined);
		const relay = this.record(id).internal.relayUrl ?? '';
		await this.change(id, machine => ({ ...machine, steps: stepDone(stepDone(stepDone(machine.steps, CloudLaunchStepId.Install, ''), CloudLaunchStepId.Server, relay.replace(/^https:\/\//, '')), CloudLaunchStepId.Ready) }));
		await this.move(id, 'ready');
	}

	private async instanceState(region: string, instanceId: string): Promise<string> {
		try {
			const answer = await this.aws(['ec2', 'describe-instances', '--instance-ids', instanceId], { region });
			return asString(at(asArray(at(asArray(at(answer, 'Reservations'))[0], 'Instances'))[0], 'State', 'Name')) ?? 'missing';
		} catch (error) {
			if (isAwsError(error, 'notFound')) {
				return 'missing';
			}
			throw error;
		}
	}

	// --- SSH over the tailnet

	/**
	 * Tailscale SSH signs the user in by tailnet identity: no key, no password. Host keys go to a
	 * file of Volt's own, so ~/.ssh is never touched.
	 */
	private sshArgs(user: string, at: MachineAddress): string[] {
		if (typeof at !== 'string') {
			// Volt Link: the machine's sshd through the link's loopback port, with the machine's own key.
			const { keyFile, knownHostsFile } = this.linkKeys(at.machineId);
			return linkSshArgs({ machineId: at.machineId, port: at.sshPort, keyFile, knownHostsFile, user });
		}
		const ip = at;
		return ['-o', `UserKnownHostsFile=${this.knownHostsFile}`, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'LogLevel=ERROR', `${user}@${ip}`];
	}

	private ssh(user: string, ip: MachineAddress, command: string, timeoutMs: number = 25_000): Promise<IProcessResult> {
		return runProcess('ssh', [...this.sshArgs(user, ip), command], { timeoutMs, env: { ...process.env, PATH: toolPath() } });
	}

	private async sshOrThrow(user: string, ip: MachineAddress, command: string, what: string, timeoutMs?: number): Promise<string> {
		const result = await this.ssh(user, ip, command, timeoutMs);
		if (result.code !== 0) {
			throw new Error(`${what}: ${redactCredentials(result.stderr.trim().split('\n').pop() ?? '') || 'the machine did not answer over SSH'}`);
		}
		return result.stdout;
	}

	/** A tailnet address can be handed to a new machine; its old host key must not block it. */
	private async forgetHostKey(ip: string): Promise<void> {
		await runProcess('ssh-keygen', ['-R', ip, '-f', this.knownHostsFile], { timeoutMs: 10_000, env: { ...process.env, PATH: toolPath() } });
		await fs.rm(`${this.knownHostsFile}.old`, { force: true });
	}

	/**
	 * Everything this computer needs to reach the machine's server, read once over SSH (which
	 * Tailscale authenticates and encrypts): the server's own token, a paired device token for the
	 * tunnel's session, the workbench server's connection token, the TLS port and the certificate's
	 * SHA-256. The pairing code is made and spent on the machine's own loopback, in one command.
	 */
	private async readServerAccess(id: string, ip: MachineAddress, port: number): Promise<void> {
		const dir = CLOUD_SERVER_TOKEN_FILE.slice(0, CLOUD_SERVER_TOKEN_FILE.lastIndexOf('/'));
		// How the machine's Devices list names this computer.
		const label = `Volt on ${hostname().replace(/\.local$/, '').replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 60) || 'this computer'}`;
		const script = [
			'set -e',
			`d=${dir}; b=http://127.0.0.1:${port}; t=$(cat "$d/token")`,
			// The token goes to curl on stdin (printf is a shell builtin), so it is in no process's arguments.
			'auth() { printf \'Authorization: Bearer %s\\n\' "$t"; }',
			'code=$(auth | curl -fsS -m 10 -X POST -H @- "$b/api/auth/code")',
			`pair=$(jq -c --arg label ${shellQuote(label)} '{code: .code, client: {label: $label, kind: "web", os: "macOS"}}' <<<"$code" | curl -fsS -m 10 -X POST -H 'Content-Type: application/json' -d @- "$b/api/auth/pair")`,
			'ticket=$(auth | curl -fsS -m 10 -X POST -H @- "$b/api/workbench/exthost-ticket")',
			`sha=$(openssl x509 -in "$d/tls/tls-cert.pem" -outform der 2>/dev/null | sha256sum | cut -d' ' -f1)`,
			// The answers reach jq on stdin and the token from its file: none of them is an argument.
			`printf '%s\\n' "$code" "$pair" "$ticket" | jq -cs --arg sha "$sha" --rawfile token "$d/token" --slurpfile runtime "$d/runtime.json" '{token: ($token | gsub("\\\\s"; "")), sha: $sha, pin: .[0].pin, deviceToken: .[1].token, workbenchToken: .[2].connectionToken, tlsPort: $runtime[0].tlsPort}'`,
		].join('\n');
		const answer: unknown = JSON.parse(await this.sshOrThrow(CLOUD_AGENT_USER, ip, script, 'The Volt server on the machine could not be paired', 45_000));
		const token = asString(at(answer, 'token'));
		const deviceToken = asString(at(answer, 'deviceToken'));
		const workbenchToken = asString(at(answer, 'workbenchToken'));
		const tlsPort = asNumber(at(answer, 'tlsPort'));
		const sha = asString(at(answer, 'sha')) ?? '';
		// The pin as the server states it, else the hash of its certificate file.
		const pin = asString(at(answer, 'pin')) ?? (/^[0-9a-f]{64}$/.test(sha) ? Buffer.from(sha, 'hex').toString('base64url') : undefined);
		if (!token || !deviceToken || !workbenchToken || !tlsPort || !pin) {
			throw new Error('The Volt server on the machine did not give this computer a session (it needs Volt 0.0.6 or newer, listening on the network).');
		}
		await this.secrets.set(machineTokenKey(id), token);
		await this.secrets.set(deviceTokenKey(id), deviceToken);
		await this.secrets.set(workbenchTokenKey(id), workbenchToken);
		this.closeTunnel(id);
		await this.change(id, machine => machine, { tlsPort, pin });
	}

	/** The server answers `/health` with its own token, over TLS with the pinned certificate. */
	private async healthy(id: string, ip: MachineAddress): Promise<boolean> {
		const { tlsPort, pin } = this.record(id).internal;
		const token = await this.secrets.get(machineTokenKey(id));
		if (!token || !tlsPort || !pin) {
			return false;
		}
		try {
			// Volt Link: the same TLS listener and the same pin, through the link's loopback port.
			const authority = typeof ip === 'string' ? `${ip}:${tlsPort}` : `${LOOPBACK}:${ip.voltPort}`;
			const response = await pinnedRequest(`https://${authority}/health`, pin, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 5_000 });
			return response.status === 200;
		} catch {
			return false;
		}
	}

	// --- expiry

	private armExpiry(id: string): void {
		clearTimeout(this.expiryTimers.get(id));
		this.expiryTimers.delete(id);
		const record = this.records.get(id);
		if (this.disposed || !record || isTerminalState(record.machine.state) || record.machine.expiresAt === undefined || record.internal.adopted) {
			return;
		}
		const wait = Math.max(0, record.machine.expiresAt - Date.now());
		this.expiryTimers.set(id, setTimeout(() => {
			this.expiryTimers.delete(id);
			this.logService.info(`[volt cloud] ${id} reached its expiry; terminating it`);
			this.terminate(id).catch(error => this.logService.error(`[volt cloud] could not terminate ${id} at its expiry: ${message(error)}`));
		}, Math.min(wait, 2 ** 31 - 1)));
	}

	/**
	 * EventBridge Scheduler terminates the instance at its expiry even when this computer is off.
	 * Many accounts do not allow it (iam:PassRole to the scheduler); then it is recorded as skipped,
	 * and the in-VM timer and this process stay the ones that end the machine.
	 */
	private async scheduleReaper(id: string, o: { region: string; account: string; partition: string; instanceId: string; shared: boolean }): Promise<void> {
		const record = this.records.get(id);
		if (!record || record.machine.expiresAt === undefined) {
			return;
		}
		const name = this.names(id).resource;
		const group = o.shared ? CLOUD_SCHEDULE_GROUP : name;
		const roleName = o.shared ? CLOUD_REAPER_ROLE : `${name}-reaper`;
		const roleArn = `arn:${o.partition}:iam::${o.account}:role/${roleName}`;
		try {
			if (!o.shared) {
				await this.aws(['iam', 'create-role', '--role-name', roleName, '--tags', `Key=${CLOUD_FABRIC_TAG},Value=${CLOUD_FABRIC_ENV}`, `Key=worker,Value=${id}`,
					'--assume-role-policy-document', JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'scheduler.amazonaws.com' }, Action: 'sts:AssumeRole', Condition: { StringEquals: { 'aws:SourceAccount': o.account } } }] })]);
				await this.aws(['iam', 'put-role-policy', '--role-name', roleName, '--policy-name', 'terminate-tagged', '--policy-document', JSON.stringify({
					Version: '2012-10-17', Statement: [{
						Effect: 'Allow', Action: 'ec2:TerminateInstances', Resource: `arn:${o.partition}:ec2:${o.region}:${o.account}:instance/*`,
						Condition: { StringEquals: { [`aws:ResourceTag/${CLOUD_FABRIC_TAG}`]: CLOUD_FABRIC_ENV, 'aws:ResourceTag/worker': id } },
					}]
				})]);
				await this.aws(['scheduler', 'create-schedule-group', '--name', group, '--tags', `Key=${CLOUD_FABRIC_TAG},Value=${CLOUD_FABRIC_ENV}`, `Key=worker,Value=${id}`], { region: o.region });
			}
			await this.createSchedule(o.region, group, name, roleArn, o.instanceId, record.machine.expiresAt);
			await this.change(id, machine => machine, { reaper: 'scheduled' });
			await this.saveSettings({ reaper: 'scheduled' });
		} catch (error) {
			const why = isAwsError(error, 'denied') ? `skipped (denied: ${error.action ?? 'scheduler'})` : `skipped (${message(error).slice(0, 120)})`;
			this.logService.info(`[volt cloud] outside reaper for ${id} ${why}`);
			if (this.records.has(id)) {
				await this.change(id, machine => machine, { reaper: 'skipped' });
			}
			await this.saveSettings({ reaper: why });
			if (!o.shared) {
				await this.deleteReaper(id, o.region, false);
			}
		}
	}

	private async createSchedule(region: string, group: string, name: string, roleArn: string, instanceId: string, expiresAt: number): Promise<void> {
		// Five minutes after the machine's own timer, so the outside one is the backstop.
		const at5 = new Date(expiresAt + 5 * 60_000).toISOString().slice(0, 19);
		await this.aws(['scheduler', 'create-schedule', '--name', name, '--group-name', group, '--schedule-expression', `at(${at5})`,
			'--schedule-expression-timezone', 'UTC', '--flexible-time-window', 'Mode=OFF', '--action-after-completion', 'DELETE',
			'--target', JSON.stringify({ Arn: 'arn:aws:scheduler:::aws-sdk:ec2:terminateInstances', RoleArn: roleArn, Input: JSON.stringify({ InstanceIds: [instanceId] }) })], { region });
	}

	private async deleteReaper(id: string, region: string, shared: boolean): Promise<string[]> {
		const name = this.names(id).resource;
		const left: string[] = [];
		const gone = async (what: string, args: readonly string[], o: { region?: string } = {}) => {
			try {
				await this.aws(args, o);
			} catch (error) {
				// Never made (the account does not allow the reaper), or already gone.
				if (!isAwsError(error, 'notFound') && !isAwsError(error, 'denied')) {
					left.push(`${what} (${message(error).slice(0, 80)})`);
				}
			}
		};
		if (shared) {
			await gone(`schedule ${name}`, ['scheduler', 'delete-schedule', '--name', name, '--group-name', CLOUD_SCHEDULE_GROUP], { region });
			return left;
		}
		await gone(`schedule group ${name}`, ['scheduler', 'delete-schedule-group', '--name', name], { region });
		await gone(`role policy of ${name}-reaper`, ['iam', 'delete-role-policy', '--role-name', `${name}-reaper`, '--policy-name', 'terminate-tagged']);
		await gone(`role ${name}-reaper`, ['iam', 'delete-role', '--role-name', `${name}-reaper`]);
		return left;
	}

	// --- stop, resume, terminate, extend

	stop(id: string): Promise<ICloudMachine> {
		return this.exclusive(id, async () => {
			await this.loaded;
			const { machine } = this.record(id);
			if (!machine.instanceId || !machine.region) {
				throw new Error('This machine has no instance to stop.');
			}
			const region = machine.region;
			const instanceId = machine.instanceId;
			await this.move(id, 'stopping');
			this.closeLink(id);
			try {
				await this.aws(['ec2', 'stop-instances', '--instance-ids', instanceId], { region });
				await this.poll(id, state => state === 'stopping', 4_000, 5 * 60_000, 'The instance did not stop in 5 minutes.', async () => await this.instanceState(region, instanceId) === 'stopped' ? true : undefined);
				return await this.move(id, 'stopped');
			} catch (error) {
				await this.fail(id, error);
				return this.record(id).machine;
			}
		});
	}

	resume(id: string): Promise<ICloudMachine> {
		return this.exclusive(id, async () => {
			await this.loaded;
			const { machine } = this.record(id);
			if (!machine.instanceId || !machine.region) {
				throw new Error('This machine has no instance to resume.');
			}
			if (machine.expiresAt !== undefined && machine.expiresAt <= Date.now()) {
				throw new Error('This machine is past its expiry; extend it first.');
			}
			const region = machine.region;
			const instanceId = machine.instanceId;
			const resuming = (state: CloudMachineState) => state === 'resuming';
			await this.move(id, 'resuming');
			try {
				await this.aws(['ec2', 'start-instances', '--instance-ids', instanceId], { region });
				await this.poll(id, resuming, 3_000, 5 * 60_000, 'The instance did not start in 5 minutes.', async () => await this.instanceState(region, instanceId) === 'running' ? true : undefined);
				if (machine.via === 'relay') {
					this.relayOnline.delete(id);
					await this.poll(id, resuming, 2_000, 5 * 60_000, 'The machine\'s runner did not come back online on your relay.', async () => this.relayRunnerOnline(id) ? true : undefined);
					return await this.move(id, 'ready');
				}
				const port = machine.serverPort ?? CLOUD_SERVER_PORT;
				if (machine.via === 'link') {
					// Its link key and its sidecar unit are on its disk: it serves again by itself.
					this.closeLink(id);
					await this.poll(id, resuming, 2_000, 5 * 60_000, 'This computer could not reach the machine over Volt Link after it started.', async () => (await this.link(id)).path ? true : undefined);
					await this.poll(id, resuming, 2_000, 2 * 60_000, 'The Volt server on the machine did not answer after resuming.', async () => {
						const at = await this.address(id, resuming).catch(() => undefined);
						if (at === undefined) {
							return undefined;
						}
						if (await this.healthy(id, at)) {
							return true;
						}
						if (!this.record(id).internal.pin || !await this.secrets.has(deviceTokenKey(id))) {
							await this.readServerAccess(id, at, port).catch(() => undefined);
						}
						return undefined;
					});
					return await this.move(id, 'ready');
				}
				const host = machine.tailnetHost ?? this.names(id).host;
				// An ephemeral node that was offline for long is removed from the tailnet and cannot return.
				const ip = await this.poll(id, resuming, 3_000, 4 * 60_000, 'The machine did not come back to your tailnet. Tailscale removes an ephemeral machine that was offline for a while; terminate this one and launch a new one.', async () => {
					const peer = findPeer(await tailscaleStatus(), host);
					return peer?.online ? peerIPv4(peer) : undefined;
				});
				if (ip !== machine.tailnetIp) {
					await this.forgetHostKey(ip);
					await this.change(id, current => ({ ...current, tailnetIp: ip }));
				}
				await this.poll(id, resuming, 2_000, 2 * 60_000, 'The Volt server on the machine did not answer after resuming.', async () => {
					if (await this.healthy(id, ip)) {
						return true;
					}
					// Its session may not have been kept on this computer: pair again.
					if (!this.record(id).internal.pin || !await this.secrets.has(deviceTokenKey(id))) {
						await this.readServerAccess(id, ip, port).catch(() => undefined);
					}
					return undefined;
				});
				return await this.move(id, 'ready');
			} catch (error) {
				await this.fail(id, error);
				return this.record(id).machine;
			}
		});
	}

	terminate(id: string): Promise<ICloudMachine> {
		// Not behind a running launch: terminating is how a launch is cancelled.
		const record = this.records.get(id);
		if (record && isLaunchingState(record.machine.state)) {
			return this.doTerminate(id);
		}
		return this.exclusive(id, () => this.doTerminate(id));
	}

	private async doTerminate(id: string): Promise<ICloudMachine> {
		await this.loaded;
		const { machine, internal } = this.record(id);
		if (machine.state === 'terminated') {
			return machine;
		}
		if (machine.state !== 'terminating') {
			await this.move(id, 'terminating');
		}
		clearTimeout(this.expiryTimers.get(id));
		this.expiryTimers.delete(id);
		const region = machine.region ?? await this.defaultRegion();
		const names = this.names(id);
		const ownsNamedResources = /^w[0-9a-f]{6}$/.test(id);
		const left: string[] = [];
		const gone = async (what: string, args: readonly string[], o: { region?: string } = {}) => {
			try {
				await this.aws(args, o);
			} catch (error) {
				if (!isAwsError(error, 'notFound')) {
					left.push(`${what} (${isAwsError(error, 'denied') ? `denied: ${error.action}` : message(error).slice(0, 80)})`);
				}
			}
		};

		try {
			this.closeLink(id);
			// Leave the tailnet first, so the node disappears at once instead of when it times out.
			if (machine.tailnetIp && !internal.adopted) {
				await this.ssh(CLOUD_ADMIN_USER, machine.tailnetIp, 'sudo tailscale logout', 12_000);
				await this.forgetHostKey(machine.tailnetIp).catch(() => undefined);
			} else if (internal.desktopKey && machine.desktop) {
				// A relay machine that joined the tailnet for its desktop view.
				const peer = findPeer(await tailscaleStatus().catch(() => ({ installed: false, running: false, peers: [] })), machine.tailnetHost ?? names.host);
				const ip = peer?.online ? peerIPv4(peer) : undefined;
				if (ip) {
					await this.ssh(CLOUD_ADMIN_USER, ip, 'sudo tailscale logout', 12_000);
					await this.forgetHostKey(ip).catch(() => undefined);
				}
			}

			// The instance: the one on record, and any other with this worker's tag (a launch that was
			// cut off after AWS started it).
			const instanceIds = new Set<string>(machine.instanceId ? [machine.instanceId] : []);
			if (ownsNamedResources) {
				const found = await this.aws(['ec2', 'describe-instances', '--filters', `Name=tag:${CLOUD_FABRIC_TAG},Values=${CLOUD_FABRIC_ENV}`, `Name=tag:worker,Values=${id}`,
					'Name=instance-state-name,Values=pending,running,stopping,stopped'], { region });
				for (const reservation of asArray(at(found, 'Reservations'))) {
					for (const instance of asArray(at(reservation, 'Instances'))) {
						const instanceId = asString(at(instance, 'InstanceId'));
						if (instanceId) {
							instanceIds.add(instanceId);
						}
					}
				}
			}
			for (const instanceId of instanceIds) {
				try {
					await this.aws(['ec2', 'terminate-instances', '--instance-ids', instanceId], { region });
				} catch (error) {
					if (!isAwsError(error, 'notFound')) {
						throw error;
					}
				}
			}
			for (const instanceId of instanceIds) {
				const deadline = Date.now() + 5 * 60_000;
				for (; ;) {
					const state = await this.instanceState(region, instanceId);
					if (state === 'terminated' || state === 'missing') {
						break;
					}
					if (Date.now() > deadline) {
						throw new Error(`Instance ${instanceId} did not terminate in 5 minutes.`);
					}
					await sleep(4_000);
				}
			}

			// Everything else made for it.
			if (ownsNamedResources) {
				await gone('join key', ['ssm', 'delete-parameter', '--name', `${names.paramPrefix}/${machine.via === 'relay' ? CLOUD_RELAY_CODE_PARAMETER : machine.via === 'link' ? CLOUD_LINK_KEY_PARAMETER : CLOUD_JOIN_KEY_PARAMETER}`], { region });
				// A Volt Link machine's SSH key and host key: of no use without the machine.
				await fs.rm(this.linkKeys(id).dir, { recursive: true, force: true });
				if (internal.desktopKey) {
					await gone('tailnet join key', ['ssm', 'delete-parameter', '--name', `${names.paramPrefix}/${CLOUD_JOIN_KEY_PARAMETER}`], { region });
				}
				if (internal.claudeToken) {
					// Normally gone already: the machine deletes it once read. Not if it never booted that far.
					await gone('Claude token', ['ssm', 'delete-parameter', '--name', `${names.paramPrefix}/${CLOUD_CLAUDE_TOKEN_PARAMETER}`], { region });
				}
				left.push(...await this.deleteReaper(id, region, !!internal.sharedRole));
				let securityGroupId = internal.securityGroupId;
				if (!securityGroupId) {
					const groups = await this.aws(['ec2', 'describe-security-groups', '--filters', `Name=group-name,Values=${names.resource}`], { region }).catch(() => undefined);
					securityGroupId = asString(at(asArray(at(groups, 'SecurityGroups'))[0], 'GroupId'));
				}
				if (securityGroupId) {
					// The group stays attached for a few seconds after the instance is gone.
					for (let attempt = 1; ; attempt++) {
						try {
							await this.aws(['ec2', 'delete-security-group', '--group-id', securityGroupId], { region });
							break;
						} catch (error) {
							if (isAwsError(error, 'notFound')) {
								break;
							}
							if (attempt >= 6) {
								left.push(`security group ${securityGroupId} (${message(error).slice(0, 80)})`);
								break;
							}
							await sleep(5_000);
						}
					}
				}
				if (!internal.sharedRole) {
					// By name: listing profiles is denied in some accounts.
					await gone('role policy', ['iam', 'delete-role-policy', '--role-name', names.resource, '--policy-name', 'worker-params']);
					await gone('instance profile role', ['iam', 'remove-role-from-instance-profile', '--instance-profile-name', names.resource, '--role-name', names.resource]);
					await gone(`instance profile ${names.resource}`, ['iam', 'delete-instance-profile', '--instance-profile-name', names.resource]);
					await gone(`role ${names.resource}`, ['iam', 'delete-role', '--role-name', names.resource]);
				}
			}
			this.closeTunnel(id);
			await this.secrets.delete(machineTokenKey(id));
			await this.secrets.delete(deviceTokenKey(id));
			await this.secrets.delete(relayCodeKey(id));
			this.relayOnline.delete(id);
			await this.secrets.delete(workbenchTokenKey(id));
			if (left.length) {
				this.logService.warn(`[volt cloud] ${id} terminated; left behind: ${left.join('; ')}`);
			}
			return await this.move(id, 'terminated', left.length ? { error: `Terminated. Could not delete: ${left.join('; ')}` } : {});
		} catch (error) {
			// Still `terminating` on disk: the next start, or the user, tries again.
			const text = message(error);
			this.logService.error(`[volt cloud] could not terminate ${id}: ${text}`);
			await this.change(id, current => ({ ...current, error: `Could not terminate: ${text}`, updatedAt: Date.now() }));
			throw new Error(`The machine could not be terminated: ${text}`);
		}
	}

	extend(id: string, hours: number): Promise<ICloudMachine> {
		return this.exclusive(id, async () => {
			await this.loaded;
			if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) {
				throw new Error(`Extend a machine by up to ${MAX_HOURS} hours.`);
			}
			const { machine, internal } = this.record(id);
			if (isTerminalState(machine.state) || machine.state === 'terminating' || machine.state === 'failed') {
				throw new Error('This machine cannot be extended any more.');
			}
			if (machine.expiresAt === undefined) {
				throw new Error('This machine has no time limit: it runs until you stop it.');
			}
			if (machine.via === 'relay') {
				// Its own poweroff timer cannot be moved without a way in.
				throw new Error('A machine on Volt Relay keeps the lifetime it was launched with. Launch with Never to have no limit.');
			}
			if (machine.via === 'link') {
				// Moving the timer takes root, and this computer signs in as the agent's user only.
				throw new Error(LINK_MACHINE_EXPIRY);
			}
			// Never more than MAX_HOURS ahead of now.
			const expiresAt = Math.min(Math.max(machine.expiresAt, Date.now()) + hours * 3600_000, Date.now() + MAX_HOURS * 3600_000);
			// The machine's own timer first: if it cannot be moved, the old deadline stands.
			if (machine.tailnetIp && machine.state !== 'stopped' && machine.state !== 'stopping') {
				const seconds = Math.floor(expiresAt / 1000);
				await this.sshOrThrow(CLOUD_ADMIN_USER, machine.tailnetIp, `echo ${seconds} | sudo tee ${CLOUD_EXPIRY_FILE} >/dev/null && sudo ${CLOUD_GUARD_COMMAND}`, 'The expiry on the machine could not be changed');
			}
			const updated = await this.change(id, current => ({ ...current, expiresAt, updatedAt: Date.now() }));
			this.armExpiry(id);
			if (internal.reaper === 'scheduled' && machine.instanceId && machine.region) {
				// A schedule cannot be moved in place without repeating all of it: replace it.
				const name = this.names(id).resource;
				const group = internal.sharedRole ? CLOUD_SCHEDULE_GROUP : name;
				try {
					const existing = await this.aws(['scheduler', 'get-schedule', '--name', name, '--group-name', group], { region: machine.region });
					const roleArn = asString(at(existing, 'Target', 'RoleArn'));
					if (roleArn) {
						await this.aws(['scheduler', 'delete-schedule', '--name', name, '--group-name', group], { region: machine.region });
						await this.createSchedule(machine.region, group, name, roleArn, machine.instanceId, expiresAt);
					}
				} catch (error) {
					this.logService.warn(`[volt cloud] the outside reaper of ${id} could not be moved: ${message(error)}`);
				}
			}
			return updated;
		});
	}

	// --- using a machine

	/** The machine's tunnel on this computer's loopback, started on first use. */
	private async tunnel(id: string): Promise<{ readonly tunnel: CloudTunnel; readonly port: number } | undefined> {
		await this.loaded;
		const record = this.records.get(id);
		if (!record || record.machine.via === 'relay' || !isUsableState(record.machine.state)) {
			return undefined;
		}
		const ip = await this.address(id).catch(error => {
			this.logService.warn(`[volt cloud] ${id} cannot be reached: ${message(error)}`);
			return undefined;
		});
		if (ip === undefined) {
			return undefined;
		}
		let tunnel = this.tunnels.get(id);
		if (!tunnel) {
			if (!record.internal.pin || !record.internal.tlsPort || !await this.secrets.has(deviceTokenKey(id))) {
				// A machine set up by an older build, or secrets the keychain no longer opens.
				await this.readServerAccess(id, ip, record.machine.serverPort ?? CLOUD_SERVER_PORT);
			}
			const { pin, tlsPort } = this.record(id).internal;
			const deviceToken = await this.secrets.get(deviceTokenKey(id));
			if (!pin || !tlsPort || !deviceToken) {
				return undefined;
			}
			// Another call may have made it while this one read the secrets.
			tunnel = this.tunnels.get(id) ?? new CloudTunnel(typeof ip === 'string' ? { host: ip, port: tlsPort, pin, deviceToken } : { host: LOOPBACK, port: ip.voltPort, pin, deviceToken }, undefined, () => this.logService.error(`[volt cloud] ${id}: certificate changed; the connection was refused. Terminate the machine and launch a new one.`));
			this.tunnels.set(id, tunnel);
		}
		const port = await tunnel.listen();
		return this.tunnels.get(id) === tunnel ? { tunnel, port } : undefined;
	}

	/**
	 * Where the machine's server listens, its pinned certificate and this computer's session with it,
	 * for a proxy in this same process (the agent server's `/machine/<id>/`). Never sent to a window.
	 */
	async tunnelTarget(id: string): Promise<ICloudTunnelTarget | undefined> {
		return (await this.tunnel(id).catch(() => undefined))?.tunnel.target;
	}

	async connection(id: string): Promise<ICloudMachineConnection | undefined> {
		const opened = await this.tunnel(id).catch(error => {
			this.logService.warn(`[volt cloud] no connection to ${id}: ${message(error)}`);
			return undefined;
		});
		const machine = this.records.get(id)?.machine;
		const [token, workbenchToken] = await Promise.all([this.secrets.get(machineTokenKey(id)), this.secrets.get(workbenchTokenKey(id))]);
		// A Volt Link machine has no address of its own here: everything goes through loopback forwards.
		const tailnetIp = machine?.via === 'link' ? LOOPBACK : machine?.tailnetIp;
		if (!opened || !machine || !tailnetIp || !token || !workbenchToken) {
			return undefined;
		}
		return {
			url: `ws://127.0.0.1:${opened.port}/ws?${VOLT_TUNNEL_TICKET_QUERY}=${opened.tunnel.issueTicket()}`,
			httpUrl: `http://127.0.0.1:${opened.port}`,
			tunnelPort: opened.port,
			token,
			workbenchToken,
			workspacePath: machine.workspacePath ?? CLOUD_WORKSPACE_PATH,
			host: machine.tailnetHost ?? tailnetIp,
			tailnetIp,
		};
	}

	async tunnelTicket(id: string): Promise<string> {
		const opened = await this.tunnel(id);
		if (!opened) {
			throw new Error('The machine is not running.');
		}
		return opened.tunnel.issueTicket();
	}

	//#region Port forwarding

	/** `<machine>:<remote port>` → the local port and the SSH process holding it. */
	private readonly forwards = new Map<string, { readonly localPort: number; readonly child: ReturnType<typeof spawn> }>();

	async forwardPort(id: string, remotePort: number): Promise<{ readonly localPort: number }> {
		await this.loaded;
		if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
			throw new Error(`Not a port: ${remotePort}`);
		}
		const key = `${id}:${remotePort}`;
		const existing = this.forwards.get(key);
		if (existing && existing.child.exitCode === null) {
			return { localPort: existing.localPort };
		}
		const ip = await this.address(id);
		if (typeof ip !== 'string') {
			// Volt Link: one more loopback listener of the link child, for that one port of the machine.
			const localPort = await (await this.link(id)).forward(remotePort, await freeLoopbackPort(remotePort));
			this.logService.info(`[volt cloud] ${id}: port ${remotePort} forwarded to ${LOOPBACK}:${localPort} over Volt Link`);
			return { localPort };
		}
		const localPort = await freeLoopbackPort(remotePort);
		// Loopback on both ends: only this Mac reaches it, and only that one port of the machine.
		const child = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`, ...this.sshArgs(CLOUD_AGENT_USER, ip)], { stdio: 'ignore', env: { ...process.env, PATH: toolPath() } });
		this.forwards.set(key, { localPort, child });
		child.on('exit', () => {
			if (this.forwards.get(key)?.child === child) {
				this.forwards.delete(key);
			}
		});
		this._register({ dispose: () => child.kill() });
		const deadline = Date.now() + 15_000;
		while (Date.now() < deadline) {
			if (child.exitCode !== null) {
				throw new Error(`Could not forward port ${remotePort} from the machine.`);
			}
			if (await canConnect(localPort)) {
				this.logService.info(`[volt cloud] ${id}: port ${remotePort} forwarded to 127.0.0.1:${localPort}`);
				return { localPort };
			}
			await new Promise(resolve => setTimeout(resolve, 200));
		}
		child.kill();
		throw new Error(`Port ${remotePort} on the machine did not answer.`);
	}

	//#endregion

	//#region Desktop view

	async desktopAccess(id: string): Promise<ICloudDesktopAccess> {
		await this.loaded;
		const { machine, internal } = this.record(id);
		if (!machine.desktop) {
			throw new Error('This machine was launched without a desktop view. Add a Tailscale join key in Settings > Cloud Machines and launch a new one.');
		}
		if (!isUsableState(machine.state)) {
			throw new Error('The machine is not running.');
		}
		const status = await tailscaleStatus();
		if (!status.running) {
			throw new Error(status.installed
				? 'Tailscale is not connected on this computer. The desktop of a machine shows only inside your tailnet: open Tailscale, connect, and try again.'
				: 'The desktop of a machine shows only inside your tailnet. Install Tailscale on this computer (https://tailscale.com/download), sign in, and try again.');
		}
		const name = machine.tailnetHost ?? this.names(id).host;
		const peer = findPeer(status, name);
		const ip = peer?.online ? peerIPv4(peer) : undefined;
		if (!peer || !ip) {
			throw new Error(`${name} is not on your tailnet${peer ? ' right now' : ''}. A machine joins a few minutes after it starts; if it never does, check that the join key was valid and tagged ${TAILSCALE_WORKER_TAG}.`);
		}
		if (machine.via === 'relay' && internal.desktopIp !== ip) {
			// The address may have belonged to an earlier machine.
			await this.forgetHostKey(ip).catch(() => undefined);
			await this.change(id, current => current, { desktopIp: ip });
		}
		// The state is world-readable; TailRemote's own link (with its token, when it has one) is the agent user's.
		const result = await this.ssh(CLOUD_AGENT_USER, ip, `cat ${CLOUD_DESKTOP_STATE_FILE} 2>/dev/null || echo installing; echo ---; export XDG_RUNTIME_DIR=/run/user/$(id -u); tailremote url 2>/dev/null; tailremote status 2>/dev/null; cat ${CLOUD_DESKTOP_ACCESS_FILE} 2>/dev/null`);
		if (result.code !== 0) {
			throw new Error(`The machine did not answer over Tailscale SSH: ${redactCredentials(result.stderr.trim().split('\n').pop() ?? '') || 'no answer'}. The tailnet policy must let you SSH to ${TAILSCALE_WORKER_TAG} as "${CLOUD_AGENT_USER}".`);
		}
		const [state = '', ...rest] = result.stdout.split('---');
		const stage = state.trim().split('\n').pop()?.trim() ?? '';
		if (stage.startsWith('failed:')) {
			throw new Error(`The desktop could not be set up on this machine: ${stage.slice('failed:'.length).trim()}.`);
		}
		if (stage !== 'ready') {
			throw new Error('The desktop is still being installed on this machine. Try again in a minute.');
		}
		const host = peer.dnsName || ip;
		return { url: desktopViewerUrl(rest.join('---'), [peer.dnsName, peer.hostName, name, ...peer.ips], host), host };
	}

	//#endregion

	//#region Agent sign-in on the machine

	/** Sign-ins waiting for the code from the provider's page, by machine. */
	private readonly signIns = new Map<string, { readonly child: ReturnType<typeof spawn>; output: string; exited?: number }>();

	async agentSignInStatus(id: string, _agent: CloudAgent): Promise<ICloudAgentSignIn> {
		await this.loaded;
		// A machine launched with a setup-token has it in a file of the agent's user, not in Claude's own store.
		const withToken = this.record(id).internal.claudeToken && this.record(id).machine.via === 'link'
			? `[ -s ${CLOUD_CLAUDE_TOKEN_FILE} ] && export CLAUDE_CODE_OAUTH_TOKEN="$(tr -d '[:space:]' < ${CLOUD_CLAUDE_TOKEN_FILE})"; `
			: '';
		const result = await this.ssh(CLOUD_AGENT_USER, await this.address(id), `${withToken}claude auth status --json`);
		try {
			const status = asRecord(JSON.parse(result.stdout));
			const signedIn = status?.loggedIn === true;
			const method = asString(status?.authMethod);
			return { signedIn, detail: signedIn ? (method ? `Claude · ${method}` : 'Claude') : 'Not signed in' };
		} catch {
			return { signedIn: false, detail: redactCredentials(result.stderr.trim().split('\n').pop() ?? '') || 'Claude Code did not answer' };
		}
	}

	async beginAgentSignIn(id: string, agent: CloudAgent): Promise<{ readonly url: string; readonly needsCode: boolean }> {
		await this.loaded;
		const ip = await this.address(id);
		await this.cancelAgentSignIn(id, agent);
		// `claude auth login` wants a terminal: -tt gives it one on the machine. Its output carries the
		// sign-in page; it then waits for the code that page shows. Nothing here is logged.
		const child = spawn('ssh', ['-tt', ...this.sshArgs(CLOUD_AGENT_USER, ip), 'claude auth login'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PATH: toolPath() } });
		const session: { readonly child: ReturnType<typeof spawn>; output: string; exited?: number } = { child, output: '' };
		this.signIns.set(id, session);
		const onData = (chunk: Buffer) => { session.output = (session.output + chunk.toString('utf8')).slice(-64_000); };
		child.stdout?.on('data', onData);
		child.stderr?.on('data', onData);
		child.on('exit', code => { session.exited = code ?? 1; });
		const url = await new Promise<string>((resolve, reject) => {
			const started = Date.now();
			const poll = setInterval(() => {
				const found = /https:\/\/claude\.ai\/oauth\/authorize\?[A-Za-z0-9_\-.~%=&]+/.exec(stripTerminalCodes(session.output));
				if (found) {
					clearInterval(poll);
					resolve(found[0]);
				} else if (session.exited !== undefined || Date.now() - started > 30_000) {
					clearInterval(poll);
					reject(new Error(session.exited !== undefined ? 'Claude Code ended before it showed a sign-in page.' : 'Claude Code did not show a sign-in page in 30 seconds.'));
				}
			}, 200);
		});
		return { url, needsCode: true };
	}

	async completeAgentSignIn(id: string, agent: CloudAgent, code: string): Promise<ICloudAgentSignIn> {
		const session = this.signIns.get(id);
		if (!session || session.exited !== undefined) {
			throw new Error('The sign-in on the machine is no longer waiting. Start it again.');
		}
		session.child.stdin?.write(`${code.trim()}\r`);
		const finished = await new Promise<boolean>(resolve => {
			const started = Date.now();
			const poll = setInterval(() => {
				const text = stripTerminalCodes(session.output);
				if (session.exited !== undefined || /logged in|login successful|signed in/i.test(text.slice(-2000))) {
					clearInterval(poll);
					resolve(true);
				} else if (Date.now() - started > 60_000) {
					clearInterval(poll);
					resolve(false);
				}
			}, 300);
		});
		if (session.exited === undefined) {
			session.child.kill();
		}
		this.signIns.delete(id);
		const status = await this.agentSignInStatus(id, agent);
		if (!status.signedIn) {
			const why = /invalid|expired|error/i.exec(stripTerminalCodes(session.output).slice(-600));
			return { signedIn: false, detail: why ? 'Claude did not accept that code. Start again and paste the newest code.' : finished ? 'Claude Code did not finish signing in.' : 'Claude Code did not answer in a minute.' };
		}
		return status;
	}

	async cancelAgentSignIn(id: string, _agent: CloudAgent): Promise<void> {
		const session = this.signIns.get(id);
		if (session) {
			this.signIns.delete(id);
			if (session.exited === undefined) {
				session.child.kill();
			}
		}
	}

	//#endregion

	async fetchWorkspace(id: string, remotePath: string, localPath: string): Promise<{ readonly localPath: string; readonly head: string; readonly files: number }> {
		await this.loaded;
		const ip = await this.address(id);
		if (!/^\/[\w./@+ -]*$/.test(remotePath) || remotePath.split('/').includes('..')) {
			throw new Error('The folder on the machine must be an absolute path.');
		}
		// A page that cannot browse this computer's folders (a machine's tab in a browser) names one under home.
		if (localPath === '~' || localPath?.startsWith('~/')) {
			localPath = join(homedir(), localPath.slice(2));
		}
		if (!localPath || !/^([A-Za-z]:)?[\\/]/.test(localPath)) {
			throw new Error('The folder on this computer must be an absolute path.');
		}
		const remote = shellQuote(remotePath);
		// Through HostGit: the bundle comes from the machine, so nothing in it (or in the folder it lands in) may run a hook or fsmonitor here.
		const git = (cwd: string, args: readonly string[]) => runHostGit({ cwd, args, timeoutMs: 5 * 60_000, env: { GIT_TERMINAL_PROMPT: '0' } }, { baseEnv: { ...process.env, PATH: toolPath() } });
		const gitOrThrow = async (cwd: string, args: readonly string[], what: string) => {
			const result = await git(cwd, args);
			if (result.exitCode !== 0) {
				throw new Error(`${what}: ${redactCredentials((result.error ?? result.stderr).trim().split('\n').pop() || 'git failed')}`);
			}
			return result.stdout.trim();
		};

		// Whatever is not committed there yet becomes a commit, so the bundle has all of it.
		await this.sshOrThrow(CLOUD_AGENT_USER, ip,
			// Only changes to files the repository tracks: untracked files (.env, local settings) stay on the machine.
			`cd ${remote} && git rev-parse --git-dir >/dev/null 2>&1 || git init -q -b main; cd ${remote} && git add -u && (git diff --cached --quiet || git -c user.name=Volt -c user.email=volt@localhost commit -q -m "Work from Volt cloud machine ${id}")`,
			'The work on the machine could not be committed', 2 * 60_000);
		const branch = (await this.sshOrThrow(CLOUD_AGENT_USER, ip, `cd ${remote} && git rev-parse --abbrev-ref HEAD && git rev-parse --verify -q HEAD`, 'The folder on the machine has no commits to bring back')).trim().split('\n')[0];
		if (!/^[\w./-]+$/.test(branch)) {
			throw new Error('The folder on the machine is not on a branch.');
		}

		const bundle = join(tmpdir(), `volt-cloud-${id}-${randomBytes(6).toString('hex')}.bundle`);
		try {
			await new Promise<void>((resolve, reject) => {
				const out = createWriteStream(bundle, { mode: 0o600 });
				const child = spawn('ssh', [...this.sshArgs(CLOUD_AGENT_USER, ip), `cd ${remote} && git bundle create - --all`], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: toolPath() } });
				let stderr = '';
				child.stderr.setEncoding('utf8').on('data', chunk => stderr = (stderr + chunk).slice(-2000));
				child.stdout.pipe(out);
				child.once('error', reject);
				out.once('error', reject);
				child.once('close', code => out.end(() => code === 0 ? resolve() : reject(new Error(`The work could not be copied from the machine: ${redactCredentials(stderr.trim().split('\n').pop() ?? `ssh exited with ${code}`)}`))));
			});

			const entries = await fs.readdir(localPath).catch(() => undefined);
			let head: string;
			if (!entries || !entries.length) {
				await fs.mkdir(localPath, { recursive: true });
				await gitOrThrow(localPath, ['clone', '--quiet', '--branch', branch, bundle, '.'], 'The work could not be unpacked');
				// The bundle is deleted below; a remote pointing at it would only confuse.
				await git(localPath, ['remote', 'remove', 'origin']);
				head = await gitOrThrow(localPath, ['rev-parse', 'HEAD'], 'The copy has no commit');
			} else {
				if ((await git(localPath, ['rev-parse', '--git-dir'])).exitCode !== 0) {
					throw new Error(`${localPath} already has files and is not a git repository; pick an empty folder.`);
				}
				// Into its own refs, so nothing local is overwritten; then forward the branch when that is safe.
				await gitOrThrow(localPath, ['fetch', '--quiet', bundle, `+refs/heads/*:refs/remotes/volt-cloud-${id}/*`], 'The work could not be fetched');
				head = await gitOrThrow(localPath, ['rev-parse', `refs/remotes/volt-cloud-${id}/${branch}`], 'The fetched work has no commit');
				await git(localPath, ['merge', '--ff-only', '--quiet', head]);
			}
			const files = (await gitOrThrow(localPath, ['ls-tree', '-r', '--name-only', head], 'The files could not be counted')).split('\n').filter(Boolean).length;
			return { localPath, head, files };
		} finally {
			await fs.rm(bundle, { force: true });
		}
	}

	async workspaceStatus(id: string, remotePath: string): Promise<{ readonly uncommitted: number; readonly unpushed: number; readonly hasRemote: boolean } | undefined> {
		await this.loaded;
		const ip = await this.address(id).catch(() => undefined);
		if (ip === undefined || !/^\/[\w./@+ -]*$/.test(remotePath) || remotePath.split('/').includes('..')) {
			return undefined;
		}
		// Three lines: changed files, commits on no remote branch, remotes.
		const script = `cd ${shellQuote(remotePath)} 2>/dev/null && git rev-parse --git-dir >/dev/null 2>&1 || { echo none; exit 0; }; `
			+ `git status --porcelain | wc -l; git rev-list --count HEAD --not --remotes 2>/dev/null || echo 0; git remote | wc -l`;
		const result = await this.ssh(CLOUD_AGENT_USER, ip, script).catch(() => undefined);
		if (!result || result.code !== 0) {
			return undefined;
		}
		const lines = result.stdout.trim().split('\n').map(line => line.trim());
		if (lines[0] === 'none') {
			return { uncommitted: 0, unpushed: 0, hasRemote: false };
		}
		const [uncommitted, unpushed, remotes] = lines.map(line => Number(line) || 0);
		return { uncommitted, unpushed, hasRemote: remotes > 0 };
	}

	async fetchChats(id: string, chatIds?: readonly string[]): Promise<ICloudFetchChatsResult> {
		await this.loaded;
		const machine = this.record(id).machine;
		const ip = await this.address(id);
		if (chatIds && !Array.isArray(chatIds)) {
			throw new Error('The chats to copy must be a list of ids.');
		}
		// What the machine has: its chat logs and its index (titles, parents).
		const listed = parseChatList(await this.sshOrThrow(CLOUD_AGENT_USER, ip, chatListScript(), 'The chats on the machine could not be listed', 60_000));
		const plan = planChatFetch(listed.logged, listed.index, chatIds);
		if (!plan.ids.length) {
			return { chatIds: [], failed: plan.failed };
		}

		const archive = join(tmpdir(), `volt-cloud-${id}-${randomBytes(6).toString('hex')}.chats.tgz`);
		let result: { readonly chatIds: readonly string[]; readonly failed: readonly { readonly id: string; readonly error: string }[] };
		try {
			await new Promise<void>((resolve, reject) => {
				const out = createWriteStream(archive, { mode: 0o600 });
				const child = spawn('ssh', [...this.sshArgs(CLOUD_AGENT_USER, ip), chatTarScript(plan.ids)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: toolPath() } });
				let stderr = '';
				child.stderr.setEncoding('utf8').on('data', chunk => stderr = (stderr + chunk).slice(-2000));
				child.stdout.pipe(out);
				child.once('error', reject);
				out.once('error', reject);
				child.once('close', code => out.end(() => code === 0 ? resolve() : reject(new Error(`The chats could not be copied from the machine: ${redactCredentials(stderr.trim().split('\n').pop() ?? `ssh exited with ${code}`)}`))));
			});
			result = await importChatArchive({ archive, historyRoot: this.chatHistoryRoot, ids: plan.ids, remoteIndex: listed.index, machine: { id, label: machine.name } });
		} finally {
			await fs.rm(archive, { force: true });
		}

		if (result.chatIds.length) {
			const now = Date.now();
			const home = new Set(result.chatIds);
			const theirs = new Map((listed.index?.sessions ?? []).map(meta => [meta.id, meta]));
			await this.change(id, current => {
				const known = new Map((current.chats ?? []).map(chat => [chat.id, chat]));
				for (const chatId of home) {
					const before = known.get(chatId);
					const meta = theirs.get(chatId);
					// Chats under another (side chats, subagents) come along but are not listed on their own.
					if (before || (meta && typeof meta.parentId !== 'string')) {
						known.set(chatId, {
							id: chatId,
							title: before?.title ?? String(meta?.title ?? '').slice(0, 200),
							updatedAt: before?.updatedAt ?? (Number(meta?.updatedAt) || now),
							workspacePath: before?.workspacePath ?? (typeof meta?.workspaceFolder === 'string' ? meta.workspaceFolder.slice(0, 500) : undefined),
							broughtHomeAt: now,
						});
					}
				}
				return { ...current, chats: [...known.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200) };
			});
		}
		return { chatIds: result.chatIds, failed: [...plan.failed, ...result.failed] };
	}

	async noteChats(id: string, chats: readonly ICloudMachineChat[]): Promise<void> {
		await this.loaded;
		if (!this.records.has(id) || !chats.length) {
			return;
		}
		const clean = chats
			.filter(chat => typeof chat?.id === 'string' && /^[\w.:-]{1,128}$/.test(chat.id))
			.map(chat => ({
				id: chat.id,
				title: String(chat.title ?? '').slice(0, 200),
				updatedAt: Number(chat.updatedAt) || Date.now(),
				workspacePath: typeof chat.workspacePath === 'string' ? chat.workspacePath.slice(0, 500) : undefined,
				broughtHomeAt: typeof chat.broughtHomeAt === 'number' ? chat.broughtHomeAt : undefined,
			} satisfies ICloudMachineChat));
		const known = new Map((this.record(id).machine.chats ?? []).map(chat => [chat.id, chat]));
		let changed = false;
		for (const chat of clean) {
			const before = known.get(chat.id);
			const merged: ICloudMachineChat = { ...before, ...chat, broughtHomeAt: chat.broughtHomeAt ?? before?.broughtHomeAt };
			if (!before || before.title !== merged.title || before.updatedAt !== merged.updatedAt || before.broughtHomeAt !== merged.broughtHomeAt || before.workspacePath !== merged.workspacePath) {
				known.set(chat.id, merged);
				changed = true;
			}
		}
		if (changed) {
			const next = [...known.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200);
			await this.change(id, machine => ({ ...machine, chats: next }));
		}
	}

	// --- after a restart

	/**
	 * Brings the records in line with the account: machines AWS ended are marked so, launches cut
	 * off by a quit are picked up, machines past their expiry are terminated, and tagged instances
	 * this Volt does not know are listed (as failed) so the user can end them.
	 */
	private async reconcile(): Promise<void> {
		await this.loaded;
		const regions = new Set<string>([await this.defaultRegion()]);
		for (const record of this.records.values()) {
			if (record.machine.region && !isTerminalState(record.machine.state)) {
				regions.add(record.machine.region);
			}
		}
		const live = new Map<string, { instanceId: string; state: string; worker?: string; region: string; type?: string; launched?: number }>();
		for (const region of regions) {
			const answer = await this.aws(['ec2', 'describe-instances', '--filters', `Name=tag:${CLOUD_FABRIC_TAG},Values=${CLOUD_FABRIC_ENV}`], { region });
			for (const reservation of asArray(at(answer, 'Reservations'))) {
				for (const instance of asArray(at(reservation, 'Instances'))) {
					const instanceId = asString(at(instance, 'InstanceId'));
					const state = asString(at(instance, 'State', 'Name'));
					if (!instanceId || !state) {
						continue;
					}
					const worker = asArray(at(instance, 'Tags')).map(tag => at(tag, 'Key') === 'worker' ? asString(at(tag, 'Value')) : undefined).find(Boolean);
					const launched = Date.parse(asString(at(instance, 'LaunchTime')) ?? '');
					live.set(instanceId, { instanceId, state, worker, region, type: asString(at(instance, 'InstanceType')), ...(Number.isFinite(launched) ? { launched } : {}) });
				}
			}
		}

		const gone = (state: string | undefined) => state === undefined || state === 'terminated' || state === 'shutting-down';
		for (const [id, record] of [...this.records]) {
			const { machine } = record;
			if (isTerminalState(machine.state) || this.operations.has(id)) {
				continue;
			}
			const found = machine.instanceId ? live.get(machine.instanceId) : [...live.values()].find(instance => instance.worker === id && !gone(instance.state));
			try {
				if (machine.state === 'terminating' || (machine.expiresAt !== undefined && machine.expiresAt <= Date.now() && !record.internal.adopted)) {
					await this.terminate(id);
				} else if (gone(found?.state) && (machine.instanceId || !isLaunchingState(machine.state))) {
					// Ended outside Volt (its own timer, the console): clean up what was made for it.
					await this.terminate(id);
				} else if (isLaunchingState(machine.state)) {
					if (found && !machine.instanceId) {
						await this.change(id, current => ({ ...current, instanceId: found.instanceId }));
					}
					if (machine.state === 'requested' || (machine.state === 'provisioning' && !found)) {
						await this.fail(id, new Error('Volt closed before the instance was launched.'));
					} else {
						if (machine.state === 'provisioning') {
							await this.change(id, current => ({ ...current, steps: stepActive(stepDone(current.steps, CloudLaunchStepId.Launch), CloudLaunchStepId.Boot) }));
							await this.move(id, 'booting');
						}
						this.armExpiry(id);
						this.exclusive(id, () => this.watchLaunch(id).catch(error => this.fail(id, error))).catch(() => undefined);
					}
				} else {
					if (found?.state === 'stopped' && isUsableState(machine.state)) {
						await this.move(id, 'stopping');
						await this.move(id, 'stopped');
					} else if (found?.state === 'stopped' && machine.state === 'stopping') {
						await this.move(id, 'stopped');
					} else if (machine.state === 'stopping' || machine.state === 'resuming') {
						await this.fail(id, new Error(`Volt closed while the machine was ${machine.state}; AWS reports it ${found?.state ?? 'gone'}.`));
					}
					this.armExpiry(id);
				}
			} catch (error) {
				this.logService.warn(`[volt cloud] could not reconcile ${id}: ${message(error)}`);
			}
		}

		// Tagged as Volt's, alive, and not on record here.
		const known = new Set([...this.records.values()].map(record => record.machine.instanceId).filter(Boolean));
		for (const instance of live.values()) {
			if (gone(instance.state) || known.has(instance.instanceId) || (instance.worker && this.records.has(instance.worker))) {
				continue;
			}
			const id = instance.worker && /^w[0-9a-f]{6}$/.test(instance.worker) ? instance.worker : instance.instanceId;
			const now = Date.now();
			this.records.set(id, {
				machine: {
					id, name: `AWS · ${instance.type ?? 'instance'}`, provider: 'aws', region: instance.region, instanceType: instance.type, instanceId: instance.instanceId,
					state: 'failed', error: 'found running, not launched by this Volt', createdAt: instance.launched ?? now, updatedAt: now, steps: [],
				},
				internal: { adopted: true },
			});
			await this.persist();
			this._onDidChangeMachine.fire(this.record(id).machine);
		}
	}
}

/** A terminal's output as text: escape sequences (colours, cursor moves, OSC 8 links) removed. */
function stripTerminalCodes(text: string): string {
	return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b[@-Z\\-_]/g, '').replace(/\r/g, '');
}

/** The port asked for when it is free on this Mac's loopback, else any free one. */
function freeLoopbackPort(preferred: number): Promise<number> {
	const tryPort = (port: number) => new Promise<number | undefined>(resolve => {
		const server = createServer();
		server.once('error', () => resolve(undefined));
		server.listen(port, '127.0.0.1', () => {
			const address = server.address();
			const chosen = typeof address === 'object' && address ? address.port : undefined;
			server.close(() => resolve(chosen));
		});
	});
	return tryPort(preferred).then(port => port ?? tryPort(0)).then(port => {
		if (!port) {
			throw new Error('No free port on this Mac.');
		}
		return port;
	});
}

function canConnect(port: number): Promise<boolean> {
	return new Promise(resolve => {
		const socket = createConnection({ host: '127.0.0.1', port });
		const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
		socket.setTimeout(1000, () => done(false));
	});
}
