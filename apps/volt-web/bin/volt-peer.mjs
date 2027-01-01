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

const SIGNED_IN_PAGE = '<!doctype html><meta charset="utf-8"><title>Volt</title><body style="font:16px system-ui;margin:4rem;text-align:center"><h1>Signed in</h1><p>Volt on this computer is signed in. You can close this tab.</p>';
const FAILED_PAGE = '<!doctype html><meta charset="utf-8"><title>Volt</title><body style="font:16px system-ui;margin:4rem;text-align:center"><h1>Not signed in</h1><p>Go back to the terminal and run volt-peer login again.</p>';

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
		const ok = code && at.searchParams.get('state') === state;
		res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
		res.end(ok ? SIGNED_IN_PAGE : FAILED_PAGE);
		if (ok) {
			settle.resolve(code);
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
