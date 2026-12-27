/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Interface parts for films and stills, at the finish of a shipped product: hairlines, one radius
// system, quiet greys, tabular figures, one icon family (Lucide). Importing this adds the styles.
// Sizes are real (13 px text): show a layer with scale 1.6 to 2.4, do not enlarge the type.

import { shapes } from 'volt/icons.js';

/** A Lucide icon by its name on lucide.dev: `icon('credit-card')`. */
export function icon(name, { size = 16, stroke = 1.75, color = 'currentColor' } = {}) {
	if (!shapes[name]) {
		const near = Object.keys(shapes).filter(key => name.split('-').some(part => part.length > 2 && key.includes(part))).slice(0, 8);
		throw new Error(`There is no icon "${name}".${near.length ? ` Near it: ${near.join(', ')}.` : ' Names are those of lucide.dev.'}`);
	}
	return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${shapes[name]}</svg>`;
}

/** A person or company as initials on a colour of its own. */
export function avatar(name, { size = 24, round = true, color } = {}) {
	const tones = ['#5b6ee1', '#c2577a', '#3d8b7d', '#b7763a', '#7a5cc4', '#3a7fb5', '#8a8d3c', '#a8544a'];
	const sum = [...name].reduce((total, letter) => total * 31 + letter.charCodeAt(0) >>> 0, 7);
	const words = name.split(/\s+/).filter(word => /^[\p{L}\d]/u.test(word));
	return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;border-radius:${round ? size : Math.round(size * 0.27)}px;background:${color ?? tones[sum % tones.length]}">${(words[0][0] + (words[1]?.[0] ?? '')).toUpperCase()}</span>`;
}

/** A line or area chart as SVG: `line([3, 5, 4], { width: 420, height: 120, color })`. */
export function line(values, { width = 420, height = 120, color = '#3f63f1', fill = true, stroke = 1.75, grid = 3, dot = true } = {}) {
	const least = Math.min(...values), most = Math.max(...values), pad = 5;
	const at = values.map((value, i) => [pad + i / (values.length - 1) * (width - pad * 2), pad + (1 - (value - least) / (most - least || 1)) * (height - pad * 2)]);
	// Monotone curves: a chart must not show values that were never there.
	const path = at.map(([x, y], i) => { if (!i) { return `M${x} ${y}`; } const [px, py] = at[i - 1], mid = (px + x) / 2; return `C${mid.toFixed(1)} ${py.toFixed(1)} ${mid.toFixed(1)} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`; }).join('');
	const id = `g${Math.round(values.reduce((sum, value) => sum * 7 + value, 1)) % 100000}${width}`;
	const [lx, ly] = at[at.length - 1];
	return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="display:block;overflow:visible"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".2"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${Array.from({ length: grid }, (_, i) => `<path d="M0 ${pad + i / Math.max(1, grid - 1) * (height - pad * 2)}H${width}" stroke="currentColor" stroke-opacity=".07"/>`).join('')}${fill ? `<path d="${path}V${height}H${pad}Z" fill="url(#${id})"/>` : ''}<path d="${path}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round"/>${dot ? `<circle cx="${lx}" cy="${ly}" r="3.5" fill="${color}" stroke="#fff" stroke-width="1.5"/>` : ''}</svg>`;
}

/** An app window with its title bar. Add class "dark" for the dark set. */
export const appWindow = (body, { width = 1040, height = 660, title = '', dark = false } = {}) =>
	`<div class="ui window${dark ? ' dark' : ''}" style="width:${width}px;height:${height}px"><div class="bar"><i></i><i></i><i></i><span>${title}</span></div><div class="content">${body}</div></div>`;

const STYLE = `
.ui { --ink: #17191e; --soft: #646a75; --faint: #969ba5; --line: rgba(18, 22, 33, .075); --ground: #fbfbfc; --raised: #fff; --wash: rgba(18, 22, 33, .04); --accent: #3f63f1; --on-accent: #fff; --good: #14804a; --good-wash: #e6f5ec; --warn: #a4560a; --warn-wash: #fdf0dd; --bad: #bf2f36; --bad-wash: #fdeaea;
	font: 450 13px/1.45 Inter, sans-serif; font-feature-settings: 'cv11', 'ss03'; letter-spacing: -.006em; color: var(--ink); box-sizing: border-box; -webkit-font-smoothing: antialiased }
.ui.dark { --ink: #f0f1f4; --soft: #a0a5b0; --faint: #6e737e; --line: rgba(255, 255, 255, .085); --ground: #131417; --raised: #1b1c20; --wash: rgba(255, 255, 255, .055); --accent: #6d8bff; --on-accent: #0c1020; --good: #63d297; --good-wash: rgba(60, 190, 120, .15); --warn: #f0b15c; --warn-wash: rgba(240, 170, 80, .15); --bad: #ff8b8b; --bad-wash: rgba(255, 100, 100, .15) }
.ui *, .ui *::before { box-sizing: border-box }
.ui p, .ui h1, .ui h2, .ui h3 { margin: 0 }
.ui h1 { font-size: 22px; line-height: 1.2; font-weight: 600; letter-spacing: -.022em }
.ui h2 { font-size: 15px; line-height: 1.3; font-weight: 600; letter-spacing: -.012em }
.ui small { font-size: 12px; color: var(--soft) }
.ui .soft { color: var(--soft) } .ui .faint { color: var(--faint) } .ui .num { font-variant-numeric: tabular-nums } .ui .right { margin-left: auto }
.ui .i { flex: none; display: block }
.ui .row, .ui .bar, .ui .item, .ui .button, .ui .chip, .ui .field { display: flex; align-items: center }
.ui.window { background: var(--ground); border-radius: 12px; overflow: hidden; display: flex; flex-direction: column; box-shadow: inset 0 0 0 .75px var(--line), inset 0 1px 0 rgba(255, 255, 255, .5) }
.ui.window.dark { box-shadow: inset 0 0 0 .75px rgba(255, 255, 255, .13), inset 0 1px 0 rgba(255, 255, 255, .06) }
.ui .bar { height: 38px; flex: none; padding: 0 14px; gap: 8px; border-bottom: .75px solid var(--line); position: relative; font-size: 12.5px; font-weight: 550; color: var(--soft) }
.ui .bar > i { width: 11px; height: 11px; border-radius: 50%; background: #ff5f57; box-shadow: inset 0 0 0 .5px rgba(0, 0, 0, .12) } .ui .bar > i:nth-child(2) { background: #febc2e } .ui .bar > i:nth-child(3) { background: #28c840 }
.ui .bar > span { position: absolute; inset: 0; display: grid; place-items: center }
.ui .content { flex: 1; display: flex; min-height: 0 }
.ui .side { width: 208px; flex: none; padding: 12px 8px; border-right: .75px solid var(--line); background: var(--wash); display: flex; flex-direction: column; gap: 1px }
.ui .side small { padding: 12px 8px 5px; font-size: 11px; font-weight: 550; color: var(--faint) }
.ui .item { gap: 9px; height: 30px; padding: 0 8px; border-radius: 7px; color: var(--soft); font-weight: 500; white-space: nowrap; overflow: hidden } .ui .item .i { opacity: .85 } .ui .item .right { font-size: 11.5px; color: var(--faint); font-variant-numeric: tabular-nums }
.ui .item.on { background: var(--raised); color: var(--ink); box-shadow: 0 .5px 1px rgba(16, 20, 32, .09), 0 0 0 .75px var(--line) } .ui.dark .item.on { background: rgba(255, 255, 255, .085); box-shadow: none }
.ui .main { flex: 1; min-width: 0; padding: 22px 26px; display: flex; flex-direction: column; gap: 18px }
.ui .row { gap: 10px }
.ui .card { background: var(--raised); border-radius: 10px; box-shadow: 0 0 0 .75px var(--line), 0 1px 2px rgba(16, 20, 32, .045); padding: 16px }
.ui.dark .card { box-shadow: inset 0 0 0 .75px var(--line) }
.ui .stat { font-size: 25px; line-height: 1.15; font-weight: 600; letter-spacing: -.028em; font-variant-numeric: tabular-nums; margin-top: 5px }
.ui .button { height: 30px; padding: 0 12px; gap: 7px; border-radius: 7px; font-weight: 550; background: var(--raised); box-shadow: 0 0 0 .75px rgba(18, 22, 33, .13), 0 1px 1.5px rgba(16, 20, 32, .06); white-space: nowrap }
.ui.dark .button { background: rgba(255, 255, 255, .08); box-shadow: inset 0 0 0 .75px rgba(255, 255, 255, .09), inset 0 1px 0 rgba(255, 255, 255, .04) }
.ui .button.primary { background: linear-gradient(#5273f6, #3a5cec); color: #fff; box-shadow: 0 0 0 .75px #2f4fdc, 0 1px 2px rgba(35, 60, 180, .35), inset 0 1px 0 rgba(255, 255, 255, .2) }
.ui .button.dark1 { background: linear-gradient(#2b2e36, #191b20); color: #fff; box-shadow: 0 0 0 .75px #0e0f12, 0 1px 2px rgba(0, 0, 0, .3), inset 0 1px 0 rgba(255, 255, 255, .13) }
.ui .chip { height: 21px; padding: 0 8px; gap: 5px; border-radius: 6px; font-size: 11.5px; font-weight: 550; background: var(--wash); color: var(--soft); white-space: nowrap; width: max-content }
.ui .chip.good { background: var(--good-wash); color: var(--good) } .ui .chip.warn { background: var(--warn-wash); color: var(--warn) } .ui .chip.bad { background: var(--bad-wash); color: var(--bad) }
.ui .table { display: grid; align-items: center } .ui .table > * { height: 42px; display: flex; align-items: center; gap: 10px; border-top: .75px solid var(--line); white-space: nowrap } .ui .table > .head { height: 32px; border-top: 0; font-size: 11.5px; font-weight: 500; color: var(--faint) } .ui .table > .end { justify-content: flex-end; font-variant-numeric: tabular-nums }
.ui .avatar { display: inline-grid; place-items: center; flex: none; color: #fff; font-weight: 600; letter-spacing: 0; box-shadow: inset 0 0 0 .5px rgba(0, 0, 0, .12), inset 0 1px 0 rgba(255, 255, 255, .18) }
.ui .field { height: 32px; padding: 0 10px; gap: 8px; border-radius: 8px; background: var(--raised); box-shadow: 0 0 0 .75px rgba(18, 22, 33, .13); color: var(--faint) } .ui.dark .field { background: rgba(255, 255, 255, .045); box-shadow: inset 0 0 0 .75px var(--line) }
.ui .toggle { width: 34px; height: 20px; border-radius: 10px; background: var(--accent); position: relative; flex: none } .ui .toggle::before { content: ''; position: absolute; right: 2px; top: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .25) } .ui .toggle.off { background: rgba(120, 126, 140, .35) } .ui .toggle.off::before { right: 16px }
.ui kbd { font: 550 11px/18px Inter, sans-serif; min-width: 18px; padding: 0 5px; border-radius: 5px; text-align: center; color: var(--soft); background: var(--wash); box-shadow: inset 0 0 0 .75px var(--line) }
.ui.menu { width: 236px; padding: 5px; border-radius: 11px; background: var(--raised); box-shadow: inset 0 0 0 .75px var(--line) } .ui.menu.dark { background: #1a1b1e; box-shadow: inset 0 0 0 .75px rgba(255, 255, 255, .12), inset 0 1px 0 rgba(255, 255, 255, .05) } .ui.menu .item { color: var(--ink) } .ui.menu .item .i:first-child { color: var(--soft) } .ui.menu .item.on { background: var(--wash); box-shadow: none } .ui.menu .item.off { opacity: .42 } .ui.menu hr { border: 0; height: .75px; background: var(--line); margin: 5px 8px } .ui.menu small { display: block; padding: 7px 8px 5px; font-size: 11.5px; color: var(--faint); font-weight: 500 }
.ui.toast { display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 16px 0 13px; border-radius: 11px; background: var(--raised); box-shadow: inset 0 0 0 .75px var(--line); font-weight: 550; width: max-content }
`;

const styles = document.createElement('style');
styles.textContent = STYLE;
document.head.append(styles);
