/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The secrets cloud machines need, on disk only as ciphertext from the OS keychain
// (the main process's encryption service), in a file only the user can read.

import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { dirname } from '../../../base/common/path.js';
import type { ICommonEncryptionService } from '../../encryption/common/encryptionService.js';

export const enum CloudSecretKey {
	AwsAccessKeyId = 'aws.accessKeyId',
	AwsSecretAccessKey = 'aws.secretAccessKey',
	TailscaleOAuthClientId = 'tailscale.oauthClientId',
	TailscaleOAuthClientSecret = 'tailscale.oauthClientSecret',
	TailscaleAuthKey = 'tailscale.authKey',
	/** The user's Claude setup-token (`claude setup-token`), handed to each new Volt Relay machine. */
	ClaudeToken = 'claude.setupToken',
}

/** The key of one machine's Volt server token. */
export function machineTokenKey(machineId: string): string {
	return `machine.${machineId}.serverToken`;
}

/** Writes a file so a reader sees the old or the new content, never half of it. */
export async function writeFileAtomic(file: string, content: string, mode: number = 0o600): Promise<void> {
	await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
	const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
	try {
		await fs.writeFile(temp, content, { mode });
		await fs.rename(temp, file);
	} catch (error) {
		await fs.rm(temp, { force: true });
		throw error;
	}
}

export class CloudSecretStore {

	private values: Map<string, string> | undefined;
	/** One write at a time, each from the latest values. */
	private queue: Promise<void> = Promise.resolve();

	constructor(
		private readonly file: string,
		private readonly encryption: Pick<ICommonEncryptionService, 'encrypt' | 'decrypt'>,
	) { }

	/** The ciphertexts by key. A file that cannot be read is an empty store. */
	private async load(): Promise<Map<string, string>> {
		if (!this.values) {
			const values = new Map<string, string>();
			try {
				const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'));
				if (typeof parsed === 'object' && parsed !== null) {
					for (const [key, value] of Object.entries(parsed)) {
						if (typeof value === 'string') {
							values.set(key, value);
						}
					}
				}
			} catch {
				// none yet
			}
			this.values ??= values;
		}
		return this.values;
	}

	private save(): Promise<void> {
		const run = this.queue.then(async () => {
			const values = await this.load();
			await writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(values)), 0o600);
		});
		this.queue = run.catch(() => undefined);
		return run;
	}

	async has(key: string): Promise<boolean> {
		return (await this.load()).has(key);
	}

	/** The secret, or undefined when there is none or the keychain no longer opens it. */
	async get(key: string): Promise<string | undefined> {
		const encrypted = (await this.load()).get(key);
		if (encrypted === undefined) {
			return undefined;
		}
		try {
			return await this.encryption.decrypt(encrypted);
		} catch {
			return undefined;
		}
	}

	async set(key: string, value: string): Promise<void> {
		if (!value) {
			return this.delete(key);
		}
		const encrypted = await this.encryption.encrypt(value);
		(await this.load()).set(key, encrypted);
		await this.save();
	}

	async delete(key: string): Promise<void> {
		if ((await this.load()).delete(key)) {
			await this.save();
		}
	}
}
