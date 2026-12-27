/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Surfaces: full-frame materials drawn by a shader. They are what sits behind type and UI, so they
// carry the colour and the light of a shot. Every one takes four colours, dark to light.

import * as THREE from 'three';

const COMMON = /* glsl */`
	precision highp float;
	varying vec2 vUv;
	uniform vec2 size;
	uniform float time, angle, scale, light, amount, detail, spread, shift;
	uniform vec3 c0, c1, c2, c3;

	float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
	float noise(vec2 p) {
		vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6. - 15.) + 10.);
		return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
	}
	// Five octaves written out: Apple's shader compiler crashes on some small loops it unrolls itself.
	float fbm(vec2 p) {
		const mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
		float s = .5 * noise(p); p = m * p + 7.1;
		s += .25 * noise(p); p = m * p + 7.1;
		s += .125 * noise(p); p = m * p + 7.1;
		s += .0625 * noise(p); p = m * p + 7.1;
		return s + .03125 * noise(p);
	}
	mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
	// Four colours as one ramp. The middle ones hold longer, so a surface keeps its hue instead of going grey.
	vec3 ramp(float x) {
		x = clamp(x, 0., 1.);
		vec3 a = mix(c0, c1, smoothstep(0., .34, x));
		a = mix(a, c2, smoothstep(.26, .66, x));
		return mix(a, c3, smoothstep(.6, 1., x));
	}
	// A soft key light that crosses the frame: some of the surface always falls into the dark.
	float key(vec2 p, float reach) { return .5 + .5 * sin(p.x * reach + sin(p.y * reach * .7 + time * .23) * 1.1 + time * .31 + light * 6.2832); }
`;

const LOOKS = {
	// Pleated cloth: ribs that bend together, each lit on one side and dropping sharply into the next.
	folds: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			float bend = sin(q.y * 2.1 * spread + time * .5) * .22 + sin(q.y * 4.3 * spread - time * .33 + 1.7) * .07;
			float along = (q.x + bend * amount + .06 * noise(q * 1.3 + time * .1)) * scale * 11. + time * shift;
			float rib = fract(along), edge = fwidth(along) * 1.4;
			float body = pow(rib, .75) * (1. - smoothstep(1. - edge - .035, 1., rib));
			float lit = key(q + vec2(bend, 0.), 1.9);
			float x = body * mix(.14, 1.12, lit) + lit * lit * .24 - .06;
			x += .05 * noise(vec2(along * .5, q.y * 30.)) * detail;
			return ramp(x);
		}`,
	// Satin: slow wide folds with no edges.
	silk: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p * scale;
			float drift = noise(vec2(q.x * .8 + time * .05, q.y * .35)) * 2.2 + sin(q.y * 1.5 * spread + time * .22) * .75;
			float f = q.x * 5.2 + drift * amount + time * shift;
			float fold = .5 + .5 * sin(f), next = .5 + .5 * sin(f * 1.9 + 1.3 + drift);
			float crest = pow(fold, 2.6), crease = pow(1. - fold, 9.);
			float x = .3 + crest * .62 + pow(next, 5.) * .2 - crease * .42;
			x *= mix(.62, 1.2, key(q * .7, 1.3));
			return ramp(x);
		}`,
	// Reeded glass: upright flutes that bend a beam of light standing behind them.
	fluted: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			float n = q.x * scale * 9.;
			float cell = fract(n) - .5, edge = fwidth(n);
			vec2 r = q; r.x += (cell * cell * sign(cell) * 1.5 + cell * .35) * .17 * amount; r.y += cell * .16 * amount;
			float beam = r.x * 1.25 + r.y * .85 * spread + light * 1.6 - .1 + .1 * sin(time * .4);
			float a = smoothstep(.0, .46, beam + .42) * (1. - smoothstep(-.02, .62, beam));
			float b = smoothstep(.0, .3, beam - .42) * (1. - smoothstep(.62, 1.15, beam)) * .55;
			float x = a + b;
			x *= .82 + .36 * smoothstep(-.5, .5, cell);
			float seam = smoothstep(.5 - .045 - edge, .5, abs(cell));
			x += seam * (.1 + .42 * a) * step(0., cell) - seam * .2 * step(cell, 0.);
			return ramp(x * .94 + .03);
		}`,
	// Light cut by louvres: every slat ends in its own soft point.
	blinds: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			float n = q.y * scale * 15.;
			float row = floor(n), v = fract(n);
			float tip = pow(1. - v, 1.8) * .8 * amount + .22 * (hash(vec2(row, 3.)) - .5) * detail;
			float reach = q.x + tip - light * 1.7 + .5 + .1 * sin(time * .6 + row * .35);
			float x = 1. - smoothstep(-.42 * spread, .62 * spread, reach);
			x -= smoothstep(1. - fwidth(n) * 1.5 - .05, 1., v) * .16 * x * (1. - x) * 4.;
			return ramp(x);
		}`,
	// Upright bars, each with its own gradient, behind a diagonal of light.
	columns: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			float n = q.x * scale * 13. + time * shift;
			float v = fract(n), row = floor(n);
			float diagonal = q.y * 1.05 * spread - q.x * .62 + light * 1.5 - .75 + .07 * sin(row * .8 + time * .7);
			float fade = 1. - smoothstep(-.62, .5, diagonal);
			float x = 1. - fade * (.28 + .62 * smoothstep(0., 1., v)) * amount;
			x -= smoothstep(1. - fwidth(n) * 1.5 - .03, 1., v) * .1 * fade;
			return ramp(x);
		}`,
	// One huge defocused lamp, low in the frame.
	glow: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = p - vec2(sin(time * .21) * .22 - .28 * cos(angle), -.58 + light * .9);
			q.y *= 1.12; q += (vec2(fbm(p * 1.4 + time * .08), fbm(p * 1.4 - time * .07 + 3.)) - .5) * .34 * amount;
			float d = length(q) / (.95 * scale * spread);
			float x = exp(-d * d * 1.55) * 1.12;
			x += .06 * exp(-pow(abs(d - .92) * 7., 2.));
			return ramp(x);
		}`,
	// Hills in print: layered ridges shaded with a halftone screen, open sky above.
	dunes: /* glsl */`
		float hill(float x, float k) { return (noise(vec2(x * 1.25 + k * 9.7, k * 3.1)) - .5) * .5 + (noise(vec2(x * 3. + k * 4.1, k)) - .5) * .13; }
		vec3 look(vec2 uv, vec2 p) {
			vec3 color = c3;
			float cell = size.y / (190. * detail + 60.);
			vec2 dots = turn(.52) * (gl_FragCoord.xy / cell);
			float dotAt = length(fract(dots) - .5);
			for (float i = 0.; i < 3.; i++) {
				float x = p.x * scale + time * (.05 + .05 * i) * (1. + shift);
				float top = hill(x, i + 1.) * amount - .2 - i * .15 + light * .3;
				float below = top - p.y;
				float cover = smoothstep(-.001, .002, below);
				float slope = (hill(x + .05, i + 1.) - hill(x - .05, i + 1.)) * 6.;
				float shade = clamp(.52 + slope * .5 - below * .9 + .3 * fbm(vec2(x * 3., below * 9.)), 0., 1.);
				float ink = smoothstep(.02, -.02, dotAt - .62 * sqrt(1. - shade));
				vec3 paint = mix(mix(c2, c1, .16), mix(c1, c0, .12), ink * .72);
				float rim = 1. - smoothstep(0., .035, below);
				color = mix(color, mix(paint, c2, rim * .5 * step(.5, noise(dots * .9) + .3)), cover);
			}
			return color;
		}`,
	// Coloured light flowing through itself: the soft ribbon of a launch page.
	flow: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p * scale;
			vec2 w = vec2(fbm(q * .9 + time * .06), fbm(q * .9 + 4.7 - time * .05));
			w = vec2(fbm(q + 2.2 * w * amount + 1.7), fbm(q + 2.2 * w * amount + 8.3 + time * .04));
			float band = q.y * 1.5 * spread + (w.x - .5) * 2.4 + light - .5;
			float ribbon = exp(-band * band * 2.2);
			float hue = clamp(w.y * 1.5 - .28 + q.x * .22, 0., 1.);
			vec3 tint = mix(mix(c1, c2, smoothstep(.1, .55, hue)), c3, smoothstep(.55, 1., hue));
			float line = pow(.5 + .5 * sin(band * 26. * detail + w.x * 9.), 6.) * .09 * ribbon;
			return mix(c0, tint, clamp(ribbon * 1.15, 0., 1.)) + line;
		}`,
	// One or two broad ribbons with a razor edge and a long soft fall, on black or on paper (`amount` 0 dark, 1 paper).
	ribbon: /* glsl */`
		float band(vec2 q, float seed) { return q.y - (sin(q.x * 1.5 * spread + seed + time * .32) * .34 + sin(q.x * 3.1 * spread - seed * 1.7 - time * .21) * .09); }
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p / scale; vec3 ground = mix(c0, c3, amount), color = ground;
			for (float i = 0.; i < 2.; i++) {
				float d = band(q + vec2(i * .7, 0.), 1.3 + i * 2.6) - (light - .5) * 1.5 + i * 1.02 * detail - .1;
				float edge = smoothstep(-.0015, .0015, d), fall = 1. - smoothstep(0., .95, d);
				float x = pow(fall, 1.15) * (.72 + .28 * sin(q.x * 2.2 + i * 2. + time * .4));
				vec3 cloth = mix(mix(c1 * .5, c1, smoothstep(0., .3, x)), mix(c2, c3, smoothstep(.72, 1.02, x)), smoothstep(.22, .85, x));
				color = mix(color, mix(ground, cloth, smoothstep(0., mix(.42, .16, amount), fall)), edge * step(d, 1.));
			}
			return color;
		}`,
	// Thousands of fine lit strands swept in one curve.
	strands: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p; float bend = q.x * q.x * .85 * spread + sin(q.x * 1.8 + time * .3) * .1;
			float along = (q.y + bend * amount) * scale; float x = 0.;
			for (float i = 0.; i < 4.; i++) {
				float n = along * (46. + i * 37.) * detail + i * 9.; float row = floor(n), r = hash(vec2(row, i));
				float where = q.x * (1.1 + r) + r * 9. - time * (.25 + .3 * r) * (1. + shift);
				float glint = pow(.5 + .5 * sin(where * 2.3), 5. + 6. * r);
				x += (1. - smoothstep(.0, .5, abs(fract(n) - .5))) * glint * (.3 + .7 * r) * (.62 - i * .08);
			}
			float lit = smoothstep(-.75, .5, q.x * .9 + q.y * .4 + light - .3);
			return ramp(x * mix(.12, 1.25, lit) + lit * .07);
		}`,
	// Shafts of light falling through a dark room: soft-edged beams of several widths, brightest at the top where
	// they enter and gone by the foot, so words set low stand in the dark.
	rays: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			float fan = (q.x + q.y * .22 * spread) * scale * 2.6;
			float x = smoothstep(.38, .86, noise(vec2(fan + time * .04, 0.))) * .56
				+ smoothstep(.38, .86, noise(vec2(fan * 1.83 + 31.7 + time * .08, 7.3))) * .46
				+ smoothstep(.38, .86, noise(vec2(fan * 2.66 + 63.4 + time * .12, 14.6))) * .36
				+ smoothstep(.38, .86, noise(vec2(fan * 3.49 + 95.1 + time * .16, 21.9))) * .26;
			float fall = smoothstep(-.7, .62, q.y + light * .5 - .1);
			x = x * mix(.06, .84, fall * fall) * amount + fall * .08;
			x += (noise(q * 4.2 + time * .03) - .5) * .06 * detail;
			return ramp(x);
		}`,
	// A lit, grainless gradient with one bright sweep: colour that looks photographed, not picked.
	mesh: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p * scale;
			vec2 w = q + .5 * amount * vec2(noise(q * 1.3 + time * .04), noise(q * 1.3 + 5.2 - time * .03));
			float body = fbm(w * 1.25 + 1.7);
			float sweep = smoothstep(-.62, .7, w.x * .8 + w.y * .62 + (light - .35) * 1.5);
			float x = (.1 + body * .58 + sweep * .26) * mix(.42, 1., sweep);
			x += pow(smoothstep(.5, .72, body), 2.) * sweep * .26 * spread;
			return ramp(x);
		}`,
	// Rounded hills one behind the other, the far ones lost in haze: a calm horizon under a pale sky.
	hills: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			vec3 color = ramp(mix(.74, 1., smoothstep(-.25, .5, q.y)));
			for (float i = 0.; i < 5.; i++) {
				float k = i / 4.;
				float top = mix(.2, -.4, k) + (noise(vec2(q.x * scale * (1.05 + k * .9) + i * 13.7 + time * .02 * (1. + i), i * 3.1)) - .5) * mix(.36, .2, k) * amount;
				float soft = mix(.1, .014, k) * spread;
				float cover = 1. - smoothstep(top - soft, top + soft, q.y);
				float crest = smoothstep(top - .34, top, q.y);
				color = mix(color, ramp(mix(.66, .05, k) + crest * mix(.18, .4, k) * (.55 + light)), cover);
			}
			return color;
		}`,
	// Sun through a window onto a wall: soft panes pushed over by the angle of the light, leaves moving across them.
	window: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p; q.x += q.y * .5;
			vec2 g = q * scale * 1.9 + vec2(light * 1.4 + .5, .5);
			vec2 f = abs(fract(g) - .5);
			float soft = .05 + .09 * spread;
			float pane = (1. - smoothstep(.44 - soft, .44, f.x)) * (1. - smoothstep(.46 - soft, .46, f.y));
			float area = (1. - smoothstep(1.2, 1.55, abs(g.x - .5))) * (1. - smoothstep(1.15, 1.5, abs(g.y - .5)));
			float leaves = smoothstep(.46, .62, fbm(q * 3.4 * detail + time * .05));
			float wall = .4 + .07 * noise(q * 1.8 + 3.) - dot(p, p) * .14;
			return ramp(wall + pane * area * (1. - leaves * .6) * .52 * amount);
		}`,
	// A soft tone printed in dots: amount 1 on paper (c3), 0 on dark (c0); the dots take c1 to c2.
	halftone: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 q = turn(angle) * p;
			float tone = clamp(fbm(q * 1.15 * spread + vec2(time * .05, 0.)) * 1.05 - q.y * 1.05 + (light - .35) * 1.3 - .1, 0., 1.);
			vec2 g = turn(.5) * p * scale * 84.;
			float d = length(fract(g) - .5), r = sqrt(tone) * .7, e = max(fwidth(d), 1e-4) * 1.2;
			float ink = (1. - smoothstep(r - e, r + e, d)) * step(.02, tone);
			return mix(mix(c0, c3, amount), mix(c1, c2, tone * detail), ink);
		}`,
	// Paper: one flat colour with a fine grid or dots, for technical drawings and diagrams.
	paper: /* glsl */`
		vec3 look(vec2 uv, vec2 p) {
			vec2 g = p * scale * 16.;
			vec2 f = abs(fract(g + .5) - .5) / max(fwidth(g), 1e-5);
			float line = 1. - min(min(f.x, f.y), 1.);
			float dots = 1. - smoothstep(1.1, 2.1, length(f));
			float ink = mix(line * .55, dots, step(.5, amount - 1.));
			vec3 ground = mix(c3, c2, smoothstep(.2, 1.3, length(p)) * .35 * spread);
			return mix(ground, c1, ink * .22 * detail);
		}`,
	// Nothing but colour, falling off toward the edges.
	plain: /* glsl */`
		vec3 look(vec2 uv, vec2 p) { return mix(c2, c1, smoothstep(.1, 1.25, length(p - vec2(0., light * .5 - .1))) * amount); }`,
};

/** The names `new Surface(look)` takes. */
export const looks = Object.keys(LOOKS);

/** Colour sets that hold together, dark to light. Use one, or four of your own. */
export const palettes = {
	ember: ['#0a0302', '#b8330a', '#f2703a', '#fff1e2'],
	dusk: ['#0b0d16', '#2b3a78', '#7f9bee', '#eef0fb'],
	forest: ['#07100b', '#1d4a33', '#79b18d', '#eef5e6'],
	bone: ['#1b1916', '#8b8273', '#d8d0c1', '#f7f4ec'],
	coral: ['#3a0d08', '#ee5528', '#ff9d8c', '#ffe6de'],
	ice: ['#06131b', '#14607f', '#7fd0e0', '#f0fbfb'],
	plum: ['#12060f', '#6d1f52', '#d977a8', '#fdeaf2'],
	citrus: ['#1a1604', '#9a7a06', '#f3cf3b', '#fffbe0'],
	graphite: ['#050506', '#1d1f24', '#6d727d', '#e9ebef'],
	ultraviolet: ['#07051c', '#3b22c9', '#8d7bff', '#ece9ff'],
};

const VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

export class Surface {
	/**
	 * @param {string} look one of `looks`
	 * @param {{ colors?: string[] | string, angle?: number, scale?: number, light?: number, amount?: number, detail?: number, spread?: number, shift?: number, speed?: number }} options
	 * `colors`: a palette name or four CSS colours, dark to light. `angle` in degrees. `scale`: more is finer.
	 * `light` 0-1: where the light stands. `amount`: how strongly the look bends or covers. `speed` of its own drift.
	 */
	constructor(look, options = {}) {
		if (!LOOKS[look]) {
			throw new Error(`There is no surface "${look}". Looks: ${looks.join(', ')}`);
		}
		this.options = { colors: 'ember', angle: 0, scale: 1, light: 0.35, amount: 1, detail: 1, spread: 1, shift: 0, speed: 1, ...options };
		this.uniforms = Object.fromEntries(['time', 'angle', 'scale', 'light', 'amount', 'detail', 'spread', 'shift'].map(name => [name, { value: 0 }]));
		for (const name of ['c0', 'c1', 'c2', 'c3']) { this.uniforms[name] = { value: new THREE.Vector3() }; }
		this.uniforms.size = { value: new THREE.Vector2() };
		this.uniforms.opacity = { value: 1 };
		this.uniforms.wipe = { value: new THREE.Vector4(1, 0, -9, 0.0001) };
		this.material = new THREE.ShaderMaterial({
			uniforms: this.uniforms,
			vertexShader: VERTEX,
			fragmentShader: `${COMMON}
				uniform float opacity; uniform vec4 wipe;
				${LOOKS[look]}
				void main() {
					vec2 p = (vUv - .5) * vec2(size.x / size.y, 1.);
					float cover = opacity * smoothstep(wipe.z - wipe.w, wipe.z + wipe.w, dot(p, wipe.xy));
					gl_FragColor = vec4(look(vUv, p) * cover, cover);
				}`,
			transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
			blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
		});
		this.set({});
	}

	/** Sets the surface up for one frame; what is not given keeps its starting value. */
	set(options, t = 0) {
		const o = { ...this.options, ...options };
		const colors = typeof o.colors === 'string' ? palettes[o.colors] ?? palettes.ember : o.colors;
		for (let i = 0; i < 4; i++) {
			const c = new THREE.Color().setStyle(colors[Math.min(i, colors.length - 1)], THREE.LinearSRGBColorSpace);
			this.uniforms[`c${i}`].value.set(c.r, c.g, c.b);
		}
		for (const name of ['scale', 'light', 'amount', 'detail', 'spread', 'shift']) { this.uniforms[name].value = o[name]; }
		this.uniforms.angle.value = o.angle * Math.PI / 180;
		this.uniforms.time.value = t * o.speed + (o.offset ?? 0);
		this.uniforms.opacity.value = o.opacity ?? 1;
		// { at, angle, soft }: uncovers the surface from the left (turned by `angle`) as `at` goes 0 to 1.
		const w = o.wipe;
		const a = (w?.angle ?? 0) * Math.PI / 180;
		const soft = Math.max(w?.soft ?? 0, 0.0008);
		const reach = (Math.abs(Math.cos(a)) * this.uniforms.size.value.x / Math.max(1, this.uniforms.size.value.y) + Math.abs(Math.sin(a))) / 2 + soft;
		this.uniforms.wipe.value.set(-Math.cos(a), Math.sin(a), w ? reach * (1 - 2 * w.at) : -9, soft);
		return this;
	}
}
