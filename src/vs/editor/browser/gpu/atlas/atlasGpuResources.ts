/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IReference, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { GPULifecycle } from '../gpuDisposable.js';
import { TextureAtlas } from './textureAtlas.js';
import { TextureAtlasPage } from './textureAtlasPage.js';

const enum GlyphInfo {
	FloatsPerEntry = 2 + 2 + 2,
	BytesPerEntry = GlyphInfo.FloatsPerEntry * 4,
}

/**
 * The atlas on the GPU: one texture (a layer per page) and one buffer with where each glyph is, shared
 * by every editor of the window. The texture has as many layers as there are pages, not the 16 there
 * may be, and an upload carries only the glyphs that are new since the last one.
 */
export class AtlasGpuResources extends Disposable {

	private readonly _texture = this._register(new MutableDisposable<IReference<GPUTexture>>());
	private _layers = 0;
	private readonly _uploadedGlyphs: number[] = [];

	readonly glyphBuffer: GPUBuffer;

	private readonly _onDidChangeTexture = this._register(new Emitter<void>());
	/** The texture was replaced by one with more layers: bind groups that name it must be rebuilt. */
	readonly onDidChangeTexture = this._onDidChangeTexture.event;

	constructor(private readonly _device: GPUDevice, private readonly _atlas: TextureAtlas) {
		super();
		this.glyphBuffer = this._register(GPULifecycle.createBuffer(_device, {
			label: 'Monaco glyph storage buffer',
			size: TextureAtlas.maximumPageCount * TextureAtlasPage.maximumGlyphCount * GlyphInfo.BytesPerEntry,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		})).object;
		this._register(_atlas.onDidDeleteGlyphs(() => this._uploadedGlyphs.length = 0));
		this._ensureLayers(1);
	}

	createTextureView(): GPUTextureView {
		return this._texture.value!.object.createView({ label: 'Monaco atlas texture view', dimension: '2d-array' });
	}

	private _ensureLayers(count: number): void {
		if (count <= this._layers) {
			return;
		}
		this._layers = Math.min(TextureAtlas.maximumPageCount, Math.max(count, this._layers * 2));
		this._texture.value = GPULifecycle.createTexture(this._device, {
			label: 'Monaco atlas texture',
			format: 'rgba8unorm',
			size: { width: this._atlas.pageSize, height: this._atlas.pageSize, depthOrArrayLayers: this._layers },
			dimension: '2d',
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
		});
		this._uploadedGlyphs.length = 0;
		this._onDidChangeTexture.fire();
	}

	/** Uploads the glyphs that were rasterized since the last call. */
	update(): void {
		const pages = this._atlas.pages;
		this._ensureLayers(pages.length);
		for (let layer = 0; layer < pages.length; layer++) {
			const page = pages[layer];
			const uploaded = this._uploadedGlyphs[layer] ?? 0;
			const added = page.glyphCount - uploaded;
			if (added <= 0) {
				continue;
			}
			const values = new Float32Array(added * GlyphInfo.FloatsPerEntry);
			let left = Number.MAX_SAFE_INTEGER, top = Number.MAX_SAFE_INTEGER, right = 0, bottom = 0;
			let index = 0;
			let offset = 0;
			for (const glyph of page.glyphs) {
				if (index++ < uploaded) {
					continue;
				}
				values[offset] = glyph.x;
				values[offset + 1] = glyph.y;
				values[offset + 2] = glyph.w;
				values[offset + 3] = glyph.h;
				values[offset + 4] = glyph.originOffsetX;
				values[offset + 5] = glyph.originOffsetY;
				offset += GlyphInfo.FloatsPerEntry;
				if (glyph.w > 0 && glyph.h > 0) {
					left = Math.min(left, glyph.x);
					top = Math.min(top, glyph.y);
					right = Math.max(right, glyph.x + glyph.w);
					bottom = Math.max(bottom, glyph.y + glyph.h);
				}
			}
			this._device.queue.writeBuffer(this.glyphBuffer, (layer * TextureAtlasPage.maximumGlyphCount + uploaded) * GlyphInfo.BytesPerEntry, values);
			if (right > left && bottom > top) {
				this._device.queue.copyExternalImageToTexture(
					{ source: page.source, origin: { x: left, y: top } },
					{ texture: this._texture.value!.object, origin: { x: left, y: top, z: layer } },
					{ width: right - left, height: bottom - top },
				);
			}
			this._uploadedGlyphs[layer] = page.glyphCount;
		}
	}
}
