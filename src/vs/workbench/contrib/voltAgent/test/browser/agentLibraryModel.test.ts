/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILibraryItem, ILibrarySourceState, ILibraryTreeInput, ILibraryTreeNode, isLibraryEmpty, LIBRARY_PAGE_SIZE, LIBRARY_SOURCES, LibraryKind, libraryNodeAriaLabel, libraryNodeDetail, libraryNodeId, LibrarySourceId, librarySourcesToLoad, libraryTree } from '../../browser/home/agentLibraryModel.js';

suite('Agent library', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const item = (kind: LibraryKind, id: string, extra: Partial<ILibraryItem> = {}): ILibraryItem => ({ id, kind, label: id, open: () => { }, ...extra });
	const ready = (...items: ILibraryItem[]): ILibrarySourceState => ({ status: 'ready', items });
	const sourcesOf = (given: Partial<Record<LibrarySourceId, ILibrarySourceState>>, rest: ILibrarySourceState = ready()) =>
		Object.fromEntries(LIBRARY_SOURCES.map(source => [source, given[source] ?? rest])) as Record<LibrarySourceId, ILibrarySourceState>;
	/** The tree as indented row ids. */
	const rows = (input: ILibraryTreeInput) => {
		const lines: string[] = [];
		const walk = (nodes: readonly ILibraryTreeNode[], depth: number) => nodes.forEach(({ node, children }) => {
			lines.push(`${'  '.repeat(depth)}${libraryNodeId(node)}`);
			walk(children ?? [], depth + 1);
		});
		walk(libraryTree(input), 0);
		return lines;
	};

	test('files each kind under its heading and hides the empty ones', () => {
		assert.deepStrictEqual(rows({
			sources: sourcesOf({
				artifacts: ready(item('image', 'logo'), item('document', 'brief')),
				notes: ready(item('note', 'plan')),
				customize: ready(item('mcp', 'github'), item('skill', 'review')),
			})
		}), [
			'heading:made',
			'  kind:document',
			'    item:document:brief',
			'  kind:note',
			'    item:note:plan',
			'  kind:image',
			'    item:image:logo',
			'heading:connected',
			'  kind:mcp',
			'    item:mcp:github',
			'heading:installed',
			'  kind:skill',
			'    item:skill:review',
		]);
	});

	test('lists made items newest first and the rest by name', () => {
		assert.deepStrictEqual(rows({
			sources: sourcesOf({
				notes: ready(item('note', 'old', { updatedAt: 1 }), item('note', 'new', { updatedAt: 2 })),
				customize: ready(item('skill', 'b'), item('skill', 'a')),
			})
		}).filter(line => line.includes('item:')).map(line => line.trim()), ['item:note:new', 'item:note:old', 'item:skill:a', 'item:skill:b']);
	});

	test('a heading not read yet has no rows, and says it is loading only when that takes long', () => {
		const sources = sourcesOf({ artifacts: { status: 'loading', items: [] } }, { status: 'idle', items: [] });
		assert.deepStrictEqual(rows({ sources }), ['heading:made', 'heading:connected', 'heading:installed']);
		assert.deepStrictEqual(rows({ sources, showLoading: true }), ['heading:made', '  loading:made', 'heading:connected', 'heading:installed']);
	});

	test('a read that failed offers a retry and keeps what was there', () => {
		assert.deepStrictEqual(rows({ sources: sourcesOf({ notes: { status: 'error', items: [item('note', 'n')] } }) }).slice(0, 4), [
			'heading:made', '  kind:note', '    item:note:n', '  error:made:notes',
		]);
	});

	test('reading again keeps the rows without a loading row', () => {
		assert.deepStrictEqual(rows({ sources: sourcesOf({ notes: { status: 'loading', items: [item('note', 'n')] } }), showLoading: true }).slice(0, 4), [
			'heading:made', '  kind:note', '    item:note:n', 'heading:connected',
		]);
	});

	test('a heading with nothing in it says so', () => {
		assert.deepStrictEqual(rows({ sources: sourcesOf({}) }), [
			'heading:made', '  empty:made', 'heading:connected', '  empty:connected', 'heading:installed', '  empty:installed',
		]);
	});

	test('shows a page of a long kind, then more', () => {
		const sources = sourcesOf({ notes: ready(...Array.from({ length: LIBRARY_PAGE_SIZE + 5 }, (_, i) => item('note', `n${i}`))) });
		const noteRows = (limits?: ReadonlyMap<LibraryKind, number>) => libraryTree({ sources, limits })[0].children![0].children!.map(row => row.node);
		assert.deepStrictEqual([noteRows().length, noteRows().at(-1)], [LIBRARY_PAGE_SIZE + 1, { type: 'more', kind: 'note', hidden: 5 }]);
		assert.deepStrictEqual(noteRows(new Map([['note', LIBRARY_PAGE_SIZE * 2]])).filter(node => node.type !== 'item'), []);
	});

	test('offers to connect a chat app only where that is possible', () => {
		const connected = (canConnectChatApp: boolean) => libraryTree({ sources: sourcesOf({ chatApps: ready() }), canConnectChatApp })[1].children;
		assert.deepStrictEqual([connected(false), connected(true)], [
			[{ node: { type: 'empty', heading: 'connected' } }],
			[{ node: { type: 'kind', kind: 'chatApp', count: 0 }, children: [{ node: { type: 'connectChatApp' } }] }],
		]);
	});

	test('reads only what the open headings show', () => {
		const idle = sourcesOf({}, { status: 'idle', items: [] });
		assert.deepStrictEqual([
			librarySourcesToLoad(new Set(), idle),
			librarySourcesToLoad(new Set(['made'] as const), idle),
			librarySourcesToLoad(new Set(['connected', 'installed'] as const), idle),
		], [
			[],
			['artifacts', 'designs', 'boards', 'notes'],
			['chatApps', 'customize'],
		]);
	});

	test('reads the rest once the open headings turn out empty, to know whether all of it is', () => {
		const made = { artifacts: ready(), designs: ready(), boards: ready() };
		const idle: ILibrarySourceState = { status: 'idle', items: [] };
		assert.deepStrictEqual([
			librarySourcesToLoad(new Set(['made'] as const), sourcesOf({ ...made, notes: ready() }, idle)),
			librarySourcesToLoad(new Set(['made'] as const), sourcesOf({ ...made, notes: ready(item('note', 'n')) }, idle)),
			librarySourcesToLoad(new Set(['made'] as const), sourcesOf({ ...made, notes: { status: 'error', items: [] } }, idle)),
		], [['chatApps', 'customize'], [], []]);
	});

	test('is empty only when everything was read and nothing is there', () => {
		assert.deepStrictEqual([
			isLibraryEmpty(sourcesOf({})),
			isLibraryEmpty(sourcesOf({ customize: { status: 'loading', items: [] } })),
			isLibraryEmpty(sourcesOf({ notes: { status: 'error', items: [] } })),
			isLibraryEmpty(sourcesOf({ notes: ready(item('note', 'n')) })),
		], [true, false, false, false]);
	});

	test('names the project and the chat something was made in', () => {
		const node = { type: 'item', item: item('note', 'Plan', { project: 'volt', chat: { id: 'c', title: 'Ship it' } }) } as const;
		assert.deepStrictEqual([libraryNodeDetail(node), libraryNodeAriaLabel(node)], ['volt · Ship it', 'Plan, Notes, project volt, chat Ship it']);
	});
});
