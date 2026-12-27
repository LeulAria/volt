/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SOUND_IDENTITY, SOUNDSCAPES } from '../../common/soundIdentity.js';
import { composeCue, composeSection, firstHarmony, grinds, ISoundHarmony, ISoundSection, keyPitchClasses, nextHarmony, SoundCueKind } from '../../common/soundScore.js';

suite('Volt sound: score', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const wish = { density: 0.8, intensity: 0.7, seats: [0, 1, 2, 3] };

	function* performance(scapeIndex: number, seed: number, sections: number): Generator<ISoundSection> {
		const scape = SOUNDSCAPES[scapeIndex];
		let harmony: ISoundHarmony = firstHarmony(seed, scape);
		for (let i = 0; i < sections; i++) {
			yield composeSection(harmony, seed, scape, wish);
			harmony = nextHarmony(harmony, seed, scape);
		}
	}

	test('the same seed writes the same music, another seed does not', () => {
		const once = JSON.stringify([...performance(0, 7, 12)]);
		assert.strictEqual(once, JSON.stringify([...performance(0, 7, 12)]));
		assert.notStrictEqual(once, JSON.stringify([...performance(0, 8, 12)]));
	});

	test('no two notes that can sound together grind, within a section or across the change', () => {
		const found: string[] = [];
		for (let scape = 0; scape < SOUNDSCAPES.length; scape++) {
			for (let seed = 0; seed < 12; seed++) {
				let before: { readonly section: ISoundSection; readonly start: number } | undefined, start = 0;
				for (const section of performance(scape, seed, 90)) {
					const place = (entry: { readonly section: ISoundSection; readonly start: number }) => entry.section.notes.filter(note => note.layer !== 'air').map(note => ({ midi: note.midi, from: entry.start + note.at, to: entry.start + note.at + note.length, layer: note.layer }));
					const all = [...(before ? place(before) : []), ...place({ section, start })];
					for (let a = 0; a < all.length; a++) {
						for (let b = a + 1; b < all.length; b++) {
							if (grinds(all[a].midi, all[b].midi) && Math.min(all[a].to, all[b].to) - Math.max(all[a].from, all[b].from) > 0.4) {
								found.push(`${SOUNDSCAPES[scape].id}/${seed}#${section.harmony.index}: ${all[a].layer} ${all[a].midi} and ${all[b].layer} ${all[b].midi}`);
							}
						}
					}
					before = { section, start };
					start += section.length;
				}
			}
		}
		assert.deepStrictEqual(found.slice(0, 5), []);
	});

	test('every note is in the key, low chords are open, and the music does change key', () => {
		const regions = new Set<number>();
		for (const section of performance(0, 3, 400)) {
			const key = keyPitchClasses(section.harmony, SOUNDSCAPES[0]);
			regions.add(section.harmony.region);
			assert.ok(section.notes.every(note => note.layer === 'air' || key.includes(note.midi % 12)), `section ${section.harmony.index}`);
			const { voicing, bass } = section.harmony;
			for (let i = 1; i < voicing.length; i++) {
				assert.ok(voicing[i] - voicing[i - 1] >= (voicing[i - 1] < SOUND_IDENTITY.mudBelow ? 3 : 2), `voicing ${voicing}`);
			}
			assert.ok(bass >= SOUND_IDENTITY.bass[0] && bass <= SOUND_IDENTITY.bass[1]);
		}
		assert.deepStrictEqual([...regions].sort((a, b) => a - b), [-7, 0, 7]);
	});

	test('the piano never turns into a ringtone: no fast or even runs, and there is silence', () => {
		let quiet = 0, sections = 0;
		for (const section of performance(0, 5, 300)) {
			const onsets = section.notes.filter(note => note.layer === 'piano').map(note => note.at).sort((a, b) => a - b);
			// A two-hand chord is one onset.
			const struck = onsets.filter((at, i) => !i || at - onsets[i - 1] > 0.2);
			const gaps = struck.slice(1).map((at, i) => at - struck[i]);
			assert.ok(gaps.every(gap => gap > 0.8), `gaps ${gaps}`);
			for (let i = 2; i < gaps.length; i++) {
				assert.ok(Math.abs(gaps[i] - gaps[i - 1]) > 0.01 || Math.abs(gaps[i - 1] - gaps[i - 2]) > 0.01);
			}
			sections++;
			quiet += struck.length <= 1 ? 1 : 0;
			assert.ok(struck.length <= 9);
		}
		assert.ok(quiet < sections);
	});

	test('sections do not repeat', () => {
		const seen = new Set([...performance(0, 9, 200)].map(section => JSON.stringify(section.notes.filter(note => note.layer === 'piano' || note.layer === 'bed'))));
		assert.strictEqual(seen.size, 200);
	});

	test('cues belong to the chord they land on and are phrases, not beeps', () => {
		for (const kind of ['approval', 'finished', 'failure'] as SoundCueKind[]) {
			let harmony = firstHarmony(4, SOUNDSCAPES[0]);
			for (let i = 0; i < 60; i++) {
				const next = nextHarmony(harmony, 4, SOUNDSCAPES[0]);
				const cue = composeCue(kind, harmony, SOUNDSCAPES[0], i, next), section = composeSection(harmony, 4, SOUNDSCAPES[0], wish);
				assert.ok(cue.length >= 3 && cue.some(note => note.voice === 'strings') && cue.every(note => note.length >= 4));
				for (const note of cue) {
					assert.ok(section.notes.every(other => other.layer === 'air' || !grinds(other.midi, note.midi)), `${kind} ${note.midi} in section ${i}`);
				}
				harmony = next;
			}
		}
	});
});
