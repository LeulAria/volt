/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IServerChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { ILogService } from '../../log/common/log.js';
import { IVoltWindowScopeClaim, IVoltWindowScopes, IVoltWindowStart } from './voltWindowScope.js';
import { VoltWindowScopesMainService } from './voltWindowScopesHost.js';

/** What a tab learns when it says which scope it is. */
export interface IVoltTabAttached {
	/** This tab's id in `onDidRevealSession`. */
	readonly windowId: number;
	readonly scopes: IVoltWindowScopes;
}

/** A tab that goes away keeps its scope this long: a reload comes back within it. */
export const TAB_SCOPE_GRACE_MS = 20_000;
/** A scope made for a tab that is about to open waits this long for it. */
export const TAB_SCOPE_OPEN_MS = 60_000;

/** The commands a tab calls besides `IVoltWindowScopesService`'s. */
export const TAB_SCOPE_ATTACH = 'attach';
export const TAB_SCOPE_OPEN = 'open';

/**
 * The window scopes of Volt in a browser, held by the agent server as the desktop's main process
 * holds its windows': a tab opened with Open in New Window lists only its chats, and the other
 * tabs leave them out until it closes. A tab opened on the plain address has no scope and is a
 * main window. `TConnection` is a tab's connection.
 */
export class VoltTabScopes<TConnection extends object> extends Disposable {

	readonly host: VoltWindowScopesMainService;

	private readonly tabs = new Map<TConnection, { readonly windowId: number; readonly scope: string | undefined }>();
	/** Scopes with no tab right now, and until when they are kept. */
	private readonly keepUntil = new Map<string, number>();
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	private nextWindowId = 0;

	constructor(
		logService: ILogService,
		private readonly now: () => number = Date.now,
		private readonly schedule: (callback: () => void, ms: number) => ReturnType<typeof setTimeout> = (callback, ms) => setTimeout(callback, ms),
	) {
		super();
		this.host = this._register(new VoltWindowScopesMainService(logService));
		// Another tab asked for a chat: the tab that owns it shows it (a browser tab cannot raise itself).
		this.host.setWindowShower(scope => [...this.tabs.values()].find(tab => tab.scope === scope)?.windowId);
		this._register(toDisposable(() => this.timers.forEach(timer => clearTimeout(timer))));
	}

	/** A tab loaded. `owned`: what its scope held when the tab last heard, for a server that restarted since. */
	attach(connection: TConnection, scope: string | undefined, owned?: IVoltWindowScopeClaim): IVoltTabAttached {
		if (scope) {
			this.host.adoptScope(scope, owned ?? {});
			this.keepUntil.delete(scope);
		}
		const windowId = this.tabs.get(connection)?.windowId ?? ++this.nextWindowId;
		this.tabs.set(connection, { windowId, scope });
		return { windowId, scopes: this.host.scopes };
	}

	/** A tab's connection went away: its scope ends unless a tab comes back for it (a reload). */
	detach(connection: TConnection): void {
		const tab = this.tabs.get(connection);
		if (!this.tabs.delete(connection) || !tab?.scope) {
			return;
		}
		this.keep(tab.scope, TAB_SCOPE_GRACE_MS);
	}

	/** Open in New Window: the scope of the tab about to open, holding `start`. */
	open(start: IVoltWindowStart): string {
		void this.host.prepareWindow(start);
		const scope = this.host.createScope();
		this.keep(scope, TAB_SCOPE_OPEN_MS);
		return scope;
	}

	private keep(scope: string, ms: number): void {
		this.keepUntil.set(scope, this.now() + ms);
		const timer = this.schedule(() => {
			this.timers.delete(timer);
			this.retain();
		}, ms + 1);
		this.timers.add(timer);
	}

	/** Ends the scopes no tab has and none is expected for. Tabs without a scope are the main windows, so no scope becomes one. */
	retain(): void {
		const now = this.now();
		const live = new Set<string>();
		for (const tab of this.tabs.values()) {
			if (tab.scope) {
				live.add(tab.scope);
			}
		}
		for (const [scope, until] of this.keepUntil) {
			if (until > now) {
				live.add(scope);
			} else {
				this.keepUntil.delete(scope);
			}
		}
		this.host.retainScopes([...live], true);
	}

	/** The channel the tabs call: `IVoltWindowScopesService`, plus `attach` and `open`. */
	channel(): IServerChannel<TConnection> {
		const service = ProxyChannel.fromService<TConnection>(this.host, this._store);
		return {
			call: <T>(connection: TConnection, command: string, arg?: unknown, token?: CancellationToken): Promise<T> => {
				const args = Array.isArray(arg) ? arg : [];
				switch (command) {
					case TAB_SCOPE_ATTACH:
						return Promise.resolve(this.attach(connection, typeof args[0] === 'string' && args[0] ? args[0] : undefined, asClaim(args[1])) as T);
					case TAB_SCOPE_OPEN:
						return Promise.resolve(this.open({ ...asClaim(args[0]), openSession: typeof args[0]?.openSession === 'string' ? args[0].openSession : undefined }) as T);
				}
				return service.call<T>(connection, command, arg, token);
			},
			listen: <T>(connection: TConnection, event: string, arg?: unknown): Event<T> => service.listen<T>(connection, event, arg),
		};
	}
}

function strings(value: unknown): string[] | undefined {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item) : undefined;
}

/** A claim as it came over the wire: only what a claim holds. */
function asClaim(value: unknown): IVoltWindowScopeClaim {
	const claim = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
	return {
		sessions: strings(claim.sessions),
		projects: strings(claim.projects),
		createdProjects: strings(claim.createdProjects),
		layoutMode: claim.layoutMode === 'agent' || claim.layoutMode === 'ide' ? claim.layoutMode : undefined,
	};
}
