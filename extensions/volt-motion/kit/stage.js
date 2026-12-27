/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The stage: type, HTML, pictures, recordings and 3D views as layers in front of one camera, over
// surfaces. HTML is drawn once into a texture and then moved by the GPU, so it can tilt, bend, blur
// and smear by fractions of a pixel, and a film renders many times faster than a page repaints.

import * as THREE from 'three';
import { pageEdits } from 'volt/edits.js';
import { Surface } from 'volt/surface.js';
import { clamp, ease, span } from 'volt/motion.js';

const FOV = 28;
const FONTS = new URL('../fonts/fonts.css', import.meta.url).href;

const LAYER_VERTEX = /* glsl */`
	uniform vec2 box; uniform float margin, bend;
	varying vec2 vAt;
	void main() {
		vec2 grown = (box + 2. * margin) / box;
		vAt = (uv - .5) * grown + .5;
		vec3 p = vec3((vAt - .5) * box, 0.);
		if (abs(bend) > .0001) {
			float k = bend / box.x, a = p.x * k;
			p.x = sin(a) / k; p.z = (cos(a) - 1.) / k;
		}
		gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
	}`;

const LAYER_FRAGMENT = /* glsl */`
	precision highp float;
	uniform sampler2D map; uniform vec4 part; uniform vec2 box, smear; uniform vec4 crop; uniform vec3 wipe;
	uniform float opacity, blur, density, sheen, dim; uniform vec4 tint;
	varying vec2 vAt;
	vec4 tap(vec2 at, float lod) {
		vec2 px = max(fwidth(vAt), vec2(1e-5));
		vec2 inside = smoothstep(-px * .5, px * .5, at) * smoothstep(-px * .5, px * .5, 1. - at);
		vec2 from = mix(part.xy, part.zw, clamp(at, 0., 1.));
		return (lod < 0. ? texture2D(map, from) : textureLod(map, from, lod)) * inside.x * inside.y;
	}
	void main() {
		vec4 c;
		float reach = length(smear);
		if (blur < .35 && reach < .6) {
			c = tap(vAt, -1.);
		} else {
			float lod = max(0., log2(max(blur, reach * .09) * density * .42));
			c = vec4(0.); float sum = 0.;
			float turn = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
			for (int i = 0; i < 32; i++) {
				float k = (float(i) + turn) / 32., r = sqrt(k), a = float(i) * 2.39996 + turn * 6.2832;
				vec2 off = vec2(cos(a), sin(a)) * r * blur + smear * (k - .5);
				float w = 1. - .55 * r * step(reach, .6);
				c += tap(vAt + off / box, lod) * w; sum += w;
			}
			c /= sum;
		}
		if (vAt.x < crop.x || vAt.y < crop.y || vAt.x > crop.z || vAt.y > crop.w) { c = vec4(0.); }
		c *= smoothstep(-wipe.z, wipe.z, wipe.y - dot(vAt - .5, vec2(cos(wipe.x), sin(wipe.x))));
		c.rgb = mix(c.rgb, tint.rgb * c.a, tint.a) * (1. - dim);
		if (sheen > -1.) {
			// A soft window of light that crosses the panel: a wide pool with no edge of its own, falling off like
			// a real lamp, strongest where the panel's rim turns to it. It screens over the picture, so white stays white.
			vec2 lamp = (vAt - vec2(mix(-.35, 1.35, sheen), 1.12)) * vec2(box.x / box.y, 1.) / max(1., box.x / box.y);
			float pool = 1. / (1. + dot(lamp, lamp) * 5.5), turn = sin(3.14159 * clamp(sheen, 0., 1.));
			vec2 edge = min(vAt, 1. - vAt) * box;
			float rim = exp(-min(edge.x, edge.y) / 2.2) * step(.5, vAt.y + .25 * (1. - vAt.x));
			c.rgb += (c.a - c.rgb) * pool * turn * (.11 + .3 * rim);
		}
		gl_FragColor = c * opacity;
	}`;

const SHADOW_FRAGMENT = /* glsl */`
	precision highp float;
	uniform vec2 box; uniform float sigma, radius, opacity; uniform vec3 color; varying vec2 vAt;
	vec4 erf4(vec4 x) { vec4 s = sign(x), a = abs(x); x = 1. + (.278393 + (.230389 + .078108 * (a * a)) * a) * a; x *= x; return s - s / (x * x); }
	float across(float x, float y, float sig, float corner, vec2 h) { float d = min(h.y - corner - abs(y), 0.); float c = h.x - corner + sqrt(max(0., corner * corner - d * d)); vec2 i = .5 + .5 * erf4(vec4((x + vec2(-c, c)) * (.70710678 / sig), 0., 0.)).xy; return i.y - i.x; }
	void main() {
		vec2 p = (vAt - .5) * box, h = box * .5;
		float low = p.y - h.y, high = p.y + h.y, a = clamp(-3. * sigma, low, high), b = clamp(3. * sigma, low, high), step = (b - a) / 6., y = a + step * .5, v = 0.;
		for (int i = 0; i < 6; i++) { v += across(p.x, p.y - y, sigma, radius, h) * exp(-y * y / (2. * sigma * sigma)) / (2.5066 * sigma) * step; y += step; }
		gl_FragColor = vec4(color, 1.) * v * opacity;
	}`;

const FINISH_FRAGMENT = /* glsl */`
	precision highp float;
	uniform sampler2D map; uniform vec2 size; uniform float grain, bloom, aberration, frame, exposure, contrast, saturation;
	varying vec2 vUv;
	float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
	void main() {
		vec2 d = vUv - .5;
		vec3 c = aberration > 0. ? vec3(texture2D(map, vUv + d * aberration * .012).r, texture2D(map, vUv).g, texture2D(map, vUv - d * aberration * .012).b) : texture2D(map, vUv).rgb;
		if (bloom > 0.) {
			vec3 g = vec3(0.);
			for (float l = 3.; l < 8.; l++) { vec3 s = textureLod(map, vUv, l).rgb; g += s * s * (.3 - .03 * l); }
			c += g * bloom * (1. - clamp(c, 0., 1.));
		}
		c = (c * exposure - .5) * contrast + .5;
		c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, saturation);
		float n = hash(gl_FragCoord.xy + frame * 37.7) + hash(gl_FragCoord.xy * 1.7 + frame * 11.3) - 1.;
		float lum = dot(c, vec3(.3, .6, .1));
		c += n * (grain * (.35 + .65 * (1. - abs(lum * 2. - 1.))) + .0035);
		gl_FragColor = vec4(c, 1.);
	}`;

const fileOf = src => src.startsWith('data:') ? 'picture' : decodeURIComponent(src.split(/[?#]/)[0].split('/').pop());
const PLAIN_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const over = { transparent: true, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };
const css = color => { const c = new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace); return [c.r, c.g, c.b]; };

//#region HTML to texture

const inlined = new Map();
function dataUrl(url) {
	if (url.startsWith('data:')) { return Promise.resolve(url); }
	let made = inlined.get(url);
	if (!made) {
		made = fetch(url).then(response => {
			if (!response.ok) { throw new Error(`${url}: ${response.status}`); }
			return response.blob();
		}).then(blob => new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(reader.result);
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(blob);
		}));
		inlined.set(url, made);
	}
	return made;
}

async function inlineUrls(text, base) {
	const urls = [...new Set([...text.matchAll(/url\((['"]?)([^'")]+)\1\)/g)].map(match => match[2]))].filter(url => !url.startsWith('data:') && !url.startsWith('#'));
	const found = await Promise.all(urls.map(url => dataUrl(new URL(url, base).href).catch(() => url)));
	return urls.reduce((all, url, i) => all.split(url).join(found[i]), text);
}

const rules = new WeakMap();
/** The page's own styles with the fonts `used` names, as text a picture can carry. `wide`: with the letters beyond Western European. */
async function pageStyles(used, wide) {
	let text = '';
	for (const sheet of document.styleSheets) {
		let list;
		try { list = sheet.cssRules; } catch { continue; }
		for (const rule of list) {
			if (rule instanceof CSSFontFaceRule) {
				const family = rule.style.getPropertyValue('font-family').replace(/['"]/g, '').toLowerCase();
				if (!used.has(family) || (!wide && /^U\+0?100-/i.test(rule.style.getPropertyValue('unicode-range')))) { continue; }
			}
			// Fonts are large: each is read and turned into text once, not once per layer.
			let made = rules.get(rule);
			if (!made || made.from !== rule.cssText) { rules.set(rule, made = { from: rule.cssText, text: inlineUrls(rule.cssText, sheet.href ?? document.baseURI).then(encodeURIComponent) }); }
			text += await made.text;
		}
	}
	return text;
}

function familiesIn(element) {
	const used = new Set();
	for (const item of [element, ...element.querySelectorAll('*')]) {
		for (const family of getComputedStyle(item).fontFamily.split(',')) { used.add(family.trim().replace(/['"]/g, '').toLowerCase()); }
	}
	return used;
}

/** The boxes of every line, word or letter, in the element's own pixels. */
function partsOf(element, by, bounds) {
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	const parts = [];
	const range = document.createRange();
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const pieces = by === 'char' ? [...node.data].map((text, i) => ({ text, index: i })) : [...node.data.matchAll(/\S+/g)].map(match => ({ text: match[0], index: match.index }));
		for (const piece of pieces) {
			if (!piece.text.trim()) { continue; }
			range.setStart(node, piece.index);
			range.setEnd(node, piece.index + piece.text.length);
			const box = range.getBoundingClientRect();
			// Letters lean over their own box: room on every side, taken from the space around them.
			const side = by === 'char' ? 0 : box.height * 0.09, tall = box.height * 0.16;
			parts.push({ text: piece.text, x: box.left - bounds.left - side, y: box.top - bounds.top - tall, width: box.width + 2 * side, height: box.height + 2 * tall });
		}
	}
	if (by !== 'line') { return parts; }
	const lines = [];
	for (const part of parts) {
		const last = lines[lines.length - 1];
		if (last && Math.abs(last.y - part.y) < part.height * 0.4) {
			last.text += ` ${part.text}`;
			last.width = part.x + part.width - last.x;
		} else {
			lines.push({ ...part });
		}
	}
	return lines;
}

/** Draws HTML as Chromium lays it out, `scale` texture pixels per CSS pixel. */
async function raster(markup, { width, height, scale, style = '', split, texts }) {
	const host = document.createElement('div');
	host.style.cssText = `position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;z-index:-1;${width ? `width:${width}px;` : 'width:max-content;'}${height ? `height:${height}px;` : ''}${style}`;
	host.innerHTML = markup;
	// The words as the film has them, one by one; those a person reworded are put in their place.
	const strings = [];
	const texter = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
	for (let node; (node = texter.nextNode());) {
		const words = node.data.trim();
		if (!words || node.parentElement.closest('style, script')) { continue; }
		if (strings.length < 40 && !strings.includes(words)) { strings.push(words); }
		if (texts?.[words] !== undefined) { node.data = node.data.replace(words, () => texts[words]); }
	}
	document.body.append(host);
	try {
		await Promise.all([...host.querySelectorAll('img')].map(async image => {
			image.src = await dataUrl(new URL(image.getAttribute('src'), document.baseURI).href);
			await image.decode().catch(() => undefined);
		}));
		const used = familiesIn(host);
		await Promise.all([...document.fonts].filter(face => used.has(face.family.replace(/['"]/g, '').toLowerCase())).map(face => face.load().catch(() => undefined)));
		const bounds = host.getBoundingClientRect();
		const w = Math.max(1, Math.ceil(bounds.width)), h = Math.max(1, Math.ceil(bounds.height));
		const parts = split ? partsOf(host, split, bounds) : [];
		const radius = parseFloat(getComputedStyle(host.firstElementChild ?? host).borderTopLeftRadius) || 0;
		// Where the named parts of a screen are, for what is laid over them and for the camera.
		const spots = Object.fromEntries([...host.querySelectorAll('[id]')].map(item => { const box = item.getBoundingClientRect(); return [item.id, { x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height }]; }));
		const copy1 = host.innerText;
		// The copy of a designed layer, piece by piece, for the design review. Screens in a device or an app window are interface, not copy.
		const prints = [];
		const walker = split ? undefined : document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		for (let node; prints.length < 240 && (node = walker?.nextNode());) {
			const words = node.textContent.trim(), parent = node.parentElement;
			if (!words || !parent || parent.closest('.phone, .browser, .ui, svg, [data-ui]')) { continue; }
			const range = document.createRange();
			range.selectNodeContents(node);
			const box = range.getBoundingClientRect(), look = getComputedStyle(parent);
			if (box.width < 2 || box.height < 2 || parseFloat(look.opacity) < 0.25) { continue; }
			prints.push({ text: words, size: parseFloat(look.fontSize), color: look.color, x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height });
		}
		const copy = host.cloneNode(true);
		copy.style.cssText = `width:${w}px;height:${h}px;${style}`;
		copy.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
		for (const item of copy.querySelectorAll('[style*="url("]')) { item.setAttribute('style', await inlineUrls(item.getAttribute('style'), document.baseURI)); }
		const k = Math.min(scale, 8000 / Math.max(w, h));
		const styles = await pageStyles(used, /[\u0100-\u02ba\u1e00-\u1eff]/.test(host.textContent));
		const [open, close] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(w * k)}" height="${Math.ceil(h * k)}" viewBox="0 0 ${w} ${h}"><foreignObject width="${w}" height="${h}">`, `${new XMLSerializer().serializeToString(copy)}</foreignObject></svg>`].map(encodeURIComponent);
		const image = new Image();
		image.src = `data:image/svg+xml;charset=utf-8,${open}${encodeURIComponent('<style xmlns="http://www.w3.org/1999/xhtml">')}${styles}${encodeURIComponent('</style>')}${close}`;
		await image.decode().catch(() => { throw new Error(`This markup could not be drawn: ${markup.slice(0, 160)}`); });
		const canvas = document.createElement('canvas');
		canvas.width = Math.ceil(w * k);
		canvas.height = Math.ceil(h * k);
		canvas.getContext('2d').drawImage(image, 0, 0);
		return { canvas, width: w, height: h, density: k, parts, radius, spots, copy: copy1, prints, strings };
	} finally {
		host.remove();
	}
}

function textureOf(source, renderer, mipmaps = true) {
	const texture = new THREE.CanvasTexture(source);
	texture.premultiplyAlpha = true;
	texture.generateMipmaps = mipmaps;
	texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
	texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
	return texture;
}

//#endregion

const PLANE = new THREE.PlaneGeometry(1, 1, 48, 1);

/** One thing on the stage. `at({...})` shows it in the current frame; a layer not asked for is not drawn. */
export class Layer {
	constructor(stage, made) {
		this.stage = stage;
		this.on = made.on;
		this.group = new THREE.Group();
		this.group.visible = false;
		this.build(made);
		(this.on ? this.on.group : stage.world).add(this.group);
	}

	/** Makes what is drawn; called again when the layer's words are changed. Layers on this one stay on it. */
	build({ texture, width, height, density = 1, parts = [], shadow, text, size, color, radius = 0, spots = {}, copy = '', prints = [], strings = [] }) {
		for (const { mesh } of this.boxes ?? []) { this.group.remove(mesh); mesh.material.dispose(); }
		if (this.shade) { this.group.remove(this.shade); this.shade.material.dispose(); this.shade = undefined; }
		this.texture?.dispose();
		Object.assign(this, { texture, width, height, density, text, size, color, spots, copy, prints, strings });
		this.boxes = (parts.length ? parts : [{ x: 0, y: 0, width, height }]).map((part, index) => {
			const material = new THREE.ShaderMaterial({
				uniforms: {
					map: { value: texture }, box: { value: new THREE.Vector2(part.width, part.height) }, margin: { value: 0 }, bend: { value: 0 },
					part: { value: new THREE.Vector4(part.x / width, 1 - (part.y + part.height) / height, (part.x + part.width) / width, 1 - part.y / height) },
					smear: { value: new THREE.Vector2() }, crop: { value: new THREE.Vector4(0, 0, 1, 1) }, wipe: { value: new THREE.Vector3(0, 9, 0.001) },
					opacity: { value: 1 }, blur: { value: 0 }, density: { value: density }, sheen: { value: -2 }, dim: { value: 0 }, tint: { value: new THREE.Vector4() },
				},
				vertexShader: LAYER_VERTEX, fragmentShader: LAYER_FRAGMENT, side: THREE.DoubleSide, ...over,
			});
			const mesh = new THREE.Mesh(PLANE, material);
			mesh.frustumCulled = false;
			this.group.add(mesh);
			return { ...part, index, mesh, uniforms: material.uniforms, home: [part.x + part.width / 2 - width / 2, height / 2 - part.y - part.height / 2] };
		});
		if (shadow) {
			const { y = 40, blur = 60, opacity = 0.35, color = '#000', radius: corner = radius } = shadow === true ? {} : shadow;
			this.shadow = { y, blur, opacity };
			this.shade = new THREE.Mesh(PLANE, new THREE.ShaderMaterial({
				uniforms: { box: { value: new THREE.Vector2(width, height) }, margin: { value: blur * 1.6 }, bend: { value: 0 }, sigma: { value: blur / 2 }, radius: { value: corner }, opacity: { value: opacity }, color: { value: new THREE.Vector3(...css(color)) } },
				vertexShader: LAYER_VERTEX, fragmentShader: SHADOW_FRAGMENT, side: THREE.DoubleSide, ...over,
			}));
			this.shade.frustumCulled = false;
			this.group.add(this.shade);
		}
	}

	/** What the film's code asks for, with what a person changed by hand in the player on top. */
	edited(pose) {
		const own = this.stage.edits?.layers?.[this.key];
		if (!own) { return pose; }
		return {
			...pose, x: (pose.x ?? 0) + (own.x ?? 0), y: (pose.y ?? 0) + (own.y ?? 0), scale: (pose.scale ?? 1) * (own.scale ?? 1),
			opacity: own.hide ? 0 : (pose.opacity ?? 1) * (own.opacity ?? 1), ...(own.color ? { tint: own.color, tinted: 1 } : {}),
		};
	}

	/**
	 * Shows the layer in this frame. Pixels from the middle of the frame, y down; angles in degrees.
	 * @param {{ x?: number, y?: number, z?: number, scale?: number, rotate?: number, rotateX?: number, rotateY?: number,
	 *   opacity?: number, blur?: number, smear?: [number, number], bend?: number, sheen?: number, dim?: number, tint?: string, tinted?: number,
	 *   crop?: [number, number, number, number], wipe?: { angle?: number, at: number, soft?: number }, anchor?: [number, number],
	 *   each?: (index: number, count: number, part: object) => object }} pose
	 * `wipe` uncovers the layer from the left (turned by `angle`) as `at` goes 0 to 1. `smear` blurs along a direction. `sheen` 0-1 carries a soft light across, as a panel turning under a lamp shows it. `crop` is [left, top, right, bottom] in 0-1.
	 * `anchor` is the point that sits at x, y: [0, 0] top left, [0.5, 0.5] the middle. `each` moves words or letters.
	 */
	at(asked = {}) {
		const pose = this.edited(asked);
		const { x = 0, y = 0, z = 0, scale = 1, rotate = 0, rotateX = 0, rotateY = 0, opacity = 1, blur = 0, smear = [0, 0], bend = 0, sheen = -2, dim = 0, tint, tinted = tint ? 1 : 0, crop = [0, 0, 1, 1], wipe, anchor = this.on ? [0, 0] : [0.5, 0.5], each } = pose;
		// A layer on another one goes where that one goes, and is gone when it is gone.
		const under = this.on ? this.on.shown?.opacity ?? 0 : 1;
		const order = this.stage.order;
		this.group.visible = opacity > 0.001 && scale > 0.0005;
		this.shown = { opacity: opacity * under, each, tint };
		if (!this.group.visible) { return this; }
		const rad = Math.PI / 180;
		this.group.rotation.set(-rotateX * rad, rotateY * rad, -rotate * rad, 'YXZ');
		this.group.scale.setScalar(scale);
		const shiftX = (0.5 - anchor[0]) * this.width * scale, shiftY = (0.5 - anchor[1]) * this.height * scale;
		this.group.position.set(x + shiftX - (this.on ? this.on.width / 2 : 0), (this.on ? this.on.height / 2 : 0) - (y + shiftY), z);
		const color = tint ? css(tint) : [0, 0, 0];
		if (this.shade) {
			const u = this.shade.material.uniforms;
			u.opacity.value = this.shadow.opacity * opacity * under * (wipe ? 0 : 1);
			u.bend.value = bend;
			this.shade.position.set(0, -this.shadow.y, -1);
			this.shade.renderOrder = order.next++;
		}
		for (const box of this.boxes) {
			const own = each?.(box.index, this.boxes.length, box) ?? {};
			const u = box.uniforms;
			const strong = Math.max(0, blur + (own.blur ?? 0));
			const [sx, sy] = own.smear ?? smear;
			u.opacity.value = clamp(opacity * under * (own.opacity ?? 1));
			u.blur.value = strong;
			u.smear.value.set(sx, -sy);
			u.margin.value = strong + Math.max(Math.abs(sx), Math.abs(sy)) * 0.5 + 1;
			u.bend.value = this.boxes.length === 1 ? bend : 0;
			u.sheen.value = sheen;
			u.dim.value = dim;
			u.crop.value.set(crop[0] <= 0 ? -9 : crop[0], crop[3] >= 1 ? -9 : 1 - crop[3], crop[2] >= 1 ? 9 : crop[2], crop[1] <= 0 ? 9 : 1 - crop[1]);
			const cut = own.wipe ?? wipe;
			const soft = Math.max(cut?.soft ?? 0, 0.001);
			u.wipe.value.set((cut?.angle ?? 0) * -rad, cut ? cut.at * (1 + 2 * soft) - 0.5 - soft : 9, soft);
			u.tint.value.set(...(own.tint ? css(own.tint) : color), own.tint ? 1 : tinted);
			box.mesh.position.set(box.home[0] + (own.x ?? 0), box.home[1] - (own.y ?? 0), own.z ?? 0);
			box.mesh.rotation.set(-(own.rotateX ?? 0) * rad, (own.rotateY ?? 0) * rad, -(own.rotate ?? 0) * rad);
			box.mesh.scale.setScalar(own.scale ?? 1);
			box.mesh.visible = u.opacity.value > 0.001;
			box.mesh.renderOrder = order.next++;
		}
		return this;
	}
}

/** A recording on the stage. `at({ time })` shows that second of it. */
class VideoLayer extends Layer {
	at(pose = {}) {
		const time = clamp(pose.time ?? this.stage.time, 0, Math.max(0, this.video.duration - 0.02));
		if (Math.abs(this.video.currentTime - time) > 0.004) {
			this.stage.waiting.push(new Promise(resolve => {
				this.video.addEventListener('seeked', () => { this.texture.needsUpdate = true; resolve(); }, { once: true });
				this.video.currentTime = time;
			}));
		}
		return super.at(pose);
	}
}

export class Stage {
	/** @param {{ width?: number, height?: number, finish?: object, parent?: HTMLElement }} options `finish`: grain, vignette, bloom, aberration, exposure, contrast, saturation. */
	constructor({ width = 1920, height = 1080, finish = {}, parent = document.body } = {}) {
		this.width = width;
		this.height = height;
		this.finish = { grain: 0.035, vignette: 0.12, bloom: 0, aberration: 0, exposure: 1, contrast: 1, saturation: 1, ...finish };
		this.renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
		this.renderer.setPixelRatio(1);
		this.renderer.autoClear = false;
		this.canvas = this.renderer.domElement;
		this.canvas.style.display = 'block';
		parent.append(this.canvas);
		this.world = new THREE.Scene();
		this.lens = new THREE.PerspectiveCamera(FOV, width / height, 10, 40000);
		this.far = height / 2 / Math.tan(FOV * Math.PI / 360);
		this.order = { next: 0 };
		this.layers = [];
		this.painted = [];
		this.waiting = [];
		this.names = new Map();
		this.edits = pageEdits();
		this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
		this.quad.frustumCulled = false;
		this.flat = new THREE.Scene();
		this.flat.add(this.quad);
		this.eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
		this.finisher = new THREE.ShaderMaterial({
			uniforms: Object.fromEntries(['map', 'size', 'frame', ...Object.keys(this.finish)].map(name => [name, { value: name === 'size' ? new THREE.Vector2() : 0 }])),
			vertexShader: PLAIN_VERTEX, fragmentShader: FINISH_FRAGMENT, depthTest: false, depthWrite: false, toneMapped: false,
		});
		this.showing = new THREE.ShaderMaterial({ uniforms: { map: { value: null }, opacity: { value: 1 } }, vertexShader: PLAIN_VERTEX, fragmentShader: 'uniform sampler2D map; uniform float opacity; varying vec2 vUv; void main() { gl_FragColor = texture2D(map, vUv) * opacity; }', ...over });
		// Falls on what stands behind, never on the screens and words in front: white has to stay white.
		this.dimmer = new THREE.ShaderMaterial({ uniforms: { amount: { value: 0 }, aspect: { value: width / height } }, vertexShader: PLAIN_VERTEX, fragmentShader: 'uniform float amount, aspect; varying vec2 vUv; void main() { gl_FragColor = vec4(0., 0., 0., amount * smoothstep(.25, 1.05, length((vUv - .5) * vec2(aspect, 1.)) * 1.18)); }', ...over });
		if (!document.querySelector(`link[href="${FONTS}"]`)) {
			const link = document.createElement('link');
			link.rel = 'stylesheet';
			link.href = FONTS;
			this.fonts = new Promise(resolve => { link.onload = link.onerror = resolve; });
			document.head.append(link);
		}
		this.resolution(1);
	}

	/** Image pixels per stage pixel: the renderer raises it for large stills and lowers it for quick looks. */
	resolution(scale) {
		if (this.pixels === scale) { return; }
		this.pixels = scale;
		const w = Math.round(this.width * scale), h = Math.round(this.height * scale);
		this.renderer.setSize(w, h, false);
		this.target?.dispose();
		this.target = new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
	}

	//#region Making layers (await them before the film starts)

	/**
	 * A line or paragraph. `split` ('word', 'char' or 'line') lets `each` move its parts.
	 * @param {string} text HTML is allowed: `One <em>word</em>`.
	 */
	async text(text, { size = 96, weight = 500, font = 'Inter Tight', color = '#fff', tracking = -0.035, leading = 1.04, width, align = 'center', split = 'word', style = '', scale = 2 } = {}) {
		const words = markup => markup.replace(/<[^>]+>/g, '').replace(/&#?\w+;/g, match => new DOMParser().parseFromString(match, 'text/html').body.textContent);
		const key = this.keyFor('text', words(text));
		await this.fonts;
		const make = async texts => {
			const made = await raster(text, { width, scale, split, texts, style: `font:${weight} ${size}px/${leading} '${font}', sans-serif;letter-spacing:${tracking}em;color:${color};text-align:${align};padding:${size * 0.18}px ${size * 0.12}px;font-kerning:normal;text-rendering:geometricPrecision;-webkit-font-smoothing:antialiased;${style}` });
			return { ...made, texture: textureOf(made.canvas, this.renderer), text: texts ? made.copy.trim() : words(text), size, color };
		};
		return this.add(new Layer(this, await make(this.edits.layers?.[key]?.texts)), key, make);
	}

	/**
	 * Any HTML at its own size: a card, a window, a whole screen. The page's styles apply. `shadow` as in Layer.
	 * `on` puts it on another layer: `x, y` are then pixels from that layer's top left corner, and it moves with it.
	 * Elements with an id are found again as `layer.spots.<id>` { x, y, width, height }.
	 */
	async html(markup, { width, height, scale = 2, shadow, style = '', words, on } = {}) {
		const key = this.keyFor('html', markup.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/&#?\w+;/g, ' '));
		await this.fonts;
		const make = async texts => {
			const made = await raster(markup, { width, height, scale, style, texts });
			return { ...made, texture: textureOf(made.canvas, this.renderer), shadow, on, ...(words ? { text: words, size: 16 } : {}) };
		};
		return this.add(new Layer(this, await make(this.edits.layers?.[key]?.texts)), key, make);
	}

	/** A pointer, on a screen. Its tip sits at `x, y`; `at({ scale: .88 })` presses it. */
	cursor({ on, size = 26, hand = false } = {}) {
		const shape = hand
			? '<path d="M9.2 2.6c1 0 1.7.7 1.7 1.7v5.1l.3-.1c.9-.2 1.7.2 1.9 1 .9-.3 1.8.1 2.1.9 1-.2 1.9.5 1.9 1.6v2.7c0 3.6-2.2 6-5.7 6-2.4 0-3.9-.9-5.2-2.9l-2.7-4.3c-.5-.8-.3-1.7.4-2.2.7-.4 1.5-.3 2.1.4l1.5 1.7V4.3c0-1 .7-1.7 1.7-1.7z"/>'
			: '<path d="M4.2 2.4l13.6 11.9-6.2.7 3.5 7.4-2.9 1.4-3.5-7.5-4.5 4.3z"/>';
		return this.html(`<svg width="${size}" height="${size * 1.05}" viewBox="0 0 22 25" fill="${hand ? '#fff' : '#0b0b0c'}" stroke="${hand ? '#0b0b0c' : '#fff'}" stroke-width="1.5" stroke-linejoin="round" style="display:block;overflow:visible">${shape}</svg>`, { on, scale: 5, shadow: { y: 1.5, blur: 5, opacity: .2, radius: 8 } });
	}

	/** A picture file, rounded by `radius`. */
	async image(src, { width, height, radius = 0, shadow, scale = 2 } = {}) {
		const key = this.keyFor('image', fileOf(src));
		const picture = new Image();
		picture.src = await dataUrl(new URL(src, document.baseURI).href);
		await picture.decode();
		const w = width ?? (height ? height * picture.naturalWidth / picture.naturalHeight : picture.naturalWidth);
		const h = height ?? w * picture.naturalHeight / picture.naturalWidth;
		const k = Math.min(scale, Math.max(1, picture.naturalWidth / w), 8000 / Math.max(w, h));
		const canvas = document.createElement('canvas');
		canvas.width = Math.round(w * k);
		canvas.height = Math.round(h * k);
		const context = canvas.getContext('2d');
		context.imageSmoothingQuality = 'high';
		context.beginPath();
		context.roundRect(0, 0, canvas.width, canvas.height, radius * k);
		context.clip();
		// Fills the box like object-fit: cover.
		const fill = Math.max(canvas.width / picture.naturalWidth, canvas.height / picture.naturalHeight);
		context.drawImage(picture, (canvas.width - picture.naturalWidth * fill) / 2, (canvas.height - picture.naturalHeight * fill) / 2, picture.naturalWidth * fill, picture.naturalHeight * fill);
		return this.add(new Layer(this, { texture: textureOf(canvas, this.renderer), width: w, height: h, density: k, shadow, radius }), key);
	}

	/** A recording. Show a second of it with `at({ time })`; its sound goes in the score. */
	async video(src, { width, shadow } = {}) {
		const key = this.keyFor('video', fileOf(src));
		const video = document.createElement('video');
		video.muted = true;
		video.playsInline = true;
		video.preload = 'auto';
		video.src = src;
		await new Promise((resolve, reject) => {
			video.addEventListener('loadeddata', resolve, { once: true });
			video.addEventListener('error', () => reject(new Error(`${src} cannot be played here. H.264 in .mp4 works.`)), { once: true });
		});
		const w = width ?? video.videoWidth, h = w * video.videoHeight / video.videoWidth;
		const layer = new VideoLayer(this, { texture: textureOf(video, this.renderer), width: w, height: h, density: video.videoWidth / w, shadow });
		layer.video = video;
		return this.add(layer, key);
	}

	/** A 2D canvas drawn again for every frame: `layer.draw(context => ...)`, then `at()`. */
	drawing(width, height, { scale = 2, on } = {}) {
		const canvas = document.createElement('canvas');
		canvas.width = width * scale;
		canvas.height = height * scale;
		const context = canvas.getContext('2d');
		const layer = new Layer(this, { texture: textureOf(canvas, this.renderer), width, height, density: scale, on });
		layer.draw = paint => {
			context.setTransform(scale, 0, 0, scale, 0, 0);
			context.clearRect(0, 0, width, height);
			paint(context, width, height);
			layer.texture.needsUpdate = true;
			return layer;
		};
		return this.add(layer, this.keyFor('drawing', `${width} x ${height}`));
	}

	/**
	 * A layer's name for hand edits: what it is and says, and which one of those. Asked for before
	 * anything is awaited, so the same film names its layers the same way every time.
	 */
	keyFor(kind, says) {
		const name = `${kind}: ${says.replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled'}`;
		const count = (this.names.get(name) ?? 0) + 1;
		this.names.set(name, count);
		return count === 1 ? name : `${name} #${count}`;
	}

	/** `make` draws the layer again with some of its words changed. */
	add(layer, key = this.keyFor('layer', ''), make) {
		layer.key = key;
		layer.kind = key.slice(0, key.indexOf(':'));
		if (make) { layer.reword = async texts => { const made = await make(texts); layer.build(made); }; }
		this.layers.push(layer);
		return layer;
	}

	//#endregion

	/** Starts frame t: nothing is on the stage and the camera is straight ahead. */
	begin(t) {
		this.time = t;
		this.order.next = 0;
		this.painted.length = 0;
		this.waiting.length = 0;
		for (const layer of this.layers) {
			layer.group.visible = false;
			layer.shown = undefined;
		}
		this.look();
		return this;
	}

	/** The camera in front of the layers. `zoom` 2 is twice as close; angles tilt the whole stage. */
	look({ x = 0, y = 0, zoom = 1, rotate = 0, rotateX = 0, rotateY = 0 } = {}) {
		const rad = Math.PI / 180;
		this.world.rotation.set(-rotateX * rad, rotateY * rad, -rotate * rad, 'YXZ');
		this.lens.position.set(x, -y, this.far / zoom);
		this.lens.updateMatrixWorld();
		return this;
	}

	/** Paints a Surface, or the picture of a 3D view, over the whole frame. Later ones cover earlier ones. */
	paint(source, options = {}) {
		// A view is as large as the stage it is shown on.
		if (!(source instanceof Surface) && !source.ownSize) { source.width = this.width; source.height = this.height; }
		this.painted.push([source, options]);
		return this;
	}

	/** Ends the frame and draws it. Return this from `seek`. */
	draw(finish = {}) {
		for (const [source] of this.painted) {
			if (source.tracing) { this.waiting.push((async () => { source.prepare(this.renderer); source.resize(Math.round(source.width * this.pixels), Math.round(source.height * this.pixels)); await source.tracing.prepare(this.renderer, source); })()); }
		}
		// Kept as well as returned: a `seek` that forgets to return it is still waited for.
		this.drawn = this.waiting.length ? Promise.all(this.waiting).then(() => this.compose(finish)) : undefined;
		return this.drawn ?? this.compose(finish);
	}

	compose(finish) {
		const { renderer } = this;
		const views = this.painted.map(([source, options]) => source instanceof Surface ? undefined : source.render(renderer, this.time, this.pixels, options));
		renderer.setRenderTarget(this.target);
		renderer.setClearColor(0x000000, 1);
		renderer.clear();
		this.painted.forEach(([source, options], i) => {
			if (views[i]) {
				this.showing.uniforms.map.value = views[i];
				this.showing.uniforms.opacity.value = options.opacity ?? 1;
				this.quad.material = this.showing;
			} else {
				source.uniforms.size.value.set(this.target.width, this.target.height);
				source.set(options, this.time);
				this.quad.material = source.material;
			}
			// A surface can fill only a part of the frame (a picture on a page): `box` is [left, top, right, bottom], 0-1.
			const box = !views[i] && Array.isArray(options.box) ? options.box : undefined;
			if (box) {
				const { width, height } = this.target, [left, top, right, bottom] = box;
				this.target.viewport.set(Math.round(left * width), Math.round((1 - bottom) * height), Math.round((right - left) * width), Math.round((bottom - top) * height));
				this.target.scissor.copy(this.target.viewport);
				this.target.scissorTest = true;
				source.uniforms.size.value.set(this.target.viewport.z, this.target.viewport.w);
				renderer.setRenderTarget(this.target);
			}
			renderer.render(this.flat, this.eye);
			if (box) {
				this.target.viewport.set(0, 0, this.target.width, this.target.height);
				this.target.scissor.copy(this.target.viewport);
				this.target.scissorTest = false;
				renderer.setRenderTarget(this.target);
			}
		});
		const { vignette, ...rest } = { ...this.finish, ...finish, ...this.edits.look };
		if (vignette) {
			this.dimmer.uniforms.amount.value = vignette;
			this.quad.material = this.dimmer;
			renderer.render(this.flat, this.eye);
		}
		renderer.render(this.world, this.lens);
		renderer.setRenderTarget(null);
		const u = this.finisher.uniforms;
		Object.entries(rest).forEach(([name, value]) => { if (u[name]) { u[name].value = value; } });
		u.map.value = this.target.texture;
		u.size.value.set(this.target.width, this.target.height);
		u.frame.value = Math.round(this.time * 24);
		this.quad.material = this.finisher;
		renderer.render(this.flat, this.eye);
	}

	/** The corners of a layer in this frame, in stage pixels: top left, top right, bottom right, bottom left. */
	cornersOf(layer) {
		const w = layer.width / 2, h = layer.height / 2;
		return [[-w, h], [w, h], [w, -h], [-w, -h]].map(([x, y]) => {
			const p = new THREE.Vector3(x, y, 0).applyMatrix4(layer.group.matrixWorld).project(this.lens);
			return [(p.x + 1) / 2 * this.width, (1 - p.y) / 2 * this.height];
		});
	}

	/** How large one pixel of a layer is drawn, in stage pixels. */
	scaleOf(layer) {
		const [[ax, ay], [bx, by]] = this.cornersOf(layer);
		return Math.max(0.01, Math.hypot(bx - ax, by - ay) / layer.width);
	}

	/** The layers seen at a point of this frame, the one a person most likely means first. */
	hit(x, y) {
		this.world.updateMatrixWorld(true);
		const found = [];
		for (const layer of this.layers) {
			if (!layer.group.visible || (layer.shown?.opacity ?? 0) < 0.04) { continue; }
			const c = this.cornersOf(layer);
			const inside = c.every(([ax, ay], i) => { const [bx, by] = c[(i + 1) % 4]; return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= -1e-6; }) || c.every(([ax, ay], i) => { const [bx, by] = c[(i + 1) % 4]; return (bx - ax) * (y - ay) - (by - ay) * (x - ax) <= 1e-6; });
			if (!inside) { continue; }
			const area = Math.abs(c.reduce((sum, [ax, ay], i) => { const [bx, by] = c[(i + 1) % 4]; return sum + ax * by - bx * ay; }, 0)) / 2;
			// A see-through overlay as large as the frame is meant only where it has something drawn.
			if (area > this.width * this.height * 0.45 && layer.texture.image?.getContext) {
				const canvas = layer.texture.image, u = (x - c[0][0]) / (c[1][0] - c[0][0] || 1), v = (y - c[0][1]) / (c[3][1] - c[0][1] || 1);
				if (canvas.getContext('2d').getImageData(Math.round(clamp(u) * (canvas.width - 1)), Math.round(clamp(v) * (canvas.height - 1)), 1, 1).data[3] < 12) { continue; }
			}
			found.push({ layer, area, order: Math.max(...layer.boxes.map(box => box.mesh.renderOrder)) });
		}
		return found.sort((a, b) => a.area / b.area < 0.6 ? -1 : b.area / a.area < 0.6 ? 1 : b.order - a.order).map(({ layer }) => layer);
	}

	/** The words on screen now and where, for Volt's reading checks. */
	words() {
		this.world.updateMatrixWorld(true);
		const found = [];
		const seen = (layer, x0, y0, x1, y1) => {
			const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([px, py]) => {
				const p = new THREE.Vector3(px - layer.width / 2, layer.height / 2 - py, 0).applyMatrix4(layer.group.matrixWorld).project(this.lens);
				return [(p.x + 1) / 2 * this.width, (1 - p.y) / 2 * this.height];
			});
			const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
			return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), k: Math.hypot(corners[3][0] - corners[0][0], corners[3][1] - corners[0][1]) / Math.max(1, y1 - y0) };
		};
		for (const [index, layer] of this.layers.entries()) {
			if (!layer.text && layer.prints?.length && layer.group.visible && layer.shown.opacity >= 0.5) {
				for (const print of layer.prints) {
					const box = seen(layer, print.x, print.y, print.x + print.width, print.y + print.height);
					found.push({ text: print.text, color: print.color, x: box.x, y: box.y, width: box.width, height: box.height, size: print.size * box.k, laid: true, layer: index });
				}
				continue;
			}
			if (!layer.text || !layer.group.visible || layer.shown.opacity < 0.5) { continue; }
			const lit = layer.boxes.filter(box => box.uniforms.opacity.value > 0.5 && box.uniforms.blur.value < layer.size * 0.12);
			if (lit.length < layer.boxes.length * 0.6) { continue; }
			const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([cx, cy]) => {
				const p = new THREE.Vector3(cx * (layer.width / 2 - layer.size * 0.12), cy * (layer.height / 2 - layer.size * 0.18), 0).applyMatrix4(layer.group.matrixWorld).project(this.lens);
				return [(p.x + 1) / 2 * this.width, (1 - p.y) / 2 * this.height];
			});
			const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
			const x = Math.min(...xs), y = Math.min(...ys);
			const height = Math.max(...ys) - y;
			found.push({ text: layer.text, color: layer.shown.tint ?? layer.color, x, y, width: Math.max(...xs) - x, height, size: layer.size * Math.hypot(corners[3][0] - corners[0][0], corners[3][1] - corners[0][1]) / Math.max(1, layer.height - layer.size * 0.36) });
		}
		return found;
	}
}

//#region Ready moves for type

const stagger = (index, count, from) => from === 'end' ? count - 1 - index : from === 'middle' ? Math.abs(index - (count - 1) / 2) : index;

/**
 * An `each` that brings words in at `at` and, with `out`, takes them away again.
 * @param {number} t @param {{ at: number, out?: number, each?: number, dur?: number, outDur?: number, y?: number, x?: number, blur?: number, scale?: number, rotateX?: number, rotate?: number, from?: 'start' | 'end' | 'middle', curve?: (x: number) => number }} move
 */
export function reveal(t, { at, out, each = 0.055, dur = 0.7, outDur = 0.32, y = 0.5, x = 0, blur = 0.16, scale = 1, rotateX = 0, rotate = 0, from = 'start', curve = ease.glide }) {
	return (index, count, part) => {
		const tall = part.height;
		const k = curve(span(t, at + stagger(index, count, from) * each, at + stagger(index, count, from) * each + dur));
		const gone = out === undefined ? 0 : ease.in(span(t, out + index * each * 0.35, out + index * each * 0.35 + outDur));
		return {
			opacity: clamp(k * 1.6) * (1 - gone),
			x: x * tall * (1 - k),
			y: y * tall * (1 - k) - y * tall * 0.7 * gone,
			blur: blur * tall * (1 - k) + blur * tall * gone,
			scale: scale + (1 - scale) * k,
			rotateX: rotateX * (1 - k),
			rotate: rotate * (1 - k),
		};
	};
}

//#endregion
