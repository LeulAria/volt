/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A 3D view with a photographer's camera and a finished picture: soft contact shading, focus, bloom,
// film tone and grade. `Studio` (volt/studio.js) and `World` (volt/world.js) build on it.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';

/** Vertical angle of view of a full-frame lens, in degrees: 24 wide, 35 street, 50 normal, 85 portrait, 135 long. */
export const lens = mm => 2 * Math.atan(12 / mm) * 180 / Math.PI;

const GRADE = {
	uniforms: {
		tDiffuse: { value: null }, exposure: { value: 1 }, contrast: { value: 1.05 }, saturation: { value: 1.04 }, warmth: { value: 0 }, lift: { value: 0 },
		vignette: { value: 0.22 }, grain: { value: 0.03 }, frame: { value: 0 }, aspect: { value: 1.78 }, sharpen: { value: 0.22 }, halo: { value: 0 }, texel: { value: new THREE.Vector2() },
	},
	vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
	fragmentShader: /* glsl */`
		uniform sampler2D tDiffuse; uniform float exposure, contrast, saturation, warmth, lift, vignette, grain, frame, aspect, sharpen, halo; uniform vec2 texel; varying vec2 vUv;
		// AgX: bright colours go pale the way film does, instead of clipping to neon.
		vec3 agx(vec3 v) {
			v = mat3(.842479062253094, .0423282422610123, .0423756549057051, .0784335999999992, .878468636469772, .0784336, .0792237451477643, .0791661274605434, .879142973793104) * v;
			v = clamp((log2(max(v, 1e-10)) + 12.47393) / 16.5, 0., 1.);
			vec3 x2 = v * v, x4 = x2 * x2;
			return 15.5 * x4 * x2 - 40.14 * x4 * v + 31.96 * x4 - 6.868 * x2 * v + .4298 * x2 + .1191 * v - .00232;
		}
		vec3 display(vec3 v) { return max(mat3(1.19687900512017, -.0528968517574562, -.0529716355144438, -.0980208811401368, 1.15190312990417, -.0980434501171241, -.0990297440797205, -.0989611768448433, 1.15107367264116) * v, 0.); }
		float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
		void main() {
			vec3 c = max(texture2D(tDiffuse, vUv).rgb, 0.);
			if (sharpen > 0.) {
				vec3 around = texture2D(tDiffuse, vUv + vec2(texel.x, 0.)).rgb + texture2D(tDiffuse, vUv - vec2(texel.x, 0.)).rgb + texture2D(tDiffuse, vUv + vec2(0., texel.y)).rgb + texture2D(tDiffuse, vUv - vec2(0., texel.y)).rgb;
				c = max(c + clamp(c - around * .25, -c * .5, c * .5 + .02) * sharpen, 0.);
			}
			if (halo > 0.) { vec3 g = vec3(0.); for (float l = 3.; l < 9.; l++) { g += min(textureLod(tDiffuse, vUv, l).rgb, 30.) * (.28 - .022 * l); } c += g * halo * .16; }
			c *= exposure * 1.75 * vec3(1. + warmth * .12, 1., 1. - warmth * .14);
			c = agx(c);
			c = pow(max(c, 0.), vec3(contrast * 1.24)) * 1.06; c = clamp(c, 0., 1.); c = mix(c, c * c * (3. - 2. * c), .42) + lift;
			float l = dot(c, vec3(.2126, .7152, .0722));
			c = display(l + (c - l) * saturation * 1.1);
			c *= 1. - vignette * smoothstep(.3, 1.1, length((vUv - .5) * vec2(aspect, 1.)) * 1.15);
			float n = hash(gl_FragCoord.xy + frame * 37.7) + hash(gl_FragCoord.xy * 1.7 + frame * 11.3) - 1.;
			c += n * (grain * (.3 + .7 * (1. - abs(l * 2. - 1.))) + .003);
			gl_FragColor = vec4(c, 1.);
		}`,
};

export class View {
	/**
	 * @param {{ width?: number, height?: number, mm?: number, near?: number, far?: number, grade?: object, bloom?: number, ao?: number | false, focus?: boolean, renderer?: THREE.WebGLRenderer, parent?: HTMLElement }} options
	 * `ao`: reach of the contact shading in world units (false for none). `focus`: depth of field, set with `focusOn`.
	 */
	constructor({ width = 1920, height = 1080, mm = 50, near = 0.05, far = 200, grade = {}, bloom = 0.18, ao = 0.35, focus = false } = {}) {
		this.isView = true;
		this.width = width;
		this.height = height;
		this.scene = new THREE.Scene();
		this.camera = new THREE.PerspectiveCamera(lens(mm), width / height, near, far);
		this.options = { bloom, ao, focus };
		this.grade = { exposure: 1, ...grade };
		this.waiting = [];
	}

	/** The renderer and the picture chain, made once the view is first drawn (on a Stage, or on its own canvas). */
	prepare(renderer) {
		if (this.renderer === renderer) { return; }
		this.renderer = renderer;
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFSoftShadowMap;
		renderer.toneMapping = THREE.NoToneMapping;
		const target = new THREE.WebGLRenderTarget(this.width, this.height, { type: THREE.HalfFloatType, samples: 4 });
		const chain = this.chain = new EffectComposer(renderer, target);
		chain.renderToScreen = false;
		chain.setPixelRatio(1);
		chain.addPass(new RenderPass(this.scene, this.camera));
		if (this.options.ao) {
			this.shade = new GTAOPass(this.scene, this.camera, this.width, this.height);
			this.shade.updateGtaoMaterial({ radius: this.options.ao, distanceExponent: 1.4, thickness: this.options.ao * 1.5, scale: 1.15, samples: 16 });
			this.shade.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
			chain.addPass(this.shade);
		}
		if (this.options.focus) {
			this.bokeh = new BokehPass(this.scene, this.camera, { focus: 4, aperture: 0.002, maxblur: 0.012 });
			chain.addPass(this.bokeh);
		}
		if (this.options.bloom) {
			this.bloom = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), this.options.bloom, 0.7, 0.92);
			chain.addPass(this.bloom);
		}
		this.finish = new ShaderPass(GRADE);
		chain.addPass(this.finish);
		for (const ready of this.waiting) { ready(renderer); }
		this.waiting.length = 0;
	}

	/** Runs once there is a renderer (environment maps need one). */
	whenDrawn(work) {
		if (this.renderer) { work(this.renderer); } else { this.waiting.push(work); }
	}

	/** Lights the view with a photographed place. `seen` shows it behind; `turn` in degrees moves the light round. */
	useLight(texture, { strength = 1, turn = 0, seen = false, blur = 0 } = {}) {
		this.photographed = texture;
		this.scene.environment = texture;
		this.scene.environmentIntensity = this.traceRoom = strength;
		this.scene.environmentRotation.y = this.scene.backgroundRotation.y = turn * Math.PI / 180;
		if (seen) { this.scene.background = texture; this.scene.backgroundBlurriness = blur; this.scene.backgroundIntensity = strength; }
		this.lightRoom = undefined;
		return this;
	}

	/** Takes the camera's shape from the picture's. */
	fit() {
		this.camera.aspect = this.width / this.height;
		this.camera.updateProjectionMatrix();
		return this;
	}

	/** Points the camera. `mm` changes the lens, `roll` tilts it, in degrees. */
	shoot(from, to, { mm, roll = 0 } = {}) {
		this.camera.position.set(...from);
		this.camera.up.set(0, 1, 0);
		this.camera.lookAt(...to);
		this.camera.rotateZ(roll * Math.PI / 180);
		if (mm) { this.camera.fov = lens(mm); }
		this.camera.updateProjectionMatrix();
		this.camera.updateMatrixWorld();
		return this;
	}

	/** Puts a point in focus. `blur` 0-1 is how far the lens is open. */
	focusOn(point, blur = 0.4) {
		if (this.bokeh) {
			const depth = this.camera.position.distanceTo(new THREE.Vector3(...point));
			this.bokeh.uniforms.focus.value = depth;
			this.bokeh.uniforms.aperture.value = blur * 0.012 / Math.max(1, depth);
			this.bokeh.uniforms.maxblur.value = 0.006 + blur * 0.014;
		}
		return this;
	}

	resize(width, height) {
		if (this.chain && (this.size?.[0] !== width || this.size?.[1] !== height)) {
			this.size = [width, height];
			this.chain.setSize(width, height);
			this.camera.aspect = width / height;
			this.camera.updateProjectionMatrix();
		}
	}

	/** Called by Stage.paint: draws the view and returns its picture. */
	render(renderer, t = 0, pixels = 1) {
		this.prepare(renderer);
		this.resize(Math.round(this.width * pixels), Math.round(this.height * pixels));
		if (this.engraving) { return this.engraving.render(renderer, this); }
		if (this.tracing) { return this.finishTraced(renderer, t, this.tracing.render(renderer, this)); }
		this.before?.(renderer, t);
		const u = this.finish.uniforms;
		for (const [name, value] of Object.entries(this.grade)) { if (u[name]) { u[name].value = value; } }
		u.frame.value = Math.round(t * 24);
		u.aspect.value = this.width / this.height;
		u.texel.value.set(1 / this.size[0], 1 / this.size[1]);
		const clear = renderer.autoClear;
		renderer.autoClear = true;
		this.chain.render(0);
		renderer.autoClear = clear;
		return this.chain.readBuffer.texture;
	}

	/** The grade over a finished picture in linear light. */
	finishTraced(renderer, t, texture) {
		const halo = this.finish.uniforms.halo;
		halo.value = texture.generateMipmaps ? this.options.bloom * 3 : 0;
		this.graded ??= new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
		this.graded.setSize(...this.size);
		const u = this.finish.uniforms;
		for (const [name, value] of Object.entries(this.grade)) { if (u[name]) { u[name].value = value; } }
		u.frame.value = Math.round(t * 24);
		u.aspect.value = this.width / this.height;
		u.texel.value.set(1 / this.size[0], 1 / this.size[1]);
		this.finish.renderToScreen = false;
		this.finish.render(renderer, this.graded, { texture });
		halo.value = 0;
		return this.graded.texture;
	}

	/** A canvas of its own, for a scene or game without a Stage: `view.show()`, then `view.present(t)` each frame. */
	show(parent = document.body) {
		this.own = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
		this.canvas = this.own.domElement;
		Object.assign(this.canvas.style, { display: 'block', width: '100%', height: '100%' });
		parent.append(this.canvas);
		this.prepare(this.own);
		this.chain.renderToScreen = true;
		const fit = () => {
			const box = parent === document.body ? { width: innerWidth, height: innerHeight } : parent.getBoundingClientRect();
			const sharp = Math.min(devicePixelRatio, 1.5) * (this.sharpness ?? 1);
			this.width = box.width;
			this.height = box.height;
			this.own.setSize(box.width * sharp, box.height * sharp, false);
			this.resize(Math.round(box.width * sharp), Math.round(box.height * sharp));
		};
		fit();
		addEventListener('resize', fit);
		window.__info = () => ({ drawCalls: this.calls, triangles: this.triangles, textures: this.own.info.memory.textures, geometries: this.own.info.memory.geometries });
		this.own.info.autoReset = false;
		return this;
	}

	present(t = 0) {
		this.own.info.reset();
		this.before?.(this.own, t);
		const u = this.finish.uniforms;
		for (const [name, value] of Object.entries(this.grade)) { if (u[name]) { u[name].value = value; } }
		u.frame.value = Math.round(t * 24);
		u.aspect.value = this.width / this.height;
		u.texel.value.set(1 / this.size[0], 1 / this.size[1]);
		this.chain.render(0);
		this.calls = this.own.info.render.calls;
		this.triangles = this.own.info.render.triangles;
	}
}
