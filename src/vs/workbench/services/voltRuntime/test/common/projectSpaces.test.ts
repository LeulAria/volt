/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { allSpaces, handleFromName, IVoltProjectSpace, IVoltProjectSpacePatch, MAX_SPACE_HANDLE, normalizeHandle, parseSpaces, readRootsNote, resolveProjectHandle, serializeSpaces, spaceIdOfProject, spaceReadRoots, uniqueHandle, updateSpace } from '../../common/projectSpaces.js';
import { PROJECT_SPACES_KEY, VoltProjectSpacesService } from '../../common/projectSpacesService.js';
import { IPathService } from '../../../path/common/pathService.js';
import { IVoltProjectRecord, IVoltSessionContextService } from '../../common/sessionContext.js';

function project(id: string, displayName: string, path = `/code/${id}`, scratch = false): IVoltProjectRecord {
	return { id, displayName, root: URI.file(path), ...(scratch ? { scratch } : {}) } as IVoltProjectRecord;
}

const handles = (spaces: readonly IVoltProjectSpace[]) => Object.fromEntries(spaces.map(space => [space.projectIds[0], space.handle]));

suite('Volt project spaces', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('handles are lower case, [a-z0-9-], and never only digits or a word the tools use', () => {
		assert.deepStrictEqual(
			['Shop Front 2.0', 'Café', '  --API--  ', '商店', '2024', 'All', 'x'.repeat(80)].map(handleFromName),
			['shop-front-2-0', 'cafe', 'api', 'project', 'project-2024', 'project-all', 'x'.repeat(MAX_SPACE_HANDLE)]);
		assert.deepStrictEqual(['#Shop', ' # ', ''].map(normalizeHandle), ['shop', undefined, undefined]);
		assert.strictEqual(uniqueHandle('shop', new Set(['shop', 'shop-2'])), 'shop-3');
		assert.strictEqual(uniqueHandle('x'.repeat(MAX_SPACE_HANDLE), new Set(['x'.repeat(MAX_SPACE_HANDLE)])).length, MAX_SPACE_HANDLE);
	});

	test('every listed project is a space, and a new project never renames an existing handle', () => {
		const first = [project('a', 'Shop'), project('s', 'Scratch', '/tmp/s', true)];
		assert.deepStrictEqual(allSpaces([], first), [{ id: spaceIdOfProject('a'), name: 'Shop', handle: 'shop', projectIds: ['a'], assets: [], trackers: [], defaults: {} }]);
		// The registry lists new projects first.
		assert.deepStrictEqual(handles(allSpaces([], [project('b', 'shop'), ...first])), { b: 'shop-2', a: 'shop' });
	});

	test('update stores only the edited space, keeps its id, and refuses what cannot be', () => {
		const projects = [project('a', 'Shop'), project('b', 'Docs')];
		const current = allSpaces([], projects);
		const id = spaceIdOfProject('a');
		const { stored, space } = updateSpace([], current, id, { name: ' Store ', handle: '#Store Front', projectIds: ['a', 'b', 'b'], assets: [URI.file('/x/brand.pdf'), URI.file('/x/brand.pdf')] });
		assert.strictEqual(stored.length, 1);
		assert.deepStrictEqual([space.id, space.name, space.handle, space.projectIds, space.assets.map(String)], [id, 'Store', 'store-front', ['a', 'b'], ['file:///x/brand.pdf']]);
		assert.deepStrictEqual(handles(allSpaces(stored, projects)), { a: 'store-front', b: 'docs' });
		assert.throws(() => updateSpace([], current, id, { handle: 'docs' }), /already the handle of Docs/);
		assert.throws(() => updateSpace([], current, id, { handle: '#' }), /Enter a handle/);
		assert.throws(() => updateSpace([], current, id, { name: '  ' }), /Enter a name/);
		assert.throws(() => updateSpace([], current, id, { projectIds: ['b'] }), /default folder/);
		assert.throws(() => updateSpace([], current, 'space-gone', { name: 'x' }), /no longer/);
	});

	test('credential folders and what is not a file here are refused, as a folder and as an asset', () => {
		const projects = [project('a', 'Shop'), project('k', 'Keys', '/data/me/.aws'), project('b', 'Docs')];
		const current = allSpaces([], projects);
		const host = { home: '/data/me', project: (id: string) => projects.find(candidate => candidate.id === id) };
		const update = (patch: IVoltProjectSpacePatch) => updateSpace([], current, spaceIdOfProject('a'), patch, host);
		for (const path of ['/data/me/.ssh', '/data/me/.ssh/id_ed25519', '/data/me/.SSH', '/data/me/.aws', '/data/me/.gnupg', '/data/me/.config/gh', '/data/me/Library/Keychains', '/Users/other/.ssh', '/code/x/.env']) {
			assert.throws(() => update({ assets: [URI.file('/x/ok.pdf'), URI.file(path)] }), /holds credentials/, path);
		}
		assert.throws(() => update({ projectIds: ['a', 'k'] }), /holds credentials/);
		for (const uri of ['https://example.com/a.pdf', 'vscode-remote://ssh/x', 'untitled:x', 'file://server/share']) {
			assert.throws(() => update({ assets: [URI.parse(uri)] }), /is not a file or folder on this computer/, uri);
		}
		assert.deepStrictEqual(update({ projectIds: ['a', 'b'], assets: [URI.file('/data/me/.config/theme'), URI.file('/data/me/docs')] }).space.assets.length, 2);
	});

	test('storage round-trips, and a broken entry does not cost the others', () => {
		const { stored } = updateSpace([], allSpaces([], [project('a', 'Shop')]), spaceIdOfProject('a'), {
			assets: [URI.file('/x/brand.pdf')], trackers: [{ tracker: 'github', scope: 'me/shop' }], defaults: { model: 'm', machine: 'big' },
		});
		assert.strictEqual(serializeSpaces(parseSpaces(serializeSpaces(stored))), serializeSpaces(stored));
		assert.deepStrictEqual(parseSpaces('{nope'), []);
		const mixed = JSON.stringify([null, { name: 'no folder' }, { projectIds: ['a'], handle: 'Shop!', defaults: { accessLevel: 'root' } }, { projectIds: ['b'], handle: 'shop' }]);
		assert.deepStrictEqual(parseSpaces(mixed).map(space => [space.projectIds[0], space.handle, space.defaults]), [['a', 'shop', {}], ['b', 'shop-2', {}]]);
	});

	test('read roots: the other folders and assets on this disk, not what the default folder holds', () => {
		const projects = new Map([project('a', 'Shop'), project('b', 'Docs')].map(entry => [entry.id, entry]));
		const [shop] = allSpaces([], [...projects.values()]);
		const roots = spaceReadRoots({
			...shop, projectIds: ['a', 'b', 'gone'],
			assets: [URI.file('/code/a/readme.md'), URI.file('/x/brand.pdf'), URI.file('/code/b'), URI.parse('vscode-remote://ssh/x')],
		}, id => projects.get(id));
		assert.deepStrictEqual(roots.map(root => root.path), ['/code/b', '/x/brand.pdf']);
		assert.ok(readRootsNote(roots)?.text.includes('do not change them'));
		assert.strictEqual(readRootsNote([]), undefined);
	});

	suite('#handle', () => {
		const spaces = allSpaces([], [project('w', 'Shop Web'), project('a', 'Shop API'), project('v', 'Volt')]);
		const resolve = (text: string) => {
			const { space, rest, handle, candidates } = resolveProjectHandle(spaces, text);
			return { space: space?.handle, rest, handle, candidates: candidates.map(candidate => candidate.handle) };
		};

		test('a whole handle resolves, in any case, and leaves the rest of the text', () => {
			for (const [text, rest] of [
				['#volt fix the cart', 'fix the cart'],
				['#Volt: fix the cart', 'fix the cart'],
				['fix the cart in #volt', 'fix the cart in'],
				['fix the cart in #volt.', 'fix the cart in .'],
				['fix (#volt) now', 'fix () now'],
				['#nope or #volt', '#nope or'],
				['#12 in #volt', '#12 in'],
				['`#shop-web` in #volt', '`#shop-web` in'],
				['a stray ` here\n\n#volt and ` there', 'a stray ` here\n\nand ` there'],
			]) {
				assert.deepStrictEqual(resolve(text), { space: 'volt', rest, handle: text.includes('#Volt') ? 'Volt' : 'volt', candidates: [] }, text);
			}
		});

		test('an unknown handle resolves nothing and names itself', () => {
			assert.deepStrictEqual(resolve('#nope fix it'), { space: undefined, rest: '#nope fix it', handle: 'nope', candidates: [] });
		});

		test('a prefix never resolves, not even a unique one: its candidates are offered', () => {
			assert.deepStrictEqual(resolve('#shop fix it'), { space: undefined, rest: '#shop fix it', handle: 'shop', candidates: ['shop-web', 'shop-api'] });
			assert.deepStrictEqual(resolve('#vol fix it'), { space: undefined, rest: '#vol fix it', handle: 'vol', candidates: ['volt'] });
		});

		test('nothing inside code, a URL, a path or a longer word', () => {
			for (const text of [
				'run `git log #volt` now', 'a ``b ` #volt`` c', 'run `git log\n#volt` now', '```\n#volt\n```', 'see:\n~~~sh\n#volt', 'https://example.com/a #', 'https://example.com/#volt', 'www.example.com/(#volt',
				'issue #123', 'C#volt', 'a#volt', '##volt', '#volt/src', '#volt.css', '#volt_x', '# volt', '',
			]) {
				assert.deepStrictEqual(resolve(text), { space: undefined, rest: text, handle: undefined, candidates: [] }, text);
			}
		});
	});

	test('the service: derived until edited, then stored; a chat reads its space\'s other folders', async () => {
		const storage = store.add(new InMemoryStorageService());
		const changedProjects = store.add(new Emitter<void>());
		const projects = [project('a', 'Shop'), project('b', 'Docs')];
		const context = {
			onDidChangeProjects: changedProjects.event,
			get projects() { return projects; },
			getProject: (id: string) => projects.find(candidate => candidate.id === id),
			bindingFor: (chat: string) => chat === 'chat' ? { projectId: 'a' } : undefined,
		} as unknown as IVoltSessionContextService;
		const paths = { userHome: () => URI.file('/data/me') } as unknown as IPathService;
		const service = store.add(new VoltProjectSpacesService(storage, context, paths));
		assert.strictEqual(service.spaceOfChat('chat')?.handle, 'shop');
		assert.deepStrictEqual(service.readRootsOfChat('chat'), []);
		assert.strictEqual(storage.get(PROJECT_SPACES_KEY, StorageScope.APPLICATION), undefined, 'nothing stored for a derived space');
		let changes = 0;
		store.add(service.onDidChange(() => changes++));
		await service.update(spaceIdOfProject('a'), { projectIds: ['a', 'b'] });
		assert.strictEqual(changes, 1);
		await assert.rejects(service.update(spaceIdOfProject('a'), { assets: [URI.file('/data/me/.ssh')] }), /holds credentials/);
		assert.strictEqual(changes, 1, 'nothing stored');
		assert.deepStrictEqual(service.readRootsOfChat('chat').map(root => root.path), ['/code/b']);
		assert.deepStrictEqual(service.readRootsOfChat('other'), []);
		projects.unshift(project('c', 'Shop'));
		changedProjects.fire();
		assert.deepStrictEqual(handles(service.spaces), { c: 'shop-2', a: 'shop', b: 'docs' });
		assert.strictEqual(service.resolveHandle('#docs write it').space?.projectIds[0], 'b');
		assert.strictEqual(store.add(new VoltProjectSpacesService(storage, context, paths)).spaceOfProject('a')?.projectIds.length, 2, 'read back');
	});
});
