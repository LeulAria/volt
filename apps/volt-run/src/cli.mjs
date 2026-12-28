#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `npx volt-run`: Volt in a browser tab. It opens the profile's agent server when one is running
// (Volt's desktop app starts the same one), or starts it from the installed Volt or a downloaded
// build, then opens the browser workbench the server serves. On loopback the browser signs in by
// itself; with --host or --tunnel, phones and other computers pair with a QR code or a code.

import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseCli, USAGE } from './args.mjs';
import { openBrowser } from './browser.mjs';
import { agentServerPaths, channelProduct, runtimeCacheDir, tildify, userDataDir } from './paths.mjs';
import { MIN_RUNTIME_VERSION, targetId } from './release.mjs';
import { cachedRuntimes, locate, resolveRuntime } from './runtime.mjs';
import { browserSupport, createLocalLink, createPairingCode, findServer, isAlive, isLoopbackHost, localBase, logTail, readNetworkAccess, readServerFiles, RESTART_EXIT_CODE, startServer, stopServer, waitForServer, writeNetworkAccess } from './server.mjs';
import { withServer } from './socket.mjs';
import { ARROW, bold, CHECK, cyan, dim, formatBytes, formatDuration, green, qrLines, red, Status, yellow } from './ui.mjs';

function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return undefined;
	}
}

// scripts/build.mjs writes both in; run from source, the version is package.json's and there is no release.
// eslint-disable-next-line no-undef
const VERSION = typeof __VOLT_RUN_VERSION__ === 'string' ? __VOLT_RUN_VERSION__ : readJson(path.join(import.meta.dirname, '..', 'package.json'))?.version;
/** The release this package was published with: which build it downloads, with the checksums. */
// eslint-disable-next-line no-undef
const EMBEDDED_RELEASE = typeof __VOLT_RELEASE__ === 'object' && __VOLT_RELEASE__ ? __VOLT_RELEASE__ : undefined;

const status = new Status();
const out = (text = '') => process.stdout.write(`${text}\n`);
const row = (label, value) => out(`  ${dim(label.padEnd(9))} ${value}`);

/** The profile and its server files for the options. */
function context(o) {
	const channel = o.channel ?? EMBEDDED_RELEASE?.channel ?? 'stable';
	const app = o.app ? locate(path.resolve(o.app)) : undefined;
	// The desktop's own profile, so its chats and settings are the ones you see (a checkout's is code-oss-dev).
	const productName = app ? (app.dev ? 'code-oss-dev' : app.nameShort ?? channelProduct(channel).nameShort) : channelProduct(channel).nameShort;
	const profile = path.resolve(o.profile ?? userDataDir(productName));
	return { channel, profile, paths: agentServerPaths(profile) };
}

/** Volt's version for a running server, from the build it runs. */
function serverVersion(info) {
	const product = readJson(path.join(info.appRoot ?? '', 'product.json'));
	return product?.voltVersion ?? readJson(path.join(info.appRoot ?? '', 'package.json'))?.version;
}

/** Where a server's build is, as a person would name it (the .app, not its Resources/app). */
function buildLocation(appRoot) {
	const app = /^(.*\.app)[\\/]Contents[\\/]Resources[\\/]app$/.exec(appRoot ?? '');
	return tildify(app?.[1] ?? appRoot ?? 'unknown');
}

/** `ABCD EFGH`, as Add a Device shows it. */
function formatCode(code) {
	return code.replace(/(.{4})(?=.)/g, '$1 ');
}

/** What Add a Device calls each way a device connects. */
const TUNNEL_LABELS = { cloudflare: 'Cloudflare Tunnel', ssh: 'SSH Tunnel' };
function routeLabel(link) {
	return TUNNEL_LABELS[link.via] ?? (link.kind === 'tailnet' ? 'Tailscale' : link.kind === 'lan' ? 'Same Wi-Fi' : 'Link');
}

const linkRow = (label, url, width) => out(`  ${cyan(ARROW)}  ${bold(`${label}:`.padEnd(width + 2))}${cyan(url)}`);
/** The links of a pairing code that other devices open, and how wide their labels are (with "Local"). */
const deviceLinks = pairing => (pairing?.urls ?? []).filter(link => link.kind !== 'loopback');
const labelWidth = pairing => Math.max(5, ...deviceLinks(pairing).map(link => routeLabel(link).length));

/**
 * What Add a Device shows: a link for each way the server can be reached, the QR code of one of
 * them (the tunnel just opened, else the first, which the server lists best first), the code to
 * type instead, and the certificate's fingerprint when the link pins it.
 * @param {{ code: string, expiresAt: number, urls: { kind: string, url: string, via?: string }[], fingerprint?: string }} pairing
 * @param {string} [prefer] the tunnel whose link the QR code carries
 */
async function printPairing(pairing, prefer) {
	const links = deviceLinks(pairing);
	for (const link of links) {
		linkRow(routeLabel(link), link.url, labelWidth(pairing));
	}
	const scan = links.find(link => link.via === prefer) ?? links[0];
	if (scan && process.stdout.isTTY) {
		out();
		for (const line of await qrLines(scan.url)) {
			out(`     ${line}`);
		}
		out();
		out(`     ${dim(`Scan with your phone's camera${links.length > 1 ? ` (${routeLabel(scan)})` : ''}`)}`);
	}
	const minutes = Math.max(1, Math.round((pairing.expiresAt - Date.now()) / 60_000));
	out(`     ${dim('Or enter the code')} ${bold(formatCode(pairing.code))}  ${dim(`valid for ${minutes} minutes; "npx volt-run pair" makes another`)}`);
	if (pairing.fingerprint && scan?.url.includes('&fp=')) {
		out(`     ${dim(`Certificate SHA-256 ${pairing.fingerprint}`)}`);
	}
}

const sameSsh = (a, b) => !!a && a.target === b.target && a.remotePort === b.remotePort && (a.publicUrl ?? '') === (b.publicUrl ?? '');

/** A call the running Volt doesn't know: it is older than the feature. */
function tooOld(err, what) {
	return /unknown method|no such method|not found/i.test(err.message) ? new Error(`This Volt can't ${what} from volt-run yet. Update Volt, or use Volt's Settings > Devices.`) : err;
}

/**
 * Opens a tunnel the way Add a Device does (the server runs cloudflared or ssh -R and keeps it up),
 * and waits until it has an address.
 * @returns {Promise<{ kind: string, state: string, url: string, note?: string, reachable?: boolean }>}
 */
function openTunnel(base, token, o) {
	const kind = o.tunnel;
	return withServer(base, token, async server => {
		const tunnelOf = async () => (await server.call('connect.status')).tunnels.find(tunnel => tunnel.kind === kind);
		const connect = await server.call('connect.status').catch(err => {
			throw tooOld(err, 'open tunnels');
		});
		const current = connect.tunnels.find(tunnel => tunnel.kind === kind);
		if (current?.state === 'on' && current.url && (!o.ssh || sameSsh(current.ssh, o.ssh))) {
			return current;
		}
		if (kind === 'cloudflare' && !connect.cloudflared.installed) {
			throw new Error(`cloudflared is not installed. It is a small free tool from Cloudflare, no account needed: ${process.platform === 'darwin' ? '"brew install cloudflared", or ' : ''}https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/. Then run this again.`);
		}
		const ssh = kind === 'ssh' ? o.ssh ?? current?.ssh : undefined;
		if (kind === 'ssh' && !ssh) {
			throw new Error('Say which server the SSH tunnel goes through: --ssh you@server.example.com (and --ssh-port for the port devices open there).');
		}
		status.set(kind === 'ssh' ? `Connecting to ${ssh.target}` : 'Opening a tunnel through Cloudflare');
		await server.call('connect.start', kind, ssh);
		const deadline = Date.now() + 60_000;
		while (Date.now() < deadline) {
			const tunnel = await tunnelOf();
			if (tunnel?.state === 'on' && tunnel.url) {
				return tunnel;
			}
			if (tunnel?.state === 'error' || tunnel?.state === 'off') {
				throw new Error(`The ${TUNNEL_LABELS[kind]} stopped${tunnel.error ? `: ${tunnel.error}` : '.'}`);
			}
			await sleep(300);
		}
		throw new Error(`The ${TUNNEL_LABELS[kind]} did not open in a minute. "npx volt-run tunnel" shows where it is.`);
	});
}

async function start(o) {
	const started = performance.now();
	const { channel, profile, paths } = context(o);
	const notes = [];
	const abort = new AbortController();
	let child;
	const interrupt = () => {
		// Ctrl+C while starting: stop the download or the half-started server, then leave.
		abort.abort();
		if (child?.pid && isAlive(child.pid)) {
			void stopServer(child.pid).finally(() => process.exit(130));
		} else {
			status.done();
			process.exit(130);
		}
	};
	process.once('SIGINT', interrupt);
	process.once('SIGTERM', interrupt);

	status.set('Looking for Volt');
	let running = await findServer(paths);
	const network = o.host ? !isLoopbackHost(o.host) : await readNetworkAccess(paths);
	const host = o.host ?? (network ? '0.0.0.0' : undefined);
	if (running && ((o.host && o.host !== running.info.host) || (o.port && o.port !== running.info.port))) {
		status.set(`Restarting Volt's agent server on ${o.host ?? running.info.host}:${o.port ?? 'its port'}`);
		await stopServer(running.info.pid);
		running = undefined;
		notes.push('Restarted the agent server that was running; Volt\'s windows reconnect by themselves.');
	}
	if (o.host && network !== await readNetworkAccess(paths)) {
		// Volt's windows start the server the way this says: they keep it listening where you asked.
		await writeNetworkAccess(paths, network);
	}
	if (running && o.log) {
		notes.push('--log applies when volt-run starts the agent server; this one was already running.');
	}
	if (running && (o.app || o.download || o.release)) {
		notes.push(`Volt was already running from ${buildLocation(running.info.appRoot)}; --app, --download and --release apply once it is stopped ("npx volt-run stop").`);
	}

	let owned = false;
	let logOffset = 0;
	let runtime;
	if (!running) {
		let label = '';
		let downloadStarted = 0;
		runtime = await resolveRuntime({
			app: o.app,
			download: o.download,
			channel,
			release: o.release,
			embedded: EMBEDDED_RELEASE,
			target: targetId(),
			cacheDir: runtimeCacheDir(),
			feedUrl: o.feed ?? process.env.VOLT_RUN_FEED,
			signal: abort.signal,
			note: text => notes.push(text),
			onDownload: (asset, manifest) => {
				downloadStarted = Date.now();
				label = `Downloading Volt ${manifest.version}`;
				status.set(`${label} (${formatBytes(asset.size)})`);
			},
			onProgress: (done, total) => status.progress(label, done, total, downloadStarted),
		});
		if (downloadStarted) {
			status.done(`${green(CHECK)} Downloaded Volt ${runtime.version} and checked its SHA-256 ${dim(`(${formatDuration(Date.now() - downloadStarted)})`)}`);
		}
		status.set(`Starting Volt${runtime.version ? ` ${runtime.version}` : ''}`);
		const previousPid = (await readServerFiles(paths))?.info.pid;
		logOffset = await fs.stat(paths.logFile).then(stat => stat.size, () => 0);
		child = await startServer({ runtime, paths, host, port: o.port, log: o.log, keepAlive: !o.detach });
		running = await waitForServer(paths, { child, previousPid });
		owned = true;
	}

	const base = localBase(running.info);
	const support = await browserSupport(base);
	if (!support.workbench || !support.signIn) {
		if (owned) {
			await stopServer(running.info.pid);
		}
		const version = serverVersion(running.info);
		throw new Error(!support.workbench
			? `The Volt build at ${buildLocation(running.info.appRoot)} doesn't include the browser workbench.`
			: `Volt${version ? ` ${version}` : ''} at ${buildLocation(running.info.appRoot)} can't sign a browser in (that needs Volt ${MIN_RUNTIME_VERSION} or newer). Update Volt, or quit it and run npx volt-run again.`);
	}
	const listensOnNetwork = !isLoopbackHost(running.info.host);
	let tunnel;
	if (o.tunnel) {
		try {
			tunnel = await openTunnel(base, running.token, o);
		} catch (err) {
			// Volt itself is up: say why the tunnel is not, and carry on.
			notes.push(err.message);
		}
	}
	const pairing = listensOnNetwork || tunnel ? await createPairingCode(base, running.token) : undefined;
	status.done();

	const url = `${base}/`;
	// The opened page signs in with a one-time nonce (the plain address asks for a pairing code).
	const opened = o.open && await openBrowser(await createLocalLink(base, running.token));
	const version = serverVersion(running.info);
	out();
	out(`  ${bold(`Volt${version ? ` ${version}` : ''}`)}  ${owned ? dim(`ready in ${formatDuration(performance.now() - started)}`) : dim('already running')}`);
	out();
	linkRow('Local', url, labelWidth(pairing));
	if (pairing) {
		await printPairing(pairing, tunnel?.kind);
		if (tunnel?.note) {
			notes.push(tunnel.note);
		}
	} else if (listensOnNetwork) {
		out(`     ${dim('Pair a phone or another computer with "npx volt-run pair".')}`);
	}
	out();
	row('Runtime', buildLocation(running.info.appRoot));
	row('Profile', tildify(profile));
	row('Log', tildify(paths.logFile));
	for (const note of notes) {
		out(`\n  ${yellow(note)}`);
	}
	out();
	out(`  ${opened ? dim('Opened in your browser.') : 'Open the link above in your browser, then pair it with "npx volt-run pair" (or run npx volt-run again where a browser can open).'}`);
	process.removeListener('SIGINT', interrupt);
	process.removeListener('SIGTERM', interrupt);

	if (!owned || o.detach) {
		if (owned) {
			child.unref();
			out(`  ${dim(listensOnNetwork || tunnel
				? 'Volt keeps running in the background. "npx volt-run stop" stops it.'
				: 'Volt keeps running in the background, and stops by itself after 15 minutes with no browser or window. "npx volt-run stop" stops it now.')}`);
		} else {
			out(`  ${dim('"npx volt-run stop" stops it.')}`);
		}
		out();
		return 0;
	}
	out(`  ${dim('Press Ctrl+C to stop Volt.')}`);
	out();
	if (o.verbose) {
		followLog(paths.logFile, logOffset);
	}
	// Same address, so the open tabs reconnect to the new server.
	const restart = () => startServer({ runtime, paths, host, port: running.info.port, log: o.log, keepAlive: true });
	return foreground(child, running, paths, restart);
}

/** Keeps the server this run started until Ctrl+C, or until it stops on its own. */
function foreground(child, running, paths, restart) {
	return new Promise(resolve => {
		let stopping = false;
		const stop = async () => {
			if (stopping) {
				// A second Ctrl+C: don't wait for it to save.
				try {
					process.kill(child.pid, 'SIGKILL');
				} catch {
					// gone
				}
				resolve(130);
				return;
			}
			stopping = true;
			status.set('Stopping Volt (saving your chats)');
			await stopServer(child.pid);
			status.done(`${green(CHECK)} Stopped Volt.`);
			resolve(0);
		};
		process.on('SIGINT', stop);
		process.on('SIGTERM', stop);
		process.on('SIGHUP', stop);
		const follow = server => server.once('exit', async (code, signal) => {
			if (stopping) {
				return;
			}
			if (code === RESTART_EXIT_CODE) {
				// A checkout's server reloading its recompiled code: start it again.
				try {
					child = await restart();
					if (stopping) {
						await stopServer(child.pid);
						return;
					}
					running = await waitForServer(paths, { child, previousPid: running.info.pid });
					out(`  ${dim(`${CHECK} Restarted Volt's agent server with its recompiled code.`)}`);
					follow(child);
				} catch (err) {
					process.stderr.write(`${red('volt-run:')} ${err.message}\n${err.log ? `${dim(indent(err.log))}\n` : ''}`);
					resolve(1);
				}
				return;
			}
			// Volt's desktop app replaces a server from another build with its own: find that one.
			await sleep(1500);
			const next = await findServer(paths);
			if (next && next.info.pid !== running.info.pid) {
				out(`${yellow('Another Volt took over the agent server')} (${buildLocation(next.info.appRoot)}). Your browser reconnects to it at ${cyan(`${localBase(next.info)}/`)}.`);
				resolve(0);
				return;
			}
			if (code === 0) {
				// Stopped on purpose ("npx volt-run stop" elsewhere, or Volt replacing it): nothing went wrong.
				out(`  ${dim('Volt\'s agent server was stopped.')}`);
				resolve(0);
				return;
			}
			const tail = await logTail(paths.logFile);
			process.stderr.write(`${red('volt-run:')} Volt's agent server stopped (${signal ?? `exit code ${code}`}).\n${tail ? `${dim(indent(tail))}\n` : ''}`);
			resolve(code || 1);
		});
		follow(child);
	});
}

/** `--verbose`: the server's log as it is written. */
function followLog(file, offset) {
	let position = offset;
	let reading = false;
	const timer = setInterval(async () => {
		if (reading) {
			return;
		}
		reading = true;
		try {
			const handle = await fs.open(file, 'r');
			try {
				const { size } = await handle.stat();
				if (size > position) {
					const buffer = Buffer.alloc(size - position);
					await handle.read(buffer, 0, buffer.length, position);
					position = size;
					process.stdout.write(dim(buffer.toString('utf8')));
				}
			} finally {
				await handle.close();
			}
		} catch {
			// not written yet
		} finally {
			reading = false;
		}
	}, 250);
	timer.unref();
}

async function stopCommand(o) {
	const { profile, paths } = context(o);
	const files = await readServerFiles(paths);
	if (!files || !isAlive(files.info.pid)) {
		out(`Volt is not running for ${tildify(profile)}.`);
		return 0;
	}
	status.set('Stopping Volt (saving your chats)');
	await stopServer(files.info.pid);
	status.done(`${green(CHECK)} Stopped Volt's agent server (pid ${files.info.pid}). Volt's windows start it again when they need it.`);
	return 0;
}

async function statusCommand(o) {
	const { channel, profile, paths } = context(o);
	const running = await findServer(paths);
	if (!running) {
		out(`Volt is not running for ${tildify(profile)}.`);
	} else {
		const { info } = running;
		const base = localBase(info);
		const support = await browserSupport(base);
		const version = serverVersion(info);
		out(`${green('●')} ${bold(`Volt${version ? ` ${version}` : ''} is running`)}`);
		out();
		row('Open', cyan(`${base}/`));
		row('Listens', `${info.host}:${info.port}${isLoopbackHost(info.host) ? dim(' (this computer only)') : dim(` (phones and computers on your network can pair${info.tlsPort ? `; TLS on ${info.tlsPort}` : ''})`)}`);
		row('Server', `pid ${info.pid}, up ${formatDuration(Date.now() - info.startedAt)}`);
		row('Runtime', buildLocation(info.appRoot));
		row('Browser', support.signIn ? 'signs in on this computer' : yellow(`can't sign in (needs Volt ${MIN_RUNTIME_VERSION})`));
		const remote = await withServer(base, running.token, async server => ({ connect: await server.call('connect.status'), devices: await server.call('pairing.devices') })).catch(() => undefined);
		for (const tunnel of remote?.connect.tunnels.filter(tunnel => tunnel.state !== 'off') ?? []) {
			row('Tunnel', tunnelText(tunnel));
		}
		if (remote) {
			const devices = remote.devices.filter(device => device.role !== 'owner');
			row('Devices', devices.length ? `${devices.length} paired, ${devices.filter(device => device.connected).length} connected ${dim('("npx volt-run devices")')}` : dim('none paired'));
		}
		row('Profile', tildify(profile));
		row('Log', tildify(paths.logFile));
	}
	const builds = await cachedRuntimes(runtimeCacheDir(), channel, safeTarget());
	if (builds.length) {
		out();
		out(dim(`Downloaded: ${builds.map(build => `Volt ${build.version}`).join(', ')} in ${tildify(runtimeCacheDir())}`));
	}
	return running ? 0 : 1;
}

function safeTarget() {
	try {
		return targetId();
	} catch {
		return 'unknown';
	}
}

function tunnelText(tunnel) {
	const state = tunnel.state === 'on' ? green('on') : tunnel.state === 'starting' ? yellow('starting') : tunnel.state === 'error' ? red('stopped') : dim('off');
	const where = tunnel.url ? `  ${cyan(tunnel.url)}` : tunnel.ssh ? dim(`  ${tunnel.ssh.target}:${tunnel.ssh.remotePort}`) : '';
	const why = tunnel.state === 'error' && tunnel.error ? `  ${tunnel.error}` : tunnel.note ? dim(`  ${tunnel.note}`) : '';
	return `${(TUNNEL_LABELS[tunnel.kind] ?? tunnel.kind).padEnd(17)}  ${state}${where}${why}`;
}

async function runningServer(o, hint) {
	const { paths } = context(o);
	const running = await findServer(paths);
	if (!running) {
		throw new Error(`Volt is not running. ${hint}`);
	}
	return { ...running, base: localBase(running.info) };
}

async function pairCommand(o) {
	const running = await runningServer(o, 'Start it with "npx volt-run --host 0.0.0.0" for devices on your Wi-Fi or tailnet, or "npx volt-run --tunnel cloudflare" for any network.');
	const tunnel = o.tunnel ? await openTunnel(running.base, running.token, o) : undefined;
	const pairing = await createPairingCode(running.base, running.token);
	status.done();
	if (!pairing) {
		throw new Error(`This Volt can't make pairing codes for volt-run (that needs Volt ${MIN_RUNTIME_VERSION}). Pair from Volt instead: Settings > Devices.`);
	}
	out();
	await printPairing(pairing, tunnel?.kind);
	if (tunnel?.note) {
		out();
		out(`  ${yellow(tunnel.note)}`);
	}
	if (!deviceLinks(pairing).length) {
		out(`     ${dim(`On this computer, open ${cyan(`${running.base}/`)} and enter it.`)}`);
		out();
		out(`  ${yellow('Volt only listens on this computer, so other devices can\'t reach it yet.')}`);
		out(`  ${dim('Open a tunnel with "npx volt-run pair --tunnel cloudflare", or restart Volt on your network with "npx volt-run --host 0.0.0.0".')}`);
	}
	out();
	return 0;
}

async function tunnelCommand(o) {
	const running = await runningServer(o, 'Start it and a tunnel together with "npx volt-run --tunnel cloudflare".');
	if (o.action === 'start') {
		return pairCommand(o);
	}
	if (o.action === 'stop') {
		const stopped = await withServer(running.base, running.token, async server => {
			const tunnels = (await server.call('connect.status')).tunnels.filter(tunnel => tunnel.state !== 'off' && (!o.target || tunnel.kind === o.target));
			for (const tunnel of tunnels) {
				await server.call('connect.stop', tunnel.kind);
			}
			return tunnels;
		}).catch(err => {
			throw tooOld(err, 'close tunnels');
		});
		out(stopped.length ? `${green(CHECK)} Closed ${stopped.map(tunnel => `the ${TUNNEL_LABELS[tunnel.kind]}`).join(' and ')}. Devices paired through ${stopped.length === 1 ? 'it' : 'them'} stay paired.` : 'No tunnel is open.');
		return 0;
	}
	const connect = await withServer(running.base, running.token, server => server.call('connect.status')).catch(err => {
		throw tooOld(err, 'show tunnels');
	});
	out();
	for (const tunnel of connect.tunnels) {
		out(`  ${tunnelText(tunnel)}`);
	}
	out();
	if (!connect.cloudflared.installed) {
		out(`  ${dim('cloudflared is not installed; a Cloudflare tunnel needs it.')}`);
	}
	out(`  ${dim('"npx volt-run tunnel cloudflare" opens one and shows its QR code; "npx volt-run tunnel stop" closes them.')}`);
	out();
	return 0;
}

const DEVICE_KINDS = { web: 'Browser', tablet: 'Tablet', mobile: 'Phone' };

async function devicesCommand(o) {
	const running = await runningServer(o, 'Start it with "npx volt-run".');
	return withServer(running.base, running.token, async server => {
		const devices = (await server.call('pairing.devices')).filter(device => device.role !== 'owner');
		if (o.action === 'remove') {
			const wanted = o.target.toLowerCase();
			const matches = devices.filter(device => device.id.toLowerCase().startsWith(wanted) || device.label.toLowerCase() === wanted);
			if (matches.length !== 1) {
				throw new Error(matches.length ? `"${o.target}" matches ${matches.length} devices. Use more of the id ("npx volt-run devices" lists them).` : `No paired device "${o.target}". "npx volt-run devices" lists them.`);
			}
			await server.call('pairing.revoke', matches[0].id);
			out(`${green(CHECK)} Removed ${matches[0].label}. It is signed out and can't reconnect without a new code.`);
			return 0;
		}
		if (!devices.length) {
			out('No paired devices. "npx volt-run pair" pairs one.');
			return 0;
		}
		out();
		const width = Math.min(32, Math.max(...devices.map(device => device.label.length)));
		for (const device of devices) {
			const seen = device.connected ? green('connected') : dim(device.lastSeenAt ? `seen ${formatDuration(Date.now() - device.lastSeenAt)} ago` : 'never connected');
			const what = [DEVICE_KINDS[device.kind] ?? 'Phone', device.model, device.os].filter(Boolean).join(', ');
			out(`  ${dim(device.id.slice(0, 8))}  ${bold(device.label.padEnd(width))}  ${what.padEnd(22)}  ${seen}`);
		}
		out();
		out(`  ${dim('"npx volt-run devices remove <id>" removes one.')}`);
		out();
		return 0;
	}).catch(err => {
		throw tooOld(err, 'list devices');
	});
}

async function cleanCommand(o) {
	const { paths } = context(o);
	const cacheDir = runtimeCacheDir();
	const running = await findServer(paths);
	let names = [];
	try {
		names = await fs.readdir(cacheDir);
	} catch {
		out(`Nothing to delete in ${tildify(cacheDir)}.`);
		return 0;
	}
	let removed = 0;
	for (const name of names) {
		const dir = path.join(cacheDir, name);
		if (running && (running.info.appRoot + path.sep).startsWith(dir + path.sep)) {
			out(dim(`Kept ${name}: Volt is running from it.`));
			continue;
		}
		await fs.rm(dir, { recursive: true, force: true });
		removed++;
	}
	out(`${green(CHECK)} Deleted ${removed} downloaded Volt build${removed === 1 ? '' : 's'} from ${tildify(cacheDir)}.`);
	return 0;
}

function indent(text) {
	return text.split('\n').map(line => `    ${line}`).join('\n');
}

/** What to do about errors people can fix. */
function hint(err) {
	const missing = /error while loading shared libraries: (\S+?):/.exec(err.log ?? '')?.[1];
	if (missing) {
		return `Volt's Electron needs ${missing} even without a window. On Debian or Ubuntu: sudo apt install libgtk-3-0 libnss3 libgbm1 libasound2 (libasound2t64 on Ubuntu 24.04); on Fedora: sudo dnf install gtk3 nss mesa-libgbm alsa-lib.`;
	}
	if (/EADDRINUSE/.test(err.log ?? '')) {
		return 'That port is taken. Pick another with --port, or leave --port out.';
	}
	return undefined;
}

async function main(argv) {
	let o;
	try {
		o = parseCli(argv);
	} catch (err) {
		process.stderr.write(`${red('volt-run:')} ${err.message}\nRun "npx volt-run --help" for the options.\n`);
		return 2;
	}
	if (o.help) {
		out(USAGE);
		return 0;
	}
	if (o.version) {
		out(`volt-run ${VERSION}${EMBEDDED_RELEASE ? ` (Volt ${EMBEDDED_RELEASE.version})` : ''}`);
		return 0;
	}
	try {
		switch (o.command) {
			case 'stop': return await stopCommand(o);
			case 'status': return await statusCommand(o);
			case 'pair': return await pairCommand(o);
			case 'tunnel': return await tunnelCommand(o);
			case 'devices': return await devicesCommand(o);
			case 'clean': return await cleanCommand(o);
			default: return await start(o);
		}
	} catch (err) {
		status.done();
		if (err.name === 'AbortError') {
			return 130;
		}
		process.stderr.write(`${red('volt-run:')} ${err.message}\n`);
		if (err.log) {
			process.stderr.write(`${dim(indent(err.log))}\n`);
		}
		const advice = hint(err);
		if (advice) {
			process.stderr.write(`${yellow(advice)}\n`);
		}
		return 1;
	}
}

process.exitCode = await main(process.argv.slice(2));
