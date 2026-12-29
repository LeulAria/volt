/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fromBase64, htmlToText } from './channelKit.js';

/**
 * Reads the mail a person writes to Volt: who wrote it, whether that is proven, and the new words in
 * it. A `From` line can say anything, so a sender counts only when Gmail checked it.
 */

export interface IMail {
	/** In order, names in lower case, folded lines joined. */
	readonly headers: readonly (readonly [name: string, value: string])[];
	readonly body: string;
}

export function parseMail(raw: string): IMail {
	const text = raw.replace(/\r\n?/g, '\n');
	const end = text.startsWith('\n') ? 0 : text.indexOf('\n\n');
	const head = end < 0 ? text : text.slice(0, end);
	const headers: [string, string][] = [];
	for (const line of head.replace(/\n[ \t]+/g, ' ').split('\n')) {
		const at = line.indexOf(':');
		if (at > 0) {
			headers.push([line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]);
		}
	}
	return { headers, body: end < 0 ? '' : text.slice(end).replace(/^\n{1,2}/, '') };
}

export function mailHeaders(mail: IMail, name: string): string[] {
	return mail.headers.filter(header => header[0] === name).map(header => header[1]);
}

export function mailHeader(mail: IMail, name: string): string {
	return mailHeaders(mail, name)[0] ?? '';
}

function decodeBytes(bytes: Uint8Array, charset: string): string {
	try {
		return new TextDecoder(charset || 'utf-8').decode(bytes);
	} catch {
		return new TextDecoder().decode(bytes);
	}
}

/** Quoted-printable. What is not encoded was decoded as UTF-8 when it arrived. */
function quotedPrintable(text: string, charset: string): string {
	return text.replace(/=[ \t]*\n/g, '').replace(/(?:=[0-9A-Fa-f]{2})+/g, run =>
		decodeBytes(Uint8Array.from(run.slice(1).split('='), pair => parseInt(pair, 16)), charset));
}

function base64Bytes(text: string): Uint8Array {
	const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
	try {
		// The end can be missing: only the first part of a long mail is read.
		return fromBase64(clean.slice(0, clean.length % 4 === 1 ? -1 : undefined));
	} catch {
		return new Uint8Array();
	}
}

/** `=?utf-8?B?...?=` in a subject or a name. */
export function decodeWords(text: string): string {
	return text.replace(/(=\?[^?\s]+\?[bq]\?[^?\s]*\?=)\s+(?==\?)/gi, '$1')
		.replace(/=\?([^?*\s]+)(?:\*[^?]*)?\?([bq])\?([^?\s]*)\?=/gi, (_all, charset: string, kind: string, data: string) =>
			kind.toLowerCase() === 'b' ? decodeBytes(base64Bytes(data), charset) : quotedPrintable(data.replace(/_/g, ' '), charset));
}

/** Takes out quoted strings and comments: a sender chooses what they say. */
function bare(text: string): string {
	let out = text.replace(/"(?:\\.|[^"\\])*"/g, '');
	for (let before = ''; before !== out;) {
		before = out;
		out = out.replace(/\([^()]*\)/g, '');
	}
	return out;
}

const ADDRESS = /[^\s<>,;:"()@]+@[\w-]+(?:\.[\w-]+)+/g;

export function mailAddresses(value: string): string[] {
	return (bare(value).match(ADDRESS) ?? []).map(address => address.toLowerCase());
}

/** The one address in `From`, or undefined: several could make the checked one differ from the one read. */
export function mailSender(mail: IMail): { readonly address: string; readonly name: string } | undefined {
	const from = mailHeaders(mail, 'from');
	const addresses = from.length === 1 ? mailAddresses(from[0]) : [];
	if (addresses.length !== 1) {
		return undefined;
	}
	const name = decodeWords(from[0].replace(/<[^>]*>\s*$/, '')).replace(/^\s*"|"\s*$/g, '').trim();
	return { address: addresses[0], name: name || addresses[0] };
}

/**
 * Whether Gmail found that the mail really comes from the sender's domain (DMARC, or a DKIM signature
 * of that domain). Gmail writes its result above anything the sender put in the mail.
 */
export function isProvenSender(mail: IMail, address: string): boolean {
	const [server, ...results] = bare(mailHeader(mail, 'authentication-results')).split(';').map(part => part.trim());
	if (server?.toLowerCase() !== 'mx.google.com') {
		return false;
	}
	const domain = address.slice(address.lastIndexOf('@') + 1);
	const covers = (other: string | undefined) => !!other && (domain === other.toLowerCase() || domain.endsWith(`.${other.toLowerCase()}`));
	const dmarc = results.filter(result => /^dmarc=/i.test(result));
	if (dmarc.length) {
		return dmarc.length === 1 && /^dmarc=pass\b/i.test(dmarc[0]) && covers(/\bheader\.from=([\w.-]+)/i.exec(dmarc[0])?.[1]);
	}
	return results.some(result => /^dkim=pass\b/i.test(result) && covers(/\bheader\.[id]=[^\s@]*@?([\w.-]+)/i.exec(result)?.[1]));
}

/** Newsletters, bounces and other programs: answering them starts a loop. */
export function isAutomaticMail(mail: IMail): boolean {
	const automatic = mailHeader(mail, 'auto-submitted').toLowerCase();
	return (!!automatic && automatic !== 'no') || /bulk|junk|list/i.test(mailHeader(mail, 'precedence')) || !!mailHeader(mail, 'list-id') || !!mailHeader(mail, 'x-autoreply');
}

function partText(mail: IMail, depth: number): { readonly text: string; readonly html: boolean } | undefined {
	const type = mailHeader(mail, 'content-type') || 'text/plain';
	const parameter = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|([^\\s;]+))`, 'i').exec(type)?.slice(1).find(Boolean) ?? '';
	if (/^multipart\//i.test(type)) {
		const boundary = parameter('boundary');
		if (!boundary || depth > 6) {
			return undefined;
		}
		const parts = `\n${mail.body}`.split(`\n--${boundary}`).slice(1).filter(part => !part.startsWith('--'))
			.map(part => partText(parseMail(part.replace(/^[^\n]*\n/, '')), depth + 1)).filter(part => part !== undefined);
		return parts.find(part => !part.html) ?? parts[0];
	}
	if (!/^text\/(plain|html)\b/i.test(type) || /^attachment/i.test(mailHeader(mail, 'content-disposition'))) {
		return undefined;
	}
	const encoding = mailHeader(mail, 'content-transfer-encoding').toLowerCase();
	const charset = parameter('charset');
	const text = encoding === 'base64' ? decodeBytes(base64Bytes(mail.body), charset) : encoding === 'quoted-printable' ? quotedPrintable(mail.body, charset) : mail.body;
	return { text, html: /^text\/html/i.test(type) };
}

/** The new words in a mail: without the mails it answers and the signature. */
export function mailText(mail: IMail): string {
	const part = partText(mail, 0);
	const text = !part ? '' : part.html ? htmlToText(part.text.replace(/<blockquote[\s\S]*<\/blockquote\s*>/gi, '').replace(/<div class="gmail_attr"[\s\S]*?<\/div>/gi, '')) : part.text;
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const kept: string[] = [];
	for (const [index, line] of lines.entries()) {
		if (/^-- $/.test(line) || /^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim())) {
			break;
		}
		if (!line.startsWith('>')) {
			kept.push(line);
			continue;
		}
		if (index && !lines[index - 1].startsWith('>')) {
			// "On Monday, Ann <ann@example.com> wrote:", in any language, over one or two lines.
			while (kept.length && !kept[kept.length - 1].trim()) {
				kept.pop();
			}
			if (/:\s*$/.test(kept[kept.length - 1] ?? '')) {
				const last = kept.pop()!;
				if (!/@|\d{4}/.test(last) && /@|\d{4}/.test(kept[kept.length - 1] ?? '')) {
					kept.pop();
				}
			}
		}
	}
	return kept.join('\n').trim();
}
