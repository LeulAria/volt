/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isMachineCheckable } from '../../../../services/voltRuntime/common/harness/taskIntel.js';
import { commandClassifier } from '../../../../services/voltRuntime/common/harness/verification.js';
import { buildVoltTaskResult, IVoltTaskCheck, IVoltTaskResult } from '../../common/voltTaskResult.js';
import { AgentSegment, isPhantomFileBlock, ITerminalBlock } from '../blocks/agentBlocks.js';
import { collectFileChangesFromSegments } from './agentSessionChanges.js';

/** A finished turn as history keeps it. */
export interface IAgentTurnReply {
	/** The whole reply, progress notes included. */
	readonly text: string;
	/** History's line for lists ("Edited a.ts"). */
	readonly summary?: string;
	readonly segments: readonly AgentSegment[];
}

/** What a turn came to, from its transcript. Undefined when the turn left nothing to tell. */
export function agentTurnResult(turn: IAgentTurnReply): IVoltTaskResult | undefined {
	const changedFiles = collectFileChangesFromSegments(turn.segments).map(({ path, additions, deletions }) => ({ path, added: additions, removed: deletions }));
	const checks = checksOf(turn.segments);
	const reply = finalProse(turn.segments) || turn.text.trim() || errorOf(turn.segments) || turn.summary?.trim() || '';
	return reply || changedFiles.length || checks.length ? buildVoltTaskResult({ reply, changedFiles, checks }) : undefined;
}

/** What the agent said last. The text before it, between tool calls, says what it was about to do. */
function finalProse(segments: readonly AgentSegment[]): string {
	const prose: string[] = [];
	for (let index = segments.length - 1; index >= 0; index--) {
		const segment = segments[index];
		if (segment.kind === 'text') {
			prose.unshift(segment.text);
		} else if (prose.some(text => text.trim())) {
			break;
		}
	}
	return prose.join('\n\n').trim();
}

function errorOf(segments: readonly AgentSegment[]): string | undefined {
	for (let index = segments.length - 1; index >= 0; index--) {
		const segment = segments[index];
		if (segment.kind === 'block' && segment.block.type === 'error') {
			return segment.block.message;
		}
		if (segment.kind === 'notice' && segment.severity === 'error') {
			return segment.title;
		}
	}
	return undefined;
}

/** The run's receipt when it has one, else the check commands that ran after the last edit. */
function checksOf(segments: readonly AgentSegment[]): readonly IVoltTaskCheck[] {
	const classify = commandClassifier({});
	let receipt: IVoltTaskCheck[] = [];
	let ran: IVoltTaskCheck[] = [];
	for (const segment of segments) {
		if (segment.kind !== 'block') {
			continue;
		}
		const { block } = segment;
		if (block.type === 'receipt') {
			receipt = block.receipt.lines
				.filter(line => isMachineCheckable(line.kind) && (line.status === 'proven' || line.status === 'failed'))
				.map(line => ({ name: line.command ?? line.text, passed: line.status === 'proven' }));
		} else if (block.type === 'file' && !isPhantomFileBlock(block)) {
			// Whatever ran before this edit says nothing about the code as it is now.
			ran = [];
		} else if (block.type === 'terminal' && classify(block.command)) {
			const passed = verdictOf(block);
			if (passed !== undefined) {
				ran.push({ name: block.command, passed });
			}
		}
	}
	return receipt.length ? receipt : ran;
}

/** Undefined when the exit code is unknown, or a zero is not the check's own (`npm test | tail`, `npm test || true`). */
function verdictOf(block: ITerminalBlock): boolean | undefined {
	if (block.exitCode === undefined) {
		return block.status === 'error' ? false : undefined;
	}
	if (block.exitCode !== 0) {
		return false;
	}
	return /[|;\n]/.test(block.command.trim()) && !/\bpipefail\b/.test(block.command) ? undefined : true;
}
