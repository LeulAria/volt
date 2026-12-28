/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { BrowserEngineDecoder, BrowserEnginePeer, encodeEngineMessage, fromProxiedPath, toProxiedPath } from '../../common/browserEngine.js';

/** Two peers joined back to back, delivering asynchronously and in `chunk`-byte pieces. */
function pair(chunk: number, left: ConstructorParameters<typeof BrowserEnginePeer>[1], right: ConstructorParameters<typeof BrowserEnginePeer>[1]): { a: BrowserEnginePeer; b: BrowserEnginePeer } {
	const deliver = (to: () => BrowserEnginePeer) => (bytes: Uint8Array) => {
		for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
			const piece = bytes.slice(offset, offset + chunk);
			queueMicrotask(() => to().receive(piece));
		}
	};
	const a: BrowserEnginePeer = new BrowserEnginePeer({ send: deliver(() => b) }, left);
	const b: BrowserEnginePeer = new BrowserEnginePeer({ send: deliver(() => a) }, right);
	return { a, b };
}

suite('Volt browser engine protocol', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('frames survive any chunking, several to a chunk and one across many', () => {
		const messages = [{ id: 1, method: 'view.create', args: ['v', { width: 800, height: 600 }] }, { event: 'view', args: ['v', { type: 'frame', detail: { data: 'x'.repeat(5000) } }] }, { id: 1, result: 7 }, { id: 2, error: 'café ☃' }];
		const bytes = messages.map(encodeEngineMessage);
		const all = new Uint8Array(bytes.reduce((sum, part) => sum + part.byteLength, 0));
		let offset = 0;
		for (const part of bytes) {
			all.set(part, offset);
			offset += part.byteLength;
		}
		for (const size of [1, 2, 7, 64, 4096, all.byteLength]) {
			const decoder = new BrowserEngineDecoder();
			const out = [];
			for (let at = 0; at < all.byteLength; at += size) {
				out.push(...decoder.push(all.slice(at, at + size)));
			}
			assert.deepStrictEqual(out, messages, `chunks of ${size}`);
		}
	});

	test('a stream that is not this protocol is refused', () => {
		assert.throws(() => new BrowserEngineDecoder().push(new TextEncoder().encode('GET / HTTP/1.1\r\nHost: x\r\n\r\n')), /bad frame/);
		assert.throws(() => new BrowserEngineDecoder().push(new TextEncoder().encode('99999999999\n')), /bad frame length/);
	});

	test('calls are answered by id, errors reject, events pass both ways', async () => {
		const events: string[] = [];
		const { a, b } = pair(5, {
			event: (name, args) => events.push(`a:${name}:${JSON.stringify(args)}`),
		}, {
			call: async (method, args) => {
				if (method === 'fail') {
					throw new Error('no such page');
				}
				return { method, args };
			},
			event: (name, args) => events.push(`b:${name}:${JSON.stringify(args)}`),
		});
		const [first, second] = await Promise.all([a.call('view.call', 'v1', 'goBack', []), a.call('pids')]);
		assert.deepStrictEqual(first, { method: 'view.call', args: ['v1', 'goBack', []] });
		assert.deepStrictEqual(second, { method: 'pids', args: [] });
		await assert.rejects(a.call('fail'), /no such page/);
		// Nothing answers calls on `a`: the caller hears that instead of waiting forever.
		await assert.rejects(b.call('anything'), /nothing answers anything/);
		a.emit('hello', 'secret');
		b.emit('view', 'v1', { type: 'dom-ready' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(events.sort(), ['a:view:["v1",{"type":"dom-ready"}]', 'b:hello:["secret"]']);
	});

	test('closing fails the calls still waiting and the ones after', async () => {
		const sent: Uint8Array[] = [];
		const peer = new BrowserEnginePeer({ send: bytes => sent.push(bytes) }, {});
		const waiting = peer.call('view.create', 'v');
		peer.close('The browser engine ended (code 1).');
		await assert.rejects(waiting, /engine ended/);
		await assert.rejects(peer.call('view.create', 'w'), /engine ended/);
		peer.emit('x');
		assert.strictEqual(sent.length, 1);
	});

	test('local addresses map to the proxy and back; others do not', () => {
		assert.strictEqual(toProxiedPath('http://localhost:5173/app/?a=1#top'), '/proxy/5173/app/?a=1#top');
		assert.strictEqual(toProxiedPath('http://127.0.0.1:8000'), '/proxy/8000/');
		assert.strictEqual(toProxiedPath('http://[::1]/x'), '/proxy/80/x');
		assert.strictEqual(toProxiedPath('https://localhost:5173/'), undefined);
		assert.strictEqual(toProxiedPath('http://example.com:5173/'), undefined);
		assert.strictEqual(toProxiedPath('http://localhost.example.com/'), undefined);
		assert.strictEqual(fromProxiedPath('/proxy/5173/app/?a=1#top'), 'http://localhost:5173/app/?a=1#top');
		assert.strictEqual(fromProxiedPath('/proxy/8000'), 'http://localhost:8000/');
		assert.strictEqual(fromProxiedPath('/code/proxy/8000/'), undefined);
		assert.strictEqual(fromProxiedPath('/proxy/abc/'), undefined);
	});
});
