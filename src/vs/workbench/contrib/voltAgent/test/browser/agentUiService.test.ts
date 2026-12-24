/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentOrchestratorService, IOrchChange, IOrchPrompt } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IUiDemoDriver, parseUiDemoEvents, UI_DEMOS } from '../../../../services/voltRuntime/common/ui/agentUiDemos.js';
import { activityState, hasLiveUi, IUiSurface } from '../../../../services/voltRuntime/common/ui/agentUiState.js';
import { AgentUiService, IAgentUiChange } from '../../browser/agentUi/agentUiService.js';
import { IAgentWorkspaceService } from '../../browser/workspace/agentWorkspace.js';

interface IRig {
	readonly service: AgentUiService;
	readonly storage: IStorageService;
	readonly changes: IAgentUiChange[];
	readonly notified: { chatId: string; text: string; turnId: string }[];
	/** What each chat is marked as waiting on. */
	readonly attention: Map<string, string | undefined>;
	/** Calls a tool as the chat's agent, through the provider the service registered. */
	tool(name: string, args: Record<string, unknown>, call?: Partial<IVoltHostToolCall>): Promise<IVoltHostToolResult>;
	turn(chatId: string, running: boolean): void;
}

function rig(store: Pick<DisposableStore, 'add'>, storage: IStorageService = store.add(new InMemoryStorageService())): IRig {
	let provider: { tools: readonly IVoltHostToolInfo[]; invoke(name: string, args: Record<string, unknown>, call?: IVoltHostToolCall): Promise<IVoltHostToolResult> } | undefined;
	const running = new Set<string>();
	const orchChange = store.add(new Emitter<IOrchChange>());
	const notified: IRig['notified'] = [];
	const hostTools = { registerToolProvider: (given: typeof provider) => { provider = given; return Disposable.None; } } as unknown as IVoltHostToolService;
	const runtime = { chatFor: (sessionId: string) => sessionId } as unknown as IAgentRuntimeService;
	const orchestrator = {
		onDidChange: orchChange.event,
		whenReady: Promise.resolve(),
		getThread: (id: string) => ({ active: running.has(id) ? {} : undefined }),
		notify: async (chatId: string, prompt: IOrchPrompt, turnId: string) => {
			notified.push({ chatId, text: prompt.text, turnId });
			return { outcome: 'started' };
		},
	} as unknown as IAgentOrchestratorService;
	const workspace = { onDidChange: Event.None, get: () => undefined } as unknown as IAgentWorkspaceService;
	const attention = new Map<string, string | undefined>();
	const history = { get: (id: string) => ({ attention: attention.get(id) }), setAttention: async (id: string, value: string | undefined) => { attention.set(id, value); } } as unknown as IAgentHistoryService;
	const service = store.add(new AgentUiService(hostTools, runtime, orchestrator, workspace, storage, new NullLogService(), history));
	const changes: IAgentUiChange[] = [];
	store.add(service.onDidChange(change => changes.push(change)));
	return {
		service, storage, changes, notified, attention,
		tool: (name, args, call) => provider!.invoke(name, args, { sessionId: 'chat', ...call }),
		turn: (chatId, on) => {
			if (on) {
				running.add(chatId);
			} else {
				running.delete(chatId);
			}
			orchChange.fire({ threads: [chatId], tasks: [] });
		},
	};
}

const TREE = {
	type: 'stack', id: 'root', children: [
		{ type: 'activity', id: 'deploy', title: 'Deploying', steps: ['Build', 'Verify'], cancellable: true },
		{ type: 'approval', id: 'go', title: 'Deploy?' },
		{ type: 'button', id: 'rollback', label: 'Roll Back' },
	],
};

suite('Volt agent UI service', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('ui_render shows a surface in the reply and says that showing it performed nothing', async () => {
		const r = rig(store);
		const result = await r.tool('ui_render', { id: 'deploy-ui', title: 'Production deployment', tree: TREE });
		assert.deepStrictEqual(result.visual, { kind: 'ui', ref: 'volt-ui:deploy-ui', title: 'Production deployment' });
		assert.match(result.text!, /^Shown as surface "deploy-ui" \(4 components\)\. Ids: root \(stack\), deploy \(activity\), go \(approval\), rollback \(button\)\. Showing it performed nothing/);
		assert.strictEqual(r.service.get('chat', 'deploy-ui')!.values.go, undefined);
		assert.strictEqual(r.changes[0].all, true);
		const second = await r.tool('ui_render', { title: 'Production deployment', tree: { type: 'text', text: 'x' } });
		assert.strictEqual(second.visual!.ref, 'volt-ui:production-deployment');
		const bad = await r.tool('ui_render', { tree: { type: 'stat', label: 'x' } });
		assert.match(bad.error!, /tree\.value: is required.*ui_components gives each component's props/);
		assert.strictEqual(bad.visual, undefined);
	});

	test('ui_update finds a component by id across the chat\'s surfaces and reports only what changed', async () => {
		const r = rig(store);
		await r.tool('ui_render', { id: 'a', tree: TREE });
		await r.tool('ui_render', { id: 'b', tree: { type: 'stack', id: 'b-root', children: [{ type: 'log', id: 'out' }] } });
		r.changes.length = 0;
		const result = await r.tool('ui_update', { ops: [{ id: 'deploy', current: 2, percent: 60 }, { op: 'log', id: 'out', lines: ['built'] }] });
		assert.match(result.text!, /^Updated \(2 changes\)\./);
		assert.strictEqual(result.visual, undefined, 'an update adds no block to the reply');
		assert.deepStrictEqual(r.changes.map(change => [change.surface, [...change.nodes], [...change.appended.keys()]]), [['a', ['deploy'], []], ['b', [], ['out']]]);
		const missing = await r.tool('ui_update', { ops: [{ id: 'deploy', percent: 70 }, { id: 'nope', value: 1 }] });
		assert.match(missing.error!, /no component "nope" in this chat\. Shown now: a: root, deploy, go, rollback \| b: b-root, out/);
		assert.strictEqual(r.service.get('chat', 'a')!.nodes.deploy.props.percent, 60, 'nothing of a refused call is applied');
		assert.match((await r.tool('ui_update', { id: 'deploy', percent: 70 })).text!, /1 change/);
	});

	test('ui_activity starts a piece of work in one call, moves it, and several run side by side', async () => {
		const r = rig(store);
		const started = await r.tool('ui_activity', { id: 'tests', title: 'Running tests', steps: ['Unit', 'E2E'] });
		assert.strictEqual(started.visual!.ref, 'volt-ui:tests');
		assert.match(started.text!, /^Activity "tests": running, stage 1 of 2 "Unit"\. Shown as surface "tests"\./);
		await r.tool('ui_activity', { id: 'deps', title: 'Analyzing dependencies' });
		await r.tool('ui_activity', { id: 'build', title: 'Preparing deployment', state: 'queued' });
		const moved = await r.tool('ui_activity', { id: 'tests', current: 2, percent: 50, log: 'PASS unit\nRUN e2e' });
		assert.strictEqual(moved.visual, undefined);
		assert.match(moved.text!, /stage 2 of 2 "E2E"/);
		assert.deepStrictEqual(r.service.get('chat', 'tests')!.nodes.tests.props.lines, ['PASS unit', 'RUN e2e']);
		await r.tool('ui_activity', { id: 'tests', state: 'completed', children: [{ type: 'stat', label: 'Passed', value: 640 }] });
		assert.deepStrictEqual(r.service.list('chat').map(surface => [surface.id, activityState(surface.nodes[surface.id])]), [['tests', 'completed'], ['deps', 'running'], ['build', 'queued']]);
		assert.strictEqual(r.service.get('chat', 'tests')!.nodes.tests.children!.length, 1);
		assert.match((await r.tool('ui_activity', { id: 'nope', percent: 3 })).error!, /give a `title` to start it/);
		await r.tool('ui_render', { id: 'page', tree: { type: 'stack', id: 'page-root' } });
		assert.strictEqual((await r.tool('ui_activity', { id: 'inner', title: 'Uploading', parent: 'page-root' })).visual, undefined, 'placed inside a surface already shown');
		assert.deepStrictEqual(r.service.get('chat', 'page')!.nodes['page-root'].children, ['inner']);
	});

	test('ui_await holds until the user acts, then hands the action over once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const r = rig(store);
		await r.tool('ui_render', { id: 'a', tree: TREE });
		r.turn('chat', true);
		const waiting = r.tool('ui_await', {});
		await Promise.resolve();
		assert.strictEqual(r.service.act('chat', 'a', 'go', 'approve'), undefined);
		const result = await waiting;
		assert.match(result.text!, /The user APPROVED "Deploy\?"\. surface=a id=go component=approval event=approve value="approved"/);
		assert.strictEqual(r.notified.length, 0, 'the waiting call took it: no new turn');
		assert.match((await r.tool('ui_await', { wait: false })).text!, /^Nothing yet\./);
		assert.strictEqual(r.service.act('chat', 'a', 'go', 'deny'), 'This was already decided.');
	}));

	test('ui_await answers STILL WAITING after 45 seconds and names what is open', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const r = rig(store);
		await r.tool('ui_render', { id: 'a', tree: TREE });
		const result = await r.tool('ui_await', {});
		assert.match(result.text!, /^STILL WAITING: the user has not acted yet\. Open: approval "go" \(not decided\)\./);
	}));

	test('a click while the agent works is read with its next call; a click on an idle chat starts a turn, once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const r = rig(store);
		r.turn('chat', true);
		await r.tool('ui_render', { id: 'a', tree: TREE });
		r.service.act('chat', 'a', 'deploy', 'cancel');
		await new Promise(resolve => setTimeout(resolve, 2000));
		assert.strictEqual(r.notified.length, 0, 'the turn is running');
		assert.match((await r.tool('ui_update', { ops: [{ id: 'deploy', percent: 5 }] })).text!, /The user has acted \(1 action not read\): call ui_await\./);
		assert.match((await r.tool('ui_await', {})).text!, /asked to cancel "Deploying"/);

		r.turn('chat', false);
		r.service.act('chat', 'a', 'rollback', 'press');
		r.service.act('chat', 'a', 'go', 'deny');
		await new Promise(resolve => setTimeout(resolve, 2000));
		assert.strictEqual(r.notified.length, 1, 'two quick clicks, one turn');
		assert.match(r.notified[0].text, /The user pressed "Roll Back"[\s\S]*The user DECLINED "Deploy\?"/);
		assert.strictEqual(r.notified[0].turnId, 'ui-a-3');
		assert.strictEqual(r.service.get('chat', 'a')!.events.length, 0);
	}));

	test('what the user did during a turn that ended without reading it still reaches the agent', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const r = rig(store);
		r.turn('chat', true);
		await r.tool('ui_render', { id: 'a', tree: TREE });
		r.service.act('chat', 'a', 'go', 'approve');
		r.turn('chat', false);
		await new Promise(resolve => setTimeout(resolve, 2000));
		assert.strictEqual(r.notified.length, 1);
		assert.strictEqual(r.service.get('chat', 'a')!.nodes.deploy.meta?.stalled, true, 'and its live activity stops animating');
	}));

	test('surfaces are restored after a restart; activities nobody drives any more are stalled', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = rig(store, storage);
		first.turn('chat', true);
		await first.tool('ui_render', { id: 'a', tree: TREE });
		await first.tool('ui_update', { ops: [{ id: 'deploy', current: 2 }, { op: 'log', id: 'deploy', lines: ['built'] }] });
		first.service.act('chat', 'a', 'go', 'approve');
		storage.flush();

		const second = rig(store, storage);
		await Promise.resolve();
		const restored = second.service.get('chat', 'a')!;
		assert.strictEqual(restored.nodes.deploy.props.current, 2);
		assert.deepStrictEqual(restored.nodes.deploy.props.lines, ['built']);
		assert.strictEqual(restored.values.go.value, 'approved');
		assert.strictEqual(restored.events.length, 1, 'the unread approval is still there to read');
		assert.strictEqual(restored.nodes.deploy.meta?.stalled, true);
		assert.match((await second.tool('ui_await', { wait: false })).text!, /APPROVED/);
		await second.tool('ui_activity', { id: 'deploy', state: 'completed' });
		assert.strictEqual(hasLiveUi(second.service.get('chat', 'a')!), false);
	});

	test('a file a surface shows is resolved in the chat\'s folder and judged by the chat\'s read rule', async () => {
		const r = rig(store);
		const call = { cwd: '/proj', readRefusal: async (path: string) => path.startsWith('/proj/') ? undefined : `${path} is outside this chat's folders.` };
		const shown = await r.tool('ui_render', { id: 'm', tree: { type: 'stack', id: 'r', children: [{ type: 'gallery', id: 'g', items: ['public/a.webp', { path: 'public/b.webp', caption: 'B' }] }, { type: 'media', id: 'v', path: 'out/reel.mp4' }] } }, call);
		assert.strictEqual(shown.error, undefined);
		const nodes = r.service.get('chat', 'm')!.nodes;
		assert.deepStrictEqual(nodes.g.props.items, [{ path: '/proj/public/a.webp' }, { path: '/proj/public/b.webp', caption: 'B' }]);
		assert.strictEqual(nodes.v.props.path, '/proj/out/reel.mp4');
		const refused = await r.tool('ui_update', { ops: [{ op: 'append', id: 'r', children: [{ type: 'file', path: '/Users/me/.ssh/id_rsa' }] }] }, call);
		assert.match(refused.error!, /id_rsa is outside this chat's folders/);
		assert.strictEqual(r.service.get('chat', 'm')!.nodes.r.children!.length, 2);
		assert.match((await r.tool('ui_render', { tree: { type: 'media', path: 'a.png' } })).error!, /relative and this chat has no folder/);
	});

	test('ui_ask shows one question with its context beside it and returns at once; the answer comes through ui_await', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const r = rig(store);
		const call = { cwd: '/proj' };
		const asked = await r.tool('ui_ask', {
			id: 'heroes', question: 'Use these two photos on the landing pages?', detail: 'They replace the shared backdrop.',
			options: ['Use both', { id: 'redo', label: 'Make them again' }], value: ['Use both'], submit_label: 'Confirm',
			context: [{ type: 'gallery', id: 'shots', items: ['public/a.webp', 'public/b.webp'] }],
		}, call);
		assert.strictEqual(asked.visual!.ref, 'volt-ui:heroes');
		assert.match(asked.text!, /^Asked "Use these two photos on the landing pages\?" in the reply \(surface "heroes"\)\. The user has not answered; the answer arrives through ui_await under id "heroes"\./);
		const surface = r.service.get('chat', 'heroes')!;
		assert.deepStrictEqual(surface.nodes[surface.root].children, ['shots', 'heroes']);
		assert.deepStrictEqual(surface.nodes.heroes.props.options, [{ id: 'Use both', label: 'Use both' }, { id: 'redo', label: 'Make them again' }]);
		assert.strictEqual(surface.nodes.heroes.props.detail, 'They replace the shared backdrop.');
		assert.strictEqual(r.attention.get('chat'), 'question', 'the chat says it waits on the user');
		r.service.act('chat', 'heroes', 'heroes', 'select', ['redo']);
		assert.strictEqual(r.attention.get('chat'), undefined);
		assert.match((await r.tool('ui_await', { wait: false })).text!, /picked "Make them again" for "Use these two photos on the landing pages\?"\. surface=heroes id=heroes component=choice event=select value=\["redo"\]/);
	}));

	test('ui_ask takes a form or a confirmation too, inside a surface already shown, and refuses a question with no way to answer', async () => {
		const r = rig(store);
		await r.tool('ui_render', { id: 'setup', tree: { type: 'stack', id: 'setup-root' } });
		const form = await r.tool('ui_ask', { question: 'Values for .env.local', fields: [{ id: 'KEY', label: 'Stripe test key', kind: 'text', required: true }], parent: 'setup-root' });
		assert.strictEqual(form.visual, undefined);
		assert.match(form.text!, /^Asked "Values for \.env\.local" inside "setup-root"\./);
		const confirm = await r.tool('ui_ask', { id: 'drop', question: 'Drop the staging database?', confirm: { destructive: true, require_text: 'staging', items: ['postgres://staging/app'] }, submit_label: 'Drop' });
		const node = r.service.get('chat', 'drop')!.nodes.drop;
		assert.deepStrictEqual([node.type, node.props.destructive, node.props.require_text, node.props.approve_label], ['approval', true, 'staging', 'Drop']);
		assert.strictEqual(r.service.get('chat', 'drop')!.values.drop, undefined, 'asking decided nothing');
		assert.strictEqual(r.attention.get('chat'), 'approval');
		assert.strictEqual(confirm.error, undefined);
		assert.match((await r.tool('ui_ask', { question: 'Which one?' })).error!, /Give one of `options`/);
		assert.match((await r.tool('ui_ask', { question: 'Both?', options: ['a'], confirm: true })).error!, /Give one of `options`/);
		assert.match((await r.tool('ui_ask', { id: 'drop', question: 'Again?', confirm: true })).error!, /already shown/);
	});

	test('a question in the tray keeps its own mark: only the mark this service set is cleared', async () => {
		const r = rig(store);
		await r.tool('ui_ask', { id: 'q', question: 'Ship it?', confirm: true });
		assert.strictEqual(r.attention.get('chat'), 'approval');
		r.attention.set('chat', 'question');
		r.service.act('chat', 'q', 'q', 'approve');
		assert.strictEqual(r.attention.get('chat'), 'question');
	});

	test('ui_read and ui_components answer without drawing anything', async () => {
		const r = rig(store);
		assert.strictEqual((await r.tool('ui_read', {})).text, 'No surface is shown in this chat.');
		await r.tool('ui_render', { id: 'a', tree: TREE });
		r.changes.length = 0;
		assert.match((await r.tool('ui_read', { surface: 'a' })).text!, /- go \(approval\) "Deploy\?" \[not decided\]/);
		assert.match((await r.tool('ui_components', {})).text!, /Progress and execution:\n- activity/);
		assert.strictEqual(r.changes.length, 0);
	});

	/** Plays a demo with a user who takes the first thing offered: approves, submits the defaults, presses each button once. */
	async function play(demoId: string): Promise<{ surfaces: readonly IUiSurface[]; calls: number; said: string[] }> {
		const r = rig(store);
		const chatId = `demo:${demoId}`;
		store.add(r.service.openLocalChat(chatId));
		const pressed = new Set<string>();
		const said: string[] = [];
		let calls = 0;
		const STOP = new Error('nothing left for the user to do');
		const userActs = (): boolean => {
			for (const surface of r.service.list(chatId)) {
				for (const node of Object.values(surface.nodes)) {
					const key = `${surface.id}:${node.id}`;
					const value = surface.values[node.id];
					let refusal: string | undefined = 'skip';
					if (node.type === 'approval' && !value) {
						refusal = r.service.act(chatId, surface.id, node.id, 'approve', { text: node.props.require_text });
					} else if (node.type === 'choice' && !value) {
						refusal = r.service.act(chatId, surface.id, node.id, 'select', node.props.value ?? [(node.props.options as { id: string }[])[0].id]);
					} else if (node.type === 'form' && !value) {
						refusal = r.service.act(chatId, surface.id, node.id, 'submit', Object.fromEntries((node.props.fields as { id: string; value?: unknown }[]).map(field => [field.id, field.value])));
					} else if (node.type === 'list' && node.props.select === 'multiple' && !value) {
						const open = (node.props.items as { id: string; done?: boolean }[]).filter(item => !item.done).map(item => item.id);
						refusal = open.length ? r.service.act(chatId, surface.id, node.id, 'select', open) : 'skip';
					} else if (node.type === 'button' && !node.props.href && !node.props.disabled && !pressed.has(key)) {
						pressed.add(key);
						refusal = r.service.act(chatId, surface.id, node.id, 'press');
					} else if (node.type === 'activity' && node.props.retryable && activityState(node) === 'failed' && !node.meta?.requested) {
						refusal = r.service.act(chatId, surface.id, node.id, 'retry');
					}
					if (refusal === undefined) {
						return true;
					}
					assert.strictEqual(refusal, 'skip', `${key}: ${refusal}`);
				}
			}
			return false;
		};
		const driver: IUiDemoDriver = {
			call: async (name, args) => {
				calls++;
				if (name === 'ui_await' && args.wait !== false && !userActs()) {
					throw STOP;
				}
				const result = await r.service.invoke(name, args, { chatId });
				assert.strictEqual(result.error, undefined, `${name} ${JSON.stringify(args).slice(0, 200)}`);
				assert.ok(!/Left out/.test(result.text ?? ''), `${name} sent props its components do not have: ${result.text}`);
				if (name === 'ui_await' && args.wait !== false) {
					assert.ok(parseUiDemoEvents(result.text ?? '').length > 0, 'the demo reads the user\'s action from the text an agent gets');
				}
				return result.text ?? '';
			},
			sleep: async () => { },
			say: text => said.push(text),
			asset: async name => `/tmp/${name}`,
		};
		await UI_DEMOS.find(demo => demo.id === demoId)!.run(driver).catch(err => {
			if (err !== STOP) {
				throw err;
			}
		});
		return { surfaces: r.service.list(chatId), calls, said };
	}

	test('demo: disk analysis runs from the scan to the cleanup report, deleting only after each approval', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { surfaces, said } = await play('disk');
		const nodes = surfaces[0].nodes;
		assert.strictEqual(activityState(nodes.scan), 'completed');
		assert.strictEqual(nodes.reclaim.props.value, '0.0');
		assert.ok((nodes.cleanup.props.items as { done?: boolean }[]).every(item => item.done));
		assert.ok(Object.values(nodes).some(node => node.type === 'compare'), 'a cleanup report');
		assert.strictEqual(hasLiveUi(surfaces[0]), false);
		assert.ok(said.length >= 3);
	}));

	test('demo: deployment goes through approval, stages, live log, the URL, and a rollback', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { surfaces } = await play('deploy');
		const nodes = surfaces[0].nodes;
		assert.strictEqual(surfaces[0].values.go.value, 'approved');
		assert.strictEqual(activityState(nodes.deploying), 'completed');
		assert.strictEqual(nodes.deploying.props.summary, 'https://app.acme.dev');
		assert.strictEqual(nodes.deploying.meta?.took?.length, 6);
		assert.ok((nodes.deploying.props.lines as string[]).some(line => line.includes('healthz: 200 OK')));
		assert.strictEqual(activityState(nodes.rolling), 'completed');
		assert.strictEqual(nodes.rollback.props.state, 'done');
	}));

	test('demo: the test run finds failures, fixes them and runs again to green', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { surfaces } = await play('tests');
		const nodes = surfaces[0].nodes;
		assert.strictEqual(activityState(nodes.run), 'failed');
		assert.strictEqual(activityState(nodes.fix), 'completed');
		assert.strictEqual(activityState(nodes.rerun), 'completed');
		assert.ok((nodes.failures.props.items as { done?: boolean }[]).every(item => item.done));
		assert.deepStrictEqual((nodes.results.props.segments as { value: number }[]).map(segment => segment.value), [635, 0, 5]);
		assert.ok((nodes['test-log'].props.lines as string[]).some(line => line.startsWith(' FAIL')));
	}));

	test('demo: the video export takes its settings from the form and ends with a preview and the file', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { surfaces } = await play('video');
		const nodes = surfaces[0].nodes;
		assert.deepStrictEqual(surfaces[0].values.settings.value, { resolution: '2160p', codec: 'h265', fps: 30, bitrate: 45, audio: true });
		assert.strictEqual(activityState(nodes.render), 'completed');
		assert.deepStrictEqual(nodes.render.children!.map(id => nodes[id].type), ['media', 'keyvalue', 'file']);
		assert.strictEqual(nodes['render-stats'], undefined);
	}));

	test('demo: the automation is created only after approval, then shows its next run and runs once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { surfaces } = await play('automation');
		const nodes = surfaces[0].nodes;
		assert.strictEqual(surfaces[0].values.create.value, 'approved');
		assert.deepStrictEqual((nodes.next.props.items as { label: string; value: string }[])[0], { label: 'Next run', value: 'Tomorrow at 08:30' });
		assert.strictEqual(activityState(nodes['first-run']), 'completed');
	}));
});
