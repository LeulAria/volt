/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The `deck` step: an agent says what each slide is about and which kind it is; this sets it. One grid, one
// type scale, one accent, room to breathe; every figure, chart and line stays an object the user can edit.
// Before it, agents placed boxes by hand, and every deck looked like it.

import { pictureSize } from './pictureSize';
import { PptxHandler } from 'ooxml-core/pptx';
import type { PptxChartData, PptxElement, PptxEmbeddedFont, PptxSlide, TextSegment } from 'ooxml-core/pptx';
import { DECK_FONTS, deckFont } from './deckFonts';

const W = 1280;
const H = 720;
const M = 72;
const WIDE = W - 2 * M;

interface Look {
	readonly ground: string;
	readonly ink: string;
	readonly soft: string;
	readonly line: string;
	readonly panel: string;
	readonly accent: string;
	/** Type on the accent. */
	readonly on: string;
	readonly display: string;
	readonly text: string;
	/** Display type: how tight, how tall its lines, how large against the scale. */
	readonly tight: number;
	readonly leading: number;
	readonly grow: number;
}

const INTER = { display: 'Inter Tight Medium', text: 'Inter', tight: -0.04, leading: 1.02, grow: 1 };
const SERIF = { display: 'Instrument Serif', text: 'Inter', tight: -0.022, leading: 0.98, grow: 1.16 };

export const DECK_STYLES: Readonly<Record<string, Look>> = {
	paper: { ground: '#F8F7F4', ink: '#17171A', soft: '#6F6E6C', line: '#DEDBD4', panel: '#EFECE6', accent: '#E5532A', on: '#FFFFFF', ...INTER },
	noir: { ground: '#0B0B0D', ink: '#F5F3EF', soft: '#9A979B', line: '#2A2A2F', panel: '#17171A', accent: '#FFB05C', on: '#17110A', ...INTER },
	editorial: { ground: '#F3EDE2', ink: '#1E1A15', soft: '#786F62', line: '#D8CEBC', panel: '#E9E1D2', accent: '#A93B22', on: '#FFF8EE', ...SERIF },
	swiss: { ground: '#FFFFFF', ink: '#0B0B0C', soft: '#75777C', line: '#E2E3E6', panel: '#F3F4F6', accent: '#2747F5', on: '#FFFFFF', ...INTER },
	dusk: { ground: '#0D1128', ink: '#EFF1FF', soft: '#97A0C8', line: '#262D52', panel: '#161B3A', accent: '#9DB1FF', on: '#0D1128', ...SERIF },
};

export const DECK_LAYOUTS = ['cover', 'section', 'statement', 'number', 'split', 'points', 'chart', 'steps', 'compare', 'table', 'quote', 'grid', 'image', 'gallery', 'money', 'timeline', 'close'] as const;

interface ChartSpec { readonly type?: 'column' | 'bar' | 'line' | 'area' | 'doughnut'; readonly categories: readonly string[]; readonly series: readonly { readonly name: string; readonly values: readonly number[] }[]; readonly highlight?: number | string; readonly format?: string; readonly stacked?: boolean }
interface Item { readonly title?: string; readonly text?: string; readonly label?: string; readonly value?: number | string; readonly image?: string; readonly when?: string }
export interface SlideSpec {
	readonly layout: typeof DECK_LAYOUTS[number];
	readonly title?: string;
	readonly kicker?: string;
	readonly text?: string;
	readonly value?: string;
	readonly label?: string;
	readonly image?: string;
	readonly images?: readonly string[];
	readonly side?: 'left' | 'right';
	readonly points?: readonly string[];
	readonly items?: readonly Item[];
	readonly left?: { readonly title: string; readonly points: readonly string[] };
	readonly right?: { readonly title: string; readonly points: readonly string[] };
	readonly chart?: ChartSpec;
	readonly columns?: readonly string[];
	readonly rows?: readonly (readonly (string | number)[])[];
	readonly highlight?: number;
	readonly name?: string;
	readonly role?: string;
	readonly source?: string;
	readonly notes?: string;
	/** On the accent instead of the ground: for one or two slides that must land. */
	readonly accent?: boolean;
	/** On the opposite of the deck's ground: light in a dark deck, dark in a light one. */
	readonly invert?: boolean;
}
export interface DeckSpec {
	readonly style?: string;
	readonly accent?: string;
	readonly ground?: string;
	readonly ink?: string;
	readonly brand?: string;
	readonly date?: string;
	/** Embed the typefaces, so it looks the same on every computer. Default true. */
	readonly embed?: boolean;
	readonly slides: readonly SlideSpec[];
}

interface Box { x: number; y: number; w: number; h: number }
interface Type { size: number; font?: string; color?: string; track?: number; leading?: number; align?: 'left' | 'center' | 'right'; v?: 'top' | 'middle' | 'bottom'; bold?: boolean; least?: number; gap?: number; name?: string }

let ruler: OffscreenCanvasRenderingContext2D | undefined;
/** How wide text is, so it is set at a size that fits instead of spilling out of its box. */
function widthOf(text: string, size: number, font: string, track: number, bold = false): number {
	ruler ??= typeof OffscreenCanvas === 'undefined' ? undefined : new OffscreenCanvas(8, 8).getContext('2d') ?? undefined;
	const plain = text.replace(/\*/g, '');
	if (!ruler) {
		return plain.length * size * (0.52 + track);
	}
	ruler.font = `${bold ? '700 ' : ''}${size}px "${font}", Arial`;
	return ruler.measureText(plain).width + plain.length * size * track;
}

function linesOf(text: string, width: number, size: number, font: string, track: number, bold?: boolean): number {
	let count = 0;
	for (const paragraph of text.split('\n')) {
		let line = '';
		count++;
		for (const word of paragraph.split(/\s+/)) {
			const next = line ? `${line} ${word}` : word;
			if (line && widthOf(next, size, font, track, bold) > width) {
				count++;
				line = word;
			} else {
				line = next;
			}
		}
	}
	return count;
}

function mixed(a: string, b: string, k: number): string {
	const part = (hex: string, i: number) => parseInt(hex.replace('#', '').slice(i * 2, i * 2 + 2), 16);
	return `#${[0, 1, 2].map(i => Math.round(part(a, i) + (part(b, i) - part(a, i)) * k).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

const light = (hex: string) => { const [r, g, b] = [0, 1, 2].map(i => parseInt(hex.replace('#', '').slice(i * 2, i * 2 + 2), 16)); return r * 0.299 + g * 0.587 + b * 0.114 > 150; };

/** One slide being set. */
class Sheet {
	readonly elements: PptxElement[] = [];
	readonly warnings: string[] = [];
	/** The axes of each chart, set once the file knows the chart (see makeDeck). */
	readonly axes = new Map<string, NonNullable<PptxChartData['axes']>>();
	private count = 0;

	constructor(readonly look: Look, readonly number: number) { }

	private id(kind: string): string {
		return `s${this.number}-${kind}-${++this.count}`;
	}

	/** Text in a box. `*words*` take the accent. The size comes down to `least` when it would not fit. */
	text(value: string | undefined, box: Box, type: Type): { size: number; height: number } {
		if (!value) {
			return { size: 0, height: 0 };
		}
		const { look } = this, font = type.font ?? look.text, track = type.track ?? (font === look.display ? look.tight : -0.011), leading = type.leading ?? (font === look.display ? look.leading : 1.42);
		const least = type.least ?? Math.max(12, type.size * 0.62);
		let size = type.size, lines = linesOf(value, box.w, size, font, track, type.bold);
		const longest = () => Math.max(...value.split(/\s+/).map(word => widthOf(word, size, font, track, type.bold)));
		while ((lines * size * leading > box.h + size * 0.2 || longest() > box.w) && size > least) {
			size = Math.max(least, size - Math.max(1, size * 0.03));
			lines = linesOf(value, box.w, size, font, track, type.bold);
		}
		size = Math.round(size * 2) / 2;
		const height = lines * size * leading;
		if (height > box.h + size * 0.35) {
			this.warnings.push(`slide ${this.number}: "${value.replace(/\*/g, '').slice(0, 50)}" is too long for its place (${lines} lines): shorten it`);
		}
		const color = type.color ?? look.ink, style = { fontFamily: font, fontSize: size, color, bold: !!type.bold, characterSpacing: Math.round(track * size * 75), lineSpacing: leading / 1.2, align: type.align ?? 'left' as const };
		const segments: TextSegment[] = [];
		value.split('\n').forEach((paragraph, i) => {
			if (i) {
				segments.push({ text: '\n', style, isParagraphBreak: true });
			}
			for (const part of paragraph.split(/(\*[^*]+\*)/).filter(Boolean)) {
				segments.push(part.startsWith('*') && part.endsWith('*') && part.length > 2 ? { text: part.slice(1, -1), style: { ...style, color: look.accent } } : { text: part, style });
			}
		});
		this.elements.push({
			id: this.id('text'), name: type.name ?? 'Text', type: 'text', x: box.x, y: box.y, width: box.w, height: box.h, text: segments.map(segment => segment.text).join(''), textSegments: segments,
			textStyle: { ...style, vAlign: type.v ?? 'top', autoFit: false, autoFitMode: 'none', bodyInsetLeft: 0, bodyInsetTop: 0, bodyInsetRight: 0, bodyInsetBottom: 0, paragraphSpacingAfter: type.gap ?? 0 },
			shapeStyle: { fillMode: 'none' },
		} as PptxElement);
		return { size, height };
	}

	shape(kind: string, box: Box, fill: string | undefined, more: Record<string, unknown> = {}, name = 'Shape'): void {
		const { radius, stroke, ...style } = more as { radius?: number; stroke?: string };
		this.elements.push({
			id: this.id('shape'), name, type: 'shape', shapeType: kind, x: box.x, y: box.y, width: box.w, height: box.h,
			...(radius !== undefined ? { shapeAdjustments: { adj: Math.round(Math.min(0.5, radius / Math.min(box.w, box.h)) * 100000) } } : {}),
			shapeStyle: { ...(fill ? { fillMode: 'solid', fillColor: fill } : { fillMode: 'none' }), ...(stroke ? { strokeColor: stroke, strokeWidth: 1 } : { strokeFillMode: 'none', strokeWidth: 0 }), ...style },
		} as PptxElement);
	}

	rule(x: number, y: number, w: number, color = this.look.line, thick = 1): void {
		this.shape('rect', { x, y, w, h: thick }, color, {}, 'Line');
	}

	/** A picture that fills its frame, cut and never stretched. */
	picture(source: string | undefined, box: Box, radius = 0, name = 'Picture'): void {
		if (!source) {
			this.shape(radius ? 'roundRect' : 'rect', box, this.look.panel, radius ? { radius } : {}, name);
			return;
		}
		const size = pictureSize(source), wanted = box.w / box.h, own = size ? size.w / size.h : wanted, cutX = own > wanted ? (1 - wanted / own) / 2 : 0, cutY = own < wanted ? (1 - own / wanted) / 2 : 0;
		this.elements.push({
			id: this.id('image'), name, type: 'image', x: box.x, y: box.y, width: box.w, height: box.h, imageData: source, altText: name,
			cropLeft: cutX, cropRight: cutX, cropTop: cutY, cropBottom: cutY, ...(radius ? { shapeType: 'roundRect', shapeAdjustments: { adj: Math.round(radius / Math.min(box.w, box.h) * 100000) } } : {}),
		} as PptxElement);
	}

	/** The accent as light: a soft round glow, native and editable, where there is no picture. */
	glow(x: number, y: number, size: number, strength = 1): void {
		const { accent, ground } = this.look;
		this.elements.push({
			id: this.id('shape'), name: 'Glow', type: 'shape', shapeType: 'ellipse', x: x - size / 2, y: y - size / 2, width: size, height: size,
			shapeStyle: { fillMode: 'gradient', fillGradientType: 'radial', fillGradientPathType: 'circle', fillGradientFillToRect: { l: 0.5, t: 0.5, r: 0.5, b: 0.5 }, strokeFillMode: 'none', strokeWidth: 0, fillGradientStops: [{ color: mixed(accent, '#FFFFFF', light(ground) ? 0 : 0.35), position: 0, opacity: strength }, { color: accent, position: 34, opacity: 0.86 * strength }, { color: accent, position: 66, opacity: 0.26 * strength }, { color: accent, position: 100, opacity: 0 }] },
		} as PptxElement);
	}

	chart(spec: ChartSpec, box: Box): void {
		const { look } = this, kind = spec.type ?? 'column', flat = kind === 'column' || kind === 'bar', quiet = mixed(look.ink, look.ground, 0.74);
		const chosen = typeof spec.highlight === 'string' ? Math.max(spec.categories.indexOf(spec.highlight), spec.series.findIndex(series => series.name === spec.highlight)) : spec.highlight ?? (flat && spec.series.length === 1 ? spec.categories.length - 1 : 0);
		const many = spec.series.length > 1, tones = [look.accent, mixed(look.ink, look.ground, 0.35), mixed(look.ink, look.ground, 0.6), quiet];
		const label = { fontFamily: look.text, fontSize: 13, color: look.ink, bold: false };
		const format = spec.format ?? 'General';
		const data: PptxChartData = {
			chartType: kind === 'column' || kind === 'bar' ? 'bar' : kind, barDirection: kind === 'bar' ? 'bar' : 'col', categories: [...spec.categories], grouping: spec.stacked ? 'stacked' : 'clustered', barGapWidth: many ? 70 : 58, barOverlap: spec.stacked ? 100 : many ? -6 : 0, varyColors: kind === 'doughnut', doughnutHoleSize: 68,
			series: spec.series.map((series, i) => {
				const color = many ? tones[(i - chosen + spec.series.length) % spec.series.length] ?? quiet : look.accent;
				return {
					name: series.name, values: [...series.values], color, numberFormat: format,
					...(flat && !many ? { dataPoints: series.values.map((_, idx) => ({ idx, spPr: { fillColor: idx === chosen ? look.accent : quiet } })) } : {}),
					...(kind === 'doughnut' ? { dataPoints: series.values.map((_, idx) => ({ idx, spPr: { fillColor: idx === chosen ? look.accent : mixed(look.ink, look.ground, 0.45 + 0.14 * idx), strokeColor: look.ground, strokeWidth: 3 } })) } : {}),
					...(kind === 'line' ? { lineWidth: i === chosen || !many ? 3.5 : 2, smooth: false, marker: { symbol: 'none' as const } } : {}),
					...(kind === 'line' || kind === 'area' ? { dataLabels: [{ idx: series.values.length - 1, showValue: true, position: 'r' as const, txPr: { ...label, bold: true, color } }] } : {}),
					dataLabelOptions: flat || kind === 'doughnut' ? { showValue: true, position: kind === 'doughnut' ? 'bestFit' as const : spec.stacked ? 'ctr' as const : 'outEnd' as const, numberFormat: format, txPr: { ...label, fontSize: 14, bold: true, color: spec.stacked ? look.on : look.ink } } : undefined,
				} as PptxChartData['series'][number];
			}),
			style: { hasLegend: many || kind === 'doughnut', legendPosition: kind === 'doughnut' ? 'r' : 't', legendTextStyle: { ...label, color: look.soft }, textStyle: label, hasTitle: false, hasGridlines: false, hasDataLabels: flat || kind === 'doughnut' },
		};
		const axes: NonNullable<PptxChartData['axes']> = kind === 'doughnut' ? [] : [
			{ axisType: 'catAx', axPos: kind === 'bar' ? 'l' : 'b', fontFamily: look.text, fontSize: 13, fontColor: look.soft, majorGridlines: false, spPr: { strokeColor: look.line, strokeWidth: 1 }, ...(kind === 'bar' ? { orientation: 'maxMin' as const } : {}) },
			{ axisType: 'valAx', axPos: kind === 'bar' ? 'b' : 'l', deleted: flat, fontFamily: look.text, fontSize: 12, fontColor: look.soft, majorGridlines: !flat, ...(flat ? {} : { majorGridlinesSpPr: { strokeColor: look.line, strokeWidth: 0.75 } }), spPr: { lineNoFill: true }, numFmt: { formatCode: format, sourceLinked: false }, ...(flat ? { min: 0 } : {}) },
		];
		const id = this.id('chart');
		this.axes.set(id, axes);
		this.elements.push({ id, name: id, type: 'chart', x: box.x, y: box.y, width: box.w, height: box.h, chartData: data } as PptxElement);
	}
}

function set(slide: SlideSpec, index: number, total: number, deck: DeckSpec, base: Look): { slide: Partial<PptxSlide>; sheet: Sheet } {
	const other = light(base.ground) ? { ground: base.ink, ink: base.ground, soft: mixed(base.ground, base.ink, 0.42), line: mixed(base.ground, base.ink, 0.82), panel: mixed(base.ground, base.ink, 0.9) } : { ground: '#F6F4EF', ink: '#141416', soft: '#6E6C6A', line: '#DAD7D0', panel: '#EBE8E1' };
	const look: Look = slide.accent ? { ...base, ground: base.accent, ink: base.on, soft: mixed(base.on, base.accent, 0.3), line: mixed(base.on, base.accent, 0.7), panel: mixed(base.on, base.accent, 0.88), accent: base.on, on: base.accent } : slide.invert ? { ...base, ...other } : base;
	const s = new Sheet(look, index + 1), { display } = look, big = (size: number) => size * look.grow;
	const title = (width = WIDE * 0.86, y = 88, h = 118, size = 54) => s.text(slide.title, { x: M, y, w: width, h }, { size: big(size), font: display, name: 'Title', least: big(32) });
	const kicker = (x = M, y = 56) => s.text(slide.kicker, { x, y, w: 520, h: 18 }, { size: 13, color: look.accent === base.on ? look.ink : look.accent, bold: true, track: 0, name: 'Kicker' });
	const plain = !['cover', 'image', 'section', 'close'].includes(slide.layout);

	switch (slide.layout) {
		case 'cover': {
			if (slide.image) {
				// The picture has its own half: the title never lies on its subject.
				s.picture(slide.image, { x: 600, y: 0, w: W - 600, h: H }, 0, 'Cover picture');
			} else {
				s.glow(W - 210, 300, 980, light(look.ground) ? 0.9 : 1);
			}
			s.text(deck.brand, { x: M, y: 60, w: 500, h: 28 }, { size: 20, bold: true, track: -0.02, name: 'Brand' });
			const head = s.text(slide.title, { x: M, y: 210, w: slide.image ? 490 : 800, h: 270 }, { size: big(slide.image ? 84 : 100), font: display, v: 'bottom', name: 'Title', least: big(54) });
			s.text(slide.text, { x: M, y: 510, w: slide.image ? 430 : 560, h: 90 }, { size: 22, color: look.soft, leading: 1.35, name: 'Subtitle' });
			s.text([slide.label, deck.date].filter(Boolean).join('   '), { x: M, y: H - 78, w: 700, h: 20 }, { size: 14, color: look.soft });
			void head;
			break;
		}
		case 'section': {
			s.text(slide.value ?? String(index).padStart(2, '0'), { x: M, y: 64, w: 300, h: 40 }, { size: 20, bold: true, color: look.accent, name: 'Number' });
			s.text(slide.title, { x: M, y: 250, w: 980, h: 330 }, { size: big(104), font: display, v: 'bottom', name: 'Title', least: big(60) });
			s.text(slide.text, { x: M, y: 604, w: 620, h: 52 }, { size: 19, color: look.soft });
			break;
		}
		case 'statement': {
			kicker();
			s.text(slide.title ?? slide.text, { x: M, y: 150, w: 1070, h: 390 }, { size: big(76), font: display, v: 'middle', name: 'Title', least: big(44), leading: look.leading + 0.02 });
			s.text(slide.title ? slide.text : undefined, { x: M, y: 566, w: 680, h: 60 }, { size: 19, color: look.soft });
			break;
		}
		case 'number': {
			kicker();
			title(WIDE * (slide.image ? 0.5 : 0.8));
			const w = slide.image ? 600 : WIDE;
			s.text(slide.value, { x: M - 6, y: 236, w, h: 250 }, { size: big(236), font: display, color: look.accent, v: 'bottom', track: -0.055, leading: 0.95, name: 'Figure', least: 110 });
			s.text(slide.label, { x: M, y: 508, w: slide.image ? 520 : 620, h: 92 }, { size: 24, leading: 1.32, name: 'Meaning' });
			if (slide.image) {
				s.picture(slide.image, { x: 760, y: 0, w: W - 760, h: H });
			} else if (slide.items?.length) {
				slide.items.slice(0, 3).forEach((item, i) => {
					const y = 508 - (Math.min(3, slide.items!.length) - 1 - i) * 92;
					s.rule(860, y - 16, W - M - 860);
					s.text(String(item.value ?? item.title ?? ''), { x: 860, y, w: 150, h: 44 }, { size: big(32), font: display });
					s.text(item.label ?? item.text, { x: 1010, y: y + 4, w: W - M - 1010, h: 48 }, { size: 15, color: look.soft, leading: 1.36 });
				});
			}
			break;
		}
		case 'split': {
			const right = slide.side !== 'left', pw = 560, tx = right ? M : pw + 64, tw = W - pw - 64 - M;
			s.picture(slide.image, { x: right ? W - pw : 0, y: 0, w: pw, h: H });
			kicker(tx);
			const head = s.text(slide.title, { x: tx, y: 92, w: tw, h: 210 }, { size: big(50), font: display, name: 'Title', least: big(32) });
			let y = Math.max(330, 92 + head.height + 44);
			if (slide.text) {
				y += s.text(slide.text, { x: tx, y, w: tw - 20, h: slide.points ? 110 : 250 }, { size: 20, color: look.soft, leading: 1.5 }).height + 26;
			}
			slide.points?.slice(0, 5).forEach(point => {
				s.rule(tx, y, tw - 20);
				y += s.text(point, { x: tx, y: y + 14, w: tw - 20, h: 58 }, { size: 18, leading: 1.38 }).height + 30;
			});
			break;
		}
		case 'points': {
			kicker();
			// The title holds the left, the points the right: a page is read across, not down a list.
			s.text(slide.title, { x: M, y: 92, w: 430, h: 420 }, { size: big(50), font: display, name: 'Title', least: big(32) });
			s.text(slide.text, { x: M, y: 560, w: 400, h: 90 }, { size: 16, color: look.soft });
			const list = slide.items ?? slide.points?.map(text => ({ title: text } as Item)) ?? [], step = Math.min(150, (H - 92 - 84) / Math.max(1, list.length));
			list.slice(0, 6).forEach((item, i) => {
				const y = 96 + i * step;
				s.rule(584, y, W - M - 584);
				s.text(String(i + 1), { x: 584, y: y + 18, w: 40, h: 24 }, { size: 15, color: look.accent, bold: true });
				const head = s.text(item.title, { x: 636, y: y + 14, w: W - M - 636, h: item.text ? 34 : step - 26 }, { size: item.text ? 22 : 23, bold: false, leading: 1.3, least: 17 });
				s.text(item.text, { x: 636, y: y + 20 + head.height, w: W - M - 676, h: step - 36 - head.height }, { size: 16, color: look.soft, leading: 1.42 });
			});
			break;
		}
		case 'chart': {
			kicker();
			title();
			const side = !!(slide.text || slide.value);
			if (slide.chart) {
				s.chart(slide.chart, { x: M - 10, y: 214, w: side ? 770 : WIDE + 20, h: 412 });
			}
			if (side) {
				s.text(slide.value, { x: 900, y: 230, w: W - M - 900, h: 96 }, { size: big(84), font: display, color: look.accent, track: -0.05, name: 'Figure' });
				s.text(slide.label, { x: 900, y: slide.value ? 336 : 236, w: W - M - 900, h: 54 }, { size: 18, leading: 1.35 });
				s.text(slide.text, { x: 900, y: slide.value ? 416 : 250, w: W - M - 900, h: 190 }, { size: 17, color: look.soft, leading: 1.5 });
			}
			break;
		}
		case 'steps': {
			kicker();
			title();
			const list = (slide.items ?? []).slice(0, 5), gap = 28, w = (WIDE - gap * (list.length - 1)) / Math.max(1, list.length), pictures = list.some(item => item.image), top = pictures ? 226 : 300;
			list.forEach((item, i) => {
				const x = M + i * (w + gap), y = pictures ? top + 216 : top;
				if (pictures) {
					s.picture(item.image, { x, y: top, w, h: 190 }, 10);
				}
				const on = i === (slide.highlight ?? -1);
				s.rule(x, y, w, on ? look.accent : look.line, on ? 3 : 1);
				if (pictures) {
					s.text(item.when ?? String(i + 1), { x, y: y + 16, w, h: 22 }, { size: 14, bold: true, color: look.accent });
				} else {
					s.text(String(i + 1), { x, y: y + 22, w: 120, h: 84 }, { size: big(76), font: display, color: on ? look.accent : mixed(look.ink, look.ground, 0.62) });
					s.text(item.when, { x, y: y + 124, w, h: 22 }, { size: 15, bold: true, color: look.accent });
				}
				const at = y + (pictures ? 46 : item.when ? 154 : 126);
				const head = s.text(item.title, { x, y: at, w: w - 8, h: 70 }, { size: big(pictures ? 27 : 32), font: display, leading: 1.1, least: 20 });
				s.text(item.text, { x, y: at + head.height + 12, w: w - 14, h: H - 70 - (at + head.height + 12) }, { size: pictures ? 16 : 18, color: look.soft, leading: 1.45, least: 13 });
			});
			break;
		}
		case 'timeline': {
			kicker();
			title();
			const list = (slide.items ?? []).slice(0, 6), w = WIDE / Math.max(1, list.length), y = 400;
			s.rule(M, y, WIDE, look.line, 2);
			list.forEach((item, i) => {
				const x = M + i * w, now = i === (slide.highlight ?? 0);
				s.shape('ellipse', { x: x - (now ? 2 : 0), y: y - (now ? 8 : 5), w: now ? 18 : 12, h: now ? 18 : 12 }, now ? look.accent : look.ground, now ? {} : { stroke: look.soft }, 'Point');
				s.text(item.when, { x, y: y - 84, w: w - 24, h: 44 }, { size: big(30), font: display, color: now ? look.accent : look.ink, v: 'bottom' });
				const head = s.text(item.title, { x, y: y + 34, w: w - 28, h: 50 }, { size: 18, bold: true, leading: 1.3, least: 14 });
				s.text(item.text, { x, y: y + 44 + head.height, w: w - 28, h: 120 }, { size: 15, color: look.soft, leading: 1.45, least: 12 });
			});
			break;
		}
		case 'compare': {
			kicker();
			title();
			const w = (WIDE - 24) / 2;
			[slide.left, slide.right].forEach((part, i) => {
				if (!part) { return; }
				const x = M + i * (w + 24), strong = i === (slide.highlight ?? 1), ink = strong ? look.on : look.ink;
				s.shape('roundRect', { x, y: 220, w, h: 410 }, strong ? look.accent : look.panel, { radius: 16 }, 'Panel');
				s.text(part.title, { x: x + 34, y: 252, w: w - 68, h: 60 }, { size: big(40), font: display, color: ink });
				// The points share the height that is left, so a short list is large and not lost.
				const list = part.points.slice(0, 5), each = Math.min(92, 280 / Math.max(1, list.length));
				list.forEach((point, n) => {
					const y = 630 - 14 - (list.length - n) * each;
					s.rule(x + 34, y, w - 68, mixed(ink, strong ? look.accent : look.panel, 0.78));
					s.text(point, { x: x + 34, y, w: w - 68, h: each }, { size: Math.min(23, each * 0.29), color: ink, leading: 1.3, v: 'middle' });
				});
			});
			break;
		}
		case 'table': {
			kicker();
			title();
			// Real rules and type instead of a grid of boxes; every cell is its own text.
			const columns = slide.columns ?? [], rows = slide.rows ?? [], first = columns.length > 4 ? 0.3 : 0.36, wide = (i: number) => (i ? WIDE * (1 - first) / Math.max(1, columns.length - 1) : WIDE * first), left = (i: number) => M + (i ? WIDE * first + (i - 1) * wide(1) : 0);
			const tall = Math.min(82, (H - 226 - 86 - 34) / Math.max(1, rows.length));
			columns.forEach((column, i) => s.text(column, { x: left(i), y: 226, w: wide(i) - 14, h: 22 }, { size: 13.5, color: look.soft, align: i ? 'right' : 'left' }));
			rows.forEach((row, r) => {
				const y = 258 + r * tall, on = r === slide.highlight;
				if (on) { s.shape('roundRect', { x: M - 16, y: y + 1, w: WIDE + 32, h: tall }, look.panel, { radius: 8 }, 'Highlight'); }
				s.rule(M, y, WIDE);
				row.forEach((value, i) => s.text(String(value), { x: left(i), y, w: wide(i) - (i ? 14 : 8), h: tall }, { size: Math.min(21, tall * 0.34), v: 'middle', align: i ? 'right' : 'left', bold: on || !i, color: on && i ? look.accent : look.ink, least: 12 }));
			});
			break;
		}
		case 'quote': {
			const w = slide.image ? 660 : 1040;
			if (slide.image) { s.picture(slide.image, { x: W - 460, y: 0, w: 460, h: H }); }
			s.text('\u201c', { x: M - 8, y: 60, w: 120, h: 130 }, { size: big(150), font: display, color: look.accent, leading: 1 });
			s.text(slide.text ?? slide.title, { x: M, y: 176, w, h: 350 }, { size: big(64), font: display, leading: look.leading + 0.08, least: big(30), name: 'Quote' });
			s.text([slide.name, slide.role].filter(Boolean).join('\n'), { x: M, y: 560, w, h: 60 }, { size: 17, color: look.soft, leading: 1.45 });
			break;
		}
		case 'grid': {
			kicker();
			title();
			const list = (slide.items ?? []).slice(0, 6), across = list.length === 4 ? 2 : Math.min(3, list.length), down = Math.ceil(list.length / Math.max(1, across)), gap = 16, w = (WIDE - gap * (across - 1)) / Math.max(1, across), h = (H - 214 - 76 - gap * (down - 1)) / Math.max(1, down);
			list.forEach((item, i) => {
				const x = M + (i % across) * (w + gap), y = 214 + Math.floor(i / across) * (h + gap), on = i === slide.highlight, ink = on ? look.on : look.ink, picture = item.image ? h * 0.56 : 0;
				s.shape('roundRect', { x, y, w, h }, on ? look.accent : look.panel, { radius: 14 }, 'Panel');
				if (item.image) { s.picture(item.image, { x, y, w, h: picture }, 14); }
				if (item.value !== undefined) {
					s.text(String(item.value), { x: x + 24, y: y + 20 + picture, w: w - 48, h: 64 }, { size: big(52), font: display, color: on ? ink : look.accent, track: -0.045 });
				}
				const at = y + picture + (item.value !== undefined ? 92 : 24), tall = h - picture > 240;
				// The title keeps the top, the text the foot: a tall panel is composed, not half empty.
				const head = s.text(item.title ?? item.label, { x: x + 24, y: at, w: w - 48, h: tall ? 130 : 58 }, tall ? { size: big(34), font: display, color: ink, leading: 1.08, least: 22 } : { size: 20, bold: true, color: ink, leading: 1.25, least: 15 });
				const under = at + head.height + 8;
				s.text(item.text, { x: x + 24, y: under, w: w - 68, h: y + h - 22 - under }, { size: tall ? 18 : 15.5, color: on ? mixed(look.on, look.accent, 0.22) : look.soft, leading: 1.42, least: 12, v: tall ? 'bottom' : 'top' });
			});
			break;
		}
		case 'image': {
			s.picture(slide.image, { x: 0, y: 0, w: W, h: H }, 0, 'Picture');
			if (slide.title) {
				s.elements.push({ id: `s${index + 1}-shade`, name: 'Shade', type: 'shape', shapeType: 'rect', x: 0, y: H * 0.42, width: W, height: H * 0.58, shapeStyle: { fillMode: 'gradient', fillGradientType: 'linear', fillGradientAngle: 90, strokeFillMode: 'none', strokeWidth: 0, fillGradientStops: [{ color: '#000000', position: 0, opacity: 0 }, { color: '#000000', position: 100, opacity: 0.72 }] } } as PptxElement);
				s.text(slide.title, { x: M, y: 480, w: 920, h: 130 }, { size: big(60), font: display, color: '#FFFFFF', v: 'bottom', name: 'Title', least: big(38) });
				s.text(slide.text, { x: M, y: 626, w: 760, h: 28 }, { size: 17, color: '#D9D7D4' });
			}
			break;
		}
		case 'gallery': {
			kicker();
			title();
			const list = (slide.images ?? slide.items?.map(item => item.image ?? '') ?? []).slice(0, 4), gap = 16, h = H - 214 - 84;
			// The first is the large one: equal tiles are a contact sheet.
			const w0 = list.length > 1 ? WIDE * 0.56 : WIDE, w1 = WIDE - w0 - gap, rest = list.slice(1);
			s.picture(list[0], { x: M, y: 214, w: w0, h }, 12);
			rest.forEach((image, i) => { const hh = (h - gap * (rest.length - 1)) / rest.length; s.picture(image, { x: M + w0 + gap, y: 214 + i * (hh + gap), w: w1, h: hh }, 12); });
			break;
		}
		case 'money': {
			kicker();
			title();
			const list = (slide.items ?? []).slice(0, 5), number = (value: unknown) => Number(String(value ?? '').replace(/[^\d.-]/g, '')) || 0, sum = list.reduce((total, item) => total + number(item.value), 0) || 1;
			s.text(slide.value, { x: M - 4, y: 214, w: 700, h: 120 }, { size: big(112), font: display, color: look.accent, track: -0.05, v: 'bottom', name: 'Figure' });
			s.text(slide.label, { x: M, y: 346, w: 700, h: 28 }, { size: 18, color: look.soft });
			let x = M;
			const tones = [look.accent, mixed(look.accent, look.ground, 0.34), mixed(look.accent, look.ground, 0.56), mixed(look.accent, look.ground, 0.72), mixed(look.accent, look.ground, 0.84)];
			const each = WIDE / Math.max(1, list.length);
			list.forEach((item, i) => {
				const w = (WIDE - 4 * (list.length - 1)) * number(item.value) / sum;
				s.shape('rect', { x, y: 412, w, h: 52 }, tones[i], {}, item.title ?? 'Part');
				x += w + 4;
				const lx = M + i * each;
				s.shape('rect', { x: lx, y: 498, w: 12, h: 12 }, tones[i], {}, 'Key');
				s.text(`${typeof item.value === 'number' ? `${Math.round(item.value / sum * 100)}%` : item.value}`, { x: lx + 22, y: 488, w: each - 40, h: 32 }, { size: big(27), font: display });
				s.text(item.title ?? item.label, { x: lx + 22, y: 526, w: each - 44, h: 24 }, { size: 16, bold: true, least: 13 });
				s.text(item.text, { x: lx + 22, y: 552, w: each - 44, h: 66 }, { size: 14, color: look.soft, leading: 1.4, least: 12 });
			});
			break;
		}
		case 'close': {
			if (slide.image) { s.picture(slide.image, { x: 640, y: 0, w: W - 640, h: H }); } else { s.glow(W - 120, H - 40, 900, 0.9); }
			s.text(deck.brand, { x: M, y: 60, w: 500, h: 28 }, { size: 20, bold: true, track: -0.02 });
			s.text(slide.title, { x: M, y: 200, w: slide.image ? 520 : 820, h: 280 }, { size: big(88), font: display, v: 'bottom', name: 'Title', least: big(50) });
			s.text(slide.text ?? slide.points?.join('\n'), { x: M, y: 512, w: 520, h: 120 }, { size: 20, color: look.soft, leading: 1.5 });
			break;
		}
	}
	if (plain) {
		const dark = look.soft;
		const covered = !!slide.image && (slide.layout === 'number' || slide.layout === 'quote' || (slide.layout === 'split' && slide.side !== 'left'));
		s.text(slide.source, { x: slide.layout === 'split' && slide.side === 'left' ? 624 : M, y: H - 50, w: covered ? 560 : 940, h: 18 }, { size: 12, color: dark, least: 11, name: 'Source' });
		s.text(covered ? undefined : String(index + 1), { x: W - M - 60, y: H - 50, w: 60, h: 18 }, { size: 12, color: dark, align: 'right', name: 'Page' });
		if (!slide.source && deck.brand && !(slide.layout === 'split' && slide.side === 'left')) { s.text(deck.brand, { x: M, y: H - 50, w: 400, h: 18 }, { size: 12, color: dark, name: 'Brand' }); }
	}
	void total;
	return { slide: { elements: s.elements, backgroundColor: look.ground, notes: slide.notes, transition: { type: 'fade', durationMs: 450, advanceOnClick: true } } as Partial<PptxSlide>, sheet: s };
}

/** Makes the whole deck. Answers the file and what does not fit, by slide. */
export async function makeDeck(spec: DeckSpec): Promise<{ readonly bytes: Uint8Array; readonly said: string }> {
	const style = DECK_STYLES[spec.style ?? 'paper'];
	if (!style) {
		throw new Error(`there is no style "${spec.style}". Styles: ${Object.keys(DECK_STYLES).join(', ')}`);
	}
	if (!Array.isArray(spec.slides) || !spec.slides.length) {
		throw new Error('slides is a list of { layout, title, ... }');
	}
	const wrong = spec.slides.findIndex(slide => !DECK_LAYOUTS.includes(slide.layout));
	if (wrong >= 0) {
		throw new Error(`slide ${wrong + 1}: there is no layout "${spec.slides[wrong].layout}". Layouts: ${DECK_LAYOUTS.join(', ')}`);
	}
	const hex = (value: string | undefined) => value && /^#?[0-9a-f]{6}$/i.test(value) ? `#${value.replace('#', '')}`.toUpperCase() : undefined;
	const accent = hex(spec.accent) ?? style.accent, ground = hex(spec.ground) ?? style.ground, ink = hex(spec.ink) ?? (spec.ground ? light(ground) ? '#151517' : '#F5F3EF' : style.ink);
	const base: Look = { ...style, accent, ground, ink, on: spec.accent ? light(accent) ? '#141210' : '#FFFFFF' : style.on, ...(spec.ground || spec.ink ? { soft: mixed(ink, ground, 0.42), line: mixed(ink, ground, 0.84), panel: mixed(ink, ground, 0.93) } : {}) };
	const fonts = [...new Set([base.display, base.text])];
	await Promise.all(fonts.map(font => deckFont(font)));
	const { handler, data, createSlide } = await PptxHandler.createBlank({
		title: spec.brand ?? spec.slides[0].title ?? 'Presentation',
		theme: { colors: { dk1: ink, lt1: ground, dk2: base.soft, lt2: base.panel, accent1: accent, accent2: mixed(ink, ground, 0.35), accent3: mixed(accent, ground, 0.4), accent4: mixed(ink, ground, 0.6), accent5: mixed(accent, ink, 0.4), accent6: base.line }, fonts: { majorFont: base.display, minorFont: base.text } },
	} as Parameters<typeof PptxHandler.createBlank>[0]);
	const warnings: string[] = [], axes = new Map<string, NonNullable<PptxChartData['axes']>>();
	data.slides.length = 0;
	spec.slides.forEach((slide, i) => {
		const made = set(slide, i, spec.slides.length, spec, base);
		warnings.push(...made.sheet.warnings);
		made.sheet.axes.forEach((list, id) => axes.set(id, list));
		data.slides.push(Object.assign(createSlide('Blank').build(), made.slide));
	});
	const embedded: PptxEmbeddedFont[] = spec.embed === false ? [] : (await Promise.all(fonts.flatMap(font => DECK_FONTS.filter(face => face.family === font).map(face => deckFont(font, face.bold))))).filter((font): font is PptxEmbeddedFont => !!font);
	let bytes = await handler.save(data.slides, embedded.length ? { embeddedFonts: embedded } : undefined);
	if (axes.size) {
		// A new chart gets its axes from the writer; styled ones at that point make it fall back to an older one.
		const again = new PptxHandler(), read = await again.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
		for (const slide of read.slides) {
			for (const element of slide.elements) {
				const wanted = element.type === 'chart' && element.name ? axes.get(element.name) : undefined;
				if (wanted && element.type === 'chart') {
					element.chartData?.axes?.forEach(axis => Object.assign(axis, wanted.find(candidate => candidate.axisType === axis.axisType)));
					slide.isDirty = true;
				}
			}
		}
		bytes = await again.save(read.slides);
	}
	return { bytes, said: [`${spec.slides.length} slides in "${spec.style ?? 'paper'}": ${spec.slides.map((slide, i) => `${i + 1} ${slide.layout}`).join(', ')}.`, ...warnings.slice(0, 12), ...(embedded.length ? [`${fonts.join(' and ')} travel inside the file.`] : [])].join('\n') };
}
