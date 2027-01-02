/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { join } from '../../../base/common/path.js';
import { IVoltComputerAccountService, IVoltSiteAccount } from '../common/voltSiteAccount.js';
import { toAccount } from './voltSiteAccountService.js';

/**
 * The account `volt-peer` saved for this computer (`<userData>/agentServer/peer/account.json`, the
 * desktop's VoltSiteAccountMainService state folder), without its token. As `volt-peer whoami`, an
 * account counts only with its token: signing out leaves the file as `{}`.
 */
export async function readComputerAccount(userDataDir: string, readFile: (path: string) => Promise<string> = path => fs.readFile(path, 'utf8')): Promise<IVoltSiteAccount | undefined> {
	try {
		const saved: unknown = JSON.parse(await readFile(join(userDataDir, 'agentServer', 'peer', 'account.json')));
		if (!saved || typeof saved !== 'object' || typeof (saved as { token?: unknown }).token !== 'string') {
			return undefined;
		}
		return toAccount(saved);
	} catch {
		return undefined;
	}
}

/** The agent server's {@link IVoltComputerAccountService}: read on each ask, as signing in or out is rare. */
export class VoltComputerAccountService implements IVoltComputerAccountService {

	constructor(private readonly userDataDir: string) { }

	getAccount(): Promise<IVoltSiteAccount | undefined> {
		return readComputerAccount(this.userDataDir);
	}
}
