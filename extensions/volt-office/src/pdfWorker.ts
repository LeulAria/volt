/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';

let ready: Promise<void> | undefined;

/**
 * pdf.js reads files in a worker. A worker started here has no access to the extension's files (the page
 * reaches them through its service worker), so it gets its whole code from this page.
 */
export function pdfWorker(): Promise<void> {
	return ready ??= fetch(new URL('./pdf.worker.js', import.meta.url).href).then(response => response.blob()).then(code => {
		GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
	});
}
