/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A project space's other folders against the real backend: a chat's shell commands (not only
 * Volt's file tools) read them and cannot write them. A machine without a working backend skips
 * loudly; with `VOLT_SANDBOX_REQUIRED` it fails.
 */

import assert from 'assert';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { VoltSandboxLauncher } from '../../node/sandboxLauncher.js';
import { SandboxedPtySession } from '../../node/sandboxPty.js';
import { realSandboxAvailable } from './sandboxSuiteGate.js';

const posix = process.platform !== 'win32';

suite('Volt sandbox: read roots of a project space, for shell commands', function () {

	this.timeout(120_000);
	// A session's sandbox is torn down as it ends; let that land before the leak check below looks.
	teardown(() => new Promise(resolve => setTimeout(resolve, available ? 500 : 0)));
	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string | undefined;
	let temp: string | undefined;
	let userData: string | undefined;
	let ws: string;
	let docs: string;
	let launcher: VoltSandboxLauncher | undefined;
	let available = false;

	suiteSetup(async () => {
		if (!posix) {
			return;
		}
		userData = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'volt-read-roots-data-')));
		launcher = new VoltSandboxLauncher(userData, { info: () => undefined, warn: () => undefined });
		if (!realSandboxAvailable(await launcher.capabilities(), 'read roots suite')) {
			return;
		}
		// In the home folder, where nothing is readable unless the policy says so. Temp is readable anyway.
		root = await fs.realpath(await fs.mkdtemp(join(homedir(), '.volt-read-roots-')));
		temp = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'volt-read-roots-')));
		ws = join(root, 'ws');
		docs = join(root, 'docs');
		await fs.mkdir(ws);
		await fs.mkdir(docs);
		await fs.writeFile(join(docs, 'guide.md'), 'from-the-guide');
		await fs.writeFile(join(root, 'brand.txt'), 'from-the-brand');
		await fs.writeFile(join(temp, 'asset.txt'), 'from-the-asset');
		available = true;
	});

	suiteTeardown(async () => {
		launcher?.dispose();
		for (const dir of [root, temp, userData]) {
			if (dir) {
				await fs.rm(dir, { recursive: true, force: true });
			}
		}
	});

	setup(function () {
		if (!available) {
			this.skip();
		}
	});

	async function shell(command: string, extraReadRoots: string[]): Promise<string> {
		const session = await SandboxedPtySession.prepare(launcher!, '/bin/sh', ['-c', command], { level: 'workspace-write', network: false, providerId: '', workspaceRoots: [ws], extraReadRoots }, { cwd: ws, hostEnv: { PATH: '/usr/bin:/bin', HOME: homedir(), LANG: 'C' } });
		const { file, args, env, cwd } = session.launch;
		const child = spawn(file, [...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
		let text = '';
		child.stdout.on('data', chunk => { text += chunk; });
		child.stderr.on('data', chunk => { text += chunk; });
		const exited = new Promise<void>(resolve => child.once('close', code => {
			session.exited(code, null);
			resolve();
		}));
		try {
			const go = await session.confirm(child.pid!);
			child.stdin.write(`${go.slice(0, -1)}\n`);
			await exited;
			return text;
		} finally {
			await session.end();
		}
	}

	test('a folder and a single file are read, and neither is written', async () => {
		const guide = join(docs, 'guide.md');
		const brand = join(root!, 'brand.txt');
		const output = await shell(`cat '${guide}' '${brand}'; echo x > '${join(docs, 'new.md')}' || echo denied-new; echo x >> '${guide}' || echo denied-guide; echo x >> '${brand}' || echo denied-brand; rm -f '${guide}'; echo ok > inside.txt && cat inside.txt`, [docs, brand]);
		for (const expected of ['from-the-guide', 'from-the-brand', 'denied-new', 'denied-guide', 'denied-brand', 'ok']) {
			assert.ok(output.includes(expected), `${expected}: ${output}`);
		}
		assert.strictEqual(await fs.readFile(guide, 'utf8'), 'from-the-guide');
		assert.strictEqual(await fs.readFile(brand, 'utf8'), 'from-the-brand');
		assert.deepStrictEqual(await fs.readdir(docs), ['guide.md']);
	});

	test('without the project naming it, the folder is not readable', async () => {
		const output = await shell(`cat '${join(docs, 'guide.md')}' || echo denied-read`, []);
		assert.ok(output.includes('denied-read') && !output.includes('from-the-guide'), output);
	});

	test('one in a temp folder, writable to the chat otherwise, is read only too', async () => {
		const output = await shell(`cat '${join(temp!, 'asset.txt')}'; echo x >> '${join(temp!, 'asset.txt')}' || echo denied-asset; echo x > '${join(temp!, 'new.txt')}' || echo denied-new`, [temp!]);
		for (const expected of ['from-the-asset', 'denied-asset', 'denied-new']) {
			assert.ok(output.includes(expected), `${expected}: ${output}`);
		}
		assert.strictEqual(await fs.readFile(join(temp!, 'asset.txt'), 'utf8'), 'from-the-asset');
	});
});
