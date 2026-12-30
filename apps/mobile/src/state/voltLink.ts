/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { buildVoltLink, type Collections, historyOf, parseVoltLink, parseVoltOpenUrl, projectOf, selectProjects, uriPath, VOLT_OPEN_PAGE, type VoltLink } from '@volt/client-core';
import { fromBase64Url, toBase64Url } from './pairingLink';

/** What a link can name. `chat` is not here: `volt://chat/<id>` (widgets, notifications) is the chat screen's own route. */
const LINK_KIND = /^volt(?:-[a-z]+)?:\/\/(?:session|file|artifact|ticket|pr|project|note|automation|memory|skill|inbox)(?:[/?#]|$)/i;

function isOpenPage(url: string): boolean {
	return url.toLowerCase().startsWith(VOLT_OPEN_PAGE) && /^(?:[/?#]|$)/.test(url.slice(VOLT_OPEN_PAGE.length));
}

/** The route a link screen is opened with; the link itself travels packed, the router would decode it. */
export function linkScreenHref(link: VoltLink): string {
	return `/link?to64=${toBase64Url(buildVoltLink(link))}`;
}

/**
 * The route for a link that opened the app: `volt://session/…` and the rest, or the web page that
 * carries one (`https://getvolt.dev/open#…`). Undefined for anything else; `/link` alone, which says
 * the link can't be opened, for one of these with a target Volt refuses.
 */
export function voltLinkHref(url: string): string | undefined {
	const text = url.trim();
	const page = isOpenPage(text);
	const link = page ? parseVoltOpenUrl(text) : parseVoltLink(text);
	if (!page && !LINK_KIND.test(text)) {
		// `volt://chat/<id>` keeps its route, unless it names a computer.
		return link?.env ? linkScreenHref(link) : undefined;
	}
	return link ? linkScreenHref(link) : '/link';
}

/** The link in the link screen's `to64` parameter, checked again: a route can be opened from anywhere. */
export function voltLinkParam(value: string | string[] | undefined): VoltLink | undefined {
	const packed = Array.isArray(value) ? value[0] : value;
	const text = packed ? fromBase64Url(packed) : undefined;
	return text ? parseVoltLink(text) : undefined;
}

export interface ILinkComputers {
	readonly environments: readonly { readonly environmentId: string }[];
	readonly activeId?: string;
}

/** Which computer the link is on: the one shown, another paired one, or one this phone doesn't know. */
export function linkComputer(link: VoltLink, computers: ILinkComputers): 'here' | 'other' | 'unpaired' {
	if (!link.env) {
		return computers.environments.length ? 'here' : 'unpaired';
	}
	if (!computers.environments.some(environment => environment.environmentId === link.env)) {
		return 'unpaired';
	}
	return computers.activeId === link.env ? 'here' : 'other';
}

export type LinkStep =
	/** The target's route. */
	| { readonly kind: 'open'; readonly pathname: string; readonly params?: Readonly<Record<string, string>> }
	/** Which project has the pull request's repository is asked of the computer. */
	| { readonly kind: 'findPull'; readonly owner: string; readonly repo: string; readonly number: number }
	/** The computer's data isn't here yet. */
	| { readonly kind: 'wait' }
	| { readonly kind: 'missing'; readonly text: string };

const missing = (text: string): LinkStep => ({ kind: 'missing', text });

/** Where a link leads on this phone. `live`: the collections are the computer's current ones, so what is absent is gone. */
export function linkStep(link: VoltLink, cols: Collections, live: boolean): LinkStep {
	switch (link.kind) {
		case 'inbox':
			return { kind: 'open', pathname: '/inbox' };
		case 'session':
			if (historyOf(cols)[link.id]) {
				return { kind: 'open', pathname: '/chat/[id]', params: { id: link.id } };
			}
			return live ? missing('This chat was deleted.') : { kind: 'wait' };
		case 'project':
			if (selectProjects(cols).some(project => project.id === link.id)) {
				return { kind: 'open', pathname: '/project/[id]', params: { id: link.id } };
			}
			return live ? missing('This project isn\'t in Volt on that computer anymore.') : { kind: 'wait' };
		case 'file': {
			const root = fileRoot(link, cols);
			if (root) {
				const path = `${root.replace(/[\\/]+$/, '')}/${link.path}`;
				return { kind: 'open', pathname: '/file', params: { path, ...(link.line ? { line: String(link.line) } : {}) } };
			}
			return live ? missing('The project this file is in isn\'t in Volt on that computer.') : { kind: 'wait' };
		}
		case 'pr':
			return live ? { kind: 'findPull', owner: link.owner, repo: link.repo, number: link.number } : { kind: 'wait' };
		case 'artifact':
			return missing('Artifacts open in Volt on your computer.');
		case 'ticket':
			return missing('Tickets open in Volt on your computer.');
		case 'note':
			return missing('Notes open in Volt on your computer.');
		case 'automation':
			return missing('This automation opens in Volt on your computer.');
		case 'memory':
			return missing('Memories open in Volt on your computer.');
		case 'skill':
			return missing('Skills open in Volt on your computer.');
	}
}

/** The folder a file link is relative to: its chat's checkout, else its project, else the only project there is. */
function fileRoot(link: Extract<VoltLink, { kind: 'file' }>, cols: Collections): string | undefined {
	const projects = selectProjects(cols);
	const chat = link.chat ? historyOf(cols)[link.chat] : undefined;
	const chatRoot = chat && (chat.worktreePath || uriPath(chat.workspaceFolder) || uriPath(projectOf(cols, chat.id)?.root));
	if (chatRoot) {
		return chatRoot;
	}
	if (link.project) {
		return projects.find(project => project.id === link.project)?.path || undefined;
	}
	return !link.chat && projects.length === 1 ? projects[0].path : undefined;
}

/** The first project whose repository the pull request is in. `repoOf` asks the computer (undefined: not a GitHub repository). */
export async function findPullRoot(owner: string, repo: string, roots: readonly string[], repoOf: (root: string) => Promise<{ readonly owner: string; readonly name: string } | undefined>): Promise<string | undefined> {
	// gh runs once per project: a few at a time keeps it from flooding the computer.
	const parallel = 3;
	for (let i = 0; i < roots.length; i += parallel) {
		const batch = roots.slice(i, i + parallel);
		const repos = await Promise.all(batch.map(root => repoOf(root).catch(() => undefined)));
		const at = repos.findIndex(found => found?.owner.toLowerCase() === owner.toLowerCase() && found.name.toLowerCase() === repo.toLowerCase());
		if (at >= 0) {
			return batch[at];
		}
	}
	return undefined;
}

//#region The link a pairing interrupted

/** Pairing takes a walk to the computer; a link left longer than this is forgotten. */
const PENDING_MS = 10 * 60_000;

let pending: { readonly href: string; readonly at: number } | undefined;

/** Keeps the link to continue to once the phone is paired. */
export function holdLink(link: VoltLink, now = Date.now()): void {
	pending = { href: linkScreenHref(link), at: now };
}

/** The held link's route, once; undefined when there is none or it is too old. */
export function takeHeldLink(now = Date.now()): string | undefined {
	const held = pending;
	pending = undefined;
	return held && now - held.at < PENDING_MS ? held.href : undefined;
}

//#endregion
