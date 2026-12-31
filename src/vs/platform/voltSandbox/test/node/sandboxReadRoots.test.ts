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
import { bubblewrapArgs, isInsidePath, landlockRules } from '../../common/bwrap.js';
import { agentSandboxPolicy } from '../../common/sandboxPolicy.js';
import { buildSeatbeltProfile } from '../../common/seatbelt.js';
import { VoltSandboxLauncher } from '../../node/sandboxLauncher.js';
import { SandboxedPtySession } from '../../node/sandboxPty.js';
import { realReadRoots, resolveSandboxPolicy, sandboxHostFacts } from '../../node/sandboxResolver.js';
import { realSandboxAvailable } from './sandboxSuiteGate.js';

const posix = process.platform !== 'win32';

type Sexp = string | Sexp[];

/** The profile's forms. A string keeps its opening `"`, a regex its `#"`, so a filter's argument is told from a word. */
function parseProfile(text: string): Sexp[] {
	const root: Sexp[] = [];
	const stack: Sexp[][] = [root];
	for (const [token] of text.replace(/^\s*;.*$/gm, '').matchAll(/[()]|#?"(?:[^"\\]|\\[\s\S])*"|[^\s()"]+/g)) {
		if (token === '(') {
			const form: Sexp[] = [];
			stack.at(-1)!.push(form);
			stack.push(form);
		} else if (token === ')') {
			stack.pop();
		} else {
			stack.at(-1)!.push(token);
		}
	}
	return root;
}

function filterMatches(filter: Sexp, path: string): boolean {
	const [kind, ...args] = filter as Sexp[];
	switch (kind) {
		case 'subpath': return isInsidePath(path, JSON.parse(String(args[0])));
		case 'literal': return path === JSON.parse(String(args[0]));
		case 'regex': return args.some(arg => new RegExp(String(arg).slice(2, -1)).test(path));
		case 'require-all': return args.every(arg => filterMatches(arg, path));
		case 'require-not': return !filterMatches(args[0], path);
		default: throw new Error(`a filter this test does not read: ${JSON.stringify(filter)}`);
	}
}

/** What the profile's file rules say of `path`: as in Seatbelt, the last rule that matches decides. */
function profileAllows(profile: string, operation: 'file-read*' | 'file-write*', path: string): boolean {
	let allowed = true;
	for (const form of parseProfile(profile)) {
		if (!Array.isArray(form) || (form[0] !== 'allow' && form[0] !== 'deny')) {
			continue;
		}
		const operations = form.slice(1).filter(part => !Array.isArray(part));
		const filters = form.slice(1).filter(part => Array.isArray(part) && part[0] !== 'with');
		if (operations.some(name => name === operation || name === 'default') && (!filters.length || filters.some(filter => filterMatches(filter, path)))) {
			allowed = form[0] === 'allow';
		}
	}
	return allowed;
}

(posix ? suite : suite.skip)('Volt sandbox: read roots of a project space, resolved', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let base: string;
	let home: string;
	let ws: string;
	let assets: string;
	let brand: string;
	let temp: string;

	setup(async () => {
		// In the home folder: on Linux the temp folder is /tmp, which every sandboxed chat may read and write.
		base = await fs.realpath(await fs.mkdtemp(join(homedir(), '.volt-read-roots-resolve-')));
		home = join(base, 'home');
		ws = join(home, 'ws');
		assets = join(home, 'desk', 'assets');
		brand = join(home, 'desk', 'brand.pdf');
		temp = join(base, 'temp');
		await Promise.all([ws, assets, join(home, '.ssh'), join(temp, 'shared'), join(base, 'run')].map(path => fs.mkdir(path, { recursive: true })));
		await fs.writeFile(brand, 'x');
	});

	teardown(() => fs.rm(base, { recursive: true, force: true }));

	/** The policy of a launch, made as the launcher makes it, with `temp` as the only shared temp folder. */
	async function resolve(extraReadRoots: string[], network = false) {
		const request = await realReadRoots({ level: 'workspace-write' as const, network, providerId: '', workspaceRoots: [ws], extraReadRoots });
		const policy = agentSandboxPolicy(request, { platform: process.platform, home, tempDirs: [temp], cacheDir: join(base, 'cache') });
		return (await resolveSandboxPolicy(policy, { workspaceRoots: [ws], hostEnv: { PATH: '/usr/bin:/bin', HOME: home } }, { ...await sandboxHostFacts(), home }, join(base, 'run'))).policy;
	}

	/** What `extraReadRoots` adds to the OS policy's read list. */
	async function added(extraReadRoots: string[], network = false): Promise<string[]> {
		const without = new Set((await resolve([], network)).read);
		return (await resolve(extraReadRoots, network)).read.filter(path => !without.has(path));
	}

	async function link(name: string, target: string): Promise<string> {
		const path = join(home, name);
		await fs.symlink(target, path);
		return path;
	}

	test('a root inside the home folder is kept', async () => {
		assert.deepStrictEqual(await added([assets, brand]), [assets, brand]);
	});

	test('a link to a folder inside the home folder is kept, as that folder', async () => {
		assert.deepStrictEqual(await added([await link('assets-link', assets)]), [assets]);
	});

	test('the home folder is dropped', async () => {
		assert.deepStrictEqual(await added([home]), []);
	});

	test('a folder above the home folder is dropped', async () => {
		assert.deepStrictEqual(await added([base, '/']), []);
	});

	test('a link to the home folder or above it is dropped', async () => {
		assert.deepStrictEqual(await added([await link('home-link', home), await link('base-link', base), await link('disk-link', '/')]), []);
	});

	test('a credential folder is dropped, named or through a link, with the network on or off', async () => {
		const roots = [join(home, '.ssh'), await link('keys', join(home, '.ssh'))];
		for (const network of [false, true]) {
			assert.deepStrictEqual(await added(roots, network), [], `network ${network}`);
		}
	});

	test('the Seatbelt profile grants exactly the roots, read only, also inside a temp folder', async () => {
		const shared = join(temp, 'shared');
		const desk = join(home, 'desk');
		const policy = await resolve([assets, brand, await link('shared-link', shared)]);
		const profile = buildSeatbeltProfile(policy, { tag: 'read-roots' });
		const rights = (path: string) => `${profileAllows(profile, 'file-read*', path) ? 'r' : '-'}${profileAllows(profile, 'file-write*', path) ? 'w' : '-'}`;
		assert.deepStrictEqual({
			folder: rights(assets), inFolder: rights(join(assets, 'a.png')), file: rights(brand),
			inTemp: rights(shared), belowTemp: rights(join(shared, 'new.txt')),
			// The rest is as without them.
			workspace: rights(join(ws, 'a.ts')), temp: rights(join(temp, 'other.txt')),
			holder: rights(desk), beside: rights(join(desk, 'private.txt')), sameStart: rights(`${assets}-old/a.png`), home: rights(home),
		}, {
			folder: 'r-', inFolder: 'r-', file: 'r-', inTemp: 'r-', belowTemp: 'r-',
			workspace: 'rw', temp: 'rw', holder: '--', beside: '--', sameStart: '--', home: '--',
		}, profile);
		const named = JSON.stringify(parseProfile(buildSeatbeltProfile(await resolve([]), { tag: 'read-roots' })));
		assert.ok(![assets, brand, shared].some(path => named.includes(path)), 'the grants come from the roots');
	});

	test('Landlock and bubblewrap are told the roots by name, never the folder that holds them', async () => {
		const desk = join(home, 'desk');
		const policy = await resolve([assets, brand]);
		const landlock = landlockRules(policy, { masks: [], writeFiles: [], reexpose: [], abi: 1 });
		assert.deepStrictEqual(landlock.flatMap((value, i) => value === desk || isInsidePath(value, desk) ? [[landlock[i - 1], value]] : []), [['-r', assets], ['-r', brand]]);
		const bwrap = bubblewrapArgs(policy, '/bin/true', [], { terminal: false, disableUserns: true, bridged: false, host: { rootLinks: [], masks: [], kinds: new Map(), reexpose: [] }, matches: { deny: [], protect: [], sockets: [] }, shell: '/bin/sh', sentinel: '/tmp/sentinel' });
		assert.deepStrictEqual(bwrap.flatMap((value, i) => /^--(ro-)?bind/.test(value) && isInsidePath(bwrap[i + 2], desk) ? [[value, bwrap[i + 2]]] : []), [['--ro-bind-try', assets], ['--ro-bind-try', brand]]);
	});
});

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
		await fs.writeFile(join(docs, 'guide.md'), 'from-the-guide\n');
		await fs.writeFile(join(root, 'brand.txt'), 'from-the-brand\n');
		await fs.writeFile(join(temp, 'asset.txt'), 'from-the-asset\n');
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

	/**
	 * The lines the command itself printed on stdout: its markers. Errors go to stderr, and so does what
	 * the terminal helper says of a machine without one ("/dev/tty: Device not configured"); both are
	 * only shown when a test fails.
	 */
	async function shell(command: string, extraReadRoots: string[]): Promise<{ readonly lines: readonly string[]; readonly log: string }> {
		const session = await SandboxedPtySession.prepare(launcher!, '/bin/sh', ['-c', command], { level: 'workspace-write', network: false, providerId: '', workspaceRoots: [ws], extraReadRoots }, { cwd: ws, hostEnv: { PATH: '/usr/bin:/bin', HOME: homedir(), LANG: 'C' } });
		const { file, args, env, cwd } = session.launch;
		const child = spawn(file, [...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; });
		child.stderr.on('data', chunk => { stderr += chunk; });
		const exited = new Promise<void>(resolve => child.once('close', code => {
			session.exited(code, null);
			resolve();
		}));
		try {
			const go = await session.confirm(child.pid!);
			child.stdin.write(`${go.slice(0, -1)}\n`);
			await exited;
			return { lines: stdout.split(/\r?\n/).filter(line => !!line), log: `stdout:\n${stdout}\nstderr:\n${stderr}` };
		} finally {
			await session.end();
		}
	}

	test('a folder and a single file are read, and neither is written', async () => {
		const guide = join(docs, 'guide.md');
		const brand = join(root!, 'brand.txt');
		const { lines, log } = await shell(`cat '${guide}' '${brand}'; echo x > '${join(docs, 'new.md')}' || echo denied-new; echo x >> '${guide}' || echo denied-guide; echo x >> '${brand}' || echo denied-brand; rm -f '${guide}' || echo denied-rm; echo written-inside > inside.txt && cat inside.txt`, [docs, brand]);
		assert.deepStrictEqual(lines, ['from-the-guide', 'from-the-brand', 'denied-new', 'denied-guide', 'denied-brand', 'denied-rm', 'written-inside'], log);
		assert.strictEqual(await fs.readFile(guide, 'utf8'), 'from-the-guide\n');
		assert.strictEqual(await fs.readFile(brand, 'utf8'), 'from-the-brand\n');
		assert.deepStrictEqual(await fs.readdir(docs), ['guide.md']);
	});

	test('what lies beside a folder or a file of the project is not readable, nor anything through a link to the home folder', async () => {
		const guide = join(docs, 'guide.md');
		const brand = join(root!, 'brand.txt');
		const beside = await shell(`cat '${brand}' || echo denied-brand; ls '${root}' || echo denied-list; cat '${guide}'`, [docs]);
		assert.deepStrictEqual(beside.lines, ['denied-brand', 'denied-list', 'from-the-guide'], beside.log);
		const file = await shell(`cat '${guide}' || echo denied-guide; cat '${brand}'`, [brand]);
		assert.deepStrictEqual(file.lines, ['denied-guide', 'from-the-brand'], file.log);
		const link = join(root!, 'home-link');
		await fs.symlink(homedir(), link);
		const linked = await shell(`cat '${brand}' || echo denied-brand`, [link, homedir()]);
		assert.deepStrictEqual(linked.lines, ['denied-brand'], linked.log);
	});

	test('without the project naming it, the folder is not readable', async () => {
		const { lines, log } = await shell(`cat '${join(docs, 'guide.md')}' || echo denied-read`, []);
		assert.deepStrictEqual(lines, ['denied-read'], log);
	});

	test('one in a temp folder, writable to the chat otherwise, is read only too, also through a link', async () => {
		const asset = join(temp!, 'asset.txt');
		const link = join(root!, 'temp-link');
		await fs.symlink(temp!, link);
		for (const named of [temp!, link]) {
			const { lines, log } = await shell(`cat '${asset}'; echo x >> '${asset}' || echo denied-asset; echo x > '${join(temp!, 'new.txt')}' || echo denied-new`, [named]);
			assert.deepStrictEqual(lines, ['from-the-asset', 'denied-asset', 'denied-new'], log);
			assert.strictEqual(await fs.readFile(asset, 'utf8'), 'from-the-asset\n');
			assert.deepStrictEqual(await fs.readdir(temp!), ['asset.txt']);
		}
	});
});
