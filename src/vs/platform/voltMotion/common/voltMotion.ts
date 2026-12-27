/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IVoltMotionService = createDecorator<IVoltMotionService>('voltMotionService');
export const VOLT_MOTION_CHANNEL_NAME = 'voltMotion';

/** The largest film side, in pixels: what H.264 level 5.2 and a hidden page both take. */
export const VOLT_MOTION_MAX_SIDE = 4096;
/** The largest side of a still: a graphics card's own limit for one picture. */
export const VOLT_MOTION_MAX_PICTURE = 16_000;

export interface IVoltMotionPage {
	/** The .html file, on disk. */
	readonly file: string;
	/** Where the kit is (the built files of extensions/volt-motion). */
	readonly kit: string;
	/** Size and length of a page that does not declare a film itself. */
	readonly width?: number;
	readonly height?: number;
	readonly duration?: number;
	readonly fps?: number;
}

/** What a page turned out to be. */
export interface IVoltMotionAbout {
	/** It declares a film (`seek`); else Volt steps the page's own clock. */
	readonly film: boolean;
	readonly width: number;
	readonly height: number;
	readonly fps: number;
	readonly duration: number;
	readonly direct: boolean;
	readonly sound: boolean;
	readonly loop: boolean;
	readonly marks: { readonly [name: string]: number };
	readonly errors: readonly string[];
	/** A deck: its slides, each one second of the film. */
	readonly pages?: number;
}

/** One step of `play`: at a second, hold or let go of a key, use the mouse, or take a picture. */
export interface IVoltMotionStep {
	readonly at?: number;
	readonly down?: string;
	readonly up?: string;
	readonly press?: string;
	/** 0-1 across and down the scene. */
	readonly click?: readonly [number, number];
	readonly move?: readonly [number, number];
	/** Mouse movement in pixels that goes with `move` (pointer-locked scenes). */
	readonly by?: readonly [number, number];
	readonly shot?: boolean;
}

/** Where a still is seen, which sets how small type may be: a feed at thumb size, a page in the hand, a screen or slide. */
export type VoltMotionUse = 'feed' | 'print' | 'screen';

export type VoltMotionJob =
	/** Labelled frames in one picture; one time gives that frame. */
	| { readonly kind: 'sheet'; readonly times?: readonly number[]; readonly count?: number; readonly cell?: number; readonly samples?: number }
	/** A film is read whole; a still (one frame, or `at`) gets a design review for where it will be seen. */
	| { readonly kind: 'check'; readonly at?: number; readonly slices?: number; readonly use?: VoltMotionUse }
	| { readonly kind: 'image'; readonly at?: number; readonly scale?: number; /** Cut into this many pictures side by side: `card.png` becomes `card-1.png` ...; with `out` ending .pdf they are its pages. */ readonly slices?: number; readonly out: string }
	| { readonly kind: 'video'; readonly out: string; readonly from?: number; readonly to?: number; readonly fps?: number; readonly scale?: number; readonly samples?: number; readonly loudness?: number; readonly sound?: boolean; readonly draft?: boolean }
	| { readonly kind: 'play'; readonly script?: readonly IVoltMotionStep[]; readonly seconds?: number };

export interface IVoltMotionResult {
	readonly about: IVoltMotionAbout;
	/** Base64 pictures, with their type. */
	readonly pictures?: readonly { readonly data: string; readonly mime: 'image/png' | 'image/jpeg'; readonly at?: number }[];
	readonly times?: readonly number[];
	readonly check?: { readonly problems: readonly string[]; readonly facts: readonly string[] };
	readonly file?: { readonly path: string; readonly width: number; readonly height: number; readonly bytes: number; readonly fps?: number; readonly frames?: number; readonly samples?: number; readonly loudness?: number; readonly peak?: number; readonly sound?: 'inside' | 'beside' | 'none'; /** Sound was asked for and could not be put in: why. */ readonly silent?: string; /** The pictures of a sliced image. */ readonly slices?: readonly string[]; /** A PDF: how many pages, and their paper ("A4", "210 x 99 mm"). */ readonly pages?: number; readonly paper?: string };
	readonly play?: { readonly frames: number; readonly middle: number; readonly slow: number; readonly worst: number; readonly info?: unknown };
	/** What the page logged, errors first. */
	readonly console: readonly string[];
	readonly ms: number;
}

export interface IVoltMotionPaper { readonly name: string; /** Inches. */ readonly width: number; readonly height: number }

/** The paper a page of this shape is meant for: a standard sheet when it has that shape, else its own size at 150 px an inch. */
export function paperOf(width: number, height: number): IVoltMotionPaper {
	const tall = height >= width, long = Math.max(width, height), short = Math.min(width, height), shape = long / short;
	const sheet = (name: string, a: number, b: number): IVoltMotionPaper => ({ name: tall ? name : `${name} landscape`, width: (tall ? a : b) / 25.4, height: (tall ? b : a) / 25.4 });
	if (Math.abs(shape - 297 / 210) < 0.012) { return sheet('A4', 210, 297); }
	if (Math.abs(shape - 11 / 8.5) < 0.012) { return sheet('Letter', 215.9, 279.4); }
	if (Math.abs(shape - 210 / 99) < 0.03) { return sheet('DL', 99, 210); }
	const mm = (px: number) => Math.round(px / 150 * 25.4);
	return { name: `${mm(width)} x ${mm(height)} mm`, width: width / 150, height: height / 150 };
}

export interface IVoltMotionProgress {
	readonly id: string;
	readonly done: number;
	readonly total: number;
	readonly seconds: number;
	/** What is counted: frames of the film (the default), samples of light being traced, or nothing yet because another render has the GPU. */
	readonly what?: 'frames' | 'samples' | 'waiting';
}

/** What the free library holds: things, scanned surfaces, photographed light. */
export type VoltMotionAssetKind = 'model' | 'material' | 'light';

export interface IVoltMotionAsset {
	readonly id: string;
	readonly name: string;
	readonly tags: readonly string[];
	/** Metres. */
	readonly size?: readonly number[];
}

export interface IVoltMotionLook {
	readonly pictures: readonly { readonly file: string; readonly page: string; readonly width: number; readonly height: number }[];
	readonly failed: readonly string[];
	/** Base64 JPEG of them side by side, numbered. */
	readonly sheet?: string;
}

export interface IVoltMotionCaptureRequest {
	readonly url: string;
	readonly out: string;
	readonly width?: number;
	readonly height?: number;
	/** Image pixels per page pixel. */
	readonly scale?: number;
	readonly fullPage?: boolean;
	readonly dark?: boolean;
	/** CSS selectors of the parts whose places are wanted; without them the headings, buttons, links and fields. */
	readonly parts?: readonly string[];
}

export interface IVoltMotionCapture {
	readonly path: string;
	readonly width: number;
	readonly height: number;
	readonly scale: number;
	/** In page pixels from the top left. */
	readonly parts: readonly { readonly name: string; readonly text: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }[];
	/** Base64 JPEG, small. */
	readonly picture: string;
}

/** A note the user pinned on a moment of a film in its player, for the agent that made it. */
export interface IVoltMotionNote {
	/** The player's address without its query: which film. */
	readonly address: string;
	/** The film's page on disk, as the server that serves it knows it. */
	readonly file?: string;
	/** The second it is about. */
	readonly t: number;
	/** The part of the film selected (in and out), when the note is about a stretch. */
	readonly range?: readonly [number, number];
	/** Where on the frame, 0-1 from the top left; absent for the whole frame. */
	readonly x?: number;
	readonly y?: number;
	readonly text: string;
	/** The beat (a key of the film's `marks`) the moment falls in. */
	readonly beat?: string;
	/** What the player's checks said about this moment, when the note is about them. */
	readonly flags?: readonly string[];
	/** The layer picked in the player's inspector: what it is, says and covers. */
	readonly about?: string;
	/** The frame as a small JPEG, base64. */
	readonly frame?: string;
	/** Send to the chat now, or keep with the comments that go together. */
	readonly send: boolean;
}

/**
 * Turns pages into films, stills and playable scenes. A small local server hands a page its files and
 * the motion kit; a hidden page of Volt's own Chromium then draws it one frame at a time and encodes it.
 * Main process only.
 */
export interface IVoltMotionService {
	readonly _serviceBrand: undefined;
	readonly onDidProgress: Event<IVoltMotionProgress>;
	/** The user pinned a note on a film in its player. */
	readonly onDidNote: Event<IVoltMotionNote>;
	/** A film can be heard in its player (true, again every few seconds) or no longer (false). */
	readonly onDidPlay: Event<boolean>;
	/** The address the page can be watched at: a player for a film, the page itself for a scene. */
	address(page: IVoltMotionPage): Promise<string>;
	/** The window's theme, so the film player looks like the rest of the window: CSS variables by name. */
	setTheme(variables: Readonly<Record<string, string>>): Promise<void>;
	run(id: string, page: IVoltMotionPage, job: VoltMotionJob): Promise<IVoltMotionResult>;
	cancel(id: string): Promise<void>;
	findAssets(kind: VoltMotionAssetKind, query: string, limit?: number): Promise<{ readonly assets: readonly IVoltMotionAsset[]; readonly sheet?: string }>;
	getAsset(kind: VoltMotionAssetKind, id: string, folder: string, detail?: string): Promise<{ readonly path: string; readonly files: readonly string[]; readonly bytes: number }>;
	/** The largest pictures on pages, to study. */
	look(urls: readonly string[], folder: string, limit?: number): Promise<IVoltMotionLook>;
	capturePage(request: IVoltMotionCaptureRequest): Promise<IVoltMotionCapture>;
}
