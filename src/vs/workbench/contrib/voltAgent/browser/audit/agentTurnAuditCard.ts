/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentReceipt.css';
import '../media/agentTurnAudit.css';
import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ClaimKind, ClaimStatus, IClaimVerdict } from '../../../../services/voltRuntime/common/audit/claimCheck.js';
import { IRuleViolation } from '../../../../services/voltRuntime/common/audit/pinnedRules.js';
import { ISideEffect, SideEffectSeverity } from '../../../../services/voltRuntime/common/audit/sideEffects.js';
import { auditNeedsLook, ITurnAudit } from '../../../../services/voltRuntime/common/audit/turnAudit.js';
import { bindTruncatedHoverTooltip, setAgentTooltip } from '../chrome/agentTooltip.js';

export interface ITurnAuditCardOptions {
	readonly expanded: boolean;
	readonly store: DisposableStore;
	onToggle(expanded: boolean): void;
	/** Shows the tool call the evidence came from. Absent: rows are not clickable. */
	onReveal?(callId: string): void;
}

const CLAIM_STATUS: Record<ClaimStatus, { readonly icon: ThemeIcon; readonly label: string }> = {
	proven: { icon: Codicon.passFilled, label: localize('voltAgent.audit.claim.proven', "Backed by what the turn did") },
	failed: { icon: Codicon.error, label: localize('voltAgent.audit.claim.failed', "Its last run failed") },
	stale: { icon: Codicon.history, label: localize('voltAgent.audit.claim.stale', "Ran before the last edit") },
	missing: { icon: Codicon.circleLargeOutline, label: localize('voltAgent.audit.claim.missing', "No evidence in this turn") },
};

const CLAIM_KIND: Record<ClaimKind, string> = {
	test: localize('voltAgent.audit.kind.test', "Tests"),
	typecheck: localize('voltAgent.audit.kind.typecheck', "Type check"),
	lint: localize('voltAgent.audit.kind.lint', "Lint"),
	build: localize('voltAgent.audit.kind.build', "Build"),
	commit: localize('voltAgent.audit.kind.commit', "Commit"),
	push: localize('voltAgent.audit.kind.push', "Push"),
	pullRequest: localize('voltAgent.audit.kind.pullRequest', "Pull request"),
	install: localize('voltAgent.audit.kind.install', "Install"),
	browser: localize('voltAgent.audit.kind.browser', "Checked on screen"),
	edit: localize('voltAgent.audit.kind.edit', "Edit"),
};

const SEVERITY: Record<SideEffectSeverity, { readonly icon: ThemeIcon; readonly label: string }> = {
	destructive: { icon: Codicon.warning, label: localize('voltAgent.audit.effect.destructive', "Destructive") },
	outward: { icon: Codicon.cloudUpload, label: localize('voltAgent.audit.effect.outward', "Left this machine") },
	local: { icon: Codicon.desktopDownload, label: localize('voltAgent.audit.effect.local', "Outside git") },
};

/** "2 of 3 claims backed \u00b7 1 rule broken \u00b7 2 not undoable": the collapsed line. */
export function turnAuditSummary(audit: ITurnAudit): string {
	const parts: string[] = [];
	if (audit.violations.length) {
		parts.push(audit.violations.length === 1
			? localize('voltAgent.audit.summary.ruleOne', "1 pinned rule broken")
			: localize('voltAgent.audit.summary.rules', "{0} pinned rules broken", new Set(audit.violations.map(violation => violation.ruleId)).size));
	}
	if (audit.claims.length) {
		parts.push(audit.unbacked === 0
			? (audit.claims.length === 1
				? localize('voltAgent.audit.summary.claimBacked', "1 claim backed")
				: localize('voltAgent.audit.summary.claimsBacked', "{0} claims backed", audit.claims.length))
			: localize('voltAgent.audit.summary.claims', "{0} of {1} claims backed", audit.proven, audit.claims.length));
	}
	if (audit.effects.length) {
		parts.push(audit.effects.length === 1
			? localize('voltAgent.audit.summary.effectOne', "1 action Volt cannot undo")
			: localize('voltAgent.audit.summary.effects', "{0} actions Volt cannot undo", audit.effects.length));
	}
	return parts.join(' \u00b7 ');
}

/**
 * The turn audit under a finished reply, in the receipt card's frame: one line that says what
 * needs a look, opening into the claims with their evidence, the broken rules, and the actions no
 * checkpoint undoes. A row whose evidence is a tool call shows that call when clicked.
 */
export function renderTurnAuditCard(parent: HTMLElement, audit: ITurnAudit, options: ITurnAuditCardOptions): HTMLElement {
	const look = auditNeedsLook(audit);
	const card = append(parent, $(`.volt-agent-receipt.volt-agent-turn-audit.${look ? 'partial' : 'proven'}`));
	card.classList.toggle('expanded', options.expanded);
	card.setAttribute('role', 'group');

	const header = append(card, $('button.volt-agent-receipt-header.volt-agent-turn-audit-head')) as HTMLButtonElement;
	header.type = 'button';
	header.setAttribute('aria-expanded', String(options.expanded));
	append(header, $('span.volt-agent-receipt-verdict')).appendChild(renderIcon(look ? Codicon.unverified : Codicon.verifiedFilled));
	const title = append(header, $('span.volt-agent-receipt-title'));
	title.textContent = localize('voltAgent.audit.title', "Turn audit");
	const summary = turnAuditSummary(audit);
	append(header, $('span.volt-agent-receipt-meta.volt-agent-turn-audit-summary')).textContent = summary;
	card.setAttribute('aria-label', `${title.textContent}: ${summary}`);
	append(header, $('span.volt-agent-turn-audit-chevron')).appendChild(renderIcon(options.expanded ? Codicon.chevronDown : Codicon.chevronRight));
	options.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		options.onToggle(!options.expanded);
	}));
	if (!options.expanded) {
		return card;
	}

	if (audit.violations.length) {
		const section = renderSection(card, localize('voltAgent.audit.section.rules', "Pinned rules broken"));
		for (const violation of audit.violations) {
			renderViolation(section, violation, options);
		}
	}
	if (audit.claims.length) {
		const section = renderSection(card, localize('voltAgent.audit.section.claims', "Claims in the answer"));
		for (const claim of audit.claims) {
			renderClaim(section, claim, options);
		}
	}
	if (audit.effects.length) {
		const section = renderSection(card, localize('voltAgent.audit.section.effects', "Not undone by a checkpoint"));
		for (const effect of audit.effects) {
			renderEffect(section, effect, options);
		}
	}
	return card;
}

function renderSection(card: HTMLElement, label: string): HTMLElement {
	const section = append(card, $('.volt-agent-receipt-section.volt-agent-turn-audit-section'));
	append(section, $('.volt-agent-receipt-label')).textContent = label;
	return append(section, $('ul.volt-agent-receipt-lines'));
}

function line(list: HTMLElement, status: string, icon: ThemeIcon, iconLabel: string, callId: string | undefined, options: ITurnAuditCardOptions): HTMLElement {
	const item = append(list, $(`li.volt-agent-receipt-line.${status}`));
	const mark = append(item, $('span.volt-agent-receipt-status'));
	mark.appendChild(renderIcon(icon));
	mark.setAttribute('aria-label', iconLabel);
	setAgentTooltip(mark, iconLabel);
	const body = append(item, $('.volt-agent-receipt-body'));
	const reveal = options.onReveal;
	if (callId && reveal) {
		item.classList.add('revealable');
		item.tabIndex = 0;
		item.setAttribute('role', 'button');
		const open = () => reveal(callId);
		options.store.add(addDisposableListener(item, 'click', open));
		options.store.add(addDisposableListener(item, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				open();
			}
		}));
	}
	return body;
}

function proof(body: HTMLElement, command: string | undefined, detail: string | undefined, options: ITurnAuditCardOptions): void {
	if (!command && !detail) {
		return;
	}
	const row = append(body, $('.volt-agent-receipt-proof'));
	if (command) {
		append(row, $('code.volt-agent-receipt-command')).textContent = command;
	}
	if (detail) {
		const node = append(row, $('span.volt-agent-receipt-detail.volt-agent-searchable'));
		node.textContent = detail;
		options.store.add(bindTruncatedHoverTooltip(node, detail));
	}
}

function renderClaim(list: HTMLElement, claim: IClaimVerdict, options: ITurnAuditCardOptions): void {
	const status = CLAIM_STATUS[claim.status];
	const body = line(list, claim.status, status.icon, status.label, claim.callId, options);
	const text = append(body, $('span.volt-agent-receipt-text.volt-agent-searchable'));
	append(text, $('span.volt-agent-turn-audit-kind')).textContent = claim.kind === 'edit' && claim.subject ? claim.subject : CLAIM_KIND[claim.kind];
	append(text, $('span.volt-agent-turn-audit-quote')).textContent = `\u201c${claim.text}\u201d`;
	proof(body, claim.command, claim.status === 'proven' ? claim.detail : `${status.label}${claim.detail && claim.status !== 'missing' && claim.status !== 'stale' ? ` (${claim.detail})` : ''}`, options);
}

function renderViolation(list: HTMLElement, violation: IRuleViolation, options: ITurnAuditCardOptions): void {
	const label = localize('voltAgent.audit.ruleBroken', "Broke a pinned rule");
	const body = line(list, 'failed', Codicon.error, label, violation.callId, options);
	append(body, $('span.volt-agent-receipt-text.volt-agent-searchable')).textContent = violation.rule;
	proof(body, violation.evidence, undefined, options);
}

function renderEffect(list: HTMLElement, effect: ISideEffect, options: ITurnAuditCardOptions): void {
	const severity = SEVERITY[effect.severity];
	const status = effect.failed ? 'missing' : effect.severity === 'destructive' ? 'failed' : effect.severity === 'outward' ? 'stale' : 'missing';
	const body = line(list, status, severity.icon, severity.label, effect.callId, options);
	const text = append(body, $('span.volt-agent-receipt-text.volt-agent-searchable'));
	text.textContent = effect.summary;
	proof(body, effect.command, effect.failed ? localize('voltAgent.audit.effect.attempted', "attempted; the command failed") : severity.label, options);
}
