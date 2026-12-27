/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IVoltArtifactStore = createDecorator<IVoltArtifactStore>('voltArtifactStore');
export const VOLT_ARTIFACTS_CHANNEL_NAME = 'voltArtifacts';

/**
 * Where the store lives, under the profile's global storage: the app's own file protocol serves
 * that folder, so an `<img>` or `<video>` streams a stored version without reading it into memory.
 */
export const VOLT_ARTIFACTS_FOLDER = 'volt-artifacts';

export type VoltArtifactKind = 'document' | 'spreadsheet' | 'presentation' | 'image' | 'video' | 'audio' | 'other';

/**
 * How a version came to be. `agent`: a turn wrote it. `original`: what the file held before an
 * agent first changed it. `external`: the file changed outside a turn (the user, another program).
 * `restore`: an older version made current again.
 */
export type VoltArtifactOrigin = 'agent' | 'original' | 'external' | 'restore';

/** How a version was made, for someone who has to trust it: kept with the version, never changed. */
export interface IVoltArtifactMade {
	/** The Volt tool that wrote the file; unset when the agent wrote it another way. */
	readonly tool?: string;
	/** The model that did it, as the user knows it. */
	readonly by?: string;
	/** The file it was rendered from. */
	readonly source?: string;
	/** What was done to it, one line each, in order. */
	readonly steps?: readonly string[];
	/** What the tool measured or said about the result. */
	readonly facts: readonly string[];
	/** Whether Volt's own checks ran on this state; unset where there are none. */
	readonly checked?: boolean;
	/** What they found and the agent left as it is. */
	readonly problems?: readonly string[];
}

/** One immutable state of an artifact. Its bytes are never written again once stored. */
export interface IVoltArtifactVersion {
	readonly id: string;
	readonly artifactId: string;
	/** 1-based, never reused: deleting v2 leaves v1 and v3. */
	readonly versionNumber: number;
	/** The version it was made from; it may since have been deleted. */
	readonly parentVersionId?: string;
	/** What the file was called then. */
	readonly fileName: string;
	/** Absolute path of the stored bytes, shared by every version with the same content. */
	readonly storagePath: string;
	readonly mimeType: string;
	readonly size: number;
	/** SHA-256 of the content, hex. */
	readonly contentHash: string;
	readonly createdAt: number;
	readonly origin: VoltArtifactOrigin;
	readonly sessionId?: string;
	/** The user message whose turn made it. */
	readonly messageId?: string;
	/** What changed, for the history (the turn's request, or what the user edited in Volt); unset for `original` and first versions. */
	readonly changeDescription?: string;
	/** For `restore`: the number of the version it brought back. */
	readonly restoredFrom?: number;
	readonly made?: IVoltArtifactMade;
}

export interface IVoltArtifact {
	readonly id: string;
	readonly name: string;
	readonly kind: VoltArtifactKind;
	readonly mimeType: string;
	/** The file in the project, as the agent wrote it. */
	readonly originalPath: string;
	/** The chat's folder when it was first seen: where the tree starts. Unset for a file outside it. */
	readonly rootPath?: string;
	readonly currentVersionId: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	/** The chat that first produced it. Each version names its own. */
	readonly sessionId?: string;
	/** Oldest first; never empty. */
	readonly versions: readonly IVoltArtifactVersion[];
	/** Which turn made each deleted version: its chat still lists the artifact, and its reply still shows it. */
	readonly deletedVersions?: readonly IVoltDeletedVersion[];
}

export interface IVoltDeletedVersion {
	readonly versionNumber: number;
	readonly sessionId?: string;
	readonly messageId?: string;
}

export interface IVoltArtifactCapture {
	readonly path: string;
	readonly rootPath?: string;
	readonly origin: 'agent' | 'external' | 'original';
	readonly sessionId?: string;
	readonly messageId?: string;
	readonly changeDescription?: string;
	readonly made?: IVoltArtifactMade;
	/** The file's content before the agent's change, kept as the first version of an artifact not known yet. */
	readonly before?: { readonly path: string } | { readonly text: string } | { readonly base64: string };
}

export interface IVoltArtifactCaptureResult {
	readonly artifact: IVoltArtifact;
	/** The version made; unset when the content is what the current version holds already. */
	readonly version?: IVoltArtifactVersion;
}

export interface IVoltArtifactsChange {
	/** Artifacts made or changed. */
	readonly changed: readonly IVoltArtifact[];
	readonly removed: readonly string[];
	/** `changed` is every artifact there is: the link to the store was lost for a while. */
	readonly reset?: boolean;
}

export interface IVoltArtifactStore {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<IVoltArtifactsChange>;

	list(): Promise<readonly IVoltArtifact[]>;
	/** Stores what `path` holds now as a new version, unless that is the current version's content. */
	capture(request: IVoltArtifactCapture): Promise<IVoltArtifactCaptureResult | undefined>;
	/**
	 * Known artifacts under `rootPath` whose file no longer matches their current version get a
	 * version for it (`external`), so a turn about to overwrite the user's own edit cannot lose it.
	 */
	reconcile(rootPath: string): Promise<void>;
	/** Puts an older version back as the file, as a new version. Nothing in the history changes. */
	restore(artifactId: string, versionId: string): Promise<IVoltArtifact>;
	/** Removes one version that is not the current one. */
	deleteVersion(artifactId: string, versionId: string): Promise<IVoltArtifact>;
	/** Forgets the artifact and removes its history. The file in the project is left alone. */
	deleteArtifact(artifactId: string): Promise<void>;
	/** Renames the file in the project; the history stays with it. */
	rename(artifactId: string, name: string): Promise<IVoltArtifact>;
	/** Copies a version's bytes to `target`. */
	exportVersion(artifactId: string, versionId: string, target: string): Promise<void>;

	/** The artifact files under `rootPath` written since `since` (epoch ms), leaving dependency and dot folders out. */
	changedUnder(rootPath: string, since: number): Promise<readonly string[]>;
	/** Those of `paths` that are files written since `since`. */
	changedAmong(paths: readonly string[], since: number): Promise<readonly string[]>;
	/** Keeps a copy of a file about to change, unless its content is a version already. Answers where the copy is, for {@link IVoltArtifactCapture.before}. */
	hold(path: string): Promise<string | undefined>;
	release(copies: readonly string[]): Promise<void>;
}

//#region What counts as an artifact

const TYPES: Readonly<Record<string, readonly [VoltArtifactKind, string]>> = {
	pdf: ['document', 'application/pdf'],
	docx: ['document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
	doc: ['document', 'application/msword'],
	odt: ['document', 'application/vnd.oasis.opendocument.text'],
	pages: ['document', 'application/vnd.apple.pages'],
	rtf: ['document', 'application/rtf'],
	txt: ['document', 'text/plain'],
	md: ['document', 'text/markdown'],
	markdown: ['document', 'text/markdown'],
	epub: ['document', 'application/epub+zip'],
	html: ['document', 'text/html'],
	htm: ['document', 'text/html'],
	xlsx: ['spreadsheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
	xls: ['spreadsheet', 'application/vnd.ms-excel'],
	ods: ['spreadsheet', 'application/vnd.oasis.opendocument.spreadsheet'],
	numbers: ['spreadsheet', 'application/vnd.apple.numbers'],
	csv: ['spreadsheet', 'text/csv'],
	tsv: ['spreadsheet', 'text/tab-separated-values'],
	pptx: ['presentation', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
	ppt: ['presentation', 'application/vnd.ms-powerpoint'],
	odp: ['presentation', 'application/vnd.oasis.opendocument.presentation'],
	png: ['image', 'image/png'],
	jpg: ['image', 'image/jpeg'],
	jpeg: ['image', 'image/jpeg'],
	svg: ['image', 'image/svg+xml'],
	webp: ['image', 'image/webp'],
	gif: ['image', 'image/gif'],
	avif: ['image', 'image/avif'],
	bmp: ['image', 'image/bmp'],
	tiff: ['image', 'image/tiff'],
	heic: ['image', 'image/heic'],
	mp4: ['video', 'video/mp4'],
	m4v: ['video', 'video/mp4'],
	mov: ['video', 'video/quicktime'],
	webm: ['video', 'video/webm'],
	mp3: ['audio', 'audio/mpeg'],
	wav: ['audio', 'audio/wav'],
	m4a: ['audio', 'audio/mp4'],
	ogg: ['audio', 'audio/ogg'],
	flac: ['audio', 'audio/flac'],
	ics: ['other', 'text/calendar'],
	drawio: ['other', 'application/vnd.jgraph.mxfile'],
	stl: ['other', 'model/stl'],
	glb: ['other', 'model/gltf-binary'],
};

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'html', 'htm', 'csv', 'tsv', 'svg', 'ics', 'drawio']);

/** Text files that configure tools: part of the code, whatever their extension. */
const NOT_ARTIFACTS = /^((requirements|constraints)([-_.].*)?|cmakelists|robots|humans|security|ads|llms.*|manifest|runtime|version|license.*|notice.*|copying.*|thirdpartynotices)\.txt$|^(license|notice|copying)([-_.].*)?\.md$/i;

/** Dependency and cache folders: nothing in them is the agent's work. */
const SKIPPED_FOLDERS = new Set(['node_modules', 'bower_components', 'venv', '__pycache__', 'site-packages', 'Pods', 'DerivedData', 'vendor']);
/** Folders builds write to: a file there counts only when the agent itself names it. */
const BUILD_FOLDERS = new Set(['dist', 'build', 'out', 'target', 'coverage', 'test-results', 'playwright-report', 'storybook-static']);

export function artifactExtension(path: string): string {
	const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function artifactKind(path: string): VoltArtifactKind | undefined {
	return TYPES[artifactExtension(path)]?.[0];
}

export function artifactMime(path: string): string {
	return TYPES[artifactExtension(path)]?.[1] ?? 'application/octet-stream';
}

/** Whether its versions can be read and compared as text. */
export function isTextArtifact(path: string): boolean {
	return TEXT_EXTENSIONS.has(artifactExtension(path));
}

/** A web page. Most are a project's code, so one is an artifact only when the agent hands it over (agentArtifactTracker.ts). */
export function isPageFile(path: string): boolean {
	return /^html?$/.test(artifactExtension(path));
}

/** Whether a file by this name is an artifact at all, wherever it is. */
export function isArtifactFile(path: string): boolean {
	const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
	return !!artifactKind(name) && !isPageFile(name) && !name.startsWith('.') && !name.startsWith('~$') && !NOT_ARTIFACTS.test(name);
}

/** Whether a folder is never searched for artifacts (dependencies, caches, dot folders). */
export function isSkippedFolder(name: string): boolean {
	return name.startsWith('.') || SKIPPED_FOLDERS.has(name);
}

/** Whether a path relative to the project is in a folder builds write to. */
export function isInBuildFolder(relativePath: string): boolean {
	const parts = relativePath.split(/[\\/]/);
	return parts.slice(0, -1).some(part => BUILD_FOLDERS.has(part));
}

//#endregion

//#region What a turn made

/** A file that changed while a turn ran, as the scan found it. */
export interface IArtifactCandidate {
	/** Absolute. */
	readonly path: string;
	/** Relative to the chat's folder; unset for a file outside it. */
	readonly relativePath?: string;
}

/** What a turn said about files: `said` is the agent's reply and tool inputs, `printed` what its tools printed. */
export interface IArtifactTurnText {
	readonly said: string;
	readonly printed: string;
}

/** More unnamed files of one type in one folder than this are a batch (video frames, a sprite export), not documents. */
export const ARTIFACT_BATCH_LIMIT = 24;

/** Git commands that put other people's files in the project. */
const GIT_REWRITES_FILES = /\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(checkout|switch|pull|merge|rebase|stash|reset|clone|worktree|cherry-pick|restore|revert|am|apply|submodule)\b/;

/**
 * The candidates that are the agent's work. A named file always is. An unnamed one is when nothing
 * suggests otherwise: not in a build folder, not one of a batch, and not brought in by git.
 */
export function selectArtifacts<T extends IArtifactCandidate>(candidates: readonly T[], text: IArtifactTurnText): T[] {
	const fileName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
	const byFolder = new Map<string, number>();
	const folderKey = (path: string) => `${path.slice(0, path.length - fileName(path).length)}*.${artifactExtension(path)}`;
	for (const { path } of candidates) {
		byFolder.set(folderKey(path), (byFolder.get(folderKey(path)) ?? 0) + 1);
	}
	const fromGit = GIT_REWRITES_FILES.test(text.said);
	return candidates.filter(({ path, relativePath }) => {
		if (!isArtifactFile(path)) {
			return false;
		}
		const name = fileName(path);
		if (text.said.includes(name)) {
			return true;
		}
		if (relativePath === undefined || fromGit || isInBuildFolder(relativePath)) {
			return false;
		}
		return byFolder.get(folderKey(path))! <= ARTIFACT_BATCH_LIMIT || text.printed.includes(name);
	});
}

/**
 * The absolute paths of artifact files written in `text` (a command, its output, a reply), quoted
 * or not. `~` is the home folder. Used for files an agent leaves outside the project.
 */
export function artifactPathsIn(text: string, home: string | undefined): string[] {
	const found = new Set<string>();
	const add = (raw: string) => {
		const path = raw.startsWith('~/') ? (home ? home + raw.slice(1) : undefined) : raw;
		if (path && isArtifactFile(path) && !path.includes('\n') && !/[*?${}<>|]/.test(path)) {
			found.add(path);
		}
	};
	const start = '(?:~/|/|[A-Za-z]:[\\\\/])';
	// In quotes or backticks or a markdown link: spaces belong to the path.
	for (const match of text.matchAll(new RegExp(`(["'\`(])(${start}[^"'\`()\\n]{1,1000}?\\.[A-Za-z0-9]{2,8})(?=["'\`)])`, 'g'))) {
		add(match[2]);
	}
	// Bare: up to the next space, with `\ ` for a space as shells write it.
	for (const match of text.matchAll(new RegExp(`(?<![\\w/~.:\\\\-])(${start}(?:\\\\ |[^\\s"'\`()<>|;,\\\\])+)`, 'g'))) {
		add(match[1].replace(/\\ /g, ' ').replace(/[.:!?]+$/, ''));
	}
	return [...found];
}

const DESCRIPTION_LENGTH = 90;

/** A turn's request as a version's one-line description, as a commit's subject says what changed. */
export function describeChange(prompt: string | undefined): string | undefined {
	const line = (prompt ?? '')
		// Volt's own notes to the agent (a restart after an error) are not what the user asked for.
		.replace(/^\[Volt\].*$/gm, ' ')
		.replace(/<([a-z_-]+)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
		.split('\n')
		.map(part => part.replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ').trim())
		.find(part => /[\p{L}\p{N}]/u.test(part));
	if (!line) {
		return undefined;
	}
	const text = line[0].toUpperCase() + line.slice(1);
	if (text.length <= DESCRIPTION_LENGTH) {
		return text;
	}
	const cut = text.slice(0, DESCRIPTION_LENGTH - 3);
	return `${cut.slice(0, cut.lastIndexOf(' ') > DESCRIPTION_LENGTH / 2 ? cut.lastIndexOf(' ') : undefined)}...`;
}

//#endregion

export function currentArtifactVersion(artifact: IVoltArtifact): IVoltArtifactVersion {
	return artifact.versions.find(version => version.id === artifact.currentVersionId) ?? artifact.versions[artifact.versions.length - 1];
}

/** The chats that made or changed the artifact, also when the versions they made were deleted. */
export function artifactSessions(artifact: IVoltArtifact): ReadonlySet<string> {
	return new Set([artifact.sessionId, ...artifact.versions.map(version => version.sessionId), ...(artifact.deletedVersions ?? []).map(version => version.sessionId)].filter(id => id !== undefined));
}

export function artifactVersionOf(artifact: IVoltArtifact, versionId: string | undefined): IVoltArtifactVersion | undefined {
	return versionId ? artifact.versions.find(version => version.id === versionId) : currentArtifactVersion(artifact);
}

/** `v3`. */
export function versionLabel(version: { readonly versionNumber: number }): string {
	return `v${version.versionNumber}`;
}

/** `Proposal.pdf` at version 3 downloads as `Proposal (v3).pdf`; the current one keeps its name. */
export function versionFileName(artifact: IVoltArtifact, version: IVoltArtifactVersion): string {
	if (version.id === artifact.currentVersionId) {
		return artifact.name;
	}
	const dot = version.fileName.lastIndexOf('.');
	return dot > 0
		? `${version.fileName.slice(0, dot)} (${versionLabel(version)})${version.fileName.slice(dot)}`
		: `${version.fileName} (${versionLabel(version)})`;
}

export function formatArtifactSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	const units = ['KB', 'MB', 'GB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
