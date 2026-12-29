/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { isEqualOrParent, basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { canonicalProjectRoot, uriFromStoredRoot } from './sessionContext.js';

/**
 * A project space: several folders, files, links, artifacts, notes and boards under one name and one
 * `#handle`. It is extra to the folder projects of the chat list (`IVoltProjectRecord`), which keep
 * working on their own: a space points at folders, it never moves a chat or a folder.
 */

export const PROJECT_SPACE_ITEM_KINDS = ['file', 'folder', 'link', 'artifact', 'note', 'board', 'design'] as const;
export type VoltProjectSpaceItemKind = typeof PROJECT_SPACE_ITEM_KINDS[number];

/** A file, page or document of the space: what it is, how to find it, and its name. Never its content. */
export interface IVoltProjectSpaceItem {
	readonly kind: VoltProjectSpaceItemKind;
	/** `file` / `folder`: a URI. `link`: an http(s) URL. The others: the id its own service knows. */
	readonly ref: string;
	readonly label: string;
}

/** As the chat list's project icons (`VoltProjectIcon`), which checks it before drawing. */
export type VoltProjectSpaceIcon =
	| { readonly kind: 'monogram'; readonly letters?: string; readonly color?: string }
	| { readonly kind: 'codicon'; readonly id: string; readonly color?: string }
	| { readonly kind: 'image'; readonly dataUrl: string };

export interface IVoltProjectSpace {
	readonly id: string;
	readonly name: string;
	/** Unique, lower case, without the `#`. */
	readonly handle: string;
	readonly icon?: VoltProjectSpaceIcon;
	/** The first is the primary: a chat started in the space works there. */
	readonly folders: readonly URI[];
	readonly items: readonly IVoltProjectSpaceItem[];
	/**
	 * Chats started in the space or added to it. Only these get its folders and its context. A chat
	 * that merely runs in one of its folders is listed under it, and keeps the access it had.
	 */
	readonly chats: readonly string[];
	/** What every chat of the space is told. */
	readonly instructions?: string;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface IVoltProjectSpaceDraft {
	readonly name: string;
	readonly handle?: string;
	readonly icon?: VoltProjectSpaceIcon;
	readonly folders?: readonly URI[];
	readonly items?: readonly IVoltProjectSpaceItem[];
	readonly chats?: readonly string[];
	readonly instructions?: string;
}

/** What to change; unset fields stay. `icon: null` goes back to the default icon. */
export interface IVoltProjectSpacePatch {
	readonly name?: string;
	readonly handle?: string;
	readonly icon?: VoltProjectSpaceIcon | null;
	readonly instructions?: string;
	readonly addFolders?: readonly URI[];
	readonly removeFolders?: readonly URI[];
	readonly primaryFolder?: URI;
	readonly addItems?: readonly IVoltProjectSpaceItem[];
	readonly removeItems?: readonly Pick<IVoltProjectSpaceItem, 'kind' | 'ref'>[];
	readonly addChats?: readonly string[];
	readonly removeChats?: readonly string[];
}

export const IVoltProjectSpacesService = createDecorator<IVoltProjectSpacesService>('voltProjectSpacesService');

/** The spaces, one JSON file in the user data folder that every window and the agent server share. */
export interface IVoltProjectSpacesService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Resolves once the file was read. */
	readonly whenReady: Promise<void>;
	/** In the order they were made. Empty until {@link whenReady}. */
	readonly spaces: readonly IVoltProjectSpace[];
	get(id: string): IVoltProjectSpace | undefined;
	/** The space a chat was started in or added to; the latest one when it was added to several. */
	spaceOfChat(sessionId: string): IVoltProjectSpace | undefined;
	create(draft: IVoltProjectSpaceDraft): Promise<IVoltProjectSpace>;
	/** Throws for an unknown space or a handle another space has. */
	update(id: string, patch: IVoltProjectSpacePatch): Promise<IVoltProjectSpace>;
	/** Forgets the space. Its folders, files and chats stay where they are. */
	remove(id: string): Promise<void>;
}

export const MAX_SPACE_NAME = 80;
export const MAX_SPACE_HANDLE = 32;
export const MAX_SPACE_INSTRUCTIONS = 4_000;
const MAX_SPACES = 200;
const MAX_FOLDERS = 32;
const MAX_ITEMS = 500;
const MAX_LABEL = 200;
const MAX_REF = 4_000;
const FILE_VERSION = 1;
/** `project: "this"` and `project: "all"` mean something else to the tools. */
const RESERVED_HANDLES = new Set(['this', 'all', 'none']);

//#region Handles

/** `Shop Front 2.0` → `shop-front-2-0`. Never only digits: `#123` is a pull request. */
export function handleFromName(name: string): string {
	const slug = name
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.slice(0, MAX_SPACE_HANDLE)
		.replace(/^-+|-+$/g, '');
	if (!slug) {
		return 'project';
	}
	return /^\d+$/.test(slug) || RESERVED_HANDLES.has(slug) ? `project-${slug}`.slice(0, MAX_SPACE_HANDLE) : slug;
}

/** The handle as stored: without `#`, slugged. Empty input gives undefined. */
export function normalizeHandle(value: string | undefined): string | undefined {
	const raw = value?.trim().replace(/^#+/, '').trim();
	return raw ? handleFromName(raw) : undefined;
}

/** `wanted`, or `wanted-2`, `wanted-3`, … when taken. */
export function uniqueHandle(wanted: string, taken: Iterable<string>): string {
	const used = new Set(taken);
	if (!used.has(wanted)) {
		return wanted;
	}
	for (let n = 2; ; n++) {
		const suffix = `-${n}`;
		const next = wanted.slice(0, MAX_SPACE_HANDLE - suffix.length).replace(/-+$/, '') + suffix;
		if (!used.has(next)) {
			return next;
		}
	}
}

/** The space `#handle` names (with or without the `#`). */
export function spaceByHandle(spaces: readonly IVoltProjectSpace[], value: string): IVoltProjectSpace | undefined {
	const handle = value.trim().replace(/^#/, '').toLowerCase();
	return handle ? spaces.find(space => space.handle === handle) : undefined;
}

/** The spaces a message names as `#handle`, each once, in the order they are named. */
export function spacesMentioned(spaces: readonly IVoltProjectSpace[], text: string): IVoltProjectSpace[] {
	const found = new Set<IVoltProjectSpace>();
	for (const match of text.matchAll(/(?:^|[\s(\[{"',;:])#([\p{L}\p{N}][\p{L}\p{N}-]*)/gu)) {
		const space = spaceByHandle(spaces, match[1].replace(/-+$/, ''));
		if (space) {
			found.add(space);
		}
	}
	return [...found];
}

//#endregion

//#region Changing the list

function oneLine(value: string, max: number): string {
	return value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function folderKey(folder: URI): string {
	return canonicalProjectRoot(folder).toString();
}

function mergeFolders(current: readonly URI[], added: readonly URI[]): URI[] {
	const folders = new Map(current.map(folder => [folderKey(folder), folder]));
	for (const folder of added) {
		const root = canonicalProjectRoot(folder);
		if (!folders.has(root.toString())) {
			folders.set(root.toString(), root);
		}
	}
	return [...folders.values()].slice(0, MAX_FOLDERS);
}

function itemKey(item: Pick<IVoltProjectSpaceItem, 'kind' | 'ref'>): string {
	return `${item.kind}:${item.ref}`;
}

/** A checked item; undefined for an unknown kind, an empty reference or a link that is not http(s). */
export function normalizeSpaceItem(value: unknown): IVoltProjectSpaceItem | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const raw = value as { kind?: unknown; ref?: unknown; label?: unknown };
	const kind = PROJECT_SPACE_ITEM_KINDS.find(candidate => candidate === raw.kind);
	const ref = typeof raw.ref === 'string' ? raw.ref.trim() : '';
	if (!kind || !ref || ref.length > MAX_REF || /[\u0000-\u001f]/.test(ref)) {
		return undefined;
	}
	if (kind === 'link' && !/^https?:\/\/[^\s/]/i.test(ref)) {
		return undefined;
	}
	const label = typeof raw.label === 'string' ? oneLine(raw.label, MAX_LABEL) : '';
	return { kind, ref, label: label || defaultItemLabel(kind, ref) };
}

function defaultItemLabel(kind: VoltProjectSpaceItemKind, ref: string): string {
	try {
		if (kind === 'file' || kind === 'folder') {
			return basename(uriFromStoredRoot(ref)) || ref;
		}
		if (kind === 'link') {
			const uri = URI.parse(ref);
			return oneLine(`${uri.authority}${uri.path === '/' ? '' : uri.path}`, MAX_LABEL) || ref;
		}
	} catch {
		// The reference itself names it.
	}
	return oneLine(ref, MAX_LABEL);
}

function mergeItems(current: readonly IVoltProjectSpaceItem[], added: readonly IVoltProjectSpaceItem[]): IVoltProjectSpaceItem[] {
	const items = new Map(current.map(item => [itemKey(item), item]));
	for (const value of added) {
		const item = normalizeSpaceItem(value);
		if (item) {
			items.set(itemKey(item), item);
		}
	}
	return [...items.values()].slice(0, MAX_ITEMS);
}

function instructionsOf(value: string | undefined): string | undefined {
	return value?.trim().slice(0, MAX_SPACE_INSTRUCTIONS) || undefined;
}

export function createSpace(spaces: readonly IVoltProjectSpace[], draft: IVoltProjectSpaceDraft, id: string, now: number): { readonly spaces: IVoltProjectSpace[]; readonly space: IVoltProjectSpace } {
	const name = oneLine(draft.name, MAX_SPACE_NAME);
	if (!name) {
		throw new Error('A project needs a name.');
	}
	if (spaces.length >= MAX_SPACES) {
		throw new Error(`There are already ${MAX_SPACES} projects. Remove one first.`);
	}
	const taken = spaces.map(space => space.handle);
	const asked = normalizeHandle(draft.handle);
	if (asked && taken.includes(asked)) {
		throw new Error(`#${asked} is already the handle of another project.`);
	}
	const instructions = instructionsOf(draft.instructions);
	const space: IVoltProjectSpace = {
		id,
		name,
		handle: asked ?? uniqueHandle(handleFromName(name), taken),
		...(draft.icon ? { icon: draft.icon } : {}),
		folders: mergeFolders([], draft.folders ?? []),
		items: mergeItems([], draft.items ?? []),
		chats: [...new Set(draft.chats ?? [])],
		...(instructions ? { instructions } : {}),
		createdAt: now,
		updatedAt: now,
	};
	return { spaces: [...spaces, space], space };
}

export function updateSpace(spaces: readonly IVoltProjectSpace[], id: string, patch: IVoltProjectSpacePatch, now: number): { readonly spaces: IVoltProjectSpace[]; readonly space: IVoltProjectSpace } {
	const current = spaces.find(space => space.id === id);
	if (!current) {
		throw new Error('That project no longer exists.');
	}
	const name = patch.name === undefined ? current.name : oneLine(patch.name, MAX_SPACE_NAME);
	if (!name) {
		throw new Error('A project needs a name.');
	}
	const handle = patch.handle === undefined ? current.handle : normalizeHandle(patch.handle);
	if (!handle) {
		throw new Error('A project needs a handle.');
	}
	if (spaces.some(space => space.id !== id && space.handle === handle)) {
		throw new Error(`#${handle} is already the handle of another project.`);
	}
	const goneFolders = new Set((patch.removeFolders ?? []).map(folderKey));
	let folders = mergeFolders(current.folders.filter(folder => !goneFolders.has(folderKey(folder))), patch.addFolders ?? []);
	if (patch.primaryFolder) {
		const key = folderKey(patch.primaryFolder);
		const primary = folders.find(folder => folderKey(folder) === key);
		if (primary) {
			folders = [primary, ...folders.filter(folder => folder !== primary)];
		}
	}
	const goneItems = new Set((patch.removeItems ?? []).map(itemKey));
	const goneChats = new Set(patch.removeChats ?? []);
	const instructions = patch.instructions === undefined ? current.instructions : instructionsOf(patch.instructions);
	const icon = patch.icon === undefined ? current.icon : patch.icon ?? undefined;
	const space: IVoltProjectSpace = {
		id,
		name,
		handle,
		...(icon ? { icon } : {}),
		folders,
		items: mergeItems(current.items.filter(item => !goneItems.has(itemKey(item))), patch.addItems ?? []),
		chats: [...new Set([...current.chats.filter(chat => !goneChats.has(chat)), ...(patch.addChats ?? [])])],
		...(instructions ? { instructions } : {}),
		createdAt: current.createdAt,
		updatedAt: now,
	};
	return { spaces: spaces.map(other => other.id === id ? space : other), space };
}

//#endregion

//#region The file

/**
 * The spaces of a stored file. A damaged entry is left out; a handle two entries share (two
 * machines' files merged by hand) is made unique. Throws when the text is not such a file at all.
 */
export function parseSpaces(text: string): IVoltProjectSpace[] {
	if (!text.trim()) {
		return [];
	}
	const raw = JSON.parse(text) as { spaces?: unknown } | unknown[] | null;
	const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray(raw.spaces) ? raw.spaces : undefined;
	if (!list) {
		throw new Error('not a project spaces file');
	}
	const spaces: IVoltProjectSpace[] = [];
	const ids = new Set<string>();
	for (const value of list) {
		const space = reviveSpace(value, spaces.map(other => other.handle));
		if (space && !ids.has(space.id)) {
			ids.add(space.id);
			spaces.push(space);
		}
	}
	return spaces;
}

function reviveSpace(value: unknown, taken: readonly string[]): IVoltProjectSpace | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const name = typeof raw.name === 'string' ? oneLine(raw.name, MAX_SPACE_NAME) : '';
	if (typeof raw.id !== 'string' || !raw.id || !name) {
		return undefined;
	}
	const folders: URI[] = [];
	for (const folder of Array.isArray(raw.folders) ? raw.folders : []) {
		if (typeof folder === 'string' && folder) {
			try {
				folders.push(uriFromStoredRoot(folder));
			} catch {
				// Not a folder: left out.
			}
		}
	}
	const updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : 0;
	const instructions = typeof raw.instructions === 'string' ? instructionsOf(raw.instructions) : undefined;
	return {
		id: raw.id,
		name,
		handle: uniqueHandle(normalizeHandle(typeof raw.handle === 'string' ? raw.handle : undefined) ?? handleFromName(name), taken),
		...(raw.icon && typeof raw.icon === 'object' ? { icon: raw.icon as VoltProjectSpaceIcon } : {}),
		folders: mergeFolders([], folders),
		items: mergeItems([], Array.isArray(raw.items) ? raw.items as IVoltProjectSpaceItem[] : []),
		chats: [...new Set((Array.isArray(raw.chats) ? raw.chats : []).filter((chat): chat is string => typeof chat === 'string' && !!chat))],
		...(instructions ? { instructions } : {}),
		createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : updatedAt,
		updatedAt,
	};
}

export function serializeSpaces(spaces: readonly IVoltProjectSpace[]): string {
	return JSON.stringify({ version: FILE_VERSION, spaces: spaces.map(space => ({ ...space, folders: space.folders.map(folder => folder.toString()) })) }, undefined, '\t');
}

//#endregion

//#region What a chat gets

/** A folder project turned into a space: same name, that folder as the primary. */
export function spaceDraftFromProject(project: { readonly root: URI; readonly displayName: string }): IVoltProjectSpaceDraft {
	return { name: project.displayName, folders: [project.root] };
}

/**
 * The folders a chat of the space may use besides its own: every folder the user added, without the
 * chat's checkout, its project's folder (a worktree chat leaves the main checkout alone) and anything
 * inside those.
 */
export function spaceExtraFolders(space: Pick<IVoltProjectSpace, 'folders'>, own: readonly (URI | undefined)[]): URI[] {
	const covered = own.filter((root): root is URI => !!root);
	return space.folders.filter(folder => !covered.some(root => isEqualOrParent(folder, root)));
}

/** A space's listing stays under about 200 tokens however much it holds. */
const CONTEXT_CHARS = 760;

/**
 * What an agent is told about its space: names and references only, read when needed. The
 * instructions follow in full, since half an instruction misleads.
 */
export function spaceContextBlock(space: IVoltProjectSpace): string {
	const head = `This chat is in the project "${space.name}" (#${space.handle}). Its parts, by reference; read one only when the task needs it:`;
	const lines = [
		...space.folders.map((folder, index) => `- folder${index === 0 ? ' (primary)' : ''}: ${pathOrUrl(folder)}`),
		...space.items.map(item => `- ${item.kind}: ${oneLine(item.label, 60)} (${shownRef(item)})`),
	];
	const shown: string[] = [];
	let used = head.length;
	for (const line of lines) {
		const text = line.length > 180 ? `${line.slice(0, 179)}…` : line;
		if (used + text.length + 1 > CONTEXT_CHARS - 60) {
			break;
		}
		shown.push(text);
		used += text.length + 1;
	}
	const left = lines.length - shown.length;
	return [
		head,
		...shown,
		...(left ? [`- and ${left} more: project_list with project "#${space.handle}"`] : []),
		...(space.instructions ? [`Project instructions:\n${space.instructions}`] : []),
	].join('\n');
}

/** Changes when what the agent is told changes, so a running chat hears it again only then. */
export function spaceContextKey(space: IVoltProjectSpace): string {
	const text = spaceContextBlock(space);
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
	}
	return `${space.id}:${hash.toString(36)}`;
}

function pathOrUrl(uri: URI): string {
	return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}

/** An item's reference as an agent uses it: a path for files and folders. */
export function shownRef(item: Pick<IVoltProjectSpaceItem, 'kind' | 'ref'>): string {
	if (item.kind === 'file' || item.kind === 'folder') {
		try {
			return pathOrUrl(uriFromStoredRoot(item.ref));
		} catch {
			return item.ref;
		}
	}
	return item.ref;
}

//#endregion
