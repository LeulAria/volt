/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A whole small world on loopback: the control plane, a stand-in agent server, the desktop's
// bridge, and devices that connect with the same client code the browser runs (on
// libdatachannel's implementation of the browser's WebRTC interface).

import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RTCPeerConnection } from 'node-datachannel/polyfill';
import { WebSocket } from 'ws';
import { PeerLink } from '../src/client/link.mjs';
import { SignalClient } from '../src/client/signal.mjs';
import { AgentLink } from '../src/peer/agent.mjs';
import { PeerBridge } from '../src/peer/bridge.mjs';
import { PeerState } from '../src/peer/state.mjs';
import { parsePairingFragment } from '../src/shared/handshake.mjs';
import { startMockAgent } from './mockAgent.mjs';
import { account, Browser, Desktop, newDevice, registerDevice, startPlane } from './support.mjs';

/**
 * The control plane under a path of another server (`<proxy>/p2p/api/...`), as getvolt.dev serves
 * it: requests under the prefix are passed on with the prefix taken off.
 * @param {string} target the control plane's origin @param {string} prefix e.g. `/p2p`
 */
export async function startPrefixProxy(target, prefix) {
	const upstream = new URL(target);
	const server = http.createServer((req, res) => {
		if (!req.url.startsWith(`${prefix}/`)) {
			res.writeHead(404).end();
			return;
		}
		const forward = http.request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url.slice(prefix.length), headers: { ...req.headers, host: upstream.host } }, answer => {
			res.writeHead(answer.statusCode ?? 502, answer.headers);
			answer.pipe(res);
		});
		forward.on('error', () => res.destroy());
		res.on('close', () => forward.destroy());
		req.pipe(forward);
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		async stop() {
			server.closeAllConnections();
			await new Promise(resolve => server.close(resolve));
		},
	};
}

/**
 * @param {{ plane?: object, basePath?: string }} [options]  `basePath`: the bridge and the devices'
 *   signaling reach the control plane under this path of a proxy, as they reach getvolt.dev/p2p
 */
export async function startWorld(options = {}) {
	const ctx = await startPlane(options.plane ?? {});
	const proxy = options.basePath ? await startPrefixProxy(ctx.url, options.basePath) : undefined;
	const base = proxy ? `${proxy.url}${options.basePath}` : ctx.url;
	const agent = await startMockAgent();
	const dir = mkdtempSync(join(tmpdir(), 'volt-peer-test-'));
	const owner = new Browser(ctx.url);
	await owner.signIn(account('ada@example.com', { name: 'Ada' }));
	const desktop = new Desktop(ctx.url);
	await desktop.signIn(account('ada@example.com', { name: 'Ada' }));
	const state = new PeerState(dir);
	state.setAccount({ url: base, token: desktop.token, email: 'ada@example.com', name: 'Ada', image: null });
	const logs = [];
	const bridge = new PeerBridge({ state, agent: new AgentLink({ port: agent.port, token: agent.token }), name: 'Ada\'s Mac', log: line => logs.push(line) });
	await bridge.start();
	await waitFor(() => bridge.signalState === 'online', 'the bridge to be online');
	const devices = [];

	return {
		...ctx, agent, bridge, state, dir, owner, logs, base, desktop,
		/**
		 * A device signed in to `email` (default: the owner's account), with its own key and
		 * signaling socket. `link(pairingLink?)` makes its connection to the desktop.
		 */
		async device(name = 'Ada\'s phone', email = 'ada@example.com') {
			const browser = new Browser(ctx.url);
			await browser.signIn(account(email));
			const keys = await newDevice();
			await registerDevice(browser, keys, { name, kind: 'phone' });
			const identity = { id: keys.id, publicKey: keys.raw, privateKey: keys.keys.privateKey };
			// As the page does: it asks the control plane which transport (`/api/config`), under its base.
			const signal = new SignalClient({
				url: ctx.url.replace(/^http/, 'ws') + '/api/signal',
				base,
				identity,
				createSocket: url => new WebSocket(url, { headers: { Cookie: browser.cookie, Origin: ctx.url } }),
				fetch: (url, init) => fetch(url, { ...init, headers: { ...init.headers, Cookie: browser.cookie, Origin: ctx.url } }),
			});
			signal.start();
			const device = {
				browser, identity, signal, name, grant: undefined,
				/** @param {string} [pairingUrl] the link of a QR code; without it the device reconnects as a trusted one */
				link(pairingUrl, extra = {}) {
					const ticket = pairingUrl ? parsePairingFragment(new URL(pairingUrl).hash) : undefined;
					const link = new PeerLink({
						signal, identity, name, kind: 'phone',
						desktop: extra.desktop ?? { id: bridge.identity.id, publicKey: bridge.identity.publicKeyText },
						...(ticket ? { pairing: { pairId: ticket.pairId, secret: extra.secret ?? ticket.secret } } : {}),
						wantGrant: () => !device.grant,
						iceServers: async () => [],
						RTCPeerConnection,
						...extra.link,
					});
					link.onGrant(grant => { device.grant = grant; });
					devices.push(link);
					return link;
				},
				/** Claims the ticket at the control plane, as the browser does before connecting. */
				claim(pairingUrl) {
					return browser.post(`/api/pairings/${parsePairingFragment(new URL(pairingUrl).hash).pairId}/claim`, { deviceId: identity.id });
				},
				stop() { signal.stop(); },
			};
			devices.push({ close: () => signal.stop() });
			return device;
		},
		async stop() {
			for (const item of devices) {
				item.close();
			}
			await bridge.stop();
			await agent.stop();
			await proxy?.stop();
			await ctx.plane.stop();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

/** Connects and resolves when the link is ready; rejects with the link's error when it gives up or waits. */
export function ready(link, timeoutMs = 20_000) {
	link.start();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => { off(); reject(new Error(`the link is still ${link.state} (${link.error?.code ?? 'no error'})`)); }, timeoutMs);
		const check = state => {
			if (state === 'ready') {
				clearTimeout(timer); off(); resolve(link);
			} else if (state === 'failed' || state === 'waiting') {
				clearTimeout(timer); off(); reject(link.error);
			}
		};
		const off = link.onState(check);
		check(link.state);
	});
}

export async function waitFor(predicate, what, timeoutMs = 10_000) {
	const until = Date.now() + timeoutMs;
	while (!await predicate()) {
		if (Date.now() > until) {
			throw new Error(`timed out waiting for ${what}`);
		}
		await new Promise(resolve => setTimeout(resolve, 25));
	}
}

/** A Volt-protocol socket over the link: hello with the device token, then calls. */
export async function agentSocket(link, token) {
	const socket = link.socket('/ws');
	let nextId = 1;
	const pending = new Map();
	const closed = new Promise(resolve => { socket.onclose = event => resolve(event); });
	await new Promise((resolve, reject) => {
		socket.onopen = () => socket.send(JSON.stringify({ t: 'hello', protocol: 1, token, client: { kind: 'web', id: 'test' } }));
		socket.onmessage = event => {
			const frame = JSON.parse(event.data);
			if (frame.t === 'welcome') {
				resolve();
			} else if (frame.t === 'ret') {
				pending.get(frame.id)?.(frame);
				pending.delete(frame.id);
			}
		};
		closed.then(event => reject(Object.assign(new Error(`socket closed ${event.code}`), { code: event.code })));
	});
	return {
		socket, closed,
		call: (method, ...params) => new Promise((resolve, reject) => {
			const id = nextId++;
			pending.set(id, frame => frame.ok ? resolve(frame.result) : reject(new Error(frame.error.message)));
			socket.send(JSON.stringify({ t: 'call', id, method, params }));
		}),
	};
}
