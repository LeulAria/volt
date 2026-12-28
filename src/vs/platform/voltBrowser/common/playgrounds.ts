/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltPlayground, IVoltPlaygroundRequest, IVoltPlaygroundUpdate } from './browserAgent.js';

/** The agent server's playgrounds, for the browser workbench (the desktop's are its in-app browser's). */
export const VOLT_PLAYGROUNDS_CHANNEL_NAME = 'voltPlaygrounds';

/**
 * Where the agent server serves its playgrounds: `<base>/<id>/<secret>/<file>`. The secret is in
 * the path, so a page's own relative links and fetches carry it.
 */
export const VOLT_PLAYGROUND_HTTP_PATH = '/code/volt-playground';

/** Who keeps an agent's throwaway pages: the in-app browser's service on the desktop, the agent server for a browser tab. */
export interface IVoltPlaygroundStore {
	createPlayground(request: IVoltPlaygroundRequest): Promise<IVoltPlayground>;
	updatePlayground(update: IVoltPlaygroundUpdate): Promise<IVoltPlayground>;
	listPlaygrounds(sessionId?: string): Promise<IVoltPlayground[]>;
	deletePlaygrounds(selector: { readonly id?: string; readonly sessionId?: string }): Promise<IVoltPlayground[]>;
}

/** A playground's path on the agent server: its `index.html`, or `file` in it. */
export function playgroundServerPath(playground: Pick<IVoltPlayground, 'id' | 'secret'>, file = ''): string {
	return `${VOLT_PLAYGROUND_HTTP_PATH}/${playground.id}/${playground.secret ?? ''}/${file.replace(/^\/+/, '')}`;
}

/** The parts of a playground request's path, when it is one. */
export function parsePlaygroundServerPath(pathname: string): { readonly id: string; readonly secret: string; readonly file: string } | undefined {
	if (!pathname.startsWith(`${VOLT_PLAYGROUND_HTTP_PATH}/`)) {
		return undefined;
	}
	const match = /^(pg-[0-9a-f]{8})\/([A-Za-z0-9_-]{16,})(\/.*)?$/.exec(pathname.slice(VOLT_PLAYGROUND_HTTP_PATH.length + 1));
	return match ? { id: match[1], secret: match[2], file: match[3] ?? '/' } : undefined;
}
