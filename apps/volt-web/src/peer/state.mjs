/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the desktop's peer bridge keeps on disk, readable only by the user:
//
//   identity.json   this computer's key pair (made here, never sent anywhere)
//   account.json    the control plane's address and this computer's session token for it
//   trust.json      the devices allowed to connect: their public keys, and when they paired
//   audit.log       one JSON line per pairing, connection, refusal and revocation

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { b64u, unb64u } from '../shared/bytes.mjs';
import { deviceIdOf, exportPublicKey, generateIdentity } from '../shared/identity.mjs';

const subtle = globalThis.crypto.subtle;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const AUDIT_MAX_BYTES = 4 * 1024 * 1024;

function writePrivate(file, text) {
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, text, { mode: 0o600 });
	renameSync(tmp, file);
}

function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return undefined;
	}
}

/**
 * @typedef {object} ITrustedDevice
 * @property {string} id          hash of the device's public key
 * @property {string} publicKey   base64url of the raw P-256 point
 * @property {string} name
 * @property {string} kind
 * @property {number} pairedAt
 * @property {number} [lastSeenAt]
 * @property {string} [agentDeviceId]  the entry Volt's own Devices list shows for it
 * @property {number} [revokedAt]
 */

export class PeerState {

	/** @param {string} dir */
	constructor(dir) {
		this.dir = dir;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (process.platform !== 'win32') {
			chmodSync(dir, 0o700);
		}
		this.identityFile = join(dir, 'identity.json');
		this.accountFile = join(dir, 'account.json');
		this.trustFile = join(dir, 'trust.json');
		this.auditFile = join(dir, 'audit.log');
		/** @type {ITrustedDevice[]} */
		this.trusted = readJson(this.trustFile)?.devices ?? [];
	}

	/** This computer's identity, made the first time. */
	async identity() {
		const saved = readJson(this.identityFile);
		if (saved?.privateKey && saved?.publicKey) {
			if (process.platform !== 'win32' && (statSync(this.identityFile).mode & 0o077) !== 0) {
				chmodSync(this.identityFile, 0o600);
			}
			const privateKey = await subtle.importKey('jwk', saved.privateKey, ECDSA, false, ['sign']);
			const raw = unb64u(saved.publicKey);
			return { privateKey, publicKey: raw, publicKeyText: saved.publicKey, id: await deviceIdOf(raw) };
		}
		const pair = await generateIdentity(true);
		const raw = await exportPublicKey(pair.publicKey);
		writePrivate(this.identityFile, JSON.stringify({ version: 1, publicKey: b64u(raw), privateKey: await subtle.exportKey('jwk', pair.privateKey) }));
		return this.identity();
	}

	/**
	 * The control plane (its base URL, e.g. `https://getvolt.dev/p2p`), this computer's session token
	 * for it, and whose account it is (the name and picture the account page shows).
	 * @returns {{ url: string, token: string, email: string, name?: string | null, image?: string | null, expiresAt?: number } | undefined}
	 */
	account() {
		const saved = readJson(this.accountFile);
		return saved?.url && saved?.token ? saved : undefined;
	}

	/** @param {{ url: string, token: string, email: string, name?: string | null, image?: string | null, expiresAt?: number } | undefined} account */
	setAccount(account) {
		if (account) {
			writePrivate(this.accountFile, JSON.stringify({ version: 1, ...account }));
		} else if (existsSync(this.accountFile)) {
			writePrivate(this.accountFile, '{}');
		}
	}

	//#region Trusted devices

	/** @param {string} id @returns {ITrustedDevice | undefined} */
	device(id) {
		return this.trusted.find(device => device.id === id);
	}

	devices() {
		return this.trusted.map(device => ({ ...device }));
	}

	/** @param {ITrustedDevice} device */
	trust(device) {
		this.trusted = [...this.trusted.filter(d => d.id !== device.id), device];
		this.saveTrust();
	}

	/** @param {string} id @param {Partial<ITrustedDevice>} patch */
	update(id, patch) {
		const device = this.device(id);
		if (device) {
			Object.assign(device, patch);
			this.saveTrust();
		}
	}

	/** Marks a device revoked. Its key stays on file so that it is refused by name. @param {string} id */
	revoke(id) {
		const device = this.device(id);
		if (!device || device.revokedAt) {
			return false;
		}
		device.revokedAt = Date.now();
		this.saveTrust();
		return true;
	}

	saveTrust() {
		writePrivate(this.trustFile, JSON.stringify({ version: 1, devices: this.trusted }, undefined, '\t'));
	}

	//#endregion

	/**
	 * One line in the audit log. Never a token, a key or a request body: who, what, when.
	 * @param {string} event @param {Record<string, unknown>} [detail]
	 */
	audit(event, detail = {}) {
		try {
			if (existsSync(this.auditFile) && statSync(this.auditFile).size > AUDIT_MAX_BYTES) {
				renameSync(this.auditFile, `${this.auditFile}.1`);
			}
			appendFileSync(this.auditFile, `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`, { mode: 0o600 });
		} catch {
			// the log is best effort: a full disk must not stop a session
		}
	}

	/** The last `limit` audit lines, oldest first. @param {number} [limit] */
	auditTail(limit = 200) {
		try {
			return readFileSync(this.auditFile, 'utf8').trim().split('\n').slice(-limit).map(line => JSON.parse(line));
		} catch {
			return [];
		}
	}
}
