/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	buildPrVizPrompt,
	buildPrVizQuestion,
	IPrVisualizerSource,
	IPrVizNode,
	layoutPrVizGraph,
	parsePrVizGraph,
	PR_VIZ_LAYOUT,
	prVizCacheKey,
	prVizEdgeMiddle,
	prVizEdgePath,
	prVizFindStaleSource,
	prVizKeyIsWithin,
	prVizLevelOf,
	prVizModelKey,
	prVizNodeId,
	prVizNodeStats,
	prVizScopeFiles,
	prVizSourceBase,
} from '../../common/agentPrVisualizer.js';

suite('agentPrVisualizer', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const source: IPrVisualizerSource = {
		key: 'github.com/acme/app#12@abc123',
		meta: { repo: 'acme/app', number: 12, title: 'Cache sessions', body: 'Adds a cache.', base: 'main', head: 'cache' },
		overview: 'Sessions are cached.',
		files: [
			{ path: 'src/cache.ts', change: 'added', additions: 40, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+export class Cache {}\n+CACHE_MARK', summary: 'Adds the cache' },
			{ path: 'src/session.ts', change: 'modified', additions: 6, deletions: 2, patch: '@@ -1 +1 @@\n-old\n+SESSION_MARK' },
			{ path: 'docs/readme.md', change: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+README_MARK' },
		],
	};
	const paths = source.files.map(file => file.path);

	function node(partial: Partial<IPrVizNode> & { id: string }): IPrVizNode {
		return { label: partial.id, kind: 'module', summary: '', change: 'modified', files: [], responsibilities: [], expandable: true, order: 0, ...partial };
	}

	suite('parser', () => {

		test('reads the JSON between the first and last brace, whatever surrounds it', () => {
			const graph = parsePrVizGraph('Here you go:\n```json\n{"explanation":"  A  cache\\n sits in front. ","nodes":[{"id":"Cache Layer","label":"Cache layer","kind":"service","summary":"Keeps sessions.","change":"added","files":["src/cache.ts"],"order":2},{"id":"sessions","label":"Sessions","kind":"module","change":"modified","files":["src/session.ts"],"order":1}],"edges":[{"from":"sessions","to":"Cache Layer","label":"reads","kind":"data"}]}\n```\nDone.', 1, paths);
			assert.ok(graph);
			assert.strictEqual(graph.level, 1);
			assert.strictEqual(graph.explanation, 'A cache sits in front.');
			assert.deepStrictEqual(graph.nodes.map(n => [n.id, n.order]), [['sessions', 0], ['cache-layer', 1]]);
			assert.strictEqual(graph.nodes[1].summary, 'Keeps sessions');
			assert.deepStrictEqual(graph.edges, [{ from: 'sessions', to: 'cache-layer', label: 'reads', kind: 'data' }]);
		});

		test('garbage is undefined', () => {
			assert.strictEqual(parsePrVizGraph(undefined, 1, paths), undefined);
			assert.strictEqual(parsePrVizGraph('', 1, paths), undefined);
			assert.strictEqual(parsePrVizGraph('no json here', 1, paths), undefined);
			assert.strictEqual(parsePrVizGraph('{"nodes": [', 1, paths), undefined);
			assert.strictEqual(parsePrVizGraph('{"nodes": []}', 1, paths), undefined);
			assert.strictEqual(parsePrVizGraph('{"nodes": [{"id":"a"}, 3, null]}', 1, paths), undefined, 'a node needs a label');
			assert.strictEqual(parsePrVizGraph('} {', 1, paths), undefined);
		});

		test('drops unknown paths, edges to unknown nodes, self edges and duplicates', () => {
			const graph = parsePrVizGraph(JSON.stringify({
				nodes: [
					{ id: 'a', label: 'A', files: ['src/cache.ts', 'src/nope.ts', 'src/cache.ts', 7], path: 'src/nope.ts', line: 4 },
					{ id: 'b', label: 'B', path: 'src/session.ts', line: 9 },
					{ id: 'a', label: 'Again' },
				],
				edges: [
					{ from: 'a', to: 'b' }, { from: 'a', to: 'b', label: 'twice' }, { from: 'a', to: 'ghost' }, { from: 'b', to: 'b' },
					{ source: 'B', target: 'A' }, 'junk',
				],
			}), 2, paths)!;
			assert.deepStrictEqual(graph.nodes.map(n => n.id), ['a', 'b']);
			assert.deepStrictEqual(graph.nodes[0].files, ['src/cache.ts']);
			assert.strictEqual(graph.nodes[0].path, undefined);
			assert.strictEqual(graph.nodes[0].line, undefined, 'no line without a path');
			assert.deepStrictEqual(graph.nodes[1].files, ['src/session.ts'], 'its path is one of its files');
			assert.strictEqual(graph.nodes[1].line, 9);
			assert.deepStrictEqual(graph.edges.map(e => `${e.from}>${e.to}`), ['a>b', 'b>a'], 'edges resolve by id or label');
		});

		test('coerces enums and decides what can be explored', () => {
			const graph = parsePrVizGraph(JSON.stringify({
				nodes: [
					{ id: 'x', label: 'X', kind: 'Database', change: 'NEW' },
					{ id: 'y', label: 'Y', kind: 'whatever', change: 'eh', files: ['src/cache.ts'] },
					{ id: 'z', label: 'Z', kind: 'dependency' },
					{ id: 'w', label: 'W', kind: 'class', expandable: false, change: 'deleted' },
				],
				edges: [{ from: 'x', to: 'y', kind: 'imports' }, { from: 'y', to: 'z', kind: '???' }],
			}), 2, paths)!;
			assert.deepStrictEqual(graph.nodes.map(n => n.kind), ['data', 'file', 'external', 'class']);
			assert.deepStrictEqual(graph.nodes.map(n => n.change), ['added', 'modified', 'unchanged', 'removed']);
			assert.deepStrictEqual(graph.nodes.map(n => n.expandable), [true, true, false, false]);
			assert.deepStrictEqual(graph.edges.map(e => e.kind), ['depends', 'other']);

			const deepest = parsePrVizGraph('{"nodes":[{"id":"c","label":"C","kind":"call"}]}', 4, paths)!;
			assert.strictEqual(deepest.nodes[0].expandable, false, 'nothing is below level 4');
		});

		test('caps the counts', () => {
			const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: `N${i}` }));
			const edges = Array.from({ length: 29 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })).concat(Array.from({ length: 8 }, (_, i) => Array.from({ length: 9 }, (_, j) => ({ from: `n${i}`, to: `n${j}` }))).flat());
			const top = parsePrVizGraph(JSON.stringify({ nodes, edges }), 1, paths)!;
			assert.strictEqual(top.nodes.length, 10);
			assert.ok(top.edges.length <= 40);
			assert.ok(top.edges.every(e => Number(e.from.slice(1)) < 10 && Number(e.to.slice(1)) < 10));
			assert.strictEqual(parsePrVizGraph(JSON.stringify({ nodes }), 2, paths)!.nodes.length, 14);
		});

		test('node ids are safe key segments', () => {
			assert.strictEqual(prVizNodeId('  Auth / Session|Store\n'), 'auth-session-store');
			assert.strictEqual(prVizNodeId(12), '12');
			assert.strictEqual(prVizNodeId({}), '');
		});

		test('stats: the model\'s, else the files\' at levels 1 and 2', () => {
			assert.deepStrictEqual(prVizNodeStats(node({ id: 'a', files: ['src/cache.ts', 'src/session.ts'] }), 1, source.files), { additions: 46, deletions: 2 });
			assert.deepStrictEqual(prVizNodeStats(node({ id: 'a', files: ['src/cache.ts'], additions: 3 }), 1, source.files), { additions: 3, deletions: 0 });
			assert.strictEqual(prVizNodeStats(node({ id: 'a', files: ['src/cache.ts'] }), 3, source.files), undefined);
			assert.strictEqual(prVizNodeStats(node({ id: 'a' }), 1, source.files), undefined);
		});
	});

	suite('prompts', () => {

		test('level 1 lists every file and asks for components', () => {
			const prompt = buildPrVizPrompt(source, []);
			assert.ok(prompt.includes('acme/app#12: Cache sessions'));
			assert.ok(prompt.includes('HIGH-LEVEL ARCHITECTURE'));
			assert.ok(prompt.includes('- src/cache.ts (added, +40 -0): Adds the cache'));
			assert.ok(prompt.includes('CACHE_MARK') && prompt.includes('README_MARK'));
			assert.ok(prompt.includes('Summary: Sessions are cached.'));
		});

		test('a deeper level carries the ancestors and only its files\' patches', () => {
			const component = node({ id: 'cache', label: 'Cache layer', summary: 'Keeps sessions', files: ['src/cache.ts'] });
			const file = node({ id: 'cache-ts', label: 'cache.ts', kind: 'file', path: 'src/cache.ts' });
			const prompt = buildPrVizPrompt(source, [component, file], 'A cache sits in front.');
			assert.ok(prompt.includes('A cache sits in front.'));
			assert.ok(prompt.includes('1. Cache layer (module, modified): Keeps sessions'));
			assert.ok(prompt.includes('2. cache.ts (file, modified) at src/cache.ts'));
			assert.ok(prompt.includes('IMPLEMENTATION'));
			assert.ok(prompt.includes('CACHE_MARK'));
			assert.ok(!prompt.includes('SESSION_MARK') && !prompt.includes('README_MARK'));
			assert.strictEqual(prVizLevelOf(2), 3);
			assert.strictEqual(prVizLevelOf(9), 4);
		});

		test('the reviewer\'s skill is sent only when there is one', () => {
			assert.ok(!buildPrVizPrompt(source, []).includes('Reviewer\'s skill'));
			const prompt = buildPrVizPrompt(source, [], undefined, 'Flag every unchecked null.');
			assert.ok(prompt.includes('Reviewer\'s skill'));
			assert.ok(prompt.includes('Flag every unchecked null.'));
			assert.ok(prompt.indexOf('Flag every unchecked null.') < prompt.indexOf('HIGH-LEVEL ARCHITECTURE'));
		});

		test('scope files come from the nearest ancestor that names any', () => {
			const component = node({ id: 'c', files: ['src/cache.ts', 'src/session.ts'] });
			assert.deepStrictEqual(prVizScopeFiles([component, node({ id: 'm' })]), ['src/cache.ts', 'src/session.ts']);
			assert.deepStrictEqual(prVizScopeFiles([component, node({ id: 'f', path: 'src/session.ts' })]), ['src/session.ts']);
			assert.deepStrictEqual(prVizScopeFiles([]), []);
		});

		test('the question names the node, where it is and its files', () => {
			const question = buildPrVizQuestion(node({ id: 'get', label: 'Cache.get', kind: 'method', path: 'src/cache.ts', line: 7, files: ['src/cache.ts'] }), [node({ id: 'cache', label: 'Cache layer' })]);
			assert.ok(question.includes('"Cache.get" (method) (in Cache layer) at src/cache.ts:7'));
			assert.ok(question.endsWith('Files: src/cache.ts.'));
		});
	});

	suite('cache keys', () => {

		test('one key per source, model and path', () => {
			const root = prVizCacheKey('pr@1', 'm', []);
			const child = prVizCacheKey('pr@1', 'm', ['api']);
			const grandchild = prVizCacheKey('pr@1', 'm', ['api', 'router']);
			assert.strictEqual(new Set([root, child, grandchild, prVizCacheKey('pr@1', 'other', []), prVizCacheKey('pr@2', 'm', [])]).size, 5);
			assert.strictEqual(prVizCacheKey('pr@1', 'm', ['api']), child);
		});

		test('each review skill keeps its own graphs', () => {
			assert.strictEqual(prVizModelKey('m'), 'm');
			assert.strictEqual(prVizModelKey('m', '  '), 'm');
			const reviewed = prVizCacheKey('pr@1', prVizModelKey('m', 'security-review'), []);
			assert.notStrictEqual(reviewed, prVizCacheKey('pr@1', 'm', []));
			assert.notStrictEqual(reviewed, prVizCacheKey('pr@1', prVizModelKey('m', 'perf-review'), []));
			assert.strictEqual(prVizFindStaleSource([prVizCacheKey('pr@1', 'm', [])], 'pr@2', prVizModelKey('m', 'security-review')), undefined);
			assert.strictEqual(prVizFindStaleSource([reviewed], 'pr@2', prVizModelKey('m', 'security-review')), 'pr@1');
		});

		test('regenerating a level drops it and what is below it only', () => {
			const root = prVizCacheKey('pr@1', 'm', []);
			const api = prVizCacheKey('pr@1', 'm', ['api']);
			const router = prVizCacheKey('pr@1', 'm', ['api', 'router']);
			const api2 = prVizCacheKey('pr@1', 'm', ['api2']);
			assert.ok(prVizKeyIsWithin(api, api) && prVizKeyIsWithin(router, api));
			assert.ok(!prVizKeyIsWithin(api2, api), 'a sibling whose id starts alike stays');
			assert.ok(!prVizKeyIsWithin(root, api));
			assert.ok([root, api, router, api2].every(key => prVizKeyIsWithin(key, root)));
			assert.ok(!prVizKeyIsWithin(prVizCacheKey('pr@1', 'm2', ['api']), root));
			assert.ok(!prVizKeyIsWithin(prVizCacheKey('pr@12', 'm', []), root));
		});

		test('an earlier head of the same pull request and model is stale', () => {
			assert.strictEqual(prVizSourceBase('host/repo#3@abc'), 'host/repo#3');
			assert.strictEqual(prVizSourceBase('nohead'), 'nohead');
			const keys = [
				prVizCacheKey('repo#3@old', 'm', []),
				prVizCacheKey('repo#3@old', 'm', ['api']),
				prVizCacheKey('repo#3@old', 'other', []),
				prVizCacheKey('repo#4@old', 'm', []),
				prVizCacheKey('repo#3@new', 'm', ['api']),
			];
			assert.strictEqual(prVizFindStaleSource(keys, 'repo#3@new', 'm'), 'repo#3@old');
			assert.strictEqual(prVizFindStaleSource(keys, 'repo#3@new', 'none'), undefined);
			assert.strictEqual(prVizFindStaleSource(keys, 'repo#5@new', 'm'), undefined);
			assert.strictEqual(prVizFindStaleSource(keys, 'repo#3@old', 'm'), undefined, 'the same head is not stale');
		});
	});

	suite('layout', () => {

		const options = { nodeWidth: 100, nodeHeight: 40, layerGap: 50, nodeGap: 10 };
		const byId = (layout: ReturnType<typeof layoutPrVizGraph>) => new Map(layout.nodes.map(rect => [rect.id, rect]));

		test('layers by longest path, left to right', () => {
			const layout = layoutPrVizGraph(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }, { from: 'a', to: 'd' }], options);
			const rects = byId(layout);
			assert.deepStrictEqual(['a', 'b', 'c', 'd'].map(id => rects.get(id)!.layer), [0, 1, 2, 1]);
			assert.deepStrictEqual(['a', 'b', 'c'].map(id => rects.get(id)!.x), [0, 150, 300]);
			assert.strictEqual(layout.width, 400);
			assert.strictEqual(layout.height, 90);
			assert.strictEqual(rects.get('a')!.y, 25, 'a shorter layer is centred');
			assert.deepStrictEqual(layout.nodes.map(rect => rect.id), ['a', 'b', 'c', 'd'], 'rects keep the input order');
		});

		test('no two nodes overlap', () => {
			const ids = Array.from({ length: 12 }, (_, i) => `n${i}`);
			const edges = ids.flatMap((id, i) => [{ from: id, to: ids[(i * 5 + 3) % 12] }, { from: id, to: ids[(i * 7 + 1) % 12] }]);
			const layout = layoutPrVizGraph(ids, edges);
			assert.strictEqual(layout.nodes.length, 12);
			for (const a of layout.nodes) {
				for (const b of layout.nodes) {
					if (a !== b) {
						assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.id} overlaps ${b.id}`);
					}
				}
				assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.width && a.y + a.height <= layout.height);
				assert.strictEqual(a.width, PR_VIZ_LAYOUT.nodeWidth);
			}
		});

		test('a cycle is broken: its closing edge runs back', () => {
			const layout = layoutPrVizGraph(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }], options);
			assert.deepStrictEqual(layout.nodes.map(rect => rect.layer), [0, 1, 2]);
			assert.deepStrictEqual(layout.edges.map(edge => edge.back), [false, false, true]);
			const back = layout.edges[2];
			assert.ok(back.points[1].y > 40 && back.points[2].y > 40, 'it passes under the cards');
		});

		test('barycenter ordering removes a crossing', () => {
			// a->y and b->x cross in the given order; x and y swap.
			const layout = layoutPrVizGraph(['a', 'b', 'x', 'y'], [{ from: 'a', to: 'y' }, { from: 'b', to: 'x' }], options);
			const rects = byId(layout);
			assert.ok(rects.get('a')!.y < rects.get('b')!.y);
			assert.ok(rects.get('y')!.y < rects.get('x')!.y);
		});

		test('forward edges leave the right side and arrive at the left side', () => {
			const layout = layoutPrVizGraph(['a', 'b'], [{ from: 'a', to: 'b' }], options);
			const [edge] = layout.edges;
			assert.deepStrictEqual(edge.points[0], { x: 100, y: 20 });
			assert.deepStrictEqual(edge.points[3], { x: 150, y: 20 });
			assert.strictEqual(prVizEdgePath(edge.points), 'M 100 20 C 136 20, 114 20, 150 20');
			assert.deepStrictEqual(prVizEdgeMiddle(edge.points), { x: 125, y: 20 });
		});

		test('ignores edges it cannot draw and is deterministic', () => {
			const edges = [{ from: 'a', to: 'a' }, { from: 'a', to: 'zz' }, { from: 'a', to: 'b' }, { from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
			const first = layoutPrVizGraph(['a', 'b', 'a', 'c'], edges, options);
			assert.strictEqual(first.nodes.length, 3);
			assert.strictEqual(first.edges.length, 2);
			assert.deepStrictEqual(layoutPrVizGraph(['a', 'b', 'a', 'c'], edges, options), first);
			assert.deepStrictEqual(layoutPrVizGraph([], [], options), { nodes: [], edges: [], width: 0, height: 0 });
		});
	});
});
