/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { checkTree, IUiTreeResult, MAX_UI_LOG_LINES } from '../../../common/ui/agentUiComponents.js';
import {
	applyUiOps, createUiSurface, describeUiSurface, formatUiEvents, freeSurfaceId, hasLiveUi, IUiApplied, IUiSurface, parseUiSurface, recordUiEvent, replaceUiSurface, stallUiActivities,
	storedUiSurface, takeUiEvents, uiStepViews,
} from '../../../common/ui/agentUiState.js';

function surfaceOf(tree: unknown, now = 1000): IUiSurface {
	const checked = checkTree(tree, new Set());
	assert.ok(!('error' in checked), 'error' in checked ? checked.error : '');
	return createUiSurface('chat', 's', 'Test', checked as IUiTreeResult, now);
}

function apply(surface: IUiSurface, ops: unknown[], now = 2000): IUiApplied {
	const applied = applyUiOps(surface, ops, now);
	assert.ok(!('error' in applied), 'error' in applied ? applied.error : '');
	return applied as IUiApplied;
}

function act(surface: IUiSurface, node: string, event: string, value?: unknown, now = 3000) {
	const result = recordUiEvent(surface, node, event, value, now);
	assert.ok(!('error' in result), 'error' in result ? result.error : '');
	return result as Exclude<typeof result, { error: string }>;
}

function refused(surface: IUiSurface, node: string, event: string, value?: unknown): string {
	const result = recordUiEvent(surface, node, event, value, 3000);
	assert.ok('error' in result, 'expected a refusal');
	return (result as { error: string }).error;
}

const DEPLOY = {
	type: 'stack', id: 'root', children: [
		{ type: 'activity', id: 'deploy', title: 'Deploying', steps: ['Prepare', 'Build', 'Verify'], cancellable: true, retryable: true },
		{ type: 'log', id: 'out', lines: ['one'] },
		{ type: 'approval', id: 'go', title: 'Deploy?', require_text: 'production' },
		{ type: 'button', id: 'rollback', label: 'Roll Back', action: 'rollback' },
	],
};

suite('Volt agent UI state', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('surface ids come from the wanted name or the title and never repeat in a chat', () => {
		assert.strictEqual(freeSurfaceId(undefined, 'Disk Analysis!', new Set()), 'disk-analysis');
		assert.strictEqual(freeSurfaceId('deploy', 'x', new Set(['deploy', 'deploy-2'])), 'deploy-3');
		assert.strictEqual(freeSurfaceId(undefined, '???', new Set()), 'ui');
	});

	test('an update names what changed and leaves every other node as it was', () => {
		const surface = surfaceOf(DEPLOY);
		const { surface: next, change } = apply(surface, [{ id: 'deploy', current: 2, note: 'Bundling', percent: 40 }]);
		assert.deepStrictEqual([...change.nodes], ['deploy']);
		assert.strictEqual(change.structure.size, 0);
		assert.strictEqual(next.nodes.out, surface.nodes.out, 'an untouched node keeps its identity');
		assert.strictEqual(next.nodes.deploy.props.title, 'Deploying', 'props not named are kept');
		assert.strictEqual(next.nodes.deploy.props.note, 'Bundling');
		const cleared = apply(next, [{ id: 'deploy', note: null }]).surface;
		assert.strictEqual(cleared.nodes.deploy.props.note, undefined);
	});

	test('ops apply together or not at all', () => {
		const surface = surfaceOf(DEPLOY);
		const result = applyUiOps(surface, [{ id: 'deploy', percent: 10 }, { id: 'missing', value: 1 }], 2000);
		assert.ok('error' in result && /no component "missing"/.test(result.error));
		const bad = applyUiOps(surface, [{ id: 'deploy', state: 'exploded' }], 2000);
		assert.ok('error' in bad && /expected one of queued/.test(bad.error));
	});

	test('log lines append without redrawing, and old lines are dropped past the cap', () => {
		const surface = surfaceOf(DEPLOY);
		const { surface: next, change } = apply(surface, [{ op: 'log', id: 'out', lines: 'two\nthree\r\n' }, { op: 'log', id: 'deploy', lines: ['\u001b[32mgreen\u001b[0m'] }]);
		assert.deepStrictEqual(next.nodes.out.props.lines, ['one', 'two', 'three']);
		assert.deepStrictEqual(next.nodes.deploy.props.lines, ['green'], 'terminal colour codes are stripped');
		assert.deepStrictEqual([...change.appended], [['out', 2], ['deploy', 1]]);
		assert.strictEqual(change.nodes.size, 0);
		const many = apply(next, [{ op: 'log', id: 'out', lines: Array.from({ length: MAX_UI_LOG_LINES + 10 }, (_, i) => `l${i}`) }]).surface;
		assert.strictEqual((many.nodes.out.props.lines as string[]).length, MAX_UI_LOG_LINES);
		assert.strictEqual(many.nodes.out.meta?.dropped, 13);
		assert.ok('error' in applyUiOps(surface, [{ op: 'log', id: 'go', lines: ['x'] }], 2000));
	});

	test('append, replace and remove change only the parent\'s child list', () => {
		const surface = surfaceOf(DEPLOY);
		const added = apply(surface, [{ op: 'append', id: 'root', before: 'out', children: [{ type: 'stat', id: 'n', label: 'Files', value: '74' }] }]);
		assert.deepStrictEqual(added.surface.nodes.root.children, ['deploy', 'n', 'out', 'go', 'rollback']);
		assert.deepStrictEqual([...added.change.structure], ['root']);
		const replaced = apply(added.surface, [{ op: 'replace', id: 'go', node: { type: 'callout', text: 'Deployed' } }]);
		assert.strictEqual(replaced.surface.nodes.go.type, 'callout', 'the replacement keeps the id unless it names another');
		const removed = apply(replaced.surface, [{ op: 'remove', id: 'n' }]);
		assert.deepStrictEqual(removed.surface.nodes.root.children, ['deploy', 'out', 'go', 'rollback']);
		assert.strictEqual(removed.surface.nodes.n, undefined);
		const gone = apply(removed.surface, [{ op: 'remove', id: 'root' }]);
		assert.strictEqual(gone.surface.removed, true);
		assert.strictEqual(gone.change.all, true);
		assert.ok('error' in applyUiOps(surface, [{ op: 'append', id: 'out', children: [{ type: 'text', text: 'x' }] }], 2000), 'a log takes no children');
		assert.ok('error' in applyUiOps(surface, [{ op: 'append', id: 'root', children: [{ type: 'text', id: 'deploy', text: 'x' }] }], 2000), 'ids stay unique');
	});

	test('an activity is timed by Volt: when it started, how long each stage took, when it ended', () => {
		let surface = surfaceOf(DEPLOY, 1000);
		assert.strictEqual(surface.nodes.deploy.meta?.startedAt, 1000);
		assert.deepStrictEqual(uiStepViews(surface.nodes.deploy).map(step => step.state), ['running', 'pending', 'pending']);
		surface = apply(surface, [{ id: 'deploy', current: 2 }], 6000).surface;
		surface = apply(surface, [{ id: 'deploy', percent: 50 }], 8000).surface;
		surface = apply(surface, [{ id: 'deploy', current: 3 }], 20000).surface;
		assert.deepStrictEqual(surface.nodes.deploy.meta?.took, [5000, 14000, null]);
		assert.deepStrictEqual(uiStepViews(surface.nodes.deploy).map(step => [step.state, step.duration]), [['done', '5s'], ['done', '14s'], ['running', undefined]]);
		surface = apply(surface, [{ id: 'deploy', state: 'completed' }], 23000).surface;
		assert.strictEqual(surface.nodes.deploy.meta?.endedAt, 23000);
		assert.deepStrictEqual(surface.nodes.deploy.meta?.took, [5000, 14000, 3000]);
		assert.deepStrictEqual(uiStepViews(surface.nodes.deploy).map(step => step.state), ['done', 'done', 'done']);
		assert.strictEqual(hasLiveUi(surface), false);
	});

	test('a failed activity marks the stage it failed in, and a retry starts its clock again', () => {
		let surface = apply(surfaceOf(DEPLOY, 1000), [{ id: 'deploy', current: 2 }], 2000).surface;
		surface = apply(surface, [{ id: 'deploy', state: 'failed' }], 5000).surface;
		assert.deepStrictEqual(uiStepViews(surface.nodes.deploy).map(step => step.state), ['done', 'failed', 'skipped']);
		surface = act(surface, 'deploy', 'retry').surface;
		assert.strictEqual(surface.nodes.deploy.meta?.requested, 'retry');
		assert.match(refused(surface, 'deploy', 'retry'), /not available/, 'one request at a time');
		surface = apply(surface, [{ id: 'deploy', state: 'running', current: 1 }], 9000).surface;
		assert.strictEqual(surface.nodes.deploy.meta?.requested, undefined);
		assert.strictEqual(surface.nodes.deploy.meta?.startedAt, 9000);
		assert.strictEqual(surface.nodes.deploy.meta?.endedAt, undefined);
	});

	test('cancel is a request to the agent: the state changes only when the agent changes it', () => {
		let surface = surfaceOf(DEPLOY);
		const pressed = act(surface, 'deploy', 'cancel');
		surface = pressed.surface;
		assert.strictEqual(surface.nodes.deploy.props.state, undefined, 'nothing was cancelled by the click');
		assert.strictEqual(surface.nodes.deploy.meta?.requested, 'cancel');
		assert.strictEqual(pressed.event.event, 'cancel');
		surface = apply(surface, [{ id: 'deploy', percent: 60 }]).surface;
		assert.strictEqual(surface.nodes.deploy.meta?.requested, 'cancel', 'an unrelated update keeps "Cancelling" up');
		surface = apply(surface, [{ id: 'deploy', state: 'cancelled' }]).surface;
		assert.strictEqual(surface.nodes.deploy.meta?.requested, undefined);
		assert.match(refused(surface, 'deploy', 'cancel'), /not available/);
	});

	test('an approval is decided once, by the user, and only with the typed word when one is asked', () => {
		let surface = surfaceOf(DEPLOY);
		assert.strictEqual(surface.values.go, undefined, 'showing it decided nothing');
		assert.match(refused(surface, 'go', 'approve'), /Type "production"/);
		assert.match(refused(surface, 'go', 'approve', { text: 'prod' }), /Type "production"/);
		const approved = act(surface, 'go', 'approve', { text: ' Production ' });
		surface = approved.surface;
		assert.deepStrictEqual(surface.values.go, { value: 'approved', event: 'approve', at: 3000 });
		assert.strictEqual(approved.event.label, 'APPROVED "Deploy?"');
		assert.match(refused(surface, 'go', 'deny'), /already decided/);
		assert.match(refused(surface, 'go', 'approve', { text: 'production' }), /already decided/);
	});

	test('the agent cannot decide an approval: `set` has no prop for it and values are not its to write', () => {
		const surface = surfaceOf(DEPLOY);
		const { surface: next, ignored } = apply(surface, [{ id: 'go', decision: 'approved', value: 'approved', approved: true, state: 'pending' }]);
		assert.strictEqual(next.values.go, undefined);
		assert.deepStrictEqual(ignored, ['ops[0].decision', 'ops[0].value', 'ops[0].approved']);
		const withdrawn = apply(surface, [{ id: 'go', state: 'withdrawn' }]).surface;
		assert.match(refused(withdrawn, 'go', 'approve', { text: 'production' }), /withdrawn/);
	});

	test('a pressed button is busy until the agent answers; a second press is refused', () => {
		let surface = surfaceOf(DEPLOY);
		const pressed = act(surface, 'rollback', 'press');
		surface = pressed.surface;
		assert.strictEqual(pressed.event.value, 'rollback');
		assert.strictEqual(surface.nodes.rollback.props.state, 'busy');
		assert.match(refused(surface, 'rollback', 'press'), /cannot be pressed/);
		surface = apply(surface, [{ id: 'rollback', state: 'idle' }]).surface;
		assert.ok(act(surface, 'rollback', 'press'));
	});

	test('picks and form values are checked against what was offered', () => {
		const surface = surfaceOf({
			type: 'stack', children: [
				{ type: 'choice', id: 'env', options: [{ id: 'staging', label: 'Staging' }, { id: 'production', label: 'Production' }] },
				{ type: 'form', id: 'f', fields: [{ id: 'fps', label: 'Frame rate', kind: 'number', min: 1, max: 120, required: true }, { id: 'codec', label: 'Format', kind: 'select', options: ['h264', 'h265'] }, { id: 'audio', label: 'Audio', kind: 'toggle' }, { id: 'at', label: 'Time', kind: 'time' }] },
				{ type: 'list', id: 'l', select: 'multiple', items: [{ id: 'a', title: 'A', actions: ['Clean'] }, { id: 'b', title: 'B', done: true, actions: ['Clean'] }] },
				{ type: 'toggle', id: 't', label: 'Notify', value: true },
			],
		});
		assert.match(refused(surface, 'env', 'select', ['moon']), /Pick one option/);
		assert.match(refused(surface, 'env', 'select', ['staging', 'production']), /Pick one option/);
		assert.deepStrictEqual(act(surface, 'env', 'select', ['production']).surface.values.env.value, ['production']);
		assert.match(refused(surface, 'f', 'submit', { codec: 'h264' }), /Frame rate is required/);
		assert.match(refused(surface, 'f', 'submit', { fps: 500 }), /up to 120/);
		assert.match(refused(surface, 'f', 'submit', { fps: 30, codec: 'av1' }), /pick one of the options/);
		assert.match(refused(surface, 'f', 'submit', { fps: 30, at: '25:00' }), /time like 09:30/);
		assert.deepStrictEqual(act(surface, 'f', 'submit', { fps: '30', codec: 'h265', audio: true, at: '08:30', extra: 'ignored' }).event.value, { fps: 30, codec: 'h265', audio: true, at: '08:30' });
		assert.deepStrictEqual(act(surface, 'l', 'action', { item: 'a', action: 'Clean' }).event.value, { item: 'a', action: 'Clean' });
		assert.match(refused(surface, 'l', 'action', { item: 'b', action: 'Clean' }), /no longer offered/);
		assert.deepStrictEqual(act(surface, 'l', 'select', ['a', 'zzz']).event.value, ['a']);
		assert.strictEqual(act(surface, 't', 'toggle', false).surface.values.t.value, false);
		assert.match(refused(surface, 't', 'press'), /toggle has no press/);
	});

	test('what the user did reaches the agent once, in words and as data', () => {
		let surface = surfaceOf(DEPLOY);
		surface = act(surface, 'rollback', 'press', undefined, 3000).surface;
		surface = act(surface, 'go', 'deny', undefined, 4000).surface;
		const taken = takeUiEvents(surface);
		assert.strictEqual(formatUiEvents(taken.events), [
			'- The user pressed "Roll Back". surface=s id=rollback component=button event=press value="rollback"',
			'- The user DECLINED "Deploy?". surface=s id=go component=approval event=deny value="declined"',
		].join('\n'));
		assert.deepStrictEqual(takeUiEvents(taken.surface).events, []);
		assert.strictEqual(taken.surface.values.go.value, 'declined', 'the decision stays on the surface');
	});

	test('when the turn ends, live activities stall and offer Continue; background ones stay live', () => {
		let surface = surfaceOf({ type: 'stack', children: [{ type: 'activity', id: 'a', title: 'Build' }, { type: 'activity', id: 'b', title: 'Watch', background: true }, { type: 'activity', id: 'c', title: 'Done', state: 'completed' }, { type: 'button', id: 'x', label: 'Go' }] });
		surface = act(surface, 'x', 'press').surface;
		const stalled = stallUiActivities(surface)!;
		assert.deepStrictEqual([...stalled.change.nodes].sort(), ['a', 'x']);
		surface = stalled.surface;
		assert.strictEqual(surface.nodes.a.meta?.stalled, true);
		assert.strictEqual(surface.nodes.b.meta?.stalled, undefined);
		assert.strictEqual(surface.nodes.x.props.state, 'idle', 'nobody is acting on the press any more');
		assert.strictEqual(stallUiActivities(surface), undefined, 'already stalled');
		surface = act(surface, 'a', 'continue').surface;
		assert.strictEqual(surface.nodes.a.meta?.requested, 'continue');
		surface = apply(surface, [{ id: 'a', note: 'Back on it' }]).surface;
		assert.strictEqual(surface.nodes.a.meta?.stalled, undefined, 'the agent is driving it again');
	});

	test('a surface survives being stored: nodes, what the user set, unread events; logs keep their tail', () => {
		let surface = surfaceOf(DEPLOY);
		surface = apply(surface, [{ op: 'log', id: 'out', lines: Array.from({ length: 600 }, (_, i) => `l${i}`) }, { id: 'deploy', current: 2 }]).surface;
		surface = act(surface, 'go', 'approve', { text: 'production' }).surface;
		const restored = parseUiSurface(JSON.parse(JSON.stringify(storedUiSurface(surface))))!;
		assert.strictEqual((restored.nodes.out.props.lines as string[]).length, 400);
		assert.strictEqual(restored.nodes.out.meta?.dropped, 201);
		assert.deepStrictEqual(restored.nodes.deploy, JSON.parse(JSON.stringify(surface.nodes.deploy)));
		assert.deepStrictEqual(restored.values.go, surface.values.go);
		assert.strictEqual(restored.events.length, 1);
		assert.deepStrictEqual(restored.nodes.root.children, surface.nodes.root.children);
	});

	test('stored data is checked again: a broken node is dropped, a component this Volt lacks is kept by name, junk is refused', () => {
		const surface = surfaceOf(DEPLOY);
		const raw = JSON.parse(JSON.stringify(surface));
		raw.nodes.rollback.props = { label: 42, onclick: 'x' };
		raw.nodes.out.props = { lines: 'not a list of lines', variant: 'neon' };
		raw.nodes.go.type = 'hologram';
		raw.values.deploy = 'nope';
		const restored = parseUiSurface(raw)!;
		assert.deepStrictEqual(restored.nodes.rollback.props, { label: '42' });
		assert.strictEqual(restored.nodes.out, undefined);
		assert.deepStrictEqual(restored.nodes.root.children, ['deploy', 'go', 'rollback']);
		assert.deepStrictEqual([restored.nodes.go.type, restored.nodes.go.props], ['hologram', {}]);
		assert.deepStrictEqual(restored.values, {});
		assert.strictEqual(parseUiSurface({ id: 's' }), undefined);
		assert.strictEqual(parseUiSurface('x'), undefined);
	});

	test('rendering a surface again keeps an activity\'s clock when its id and type stay', () => {
		const surface = surfaceOf(DEPLOY, 1000);
		const tree = checkTree({ type: 'stack', id: 'root', children: [{ type: 'activity', id: 'deploy', title: 'Deploying', state: 'running' }, { type: 'text', id: 'go', text: 'new' }] }, new Set()) as IUiTreeResult;
		const next = replaceUiSurface(act(surface, 'go', 'deny').surface, 'Again', tree, 9000);
		assert.strictEqual(next.nodes.deploy.meta?.startedAt, 1000);
		assert.strictEqual(next.values.go, undefined, 'a decision does not carry over to a new tree');
		assert.strictEqual(next.events.length, 1, 'what the user did is still delivered');
	});

	test('ui_read describes the tree, states and what the user set', () => {
		let surface = surfaceOf(DEPLOY);
		surface = act(surface, 'deploy', 'cancel').surface;
		const text = describeUiSurface(surface);
		assert.ok(text.includes('- deploy (activity) "Deploying" [state=running; user asked to cancel]'), text);
		assert.ok(text.includes('- go (approval) "Deploy?" [not decided]'), text);
		assert.ok(text.includes('Not yet read:'), text);
	});
});
