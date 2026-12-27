/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run with: node out/test/upgrade.test.js

import * as assert from 'assert';
import { rewriteUpgradeRequest, UpgradeRewriter } from '../upgrade';

const target = { tunnelPort: 51234, ticket: 'FAKE-TICKET' };

/** What makeRawSocketHeaders (src/vs/platform/remote/common/managedSocket.ts) writes. */
function coreRequest(path: string, query: string): string {
	return [
		`GET ws://localhost${path}?${query}&skipWebSocketFrames=true HTTP/1.1`,
		'Connection: Upgrade',
		'Upgrade: websocket',
		'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==',
	].join('\r\n') + '\r\n\r\n';
}

const tests: [string, () => void][] = [
	['no server root path', () => {
		const out = rewriteUpgradeRequest(coreRequest('', 'reconnectionToken=abc&reconnection=false'), target);
		assert.strictEqual(out, [
			'GET /code/?reconnectionToken=abc&reconnection=false&skipWebSocketFrames=true&voltTicket=FAKE-TICKET HTTP/1.1',
			'Host: 127.0.0.1:51234',
			'Origin: http://127.0.0.1:51234',
			'Connection: Upgrade',
			'Upgrade: websocket',
			'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==',
			'', '',
		].join('\r\n'));
	}],
	['keeps the server root path', () => {
		for (const path of ['/stable-abc', '/stable-abc/']) {
			const out = rewriteUpgradeRequest(coreRequest(path, 'reconnectionToken=abc&reconnection=true'), target);
			assert.strictEqual(out.split('\r\n')[0], 'GET /code/stable-abc/?reconnectionToken=abc&reconnection=true&skipWebSocketFrames=true&voltTicket=FAKE-TICKET HTTP/1.1');
		}
	}],
	['does not repeat the base path', () => {
		const out = rewriteUpgradeRequest(coreRequest('/code', 'a=b'), target);
		assert.strictEqual(out.split('\r\n')[0], 'GET /code/?a=b&skipWebSocketFrames=true&voltTicket=FAKE-TICKET HTTP/1.1');
	}],
	['replaces Host and Origin, and sends no Cookie', () => {
		const raw = 'GET ws://localhost?a=b HTTP/1.1\r\nHost: evil\r\norigin: http://evil\r\nCookie: x=y\r\nUpgrade: websocket\r\n\r\n';
		const lines = rewriteUpgradeRequest(raw, target).split('\r\n');
		assert.deepStrictEqual(lines.filter(line => /^(host|origin|cookie):/i.test(line)), ['Host: 127.0.0.1:51234', 'Origin: http://127.0.0.1:51234']);
		assert.ok(lines.includes('Upgrade: websocket'));
		assert.ok(!/cookie|volt-session/i.test(rewriteUpgradeRequest(coreRequest('', 'a=b'), target)));
	}],
	['carries exactly one ticket, the one given, encoded', () => {
		const out = rewriteUpgradeRequest(coreRequest('', 'voltTicket=OLD&a=b&voltTicket'), { tunnelPort: 51234, ticket: 'a+b/c' });
		assert.strictEqual(out.split('\r\n')[0], 'GET /code/?a=b&skipWebSocketFrames=true&voltTicket=a%2Bb%2Fc HTTP/1.1');
		assert.strictEqual(rewriteUpgradeRequest('GET ws://localhost HTTP/1.1\r\n\r\n', target).split('\r\n')[0], 'GET /code/?voltTicket=FAKE-TICKET HTTP/1.1');
	}],
	['refuses what is not an upgrade request, and tickets that would add headers or parameters', () => {
		assert.throws(() => rewriteUpgradeRequest('POST / HTTP/1.1\r\n\r\n', target));
		for (const ticket of ['', 'a\r\nX-Evil: 1', 'a b', 'a&reconnection=true', 'a#b']) {
			assert.throws(() => rewriteUpgradeRequest(coreRequest('', 'a=b'), { tunnelPort: 51234, ticket }), ticket);
		}
		assert.throws(() => rewriteUpgradeRequest(coreRequest('', 'a=b'), { tunnelPort: 0, ticket: 'a' }));
	}],
	['rewrites a header block split over chunks and passes the rest through', () => {
		const raw = Buffer.from(coreRequest('', 'reconnectionToken=abc&reconnection=false'), 'latin1');
		const body = Buffer.from([0, 1, 2, 255, 13, 10, 13, 10]);
		const rewriter = new UpgradeRewriter(target);
		assert.strictEqual(rewriter.push(raw.subarray(0, 20)), undefined);
		assert.strictEqual(rewriter.push(raw.subarray(20, raw.length - 2)), undefined);
		const first = Buffer.from(rewriter.push(Buffer.concat([raw.subarray(raw.length - 2), body]))!);
		const expected = Buffer.from(rewriteUpgradeRequest(raw.toString('latin1'), target), 'latin1');
		assert.deepStrictEqual(first, Buffer.concat([expected, body]));
		const later = Buffer.from('GET ws://localhost?x HTTP/1.1\r\n\r\n');
		assert.strictEqual(rewriter.push(later), later);
	}],
];

let failed = 0;
for (const [name, run] of tests) {
	try {
		run();
		console.log(`ok - ${name}`);
	} catch (err) {
		failed++;
		console.error(`not ok - ${name}\n${err.stack ?? err}`);
	}
}
console.log(`${tests.length - failed}/${tests.length} passed`);
if (!failed) {
	console.log('\nExample (fake tokens):\n' + rewriteUpgradeRequest(coreRequest('', 'reconnectionToken=11111111-2222-3333-4444-555555555555&reconnection=false'), target).replace(/\r\n/g, '\\r\\n\n'));
}
process.exitCode = failed ? 1 : 0;
