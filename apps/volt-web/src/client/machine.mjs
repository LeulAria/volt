/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The computer's real workbench in a getvolt.dev tab, over the peer connection. The page lives at
// `/machine/w<6 hex>/code/` of the site's own origin; a service worker answers every request
// under `/machine/w<6 hex>/` by handing it to the page that holds the connection, which sends it
// to the agent server the way Volt's own machine proxy does (cloudMachineProxy.ts). These are the
// rules both ends share: the service worker, the host page and the socket shim.

import { utf8 } from '../shared/bytes.mjs';
import { sha256 } from '../shared/identity.mjs';

/** A machine's path: `/machine/w<6 hex>` and what follows. */
export const MACHINE_PATH = /^\/machine\/(w[0-9a-f]{6})(\/.*)?$/s;
export const MACHINE_ID = /^w[0-9a-f]{6}$/;
/** The static files next to the machines (served by the site, never through the service worker). */
export const SERVICE_WORKER_URL = '/machine/sw.js';
export const SERVICE_WORKER_SCOPE = '/machine/';
export const SHIM_URL = '/machine/ws-shim.js';
/** Where the agent server serves the workbench. */
export const WORKBENCH_PATH = '/code/';

/** Request headers the page's own requests keep (the desktop allows no others, but these, through). */
const PASSED_REQUEST_HEADERS = new Set(['accept', 'accept-language', 'cache-control', 'content-type', 'if-match', 'if-modified-since', 'if-none-match', 'range']);
/** Answer headers that make no sense once the answer is rebuilt in the browser. */
const DROPPED_ANSWER_HEADERS = new Set(['set-cookie', 'x-volt-session', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive']);

/** `w` + the first 6 hex characters of sha256(desktop id). @param {string} desktopId */
export async function machineIdOf(desktopId) {
	const digest = await sha256(utf8(desktopId));
	return `w${[...digest.subarray(0, 3)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The machine and the agent server's path of a page URL's path, or undefined.
 * @param {string} pathname @param {string} [search]
 */
export function machineRequest(pathname, search = '') {
	const match = MACHINE_PATH.exec(pathname);
	return match ? { machine: match[1], path: `${match[2] || '/'}${search}` } : undefined;
}

/** `/machine/<id>/code/`, the workbench's page. @param {string} machine */
export function workbenchUrl(machine) {
	return `/machine/${machine}${WORKBENCH_PATH}`;
}

/**
 * What the agent server reads to serve its workbench under the machine's path, and the device's
 * session. The desktop's bridge lets exactly these through (forward.mjs `workbenchHeaders`).
 * @param {{ machine: string, host: string, token: string | undefined }} target
 * @param {Iterable<[string, string]>} [asked]  the page's own request headers
 * @returns {Record<string, string>}
 */
export function workbenchRequestHeaders(target, asked = []) {
	const out = {};
	for (const [name, value] of asked) {
		const key = name.toLowerCase();
		if (PASSED_REQUEST_HEADERS.has(key) || (key.startsWith('x-volt-') && key !== 'x-volt-session')) {
			out[key] = value;
		}
	}
	out['x-forwarded-prefix'] = `/machine/${target.machine}/code`;
	out['x-forwarded-host'] = target.host;
	out['x-forwarded-proto'] = 'https';
	if (target.token) {
		out.cookie = `volt-session=${target.token}`;
	}
	return out;
}

/**
 * An answer's headers as the page may see them: no cookies, no hop headers, redirects kept under
 * the machine's path.
 * @param {Iterable<[string, string]>} headers @param {string} machine @param {string[]} [ownHosts] hosts that mean "this machine" in an absolute Location
 * @returns {[string, string][]}
 */
export function workbenchAnswerHeaders(headers, machine, ownHosts = []) {
	const out = [];
	for (const [name, value] of headers) {
		const key = name.toLowerCase();
		if (DROPPED_ANSWER_HEADERS.has(key)) {
			continue;
		}
		out.push([key, key === 'location' ? reprefixLocation(value, machine, ownHosts) : value]);
	}
	return out;
}

/**
 * The agent server redirects within itself (`/code/`, `/?next=…`): the browser stays under the
 * machine's path, as cloudMachineProxy.ts does it.
 * @param {string} location @param {string} machine @param {string[]} [ownHosts]
 */
export function reprefixLocation(location, machine, ownHosts = []) {
	const base = `/machine/${machine}`;
	let path = location;
	if (/^[a-z][a-z0-9+.-]*:/i.test(location)) {
		try {
			const url = new URL(location);
			if (!ownHosts.includes(url.host)) {
				return location;
			}
			path = url.pathname + url.search + url.hash;
		} catch {
			return location;
		}
	}
	if (!path.startsWith('/') || path.startsWith('//') || path === base || path.startsWith(`${base}/`)) {
		return path;
	}
	return `${base}${path}`;
}

/** The shim goes first in `<head>`, before any script of the page opens a socket. @param {string} html */
export function injectShim(html) {
	const tag = `<script src="${SHIM_URL}"></script>`;
	const head = /<head(\s[^>]*)?>/i.exec(html);
	if (head) {
		const at = head.index + head[0].length;
		return html.slice(0, at) + tag + html.slice(at);
	}
	const doc = /<html(\s[^>]*)?>/i.exec(html);
	if (doc) {
		const at = doc.index + doc[0].length;
		return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`;
	}
	return tag + html;
}

/** Whether an answer is a page the shim belongs in. @param {string | null | undefined} contentType */
export function isHtml(contentType) {
	return /^\s*text\/html\b/i.test(contentType ?? '');
}

/**
 * Where a path at the site's root, asked for by one of a machine's pages at `pagePath`, really
 * lives; undefined when it is the site's own. The workbench (`/machine/w…/code/…`) addresses some
 * of the computer's routes from the root (`/code/…`, `/api/…`, `/proxy/<port>/…`, `/ws`); a page
 * previewed through the computer's proxy (`/machine/w…/proxy/<port>/…`) addresses its own server
 * from the root (`/assets/…`, `/@vite/client`). The base to put in front is returned.
 * @param {string} pagePath @param {string} path
 */
export function rootTarget(pagePath, path) {
	const page = /^\/machine\/(w[0-9a-f]{6})(\/proxy\/\d{1,5})?(?:\/|$)/.exec(pagePath);
	if (!page || path.startsWith('/machine/')) {
		return undefined;
	}
	if (page[2]) {
		return `/machine/${page[1]}${page[2]}`;
	}
	return /^\/(?:code|api|proxy|ws)(?:[/?#]|$)/.test(path) ? `/machine/${page[1]}` : undefined;
}

//#region The workbench's files, kept in the browser

/** Cache Storage names: `volt-wb-<machine>-<build>`, one per computer and Volt build. */
export const CACHE_PREFIX = 'volt-wb-';

/**
 * Which build of Volt a workbench page is, from the product configuration it carries
 * (serverWorkbench.ts productForWeb). A release names its commit: its files never change, so
 * they are kept for good. A dev build has none: its files are kept, and checked again later.
 * @param {string} html
 * @returns {{ id: string, immutable: boolean }}
 */
export function buildIdOf(html) {
	const text = String(html).replace(/&quot;|&#34;/g, '"');
	const pick = (/** @type {string} */ key) => new RegExp(`"${key}"\\s*:\\s*"([^"]{1,80})"`).exec(text)?.[1];
	const version = pick('version') ?? '0';
	const commit = pick('commit');
	const id = commit ? `${version}-${commit.slice(0, 12)}` : `dev-${version}`;
	return { id: id.replace(/[^A-Za-z0-9._-]/g, '_'), immutable: !!commit };
}

/** The cache of one computer's build. @param {string} machine @param {string} buildId */
export function cacheName(machine, buildId) {
	return `${CACHE_PREFIX}${machine}-${buildId}`;
}

/** The workbench's own static files: code, styles, fonts, images, translations, wasm. */
const STATIC_FILE = /\/static\/.+\.(?:m?js|css|woff2?|ttf|svg|png|jpe?g|gif|webp|ico|json|wasm|map|html|txt)$/i;

/**
 * Whether the answer to a request under a machine's path may be kept in the browser: a plain GET
 * of one of the workbench's static files. Pages, API calls, sockets and partial (Range) reads are not.
 * @param {string} method @param {string} path the path under the machine (`/code/...`) @param {Headers | Map<string, string> | undefined} [headers]
 */
export function cacheableRequest(method, path, headers) {
	if (method !== 'GET' || !path.startsWith(WORKBENCH_PATH) || !STATIC_FILE.test(path.split('?')[0])) {
		return false;
	}
	return !headers?.get?.('range');
}

//#endregion
