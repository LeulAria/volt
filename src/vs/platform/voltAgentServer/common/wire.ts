/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { MarshalledId } from '../../../base/common/marshallingIds.js';
import { URI } from '../../../base/common/uri.js';

const STORED_BYTES_KEY = '$att';

/**
 * Values crossing the socket are JSON. Two kinds of objects in Volt's state don't survive plain
 * JSON: byte arrays (pasted images, video stills) and URIs. `toWire` turns bytes into
 * `{ $u8: base64 }` (URIs already serialize with `$mid`); `fromWire` brings both back.
 *
 * With `storedBytesByRef`, bytes that sit beside a `ref` (an image read from a chat's stored
 * attachments) go as `{ $att: ref }` instead: a chat's transcript names its stored images and the
 * receiver reads each one once ({@link storedBytesIn}). Inline, a chat holding 216 images of 4 MB
 * was 1.2 GB of base64 per copy of its transcript, and the agent server ran out of memory opening it.
 */
export function toWire(value: unknown, storedBytesByRef = false): unknown {
	// Primitives are most of what is walked: they return before any type test or call.
	if (typeof value !== 'object' || value === null) {
		return value;
	}
	if (value instanceof Uint8Array) {
		return { $u8: encodeBase64(VSBuffer.wrap(value)) };
	}
	if (Array.isArray(value)) {
		let copy: unknown[] | undefined;
		for (let i = 0; i < value.length; i++) {
			const entry = value[i];
			if (typeof entry !== 'object' || entry === null) {
				continue;
			}
			const next = toWire(entry, storedBytesByRef);
			if (next !== entry) {
				copy ??= value.slice();
				copy[i] = next;
			}
		}
		return copy ?? value;
	}
	if (URI.isUri(value)) {
		return value.toJSON();
	}
	const record = value as Record<string, unknown>;
	let copy: Record<string, unknown> | undefined;
	// Keys, not entries: a [key, value] pair per property was most of what this walk allocated.
	const keys = Object.keys(record);
	for (let i = 0; i < keys.length; i++) {
		const entry = record[keys[i]];
		if (typeof entry !== 'object' || entry === null) {
			continue;
		}
		const next = storedBytesByRef && keys[i] === 'bytes' && entry instanceof Uint8Array && typeof record.ref === 'string'
			? { [STORED_BYTES_KEY]: record.ref }
			: toWire(entry, storedBytesByRef);
		if (next !== entry) {
			copy ??= { ...record };
			copy[keys[i]] = next;
		}
	}
	return copy ?? value;
}

/** Revives what {@link toWire} encoded, in place where it can. */
export function fromWire<T = unknown>(value: unknown): T {
	return revive(value) as T;
}

function revive(value: unknown): unknown {
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			value[i] = revive(value[i]);
		}
		return value;
	}
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		if (typeof record.$u8 === 'string' && Object.keys(record).length === 1) {
			return decodeBase64(record.$u8).buffer;
		}
		if (record.$mid === MarshalledId.Uri) {
			return URI.revive(record as unknown as URI);
		}
		for (const key of Object.keys(record)) {
			record[key] = revive(record[key]);
		}
		return record;
	}
	return value;
}

/** A place in a revived value where stored bytes were named, not sent (see {@link toWire}). */
export interface IStoredBytesSlot {
	readonly ref: string;
	set(bytes: Uint8Array): void;
}

/** Every `{ $att: ref }` in `value`, each with the setter that puts the bytes read for it in its place. */
export function storedBytesIn(value: unknown, out: IStoredBytesSlot[] = []): IStoredBytesSlot[] {
	if (Array.isArray(value)) {
		for (const item of value) {
			storedBytesIn(item, out);
		}
	} else if (value && typeof value === 'object' && !(value instanceof Uint8Array) && !URI.isUri(value)) {
		const record = value as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			const entry = record[key];
			const ref = entry && typeof entry === 'object' ? (entry as Record<string, unknown>)[STORED_BYTES_KEY] : undefined;
			if (typeof ref === 'string') {
				out.push({ ref, set: bytes => { record[key] = bytes; } });
			} else {
				storedBytesIn(entry, out);
			}
		}
	}
	return out;
}
