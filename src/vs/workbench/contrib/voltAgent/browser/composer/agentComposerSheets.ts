/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the composer's chips open on a phone, where a hover card cannot show and a tap on the
// chip is all there is: the chat's pull request and its changes, each as a detail view in a
// bottom sheet (voltDetailSheet.ts) with the actions the desktop keeps in the card or beside it.

import { $, append } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IVoltPullRequest } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { AgentGitAction, IAgentGitQuickAction } from '../../common/agentGitActions.js';
import { blockedReason, IAgentPrLink, isOpenState, isReadyToMerge, visibleLinks } from '../../common/agentPullRequests.js';
import { IVoltDetailModel, IVoltDetailRow, IVoltDetailSheet, IVoltDetailTile, openVoltDetailSheet } from '../chrome/voltDetailSheet.js';
import { OPEN_PULL_REQUEST_COMMAND_ID, SHOW_PULL_REQUESTS_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { orderPullRequestLinks, renderPullRequestList } from '../pullRequests/agentPullRequestList.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { checksLabel, mergePullRequest, prStateIcon, prStateLabel } from '../pullRequests/agentPullRequestUi.js';

/** Everything of a detail view but its tiles. */
type SheetFacts = Omit<IVoltDetailModel, 'tiles'>;

const MINUS = '\u2212';

// ---- The chat's pull request ---------------------------------------------------------------

/**
 * A pull request as a detail view: its number as the figure, its title under it, then its state
 * (with what blocks a merge), its checks, its branches and its size.
 */
export function pullRequestSheetFacts(number: number, pr: IVoltPullRequest | undefined, watching = false): SheetFacts {
	if (!pr) {
		return { hero: `#${number}`, caption: localize('voltAgent.prSheet.loading', "Reading the pull request") };
	}
	const state = prStateLabel(pr.state);
	const reason = blockedReason(pr);
	const rows: IVoltDetailRow[] = [
		{ label: localize('voltAgent.prSheet.state', "State"), value: reason && reason !== state ? `${state} \u00b7 ${reason}` : state },
	];
	if (isOpenState(pr.state) || pr.checks.state !== 'none') {
		rows.push({ label: localize('voltAgent.prSheet.checks', "Checks"), value: checksLabel(pr) });
	}
	rows.push(
		// base <- head, the flow the pull request view shows.
		{ label: localize('voltAgent.prSheet.branches', "Branches"), value: `${pr.baseRefName} \u2190 ${pr.crossRepository && pr.headOwner ? `${pr.headOwner}:${pr.headRefName}` : pr.headRefName}` },
		{
			label: localize('voltAgent.prSheet.changes', "Changes"),
			value: `+${pr.additions} ${MINUS}${pr.deletions} \u00b7 ${pr.changedFiles === 1 ? localize('voltPr.hoverOneFile', "1 file") : localize('voltPr.hoverFiles', "{0} files", pr.changedFiles)}`,
		},
	);
	if (watching && isOpenState(pr.state)) {
		rows.push({ label: localize('voltAgent.prSheet.watching', "Watching"), value: localize('voltAgent.prSheet.watchingWhat', "Checks, reviews and conflicts") });
	}
	return { hero: `#${pr.number}`, caption: pr.title, sections: [{ rows }] };
}

export interface IPullRequestSheetOptions {
	/** The chip: the sheet mounts on its workbench. */
	readonly anchor: HTMLElement;
	/** The chip's pull request, read again whenever it changes. */
	readonly link: () => IAgentPrLink | undefined;
	readonly sessionId: () => string | undefined;
}

/**
 * The pull request chip's hover card as a bottom sheet: state, checks and size, Merge when nothing
 * blocks it, and the chat's other pull requests as a list. Disposing the result closes it.
 */
export function openPullRequestSheet(instantiationService: IInstantiationService, options: IPullRequestSheetOptions): IDisposable & { readonly handle: IVoltDetailSheet } {
	const store = new DisposableStore();
	const pullRequests = instantiationService.invokeFunction(accessor => accessor.get(IAgentPullRequestService));
	const commandService = instantiationService.invokeFunction(accessor => accessor.get(ICommandService));
	const listStore = store.add(new MutableDisposable<IDisposable>());
	let listKey = '';
	const first = options.link();
	const title = localize('voltAgent.prSheet.title', "Pull Request");
	// Opened with the figures alone: the tiles close over the sheet they sit in, and follow at once.
	const handle = store.add(openVoltDetailSheet({ anchor: options.anchor, ariaLabel: title, title, className: 'volt-pr-sheet' }, pullRequestSheetFacts(first?.number ?? 0, first?.snapshot, !!first?.watch)));

	const model = (): IVoltDetailModel => {
		const link = options.link();
		const pr = link?.snapshot;
		const tiles: IVoltDetailTile[] = [{
			id: 'open',
			label: localize('voltAgent.prSheet.open', "Open"),
			icon: pr ? prStateIcon(pr.state) : Codicon.gitPullRequest,
			run: () => commandService.executeCommand(SHOW_PULL_REQUESTS_COMMAND_ID, options.sessionId()),
			closeWhenDone: true,
		}];
		if (pr && isReadyToMerge(pr)) {
			tiles.push({
				id: 'merge',
				label: localize('voltPr.hoverMerge', "Merge"),
				icon: Codicon.gitMerge,
				progress: true,
				// The confirmation is a dialog of its own: the sheet steps aside for it, and comes back with the outcome.
				run: async () => {
					handle.sheet.setAside(true);
					try {
						return await instantiationService.invokeFunction(accessor => mergePullRequest(accessor, pr, false));
					} finally {
						handle.sheet.setAside(false);
					}
				},
			});
		}
		tiles.push({
			id: 'refresh',
			label: localize('voltAgent.prSheet.refresh', "Refresh"),
			icon: Codicon.refresh,
			disabled: !link,
			progress: true,
			run: () => link ? pullRequests.refresh([link.key]) : false,
		});
		return { ...pullRequestSheetFacts(link?.number ?? 0, pr, !!link?.watch), tiles };
	};

	/** The chat's other pull requests under the rows; opening one shows it and closes the sheet. */
	const renderList = () => {
		const sessionId = options.sessionId();
		const links = sessionId ? visibleLinks(pullRequests.links(sessionId)) : [];
		const key = links.length > 1 ? links.map(link => `${link.key}:${link.snapshot?.state ?? ''}:${link.snapshot?.title ?? ''}`).join('\n') : '';
		if (key === listKey) {
			return;
		}
		listKey = key;
		if (!sessionId || links.length <= 1) {
			listStore.clear();
			return;
		}
		const list = new DisposableStore();
		const heading = append(handle.view.extra, $('.volt-detail-section-title'));
		heading.textContent = localize('voltAgent.prSheet.all', "This chat's pull requests");
		list.add(toDisposable(() => heading.remove()));
		const host = append(handle.view.extra, $('.volt-detail-list.volt-pr-sheet-list'));
		list.add(toDisposable(() => host.remove()));
		list.add(renderPullRequestList(instantiationService, host, orderPullRequestLinks(links, options.link()), link => {
			handle.hide();
			void commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, { host: link.repo.host, owner: link.repo.owner, name: link.repo.name, number: link.number }, sessionId);
		}));
		listStore.value = list;
	};

	handle.view.update(model());
	renderList();
	handle.relayout(false);

	const update = () => {
		if (!options.link()) {
			handle.hide();
			return;
		}
		handle.view.update(model());
		renderList();
		handle.relayout();
	};
	store.add(pullRequests.onDidChangePullRequest(key => {
		if (key === options.link()?.key) {
			update();
		}
	}));
	store.add(pullRequests.onDidChange(() => update()));
	// A look at it now: what was merged or failed elsewhere since the last read shows while it is open.
	const sessionId = options.sessionId();
	const link = options.link();
	void (sessionId ? pullRequests.revalidate(sessionId) : link ? pullRequests.refresh([link.key]) : Promise.resolve()).catch(() => undefined);
	return { handle, dispose: () => store.dispose() };
}

// ---- The chat's changes --------------------------------------------------------------------

export interface IChangesSheetStats {
	readonly insertions: number;
	readonly deletions: number;
	readonly files: number;
	/** The branch the changes sit on, when known. */
	readonly branch?: string;
}

/** The chat's uncommitted changes as a detail view: lines added and removed as the figure, then a row each. */
export function changesSheetFacts(stats: IChangesSheetStats): SheetFacts {
	const figure = [stats.insertions > 0 ? `+${stats.insertions}` : undefined, stats.deletions > 0 ? `${MINUS}${stats.deletions}` : undefined].filter(Boolean).join(' ');
	const files = stats.files === 1
		? localize('voltAgent.changesSheet.oneFile', "1 file changed, not committed")
		: localize('voltAgent.changesSheet.files', "{0} files changed, not committed", stats.files);
	const rows: IVoltDetailRow[] = [
		{ label: localize('voltAgent.changesSheet.added', "Added"), value: localize('voltAgent.changesSheet.lines', "{0} lines", stats.insertions), swatch: 'var(--vscode-gitDecoration-addedResourceForeground)' },
		{ label: localize('voltAgent.changesSheet.removed', "Removed"), value: localize('voltAgent.changesSheet.lines', "{0} lines", stats.deletions), swatch: 'var(--vscode-gitDecoration-deletedResourceForeground)' },
		{ label: localize('voltAgent.changesSheet.filesLabel', "Files"), value: String(stats.files) },
	];
	if (stats.branch) {
		rows.push({ label: localize('voltAgent.branchSheet.title', "Branch"), value: stats.branch });
	}
	return {
		hero: figure || '0',
		...(stats.files > 0 ? { caption: files } : {}),
		segments: [
			{ label: localize('voltAgent.changesSheet.added', "Added"), weight: stats.insertions, color: 'var(--vscode-gitDecoration-addedResourceForeground)' },
			{ label: localize('voltAgent.changesSheet.removed', "Removed"), weight: stats.deletions, color: 'var(--vscode-gitDecoration-deletedResourceForeground)' },
		],
		sections: [{ rows }],
	};
}

/** The git step a tile offers: the same icon the Commit chip draws for it. */
export function gitActionIcon(action: AgentGitAction | 'pull' | undefined): ThemeIcon {
	switch (action) {
		case 'push':
		case 'commitPush': return Codicon.cloudUpload;
		case 'pull': return Codicon.cloudDownload;
		case 'createPr':
		case 'commitPushPr': return Codicon.gitPullRequestCreate;
		default: return Codicon.gitCommit;
	}
}

export interface IChangesSheetOptions {
	readonly anchor: HTMLElement;
	readonly stats: () => IChangesSheetStats;
	/** Opens the chat's Changes tab, as a click on the chip does on a desktop. */
	readonly review: () => void;
	/** The next useful git step (Commit, Push & PR; Push; Create PR), or undefined when there is no repository. */
	readonly quick: () => IAgentGitQuickAction | undefined;
	/** Runs it. True when the repository moved, false when nothing visibly did. */
	readonly runQuick: () => Promise<boolean>;
	/** The git actions one by one (Commit, Push, Create PR), as the chip's arrow opens them. */
	readonly more: () => void;
}

/** The sheet's model: the changes with Review, the next git step and More as its tiles. */
export function changesSheetModel(options: IChangesSheetOptions): IVoltDetailModel {
	const quick = options.quick();
	const tiles: IVoltDetailTile[] = [{
		id: 'review',
		label: localize('voltAgent.changesSheet.review', "Review"),
		icon: Codicon.diff,
		run: () => options.review(),
		closeWhenDone: true,
	}];
	if (quick) {
		tiles.push({
			id: 'quick',
			label: quick.label,
			icon: gitActionIcon(quick.kind === 'pull' ? 'pull' : quick.action),
			disabled: quick.disabled,
			...(quick.disabled && quick.hint ? { disabledReason: quick.hint } : {}),
			progress: true,
			run: () => options.runQuick(),
		});
	}
	tiles.push({
		id: 'more',
		label: localize('voltAgent.moreChips', "More"),
		icon: Codicon.ellipsis,
		run: () => options.more(),
	});
	return { ...changesSheetFacts(options.stats()), tiles };
}

/** The Changes chip on a phone. The owner calls `update` on the handle when the counts or the git step change. */
export function openChangesSheet(options: IChangesSheetOptions): IVoltDetailSheet {
	const title = localize('voltAgent.changes', "Changes");
	return openVoltDetailSheet({ anchor: options.anchor, ariaLabel: title, title, className: 'volt-changes-sheet' }, changesSheetModel(options));
}
