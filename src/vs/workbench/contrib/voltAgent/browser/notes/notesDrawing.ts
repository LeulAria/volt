/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IScratchBoardService } from '../scratchBoard/scratchBoardService.js';
import { ScratchCanvas } from '../scratchBoard/scratchCanvas.js';
import { ScratchExporter } from '../scratchBoard/scratchExport.js';
import { scratchIcon } from '../scratchBoard/scratchIcons.js';

export interface INoteDrawingPicture {
	readonly url: string;
	readonly width: number;
	readonly height: number;
}

/**
 * A note's drawings are Scratch boards: drawn on the full Scratch canvas, shown in the note as a
 * picture of what is on the board.
 */
export class NoteDrawings extends Disposable {

	private readonly exporter: ScratchExporter;
	private readonly urls = new Set<string>();

	constructor(
		@IScratchBoardService private readonly boards: IScratchBoardService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.exporter = instantiationService.createInstance(ScratchExporter);
		this._register(toDisposable(() => {
			for (const url of this.urls) {
				URL.revokeObjectURL(url);
			}
		}));
	}

	/** A board for a new drawing, named after the note. */
	async create(noteTitle: string): Promise<string> {
		await this.boards.whenReady;
		return this.boards.createBoard({ title: noteTitle ? localize('voltNotes.drawingOf', "Drawing: {0}", noteTitle) : localize('voltNotes.drawing', "Drawing") });
	}

	exists(boardId: string): boolean {
		return !!this.boards.getBoard(boardId);
	}

	/** The board as a picture; undefined when it is empty or gone. `element` is any element of the note's window. */
	async picture(boardId: string, element: HTMLElement): Promise<INoteDrawingPicture | undefined> {
		await this.boards.whenReady;
		if (!this.boards.getBoard(boardId)) {
			return undefined;
		}
		let reference;
		try {
			reference = await this.boards.acquireModel(boardId);
		} catch (err) {
			this.logService.warn(`[volt notes] could not read drawing ${boardId}`, err);
			return undefined;
		}
		try {
			const scene = reference.object.scene;
			const elements = scene.getElements();
			if (!elements.length) {
				return undefined;
			}
			const blob = await this.exporter.renderPng({ scene, isDarkBoard: false, mapColor: color => color, element }, elements, { scale: 2, maxSide: 2400, padding: 16, background: true });
			if (!blob) {
				return undefined;
			}
			const bitmap = await createImageBitmap(blob);
			const size = { width: bitmap.width / 2, height: bitmap.height / 2 };
			bitmap.close();
			const url = URL.createObjectURL(blob);
			this.urls.add(url);
			return { url, ...size };
		} catch (err) {
			this.logService.warn(`[volt notes] could not draw the picture of drawing ${boardId}`, err);
			return undefined;
		} finally {
			reference.dispose();
		}
	}

	/** The board as PNG bytes, for a chat. */
	async png(boardId: string, element: HTMLElement): Promise<Uint8Array | undefined> {
		const picture = await this.picture(boardId, element);
		if (!picture) {
			return undefined;
		}
		try {
			return new Uint8Array(await (await fetch(picture.url)).arrayBuffer());
		} catch {
			return undefined;
		}
	}
}

/**
 * The Scratch canvas over the note, with a bar to go back. The board saves as it is drawn on;
 * closing waits for an open text edit to land.
 */
export class NoteDrawingOverlay extends Disposable {

	readonly element: HTMLElement;
	private readonly canvas: ScratchCanvas;
	private readonly stage: HTMLElement;
	private closing = false;

	constructor(
		parent: HTMLElement,
		readonly boardId: string,
		private readonly onDidClose: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@IScratchBoardService private readonly boards: IScratchBoardService,
	) {
		super();
		this.element = append(parent, $('.vn-drawing-overlay'));
		this._register(toDisposable(() => this.element.remove()));
		const bar = append(this.element, $('.vn-drawing-bar'));
		const back = this._register(createVoltButton(bar, 'secondary'));
		back.label = localize('voltNotes.backToNote', "Done");
		this._register(back.onDidClick(() => void this.close()));
		const title = append(bar, $('.vn-drawing-title'));
		title.appendChild(scratchIcon(title.ownerDocument, 'pencil', { size: 14 }));
		append(title, $('span')).textContent = localize('voltNotes.drawingHint', "Drawing in this note. Everything on the canvas shows in the note.");
		this.stage = append(this.element, $('.vn-drawing-stage.sx-editor'));
		const page = append(this.stage, $('.sx-page'));
		const main = append(page, $('.sx-page-main'));
		this.canvas = this._register(instantiationService.createInstance(ScratchCanvas, main, {
			boardTitle: () => this.boards.getBoard(boardId)?.title ?? '',
			setBoardTitle: title => this.boards.renameBoard(boardId, title),
			agentProjectId: () => undefined,
			newBoard: () => undefined,
			showVersionHistory: () => undefined,
			openRun: () => undefined,
			closeRun: () => false,
		}));
		this._register(addDisposableListener(this.element, 'keydown', e => {
			// The note's shortcuts stay out of the canvas.
			e.stopPropagation();
		}));
	}

	async open(): Promise<void> {
		await this.canvas.open(this.boardId);
		this.canvas.setVisible(true);
		this.canvas.refreshChrome();
		this.canvas.focus();
	}

	layout(width: number, height: number): void {
		const stageHeight = Math.max(0, height - 40);
		this.stage.style.height = `${stageHeight}px`;
		this.canvas.layout(width, stageHeight);
	}

	async close(): Promise<void> {
		if (this.closing) {
			return;
		}
		this.closing = true;
		try {
			// Disposing the canvas ends an open text edit, so what was being typed is on the board.
			this.canvas.dispose();
			await this.boards.flush();
		} finally {
			this.onDidClose();
		}
	}
}
