/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { applyStudioOp, IStudioOp, StudioOpError } from './studioOps.js';
import { IStudioClip, IStudioMaster, IStudioProject, parseStudioProject, STUDIO_KEYFRAME_PROPS, studioClipEnd, studioDuration, studioTrackClips } from './studioProject.js';

/**
 * A Studio project with its history: every change is an entry that says who made it, when, with
 * which operations, and what each touched thing was before and after. That one record gives undo
 * and redo, the audit trail, proposals (an agent's changes shown on the timeline for the user to
 * accept or reject), conflict checks between a person and agents working at once, and checkpoints
 * to roll back to. Pure functions: a state goes in, the next state comes out.
 */
export interface IStudioActor {
	readonly kind: 'human' | 'agent';
	/** The chat an agent works from, or the user. */
	readonly id: string;
	readonly name?: string;
}

export const STUDIO_HUMAN: IStudioActor = { kind: 'human', id: 'user' };

export type StudioEntity = 'project' | 'asset' | 'track' | 'clip' | 'marker' | 'trackOrder';

/** A change to the mix bus is a `project` change with this id; the project's name and frame have the id `project`. */
export const STUDIO_MASTER_CHANGE_ID = 'master';

/** What a person is looking at in a project's tab: where the playhead is and which clips are selected. Not part of the project. */
export interface IStudioViewState {
	readonly time?: number;
	readonly selection?: readonly string[];
}

/** One thing an entry touched. `before` undefined: it was made; `after` undefined: it was removed. */
export interface IStudioChange {
	readonly entity: StudioEntity;
	readonly id: string;
	readonly before?: unknown;
	readonly after?: unknown;
	/** Where it sat in its list before, and after: undoing puts it back in the same place. */
	readonly from?: number;
	readonly to?: number;
}

/**
 * - `applied`: part of the project.
 * - `undone`: taken back (and may be redone).
 * - `proposed`: an agent's suggestion, shown on the timeline, not yet part of the project.
 * - `rejected`: a suggestion the user turned down.
 */
export type StudioEntryStatus = 'applied' | 'undone' | 'proposed' | 'rejected';

export interface IStudioEntry {
	readonly id: string;
	readonly at: number;
	readonly actor: IStudioActor;
	/** The operations, applied together or not at all. */
	readonly ops: readonly IStudioOp[];
	/** Why, in the actor's words ("Tightened the intro"). */
	readonly note?: string;
	readonly status: StudioEntryStatus;
	readonly changes: readonly IStudioChange[];
	/** The project's revision once it was applied. */
	readonly revision?: number;
	/** Who accepted a proposal. */
	readonly acceptedBy?: IStudioActor;
}

export interface IStudioCheckpoint {
	readonly id: string;
	readonly name: string;
	readonly at: number;
	readonly actor: IStudioActor;
	readonly revision: number;
	readonly project: IStudioProject;
}

export interface IStudioState {
	readonly project: IStudioProject;
	/** Counts every applied change. */
	readonly revision: number;
	/** Oldest first. */
	readonly log: readonly IStudioEntry[];
	/** Entries that can be redone, the next one last. */
	readonly redo: readonly string[];
	/** For each thing: the revision that last changed it, and who did. */
	readonly touched: Readonly<Record<string, { readonly revision: number; readonly actor: string }>>;
	readonly checkpoints: readonly IStudioCheckpoint[];
}

const MAX_LOG = 1000;
const MAX_CHECKPOINTS = 30;
const MAX_OPS_PER_ENTRY = 200;

export function createStudioState(project: IStudioProject): IStudioState {
	return { project, revision: 0, log: [], redo: [], touched: {}, checkpoints: [] };
}

//#region What changed

function sameJson(a: unknown, b: unknown): boolean {
	return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function diffList(entity: StudioEntity, before: readonly { readonly id: string }[], after: readonly { readonly id: string }[], out: IStudioChange[]): void {
	const old = new Map(before.map(item => [item.id, item]));
	const now = new Map(after.map(item => [item.id, item]));
	for (const [from, item] of before.entries()) {
		const next = now.get(item.id);
		if (!next) {
			out.push({ entity, id: item.id, before: item, from });
		} else if (!sameJson(item, next)) {
			out.push({ entity, id: item.id, before: item, after: next });
		}
	}
	for (const [to, item] of after.entries()) {
		if (!old.has(item.id)) {
			out.push({ entity, id: item.id, after: item, to });
		}
	}
}

function frame(project: IStudioProject) {
	return { name: project.name, width: project.width, height: project.height, fps: project.fps, background: project.background };
}

/** Everything that differs between two projects, thing by thing. */
export function diffStudioProjects(before: IStudioProject, after: IStudioProject): IStudioChange[] {
	const changes: IStudioChange[] = [];
	if (!sameJson(frame(before), frame(after))) {
		changes.push({ entity: 'project', id: 'project', before: frame(before), after: frame(after) });
	}
	// The mix bus is its own thing (`project master`): setting it does not collide with a rename of the project.
	if (!sameJson(before.master, after.master)) {
		changes.push({ entity: 'project', id: STUDIO_MASTER_CHANGE_ID, ...(before.master ? { before: before.master } : {}), ...(after.master ? { after: after.master } : {}) });
	}
	diffList('asset', before.assets, after.assets, changes);
	diffList('track', before.tracks, after.tracks, changes);
	diffList('clip', before.clips, after.clips, changes);
	diffList('marker', before.markers, after.markers, changes);
	const order = (project: IStudioProject) => project.tracks.map(track => track.id);
	if (!sameJson(order(before), order(after))) {
		changes.push({ entity: 'trackOrder', id: 'trackOrder', before: order(before), after: order(after) });
	}
	return changes;
}

function setIn<T extends { readonly id: string }>(list: readonly T[], id: string, value: T | undefined, at: number | undefined): T[] {
	const index = list.findIndex(item => item.id === id);
	const next = [...list];
	if (value === undefined) {
		if (index >= 0) {
			next.splice(index, 1);
		}
	} else if (index >= 0) {
		next[index] = value;
	} else {
		next.splice(Math.min(at ?? next.length, next.length), 0, value);
	}
	return next;
}

/** The project with `changes` put in (`forward`) or taken back out. */
function patchProject(project: IStudioProject, changes: readonly IStudioChange[], forward: boolean): IStudioProject {
	let next = project;
	let order: readonly string[] | undefined;
	// Things put back go in by their old place, lowest first, so each lands where it was.
	const place = (change: IStudioChange) => (forward ? change.to : change.from) ?? -1;
	for (const change of [...changes].sort((a, b) => place(a) - place(b))) {
		const value = forward ? change.after : change.before;
		const at = forward ? change.to : change.from;
		switch (change.entity) {
			case 'project':
				if (change.id === STUDIO_MASTER_CHANGE_ID) {
					const { master: _master, ...rest } = next;
					next = value ? { ...rest, master: value as IStudioMaster } : rest;
				} else {
					next = { ...next, ...(value as ReturnType<typeof frame>) };
				}
				break;
			case 'asset': next = { ...next, assets: setIn(next.assets, change.id, value as IStudioProject['assets'][number] | undefined, at) }; break;
			case 'track': next = { ...next, tracks: setIn(next.tracks, change.id, value as IStudioProject['tracks'][number] | undefined, at) }; break;
			case 'clip': next = { ...next, clips: setIn(next.clips, change.id, value as IStudioClip | undefined, at) }; break;
			case 'marker': next = { ...next, markers: setIn(next.markers, change.id, value as IStudioProject['markers'][number] | undefined, at).sort((a, b) => a.at - b.at) }; break;
			case 'trackOrder': order = value as readonly string[]; break;
		}
	}
	if (order) {
		const rank = new Map(order.map((id, index) => [id, index]));
		next = { ...next, tracks: [...next.tracks].sort((a, b) => (rank.get(a.id) ?? order!.length) - (rank.get(b.id) ?? order!.length)) };
	}
	return next;
}

function changeKey(change: Pick<IStudioChange, 'entity' | 'id'>): string {
	return `${change.entity}:${change.id}`;
}

//#endregion

//#region Applying

export interface IStudioApplyOptions {
	readonly actor: IStudioActor;
	readonly note?: string;
	/** Record the operations as a proposal for the user to accept, instead of applying them. */
	readonly propose?: boolean;
	/**
	 * The revision the actor last read. With it, the change is refused if someone else changed one
	 * of the same things since, so nobody's work is silently overwritten.
	 */
	readonly base?: number;
	readonly now: number;
	readonly newId: (prefix: string) => string;
}

export interface IStudioApplyResult {
	readonly state: IStudioState;
	/** The entry written, when the operations were applied or proposed. */
	readonly entry?: IStudioEntry;
	/** Why nothing changed. */
	readonly error?: string;
	/** `base` was stale: the things someone else changed first. */
	readonly conflicts?: readonly { readonly entity: StudioEntity; readonly id: string; readonly by: string; readonly revision: number }[];
}

function run(project: IStudioProject, ops: readonly IStudioOp[], actor: IStudioActor, newId: (prefix: string) => string): { readonly project: IStudioProject } | { readonly error: string } {
	if (!ops.length) {
		return { error: 'Give at least one operation.' };
	}
	if (ops.length > MAX_OPS_PER_ENTRY) {
		return { error: `At most ${MAX_OPS_PER_ENTRY} operations at once.` };
	}
	let next = project;
	for (const [index, op] of ops.entries()) {
		try {
			next = applyStudioOp(next, op, { newId, origin: actor.kind === 'agent' ? 'agent' : 'human' });
		} catch (err) {
			if (err instanceof StudioOpError) {
				return { error: ops.length > 1 ? `Operation ${index + 1} of ${ops.length} failed, so none were applied. ${err.message}` : err.message };
			}
			throw err;
		}
	}
	return { project: next };
}

function trimLog(log: IStudioEntry[]): IStudioEntry[] {
	if (log.length <= MAX_LOG) {
		return log;
	}
	// Proposals still waiting are never dropped.
	const drop = log.length - MAX_LOG;
	let dropped = 0;
	return log.filter(entry => entry.status === 'proposed' || dropped++ >= drop);
}

function commit(state: IStudioState, project: IStudioProject, entry: Omit<IStudioEntry, 'revision' | 'changes' | 'status'>, replaceId?: string): IStudioApplyResult {
	const changes = diffStudioProjects(state.project, project);
	if (!changes.length) {
		return { state, error: 'Nothing changed: the project already looks like that.' };
	}
	const revision = state.revision + 1;
	const written: IStudioEntry = { ...entry, status: 'applied', changes, revision };
	const touched = { ...state.touched };
	for (const change of changes) {
		touched[changeKey(change)] = { revision, actor: entry.actor.id };
	}
	const log = replaceId ? state.log.map(candidate => candidate.id === replaceId ? written : candidate) : [...state.log, written];
	return { state: { ...state, project, revision, log: trimLog(log), redo: [], touched }, entry: written };
}

/** Applies `ops` as one change (all or none), or records them as a proposal. */
export function applyStudioOps(state: IStudioState, ops: readonly IStudioOp[], options: IStudioApplyOptions): IStudioApplyResult {
	const result = run(state.project, ops, options.actor, options.newId);
	if ('error' in result) {
		return { state, error: result.error };
	}
	const changes = diffStudioProjects(state.project, result.project);
	if (options.base !== undefined && options.base < state.revision) {
		const conflicts = changes
			.map(change => ({ change, last: state.touched[changeKey(change)] }))
			.filter(({ last }) => !!last && last.revision > options.base! && last.actor !== options.actor.id)
			.map(({ change, last }) => ({ entity: change.entity, id: change.id, by: last!.actor, revision: last!.revision }));
		if (conflicts.length) {
			return { state, conflicts, error: `Someone else changed ${conflicts.map(conflict => `${conflict.entity} ${conflict.id}`).join(', ')} since revision ${options.base}. Read the project again and redo the change on what is there now.` };
		}
	}
	const head = { id: options.newId('op'), at: options.now, actor: options.actor, ops, ...(options.note ? { note: options.note } : {}) };
	if (options.propose) {
		if (!changes.length) {
			return { state, error: 'Nothing to propose: the project already looks like that.' };
		}
		const entry: IStudioEntry = { ...head, status: 'proposed', changes };
		return { state: { ...state, log: trimLog([...state.log, entry]) }, entry };
	}
	return commit(state, result.project, head);
}

//#endregion

//#region Undo, redo

function thingOf(project: IStudioProject, change: IStudioChange): unknown {
	switch (change.entity) {
		case 'project': return change.id === STUDIO_MASTER_CHANGE_ID ? project.master : frame(project);
		case 'asset': return project.assets.find(item => item.id === change.id);
		case 'track': return project.tracks.find(item => item.id === change.id);
		case 'clip': return project.clips.find(item => item.id === change.id);
		case 'marker': return project.markers.find(item => item.id === change.id);
		case 'trackOrder': return project.tracks.map(track => track.id);
	}
}

/**
 * The first thing of `entry` that is no longer as the entry left it (to take the entry back) or as
 * the entry found it (`forward`: to put it back in). The things themselves are compared, not who
 * touched them last: undoing a change leaves its things as the change before it left them, so that
 * one can be undone next, and so on down the history.
 */
function conflictsLater(state: IStudioState, entry: IStudioEntry, forward = false): string | undefined {
	for (const change of entry.changes) {
		if (!sameJson(thingOf(state.project, change), forward ? change.before : change.after)) {
			return `${change.entity} ${change.id}`;
		}
	}
	return undefined;
}

/** Takes back the latest applied change (of `actor`, when given). A later change to the same things blocks it. */
export function undoStudio(state: IStudioState, by: IStudioActor, now: number, of?: IStudioActor): IStudioApplyResult {
	const entry = [...state.log].reverse().find(candidate => candidate.status === 'applied' && (!of || candidate.actor.id === of.id));
	if (!entry) {
		return { state, error: 'Nothing to undo.' };
	}
	return revertStudioEntry(state, entry.id, by, now);
}

/** Takes back one applied entry, wherever it is in the history, when nothing later touched the same things. */
export function revertStudioEntry(state: IStudioState, entryId: string, by: IStudioActor, _now: number): IStudioApplyResult {
	const entry = state.log.find(candidate => candidate.id === entryId);
	if (!entry || entry.status !== 'applied') {
		return { state, error: 'That change is not part of the project.' };
	}
	const later = conflictsLater(state, entry);
	if (later) {
		return { state, error: `Cannot undo it on its own: ${later} was changed again afterwards. Undo the later change first.` };
	}
	const project = patchProject(state.project, entry.changes, false);
	const revision = state.revision + 1;
	const touched = { ...state.touched };
	for (const change of entry.changes) {
		touched[changeKey(change)] = { revision, actor: by.id };
	}
	const undone: IStudioEntry = { ...entry, status: 'undone', revision };
	return {
		state: { ...state, project, revision, touched, log: state.log.map(candidate => candidate.id === entry.id ? undone : candidate), redo: [...state.redo, entry.id] },
		entry: undone,
	};
}

export function redoStudio(state: IStudioState, _by: IStudioActor, _now: number): IStudioApplyResult {
	const id = state.redo[state.redo.length - 1];
	const entry = state.log.find(candidate => candidate.id === id);
	if (!entry || entry.status !== 'undone') {
		return { state, error: 'Nothing to redo.' };
	}
	const later = conflictsLater(state, entry, true);
	if (later) {
		return { state: { ...state, redo: [] }, error: `Cannot redo: ${later} was changed since.` };
	}
	const project = patchProject(state.project, entry.changes, true);
	const revision = state.revision + 1;
	const touched = { ...state.touched };
	for (const change of entry.changes) {
		touched[changeKey(change)] = { revision, actor: entry.actor.id };
	}
	const redone: IStudioEntry = { ...entry, status: 'applied', revision };
	return {
		state: { ...state, project, revision, touched, log: state.log.map(candidate => candidate.id === entry.id ? redone : candidate), redo: state.redo.slice(0, -1) },
		entry: redone,
	};
}

export function canUndoStudio(state: IStudioState): boolean {
	return state.log.some(entry => entry.status === 'applied');
}

export function canRedoStudio(state: IStudioState): boolean {
	return state.redo.length > 0;
}

//#endregion

//#region Proposals

export function studioProposals(state: IStudioState): IStudioEntry[] {
	return state.log.filter(entry => entry.status === 'proposed');
}

/** Makes a proposal part of the project: its operations run on the project as it is now. */
export function acceptStudioProposal(state: IStudioState, entryId: string, by: IStudioActor, now: number, newId: (prefix: string) => string): IStudioApplyResult {
	const entry = state.log.find(candidate => candidate.id === entryId);
	if (!entry || entry.status !== 'proposed') {
		return { state, error: 'That proposal is no longer waiting.' };
	}
	const result = run(state.project, entry.ops, entry.actor, newId);
	if ('error' in result) {
		return { state, error: `The project changed since this was proposed, and it no longer fits. ${result.error}` };
	}
	return commit(state, result.project, { id: entry.id, at: now, actor: entry.actor, ops: entry.ops, ...(entry.note ? { note: entry.note } : {}), acceptedBy: by }, entry.id);
}

export function rejectStudioProposal(state: IStudioState, entryId: string): IStudioApplyResult {
	const entry = state.log.find(candidate => candidate.id === entryId);
	if (!entry || entry.status !== 'proposed') {
		return { state, error: 'That proposal is no longer waiting.' };
	}
	const rejected: IStudioEntry = { ...entry, status: 'rejected' };
	return { state: { ...state, log: state.log.map(candidate => candidate.id === entryId ? rejected : candidate) }, entry: rejected };
}

/** How a waiting proposal would change a thing: the timeline draws it over the project. */
export interface IStudioPending {
	readonly entryId: string;
	readonly actor: IStudioActor;
	readonly kind: 'added' | 'changed' | 'removed';
	readonly note?: string;
}

/**
 * The project as it would be with every waiting proposal accepted, and which clips each would add,
 * change or remove. Removed clips stay in `clips` so the timeline can show them struck out.
 */
export function previewStudioProposals(state: IStudioState, newId: (prefix: string) => string): { readonly project: IStudioProject; readonly pending: ReadonlyMap<string, IStudioPending> } {
	const pending = new Map<string, IStudioPending>();
	let project = state.project;
	const removed: IStudioClip[] = [];
	for (const entry of studioProposals(state)) {
		const result = run(project, entry.ops, entry.actor, newId);
		if ('error' in result) {
			continue;
		}
		for (const change of diffStudioProjects(project, result.project)) {
			if (change.entity !== 'clip') {
				continue;
			}
			const kind = change.before === undefined ? 'added' : change.after === undefined ? 'removed' : 'changed';
			pending.set(change.id, { entryId: entry.id, actor: entry.actor, kind, ...(entry.note ? { note: entry.note } : {}) });
			if (kind === 'removed') {
				removed.push(change.before as IStudioClip);
			}
		}
		project = result.project;
	}
	const present = new Set(project.clips.map(clip => clip.id));
	return { project: { ...project, clips: [...project.clips, ...removed.filter(clip => !present.has(clip.id))] }, pending };
}

//#endregion

//#region Checkpoints

export function addStudioCheckpoint(state: IStudioState, name: string, actor: IStudioActor, now: number, id: string): IStudioState {
	const checkpoint: IStudioCheckpoint = { id, name: name.trim() || `Revision ${state.revision}`, at: now, actor, revision: state.revision, project: state.project };
	return { ...state, checkpoints: [...state.checkpoints, checkpoint].slice(-MAX_CHECKPOINTS) };
}

/** Puts the project back as it was at a checkpoint, as one change that can itself be undone. */
export function restoreStudioCheckpoint(state: IStudioState, checkpointId: string, by: IStudioActor, now: number, newId: (prefix: string) => string): IStudioApplyResult {
	const checkpoint = state.checkpoints.find(candidate => candidate.id === checkpointId);
	if (!checkpoint) {
		return { state, error: 'There is no such checkpoint.' };
	}
	return commit(state, checkpoint.project, { id: newId('op'), at: now, actor: by, ops: [], note: `Restored "${checkpoint.name}"` });
}

//#endregion

//#region What an agent reads

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

function describeClip(project: IStudioProject, clip: IStudioClip): Record<string, unknown> {
	const asset = project.assets.find(candidate => candidate.id === clip.assetId);
	// Keys as [t, value] or [t, value, ease]: an animated clip has many, and every read pays for them.
	const animated = STUDIO_KEYFRAME_PROPS.filter(prop => clip.keyframes?.[prop]?.length);
	const keyframes = animated.length ? Object.fromEntries(animated.map(prop => [prop, clip.keyframes![prop]!.map(key => key.ease ? [round(key.t), key.value, key.ease] : [round(key.t), key.value])])) : undefined;
	return {
		id: clip.id,
		...(asset ? { asset: asset.id, media: asset.name } : {}),
		...(clip.text ? { text: clip.text.content } : {}),
		start: round(clip.start), end: round(studioClipEnd(clip)),
		...(asset && asset.kind !== 'image' ? { in: round(clip.in), out: round(clip.in + clip.duration * clip.speed) } : {}),
		...(clip.speed !== 1 ? { speed: clip.speed } : {}),
		...(clip.volume !== 1 ? { volume: clip.volume } : {}),
		...(clip.audioFadeIn ? { audioFadeIn: clip.audioFadeIn } : {}),
		...(clip.audioFadeOut ? { audioFadeOut: clip.audioFadeOut } : {}),
		...(clip.pan ? { pan: clip.pan } : {}),
		...(clip.transform ? { transform: clip.transform } : {}),
		...(keyframes ? { keyframes } : {}),
		...(clip.transitionIn ? { transitionIn: clip.transitionIn } : {}),
		...(clip.transitionOut ? { transitionOut: clip.transitionOut } : {}),
		...(clip.effects?.length ? { effects: clip.effects.map(effect => ({ id: effect.id, type: effect.type, ...effect.params, ...(effect.file ? { file: effect.file } : {}), ...(effect.off ? { off: true } : {}) })) } : {}),
		...(clip.group ? { group: clip.group } : {}),
		...(clip.label ? { label: clip.label } : {}),
		by: clip.origin,
	};
}

function describeEntry(entry: IStudioEntry): Record<string, unknown> {
	return {
		id: entry.id,
		by: entry.actor.kind === 'human' ? 'user' : entry.actor.name ?? entry.actor.id,
		status: entry.status,
		...(entry.note ? { note: entry.note } : {}),
		ops: entry.ops.map(op => op.type),
		changed: entry.changes.map(change => change.entity === 'project' && change.id === STUDIO_MASTER_CHANGE_ID ? '~master' : `${change.before === undefined ? '+' : change.after === undefined ? '-' : '~'}${change.entity === 'project' || change.entity === 'trackOrder' ? change.entity : `${change.entity} ${change.id}`}`),
	};
}

/**
 * The project for an agent: its frame, assets, every track with its clips in time order, markers,
 * proposals still waiting, and the last few changes. `revision` is what to pass back as `base`.
 */
export function describeStudio(state: IStudioState, options?: { readonly from?: number; readonly to?: number; readonly history?: number; readonly view?: IStudioViewState }): Record<string, unknown> {
	const project = state.project;
	const inRange = (clip: IStudioClip) => (options?.to === undefined || clip.start < options.to) && (options?.from === undefined || studioClipEnd(clip) > options.from);
	const history = options?.history ?? 8;
	// Only what is still there: a selected clip may have been removed since.
	const selection = options?.view?.selection?.filter(id => project.clips.some(clip => clip.id === id)) ?? [];
	const view = options?.view && (options.view.time !== undefined || selection.length)
		? { ...(options.view.time !== undefined ? { playhead: round(options.view.time) } : {}), ...(selection.length ? { selected: selection } : {}) }
		: undefined;
	return {
		name: project.name,
		revision: state.revision,
		frame: `${project.width}x${project.height} @ ${project.fps}fps`,
		duration: round(studioDuration(project)),
		assets: project.assets.map(asset => ({ id: asset.id, kind: asset.kind, name: asset.name, path: asset.path, ...(asset.duration !== undefined ? { duration: round(asset.duration) } : {}), ...(asset.width ? { size: `${asset.width}x${asset.height}` } : {}), ...(asset.fps ? { fps: asset.fps } : {}), ...(asset.codec ? { codec: asset.codec } : {}), ...(asset.hasAudio === false ? { audio: false } : {}), ...(asset.channels ? { channels: asset.channels } : {}), ...(asset.sampleRate ? { sampleRate: asset.sampleRate } : {}), ...(asset.size ? { bytes: asset.size } : {}), ...(asset.origin === 'generated' ? { generated: true } : {}) })),
		tracks: project.tracks.map((track, index) => ({
			id: track.id, kind: track.kind, name: track.name, layer: index,
			...(track.muted ? { muted: true } : {}), ...(track.solo ? { solo: true } : {}), ...(track.hidden ? { hidden: true } : {}), ...(track.locked ? { locked: true } : {}),
			...(track.volume !== undefined && track.volume !== 1 ? { volume: track.volume } : {}), ...(track.pan ? { pan: track.pan } : {}), ...(track.group ? { group: track.group } : {}),
			clips: studioTrackClips(project, track.id).filter(inRange).map(clip => describeClip(project, clip)),
		})),
		...(project.master ? { master: project.master } : {}),
		...(project.markers.length ? { markers: project.markers.map(marker => ({ id: marker.id, at: round(marker.at), label: marker.label, ...(marker.duration ? { duration: round(marker.duration) } : {}), ...(marker.note ? { note: marker.note } : {}), ...(marker.color ? { color: marker.color } : {}) })) } : {}),
		...(view ? { view } : {}),
		...(studioProposals(state).length ? { waitingForUser: studioProposals(state).map(describeEntry) } : {}),
		...(history > 0 && state.log.length ? { recent: state.log.filter(entry => entry.status !== 'proposed').slice(-history).map(describeEntry) } : {}),
	};
}

/** One line for the chat and the activity list: "Split clip-3, removed clip-9, +1 effect". */
export function summarizeStudioEntry(entry: IStudioEntry): string {
	if (entry.note) {
		return entry.note;
	}
	const counts = new Map<string, number>();
	for (const op of entry.ops) {
		counts.set(op.type, (counts.get(op.type) ?? 0) + 1);
	}
	return [...counts].map(([type, count]) => `${type.replace(/_/g, ' ')}${count > 1 ? ` x${count}` : ''}`).join(', ') || 'Changed the project';
}

//#endregion

//#region On disk

/** What a `.voltstudio` file holds: the project and its history. */
export function serializeStudioState(state: IStudioState): string {
	return JSON.stringify({ volt: 'studio', ...state }, undefined, '\t');
}

export function parseStudioState(text: string): IStudioState | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return undefined;
	}
	const value = raw as Partial<IStudioState> | undefined;
	const project = parseStudioProject(value?.project);
	if (!value || !project) {
		return undefined;
	}
	const log = Array.isArray(value.log) ? value.log.filter(entry => !!entry && typeof entry.id === 'string' && Array.isArray(entry.ops) && Array.isArray(entry.changes) && !!entry.actor) : [];
	const ids = new Set(log.map(entry => entry.id));
	return {
		project,
		revision: typeof value.revision === 'number' ? value.revision : 0,
		log,
		redo: Array.isArray(value.redo) ? value.redo.filter(id => typeof id === 'string' && ids.has(id)) : [],
		touched: value.touched && typeof value.touched === 'object' ? value.touched : {},
		checkpoints: Array.isArray(value.checkpoints) ? value.checkpoints.filter(checkpoint => !!checkpoint && typeof checkpoint.id === 'string' && !!parseStudioProject(checkpoint.project)) : [],
	};
}

//#endregion
