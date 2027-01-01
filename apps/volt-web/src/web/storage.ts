/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What this browser keeps, in IndexedDB of Volt Web's own origin:
//
//   identity   the device's key pair. The private key is non-extractable: the page can sign with
//              it, but no script can read it out, and it never leaves this browser.
//   computers  the computers this browser paired with: their public keys (the trust anchor, from
//              the QR code) and the Volt device token each one handed over.
//   cache      Volt's client cache (chat list, last transcripts) per computer.

import type { ISavedEnvironment, IStorage } from '@volt/client-core';
import { b64u } from '../shared/bytes.mjs';
import { deviceIdOf, exportPublicKey, generateIdentity } from '../shared/identity.mjs';

const DB_NAME = 'volt-web';
/**
 * Whose data is read and written: the signed-in account. Two people who use one browser each get
 * a device key and a list of computers of their own; a key is on one account's device list only.
 */
let scope = '';

export function setStorageScope(userId: string): void {
	if (scope !== userId) {
		scope = userId;
		identityPromise = undefined;
	}
}

const STORES = ['identity', 'computers', 'cache'] as const;
type StoreName = typeof STORES[number];

let dbPromise: Promise<IDBDatabase> | undefined;
let identityPromise: Promise<IDeviceIdentity> | undefined;

function db(): Promise<IDBDatabase> {
	return dbPromise ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 1);
		request.onupgradeneeded = () => {
			for (const name of STORES) {
				if (!request.result.objectStoreNames.contains(name)) {
					request.result.createObjectStore(name);
				}
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('This browser does not allow storage for this site.'));
	});
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const database = await db();
	return new Promise((resolve, reject) => {
		const request = work(database.transaction(store, mode).objectStore(store));
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export interface IDeviceIdentity {
	readonly id: string;
	readonly publicKey: Uint8Array;
	readonly publicKeyText: string;
	readonly privateKey: CryptoKey;
	readonly name: string;
	readonly kind: 'browser' | 'phone' | 'tablet';
}

export interface IKnownComputer {
	readonly id: string;
	/** The computer's public key, learned from the QR code. Connections are checked against it. */
	readonly publicKey: string;
	readonly name: string;
	readonly pairedAt: number;
	readonly lastConnectedAt?: number;
	/** This browser's place in the computer's Volt: its device token and ids. */
	readonly environment?: ISavedEnvironment;
}

function deviceKind(): IDeviceIdentity['kind'] {
	const touch = navigator.maxTouchPoints > 1;
	if (touch && Math.min(screen.width, screen.height) < 600) {
		return 'phone';
	}
	return touch && /iPad|Android|Macintosh/.test(navigator.userAgent) ? 'tablet' : 'browser';
}

function defaultName(): string {
	const ua = navigator.userAgent;
	const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
	const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'device';
	return `${browser} on ${os}`;
}

/** This browser's identity for the signed-in account, made the first time it is asked for. */
export function deviceIdentity(): Promise<IDeviceIdentity> {
	const key = `device:${scope}`;
	return identityPromise ??= (async () => {
		let saved = await run<{ keys: CryptoKeyPair; name: string } | undefined>('identity', 'readonly', store => store.get(key));
		if (!saved) {
			saved = { keys: await generateIdentity(false), name: defaultName() };
			await run('identity', 'readwrite', store => store.put(saved, key));
		}
		const publicKey = await exportPublicKey(saved.keys.publicKey);
		return { id: await deviceIdOf(publicKey), publicKey, publicKeyText: b64u(publicKey), privateKey: saved.keys.privateKey, name: saved.name, kind: deviceKind() };
	})();
}

/** Forgets this account's key in this browser: it becomes a new device, and every computer must pair it again. */
export async function resetIdentity(): Promise<void> {
	await run('identity', 'readwrite', store => store.delete(`device:${scope}`));
	for (const computer of await knownComputers()) {
		await forgetComputer(computer.id);
	}
	identityPromise = undefined;
}

export async function knownComputers(): Promise<IKnownComputer[]> {
	const all = await run<(IKnownComputer & { owner?: string })[]>('computers', 'readonly', store => store.getAll());
	return all.filter(computer => computer.owner === scope);
}

export function knownComputer(id: string): Promise<IKnownComputer | undefined> {
	return run<IKnownComputer | undefined>('computers', 'readonly', store => store.get(`${scope}:${id}`));
}

export async function saveComputer(computer: IKnownComputer): Promise<void> {
	await run('computers', 'readwrite', store => store.put({ ...computer, owner: scope }, `${scope}:${computer.id}`));
}

export async function forgetComputer(id: string): Promise<void> {
	await run('computers', 'readwrite', store => store.delete(`${scope}:${id}`));
	const prefix = `${scope}:${id}:`;
	await run('cache', 'readwrite', store => store.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
}

/**
 * Signing out drops the Volt device tokens and cached chats this browser holds for the account.
 * The device key and the computers' keys stay: signing in again reconnects without a QR code, and
 * each computer hands over a fresh token.
 */
export async function clearSessionData(): Promise<void> {
	for (const computer of await knownComputers()) {
		const { environment: _dropped, ...rest } = computer;
		await saveComputer(rest);
	}
	const prefix = `${scope}:`;
	await run('cache', 'readwrite', store => store.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
}

/** Volt's client cache for one computer. */
export function clientStorage(computerId: string): IStorage {
	const prefix = `${scope}:${computerId}:`;
	const key = (name: string) => `${prefix}${name}`;
	return {
		getItem: name => run<string | undefined>('cache', 'readonly', store => store.get(key(name))).then(value => value ?? null, () => null),
		setItem: (name, value) => run('cache', 'readwrite', store => store.put(value, key(name))).then(() => undefined, () => undefined),
		removeItem: name => run('cache', 'readwrite', store => store.delete(key(name))).then(() => undefined, () => undefined),
	};
}
