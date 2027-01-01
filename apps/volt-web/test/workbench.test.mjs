/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The computer's workbench in a getvolt.dev tab: the rules the service worker, the host page and
// the socket shim share, and what the desktop's bridge lets through for it (the headers Volt's
// machine proxy sends, nothing more).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { injectShim, machineIdOf, machineRequest, reprefixLocation, workbenchAnswerHeaders, workbenchRequestHeaders, workbenchUrl } from '../src/client/machine.mjs';
import { cleanupRtc } from '../src/peer/bridge.mjs';
import { workbenchHeaders } from '../src/peer/forward.mjs';
import { agentSocket, ready, startWorld } from './p2pSupport.mjs';

after(async () => {
	await new Promise(resolve => setTimeout(resolve, 500));
	cleanupRtc();
});

describe('the workbench\'s addresses', () => {
	test('a machine is `w` and the first 6 hex of sha256(desktop id)', async () => {
		const id = 'AbCdEfGhIjKlMnOpQrStUv';
		assert.equal(await machineIdOf(id), `w${createHash('sha256').update(id).digest('hex').slice(0, 6)}`);
		assert.match(await machineIdOf(id), /^w[0-9a-f]{6}$/);
		assert.equal(workbenchUrl('w0a1b2c'), '/machine/w0a1b2c/code/');
	});

	test('requests under a machine go to the agent server without the prefix', () => {
		assert.deepEqual(machineRequest('/machine/w0a1b2c/code/', '?folder=/x'), { machine: 'w0a1b2c', path: '/code/?folder=/x' });
		assert.deepEqual(machineRequest('/machine/w0a1b2c'), { machine: 'w0a1b2c', path: '/' });
		assert.deepEqual(machineRequest('/machine/w0a1b2c/ws'), { machine: 'w0a1b2c', path: '/ws' });
		for (const path of ['/machine/sw.js', '/machine/ws-shim.js', '/machine/W0A1B2C/code/', '/machine/w0a1b2/code', '/connect']) {
			assert.equal(machineRequest(path), undefined, path);
		}
	});

	test('redirects stay under the machine', () => {
		assert.equal(reprefixLocation('/code/', 'w0a1b2c'), '/machine/w0a1b2c/code/');
		assert.equal(reprefixLocation('/?next=%2Fcode%2F', 'w0a1b2c'), '/machine/w0a1b2c/?next=%2Fcode%2F');
		assert.equal(reprefixLocation('/machine/w0a1b2c/code/', 'w0a1b2c'), '/machine/w0a1b2c/code/');
		assert.equal(reprefixLocation('https://getvolt.dev/code/x', 'w0a1b2c', ['getvolt.dev']), '/machine/w0a1b2c/code/x');
		assert.equal(reprefixLocation('https://accounts.example.com/x', 'w0a1b2c', ['getvolt.dev']), 'https://accounts.example.com/x');
		assert.equal(reprefixLocation('//evil.example/x', 'w0a1b2c'), '//evil.example/x');
	});

	test('the shim goes first in the page\'s head', () => {
		assert.equal(injectShim('<!doctype html><html><head><meta charset="utf-8"><script>x</script></head></html>'), '<!doctype html><html><head><script src="/machine/ws-shim.js"></script><meta charset="utf-8"><script>x</script></head></html>');
		assert.equal(injectShim('<html lang="en"><HEAD data-x="1"></HEAD></html>'), '<html lang="en"><HEAD data-x="1"><script src="/machine/ws-shim.js"></script></HEAD></html>');
		assert.equal(injectShim('<html><body></body></html>'), '<html><head><script src="/machine/ws-shim.js"></script></head><body></body></html>');
	});

	test('requests carry what the machine proxy sends; answers lose cookies and the renewed token', () => {
		const headers = workbenchRequestHeaders({ machine: 'w0a1b2c', host: 'getvolt.dev', token: 'tok' }, [['Accept', 'text/html'], ['Range', 'bytes=0-9'], ['Cookie', 'site=1'], ['X-Volt-Session', 'forged'], ['Origin', 'https://evil.example']]);
		assert.deepEqual(headers, { accept: 'text/html', range: 'bytes=0-9', 'x-forwarded-prefix': '/machine/w0a1b2c/code', 'x-forwarded-host': 'getvolt.dev', 'x-forwarded-proto': 'https', cookie: 'volt-session=tok' });
		assert.deepEqual(workbenchAnswerHeaders([['Set-Cookie', 'a=b'], ['X-Volt-Session', 'new'], ['Location', '/code/'], ['Content-Type', 'text/html'], ['Content-Encoding', 'gzip']], 'w0a1b2c'), [['location', '/machine/w0a1b2c/code/'], ['content-type', 'text/html']]);
	});

	test('the bridge lets the workbench\'s headers through only in their shapes', () => {
		assert.equal(workbenchHeaders({ cookie: 'volt-session=aaaaaaaaaaaaaaaaaaaa' }, 4000), undefined, 'no prefix, no workbench');
		assert.equal(workbenchHeaders({ 'x-forwarded-prefix': '/machine/w0a1b2c/other' }, 4000), undefined);
		assert.deepEqual(workbenchHeaders({ 'x-forwarded-prefix': '/machine/w0a1b2c/code', 'x-forwarded-host': 'getvolt.dev', 'x-forwarded-proto': 'https', cookie: 'a=1; volt-session=aaaaaaaaaaaaaaaaaaaa; b=2' }, 4000), {
			'x-forwarded-prefix': '/machine/w0a1b2c/code', origin: 'http://127.0.0.1:4000', 'x-forwarded-host': 'getvolt.dev', 'x-forwarded-proto': 'https', cookie: 'volt-session=aaaaaaaaaaaaaaaaaaaa',
		});
		assert.deepEqual(workbenchHeaders({ 'x-forwarded-prefix': '/machine/w0a1b2c/code', 'x-forwarded-host': 'evil.example/path', 'x-forwarded-proto': 'gopher', cookie: 'volt-session=short' }, 4000), {
			'x-forwarded-prefix': '/machine/w0a1b2c/code', origin: 'http://127.0.0.1:4000',
		});
	});
});

describe('the workbench over the peer connection', () => {
	let world, phone, link, machine, headers;
	before(async () => {
		world = await startWorld();
		phone = await world.device();
		link = await ready(phone.link((await world.bridge.createPairing()).link));
		machine = await machineIdOf(world.bridge.identity.id);
		headers = (accept = 'text/html') => workbenchRequestHeaders({ machine, host: 'getvolt.dev', token: phone.grant.token }, [['accept', accept]]);
	});
	after(() => world.stop());

	test('the page is served under the machine\'s prefix, signed in by the session cookie', async () => {
		const res = await link.fetch('/code/', { headers: headers() });
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('x-prefix'), `/machine/${machine}`, 'the agent server saw the prefix');
		assert.equal(res.headers.get('x-same-origin'), 'true', 'the Origin matches the Host the bridge set');
		const page = await res.text();
		assert.match(page, new RegExp(`data-ws="/machine/${machine}/ws"`));
		assert.match(page, /data-host="getvolt.dev" data-proto="https"/);
		const seen = world.agent.seen.requests.at(-1).headers;
		assert.equal(seen.cookie, `volt-session=${phone.grant.token}`);
		assert.equal(seen.host, `127.0.0.1:${world.agent.port}`);
	});

	test('without the prefix, no cookie passes: the agent server sends the page to its sign-in', async () => {
		const res = await link.fetch('/code/', { headers: { accept: 'text/html', cookie: `volt-session=${phone.grant.token}`, origin: 'https://getvolt.dev' } });
		assert.equal(res.status, 302);
		assert.equal(res.headers.get('location'), '/?next=%2Fcode%2F');
		const seen = world.agent.seen.requests.at(-1).headers;
		assert.equal(seen.cookie, undefined);
		assert.equal(seen.origin, undefined);
	});

	test('the agent socket under the machine\'s path is signed in by the cookie, as the page\'s', async () => {
		const socket = await agentSocketWith(link, 'volt-session-cookie', headers());
		assert.deepEqual(await socket.call('whoami'), { role: 'device', deviceId: phone.grant.deviceId });
		socket.socket.close();
		const upgrade = world.agent.seen.upgrades.at(-1);
		assert.equal(upgrade.origin, `http://127.0.0.1:${world.agent.port}`);
		assert.equal(upgrade['x-forwarded-prefix'], `/machine/${machine}/code`);
		await assert.rejects(agentSocket(link, 'volt-session-cookie'), { code: 4401 }, 'without the cookie it is nobody');
	});

	test('a renewed session cookie reaches the page as a header, never as a cookie', async () => {
		const res = await link.fetch('/code/?renew=1', { headers: headers() });
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('set-cookie'), null);
		const renewed = res.headers.get('x-volt-session');
		assert.match(renewed, /^[A-Za-z0-9_-]{43}$/);
		await res.arrayBuffer();
		phone.grant = { ...phone.grant, token: renewed };
		assert.equal((await link.fetch('/code/', { headers: headers() })).status, 200, 'the new token signs the page in');
	});

	test('redirects come back as they are, for the page to re-prefix', async () => {
		const res = await link.fetch('/code/redirect', { headers: headers() });
		assert.equal(res.status, 302);
		assert.equal(reprefixLocation(res.headers.get('location'), machine), `/machine/${machine}/code/`);
	});
});

/** `agentSocket` with upgrade headers. */
async function agentSocketWith(link, token, headers) {
	const original = link.socket.bind(link);
	link.socket = (path, protocols) => original(path, protocols, headers);
	try {
		return await agentSocket(link, token);
	} finally {
		link.socket = original;
	}
}
