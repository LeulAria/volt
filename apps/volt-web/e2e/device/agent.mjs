/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The external device of the end-to-end rig: a real Chromium, on a network of its own, that does
// what the host's test script asks. It has no published port (its network has no way in), so
// commands arrive as files in a shared folder: `cmd/<n>.json` in, `res/<n>.json` out.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const OUT = process.env.E2E_OUT ?? '/out';
const NAME = process.env.E2E_DEVICE ?? 'device';
const CMD = join(OUT, 'cmd', NAME);
const RES = join(OUT, 'res', NAME);
const SHOTS = join(OUT, 'shots');
const PROFILE = process.env.E2E_PROFILE ?? '/tmp/device-profile';
for (const dir of [CMD, RES, SHOTS]) {
	mkdirSync(dir, { recursive: true });
}

/** @type {import('playwright').BrowserContext | undefined} */
let context;
/** @type {import('playwright').Page | undefined} */
let page;
const consoleLines = [];

function sh(file, args, timeout = 15_000) {
	return new Promise(resolve => execFile(file, args, { timeout }, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout: stdout.toString(), stderr: stderr.toString() })));
}

const ops = {
	/** Starts the browser on the device's stored profile: its key and its paired computers persist across launches. */
	async launch({ fresh, viewport, mobile = true, args = [] }) {
		await context?.close().catch(() => undefined);
		if (fresh) {
			rmSync(PROFILE, { recursive: true, force: true });
		}
		context = await chromium.launchPersistentContext(PROFILE, {
			headless: true,
			// The rig's control plane has a certificate from the rig's own authority.
			ignoreHTTPSErrors: true,
			viewport: viewport ?? { width: 390, height: 844 },
			deviceScaleFactor: 2,
			isMobile: mobile,
			hasTouch: mobile,
			colorScheme: 'dark',
			args: ['--ignore-certificate-errors', ...args],
		});
		page = context.pages()[0] ?? await context.newPage();
		page.on('console', message => consoleLines.push(`[${message.type()}] ${message.text()}`.slice(0, 500)));
		page.on('pageerror', error => consoleLines.push(`[pageerror] ${error.message}`.slice(0, 500)));
		return { ok: true, version: context.browser()?.version() ?? (await page.evaluate(() => navigator.userAgent)) };
	},
	async resize({ width, height }) {
		await page.setViewportSize({ width, height });
		return {};
	},
	async goto({ url, waitUntil = 'load' }) {
		await page.goto(url, { waitUntil, timeout: 30_000 });
		return { url: page.url() };
	},
	async reload() {
		await page.reload({ waitUntil: 'load' });
		return { url: page.url() };
	},
	async fill({ selector, value }) {
		await page.locator(selector).fill(value, { timeout: 10_000 });
		return {};
	},
	async click({ selector }) {
		await page.locator(selector).first().click({ timeout: 10_000 });
		return {};
	},
	async press({ selector, key }) {
		await page.locator(selector).press(key, { timeout: 10_000 });
		return {};
	},
	async select({ selector, value }) {
		await page.locator(selector).selectOption(value, { timeout: 10_000 });
		return {};
	},
	/** Waits until `selector` exists (and, with `text`, contains it; with `state`, has `data-state`). */
	async waitFor({ selector, text, timeout = 20_000, gone }) {
		const started = Date.now();
		const locator = text !== undefined ? page.locator(selector, { hasText: text }) : page.locator(selector);
		await locator.first().waitFor({ state: gone ? 'detached' : 'visible', timeout });
		return { ms: Date.now() - started };
	},
	async text({ selector }) {
		return { text: await page.locator(selector).first().innerText({ timeout: 10_000 }) };
	},
	async count({ selector }) {
		return { count: await page.locator(selector).count() };
	},
	/** Runs an async function body in the page; `arg` is its argument. */
	async eval({ body, arg, timeout = 60_000 }) {
		const run = page.evaluate(({ source, value }) => new (Object.getPrototypeOf(async function () { }).constructor)('arg', source)(value), { source: body, value: arg });
		return { value: await Promise.race([run, new Promise((_, reject) => setTimeout(() => reject(new Error('eval timed out')), timeout))]) };
	},
	async screenshot({ name, fullPage = false }) {
		const file = join(SHOTS, `${name}.png`);
		await page.screenshot({ path: file, fullPage });
		return { file: `shots/${name}.png` };
	},
	/** What a phone's camera does with the QR code on the computer's screen: reads the picture, gets the link. */
	async scanQr({ file }) {
		const svg = readFileSync(join(OUT, file), 'utf8');
		const scanner = await context.newPage();
		try {
			await scanner.setContent(`<body style="margin:0;background:#fff"><img id="qr" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body>`);
			const pixels = await scanner.evaluate(async () => {
				const image = document.getElementById('qr');
				await image.decode();
				const canvas = document.createElement('canvas');
				canvas.width = image.naturalWidth;
				canvas.height = image.naturalHeight;
				const context2d = canvas.getContext('2d');
				context2d.drawImage(image, 0, 0);
				const data = context2d.getImageData(0, 0, canvas.width, canvas.height);
				return { width: data.width, height: data.height, data: Array.from(data.data) };
			});
			const { default: jsQR } = await import('jsqr');
			const decoded = jsQR(Uint8ClampedArray.from(pixels.data), pixels.width, pixels.height);
			if (!decoded?.data) {
				throw new Error('the QR code could not be read');
			}
			return { link: decoded.data, width: pixels.width, version: decoded.version };
		} finally {
			await scanner.close();
		}
	},
	/** A shell command in the device (its addresses, a route trace, taking its network down). */
	async sh({ file, args = [], timeout }) {
		return sh(file, args, timeout);
	},
	async console() {
		return { lines: consoleLines.splice(0) };
	},
	async cookies() {
		// Names and flags only: the values are the session.
		return { cookies: (await context.cookies()).map(({ name, domain, path, httpOnly, secure, sameSite }) => ({ name, domain, path, httpOnly, secure, sameSite })) };
	},
	async close() {
		await context?.close().catch(() => undefined);
		context = undefined;
		page = undefined;
		return {};
	},
};

writeFileSync(join(RES, 'ready.json'), JSON.stringify({ at: Date.now() }));
console.log(`[${NAME}] ready; waiting for commands in ${CMD}`);

for (;;) {
	const files = existsSync(CMD) ? readdirSync(CMD).filter(file => file.endsWith('.json')).sort((a, b) => Number(a.split('.')[0]) - Number(b.split('.')[0])) : [];
	if (!files.length) {
		await new Promise(resolve => setTimeout(resolve, 60));
		continue;
	}
	for (const file of files) {
		let command;
		let result;
		const started = Date.now();
		try {
			command = JSON.parse(readFileSync(join(CMD, file), 'utf8'));
			const op = ops[command.op];
			if (!op) {
				throw new Error(`unknown op ${command.op}`);
			}
			result = { ok: true, ...(await op(command)) };
		} catch (error) {
			result = { ok: false, error: error instanceof Error ? error.message.split('\n')[0] : String(error) };
		}
		rmSync(join(CMD, file), { force: true });
		const tmp = join(RES, `${file}.tmp`);
		writeFileSync(tmp, JSON.stringify({ ...result, ms: Date.now() - started }));
		renameSync(tmp, join(RES, file));
		if (command?.op === 'exit') {
			process.exit(0);
		}
	}
}
