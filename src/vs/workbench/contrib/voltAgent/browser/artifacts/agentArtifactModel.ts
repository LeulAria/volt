/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { compareFileNames } from '../../../../../base/common/comparers.js';
import { dirname, relative } from '../../../../../base/common/path.js';
import { localize } from '../../../../../nls.js';
import { artifactExtension, IVoltArtifact, IVoltArtifactVersion, VoltArtifactKind, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';

/** `folder`: where the files are. `type`: Documents, Images, ... `none`: one flat list. */
export type ArtifactGrouping = 'folder' | 'type' | 'none';
export type ArtifactSorting = 'modified' | 'name' | 'type';

export interface IArtifactGroup {
	/** Unset for artifacts listed without a folder row: the project's own folder, or a flat list. */
	readonly id?: string;
	readonly label?: string;
	readonly kind?: VoltArtifactKind;
	readonly artifacts: readonly IVoltArtifact[];
}

const KIND_ORDER: readonly VoltArtifactKind[] = ['document', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'other'];

export function artifactGroupLabel(kind: VoltArtifactKind): string {
	switch (kind) {
		case 'document': return localize('voltArtifacts.documents', "Documents");
		case 'spreadsheet': return localize('voltArtifacts.spreadsheets', "Spreadsheets");
		case 'presentation': return localize('voltArtifacts.presentations', "Presentations");
		case 'image': return localize('voltArtifacts.images', "Images");
		case 'video': return localize('voltArtifacts.videos', "Videos");
		case 'audio': return localize('voltArtifacts.audio', "Audio");
		case 'other': return localize('voltArtifacts.other', "Other");
	}
}

/** One artifact's type in words: "PDF", "Word document", "Image". */
export function artifactTypeLabel(artifact: { readonly name: string; readonly kind: VoltArtifactKind }): string {
	const extension = artifactExtension(artifact.name);
	switch (extension) {
		case 'md':
		case 'markdown': return localize('voltArtifacts.type.markdown', "Markdown");
		case 'doc':
		case 'docx': return localize('voltArtifacts.type.word', "Word");
		case 'xls':
		case 'xlsx': return localize('voltArtifacts.type.excel', "Excel");
		case 'ppt':
		case 'pptx': return localize('voltArtifacts.type.powerPoint', "PowerPoint");
		case 'txt': return localize('voltArtifacts.type.text', "Text");
		default: return extension.toUpperCase();
	}
}

/** Newest first, by name as the Explorer orders files, or by type and then name. */
export function sortArtifacts(artifacts: readonly IVoltArtifact[], by: ArtifactSorting): IVoltArtifact[] {
	const byName = (a: IVoltArtifact, b: IVoltArtifact) => compareFileNames(a.name, b.name);
	return [...artifacts].sort((a, b) => {
		switch (by) {
			case 'name': return byName(a, b);
			case 'modified': return b.updatedAt - a.updatedAt || byName(a, b);
			case 'type': return KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || artifactExtension(a.name).localeCompare(artifactExtension(b.name)) || byName(a, b);
		}
	});
}

/** The folder an artifact is listed under: relative to the project with forward slashes, '' for the project itself, `~/Desktop` outside it. */
export function artifactFolder(artifact: IVoltArtifact, home: string | undefined): string {
	const folder = dirname(artifact.originalPath);
	if (artifact.rootPath) {
		const inside = relative(artifact.rootPath, folder);
		if (!inside.startsWith('..')) {
			return inside.replace(/\\/g, '/');
		}
	}
	const outside = home && (folder === home || folder.startsWith(home + '/') || folder.startsWith(home + '\\')) ? `~${folder.slice(home.length)}` : folder;
	return outside.replace(/\\/g, '/');
}

/**
 * The rows under Artifacts: folder rows first (each folder's whole path on one row, as the Explorer
 * compacts `docs/reports`), then what sits in the project's own folder. Folders follow their newest
 * artifact when the list is newest first, else their names.
 */
export function groupArtifacts(artifacts: readonly IVoltArtifact[], grouping: ArtifactGrouping, sorting: ArtifactSorting, home?: string): IArtifactGroup[] {
	const sorted = sortArtifacts(artifacts, sorting);
	if (grouping === 'none') {
		return sorted.length ? [{ artifacts: sorted }] : [];
	}
	const groups = new Map<string, IVoltArtifact[]>();
	for (const artifact of sorted) {
		const key = grouping === 'type' ? artifact.kind : artifactFolder(artifact, home);
		const group = groups.get(key);
		if (group) {
			group.push(artifact);
		} else {
			groups.set(key, [artifact]);
		}
	}
	if (grouping === 'type') {
		return KIND_ORDER.filter(kind => groups.has(kind)).map(kind => ({ id: kind, label: artifactGroupLabel(kind), kind, artifacts: groups.get(kind)! }));
	}
	const folders = [...groups].filter(([key]) => key).map(([key, inside]): IArtifactGroup => ({ id: key, label: key, artifacts: inside }));
	if (sorting !== 'modified') {
		folders.sort((a, b) => compareFileNames(a.label!, b.label!));
	}
	const own = groups.get('');
	return own ? [...folders, { artifacts: own }] : folders;
}

/** What a version is, in a few words: its change, or how it came to be. */
export function versionDescription(artifact: IVoltArtifact, version: IVoltArtifactVersion): string {
	switch (version.origin) {
		case 'original': return localize('voltArtifacts.version.original', "Before the agent's changes");
		case 'external': return version.versionNumber === 1
			? localize('voltArtifacts.version.first', "First version")
			: version.changeDescription ?? localize('voltArtifacts.version.external', "Edited outside the chat");
		case 'restore': return version.restoredFrom
			? localize('voltArtifacts.version.restored', "Restored from {0}", versionLabel({ versionNumber: version.restoredFrom }))
			: localize('voltArtifacts.version.restoredPlain', "Restored");
		case 'agent':
			if (version.versionNumber === 1) {
				return localize('voltArtifacts.version.initial', "Initial generation");
			}
			return version.changeDescription ?? localize('voltArtifacts.version.updated', "Updated");
	}
}

/** Newest first, as every history lists them. */
export function versionsNewestFirst(artifact: IVoltArtifact): IVoltArtifactVersion[] {
	return [...artifact.versions].sort((a, b) => b.versionNumber - a.versionNumber);
}
