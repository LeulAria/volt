/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { createStudioProject, IStudioAsset, IStudioClip, IStudioProject, studioDuration, studioFrameTime } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { IStudioApplyResult, IStudioPending, IStudioState, previewStudioProposals, STUDIO_HUMAN } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { IAgentStudioService } from '../agentStudio.js';

const EMPTY_PROJECT = createStudioProject('empty', '');

export interface IStudioRange {
	readonly from: number;
	readonly to: number;
}

/**
 * One open Studio tab's view of its project: the state the service holds (never changed here), the
 * same project with waiting proposals drawn in, what is selected, where the playhead is and whether
 * it runs. The panels read it and listen to it; whatever the user does ends in {@link apply}, which
 * hands operations to the service as the user, the way an agent's tool does as the agent.
 */
export class StudioSession extends Disposable {

	private readonly _onDidChangeState = this._register(new Emitter<void>());
	/** The project, its history, its proposals or its checkpoints changed. */
	readonly onDidChangeState: Event<void> = this._onDidChangeState.event;
	private readonly _onDidChangeSelection = this._register(new Emitter<void>());
	readonly onDidChangeSelection: Event<void> = this._onDidChangeSelection.event;
	private readonly _onDidChangeTime = this._register(new Emitter<void>());
	/** The playhead moved (every frame while playing). */
	readonly onDidChangeTime: Event<void> = this._onDidChangeTime.event;
	private readonly _onDidChangePlaying = this._register(new Emitter<void>());
	readonly onDidChangePlaying: Event<void> = this._onDidChangePlaying.event;
	private readonly _onDidChangeRange = this._register(new Emitter<void>());
	readonly onDidChangeRange: Event<void> = this._onDidChangeRange.event;
	private readonly _onDidChangeLive = this._register(new Emitter<void>());
	/** A control is being dragged: the preview shows the clip as it would be, before the operation is made. */
	readonly onDidChangeLive: Event<void> = this._onDidChangeLive.event;

	private _state: IStudioState | undefined;
	private _view: { readonly project: IStudioProject; readonly pending: ReadonlyMap<string, IStudioPending> } = { project: EMPTY_PROJECT, pending: new Map() };
	private _selection: ReadonlySet<string> = new Set();
	private _time = 0;
	private _playing = false;
	private _range: IStudioRange | undefined;
	private readonly live = new Map<string, IStudioClip>();
	private readonly clock = this._register(new MutableDisposable<IDisposable>());
	/** Whether clip edges snap while dragging (Alt turns it off for one drag). */
	snapping = true;

	constructor(
		readonly resource: URI,
		private readonly window: Window,
		@IAgentStudioService public readonly studio: IAgentStudioService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this._register(studio.onDidChange(changed => {
			if (isEqual(changed, resource)) {
				this.read(studio.get(resource));
			}
		}));
	}

	/** Reads the project file. Rejects when it cannot be read as one. */
	async open(): Promise<void> {
		this.read(await this.studio.open(this.resource));
	}

	private read(state: IStudioState | undefined): void {
		if (!state || state === this._state) {
			return;
		}
		this._state = state;
		let made = 0;
		// Ids for the things a proposal would make: the same on every read, so their clips keep their elements.
		this._view = previewStudioProposals(state, prefix => `proposed-${prefix}-${++made}`);
		const ids = new Set(this._view.project.clips.map(clip => clip.id));
		const kept = [...this._selection].filter(id => ids.has(id));
		if (kept.length !== this._selection.size) {
			this._selection = new Set(kept);
			this._onDidChangeSelection.fire();
		}
		this.live.clear();
		if (this._time > this.duration && !this._playing) {
			this._time = this.duration;
			this._onDidChangeTime.fire();
		}
		this._onDidChangeState.fire();
	}

	//#region What the panels read

	get state(): IStudioState | undefined {
		return this._state;
	}

	/** The project as it is. */
	get project(): IStudioProject {
		return this._state?.project ?? EMPTY_PROJECT;
	}

	/** The project with waiting proposals drawn in (removed clips still listed), for the timeline. */
	get view(): IStudioProject {
		return this._view.project;
	}

	get pending(): ReadonlyMap<string, IStudioPending> {
		return this._view.pending;
	}

	get duration(): number {
		return studioDuration(this.project);
	}

	get selection(): ReadonlySet<string> {
		return this._selection;
	}

	/** The selected clips that are part of the project (a proposal's new clip is not yet). */
	get selectedClips(): IStudioClip[] {
		return this.project.clips.filter(clip => this._selection.has(clip.id));
	}

	get time(): number {
		return this._time;
	}

	get playing(): boolean {
		return this._playing;
	}

	get range(): IStudioRange | undefined {
		return this._range;
	}

	asset(clip: Pick<IStudioClip, 'assetId'>): IStudioAsset | undefined {
		return clip.assetId ? this.view.assets.find(asset => asset.id === clip.assetId) : undefined;
	}

	assetUri(asset: IStudioAsset): URI {
		return this.studio.assetUri(this.resource, asset);
	}

	/** A clip as the preview should draw it now: with what a control being dragged would make of it. */
	previewClip(clip: IStudioClip): IStudioClip {
		return this.live.get(clip.id) ?? clip;
	}

	//#endregion

	//#region What the user does

	/** The one door: these operations, made by the user. False (and a notice) when the project refused them. */
	async apply(ops: readonly IStudioOp[], note?: string): Promise<boolean> {
		if (!ops.length) {
			return false;
		}
		return this.done(await this.studio.apply(this.resource, ops, { actor: STUDIO_HUMAN, ...(note ? { note } : {}) }));
	}

	/** Shows why a change did not happen. */
	done(result: IStudioApplyResult): boolean {
		if (result.error) {
			this.notificationService.warn(result.error);
			return false;
		}
		return true;
	}

	async run(action: Promise<IStudioApplyResult>): Promise<boolean> {
		try {
			return this.done(await action);
		} catch (err) {
			this.notificationService.warn(err instanceof Error ? err.message : String(err));
			return false;
		}
	}

	undo(): Promise<boolean> {
		return this.run(this.studio.undo(this.resource, STUDIO_HUMAN));
	}

	redo(): Promise<boolean> {
		return this.run(this.studio.redo(this.resource, STUDIO_HUMAN));
	}

	select(ids: readonly string[], mode: 'set' | 'toggle' | 'add' = 'set'): void {
		const next = new Set(mode === 'set' ? [] : this._selection);
		for (const id of ids) {
			if (mode === 'toggle' && next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
		}
		if (next.size === this._selection.size && [...next].every(id => this._selection.has(id))) {
			return;
		}
		this._selection = next;
		this._onDidChangeSelection.fire();
	}

	setRange(range: IStudioRange | undefined): void {
		this._range = range && range.to - range.from > 1e-4 ? range : undefined;
		this._onDidChangeRange.fire();
	}

	setLive(clip: IStudioClip | undefined, id?: string): void {
		if (clip) {
			this.live.set(clip.id, clip);
		} else if (id) {
			this.live.delete(id);
		} else {
			this.live.clear();
		}
		this._onDidChangeLive.fire();
	}

	//#endregion

	//#region The clock

	/** Moves the playhead (to a frame, unless `exact`). */
	seek(time: number, exact = false): void {
		const next = Math.max(0, exact ? time : studioFrameTime(time, this.project.fps));
		if (this._playing) {
			// The clock goes on from the new place.
			this.start(next);
		}
		if (next !== this._time) {
			this._time = next;
			this._onDidChangeTime.fire();
		}
	}

	step(frames: number): void {
		this.pause();
		this.seek(this._time + frames / (this.project.fps || 30));
	}

	toggle(): void {
		if (this._playing) {
			this.pause();
		} else {
			this.play();
		}
	}

	play(): void {
		if (this._playing || !(this.duration > 0)) {
			return;
		}
		// At the end, play starts over.
		this.start(this._time >= this.duration - 1e-3 ? 0 : this._time);
		this._playing = true;
		this._onDidChangePlaying.fire();
	}

	pause(): void {
		if (!this._playing) {
			return;
		}
		this.clock.clear();
		this._playing = false;
		this._time = studioFrameTime(this._time, this.project.fps);
		this._onDidChangePlaying.fire();
		this._onDidChangeTime.fire();
	}

	/** The master clock: timeline time is where it started plus the real time gone by, read once a frame. */
	private start(from: number): void {
		const began = this.window.performance.now();
		let handle = 0;
		const tick = () => {
			const time = from + (this.window.performance.now() - began) / 1000;
			const end = this.duration;
			if (time >= end) {
				this._time = end;
				this._onDidChangeTime.fire();
				this.pause();
				return;
			}
			this._time = time;
			this._onDidChangeTime.fire();
			handle = this.window.requestAnimationFrame(tick);
		};
		this._time = from;
		this.clock.value = toDisposable(() => this.window.cancelAnimationFrame(handle));
		handle = this.window.requestAnimationFrame(tick);
	}

	//#endregion
}

/** What a failed open says. */
export function studioOpenError(err: unknown): string {
	return localize('voltStudio.openFailed', "This Studio project could not be opened: {0}", err instanceof Error ? err.message : String(err));
}
