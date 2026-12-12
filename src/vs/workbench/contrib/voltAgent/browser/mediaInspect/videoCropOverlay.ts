/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IVideoCrop, MIN_VIDEO_CROP } from '../../../../services/voltRuntime/common/tools/videoEdit.js';

const FULL: IVideoCrop = { x: 0, y: 0, w: 1, h: 1 };

/** The eight handles: which edges each one moves (-1: left or top, 1: right or bottom). */
const HANDLES: readonly { readonly name: string; readonly dx: -1 | 0 | 1; readonly dy: -1 | 0 | 1 }[] = [
	{ name: 'nw', dx: -1, dy: -1 }, { name: 'n', dx: 0, dy: -1 }, { name: 'ne', dx: 1, dy: -1 }, { name: 'e', dx: 1, dy: 0 },
	{ name: 'se', dx: 1, dy: 1 }, { name: 's', dx: 0, dy: 1 }, { name: 'sw', dx: -1, dy: 1 }, { name: 'w', dx: -1, dy: 0 },
];

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * The largest rectangle of pixel shape `ratio` (width over height) that fits a picture of shape
 * `pictureRatio`, centred, in 0..1 of the picture.
 */
export function centeredVideoCrop(ratio: number, pictureRatio: number): IVideoCrop {
	// In 0..1 units a pixel-square shape is `ratio / pictureRatio` wide per unit of height.
	const shape = ratio / pictureRatio;
	const w = shape >= 1 ? 1 : shape;
	const h = shape >= 1 ? 1 / shape : 1;
	return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/**
 * A crop after its handle (`dx`, `dy`; 0, 0 moves the whole rectangle) was dragged by `moveX`,
 * `moveY` (0..1 of the picture). With `ratio` (pixels, width over height) the shape is kept; the
 * rectangle stays inside the picture and never gets thinner than the smallest crop.
 */
export function dragVideoCrop(start: IVideoCrop, dx: -1 | 0 | 1, dy: -1 | 0 | 1, moveX: number, moveY: number, ratio: number | undefined, pictureRatio: number): IVideoCrop {
	if (dx === 0 && dy === 0) {
		return { ...start, x: clamp(start.x + moveX, 0, 1 - start.w), y: clamp(start.y + moveY, 0, 1 - start.h) };
	}
	let left = start.x;
	let top = start.y;
	let right = start.x + start.w;
	let bottom = start.y + start.h;
	if (dx === -1) {
		left = clamp(left + moveX, 0, right - MIN_VIDEO_CROP);
	} else if (dx === 1) {
		right = clamp(right + moveX, left + MIN_VIDEO_CROP, 1);
	}
	if (dy === -1) {
		top = clamp(top + moveY, 0, bottom - MIN_VIDEO_CROP);
	} else if (dy === 1) {
		bottom = clamp(bottom + moveY, top + MIN_VIDEO_CROP, 1);
	}
	if (!ratio) {
		return { x: left, y: top, w: right - left, h: bottom - top };
	}
	// Keep the shape: the dragged side leads, the other follows from the edge (or the middle) that stays.
	const shape = ratio / pictureRatio;
	let w = right - left;
	let h = bottom - top;
	if (dx !== 0) {
		h = w / shape;
	} else {
		w = h * shape;
	}
	const anchorX = dx === -1 ? right : dx === 1 ? left : (left + right) / 2;
	const anchorY = dy === -1 ? bottom : dy === 1 ? top : (top + bottom) / 2;
	// The room the anchor leaves in each direction decides how large it may get.
	const roomW = dx === -1 ? anchorX : dx === 1 ? 1 - anchorX : 2 * Math.min(anchorX, 1 - anchorX);
	const roomH = dy === -1 ? anchorY : dy === 1 ? 1 - anchorY : 2 * Math.min(anchorY, 1 - anchorY);
	const scale = Math.min(1, roomW / w, roomH / h);
	w = Math.max(w * scale, MIN_VIDEO_CROP * Math.min(1, shape));
	h = w / shape;
	return {
		x: clamp(dx === -1 ? anchorX - w : dx === 1 ? anchorX : anchorX - w / 2, 0, 1 - w),
		y: clamp(dy === -1 ? anchorY - h : dy === 1 ? anchorY : anchorY - h / 2, 0, 1 - h),
		w,
		h,
	};
}

/**
 * The crop rectangle over the video: eight handles to size it, its body to move it, everything
 * outside it dimmed. It fills the element it is given, which the pane lays over the whole picture.
 */
export class VideoCropOverlay extends Disposable {

	readonly element: HTMLElement;
	private readonly box: HTMLElement;
	private crop: IVideoCrop = FULL;
	private ratio: number | undefined;
	private pictureRatio = 16 / 9;
	private drag: { readonly pointerId: number; readonly dx: -1 | 0 | 1; readonly dy: -1 | 0 | 1; readonly startX: number; readonly startY: number; readonly start: IVideoCrop } | undefined;

	/** `onChange(crop, done)`: while dragging, and once more with `done` when the pointer lets go. */
	constructor(parent: HTMLElement, private readonly onChange: (crop: IVideoCrop, done: boolean) => void) {
		super();
		this.element = append(parent, $('.volt-video-crop'));
		this.element.hidden = true;
		this.box = append(this.element, $('.volt-video-crop-box'));
		append(this.box, $('.volt-video-crop-thirds'));
		for (const handle of HANDLES) {
			const grip = append(this.box, $(`.volt-video-crop-handle.${handle.name}`));
			grip.dataset.dx = String(handle.dx);
			grip.dataset.dy = String(handle.dy);
		}
		this._register(addDisposableListener(this.element, EventType.POINTER_DOWN, (e: PointerEvent) => this.onPointerDown(e)));
		this._register(addDisposableListener(this.element, EventType.POINTER_MOVE, (e: PointerEvent) => this.onPointerMove(e)));
		this._register(addDisposableListener(this.element, EventType.POINTER_UP, (e: PointerEvent) => this.endDrag(e)));
		this._register(addDisposableListener(this.element, 'pointercancel', (e: PointerEvent) => this.endDrag(e)));
	}

	get visible(): boolean {
		return !this.element.hidden;
	}

	show(visible: boolean): void {
		this.element.hidden = !visible;
	}

	/** The picture's shape (width over height, in pixels), for the shapes the user can lock. */
	setPictureRatio(ratio: number): void {
		this.pictureRatio = ratio > 0 ? ratio : 16 / 9;
	}

	/** Locks the rectangle's shape (pixels, width over height); undefined frees it. */
	setRatio(ratio: number | undefined): void {
		this.ratio = ratio;
	}

	setCrop(crop: IVideoCrop | undefined): void {
		this.crop = crop ?? FULL;
		this.box.style.left = `${this.crop.x * 100}%`;
		this.box.style.top = `${this.crop.y * 100}%`;
		this.box.style.width = `${this.crop.w * 100}%`;
		this.box.style.height = `${this.crop.h * 100}%`;
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.button !== 0) {
			return;
		}
		const target = e.target as HTMLElement;
		const grip = target.closest<HTMLElement>('.volt-video-crop-handle');
		if (!grip && !target.closest('.volt-video-crop-box')) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		const dx = Number(grip?.dataset.dx ?? 0) as -1 | 0 | 1;
		const dy = Number(grip?.dataset.dy ?? 0) as -1 | 0 | 1;
		this.drag = { pointerId: e.pointerId, dx, dy, startX: e.clientX, startY: e.clientY, start: this.crop };
		this.element.setPointerCapture(e.pointerId);
	}

	private onPointerMove(e: PointerEvent): void {
		const drag = this.drag;
		const size = this.element.getBoundingClientRect();
		if (!drag || drag.pointerId !== e.pointerId || !size.width || !size.height) {
			return;
		}
		const next = dragVideoCrop(drag.start, drag.dx, drag.dy, (e.clientX - drag.startX) / size.width, (e.clientY - drag.startY) / size.height, this.ratio, this.pictureRatio);
		this.setCrop(next);
		this.onChange(next, false);
	}

	private endDrag(e: PointerEvent): void {
		if (this.drag?.pointerId !== e.pointerId) {
			return;
		}
		this.drag = undefined;
		if (this.element.hasPointerCapture(e.pointerId)) {
			this.element.releasePointerCapture(e.pointerId);
		}
		this.onChange(this.crop, true);
	}
}
