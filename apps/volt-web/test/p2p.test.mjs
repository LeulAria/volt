/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { RTCPeerConnection } from 'node-datachannel/polyfill';
import { cleanupRtc } from '../src/peer/bridge.mjs';
import { PEER_CHANNEL_LABEL } from '../src/shared/handshake.mjs';
import { agentSocket, ready, startWorld, waitFor } from './p2pSupport.mjs';

const auth = device => ({ authorization: `Bearer ${device.grant.token}` });

// libdatachannel's threads are freed once every connection has closed, so the process can exit.
after(async () => {
	await new Promise(resolve => setTimeout(resolve, 500));
	cleanupRtc();
});

describe('pairing and the direct connection', () => {
	let world, phone, link;
	before(async () => { world = await startWorld(); });
	after(() => world.stop());

	test('a device that scans the QR code connects directly and gets its own Volt device token', async () => {
		const pairing = await world.bridge.createPairing();
		assert.match(pairing.link, new RegExp(`^${world.url}/pair#v=1&d=${world.bridge.identity.id}&k=[A-Za-z0-9_-]{87}&p=${pairing.pairId}&s=[A-Za-z0-9_-]{43}&n=`));
		phone = await world.device();
		assert.equal((await phone.claim(pairing.link)).status, 200);
		link = await ready(phone.link(pairing.link));
		assert.equal(link.desktopName, 'Ada\'s Mac');
		assert.match(phone.grant.token, /^[A-Za-z0-9_-]{43}$/);
		assert.equal(phone.grant.environmentId, 'env-test');
		const session = world.bridge.status().sessions[0];
		assert.equal(session.phase, 'ready');
		assert.equal(session.relayed, false, 'no relay was configured: the path is direct');
		assert.ok(['host', 'prflx'].includes(session.remote.type), session.remote.type);
		assert.deepEqual(world.state.devices().map(d => [d.name, d.kind, !!d.agentDeviceId]), [['Ada\'s phone', 'phone', true]]);
		assert.deepEqual(world.agent.devices().map(d => d.label), ['Ada\'s phone'], 'the device shows in Volt\'s own Devices list');
	});

	test('the pairing secret never reaches the control plane', () => {
		const rows = JSON.stringify(world.plane.store.db.prepare('SELECT * FROM pairings').all()) + JSON.stringify(world.plane.store.db.prepare('SELECT * FROM audit').all());
		assert.ok(!rows.includes(phone.grant.token), 'nor does the Volt device token');
		for (const [, ticket] of world.bridge.tickets) {
			assert.ok(!rows.includes(Buffer.from(ticket.secret).toString('base64url')));
		}
		assert.equal(world.bridge.tickets.size, 0, 'the ticket is gone once used');
	});

	test('requests reach Volt on the computer, with only the headers a device may set', async () => {
		const res = await link.fetch('/api/echo?x=1', { headers: { ...auth(phone), accept: 'application/json', cookie: 'a=b', origin: 'https://evil.example', host: 'evil.example', 'x-forwarded-for': '1.2.3.4', 'x-volt-client': 'web' } });
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.path, '/api/echo?x=1');
		assert.equal(body.headers.host, `127.0.0.1:${world.agent.port}`);
		assert.equal(body.headers['cf-connecting-ip'], `peer-${phone.identity.id}`);
		assert.equal(body.headers['x-volt-client'], 'web');
		for (const stripped of ['cookie', 'origin', 'x-forwarded-for']) {
			assert.equal(body.headers[stripped], undefined, stripped);
		}
	});

	test('answers pass through without cookies, and a request without the token is refused by Volt itself', async () => {
		const res = await link.fetch('/api/echo');
		assert.equal(res.status, 401);
		assert.equal(res.headers.get('set-cookie'), null);
		assert.equal(res.headers.get('x-custom'), 'kept');
		assert.equal((await res.json()).error, 'unauthorized');
	});

	test('a device chooses a path and nothing else: no other host, no odd method', async () => {
		for (const path of ['//evil.example/x', 'http://evil.example/', 'api/echo', '/a b', '/a\r\nHost: x']) {
			await assert.rejects(link.fetch(path, { headers: auth(phone) }), { code: 'bad_request' }, path);
		}
		await assert.rejects(link.fetch('/api/echo', { method: 'TRACE', headers: auth(phone) }), { code: 'bad_request' });
	});

	test('a Volt socket runs over the connection as the paired device, not as the owner', async () => {
		const agent = await agentSocket(link, phone.grant.token);
		assert.deepEqual(await agent.call('whoami'), { role: 'device', deviceId: phone.grant.deviceId });
		assert.deepEqual(await agent.call('echo', 'héllo', { n: 1 }), ['héllo', { n: 1 }]);
		assert.equal((await agent.call('big', 300_000)).length, 300_000, 'a message larger than one frame arrives whole');
		await assert.rejects(agent.call('connect.listener'), /owner only/);
		agent.socket.close();
		assert.equal((await agent.closed).code, 1000);
		await assert.rejects(agentSocket(link, 'not-a-token'), { code: 4401 });
	});

	test('8 MiB down and 4 MiB up arrive intact', async () => {
		const down = await link.fetch(`/api/bytes?n=${8 << 20}`, { headers: auth(phone) });
		const bytes = new Uint8Array(await down.arrayBuffer());
		assert.equal(bytes.length, 8 << 20);
		const expected = Buffer.alloc(8 << 20);
		for (let i = 0; i < expected.length; i++) {
			expected[i] = (i * 31 + 7) & 0xff;
		}
		assert.equal(createHash('sha256').update(bytes).digest('hex'), createHash('sha256').update(expected).digest('hex'));
		const payload = expected.subarray(0, 4 << 20);
		const up = await link.fetch('/api/echo', { method: 'POST', headers: { ...auth(phone), 'content-type': 'application/octet-stream' }, body: payload });
		assert.equal(up.headers.get('x-bytes'), String(4 << 20));
		assert.equal(up.headers.get('x-sha256'), createHash('sha256').update(payload).digest('hex'));
		await up.arrayBuffer();
	});

	test('a small request is not held behind a large download', async () => {
		const big = link.fetch(`/api/bytes?n=${24 << 20}`, { headers: auth(phone) }).then(res => res.arrayBuffer());
		await new Promise(resolve => setTimeout(resolve, 30));
		const started = performance.now();
		const small = await link.fetch('/api/echo', { headers: auth(phone) });
		const took = performance.now() - started;
		assert.equal(small.status, 200);
		await small.arrayBuffer();
		assert.equal((await big).byteLength, 24 << 20);
		assert.ok(took < 1000, `the small request took ${Math.round(took)} ms`);
	});

	test('a reader that stops reading stalls only its own stream, and the desktop does not buffer the file', async () => {
		const stalled = await link.fetch(`/api/bytes?n=${64 << 20}`, { headers: auth(phone) });
		const reader = stalled.body.getReader();
		await reader.read();
		await new Promise(resolve => setTimeout(resolve, 400));
		const session = [...world.bridge.sessions.values()][0];
		const queued = [...session.mux.streams.values()].reduce((sum, stream) => sum + stream.queuedBytes, 0);
		assert.ok(queued <= 2 << 20, `the desktop holds ${queued} bytes for the stalled stream`);
		assert.equal((await link.fetch('/api/echo', { headers: auth(phone) })).status, 200, 'other streams still flow');
		await reader.cancel();
		await waitFor(() => session.mux.streams.size === 0, 'the cancelled stream to be released');
	});

	test('once connected, nothing more goes through the control plane, and the session outlives it', async () => {
		const before = world.plane.hub.snapshot();
		for (let i = 0; i < 20; i++) {
			await (await link.fetch(`/api/bytes?n=${256 << 10}`, { headers: auth(phone) })).arrayBuffer();
		}
		const afterTransfers = world.plane.hub.snapshot();
		assert.equal(afterTransfers.relayedMessages, before.relayedMessages, 'no signaling message while 5 MiB moved');
		assert.equal(afterTransfers.relayedBytes, before.relayedBytes);
		// The control plane goes away entirely: the two devices keep talking.
		world.plane.hub.sockets.forEach(peer => peer.ws.terminate());
		world.plane.server.closeAllConnections();
		await new Promise(resolve => world.plane.server.close(resolve));
		await waitFor(() => world.bridge.signalState !== 'online', 'the bridge to notice the control plane is gone');
		const res = await link.fetch('/api/echo', { method: 'POST', headers: auth(phone), body: 'still here' });
		assert.equal(await res.text(), 'still here');
		const agent = await agentSocket(link, phone.grant.token);
		assert.deepEqual(await agent.call('echo', 'direct'), ['direct']);
		agent.socket.close();
		assert.equal(link.state, 'ready');
		await new Promise((resolve, reject) => world.plane.server.listen(world.plane.port, '127.0.0.1', resolve).once('error', reject));
		await waitFor(() => world.bridge.signalState === 'online' && phone.signal.state === 'online', 'signaling to come back', 40_000);
	});

	test('a dropped connection comes back by itself, without pairing again', async () => {
		const first = [...world.bridge.sessions.values()][0];
		// The link reconnects at once: what it went through is kept, so the drop is seen however soon it is over.
		const states = [];
		const off = link.onState(state => states.push(state));
		first.close('test', 'dropped for the test');
		await waitFor(() => states.includes('waiting'), 'the link to notice the drop');
		off();
		// A socket opened while the link is down waits for it rather than failing.
		const during = link.socket('/ws');
		const opened = new Promise((resolve, reject) => { during.onopen = resolve; during.onclose = event => reject(new Error(`closed ${event.code}`)); });
		await waitFor(() => link.state === 'ready' && link.connects === 2, 'the link to reconnect');
		await opened;
		during.close();
		assert.equal(world.state.devices().length, 1, 'still one trusted device');
		assert.equal((await link.fetch('/api/echo', { headers: auth(phone) })).status, 200, 'the same Volt token still works');
		const events = world.state.auditTail().map(entry => entry.event);
		assert.ok(events.includes('device.paired') && events.includes('session.opened') && events.includes('session.closed') && events.includes('device.token_issued'));
	});

	test('a second device cannot reuse the QR code, even with the secret', async () => {
		const pairing = await world.bridge.createPairing();
		const tablet = await world.device('Ada\'s tablet');
		await ready(tablet.link(pairing.link));
		const thief = await world.device('Copied QR');
		await assert.rejects(ready(thief.link(pairing.link)), { code: 'not_paired' });
		assert.equal(world.state.device(thief.identity.id), undefined);
		assert.equal(world.state.devices().length, 2);
	});

	test('a device nobody paired is refused, and so is a wrong secret; guessing is cut off', async () => {
		const stranger = await world.device('Stranger');
		await assert.rejects(ready(stranger.link()), { code: 'not_paired' });
		const pairing = await world.bridge.createPairing();
		const wrong = Buffer.alloc(32, 7).toString('base64url');
		await assert.rejects(ready(stranger.link(pairing.link, { secret: wrong })), { code: 'not_paired' });
		assert.equal(world.bridge.tickets.size, 1, 'a wrong guess does not spend the real code');
		for (let i = 0; i < 3; i++) {
			await assert.rejects(ready(stranger.link(pairing.link, { secret: wrong })), { code: 'not_paired' });
		}
		await assert.rejects(ready(stranger.link(pairing.link)), { code: 'rate_limited' }, 'after five failures the device is not answered, right secret or not');
		const refused = world.state.auditTail().filter(entry => entry.event === 'pairing.refused');
		assert.ok(refused.length >= 5);
	});

	test('a code that ran out is refused', async () => {
		const pairing = await world.bridge.createPairing();
		world.bridge.tickets.get(pairing.pairId).expiresAt = Date.now() - 1;
		const late = await world.device('Late');
		await assert.rejects(ready(late.link(pairing.link)), { code: 'not_paired' });
	});

	test('a device of another account cannot even send an offer', async () => {
		const pairing = await world.bridge.createPairing();
		const mallory = await world.device('Mallory', 'mallory@example.com');
		assert.equal((await mallory.claim(pairing.link)).body.error, 'unknown_pairing');
		const attempt = mallory.link(pairing.link);
		await assert.rejects(ready(attempt), { code: 'offline' });
		attempt.close();
		assert.equal(world.bridge.tickets.has(pairing.pairId), true, 'the code was not spent');
	});

	test('a device that claims another device\'s key is refused', async () => {
		const impostor = await world.device('Impostor');
		const stolen = { ...impostor.identity, id: phone.identity.id, publicKey: phone.identity.publicKey };
		const forged = impostor.link(undefined, { link: { identity: stolen } });
		// The control plane authenticated the impostor's own id for this offer; the hello names another.
		await assert.rejects(ready(forged), err => ['handshake', 'bad_handshake', 'disconnected', 'timeout'].includes(err.code));
		assert.equal(world.bridge.status().sessions.filter(s => s.phase === 'ready').length >= 1, true);
	});

	test('removing a device ends its session at once and keeps it out', async () => {
		assert.equal(await world.bridge.revoke(phone.identity.id), true);
		await waitFor(() => link.state !== 'ready', 'the session to close');
		await waitFor(() => link.state === 'failed', 'the reconnect to be refused for good', 20_000);
		assert.equal(link.error.code, 'revoked');
		// The refused session closes a moment after its refusal reached the device.
		await waitFor(() => ![...world.bridge.sessions.values()].some(session => session.deviceId === phone.identity.id), 'the refused session to close');
		assert.equal(world.agent.devices().some(d => d.id === phone.grant.deviceId), false, 'its Volt device token is revoked too');
		const again = phone.link();
		await assert.rejects(ready(again), { code: 'revoked' });
	});
});

describe('a device removed in Volt\'s own Devices list', () => {
	let world;
	before(async () => { world = await startWorld(); });
	after(() => world.stop());

	test('loses its peer session within moments and cannot come back', async () => {
		const phone = await world.device();
		const link = await ready(phone.link((await world.bridge.createPairing()).link));
		const agent = await agentSocket(link, phone.grant.token);
		assert.equal(world.agent.removeDevice(phone.grant.deviceId), true);
		assert.equal((await agent.closed).code, 4401);
		await waitFor(() => !!world.state.device(phone.identity.id).revokedAt, 'the bridge to drop its trust');
		await waitFor(() => link.state === 'failed', 'the link to be refused', 20_000);
		assert.equal(link.error.code, 'revoked');
	});

	test('a removal while the device was away is noticed when it returns', async () => {
		const tablet = await world.device('Tablet');
		const link = await ready(tablet.link((await world.bridge.createPairing()).link));
		link.close();
		await waitFor(() => world.bridge.sessions.size === 0, 'the session to end');
		world.agent.removeDevice(tablet.grant.deviceId);
		await assert.rejects(ready(tablet.link()), { code: 'revoked' });
	});

	test('the account removing a device removes it from the computer too', async () => {
		const laptop = await world.device('Laptop');
		const link = await ready(laptop.link((await world.bridge.createPairing()).link));
		assert.equal((await world.owner.delete(`/api/devices/${laptop.identity.id}`)).status, 200);
		await waitFor(() => !!world.state.device(laptop.identity.id).revokedAt, 'the bridge to hear of it');
		await waitFor(() => link.state !== 'ready', 'the session to close');
		assert.equal(world.agent.devices().some(d => d.id === laptop.grant.deviceId), false);
	});
});

describe('someone in the middle of signaling', () => {
	let world;
	before(async () => { world = await startWorld(); });
	after(() => world.stop());

	test('is detected by the device before it sends anything, and gets nothing from the computer', async () => {
		const phone = await world.device();
		const pairing = await world.bridge.createPairing();
		const { bridge } = world;

		// The attacker controls signaling: it answers the device's offer itself, and makes its own
		// offer to the computer in the device's name. It then passes every channel message along.
		const toClient = new RTCPeerConnection({ iceServers: [] });
		const toDesktop = new RTCPeerConnection({ iceServers: [] });
		const upstream = toDesktop.createDataChannel(PEER_CHANNEL_LABEL, { ordered: true });
		const seenByAttacker = [];
		let downstream;
		const backlog = [];
		toClient.ondatachannel = event => {
			downstream = event.channel;
			downstream.onmessage = message => {
				seenByAttacker.push(['device', message.data]);
				if (upstream.readyState === 'open') { upstream.send(message.data); } else { backlog.push(message.data); }
			};
		};
		upstream.onopen = () => backlog.splice(0).forEach(data => upstream.send(data));
		upstream.onmessage = message => {
			seenByAttacker.push(['desktop', message.data]);
			downstream?.send(message.data);
		};

		const realSend = bridge.sendSignal.bind(bridge);
		const attackerSid = 'attacker-session-1';
		bridge.sendSignal = (to, sid, data) => {
			if (sid !== attackerSid) {
				return realSend(to, sid, data);
			}
			if (data.type === 'answer') {
				void toDesktop.setRemoteDescription({ type: 'answer', sdp: data.sdp });
			} else if (data.type === 'candidate') {
				void toDesktop.addIceCandidate({ candidate: data.candidate, sdpMid: data.mid }).catch(() => undefined);
			}
		};
		toDesktop.onicecandidate = event => event.candidate && bridge.onPeerSignal(phone.identity.id, attackerSid, { type: 'candidate', candidate: event.candidate.candidate, mid: event.candidate.sdpMid });

		const hijacked = Object.create(phone.signal);
		hijacked.handlers = new Map();
		hijacked.send = (_to, sid, data) => {
			if (data.type === 'offer') {
				void (async () => {
					await toClient.setRemoteDescription({ type: 'offer', sdp: data.sdp });
					const answer = await toClient.createAnswer();
					await toClient.setLocalDescription(answer);
					hijacked.handlers.get(sid)?.({ type: 'answer', sdp: toClient.localDescription.sdp });
					const offer = await toDesktop.createOffer();
					await toDesktop.setLocalDescription(offer);
					await bridge.onPeerSignal(phone.identity.id, attackerSid, { type: 'offer', sdp: toDesktop.localDescription.sdp });
				})();
				toClient.onicecandidate = event => event.candidate && hijacked.handlers.get(sid)?.({ type: 'candidate', candidate: event.candidate.candidate, mid: event.candidate.sdpMid });
			} else if (data.type === 'candidate') {
				void toClient.addIceCandidate({ candidate: data.candidate, sdpMid: data.mid }).catch(() => undefined);
			}
			return true;
		};

		const link = phone.link(pairing.link, { link: { signal: hijacked } });
		await assert.rejects(ready(link), { code: 'untrusted' });
		assert.match(link.error.message, /could not be verified/);
		await waitFor(() => !bridge.sessions.has(attackerSid) || bridge.sessions.get(attackerSid).phase !== 'ready', 'the computer to give up on the attacker');
		assert.notEqual(bridge.sessions.get(attackerSid)?.phase, 'ready');
		assert.equal(world.state.device(phone.identity.id), undefined, 'nothing was paired');
		assert.equal(bridge.tickets.has(pairing.pairId), true, 'the code is still unused');
		assert.equal(phone.grant, undefined, 'no token was handed out');
		const kinds = seenByAttacker.map(([from, data]) => `${from}:${JSON.parse(data).t}`);
		assert.deepEqual(kinds, ['device:hello', 'desktop:challenge'], 'the attacker saw a hello and a challenge: public keys and nonces, nothing secret');
		assert.ok(!JSON.stringify(seenByAttacker).includes(new URL(pairing.link).hash.match(/s=([^&]+)/)[1]), 'the pairing secret did not cross the wire');
		bridge.sendSignal = realSend;
		toClient.close();
		toDesktop.close();

		// With signaling left alone, the same code still pairs the same device.
		await ready(phone.link(pairing.link));
		assert.ok(world.state.device(phone.identity.id));
	});
});
