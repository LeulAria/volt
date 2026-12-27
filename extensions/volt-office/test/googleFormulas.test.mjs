/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run with `npm test` in this folder: Node reads the TypeScript source itself.

import * as assert from 'node:assert';
import { test } from 'node:test';
import { fromGoogleFormula } from '../src/googleFormulas.ts';

/** @type {readonly (readonly [string, string, string])[]} */
const cases = [
	['leaves Excel formulas alone', 'SUM(A1:A3)*2', 'SUM(A1:A3)*2'],
	['drops ARRAYFORMULA around a whole formula', 'ARRAYFORMULA(A1:A3*B1:B3)', 'A1:A3*B1:B3'],
	['keeps the order of calculation inside a longer one', '2*ARRAYFORMULA(A1:A3+1)', '2*(A1:A3+1)'],
	['drops nothing after a first call that is not the whole formula', 'ARRAYFORMULA(A1:A3)+ARRAYFORMULA(B1:B3)', '(A1:A3)+(B1:B3)'],
	['renames SPLIT and FLATTEN', 'FLATTEN(SPLIT(A1,","))', 'TOCOL(TEXTSPLIT(A1,","))'],
	['reads any case and a space before the bracket', 'arrayformula (split(A1," "))', 'TEXTSPLIT(A1," ")'],
	['does not look inside text', 'CONCAT("SPLIT(a)",SPLIT(A1,")"))', 'CONCAT("SPLIT(a)",TEXTSPLIT(A1,")"))'],
	['does not look inside sheet names', '\'SPLIT(1)\'!A1&FLATTEN(B1:C2)', '\'SPLIT(1)\'!A1&TOCOL(B1:C2)'],
	['reads doubled quotes', 'SPLIT("say ""(""",A1)', 'TEXTSPLIT("say ""(""",A1)'],
	['leaves names that only end the same', 'TEXTSPLIT(A1,",")&MY.SPLIT(A1)', 'TEXTSPLIT(A1,",")&MY.SPLIT(A1)'],
	['leaves an unfinished formula as typed', 'ARRAYFORMULA(A1:A3', 'ARRAYFORMULA(A1:A3'],
];

for (const [name, typed, written] of cases) {
	test(name, () => assert.strictEqual(fromGoogleFormula(typed), written));
}
