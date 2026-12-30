/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LcsDiff } from '../../../../../base/common/diff/diff.js';
import { AgentChangePathFilter, collectFileChangesFromSegments, IAgentSessionFileChange, mergeAgentFileChange, normalizeAgentChangePath } from '../../common/agentFileChanges.js';
import { AgentSegment } from '../blocks/agentBlocks.js';

export { agentChangeKindFromVerb, collectFileChangesFromSegments, normalizeAgentChangePath } from '../../common/agentFileChanges.js';
export type { AgentChangeKind, AgentChangePathFilter, IAgentSessionFileChange, IAgentSnapshotSource } from '../../common/agentFileChanges.js';

/** One turn's changes, by the turn id (the user message's id). */
export type AgentTurnScope = `turn:${string}`;

/** `pending` is what the agent changed that the user has not kept or undone yet. */
export type AgentChangesScope = 'pending' | 'uncommitted' | 'lastTurn' | 'staged' | 'unstaged' | AgentTurnScope;

export function agentTurnScope(turnId: string): AgentTurnScope {
	return `turn:${turnId}`;
}

/** The turn id of a `turn:` scope. */
export function agentScopeTurnId(scope: string): string | undefined {
	return scope.startsWith('turn:') && scope.length > 5 ? scope.slice(5) : undefined;
}

export interface IAgentChangeTranscriptMessage {
	readonly kind: string;
	readonly id?: string;
	/** A user message's prompt. */
	readonly text?: string;
	readonly segments?: readonly AgentSegment[];
}

/** A turn of a chat whose agent changed files, as its snapshots recorded it. */
export interface IAgentChangesTurn {
	readonly turnId: string;
	/** 1-based, counting every user message of the chat. */
	readonly number: number;
	readonly prompt?: string;
}

/** One file from the snapshot diff of a chat (see IAgentCheckpointService.getChanges). */
export interface IAgentSnapshotFileChange {
	/** Repo-relative, forward slashes. */
	readonly path: string;
	readonly oldPath?: string;
	/** The file's absolute path, to match transcript paths written either way. */
	readonly absolutePath: string;
	readonly oldAbsolutePath?: string;
	readonly kind: 'added' | 'modified' | 'deleted' | 'renamed';
	readonly binary: boolean;
	readonly additions: number;
	readonly deletions: number;
	readonly repoRoot: string;
	readonly oldBlob?: string;
	readonly newBlob?: string;
	readonly turnId?: string;
}

export interface IAgentSessionChangeStats {
	readonly files: number;
	readonly additions: number;
	readonly deletions: number;
}

export function sumAgentChangeStats(changes: readonly IAgentSessionFileChange[]): IAgentSessionChangeStats {
	let additions = 0;
	let deletions = 0;
	for (const change of changes) {
		additions += change.additions;
		deletions += change.deletions;
	}
	return { files: changes.length, additions, deletions };
}

/** Lines added and removed going from `original` to `modified`; undefined is no file. */
export function countLineChanges(original: string | undefined, modified: string | undefined): { additions: number; deletions: number } {
	const lines = (text: string | undefined) => text ? text.split(/\r?\n/).filter((line, index, all) => index < all.length - 1 || line !== '') : [];
	const before = lines(original);
	const after = lines(modified);
	let additions = 0;
	let deletions = 0;
	for (const change of new LcsDiff({ getElements: () => before }, { getElements: () => after }).ComputeDiff(false).changes) {
		additions += change.modifiedLength;
		deletions += change.originalLength;
	}
	return { additions, deletions };
}

/**
 * Line counts read from the files as they are now (after the user undid some of the agent's
 * hunks, say), over the counts the transcript and snapshots recorded, by path. A file back to
 * where it started is no change and leaves the list.
 */
export function applyLiveChangeStats(files: readonly IAgentSessionFileChange[], live: ReadonlyMap<string, { additions: number; deletions: number }>): IAgentSessionFileChange[] {
	if (!live.size) {
		return [...files];
	}
	const out: IAgentSessionFileChange[] = [];
	for (const file of files) {
		const counts = live.get(file.path);
		if (!counts) {
			out.push(file);
		} else if (counts.additions || counts.deletions) {
			out.push({ ...file, additions: counts.additions, deletions: counts.deletions });
		}
	}
	return out;
}

/**
 * What the change list is computed from: every file block's identity and content sizes, per turn.
 * A streaming reply updates the transcript many times a second with text only; when this is
 * unchanged the change list is too.
 */
export function fileChangesSignature(messages: readonly IAgentChangeTranscriptMessage[]): string {
	const parts: string[] = [];
	for (const message of messages) {
		const turn = messageFileChangesSignature(message);
		if (turn) {
			parts.push(`${message.id ?? ''}:${turn}`);
		}
	}
	return parts.join('\n');
}

/** One reply's part of {@link fileChangesSignature}; empty for a user message or a reply that changed no file. */
export function messageFileChangesSignature(message: IAgentChangeTranscriptMessage): string {
	if (message.kind !== 'agent') {
		return '';
	}
	let turn = '';
	for (const segment of message.segments ?? []) {
		if (segment.kind !== 'block' || segment.block.type !== 'file') {
			continue;
		}
		const block = segment.block;
		turn += `${block.id}|${block.path}|${block.verb}|${block.status}|${block.original?.length ?? -1}|${block.modified?.length ?? -1}|${block.unifiedDiff?.length ?? -1}|${block.additions ?? ''}|${block.deletions ?? ''};`;
	}
	return turn;
}

export function collectSessionFileChanges(messages: readonly IAgentChangeTranscriptMessage[], keep?: AgentChangePathFilter): IAgentSessionFileChange[] {
	const byPath = new Map<string, IAgentSessionFileChange>();
	for (const message of messages) {
		if (message.kind !== 'agent') {
			continue;
		}
		for (const change of collectFileChangesFromSegments(message.segments, message.id, keep)) {
			byPath.set(change.path, mergeAgentFileChange(byPath.get(change.path), change));
		}
	}
	return [...byPath.values()];
}

export function collectLastTurnFileChanges(messages: readonly IAgentChangeTranscriptMessage[], keep?: AgentChangePathFilter): IAgentSessionFileChange[] {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.kind !== 'agent') {
			continue;
		}
		const files = collectFileChangesFromSegments(message.segments, message.id, keep);
		if (files.length) {
			return files;
		}
	}
	return [];
}

/**
 * The transcript's change list plus what only the snapshots saw: files a shell command changed,
 * renames (the old path deleted, the new one added) and binaries. Files the transcript already
 * lists keep their transcript entry.
 */
export function mergeSnapshotChanges(transcript: readonly IAgentSessionFileChange[], snapshot: readonly IAgentSnapshotFileChange[]): IAgentSessionFileChange[] {
	const out: IAgentSessionFileChange[] = [];
	// A listed path, and every tail of it after a slash: a lookup per path instead of a scan of
	// every listed file, which took seconds for a few thousand files.
	const paths = new Set<string>();
	const tails = new Set<string>();
	const push = (file: IAgentSessionFileChange) => {
		out.push(file);
		paths.add(file.path);
		for (let slash = file.path.indexOf('/'); slash !== -1; slash = file.path.indexOf('/', slash + 1)) {
			tails.add(file.path.slice(slash + 1));
		}
	};
	transcript.forEach(push);
	// Listed as `path` or `absolute`, as a longer path ending in `/path`, or as a tail of `absolute`.
	const listed = (path: string, absolute: string) => {
		const abs = normalizeAgentChangePath(absolute);
		if (paths.has(path) || paths.has(abs) || tails.has(path)) {
			return true;
		}
		for (let slash = abs.indexOf('/'); slash !== -1; slash = abs.indexOf('/', slash + 1)) {
			if (paths.has(abs.slice(slash + 1))) {
				return true;
			}
		}
		return false;
	};
	for (const change of snapshot) {
		const source = { repoRoot: change.repoRoot, binary: change.binary };
		if (change.kind === 'renamed' && change.oldPath && change.oldAbsolutePath && !listed(change.oldPath, change.oldAbsolutePath)) {
			push({ path: change.oldPath, kind: 'deleted', additions: 0, deletions: change.binary ? 0 : change.deletions, turnId: change.turnId, snapshot: { ...source, oldBlob: change.oldBlob } });
		}
		if (listed(change.path, change.absolutePath)) {
			continue;
		}
		const renamed = change.kind === 'renamed';
		push({
			path: change.path,
			kind: renamed ? 'added' : change.kind,
			additions: change.additions,
			deletions: renamed ? 0 : change.deletions,
			turnId: change.turnId,
			snapshot: { ...source, oldBlob: renamed ? undefined : change.oldBlob, newBlob: change.newBlob },
		});
	}
	return out;
}
