/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The end-to-end rig, driven from this machine: the containers (Volt Web, TURN, the NAT gateway,
// the external device), Volt's agent server and peer bridge here on the host, and the plumbing
// between the test script and each of them.

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const APP = dirname(here);
export const REPO = resolve(APP, '..', '..');
export const RIG = join(here, '.rig');
export const OUT = join(RIG, 'out');
export const PUBLIC_URL = 'https://voltweb.test:8443';
/** How this machine reaches the control plane (a published port); devices use {@link PUBLIC_URL}. */
export const LOCAL_URL = 'https://127.0.0.1:8443';
export const AGENT_PORT = 47891;
/** The stand-in Google provider, as browsers and Volt Web name it, and as this machine reaches it. */
export const GOOGLE_URL = 'http://google.test:9447';
export const GOOGLE_LOCAL_URL = 'http://127.0.0.1:9447';

export function run(file, args, options = {}) {
	return new Promise((resolvePromise, reject) => {
		execFile(file, args, { maxBuffer: 64 * 1024 * 1024, timeout: options.timeout ?? 600_000, env: { ...process.env, ...options.env }, cwd: options.cwd }, (error, stdout, stderr) => {
			if (error && !options.allowFail) {
				reject(new Error(`${file} ${args.slice(0, 4).join(' ')} failed: ${stderr.toString().trim().split('\n').slice(-3).join(' | ') || error.message}`));
				return;
			}
			resolvePromise({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout.toString(), stderr: stderr.toString() });
		});
	});
}

export const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms));

export async function waitFor(check, what, timeoutMs = 30_000, everyMs = 200) {
	const until = Date.now() + timeoutMs;
	let last;
	for (;;) {
		try {
			const value = await check();
			if (value) {
				return value;
			}
		} catch (error) {
			last = error;
		}
		if (Date.now() > until) {
			throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
		}
		await sleep(everyMs);
	}
}

/** This machine's IPv4 addresses that are not loopback: what the desktop offers to devices. */
export function hostAddresses() {
	const out = [];
	for (const [name, entries] of Object.entries(networkInterfaces())) {
		for (const entry of entries ?? []) {
			if (entry.family === 'IPv4' && !entry.internal) {
				out.push({ name, address: entry.address });
			}
		}
	}
	return out;
}

export class Rig {

	constructor() {
		for (const dir of [RIG, OUT, join(RIG, 'certs'), join(OUT, 'cmd'), join(OUT, 'res'), join(OUT, 'shots'), join(OUT, 'logs')]) {
			mkdirSync(dir, { recursive: true });
		}
		this.secretsFile = join(RIG, 'secrets.json');
		/** Images of an earlier run with this checkout mounted in, instead of a build (no registry needed). */
		this.prebuilt = process.argv.includes('--prebuilt') || process.env.E2E_PREBUILT === '1';
		this.profile = join(RIG, 'desktop-profile');
		this.children = [];
		this.seq = new Map();
	}

	/**
	 * Test secrets, made once per rig and kept out of the repository (`.rig` is ignored) and out of
	 * every log. The Google accounts are the stand-in provider's: `outsider` has no Volt Web account.
	 */
	secrets() {
		const existing = existsSync(this.secretsFile) ? JSON.parse(readFileSync(this.secretsFile, 'utf8')) : undefined;
		if (!existing?.googleClientSecret) {
			const sub = () => `1${[...randomBytes(10)].map(byte => String(byte % 10)).join('')}`;
			writeFileSync(this.secretsFile, JSON.stringify({
				email: 'tester@volt.test', intruderEmail: 'intruder@volt.test', outsiderEmail: 'outsider@volt.test',
				accounts: [
					{ sub: sub(), email: 'tester@volt.test', name: 'Volt Tester' },
					{ sub: sub(), email: 'intruder@volt.test', name: 'Someone Else' },
					{ sub: sub(), email: 'outsider@volt.test', name: 'Not Invited' },
				],
				googleClientId: 'volt-e2e.apps.googleusercontent.com', googleClientSecret: randomBytes(24).toString('base64url'),
				turnSecret: existing?.turnSecret ?? randomBytes(24).toString('hex'), adminToken: existing?.adminToken ?? randomBytes(24).toString('hex'),
			}), { mode: 0o600 });
		}
		return JSON.parse(readFileSync(this.secretsFile, 'utf8'));
	}

	/** A certificate authority for the rig and Volt Web's certificate from it. */
	async certs() {
		const dir = join(RIG, 'certs');
		if (existsSync(join(dir, 'voltweb.crt'))) {
			return;
		}
		const ssl = (args) => run('openssl', args, { cwd: dir });
		await ssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '30', '-subj', '/CN=Volt E2E Rig CA', '-keyout', 'ca.key', '-out', 'ca.crt',
			'-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
		await ssl(['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=voltweb.test', '-keyout', 'voltweb.key', '-out', 'voltweb.csr']);
		writeFileSync(join(dir, 'san.ext'), 'subjectAltName=DNS:voltweb.test,DNS:localhost,IP:127.0.0.1,IP:172.30.0.10\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n');
		await ssl(['x509', '-req', '-in', 'voltweb.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '30', '-extfile', 'san.ext', '-out', 'voltweb.crt']);
		// The container's user reads the key through a bind mount.
		chmodSync(join(dir, 'voltweb.key'), 0o644);
	}

	get ca() {
		return readFileSync(join(RIG, 'certs', 'ca.crt'));
	}

	compose(args, options = {}) {
		const secrets = this.secrets();
		const files = ['-f', join(here, 'docker-compose.yml'), ...(this.prebuilt ? ['-f', join(here, 'docker-compose.prebuilt.yml')] : [])];
		return run('docker', ['compose', ...files, ...args], {
			...options,
			env: { TURN_SECRET: secrets.turnSecret, ADMIN_TOKEN: secrets.adminToken, GOOGLE_CLIENT_ID: secrets.googleClientId, GOOGLE_CLIENT_SECRET: secrets.googleClientSecret, GOOGLE_ACCOUNTS: JSON.stringify(secrets.accounts), ...options.env },
		});
	}

	/** A command in a container. */
	exec(service, command, options = {}) {
		return this.compose(['exec', '-T', ...(options.env ? Object.entries(options.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]) : []), service, ...command], { allowFail: options.allowFail, timeout: options.timeout });
	}

	/** A request to the control plane from this machine, checked against the rig's authority. */
	plane(method, path, { token, body, headers } = {}) {
		return new Promise((resolvePromise, reject) => {
			const data = body !== undefined ? JSON.stringify(body) : undefined;
			const request = https.request(LOCAL_URL + path, {
				method, ca: this.ca, servername: 'voltweb.test',
				headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
				timeout: 10_000,
			}, response => {
				const chunks = [];
				response.on('data', chunk => chunks.push(chunk));
				response.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					let json;
					try { json = JSON.parse(text); } catch { json = undefined; }
					resolvePromise({ status: response.statusCode, headers: response.headers, body: json, text });
				});
			});
			request.on('timeout', () => request.destroy(new Error('timeout')));
			request.on('error', reject);
			request.end(data);
		});
	}

	stats() {
		return this.plane('GET', '/api/admin/stats', { token: this.secrets().adminToken }).then(res => res.body);
	}

	/**
	 * One GET as a browser's address bar does it, without following the redirect. Names only the rig
	 * knows are reached through their published ports: Volt Web with the rig's authority, the
	 * stand-in Google over plain HTTP.
	 */
	browse(url, cookie) {
		const target = new URL(url);
		if (target.hostname === 'voltweb.test' || target.origin === LOCAL_URL) {
			return this.plane('GET', target.pathname + target.search, { headers: cookie ? { Cookie: cookie } : {} }).then(res => ({ status: res.status, location: res.headers.location, setCookie: res.headers['set-cookie'] ?? [] }));
		}
		const local = target.hostname === 'google.test' ? new URL(target.pathname + target.search, GOOGLE_LOCAL_URL) : target;
		if (local.protocol === 'http:') {
			return new Promise((resolvePromise, reject) => {
				http.get(local, { headers: cookie ? { Cookie: cookie } : {}, timeout: 10_000 }, res => {
					res.resume();
					res.on('end', () => resolvePromise({ status: res.statusCode, location: res.headers.location, setCookie: res.headers['set-cookie'] ?? [] }));
				}).on('error', reject);
			});
		}
		return fetch(local, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} }).then(res => ({ status: res.status, location: res.headers.get('location') ?? undefined, setCookie: res.headers.getSetCookie() }));
	}

	/**
	 * `volt-peer login` on this machine, with the rig playing the browser it opens: Volt Web's start,
	 * the stand-in Google's account chooser (picking `email`), Volt Web's callback, and the redirect
	 * to volt-peer's loopback port, which finishes the sign-in. Nothing is typed anywhere.
	 */
	async desktopLogin(url, email) {
		const child = spawn(process.execPath, [join(APP, 'bin', 'volt-peer.mjs'), 'login', '--url', url, '--no-browser', '--user-data-dir', this.profile], { env: { ...process.env, ...this.peerEnv() }, stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; });
		child.stderr.on('data', chunk => { stderr += chunk; });
		const exited = new Promise(resolvePromise => child.once('exit', code => resolvePromise(code)));
		try {
			const start = await waitFor(() => /https?:\/\/\S+\/api\/auth\/google\/start\?\S+/.exec(stdout)?.[0], 'volt-peer to print its sign-in link', 15_000, 50);
			const hops = [];
			const begun = await this.browse(start);
			hops.push(`start ${begun.status}`);
			const cookie = begun.setCookie.map(line => line.split(';')[0]).join('; ');
			const chooser = new URL(begun.location);
			chooser.searchParams.set('account', email);
			const picked = await this.browse(chooser.toString());
			hops.push(`google ${picked.status}`);
			const callback = await this.browse(picked.location, cookie);
			hops.push(`callback ${callback.status}`);
			const loopback = new URL(callback.location);
			if (loopback.hostname !== '127.0.0.1' || loopback.pathname !== '/callback') {
				throw new Error(`Volt Web sent the browser to ${loopback.origin}${loopback.pathname}${loopback.search.includes('auth_error') ? loopback.search : ''}, not back to volt-peer`);
			}
			const handed = await this.browse(loopback.toString());
			hops.push(`loopback ${handed.status}`);
			const code = await Promise.race([exited, sleep(20_000).then(() => 'timeout')]);
			return { code, stdout, stderr, hops };
		} finally {
			if (child.exitCode === null) {
				child.kill('SIGTERM');
			}
		}
	}

	//#region The external device

	/** Sends one command to a device's browser agent and waits for its answer. */
	async device(op, params = {}, { name = 'device', timeoutMs = 90_000, allowFail = false } = {}) {
		const seq = (this.seq.get(name) ?? 0) + 1;
		this.seq.set(name, seq);
		const cmdDir = join(OUT, 'cmd', name);
		const resFile = join(OUT, 'res', name, `${seq}.json`);
		mkdirSync(cmdDir, { recursive: true });
		writeFileSync(join(cmdDir, `${seq}.json.tmp`), JSON.stringify({ op, ...params }));
		await run('mv', [join(cmdDir, `${seq}.json.tmp`), join(cmdDir, `${seq}.json`)]);
		const result = await waitFor(() => existsSync(resFile) && JSON.parse(readFileSync(resFile, 'utf8')), `the device to answer "${op}"`, timeoutMs, 50);
		rmSync(resFile, { force: true });
		if (!result.ok && !allowFail) {
			throw new Error(`device ${op} failed: ${result.error}`);
		}
		return result;
	}

	/** Runs an async function body in the device's page. */
	async evalInPage(body, arg, options) {
		return (await this.device('eval', { body, arg }, options)).value;
	}

	//#endregion

	//#region The desktop (this machine)

	/** A long-running process on this machine, logged to a file. */
	start(name, file, args, env = {}) {
		const log = createWriteStream(join(OUT, 'logs', `${name}.log`), { flags: 'a' });
		const child = spawn(file, args, { cwd: REPO, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
		child.stdout.pipe(log);
		child.stderr.pipe(log);
		const entry = { name, child, exited: new Promise(resolvePromise => child.once('exit', code => resolvePromise(code))) };
		this.children.push(entry);
		this.savePids();
		return entry;
	}

	savePids() {
		writeFileSync(join(RIG, 'pids.json'), JSON.stringify(this.children.filter(c => c.child.exitCode === null).map(c => ({ name: c.name, pid: c.child.pid }))));
	}

	/**
	 * Stops what an earlier run left on this machine (it keeps its processes with `--keep`). Only a
	 * process that still runs one of the rig's own programs is touched.
	 */
	async killStale() {
		let stale = [];
		try {
			stale = JSON.parse(readFileSync(join(RIG, 'pids.json'), 'utf8'));
		} catch {
			return;
		}
		for (const { name, pid } of stale) {
			const { stdout } = await run('ps', ['-o', 'command=', '-p', String(pid)], { allowFail: true });
			if (/volt-agent-server-main\.js|volt-peer\.mjs|device\/agent\.mjs/.test(stdout) && (stdout.includes(RIG) || stdout.includes(APP))) {
				try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
				await sleep(1500);
				try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
				console.log(`[rig] stopped a leftover ${name} (pid ${pid})`);
			}
		}
		rmSync(join(RIG, 'pids.json'), { force: true });
	}

	async stop(name, signal = 'SIGTERM') {
		for (const entry of this.children.filter(c => c.name === name)) {
			entry.child.kill(signal);
			await Promise.race([entry.exited, sleep(5000)]);
			if (entry.child.exitCode === null && entry.child.signalCode === null) {
				entry.child.kill('SIGKILL');
			}
		}
		this.children = this.children.filter(c => c.name !== name);
		this.savePids();
	}

	/** Volt's agent server from this checkout, on a profile of its own. */
	async startAgentServer() {
		const entry = join(REPO, 'out', 'volt-agent-server-main.js');
		if (!existsSync(entry)) {
			throw new Error(`${entry} is missing: compile Volt first (npm run compile).`);
		}
		this.start('agent-server', process.execPath, [entry, '--user-data-dir', this.profile, '--port', String(AGENT_PORT)], { VOLT_AGENT_SERVER_IDLE_EXIT: '0', VSCODE_DEV: '' });
		await waitFor(() => existsSync(join(this.profile, 'agentServer', 'runtime.json')) && fetch(`http://127.0.0.1:${AGENT_PORT}/.well-known/volt/environment`).then(res => res.ok), 'Volt\'s agent server', 60_000);
	}

	peerEnv() {
		// The rig's authority for TLS, and the TURN server's address as this machine reaches it
		// (Docker publishes it on loopback; containers use its address on their own network).
		return { NODE_EXTRA_CA_CERTS: join(RIG, 'certs', 'ca.crt'), VOLT_PEER_ICE_REWRITE: '172.30.0.20=127.0.0.1', NODE_NO_WARNINGS: '1' };
	}

	peer(args, env = {}) {
		return run(process.execPath, [join(APP, 'bin', 'volt-peer.mjs'), ...args, '--user-data-dir', this.profile], { env: { ...this.peerEnv(), ...env }, allowFail: true });
	}

	/**
	 * A second device: a browser on this machine itself, so on the desktop's own network. It opens
	 * Volt Web under the same public name (mapped to the published port).
	 */
	async startLocalDevice() {
		rmSync(join(OUT, 'res', 'local'), { recursive: true, force: true });
		this.start('local-device', process.execPath, [join(here, 'device', 'agent.mjs')], { E2E_OUT: OUT, E2E_DEVICE: 'local', E2E_PROFILE: join(RIG, 'local-profile') });
		await waitFor(() => existsSync(join(OUT, 'res', 'local', 'ready.json')), 'the browser on this machine', 30_000);
	}

	async startBridge() {
		this.start('bridge', process.execPath, [join(APP, 'bin', 'volt-peer.mjs'), 'serve', '--user-data-dir', this.profile, '--name', 'Volt Desktop (this Mac)', '--json'], this.peerEnv());
		await waitFor(async () => (await this.bridge('status').catch(() => undefined))?.signaling === 'online', 'the peer bridge to be online', 40_000);
	}

	/** Asks the running bridge over its private socket. */
	bridge(cmd, extra = {}) {
		return new Promise((resolvePromise, reject) => {
			const socket = net.connect(join(this.profile, 'agentServer', 'peer', 'control.sock'));
			let text = '';
			socket.setEncoding('utf8');
			socket.on('connect', () => socket.write(`${JSON.stringify({ cmd, ...extra })}\n`));
			socket.on('data', chunk => { text += chunk; });
			socket.on('end', () => {
				try {
					const answer = JSON.parse(text);
					answer.ok ? resolvePromise(answer.result) : reject(new Error(answer.error));
				} catch {
					reject(new Error('the bridge did not answer'));
				}
			});
			socket.on('error', reject);
		});
	}

	//#endregion

	async down({ volumes = true } = {}) {
		for (const entry of [...this.children].reverse()) {
			await this.stop(entry.name);
		}
		await this.compose(['down', ...(volumes ? ['-v'] : []), '--remove-orphans', '-t', '2'], { allowFail: true });
	}
}
