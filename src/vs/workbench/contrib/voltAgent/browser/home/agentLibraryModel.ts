/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { VoltArtifactKind } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { AgentCustomizationKind, kindInfo } from '../customize/agentCustomize.js';

/**
 * The Library's tree, decided here and drawn by agentLibraryTree.ts: three headings (Made here,
 * What your agents know, Connected), the kinds under each, and what a heading says while it loads,
 * when a part of it could not be read, and when a kind has more than fits.
 */

export type LibraryHeading = 'made' | 'known' | 'connected';

export type LibraryKind = 'artifact' | 'design' | 'note' | 'board' | 'chatApp' | AgentCustomizationKind;

/** Where items come from. Each is read once, when a heading that shows it is first opened. */
export type LibrarySourceId = 'artifacts' | 'designs' | 'boards' | 'notes' | 'chatApps' | 'customize';

export const LIBRARY_HEADINGS: readonly LibraryHeading[] = ['made', 'known', 'connected'];

const HEADING_KINDS: Readonly<Record<LibraryHeading, readonly LibraryKind[]>> = {
	made: ['artifact', 'design', 'note', 'board'],
	known: ['rule', 'memory', 'skill', 'command', 'subagent'],
	connected: ['mcp', 'plugin', 'hook', 'chatApp'],
};

export const HEADING_SOURCES: Readonly<Record<LibraryHeading, readonly LibrarySourceId[]>> = {
	made: ['artifacts', 'designs', 'boards', 'notes'],
	known: ['customize'],
	connected: ['chatApps', 'customize'],
};

export const LIBRARY_SOURCES: readonly LibrarySourceId[] = ['artifacts', 'designs', 'boards', 'notes', 'chatApps', 'customize'];

/** Rows a kind shows before Show More, and how many each Show More adds. */
export const LIBRARY_PAGE_SIZE = 20;

export interface ILibraryItem {
	/** Unique within its kind. */
	readonly id: string;
	readonly kind: LibraryKind;
	readonly label: string;
	/** What sort of file an artifact is, for its icon. */
	readonly artifact?: VoltArtifactKind;
	/** Made items list newest first by it; without it, by name. */
	readonly updatedAt?: number;
	/** The project it was made in. */
	readonly project?: string;
	/** The chat that made it, while that chat exists: Open Chat goes there. */
	readonly chat?: { readonly id: string; readonly title: string };
	/** Something other than project and chat to say on the row: a connection's state. */
	readonly note?: string;
	readonly open: (preserveFocus: boolean) => unknown;
	/** More to do with it, in the row's menu after Open. */
	readonly actions?: readonly ILibraryItemAction[];
}

export interface ILibraryItemAction {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly run: () => unknown;
}

export interface ILibrarySourceState {
	readonly status: 'idle' | 'loading' | 'ready' | 'error';
	/** What it last held; kept through a reload, and through one that failed. */
	readonly items: readonly ILibraryItem[];
}

export type LibrarySources = Readonly<Record<LibrarySourceId, ILibrarySourceState>>;

export type LibraryNode =
	| { readonly type: 'heading'; readonly heading: LibraryHeading }
	| { readonly type: 'kind'; readonly kind: LibraryKind; readonly count: number }
	| { readonly type: 'item'; readonly item: ILibraryItem }
	| { readonly type: 'more'; readonly kind: LibraryKind; readonly hidden: number }
	| { readonly type: 'connectChatApp' }
	| { readonly type: 'loading'; readonly heading: LibraryHeading }
	| { readonly type: 'error'; readonly heading: LibraryHeading; readonly source: LibrarySourceId }
	| { readonly type: 'empty'; readonly heading: LibraryHeading };

export interface ILibraryTreeNode {
	readonly node: LibraryNode;
	readonly children?: readonly ILibraryTreeNode[];
}

export interface ILibraryTreeInput {
	readonly sources: LibrarySources;
	/** Rows to show per kind; {@link LIBRARY_PAGE_SIZE} when unset. */
	readonly limits?: ReadonlyMap<LibraryKind, number>;
	/** Chat apps can be connected in this Volt (its command is there). */
	readonly canConnectChatApp?: boolean;
	/** Loading has taken long enough to say so; before that a heading stays quiet instead of flickering. */
	readonly showLoading?: boolean;
}

/** The rows of the whole tree. Always the three headings; a kind with nothing in it is left out. */
export function libraryTree(input: ILibraryTreeInput): ILibraryTreeNode[] {
	return LIBRARY_HEADINGS.map(heading => ({ node: { type: 'heading', heading }, children: headingChildren(heading, input) }));
}

function headingChildren(heading: LibraryHeading, input: ILibraryTreeInput): ILibraryTreeNode[] {
	const sources = HEADING_SOURCES[heading];
	const items = sources.flatMap(source => input.sources[source].items);
	const rows: ILibraryTreeNode[] = [];
	for (const kind of HEADING_KINDS[heading]) {
		const row = kindRow(kind, items.filter(item => item.kind === kind), input);
		if (row) {
			rows.push(row);
		}
	}
	for (const source of sources) {
		if (input.sources[source].status === 'error') {
			rows.push({ node: { type: 'error', heading, source } });
		}
	}
	// A source read again keeps its rows and says nothing; only a first read has nothing to show yet.
	const waiting = sources.some(source => input.sources[source].status === 'loading' && !input.sources[source].items.length);
	if (waiting) {
		if (input.showLoading) {
			rows.push({ node: { type: 'loading', heading } });
		}
	} else if (!rows.length && sources.every(source => input.sources[source].status === 'ready')) {
		rows.push({ node: { type: 'empty', heading } });
	}
	return rows;
}

function kindRow(kind: LibraryKind, items: readonly ILibraryItem[], input: ILibraryTreeInput): ILibraryTreeNode | undefined {
	const connect = kind === 'chatApp' && !!input.canConnectChatApp && input.sources.chatApps.status === 'ready';
	if (!items.length) {
		// No chat app yet: the offer itself, not a group to open first.
		return connect ? { node: { type: 'connectChatApp' } } : undefined;
	}
	const limit = input.limits?.get(kind) ?? LIBRARY_PAGE_SIZE;
	const sorted = sortLibraryItems(items);
	const shown = sorted.slice(0, limit);
	const children: ILibraryTreeNode[] = shown.map(item => ({ node: { type: 'item', item } }));
	if (sorted.length > shown.length) {
		children.push({ node: { type: 'more', kind, hidden: sorted.length - shown.length } });
	}
	if (connect) {
		children.push({ node: { type: 'connectChatApp' } });
	}
	return { node: { type: 'kind', kind, count: items.length }, children };
}

/** Newest first; items without a time (what is installed or connected) by name. */
export function sortLibraryItems(items: readonly ILibraryItem[]): ILibraryItem[] {
	return [...items].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.label.localeCompare(b.label));
}

/** Everything was read and there is nothing anywhere: the welcome view takes the tree's place. */
export function isLibraryEmpty(sources: LibrarySources): boolean {
	return LIBRARY_SOURCES.every(source => sources[source].status === 'ready' && !sources[source].items.length);
}

/**
 * The sources to read now: those of the open headings. When those turn out to hold nothing, the
 * rest too, because only then can the Library say whether it is empty.
 */
export function librarySourcesToLoad(open: ReadonlySet<LibraryHeading>, sources: LibrarySources): LibrarySourceId[] {
	const wanted = LIBRARY_SOURCES.filter(source => LIBRARY_HEADINGS.some(heading => open.has(heading) && HEADING_SOURCES[heading].includes(source)));
	const nothingYet = wanted.length > 0 && wanted.every(source => sources[source].status === 'ready' && !sources[source].items.length);
	return (nothingYet ? LIBRARY_SOURCES : wanted).filter(source => sources[source].status === 'idle');
}

/** A row's identity, the same through reloads: folding, focus and selection follow it. */
export function libraryNodeId(node: LibraryNode): string {
	switch (node.type) {
		case 'heading': return `heading:${node.heading}`;
		case 'kind': return `kind:${node.kind}`;
		case 'item': return `item:${node.item.kind}:${node.item.id}`;
		case 'more': return `more:${node.kind}`;
		case 'connectChatApp': return 'connectChatApp';
		case 'loading': return `loading:${node.heading}`;
		case 'error': return `error:${node.heading}:${node.source}`;
		case 'empty': return `empty:${node.heading}`;
	}
}

//#region Words

function headingLabel(heading: LibraryHeading): string {
	switch (heading) {
		case 'made': return localize('voltAgent.library.madeHere', "Made here");
		case 'known': return localize('voltAgent.library.known', "What your agents know");
		case 'connected': return localize('voltAgent.library.connected', "Connected");
	}
}

function kindLabel(kind: LibraryKind): string {
	switch (kind) {
		case 'artifact': return localize('voltAgent.library.artifacts', "Artifacts");
		case 'design': return localize('voltAgent.library.designs', "Designs");
		case 'board': return localize('voltAgent.library.boards', "Scratch boards");
		case 'note': return localize('voltAgent.library.notes', "Notes");
		case 'chatApp': return localize('voltAgent.library.chatApps', "Chat apps");
		default: return kindInfo(kind).plural;
	}
}

function sourceLabel(source: LibrarySourceId): string {
	switch (source) {
		case 'artifacts': return localize('voltAgent.library.source.artifacts', "artifacts");
		case 'designs': return localize('voltAgent.library.source.designs', "designs");
		case 'boards': return localize('voltAgent.library.source.boards', "Scratch boards");
		case 'notes': return localize('voltAgent.library.source.notes', "notes");
		case 'chatApps': return localize('voltAgent.library.source.chatApps', "chat apps");
		case 'customize': return localize('voltAgent.library.source.customize', "skills and plugins");
	}
}

export function libraryNodeLabel(node: LibraryNode): string {
	switch (node.type) {
		case 'heading': return headingLabel(node.heading);
		case 'kind': return kindLabel(node.kind);
		case 'item': return node.item.label;
		case 'more': return localize('voltAgent.library.more', "Show More ({0})", node.hidden);
		case 'connectChatApp': return localize('voltAgent.library.connectChatApp', "Connect a Chat App");
		case 'loading': return localize('voltAgent.library.loading', "Loading");
		case 'error': return localize('voltAgent.library.error', "Could not read {0}. Retry", sourceLabel(node.source));
		case 'empty': switch (node.heading) {
			case 'made': return localize('voltAgent.library.emptyMade', "Nothing made yet");
			case 'known': return localize('voltAgent.library.emptyKnown', "No rules, memories or skills yet");
			case 'connected': return localize('voltAgent.library.emptyConnected', "Nothing connected");
		}
	}
}

/** The muted text after the label: a kind's count, or an item's project and chat. */
export function libraryNodeDetail(node: LibraryNode): string {
	switch (node.type) {
		case 'kind': return node.count ? String(node.count) : '';
		case 'item': return node.item.note ?? [node.item.project, node.item.chat?.title].filter(Boolean).join(' · ');
		default: return '';
	}
}

/** The row as a screen reader says it. */
export function libraryNodeAriaLabel(node: LibraryNode): string {
	switch (node.type) {
		case 'kind': return node.count ? localize('voltAgent.library.kindAria', "{0}, {1}", kindLabel(node.kind), node.count) : kindLabel(node.kind);
		case 'item': {
			const { item } = node;
			return [
				item.label,
				kindLabel(item.kind),
				item.note,
				item.project && localize('voltAgent.library.projectAria', "project {0}", item.project),
				item.chat && localize('voltAgent.library.chatAria', "chat {0}", item.chat.title),
			].filter(Boolean).join(', ');
		}
		default: return libraryNodeLabel(node);
	}
}

//#endregion
