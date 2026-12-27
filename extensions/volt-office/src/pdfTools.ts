/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { degrees, PDFArray, PDFDocument, PDFFont, PDFHexString, PDFName, PDFPage, PDFRef, PDFString, rgb, StandardFonts } from '@cantoo/pdf-lib';
import { getDocument, PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfWorker } from './pdfWorker';
import type { ToolResult } from './tools';

// Agents' PDF work. Places are in points from the page's top left corner; pages count from 1, as people say them.

export const PDF_HELP = `PDF steps for office_edit: { "do": <name>, "args": { ... } }. Pages count from 1; x, y, width and height are points (72 per inch) from the top left. office_read gives each page's size and text; { "tool": "picture", "input": { "page": 1 } } shows a page; { "tool": "find", "input": { "text": "..." } } gives the places of words.
highlight { text, page?, color?, note? }: marks every place the words are, with a comment when note is given.
comment { page, x, y, note } or { text, note }: a note pinned to a place.
replaceText { find, replace, page? }: paints over the words and writes the new ones in their size; for a sentence or a number, not a layout. When you have the source the PDF was made from, change that and export again.
text { page, x, y, text, size?, bold?, color?, width? }; image { page, x, y, width, height?, file }; rect { page, x, y, width, height, fill?, stroke? }; line { page, x1, y1, x2, y2, color?, thickness? }
redact { text } or { page, x, y, width, height }: covers it (what is under it stays in the file).
fillForm { fields: { "Name": "Ada", "Agree": true } }; flattenForm {}
addPage { after?, width?, height? }; deletePages { pages }; movePage { from, to }; rotate { pages, degrees }; keepPages { pages }
merge { file, after? }: puts another PDF's pages in; watermark { text, color? }; pageNumbers { start? }; properties { title?, author?, subject?, keywords? }
A file is { "$file": "path/to/logo.png" }. create: true starts from an empty file: addPage first.`;

interface Box { readonly page: number; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly text: string }

async function open(bytes: Uint8Array): Promise<PDFDocumentProxy> {
	await pdfWorker();
	// eslint-disable-next-line local/code-no-dangerous-type-assertions
	return getDocument({ data: bytes.slice(), standardFontDataUrl: new URL('./standard_fonts/', import.meta.url).href, cMapUrl: new URL('./cmaps/', import.meta.url).href, cMapPacked: true, isEvalSupported: false } as Parameters<typeof getDocument>[0]).promise;
}

type Item = { str: string; transform: number[]; width: number; height: number; hasEOL: boolean };

async function linesOf(file: PDFDocumentProxy, number: number): Promise<{ readonly items: Item[]; readonly height: number; readonly width: number }> {
	const page = await file.getPage(number);
	const { width, height } = page.getViewport({ scale: 1 });
	return { items: (await page.getTextContent()).items.filter((item): item is never => 'str' in item) as Item[], width, height };
}

let ruler: CanvasRenderingContext2D | undefined;

function measure(text: string): number {
	ruler ??= document.createElement('canvas').getContext('2d')!;
	ruler.font = '100px Helvetica, Arial, sans-serif';
	return ruler.measureText(text).width;
}

/** Where `text` is written, one box per line it covers. */
async function find(file: PDFDocumentProxy, text: string, only?: number): Promise<Box[]> {
	const wanted = text.replace(/\s+/g, ' ').trim().toLowerCase();
	const found: Box[] = [];
	for (let number = only ?? 1; number <= (only ?? file.numPages); number++) {
		const { items, height } = await linesOf(file, number);
		// The page as one string, and which item each character came from.
		let all = '';
		const from: { item: Item; at: number }[] = [];
		for (const item of items) {
			for (let at = 0; at < item.str.length; at++) {
				if (/\s/.test(item.str[at]) && all.endsWith(' ')) {
					continue;
				}
				all += /\s/.test(item.str[at]) ? ' ' : item.str[at].toLowerCase();
				from.push({ item, at });
			}
			if (item.hasEOL && !all.endsWith(' ')) {
				all += ' ';
				from.push({ item, at: item.str.length });
			}
		}
		for (let start = all.indexOf(wanted); wanted && start >= 0; start = all.indexOf(wanted, start + wanted.length)) {
			const spans = new Map<Item, [number, number]>();
			for (let i = start; i < start + wanted.length; i++) {
				const { item, at } = from[i];
				const span = spans.get(item);
				spans.set(item, span ? [span[0], at + 1] : [at, at + 1]);
			}
			for (const [item, [first, last]] of spans) {
				const size = Math.hypot(item.transform[2], item.transform[3]) || item.height;
				// Letters differ in width: how far in the words start is measured, then scaled to the width the file gives.
				const scale = item.width / (measure(item.str) || 1);
				const before = measure(item.str.slice(0, first)) * scale;
				const words = item.str.slice(first, last);
				if (words.trim()) {
					found.push({ page: number, x: item.transform[4] + before, y: height - item.transform[5] - size * 0.82, width: measure(item.str.slice(0, last)) * scale - before, height: size * 1.08, text: words });
				}
			}
		}
	}
	return found;
}

export async function pdfPicture(bytes: Uint8Array, number: number): Promise<ToolResult> {
	const file = await open(bytes);
	try {
		const page = await file.getPage(Math.max(1, Math.min(file.numPages, number)));
		const natural = page.getViewport({ scale: 1 });
		const viewport = page.getViewport({ scale: Math.min(2, 1100 / Math.max(natural.width, natural.height)) });
		const canvas = document.createElement('canvas');
		canvas.width = Math.ceil(viewport.width);
		canvas.height = Math.ceil(viewport.height);
		// As for print: drawn at once, not on animation frames, which stop while the window is hidden.
		await page.render({ canvas, viewport, intent: 'print' }).promise;
		return { text: `Page ${number} of ${file.numPages}`, image: canvas.toDataURL('image/png') };
	} finally {
		void file.loadingTask.destroy();
	}
}

export async function readPdf(bytes: Uint8Array, tool: string | undefined, input: Record<string, unknown>): Promise<ToolResult> {
	if (tool === 'picture') {
		return pdfPicture(bytes, Number(input.page) || 1);
	}
	const file = await open(bytes);
	try {
		if (tool === 'find') {
			return { text: JSON.stringify((await find(file, String(input.text ?? ''), Number(input.page) || undefined)).slice(0, 200).map(box => ({ ...box, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }))) };
		}
		if (tool) {
			return { error: `There is no read tool "${tool}" for .pdf: picture, find.` };
		}
		const pages = [];
		const wanted = Array.isArray(input.pages) ? input.pages.map(Number) : undefined;
		for (let number = 1; number <= file.numPages && pages.length < 60; number++) {
			if (wanted && !wanted.includes(number)) {
				continue;
			}
			const { items, width, height } = await linesOf(file, number);
			pages.push(`--- Page ${number} (${Math.round(width)} x ${Math.round(height)}) ---\n${items.map(item => item.str + (item.hasEOL ? '\n' : '')).join('').trim()}`);
		}
		const fields = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getForm().getFields().map(field => `${field.getName()} (${field.constructor.name.replace(/^PDF/, '')})`);
		return { text: `${file.numPages} pages${fields.length ? `. Form fields: ${fields.join(', ')}` : ''}\n${pages.join('\n')}` };
	} finally {
		void file.loadingTask.destroy();
	}
}

function color(value: unknown, fallback: string) {
	const hex = (typeof value === 'string' && /^#?[0-9a-f]{6}$/i.test(value) ? value : fallback).replace('#', '');
	return rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
}

function fileBytes(value: unknown): Uint8Array {
	const url = typeof value === 'string' ? value : '';
	const comma = url.indexOf('base64,');
	if (!url.startsWith('data:') || comma < 0) {
		throw new Error('file is { "$file": "path" }.');
	}
	return Uint8Array.from(atob(url.slice(comma + 7)), char => char.charCodeAt(0));
}

const list = (value: unknown): number[] => (Array.isArray(value) ? value : [value]).map(Number).filter(Number.isFinite);

export async function editPdf(steps: readonly { readonly do: string; readonly args?: unknown }[], bytes: Uint8Array | undefined): Promise<ToolResult> {
	let pdf = bytes ? await PDFDocument.load(bytes, { ignoreEncryption: true }) : await PDFDocument.create();
	const fonts = new Map<string, Promise<PDFFont>>();
	const font = (bold = false) => {
		const name = bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
		const known = fonts.get(name) ?? pdf.embedFont(name);
		fonts.set(name, known);
		return known;
	};
	/** Helvetica has no more letters than Latin-1 and a few signs. */
	// allow-any-unicode-next-line
	const plain = (text: string) => text.replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac\u2122]/g, '?');
	const page = (value: unknown): PDFPage => {
		const pages = pdf.getPages();
		const number = Number(value ?? 1);
		if (!pages[number - 1]) {
			throw new Error(`there is no page ${String(value)}; the file has ${pages.length}`);
		}
		return pages[number - 1];
	};
	const annotate = (target: PDFPage, dictionary: Record<string, unknown>) => {
		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		const annotation = pdf.context.register(pdf.context.obj({ Type: 'Annot', F: 4, T: PDFString.of('Volt'), ...dictionary } as never));
		const existing = target.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
		if (existing) {
			existing.push(annotation);
		} else {
			target.node.set(PDFName.of('Annots'), pdf.context.obj([annotation] as PDFRef[]));
		}
	};
	const places = async (args: Record<string, unknown>, words: unknown): Promise<Box[]> => {
		// Saved pages take no more drawing: go on with the file as it was saved.
		const saved = await pdf.save();
		pdf = await PDFDocument.load(saved, { ignoreEncryption: true });
		fonts.clear();
		const file = await open(saved);
		try {
			const found = await find(file, String(words), Number(args.page) || undefined);
			if (!found.length) {
				throw new Error(`"${String(words)}" is not in the text${args.page ? ` of page ${String(args.page)}` : ''}`);
			}
			return found;
		} finally {
			void file.loadingTask.destroy();
		}
	};
	const said: string[] = [];
	for (const [index, step] of steps.entries()) {
		const args = (step.args ?? {}) as Record<string, unknown>;
		const number = (name: string, fallback?: number) => {
			const value = Number(args[name] ?? fallback);
			if (!Number.isFinite(value)) {
				throw new Error(`${name} is a number of points`);
			}
			return value;
		};
		try {
			let result = '';
			switch (step.do) {
				case 'highlight': {
					const boxes = await places(args, args.text);
					boxes.forEach((box, at) => {
						const target = page(box.page);
						const top = target.getHeight() - box.y;
						const { x, width, height } = box;
						const tint = color(args.color, 'ffd84d');
						annotate(target, {
							Subtype: 'Highlight', Rect: [x, top - height, x + width, top], QuadPoints: [x, top, x + width, top, x, top - height, x + width, top - height],
							C: [tint.red, tint.green, tint.blue], CA: 0.5, ...(args.note && at === 0 ? { Contents: PDFHexString.fromText(String(args.note)) } : {}),
						});
					});
					result = `${boxes.length} places`;
					break;
				}
				case 'comment': {
					const box = args.text ? (await places(args, args.text))[0] : { page: number('page', 1), x: number('x'), y: number('y') };
					const target = page(box.page);
					const top = target.getHeight() - box.y;
					annotate(target, { Subtype: 'Text', Name: 'Comment', Rect: [box.x, top - 20, box.x + 20, top], Contents: PDFHexString.fromText(String(args.note ?? '')), C: [1, 0.85, 0.3] });
					break;
				}
				case 'replaceText': {
					const boxes = await places(args, args.find);
					let written = false;
					for (const [at, box] of boxes.entries()) {
						const target = page(box.page);
						const bottom = target.getHeight() - box.y - box.height;
						target.drawRectangle({ x: box.x - 0.5, y: bottom, width: box.width + 1, height: box.height, color: rgb(1, 1, 1) });
						// Words over two lines: the new ones start where the old ones did.
						const starts = at === 0 || !boxes[at - 1] || Math.abs(boxes[at - 1].y - box.y) < 1 || boxes[at - 1].page !== box.page || !written;
						if (starts) {
							const type = await font(args.bold === true);
							const text = plain(String(args.replace ?? ''));
							const natural = box.height / 1.08;
							// A little longer than what it replaces: a little smaller, so the next words stay clear.
							const size = natural * Math.max(0.8, Math.min(1, box.width / Math.max(1, type.widthOfTextAtSize(text, natural))));
							target.drawText(text, { x: box.x, y: bottom + natural * 0.26, size, font: type, color: color(args.color, '000000') });
							written = true;
						}
					}
					result = `${boxes.length} places`;
					break;
				}
				case 'text': {
					const target = page(args.page);
					const size = number('size', 12);
					target.drawText(plain(String(args.text ?? '')), { x: number('x'), y: target.getHeight() - number('y') - size, size, font: await font(args.bold === true), color: color(args.color, '000000'), lineHeight: size * 1.35, ...(args.width ? { maxWidth: number('width') } : {}) });
					break;
				}
				case 'image': {
					const data = fileBytes(args.file);
					const picture = data[0] === 0x89 ? await pdf.embedPng(data) : await pdf.embedJpg(data);
					const target = page(args.page);
					const width = number('width', picture.width);
					const height = number('height', width * picture.height / picture.width);
					target.drawImage(picture, { x: number('x'), y: target.getHeight() - number('y') - height, width, height });
					break;
				}
				case 'rect': {
					const target = page(args.page);
					target.drawRectangle({ x: number('x'), y: target.getHeight() - number('y') - number('height'), width: number('width'), height: number('height'), ...(args.fill ? { color: color(args.fill, 'ffffff') } : {}), ...(args.stroke ? { borderColor: color(args.stroke, '000000'), borderWidth: 1 } : {}) });
					break;
				}
				case 'line': {
					const target = page(args.page);
					const height = target.getHeight();
					target.drawLine({ start: { x: number('x1'), y: height - number('y1') }, end: { x: number('x2'), y: height - number('y2') }, thickness: number('thickness', 1), color: color(args.color, '000000') });
					break;
				}
				case 'redact': {
					const boxes = args.text ? await places(args, args.text) : [{ page: number('page', 1), x: number('x'), y: number('y'), width: number('width'), height: number('height') }];
					for (const box of boxes) {
						const target = page(box.page);
						target.drawRectangle({ x: box.x - 1, y: target.getHeight() - box.y - box.height - 1, width: box.width + 2, height: box.height + 2, color: rgb(0, 0, 0) });
					}
					result = `${boxes.length} covered; the words are still in the file's text`;
					break;
				}
				case 'fillForm': {
					const form = pdf.getForm();
					for (const [name, value] of Object.entries((args.fields ?? {}) as Record<string, unknown>)) {
						const field = form.getField(name) as unknown as { setText?(text: string): void; check?(): void; uncheck?(): void; select?(option: string): void };
						if (field.setText) {
							field.setText(plain(String(value)));
						} else if (field.check && field.uncheck) {
							value ? field.check() : field.uncheck();
						} else {
							field.select?.(String(value));
						}
					}
					break;
				}
				case 'flattenForm': pdf.getForm().flatten(); break;
				case 'addPage': {
					const last = pdf.getPageCount() ? pdf.getPages()[pdf.getPageCount() - 1].getSize() : { width: 595, height: 842 };
					pdf.insertPage(Math.min(pdf.getPageCount(), Number(args.after ?? pdf.getPageCount())), [number('width', last.width), number('height', last.height)]);
					break;
				}
				case 'deletePages': [...new Set(list(args.pages ?? args.page))].sort((a, b) => b - a).forEach(at => { page(at); pdf.removePage(at - 1); }); break;
				case 'keepPages': {
					const next = await PDFDocument.create();
					(await next.copyPages(pdf, list(args.pages).map(at => { page(at); return at - 1; }))).forEach(copy => next.addPage(copy));
					pdf = next;
					fonts.clear();
					break;
				}
				case 'movePage': {
					const from = number('from');
					page(from);
					const order = pdf.getPageIndices();
					order.splice(Math.max(0, number('to') - 1), 0, ...order.splice(from - 1, 1));
					const next = await PDFDocument.create();
					(await next.copyPages(pdf, order)).forEach(copy => next.addPage(copy));
					pdf = next;
					fonts.clear();
					break;
				}
				case 'rotate': list(args.pages ?? args.page).forEach(at => { const target = page(at); target.setRotation(degrees((target.getRotation().angle + number('degrees', 90)) % 360)); }); break;
				case 'merge': {
					const other = await PDFDocument.load(fileBytes(args.file), { ignoreEncryption: true });
					let at = Math.min(pdf.getPageCount(), Number(args.after ?? pdf.getPageCount()));
					for (const copy of await pdf.copyPages(other, other.getPageIndices())) {
						pdf.insertPage(at++, copy);
					}
					result = `${other.getPageCount()} pages added`;
					break;
				}
				case 'watermark': {
					const type = await font(true);
					const text = plain(String(args.text ?? 'DRAFT'));
					for (const target of pdf.getPages()) {
						const { width, height } = target.getSize();
						const size = Math.min(110, width / (text.length * 0.62));
						const length = type.widthOfTextAtSize(text, size);
						target.drawText(text, { x: width / 2 - length * 0.35, y: height / 2 - length * 0.35, size, font: type, rotate: degrees(45), opacity: 0.14, color: color(args.color, '555555') });
					}
					break;
				}
				case 'pageNumbers': {
					const type = await font();
					pdf.getPages().forEach((target, at) => {
						const text = String(at + number('start', 1));
						target.drawText(text, { x: target.getWidth() / 2 - type.widthOfTextAtSize(text, 9) / 2, y: 24, size: 9, font: type, color: rgb(0.4, 0.4, 0.4) });
					});
					break;
				}
				case 'properties':
					if (args.title) { pdf.setTitle(String(args.title)); }
					if (args.author) { pdf.setAuthor(String(args.author)); }
					if (args.subject) { pdf.setSubject(String(args.subject)); }
					if (args.keywords) { pdf.setKeywords((Array.isArray(args.keywords) ? args.keywords : String(args.keywords).split(',')).map(String)); }
					break;
				default: throw new Error(`there is no step "${step.do}". office_help lists them`);
			}
			said.push(`${index + 1}. ${step.do}${result ? `: ${result}` : ''}`);
		} catch (err) {
			return { error: `Step ${index + 1} (${step.do}) failed, so nothing was changed: ${err instanceof Error ? err.message : String(err)}` };
		}
	}
	if (!pdf.getPageCount()) {
		return { error: 'The file would have no pages, so nothing was changed.' };
	}
	return { text: said.join('\n'), bytes: await pdf.save() };
}

