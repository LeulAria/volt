/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow, session } from 'electron';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, extname, join } from '../../../base/common/path.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IVoltMotionAsset, IVoltMotionCapture, IVoltMotionCaptureRequest, IVoltMotionLook, VoltMotionAssetKind } from '../common/voltMotion.js';
import { closeDrivenWindow } from './motionEngine.js';

const LIBRARY = 'https://api.polyhaven.com';
/** No name, no project: the library only asks that a client says it is one. */
const AGENT = 'VoltMotion/1.0';
const PAGE_MS = 40_000;
const READY_MS = 6_000;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_PAGES = 8;
const FAMILY: Readonly<Record<VoltMotionAssetKind, string>> = { model: 'models', material: 'textures', light: 'hdris' };

interface ILibraryEntry { readonly name: string; readonly tags?: readonly string[]; readonly categories?: readonly string[]; readonly description?: string; readonly dimensions?: readonly number[] }
interface ILibraryFile { readonly url: string; readonly size: number; readonly include?: Readonly<Record<string, { readonly url: string; readonly size: number }>> }

/** Looks things up for films: photos on pages an agent found, and the free (CC0) library of models, materials and light. */
export class MotionLookups {

	private readonly lists = new Map<string, Promise<Record<string, ILibraryEntry>>>();

	/** The library's best matches, with one picture that shows them all. */
	async find(kind: VoltMotionAssetKind, query: string, limit = 12): Promise<{ readonly assets: readonly IVoltMotionAsset[]; readonly sheet?: string }> {
		const family = FAMILY[kind];
		let list = this.lists.get(family);
		if (!list) {
			list = this.json<Record<string, ILibraryEntry>>(`${LIBRARY}/assets?t=${family}`);
			this.lists.set(family, list);
			list.catch(() => this.lists.delete(family));
		}
		const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1);
		const found = Object.entries(await list).map(([id, entry]) => {
			const name = `${id} ${entry.name}`.toLowerCase(), tags = [...entry.tags ?? [], ...entry.categories ?? []].join(' ').toLowerCase(), about = (entry.description ?? '').toLowerCase();
			return { id, entry, score: words.reduce((sum, word) => sum + (name.includes(word) ? 4 : 0) + (tags.includes(word) ? 2 : 0) + (about.includes(word) ? 1 : 0), 0) };
		}).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(24, limit)));
		const assets = found.map(({ id, entry }) => ({ id, name: entry.name, tags: (entry.tags ?? []).slice(0, 6), ...(entry.dimensions ? { size: entry.dimensions.map(mm => Math.round(mm / 10) / 100) } : {}) }));
		const sheet = assets.length ? await this.sheet(await Promise.all(assets.map(async asset => ({ label: asset.id, bytes: await this.bytes(`https://cdn.polyhaven.com/asset_img/thumbs/${asset.id}.png?width=320&height=320`).catch(() => undefined) })))) : undefined;
		return { assets, sheet };
	}

	/** Downloads one asset into `folder`, under the names volt/assets.js reads. */
	async get(kind: VoltMotionAssetKind, id: string, folder: string, detail = '2k'): Promise<{ readonly path: string; readonly files: readonly string[]; readonly bytes: number }> {
		if (!/^[\w-]+$/.test(id)) {
			throw new Error(`"${id}" is not an id from find.`);
		}
		const files = await this.json<Record<string, Record<string, Record<string, ILibraryFile>>>>(`${LIBRARY}/files/${id}`);
		const at = <T>(map: Record<string, T> | undefined): T | undefined => map && (map[detail] ?? map['2k'] ?? map['1k'] ?? Object.values(map)[0]);
		const into = join(folder, id), written: string[] = [];
		let bytes = 0;
		const save = async (url: string, name: string) => {
			const file = join(into, name);
			if (!file.startsWith(into)) {
				throw new Error(`The library named a file outside its folder: ${name}`);
			}
			const data = await this.bytes(url);
			await fs.mkdir(dirname(file), { recursive: true });
			await fs.writeFile(file, data);
			written.push(name);
			bytes += data.length;
		};
		let main = into;
		if (kind === 'light') {
			const hdr = at(files.hdri)?.hdr;
			if (!hdr) { throw new Error(`${id} is not a light. Its kinds: ${Object.keys(files).join(', ')}.`); }
			main = join(into, `${id}.hdr`);
			await save(hdr.url, `${id}.hdr`);
		} else if (kind === 'model') {
			const gltf = at(files.gltf)?.gltf;
			if (!gltf) { throw new Error(`${id} has no model to load.`); }
			main = join(into, `${id}.gltf`);
			await save(gltf.url, `${id}.gltf`);
			await Promise.all(Object.entries(gltf.include ?? {}).map(([name, file]) => save(file.url, name)));
		} else {
			const parts: Record<string, string> = {};
			await Promise.all(([['color', 'Diffuse'], ['rough', 'Rough'], ['normal', 'nor_gl'], ['ao', 'AO'], ['metal', 'Metal']] as const).map(async ([part, name]) => {
				const file = at(files[name])?.jpg;
				if (file) {
					parts[part] = `${part}.jpg`;
					await save(file.url, `${part}.jpg`);
				}
			}));
			if (!parts.color) { throw new Error(`${id} is not a material.`); }
			await fs.writeFile(join(into, 'material.json'), JSON.stringify(parts, undefined, '\t'));
		}
		await fs.writeFile(join(into, 'SOURCE.txt'), `${id} from Poly Haven, https://polyhaven.com/a/${id}\nLicence: CC0 (public domain), free for any use.\n`);
		return { path: main, files: written, bytes };
	}

	/**
	 * Opens pages the agent found and shows it the largest pictures on them, to study how a thing is built and
	 * how light falls on it. They stay their owners': kept in `folder` to look at, not to publish.
	 */
	async look(urls: readonly string[], folder: string, limit = 12): Promise<IVoltMotionLook> {
		const seen = new Set<string>(), pictures: { file: string; page: string; width: number; height: number; bytes: Buffer }[] = [], failed: string[] = [];
		const each = Math.max(2, Math.ceil(limit / Math.max(1, urls.length)) + 1);
		await Promise.all(urls.slice(0, MAX_PAGES).map(async page => {
			try {
				let taken = 0;
				for (const picture of await this.picturesOn(page)) {
					const key = picture.url.split('?')[0];
					if (taken >= each || seen.has(key)) {
						continue;
					}
					seen.add(key);
					const bytes = await this.bytes(picture.url, page).catch(() => undefined);
					if (bytes && bytes.length > 12_000) {
						taken++;
						pictures.push({ file: '', page, width: picture.width, height: picture.height, bytes });
					}
				}
				if (!taken) {
					failed.push(`${page}: no large pictures (it may block visitors without a history, or load them later)`);
				}
			} catch (err) {
				failed.push(`${page}: ${err instanceof Error ? err.message : err}`);
			}
		}));
		await fs.mkdir(folder, { recursive: true });
		const kept = pictures.slice(0, limit);
		const items: { label: string; bytes?: Buffer }[] = [];
		for (const [i, picture] of kept.entries()) {
			picture.file = join(folder, `ref-${i + 1}${kindOf(picture.bytes)}`);
			await fs.writeFile(picture.file, picture.bytes);
			items.push({ label: `${i + 1}  ${new URL(picture.page).hostname.replace(/^www\./, '')}`, bytes: picture.bytes });
		}
		if (kept.length) {
			await fs.writeFile(join(folder, 'SOURCES.txt'), `For study only: these pictures belong to their owners.\n${kept.map(picture => `${basename(picture.file)}  ${picture.page}`).join('\n')}\n`);
		}
		return { pictures: kept.map(({ file, page, width, height }) => ({ file, page, width, height })), failed, sheet: kept.length ? await this.sheet(items) : undefined };
	}

	/** A page as a sharp picture, with where its parts are: what a demo zooms into. */
	async capture(request: IVoltMotionCaptureRequest): Promise<IVoltMotionCapture> {
		const scale = Math.min(4, Math.max(1, request.scale ?? 2));
		return this.page(request.url, request.width ?? 1440, request.height ?? 900, scale, async (win, run) => {
			const parts = await run<IVoltMotionCapture['parts']>(`(() => {
				const wanted = ${JSON.stringify(request.parts ?? [])}, found = [];
				const box = item => { const r = item.getBoundingClientRect(); return { x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY), width: Math.round(r.width), height: Math.round(r.height) }; };
				const items = wanted.length ? wanted.flatMap(selector => { try { return [...document.querySelectorAll(selector)].slice(0, 6).map(item => [selector, item]); } catch { return []; } })
					: [...document.querySelectorAll('h1, h2, button, a, input, nav, [role=button], [role=tab], img, table, form')].map(item => [undefined, item]);
				for (const [selector, item] of items) {
					const at = box(item), text = (item.innerText || item.getAttribute('aria-label') || item.getAttribute('alt') || item.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
					if (at.width > 8 && at.height > 8 && at.y < ${request.fullPage ? 20000 : request.height ?? 900} && (selector || text)) { found.push({ name: selector ?? item.tagName.toLowerCase(), text, ...at }); }
				}
				return found.slice(0, 60);
			})()`);
			const height = request.fullPage ? Math.min(6000, await run<number>('document.documentElement.scrollHeight')) : request.height ?? 900;
			const width = request.width ?? 1440;
			const shot = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!request.fullPage, clip: { x: 0, y: 0, width, height, scale: 1 } }) as { data: string };
			const bytes = Buffer.from(shot.data, 'base64');
			await fs.mkdir(dirname(request.out), { recursive: true });
			await fs.writeFile(request.out, bytes);
			const small = await this.sheet([{ label: '', bytes }], 1200);
			return { path: request.out, width, height, scale, parts, picture: small };
		}, request.dark);
	}

	private async picturesOn(url: string): Promise<{ url: string; width: number; height: number }[]> {
		return this.page(url, 1440, 1400, 1, async (_win, run) => {
			// Pictures further down load as they come into view.
			await run('(async () => { for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 6000); y += 900) { scrollTo(0, y); await new Promise(r => setTimeout(r, 160)); } })()');
			return run(`(() => {
				const list = [...document.images].map(i => { const best = (i.srcset || '').split(',').map(part => part.trim().split(/\\s+/)).filter(part => part[0]).map(([u, w]) => [u, parseFloat(w) || 0]).sort((a, b) => b[1] - a[1])[0]; const r = i.naturalWidth / (i.naturalHeight || 1); return { url: new URL(best && best[1] > i.naturalWidth ? best[0] : i.currentSrc || i.src, location.href).href, width: i.naturalWidth, height: i.naturalHeight, ratio: r }; });
				const card = document.querySelector('meta[property="og:image"]')?.content;
				if (card) { list.unshift({ url: new URL(card, location.href).href, width: 1200, height: 800, ratio: 1.5 }); }
				return list.filter(i => i.width >= 380 && i.height >= 280 && i.ratio > .4 && i.ratio < 2.6 && /^https?:/.test(i.url) && !/logo|sprite|icon|avatar|badge/i.test(i.url)).sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 14).map(({ url, width, height }) => ({ url, width, height }));
			})()`);
		});
	}

	private async page<T>(url: string, width: number, height: number, scale: number, work: (win: BrowserWindow, run: <R>(expression: string) => Promise<R>) => Promise<T>, dark?: boolean): Promise<T> {
		if (!/^(?:https?|file):/i.test(url)) {
			throw new Error(`${url} is not an address: it starts with http://, https:// or file://.`);
		}
		const win = new BrowserWindow({ width, height, show: false, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'volt-motion-look' } });
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
			win.webContents.setAudioMuted(true);
			// Shops turn away a browser that calls itself Electron.
			win.webContents.setUserAgent(win.webContents.getUserAgent().replace(/ (?:Electron|VOLT|Code[^/ ]*|code-oss-dev|rig)\/\S+/gi, ''));
			await win.loadURL('about:blank');
			const cdp = win.webContents.debugger;
			cdp.attach('1.3');
			await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: width < 600 });
			if (dark !== undefined) {
				await cdp.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
			}
			const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`did not load in ${PAGE_MS / 1000}s`)), PAGE_MS); });
			late.catch(() => undefined);
			// Shops and magazines go on loading advertisements for a minute: what is there by then is enough.
			const enough = new Promise<void>(resolve => { win.webContents.once('dom-ready', () => setTimeout(resolve, READY_MS)); });
			await Promise.race([win.loadURL(url).catch(err => { if (!/ERR_ABORTED/.test(String(err))) { throw err; } }), enough, late]);
			const run = async <R>(expression: string): Promise<R> => {
				const answer = await Promise.race([cdp.sendCommand('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }), late]) as { result: { value: R }; exceptionDetails?: { text: string } };
				if (answer.exceptionDetails) {
					throw new Error(answer.exceptionDetails.text);
				}
				return answer.result.value;
			};
			await run('Promise.race([document.fonts.ready.then(() => new Promise(r => setTimeout(r, 900))), new Promise(r => setTimeout(r, 5000))])');
			return await work(win, run);
		} finally {
			clearTimeout(timer);
			closeDrivenWindow(win);
		}
	}

	/** Pictures side by side with their names, as one JPEG (base64). */
	private async sheet(items: readonly { readonly label: string; readonly bytes?: Buffer }[], cell = 380): Promise<string> {
		const columns = items.length === 1 ? 1 : Math.min(4, Math.ceil(Math.sqrt(items.length * 1.3))), escape = (text: string) => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
		const file = join(tmpdir(), `volt-motion-sheet-${generateUuid()}.html`);
		await fs.writeFile(file, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:8px;background:#1b1b1b;display:grid;gap:8px;grid-template-columns:repeat(${columns},${cell}px);width:max-content;font:600 14px ui-monospace,monospace;color:#fff}figure{margin:0;position:relative;background:#262626;height:${items.length === 1 ? 'auto' : `${Math.round(cell * 0.8)}px`}}img{width:100%;height:100%;object-fit:contain;display:block}figcaption{position:absolute;left:0;top:0;padding:4px 8px;background:#000b}</style>${items.map(({ label, bytes }) => `<figure>${bytes ? `<img src="data:image/${kindOf(bytes).slice(1).replace('jpg', 'jpeg')};base64,${bytes.toString('base64')}">` : ''}${label ? `<figcaption>${escape(label)}</figcaption>` : ''}</figure>`).join('')}`);
		try {
			return await this.page(`file://${file}`, columns * (cell + 8) + 8, 600, 1, async (win, run) => {
				await run('Promise.all([...document.images].map(i => i.decode().catch(() => 0)))');
				const height = await run<number>('Math.ceil(document.body.getBoundingClientRect().height)');
				const shot = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: 86, captureBeyondViewport: true, clip: { x: 0, y: 0, width: columns * (cell + 8) + 8, height, scale: 1 } }) as { data: string };
				return shot.data;
			});
		} finally {
			await fs.rm(file, { force: true });
		}
	}

	private async json<T>(url: string): Promise<T> {
		const response = await fetch(url, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(30_000) });
		if (!response.ok) {
			throw new Error(`The asset library answered ${response.status} for ${url}.`);
		}
		return await response.json() as T;
	}

	private async bytes(url: string, from?: string): Promise<Buffer> {
		// Through Chromium for pages, as the page itself would ask; plain for the library.
		const response = from ? await session.fromPartition('volt-motion-look').fetch(url, { headers: { referer: `${new URL(from).origin}/` }, signal: AbortSignal.timeout(30_000) }) : await fetch(url, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(180_000) });
		if (!response.ok) {
			throw new Error(`${response.status} for ${url}`);
		}
		if (Number(response.headers.get('content-length')) > MAX_FILE_BYTES) {
			throw new Error(`${url} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
		}
		return Buffer.from(await response.arrayBuffer());
	}
}

/** The extension that fits what the bytes are; addresses often say nothing or lie. */
function kindOf(bytes: Buffer): string {
	const head = bytes.subarray(0, 12).toString('latin1');
	return head.startsWith('\x89PNG') ? '.png' : head.startsWith('RIFF') ? '.webp' : head.startsWith('GIF8') ? '.gif' : head.slice(4, 12).startsWith('ftypavif') ? '.avif' : extname('a.jpg');
}
