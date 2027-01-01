/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The handshake two devices run inside a fresh data channel, before anything else is accepted.
//
// WebRTC encrypts the channel (DTLS), but the certificate fingerprints that DTLS checks travel
// through signaling, so whoever runs signaling could put itself in the middle. Each device
// therefore signs a transcript that holds BOTH fingerprints as it sees them, both device keys
// and a nonce from each side. With someone in the middle the two ends see different
// fingerprints, the transcripts differ and the signatures fail.
//
//   client  -> desktop   hello      { v, deviceId, publicKey, nonce, name, kind, pairId? }
//   desktop -> client    challenge  { deviceId, publicKey, nonce, sig }
//   client  -> desktop   auth       { sig, pairProof?, wantGrant? }
//   desktop -> client    ready      { name, grant? }      or   denied { code, message }
//
// A device the desktop already trusts is known by its key. A new one must also show `pairProof`,
// an HMAC of the transcript under the one-time secret in the QR code: proof that it saw the
// desktop's screen. The secret never leaves the two devices.

import { concat, lengthPrefixed, unb64u, utf8 } from './bytes.mjs';
import { DEVICE_ID_PATTERN, PUBLIC_KEY_BYTES, sha256 } from './identity.mjs';

export const PEER_PROTOCOL_VERSION = 1;
/** The data channel both ends speak on. Text messages are the handshake and control; binary ones are mux frames. */
export const PEER_CHANNEL_LABEL = 'volt-peer/1';
export const NONCE_BYTES = 32;
export const PAIR_SECRET_BYTES = 32;
/** How long a QR code can be used. */
export const PAIRING_TTL_MS = 5 * 60_000;
/** The handshake must finish within this long of the channel opening. */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * The SHA-256 certificate fingerprint of an SDP, as 32 bytes. Throws when the SDP has none or
 * more than one distinct value: a description that offers two certificates is not one this
 * protocol can bind to.
 * @param {string} sdp @returns {Uint8Array}
 */
export function sdpFingerprint(sdp) {
	const found = new Set();
	for (const match of String(sdp).matchAll(/^a=fingerprint:sha-256\s+([0-9A-Fa-f:]+)\s*$/gim)) {
		found.add(match[1].replace(/:/g, '').toUpperCase());
	}
	if (found.size !== 1) {
		throw new Error(found.size ? 'the description names more than one certificate' : 'the description has no sha-256 certificate fingerprint');
	}
	const hex = [...found][0];
	if (hex.length !== 64) {
		throw new Error('the certificate fingerprint is not 32 bytes');
	}
	const out = new Uint8Array(32);
	for (let i = 0; i < 32; i++) {
		out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

/** A fingerprint given as `AA:BB:..` or plain hex, as 32 bytes. @param {string} value */
export function fingerprintBytes(value) {
	return sdpFingerprint(`a=fingerprint:sha-256 ${value}`);
}

/**
 * @typedef {object} ITranscriptParts
 * @property {string} desktopId
 * @property {string} clientId
 * @property {Uint8Array} desktopKey   raw public key of the desktop
 * @property {Uint8Array} clientKey    raw public key of the client
 * @property {Uint8Array} desktopFingerprint  the desktop's DTLS certificate, as the signer sees it
 * @property {Uint8Array} clientFingerprint   the client's DTLS certificate, as the signer sees it
 * @property {Uint8Array} clientNonce
 * @property {Uint8Array} desktopNonce
 */

/** @param {ITranscriptParts} parts @returns {Promise<Uint8Array>} 32 bytes */
export async function transcriptHash(parts) {
	if (parts.desktopKey.length !== PUBLIC_KEY_BYTES || parts.clientKey.length !== PUBLIC_KEY_BYTES) {
		throw new Error('bad public key');
	}
	if (parts.desktopFingerprint.length !== 32 || parts.clientFingerprint.length !== 32) {
		throw new Error('bad fingerprint');
	}
	if (parts.clientNonce.length !== NONCE_BYTES || parts.desktopNonce.length !== NONCE_BYTES) {
		throw new Error('bad nonce');
	}
	return sha256(concat(
		utf8('volt-peer/1 handshake'), new Uint8Array([0]),
		lengthPrefixed(utf8(parts.desktopId)), lengthPrefixed(utf8(parts.clientId)),
		lengthPrefixed(parts.desktopKey), lengthPrefixed(parts.clientKey),
		lengthPrefixed(parts.desktopFingerprint), lengthPrefixed(parts.clientFingerprint),
		lengthPrefixed(parts.clientNonce), lengthPrefixed(parts.desktopNonce),
	));
}

/** What the desktop signs. @param {Uint8Array} transcript */
export function desktopSigned(transcript) {
	return concat(utf8('volt-peer/1 desktop'), new Uint8Array([0]), transcript);
}

/** What the client signs. @param {Uint8Array} transcript */
export function clientSigned(transcript) {
	return concat(utf8('volt-peer/1 client'), new Uint8Array([0]), transcript);
}

/** What the pairing proof authenticates: this handshake, and this ticket. @param {Uint8Array} transcript @param {string} pairId */
export function pairProofInput(transcript, pairId) {
	return concat(utf8('volt-peer/1 pair'), new Uint8Array([0]), transcript, lengthPrefixed(utf8(pairId)));
}

const NAME_MAX = 80;

/** A device name as shown in lists: printable, one line, bounded. @param {unknown} value @param {string} fallback */
export function cleanName(value, fallback) {
	// eslint-disable-next-line no-control-regex
	const text = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '';
	return text || fallback;
}

/**
 * Checks the shape of a `hello`. Returns the parsed fields or throws with a short reason.
 * @param {unknown} message
 */
export function parseHello(message) {
	const m = /** @type {Record<string, unknown>} */ (message ?? {});
	if (m.t !== 'hello' || m.v !== PEER_PROTOCOL_VERSION) {
		throw new Error('unsupported protocol version');
	}
	if (typeof m.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(m.deviceId)) {
		throw new Error('bad device id');
	}
	const publicKey = unb64u(String(m.publicKey ?? ''));
	const nonce = unb64u(String(m.nonce ?? ''));
	if (publicKey.length !== PUBLIC_KEY_BYTES || nonce.length !== NONCE_BYTES) {
		throw new Error('bad key or nonce');
	}
	const pairId = typeof m.pairId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(m.pairId) ? m.pairId : undefined;
	return {
		deviceId: m.deviceId,
		publicKey,
		nonce,
		name: cleanName(m.name, 'Device'),
		kind: m.kind === 'phone' || m.kind === 'tablet' ? m.kind : 'browser',
		pairId,
	};
}

/**
 * The pairing link a QR code holds. Everything after `#` stays in the browser: the control
 * plane never sees the secret or the desktop's key.
 * @param {string} pageUrl  the page that takes the ticket: `<origin>/pair` on a Volt Web server,
 *   `https://getvolt.dev/connect` on the site (the control plane's `pairUrl`)
 * @param {{ desktopId: string, desktopKey: string, pairId: string, secret: string, name: string }} ticket
 */
export function pairingLink(pageUrl, ticket) {
	const params = new URLSearchParams({ v: String(PEER_PROTOCOL_VERSION), d: ticket.desktopId, k: ticket.desktopKey, p: ticket.pairId, s: ticket.secret, n: ticket.name });
	return `${pageUrl.replace(/[#?].*$/, '').replace(/\/+$/, '')}#${params.toString()}`;
}

/**
 * Reads a pairing link's fragment. Undefined for anything that is not one.
 * @param {string} fragment with or without the leading `#`
 */
export function parsePairingFragment(fragment) {
	const params = new URLSearchParams(String(fragment).replace(/^#/, ''));
	const desktopId = params.get('d') ?? '';
	const desktopKey = params.get('k') ?? '';
	const pairId = params.get('p') ?? '';
	const secret = params.get('s') ?? '';
	if (params.get('v') !== String(PEER_PROTOCOL_VERSION) || !DEVICE_ID_PATTERN.test(desktopId) || !/^[A-Za-z0-9_-]{16,64}$/.test(pairId)) {
		return undefined;
	}
	try {
		if (unb64u(desktopKey).length !== PUBLIC_KEY_BYTES || unb64u(secret).length !== PAIR_SECRET_BYTES) {
			return undefined;
		}
	} catch {
		return undefined;
	}
	return { desktopId, desktopKey, pairId, secret, name: cleanName(params.get('n'), 'Your computer') };
}
