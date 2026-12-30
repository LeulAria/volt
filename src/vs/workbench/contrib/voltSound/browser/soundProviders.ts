/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, streamToBuffer, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { IRequestService } from '../../../../platform/request/common/request.js';

/** Music from an AI provider. Only ever asked for by the user, with the user's own key. */

export interface IMusicRequest {
	readonly prompt: string;
	readonly seconds: number;
}

export interface IMusicResult {
	readonly audio: VSBuffer;
	readonly extension: 'mp3' | 'wav';
	readonly model: string;
	readonly costUsd: number;
}

export interface IMusicProvider {
	readonly id: 'elevenlabs' | 'lyria';
	readonly label: string;
	readonly keyUrl: string;
	/** The terms the result is under, stored with it. */
	readonly license: string;
	readonly seconds: readonly [number, number];
	/** What a request will cost at list price, shown before it is sent. */
	estimate(request: IMusicRequest): number;
	generate(request: IMusicRequest, key: string, requests: IRequestService, token: CancellationToken): Promise<IMusicResult>;
}

async function post(requests: IRequestService, url: string, headers: Record<string, string>, body: unknown, token: CancellationToken): Promise<VSBuffer> {
	const context = await requests.request({ callSite: 'volt.soundProviders', type: 'POST', url, headers: { 'Content-Type': 'application/json', ...headers }, data: JSON.stringify(body), timeout: 330_000 }, token);
	const answer = await streamToBuffer(context.stream);
	const status = context.res.statusCode ?? 0;
	if (status < 200 || status >= 300) {
		throw new Error(localize('voltSound.providerError', "The provider answered {0}: {1}", status, providerMessage(answer.toString())));
	}
	return answer;
}

/** The sentence in a provider's error body, without anything else it echoes back. */
export function providerMessage(body: string): string {
	try {
		const parsed = JSON.parse(body) as { detail?: { message?: string } | { msg?: string }[] | string; error?: { message?: string } };
		const { detail } = parsed;
		const text = parsed.error?.message ?? (typeof detail === 'string' ? detail : Array.isArray(detail) ? detail[0]?.msg : detail?.message);
		if (text) {
			return text.slice(0, 300);
		}
	} catch {
		// not JSON
	}
	return body.slice(0, 160) || localize('voltSound.noDetail', "no details");
}

/** https://elevenlabs.io/docs/api-reference/music/compose */
const ELEVENLABS: IMusicProvider = {
	id: 'elevenlabs', label: 'ElevenLabs Music', keyUrl: 'https://elevenlabs.io/app/settings/api-keys', seconds: [30, 300],
	license: localize('voltSound.elevenLicense', "Under the ElevenLabs Music terms of your plan"),
	estimate: request => request.seconds / 60 * 0.15,
	async generate(request, key, requests, token) {
		const model = 'music_v2';
		const audio = await post(requests, 'https://api.elevenlabs.io/v1/music?output_format=mp3_48000_192', { 'xi-api-key': key }, {
			prompt: request.prompt, music_length_ms: Math.round(request.seconds * 1000), model_id: model, force_instrumental: true,
		}, token);
		return { audio, extension: 'mp3', model, costUsd: this.estimate(request) };
	},
};

interface ILyriaAnswer {
	readonly candidates?: readonly { readonly finishReason?: string; readonly content?: { readonly parts?: readonly { readonly inlineData?: { readonly data?: string; readonly mimeType?: string } }[] } }[];
	readonly promptFeedback?: { readonly blockReason?: string };
}

/** The audio in a `generateContent` answer. A refused prompt comes back as a success without any. */
export function lyriaAudio(answer: ILyriaAnswer): { readonly audio: VSBuffer; readonly extension: 'mp3' | 'wav' } {
	const part = answer.candidates?.[0]?.content?.parts?.find(candidate => candidate.inlineData?.data)?.inlineData;
	if (!part?.data) {
		throw new Error(localize('voltSound.lyriaRefused', "Lyria returned no music ({0}).", answer.promptFeedback?.blockReason ?? answer.candidates?.[0]?.finishReason ?? localize('voltSound.noReason', "no reason given")));
	}
	return { audio: decodeBase64(part.data), extension: part.mimeType?.includes('wav') ? 'wav' : 'mp3' };
}

/** https://aistudio.google.com/docs/music-generation (`generateContent`) */
const LYRIA: IMusicProvider = {
	id: 'lyria', label: 'Google Lyria 4', keyUrl: 'https://aistudio.google.com/apikey', seconds: [45, 300],
	license: localize('voltSound.lyriaLicense', "Under the Gemini API terms; carries a SynthID watermark"),
	estimate: () => 0.1,
	async generate(request, key, requests, token) {
		const model = 'lyria-4';
		const answer = await post(requests, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key }, {
			contents: [{ parts: [{ text: `A ${Math.round(request.seconds)}-second instrumental piece, no vocals. ${request.prompt}` }] }],
		}, token);
		return { ...lyriaAudio(JSON.parse(answer.toString()) as ILyriaAnswer), model, costUsd: this.estimate(request) };
	},
};

export const MUSIC_PROVIDERS: readonly IMusicProvider[] = [ELEVENLABS, LYRIA];

/** Volt's identity in words, so a generated track sits beside the composed ones. */
export const DEFAULT_MUSIC_PROMPT = 'Minimal cinematic ambient for deep work. D major, about 56 BPM, no drums, no vocals. Warm analog pads, sparse felt piano, soft bowed strings, gentle air. Slow harmonic change, wide but calm, even level from beginning to end, no build-up and no ending flourish.';
