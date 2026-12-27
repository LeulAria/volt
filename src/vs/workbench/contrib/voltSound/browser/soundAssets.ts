/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../base/common/async.js';
import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename, extname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { analyzeSound, judge } from '../common/soundAnalysis.js';
import { clamp, gainOf, SOUND_ENGINE_VERSION, SOUND_IDENTITY } from '../common/soundIdentity.js';
import { activeAssets, addAsset, ISoundAsset, ISoundLogEntry, parseAssets, retireAsset, SoundAssetDraft } from '../common/soundLedger.js';
import { IMusicProvider, IMusicRequest } from './soundProviders.js';
import { ISoundTrack } from './soundPerformer.js';

export const SOUND_FILE_EXTENSIONS: readonly string[] = ['mp3', 'wav', 'ogg', 'opus', 'm4a', 'aac', 'flac', 'webm'];
/** A decoded minute is 23 MB. */
const MAX_MINUTES = 12;
/** Tracks kept decoded for playing in turn. */
const MAX_TRACKS = 2;

const secretKey = (provider: string) => `volt.sound.${provider}.key`;

/**
 * The user's own and generated music: files under the profile, with a ledger of where each came
 * from. Nothing gets in without a licence and without passing the checks, and no version is ever
 * written over another.
 */
export class SoundAssets extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _assets: readonly ISoundAsset[] = [];
	private readonly ready: Promise<void>;
	/** Reads and writes of the ledger, one at a time. */
	private queue: Promise<unknown> = Promise.resolve();
	private readonly decoded = new Map<string, Promise<ISoundTrack | undefined>>();

	constructor(
		private readonly folder: URI,
		private readonly log: (entry: Omit<ISoundLogEntry, 'at'>) => void,
		@IFileService private readonly files: IFileService,
		@IRequestService private readonly requests: IRequestService,
		@ISecretStorageService private readonly secrets: ISecretStorageService,
	) {
		super();
		this.ready = this.load();
	}

	private get ledger(): URI {
		return joinPath(this.folder, 'assets.json');
	}

	private async load(): Promise<void> {
		try {
			this._assets = parseAssets(JSON.parse((await this.files.readFile(this.ledger)).value.toString()));
			this._onDidChange.fire();
		} catch {
			// none yet
		}
	}

	get assets(): readonly ISoundAsset[] {
		return this._assets;
	}

	//#region Keys

	async hasKey(provider: IMusicProvider): Promise<boolean> {
		return !!await this.secrets.get(secretKey(provider.id));
	}

	async setKey(provider: IMusicProvider, key: string | undefined): Promise<void> {
		await (key ? this.secrets.set(secretKey(provider.id), key) : this.secrets.delete(secretKey(provider.id)));
		this._onDidChange.fire();
	}

	//#endregion

	/** Adds a file from this computer. Throws with a reason the user can read. */
	async importFile(file: URI, license: string, attribution: string | undefined): Promise<ISoundAsset> {
		const extension = extname(file).slice(1).toLowerCase();
		if (!SOUND_FILE_EXTENSIONS.includes(extension)) {
			throw new Error(localize('voltSound.notAudio', "{0} is not an audio file Volt can play.", basename(file)));
		}
		const audio = (await this.files.readFile(file)).value;
		const title = basename(file).replace(/\.[^.]+$/, '');
		return this.admit(audio, extension, { id: slug(title), title, source: 'library', license, ...(attribution ? { attribution } : {}) });
	}

	/** Asks a provider for a track. It is stored only if it passes the checks; it was paid for either way, and the log says so. */
	async generate(provider: IMusicProvider, request: IMusicRequest, title: string, token: CancellationToken): Promise<ISoundAsset> {
		const key = await this.secrets.get(secretKey(provider.id));
		if (!key) {
			throw new Error(localize('voltSound.noKey', "{0} needs an API key first.", provider.label));
		}
		this.log({ kind: 'generation', text: `Asked ${provider.label} for ${Math.round(request.seconds)} s`, data: { provider: provider.id, estimateUsd: provider.estimate(request) } });
		let result;
		try {
			result = await provider.generate(request, key, this.requests, token);
		} catch (error) {
			this.log({ kind: 'failure', text: `${provider.label}: ${error instanceof Error ? error.message : String(error)}` });
			throw error;
		}
		try {
			const added = await this.admit(result.audio, result.extension, { id: slug(title), title, source: 'ai', license: provider.license, attribution: provider.label, provider: provider.id, model: result.model, prompt: request.prompt, costUsd: result.costUsd });
			this.log({ kind: 'generation', text: `"${added.title}" version ${added.version} passed the checks`, data: { provider: provider.id, model: result.model, costUsd: result.costUsd } });
			return added;
		} catch (error) {
			this.log({ kind: 'failure', text: `Generated track refused: ${error instanceof Error ? error.message : String(error)}`, data: { provider: provider.id, costUsd: result.costUsd } });
			throw error;
		}
	}

	private async admit(audio: VSBuffer, extension: string, about: Pick<SoundAssetDraft, 'id' | 'title' | 'source' | 'license' | 'attribution' | 'provider' | 'model' | 'prompt' | 'costUsd'>): Promise<ISoundAsset> {
		await this.ready;
		const bytes = new Uint8Array(audio.buffer);
		const hash = encodeHex(VSBuffer.wrap(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))));
		const buffer = await decode(bytes);
		if (buffer.duration < 10 || buffer.duration > MAX_MINUTES * 60) {
			throw new Error(localize('voltSound.badLength', "A track has to be between 10 seconds and {0} minutes long.", MAX_MINUTES));
		}
		const left = buffer.getChannelData(0), right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
		const report = await analyzeSound(left, right, buffer.sampleRate, { rest: () => timeout(0) });
		const wrong = judge(report, { technicalOnly: true });
		if (wrong.length) {
			throw new Error(localize('voltSound.failedChecks', "\"{0}\" did not pass the sound checks: {1}.", about.title, wrong.join('; ')));
		}
		// To Volt's loudness, but never so far up that its own peaks reach the limiter.
		const gain = Math.min(gainOf(clamp(SOUND_IDENTITY.loudness.target - report.integrated, -40, 20)), gainOf(-6 - report.truePeak));
		return this.serialize(async () => {
			const draft: SoundAssetDraft = { ...about, hash, file: `${hash.slice(0, 24)}.${extension}`, seconds: Math.round(buffer.duration), addedAt: Date.now(), report, gain, engine: SOUND_ENGINE_VERSION };
			const { assets, added } = addAsset(this._assets, draft);
			await this.files.writeFile(joinPath(this.folder, 'assets', added.file), VSBuffer.wrap(bytes));
			await this.store(assets);
			this.log({ kind: 'asset', text: `Added "${added.title}" version ${added.version}`, data: { source: added.source, license: added.license, hash } });
			return added;
		});
	}

	/** Takes a track out of use and deletes its audio. Its record stays in the ledger. */
	async remove(asset: ISoundAsset): Promise<void> {
		await this.serialize(async () => {
			await this.store(retireAsset(this._assets, asset.id, asset.version));
			this.decoded.delete(asset.hash);
			if (!this._assets.some(other => !other.retired && other.file === asset.file)) {
				await this.files.del(joinPath(this.folder, 'assets', asset.file)).catch(() => undefined);
			}
			this.log({ kind: 'asset', text: `Removed "${asset.title}" version ${asset.version}` });
		});
	}

	private serialize<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async store(assets: readonly ISoundAsset[]): Promise<void> {
		await this.files.writeFile(this.ledger, VSBuffer.fromString(JSON.stringify(assets, null, '\t')));
		this._assets = assets;
		this._onDidChange.fire();
	}

	/** The tracks to play for a source, decoded. A file that is gone or broken is left out. */
	async tracks(source: 'library' | 'ai'): Promise<readonly ISoundTrack[]> {
		await this.ready;
		const chosen = [...activeAssets(this._assets, source)].sort((a, b) => b.addedAt - a.addedAt).slice(0, MAX_TRACKS);
		for (const key of this.decoded.keys()) {
			if (!chosen.some(asset => asset.hash === key)) { this.decoded.delete(key); }
		}
		const tracks = await Promise.all(chosen.map(asset => {
			let track = this.decoded.get(asset.hash);
			if (!track) {
				track = this.files.readFile(joinPath(this.folder, 'assets', asset.file))
					.then(async content => ({ key: asset.hash, buffer: await decode(content.value.buffer), gain: asset.gain }))
					.catch(error => {
						this.log({ kind: 'failure', text: `Could not play "${asset.title}": ${error instanceof Error ? error.message : String(error)}` });
						return undefined;
					});
				this.decoded.set(asset.hash, track);
			}
			return track;
		}));
		return tracks.filter(track => !!track);
	}

	/** Frees the decoded audio while Volt composes. */
	release(): void {
		this.decoded.clear();
	}
}

function decode(bytes: Uint8Array): Promise<AudioBuffer> {
	// Decoding takes the memory it is given, so it gets a copy (`slice` on a Node buffer would share it).
	return new OfflineAudioContext(2, 1, 48000).decodeAudioData(new Uint8Array(bytes).buffer).catch(() => {
		throw new Error(localize('voltSound.cannotDecode', "Volt could not decode this audio."));
	});
}

function slug(title: string): string {
	return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'track';
}
