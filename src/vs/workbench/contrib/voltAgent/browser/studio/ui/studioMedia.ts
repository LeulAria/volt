/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../../base/common/network.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IStudioAsset } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { captureVideoStill } from '../../mediaInspect/timelineShared.js';
import { computeVideoPeaks, IVideoPeaks } from '../../mediaInspect/videoTimeline.js';

/** Files the app serves to the page from disk itself; anything else is read into memory. */
const SERVED = /\.(mp4|png|jpe?g|gif|bmp|webp|svg)$/i;
const MIMES: Readonly<Record<string, string>> = {
	mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
	mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac',
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
};
const MAX_BLOB_BYTES = 512 * 1024 * 1024;
/** Containers and codecs a video element is expected to play; anything else gets a preview copy. */
const PLAYABLE_CONTAINER = /\.(mp4|m4v|webm)$/i;
const PLAYABLE_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);
const PLAY_TEST_MS = 5_000;
/** The sound is decoded whole for its waveform: only for files and lengths that fit in memory. */
const MAX_WAVEFORM_BYTES = 150 * 1024 * 1024;
const MAX_WAVEFORM_SECONDS = 10 * 60;
/** Stills kept per asset, and requests kept waiting in all. */
const MAX_STILLS = 240;
const MAX_WAITING = 160;
const STILL_TIMEOUT_MS = 2_500;
/** Stills are this tall in CSS pixels (a lane is never taller). */
export const STUDIO_STILL_HEIGHT = 48;

interface IAssetMedia {
	url: Promise<string | undefined> | undefined;
	/** The preview copy that stands in for a file the app cannot play. */
	proxy: URI | undefined;
	/** By source time in milliseconds, oldest first. */
	readonly stills: Map<number, HTMLCanvasElement>;
	still: HTMLVideoElement | undefined;
	image: HTMLImageElement | undefined;
	peaks: IVideoPeaks | 'none' | 'pending' | undefined;
}

/**
 * What the Studio tab knows of each asset's media, shared by every clip that uses the asset: an
 * address the page can play it from, stills for filmstrips, an image's picture, and the sound's
 * peaks for waveforms. Everything is asked for lazily and arrives later ({@link onDidUpdate}).
 */
export class StudioMedia extends Disposable {

	private readonly _onDidUpdate = this._register(new Emitter<string>());
	/** A still, a picture or the peaks of this asset arrived: what draws it should draw again. */
	readonly onDidUpdate: Event<string> = this._onDidUpdate.event;

	private readonly media = new Map<string, IAssetMedia>();
	private readonly blobs: string[] = [];
	private waiting: { readonly asset: IStudioAsset; readonly key: number }[] = [];
	private capturing = false;
	/** While the preview plays, stills wait longer between captures. */
	playing = false;
	private preparingCount = 0;
	/** How many assets are having a preview copy made right now (files the app cannot play itself). */
	get preparing(): number {
		return this.preparingCount;
	}

	constructor(
		private readonly window: Window,
		private readonly uriOf: (asset: IStudioAsset) => URI,
		private readonly proxyOf: ((file: URI) => Promise<URI | undefined>) | undefined,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
	}

	private of(asset: IStudioAsset): IAssetMedia {
		let media = this.media.get(asset.id);
		if (!media) {
			media = { url: undefined, proxy: undefined, stills: new Map(), still: undefined, image: undefined, peaks: undefined };
			this.media.set(asset.id, media);
		}
		return media;
	}

	/** An address a media element can load the asset from; undefined when the file cannot be read. */
	url(asset: IStudioAsset): Promise<string | undefined> {
		const media = this.of(asset);
		media.url ??= asset.kind === 'video' ? this.resolveVideo(asset, media) : this.resolve(this.uriOf(asset));
		return media.url;
	}

	/**
	 * A video's address: the file itself when the app can play it, else a preview copy of it
	 * (ProRes, HEVC and most `.mov` files show nothing in a video element).
	 */
	private async resolveVideo(asset: IStudioAsset, media: IAssetMedia): Promise<string | undefined> {
		const uri = this.uriOf(asset);
		const known = asset.codec ? PLAYABLE_CODECS.has(asset.codec.toLowerCase()) : undefined;
		if (known !== false && PLAYABLE_CONTAINER.test(uri.path)) {
			const direct = await this.resolve(uri);
			if (direct && (known || await this.plays(direct))) {
				return direct;
			}
		}
		if (!this.proxyOf || uri.scheme !== Schemas.file) {
			return known === false ? undefined : this.resolve(uri);
		}
		this.preparingCount++;
		this._onDidUpdate.fire(asset.id);
		try {
			const proxy = await this.proxyOf(uri);
			if (!proxy) {
				return undefined;
			}
			media.proxy = proxy;
			return await this.resolve(proxy);
		} finally {
			this.preparingCount--;
			this._onDidUpdate.fire(asset.id);
		}
	}

	/** Whether a video element gets a picture out of this address. */
	private plays(url: string): Promise<boolean> {
		return new Promise<boolean>(resolve => {
			const video = this.window.document.createElement('video');
			let settled = false;
			const done = (ok: boolean) => {
				if (!settled) {
					settled = true;
					this.window.clearTimeout(timer);
					video.removeAttribute('src');
					video.load();
					resolve(ok);
				}
			};
			const timer = this.window.setTimeout(() => done(false), PLAY_TEST_MS);
			video.muted = true;
			video.preload = 'metadata';
			video.addEventListener('loadeddata', () => done(video.videoWidth > 0), { once: true });
			video.addEventListener('error', () => done(false), { once: true });
			video.src = url;
		});
	}

	private async resolve(uri: URI): Promise<string | undefined> {
		try {
			if (!isWeb && uri.scheme === Schemas.file && SERVED.test(uri.path)) {
				return FileAccess.uriToBrowserUri(uri).toString();
			}
			const stat = await this.fileService.stat(uri);
			if (stat.size > MAX_BLOB_BYTES) {
				return undefined;
			}
			const file = await this.fileService.readFile(uri);
			const ext = /\.([a-z0-9]+)$/i.exec(uri.path)?.[1].toLowerCase() ?? '';
			const url = URL.createObjectURL(new Blob([file.value.buffer as Uint8Array<ArrayBuffer>], { type: MIMES[ext] ?? 'application/octet-stream' }));
			this.blobs.push(url);
			return url;
		} catch {
			return undefined;
		}
	}

	/** An image asset's picture once it has loaded. */
	image(asset: IStudioAsset): HTMLImageElement | undefined {
		const media = this.of(asset);
		if (!media.image) {
			const image = this.window.document.createElement('img');
			media.image = image;
			image.addEventListener('load', () => this._onDidUpdate.fire(asset.id), { once: true });
			void this.url(asset).then(url => {
				if (url) {
					image.src = url;
				}
			});
		}
		return media.image.complete && media.image.naturalWidth ? media.image : undefined;
	}

	/**
	 * The still of a video asset at `time` of its source, when it has been taken; else the nearest
	 * one taken so far (to stand in), and the right one is asked for.
	 */
	still(asset: IStudioAsset, time: number): HTMLCanvasElement | undefined {
		const media = this.of(asset);
		const key = Math.max(0, Math.round(time * 1000));
		const exact = media.stills.get(key);
		if (exact) {
			return exact;
		}
		if (!this.waiting.some(item => item.asset.id === asset.id && item.key === key)) {
			this.waiting.push({ asset, key });
			if (this.waiting.length > MAX_WAITING) {
				this.waiting.splice(0, this.waiting.length - MAX_WAITING);
			}
			this.pump();
		}
		let best: HTMLCanvasElement | undefined;
		let distance = Number.MAX_SAFE_INTEGER;
		for (const [at, canvas] of media.stills) {
			if (Math.abs(at - key) < distance) {
				distance = Math.abs(at - key);
				best = canvas;
			}
		}
		return best;
	}

	/** Takes the stills asked for, one at a time, the latest request first. */
	private pump(): void {
		if (this.capturing || !this.waiting.length || this._store.isDisposed) {
			return;
		}
		const { asset, key } = this.waiting.pop()!;
		const media = this.of(asset);
		if (media.stills.has(key)) {
			this.pump();
			return;
		}
		this.capturing = true;
		void this.capture(asset, media, key).catch(() => false).then(async ok => {
			if (ok) {
				this._onDidUpdate.fire(asset.id);
			}
			await timeout(this.playing ? 180 : 0);
			this.capturing = false;
			this.pump();
		});
	}

	private async capture(asset: IStudioAsset, media: IAssetMedia, key: number): Promise<boolean> {
		if (!media.still) {
			const url = await this.url(asset);
			if (!url) {
				return false;
			}
			const video = this.window.document.createElement('video');
			video.muted = true;
			video.preload = 'auto';
			video.playsInline = true;
			video.src = url;
			media.still = video;
		}
		const ratio = Math.min(2, this.window.devicePixelRatio || 1);
		const last = asset.duration !== undefined ? Math.max(0, asset.duration - 0.05) : Number.MAX_SAFE_INTEGER;
		const canvas = await captureVideoStill(media.still, Math.min(key / 1000, last), STUDIO_STILL_HEIGHT * ratio, STILL_TIMEOUT_MS);
		if (!canvas) {
			return false;
		}
		media.stills.set(key, canvas);
		for (const oldest of media.stills.keys()) {
			if (media.stills.size <= MAX_STILLS) {
				break;
			}
			media.stills.delete(oldest);
		}
		return true;
	}

	/** The sound's peaks: undefined while they are being read, 'none' when there is no sound to draw. */
	peaks(asset: IStudioAsset): IVideoPeaks | 'none' | undefined {
		const media = this.of(asset);
		if (media.peaks === undefined) {
			media.peaks = 'pending';
			void this.readPeaks(asset).catch(() => 'none' as const).then(peaks => {
				media.peaks = peaks;
				this._onDidUpdate.fire(asset.id);
			});
		}
		return media.peaks === 'pending' ? undefined : media.peaks;
	}

	private async readPeaks(asset: IStudioAsset): Promise<IVideoPeaks | 'none'> {
		if (asset.kind === 'image' || asset.hasAudio === false || (asset.duration ?? 0) > MAX_WAVEFORM_SECONDS) {
			return 'none';
		}
		// A file the app cannot play is not one it can decode the sound of either: its preview copy is read.
		if (asset.kind === 'video') {
			await this.url(asset);
		}
		const uri = this.of(asset).proxy ?? this.uriOf(asset);
		const stat = await this.fileService.stat(uri);
		if (stat.size > MAX_WAVEFORM_BYTES) {
			return 'none';
		}
		const bytes = (await this.fileService.readFile(uri)).value.buffer;
		const context = new (this.window as Window & typeof globalThis).AudioContext();
		try {
			const audio = await context.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
			return await computeVideoPeaks(audio, () => timeout(0));
		} finally {
			void context.close().catch(() => undefined);
		}
	}

	override dispose(): void {
		for (const media of this.media.values()) {
			if (media.still) {
				media.still.removeAttribute('src');
				media.still.load();
			}
		}
		this.media.clear();
		this.waiting = [];
		for (const url of this.blobs) {
			URL.revokeObjectURL(url);
		}
		super.dispose();
	}
}
