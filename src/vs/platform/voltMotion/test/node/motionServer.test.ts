/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { get, request } from 'http';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { MotionServer, readEdits, readNote, withEdits, withKit } from '../../node/motionServer.js';

suite('Volt motion server', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let folder: string;
	let server: MotionServer;
	let port: number;
	let host: string;

	setup(async () => {
		folder = await fs.mkdtemp(join(tmpdir(), 'volt-motion-test-'));
		for (const name of ['film', 'kit/kit', 'film/.git']) {
			await fs.mkdir(join(folder, name), { recursive: true });
		}
		await fs.writeFile(join(folder, 'film', 'a film.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');
		await fs.writeFile(join(folder, 'film', 'take.mp4'), '0123456789');
		await fs.writeFile(join(folder, 'film', '.git', 'config'), 'secret');
		await fs.writeFile(join(folder, 'outside.txt'), 'secret');
		await fs.symlink(join(folder, 'outside.txt'), join(folder, 'film', 'link.txt'));
		await fs.writeFile(join(folder, 'kit', 'kit', 'motion.js'), 'export {}');
		server = new MotionServer();
		const url = new URL(await server.address(join(folder, 'film', 'a film.html'), join(folder, 'kit')));
		port = Number(url.port);
		host = url.host;
	});

	teardown(async () => {
		server.dispose();
		await fs.rm(folder, { recursive: true, force: true });
	});

	function ask(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
		return new Promise((resolve, reject) => get({ host: '127.0.0.1', port, path, headers: { host, ...headers } }, response => {
			let body = '';
			response.on('data', chunk => body += chunk).on('end', () => resolve({ status: response.statusCode ?? 0, body }));
		}).on('error', reject));
	}

	test('serves the film with the kit put in, and the kit itself', async () => {
		const page = await ask('/a%20film.html');
		assert.strictEqual(page.status, 200);
		assert.ok(page.body.includes('runtime.js') && page.body.includes('"volt/"'));
		assert.deepStrictEqual(await ask('/~volt/kit/motion.js'), { status: 200, body: 'export {}' });
		assert.deepStrictEqual(await ask('/take.mp4', { range: 'bytes=2-4' }), { status: 206, body: '234' });
	});

	test('gives nothing outside the folder, no dot folders, and nothing to another origin', async () => {
		assert.deepStrictEqual(await Promise.all([
			ask('/../outside.txt'), ask('/%2e%2e/outside.txt'), ask('/link.txt'), ask('/.git/config'), ask('/~volt/../outside.txt'),
			ask('/a%20film.html', { host: `localhost:${port}` }), ask('/~out/guess/video'),
		].map(answer => answer.then(({ status }) => status))), [404, 404, 404, 404, 404, 404, 404]);
	});

	test('keeps a page\'s own import map', () => {
		const page = withKit('<html><head><script type="importmap">{}</script></head></html>');
		assert.strictEqual(page.match(/importmap/g)?.length, 1);
		assert.ok(page.includes('runtime.js'));
	});

	test('adds the kit\'s names to a page\'s own import map, and the page\'s win', () => {
		// A site with its own copy of three: Volt's renderer in the page still imports from 'volt/'.
		const page = withKit('<html><head><script type="importmap">{"imports":{"three":"./vendor/three.js"}}</script></head></html>');
		const map = JSON.parse(/importmap">([^<]+)</.exec(page)![1]) as { imports: Record<string, string> };
		assert.deepStrictEqual([map.imports['three'], map.imports['volt/'], map.imports['three/addons/']], ['./vendor/three.js', '/~volt/kit/', '/~volt/three/addons/']);
		assert.ok(withKit('<html><head><script type="importmap">not json</script></head></html>').includes('not json'));
		// Decks and Babylon scenes name their libraries the way their own documentation does.
		assert.deepStrictEqual([map.imports['reveal.js'], map.imports['babylon'], map.imports['@babylonjs/core']], ['/~volt/reveal/reveal.mjs', '/~volt/babylon/babylon.js', '/~volt/babylon/babylon.js']);
	});

	test('a player note is read field by field, and names its page only inside the film\'s folder', () => {
		const host = 'mabc123.localhost:5000', root = '/films/pulse';
		const note = readNote(JSON.stringify({ page: '/pulse.html', t: 1.25, x: 0.4, y: 0.6, text: ' Tighten the hook ', beat: 'hook', range: [0, 1.7], flags: ['Hook 1.7 s'], frame: 'AAAA', send: true }), host, root);
		assert.deepStrictEqual(note, { address: 'http://mabc123.localhost:5000/pulse.html', file: join(root, 'pulse.html'), t: 1.25, text: 'Tighten the hook', send: true, x: 0.4, y: 0.6, range: [0, 1.7], beat: 'hook', flags: ['Hook 1.7 s'], frame: 'AAAA' });
		assert.strictEqual(readNote(JSON.stringify({ page: '/%2E%2E/%2E%2E/etc/x.html', t: 1, text: 'x' }), host, root)?.file, undefined);
		assert.strictEqual(readNote(JSON.stringify({ page: '/pulse.html', t: 1, text: '   ' }), host, root), undefined);
		assert.strictEqual(readNote(JSON.stringify({ page: '/pulse.html', t: 1, text: 'x' }), 'evil.com', root), undefined);
		assert.strictEqual(readNote(JSON.stringify({ page: 'pulse.html', t: 1, text: 'x' }), host, root), undefined);
		assert.strictEqual(readNote('not json', host, root), undefined);
		const loose = readNote(JSON.stringify({ page: '/pulse.html', t: 2, text: 'x', x: 3, beat: '<b>', frame: 'not base64!', range: [2, 1] }), host, root);
		assert.deepStrictEqual(loose, { address: 'http://mabc123.localhost:5000/pulse.html', file: join(root, 'pulse.html'), t: 2, text: 'x', send: false });
	});

	function post(path: string, body: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
		return new Promise((resolve, reject) => {
			const sent = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { host, ...headers } }, response => {
				let text = '';
				response.on('data', chunk => text += chunk).on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
			}).on('error', reject);
			sent.end(body);
		});
	}

	test('saving hand edits changes only their block, and keeps every earlier version', async () => {
		const file = join(folder, 'film', 'a film.html'), own = { 'sec-fetch-site': 'same-origin' };
		const code = '<html><body>\n\t<script type="module">film({ marks: T })</script>\n</body></html>';
		await fs.writeFile(file, code);
		const save = (edits: object) => post('/~edit', JSON.stringify({ page: '/a%20film.html', edits }), own);
		const first = await save({ marks: { turn: 2 }, layers: { 'text: </script><b>': { hide: true } } });
		assert.strictEqual(first.status, 200);
		const once = await fs.readFile(file, 'utf8');
		assert.strictEqual(once.match(/<\/script>/g)?.length, 2);
		assert.deepStrictEqual(JSON.parse(/volt-film-edits">([\s\S]*?)<\/script>/.exec(once)![1]), { marks: { turn: 2 }, layers: { 'text: </script><b>': { hide: true } } });
		await save({ volume: 0.5 });
		assert.strictEqual((await fs.readFile(file, 'utf8')).match(/volt-film-edits/g)?.length, 1);
		await save({});
		assert.strictEqual(await fs.readFile(file, 'utf8'), code);
		const versions = join(folder, 'film', '.motion', 'versions');
		const kept = await Promise.all((await fs.readdir(versions)).sort().map(name => fs.readFile(join(versions, name), 'utf8')));
		assert.strictEqual(kept.length, 3);
		assert.deepStrictEqual([kept[0], kept[1]], [code, once]);
	});

	test('an edit is taken only from the film\'s own player, for a page in its folder', async () => {
		const edit = (page: string) => JSON.stringify({ page, edits: { volume: 0.5 } }), own = { 'sec-fetch-site': 'same-origin' };
		await fs.writeFile(join(folder, 'outside.html'), 'x');
		await fs.symlink(join(folder, 'outside.html'), join(folder, 'film', 'link.html'));
		assert.deepStrictEqual((await Promise.all([
			post('/~edit', edit('/a%20film.html')), post('/~edit', edit('/a%20film.html'), { 'sec-fetch-site': 'cross-site' }),
			post('/~edit', edit('/%2e%2e/outside.html'), own), post('/~edit', edit('/link.html'), own), post('/~edit', edit('/take.mp4'), own), post('/~edit', '{}', own),
		])).map(({ status }) => status), [404, 404, 400, 400, 400, 400]);
		assert.strictEqual(await fs.readFile(join(folder, 'outside.html'), 'utf8'), 'x');
		assert.strictEqual(readEdits(JSON.stringify({ page: '/a.html', edits: { marks: [] } })), undefined);
		assert.deepStrictEqual(readEdits(JSON.stringify({ page: '/a.html', edits: { volume: 1, code: 'x' } })), { page: '/a.html', edits: { volume: 1 } });
		assert.ok(withEdits('<p>no body</p>', { volume: 0 }).endsWith('</script>\n'));
	});

	test('a film is at the same address after a restart', async () => {
		const memory = join(folder, 'motion.json'), file = join(folder, 'film', 'a film.html'), kit = join(folder, 'kit');
		const before = new MotionServer(memory);
		const address = await before.address(file, kit);
		await before.closed();
		const after = new MotionServer(memory);
		await after.resume();
		try {
			const { port: at, host: name } = new URL(address);
			const status = await new Promise<number>((resolve, reject) => get({ host: '127.0.0.1', port: at, path: '/a%20film.html', headers: { host: name } }, response => { response.resume(); resolve(response.statusCode ?? 0); }).on('error', reject));
			assert.strictEqual(status, 200);
			assert.strictEqual(await after.address(file, kit), address);
			assert.strictEqual((await fs.stat(memory)).mode & 0o077, 0);
		} finally {
			await after.closed();
		}
	});
});
