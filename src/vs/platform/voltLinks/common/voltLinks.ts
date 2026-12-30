/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Links to a place in Volt: one parser for every form in use, one builder that writes a single form.
 *
 *   volt://session/<chatId>?env=<environmentId>&turn=<turnId>
 *   volt://file/<path in the project>?env=…&project=<projectId>&chat=<chatId>#L12-L20
 *   volt://artifact/<artifactId>?env=…&version=<n>
 *   volt://ticket/<tracker>/<key>?env=…
 *   volt://pr/<owner>/<repo>/<number>?env=…
 *   volt://project/<projectId>?env=…
 *   volt://note/<noteId>?env=…
 *   volt://automation/<automationId>?env=…
 *   volt://memory/<name>?env=…
 *   volt://skill/<name>?env=…
 *   volt://inbox?env=…
 *
 * `volt://chat/<id>` is the phone app's older name for `session`. The scheme is the release channel
 * (`volt`, `volt-beta`, `volt-nightly`; `code-oss` in a development build), so the right app opens.
 *
 * A link only navigates. It never carries a token, runs a command, sends a message, approves or
 * changes anything: whatever it asks for beyond the fields below is dropped here.
 */

export type VoltLinkTarget =
	| { readonly kind: 'session'; readonly id: string; readonly turn?: string }
	| { readonly kind: 'file'; readonly path: string; readonly project?: string; readonly chat?: string; readonly line?: number; readonly endLine?: number }
	| { readonly kind: 'artifact'; readonly id: string; readonly version?: number }
	| { readonly kind: 'ticket'; readonly tracker: string; readonly key: string }
	| { readonly kind: 'pr'; readonly owner: string; readonly repo: string; readonly number: number }
	| { readonly kind: 'project'; readonly id: string }
	| { readonly kind: 'note' | 'automation'; readonly id: string }
	| { readonly kind: 'memory' | 'skill'; readonly name: string }
	| { readonly kind: 'inbox' };

export type VoltLink = VoltLinkTarget & {
	/** The computer the target is on (`IEnvironmentDescriptor.environmentId`); none: this one. */
	readonly env?: string;
};

export const VOLT_LINK_SCHEMES = ['volt', 'volt-beta', 'volt-nightly', 'code-oss'] as const;
export type VoltLinkScheme = typeof VOLT_LINK_SCHEMES[number];

/** The page that opens a link from apps that only send `https`. The target stays after `#`, so it never reaches the server. */
export const VOLT_OPEN_PAGE = 'https://getvolt.dev/open';

const MAX_LINK_LENGTH = 4096;
const MAX_PART_LENGTH = 1024;

/** One decoded part, or undefined when it is empty, too long, badly encoded, encoded twice or holds control characters. */
function decodePart(raw: string | undefined): string | undefined {
	if (!raw) {
		return undefined;
	}
	let text: string;
	try {
		text = decodeURIComponent(raw);
	} catch {
		return undefined;
	}
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) {
			return undefined;
		}
	}
	return text.trim() && text.length <= MAX_PART_LENGTH ? text : undefined;
}

/** A path inside a project: relative, with no way out of it, however it is written or encoded. */
export function isSafeVoltLinkPath(path: string): boolean {
	if (!path || /^[\\/~]/.test(path) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) || /%(?:2e|2f|5c)/i.test(path)) {
		return false;
	}
	return !path.split(/[\\/]/).some(segment => segment === '..');
}

function parseLines(fragment: string): { line?: number; endLine?: number } {
	const match = /^L(\d{1,7})(?:-L?(\d{1,7}))?$/.exec(fragment);
	const line = match ? Number(match[1]) : 0;
	if (!match || line < 1) {
		return {};
	}
	const endLine = match[2] ? Number(match[2]) : undefined;
	return endLine !== undefined && endLine > line ? { line, endLine } : { line };
}

function parseTarget(kind: string, segments: readonly string[], query: ReadonlyMap<string, string>, fragment: string): VoltLinkTarget | undefined {
	const first = decodePart(segments[0]);
	const single = segments.length === 1 ? first : undefined;
	switch (kind) {
		case 'session':
		case 'chat': {
			const turn = query.get('turn');
			return single ? { kind: 'session', id: single, ...(turn ? { turn } : {}) } : undefined;
		}
		case 'file': {
			const parts = segments.map(decodePart);
			if (!parts.length || parts.some(part => part === undefined)) {
				return undefined;
			}
			const path = parts.join('/');
			const project = query.get('project');
			const chat = query.get('chat');
			return isSafeVoltLinkPath(path) ? { kind: 'file', path, ...(project ? { project } : {}), ...(chat ? { chat } : {}), ...parseLines(fragment) } : undefined;
		}
		case 'artifact': {
			const version = /^[1-9]\d{0,6}$/.test(query.get('version') ?? '') ? Number(query.get('version')) : undefined;
			return single ? { kind: 'artifact', id: single, ...(version ? { version } : {}) } : undefined;
		}
		case 'ticket': {
			// A key may hold a slash (`owner/repo#12`), written encoded or not.
			const rest = segments.slice(1).map(decodePart);
			return first && rest.length && rest.every(part => part !== undefined) ? { kind: 'ticket', tracker: first, key: rest.join('/') } : undefined;
		}
		case 'pr': {
			const owner = first;
			const repo = decodePart(segments[1]);
			return segments.length === 3 && owner && repo && /^[1-9]\d{0,9}$/.test(segments[2]) ? { kind: 'pr', owner, repo, number: Number(segments[2]) } : undefined;
		}
		case 'project':
			return single ? { kind: 'project', id: single } : undefined;
		case 'note':
		case 'automation':
			return single ? { kind, id: single } : undefined;
		case 'memory':
		case 'skill':
			return single ? { kind, name: single } : undefined;
		case 'inbox':
			return segments.length ? undefined : { kind: 'inbox' };
	}
	return undefined;
}

/** The place a `volt://` link names, or undefined when it is not one Volt opens. */
export function parseVoltLink(href: string): VoltLink | undefined {
	if (href.length > MAX_LINK_LENGTH) {
		return undefined;
	}
	const match = /^([a-z][a-z0-9-]*):\/\/([a-z]+)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#(.*))?$/i.exec(href.trim());
	if (!match || !(VOLT_LINK_SCHEMES as readonly string[]).includes(match[1].toLowerCase())) {
		return undefined;
	}
	const segments = match[3] ? match[3].replace(/\/$/, '').split('/') : [];
	const query = new Map<string, string>();
	for (const pair of (match[4] ?? '').split('&')) {
		const at = pair.indexOf('=');
		const value = at > 0 ? decodePart(pair.slice(at + 1)) : undefined;
		if (value !== undefined && !query.has(pair.slice(0, at))) {
			query.set(pair.slice(0, at), value);
		}
	}
	const target = parseTarget(match[2].toLowerCase(), segments, query, match[5] ?? '');
	const env = query.get('env');
	return target && { ...target, ...(env ? { env } : {}) };
}

/** The one written form of a link. */
export function buildVoltLink(link: VoltLink, scheme: VoltLinkScheme = 'volt'): string {
	const query: string[] = [];
	const add = (name: string, value: string | number | undefined) => {
		if (value !== undefined && value !== '') {
			query.push(`${name}=${encodeURIComponent(String(value))}`);
		}
	};
	let path: string;
	let fragment = '';
	add('env', link.env);
	switch (link.kind) {
		case 'session':
			path = `session/${encodeURIComponent(link.id)}`;
			add('turn', link.turn);
			break;
		case 'file':
			path = `file/${link.path.split(/[\\/]/).map(encodeURIComponent).join('/')}`;
			add('project', link.project);
			add('chat', link.chat);
			fragment = link.line ? `#L${link.line}${link.endLine && link.endLine > link.line ? `-L${link.endLine}` : ''}` : '';
			break;
		case 'artifact':
			path = `artifact/${encodeURIComponent(link.id)}`;
			add('version', link.version);
			break;
		case 'ticket':
			path = `ticket/${encodeURIComponent(link.tracker)}/${encodeURIComponent(link.key)}`;
			break;
		case 'pr':
			path = `pr/${encodeURIComponent(link.owner)}/${encodeURIComponent(link.repo)}/${link.number}`;
			break;
		case 'project':
		case 'note':
		case 'automation':
			path = `${link.kind}/${encodeURIComponent(link.id)}`;
			break;
		case 'memory':
		case 'skill':
			path = `${link.kind}/${encodeURIComponent(link.name)}`;
			break;
		case 'inbox':
			path = 'inbox';
			break;
	}
	return `${scheme}://${path}${query.length ? `?${query.join('&')}` : ''}${fragment}`;
}

/** The `https` link chat apps can send. */
export function buildVoltOpenUrl(link: VoltLink, scheme: VoltLinkScheme = 'volt'): string {
	return `${VOLT_OPEN_PAGE}#${encodeURIComponent(buildVoltLink(link, scheme))}`;
}

/** The link inside an open page URL (or its fragment alone), checked like any other. */
export function parseVoltOpenUrl(url: string): VoltLink | undefined {
	const target = decodeVoltOpenFragment(url.includes('#') ? url.slice(url.indexOf('#') + 1) : url);
	return target ? parseVoltLink(target) : undefined;
}

/**
 * Whether a link names a file in a project. `volt://file/<absolute path>` is also VS Code's form for a
 * file on this disk; only a Volt link says which project, chat, computer or `#L` line it means.
 */
export function isVoltProjectFileLink(href: string): boolean {
	const link = parseVoltLink(href);
	return link?.kind === 'file' && !!(link.project || link.chat || link.env || link.line);
}

function decodeVoltOpenFragment(fragment: string): string | undefined {
	try {
		return decodeURIComponent(fragment);
	} catch {
		return undefined;
	}
}
