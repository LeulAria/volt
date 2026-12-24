/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { checkClaims, IClaimVerdict } from './claimCheck.js';
import { checkRules, IPinnedRule, IRuleViolation } from './pinnedRules.js';
import { ISideEffect, ISideEffectContext, turnSideEffects } from './sideEffects.js';
import { IEvidenceSegment, turnEvidence } from './turnEvidence.js';

/**
 * The audit of one finished reply: what it claimed against what it did, what it did that a
 * checkpoint cannot undo, and which of the chat's pinned rules it broke. Computed from the stored
 * reply, so it is the same for a live turn and for a chat reopened later, and costs nothing to keep.
 */
export interface ITurnAudit {
	readonly claims: readonly IClaimVerdict[];
	readonly proven: number;
	/** Claims the record does not back: failed, stale or missing. */
	readonly unbacked: number;
	readonly effects: readonly ISideEffect[];
	readonly violations: readonly IRuleViolation[];
}

export interface ITurnAuditOptions extends ISideEffectContext {
	readonly rules?: readonly IPinnedRule[];
	/** The reply already carries a proof-of-done receipt (Volt's own models): its claims are not checked twice. */
	readonly hasReceipt?: boolean;
}

export function auditTurn(segments: readonly IEvidenceSegment[], options: ITurnAuditOptions = {}): ITurnAudit {
	const evidence = turnEvidence(segments);
	const report = options.hasReceipt ? { verdicts: [], proven: 0, unbacked: 0 } : checkClaims(evidence);
	return {
		claims: report.verdicts,
		proven: report.proven,
		unbacked: report.unbacked,
		effects: turnSideEffects(evidence, options),
		violations: options.rules?.length ? checkRules(options.rules, evidence) : [],
	};
}

/** Nothing to show: no claims, no side effects, no broken rule. Most small turns. */
export function isEmptyAudit(audit: ITurnAudit): boolean {
	return !audit.claims.length && !audit.effects.length && !audit.violations.length;
}

/** What the collapsed line leads with: a broken rule or an unbacked claim asks for a look; the rest is a record. */
export function auditNeedsLook(audit: ITurnAudit): boolean {
	return audit.violations.length > 0 || audit.unbacked > 0 || audit.effects.some(effect => effect.severity === 'destructive' && !effect.failed);
}
