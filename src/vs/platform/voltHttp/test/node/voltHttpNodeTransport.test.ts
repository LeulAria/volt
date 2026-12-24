/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { streamToBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { VoltHttpNodeTransport } from '../../node/voltHttpNodeTransport.js';

interface ISeen {
	readonly method: string;
	readonly url: string;
	readonly authorization?: string;
	readonly body: string;
}

/** A server whose routes answer by path; every request it got is in `seen`. */
async function serve(routes: Record<string, (req: http.IncomingMessage, res: http.ServerResponse) => void>): Promise<{ base: string; seen: ISeen[]; close: () => Promise<void> }> {
	const seen: ISeen[] = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', chunk => chunks.push(chunk));
		req.on('end', () => {
			seen.push({ method: req.method ?? '', url: req.url ?? '', authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() });
			const route = routes[(req.url ?? '').split('?')[0]];
			if (route) {
				route(req, res);
			} else {
				res.writeHead(404).end();
			}
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return {
		base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		seen,
		close: () => new Promise(resolve => server.close(() => resolve())),
	};
}

const redirect = (status: number, location: string) => (_req: http.IncomingMessage, res: http.ServerResponse) => res.writeHead(status, { location }).end();
const ok = (text: string) => (_req: http.IncomingMessage, res: http.ServerResponse) => res.writeHead(200, { 'content-type': 'text/plain', 'x-only-outside-a-page': 'yes' }).end(text);

suite('Volt HTTP client: the agent server\'s transport for the browser workbench', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const transport = new VoltHttpNodeTransport();

	test('a request is answered with every header and its body', async () => {
		const server = await serve({ '/hello': ok('hi') });
		try {
			const context = await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'GET', url: `${server.base}/hello` }, CancellationToken.None);
			assert.strictEqual(context.res.statusCode, 200);
			assert.strictEqual(context.res.headers['x-only-outside-a-page'], 'yes');
			assert.strictEqual((await streamToBuffer(context.stream)).toString(), 'hi');
		} finally {
			await server.close();
		}
	});

	test('redirects are followed hop by hop, up to the request\'s maximum', async () => {
		const server = await serve({ '/a': redirect(302, '/b'), '/b': redirect(301, '/c'), '/c': ok('end') });
		try {
			const followed = await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'GET', url: `${server.base}/a` }, CancellationToken.None);
			assert.strictEqual(followed.res.statusCode, 200);
			assert.deepStrictEqual(server.seen.map(s => s.url), ['/a', '/b', '/c']);

			const capped = await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'GET', url: `${server.base}/a`, followRedirects: 1 }, CancellationToken.None);
			assert.strictEqual(capped.res.statusCode, 301, 'the second redirect is the answer');
		} finally {
			await server.close();
		}
	});

	test('followRedirects 0 or manualRedirects returns the redirect itself; nothing is sent to its location', async () => {
		const server = await serve({ '/a': redirect(307, '/b'), '/b': ok('no') });
		try {
			for (const options of [{ followRedirects: 0 }, { manualRedirects: true }]) {
				const context = await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'GET', url: `${server.base}/a`, ...options }, CancellationToken.None);
				assert.strictEqual(context.res.statusCode, 307);
				assert.strictEqual(context.res.headers['location'], '/b');
			}
			assert.ok(!server.seen.some(s => s.url === '/b'));
		} finally {
			await server.close();
		}
	});

	test('a 303 after a POST is fetched with GET and no body; a 307 keeps the method and body', async () => {
		const server = await serve({ '/see-other': redirect(303, '/done'), '/temporary': redirect(307, '/done'), '/done': ok('done') });
		try {
			await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'POST', url: `${server.base}/see-other`, data: 'payload' }, CancellationToken.None);
			await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'POST', url: `${server.base}/temporary`, data: 'payload' }, CancellationToken.None);
			const done = server.seen.filter(s => s.url === '/done');
			assert.deepStrictEqual(done.map(s => [s.method, s.body]), [['GET', ''], ['POST', 'payload']]);
		} finally {
			await server.close();
		}
	});

	test('user and password become basic auth, which does not follow a redirect to another origin', async () => {
		const other = await serve({ '/elsewhere': ok('other') });
		const server = await serve({ '/start': redirect(302, `${other.base}/elsewhere`) });
		try {
			await transport.request({ callSite: 'volt.voltHttpNodeTransport', type: 'GET', url: `${server.base}/start`, user: 'ada', password: 'secret' }, CancellationToken.None);
			assert.strictEqual(server.seen[0].authorization, `Basic ${Buffer.from('ada:secret').toString('base64')}`);
			assert.strictEqual(other.seen[0].authorization, undefined);
		} finally {
			await server.close();
			await other.close();
		}
	});
});
