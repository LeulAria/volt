/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The agent server can run as a Bun AOT executable (see `volt-agent-server-main` and
 * `build/volt/bun/buildAgentServer.mjs`). Its helper processes (pty host, code index, file watcher,
 * extension hosts) still run on the app's Electron as Node, so their native modules match the build:
 * the server points `process.execPath` at Electron, and every fork needs `ELECTRON_RUN_AS_NODE`.
 */
export const isBunRuntime = typeof (process.versions as Record<string, string | undefined>)['bun'] === 'string';

/**
 * A fork's environment with what Electron needs to start as Node. Electron's own `fork` adds
 * `ELECTRON_RUN_AS_NODE` itself; Bun's does not, and without it the child starts as an Electron app.
 */
export function withNodeRuntimeEnv<T extends NodeJS.ProcessEnv>(env: T): T {
	return isBunRuntime ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env;
}
