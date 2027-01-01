/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IVoltSiteAccountState, voltSiteUrl } from '../../common/voltSiteAccount.js';
import { bridgeStateOf, cliError, IVoltPeerChild, parseJsonOutput, parseServeEvent, toAccount, toPairing, toStatus, VoltSiteAccountService } from '../../node/voltSiteAccountService.js';

/** A `volt-peer` that prints what the test says and exits when told (or when killed). */
class FakeChild extends EventEmitter implements IVoltPeerChild {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly killed: (NodeJS.Signals | undefined)[] = [];
	private done = false;

	constructor(readonly args: readonly string[]) {
		super();
	}

	print(text: string): void {
		this.stdout.write(text);
	}

	exit(code: number | null, stderr = ''): void {
		if (this.done) {
			return;
		}
		this.done = true;
		if (stderr) {
			this.stderr.write(stderr);
		}
		setTimeout(() => {
			this.stdout.end();
			this.stderr.end();
			// After the streams have flushed their data.
			setTimeout(() => this.emit('exit', code, null), 0);
		}, 0);
	}

	kill(signal?: NodeJS.Signals): boolean {
		this.killed.push(signal);
		this.exit(null);
		return true;
	}
}

type Script = (child: FakeChild) => void;

function reply(stdout: string, code = 0, stderr = ''): Script {
	return child => setTimeout(() => {
		child.print(stdout);
		child.exit(code, stderr);
	}, 0);
}

function tick(ms = 5): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

async function until(condition: () => boolean, what: string): Promise<void> {
	for (let i = 0; i < 200; i++) {
		if (condition()) {
			return;
		}
		await tick(2);
	}
	assert.fail(`timed out waiting for ${what}`);
}

const ACCOUNT = { url: 'https://getvolt.dev/p2p', email: 'ada@example.com', name: 'Ada', image: 'https://lh3.googleusercontent.com/a/x=s96-c' };

suite('Volt site account (volt-peer)', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let children: FakeChild[];
	let scripts: Map<string, Script>;
	let agentServerOn: boolean;

	/** `null`: a build without the CLI. */
	function create(scriptPath: string | null = '/app/apps/volt-web/bin/volt-peer.mjs', exists = true): VoltSiteAccountService {
		return disposables.add(new VoltSiteAccountService({
			scriptPath: scriptPath ?? undefined,
			exists: async () => exists,
			stateDir: '/u/agentServer/peer',
			userDataDir: '/u',
			siteUrl: () => 'https://getvolt.dev',
			spawn: args => {
				const child = new FakeChild(args);
				children.push(child);
				scripts.get(args[0])?.(child);
				return child;
			},
			ensureAgentServer: async () => agentServerOn,
			log: { info: () => { }, warn: () => { } },
			restartDelay: () => 1,
		}));
	}

	const serves = () => children.filter(child => child.args[0] === 'serve');

	setup(() => {
		children = [];
		scripts = new Map();
		agentServerOn = true;
	});

	test('parsing: the last JSON line wins; malformed entries are dropped', () => {
		assert.deepStrictEqual(parseJsonOutput('Sign in with Google in your browser.\n{"a":1}\n'), { a: 1 });
		assert.deepStrictEqual(parseJsonOutput('{"a":1}\n{"b":2}'), { b: 2 });
		assert.strictEqual(parseJsonOutput('no json here\n{broken'), undefined);
		assert.strictEqual(toAccount({ name: 'x' }), undefined);
		assert.deepStrictEqual(toAccount({ email: 'a@b.c', name: '', image: 7 }, 'https://s/p2p'), { email: 'a@b.c', url: 'https://s/p2p' });
		const status = toStatus({
			account: ACCOUNT, deviceId: 'd1', signaling: 'online',
			sessions: [{ sid: 's1', deviceId: 'p1', name: 'iPhone', phase: 'ready', relayed: true, extra: 1 }, { sid: 's2' }, 'junk'],
			devices: [{ id: 'p1', name: 'iPhone', kind: 'browser', pairedAt: 1, lastSeenAt: 2, revoked: false }, { id: 'p2', revoked: true }, { name: 'no id' }],
		});
		assert.deepStrictEqual(status.account, ACCOUNT);
		assert.deepStrictEqual(status.sessions, [{ sid: 's1', deviceId: 'p1', name: 'iPhone', phase: 'ready', relayed: true }]);
		assert.deepStrictEqual(status.devices, [
			{ id: 'p1', name: 'iPhone', kind: 'browser', pairedAt: 1, lastSeenAt: 2, revoked: false },
			{ id: 'p2', name: 'p2', revoked: true },
		]);
		assert.deepStrictEqual(toStatus('nope'), { account: undefined, sessions: [], devices: [] });
		assert.deepStrictEqual(toPairing({ pairId: 'x', expiresAt: 10, link: 'https://getvolt.dev/connect#v=1' }), { pairId: 'x', expiresAt: 10, link: 'https://getvolt.dev/connect#v=1' });
		assert.strictEqual(toPairing({ expiresAt: 10, link: 'javascript:alert(1)' }), undefined);
		assert.strictEqual(toPairing({ link: 'https://x' }), undefined);
	});

	test('parsing: serve events, signaling states, errors and the site setting', () => {
		assert.deepStrictEqual(parseServeEvent('{"event":"signal-state","at":1,"value":"online"}'), { event: 'signal-state', value: 'online' });
		assert.deepStrictEqual(parseServeEvent('{"event":"pairing-claimed","pairId":"p","deviceId":"d","name":"Pixel"}'), { event: 'pairing-claimed', deviceId: 'd', name: 'Pixel' });
		assert.deepStrictEqual(parseServeEvent('{"event":"session-closed","deviceId":"d","code":"bye"}'), { event: 'session-closed', deviceId: 'd' });
		assert.strictEqual(parseServeEvent('[volt-peer] a log line'), undefined);
		assert.strictEqual(parseServeEvent('{"event":"other"}'), undefined);
		assert.strictEqual(bridgeStateOf('online'), 'online');
		assert.strictEqual(bridgeStateOf('connecting'), 'connecting');
		assert.strictEqual(bridgeStateOf('waiting'), 'offline');
		assert.strictEqual(bridgeStateOf('signed-out'), 'signedOut');
		assert.strictEqual(cliError('volt-peer: not signed in.\n', 1), 'not signed in.');
		assert.strictEqual(cliError('', 7), 'volt-peer stopped (exit code 7).');
		assert.strictEqual(voltSiteUrl('http://localhost:3000/'), 'http://localhost:3000');
		assert.strictEqual(voltSiteUrl(''), 'https://getvolt.dev');
		assert.strictEqual(voltSiteUrl('ftp://x'), 'https://getvolt.dev');
	});

	test('without the CLI: unavailable, and signing in says why', async () => {
		const service = create(null);
		await service.initialize();
		assert.strictEqual(service.getState().available, false);
		assert.throws(() => service.signIn(), /not in this build/);
		assert.strictEqual(children.length, 0);

		// A release build: the path is known, the file is not there.
		const release = create('/Applications/Volt.app/apps/volt-web/bin/volt-peer.mjs', false);
		assert.strictEqual(release.getState().available, true);
		await release.initialize();
		assert.strictEqual(release.getState().available, false);
		assert.throws(() => release.signIn(), /not in this build/);
		assert.strictEqual(children.length, 0);
	});

	test('startup: a saved account starts the bridge with the right arguments', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: ACCOUNT })));
		const service = create();
		await service.initialize();
		assert.deepStrictEqual(children[0].args, ['whoami', '--state', '/u/agentServer/peer', '--json']);
		assert.deepStrictEqual(service.getState().account, ACCOUNT);
		await until(() => serves().length === 1, 'serve');
		assert.deepStrictEqual(serves()[0].args, ['serve', '--user-data-dir', '/u', '--state', '/u/agentServer/peer', '--json']);
		assert.strictEqual(service.getState().bridge, 'connecting');
		serves()[0].print('{"event":"signal-state","at":1,"value":"online"}\n');
		await until(() => service.getState().bridge === 'online', 'online');
		await service.shutdown();
		assert.deepStrictEqual(serves()[0].killed, ['SIGTERM']);
	});

	test('startup: signed out (whoami null) starts nothing', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: null })));
		const service = create();
		await service.initialize();
		assert.strictEqual(service.getState().account, undefined);
		assert.strictEqual(serves().length, 0);
	});

	test('sign in: login with the control plane base, then the bridge; the agent server off asks for it', async () => {
		agentServerOn = false;
		scripts.set('login', reply('Sign in with Google in your browser.\n' + JSON.stringify({ user: { id: 'u1', email: 'ada@example.com', name: 'Ada', image: ACCOUNT.image }, expiresAt: 9 })));
		const service = create();
		const states: IVoltSiteAccountState[] = [];
		disposables.add(service.onDidChangeState(state => states.push(state)));
		const account = await service.signIn();
		assert.deepStrictEqual(children[0].args, ['login', '--url', 'https://getvolt.dev/p2p', '--state', '/u/agentServer/peer', '--json']);
		assert.deepStrictEqual(account, ACCOUNT);
		assert.strictEqual(states[0].signingIn, true);
		await until(() => service.getState().bridge === 'needsServer', 'needsServer');
		assert.strictEqual(serves().length, 0);
		agentServerOn = true;
		await service.startBridge();
		assert.strictEqual(serves().length, 1);
		await service.shutdown();
	});

	test('sign in: a failure carries the CLI\'s words; cancel kills it and rejects as cancelled', async () => {
		scripts.set('login', reply('', 1, 'volt-peer: the sign-in was not finished within 5 minutes.\n'));
		const service = create();
		await assert.rejects(service.signIn(), /not finished within 5 minutes/);
		assert.strictEqual(service.getState().signingIn, false);

		scripts.delete('login');
		const pending = service.signIn();
		assert.strictEqual(service.signIn(), pending, 'one sign-in at a time');
		await service.cancelSignIn();
		await assert.rejects(pending, err => isCancellationError(err));
		assert.deepStrictEqual(children[1].killed, ['SIGTERM']);
		assert.strictEqual(service.getState().account, undefined);
	});

	test('bridge: restarts after a failure, and exit code 3 clears the account', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: ACCOUNT })));
		const service = create();
		await service.initialize();
		await until(() => serves().length === 1, 'first serve');
		const states: IVoltSiteAccountState[] = [];
		disposables.add(service.onDidChangeState(state => states.push(state)));
		serves()[0].exit(1, 'volt-peer: something broke\n');
		await until(() => serves().length === 2, 'restart');
		assert.deepStrictEqual(states.map(state => [state.bridge, state.bridgeError]), [['offline', 'something broke'], ['connecting', undefined]]);
		serves()[1].exit(3);
		await until(() => service.getState().account === undefined, 'signed out');
		assert.strictEqual(service.getState().bridge, 'off');
		await tick(10);
		assert.strictEqual(serves().length, 2, 'no restart after the site signed out');
	});

	test('bridge: a clean exit Volt did not ask for (a signal, a crash handler) restarts it too', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: ACCOUNT })));
		const service = create();
		await service.initialize();
		await until(() => serves().length === 1, 'first serve');
		serves()[0].exit(0);
		await until(() => serves().length === 2, 'restart after exit 0');
		assert.ok(service.getState().account, 'still signed in');
		await service.shutdown();
	});

	test('sign out: stops the bridge, then logout', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: ACCOUNT })));
		scripts.set('logout', reply('Signed out.\n'));
		const service = create();
		await service.initialize();
		await until(() => serves().length === 1, 'serve');
		await service.signOut();
		assert.deepStrictEqual(serves()[0].killed, ['SIGTERM']);
		assert.deepStrictEqual(children.at(-1)!.args, ['logout', '--state', '/u/agentServer/peer']);
		assert.strictEqual(service.getState().account, undefined);
		assert.strictEqual(service.getState().bridge, 'off');
		await tick(10);
		assert.strictEqual(serves().length, 1, 'stopping on purpose does not restart');
	});

	test('asking the bridge: pair, status, revoke; events from serve', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: ACCOUNT })));
		scripts.set('pair', reply(JSON.stringify({ pairId: 'p', expiresAt: 123, link: 'https://getvolt.dev/connect#v=1&d=x' })));
		scripts.set('status', reply(JSON.stringify({ account: null, deviceId: 'me', signaling: 'online', sessions: [], devices: [{ id: 'p1', name: 'Pixel', revoked: false }] })));
		scripts.set('revoke', reply('Removed.\n'));
		const service = create();
		await service.initialize();
		await until(() => serves().length === 1, 'serve');

		assert.deepStrictEqual(await service.createPairing(), { pairId: 'p', expiresAt: 123, link: 'https://getvolt.dev/connect#v=1&d=x' });
		assert.deepStrictEqual(children.at(-1)!.args, ['pair', '--json', '--state', '/u/agentServer/peer']);

		const status = await service.status();
		assert.deepStrictEqual(status.account, ACCOUNT, 'the known account fills in');
		assert.deepStrictEqual(status.devices.map(device => device.id), ['p1']);

		const events: string[] = [];
		disposables.add(service.onDidChangeDevices(e => events.push(`${e.kind}:${e.name ?? e.deviceId ?? ''}`)));
		await service.revoke('p1');
		assert.deepStrictEqual(children.at(-1)!.args, ['revoke', 'p1', '--state', '/u/agentServer/peer']);
		await assert.rejects(service.revoke('--state /etc'), /not a device id/);

		serves()[0].print('{"event":"pairing-claimed","pairId":"p","deviceId":"p2","name":"Pixel"}\n{"event":"session","session":{"sid":"abcdefgh","deviceId":"p2","name":"Pixel"}}\n');
		await until(() => events.length === 3, 'events');
		assert.deepStrictEqual(events, ['session-closed:p1', 'pairing-claimed:Pixel', 'session:Pixel']);

		scripts.set('revoke', reply('', 1, 'volt-peer: No trusted device has that id.\n'));
		await assert.rejects(service.revoke('p9'), /No trusted device/);
		await service.shutdown();
	});

	test('status without a running bridge: the account and empty lists, no CLI call', async () => {
		scripts.set('whoami', reply(JSON.stringify({ account: null })));
		const service = create();
		await service.initialize();
		const before = children.length;
		assert.deepStrictEqual(await service.status(), { account: undefined, sessions: [], devices: [] });
		assert.strictEqual(children.length, before);
	});
});
