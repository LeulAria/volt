/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * For sandboxes that refuse `listen()`: preload this and the tests run as they are, with HTTP
 * servers kept in memory and `fetch` to them answered in-process.
 *
 *     node --import ./test/support/no-listen.mjs --test test/*.test.mjs
 */

import http from 'node:http';
import { dispatch } from './inprocess.mjs';

const servers = new Map();
let nextPort = 40_000;

http.Server.prototype.listen = function (...args) {
	const done = args.find(arg => typeof arg === 'function');
	const port = nextPort++;
	servers.set(port, this);
	this.address = () => ({ address: '127.0.0.1', family: 'IPv4', port });
	this.close = callback => {
		servers.delete(port);
		queueMicrotask(() => callback?.());
		return this;
	};
	this.closeAllConnections = () => undefined;
	queueMicrotask(() => done?.());
	return this;
};

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
	const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
	const server = url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? servers.get(Number(url.port)) : undefined;
	if (!server) {
		return url.hostname === '127.0.0.1' || url.hostname === 'localhost'
			? Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }))
			: realFetch(input, init);
	}
	const headers = Object.fromEntries(new Headers(init.headers ?? {}));
	headers.host = url.host;
	return dispatch((req, res) => server.emit('request', req, res), { method: init.method ?? 'GET', url: `${url.pathname}${url.search}`, headers, body: init.body, signal: init.signal });
};
