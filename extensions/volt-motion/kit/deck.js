/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A presentation: reveal.js with a design system on it (deck.css), grounds of drawn light, and charts
// made from their numbers. Opened, it is the live deck (arrows, F for full screen, S for notes). Rendered
// by Volt, each slide is one second of a film, so sheets, checks, pictures and a PDF come from the same page.

import Reveal from '../reveal/reveal.mjs';
import * as THREE from 'three';
import { Surface, palettes, looks } from 'volt/surface.js';
import { film } from 'volt/motion.js';

const here = name => new URL(name, import.meta.url).href;
const sheet = href => new Promise(resolve => {
	const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
	link.onload = link.onerror = resolve;
	document.head.prepend(link);
});

const number = (value, fallback) => value === undefined || value === '' || !Number.isFinite(Number(value)) ? fallback : Number(value);
const list = text => (text ?? '').split(/[,;]/).map(part => part.trim()).filter(Boolean);

let bench;
/**
 * A Surface as a picture: `data-ground="rays ember"` on a slide (look, then a palette or four colours in
 * data-colors), with data-angle, -scale, -light, -amount, -detail, -spread and -seed. Returns its address and
 * how bright it is where words stand.
 */
async function ground(look, options, width, height) {
	bench ??= (() => {
		const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, preserveDrawingBuffer: true });
		renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		const scene = new THREE.Scene(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
		mesh.frustumCulled = false;
		scene.add(mesh);
		return { renderer, scene, mesh, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
	})();
	const surface = new Surface(look, options);
	surface.uniforms.size.value.set(width, height);
	surface.set({}, options.seed ?? 0);
	bench.renderer.setSize(width, height, false);
	bench.mesh.material = surface.material;
	bench.renderer.render(bench.scene, bench.camera);
	const canvas = Object.assign(document.createElement('canvas'), { width, height });
	const context = canvas.getContext('2d', { willReadFrequently: true });
	context.drawImage(bench.renderer.domElement, 0, 0);
	surface.material.dispose();
	// Grain, so a soft gradient does not band on a projector or in a PDF.
	const grain = options.grain ?? 0.045;
	const picture = context.getImageData(0, 0, width, height), data = picture.data;
	let state = 0x2545f491, light = 0;
	for (let i = 0; i < data.length; i += 4) {
		state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
		const n = ((state >>> 0) / 4294967296 - 0.5) * 255 * grain * 2;
		data[i] += n; data[i + 1] += n; data[i + 2] += n;
		if ((i & 1023) === 0) { light += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; }
	}
	context.putImageData(picture, 0, 0);
	const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.93));
	const url = URL.createObjectURL(blob);
	// Decoded once here, so the slide never shows without it.
	await Object.assign(new Image(), { src: url }).decode().catch(() => undefined);
	return { url, light: light / (data.length / 1024) / 255 };
}

/** <figure class="bars" data-values="12, 18, 31" data-labels="2023, 2024, 2025" data-on="2" data-unit="%">: bars from zero, the value on each. */
function bars(figure) {
	const values = list(figure.dataset.values).map(Number), labels = list(figure.dataset.labels);
	const most = number(figure.dataset.max, Math.max(...values, 0)) || 1, on = number(figure.dataset.on, values.length - 1);
	const before = figure.dataset.before ?? '', unit = figure.dataset.unit ?? '';
	figure.innerHTML = values.map((value, i) => `<div class="bar${i === on ? ' on' : ''}" style="--v:${Math.max(0, value / most).toFixed(4)}"><b>${before}${value.toLocaleString('en-US')}${unit}</b><i></i><span>${labels[i] ?? ''}</span></div>`).join('');
}

/** <figure class="trend" data-values="..." data-other="..." data-labels="Jan, Jun, Dec" data-unit="k">: a line from its numbers, the last value named. */
function trend(figure) {
	const series = [list(figure.dataset.other).map(Number), list(figure.dataset.values).map(Number)];
	const all = series.flat(), low = number(figure.dataset.min, Math.min(0, ...all)), high = number(figure.dataset.max, Math.max(...all)) || 1;
	const path = values => values.map((value, i) => `${i ? 'L' : 'M'}${(i / Math.max(1, values.length - 1) * 1000).toFixed(1)} ${(400 - (value - low) / (high - low) * 380 - 10).toFixed(1)}`).join(' ');
	const [other, main] = series, last = main[main.length - 1];
	const y = (400 - (last - low) / (high - low) * 380 - 10) / 400;
	figure.innerHTML = `<svg viewBox="0 0 1000 400" preserveAspectRatio="none">${main.length ? `<path class="under" d="${path(main)} L1000 400 L0 400 Z"/>` : ''}${other.length ? `<path class="other" d="${path(other)}"/>` : ''}<path d="${path(main)}"/></svg><div class="axis">${list(figure.dataset.labels).map(label => `<span>${label}</span>`).join('')}</div><div class="end" data-y="${y.toFixed(4)}">${figure.dataset.before ?? ''}${last?.toLocaleString('en-US') ?? ''}${figure.dataset.unit ?? ''}</div>`;
	const place = () => { const svg = figure.querySelector('svg'), end = figure.querySelector('.end'); if (svg.clientHeight) { end.style.top = `${y * svg.clientHeight}px`; } };
	place();
	return place;
}

/** A CSS colour as [r, g, b, a], 0-1. */
const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
function rgba(color) {
	pixel.clearRect(0, 0, 1, 1);
	pixel.fillStyle = '#000';
	pixel.fillStyle = color;
	pixel.fillRect(0, 0, 1, 1);
	const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
	return a ? [r / a, g / a, b / a, a / 255] : [0, 0, 0, 0];
}

/**
 * The words of a slide as the design review reads them: text, size, colour and box, in film pixels. One entry
 * per line of each run of text; a see-through ink is mixed with what it stands on, as the eye gets it.
 */
function words(slide, scale, behind) {
	const found = [], walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
	const range = document.createRange();
	for (let node; found.length < 240 && (node = walker.nextNode());) {
		const text = node.textContent.replace(/\s+/g, ' ').trim(), parent = node.parentElement;
		if (!text || !parent || parent.closest('.notes, [data-ui], svg, script, style')) { continue; }
		const look = getComputedStyle(parent);
		if (look.visibility === 'hidden' || Number(look.opacity) < 0.2) { continue; }
		// What is under the words: the nearest painted box, else the slide's ground.
		let under = behind;
		for (let box = parent; box && box !== slide.parentElement; box = box.parentElement) {
			const fill = rgba(getComputedStyle(box).backgroundColor);
			if (fill[3] > 0.5) { under = fill; break; }
		}
		const ink = rgba(look.color), a = ink[3] * Number(look.opacity || 1);
		const color = `rgb(${[0, 1, 2].map(i => Math.round((ink[i] * a + under[i] * (1 - a)) * 255)).join(',')})`;
		range.selectNodeContents(node);
		const lines = [...range.getClientRects()].filter(box => box.width >= 1 && box.height >= 1);
		// A word set in another tone mid-sentence starts where its line starts, not where its tone does.
		let block = parent;
		while (block.parentElement && block !== slide && getComputedStyle(block).display.startsWith('inline')) { block = block.parentElement; }
		const edge = block.getBoundingClientRect().left + parseFloat(getComputedStyle(block).paddingLeft || '0') * scale;
		for (const [i, box] of lines.entries()) {
			// The line box is taller than the letters when the leading is tight or loose: measure the letters.
			const size = parseFloat(look.fontSize) * scale, high = Math.min(box.height, size * 1.05);
			const left = block === parent ? box.left : Math.min(box.left, edge);
			found.push({ text: i ? '' : text, size, color, x: left, y: box.top + (box.height - high) / 2, width: box.right - left, height: high });
		}
	}
	// A run on several lines is one piece of copy, said once; its other lines are measured for place and contrast.
	return found.map(word => word.text ? word : { ...word, text: '\u00b7' });
}

const LAYOUTS = ['cover', 'statement', 'number', 'split', 'quote', 'image', 'close'];
const layoutOf = slide => LAYOUTS.find(name => slide.classList.contains(name)) ?? ['points', 'cells', 'versus', 'chart', 'steps'].find(name => slide.querySelector(`.${name}`)) ?? (slide.querySelector('table') ? 'table' : 'plain');

/** What only the whole deck shows: rhythm, titles that say nothing, slides without a second thing to look at. */
function review(slides) {
	const problems = [], kinds = slides.map(layoutOf);
	const title = slide => (slide.querySelector('h1, h2, .say, blockquote, .figure')?.textContent ?? '').replace(/\s+/g, ' ').trim();
	for (let i = 1; i < kinds.length; i++) {
		if (kinds[i] === kinds[i - 1] && !['plain', 'image'].includes(kinds[i])) {
			problems.push(`Slides ${i} and ${i + 1} are both "${kinds[i]}": the same layout twice in a row reads as a template. Change one (statement, number, split, image).`);
		}
	}
	const breathing = kinds.filter(kind => ['statement', 'number', 'quote', 'image', 'split', 'cover', 'close'].includes(kind)).length;
	if (slides.length >= 6 && breathing / slides.length < 0.4) { problems.push(`Only ${breathing} of ${slides.length} slides give the eye one large thing (statement, number, quote, image, split). At least two in five should.`); }
	const pictured = slides.filter(slide => slide.querySelector('img, canvas, video, .pic') || slide.dataset.ground || slide.dataset.backgroundImage || slide.dataset.backgroundVideo).length;
	if (slides.length >= 5 && pictured < Math.min(4, Math.ceil(slides.length / 3))) { problems.push(`${pictured} of ${slides.length} slides have a picture or a lit ground. A deck of only type and boxes looks unfinished: make ${Math.min(4, Math.ceil(slides.length / 3))} or more pictures for it in one light.`); }
	for (const [i, slide] of slides.entries()) {
		const said = title(slide), count = said ? said.split(' ').length : 0;
		if (!said && kinds[i] !== 'image') { problems.push(`Slide ${i + 1} has no title: every slide says its point in one line.`); }
		if (count > (kinds[i] === 'statement' || kinds[i] === 'quote' ? 18 : 12)) { problems.push(`Slide ${i + 1}: the title is ${count} words ("${said.slice(0, 48)}..."). 3 to 9 words that say the point.`); }
		if (count === 1 && !['cover', 'close', 'number', 'image'].includes(kinds[i])) { problems.push(`Slide ${i + 1}: the title "${said}" names a subject. Say the point: what should they believe after this slide?`); }
		if (slide.querySelectorAll('ul:not(.points) li, ol:not(.points) li').length > 0) { problems.push(`Slide ${i + 1} has a plain bullet list. Use .points (three or four numbered rows), cells, or one sentence.`); }
		if (slide.querySelectorAll('.points li').length > 4) { problems.push(`Slide ${i + 1}: ${slide.querySelectorAll('.points li').length} points. Four at most; the rest is another slide or the notes.`); }
		if (slide.querySelectorAll('.cell').length > 6) { problems.push(`Slide ${i + 1}: ${slide.querySelectorAll('.cell').length} cells. Six at most, of unequal sizes.`); }
		if (slide.querySelectorAll('.cell').length >= 3 && !slide.querySelector('.cell.wide, .cell.tall')) { problems.push(`Slide ${i + 1}: every cell is the same size. Make one wide or tall so one thing leads.`); }
		if (slide.querySelectorAll('h2 b, h1 b, .say b').length > 1) { problems.push(`Slide ${i + 1}: more than one accent word in the title. One, or none.`); }
	}
	const noted = slides.filter(slide => slide.querySelector('aside.notes')).length;
	const facts = [`${slides.length} slides: ${kinds.join(', ')}.`, noted < slides.length ? `${slides.length - noted} slide${slides.length - noted === 1 ? ' has' : 's have'} no speaker notes (<aside class="notes">).` : 'Every slide has speaker notes.'];
	return { problems, facts };
}

/**
 * Starts the deck in the page's `.reveal`.
 * @param {{ style?: 'noir' | 'paper' | 'editorial' | 'swiss' | 'dusk', accent?: string, ground?: string, ink?: string, name?: string, width?: number, height?: number, transition?: string, reveal?: object }} options
 * `name` is the small line at the foot of every working slide; `reveal` is passed on to reveal.js as it is.
 */
export async function deck(options = {}) {
	const volt = window.__volt, drawn = !!volt?.rendering;
	const root = document.documentElement, width = options.width ?? 1920, height = options.height ?? 1080;
	root.dataset.style = options.style ?? root.dataset.style ?? 'noir';
	for (const [name, value] of [['--accent', options.accent], ['--ground', options.ground], ['--ink', options.ink], ['--on-accent', options.onAccent]]) {
		if (value) { root.style.setProperty(name, value); }
	}
	root.classList.toggle('volt-drawn', drawn);
	// The deck's own sheet goes before the page's, so the page can change anything.
	await sheet(here('./deck.css'));
	await Promise.all([sheet(here('../reveal/reveal.css')), sheet(here('../fonts/fonts.css'))]);
	const element = document.querySelector('.reveal');
	if (!element) { throw new Error('A deck needs <div class="reveal"><div class="slides"><section>...</section></div></div>.'); }
	const slides = [...element.querySelectorAll('.slides > section')];

	const tones = new Map();
	/** The colour a slide's words stand on, when no box of their own is behind them. */
	const behind = slide => {
		const light = tones.get(slide);
		return light !== undefined ? [light, light, light, 1] : rgba(slide.dataset.backgroundColor || getComputedStyle(root).getPropertyValue('--ground').trim() || '#000');
	};
	const placing = [];
	for (const figure of element.querySelectorAll('figure.bars')) { bars(figure); }
	for (const figure of element.querySelectorAll('figure.trend')) { placing.push(trend(figure)); }
	for (const [i, slide] of slides.entries()) {
		const named = (slide.dataset.ground ?? '').split(/\s+/).filter(Boolean);
		if (named.length) {
			if (!looks.includes(named[0])) { throw new Error(`Slide ${i + 1}: there is no ground "${named[0]}". Grounds: ${looks.join(', ')}.`); }
			const colors = list(slide.dataset.colors);
			const made = await ground(named[0], {
				colors: colors.length >= 2 ? colors : palettes[named[1]] ? named[1] : 'graphite',
				...Object.fromEntries(['angle', 'scale', 'light', 'amount', 'detail', 'spread', 'seed', 'grain'].filter(key => slide.dataset[key] !== undefined).map(key => [key, Number(slide.dataset[key])])),
			}, width, height);
			slide.dataset.backgroundImage = made.url;
			tones.set(slide, made.light);
			if (!slide.matches('.dark, .light, .accent')) { slide.classList.add(made.light > 0.56 ? 'light' : 'dark'); }
		} else if (slide.classList.contains('accent')) {
			slide.dataset.backgroundColor ??= getComputedStyle(root).getPropertyValue('--accent').trim();
		}
		// A picture's place may hold drawn light too: <div class="pic" data-ground="hills forest">.
		for (const part of slide.querySelectorAll('[data-ground]')) {
			const [look, palette] = part.dataset.ground.split(/\s+/), own = list(part.dataset.colors);
			if (!looks.includes(look)) { throw new Error(`Slide ${i + 1}: there is no ground "${look}". Grounds: ${looks.join(', ')}.`); }
			const wide = number(part.dataset.width, 960), high = number(part.dataset.height, 1080);
			const made = await ground(look, { colors: own.length >= 2 ? own : palettes[palette] ? palette : 'graphite', ...Object.fromEntries(['angle', 'scale', 'light', 'amount', 'detail', 'spread', 'seed', 'grain'].filter(key => part.dataset[key] !== undefined).map(key => [key, Number(part.dataset[key])])) }, wide, high);
			part.style.background = `center / cover url(${made.url})`;
		}
		if (options.name !== undefined && !slide.matches('.cover, .close, .image, [data-bare]') && !slide.querySelector('.foot')) {
			slide.insertAdjacentHTML('beforeend', `<div class="foot" data-ui><span>${options.name}</span><span>${String(i + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}</span></div>`);
		}
	}

	const reveal = new Reveal(element, {
		width, height, margin: 0, minScale: 0.1, maxScale: 4, center: false, display: 'flex', hash: !drawn, controls: !drawn, controlsTutorial: false, progress: !drawn,
		transition: drawn ? 'none' : options.transition ?? 'fade', backgroundTransition: drawn ? 'none' : 'fade', transitionSpeed: 'default', autoAnimateEasing: 'cubic-bezier(.16, 1, .3, 1)', autoAnimateDuration: 0.8,
		slideNumber: false, help: true, pdfSeparateFragments: false, ...options.reveal,
	});
	await reveal.initialize();
	const settle = () => { for (const place of placing) { place(); } };
	reveal.on('slidechanged', settle);
	reveal.on('resize', settle);
	settle();

	if (drawn) {
		const page = t => Math.max(0, Math.min(slides.length - 1, Math.floor(t)));
		film({
			width, height, duration: slides.length, fps: 30, pages: slides.length, marks: {},
			// What the design review asks a Stage for: the words of the slide that is up.
			stage: { width, height, resolution() { }, words: () => words(reveal.getCurrentSlide(), reveal.getScale(), behind(reveal.getCurrentSlide())) },
			review: () => review(slides),
			async seek(t) {
				const at = reveal.getIndices(slides[page(t)]);
				reveal.slide(at.h, at.v, 999);
				for (const fragment of slides[page(t)].querySelectorAll('.fragment')) { fragment.classList.add('visible'); }
				settle();
				await Promise.all([...slides[page(t)].querySelectorAll('img')].map(img => img.decode?.().catch(() => undefined)));
				await new Promise(resolve => volt.real.raf(() => volt.real.raf(resolve)));
			},
		});
	}
	return reveal;
}
