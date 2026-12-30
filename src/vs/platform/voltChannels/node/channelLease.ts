/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomUUID } from 'crypto';
import { promises as fs, readFileSync, rmSync } from 'fs';
import { timeout } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { isProcessAlive, writeFileAtomic } from '../../voltAgentServer/node/agentServerFiles.js';
import { IChannelLease, IChannelLeases } from '../common/channelHostTypes.js';
import { VoltChannelKind } from '../common/voltChannels.js';

const HEARTBEAT_MS = 30_000;
/** Without a heartbeat this long the holder is gone, even if another program got its process id. */
const STALE_MS = 120_000;
/** Two that found the same stale lease both write; after this, one of them reads its own back. */
const SETTLE_MS = 200;

interface ILeaseFile {
	readonly pid: number;
	readonly nonce: string;
	readonly at: number;
}

function parseLease(text: string): ILeaseFile | undefined {
	try {
		const value = JSON.parse(text) as Partial<ILeaseFile> | null;
		return typeof value?.pid === 'number' && typeof value.nonce === 'string' && typeof value.at === 'number' ? value as ILeaseFile : undefined;
	} catch {
		return undefined;
	}
}

class Lease extends Disposable implements IChannelLease {

	private readonly _onDidLose = this._register(new Emitter<void>());
	readonly onDidLose = this._onDidLose.event;

	constructor(private readonly file: string, private readonly nonce: string, heartbeatMs: number) {
		super();
		const timer = setInterval(() => void this.beat(), heartbeatMs);
		// Which timer typing wins depends on the program's file order; Node's timers have unref.
		(timer as unknown as { unref?(): void }).unref?.();
		this._register(toDisposable(() => {
			clearInterval(timer);
			try {
				if (parseLease(readFileSync(this.file, 'utf8'))?.nonce === this.nonce) {
					rmSync(this.file, { force: true });
				}
			} catch {
				// Gone already.
			}
		}));
	}

	private async beat(): Promise<void> {
		const current = parseLease(await fs.readFile(this.file, 'utf8').catch(() => ''));
		if (this._store.isDisposed) {
			return;
		}
		if (current?.nonce !== this.nonce) {
			this._onDidLose.fire();
			return;
		}
		// Written in place: a rename after a release would bring the file back.
		await fs.writeFile(this.file, JSON.stringify({ pid: process.pid, nonce: this.nonce, at: Date.now() }), { flag: 'r+' }).catch(() => undefined);
	}
}

/**
 * One Volt per bot on this computer (stable, beta and test profiles have a server each): two that
 * poll the same token take each other's messages. The files hold a hash of the token, never the token.
 */
export class ChannelLeases implements IChannelLeases {

	constructor(private readonly dir: string, private readonly heartbeatMs = HEARTBEAT_MS) { }

	async acquire(kind: VoltChannelKind, secrets: readonly string[]): Promise<IChannelLease | undefined> {
		await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
		const store = new DisposableStore();
		const lost = store.add(new Emitter<void>());
		// One per token: Slack hands each event to one of an app's connections, whichever token opened it.
		for (const secret of secrets) {
			const id = createHash('sha256').update(`volt-channel\0${kind}\0${secret}`).digest('hex').slice(0, 24);
			const lease = await this.take(join(this.dir, `${kind}-${id}.json`));
			if (!lease) {
				store.dispose();
				return undefined;
			}
			store.add(lease);
			store.add(lease.onDidLose(() => lost.fire()));
		}
		return { onDidLose: lost.event, dispose: () => store.dispose() };
	}

	private async take(file: string): Promise<Lease | undefined> {
		const nonce = randomUUID();
		const mine = JSON.stringify({ pid: process.pid, nonce, at: Date.now() } satisfies ILeaseFile);
		try {
			await fs.writeFile(file, mine, { flag: 'wx', mode: 0o600 });
			return new Lease(file, nonce, this.heartbeatMs);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw err;
			}
		}
		const held = await this.read(file);
		if (held && Date.now() - held.at < STALE_MS && isProcessAlive(held.pid)) {
			return undefined;
		}
		await writeFileAtomic(file, mine, 0o600);
		await timeout(SETTLE_MS);
		return (await this.read(file))?.nonce === nonce ? new Lease(file, nonce, this.heartbeatMs) : undefined;
	}

	/** Read twice when unreadable: its holder may be writing it right now. */
	private async read(file: string): Promise<ILeaseFile | undefined> {
		const read = async () => parseLease(await fs.readFile(file, 'utf8').catch(() => ''));
		return await read() ?? timeout(SETTLE_MS).then(read);
	}
}
