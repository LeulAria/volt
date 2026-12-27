/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { mkdir, mkdtemp, realpath, rename, rm, stat, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { currentArtifactVersion, IVoltArtifact, IVoltArtifactsChange } from '../../common/voltArtifacts.js';
import { VoltArtifactStore } from '../../node/voltArtifactStore.js';

suite('VoltArtifactStore', function () {

	this.timeout(30_000);
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	let project: string;
	let store: VoltArtifactStore;
	let clock = 1_700_000_000;

	const open = () => disposables.add(new VoltArtifactStore(join(root, 'store'), new NullLogService()));
	const numbers = (artifact: IVoltArtifact) => artifact.versions.map(version => version.versionNumber);
	const contents = (artifact: IVoltArtifact) => artifact.versions.map(version => readFileSync(version.storagePath, 'utf8'));
	const objects = () => readdirSync(join(root, 'store', 'objects'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length;

	/** Writes a file with a new write time, as a later turn would. */
	async function write(name: string, content: string | Buffer): Promise<string> {
		const path = join(project, name);
		await mkdir(join(path, '..'), { recursive: true });
		await writeFile(path, content);
		clock += 10;
		await utimes(path, clock, clock);
		return path;
	}

	async function capture(path: string, sessionId = 'agent-1', messageId = 'm1', changeDescription?: string): Promise<IVoltArtifact> {
		const result = await store.capture({ path, rootPath: project, origin: 'agent', sessionId, messageId, changeDescription });
		assert.ok(result);
		return result.artifact;
	}

	async function threeVersions(): Promise<{ path: string; artifact: IVoltArtifact }> {
		const path = await write('docs/Proposal.pdf', 'one');
		await capture(path, 'agent-1', 'm1');
		await write('docs/Proposal.pdf', 'two');
		await capture(path, 'agent-1', 'm2', 'Updated executive summary');
		await write('docs/Proposal.pdf', 'three');
		return { path, artifact: await capture(path, 'agent-2', 'm3', 'Final revision') };
	}

	setup(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), 'volt-artifacts-')));
		project = join(root, 'project');
		await mkdir(project);
		store = open();
	});

	teardown(async () => {
		await rm(root, { recursive: true, force: true });
	});

	test('a changed file gets a new version, and the earlier ones keep their bytes', async () => {
		const { path, artifact } = await threeVersions();
		assert.deepStrictEqual(numbers(artifact), [1, 2, 3]);
		assert.deepStrictEqual(contents(artifact), ['one', 'two', 'three']);
		const [first, second, third] = artifact.versions;
		assert.deepStrictEqual(
			{ name: artifact.name, kind: artifact.kind, path: artifact.originalPath, root: artifact.rootPath, session: artifact.sessionId, current: artifact.currentVersionId, updated: artifact.updatedAt },
			{ name: 'Proposal.pdf', kind: 'document', path, root: project, session: 'agent-1', current: third.id, updated: third.createdAt });
		assert.deepStrictEqual([first.parentVersionId, second.parentVersionId, third.parentVersionId], [undefined, first.id, second.id]);
		assert.deepStrictEqual(
			{ session: third.sessionId, message: third.messageId, description: third.changeDescription, size: third.size, mime: third.mimeType, hash: second.contentHash },
			{ session: 'agent-2', message: 'm3', description: 'Final revision', size: 5, mime: 'application/pdf', hash: '3fc4ccfe745870e2c0d99f71f30ff0656c8dedd41cc1d7d3d376b0dbe685e2f3' });
	});

	test('stored versions are read-only files', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const { artifact } = await threeVersions();
		assert.strictEqual((await stat(artifact.versions[0].storagePath)).mode & 0o222, 0);
	});

	test('the same content makes no version, however often it is written', async () => {
		const path = await write('report.md', 'same');
		await capture(path);
		await write('report.md', 'same');
		const again = await store.capture({ path, origin: 'agent' });
		assert.strictEqual(again?.version, undefined);
		assert.deepStrictEqual(numbers(again!.artifact), [1]);
	});

	test('equal content is stored once, across versions and artifacts', async () => {
		const a = await write('a.csv', 'x,y');
		await capture(a);
		await write('a.csv', 'x,z');
		await capture(a);
		await write('a.csv', 'x,y');
		const artifact = await capture(a);
		await capture(await write('b.csv', 'x,y'));
		assert.deepStrictEqual(numbers(artifact), [1, 2, 3]);
		assert.strictEqual(artifact.versions[0].storagePath, artifact.versions[2].storagePath);
		assert.strictEqual(objects(), 2);
	});

	test('binary content comes back byte for byte', async () => {
		const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, index) => (index * 7919) % 256));
		const artifact = await capture(await write('clip.mp4', bytes));
		assert.ok(readFileSync(artifact.versions[0].storagePath).equals(bytes));
	});

	test('what a file held before the agent is its first version', async () => {
		const path = await write('Budget.xlsx', 'after');
		const result = await store.capture({ path, rootPath: project, origin: 'agent', sessionId: 'agent-1', before: { text: 'before' } });
		assert.deepStrictEqual(contents(result!.artifact), ['before', 'after']);
		assert.deepStrictEqual(result!.artifact.versions.map(version => version.origin), ['original', 'agent']);
	});

	test('a file written again with what it held before is not an artifact', async () => {
		const path = await write('Budget.xlsx', 'same');
		assert.strictEqual(await store.capture({ path, origin: 'agent', before: { text: 'same' } }), undefined);
		assert.strictEqual((await store.list()).length, 0);
	});

	test('a held copy keeps what a turn overwrites', async () => {
		const path = await write('movie.mp4', 'old');
		const held = await store.hold(path);
		await write('movie.mp4', 'new');
		const result = await store.capture({ path, origin: 'agent', before: { path: held! } });
		assert.deepStrictEqual(contents(result!.artifact), ['old', 'new']);
		await store.release([held!, path]);
		assert.deepStrictEqual([existsSync(held!), existsSync(path)], [false, true]);
	});

	test('restoring makes a new version and leaves the history alone', async () => {
		const { path, artifact } = await threeVersions();
		const restored = await store.restore(artifact.id, artifact.versions[0].id);
		assert.deepStrictEqual(numbers(restored), [1, 2, 3, 4]);
		assert.deepStrictEqual(contents(restored), ['one', 'two', 'three', 'one']);
		assert.strictEqual(readFileSync(path, 'utf8'), 'one');
		const current = currentArtifactVersion(restored);
		assert.deepStrictEqual([current.origin, current.restoredFrom, current.parentVersionId], ['restore', 1, artifact.versions[2].id]);
		// The restored file is known: a turn that ends now sees no change in it.
		assert.strictEqual((await store.capture({ path, origin: 'agent' }))?.version, undefined);
		// It can be written again, though the stored copy it came from is read-only.
		await writeFile(path, 'four');
	});

	test('restoring keeps an edit no version has yet', async () => {
		const { path, artifact } = await threeVersions();
		await write('docs/Proposal.pdf', 'edited by hand');
		const restored = await store.restore(artifact.id, artifact.versions[1].id);
		assert.deepStrictEqual(contents(restored), ['one', 'two', 'three', 'edited by hand', 'two']);
		assert.strictEqual(readFileSync(path, 'utf8'), 'two');
	});

	test('restoring brings back a file deleted from the project', async () => {
		const { path, artifact } = await threeVersions();
		await rm(path);
		const restored = await store.restore(artifact.id, artifact.currentVersionId);
		assert.deepStrictEqual(numbers(restored), [1, 2, 3]);
		assert.strictEqual(readFileSync(path, 'utf8'), 'three');
	});

	test('a damaged stored copy is not restored', async () => {
		const { path, artifact } = await threeVersions();
		await rm(artifact.versions[0].storagePath, { force: true });
		await writeFile(artifact.versions[0].storagePath, 'garbage');
		await assert.rejects(store.restore(artifact.id, artifact.versions[0].id), /damaged/);
		assert.strictEqual(readFileSync(path, 'utf8'), 'three');
	});

	test('deleting a version leaves the others, the current one and the numbering', async () => {
		const { path, artifact } = await threeVersions();
		const left = await store.deleteVersion(artifact.id, artifact.versions[1].id);
		assert.deepStrictEqual([numbers(left), contents(left), left.currentVersionId], [[1, 3], ['one', 'three'], artifact.currentVersionId]);
		assert.strictEqual(existsSync(artifact.versions[1].storagePath), false);
		// The reply that made it still knows its file.
		assert.deepStrictEqual(left.deletedVersions, [{ versionNumber: 2, sessionId: 'agent-1', messageId: 'm2' }]);
		assert.strictEqual(readFileSync(path, 'utf8'), 'three');
		await write('docs/Proposal.pdf', 'four');
		assert.deepStrictEqual(numbers(await capture(path)), [1, 3, 4]);
	});

	test('deleting the newest historical version does not give its number out again', async () => {
		const { path, artifact } = await threeVersions();
		const restored = await store.restore(artifact.id, artifact.versions[0].id);
		await store.deleteVersion(artifact.id, artifact.versions[2].id);
		await write('docs/Proposal.pdf', 'five');
		assert.deepStrictEqual(numbers(await capture(path)), [1, 2, 4, 5]);
		assert.strictEqual(restored.versions.length, 4);
	});

	test('deleting a version keeps content another version has', async () => {
		const { artifact } = await threeVersions();
		const restored = await store.restore(artifact.id, artifact.versions[0].id);
		const left = await store.deleteVersion(artifact.id, artifact.versions[0].id);
		assert.deepStrictEqual(contents(left), ['two', 'three', 'one']);
		assert.strictEqual(restored.versions[0].storagePath, currentArtifactVersion(left).storagePath);
	});

	test('the current version cannot be deleted', async () => {
		const { artifact } = await threeVersions();
		await assert.rejects(store.deleteVersion(artifact.id, artifact.currentVersionId), /current version/);
	});

	test('deleting an artifact removes its history and leaves the file', async () => {
		const { path, artifact } = await threeVersions();
		const changes: IVoltArtifactsChange[] = [];
		disposables.add(store.onDidChange(change => changes.push(change)));
		await store.deleteArtifact(artifact.id);
		assert.deepStrictEqual([await store.list(), objects(), existsSync(path)], [[], 0, true]);
		assert.deepStrictEqual(changes, [{ changed: [], removed: [artifact.id] }]);
	});

	test('concurrent changes become versions in order, none lost', async () => {
		const path = await write('notes.md', 'start');
		await capture(path);
		const seen = new Set<string>(['start']);
		await Promise.all(Array.from({ length: 12 }, async (_, index) => {
			const text = `edit ${index}`;
			await writeFile(path, text);
			await capture(path, `agent-${index}`);
		}));
		const [artifact] = await store.list();
		const kept = contents(artifact);
		kept.forEach(text => seen.add(text));
		assert.strictEqual(kept.at(-1), readFileSync(path, 'utf8'));
		assert.deepStrictEqual(numbers(artifact), kept.map((_, index) => index + 1));
		for (let index = 1; index < artifact.versions.length; index++) {
			assert.strictEqual(artifact.versions[index].parentVersionId, artifact.versions[index - 1].id);
			assert.notStrictEqual(kept[index], kept[index - 1]);
		}
	});

	test('two chats finding one new file at once make one artifact', async () => {
		const path = await write('shared.png', 'pixels');
		const results = await Promise.all(['agent-1', 'agent-2', 'agent-3'].map(sessionId => store.capture({ path, origin: 'agent', sessionId })));
		assert.strictEqual(new Set(results.map(result => result?.artifact.id)).size, 1);
		assert.strictEqual(results.filter(result => result?.version).length, 1);
	});

	test('the history survives a restart', async () => {
		const { path, artifact } = await threeVersions();
		await store.deleteVersion(artifact.id, artifact.versions[1].id);
		const before = await store.list();
		store = open();
		assert.deepStrictEqual(await store.list(), before);
		await write('docs/Proposal.pdf', 'four');
		assert.deepStrictEqual(numbers(await capture(path)), [1, 3, 4]);
	});

	test('an unreadable record does not take the others with it', async () => {
		await threeVersions();
		await writeFile(join(root, 'store', 'artifacts', 'broken.json'), '{ "version": 1, "arti');
		await writeFile(join(root, 'store', 'staging', 'half'), 'a crashed copy');
		store = open();
		assert.deepStrictEqual((await store.list()).map(artifact => artifact.name), ['Proposal.pdf']);
		assert.strictEqual(existsSync(join(root, 'store', 'staging', 'half')), false);
	});

	test('an edit made outside a turn is kept before the next one', async () => {
		const { artifact } = await threeVersions();
		await write('docs/Proposal.pdf', 'by the user');
		await store.reconcile(project);
		const [after] = await store.list();
		assert.deepStrictEqual([after.id, contents(after).at(-1), currentArtifactVersion(after).origin], [artifact.id, 'by the user', 'external']);
	});

	test('a moved file keeps its history', async () => {
		const { path, artifact } = await threeVersions();
		const to = join(project, 'docs', 'Offer.pdf');
		await rename(path, to);
		const moved = await capture(to);
		assert.deepStrictEqual([moved.id, moved.name, moved.originalPath, numbers(moved)], [artifact.id, 'Offer.pdf', to, [1, 2, 3]]);
	});

	test('renaming moves the file, keeps its type and refuses a name in use', async () => {
		const { path, artifact } = await threeVersions();
		await write('docs/Taken.pdf', 'other');
		await assert.rejects(store.rename(artifact.id, 'Taken'), /already exists/);
		await assert.rejects(store.rename(artifact.id, '../out.pdf'), /not a valid/);
		const renamed = await store.rename(artifact.id, 'Offer');
		assert.deepStrictEqual([renamed.name, existsSync(path), readFileSync(join(project, 'docs', 'Offer.pdf'), 'utf8')], ['Offer.pdf', false, 'three']);
		assert.deepStrictEqual(renamed.versions.map(version => version.fileName), ['Proposal.pdf', 'Proposal.pdf', 'Proposal.pdf']);
		assert.strictEqual((await store.capture({ path: renamed.originalPath, origin: 'agent' }))?.version, undefined);
	});

	test('a version is exported as a file of its own', async () => {
		const { artifact } = await threeVersions();
		const target = join(root, 'downloads', 'Proposal (v1).pdf');
		await store.exportVersion(artifact.id, artifact.versions[0].id, target);
		await writeFile(target, readFileSync(target, 'utf8') + '!');
		assert.strictEqual(readFileSync(target, 'utf8'), 'one!');
		assert.strictEqual(readFileSync(artifact.versions[0].storagePath, 'utf8'), 'one');
	});

	test('a scan finds what changed and leaves dependencies out', async () => {
		await write('old.pdf', 'old');
		const since = Date.now() - 50;
		for (const name of ['new.pdf', 'deep/er/chart.png', 'node_modules/pkg/readme.md', '.cache/x.png', 'src/index.ts', 'requirements.txt']) {
			await mkdir(join(project, name, '..'), { recursive: true });
			await writeFile(join(project, name), 'x');
		}
		const names = (await store.changedUnder(project, since)).map(path => path.slice(project.length + 1).replace(/\\/g, '/')).sort();
		// `old.pdf` was written just now too: its change time says so, whatever its write time was set to.
		assert.deepStrictEqual(names.filter(name => name !== 'old.pdf'), ['deep/er/chart.png', 'new.pdf']);
		assert.deepStrictEqual(await store.changedUnder(project, Date.now() + 60_000), []);
	});
});
