/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'crypto';
import { readFile } from 'fs';
import type * as http from 'http';
import { FileAccess } from '../../../base/common/network.js';
import { dirname, join } from '../../../base/common/path.js';
import { VOLT_LOCAL_SESSION_PATH, VOLT_PAIR_PATH } from '../../../platform/voltAgentServer/common/protocol.js';
import { WORKBENCH_BASE_PATH, WORKBENCH_SESSION_PATH } from './serverWorkbench.js';

/** The pages a browser lands on before the workbench: the server's root and pairing links (`/pair#code=…`). */
const SIGN_IN_PATHS = new Set(['/', '/pair', '/index.html']);

/**
 * Volt's icon before sign-in, the same files the workbench's tab and home-screen icon use
 * (resources/server, shipped by the desktop and server builds): nothing secret, so no session needed.
 */
const PUBLIC_ICONS: Readonly<Record<string, { readonly file: string; readonly type: string }>> = {
	'/favicon.ico': { file: 'favicon.ico', type: 'image/x-icon' },
	'/volt-icon.png': { file: 'code-192.png', type: 'image/png' },
};
const ICON_DIR = join(dirname(FileAccess.asFileUri('').fsPath), 'resources', 'server');

export interface ISignInPageOptions {
	/** The computer's name, shown on the page. */
	readonly label: string;
	/** Whether this build carries the browser workbench. */
	readonly workbench: boolean;
	/** The browser already holds a paired device's session cookie. */
	readonly signedIn: (req: http.IncomingMessage) => boolean;
}

/**
 * Answers the browser's way into Volt: `/` and pairing links. A signed-in browser goes straight
 * to the workbench; otherwise a small page signs it in (an "Open in browser" token link, a pairing
 * code from the link or typed, or, on the computer itself, a local session) through the pairing
 * endpoints, sets the workbench's session cookie and goes on. Any other page path (an old web app
 * link) lands here too. Resolves false for paths it does not own.
 */
export function handleSignIn(req: http.IncomingMessage, res: http.ServerResponse, options: ISignInPageOptions): boolean {
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		return false;
	}
	const url = new URL(req.url ?? '/', 'http://localhost');
	const icon = Object.prototype.hasOwnProperty.call(PUBLIC_ICONS, url.pathname) ? PUBLIC_ICONS[url.pathname] : undefined;
	if (icon) {
		readFile(join(ICON_DIR, icon.file), (error, data) => {
			if (error) {
				res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
				return;
			}
			res.writeHead(200, { 'Content-Type': icon.type, 'Cache-Control': 'public, max-age=86400' });
			res.end(req.method === 'HEAD' ? undefined : data);
		});
		return true;
	}
	const page = SIGN_IN_PATHS.has(url.pathname);
	// Old links into the web app (`/t/<chat>`, `/settings/…`): the workbench is the app now.
	const stray = !page && !/\.[a-z0-9]+$/i.test(url.pathname) && /text\/html/.test(req.headers.accept ?? '');
	if (!page && !stray) {
		return false;
	}
	const next = safeNext(url.searchParams.get('next'));
	if (options.workbench && options.signedIn(req)) {
		res.writeHead(302, { Location: next, 'Cache-Control': 'no-store' }).end();
		return true;
	}
	if (stray) {
		res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }).end();
		return true;
	}
	const nonce = randomBytes(16).toString('base64');
	res.writeHead(200, {
		'Content-Type': 'text/html; charset=utf-8',
		'Cache-Control': 'no-store',
		'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
		'Referrer-Policy': 'no-referrer',
	});
	res.end(req.method === 'HEAD' ? undefined : page_(options, next, nonce));
	return true;
}

/** Where to go once signed in: a workbench path the page was sent from, or the workbench. */
function safeNext(next: string | null): string {
	return next && new RegExp(`^${WORKBENCH_BASE_PATH}(/|$|\\?)`).test(next) && !next.includes('//') ? next : `${WORKBENCH_BASE_PATH}/`;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
}

function page_(options: ISignInPageOptions, next: string, nonce: string): string {
	const label = escapeHtml(options.label);
	const boot = JSON.stringify({ next, workbench: options.workbench, pair: VOLT_PAIR_PATH, local: VOLT_LOCAL_SESSION_PATH, session: WORKBENCH_SESSION_PATH }).replace(/</g, '\\u003c');
	return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#141414">
<link rel="icon" href="/favicon.ico" type="image/x-icon">
<link rel="apple-touch-icon" href="/volt-icon.png">
<title>Volt</title>
<style nonce="${nonce}">
/* The phone app's Connect screen (apps/mobile/app/connect.tsx), in its dark palette and type scale. */
:root { color-scheme: dark; --canvas: #141414; --fg: #f0f0f0; --fg2: rgba(240,240,240,.74); --fg3: rgba(240,240,240,.6); --fg4: rgba(240,240,240,.36); --fill: rgba(240,240,240,.08); --fill-strong: rgba(240,240,240,.14); --accent: #81a1c1; --danger: #e34671; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { display: flex; align-items: center; justify-content: center; padding: max(24px, env(safe-area-inset-top)) 24px max(24px, env(safe-area-inset-bottom)); background: var(--canvas); color: var(--fg); font: 14px/22px -apple-system, BlinkMacSystemFont, "Segoe WPC", "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { width: 100%; max-width: 400px; display: flex; flex-direction: column; gap: 14px; }
.mark { width: 56px; height: 56px; border-radius: 13px; display: block; }
h1 { font-size: 26px; line-height: 32px; font-weight: 800; letter-spacing: -.6px; margin: 0; }
p { margin: 0; color: var(--fg3); }
p b { font-weight: 600; color: var(--fg2); }
form { display: flex; flex-direction: column; gap: 14px; }
.field { display: flex; flex-direction: column; gap: 6px; }
label { margin-left: 4px; font-size: 12px; line-height: 16px; font-weight: 600; color: var(--fg3); }
input { width: 100%; height: 58px; padding: 0 16px; border-radius: 14px; border: 1px solid transparent; background: var(--fill); color: var(--fg); caret-color: var(--accent); font: 24px/1 ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: 4px; text-align: center; outline: none; transition: border-color .12s, background-color .12s; }
input::placeholder { color: var(--fg4); }
input:focus { background: var(--fill-strong); }
input[aria-invalid="true"] { border-color: color-mix(in srgb, var(--danger) 60%, transparent); }
button { position: relative; height: 50px; margin-top: 8px; border-radius: 14px; border: 0; background: var(--fg); color: var(--canvas); font-family: inherit; font-size: 16px; line-height: 22px; font-weight: 600; cursor: pointer; transition: opacity .12s; }
button:active { opacity: .85; }
button[aria-busy="true"] { color: transparent; cursor: default; }
button[aria-busy="true"]::after { content: ""; position: absolute; inset: 0; margin: auto; width: 18px; height: 18px; border-radius: 50%; border: 2px solid rgba(20,20,20,.25); border-top-color: var(--canvas); animation: spin .8s linear infinite; }
.error { display: flex; gap: 8px; align-items: flex-start; padding: 12px; border-radius: 12px; background: color-mix(in srgb, var(--danger) 8%, transparent); font-size: 13px; line-height: 18px; color: var(--fg); }
.error svg { flex: none; width: 16px; height: 16px; margin-top: 1px; color: var(--danger); }
.busy { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--fill-strong); border-top-color: var(--fg); animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
[hidden] { display: none !important; }
</style>
</head><body>
<main>
	<img class="mark" src="/volt-icon.png" width="56" height="56" alt="">
	<h1>Connect to Volt</h1>
	<p id="lead">Signing in to Volt on <b>${label}</b>…</p>
	<p id="how" hidden>In Volt on <b>${label}</b>, run <b>Pair a Phone or Browser…</b> and type the code it shows, or open its link here.</p>
	<div class="busy" id="busy"></div>
	<form id="form" hidden autocomplete="off" novalidate>
		<div class="field">
			<label for="code">Code</label>
			<input id="code" name="code" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="9" placeholder="ABCD-2345" aria-describedby="error-text">
		</div>
		<div class="error" id="error" role="alert" hidden><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v3.75" stroke-linecap="round"/><circle cx="8" cy="11" r=".4" fill="currentColor"/></svg><span id="error-text"></span></div>
		<button id="submit" type="submit">Connect</button>
	</form>
</main>
<script nonce="${nonce}">
(() => {
	const BOOT = ${boot};
	const $ = id => document.getElementById(id);
	const label = (() => {
		const ua = navigator.userAgent;
		const browser = /Edg\\//.test(ua) ? 'Edge' : /Chrome\\//.test(ua) ? 'Chrome' : /Firefox\\//.test(ua) ? 'Firefox' : /Safari\\//.test(ua) ? 'Safari' : 'Browser';
		const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
		return os ? browser + ' on ' + os : browser;
	})();
	const post = async (path, body, token) => {
		const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify(body ?? {}) });
		const json = await response.json().catch(() => ({}));
		if (!response.ok) {
			throw new Error(json.message || 'Volt said no (' + response.status + ').');
		}
		return json;
	};
	const open = async token => {
		if (!BOOT.workbench) {
			throw new Error("This Volt build doesn't include the browser workbench.");
		}
		await post(BOOT.session, {}, token);
		location.replace(BOOT.next);
	};
	// The code as the computer shows it: ABCD-2345.
	const normalize = value => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
	const showError = message => {
		$('error-text').textContent = message || '';
		$('error').hidden = !message;
		if (message) {
			$('code').setAttribute('aria-invalid', 'true');
		} else {
			$('code').removeAttribute('aria-invalid');
		}
	};
	const setBusy = busy => {
		$('submit').disabled = busy;
		if (busy) {
			$('submit').setAttribute('aria-busy', 'true');
		} else {
			$('submit').removeAttribute('aria-busy');
		}
	};
	const ask = (message) => {
		$('busy').hidden = true;
		$('lead').hidden = true;
		$('how').hidden = false;
		$('form').hidden = false;
		setBusy(false);
		showError(message);
		$('code').focus();
	};
	const pair = async code => {
		const paired = await post(BOOT.pair, { code: normalize(code), client: { label, kind: 'web' } });
		await open(paired.token);
	};

	// A link's code or token rides after '#', which never reaches the server: read it here, then drop it.
	const fragment = new URLSearchParams(location.hash.slice(1));
	const query = new URLSearchParams(location.search);
	const code = fragment.get('code') || query.get('code');
	const token = fragment.get('token');
	// Volt on this computer opens the page with a one-time sign-in nonce (valid a minute, once).
	const local = fragment.get('local');
	if (location.hash) {
		history.replaceState(null, '', location.pathname + location.search);
	}
	// The page's own error line, not the browser's validation bubble.
	$('code').addEventListener('input', () => {
		const clean = normalize($('code').value).slice(0, 8);
		const formatted = clean.length > 4 ? clean.slice(0, 4) + '-' + clean.slice(4) : clean;
		if (formatted !== $('code').value) {
			$('code').value = formatted;
		}
		showError();
	});
	$('form').addEventListener('submit', event => {
		event.preventDefault();
		const typed = normalize($('code').value);
		if (typed.length < 8) {
			showError(typed ? 'The code has 8 characters, like ABCD-2345.' : 'Type the code Volt shows on the computer.');
			$('code').focus();
			return;
		}
		showError();
		setBusy(true);
		pair(typed).catch(err => ask(err.message));
	});
	(async () => {
		if (token) {
			return open(token);
		}
		if (code) {
			return pair(code);
		}
		if (local) {
			const session = await post(BOOT.local, { nonce: local });
			return open(session.token);
		}
		ask();
	})().catch(err => ask(err.message));
})();
</script>
</body></html>`;
}
