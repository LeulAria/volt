/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { qrcode } from '../../../voltSettings/browser/vendor/qrcode.js';
import { renderVoltMark } from './voltRemoteIntro.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * A QR code as one SVG path, dark on a white tile with a quiet zone. With `logo`, the middle is
 * left clear for the Volt mark (high error correction reads through it).
 */
export function renderQrCode(parent: HTMLElement, value: string, size: number, logo = false): void {
	const qr = qrcode(0, logo ? 'H' : 'M');
	qr.addData(value);
	qr.make();
	const count = qr.getModuleCount();
	let hole = 0;
	if (logo) {
		hole = Math.ceil(count * 0.24);
		hole += (count - hole) % 2;
	}
	const from = (count - hole) / 2;
	let d = '';
	for (let row = 0; row < count; row++) {
		for (let col = 0; col < count; col++) {
			const inHole = hole && row >= from && row < from + hole && col >= from && col < from + hole;
			if (!inHole && qr.isDark(row, col)) {
				d += `M${col} ${row}h1v1h-1z`;
			}
		}
	}
	const quiet = 2;
	const span = count + quiet * 2;
	const doc = parent.ownerDocument;
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('viewBox', `${-quiet} ${-quiet} ${span} ${span}`);
	svg.setAttribute('shape-rendering', 'crispEdges');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', localize('devices.qr', "Pairing QR code"));
	const tile = doc.createElementNS(SVG_NS, 'rect');
	tile.setAttribute('x', String(-quiet));
	tile.setAttribute('y', String(-quiet));
	tile.setAttribute('width', String(span));
	tile.setAttribute('height', String(span));
	tile.setAttribute('rx', '2');
	tile.setAttribute('fill', '#fff');
	const path = doc.createElementNS(SVG_NS, 'path');
	path.setAttribute('d', d);
	path.setAttribute('fill', '#111');
	svg.append(tile, path);
	const holder = append(parent, $('.volt-qr'));
	holder.style.width = holder.style.height = `${size}px`;
	holder.appendChild(svg);
	if (logo) {
		const px = (hole / span) * size;
		const mark = append(holder, $('.volt-qr-logo'));
		mark.style.width = mark.style.height = `${px}px`;
		renderVoltMark(mark, Math.round(px * 0.86));
	}
}
