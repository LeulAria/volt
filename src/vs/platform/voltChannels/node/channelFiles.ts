/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { join } from '../../../base/common/path.js';
import { writeFileAtomic } from '../../voltAgentServer/node/agentServerFiles.js';
import { IChannelFiles } from '../common/channelStore.js';

const PRIVATE = 0o600;

/** The channel store's files in `dir`, readable by this user only. */
export function createChannelFiles(dir: string): IChannelFiles {
	const folder = () => fs.mkdir(dir, { recursive: true, mode: 0o700 });
	return {
		read: async name => {
			try {
				return await fs.readFile(join(dir, name), 'utf8');
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
					return undefined;
				}
				// Not "empty": the next write would replace what could not be read.
				throw err;
			}
		},
		write: async (name, text) => {
			await folder();
			await writeFileAtomic(join(dir, name), text, PRIVATE);
		},
		append: async (name, text) => {
			await folder();
			const handle = await fs.open(join(dir, name), 'a', PRIVATE);
			try {
				await handle.appendFile(text, 'utf8');
				await handle.datasync();
			} finally {
				await handle.close();
			}
		},
	};
}
