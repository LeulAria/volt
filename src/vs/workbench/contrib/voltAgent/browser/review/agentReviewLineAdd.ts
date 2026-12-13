/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventHelper, EventType, getWindow } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IDiffEditor, IOverlayWidget, MouseTargetType } from '../../../../../editor/browser/editorBrowser.js';
import { registerDiffEditorContribution } from '../../../../../editor/browser/editorExtensions.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { IDiffEditorContribution } from '../../../../../editor/common/editorCommon.js';
import { IModelDeltaDecoration } from '../../../../../editor/common/model.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { SEND_SELECTION_TO_CHAT_COMMAND_ID } from './inlineCommentActions.js';

/** The button's square; centered on its line. */
const BUTTON_SIZE = 18;

/** The lines a drag covers, top to bottom. */
export function pickedLines(anchor: number, head: number): { readonly start: number; readonly end: number } {
	return { start: Math.min(anchor, head), end: Math.max(anchor, head) };
}

/** A speech bubble with a plus: "add these lines to the chat". */
function createAddIcon(document: Document): SVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '12');
	svg.setAttribute('height', '12');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.4');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of ['M13.5 8.2V5.5a3 3 0 0 0-3-3h-5a3 3 0 0 0-3 3v7.8l2.6-2.1h2.6', 'M12 10.6v4M10 12.6h4']) {
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}

/**
 * In the agent's review diffs, the line under the pointer is tinted and gets a button after its
 * number: a click adds that line to the chat as a file reference ("index.tsx L332"), and a drag
 * from it up or down adds the lines it covers ("L330-336"), marked while the drag lasts.
 */
class AgentReviewLineAddContribution extends Disposable implements IDiffEditorContribution {

	static readonly ID = 'workbench.contrib.voltAgentReviewLineAdd';

	private readonly domNode = $('.volt-review-line-add');
	private readonly button = append(this.domNode, $('button.volt-review-line-add-button')) as HTMLButtonElement;
	/** The far end of a drag, and the line joining it to the button. */
	private readonly rail = append(this.domNode, $('.volt-review-line-add-rail'));
	private readonly endButton = append(this.domNode, $('.volt-review-line-add-button.end'));
	private readonly widget: IOverlayWidget = {
		getId: () => 'volt.reviewLineAdd',
		getDomNode: () => this.domNode,
		getPosition: () => null,
	};
	private readonly decorations;
	private readonly drag = this._register(new MutableDisposable());
	private shown = false;
	private hoverLine: number | undefined;
	private pick: { readonly anchor: number; head: number } | undefined;

	constructor(
		private readonly diffEditor: IDiffEditor,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		const modified = diffEditor.getModifiedEditor();
		this.decorations = modified.createDecorationsCollection();
		const label = localize('voltReviewLineAdd.add', "Add to Chat (drag for several lines)");
		this.button.type = 'button';
		this.button.tabIndex = -1;
		this.button.setAttribute('aria-label', label);
		this.button.appendChild(createAddIcon(this.button.ownerDocument));
		this.endButton.appendChild(createAddIcon(this.button.ownerDocument));
		setAgentTooltip(this.button, label);

		this._register(modified.onMouseMove(e => {
			if (this.pick) {
				return;
			}
			switch (e.target.type) {
				case MouseTargetType.OVERLAY_WIDGET:
					// Over the button itself: the line stays.
					return;
				case MouseTargetType.CONTENT_TEXT:
				case MouseTargetType.CONTENT_EMPTY:
				case MouseTargetType.GUTTER_LINE_NUMBERS:
				case MouseTargetType.GUTTER_LINE_DECORATIONS:
				case MouseTargetType.GUTTER_GLYPH_MARGIN:
					this.setHover(e.target.position?.lineNumber);
					return;
				default:
					this.setHover(undefined);
			}
		}));
		this._register(modified.onMouseLeave(() => {
			if (!this.pick) {
				this.setHover(undefined);
			}
		}));
		this._register(modified.onDidScrollChange(e => e.scrollTopChanged && this.place()));
		this._register(modified.onDidLayoutChange(() => this.place()));
		this._register(diffEditor.onDidChangeModel(() => this.reset()));
		this._register(addDisposableListener(this.button, EventType.MOUSE_DOWN, e => {
			if (e.button !== 0 || this.hoverLine === undefined) {
				return;
			}
			// Not a press in the editor: no cursor move, no text selection.
			EventHelper.stop(e, true);
			this.startPick(this.hoverLine);
		}));
		this._register(addDisposableListener(this.button, EventType.CLICK, e => EventHelper.stop(e, true)));
		this._register(toDisposable(() => this.reset()));
	}

	/** Only in the agent's review diffs (the Changes tab, a turn's diff, Open Changes in the chat's tools). */
	private applies(): boolean {
		return !!this.diffEditor.getModel() && !!this.diffEditor.getContainerDomNode().closest('.volt-agent-review-diff, .volt-agent-changes-editor');
	}

	private setHover(line: number | undefined): void {
		if (line !== undefined && !this.applies()) {
			line = undefined;
		}
		if (line === this.hoverLine) {
			return;
		}
		this.hoverLine = line;
		this.render();
	}

	private render(): void {
		const modified = this.diffEditor.getModifiedEditor();
		const model = modified.getModel();
		const lines = this.pick ? pickedLines(this.pick.anchor, this.pick.head) : this.hoverLine !== undefined ? { start: this.hoverLine, end: this.hoverLine } : undefined;
		if (!lines || !model) {
			this.decorations.clear();
			if (this.shown) {
				modified.removeOverlayWidget(this.widget);
				this.shown = false;
			}
			return;
		}
		const className = this.pick ? 'volt-review-pick-line' : 'volt-review-hover-line';
		const decorations: IModelDeltaDecoration[] = [{
			range: new Range(lines.start, 1, Math.min(lines.end, model.getLineCount()), 1),
			options: { description: 'volt-review-line-add', isWholeLine: true, className, marginClassName: className },
		}];
		this.decorations.set(decorations);
		if (!this.shown) {
			modified.addOverlayWidget(this.widget);
			this.shown = true;
		}
		this.place();
	}

	/** Puts the button on its line, right after the line numbers, and the drag's far end on its own. */
	private place(): void {
		if (!this.shown) {
			return;
		}
		const modified = this.diffEditor.getModifiedEditor();
		const anchor = this.pick?.anchor ?? this.hoverLine;
		if (anchor === undefined) {
			return;
		}
		const layout = modified.getLayoutInfo();
		const lineHeight = modified.getOption(EditorOption.lineHeight);
		const scrollTop = modified.getScrollTop();
		const topOf = (line: number) => Math.round(modified.getTopForLineNumber(line) - scrollTop + (lineHeight - BUTTON_SIZE) / 2);
		const left = layout.decorationsLeft + 2;
		this.button.style.left = `${left}px`;
		this.button.style.top = `${topOf(anchor)}px`;
		const head = this.pick?.head;
		const ranged = head !== undefined && head !== anchor;
		this.endButton.classList.toggle('shown', ranged);
		this.rail.classList.toggle('shown', ranged);
		if (ranged) {
			const from = topOf(Math.min(anchor, head));
			const to = topOf(Math.max(anchor, head));
			this.endButton.style.left = `${left}px`;
			this.endButton.style.top = `${topOf(head)}px`;
			this.rail.style.left = `${left + BUTTON_SIZE / 2}px`;
			this.rail.style.top = `${from + BUTTON_SIZE}px`;
			this.rail.style.height = `${Math.max(0, to - from - BUTTON_SIZE)}px`;
		}
	}

	private startPick(line: number): void {
		const modified = this.diffEditor.getModifiedEditor();
		const targetWindow = getWindow(this.domNode);
		this.pick = { anchor: line, head: line };
		this.domNode.classList.add('picking');
		this.render();
		const store = new DisposableStore();
		store.add(addDisposableListener(targetWindow, EventType.MOUSE_MOVE, e => {
			const pick = this.pick;
			const head = modified.getTargetAtClientPoint(e.clientX, e.clientY)?.position?.lineNumber;
			if (pick && head !== undefined && head !== pick.head) {
				pick.head = head;
				this.render();
			}
		}, true));
		store.add(addDisposableListener(targetWindow, EventType.MOUSE_UP, e => {
			EventHelper.stop(e, true);
			const pick = this.pick;
			this.endPick();
			if (pick) {
				void this.addToChat(pick.anchor, pick.head);
			}
		}, true));
		store.add(addDisposableListener(targetWindow, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this.endPick();
			}
		}, true));
		store.add(addDisposableListener(targetWindow, 'blur', () => this.endPick()));
		this.drag.value = store;
	}

	private endPick(): void {
		this.drag.clear();
		this.pick = undefined;
		this.domNode.classList.remove('picking');
		this.render();
	}

	/** The lines go to the chat through the editor's own Add to Chat, as a selection of whole lines. */
	private async addToChat(anchor: number, head: number): Promise<void> {
		const modified = this.diffEditor.getModifiedEditor();
		const model = modified.getModel();
		if (!model) {
			return;
		}
		const { start, end } = pickedLines(anchor, head);
		const last = Math.min(end, model.getLineCount());
		const before = modified.getSelection();
		modified.setSelection(new Selection(start, 1, last, model.getLineMaxColumn(last)));
		// An empty single line has nothing selected: Add to Chat takes a selection, so it gets the line break.
		if (modified.getSelection()?.isEmpty() && last < model.getLineCount()) {
			modified.setSelection(new Selection(start, 1, last + 1, 1));
		}
		try {
			await this.commandService.executeCommand(SEND_SELECTION_TO_CHAT_COMMAND_ID, modified);
		} finally {
			if (modified.getModel() === model) {
				modified.setSelection(before && !before.isEmpty() ? before : new Selection(start, 1, start, 1));
			}
		}
	}

	private reset(): void {
		this.drag.clear();
		this.pick = undefined;
		this.hoverLine = undefined;
		this.domNode.classList.remove('picking');
		this.decorations.clear();
		if (this.shown) {
			this.diffEditor.getModifiedEditor().removeOverlayWidget(this.widget);
			this.shown = false;
		}
	}
}

registerDiffEditorContribution(AgentReviewLineAddContribution.ID, AgentReviewLineAddContribution);
