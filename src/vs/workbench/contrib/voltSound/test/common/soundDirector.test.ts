/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IVoltEvent, IVoltEventEnvelope } from '../../../../services/voltRuntime/common/events.js';
import { advance, createDirector, direct, DIRECTOR, IDirectorState, ISoundCue, ISoundEvent, MAX_VOICES, SoundScene, soundTarget } from '../../common/soundDirector.js';
import { toolActivity, toSoundEvents } from '../../common/soundEvents.js';

suite('Volt sound: director', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	class Stage {
		state: IDirectorState = createDirector(0);
		now = 0;
		readonly scenes: [number, SoundScene][] = [];
		readonly cues: ISoundCue[] = [];
		private count = 0;
		tell(session: string, kind: ISoundEvent['kind'], more: Partial<ISoundEvent> = {}): void {
			this.state = direct(this.state, { id: `${session}:${this.count++}`, session, kind, at: this.now, ...more });
		}
		/** A quick tool, or with an `id` one that goes on. */
		tool(session: string, activity: ISoundEvent['activity'], id?: string): void {
			const call = id ?? `t${this.count++}`;
			this.tell(session, 'tool.start', { id: `${session}:${call}:start`, activity });
			if (!id) { this.tell(session, 'tool.end', { id: `${session}:${call}:end` }); }
		}
		run(seconds: number, each?: (second: number) => void): void {
			for (let i = 0; i < seconds * 2; i++) {
				this.now += 500;
				if (i % 2 === 0) { each?.(i / 2); }
				const before = this.state.scene, step = advance(this.state, this.now);
				this.state = step.state;
				if (step.cue) { this.cues.push(step.cue); }
				if (this.state.scene !== before) { this.scenes.push([this.now / 1000, this.state.scene]); }
			}
		}
	}

	test('rapid switches between tools do not flip the scene', () => {
		const stage = new Stage();
		stage.tell('a', 'turn.start');
		stage.run(120, second => stage.tool('a', (['explore', 'execute', 'write', 'browse'] as const)[second % 4]));
		assert.ok(stage.scenes.length <= 4, JSON.stringify(stage.scenes));
		for (let i = 1; i < stage.scenes.length; i++) {
			assert.ok(stage.scenes[i][0] - stage.scenes[i - 1][0] >= DIRECTOR.urgentDwell / 1000);
		}
		assert.deepStrictEqual(stage.cues, []);
	});

	test('the scene follows the work once it has settled, and rests at the end', () => {
		const stage = new Stage();
		stage.tell('a', 'turn.start');
		stage.run(20);
		assert.strictEqual(stage.state.scene, 'thinking');
		stage.run(60, () => stage.tool('a', 'explore'));
		assert.strictEqual(stage.state.scene, 'exploring');
		stage.run(80, () => stage.tool('a', 'write'));
		assert.strictEqual(stage.state.scene, 'writing');
		stage.tell('a', 'turn.done');
		stage.run(6);
		assert.strictEqual(stage.state.scene, 'resolving');
		stage.run(40);
		assert.strictEqual(stage.state.scene, 'idle');
		assert.deepStrictEqual(stage.cues.map(cue => cue.kind), ['finished']);
	});

	test('several agents are one scene with a seat each, and a seat is free again after', () => {
		const stage = new Stage();
		for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) { stage.tell(id, 'turn.start', id === 'a' ? {} : { parent: 'a' }); }
		stage.run(12);
		assert.strictEqual(stage.state.scene, 'parallel');
		assert.strictEqual(new Set(Object.values(stage.state.agents).map(agent => agent.seat)).size, 6);
		assert.strictEqual(soundTarget(stage.state).voices.length, MAX_VOICES);
		stage.tell('b', 'turn.done', { parent: 'a' });
		stage.tell('c', 'session.end');
		assert.deepStrictEqual(Object.keys(stage.state.agents), ['a', 'd', 'e', 'f']);
		stage.tell('g', 'turn.start');
		assert.strictEqual(stage.state.agents['g'].seat, 1);
		stage.run(2);
		assert.deepStrictEqual(stage.cues, [], 'subagents end quietly');
	});

	test('approval cues at once, others keep their distance, and an answered one is not played late', () => {
		const stage = new Stage();
		for (const id of ['a', 'b']) { stage.tell(id, 'turn.start'); }
		stage.run(5);
		stage.tell('a', 'approval.ask');
		stage.run(1);
		assert.deepStrictEqual(stage.cues.map(cue => cue.kind), ['approval']);
		stage.tell('b', 'approval.ask');
		stage.run(2);
		stage.tell('b', 'approval.done');
		stage.run(20);
		assert.strictEqual(stage.cues.length, 1);
		stage.tell('a', 'approval.done');
		stage.tell('b', 'turn.done');
		stage.tell('a', 'turn.failed');
		stage.run(20);
		assert.deepStrictEqual(stage.cues.map(cue => cue.kind), ['approval', 'failure'], 'the more important of two at once');
		for (let i = 0; i < 20; i++) {
			stage.tell('c', 'turn.start');
			stage.run(1);
			stage.tell('c', 'turn.done');
		}
		stage.run(1);
		assert.ok(stage.cues.length <= 5, `${stage.cues.length} cues in 20 s`);
		for (let i = 1; i < stage.cues.length; i++) { assert.ok(stage.cues[i].at - stage.cues[i - 1].at >= DIRECTOR.cueGap); }
	});

	test('waiting for the user, a long command and repeated failures have scenes of their own', () => {
		const stage = new Stage();
		stage.tell('a', 'turn.start');
		stage.run(10);
		stage.tell('a', 'approval.ask');
		stage.run(8);
		assert.strictEqual(stage.state.scene, 'waiting');
		stage.tell('a', 'approval.done');
		stage.tool('a', 'execute', 'build');
		stage.run(130);
		assert.strictEqual(stage.state.scene, 'longRunning');
		stage.tell('a', 'tool.error', { id: 'a:build:error' });
		stage.tell('a', 'tool.error');
		stage.tell('a', 'tool.error');
		stage.run(8);
		assert.strictEqual(stage.state.scene, 'trouble');
	});

	test('events seen by two windows count once, and stopping by hand is silent', () => {
		const stage = new Stage();
		stage.tell('a', 'turn.start', { id: 'same' });
		const { state } = stage;
		stage.tell('a', 'turn.start', { id: 'same' });
		assert.strictEqual(stage.state, state);
		stage.run(3);
		stage.tell('a', 'turn.stopped');
		stage.run(12);
		assert.deepStrictEqual(stage.cues, []);
		assert.strictEqual(Object.values(stage.state.agents).filter(agent => agent.running).length, 0);
	});

	test('an agent that vanished without a word is let go', () => {
		const stage = new Stage();
		stage.tell('a', 'turn.start');
		stage.state = advance(stage.state, DIRECTOR.silentAgent + 1_000).state;
		assert.deepStrictEqual(stage.state.agents, {});
	});

	test('muted agents lose their voice only', () => {
		const stage = new Stage();
		for (const id of ['a', 'b']) { stage.tell(id, 'turn.start'); }
		const target = soundTarget(stage.state, id => id === 'a' ? 0 : 1);
		assert.deepStrictEqual(target.voices.map(voice => voice.level > 0), [false, true]);
	});

	test('runtime events of any provider become the same few events', () => {
		const envelope = (event: IVoltEvent): IVoltEventEnvelope => ({ seq: 1, runId: 'r', sessionId: 's', timestamp: 5, event });
		const kinds = (event: IVoltEvent) => toSoundEvents(envelope(event)).map(item => [item.kind, item.session, item.activity ?? item.parent]);
		assert.deepStrictEqual([
			kinds({ type: 'run.start', runId: 'r', mode: 'agent' }),
			kinds({ type: 'usage', input: 1, output: 1 }),
			kinds({ type: 'tool.start', callId: 'c', name: 'Bash' }),
			kinds({ type: 'tool.start', callId: 'c', name: 'anything', kind: 'edit' }),
			kinds({ type: 'tool.end', callId: 'c', exitCode: 1 }),
			kinds({ type: 'run.end', runId: 'r', reason: 'abort' }),
			kinds({ type: 'subagent.spawned', childId: 'k', title: 'Look', source: 'claude' }),
			kinds({ type: 'subagent.event', childId: 'k', event: { type: 'tool.start', callId: 'c', name: 'Grep' } }),
			kinds({ type: 'subagent.completed', childId: 'k', status: 'failed' }),
		], [
			[['turn.start', 's', undefined]], [], [['tool.start', 's', 'execute']], [['tool.start', 's', 'write']], [['tool.end', 's', undefined]], [['turn.stopped', 's', undefined]],
			[['turn.start', 'k', 's']], [['tool.start', 'k', 'explore']], [['turn.stopped', 'k', 's']],
		]);
		const started = toSoundEvents(envelope({ type: 'tool.start', callId: 'c', name: 'Read' })), ended = toSoundEvents(envelope({ type: 'tool.end', callId: 'c' }));
		const state = [...started, ...ended].reduce(direct, createDirector(0));
		assert.deepStrictEqual(state.agents['s'].tools, {}, 'the end finds its start');
		const pieces = [1, 2, 3].flatMap(() => toSoundEvents(envelope({ type: 'text.delta', id: 'm', delta: 'x' })));
		assert.deepStrictEqual([new Set(pieces.map(piece => piece.id)).size, pieces[0].activity], [1, 'write'], 'one message, however many pieces');
		assert.deepStrictEqual([toolActivity('execute', 'mcp.volt.find_files'), toolActivity('execute', 'Bash')], ['explore', 'execute']);
		const guarded = [...toSoundEvents(envelope({ type: 'tool.start', callId: 'c', name: 'mcp.volt.find_files', kind: 'execute' })), ...toSoundEvents(envelope({ type: 'tool.start', callId: 'g', name: 'Guardian Review', kind: 'think' }))].reduce(direct, createDirector(0));
		assert.strictEqual(guarded.agents['s'].activity, 'explore');
		assert.deepStrictEqual(['mcp__volt__browser_run', 'WebFetch', 'read_file', 'apply_patch', 'delegate_task', 'whatever'].map(name => toolActivity(undefined, name)), ['browse', 'browse', 'explore', 'write', 'delegate', 'execute']);
	});
});
