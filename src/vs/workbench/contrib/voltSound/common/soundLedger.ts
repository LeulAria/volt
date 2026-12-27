/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ISoundReport } from './soundAnalysis.js';

/** Where every sound came from, and what happened, kept on this computer. */

export type SoundSourceKind = 'procedural' | 'library' | 'ai';

/** One version of one piece of audio. Records are only ever added: a new version has its own. */
export interface ISoundAsset {
	/** The same for every version of a piece. */
	readonly id: string;
	readonly version: number;
	readonly title: string;
	readonly source: Exclude<SoundSourceKind, 'procedural'>;
	/** Never empty: audio without a known licence is not accepted. */
	readonly license: string;
	/** Who made it or where it is from. */
	readonly attribution?: string;
	readonly provider?: string;
	readonly model?: string;
	readonly prompt?: string;
	readonly costUsd?: number;
	/** SHA-256 of the file. */
	readonly hash: string;
	readonly file: string;
	readonly seconds: number;
	readonly addedAt: number;
	/** What the checks measured, and the gain that brings it to Volt's loudness. */
	readonly report: ISoundReport;
	readonly gain: number;
	readonly engine: string;
	/** Removed from use. The record and its provenance stay. */
	readonly retired?: boolean;
}

export type SoundAssetDraft = Omit<ISoundAsset, 'version'>;

/** Adds an asset as the next version of its id. Throws without a licence or with audio already there. */
export function addAsset(assets: readonly ISoundAsset[], draft: SoundAssetDraft): { readonly assets: readonly ISoundAsset[]; readonly added: ISoundAsset } {
	if (!draft.license.trim()) {
		throw new Error('A sound needs a licence before Volt can use it.');
	}
	const same = assets.find(asset => asset.hash === draft.hash && !asset.retired);
	if (same) {
		throw new Error(`This audio is already here as "${same.title}".`);
	}
	const version = Math.max(0, ...assets.filter(asset => asset.id === draft.id).map(asset => asset.version)) + 1;
	const added: ISoundAsset = { ...draft, version };
	return { assets: [...assets, added], added };
}

export function retireAsset(assets: readonly ISoundAsset[], id: string, version: number): readonly ISoundAsset[] {
	return assets.map(asset => asset.id === id && asset.version === version ? { ...asset, retired: true } : asset);
}

/** The newest version in use of each piece. */
export function activeAssets(assets: readonly ISoundAsset[], source?: SoundSourceKind): readonly ISoundAsset[] {
	const newest = new Map<string, ISoundAsset>();
	for (const asset of assets) {
		if (!asset.retired && (!source || asset.source === source) && (newest.get(asset.id)?.version ?? 0) < asset.version) {
			newest.set(asset.id, asset);
		}
	}
	return [...newest.values()];
}

/** The file could have been edited by hand or by a newer Volt: only whole records are read. */
export function parseAssets(value: unknown): readonly ISoundAsset[] {
	const list = Array.isArray(value) ? value : [];
	return list.filter((entry): entry is ISoundAsset => !!entry && typeof entry === 'object'
		&& typeof entry.id === 'string' && Number.isInteger(entry.version) && typeof entry.title === 'string' && (entry.source === 'library' || entry.source === 'ai')
		&& typeof entry.license === 'string' && !!entry.license && typeof entry.file === 'string' && !/[\\/]|\.\./.test(entry.file) && typeof entry.hash === 'string' && Number.isFinite(entry.gain));
}

export type SoundLogKind = 'engine' | 'scene' | 'cue' | 'composition' | 'generation' | 'asset' | 'preference' | 'failure';

export interface ISoundLogEntry {
	readonly at: number;
	readonly kind: SoundLogKind;
	readonly text: string;
	/** Numbers and ids behind the line: seed, section, engine version, provider, cost. */
	readonly data?: Readonly<Record<string, string | number | boolean>>;
}

export const SOUND_LOG_LIMIT = 500;

/**
 * Appends to the bounded log. The same failure again within a minute is counted, not repeated, and
 * a slider being dragged is one change.
 */
export function appendLog(log: readonly ISoundLogEntry[], entry: ISoundLogEntry): readonly ISoundLogEntry[] {
	const last = log[log.length - 1];
	if (entry.kind === 'failure' && last?.kind === 'failure' && last.text === entry.text && entry.at - last.at < 60_000) {
		return [...log.slice(0, -1), { ...last, at: entry.at, data: { ...last.data, times: Number(last.data?.times ?? 1) + 1 } }];
	}
	const name = (line: ISoundLogEntry) => line.text.split(' = ')[0];
	if (entry.kind === 'preference' && last?.kind === 'preference' && entry.text.includes(' = ') && name(last) === name(entry) && entry.at - last.at < 5_000) {
		return [...log.slice(0, -1), entry];
	}
	return [...log.slice(-SOUND_LOG_LIMIT + 1), entry];
}

export function parseLog(text: string | undefined): readonly ISoundLogEntry[] {
	try {
		const value: unknown = JSON.parse(text ?? '[]');
		return Array.isArray(value) ? value.filter((entry): entry is ISoundLogEntry => !!entry && Number.isFinite(entry.at) && typeof entry.kind === 'string' && typeof entry.text === 'string').slice(-SOUND_LOG_LIMIT) : [];
	} catch {
		return [];
	}
}

/** What AI music has cost, from the assets themselves (a removed one was still paid for). */
export function generationCost(assets: readonly ISoundAsset[]): number {
	return assets.reduce((sum, asset) => sum + (asset.costUsd ?? 0), 0);
}
