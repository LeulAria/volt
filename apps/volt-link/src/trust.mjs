/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Who may connect: trust.json (0600), the run-only `--trust` entries, single-use invites and
// the pairing rate limit.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, normalizeId, writePrivateFile } from './endpoint.mjs';

export const GRANTS = ['volt', 'ssh', 'ports'];
export const MIN_SECRET_CHARS = 22;
export const PAIR_MAX_FAILURES = 5;
export const PAIR_WINDOW_MS = 10 * 60 * 1000;

/** The known grants of `value`, in a fixed order; `['volt']` when none is given. */
export function cleanGrants(value) {
	const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
	const set = new Set(list.map(g => String(g).trim()).filter(g => GRANTS.includes(g)));
	if (set.size === 0) { set.add('volt'); }
	return GRANTS.filter(g => set.has(g));
}

/** A display label: printable, one line, at most 64 characters. */
export function cleanLabel(value, fallback = '') {
	const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64);
	return text || fallback;
}

/** Parses a `--trust ID[:grant,grant]` value. */
export function parseTrustFlag(text) {
	const value = String(text);
	const colon = value.indexOf(':');
	const id = normalizeId(colon === -1 ? value : value.slice(0, colon));
	return { id, label: '', grants: cleanGrants(colon === -1 ? [] : value.slice(colon + 1)), addedAt: 0 };
}

export class TrustStore {
	/** @param {string} dir state folder @param {Array<{id,label,grants}>} runOnly `--trust` entries */
	constructor(dir, runOnly = []) {
		this.file = path.join(ensureDir(dir), 'trust.json');
		this.runOnly = new Map(runOnly.map(p => [p.id, p]));
		this.peers = new Map();
		this.load();
	}

	load() {
		let text;
		try {
			text = fs.readFileSync(this.file, 'utf8');
		} catch (err) {
			if (err.code === 'ENOENT') { return; }
			throw new Error(`cannot read trust.json: ${err.code ?? 'error'}`);
		}
		if ((fs.statSync(this.file).mode & 0o077) !== 0) { fs.chmodSync(this.file, 0o600); }
		let data;
		try { data = JSON.parse(text); } catch { throw new Error('trust.json is not valid JSON'); }
		for (const peer of Array.isArray(data?.peers) ? data.peers : []) {
			try {
				const id = normalizeId(peer.id);
				this.peers.set(id, { id, label: cleanLabel(peer.label), grants: cleanGrants(peer.grants), addedAt: Number(peer.addedAt) || 0 });
			} catch { /* skip a damaged entry */ }
		}
	}

	save() {
		writePrivateFile(this.file, JSON.stringify({ peers: [...this.peers.values()] }, null, '\t') + '\n');
	}

	/** The trust entry of `id` (stored first, then run-only), or undefined. */
	get(id) {
		return this.peers.get(id) ?? this.runOnly.get(id);
	}

	/** Adds or replaces a stored peer and writes trust.json. */
	add(id, label, grants) {
		const entry = { id: normalizeId(id), label: cleanLabel(label), grants: cleanGrants(grants), addedAt: Date.now() };
		this.peers.set(entry.id, entry);
		this.save();
		return entry;
	}

	/** Removes `id` from trust.json and from the run-only list. True when it was known. */
	remove(id) {
		const stored = this.peers.delete(id);
		const run = this.runOnly.delete(id);
		if (stored) { this.save(); }
		return stored || run;
	}

	list() {
		const out = new Map(this.runOnly);
		for (const [id, peer] of this.peers) { out.set(id, peer); }
		return [...out.values()];
	}
}

const digest = text => crypto.createHash('sha256').update(String(text), 'utf8').digest();

/** Single-use invites. Only the SHA-256 of each secret is kept in memory. */
export class Invites {
	constructor() {
		/** @type {Array<{hash: Buffer, expiresAt: number, label: string, grants: string[]}>} */
		this.items = [];
	}

	/** Registers an invite. Throws when the secret is too weak or it is already expired. */
	add({ secret, expiresAt, label, grants }, now = Date.now()) {
		if (typeof secret !== 'string' || secret.length < MIN_SECRET_CHARS || secret.length > 256 || !/^[A-Za-z0-9_-]+$/.test(secret)) {
			throw new Error(`invite secret must be at least ${MIN_SECRET_CHARS} base64url characters`);
		}
		const until = Number(expiresAt);
		if (!Number.isFinite(until) || until <= now) { throw new Error('invite expiresAt must be a future time in ms'); }
		this.prune(now);
		if (this.items.length >= 64) { throw new Error('too many open invites'); }
		const hash = digest(secret);
		if (this.items.some(i => crypto.timingSafeEqual(i.hash, hash))) { return; }
		this.items.push({ hash, expiresAt: until, label: cleanLabel(label), grants: cleanGrants(grants) });
	}

	prune(now = Date.now()) {
		this.items = this.items.filter(i => i.expiresAt > now);
	}

	/**
	 * Takes the live invite matching `secret`, or returns undefined. The compare is constant-time
	 * (timingSafeEqual on SHA-256 digests) and visits every invite, whether or not one matched.
	 */
	redeem(secret, now = Date.now()) {
		const hash = digest(typeof secret === 'string' ? secret : '');
		let found = -1;
		for (let i = 0; i < this.items.length; i++) {
			const match = crypto.timingSafeEqual(this.items[i].hash, hash);
			if (match && this.items[i].expiresAt > now) { found = i; }
		}
		if (found === -1) { this.prune(now); return undefined; }
		const [invite] = this.items.splice(found, 1);
		this.prune(now);
		return invite;
	}
}

/** 5 failed pair attempts from one source within 10 minutes: that source is refused for 10 minutes. */
export class PairLimiter {
	constructor(max = PAIR_MAX_FAILURES, windowMs = PAIR_WINDOW_MS) {
		this.max = max;
		this.windowMs = windowMs;
		this.sources = new Map();
	}

	blocked(source, now = Date.now()) {
		const entry = this.sources.get(source);
		if (!entry) { return false; }
		if (entry.blockedUntil > now) { return true; }
		entry.failures = entry.failures.filter(t => t > now - this.windowMs);
		if (entry.failures.length === 0) { this.sources.delete(source); }
		return false;
	}

	fail(source, now = Date.now()) {
		if (this.sources.size > 10000) {
			for (const [key, entry] of this.sources) {
				if (entry.blockedUntil <= now && !entry.failures.some(t => t > now - this.windowMs)) { this.sources.delete(key); }
			}
		}
		const entry = this.sources.get(source) ?? { failures: [], blockedUntil: 0 };
		entry.failures = entry.failures.filter(t => t > now - this.windowMs);
		entry.failures.push(now);
		if (entry.failures.length >= this.max) {
			entry.blockedUntil = now + this.windowMs;
			entry.failures = [];
		}
		this.sources.set(source, entry);
	}
}
