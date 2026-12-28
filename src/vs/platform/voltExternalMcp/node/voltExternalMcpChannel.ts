/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { IServerChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { EXTERNAL_MCP_PAGE_HEARTBEAT_MS, IVoltExternalMcpService } from '../common/voltExternalMcp.js';

/** Hidden tabs run their timers once a minute at most; two missed beats is gone. */
const EXTERNAL_MCP_PAGE_STALE_MS = 150_000;

/**
 * The service for pages that reach it over a connection (the browser workbench through the agent
 * server). A page is a window here: the channel remembers which windows each connection attached,
 * and `release` detaches them when the connection goes, as a desktop window detaches when it
 * closes. A page detaches and focuses only windows that are its own.
 *
 * A closed tab's connection stays for hours (it may reconnect), so a page attaches again every
 * {@link EXTERNAL_MCP_PAGE_HEARTBEAT_MS}; one that has been silent for `staleAfterMs` is released
 * too, and is back with its next attach.
 */
export function externalMcpChannel<TContext extends object>(service: IVoltExternalMcpService, store: DisposableStore, staleAfterMs = EXTERNAL_MCP_PAGE_STALE_MS): { readonly channel: IServerChannel<TContext>; release(ctx: TContext): void } {
	const proxied = ProxyChannel.fromService<TContext>(service, store);
	const windows = new Map<TContext, Set<string>>();
	const seen = new Map<TContext, number>();
	const release = (ctx: TContext) => {
		const own = windows.get(ctx);
		windows.delete(ctx);
		seen.delete(ctx);
		for (const windowId of own ?? []) {
			void service.detach(windowId);
		}
	};
	const timer = setInterval(() => {
		const now = Date.now();
		for (const [ctx, at] of [...seen]) {
			if (now - at > staleAfterMs) {
				release(ctx);
			}
		}
	}, Math.max(10, Math.floor(staleAfterMs / 3)));
	store.add(toDisposable(() => clearInterval(timer)));
	const owns = (ctx: TContext, windowId: unknown) => typeof windowId === 'string' && windows.get(ctx)?.has(windowId) === true;
	return {
		channel: {
			call<T>(ctx: TContext, command: string, arg?: unknown, token?: CancellationToken): Promise<T> {
				const windowId = Array.isArray(arg) ? arg[0] as unknown : undefined;
				if (command === 'attach' && typeof windowId === 'string') {
					let own = windows.get(ctx);
					if (!own) {
						own = new Set();
						windows.set(ctx, own);
					}
					own.add(windowId);
					seen.set(ctx, Date.now());
				} else if (command === 'detach' || command === 'focus') {
					if (!owns(ctx, windowId)) {
						return Promise.resolve(undefined as T);
					}
					if (command === 'detach') {
						const own = windows.get(ctx);
						own?.delete(windowId as string);
						if (own && !own.size) {
							windows.delete(ctx);
							seen.delete(ctx);
						}
					}
				}
				return proxied.call<T>(ctx, command, arg, token);
			},
			listen<T>(ctx: TContext, event: string, arg?: unknown): Event<T> {
				return proxied.listen<T>(ctx, event, arg);
			},
		},
		release,
	};
}
