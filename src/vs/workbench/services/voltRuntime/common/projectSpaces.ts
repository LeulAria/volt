/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename, isEqual, isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { isCredentialPath } from '../../../../platform/voltSandbox/common/sandboxProfiles.js';
import { VOLT_ACCESS_MODES, VoltAccessMode } from './access/accessModes.js';
import { canonicalProjectRoot, IVoltProjectRecord, uriFromStoredRoot } from './sessionContext.js';

/**
 * A project space: what the user calls a project, a default folder plus the other folders and files
 * its chats may read. It is a record of its own beside the project registry: a chat still belongs
 * to one {@link IVoltProjectRecord} and keeps it, and every registered project is a space without
 * anything stored (see {@link allSpaces}).
 */
export interface IVoltProjectSpace {
	readonly id: string;
	readonly name: string;
	/** What the user types after `#`: lower case, `[a-z0-9-]`, unique. */
	readonly handle: string;
	/** Registered projects. The first is the default working folder; the others are read only. */
	readonly projectIds: readonly string[];
	/** Files and folders its chats may read and do not work in. */
	readonly assets: readonly URI[];
	readonly trackers: readonly IVoltProjectSpaceTracker[];
	readonly defaults: IVoltProjectSpaceDefaults;
}

export interface IVoltProjectSpaceTracker {
	/** `github`, `linear`, ... */
	readonly tracker: string;
	/** What of it belongs to the space: a repository, a team key. */
	readonly scope: string;
}

/** What a new chat in the space starts with, where set. */
export interface IVoltProjectSpaceDefaults {
	readonly accessLevel?: VoltAccessMode;
	readonly model?: string;
	readonly machine?: string;
}

/** What {@link updateSpace} may change. The default folder, and so the id, never moves. */
export interface IVoltProjectSpacePatch {
	readonly name?: string;
	readonly handle?: string;
	/** Every folder of the space, the default one first. */
	readonly projectIds?: readonly string[];
	readonly assets?: readonly URI[];
	readonly trackers?: readonly IVoltProjectSpaceTracker[];
	readonly defaults?: IVoltProjectSpaceDefaults;
}

export const IVoltProjectSpacesService = createDecorator<IVoltProjectSpacesService>('voltProjectSpacesService');

/** The spaces, kept where the project registry is: with the agent server, every window, browser and phone sees the same ones. */
export interface IVoltProjectSpacesService {
	readonly _serviceBrand: undefined;

	readonly onDidChange: Event<void>;
	/** One per project the window lists, in the registry's order. */
	readonly spaces: readonly IVoltProjectSpace[];
	/** The space `projectId` is the default folder of; undefined for a project Volt does not list (a scratch folder). */
	spaceOfProject(projectId: string): IVoltProjectSpace | undefined;
	/** The space a chat works in: the one its project is the default folder of. */
	spaceOfChat(sessionId: string): IVoltProjectSpace | undefined;
	/** Folders and files a chat may read, and never write, besides the folder it works in. */
	readRootsOfChat(sessionId: string): readonly URI[];
	resolveHandle(text: string): IResolvedProjectHandle;
	update(id: string, patch: IVoltProjectSpacePatch): Promise<IVoltProjectSpace>;
}

export const MAX_SPACE_NAME = 80;
export const MAX_SPACE_HANDLE = 32;
export const MAX_SPACE_FOLDERS = 32;
export const MAX_SPACE_ASSETS = 100;
const MAX_SPACE_TRACKERS = 20;
const MAX_FIELD = 200;

/** `project: "this"` and `project: "all"` mean something else to the agent tools. */
const RESERVED_HANDLES = new Set(['this', 'all', 'none']);

//#region Handles

/** `Shop Front 2.0` gives `shop-front-2-0`. Never only digits: `#123` is an issue or a pull request. */
export function handleFromName(name: string): string {
	const slug = name
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.slice(0, MAX_SPACE_HANDLE)
		.replace(/-+$/, '');
	if (!slug) {
		return 'project';
	}
	return /^\d+$/.test(slug) || RESERVED_HANDLES.has(slug) ? `project-${slug}`.slice(0, MAX_SPACE_HANDLE) : slug;
}

/** The handle as stored: without its `#`, slugged. Undefined when nothing was typed. */
export function normalizeHandle(value: string): string | undefined {
	const raw = value.trim().replace(/^#+/, '').trim();
	return raw ? handleFromName(raw) : undefined;
}

/** `wanted`, or `wanted-2`, `wanted-3`, ... when taken. */
export function uniqueHandle(wanted: string, taken: ReadonlySet<string>): string {
	if (!taken.has(wanted)) {
		return wanted;
	}
	for (let n = 2; ; n++) {
		const suffix = `-${n}`;
		const next = wanted.slice(0, MAX_SPACE_HANDLE - suffix.length).replace(/-+$/, '') + suffix;
		if (!taken.has(next)) {
			return next;
		}
	}
}

export interface IResolvedProjectHandle {
	/** Set only when a handle in the text is exactly this space's. */
	readonly space?: IVoltProjectSpace;
	/** The text without the mention that resolved; the whole text when none did. */
	readonly rest: string;
	/** The handle as typed, without `#`: the one that resolved, else the first one that did not. */
	readonly handle?: string;
	/** For a handle that did not resolve: the spaces it could be the start of, to ask the user which. */
	readonly candidates: readonly IVoltProjectSpace[];
}

/** Text a `#` means nothing in: fenced blocks (closed or not), inline code (which may run over a line break, not over a blank line) and URLs. */
const NOT_PROSE = /(?<=^|\n)[ \t]*(```|~~~)[\s\S]*?(?:\n[ \t]*\1|$)|(`+)(?!`)(?:[^\n]|\n(?![ \t]*\n))*?[^`]\2(?!`)|\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi;
/** `#handle` at the start or after a space or an opening mark, and not going on as a path, a file name or a longer word. */
// allow-any-unicode-next-line
const MENTION = /(?<=^|[\s(\[{"'“‘,;:])#([a-z0-9][a-z0-9-]*)(?![\p{L}\p{N}_/\\#-]|\.[\p{L}\p{N}])/giu;

/**
 * The project space a message names as `#handle`: the one resolver the composer, channels and
 * Mission Control use. Only a whole handle resolves, never a prefix: starting work in a guessed
 * project is worse than asking. The first mention that resolves wins.
 */
export function resolveProjectHandle(spaces: readonly IVoltProjectSpace[], text: string): IResolvedProjectHandle {
	// Blanked, not cut, so positions stay those of the text.
	const prose = text.replace(NOT_PROSE, match => match.replace(/[^\n]/g, '\u0000'));
	let unknown: string | undefined;
	for (const match of prose.matchAll(MENTION)) {
		const typed = match[1].replace(/-+$/, '');
		const handle = typed.toLowerCase();
		if (/^\d+$/.test(handle)) {
			continue;
		}
		const space = spaces.find(candidate => candidate.handle === handle);
		if (space) {
			return { space, rest: withoutMention(text, match.index, match.index + match[0].length), handle: typed, candidates: [] };
		}
		unknown ??= typed;
	}
	const prefix = unknown?.toLowerCase();
	return {
		rest: text,
		...(unknown ? { handle: unknown } : {}),
		candidates: prefix ? spaces.filter(space => space.handle.startsWith(prefix)) : [],
	};
}

function withoutMention(text: string, start: number, end: number): string {
	const before = text.slice(0, start);
	let after = text.slice(end);
	if (!before.trim()) {
		// "#shop: fix the cart" asks to fix the cart.
		after = after.replace(/^\s*[:,]\s*/, '');
	}
	if (!before || /\s$/.test(before)) {
		after = after.replace(/^[ \t]+/, '');
	}
	return (before + after).trim();
}

//#endregion

//#region The list

/** A space is identified by its default folder, so the first edit of an implicit one keeps its id. */
export function spaceIdOfProject(projectId: string): string {
	return `space-${projectId}`;
}

/**
 * Every listed project as a space: the stored record, or one derived from the project. Stored
 * handles come first; derived ones are given out from the oldest project (the registry lists new
 * ones first), so opening another folder of the same name never renames an existing `#handle`.
 */
export function allSpaces(stored: readonly IVoltProjectSpace[], projects: readonly IVoltProjectRecord[]): IVoltProjectSpace[] {
	const spaces = new Map(stored.map(space => [space.projectIds[0], space]));
	const taken = new Set(stored.map(space => space.handle));
	const listed = projects.filter(project => !project.scratch);
	for (const project of [...listed].reverse()) {
		if (spaces.has(project.id)) {
			continue;
		}
		const handle = uniqueHandle(handleFromName(project.displayName), taken);
		taken.add(handle);
		spaces.set(project.id, { id: spaceIdOfProject(project.id), name: oneLine(project.displayName, MAX_SPACE_NAME) || handle, handle, projectIds: [project.id], assets: [], trackers: [], defaults: {} });
	}
	return listed.map(project => spaces.get(project.id)!);
}

/**
 * What a space's chats may read besides its default folder: the other folders and the assets on
 * this machine. Nothing inside the default folder, which they have already.
 */
export function spaceReadRoots(space: IVoltProjectSpace, project: (id: string) => IVoltProjectRecord | undefined): URI[] {
	const own = project(space.projectIds[0])?.root;
	const roots: URI[] = [];
	for (const root of [...space.projectIds.slice(1).map(id => project(id)?.root), ...space.assets]) {
		if (root && root.scheme === Schemas.file && !(own && isEqualOrParent(root, own)) && !roots.some(known => isEqual(known, root))) {
			roots.push(root);
		}
	}
	return roots;
}

/** What an agent is told about folders it may read outside its own; undefined when there are none. `key` changes with the text. */
export function readRootsNote(roots: readonly URI[]): { readonly key: string; readonly text: string } | undefined {
	if (!roots.length) {
		return undefined;
	}
	const shown = roots.slice(0, 12).map(root => root.fsPath);
	const more = roots.length - shown.length;
	const text = `This project also has folders and files outside this workspace. Read them when they help; do not change them: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
	return { key: roots.map(root => root.toString()).sort().join('\n'), text };
}

/** What {@link updateSpace} checks folders and assets against. */
export interface IVoltProjectSpaceHost {
	/** This user's home folder. */
	readonly home?: string;
	readonly project?: (id: string) => IVoltProjectRecord | undefined;
}

/**
 * The stored list with `patch` applied to space `id` (stored from now on). `current` is every space
 * the user sees ({@link allSpaces}). Throws, in words for the user, when the change is not possible.
 * A credential folder is refused as a folder and as an asset, and an asset is a file on this computer.
 */
export function updateSpace(stored: readonly IVoltProjectSpace[], current: readonly IVoltProjectSpace[], id: string, patch: IVoltProjectSpacePatch, host: IVoltProjectSpaceHost = {}): { readonly stored: IVoltProjectSpace[]; readonly space: IVoltProjectSpace } {
	const before = current.find(space => space.id === id);
	if (!before) {
		throw new Error(localize('voltProjectSpaces.gone', "This project is no longer in Volt."));
	}
	const name = patch.name === undefined ? before.name : oneLine(patch.name, MAX_SPACE_NAME);
	if (!name) {
		throw new Error(localize('voltProjectSpaces.noName', "Enter a name for the project."));
	}
	const handle = patch.handle === undefined ? before.handle : normalizeHandle(patch.handle);
	if (!handle) {
		throw new Error(localize('voltProjectSpaces.noHandle', "Enter a handle for the project."));
	}
	const owner = [...current, ...stored].find(space => space.id !== id && space.handle === handle);
	if (owner) {
		throw new Error(localize('voltProjectSpaces.handleTaken', "#{0} is already the handle of {1}.", handle, owner.name));
	}
	const projectIds = patch.projectIds === undefined ? before.projectIds : [...new Set(patch.projectIds)];
	if (projectIds[0] !== before.projectIds[0]) {
		throw new Error(localize('voltProjectSpaces.defaultFolder', "The project's default folder can't be changed or removed."));
	}
	if (projectIds.length > MAX_SPACE_FOLDERS) {
		throw new Error(localize('voltProjectSpaces.tooManyFolders', "A project can have up to {0} folders.", MAX_SPACE_FOLDERS));
	}
	const assets = patch.assets === undefined ? before.assets : uniqueUris(patch.assets);
	const remote = patch.assets && assets.find(asset => asset.scheme !== Schemas.file || !!asset.authority);
	if (remote) {
		throw new Error(localize('voltProjectSpaces.notAFile', "{0} is not a file or folder on this computer.", remote.toString(true)));
	}
	const folders = patch.projectIds === undefined ? [] : projectIds.slice(1).flatMap(projectId => host.project?.(projectId)?.root ?? []);
	const secret = [...folders, ...(patch.assets ? assets : [])].find(root => root.scheme === Schemas.file && isCredentialPath(root.path, host.home));
	if (secret) {
		throw new Error(localize('voltProjectSpaces.credentials', "{0} holds credentials, so chats can't be given it.", secret.fsPath));
	}
	if (assets.length > MAX_SPACE_ASSETS) {
		throw new Error(localize('voltProjectSpaces.tooManyAssets', "A project can have up to {0} assets.", MAX_SPACE_ASSETS));
	}
	const space: IVoltProjectSpace = {
		id,
		name,
		handle,
		projectIds,
		assets,
		trackers: patch.trackers === undefined ? before.trackers : reviveTrackers(patch.trackers),
		defaults: patch.defaults === undefined ? before.defaults : reviveDefaults(patch.defaults),
	};
	const known = stored.some(candidate => candidate.id === id);
	return { stored: known ? stored.map(candidate => candidate.id === id ? space : candidate) : [...stored, space], space };
}

function oneLine(value: string, max: number): string {
	return value.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

function uniqueUris(uris: readonly URI[]): URI[] {
	const out: URI[] = [];
	for (const uri of uris) {
		const canonical = canonicalProjectRoot(uri);
		if (!out.some(known => isEqual(known, canonical))) {
			out.push(canonical);
		}
	}
	return out;
}

/** What a folder or an asset is called in a list. */
export function assetName(uri: URI): string {
	return basename(uri) || uri.path;
}

//#endregion

//#region Storage

export function serializeSpaces(stored: readonly IVoltProjectSpace[]): string {
	return JSON.stringify(stored.map(space => ({ ...space, assets: space.assets.map(asset => asset.toString()) })));
}

/** The stored list read back. An entry that makes no sense is left out; the rest stay. */
export function parseSpaces(text: string | undefined): IVoltProjectSpace[] {
	let raw: unknown;
	try {
		raw = JSON.parse(text || '[]');
	} catch {
		return [];
	}
	const spaces: IVoltProjectSpace[] = [];
	const taken = new Set<string>();
	for (const item of Array.isArray(raw) ? raw : []) {
		const space = reviveSpace(item, taken);
		if (space && !spaces.some(known => known.id === space.id)) {
			taken.add(space.handle);
			spaces.push(space);
		}
	}
	return spaces;
}

function reviveSpace(value: unknown, taken: ReadonlySet<string>): IVoltProjectSpace | undefined {
	const raw = record(value);
	const projectIds = [...new Set(strings(raw.projectIds))].slice(0, MAX_SPACE_FOLDERS);
	if (!projectIds.length) {
		return undefined;
	}
	const named = typeof raw.name === 'string' ? oneLine(raw.name, MAX_SPACE_NAME) : '';
	const handle = uniqueHandle((typeof raw.handle === 'string' ? normalizeHandle(raw.handle) : undefined) ?? handleFromName(named), taken);
	return {
		id: spaceIdOfProject(projectIds[0]),
		name: named || handle,
		handle,
		projectIds,
		assets: uniqueUris(strings(raw.assets).flatMap(asset => {
			try {
				return [uriFromStoredRoot(asset)];
			} catch {
				return [];
			}
		})).slice(0, MAX_SPACE_ASSETS),
		trackers: reviveTrackers(raw.trackers),
		defaults: reviveDefaults(raw.defaults),
	};
}

function reviveTrackers(value: unknown): IVoltProjectSpaceTracker[] {
	return (Array.isArray(value) ? value : []).flatMap((item): IVoltProjectSpaceTracker[] => {
		const { tracker, scope } = record(item);
		return typeof tracker === 'string' && tracker.trim() && typeof scope === 'string' ? [{ tracker: oneLine(tracker, MAX_FIELD), scope: oneLine(scope, MAX_FIELD) }] : [];
	}).slice(0, MAX_SPACE_TRACKERS);
}

function reviveDefaults(value: unknown): IVoltProjectSpaceDefaults {
	const raw = record(value);
	const accessLevel = VOLT_ACCESS_MODES.find(mode => mode === raw.accessLevel);
	const text = (field: unknown) => typeof field === 'string' && field.trim() ? oneLine(field, MAX_FIELD) : undefined;
	const model = text(raw.model);
	const machine = text(raw.machine);
	return { ...(accessLevel ? { accessLevel } : {}), ...(model ? { model } : {}), ...(machine ? { machine } : {}) };
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item) : [];
}

//#endregion
