/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ISoundCue, ISoundTarget } from '../common/soundDirector.js';
import { ISoundscape, SOUND_IDENTITY } from '../common/soundIdentity.js';
import { SoundQuiet } from '../common/soundQuiet.js';
import { ISoundSection } from '../common/soundScore.js';
import { ISoundTrack, SoundPerformer } from './soundPerformer.js';

/** What the engine should be doing. */
export interface IEngineWish {
	/** The music plays (not paused, muted, resting or at volume 0). */
	readonly music: boolean;
	/** Cues may play, with the music or alone. */
	readonly cues: boolean;
	/** Gains, 0-1. */
	readonly musicVolume: number;
	readonly cueVolume: number;
	readonly quiet: SoundQuiet;
	readonly scape: ISoundscape;
	readonly tracks: readonly ISoundTrack[];
}

export type EngineState = 'off' | 'playing' | 'blocked' | 'failed';

export interface IEngineReports {
	onSection(section: ISoundSection, scape: ISoundscape, seed: number): void;
	onNote(kind: 'engine' | 'failure', text: string): void;
}

const TICK_MS = 400;
/** A context that says it runs while its clock stands still this long has lost its device. */
const STALL_MS = 4_000;
const CUE_SECONDS = 9;

/**
 * The live engine: one audio context, made when there is first something to play and suspended
 * whenever there is not, so silence costs nothing. Whatever goes wrong here ends here: it tries
 * again a few times, then stays silent and says so.
 */
export class SoundEngine extends Disposable {
	private context: AudioContext | undefined;
	private performer: SoundPerformer | undefined;
	private wish: IEngineWish | undefined;
	private target: ISoundTarget | undefined;
	private readonly timer = this._register(new MutableDisposable());
	private readonly sleep = this._register(new MutableDisposable());
	private readonly gesture = this._register(new MutableDisposable<DisposableStore>());
	private present = false;
	private ticking = false;
	private cueUntil = 0;
	private cueCount = 0;
	private clock = { at: 0, since: 0 };
	private failures: number[] = [];

	private readonly _onDidChangeState = this._register(new Emitter<EngineState>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private _state: EngineState = 'off';
	get state(): EngineState { return this._state; }

	constructor(private readonly win: Window & typeof globalThis, private readonly reports: IEngineReports) {
		super();
		this._register(toDisposable(() => this.tearDown()));
	}

	get analyser(): AnalyserNode | undefined {
		return this._state === 'playing' ? this.performer?.mix.analyser : undefined;
	}

	private setState(state: EngineState): void {
		if (state !== this._state) {
			this._state = state;
			this._onDidChangeState.fire(state);
		}
	}

	/** The user pressed play: failures before it are forgiven. */
	forgive(): void {
		this.failures = [];
		if (this._state === 'failed') {
			this.setState('off');
		}
	}

	update(wish: IEngineWish, target: ISoundTarget): void {
		this.wish = wish;
		this.target = target;
		this.attempt(() => this.apply());
	}

	private attempt(work: () => void | Promise<void>): void {
		const failed = (error: unknown) => this.recover(error instanceof Error ? error.message : String(error));
		try {
			void Promise.resolve(work()).catch(failed);
		} catch (error) {
			failed(error);
		}
	}

	private wanted(): boolean {
		return !!this.wish && ((this.wish.music && this.wish.quiet !== 'away') || Date.now() < this.cueUntil);
	}

	private apply(): void {
		const { wish, target } = this;
		if (!wish || !target || this._state === 'failed') {
			return;
		}
		if (!this.wanted()) {
			this.rest();
			return;
		}
		const performer = this.performer ?? this.create(wish);
		const { context } = this;
		if (!context) {
			return;
		}
		this.sleep.clear();
		if (context.state !== 'running') {
			this.wake(context);
		}
		const now = context.currentTime, { fade } = SOUND_IDENTITY;
		performer.setSoundscape(wish.scape);
		performer.setTracks(wish.tracks);
		performer.mix.setVolumes(wish.musicVolume, wish.cues ? wish.cueVolume : 0, now);
		performer.mix.setDucked(wish.quiet === 'under', now);
		const music = wish.music && wish.quiet !== 'away';
		if (music !== this.present) {
			this.present = music;
			performer.mix.setPresent(music, now, music ? fade.open : fade.stop);
		}
		if (!this.timer.value) {
			const handle = this.win.setInterval(() => this.attempt(() => this.tick()), TICK_MS);
			this.timer.value = toDisposable(() => this.win.clearInterval(handle));
			this.clock = { at: -1, since: Date.now() };
			this.attempt(() => this.tick());
		}
	}

	private create(wish: IEngineWish): SoundPerformer {
		// Fixed rate: the stems are made for it, whatever the device runs at. "playback" buys the longest buffers.
		const context = this.context = new this.win.AudioContext({ latencyHint: 'playback', sampleRate: 48000 });
		const seed = Math.floor(Math.random() * 0x7fffffff);
		this.performer = new SoundPerformer(context, wish.scape, seed, { onSection: (section, scape) => this.reports.onSection(section, scape, seed) });
		this.present = false;
		context.onstatechange = () => {
			if (this.context !== context) {
				return;
			}
			if (context.state === 'running') {
				this.gesture.clear();
				this.setState('playing');
			} else if (this.wanted()) {
				// The device or the system took it (sleep, headphones pulled out).
				this.wake(context);
			}
		};
		this.reports.onNote('engine', `Started, seed ${seed}`);
		return this.performer;
	}

	private wake(context: AudioContext): void {
		void context.resume().catch(() => undefined);
		if (this.gesture.value) {
			return;
		}
		// Browsers keep a page silent until the user has touched it: the first press or key lets it in.
		const store = this.gesture.value = new DisposableStore();
		const resume = () => void context.resume().catch(() => undefined);
		for (const type of ['pointerdown', 'keydown']) {
			store.add(addDisposableListener(this.win.document, type, resume, true));
		}
		const handle = this.win.setTimeout(() => {
			if (this.context === context && context.state !== 'running' && this.wanted()) {
				this.setState('blocked');
			}
		}, 600);
		store.add(toDisposable(() => this.win.clearTimeout(handle)));
	}

	/** Fades out, then stops the context: no timer, no audio thread. */
	private rest(): void {
		const { context, performer } = this;
		if (!context || !performer) {
			this.setState('off');
			return;
		}
		if (this.present) {
			this.present = false;
			performer.mix.setPresent(false, context.currentTime, SOUND_IDENTITY.fade.stop);
		}
		this.gesture.clear();
		if (context.state !== 'running') {
			this.timer.clear();
			this.setState('off');
			return;
		}
		if (!this.sleep.value) {
			const handle = this.win.setTimeout(() => {
				this.sleep.clear();
				if (!this.wanted()) {
					this.timer.clear();
					void context.suspend().catch(() => undefined);
					this.setState('off');
				}
			}, SOUND_IDENTITY.fade.stop * 1000 + 900);
			this.sleep.value = toDisposable(() => this.win.clearTimeout(handle));
		}
	}

	private async tick(): Promise<void> {
		const { context, performer, target } = this;
		if (!context || !performer || !target) {
			return;
		}
		if (!this.wanted()) {
			this.rest();
			return;
		}
		if (context.state !== 'running') {
			return;
		}
		const now = Date.now();
		if (context.currentTime !== this.clock.at) {
			this.clock = { at: context.currentTime, since: now };
		} else if (now - this.clock.since > STALL_MS) {
			// After sleep the wall clock leaps ahead in one step; a real stall lasts.
			this.clock = { at: context.currentTime, since: now };
			this.recover('The audio device stopped responding.');
			return;
		}
		if (this.ticking) {
			return;
		}
		this.ticking = true;
		try {
			await performer.tick(target);
		} finally {
			this.ticking = false;
		}
	}

	/** Plays a cue, waking the engine for it when the music is silent. */
	cue(cue: ISoundCue): void {
		if (!this.wish?.cues || this.wish.quiet === 'away' || this._state === 'failed') {
			return;
		}
		this.cueUntil = Date.now() + CUE_SECONDS * 1000;
		this.attempt(async () => {
			this.apply();
			const { performer, context } = this;
			if (!performer || !context) {
				return;
			}
			if (context.state !== 'running') {
				await context.resume();
			}
			await this.tick();
			await performer.cue(cue, ++this.cueCount);
		});
	}

	private recover(reason: string): void {
		if (this._store.isDisposed) {
			return;
		}
		this.reports.onNote('failure', reason);
		this.tearDown();
		const now = Date.now();
		this.failures = [...this.failures.filter(at => now - at < 120_000), now];
		if (this.failures.length > 3) {
			this.reports.onNote('engine', 'Stopped after repeated failures');
			this.setState('failed');
			return;
		}
		this.setState('off');
		const handle = this.win.setTimeout(() => this.attempt(() => this.apply()), 1_000 * this.failures.length);
		this.sleep.value = toDisposable(() => this.win.clearTimeout(handle));
	}

	private tearDown(): void {
		this.timer.clear();
		this.sleep.clear();
		this.gesture.clear();
		const { context, performer } = this;
		this.context = undefined;
		this.performer = undefined;
		this.present = false;
		this.ticking = false;
		try {
			performer?.dispose();
		} catch {
			// a broken graph is thrown away all the same
		}
		if (context) {
			context.onstatechange = null;
			if (context.state !== 'closed') {
				void context.close().catch(() => undefined);
			}
		}
	}
}
