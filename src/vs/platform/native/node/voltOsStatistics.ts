/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { cpus, freemem, homedir, loadavg, totalmem } from 'os';
import { promisify } from 'util';
import type { IOSStatistics } from '../common/native.js';

/**
 * This computer's memory and load and, with `detailed`, its CPU time, the memory apps hold and the home folder's disk.
 * Read by the app's main process for its windows and by the agent server for browser pages.
 */
export async function readOSStatistics(detailed?: boolean): Promise<IOSStatistics> {
	const statistics: IOSStatistics = {
		totalmem: totalmem(),
		freemem: freemem(),
		loadavg: loadavg()
	};
	if (!detailed) {
		return statistics;
	}
	let idle = 0;
	let total = 0;
	for (const cpu of cpus()) {
		idle += cpu.times.idle;
		total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
	}
	statistics.cpu = { idle, total };
	statistics.usedmem = statistics.totalmem - statistics.freemem;
	if (process.platform === 'darwin') {
		// macOS counts the file cache as used in `freemem`; what apps hold is active + wired + compressed.
		try {
			const { stdout } = await promisify(execFile)('/usr/bin/vm_stat', [], { timeout: 2000 });
			const text = stdout.toString();
			const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 16384);
			const pages = (name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0);
			const used = (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * pageSize;
			if (used > 0) {
				statistics.usedmem = Math.min(used, statistics.totalmem);
			}
		} catch {
			// keep total - free
		}
	}
	try {
		const volume = await fs.statfs(homedir());
		statistics.disk = { total: volume.blocks * volume.bsize, free: volume.bavail * volume.bsize };
	} catch {
		// no disk reading
	}
	return statistics;
}
