/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import type * as http from 'http';
import type { Duplex } from 'stream';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../platform/secrets/common/secrets.js';
import { AgentServerProtocol, IAgentServerCallContext } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { toWire } from '../../../platform/voltAgentServer/common/wire.js';
import { IVoltCloudService, VOLT_CLOUD_REMOTE_METHODS } from '../../../platform/voltCloud/common/voltCloud.js';
import { CloudMachineProxy } from '../../../platform/voltCloud/node/cloudMachineProxy.js';
import { VoltCloudService } from '../../../platform/voltCloud/node/voltCloudService.js';

const CLOUD_KEY_SECRET = 'volt.cloud.key';

/**
 * The cloud secrets' cipher in the agent server: AES-256-GCM with a key that lives in the server's
 * secret storage (the keychain on macOS), where the desktop uses Electron's safeStorage. The file
 * beside the machines holds ciphertext only.
 */
export class ServerCloudCipher {

	private key: Promise<Buffer> | undefined;

	constructor(private readonly secrets: Pick<ISecretStorageService, 'get' | 'set'>) { }

	private ensureKey(): Promise<Buffer> {
		this.key ??= (async () => {
			const stored = await this.secrets.get(CLOUD_KEY_SECRET);
			const existing = stored ? Buffer.from(stored, 'base64') : undefined;
			if (existing?.length === 32) {
				return existing;
			}
			const made = randomBytes(32);
			await this.secrets.set(CLOUD_KEY_SECRET, made.toString('base64'));
			return made;
		})();
		this.key.catch(() => this.key = undefined);
		return this.key;
	}

	async encrypt(value: string): Promise<string> {
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', await this.ensureKey(), iv);
		const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
		return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${body.toString('base64url')}`;
	}

	async decrypt(value: string): Promise<string> {
		const [version, iv, tag, body] = value.split('.');
		if (version !== 'v1' || !iv || !tag || body === undefined) {
			throw new Error('Not a cloud secret.');
		}
		const decipher = createDecipheriv('aes-256-gcm', await this.ensureKey(), Buffer.from(iv, 'base64url'));
		decipher.setAuthTag(Buffer.from(tag, 'base64url'));
		return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
	}
}

export interface IServerCloudOptions {
	/** The machines' records and encrypted secrets (the server's own folder, not the desktop's). */
	readonly dir: string;
	readonly chatHistoryRoot: string;
	readonly secrets: Pick<ISecretStorageService, 'get' | 'set'>;
	/** Volt's install or checkout folder (Volt Link's program lives under it). */
	readonly appRoot: string;
	/** Whether an HTTP request is from Volt's owner on this server (its session cookie). */
	readonly isOwner: (req: http.IncomingMessage) => boolean;
	/** Tests: the service in place of the real one. */
	readonly service?: IVoltCloudService & Pick<VoltCloudService, 'tunnelTarget'>;
}

/**
 * Cloud machines for Volt in a browser: the service the desktop runs in its main process runs here
 * (launches, the AWS CLI, Tailscale and SSH, the machines' secrets), and a page reaches it through
 * these methods. Only the owner may: they spend money in the user's AWS account. A machine's
 * tokens never go to a page: `connection` and `tunnelTicket` are not offered, and a machine's
 * window is the `/machine/<id>/` proxy, which signs in for the page.
 */
export class ServerCloud extends Disposable {

	private _service: (IVoltCloudService & Pick<VoltCloudService, 'tunnelTarget'>) | undefined;
	private readonly proxy: CloudMachineProxy;

	constructor(
		private readonly protocol: AgentServerProtocol,
		private readonly options: IServerCloudOptions,
		private readonly logService: ILogService,
	) {
		super();
		const ownerOnly = (ctx: IAgentServerCallContext) => {
			if (ctx.client.role !== 'owner') {
				throw Object.assign(new Error('Only Volt on this computer can use its cloud machines.'), { code: 'Forbidden' });
			}
		};
		const allowed = new Set<string>(VOLT_CLOUD_REMOTE_METHODS);
		this._register(protocol.registerMethods('cloud', {
			call: async (ctx, method, args) => {
				ownerOnly(ctx);
				if (typeof method !== 'string' || !allowed.has(method)) {
					throw new Error(`Not a cloud method: ${String(method)}`);
				}
				const service = this.service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
				return toWire(await service[method](...(Array.isArray(args) ? args : [])));
			},
		}));
		this.proxy = new CloudMachineProxy({
			isOwner: options.isOwner,
			target: id => this.service.tunnelTarget(id),
			forwardPort: async (id, remotePort) => (await this.service.forwardPort(id, remotePort)).localPort,
			onPinMismatch: id => this.logService.error(`[volt cloud] ${id}: certificate changed; the connection was refused.`),
		});
		this._register({ dispose: () => this.proxy.dispose() });
	}

	/** Made on first use: nothing here talks to AWS until a page asks. */
	private get service(): IVoltCloudService & Pick<VoltCloudService, 'tunnelTarget'> {
		if (!this._service) {
			const service = this.options.service ?? this._register(new VoltCloudService({
				dir: this.options.dir,
				chatHistoryRoot: this.options.chatHistoryRoot,
				encryption: new ServerCloudCipher(this.options.secrets),
				appRoot: this.options.appRoot,
			}, this.logService));
			this._register(service.onDidChangeMachine(machine => this.protocol.publish('server', toWire({ kind: 'cloud.machine', machine }))));
			this._register(service.onDidChangeSetup(setup => this.protocol.publish('server', toWire({ kind: 'cloud.setup', setup }))));
			this._service = service;
		}
		return this._service;
	}

	handleHttp(req: http.IncomingMessage, res: http.ServerResponse): boolean {
		return this.proxy.handleHttp(req, res);
	}

	handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
		return this.proxy.handleUpgrade(req, socket, head);
	}
}
