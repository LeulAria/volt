/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LibsqlStore } from '../src/libsqlStore.mjs';
import { createRelayHandler } from '../src/server.mjs';

/**
 * Volt Relay as one Vercel function: vercel.json sends every path here, and the relay's own
 * router takes it from there. The state is in a libSQL database (Turso), since a function has
 * no disk and several instances run at once. See DEPLOY-VERCEL.md.
 */

const number = (name, fallback) => {
	const value = Number(process.env[name]);
	return Number.isFinite(value) && value > 0 ? value : fallback;
};

let handler;

function relayHandler() {
	handler ??= (async () => {
		const url = process.env.TURSO_DATABASE_URL ?? process.env.VOLT_RELAY_DB;
		if (!url) {
			throw new Error('TURSO_DATABASE_URL is not set: the relay needs a libSQL database on Vercel.');
		}
		if (!process.env.VOLT_RELAY_ADMIN_TOKEN) {
			throw new Error('VOLT_RELAY_ADMIN_TOKEN is not set: on Vercel the admin token comes from the environment.');
		}
		return createRelayHandler({
			store: new LibsqlStore({ url, authToken: process.env.TURSO_AUTH_TOKEN ?? process.env.VOLT_RELAY_DB_TOKEN }),
			publicUrl: process.env.VOLT_RELAY_PUBLIC_URL,
			enrollKey: process.env.VOLT_RELAY_ENROLL_KEY,
			holdDays: number('VOLT_RELAY_HOLD_DAYS', 7),
			name: process.env.VOLT_RELAY_NAME,
			trustProxy: true,
			// Vercel refuses request bodies over about 4.5 MB before they reach the function.
			maxBlobBytes: Math.floor(number('VOLT_RELAY_MAX_BLOB_MB', 4) * 1024 * 1024),
			// Long polls and runner claims answer within this, well inside the function's time limit.
			maxWaitMs: number('VOLT_RELAY_MAX_WAIT_SEC', 25) * 1000,
			// An event stream ends before `maxDuration` (vercel.json) cuts it; Volt resumes from its last event.
			streamMaxMs: number('VOLT_RELAY_STREAM_SEC', 240) * 1000,
			pollIntervalMs: number('VOLT_RELAY_POLL_MS', 1000),
		});
	})();
	// A failed start (database unreachable) is tried again by the next request.
	handler.catch(() => {
		handler = undefined;
	});
	return handler;
}

export default async function relay(req, res) {
	let ready;
	try {
		ready = await relayHandler();
	} catch (err) {
		console.error('[relay] could not start:', err);
		const body = JSON.stringify({ error: `The relay could not start: ${err.message}` });
		res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
		res.end(body);
		return;
	}
	// vercel.json rewrites every path to this function and passes the path asked for as `__path`.
	const url = new URL(req.url ?? '/', 'http://relay');
	const asked = url.searchParams.get('__path');
	if (asked !== null) {
		url.searchParams.delete('__path');
		const query = url.searchParams.toString();
		req.url = `${asked.startsWith('/') ? asked : `/${asked}`}${query ? `?${query}` : ''}`;
	}
	await ready.serve(req, res);
}
