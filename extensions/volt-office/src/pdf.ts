/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChevronDown, ChevronUp, MessageSquarePlus, Minus, Plus, type IconNode } from 'lucide';
import { svg } from './menu';
import { AnnotationMode, getDocument, PDFDocumentProxy, PDFPageProxy, TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { post } from './host';
import { pdfWorker } from './pdfWorker';
import type { OfficeAnchor, OfficePin, OfficeSelection } from './protocol';
import { boxOf, OfficeView, OpenOptions, shorten } from './view';

const asset = (path: string) => new URL(path, import.meta.url).href;

interface Page {
	readonly number: number;
	readonly element: HTMLElement;
	readonly width: number;
	readonly height: number;
	proxy?: PDFPageProxy;
	/** The zoom it was drawn at. */
	drawn?: number;
	cancel?: () => void;
}

/** As the other editors' toolbars (main.css). */
const BAR_HEIGHT = 32;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;

/** A PDF drawn by pdf.js: its text can be selected, and with Select on a click picks a line and a drag a region. */
export async function openPdf(root: HTMLElement, options: OpenOptions): Promise<OfficeView> {
	await pdfWorker();
	// eslint-disable-next-line local/code-no-dangerous-type-assertions
	const task = getDocument({
		data: options.bytes.slice(),
		cMapUrl: asset('./cmaps/'),
		cMapPacked: true,
		standardFontDataUrl: asset('./standard_fonts/'),
		wasmUrl: asset('./wasm/'),
		isEvalSupported: false,
	} as Parameters<typeof getDocument>[0]);
	const file: PDFDocumentProxy = await task.promise;

	root.className = 'pdf';
	root.tabIndex = 0;
	const pages: Page[] = [];
	const first = await file.getPage(1);
	const size = first.getViewport({ scale: 1 });
	for (let number = 1; number <= file.numPages; number++) {
		const element = document.createElement('div');
		element.className = 'page';
		element.dataset.page = String(number);
		root.append(element);
		pages.push({ number, element, width: size.width, height: size.height, ...(number === 1 ? { proxy: first } : {}) });
	}

	let zoom = 1;
	let fit = true;
	let pins: readonly OfficePin[] = [];
	const widest = () => Math.max(...pages.map(page => page.width));
	const fitZoom = () => Math.max(MIN_ZOOM, Math.min(2, (root.clientWidth - 32) / widest()));

	const layout = () => {
		for (const page of pages) {
			page.element.style.width = `${Math.floor(page.width * zoom)}px`;
			page.element.style.height = `${Math.floor(page.height * zoom)}px`;
			page.element.style.setProperty('--total-scale-factor', String(zoom));
		}
	};

	const drawPins = (page: Page) => {
		page.element.querySelectorAll('.mark.kept, .pin').forEach(element => element.remove());
		for (const pin of pins) {
			const box = placeOf(page, pin.anchor);
			if (!box) {
				continue;
			}
			const mark = document.createElement('div');
			mark.className = 'mark kept';
			place(mark, box);
			const button = document.createElement('button');
			button.className = 'pin';
			button.textContent = String(pin.number);
			button.style.left = `${box.x * 100}%`;
			button.style.top = `calc(${box.y * 100}% - 22px)`;
			button.addEventListener('click', () => post({ type: 'reveal-pin', number: pin.number }));
			page.element.append(mark, button);
		}
	};

	const draw = async (page: Page) => {
		if (page.drawn === zoom) {
			return;
		}
		page.cancel?.();
		page.drawn = zoom;
		const at = zoom;
		page.proxy ??= await file.getPage(page.number);
		const natural = page.proxy.getViewport({ scale: 1 });
		if (natural.width !== page.width || natural.height !== page.height) {
			Object.assign(page, { width: natural.width, height: natural.height });
			layout();
		}
		if (page.drawn !== at) {
			return;
		}
		const viewport = page.proxy.getViewport({ scale: at });
		const canvas = document.createElement('canvas');
		// Sharp on a dense screen, within what a canvas can hold.
		const ratio = Math.min(devicePixelRatio || 1, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
		canvas.width = Math.floor(viewport.width * ratio);
		canvas.height = Math.floor(viewport.height * ratio);
		const render = page.proxy.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0], annotationMode: AnnotationMode.ENABLE });
		const text = document.createElement('div');
		text.className = 'textLayer';
		const layer = new TextLayer({ textContentSource: page.proxy.streamTextContent(), container: text, viewport });
		page.cancel = () => {
			render.cancel();
			layer.cancel();
		};
		try {
			await Promise.all([render.promise, layer.render()]);
		} catch {
			return;
		}
		if (page.drawn !== at) {
			return;
		}
		const links = document.createElement('div');
		links.className = 'links';
		for (const annotation of await page.proxy.getAnnotations()) {
			if (annotation.subtype === 'Link' && annotation.url) {
				const [x1, y1] = viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]);
				const [x2, y2] = viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3]);
				const link = document.createElement('a');
				link.href = annotation.url;
				link.title = annotation.url;
				Object.assign(link.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` });
				links.append(link);
			}
		}
		page.element.replaceChildren(canvas, text, links);
		drawPins(page);
	};

	const release = (page: Page) => {
		page.cancel?.();
		page.drawn = undefined;
		page.element.replaceChildren();
	};

	const visible = new Set<Page>();
	const observer = new IntersectionObserver(entries => {
		for (const entry of entries) {
			const page = pages[Number((entry.target as HTMLElement).dataset.page) - 1];
			if (entry.isIntersecting) {
				visible.add(page);
				void draw(page);
			} else {
				visible.delete(page);
				release(page);
			}
		}
	}, { root, rootMargin: '100% 0px' });

	const current = () => {
		const middle = root.scrollTop + root.clientHeight / 2;
		return pages.findLast(page => page.element.offsetTop <= middle) ?? pages[0];
	};

	const setZoom = (next: number, keepFit = false) => {
		const page = current();
		const offset = (root.scrollTop - page.element.offsetTop) / (page.height * zoom);
		zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next));
		fit = keepFit;
		layout();
		root.scrollTop = page.element.offsetTop + offset * page.height * zoom;
		tellWhere();
		clearTimeout(redraw);
		redraw = setTimeout(() => visible.forEach(shown => void draw(shown)), 120);
	};
	let redraw: ReturnType<typeof setTimeout> | undefined;

	//#region The bar: page, zoom and the way to the agent

	const bar = document.createElement('div');
	bar.className = 'pdf-bar toolbar';
	bar.setAttribute('role', 'toolbar');
	const button = (what: IconNode | string, title: string, run: () => void, text?: string) => {
		const element = document.createElement('button');
		element.type = 'button';
		element.className = 'tool';
		element.title = title;
		element.setAttribute('aria-label', title);
		element.append(typeof what === 'string' ? what : svg(what), ...(text ? [Object.assign(document.createElement('span'), { className: 'text', textContent: text })] : []));
		element.addEventListener('click', run);
		return element;
	};
	const goTo = (number: number) => root.scrollTo({ top: pages[Math.max(1, Math.min(pages.length, number)) - 1].element.offsetTop - BAR_HEIGHT - 12 });
	const where = document.createElement('span');
	where.className = 'where';
	const percent = button('', 'Fit Width', () => setZoom(fitZoom(), true));
	percent.classList.add('percent');
	const line = document.createElement('span');
	line.className = 'line';
	const start = document.createElement('div');
	start.className = 'start';
	start.append(
		button(ChevronUp, 'Previous Page', () => goTo(current().number - 1)), button(ChevronDown, 'Next Page', () => goTo(current().number + 1)), where, line,
		button(Minus, 'Zoom Out', () => setZoom(zoom / 1.2)), percent, button(Plus, 'Zoom In', () => setZoom(zoom * 1.2)),
	);
	const end = document.createElement('div');
	end.className = 'end';
	end.append(button(MessageSquarePlus, 'Ask the Agent to Change This', () => {
		const page = current();
		const whole = { type: 'region' as const, page: page.number, x: 0, y: 0, w: 1, h: 1 };
		post({ type: 'ask', selection: { label: `Page ${page.number}`, quote: regionText(page, whole) || undefined, anchor: whole, at: boxOf(end.getBoundingClientRect()), picked: true } });
	}, 'Ask Agent'));
	bar.append(start, end);
	const tellWhere = () => {
		where.textContent = `${current().number} / ${pages.length}`;
		percent.textContent = `${Math.round(zoom * 100)}%`;
	};

	//#endregion

	//#region Picking

	type Box = { x: number; y: number; w: number; h: number };
	const place = (element: HTMLElement, box: Box) => Object.assign(element.style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });

	/** A rectangle on screen as fractions of `page`. */
	const within = (page: Page, rect: { left: number; top: number; right: number; bottom: number }): Box => {
		const frame = page.element.getBoundingClientRect();
		const clamp = (value: number) => Math.max(0, Math.min(1, value));
		const x = clamp((rect.left - frame.left) / frame.width);
		const y = clamp((rect.top - frame.top) / frame.height);
		return { x, y, w: clamp((rect.right - frame.left) / frame.width) - x, h: clamp((rect.bottom - frame.top) / frame.height) - y };
	};

	const spans = (page: Page) => [...page.element.querySelectorAll<HTMLElement>('.textLayer span:not(.markedContent)')].filter(span => span.textContent?.trim());

	/** The lines of the paragraph `span` belongs to: neighbours close above and below with the same size. */
	const paragraph = (page: Page, span: HTMLElement): HTMLElement[] => {
		const all = spans(page).map(element => ({ element, rect: element.getBoundingClientRect() }));
		const start = all.find(item => item.element === span)!;
		const taken = new Set([start]);
		let grew = true;
		while (grew) {
			grew = false;
			for (const item of all) {
				if (taken.has(item)) {
					continue;
				}
				for (const near of taken) {
					const same = Math.abs(item.rect.height - near.rect.height) < near.rect.height * 0.2;
					const overlap = Math.min(item.rect.right, near.rect.right) - Math.max(item.rect.left, near.rect.left) > 0;
					const gapY = Math.max(item.rect.top - near.rect.bottom, near.rect.top - item.rect.bottom);
					const gapX = Math.max(item.rect.left - near.rect.right, near.rect.left - item.rect.right);
					const line = Math.abs(item.rect.top - near.rect.top) < near.rect.height * 0.4 && gapX < near.rect.height * 1.2;
					if (same && ((overlap && gapY < near.rect.height * 0.55) || line)) {
						taken.add(item);
						grew = true;
						break;
					}
				}
			}
		}
		return all.filter(item => taken.has(item)).map(item => item.element);
	};

	const union = (elements: readonly HTMLElement[]) => {
		const rects = elements.map(element => element.getBoundingClientRect());
		return { left: Math.min(...rects.map(rect => rect.left)), top: Math.min(...rects.map(rect => rect.top)), right: Math.max(...rects.map(rect => rect.right)), bottom: Math.max(...rects.map(rect => rect.bottom)) };
	};

	/** The picture of a region, at twice its size, for the agent to see. */
	const picture = async (page: Page, box: Box): Promise<Uint8Array | undefined> => {
		const canvas = page.element.querySelector('canvas');
		if (!canvas) {
			return undefined;
		}
		const cut = document.createElement('canvas');
		cut.width = Math.max(1, Math.round(box.w * canvas.width));
		cut.height = Math.max(1, Math.round(box.h * canvas.height));
		cut.getContext('2d')!.drawImage(canvas, -Math.round(box.x * canvas.width), -Math.round(box.y * canvas.height));
		const blob = await new Promise<Blob | null>(resolve => cut.toBlob(resolve, 'image/png'));
		return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
	};

	const regionText = (page: Page, box: Box) => {
		const frame = page.element.getBoundingClientRect();
		return shorten(spans(page).filter(span => {
			const rect = span.getBoundingClientRect();
			const x = ((rect.left + rect.right) / 2 - frame.left) / frame.width;
			const y = ((rect.top + rect.bottom) / 2 - frame.top) / frame.height;
			return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
		}).map(span => span.textContent).join(' '), 700);
	};

	const pickRegion = async (page: Page, box: Box) => {
		const frame = page.element.getBoundingClientRect();
		const selection: OfficeSelection = {
			label: `Page ${page.number}`,
			quote: regionText(page, box) || undefined,
			anchor: { type: 'region', page: page.number, ...box },
			at: { x: frame.left + box.x * frame.width, y: frame.top + box.y * frame.height, w: box.w * frame.width, h: box.h * frame.height },
			picked: true,
			image: await picture(page, box),
		};
		post({ type: 'selection', selection });
	};

	let hover: HTMLElement | undefined;
	const clearHover = () => {
		hover?.remove();
		hover = undefined;
	};
	let drag: { page: Page; x: number; y: number; mark?: HTMLElement } | undefined;
	const pageAt = (target: EventTarget | null) => {
		const element = target instanceof Element ? target.closest<HTMLElement>('.page') : null;
		return element ? pages[Number(element.dataset.page) - 1] : undefined;
	};
	const spanAt = (x: number, y: number) => {
		const element = document.elementsFromPoint(x, y).find(candidate => candidate.matches('.textLayer span:not(.markedContent)'));
		return element instanceof HTMLElement && element.textContent?.trim() ? element : undefined;
	};

	root.addEventListener('pointerdown', event => {
		if ((event.target as Element).closest?.('.pin, .pdf-bar')) {
			return;
		}
		post({ type: 'selection', selection: null });
		const page = options.picking() && event.button === 0 ? pageAt(event.target) : undefined;
		if (page) {
			event.preventDefault();
			root.focus({ preventScroll: true });
			drag = { page, x: event.clientX, y: event.clientY };
			root.setPointerCapture(event.pointerId);
		}
	});
	root.addEventListener('pointermove', event => {
		if (!options.picking()) {
			return;
		}
		if (drag) {
			if (!drag.mark && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) {
				return;
			}
			clearHover();
			if (!drag.mark) {
				drag.mark = document.createElement('div');
				drag.mark.className = 'mark';
				drag.page.element.append(drag.mark);
			}
			place(drag.mark, within(drag.page, { left: Math.min(drag.x, event.clientX), top: Math.min(drag.y, event.clientY), right: Math.max(drag.x, event.clientX), bottom: Math.max(drag.y, event.clientY) }));
			return;
		}
		const page = pageAt(event.target);
		const span = page && spanAt(event.clientX, event.clientY);
		clearHover();
		if (page && span) {
			hover = document.createElement('div');
			hover.className = 'mark hover';
			place(hover, within(page, union(paragraph(page, span))));
			page.element.append(hover);
		}
	});
	root.addEventListener('pointerleave', clearHover);
	root.addEventListener('pointerup', event => {
		const done = drag;
		drag = undefined;
		if (!done) {
			return;
		}
		done.mark?.remove();
		const box = done.mark ? within(done.page, { left: Math.min(done.x, event.clientX), top: Math.min(done.y, event.clientY), right: Math.max(done.x, event.clientX), bottom: Math.max(done.y, event.clientY) }) : undefined;
		if (box && box.w > 0.01 && box.h > 0.004) {
			void pickRegion(done.page, box);
			return;
		}
		const span = spanAt(event.clientX, event.clientY);
		if (span) {
			void pickRegion(done.page, within(done.page, union(paragraph(done.page, span))));
		}
	});

	const onSelection = () => {
		if (options.picking()) {
			return;
		}
		const selected = document.getSelection();
		const quote = shorten(selected?.toString() ?? '', 700);
		if (!quote || !selected?.rangeCount) {
			post({ type: 'selection', selection: null });
			return;
		}
		const range = selected.getRangeAt(0);
		const page = pageAt(range.startContainer.parentElement);
		const rect = range.getBoundingClientRect();
		if (page && rect.width) {
			post({ type: 'selection', selection: { label: `Page ${page.number}`, quote, anchor: { type: 'region', page: page.number, ...within(page, rect) }, at: { x: rect.left, y: rect.top, w: rect.width, h: rect.height }, picked: false } });
		}
	};
	const onPointerUp = () => setTimeout(onSelection, 0);
	document.addEventListener('pointerup', onPointerUp);

	//#endregion

	const placeOf = (page: Page, anchor: OfficeAnchor): Box | undefined => anchor.type === 'region' && anchor.page === page.number ? anchor : undefined;

	const onKey = (event: KeyboardEvent) => {
		const mod = event.metaKey || event.ctrlKey;
		if (mod && (event.key === '=' || event.key === '+')) {
			setZoom(zoom * 1.2);
		} else if (mod && event.key === '-') {
			setZoom(zoom / 1.2);
		} else if (mod && event.key === '0') {
			setZoom(fitZoom(), true);
		} else if (!mod && event.key === 'ArrowRight') {
			goTo(current().number + 1);
		} else if (!mod && event.key === 'ArrowLeft') {
			goTo(current().number - 1);
		} else {
			return;
		}
		event.preventDefault();
	};
	root.addEventListener('keydown', onKey);
	root.addEventListener('wheel', event => {
		if (event.ctrlKey) {
			event.preventDefault();
			setZoom(zoom * Math.exp(-event.deltaY / 200));
		}
	}, { passive: false });
	root.addEventListener('scroll', tellWhere, { passive: true });
	const resize = new ResizeObserver(() => {
		if (fit && Math.abs(fitZoom() - zoom) > 0.005) {
			setZoom(fitZoom(), true);
		}
	});

	root.prepend(bar);
	zoom = fitZoom();
	layout();
	tellWhere();
	pages.forEach(page => observer.observe(page.element));
	resize.observe(root);

	return {
		pick: clearHover,
		pins(next) {
			pins = next;
			visible.forEach(drawPins);
		},
		reveal(anchor) {
			if (anchor.type !== 'region') {
				return;
			}
			const page = pages[anchor.page - 1];
			root.scrollTo({ top: page.element.offsetTop + anchor.y * page.height * zoom - root.clientHeight / 3 });
			const mark = document.createElement('div');
			mark.className = 'mark flash';
			place(mark, anchor);
			setTimeout(() => {
				page.element.append(mark);
				setTimeout(() => mark.remove(), 1100);
			}, 150);
		},
		dispose() {
			clearTimeout(redraw);
			observer.disconnect();
			resize.disconnect();
			document.removeEventListener('pointerup', onPointerUp);
			pages.forEach(page => page.cancel?.());
			void task.destroy();
		},
	};
}
