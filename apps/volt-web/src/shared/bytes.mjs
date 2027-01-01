/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Byte helpers shared by the browser client, the control plane and the desktop's peer bridge.
// Only what every runtime has: Uint8Array, TextEncoder, btoa/atob.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

/** @param {string} text @returns {Uint8Array} */
export function utf8(text) {
	return encoder.encode(text);
}

/** @param {Uint8Array} bytes @returns {string} */
export function fromUtf8(bytes) {
	return decoder.decode(bytes);
}

/** @param {...Uint8Array} parts @returns {Uint8Array} */
export function concat(...parts) {
	let size = 0;
	for (const part of parts) {
		size += part.length;
	}
	const out = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** Base64url without padding. @param {Uint8Array} bytes @returns {string} */
export function b64u(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decodes base64url. Throws on anything that is not base64url, so a field of the wrong shape
 * never becomes a key or a nonce.
 * @param {string} text @returns {Uint8Array}
 */
export function unb64u(text) {
	if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) {
		throw new Error('not base64url');
	}
	const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4));
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

/** Compares in time that depends only on the length. @param {Uint8Array} a @param {Uint8Array} b */
export function equalBytes(a, b) {
	if (a.length !== b.length) {
		return false;
	}
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a[i] ^ b[i];
	}
	return diff === 0;
}

/** @param {number} size @returns {Uint8Array} */
export function randomBytes(size) {
	return globalThis.crypto.getRandomValues(new Uint8Array(size));
}

/** A length-prefixed field (u16), so no two different field lists hash alike. @param {Uint8Array} field */
export function lengthPrefixed(field) {
	if (field.length > 0xffff) {
		throw new Error('field too long');
	}
	const out = new Uint8Array(2 + field.length);
	out[0] = field.length >> 8;
	out[1] = field.length & 0xff;
	out.set(field, 2);
	return out;
}
