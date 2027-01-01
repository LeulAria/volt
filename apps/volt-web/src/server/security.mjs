/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Rate limits, TURN credentials and tokens for the control plane.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** @param {unknown} value */
export function normalizeEmail(value) {
	const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
	return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}

//#region Rate limits

/**
 * Events counted per key within a sliding window. Bounded: an address flood forgets the oldest
 * key first rather than growing.
 */
export class RateLimiter {

	/** @param {{ limit: number, windowMs: number, maxKeys?: number, now?: () => number }} options */
	constructor(options) {
		this.options = options;
		/** @type {Map<string, number[]>} */
		this.hits = new Map();
	}

	recent(key) {
		const since = (this.options.now ?? Date.now)() - this.options.windowMs;
		const hits = (this.hits.get(key) ?? []).filter(at => at > since);
		if (hits.length) {
			this.hits.set(key, hits);
		} else {
			this.hits.delete(key);
		}
		return hits;
	}

	/** Whether `key` is over its limit now. */
	blocked(key) {
		return this.recent(key).length >= this.options.limit;
	}

	/** Seconds until `key` may try again. */
	retryAfter(key) {
		const hits = this.recent(key);
		if (hits.length < this.options.limit) {
			return 0;
		}
		return Math.max(1, Math.ceil((hits[hits.length - this.options.limit] + this.options.windowMs - (this.options.now ?? Date.now)()) / 1000));
	}

	/** Counts one event for `key`. */
	hit(key) {
		const hits = this.recent(key);
		hits.push((this.options.now ?? Date.now)());
		this.hits.delete(key);
		this.hits.set(key, hits);
		const max = this.options.maxKeys ?? 20_000;
		while (this.hits.size > max) {
			this.hits.delete(this.hits.keys().next().value);
		}
	}

	/** Counts one event; true when the key was already at its limit (the event is refused). */
	take(key) {
		if (this.blocked(key)) {
			return false;
		}
		this.hit(key);
		return true;
	}

	clear(key) {
		this.hits.delete(key);
	}
}

//#endregion

//#region TURN

/**
 * Short-lived TURN credentials (the "REST API" scheme coturn's `use-auth-secret` checks): the
 * username holds the expiry, the password is an HMAC of it under a secret only the control plane
 * and the TURN server know. Nothing to store, nothing to revoke: they run out.
 * @param {string} secret @param {string} userId @param {number} ttlSeconds @param {number} nowMs
 */
export function turnCredentials(secret, userId, ttlSeconds, nowMs) {
	const username = `${Math.floor(nowMs / 1000) + ttlSeconds}:${userId}`;
	return { username, credential: createHmac('sha1', secret).update(username).digest('base64') };
}

//#endregion

/** @param {number} [bytes] */
export function newToken(bytes = 32) {
	return randomBytes(bytes).toString('base64url');
}

/** @param {string} a @param {string} b */
export function secretsEqual(a, b) {
	const left = Buffer.from(String(a));
	const right = Buffer.from(String(b));
	return left.length === right.length && timingSafeEqual(left, right);
}
