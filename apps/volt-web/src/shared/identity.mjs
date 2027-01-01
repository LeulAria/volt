/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A device's identity: one ECDSA P-256 key pair, made on the device and never sent anywhere.
// The device id is a hash of the public key, so naming a device names its key. WebCrypto only:
// the same code runs in the browser (where the private key is non-extractable), in the control
// plane (verifying) and in the desktop's peer bridge.

import { b64u, concat, equalBytes, lengthPrefixed, unb64u, utf8 } from './bytes.mjs';

const subtle = globalThis.crypto.subtle;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };

/** An uncompressed P-256 point: 0x04, X, Y. */
export const PUBLIC_KEY_BYTES = 65;
export const SIGNATURE_BYTES = 64;
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** @param {Uint8Array} bytes @returns {Promise<Uint8Array>} */
export async function sha256(bytes) {
	return new Uint8Array(await subtle.digest('SHA-256', bytes));
}

/**
 * A new key pair. In a browser pass `extractable: false`: the private key can then be used by
 * the page but never read out of it.
 * @param {boolean} extractable @returns {Promise<CryptoKeyPair>}
 */
export function generateIdentity(extractable) {
	return subtle.generateKey(ECDSA, extractable, ['sign', 'verify']);
}

/** @param {CryptoKey} publicKey @returns {Promise<Uint8Array>} the 65-byte point */
export async function exportPublicKey(publicKey) {
	return new Uint8Array(await subtle.exportKey('raw', publicKey));
}

/** @param {Uint8Array} raw @returns {Promise<CryptoKey>} */
export function importPublicKey(raw) {
	if (raw.length !== PUBLIC_KEY_BYTES || raw[0] !== 4) {
		throw new Error('not a P-256 public key');
	}
	return subtle.importKey('raw', raw, ECDSA, true, ['verify']);
}

/** The id of the device that holds `publicKey`: the first 16 bytes of its SHA-256, base64url. @param {Uint8Array} publicKey */
export async function deviceIdOf(publicKey) {
	return b64u((await sha256(publicKey)).subarray(0, 16));
}

/** @param {string} id @param {string} publicKeyText base64url of the raw public key */
export async function deviceIdMatches(id, publicKeyText) {
	try {
		return DEVICE_ID_PATTERN.test(id) && id === await deviceIdOf(unb64u(publicKeyText));
	} catch {
		return false;
	}
}

/** @param {CryptoKey} privateKey @param {Uint8Array} message @returns {Promise<Uint8Array>} r||s, 64 bytes */
export async function sign(privateKey, message) {
	return new Uint8Array(await subtle.sign(SIGN, privateKey, message));
}

/** @param {Uint8Array} publicKey raw @param {Uint8Array} signature @param {Uint8Array} message */
export async function verify(publicKey, signature, message) {
	if (signature.length !== SIGNATURE_BYTES) {
		return false;
	}
	try {
		return await subtle.verify(SIGN, await importPublicKey(publicKey), signature, message);
	} catch {
		return false;
	}
}

/** @param {Uint8Array} key @param {Uint8Array} message @returns {Promise<Uint8Array>} */
export async function hmacSha256(key, message) {
	const imported = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await subtle.sign('HMAC', imported, message));
}

/** @param {Uint8Array} key @param {Uint8Array} message @param {Uint8Array} mac */
export async function hmacMatches(key, message, mac) {
	return equalBytes(await hmacSha256(key, message), mac);
}

/**
 * The message a device signs to prove to the control plane that it holds its key: bound to the
 * purpose, the account-independent device id and a nonce the server chose for this one use.
 * @param {'register' | 'signal'} purpose @param {string} deviceId @param {string} nonce
 */
export function controlPlaneProof(purpose, deviceId, nonce) {
	return concat(utf8(`volt-web/1 ${purpose}`), new Uint8Array([0]), lengthPrefixed(utf8(deviceId)), lengthPrefixed(utf8(nonce)));
}
