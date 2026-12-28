/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HttpError, randomToken } from './util.mjs';

export const STATE_VERSION = 1;
/** Events kept in memory for `?after=` catch-up; older cursors get a `resync`. */
const EVENT_BUFFER = 2000;

/** A state read from disk or a database, with every list present. */
export function normalizeState(state) {
	return {
		version: STATE_VERSION,
		relayId: state?.relayId,
		seq: state?.seq ?? 0,
		devices: state?.devices ?? [],
		pairings: state?.pairings ?? [],
		hooks: state?.hooks ?? [],
		deliveries: state?.deliveries ?? [],
		machines: state?.machines ?? [],
		tasks: state?.tasks ?? [],
		blobs: state?.blobs ?? [],
	};
}

/**
 * The relay's state: one JSON file written atomically (temp file, fsync, rename) after every
 * change, plus side files for big things (delivery bodies, task logs, blobs). A change resolves
 * only once it is on disk, so a webhook answered 202 survives a crash or a container restart.
 */
export class Store {

	/** One process owns the files, so changes need no compare-and-swap (see LibsqlStore). */
	transactional = false;

	constructor(dir) {
		this.dir = path.resolve(dir);
		this.file = path.join(this.dir, 'state.json');
		this.state = undefined;
		this.events = [];
		this.listeners = new Set();
		this.saving = undefined;
		this.dirty = false;
	}

	load() {
		for (const sub of ['', 'blobs', 'deliveries', 'logs']) {
			fs.mkdirSync(path.join(this.dir, sub), { recursive: true });
		}
		let state;
		try {
			state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
		} catch (err) {
			if (err.code !== 'ENOENT') {
				const broken = `${this.file}.broken-${Date.now()}`;
				fs.copyFileSync(this.file, broken);
				console.error(`[relay] state.json was unreadable; kept a copy at ${broken} and started fresh.`);
			}
		}
		this.state = normalizeState(state);
		return this.state;
	}

	async open() {
		return this.state ?? this.load();
	}

	close() { }

	/** Runs `fn` on the state. The file store has one writer, so this is just the call. */
	async transaction(fn) {
		return fn();
	}

	/** The admin token: `VOLT_RELAY_ADMIN_TOKEN`, else one made once and kept in `<data>/admin-token`. */
	async adminToken() {
		if (process.env.VOLT_RELAY_ADMIN_TOKEN) {
			return process.env.VOLT_RELAY_ADMIN_TOKEN;
		}
		const file = this.path('admin-token');
		try {
			return fs.readFileSync(file, 'utf8').trim();
		} catch {
			const token = `vra_${randomToken(24)}`;
			fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
			return token;
		}
	}

	/** Writes the state; concurrent calls coalesce into at most one more write. */
	save() {
		this.dirty = true;
		if (!this.saving) {
			this.saving = (async () => {
				while (this.dirty) {
					this.dirty = false;
					await this.writeNow();
				}
			})().finally(() => {
				this.saving = undefined;
			});
		}
		return this.saving;
	}

	async writeNow() {
		const tmp = `${this.file}.tmp`;
		const handle = await fsp.open(tmp, 'w', 0o600);
		try {
			await handle.writeFile(JSON.stringify(this.state));
			await handle.sync();
		} finally {
			await handle.close();
		}
		await fsp.rename(tmp, this.file);
	}

	/** Durable write of a side file (same temp + fsync + rename dance). */
	async writeFile(relative, data) {
		const target = path.join(this.dir, relative);
		const tmp = `${target}.tmp`;
		const handle = await fsp.open(tmp, 'w', 0o600);
		try {
			await handle.writeFile(data);
			await handle.sync();
		} finally {
			await handle.close();
		}
		await fsp.rename(tmp, target);
	}

	path(relative) {
		return path.join(this.dir, relative);
	}

	async removeFile(relative) {
		await fsp.rm(path.join(this.dir, relative), { force: true });
	}

	readText(relative) {
		return fsp.readFile(path.join(this.dir, relative), 'utf8');
	}

	appendText(relative, text) {
		return fsp.appendFile(path.join(this.dir, relative), text);
	}

	readStream(relative) {
		return fs.createReadStream(path.join(this.dir, relative));
	}

	/** Streams a request body into a side file; returns its size and SHA-256. */
	async writeStream(relative, req, limit) {
		const hash = crypto.createHash('sha256');
		let size = 0;
		req.on('data', chunk => {
			size += chunk.length;
			hash.update(chunk);
			if (size > limit) {
				req.destroy(new HttpError(413, `Blobs are limited to ${limit} bytes.`));
			}
		});
		await pipeline(req, fs.createWriteStream(path.join(this.dir, relative), { mode: 0o600 }));
		return { size, sha256: hash.digest('hex') };
	}

	//#region Events

	/** Records an event; listeners (SSE streams, long polls) get it right away. */
	emit(type, id, data) {
		const event = { seq: ++this.state.seq, at: Date.now(), type, id, data };
		this.events.push(event);
		if (this.events.length > EVENT_BUFFER) {
			this.events.splice(0, this.events.length - EVENT_BUFFER);
		}
		for (const listener of this.listeners) {
			listener(event);
		}
		return event;
	}

	/**
	 * Events after `after`, or `undefined` when the cursor is older than the buffer (or from a
	 * previous run of the relay): the client must re-read its lists.
	 */
	eventsAfter(after) {
		if (after >= this.state.seq) {
			return [];
		}
		const first = this.events[0];
		if (!first || first.seq > after + 1) {
			return undefined;
		}
		return this.events.filter(event => event.seq > after);
	}

	/** {@link eventsAfter} with the newest sequence number: the shape both stores share. */
	async readEvents(after) {
		return { events: this.eventsAfter(after), seq: this.state.seq };
	}

	subscribe(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	//#endregion
}
