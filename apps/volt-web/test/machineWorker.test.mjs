/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The workbench's service worker (src/web/machine/sw.mjs), run as it is in a small browser
// (workerSupport.mjs): what a launch sends over the connection, what it takes from the browser's
// own copy, and what happens to that copy when the computer's Volt changes, the connection drops
// mid-file, the browser runs out of room, or the worker is stopped and started again.
//
// `computer.requests` is everything that went over the connection. The budget a repeat launch is
// held to: nothing, until the connection is up; then one request for the page as it is now, and
// for a dev build one more for "which files changed".

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { closeHostPages, FakeCacheStorage, FakeComputer, HostPage, settled, startWorker } from './workerSupport.mjs';

afterEach(() => closeHostPages());

const MACHINE = 'w1a2b3c';
const WORKBENCH = `/machine/${MACHINE}/code/`;
const FILES = ['out/vs/code/browser/workbench/workbench.js', 'out/vs/base/common/strings.js', 'out/vs/workbench/workbench.web.main.css', 'out/media/codicon.ttf'];

/** A browser with the worker started, a computer with a few files, and the host page holding its connection. */
async function browser({ storage = new FakeCacheStorage(), computer = new FakeComputer({ machine: MACHINE }), files = FILES } = {}) {
	for (const file of files) {
		if (!computer.files.has(file)) {
			computer.write(file, `// ${file}\n${'x'.repeat(2000)}`);
		}
	}
	const worker = await startWorker('machine/sw.mjs', storage);
	const host = new HostPage(worker, computer);
	host.offer();
	await settled();
	const url = file => `/machine/${computer.machine}/code/${computer.segment}/static/${file}`;
	/** Loads the workbench as a frame does: the page, then each file. Every body is read to its end. */
	const launch = async (client = 'frame-1', list = files) => {
		const page = await worker.fetch(`/machine/${computer.machine}/code/`, { navigate: true, resultingClientId: client });
		const html = await page.response.text();
		const bodies = [];
		for (const file of list) {
			const got = await worker.fetch(url(file), { clientId: client });
			bodies.push(await got.response.text());
			await got.settle();
		}
		return { page, html, bodies, status: page.response.status };
	};
	return { storage, computer, worker, host, url, launch };
}

const generationOf = (storage, machine = MACHINE) => [...storage.caches.keys()].filter(name => name.startsWith(`volt-wb-${machine}-`));

test('a first launch loads through the computer and keeps the page and every file', async () => {
	const { storage, computer, host, worker, launch } = await browser();
	const first = await launch();
	await first.page.settle();
	assert.equal(first.status, 200);
	assert.deepEqual(computer.requests, ['GET /code/', ...FILES.map(file => `GET /code/oss-dev/static/${file}`)]);
	assert.deepEqual(generationOf(storage), ['volt-wb-w1a2b3c-dev-0.0.9']);
	assert.deepEqual(storage.urls('volt-wb-w1a2b3c-dev-0.0.9'), [WORKBENCH, ...FILES.map(file => `/machine/${MACHINE}/code/oss-dev/static/${file}`)].sort());
	assert.deepEqual(await worker.message({ type: 'volt-machine-kept', machine: MACHINE }), { page: true, build: { id: 'dev-0.0.9', immutable: false, segment: 'oss-dev' } });
	host.close();
});

test('a repeat launch takes everything from the browser: nothing goes over the connection before it is up', async () => {
	const { storage, computer, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();

	// The browser stopped the worker; the page is opened again and the connection is not up yet.
	const worker = await startWorker('machine/sw.mjs', storage);
	const again = new HostPage(worker, computer);
	again.connected = false;
	again.offer();
	await settled();
	computer.requests.length = 0;

	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	assert.equal(page.response.status, 200);
	assert.match(await page.response.text(), /vscode-workbench-web-configuration/);
	for (const file of FILES) {
		const got = await worker.fetch(`/machine/${MACHINE}/code/oss-dev/static/${file}`, { clientId: 'frame-2' });
		assert.equal(got.response.status, 200);
		assert.equal(await got.response.text(), computer.files.get(file).body);
	}
	await settled();
	assert.deepEqual(computer.requests, [], 'kept files are not asked for again');
	const stats = await worker.message({ type: 'volt-machine-stats', machine: MACHINE });
	assert.equal(stats.kept, FILES.length);
	assert.equal(stats.link, 0);
	assert.equal(stats.pageKept, true);

	// The connection comes up: the page as it is now, and which files changed. No file again.
	again.connect();
	await page.settle();
	assert.deepEqual(computer.requests, ['GET /code/', 'POST /code/static-check']);
	assert.deepEqual(again.told, [], 'nothing changed: the page is told nothing');
	again.close();
});

test('a release is never asked after: its files do not change', async () => {
	const computer = new FakeComputer({ machine: MACHINE, version: '0.0.9', commit: 'ccac2c9b28e1aa00', quality: 'stable' });
	const { storage, host, launch } = await browser({ computer });
	await (await launch()).page.settle();
	host.close();
	assert.deepEqual(generationOf(storage), ['volt-wb-w1a2b3c-0.0.9-ccac2c9b28e1']);

	const worker = await startWorker('machine/sw.mjs', storage);
	const again = new HostPage(worker, computer);
	again.offer();
	await settled();
	computer.requests.length = 0;
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	await page.response.text();
	await page.settle();
	assert.deepEqual(computer.requests, ['GET /code/'], 'only the page is asked for again');
	again.close();
});

test('other pages under a computer do not say which build it is (the cache is not thrown away by them)', async () => {
	const files = [...FILES, 'out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html'];
	const { storage, computer, worker, host, url, launch } = await browser({ files });
	computer.write('out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html', '<!doctype html><html><head></head><body>the extension host</body></html>');
	await (await launch('frame-1', FILES)).page.settle();

	// The extension host's frame: a page of its own, under the computer's path, with a random id.
	const frame = await worker.fetch(`${url('out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html')}?vscodeWebWorkerExtHostId=abc-1`, { navigate: true, resultingClientId: 'exthost-1' });
	assert.match(await frame.response.text(), /the extension host/);
	await frame.settle();
	// A previewed app's page, through the computer's proxy.
	const preview = await worker.fetch(`/machine/${MACHINE}/proxy/5173/`, { navigate: true, resultingClientId: 'preview-1' });
	await preview.response.text();
	await preview.settle();

	assert.deepEqual(generationOf(storage), ['volt-wb-w1a2b3c-dev-0.0.9'], 'one generation, the workbench\'s');
	assert.equal(storage.urls('volt-wb-w1a2b3c-dev-0.0.9').length, FILES.length + 2, 'the page, its files, and the frame\'s file once');

	// The same frame file with another id is the same file: not asked for, not kept again.
	computer.requests.length = 0;
	const again = await worker.fetch(`${url('out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html')}?vscodeWebWorkerExtHostId=abc-2`, { navigate: true, resultingClientId: 'exthost-2' });
	assert.match(await again.response.text(), /the extension host/);
	await again.settle();
	assert.deepEqual(computer.requests, []);
	assert.equal(storage.urls('volt-wb-w1a2b3c-dev-0.0.9').length, FILES.length + 2);
	host.close();
});

test('a dev build\'s changed file is the only one fetched again, and the page is told', async () => {
	const { storage, computer, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();
	computer.write('out/vs/base/common/strings.js', '// rebuilt');

	const worker = await startWorker('machine/sw.mjs', storage);
	const again = new HostPage(worker, computer);
	again.offer();
	await settled();
	computer.requests.length = 0;
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	await page.response.text();
	await page.settle();
	assert.deepEqual(computer.requests, ['GET /code/', 'POST /code/static-check', 'GET /code/oss-dev/static/out/vs/base/common/strings.js']);
	assert.deepEqual(again.told, [{ type: 'volt-machine-update', machine: MACHINE, reason: 'files' }]);
	const got = await worker.fetch(`/machine/${MACHINE}/code/oss-dev/static/out/vs/base/common/strings.js`, { clientId: 'frame-2' });
	assert.equal(await got.response.text(), '// rebuilt');
	again.close();
});

test('a Volt from before "which files changed" is asked after each file, and only changed ones are fetched', async () => {
	const { storage, computer, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();
	computer.noCheck = true;
	computer.write('out/media/codicon.ttf', 'new font');

	const worker = await startWorker('machine/sw.mjs', storage);
	const again = new HostPage(worker, computer);
	again.offer();
	await settled();
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	await page.response.text();
	await page.settle();
	assert.deepEqual(again.told, [{ type: 'volt-machine-update', machine: MACHINE, reason: 'files' }]);
	const kept = await (await storage.open('volt-wb-w1a2b3c-dev-0.0.9')).match(`/machine/${MACHINE}/code/oss-dev/static/out/media/codicon.ttf`);
	assert.equal(await kept.text(), 'new font');
	again.close();
});

test('the computer\'s settings changed: the new page is kept and the page is told', async () => {
	const { storage, computer, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();
	computer.settings = { 'workbench.colorTheme': 'Volt Light' };

	const worker = await startWorker('machine/sw.mjs', storage);
	const again = new HostPage(worker, computer);
	again.offer();
	await settled();
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	assert.doesNotMatch(await page.response.text(), /Volt Light/, 'this launch started from the page that was kept');
	await page.settle();
	assert.deepEqual(again.told, [{ type: 'volt-machine-update', machine: MACHINE, reason: 'page' }]);
	const next = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-3' });
	assert.match(await next.response.text(), /Volt Light/);
	await next.settle();
	again.close();
});

test('a new Volt on the computer is a new generation beside the old one, which goes once no page runs on it', async t => {
	const computer = new FakeComputer({ machine: MACHINE, version: '0.0.9', commit: 'aaaaaaaaaaaa1111', quality: 'stable' });
	const { storage, host, worker, launch } = await browser({ computer });
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await (await launch('frame-old')).page.settle();
	const old = 'volt-wb-w1a2b3c-0.0.9-aaaaaaaaaaaa';
	assert.deepEqual(generationOf(storage), [old]);

	// The computer is updated while the page is open. The open page asks for a file of its own build.
	const oldFile = `/machine/${MACHINE}/code/stable-aaaaaaaaaaaa1111/static/${FILES[1]}`;
	const oldBody = computer.files.get(FILES[1]).body;
	computer.build = { version: '0.1.0', commit: 'bbbbbbbbbbbb2222', quality: 'stable' };
	for (const file of FILES) {
		computer.write(file, `// 0.1.0 ${file}`);
	}
	worker.openWindow('frame-old', WORKBENCH);

	// Another tab opens the computer: it starts from the kept page, and the worker learns of the new build.
	const second = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-new' });
	assert.match(await second.response.text(), /aaaaaaaaaaaa1111/, 'started from what was kept');
	await second.settle();
	assert.deepEqual(host.told, [{ type: 'volt-machine-update', machine: MACHINE, reason: 'build' }]);
	const next = 'volt-wb-w1a2b3c-0.1.0-bbbbbbbbbbbb';
	assert.deepEqual(generationOf(storage).sort(), [old, next].sort(), 'both generations, side by side');

	// The old page still gets its own build's file, from its own generation: never the new build's under the old name.
	computer.requests.length = 0;
	const stillOld = await worker.fetch(oldFile, { clientId: 'frame-old' });
	assert.equal(await stillOld.response.text(), oldBody);
	assert.deepEqual(computer.requests, []);

	// The page loads again: the new build's page, and its files are kept in the new generation.
	worker.openWindow('frame-new', WORKBENCH);
	const reloaded = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-new' });
	assert.match(await reloaded.response.text(), /bbbbbbbbbbbb2222/);
	const fresh = await worker.fetch(`/machine/${MACHINE}/code/stable-bbbbbbbbbbbb2222/static/${FILES[1]}`, { clientId: 'frame-new' });
	assert.equal(await fresh.response.text(), `// 0.1.0 ${FILES[1]}`);
	await fresh.settle();
	await reloaded.settle();

	// While the old page is open its generation stays; once it closed, it goes.
	t.mock.timers.tick(25_000);
	await settled();
	assert.deepEqual(generationOf(storage).sort(), [old, next].sort());
	worker.closeWindow('frame-old');
	const after = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-new' });
	await after.response.text();
	await after.settle();
	t.mock.timers.tick(25_000);
	await settled();
	assert.deepEqual(generationOf(storage), [next]);
	host.close();
});

test('a file cut short by a dropped connection is not kept', async () => {
	const { storage, computer, worker, host, url } = await browser();
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-1' });
	await page.response.text();
	await page.settle();

	computer.dropAfter = 100;
	const cut = await worker.fetch(url(FILES[1]), { clientId: 'frame-1' });
	await assert.rejects(cut.response.text(), 'the page sees the failure');
	await cut.settle();
	assert.equal(await (await storage.open('volt-wb-w1a2b3c-dev-0.0.9')).match(url(FILES[1])), undefined);

	// The connection is back: the file is fetched whole, and kept.
	computer.dropAfter = undefined;
	const whole = await worker.fetch(url(FILES[1]), { clientId: 'frame-1' });
	assert.equal(await whole.response.text(), computer.files.get(FILES[1]).body);
	await whole.settle();
	assert.ok(await (await storage.open('volt-wb-w1a2b3c-dev-0.0.9')).match(url(FILES[1])));
	host.close();
});

test('an answer shorter than the computer said is not kept', async () => {
	const { storage, computer, worker, host, url } = await browser();
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-1' });
	await page.response.text();
	await page.settle();
	computer.shortBy = 10;
	const got = await worker.fetch(url(FILES[2]), { clientId: 'frame-1' });
	await got.response.text();
	await got.settle();
	assert.equal(await (await storage.open('volt-wb-w1a2b3c-dev-0.0.9')).match(url(FILES[2])), undefined);
	host.close();
});

test('a full browser: Volt still loads, older copies make room, and the page is told once', async () => {
	const storage = new FakeCacheStorage();
	// Another computer's generation, left from before.
	const other = new FakeComputer({ machine: 'wffffff' });
	const first = await browser({ storage, computer: other });
	await (await first.launch()).page.settle();
	first.host.close();
	assert.equal(generationOf(storage, 'wffffff').length, 1);

	// Room for this computer's page and two of its files, and only once the other computer's copy is gone.
	storage.quota = 5000;
	assert.ok(storage.used() > storage.quota);
	const { computer, host, launch } = await browser({ storage });
	const loaded = await launch();
	await loaded.page.settle();
	assert.equal(loaded.status, 200);
	assert.deepEqual(loaded.bodies, FILES.map(file => computer.files.get(file).body), 'every file reached the page');
	assert.deepEqual(generationOf(storage, 'wffffff'), [], 'the other computer\'s copy made room');
	assert.ok(storage.used() <= storage.quota);
	assert.ok(storage.urls('volt-wb-w1a2b3c-dev-0.0.9').length >= 2, 'what fitted was kept');
	assert.deepEqual(host.told, [{ type: 'volt-storage-full' }]);
	host.close();
});

test('the computer signed this browser out: the kept page does not stand in for it', async () => {
	const { storage, computer, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();
	computer.signedOut = true;

	const worker = await startWorker('machine/sw.mjs', storage);
	const again = new HostPage(worker, computer);
	again.offer();
	await settled();
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	await page.response.text();
	await page.settle();
	assert.deepEqual(again.told, [{ type: 'volt-machine-update', machine: MACHINE, reason: 'gone' }]);
	assert.deepEqual(await worker.message({ type: 'volt-machine-kept', machine: MACHINE }), { page: false, build: { id: 'dev-0.0.9', immutable: false, segment: 'oss-dev' } });
	// The next load shows what the computer says (its sign-in), and the program files are still here.
	const next = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-3' });
	assert.equal(next.response.status, 302);
	assert.equal(storage.urls('volt-wb-w1a2b3c-dev-0.0.9').length, FILES.length);
	again.close();
});

test('no answer from the connection says nothing about the page: what is kept stays', async t => {
	const { storage, computer, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();

	// The page is open but nothing holds the computer (the host page is gone).
	const worker = await startWorker('machine/sw.mjs', storage);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-2' });
	assert.equal(page.response.status, 200);
	await page.response.text();
	await settled();
	t.mock.timers.tick(11_000);
	await settled();
	t.mock.timers.tick(11_000);
	await page.settle();
	assert.deepEqual(computer.requests.slice(FILES.length + 1), []);
	assert.deepEqual(await worker.message({ type: 'volt-machine-kept', machine: MACHINE }), { page: true, build: { id: 'dev-0.0.9', immutable: false, segment: 'oss-dev' } });
});

test('what an older worker or an interrupted update left is cleared when this one takes over', async () => {
	const { storage, host, launch } = await browser();
	await (await launch()).page.settle();
	host.close();
	// Leftovers: a generation the computer is not on, and one of a computer nothing is known about.
	await (await storage.open('volt-wb-w1a2b3c-dev-0')).put('/machine/w1a2b3c/code/oss-dev/static/out/a.js', new Response('old'));
	await (await storage.open('volt-wb-w999999-0.0.1-abc')).put('/machine/w999999/code/', new Response('orphan'));
	await (await storage.open('volt-connect-123')).put('/connect', new Response('the page\'s own worker keeps this'));

	const worker = await startWorker('machine/sw.mjs', storage);
	await worker.activate();
	assert.deepEqual([...storage.caches.keys()].sort(), ['volt-connect-123', 'volt-wb-meta', 'volt-wb-w1a2b3c-dev-0.0.9']);
});

test('sign-out forgets the pages and keeps the program files; "Clear kept files" forgets everything', async () => {
	const { storage, worker, host, launch } = await browser();
	await (await launch()).page.settle();
	assert.deepEqual(await worker.message({ type: 'volt-forget', what: 'pages' }), { ok: true });
	assert.deepEqual(storage.urls('volt-wb-w1a2b3c-dev-0.0.9'), FILES.map(file => `/machine/${MACHINE}/code/oss-dev/static/${file}`).sort());
	assert.equal((await worker.message({ type: 'volt-machine-kept', machine: MACHINE })).page, false);

	assert.deepEqual(await worker.message({ type: 'volt-forget', what: 'all' }), { ok: true });
	assert.deepEqual([...storage.caches.keys()], []);
	host.close();
});

test('a busy page is waited for: its request is not sent a second time', async t => {
	const { computer, worker, host } = await browser();
	t.mock.timers.enable({ apis: ['setTimeout'] });
	// The page's thread is busy for 9 seconds (it loads the workbench): longer than the worker waits for "accepted".
	let free;
	host.busy = new Promise(resolve => { free = resolve; });
	const pending = worker.fetch(`/machine/${MACHINE}/code/api/anything`, { method: 'POST', body: '{"once":true}', clientId: 'frame-1' });
	await settled();
	t.mock.timers.tick(4_100);
	await settled();
	t.mock.timers.tick(4_100);
	await settled();
	assert.equal(host.taken, 0, 'still waiting for the page, not given up on');
	free();
	const got = await pending;
	assert.equal(got.response.status, 200);
	await got.response.text();
	assert.equal(host.taken, 1);
	assert.deepEqual(computer.requests, ['POST /code/api/anything']);
	host.close();
});

test('a page that is gone is not waited for: the open page is asked', async t => {
	const { computer, worker, host } = await browser();
	t.mock.timers.enable({ apis: ['setTimeout'] });
	// The host page was loaded again: its old port goes nowhere.
	host.close();
	const reloaded = new HostPage(worker, computer, 'host-2');
	const pending = worker.fetch(`/machine/${MACHINE}/code/api/status`, { clientId: 'frame-1' });
	await settled();
	t.mock.timers.tick(4_100);
	await settled();
	const got = await pending;
	assert.equal(got.response.status, 200);
	await got.response.text();
	assert.deepEqual(computer.requests, ['GET /code/api/status']);
	reloaded.close();
});

test('API calls, writes and partial reads always go to the computer and are never kept', async () => {
	const { storage, computer, worker, host, url } = await browser();
	const page = await worker.fetch(WORKBENCH, { navigate: true, resultingClientId: 'frame-1' });
	await page.response.text();
	await page.settle();
	computer.requests.length = 0;
	for (const [path, init] of [
		[`/machine/${MACHINE}/code/api/workbench/session`, {}],
		[`/machine/${MACHINE}/api/usage`, {}],
		[url(FILES[0]), { method: 'POST', body: 'x' }],
		[url(FILES[3]), { headers: { Range: 'bytes=0-9' } }],
	]) {
		const got = await worker.fetch(path, { ...init, clientId: 'frame-1' });
		await got.response.text();
		await got.settle();
	}
	assert.equal(computer.requests.length, 4);
	assert.deepEqual(storage.urls('volt-wb-w1a2b3c-dev-0.0.9'), [WORKBENCH]);
	host.close();
});

test('each computer has its own copy: one computer\'s files are never given to another\'s page', async () => {
	const storage = new FakeCacheStorage();
	const first = await browser({ storage });
	await (await first.launch()).page.settle();
	first.host.close();

	const other = new FakeComputer({ machine: 'wbbbbbb' });
	for (const file of FILES) {
		other.write(file, `// the other computer's ${file}`);
	}
	const second = await browser({ storage, computer: other });
	const loaded = await second.launch();
	await loaded.page.settle();
	assert.deepEqual(loaded.bodies, FILES.map(file => `// the other computer's ${file}`));
	assert.equal(other.requests.length, FILES.length + 1, 'all of it came from that computer');
	assert.deepEqual(generationOf(storage, 'wbbbbbb'), ['volt-wb-wbbbbbb-dev-0.0.9']);
	second.host.close();
});

test('requests of the site itself are left to the network', async () => {
	const { worker, host } = await browser();
	assert.equal((await worker.fetch('/machine/sw.js')).response, undefined);
	assert.equal((await worker.fetch('/connect')).response, undefined);
	assert.equal((await worker.fetch('https://example.com/x.js')).response, undefined);
	host.close();
});
