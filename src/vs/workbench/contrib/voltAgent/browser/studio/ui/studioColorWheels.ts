/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IStudioWheel, studioWheelToRgb } from '../../../../../services/voltRuntime/common/studio/studioMath.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { IStudioControlHost } from './studioInspectorControls.js';

/** The wheel's box in CSS pixels, and how far the puck travels from its centre. */
const SIZE = 72;
const RING = 3;
const TRAVEL = SIZE / 2 - RING - 6;
/** The master ring's reach either way. */
const MASTER_RANGE = 0.5;

export interface IStudioWheelOptions {
	/** "Lift", "Gamma", "Gain". */
	readonly label: string;
	readonly value: IStudioWheel;
	/** Shown in the preview while the puck or the master is dragged. */
	readonly live: (wheel: IStudioWheel) => void;
	/** Once, when it is let go somewhere else than where it was taken. */
	readonly commit: (wheel: IStudioWheel) => void;
}

export interface IStudioWheelHandle {
	readonly element: HTMLElement;
	set(wheel: IStudioWheel): void;
}

function signed(value: number): string {
	const text = (Math.round(value * 100) / 100).toFixed(2);
	return value > 0.004 ? `+${text}` : Number(text) === 0 ? '0.00' : text;
}

function same(a: IStudioWheel, b: IStudioWheel): boolean {
	return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.master - b.master) < 1e-6;
}

/**
 * One colour wheel: a puck inside a hue ring (drag it towards a colour to push the picture that
 * way; Shift moves it a quarter as far; a double click centres it) and a master rail under it
 * (brighter or darker on all three channels). Drawn on a canvas at the screen's pixel ratio.
 */
export function createStudioWheel(parent: HTMLElement, host: IStudioControlHost, store: DisposableStore, options: IStudioWheelOptions): IStudioWheelHandle {
	const element = append(parent, $('.volt-st-wheel'));
	const canvas = append(element, $('canvas.volt-st-wheel-canvas')) as HTMLCanvasElement;
	canvas.tabIndex = 0;
	canvas.setAttribute('role', 'slider');
	canvas.setAttribute('aria-label', options.label);
	const master = append(element, $('.volt-st-wheel-master'));
	master.tabIndex = 0;
	master.setAttribute('role', 'slider');
	master.setAttribute('aria-label', localize('voltStudio.wheelMaster', "{0} master", options.label));
	const rail = append(master, $('.volt-st-slider-rail'));
	append(rail, $('.volt-st-slider-tick')).style.left = '50%';
	const fill = append(rail, $('.volt-st-slider-fill'));
	const thumb = append(rail, $('.volt-st-slider-thumb'));
	const foot = append(element, $('.volt-st-wheel-foot'));
	append(foot, $('span.volt-st-wheel-name')).textContent = options.label;
	const readout = append(foot, $('span.volt-st-wheel-read'));

	let wheel = options.value;
	const window = getWindow(parent);

	const draw = () => {
		const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
		if (canvas.width !== SIZE * ratio) {
			canvas.width = SIZE * ratio;
			canvas.height = SIZE * ratio;
		}
		const ctx = canvas.getContext('2d');
		if (!ctx) {
			return;
		}
		const ink = window.getComputedStyle(canvas).color || 'rgb(204, 204, 204)';
		const c = SIZE / 2;
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		ctx.clearRect(0, 0, SIZE, SIZE);
		// The hue ring: red to the right, green upper left, blue lower left (the puck's own angles).
		const hues = ctx.createConicGradient(0, c, c);
		for (let i = 0; i <= 12; i++) {
			hues.addColorStop(i / 12, `hsl(${(360 - i * 30) % 360}, 62%, 54%)`);
		}
		ctx.lineWidth = RING;
		ctx.strokeStyle = hues;
		ctx.beginPath();
		ctx.arc(c, c, SIZE / 2 - RING / 2 - 0.5, 0, Math.PI * 2);
		ctx.stroke();
		// The field the puck moves in, with a cross at its centre.
		ctx.globalAlpha = 0.07;
		ctx.fillStyle = ink;
		ctx.beginPath();
		ctx.arc(c, c, SIZE / 2 - RING - 2.5, 0, Math.PI * 2);
		ctx.fill();
		ctx.globalAlpha = 0.2;
		ctx.strokeStyle = ink;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(c - 4, c + 0.5);
		ctx.lineTo(c + 4, c + 0.5);
		ctx.moveTo(c + 0.5, c - 4);
		ctx.lineTo(c + 0.5, c + 4);
		ctx.stroke();
		const px = c + wheel.x * TRAVEL;
		const py = c - wheel.y * TRAVEL;
		const length = Math.hypot(wheel.x, wheel.y);
		if (length > 0.01) {
			// From the centre to the puck, in the colour it pushes towards.
			const hue = (Math.atan2(wheel.y, wheel.x) * 180 / Math.PI + 360) % 360;
			ctx.globalAlpha = 0.9;
			ctx.strokeStyle = `hsl(${hue}, 70%, 60%)`;
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.moveTo(c, c);
			ctx.lineTo(px, py);
			ctx.stroke();
		}
		ctx.globalAlpha = 1;
		ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
		ctx.beginPath();
		ctx.arc(px, py + 0.5, 4.5, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = '#fff';
		ctx.beginPath();
		ctx.arc(px, py, 3.5, 0, Math.PI * 2);
		ctx.fill();

		const unit = (wheel.master + MASTER_RANGE) / (2 * MASTER_RANGE) * 100;
		fill.style.left = `${Math.min(50, unit)}%`;
		fill.style.width = `${Math.abs(unit - 50)}%`;
		thumb.style.left = `${unit}%`;
		readout.textContent = signed(wheel.master);
		element.classList.toggle('changed', !same(wheel, { x: 0, y: 0, master: 0 }));
	};
	const describe = () => {
		const [r, g, b] = studioWheelToRgb(wheel);
		setAgentTooltip(canvas, localize('voltStudio.wheelTip', "{0}: R {1}  G {2}  B {3}. Drag towards a color; Shift for fine; double-click to reset.", options.label, signed(r), signed(g), signed(b)));
		canvas.setAttribute('aria-valuetext', `R ${signed(r)} G ${signed(g)} B ${signed(b)}`);
		master.setAttribute('aria-valuenow', String(wheel.master));
	};
	const settle = (next: IStudioWheel) => {
		if (same(next, wheel)) {
			host.cancelLive();
			return;
		}
		wheel = next;
		draw();
		describe();
		options.commit(next);
	};
	const inside = (x: number, y: number): { x: number; y: number } => {
		const length = Math.hypot(x, y);
		return length > 1 ? { x: x / length, y: y / length } : { x, y };
	};

	const drag = store.add(new MutableDisposable<DisposableStore>());
	/** A held gesture: `move` turns the pointer's travel into the wheel it would make. */
	const gesture = (target: HTMLElement, down: PointerEvent, move: (dx: number, dy: number, fine: boolean, start: IStudioWheel) => IStudioWheel) => {
		target.setPointerCapture(down.pointerId);
		const listeners = drag.value = new DisposableStore();
		const start = wheel;
		host.hold();
		element.classList.add('held');
		listeners.add(addDisposableListener(target, EventType.POINTER_MOVE, (e: PointerEvent) => {
			const next = move(e.clientX - down.clientX, e.clientY - down.clientY, e.shiftKey, start);
			if (!same(next, wheel)) {
				wheel = next;
				draw();
				options.live(next);
			}
		}));
		const up = () => {
			drag.clear();
			element.classList.remove('held');
			const end = wheel;
			wheel = start;
			settle(end);
			host.release();
		};
		listeners.add(addDisposableListener(target, EventType.POINTER_UP, up));
		listeners.add(addDisposableListener(target, 'pointercancel', up));
	};

	store.add(addDisposableListener(canvas, EventType.POINTER_DOWN, (down: PointerEvent) => {
		if (down.button !== 0) {
			return;
		}
		down.preventDefault();
		canvas.focus();
		if (down.detail >= 2) {
			settle({ ...wheel, x: 0, y: 0 });
			return;
		}
		gesture(canvas, down, (dx, dy, fine, start) => ({ ...start, ...inside(start.x + dx / TRAVEL * (fine ? 0.25 : 1), start.y - dy / TRAVEL * (fine ? 0.25 : 1)) }));
	}));
	store.add(addDisposableListener(canvas, EventType.KEY_DOWN, (e: KeyboardEvent) => {
		const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
		const dy = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
		if (dx || dy) {
			e.preventDefault();
			e.stopPropagation();
			const size = e.shiftKey ? 0.1 : 0.02;
			settle({ ...wheel, ...inside(wheel.x + dx * size, wheel.y + dy * size) });
		} else if (e.key === 'Backspace' || e.key === 'Delete') {
			e.preventDefault();
			e.stopPropagation();
			settle({ x: 0, y: 0, master: 0 });
		}
	}));
	store.add(addDisposableListener(master, EventType.POINTER_DOWN, (down: PointerEvent) => {
		if (down.button !== 0) {
			return;
		}
		down.preventDefault();
		master.focus();
		if (down.detail >= 2) {
			settle({ ...wheel, master: 0 });
			return;
		}
		const width = Math.max(1, rail.getBoundingClientRect().width);
		gesture(master, down, (dx, _dy, fine, start) => {
			const next = Math.min(MASTER_RANGE, Math.max(-MASTER_RANGE, start.master + dx / width * 2 * MASTER_RANGE * (fine ? 0.25 : 1)));
			// It catches on the middle.
			return { ...start, master: Math.abs(next) < 0.012 ? 0 : Math.round(next * 1000) / 1000 };
		});
	}));
	store.add(addDisposableListener(master, EventType.KEY_DOWN, (e: KeyboardEvent) => {
		const sign = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
		if (sign) {
			e.preventDefault();
			e.stopPropagation();
			settle({ ...wheel, master: Math.min(MASTER_RANGE, Math.max(-MASTER_RANGE, Math.round((wheel.master + sign * (e.shiftKey ? 0.05 : 0.01)) * 1000) / 1000)) });
		}
	}));
	setAgentTooltip(master, localize('voltStudio.wheelMasterTip', "{0} master: darker or brighter on all channels. Double-click to reset.", options.label));

	draw();
	describe();
	return {
		element,
		set: next => {
			wheel = next;
			draw();
			describe();
		},
	};
}
