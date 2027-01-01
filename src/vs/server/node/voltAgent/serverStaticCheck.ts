/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';

/**
 * Which of the workbench's static files a browser keeps are no longer what is on this computer.
 *
 * A release's files never change (their folder is named after the commit), so a browser that keeps
 * them asks for nothing. A dev build's files change in place: a browser that keeps them (Volt in
 * a getvolt.dev tab, apps/volt-web/src/web/machine/sw.mjs) would have to ask after each one, which
 * is thousands of requests over its connection on every launch. Instead it names them all in one
 * request, each with the tag of the copy it keeps, and is told which to fetch again.
 */

/** Files one request may name. A dev workbench has about 5,000. */
export const STATIC_CHECK_MAX_FILES = 8000;
/** The request's size limit: 8,000 paths with their tags. */
export const STATIC_CHECK_MAX_BYTES = 2 * 1024 * 1024;

/** The tag a static file is served with (`ETag`): its size and when it was written. */
export function staticFileTag(stat: { readonly size: number; readonly mtimeMs: number }): string {
	return `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
}

export interface IStaticCheckResult {
	/** Files whose tag is not the one the browser keeps. */
	readonly changed: string[];
	/** Files that are not here any more (or were never the workbench's). */
	readonly gone: string[];
}

/**
 * The files of a check request: `[path under the static folder, the kept copy's tag]` pairs.
 * Anything else in the list is left out; undefined when the body is not a check at all.
 */
export function parseStaticCheck(body: string): [string, string][] | undefined {
	let asked: unknown;
	try {
		asked = JSON.parse(body);
	} catch {
		return undefined;
	}
	const files = (asked as { files?: unknown } | null)?.files;
	if (!Array.isArray(files) || files.length > STATIC_CHECK_MAX_FILES) {
		return undefined;
	}
	const out: [string, string][] = [];
	for (const entry of files) {
		if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].length <= 1024 && typeof entry[1] === 'string' && entry[1].length <= 128) {
			out.push([entry[0], entry[1]]);
		}
	}
	return out;
}

/**
 * @param files what the browser keeps
 * @param resolve the files on disk a path may be (a packaged app keeps some in an archive), or undefined when the path is not a static file's
 */
export async function checkStaticFiles(files: readonly [string, string][], resolve: (path: string) => readonly string[] | undefined): Promise<IStaticCheckResult> {
	const changed: string[] = [];
	const gone: string[] = [];
	const one = async ([path, kept]: [string, string]) => {
		let tag: string | undefined;
		for (const file of resolve(path) ?? []) {
			try {
				const stat = await fs.stat(file);
				if (stat.isFile()) {
					tag = staticFileTag(stat);
					break;
				}
			} catch {
				// not this one
			}
		}
		if (!tag) {
			gone.push(path);
		} else if (tag !== kept) {
			changed.push(path);
		}
	};
	// A few at a time: thousands of stats at once would crowd out the requests the page is waiting for.
	for (let at = 0; at < files.length; at += 64) {
		await Promise.all(files.slice(at, at + 64).map(one));
	}
	return { changed, gone };
}
