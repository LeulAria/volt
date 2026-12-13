/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { checkTree, IUiTreeResult, MAX_UI_DEPTH, uiCatalogText, uiComponent, uiComponents, uiComponentSchema } from '../../../common/ui/agentUiComponents.js';
import { UI_RECIPES, UI_TOOLS, uiComponentsReply } from '../../../common/ui/agentUiTools.js';

function ok(result: IUiTreeResult | { readonly error: string }): IUiTreeResult {
	assert.ok(!('error' in result), 'error' in result ? result.error : '');
	return result as IUiTreeResult;
}

function error(result: IUiTreeResult | { readonly error: string }): string {
	assert.ok('error' in result, 'expected the tree to be refused');
	return (result as { error: string }).error;
}

suite('Volt agent UI components', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('every component\'s own example is valid, and its schema names its required props', () => {
		for (const component of uiComponents()) {
			const tree = ok(checkTree(component.example, new Set()));
			assert.strictEqual(tree.nodes[0].type, component.type);
			assert.deepStrictEqual(tree.ignored, [], `${component.type}: the example uses props the component does not have`);
			const schema = uiComponentSchema(component) as { props: { required: string[] }; example: unknown };
			assert.deepStrictEqual(schema.props.required, Object.entries(component.props).filter(([, spec]) => spec.required).map(([key]) => key));
		}
	});

	test('every category of the request has components', () => {
		const types = new Set(uiComponents().map(component => component.type));
		for (const type of ['activity', 'progress', 'steps', 'status', 'log', 'stat', 'breakdown', 'chart', 'table', 'list', 'compare', 'button', 'approval', 'choice', 'toggle', 'form', 'media', 'gallery', 'file', 'keyvalue', 'callout', 'section']) {
			assert.ok(types.has(type), type);
		}
	});

	test('a tree is flattened parents first, with ids given or made', () => {
		const tree = ok(checkTree({ type: 'stack', id: 'root', children: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'stat', id: 'free', label: 'Free', value: 212 }] }, new Set()));
		assert.deepStrictEqual(tree.nodes.map(node => node.id), ['root', 'text-1', 'text-2', 'free']);
		assert.deepStrictEqual(tree.nodes[0].children, ['text-1', 'text-2', 'free']);
		assert.strictEqual(tree.nodes[3].props.value, '212', 'a number given for text is written as text');
	});

	test('made ids skip ones the surface already uses; a given id that is taken is refused', () => {
		const tree = ok(checkTree({ type: 'text', text: 'x' }, new Set(['text-1'])));
		assert.strictEqual(tree.root, 'text-2');
		assert.match(error(checkTree({ type: 'text', id: 'used', text: 'x' }, new Set(['used']))), /already used/);
		assert.match(error(checkTree({ type: 'text', id: 'no spaces', text: 'x' }, new Set())), /letters, digits/);
	});

	test('required props, wrong types and unknown components are refused with the path', () => {
		assert.match(error(checkTree({ type: 'stack', children: [{ type: 'stat', label: 'Free' }] }, new Set())), /tree\.children\[0\]\.value: is required/);
		assert.match(error(checkTree({ type: 'progress', value: 'half' }, new Set())), /tree\.value: expected a number/);
		assert.match(error(checkTree({ type: 'marquee', text: 'hi' }, new Set())), /"marquee" is not a component\. Components: stack, row/);
		assert.match(error(checkTree({ type: 'text', text: 'x', children: [{ type: 'text', text: 'y' }] }, new Set())), /text takes no children/);
	});

	test('props a component does not have are left out and named, never passed on', () => {
		const tree = ok(checkTree({ type: 'text', text: 'hi', html: '<img src=x onerror=alert(1)>', onclick: 'run()' }, new Set()));
		assert.deepStrictEqual(Object.keys(tree.nodes[0].props), ['text']);
		assert.deepStrictEqual(tree.ignored, ['tree.html', 'tree.onclick']);
	});

	test('the words agents use are read as Volt\'s: states, tones, component names, bare strings', () => {
		const tree = ok(checkTree({
			type: 'column', children: [
				'A line of text',
				{ type: 'task', id: 'a', title: 'Build', state: 'in_progress', steps: ['Compile', { name: 'Link', state: 'success' }] },
				{ type: 'alert', text: 'Careful', tone: 'error' },
				{ type: 'progress_bar', value: '42%' },
			],
		}, new Set()));
		assert.deepStrictEqual(tree.nodes.map(node => node.type), ['stack', 'text', 'activity', 'callout', 'progress']);
		assert.strictEqual(tree.nodes[2].props.state, 'running');
		assert.deepStrictEqual(tree.nodes[2].props.steps, [{ label: 'Compile' }, { label: 'Link', state: 'done' }]);
		assert.strictEqual(tree.nodes[3].props.tone, 'danger');
		assert.strictEqual(tree.nodes[4].props.value, 42);
	});

	test('numbers are kept in range and control characters never reach a prop', () => {
		const tree = ok(checkTree({ type: 'stack', children: [{ type: 'progress', value: 180 }, { type: 'text', text: 'a\u0007b\u001b[31mc' }] }, new Set()));
		assert.strictEqual(tree.nodes[1].props.value, 100);
		assert.strictEqual(tree.nodes[2].props.text, 'ab[31mc');
	});

	test('a tree may not nest or grow without limit', () => {
		let deep: Record<string, unknown> = { type: 'text', text: 'x' };
		for (let i = 0; i < MAX_UI_DEPTH + 1; i++) {
			deep = { type: 'stack', children: [deep] };
		}
		assert.match(error(checkTree(deep, new Set())), /nested deeper/);
		assert.match(error(checkTree({ type: 'stack', children: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }, new Set(), 2)), /more than/);
	});

	test('a chart spec is carried as plain JSON', () => {
		const tree = ok(checkTree({ type: 'chart', spec: { type: 'bar', x: ['a'], series: [{ name: 's', data: [1] }] } }, new Set()));
		assert.deepStrictEqual(tree.nodes[0].props.spec, { type: 'bar', x: ['a'], series: [{ name: 's', data: [1] }] });
		assert.match(error(checkTree({ type: 'chart', spec: 'bar' }, new Set())), /expected an object/);
	});

	test('discovery: the catalog lists every component, one answers with its schema, a recipe with a whole tree', () => {
		const catalog = uiCatalogText();
		for (const component of uiComponents()) {
			assert.ok(catalog.includes(`- ${component.type}`), component.type);
		}
		assert.ok(uiCatalogText('actions').includes('- approval') && !uiCatalogText('actions').includes('- stat:'));
		const one = uiComponentsReply({ component: 'approval' });
		assert.ok('text' in one && JSON.parse(one.text).events.approve);
		assert.ok('error' in uiComponentsReply({ component: 'nope' }));
		const recipe = uiComponentsReply({ recipe: 'deployment' });
		assert.ok('text' in recipe && recipe.text.includes('ui_render tree:'));
		assert.strictEqual(uiComponent('Key-Value')?.type, 'keyvalue');
	});

	test('every recipe\'s tree is valid', () => {
		for (const recipe of UI_RECIPES) {
			const tree = ok(checkTree(recipe.tree, new Set()));
			assert.deepStrictEqual(tree.ignored, [], recipe.id);
		}
	});

	test('the tools say what they are without telling the agent how to work', () => {
		assert.deepStrictEqual(UI_TOOLS.map(tool => tool.name), ['ui_components', 'ui_render', 'ui_update', 'ui_activity', 'ui_ask', 'ui_await', 'ui_read']);
		for (const tool of UI_TOOLS) {
			assert.ok(!/\b(must|always|never use|you should)\b/i.test(tool.description), tool.name);
		}
	});
});
