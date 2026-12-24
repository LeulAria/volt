/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Pre-commit step (package.json "precommit"): runs build/hygiene.ts. A linked worktree (Volt's
// .volt/worktrees/*) has no node_modules of its own, so hygiene could not load its tools and every
// commit there failed. The main checkout's are linked in for the run.
// Usage: node build/volt/workflows/hygiene.mjs [files...]

import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const linkable = ['node_modules', path.join('build', 'node_modules')];

/** The main checkout to take node_modules from, when this checkout lacks them. */
function mainCheckout() {
	if (linkable.every(dir => fs.existsSync(path.join(root, dir)))) {
		return undefined;
	}
	try {
		const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim();
		const main = path.dirname(common);
		return main !== root && fs.existsSync(path.join(main, 'node_modules')) ? main : undefined;
	} catch {
		return undefined;
	}
}

/** @type {string[]} */
const linked = [];
try {
	const main = mainCheckout();
	if (main) {
		for (const dir of linkable) {
			if (!fs.existsSync(path.join(root, dir)) && fs.existsSync(path.join(main, dir))) {
				fs.symlinkSync(path.join(main, dir), path.join(root, dir), 'dir');
				linked.push(path.join(root, dir));
			}
		}
		console.log(`Using the node_modules of ${main}`);
	}
	process.exitCode = spawnSync(process.execPath, [path.join(root, 'build', 'hygiene.ts'), ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;
} finally {
	for (const link of linked) {
		fs.unlinkSync(link);
	}
}
