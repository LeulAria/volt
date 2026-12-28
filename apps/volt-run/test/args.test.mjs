/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCli } from '../src/args.mjs';

test('no arguments starts Volt and opens the browser', () => {
	const o = parseCli([]);
	assert.equal(o.command, 'start');
	assert.equal(o.open, true);
	assert.equal(o.detach, false);
	assert.equal(o.port, undefined);
});

test('commands and options', () => {
	assert.equal(parseCli(['status']).command, 'status');
	assert.equal(parseCli(['help']).help, true);
	const o = parseCli(['start', '-p', '9000', '--host', '0.0.0.0', '--no-open', '-d', '--channel', 'beta', '--release', 'v0.0.7-beta.2', '--verbose']);
	assert.deepEqual([o.port, o.host, o.open, o.detach, o.channel, o.release, o.verbose], [9000, '0.0.0.0', false, true, 'beta', '0.0.7-beta.2', true]);
	assert.equal(parseCli(['--release', 'latest']).release, 'latest');
});

test('bad input is refused with a reason', () => {
	assert.throws(() => parseCli(['launch']), /Unknown command "launch"/);
	assert.throws(() => parseCli(['start', 'extra']), /Unexpected argument "extra"/);
	assert.throws(() => parseCli(['--port', '0']), /port number/);
	assert.throws(() => parseCli(['--port', 'abc']), /port number/);
	assert.throws(() => parseCli(['--channel', 'canary']), /stable, beta, nightly/);
	assert.throws(() => parseCli(['--release', 'newest']), /Volt version/);
	assert.throws(() => parseCli(['--host', ' ']), /takes an address/);
	assert.throws(() => parseCli(['--app', '.', '--download']), /--app runs a build/);
	assert.throws(() => parseCli(['--frobnicate']), /Unknown option/);
});

test('tunnels: the kind as an option or after "tunnel", with the SSH server', () => {
	assert.deepEqual(pick(parseCli(['--tunnel', 'cloudflare'])), { command: 'start', action: undefined, target: undefined, tunnel: 'cloudflare', ssh: undefined });
	assert.deepEqual(pick(parseCli(['tunnel'])), { command: 'tunnel', action: 'status', target: undefined, tunnel: undefined, ssh: undefined });
	assert.deepEqual(pick(parseCli(['tunnel', 'cloudflare'])), { command: 'tunnel', action: 'start', target: undefined, tunnel: 'cloudflare', ssh: undefined });
	assert.deepEqual(pick(parseCli(['tunnel', 'stop'])), { command: 'tunnel', action: 'stop', target: undefined, tunnel: undefined, ssh: undefined });
	assert.deepEqual(pick(parseCli(['tunnel', 'stop', 'ssh'])), { command: 'tunnel', action: 'stop', target: 'ssh', tunnel: undefined, ssh: undefined });
	// --ssh alone means an SSH tunnel, on the port Add a Device suggests.
	assert.deepEqual(pick(parseCli(['pair', '--ssh', 'me@box'])), { command: 'pair', action: undefined, target: undefined, tunnel: 'ssh', ssh: { target: 'me@box', remotePort: 8799 } });
	assert.deepEqual(parseCli(['tunnel', 'ssh', '--ssh', 'box:2222', '--ssh-port', '443', '--ssh-url', 'https://volt.example.com/']).ssh, { target: 'box:2222', remotePort: 443, publicUrl: 'https://volt.example.com' });
	assert.throws(() => parseCli(['--tunnel', 'ngrok']), /--tunnel takes cloudflare or ssh/);
	assert.throws(() => parseCli(['tunnel', 'ngrok']), /"tunnel" takes cloudflare or ssh/);
	assert.throws(() => parseCli(['tunnel', 'stop', 'ngrok']), /"tunnel stop" takes/);
	assert.throws(() => parseCli(['status', '--tunnel', 'ssh']), /goes with start, pair or tunnel/);
	assert.throws(() => parseCli(['--tunnel', 'cloudflare', '--ssh', 'box']), /leave it out with a Cloudflare tunnel/);
	assert.throws(() => parseCli(['--ssh-port', '80']), /go with an SSH tunnel/);
	assert.throws(() => parseCli(['--ssh', 'box', '--ssh-port', 'x']), /--ssh-port takes a port number/);
	assert.throws(() => parseCli(['--ssh', 'box', '--ssh-url', 'box']), /--ssh-url takes an http or https address/);
});

test('devices, the log level, and loopback names', () => {
	assert.deepEqual(pick(parseCli(['devices'])), { command: 'devices', action: undefined, target: undefined, tunnel: undefined, ssh: undefined });
	assert.deepEqual(pick(parseCli(['devices', 'remove', 'abcd'])), { command: 'devices', action: 'remove', target: 'abcd', tunnel: undefined, ssh: undefined });
	assert.throws(() => parseCli(['devices', 'remove']), /"devices" takes nothing/);
	assert.throws(() => parseCli(['devices', 'rename', 'x']), /"devices" takes nothing/);
	assert.equal(parseCli(['--log', 'debug']).log, 'debug');
	assert.throws(() => parseCli(['--log', 'loud']), /--log takes trace, debug, info, warn, error, critical, off/);
	// The server and Volt's windows compare the host with 127.0.0.1: other loopback names would restart it as a network server.
	assert.equal(parseCli(['--host', 'localhost']).host, '127.0.0.1');
	assert.equal(parseCli(['--host', '::1']).host, '127.0.0.1');
	assert.equal(parseCli(['--host', '100.64.0.2']).host, '100.64.0.2');
});

function pick(o) {
	return { command: o.command, action: o.action, target: o.target, tunnel: o.tunnel, ssh: o.ssh };
}
