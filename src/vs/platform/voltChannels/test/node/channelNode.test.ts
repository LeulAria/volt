/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { createChannelFiles } from '../../node/channelFiles.js';
import { ChannelLeases } from '../../node/channelLease.js';

suite('Volt channels: files and lease', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const TOKEN = '123456789:AAsecretsecretsecretsecretsecret';
	let dir: string;

	setup(async () => dir = await fs.mkdtemp(join(tmpdir(), 'volt-channels-')));
	teardown(() => fs.rm(dir, { recursive: true, force: true }));

	test('files are private to the user', async () => {
		const files = createChannelFiles(join(dir, 'data'));
		assert.strictEqual(await files.read('a.json'), undefined);
		await files.write('a.json', 'one');
		await files.append('a.log', 'x\n');
		await files.append('a.log', 'y\n');
		assert.deepStrictEqual([await files.read('a.json'), await files.read('a.log')], ['one', 'x\ny\n']);
		if (process.platform !== 'win32') {
			for (const name of ['a.json', 'a.log']) {
				assert.strictEqual((await fs.stat(join(dir, 'data', name))).mode & 0o777, 0o600);
			}
		}
	});

	test('one bot has one reader', async () => {
		const [first, second] = [new ChannelLeases(dir), new ChannelLeases(dir)];
		const lease = await first.acquire('telegram', [TOKEN]);
		assert.ok(lease);
		assert.strictEqual(await second.acquire('telegram', [TOKEN]), undefined);
		const other = await second.acquire('telegram', [`${TOKEN}2`]);
		assert.ok(other);
		other.dispose();
		for (const name of await fs.readdir(dir)) {
			assert.ok(!name.includes(TOKEN) && !(await fs.readFile(join(dir, name), 'utf8')).includes(TOKEN));
		}
		lease.dispose();
		assert.deepStrictEqual(await fs.readdir(dir), []);
		disposables.add((await second.acquire('telegram', [TOKEN]))!);
	});

	test('a lease nobody renews is taken over, and its old holder is told', async () => {
		const lease = disposables.add((await new ChannelLeases(dir, 20).acquire('telegram', [TOKEN]))!);
		const [name] = await fs.readdir(dir);
		const lost = new Promise<void>(resolve => disposables.add(lease.onDidLose(() => resolve())));
		// As after a crash: the process id is in use again, but nothing renewed it.
		await fs.writeFile(join(dir, name), JSON.stringify({ pid: process.pid, nonce: 'gone', at: Date.now() - 600_000 }));
		disposables.add((await new ChannelLeases(dir).acquire('telegram', [TOKEN]))!);
		await lost;
	});
});
