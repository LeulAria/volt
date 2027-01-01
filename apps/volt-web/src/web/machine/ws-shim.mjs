/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The first script of the computer's workbench page in a getvolt.dev tab (`/machine/ws-shim.js`).
// A service worker cannot answer a WebSocket, so the page's sockets to its own machine
// (`wss://<site>/machine/w<6 hex>/...`: the workbench's remote connection and Volt's agent socket)
// are made here as streams of the host page's peer connection instead (the host page is this
// frame's parent, on the same origin). Every other socket is a real WebSocket.

import { MACHINE_PATH, rootTarget } from '../../client/machine.mjs';

(() => {
	const NativeWebSocket = window.WebSocket;
	if (!NativeWebSocket || window.__voltWebSocketShim) {
		return;
	}
	window.__voltWebSocketShim = true;

	/** The host page's machine bridge: this frame's parent, or further up (a page previewed inside the workbench). */
	const bridge = () => {
		try {
			for (let frame = window.parent; frame && frame !== window; frame = frame.parent) {
				if (frame.__voltMachine) {
					return frame.__voltMachine;
				}
				if (frame === frame.parent) {
					break;
				}
			}
		} catch {
			// another origin up there: no bridge
		}
		return undefined;
	};

	// Where this page's root paths live on the computer. The workbench (`/machine/w…/code/…`)
	// addresses some of the computer's routes from the root (`/proxy/<port>/`, `/api/…`); a page
	// previewed through the computer's proxy (`/machine/w…/proxy/<port>/…`) addresses its own
	// server from the root. The service worker moves requests; sockets and frame loads it never
	// sees, so they are moved here.
	/** A same-origin URL at the root, moved under the computer's path; anything else as it was. */
	const onMachine = (raw) => {
		try {
			const url = new URL(String(raw), location.href);
			const base = url.host === location.host ? rootTarget(location.pathname, url.pathname) : undefined;
			if (base) {
				url.pathname = `${base}${url.pathname}`;
				return url.href;
			}
		} catch {
			// not a URL: leave it
		}
		return raw;
	};
	// Frames (Volt's browser tab loads a previewed page in one) and new windows.
	for (const type of [window.HTMLIFrameElement, window.HTMLFrameElement]) {
		const descriptor = type && Object.getOwnPropertyDescriptor(type.prototype, 'src');
		if (descriptor?.set) {
			Object.defineProperty(type.prototype, 'src', { ...descriptor, set(value) { descriptor.set.call(this, onMachine(value)); } });
		}
	}
	const setAttribute = Element.prototype.setAttribute;
	Element.prototype.setAttribute = function (name, value) {
		return setAttribute.call(this, name, (this instanceof HTMLIFrameElement && String(name).toLowerCase() === 'src') ? onMachine(value) : value);
	};
	const open = window.open;
	window.open = function (url, ...rest) {
		return open.call(this, url === undefined ? url : onMachine(url), ...rest);
	};

	const CONNECTING = 0;
	const OPEN = 1;
	const CLOSING = 2;
	const CLOSED = 3;

	class VoltTunnelWebSocket extends EventTarget {

		constructor(url, protocols, host) {
			super();
			this.url = url.href;
			this.protocol = '';
			this.extensions = '';
			this.binaryType = 'blob';
			this.readyState = CONNECTING;
			this.onopen = null;
			this.onmessage = null;
			this.onerror = null;
			this.onclose = null;
			this.sending = Promise.resolve();
			const list = protocols === undefined ? [] : [].concat(protocols).map(String);
			const inner = this.inner = host.openSocket(url.pathname + url.search, list);
			inner.onopen = () => {
				if (this.readyState !== CONNECTING) {
					return;
				}
				this.readyState = OPEN;
				this.protocol = inner.protocol || '';
				this.fire(new Event('open'));
			};
			inner.onmessage = event => {
				let data = event.data;
				if (typeof data !== 'string') {
					// The bytes are the host page's: make them this page's own, for its instanceof checks.
					const source = new Uint8Array(data);
					const bytes = new Uint8Array(source.length);
					bytes.set(source);
					data = this.binaryType === 'arraybuffer' ? bytes.buffer : new Blob([bytes]);
				}
				this.fire(new MessageEvent('message', { data, origin: location.origin }));
			};
			inner.onerror = () => this.fire(new Event('error'));
			inner.onclose = event => this.closed(event.code, event.reason, event.wasClean);
		}

		get bufferedAmount() {
			return this.inner.bufferedAmount ?? 0;
		}

		send(data) {
			if (this.readyState === CONNECTING) {
				throw new DOMException('The socket is not open yet.', 'InvalidStateError');
			}
			if (this.readyState !== OPEN) {
				return;
			}
			if (typeof data === 'string') {
				this.sending = this.sending.then(() => this.readyState === OPEN && this.inner.send(data));
			} else if (data instanceof Blob) {
				const read = data.arrayBuffer();
				this.sending = this.sending.then(() => read).then(buffer => this.readyState === OPEN && this.inner.sendBytes(buffer));
			} else {
				// Copied now: the caller may reuse its buffer as soon as send returns.
				const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice();
				this.sending = this.sending.then(() => this.readyState === OPEN && this.inner.sendBytes(bytes.buffer));
			}
		}

		close(code = 1000, reason = '') {
			if (this.readyState === CLOSING || this.readyState === CLOSED) {
				return;
			}
			this.readyState = CLOSING;
			this.inner.close(code, reason);
		}

		closed(code, reason, wasClean) {
			if (this.readyState === CLOSED) {
				return;
			}
			const wasConnecting = this.readyState === CONNECTING;
			this.readyState = CLOSED;
			// As a browser does: after the current task.
			setTimeout(() => {
				if (wasConnecting) {
					this.fire(new Event('error'));
				}
				this.fire(new CloseEvent('close', { code: code || 1006, reason: reason || '', wasClean: !!wasClean }));
			}, 0);
		}

		fire(event) {
			this.dispatchEvent(event);
			const handler = this[`on${event.type}`];
			if (typeof handler === 'function') {
				handler.call(this, event);
			}
		}
	}

	for (const [name, value] of Object.entries({ CONNECTING, OPEN, CLOSING, CLOSED })) {
		Object.defineProperty(VoltTunnelWebSocket, name, { value });
		Object.defineProperty(VoltTunnelWebSocket.prototype, name, { value });
	}

	function WebSocket(url, protocols) {
		if (!new.target) {
			throw new TypeError('Failed to construct \'WebSocket\': Please use the \'new\' operator.');
		}
		const target = new URL(onMachine(url), location.href);
		const host = target.host === location.host && MACHINE_PATH.test(target.pathname) ? bridge() : undefined;
		if (host) {
			return new VoltTunnelWebSocket(target, protocols, host);
		}
		return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
	}
	WebSocket.prototype = NativeWebSocket.prototype;
	for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
		Object.defineProperty(WebSocket, name, { value: NativeWebSocket[name] });
	}
	Object.defineProperty(window, 'WebSocket', { value: WebSocket, configurable: true, writable: true });
})();
