/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The index after the closing bracket of the call whose `(` is at `open`, or -1. Strings and quoted sheet names are skipped. */
function closeOf(text: string, open: number): number {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (c === '"' || c === '\'') {
			i = text.indexOf(c, i + 1);
			if (i < 0) {
				return -1;
			}
		} else if (c === '(') {
			depth++;
		} else if (c === ')' && --depth === 0) {
			return i;
		}
	}
	return -1;
}

/**
 * Functions only Google Sheets has, written as the ones Excel has for the same result, so the workbook
 * calculates here and in Excel: `ARRAYFORMULA(x)` is `x` (results spill by themselves), `SPLIT` is
 * `TEXTSPLIT` and `FLATTEN` is `TOCOL`. `formula` has no leading `=`.
 */
export function fromGoogleFormula(formula: string): string {
	if (!/\b(ARRAYFORMULA|SPLIT|FLATTEN)\s*\(/i.test(formula)) {
		return formula;
	}
	let out = '';
	for (let i = 0; i < formula.length; i++) {
		const c = formula[i];
		if (c === '"' || c === '\'') {
			const end = formula.indexOf(c, i + 1);
			out += formula.slice(i, end < 0 ? undefined : end + 1);
			i = end < 0 ? formula.length : end;
			continue;
		}
		const call = /^(ARRAYFORMULA|SPLIT|FLATTEN)\s*\(/i.exec(formula.slice(i));
		if (!call || /[\w.]/.test(formula[i - 1] ?? '')) {
			out += c;
			continue;
		}
		const open = i + call[0].length - 1;
		const close = closeOf(formula, open);
		if (close < 0) {
			return formula;
		}
		const inside = fromGoogleFormula(formula.slice(open + 1, close));
		const name = call[1].toUpperCase();
		const whole = i === 0 && close === formula.length - 1;
		out += name === 'ARRAYFORMULA' ? (whole ? inside : `(${inside})`) : `${name === 'SPLIT' ? 'TEXTSPLIT' : 'TOCOL'}(${inside})`;
		i = close;
	}
	return out;
}

/** What esbuild.mjs makes the engine call on every formula typed, pasted or written by an agent. */
(globalThis as { voltFormula?: (formula: string) => string }).voltFormula = fromGoogleFormula;
