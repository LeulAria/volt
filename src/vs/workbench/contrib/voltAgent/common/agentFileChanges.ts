/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IRunReceipt } from '../../../services/voltRuntime/common/harness/proofOfDone.js';
import { voltHostToolName } from '../../../services/voltRuntime/common/hostTools.js';
import { computeChangeStats, FileChangeVerb, netFileEdit } from './fileChangePreviewModel.js';

/** A file an agent changed, as its reply's block says. */
export interface IAgentTurnFileBlock {
	readonly type: 'file';
	readonly path: string;
	readonly verb: FileChangeVerb;
	readonly original?: string;
	readonly modified?: string;
	readonly unifiedDiff?: string;
	readonly additions?: number;
	readonly deletions?: number;
}

export interface IAgentTurnTerminalBlock {
	readonly type: 'terminal';
	readonly command: string;
	readonly exitCode?: number;
	readonly status: 'streaming' | 'complete' | 'error';
}

/** The blocks of a reply that say what the turn did. The window's own blocks (`AgentBlock`) fit it. */
export type AgentTurnBlock =
	| IAgentTurnFileBlock
	| IAgentTurnTerminalBlock
	| { readonly type: 'error'; readonly message: string }
	| { readonly type: 'receipt'; readonly receipt: IRunReceipt }
	| { readonly type: 'markdown' | 'code' | 'table' | 'list' | 'cards' | 'chart' | 'mermaid' | 'tool' | 'approval' | 'answers' | 'plan' | 'visual' };

/** A part of a reply, as far as code without a window reads it (`AgentSegment` fits it). */
export type AgentTurnSegment =
	| { readonly kind: 'text'; readonly text: string }
	| { readonly kind: 'block'; readonly block: AgentTurnBlock }
	| { readonly kind: 'notice'; readonly severity: 'info' | 'warning' | 'error'; readonly title: string }
	| { readonly kind: 'activity' | 'thought' | 'compaction' };

/**
 * A file block that is no file: older chats recorded Volt's own tools as edits (the path was the
 * tool's name, or a stray "}" guessed from its output).
 */
export function isPhantomFileBlock(block: Pick<IAgentTurnFileBlock, 'path'>): boolean {
	return !/[\p{L}\p{N}]/u.test(block.path) || !!voltHostToolName(block.path);
}

export type AgentChangeKind = 'added' | 'modified' | 'deleted';

export interface IAgentSessionFileChange {
	readonly path: string;
	readonly kind: AgentChangeKind;
	readonly additions: number;
	readonly deletions: number;
	readonly original?: string;
	readonly modified?: string;
	readonly unifiedDiff?: string;
	readonly turnId?: string;
	/** Known only from the agent's snapshots (a shell command, a rename, a binary): content comes from these blobs. */
	readonly snapshot?: IAgentSnapshotSource;
}

export interface IAgentSnapshotSource {
	readonly repoRoot: string;
	readonly oldBlob?: string;
	readonly newBlob?: string;
	readonly binary: boolean;
}

export function normalizeAgentChangePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function agentChangeKindFromVerb(verb?: FileChangeVerb | string): AgentChangeKind {
	if (verb === 'Created') {
		return 'added';
	}
	if (verb === 'Deleted') {
		return 'deleted';
	}
	return 'modified';
}

/** Decides from the path as the agent wrote it (before normalizing) whether a change counts. */
export type AgentChangePathFilter = (rawPath: string) => boolean;

export function collectFileChangesFromSegments(segments: readonly AgentTurnSegment[] | undefined, turnId?: string, keep?: AgentChangePathFilter): IAgentSessionFileChange[] {
	const byPath = new Map<string, IAgentSessionFileChange>();
	for (const segment of segments ?? []) {
		if (segment.kind !== 'block' || segment.block.type !== 'file' || isPhantomFileBlock(segment.block)) {
			continue;
		}
		if (keep && !keep(segment.block.path)) {
			continue;
		}
		const change = fileChangeFromBlock(segment.block, turnId);
		if (!change) {
			continue;
		}
		byPath.set(change.path, mergeAgentFileChange(byPath.get(change.path), change));
	}
	return [...byPath.values()];
}

function fileChangeFromBlock(block: IAgentTurnFileBlock, turnId?: string): IAgentSessionFileChange | undefined {
	const path = normalizeAgentChangePath(block.path);
	if (!path) {
		return undefined;
	}
	const stats = resolveChangeStats(block.original, block.modified, block.additions, block.deletions, block.unifiedDiff, true);
	return {
		path,
		kind: agentChangeKindFromVerb(block.verb),
		additions: stats.additions,
		deletions: stats.deletions,
		original: block.original,
		modified: block.modified,
		unifiedDiff: block.unifiedDiff,
		turnId,
	};
}

export function mergeAgentFileChange(existing: IAgentSessionFileChange | undefined, incoming: IAgentSessionFileChange): IAgentSessionFileChange {
	if (!existing) {
		return incoming;
	}
	const original = existing.original ?? incoming.original;
	const modified = incoming.modified ?? existing.modified;
	const unifiedDiff = incoming.unifiedDiff ?? existing.unifiedDiff;
	// The net change when the edits replay into whole files; otherwise each edit's own stats add up.
	// The last edit's numbers alone undercount: a new 350-line file touched up by 2 lines is not "+2".
	const net = netFileEdit([
		{ original: existing.original, modified: existing.modified, created: existing.kind === 'added' },
		{ original: incoming.original, modified: incoming.modified, created: incoming.kind === 'added' },
	]);
	const stats = net
		? resolveChangeStats(net.original, net.modified, undefined, undefined)
		: { additions: existing.additions + incoming.additions, deletions: existing.deletions + incoming.deletions };
	return {
		path: existing.path,
		kind: mergeChangeKind(existing.kind, incoming.kind),
		additions: stats.additions,
		deletions: stats.deletions,
		original,
		modified,
		unifiedDiff,
		turnId: incoming.turnId ?? existing.turnId,
	};
}

function mergeChangeKind(existing: AgentChangeKind, incoming: AgentChangeKind): AgentChangeKind {
	if (incoming === 'deleted') {
		return existing === 'added' ? 'added' : 'deleted';
	}
	if (existing === 'added') {
		return 'added';
	}
	return incoming;
}

function resolveChangeStats(
	original: string | undefined,
	modified: string | undefined,
	additions: number | undefined,
	deletions: number | undefined,
	unifiedDiff?: string,
	preferProvided = false,
): { additions: number; deletions: number } {
	if (preferProvided && (additions !== undefined || deletions !== undefined)) {
		return { additions: additions ?? 0, deletions: deletions ?? 0 };
	}
	if (original !== undefined && modified !== undefined) {
		return computeChangeStats({ original, modified, unifiedDiff, additions, deletions });
	}
	return { additions: additions ?? 0, deletions: deletions ?? 0 };
}
