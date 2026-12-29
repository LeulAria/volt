/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentMarkdown.css';
import '../media/agentReceipt.css';
import { $, addDisposableListener, append, clearNode, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import * as marked from '../../../../../base/common/marked/marked.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { CodeWindow } from '../../../../../base/browser/window.js';
import { MarkdownRenderer } from '../../../../../editor/browser/widget/markdownRenderer/browser/markdownRenderer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { bindTruncatedHoverTooltip, setAgentTooltip } from '../chrome/agentTooltip.js';
import {
	AgentBlock,
	classifyTableCell,
	IAnswersBlock,
	IReceiptBlock,
	IApprovalBlock, IPlanBlock,
	ICardsBlock,
	IChartBlock,
	ICodeBlock,
	IErrorBlock,
	IFileChangeBlock,
	IListBlock,
	IMarkdownBlock,
	IMermaidBlock,
	ITableBlock,
	ITerminalBlock,
	IToolBlock,
	humanTerminalTitle,
	isLikelyFilePath,
	isPathLike,
	parseFileTarget,
	stripCellMarkup,
	terminalCommandLabels,
} from './agentBlocks.js';
import { IMermaidOptions, isMermaidXyChart, renderMermaidDiagram } from './agentMermaid.js';
import { mountChart, renderVisualBlock } from '../visuals/agentVisuals.js';
import { type IProofFrameComment, renderProofCard } from '../proof/agentProofCard.js';
import { renderUiSurface } from '../agentUi/agentUiSurfaceView.js';
import { highlight, ICodeCardOptions, isLiveCodeFence, LiveCodeCard, renderCodeCard } from './agentCodeBlock.js';
import { agentMarkdownRenderOptions, agentMarkedExtensions, decorateAgentMarkdown, fenceChartSpec, normalizeMathDelimiters, renderFenceChart } from './agentMarkdown.js';
import { FRESH_TEXT_CLASS, type IFreshTextPart } from '../chrome/agentFreshText.js';
import { extractHttpUrl, extractLocalPreviewUrl, linkifyPreviewUrls } from '../preview/localPreview.js';
import { AccessDecisionScope } from '../../../../services/voltRuntime/common/access/accessTypes.js';
import { formatAttachmentSize } from '../../../../services/voltRuntime/common/fileAttachments.js';
import { imageThumbClass } from '../composer/agentImageAttachments.js';
import { AgentImageViewer, showAgentImageViewer } from '../composer/agentImageViewer.js';
import type { ProofStatus } from '../../../../services/voltRuntime/common/harness/proofOfDone.js';
import { FileChangePreview } from '../review/fileChangePreview.js';
import { chooseFileChangeDiffStyle, formatChangeStats, type FileChangeDiffStyle } from '../../common/fileChangePreviewModel.js';
import { fileChangeGroupTitle, fileChangeSource, ThreadPart } from '../chrome/agentTimeline.js';
import { groupMarkdownChunks, splitMarkdownChunks } from '../chrome/agentTranscriptReuse.js';
import { friendlyToolTitle } from './agentHostToolActivity.js';

export interface IBlockRenderContext {
	readonly markdownRenderer: MarkdownRenderer;
	readonly store: DisposableStore;
	readonly blockState: Record<string, { expanded: boolean }>;
	readonly onToggle: (blockId: string) => void;
	readonly onScroll: () => void;
	readonly instantiationService: IInstantiationService;
	readonly diffStyle?: FileChangeDiffStyle;
	readonly onOpenPath?: (path: string, startLine?: number, endLine?: number) => void;
	/** A file path's chip or link was clicked: the ways to open it, under it. */
	readonly onPathMenu?: (anchor: HTMLElement, path: string, startLine?: number, endLine?: number) => void;
	readonly onOpenUrl?: (url: string) => void;
	readonly onTerminalMenu?: (anchor: HTMLElement, command: string) => void;
	readonly onTableCopyMenu?: (anchor: HTMLElement, plain: string, markdown: string) => void;
	readonly onCopyText?: (text: string) => void;
	readonly onAccessDecision?: (requestId: string, effect: 'allow' | 'deny', scope: AccessDecisionScope, pattern?: string) => void;
	/** The user approved the agent's plan: later turns should run as Agent, not Plan. */
	readonly onBuildPlan?: () => void;
	/** Build a plan the agent wrote with its plan tool: switch to Agent and ask for it. */
	readonly onBuildCreatedPlan?: (plan: IPlanBlock) => void;
	/** Ask for changes to a plan: the composer takes the feedback, and the agent proposes again. */
	readonly onRevisePlan?: (plan: IPlanBlock) => void;
	/** Build a plan in a new chat on its own worktree: the chat forks from this reply and starts with the plan. */
	readonly onBuildPlanInWorktree?: (plan: IPlanBlock) => void;
	/** An inline edit of a plan was saved: the reply is recorded again so the edit survives a reload. */
	readonly onEditPlan?: (plan: IPlanBlock) => void;
	/** Save a plan under `.volt/plans` and resolve to its path. */
	readonly onSavePlan?: (plan: IPlanBlock) => Promise<string | undefined>;
	/** Open a plan as a note beside the chat: a full page to rewrite it on; edits come back to the card. */
	readonly onOpenPlanInNotes?: (plan: IPlanBlock) => void;
	/** When false, a still-running command must not keep the streaming shimmer. */
	readonly streaming?: boolean;
	/** Highlights code cards. Without it they render as plain text. */
	readonly languageService?: ILanguageService;
	/** Opens a Mermaid diagram larger. */
	readonly onExpandDiagram?: (svg: SVGSVGElement, source: string) => void;
	/** A page under the pointer took a wheel event: scroll the transcript instead. */
	readonly onWheel?: (event: IMouseWheelEvent) => void;
	/** Shows a chart or page full size; `store` is disposed when it closes. */
	readonly onExpandVisual?: (title: string, content: HTMLElement, store: IDisposable) => void;
	/** The chat being drawn (pages keep the state they set for its next turn). */
	readonly sessionId?: string;
	/** A page asked to send a message as the user (`send`), or to put one in the composer. */
	readonly onPagePrompt?: (text: string, page: string, send: boolean) => void;
	/** Runs a reply's shell block in the chat's terminal. */
	readonly onRunInTerminal?: (command: string) => void;
	/** Comment on Frame (a proof card): the frame and the start of a comment on it go into the chat's composer. */
	readonly onCommentOnFrame?: (comment: IProofFrameComment) => void;
}

/** Marks the card a tool call drew with its call id, so the turn audit can point at the call its evidence came from. */
function tagCall(parent: HTMLElement, callId: string | undefined): void {
	const card = parent.lastElementChild;
	if (callId && isHTMLElement(card) && !card.dataset.callId) {
		card.dataset.callId = callId;
	}
}

export function renderAgentBlock(parent: HTMLElement, block: AgentBlock, ctx: IBlockRenderContext): void {
	switch (block.type) {
		case 'markdown':
			renderMarkdownBlock(parent, block, ctx);
			return;
		case 'code':
			renderCodeBlock(parent, block, ctx);
			return;
		case 'terminal':
			renderTerminalBlock(parent, block, ctx);
			tagCall(parent, block.callId);
			return;
		case 'table':
			renderTableBlock(parent, block, ctx);
			return;
		case 'list':
			renderListBlock(parent, block, ctx);
			return;
		case 'cards':
			renderCardsBlock(parent, block, ctx);
			return;
		case 'chart':
			renderChartBlock(parent, block, ctx);
			return;
		case 'mermaid':
			// A data chart written as mermaid (xychart-beta) draws as a native Volt chart.
			if (fenceChartSpec('mermaid', block.source, block.status === 'streaming')) {
				renderFenceChart(append(parent, $('.volt-agent-block.volt-agent-fence-chart')), 'mermaid', block.source, ctx, block.status === 'streaming');
				return;
			}
			renderMermaidDiagram(parent, block.source, { ...mermaidOptions(ctx), streaming: block.status === 'streaming' && ctx.streaming !== false });
			return;
		case 'tool':
			renderToolBlock(parent, block, ctx);
			tagCall(parent, block.callId);
			return;
		case 'file':
			renderFileChangeBlock(parent, block, ctx);
			tagCall(parent, block.callId);
			return;
		case 'error':
			renderErrorBlock(parent, block);
			return;
		case 'approval':
			renderApprovalBlock(parent, block, ctx);
			return;
		case 'answers':
			renderAnswersBlock(parent, block, ctx);
			return;
		case 'plan':
			renderPlanBlock(parent, block, ctx);
			return;
		case 'visual':
			if (block.kind === 'proof') {
				renderProofCard(parent, block, ctx);
				return;
			}
			if (block.kind === 'ui') {
				renderUiSurface(parent, block, ctx);
				return;
			}
			renderVisualBlock(parent, block, ctx);
			return;
		case 'receipt':
			renderReceiptBlock(parent, block, ctx);
	}
}

/**
 * A plan for approval, as Cursor draws its plan card: title, the plan, then the actions. Volt's plans
 * also list their open questions and can be revised, edited in place, or saved as a document.
 */
function renderPlanBlock(parent: HTMLElement, block: IPlanBlock, ctx: IBlockRenderContext): void {
	const wrap = append(parent, $('.volt-agent-block.approval.question.plan'));
	const titleText = block.name
		? localize('voltAgent.plan.named', "Plan: {0}", block.name)
		: localize('voltAgent.plan.title', "Plan");
	const head = append(wrap, $('.volt-agent-plan-head'));
	append(head, $('.volt-agent-approval-title')).textContent = titleText;
	// The card scrolls past a few screens; Open shows the whole plan, before and after it is approved.
	if (ctx.onExpandVisual) {
		const open = append(head, $('button.volt-agent-plan-open')) as HTMLButtonElement;
		open.type = 'button';
		open.appendChild(renderIcon(Codicon.screenFull));
		append(open, $('span')).textContent = localize('voltAgent.plan.open', "Open");
		open.setAttribute('aria-label', localize('voltAgent.plan.openHint', "Open the whole plan"));
		ctx.store.add(addDisposableListener(open, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (!block.markdown) {
				return;
			}
			const store = new DisposableStore();
			const content = $('.volt-agent-plan-expanded');
			renderMarkdownInto(content, block.markdown, { ...ctx, store });
			if (block.openQuestions?.length) {
				const questions = append(content, $('.volt-agent-plan-questions'));
				append(questions, $('.volt-agent-plan-questions-title')).textContent = localize('voltAgent.plan.openQuestions', "Open questions");
				const list = append(questions, $('ul'));
				for (const question of block.openQuestions) {
					append(list, $('li')).textContent = question;
				}
			}
			ctx.onExpandVisual?.(titleText, content, store);
		}));
	}
	const body = append(wrap, $('.volt-agent-approval-plan'));
	const savedLine = append(wrap, $('.volt-agent-plan-saved.hidden'));
	const actions = append(wrap, $('.volt-agent-approval-actions'));
	let editor: HTMLTextAreaElement | undefined;

	const renderBody = () => {
		clearNode(body);
		if (block.markdown) {
			renderMarkdownInto(body, block.markdown, ctx);
		} else {
			body.textContent = localize('voltAgent.plan.writing', "Writing the plan…");
		}
		if (block.openQuestions?.length) {
			const questions = append(body, $('.volt-agent-plan-questions'));
			append(questions, $('.volt-agent-plan-questions-title')).textContent = localize('voltAgent.plan.openQuestions', "Open questions");
			const list = append(questions, $('ul'));
			for (const question of block.openQuestions) {
				append(list, $('li')).textContent = question;
			}
		}
	};

	const button = (label: string, className: string, onClick: () => void) => {
		const element = append(actions, $(`button.volt-agent-approval-btn${className}`)) as HTMLButtonElement;
		element.textContent = label;
		ctx.store.add(addDisposableListener(element, 'click', e => {
			e.preventDefault();
			onClick();
		}));
		return element;
	};

	const renderActions = () => {
		clearNode(actions);
		if (block.status !== 'complete' || !ctx.onBuildCreatedPlan) {
			return;
		}
		if (editor) {
			button(localize('voltAgent.plan.saveEdit', "Save edit"), '.primary', () => {
				block.markdown = editor?.value.trim() ?? block.markdown;
				editor = undefined;
				renderBody();
				renderActions();
				ctx.onEditPlan?.(block);
			});
			button(localize('voltAgent.plan.cancelEdit', "Cancel"), '', () => {
				editor = undefined;
				renderBody();
				renderActions();
			});
			return;
		}
		button(localize('voltAgent.plan.approveImplement', "Approve & implement"), '.primary', () => ctx.onBuildCreatedPlan?.(block));
		if (ctx.onBuildPlanInWorktree) {
			button(localize('voltAgent.plan.approveWorktree', "Approve in a new worktree chat"), '', () => ctx.onBuildPlanInWorktree?.(block));
		}
		if (ctx.onRevisePlan) {
			button(localize('voltAgent.plan.revise', "Revise"), '', () => ctx.onRevisePlan?.(block));
		}
		button(localize('voltAgent.plan.edit', "Edit"), '', () => {
			clearNode(body);
			editor = append(body, $('textarea.volt-agent-plan-editor')) as HTMLTextAreaElement;
			editor.value = block.markdown;
			editor.rows = Math.min(24, Math.max(8, block.markdown.split('\n').length));
			renderActions();
			editor.focus();
		});
		if (ctx.onOpenPlanInNotes) {
			button(localize('voltAgent.plan.editInNotes', "Edit in Notes"), '', () => ctx.onOpenPlanInNotes?.(block));
		}
		if (ctx.onSavePlan) {
			button(localize('voltAgent.plan.save', "Save to .volt/plans"), '', async () => {
				const path = await ctx.onSavePlan?.(block);
				if (path) {
					savedLine.classList.remove('hidden');
					clearNode(savedLine);
					const link = append(savedLine, $('a.volt-agent-plan-saved-link')) as HTMLAnchorElement;
					link.textContent = path;
					link.href = '#';
					ctx.store.add(addDisposableListener(link, 'click', e => {
						e.preventDefault();
						ctx.onOpenPath?.(path);
					}));
				}
			});
		}
	};

	renderBody();
	renderActions();
}

/** Cursor's "Answers" card: each question in muted text over the user's answer, with hairlines between. */
function renderAnswersBlock(parent: HTMLElement, block: IAnswersBlock, ctx: IBlockRenderContext): void {
	const card = append(parent, $('.volt-agent-answers'));
	const header = append(card, $('.volt-agent-answers-header'));
	append(header, $('span.volt-agent-answers-icon')).appendChild(renderIcon(Codicon.commentDiscussion));
	append(header, $('span.volt-agent-answers-title')).textContent = localize('voltAgent.answers', "Answers");
	const body = append(card, $('.volt-agent-answers-body'));
	const pairs = [...block.items];
	if (block.note) {
		pairs.push({ question: localize('voltAgent.answers.details', "Additional details"), answer: block.note });
	}
	pairs.forEach((pair, index) => {
		if (index) {
			append(body, $('.volt-agent-answers-rule'));
		}
		const row = append(body, $('.volt-agent-answers-pair'));
		append(row, $('.volt-agent-answers-question.volt-agent-searchable')).textContent = pair.question;
		const files = pair.attachments ?? [];
		if (pair.answer || files.length) {
			renderAnswerText(append(row, $('.volt-agent-answers-answer')), pair.answer, files, ctx);
		}
	});
}

type AnswerFile = NonNullable<IAnswersBlock['items'][number]['attachments']>[number];

const IMAGE_MIMES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' };

/** The type of an answer's picture: as saved with it, else from its name (PNG when neither says). */
function answerImageMime(file: AnswerFile): string {
	return file.mime ?? IMAGE_MIMES[file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()] ?? 'image/png';
}

/**
 * An answer with the files sent with it in its text, as a sent prompt shows its attachments: a
 * small picture (or the file's icon), the name and the size. A file the answer names sits where
 * it is named; the others follow the text.
 */
function renderAnswerText(parent: HTMLElement, answer: string, files: readonly AnswerFile[], ctx: IBlockRenderContext): void {
	const text = (value: string) => {
		if (value) {
			append(parent, $('span.volt-agent-searchable')).textContent = value;
		}
	};
	// Where each file is named in the answer, left to right; a name is used once.
	const placed: { readonly index: number; readonly file: AnswerFile }[] = [];
	const rest: AnswerFile[] = [];
	for (const file of files) {
		let index = file.name ? answer.indexOf(file.name) : -1;
		while (index >= 0 && placed.some(item => index < item.index + item.file.name.length && item.index < index + file.name.length)) {
			index = answer.indexOf(file.name, index + 1);
		}
		if (index >= 0) {
			placed.push({ index, file });
		} else {
			rest.push(file);
		}
	}
	placed.sort((x, y) => x.index - y.index);
	const images = files.filter(file => file.kind === 'image' && file.path);
	let cursor = 0;
	for (const { index, file } of placed) {
		text(answer.slice(cursor, index));
		renderAnswerFileChip(parent, file, images, ctx);
		cursor = index + file.name.length;
	}
	text(answer.slice(cursor));
	for (const file of rest) {
		renderAnswerFileChip(parent, file, images, ctx);
	}
}

function renderAnswerFileChip(parent: HTMLElement, file: AnswerFile, images: readonly AnswerFile[], ctx: IBlockRenderContext): void {
	const image = file.kind === 'image';
	const chip = append(parent, $(`span.volt-agent-inline-mention.show-file-icons.${image ? 'image' : 'file'}`));
	const icon = append(chip, $(`span.volt-agent-mention-icon.${image ? 'image' : 'file'}`));
	const read = (path: string) => ctx.instantiationService.invokeFunction(accessor => accessor.get(IFileService)).readFile(URI.file(path)).then(content => content.value.buffer);
	if (image && file.path) {
		const path = file.path;
		// The picture once its saved copy is read back; the image glyph stays when it cannot be.
		void read(path).then(bytes => {
			if (bytes.byteLength && !ctx.store.isDisposed) {
				icon.classList.add('volt-agent-mention-thumb', imageThumbClass(bytes, answerImageMime(file)));
			}
		}, () => undefined);
	} else {
		// By the name the user knows: the saved copy is named by its hash.
		icon.classList.add(...ctx.instantiationService.invokeFunction(accessor => getIconClasses(accessor.get(IModelService), accessor.get(ILanguageService), URI.file(`/${file.name}`), FileKind.FILE)));
	}
	append(chip, $('span.volt-agent-mention-pill.volt-agent-searchable')).textContent = file.name;
	append(chip, $('span.volt-agent-mention-size')).textContent = formatAttachmentSize(file.size);
	const filePath = file.path;
	if (!filePath) {
		return;
	}
	chip.setAttribute('data-open', 'true');
	chip.setAttribute('role', 'button');
	chip.tabIndex = 0;
	const open = async () => {
		const index = images.indexOf(file);
		if (index < 0) {
			ctx.onOpenPath?.(filePath);
			return;
		}
		// The viewer steps through the answer's pictures; one that cannot be read back is left out.
		const loaded = await Promise.all(images.map(item => read(item.path!).then(bytes => ({ item, bytes }), () => undefined)));
		const shown = loaded.filter((entry): entry is { item: AnswerFile; bytes: Uint8Array<ArrayBufferLike> } => !!entry?.bytes.byteLength);
		const at = shown.findIndex(entry => entry.item === file);
		if (at < 0 || ctx.store.isDisposed || !chip.isConnected) {
			if (at < 0) {
				ctx.onOpenPath?.(filePath);
			}
			return;
		}
		showAgentImageViewer(options => ctx.instantiationService.createInstance(AgentImageViewer, options), {
			anchor: chip,
			index: at,
			images: shown.map((entry, i) => ({
				name: entry.item.name,
				title: localize('voltAgent.answers.imageTitle', "Attached image {0}", i + 1),
				bytes: entry.bytes,
				mime: answerImageMime(entry.item),
			})),
		});
	};
	ctx.store.add(addDisposableListener(chip, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		void open();
	}));
	ctx.store.add(addDisposableListener(chip, 'keydown', e => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			e.stopPropagation();
			void open();
		}
	}));
}

/** How each proof status reads on the receipt: its icon, and the word a screen reader and the tooltip use. */
const RECEIPT_STATUS: Record<ProofStatus, { readonly icon: ThemeIcon; readonly label: string }> = {
	proven: { icon: Codicon.passFilled, label: localize('voltAgent.receipt.proven', "Proven") },
	failed: { icon: Codicon.error, label: localize('voltAgent.receipt.failed', "Failed") },
	stale: { icon: Codicon.history, label: localize('voltAgent.receipt.stale', "Ran before the last edit") },
	missing: { icon: Codicon.circleLargeOutline, label: localize('voltAgent.receipt.missing', "Not run") },
	claimed: { icon: Codicon.circleLargeOutline, label: localize('voltAgent.receipt.claimed', "Claimed, not checked") },
	unavailable: { icon: Codicon.dash, label: localize('voltAgent.receipt.unavailable', "No way to check it here") },
};

/**
 * Proof of done, under the answer it proves: the verdict, then one line per item with its proof
 * (the command that ran and its last line, or why it is not proven), what the agent left open,
 * and the files it changed. Commands copy on click; files open.
 */
function renderReceiptBlock(parent: HTMLElement, block: IReceiptBlock, ctx: IBlockRenderContext): void {
	const receipt = block.receipt;
	const proven = receipt.lines.filter(line => line.status === 'proven').length;
	const card = append(parent, $(`.volt-agent-receipt.${receipt.verdict}`));
	card.setAttribute('role', 'group');

	const header = append(card, $('.volt-agent-receipt-header'));
	append(header, $('span.volt-agent-receipt-verdict')).appendChild(renderIcon(receipt.verdict === 'proven' ? Codicon.verifiedFilled : receipt.verdict === 'failed' ? Codicon.unverified : Codicon.verified));
	const title = append(header, $('span.volt-agent-receipt-title'));
	title.textContent = receiptTitle(receipt);
	card.setAttribute('aria-label', title.textContent);
	const meta = [
		localize('voltAgent.receipt.count', "{0} of {1} proven", proven, receipt.lines.length),
		...(receipt.review ? [receipt.review.verdict === 'pass' ? localize('voltAgent.receipt.reviewed', "second opinion agrees") : localize('voltAgent.receipt.reviewFailed', "second opinion disagrees")] : []),
		...(receipt.sentBack ? [receipt.sentBack === 1 ? localize('voltAgent.receipt.sentBackOnce', "sent back once") : localize('voltAgent.receipt.sentBackTimes', "sent back {0} times", receipt.sentBack)] : []),
	];
	const metaNode = append(header, $('span.volt-agent-receipt-meta'));
	metaNode.textContent = meta.join(' \u00b7 ');
	if (receipt.gated) {
		setAgentTooltip(metaNode, localize('voltAgent.receipt.gatedTip', "This run could only finish once its checks passed after its last edit."));
	}

	const list = append(card, $('ul.volt-agent-receipt-lines'));
	for (const line of receipt.lines) {
		const status = RECEIPT_STATUS[line.status];
		const item = append(list, $(`li.volt-agent-receipt-line.${line.status}`));
		const icon = append(item, $('span.volt-agent-receipt-status'));
		icon.appendChild(renderIcon(status.icon));
		icon.setAttribute('aria-label', status.label);
		setAgentTooltip(icon, status.label);
		const body = append(item, $('.volt-agent-receipt-body'));
		const text = append(body, $('span.volt-agent-receipt-text.volt-agent-searchable'));
		text.textContent = line.source === 'agent' ? localize('voltAgent.receipt.agentClaim', "Agent: \u201c{0}\u201d", line.text) : line.text;
		if (!line.command && !line.detail) {
			continue;
		}
		const proof = append(body, $('.volt-agent-receipt-proof'));
		if (line.command) {
			const command = append(proof, $('code.volt-agent-receipt-command')) as HTMLElement;
			command.textContent = line.command;
			if (ctx.onCopyText) {
				const value = line.command;
				command.classList.add('copyable');
				command.tabIndex = 0;
				setAgentTooltip(command, localize('voltAgent.receipt.copyCommand', "Copy command"));
				const copy = () => ctx.onCopyText?.(value);
				ctx.store.add(addDisposableListener(command, 'click', copy));
				ctx.store.add(addDisposableListener(command, 'keydown', event => {
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						copy();
					}
				}));
			}
		}
		if (line.detail) {
			const detail = append(proof, $('span.volt-agent-receipt-detail.volt-agent-searchable'));
			detail.textContent = line.detail;
			ctx.store.add(bindTruncatedHoverTooltip(detail, line.detail));
		}
	}

	if (receipt.review && (receipt.review.summary || receipt.review.gaps.length)) {
		const review = append(card, $('.volt-agent-receipt-section'));
		append(review, $('.volt-agent-receipt-label')).textContent = localize('voltAgent.receipt.secondOpinion', "Second opinion");
		if (receipt.review.summary) {
			append(review, $('.volt-agent-receipt-note.volt-agent-searchable')).textContent = receipt.review.summary;
		}
		for (const gap of receipt.review.gaps) {
			append(review, $('.volt-agent-receipt-note.gap.volt-agent-searchable')).textContent = gap;
		}
	}

	if (receipt.open.length) {
		const open = append(card, $('.volt-agent-receipt-section'));
		append(open, $('.volt-agent-receipt-label')).textContent = localize('voltAgent.receipt.open', "Left open");
		for (const entry of receipt.open) {
			append(open, $('.volt-agent-receipt-note.volt-agent-searchable')).textContent = entry;
		}
	}

	if (receipt.changedCount) {
		const files = append(card, $('.volt-agent-receipt-files'));
		append(files, $('span.volt-agent-receipt-label')).textContent = receipt.changedCount === 1
			? localize('voltAgent.receipt.oneFile', "1 file changed")
			: localize('voltAgent.receipt.files', "{0} files changed", receipt.changedCount);
		for (const path of receipt.changed) {
			const chip = append(files, $('span.volt-agent-receipt-file'));
			chip.textContent = path.split('/').pop() || path;
			setAgentTooltip(chip, path);
			if (ctx.onOpenPath) {
				chip.classList.add('openable');
				chip.tabIndex = 0;
				const open = () => ctx.onOpenPath?.(path);
				ctx.store.add(addDisposableListener(chip, 'click', open));
				ctx.store.add(addDisposableListener(chip, 'keydown', event => {
					if (event.key === 'Enter') {
						event.preventDefault();
						open();
					}
				}));
			}
		}
		const more = receipt.changedCount - receipt.changed.length;
		if (more > 0) {
			append(files, $('span.volt-agent-receipt-more')).textContent = localize('voltAgent.receipt.moreFiles', "+{0} more", more);
		}
	}
}

function receiptTitle(receipt: IReceiptBlock['receipt']): string {
	if (receipt.verdict === 'proven') {
		return localize('voltAgent.receipt.titleProven', "Proven done");
	}
	if (receipt.verdict === 'failed') {
		return localize('voltAgent.receipt.titleFailed', "Not proven");
	}
	// Every check passed and only what nothing could run is left: say that, not "partly".
	const checksHold = receipt.lines.every(line => line.status === 'proven' || line.status === 'unavailable' || line.status === 'claimed');
	return checksHold && !receipt.open.length
		? localize('voltAgent.receipt.titleChecks', "Checks pass")
		: localize('voltAgent.receipt.titlePartial', "Partly proven");
}

function codeCardOptions(ctx: IBlockRenderContext): ICodeCardOptions {
	return {
		store: ctx.store,
		languageService: ctx.languageService,
		instantiationService: ctx.instantiationService,
		onCopyText: ctx.onCopyText,
		onDidChangeSize: ctx.onScroll,
		onOpenPath: ctx.onOpenPath,
		// Only finished replies: a block still streaming may not be the whole command yet.
		...(ctx.onRunInTerminal && !ctx.streaming ? { onRunInTerminal: ctx.onRunInTerminal } : {}),
		fileIconClasses: path => ctx.instantiationService.invokeFunction(accessor => getIconClasses(accessor.get(IModelService), accessor.get(ILanguageService), URI.file(path), FileKind.FILE)),
	};
}

/** The markdown renderer draws the first 100,000 characters of a string and cuts the rest. */
const MARKDOWN_RENDER_LIMIT = 100_000;
/** Parts of a longer text stay under it, with room for what link and math normalizing adds. */
const MARKDOWN_PART_CHARS = 90_000;

export function renderMarkdownInto(parent: HTMLElement, text: string, ctx: IBlockRenderContext, extraClass?: string): void {
	const win = getWindow(parent);
	let element: HTMLElement;
	if (text.length > MARKDOWN_RENDER_LIMIT) {
		// A long text (a reasoning of 2,500 lines, a huge reply) is drawn in parts, each a contents box, so none is cut.
		element = $('.rendered-markdown.volt-md-chunked');
		const footnotes = new Map<string, number>();
		for (const part of groupMarkdownChunks(splitMarkdownChunks(text), MARKDOWN_PART_CHARS)) {
			const chunk = renderMarkdownElement(win, linkifyPreviewUrls(normalizeMathDelimiters(part)), ctx, footnotes);
			chunk.classList.add('volt-md-chunk');
			element.appendChild(chunk);
		}
	} else {
		element = renderMarkdownElement(win, linkifyPreviewUrls(normalizeMathDelimiters(text)), ctx);
	}
	element.classList.add('volt-agent-markdown', 'volt-agent-searchable');
	if (extraClass) {
		element.classList.add(extraClass);
	}
	parent.appendChild(element);
}

/**
 * Renders normalized markdown into a detached root, decorated (pills, task markers, favicons,
 * footnotes, table wraps); its listeners go to `ctx.store`. The caller adds the root's classes:
 * a streamed piece is a `display: contents` box inside the reply's own `.volt-agent-markdown`.
 */
function renderMarkdownElement(win: CodeWindow, source: string, ctx: IBlockRenderContext, footnoteNumbers?: Map<string, number>): HTMLElement {
	const result = ctx.markdownRenderer.render(new MarkdownString(source), {
		...agentMarkdownRenderOptions(win, { ...codeCardOptions(ctx), onExpandDiagram: ctx.onExpandDiagram, visualHost: ctx, footnoteNumbers }),
		fillInIncompleteTokens: true,
		asyncRenderCallback: ctx.onScroll,
		actionHandler: link => openMarkdownLink(link, ctx),
	});
	decorateMarkdownPills(result.element, ctx);
	decorateAgentMarkdown(result.element, ctx.store);
	wrapMarkdownTables(result.element, ctx);
	ctx.store.add(result);
	return result.element;
}

function openMarkdownLink(link: string, ctx: IBlockRenderContext): void {
	const url = extractHttpUrl(link) ?? extractLocalPreviewUrl(link);
	if (url) {
		ctx.onOpenUrl?.(url);
	}
}

/** One top-level markdown block of a {@link LiveMarkdown}, as drawn. */
interface ILiveMarkdownBlock {
	/** Its source, as marked's lexer cut it. */
	raw: string;
	readonly nodes: readonly HTMLElement[];
	readonly store: DisposableStore;
	/** Its text, for the fresh-text fade. */
	text: string;
	/** Drawn by the latest update. */
	fresh: boolean;
}

/**
 * Prose that a paragraph draws as itself: ASCII letters, digits, spaces and plain punctuation on one
 * line. No markdown, HTML, entity, escape, emoji, math, footnote or email can start or end in it;
 * a URL can (`://`, `www.`), which the caller checks across the last word.
 */
const PLAIN_PROSE = /^[A-Za-z0-9 ,.;:?!'"%/-]*$/;

/** The run of non-space characters at the end of `text`. */
function lastWord(text: string): string {
	let start = text.length;
	while (start > 0 && !/\s/.test(text[start - 1])) {
		start--;
	}
	return text.slice(start);
}

/**
 * Whether the line `text` ends in has a word with a letter before `word`, its last one. Block
 * markers (list, heading, quote, rule, setext line) are read at the start of a line or of a list
 * item: past such a word, more prose on the line cannot make or unmake one (`- 1` + `.` would).
 */
function lineStartSettled(text: string, word: string): boolean {
	const end = text.length - word.length;
	const start = text.lastIndexOf('\n', end - 1) + 1;
	return /[A-Za-z]\S*\s/.test(text.slice(start, end));
}

/** Block elements whose last text a line of prose goes on: paragraphs, list items, quotes, headings. */
const PROSE_BLOCKS = new Set(['P', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

/**
 * The element whose last child is the block's last text (a text node or a fade span), following
 * the last children of `root` through prose blocks; undefined when the block ends in anything else
 * (code, a link, emphasis, an image, a table).
 */
function proseEnd(root: HTMLElement): HTMLElement | undefined {
	let element = root;
	while (PROSE_BLOCKS.has(element.tagName)) {
		let end = element.lastChild;
		// Line breaks between a list's items or a quote's paragraphs.
		while (end?.nodeType === Node.TEXT_NODE && !end.nodeValue?.trim()) {
			end = end.previousSibling;
		}
		if (end?.nodeType === Node.TEXT_NODE || (isHTMLElement(end) && end.classList.contains(FRESH_TEXT_CLASS))) {
			return element.tagName === 'UL' || element.tagName === 'OL' || element.tagName === 'BLOCKQUOTE' ? undefined : element;
		}
		if (!isHTMLElement(end)) {
			return undefined;
		}
		element = end;
	}
	return undefined;
}

/**
 * A reply's markdown while it streams in, drawn one top-level block (paragraph, list, table, quote)
 * at a time. Every block but the last is final once the next one starts, so an update keeps their
 * DOM (with its selection, hover and running fades) and redraws only from the first block whose
 * source changed: normally just the last, open one. Only the text from the last block on is lexed
 * again. Footnotes share one numbering across blocks; link references resolve within a block until
 * the reply is drawn whole.
 */
export class LiveMarkdown extends Disposable {

	/** The reply's `.volt-agent-markdown` root; the blocks' elements are its children, as in a whole render. */
	readonly element: HTMLElement;
	private blocks: ILiveMarkdownBlock[] = [];
	private source: string | undefined;
	/** `source` as lexed (math delimiters and preview URLs normalized). */
	private lexed: string | undefined;
	private ctx: IBlockRenderContext;
	private lexerFor: { readonly extensions: number; readonly instance: marked.Marked } | undefined;
	/** One numbering for the reply's footnotes, so a note drawn in a later block keeps its number. */
	private readonly footnotes = new Map<string, number>();

	constructor(ctx: IBlockRenderContext) {
		super();
		this.ctx = ctx;
		this.element = $('div.rendered-markdown.volt-agent-markdown.volt-agent-searchable');
		// The renderer binds link clicks to each block's own root, which is not kept: one handler serves all.
		const activate = (e: UIEvent) => {
			const link = isHTMLElement(e.target) ? e.target.closest('a[data-href]') : null;
			if (!isHTMLElement(link) || !this.element.contains(link)) {
				return;
			}
			e.preventDefault();
			const href = link.dataset['href'];
			if (href) {
				openMarkdownLink(href, this.ctx);
			}
		};
		this._register(addDisposableListener(this.element, 'click', e => {
			if (e.button === 0 || e.button === 1) {
				activate(e);
			}
		}));
		this._register(addDisposableListener(this.element, 'auxclick', e => {
			if (e.button === 1) {
				activate(e);
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				activate(e);
			}
		}));
		this._register(toDisposable(() => {
			for (const block of this.blocks) {
				block.store.dispose();
			}
			this.blocks = [];
		}));
	}

	/** Draws `text`, keeping the blocks whose source did not change. */
	update(text: string, ctx: IBlockRenderContext): void {
		this.ctx = ctx;
		for (const block of this.blocks) {
			block.fresh = false;
		}
		if (text === this.source) {
			return;
		}
		this.source = text;
		const win = getWindow(this.element);
		const source = linkifyPreviewUrls(normalizeMathDelimiters(text));
		const lexed = this.lexed;
		this.lexed = source;
		if (lexed !== undefined && this.appendPlainProse(lexed, source)) {
			return;
		}
		const raws = this.split(win, source);
		let keep = 0;
		while (keep < raws.length && keep < this.blocks.length && this.blocks[keep].raw === raws[keep]) {
			keep++;
		}
		for (const block of this.blocks.splice(keep)) {
			for (const node of block.nodes) {
				node.remove();
			}
			block.store.dispose();
		}
		for (let index = keep; index < raws.length; index++) {
			const store = new DisposableStore();
			const root = renderMarkdownElement(win, raws[index], { ...ctx, store }, this.footnotes);
			const nodes: HTMLElement[] = [];
			for (const node of [...root.childNodes]) {
				if (isHTMLElement(node)) {
					nodes.push(node);
				} else if (node.textContent?.trim()) {
					// Loose top-level text (raw HTML) goes in a span, so the fade can walk it like the rest.
					const span = $('span');
					span.textContent = node.textContent;
					nodes.push(span);
				}
				// Whitespace between blocks is dropped: it lays out as nothing between block elements.
			}
			this.element.append(...nodes);
			this.blocks.push({ raw: raws[index], nodes, store, text: nodes.map(node => node.textContent ?? '').join(''), fresh: true });
		}
	}

	/**
	 * Plain prose added to the open block (a paragraph, a list's last item, a quote, a heading) goes
	 * into it as text. Drawing the block again on every chunk parsed and sanitized it again, rebuilt
	 * its elements and restarted every fade span in it, for the words most of a reply is made of.
	 * Only text that draws as itself takes this way (see PLAIN_PROSE), on a line whose start is
	 * settled, after a block that ends in such a word as text; anything else (a link, an address,
	 * emphasis, a new line or block) is drawn by the renderer as before.
	 */
	private appendPlainProse(drawn: string, source: string): boolean {
		const last = this.blocks.at(-1);
		if (!last || source.length <= drawn.length || !source.startsWith(drawn)) {
			return false;
		}
		const added = source.slice(drawn.length);
		const word = lastWord(drawn);
		// The block's last word goes on with the added text: together they stay plain (`://` or `www.`
		// would make them an autolink), and the block ends with that word as text.
		if (!word || !PLAIN_PROSE.test(added) || !PLAIN_PROSE.test(word) || /\s$/.test(added) || /:\/\/|www\./i.test(word + added) || !lineStartSettled(drawn, word)) {
			return false;
		}
		const end = last.nodes.length === 1 ? proseEnd(last.nodes[0]) : undefined;
		if (!end || !last.raw.endsWith(word) || !last.text.endsWith(word)) {
			return false;
		}
		end.append(added);
		last.raw += added;
		last.text += added;
		last.fresh = true;
		return true;
	}

	/** The text in reading order; the blocks drawn by the latest update carry their elements. */
	parts(): IFreshTextPart[] {
		return this.blocks.map(block => block.fresh ? { text: block.text, roots: block.nodes } : { text: block.text });
	}

	/**
	 * Cuts the source into top-level blocks, as the renderer's lexer does. The blocks before the
	 * last one drawn are final, so lexing starts at the last one (at the last one with text, when
	 * blank lines follow it: a list item can still go on after one). Sources the lexer does not
	 * cover exactly (link definitions it sets aside) are drawn whole.
	 */
	private split(win: CodeWindow, source: string): string[] {
		const settled: string[] = [];
		let offset = 0;
		let open = this.blocks.length - 1;
		while (open > 0 && !this.blocks[open].raw.trim()) {
			open--;
		}
		for (const block of this.blocks.slice(0, Math.max(0, open))) {
			if (!source.startsWith(block.raw, offset)) {
				settled.length = 0;
				offset = 0;
				break;
			}
			settled.push(block.raw);
			offset += block.raw.length;
		}
		const rest = source.slice(offset);
		const lexer = this.lexer(win);
		const raws = lexer.lexer(rest, { ...lexer.defaults, gfm: true }).map(token => token.raw);
		let covered = 0;
		for (const raw of raws) {
			covered += raw.length;
		}
		if (covered !== rest.length) {
			return [source];
		}
		return [...settled, ...raws];
	}

	private lexer(win: CodeWindow): marked.Marked {
		const extensions = agentMarkedExtensions(win);
		// KaTeX loads lazily: once it is there, lex with it as the renderer does.
		if (this.lexerFor?.extensions !== extensions.length) {
			this.lexerFor = { extensions: extensions.length, instance: new marked.Marked(...extensions) };
		}
		return this.lexerFor.instance;
	}
}

interface IMarkdownChunk {
	readonly raw: string;
	readonly element: HTMLElement;
	readonly store: DisposableStore;
}

/**
 * The markdown of a reply that is still streaming. Re-rendering the whole text on every frame
 * re-parsed and re-sanitized everything already shown, so the cost of a frame grew with the
 * reply. The text is cut into top-level pieces (`splitMarkdownChunks`); pieces that did not change
 * keep their DOM, and only the changed tail (usually the paragraph being written) is rendered
 * again. Each piece is a `display: contents` box, so spacing matches a single rendered block.
 */
export class StreamingMarkdownView implements IDisposable {

	readonly element: HTMLElement;
	private readonly markdown: HTMLElement;
	private chunks: IMarkdownChunk[] = [];
	private text: string | undefined;
	/** One numbering for the reply's footnotes, so a note rendered in a later piece keeps its number. */
	private readonly footnotes = new Map<string, number>();

	constructor(className = 'volt-agent-reply') {
		this.element = $(`.${className}`);
		this.markdown = append(this.element, $('.rendered-markdown.volt-agent-markdown.volt-agent-searchable.volt-md-chunked'));
	}

	update(text: string, ctx: IBlockRenderContext): void {
		if (text === this.text) {
			return;
		}
		this.text = text;
		const pieces = splitMarkdownChunks(text);
		let keep = 0;
		while (keep < this.chunks.length && keep < pieces.length && this.chunks[keep].raw === pieces[keep]) {
			keep++;
		}
		for (const chunk of this.chunks.splice(keep)) {
			chunk.element.remove();
			chunk.store.dispose();
		}
		for (let i = keep; i < pieces.length; i++) {
			const store = new DisposableStore();
			const element = renderMarkdownElement(getWindow(this.markdown), linkifyPreviewUrls(normalizeMathDelimiters(pieces[i])), { ...ctx, store }, this.footnotes);
			element.classList.add('volt-md-chunk');
			this.markdown.appendChild(element);
			this.chunks.push({ raw: pieces[i], element, store });
		}
	}

	dispose(): void {
		for (const chunk of this.chunks) {
			chunk.store.dispose();
		}
		this.chunks = [];
	}
}

/**
 * A code fence still streaming that a {@link LiveCodeCard} grows in place: plain code or a diff,
 * not a file card, a cited snippet or a chart fence (those are drawn whole, as the reply ends).
 */
export function isLiveCodeBlock(block: AgentBlock, ctx: IBlockRenderContext): block is ICodeBlock {
	return block.type === 'code' && block.status === 'streaming' && ctx.streaming !== false && isLiveCodeFence(block.language, block.path)
		&& !fenceChartSpec(block.language, block.code, true);
}

export function newLiveCodeCard(ctx: IBlockRenderContext, store: DisposableStore): LiveCodeCard {
	return new LiveCodeCard({ ...codeCardOptions(ctx), store, streaming: true });
}

export function updateLiveCodeCard(card: LiveCodeCard, block: ICodeBlock, ctx: IBlockRenderContext): void {
	card.update(block.language, block.code, { ...codeCardOptions(ctx), streaming: true });
}

/** A ```mermaid block drawn as a diagram (an xychart draws as a Volt chart instead). */
export function isDiagramBlock(block: AgentBlock): block is IMermaidBlock {
	return block.type === 'mermaid' && !isMermaidXyChart(block.source);
}

export function mermaidOptions(ctx: IBlockRenderContext): IMermaidOptions {
	return { ...codeCardOptions(ctx), onExpand: ctx.onExpandDiagram };
}

function renderMarkdownBlock(parent: HTMLElement, block: IMarkdownBlock, ctx: IBlockRenderContext): void {
	const wrap = append(parent, $('.volt-agent-block.markdown'));
	renderMarkdownInto(wrap, block.content, ctx);
}

function renderCodeBlock(parent: HTMLElement, block: ICodeBlock, ctx: IBlockRenderContext): void {
	if (fenceChartSpec(block.language, block.code, block.status === 'streaming')) {
		// ```volt-chart: the chart itself (a skeleton while its JSON streams in).
		renderFenceChart(append(parent, $('.volt-agent-block.volt-agent-fence-chart')), block.language, block.code, ctx, block.status === 'streaming');
		return;
	}
	const wrap = append(parent, $('.volt-agent-block.code'));
	// A whole file the reply shows ("Grok created src/array.js:") reads as that file, the way an
	// edit is drawn. Streaming fences stay code cards: the file card is a diff editor per frame.
	if (block.path && block.status !== 'streaming') {
		wrap.classList.add('file');
		renderFileChangeBlock(wrap, {
			id: block.id,
			type: 'file',
			status: block.status,
			path: block.path,
			verb: 'Created',
			original: '',
			modified: block.code.replace(/\n$/, '') + '\n',
			expanded: true,
		}, ctx, 'card');
		return;
	}
	renderCodeCard(wrap, block.language, block.code, { ...codeCardOptions(ctx), streaming: block.status === 'streaming' });
}

function isExpanded(block: { id: string; expanded?: boolean }, ctx: IBlockRenderContext): boolean {
	return ctx.blockState[block.id]?.expanded ?? !!block.expanded;
}

function svgEl(host: HTMLElement, tag: string): SVGElement {
	return host.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
}

function appendTerminalToggleIcon(parent: HTMLElement): void {
	const icon = append(parent, $('span.volt-agent-term-icon'));
	icon.setAttribute('aria-hidden', 'true');

	const prompt = svgEl(icon, 'svg');
	prompt.setAttribute('viewBox', '0 0 24 24');
	prompt.setAttribute('fill', 'none');
	prompt.setAttribute('class', 'volt-agent-term-icon-prompt');
	for (const d of ['m4 17 6-6-6-6', 'M12 19h8']) {
		const path = svgEl(icon, 'path');
		path.setAttribute('d', d);
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', '1.5');
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
		prompt.appendChild(path);
	}
	icon.appendChild(prompt);

	const arrow = svgEl(icon, 'svg');
	arrow.setAttribute('viewBox', '0 0 7 16');
	arrow.setAttribute('class', 'volt-agent-term-icon-arrow');
	const arrowPath = svgEl(icon, 'path');
	arrowPath.setAttribute('fill', 'currentColor');
	arrowPath.setAttribute('d', 'M1.5 13a.47.47 0 0 1-.35-.15c-.2-.2-.2-.51 0-.71L5.3 7.99L1.15 3.85c-.2-.2-.2-.51 0-.71s.51-.2.71 0l4.49 4.51c.2.2.2.51 0 .71l-4.5 4.49c-.1.1-.23.15-.35.15');
	arrow.appendChild(arrowPath);
	icon.appendChild(arrow);
}

function renderTerminalBlock(parent: HTMLElement, block: ITerminalBlock, ctx: IBlockRenderContext): void {
	const expanded = isExpanded(block, ctx);
	const wrap = append(parent, $('.volt-agent-block.terminal'));
	const live = block.status === 'streaming' && ctx.streaming !== false;
	wrap.classList.toggle('expanded', expanded);
	wrap.classList.toggle('streaming', live);

	const bar = append(wrap, $('.volt-agent-term-bar'));
	const header = append(bar, $('button.volt-agent-term-header')) as HTMLButtonElement;
	header.setAttribute('aria-expanded', String(expanded));
	appendTerminalToggleIcon(header);
	const headline = append(header, $('span.volt-agent-term-headline'));
	const titleText = humanTerminalTitle(block.title, block.command);
	const labels = terminalCommandLabels(block.command);
	const labelText = labels.join(', ');
	const showLabels = !!labelText && !titleText.toLowerCase().includes(labelText.toLowerCase()) && titleText.toLowerCase() !== (labels[0] ?? '').toLowerCase();
	if (live) {
		headline.classList.add('shimmer');
		const text = showLabels ? `${titleText} ${labelText}` : titleText;
		headline.textContent = text;
		// The highlight is a copy of the text in a band that slides by transform alone (agentEditor.css),
		// so a running command repaints nothing per frame. The copy counter-slides to stay on the text.
		const sweep = append(headline, $('span.volt-agent-term-sweep'));
		sweep.setAttribute('aria-hidden', 'true');
		const copy = append(sweep, $('span.volt-agent-term-sweep-text'));
		copy.textContent = text;
		lockAnimationPhase(sweep, TERMINAL_SWEEP_MS);
		lockAnimationPhase(copy, TERMINAL_SWEEP_MS);
	} else {
		const title = append(headline, $('span.volt-agent-term-title.volt-agent-searchable'));
		title.textContent = titleText;
		if (showLabels) {
			const meta = append(headline, $('code.volt-agent-term-cmds.volt-agent-searchable'));
			meta.textContent = labelText;
		}
	}
	const setExpanded = (next: boolean) => {
		wrap.classList.toggle('expanded', next);
		header.setAttribute('aria-expanded', String(next));
		ctx.blockState[block.id] = { expanded: next };
		block.expanded = next;
		// The card changed height in place: the thread re-reads its scroll height this frame.
		ctx.onScroll();
	};
	if (ctx.onTerminalMenu) {
		const menuBtn = append(bar, $('button.volt-agent-term-menu')) as HTMLButtonElement;
		setAgentTooltip(menuBtn, localize('voltAgent.terminalMenu', "Command options"));
		menuBtn.setAttribute('aria-label', menuBtn.title);
		menuBtn.setAttribute('aria-haspopup', 'menu');
		menuBtn.appendChild(renderIcon(Codicon.ellipsis));
		ctx.store.add(addDisposableListener(menuBtn, 'mousedown', e => e.stopPropagation()));
		ctx.store.add(addDisposableListener(menuBtn, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			ctx.onTerminalMenu!(menuBtn, block.command);
		}));
	}
	if (live) {
		header.setAttribute('aria-busy', 'true');
	}

	ctx.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		setExpanded(!wrap.classList.contains('expanded'));
	}));

	if (!block.command && !block.output) {
		return;
	}

	// For the bar's corners (agentEditor.css): a :has(.volt-agent-term-body) on the block restyled it as output streamed in.
	wrap.classList.add('has-term-body');
	const body = append(wrap, $('.volt-agent-term-body'));
	const clip = append(body, $('.volt-agent-term-output-clip'));
	// Terminal output never scrolls on its own: collapsed, the clip aligns the output to its bottom
	// edge, so the tail shows with nothing to measure or pin (agentEditor.css); expanded shows all of it.
	const content = append(clip, $('.volt-agent-term-output-scroll'));
	if (block.command) {
		const cmd = append(content, $('div.volt-agent-term-command.volt-agent-searchable'));
		const dollar = append(cmd, $('span.prompt'));
		dollar.textContent = '$';
		appendHighlightedShell(cmd, block.command);
	}
	if (block.output) {
		const out = append(content, $('pre.volt-agent-term-output.volt-agent-searchable'));
		out.textContent = block.output.replace(/[\r\n]+$/, '');
	}
	observeTerminalClamp(wrap, clip, content, ctx.store);
}

/** One period of the running command's headline sweep (agentEditor.css). */
const TERMINAL_SWEEP_MS = 900;

/**
 * Starts an infinite animation on a newly drawn element in phase with the page clock, so an element
 * redrawn mid-stream picks up where its predecessor was instead of restarting (spinners, shimmers).
 */
export function lockAnimationPhase(el: HTMLElement, durationMs: number): void {
	el.style.animationDelay = `${-Math.round(getWindow(el).performance.now() % durationMs)}ms`;
}

interface IClampTarget {
	readonly wrap: HTMLElement;
	readonly clip: HTMLElement;
	readonly content: HTMLElement;
}

const clampObservers = new WeakMap<Window, ResizeObserver>();
const clampTargets = new WeakMap<Element, IClampTarget>();
const clampHeights = new WeakMap<Element, number>();

/**
 * Marks a terminal card `clamped` while its output is taller than the collapsed clip (the fade at
 * the top). One observer serves every card in the window and reads sizes from its entries, so no
 * card forces a layout, and nothing runs while the sizes hold still.
 */
function observeTerminalClamp(wrap: HTMLElement, clip: HTMLElement, content: HTMLElement, store: DisposableStore): void {
	const win = getWindow(wrap);
	let observer = clampObservers.get(win);
	if (!observer) {
		observer = new win.ResizeObserver(entries => {
			const changed = new Set<IClampTarget>();
			for (const entry of entries) {
				clampHeights.set(entry.target, entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
				const target = clampTargets.get(entry.target);
				if (target) {
					changed.add(target);
				}
			}
			for (const target of changed) {
				const visible = clampHeights.get(target.clip) ?? 0;
				const full = clampHeights.get(target.content) ?? 0;
				target.wrap.classList.toggle('clamped', visible > 0 && full > visible + 2);
			}
		});
		clampObservers.set(win, observer);
	}
	const target: IClampTarget = { wrap, clip, content };
	clampTargets.set(clip, target);
	clampTargets.set(content, target);
	observer.observe(clip);
	observer.observe(content);
	const watching = observer;
	store.add(toDisposable(() => {
		watching.unobserve(clip);
		watching.unobserve(content);
	}));
}

function renderToolBlock(parent: HTMLElement, block: IToolBlock, ctx: IBlockRenderContext): void {
	const expanded = isExpanded(block, ctx);
	const wrap = append(parent, $('.volt-agent-block.tool'));
	wrap.classList.toggle('expanded', expanded);
	const header = append(wrap, $('button.volt-agent-term-header')) as HTMLButtonElement;
	const chevron = append(header, $('span.volt-agent-term-chevron'));
	chevron.appendChild(renderIcon(expanded ? Codicon.chevronDown : Codicon.chevronRight));
	const title = append(header, $('span.volt-agent-term-title.volt-agent-searchable'));
	title.textContent = friendlyToolTitle(block.title || block.name) ?? (block.title || block.name);
	bindPathOpen(title, parseFileTarget(block.input, block.title, block.name), ctx);
	ctx.store.add(addDisposableListener(header, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		ctx.onToggle(block.id);
	}));
	if (!expanded) {
		return;
	}
	const body = append(wrap, $('.volt-agent-term-body'));
	if (block.input) {
		const input = append(body, $('pre.volt-agent-term-command.volt-agent-searchable'));
		input.textContent = block.input;
	}
	if (block.output) {
		const out = append(body, $('pre.volt-agent-term-output.volt-agent-searchable'));
		out.textContent = block.output;
	}
}

export function renderFileChangesPart(parent: HTMLElement, part: Extract<ThreadPart, { kind: 'changes' }>, ctx: IBlockRenderContext, streaming: boolean): void {
	const style = resolveDiffStyle(ctx, part.files.length, part.additions, part.deletions);
	if (style === 'card') {
		renderFileChangeList(parent, part, ctx, style);
		return;
	}

	const section = append(parent, $('.volt-agent-changes-group'));
	if (streaming) {
		const status = append(section, $('div.volt-agent-activity-progress.shimmer'));
		status.textContent = fileChangeGroupTitle(part.files.length, part.commands.length, part.additions, part.deletions);
		renderFileChangeList(section, part, ctx, style);
		return;
	}

	const expanded = ctx.blockState[part.id]?.expanded ?? false;
	const stats = formatChangeStats(part.additions, part.deletions);
	const labelText = fileChangeGroupTitle(part.files.length, part.commands.length, 0, 0);

	const toggle = append(section, $('button.volt-agent-changes-toggle')) as HTMLButtonElement;
	toggle.classList.toggle('expanded', expanded);
	const label = append(toggle, $('span.volt-agent-activity-label'));
	label.textContent = labelText;
	const counts = append(toggle, $('span.volt-file-preview-stats'));
	if (stats.added) {
		append(counts, $('span.volt-file-preview-add')).textContent = stats.added;
	}
	if (stats.removed) {
		append(counts, $('span.volt-file-preview-del')).textContent = stats.removed;
	}
	const chevron = append(toggle, $('span.volt-agent-activity-chevron'));
	chevron.appendChild(renderIcon(expanded ? Codicon.chevronDown : Codicon.chevronRight));
	ctx.store.add(addDisposableListener(toggle, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		ctx.onToggle(part.id);
	}));
	if (!expanded) {
		return;
	}
	renderFileChangeList(section, part, ctx, style);
}

function renderFileChangeList(parent: HTMLElement, part: Extract<ThreadPart, { kind: 'changes' }>, ctx: IBlockRenderContext, style: FileChangeDiffStyle): void {
	const list = append(parent, $(style === 'card' ? '.volt-agent-changes-files.cards' : '.volt-agent-changes-files'));
	for (const file of part.files) {
		renderFileChangeBlock(list, file, ctx, style);
	}
	for (const command of part.commands) {
		renderTerminalBlock(parent, command, ctx);
	}
}

function renderFileChangeBlock(parent: HTMLElement, block: IFileChangeBlock, ctx: IBlockRenderContext, style = resolveDiffStyle(ctx)): void {
	const preview = ctx.instantiationService.createInstance(FileChangePreview);
	ctx.store.add(preview);
	parent.appendChild(preview.element);
	preview.setInput(fileChangeSource(block), {
		style,
		expanded: isExpanded(block, ctx),
		reviewExpanded: false,
		openOnClick: true,
		onToggle: () => ctx.onToggle(block.id),
		onOpen: (resource, startLine, endLine) => ctx.onOpenPath?.(block.path || resource.fsPath, startLine, endLine),
	});
}

function resolveDiffStyle(ctx: IBlockRenderContext, files?: number, additions?: number, deletions?: number): FileChangeDiffStyle {
	return ctx.diffStyle ?? chooseFileChangeDiffStyle({
		surface: 'sidebar',
		files,
		additions,
		deletions,
	});
}

function renderTableBlock(parent: HTMLElement, block: ITableBlock, ctx: IBlockRenderContext): void {
	// The column header sticks below the pinned sent card while a long table scrolls past (see wrapMarkdownTables).
	const wrap = append(parent, $('.volt-agent-block.table.volt-agent-table-wrap.volt-md-sticky-card'));
	if (block.caption) {
		const caption = append(wrap, $('div.volt-agent-table-caption.volt-agent-searchable'));
		caption.textContent = block.caption;
	}
	const table = append(wrap, $('table.volt-agent-table'));
	const thead = append(table, $('thead.volt-md-sticky-head'));
	const headRow = append(thead, $('tr'));
	for (const header of block.headers) {
		const kind = classifyTableCell(header, header);
		const th = append(headRow, $(`th.${kind}`));
		const label = append(th, $('span.volt-agent-searchable'));
		label.textContent = stripCellMarkup(header);
	}
	const tbody = append(table, $('tbody'));
	for (const row of block.rows) {
		const tr = append(tbody, $('tr'));
		for (const [index, cell] of row.entries()) {
			const kind = classifyTableCell(cell, block.headers[index]);
			const td = append(tr, $(`td.${kind}`));
			const raw = stripCellMarkup(cell);
			if (kind === 'file') {
				const pill = append(td, $('span.volt-agent-path-pill.volt-agent-searchable'));
				pill.textContent = raw;
				bindPathOpen(pill, parseFileTarget(raw), ctx);
			} else {
				const span = append(td, $('span.volt-agent-searchable'));
				span.textContent = raw;
			}
		}
	}
	balanceTableColumns(table as HTMLTableElement);
	attachTableCopyControls(wrap, ctx);
}

function renderListBlock(parent: HTMLElement, block: IListBlock, ctx: IBlockRenderContext): void {
	const wrap = append(parent, $(`.volt-agent-block.list.volt-agent-list`));
	const list = append(wrap, $(block.ordered ? 'ol' : 'ul'));
	for (const item of block.items) {
		const li = append(list, $('li.volt-agent-searchable'));
		if (/[*_`\[]/.test(item)) {
			renderMarkdownInto(li, item, ctx, 'volt-agent-list-item');
		} else {
			li.textContent = item;
		}
	}
}

function renderCardsBlock(parent: HTMLElement, block: ICardsBlock, ctx: IBlockRenderContext): void {
	const wrap = append(parent, $('.volt-agent-block.cards.volt-agent-cards'));
	for (const item of block.items) {
		const card = append(wrap, $('.volt-agent-card'));
		const title = append(card, $('.volt-agent-card-title.volt-agent-searchable'));
		title.textContent = item.title;
		if (item.meta) {
			const meta = append(card, $('.volt-agent-card-meta.volt-agent-searchable'));
			meta.textContent = item.meta;
		}
		renderMarkdownInto(card, item.body, ctx, 'volt-agent-card-body');
	}
}

/** The native loop's bar list, drawn by the chart engine as a ranked chart. */
function renderChartBlock(parent: HTMLElement, block: IChartBlock, ctx: IBlockRenderContext): void {
	const wrap = append(parent, $('.volt-agent-block.chart.volt-agent-chart.engine'));
	const spec = {
		type: 'ranked',
		title: block.title,
		unit: block.unit ? { suffix: block.unit } : undefined,
		limit: 20,
		data: block.labels.map((label, index) => ({ label, value: block.values[index] ?? 0 })),
	};
	mountChart(wrap, `${block.id}:${block.labels.length}:${block.values.join(',')}`, spec, ctx);
}

function renderErrorBlock(parent: HTMLElement, block: IErrorBlock): void {
	const wrap = append(parent, $('.volt-agent-block.error.volt-agent-searchable'));
	wrap.textContent = block.message;
}

/**
 * Whether an approval's reason only repeats what it asks for: `ls -la`, "Execute `ls -la`",
 * "Run: ls -la". Agents (Grok, Cursor) send those; the card already shows the command.
 */
function restatesResource(reason: string, resource: string): boolean {
	const squash = (text: string) => text.replace(/`/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
	const said = squash(reason).replace(/^(?:execute|executing|run|running|allow|approve)(?:\s+command)?\s*:?\s*/, '');
	const asked = squash(resource);
	return !said || said === asked || (said.length > 12 && asked.includes(said)) || (asked.length > 12 && said.includes(asked));
}

/** Approval cards that already faded in, by block id (bounded). */
const shownApprovals = new Set<string>();
const SHOWN_APPROVALS_MAX = 500;

function renderApprovalBlock(parent: HTMLElement, block: IApprovalBlock, ctx: IBlockRenderContext): void {
	if (block.action === 'question' && !block.blocked) {
		renderQuestionBlock(parent, block, ctx);
		return;
	}
	const wrap = append(parent, $('.volt-agent-block.approval'));
	// The card fades in once; drawn again (a decision, a redraw of its exchange) it just appears.
	if (shownApprovals.has(block.id)) {
		wrap.classList.add('shown');
	} else {
		shownApprovals.add(block.id);
		if (shownApprovals.size > SHOWN_APPROVALS_MAX) {
			const oldest = shownApprovals.values().next().value;
			if (oldest !== undefined) {
				shownApprovals.delete(oldest);
			}
		}
	}
	if (block.blocked) {
		wrap.classList.add('blocked');
	}
	if (block.decision) {
		wrap.classList.add(block.decision);
	}
	const isCommand = block.action === 'shell' || block.action === 'git';
	// Cursor's ACP titles wrap the command in backticks (`node --test`).
	const unquote = (text: string) => text.trim().replace(/^`+([^`][\s\S]*?)`+$/, '$1').trim();
	// A tool waiting for approval reads in words ("Use tool: Create issue"), not `mcp__github__create_issue`.
	const resource = isCommand ? unquote(block.resource) : block.action === 'mcp' ? friendlyToolTitle(block.resource) ?? block.resource.trim() : block.resource.trim();
	const reason = block.reason?.trim() && !block.blocked && !restatesResource(block.reason, resource) ? block.reason.trim() : undefined;
	if (isCommand && resource) {
		// A command waiting to run reads as the terminal it will run in, highlighted, with
		// Skip / Always Run / Run under it.
		wrap.classList.add('command');
		renderTerminalBlock(wrap, { id: `${block.id}-command`, type: 'terminal', status: 'complete', command: resource, output: '', expanded: true }, ctx);
		if (block.blocked) {
			append(wrap, $('.volt-approval-reason')).textContent = localize('voltAgent.access.blockedCommand', "Blocked");
		} else if (reason) {
			append(wrap, $('.volt-approval-reason')).textContent = reason;
		}
	} else {
		// Cursor's approval card: one "Edit: src/a.ts" line, then Skip / Always Allow / Allow.
		// A long or multi-line resource moves into a mono block below instead of repeating in the line.
		const body = append(wrap, $('.volt-approval-body'));
		const line = append(body, $('.volt-approval-line'));
		const action = append(line, $('span.volt-approval-action'));
		const verb = block.blocked ? localize('voltAgent.access.blockedColon', "Blocked:") : approvalVerb(block.action);
		const expanded = resource.includes('\n') || resource.length > 72;
		const inline = expanded ? reason : resource;
		action.textContent = inline ? verb : verb.replace(/:\s*$/, '');
		if (inline) {
			const detail = append(line, $('span.volt-approval-detail.volt-agent-searchable'));
			detail.textContent = inline.split('\n')[0];
			setAgentTooltip(detail, inline);
		}
		if (expanded) {
			append(body, $('pre.volt-approval-resource.volt-agent-searchable')).textContent = resource;
		} else if (reason) {
			append(body, $('.volt-approval-reason')).textContent = reason;
		}
	}
	const footer = append(wrap, $('.volt-approval-footer'));
	if (block.blocked) {
		append(footer, $('span.volt-approval-status')).textContent = localize('voltAgent.access.blockedBy', "Blocked by {0}", block.policySource ?? 'policy');
		return;
	}
	if (block.decision) {
		append(footer, $('span.volt-approval-status')).textContent = block.decision === 'allow'
			? localize('voltAgent.access.allowed', "Allowed {0}", block.scope === 'always' ? (block.alwaysForChat ? localize('voltAgent.access.forChat', "for this chat") : localize('voltAgent.access.always', "always")) : localize('voltAgent.access.once', "once"))
			: localize('voltAgent.access.denied', "Denied");
		return;
	}
	const shell = isCommand;
	const skip = append(footer, $('button.volt-approval-btn.text')) as HTMLButtonElement;
	skip.textContent = localize('voltAgent.access.skip', "Skip");
	const always = append(footer, $('button.volt-approval-btn.secondary')) as HTMLButtonElement;
	always.textContent = block.alwaysForChat ? localize('voltAgent.access.allowForChat', "Allow for This Chat") : shell ? localize('voltAgent.access.alwaysRun', "Always Run") : localize('voltAgent.access.alwaysAllowShort', "Always Allow");
	setAgentTooltip(always, block.alwaysForChat ? localize('voltAgent.access.allowForChatTooltip', "Allow this for the rest of this chat") : localize('voltAgent.access.allowAlways', "Always allow {0}", block.pattern || block.resource));
	const once = append(footer, $('button.volt-approval-btn.primary')) as HTMLButtonElement;
	append(once, $('span')).textContent = shell ? localize('voltAgent.access.run', "Run") : localize('voltAgent.access.allow', "Allow");
	// allow-any-unicode-next-line
	append(once, $('span.volt-approval-kbd')).textContent = '⏎';
	const decide = (effect: 'allow' | 'deny', scope: AccessDecisionScope) => {
		ctx.onAccessDecision?.(block.requestId, effect, scope, block.pattern);
	};
	// A destructive command is confirmed each time: there is no "always" to offer.
	always.hidden = !!block.destructive;
	ctx.store.add(addDisposableListener(once, 'click', e => {
		e.preventDefault();
		decide('allow', 'once');
	}));
	ctx.store.add(addDisposableListener(always, 'click', e => {
		e.preventDefault();
		// "Allow for This Chat" on a flow card is kept in the grant store (P4): only the user's own click counts (G.7).
		if (block.alwaysForChat && !e.isTrusted) {
			return;
		}
		decide('allow', 'always');
	}));
	ctx.store.add(addDisposableListener(skip, 'click', e => {
		e.preventDefault();
		decide('deny', 'once');
	}));
	// Enter runs it, as in Cursor, while focus is in the card.
	wrap.tabIndex = -1;
	ctx.store.add(addDisposableListener(wrap, 'keydown', e => {
		if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
			e.preventDefault();
			decide('allow', 'once');
		}
	}));
}

function approvalVerb(action: string): string {
	switch (action) {
		case 'edit':
			return localize('voltAgent.access.editColon', "Edit:");
		case 'read':
			return localize('voltAgent.access.readColon', "Read:");
		case 'shell':
		case 'git':
			return localize('voltAgent.access.runColon', "Run command:");
		case 'mcp':
			return localize('voltAgent.access.mcpColon', "Use tool:");
		default:
			return localize('voltAgent.access.permissionColon', "Allow:");
	}
}

/**
 * An agent's plan waiting for approval, or a question for the user. It reads as the plan
 * itself with Build / Keep planning, not as a permission prompt.
 */
function renderQuestionBlock(parent: HTMLElement, block: IApprovalBlock, ctx: IBlockRenderContext): void {
	const plan = /plan/i.test(block.reason ?? '') || /^\s*#/.test(block.resource);
	const wrap = append(parent, $('.volt-agent-block.approval.question'));
	if (block.decision) {
		wrap.classList.add(block.decision);
	}
	append(wrap, $('.volt-agent-approval-title')).textContent = plan
		? localize('voltAgent.plan.ready', "Plan ready")
		: block.reason || localize('voltAgent.question', "Question");
	const body = append(wrap, $('.volt-agent-approval-plan'));
	renderMarkdownInto(body, block.resource, ctx);
	if (block.decision) {
		append(wrap, $('.volt-agent-approval-status')).textContent = block.decision === 'allow'
			? (plan ? localize('voltAgent.plan.building', "Building") : localize('voltAgent.question.yes', "Approved"))
			: (plan ? localize('voltAgent.plan.kept', "Kept planning") : localize('voltAgent.question.no', "Declined"));
		return;
	}
	const actions = append(wrap, $('.volt-agent-approval-actions'));
	const build = append(actions, $('button.volt-agent-approval-btn.primary')) as HTMLButtonElement;
	build.textContent = plan ? localize('voltAgent.plan.build', "Build") : localize('voltAgent.question.approve', "Approve");
	const keep = append(actions, $('button.volt-agent-approval-btn.deny')) as HTMLButtonElement;
	keep.textContent = plan ? localize('voltAgent.plan.keepPlanning', "Keep planning") : localize('voltAgent.question.decline', "Decline");
	ctx.store.add(addDisposableListener(build, 'click', e => {
		e.preventDefault();
		ctx.onAccessDecision?.(block.requestId, 'allow', 'once');
		if (plan) {
			ctx.onBuildPlan?.();
		}
	}));
	ctx.store.add(addDisposableListener(keep, 'click', e => {
		e.preventDefault();
		ctx.onAccessDecision?.(block.requestId, 'deny', 'once');
	}));
}

function wrapMarkdownTables(root: HTMLElement, ctx: IBlockRenderContext): void {
	for (const table of root.querySelectorAll('table')) {
		if (table.closest('.volt-agent-table-wrap')) {
			continue;
		}
		const wrap = document.createElement('div');
		// `volt-md-sticky-card` / `-head`: the column header of a long table sticks below the pinned sent
		// card, like a code card's header (AgentThreadView.syncStuckTurns; a table too wide to fit scrolls
		// sideways instead and keeps its header in place).
		wrap.className = 'volt-agent-table-wrap volt-md-sticky-card';
		table.replaceWith(wrap);
		wrap.appendChild(table);
		table.querySelector(':scope > thead')?.classList.add('volt-md-sticky-head');
		table.classList.add('volt-agent-table');
		if (isHTMLElement(table) && table.tagName === 'TABLE') {
			const htmlTable = table as HTMLTableElement;
			pruneEmptyTableColumns(htmlTable);
			decorateTableColumns(htmlTable);
			balanceTableColumns(htmlTable);
			attachTableCopyControls(wrap, ctx);
		}
	}
}

export function tableElementToPlainText(table: HTMLTableElement): string {
	return [...table.rows]
		.map(row => [...row.cells].map(cell => cellCopyText(cell)).join('\t'))
		.join('\n');
}

export function tableElementToMarkdown(table: HTMLTableElement): string {
	const rows = [...table.rows];
	if (!rows.length) {
		return '';
	}
	const escape = (value: string) => value.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim();
	const lines: string[] = [];
	for (let index = 0; index < rows.length; index++) {
		const cells = [...rows[index].cells].map(cell => escape(cellCopyText(cell)));
		lines.push(`| ${cells.join(' | ')} |`);
		if (index === 0 && table.tHead) {
			lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
		}
	}
	return lines.join('\n');
}

function cellCopyText(cell: HTMLTableCellElement): string {
	const content = cell.querySelector(':scope > .volt-agent-table-cell > .volt-agent-table-cell-content');
	return (content?.textContent ?? cell.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Two overlapping rounded squares: the same copy glyph as Copy Message and code cards. */
const TABLE_COPY_ICON_PATH = 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2';
const TABLE_CHECK_ICON_PATH = 'M20 6 9 17l-5-5';

export function createTableCopyIcon(width = 10, height = 12, extraClass = 'copy-table'): HTMLElement {
	const el = $(`span.volt-agent-svg-icon.${extraClass}`);
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', TABLE_COPY_ICON_PATH);
	path.setAttribute('fill', 'none');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.5');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

export function createTableCheckIcon(width = 10, height = 12, extraClass = 'copy-table-check'): HTMLElement {
	const el = $(`span.volt-agent-svg-icon.${extraClass}`);
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', TABLE_CHECK_ICON_PATH);
	path.setAttribute('fill', 'none');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

export function flashCopyIconSuccess(slot: HTMLElement, win: Window, restoreIcon: () => HTMLElement, durationMs = 1400): void {
	slot.classList.add('copied');
	slot.replaceChildren(createTableCheckIcon(10, 12, 'copy-table-check'));
	win.setTimeout(() => {
		slot.classList.remove('copied');
		slot.replaceChildren(restoreIcon());
	}, durationMs);
}

function ensureTableShell(wrap: HTMLElement): HTMLElement {
	const parent = wrap.parentElement;
	if (parent?.classList.contains('volt-agent-table-shell')) {
		return parent;
	}
	const shell = wrap.ownerDocument.createElement('div');
	shell.className = 'volt-agent-table-shell';
	wrap.parentNode?.insertBefore(shell, wrap);
	shell.appendChild(wrap);
	return shell;
}

function attachTableCopyControls(wrap: HTMLElement, ctx: IBlockRenderContext): void {
	if (wrap.dataset.tableCopyControls === '1') {
		return;
	}
	if (!ctx.onCopyText && !ctx.onTableCopyMenu) {
		return;
	}
	const table = wrap.querySelector('table');
	if (!isHTMLElement(table) || table.tagName !== 'TABLE') {
		return;
	}
	wrap.dataset.tableCopyControls = '1';
	if (ctx.onCopyText) {
		for (const cell of table.querySelectorAll('th, td')) {
			if (isHTMLElement(cell) && (cell.tagName === 'TD' || cell.tagName === 'TH')) {
				enhanceTableCell(cell as HTMLTableCellElement, ctx);
			}
		}
	}
	if (!ctx.onTableCopyMenu) {
		return;
	}
	const shell = ensureTableShell(wrap);
	const actions = append(shell, $('.volt-agent-table-actions'));
	const trigger = append(actions, $('button.volt-agent-table-copy-trigger')) as HTMLButtonElement;
	trigger.type = 'button';
	trigger.setAttribute('aria-haspopup', 'menu');
	// The visible label says it; a title would show "Copy Table" a second time on hover.
	trigger.setAttribute('aria-label', localize('voltAgent.tableCopyMenu', "Copy Table"));
	const iconSlot = append(trigger, $('span.volt-agent-table-copy-icon'));
	iconSlot.appendChild(createTableCopyIcon(10, 12, 'copy-table'));
	append(trigger, $('span.volt-agent-table-copy-label')).textContent = localize('voltAgent.tableCopyTable', "Copy Table");
	ctx.store.add(addDisposableListener(trigger, 'mousedown', e => e.stopPropagation()));
	ctx.store.add(addDisposableListener(trigger, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		ctx.onTableCopyMenu!(trigger, tableElementToPlainText(table), tableElementToMarkdown(table));
	}));
}

function enhanceTableCell(cell: HTMLTableCellElement, ctx: IBlockRenderContext): void {
	if (cell.querySelector(':scope > .volt-agent-table-cell')) {
		return;
	}
	const shell = cell.ownerDocument.createElement('div');
	shell.className = 'volt-agent-table-cell';
	const content = cell.ownerDocument.createElement('div');
	content.className = 'volt-agent-table-cell-content';
	while (cell.firstChild) {
		content.appendChild(cell.firstChild);
	}
	shell.appendChild(content);
	cell.appendChild(shell);
	if (!ctx.onCopyText) {
		return;
	}
	const copyBtn = append(shell, $('button.volt-agent-table-cell-copy')) as HTMLButtonElement;
	copyBtn.type = 'button';
	copyBtn.title = localize('voltAgent.tableCopyCell', "Copy cell");
	copyBtn.setAttribute('aria-label', copyBtn.title);
	const iconSlot = append(copyBtn, $('span.volt-agent-table-cell-copy-icon'));
	iconSlot.appendChild(createTableCopyIcon(10, 11, 'copy-table-cell'));
	ctx.store.add(addDisposableListener(copyBtn, 'mousedown', e => e.stopPropagation()));
	ctx.store.add(addDisposableListener(copyBtn, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		const text = cellCopyText(cell);
		if (!text) {
			return;
		}
		ctx.onCopyText!(text);
		flashCopyIconSuccess(iconSlot, getWindow(cell), () => createTableCopyIcon(10, 11, 'copy-table-cell'));
	}));
}

function pruneEmptyTableColumns(table: HTMLTableElement): void {
	const rows = [...table.rows];
	if (!rows.length) {
		return;
	}
	const colCount = Math.max(...rows.map(row => row.cells.length));
	for (let col = colCount - 1; col >= 0; col--) {
		if (rows.every(row => !(row.cells[col]?.textContent ?? '').trim())) {
			for (const row of rows) {
				row.cells[col]?.remove();
			}
		}
	}
}

function decorateTableColumns(table: HTMLTableElement): void {
	const headerRow = table.tHead?.rows[0] ?? table.rows[0];
	const headers = headerRow ? [...headerRow.cells].map(cell => cell.textContent ?? '') : [];
	for (const row of table.rows) {
		const header = row.parentElement?.tagName === 'THEAD';
		for (const [index, cell] of [...row.cells].entries()) {
			cell.classList.add(classifyTableCell(cell.textContent ?? '', headers[index]));
			if (header) {
				cell.style.fontWeight = '500';
				for (const child of cell.querySelectorAll('.volt-agent-searchable')) {
					if (isHTMLElement(child)) {
						child.style.fontWeight = '500';
					}
				}
			}
		}
	}
}

/**
 * Short columns stay as wide as their text. The long column takes the leftover
 * width so a rank header cannot spill into the name beside it.
 */
function balanceTableColumns(table: HTMLTableElement): void {
	const rows = [...table.rows];
	if (!rows.length) {
		return;
	}
	const colCount = Math.max(...rows.map(row => row.cells.length));
	if (colCount < 1) {
		return;
	}
	const headerRow = table.tHead?.rows[0];
	const bodyRows = headerRow ? rows.filter(row => row !== headerRow) : rows;
	const stats = Array.from({ length: colCount }, (_, col) => {
		let max = 0;
		for (const row of bodyRows) {
			max = Math.max(max, (row.cells[col]?.textContent ?? '').trim().length);
		}
		const kind = `${headerRow?.cells[col]?.className ?? ''} ${bodyRows[0]?.cells[col]?.className ?? ''}`;
		return { max, rank: /\brank\b/.test(kind) };
	});
	const grow = stats.map(stat => !stat.rank && stat.max > 28);
	if (!grow.some(Boolean)) {
		let idx = stats.length - 1;
		let best = -1;
		stats.forEach((stat, i) => {
			if (!stat.rank && stat.max >= best) {
				best = stat.max;
				idx = i;
			}
		});
		grow[idx] = true;
	}
	const growCount = grow.filter(Boolean).length || 1;
	let colgroup = table.querySelector('colgroup');
	if (!colgroup) {
		colgroup = table.ownerDocument.createElement('colgroup');
		table.insertBefore(colgroup, table.firstChild);
	}
	colgroup.replaceChildren();
	for (let col = 0; col < colCount; col++) {
		const flexible = grow[col];
		const colEl = table.ownerDocument.createElement('col');
		colEl.className = flexible ? 'grow' : 'fit';
		colEl.style.width = flexible ? `${Math.floor(100 / growCount)}%` : '1%';
		colgroup.appendChild(colEl);
		for (const row of rows) {
			const cell = row.cells[col];
			if (!cell) {
				continue;
			}
			cell.classList.remove('fit', 'grow');
			cell.classList.add(flexible ? 'grow' : 'fit');
		}
	}
}

function decorateMarkdownPills(root: HTMLElement, ctx: IBlockRenderContext): void {
	for (const code of root.querySelectorAll('code')) {
		// A fenced block's code (the code card) is highlighted line by line already: as inline code it lost its line breaks.
		if (code.closest('pre, .code, .volt-md-code-host')) {
			continue;
		}
		const text = code.textContent ?? '';
		const url = extractHttpUrl(text);
		if (url) {
			code.classList.add('volt-agent-path-pill');
			if (text !== url) {
				code.textContent = url;
			}
			bindUrlOpen(code, url, ctx);
			continue;
		}
		if (isLikelyFilePath(text)) {
			code.classList.add('volt-agent-path-pill');
			bindPathOpen(code, parseFileTarget(text), ctx);
			continue;
		}
		highlightInlineCode(code, text, ctx);
	}
	for (const link of root.querySelectorAll('a')) {
		// The renderer sets title=href; the agent tooltip below (or the chip inside) says it once.
		const title = link.getAttribute('title');
		link.removeAttribute('title');
		if (link.querySelector('code')) {
			continue;
		}
		const text = (link.textContent ?? '').trim();
		const href = link.getAttribute('data-href') || link.getAttribute('href') || '';
		const url = extractHttpUrl(href) || extractHttpUrl(text);
		if (url) {
			bindUrlOpen(link, url, ctx);
		} else if (isPathLike(text) || isPathLike(href)) {
			link.classList.add('volt-agent-path-link');
			bindPathOpen(link, parseFileTarget(text) ?? parseFileTarget(href), ctx);
		}
		// An explicit markdown title (`[x](url "Title")`) still shows, styled; the default one is the href.
		if (title && title !== text && title !== href && !/^[a-z][\w+.-]*:/i.test(title) && !isPathLike(title)) {
			setAgentTooltip(link, title);
		}
	}
}

/**
 * The language inline code reads as, from its shape alone: `</body>` is HTML, `a => a.b` script,
 * `npm test` shell. Words, names and ids stay plain.
 */
export function guessInlineCodeLanguage(text: string): string | undefined {
	const code = text.trim();
	if (code.length < 2 || code.length > 240 || code.includes('\n')) {
		return undefined;
	}
	if (/^<\/?[A-Za-z][\w-]*(\s[^<>]*)?\/?>/.test(code) || /<\/[A-Za-z][\w-]*>$/.test(code)) {
		return 'html';
	}
	if (/^(\{[\s\S]*\}|\[[\s\S]*\])$/.test(code) && /["\d:]/.test(code)) {
		return 'json';
	}
	// Each selector part starts at a space, a combinator, `.` or `#`, so a run of words splits one way
	// only: with every separator optional, `git rev-parse --abbrev-ref HEAD && …` took seconds to fail.
	if (/^[.#]?[\w-]+(?:(?:\s+|\s*[>+~]\s*)[.#]?[\w-]+|[.#][\w-]+)*\s*\{[^{}]*\}$/.test(code) || /^[a-z-]+:\s*[^;]+;$/.test(code)) {
		return 'css';
	}
	if (/^(npm|npx|pnpm|yarn|bun|git|cd|ls|cat|echo|mkdir|rm|cp|mv|curl|node|python3?|pip3?|brew|make|sleep|grep|chmod|export|sudo)\s/.test(code)) {
		return 'shellscript';
	}
	if (/=>|===|!==|&&|\|\||\b(const|let|var|function|return|import|export|await|async|new|class|interface|typeof)\b|\w\([^()]*\)|\w\.\w+\(/.test(code)) {
		return 'typescript';
	}
	return undefined;
}

/** Colours inline code that reads as code, with the editor theme's token colours. */
function highlightInlineCode(code: HTMLElement, text: string, ctx: IBlockRenderContext): void {
	const language = ctx.languageService && guessInlineCodeLanguage(text);
	if (!language) {
		return;
	}
	code.classList.add('volt-agent-inline-highlight');
	highlight(ctx.languageService!, language, text).then(lines => {
		// The reply may have re-rendered or the chip changed while the tokenizer loaded.
		if (code.textContent !== text) {
			return;
		}
		// The cache keeps its nodes for the next render, so this chip gets copies.
		code.replaceChildren(...lines.flat().map(node => node.cloneNode(true)));
	}, () => { /* no tokenizer: stays plain */ });
}

function bindUrlOpen(el: HTMLElement, url: string, ctx: IBlockRenderContext): void {
	if (!ctx.onOpenUrl) {
		return;
	}
	el.classList.add('clickable');
	// A link or chip that already reads as the URL needs no tooltip repeating it.
	const text = (el.textContent ?? '').trim();
	if (text !== url && text.replace(/\/$/, '') !== url.replace(/\/$/, '')) {
		setAgentTooltip(el, url);
	} else {
		// Unless the chip is cut off with an ellipsis.
		ctx.store.add(bindTruncatedHoverTooltip(el, url));
	}
	ctx.store.add(addDisposableListener(el, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		ctx.onOpenUrl?.(url);
	}));
}

function bindPathOpen(el: HTMLElement, target: ReturnType<typeof parseFileTarget>, ctx: IBlockRenderContext): void {
	if (!target || !ctx.onOpenPath) {
		return;
	}
	el.classList.add('clickable');
	// A chip already shows its path; only a link with other words names where it goes.
	if (!(el.textContent ?? '').includes(target.path)) {
		setAgentTooltip(el, target.path);
	}
	// Where a chat offers it, a path opens a menu (open here, in the editor, in Finder); else it opens.
	const open = (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		if (ctx.onPathMenu) {
			ctx.onPathMenu(el, target.path, target.startLine, target.endLine);
		} else {
			ctx.onOpenPath?.(target.path, target.startLine, target.endLine);
		}
	};
	ctx.store.add(addDisposableListener(el, 'click', open));
	ctx.store.add(addDisposableListener(el, 'contextmenu', open));
}

const SHELL_BUILTINS = new Set([
	'.', ':', '[', 'alias', 'bg', 'bind', 'break', 'builtin', 'caller', 'cd', 'command', 'compgen',
	'complete', 'continue', 'declare', 'dirs', 'disown', 'echo', 'enable', 'eval', 'exec', 'exit',
	'export', 'false', 'fc', 'fg', 'getopts', 'hash', 'help', 'history', 'jobs', 'kill', 'let',
	'local', 'logout', 'mapfile', 'popd', 'printf', 'pushd', 'pwd', 'read', 'readarray', 'readonly',
	'return', 'set', 'shift', 'shopt', 'source', 'suspend', 'test', 'times', 'trap', 'true', 'type',
	'typeset', 'ulimit', 'umask', 'unalias', 'unset', 'wait',
]);

const SHELL_KEYWORDS = new Set([
	'case', 'coproc', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for', 'function', 'if', 'in',
	'select', 'then', 'time', 'until', 'while',
]);

type ShellTokenKind = 'cmd' | 'builtin' | 'kw' | 'flag' | 'str' | 'var' | 'op' | 'num' | 'text';

export function appendHighlightedShell(parent: HTMLElement, command: string): void {
	const doc = parent.ownerDocument;
	for (const token of tokenizeShell(command)) {
		if (token.kind === 'text') {
			parent.appendChild(doc.createTextNode(token.value));
			continue;
		}
		const span = doc.createElement('span');
		span.className = token.kind;
		span.textContent = token.value;
		parent.appendChild(span);
	}
}

function tokenizeShell(command: string): Array<{ kind: ShellTokenKind; value: string }> {
	const tokens: Array<{ kind: ShellTokenKind; value: string }> = [];
	let i = 0;
	let expectCommand = true;

	const push = (kind: ShellTokenKind, value: string) => {
		if (value) {
			tokens.push({ kind, value });
		}
	};

	while (i < command.length) {
		const ch = command[i];

		if (/\s/.test(ch)) {
			let end = i + 1;
			while (end < command.length && /\s/.test(command[end])) {
				end++;
			}
			push('text', command.slice(i, end));
			i = end;
			continue;
		}

		if (ch === '\'' || ch === '\"') {
			const quote = ch;
			let end = i + 1;
			while (end < command.length) {
				if (command[end] === '\\' && end + 1 < command.length) {
					end += 2;
					continue;
				}
				if (command[end] === quote) {
					end++;
					break;
				}
				end++;
			}
			push('str', command.slice(i, end));
			i = end;
			expectCommand = false;
			continue;
		}

		if (ch === '$' && command[i + 1] === '(') {
			push('op', '$(');
			i += 2;
			expectCommand = true;
			continue;
		}

		if (ch === '$') {
			let end = i + 1;
			if (command[end] === '{') {
				end++;
				while (end < command.length && command[end] !== '}') {
					end++;
				}
				if (command[end] === '}') {
					end++;
				}
			} else {
				while (end < command.length && /[\w?#!@*-]/.test(command[end])) {
					end++;
				}
			}
			push(end > i + 1 ? 'var' : 'text', command.slice(i, Math.max(end, i + 1)));
			i = Math.max(end, i + 1);
			expectCommand = false;
			continue;
		}

		const redir = command.slice(i).match(/^\d*>{1,2}&?(?:\d+|-)?|^\d*</);
		if (redir) {
			push('op', redir[0]);
			i += redir[0].length;
			expectCommand = false;
			continue;
		}

		if (command.startsWith('&&', i) || command.startsWith('||', i) || command.startsWith(';;', i)) {
			push('op', command.slice(i, i + 2));
			i += 2;
			expectCommand = true;
			continue;
		}

		if (ch === '|' || ch === ';' || ch === '&' || ch === '`' || ch === '(') {
			push('op', ch);
			i++;
			expectCommand = ch === '|' || ch === ';' || ch === '`' || ch === '(';
			continue;
		}

		if (ch === ')' || ch === '}' || ch === ']') {
			push('op', ch);
			i++;
			expectCommand = false;
			continue;
		}

		if (ch === '\\') {
			push('op', command.slice(i, Math.min(i + 2, command.length)));
			i = Math.min(i + 2, command.length);
			continue;
		}

		if (ch === '-' && i + 1 < command.length && /[\w-]/.test(command[i + 1])) {
			let end = i + 1;
			while (end < command.length && /[\w-]/.test(command[end])) {
				end++;
			}
			const flag = command.slice(i, end);
			push('flag', flag);
			i = end;
			expectCommand = flag === '-exec' || flag === '-execdir';
			continue;
		}

		if (/\d/.test(ch)) {
			let end = i + 1;
			while (end < command.length && /[\d.]/.test(command[end])) {
				end++;
			}
			push('num', command.slice(i, end));
			i = end;
			expectCommand = false;
			continue;
		}

		let end = i + 1;
		while (end < command.length && !/[\s|"'`;&(){}<>]/.test(command[end]) && command[end] !== '\\') {
			end++;
		}
		const word = command.slice(i, end);
		if (expectCommand) {
			if (SHELL_KEYWORDS.has(word)) {
				push('kw', word);
			} else if (SHELL_BUILTINS.has(word)) {
				push('builtin', word);
			} else {
				push('cmd', word);
			}
			expectCommand = word === 'sudo' || word === 'xargs' || word === 'nice' || word === 'nohup' || word === 'time' || word === 'env' || word === 'command';
		} else {
			push('text', word);
			expectCommand = word === 'xargs';
		}
		i = end;
	}

	return tokens;
}
