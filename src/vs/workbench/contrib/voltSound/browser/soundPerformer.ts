/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { gainOf, ISoundscape, SOUND_IDENTITY, SOUND_LAYERS, SoundLayer } from '../common/soundIdentity.js';
import { ISoundCue, ISoundTarget } from '../common/soundDirector.js';
import { carryHarmony, composeCue, composeSection, firstHarmony, ISoundHarmony, ISoundSection, nextHarmony, SECTION_TAIL, voiceNote } from '../common/soundScore.js';
import { renderCue, renderStem } from './soundInstruments.js';
import { SoundMix, SoundStrips } from './soundMix.js';

/** How far ahead a section is written and rendered, seconds. */
const AHEAD = 11;
/** Room between "now" and the first sample of something started late. */
const LATE = 0.08;

interface IPlannedSection {
	readonly section: ISoundSection;
	readonly start: number;
	/** Stems asked for so far: a layer, or `voices:<seat>`. */
	readonly stems: Set<string>;
	readonly sources: Set<AudioBufferSourceNode>;
}

/** One soundscape being played: it writes sections ahead of time and puts their stems on its strips. */
class SoundDeck {
	readonly strips: SoundStrips;
	private readonly planned: IPlannedSection[] = [];
	private next: { harmony: ISoundHarmony; start: number };
	private gone = false;

	constructor(private readonly mix: SoundMix, readonly scape: ISoundscape, private readonly seed: number, start: number, harmony: ISoundHarmony, private readonly onSection: (section: ISoundSection, start: number) => void) {
		this.strips = new SoundStrips(mix, scape);
		this.next = { harmony, start };
	}

	/** The section sounding at `now`, and the one after it. */
	at(now: number): { readonly section: ISoundSection; readonly start: number; readonly after: ISoundHarmony | undefined } | undefined {
		const index = this.planned.findLastIndex(entry => entry.start <= now);
		const entry = this.planned[Math.max(0, index)];
		return entry && { section: entry.section, start: entry.start, after: this.planned[Math.max(0, index) + 1]?.section.harmony };
	}

	/** Plans, renders and schedules what `target` needs. Resolves once all of it is on the timeline. */
	async tick(now: number, target: ISoundTarget, silent: boolean): Promise<void> {
		while (this.next.start < now + AHEAD) {
			const { harmony, start } = this.next;
			const section = composeSection(harmony, this.seed, this.scape, { density: target.density, intensity: target.intensity, seats: [] });
			this.planned.push({ section, start, stems: new Set(), sources: new Set() });
			this.next = { harmony: nextHarmony(harmony, this.seed, this.scape), start: start + section.length };
			this.onSection(section, start);
		}
		while (this.planned.length && this.planned[0].start + this.planned[0].section.length + SECTION_TAIL < now) {
			this.planned.shift();
		}
		const jobs: Promise<void>[] = [];
		if (!silent) {
			for (const entry of this.planned) {
				for (const layer of SOUND_LAYERS) {
					if (!this.strips.hears(layer, target)) {
						continue;
					}
					for (const seat of layer === 'voices' ? target.voices.map(voice => voice.seat) : [undefined]) {
						const key = seat === undefined ? layer : `${layer}:${seat}`;
						// A layer that joins near the end of a section waits for the next one.
						if (!entry.stems.has(key) && now < entry.start + entry.section.length - 1) {
							entry.stems.add(key);
							jobs.push(this.play(entry, layer, seat));
						}
					}
				}
			}
		}
		this.strips.follow(target, now);
		await Promise.all(jobs);
	}

	private async play(entry: IPlannedSection, layer: SoundLayer, seat: number | undefined): Promise<void> {
		const { section, start } = entry;
		const notes = seat === undefined ? section.notes.filter(note => note.layer === layer) : [voiceNote(section.harmony, this.seed, seat, section.tones, section.length)];
		if (!notes.length) {
			return;
		}
		const buffer = await renderStem(layer, notes, section.length + SECTION_TAIL, [this.seed, section.harmony.index, SOUND_LAYERS.indexOf(layer), seat ?? 0]);
		const { context } = this.mix;
		const at = Math.max(start, context.currentTime + LATE), offset = at - start;
		if (this.gone || offset > buffer.duration - 2) {
			return;
		}
		const source = new AudioBufferSourceNode(context, { buffer }), entrance = new GainNode(context);
		if (offset > 0) {
			entrance.gain.setValueAtTime(0, at);
			entrance.gain.linearRampToValueAtTime(1, at + 1.5);
		}
		source.connect(entrance).connect(seat === undefined ? this.strips.inputs[layer] : this.strips.seat(seat));
		entry.sources.add(source);
		source.onended = () => {
			entry.sources.delete(source);
			source.disconnect();
			entrance.disconnect();
			// The stem's memory goes with it.
			source.buffer = null;
		};
		source.start(at, offset);
	}

	dispose(): void {
		this.gone = true;
		for (const entry of this.planned) {
			for (const source of entry.sources) {
				source.onended = null;
				try { source.stop(); } catch { /* not started */ }
				source.disconnect();
			}
		}
		this.strips.dispose();
	}
}

export interface ISoundTrack {
	readonly key: string;
	readonly buffer: AudioBuffer;
	/** Brings the file to Volt's loudness. */
	readonly gain: number;
}

const TRACK_CROSSING = 8;

/** Plays files one after another, each crossing into the next. */
class SoundTrackPlayer {
	private readonly playing = new Set<AudioBufferSourceNode>();
	private nextAt: number;
	private index = 0;

	constructor(private readonly mix: SoundMix, private readonly tracks: readonly ISoundTrack[], now: number) {
		this.nextAt = now + LATE;
	}

	tick(now: number): void {
		while (this.nextAt < now + 2) {
			const { context } = this.mix;
			const track = this.tracks[this.index++ % this.tracks.length];
			const { duration } = track.buffer, crossing = Math.min(TRACK_CROSSING, duration / 3), at = Math.max(this.nextAt, context.currentTime + LATE);
			const source = new AudioBufferSourceNode(context, { buffer: track.buffer }), fade = new GainNode(context, { gain: 0 });
			const curve = (from: number, to: number) => Float32Array.from({ length: 64 }, (_, i) => track.gain * Math.sin((from + (to - from) * i / 63) * Math.PI / 2));
			fade.gain.setValueCurveAtTime(curve(0, 1), at, crossing);
			fade.gain.setValueCurveAtTime(curve(1, 0), at + duration - crossing, crossing - 0.01);
			source.connect(fade).connect(this.mix.track);
			source.onended = () => { this.playing.delete(source); source.disconnect(); fade.disconnect(); };
			source.start(at);
			this.playing.add(source);
			this.nextAt = at + duration - crossing;
		}
	}

	stop(now: number): void {
		for (const source of this.playing) { source.stop(now + 3); }
	}

	dispose(): void {
		for (const source of this.playing) {
			source.onended = null;
			source.stop();
			source.disconnect();
		}
		this.playing.clear();
	}
}

export interface IPerformerEvents {
	onSection?(section: ISoundSection, scape: ISoundscape, seed: number, start: number): void;
}

/**
 * Plays the score on the desk. Time comes only from the audio context, and everything it does
 * happens in {@link tick}, so the live engine and the checks' offline renders run the same code.
 */
export class SoundPerformer {
	readonly mix: SoundMix;
	private deck: SoundDeck;
	private leaving: { readonly deck: SoundDeck; readonly until: number }[] = [];
	private tracks: SoundTrackPlayer | undefined;
	private tracksKey = '';

	constructor(readonly context: BaseAudioContext, scape: ISoundscape, readonly seed: number, private readonly events: IPerformerEvents = {}) {
		this.mix = new SoundMix(context);
		this.deck = this.createDeck(scape, context.currentTime + 0.25, firstHarmony(seed, scape));
		this.deck.strips.setPresent(true, context.currentTime, 1);
	}

	private createDeck(scape: ISoundscape, start: number, harmony: ISoundHarmony): SoundDeck {
		return new SoundDeck(this.mix, scape, this.seed, start, harmony, (section, at) => this.events.onSection?.(section, scape, this.seed, at));
	}

	get scape(): ISoundscape {
		return this.deck.scape;
	}

	/** The new soundscape starts on the chord the old one is on, and they cross. */
	setSoundscape(scape: ISoundscape): void {
		if (scape.id === this.deck.scape.id) {
			return;
		}
		const now = this.context.currentTime, from = this.deck, seconds = SOUND_IDENTITY.fade.soundscape;
		const here = from.at(now)?.section.harmony ?? firstHarmony(this.seed, from.scape);
		from.strips.setPresent(false, now, seconds);
		this.leaving.push({ deck: from, until: now + seconds * 1.6 });
		this.deck = this.createDeck(scape, now + 0.4, carryHarmony(here, from.scape, scape, this.seed));
		this.deck.strips.setPresent(true, now, seconds);
	}

	/** Plays files instead of the score (none: the score again). The score keeps time silently, for the cues. */
	setTracks(tracks: readonly ISoundTrack[]): void {
		const key = tracks.map(track => track.key).join(' ');
		if (key === this.tracksKey) {
			return;
		}
		const now = this.context.currentTime;
		this.tracksKey = key;
		this.tracks?.stop(now);
		this.tracks = tracks.length ? new SoundTrackPlayer(this.mix, tracks, now) : undefined;
		this.deck.strips.setPresent(!tracks.length, now, 3);
	}

	async tick(target: ISoundTarget): Promise<void> {
		const now = this.context.currentTime;
		this.leaving = this.leaving.filter(({ deck, until }) => {
			if (now >= until) {
				deck.dispose();
				return false;
			}
			return true;
		});
		this.tracks?.tick(now);
		if (!this.tracks) {
			this.mix.keepLevel(target.intensity, now);
		}
		await this.deck.tick(now, target, !!this.tracks);
	}

	/** A cue in the harmony of this moment. Resolves when it is on the timeline, a blink after the event. */
	async cue(cue: Pick<ISoundCue, 'kind' | 'level'>, count: number): Promise<void> {
		const now = this.context.currentTime, here = this.deck.at(now);
		if (!here) {
			return;
		}
		// Its notes ring for seconds: near a change of chord it uses only what both chords share.
		const soon = here.start + here.section.length - now < 5;
		const buffer = await renderCue(composeCue(cue.kind, here.section.harmony, this.deck.scape, this.seed + count, soon ? here.after : undefined), [this.seed, count, 29]);
		const source = new AudioBufferSourceNode(this.context, { buffer }), level = new GainNode(this.context, { gain: gainOf(-6.5) * cue.level });
		source.connect(level).connect(this.mix.cues);
		source.onended = () => { source.disconnect(); level.disconnect(); };
		source.start(this.context.currentTime + 0.03);
	}

	dispose(): void {
		this.tracks?.dispose();
		for (const { deck } of this.leaving) { deck.dispose(); }
		this.deck.dispose();
		this.mix.dispose();
	}
}
