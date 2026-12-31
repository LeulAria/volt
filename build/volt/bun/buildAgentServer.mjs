/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Compiles the agent server (`out/volt-agent-server-main.js` and everything it imports) into one
// Bun executable with machine code made ahead of time (`bun build --compile --aot`), written next to
// the entry as `out/volt-agent-server`. The launcher runs it instead of Electron-as-Node when it is
// there (packaged builds) or when `VOLT_AGENT_SERVER_RUNTIME=bun` (builds from sources); see
// agentServerLauncher.ts. The server's helpers (pty host, code index, file watcher, extension hosts)
// still run on the app's Electron as Node, so their native modules match the build.
//
// Usage: node build/volt/bun/buildAgentServer.mjs [--out <folder with volt-agent-server-main.js>] [--outfile <executable>] [--bun <bun>] [--target <bun-target>]
// Release builds run it from buildVoltHelpersTask (gulpfile.vscode.ts) when VOLT_BUN_AGENT_SERVER=1.
// Needs Bun 1.5+ (`--aot`). The output folder's node_modules must be reachable the way the app
// resolves them (the checkout's, or the packaged app's).

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..', '..');

function arg(name, fallback) {
	const index = process.argv.indexOf(`--${name}`);
	return index > 0 ? process.argv[index + 1] : fallback;
}

const out = path.resolve(arg('out', path.join(root, 'out')));
const bun = arg('bun', process.env.BUN ?? 'bun');
const target = arg('target', undefined);
const entry = path.join(out, 'volt-agent-server-main.js');
const windows = target ? target.includes('windows') : process.platform === 'win32';
const executable = path.resolve(arg('outfile', path.join(out, windows ? 'volt-agent-server.exe' : 'volt-agent-server')));
fs.mkdirSync(path.dirname(executable), { recursive: true });

if (!fs.existsSync(entry)) {
	console.error(`buildAgentServer: ${entry} is missing; compile the sources first (pnpm run transpile-client-oxc or the release build).`);
	process.exit(1);
}

// Modules only another platform loads (each is behind a platform check or a try/catch in its caller).
const otherPlatforms = {
	darwin: ['@vscode/windows-ca-certs', '@vscode/windows-registry', '@vscode/windows-process-tree'],
	linux: ['@vscode/windows-ca-certs', '@vscode/windows-registry', '@vscode/windows-process-tree'],
	win32: [],
};
const platform = target ? (target.includes('windows') ? 'win32' : target.includes('linux') ? 'linux' : 'darwin') : process.platform;

const args = [
	'build', entry,
	'--compile', '--aot', '--target', target ?? 'bun',
	'--outfile', executable,
	...(otherPlatforms[platform] ?? []).flatMap(name => ['--external', name]),
];

console.log(`buildAgentServer: ${bun} ${args.join(' ')}`);
const started = Date.now();
const result = spawnSync(bun, args, { cwd: root, stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8' });
// Bun lists every slow path it compiled as a warning; keep the log to the errors and the summary.
const errors = (result.stderr ?? '').split('\n').filter(line => /^error\b/.test(line));
if (result.status !== 0 || !fs.existsSync(executable)) {
	console.error(result.stderr);
	console.error(`buildAgentServer: bun build failed (exit ${result.status})`);
	process.exit(1);
}
if (errors.length) {
	console.error(errors.join('\n'));
}
const size = fs.statSync(executable).size;
console.log(`buildAgentServer: wrote ${path.relative(root, executable)} (${(size / 1024 / 1024).toFixed(1)} MB) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
