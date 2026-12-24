/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IAgentDisplayMention } from './agentMentions.js';

// A sent prompt's attachments are stored, handed to the orchestrator and encoded for the model
// before the agent has the prompt. Until then the turn's live line reads "Uploading", not
// "Thinking". Kept free of DOM imports.

/** Attachments this large read "Uploading" from the first frame. */
export const UPLOAD_HEAVY_BYTES = 5 * 1024 * 1024;

/** Smaller attachments read "Uploading" only once their preparation has taken this long. */
export const UPLOAD_SLOW_MS = 400;

/** After the orchestrator took the prompt, "Uploading" gives way after this long even if the run said nothing. */
export const UPLOAD_HANDED_OVER_MAX_MS = 30_000;

/** One sent prompt's attachments on their way to the agent. */
export interface IUploadPhase {
	/** When the prompt was sent. */
	readonly since: number;
	/** The bytes prepared with the prompt ({@link attachmentUploadBytes}). */
	readonly bytes: number;
	/** When the orchestrator took the prompt; what is left is the turn host's encoding and the send to the agent. */
	handedOverAt?: number;
	/** The live line has read "Uploading" for this prompt. */
	shown?: boolean;
}

/**
 * The bytes that travel with a prompt: its images, and its videos' poster and stills. A video's
 * clip and an attached file are sent by path, so they add nothing here.
 */
export function attachmentUploadBytes(mentions: readonly IAgentDisplayMention[] | undefined): number {
	const seen = new Set<Uint8Array>();
	let total = 0;
	const add = (bytes: Uint8Array | undefined) => {
		if (bytes?.byteLength && !seen.has(bytes)) {
			seen.add(bytes);
			total += bytes.byteLength;
		}
	};
	for (const mention of mentions ?? []) {
		add(mention.image?.bytes);
		add(mention.video?.poster);
		for (const frame of mention.video?.frames ?? []) {
			add(frame.bytes);
		}
	}
	return total;
}

/**
 * Whether the live line reads "Uploading" now: never for a prompt without attachment bytes, at
 * once for heavy ones, and for the rest only when the preparation is slow (so a small image sends
 * as it always did). Once shown it stays until the phase ends.
 */
export function shouldShowUploading(phase: IUploadPhase, now: number): boolean {
	if (phase.bytes <= 0) {
		return false;
	}
	return !!phase.shown || phase.bytes >= UPLOAD_HEAVY_BYTES || now - phase.since >= UPLOAD_SLOW_MS;
}

/**
 * Whether the phase goes on after the orchestrator took the prompt, until the run's first event.
 * Only where "Uploading" already shows or the attachments are heavy: a small prompt's wait from
 * here on (the checkpoint, the agent starting) is not its attachments.
 */
export function uploadOutlastsHandOff(phase: IUploadPhase): boolean {
	return phase.bytes > 0 && (!!phase.shown || phase.bytes >= UPLOAD_HEAVY_BYTES);
}

/** Whether the phase is over: the run reported something, or it stayed silent too long after the hand-off. */
export function uploadPhaseEnded(phase: IUploadPhase, now: number, runStarted: boolean): boolean {
	return runStarted || (phase.handedOverAt !== undefined && now - phase.handedOverAt >= UPLOAD_HANDED_OVER_MAX_MS);
}
