/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { basename, joinPath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IVoltExportPage, IVoltVisualPreviewService } from '../../../../../../platform/voltVisualPreview/common/voltVisualPreview.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { canvasFrameLook, frameSlug, ICanvasDoc, ICanvasFrame } from './canvasModel.js';
import { canvasFrameDocument } from './canvasPage.js';
import { IVoltCanvasService } from './canvasService.js';

export type CanvasExportFormat = 'pdf' | 'png';

export interface ICanvasExportResult {
	/** Every file written, in page order. */
	readonly files: readonly URI[];
	readonly pages: number;
	readonly bytes: number;
}

function escapeAttribute(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** A file name from a title: what a person would call the file, without characters Finder or Windows refuse. */
export function exportFileName(title: string, extension: string): string {
	const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Design';
	return `${name}.${extension}`;
}

/**
 * Exports a design canvas: its pages (document, slide and square frames, or any screen) as one PDF
 * with a page per frame at the frame's size, or as PNGs at twice their size. Frames render in the
 * main process offscreen, in the look they show on the canvas.
 */
export class CanvasExporter {

	constructor(
		@IVoltVisualPreviewService private readonly preview: IVoltVisualPreviewService,
		@IVoltCanvasService private readonly canvas: IVoltCanvasService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ICommandService private readonly commandService: ICommandService,
		@IPathService private readonly pathService: IPathService,
		@ILogService private readonly logService: ILogService,
	) { }

	/** The frames to export, in reading order: `ids` when given (unknown ones skipped), else every frame. */
	framesOf(doc: ICanvasDoc, ids?: readonly string[]): ICanvasFrame[] {
		if (!ids?.length) {
			return [...doc.frames];
		}
		const wanted = new Set(ids);
		return doc.frames.filter(frame => wanted.has(frame.id) || wanted.has(frame.name));
	}

	private async pageOf(doc: ICanvasDoc, frame: ICanvasFrame): Promise<IVoltExportPage | undefined> {
		let html: string;
		if (frame.html) {
			html = canvasFrameDocument(doc, frame, canvasFrameLook(doc, frame, this.canvas.defaultLook()));
		} else if (frame.image) {
			html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}img{display:block;width:100%;height:100%;object-fit:cover}</style></head><body><img src="${escapeAttribute(frame.image)}"></body></html>`;
		} else if (frame.url) {
			html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe src="${escapeAttribute(frame.url)}"></iframe></body></html>`;
		} else {
			return undefined;
		}
		let height = frame.height;
		if (!height) {
			// As tall as its content (components, long pages): measure it at its width first.
			const measured = await this.preview.capture({ html, width: frame.width, measureOnly: true }).catch(() => undefined);
			height = Math.max(80, measured?.contentHeight ?? Math.round(frame.width * 0.75));
		}
		return { html, width: frame.width, height };
	}

	async pdf(doc: ICanvasDoc, ids?: readonly string[]): Promise<{ readonly data: VSBuffer; readonly pages: number }> {
		const pages = (await Promise.all(this.framesOf(doc, ids).map(frame => this.pageOf(doc, frame)))).filter((page): page is IVoltExportPage => !!page);
		if (!pages.length) {
			throw new Error(localize('voltCanvas.export.empty', "This design has no pages to export."));
		}
		const data = await this.preview.printPdf({ pages, title: doc.title });
		return { data, pages: pages.length };
	}

	async png(doc: ICanvasDoc, frame: ICanvasFrame, scale = 2): Promise<VSBuffer> {
		const page = await this.pageOf(doc, frame);
		if (!page) {
			throw new Error(localize('voltCanvas.export.emptyFrame', "\"{0}\" has nothing to export.", frame.name));
		}
		return this.preview.renderImage({ ...page, scale });
	}

	/**
	 * Writes the export to `target` without asking: a .pdf file, or for PNGs a file (one frame) or a
	 * folder (`NN-frame.png` per frame). Used by the agent's canvas_export.
	 */
	async write(doc: ICanvasDoc, format: CanvasExportFormat, target: URI, ids?: readonly string[]): Promise<ICanvasExportResult> {
		if (format === 'pdf') {
			const { data, pages } = await this.pdf(doc, ids);
			await this.fileService.writeFile(target, data);
			return { files: [target], pages, bytes: data.byteLength };
		}
		const frames = this.framesOf(doc, ids);
		if (!frames.length) {
			throw new Error(localize('voltCanvas.export.empty', "This design has no pages to export."));
		}
		const single = frames.length === 1 && /\.png$/i.test(target.path);
		const files: URI[] = [];
		let bytes = 0;
		for (let index = 0; index < frames.length; index++) {
			const frame = frames[index];
			const data = await this.png(doc, frame);
			const file = single ? target : joinPath(target, `${String(doc.frames.indexOf(frame) + 1).padStart(2, '0')}-${frameSlug(frame.name)}.png`);
			await this.fileService.writeFile(file, data);
			files.push(file);
			bytes += data.byteLength;
		}
		return { files, pages: files.length, bytes };
	}

	home(): Promise<URI> {
		return this.pathService.userHome();
	}

	/** Where exports go when nobody says: the user's Downloads folder. */
	async defaultFolder(): Promise<URI> {
		return joinPath(await this.home(), 'Downloads');
	}

	/** Export from the canvas's own menu: asks where to save, writes, and offers to open the result. */
	async exportInteractive(doc: ICanvasDoc, format: CanvasExportFormat, ids?: readonly string[]): Promise<ICanvasExportResult | undefined> {
		const frames = this.framesOf(doc, ids);
		const folder = await this.defaultFolder();
		let target: URI | undefined;
		if (format === 'pdf' || frames.length === 1) {
			const name = format === 'pdf' ? exportFileName(doc.title, 'pdf') : exportFileName(frames.length === 1 && doc.frames.length > 1 ? `${doc.title} - ${frames[0].name}` : doc.title, 'png');
			target = await this.fileDialogService.showSaveDialog({
				title: format === 'pdf' ? localize('voltCanvas.export.pdfTitle', "Export as PDF") : localize('voltCanvas.export.pngTitle', "Export as PNG"),
				defaultUri: joinPath(folder, name),
				filters: [format === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'PNG', extensions: ['png'] }],
			});
		} else {
			const picked = await this.fileDialogService.showOpenDialog({
				title: localize('voltCanvas.export.pngFolder', "Export {0} PNGs to Folder", frames.length),
				defaultUri: folder,
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				openLabel: localize('voltCanvas.export.here', "Export Here"),
			});
			target = picked?.[0];
		}
		if (!target) {
			return undefined;
		}
		const handle = this.notificationService.notify({
			severity: Severity.Info,
			message: format === 'pdf'
				? localize('voltCanvas.export.pdfWorking', "Exporting {0} as PDF\u2026", doc.title)
				: localize('voltCanvas.export.pngWorking', "Exporting {0} as PNG\u2026", doc.title),
			progress: { infinite: true },
		});
		try {
			const result = await this.write(doc, format, target, ids);
			const first = result.files[0];
			const reveal = format === 'png' && result.files.length > 1 ? target : first;
			handle.updateSeverity(Severity.Info);
			handle.progress.done();
			handle.updateMessage(format === 'pdf'
				? localize('voltCanvas.export.pdfDone', "Exported {0} pages to {1}", result.pages, basename(first))
				: result.files.length === 1
					? localize('voltCanvas.export.pngDone', "Exported {0}", basename(first))
					: localize('voltCanvas.export.pngsDone', "Exported {0} PNGs to {1}", result.files.length, basename(target)));
			handle.updateActions({
				primary: [
					{ id: 'volt.canvas.export.open', label: localize('voltCanvas.export.open', "Open"), tooltip: '', class: undefined, enabled: true, run: () => this.openerService.open(reveal, { openExternal: true }) },
					{ id: 'volt.canvas.export.reveal', label: localize('voltCanvas.export.reveal', "Show in Folder"), tooltip: '', class: undefined, enabled: true, run: () => this.commandService.executeCommand('revealFileInOS', format === 'png' && result.files.length > 1 ? first : reveal) },
				],
			});
			return result;
		} catch (err) {
			this.logService.warn('[volt canvas] export failed', err);
			handle.progress.done();
			handle.updateSeverity(Severity.Error);
			handle.updateMessage(localize('voltCanvas.export.failed', "Could not export {0}: {1}", doc.title, err instanceof Error ? err.message : String(err)));
			return undefined;
		}
	}
}
