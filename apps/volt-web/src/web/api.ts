/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The control plane's API, as the page uses it. The session is an http-only cookie: nothing here
// ever holds a session token.

export interface IUser {
	readonly id: string;
	readonly email: string;
	readonly name: string;
}

export interface IAccountDevice {
	readonly id: string;
	readonly name: string;
	readonly kind: 'desktop' | 'browser' | 'phone' | 'tablet';
	readonly publicKey: string;
	readonly platform?: string;
	readonly createdAt: number;
	readonly lastSeenAt?: number;
	readonly online: boolean;
	readonly address?: string;
	readonly revokedAt?: number;
}

export class ApiError extends Error {
	constructor(readonly status: number, readonly code: string, message: string) {
		super(message);
	}
}

/** The real `fetch`, kept before the peer transport wraps the global one. */
const nativeFetch = globalThis.fetch.bind(globalThis);

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
	let res: Response;
	try {
		res = await nativeFetch(path, {
			method,
			credentials: 'same-origin',
			headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		});
	} catch {
		throw new ApiError(0, 'offline', 'Can\'t reach Volt Web. Check your connection.');
	}
	const data = await res.json().catch(() => undefined) as { error?: string; message?: string } | undefined;
	if (!res.ok) {
		throw new ApiError(res.status, data?.error ?? `http_${res.status}`, data?.message ?? `Volt Web answered ${res.status}.`);
	}
	return data as T;
}

export const api = {
	config: () => call<{ publicUrl: string; signIn: string[]; signup: 'open' | 'closed'; protocol: number }>('GET', '/api/config'),
	session: () => call<{ user: IUser; expiresAt: number }>('GET', '/api/auth/session'),
	logout: () => call<{ ok: boolean }>('POST', '/api/auth/logout', {}),
	devices: () => call<{ devices: IAccountDevice[] }>('GET', '/api/devices').then(r => r.devices),
	challenge: () => call<{ nonce: string }>('GET', '/api/devices/challenge').then(r => r.nonce),
	register: (device: { id: string; publicKey: string; name: string; kind: string; platform: string; nonce: string; sig: string }) => call<{ id: string }>('POST', '/api/devices', device),
	revoke: (id: string) => call<{ ok: boolean }>('DELETE', `/api/devices/${id}`),
	claim: (pairId: string, deviceId: string) => call<{ desktop: { id: string; name: string; publicKey: string }; online: boolean }>('POST', `/api/pairings/${pairId}/claim`, { deviceId }),
	ice: () => call<{ iceServers: RTCIceServer[]; ttl: number }>('GET', '/api/ice'),
	audit: () => call<{ events: { at: number; event: string; deviceId?: string; source?: string; detail?: string }[] }>('GET', '/api/audit').then(r => r.events),
};
