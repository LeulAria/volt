#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// volt-peer: the desktop's peer bridge.
//
//   volt-peer login  --url https://getvolt.dev/p2p [--no-browser] [--json]   signs in with Google in your browser
//   volt-peer whoami [--json]                      the signed-in account, read from the state folder (no bridge needed)
//   volt-peer serve  --user-data-dir DIR [--name NAME] [--pair] [--qr-svg FILE] [--json]
//   volt-peer pair   [--qr-svg FILE] [--json]     a new QR code from the running bridge
//   volt-peer status | devices | audit [--json]
//   volt-peer revoke DEVICE_ID
//   volt-peer logout
//
// `--url` is the control plane's base: a Volt Web server's origin, or `https://getvolt.dev/p2p`.
// `--state DIR` names where the bridge keeps its key and trust list (default: `<user data
// dir>/agentServer/peer`). `serve` answers the other commands on a socket in that folder that
// only this user can open. With `--json` the result is one JSON line on stdout (`serve`: one per
// event); anything meant for a person goes to stderr.

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import qrcode from 'qrcode-generator';
import { AgentLink, agentTargetOf } from '../src/peer/agent.mjs';
import { cleanupRtc, PeerBridge } from '../src/peer/bridge.mjs';
import { PeerState } from '../src/peer/state.mjs';

function parseFlags(argv) {
	const flags = {};
	const rest = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith('--')) {
			const [name, inline] = arg.slice(2).split('=', 2);
			const next = argv[i + 1];
			flags[name] = inline ?? (next !== undefined && !next.startsWith('--') ? argv[++i] : 'true');
		} else {
			rest.push(arg);
		}
	}
	return { flags, rest };
}

const { flags, rest } = parseFlags(process.argv.slice(2));
const command = rest[0];
const userDataDir = flags['user-data-dir'] ?? process.env.VOLT_PEER_USER_DATA_DIR;
const stateDir = flags.state ?? process.env.VOLT_PEER_STATE ?? (userDataDir ? join(userDataDir, 'agentServer', 'peer') : join(homedir(), '.volt-peer'));
const socketFile = join(stateDir, 'control.sock');
const json = flags.json === 'true';

function fail(message, code = 1) {
	console.error(`volt-peer: ${message}`);
	process.exit(code);
}

function qrMatrix(text) {
	const qr = qrcode(0, 'M');
	qr.addData(text);
	qr.make();
	const size = qr.getModuleCount();
	return { size, dark: (row, col) => row >= 0 && col >= 0 && row < size && col < size && qr.isDark(row, col) };
}

/** The QR code as text, two rows per line, with the quiet zone scanners need. */
function qrText(text) {
	const { size, dark } = qrMatrix(text);
	const lines = [];
	for (let row = -2; row < size + 2; row += 2) {
		let line = '';
		for (let col = -2; col < size + 2; col++) {
			const top = dark(row, col);
			const bottom = dark(row + 1, col);
			line += top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█';
		}
		lines.push(line);
	}
	return lines.join('\n');
}

function qrSvg(text) {
	const { size, dark } = qrMatrix(text);
	const quiet = 4;
	let path = '';
	for (let row = 0; row < size; row++) {
		for (let col = 0; col < size; col++) {
			if (dark(row, col)) {
				path += `M${col + quiet} ${row + quiet}h1v1h-1z`;
			}
		}
	}
	const total = size + quiet * 2;
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * 8}" height="${total * 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

function showPairing(pairing) {
	if (flags['qr-svg']) {
		writeFileSync(flags['qr-svg'], qrSvg(pairing.link), { mode: 0o600 });
	}
	if (json) {
		console.log(JSON.stringify(pairing));
		return;
	}
	console.log(qrText(pairing.link));
	console.log(`\nScan with the device you want to connect, or open this link on it (signed in to Volt Web):\n${pairing.link}\n\nThe code works once and runs out at ${new Date(pairing.expiresAt).toLocaleTimeString()}.`);
}

/** Asks the running bridge. */
function ask(request) {
	return new Promise((resolve, reject) => {
		const socket = net.connect(socketFile);
		let text = '';
		socket.setEncoding('utf8');
		socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
		socket.on('data', chunk => { text += chunk; });
		socket.on('end', () => {
			try {
				const answer = JSON.parse(text);
				answer.ok ? resolve(answer.result) : reject(new Error(answer.error));
			} catch {
				reject(new Error('The bridge did not answer.'));
			}
		});
		socket.on('error', () => reject(new Error('The bridge is not running. Start it with `volt-peer serve`.')));
	});
}

function openInBrowser(url) {
	const [file, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
	execFile(file, args, () => { /* the link is printed too */ });
}

/** Volt's bolt (brand/volt-icon.svg), in the mark's own box. */
const BOLT_PATH = 'M561.9,243.1 L336.4,525.2 A13,13 0 0 0 345.0,546.2 L476.0,561.9 A8,8 0 0 1 482.9,571.6 L439.2,770.0 A13,13 0 0 0 462.1,780.9 L687.6,498.8 A13,13 0 0 0 679.0,477.8 L548.0,462.1 A8,8 0 0 1 541.1,452.4 L584.8,254.0 A13,13 0 0 0 561.9,243.1 Z';

/**
 * The page the browser lands on at the end of a sign-in: dark, on its own (no requests, no
 * scripts), one line of what happened and what to do next.
 * @param {'ok' | 'cancelled' | 'failed'} kind
 */
function callbackPage(kind) {
	const text = {
		ok: { title: 'You’re signed in', body: 'Volt on this computer is connected to your getvolt.dev account. Go back to Volt and choose Connect a device to reach it from your phone.', badge: '<path d="M7 12.5l3.2 3.2L17 9" />', tone: '#4ade80' },
		cancelled: { title: 'Sign-in cancelled', body: 'Nothing changed on this computer. To sign in later, choose Continue with Google in Volt again.', badge: '<path d="M8 8l8 8M16 8l-8 8" />', tone: '#a1a1aa' },
		failed: { title: 'That didn’t work', body: 'This sign-in link ran out or was already used. Go back to Volt and choose Continue with Google again.', badge: '<path d="M12 7.5v5.5M12 16.5v.01" />', tone: '#f87171' },
	}[kind];
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${text.title} · Volt</title><style>
*{box-sizing:border-box;margin:0}
html,body{height:100%}
body{display:grid;place-items:center;padding:24px;background:#0a0a0a;color:#fafafa;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
body::before{content:"";position:fixed;inset:-40% -20% auto;height:80%;background:radial-gradient(closest-side,rgba(255,255,255,.07),transparent);pointer-events:none}
body::after{content:"";position:fixed;inset:0;background-image:linear-gradient(rgba(255,255,255,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.025) 1px,transparent 1px);background-size:44px 44px;mask-image:radial-gradient(ellipse at 50% 35%,#000 20%,transparent 70%);-webkit-mask-image:radial-gradient(ellipse at 50% 35%,#000 20%,transparent 70%);pointer-events:none}
main{position:relative;z-index:1;width:100%;max-width:420px;text-align:center;animation:rise .5s cubic-bezier(.2,.8,.2,1) both}
.mark{position:relative;width:72px;height:72px;margin:0 auto 28px;border-radius:20px;background:linear-gradient(180deg,#1c1c1f,#131315);border:1px solid rgba(255,255,255,.09);box-shadow:0 1px 0 rgba(255,255,255,.06) inset,0 20px 40px -12px rgba(0,0,0,.8);display:grid;place-items:center}
.mark svg{width:26px;height:40px}
.badge{position:absolute;right:-9px;bottom:-9px;width:30px;height:30px;border-radius:50%;background:#0a0a0a;display:grid;place-items:center;animation:pop .35s .25s cubic-bezier(.2,.9,.3,1.4) both}
.badge span{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;background:${text.tone}1f;box-shadow:0 0 0 1px ${text.tone}55 inset}
.badge svg{width:16px;height:16px;fill:none;stroke:${text.tone};stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
h1{font-size:26px;line-height:1.2;font-weight:600;letter-spacing:-.02em}
p{margin-top:12px;color:#a1a1aa}
.hint{margin-top:32px;display:inline-flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.03);color:#71717a;font-size:12.5px}
kbd{font:inherit;font-size:11.5px;color:#d4d4d8;padding:1px 6px;border-radius:5px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05)}
footer{position:fixed;bottom:22px;left:0;right:0;z-index:1;text-align:center;color:#52525b;font-size:12px;letter-spacing:.01em}
@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes pop{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){main,.badge{animation:none}}
</style></head><body><main>
<div class="mark"><svg viewBox="332 236 360 552" aria-hidden="true"><path d="${BOLT_PATH}" fill="#fafafa"/></svg><div class="badge"><span><svg viewBox="0 0 24 24" aria-hidden="true">${text.badge}</svg></span></div></div>
<h1>${text.title}</h1>
<p>${text.body}</p>
<div class="hint">You can close this tab <kbd>⌘W</kbd></div>
</main><footer>Volt · getvolt.dev</footer></body></html>`;
}

/**
 * Signs in with Google in the browser (RFC 8252): Volt Web sends the browser back to a port on
 * this computer's loopback with a one-time code, which only this process can trade for a session,
 * since only it holds the PKCE verifier. Nothing is typed into the terminal.
 */
async function browserLogin(url) {
	const state = randomBytes(24).toString('base64url');
	const verifier = randomBytes(48).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	let settle;
	const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
	const server = http.createServer((req, res) => {
		const at = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (at.pathname !== '/callback') {
			res.writeHead(404).end();
			return;
		}
		const code = at.searchParams.get('code') ?? '';
		const ours = at.searchParams.get('state') === state;
		const ok = code && ours;
		// Cancel on the site's "Sign in Volt on this computer?" comes back with an error: stop waiting.
		const cancelled = !ok && ours && !!at.searchParams.get('error');
		res.writeHead(ok ? 200 : cancelled ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
		res.end(callbackPage(ok ? 'ok' : cancelled ? 'cancelled' : 'failed'));
		if (ok) {
			settle.resolve(code);
		} else if (cancelled) {
			settle.reject(new Error('the sign-in was cancelled in the browser.'));
		}
	});
	await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
	const port = server.address().port;
	const start = `${url}/api/auth/google/start?${new URLSearchParams({ client: 'desktop', port: String(port), state, challenge })}`;
	if (flags['no-browser'] !== 'true') {
		openInBrowser(start);
	}
	(json ? console.error : console.log)(`Sign in with Google in your browser. If it did not open, open this link on this computer:\n${start}\n`);
	const timer = setTimeout(() => settle.reject(new Error('the sign-in was not finished within 5 minutes.')), 5 * 60_000);
	try {
		const code = await result;
		const res = await fetch(`${url}/api/auth/desktop/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier }) });
		const body = await res.json().catch(() => undefined);
		if (!res.ok || !body?.token) {
			throw new Error(body?.message ?? `sign-in failed (${res.status}).`);
		}
		return body;
	} finally {
		clearTimeout(timer);
		server.closeAllConnections?.();
		server.close();
	}
}

if (command === 'login') {
	const url = String(flags.url ?? process.env.VOLT_PEER_URL ?? '').replace(/\/+$/, '');
	if (!/^https?:\/\//.test(url)) {
		fail('give --url: the address of Volt Web.', 2);
	}
	if (!url.startsWith('https://') && !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(url)) {
		fail('Volt Web must be an https:// address: a session token is never sent in clear text over a network.', 2);
	}
	const body = await browserLogin(url).catch(err => fail(err.message));
	const user = { id: String(body.user.id ?? ''), email: String(body.user.email ?? ''), name: typeof body.user.name === 'string' ? body.user.name : null, image: typeof body.user.image === 'string' ? body.user.image : null };
	new PeerState(stateDir).setAccount({ url, token: body.token, email: user.email, name: user.name, image: user.image, expiresAt: body.expiresAt });
	if (json) {
		console.log(JSON.stringify({ user, expiresAt: body.expiresAt }));
	} else {
		console.log(`Signed in to ${url} as ${user.email}.`);
	}
} else if (command === 'whoami') {
	const account = new PeerState(stateDir).account();
	const shown = account ? { url: account.url, email: account.email, name: account.name ?? null, image: account.image ?? null, ...(account.expiresAt ? { expiresAt: account.expiresAt } : {}) } : null;
	if (json) {
		console.log(JSON.stringify({ account: shown }));
	} else {
		console.log(shown ? `Signed in to ${shown.url} as ${shown.email}.` : 'Not signed in.');
	}
} else if (command === 'logout') {
	const state = new PeerState(stateDir);
	const account = state.account();
	if (account) {
		await fetch(`${account.url}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
		state.setAccount(undefined);
	}
	console.log(json ? JSON.stringify({ ok: true }) : 'Signed out.');
} else if (command === 'serve') {
	if (!userDataDir) {
		fail('give --user-data-dir: the Volt profile whose agent server devices connect to.', 2);
	}
	const state = new PeerState(stateDir);
	if (!state.account()) {
		fail('not signed in. Run `volt-peer login --url …` first.');
	}
	const log = message => console.error(message);
	const iceRewrite = Object.fromEntries(String(process.env.VOLT_PEER_ICE_REWRITE ?? '').split(',').map(pair => pair.split('=')).filter(pair => pair.length === 2));
	const bridge = new PeerBridge({
		state,
		agent: new AgentLink(() => agentTargetOf(userDataDir), log),
		name: flags.name ?? hostname().replace(/\.(local|lan|home)$/i, '').replace(/-/g, ' '),
		log,
		rtc: {
			...(flags['port-range'] ? { portRangeBegin: Number(flags['port-range'].split('-')[0]), portRangeEnd: Number(flags['port-range'].split('-')[1]) } : {}),
			...(flags['relay-only'] === 'true' ? { relayOnly: true } : {}),
			iceRewrite,
		},
	});
	const emit = (event, data) => json && console.log(JSON.stringify({ event, at: Date.now(), ...data }));
	bridge.on('signal-state', value => { log(`[volt-peer] signaling ${value}`); emit('signal-state', { value }); });
	bridge.on('pairing-claimed', info => { log(`[volt-peer] "${info.name}" scanned the code`); emit('pairing-claimed', info); });
	bridge.on('session', session => {
		log(`[volt-peer] "${session.name}" connected ${session.relayed ? 'through the relay' : 'directly'} (${session.local?.type ?? '?'} to ${session.remote?.type ?? '?'} ${session.remote?.address ?? ''}) in ${session.setupMs} ms`);
		emit('session', { session });
	});
	bridge.on('session-closed', info => { log(`[volt-peer] ${info.deviceId} disconnected (${info.code})`); emit('session-closed', info); });
	bridge.on('signed-out', () => setTimeout(() => process.exit(3), 100));
	await bridge.start();
	log(`[volt-peer] ${bridge.name} (${bridge.identity.id}) is ready; devices of ${state.account().email} can connect through ${bridge.publicUrl}`);

	if (existsSync(socketFile)) {
		rmSync(socketFile);
	}
	const control = net.createServer(socket => {
		let text = '';
		socket.setEncoding('utf8');
		socket.on('error', () => { /* the asker went away */ });
		socket.on('data', async chunk => {
			text += chunk;
			if (!text.includes('\n') || text.length > 4096) {
				return;
			}
			let answer;
			try {
				const request = JSON.parse(text.slice(0, text.indexOf('\n')));
				switch (request.cmd) {
					case 'pair': answer = { ok: true, result: await bridge.createPairing() }; break;
					case 'status': answer = { ok: true, result: bridge.status() }; break;
					case 'devices': answer = { ok: true, result: bridge.status().devices }; break;
					case 'revoke': answer = { ok: true, result: await bridge.revoke(String(request.id)) }; break;
					case 'audit': answer = { ok: true, result: state.auditTail(Number(request.limit) || 200) }; break;
					default: answer = { ok: false, error: 'unknown command' };
				}
			} catch (err) {
				answer = { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
			socket.end(`${JSON.stringify(answer)}\n`);
		});
	});
	control.listen(socketFile, () => chmodSync(socketFile, 0o600));

	if (flags.pair === 'true') {
		showPairing(await bridge.createPairing());
	}
	let stopping = false;
	const stop = async () => {
		if (stopping) {
			return;
		}
		stopping = true;
		control.close();
		rmSync(socketFile, { force: true });
		await bridge.stop();
		setTimeout(() => { cleanupRtc(); process.exit(0); }, 300);
	};
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
} else if (command === 'pair') {
	showPairing(await ask({ cmd: 'pair' }).catch(err => fail(err.message)));
} else if (command === 'status' || command === 'devices' || command === 'audit') {
	const result = await ask({ cmd: command, limit: flags.limit }).catch(err => fail(err.message));
	if (json || command === 'status') {
		console.log(JSON.stringify(result, undefined, json ? undefined : 2));
	} else if (command === 'devices') {
		for (const device of result) {
			console.log(`${device.id}  ${device.revoked ? 'removed ' : 'trusted '}  ${device.kind.padEnd(8)}  ${device.name}`);
		}
	} else {
		for (const entry of result) {
			const { at, event, ...detail } = entry;
			console.log(`${at}  ${event}  ${JSON.stringify(detail)}`);
		}
	}
} else if (command === 'revoke') {
	if (!rest[1]) {
		fail('give the device id (see `volt-peer devices`).', 2);
	}
	const removed = await ask({ cmd: 'revoke', id: rest[1] }).catch(err => fail(err.message));
	console.log(removed ? 'Removed. It is disconnected and must pair again to come back.' : 'No trusted device has that id.');
} else {
	console.error('usage: volt-peer login|whoami|serve|pair|status|devices|audit|revoke|logout  (see the top of bin/volt-peer.mjs)');
	process.exit(2);
}
