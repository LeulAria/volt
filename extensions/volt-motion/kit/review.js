/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Reads a film the way an editor would before a review: frames across its length, how much moves in
// each, which words are up and for how long, where the sound hits. Then judges it by the numbers the
// film guide teaches (hook, escalation, pace, reading time, end hold, sound on the beats). Checks are
// pointers for a person, never gates: each says what it measured and why it matters.

/** What each beat is for, by the names films give their marks. */
export const ROLES = [
	{ role: 'hook', label: 'Hook', words: ['hook', 'open', 'intro', 'question', 'tease', 'start', 'cold', 'ask'], why: 'People decide in the first second whether to keep watching.' },
	{ role: 'escalation', label: 'Escalation', words: ['turn', 'build', 'rise', 'escalat', 'problem', 'tension', 'push', 'reveal', 'twist', 'drop', 'stakes', 'pain', 'conflict'], why: 'Each beat should raise the stakes or the speed, so attention grows instead of fading.' },
	{ role: 'proof', label: 'Proof', words: ['proof', 'demo', 'feature', 'result', 'number', 'payoff', 'show', 'product', 'benefit', 'screen', 'ui', 'yes', 'win', 'after'], why: 'The proof answers the hook: the thing doing its job, a number, a before and after.' },
	{ role: 'end', label: 'End', words: ['end', 'cta', 'logo', 'outro', 'close', 'mark', 'brand', 'tag', 'card', 'name', 'sign'], why: 'The last frame is what stays in the head: the line and the mark, held long enough to read.' },
];
const wordsOf = name => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const roleOf = name => { const words = wordsOf(name); return ROLES.find(role => role.words.some(key => words.some(word => word.startsWith(key)))); };
const OTHER = { role: 'beat', label: '', why: '' };

/** The film's marks as beats in order, each with its role, start and end. */
export function beatsOf(film) {
	const marks = Object.entries(film.marks ?? {}).filter(([, at]) => typeof at === 'number' && at >= 0 && at < film.duration - 0.05).sort((a, b) => a[1] - b[1]);
	return marks.map(([name, at], i) => {
		const kind = roleOf(name) ?? (i === 0 ? ROLES[0] : i === marks.length - 1 && marks.length > 2 ? ROLES[3] : OTHER);
		return { name, at, to: i + 1 < marks.length ? marks[i + 1][1] : film.duration, ...kind, label: kind.label || name, same: !kind.label || kind.label.toLowerCase() === name.toLowerCase() };
	});
}

const words = text => text.trim().split(/\s+/).filter(Boolean).length;
const cap = text => text.charAt(0).toUpperCase() + text.slice(1);
const time = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/**
 * Samples the film: `count` frames, each read at a small size. Stops early past `budget` ms or when a
 * frame takes too long (a traced film), and says how far it got. `ask` is checked between frames:
 * when it returns false the reading pauses until it is true again (playback has priority).
 */
export async function readFilm(film, { count, budget = 20000, onProgress = () => { }, ask = () => true } = {}) {
	const n = count ?? Math.max(12, Math.min(96, Math.round(film.duration * 5)));
	const w = 96, h = Math.max(24, Math.round(96 * (film.height ?? 1080) / (film.width ?? 1920)));
	const started = performance.now();
	const samples = [];
	for (let i = 0; i < n; i++) {
		while (!ask()) { await new Promise(resolve => setTimeout(resolve, 120)); }
		const t = film.duration * (i + 0.5) / n;
		const began = performance.now();
		try {
			await Promise.race([Promise.resolve(film.seek(t)).then(() => film.stage?.drawn), new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 4000))]);
		} catch { break; }
		const thumb = document.createElement('canvas');
		thumb.width = w; thumb.height = h;
		const context = thumb.getContext('2d', { willReadFrequently: true });
		if (film.canvas) { context.drawImage(film.canvas, 0, 0, w, h); }
		const data = context.getImageData(0, 0, w, h).data;
		const luma = new Float32Array(w * h);
		let sum = 0, square = 0;
		for (let p = 0; p < luma.length; p++) {
			const v = (data[p * 4] * 0.2126 + data[p * 4 + 1] * 0.7152 + data[p * 4 + 2] * 0.0722) / 255;
			luma[p] = v; sum += v; square += v * v;
		}
		const mean = sum / luma.length;
		const text = (film.stage?.layers ?? []).filter(layer => layer.text && layer.group?.visible && (layer.shown?.opacity ?? 1) > 0.6).map(layer => layer.text.trim()).filter(Boolean);
		const seen = (film.stage?.layers ?? []).filter(layer => layer.group?.visible && (layer.shown?.opacity ?? 1) > 0.05).map(layer => layer.key);
		samples.push({ t, seen, thumb, luma, mean, spread: Math.sqrt(Math.max(0, square / luma.length - mean * mean)), text });
		onProgress((i + 1) / n);
		if (performance.now() - started > budget || performance.now() - began > 2500) { break; }
	}
	for (let i = 0; i < samples.length; i++) {
		const a = samples[i - 1]?.luma, b = samples[i].luma;
		let diff = 0;
		if (a) { for (let p = 0; p < b.length; p++) { diff += Math.abs(b[p] - a[p]); } }
		samples[i].energy = a ? diff / b.length : 0;
	}
	if (samples.length > 1) { samples[0].energy = samples[1].energy; }
	return { samples, complete: samples.length === n, step: film.duration / n };
}

/** The sound's loudness every 20 ms (0-1) and the moments it hits. */
export function readSound(buffer) {
	if (!buffer) { return undefined; }
	const rate = buffer.sampleRate, hop = Math.round(rate * 0.02), channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
	const level = [];
	for (let at = 0; at + hop <= buffer.length; at += hop) {
		let sum = 0;
		for (const data of channels) { for (let s = at; s < at + hop; s += 4) { sum += data[s] * data[s]; } }
		level.push(Math.sqrt(sum / (channels.length * hop / 4)));
	}
	const peak = Math.max(1e-6, ...level);
	const loud = level.map(v => v / peak);
	const hits = [];
	for (let i = 3; i < loud.length; i++) {
		const before = (loud[i - 1] + loud[i - 2] + loud[i - 3]) / 3;
		if (loud[i] > 0.18 && loud[i] - before > 0.14 && (!hits.length || i * 0.02 - hits[hits.length - 1] > 0.12)) { hits.push(i * 0.02); }
	}
	return { loud, hits, step: 0.02 };
}

/**
 * Judges what was read. Each check: { id, label, state: 'ok' | 'warn' | 'problem' | 'info', detail,
 * why, at?, range? } where `at`/`range` point at the moment to look at.
 */
export function judge(film, read, sound) {
	const beats = beatsOf(film), { samples, step } = read, d = film.duration;
	const checks = [];
	const add = check => checks.push(check);
	const energyAt = (from, to) => { const part = samples.filter(s => s.t >= from && s.t < to); return part.length ? part.reduce((sum, s) => sum + s.energy, 0) / part.length : 0; };
	const top = Math.max(1e-4, ...samples.map(s => s.energy));

	// The first frame is the thumbnail.
	const first = samples[0];
	if (first) {
		const empty = first.spread < 0.025;
		add({ id: 'first', label: empty ? 'First frame empty' : 'First frame', state: empty ? 'problem' : 'ok', at: 0, detail: empty ? 'The first frame is one flat tone: it is the thumbnail people scroll past.' : 'The first frame already shows something.', why: 'The first frame is the thumbnail. Never black, never empty.' });
	}

	// The hook: where it starts, how long it lasts, whether anything happens in the first second.
	const hook = beats.find(beat => beat.role === 'hook') ?? beats[0];
	const early = samples.filter(s => s.t <= 1);
	const alive = early.some(s => s.text.length) || energyAt(0, 1) > top * 0.25 || (first && first.spread > 0.06);
	if (hook) {
		const length = hook.to - hook.at;
		const state = hook.at > 1 || length > 2.2 || !alive ? 'problem' : hook.at > 0.3 || length < 0.5 || length > 1.2 ? 'warn' : 'ok';
		add({ id: 'hook', label: `Hook ${length.toFixed(1)} s`, state, at: hook.at, range: [hook.at, hook.to], detail: `${cap(hook.name)} starts at ${time(hook.at)} and lasts ${length.toFixed(1)} s${alive ? '' : '; nothing reads or moves in the first second'}. The guide's range is 0.5-1.2 s, starting at 0.`, why: ROLES[0].why });
	} else {
		add({ id: 'hook', label: alive ? 'Hook (no marks)' : 'No hook', state: alive ? 'warn' : 'problem', at: 0, detail: `The film names no beats (marks), so the player cannot see its hook.${alive ? ' Something does happen in the first second.' : ' Nothing reads or moves in the first second.'} Name them: marks: { hook: 0, turn: 1.8, proof: 3.2, end: 8 }.`, why: ROLES[0].why });
	}

	// Escalation: does energy or the pace of beats rise toward the payoff?
	const working = beats.filter(beat => beat.role !== 'end');
	if (working.length >= 2 && samples.length >= 6) {
		const levels = working.map(beat => ({ beat, level: energyAt(beat.at, beat.to) }));
		const peak = levels.reduce((a, b) => b.level > a.level ? b : a);
		const firstThird = levels[0].level, spread = Math.max(...levels.map(l => l.level)) - Math.min(...levels.map(l => l.level));
		const quicker = working.length >= 3 && working.slice(1).every((beat, i) => beat.to - beat.at <= working[i].to - working[i].at + 0.15);
		const builds = peak.beat !== working[0] || quicker;
		const flat = spread < top * 0.12 && !quicker;
		add({ id: 'escalation', label: flat ? 'Escalation flat' : builds ? 'Escalation builds' : 'Front-loaded', state: flat ? 'warn' : builds ? 'ok' : 'warn', at: peak.beat.at, range: [peak.beat.at, peak.beat.to], detail: flat ? 'Every beat moves about the same: nothing grows.' : builds ? `The most happens in ${peak.beat.name} (${time(peak.beat.at)})${quicker ? ', and the beats get shorter as it goes' : ''}.` : `The opening moves the most (${(firstThird / top * 100).toFixed(0)}% of the peak) and it settles after: the film peaks too soon.`, why: ROLES[1].why });
	} else {
		add({ id: 'escalation', label: 'Escalation ?', state: 'info', detail: 'Name three or more beats in marks to see whether the film builds.', why: ROLES[1].why });
	}

	// Pace: a still stretch with no beat, and whether anything ever rests (speed is contrast).
	if (samples.length >= 6) {
		const low = top * 0.08;
		let longest = { from: 0, to: 0 }, from;
		for (const s of samples) {
			const still = s.energy < low && !beats.some(beat => Math.abs(beat.at - s.t) < step);
			if (still && from === undefined) { from = s.t - step / 2; }
			if ((!still || s === samples[samples.length - 1]) && from !== undefined) {
				const to = still ? s.t + step / 2 : s.t - step / 2;
				if (to - from > longest.to - longest.from) { longest = { from, to }; }
				from = undefined;
			}
		}
		const end = beats.find(beat => beat.role === 'end');
		const dead = longest.to - longest.from > 2.5 && !(end && longest.from >= end.at - step);
		const busy = samples.filter(s => s.energy > top * 0.35).length / samples.length > 0.8;
		add({ id: 'pace', label: dead ? `Still ${(longest.to - longest.from).toFixed(1)} s` : busy ? 'Never rests' : 'Pace', state: dead || busy ? 'warn' : 'ok', ...(dead ? { at: longest.from, range: [longest.from, longest.to] } : {}), detail: dead ? `Nothing moves and no beat lands from ${time(longest.from)} to ${time(longest.to)}.` : busy ? 'Almost every moment moves hard: with no rest, nothing stands out.' : 'Movement comes in bursts with rests between them.', why: 'Speed is contrast: one thing moves fast, then everything rests. A long still stretch loses people.' });
	}

	// Reading time: every line must stay up (0.25 + 0.17 per word) s.
	const shown = new Map();
	for (const s of samples) { for (const line of new Set(s.text)) { const seen = shown.get(line) ?? { from: s.t, time: 0 }; seen.time += step; shown.set(line, seen); } }
	const short = [...shown].map(([line, seen]) => ({ line, ...seen, need: 0.25 + 0.17 * words(line) })).filter(item => item.time + step * 0.5 < item.need);
	if (shown.size) {
		add({ id: 'reading', label: short.length ? `${short.length} line${short.length > 1 ? 's' : ''} too quick` : 'Reading time', state: short.length ? 'warn' : 'ok', ...(short[0] ? { at: short[0].from } : {}), detail: short.length ? short.slice(0, 3).map(item => `"${item.line.slice(0, 40)}" is up ${item.time.toFixed(1)} s; it needs ${item.need.toFixed(1)} s`).join('. ') + '.' : `All ${shown.size} lines stay up long enough to read.`, why: 'A line must stay (0.25 + 0.17 per word) s after it arrives, or it is seen but not read.' });
	}

	// The end holds.
	const end = beats.find(beat => beat.role === 'end') ?? (beats.length > 1 ? beats[beats.length - 1] : undefined);
	if (end) {
		const hold = d - end.at;
		add({ id: 'end', label: `End ${hold.toFixed(1)} s`, state: hold > 3.2 ? 'warn' : hold >= 1.5 ? 'ok' : hold >= 1 ? 'warn' : 'problem', at: end.at, range: [end.at, d], detail: `${cap(end.name)} holds ${hold.toFixed(1)} s; the guide says 1.5-2 s so the mark can be read${hold > 3.2 ? ', and past 3 s the end drags and people swipe before it loops' : ''}.`, why: ROLES[3].why });
	}

	// Sound on the beats.
	if (sound && beats.length) {
		const landed = beats.filter(beat => sound.hits.some(hit => Math.abs(hit - beat.at) < 0.12));
		add({ id: 'sound', label: `Sound ${landed.length}/${beats.length} beats`, state: landed.length >= Math.ceil(beats.length * 0.6) ? 'ok' : 'warn', at: beats.find(beat => !landed.includes(beat))?.at, detail: landed.length === beats.length ? 'Every beat has a hit in the sound.' : `No hit near ${beats.filter(beat => !landed.includes(beat)).map(beat => beat.name).join(', ')}.`, why: 'Cuts and arrivals that land on a hit feel deliberate; between hits they feel loose.' });
	} else if (!film.score) {
		add({ id: 'sound', label: 'No sound', state: 'info', detail: 'The film has no score. Most feeds play muted, so it must work without one anyway.', why: 'Most people watch with the sound off; a score still lifts the beats for those who do not.' });
	}
	if (!read.complete) {
		add({ id: 'partial', label: 'Partly read', state: 'info', detail: `Only the first ${samples.length} frames were read in time (traced frames are slow), so these checks cover up to ${time(samples[samples.length - 1]?.t ?? 0)}.`, why: '' });
	}
	return checks;
}
