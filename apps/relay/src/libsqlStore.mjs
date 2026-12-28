/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { normalizeState } from './store.mjs';
import { HttpError, randomToken, readBody } from './util.mjs';

/** Side data (blobs, delivery bodies, logs) is stored in rows of at most this many bytes. */
const CHUNK_BYTES = 1024 * 1024;
/** Events kept for `?after=` catch-up; older cursors get a `resync`. */
const EVENTS_KEPT = 2000;
/** How often a change is replayed when another instance wrote first. */
const MAX_ATTEMPTS = 10;

/**
 * True in the statements of a batch only when that batch's own write of the state row went
 * through: the row then carries the batch's one-time mark.
 */
const GUARD = '(SELECT writer FROM meta WHERE id = 1) = ?';

const SCHEMA = [
	'CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, seq INTEGER NOT NULL, json TEXT NOT NULL, writer TEXT)',
	'CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, data TEXT NOT NULL)',
	'CREATE TABLE IF NOT EXISTS chunks (n INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, data BLOB NOT NULL)',
	'CREATE INDEX IF NOT EXISTS chunks_path ON chunks (path, n)',
	'CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
	`INSERT OR IGNORE INTO meta (id, version, seq, json) VALUES (1, 0, 0, '{}')`,
];

class Conflict extends Error { }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The relay's state in a libSQL database (Turso, or a local `file:` database), for hosts with no
 * disk and several instances at once (Vercel).
 *
 * The state is one JSON row with a version. Every request runs as a {@link transaction}: read
 * the row if its version moved, run the handler on that copy, then write the row back only if
 * the version is still the one that was read (compare-and-swap). When another instance wrote
 * first, the copy is thrown away and the handler runs again on the new state. Events, side files
 * and blobs written by the handler are held back and go into the same atomic batch, so a replayed
 * handler leaves nothing behind. Events get their sequence number from the state row, so a
 * `?after=` cursor means the same on every instance.
 */
export class LibsqlStore {

	transactional = true;

	constructor({ url, authToken, client }) {
		this.url = url;
		this.authToken = authToken;
		this.client = client;
		this.state = undefined;
		this.version = -1;
		this.pending = undefined;
		this.queue = Promise.resolve();
		this.saving = undefined;
	}

	async open() {
		if (!this.client) {
			if (!this.url) {
				throw new Error('The relay database has no URL: set TURSO_DATABASE_URL (libsql://… or file:…).');
			}
			if (this.url.startsWith('file:')) {
				const { createClient } = await import('@libsql/client');
				this.client = createClient({ url: this.url });
				// Several processes may share a local database file (tests, a dev relay).
				await this.client.execute('PRAGMA busy_timeout = 5000').catch(() => undefined);
				await this.client.execute('PRAGMA journal_mode = WAL').catch(() => undefined);
			} else {
				const { createClient } = await import('@libsql/client/web');
				this.client = createClient({ url: this.url, authToken: this.authToken });
			}
		}
		await this.exec(() => this.client.batch(SCHEMA, 'write'));
		await this.refresh();
		return this.state;
	}

	close() {
		this.client?.close();
	}

	/** Runs a database call again when a local database file is briefly locked by another writer. */
	async exec(run) {
		for (let attempt = 0; ; attempt++) {
			try {
				return await run();
			} catch (err) {
				if (attempt >= 5 || !/SQLITE_BUSY|database is locked/i.test(`${err?.code} ${err?.message}`)) {
					throw err;
				}
				await sleep(20 + Math.random() * 60 * (attempt + 1));
			}
		}
	}

	/** Reads the state row, unless this instance already holds its current version. */
	async refresh() {
		const result = await this.exec(() => this.client.execute({ sql: 'SELECT version, CASE WHEN version <> ? THEN json END AS json FROM meta WHERE id = 1', args: [this.version] }));
		const row = result.rows[0];
		if (row.json !== null && row.json !== undefined) {
			this.state = normalizeState(JSON.parse(String(row.json)));
			this.version = Number(row.version);
		}
	}

	/**
	 * Runs `fn` on the current state and writes what it changed, replaying it when another
	 * instance wrote first. One at a time per instance. An {@link HttpError} thrown by `fn` still
	 * commits (a refused pairing counts its failure) and is then rethrown; any other error
	 * discards the changes.
	 */
	transaction(fn) {
		const run = this.queue.then(() => this.runTransaction(fn));
		this.queue = run.catch(() => undefined);
		return run;
	}

	async runTransaction(fn) {
		for (let attempt = 1; ; attempt++) {
			await this.refresh();
			const pending = this.pending = { events: [], ops: [], dirty: false };
			let result;
			let failure;
			try {
				result = await fn();
			} catch (err) {
				if (!(err instanceof HttpError)) {
					this.pending = undefined;
					this.version = -1;
					throw err;
				}
				failure = err;
			}
			this.pending = undefined;
			if (pending.dirty || pending.events.length || pending.ops.length) {
				try {
					await this.commit(pending);
				} catch (err) {
					this.version = -1;
					if (!(err instanceof Conflict)) {
						throw err;
					}
					if (attempt >= MAX_ATTEMPTS) {
						throw new HttpError(503, 'The relay is busy; try again.', { 'retry-after': '1' });
					}
					await sleep(Math.random() * 25 * attempt);
					continue;
				}
			} else if (failure) {
				// It may have changed the copy without saving: read it again next time.
				this.version = -1;
			}
			if (failure) {
				throw failure;
			}
			return result;
		}
	}

	async commit(pending) {
		const next = this.version + 1;
		const mark = crypto.randomUUID();
		const statements = [{ sql: 'UPDATE meta SET version = ?, seq = ?, json = ?, writer = ? WHERE id = 1 AND version = ?', args: [next, this.state.seq, JSON.stringify(this.state), mark, this.version] }];
		for (const event of pending.events) {
			statements.push({ sql: `INSERT INTO events (seq, data) SELECT ?, ? WHERE ${GUARD}`, args: [event.seq, JSON.stringify(event), mark] });
		}
		for (const op of pending.ops) {
			if (op.kind !== 'append') {
				statements.push({ sql: `DELETE FROM chunks WHERE path = ? AND ${GUARD}`, args: [op.path, mark] });
			}
			for (const chunk of op.chunks ?? []) {
				statements.push({ sql: `INSERT INTO chunks (path, data) SELECT ?, ? WHERE ${GUARD}`, args: [op.path, chunk, mark] });
			}
		}
		const last = pending.events.at(-1)?.seq ?? 0;
		if (last > EVENTS_KEPT && pending.events.some(event => event.seq % 100 === 0)) {
			statements.push({ sql: `DELETE FROM events WHERE seq <= ? AND ${GUARD}`, args: [last - EVENTS_KEPT, mark] });
		}
		const results = await this.exec(() => this.client.batch(statements, 'write'));
		if (results[0].rowsAffected !== 1) {
			throw new Conflict();
		}
		this.version = next;
	}

	inTransaction(what) {
		if (!this.pending) {
			throw new Error(`[relay] ${what} outside a transaction: wrap the call in relay.run(() => …).`);
		}
		return this.pending;
	}

	/** Marks the state changed; it is written when the transaction ends. */
	save() {
		this.inTransaction('save()').dirty = true;
		return Promise.resolve();
	}

	//#region Side files

	async writeFile(relative, data) {
		this.inTransaction('writeFile()').ops.push({ kind: 'write', path: relative, chunks: split(data, true) });
	}

	async appendText(relative, text) {
		this.inTransaction('appendText()').ops.push({ kind: 'append', path: relative, chunks: split(text) });
	}

	async removeFile(relative) {
		if (this.pending) {
			this.pending.ops.push({ kind: 'remove', path: relative });
		} else {
			await this.exec(() => this.client.execute({ sql: 'DELETE FROM chunks WHERE path = ?', args: [relative] }));
		}
	}

	async readBuffer(relative) {
		const result = await this.exec(() => this.client.execute({ sql: 'SELECT data FROM chunks WHERE path = ? ORDER BY n', args: [relative] }));
		if (!result.rows.length) {
			throw Object.assign(new Error(`No such file: ${relative}`), { code: 'ENOENT' });
		}
		return Buffer.concat(result.rows.map(row => toBuffer(row.data)));
	}

	async readText(relative) {
		return (await this.readBuffer(relative)).toString('utf8');
	}

	/** A stream of a side file, one stored row at a time. */
	readStream(relative) {
		const store = this;
		return Readable.from((async function* () {
			const index = await store.exec(() => store.client.execute({ sql: 'SELECT n FROM chunks WHERE path = ? ORDER BY n', args: [relative] }));
			for (const row of index.rows) {
				const chunk = await store.exec(() => store.client.execute({ sql: 'SELECT data FROM chunks WHERE n = ?', args: [row.n] }));
				if (chunk.rows[0]) {
					yield toBuffer(chunk.rows[0].data);
				}
			}
		})());
	}

	/** Stores a request body as a side file; the body is held in memory, so `limit` must be small. */
	async writeStream(relative, req, limit) {
		let body;
		try {
			body = await readBody(req, limit);
		} catch (err) {
			throw err instanceof HttpError && err.status === 413 ? new HttpError(413, `Blobs are limited to ${limit} bytes on this relay.`) : err;
		}
		await this.writeFile(relative, body);
		return { size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
	}

	//#endregion

	/** The admin token: `VOLT_RELAY_ADMIN_TOKEN`, else one made once and kept in the database. */
	async adminToken() {
		if (process.env.VOLT_RELAY_ADMIN_TOKEN) {
			return process.env.VOLT_RELAY_ADMIN_TOKEN;
		}
		await this.exec(() => this.client.execute({ sql: `INSERT OR IGNORE INTO kv (key, value) VALUES ('admin-token', ?)`, args: [`vra_${randomToken(24)}`] }));
		const result = await this.exec(() => this.client.execute(`SELECT value FROM kv WHERE key = 'admin-token'`));
		return String(result.rows[0].value);
	}

	//#region Events

	/** Records an event; it is written, with the state, when the transaction ends. */
	emit(type, id, data) {
		const pending = this.inTransaction('emit()');
		const event = { seq: ++this.state.seq, at: Date.now(), type, id, data };
		pending.events.push(event);
		return event;
	}

	/**
	 * Events after `after` and the newest sequence number, read from the database (so events of
	 * other instances are seen). `events` is `undefined` when the cursor is older than what is
	 * kept: the client must re-read its lists.
	 */
	async readEvents(after) {
		const [meta, rows, oldest] = await this.exec(() => this.client.batch([
			'SELECT seq FROM meta WHERE id = 1',
			{ sql: `SELECT data FROM events WHERE seq > ? ORDER BY seq LIMIT ${EVENTS_KEPT}`, args: [after] },
			'SELECT MIN(seq) AS first FROM events',
		], 'read'));
		const seq = Number(meta.rows[0]?.seq ?? 0);
		if (after >= seq) {
			return { events: [], seq };
		}
		const first = oldest.rows[0]?.first;
		if (first === null || first === undefined || Number(first) > after + 1) {
			return { events: undefined, seq };
		}
		return { events: rows.rows.map(row => JSON.parse(String(row.data))), seq };
	}

	/** No in-process listeners: other instances write events too, so readers poll {@link readEvents}. */
	subscribe() {
		return () => undefined;
	}

	//#endregion
}

function split(data, keepEmpty = false) {
	const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
	const chunks = keepEmpty && !buffer.length ? [buffer] : [];
	for (let offset = 0; offset < buffer.length; offset += CHUNK_BYTES) {
		chunks.push(buffer.subarray(offset, offset + CHUNK_BYTES));
	}
	return chunks;
}

function toBuffer(value) {
	if (Buffer.isBuffer(value)) {
		return value;
	}
	if (value instanceof ArrayBuffer) {
		return Buffer.from(value);
	}
	if (ArrayBuffer.isView(value)) {
		return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
	}
	return Buffer.from(String(value ?? ''), 'utf8');
}
