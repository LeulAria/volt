/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Reads Word, Excel and PowerPoint files (OOXML: XML in a zip) far enough to preview them and to
 * compare two versions by their text. No styles beyond what a reader needs, no macros, no external
 * links followed. The files are an agent's output, so every size in them is checked before use.
 */

//#region Zip

/** One part unpacked may not be larger: a small file can claim gigabytes. */
const MAX_PART_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

export interface IZipFile {
	readonly names: readonly string[];
	read(name: string): Promise<Uint8Array | undefined>;
	text(name: string): Promise<string | undefined>;
}

export function openZip(bytes: Uint8Array): IZipFile {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let end = -1;
	for (let at = bytes.length - 22; at >= 0 && at > bytes.length - 22 - 65_536; at--) {
		if (view.getUint32(at, true) === 0x06054b50) {
			end = at;
			break;
		}
	}
	if (end < 0) {
		throw new Error('Not a zip file');
	}
	const count = Math.min(view.getUint16(end + 10, true), MAX_ENTRIES);
	const entries = new Map<string, { readonly method: number; readonly size: number; readonly packed: number; readonly offset: number }>();
	const decoder = new TextDecoder();
	let at = view.getUint32(end + 16, true);
	for (let index = 0; index < count && at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50; index++) {
		const nameLength = view.getUint16(at + 28, true);
		entries.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
			method: view.getUint16(at + 10, true),
			packed: view.getUint32(at + 20, true),
			size: view.getUint32(at + 24, true),
			offset: view.getUint32(at + 42, true),
		});
		at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
	}
	const read = async (name: string): Promise<Uint8Array | undefined> => {
		const entry = entries.get(name);
		if (!entry || entry.size > MAX_PART_BYTES || entry.offset + 30 > bytes.length) {
			return undefined;
		}
		const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
		const packed = bytes.subarray(start, start + entry.packed);
		return entry.method === 0 ? packed : entry.method === 8 ? inflate(packed) : undefined;
	};
	return {
		names: [...entries.keys()],
		read,
		text: async name => {
			const part = await read(name);
			return part && decoder.decode(part);
		},
	};
}

async function inflate(packed: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([packed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (let next = await reader.read(); !next.done; next = await reader.read()) {
		size += next.value.byteLength;
		if (size > MAX_PART_BYTES) {
			await reader.cancel();
			throw new Error('A part of the file is too large');
		}
		chunks.push(next.value);
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.byteLength;
	}
	return all;
}

//#endregion

//#region XML

export interface IXmlNode {
	/** Without its namespace prefix. */
	readonly name: string;
	/** Without prefixes, except `r:id`, `r:embed` and `r:link`. */
	readonly attributes: Readonly<Record<string, string>>;
	readonly children: IXmlNode[];
	text: string;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };

function decodeXml(text: string): string {
	return text.includes('&') ? text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name: string) => {
		if (name[0] === '#') {
			const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
		}
		return ENTITIES[name] ?? whole;
	}) : text;
}

/** Elements, attributes and text: all OOXML uses. A document type (and so any entity it declares) is ignored. */
export function parseXml(source: string): IXmlNode {
	const root: IXmlNode = { name: '', attributes: {}, children: [], text: '' };
	const stack: IXmlNode[] = [root];
	const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/[^>]+>|<([^\s/>]+)((?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
	for (let match = token.exec(source); match; match = token.exec(source)) {
		const top = stack[stack.length - 1];
		if (match[5] !== undefined) {
			top.text += decodeXml(match[5]);
		} else if (match[1] !== undefined) {
			top.text += match[1];
		} else if (match[2] !== undefined) {
			const attributes: Record<string, string> = {};
			for (const [, key, double, single] of match[3].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
				attributes[/^r:/.test(key) ? key : key.slice(key.indexOf(':') + 1)] = decodeXml(double ?? single ?? '');
			}
			const node: IXmlNode = { name: match[2].slice(match[2].indexOf(':') + 1), attributes, children: [], text: '' };
			top.children.push(node);
			if (!match[4]) {
				stack.push(node);
			}
		} else if (match[0].startsWith('</') && stack.length > 1) {
			stack.pop();
		}
	}
	return root;
}

function child(node: IXmlNode | undefined, ...path: string[]): IXmlNode | undefined {
	let at = node;
	for (const name of path) {
		at = at?.children.find(candidate => candidate.name === name);
	}
	return at;
}

function* descendants(node: IXmlNode | undefined, name: string): Iterable<IXmlNode> {
	for (const candidate of node?.children ?? []) {
		if (candidate.name === name) {
			yield candidate;
		}
		yield* descendants(candidate, name);
	}
}

/** Targets of a part's relationships by id, as part names. */
async function relationships(zip: IZipFile, part: string): Promise<Map<string, string>> {
	const slash = part.lastIndexOf('/');
	const folder = part.slice(0, slash + 1);
	const source = await zip.text(`${folder}_rels/${part.slice(slash + 1)}.rels`);
	const targets = new Map<string, string>();
	for (const node of descendants(source ? parseXml(source) : undefined, 'Relationship')) {
		const { Id: id, Target: target, TargetMode: mode } = node.attributes;
		if (id && target) {
			targets.set(id, mode === 'External' ? target : resolvePart(folder, target));
		}
	}
	return targets;
}

function resolvePart(folder: string, target: string): string {
	const parts = target.startsWith('/') ? [] : folder.split('/').filter(Boolean);
	for (const part of target.split('/')) {
		if (part === '..') {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}
	return parts.join('/');
}

function imageMime(name: string): string | undefined {
	switch (name.slice(name.lastIndexOf('.') + 1).toLowerCase()) {
		case 'png': return 'image/png';
		case 'jpg':
		case 'jpeg': return 'image/jpeg';
		case 'gif': return 'image/gif';
		case 'webp': return 'image/webp';
		case 'svg': return 'image/svg+xml';
		case 'bmp': return 'image/bmp';
		default: return undefined;
	}
}

//#endregion

export interface IOfficeRun {
	readonly text: string;
	readonly bold?: boolean;
	readonly italic?: boolean;
	readonly underline?: boolean;
	/** `#rrggbb`. */
	readonly color?: string;
	/** In points. */
	readonly size?: number;
	readonly href?: string;
}

export interface IOfficeImage {
	readonly bytes: Uint8Array;
	readonly mime: string;
}

//#region Word

export type DocxBlock =
	| { readonly type: 'paragraph'; /** 1-6 for a heading, 0 for body text. */ readonly heading: number; /** 0-based list depth. */ readonly list?: number; readonly numbered?: boolean; readonly align?: string; readonly runs: readonly IOfficeRun[]; readonly images: readonly IOfficeImage[] }
	| { readonly type: 'table'; readonly rows: readonly (readonly (readonly DocxBlock[])[])[] };

const on = (node: IXmlNode | undefined) => !!node && !['0', 'false', 'none'].includes(node.attributes.val ?? '');

export async function readDocx(bytes: Uint8Array): Promise<DocxBlock[]> {
	const zip = openZip(bytes);
	const source = await zip.text('word/document.xml');
	if (!source) {
		throw new Error('Not a Word document');
	}
	const [targets, stylesXml, numberingXml] = await Promise.all([relationships(zip, 'word/document.xml'), zip.text('word/styles.xml'), zip.text('word/numbering.xml')]);

	const headings = new Map<string, number>();
	const listStyles = new Set<string>();
	for (const style of descendants(stylesXml ? parseXml(stylesXml) : undefined, 'style')) {
		const id = style.attributes.styleId ?? '';
		const name = (child(style, 'name')?.attributes.val ?? id).toLowerCase();
		const level = /^heading (\d)/.exec(name)?.[1] ?? (name === 'title' ? '1' : name === 'subtitle' ? '2' : undefined);
		if (level) {
			headings.set(id, Math.min(6, Number(level)));
		} else if (name.startsWith('list bullet') || name.startsWith('list number')) {
			listStyles.add(id);
		}
	}
	const numbering = numberingXml ? parseXml(numberingXml) : undefined;
	const abstractOf = new Map([...descendants(numbering, 'num')].map(num => [num.attributes.numId, child(num, 'abstractNumId')?.attributes.val]));
	const numbered = new Set<string>();
	for (const abstract of descendants(numbering, 'abstractNum')) {
		for (const level of descendants(abstract, 'lvl')) {
			if (child(level, 'numFmt')?.attributes.val !== 'bullet') {
				numbered.add(`${abstract.attributes.abstractNumId}:${level.attributes.ilvl}`);
			}
		}
	}

	const readRun = (run: IXmlNode, href: string | undefined): IOfficeRun => {
		const properties = child(run, 'rPr');
		const color = child(properties, 'color')?.attributes.val;
		const size = Number(child(properties, 'sz')?.attributes.val);
		let text = '';
		for (const part of run.children) {
			text += part.name === 't' ? part.text : part.name === 'tab' ? '\t' : part.name === 'br' || part.name === 'cr' ? '\n' : '';
		}
		return {
			text,
			...(on(child(properties, 'b')) ? { bold: true } : {}),
			...(on(child(properties, 'i')) ? { italic: true } : {}),
			...(on(child(properties, 'u')) ? { underline: true } : {}),
			...(color && /^[0-9a-f]{6}$/i.test(color) ? { color: `#${color}` } : {}),
			...(size > 0 ? { size: size / 2 } : {}),
			...(href ? { href } : {}),
		};
	};
	const readImages = async (node: IXmlNode): Promise<IOfficeImage[]> => {
		const images: IOfficeImage[] = [];
		for (const blip of descendants(node, 'blip')) {
			const target = targets.get(blip.attributes['r:embed'] ?? '');
			const mime = target && imageMime(target);
			const image = mime ? await zip.read(target) : undefined;
			if (mime && image) {
				images.push({ bytes: image, mime });
			}
		}
		return images;
	};
	const readBlocks = async (parent: IXmlNode | undefined): Promise<DocxBlock[]> => {
		const blocks: DocxBlock[] = [];
		for (const node of parent?.children ?? []) {
			if (node.name === 'p') {
				const properties = child(node, 'pPr');
				const style = child(properties, 'pStyle')?.attributes.val ?? '';
				const number = child(properties, 'numPr');
				const level = Number(child(number, 'ilvl')?.attributes.val ?? 0);
				const numberId = child(number, 'numId')?.attributes.val;
				const runs: IOfficeRun[] = [];
				const collect = (container: IXmlNode, href?: string) => {
					for (const part of container.children) {
						if (part.name === 'r') {
							const run = readRun(part, href);
							if (run.text) {
								runs.push(run);
							}
						} else if (part.name === 'hyperlink') {
							const target = targets.get(part.attributes['r:id'] ?? '');
							collect(part, target && /^(https?|mailto):/i.test(target) ? target : undefined);
						} else if (part.name === 'ins' || part.name === 'smartTag' || part.name === 'sdt' || part.name === 'sdtContent') {
							collect(part, href);
						}
					}
				};
				collect(node);
				const inList = (numberId && numberId !== '0') || listStyles.has(style);
				blocks.push({
					type: 'paragraph',
					heading: headings.get(style) ?? 0,
					...(inList ? { list: level, numbered: numberId ? numbered.has(`${abstractOf.get(numberId)}:${level}`) : /number/i.test(style) } : {}),
					...(child(properties, 'jc') ? { align: child(properties, 'jc')!.attributes.val } : {}),
					runs,
					images: await readImages(node),
				});
			} else if (node.name === 'tbl') {
				const rows: DocxBlock[][][] = [];
				for (const row of node.children.filter(candidate => candidate.name === 'tr')) {
					rows.push(await Promise.all(row.children.filter(candidate => candidate.name === 'tc').map(readBlocks)));
				}
				blocks.push({ type: 'table', rows });
			} else if (node.name === 'sdt') {
				blocks.push(...await readBlocks(child(node, 'sdtContent')));
			}
		}
		return blocks;
	};
	return readBlocks(child(parseXml(source), 'document', 'body'));
}

function docxText(blocks: readonly DocxBlock[]): string {
	return blocks.map(block => {
		if (block.type === 'table') {
			return block.rows.map(row => row.map(cell => docxText(cell).trim().replace(/\n+/g, ' ')).join(' | ')).join('\n') + '\n';
		}
		const text = block.runs.map(run => run.text).join('') + block.images.map(() => '[image]').join('');
		return block.heading ? `${'#'.repeat(block.heading)} ${text}\n` : block.list !== undefined ? `${'  '.repeat(block.list)}${block.numbered ? '1.' : '-'} ${text}` : text;
	}).join('\n');
}

//#endregion

//#region Excel

export interface ISheet {
	readonly name: string;
	/** Rows of the used range, each as long as its last filled cell. */
	readonly rows: readonly (readonly string[])[];
	/** `rowIndex:columnIndex` of cells holding numbers, for their alignment. */
	readonly numbers: ReadonlySet<string>;
	/** More rows than were read. */
	readonly truncated: boolean;
}

const MAX_ROWS = 5_000;
const MAX_COLUMNS = 256;

function columnIndex(reference: string): number {
	let column = 0;
	for (const letter of /^[A-Z]+/.exec(reference)?.[0] ?? '') {
		column = column * 26 + letter.charCodeAt(0) - 64;
	}
	return column - 1;
}

/** `A`, `B`, ... `AA`. */
export function columnName(index: number): string {
	let name = '';
	for (let left = index + 1; left > 0; left = Math.floor((left - 1) / 26)) {
		name = String.fromCharCode(65 + (left - 1) % 26) + name;
	}
	return name;
}

/** A number as its cell format shows it, for the formats people meet: dates, percentages, decimals, thousands, a currency sign. */
export function formatCell(value: number, format: string): string {
	const plain = format.replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]|_.|\*./gi, '').split(';')[0];
	if (/[ymdhs]/i.test(plain) && !/[#0?]/.test(plain.replace(/\.0+/g, ''))) {
		// Days since 1899-12-30, as Excel counts them (its 1900 is a leap year).
		const date = new Date(Math.round((value - 25_569) * 86_400_000));
		if (isNaN(date.getTime())) {
			return String(value);
		}
		const iso = date.toISOString();
		const time = iso.slice(11, /s/i.test(plain) ? 19 : 16);
		return /[yd]/i.test(plain) ? (/h/i.test(plain) ? `${iso.slice(0, 10)} ${time}` : iso.slice(0, 10)) : time;
	}
	const decimals = /\.([0#?]+)/.exec(plain)?.[1].length;
	if (plain.includes('%')) {
		return `${(value * 100).toFixed(decimals ?? 0)}%`;
	}
	if (/[0#]/.test(plain)) {
		const grouped = plain.includes(',');
		const text = grouped || decimals !== undefined || /^[^.]*0[^.]*$/.test(plain)
			? value.toLocaleString('en-US', { minimumFractionDigits: /\.0/.test(plain) ? decimals : 0, maximumFractionDigits: decimals ?? 0, useGrouping: grouped })
			: String(value);
		const currency = /\[\$([^\]-]+)|"([^"\d\s]{1,3})"|([$\u00a3\u20ac\u00a5])/.exec(format);
		const sign = currency?.[1] ?? currency?.[2] ?? currency?.[3];
		return sign ? (text.startsWith('-') ? `-${sign}${text.slice(1)}` : `${sign}${text}`) : text;
	}
	// Floating point noise (0.1 + 0.2) is not shown, as Excel does not.
	return String(Number(value.toPrecision(12)));
}

const BUILT_IN_FORMATS: Readonly<Record<number, string>> = {
	1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm', 19: 'h:mm:ss', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm',
	37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 45: 'mm:ss', 47: 'mm:ss',
};

export async function readXlsx(bytes: Uint8Array): Promise<ISheet[]> {
	const zip = openZip(bytes);
	const workbook = await zip.text('xl/workbook.xml');
	if (!workbook) {
		throw new Error('Not an Excel workbook');
	}
	const [targets, sharedXml, stylesXml] = await Promise.all([relationships(zip, 'xl/workbook.xml'), zip.text('xl/sharedStrings.xml'), zip.text('xl/styles.xml')]);
	const textOf = (node: IXmlNode | undefined) => [...descendants(node, 't')].map(part => part.text).join('');
	const shared = child(sharedXml ? parseXml(sharedXml) : undefined, 'sst')?.children.filter(node => node.name === 'si').map(textOf) ?? [];
	const styles = child(stylesXml ? parseXml(stylesXml) : undefined, 'styleSheet');
	const custom = new Map([...descendants(child(styles, 'numFmts'), 'numFmt')].map(node => [Number(node.attributes.numFmtId), node.attributes.formatCode ?? '']));
	const formats = child(styles, 'cellXfs')?.children.map(node => {
		const id = Number(node.attributes.numFmtId ?? 0);
		return custom.get(id) ?? BUILT_IN_FORMATS[id] ?? '';
	}) ?? [];

	const sheets: ISheet[] = [];
	for (const entry of descendants(parseXml(workbook), 'sheet')) {
		const part = targets.get(entry.attributes['r:id'] ?? '');
		const source = part ? await zip.text(part) : undefined;
		const data = child(source ? parseXml(source) : undefined, 'worksheet', 'sheetData');
		const rows: string[][] = [];
		const numbers = new Set<string>();
		let truncated = false;
		for (const row of data?.children ?? []) {
			const index = Number(row.attributes.r ?? rows.length + 1) - 1;
			if (index >= MAX_ROWS) {
				truncated = true;
				break;
			}
			while (rows.length <= index) {
				rows.push([]);
			}
			let next = 0;
			for (const cell of row.children) {
				const column = cell.attributes.r ? columnIndex(cell.attributes.r) : next;
				next = column + 1;
				if (column < 0 || column >= MAX_COLUMNS) {
					continue;
				}
				const raw = child(cell, 'v')?.text ?? '';
				let text = raw;
				switch (cell.attributes.t) {
					case 's': text = shared[Number(raw)] ?? ''; break;
					case 'inlineStr': text = textOf(child(cell, 'is')); break;
					case 'b': text = raw === '1' ? 'TRUE' : 'FALSE'; break;
					case 'str':
					case 'e':
					case 'd': break;
					default:
						if (raw !== '' && !isNaN(Number(raw))) {
							text = formatCell(Number(raw), formats[Number(cell.attributes.s ?? 0)] ?? '');
							numbers.add(`${index}:${column}`);
						}
				}
				if (!text && child(cell, 'f')) {
					// Written by a library that leaves the result to Excel.
					text = `=${child(cell, 'f')!.text}`;
				}
				if (text) {
					while (rows[index].length <= column) {
						rows[index].push('');
					}
					rows[index][column] = text;
				}
			}
		}
		sheets.push({ name: entry.attributes.name ?? '', rows, numbers, truncated });
	}
	return sheets;
}

/** Comma or tab separated text as one sheet: quotes, doubled quotes and line breaks inside them. */
export function readDelimited(text: string, separator: string): ISheet {
	const rows: string[][] = [];
	const numbers = new Set<string>();
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	let truncated = false;
	const endCell = () => {
		if (/^\s*[-+$\u00a3\u20ac]?[\d,]*\.?\d+%?\s*$/.test(cell)) {
			numbers.add(`${rows.length}:${row.length}`);
		}
		if (row.length < MAX_COLUMNS) {
			row.push(cell);
		}
		cell = '';
	};
	const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	for (let at = 0; at < source.length; at++) {
		const char = source[at];
		if (quoted) {
			if (char !== '"') {
				cell += char;
			} else if (source[at + 1] === '"') {
				cell += '"';
				at++;
			} else {
				quoted = false;
			}
		} else if (char === '"' && !cell) {
			quoted = true;
		} else if (char === separator) {
			endCell();
		} else if (char === '\n') {
			endCell();
			rows.push(row);
			row = [];
			if (rows.length >= MAX_ROWS) {
				truncated = at < source.length - 1;
				return { name: '', rows, numbers, truncated };
			}
		} else if (char !== '\r') {
			cell += char;
		}
	}
	if (cell || row.length) {
		endCell();
		rows.push(row);
	}
	return { name: '', rows, numbers, truncated };
}

//#endregion

//#region PowerPoint

export interface ISlideParagraph {
	readonly runs: readonly IOfficeRun[];
	readonly align?: string;
	readonly bullet?: boolean;
	readonly level: number;
}

/** A shape on a slide, placed in shares (0-1) of the slide's width and height. */
export interface ISlideShape {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly fill?: string;
	readonly round?: boolean;
	/** Its text's color where a run names none; the slide's when unset. */
	readonly color?: string;
	/** `t`, `ctr` or `b`. */
	readonly anchor?: string;
	readonly paragraphs: readonly ISlideParagraph[];
	readonly image?: IOfficeImage;
	readonly table?: readonly (readonly string[])[];
	/** Points of the text when its runs say none. */
	readonly fontSize: number;
}

export interface ISlide {
	readonly background?: string;
	/** The text color where a run names none. */
	readonly foreground: string;
	readonly shapes: readonly ISlideShape[];
}

export interface IPresentation {
	/** In points. */
	readonly width: number;
	readonly height: number;
	readonly slides: readonly ISlide[];
}

const EMU_PER_POINT = 12_700;
/** The theme's colors behind the names a slide uses, when its master maps them to none. */
const THEME_COLORS: Readonly<Record<string, string>> = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
const MAX_SLIDES = 300;

export async function readPptx(bytes: Uint8Array): Promise<IPresentation> {
	const zip = openZip(bytes);
	const source = await zip.text('ppt/presentation.xml');
	if (!source) {
		throw new Error('Not a PowerPoint presentation');
	}
	const presentation = child(parseXml(source), 'presentation');
	const targets = await relationships(zip, 'ppt/presentation.xml');
	const size = child(presentation, 'sldSz');
	const slideWidth = Number(size?.attributes.cx) || 12_192_000;
	const slideHeight = Number(size?.attributes.cy) || 6_858_000;

	const parts = new Map<string, Promise<{ readonly tree: IXmlNode | undefined; readonly targets: Map<string, string> }>>();
	const part = (name: string | undefined) => {
		if (!name) {
			return Promise.resolve(undefined);
		}
		let loading = parts.get(name);
		if (!loading) {
			loading = Promise.all([zip.text(name), relationships(zip, name)]).then(([text, related]) => ({ tree: text ? parseXml(text).children.find(node => node.name !== '') : undefined, targets: related }));
			parts.set(name, loading);
		}
		return loading;
	};
	const relatedPart = (related: Map<string, string> | undefined, folder: string) => [...related?.values() ?? []].find(target => target.startsWith(`ppt/${folder}/`));

	const slides: ISlide[] = [];
	for (const entry of (child(presentation, 'sldIdLst')?.children ?? []).slice(0, MAX_SLIDES)) {
		const slide = await part(targets.get(entry.attributes['r:id'] ?? ''));
		if (!slide?.tree) {
			continue;
		}
		const layout = await part(relatedPart(slide.targets, 'slideLayouts'));
		const master = await part(relatedPart(layout?.targets, 'slideMasters'));
		const theme = await part(relatedPart(master?.targets, 'theme'));

		const scheme = new Map<string, string>();
		for (const color of [...descendants(theme?.tree, 'clrScheme')][0]?.children ?? []) {
			const value = child(color, 'srgbClr')?.attributes.val ?? child(color, 'sysClr')?.attributes.lastClr;
			if (value) {
				scheme.set(color.name, `#${value}`);
			}
		}
		const map = child(master?.tree, 'clrMap')?.attributes ?? {};
		const colorOf = (node: IXmlNode | undefined): string | undefined => {
			const fill = child(node, 'solidFill');
			const rgb = child(fill, 'srgbClr')?.attributes.val;
			if (rgb && /^[0-9a-f]{6}$/i.test(rgb)) {
				return `#${rgb}`;
			}
			const name = child(fill, 'schemeClr')?.attributes.val;
			return name ? scheme.get(map[name] ?? name) ?? scheme.get(THEME_COLORS[name] ?? '') : undefined;
		};
		const placeholderOf = (shape: IXmlNode) => [...descendants(child(shape, 'nvSpPr'), 'ph')][0]?.attributes;
		/** The layout's (else the master's) shape a placeholder takes its place from. */
		const inherited = (shape: IXmlNode): IXmlNode[] => {
			const holder = placeholderOf(shape);
			if (!holder) {
				return [];
			}
			const type = holder.type ?? 'body';
			const same = (candidate: IXmlNode) => {
				const other = placeholderOf(candidate);
				return !!other && ((holder.idx !== undefined && other.idx === holder.idx) || (other.type ?? 'body') === type || (type === 'ctrTitle' && other.type === 'title'));
			};
			return [layout, master].map(from => [...descendants(from?.tree, 'sp')].find(same)).filter(found => found !== undefined);
		};
		const place = (shape: IXmlNode, frames: readonly (IXmlNode | undefined)[]) => {
			for (const frame of frames) {
				const offset = child(frame, 'off')?.attributes;
				const extent = child(frame, 'ext')?.attributes;
				if (offset && extent) {
					return { x: Number(offset.x) / slideWidth, y: Number(offset.y) / slideHeight, width: Number(extent.cx) / slideWidth, height: Number(extent.cy) / slideHeight };
				}
			}
			return undefined;
		};
		const readParagraphs = (body: IXmlNode | undefined, list: boolean): ISlideParagraph[] => (body?.children ?? []).filter(node => node.name === 'p').map(node => {
			const properties = child(node, 'pPr');
			const runs: IOfficeRun[] = [];
			for (const run of node.children) {
				if (run.name === 'br') {
					runs.push({ text: '\n' });
				} else if (run.name === 'r' || run.name === 'fld') {
					const style = child(run, 'rPr');
					const color = colorOf(style);
					const points = Number(style?.attributes.sz) / 100;
					runs.push({
						text: child(run, 't')?.text ?? '',
						...(style?.attributes.b === '1' ? { bold: true } : {}),
						...(style?.attributes.i === '1' ? { italic: true } : {}),
						...(style?.attributes.u && style.attributes.u !== 'none' ? { underline: true } : {}),
						...(color ? { color } : {}),
						...(points > 0 ? { size: points } : {}),
					});
				}
			}
			const bullet = child(properties, 'buNone') ? false : list || !!child(properties, 'buChar') || !!child(properties, 'buAutoNum');
			return { runs, level: Number(properties?.attributes.lvl ?? 0), ...(properties?.attributes.algn ? { align: properties.attributes.algn } : {}), ...(bullet && runs.some(run => run.text.trim()) ? { bullet } : {}) };
		});

		const shapes: ISlideShape[] = [];
		const collect = async (tree: IXmlNode | undefined, related: Map<string, string> | undefined): Promise<void> => {
			for (const shape of tree?.children ?? []) {
				if (shape.name === 'grpSp') {
					await collect(shape, related);
				} else if (shape.name === 'sp' || shape.name === 'cxnSp') {
					const holder = placeholderOf(shape);
					const from = inherited(shape);
					const at = place(shape, [shape, ...from].map(candidate => child(candidate, 'spPr', 'xfrm')));
					const type = holder?.type;
					if (!at || type === 'dt' || type === 'ftr' || type === 'sldNum') {
						continue;
					}
					const title = type === 'title' || type === 'ctrTitle';
					const body = child(shape, 'txBody');
					// Size and alignment come from the shape, else the layout's, else the master's text styles.
					const levels = [...[shape, ...from].map(candidate => child(candidate, 'txBody', 'lstStyle', 'lvl1pPr')), holder ? child(master?.tree, 'txStyles', title ? 'titleStyle' : 'bodyStyle', 'lvl1pPr') : undefined];
					const sizeOf = levels.map(level => Number(child(level, 'defRPr')?.attributes.sz) / 100).find(points => points > 0);
					const align = levels.map(level => level?.attributes.algn).find(Boolean);
					const paragraphs = readParagraphs(body, !!holder && !title && type !== 'subTitle' && type !== 'pic').map(paragraph => ({ ...(align ? { align } : {}), ...paragraph }));
					const styled = child(shape, 'style', 'fontRef', 'schemeClr')?.attributes.val;
					const color = styled ? scheme.get(map[styled] ?? styled) : undefined;
					shapes.push({
						...at,
						...(colorOf(child(shape, 'spPr')) ? { fill: colorOf(child(shape, 'spPr')) } : {}),
						...(/round|ellipse/i.test(child(shape, 'spPr', 'prstGeom')?.attributes.prst ?? '') ? { round: true } : {}),
						anchor: [shape, ...from].map(candidate => child(candidate, 'txBody', 'bodyPr')?.attributes.anchor).find(Boolean) ?? (title ? 'ctr' : 't'),
						paragraphs,
						...(color ? { color } : {}),
						fontSize: sizeOf ?? (type === 'ctrTitle' ? 60 : title ? 44 : type === 'subTitle' ? 24 : holder ? 28 : 18),
					});
				} else if (shape.name === 'pic') {
					const at = place(shape, [child(shape, 'spPr', 'xfrm')]);
					const target = related?.get(child(shape, 'blipFill', 'blip')?.attributes['r:embed'] ?? '');
					const mime = target && imageMime(target);
					const image = mime ? await zip.read(target) : undefined;
					if (at && mime && image) {
						shapes.push({ ...at, paragraphs: [], image: { bytes: image, mime }, fontSize: 18 });
					}
				} else if (shape.name === 'graphicFrame') {
					const at = place(shape, [child(shape, 'xfrm')]);
					const table = [...descendants(shape, 'tbl')][0];
					if (at && table) {
						const cells = table.children.filter(node => node.name === 'tr').map(row => row.children.filter(node => node.name === 'tc').map(cell => [...descendants(cell, 't')].map(text => text.text).join(' ')));
						shapes.push({ ...at, paragraphs: [], table: cells, fontSize: 14 });
					}
				}
			}
		};
		await collect(child(slide.tree, 'cSld', 'spTree'), slide.targets);
		const background = [slide, layout, master].map(from => {
			const node = child(from?.tree, 'cSld', 'bg');
			const reference = child(node, 'bgRef', 'schemeClr')?.attributes.val;
			return colorOf(child(node, 'bgPr')) ?? (reference ? scheme.get(map[reference] ?? reference) : undefined);
		}).find(Boolean);
		slides.push({ ...(background ? { background } : {}), foreground: scheme.get(map.tx1 ?? 'dk1') ?? '#000000', shapes });
	}
	return { width: slideWidth / EMU_PER_POINT, height: slideHeight / EMU_PER_POINT, slides };
}

//#endregion

/** What an Office file says, line by line, so two versions can be compared; undefined for other types. */
export async function officeText(extension: string, bytes: Uint8Array): Promise<string | undefined> {
	switch (extension) {
		case 'docx':
			return docxText(await readDocx(bytes));
		case 'xlsx':
			return (await readXlsx(bytes)).map(sheet => `[${sheet.name}]\n${sheet.rows.map(row => row.join('\t')).join('\n')}`).join('\n\n');
		case 'pptx':
			return (await readPptx(bytes)).slides.map((slide, index) => `[${index + 1}]\n${slide.shapes.map(shape => shape.image ? '[image]' : shape.table ? shape.table.map(row => row.join(' | ')).join('\n') : shape.paragraphs.map(paragraph => paragraph.runs.map(run => run.text).join('')).join('\n')).filter(Boolean).join('\n')}`).join('\n\n');
		default:
			return undefined;
	}
}
