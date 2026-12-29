/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendConnectPage } from './connectPage.mjs';
import { Relay, WEBHOOK_BODY_LIMIT } from './relay.mjs';
import { clampInt, HttpError, publicBase, readBody, readJson, sendJson } from './util.mjs';

const RELAY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNNER_FILES = ['bin/volt-runner.mjs', 'src/runner/agents.mjs', 'src/runner/load.mjs', 'src/runner/runner.mjs', 'src/runner/sandbox.mjs'];
let runnerFiles;

/**
 * The runner this relay was built with, as `{ files: { <relative path>: <source> } }`. A machine
 * that Volt launches installs its runner from here, so runner and relay always speak the same
 * protocol. Source code only: public, like the status page.
 */
export function runnerBundle() {
	runnerFiles ??= Object.fromEntries(RUNNER_FILES.map(file => [file, fs.readFileSync(path.join(RELAY_ROOT, file), 'utf8')]));
	return { files: runnerFiles };
}

/**
 * The relay's HTTP surface. Everything Volt and runners do is a plain HTTPS request they make
 * outward (so both work behind NAT); live updates come as Server-Sent Events, with a long-poll
 * twin for proxies that buffer streams. See PROTOCOL.md.
 */
export async function startRelayServer(options) {
	const handler = await createRelayHandler(options);
	const { relay } = handler;
	const server = http.createServer(handler.serve);

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port ?? 8787, options.host ?? '0.0.0.0', resolve);
	});
	const address = server.address();
	return {
		relay,
		server,
		port: typeof address === 'object' && address ? address.port : options.port,
		async close() {
			handler.close();
			await new Promise(resolve => server.close(resolve));
			server.closeAllConnections?.();
			await relay.store.saving;
		},
	};
}

/** What a handler wrote, kept until its changes are stored: a replayed handler answers once. */
class RecordedResponse {
	headersSent = false;
	writeHead(status, headers) {
		this.status = status;
		this.headers = headers;
		return this;
	}
	end(body) {
		this.body = body;
	}
	replay(res) {
		res.writeHead(this.status ?? 200, this.headers);
		res.end(this.body);
	}
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The relay as a request handler, `serve(req, res)`, without a listening server: `volt-relay
 * serve` puts it behind `http.createServer`, a serverless host (api/index.mjs) calls it per request.
 *
 * With a transactional store (LibsqlStore: several instances, one database) a request runs as one
 * change of the state and is answered once that change is stored, and nothing waits in memory:
 * event streams, long polls and runner claims poll the database every `pollIntervalMs`. Options
 * for such hosts: `maxWaitMs` caps long polls and claims, `streamMaxMs` ends an event stream so the
 * client reconnects before the host's time limit, `trustProxy` reads the caller from
 * `x-forwarded-for`.
 */
export async function createRelayHandler(options) {
	const relay = new Relay(options);
	await relay.init();
	const streams = new Set();
	const shared = relay.store.transactional === true;
	const pollIntervalMs = options.pollIntervalMs ?? 1000;
	const maxWaitSec = Math.max(1, Math.floor((options.maxWaitMs ?? 55_000) / 1000));
	let closed = false;

	function serve(req, res) {
		return (shared ? serveShared(req, res) : handle(req, res, run => run(res))).catch(err => {
			const status = err instanceof HttpError ? err.status : 500;
			if (status === 500) {
				console.error('[relay]', req.method, req.url, err);
			}
			if (!res.headersSent) {
				sendJson(res, status, { error: err.message || 'Internal error' }, err.extra);
			} else {
				res.destroy();
			}
		});
	}

	async function serveShared(req, res) {
		// Read the body before taking the store's turn, so a slow upload holds nobody up.
		const upload = req.method === 'PUT' && /^\/api\/blobs\/?(\?|$)/.test(req.url ?? '');
		const limit = upload ? relay.options.maxBlobBytes : 8 * 1024 * 1024;
		try {
			req.voltBody = await readBody(req, limit);
		} catch (err) {
			throw upload && err instanceof HttpError && err.status === 413 ? new HttpError(413, `Blobs are limited to ${limit} bytes on this relay.`) : err;
		}
		let recorded;
		let later;
		await relay.run(() => {
			recorded = new RecordedResponse();
			later = undefined;
			relay.sweepIfDue();
			return handle(req, recorded, run => {
				later = run;
			});
		});
		return later ? later(res) : recorded.replay(res);
	}

	/**
	 * Routes one request. `res` may be a recording; a route that streams or waits passes its work
	 * to `defer`, which runs it on the real response once the request's own changes are stored.
	 */
	async function handle(req, res, defer) {
		const url = new URL(req.url ?? '/', 'http://relay');
		const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
		const query = Object.fromEntries(url.searchParams);
		const base = publicBase(req, options.publicUrl);
		const method = req.method ?? 'GET';

		// Public routes.
		if (method === 'GET' && parts.length === 0) {
			return statusPage(res, relay, base);
		}
		if (method === 'GET' && parts[0] === 'healthz') {
			return sendJson(res, 200, { ok: true, ...relay.info(base) });
		}
		if (method === 'GET' && parts.length === 1 && parts[0] === 'runner.json') {
			return sendJson(res, 200, runnerBundle());
		}
		// A computer's fixed link: the page, and where the computer is now (read by the page and the phone app).
		if (method === 'GET' && parts[0] === 'c' && parts.length === 2) {
			if (parts[1].endsWith('.json')) {
				return sendJson(res, 200, relay.findAddress(parts[1].slice(0, -5)), { 'access-control-allow-origin': '*' });
			}
			return sendConnectPage(res);
		}
		if (parts[0] === 'h' && parts.length === 2) {
			// Meta checks an address once, with a GET, before it delivers there.
			if (method === 'GET' && query['hub.mode'] === 'subscribe') {
				res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
				return res.end(relay.verifyHookAddress(parts[1], query));
			}
			if (!['POST', 'PUT', 'PATCH'].includes(method)) {
				throw new HttpError(405, 'Webhooks are POST (or PUT/PATCH).');
			}
			const body = await readBody(req, WEBHOOK_BODY_LIMIT);
			const result = await relay.receiveWebhook(parts[1], { method, headers: req.headers, query, body });
			if (typeof result.text === 'string') {
				res.writeHead(result.status, { 'content-type': 'text/plain; charset=utf-8' });
				return res.end(result.text);
			}
			return sendJson(res, result.status, result.body);
		}
		if (method === 'POST' && parts[0] === 'api' && parts[1] === 'pair' && parts.length === 2) {
			const forwarded = options.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
			const result = await relay.pair(await readJson(req), forwarded || req.socket?.remoteAddress || 'unknown');
			return sendJson(res, 200, { ...result, relay: relay.info(base) });
		}

		if (parts[0] !== 'api') {
			throw new HttpError(404, 'Not found.');
		}
		const device = relay.authenticate(req.headers.authorization);
		const route = `${method} /${parts.slice(1).map(part => /^(dlv|task|blob|run|cli)_/.test(part) ? ':id' : part).join('/')}`;
		const id = parts.find(part => /^(dlv|task|blob|run|cli)_/.test(part));
		const runnerOnly = () => {
			if (device.kind !== 'runner') {
				throw new HttpError(403, 'Runners only.');
			}
		};
		const adminOnly = () => {
			if (!device.admin) {
				throw new HttpError(403, 'Admin token only.');
			}
		};

		if (parts[1] === 'hooks' && parts.length === 3) {
			if (method === 'PUT') {
				return sendJson(res, 200, await relay.upsertHook(device, parts[2], await readJson(req), base));
			}
			if (method === 'DELETE') {
				await relay.deleteHook(device, parts[2]);
				return sendJson(res, 200, { ok: true });
			}
		}

		switch (route) {
			case 'GET /me':
				return sendJson(res, 200, { device: { id: device.id, kind: device.kind, name: device.name }, relay: relay.info(base) });
			case 'POST /pairings': {
				const body = await readJson(req);
				// A paired Volt may add a runner (it already hands runners its code): that is how a
				// machine it launches joins. Pairing another Volt stays with the admin token.
				if (!(device.kind === 'client' && body.kind === 'runner')) {
					adminOnly();
				}
				const pairing = await relay.createPairing(body.kind, body.name);
				return sendJson(res, 200, { ...pairing, link: `${base}/#pair=${pairing.code}` });
			}
			case 'GET /devices':
				adminOnly();
				return sendJson(res, 200, { devices: relay.state.devices.map(({ tokenHash: _hash, ...rest }) => rest) });
			case 'DELETE /devices/:id':
				adminOnly();
				await relay.revokeDevice(id);
				return sendJson(res, 200, { ok: true });
			case 'GET /events':
				return defer(out => openStream(req, out, Number(query.after ?? req.headers['last-event-id'] ?? 0) || 0));
			case 'GET /events/poll':
				return defer(out => poll(out, Number(query.after ?? 0) || 0, clampInt(query.timeout, 0, maxWaitSec, Math.min(25, maxWaitSec)) * 1000));
			case 'POST /heartbeat':
				return sendJson(res, 200, await relay.heartbeat(device, await readJson(req)));
			case 'PUT /address':
				return sendJson(res, 200, await relay.publishAddress(device, await readJson(req), base));
			case 'DELETE /address':
				await relay.clearAddress(device);
				return sendJson(res, 200, { ok: true });
			case 'GET /machines':
				return sendJson(res, 200, { machines: relay.listMachines(), now: Date.now() });
			case 'GET /hooks':
				return sendJson(res, 200, { hooks: relay.listHooks(device) });
			case 'GET /deliveries':
				return sendJson(res, 200, { deliveries: relay.listDeliveries(device, query) });
			case 'GET /deliveries/:id':
				return sendJson(res, 200, await relay.getDelivery(device, id, true));
			case 'POST /deliveries/:id/claim':
				return sendJson(res, 200, await relay.claimDelivery(device, id));
			case 'POST /deliveries/:id/ack':
				return sendJson(res, 200, await relay.ackDelivery(device, id, await readJson(req)));
			case 'POST /deliveries/:id/redeliver':
				return sendJson(res, 200, await relay.redeliver(device, id));
			case 'PUT /blobs':
				return sendJson(res, 200, await relay.putBlob(device, req, query));
			case 'GET /blobs/:id': {
				const { blob, file } = relay.getBlob(id);
				return defer(out => {
					out.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': blob.size, 'x-sha256': blob.sha256 });
					relay.store.readStream(file).on('error', () => out.destroy()).pipe(out);
				});
			}
			case 'POST /tasks':
				return sendJson(res, 200, await relay.createTask(device, await readJson(req)));
			case 'GET /tasks':
				return sendJson(res, 200, { tasks: relay.listTasks(query) });
			case 'GET /tasks/:id':
				return sendJson(res, 200, relay.getTask(id));
			case 'DELETE /tasks/:id':
				await relay.archiveTask(id);
				return sendJson(res, 200, { ok: true });
			case 'POST /tasks/:id/cancel':
				return sendJson(res, 200, await relay.cancelTask(id));
			case 'GET /tasks/:id/log':
				return sendJson(res, 200, { lines: await relay.readLog(id, Number(query.after ?? 0)) });
			case 'POST /runner/claim': {
				runnerOnly();
				const body = await readJson(req);
				const wait = clampInt(query.wait, 0, maxWaitSec, Math.min(25, maxWaitSec)) * 1000;
				const task = await relay.claimTask(device, body, shared ? 0 : wait);
				if (!task && shared && wait > 0) {
					return defer(out => claimLater(out, device.id, body, wait));
				}
				return task ? sendJson(res, 200, { task }) : sendJson(res, 200, { task: null });
			}
			case 'POST /runner/tasks/:id/events':
				runnerOnly();
				return sendJson(res, 200, await relay.taskEvents(device, id, (await readJson(req, 8 * 1024 * 1024)).events));
			case 'POST /runner/tasks/:id/complete':
				runnerOnly();
				return sendJson(res, 200, await relay.completeTask(device, id, await readJson(req)));
		}
		throw new HttpError(404, `No route ${method} ${url.pathname}.`);
	}

	async function openStream(req, res, after) {
		const first = await relay.store.readEvents(after);
		res.writeHead(200, {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-store, no-transform',
			'x-accel-buffering': 'no',
			connection: 'keep-alive',
		});
		res.write(`retry: 3000\n: volt relay ${relay.state.relayId}\n\n`);
		let cursor = Math.min(after, first.seq);
		const send = event => {
			cursor = Math.max(cursor, event.seq);
			res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
		};
		const resync = seq => {
			cursor = seq;
			res.write(`id: ${seq}\nevent: resync\ndata: ${JSON.stringify({ type: 'resync', seq })}\n\n`);
		};
		if (first.events === undefined) {
			resync(first.seq);
		} else {
			first.events.forEach(send);
		}
		const stream = { res, close: () => res.end() };
		streams.add(stream);
		// Some hosts stop a request after a few minutes: end the stream first, the client resumes from its last event.
		const lifetime = options.streamMaxMs ? setTimeout(() => res.end(), options.streamMaxMs) : undefined;
		lifetime?.unref?.();
		if (!shared) {
			const unsubscribe = relay.store.subscribe(send);
			// A comment every 15s keeps NATs and proxies from closing an idle stream.
			const ping = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 15_000);
			res.on('close', () => {
				clearInterval(ping);
				clearTimeout(lifetime);
				unsubscribe();
				streams.delete(stream);
			});
			return;
		}
		let open = true;
		res.on('close', () => {
			open = false;
			clearTimeout(lifetime);
			streams.delete(stream);
		});
		let pinged = Date.now();
		while (open && !closed && !res.writableEnded) {
			await sleep(pollIntervalMs);
			if (!open || closed || res.writableEnded) {
				break;
			}
			const next = await relay.store.readEvents(cursor);
			if (!open || res.writableEnded) {
				break;
			}
			if (next.events === undefined) {
				resync(next.seq);
			} else {
				next.events.forEach(send);
			}
			if (Date.now() - pinged >= 15_000) {
				pinged = Date.now();
				res.write(`: ping ${pinged}\n\n`);
			}
		}
	}

	async function poll(res, after, timeout) {
		const { events: backlog, seq } = await relay.store.readEvents(after);
		if (backlog === undefined) {
			return sendJson(res, 200, { events: [{ type: 'resync', seq }], seq });
		}
		if (backlog.length || timeout === 0) {
			return sendJson(res, 200, { events: backlog, seq });
		}
		if (shared) {
			let open = true;
			res.on('close', () => {
				open = false;
			});
			const deadline = Date.now() + timeout;
			for (; ;) {
				await sleep(Math.max(1, Math.min(pollIntervalMs, deadline - Date.now())));
				if (!open) {
					return;
				}
				const next = await relay.store.readEvents(after);
				if (next.events === undefined) {
					return sendJson(res, 200, { events: [{ type: 'resync', seq: next.seq }], seq: next.seq });
				}
				if (next.events.length || Date.now() >= deadline || closed) {
					return sendJson(res, 200, { events: next.events, seq: next.seq });
				}
			}
		}
		let done = false;
		const finish = () => {
			if (!done) {
				done = true;
				clearTimeout(timer);
				unsubscribe();
				sendJson(res, 200, { events: relay.store.eventsAfter(after) ?? [], seq: relay.state.seq });
			}
		};
		// Collect a burst (a status change plus its log lines) into one response.
		const unsubscribe = relay.store.subscribe(() => setTimeout(finish, 50));
		const timer = setTimeout(finish, timeout);
		res.on('close', () => {
			done = true;
			clearTimeout(timer);
			unsubscribe();
		});
	}

	/** A runner's long poll on a shared store: look again every interval, each look its own change. */
	async function claimLater(res, deviceId, body, wait) {
		let open = true;
		res.on('close', () => {
			open = false;
		});
		const deadline = Date.now() + wait;
		while (open && !closed && Date.now() < deadline) {
			await sleep(Math.max(1, Math.min(pollIntervalMs, deadline - Date.now())));
			if (!open) {
				return;
			}
			const task = await relay.run(() => {
				const device = relay.state.devices.find(candidate => candidate.id === deviceId && !candidate.revokedAt);
				if (!device) {
					throw new HttpError(401, 'Unknown or revoked token.');
				}
				relay.sweepIfDue();
				return relay.claimTask(device, body, 0);
			});
			if (task) {
				return sendJson(res, 200, { task });
			}
		}
		if (open) {
			sendJson(res, 200, { task: null });
		}
	}

	return {
		relay,
		serve,
		close() {
			closed = true;
			relay.close();
			for (const stream of streams) {
				stream.close();
			}
		},
	};
}

function statusPage(res, relay, base) {
	const machines = relay.listMachines();
	const escape = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
	const rows = machines.map(machine => `<li>${escape(machine.name)} <small>(${machine.kind}, ${machine.online ? 'online' : 'offline'})</small></li>`).join('') || '<li>No machines yet.</li>';
	const html = `<!doctype html><meta charset="utf-8"><title>Volt Relay</title>
<style>body{font:14px system-ui;margin:40px;max-width:640px;color:#222}code{background:#f3f3f3;padding:2px 5px;border-radius:4px}small{color:#777}</style>
<h1>Volt Relay</h1>
<p>Relay <code>${escape(relay.state.relayId)}</code> at <code>${escape(base)}</code>.</p>
<p>To connect Volt, run <code>volt-relay pair</code> on this host (or <code>docker exec &lt;container&gt; volt-relay pair</code>) and paste the link it prints into Volt: <b>Connect to Relay…</b>.</p>
<h2>Machines</h2><ul>${rows}</ul>`;
	res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
	res.end(html);
}
