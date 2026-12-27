/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Real things in a scene: models, photographed light and scanned materials (motion_assets gets them).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

const at = url => new URL(url, document.baseURI).href;

/** A .glb or .gltf as a group standing on the ground, its longest side `size` units (its own size without). */
export async function model(url, { size, shadow = true } = {}) {
	const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(at(url));
	const group = new THREE.Group();
	group.add(scene);
	const box = new THREE.Box3().setFromObject(scene), span = box.getSize(new THREE.Vector3()), middle = box.getCenter(new THREE.Vector3());
	const k = size ? size / Math.max(span.x, span.y, span.z) : 1;
	scene.scale.multiplyScalar(k);
	scene.position.set(-middle.x * k, -box.min.y * k, -middle.z * k);
	scene.traverse(item => { if (item.isMesh) { item.castShadow = item.receiveShadow = shadow; } });
	group.userData.size = span.multiplyScalar(k);
	return group;
}

/** Photographed light from an .hdr. Put it in a view with `view.useLight(hdri, { strength, turn, seen })`. */
export async function hdri(url) {
	const texture = await new RGBELoader().loadAsync(at(url));
	texture.mapping = THREE.EquirectangularReflectionMapping;
	return texture;
}

/** A scanned material from the folder motion_assets made: colour, roughness, normal and the rest. `repeat` tiles it. */
export async function material(folder, { repeat = 1, bump = 1, ...options } = {}) {
	const base = at(folder.replace(/\/?$/, '/'));
	const names = await fetch(`${base}material.json`).then(response => { if (!response.ok) { throw new Error(`${folder} has no material.json: get the material with motion_assets.`); } return response.json(); });
	const loader = new THREE.TextureLoader();
	const load = async (name, color) => {
		if (!names[name]) { return null; }
		const texture = await loader.loadAsync(base + names[name]);
		texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
		texture.repeat.setScalar(repeat);
		texture.anisotropy = 8;
		if (color) { texture.colorSpace = THREE.SRGBColorSpace; }
		return texture;
	};
	const [map, roughnessMap, normalMap, metalnessMap, aoMap] = await Promise.all([load('color', true), load('rough'), load('normal'), load('metal'), load('ao')]);
	const made = new THREE.MeshPhysicalMaterial({ map, roughnessMap, normalMap, metalnessMap, aoMap, roughness: 1, metalness: metalnessMap ? 1 : 0, normalScale: new THREE.Vector2(bump, bump), ...options });
	return made;
}
