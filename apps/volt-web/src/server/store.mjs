/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the control plane keeps: accounts, sign-in sessions, device names and public keys, pairing
// tickets and an audit trail. No chats, no code, no file names, no offers, answers or candidates.

import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL UNIQUE,
	name TEXT NOT NULL,
	google_sub TEXT,
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
	hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	device_id TEXT,
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS devices (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	public_key TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	platform TEXT,
	created_at INTEGER NOT NULL,
	last_seen_at INTEGER,
	revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS devices_user ON devices (user_id);
CREATE TABLE IF NOT EXISTS pairings (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	desktop_id TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	claimed_by TEXT,
	claimed_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	at INTEGER NOT NULL,
	user_id TEXT,
	device_id TEXT,
	source TEXT,
	event TEXT NOT NULL,
	detail TEXT
);
CREATE INDEX IF NOT EXISTS audit_user ON audit (user_id, id);
`;

/** Tokens are stored as hashes: a copy of the database signs nobody in. @param {string} token */
export function hashToken(token) {
	return createHash('sha256').update(token).digest('hex');
}

/**
 * @typedef {object} IUser
 * @property {string} id
 * @property {string} email
 * @property {string} name
 * @property {string} [googleSub]  the Google account it signs in with; unset: added by email, not signed in yet
 * @property {number} createdAt
 */

/**
 * @typedef {object} IDevice
 * @property {string} id
 * @property {string} userId
 * @property {string} publicKey  base64url of the raw P-256 point
 * @property {string} name
 * @property {'desktop' | 'browser' | 'phone' | 'tablet'} kind
 * @property {string} [platform]
 * @property {number} createdAt
 * @property {number} [lastSeenAt]
 * @property {number} [revokedAt]
 */

function toUser(row) {
	return row ? { id: row.id, email: row.email, name: row.name, ...(row.google_sub ? { googleSub: row.google_sub } : {}), createdAt: row.created_at } : undefined;
}

function toDevice(row) {
	return row ? {
		id: row.id, userId: row.user_id, publicKey: row.public_key, name: row.name, kind: row.kind,
		...(row.platform ? { platform: row.platform } : {}),
		createdAt: row.created_at,
		...(row.last_seen_at ? { lastSeenAt: row.last_seen_at } : {}),
		...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
	} : undefined;
}

export class Store {

	/** @param {string} file a path, or `:memory:` @param {() => number} [now] */
	constructor(file, now = Date.now) {
		if (file !== ':memory:') {
			mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		}
		this.now = now;
		this.db = new DatabaseSync(file);
		this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
		this.db.exec(SCHEMA);
		this.migrate();
	}

	/** Databases made when accounts had passwords: the hashes go, Google's account id comes in. */
	migrate() {
		const columns = new Set(this.db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
		if (!columns.has('google_sub')) {
			this.db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
		}
		if (columns.has('password')) {
			this.db.exec('ALTER TABLE users DROP COLUMN password');
		}
		this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users (google_sub)');
	}

	close() {
		this.db.close();
	}

	//#region Users

	/** @returns {IUser | undefined} */
	userByEmail(email) {
		return toUser(this.db.prepare('SELECT * FROM users WHERE email = ?').get(email));
	}

	/** @returns {IUser | undefined} */
	userByGoogleSub(sub) {
		return toUser(this.db.prepare('SELECT * FROM users WHERE google_sub = ?').get(sub));
	}

	/** @returns {IUser | undefined} */
	userById(id) {
		return toUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id));
	}

	countUsers() {
		return Number(this.db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
	}

	/** @param {{ id: string, email: string, name: string, googleSub?: string }} user */
	addUser(user) {
		this.db.prepare('INSERT INTO users (id, email, name, google_sub, created_at) VALUES (?, ?, ?, ?, ?)').run(user.id, user.email, user.name, user.googleSub ?? null, this.now());
	}

	/** Ties an account to the Google account that signed in to it, and keeps its name and email current. */
	linkGoogle(userId, googleSub, email, name) {
		this.db.prepare('UPDATE users SET google_sub = ?, email = ?, name = ? WHERE id = ?').run(googleSub, email, name, userId);
	}

	removeUser(userId) {
		this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
		this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
	}

	//#endregion

	//#region Sessions

	/** @param {{ token: string, userId: string, kind: 'browser' | 'device', ttlMs: number }} session */
	addSession(session) {
		const now = this.now();
		this.db.prepare('INSERT INTO sessions (hash, user_id, kind, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
			.run(hashToken(session.token), session.userId, session.kind, now, now + session.ttlMs, now);
	}

	/** The session of a token that is still valid. @param {string} token */
	session(token) {
		if (!token || token.length > 128) {
			return undefined;
		}
		const row = this.db.prepare('SELECT * FROM sessions WHERE hash = ?').get(hashToken(token));
		if (!row || row.expires_at <= this.now()) {
			return undefined;
		}
		return { hash: row.hash, userId: row.user_id, kind: row.kind, deviceId: row.device_id ?? undefined, expiresAt: row.expires_at };
	}

	bindSessionDevice(hash, deviceId) {
		this.db.prepare('UPDATE sessions SET device_id = ? WHERE hash = ?').run(deviceId, hash);
	}

	deleteSession(token) {
		this.db.prepare('DELETE FROM sessions WHERE hash = ?').run(hashToken(token));
	}

	deleteDeviceSessions(deviceId) {
		this.db.prepare('DELETE FROM sessions WHERE device_id = ?').run(deviceId);
	}

	pruneSessions() {
		this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(this.now());
		this.db.prepare('DELETE FROM pairings WHERE expires_at <= ?').run(this.now() - 24 * 60 * 60 * 1000);
	}

	//#endregion

	//#region Devices

	/** @returns {IDevice | undefined} */
	device(id) {
		return toDevice(this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id));
	}

	/** @returns {IDevice[]} */
	devicesOf(userId) {
		return this.db.prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY created_at').all(userId).map(toDevice);
	}

	/** @param {{ id: string, userId: string, publicKey: string, name: string, kind: string, platform?: string }} device */
	upsertDevice(device) {
		const now = this.now();
		this.db.prepare(`INSERT INTO devices (id, user_id, public_key, name, kind, platform, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (id) DO UPDATE SET name = excluded.name, platform = excluded.platform, last_seen_at = excluded.last_seen_at`)
			.run(device.id, device.userId, device.publicKey, device.name, device.kind, device.platform ?? null, now, now);
	}

	renameDevice(id, name) {
		this.db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(name, id);
	}

	touchDevice(id) {
		this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(this.now(), id);
	}

	revokeDevice(id) {
		this.db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(this.now(), id);
		this.deleteDeviceSessions(id);
	}

	//#endregion

	//#region Pairing tickets

	/** @param {{ id: string, userId: string, desktopId: string, ttlMs: number }} pairing */
	addPairing(pairing) {
		const now = this.now();
		this.db.prepare('INSERT INTO pairings (id, user_id, desktop_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(pairing.id, pairing.userId, pairing.desktopId, now, now + pairing.ttlMs);
		return now + pairing.ttlMs;
	}

	pairing(id) {
		const row = this.db.prepare('SELECT * FROM pairings WHERE id = ?').get(id);
		return row ? { id: row.id, userId: row.user_id, desktopId: row.desktop_id, expiresAt: row.expires_at, claimedBy: row.claimed_by ?? undefined, claimedAt: row.claimed_at ?? undefined } : undefined;
	}

	openPairings(userId) {
		return Number(this.db.prepare('SELECT COUNT(*) AS n FROM pairings WHERE user_id = ? AND claimed_by IS NULL AND expires_at > ?').get(userId, this.now()).n);
	}

	/** Marks a ticket used. True only for the first claim of a ticket that has not run out. */
	claimPairing(id, deviceId) {
		const result = this.db.prepare('UPDATE pairings SET claimed_by = ?, claimed_at = ? WHERE id = ? AND claimed_by IS NULL AND expires_at > ?').run(deviceId, this.now(), id, this.now());
		return Number(result.changes) === 1;
	}

	//#endregion

	//#region Audit

	/** @param {{ userId?: string, deviceId?: string, source?: string, event: string, detail?: string }} entry */
	audit(entry) {
		this.db.prepare('INSERT INTO audit (at, user_id, device_id, source, event, detail) VALUES (?, ?, ?, ?, ?, ?)')
			.run(this.now(), entry.userId ?? null, entry.deviceId ?? null, entry.source ?? null, entry.event, entry.detail ? entry.detail.slice(0, 300) : null);
	}

	auditOf(userId, limit = 100) {
		return this.db.prepare('SELECT at, device_id, source, event, detail FROM audit WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, Math.min(500, limit))
			.map(row => ({ at: row.at, event: row.event, ...(row.device_id ? { deviceId: row.device_id } : {}), ...(row.source ? { source: row.source } : {}), ...(row.detail ? { detail: row.detail } : {}) }));
	}

	//#endregion
}
