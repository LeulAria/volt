/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Screens in the things that hold them, and the marks that explain a screen. A frame takes any HTML or a
// picture (a capture from motion_assets); `spots` of the layer give the places inside it.

import { icon } from 'volt/ui.js';

const STYLE = `
.phone { position: relative; box-sizing: border-box; width: 418px; height: 880px; padding: 14px; border-radius: 70px; background: #0b0b0d; box-shadow: inset 0 0 0 1.5px #5d5e63, inset 0 0 0 3.5px #1c1d20, inset 0 0 0 4.5px #3a3b40, inset 0 1px 6px 4px #0009 }
.phone.light { box-shadow: inset 0 0 0 1.5px #f4f4f5, inset 0 0 0 3.5px #c9cace, inset 0 0 0 4.5px #8d8f95, inset 0 1px 6px 4px #0004 }
.phone::before, .phone::after { content: ''; position: absolute; width: 4px; border-radius: 2px; background: linear-gradient(90deg, #6c6d72, #303136); left: -3px; top: 190px; height: 64px; box-shadow: 0 82px 0 #45464b, 0 -72px 0 -14px #45464b }
.phone::after { left: auto; right: -3px; top: 232px; height: 104px; box-shadow: none; background: linear-gradient(270deg, #6c6d72, #303136) }
.phone .glass { position: relative; width: 390px; height: 852px; border-radius: 56px; overflow: hidden; background: #fff; font: 450 16px/1.4 Inter, sans-serif; color: #101114; letter-spacing: -.01em }
.phone .island { position: absolute; z-index: 5; left: 50%; top: 11px; width: 122px; height: 35px; margin-left: -61px; border-radius: 20px; background: #000 }
.phone .top { position: absolute; z-index: 4; left: 0; right: 0; top: 0; height: 54px; display: flex; justify-content: space-between; align-items: center; padding: 6px 32px 0 48px; font: 600 16.5px Inter, sans-serif }
.phone .top svg { display: block }
.phone .home { position: absolute; z-index: 5; left: 50%; bottom: 9px; width: 138px; height: 5px; margin-left: -69px; border-radius: 3px; background: currentColor; opacity: .85 }
.browser { box-sizing: border-box; border-radius: 12px; overflow: hidden; background: #fff; box-shadow: inset 0 0 0 .75px #00000024; font: 450 13px Inter, sans-serif; color: #3a3d44 }
.browser.dark { background: #1b1c1f; color: #b9bcc4; box-shadow: inset 0 0 0 .75px #ffffff24 }
.browser .chrome { height: 44px; display: flex; align-items: center; gap: 8px; padding: 0 15px; background: #f4f4f6; border-bottom: .75px solid #0000001a }
.browser.dark .chrome { background: #242529; border-color: #ffffff17 }
.browser .chrome i { width: 12px; height: 12px; border-radius: 50%; background: #ff5f57; box-shadow: inset 0 0 0 .5px #0002 } .browser .chrome i:nth-child(2) { background: #febc2e } .browser .chrome i:nth-child(3) { background: #28c840 }
.browser .address { flex: 1; max-width: 460px; margin: 0 auto; height: 28px; border-radius: 8px; background: #fff; box-shadow: inset 0 0 0 .75px #00000018; display: flex; align-items: center; justify-content: center; gap: 6px }
.browser.dark .address { background: #ffffff12; box-shadow: none }
.browser .view { position: relative; overflow: hidden } .browser .view > img { display: block; width: 100% }
.mark { font: 600 13px/1 Inter, sans-serif; letter-spacing: -.01em; padding: 7px 10px; border-radius: 8px; color: #fff; white-space: nowrap; width: max-content; font-variant-numeric: tabular-nums }
.key { font: 550 15px/1 Inter, sans-serif; display: inline-grid; place-items: center; min-width: 38px; height: 38px; padding: 0 11px; box-sizing: border-box; border-radius: 9px; color: #1a1c21; background: linear-gradient(#fff, #f1f2f5); box-shadow: 0 0 0 .75px #0003, 0 2px 0 #00000026, inset 0 1px 0 #fff }
`;
const styles = document.createElement('style');
styles.textContent = STYLE;
document.head.append(styles);

const STATUS = '<svg width="76" height="14" viewBox="0 0 76 14" fill="currentColor"><rect x="0" y="8.5" width="3.2" height="4.5" rx="1"/><rect x="4.9" y="6" width="3.2" height="7" rx="1"/><rect x="9.8" y="3.3" width="3.2" height="9.7" rx="1"/><rect x="14.7" y=".5" width="3.2" height="12.5" rx="1"/><path d="M33 2.700c2.5 0 4.8 1 6.5 2.600l1.300-1.400A11.2 11.2 0 0 0 33 .8a11.2 11.2 0 0 0-7.8 3.100l1.3 1.400A9.3 9.3 0 0 1 33 2.700zm0 4.100c1.4 0 2.700.5 3.6 1.400l1.400-1.400a7.2 7.2 0 0 0-10 0l1.4 1.400c.9-.9 2.200-1.4 3.600-1.400zm0 3.900-2 2 2 1.3 2-1.300z"/><rect x="48.5" y=".75" width="22.5" height="12" rx="3.7" fill="none" stroke="currentColor" stroke-opacity=".4"/><rect x="50" y="2.25" width="19.5" height="9" rx="2.4"/><path d="M72.5 4.700v4.200c.9-.3 1.500-1.2 1.500-2.100s-.6-1.800-1.500-2.100z" opacity=".5"/></svg>';

/** A phone with your screen (390 x 852) in it. `on`: the colour of the status bar over the screen. */
export const phone = (screen, { light = false, on = '#101114', time = '9:41' } = {}) => `<div class="phone${light ? ' light' : ''}"><div class="glass" id="screen"><div class="top" style="color:${on}"><span>${time}</span>${STATUS}</div><div class="island"></div>${screen}<div class="home" style="color:${on}"></div></div></div>`;

/** A browser window around a page: HTML, or a captured picture as `<img src="shot.png">`. */
export const browser = (page, { width = 1200, height = 760, address = '', dark = false } = {}) => `<div class="browser${dark ? ' dark' : ''}" style="width:${width}px;height:${height}px"><div class="chrome"><i></i><i></i><i></i><div class="address">${address ? `${icon('lock', { size: 11 })}${address}` : ''}</div><span style="width:52px"></span></div><div class="view" id="view" style="height:${height - 44}px">${page}</div></div>`;

/** A small label for a callout. */
export const mark = (text, color = '#0f9d6b') => `<div class="mark" style="background:${color}">${text}</div>`;
/** A key as it is on a keyboard. */
export const cap = text => `<span class="key">${text}</span>`;

/**
 * Draws measuring lines on a `stage.drawing` laid over a screen. Every line is [x1, y1, x2, y2] in the screen's
 * pixels and grows with `k` 0-1; `style`: 'dash' for alignment, 'gauge' with end caps for a distance, 'ring' around a box.
 */
export function guides(context, lines, { k = 1, color = '#e0245e', style = 'dash', width = 1.25 } = {}) {
	context.save();
	context.strokeStyle = context.fillStyle = color;
	context.lineWidth = width;
	context.lineCap = 'round';
	for (const [i, [x1, y1, x2, y2]] of lines.entries()) {
		const own = Math.max(0, Math.min(1, k * (1 + lines.length * 0.18) - i * 0.18));
		if (own <= 0) { continue; }
		if (style === 'ring') {
			context.globalAlpha = own;
			context.beginPath();
			context.roundRect(x1 - 5 / own, y1 - 5 / own, x2 - x1 + 10 / own, y2 - y1 + 10 / own, 9);
			context.stroke();
			continue;
		}
		const x = x1 + (x2 - x1) * own, y = y1 + (y2 - y1) * own;
		context.setLineDash(style === 'dash' ? [3.5, 3.5] : []);
		context.beginPath();
		context.moveTo(x1, y1);
		context.lineTo(x, y);
		context.stroke();
		context.setLineDash([]);
		for (const [cx, cy] of [[x1, y1], [x, y]]) {
			context.beginPath();
			if (style === 'gauge') {
				const long = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / long * 4, ny = (x2 - x1) / long * 4;
				context.moveTo(cx - nx, cy - ny);
				context.lineTo(cx + nx, cy + ny);
				context.stroke();
			} else {
				context.arc(cx, cy, 2.4, 0, 7);
				context.fill();
			}
		}
	}
	context.restore();
}
