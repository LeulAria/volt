/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Open in New Window for Volt in a browser: a new tab on the same server with the chat (and its
// side chats) scoped to it, by the desktop's rules (browser/window/agentOpenInNewWindow.ts). The
// agent server holds the tabs' scopes as the desktop's main process holds its windows'.

import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IChannel, ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IVoltTabAttached, TAB_SCOPE_ATTACH, TAB_SCOPE_OPEN } from '../../../../../platform/voltWindowScope/common/voltTabScopes.js';
import { IWebScopeWindow, readWebScope, WEB_SCOPE_PARAM } from '../../../../../platform/voltWindowScope/common/webTabScope.js';
import { EMPTY_WINDOW_SCOPE, IVoltWindowOpenedStart, IVoltWindowRevealedSession, IVoltWindowScopeClaim, IVoltWindowScopes, IVoltWindowScopesService, IVoltWindowScopeState, IVoltWindowStart, VOLT_WINDOW_SCOPES_CHANNEL_NAME } from '../../../../../platform/voltWindowScope/common/voltWindowScope.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { IVoltWindowScopeService } from '../../../../services/voltWindowScope/common/voltWindowScope.js';
import { VoltWindowScopeService } from '../../../../services/voltWindowScope/common/voltWindowScopeService.js';
import { setVoltNewWindowOpener } from '../window/agentOpenInNewWindow.js';

export { readWebScope, WEB_SCOPE_PARAM };
export type { IWebScopeWindow };

const STATE_KEY_PREFIX = 'volt.windowScope.';
/** The id this tab's `onDidRevealSession` events carry (the server's ids are per connection). */
const OWN_WINDOW_ID = 0;

/** The address of a new tab for `scope`: this page's, so the same server and folder. */
export function webScopeUrl(href: string, scope: string): string {
	const url = new URL(href);
	url.searchParams.set(WEB_SCOPE_PARAM, scope);
	url.hash = '';
	return url.toString();
}

/** What the tab's scope held when it last heard from the server (it survives a reload, and a server that restarted). */
export function readStoredScope(win: IWebScopeWindow, scope: string): IVoltWindowScopeState | undefined {
	try {
		const stored = JSON.parse(win.sessionStorage.getItem(STATE_KEY_PREFIX + scope) ?? 'null') as Partial<IVoltWindowScopeState> | null;
		if (!stored || typeof stored !== 'object') {
			return undefined;
		}
		const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
		return {
			sessions: strings(stored.sessions),
			projects: strings(stored.projects),
			createdProjects: strings(stored.createdProjects),
			...(stored.layoutMode === 'agent' || stored.layoutMode === 'ide' ? { layoutMode: stored.layoutMode } : {}),
		};
	} catch {
		return undefined;
	}
}

function storeScope(win: IWebScopeWindow, scope: string, state: IVoltWindowScopeState | undefined): void {
	try {
		if (state) {
			win.sessionStorage.setItem(STATE_KEY_PREFIX + scope, JSON.stringify(state));
		} else {
			win.sessionStorage.removeItem(STATE_KEY_PREFIX + scope);
		}
	} catch {
		// private mode or a full store: the scope still works until the server restarts
	}
}

/**
 * The tabs' scopes on the agent server. A tab says which scope it is before anything else it
 * asks, so the server knows the scope has a tab (and gets back what it held, after a restart).
 */
export class WebVoltWindowScopesService extends Disposable implements IVoltWindowScopesService {

	declare readonly _serviceBrand: undefined;

	readonly scope: string | undefined;
	readonly initial: IVoltWindowScopes;

	private readonly _onDidChangeScopes = this._register(new Emitter<IVoltWindowScopes>());
	readonly onDidChangeScopes = this._onDidChangeScopes.event;
	readonly onDidStartWindow: Event<IVoltWindowOpenedStart>;
	private readonly _onDidRevealSession = this._register(new Emitter<IVoltWindowRevealedSession>());
	readonly onDidRevealSession = this._onDidRevealSession.event;

	private readonly remote: IVoltWindowScopesService;
	private attached: Promise<IVoltTabAttached> | undefined;

	constructor(private readonly channel: IChannel, private readonly win: IWebScopeWindow) {
		super();
		this.scope = readWebScope(win);
		const stored = this.scope ? readStoredScope(win, this.scope) : undefined;
		// A tab opened for a scope lists nothing until the server says what the scope holds.
		this.initial = this.scope ? { [this.scope]: stored ?? EMPTY_WINDOW_SCOPE } : {};
		this.remote = ProxyChannel.toService<IVoltWindowScopesService>(channel);
		this.onDidStartWindow = this.remote.onDidStartWindow;
		this._register(this.remote.onDidChangeScopes(scopes => this.didChange(scopes)));
		this._register(this.remote.onDidRevealSession(async e => {
			if (e.windowId === (await this.attach()).windowId) {
				this._onDidRevealSession.fire({ windowId: OWN_WINDOW_ID, session: e.session });
			}
		}));
	}

	private attach(): Promise<IVoltTabAttached> {
		this.attached ??= this.channel.call<IVoltTabAttached>(TAB_SCOPE_ATTACH, [this.scope, this.scope ? this.initial[this.scope] : undefined]);
		return this.attached;
	}

	private didChange(scopes: IVoltWindowScopes): void {
		if (this.scope) {
			storeScope(this.win, this.scope, scopes[this.scope]);
		}
		this._onDidChangeScopes.fire(scopes);
	}

	async getScopes(): Promise<IVoltWindowScopes> {
		const { scopes } = await this.attach();
		if (this.scope) {
			storeScope(this.win, this.scope, scopes[this.scope]);
		}
		return scopes;
	}

	async claim(scope: string | undefined, claim: IVoltWindowScopeClaim): Promise<void> {
		await this.attach();
		return this.remote.claim(scope, claim);
	}

	prepareWindow(start: IVoltWindowStart): Promise<void> {
		return this.remote.prepareWindow(start);
	}

	/** The scope of a tab about to open, holding `start`. */
	openScope(start: IVoltWindowStart): Promise<string> {
		return this.channel.call<string>(TAB_SCOPE_OPEN, [start]);
	}

	async takeWindowStart(scope: string): Promise<string | undefined> {
		await this.attach();
		return this.remote.takeWindowStart(scope);
	}

	didShowWindowStart(scope: string): Promise<void> {
		return this.remote.didShowWindowStart(scope);
	}

	async revealSession(sessionId: string, fromScope: string | undefined): Promise<boolean> {
		await this.attach();
		return this.remote.revealSession(sessionId, fromScope);
	}
}

class WebVoltWindowScopesServiceImpl extends WebVoltWindowScopesService {
	constructor(@IRemoteAgentService remoteAgentService: IRemoteAgentService) {
		const connection = remoteAgentService.getConnection();
		if (!connection) {
			throw new Error('Volt\'s window scopes need the server connection.');
		}
		super(connection.getChannel(VOLT_WINDOW_SCOPES_CHANNEL_NAME), mainWindow);
	}
}

registerSingleton(IVoltWindowScopesService, WebVoltWindowScopesServiceImpl, InstantiationType.Delayed);

/** The scope comes with the tab's address; the agent server keeps every tab's in step. */
class WebVoltWindowScopeService extends VoltWindowScopeService {
	constructor(@IVoltWindowScopesService host: IVoltWindowScopesService) {
		const scopes = host as WebVoltWindowScopesService;
		super(scopes.scope, scopes.initial, host, OWN_WINDOW_ID);
	}
}

// Imported after the browser registration (every window lists everything), so this one wins.
registerSingleton(IVoltWindowScopeService, WebVoltWindowScopeService, InstantiationType.Delayed);

// A browser only lets a page open a tab while it handles a click: the tab opens first, empty, and
// gets its address once the server has its scope.
setVoltNewWindowOpener(async (accessor, start, prepare) => {
	const scopes = accessor.get(IVoltWindowScopesService) as WebVoltWindowScopesService;
	const notifications = accessor.get(INotificationService);
	const tab = mainWindow.open('', '_blank');
	if (!tab) {
		notifications.warn(localize('volt.web.popupBlocked', "The browser blocked the new tab. Allow pop-ups for this address, then try again."));
		return;
	}
	try {
		await prepare?.();
		tab.location.replace(webScopeUrl(mainWindow.location.href, await scopes.openScope(start)));
	} catch (err) {
		tab.close();
		throw err;
	}
});
