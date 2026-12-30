/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as marked from '../../../../../base/common/marked/marked.js';
import { escape } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';

const STYLE = `
@page { size: A4; margin: 20mm 19mm; }
* { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: #1c1c1c; background: #fff; font: 11pt/1.55 -apple-system, "Segoe UI", system-ui, "Helvetica Neue", Arial, sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.5em 0 .5em; font-weight: 650; break-after: avoid; }
h1 { font-size: 21pt; margin-top: 0; } h2 { font-size: 15pt; } h3 { font-size: 12.5pt; } h4, h5, h6 { font-size: 11pt; }
p, ul, ol, table, pre, blockquote { margin: 0 0 .85em; }
ul, ol { padding-left: 1.6em; } li { margin: .2em 0; }
a { color: #1a5fb4; text-decoration: none; }
code { font: 9.5pt/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace; background: #f3f3f3; border-radius: 3px; padding: .1em .3em; }
pre { background: #f6f6f6; border: 1px solid #e4e4e4; border-radius: 6px; padding: 10px 12px; white-space: pre-wrap; break-inside: avoid; }
pre code { background: none; padding: 0; }
blockquote { padding-left: 14px; border-left: 3px solid #d6d6d6; color: #555; }
table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #d9d9d9; padding: 5px 9px; text-align: left; vertical-align: top; }
th { background: #f5f5f5; font-weight: 600; } tr, img { break-inside: avoid; }
img { max-width: 100%; } hr { border: 0; border-top: 1px solid #ddd; margin: 1.6em 0; }
`;

/**
 * A Markdown document as the page it is printed from: black on white whatever the theme. Its own HTML
 * cannot run anything or load from the network; pictures beside the file do show.
 */
export function markdownPrintPage(text: string, title: string, folder: URI): string {
	const body = marked.parse(text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?\n/, ''), { async: false, gfm: true });
	return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: file:; font-src data:"><base href="${escape(folder.toString(true))}/"><title>${escape(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}
