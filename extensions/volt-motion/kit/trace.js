/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Light as it is: every ray bounces, glass bends and colours it, lamps light the table and the wall,
// shadows are as soft as their light is large. Slow, so there are two ways to use it. A `Shot` traces each
// light once from a fixed camera and lets the film dim, colour and mix them over time, which costs nothing
// per frame. `view.tracing = new Traced({ samples: 160 })` traces every frame, for a camera that moves.

import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { DenoiseMaterial, WebGLPathTracer } from 'volt/pathtracer.js';
import { lens } from 'volt/view.js';

/** A contact sheet shows the light and the shapes; the grain of a quick trace is gone in the film. */
const QUICK = 0.3;

export class Traced {
	/**
	 * @param {{ samples?: number, bounces?: number, smooth?: number, still?: boolean }} options
	 * `samples` per frame: 60 for a look, 160 for film, 600 for a still. `bounces`: 5 is a room, 8 with glass.
	 * `smooth` 0-1 takes out what noise is left. `still`: nothing but the camera moves, so the scene is read once.
	 */
	constructor({ samples = 160, bounces = 6, smooth = 0.5, still = false } = {}) {
		Object.assign(this, { samples, bounces, smooth, still });
	}

	/** Traces the frame and keeps it for `render`. Waits for the GPU between portions: a film may take hours, the window next to it must not. */
	async prepare(renderer, view) {
		if (!this.tracer) {
			this.tracer = new WebGLPathTracer(renderer);
			this.tracer.renderToCanvas = false;
			this.tracer.rasterizeScene = false;
			this.tracer.dynamicLowRes = false;
			this.tracer.synchronizeRenderSize = false;
			this.tracer.renderDelay = 0;
			this.tracer.minSamples = 0;
			this.tracer.fadeDuration = 0;
			this.tracer.filterGlossyFactor = 0.35;
			this.tracer.tiles.set(1, 1);
			this.tracer.textureSize.set(2048, 2048);
			this.quad = new FullScreenQuad(new DenoiseMaterial());
			this.clean = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
		}
		const { tracer } = this;
		tracer.bounces = this.bounces;
		tracer.transmissiveBounces = this.bounces + 6;
		const [w, h] = view.size;
		tracer._pathTracer.setSize(w, h);
		// The tracer takes real lights and an environment picture, not the stand-ins that drawing uses.
		const hidden = [];
		view.scene.traverse(item => { if ((item.isDirectionalLight && view.softboxes) || item.userData.drawnOnly) { if (item.visible) { hidden.push(item); item.visible = false; } } });
		// The tracer draws an instanced mesh once, at its origin: it gets the copies as one real mesh.
		const spread = [];
		view.scene.traverseVisible(item => { if (item.isInstancedMesh) { spread.push(item); } });
		for (const item of spread) {
			const whole = new THREE.Mesh(together(item), item.material);
			whole.applyMatrix4(item.matrix);
			item.parent.add(whole);
			item.visible = false;
			item.userData.whole = whole;
		}
		// Lacquer comes out black in the tracer: the surface itself gets that much smoother instead.
		const coated = [];
		view.scene.traverse(item => {
			for (const m of [item.material ?? []].flat()) {
				if (m.clearcoat > 0) {
					coated.push([m, m.clearcoat, m.roughness]);
					m.roughness += (Math.max(0.06, m.clearcoatRoughness) - m.roughness) * m.clearcoat * 0.6;
					m.clearcoat = 0;
				}
			}
		});
		const { environment, environmentIntensity } = view.scene;
		if (view.lightRoom) {
			view.scene.environment = view.lightRoom(renderer);
			view.scene.environmentIntensity = view.traceRoom ?? 1;
		}
		if (this.still && this.read) { tracer.setCamera(view.camera); } else { tracer.setScene(view.scene, view.camera); this.read = true; }
		for (const item of spread) { item.userData.whole.removeFromParent(); item.userData.whole.geometry.dispose(); delete item.userData.whole; item.visible = true; }
		for (const [m, clearcoat, roughness] of coated) { Object.assign(m, { clearcoat, roughness }); }
		const samples = Math.max(4, Math.round(this.samples * (window.__volt?.quick ? QUICK : 1)));
		// Sampled directly: the tracer's own loop waits for wall time and compiles behind the scenes, and a film's
		// frame has to be whole when it is asked for.
		const inner = tracer._pathTracer;
		inner.alpha = false;
		inner.stableNoise = true;
		inner.reset();
		const gl = renderer.getContext();
		const wait = window.__volt?.real.timeout ?? setTimeout;
		let portion = 1;
		for (let i = 0; i < samples;) {
			const started = (window.__volt?.real.now ?? (() => performance.now()))();
			for (let n = 0; n < portion && i < samples; n++, i++) {
				inner.material.onBeforeRender();
				inner._compilePromise = null;
				inner.update();
			}
			const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
			gl.flush();
			while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) { await new Promise(resolve => wait(resolve, 1)); }
			gl.deleteSync(fence);
			const took = (window.__volt?.real.now ?? (() => performance.now()))() - started;
			// About a tenth of a second at a time.
			portion = Math.max(1, Math.min(24, Math.round(portion * Math.min(2, 90 / Math.max(1, took)))));
			if (window.__volt?.cancelled) { throw new Error('Cancelled.'); }
			// Alive, and how far: a traced light takes minutes and the one waiting for it should see it move.
			if (window.__volt) { window.__volt.alive = (window.__volt.alive ?? 0) + 1; window.__volt.tracing = { done: i, total: samples }; }
		}
		if (window.__volt) { window.__volt.tracing = undefined; }
		view.scene.environment = environment;
		view.scene.environmentIntensity = environmentIntensity;
		for (const item of hidden) { item.visible = true; }

		this.clean.setSize(w, h);
		const { material } = this.quad;
		const strong = Math.min(1, this.smooth * Math.sqrt(160 / samples));
		material.sigma = 1.2 + strong * 3.4;
		material.kSigma = 1;
		material.threshold = 0.02 + strong * 0.05;
		material.map = tracer.target.texture;
		material.toneMapped = false;
		const target = renderer.getRenderTarget();
		renderer.setRenderTarget(this.clean);
		this.quad.render(renderer);
		renderer.setRenderTarget(target);
	}

	render() { return this.clean.texture; }
}

/** The copies of an instanced mesh as one geometry. */
function together(item) {
	const one = item.geometry.index ? item.geometry.toNonIndexed() : item.geometry, { position, normal, uv } = one.attributes, n = position.count, whole = new THREE.BufferGeometry();
	const at = new Float32Array(n * item.count * 3), facing = new Float32Array(n * item.count * 3), map = new Float32Array(n * item.count * 2);
	const matrix = new THREE.Matrix4(), turn = new THREE.Matrix3(), v = new THREE.Vector3();
	for (let k = 0; k < item.count; k++) {
		item.getMatrixAt(k, matrix);
		turn.getNormalMatrix(matrix);
		for (let i = 0; i < n; i++) {
			const o = k * n + i;
			v.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(at, o * 3);
			if (normal) { v.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize().toArray(facing, o * 3); }
			if (uv) { map[o * 2] = uv.getX(i); map[o * 2 + 1] = uv.getY(i); }
		}
	}
	whole.setAttribute('position', new THREE.BufferAttribute(at, 3));
	whole.setAttribute('normal', new THREE.BufferAttribute(facing, 3));
	whole.setAttribute('uv', new THREE.BufferAttribute(map, 2));
	if (!normal) { whole.computeVertexNormals(); }
	return whole;
}

/** A short name for everything that decides how a traced picture looks: the same scene is not traced twice. */
async function signature(view, camera, extra) {
	const parts = [extra, camera.matrixWorld.elements, camera.projectionMatrix.elements, view.traceRoom ?? 1, view.lightKey ?? ''];
	view.scene.updateMatrixWorld(true);
	view.scene.traverse(item => {
		if (!item.visible) { return; }
		if (item.isMesh) {
			const { position } = item.geometry.attributes, step = Math.max(1, Math.floor(position.count / 40)), spots = [];
			for (let i = 0; i < position.count; i += step) { spots.push(position.getX(i).toFixed(4), position.getY(i).toFixed(4), position.getZ(i).toFixed(4)); }
			parts.push(item.matrixWorld.elements.map(value => value.toFixed(5)), position.count, spots, item.isInstancedMesh ? [item.count, ...item.instanceMatrix.array.slice(0, 160)].map(value => value.toFixed(4)) : 0);
			for (const m of [item.material].flat()) {
				parts.push([m.color?.getHex(), m.emissive?.getHex(), m.emissiveIntensity, m.roughness, m.metalness, m.transmission, m.clearcoat, m.sheen, m.ior, m.opacity, m.map?.source?.data?.src ?? m.map?.source?.data?.width, m.map?.repeat?.x, m.normalScale?.x]);
			}
		} else if (item.isLight) { parts.push(item.type, item.matrixWorld.elements, item.color.getHex(), item.intensity); }
	});
	const digest = await crypto.subtle?.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
	return digest ? [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') : undefined;
}

/**
 * One traced photograph with its lights kept apart. `await shot.expose(stage)` before the film starts, then
 * `stage.paint(shot, { lamp: 0.8, room: 0.2, zoom: 1.1, x: 0, y: 0 })`: light adds up, so any mix of them is
 * as true as a new trace.
 */
export class Shot {
	/**
	 * @param {import('./studio.js').Studio} view
	 * @param {{ from: number[], to: number[], mm?: number, lights: Record<string, (on: boolean) => void>, samples?: number, bounces?: number, zoom?: number, smooth?: number }} options
	 * `lights`: a name for each light and a function that turns it on or off. `zoom`: the closest the film
	 * goes into the picture, so there are pixels for it.
	 */
	constructor(view, { from, to, mm = 70, lights, samples = 360, bounces = 6, zoom = 1.2, smooth = 0.5 }) {
		Object.assign(this, { view, from, to, mm, lights, samples, bounces, zoom, smooth });
		this.pictures = {};
		this.grade = view.grade;
	}

	async expose(stage) {
		const { view } = this, { renderer } = stage;
		view.width = this.width = stage.width;
		view.height = this.height = stage.height;
		view.camera.fov = lens(this.mm);
		view.fit().shoot(this.from, this.to);
		view.prepare(renderer);
		const w = Math.min(3000, Math.round(stage.width * this.zoom)), h = Math.round(w * stage.height / stage.width);
		view.size = [w, h];
		const names = Object.keys(this.lights);
		for (const name of names) {
			for (const other of names) { this.lights[other](other === name); }
			const target = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
			// A look at the picture needs less than the film does.
			const samples = Math.round(this.samples * (window.__volt?.quick ? QUICK : 1));
			const named = count => signature(view, view.camera, [name, w, h, count, this.bounces, this.smooth]);
			const read = async key => key && window.__volt?.rendering ? await fetch(`/~cache/${key}`).then(response => response.ok ? response.arrayBuffer() : undefined, () => undefined) : undefined;
			const key = await named(samples);
			const kept = (samples < this.samples ? await read(await named(this.samples)) : undefined) ?? await read(key);
			if (kept?.byteLength === w * h * 8) {
				const texture = new THREE.DataTexture(new Uint16Array(kept), w, h, THREE.RGBAFormat, THREE.HalfFloatType);
				texture.minFilter = texture.magFilter = THREE.LinearFilter;
				texture.needsUpdate = true;
				this.pictures[name] = texture;
				continue;
			}
			this.tracer ??= new Traced({ bounces: this.bounces, smooth: this.smooth });
			this.tracer.samples = this.samples;
			await this.tracer.prepare(renderer, view);
			const copy = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { map: { value: this.tracer.clean.texture } }, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(min(texture2D(map, vUv).rgb, 600.), 1.); }', depthTest: false, depthWrite: false }));
			const before = renderer.getRenderTarget();
			renderer.setRenderTarget(target);
			copy.render(renderer);
			this.pictures[name] = target.texture;
			if (key && window.__volt?.rendering) {
				const data = new Uint16Array(w * h * 4);
				renderer.readRenderTargetPixels(target, 0, 0, w, h, data);
				await fetch(`/~cache/${key}`, { method: 'POST', body: data }).catch(() => undefined);
			}
			renderer.setRenderTarget(before);
			copy.dispose();
		}
		for (const name of names) { this.lights[name](true); }
		this.mixer = new THREE.ShaderMaterial({
			uniforms: { ...Object.fromEntries(names.flatMap((name, i) => [[`m${i}`, { value: this.pictures[name] }], [`k${i}`, { value: new THREE.Vector3(1, 1, 1) }]])), place: { value: new THREE.Vector3(0, 0, 1) } },
			vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
			fragmentShader: `uniform vec3 place; ${names.map((_, i) => `uniform sampler2D m${i}; uniform vec3 k${i};`).join(' ')} varying vec2 vUv; void main() { vec2 at = (vUv - .5) / place.z + .5 + place.xy; vec3 c = vec3(0.); ${names.map((_, i) => `c += texture2D(m${i}, at).rgb * k${i};`).join(' ')} gl_FragColor = vec4(c, 1.); }`,
			depthTest: false, depthWrite: false,
		});
		this.sum = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
		this.quad = new FullScreenQuad(this.mixer);
		return this;
	}

	/** Called by Stage.paint. A light is a number, or [number, colour]. `x, y` move the picture in stage pixels. */
	render(renderer, t, pixels, { zoom = 1, x = 0, y = 0, ...levels } = {}) {
		const w = Math.round(this.width * pixels), h = Math.round(this.height * pixels), u = this.mixer.uniforms;
		Object.keys(this.lights).forEach((name, i) => {
			const [level, color] = [levels[name] ?? 1].flat(), c = new THREE.Color(color ?? '#ffffff');
			u[`k${i}`].value.set(c.r, c.g, c.b).multiplyScalar(level);
		});
		// It never slides past its own edge.
		const room = (1 - 1 / zoom) / 2, hold = value => Math.max(-room, Math.min(room, value));
		u.place.value.set(hold(-x / this.width / zoom), hold(y / this.height / zoom), zoom);
		this.sum.setSize(w, h);
		const before = renderer.getRenderTarget();
		renderer.setRenderTarget(this.sum);
		this.quad.render(renderer);
		renderer.setRenderTarget(before);
		this.view.size = [w, h];
		return this.view.finishTraced(renderer, t, this.sum.texture);
	}
}
