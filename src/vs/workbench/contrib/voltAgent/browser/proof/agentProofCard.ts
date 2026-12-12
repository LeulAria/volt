/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentProof.css';
import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProofConsole, IProofConsoleLine, IProofDocument, parseProofDocument, proofCommentPrefix, proofFrameName, proofVideoMime } from '../../../../services/voltRuntime/common/audit/proofClip.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import type { IVisualBlock } from '../blocks/agentBlocks.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { AgentImageViewer, showAgentImageViewer } from '../composer/agentImageViewer.js';

/** A frame the user wants to comment on: it joins the chat's composer with `text` in front of the cursor. */
export interface IProofFrameComment {
	/** `At 0:03 in "<title>": `, or `In "<title>": ` for a still. */
	readonly text: string;
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly mime: string;
}

export interface IProofCardContext {
	readonly instantiationService: IInstantiationService;
	readonly onCopyText?: (text: string) => void;
	/** Puts a frame and the start of a comment on it in the chat's composer. Unset: the card has no Comment on Frame. */
	readonly onCommentOnFrame?: (comment: IProofFrameComment) => void;
}

/** The transcript draws visual rows again on every change: a card is built once and moved, so a playing clip keeps its place. */
interface ILiveProof {
	readonly element: HTMLElement;
	readonly store: DisposableStore;
	ctx: IProofCardContext;
	video?: HTMLVideoElement;
	/** The clip was playing when its row left the document. */
	resume: boolean;
}

const MAX_LIVE_PROOFS = 12;
const liveProofs = new Map<string, ILiveProof>();

const CONSOLE_ROW_HEIGHT = 24;
const CONSOLE_ROWS_SHOWN = 8;
/** The multiplication sign before a repeat count, by code so the source stays ASCII. */
const TIMES = String.fromCharCode(0x00d7);

/**
 * The proof an agent attached to its reply (attach_proof): what it saw, as a clip or a screenshot,
 * the page's console errors, and Comment on Frame to steer from a moment of it. Drawn only from the
 * stored document and attachments, so a reloaded chat shows the same card.
 */
export function renderProofCard(parent: HTMLElement, block: IVisualBlock, ctx: IProofCardContext): void {
	const key = `${block.id}:${block.ref}`;
	const existing = liveProofs.get(key);
	if (existing) {
		existing.ctx = ctx;
		const video = existing.video;
		const playing = !!video && !video.paused && !video.ended;
		parent.appendChild(existing.element);
		if (video && (playing || existing.resume) && video.paused) {
			void video.play().catch(() => undefined);
		}
		existing.resume = false;
		touch(key, existing);
		return;
	}
	const element = append(parent, $('.volt-agent-block.volt-agent-proof'));
	const live: ILiveProof = { element, store: new DisposableStore(), ctx, resume: false };
	touch(key, live);

	const head = append(element, $('.volt-agent-proof-head'));
	head.appendChild(renderIcon(Codicon.verified));
	const title = append(head, $('span.volt-agent-proof-title'));
	title.textContent = block.title || localize('voltProof.title', "Proof");
	const time = append(head, $('span.volt-agent-proof-time'));
	const body = append(element, $('.volt-agent-proof-body'));

	void loadDocument(ctx, block.ref).then(doc => {
		if (live.store.isDisposed) {
			return;
		}
		if (!doc) {
			append(body, $('.volt-agent-proof-missing')).textContent = localize('voltProof.missing', "This proof is no longer stored.");
			return;
		}
		title.textContent = doc.title;
		if (doc.at) {
			const at = new Date(doc.at);
			time.textContent = timeLabel(at);
			setAgentTooltip(time, at.toLocaleString());
		}
		fill(live, body, doc);
	});
}

function touch(key: string, live: ILiveProof): void {
	liveProofs.delete(key);
	liveProofs.set(key, live);
	for (const [oldKey, old] of liveProofs) {
		if (liveProofs.size <= MAX_LIVE_PROOFS) {
			break;
		}
		// One on screen is kept: its row would otherwise lose its listeners.
		if (oldKey !== key && !old.element.isConnected) {
			liveProofs.delete(oldKey);
			old.store.dispose();
		}
	}
}

function timeLabel(at: Date): string {
	const clock = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
	return at.toDateString() === new Date().toDateString() ? clock : `${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${clock}`;
}

async function loadDocument(ctx: IProofCardContext, ref: string): Promise<IProofDocument | undefined> {
	try {
		const file = await ctx.instantiationService.invokeFunction(accessor => accessor.get(IAgentHistoryService)).getAttachment(ref);
		return file ? parseProofDocument(JSON.parse(new TextDecoder().decode(file.bytes))) : undefined;
	} catch {
		return undefined;
	}
}

interface IStoredMedia {
	readonly bytes: Uint8Array;
	readonly mime: string;
	readonly url: string;
}

async function loadMedia(live: ILiveProof, ref: string, mime?: string): Promise<IStoredMedia | undefined> {
	const file = await live.ctx.instantiationService.invokeFunction(accessor => accessor.get(IAgentHistoryService)).getAttachment(ref).catch(() => undefined);
	if (!file || live.store.isDisposed) {
		return undefined;
	}
	const type = mime ?? file.mime;
	const url = URL.createObjectURL(new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type }));
	live.store.add(toDisposable(() => URL.revokeObjectURL(url)));
	return { bytes: file.bytes, mime: type, url };
}

function fill(live: ILiveProof, body: HTMLElement, doc: IProofDocument): void {
	const win = getWindow(body);
	const media = append(body, $('.volt-agent-proof-media'));
	let still: IStoredMedia | undefined;
	let video: HTMLVideoElement | undefined;
	let comment: { update(): void } | undefined;

	if (doc.video?.ref) {
		video = append(media, $('video.volt-agent-proof-video')) as HTMLVideoElement;
		video.controls = true;
		video.muted = true;
		video.playsInline = true;
		video.preload = 'metadata';
		video.setAttribute('aria-label', localize('voltProof.clipAria', "Recorded clip: {0}", doc.title));
		live.video = video;
		const clip = video;
		// Leaving the document pauses a clip; one that was playing goes on when its row is back.
		live.store.add(addDisposableListener(clip, 'pause', () => {
			if (!clip.isConnected && !clip.ended) {
				live.resume = true;
			}
		}));
		void loadMedia(live, doc.video.ref, proofVideoMime(doc.video.ref)).then(stored => {
			if (stored) {
				clip.src = stored.url;
			} else if (!live.store.isDisposed) {
				clip.remove();
				append(media, $('.volt-agent-proof-missing')).textContent = localize('voltProof.clipMissing', "This clip is no longer stored.");
			}
		});
	} else if (doc.video?.path) {
		// Too large to keep with the chat: it plays from where it was recorded.
		const path = doc.video.path;
		const row = append(media, $('.volt-agent-proof-file'));
		append(row, $('span.volt-agent-proof-file-path')).textContent = path;
		const open = live.store.add(createVoltButton(row, 'secondary'));
		open.label = localize('voltProof.openClip', "Open Clip");
		live.store.add(open.onDidClick(() => void live.ctx.instantiationService.invokeFunction(accessor => accessor.get(IOpenerService)).open(URI.file(path), { openExternal: true })));
	}

	if (doc.image && !doc.video?.ref) {
		const picture = append(media, $('img.volt-agent-proof-image')) as HTMLImageElement;
		picture.alt = doc.url ? localize('voltProof.shotAlt', "Screenshot of {0}", doc.url) : localize('voltProof.shot', "Screenshot");
		picture.draggable = false;
		setAgentTooltip(picture, localize('voltProof.enlarge', "Open Larger"));
		void loadMedia(live, doc.image).then(stored => {
			if (stored) {
				still = stored;
				picture.src = stored.url;
				comment?.update();
			} else if (!live.store.isDisposed) {
				picture.remove();
				append(media, $('.volt-agent-proof-missing')).textContent = localize('voltProof.shotMissing', "This screenshot is no longer stored.");
			}
		});
		live.store.add(addDisposableListener(picture, 'click', () => {
			const shown = still;
			if (!shown) {
				return;
			}
			const name = proofFrameName(doc.title).replace(/\.png$/, shown.mime === 'image/png' ? '.png' : '.jpg');
			showAgentImageViewer(options => live.ctx.instantiationService.createInstance(AgentImageViewer, options), {
				anchor: live.element,
				index: 0,
				images: [{ name, title: doc.title, bytes: shown.bytes, mime: shown.mime }],
			});
		}));
	}
	if (!media.childElementCount) {
		media.remove();
	}

	if (doc.note) {
		append(body, $('.volt-agent-proof-note')).textContent = doc.note;
	}

	const foot = append(body, $('.volt-agent-proof-foot'));
	const consoleHost = $('.volt-agent-proof-console');
	renderConsoleSummary(live, foot, consoleHost, doc);
	append(foot, $('.volt-agent-proof-spacer'));

	// Comment on Frame: the frame on screen now (a clip's current one, or the screenshot) joins the composer.
	if (video || doc.image) {
		const button = live.store.add(createVoltButton(foot, 'secondary'));
		button.label = localize('voltProof.commentOnFrame', "Comment on Frame");
		button.element.classList.add('volt-agent-proof-comment');
		const clip = video;
		const update = () => {
			button.element.style.display = live.ctx.onCommentOnFrame ? '' : 'none';
			button.enabled = clip ? clip.readyState >= 2 : !!still;
		};
		comment = { update };
		update();
		if (clip) {
			live.store.add(addDisposableListener(clip, 'loadeddata', update));
		}
		live.store.add(button.onDidClick(() => {
			const send = live.ctx.onCommentOnFrame;
			if (!send) {
				return;
			}
			if (clip) {
				clip.pause();
				const seconds = clip.currentTime;
				void grabFrame(win, clip).then(bytes => {
					if (bytes) {
						send({ text: proofCommentPrefix(doc.title, seconds), name: proofFrameName(doc.title, seconds), bytes, mime: 'image/png' });
					}
				});
			} else if (still) {
				const name = proofFrameName(doc.title).replace(/\.png$/, still.mime === 'image/png' ? '.png' : '.jpg');
				send({ text: proofCommentPrefix(doc.title), name, bytes: still.bytes, mime: still.mime });
			}
		}));
	}
	body.appendChild(consoleHost);
	if (foot.childElementCount <= 1) {
		// Only the spacer: no console line and no frame to comment on.
		foot.remove();
	}
}

/** The clip's current frame as a PNG. */
function grabFrame(win: Window, video: HTMLVideoElement): Promise<Uint8Array | undefined> {
	const width = video.videoWidth;
	const height = video.videoHeight;
	if (!width || !height) {
		return Promise.resolve(undefined);
	}
	const canvas = win.document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) {
		return Promise.resolve(undefined);
	}
	context.drawImage(video, 0, 0, width, height);
	return new Promise(resolve => canvas.toBlob(blob => {
		if (!blob) {
			resolve(undefined);
			return;
		}
		void blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), () => resolve(undefined));
	}, 'image/png'));
}

//#region Console

function consoleLabel(summary: IProofConsole): string {
	const errors = summary.errors === 1 ? localize('voltProof.oneError', "1 error") : localize('voltProof.errors', "{0} errors", summary.errors);
	const warnings = summary.warnings === 1 ? localize('voltProof.oneWarning', "1 warning") : localize('voltProof.warnings', "{0} warnings", summary.warnings);
	if (!summary.errors && !summary.warnings) {
		return localize('voltProof.noErrors', "No console errors");
	}
	return summary.errors && summary.warnings ? localize('voltProof.errorsAndWarnings', "{0}, {1}", errors, warnings) : summary.errors ? errors : warnings;
}

/** "No console errors", or the counts as a button that opens the lines. Nothing when the console was not read. */
function renderConsoleSummary(live: ILiveProof, foot: HTMLElement, host: HTMLElement, doc: IProofDocument): void {
	const summary = doc.console;
	if (summary.unread) {
		return;
	}
	if (!summary.lines.length) {
		const clean = append(foot, $('.volt-agent-proof-clean'));
		clean.appendChild(renderIcon(Codicon.check));
		append(clean, $('span')).textContent = consoleLabel(summary);
		return;
	}
	const toggle = live.store.add(createVoltButton(foot, 'ghost', { supportIcons: true }));
	toggle.element.classList.add('volt-agent-proof-console-toggle');
	toggle.element.classList.toggle('errors', summary.errors > 0);
	const listStore = live.store.add(new DisposableStore());
	let open = false;
	const draw = () => {
		toggle.label = `$(${open ? 'chevron-down' : 'chevron-right'}) ${consoleLabel(summary)}`;
		toggle.element.setAttribute('aria-expanded', String(open));
		listStore.clear();
		host.classList.toggle('open', open);
		if (open) {
			listStore.add(renderConsoleList(live, host, summary.lines));
			if (summary.more) {
				const more = append(host, $('.volt-agent-proof-console-more'));
				more.textContent = summary.more === 1 ? localize('voltProof.oneMore', "1 more line not shown") : localize('voltProof.more', "{0} more lines not shown", summary.more);
				listStore.add(toDisposable(() => more.remove()));
			}
		}
	};
	draw();
	live.store.add(toggle.onDidClick(() => {
		open = !open;
		draw();
	}));
}

interface IConsoleLineTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly text: HTMLElement;
	readonly count: HTMLElement;
}

class ConsoleLineDelegate implements IListVirtualDelegate<IProofConsoleLine> {
	getHeight(): number {
		return CONSOLE_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return ConsoleLineRenderer.TEMPLATE_ID;
	}
}

class ConsoleLineRenderer implements IListRenderer<IProofConsoleLine, IConsoleLineTemplate> {
	static readonly TEMPLATE_ID = 'voltProofConsoleLine';
	readonly templateId = ConsoleLineRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IConsoleLineTemplate {
		const row = append(container, $('.volt-agent-proof-console-row'));
		return {
			row,
			icon: append(row, $('span.volt-agent-proof-console-icon')),
			text: append(row, $('span.volt-agent-proof-console-text')),
			count: append(row, $('span.volt-agent-proof-console-count')),
		};
	}

	renderElement(line: IProofConsoleLine, _index: number, template: IConsoleLineTemplate): void {
		template.row.classList.toggle('error', line.level === 'error');
		template.row.classList.toggle('warning', line.level === 'warning');
		template.icon.replaceChildren(renderIcon(line.level === 'error' ? Codicon.error : Codicon.warning));
		template.text.textContent = line.text;
		template.count.textContent = line.count > 1 ? `${TIMES}${line.count}` : '';
		setAgentTooltip(template.row, line.text);
	}

	disposeTemplate(): void { }
}

function lineAria(line: IProofConsoleLine): string {
	const level = line.level === 'error' ? localize('voltProof.error', "Error") : localize('voltProof.warning', "Warning");
	return line.count > 1 ? localize('voltProof.lineAriaCount', "{0}: {1}, {2} times", level, line.text, line.count) : localize('voltProof.lineAria', "{0}: {1}", level, line.text);
}

/** The console lines: opening one (Enter, double click) copies it. */
function renderConsoleList(live: ILiveProof, parent: HTMLElement, lines: readonly IProofConsoleLine[]): DisposableStore {
	const store = new DisposableStore();
	const host = append(parent, $('.volt-agent-proof-console-list'));
	const height = Math.min(lines.length, CONSOLE_ROWS_SHOWN) * CONSOLE_ROW_HEIGHT;
	host.style.height = `${height}px`;
	const list = store.add(live.ctx.instantiationService.createInstance(WorkbenchList<IProofConsoleLine>, 'voltProofConsole', host, new ConsoleLineDelegate(), [new ConsoleLineRenderer()], {
		identityProvider: { getId: (line: IProofConsoleLine) => `${line.level}:${line.text}` },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => localize('voltProof.consoleAria', "Console errors and warnings"),
			getAriaLabel: (line: IProofConsoleLine) => lineAria(line),
		},
	}));
	list.layout(height);
	list.splice(0, 0, [...lines]);
	store.add(list.onDidOpen(e => e.element && live.ctx.onCopyText?.(e.element.text)));
	store.add(toDisposable(() => host.remove()));
	return store;
}

//#endregion
