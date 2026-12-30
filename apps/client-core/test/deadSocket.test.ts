/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { type IWebSocketLike, VoltConnection } from '../src/connection.ts';

/** A server behind a tunnel: once `dead`, its sockets stay open and nothing comes back. */
function fakeSockets() {
	const made: { dead: boolean }[] = [];
	const createSocket = () => {
		const state = { dead: false };
		made.push(state);
		const socket = {
			readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null,
			send(text: string) {
				const frame = JSON.parse(text) as { t: string; id?: number };
				if (!state.dead) {
					const answer = frame.t === 'hello' ? { t: 'welcome', epoch: 'e1', seq: 0, resumed: false, serverVersion: '1', protocol: 1 } : { t: 'ret', id: frame.id, ok: true, result: null };
					queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify(answer) }));
				}
			},
			close() { },
		} as unknown as IWebSocketLike;
		queueMicrotask(() => (socket.onopen as (() => void) | null)?.());
		return socket;
	};
	return { made, createSocket };
}

suite('A tunnel that went away', () => {
	test('a message sent into a silent, dead socket brings a new connection within seconds', async t => {
		t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_000_000 });
		const flush = () => new Promise<void>(resolve => setImmediate(resolve));
		const { made, createSocket } = fakeSockets();
		const connection = new VoltConnection({ resolveUrl: async () => 'wss://one.example.com/ws', token: 'x', client: { kind: 'mobile', id: 'p', topics: [] }, createSocket });
		connection.start();
		await flush();
		assert.equal(connection.isOpen, true);
		made[0].dead = true;
		t.mock.timers.tick(12_000);
		const sent = connection.call('session.send', []);
		const failed = assert.rejects(sent, /dropped before Volt answered/);
		t.mock.timers.tick(4_100);
		await flush();
		await failed;
		assert.equal(made.length, 2);
		assert.equal(connection.isOpen, true);
		connection.stop();
	});
});
