/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow, Debugger } from 'electron';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../base/common/path.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import { IVoltExportPage, IVoltImageRequest, IVoltPdfRequest, VOLT_EXPORT_MAX_PAGES, VOLT_EXPORT_MAX_SIDE, IVoltPageCapture, IVoltPageCaptureRequest, IVoltPageEvaluation, IVoltPageOpened, IVoltPageOpenRequest, IVoltPageState, IVoltVisualConsoleMessage, IVoltVisualPreview, IVoltVisualPreviewRequest, IVoltVisualPreviewService, VOLT_VISUAL_MAX_CAPTURE, VOLT_VISUAL_MAX_WIDTH, VOLT_VISUAL_MIN_WIDTH, VoltPageInput, VoltPageScheme } from '../common/voltVisualPreview.js';
import { consoleMessageOf, ICdpConsoleParams } from './cdpConsole.js';
import { VoltHeadlessPages } from './voltHeadlessPages.js';

const LOAD_TIMEOUT_MS = 15_000;
/** A page that never settles (an endless loop, a hung script) fails the call instead of holding the agent. */
const RUN_TIMEOUT_MS = 45_000;
const STEP_TIMEOUT_MS = 3_000;
/** Pages animate in; give them a moment before measuring and capturing. */
const SETTLE_MS = 350;
const MAX_MESSAGES = 60;
/** A long document with web fonts and images: more room than one preview. */
const EXPORT_TIMEOUT_MS = 90_000;
const EXPORT_SETTLE_MS = 500;

function clampWidth(width: number): number {
	return Math.round(Math.min(VOLT_VISUAL_MAX_WIDTH, Math.max(VOLT_VISUAL_MIN_WIDTH, Number.isFinite(width) ? width : 728)));
}

/**
 * One offscreen window per request, driven over the DevTools protocol: exact viewport sizes,
 * a full-page PNG, and the page's console with stack traces. Requests run one at a time.
 */
export class VoltVisualPreviewMainService implements IVoltVisualPreviewService {

	declare readonly _serviceBrand: undefined;

	private queue: Promise<unknown> = Promise.resolve();
	private readonly pages: VoltHeadlessPages;

	constructor(@ILogService private readonly logService: ILogService) {
		this.pages = new VoltHeadlessPages(logService);
	}

	capture(request: IVoltVisualPreviewRequest): Promise<IVoltVisualPreview> {
		return this.enqueue(() => this.run(request));
	}

	printPdf(request: IVoltPdfRequest): Promise<VSBuffer> {
		return this.enqueue(() => this.exportPages(request.pages, request.title, 'pdf', undefined, request.flow));
	}

	renderImage(request: IVoltImageRequest): Promise<VSBuffer> {
		return this.enqueue(() => this.exportPages([request], undefined, 'png', request.scale));
	}

	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		this.queue = run.catch(() => undefined);
		return run;
	}

	//#region Headless pages (see VoltHeadlessPages)

	openPage(request: IVoltPageOpenRequest): Promise<IVoltPageOpened> {
		return this.pages.open(request);
	}

	evaluatePage<T>(id: string, expression: string, timeoutMs?: number): Promise<IVoltPageEvaluation<T>> {
		return this.pages.evaluate<T>(id, expression, timeoutMs);
	}

	inputPage(id: string, input: readonly VoltPageInput[]): Promise<void> {
		return this.pages.input(id, input);
	}

	insertPageText(id: string, text: string): Promise<boolean> {
		return this.pages.insertText(id, text);
	}

	navigatePage(id: string, target: string, timeoutMs?: number): Promise<IVoltPageState> {
		return this.pages.navigate(id, target, timeoutMs);
	}

	waitForPage(id: string, timeoutMs: number): Promise<IVoltPageState> {
		return this.pages.waitFor(id, timeoutMs);
	}

	setPageScheme(id: string, scheme: VoltPageScheme | undefined): Promise<void> {
		return this.pages.setScheme(id, scheme);
	}

	capturePage(id: string, request?: IVoltPageCaptureRequest): Promise<IVoltPageCapture> {
		return this.pages.capture(id, request);
	}

	takePageConsole(id: string): Promise<IVoltVisualConsoleMessage[]> {
		return this.pages.takeConsole(id);
	}

	async closePage(id: string): Promise<void> {
		this.pages.close(id);
	}

	//#endregion

	private async run(request: IVoltVisualPreviewRequest): Promise<IVoltVisualPreview> {
		const width = clampWidth(request.width);
		const dir = join(tmpdir(), `volt-visual-${generateUuid()}`);
		const file = join(dir, 'page.html');
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(file, request.html, 'utf8');
		const win = new BrowserWindow({
			width,
			height: 800,
			show: false,
			webPreferences: {
				javascript: true,
				offscreen: true,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				backgroundThrottling: false,
				spellcheck: false,
				partition: 'volt-visual-preview',
			},
		});
		const messages: IVoltVisualConsoleMessage[] = [];
		const push = (level: IVoltVisualConsoleMessage['level'], text: string) => {
			if (messages.length < MAX_MESSAGES) {
				messages.push({ level, text: text.slice(0, 2000) });
			}
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const contents = win.webContents;
			contents.setWindowOpenHandler(() => ({ action: 'deny' }));
			// The protocol only answers once the window has a renderer: start one on a blank page first.
			await win.loadURL('about:blank');
			contents.on('will-navigate', event => event.preventDefault());
			const cdp = contents.debugger;
			cdp.attach('1.3');
			cdp.on('message', (_event, method: string, params: ICdpConsoleParams) => {
				const message = consoleMessageOf(method, params);
				if (message) {
					push(message.level, message.text);
				}
			});
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`The page did not finish rendering in ${RUN_TIMEOUT_MS / 1000}s. Check for endless loops or scripts that never finish.`)), RUN_TIMEOUT_MS);
			});
			const started = Date.now();
			const laps: string[] = [];
			const step = async <T,>(label: string, work: Promise<T>): Promise<T> => {
				const at = Date.now();
				const result = await Promise.race([work, timeout]);
				laps.push(`${label} ${Date.now() - at}ms`);
				return result;
			};
			const report = () => this.logService.info(`[volt] visual preview ${width}px in ${Date.now() - started}ms: ${laps.join(', ')}`);
			await step('enable', cdp.sendCommand('Runtime.enable'));
			await step('log', cdp.sendCommand('Log.enable'));
			await step('viewport', cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }));
			if (request.background) {
				// Without it a transparent page is captured on white: a dark-theme page then looks washed out.
				await step('background', cdp.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { ...request.background, a: 1 } }));
			}
			await step('load', Promise.race([
				win.loadFile(file),
				new Promise((_, reject) => setTimeout(() => reject(new Error('The page took more than 15s to load.')), LOAD_TIMEOUT_MS)),
			]));
			await step('settle', this.settle(cdp, SETTLE_MS));
			const contentHeight = await step('measure', this.measure(cdp));
			const heights: [number, number][] = [];
			for (const measureWidth of request.measureWidths ?? []) {
				const at = clampWidth(measureWidth);
				await step(`viewport ${at}`, cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: at, height: 800, deviceScaleFactor: 1, mobile: false }));
				await step(`settle ${at}`, this.settle(cdp, 60));
				heights.push([at, await step(`measure ${at}`, this.measure(cdp))]);
			}
			if (request.measureOnly) {
				report();
				return { width, contentHeight, capturedHeight: 0, heights, console: messages };
			}
			const capturedHeight = Math.max(1, Math.min(contentHeight, VOLT_VISUAL_MAX_CAPTURE));
			await step('resize', cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: capturedHeight, deviceScaleFactor: 1, mobile: false }));
			await step('settle', this.settle(cdp, 80));
			const shot = await step('capture', cdp.sendCommand('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: capturedHeight, scale: 1 } })) as { data: string };
			report();
			return { png: shot.data, width, contentHeight, capturedHeight, heights, console: messages };
		} catch (err) {
			this.logService.warn('[volt] visual preview failed', err);
			throw err;
		} finally {
			clearTimeout(timer);
			win.destroy();
			fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	//#region Export

	/**
	 * Every page in its own same-origin iframe of exactly its size, stacked in one document whose
	 * named CSS pages carry each size: Chromium then prints one PDF page per frame (mixed sizes
	 * included), and a frame's styles never leak into the next one. PNG: the single page, clipped.
	 */
	private async exportPages(pages: readonly IVoltExportPage[], title: string | undefined, format: 'pdf' | 'png', scale = 2, flow = false): Promise<VSBuffer> {
		if (!pages.length) {
			throw new Error('Nothing to export.');
		}
		if (pages.length > VOLT_EXPORT_MAX_PAGES) {
			throw new Error(`That is ${pages.length} pages; an export holds up to ${VOLT_EXPORT_MAX_PAGES}.`);
		}
		const side = (value: number) => Math.round(Math.min(VOLT_EXPORT_MAX_SIDE, Math.max(16, Number.isFinite(value) ? value : 800)));
		const sized = pages.map(page => ({ html: page.html, width: side(page.width), height: side(page.height) }));
		const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const named = sized.map((page, index) => `@page p${index}{size:${page.width}px ${page.height}px;margin:0}.p${index}{page:p${index};width:${page.width}px;height:${page.height}px}`).join('');
		const sheets = sized.map((page, index) => `<div class="sheet p${index}"><iframe srcdoc="${escape(page.html)}" width="${page.width}" height="${page.height}" scrolling="no"></iframe></div>`).join('');
		const shell = flow ? sized[0].html : `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title ?? 'Export')}</title><style>${named}html,body{margin:0;padding:0;background:transparent}.sheet{position:relative;overflow:hidden;break-after:page;break-inside:avoid}.sheet:last-child{break-after:auto}iframe{display:block;border:0;margin:0;padding:0}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>${sheets}</body></html>`;
		const width = Math.max(...sized.map(page => page.width));
		const dir = join(tmpdir(), `volt-export-${generateUuid()}`);
		const file = join(dir, 'export.html');
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(file, shell, 'utf8');
		const win = new BrowserWindow({
			width,
			height: sized[0].height,
			show: false,
			webPreferences: {
				javascript: true,
				offscreen: true,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				backgroundThrottling: false,
				spellcheck: false,
				partition: 'volt-visual-preview',
			},
		});
		let timer: ReturnType<typeof setTimeout> | undefined;
		const started = Date.now();
		try {
			const contents = win.webContents;
			contents.setWindowOpenHandler(() => ({ action: 'deny' }));
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`The pages did not finish rendering in ${EXPORT_TIMEOUT_MS / 1000}s.`)), EXPORT_TIMEOUT_MS);
			});
			await win.loadURL('about:blank');
			contents.on('will-navigate', event => event.preventDefault());
			const cdp = contents.debugger;
			cdp.attach('1.3');
			await Promise.race([cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: sized[0].height, deviceScaleFactor: format === 'png' ? Math.min(3, Math.max(0.5, scale)) : 1, mobile: false }), timeout]);
			await Promise.race([win.loadFile(file), timeout]);
			// Each frame loaded, its fonts ready and a moment for entry animations and chart scripts.
			await Promise.race([cdp.sendCommand('Runtime.evaluate', {
				expression: `Promise.all([...document.querySelectorAll('iframe')].map(f => new Promise(resolve => { const done = () => { const d = f.contentDocument; Promise.race([(d && d.fonts ? d.fonts.ready : Promise.resolve()), new Promise(r => setTimeout(r, ${STEP_TIMEOUT_MS * 2}))]).then(resolve); }; const d = f.contentDocument; if (d && d.readyState === 'complete' && d.body && d.body.childNodes.length) { done(); } else { f.addEventListener('load', done, { once: true }); setTimeout(done, ${STEP_TIMEOUT_MS * 3}); } }))).then(() => new Promise(r => setTimeout(r, ${EXPORT_SETTLE_MS})))`,
				awaitPromise: true,
			}).catch(() => undefined), timeout]);
			if (format === 'png') {
				const page = sized[0];
				const shot = await Promise.race([cdp.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: page.width, height: page.height, scale: 1 } }), timeout]) as { data: string };
				this.logService.info(`[volt] exported a ${page.width}x${page.height} PNG in ${Date.now() - started}ms`);
				return VSBuffer.wrap(Buffer.from(shot.data, 'base64'));
			}
			cdp.detach();
			// Without an explicit pageSize Electron prints on Letter and ignores the CSS page sizes; with one (the
			// first page's, in inches) each sheet's named @page size wins, mixed sizes included.
			const pageSize = { width: sized[0].width / 96, height: sized[0].height / 96 };
			const pdf = await Promise.race([contents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageSize, ...(flow ? {} : { margins: { top: 0, bottom: 0, left: 0, right: 0 } }), generateDocumentOutline: false }), timeout]);
			this.logService.info(`[volt] exported a ${sized.length}-page PDF (${Math.round(pdf.length / 1024)} KB) in ${Date.now() - started}ms`);
			return VSBuffer.wrap(pdf);
		} catch (err) {
			this.logService.warn('[volt] export failed', err);
			throw err;
		} finally {
			clearTimeout(timer);
			win.destroy();
			fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	//#endregion

	private async settle(cdp: Debugger, ms: number): Promise<void> {
		await cdp.sendCommand('Runtime.evaluate', {
			// Fonts, then time for the page's own entry animations. Timers only: an offscreen window
			// whose app window is hidden can stop producing frames, and a requestAnimationFrame wait
			// then stalls until the cap (measuring and capturing force their own layout and frame).
			expression: `Promise.race([(document.fonts ? document.fonts.ready : Promise.resolve()).then(() => new Promise(resolve => setTimeout(resolve, ${ms}))), new Promise(resolve => setTimeout(resolve, ${STEP_TIMEOUT_MS}))])`,
			awaitPromise: true,
		}).catch(() => undefined);
	}

	/** The height the page needs: its scroll height when taller than the viewport, else its own box. */
	private async measure(cdp: Debugger): Promise<number> {
		const result = await cdp.sendCommand('Runtime.evaluate', {
			expression: '(() => { const r = document.documentElement; const b = document.body; const box = Math.max(r.getBoundingClientRect().height, b ? b.getBoundingClientRect().bottom + parseFloat(getComputedStyle(b).marginBottom || "0") : 0); return Math.ceil(r.scrollHeight > r.clientHeight ? r.scrollHeight : box); })()',
			returnByValue: true,
		}) as { result?: { value?: number } };
		const value = result.result?.value;
		return typeof value === 'number' && Number.isFinite(value) ? Math.max(1, value) : 1;
	}
}
