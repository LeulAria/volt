/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { bufferToStream, newWriteableBufferStream, VSBuffer, VSBufferWriteableStream } from '../../../common/buffer.js';
import { CancellationToken } from '../../../common/cancellation.js';
import { canceled } from '../../../common/errors.js';
import { clearMarks, mark } from '../../../common/performance.js';
import { StopWatch } from '../../../common/stopwatch.js';
import { IHeaders, IRequestContext, IRequestOptions, OfflineError } from './request.js';

export async function request(options: IRequestOptions, token: CancellationToken, isOnline?: () => boolean, fetcher: typeof fetch = fetch): Promise<IRequestContext> {
	if (token.isCancellationRequested) {
		throw canceled();
	}

	const cancellation = new AbortController();
	const disposable = token.onCancellationRequested(() => cancellation.abort());
	const signal = options.timeout ? AbortSignal.any([
		cancellation.signal,
		AbortSignal.timeout(options.timeout),
	]) : cancellation.signal;
	const watch = options.diagnosticId ? StopWatch.create(false) : undefined;
	const marks: string[] = [];
	let phase = 'headers';
	const trace = (event: string) => {
		if (options.diagnosticId) {
			const name = `code/request/${options.diagnosticId}/${event}`;
			marks.push(name);
			mark(name);
		}
	};

	// Once the body streams, the pump owns the cancellation listener so a cancel still aborts mid-body.
	let streaming = false;
	try {
		const fetchInit: RequestInit = {
			method: options.type || 'GET',
			headers: getRequestHeaders(options),
			body: options.data,
			signal
		};
		if (options.disableCache) {
			fetchInit.cache = 'no-store';
		}
		if (options.followRedirects === 0) {
			// The caller judges each hop itself (a sandboxed chat's HTTP send). fetch cannot hand back the
			// redirect: in a browser it answers with an opaque response (status 0, no headers).
			fetchInit.redirect = 'manual';
		}
		trace('start');
		const res = await fetcher(options.url || '', fetchInit);
		const responseHeadersMs = watch?.elapsed();
		trace('headersReceived');
		phase = 'body';
		const head = {
			statusCode: res.status,
			headers: getResponseHeaders(res),
		};
		if (!res.body || watch) {
			// No body to stream, or the caller measures the request: its timings need the whole body.
			const body = new Uint8Array(await res.arrayBuffer());
			const responseBodyMs = watch && responseHeadersMs !== undefined ? watch.elapsed() - responseHeadersMs : undefined;
			trace('bodyReceived');
			return {
				res: head,
				stream: bufferToStream(VSBuffer.wrap(body)),
				...(responseHeadersMs !== undefined && responseBodyMs !== undefined ? {
					timings: { responseHeadersMs, responseBodyMs, decodedBodyBytes: body.byteLength },
				} : {}),
			};
		}
		// Hand each chunk on as it arrives: a streamed (SSE) answer must not wait for the whole body.
		const stream = newWriteableBufferStream();
		streaming = true;
		void pumpBody(res.body, stream, options, signal, isOnline).finally(() => disposable.dispose());
		return { res: head, stream };
	} catch (err) {
		const error = requestError(err, options, signal, isOnline);
		trace(`${phase}/${!isTimeout(err, signal) && (token.isCancellationRequested || (err as { readonly name?: unknown } | null | undefined)?.name === 'AbortError') ? 'cancelled' : 'failed'}`);
		throw error;
	} finally {
		if (!streaming) {
			disposable.dispose();
		}
		for (const name of marks) {
			clearMarks(name);
		}
	}
}

async function pumpBody(body: NonNullable<Response['body']>, stream: VSBufferWriteableStream, options: IRequestOptions, signal: AbortSignal, isOnline?: () => boolean): Promise<void> {
	const reader = body.getReader();
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (value?.byteLength) {
				await stream.write(VSBuffer.wrap(value));
			}
		}
	} catch (err) {
		const error = requestError(err, options, signal, isOnline);
		stream.error(error instanceof Error ? error : new Error(String(error)));
	} finally {
		reader.releaseLock();
		stream.end();
	}
}

/** Chromium body reads throw AbortError even when the signal was aborted by a timeout. */
function isTimeout(err: unknown, signal: AbortSignal): boolean {
	const name = (err as { readonly name?: unknown } | null | undefined)?.name;
	return name === 'TimeoutError' || (name === 'AbortError' && signal.reason?.name === 'TimeoutError');
}

function requestError(err: unknown, options: IRequestOptions, signal: AbortSignal, isOnline?: () => boolean): unknown {
	if (isOnline && !isOnline()) {
		return new OfflineError();
	}
	if (isTimeout(err, signal)) {
		return new Error(`Fetch timeout: ${options.timeout}ms`);
	}
	if ((err as { readonly name?: unknown } | null | undefined)?.name === 'AbortError') {
		return canceled();
	}
	return err;
}

function getRequestHeaders(options: IRequestOptions) {
	if (options.headers || options.user || options.password || options.proxyAuthorization) {
		const headers = new Headers();
		outer: for (const k in options.headers) {
			switch (k.toLowerCase()) {
				case 'user-agent':
				case 'accept-encoding':
				case 'content-length':
					// unsafe headers
					continue outer;
			}
			const header = options.headers[k];
			if (typeof header === 'string') {
				headers.set(k, header);
			} else if (Array.isArray(header)) {
				for (const h of header) {
					headers.append(k, h);
				}
			}
		}
		if (options.user || options.password) {
			headers.set('Authorization', 'Basic ' + btoa(`${options.user || ''}:${options.password || ''}`));
		}
		if (options.proxyAuthorization) {
			headers.set('Proxy-Authorization', options.proxyAuthorization);
		}
		return headers;
	}
	return undefined;
}

function getResponseHeaders(res: Response): IHeaders {
	const headers: IHeaders = Object.create(null);
	res.headers.forEach((value, key) => {
		if (headers[key]) {
			if (Array.isArray(headers[key])) {
				headers[key].push(value);
			} else {
				headers[key] = [headers[key], value];
			}
		} else {
			headers[key] = value;
		}
	});
	return headers;
}
