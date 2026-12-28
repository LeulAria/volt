/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CloudLink, linkConnectArgs, linkForwardCommand, linkSshArgs, parseLinkEvent } from '../../node/cloudLink.js';

const MACHINE = 'c4'.repeat(32);
const OWNER = 'ab'.repeat(32);

/**
 * A stand-in for the sidecar that speaks the contract's lines: `id` prints an endpoint id (and, with
 * --key-file, says how long the key was without printing it), `connect` prints its listeners and a
 * path, answers `forward` and ends on `stop`.
 */
const FAKE_SIDECAR = `
import fs from 'node:fs';
import readline from 'node:readline';
const [command, ...rest] = process.argv.slice(2);
const flag = name => { const at = rest.indexOf(name); return at >= 0 ? rest[at + 1] : undefined; };
const say = value => process.stdout.write(JSON.stringify(value) + '\\n');
if (command === 'id') {
	const keyFile = flag('--key-file');
	if (keyFile) {
		const bytes = fs.readFileSync(keyFile);
		fs.writeFileSync(flag('--dir') + '/../seen.json', JSON.stringify({ length: bytes.length, mode: fs.statSync(keyFile).mode & 0o777, dirMode: fs.statSync(flag('--dir')).mode & 0o777 }));
		say({ id: '${MACHINE}' });
	} else {
		say({ id: '${OWNER}' });
	}
} else if (command === 'connect') {
	fs.writeFileSync(flag('--dir') + '/argv.json', JSON.stringify(rest));
	say({ event: 'ready', id: '${OWNER}' });
	say({ event: 'listening', target: 'volt', host: '127.0.0.1', port: 41001 });
	say({ event: 'listening', target: 'ssh', host: '127.0.0.1', port: 41002 });
	say({ event: 'listening', target: 'port:9', host: '0.0.0.0', port: 41009 });
	say({ event: 'path', path: 'relay', rttMs: 81.2, remote: 'relay' });
	say({ event: 'path', path: 'direct', rttMs: 23.4, remote: '198.51.100.7:4433' });
	readline.createInterface({ input: process.stdin }).on('line', line => {
		const message = JSON.parse(line);
		if (message.cmd === 'forward') {
			say({ event: 'listening', target: message.target, host: '127.0.0.1', port: Number(message.listen.split(':')[1]) || 41100 });
		} else if (message.cmd === 'stop') {
			process.exit(0);
		}
	});
} else {
	process.exit(2);
}
`;

suite('Volt cloud: Volt Link on this computer', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a line of the sidecar becomes an event only when it is one this computer uses', () => {
		assert.deepStrictEqual(parseLinkEvent('{"event":"ready","id":"' + OWNER + '"}'), { event: 'ready', id: OWNER });
		assert.deepStrictEqual(parseLinkEvent('{"event":"listening","target":"ssh","host":"127.0.0.1","port":50022}'), { event: 'listening', target: 'ssh', host: '127.0.0.1', port: 50022 });
		assert.deepStrictEqual(parseLinkEvent('{"event":"listening","target":"port:8000","host":"127.0.0.1","port":8000}'), { event: 'listening', target: 'port:8000', host: '127.0.0.1', port: 8000 });
		assert.deepStrictEqual(parseLinkEvent('{"event":"path","path":"direct","rttMs":23.4,"remote":"198.51.100.7:4433"}'), { event: 'path', path: 'direct', rttMs: 23.4 });
		assert.deepStrictEqual(parseLinkEvent('{"event":"path","path":"relay"}'), { event: 'path', path: 'relay' });
		assert.deepStrictEqual(parseLinkEvent('{"event":"closed","reason":"timeout"}'), { event: 'closed', reason: 'timeout' });
		// A listener that is not on loopback is never used, whatever the child says.
		assert.strictEqual(parseLinkEvent('{"event":"listening","target":"volt","host":"0.0.0.0","port":50022}'), undefined);
		assert.strictEqual(parseLinkEvent('{"event":"listening","target":"volt","host":"127.0.0.1","port":70000}'), undefined);
		assert.strictEqual(parseLinkEvent('{"event":"listening","target":"exec","host":"127.0.0.1","port":5}'), undefined);
		assert.strictEqual(parseLinkEvent('{"event":"path","path":"wormhole"}'), undefined);
		assert.strictEqual(parseLinkEvent('{"event":"ready","id":"nope"}'), undefined);
		assert.strictEqual(parseLinkEvent('not json'), undefined);
		assert.strictEqual(parseLinkEvent('[1,2]'), undefined);
	});

	test('connect dials the machine for its Volt server and sshd, with nothing secret in the arguments', () => {
		const args = linkConnectArgs('/app/volt-link.mjs', '/data/link', MACHINE, ['https://relay.example.com/', 'http://plain.example.com'], 'Volt on mac');
		assert.deepStrictEqual(args, [
			'/app/volt-link.mjs', 'connect', `voltlink://${MACHINE}?relay=https%3A%2F%2Frelay.example.com`, '--dir', '/data/link',
			'--target', 'volt', '--target', 'ssh', '--relay', 'https://relay.example.com', '--label', 'Volt on mac',
		]);
		assert.ok(!args.some(arg => /secret|code=/.test(arg)));
		assert.deepStrictEqual(linkConnectArgs('/s', '/d', MACHINE, [], 'bad"label').slice(-4), ['--target', 'volt', '--target', 'ssh']);
		assert.throws(() => linkConnectArgs('/s', '/d', 'not-an-id', []), /endpoint id/);
	});

	test('a forward is asked for on loopback only', () => {
		assert.deepStrictEqual(JSON.parse(linkForwardCommand(8000, 8000)), { cmd: 'forward', target: 'port:8000', listen: '127.0.0.1:8000' });
		assert.deepStrictEqual(JSON.parse(linkForwardCommand(5173)), { cmd: 'forward', target: 'port:5173', listen: '127.0.0.1:0' });
		assert.ok(linkForwardCommand(1).endsWith('\n'));
		for (const port of [0, 65536, 1.5, NaN]) {
			assert.throws(() => linkForwardCommand(port), /Not a port/);
		}
	});

	test('ssh over a link goes to loopback with the machine\'s own key and host key', () => {
		const args = linkSshArgs({ machineId: 'w3f9a1c', port: 50022, keyFile: '/data/keys/w3f9a1c/id_ed25519', knownHostsFile: '/data/keys/w3f9a1c/known_hosts', user: 'volt' });
		assert.strictEqual(args[args.length - 1], 'volt@127.0.0.1');
		assert.deepStrictEqual(args.slice(0, 4), ['-p', '50022', '-i', '/data/keys/w3f9a1c/id_ed25519']);
		for (const option of ['IdentitiesOnly=yes', 'HostKeyAlias=volt-w3f9a1c', 'UserKnownHostsFile=/data/keys/w3f9a1c/known_hosts', 'StrictHostKeyChecking=accept-new', 'BatchMode=yes']) {
			assert.ok(args.includes(option), option);
		}
		assert.ok(!args.some(arg => /StrictHostKeyChecking=no|ForwardAgent=yes/.test(arg)));
	});

	test('the link host reads ids from the sidecar and follows a connect child', async () => {
		const root = await fs.mkdtemp(join(tmpdir(), 'volt-cloud-link-'));
		const sidecar = join(root, 'fake-volt-link.mjs');
		const dir = join(root, 'link');
		const before = process.env['TMPDIR'];
		try {
			await fs.writeFile(sidecar, FAKE_SIDECAR);
			// The machine's key is derived in the temp folder: point it here to see what the sidecar was shown.
			const temp = join(root, 'tmp');
			await fs.mkdir(temp);
			process.env['TMPDIR'] = temp;
			const host = new CloudLink(dir, sidecar);
			assert.strictEqual(await host.available(), true);
			assert.strictEqual(await new CloudLink(dir, join(root, 'missing.mjs')).available(), false);

			assert.strictEqual(await host.id(), OWNER);
			assert.strictEqual((await fs.stat(dir)).mode & 0o777, 0o700, 'the identity folder is private');

			const made = await host.newMachineKey();
			assert.strictEqual(made.id, MACHINE);
			assert.strictEqual(made.key.length, 32);
			assert.deepStrictEqual(JSON.parse(await fs.readFile(join(temp, 'seen.json'), 'utf8')), { length: 32, mode: 0o600, dirMode: 0o700 });
			assert.deepStrictEqual((await fs.readdir(temp)).filter(name => name !== 'seen.json'), [], 'the key file is gone');

			const connection = await host.connect(MACHINE, ['https://relay.example.com']);
			let closedWith: string | undefined;
			const listener = connection.onDidClose(reason => closedWith = reason);
			try {
				assert.strictEqual(await connection.port('volt'), 41001);
				assert.strictEqual(await connection.port('ssh'), 41002);
				for (let i = 0; i < 200 && connection.path !== 'direct'; i++) {
					await new Promise(resolve => setTimeout(resolve, 10));
				}
				assert.strictEqual(connection.path, 'direct');
				assert.strictEqual(connection.rttMs, 23.4);
				assert.strictEqual(await connection.forward(8000, 48000), 48000);
				assert.strictEqual(await connection.forward(8000), 48000, 'asked twice: the same listener');
				await assert.rejects(connection.port('port:9', 150), /did not open/, 'a listener off loopback is not taken');
				assert.deepStrictEqual(JSON.parse(await fs.readFile(join(dir, 'argv.json'), 'utf8')), linkConnectArgs(sidecar, dir, MACHINE, ['https://relay.example.com']).slice(2));
			} finally {
				connection.dispose();
				listener.dispose();
			}
			assert.strictEqual(closedWith, 'stopped');
			assert.strictEqual(connection.isClosed, true);
			assert.strictEqual(connection.path, undefined);
			await assert.rejects(connection.forward(9000), /not running/);
		} finally {
			if (before === undefined) {
				delete process.env['TMPDIR'];
			} else {
				process.env['TMPDIR'] = before;
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
