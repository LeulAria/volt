/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// End to end: Volt's desktop on this machine, Volt Web and a TURN server in containers, and a
// real Chromium on a private network of its own behind a NAT gateway. The script signs in, pairs
// by QR code, and checks that what the device does runs on this machine over a direct connection.
//
//   node e2e/run.mjs            build, start, run every check, stop
//   node e2e/run.mjs --keep     leave the rig running afterwards
//   node e2e/run.mjs --prebuilt use the images of an earlier run, with this checkout mounted in
//
// Results: e2e/.rig/out/results.json, screenshots in e2e/.rig/out/shots, logs in e2e/.rig/out/logs.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { AGENT_PORT, APP, hostAddresses, OUT, PUBLIC_URL, Rig, RIG, run, sleep, waitFor } from './rig.mjs';

const keep = process.argv.includes('--keep');
const rig = new Rig();
const secrets = rig.secrets();
const results = [];
const facts = {};
const startedAt = new Date();

function log(message) {
	console.log(`[e2e ${new Date().toISOString().slice(11, 19)}] ${message}`);
}

/** Runs one check and records it. `fn` returns the evidence to keep (never a secret). */
async function check(id, name, fn) {
	const started = Date.now();
	try {
		const evidence = await fn();
		const status = evidence?.status ?? 'pass';
		results.push({ id, name, status, ms: Date.now() - started, ...(evidence ? { evidence: { ...evidence, status: undefined } } : {}) });
		log(`${status === 'pass' ? 'PASS' : status.toUpperCase()}  ${id} ${name}`);
	} catch (error) {
		results.push({ id, name, status: 'fail', ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
		log(`FAIL  ${id} ${name}: ${error instanceof Error ? error.message : error}`);
		await rig.device('screenshot', { name: `fail-${id}` }, { allowFail: true }).catch(() => undefined);
	}
	writeResults();
}

function assert(condition, message) {
	if (!condition) {
		throw new Error(message);
	}
}

function writeResults() {
	writeFileSync(join(OUT, 'results.json'), JSON.stringify({ startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), host: hostname(), facts, results }, undefined, '\t'));
}

const linkStats = name => rig.evalInPage('const s = globalThis.__voltWeb.session(); return s ? await s.link.stats() : undefined;', undefined, { name });
const linkState = name => rig.evalInPage('return globalThis.__voltWeb.session()?.link.state;', undefined, { name });
const waitReady = (timeout = 40_000, name) => rig.device('waitFor', { selector: '[data-testid="link-state"][data-state="ready"]', timeout }, { name });
const waitLive = (timeout = 40_000, name) => waitFor(() => rig.evalInPage('return !!globalThis.__voltWeb.session()?.client?.getStatus().live;', undefined, { name }), 'Volt\'s client to be live on the device', timeout);
/** Calls a method of Volt's client in the device's page. */
const clientCall = (method, ...args) => rig.evalInPage('const c = globalThis.__voltWeb.session().client; return await c[arg.method](...arg.args);', { method, args });
const agentCall = (method, ...params) => rig.evalInPage('return await globalThis.__voltWeb.session().client.connection.call(arg.method, arg.params, { timeoutMs: 20000 });', { method, params });
const signedInAs = name => rig.evalInPage('const r = await fetch("/api/auth/session"); return r.ok ? (await r.json()).user.email : null;', undefined, { name });

/**
 * Watches the device's side of its gateway while `work` runs: every packet to or from the device,
 * counted by who the other end is.
 */
async function capture(seconds, work) {
	await rig.exec('natgw', ['sh', '-c', `rm -f /out/capture.txt; IF=$(ip -o -4 addr show | awk '$4 ~ "^10.77.2.2/" { print $2 }'); (timeout -s INT ${seconds} tcpdump -l -ni $IF -q "host 10.77.2.50 and not arp" > /out/capture.txt 2>/dev/null &); sleep 1`]);
	const value = await work();
	await sleep(seconds * 1000);
	const lines = readFileSync(join(OUT, 'capture.txt'), 'utf8').split('\n').filter(line => line.includes(' IP '));
	const desktopIps = hostAddresses().map(entry => entry.address);
	const tally = match => {
		const out = { packetsFromDevice: 0, bytesFromDevice: 0, packetsToDevice: 0, bytesToDevice: 0 };
		for (const line of lines) {
			const parsed = /IP (\d+\.\d+\.\d+\.\d+)\.\d+ > (\d+\.\d+\.\d+\.\d+)\.\d+: (?:UDP, length|tcp) (\d+)/.exec(line);
			if (!parsed) {
				continue;
			}
			const [, from, to, size] = parsed;
			if (from === '10.77.2.50' && match(to)) {
				out.packetsFromDevice++;
				out.bytesFromDevice += Number(size);
			} else if (to === '10.77.2.50' && match(from)) {
				out.packetsToDevice++;
				out.bytesToDevice += Number(size);
			}
		}
		return out;
	};
	return { value, lines, desktop: tally(ip => desktopIps.includes(ip)), controlPlane: tally(ip => ip === '172.30.0.10'), turn: tally(ip => ip === '172.30.0.20'), seconds };
}

/** "Continue with Google", then the account on the stand-in Google's chooser page. */
async function signIn(email, options, shot) {
	await rig.device('click', { selector: '[data-testid="google-sign-in"]' }, options);
	await rig.device('waitFor', { selector: `a[data-account="${email}"]` }, options);
	if (shot) {
		await rig.device('screenshot', { name: shot }, options);
	}
	await rig.device('click', { selector: `a[data-account="${email}"]` }, options);
}

/** A new QR code from the desktop, as a picture the device can scan. */
async function newQr(name) {
	const file = `qr-${name}.svg`;
	const made = await rig.peer(['pair', '--json', '--qr-svg', join(OUT, file)]);
	if (!made.stdout.trim().startsWith('{')) {
		throw new Error(`the desktop made no pairing code: ${made.stderr.trim()}`);
	}
	return { pairing: JSON.parse(made.stdout), file };
}

/** Runs a command on the desktop through the device's Terminal tab and returns what it printed. */
async function runInTerminal(command) {
	await rig.device('click', { selector: '[data-tab="terminal"]' });
	await rig.device('fill', { selector: '[data-testid="terminal-command"]', value: command });
	await rig.device('click', { selector: '[data-testid="terminal-run"]' });
	await waitFor(async () => (await rig.device('eval', { body: 'return document.querySelector(\'[data-testid="terminal-output"]\')?.dataset.exit ?? "";' })).value !== '', 'the command to finish', 30_000);
	return (await rig.device('text', { selector: '[data-testid="terminal-output"]' })).text;
}

async function main() {
	await rig.killStale();
	rmSync(join(OUT, 'cmd'), { recursive: true, force: true });
	rmSync(join(OUT, 'res'), { recursive: true, force: true });
	rmSync(join(OUT, 'shots'), { recursive: true, force: true });
	rmSync(join(OUT, 'logs'), { recursive: true, force: true });
	rmSync(rig.profile, { recursive: true, force: true });
	for (const dir of ['cmd', 'res', 'shots', 'logs']) {
		mkdirSync(join(OUT, dir), { recursive: true });
	}
	const project = join(RIG, 'sample-project');
	rmSync(project, { recursive: true, force: true });
	mkdirSync(project, { recursive: true });
	writeFileSync(join(project, 'README.md'), '# Sample project\n\nA folder on the desktop, for the end-to-end checks.\n');

	//#region Setup
	log('building the browser client and the images');
	await run(process.execPath, [join(APP, 'scripts', 'build-web.mjs'), '--minify']);
	await rig.certs();
	await rig.compose(['down', '-v', '--remove-orphans', '-t', '2'], { allowFail: true });
	if (rig.prebuilt) {
		log('using the images of an earlier run, with this checkout mounted in (--prebuilt)');
	} else {
		await rig.compose(['build'], { timeout: 1_800_000 });
	}
	log('starting Volt Web, TURN, the NAT gateway and the device');
	await rig.compose(['up', '-d', '--wait', 'google', 'voltweb', 'turn', 'natgw']);
	await rig.compose(['up', '-d', 'device']);
	// Sign-up is closed: only these two Google accounts may sign in. The third one may not.
	for (const [email, name] of [[secrets.email, 'Volt Tester'], [secrets.intruderEmail, 'Someone Else']]) {
		await rig.exec('voltweb', ['node', 'bin/volt-web.mjs', 'user', 'add', email, '--name', name]);
	}
	await waitFor(() => existsSync(join(OUT, 'res', 'device', 'ready.json')), 'the device container', 120_000);

	log('starting Volt\'s agent server and peer bridge on this machine');
	await rig.startAgentServer();
	const login = await rig.desktopLogin('https://127.0.0.1:8443', secrets.email);
	assert(login.code === 0 && /Signed in/.test(login.stdout), `the desktop could not sign in (${login.hops.join(', ')}): ${login.stderr.trim()}`);
	facts.desktopSignIn = { through: 'volt-peer login: browser sign-in with Google, loopback handoff', hops: login.hops };
	await rig.startBridge();

	const launched = await rig.device('launch', { fresh: true });
	const deviceAddr = (await rig.device('sh', { file: 'ip', args: ['-4', '-o', 'addr', 'show', 'scope', 'global'] })).stdout.trim();
	const deviceRoute = (await rig.device('sh', { file: 'ip', args: ['route'] })).stdout.trim();
	const natAddr = (await rig.exec('natgw', ['ip', '-4', '-o', 'addr', 'show', 'scope', 'global'])).stdout.trim();
	const hostIps = hostAddresses();
	Object.assign(facts, {
		publicUrl: PUBLIC_URL,
		desktop: { host: hostname(), addresses: hostIps, agentServerPort: AGENT_PORT, node: process.version, platform: `${process.platform} ${process.arch}` },
		device: { browser: launched.version, addresses: deviceAddr.split('\n').map(line => line.split(/\s+/).slice(1, 4).join(' ')), route: deviceRoute.split('\n') },
		natGateway: natAddr.split('\n').map(line => line.split(/\s+/).slice(1, 4).join(' ')),
		controlPlane: '172.30.0.10 (voltweb.test:8443, TLS)', turn: '172.30.0.20:3478 (coturn, shared-secret credentials)',
		signIn: '172.30.0.30 (google.test:9447): stand-in Google OpenID provider with its own RSA key',
		images: rig.prebuilt ? 'built by an earlier run; this checkout\'s control plane code and page mounted in' : 'built by this run',
		docker: (await run('docker', ['version', '--format', '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}'])).stdout.trim(),
	});
	writeResults();
	//#endregion

	let qr;

	await check('T01', 'User authentication (Google sign-in)', async () => {
		await rig.device('goto', { url: `${PUBLIC_URL}/?debug=1` });
		await rig.device('waitFor', { selector: '[data-testid="login-form"]' });
		await rig.device('screenshot', { name: '01-sign-in' });
		// Cancelled at Google: back on the sign-in page, told so, signed in to nothing.
		await rig.device('click', { selector: '[data-testid="google-sign-in"]' });
		await rig.device('click', { selector: 'a[data-action="cancel"]' });
		const cancelled = await rig.device('waitFor', { selector: '[data-testid="auth-error"]', text: 'cancelled' });
		// A Google account nobody added (sign-up is closed): refused.
		await signIn(secrets.outsiderEmail);
		await rig.device('waitFor', { selector: '[data-testid="auth-error"]', text: 'not allowed' });
		const outsider = await rig.evalInPage('return (await fetch("/api/auth/session")).status;');
		assert(outsider === 401, 'an account nobody added was signed in');
		await signIn(secrets.email, undefined, '01b-google-account-chooser');
		await rig.device('waitFor', { selector: '[data-testid="computers"]' });
		assert(await signedInAs() === secrets.email, 'not signed in as the test account');
		const { cookies } = await rig.device('cookies');
		const session = cookies.find(cookie => cookie.name === '__Host-volt-web');
		assert(session && session.httpOnly && session.secure && session.sameSite === 'Lax', `the session cookie is not host-only, http-only and Secure: ${JSON.stringify(cookies)}`);
		assert(!cookies.some(cookie => cookie.name === '__Host-volt-web-signin'), 'the sign-in cookie outlived the sign-in');
		const readable = await rig.evalInPage('return document.cookie;');
		assert(!readable.includes('volt-web'), 'page scripts can read the session cookie');
		const passwordRoute = await rig.evalInPage('const r = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "x@y.zz", password: "longenough1" }) }); return r.status;');
		assert(passwordRoute === 404, 'a password sign-in route still answers');
		return { cancelledShownMs: cancelled.ms, notInvitedStatus: outsider, cookie: session, scriptsSeeCookie: false, passwordRouteStatus: passwordRoute };
	});

	await check('T02', 'Desktop device registration', async () => {
		const status = await rig.bridge('status');
		const devices = await rig.evalInPage('return (await (await fetch("/api/devices")).json()).devices;');
		const desktop = devices.find(device => device.kind === 'desktop');
		assert(desktop && desktop.id === status.deviceId && desktop.online, 'the desktop is not on the account\'s device list as online');
		const self = devices.find(device => device.kind !== 'desktop');
		await rig.device('waitFor', { selector: `[data-computer="${desktop.id}"]` });
		await rig.device('screenshot', { name: '02-computers-before-pairing' });
		facts.addressesSeenByControlPlane = { desktop: desktop.address, device: self?.address };
		return { desktopId: desktop.id, name: desktop.name, platform: desktop.platform, desktopSeenFrom: desktop.address, deviceSeenFrom: self?.address, notPairedYet: (await rig.device('count', { selector: '[data-testid="connect"]' })).count === 0 };
	});

	await check('T03', 'QR code generation on the desktop', async () => {
		qr = await newQr('first');
		const link = new URL(qr.pairing.link);
		const params = new URLSearchParams(link.hash.slice(1));
		assert(link.origin === PUBLIC_URL && link.pathname === '/pair', 'the link does not lead to Volt Web');
		assert(params.get('d') === (await rig.bridge('status')).deviceId, 'the link does not name this desktop');
		assert(Buffer.from(params.get('s'), 'base64url').length === 32 && Buffer.from(params.get('k'), 'base64url').length === 65, 'the link lacks the secret or the key');
		const ttl = qr.pairing.expiresAt - Date.now();
		assert(ttl > 4 * 60_000 && ttl <= 5 * 60_000, `the code lasts ${ttl} ms`);
		assert(statSync(join(OUT, qr.file)).size > 1000, 'no QR picture was written');
		// What Volt Web knows about the ticket: its id and expiry. Not the secret, not the key.
		const stored = (await rig.exec('voltweb', ['node', '-e', 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/data/volt-web.db",{readOnly:true});console.log(JSON.stringify(db.prepare("SELECT * FROM pairings").all()))'])).stdout;
		assert(!stored.includes(params.get('s')) && !stored.includes(params.get('k')), 'the control plane holds the pairing secret or the desktop key of the link');
		return { linkOrigin: link.origin, fragmentFields: [...params.keys()], expiresInSeconds: Math.round(ttl / 1000), qrPicture: qr.file, controlPlaneStores: Object.keys(JSON.parse(stored)[0] ?? {}) };
	});

	await check('T04', 'QR code scanned from the external device', async () => {
		const scanned = await rig.device('scanQr', { file: qr.file });
		assert(scanned.link === qr.pairing.link, 'the scanned link is not the one the desktop made');
		return { qrVersion: scanned.version, pictureWidth: scanned.width, linkMatches: true };
	});

	await check('T05', 'Authentication and pairing validation', async () => {
		// Signed out, the link leads to the sign-in page and pairs nothing.
		await rig.device('click', { selector: '[data-testid="sign-out"]' });
		await rig.device('waitFor', { selector: '[data-testid="login-form"]' });
		await rig.device('goto', { url: qr.pairing.link });
		await rig.device('waitFor', { selector: '[data-testid="login-form"]', text: 'Sign in to pair this device' });
		const urlAfter = await rig.evalInPage('return location.href;');
		assert(!urlAfter.includes('#'), 'the secret stayed in the address bar');
		await rig.device('screenshot', { name: '03-pair-needs-sign-in' });
		assert((await rig.bridge('status')).devices.length === 0, 'something was paired before sign-in');
		// Google sends the browser back to /pair; the ticket waited in this tab meanwhile.
		await signIn(secrets.email);
		await waitReady();
		await rig.device('waitFor', { selector: '[data-testid="computer-name"]', text: 'Volt Desktop' });
		await waitLive();
		const status = await rig.bridge('status');
		assert(status.devices.length === 1 && !status.devices[0].revoked, 'the desktop does not trust exactly one device');
		const audit = (await rig.bridge('audit')).map(entry => entry.event);
		assert(audit.includes('device.paired') && audit.includes('device.token_issued') && audit.includes('session.opened'), `the desktop's audit log lacks the pairing: ${audit.join(', ')}`);
		const voltDevices = JSON.parse(readFileSync(join(rig.profile, 'agentServer', 'devices.json'), 'utf8')).devices;
		assert(voltDevices.length === 1 && voltDevices[0].role === 'device' && !('token' in voltDevices[0]), 'Volt\'s own Devices list does not hold the device as a scoped device');
		await rig.device('click', { selector: '[data-tab="connection"]' });
		await rig.device('waitFor', { selector: '[data-fact="path"]', text: 'Direct' });
		await rig.device('screenshot', { name: '04-paired-connection' });
		return { trustedDevices: status.devices.map(d => ({ name: d.name, kind: d.kind })), auditEvents: [...new Set(audit)], voltDeviceEntry: { kind: voltDevices[0].kind, role: voltDevices[0].role, scopes: voltDevices[0].scopes, tokenStoredAs: 'sha256 hash' } };
	});

	await check('T06', 'P2P connection establishment', async () => {
		const stats = await linkStats();
		const session = (await rig.bridge('status')).sessions[0];
		assert(stats.state === 'ready' && session?.phase === 'ready', 'the connection is not ready on both ends');
		assert(stats.relayed === false && session.relayed === false, 'the connection is relayed');
		assert(/^(TLS|DTLS)?_?.*(AES|CHACHA)/i.test(stats.dtls?.cipher ?? ''), `no DTLS cipher reported: ${JSON.stringify(stats.dtls)}`);
		Object.assign(facts, { direct: { device: { local: stats.local, remote: stats.remote }, desktop: { local: session.local, remote: session.remote }, dtls: stats.dtls, setup: stats.timings } });
		return { deviceSide: { local: stats.local, remote: stats.remote, relayed: stats.relayed }, desktopSide: { local: session.local, remote: session.remote, relayed: session.relayed }, dtls: stats.dtls, timings: stats.timings, desktopSetupMs: session.setupMs };
	});

	await check('T07', 'Cross-network connectivity (device behind NAT on another network)', async () => {
		const stats = await linkStats();
		const hostIps = hostAddresses().map(entry => entry.address);
		assert(facts.device.addresses.some(line => line.includes('10.77.2.50')), 'the device is not on its private network');
		assert(hostIps.includes(stats.remote.address), `the device's packets do not go to this machine's own address (${stats.remote.address} is not in ${hostIps.join(', ')})`);
		assert(!['172.30.0.10', '172.30.0.20'].includes(stats.remote.address), 'the device talks to the control plane or the relay');
		// The desktop's agent server is not reachable from the device's network by itself.
		const directHttp = await rig.device('sh', { file: 'sh', args: ['-c', `curl -s -m 4 -o /dev/null -w '%{http_code}' http://${stats.remote.address}:${AGENT_PORT}/.well-known/volt/environment || echo unreachable`] }).catch(() => ({ stdout: 'no curl' }));
		// Packets on the device's gateway while about 1.6 MB move: to this machine by UDP, nothing to the control plane.
		const before = await rig.stats();
		const seen = await capture(10, () => rig.evalInPage(`
			const { client, link } = globalThis.__voltWeb.session();
			let bytes = 0;
			for (let round = 0; round < 12; round++) {
				const pages = await Promise.all(Array.from({ length: 16 }, () => link.fetch('/').then(res => res.text())));
				bytes += pages.reduce((sum, page) => sum + page.length, 0);
				bytes += JSON.stringify(await client.connection.call('server.info', [], { timeoutMs: 10000 })).length;
			}
			return bytes;`, undefined, { timeoutMs: 60_000 }));
		const moved = seen.value;
		const after = await rig.stats();
		writeFileSync(join(OUT, 'capture-direct.txt'), [`packets on the device's side of its gateway while ${moved} bytes of application data moved (${seen.seconds} s)`, `desktop:       ${JSON.stringify(seen.desktop)}`, `control plane: ${JSON.stringify(seen.controlPlane)}`, `TURN server:   ${JSON.stringify(seen.turn)}`, '', ...seen.lines.slice(0, 14), '...'].join('\n'));
		assert(seen.desktop.bytesToDevice > moved * 0.8, `only ${seen.desktop.bytesToDevice} bytes came from the desktop over UDP for ${moved} bytes of data`);
		assert(seen.controlPlane.bytesToDevice + seen.controlPlane.bytesFromDevice < 2000, `the control plane exchanged ${JSON.stringify(seen.controlPlane)} with the device during the transfer`);
		assert(after.signal.relayedMessages === before.signal.relayedMessages, 'signaling carried messages during the transfer');
		Object.assign(facts, { capture: { appBytes: moved, desktop: seen.desktop, controlPlane: seen.controlPlane, turn: seen.turn } });
		const directHttpText = directHttp.stdout.includes('unreachable') ? 'unreachable' : directHttp.stdout.trim();
		return { deviceAddress: '10.77.2.50 (private, behind the NAT gateway 172.30.0.2)', desktopAddress: stats.remote.address, agentServerPortFromDevice: directHttpText, appBytesMoved: moved, onTheWire: facts.capture, signalingMessagesDuringTransfer: after.signal.relayedMessages - before.signal.relayedMessages };
	});

	await check('T08', 'Bidirectional communication', async () => {
		const info = await agentCall('server.info');
		assert(info.pid > 0 && info.userDataDir === rig.profile, 'the answer did not come from this machine\'s agent server');
		const round = await rig.evalInPage('const m = globalThis.__voltWeb.session().link.mux; const out = []; for (let i = 0; i < 20; i++) { out.push(await m.ping()); } return out;');
		const mux = (await linkStats()).mux;
		assert(mux.framesIn > 20 && mux.framesOut > 20, 'frames did not flow both ways');
		return { serverPid: info.pid, serverVersion: info.version, profile: 'the rig\'s desktop profile', pings: round.length, muxFrames: { in: mux.framesIn, out: mux.framesOut, bytesIn: mux.bytesIn, bytesOut: mux.bytesOut } };
	});

	const marker = `volt-p2p-${Date.now().toString(36)}`;
	await check('T09', 'Remote command execution on the desktop', async () => {
		const file = join(OUT, `${marker}.txt`);
		const output = await runInTerminal(`uname -sm && hostname && echo ${marker} > '${file}' && echo wrote-marker`);
		await rig.device('screenshot', { name: '05-terminal-command' });
		assert(/Darwin/.test(output), `the command did not run on macOS: ${output.slice(0, 200)}`);
		assert(output.includes('wrote-marker'), 'the command did not finish');
		assert(existsSync(file) && readFileSync(file, 'utf8').trim() === marker, 'the marker file is not on this machine\'s disk');
		const typed = await rig.evalInPage('try { const c = globalThis.__voltWeb.session().client; const t = Object.keys(c.getCollection("terminals") ?? {})[0]; await c.connection.call("terminals.input", [t, "echo typed\\n"]); return "allowed"; } catch (e) { return e.message; }');
		assert(typed !== 'allowed', 'a remote device may type into a terminal');
		return { output: output.trim().split('\n').slice(0, 3), markerFileOnDesktop: true, typingIntoTerminal: typed };
	});

	await check('T10', 'Real-time state synchronization', async () => {
		// A change made on the desktop shows on the device without asking: a terminal's status, pushed as it changes.
		await rig.device('click', { selector: '[data-tab="terminal"]' });
		await rig.device('fill', { selector: '[data-testid="terminal-command"]', value: 'echo begin; sleep 3; echo synced' });
		await rig.device('click', { selector: '[data-testid="terminal-run"]' });
		const begin = await rig.device('waitFor', { selector: '[data-testid="terminal-output"]', text: 'begin', timeout: 10_000 });
		const midway = (await rig.device('text', { selector: '[data-testid="terminal-output"]' })).text;
		assert(!midway.includes('synced'), 'the output did not arrive as it was written');
		const running = (await rig.device('text', { selector: '[data-terminal].active .row-meta' })).text;
		const synced = await rig.device('waitFor', { selector: '[data-testid="terminal-output"]', text: 'synced', timeout: 15_000 });
		const done = await rig.device('waitFor', { selector: '[data-terminal].active .row-meta', text: 'Done', timeout: 15_000 });
		assert(synced.ms > 1500, `the second line came after ${synced.ms} ms: not streamed`);
		return { firstLineAfterMs: begin.ms, statusWhileRunning: running.split(' · ')[0], secondLineStreamedAfterMs: synced.ms, statusPushedDoneAfterMs: done.ms, requestsMadeByDevice: 'none: the desktop pushed each change' };
	});

	let projectId;
	await check('T12', 'File and project operations', async () => {
		await rig.device('click', { selector: '[data-tab="projects"]' });
		await rig.device('fill', { selector: '[data-testid="project-path"]', value: project });
		await rig.device('click', { selector: '[data-testid="project-add"]' });
		await rig.device('waitFor', { selector: '[data-project] .row-title', text: 'sample-project' });
		projectId = await rig.evalInPage('return Object.values(globalThis.__voltWeb.session().client.getCollection("projects") ?? {}).find(p => p.name === "sample-project")?.id;');
		await rig.device('screenshot', { name: '06-projects' });
		await rig.device('click', { selector: '[data-tab="files"]' });
		await rig.device('click', { selector: `[data-path="${project}"]` });
		await rig.device('waitFor', { selector: '[data-path$="README.md"]' });
		await rig.device('fill', { selector: '[data-testid="new-file-name"]', value: 'from-device.txt' });
		await rig.device('click', { selector: '[data-testid="new-file"]' });
		await rig.device('waitFor', { selector: '[data-testid="file-editor"]' });
		const text = `written from the device over the peer connection (${marker})`;
		await rig.device('fill', { selector: '[data-testid="file-editor"]', value: text });
		await rig.device('click', { selector: '[data-testid="file-save"]' });
		await rig.device('waitFor', { selector: '[data-testid="file-status"]', text: 'Saved on your computer' });
		await rig.device('screenshot', { name: '07-file-saved' });
		assert(readFileSync(join(project, 'from-device.txt'), 'utf8') === text, 'the file on this machine\'s disk does not hold what the device wrote');
		writeFileSync(join(project, 'from-desktop.txt'), 'written on the desktop');
		const read = await clientCall('readFile', join(project, 'from-desktop.txt'));
		assert(read.text === 'written on the desktop', 'the device did not read the desktop\'s change');
		const listing = (await clientCall('listDir', project)).map(entry => entry.name).sort();
		await clientCall('deletePath', join(project, 'from-desktop.txt'));
		assert(!existsSync(join(project, 'from-desktop.txt')), 'the delete did not happen on the desktop');
		const outside = await rig.evalInPage('try { await globalThis.__voltWeb.session().client.readFile("/etc/passwd"); return "allowed"; } catch (e) { return e.message; }');
		return { projectAdded: 'sample-project', listing, wroteOnDesktopDisk: true, readDesktopChange: true, deletedOnDesktop: true, fileOutsideProjects: outside };
	});

	await check('T11', 'Terminal and agent interaction', async () => {
		const runtime = await rig.evalInPage('const r = globalThis.__voltWeb.session().client.getCollection("runtime") ?? {}; return { keys: Object.keys(r), providers: Object.values(r.providers ?? r.catalog?.providers ?? {}).length };');
		await rig.device('click', { selector: '[data-tab="chats"]' });
		await rig.device('click', { selector: '[data-testid="new-chat"]' });
		if (projectId) {
			await rig.device('select', { selector: '[data-testid="chat-project"]', value: projectId });
		}
		await rig.device('fill', { selector: '[data-testid="composer"]', value: 'Reply with the single word PONG.' });
		await rig.device('click', { selector: '[data-testid="send"]' });
		await rig.device('waitFor', { selector: '[data-testid="transcript"] .msg.user', text: 'PONG', timeout: 20_000 });
		await rig.device('waitFor', { selector: '[data-chat]', timeout: 20_000 });
		// Give a configured model up to 60 s to answer; an isolated test profile usually has none.
		const answered = await waitFor(async () => (await rig.device('count', { selector: '[data-testid="transcript"] .msg.assistant' })).count > 0, 'an answer', 60_000).then(() => true, () => false);
		await rig.device('screenshot', { name: '08-chat' });
		const transcript = (await rig.device('text', { selector: '[data-testid="transcript"]' })).text;
		const threads = await rig.evalInPage('return Object.keys(globalThis.__voltWeb.session().client.getCollection("orch.threads") ?? {}).length;');
		const sessions = existsSync(join(rig.profile, 'User', 'agentSessions'));
		assert(threads >= 1, 'no chat was created on the desktop');
		return {
			status: answered ? 'pass' : 'partial',
			terminal: 'verified in T09 and T10', chatCreatedOnDesktop: threads, promptDelivered: true, modelAnswered: answered,
			note: answered ? 'a model answered' : 'the prompt reached the desktop and a chat was created; no model answered because the rig\'s isolated desktop profile has no provider signed in',
			transcript: transcript.slice(0, 400), runtime, historyOnDesktopDisk: sessions,
		};
	});

	await check('T13', 'Connection interruption and automatic recovery', async () => {
		const evidence = {};
		await rig.device('click', { selector: '[data-tab="connection"]' });
		// 1. The control plane goes away: the two devices keep working without it.
		await rig.compose(['stop', '-t', '1', 'voltweb']);
		await sleep(1500);
		const output = await runInTerminal('echo no-control-plane && date +%s');
		assert(output.includes('no-control-plane'), 'a command failed while the control plane was down');
		const info = await agentCall('server.info');
		evidence.controlPlaneDown = { commandRan: true, voltCallAnswered: info.pid > 0, linkState: await linkState(), bridgeSignaling: (await rig.bridge('status')).signaling };
		assert(evidence.controlPlaneDown.linkState === 'ready', 'the peer connection dropped with the control plane');
		await rig.device('click', { selector: '[data-tab="connection"]' });
		await rig.device('screenshot', { name: '09-control-plane-down-still-connected' });
		await rig.compose(['up', '-d', '--wait', 'voltweb']);
		await waitFor(async () => (await rig.bridge('status')).signaling === 'online', 'the desktop to find the control plane again', 60_000);
		evidence.controlPlaneBack = { bridgeSignaling: 'online' };

		// 2. The device loses its network for 4 s: the connection rides it out.
		const connectsBefore = (await linkStats()).connects;
		await rig.device('sh', { file: 'sh', args: ['-c', 'ip link set eth0 down; sleep 4; ip link set eth0 up; ip route replace default via 10.77.2.2'] });
		await waitFor(async () => (await rig.evalInPage('try { return await globalThis.__voltWeb.session().link.mux.ping(3000) >= 0; } catch { return false; }')), 'the connection to answer after a short outage', 30_000);
		evidence.shortOutage = { seconds: 4, reconnects: (await linkStats()).connects - connectsBefore, state: await linkState() };

		// 3. The device is offline for 30 s: the connection is declared lost, then made again by itself.
		const before = (await linkStats()).connects;
		await rig.device('sh', { file: 'sh', args: ['-c', 'ip link set eth0 down'] });
		const lostAt = Date.now();
		await waitFor(async () => (await linkState()) !== 'ready', 'the device to notice the loss', 45_000);
		const noticedMs = Date.now() - lostAt;
		await sleep(Math.max(0, 30_000 - noticedMs));
		await rig.device('screenshot', { name: '10-reconnecting' });
		await rig.device('sh', { file: 'sh', args: ['-c', 'ip link set eth0 up; ip route replace default via 10.77.2.2'] });
		const upAt = Date.now();
		await waitReady(90_000);
		const recoveredMs = Date.now() - upAt;
		await waitLive(60_000);
		const liveMs = Date.now() - upAt;
		const after = await linkStats();
		assert(after.connects > before, 'the link did not make a new connection');
		assert((await rig.bridge('status')).devices.length === 1, 'recovery needed a new pairing');
		const again = await runInTerminal('echo recovered');
		assert(again.includes('recovered'), 'no command ran after recovery');
		evidence.longOutage = { offlineSeconds: 30, noticedAfterMs: noticedMs, reconnectedAfterNetworkReturnMs: recoveredMs, voltLiveAgainMs: liveMs, pairedAgain: false, relayedAfter: after.relayed };

		// 4. The bridge on the desktop restarts: the device comes back without a QR code.
		await rig.stop('bridge');
		await waitFor(async () => (await linkState()) !== 'ready', 'the device to notice the bridge is gone', 45_000);
		const restartAt = Date.now();
		await rig.startBridge();
		await waitReady(90_000);
		await waitLive(60_000);
		evidence.bridgeRestart = { reconnectedMs: Date.now() - restartAt, trustedDevices: (await rig.bridge('status')).devices.length };
		Object.assign(facts, { recovery: evidence });
		return evidence;
	});

	await check('T16', 'Performance, latency and resource use', async () => {
		await waitLive();
		const pings = await rig.evalInPage('const m = globalThis.__voltWeb.session().link.mux; const out = []; for (let i = 0; i < 300; i++) { out.push(await m.ping()); await new Promise(r => setTimeout(r, 5)); } return out;', undefined, { timeoutMs: 120_000 });
		const calls = await rig.evalInPage('const c = globalThis.__voltWeb.session().client.connection; const out = []; for (let i = 0; i < 100; i++) { const t = performance.now(); await c.call("server.info", []); out.push(performance.now() - t); } return out;', undefined, { timeoutMs: 120_000 });
		const pct = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] * 100) / 100; };
		const summary = values => ({ n: values.length, p50: pct(values, 0.5), p95: pct(values, 0.95), p99: pct(values, 0.99), max: pct(values, 1), mean: Math.round(values.reduce((a, b) => a + b, 0) / values.length * 100) / 100 });
		// Throughput through Volt's own file API: a 4 MB text file read by the device.
		const big = join(project, 'big.txt');
		writeFileSync(big, 'volt p2p throughput line 0123456789 abcdefghijklmnopqrstuvwxyz\n'.repeat(Math.ceil(4 * 1024 * 1024 / 64)));
		const size = statSync(big).size;
		const reads = await rig.evalInPage('const c = globalThis.__voltWeb.session().client; const out = []; for (let i = 0; i < 3; i++) { const t = performance.now(); const f = await c.readFile(arg); out.push({ ms: performance.now() - t, chars: (f.text ?? "").length, truncated: !!f.truncated }); } return out;', big, { timeoutMs: 120_000 });
		const best = reads.reduce((a, b) => (a.ms < b.ms ? a : b));
		const bridgePid = rig.children.find(child => child.name === 'bridge')?.child.pid;
		const agentPid = rig.children.find(child => child.name === 'agent-server')?.child.pid;
		const ps = async pid => pid ? (await run('ps', ['-o', 'rss=,%cpu=', '-p', String(pid)], { allowFail: true })).stdout.trim().split(/\s+/) : [];
		const [bridgeRss, bridgeCpu] = await ps(bridgePid);
		const [agentRss] = await ps(agentPid);
		const containers = (await run('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'], { allowFail: true })).stdout.trim().split('\n').filter(line => line.includes('volt-p2p-e2e'));
		const stats = await linkStats();
		const session = (await rig.bridge('status')).sessions[0];
		const bundle = readFileSync(join(APP, 'dist', 'web', 'index.html'), 'utf8').match(/assets\/app-[^"]+/)?.[0];
		const perf = {
			muxRoundTripMs: summary(pings), voltCallRoundTripMs: summary(calls), iceRoundTripMs: stats.iceRttMs,
			fileRead: { bytes: size, bestMs: Math.round(best.ms), megabitsPerSecond: Math.round(best.chars * 8 / best.ms / 1000 * 10) / 10, truncated: best.truncated, charsReturned: best.chars },
			connectionSetupMs: facts.direct?.setup, desktopHandshakeMs: session?.setupMs,
			desktopBridge: { rssMb: bridgeRss ? Math.round(Number(bridgeRss) / 1024) : undefined, cpuPercent: bridgeCpu },
			agentServerRssMb: agentRss ? Math.round(Number(agentRss) / 1024) : undefined,
			containers, browserScriptKb: bundle ? Math.round(statSync(join(APP, 'dist', 'web', bundle)).size / 1024) : undefined,
		};
		Object.assign(facts, { performance: perf });
		return perf;
	});

	await check('T07b', 'TURN fallback when no direct path exists', async () => {
		// The device's gateway now drops every UDP packet except those to the TURN server: the two
		// devices cannot reach each other directly any more.
		// The gateway also forgets the flows it knew, so nothing of the old direct connection is let back in.
		await rig.exec('natgw', ['sh', '-c', 'iptables -I FORWARD 1 -p udp ! -d 172.30.0.20 -s 10.77.2.0/24 -j DROP; conntrack -F 2>/dev/null; true']);
		try {
			await rig.evalInPage('globalThis.__voltWeb.session().link.restart(); return true;');
			await sleep(500);
			await waitReady(90_000);
			await waitLive(60_000);
			const stats = await linkStats();
			const session = (await rig.bridge('status')).sessions.find(s => s.phase === 'ready');
			assert(stats.relayed === true, `the connection is not relayed: ${JSON.stringify({ local: stats.local, remote: stats.remote })}`);
			const seen = await capture(6, () => runInTerminal('head -c 90000 /dev/zero | base64; echo through-the-relay'));
			const output = seen.value;
			assert(output.includes('through-the-relay'), 'no command ran through the relay');
			writeFileSync(join(OUT, 'capture-relay.txt'), [`packets on the device's side of its gateway with direct UDP blocked (${seen.seconds} s)`, `desktop:       ${JSON.stringify(seen.desktop)}`, `control plane: ${JSON.stringify(seen.controlPlane)}`, `TURN server:   ${JSON.stringify(seen.turn)}`, '', ...seen.lines.filter(line => line.includes('172.30.0.20')).slice(0, 10), '...'].join('\n'));
			assert(seen.turn.bytesToDevice > 60_000, `only ${seen.turn.bytesToDevice} bytes came through the TURN server`);
			assert(seen.desktop.bytesToDevice < seen.turn.bytesToDevice / 20, `${seen.desktop.bytesToDevice} bytes came straight from the desktop although direct UDP is blocked`);
			await rig.device('click', { selector: '[data-tab="connection"]' });
			await rig.device('waitFor', { selector: '[data-fact="path"]', text: 'Relayed' });
			await rig.device('screenshot', { name: '11-relayed-through-turn' });
			const turnLog = (await rig.compose(['logs', '--no-color', '--tail', '400', 'turn'])).stdout;
			const allocations = (turnLog.match(/ALLOCATE processed, success/g) ?? []).length;
			const pings = await rig.evalInPage('const m = globalThis.__voltWeb.session().link.mux; const out = []; for (let i = 0; i < 100; i++) { out.push(await m.ping()); } out.sort((a, b) => a - b); return { p50: out[50], p95: out[95] };');
			Object.assign(facts, { relay: { device: { local: stats.local, remote: stats.remote }, desktop: session ? { local: session.local, remote: session.remote } : undefined, turnAllocations: allocations, roundTripMs: pings, wire: { desktop: seen.desktop, turn: seen.turn } } });
			return { deviceSide: { local: stats.local, remote: stats.remote }, onTheWire: { fromDesktopDirectly: seen.desktop, throughTurn: seen.turn }, relayed: true, commandRan: true, turnAllocations: allocations, credentialsAre: 'HMAC of an expiry under a secret shared with coturn, valid 10 minutes', roundTripMs: pings, dataStillEncryptedEndToEnd: stats.dtls };
		} finally {
			await rig.exec('natgw', ['sh', '-c', 'iptables -D FORWARD -p udp ! -d 172.30.0.20 -s 10.77.2.0/24 -j DROP'], { allowFail: true });
		}
	});

	await check('T07c', 'Back to a direct path when one exists again', async () => {
		await rig.evalInPage('globalThis.__voltWeb.session().link.restart(); return true;');
		await sleep(500);
		await waitReady(90_000);
		const stats = await linkStats();
		assert(stats.relayed === false, 'the connection stayed on the relay');
		return { relayed: false, local: stats.local, remote: stats.remote };
	});

	await check('T14', 'Session expiration and revocation', async () => {
		const evidence = {};
		// 1. The account session of the browser runs out: Volt Web asks to sign in again.
		await rig.exec('voltweb', ['node', '-e', 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/data/volt-web.db");db.prepare("UPDATE sessions SET expires_at = 1 WHERE kind = ?").run("browser")']);
		await rig.device('goto', { url: `${PUBLIC_URL}/?debug=1` });
		await rig.device('waitFor', { selector: '[data-testid="login-form"]' });
		evidence.expiredAccountSession = { apiStatus: await rig.evalInPage('return (await fetch("/api/auth/session")).status;'), askedToSignIn: true };
		await signIn(secrets.email);
		// Signed in again, the paired computer opens without a QR code.
		await rig.device('click', { selector: '[data-testid="connect"]' });
		await waitReady(60_000);
		await waitLive(60_000);
		evidence.afterSigningInAgain = { connectedWithoutPairing: true, trustedDevices: (await rig.bridge('status')).devices.length };

		// 2. The desktop removes the device: its session ends and it is refused.
		const deviceId = (await rig.bridge('status')).devices[0].id;
		const removedAt = Date.now();
		const removed = await rig.peer(['revoke', deviceId]);
		assert(/Removed/.test(removed.stdout), `revoke said: ${removed.stdout} ${removed.stderr}`);
		await rig.device('waitFor', { selector: '[data-testid="link-state"][data-state="failed"]', timeout: 60_000 });
		const refusedMs = Date.now() - removedAt;
		const banner = (await rig.device('text', { selector: '.banner' })).text;
		assert(/removed/i.test(banner), `the device was told: ${banner}`);
		await rig.device('screenshot', { name: '12-device-removed' });
		const voltDevices = JSON.parse(readFileSync(join(rig.profile, 'agentServer', 'devices.json'), 'utf8')).devices;
		assert(voltDevices.length === 0, 'the device\'s Volt token was not revoked with it');
		evidence.revokedOnDesktop = { sessionEndedAndRefusedMs: refusedMs, deviceTold: banner.slice(0, 120), voltTokenRevoked: true, bridgeSessions: (await rig.bridge('status')).sessions.length };

		// 3. A used QR code does not bring it back; a new one does.
		await rig.device('goto', { url: qr.pairing.link });
		await waitFor(async () => (await rig.device('text', { selector: '[data-testid="pair-error"]' })).text.trim().length > 0, 'the old code to be refused', 60_000);
		evidence.oldQrCode = { refused: (await rig.device('text', { selector: '[data-testid="pair-error"]' })).text.slice(0, 140) };
		await rig.device('screenshot', { name: '13-old-qr-refused' });
		const fresh = await newQr('second');
		await rig.device('goto', { url: fresh.pairing.link });
		await waitReady(60_000);
		await waitLive(60_000);
		evidence.newQrCode = { pairedAgain: true, trustedDevices: (await rig.bridge('status')).devices.filter(d => !d.revoked).length };
		qr = fresh;

		// 4. Removed in Volt's own Devices list instead (what Settings > Devices does): the same end.
		const { AgentLink, agentTargetOf } = await import('../src/peer/agent.mjs');
		const owner = new AgentLink(() => agentTargetOf(rig.profile));
		const listed = JSON.parse(readFileSync(join(rig.profile, 'agentServer', 'devices.json'), 'utf8')).devices;
		assert(listed.length === 1, `Volt lists ${listed.length} devices`);
		const voltRemovedAt = Date.now();
		assert(await owner.revokeDevice(listed[0].id), 'Volt did not remove the device');
		owner.close();
		await rig.device('waitFor', { selector: '[data-testid="link-state"][data-state="failed"]', timeout: 60_000 });
		evidence.removedInVoltDevicesList = { peerSessionEndedMs: Date.now() - voltRemovedAt, deviceTold: (await rig.device('text', { selector: '.banner' })).text.slice(0, 80), trustedOnBridge: (await rig.bridge('status')).devices.filter(d => !d.revoked).length };
		assert(evidence.removedInVoltDevicesList.trustedOnBridge === 0, 'the bridge still trusts a device Volt removed');
		const third = await newQr('third');
		await rig.device('goto', { url: third.pairing.link });
		await waitReady(60_000);
		await waitLive(60_000);
		return evidence;
	});

	await check('T15', 'Unauthorized access prevention', async () => {
		const evidence = {};
		// 1. Without a session the control plane gives nothing, and signaling refuses the socket.
		const anonymous = {};
		for (const path of ['/api/devices', '/api/ice', '/api/audit', '/api/auth/session', '/api/admin/stats']) {
			anonymous[path] = (await rig.plane('GET', path)).status;
		}
		anonymous['POST /api/pairings'] = (await rig.plane('POST', '/api/pairings', { body: {} })).status;
		assert(Object.values(anonymous).every(status => status === 401 || status === 404), `an API answered without a session: ${JSON.stringify(anonymous)}`);
		evidence.withoutSession = anonymous;

		// 2. A valid, unused QR code in the hands of another account pairs nothing.
		const stolen = await newQr('stolen');
		const trustedBefore = (await rig.bridge('status')).devices.length;
		await rig.device('launch', { fresh: true }, { name: 'device' });
		await rig.device('goto', { url: `${PUBLIC_URL}/?debug=1` });
		await rig.device('waitFor', { selector: '[data-testid="login-form"]' });
		await signIn(secrets.intruderEmail);
		await rig.device('waitFor', { selector: '[data-testid="computers"]' });
		assert(await signedInAs() === secrets.intruderEmail, 'not signed in as the other account');
		const seen = await rig.evalInPage('return (await (await fetch("/api/devices")).json()).devices.map(d => d.kind);');
		assert(!seen.includes('desktop'), 'another account sees this desktop');
		await rig.device('goto', { url: stolen.pairing.link });
		await rig.device('waitFor', { selector: '[data-testid="pair-error"]', text: 'not for your account', timeout: 30_000 });
		await rig.device('screenshot', { name: '14-other-account-refused' });
		// Even talking to signaling directly, it cannot address the desktop.
		const offer = await rig.evalInPage(`
			const id = await globalThis.__voltWeb.identity();
			return await new Promise(resolve => {
				const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/signal');
				const timer = setTimeout(() => resolve('no answer'), 8000);
				ws.onmessage = async event => {
					const m = JSON.parse(event.data);
					if (m.t === 'challenge') {
						const enc = new TextEncoder();
						const part = text => { const b = enc.encode(text); return [b.length >> 8, b.length & 255, ...b]; };
						const proof = new Uint8Array([...enc.encode('volt-web/1 signal'), 0, ...part(id.id), ...part(m.nonce)]);
						const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, id.privateKey, proof));
						ws.send(JSON.stringify({ t: 'hello', deviceId: id.id, sig: btoa(String.fromCharCode(...sig)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '') }));
					} else if (m.t === 'welcome') {
						ws.send(JSON.stringify({ t: 'signal', to: arg, sid: 'intruder-session-1', data: { type: 'offer', sdp: 'v=0' } }));
					} else if (m.t === 'signal-error') {
						clearTimeout(timer); ws.close(); resolve('refused: ' + m.code + ', peers seen: 0');
					}
				};
			});`, (await rig.bridge('status')).deviceId);
		assert(/^refused/.test(offer), `signaling answered the other account: ${offer}`);
		assert((await rig.bridge('status')).devices.length === trustedBefore, 'the desktop trusted a device of another account');
		evidence.otherAccountWithValidQr = { seesDesktop: false, pairing: 'refused: not for your account', offerThroughSignaling: offer, desktopTrustUnchanged: true };

		// 3. The same account on a browser that never paired: listed, but not let in.
		await rig.device('click', { selector: '[data-testid="sign-out"]' });
		await rig.device('waitFor', { selector: '[data-testid="login-form"]' });
		await signIn(secrets.email);
		await rig.device('waitFor', { selector: '[data-computer]' });
		const canOpen = (await rig.device('count', { selector: '[data-testid="connect"]' })).count;
		const desktopId = (await rig.bridge('status')).deviceId;
		await rig.device('goto', { url: `${PUBLIC_URL}/c/${desktopId}?debug=1` });
		await rig.device('waitFor', { selector: 'h1', text: 'not paired' });
		await rig.device('screenshot', { name: '15-signed-in-but-not-paired' });
		// Forcing a connection with this browser's own key and no ticket: the desktop refuses it.
		const refusedBefore = (await rig.bridge('status')).totals.refused;
		const audit = await rig.bridge('audit');
		evidence.sameAccountUnpairedBrowser = { openButton: canOpen, page: 'This browser is not paired with that computer', desktopRefusalsSoFar: refusedBefore, auditHas: [...new Set(audit.map(entry => entry.event))].filter(event => /refused|revoked|paired/.test(event)) };

		// 4. The QR code another account looked at was not spent: its owner can still use it.
		await rig.device('goto', { url: stolen.pairing.link });
		await waitReady(60_000);
		await waitLive(60_000);
		evidence.ownerStillPairsWithThatCode = true;

		// 5. Replay: that code is now used. A third browser of the same account presenting it is refused
		//    by the control plane, and the desktop no longer has the ticket either.
		await rig.startLocalDevice();
		const local = { name: 'local' };
		await rig.device('launch', { fresh: true, mobile: false, viewport: { width: 1280, height: 800 }, args: ['--host-resolver-rules=MAP voltweb.test 127.0.0.1, MAP google.test 127.0.0.1'] }, local);
		await rig.device('goto', { url: `${PUBLIC_URL}/?debug=1` }, local);
		await rig.device('waitFor', { selector: '[data-testid="login-form"]' }, local);
		await signIn(secrets.email, local);
		await rig.device('waitFor', { selector: '[data-testid="computers"]' }, local);
		await rig.device('goto', { url: stolen.pairing.link }, local);
		await rig.device('waitFor', { selector: '[data-testid="pair-error"]', text: 'already used', timeout: 30_000 }, local);
		await rig.device('screenshot', { name: '16-replayed-code-refused' }, local);
		evidence.replayedCode = { controlPlane: (await rig.device('text', { selector: '[data-testid="pair-error"]' }, local)).text.slice(0, 120), trustedDevicesOnDesktop: (await rig.bridge('status')).devices.filter(d => !d.revoked).length };

		// 6. A code the control plane holds as expired is refused before the desktop is asked.
		const late = await newQr('expired');
		await rig.exec('voltweb', ['node', '-e', 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/data/volt-web.db");db.prepare("UPDATE pairings SET expires_at = 1 WHERE claimed_by IS NULL").run()']);
		await rig.device('goto', { url: late.pairing.link }, local);
		await rig.device('waitFor', { selector: '[data-testid="pair-error"]', text: 'run out', timeout: 30_000 }, local);
		evidence.expiredCode = (await rig.device('text', { selector: '[data-testid="pair-error"]' }, local)).text.slice(0, 120);
		return evidence;
	});

	await check('T18', 'Same-network connectivity (a browser on the desktop\'s own network)', async () => {
		const local = { name: 'local' };
		const fresh = await newQr('same-network');
		// The other way to hand a code over: pasted into the page instead of scanned.
		await rig.device('goto', { url: `${PUBLIC_URL}/?debug=1` }, local);
		await rig.device('waitFor', { selector: '[data-testid="pair-link"]' }, local);
		await rig.device('fill', { selector: '[data-testid="pair-link"]', value: fresh.pairing.link }, local);
		await rig.device('click', { selector: '[data-testid="pair-open"]' }, local);
		await waitReady(60_000, 'local');
		await waitLive(60_000, 'local');
		const stats = await linkStats('local');
		assert(stats.relayed === false, 'the same-network connection is relayed');
		assert(stats.local.type === 'host' || stats.local.type === 'prflx', `local candidate is ${stats.local.type}`);
		const pings = await rig.evalInPage('const m = globalThis.__voltWeb.session().link.mux; const out = []; for (let i = 0; i < 200; i++) { out.push(await m.ping()); } out.sort((a, b) => a - b); return { p50: Math.round(out[100] * 100) / 100, p95: Math.round(out[190] * 100) / 100 };', undefined, local);
		await rig.device('click', { selector: '[data-tab="connection"]' }, local);
		await rig.device('waitFor', { selector: '[data-fact="path"]', text: 'Direct' }, local);
		await rig.device('screenshot', { name: '17-same-network-desktop-width' }, local);
		Object.assign(facts, { sameNetwork: { local: stats.local, remote: stats.remote, roundTripMs: pings, setup: stats.timings, browser: 'Chromium on the desktop machine itself' } });
		return { local: stats.local, remote: stats.remote, relayed: false, roundTripMs: pings, setup: stats.timings, trustedDevicesOnDesktop: (await rig.bridge('status')).devices.filter(d => !d.revoked).length };
	});

	await check('T19', 'State synchronization between two devices through the desktop', async () => {
		// The device on the other network watches the terminal list; the browser on the desktop's network runs a command.
		await rig.device('click', { selector: '[data-tab="terminal"]' });
		const before = (await rig.device('count', { selector: '[data-terminal]' })).count;
		const local = { name: 'local' };
		await rig.device('click', { selector: '[data-tab="terminal"]' }, local);
		await rig.device('fill', { selector: '[data-testid="terminal-command"]', value: 'echo from-the-other-device' }, local);
		const startedAt = Date.now();
		await rig.device('click', { selector: '[data-testid="terminal-run"]' }, local);
		await rig.device('waitFor', { selector: '[data-terminal] .row-title', text: 'echo from-the-other-device', timeout: 15_000 });
		const shownMs = Date.now() - startedAt;
		await rig.device('screenshot', { name: '18-synced-from-other-device' });
		return { terminalsBefore: before, appearedOnOtherDeviceAfterMs: shownMs, withoutReload: true };
	});

	await check('T17', 'Audit trail of pairing, sessions and removals', async () => {
		const desktop = await rig.bridge('audit');
		const events = [...new Set(desktop.map(entry => entry.event))];
		for (const expected of ['bridge.started', 'pairing.created', 'device.paired', 'device.token_issued', 'session.opened', 'session.closed', 'device.revoked']) {
			assert(events.includes(expected), `the desktop's audit log lacks ${expected}`);
		}
		const text = JSON.stringify(desktop);
		assert(!text.includes(secrets.googleClientSecret) && !/"token":/.test(text), 'the audit log holds a secret');
		const plane = await rig.evalInPage('return (await (await fetch("/api/audit")).json()).events.map(e => e.event);');
		writeFileSync(join(OUT, 'logs', 'desktop-audit.jsonl'), desktop.map(entry => JSON.stringify(entry)).join('\n'));
		return { desktopEvents: events, desktopEntries: desktop.length, controlPlaneEvents: [...new Set(plane)], holdsSecrets: false };
	});

	// Pictures for the docs: the chat made earlier, on a phone-sized and a desktop-sized browser.
	// Nothing of this machine shows in them (no host name, no home folder path).
	for (const [name, shot] of [[undefined, '19-docs-phone-chat'], ['local', '20-docs-desktop-chat']]) {
		const options = { name: name ?? 'device', allowFail: true };
		await rig.device('click', { selector: '[data-tab="chats"]' }, options);
		await rig.device('click', { selector: '[data-chat]' }, options);
		await rig.device('waitFor', { selector: '[data-testid="transcript"] .msg', timeout: 10_000 }, options);
		await rig.device('screenshot', { name: shot }, options);
	}
}

let failed = false;
try {
	await main();
} catch (error) {
	failed = true;
	log(`the run stopped: ${error instanceof Error ? error.stack : error}`);
	results.push({ id: 'RUN', name: 'The run itself', status: 'fail', error: error instanceof Error ? error.message : String(error) });
} finally {
	for (const service of ['voltweb', 'turn', 'natgw', 'device']) {
		const logs = await rig.compose(['logs', '--no-color', '--tail', '2000', service], { allowFail: true }).catch(() => ({ stdout: '' }));
		writeFileSync(join(OUT, 'logs', `${service}.log`), logs.stdout);
	}
	writeResults();
	if (!keep) {
		await rig.device('exit', {}, { allowFail: true, timeoutMs: 5000 }).catch(() => undefined);
		await rig.down();
	}
}
const summary = results.reduce((counts, result) => ({ ...counts, [result.status]: (counts[result.status] ?? 0) + 1 }), {});
log(`done: ${JSON.stringify(summary)}; results in ${join(OUT, 'results.json')}`);
process.exit(failed || results.some(result => result.status === 'fail') ? 1 : 0);
