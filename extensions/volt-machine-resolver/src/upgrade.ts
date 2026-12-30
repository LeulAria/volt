/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The core opens a managed connection by writing an HTTP upgrade request for `ws://localhost<path>`
// (makeRawSocketHeaders in src/vs/platform/remote/common/managedSocket.ts). The machine's Volt server
// mounts VS Code's server under /code and only accepts a request whose Origin is its Host. The main
// process's tunnel signs the request in: it checks the single-use `voltTicket` in the query, removes
// it and adds the session cookie itself, so this side never holds the session.

export interface IUpgradeTarget {
	/** The loopback port of the main process's tunnel to the machine. */
	readonly tunnelPort: number;
	/** A fresh single-use ticket for this one connection (`volt.cloud.tunnelTicket`). */
	readonly ticket: string;
}

/** Where the machine's Volt server mounts VS Code's server. */
export const SERVER_BASE_PATH = '/code';

export const HEADER_END = '\r\n\r\n';

const REQUEST_LINE = /^GET\s+(\S+)\s+HTTP\/1\.1$/;
/** Headers this rewrite sets itself, or the tunnel does (Cookie), so a request never carries two of them. */
const REPLACED = /^(host|origin|cookie)\s*:/i;
/** The query parameter the tunnel reads the ticket from. */
export const TICKET_PARAM = 'voltTicket';

/**
 * Rewrites the core's upgrade request (its header block, with or without the closing blank line)
 * for the machine's server. Returns the block ending in a blank line.
 */
export function rewriteUpgradeRequest(raw: string, o: IUpgradeTarget): string {
	const end = raw.indexOf(HEADER_END);
	const lines = (end === -1 ? raw : raw.slice(0, end)).split('\r\n');
	const match = REQUEST_LINE.exec(lines[0]);
	if (!match) {
		throw new Error('volt-machine: the connection did not start with an HTTP upgrade request.');
	}
	if (!Number.isInteger(o.tunnelPort) || o.tunnelPort <= 0 || o.tunnelPort > 65535) {
		throw new Error('volt-machine: the tunnel port is not valid.');
	}
	if (!o.ticket || /[\s&#?=]/.test(o.ticket)) {
		throw new Error('volt-machine: the tunnel ticket is not valid.');
	}
	const target = splitTarget(match[1]);
	const path = target.path;
	// A ticket is only ever the one given here, and it goes last.
	const query = [...target.query.split('&').filter(part => part && part !== TICKET_PARAM && !part.startsWith(`${TICKET_PARAM}=`)), `${TICKET_PARAM}=${encodeURIComponent(o.ticket)}`].join('&');
	const host = `127.0.0.1:${o.tunnelPort}`;
	return [
		`GET ${SERVER_BASE_PATH}${path}/?${query} HTTP/1.1`,
		`Host: ${host}`,
		`Origin: http://${host}`,
		...lines.slice(1).filter(line => line && !REPLACED.test(line)),
	].join('\r\n') + HEADER_END;
}

/** `ws://localhost/stable-abc/?a=b` is path `/stable-abc` (no trailing slash, or empty) and query `a=b`. */
function splitTarget(target: string): { path: string; query: string } {
	const withoutOrigin = target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
	const at = withoutOrigin.indexOf('?');
	let path = at === -1 ? withoutOrigin : withoutOrigin.slice(0, at);
	const query = at === -1 ? '' : withoutOrigin.slice(at + 1);
	if (path === SERVER_BASE_PATH || path.startsWith(`${SERVER_BASE_PATH}/`)) {
		path = path.slice(SERVER_BASE_PATH.length);
	}
	path = path.replace(/\/+$/, '');
	if (path && !path.startsWith('/')) {
		path = `/${path}`;
	}
	return { path, query };
}

/**
 * Rewrites the first bytes of a connection and passes the rest through: feed it every outgoing
 * chunk, it returns what to write (nothing while the header block is still incomplete).
 */
export class UpgradeRewriter {

	private pending: Buffer | undefined = Buffer.alloc(0);

	constructor(private readonly target: IUpgradeTarget) { }

	push(data: Uint8Array): Uint8Array | undefined {
		if (!this.pending) {
			return data;
		}
		const all = Buffer.concat([this.pending, data]);
		const end = all.indexOf(HEADER_END);
		if (end === -1) {
			if (all.byteLength > 16 * 1024) {
				throw new Error('volt-machine: the upgrade request is too long.');
			}
			this.pending = all;
			return undefined;
		}
		this.pending = undefined;
		const head = Buffer.from(rewriteUpgradeRequest(all.subarray(0, end).toString('latin1'), this.target), 'latin1');
		const rest = all.subarray(end + HEADER_END.length);
		return rest.byteLength ? Buffer.concat([head, rest]) : head;
	}
}
