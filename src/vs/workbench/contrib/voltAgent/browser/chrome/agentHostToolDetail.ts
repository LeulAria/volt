/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentHostToolDetail.css';
import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { IAgentActivityItem } from '../blocks/agentBlocks.js';
import { type IBlockRenderContext, renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { hostToolRowDetail, type IToolBatchCall, type IToolBatchResult, parseToolBatchResult } from '../blocks/agentHostToolActivity.js';

let open: DisposableStore | undefined;

/** Height the body keeps until "Show more", as in Cursor's action dialog. */
const COLLAPSED_BODY_PX = 300;

function batchCallIcon(call: IToolBatchCall) {
	switch (call.state) {
		case 'ok': return Codicon.check;
		case 'failed': return Codicon.error;
		case 'skipped': return Codicon.circleSlash;
	}
}

function batchCallState(call: IToolBatchCall): string {
	switch (call.state) {
		case 'ok': return localize('voltAgent.toolDetail.batchOk', "worked");
		case 'failed': return localize('voltAgent.toolDetail.batchFailed', "failed");
		case 'skipped': return localize('voltAgent.toolDetail.batchSkipped', "not run");
	}
}

/**
 * A tool_batch result as a readout: "2 of 3 worked", then a row per call with how it ended, the
 * tool in words and, under it, what it returned or why it failed. The text can be selected; a
 * long message shows its first lines until "Show all". `onResize`: a row grew.
 */
function renderToolBatch(parent: HTMLElement, batch: IToolBatchResult, store: DisposableStore, onResize: () => void): void {
	const summary = append(parent, $('.volt-tool-batch-summary'));
	summary.textContent = localize('voltAgent.toolDetail.batchSummary', "{0} of {1} worked", batch.worked, batch.total);
	const list = append(parent, $('.volt-tool-batch-list'));
	list.setAttribute('role', 'list');
	const clamped: { readonly message: HTMLElement; readonly row: HTMLElement }[] = [];
	for (const call of batch.calls) {
		const row = append(list, $(`.volt-tool-batch-call.${call.state}`));
		row.setAttribute('role', 'listitem');
		row.setAttribute('aria-label', `${call.name}, ${batchCallState(call)}`);
		const icon = append(row, $('span.volt-tool-batch-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(batchCallIcon(call)));
		const body = append(row, $('.volt-tool-batch-body'));
		const head = append(body, $('.volt-tool-batch-head'));
		append(head, $('span.volt-tool-batch-name')).textContent = call.name;
		if (call.state !== 'ok') {
			append(head, $('span.volt-tool-batch-state')).textContent = batchCallState(call);
		}
		if (call.message) {
			const message = append(body, $('.volt-tool-batch-message.clamped'));
			message.textContent = call.message;
			clamped.push({ message, row: body });
		}
	}
	// Measured once drawn: only a message that is cut gets "Show all".
	const win = getWindow(parent);
	const frame = win.requestAnimationFrame(() => {
		for (const { message, row } of clamped) {
			if (message.scrollHeight <= message.clientHeight + 1) {
				continue;
			}
			const all = append(row, $('button.volt-tool-batch-all')) as HTMLButtonElement;
			all.type = 'button';
			all.textContent = localize('voltAgent.toolDetail.batchShowAll', "Show all");
			store.add(addDisposableListener(all, 'click', e => {
				e.preventDefault();
				message.classList.remove('clamped');
				all.remove();
				onResize();
			}));
		}
		onResize();
	});
	store.add({ dispose: () => win.cancelAnimationFrame(frame) });
}

/**
 * The dialog behind a browser-action row ("Clicked · Top-left cell"): what the agent did and the
 * page it saw afterwards (URL, title, accessibility snapshot), or the screenshot it took.
 */
export function showHostToolDetail(anchor: HTMLElement, item: IAgentActivityItem, ctx: IBlockRenderContext, onOpenUrl: (url: string) => void): void {
	open?.dispose();
	const store = new DisposableStore();
	open = store;
	const doc = getWindow(anchor).document;
	const overlay = append(doc.body, $('.volt-tool-detail-overlay'));
	overlay.tabIndex = -1;
	store.add({ dispose: () => overlay.remove() });

	const dialog = append(overlay, $('.volt-tool-detail'));
	dialog.setAttribute('role', 'dialog');
	dialog.setAttribute('aria-modal', 'true');
	const head = append(dialog, $('.volt-tool-detail-head'));
	const titles = append(head, $('.volt-tool-detail-titles'));
	append(titles, $('.volt-tool-detail-title')).textContent = item.label;
	// A batch names its tools in words here too, whatever the saved row holds.
	const subtitle = hostToolRowDetail(item.browserTool, item.hostArgs, item.detail);
	if (subtitle) {
		append(titles, $('.volt-tool-detail-subtitle')).textContent = subtitle;
	}
	dialog.setAttribute('aria-label', [item.label, subtitle].filter(Boolean).join(' '));
	// A batch answers with one text for all its calls, as an error when none worked: drawn as its calls.
	const batchText = item.browserTool === 'tool_batch' ? (item.error ?? item.result)?.trim() : undefined;
	const batch = parseToolBatchResult(batchText);
	const onCopyText = ctx.onCopyText;
	if (batch && batchText && onCopyText) {
		// The list is a reading of the text: the text itself stays one click away.
		const copy = append(head, $('button.volt-tool-detail-close.volt-tool-detail-copy')) as HTMLButtonElement;
		copy.type = 'button';
		copy.setAttribute('aria-label', localize('voltAgent.toolDetail.copyResult', "Copy result as text"));
		copy.appendChild(renderIcon(Codicon.copy));
		store.add(addDisposableListener(copy, 'click', e => {
			e.preventDefault();
			onCopyText(batchText);
			copy.replaceChildren(renderIcon(Codicon.check));
			const reset = getWindow(anchor).setTimeout(() => copy.replaceChildren(renderIcon(Codicon.copy)), 1200);
			store.add({ dispose: () => getWindow(anchor).clearTimeout(reset) });
		}));
	}
	const close = append(head, $('button.volt-tool-detail-close')) as HTMLButtonElement;
	close.type = 'button';
	close.setAttribute('aria-label', localize('voltAgent.toolDetail.close', "Close"));
	close.appendChild(renderIcon(Codicon.close));

	const body = append(dialog, $('.volt-tool-detail-body'));
	const content = append(body, $('.volt-tool-detail-content'));
	if (batch) {
		renderToolBatch(content, batch, store, () => syncMore());
	} else if (item.error) {
		append(content, $('.volt-tool-detail-error')).textContent = item.error;
	}
	if (item.image) {
		const img = append(content, $('img.volt-tool-detail-image')) as HTMLImageElement;
		img.src = item.image;
		img.alt = item.label;
	}
	const markdown = batch ? undefined : item.result?.trim();
	if (markdown) {
		renderMarkdownInto(content, markdown, {
			...ctx, store, onOpenUrl: url => {
				dismiss();
				onOpenUrl(url);
			}
		}, 'volt-tool-detail-markdown');
	}

	const more = append(dialog, $('button.volt-tool-detail-more.hidden')) as HTMLButtonElement;
	more.type = 'button';
	more.textContent = localize('voltAgent.toolDetail.showMore', "Show more");
	const syncMore = () => {
		const tall = content.scrollHeight > COLLAPSED_BODY_PX + 24;
		if (!tall) {
			body.classList.add('expanded');
		}
		more.classList.toggle('hidden', !tall || body.classList.contains('expanded'));
		body.classList.toggle('clipped', tall && !body.classList.contains('expanded'));
	};
	store.add(addDisposableListener(more, 'click', e => {
		e.preventDefault();
		body.classList.add('expanded');
		syncMore();
	}));
	getWindow(anchor).requestAnimationFrame(syncMore);
	if (item.image) {
		const img = content.querySelector('img');
		if (img) {
			store.add(addDisposableListener(img, 'load', syncMore));
		}
	}

	const dismiss = () => {
		if (open === store) {
			open = undefined;
		}
		store.dispose();
		anchor.focus?.();
	};
	store.add(addDisposableListener(close, 'click', e => {
		e.preventDefault();
		dismiss();
	}));
	store.add(addDisposableListener(overlay, 'mousedown', e => {
		if (e.target === overlay) {
			dismiss();
		}
	}));
	store.add(addDisposableListener(overlay, 'keydown', e => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			dismiss();
		}
	}));
	overlay.focus();
}
