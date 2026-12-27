/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a person changed by hand in the film player, laid over the film's own code: beats moved,
// stretches cut out, layers moved, reworded or hidden, the look and the sound level. They live in the
// page itself as <script type="application/json" id="volt-film-edits">, so the player, the renderer and
// the checks all show the same film. Nothing here touches the code of the film.

export const EDITS_ID = 'volt-film-edits';

/** The parts of the look a person can set, with their range and the step of a slider. */
export const LOOK = {
	exposure: [0.4, 1.8, 0.01, 1], contrast: [0.6, 1.5, 0.01, 1], saturation: [0, 1.8, 0.01, 1],
	grain: [0, 0.15, 0.005, 0.035], vignette: [0, 0.6, 0.01, 0.12], bloom: [0, 1, 0.01, 0],
};
const LAYER_NUMBERS = { x: [-8000, 8000], y: [-8000, 8000], scale: [0.05, 8], opacity: [0, 1] };

const number = (value, low, high) => typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : undefined;
const entries = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];

/** Only what an edit may hold, in range; anything else is left out. Empty parts are dropped. */
export function cleanEdits(raw) {
	const made = {};
	const marks = Object.fromEntries(entries(raw?.marks).filter(([name]) => /^[\w$ -]{1,60}$/.test(name)).map(([name, at]) => [name, number(at, 0, 86400)]).filter(([, at]) => at !== undefined));
	if (Object.keys(marks).length) { made.marks = marks; }
	const cuts = joined((Array.isArray(raw?.cuts) ? raw.cuts : []).filter(cut => Array.isArray(cut) && cut.length === 2).map(([a, b]) => [number(a, 0, 86400), number(b, 0, 86400)]).filter(([a, b]) => a !== undefined && b !== undefined && b - a > 0.01));
	if (cuts.length) { made.cuts = cuts; }
	const layers = {};
	for (const [key, value] of entries(raw?.layers).slice(0, 400)) {
		const layer = {};
		for (const [name, [low, high]] of Object.entries(LAYER_NUMBERS)) {
			const v = number(value?.[name], low, high);
			if (v !== undefined && v !== (name === 'scale' || name === 'opacity' ? 1 : 0)) { layer[name] = v; }
		}
		if (value?.hide === true) { layer.hide = true; }
		if (typeof value?.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color)) { layer.color = value.color; }
		const texts = Object.fromEntries(entries(value?.texts).filter(([from, to]) => typeof to === 'string' && from !== to).slice(0, 60).map(([from, to]) => [from.slice(0, 600), to.slice(0, 600)]));
		if (Object.keys(texts).length) { layer.texts = texts; }
		if (Object.keys(layer).length && key.length <= 300) { layers[key] = layer; }
	}
	if (Object.keys(layers).length) { made.layers = layers; }
	const look = Object.fromEntries(Object.entries(LOOK).map(([name, [low, high]]) => [name, number(raw?.look?.[name], low, high)]).filter(([, v]) => v !== undefined));
	if (Object.keys(look).length) { made.look = look; }
	const volume = number(raw?.volume, 0, 1);
	if (volume !== undefined && volume !== 1) { made.volume = volume; }
	return made;
}

/** Cuts in order, with those that touch made one. */
export function joined(cuts) {
	const made = [];
	for (const [a, b] of [...cuts].sort((x, y) => x[0] - y[0])) {
		const last = made[made.length - 1];
		if (last && a <= last[1] + 1e-6) { last[1] = Math.max(last[1], b); } else { made.push([a, b]); }
	}
	return made;
}

/** The film's length once `cuts` are out. */
export const lengthAfter = (duration, cuts = []) => duration - cuts.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, duration) - Math.min(a, duration)), 0);

/** The second of the film as written that is shown at second `t` of the edited one. */
export function toSource(t, cuts = []) {
	for (const [a, b] of cuts) {
		if (t < a - 1e-9) { break; }
		t += b - a;
	}
	return t;
}

/** Where a second of the film as written ends up; one that was cut out lands where the cut is. */
export function toEdited(t, cuts = []) {
	let gone = 0;
	for (const [a, b] of cuts) {
		if (t < a) { break; }
		gone += Math.min(t, b) - a;
	}
	return t - gone;
}

let own;
/** The page's edits. A render reads only what is saved in the page; the player may hold newer ones. */
export function pageEdits() {
	if (!own) {
		own = {};
		if (typeof document === 'undefined') { return own; }
		try { own = cleanEdits(JSON.parse(document.getElementById(EDITS_ID)?.textContent || '{}')); } catch (error) { console.error(`The film's hand edits could not be read: ${error.message}`); }
	}
	return own;
}

/**
 * Puts the edits between a film and everyone who reads it: `duration`, `marks`, `seek`, `words` and the
 * sound follow them. `film.source` stays the film as written. `film.edit(next)` lays other edits over it.
 */
export function editable(film, edits = pageEdits()) {
	const { stage, duration, seek, words, marks } = film;
	const written = { ...marks };
	film.source = { duration, seek, score: film.score, marks, written };
	film.edit = next => {
		const now = film.edits = next;
		if (stage) { stage.edits = now; }
		// Moved in the object the film's own code reads, so picture and sound move with the beat.
		for (const [name, at] of Object.entries(written)) {
			const to = now.marks?.[name] ?? at;
			if (marks[name] !== to) { try { marks[name] = to; } catch { /* frozen: the code keeps its own times */ } }
		}
		const cuts = now.cuts ?? [];
		film.duration = lengthAfter(duration, cuts);
		film.marks = cuts.length ? Object.fromEntries(Object.entries(marks).filter(([, at]) => typeof at === 'number' && !cuts.some(([a, b]) => at >= a && at < b)).map(([name, at]) => [name, toEdited(at, cuts)])) : marks;
	};
	film.seek = t => seek.call(film, toSource(t, film.edits.cuts));
	if (words) { film.words = t => words.call(film, toSource(t, film.edits.cuts)); }
	film.edit(edits);
	return film;
}

/** The mixed sound with the cuts taken out (each join faded over 12 ms, so it never clicks) and its level set. */
export function editSound(buffer, { cuts = [], volume = 1 } = {}, make) {
	if (!cuts.length && volume === 1) { return buffer; }
	const rate = buffer.sampleRate, fade = Math.round(rate * 0.012);
	const gone = joined(cuts).map(([a, b]) => [Math.min(buffer.length, Math.round(a * rate)), Math.min(buffer.length, Math.round(b * rate))]).filter(([a, b]) => b > a);
	const length = Math.max(1, buffer.length - gone.reduce((sum, [a, b]) => sum + b - a, 0));
	const made = make(buffer.numberOfChannels, length, rate);
	for (let c = 0; c < buffer.numberOfChannels; c++) {
		const from = buffer.getChannelData(c), to = made.getChannelData(c);
		let read = 0, write = 0;
		for (const [a, b] of [...gone, [buffer.length, buffer.length]]) {
			to.set(from.subarray(read, a), write);
			write += a - read;
			read = b;
			for (let i = 0; i < fade && b < buffer.length; i++) {
				if (write - 1 - i >= 0) { to[write - 1 - i] *= i / fade; }
			}
		}
		// The start of each kept part rises again.
		let at = 0, last = 0;
		for (const [a, b] of gone) {
			at += a - last;
			last = b;
			for (let i = 0; i < fade && at + i < length; i++) { to[at + i] = from[b + i] * (i / fade); }
		}
		if (volume !== 1) { for (let i = 0; i < length; i++) { to[i] *= volume; } }
	}
	return made;
}

/** The edits in words, for the list, the undo tip and the agent. */
export function describeEdits(edits, written = {}) {
	const time = at => `${at.toFixed(2)} s`;
	const lines = [];
	for (const [name, at] of Object.entries(edits.marks ?? {})) { lines.push(`Beat "${name}" ${written[name] === undefined ? 'at' : `moved from ${time(written[name])} to`} ${time(at)}`); }
	for (const [a, b] of edits.cuts ?? []) { lines.push(`Cut out ${time(a)} to ${time(b)} of the film as written`); }
	for (const [key, layer] of Object.entries(edits.layers ?? {})) {
		const name = key.replace(/^\w+: /, '').slice(0, 40), parts = [];
		for (const [from, to] of Object.entries(layer.texts ?? {})) { parts.push(`"${from}" now reads "${to}"`); }
		if (layer.x || layer.y) { parts.push(`moved by ${Math.round(layer.x ?? 0)}, ${Math.round(layer.y ?? 0)} px`); }
		if (layer.scale !== undefined) { parts.push(`${Math.round(layer.scale * 100)}% size`); }
		if (layer.opacity !== undefined) { parts.push(`${Math.round(layer.opacity * 100)}% opacity`); }
		if (layer.color) { parts.push(`colour ${layer.color}`); }
		if (layer.hide) { parts.push('hidden'); }
		lines.push(`${name}: ${parts.join(', ')}`);
	}
	const look = Object.entries(edits.look ?? {}).map(([name, v]) => `${name} ${v}`);
	if (look.length) { lines.push(`Look: ${look.join(', ')}`); }
	if (edits.volume !== undefined) { lines.push(`Sound at ${Math.round(edits.volume * 100)}%`); }
	return lines;
}
