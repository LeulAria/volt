/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import carlitoLatin400Normal from '@fontsource/carlito/files/carlito-latin-400-normal.woff2';
import carlitoLatin400Italic from '@fontsource/carlito/files/carlito-latin-400-italic.woff2';
import carlitoLatin700Normal from '@fontsource/carlito/files/carlito-latin-700-normal.woff2';
import carlitoLatin700Italic from '@fontsource/carlito/files/carlito-latin-700-italic.woff2';
import carlitoLatinExt400Normal from '@fontsource/carlito/files/carlito-latin-ext-400-normal.woff2';
import carlitoLatinExt400Italic from '@fontsource/carlito/files/carlito-latin-ext-400-italic.woff2';
import carlitoLatinExt700Normal from '@fontsource/carlito/files/carlito-latin-ext-700-normal.woff2';
import carlitoLatinExt700Italic from '@fontsource/carlito/files/carlito-latin-ext-700-italic.woff2';
import carlitoGreek400Normal from '@fontsource/carlito/files/carlito-greek-400-normal.woff2';
import carlitoGreek400Italic from '@fontsource/carlito/files/carlito-greek-400-italic.woff2';
import carlitoGreek700Normal from '@fontsource/carlito/files/carlito-greek-700-normal.woff2';
import carlitoGreek700Italic from '@fontsource/carlito/files/carlito-greek-700-italic.woff2';
import carlitoCyrillic400Normal from '@fontsource/carlito/files/carlito-cyrillic-400-normal.woff2';
import carlitoCyrillic400Italic from '@fontsource/carlito/files/carlito-cyrillic-400-italic.woff2';
import carlitoCyrillic700Normal from '@fontsource/carlito/files/carlito-cyrillic-700-normal.woff2';
import carlitoCyrillic700Italic from '@fontsource/carlito/files/carlito-cyrillic-700-italic.woff2';
import caladeaLatin400Normal from '@fontsource/caladea/files/caladea-latin-400-normal.woff2';
import caladeaLatin400Italic from '@fontsource/caladea/files/caladea-latin-400-italic.woff2';
import caladeaLatin700Normal from '@fontsource/caladea/files/caladea-latin-700-normal.woff2';
import caladeaLatin700Italic from '@fontsource/caladea/files/caladea-latin-700-italic.woff2';
import caladeaLatinExt400Normal from '@fontsource/caladea/files/caladea-latin-ext-400-normal.woff2';
import caladeaLatinExt400Italic from '@fontsource/caladea/files/caladea-latin-ext-400-italic.woff2';
import caladeaLatinExt700Normal from '@fontsource/caladea/files/caladea-latin-ext-700-normal.woff2';
import caladeaLatinExt700Italic from '@fontsource/caladea/files/caladea-latin-ext-700-italic.woff2';

const RANGES: Readonly<Record<string, string>> = {
	'latin': 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
	'latin-ext': 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF',
	'greek': 'U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF',
	'cyrillic': 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116',
};

const FILES: readonly (readonly [family: string, subset: string, weight: string, style: string, file: string])[] = [
	['Calibri', 'latin', '400', 'normal', carlitoLatin400Normal],
	['Calibri', 'latin', '400', 'italic', carlitoLatin400Italic],
	['Calibri', 'latin', '700', 'normal', carlitoLatin700Normal],
	['Calibri', 'latin', '700', 'italic', carlitoLatin700Italic],
	['Calibri', 'latin-ext', '400', 'normal', carlitoLatinExt400Normal],
	['Calibri', 'latin-ext', '400', 'italic', carlitoLatinExt400Italic],
	['Calibri', 'latin-ext', '700', 'normal', carlitoLatinExt700Normal],
	['Calibri', 'latin-ext', '700', 'italic', carlitoLatinExt700Italic],
	['Calibri', 'greek', '400', 'normal', carlitoGreek400Normal],
	['Calibri', 'greek', '400', 'italic', carlitoGreek400Italic],
	['Calibri', 'greek', '700', 'normal', carlitoGreek700Normal],
	['Calibri', 'greek', '700', 'italic', carlitoGreek700Italic],
	['Calibri', 'cyrillic', '400', 'normal', carlitoCyrillic400Normal],
	['Calibri', 'cyrillic', '400', 'italic', carlitoCyrillic400Italic],
	['Calibri', 'cyrillic', '700', 'normal', carlitoCyrillic700Normal],
	['Calibri', 'cyrillic', '700', 'italic', carlitoCyrillic700Italic],
	['Cambria', 'latin', '400', 'normal', caladeaLatin400Normal],
	['Cambria', 'latin', '400', 'italic', caladeaLatin400Italic],
	['Cambria', 'latin', '700', 'normal', caladeaLatin700Normal],
	['Cambria', 'latin', '700', 'italic', caladeaLatin700Italic],
	['Cambria', 'latin-ext', '400', 'normal', caladeaLatinExt400Normal],
	['Cambria', 'latin-ext', '400', 'italic', caladeaLatinExt400Italic],
	['Cambria', 'latin-ext', '700', 'normal', caladeaLatinExt700Normal],
	['Cambria', 'latin-ext', '700', 'italic', caladeaLatinExt700Italic],
];

let faces: FontFace[] | undefined;

/**
 * Office's own fonts where the computer lacks them: Carlito and Caladea (open, OFL) are drawn to the
 * widths of Calibri and Cambria, so lines break and columns fit as they do in Office. An installed one wins.
 */
export function officeFonts(): readonly FontFace[] {
	return faces ??= FILES.map(([family, subset, weight, style, file]) => {
		const own = `${family}${weight === '700' ? ' Bold' : ''}${style === 'italic' ? ' Italic' : ''}`;
		const face = new FontFace(family, `local("${own}"), url("${new URL(file, import.meta.url).href}") format("woff2")`, { weight, style, unicodeRange: RANGES[subset], display: 'swap' });
		document.fonts.add(face);
		return face;
	});
}

/** Waits a moment for the usual ones, so a sheet or slide is measured with them the first time. */
export async function fontsReady(): Promise<void> {
	officeFonts();
	await Promise.race([
		Promise.all(['400 12px Calibri', '700 12px Calibri'].map(font => document.fonts.load(font))),
		new Promise(resolve => setTimeout(resolve, 600)),
	]).catch(() => undefined);
}
