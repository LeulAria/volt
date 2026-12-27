/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A PowerPoint file of pictures, one slide each: how a web deck goes to people who present from
 * PowerPoint or Keynote. The slides are the deck as it looks, so nothing shifts on the way; their
 * text is part of the picture. Pure, so it runs in any window and is tested as it is.
 */

export interface IDeckSlidePicture {
	readonly png: Uint8Array;
}

export interface IDeckPptx {
	readonly title: string;
	/** The deck's own size in px; the slides take its shape. */
	readonly width: number;
	readonly height: number;
	readonly slides: readonly IDeckSlidePicture[];
}

/** PowerPoint's widescreen slide is 13.333 in wide: 12192000 EMU (914400 to the inch). */
const SLIDE_WIDTH_EMU = 12192000;

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const ROOT_NS = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function escapeXml(text: string): string {
	return text.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', '\'': '&apos;' }[c]!));
}

function relationships(items: readonly (readonly [id: string, type: string, target: string])[]): string {
	return `${XML}<Relationships xmlns="${NS_REL}">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join('')}</Relationships>`;
}

const THEME = `${XML}<a:theme xmlns:a="${NS_A}" name="Volt"><a:themeElements>`
	+ '<a:clrScheme name="Volt"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F1F1F"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>'
	+ ['4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'].map((color, i) => `<a:accent${i + 1}><a:srgbClr val="${color}"/></a:accent${i + 1}>`).join('')
	+ '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>'
	+ '<a:fontScheme name="Volt">' + ['major', 'minor'].map(kind => `<a:${kind}Font><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:${kind}Font>`).join('') + '</a:fontScheme>'
	+ '<a:fmtScheme name="Volt">'
	+ `<a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst>`
	+ `<a:lnStyleLst>${'<a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3)}</a:lnStyleLst>`
	+ `<a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>`
	+ `<a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst>`
	+ '</a:fmtScheme></a:themeElements></a:theme>';

/** The `.pptx` bytes: a blank master and layout, then a slide per picture, each picture filling its slide. */
export function buildDeckPptx(deck: IDeckPptx): Uint8Array {
	const cx = SLIDE_WIDTH_EMU;
	const cy = Math.round(SLIDE_WIDTH_EMU * deck.height / Math.max(1, deck.width));
	const count = deck.slides.length;
	const encoder = new TextEncoder();
	const text = (path: string, value: string): [string, Uint8Array] => [path, encoder.encode(value)];
	const slideIds = deck.slides.map((_, i) => i + 1);
	const files: [string, Uint8Array][] = [
		text('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
			+ '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
			+ `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentationml.presentation.main+xml"/>`
			+ `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.presentationml.slideMaster+xml"/>`
			+ `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.presentationml.slideLayout+xml"/>`
			+ `<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT}.theme+xml"/>`
			+ slideIds.map(n => `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="${CT}.presentationml.slide+xml"/>`).join('')
			+ '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
			+ `<Override PartName="/docProps/app.xml" ContentType="${CT}.extended-properties+xml"/></Types>`),
		text('_rels/.rels', relationships([
			['rId1', `${REL}/officeDocument`, 'ppt/presentation.xml'],
			['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'],
			['rId3', `${REL}/extended-properties`, 'docProps/app.xml'],
		])),
		text('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(deck.title)}</dc:title><dc:creator>Volt</dc:creator></cp:coreProperties>`),
		text('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Volt</Application><Slides>${count}</Slides></Properties>`),
		text('ppt/presentation.xml', `${XML}<p:presentation ${ROOT_NS} saveSubsetFonts="1">`
			+ '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
			+ `<p:sldIdLst>${slideIds.map(n => `<p:sldId id="${255 + n}" r:id="rId${n + 2}"/>`).join('')}</p:sldIdLst>`
			+ `<p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`),
		text('ppt/_rels/presentation.xml.rels', relationships([
			['rId1', `${REL}/slideMaster`, 'slideMasters/slideMaster1.xml'],
			['rId2', `${REL}/theme`, 'theme/theme1.xml'],
			...slideIds.map(n => [`rId${n + 2}`, `${REL}/slide`, `slides/slide${n}.xml`] as const),
		])),
		text('ppt/theme/theme1.xml', THEME),
		text('ppt/slideMasters/slideMaster1.xml', `${XML}<p:sldMaster ${ROOT_NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld>`
			+ '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
			+ '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>'),
		text('ppt/slideMasters/_rels/slideMaster1.xml.rels', relationships([
			['rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml'],
			['rId2', `${REL}/theme`, '../theme/theme1.xml'],
		])),
		text('ppt/slideLayouts/slideLayout1.xml', `${XML}<p:sldLayout ${ROOT_NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`),
		text('ppt/slideLayouts/_rels/slideLayout1.xml.rels', relationships([['rId1', `${REL}/slideMaster`, '../slideMasters/slideMaster1.xml']])),
	];
	for (const n of slideIds) {
		files.push(
			text(`ppt/slides/slide${n}.xml`, `${XML}<p:sld ${ROOT_NS}><p:cSld><p:spTree>${GROUP}`
				+ `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Slide ${n}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
				+ '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
				+ `<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
				+ '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'),
			text(`ppt/slides/_rels/slide${n}.xml.rels`, relationships([
				['rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml'],
				['rId2', `${REL}/image`, `../media/image${n}.png`],
			])),
			[`ppt/media/image${n}.png`, deck.slides[n - 1].png],
		);
	}
	return storedZip(files);
}

//#region Zip

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array): number {
	if (!crcTable) {
		crcTable = new Uint32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) {
				c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
			}
			crcTable[n] = c >>> 0;
		}
	}
	let crc = 0xFFFFFFFF;
	for (let i = 0; i < bytes.length; i++) {
		crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
	}
	return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** A zip with every file stored as it is: pictures don't shrink, and the XML is small. */
export function storedZip(files: readonly (readonly [name: string, bytes: Uint8Array])[]): Uint8Array {
	const encoder = new TextEncoder();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const [name, bytes] of files) {
		const path = encoder.encode(name);
		const crc = crc32(bytes);
		const local = new Uint8Array(30 + path.length);
		const l = new DataView(local.buffer);
		l.setUint32(0, 0x04034B50, true);
		l.setUint16(4, 20, true);
		l.setUint16(6, 0x0800, true); // names are UTF-8
		l.setUint16(8, 0, true); // stored
		l.setUint16(10, 0, true);
		l.setUint16(12, 0x21, true); // 1980-01-01
		l.setUint32(14, crc, true);
		l.setUint32(18, bytes.length, true);
		l.setUint32(22, bytes.length, true);
		l.setUint16(26, path.length, true);
		l.setUint16(28, 0, true);
		local.set(path, 30);
		const central = new Uint8Array(46 + path.length);
		const c = new DataView(central.buffer);
		c.setUint32(0, 0x02014B50, true);
		c.setUint16(4, 20, true);
		c.setUint16(6, 20, true);
		c.setUint16(8, 0x0800, true);
		c.setUint16(10, 0, true);
		c.setUint16(12, 0, true);
		c.setUint16(14, 0x21, true);
		c.setUint32(16, crc, true);
		c.setUint32(20, bytes.length, true);
		c.setUint32(24, bytes.length, true);
		c.setUint16(28, path.length, true);
		c.setUint32(42, offset, true);
		central.set(path, 46);
		locals.push(local, bytes);
		centrals.push(central);
		offset += local.length + bytes.length;
	}
	const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
	const end = new Uint8Array(22);
	const e = new DataView(end.buffer);
	e.setUint32(0, 0x06054B50, true);
	e.setUint16(8, files.length, true);
	e.setUint16(10, files.length, true);
	e.setUint32(12, centralSize, true);
	e.setUint32(16, offset, true);
	const out = new Uint8Array(offset + centralSize + end.length);
	let at = 0;
	for (const part of [...locals, ...centrals, end]) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

//#endregion
