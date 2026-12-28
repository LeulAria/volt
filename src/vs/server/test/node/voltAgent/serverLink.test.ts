/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { hostname, tmpdir } from 'os';
import { timeout } from '../../../../base/common/async.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { ChildLedger } from '../../../../platform/voltStdio/node/childLedger.js';
import { LINK_NOT_INSTALLED, linkSettings, linkTicket, ServerLink, validLinkOptions } from '../../../node/voltAgent/serverLink.js';
import { ServerPairing } from '../../../node/voltAgent/serverPairing.js';
import { ServerTunnels } from '../../../node/voltAgent/serverTunnels.js';

const LINK_ID = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
const PEER_ID = '1111111111111111222222222222222233333333333333334444444444444444';
const MAIN_PORT = 41000;
const TUNNEL_PORT = 41001;

/** Stands in for `volt-link serve`: prints the contract's events and writes what it was given to a file. */
const FAKE_SIDECAR = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const note = value => appendFileSync(process.env.FAKE_LINK_LOG, JSON.stringify(value) + '\\n');
const say = event => process.stdout.write(JSON.stringify(event) + '\\n');
note({ argv: process.argv.slice(2) });
process.stderr.write('a log line\\n');
say({ event: 'ready', id: '${LINK_ID}', relay: 'https://relay.example.com/', addrs: ['203.0.113.7:4433'] });
if (process.argv.includes('--gateway')) {
	say({ event: 'gateway', state: 'on', url: 'https://slug.gw.example.com/' });
}
for (const event of JSON.parse(process.env.FAKE_LINK_EVENTS || '[]')) {
	say(event);
}
createInterface({ input: process.stdin }).on('line', line => {
	const command = JSON.parse(line);
	note({ stdin: command });
	if (command.cmd === 'peers') {
		say({ event: 'peers', peers: [{ id: '${PEER_ID}', label: 'Phone', grants: ['volt'], connected: true, path: 'relay', rttMs: 48 }] });
	} else if (command.cmd === 'stop') {
		process.exit(0);
	}
});
`;

suite('Agent server: Volt Link', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let dir: string;
	let log: string;
	let script: string;

	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'volt-link-'));
		log = join(dir, 'fake.log');
		script = join(dir, 'fake-volt-link.mjs');
		await fs.writeFile(script, FAKE_SIDECAR);
	});
	teardown(async () => {
		// The sidecars were told to stop: let them leave before their folder goes.
		await timeout(150);
		await fs.rm(dir, { recursive: true, force: true });
	});

	async function until<T>(read: () => T | undefined | false | Promise<T | undefined | false>, what: string): Promise<T> {
		for (let i = 0; i < 400; i++) {
			const value = await read();
			if (value) {
				return value;
			}
			await timeout(25);
		}
		throw new Error(`timed out waiting for ${what}`);
	}

	async function seen(): Promise<{ argv?: string[]; stdin?: { cmd: string;[key: string]: unknown } }[]> {
		const text = await fs.readFile(log, 'utf8').catch(() => '');
		return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
	}

	const command = (cmd: string) => until(async () => (await seen()).find(entry => entry.stdin?.cmd === cmd)?.stdin, `the ${cmd} command`);

	function env(more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
		return { ...process.env, VOLT_LINK_BIN: script, FAKE_LINK_LOG: log, VOLT_LINK_RELAYS: undefined, VOLT_LINK_GATEWAY: undefined, ...more };
	}

	function tunnels(environment: NodeJS.ProcessEnv, appRoot?: string): ServerTunnels {
		return store.add(new ServerTunnels({
			dir,
			environmentId: () => 'env-1',
			resolveEnv: async () => environment,
			listen: async () => TUNNEL_PORT,
			port: () => MAIN_PORT,
			network: false,
			childLedger: store.add(new ChildLedger(join(dir, 'children.json'))),
			logService: new NullLogService(),
			env: environment,
			appRoot,
		}));
	}

	function sidecar(environment: NodeJS.ProcessEnv, more: { gateway?: string; peersPollMs?: number } = {}) {
		let changes = 0;
		const link = store.add(new ServerLink({
			dir: join(dir, 'link'),
			env: environment,
			relays: [],
			port: async () => TUNNEL_PORT,
			ledger: store.add(new ChildLedger(join(dir, 'children.json'))),
			logService: new NullLogService(),
			changed: () => changes++,
			check: async () => ({ reachable: true }),
			...more,
		}));
		return { link, changes: () => changes };
	}

	test('builds tickets and reads the relays and gateway from the saved settings, else the environment', () => {
		assert.strictEqual(linkTicket('id1', {}), 'voltlink://id1');
		assert.strictEqual(
			linkTicket('id1', { relay: 'https://relay.example.com/', secret: 's_-1', code: 'ABCD2345', name: 'My Mac.local' }),
			'voltlink://id1?relay=https%3A%2F%2Frelay.example.com%2F&secret=s_-1&code=ABCD2345&name=My%20Mac.local');
		const fromEnv = { VOLT_LINK_RELAYS: 'https://a.example.com, https://b.example.com,', VOLT_LINK_GATEWAY: 'voltlink://gw?gw=https%3A%2F%2Fgw.example.com' };
		assert.deepStrictEqual(linkSettings(fromEnv, undefined), { relays: ['https://a.example.com', 'https://b.example.com'], gateway: fromEnv.VOLT_LINK_GATEWAY });
		assert.deepStrictEqual(linkSettings(fromEnv, { relays: ['https://mine.example.com/'], gateway: 'voltlink://other' }), { relays: ['https://mine.example.com/'], gateway: 'voltlink://other' });
		assert.deepStrictEqual(linkSettings({}, {}), { relays: [] });
		assert.deepStrictEqual(validLinkOptions({ relays: ['https://a.example.com'], gateway: 'voltlink://gw?relay=x&gw=y' }), { relays: ['https://a.example.com/'], gateway: 'voltlink://gw?relay=x&gw=y' });
		assert.throws(() => validLinkOptions({ relays: ['--key-file'] }), /relay address/);
		assert.throws(() => validLinkOptions({ gateway: '--trust evil' }), /voltlink:\/\/ ticket/);
	});

	test('maps the sidecar\'s events to the tunnel status', async () => {
		const events = [
			{ event: 'paired', id: PEER_ID, label: 'Phone' },
			{ event: 'peer', id: PEER_ID, label: 'Phone', connected: true, path: 'direct', rttMs: 7 },
		];
		const { link } = sidecar(env({ FAKE_LINK_EVENTS: JSON.stringify(events) }), { gateway: 'voltlink://gw?gw=https%3A%2F%2Fgw.example.com' });
		assert.deepStrictEqual(link.current, { kind: 'link', state: 'starting' });
		void link.start();
		await until(() => link.current.reachable && link.current.link?.peers.length, 'the status');
		assert.deepStrictEqual(link.current, {
			kind: 'link',
			state: 'on',
			url: 'https://slug.gw.example.com',
			reachable: true,
			link: {
				id: LINK_ID,
				relay: 'https://relay.example.com/',
				gatewayUrl: 'https://slug.gw.example.com',
				peers: [{ id: PEER_ID, label: 'Phone', connected: true, path: 'direct', rttMs: 7 }],
			},
		});
	});

	test('is on without a gateway, and asks for peers only while the status is being read', async () => {
		const { link } = sidecar(env(), { peersPollMs: 40 });
		void link.start();
		await until(() => link.current.state === 'on', 'ready');
		assert.deepStrictEqual(link.current, { kind: 'link', state: 'on', link: { id: LINK_ID, relay: 'https://relay.example.com/', peers: [] } });
		await timeout(150);
		assert.strictEqual((await seen()).filter(entry => entry.stdin).length, 0, 'nobody is looking: no commands');
		link.watch();
		await until(() => link.current.link?.peers.length, 'the peers');
		assert.deepStrictEqual(link.current.link?.peers, [{ id: PEER_ID, label: 'Phone', connected: true, path: 'relay', rttMs: 48 }]);
		// Three periods after the last look it stops asking (a hidden test window runs timers once a second).
		await timeout(1300);
		const asked = (await seen()).filter(entry => entry.stdin?.cmd === 'peers').length;
		await timeout(300);
		assert.strictEqual((await seen()).filter(entry => entry.stdin?.cmd === 'peers').length, asked);
		assert.ok(asked >= 1 && asked <= 6, `asked ${asked} times`);
	});

	test('forwards to the tunnel listener, never the main port, and comes back with the server', async () => {
		const first = tunnels(env({ VOLT_LINK_RELAYS: 'https://a.example.com,https://b.example.com' }));
		assert.strictEqual((await first.start('link')).kind, 'link');
		await until(() => first.current('link')?.state === 'on', 'ready');
		const [{ argv }] = await seen();
		assert.deepStrictEqual(argv, ['serve', '--dir', join(dir, 'link'), '--forward', `127.0.0.1:${TUNNEL_PORT}`, '--name', hostname(), '--relay', 'https://a.example.com', '--relay', 'https://b.example.com']);
		assert.ok(!argv!.join(' ').includes(String(MAIN_PORT)));
		assert.strictEqual(first.active, true);
		assert.deepStrictEqual(first.urls(), [], 'no gateway, no web address');
		assert.deepStrictEqual(JSON.parse(await fs.readFile(join(dir, 'tunnels.json'), 'utf8')), { link: { on: true } });

		// Stopping asks it to leave and is remembered.
		await first.stop('link');
		await command('stop');
		assert.strictEqual(first.current('link'), undefined);
		assert.deepStrictEqual(JSON.parse(await fs.readFile(join(dir, 'tunnels.json'), 'utf8')), { link: { on: false } });

		// Settings given with start are saved and win over the environment; a new server resumes with them.
		await first.start('link', { relays: ['https://mine.example.com'] });
		await until(() => first.current('link')?.state === 'on', 'ready again');
		first.dispose();
		await fs.rm(log);
		const second = tunnels(env({ VOLT_LINK_RELAYS: 'https://a.example.com' }));
		await second.resume();
		await until(() => second.current('link')?.state === 'on', 'ready after a restart');
		assert.deepStrictEqual((await seen()).find(entry => entry.argv)?.argv?.slice(7), ['--relay', 'https://mine.example.com/']);
	});

	test('a new pairing code makes an invite, and the ticket carries both', async () => {
		const server = tunnels(env());
		const pairing = store.add(await ServerPairing.load(join(dir, 'pairing'), new NullLogService()));
		const ctx = {
			port: MAIN_PORT, network: false, serverVersion: 'test',
			tunnelUrls: () => [{ via: 'link' as const, url: 'https://slug.gw.example.com' }, { via: 'cloudflare' as const, url: 'https://one.trycloudflare.com' }],
			onCode: (code: string, expiresAt: number) => server.linkInvite(code, expiresAt),
		};
		await server.start('link');
		// A code made while the sidecar is still starting gets its invite once it is ready.
		const early = pairing.createCode(ctx);
		await until(() => server.current('link')?.link?.ticket, 'the first ticket');
		assert.ok(server.current('link')!.link!.ticket!.includes(`&code=${early.code}&`));

		const code = pairing.createCode(ctx);
		assert.deepStrictEqual(code.urls.map(url => url.via), ['link', 'cloudflare', undefined]);
		assert.strictEqual(code.urls[0].url, `https://slug.gw.example.com/pair#code=${code.code}`);
		const invite = await until(async () => (await seen()).filter(entry => entry.stdin?.cmd === 'invite')[1]?.stdin, 'the invite');
		const secret = String(invite.secret);
		assert.match(secret, /^[A-Za-z0-9_-]{43}$/, '32 bytes, base64url');
		assert.deepStrictEqual(invite, { cmd: 'invite', secret, expiresAt: code.expiresAt, grants: ['volt'] });
		assert.strictEqual(
			server.current('link')!.link!.ticket,
			`voltlink://${LINK_ID}?relay=${encodeURIComponent('https://relay.example.com/')}&secret=${secret}&code=${code.code}&name=${encodeURIComponent(hostname())}`);
		// Secrets go over stdin only.
		const argv = (await seen())[0].argv!.join(' ');
		assert.ok(!argv.includes(secret) && !argv.includes(code.code));
	});

	test('the ticket is gone once the invite was used or has run out', async () => {
		const { link } = sidecar(env());
		void link.start();
		await until(() => link.current.state === 'on', 'ready');
		link.invite('ABCD2345', Date.now() + 60);
		assert.ok(link.current.link?.ticket);
		await timeout(80);
		assert.strictEqual(link.current.link?.ticket, undefined);
	});

	test('revoking a device tells the sidecar', async () => {
		const server = tunnels(env());
		assert.strictEqual(server.linkRevoke(PEER_ID), false, 'Volt Link is off');
		await server.start('link');
		await until(() => server.current('link')?.state === 'on', 'ready');
		assert.strictEqual(server.linkRevoke('not an id'), false);
		assert.strictEqual(server.linkRevoke(PEER_ID), true);
		assert.deepStrictEqual(await command('revoke'), { cmd: 'revoke', id: PEER_ID });
	});

	test('says so when the sidecar is not part of this build', async () => {
		const server = tunnels(env({ VOLT_LINK_BIN: undefined }), join(dir, 'no-app'));
		await server.start('link');
		const status = await until(() => server.current('link')?.state === 'error' && server.current('link'), 'the error');
		assert.deepStrictEqual(status, { kind: 'link', state: 'error', error: LINK_NOT_INSTALLED });
		assert.strictEqual(server.active, false);
		assert.deepStrictEqual(await seen(), []);
	});

	test('finds the sidecar in a dev checkout', async () => {
		const appRoot = join(dir, 'app');
		await fs.mkdir(join(appRoot, 'apps', 'volt-link', 'bin'), { recursive: true });
		await fs.copyFile(script, join(appRoot, 'apps', 'volt-link', 'bin', 'volt-link.mjs'));
		const server = tunnels(env({ VOLT_LINK_BIN: undefined }), appRoot);
		await server.start('link');
		await until(() => server.current('link')?.state === 'on', 'ready');
	});
});
