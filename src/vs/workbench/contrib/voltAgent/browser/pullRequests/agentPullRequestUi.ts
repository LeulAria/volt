/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IVoltPrCheck, IVoltPrRepoRef, IVoltPullRequest, VoltPrCheckState, VoltPrChecksState, VoltPrErrorCode, VoltPrMergeMethod, VoltPrState, voltPrErrorMessage } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { runWhenShellReady } from '../../../terminal/browser/voltRunWhenShellReady.js';
import type { AgentEditor } from '../editor/agentEditor.js';
import { AgentEditorInput, OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { openInAgentTools } from '../workspace/agentSurfaceHost.js';
import { blockedReason, buildResolveConflictsPrompt, primaryAction, resolveMergeMethod } from '../../common/agentPullRequests.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { newAgentChat } from '../workspace/agentPanels.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { AgentPullRequestEditorInput, AgentPullRequestTarget } from './agentPullRequestEditorInput.js';
import { IAgentPullRequestService } from './agentPullRequestService.js';

export const MERGE_LABELS: Record<VoltPrMergeMethod, string> = {
	squash: localize('voltPr.merge.squash', "Squash and Merge"),
	merge: localize('voltPr.merge.merge', "Merge"),
	rebase: localize('voltPr.merge.rebase', "Rebase and Merge"),
};

export function prStateIcon(state: VoltPrState): ThemeIcon {
	switch (state) {
		case 'open': return Codicon.gitPullRequest;
		case 'draft': return Codicon.gitPullRequestDraft;
		case 'merged': return Codicon.gitMerge;
		case 'closed': return Codicon.gitPullRequestClosed;
	}
}

export function prStateLabel(state: VoltPrState): string {
	switch (state) {
		case 'open': return localize('voltPr.state.open', "Open");
		case 'draft': return localize('voltPr.state.draft', "Draft");
		case 'merged': return localize('voltPr.state.merged', "Merged");
		case 'closed': return localize('voltPr.state.closed', "Closed");
	}
}

export function checkIcon(state: VoltPrCheckState | VoltPrChecksState): ThemeIcon {
	switch (state) {
		case 'success': return Codicon.passFilled;
		case 'failure': return Codicon.error;
		case 'pending': return Codicon.circleLargeFilled;
		case 'cancelled': return Codicon.circleSlash;
		case 'skipped':
		case 'neutral': return Codicon.circleSlash;
		case 'none': return Codicon.circleLarge;
	}
}

export function checksLabel(pr: Pick<IVoltPullRequest, 'checks'>): string {
	const checks = pr.checks;
	switch (checks.state) {
		case 'none': return localize('voltPr.checks.none', "No checks");
		case 'success': return checks.total === 1 ? localize('voltPr.checks.passedOne', "1 check passed") : localize('voltPr.checks.passed', "All {0} checks passed", checks.passed + checks.skipped);
		case 'failure': return checks.failed === 1 ? localize('voltPr.checks.failedOne', "1 failing check") : localize('voltPr.checks.failed', "{0} failing checks", checks.failed);
		case 'pending': return checks.pending === 1 ? localize('voltPr.checks.pendingOne', "1 check running") : localize('voltPr.checks.pending', "{0} checks running", checks.pending);
	}
}

/** "5m ago" style. */
export function ago(at: number): string {
	return at ? fromNow(at, true) : '';
}

export function checkDuration(check: IVoltPrCheck): string | undefined {
	if (!check.startedAt || !check.completedAt || check.completedAt < check.startedAt) {
		return undefined;
	}
	const seconds = Math.round((check.completedAt - check.startedAt) / 1000);
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** An icon in a span with the state's color class (`state-open`, `check-failure`, ...). */
export function iconSpan(parent: HTMLElement, icon: ThemeIcon, className: string): HTMLElement {
	const span = append(parent, $(`span.volt-pr-icon.${className}`));
	span.appendChild(renderIcon(icon));
	return span;
}

/**
 * A 20px avatar from GitHub, with the login's first letter while it loads or when it fails.
 * `sizeParam: false` for pictures that are not GitHub's (a Google picture takes no `?s=`).
 */
export function avatar(parent: HTMLElement, login: string, url: string | undefined, size = 20, sizeParam = true): HTMLElement {
	const holder = append(parent, $('span.volt-pr-avatar'));
	holder.style.width = holder.style.height = `${size}px`;
	holder.textContent = (login[0] ?? '?').toUpperCase();
	holder.title = login;
	if (url && /^https:\/\//.test(url)) {
		const img = document.createElement('img');
		img.alt = '';
		img.width = img.height = size;
		img.referrerPolicy = 'no-referrer';
		img.src = !sizeParam ? url : url.includes('?') ? `${url}&s=${size * 2}` : `${url}?s=${size * 2}`;
		img.onload = () => {
			holder.textContent = '';
			holder.appendChild(img);
		};
	}
	return holder;
}

/** Opens a pull request (or the new pull request form) as a tab in the chat's tools, or as an editor in the IDE layout. */
export async function openPullRequest(accessor: ServicesAccessor, target: AgentPullRequestTarget, sessionId?: string): Promise<void> {
	const instantiationService = accessor.get(IInstantiationService);
	const editorService = accessor.get(IEditorService);
	const input = instantiationService.createInstance(AgentPullRequestEditorInput, target, sessionId);
	const opened = openInAgentTools(input, sessionId);
	if (opened) {
		await opened;
		return;
	}
	await editorService.openEditor(input, { pinned: true });
}

/** The chat's pane, opening the chat when it is not on screen. */
async function chatPane(accessor: ServicesAccessor, sessionId: string): Promise<AgentEditor | undefined> {
	const commandService = accessor.get(ICommandService);
	const editorGroupsService = accessor.get(IEditorGroupsService);
	const findPane = (): AgentEditor | undefined => {
		for (const part of editorGroupsService.parts.length ? editorGroupsService.parts : [editorGroupsService.mainPart]) {
			for (const group of part.groups) {
				const pane = group.activeEditorPane;
				// Matched by editor id: importing AgentEditor's class here would close an import cycle.
				if (pane?.getId() === AgentEditorInput.EditorID && pane.input instanceof AgentEditorInput && pane.input.sessionId === sessionId) {
					return pane as AgentEditor;
				}
			}
		}
		return undefined;
	};
	const pane = findPane();
	if (pane) {
		return pane;
	}
	await commandService.executeCommand(OPEN_AGENT_COMMAND_ID, sessionId);
	return findPane();
}

/**
 * Puts `text` in a chat's composer (after what is already typed) and focuses it, opening the chat
 * when needed: the user reads and sends it. T3 Code hands off PR fixes the same way.
 */
export async function composeInChat(accessor: ServicesAccessor, sessionId: string, text: string): Promise<boolean> {
	const pane = await chatPane(accessor, sessionId);
	if (!pane) {
		return false;
	}
	const input = pane.input as AgentEditorInput;
	const existing = (input.draft ?? '').trim();
	pane.prefillDraft(existing ? `${existing}\n\n${text}` : text, existing ? input.draftMentions : undefined);
	return true;
}

/**
 * Resolve Conflicts: a new chat in the pull request's project (the project of the chat it is linked
 * to, else the one in front), linked to it so its pill follows, that is sent the prompt to merge the
 * base in and resolve the conflicts. The chat where it came from keeps its own work. False when
 * there is no project to start it in.
 */
export async function resolveConflictsInNewChat(accessor: ServicesAccessor, pr: Pick<IVoltPullRequest, 'key' | 'repo' | 'number' | 'url' | 'title' | 'headRefName' | 'baseRefName'>, fromSessionId?: string): Promise<boolean> {
	const pullRequests = accessor.get(IAgentPullRequestService);
	const sessionContext = accessor.get(IVoltSessionContextService);
	const workspace = accessor.get(IAgentWorkspaceService);
	const history = accessor.get(IAgentHistoryService);
	const editorGroups = accessor.get(IEditorGroupsService);
	const instantiation = accessor.get(IInstantiationService);
	const linked = fromSessionId ?? pullRequests.sessionsFor(pr.key)[0];
	const binding = linked ? sessionContext.bindingFor(linked) : undefined;
	const project = (binding ? sessionContext.getProject(binding.projectId) : undefined) ?? sessionContext.activeProject;
	if (!project || project.scratch) {
		return false;
	}
	const input = await newAgentChat(sessionContext, workspace, history, editorGroups, instantiation, project.root, project.displayName);
	await pullRequests.link(input.sessionId, { repo: pr.repo, number: pr.number, url: pr.url }, 'agent').catch(() => undefined);
	return instantiation.invokeFunction(next => sendInChat(next, input.sessionId, buildResolveConflictsPrompt(pr)));
}

/**
 * Sends `text` to a chat's agent now (queued behind a turn that is running), opening the chat when
 * needed; its transcript shows `display` instead when given. What was typed in its composer stays.
 */
export async function sendInChat(accessor: ServicesAccessor, sessionId: string, text: string, display?: string): Promise<boolean> {
	const pane = await chatPane(accessor, sessionId);
	if (!pane) {
		return false;
	}
	const input = pane.input as AgentEditorInput;
	const draft = input.draft ?? '';
	const mentions = input.draftMentions;
	// Sending empties the composer: the user's own draft goes back in.
	pane.submitPrompt(text, display ? { text: display } : undefined);
	if (draft.trim()) {
		pane.prefillDraft(draft, mentions);
	}
	return true;
}

export { visibleChatSession } from '../workspace/agentVisibleChat.js';

/**
 * Merges a pull request from outside its view (the chip's hover card, the side panel): reads it
 * again, asks once unless `skipConfirm`, and merges with the method the view would pick.
 * Resolves true when it merged.
 */
export async function mergePullRequest(accessor: ServicesAccessor, target: { readonly repo: IVoltPrRepoRef; readonly number: number }, skipConfirm = false): Promise<boolean> {
	const pullRequests = accessor.get(IAgentPullRequestService);
	const dialogService = accessor.get(IDialogService);
	const notificationService = accessor.get(INotificationService);
	try {
		const pr = await pullRequests.detail({ repo: target.repo, number: target.number }, true);
		if (primaryAction(pr) !== 'merge' || !pr.viewerCanMerge) {
			notificationService.info(localize('voltPr.cannotMerge', "#{0} can't be merged now: {1}", pr.number, blockedReason(pr) ?? prStateLabel(pr.state)));
			return false;
		}
		const method = resolveMergeMethod(pr.mergeOptions, pullRequests.lastMergeMethod(pr.repo));
		const deleteBranch = !pr.crossRepository && pr.mergeOptions.deleteBranchOnMerge;
		if (!skipConfirm) {
			const { confirmed } = await dialogService.confirm({
				message: localize('voltPr.confirmMerge', "Merge pull request #{0} into {1}?", pr.number, pr.baseRefName),
				detail: [localize('voltPr.confirmMethod', "Method: {0}", MERGE_LABELS[method]), deleteBranch ? localize('voltPr.confirmDelete', "{0} is deleted afterwards.", pr.headRefName) : undefined].filter(Boolean).join('\n'),
				primaryButton: MERGE_LABELS[method],
			});
			if (!confirmed) {
				return false;
			}
		}
		pullRequests.rememberMergeMethod(pr.repo, method);
		await pullRequests.api.merge({ repo: pr.repo, number: pr.number, method, auto: false, headOid: pr.headRefOid, deleteBranch });
		await pullRequests.refresh([pr.key]);
		return true;
	} catch (err) {
		notificationService.error(localize('voltPr.mergeFailed', "Could not merge #{0}: {1}", target.number, voltPrErrorMessage(err)));
		return false;
	}
}

/** Runs `gh auth login` for `host` in a terminal, where the CLI walks the user through it. */
export async function signInWithGh(accessor: ServicesAccessor, host: string): Promise<void> {
	const terminalService = accessor.get(ITerminalService);
	const configurationService = accessor.get(IConfigurationService);
	const terminal = await terminalService.createTerminal({ config: { name: localize('voltPr.signIn', "GitHub Sign In") } });
	terminalService.setActiveInstance(terminal);
	await terminalService.revealActiveTerminal();
	const safeHost = /^[a-z0-9.-]+$/i.test(host) ? host : 'github.com';
	await runWhenShellReady(terminal, `gh auth login --hostname ${safeHost} --web --git-protocol https`, configurationService);
}

/** Runs `commandLine` in a new terminal at `cwd` (a pull request's tests), shown to the user. */
export async function runInPrTerminal(accessor: ServicesAccessor, name: string, commandLine: string, cwd: string): Promise<void> {
	const terminalService = accessor.get(ITerminalService);
	const configurationService = accessor.get(IConfigurationService);
	const terminal = await terminalService.createTerminal({ config: { name, cwd } });
	terminalService.setActiveInstance(terminal);
	await terminalService.revealActiveTerminal();
	await runWhenShellReady(terminal, commandLine, configurationService);
}

/** What to tell the user, and offer, when a host cannot be read. */
export function problemText(code: VoltPrErrorCode | undefined, message: string): { title: string; detail: string; action?: 'signIn' | 'install' | 'retry' } {
	switch (code) {
		case 'noCli':
			return { title: localize('voltPr.problem.noCli', "The GitHub CLI is not installed"), detail: localize('voltPr.problem.noCliDetail', "Volt reads pull requests through gh, with the accounts you sign in to there."), action: 'install' };
		case 'noAuth':
			return { title: localize('voltPr.problem.noAuth', "Sign in to GitHub"), detail: message, action: 'signIn' };
		case 'unsupported':
			return { title: localize('voltPr.problem.unsupported', "Not supported yet"), detail: message };
		case 'rateLimited':
			return { title: localize('voltPr.problem.rate', "GitHub rate limit reached"), detail: message, action: 'retry' };
		case 'network':
			return { title: localize('voltPr.problem.network', "GitHub could not be reached"), detail: message, action: 'retry' };
		case 'notFound':
			return { title: localize('voltPr.problem.notFound', "Not found"), detail: message, action: 'retry' };
		default:
			return { title: localize('voltPr.problem.failed', "Something went wrong"), detail: message, action: 'retry' };
	}
}
