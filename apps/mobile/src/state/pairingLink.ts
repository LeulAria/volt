/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const DEEP_LINK = /^volt(?:-mobile)?:\/\/\/?pair\/?(?:\?(.*))?$/i;

/** The pairing link inside `volt://pair?url=<pairing link>`, whether or not the sender encoded it. */
export function pairingLinkOf(deepLink: string): string | undefined {
	const query = DEEP_LINK.exec(deepLink.trim())?.[1];
	if (query === undefined) {
		return undefined;
	}
	// Read by hand: an unencoded pairing link keeps its `#code=…`, which a URL parser would cut off.
	const at = query.search(/(?:^|&)url=/);
	if (at < 0) {
		return undefined;
	}
	const value = query.slice(query.indexOf('url=', at) + 4);
	const encoded = /^https?%3A/i.test(value);
	const raw = encoded ? value.split('&')[0] : value;
	try {
		return decodeURIComponent(raw) || undefined;
	} catch {
		return raw || undefined;
	}
}

/** The connect route for a pairing deep link, with the pairing link kept whole in one parameter. */
export function pairingLinkHref(deepLink: string): string | undefined {
	if (!DEEP_LINK.test(deepLink.trim())) {
		return undefined;
	}
	const link = pairingLinkOf(deepLink);
	// base64url, not percent-encoding: the router decodes the query once more before it splits off
	// a fragment, so an encoded `#code=…` would be cut off again on the way to the screen.
	return link ? `/connect?link64=${toBase64Url(link)}` : '/connect';
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** UTF-8 text as unpadded base64url (no atob/btoa: not every JS engine the app runs on has them). */
export function toBase64Url(text: string): string {
	const bytes = Array.from(unescape(encodeURIComponent(text)), char => char.charCodeAt(0));
	let out = '';
	for (let i = 0; i < bytes.length; i += 3) {
		const [a, b = 0, c = 0] = bytes.slice(i, i + 3);
		const n = (a << 16) | (b << 8) | c;
		out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63];
		out += i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : '';
		out += i + 2 < bytes.length ? BASE64[n & 63] : '';
	}
	return out;
}

/** The text in `toBase64Url` form, or undefined when it is not one. */
export function fromBase64Url(value: string): string | undefined {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) {
		return undefined;
	}
	let bits = 0;
	let buffer = 0;
	let binary = '';
	for (const char of value) {
		buffer = (buffer << 6) | BASE64.indexOf(char);
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			binary += String.fromCharCode((buffer >> bits) & 255);
		}
	}
	try {
		return decodeURIComponent(escape(binary));
	} catch {
		return undefined;
	}
}

/**
 * The pairing link a route was opened with. A link that came through the router unencoded has its
 * fragment split off into the route's `#` parameter: put it back.
 */
export function pairingLinkParam(params: { readonly link64?: string | string[]; readonly link?: string | string[]; readonly url?: string | string[]; readonly '#'?: string | string[] }): string | undefined {
	const one = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
	const packed = one(params.link64);
	const unpacked = packed ? fromBase64Url(packed) : undefined;
	if (unpacked) {
		return unpacked;
	}
	const link = one(params.link) ?? one(params.url);
	if (!link) {
		return undefined;
	}
	const fragment = one(params['#']);
	return fragment && !link.includes('#') ? `${link}#${fragment}` : link;
}
