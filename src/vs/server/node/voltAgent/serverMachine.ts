/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the desktop app's main process does on the computer for its windows, done by the agent server for the browser
// pages: keeping the computer awake while agents work (Lid-Closed Mode), driving other apps (desktop_* tools), and the
// CPU, memory and disk the side toolbar shows. Each is the desktop's own code, hosted here.

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { IServerChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IVoltSystemStats, VOLT_SYSTEM_STATS_CHANNEL_NAME } from '../../../platform/native/common/voltSystemStats.js';
import { readOSStatistics } from '../../../platform/native/node/voltOsStatistics.js';
import { VOLT_AWAKE_CHANNEL_NAME } from '../../../platform/voltAwake/common/voltAwake.js';
import { ServerPowerHost } from '../../../platform/voltAwake/node/awakeServerPower.js';
import { createLidBackend, VoltAwakeService } from '../../../platform/voltAwake/node/voltAwakeService.js';
import { VOLT_DESKTOP_CHANNEL_NAME } from '../../../platform/voltDesktop/common/voltDesktop.js';
import { VoltDesktopService } from '../../../platform/voltDesktop/node/voltDesktopService.js';

/** What registers a channel and tells when a page's connection went (the workbench's socket server). */
export interface IMachineChannelHost<TContext extends object> {
	registerChannel(name: string, channel: IServerChannel<TContext>): void;
	readonly onDidRemoveConnection: Event<{ readonly ctx: TContext }>;
}

export interface IServerMachine {
	/** Lets the computer sleep again before the server stops (a few seconds at most). */
	release(): Promise<void>;
}

/**
 * The awake service for pages: a page's lease is keyed by its connection, whatever window id it sends, so one page
 * cannot overwrite another's and a page that goes away stops counting at once (a desktop window's lease goes with
 * the window).
 */
export function awakeChannel<TContext extends object>(service: VoltAwakeService, host: Pick<IMachineChannelHost<TContext>, 'onDidRemoveConnection'>, store: DisposableStore): IServerChannel<TContext> {
	const proxied = ProxyChannel.fromService(service, store);
	const ids = new WeakMap<TContext, number>();
	let next = 0;
	store.add(host.onDidRemoveConnection(connection => {
		const id = ids.get(connection.ctx);
		if (id !== undefined) {
			ids.delete(connection.ctx);
			service.dropWindow(id);
		}
	}));
	return {
		call<T>(ctx: TContext, command: string, arg?: unknown, token?: CancellationToken): Promise<T> {
			if (command === 'setLease' && Array.isArray(arg)) {
				let id = ids.get(ctx);
				if (id === undefined) {
					id = ++next;
					ids.set(ctx, id);
				}
				return proxied.call<T>(ctx, command, [id, ...arg.slice(1)], token);
			}
			return proxied.call<T>(ctx, command, arg, token);
		},
		listen<T>(ctx: TContext, event: string, arg?: unknown): Event<T> {
			return proxied.listen<T>(ctx, event, arg);
		},
	};
}

/**
 * Registers the channels. They are on the workbench's connection, which only a signed-in page gets (its connection
 * token), like the server's other machine services. The helpers start when first asked, not here.
 */
export function registerServerMachine<TContext extends object>(host: IMachineChannelHost<TContext>, userDataDir: string, logService: ILogService, store: DisposableStore): IServerMachine {
	const awake = store.add(new VoltAwakeService(new ServerPowerHost(logService), logService, createLidBackend(logService, 'volt-server')));
	host.registerChannel(VOLT_AWAKE_CHANNEL_NAME, awakeChannel(awake, host, store));

	// The same helper, permissions and cache folder as the desktop app on this computer.
	host.registerChannel(VOLT_DESKTOP_CHANNEL_NAME, ProxyChannel.fromService(store.add(new VoltDesktopService(userDataDir, logService)), store));

	const stats: IVoltSystemStats = { getOSStatistics: detailed => readOSStatistics(detailed) };
	host.registerChannel(VOLT_SYSTEM_STATS_CHANNEL_NAME, ProxyChannel.fromService(stats, store));

	return { release: () => awake.releaseAll() };
}
