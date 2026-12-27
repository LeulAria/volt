/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { dirname, join } from '../../../base/common/path.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEncryptionMainService } from '../../encryption/common/encryptionService.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import { VoltTicketError } from '../common/voltTickets.js';
import { ITrackerSecretStore, trackerVaultHoldsSecrets } from '../node/trackers/trackerVault.js';
import { VoltTicketService } from '../node/voltTicketService.js';

const ENCRYPTED = 'v1:';
const PLAIN = 'plain:';

/**
 * The tracker connections on disk, encrypted with the system's keychain (Electron's safeStorage).
 * Where the system offers no encryption, a document holding a token is refused rather than written
 * in the clear; one with only command line logins (no secret in it) is written as it is.
 */
export class VoltTrackerFileStore implements ITrackerSecretStore {

	constructor(
		private readonly file: string,
		private readonly encryption: Pick<IEncryptionMainService, 'encrypt' | 'decrypt' | 'isEncryptionAvailable'>,
	) { }

	async read(): Promise<string | undefined> {
		let content: string;
		try {
			content = await fs.readFile(this.file, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
				return undefined;
			}
			throw err;
		}
		if (content.startsWith(PLAIN)) {
			return content.slice(PLAIN.length);
		}
		return content.startsWith(ENCRYPTED) ? this.encryption.decrypt(content.slice(ENCRYPTED.length)) : undefined;
	}

	async write(text: string): Promise<void> {
		let content: string;
		if (await this.encryption.isEncryptionAvailable()) {
			content = ENCRYPTED + await this.encryption.encrypt(text);
		} else if (trackerVaultHoldsSecrets(text)) {
			throw new VoltTicketError('failed', 'This computer has no keychain Volt can encrypt with, so the token was not saved. Unlock or set up the system keychain, or connect with the command line login instead.');
		} else {
			content = PLAIN + text;
		}
		await fs.mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
		const temp = `${this.file}.${process.pid}.tmp`;
		try {
			await fs.writeFile(temp, content, { mode: 0o600 });
			await fs.rename(temp, this.file);
		} catch (err) {
			await fs.rm(temp, { force: true }).catch(() => undefined);
			throw err;
		}
	}
}

/**
 * The desktop's tracker service: the user's shell environment (so the `gh` and `glab` logins from
 * their terminal are found) and the connections kept encrypted under the user data folder.
 */
export class VoltTicketMainService extends VoltTicketService {

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService logService: ILogService,
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@IEncryptionMainService encryptionMainService: IEncryptionMainService,
	) {
		super(() => getResolvedShellEnv(configurationService, logService, { _: [] }, process.env)
			.then(resolved => ({ ...process.env, ...resolved }))
			.catch(err => {
				logService.warn('[volt-tickets] could not resolve the shell environment', err);
				return process.env;
			}), logService, new VoltTrackerFileStore(join(environmentMainService.userDataPath, 'volt-trackers', 'connections'), encryptionMainService));
	}
}
