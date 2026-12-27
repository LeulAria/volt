/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { clamp, SOUND_LAYERS, SoundLayer } from './soundIdentity.js';
import { SoundCueKind } from './soundScore.js';

/**
 * The director: what agents do in, how the music should be out. Pure: the same events give the
 * same music. Routine work only leans on the texture; the scene moves when the work has really
 * changed; and three moments speak (an agent needs you, a turn finished, a turn failed).
 */

export type SoundActivity = 'think' | 'explore' | 'write' | 'execute' | 'browse' | 'delegate';

export type SoundEventKind =
	| 'turn.start' | 'turn.done' | 'turn.failed' | 'turn.stopped'
	| 'activity'
	| 'tool.start' | 'tool.end' | 'tool.error'
	| 'approval.ask' | 'approval.done'
	| 'session.end';

/** One thing an agent did, whatever its provider. */
export interface ISoundEvent {
	/** Unique per happening: windows that see the same event do not count it twice. */
	readonly id: string;
	readonly kind: SoundEventKind;
	readonly session: string;
	/** Epoch ms. */
	readonly at: number;
	readonly activity?: SoundActivity;
	/** The chat that delegated to this one: a subagent ends without a cue of its own. */
	readonly parent?: string;
	readonly title?: string;
}

export type SoundScene = 'idle' | 'thinking' | 'exploring' | 'writing' | 'executing' | 'browsing' | 'parallel' | 'longRunning' | 'resolving' | 'trouble' | 'waiting';
export const SOUND_SCENES: readonly SoundScene[] = ['idle', 'thinking', 'exploring', 'writing', 'executing', 'browsing', 'parallel', 'longRunning', 'resolving', 'trouble', 'waiting'];

interface ISceneShape {
	/** dB per layer over the soundscape's own mix. -60 is silent. */
	readonly mix: Readonly<Record<SoundLayer, number>>;
	readonly intensity: number;
	readonly density: number;
	readonly brightness: number;
}

const shape = (intensity: number, density: number, brightness: number, bed: number, strings: number, piano: number, glow: number, pulse: number, air: number, voices: number): ISceneShape => ({
	intensity, density, brightness, mix: { bed, strings, piano, glow, pulse, air, voices },
});

/** How each scene sounds: intensity, density, brightness, then bed, strings, piano, glow, pulse, air, voices. */
export const SCENE_SHAPES: Readonly<Record<SoundScene, ISceneShape>> = {
	idle: shape(0.12, 0.3, 0.32, -2, -16, -3, -6, -60, -2, -60),
	thinking: shape(0.3, 0.35, 0.38, 0, -8, -3, -3, -60, -2, -3),
	exploring: shape(0.4, 0.55, 0.55, -1, -9, -1, 0, -12, 2, -1),
	writing: shape(0.5, 0.75, 0.52, 0, -5, 1, -3, -9, -3, 0),
	executing: shape(0.58, 0.45, 0.44, 0, -5, -4, -5, 0, -2, 0),
	browsing: shape(0.42, 0.45, 0.62, -2, -10, -2, 2, -14, 3, 0),
	parallel: shape(0.72, 0.6, 0.6, 0, 0, -2, -2, -3, -2, 3),
	longRunning: shape(0.36, 0.25, 0.36, 1, -9, -6, -5, -5, 0, -2),
	resolving: shape(0.34, 0.5, 0.66, 0, -3, 0, 0, -60, -2, -8),
	trouble: shape(0.4, 0.2, 0.16, 1, -4, -8, -14, -6, -3, -4),
	waiting: shape(0.22, 0.2, 0.42, -3, -9, -7, -2, -60, 0, -6),
};

export interface ISoundAgent {
	readonly id: string;
	readonly title?: string;
	readonly parent?: string;
	/** Its place in the stereo field and its register; free again when it leaves. */
	readonly seat: number;
	readonly running: boolean;
	readonly waiting: boolean;
	readonly activity: SoundActivity;
	readonly turnSince: number;
	readonly lastAt: number;
	/** Tools under way: call id to when it started. */
	readonly tools: Readonly<Record<string, number>>;
	/** When its recent errors happened. */
	readonly errors: readonly number[];
}

export interface ISoundCue {
	readonly kind: SoundCueKind;
	readonly session: string;
	readonly at: number;
	/** 0-1: quieter while other agents carry on. */
	readonly level: number;
}

export interface IDirectorState {
	readonly now: number;
	readonly agents: Readonly<Record<string, ISoundAgent>>;
	readonly scene: SoundScene;
	readonly sceneSince: number;
	/** The scene the work points at, and since when: it has to last before the music follows. */
	readonly wish: SoundScene;
	readonly wishSince: number;
	/** Seconds-weighted share of each activity over about half a minute. */
	readonly leaning: Readonly<Record<SoundActivity, number>>;
	/** Events per second, smoothed. */
	readonly pace: number;
	readonly intensity: number;
	readonly density: number;
	readonly brightness: number;
	/** When the last turn finished with nothing else running. */
	readonly resolvedAt: number;
	readonly failedAt: number;
	readonly lastCueAt: number;
	readonly pending: ISoundCue | undefined;
	readonly seen: readonly string[];
	/** When anything last ran: silence follows a long rest. */
	readonly activeAt: number;
}

export const DIRECTOR = {
	/** A scene lasts at least this long, ms. */
	dwell: 14_000,
	/** The work has to point elsewhere this long first. */
	settle: 5_000,
	/** Scenes the user should notice sooner. */
	urgentDwell: 4_000,
	urgentSettle: 1_200,
	resolveFor: 14_000,
	troubleFor: 25_000,
	/** Never two cues closer than this. */
	cueGap: 9_000,
	/** A waiting cue older than this is stale and dropped. */
	cueKeep: 20_000,
	longTool: 90_000,
	/** An agent that says nothing for this long without a tool under way is gone. */
	silentAgent: 15 * 60_000,
	silentTool: 3 * 60 * 60_000,
	seen: 400,
	maxAgents: 24,
} as const;

const NO_LEANING: Readonly<Record<SoundActivity, number>> = { think: 0, explore: 0, write: 0, execute: 0, browse: 0, delegate: 0 };

export function createDirector(now: number): IDirectorState {
	const idle = SCENE_SHAPES.idle;
	return {
		now, agents: {}, scene: 'idle', sceneSince: now - DIRECTOR.dwell, wish: 'idle', wishSince: now, leaning: NO_LEANING, pace: 0,
		intensity: idle.intensity, density: idle.density, brightness: idle.brightness,
		resolvedAt: -Infinity, failedAt: -Infinity, lastCueAt: -Infinity, pending: undefined, seen: [], activeAt: now,
	};
}

function freeSeat(agents: Readonly<Record<string, ISoundAgent>>): number {
	const taken = new Set(Object.values(agents).map(agent => agent.seat));
	let seat = 0;
	while (taken.has(seat)) {
		seat++;
	}
	return seat;
}

const CUE_RANK: Readonly<Record<SoundCueKind, number>> = { finished: 0, failure: 1, approval: 2 };

function askCue(state: IDirectorState, kind: SoundCueKind, session: string, at: number): IDirectorState {
	const others = Object.values(state.agents).some(agent => agent.running && agent.id !== session);
	const cue: ISoundCue = { kind, session, at, level: others && kind !== 'approval' ? 0.65 : 1 };
	return state.pending && CUE_RANK[state.pending.kind] > CUE_RANK[kind] ? state : { ...state, pending: cue };
}

/** Folds one event in. Unknown sessions join with it; an event seen before changes nothing. */
export function direct(before: IDirectorState, event: ISoundEvent): IDirectorState {
	if (before.seen.includes(event.id)) {
		return before;
	}
	let state: IDirectorState = { ...before, seen: [...before.seen.slice(-DIRECTOR.seen + 1), event.id], now: Math.max(before.now, event.at) };
	const known = state.agents[event.session];
	if (event.kind === 'session.end') {
		return known ? { ...state, agents: without(state.agents, event.session) } : state;
	}
	const ends = event.kind === 'turn.done' || event.kind === 'turn.failed' || event.kind === 'turn.stopped';
	if (!known && (ends || event.kind === 'approval.done' || event.kind === 'tool.end' || Object.keys(state.agents).length >= DIRECTOR.maxAgents)) {
		// The end of something never heard starting (Volt opened in the middle of it).
		return state;
	}
	const agent: ISoundAgent = {
		...(known ?? { id: event.session, seat: freeSeat(state.agents), running: false, waiting: false, activity: 'think' as const, turnSince: event.at, tools: {}, errors: [] }),
		...(event.parent ? { parent: event.parent } : {}),
		...(event.title ? { title: event.title } : {}),
		lastAt: event.at,
	};
	const put = (changes: Partial<ISoundAgent>) => state = { ...state, agents: { ...state.agents, [agent.id]: { ...agent, ...changes } } };
	// Anything it does, except an ending, means it runs (a chat joined halfway has no start).
	const running = { running: true, turnSince: agent.running ? agent.turnSince : event.at };
	switch (event.kind) {
		case 'turn.start':
			put({ ...running, turnSince: event.at, waiting: false, activity: 'think', tools: {} });
			break;
		case 'activity':
			put({ ...running, activity: event.activity ?? agent.activity });
			break;
		case 'tool.start':
			// A review the harness runs beside a tool (Codex's guardian) is not what the agent is doing.
			put({ ...running, activity: event.activity === 'think' && Object.keys(agent.tools).length ? agent.activity : event.activity ?? agent.activity, tools: { ...agent.tools, [event.id]: event.at } });
			state = { ...state, pace: state.pace + 0.05 };
			break;
		case 'tool.end':
		case 'tool.error': {
			const started = event.id.replace(/:(end|error)$/, ':start');
			put({
				...running, tools: without(agent.tools, started), waiting: false,
				...(event.kind === 'tool.error' ? { errors: [...agent.errors.slice(-5), event.at] } : {}),
			});
			break;
		}
		case 'approval.ask':
			put({ ...running, waiting: true });
			state = askCue(state, 'approval', agent.id, event.at);
			break;
		case 'approval.done':
			put({ waiting: false });
			if (state.pending?.kind === 'approval' && state.pending.session === agent.id) {
				state = { ...state, pending: undefined };
			}
			break;
		case 'turn.done':
		case 'turn.failed':
		case 'turn.stopped': {
			const ran = agent.running;
			put({ running: false, waiting: false, tools: {}, errors: event.kind === 'turn.failed' ? agent.errors : [] });
			if (state.pending?.kind === 'approval' && state.pending.session === agent.id) {
				state = { ...state, pending: undefined };
			}
			if (event.kind === 'turn.failed') {
				state = { ...state, failedAt: event.at };
			} else if (event.kind === 'turn.done' && !Object.values(state.agents).some(other => other.running)) {
				state = { ...state, resolvedAt: event.at };
			}
			// Only the user's own chats speak: a subagent reports to its parent, and Stop was the user.
			if (ran && !agent.parent && event.kind !== 'turn.stopped') {
				state = askCue(state, event.kind === 'turn.failed' ? 'failure' : 'finished', agent.id, event.at);
			}
			if (agent.parent) {
				state = { ...state, agents: without(state.agents, agent.id) };
			}
			break;
		}
	}
	return state;
}

function without<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
	if (!(key in record)) {
		return record;
	}
	const { [key]: _gone, ...rest } = record;
	return rest;
}

function wishOf(state: IDirectorState, now: number): SoundScene {
	const running = Object.values(state.agents).filter(agent => agent.running);
	if (running.length && running.every(agent => agent.waiting)) {
		return 'waiting';
	}
	const errors = running.reduce((sum, agent) => sum + agent.errors.filter(at => now - at < 60_000).length, 0);
	if (errors >= 3 || now - state.failedAt < DIRECTOR.troubleFor) {
		return 'trouble';
	}
	if (!running.length) {
		return now - state.resolvedAt < DIRECTOR.resolveFor ? 'resolving' : 'idle';
	}
	if (running.length >= 2) {
		return 'parallel';
	}
	if (running.some(agent => Object.values(agent.tools).some(since => now - since > DIRECTOR.longTool))) {
		return 'longRunning';
	}
	const { leaning } = state;
	const options: readonly (readonly [SoundScene, number])[] = [
		['thinking', leaning.think * 0.8], ['exploring', leaning.explore], ['writing', leaning.write * 1.15], ['executing', leaning.execute * 1.1], ['browsing', leaning.browse * 1.2], ['parallel', leaning.delegate],
	];
	const best = options.reduce((a, b) => b[1] > a[1] ? b : a);
	const held = options.find(option => option[0] === state.wish);
	// What it already leans to keeps a small advantage.
	return held && held[1] > best[1] * 0.75 ? held[0] : best[0];
}

/** Moves time on: levels glide, scenes follow once the work has settled, and a due cue comes out. */
export function advance(before: IDirectorState, now: number): { readonly state: IDirectorState; readonly cue?: ISoundCue } {
	const seconds = clamp((now - before.now) / 1000, 0, 5);
	const agents: Record<string, ISoundAgent> = {};
	for (const agent of Object.values(before.agents)) {
		const silent = now - agent.lastAt;
		const busy = Object.keys(agent.tools).length > 0 || agent.waiting;
		if (!agent.running ? silent < DIRECTOR.resolveFor : silent < (busy ? DIRECTOR.silentTool : DIRECTOR.silentAgent)) {
			agents[agent.id] = agent;
		}
	}
	const running = Object.values(agents).filter(agent => agent.running);

	const fade = Math.exp(-seconds / 18);
	const leaning = { ...before.leaning };
	for (const key of Object.keys(leaning) as SoundActivity[]) {
		const share = running.length ? running.filter(agent => agent.activity === key).length / running.length : 0;
		leaning[key] = leaning[key] * fade + share * (1 - fade);
	}
	const pace = before.pace * Math.exp(-seconds / 20);
	let state: IDirectorState = { ...before, now, agents, leaning, pace, activeAt: running.length ? now : before.activeAt };

	const wish = wishOf(state, now);
	if (wish !== state.wish) {
		state = { ...state, wish, wishSince: now };
	}
	if (state.wish !== state.scene) {
		const urgent = state.wish === 'waiting' || state.wish === 'trouble' || state.wish === 'resolving' || state.scene === 'waiting' || state.scene === 'idle';
		if (now - state.sceneSince >= (urgent ? DIRECTOR.urgentDwell : DIRECTOR.dwell) && now - state.wishSince >= (urgent ? DIRECTOR.urgentSettle : DIRECTOR.settle)) {
			state = { ...state, scene: state.wish, sceneSince: now };
		}
	}

	const target = SCENE_SHAPES[state.scene];
	const crowd = clamp((running.length - 1) * 0.05, 0, 0.2);
	const busy = clamp(pace, 0, 1) * 0.12;
	const glide = 1 - Math.exp(-seconds / 6);
	const toward = (from: number, to: number) => from + (clamp(to, 0, 1) - from) * glide;
	state = {
		...state,
		intensity: toward(state.intensity, target.intensity + crowd + busy),
		density: toward(state.density, target.density + busy),
		brightness: toward(state.brightness, target.brightness + busy * 0.6),
	};

	const { pending } = state;
	if (pending && now - pending.at > DIRECTOR.cueKeep) {
		return { state: { ...state, pending: undefined } };
	}
	if (pending && now - state.lastCueAt >= DIRECTOR.cueGap) {
		return { state: { ...state, pending: undefined, lastCueAt: now }, cue: { ...pending, at: now } };
	}
	return { state };
}

/** What the engine needs to know, and all it knows about agents. */
export interface ISoundTarget {
	readonly scene: SoundScene;
	readonly intensity: number;
	readonly density: number;
	readonly brightness: number;
	/** dB per layer, over the soundscape's mix. */
	readonly mix: Readonly<Record<SoundLayer, number>>;
	/** Agents heard now: a seat each and how present it is, 0-1. */
	readonly voices: readonly { readonly id: string; readonly seat: number; readonly level: number }[];
}

/** Agents with a tone of their own at once: more would be a cluster, so the rest share the strings. */
export const MAX_VOICES = 4;

export function soundTarget(state: IDirectorState, agentLevel: (id: string) => number = () => 1): ISoundTarget {
	const target = SCENE_SHAPES[state.scene];
	const lift = (state.intensity - target.intensity) * 5;
	const mix = { ...target.mix };
	for (const layer of SOUND_LAYERS) {
		mix[layer] = target.mix[layer] <= -60 ? -60 : target.mix[layer] + (layer === 'strings' || layer === 'pulse' ? lift : 0);
	}
	const voices = Object.values(state.agents)
		.filter(agent => agent.running)
		.sort((a, b) => a.seat - b.seat)
		.slice(0, MAX_VOICES)
		.map(agent => ({ id: agent.id, seat: agent.seat, level: clamp(agentLevel(agent.id), 0, 1.5) * (agent.waiting ? 0.35 : agent.activity === 'think' ? 0.7 : 1) }));
	return { scene: state.scene, intensity: state.intensity, density: state.density, brightness: state.brightness, mix, voices };
}
