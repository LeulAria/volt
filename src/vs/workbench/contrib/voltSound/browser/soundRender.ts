/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { analyzeSound, ISoundReport } from '../common/soundAnalysis.js';
import { ISoundCue, ISoundTarget, SCENE_SHAPES, SoundScene } from '../common/soundDirector.js';
import { ISoundscape, SOUND_IDENTITY } from '../common/soundIdentity.js';
import { ISoundSection, keyPitchClasses } from '../common/soundScore.js';
import { SoundPerformer } from './soundPerformer.js';

/** Renders what the engine would play, faster than it plays, for the checks and for samples. */

export interface ISoundRender {
	readonly seconds: number;
	readonly scape: ISoundscape;
	readonly seed: number;
	/** What the director asks for at a time. */
	target(seconds: number): ISoundTarget;
	/** Cues that are due by a time (each returned once). */
	cues?(seconds: number): readonly Pick<ISoundCue, 'kind' | 'level'>[];
	/** Runs before each tick, for a change of soundscape or a duck. */
	before?(seconds: number, performer: SoundPerformer): void;
}

export interface ISoundRendering {
	readonly buffer: AudioBuffer;
	readonly report: ISoundReport;
	readonly sections: readonly { readonly section: ISoundSection; readonly scape: ISoundscape; readonly start: number }[];
	/** dB the levelling settled on: how far the balance itself is from the target. */
	readonly correction: number;
	/** Milliseconds it took to render. */
	readonly took: number;
}

const TICK = 0.5;

export async function renderSound(options: ISoundRender): Promise<ISoundRendering> {
	const rate = 48000, began = performance.now();
	const context = new OfflineAudioContext(2, Math.ceil(options.seconds * rate), rate);
	const sections: { readonly section: ISoundSection; readonly scape: ISoundscape; readonly start: number }[] = [];
	const performer = new SoundPerformer(context, options.scape, options.seed, { onSection: (section, scape, _seed, start) => sections.push({ section, scape, start }) });
	performer.mix.setPresent(true, 0, SOUND_IDENTITY.fade.open);
	let count = 0;
	let failure: unknown;
	const step = async (at: number) => {
		try {
			options.before?.(at, performer);
			await performer.tick(options.target(at));
			for (const cue of options.cues?.(at) ?? []) { await performer.cue(cue, ++count); }
		} catch (error) {
			failure = error;
		}
	};
	await step(0);
	const pause = (at: number) => {
		if (at < options.seconds - 0.1) {
			void context.suspend(at).then(async () => {
				await step(at);
				pause(at + TICK);
				await context.resume();
			});
		}
	};
	pause(TICK);
	const buffer = await context.startRendering();
	const took = performance.now() - began;
	const { correction } = performer.mix;
	performer.dispose();
	if (failure) {
		throw failure;
	}
	const pitchClasses = (seconds: number) => {
		// Tails of the section before still ring, so both keys are in tune at a change.
		const heard = sections.filter(entry => entry.start <= seconds && seconds < entry.start + entry.section.length + 8);
		return heard.length ? [...new Set(heard.flatMap(entry => keyPitchClasses(entry.section.harmony, entry.scape)))] : undefined;
	};
	// The first seconds are the music arriving; they would only blur the numbers.
	const from = Math.min(rate * 4, Math.floor(buffer.length / 4));
	const report = await analyzeSound(buffer.getChannelData(0).subarray(from), buffer.getChannelData(1).subarray(from), rate, { pitchClasses: at => pitchClasses(at + from / rate) });
	return { buffer, report, sections, correction, took };
}

/** A scene held still, with as many agents as it usually has. */
export function sceneTarget(scene: SoundScene): ISoundTarget {
	const shape = SCENE_SHAPES[scene];
	const agents = scene === 'idle' || scene === 'resolving' ? 0 : scene === 'parallel' ? 4 : 1;
	return { scene, intensity: shape.intensity, density: shape.density, brightness: shape.brightness, mix: shape.mix, voices: Array.from({ length: agents }, (_, seat) => ({ id: `agent-${seat}`, seat, level: 1 })) };
}

/** 16-bit stereo WAV. */
export function encodeWav(buffer: AudioBuffer): Uint8Array<ArrayBuffer> {
	const { length, sampleRate, numberOfChannels } = buffer;
	const bytes = new Uint8Array(44 + length * numberOfChannels * 2), view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => [...value].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
	text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVEfmt ');
	view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, numberOfChannels, true); view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * numberOfChannels * 2, true); view.setUint16(32, numberOfChannels * 2, true); view.setUint16(34, 16, true);
	text(36, 'data'); view.setUint32(40, bytes.length - 44, true);
	const channels = Array.from({ length: numberOfChannels }, (_, i) => buffer.getChannelData(i));
	for (let i = 0, at = 44; i < length; i++) {
		for (const channel of channels) {
			view.setInt16(at, Math.max(-32768, Math.min(32767, Math.round(channel[i] * 32767))), true);
			at += 2;
		}
	}
	return bytes;
}
