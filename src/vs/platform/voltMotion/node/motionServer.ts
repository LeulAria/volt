/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createReadStream, createWriteStream, promises as fs } from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { randomBytes } from 'crypto';
import { tmpdir } from 'os';
import * as streams from 'stream';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from '../../../base/common/path.js';
import { IVoltMotionNote } from '../common/voltMotion.js';

/** A note is words and one small frame. */
const NOTE_BYTES = 4 * 1024 * 1024;
const EDIT_BYTES = 512 * 1024;

async function readBody(request: IncomingMessage, limit: number): Promise<string | undefined> {
	const parts: Buffer[] = [];
	let size = 0;
	for await (const part of request) {
		size += (part as Buffer).length;
		if (size > limit) {
			return undefined;
		}
		parts.push(part as Buffer);
	}
	return Buffer.concat(parts).toString('utf8');
}

/** `variables` as a style sheet; a value that could end its rule is left out. */
export function themeCss(variables: Readonly<Record<string, string>>): string {
	const rules = Object.entries(variables).filter(([name, value]) => /^--[\w-]{1,80}$/.test(name) && value.length > 0 && value.length < 400 && !/[;{}<>\\]|\/\*|url\(/i.test(value));
	return `:root{${rules.map(([name, value]) => `${name}:${value}`).join(';')}}`;
}

/** The file a player's page path names, only when it is a page inside `root`. */
function pageFile(page: string, root: string): string | undefined {
	const name = (() => { try { return decodeURIComponent(page.slice(1)); } catch { return ''; } })();
	const inside = relative(root, join(root, name));
	return name && /\.html?$/i.test(name) && !inside.startsWith('..') && !isAbsolute(inside) ? join(root, inside) : undefined;
}

/** The block of a page that holds what the user changed by hand in the player (kit/edits.js reads it). */
const EDITS_BLOCK = /<script\b[^>]*\bid=["']volt-film-edits["'][^>]*>[\s\S]*?<\/script>\r?\n?/i;

/** `html` with `edits` as its hand edits, in place of those it had; `{}` takes the block out. The film's own code is left as it is. */
export function withEdits(html: string, edits: Record<string, unknown>): string {
	const without = html.replace(EDITS_BLOCK, '');
	if (!Object.keys(edits).length) {
		return without;
	}
	// `<` escaped: words in it can never end the script.
	const block = `<script type="application/json" id="volt-film-edits">${JSON.stringify(edits, undefined, '\t').replace(/</g, '\\u003c')}</script>\n`;
	const at = without.search(/<script\b[^>]*type=["']module["']/i);
	const before = at >= 0 ? at : /<\/body>/i.exec(without)?.index ?? without.length;
	return without.slice(0, before) + block + without.slice(before);
}

/** The edits a player sends to be saved: named parts only, of a bounded size; the kit checks each value when it reads them. */
export function readEdits(body: string | undefined): { readonly page: string; readonly edits: Record<string, unknown> } | undefined {
	try {
		const raw = JSON.parse(body ?? '') as { page?: unknown; edits?: unknown };
		if (typeof raw.page !== 'string' || !/^\/[^?#\s]*$/.test(raw.page) || !raw.edits || typeof raw.edits !== 'object' || Array.isArray(raw.edits)) {
			return undefined;
		}
		const parts = Object.entries(raw.edits).filter(([name, value]) => ['marks', 'cuts', 'layers', 'look', 'volume'].includes(name) && value !== undefined && value !== null);
		return parts.every(([name, value]) => name === 'volume' ? typeof value === 'number' : name === 'cuts' ? Array.isArray(value) : typeof value === 'object' && !Array.isArray(value)) ? { page: raw.page, edits: Object.fromEntries(parts) } : undefined;
	} catch {
		return undefined;
	}
}

/** A player's note as sent, checked field by field; undefined when it is not one. `host` is the film's own, `root` its folder. */
export function readNote(body: string | undefined, host: string, root?: string): IVoltMotionNote | undefined {
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(body ?? '');
	} catch {
		return undefined;
	}
	const number = (value: unknown, low: number, high: number) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? value : undefined;
	const page = typeof raw.page === 'string' && /^\/[^?#\s]*$/.test(raw.page) ? raw.page : undefined;
	const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 4000) : '';
	const t = number(raw.t, 0, 86_400);
	if (!page || !text || t === undefined || !/^[a-z0-9]+\.localhost:\d+$/.test(host)) {
		return undefined;
	}
	const x = number(raw.x, 0, 1), y = number(raw.y, 0, 1);
	const range = Array.isArray(raw.range) && raw.range.length === 2 ? [number(raw.range[0], 0, 86_400), number(raw.range[1], 0, 86_400)] : undefined;
	const frame = typeof raw.frame === 'string' && /^[A-Za-z0-9+/=]+$/.test(raw.frame) ? raw.frame : undefined;
	const flags = Array.isArray(raw.flags) ? raw.flags.filter((flag): flag is string => typeof flag === 'string').slice(0, 8).map(flag => flag.slice(0, 300)) : undefined;
	const file = root ? pageFile(page, root) : undefined;
	return {
		address: `http://${host}${page}`,
		...(file ? { file } : {}),
		t,
		text,
		send: raw.send === true,
		...(x !== undefined && y !== undefined ? { x, y } : {}),
		...(range && range[0] !== undefined && range[1] !== undefined && range[1] > range[0] ? { range: [range[0], range[1]] as const } : {}),
		...(typeof raw.beat === 'string' && /^[\w -]{1,40}$/.test(raw.beat) ? { beat: raw.beat } : {}),
		...(flags?.length ? { flags } : {}),
		...(typeof raw.about === 'string' && raw.about.trim() ? { about: raw.about.replace(/[<>\r\n]+/g, ' ').trim().slice(0, 1000) } : {}),
		...(frame ? { frame } : {}),
	};
}

const TYPES: { readonly [extension: string]: string } = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
	'.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream', '.cube': 'text/plain',
	'.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
};

/** Names a page imports the kit and Three.js by; a page with an import map of its own keeps it. */
const IMPORTS = JSON.stringify({ imports: { 'three': '/~volt/three/three.module.js', 'three/addons/': '/~volt/three/addons/', 'volt/': '/~volt/kit/', 'reveal.js': '/~volt/reveal/reveal.mjs', 'reveal.js/plugin/': '/~volt/reveal/', 'babylon': '/~volt/babylon/babylon.js', '@babylonjs/core': '/~volt/babylon/babylon.js' } });

/** Traced pictures, by what they show: minutes of work that a second look at a film need not repeat. */
const TRACE_CACHE = join(tmpdir(), 'volt-motion-traces');
const TRACE_CACHE_BYTES = 1500 * 1024 * 1024;

export interface IMotionJobHooks {
	/** The page's picture at a time, as PNG or JPEG bytes. */
	photo(t: number): Promise<Buffer>;
	/** Takes a finished file off the page. */
	receive(name: string, body: IncomingMessage): Promise<void>;
}

/**
 * Serves the folder of a film and the motion kit on this machine only. Every folder has an origin of its
 * own (`<secret>.localhost`), so a page can neither guess another film's address nor read its files, and
 * root-relative links in a page work as they would on its site.
 */
export class MotionServer {

	private server: Promise<{ readonly server: Server; readonly port: number }> | undefined;
	private readonly folders = new Map<string, { readonly root: string; readonly kit: string }>();
	private readonly jobs = new Map<string, IMotionJobHooks>();
	/** One save at a time: each reads the page, keeps it and writes it. */
	private saving: Promise<unknown> = Promise.resolve();
	private theme = { css: '', version: '0' };

	/** The window's theme for the player: CSS variables by name. */
	setTheme(variables: Readonly<Record<string, string>>): void {
		const css = themeCss(variables);
		if (css !== this.theme.css) {
			this.theme = { css, version: String(Number(this.theme.version) + 1) };
		}
	}

	/** Told while a film can be heard in its player: true every few seconds, false when it stops. */
	onPlaying: ((playing: boolean) => void) | undefined;
	/** Gets the notes a player sends (`POST /~note`), already checked. */
	onNote: ((note: IVoltMotionNote) => void) | undefined;

	/**
	 * `memory` is a file that keeps the port and the folders' names, so a film open in a tab is at the same
	 * address after Volt restarts, with the notes and unsaved edits its page keeps there.
	 */
	constructor(private readonly memory?: string) { }

	private remembered: Promise<number | undefined> | undefined;

	/** Serves the films of the last session again, when there were any. */
	async resume(): Promise<void> {
		if (await this.recall() !== undefined && this.folders.size) {
			await this.start();
		}
	}

	private recall(): Promise<number | undefined> {
		return this.remembered ??= (async () => {
			if (!this.memory) {
				return undefined;
			}
			try {
				const raw = JSON.parse(await fs.readFile(this.memory, 'utf8')) as { port?: unknown; folders?: unknown };
				for (const folder of Array.isArray(raw.folders) ? raw.folders as { secret?: unknown; root?: unknown; kit?: unknown }[] : []) {
					if (typeof folder.secret === 'string' && /^m[a-f0-9]{24}$/.test(folder.secret) && typeof folder.root === 'string' && isAbsolute(folder.root) && typeof folder.kit === 'string' && isAbsolute(folder.kit) && await fs.stat(folder.root).then(stat => stat.isDirectory(), () => false)) {
						this.folders.set(folder.secret, { root: folder.root, kit: folder.kit });
					}
				}
				return typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port > 1023 && raw.port < 65536 ? raw.port : undefined;
			} catch {
				// None yet, or not readable: films get new addresses.
				return undefined;
			}
		})();
	}

	private async remember(port: number): Promise<void> {
		if (this.memory) {
			// The names are what keeps one film's page out of another's folder: for this user only.
			await fs.writeFile(this.memory, JSON.stringify({ port, folders: [...this.folders].slice(-24).map(([secret, folder]) => ({ secret, ...folder })) }), { mode: 0o600 }).catch(() => undefined);
		}
	}

	/** The address of `file`; its folder becomes readable at it. */
	async address(file: string, kit: string): Promise<string> {
		const root = await fs.realpath(dirname(file));
		await this.recall();
		let secret = [...this.folders].find(([, folder]) => folder.root === root && folder.kit === kit)?.[0];
		const known = !!secret;
		if (!secret) {
			secret = `m${randomBytes(12).toString('hex')}`;
			this.folders.set(secret, { root, kit });
		}
		const { port } = await this.start();
		if (!known) {
			await this.remember(port);
		}
		return `http://${secret}.localhost:${port}/${encodeURIComponent(file.slice(dirname(file).length + 1))}`;
	}

	addJob(id: string, hooks: IMotionJobHooks): void {
		this.jobs.set(id, hooks);
	}

	removeJob(id: string): void {
		this.jobs.delete(id);
	}

	dispose(): void {
		void this.closed();
	}

	/** Stops serving; resolves once the port is free. */
	async closed(): Promise<void> {
		const running = this.server;
		this.server = undefined;
		const made = await running?.catch(() => undefined);
		if (made) {
			await new Promise<void>(resolve => { made.server.close(() => resolve()); made.server.closeAllConnections(); });
		}
	}

	private start(): Promise<{ readonly server: Server; readonly port: number }> {
		return this.server ??= this.recall().then(async last => {
			const listen = (at: number) => new Promise<{ readonly server: Server; readonly port: number }>((resolve, reject) => {
				const server = createServer((request, response) => {
					this.answer(request, response).catch(err => {
						if (!response.headersSent) {
							response.writeHead(500, { 'content-type': 'text/plain' });
						}
						response.end(err instanceof Error ? err.message : String(err));
					});
				});
				server.on('error', reject);
				server.listen(at, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }));
			});
			// Another Volt may have the port of last time: then a free one.
			const made = await (last ? listen(last).catch(() => listen(0)) : listen(0));
			if (made.port !== last) {
				await this.remember(made.port);
			}
			return made;
		});
	}

	private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const folder = this.folders.get((request.headers.host ?? '').split('.')[0]);
		const refuse = (status: number, text: string) => { response.writeHead(status, { 'content-type': 'text/plain' }); response.end(text); };
		if (!folder) {
			return refuse(404, 'Not found');
		}
		const url = new URL(request.url ?? '/', 'http://film');
		const path = decodeURIComponent(url.pathname);
		const [, service, id, name] = path.split('/');
		if (service === '~theme.css') {
			response.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
			response.end(this.theme.css);
			return;
		}
		if (service === '~photo' || service === '~out') {
			// Only the page itself: a site open in some browser must not reach a running render.
			const job = this.jobs.get(id ?? '');
			if (!job || (request.headers['sec-fetch-site'] !== undefined && request.headers['sec-fetch-site'] !== 'same-origin')) {
				return refuse(404, 'No such render');
			}
			if (service === '~photo') {
				const picture = await job.photo(Number(url.searchParams.get('t')) || 0);
				response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
				response.end(picture);
				return;
			}
			if (request.method !== 'POST') {
				return refuse(405, 'POST only');
			}
			await job.receive(name ?? '', request);
			response.writeHead(204);
			response.end();
			return;
		}
		if (service === '~note') {
			// Only the film's own player page, never another site.
			if (request.method !== 'POST' || request.headers['sec-fetch-site'] !== 'same-origin') {
				return refuse(404, 'Not found');
			}
			const note = readNote(await readBody(request, NOTE_BYTES), request.headers.host ?? '', folder.root);
			if (!note) {
				return refuse(400, 'Not a note');
			}
			this.onNote?.(note);
			response.writeHead(204);
			response.end();
			return;
		}
		if (service === '~playing') {
			if (request.method !== 'POST' || request.headers['sec-fetch-site'] !== 'same-origin') {
				return refuse(404, 'Not found');
			}
			this.onPlaying?.(await readBody(request, 8) === '1');
			response.writeHead(204);
			response.end();
			return;
		}
		if (service === '~edit') {
			// Only the film's own player: it may change its own page, and there only the block of hand edits.
			if (request.method !== 'POST' || request.headers['sec-fetch-site'] !== 'same-origin') {
				return refuse(404, 'Not found');
			}
			const sent = readEdits(await readBody(request, EDIT_BYTES));
			const file = sent && pageFile(sent.page, folder.root);
			const real = file && await fs.realpath(file).catch(() => undefined);
			if (!sent || !file || real !== file) {
				return refuse(400, 'Not an edit of this film');
			}
			const saved = this.saving.then(() => saveEdits(file, folder.root, sent.edits));
			this.saving = saved.catch(() => undefined);
			const answer = await saved;
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify(answer));
			return;
		}
		if (service === '~cache') {
			if (!/^[a-f0-9]{64}$/.test(id ?? '') || (request.headers['sec-fetch-site'] !== undefined && request.headers['sec-fetch-site'] !== 'same-origin')) {
				return refuse(404, 'Not found');
			}
			const kept = join(TRACE_CACHE, id);
			if (request.method === 'POST') {
				await fs.mkdir(TRACE_CACHE, { recursive: true });
				const part = `${kept}.${randomBytes(4).toString('hex')}`;
				await streams.promises.pipeline(request, createWriteStream(part));
				await fs.rename(part, kept);
				response.writeHead(204);
				response.end();
				void prune().catch(() => undefined);
				return;
			}
			const stat = await fs.stat(kept).catch(() => undefined);
			if (!stat) {
				return refuse(404, 'Not traced yet');
			}
			await fs.utimes(kept, new Date(), new Date()).catch(() => undefined);
			response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': stat.size, 'cache-control': 'no-store' });
			createReadStream(kept).on('error', () => response.destroy()).pipe(response);
			return;
		}
		const own = path.startsWith('/~volt/');
		const root = own ? folder.kit : folder.root;
		const file = join(root, own ? path.slice('/~volt/'.length) : path);
		// Links that point outside the folder are followed nowhere.
		const real = await fs.realpath(file).catch(() => undefined);
		const realRoot = own ? await fs.realpath(root) : root;
		const inside = real === undefined ? undefined : relative(realRoot, real);
		if (real === undefined || inside === undefined || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || (!own && inside.split(sep).some(part => part.startsWith('.')))) {
			return refuse(404, `${path} is not in this film's folder.`);
		}
		const stat = await fs.stat(real);
		if (!stat.isFile()) {
			return refuse(404, `${path} is not a file.`);
		}
		const type = TYPES[extname(real).toLowerCase()] ?? 'application/octet-stream';
		const headers: Record<string, string | number> = { 'content-type': type, 'cache-control': own ? 'max-age=60' : 'no-store', 'accept-ranges': 'bytes' };
		if (type.startsWith('text/html') && !own) {
			const page = Buffer.from(withKit(await fs.readFile(real, 'utf8')));
			response.writeHead(200, { ...headers, 'content-length': page.length, 'x-film-version': String(stat.mtimeMs), 'x-film-theme': this.theme.version });
			response.end(request.method === 'HEAD' ? undefined : page);
			return;
		}
		// Video elements seek with ranges.
		const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
		if (range && (range[1] || range[2])) {
			const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
			const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
			if (start > end) {
				response.writeHead(416, { 'content-range': `bytes */${stat.size}` });
				response.end();
				return;
			}
			response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
			createReadStream(real, { start, end }).on('error', () => response.destroy()).pipe(response);
			return;
		}
		response.writeHead(200, { ...headers, 'content-length': stat.size });
		createReadStream(real).on('error', () => response.destroy()).pipe(response);
	}
}

/** Writes the edits into the page. The page as it was is kept beside it, under a name that is never used twice. */
async function saveEdits(file: string, root: string, edits: Record<string, unknown>): Promise<{ readonly version: string; readonly kept: string }> {
	const html = await fs.readFile(file, 'utf8');
	const name = basename(file).replace(/\.html?$/i, ''), stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const versions = join(root, '.motion', 'versions');
	await fs.mkdir(versions, { recursive: true });
	let kept = '';
	for (let i = 0; !kept; i++) {
		const candidate = `${name}-${stamp}${i ? `-${i}` : ''}.html`;
		await fs.writeFile(join(versions, candidate), html, { flag: 'wx' }).then(() => { kept = candidate; }, (err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') { throw err; } });
	}
	const part = `${file}.${randomBytes(4).toString('hex')}.tmp`;
	const { mode } = await fs.stat(file);
	await fs.writeFile(part, withEdits(html, edits), { mode });
	await fs.rename(part, file);
	return { version: String((await fs.stat(file)).mtimeMs), kept: `.motion/versions/${kept}` };
}

/** Keeps the pictures last used, up to the limit. */
async function prune(): Promise<void> {
	const files = await Promise.all((await fs.readdir(TRACE_CACHE)).map(async name => ({ path: join(TRACE_CACHE, name), ...(({ size, mtimeMs }) => ({ size, mtimeMs }))(await fs.stat(join(TRACE_CACHE, name))) })));
	let sum = 0;
	for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
		sum += file.size;
		if (sum > TRACE_CACHE_BYTES) {
			await fs.rm(file.path, { force: true });
		}
	}
}

/** The page with Volt's runtime as its first script and the names it can import. */
export function withKit(html: string): string {
	// A page with its own import map keeps its names; the kit's are added beside them, because Volt's own
	// renderer in the page imports from 'volt/' and a browser takes only the first map.
	const own = /(<script[^>]+type=["']importmap["'][^>]*>)([\s\S]*?)(<\/script>)/i.exec(html);
	if (own) {
		try {
			const theirs = JSON.parse(own[2]) as { imports?: Record<string, string> };
			const merged = JSON.stringify({ ...theirs, imports: { ...(JSON.parse(IMPORTS) as { imports: Record<string, string> }).imports, ...theirs.imports } });
			html = html.slice(0, own.index) + own[1] + merged + own[3] + html.slice(own.index + own[0].length);
		} catch {
			// Not JSON: the page's own problem, and it will say so.
		}
	}
	const map = own ? '' : `<script type="importmap">${IMPORTS}</script>`;
	const head = `<script src="/~volt/kit/runtime.js"></script>${map}`;
	const at = /<head[^>]*>/i.exec(html) ?? /<html[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
	return at ? html.slice(0, at.index + at[0].length) + head + html.slice(at.index + at[0].length) : head + html;
}
