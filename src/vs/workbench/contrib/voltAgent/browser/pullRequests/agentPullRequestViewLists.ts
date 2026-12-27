/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventHelper, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IVoltPrCheck, IVoltPrComment, IVoltPrCommit, IVoltPrReview, IVoltPrReviewThread } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { URI } from '../../../../../base/common/uri.js';
import { IResourceLabel, ResourceLabels } from '../../../../browser/labels.js';
import { PrSummaryAttention } from '../../common/agentPrSummary.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { ago, avatar, checkDuration, checkIcon, iconSpan } from './agentPullRequestUi.js';

/**
 * The pull request view's Summary lists (Commits, Checks): VS Code lists whose rows run edge to
 * edge of the view with square corners, like Previous agents. The view's 16px gutter moves into
 * the rows, so their icons line up with the sections' titles.
 */

/** The rows of Previous agents (agentLineageDock.ts). */
const COMMIT_ROW_HEIGHT = 26;
/** A long branch scrolls inside the list (which only draws the rows in view) past this many. */
const COMMIT_ROWS_VISIBLE = 12;
const CHECK_ROW_HEIGHT = 30;
/** A file's name and counts over its one-line summary. */
const SUMMARY_ROW_HEIGHT = 52;
const SUMMARY_GROUP_HEIGHT = 30;

class FixedHeightDelegate<T> implements IListVirtualDelegate<T> {
	constructor(private readonly height: number, private readonly templateId: string) { }
	getHeight(): number {
		return this.height;
	}
	getTemplateId(): string {
		return this.templateId;
	}
}

/** A small button in a row: the list must not take its press as picking the row. */
function rowButton(parent: HTMLElement, icon: ThemeIcon, label: string | undefined, tooltip: string, store: DisposableStore, run: () => void): HTMLButtonElement {
	const button = append(parent, $(label ? 'button.volt-pr-button.ghost' : 'button.volt-pr-icon-button.subtle')) as HTMLButtonElement;
	button.type = 'button';
	button.appendChild(renderIcon(icon));
	if (label) {
		append(button, $('span')).textContent = label;
	}
	button.setAttribute('aria-label', tooltip);
	setAgentTooltip(button, tooltip);
	store.add(addDisposableListener(button, 'mousedown', e => e.stopPropagation()));
	store.add(addDisposableListener(button, 'click', e => {
		EventHelper.stop(e, true);
		run();
	}));
	return button;
}

function mountList<T>(instantiationService: IInstantiationService, parent: HTMLElement, className: string, rowHeight: number, items: readonly T[], renderer: IListRenderer<T, unknown>, options: { ariaLabel: string; getId: (item: T) => string; getAriaLabel: (item: T) => string; onOpen: (item: T) => void; maxRows?: number }): IDisposable {
	const store = new DisposableStore();
	const host = append(parent, $(`.volt-pr-row-list.${className}`));
	const height = Math.min(items.length, options.maxRows ?? items.length) * rowHeight;
	host.style.height = `${height}px`;
	const list = store.add(instantiationService.createInstance(WorkbenchList<T>, className, host, new FixedHeightDelegate<T>(rowHeight, renderer.templateId), [renderer], {
		identityProvider: { getId: options.getId },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		// At either end of the list a wheel over the rows scrolls the page.
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => options.ariaLabel,
			getAriaLabel: options.getAriaLabel,
		},
	}));
	list.layout(height);
	list.splice(0, 0, [...items]);
	store.add(list.onDidOpen(e => e.element && options.onOpen(e.element)));
	store.add(toDisposable(() => host.remove()));
	return store;
}

//#region Commits

export interface IPrCommitListOptions {
	/** The code host, for authors' avatars. */
	readonly host: string;
	/** Opening a row: the commit in Source Control (or its changes in the Code tab). */
	readonly open: (commit: IVoltPrCommit) => void;
	readonly showChanges: (commit: IVoltPrCommit) => void;
	readonly copyId: (commit: IVoltPrCommit) => void;
}

interface ICommitTemplate {
	readonly avatar: HTMLElement;
	readonly headline: HTMLElement;
	readonly checks: HTMLElement;
	readonly sha: HTMLElement;
	readonly time: HTMLElement;
	readonly actions: HTMLElement;
	readonly elementStore: DisposableStore;
}

class CommitRenderer implements IListRenderer<IVoltPrCommit, ICommitTemplate> {
	static readonly TEMPLATE_ID = 'voltPrCommit';
	readonly templateId = CommitRenderer.TEMPLATE_ID;

	constructor(private readonly options: IPrCommitListOptions) { }

	renderTemplate(container: HTMLElement): ICommitTemplate {
		const row = append(container, $('.volt-pr-commit-row'));
		return {
			avatar: append(row, $('span.volt-pr-commit-avatar')),
			headline: append(row, $('span.volt-pr-commit-headline')),
			checks: append(row, $('span.volt-pr-commit-checks')),
			sha: append(row, $('span.volt-pr-commit-sha')),
			time: append(row, $('span.volt-pr-commit-time')),
			actions: append(row, $('span.volt-pr-row-actions')),
			elementStore: new DisposableStore(),
		};
	}

	renderElement(commit: IVoltPrCommit, _index: number, template: ICommitTemplate): void {
		template.elementStore.clear();
		template.avatar.replaceChildren();
		// A login gets its avatar; a plain name (no account) keeps the letter.
		avatar(template.avatar, commit.author, /^[\w-]+$/.test(commit.author) ? `https://${this.options.host}/${commit.author}.png` : undefined, 16);
		template.headline.textContent = commit.headline;
		template.checks.replaceChildren();
		if (commit.checks !== 'none') {
			iconSpan(template.checks, commit.checks === 'pending' ? ThemeIcon.modify(Codicon.loading, 'spin') : checkIcon(commit.checks), `check-${commit.checks}`);
		}
		template.sha.textContent = commit.oid.slice(0, 7);
		template.time.textContent = ago(commit.at);
		template.time.title = commit.author;
		template.actions.replaceChildren();
		rowButton(template.actions, Codicon.diff, undefined, localize('voltPr.showCommit', "Show this commit's changes"), template.elementStore, () => this.options.showChanges(commit));
		rowButton(template.actions, Codicon.copy, undefined, localize('voltPr.copySha', "Copy commit id"), template.elementStore, () => this.options.copyId(commit));
	}

	disposeTemplate(template: ICommitTemplate): void {
		template.elementStore.dispose();
	}
}

/** The pull request's commits, one row each: author, headline, checks, short id and when. */
export function renderPrCommitList(instantiationService: IInstantiationService, parent: HTMLElement, commits: readonly IVoltPrCommit[], options: IPrCommitListOptions): IDisposable {
	return mountList(instantiationService, parent, 'volt-pr-commit-list', COMMIT_ROW_HEIGHT, commits, new CommitRenderer(options), {
		ariaLabel: localize('voltPr.commitsAria', "Commits"),
		getId: commit => commit.oid,
		getAriaLabel: commit => localize('voltPr.commitAria', "{0}, {1} by {2}, {3}", commit.headline, commit.oid.slice(0, 7), commit.author, ago(commit.at)),
		onOpen: options.open,
		maxRows: COMMIT_ROWS_VISIBLE,
	});
}

//#endregion

//#region Checks

export interface IPrCheckListOptions {
	/** Failing checks offer Fix (the chat's agent fixes it) while the pull request is open. */
	readonly canFix: boolean;
	readonly fix: (check: IVoltPrCheck) => void;
	/** Opening a row: the check's page on the host. */
	readonly open: (check: IVoltPrCheck) => void;
	readonly stateLabel: (state: IVoltPrCheck['state']) => string;
}

interface ICheckTemplate {
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly required: HTMLElement;
	readonly time: HTMLElement;
	readonly state: HTMLElement;
	readonly actions: HTMLElement;
	readonly elementStore: DisposableStore;
}

class CheckRenderer implements IListRenderer<IVoltPrCheck, ICheckTemplate> {
	static readonly TEMPLATE_ID = 'voltPrCheck';
	readonly templateId = CheckRenderer.TEMPLATE_ID;

	constructor(private readonly options: IPrCheckListOptions) { }

	renderTemplate(container: HTMLElement): ICheckTemplate {
		const row = append(container, $('.volt-pr-check-row'));
		const icon = append(row, $('span.volt-pr-check-icon'));
		const name = append(row, $('span.volt-pr-check-name'));
		const required = append(row, $('span.volt-pr-tag'));
		required.textContent = localize('voltPr.required', "required");
		append(row, $('.volt-pr-spacer'));
		return {
			icon,
			name,
			required,
			time: append(row, $('span.volt-pr-check-time')),
			state: append(row, $('span.volt-pr-check-state')),
			actions: append(row, $('span.volt-pr-row-actions')),
			elementStore: new DisposableStore(),
		};
	}

	renderElement(check: IVoltPrCheck, _index: number, template: ICheckTemplate): void {
		template.elementStore.clear();
		template.icon.replaceChildren();
		iconSpan(template.icon, check.state === 'pending' ? ThemeIcon.modify(Codicon.loading, 'spin') : checkIcon(check.state), `check-${check.state}`);
		template.name.textContent = check.workflow ? `${check.workflow} / ${check.name}` : check.name;
		template.name.title = check.summary ?? '';
		template.required.classList.toggle('hidden', !check.required);
		template.time.textContent = checkDuration(check) ?? '';
		template.state.className = `volt-pr-check-state check-${check.state}`;
		template.state.textContent = this.options.stateLabel(check.state);
		template.actions.replaceChildren();
		template.actions.classList.toggle('pinned', check.state === 'failure' && this.options.canFix);
		if (check.state === 'failure' && this.options.canFix) {
			rowButton(template.actions, Codicon.wrench, localize('voltPr.fix', "Fix"), localize('voltPr.fixTip', "Ask the chat's agent to fix {0}", check.name), template.elementStore, () => this.options.fix(check));
		}
		if (check.url) {
			rowButton(template.actions, Codicon.linkExternal, undefined, localize('voltPr.details', "Details"), template.elementStore, () => this.options.open(check));
		}
	}

	disposeTemplate(template: ICheckTemplate): void {
		template.elementStore.dispose();
	}
}

/** The latest commit's checks, failing first: state, name, how long it ran, and Fix or Details. */
export function renderPrCheckList(instantiationService: IInstantiationService, parent: HTMLElement, checks: readonly IVoltPrCheck[], options: IPrCheckListOptions): IDisposable {
	return mountList(instantiationService, parent, 'volt-pr-check-list', CHECK_ROW_HEIGHT, checks, new CheckRenderer(options), {
		ariaLabel: localize('voltPr.checksAria', "Checks"),
		getId: check => `${check.workflow ?? ''}/${check.name}`,
		getAriaLabel: check => `${check.workflow ? `${check.workflow} / ` : ''}${check.name}: ${options.stateLabel(check.state)}`,
		onOpen: check => check.url && options.open(check),
	});
}

//#endregion

//#region AI Summary

export interface IPrSummaryRow {
	readonly kind: 'file';
	readonly path: string;
	readonly change: string;
	readonly additions: number;
	readonly deletions: number;
	/** `idle`: not asked for yet; `loading`: the model is writing it; `done`: `summary` is what it wrote ('' when nothing). */
	readonly state: 'idle' | 'loading' | 'done';
	readonly summary: string;
	readonly attention?: PrSummaryAttention;
	readonly viewed?: boolean;
}

/** "Code 3", "Tests 2": a fold over the files of one kind. */
export interface IPrSummaryGroupRow {
	readonly kind: 'group';
	readonly id: string;
	readonly label: string;
	readonly count: number;
	readonly additions: number;
	readonly deletions: number;
	readonly collapsed: boolean;
}

export type PrSummaryItem = IPrSummaryRow | IPrSummaryGroupRow;

export interface IPrSummaryListOptions {
	/** Opening a row, or its View Code: the file's change in the Code tab. */
	readonly viewCode: (row: IPrSummaryRow) => void;
	/** Ask the Deep Dive chat about this file. */
	readonly ask: (row: IPrSummaryRow) => void;
	/** Opening a group's row folds or unfolds it. */
	readonly toggleGroup: (group: IPrSummaryGroupRow) => void;
}

interface ISummaryTemplate {
	readonly row: HTMLElement;
	readonly label: IResourceLabel;
	readonly attention: HTMLElement;
	readonly stats: HTMLElement;
	readonly actions: HTMLElement;
	readonly summary: HTMLElement;
	readonly elementStore: DisposableStore;
	readonly templateStore: DisposableStore;
}

class SummaryRenderer implements IListRenderer<IPrSummaryRow, ISummaryTemplate> {
	static readonly TEMPLATE_ID = 'voltPrSummary';
	readonly templateId = SummaryRenderer.TEMPLATE_ID;

	constructor(private readonly options: IPrSummaryListOptions, private readonly labels: ResourceLabels) { }

	renderTemplate(container: HTMLElement): ISummaryTemplate {
		const row = append(container, $('.volt-pr-summary-row'));
		const top = append(row, $('.volt-pr-summary-row-top'));
		const templateStore = new DisposableStore();
		const label = templateStore.add(this.labels.create(append(top, $('.volt-pr-summary-file')), { supportHighlights: false }));
		const attention = append(top, $('span.volt-pr-summary-attention'));
		append(top, $('.volt-pr-spacer'));
		return {
			row,
			label,
			attention,
			stats: append(top, $('span.volt-pr-code-stats')),
			actions: append(top, $('span.volt-pr-row-actions')),
			summary: append(row, $('.volt-pr-summary-text')),
			elementStore: new DisposableStore(),
			templateStore,
		};
	}

	renderElement(file: IPrSummaryRow, _index: number, template: ISummaryTemplate): void {
		template.elementStore.clear();
		const slash = file.path.lastIndexOf('/');
		template.label.setResource(
			{ resource: URI.file(`/${file.path}`), name: file.path.slice(slash + 1), description: slash > 0 ? file.path.slice(0, slash) : undefined },
			{ fileKind: FileKind.FILE, strikethrough: file.change === 'deleted', title: file.path },
		);
		template.row.classList.toggle('viewed', !!file.viewed);
		const attention = file.state === 'done' && file.summary ? file.attention : undefined;
		template.attention.className = `volt-pr-summary-attention${attention === 'high' ? ' high' : ''}`;
		template.attention.textContent = attention === 'high' ? localize('voltPr.ai.closeLook', "Needs a close look") : '';
		template.stats.replaceChildren();
		append(template.stats, $('span.add')).textContent = `+${file.additions}`;
		// allow-any-unicode-next-line
		append(template.stats, $('span.del')).textContent = `−${file.deletions}`;
		template.actions.replaceChildren();
		rowButton(template.actions, Codicon.telescope, localize('voltPr.ai.ask', "Ask"), localize('voltPr.ai.askTip', "Ask the Deep Dive chat about this file's change"), template.elementStore, () => this.options.ask(file));
		rowButton(template.actions, Codicon.code, localize('voltPr.ai.viewCode', "View Code"), localize('voltPr.ai.viewCodeTip', "Show this file's change in the Code tab"), template.elementStore, () => this.options.viewCode(file));
		template.summary.classList.toggle('loading', file.state === 'loading');
		template.summary.classList.toggle('none', file.state !== 'loading' && !file.summary);
		template.summary.textContent = file.state === 'loading' ? ''
			: file.summary ? file.summary
				: file.state === 'idle' ? localize('voltPr.ai.notYet', "Not summarized yet")
					: file.change === 'renamed' && !file.additions && !file.deletions ? localize('voltPr.ai.moved', "Moved, no other change") : localize('voltPr.ai.noLine', "No summary for this file");
		template.summary.title = file.summary;
	}

	disposeTemplate(template: ISummaryTemplate): void {
		template.elementStore.dispose();
		template.templateStore.dispose();
	}
}

interface ISummaryGroupTemplate {
	readonly chevron: HTMLElement;
	readonly label: HTMLElement;
	readonly count: HTMLElement;
	readonly stats: HTMLElement;
}

class SummaryGroupRenderer implements IListRenderer<IPrSummaryGroupRow, ISummaryGroupTemplate> {
	static readonly TEMPLATE_ID = 'voltPrSummaryGroup';
	readonly templateId = SummaryGroupRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): ISummaryGroupTemplate {
		const row = append(container, $('.volt-pr-summary-group'));
		const chevron = append(row, $('span.volt-pr-summary-group-chevron'));
		const label = append(row, $('span.volt-pr-summary-group-label'));
		const count = append(row, $('span.volt-pr-count'));
		append(row, $('.volt-pr-spacer'));
		return { chevron, label, count, stats: append(row, $('span.volt-pr-code-stats')) };
	}

	renderElement(group: IPrSummaryGroupRow, _index: number, template: ISummaryGroupTemplate): void {
		template.chevron.replaceChildren(renderIcon(group.collapsed ? Codicon.chevronRight : Codicon.chevronDown));
		template.label.textContent = group.label;
		template.count.textContent = String(group.count);
		template.stats.replaceChildren();
		append(template.stats, $('span.add')).textContent = `+${group.additions}`;
		// allow-any-unicode-next-line
		append(template.stats, $('span.del')).textContent = `−${group.deletions}`;
	}

	disposeTemplate(): void { }
}

/**
 * The AI Summary tab: one row per changed file, with what changed in it in one line, under a fold
 * per kind of file (code, tests, the rest) when there is more than one kind.
 */
export function renderPrSummaryList(instantiationService: IInstantiationService, parent: HTMLElement, items: readonly PrSummaryItem[], options: IPrSummaryListOptions): IDisposable {
	const store = new DisposableStore();
	const labels = store.add(instantiationService.createInstance(ResourceLabels, { onDidChangeVisibility: Event.None }));
	// `show-file-icons`: the rows draw the icon theme's icon for their file.
	const host = append(parent, $('.volt-pr-row-list.volt-pr-summary-list.show-file-icons'));
	const heightOf = (item: PrSummaryItem) => item.kind === 'group' ? SUMMARY_GROUP_HEIGHT : SUMMARY_ROW_HEIGHT;
	const height = items.reduce((sum, item) => sum + heightOf(item), 0);
	host.style.height = `${height}px`;
	const delegate: IListVirtualDelegate<PrSummaryItem> = {
		getHeight: heightOf,
		getTemplateId: item => item.kind === 'group' ? SummaryGroupRenderer.TEMPLATE_ID : SummaryRenderer.TEMPLATE_ID,
	};
	const list = store.add(instantiationService.createInstance(WorkbenchList<PrSummaryItem>, 'volt-pr-summary-list', host, delegate, [new SummaryRenderer(options, labels), new SummaryGroupRenderer()], {
		identityProvider: { getId: (item: PrSummaryItem) => item.kind === 'group' ? `group:${item.id}` : item.path },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		// At either end of the list a wheel over the rows scrolls the page.
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => localize('voltPr.ai.listAria', "Changed files, summarized"),
			getAriaLabel: (item: PrSummaryItem) => item.kind === 'group' ? `${item.label}, ${item.count}` : `${item.path}: ${item.summary}`,
		},
	}));
	list.layout(height);
	list.splice(0, 0, [...items]);
	store.add(list.onDidOpen(e => {
		if (e.element?.kind === 'group') {
			options.toggleGroup(e.element);
		} else if (e.element) {
			options.viewCode(e.element);
		}
	}));
	store.add(toDisposable(() => host.remove()));
	return store;
}

//#endregion

//#region Timeline

export type PrTimelineEvent =
	| { readonly at: number; readonly kind: 'commit'; readonly commit: IVoltPrCommit }
	| { readonly at: number; readonly kind: 'opened' }
	| { readonly at: number; readonly kind: 'merged' | 'closed' }
	| { readonly at: number; readonly kind: 'comment'; readonly comment: IVoltPrComment }
	| { readonly at: number; readonly kind: 'review'; readonly review: IVoltPrReview }
	| { readonly at: number; readonly kind: 'thread'; readonly thread: IVoltPrReviewThread };

interface ITimelineItem {
	readonly event: PrTimelineEvent;
	readonly first: boolean;
	readonly last: boolean;
}

export interface IPrTimelineListOptions {
	/** The code host, for commit authors' avatars. */
	readonly host: string;
	/** Who opened the pull request, and the branch it merges into. */
	readonly author: string;
	readonly baseRefName: string;
	readonly reviewVerb: (state: IVoltPrReview['state']) => string;
	/** Renders a comment's Markdown; what it registers goes in `store` (cleared when the row is reused). */
	readonly markdown: (parent: HTMLElement, text: string, store: DisposableStore) => void;
	/** Opening a commit's row: the commit in Source Control. */
	readonly openCommit: (commit: IVoltPrCommit) => void;
	readonly showChanges: (commit: IVoltPrCommit) => void;
	readonly copyId: (commit: IVoltPrCommit) => void;
	readonly revealThread: (thread: IVoltPrReviewThread) => void;
}

/** A row without a comment body: the event's line over who and when. */
const TIMELINE_ROW_HEIGHT = 52;

function timelineBody(event: PrTimelineEvent): string | undefined {
	switch (event.kind) {
		case 'comment': return event.comment.body;
		case 'review': return event.review.body.trim() ? event.review.body : undefined;
		case 'thread': return event.thread.comments[0]?.body;
		default: return undefined;
	}
}

function timelineId(event: PrTimelineEvent): string {
	switch (event.kind) {
		case 'commit': return `commit:${event.commit.oid}`;
		case 'comment': return `comment:${event.comment.id}`;
		case 'review': return `review:${event.review.id}`;
		case 'thread': return `thread:${event.thread.id}`;
		default: return event.kind;
	}
}

interface ITimelineTemplate {
	readonly row: HTMLElement;
	readonly marker: HTMLElement;
	readonly line: HTMLElement;
	readonly sub: HTMLElement;
	readonly body: HTMLElement;
	readonly elementStore: DisposableStore;
}

class TimelineRenderer implements IListRenderer<ITimelineItem, ITimelineTemplate> {
	static readonly TEMPLATE_ID = 'voltPrTimeline';
	readonly templateId = TimelineRenderer.TEMPLATE_ID;

	constructor(private readonly options: IPrTimelineListOptions) { }

	renderTemplate(container: HTMLElement): ITimelineTemplate {
		const row = append(container, $('.volt-pr-timeline-row'));
		const marker = append(append(row, $('.volt-pr-timeline-rail')), $('span.volt-pr-timeline-marker'));
		const content = append(row, $('.volt-pr-timeline-content'));
		return {
			row,
			marker,
			line: append(content, $('.volt-pr-timeline-line')),
			sub: append(content, $('.volt-pr-timeline-sub')),
			body: append(content, $('.volt-pr-markdown.volt-pr-timeline-body')),
			elementStore: new DisposableStore(),
		};
	}

	renderElement(item: ITimelineItem, _index: number, t: ITimelineTemplate): void {
		const { event } = item;
		const o = this.options;
		t.elementStore.clear();
		t.row.className = `volt-pr-timeline-row kind-${event.kind}`;
		t.row.classList.toggle('first', item.first);
		t.row.classList.toggle('last', item.last);
		t.marker.replaceChildren();
		t.line.replaceChildren();
		t.sub.replaceChildren();
		t.body.replaceChildren();
		const text = (parent: HTMLElement, tag: 'strong' | 'span', value: string) => append(parent, $(tag)).textContent = value;
		switch (event.kind) {
			case 'commit': {
				const commit = event.commit;
				// A login gets its avatar; a plain name (no account) keeps the letter.
				avatar(t.marker, commit.author, /^[\w-]+$/.test(commit.author) ? `https://${o.host}/${commit.author}.png` : undefined, 24);
				t.row.classList.add('clickable');
				text(t.line, 'strong', commit.headline);
				if (commit.checks !== 'none') {
					iconSpan(t.line, commit.checks === 'pending' ? ThemeIcon.modify(Codicon.loading, 'spin') : checkIcon(commit.checks), `check-${commit.checks}`);
				}
				append(t.line, $('.volt-pr-spacer'));
				const actions = append(t.line, $('span.volt-pr-row-actions'));
				rowButton(actions, Codicon.diff, undefined, localize('voltPr.showCommit', "Show this commit's changes"), t.elementStore, () => o.showChanges(commit));
				const sha = append(t.sub, $('button.volt-pr-sha')) as HTMLButtonElement;
				sha.type = 'button';
				sha.textContent = commit.oid.slice(0, 7);
				setAgentTooltip(sha, localize('voltPr.copySha', "Copy commit id"));
				t.elementStore.add(addDisposableListener(sha, 'mousedown', e => e.stopPropagation()));
				t.elementStore.add(addDisposableListener(sha, 'click', e => {
					EventHelper.stop(e, true);
					o.copyId(commit);
				}));
				text(t.sub, 'span', `${commit.author} · ${ago(event.at)}`);
				break;
			}
			case 'opened':
				iconSpan(t.marker, Codicon.gitPullRequest, 'state-open');
				text(t.line, 'strong', o.author);
				text(t.line, 'span', localize('voltPr.openedEvent', "Pull request opened"));
				text(t.sub, 'span', ago(event.at));
				break;
			case 'merged':
			case 'closed':
				iconSpan(t.marker, event.kind === 'merged' ? Codicon.gitMerge : Codicon.gitPullRequestClosed, `state-${event.kind}`);
				text(t.line, 'strong', event.kind === 'merged' ? localize('voltPr.mergedEvent', "Merged into {0}", o.baseRefName) : localize('voltPr.closedEvent', "Closed"));
				text(t.sub, 'span', ago(event.at));
				break;
			case 'comment':
				avatar(t.marker, event.comment.author.login, event.comment.author.avatarUrl, 24);
				text(t.line, 'strong', event.comment.author.login);
				text(t.line, 'span', localize('voltPr.commentedEvent', "commented"));
				text(t.sub, 'span', ago(event.at));
				break;
			case 'review':
				iconSpan(t.marker, event.review.state === 'approved' ? Codicon.passFilled : event.review.state === 'changesRequested' ? Codicon.diffModified : Codicon.eye, `review-${event.review.state}`);
				text(t.line, 'strong', event.review.author.login);
				text(t.line, 'span', o.reviewVerb(event.review.state));
				text(t.sub, 'span', ago(event.at));
				break;
			case 'thread': {
				const thread = event.thread;
				const first = thread.comments[0];
				iconSpan(t.marker, thread.resolved ? Codicon.passFilled : Codicon.commentUnresolved, thread.resolved ? 'thread-resolved' : 'thread-open');
				text(t.line, 'strong', first?.author.login ?? '');
				text(t.line, 'span', localize('voltPr.reviewedLine', "commented on"));
				const where = append(t.line, $('button.volt-pr-thread-file')) as HTMLButtonElement;
				where.type = 'button';
				where.textContent = `${thread.path}${thread.line ? `:${thread.line}` : ''}`;
				t.elementStore.add(addDisposableListener(where, 'mousedown', e => e.stopPropagation()));
				t.elementStore.add(addDisposableListener(where, 'click', e => {
					EventHelper.stop(e, true);
					o.revealThread(thread);
				}));
				text(t.sub, 'span', thread.comments.length > 1
					? localize('voltPr.threadReplies', "{0} · {1} replies", ago(event.at), thread.comments.length - 1)
					: ago(event.at));
				break;
			}
		}
		const body = timelineBody(event);
		t.body.classList.toggle('hidden', !body);
		if (body) {
			o.markdown(t.body, body, t.elementStore);
		}
	}

	disposeElement(_item: ITimelineItem, _index: number, t: ITimelineTemplate): void {
		t.elementStore.clear();
	}

	disposeTemplate(t: ITimelineTemplate): void {
		t.elementStore.dispose();
	}
}

/**
 * The Timeline tab: commits, reviews, comments and state changes as one VS Code list, edge to edge,
 * a rail joining the markers. Rows with a comment grow to fit it; the list is as tall as its rows
 * (the view scrolls, not the list), drawn at once from the pull request already loaded.
 */
export function renderPrTimelineList(instantiationService: IInstantiationService, parent: HTMLElement, events: readonly PrTimelineEvent[], options: IPrTimelineListOptions): IDisposable {
	const store = new DisposableStore();
	const host = append(parent, $('.volt-pr-row-list.volt-pr-timeline-list'));
	const items = events.map((event, index): ITimelineItem => ({ event, first: index === 0, last: index === events.length - 1 }));
	// A comment's first guess: a line or two of text in its box; the list measures it as it draws it.
	const estimate = (item: ITimelineItem) => timelineBody(item.event) ? TIMELINE_ROW_HEIGHT + 52 : TIMELINE_ROW_HEIGHT;
	const delegate: IListVirtualDelegate<ITimelineItem> = {
		getHeight: estimate,
		getTemplateId: () => TimelineRenderer.TEMPLATE_ID,
		hasDynamicHeight: item => !!timelineBody(item.event),
	};
	const list = store.add(instantiationService.createInstance(WorkbenchList<ITimelineItem>, 'volt-pr-timeline-list', host, delegate, [new TimelineRenderer(options)], {
		identityProvider: { getId: (item: ITimelineItem) => timelineId(item.event) },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		supportDynamicHeights: true,
		// At either end of the list a wheel over the rows scrolls the page.
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => localize('voltPr.timelineAria', "Timeline"),
			getAriaLabel: (item: ITimelineItem) => {
				const event = item.event;
				switch (event.kind) {
					case 'commit': return localize('voltPr.commitAria', "{0}, {1} by {2}, {3}", event.commit.headline, event.commit.oid.slice(0, 7), event.commit.author, ago(event.at));
					case 'opened': return `${options.author} ${localize('voltPr.openedEvent', "Pull request opened")}, ${ago(event.at)}`;
					case 'merged': return `${localize('voltPr.mergedEvent', "Merged into {0}", options.baseRefName)}, ${ago(event.at)}`;
					case 'closed': return `${localize('voltPr.closedEvent', "Closed")}, ${ago(event.at)}`;
					case 'comment': return `${event.comment.author.login} ${localize('voltPr.commentedEvent', "commented")}, ${ago(event.at)}: ${event.comment.body}`;
					case 'review': return `${event.review.author.login} ${options.reviewVerb(event.review.state)}, ${ago(event.at)}`;
					case 'thread': return `${event.thread.comments[0]?.author.login ?? ''} ${localize('voltPr.reviewedLine', "commented on")} ${event.thread.path}, ${ago(event.at)}`;
				}
			},
		},
	}));
	let height = items.reduce((sum, item) => sum + estimate(item), 0);
	let width = host.clientWidth;
	const layout = () => {
		host.style.height = `${height}px`;
		list.layout(height, width || undefined);
	};
	layout();
	list.splice(0, 0, items);
	// Measured rows change the list's height: the host follows, so every row stays in view of the page.
	store.add(list.onDidChangeContentHeight(contentHeight => {
		if (contentHeight !== height) {
			height = contentHeight;
			layout();
		}
	}));
	const resize = new (getWindow(host).ResizeObserver)(() => {
		if (host.clientWidth !== width) {
			width = host.clientWidth;
			layout();
		}
	});
	resize.observe(host);
	store.add(toDisposable(() => resize.disconnect()));
	store.add(list.onDidOpen(e => e.element?.event.kind === 'commit' && options.openCommit(e.element.event.commit)));
	store.add(toDisposable(() => host.remove()));
	return store;
}

//#endregion
