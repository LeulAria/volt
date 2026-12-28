/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import { tmpdir } from 'os';
import { timeout } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IExternalMcpConsentRequest, IExternalMcpStatus, IExternalMcpToolInfo } from '../../common/voltExternalMcp.js';
import { externalMcpChannel } from '../../node/voltExternalMcpChannel.js';
import { VoltExternalMcpServer } from '../../node/voltExternalMcpServer.js';

interface IReply {
	readonly status: number;
	readonly headers: http.IncomingHttpHeaders;
	readonly body: string;
}

function request(url: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<IReply> {
	const target = new URL(url);
	return new Promise((resolve, reject) => {
		const req = http.request({
			host: target.hostname,
			port: target.port,
			path: target.pathname + target.search,
			method: options.method ?? 'GET',
			agent: false,
			headers: { ...(options.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(options.body)) } : {}), ...options.headers },
		}, res => {
			let data = '';
			res.setEncoding('utf8');
			res.on('data', chunk => data += chunk);
			res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
		});
		req.on('error', reject);
		req.end(options.body);
	});
}

const json = (url: string, body: unknown, headers: Record<string, string> = {}) => request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } });

const VERIFIER = 'q'.repeat(20) + 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_w';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const TOOLS: IExternalMcpToolInfo[] = [{ name: 'thread_list', description: 'list', inputSchema: { type: 'object' }, scope: 'read' }];
const randomPort = () => 40000 + Math.floor(Math.random() * 20000);

/** An outside agent up to the point where Volt asks the user. */
async function startAuthorize(base: string, name = 'Claude Code'): Promise<{ clientId: string; waitUrl: string }> {
	const registered = await json(`${base}/oauth/register`, { client_name: name, redirect_uris: ['http://localhost:61000/callback'], token_endpoint_auth_method: 'none' });
	assert.strictEqual(registered.status, 201, registered.body);
	const clientId = (JSON.parse(registered.body) as { client_id: string }).client_id;
	const started = await request(`${base}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'http://localhost:61000/callback', state: 's', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: 'read' })}`);
	assert.strictEqual(started.status, 302, started.body);
	return { clientId, waitUrl: String(started.headers.location) };
}

/** The rest: the code the waiting tab gets, exchanged for an access token. */
async function finishAuthorize(base: string, clientId: string, waitUrl: string): Promise<string> {
	const back = await request(waitUrl);
	assert.strictEqual(back.status, 302, back.body);
	const code = new URL(String(back.headers.location)).searchParams.get('code')!;
	const tokens = await request(`${base}/oauth/token`, {
		method: 'POST',
		body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: 'http://localhost:61000/callback', code_verifier: VERIFIER }).toString(),
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
	});
	assert.strictEqual(tokens.status, 200, tokens.body);
	return (JSON.parse(tokens.body) as { access_token: string }).access_token;
}

suite('Volt external MCP server hosted by the agent server', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('pages attach over their connections; the page focused last is asked; a page that goes away is detached', async function () {
		this.timeout(20_000);
		const port = randomPort();
		const base = `http://127.0.0.1:${port}`;
		const service = store.add(new VoltExternalMcpServer(new NullLogService()));
		const { channel, release } = externalMcpChannel<{ name: string }>(service, store.add(new DisposableStore()));
		const pageA = { name: 'a' };
		const pageB = { name: 'b' };

		await channel.call(pageA, 'attach', ['wa', TOOLS]);
		await channel.call(pageB, 'attach', ['wb', TOOLS]);
		const status = await channel.call<IExternalMcpStatus>(pageA, 'configure', [{ enabled: true, port, publicUrl: '' }]);
		assert.ok(status.listening, status.error);

		// Both pages hear every request, each with the page that should ask.
		const asked: IExternalMcpConsentRequest[] = [];
		store.add(channel.listen<IExternalMcpConsentRequest>(pageA, 'onDidRequestConsent')(request => asked.push(request)));

		// A page cannot take the focus for a window of another page.
		await channel.call(pageA, 'focus', ['wb']);
		await channel.call(pageA, 'focus', ['wa']);
		const first = await startAuthorize(base);
		assert.deepStrictEqual(asked.map(request => request.windowId), ['wa']);
		await channel.call(pageB, 'focus', ['wb']);
		assert.deepStrictEqual((await service.pendingConsents()).map(request => request.windowId), ['wb']);

		// A page cannot detach another page's window.
		await channel.call(pageB, 'detach', ['wa']);
		await channel.call(pageB, 'focus', ['wb']);
		await channel.call(pageA, 'focus', ['wa']);
		assert.deepStrictEqual((await service.pendingConsents()).map(request => request.windowId), ['wa']);

		// The page that was asked goes away (tab closed): the request moves to the page that is left.
		release(pageA);
		assert.deepStrictEqual(asked.map(request => request.windowId), ['wa', 'wb']);
		assert.strictEqual(asked[1].id, asked[0].id);

		// That page approves; its tools answer the agent.
		await channel.call(pageB, 'answerConsent', [asked[1].id, { approve: true }]);
		const access = await finishAuthorize(base, first.clientId, first.waitUrl);
		const rpc = (body: unknown) => json(`${base}/mcp`, body, { Authorization: `Bearer ${access}` });
		const listed = JSON.parse((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).body) as { result: { tools: { name: string }[] } };
		assert.deepStrictEqual(listed.result.tools.map(tool => tool.name), ['thread_list']);

		// A call goes to that page; when it disconnects mid-call the agent is told.
		const called = new Promise<string>(resolve => store.add(service.onDidCall(call => resolve(call.windowId))));
		const reply = rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'thread_list', arguments: {} } });
		assert.strictEqual(await called, 'wb');
		release(pageB);
		const result = JSON.parse((await reply).body) as { result: { isError: boolean; content: { text: string }[] } };
		assert.strictEqual(result.result.isError, true);
		assert.match(result.result.content[0].text, /closed/);

		// No page left: nothing serves tools.
		const none = JSON.parse((await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).body) as { result: { tools: unknown[] } };
		assert.deepStrictEqual(none.result.tools, []);
	});

	test('a page that stops attaching (a closed tab whose connection lingers) is detached; its next attach brings it back', async function () {
		this.timeout(20_000);
		const service = store.add(new VoltExternalMcpServer(new NullLogService()));
		const { channel } = externalMcpChannel<{ name: string }>(service, store.add(new DisposableStore()), 60);
		const gone = { name: 'gone' };
		const alive = { name: 'alive' };
		const active = async () => (await service.pendingConsents(), (service as unknown as { activeWindow(): { id: string } | undefined }).activeWindow()?.id);
		await channel.call(alive, 'attach', ['alive', TOOLS]);
		await channel.call(gone, 'attach', ['gone', TOOLS]);
		assert.strictEqual(await active(), 'gone', 'the newest page answers');
		for (let i = 0; i < 12; i++) {
			await timeout(20);
			await channel.call(alive, 'attach', ['alive', TOOLS]);
		}
		assert.strictEqual(await active(), 'alive');
		await channel.call(gone, 'attach', ['gone', TOOLS]);
		assert.strictEqual(await active(), 'gone');
	});

	test('beside the desktop app: the host with the port owns the grants; the other takes over when it is free', async function () {
		this.timeout(30_000);
		const dir = fs.mkdtempSync(join(tmpdir(), 'volt-external-mcp-'));
		const file = join(dir, 'volt-external-mcp.json');
		const port = randomPort();
		const base = `http://127.0.0.1:${port}`;
		const config = { enabled: true, port, publicUrl: '' };
		const desktopStore = new DisposableStore();
		try {
			// The desktop app hosts and allows an agent.
			const desktop = desktopStore.add(new VoltExternalMcpServer(new NullLogService(), { file }));
			await desktop.attach('window', TOOLS);
			assert.ok((await desktop.configure(config)).listening);
			const consents: IExternalMcpConsentRequest[] = [];
			desktopStore.add(desktop.onDidRequestConsent(request => consents.push(request)));
			const started = await startAuthorize(base);
			await desktop.answerConsent(consents[0].id, { approve: true });
			const access = await finishAuthorize(base, started.clientId, started.waitUrl);

			// The agent server beside it: no second listener, and it says who serves.
			const server = store.add(new VoltExternalMcpServer(new NullLogService(), { file, shared: true, sharedRetryMs: 40, sharedReleaseMs: 40 }));
			assert.strictEqual((await server.configure(config)).listening, false, 'no page attached: it does not take the port');
			await server.attach('page', TOOLS);
			let status = await server.getStatus();
			for (let i = 0; i < 50 && !status.error; i++) {
				await timeout(20);
				status = await server.getStatus();
			}
			assert.strictEqual(status.listening, false);
			assert.match(status.error ?? '', /Volt desktop app/);
			// It shows the desktop's grants (saved 300 ms after a change) and leaves them alone.
			let grants = await server.listGrants();
			for (let i = 0; i < 50 && !grants.length; i++) {
				await timeout(20);
				grants = await server.listGrants();
			}
			assert.deepStrictEqual(grants.map(grant => grant.clientName), ['Claude Code']);
			await assert.rejects(() => server.revoke(grants[0].id), /desktop app/);

			// The desktop app quits: the server takes the port and the agent's token keeps working.
			desktopStore.dispose();
			for (let i = 0; i < 100 && !status.listening; i++) {
				await timeout(20);
				status = await server.getStatus();
			}
			assert.ok(status.listening, status.error);
			const listed = await json(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${access}` });
			assert.strictEqual(listed.status, 200, listed.body);
			assert.deepStrictEqual((JSON.parse(listed.body) as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name), ['thread_list']);

			// Its last page goes: the port is free again for the desktop app.
			await server.detach('page');
			for (let i = 0; i < 100 && status.listening; i++) {
				await timeout(20);
				status = await server.getStatus();
			}
			assert.strictEqual(status.listening, false);
			assert.strictEqual(status.error, undefined);
		} finally {
			desktopStore.dispose();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
