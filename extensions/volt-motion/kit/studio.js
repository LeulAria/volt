/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A product studio: a sweep of paper, softboxes that metal and glass can see, one key light with a soft
// shadow, and materials that already look like something. One unit is one metre unless you say otherwise.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { View } from 'volt/view.js';
import { fbm, rand } from 'volt/motion.js';

const color = value => new THREE.Color(value);

/** A small picture of noise, for roughness and bumps: `paint(x, y)` gives 0-1. */
export function grain(paint, size = 512, repeat = 1) {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = size;
	const context = canvas.getContext('2d'), image = context.createImageData(size, size);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const v = Math.max(0, Math.min(1, paint(x / size, y / size))) * 255, i = (y * size + x) * 4;
			image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
			image.data[i + 3] = 255;
		}
	}
	context.putImageData(image, 0, 0);
	const texture = new THREE.CanvasTexture(canvas);
	texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
	texture.repeat.setScalar(repeat);
	texture.anisotropy = 8;
	return texture;
}

/** Materials that read as what they are named. Pass anything MeshPhysicalMaterial takes to change one. */
export const materials = {
	steel: o => new THREE.MeshPhysicalMaterial({ color: '#c9ccd1', metalness: 1, roughness: 0.24, ...o }),
	brushed: o => new THREE.MeshPhysicalMaterial({ color: '#b9bcc2', metalness: 1, roughness: 0.42, anisotropy: 0.85, roughnessMap: grain((x, y) => 0.7 + 0.3 * rand(Math.floor(y * 512)), 512, 2), ...o }),
	black: o => new THREE.MeshPhysicalMaterial({ color: '#0d0d0f', metalness: 0.9, roughness: 0.34, ...o }),
	gold: o => new THREE.MeshPhysicalMaterial({ color: '#e8b45c', metalness: 1, roughness: 0.2, ...o }),
	brass: o => new THREE.MeshPhysicalMaterial({ color: '#c79a4a', metalness: 1, roughness: 0.32, ...o }),
	copper: o => new THREE.MeshPhysicalMaterial({ color: '#c96f47', metalness: 1, roughness: 0.28, ...o }),
	glass: o => new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.02, transmission: 1, thickness: 0.12, ior: 1.5, attenuationColor: color('#dff3ee'), attenuationDistance: 1.2, specularIntensity: 1, ...o }),
	frosted: o => new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.42, transmission: 1, thickness: 0.2, ior: 1.45, ...o }),
	plastic: o => new THREE.MeshPhysicalMaterial({ color: '#f1efe9', roughness: 0.36, clearcoat: 0.35, clearcoatRoughness: 0.3, ...o }),
	gloss: o => new THREE.MeshPhysicalMaterial({ color: '#d8421c', roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.04, ...o }),
	rubber: o => new THREE.MeshPhysicalMaterial({ color: '#17181a', roughness: 0.82, sheen: 0.4, sheenRoughness: 0.6, sheenColor: color('#4a4d52'), ...o }),
	ceramic: o => new THREE.MeshPhysicalMaterial({ color: '#f4f0e6', roughness: 0.22, clearcoat: 0.6, clearcoatRoughness: 0.12, ...o }),
	clay: o => new THREE.MeshPhysicalMaterial({ color: '#d99a78', roughness: 0.9, bumpMap: grain((x, y) => 0.5 + 0.5 * fbm(x * 14, y * 14), 256, 2), bumpScale: 0.6, ...o }),
	fabric: o => new THREE.MeshPhysicalMaterial({ color: '#3b4a6b', roughness: 0.95, sheen: 1, sheenRoughness: 0.5, sheenColor: color('#8ea2cf'), bumpMap: grain((x, y) => 0.5 + 0.25 * Math.sin(x * 402) + 0.25 * Math.sin(y * 402), 512, 3), bumpScale: 0.8, ...o }),
	wood: o => new THREE.MeshPhysicalMaterial({ color: '#9a6a42', roughness: 0.55, clearcoat: 0.15, map: grain((x, y) => 0.62 + 0.3 * Math.sin((x * 9 + fbm(x * 2, y * 9) * 2.4) * 6.28) * 0.6 + fbm(x * 60, y * 3) * 0.2, 512), ...o }),
	glow: (value = '#ffffff', power = 6) => new THREE.MeshBasicMaterial({ color: color(value).multiplyScalar(power) }),
};

/** A box with soft edges: nothing real has a sharp one. */
export const box = (w, h, d, radius = Math.min(w, h, d) * 0.08) => new RoundedBoxGeometry(w, h, d, 6, radius);

/** A turned shape (bottle, cup, dial) from [radius, height] points, bottom to top. */
export function turned(points, { segments = 128, smooth = true } = {}) {
	const vectors = points.map(([r, y]) => new THREE.Vector2(r, y));
	return new THREE.LatheGeometry(smooth ? new THREE.CatmullRomCurve3(vectors.map(v => new THREE.Vector3(v.x, v.y, 0)), false, 'centripetal').getPoints(points.length * 14).map(v => new THREE.Vector2(Math.max(0, v.x), v.y)) : vectors, segments);
}

/** A flat outline pushed into the third dimension, with bevelled edges. `draw` gets a THREE.Shape. */
export function cut(draw, depth = 0.05, bevel = 0.006) {
	const shape = new THREE.Shape();
	draw(shape);
	return new THREE.ExtrudeGeometry(shape, { depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 5, curveSegments: 48 }).translate(0, 0, bevel - depth / 2);
}

/** Outline of a gear with `teeth` involute-like teeth, for `cut`. */
export function gear(teeth, radius, depth = radius * 2.2 / teeth, hole = radius * 0.18) {
	return shape => {
		const step = Math.PI * 2 / teeth;
		for (let i = 0; i < teeth; i++) {
			const a = i * step;
			for (const [k, r] of [[-0.27, radius - depth / 2], [-0.13, radius + depth / 2], [0.13, radius + depth / 2], [0.27, radius - depth / 2]]) {
				const point = [Math.cos(a + k * step) * r, Math.sin(a + k * step) * r];
				if (i === 0 && k === -0.27) { shape.moveTo(...point); } else { shape.lineTo(...point); }
			}
		}
		shape.closePath();
		if (hole) { shape.holes.push(new THREE.Path().absarc(0, 0, hole, 0, Math.PI * 2, true)); }
	};
}

export class Studio extends View {
	/**
	 * @param {ConstructorParameters<typeof View>[0] & { paper?: string, key?: number, fill?: number, rim?: number, warm?: number, room?: number, size?: number }} options
	 * `paper`: colour of the sweep (null for none). `key`, `fill`, `rim`: how strong each light is.
	 * `warm` -1..1 shifts the key against the fill. `size`: about how large the subject is, in units.
	 */
	constructor(options = {}) {
		super({ mm: 85, ao: 0.12 * (options.size ?? 1), focus: true, bloom: 0.12, far: 80, ...options });
		const { paper = '#d9d4ca', key = 1, fill = 1, rim = 1, warm = 0.35, size = 1 } = options;
		const s = this.size1 = size;
		const warmer = new THREE.Color().setRGB(1 + 0.1 * warm, 0.94, 0.86 - 0.12 * warm), cooler = new THREE.Color().setRGB(0.86 - 0.1 * warm, 0.94, 1 + 0.08 * warm);

		this.key = new THREE.DirectionalLight(warmer, 3.1 * key);
		this.key.position.set(-2.6 * s, 4.4 * s, 2.6 * s);
		this.key.castShadow = true;
		this.key.shadow.mapSize.set(4096, 4096);
		this.key.shadow.radius = 7;
		this.key.shadow.blurSamples = 24;
		this.key.shadow.bias = -0.0002;
		this.key.shadow.normalBias = 0.012 * s;
		Object.assign(this.key.shadow.camera, { left: -2.4 * s, right: 2.4 * s, top: 2.4 * s, bottom: -2.4 * s, near: 0.1, far: 14 * s });
		this.scene.add(this.key, this.key.target);

		if (paper) {
			// A sheet that curves up behind the subject, so there is no horizon.
			const profile = [[6, 0], [-2.2, 0]];
			for (let i = 1; i <= 24; i++) { const a = i / 24 * Math.PI / 2; profile.push([-2.2 - Math.sin(a) * 1.6, 1.6 - Math.cos(a) * 1.6]); }
			profile.push([-3.8, 9]);
			const geometry = new THREE.BufferGeometry(), points = [], indices = [];
			for (const [z, y] of profile) { points.push(-14 * s, y * s, z * s, 14 * s, y * s, z * s); }
			for (let i = 0; i < profile.length - 1; i++) { indices.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); }
			geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
			geometry.setIndex(indices);
			geometry.computeVertexNormals();
			this.paper = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: paper, roughness: 0.94, side: THREE.DoubleSide }));
			this.paper.receiveShadow = true;
			this.scene.add(this.paper);
			this.scene.background = color(paper).multiplyScalar(0.7);
		} else {
			this.scene.background = color('#08090b');
		}

		// What the subject reflects: large soft boxes in a dim room. Metal is only as good as this.
		const room = new THREE.Scene();
		const card = (tone, power, w, h, at) => {
			const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tone).multiplyScalar(power), side: THREE.DoubleSide }));
			mesh.position.set(...at);
			mesh.lookAt(0, 0, 0);
			room.add(mesh);
		};
		room.background = color(paper ?? '#101216').multiplyScalar(paper ? 0.42 : 0.5);
		card(warmer, 9 * key, 5, 3.4, [-5, 5, 2.5]);
		card(cooler, 2.2 * fill, 4, 6, [6, 1.5, 2]);
		card('#ffffff', 7 * rim, 7, 0.9, [0.5, 3.4, -6]);
		card('#ffffff', 4 * rim, 0.7, 5, [-6, 1, -2.4]);
		card('#ffffff', 1.4 * fill, 6, 6, [0, 8, 0]);
		card(paper ?? '#0a0a0c', paper ? 0.8 : 0.3, 12, 12, [0, -3, 0]);
		// The path tracer lights the scene from the same boxes, seen all around as one picture.
		this.softboxes = true;
		this.traceRoom = 1;
		let seen;
		this.lightRoom = renderer => {
			if (!seen) {
				const cube = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType });
				const { toneMapping } = renderer, target = renderer.getRenderTarget();
				renderer.toneMapping = THREE.NoToneMapping;
				new THREE.CubeCamera(0.1, 50, cube).update(renderer, room);
				renderer.toneMapping = toneMapping;
				renderer.setRenderTarget(target);
				seen = cube.texture;
			}
			return seen;
		};
		this.whenDrawn(renderer => {
			const maker = new THREE.PMREMGenerator(renderer);
			this.scene.environment = maker.fromScene(room, 0.015).texture;
			maker.dispose();
		});
		this.scene.environmentIntensity = options.room ?? 0.62;
	}

	/**
	 * Opal glass with a light inside, the way a globe lamp is built. Real ones glow evenly over the whole
	 * face, a little brighter where the source sits (`source`, 0 bottom to 1 top) and warmer toward the rim
	 * and the far end; the surface is satin and mirrors the room only faintly. No bright spot is painted on.
	 * Returns { mesh, set(level, warm) }: `level` 0-1 is the dimmer.
	 */
	opal(geometry, { level = 1, warm = '#ffd2a0', deep = '#ff9a4a', source = 0.3, power = 5, satin = 0.34, parent = this.scene } = {}) {
		geometry.computeBoundingBox();
		const { min, max } = geometry.boundingBox, at = geometry.attributes.position, count = at.count, uv = new Float32Array(count * 2);
		for (let i = 0; i < count; i++) { uv[i * 2] = 0.5; uv[i * 2 + 1] = (at.getY(i) - min.y) / (max.y - min.y); }
		geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
		const canvas = document.createElement('canvas');
		canvas.width = 4;
		canvas.height = 256;
		const context = canvas.getContext('2d'), from = new THREE.Color(warm), to = new THREE.Color(deep), c = new THREE.Color();
		for (let y = 0; y < 256; y++) {
			const far = Math.abs(1 - y / 255 - source) / Math.max(source, 1 - source), near = Math.exp(-far * far * 1.5);
			c.copy(to).lerp(from, near).multiplyScalar(0.34 + 0.66 * near);
			context.fillStyle = `#${c.getHexString()}`;
			context.fillRect(0, y, 4, 1);
		}
		const map = new THREE.CanvasTexture(canvas);
		map.colorSpace = THREE.SRGBColorSpace;
		const mesh = this.add(geometry, new THREE.MeshPhysicalMaterial({ color: '#efe6da', roughness: satin, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: power * level }), { parent });
		mesh.castShadow = false;
		return { mesh, set(now, color = '#ffffff') { mesh.material.emissiveIntensity = power * now; mesh.material.emissive.set(color); return this; } };
	}

	/** Adds a mesh that casts and catches shadows. */
	add(geometry, material, { at = [0, 0, 0], turn = [0, 0, 0], parent = this.scene } = {}) {
		const mesh = new THREE.Mesh(geometry, typeof material === 'string' ? materials[material]() : material);
		mesh.position.set(...at);
		mesh.rotation.set(...turn.map(a => a * Math.PI / 180));
		mesh.castShadow = !(mesh.material.transmission > 0);
		mesh.receiveShadow = true;
		parent.add(mesh);
		return mesh;
	}
}
