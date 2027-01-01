/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The bridge's own link to Volt's agent server on this computer. It is used for three things
// only: opening the tunnel listener (the loopback port remote devices are forwarded to, where
// nothing counts as "this computer's own browser"), giving a device that just proved itself its
// own device token, and keeping the bridge's trust list in step with Volt's Devices list.

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';

const PROTOCOL = 1;
const CALL_TIMEOUT_MS = 10_000;

/**
 * @typedef {object} IAgentTarget
 * @property {number} port        the agent server's own loopback port
 * @property {string} token       the server's own token (this computer only)
 */

/** Reads where the agent server of a Volt profile listens, and its token. @param {string} userDataDir @returns {Promise<IAgentTarget>} */
export async function agentTargetOf(userDataDir) {
	const dir = join(userDataDir, 'agentServer');
	let runtime;
	try {
		runtime = JSON.parse(await fs.readFile(join(dir, 'runtime.json'), 'utf8'));
	} catch {
		throw new Error(`Volt is not running for ${userDataDir} (no agent server there).`);
	}
	const token = (await fs.readFile(join(dir, 'token'), 'utf8')).trim();
	if (!Number.isInteger(runtime?.port) || !/^[0-9a-f]{64}$/.test(token)) {
		throw new Error('The agent server\'s runtime file is not readable.');
	}
	return { port: runtime.port, token };
}

export class AgentLink {

	/**
	 * @param {IAgentTarget | (() => Promise<IAgentTarget>)} target  where the agent server is; a function is asked
	 *   again after the server went away (Volt restarts it on another port when it updates)
	 * @param {(message: string) => void} [log]
	 */
	constructor(target, log = () => { }) {
		this.resolveTarget = typeof target === 'function' ? target : async () => target;
		/** @type {IAgentTarget | undefined} */
		this.target = typeof target === 'function' ? undefined : target;
		this.log = log;
		/** @type {WebSocket | undefined} */
		this.ws = undefined;
		/** @type {Promise<void> | undefined} */
		this.opening = undefined;
		this.nextId = 1;
		/** @type {Map<number, { resolve: (value: unknown) => void, reject: (err: Error) => void, timer: NodeJS.Timeout }>} */
		this.pending = new Map();
		this.tunnel = 0;
	}

	open() {
		if (this.ws?.readyState === WebSocket.OPEN) {
			return Promise.resolve();
		}
		return this.opening ??= this.resolveTarget().then(target => new Promise((resolve, reject) => {
			this.target = target;
			const ws = new WebSocket(`ws://127.0.0.1:${target.port}/ws`, { perMessageDeflate: false });
			const fail = err => {
				this.opening = undefined;
				reject(err instanceof Error ? err : new Error('Volt\'s agent server refused the connection.'));
			};
			ws.once('error', fail);
			ws.once('open', () => {
				// No topics: this link only makes calls.
				ws.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL, token: target.token, client: { kind: 'test', id: 'volt-peer-bridge', topics: [] } }));
			});
			ws.on('message', data => {
				let frame;
				try {
					frame = JSON.parse(data.toString('utf8'));
				} catch {
					return;
				}
				if (frame.t === 'welcome') {
					this.ws = ws;
					this.opening = undefined;
					ws.off('error', fail);
					ws.on('error', () => { /* close follows */ });
					resolve();
				} else if (frame.t === 'ret') {
					const call = this.pending.get(frame.id);
					if (call) {
						this.pending.delete(frame.id);
						clearTimeout(call.timer);
						if (frame.ok) {
							call.resolve(frame.result);
						} else {
							call.reject(new Error(frame.error?.message ?? 'The call failed.'));
						}
					}
				}
			});
			ws.on('close', code => {
				if (this.ws === ws) {
					this.ws = undefined;
					// The server may come back on other ports: ask again next time.
					this.tunnel = 0;
				}
				for (const call of this.pending.values()) {
					clearTimeout(call.timer);
					call.reject(new Error('The agent server closed the connection.'));
				}
				this.pending.clear();
				fail(new Error(`Volt's agent server closed the connection (${code}).`));
			});
		}), err => {
			this.opening = undefined;
			throw err;
		});
	}

	/** @param {string} method @param {unknown[]} [params] @returns {Promise<any>} */
	async call(method, params = []) {
		await this.open();
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`${method} took too long.`));
			}, CALL_TIMEOUT_MS);
			this.pending.set(id, { resolve, reject, timer });
			this.ws.send(JSON.stringify({ t: 'call', id, method, params }));
		});
	}

	/** The loopback port remote devices are forwarded to. Opened on first use. @returns {Promise<number>} */
	async tunnelPort() {
		if (!this.tunnel) {
			const port = await this.call('connect.listener');
			if (!Number.isInteger(port) || port <= 0) {
				throw new Error('The agent server did not open its tunnel listener.');
			}
			this.tunnel = port;
		}
		return this.tunnel;
	}

	/**
	 * A device token for a device that has just proved itself to the bridge: a pairing code made
	 * here on loopback with the server's own token, spent at once on the tunnel listener, so the
	 * device is listed in Volt's Devices like any other and can be removed there.
	 * @param {{ label: string, kind: 'web' | 'mobile' | 'tablet', source: string }} client
	 */
	async issueDeviceToken(client) {
		await this.open();
		const made = await fetch(`http://127.0.0.1:${this.target.port}/api/auth/code`, { method: 'POST', headers: { Authorization: `Bearer ${this.target.token}` } });
		if (!made.ok) {
			throw new Error(`The agent server did not make a pairing code (${made.status}).`);
		}
		const { code } = await made.json();
		const paired = await fetch(`http://127.0.0.1:${await this.tunnelPort()}/api/auth/pair`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': client.source },
			body: JSON.stringify({ code, client: { label: client.label, kind: client.kind } }),
		});
		if (!paired.ok) {
			throw new Error(`The agent server refused the pairing (${paired.status}).`);
		}
		const body = await paired.json();
		return { token: String(body.token), deviceId: String(body.deviceId), environmentId: String(body.environmentId), label: String(body.label ?? ''), role: String(body.role ?? 'device'), expiresAt: Number(body.expiresAt) };
	}

	/** The ids in Volt's Devices list. @returns {Promise<Set<string>>} */
	async deviceIds() {
		const devices = await this.call('pairing.devices');
		return new Set(Array.isArray(devices) ? devices.map(device => String(device.id)) : []);
	}

	/** @param {string} agentDeviceId */
	async revokeDevice(agentDeviceId) {
		return !!await this.call('pairing.revoke', [agentDeviceId]);
	}

	close() {
		this.ws?.close();
		this.ws = undefined;
	}
}
