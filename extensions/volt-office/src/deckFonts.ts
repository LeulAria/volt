/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The typefaces of designed decks (all OFL): shown here, and put inside the file so PowerPoint shows them too.

import type { PptxEmbeddedFont } from 'ooxml-core/pptx';
import interBold from '@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf';
import interRegular from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf';
import interTightMedium from '@expo-google-fonts/inter-tight/500Medium/InterTight_500Medium.ttf';
import instrumentSerif from '@expo-google-fonts/instrument-serif/400Regular/InstrumentSerif_400Regular.ttf';

export const DECK_FONTS: readonly { readonly family: string; readonly bold: boolean; readonly file: string }[] = [
	{ family: 'Inter', bold: false, file: interRegular },
	{ family: 'Inter', bold: true, file: interBold },
	{ family: 'Inter Tight Medium', bold: false, file: interTightMedium },
	{ family: 'Instrument Serif', bold: false, file: instrumentSerif },
];

const loaded = new Map<string, Promise<PptxEmbeddedFont>>();

/** A face, ready to measure and to embed. */
export function deckFont(family: string, bold = false): Promise<PptxEmbeddedFont | undefined> {
	const face = DECK_FONTS.find(candidate => candidate.family === family && candidate.bold === bold);
	if (!face) {
		return Promise.resolve(undefined);
	}
	const key = `${family}:${bold}`;
	let made = loaded.get(key);
	if (!made) {
		made = (async () => {
			const bytes = new Uint8Array(await (await fetch(new URL(face.file, import.meta.url))).arrayBuffer());
			const shown = new FontFace(family, bytes, { weight: bold ? '700' : '400' });
			document.fonts.add(await shown.load());
			let raw = '';
			for (let i = 0; i < bytes.length; i += 32768) {
				raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
			}
			return { name: family, bold, italic: false, format: 'truetype' as const, dataUrl: `data:font/ttf;base64,${btoa(raw)}`, rawFontData: bytes };
		})();
		loaded.set(key, made);
		made.catch(() => loaded.delete(key));
	}
	return made;
}

/** The faces a slide's drawing names, as styles that travel with it: a picture cannot use the page's own. */
export async function deckFontStyles(svg: string): Promise<string> {
	const wanted = DECK_FONTS.filter(face => svg.includes(face.family));
	const faces = await Promise.all(wanted.map(async face => ({ face, font: await deckFont(face.family, face.bold) })));
	return faces.map(({ face, font }) => `@font-face{font-family:"${face.family}";font-weight:${face.bold ? 700 : 400};src:url(${font!.dataUrl})}`).join('');
}
