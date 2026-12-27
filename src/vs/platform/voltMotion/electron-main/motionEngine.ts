/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { BrowserWindow, nativeImage } from 'electron';
import { createWriteStream, promises as fs } from 'fs';
import { IncomingMessage } from 'http';
import { tmpdir } from 'os';
import * as streams from 'stream';
import { generateUuid } from '../../../base/common/uuid.js';
import { basename, dirname, join } from '../../../base/common/path.js';
import { IVoltMotionAbout, IVoltMotionNote, IVoltMotionPage, IVoltMotionPaper, IVoltMotionProgress, IVoltMotionResult, paperOf, VoltMotionJob, VOLT_MOTION_MAX_PICTURE, VOLT_MOTION_MAX_SIDE } from '../common/voltMotion.js';
import { MotionServer } from '../node/motionServer.js';

/** A page has this long to declare its film: models and textures may be built first. */
const READY_MS = 90_000;
/** A render that makes no progress for this long is stuck, however long the film is. */
const STALLED_MS = 120_000;
const FFMPEG_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/snap/bin'];

interface IRunning {
	cancelled: boolean;
	window?: BrowserWindow;
}

/** Runs films in hidden windows, one at a time: they share the GPU with the app the user is working in. */
export class MotionEngine {

	private readonly server: MotionServer;
	private readonly running = new Map<string, IRunning>();
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly progress: (progress: IVoltMotionProgress) => void,
		private readonly log: (text: string) => void,
		note: (note: IVoltMotionNote) => void = () => undefined,
		/** Where the films' addresses are kept between sessions. */
		memory?: string,
		playing: (playing: boolean) => void = () => undefined,
	) {
		this.server = new MotionServer(memory);
		this.server.onNote = note;
		this.server.onPlaying = playing;
		void this.server.resume().catch(() => undefined);
	}

	address(page: IVoltMotionPage): Promise<string> {
		return this.server.address(page.file, page.kit);
	}

	setTheme(variables: Readonly<Record<string, string>>): void {
		this.server.setTheme(variables);
	}

	run(id: string, page: IVoltMotionPage, job: VoltMotionJob): Promise<IVoltMotionResult> {
		const running: IRunning = { cancelled: false };
		this.running.set(id, running);
		if (this.running.size > 1) {
			this.progress({ id, done: 0, total: 0, seconds: 0, what: 'waiting' });
		}
		const work = this.queue.then(() => this.render(id, running, page, job));
		this.queue = work.catch(() => undefined);
		return work.finally(() => this.running.delete(id));
	}

	cancel(id: string): void {
		const running = this.running.get(id);
		if (running) {
			running.cancelled = true;
			if (running.window) {
				closeDrivenWindow(running.window);
			}
		}
	}

	dispose(): void {
		for (const id of [...this.running.keys()]) {
			this.cancel(id);
		}
		this.server.dispose();
	}

	private async render(id: string, running: IRunning, page: IVoltMotionPage, job: VoltMotionJob): Promise<IVoltMotionResult> {
		if (running.cancelled) {
			throw new Error('Cancelled.');
		}
		const started = Date.now();
		this.progress({ id, done: 0, total: 0, seconds: 0 });
		const width = side(page.width ?? 1920), height = side(page.height ?? 1080);
		const live = job.kind === 'play';
		const address = await this.address(page);
		const win = running.window = new BrowserWindow({
			width, height, show: false, useContentSize: true, enableLargerThanScreen: true,
			webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, partition: 'volt-motion' },
		});
		const contents = win.webContents;
		contents.setFrameRate(60);
		contents.setWindowOpenHandler(() => ({ action: 'deny' }));
		contents.setAudioMuted(true);
		const said: string[] = [];
		const token = generateUuid();
		const folder = join(tmpdir(), `volt-motion-${token}`);
		let timer: ReturnType<typeof setInterval> | undefined;
		try {
			await win.loadURL('about:blank');
			const origin = new URL(address).origin;
			contents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) { event.preventDefault(); } });
			const cdp = contents.debugger;
			cdp.attach('1.3');
			cdp.on('message', (_event, method: string, params: { type?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text?: string; exception?: { description?: string } }; entry?: { level?: string; text?: string; url?: string } }) => {
				const text = method === 'Log.entryAdded' ? (params.entry?.level === 'error' && !/\/favicon\.ico$|\/~cache\//.test(params.entry.url ?? '') ? `error: ${params.entry.text} ${(params.entry.url ?? '').replace(/^https?:\/\/[^/]+/, '')}` : undefined)
					: method === 'Runtime.exceptionThrown' ? `error: ${params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? ''}`
						: method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'log'].includes(params.type ?? '') ? `${params.type}: ${(params.args ?? []).map(arg => String(arg.value ?? arg.description ?? '')).join(' ')}` : undefined;
				if (text && said.length < 30 && !said.includes(text)) {
					said.push(text.slice(0, 700));
				}
			});
			await cdp.sendCommand('Runtime.enable');
			await cdp.sendCommand('Log.enable');
			await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

			/** Runs `expression` in the page; fails when it throws, or when the render stops moving. */
			const evaluate = async <T>(expression: string, limit = STALLED_MS): Promise<T> => {
				let moved = Date.now(), last = -1, alive: number | undefined, poll: ReturnType<typeof setInterval> | undefined;
				const stuck = new Promise<never>((_, reject) => {
					poll = setInterval(async () => {
						if (win.isDestroyed()) {
							return reject(new Error(running.cancelled ? 'Cancelled.' : 'The page closed while it was being rendered.'));
						}
						if (Date.now() - moved > limit) {
							return reject(new Error(`The page has done nothing for ${limit / 1000}s: look for an endless loop, or an await that never ends.`));
						}
						const now = await cdp.sendCommand('Runtime.evaluate', { expression: 'window.__volt?.progress ? { ...window.__volt.progress, alive: window.__volt.alive } : { done: 0, total: 0, alive: window.__volt?.alive, tracing: window.__volt?.tracing }', returnByValue: true }).then(result => result.result?.value as { done: number; total: number; seconds?: number; alive?: number; tracing?: { done: number; total: number } } | undefined, () => undefined);
						if (now?.tracing && !now.total) {
							this.progress({ id, done: now.tracing.done, total: now.tracing.total, seconds: 0, what: 'samples' });
						}
						if (now && now.alive !== alive) {
							// Inside one slow frame: it is being traced.
							alive = now.alive;
							moved = Date.now();
						}
						if (now?.total && now.done !== last) {
							last = now.done;
							moved = Date.now();
							this.progress({ id, done: now.done, total: now.total, seconds: now.seconds ?? 0 });
						}
					}, 400);
				});
				stuck.catch(() => undefined);
				try {
					const result = await Promise.race([cdp.sendCommand('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), stuck]) as { result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } };
					if (result.exceptionDetails) {
						throw new Error((result.exceptionDetails.exception?.description ?? result.exceptionDetails.text).slice(0, 1200));
					}
					return result.result.value;
				} finally {
					clearInterval(poll);
				}
			};

			// A deck is a film only while it is drawn; played live it is the presentation itself.
			const source = await fs.readFile(page.file, 'utf8');
			const declares = /\bfilm\s*\(/.test(source) || (!live && /\bdeck\s*\(/.test(source));
			await win.loadURL(`${address}?volt=${live ? 'play&bare=1' : 'render'}${declares ? '&film=1' : ''}${job.kind === 'sheet' || job.kind === 'check' ? '&quick=1' : ''}`);
			await evaluate(`import('/~volt/kit/render.js').then(module => { window.__render = module; window.__volt.job = ${JSON.stringify(token)}; })`, READY_MS);
			const about = await evaluate<IVoltMotionAbout>(`window.__render.describe(${JSON.stringify({ width, height, duration: page.duration, fps: page.fps })})`, READY_MS);
			if (about.errors.length && !about.film) {
				throw new Error(`The page has errors:\n${about.errors.filter(text => text.trim() !== 'Could not load').slice(0, 4).join('\n')}`.trim());
			}
			if (!about.film && !live && declares) {
				throw new Error('The page never called film({ ... }): check that its script runs to the end.');
			}
			// A set of cards is drawn as one wide picture; only a video has the encoder's limit.
			const most = job.kind === 'video' ? VOLT_MOTION_MAX_SIDE : VOLT_MOTION_MAX_PICTURE;
			if (Math.max(about.width, about.height) > most) {
				throw new Error(`The film is ${about.width}x${about.height}: ${most} is the most on a side.`);
			}
			if (about.width !== width || about.height !== height) {
				await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: Math.min(about.width, VOLT_MOTION_MAX_SIDE), height: Math.min(about.height, VOLT_MOTION_MAX_SIDE), deviceScaleFactor: 1, mobile: false });
			}

			const photo = async (scale = 1) => {
				const shot = await cdp.sendCommand('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, width: about.width, height: about.height, scale } }) as { data: string };
				return Buffer.from(shot.data, 'base64');
			};
			await fs.mkdir(folder, { recursive: true });
			const made = new Map<string, string>();
			this.server.addJob(token, {
				photo: async t => {
					await cdp.sendCommand('Runtime.evaluate', { expression: `window.__render.seek(${t})`, awaitPromise: true });
					return photo();
				},
				receive: async (name: string, body: IncomingMessage) => {
					if (!/^[a-z]+$/.test(name)) {
						throw new Error('No such file');
					}
					const file = join(folder, name);
					await streams.promises.pipeline(body, createWriteStream(file));
					made.set(name, file);
				},
			});
			const answer = (more: Partial<IVoltMotionResult>): IVoltMotionResult => ({ about, console: [...new Set([...about.errors.map(text => `error: ${text}`), ...said])].slice(0, 12), ms: Date.now() - started, ...more });
			const call = <T>(name: string, options: object) => evaluate<T>(`window.__render.${name}(${JSON.stringify({ about, ...options })})`);

			switch (job.kind) {
				case 'sheet': {
					const count = Math.max(1, Math.min(24, job.count ?? 9));
					// A deck's sheet is its slides, each whole.
					const spread = about.pages ? Array.from({ length: Math.min(24, about.pages) }, (_, i) => i + 0.5) : Array.from({ length: count }, (_, i) => about.duration * (i + 0.5) / count);
					const times = (job.times?.length ? job.times : spread).slice(0, 24).map(t => Math.max(0, Math.min(about.duration, t)));
					const data = await call<string>('sheet', { times, cell: job.cell ?? (times.length === 1 ? 1440 : 620), samples: about.direct ? job.samples ?? 4 : 1 });
					return answer({ times, pictures: [{ data, mime: times.length === 1 ? 'image/png' : 'image/jpeg' }] });
				}
				case 'check':
					return answer({ check: await call('check', { at: job.at, slices: job.slices, use: job.use }) });
				case 'image': {
					const scale = Math.max(0.25, Math.min(4, job.scale ?? 2, VOLT_MOTION_MAX_PICTURE / Math.max(about.width, about.height)));
					if (about.pages && job.at === undefined) {
						// A deck: every slide, as the pages of a PDF or as numbered pictures.
						const pdf = /\.pdf$/i.test(job.out), shots: string[] = [];
						for (let i = 0; i < about.pages; i++) {
							await evaluate(`window.__render.seek(${i + 0.5})`);
							const shot = join(folder, `slide${i}.${pdf ? 'jpg' : 'png'}`);
							const picture = await photo(scale);
							await fs.writeFile(shot, pdf ? nativeImage.createFromBuffer(picture).toJPEG(93) : picture);
							shots.push(shot);
							this.progress({ id, done: i + 1, total: about.pages, seconds: 0 });
						}
						const small = await call<string>('sheet', { times: Array.from({ length: Math.min(12, about.pages) }, (_, i) => i + 0.5), cell: 620 });
						const size = { width: Math.round(about.width * scale), height: Math.round(about.height * scale) };
						if (pdf) {
							// 96 slide pixels to the inch: 1920 x 1080 is the 20 x 11.25 in page presentation tools use.
							const paper = { name: `${about.width} x ${about.height} slide`, width: about.width / 96, height: about.height / 96 };
							const made = join(folder, 'pages.pdf');
							await printPages(shots, paper, made);
							return answer({ file: { path: job.out, ...size, bytes: await place(made, job.out), pages: about.pages, paper: paper.name }, pictures: [{ data: small, mime: 'image/jpeg' }] });
						}
						const slices: string[] = [];
						for (const [i, shot] of shots.entries()) {
							const out = job.out.replace(/\.png$/i, `-${String(i + 1).padStart(2, '0')}.png`);
							await place(shot, out);
							slices.push(out);
						}
						return answer({ file: { path: slices[0], ...size, bytes: (await fs.stat(slices[0])).size, slices }, pictures: [{ data: small, mime: 'image/jpeg' }] });
					}
					const at = job.at ?? 0;
					let size = await call<{ width: number; height: number } | undefined>('still', { t: at, scale });
					let file = made.get('image');
					if (!size || !file) {
						await evaluate(`window.__render.seek(${at})`);
						file = join(folder, 'image');
						await fs.writeFile(file, await photo(scale));
						size = { width: Math.round(about.width * scale), height: Math.round(about.height * scale) };
					}
					const small = await call<string>('sheet', { times: [at], cell: 1280 });
					const count = Math.max(1, Math.min(/\.pdf$/i.test(job.out) ? 24 : 10, Math.round(job.slices ?? 1)));
					if (/\.pdf$/i.test(job.out)) {
						// Pages to print: each slice is a page at its paper size, the picture at full sharpness.
						const picture = nativeImage.createFromBuffer(await fs.readFile(file)), wide = Math.floor(size.width / count);
						const pages: string[] = [];
						for (let i = 0; i < count; i++) {
							// JPEG at 93: a printed page of PNG is ten times the size for nothing an eye or a press sees.
							const cut = join(folder, `page${i}.jpg`);
							await fs.writeFile(cut, (count > 1 ? picture.crop({ x: i * wide, y: 0, width: wide, height: size.height }) : picture).toJPEG(93));
							pages.push(cut);
						}
						const paper = paperOf(about.width / count, about.height);
						const pdf = join(folder, 'pages.pdf');
						await printPages(pages, paper, pdf);
						return answer({ file: { path: job.out, width: wide, height: size.height, bytes: await place(pdf, job.out), pages: count, paper: paper.name }, pictures: [{ data: small, mime: 'image/png', at }] });
					}
					if (count > 1) {
						const picture = nativeImage.createFromBuffer(await fs.readFile(file)), wide = Math.floor(size.width / count), slices: string[] = [];
						for (let i = 0; i < count; i++) {
							const cut = join(folder, `slice${i}`), out = job.out.replace(/\.png$/i, `-${i + 1}.png`);
							await fs.writeFile(cut, picture.crop({ x: i * wide, y: 0, width: wide, height: size.height }).toPNG());
							await place(cut, out);
							slices.push(out);
						}
						return answer({ file: { path: slices[0], width: wide, height: size.height, bytes: (await fs.stat(slices[0])).size, slices }, pictures: [{ data: small, mime: 'image/png', at }] });
					}
					return answer({ file: { path: job.out, ...size, bytes: await place(file, job.out) }, pictures: [{ data: small, mime: 'image/png', at }] });
				}
				case 'video': {
					const { sound, ...rest } = await call<{ width: number; height: number; fps: number; frames: number; samples: number; loudness?: number; peak?: number; sound: 'inside' | 'beside' | 'none' }>('video', { ...job, samples: job.samples ?? (about.direct ? job.draft ? 1 : 8 : 1) });
					let picture = made.get('video');
					if (!picture) {
						throw new Error('No video came out of the page.');
					}
					let silent: string | undefined;
					const track = made.get('sound');
					if (sound === 'beside' && track) {
						const joined = join(folder, 'joined.mp4');
						const failed = await joinSound(picture, track, joined);
						if (failed) {
							silent = failed;
							await place(track, job.out.replace(/\.[^./\\]+$/, '') + '.wav');
						} else {
							picture = joined;
						}
					}
					const bytes = await place(picture, job.out);
					this.log(`[volt motion] ${basename(job.out)}: ${rest.frames} frames at ${rest.width}x${rest.height}, ${rest.samples} samples, ${Date.now() - started}ms`);
					return answer({ file: { path: job.out, bytes, ...rest, sound: silent ? 'beside' : sound === 'none' ? 'none' : 'inside', ...(silent ? { silent } : {}) } });
				}
				case 'play': {
					const pictures: { data: string; mime: 'image/png'; at: number }[] = [];
					timer = setInterval(async () => {
						const at = await cdp.sendCommand('Runtime.evaluate', { expression: 'window.__volt.wantShot', returnByValue: true }).then(result => result.result?.value as number | undefined, () => undefined);
						if (at === undefined || pictures.some(picture => picture.at === at)) {
							return;
						}
						pictures.push({ data: '', mime: 'image/png', at });
						const data = (await photo()).toString('base64');
						pictures[pictures.length - 1] = { data, mime: 'image/png', at };
						await cdp.sendCommand('Runtime.evaluate', { expression: '__volt.taken = (__volt.taken ?? 0) + 1; __volt.wantShot = undefined' });
					}, 30);
					const play = await call<{ frames: number; middle: number; slow: number; worst: number; errors: string[]; info?: unknown }>('play', { script: job.script ?? [], seconds: job.seconds });
					const { errors, ...speed } = play;
					said.unshift(...errors.map(text => `error: ${text}`));
					return answer({ play: speed, pictures: pictures.filter(picture => picture.data) });
				}
				default:
					throw new Error('There is no such kind of render.');
			}
		} catch (err) {
			if (running.cancelled) {
				throw new Error('Cancelled.');
			}
			const errors = said.filter(text => text.startsWith('error:') && !String(err).includes(text.slice(7, 80)));
			throw errors.length ? new Error(`${err instanceof Error ? err.message : err}\nThe page logged:\n${errors.slice(0, 4).join('\n')}`) : err;
		} finally {
			clearInterval(timer);
			this.server.removeJob(token);
			closeDrivenWindow(win);
			fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
		}
	}
}

/**
 * Closes a window the engine drove over CDP. Destroying it with the debugger still attached makes
 * Electron emit the debugger's `detach` (and pending `message`s) while the window is torn down,
 * where JavaScript may not run: the main process dies with "Invoke in
 * DisallowJavascriptExecutionScope". So: drop the listeners, detach, then destroy on a later tick.
 */
export function closeDrivenWindow(win: BrowserWindow): void {
	if (win.isDestroyed()) {
		return;
	}
	const cdp = win.webContents.debugger;
	cdp.removeAllListeners();
	try {
		if (cdp.isAttached()) {
			cdp.detach();
		}
	} catch {
		// Already detached.
	}
	setImmediate(() => {
		if (!win.isDestroyed()) {
			win.destroy();
		}
	});
}

function side(value: number): number {
	return Math.round(Math.min(VOLT_MOTION_MAX_SIDE, Math.max(64, Number.isFinite(value) ? value : 1080)));
}

/** Lays pictures out one to a page and prints them to a PDF. */
async function printPages(pictures: readonly string[], paper: IVoltMotionPaper, out: string): Promise<void> {
	const page = join(dirname(out), 'pages.html');
	await fs.writeFile(page, `<!doctype html><meta charset="utf-8"><style>@page { size: ${paper.width}in ${paper.height}in; margin: 0 } html, body { margin: 0 } img { display: block; width: ${paper.width}in; height: ${paper.height}in; break-after: page }</style>${pictures.map(picture => `<img src="${basename(picture)}">`).join('')}`);
	const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: 'volt-motion' } });
	try {
		await win.loadFile(page);
		await fs.writeFile(out, await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 }, pageSize: { width: paper.width, height: paper.height } }));
	} finally {
		win.destroy();
	}
}

/** Moves a finished file to where it was asked for, whole or not at all. */
async function place(file: string, out: string): Promise<number> {
	await fs.mkdir(dirname(out), { recursive: true });
	const beside = `${out}.${process.pid}.part`;
	try {
		await fs.copyFile(file, beside);
		await fs.rename(beside, out);
	} catch (err) {
		await fs.rm(beside, { force: true });
		throw err;
	}
	return (await fs.stat(out)).size;
}

/** Adds the sound to the picture without touching it. Returns why it could not. */
async function joinSound(picture: string, sound: string, out: string): Promise<string | undefined> {
	const path = [process.env['PATH'] ?? '', ...FFMPEG_FOLDERS].join(process.platform === 'win32' ? ';' : ':');
	return new Promise(resolve => {
		execFile('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-i', sound, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-shortest', out], { env: { ...process.env, PATH: path } }, (err, _out, stderr) => {
			resolve(!err ? undefined : (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'this machine has no ffmpeg to encode AAC sound with' : stderr.trim().slice(-300) || err.message);
		});
	});
}
