/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { IRequestContext } from '../../../base/parts/request/common/request.js';
import { IVoltHttpRequestOptions, IVoltHttpTransport } from '../common/voltHttpTransport.js';
import { voltHttpNodeRequest } from './voltHttpNode.js';

/** How many redirects a request follows when it does not say (the desktop's request service default). */
const DEFAULT_REDIRECTS = 5;

function header(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === name) {
			return Array.isArray(value) ? value[0] : value;
		}
	}
	return undefined;
}

/**
 * The HTTP client's transport on the agent server (`VOLT_HTTP_TRANSPORT_CHANNEL_NAME` on the browser
 * workbench's connection): the request goes out from the computer over Node's stack, like the
 * desktop's main process sends it, so a phone or a browser tab gets no CORS check, every response
 * header and the computer's network (its localhost, its VPN). Redirects are followed hop by hop up
 * to the request's own maximum; `followRedirects: 0` or `manualRedirects` returns the redirect.
 */
export class VoltHttpNodeTransport implements IVoltHttpTransport {

	declare readonly _serviceBrand: undefined;

	async request(options: IVoltHttpRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		const max = options.manualRedirects ? 0 : options.followRedirects ?? DEFAULT_REDIRECTS;
		const headers: Record<string, string> = {};
		for (const [key, value] of Object.entries(options.headers ?? {})) {
			if (typeof value === 'string') {
				headers[key] = value;
			}
		}
		if (options.user !== undefined && !header(headers, 'authorization')) {
			headers['Authorization'] = `Basic ${Buffer.from(`${options.user}:${options.password ?? ''}`).toString('base64')}`;
		}
		let current: IVoltHttpRequestOptions = { ...options, headers, node: options.node ?? {} };
		for (let hop = 0; ; hop++) {
			const context = await voltHttpNodeRequest(current, token);
			const status = context.res.statusCode ?? 0;
			const location = header(context.res.headers, 'location');
			if (hop >= max || status < 300 || status >= 400 || status === 304 || !location) {
				return context;
			}
			const from = new URL(current.url ?? '');
			const to = new URL(location, from);
			// A 303, or a 301/302 after a POST, is fetched with GET and no body (what browsers and Chromium's stack do).
			const method = (current.type ?? 'GET').toUpperCase();
			const asGet = status === 303 || ((status === 301 || status === 302) && method === 'POST');
			const nextHeaders = { ...current.headers as Record<string, string> };
			if (to.origin !== from.origin) {
				// Credentials stay with the origin they were written for.
				for (const key of Object.keys(nextHeaders)) {
					if (key.toLowerCase() === 'authorization' || key.toLowerCase() === 'cookie') {
						delete nextHeaders[key];
					}
				}
			}
			current = asGet
				? { ...current, url: to.toString(), type: 'GET', data: undefined, dataBase64: undefined, headers: nextHeaders }
				: { ...current, url: to.toString(), headers: nextHeaders };
		}
	}
}
