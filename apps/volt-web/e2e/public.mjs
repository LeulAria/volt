/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The same rig with the control plane on the public internet: a Cloudflare quick tunnel gives it
// a public https address for a few minutes. The desktop and the device both sign in and signal
// through that address; the check is that their data still goes straight from one to the other.
//
//   node e2e/public.mjs        (after e2e/run.mjs --keep; stops the tunnel when done)
//
// Results: e2e/.rig/out/public.json.

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostAddresses, OUT, Rig, RIG, sleep, waitFor } from './rig.mjs';

const rig = new Rig();
const secrets = rig.secrets();
const result = { startedAt: new Date().toISOString(), checks: [] };
const log = message => console.log(`[public ${new Date().toISOString().slice(11, 19)}] ${message}`);
const record = (name, ok, evidence) => { result.checks.push({ name, status: ok ? 'pass' : 'fail', evidence }); log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); writeFileSync(join(OUT, 'public.json'), JSON.stringify(result, undefined, '\t')); };

await rig.killStale();
// The rig may be down (a full run stops it unless told to keep it): bring its containers up.
await rig.certs();
await rig.compose(['up', '-d', '--wait', 'google', 'voltweb', 'turn', 'natgw']);
await rig.compose(['up', '-d', 'device']);
await rig.exec('voltweb', ['node', 'bin/volt-web.mjs', 'user', 'add', secrets.email, '--name', 'Volt Tester']);
log('opening a public address for the control plane (Cloudflare quick tunnel)');
const tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', 'https://127.0.0.1:8443', '--origin-ca-pool', join(RIG, 'certs', 'ca.crt'), '--origin-server-name', 'voltweb.test'], { stdio: ['ignore', 'pipe', 'pipe'] });
let tunnelLog = '';
tunnel.stdout.on('data', chunk => { tunnelLog += chunk; });
tunnel.stderr.on('data', chunk => { tunnelLog += chunk; });
let failed = false;
try {
	const publicUrl = await waitFor(() => /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(tunnelLog)?.[0], 'the tunnel\'s address', 60_000);
	result.publicUrl = publicUrl.replace(/\/\/[a-z0-9-]+/, '//<random-name>');
	log(`public address: ${result.publicUrl}`);
	// The control plane restarts knowing its public address; real STUN servers replace the rig's.
	await rig.compose(['up', '-d', '--wait', '--force-recreate', 'voltweb'], { env: { E2E_PUBLIC_URL: publicUrl, E2E_TRUST_PROXY: '1', E2E_STUN: 'stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302' } });
	await waitFor(() => fetch(`${publicUrl}/healthz`).then(res => res.ok), 'the public address to answer', 90_000, 1500);
	const health = await fetch(`${publicUrl}/api/config`);
	record('The control plane answers on a public https address', health.ok && (await health.json()).publicUrl === publicUrl, { tls: 'a certificate of a public authority (Cloudflare edge)', hsts: health.headers.get('strict-transport-security'), csp: (health.headers.get('content-security-policy') ?? '').slice(0, 60) });

	await rig.startAgentServer();
	const login = await rig.desktopLogin(publicUrl, secrets.email);
	record('The desktop signs in with Google through the public address', login.code === 0 && /Signed in/.test(login.stdout), { hops: login.hops, said: login.stdout.trim().split('\n').pop()?.replace(publicUrl, result.publicUrl) || login.stderr.trim() });
	await rig.startBridge();

	await waitFor(() => rig.device('launch', { fresh: true }, { timeoutMs: 20_000 }).then(() => true, () => false), 'the device', 120_000, 1000);
	await rig.device('goto', { url: `${publicUrl}/?debug=1` });
	await rig.device('waitFor', { selector: '[data-testid="login-form"]' });
	await rig.device('click', { selector: '[data-testid="google-sign-in"]' });
	await rig.device('click', { selector: `a[data-account="${secrets.email}"]` });
	await rig.device('waitFor', { selector: '[data-testid="computers"]' });
	const made = await rig.peer(['pair', '--json', '--qr-svg', join(OUT, 'qr-public.svg')]);
	const pairing = JSON.parse(made.stdout);
	const scanned = await rig.device('scanQr', { file: 'qr-public.svg' });
	record('The QR code leads to the public address', scanned.link === pairing.link && pairing.link.startsWith(publicUrl), { linkOrigin: result.publicUrl });
	await rig.device('goto', { url: scanned.link });
	await rig.device('waitFor', { selector: '[data-testid="link-state"][data-state="ready"]', timeout: 90_000 });
	await waitFor(() => rig.evalInPage('return !!globalThis.__voltWeb.session()?.client?.getStatus().live;'), 'Volt to be live', 60_000);
	const stats = await rig.evalInPage('return await globalThis.__voltWeb.session().link.stats();');
	const session = (await rig.bridge('status')).sessions.find(s => s.phase === 'ready');
	const desktopIps = hostAddresses().map(entry => entry.address);
	record('Signaled over the internet, connected directly', stats.relayed === false && desktopIps.includes(stats.remote.address), { device: { local: stats.local, remote: stats.remote }, desktop: session ? { local: session.local, remote: session.remote } : undefined, dtls: stats.dtls, setup: stats.timings });

	// Data moves while the gateway is watched: nothing of it goes toward the internet side.
	await rig.exec('natgw', ['sh', '-c', `rm -f /out/capture-public.txt; IF=$(ip -o -4 addr show | awk '$4 ~ "^10.77.2.2/" { print $2 }'); (timeout -s INT 8 tcpdump -l -ni $IF -q "host 10.77.2.50 and not arp" > /out/capture-public.txt 2>/dev/null &); sleep 1`]);
	const before = await rig.stats();
	const moved = await rig.evalInPage(`const { link } = globalThis.__voltWeb.session(); let bytes = 0; for (let round = 0; round < 10; round++) { const pages = await Promise.all(Array.from({ length: 16 }, () => link.fetch('/').then(res => res.text()))); bytes += pages.reduce((sum, page) => sum + page.length, 0); } return bytes;`, undefined, { timeoutMs: 60_000 });
	await sleep(8500);
	const after = await rig.stats();
	const lines = readFileSync(join(OUT, 'capture-public.txt'), 'utf8').split('\n').filter(line => line.includes(' IP '));
	let fromDesktop = 0;
	let elsewhere = 0;
	for (const line of lines) {
		const parsed = /IP (\d+\.\d+\.\d+\.\d+)\.\d+ > (\d+\.\d+\.\d+\.\d+)\.\d+: (?:UDP, length|tcp) (\d+)/.exec(line);
		if (parsed && parsed[2] === '10.77.2.50') {
			if (desktopIps.includes(parsed[1])) { fromDesktop += Number(parsed[3]); } else { elsewhere += Number(parsed[3]); }
		}
	}
	record('Application data bypasses the public control plane', fromDesktop > moved * 0.8 && after.signal.relayedMessages === before.signal.relayedMessages, { appBytes: moved, bytesFromDesktopOverUdp: fromDesktop, bytesFromAnywhereElse: elsewhere, signalingMessagesMeanwhile: after.signal.relayedMessages - before.signal.relayedMessages });

	await rig.device('click', { selector: '[data-tab="terminal"]' });
	await rig.device('fill', { selector: '[data-testid="terminal-command"]', value: 'echo reached-through-a-public-control-plane' });
	await rig.device('click', { selector: '[data-testid="terminal-run"]' });
	await rig.device('waitFor', { selector: '[data-testid="terminal-output"]', text: 'reached-through-a-public-control-plane', timeout: 30_000 });
	record('A command runs on the desktop', true, {});
	const seenFrom = await rig.evalInPage('return (await (await fetch("/api/devices")).json()).devices.map(d => ({ kind: d.kind, online: d.online, address: d.address ? d.address.replace(/\\d+\\.\\d+$/, "x.x") : undefined }));');
	const online = seenFrom.filter(d => d.online);
	record('The control plane sees both devices at a public address', online.length === 2 && online.some(d => d.kind === 'desktop') && online.every(d => d.address && !/^(10|127|172\.(1[6-9]|2\d|3[01])|192\.168)\./.test(d.address)), { onlineDevices: online });
	await rig.device('click', { selector: '[data-tab="connection"]' });
	await rig.device('waitFor', { selector: '[data-fact="path"]', text: 'Direct' });
	await rig.device('screenshot', { name: '21-public-control-plane-direct' });
} catch (error) {
	failed = true;
	record('The public run itself', false, { error: error instanceof Error ? error.message : String(error) });
	await rig.device('screenshot', { name: 'fail-public' }, { allowFail: true }).catch(() => undefined);
} finally {
	tunnel.kill('SIGTERM');
	result.finishedAt = new Date().toISOString();
	result.tunnelClosed = true;
	writeFileSync(join(OUT, 'public.json'), JSON.stringify(result, undefined, '\t'));
	await rig.device('exit', {}, { allowFail: true, timeoutMs: 5000 }).catch(() => undefined);
	await rig.down();
	log('the tunnel is closed and the rig is stopped');
}
process.exit(failed || result.checks.some(check => check.status === 'fail') ? 1 : 0);
