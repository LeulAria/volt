/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Prints a report page to PDF with the checkout's Chromium: node e2e/report-pdf.mjs report.html report.pdf

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('usage: node report-pdf.mjs <report.html> <report.pdf>');
	process.exit(2);
}
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(pathToFileURL(resolve(input)).href, { waitUntil: 'load' });
await page.pdf({
	path: resolve(output),
	format: 'A4',
	printBackground: true,
	preferCSSPageSize: true,
	displayHeaderFooter: true,
	headerTemplate: '<div style="font:7px -apple-system,Helvetica,Arial;color:#77777d;width:100%;padding:0 15mm;display:flex;justify-content:space-between"><span>Volt Web: peer-to-peer remote connectivity</span><span>Engineering and test report · 31 December 2026</span></div>',
	footerTemplate: '<div style="font:7px -apple-system,Helvetica,Arial;color:#77777d;width:100%;padding:0 15mm;display:flex;justify-content:space-between"><span>apps/volt-web · docs/reports/2026-12-31-volt-web-p2p</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
});
const pages = await page.evaluate(() => document.querySelectorAll('section').length);
await browser.close();
console.log(`PDF_WRITTEN ${output} (${pages} sections)`);
