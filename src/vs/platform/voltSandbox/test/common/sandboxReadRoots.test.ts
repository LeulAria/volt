/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { brokerReadRefusal, brokerWriteRefusal, ISandboxPathContext } from '../../../voltFiles/common/filesBroker.js';
import { agentSandboxPolicy, IAgentSandboxHost, IVoltSandboxRequest, IVoltSandboxSettings, normalizeSandboxSettings, sandboxLaunchKey } from '../../common/sandboxPolicy.js';

const HOME = '/Users/me';
const HOST: IAgentSandboxHost = { platform: 'darwin', home: HOME, tempDirs: ['/tmp', '/private/tmp'], cacheDir: `${HOME}/.volt/sandbox-cache/x`, tmpdir: '/private/tmp', uid: 501 } as IAgentSandboxHost;

function policy(extraReadRoots: string[], overrides: Partial<IVoltSandboxRequest> = {}) {
	return agentSandboxPolicy({ level: 'workspace-write', network: false, providerId: '', workspaceRoots: [`${HOME}/repo`], extraReadRoots, ...overrides }, HOST).filesystem;
}

suite('Volt sandbox: a project space\'s read roots', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('readable at both levels and never writable', () => {
		for (const level of ['workspace-write', 'read-only'] as const) {
			const files = policy([`${HOME}/docs`, `${HOME}/brand.pdf`], { level });
			assert.ok(files.read.includes(`${HOME}/docs`) && files.read.includes(`${HOME}/brand.pdf`), level);
			assert.ok(!files.write.some(root => root.startsWith(`${HOME}/docs`) || root.startsWith(`${HOME}/brand`)), level);
		}
		assert.ok(!policy([]).read.includes(`${HOME}/docs`));
	});

	test('the home folder or the disk opens nothing', () => {
		assert.deepStrictEqual(policy([HOME, '/', '/Users', 'relative']).read, policy([]).read);
	});

	test('credentials are never on the read list, in any spelling, with the network on or off', () => {
		for (const network of [false, true]) {
			const before = policy([], { network }).read;
			const roots = ['.ssh', '.ssh/keys', '.SSH', 'docs/../.ssh', '.aws', '.gnupg', '.config/gh', 'Library/Keychains', '.netrc', '.volt/accounts', 'app/.env'].map(name => `${HOME}/${name}`);
			assert.deepStrictEqual(policy([...roots, '/Users/other/.ssh'], { network }).read, before);
			assert.ok(policy([`${HOME}/.sshfs-notes`], { network }).read.includes(`${HOME}/.sshfs-notes`), 'only a whole name');
		}
	});

	test('a root adds exactly itself to what is readable, never the folder that holds it', () => {
		const roots = [`${HOME}/Desktop/assets`, `${HOME}/Desktop/brand.pdf`];
		const before = new Set(policy([]).read);
		assert.deepStrictEqual(policy(roots).read.filter(path => !before.has(path)), roots);
		const context: ISandboxPathContext = { roots: [`${HOME}/repo`], home: HOME, platform: 'darwin' };
		const settings: IVoltSandboxSettings = { level: 'workspace-write', network: true, extraReadRoots: roots };
		for (const path of [`${HOME}/Desktop`, `${HOME}/Desktop/private.txt`, `${HOME}/Desktop/assets-old/a.png`, `${HOME}/Desktop/brand.pdf.bak`]) {
			assert.ok(brokerReadRefusal(settings, path, context), path);
		}
		for (const root of [HOME, HOME.toUpperCase(), '/Users', '/']) {
			assert.ok(brokerReadRefusal({ ...settings, extraReadRoots: [root] }, `${HOME}/Desktop/private.txt`, context), root);
		}
	});

	test('one in temp is protected there; temp and the chat\'s own folders stay writable', () => {
		assert.ok(policy(['/tmp/assets']).protect.includes('/tmp/assets'));
		assert.ok(policy(['/private/tmp/assets']).protect.includes('/private/tmp/assets'));
		assert.deepStrictEqual(policy(['/tmp', `${HOME}/repo/docs`]).protect, policy([]).protect);
		assert.deepStrictEqual(policy(['/tmp/ws'], { workspaceRoots: ['/tmp/ws/repo'] }).protect, policy([], { workspaceRoots: ['/tmp/ws/repo'] }).protect);
	});

	test('a change restarts the agent; without any the key is as before; never stored', () => {
		const settings: IVoltSandboxSettings = { level: 'workspace-write', network: true };
		assert.strictEqual(sandboxLaunchKey({ ...settings, extraReadRoots: [] }), sandboxLaunchKey(settings));
		assert.notStrictEqual(sandboxLaunchKey({ ...settings, extraReadRoots: ['/a'] }), sandboxLaunchKey(settings));
		assert.strictEqual(sandboxLaunchKey({ ...settings, extraReadRoots: ['/a', '/b'] }), sandboxLaunchKey({ ...settings, extraReadRoots: ['/b', '/a'] }));
		assert.deepStrictEqual(normalizeSandboxSettings({ ...settings, extraReadRoots: ['/a'] }), settings);
	});

	test('the file tools follow the same rule', () => {
		const context: ISandboxPathContext = { roots: [`${HOME}/repo`], home: HOME, tmpdir: '/private/var/folders/x/T', platform: 'darwin' };
		const settings: IVoltSandboxSettings = { level: 'workspace-write', network: true, extraReadRoots: [`${HOME}/docs`, `${HOME}/brand.pdf`, '/tmp/assets', HOME] };
		for (const path of [`${HOME}/docs/a.md`, `${HOME}/brand.pdf`, '/tmp/assets/a.png']) {
			assert.strictEqual(brokerReadRefusal(settings, path, context), undefined, path);
			assert.ok(brokerWriteRefusal(settings, path, context), path);
		}
		assert.ok(brokerReadRefusal(settings, `${HOME}/other/a.md`, context));
		assert.ok(brokerReadRefusal({ ...settings, extraReadRoots: [`${HOME}/.ssh`] }, `${HOME}/.ssh/id_ed25519`, context), 'credentials stay closed');
		assert.strictEqual(brokerWriteRefusal(settings, `${HOME}/repo/a.ts`, context), undefined);
	});
});
