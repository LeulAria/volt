/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The pixel size of a PNG, JPEG, GIF or WebP from its first bytes: pictures are cropped to their frame, never stretched. */
export function pictureSize(dataUrl: string): { w: number; h: number } | undefined {
	// Whole groups of four only: a cut or padded tail is not base64.
	const head = dataUrl.slice(dataUrl.indexOf(',') + 1, dataUrl.indexOf(',') + 400_001).replace(/[^A-Za-z0-9+/]/g, '');
	const raw = atob(head.slice(0, head.length - head.length % 4));
	const at = (i: number) => raw.charCodeAt(i), two = (i: number) => at(i) * 256 + at(i + 1);
	if (raw.startsWith('\x89PNG')) {
		return { w: two(18), h: two(22) };
	}
	if (raw.startsWith('GIF8')) {
		return { w: at(6) + at(7) * 256, h: at(8) + at(9) * 256 };
	}
	if (raw.startsWith('RIFF') && raw.slice(12, 16) === 'VP8X') {
		return { w: 1 + at(24) + at(25) * 256 + at(26) * 65536, h: 1 + at(27) + at(28) * 256 + at(29) * 65536 };
	}
	for (let i = 2; at(0) === 0xff && i < raw.length - 9;) {
		if (at(i) !== 0xff) { i++; continue; }
		if (at(i + 1) >= 0xc0 && at(i + 1) <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(at(i + 1))) {
			return { w: two(i + 7), h: two(i + 5) };
		}
		i += 2 + two(i + 2);
	}
	return undefined;
}
