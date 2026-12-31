/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTranscript.css';
import { $, addDisposableListener, append, isHTMLButtonElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { extname } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { localize } from '../../../../../nls.js';
import { AgentBlock, IAgentActivityItem, IToolBlock } from '../blocks/agentBlocks.js';
import { formatContextTokens } from '../context/agentContextUsage.js';
import { createCompactIcon } from '../context/agentContextUsageView.js';
import { createStrokeIcon } from './agentModeIcons.js';
import { appendHighlightedShell, IBlockRenderContext, isDiagramBlock, isLiveCodeBlock, LiveMarkdown, lockAnimationPhase, mermaidOptions, newLiveCodeCard, renderMarkdownInto, StreamingMarkdownView, updateLiveCodeCard } from '../blocks/agentBlockRenderers.js';
import { MermaidDiagramView } from '../blocks/agentMermaid.js';
import { fenceChartSpec } from '../blocks/agentMarkdown.js';
import { adoptVisualFrames } from '../visuals/agentVisuals.js';
import type { IFreshTextPart } from './agentFreshText.js';
import { highlightCodeLines, LiveCodeCard, runnableShellCommand } from '../blocks/agentCodeBlock.js';
import { computeFileChangePreview, IFileChangePreviewLine } from '../../common/fileChangePreviewModel.js';
import { fileChangeSource, formatElapsed, ITodoChecklist } from './agentTimeline.js';
import { ITranscriptStep, splitWorkedRows, stepsGroupTitle, subagentStatus, TranscriptRow } from './agentTranscript.js';
import { ISubagentRowOptions, ISubagentView, renderCursorSubagentRow, renderSubagentGroup, SUBAGENT_GROUP_MIN, tickSubagentClocks } from './agentSubagents.js';
import type { AgentTooltip } from './agentTooltip.js';
import { hashString, reconcileChildren, TranscriptRowCache } from './agentTranscriptReuse.js';

/** What the transcript needs from the editor that owns it. */
export interface ITranscriptHost {
	readonly store: DisposableStore;
	readonly ctx: IBlockRenderContext;
	/** Stored open/closed state for a collapsible, or undefined when the user never toggled it. */
	isExpanded(id: string): boolean | undefined;
	setExpanded(id: string, expanded: boolean): void;
	openFile(path: string, startLine?: number, endLine?: number): void;
	/** Browser rows open their action detail, screenshot rows the image, read rows the file. */
	openStepItem(item: IAgentActivityItem): void;
	/** A media tool's picture as something an `<img>` can show (a stored one is read from disk); undefined when it is gone. */
	resolveStepImage?(item: IAgentActivityItem): Promise<string | undefined>;
	/** Opens the pictures of one media row in the image viewer, at `index`. */
	openStepImages?(items: readonly IAgentActivityItem[], index: number): void;
	/** Draws a shimmering status phrase (the tail "Reading store.js", "Planning next moves"). */
	renderStatus(parent: HTMLElement, key: string, text: string): void;
	renderBlock(parent: HTMLElement, block: AgentBlock): void;
	renderNotice(parent: HTMLElement, row: Extract<TranscriptRow, { kind: 'notice' }>): void;
	setSearchableText(el: HTMLElement, text: string): void;
	/** A steered message's text with its chips (a pasted image's thumbnail and name), as a sent message draws them. */
	renderSteerText?(el: HTMLElement, row: Extract<TranscriptRow, { kind: 'steer' }>): void;
	/** Hovering a search row lists the files it hit. */
	bindSearchHits?(el: HTMLElement, files: readonly string[]): void;
	/** A subagent row as the orchestrator knows it (live state, model, clock); undefined draws it from the tool call alone. */
	subagentView?(tool: IToolBlock, live: boolean): ISubagentView | undefined;
	/** Every agent one call started (a batch delegate_task, one brief on several models), when it started more than one. */
	subagentViews?(tool: IToolBlock, live: boolean): readonly ISubagentView[] | undefined;
	openSubagent?(view: ISubagentView): void;
	stopSubagent?(view: ISubagentView): void;
	resumeSubagent?(view: ISubagentView): void;
	readonly subagentTooltip?: AgentTooltip;
	/** The same host with every listener (and the block context's store) going to `store`: a cached row owns its listeners. */
	withStore?(store: DisposableStore): ITranscriptHost;
}

export interface ITranscriptRenderOptions {
	readonly streaming: boolean;
	/** Status phrase for the live tail line. */
	readonly status?: string;
	/** A finished turn's total time, for "Worked for 3m 3s". */
	readonly workedMs?: number;
	/** Whether "Worked for" starts open: right after a live run, as Cursor does. Reopened chats start closed. */
	readonly workedOpenByDefault?: boolean;
	/** Stable key prefix for status-line motion. */
	readonly statusKey: string;
	/** The agent's to-do list for this turn, drawn as a checklist above the live line (collapsed once done). */
	readonly todos?: ITodoChecklist;
	/** When the running turn started: the live line shows a ticking elapsed time. */
	readonly elapsedSince?: number;
	/** The reply's text stopped growing while the turn runs on: the live line shows under it again. */
	readonly textQuiet?: boolean;
	/**
	 * Rows of this reply drawn by the last pass. With it, `parent` may still hold the last pass's
	 * nodes: unchanged rows stay where they are (no move, no restyle), changed ones are drawn again,
	 * and nodes no longer wanted go to `stale` (or are removed) once the new ones are in.
	 */
	readonly reuse?: TranscriptRowCache;
	/** Collects nodes to remove after the caller has adopted live pages out of them. */
	readonly stale?: Node[];
}

/** Class of the live elapsed label; the editor's one-second clock refreshes every element with it. */
export const ELAPSED_CLASS = 'volt-tr-elapsed';

/** Renders the rows; returns the reply elements so the caller can fade new text in. */
export function renderTranscript(parent: HTMLElement, rows: readonly TranscriptRow[], host: ITranscriptHost, options: ITranscriptRenderOptions): HTMLElement[] {
	const replies: HTMLElement[] = [];
	if (!options.reuse) {
		renderRows(parent, rows, host, options, replies, { keys: new Map(), kept: new Map() });
		return replies;
	}
	// New nodes are drawn off-document; kept ones are marked by placeholders and never leave `parent`.
	const scratch = parent.ownerDocument.createElement('div');
	const pass: IRowPass = { keys: new Map(), kept: new Map() };
	try {
		renderRows(scratch, rows, host, options, replies, pass);
	} finally {
		options.reuse.sweep();
	}
	const desired: Node[] = [];
	for (const node of Array.from(scratch.childNodes)) {
		const kept = pass.kept.get(node);
		desired.push(...(kept ?? [node]));
	}
	const stale = reconcileChildren(parent, desired);
	if (options.stale) {
		options.stale.push(...stale);
	} else {
		for (const node of stale) {
			node.parentNode?.removeChild(node);
		}
	}
	return replies;
}

interface IRowPass {
	/** How often each row key came up in this pass, so repeats get keys of their own. */
	readonly keys: Map<string, number>;
	/** Placeholder in the scratch parent -> the kept nodes it stands for. */
	readonly kept: Map<Node, readonly Node[]>;
}

/** Marks where kept nodes go: they stay in the document while the rest of the pass is drawn. */
function keep(parent: HTMLElement, nodes: readonly Node[], pass: IRowPass): void {
	const marker = parent.ownerDocument.createComment('');
	parent.appendChild(marker);
	pass.kept.set(marker, nodes);
}

function renderRows(parent: HTMLElement, rows: readonly TranscriptRow[], host: ITranscriptHost, options: ITranscriptRenderOptions, replies: HTMLElement[], pass: IRowPass): HTMLElement[] {
	if (!options.streaming && options.workedMs !== undefined) {
		const { work, answer } = splitWorkedRows(rows);
		if (work.length) {
			const open = host.isExpanded('worked') ?? !!options.workedOpenByDefault;
			renderWorkedHeader(parent, options.workedMs, open, host);
			if (open) {
				for (const row of work) {
					renderRowReusing(parent, row, host, options, replies, pass);
				}
			}
			for (const row of answer) {
				renderRowReusing(parent, row, host, options, replies, pass);
			}
			if (options.todos) {
				renderTodoChecklist(parent, options.todos, false, host);
			}
			return replies;
		}
	}
	for (const row of rows) {
		renderRowReusing(parent, row, host, options, replies, pass);
	}
	if (options.todos) {
		renderTodoChecklist(parent, options.todos, options.streaming, host);
	}
	const phrase = liveTailPhrase(rows, options);
	if (phrase !== undefined) {
		renderTail(parent, phrase, host, options);
	}
	if (options.streaming) {
		lockRowAnimations([...parent.childNodes]);
	}
	return replies;
}

/** The live line's phrase, or undefined when the reply's last row already shows what runs. */
function liveTailPhrase(rows: readonly TranscriptRow[], options: ITranscriptRenderOptions): string | undefined {
	if (!options.streaming) {
		return undefined;
	}
	const last = rows.at(-1);
	// A running compaction shows its own progress; once it is done the agent goes on thinking.
	if (!last || last.kind === 'steps' || last.kind === 'media' || last.kind === 'thought' || last.kind === 'subagent' || last.kind === 'subagents' || last.kind === 'steer'
		|| (last.kind === 'compaction' && last.compaction.status !== 'running')
		|| (last.kind === 'block' && last.block.type === 'visual' && !last.block.ref)) {
		return tailPhrase(rows, options.status);
	}
	// Streaming text is its own progress; text that went quiet (the turn still running) is not.
	if (options.textQuiet && !(last.kind === 'compaction' && last.compaction.status === 'running')) {
		return tailPhrase(rows, options.status);
	}
	return undefined;
}

function renderTail(parent: HTMLElement, phrase: string, host: ITranscriptHost, options: ITranscriptRenderOptions): void {
	const tail = append(parent, $('.volt-tr-tail'));
	host.renderStatus(tail, `${options.statusKey}:tail`, phrase);
	if (options.elapsedSince !== undefined) {
		appendElapsed(tail, options.elapsedSince);
	}
}

/** Live transcript shimmers (agentTranscript.css, agentSubagents.css) and how long one sweep takes. */
const ROW_SHIMMERS: readonly (readonly [selector: string, durationMs: number])[] = [
	['.volt-tr-action.shimmer, .volt-tr-subagent-status.shimmer, .volt-tr-subagent-title.shimmer, .volt-tr-compaction-label.shimmer, .volt-tr-todo-label.shimmer', 1600],
	['.volt-subagent-detail.shimmer', 2200],
	['.volt-tr-subagent.live .volt-tr-subagent-icon .codicon, .volt-tr-todos.live .volt-tr-todo.current .volt-tr-todo-mark .codicon', 1500],
];

/** Shimmers and spinners in rows drawn anew start in phase with the page clock: a redrawn row does not restart them. */
function lockRowAnimations(nodes: readonly ChildNode[]): void {
	for (const node of nodes) {
		if (!isHTMLElement(node)) {
			continue;
		}
		for (const [selector, durationMs] of ROW_SHIMMERS) {
			if (node.matches(selector)) {
				lockAnimationPhase(node, durationMs);
			}
			for (const el of node.querySelectorAll<HTMLElement>(selector)) {
				lockAnimationPhase(el, durationMs);
			}
		}
	}
}

/** What a live reply draws, in order, each under a key that stays the same from frame to frame. */
type LiveItem =
	| { readonly key: string; readonly kind: 'row'; readonly row: TranscriptRow }
	| { readonly key: string; readonly kind: 'todos'; readonly todos: ITodoChecklist }
	| { readonly key: string; readonly kind: 'tail'; readonly phrase: string };

/** One drawn item of a live reply: its nodes, its listeners, and what it was drawn from. */
interface ILiveRow {
	readonly signature: string;
	readonly nodes: readonly ChildNode[];
	readonly store: DisposableStore;
	/** A reply row, drawn block by block. */
	readonly markdown?: LiveMarkdown;
	/** A code fence still streaming, grown in place. */
	readonly code?: LiveCodeCard;
}

/**
 * A streaming reply's transcript, kept mounted from frame to frame. Rows are keyed by their ids
 * (`md-0-md-1`, `steps-2`, `thought-3`, a card's block id) and redrawn only when what they show
 * changed, so a streamed frame touches the rows that grew (the open markdown block, a running
 * card, the live line); every other row keeps its DOM, listeners, selection, hover and running
 * animations. Rows that went away are disposed with their listeners.
 */
export class LiveTranscript extends Disposable {

	private readonly rows = new Map<string, ILiveRow>();
	/** Given to the host that answers the signature questions; nothing is drawn with it. */
	private readonly probeStore = this._register(new DisposableStore());

	constructor(private readonly parent: HTMLElement) {
		super();
		this._register(toDisposable(() => {
			for (const row of this.rows.values()) {
				row.store.dispose();
			}
			this.rows.clear();
		}));
	}

	get isDisposed(): boolean {
		return this._store.isDisposed;
	}

	/**
	 * Brings the drawn rows up to `rows` (the reply as {@link renderTranscript} would draw it while it
	 * streams). `hostFor` makes a host whose listeners go to the given store, one per row. Returns
	 * the reply's text in reading order for the fresh-text fade, with the elements drawn this frame.
	 */
	render(rows: readonly TranscriptRow[], hostFor: (store: DisposableStore) => ITranscriptHost, options: ITranscriptRenderOptions): IFreshTextPart[] {
		const probe = hostFor(this.probeStore);
		const items = liveItems(rows, options);
		const seen = new Set<string>();
		const drawn: ChildNode[] = [];
		let previous: ChildNode | null = null;
		for (const item of items) {
			seen.add(item.key);
			let entry = this.rows.get(item.key);
			const markdown = item.kind === 'row' && item.row.kind === 'markdown' ? item.row.content : undefined;
			const code = item.kind === 'row' && item.row.kind === 'block' && isLiveCodeBlock(item.row.block, probe.ctx) ? item.row.block : undefined;
			if (markdown !== undefined && entry?.markdown) {
				entry.markdown.update(markdown, probe.ctx);
			} else if (code && entry?.code) {
				updateLiveCodeCard(entry.code, code, probe.ctx);
			} else {
				const signature = markdown !== undefined || code ? '' : itemSignature(item, probe, options);
				if (!entry || entry.signature !== signature) {
					const next = this.draw(item, signature, hostFor, probe, options);
					if (entry) {
						// The new nodes go in before the old ones leave, so a live page can move across without reloading.
						const anchor = entry.nodes.find(node => node.parentNode === this.parent);
						if (anchor) {
							for (const node of next.nodes) {
								this.parent.insertBefore(node, anchor);
							}
							this.adopt(next.nodes);
						}
						this.discard(entry);
					}
					this.rows.set(item.key, next);
					drawn.push(...next.nodes);
					entry = next;
				}
			}
			// In order: each row's nodes right after the previous row's.
			let cursor: ChildNode | null = previous ? previous.nextSibling : this.parent.firstChild;
			for (const node of entry.nodes) {
				if (node === cursor) {
					cursor = cursor.nextSibling;
				} else {
					this.parent.insertBefore(node, cursor);
				}
				previous = node;
			}
		}
		for (const [key, entry] of this.rows) {
			if (!seen.has(key)) {
				this.discard(entry);
				this.rows.delete(key);
			}
		}
		this.adopt(drawn);
		lockRowAnimations(drawn);
		const parts: IFreshTextPart[] = [];
		for (const item of items) {
			const markdown = this.rows.get(item.key)?.markdown;
			if (markdown) {
				parts.push(...markdown.parts());
			}
		}
		return parts;
	}

	private draw(item: LiveItem, signature: string, hostFor: (store: DisposableStore) => ITranscriptHost, probe: ITranscriptHost, options: ITranscriptRenderOptions): ILiveRow {
		const store = new DisposableStore();
		if (item.kind === 'row' && item.row.kind === 'markdown') {
			const markdown = store.add(new LiveMarkdown(probe.ctx));
			const reply = $('.volt-agent-reply');
			reply.appendChild(markdown.element);
			markdown.update(item.row.content, probe.ctx);
			return { signature, nodes: [reply], store, markdown };
		}
		if (item.kind === 'row' && item.row.kind === 'block' && isLiveCodeBlock(item.row.block, probe.ctx)) {
			const code = store.add(newLiveCodeCard(probe.ctx, store));
			updateLiveCodeCard(code, item.row.block, probe.ctx);
			return { signature, nodes: [code.element], store, code };
		}
		const host = hostFor(store);
		const holder = $('div');
		switch (item.kind) {
			case 'row':
				renderRow(holder, item.row, host, options, []);
				break;
			case 'todos':
				renderTodoChecklist(holder, item.todos, options.streaming, host);
				break;
			case 'tail':
				renderTail(holder, item.phrase, host, options);
				break;
		}
		return { signature, nodes: [...holder.childNodes], store };
	}

	/** Live pages under rows drawn anew move into them; only once the reply is in the document. */
	private adopt(nodes: readonly ChildNode[]): void {
		if (!this.parent.isConnected) {
			return;
		}
		for (const node of nodes) {
			if (isHTMLElement(node) && node.isConnected) {
				adoptVisualFrames(node);
			}
		}
	}

	private discard(entry: ILiveRow): void {
		for (const node of entry.nodes) {
			if (node.parentNode === this.parent) {
				node.remove();
			}
		}
		entry.store.dispose();
	}
}

function liveItems(rows: readonly TranscriptRow[], options: ITranscriptRenderOptions): LiveItem[] {
	const items: LiveItem[] = [];
	const used = new Set<string>();
	const unique = (key: string) => {
		let candidate = key;
		for (let n = 1; used.has(candidate); n++) {
			candidate = `${key}#${n}`;
		}
		used.add(candidate);
		return candidate;
	};
	for (const row of rows) {
		items.push({ key: unique(row.kind === 'block' ? `block:${row.block.id}` : `${row.kind}:${row.id}`), kind: 'row', row });
	}
	if (options.todos) {
		items.push({ key: 'todos', kind: 'todos', todos: options.todos });
	}
	const phrase = liveTailPhrase(rows, options);
	if (phrase !== undefined) {
		items.push({ key: 'tail', kind: 'tail', phrase });
	}
	return items;
}

/** Everything an item's drawing depends on, cheaply: a row is redrawn when this changes. */
function itemSignature(item: LiveItem, host: ITranscriptHost, options: ITranscriptRenderOptions): string {
	switch (item.kind) {
		case 'tail':
			return `${item.phrase}|${options.elapsedSince ?? ''}`;
		case 'todos':
			return `${host.isExpanded('todos')}|${options.streaming}|${shapeOf(item.todos, 3)}`;
		case 'row':
			return rowSignature(item.row, host);
	}
}

function rowSignature(row: TranscriptRow, host: ITranscriptHost): string {
	switch (row.kind) {
		case 'markdown':
			return row.content;
		case 'steps': {
			let signature = `${row.display}|${row.live}|${host.isExpanded(row.id)}`;
			for (const step of row.steps) {
				signature += `|${host.isExpanded(`${row.id}:${step.id}`)}:${shapeOf(step)}`;
			}
			return signature;
		}
		case 'thought':
			// A live thought shows only "Thinking": its growing text does not redraw it.
			return row.live ? 'live' : `${host.isExpanded(row.id)}|${shapeOf(row.step)}`;
		case 'subagent':
			return `${row.live}|${host.isExpanded(`sub:${row.id}`)}|${host.isExpanded(`subs:${row.id}`)}|${shapeOf(host.subagentViews?.(row.tool, row.live) ?? host.subagentView?.(row.tool, row.live))}|${shapeOf(row.tool)}`;
		case 'subagents':
			return `${host.isExpanded(`subs:${row.id}`)}|${row.items.map(entry => `${entry.live}|${shapeOf(host.subagentViews?.(entry.tool, entry.live) ?? host.subagentView?.(entry.tool, entry.live))}|${shapeOf(entry.tool)}`).join(';')}`;
		case 'notice':
			return `${host.isExpanded(`dismiss:${row.id}`)}|${shapeOf(row)}`;
		case 'steer':
			return steerSignature(row, host);
		case 'media':
			return mediaSignature(row);
		case 'compaction':
			return `${host.isExpanded(row.id)}|${shapeOf(row.compaction)}`;
		case 'block': {
			const block = row.block;
			// A diagram or chart fence still streaming in shows a loader until it closes: more source
			// does not redraw it (the loader would restart every frame).
			const loading = block.status === 'streaming' && (
				(block.type === 'mermaid' && isPendingChart(fenceChartSpec('mermaid', block.source, true)))
				|| (block.type === 'code' && fenceChartSpec(block.language, block.code, true) === 'pending'));
			return `${host.ctx.blockState[block.id]?.expanded}|${host.ctx.streaming}|${loading ? `${block.type}:${block.id}:loading` : shapeOf(block)}`;
		}
	}
}

/** A fence that draws a loader for now: not a chart (a mermaid diagram), or a chart whose JSON is not whole yet. */
function isPendingChart(spec: ReturnType<typeof fenceChartSpec>): boolean {
	return spec === undefined || spec === 'pending';
}

/**
 * A fingerprint of a row's data, without copying it: primitives as they are, long strings by
 * length and tail (a file's text, a command's output), objects to `depth` levels, long lists by
 * length and their last entry.
 */
function shapeOf(value: unknown, depth = 2): string {
	if (value === undefined || value === null) {
		return '-';
	}
	if (typeof value === 'string') {
		return value.length > 64 ? `${value.length}~${value.slice(-24)}` : value;
	}
	if (typeof value !== 'object') {
		return String(value);
	}
	if (Array.isArray(value)) {
		if (depth <= 0 || value.length > 32) {
			return `[${value.length}:${depth > 0 ? shapeOf(value.at(-1), depth - 1) : ''}]`;
		}
		return `[${value.map(entry => shapeOf(entry, depth - 1)).join(',')}]`;
	}
	if (depth <= 0) {
		return '{}';
	}
	let out = '{';
	for (const [key, field] of Object.entries(value)) {
		out += `${key}:${shapeOf(field, depth - 1)};`;
	}
	return `${out}}`;
}

/** "· 42s" after the live phrase; refreshed every second by the editor's clock. */
function appendElapsed(parent: HTMLElement, since: number): void {
	const elapsed = append(parent, $(`span.${ELAPSED_CLASS}`));
	elapsed.dataset.startedAt = String(since);
	elapsed.textContent = formatElapsed(Date.now() - since);
	elapsed.setAttribute('aria-label', localize('voltAgent.elapsedAria', "Running for {0}", elapsed.textContent));
}

/** Updates the live "elapsed" counters under `root`; how many there are (each one wants the clock every second). */
export function tickElapsed(root: HTMLElement, now = Date.now()): number {
	// A live collection: cached between ticks while the nodes under `root` stay the same, where a
	// query walked a long chat's whole tree every second.
	let live = 0;
	for (const el of root.getElementsByClassName(ELAPSED_CLASS)) {
		const started = Number((el as HTMLElement).dataset?.startedAt);
		if (Number.isFinite(started)) {
			live++;
			const text = formatElapsed(now - started);
			if (el.textContent !== text) {
				el.textContent = text;
			}
		}
	}
	return live;
}

/**
 * The agent's to-dos for the turn: open while it runs (the current one shimmers), folded to
 * Cursor's "3 of 3 To-dos Completed" afterwards.
 */
function renderTodoChecklist(parent: HTMLElement, todos: ITodoChecklist, live: boolean, host: ITranscriptHost): void {
	const open = host.isExpanded('todos') ?? live;
	const group = append(parent, $('.volt-tr-group.volt-tr-todos'));
	group.classList.toggle('live', live);
	const header = collapsibleHeader(group, open, true);
	const icon = append(header, $('span.volt-tr-todos-icon'));
	icon.appendChild(renderIcon(todos.done === todos.total ? Codicon.passFilled : Codicon.checklist));
	appendAction(header, todos.title, host);
	if (!open && live && todos.current) {
		appendDetail(header, todos.current, host);
	}
	appendChevron(header);
	host.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded('todos', !open);
	}));
	if (!open) {
		return;
	}
	const list = append(group, $('ul.volt-tr-todo-list'));
	for (const item of todos.items) {
		const row = append(list, $(`li.volt-tr-todo.${item.state}`));
		const mark = append(row, $('span.volt-tr-todo-mark'));
		mark.appendChild(renderIcon(item.state === 'done' ? Codicon.passFilled : item.state === 'current' && live ? Codicon.loading : Codicon.circleLarge));
		const label = append(row, $('span.volt-tr-todo-label'));
		if (item.state === 'current' && live) {
			label.classList.add('shimmer');
		}
		host.setSearchableText(label, item.label);
	}
}

/** Where a steer row keeps whether the user opened it past its first lines. */
const steerExpandedId = (row: Extract<TranscriptRow, { kind: 'steer' }>) => `steer:${row.id}`;

/**
 * A message the user steered the running agent with, drawn as a sent message where the agent picked
 * it up. Like a sent prompt, a long one shows its first two lines with Read more, which opens it
 * (up to 240px, then it scrolls).
 */
function renderSteerRow(parent: HTMLElement, row: Extract<TranscriptRow, { kind: 'steer' }>, host: ITranscriptHost): void {
	const el = append(parent, $('.volt-tr-steer'));
	const clip = append(el, $('.volt-tr-steer-clip'));
	const text = append(clip, $('span.volt-tr-steer-text'));
	if (host.renderSteerText) {
		host.renderSteerText(text, row);
	} else {
		host.setSearchableText(text, row.text);
	}
	if (host.isExpanded(steerExpandedId(row))) {
		el.classList.add('expanded');
		return;
	}
	// The sent prompt's guess (agentEditor.renderUserTurn); the draw below drops it when it fits after all.
	if (row.text.split('\n').length <= 2 && row.text.length <= 160) {
		return;
	}
	el.classList.add('clamped');
	const readMore = append(clip, $('button.volt-agent-user-read-more')) as HTMLButtonElement;
	readMore.type = 'button';
	readMore.appendChild(createStrokeIcon('read-more', ['M4 6h16', 'M4 10h16', 'M4 14h16', 'M4 18h10']));
	append(readMore, $('span')).textContent = localize('voltAgent.readMore', "Read more");
	host.store.add(addDisposableListener(el, 'click', e => {
		// Selecting words in it is not asking for the rest.
		if (!el.classList.contains('clamped') || !el.ownerDocument.getSelection()?.isCollapsed) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded(steerExpandedId(row), true);
	}));
	// The line clamp hides what does not fit: a prompt that fits in two lines needs no Read more.
	const win = el.ownerDocument.defaultView;
	const frame = win?.requestAnimationFrame(() => {
		if (text.isConnected && text.clientHeight && text.scrollHeight <= text.clientHeight + 1) {
			el.classList.remove('clamped');
			readMore.remove();
		}
	});
	if (frame !== undefined) {
		host.store.add(toDisposable(() => win?.cancelAnimationFrame(frame)));
	}
}

/** What a steer row draws: its text, its chips (never their bytes, which only change with the chip) and whether it is open. */
function steerSignature(row: Extract<TranscriptRow, { kind: 'steer' }>, host: ITranscriptHost): string {
	const chips = row.mentions?.map(mention => `${mention.kind}:${mention.label}:${mention.image?.id ?? ''}:${mention.image?.bytes ? 1 : 0}`).join('|') ?? '';
	return `${row.text}\u0000${chips}\u0000${host.isExpanded(steerExpandedId(row)) ? 1 : 0}`;
}

/**
 * A divider across the transcript where the agent compacted the chat: "Compacting context · 12s"
 * shimmering while it summarizes, then "Context compacted from 51.8K tokens", which opens the summary
 * the conversation goes on from (when the agent shared it).
 */
function renderCompactionRow(parent: HTMLElement, row: Extract<TranscriptRow, { kind: 'compaction' }>, host: ITranscriptHost): void {
	const { compaction } = row;
	const auto = compaction.trigger === 'auto';
	const summary = compaction.status === 'completed' ? compaction.summary?.trim() : undefined;
	const open = !!summary && (host.isExpanded(row.id) ?? false);
	const el = append(parent, $(`.volt-tr-compaction.${compaction.status}`));
	el.classList.toggle('open', open);
	const line = append(el, $('.volt-tr-compaction-line'));
	const pill = append(line, $(summary ? 'button.volt-tr-compaction-pill' : 'span.volt-tr-compaction-pill'));
	if (isHTMLButtonElement(pill)) {
		pill.type = 'button';
		pill.setAttribute('aria-expanded', String(open));
	}
	const icon = append(pill, $('span.volt-tr-compaction-icon'));
	icon.appendChild(compaction.status === 'failed' ? renderIcon(Codicon.warning) : createCompactIcon(icon.ownerDocument));
	const label = append(pill, $('span.volt-tr-compaction-label'));
	let detail: string | undefined;
	switch (compaction.status) {
		case 'running':
			host.setSearchableText(label, auto ? localize('voltAgent.compaction.autoRunning', "Auto-compacting context") : localize('voltAgent.compaction.running', "Compacting context"));
			label.classList.add('shimmer');
			detail = compaction.preTokens ? localize('voltAgent.compaction.size', "{0} tokens", formatContextTokens(compaction.preTokens)) : undefined;
			break;
		case 'completed':
			host.setSearchableText(label, auto ? localize('voltAgent.compaction.autoDone', "Context auto-compacted") : localize('voltAgent.compaction.done', "Context compacted"));
			// "162K → 21K tokens": what the conversation took before, and what it continues from.
			detail = compaction.preTokens && compaction.postTokens
				? localize('voltAgent.compaction.drop', "{0} → {1} tokens", formatContextTokens(compaction.preTokens), formatContextTokens(compaction.postTokens))
				: compaction.preTokens ? localize('voltAgent.compaction.from', "from {0} tokens", formatContextTokens(compaction.preTokens)) : undefined;
			break;
		case 'failed':
			host.setSearchableText(label, localize('voltAgent.compaction.failed', "Couldn't compact context"));
			detail = compaction.error;
			break;
		case 'cancelled':
			host.setSearchableText(label, localize('voltAgent.compaction.cancelled', "Compaction stopped"));
			break;
	}
	if (detail) {
		host.setSearchableText(append(pill, $('span.volt-tr-compaction-detail')), detail);
	}
	if (compaction.status === 'running' && compaction.startedAt !== undefined) {
		appendElapsed(pill, compaction.startedAt);
	}
	if (!summary) {
		return;
	}
	appendChevron(pill);
	host.store.add(addDisposableListener(pill, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded(row.id, !open);
	}));
	if (open) {
		const body = append(el, $('.volt-tr-compaction-summary.volt-tr-thinking.volt-agent-thinking-text'));
		renderMarkdownInto(body, summary, host.ctx);
	}
}

/**
 * What a row's DOM depends on, or undefined for rows that are always drawn again: live ones
 * (shimmer, clocks), subagents (orchestrator state), notices (editor listeners) and visuals
 * (moved by their own parking).
 */
function cachedRowSignature(row: TranscriptRow, host: ITranscriptHost, options: ITranscriptRenderOptions): string | undefined {
	switch (row.kind) {
		case 'markdown':
		case 'subagent':
		case 'subagents':
		case 'notice':
			return undefined;
		case 'steps':
		case 'thought':
			return row.live ? undefined : hashString(JSON.stringify([row, host.isExpanded(row.id) ?? null]));
		case 'compaction':
			return row.compaction.status === 'running' ? undefined : hashString(JSON.stringify([row, host.isExpanded(row.id) ?? null]));
		case 'steer':
			return hashString(steerSignature(row, host));
		case 'media':
			return hashString(mediaSignature(row));
		case 'block': {
			const block = row.block;
			if (block.type === 'visual' || isDiagramBlock(block)) {
				return undefined;
			}
			// Shell code gets its Run button and terminals drop their shimmer once the reply is done.
			const dependsOnStreaming = block.type === 'terminal' || (block.type === 'code' && runnableShellCommand(block.language, block.code) !== undefined);
			return hashString(JSON.stringify([block, host.ctx.blockState[block.id] ?? null, dependsOnStreaming && options.streaming]));
		}
	}
}

/** Draws a row, or moves in the nodes the last pass drew for it when nothing it depends on changed. */
function renderRowReusing(parent: HTMLElement, row: TranscriptRow, host: ITranscriptHost, options: ITranscriptRenderOptions, replies: HTMLElement[], pass: IRowPass): void {
	const cache = options.reuse;
	const signature = cache && host.withStore ? cachedRowSignature(row, host, options) : undefined;
	if (!cache || !host.withStore || signature === undefined) {
		renderRow(parent, row, host, options, replies, pass);
		return;
	}
	const base = `${row.kind}:${row.kind === 'block' ? row.block.id : row.id}`;
	const seen = pass.keys.get(base) ?? 0;
	pass.keys.set(base, seen + 1);
	const key = seen ? `${base}#${seen}` : base;
	const hit = cache.take(key, signature);
	if (hit) {
		keep(parent, hit.nodes, pass);
		replies.push(...hit.replies);
		return;
	}
	const store = new DisposableStore();
	const last = parent.lastChild;
	const rowReplies: HTMLElement[] = [];
	renderRow(parent, row, host.withStore(store), options, rowReplies, pass);
	const nodes: Node[] = [];
	for (let node = last ? last.nextSibling : parent.firstChild; node; node = node.nextSibling) {
		nodes.push(node);
	}
	cache.put(key, signature, nodes, rowReplies, store);
	replies.push(...rowReplies);
}

/** `pass` is the reuse pass of {@link renderTranscript}; without one (a LiveTranscript row) nothing is kept. */
function renderRow(parent: HTMLElement, row: TranscriptRow, host: ITranscriptHost, options: ITranscriptRenderOptions, replies: HTMLElement[], pass?: IRowPass): void {
	switch (row.kind) {
		case 'markdown': {
			if (options.reuse && pass) {
				// The streaming answer: one view per row that redraws only the pieces that changed.
				const view = options.reuse.view(`md:${row.id}`, () => new StreamingMarkdownView());
				keep(parent, [view.element], pass);
				view.update(row.content, host.ctx);
				replies.push(view.element);
				return;
			}
			const reply = append(parent, $('.volt-agent-reply'));
			renderMarkdownInto(reply, row.content, host.ctx);
			replies.push(reply);
			return;
		}
		case 'steps':
			renderStepsGroup(parent, row, host);
			return;
		case 'media':
			renderMediaRow(parent, row, host);
			return;
		case 'thought':
			renderThoughtRow(parent, row.id, row.step, row.live, host);
			return;
		case 'subagent': {
			const many = host.subagentViews?.(row.tool, row.live);
			if (many?.length) {
				renderSubagentList(parent, many, `subs:${row.id}`, host);
				return;
			}
			const view = host.subagentView?.(row.tool, row.live);
			if (view) {
				renderCursorSubagentRow(parent, view, subagentOptions(host));
			} else {
				renderSubagentRow(parent, row.id, row.tool, row.live, host);
			}
			return;
		}
		case 'subagents': {
			// Cursor lists parallel subagents one under another, each with its own line.
			const views = row.items.flatMap(item => host.subagentViews?.(item.tool, item.live) ?? [host.subagentView?.(item.tool, item.live) ?? fallbackSubagentView(item.tool, item.live)]);
			renderSubagentList(parent, views, `subs:${row.id}`, host);
			return;
		}
		case 'notice':
			host.renderNotice(parent, row);
			return;
		case 'steer':
			renderSteerRow(parent, row, host);
			return;
		case 'compaction':
			renderCompactionRow(parent, row, host);
			return;
		case 'block':
			if (options.reuse && pass && isDiagramBlock(row.block)) {
				// A diagram: one view per block that eases between drawings while its fence streams.
				const view = options.reuse.view(`mermaid:${row.block.id}`, () => new MermaidDiagramView());
				keep(parent, [view.element], pass);
				view.update(row.block.source, row.block.status === 'streaming', mermaidOptions(host.ctx));
				return;
			}
			host.renderBlock(parent, row.block);
			return;
	}
}

/** "Worked for 3m 3s" with a chevron: the fold over everything before the final answer. */
function renderWorkedHeader(parent: HTMLElement, ms: number, open: boolean, host: ITranscriptHost): void {
	const group = append(parent, $('.volt-tr-group.worked'));
	const header = collapsibleHeader(group, open, true);
	appendAction(header, localize('voltAgent.worked', "Worked"), host);
	appendDetail(header, localize('voltAgent.workedFor', "for {0}", formatWorkedTime(ms)), host).classList.add('tertiary');
	appendChevron(header);
	host.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded('worked', !open);
	}));
}

export function formatWorkedTime(ms: number): string {
	const total = Math.max(1, Math.round(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	if (h) {
		return `${h}h ${m}m`;
	}
	if (m) {
		return `${m}m ${s}s`;
	}
	return `${s}s`;
}

function renderStepsGroup(parent: HTMLElement, row: Extract<TranscriptRow, { kind: 'steps' }>, host: ITranscriptHost): void {
	if (row.display === 'edit') {
		renderEditCard(parent, row, host);
		return;
	}
	if (row.display === 'lines' || row.display === 'cards') {
		// Standard density: a line per call. Detailed: edits and calls with output as open cards.
		const list = append(parent, $(`.volt-tr-step-list.${row.display}`));
		for (const step of row.steps) {
			if (step.kind === 'thought') {
				renderThoughtRow(list, `${row.id}:${step.id}`, step, !!step.live, host);
			} else {
				renderStepRow(list, `${row.id}:${step.id}`, step, host, row.display === 'cards');
			}
		}
		return;
	}
	const title = stepsGroupTitle(row.steps, row.live);
	const open = host.isExpanded(row.id) ?? false;
	const group = append(parent, $('.volt-tr-group'));
	group.classList.toggle('live', row.live);
	const header = collapsibleHeader(group, open, true);
	appendAction(header, title.action, host);
	if (title.detail) {
		appendDetail(header, title.detail, host);
	}
	appendStats(header, title.additions, title.deletions);
	appendChevron(header);
	host.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded(row.id, !open);
	}));
	if (!open) {
		return;
	}
	const body = append(group, $('.volt-tr-body'));
	for (const step of row.steps) {
		if (step.kind === 'thought') {
			renderThoughtRow(body, `${row.id}:${step.id}`, step, !!step.live, host);
		} else {
			renderStepRow(body, `${row.id}:${step.id}`, step, host);
		}
	}
}

function renderThoughtRow(parent: HTMLElement, id: string, step: ITranscriptStep, live: boolean, host: ITranscriptHost): void {
	const text = step.text?.trim();
	const open = !live && !!text && (host.isExpanded(id) ?? false);
	const group = append(parent, $('.volt-tr-group.thought'));
	group.classList.toggle('live', live);
	const header = collapsibleHeader(group, open, !live && !!text);
	if (live) {
		const action = append(header, $('span.volt-tr-action.shimmer'));
		host.setSearchableText(action, localize('voltAgent.step.thinking', "Thinking"));
		return;
	}
	appendAction(header, step.action, host);
	if (step.detail) {
		appendDetail(header, step.detail, host);
	}
	if (!text) {
		return;
	}
	appendChevron(header);
	host.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded(id, !open);
	}));
	if (open) {
		const body = append(group, $('.volt-tr-body'));
		const reasoning = append(body, $('.volt-tr-thinking.volt-agent-thinking-text'));
		renderMarkdownInto(reasoning, text, host.ctx);
	}
}

/** A picture by length and tail, not its megabyte of base64; a stored one by its reference. */
function mediaSignature(row: Extract<TranscriptRow, { kind: 'media' }>): string {
	return row.items.map(item => `${item.callId ?? ''}:${item.image?.length ?? 0}:${item.image?.slice(-48) ?? ''}:${item.detail ?? ''}`).join('|');
}

/**
 * The pictures a media tool handed the agent (a contact sheet of frames, a page, a rendered
 * frame), as thumbnails under the steps: what the agent is looking at while it edits.
 */
function renderMediaRow(parent: HTMLElement, row: Extract<TranscriptRow, { kind: 'media' }>, host: ITranscriptHost): void {
	const strip = append(parent, $('.volt-tr-media'));
	strip.classList.toggle('many', row.items.length > 1);
	row.items.forEach((item, index) => {
		const label = [item.label, item.detail].filter(Boolean).join(' ');
		const shot = append(strip, $('button.volt-tr-media-shot')) as HTMLButtonElement;
		shot.type = 'button';
		shot.title = label;
		shot.setAttribute('aria-label', localize('voltAgent.step.openPicture', "Open picture: {0}", label));
		const img = append(shot, $('img')) as HTMLImageElement;
		img.alt = label;
		img.draggable = false;
		img.decoding = 'async';
		const show = (src: string | undefined) => {
			if (src) {
				img.src = src;
			} else {
				shot.remove();
			}
		};
		if (item.image?.startsWith('data:') || !host.resolveStepImage) {
			show(item.image);
		} else {
			shot.classList.add('loading');
			void host.resolveStepImage(item).then(src => {
				shot.classList.remove('loading');
				show(src);
			}, () => shot.remove());
		}
		host.store.add(addDisposableListener(shot, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (host.openStepImages) {
				host.openStepImages(row.items, index);
			} else {
				host.openStepItem(item);
			}
		}));
	});
}

/** `card` draws a step with a body as a card that starts open (detailed density). */
function renderStepRow(parent: HTMLElement, id: string, step: ITranscriptStep, host: ITranscriptHost, card = false): void {
	const expandable = !!(step.terminal || step.file || (step.tool && (step.tool.output || step.tool.input)));
	const opensItem = !expandable && !!step.item && isOpenable(step.item);
	const open = expandable && (host.isExpanded(id) ?? card);
	const row = append(parent, $(`.volt-tr-group.step.${step.kind}`));
	row.classList.toggle('live', !!step.live);
	row.classList.toggle('card', card && expandable);
	const header = collapsibleHeader(row, open, expandable || opensItem);
	const action = appendAction(header, step.live ? liveVerb(step) : step.action, host);
	if (step.live) {
		action.classList.add('shimmer');
	}
	if (step.detail) {
		appendDetail(header, step.detail, host);
	}
	if (step.command) {
		appendDetail(header, step.command, host).classList.add('command');
	}
	appendStats(header, step.additions ?? 0, step.deletions ?? 0);
	const exitCode = step.terminal?.exitCode;
	if (step.terminal && step.terminal.status !== 'streaming' && ((exitCode !== undefined && exitCode !== 0) || step.terminal.status === 'error')) {
		append(header, $('span.volt-tr-exit')).textContent = localize('voltAgent.step.exitCode', "exit {0}", exitCode ?? 1);
	}
	if (step.item?.kind === 'search' && step.item.files?.length) {
		host.bindSearchHits?.(header, step.item.files);
	}
	if (expandable) {
		appendChevron(header);
	}
	if (expandable) {
		host.store.add(addDisposableListener(header, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			host.setExpanded(id, !open);
		}));
	} else if (opensItem && step.item) {
		const item = step.item;
		host.store.add(addDisposableListener(header, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			host.openStepItem(item);
		}));
	}
	if (!open) {
		return;
	}
	const body = append(row, $('.volt-tr-body'));
	if (step.terminal) {
		renderTerminalCard(body, step.terminal.command, step.terminal.output, host);
	} else if (step.file) {
		renderInlineDiff(body, step, host);
	} else if (step.tool) {
		renderToolOutput(body, step.tool);
	}
}

function isOpenable(item: IAgentActivityItem): boolean {
	return !!(item.browserTool || item.image || item.path);
}

function liveVerb(step: ITranscriptStep): string {
	switch (step.kind) {
		case 'run': return localize('voltAgent.step.running', "Running");
		case 'edit': return localize('voltAgent.step.editing', "Editing");
		case 'read': return localize('voltAgent.step.reading', "Reading");
		case 'search': return localize('voltAgent.step.searching', "Searching");
		default: return step.action;
	}
}

/** Cursor's command card: `$ cmd args` then the output, 13/18 Menlo, at most 200px before it scrolls. */
export function renderTerminalCard(parent: HTMLElement, command: string, output: string, host: ITranscriptHost): void {
	const card = append(parent, $('.volt-tr-terminal'));
	if (host.ctx.onTerminalMenu) {
		const menu = append(card, $('button.volt-tr-terminal-menu')) as HTMLButtonElement;
		menu.type = 'button';
		menu.title = localize('voltAgent.step.commandOptions', "Shell command options");
		menu.setAttribute('aria-label', menu.title);
		menu.setAttribute('aria-haspopup', 'menu');
		menu.appendChild(renderIcon(Codicon.ellipsis));
		host.store.add(addDisposableListener(menu, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			host.ctx.onTerminalMenu?.(menu, command);
		}));
	}
	const scroll = append(card, $('.volt-tr-terminal-scroll'));
	const commandLine = append(scroll, $('code.volt-tr-terminal-command.volt-agent-searchable'));
	append(commandLine, $('span.prompt')).textContent = '$ ';
	appendHighlightedShell(commandLine, command);
	const text = output.replace(/[\r\n]+$/, '');
	if (text) {
		const pre = append(scroll, $('pre.volt-tr-terminal-output.volt-agent-searchable'));
		pre.textContent = text;
	}
}

/** Cursor's edit diff: line numbers, +/- markers, a striped 4px strip, tinted rows, 3 lines of context. */
/**
 * One edit between the other steps: file icon, name and +a -b over the first few lines of its
 * diff, fading out. The header or the peek opens the whole diff; the header folds it again.
 */
function renderEditCard(parent: HTMLElement, row: Extract<TranscriptRow, { kind: 'steps' }>, host: ITranscriptHost): void {
	const step = row.steps[0];
	const file = step.file!;
	const open = host.isExpanded(row.id) ?? false;
	const card = append(parent, $('.volt-tr-edit-card'));
	const header = collapsibleHeader(card, open, true);
	header.classList.add('show-file-icons');
	header.title = `${step.live ? liveVerb(step) : step.action} ${file.path}`;
	const icon = append(header, $('span.volt-tr-edit-icon'));
	icon.classList.add(...host.ctx.instantiationService.invokeFunction(accessor => getIconClasses(accessor.get(IModelService), accessor.get(ILanguageService), URI.file(file.path), FileKind.FILE)));
	const name = append(header, $('span.volt-tr-edit-name'));
	host.setSearchableText(name, step.detail ?? file.path);
	name.classList.toggle('shimmer', !!step.live);
	appendStats(header, step.additions ?? 0, step.deletions ?? 0);
	appendChevron(header);
	const toggle = (next: boolean) => (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		host.setExpanded(row.id, next);
	};
	host.store.add(addDisposableListener(header, 'click', toggle(!open)));
	// The file's icon and name open the file; the rest of the header folds the diff.
	for (const target of [icon, name]) {
		target.classList.add('opens-file');
		host.store.add(addDisposableListener(target, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			host.openFile(file.path);
		}));
	}
	const body = append(card, $('.volt-tr-edit-body'));
	renderInlineDiff(body, step, host, !open);
	if (!open) {
		host.store.add(addDisposableListener(body, 'click', toggle(true)));
	}
}

/** `peek` is the closed edit card's few lines: one line of context and a short cut of the diff. */
function renderInlineDiff(parent: HTMLElement, step: ITranscriptStep, host: ITranscriptHost, peek = false): void {
	const file = step.file!;
	const preview = computeFileChangePreview(fileChangeSource(file), peek ? { contextLines: 1, maxLines: 8 } : { contextLines: 3, maxLines: 4000 });
	const card = append(parent, $('.volt-tr-diff'));
	if (!preview.lines.length) {
		append(card, $('.volt-tr-diff-empty')).textContent = file.status === 'streaming'
			? localize('voltAgent.step.writing', "Writing…")
			: localize('voltAgent.step.noDiff', "No changes to show");
		return;
	}
	const rows: { line: IFileChangePreviewLine; text: HTMLElement }[] = [];
	let previous: IFileChangePreviewLine | undefined;
	for (const line of preview.lines) {
		if (previous && line.kind !== 'insert' && previous.kind !== 'insert' && line.lineNumber > previous.lineNumber + 1) {
			append(card, $('.volt-tr-diff-gap'));
		}
		const el = append(card, $(`.volt-tr-diff-line.${line.kind}`));
		el.addEventListener('dblclick', () => host.openFile(file.path, line.lineNumber));
		append(el, $('.volt-tr-diff-strip'));
		const gutter = append(el, $('.volt-tr-diff-gutter'));
		append(gutter, $('span.volt-tr-diff-num')).textContent = String(line.lineNumber);
		append(gutter, $('span.volt-tr-diff-ind')).textContent = line.kind === 'insert' ? '+' : line.kind === 'delete' ? '-' : '';
		const text = append(el, $('.volt-tr-diff-text.volt-agent-searchable'));
		// allow-any-unicode-next-line
		text.textContent = line.text || '​';
		rows.push({ line, text });
		previous = line;
	}
	const alias = extname(file.path).replace(/^\./, '').toLowerCase();
	const languageService = host.ctx.languageService;
	if (!languageService || !alias) {
		return;
	}
	const source = rows.map(row => row.line.text).join('\n');
	const apply = (lines: Node[][]) => {
		rows.forEach((row, index) => {
			const nodes = lines[index];
			if (nodes?.length) {
				row.text.replaceChildren(...nodes);
			}
		});
	};
	const highlighted = highlightCodeLines(languageService, alias, source);
	if (highlighted.sync) {
		apply(highlighted.sync);
	} else {
		highlighted.done.then(lines => {
			if (card.isConnected) {
				apply(lines);
			}
		}, () => { /* plain text is fine */ });
	}
}

function renderToolOutput(parent: HTMLElement, tool: IToolBlock): void {
	const card = append(parent, $('.volt-tr-terminal.tool'));
	const scroll = append(card, $('.volt-tr-terminal-scroll'));
	if (tool.input) {
		const input = append(scroll, $('pre.volt-tr-terminal-command.volt-agent-searchable'));
		input.textContent = tool.input;
	}
	if (tool.output) {
		const output = append(scroll, $('pre.volt-tr-terminal-output.volt-agent-searchable'));
		output.textContent = tool.output;
	}
}

/**
 * A subagent: spinner while it works, its task as the title, its type in the quaternary tone,
 * and under it the step it is on (its latest progress report). Expanded, it lists the recent
 * steps while live and its report once done.
 */
function renderSubagentRow(parent: HTMLElement, id: string, tool: IToolBlock, live: boolean, host: ITranscriptHost): void {
	const row = append(parent, $('.volt-tr-subagent'));
	row.classList.toggle('live', live);
	row.classList.toggle('stopped', !live && !!tool.stopped);
	const state = subagentStatus(tool, live);
	const expandable = !!tool.output?.trim();
	const open = expandable && (host.isExpanded(`sub:${id}`) ?? false);
	const icon = append(row, $('span.volt-tr-subagent-icon'));
	icon.appendChild(renderIcon(live ? Codicon.loading : tool.stopped ? Codicon.debugStop : tool.status === 'error' ? Codicon.error : Codicon.check));
	const text = append(row, $('.volt-tr-subagent-text'));
	const head = append(text, $(expandable ? 'button.volt-tr-subagent-head' : '.volt-tr-subagent-head')) as HTMLElement;
	const input = parseJson(tool.input);
	const title = stringField(input, 'description') ?? tool.title ?? tool.name;
	const type = stringField(input, 'subagent_type') ?? stringField(input, 'subagentType');
	host.setSearchableText(append(head, $('span.volt-tr-subagent-title')), title);
	if (type) {
		host.setSearchableText(append(head, $('span.volt-tr-subagent-type')), subagentTypeLabel(type));
	}
	if (expandable) {
		(head as HTMLButtonElement).type = 'button';
		head.setAttribute('aria-expanded', String(open));
		row.classList.toggle('open', open);
		appendChevron(head);
		host.store.add(addDisposableListener(head, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			host.setExpanded(`sub:${id}`, !open);
		}));
	}
	const status = append(text, $('.volt-tr-subagent-status'));
	if (state.live) {
		status.classList.add('shimmer');
	}
	host.setSearchableText(status, state.text);
	if (state.live && state.steps > 1) {
		append(status, $('span.volt-tr-subagent-steps')).textContent = localize('voltAgent.subagent.steps', "{0} steps", state.steps);
	}
	if (open) {
		const body = append(text, $('pre.volt-tr-subagent-output.volt-agent-searchable'));
		body.textContent = tool.output!.trim();
	}
}

/** Parallel subagents: one line each, or from SUBAGENT_GROUP_MIN on one header with their count that opens to all of them. */
function renderSubagentList(parent: HTMLElement, views: readonly ISubagentView[], id: string, host: ITranscriptHost): void {
	const holder = append(parent, $('.volt-tr-subagents'));
	if (views.length < SUBAGENT_GROUP_MIN) {
		for (const view of views) {
			renderCursorSubagentRow(holder, view, subagentOptions(host));
		}
		return;
	}
	const group = renderSubagentGroup(holder, views, {
		...subagentOptions(host),
		instantiationService: host.ctx.instantiationService,
		id,
		expanded: host.isExpanded(id) ?? false,
		onToggle: expanded => host.setExpanded(id, expanded),
	});
	tickSubagentClocks(group, host.store);
}

function subagentOptions(host: ITranscriptHost): ISubagentRowOptions {
	return {
		store: host.store,
		now: Date.now(),
		tooltip: host.subagentTooltip,
		onOpen: host.openSubagent,
		onStop: host.stopSubagent,
		onResume: host.resumeSubagent,
		setText: (el, text) => host.setSearchableText(el, text),
	};
}

/** A subagent row from its tool call alone (no orchestrator record: an old chat, or a harness Volt did not track). */
export function fallbackSubagentView(tool: IToolBlock, live: boolean): ISubagentView {
	const input = parseJson(tool.input);
	const args = input && typeof input.args === 'object' && input.args ? input.args as Record<string, unknown> : input;
	const title = stringField(args, 'description') ?? stringField(args, 'title') ?? tool.title?.replace(/^task:\s*/i, '') ?? tool.name;
	const type = stringField(args, 'subagent_type') ?? stringField(args, 'subagentType');
	const status = subagentStatus(tool, live);
	const state = live ? 'running' : tool.stopped ? 'cancelled' : tool.status === 'error' ? 'failed' : 'completed';
	return {
		key: tool.callId || tool.id,
		title,
		...(type ? { kindLabel: subagentTypeLabel(type) } : {}),
		state,
		stateLabel: live ? localize('voltAgent.subagent.running', "Running") : status.text,
		...(live ? { detail: status.text } : {}),
		openable: false,
		cancellable: false,
		source: 'harness',
	};
}

function subagentTypeLabel(type: string): string {
	const known: Record<string, string> = { explore: 'Explorer', generalPurpose: 'General', 'general-purpose': 'General', plan: 'Planner' };
	return known[type] ?? type.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function parseJson(text: string | undefined): Record<string, unknown> | undefined {
	if (!text) {
		return undefined;
	}
	// Some agents stream the arguments as successive snapshots ("{}{"title":…}{"title":…,"task":…}"): the last one is whole.
	for (const candidate of [text, text.slice(text.lastIndexOf('}{') + 1)]) {
		try {
			const value: unknown = JSON.parse(candidate);
			if (value && typeof value === 'object') {
				return value as Record<string, unknown>;
			}
		} catch {
			// try the next form
		}
	}
	return undefined;
}

function stringField(value: Record<string, unknown> | undefined, key: string): string | undefined {
	const field = value?.[key];
	return typeof field === 'string' && field.trim() ? field.trim() : undefined;
}

/** The live tail: what the agent is doing right now. */
function tailPhrase(rows: readonly TranscriptRow[], status: string | undefined): string {
	const raw = (status ?? '').trim();
	if (raw && !/^(writing|thinking)$/i.test(raw)) {
		return raw;
	}
	const last = rows.at(-1);
	if (last?.kind === 'subagent' && last.live) {
		return localize('voltAgent.waitingForSubagent', "Waiting for subagent");
	}
	if (last?.kind === 'subagents' && last.live) {
		return localize('voltAgent.waitingForSubagents', "Waiting for subagents");
	}
	return raw || localize('voltAgent.planningNext', "Planning next moves");
}

function collapsibleHeader(parent: HTMLElement, open: boolean, interactive: boolean): HTMLElement {
	parent.classList.toggle('open', open);
	const header = append(parent, $(interactive ? 'button.volt-tr-header' : 'div.volt-tr-header')) as HTMLElement;
	if (interactive) {
		(header as HTMLButtonElement).type = 'button';
		header.setAttribute('aria-expanded', String(open));
	}
	return header;
}

function appendAction(header: HTMLElement, text: string, host: ITranscriptHost): HTMLElement {
	const action = append(header, $('span.volt-tr-action'));
	host.setSearchableText(action, text);
	return action;
}

function appendDetail(header: HTMLElement, text: string, host: ITranscriptHost): HTMLElement {
	const detail = append(header, $('span.volt-tr-details'));
	host.setSearchableText(detail, text);
	return detail;
}

function appendStats(header: HTMLElement, additions: number, deletions: number): void {
	if (!additions && !deletions) {
		return;
	}
	const stats = append(header, $('span.volt-tr-stats'));
	if (additions) {
		append(stats, $('span.add')).textContent = `+${additions}`;
	}
	if (deletions) {
		append(stats, $('span.del')).textContent = `-${deletions}`;
	}
}

function appendChevron(header: HTMLElement): void {
	const chevron = append(header, $('span.volt-tr-chevron'));
	chevron.appendChild(renderIcon(Codicon.chevronDown));
}
