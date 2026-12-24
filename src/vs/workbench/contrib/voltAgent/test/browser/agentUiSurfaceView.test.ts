/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { uiComponents } from '../../../../services/voltRuntime/common/ui/agentUiComponents.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { AgentUiService, IAgentUiService } from '../../browser/agentUi/agentUiService.js';
import { AgentUiSurfaceView, createUiSurfaceView, uiViewTypes } from '../../browser/agentUi/agentUiSurfaceView.js';
import { IAgentWorkspaceService } from '../../browser/workspace/agentWorkspace.js';

const CHAT = 'chat';

suite('Volt agent UI rendering', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(): { service: AgentUiService; show(surface: string): AgentUiSurfaceView; opened: string[]; copied: string[] } {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const service = store.add(new AgentUiService(
			{ registerToolProvider: () => Disposable.None } as unknown as IVoltHostToolService,
			{ chatFor: (id: string) => id } as unknown as IAgentRuntimeService,
			{ onDidChange: Event.None, whenReady: new Promise<void>(() => { }), getThread: () => ({ active: {} }), notify: async () => ({ outcome: 'started' }) } as unknown as IAgentOrchestratorService,
			{ onDidChange: Event.None, get: () => undefined } as unknown as IAgentWorkspaceService,
			store.add(new InMemoryStorageService()),
			new NullLogService(),
			{ get: () => undefined, setAttention: async () => { } } as unknown as IAgentHistoryService,
		));
		instantiationService.stub(IAgentUiService, service);
		const opened: string[] = [];
		const copied: string[] = [];
		const host = mainWindow.document.createElement('div');
		host.style.width = '640px';
		mainWindow.document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		return {
			service, opened, copied,
			show: surface => {
				const view = store.add(createUiSurfaceView(instantiationService, CHAT, surface, { instantiationService, sessionId: CHAT, onOpenUrl: url => opened.push(url), onOpenPath: path => opened.push(path), onCopyText: text => copied.push(text) }));
				host.appendChild(view.element);
				return view;
			},
		};
	}

	const render = (service: AgentUiService, id: string, tree: unknown) => service.invoke('ui_render', { id, tree }, { chatId: CHAT });
	const update = (service: AgentUiService, ...ops: unknown[]) => service.invoke('ui_update', { ops }, { chatId: CHAT });
	const q = (root: HTMLElement, selector: string) => root.querySelector(selector) as HTMLElement;
	const byId = (root: HTMLElement, id: string) => q(root, `[data-ui-id="${id}"]`);

	test('every registered component has a view, and every view a component', () => {
		assert.deepStrictEqual([...uiViewTypes()].sort(), uiComponents().map(component => component.type).sort());
	});

	test('every component\'s example draws without a fallback', async () => {
		const { service, show } = setup();
		const examples = uiComponents().filter(component => component.type !== 'chart').map(component => ({ ...component.example, id: `ex-${component.type}`, ...(component.type === 'media' || component.type === 'file' ? { path: '/tmp/x.png' } : {}), ...(component.type === 'gallery' ? { items: ['/tmp/a.png'] } : {}) }));
		const result = await render(service, 'all', { type: 'stack', children: examples.map(example => ({ ...example, children: undefined })) });
		assert.strictEqual(result.error, undefined);
		const view = show('all');
		assert.strictEqual(view.element.querySelectorAll('.volt-ui-fallback').length, 0);
		for (const example of examples) {
			assert.ok(byId(view.element, example.id), example.id);
		}
	});

	test('an update touches only the node it names: other elements are the same objects, unchanged', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'stack', id: 'root', children: [{ type: 'progress', id: 'p', label: 'Upload', value: 10 }, { type: 'stat', id: 'n', label: 'Files', value: '3' }, { type: 'text', id: 't', text: 'Hello' }] });
		const view = show('s');
		const before = { p: byId(view.element, 'p'), n: byId(view.element, 'n'), t: byId(view.element, 't') };
		const statHtml = before.n.outerHTML;
		await update(service, { id: 'p', value: 64, detail: '47 of 74 files' });
		assert.strictEqual(byId(view.element, 'p'), before.p, 'the progress bar was updated in place, not rebuilt');
		assert.strictEqual(q(before.p, '.volt-ui-bar > i').style.width, '64%');
		assert.strictEqual(q(before.p, '.volt-ui-bar').getAttribute('aria-valuenow'), '64');
		assert.strictEqual(q(before.p, '.volt-ui-progress-percent').textContent, '64%');
		assert.strictEqual(byId(view.element, 'n'), before.n);
		assert.strictEqual(before.n.outerHTML, statHtml);
		assert.strictEqual(byId(view.element, 't'), before.t);
	});

	test('children are reconciled by id: added ones arrive, kept ones stay, removed ones go', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'stack', id: 'root', children: [{ type: 'text', id: 'a', text: 'A' }, { type: 'text', id: 'c', text: 'C' }] });
		const view = show('s');
		const a = byId(view.element, 'a');
		await update(service, { op: 'append', id: 'root', before: 'c', children: [{ type: 'text', id: 'b', text: 'B' }] });
		const root = byId(view.element, 'root');
		assert.deepStrictEqual(Array.from(root.children).map(child => (child as HTMLElement).dataset.uiId), ['a', 'b', 'c']);
		assert.strictEqual(byId(view.element, 'a'), a);
		assert.ok(byId(view.element, 'b').classList.contains('volt-ui-enter'), 'a late arrival eases in');
		assert.ok(!a.classList.contains('volt-ui-enter'));
		await update(service, { op: 'remove', id: 'a' }, { op: 'replace', id: 'c', node: { type: 'badge', label: 'done' } });
		assert.deepStrictEqual(Array.from(root.children).map(child => [(child as HTMLElement).dataset.uiId, (child as HTMLElement).dataset.uiType]), [['b', 'text'], ['c', 'badge']]);
	});

	test('agent text is text: markup in a prop is shown as written, never parsed', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'stack', children: [{ type: 'text', id: 't', text: '<img src=x onerror="window.__pwned = 1"><b>bold</b>' }, { type: 'callout', id: 'c', title: '<script>1</script>', text: '<a href="javascript:1">x</a>' }] });
		const view = show('s');
		assert.strictEqual(view.element.querySelectorAll('img, b, script, a[href]').length, 0);
		assert.strictEqual(byId(view.element, 't').textContent, '<img src=x onerror="window.__pwned = 1"><b>bold</b>');
	});

	test('a button opens only web links and files; anything else does nothing', async () => {
		const { service, show, opened } = setup();
		await render(service, 's', { type: 'row', children: [{ type: 'button', id: 'web', label: 'Open', href: 'https://app.example.com' }, { type: 'button', id: 'cmd', label: 'Run', href: 'command:workbench.action.terminal.new' }, { type: 'button', id: 'js', label: 'Go', href: 'javascript:alert(1)' }, { type: 'button', id: 'file', label: 'File', href: '/proj/report.pdf' }] });
		const view = show('s');
		for (const id of ['web', 'cmd', 'js', 'file']) {
			q(byId(view.element, id), '.volt-button').click();
		}
		assert.deepStrictEqual(opened, ['https://app.example.com', '/proj/report.pdf']);
		assert.strictEqual(service.get(CHAT, 's')!.events.length, 0, 'a link button sends the agent nothing');
	});

	test('pressing a button reports to the agent and shows it busy until the agent answers', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'button', id: 'go', label: 'Roll Back', action: 'rollback' });
		const view = show('s');
		const button = q(view.element, '.volt-button');
		button.click();
		assert.deepStrictEqual(service.get(CHAT, 's')!.events.map(event => [event.node, event.event, event.value]), [['go', 'press', 'rollback']]);
		assert.strictEqual(button.getAttribute('aria-busy'), 'true');
		assert.ok(button.classList.contains('disabled'));
		button.click();
		assert.strictEqual(service.get(CHAT, 's')!.events.length, 1);
		await update(service, { id: 'go', state: 'done' });
		assert.strictEqual(byId(view.element, 'go').dataset.state, 'done');
	});

	test('an approval draws no decision until the user clicks; a destructive one asks for the typed word', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'approval', id: 'del', title: 'Delete 2 folders?', destructive: true, require_text: 'delete', approve_label: 'Delete', items: ['~/a', '~/b'] });
		const view = show('s');
		const card = byId(view.element, 'del');
		assert.strictEqual(card.dataset.decision, 'pending');
		assert.strictEqual(service.get(CHAT, 's')!.values.del, undefined);
		const approve = q(card, '.volt-button-danger');
		assert.ok(approve.classList.contains('disabled'), 'not until the word is typed');
		const input = q(card, 'input') as HTMLInputElement;
		input.value = 'delete';
		input.dispatchEvent(new mainWindow.Event('input'));
		assert.ok(!approve.classList.contains('disabled'));
		approve.click();
		assert.strictEqual(service.get(CHAT, 's')!.values.del.value, 'approved');
		assert.strictEqual(card.dataset.decision, 'approved');
		assert.match(q(card, '.volt-ui-approval-outcome').textContent!, /^Approved by you at /);
		assert.strictEqual(approve.style.display, 'none');
	});

	test('an activity moves through its lifecycle in one element: live, cancelling, failed with Retry, completed', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'activity', id: 'd', title: 'Deploying', icon: 'rocket', steps: ['Build', 'Verify'], cancellable: true, retryable: true });
		const view = show('s');
		const row = byId(view.element, 'd');
		assert.ok(row.classList.contains('live') && row.classList.contains('open'));
		assert.ok(q(row, '.volt-ui-activity-title').classList.contains('volt-ui-shimmer'));
		assert.strictEqual(row.querySelectorAll('.volt-ui-step').length, 2);
		q(row, '.volt-ui-activity-action').click();
		assert.strictEqual(q(row, '.volt-ui-activity-note').textContent, 'Cancelling');
		assert.strictEqual(row.dataset.state, 'running', 'the click cancelled nothing');
		await update(service, { id: 'd', state: 'failed', note: 'Health check returned 503' });
		assert.strictEqual(byId(view.element, 'd'), row);
		assert.strictEqual(row.dataset.state, 'failed');
		assert.ok(!row.classList.contains('live'));
		assert.strictEqual(q(row, '.volt-ui-activity-action').textContent, 'Retry');
		await update(service, { id: 'd', state: 'running' }, { id: 'd', state: 'completed', summary: 'https://app.example.com' });
		assert.strictEqual(row.dataset.state, 'completed');
		assert.ok(!row.classList.contains('open'), 'folds once it is over');
		assert.strictEqual(q(row, '.volt-ui-activity-summary').textContent, 'https://app.example.com');
		assert.strictEqual(row.querySelectorAll('.volt-ui-activity-action').length, 0);
	});

	test('a long log is a virtual list: lines append at the end and only the rows on screen exist', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'log', id: 'out', rows: 6, lines: ['first'] });
		const view = show('s');
		const log = byId(view.element, 'out');
		await update(service, { op: 'log', id: 'out', lines: Array.from({ length: 1500 }, (_, i) => `line ${i}`) });
		assert.strictEqual(q(log, '.volt-ui-log-count').textContent, '1501 lines');
		assert.ok(log.querySelectorAll('.volt-ui-log-line').length < 40, 'not 1501 elements');
		assert.strictEqual(q(log, '.volt-ui-rows').style.height, '108px');
	});

	test('a component that cannot be drawn becomes one line and the rest of the surface stays', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'stack', id: 'root', children: [{ type: 'text', id: 'ok', text: 'Fine' }, { type: 'stat', id: 'n', label: 'Files', value: '3' }] });
		// A surface stored by a newer Volt, with a component this one does not have.
		const surface = service.get(CHAT, 's')!;
		(surface.nodes as Record<string, unknown>).n = { ...surface.nodes.n, type: 'hologram' };
		const view = show('s');
		assert.strictEqual(byId(view.element, 'ok').textContent, 'Fine');
		assert.match(q(view.element, '.volt-ui-fallback').textContent!, /cannot show "hologram"/);
	});

	test('a surface the agent removed draws nothing; one that is not stored says so', async () => {
		const { service, show } = setup();
		await render(service, 's', { type: 'stack', id: 'root', children: [{ type: 'text', text: 'x' }] });
		const view = show('s');
		await update(service, { op: 'remove', id: 'root' });
		assert.ok(view.element.classList.contains('removed'));
		assert.strictEqual(view.element.childElementCount, 0);
		assert.match(show('never').element.textContent!, /no longer stored/);
	});

	test('disposing a view leaves no listeners behind', async () => {
		const { service } = setup();
		const local = new DisposableStore();
		const instantiationService = workbenchInstantiationService(undefined, local);
		instantiationService.stub(IAgentUiService, service);
		await render(service, 's', { type: 'stack', children: [{ type: 'activity', title: 'A', steps: ['x'], lines: ['y'] }, { type: 'list', items: ['a', 'b'] }, { type: 'table', columns: [{ key: 'a', label: 'A' }], rows: [{ a: 1 }] }] });
		local.add(createUiSurfaceView(instantiationService, CHAT, 's', { instantiationService, sessionId: CHAT }));
		local.dispose();
	});
});
