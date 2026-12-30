/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Outdoors: a sun, a sky with clouds that have volume, an ocean, land with rock, grass and snow, plants
// by the thousand, dust and spray. No files: everything is worked out from numbers, in metres.

import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { View } from 'volt/view.js';
import { clamp, fbm, lerp, noise, rand, ridge } from 'volt/motion.js';

/** Hours of the day, as a sky. Pass one by name, or your own object with some of these. */
export const skies = {
	noon: { height: 54, turn: 40, sun: '#fff4e2', power: 4.6, top: '#2f6cc0', low: '#a9cbe6', ground: '#75818a', cover: 0.36, haze: 0.00026, exposure: 0.86 },
	morning: { height: 21, turn: 50, sun: '#ffe2bd', power: 4.4, top: '#3f78b8', low: '#d5dfe2', ground: '#7d8388', cover: 0.42, haze: 0.0004, exposure: 0.95 },
	golden: { height: 11, turn: 62, sun: '#ffc487', power: 4.6, top: '#4c74a8', low: '#f3cfa4', ground: '#8a7868', cover: 0.44, haze: 0.00048, exposure: 1 },
	dusk: { height: 3.4, turn: 70, sun: '#ff8d56', power: 3.4, top: '#2c3a66', low: '#f0986e', ground: '#5c4c58', cover: 0.5, haze: 0.0011, exposure: 1.15 },
	storm: { height: 24, turn: 160, sun: '#e9e4d8', power: 2, top: '#4a545f', low: '#a7a9a8', ground: '#4c5054', cover: 0.74, haze: 0.0016, exposure: 1.02 },
	desert: { height: 27, turn: 28, sun: '#ffdfae', power: 5, top: '#7d8c93', low: '#e2c08c', ground: '#a07a4e', cover: 0.2, haze: 0.0018, exposure: 0.92 },
	night: { height: 30, turn: 120, sun: '#9db4e6', power: 0.7, top: '#05080f', low: '#141d2e', ground: '#0a0d13', cover: 0.4, haze: 0.0008, exposure: 1.35 },
};

const SKY = /* glsl */`
	uniform vec3 sunAt, sunTint, skyTop, skyLow, skyGround; uniform float sunPower, haze; uniform vec2 mist;
	vec3 skyColor(vec3 d) {
		float up = max(d.y, 0.), toSun = max(dot(d, sunAt), 0.);
		vec3 c = mix(skyLow, skyTop, pow(clamp(up * 1.25, 0., 1.), .52));
		c = mix(c, sunTint * mix(vec3(1.), skyLow, .3) * 1.12, pow(toSun, 5.) * .34 * (1. - up * .6));
		c += sunTint * (pow(toSun, 90.) * .38 + pow(toSun, 700.) * 1.1) * min(sunPower, 4.) * .3;
		return mix(c, mix(skyGround, skyLow * .9, clamp(mist.y, 0., 1.)), smoothstep(0., -.22, d.y));
	}
	// Air between the eye and a point: thin above, thick in the valleys when there is mist.
	float airFor(vec3 to, vec3 from) {
		float far = distance(to, from), thick = haze * exp(-max(0., to.y) * .0035) * far;
		float under = clamp((mist.x - to.y) / 26., 0., 1.);
		return 1. - exp(-thick * thick * .5 - thick * .6 - under * under * mist.y * min(far, 900.) * .012);
	}
	vec3 airTint(vec3 d) { float toSun = max(dot(d, sunAt), 0.); return mix(mix(skyLow, skyTop, .12), sunTint * 1.15, pow(toSun, 6.) * .5); }
`;

// Noise comes from a picture (see flatNoise): worked out per pixel, a landscape took 70 ms a frame.
const NOISE = /* glsl */`
	uniform sampler2D noise2;
	float n2(vec2 p) { return texture2D(noise2, p / 64.).g; }
	float f2(vec2 p) { return texture2D(noise2, p / 8.).r * .62 + texture2D(noise2, mat2(.8, .6, -.6, .8) * p / 13.7 + .31).r * .38; }
`;

let flat;
/** One tiling picture for every world: noise with five sizes of detail in red (8 cells across), one size in green (64 cells). */
function flatNoise(size = 512) {
	if (flat) { return flat; }
	const data = new Uint8Array(size * size * 4);
	const tables = [8, 16, 32, 64, 128].map(n => Float32Array.from({ length: n * n }, (_, i) => rand(i, n)));
	const at = (table, n, u, v) => {
		const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y), f = k => k * k * (3 - 2 * k), a = f(x - xi), b = f(y - yi), c = (i, j) => table[((yi + j) % n) * n + (xi + i) % n];
		return lerp(lerp(c(0, 0), c(1, 0), a), lerp(c(0, 1), c(1, 1), a), b);
	};
	for (let y = 0, i = 0; y < size; y++) {
		for (let x = 0; x < size; x++, i += 4) {
			let sum = 0;
			for (let k = 0; k < 5; k++) { sum += at(tables[k], 8 << k, x / size, y / size) * 0.516 / (1 << k); }
			data[i] = 255 * sum;
			data[i + 1] = 255 * at(tables[3], 64, x / size, y / size);
			data[i + 3] = 255;
		}
	}
	flat = new THREE.DataTexture(data, size, size);
	flat.wrapS = flat.wrapT = THREE.RepeatWrapping;
	flat.magFilter = THREE.LinearFilter;
	flat.minFilter = THREE.LinearMipmapLinearFilter;
	flat.generateMipmaps = true;
	flat.anisotropy = 4;
	flat.needsUpdate = true;
	return flat;
}

/** Tileable noise in three dimensions, for clouds: round billows in red, finer ones in green. */
function cloudNoise(size = 64) {
	const data = new Uint8Array(size * size * size * 4);
	const cells = new Map();
	/** 1 at a cell's point, falling to 0 between points: rounded heaps with sharp valleys. */
	const billow = (x, y, z, n) => {
		let points = cells.get(n);
		if (!points) {
			points = new Float32Array(n * n * n * 3);
			for (let i = 0; i < points.length; i++) { points[i] = rand(i, n, 3); }
			cells.set(n, points);
		}
		const px = x * n, py = y * n, pz = z * n, cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
		let least = 9;
		for (let k = -1; k <= 1; k++) {
			for (let j = -1; j <= 1; j++) {
				for (let i = -1; i <= 1; i++) {
					const at = (((cz + k + n) % n) * n * n + ((cy + j + n) % n) * n + (cx + i + n) % n) * 3;
					const dx = cx + i + points[at] - px, dy = cy + j + points[at + 1] - py, dz = cz + k + points[at + 2] - pz;
					least = Math.min(least, dx * dx + dy * dy + dz * dz);
				}
			}
		}
		return Math.max(0, 1 - Math.sqrt(least) * 0.95);
	};
	for (let z = 0, i = 0; z < size; z++) {
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++, i += 4) {
				const u = x / size, v = y / size, w = z / size;
				data[i] = 255 * (0.62 * billow(u, v, w, 4) + 0.26 * billow(u, v, w, 9) + 0.12 * billow(u, v, w, 18));
				data[i + 1] = 255 * (0.65 * billow(u, v, w, 8) + 0.35 * billow(u, v, w, 17));
				data[i + 3] = 255;
			}
		}
	}
	const texture = new THREE.Data3DTexture(data, size, size, size);
	texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
	texture.minFilter = texture.magFilter = THREE.LinearFilter;
	texture.needsUpdate = true;
	return texture;
}

export class World extends View {
	/**
	 * @param {ConstructorParameters<typeof View>[0] & { sky?: string | object, clouds?: boolean | number, shadows?: number }} options
	 * `sky`: a name from `skies` or an object. `clouds`: false for none, or steps through them (28 is good, 14 is fast).
	 * `shadows`: metres around the subject that get sharp shadows. `mist`: { top, thick } fills everything below `top` metres.
	 * `sun`: { height, turn } in degrees overrides where the sky's sun stands (turn 0 is ahead, -z; 90 is right).
	 */
	constructor(options = {}) {
		const { sky = 'golden', clouds = 28, shadows = 90 } = options;
		const set = typeof sky === 'string' ? skies[sky] && { ...skies[sky] } : { ...skies.golden, ...sky };
		if (!set) { throw new Error(`There is no sky "${sky}". Skies: ${Object.keys(skies).join(', ')}`); }
		super({ mm: 35, near: 0.2, far: 12000, ao: false, bloom: 0.16, ...options, grade: { exposure: set.exposure, vignette: 0.18, ...options.grade } });
		if (options.sun) { Object.assign(set, options.sun); }
		this.time = 0;
		this.wind = new THREE.Vector2(1, 0.35);
		const h = set.height * Math.PI / 180, a = set.turn * Math.PI / 180;
		const linear = value => { const c = new THREE.Color(value); return new THREE.Vector3(c.r, c.g, c.b); };
		this.sunAt = new THREE.Vector3(Math.sin(a) * Math.cos(h), Math.sin(h), -Math.cos(a) * Math.cos(h));
		this.air = {
			sunAt: { value: this.sunAt }, sunTint: { value: linear(set.sun) }, skyTop: { value: linear(set.top) }, skyLow: { value: linear(set.low) }, skyGround: { value: linear(set.ground) },
			sunPower: { value: set.power }, haze: { value: set.haze }, mist: { value: new THREE.Vector2(...(options.mist ? [options.mist.top, options.mist.thick ?? 1] : [-1e6, 0])) }, time: { value: 0 }, noise2: { value: flatNoise() },
		};

		this.sun = new THREE.DirectionalLight(set.sun, set.power);
		this.sun.castShadow = true;
		this.sun.shadow.mapSize.set(4096, 4096);
		this.sun.shadow.bias = -0.0004;
		this.sun.shadow.normalBias = shadows / 900;
		this.sun.shadow.radius = 2.2;
		Object.assign(this.sun.shadow.camera, { left: -shadows, right: shadows, top: shadows, bottom: -shadows, near: 1, far: shadows * 8 });
		this.shadows = shadows;
		this.scene.add(this.sun, this.sun.target);

		const through = 'varying vec3 dir; void main() { dir = position; vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.); gl_Position = p.xyww; }';
		const ball = new THREE.SphereGeometry(1, 48, 32);
		if (clouds) {
			// Clouds are soft: drawn small and laid over the sky, they cost a fraction and look the same.
			this.cloudy = new THREE.Scene();
			this.cloudy.matrixWorldAutoUpdate = true;
			const shell = new THREE.Mesh(ball, new THREE.ShaderMaterial({
				side: THREE.BackSide, depthWrite: false, depthTest: false,
				uniforms: { ...this.air, noise3: { value: cloudNoise() }, cover: { value: set.cover }, drift: { value: this.wind } },
				vertexShader: through,
				fragmentShader: /* glsl */`
					precision highp sampler3D; varying vec3 dir; uniform sampler3D noise3; uniform float cover, time; uniform vec2 drift; ${SKY}
					float cloud(vec3 p) {
						vec3 q = p + vec3(drift.x, 0., drift.y) * time * .012; q.xz = mat2(.8, .6, -.6, .8) * q.xz;
						float tall = clamp((p.y - 1.) / 1.15, 0., 1.);
						float weather = texture(noise3, vec3(q.x, 3.1, q.z) * .052).r * .6 + texture(noise3, vec3(q.z, 7.7, q.x) * .021).r * .55;
						float amount = smoothstep(.98 - cover * 1.15, 1.06 - cover * .55, weather + .08);
						float shape = texture(noise3, q * vec3(.23, .3, .23)).r;
						float body = shape + amount * .7 - .92 - .3 * abs(tall - .22);
						body = clamp(body * 3.4, 0., 1.) * smoothstep(0., .07, tall);
						if (body <= 0.) { return 0.; }
						return clamp(body - (1. - texture(noise3, q * .86).g) * .42 * (1. - body * .75), 0., 1.) * 1.25;
					}
					void main() {
						vec3 d = normalize(dir); vec3 light = vec3(0.); float through = 1.;
						if (d.y > .012 && cover > 0.) {
							float near = 1. / d.y, far = min(2.15 / d.y, near + 9.), step = (far - near) / ${Number(clouds).toFixed(1)};
							float t = near + step * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
							float edge = mix(.7, 2.6, pow(max(dot(d, sunAt), 0.), 8.));
							for (int i = 0; i < ${Math.round(Number(clouds))}; i++) {
								vec3 p = d * t; float thick = cloud(p);
								if (thick > .01) {
									float shade = 0.; for (int k = 1; k < 5; k++) { shade += cloud(p + sunAt * .078 * float(k * k)); }
									float lit = (exp(-shade * 1.25) + .22 * exp(-shade * .32)) * (1. - .45 * exp(-thick * 6.));
									vec3 tone = sunTint * lit * sunPower * .36 * edge + mix(skyGround, skyTop, clamp((p.y - 1.) * .8 + .25, 0., 1.)) * .42 + skyLow * .16;
									float a = 1. - exp(-thick * step * 5.2); light += tone * a * through; through *= 1. - a;
									if (through < .02) { break; }
								}
								t += step;
							}
						}
						float up = smoothstep(.012, .2, d.y);
						gl_FragColor = vec4(light * up, (1. - through) * up);
					}`,
			}));
			shell.frustumCulled = false;
			this.cloudy.add(shell);
			this.cloudPicture = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, depthBuffer: false });
		}
		const dome = new THREE.Mesh(ball, new THREE.ShaderMaterial({
			side: THREE.BackSide, depthWrite: false, depthTest: false,
			uniforms: { ...this.air, picture: { value: this.cloudPicture?.texture ?? null }, frame: this.frameSize = { value: new THREE.Vector2(1, 1) } },
			vertexShader: through,
			fragmentShader: /* glsl */`
				varying vec3 dir; uniform sampler2D picture; uniform vec2 frame; ${SKY}
				void main() {
					vec3 d = normalize(dir), c = skyColor(d);
					c += sunTint * smoothstep(.99985, .99993, dot(d, sunAt)) * 26. * min(1., sunPower);
					${clouds ? `
					// Four looks at the small picture take out its dither.
					vec2 at = gl_FragCoord.xy / frame, px = 1. / vec2(textureSize(picture, 0)); vec4 over = vec4(0.);
					for (int i = 0; i < 4; i++) { over += texture2D(picture, at + px * vec2(i < 2 ? -.6 : .6, (i & 1) == 0 ? -.6 : .6)) * .25; }
					c = c * (1. - over.a) + over.rgb;` : ''}
					gl_FragColor = vec4(c, 1.);
				}`,
		}));
		dome.renderOrder = -1000;
		dome.frustumCulled = false;
		this.scene.add(dome);

		this.whenDrawn(renderer => {
			const lit = new THREE.Scene();
			const inside = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 24), new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: this.air, vertexShader: 'varying vec3 dir; void main() { dir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `varying vec3 dir; ${SKY} void main() { gl_FragColor = vec4(skyColor(normalize(dir)), 1.); }` }));
			lit.add(inside);
			const maker = new THREE.PMREMGenerator(renderer);
			this.scene.environment = maker.fromScene(lit).texture;
			maker.dispose();
		});
		this.scene.environmentIntensity = 0.85;
	}

	/** The clouds of this frame, before the frame itself. */
	before(renderer) {
		const [w, h] = this.size;
		this.frameSize.value.set(w, h);
		if (!this.cloudy) { return; }
		const part = window.__volt?.rendering ? 0.5 : 0.34;
		this.cloudPicture.setSize(Math.ceil(w * part), Math.ceil(h * part));
		const target = renderer.getRenderTarget(), clear = renderer.autoClear;
		renderer.autoClear = true;
		renderer.setRenderTarget(this.cloudPicture);
		renderer.render(this.cloudy, this.camera);
		renderer.setRenderTarget(target);
		renderer.autoClear = clear;
	}

	/** Moves the world's clock (waves, clouds, wind) and the shadows to where the camera looks. */
	at(t, focus) {
		this.time = this.air.time.value = t;
		const [x, y, z] = focus ?? this.camera.position.clone().add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(this.shadows * 0.7)).toArray();
		// In whole texels, or the edges of shadows crawl while the camera moves.
		const texel = this.shadows * 2 / 4096, snap = v => Math.round(v / texel / 8) * texel * 8;
		this.sun.target.position.set(snap(x), snap(y), snap(z));
		this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunAt, this.shadows * 4);
		return this;
	}

	/** Gives a material the world's air: distance fades it into the sky it stands in front of. */
	inAir(material, more) {
		const before = material.onBeforeCompile;
		material.onBeforeCompile = (shader, renderer) => {
			before?.call(material, shader, renderer);
			Object.assign(shader.uniforms, this.air);
			shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWorld;').replace('#include <project_vertex>', `#include <project_vertex>\nvec4 worldNow = vec4(transformed, 1.);\n#ifdef USE_INSTANCING\nworldNow = instanceMatrix * worldNow;\n#endif\nvWorld = (modelMatrix * worldNow).xyz;`);
			shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vWorld; uniform float time; ${SKY} ${NOISE}`).replace('#include <opaque_fragment>', `#include <opaque_fragment>
				{ vec3 away = vWorld - cameraPosition; float far = length(away); vec3 toward = away / far;
				gl_FragColor.rgb = mix(gl_FragColor.rgb, airTint(toward), airFor(vWorld, cameraPosition)); }`);
			more?.(shader);
		};
		material.customProgramCacheKey = () => `air:${material.uuid}`;
		return material;
	}

	/** Adds a mesh (or a group) that stands in this world's light and air. */
	add(object, { shadow = true } = {}) {
		object.traverse(item => {
			if (item.isMesh) {
				item.castShadow = shadow;
				item.receiveShadow = true;
				for (const material of [item.material].flat()) { if (material.isMeshStandardMaterial && !material.userData.air) { material.userData.air = true; this.inAir(material); } }
			}
		});
		this.scene.add(object);
		return object;
	}

	/**
	 * Land from a height function. Returns the mesh with `height(x, z)` and `normal(x, z)`.
	 * @param {(x: number, z: number) => number} height metres up at x, z
	 * @param {{ size?: number, detail?: number, at?: [number, number], grass?: string, dry?: string, rock?: string, sand?: string, snow?: string, earth?: string, bare?: (x: number, z: number) => number, sandBelow?: number, snowAbove?: number, steep?: number, ripples?: number, bumps?: number }} options
	 * `bare(x, z)` 0-1 wears the green away to `earth`: roads, tracks, paths. `detail` is quads per side. `steep` is where rock takes over (0-1). `ripples` draws wind lines in sand.
	 */
	land(height, { size = 2400, detail = 640, at = [0, 0], grass = '#5c6b34', dry = '#93834e', rock = '#75695c', sand = '#d5bd90', snow = '#eef2f6', earth = '#7a5b3e', bare, sandBelow = -1e6, snowAbove = 1e6, steep = 0.34, ripples = 0, bumps = 1 } = {}) {
		// Denser near the middle: that is where the camera is.
		const line = i => { const k = i / detail * 2 - 1; return Math.sign(k) * (0.32 * Math.abs(k) + 0.68 * Math.abs(k) ** 2.6) * size / 2; };
		const points = new Float32Array((detail + 1) ** 2 * 3), indices = new Uint32Array(detail * detail * 6);
		for (let j = 0, i = 0; j <= detail; j++) { for (let k = 0; k <= detail; k++, i += 3) { const x = line(k) + at[0], z = line(j) + at[1]; points[i] = x; points[i + 1] = height(x, z); points[i + 2] = z; } }
		for (let j = 0, i = 0; j < detail; j++) { for (let k = 0; k < detail; k++, i += 6) { const a = j * (detail + 1) + k, b = a + detail + 1; indices.set([a, b, a + 1, b, b + 1, a + 1], i); } }
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
		geometry.setIndex(new THREE.BufferAttribute(indices, 1));
		geometry.computeVertexNormals();
		geometry.setAttribute('bare', new THREE.BufferAttribute(Float32Array.from({ length: points.length / 3 }, (_, i) => bare ? bare(points[i * 3], points[i * 3 + 2]) : 0), 1));
		const tones = Object.fromEntries(Object.entries({ grass, dry, rock, sand, snow, earth }).map(([name, value]) => [`${name}Tint`, { value: new THREE.Color(value) }]));
		const material = this.inAir(new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0 }), shader => {
			Object.assign(shader.uniforms, tones, { edges: { value: new THREE.Vector4(sandBelow, snowAbove, steep, ripples) }, bumps: { value: bumps } });
			shader.fragmentShader = shader.fragmentShader.replace('void main() {', `
				uniform vec3 grassTint, dryTint, rockTint, sandTint, snowTint, earthTint; uniform vec4 edges; uniform float bumps;
				vec4 rough1(vec3 p, vec3 n) { vec3 w = pow(abs(n), vec3(5.)); w /= w.x + w.y + w.z; return vec4(f2(p.zy), f2(p.xz), f2(p.xy), 0.) * vec4(w, 0.); }
				float stone(vec3 p, vec3 n) { vec4 a = rough1(p * .42, n); vec4 b = rough1(p * 2.7 + 4., n); return a.x + a.y + a.z + (b.x + b.y + b.z) * .45; }
				void main() {`)
				.replace('#include <color_fragment>', `#include <color_fragment>
				vec3 up = normalize(cross(dFdx(vWorld), dFdy(vWorld))); if (up.y < 0.) { up = -up; }
				float broad = f2(vWorld.xz * .013), fine = f2(vWorld.xz * .35), tiny = n2(vWorld.xz * 5.);
				float flatness = normalize(vSmooth).y;
				float isRock = smoothstep(edges.z - .1, edges.z + .12, 1. - flatness + (fine - .5) * .22);
				float strata = f2(vec2(vWorld.y * .55 + broad * 5., (vWorld.x + vWorld.z) * .02));
				vec3 rocky = rockTint * (.52 + .85 * stone(vWorld * .5, normalize(vSmooth))) * (.78 + .44 * strata);
				vec3 green = mix(grassTint, dryTint, smoothstep(.38, .66, broad + (fine - .5) * .3)) * (.7 + .3 * fine + .2 * tiny + .16 * n2(vWorld.xz * 17.));
				float isSand = smoothstep(edges.x + 1.6, edges.x - .4, vWorld.y + (fine - .5) * 2.4);
				vec3 sandy = sandTint * (.86 + .2 * fine + .08 * tiny);
				float worn = smoothstep(.3, .62, vBare + (fine - .5) * .5 + (tiny - .5) * .18);
				vec3 soil = earthTint * (.62 + .5 * fine + .34 * n2(vWorld.xz * 13.));
				vec3 tone = mix(mix(mix(green, soil, worn), sandy, isSand), rocky, isRock * (1. - worn));
				float isSnow = smoothstep(edges.y - 4., edges.y + 10., vWorld.y + (broad - .5) * 60.) * smoothstep(.62, .8, flatness);
				tone = mix(tone, snowTint, isSnow);
				diffuseColor.rgb = tone;`)
				.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
				{ float away = length(vWorld - cameraPosition), close = bumps * exp(-away * .012);
				float e = .06 + away * .0012;
				vec2 q = vWorld.xz; float wave = f2(q * .06) * 7.;
				#define RELIEF(s) ((stone((s) * .9, normalize(vSmooth)) * isRock * .75 + f2((s).xz * 1.7) * (1. - isRock) * .22) + edges.w * (1. - isRock) * .055 * sin(((s).x * .8 + (s).z * .45) * 5.2 + wave + n2((s).xz * .7) * 1.6))
				float h0 = RELIEF(vWorld); vec3 slope = vec3(RELIEF(vWorld + vec3(e, 0., 0.)) - h0, 0., RELIEF(vWorld + vec3(0., 0., e)) - h0) / e;
				float far1 = max(close, bumps * edges.w * exp(-away * .004));
				normal = normalize(normal - (viewMatrix * vec4(slope * far1, 0.)).xyz); }`)
				.replace('varying vec3 vWorld;', 'varying vec3 vWorld; varying vec3 vSmooth; varying float vBare;');
			shader.vertexShader = shader.vertexShader.replace('varying vec3 vWorld;', 'attribute float bare; varying vec3 vWorld; varying vec3 vSmooth; varying float vBare;').replace('#include <project_vertex>', '#include <project_vertex>\nvBare = bare; vSmooth = normalize(mat3(modelMatrix) * normal);');
		});
		material.userData.air = true;
		const mesh = new THREE.Mesh(geometry, material);
		mesh.castShadow = mesh.receiveShadow = true;
		mesh.frustumCulled = false;
		this.scene.add(mesh);
		mesh.height = height;
		mesh.normal = (x, z, e = 0.8) => new THREE.Vector3(height(x - e, z) - height(x + e, z), 2 * e, height(x, z - e) - height(x, z + e)).normalize();
		return mesh;
	}

	/**
	 * An ocean at y = 0. `depth(x, z)` (the land's height) gives it a shore: clear shallows and foam.
	 * @param {{ waves?: number, choppy?: number, deep?: string, shallow?: string, foam?: number, depth?: (x: number, z: number) => number, shore?: number }} options
	 * `waves` is their height in metres (0.3 calm, 1 open sea, 3 storm). `shore`: half the width of the part that has a floor.
	 */
	ocean({ waves = 0.8, choppy = 0.8, deep = '#06283a', shallow = '#2fb7a8', foam = 1, depth, shore = 400 } = {}) {
		// Rings that widen with distance, carried along under the camera.
		const rings = 170, around = 208, points = [], indices = [];
		for (let r = 0; r <= rings; r++) { const k = r / rings, radius = 0.4 + 60 * k + 8200 * Math.pow(k, 5); for (let a = 0; a <= around; a++) { const w = a / around * Math.PI * 2; points.push(Math.cos(w) * radius, 0, Math.sin(w) * radius); } }
		for (let r = 0; r < rings; r++) { for (let a = 0; a < around; a++) { const i = r * (around + 1) + a, j = i + around + 1; indices.push(i, i + 1, j, j, i + 1, j + 1); } }
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
		geometry.setIndex(indices);

		const main = Math.atan2(this.wind.y, this.wind.x);
		this.swell = Array.from({ length: 9 }, (_, i) => {
			const long = 46 * Math.pow(0.66, i) * (0.85 + 0.3 * rand(i, 3)), turn = main + (rand(i, 5) - 0.5) * (0.7 + i * 0.16), k = 2 * Math.PI / long;
			return { x: Math.cos(turn), z: Math.sin(turn), k, speed: Math.sqrt(9.81 * k), high: waves * 0.36 * Math.pow(long / 46, 0.92), phase: rand(i, 9) * 6.28 };
		});
		this.choppy = choppy;
		let floor = null;
		if (depth) {
			const n = 512, data = new Float32Array(n * n);
			for (let j = 0; j < n; j++) { for (let i = 0; i < n; i++) { data[j * n + i] = depth((i / (n - 1) * 2 - 1) * shore, (j / (n - 1) * 2 - 1) * shore); } }
			floor = new THREE.DataTexture(THREE.DataUtils ? Uint16Array.from(data, v => THREE.DataUtils.toHalfFloat(clamp(v, -1000, 1000))) : data, n, n, THREE.RedFormat, THREE.HalfFloatType);
			floor.minFilter = floor.magFilter = THREE.LinearFilter;
			floor.needsUpdate = true;
		}
		const material = new THREE.ShaderMaterial({
			transparent: false,
			uniforms: {
				...this.air, center: { value: new THREE.Vector2() }, choppy: { value: choppy }, foam: { value: foam }, floorMap: { value: floor }, shore: { value: shore }, hasFloor: { value: floor ? 1 : 0 },
				deep: { value: new THREE.Color(deep) }, shallow: { value: new THREE.Color(shallow) }, high: { value: waves },
				wa: { value: this.swell.map(w => new THREE.Vector4(w.x, w.z, w.k, w.speed)) }, wb: { value: this.swell.map(w => new THREE.Vector2(w.high, w.phase)) },
			},
			vertexShader: /* glsl */`
				uniform vec2 center; uniform float time, choppy, hasFloor, shore; uniform vec4 wa[9]; uniform vec2 wb[9]; uniform sampler2D floorMap;
				varying vec3 vWorld; varying vec2 vRest; varying float vCrest;
				void main() {
					vec2 rest = position.xz + center; vec3 p = vec3(rest.x, 0., rest.y); float away = length(position.xz), pinch = 0., calm = 1.;
					if (hasFloor > .5) { vec2 uv1 = rest / shore * .5 + .5; if (all(greaterThan(uv1, vec2(0.))) && all(lessThan(uv1, vec2(1.)))) { calm = clamp(-texture2D(floorMap, uv1).r / 5., .08, 1.); } }
					for (int i = 0; i < 9; i++) {
						float fade = calm * smoothstep(6.2832 / wa[i].z * 90., 6.2832 / wa[i].z * 22., away);
						float a = dot(wa[i].xy, rest) * wa[i].z - wa[i].w * time + wb[i].y, h = wb[i].x * fade;
						p.y += h * sin(a); p.xz -= wa[i].xy * choppy * h * cos(a) * -1.; pinch += h * wa[i].z * sin(a);
					}
					vWorld = p; vRest = rest; vCrest = pinch; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
				}`,
			fragmentShader: /* glsl */`
				uniform float time, foam, hasFloor, shore, high; uniform vec4 wa[9]; uniform vec2 wb[9]; uniform vec3 deep, shallow; uniform sampler2D floorMap;
				varying vec3 vWorld; varying vec2 vRest; varying float vCrest; ${SKY} ${NOISE}
				void main() {
					vec3 away = vWorld - cameraPosition; float far = length(away); vec3 v = -away / far; vec2 slope = vec2(0.);
					for (int i = 0; i < 9; i++) { float a = dot(wa[i].xy, vRest) * wa[i].z - wa[i].w * time + wb[i].y; slope += wa[i].xy * wa[i].z * wb[i].x * cos(a) * smoothstep(6.2832 / wa[i].z * 260., 0., far); }
										// Ripples: two sheets of noise that slide over each other, at five sizes; never the same twice.
					for (float i = 0.; i < 5.; i++) {
						float k = .42 * pow(2.15, i), e = .3, turn = i * 1.3, fade = exp(-far * .0016 * pow(2.1, i));
						if (fade < .03) { break; }
						mat2 spin = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)); vec2 q = spin * vRest * k * vec2(1., .62) + vec2(time * .62, time * .21) * sqrt(k) * (mod(i, 2.) * 2. - 1.);
						float h0 = f2(q * .5); vec2 g = vec2(f2((q + vec2(e, 0.)) * .5) - h0, f2((q + vec2(0., e)) * .5) - h0) / e;
						slope += g * spin * .1 * min(1.7, .55 + high * .6) * fade;
					}
					vec3 n = normalize(vec3(-slope.x, 1., -slope.y)); if (dot(n, v) < .02) { n = normalize(n + v * .12); }
					float facing = max(dot(n, v), 0.), fresnel = .02 + .98 * pow(1. - facing, 5.) * mix(1., .72, smoothstep(50., 2500., far));
					vec3 r = reflect(-v, n); r.y = abs(r.y) + .015;
					vec3 up1 = skyColor(normalize(r));
					float floorAt = -60.; vec2 uv1 = vRest / shore * .5 + .5;
					if (hasFloor > .5 && all(greaterThan(uv1, vec2(.002))) && all(lessThan(uv1, vec2(.998)))) { floorAt = texture2D(floorMap, uv1).r; }
					float under = max(0., vWorld.y - floorAt), path = under / max(.25, v.y);
					vec3 clear1 = exp(-path * vec3(.42, .085, .07));
					float day = .22 + .78 * max(sunAt.y, .12) * min(1., sunPower * .3);
					vec3 water = mix(deep * (.55 + .9 * day), shallow * day * 1.15, exp(-under * .2) * .9);
					float back = pow(max(dot(v, -normalize(vec3(sunAt.x, -.25, sunAt.z))), 0.), 3.);
					water += shallow * sunTint * (max(0., vWorld.y + high * .15) * .3 / max(high, .3) * (.25 + 1.6 * back) + .04) * min(1., sunPower * .35);
					vec3 bed = vec3(.78, .68, .48) * day * (.72 + .5 * pow(abs(sin(n2(vRest * 1.4 + slope * 2. + time * .25) * 6.2832)), 5.));
					water = mix(water, bed, clear1 * step(-59., floorAt));
					vec3 half1 = normalize(sunAt + v); float rough = mix(.055, .2, smoothstep(20., 1800., far)), a2 = rough * rough, nh = max(dot(n, half1), 0.);
					float d = nh * nh * (a2 * a2 - 1.) + 1.; float glint = a2 * a2 / (3.14159 * d * d) * (.02 + .98 * pow(1. - max(dot(half1, v), 0.), 5.)) * .25 / max(.08, facing);
					vec3 c = mix(water, up1, fresnel) + sunTint * sunPower * min(glint * max(dot(n, sunAt), 0.), 14.);
					float lace = f2(vRest * .55 + slope * .7 + time * .05), fine = f2(vRest * 2.6 - time * .11);
					float white = smoothstep(.34, .62, vCrest * .62 + (lace - .5) * .75) * smoothstep(.36, .6, fine);
					float edge = 0.; if (floorAt > -59.) { float roll = sin(under * 2.7 + time * .85 + lace * 5.); edge = smoothstep(1.7, .1, under + (lace - .5) * 1.4) * smoothstep(.34, .58, fine + .14 * roll) + smoothstep(.24, .02, under); }
					float covered = clamp((white * .85 + edge) * foam, 0., 1.);
					c = mix(c, (sunTint * max(sunAt.y, .2) * sunPower * .24 + skyLow * .42) * (.8 + .3 * fine), covered * mix(.92, .5, smoothstep(100., 900., far)));
					c = mix(c, airTint(-v), airFor(vWorld, cameraPosition));
					gl_FragColor = vec4(c, 1.);
				}`,
		});
		const mesh = new THREE.Mesh(geometry, material);
		mesh.frustumCulled = false;
		mesh.onBeforeRender = (_r, _s, camera) => { const p = camera.position; material.uniforms.center.value.set(Math.round(p.x), Math.round(p.z)); };
		this.scene.add(mesh);
		return mesh;
	}

	/** Height and slope of the ocean at a place and time, so boats, birds and spray sit on it. */
	surface(x, z, t = this.time) {
		// The point that ends up over x, z started somewhere beside it: two steps find it.
		let px = x, pz = z, y = 0, sx = 0, sz = 0;
		for (let step = 0; step < 3; step++) {
			let dx = 0, dz = 0;
			y = sx = sz = 0;
			for (const w of this.swell) {
				const a = (w.x * px + w.z * pz) * w.k - w.speed * t + w.phase, c = Math.cos(a);
				y += w.high * Math.sin(a);
				dx += w.x * this.choppy * w.high * c;
				dz += w.z * this.choppy * w.high * c;
				sx += w.x * w.k * w.high * c;
				sz += w.z * w.k * w.high * c;
			}
			px = x - dx;
			pz = z - dz;
		}
		return { y, normal: new THREE.Vector3(-sx, 1, -sz).normalize() };
	}

	/**
	 * Thousands of one thing, set down on the land. `where(x, z, seed)` may refuse a place or return a size.
	 * @param {THREE.BufferGeometry} geometry @param {THREE.Material} material
	 * @param {{ count?: number, area?: number, at?: [number, number], land?: { height: Function, normal: Function }, size?: [number, number], steepest?: number, lean?: number, sway?: number, seed?: number, sink?: number, shadow?: boolean, where?: Function }} options
	 */
	scatter(geometry, material, { count = 2000, area = 400, at = [0, 0], land, size = [0.8, 1.3], steepest = 0.75, lean = 0, sway = 0, seed = 1, sink = 0, shadow = true, where } = {}) {
		if (material.isMeshStandardMaterial && !material.userData.air) {
			material.userData.air = true;
			this.inAir(material, shader => {
				shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float time;').replace('#include <begin_vertex>', `#include <begin_vertex>
					#ifdef USE_INSTANCING
					{ vec3 root = instanceMatrix[3].xyz; float gust = sin(time * 1.7 + root.x * .11 + root.z * .07) + .5 * sin(time * 4.3 + root.x * .5); transformed.xz += vec2(1., .4) * gust * ${sway.toFixed(4)} * position.y * position.y; }
					#endif`);
			});
		}
		const mesh = new THREE.InstancedMesh(geometry, material, count);
		const matrix = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), spin = new THREE.Quaternion(), tint = new THREE.Color();
		let placed = 0;
		for (let i = 0; i < count * 6 && placed < count; i++) {
			const x = at[0] + (rand(i, seed, 1) - 0.5) * area, z = at[1] + (rand(i, seed, 2) - 0.5) * area;
			const n = land?.normal(x, z);
			if (n && 1 - n.y > 1 - steepest) { continue; }
			const own = where ? where(x, z, rand(i, seed, 6)) : 1;
			if (!own) { continue; }
			const s = lerp(size[0], size[1], rand(i, seed, 3)) * (own === true ? 1 : own);
			q.setFromUnitVectors(up, n ? up.clone().lerp(n, lean).normalize() : up).multiply(spin.setFromAxisAngle(up, rand(i, seed, 4) * Math.PI * 2));
			matrix.compose(new THREE.Vector3(x, (land?.height(x, z) ?? 0) - sink * s, z), q, new THREE.Vector3(s, s * (0.85 + 0.3 * rand(i, seed, 5)), s));
			mesh.setMatrixAt(placed, matrix);
			const shade = 0.78 + 0.44 * rand(i, seed, 7);
			mesh.setColorAt(placed++, tint.setRGB(shade * (0.95 + 0.1 * rand(i, seed, 8)), shade, shade * 0.95));
		}
		mesh.count = placed;
		mesh.castShadow = shadow;
		mesh.receiveShadow = true;
		mesh.frustumCulled = false;
		this.scene.add(mesh);
		return mesh;
	}

	/**
	 * Dust, spray, smoke or sparks. Every particle's life is worked out from the time, so films can jump.
	 * @param {{ rate?: number, life?: number, from: (born: number, seed: number) => number[] | undefined, speed?: (seed: number, born: number) => number[], drag?: number, gravity?: number, size?: [number, number], tint?: string, opacity?: number, glow?: number, max?: number, soft?: number }} options
	 * `from(born, seed)` is where it starts at second `born` (nothing for none). `size` is at birth and at death.
	 */
	particles({ rate = 120, life = 1.6, from, speed = () => [0, 1, 0], drag = 1.4, gravity = 0, size = [0.3, 2.4], tint = '#c8ab84', opacity = 0.34, glow = 0, max = Math.ceil(rate * life) + 2, soft = 1 }) {
		const geometry = new THREE.InstancedBufferGeometry();
		geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
		geometry.setIndex([0, 1, 2, 0, 2, 3]);
		const place = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4), look = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
		geometry.setAttribute('place', place);
		geometry.setAttribute('look', look);
		const c = new THREE.Color(tint);
		const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
			uniforms: { ...this.air, tint: { value: new THREE.Vector3(c.r, c.g, c.b) }, glow: { value: glow } }, transparent: true, depthWrite: false, blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
			vertexShader: `attribute vec4 place, look; varying vec2 at; varying vec4 vLook; varying vec3 vWorld; void main() { at = position.xy; vLook = look; vWorld = place.xyz; float a = look.y; vec2 p = mat2(cos(a), -sin(a), sin(a), cos(a)) * position.xy * place.w; vec4 m = viewMatrix * vec4(place.xyz, 1.); m.xy += p; gl_Position = projectionMatrix * m; }`,
			fragmentShader: `varying vec2 at; varying vec4 vLook; varying vec3 vWorld; uniform vec3 tint; uniform float glow; ${SKY} ${NOISE} void main() { float r = length(at); float puff = smoothstep(1., ${(1 - soft).toFixed(2)}, r); if (glow == 0.) { puff *= smoothstep(.22, .82, f2(at * 1.6 + vLook.z * 17.) + .32 * (1. - r)); } float a = puff * vLook.x; if (a < .003) { discard; }
				vec3 n = normalize(vec3(at, sqrt(max(0., 1. - r * r)))); vec3 lit = tint * (sunTint * sunPower * (.13 + .15 * max(0., dot(n, normalize((viewMatrix * vec4(sunAt, 0.)).xyz)))) + skyLow * .42); gl_FragColor = glow > 0. ? vec4(tint * glow, a) : vec4(mix(lit, airTint(normalize(vWorld - cameraPosition)), 1. - exp(-haze * distance(vWorld, cameraPosition))), a); }`,
		}));
		mesh.frustumCulled = false;
		mesh.renderOrder = 10;
		mesh.castShadow = false;
		/** Shows the particles alive at t. */
		mesh.at = t => {
			const last = Math.floor(t * rate), found = [];
			for (let i = last; i >= 0 && i > last - max; i--) {
				const born = i / rate, age = t - born;
				if (age > life || age < 0) { break; }
				const start = from(born, i);
				if (!start) { continue; }
				const v = speed(i, born), k = (1 - Math.exp(-drag * age)) / Math.max(0.001, drag), part = age / life;
				const x = start[0] + v[0] * k + this.wind.x * age * age * 0.1, y = start[1] + v[1] * k - gravity * age * age / 2, z = start[2] + v[2] * k + this.wind.y * age * age * 0.1;
				found.push([x, y, z, lerp(size[0], size[1], 1 - Math.pow(1 - part, 2)) * (0.7 + 0.6 * rand(i, 11)), opacity * Math.min(1, part * 9) * Math.pow(1 - part, 1.4), rand(i, 12) * 6.28 + age * (rand(i, 13) - 0.5), rand(i, 14)]);
			}
			// Far ones first, or near dust shows holes.
			const eye = this.camera.position;
			found.sort((a, b) => (b[0] - eye.x) ** 2 + (b[1] - eye.y) ** 2 + (b[2] - eye.z) ** 2 - (a[0] - eye.x) ** 2 - (a[1] - eye.y) ** 2 - (a[2] - eye.z) ** 2);
			found.forEach((p, i) => { place.setXYZW(i, p[0], p[1], p[2], p[3]); look.setXYZW(i, p[4], p[5], p[6], 0); });
			geometry.instanceCount = found.length;
			place.needsUpdate = look.needsUpdate = true;
			return mesh;
		};
		this.scene.add(mesh);
		return mesh;
	}
}

//#region Things that grow and lie about

function painted(geometry, tone) {
	const count = geometry.attributes.position.count, colors = new Float32Array(count * 3), c = new THREE.Color();
	for (let i = 0; i < count; i++) { c.set(tone(geometry.attributes.position.getX(i), geometry.attributes.position.getY(i), geometry.attributes.position.getZ(i))); colors.set([c.r, c.g, c.b], i * 3); }
	geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
	return geometry.index ? geometry.toNonIndexed() : geometry;
}

const leaf = o => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, side: THREE.DoubleSide, ...o });

/** A fir about 9 m tall: `world.scatter(...conifer(), { ... })`. */
export function conifer({ tiers = 17, seed = 1, dark = '#1b2f1c', light = '#4a6a35', trunk = '#4a3626' } = {}) {
	const parts = [painted(new THREE.CylinderGeometry(0.05, 0.2, 9, 7).translate(0, 4.4, 0), () => trunk)];
	const a = new THREE.Color(dark), b = new THREE.Color(light), c = new THREE.Color();
	for (let i = 0; i < tiers; i++) {
		const k = i / (tiers - 1), y = 0.9 + k * 7.9, reach = 2.3 * Math.pow(1 - k, 0.8) + 0.16, arms = Math.round(11 - k * 5);
		for (let j = 0; j < arms; j++) {
			const turn = j / arms * Math.PI * 2 + i * 2.1 + rand(i, j, seed) * 0.6, long = reach * (0.66 + 0.56 * rand(i, j, seed + 1)), wide = 0.16 + long * 0.24, droop = 0.16 + long * 0.26;
			const p = [], index = [], steps = 4;
			for (let n = 0; n <= steps; n++) {
				const q = n / steps, x = long * q, down = -droop * q * q + 0.1 * Math.sin(q * 3) - (n % 2) * 0.05, w = wide * Math.sin(Math.PI * (0.16 + 0.84 * q)) * (0.75 + 0.6 * rand(i, j, n + seed));
				p.push(x, down + 0.07, 0, x + 0.3 * long * 0.5, down - w * 0.55, w, x + 0.3 * long * 0.5, down - w * 0.55, -w);
				if (n) { const m = n * 3; index.push(m - 3, m - 2, m, m - 3, m, m - 1); }
			}
			const branch = new THREE.BufferGeometry();
			branch.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
			branch.setIndex(index);
			branch.rotateY(turn).translate(0, y + rand(i, j, seed + 2) * 0.32, 0);
			parts.push(painted(branch, (x, _y, z) => c.copy(a).lerp(b, clamp(Math.pow(Math.hypot(x, z) / reach, 1.6) * 0.75 + 0.2 * k))));
		}
	}
	for (const part of parts) { part.deleteAttribute('uv'); part.computeVertexNormals(); }
	return [mergeGeometries(parts), leaf()];
}

/** A palm about 8 m tall that leans a little. */
export function palm({ fronds = 17, seed = 1, dark = '#2c4a1c', light = '#8aa648', trunk = '#8a6f52' } = {}) {
	const bend = y => 0.9 * Math.pow(y / 7.4, 2), parts = [];
	const stem = new THREE.CylinderGeometry(0.13, 0.24, 7.4, 9, 18).translate(0, 3.7, 0), s = stem.attributes.position;
	for (let i = 0; i < s.count; i++) { const y = s.getY(i), ring = 1 + 0.09 * Math.sin(y * 11); s.setXYZ(i, s.getX(i) * ring + bend(y), y, s.getZ(i) * ring); }
	parts.push(painted(stem, () => trunk));
	const a = new THREE.Color(dark), b = new THREE.Color(light), c = new THREE.Color();
	for (let f = 0; f < fronds; f++) {
		const turn = f / fronds * Math.PI * 2 * 2.6, lift = 0.95 - 1.15 * (f / fronds), long = 3.1 + rand(f, seed) * 0.9, points = [], index = [], steps = 15;
		for (let i = 0; i <= steps; i++) {
			const k = i / steps, x = long * k, y = lift * x * 0.62 - 0.21 * x * x * (0.75 + rand(f, seed + 1) * 0.5), wide = 0.58 * Math.sin(Math.PI * Math.min(1, 0.09 + k * 0.92)) * (i % 2 ? 1 : 0.34);
			points.push(x, y, 0, x + 0.24, y - wide * 0.45, wide, x + 0.24, y - wide * 0.45, -wide);
			if (i) { const n = i * 3; index.push(n - 3, n - 2, n, n - 2, n + 1, n, n - 3, n, n - 1, n - 1, n, n + 2); }
		}
		const frond = new THREE.BufferGeometry();
		frond.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
		frond.setIndex(index);
		frond.rotateY(turn).translate(bend(7.4), 7.35, 0);
		parts.push(painted(frond, (x, _y, z) => c.copy(a).lerp(b, clamp(Math.hypot(x - bend(7.4), z) / long))));
	}
	for (const part of parts) { part.deleteAttribute('uv'); part.computeVertexNormals(); }
	return [mergeGeometries(parts), leaf()];
}

/** A round-headed tree or bush about `tall` metres high. */
export function bush({ tall = 3, seed = 1, dark = '#22381a', light = '#6f8c3e', blobs = 7, trunk = '#4c3a2b' } = {}) {
	const parts = [painted(new THREE.CylinderGeometry(0.05 * tall * 0.4, 0.09 * tall * 0.5, tall * 0.5, 7).translate(0, tall * 0.25, 0), () => trunk)];
	const a = new THREE.Color(dark), b = new THREE.Color(light), c = new THREE.Color();
	for (let i = 0; i < blobs; i++) {
		const r = tall * (0.2 + 0.13 * rand(i, seed)), turn = i * 2.4, out = tall * 0.24 * Math.sqrt(i / blobs), y = tall * (0.5 + 0.3 * rand(i, seed + 1));
		const ball = new THREE.IcosahedronGeometry(r, 2), p = ball.attributes.position;
		for (let j = 0; j < p.count; j++) { const x = p.getX(j), q = p.getY(j), z = p.getZ(j), k = 1 + 0.34 * fbm(x * 2.6 / r + i, q * 2.6 / r, z * 2.6 / r, 3) + 0.17 * noise(x * 11 / r, q * 11 / r, z * 11 / r); p.setXYZ(j, x * k, q * k * 0.85, z * k); }
		ball.translate(Math.cos(turn) * out, y, Math.sin(turn) * out);
		parts.push(painted(ball, (_x, h, z) => c.copy(a).lerp(b, clamp((h - y) / r * 0.5 + 0.45 + 0.3 * noise(h * 9, z * 9)))));
	}
	for (const part of parts) { part.deleteAttribute('uv'); part.computeVertexNormals(); }
	return [mergeGeometries(parts), leaf({ side: THREE.FrontSide })];
}

/** A tuft of grass about 0.6 m tall. Scatter tens of thousands near the camera. */
export function grass({ blades = 9, tall = 0.6, seed = 1, root = '#2c3a16', tip = '#a3a55a' } = {}) {
	const points = [], colors = [], index = [], a = new THREE.Color(root), b = new THREE.Color(tip), c = new THREE.Color();
	for (let i = 0; i < blades; i++) {
		const turn = rand(i, seed) * 6.28, x = (rand(i, seed, 1) - 0.5) * 0.5, z = (rand(i, seed, 2) - 0.5) * 0.5, high = tall * (0.55 + 0.6 * rand(i, seed, 3)), lean = 0.32 * high * (0.4 + rand(i, seed, 4)), w = 0.02, n = i * 5;
		const dx = Math.cos(turn), dz = Math.sin(turn);
		for (const [k, side] of [[0, -1], [0, 1], [0.55, -0.8], [0.55, 0.8], [1, 0]]) { points.push(x + dx * lean * k * k - dz * w * side, high * k, z + dz * lean * k * k + dx * w * side); c.copy(a).lerp(b, k); colors.push(c.r, c.g, c.b); }
		index.push(n, n + 1, n + 2, n + 1, n + 3, n + 2, n + 2, n + 3, n + 4);
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
	geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
	// Lit like the ground it stands on: blades with normals of their own flicker.
	geometry.setAttribute('normal', new THREE.Float32BufferAttribute(points.map((_v, i) => i % 3 === 1 ? 1 : 0), 3));
	geometry.setIndex(index);
	return [geometry, leaf()];
}

/** A boulder about 1 m across. `sharp` 0-1. */
export function rock({ seed = 1, sharp = 0.5, tint = '#7d7265' } = {}) {
	const geometry = mergeVertices(new THREE.IcosahedronGeometry(0.5, 12).deleteAttribute('uv').deleteAttribute('normal')), p = geometry.attributes.position;
	for (let i = 0; i < p.count; i++) {
		const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
		const k = 1 + 0.5 * fbm(x * 2.2 + seed * 9, y * 2.2, z * 2.2, 4) - sharp * 0.32 * ridge(x * 2.6 + seed, z * 2.6 + y * 2, 3) + 0.2 * sharp;
		p.setXYZ(i, x * k, y * k * 0.72, z * k);
	}
	const made = painted(geometry, (x, y, z) => new THREE.Color(tint).multiplyScalar(0.7 + 0.5 * fbm(x * 7, y * 7, z * 7, 3) + 0.35 * clamp(y + 0.4)));
	const smooth = mergeVertices(made.deleteAttribute('normal'));
	smooth.computeVertexNormals();
	return [smooth, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })];
}

//#endregion

export { fbm, noise, ridge, mergeGeometries };
