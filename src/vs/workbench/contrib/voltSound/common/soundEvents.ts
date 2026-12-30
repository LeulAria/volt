/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltEventEnvelope } from '../../../services/voltRuntime/common/events.js';
import type { ToolKind } from '../../../services/voltRuntime/common/harness/workLog.js';
import { ISoundEvent, SoundActivity, SoundEventKind } from './soundDirector.js';

/** What the runtime says, for any provider, as what the director hears. */

const BY_KIND: Readonly<Record<ToolKind, SoundActivity | undefined>> = {
	read: 'explore', search: 'explore', edit: 'write', execute: 'execute', fetch: 'browse', browser: 'browse', think: 'think', delegate: 'delegate', other: undefined,
};

const BY_NAME: readonly (readonly [RegExp, SoundActivity])[] = [
	[/browser|navigate|webfetch|websearch|web_|fetch|playground/i, 'browse'],
	[/task|agent|delegate|spawn/i, 'delegate'],
	[/bash|shell|terminal|exec|command|run_|test/i, 'execute'],
	[/edit|write|patch|replace|create|notebook/i, 'write'],
	[/read|grep|glob|search|find|list|^ls$|symbol|nav/i, 'explore'],
	[/think|plan|todo/i, 'think'],
];

export function toolActivity(kind: ToolKind | undefined, name: string): SoundActivity {
	// Codex calls every MCP tool a command: there the name knows better.
	const said = kind === 'execute' && /^mcp[._]/i.test(name) ? undefined : kind && BY_KIND[kind];
	return said ?? BY_NAME.find(([pattern]) => pattern.test(name))?.[1] ?? 'execute';
}

/** Bookkeeping says nothing about the work and is left out. */
export function toSoundEvents(envelope: IVoltEventEnvelope): ISoundEvent[] {
	const { event, sessionId: session, timestamp: at } = envelope;
	const make = (kind: SoundEventKind, id: string, more?: Partial<ISoundEvent>): ISoundEvent[] => [{ id: `${session}:${id}`, kind, session, at, ...more }];
	switch (event.type) {
		case 'run.start':
			return make('turn.start', `${event.runId}:run`);
		case 'run.end':
			return make(event.reason === 'done' ? 'turn.done' : event.reason === 'fail' ? 'turn.failed' : 'turn.stopped', `${event.runId}:end`);
		// Agents over ACP stream without saying they start. Every piece of one message has the same id here, so it counts once.
		case 'reasoning.start':
		case 'reasoning.delta':
			return make('activity', `${envelope.runId}:think:${event.id}`, { activity: 'think' });
		case 'text.start':
		case 'text.delta':
			return make('activity', `${envelope.runId}:write:${event.id}`, { activity: 'write' });
		case 'tool.start':
			return make('tool.start', `${event.callId}:start`, { activity: toolActivity(event.kind, event.name) });
		case 'tool.end':
			// A command that exits with an error is how agents find things out; only a broken call is trouble.
			return make(event.error ? 'tool.error' : 'tool.end', `${event.callId}:${event.error ? 'error' : 'end'}`);
		case 'access.ask':
			return make('approval.ask', `${event.request.id}:ask`);
		case 'access.resolved':
			return make('approval.done', `${event.requestId}:answer`);
		case 'question.ask':
			return make('approval.ask', `${event.request.id}:ask`);
		case 'question.resolved':
			return make('approval.done', `${event.requestId}:answer`);
		case 'subagent.spawned':
			return [{ id: `${event.childId}:spawn`, kind: 'turn.start', session: event.childId, at, parent: session, title: event.title }];
		case 'subagent.completed':
			return [{ id: `${event.childId}:end`, kind: event.status === 'completed' ? 'turn.done' : 'turn.stopped', session: event.childId, at, parent: session }];
		case 'subagent.event':
			return toSoundEvents({ ...envelope, sessionId: event.childId, event: event.event }).filter(inner => inner.kind !== 'turn.done' && inner.kind !== 'turn.failed').map(inner => ({ ...inner, parent: session }));
		default:
			return [];
	}
}
