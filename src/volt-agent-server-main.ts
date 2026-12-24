/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Volt agent server: the agent runtime, orchestrator and chat history in one long-running
// process per profile, outliving the windows that connect to it. Started by Volt (launchd keeps it
// alive on macOS) as Electron in Node mode, so native modules match the app's build, or as a Bun
// AOT executable built from this file (build/volt/bun/buildAgentServer.mjs).

import './bootstrap-server.js'; // this MUST come before other imports as it changes global state
import { dirname } from 'node:path';
import { removeGlobalNodeJsModuleLookupPaths } from './bootstrap-node.js';
import { bootstrapESM } from './bootstrap-esm.js';
import { product } from './bootstrap-meta.js';
import { resolveNLSConfiguration } from './vs/base/node/nls.js';

/**
 * Where the app's `out/` folder is. In the Bun executable, `import.meta.dirname` is inside the
 * executable, while the server still reads files from `out/` (translations, the web client) and
 * forks `out/bootstrap-fork.js` for its helpers. The launcher names the folder; the executable
 * sitting in `out/` is the fallback.
 */
function appOut(): string {
	if (!process.versions['bun']) {
		return import.meta.dirname;
	}
	const out = process.env['VOLT_AGENT_SERVER_OUT'] || dirname(process.execPath);
	// Helpers run on the app's Electron as Node, like with the Node server (see voltBunRuntime.ts):
	// every fork and every `process.execPath -p …` probe (the shell environment) uses this binary.
	const nodeRuntime = process.env['VOLT_NODE_RUNTIME'];
	if (nodeRuntime) {
		process.execPath = nodeRuntime;
	}
	// Forks inherit the parent's Node flags: under Electron the server's `--disable-sigusr1` keeps a
	// same-user process from opening an inspector in a helper by signal (HOST-SIG-1). Bun has none.
	if (!process.execArgv.includes('--disable-sigusr1')) {
		process.execArgv.push('--disable-sigusr1');
	}
	delete process.env['VOLT_AGENT_SERVER_OUT'];
	delete process.env['VOLT_NODE_RUNTIME'];
	return out;
}

const out = appOut();
globalThis._VSCODE_FILE_ROOT = out;

const nlsConfiguration = await resolveNLSConfiguration({ userLocale: 'en', osLocale: 'en', commit: product.commit, userDataPath: '', nlsMetadataPath: out });
process.env['VSCODE_NLS_CONFIG'] = JSON.stringify(nlsConfiguration);
process.env['VSCODE_HANDLES_SIGPIPE'] = 'true';
removeGlobalNodeJsModuleLookupPaths();
await bootstrapESM();
// bootstrap-esm sets the root from its own location, which the Bun executable does not have on disk.
globalThis._VSCODE_FILE_ROOT = out;

const { main } = await import('./vs/server/node/voltAgent/agentServerMain.js');
await main(process.argv.slice(2));
