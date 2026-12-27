/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Any 3D thing as a pen engraving on white paper: lines that follow its surface and swell in the dark,
// crossed where it is darker still, with a drawn outline. Named parts can be an accent-coloured wire
// drawing instead. `view.engraving = new Engraving({ accent: [mesh], color: '#4a4af0' })`.

import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

export class Engraving {
	/**
	 * @param {{ ink?: string, color?: string, accent?: THREE.Object3D[], line?: number, dark?: number, outline?: number, cross?: number, fade?: number, light?: number[] }} options
	 * `line`: pixels between strokes. `dark` 0.5-1.6: how much ink. `outline`: how strong edges are drawn.
	 * `cross` 0-1: how early shading is crossed. `fade` 0-1: the drawing runs out toward the bottom.
	 */
	constructor({ ink = '#14151a', color = '#4a4af0', accent = [], line = 5.2, dark = 1, outline = 0.6, cross = 0.5, fade = 0, light = [-0.5, 0.85, 0.6] } = {}) {
		Object.assign(this, { ink, color, accent, line, dark, outline, cross, fade, light });
	}

	render(renderer, view) {
		const [w, h] = view.size, { scene, camera } = view;
		if (!this.shape) {
			const target = () => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
			this.shape = target();
			this.shape.depthTexture = new THREE.DepthTexture(w, h, THREE.FloatType);
			this.tone = target();
			this.out = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
			this.normals = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
			this.marked = new THREE.MeshBasicMaterial({ color: '#000' });
			this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
				uniforms: { shape: { value: null }, depth: { value: null }, tone: { value: null }, size: { value: new THREE.Vector2() }, unproject: { value: new THREE.Matrix4() }, eye: { value: new THREE.Vector3() }, world: { value: new THREE.Matrix3() }, ink: { value: new THREE.Vector3() }, line: { value: 5 }, dark: { value: 1 }, outline: { value: 1 }, cross1: { value: 0.5 }, fade: { value: 0 }, toLight: { value: new THREE.Vector3() } },
				vertexShader: VERTEX,
				fragmentShader: /* glsl */`
					uniform sampler2D shape, depth, tone; uniform vec2 size; uniform mat4 unproject; uniform mat3 world; uniform vec3 eye, ink, toLight; uniform float line, dark, outline, cross1, fade; varying vec2 vUv;
					float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
					float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
					vec3 place(vec2 at) { vec4 p = unproject * vec4(at * 2. - 1., texture2D(depth, at).r * 2. - 1., 1.); return p.xyz / p.w; }
					// Strokes along a measure of the surface, kept the same distance apart on paper however far away it is.
					float strokes(float m, float grow, float weight) {
						float per = max(length(vec2(dFdx(m), dFdy(m))), 1e-6) * line, level = log2(per), low = floor(level), k = smoothstep(.15, .85, level - low);
						float a = abs(fract(m / exp2(low) + .5) - .5) * exp2(low) / per * line, b = abs(fract(m / exp2(low + 1.) + .5) - .5) * exp2(low + 1.) / per * line;
						float wide = weight * line * .5;
						float fine = 1. - smoothstep(wide * (1. - k) - .5, wide * (1. - k) + .55, a), coarse = 1. - smoothstep(wide * (1. + k * .25) - .5, wide * (1. + k * .25) + .55, b);
						return max(fine * step(.02, weight * (1. - k)), coarse) * step(.015, weight);
					}
					void main() {
						vec2 px = 1. / size; vec4 here = texture2D(shape, vUv); float z = texture2D(depth, vUv).r;
						vec3 p = place(vUv), n = normalize(world * (here.xyz * 2. - 1.));
						float far = distance(p, eye), solid = step(z, .99999) * step(.5, here.a);
						vec3 lit = texture2D(tone, vUv).rgb; float shade = dot(lit, vec3(.3, .59, .11));
						float form = clamp(dot(n, toLight) * .5 + .5, 0., 1.);
						// Ink from light and local colour together: white things stay paper, dark ones fill.
						float ink1 = clamp((1. - pow(clamp(shade * 1.25, 0., 1.), .5)) * .85 + (1. - form) * .42 - .16, 0., 1.) * dark;
						ink1 *= .86 + .28 * n2(vUv * size * .03);
						vec3 axis = abs(n.y) > .82 ? vec3(.78, 0., .62) : vec3(0., 1., 0.), other = abs(n.y) > .82 ? vec3(-.62, 0., .78) : normalize(vec3(n.z, 0., -n.x) + 1e-4);
						float wob = (n2(vUv * size * .045) - .5) * far * .0016;
						float a = strokes(dot(p, axis) + wob, far, clamp(ink1 * 1.02, 0., .94));
						float b = strokes(dot(p, normalize(other * .8 + axis * .35)) + wob, far, clamp((ink1 - (.72 - .45 * cross1)) * 1.7, 0., .8));
						float deep = smoothstep(.93, 1.12, ink1);
						float drawn = max(max(a, b), deep);
						// The outline: where the surface breaks off or turns.
						float edge = 0., turn = 0.;
						for (int i = 0; i < 8; i++) { float w1 = float(i) * .785; vec2 q = vUv + vec2(cos(w1), sin(w1)) * px * (1.15 + .5 * outline); vec3 there = place(q); float gone = texture2D(depth, q).r; vec4 s = texture2D(shape, q); edge = max(edge, step(.012, (abs(dot(there - p, n)) - .002 * far) / far) * step(.5, s.a + here.a)); edge = max(edge, abs(step(.5, s.a) - step(.5, here.a))); turn = max(turn, 1. - dot(normalize(s.xyz * 2. - 1.), normalize(here.xyz * 2. - 1.))); }
						float contour = max(edge, smoothstep(.12, .42, turn) * .9 * solid) * outline;
						drawn = max(drawn * solid, clamp(contour, 0., 1.));
						drawn *= 1. - fade * smoothstep(.34, .02, vUv.y);
						gl_FragColor = vec4(ink * drawn, drawn);
					}`,
				depthTest: false, depthWrite: false, transparent: true, blending: THREE.NoBlending,
			}));
		}
		for (const target of [this.shape, this.tone, this.out]) { target.setSize(w, h); }
		const before = renderer.getRenderTarget(), { background, overrideMaterial } = scene, clear = renderer.autoClear;
		renderer.autoClear = true;
		scene.background = null;
		renderer.setClearColor(0x000000, 0);
		const hide = this.accent.filter(item => item.visible);
		for (const item of hide) { item.visible = false; }
		scene.overrideMaterial = this.normals;
		renderer.setRenderTarget(this.shape);
		renderer.render(scene, camera);
		scene.overrideMaterial = overrideMaterial;
		renderer.setRenderTarget(this.tone);
		renderer.render(scene, camera);
		const u = this.quad.material.uniforms, c = new THREE.Color().setStyle(this.ink, THREE.LinearSRGBColorSpace);
		u.shape.value = this.shape.texture;
		u.depth.value = this.shape.depthTexture;
		u.tone.value = this.tone.texture;
		u.size.value.set(w, h);
		u.unproject.value.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
		u.world.value.setFromMatrix4(camera.matrixWorld);
		u.eye.value.copy(camera.position);
		u.ink.value.set(c.r, c.g, c.b);
		// The same number of strokes across the picture, however large it is made.
		u.line.value = this.line * w / view.width;
		for (const name of ['dark', 'outline', 'fade']) { u[name].value = this[name]; }
		u.cross1.value = this.cross;
		u.toLight.value.set(...this.light).normalize();
		renderer.setRenderTarget(this.out);
		renderer.clear();
		this.quad.render(renderer);
		for (const item of hide) { item.visible = true; }
		if (hide.length) {
			// Accent parts as a technical drawing: their edges only, over the engraving.
			this.wires ??= new THREE.Scene();
			this.wires.clear();
			const flat = new THREE.Color().setStyle(this.color, THREE.LinearSRGBColorSpace);
			for (const item of this.accent) {
				item.updateWorldMatrix(true, true);
				item.traverse(part => {
					if (!part.isMesh) { return; }
					part.userData.edges ??= new THREE.EdgesGeometry(part.geometry, 24);
					const lines = new THREE.LineSegments(part.userData.edges, new THREE.LineBasicMaterial({ color: flat, toneMapped: false }));
					lines.matrixAutoUpdate = false;
					lines.matrix.copy(part.matrixWorld);
					this.wires.add(lines);
				});
			}
			renderer.autoClear = false;
			renderer.render(this.wires, camera);
		}
		scene.background = background;
		renderer.autoClear = clear;
		renderer.setRenderTarget(before);
		return this.out.texture;
	}
}
