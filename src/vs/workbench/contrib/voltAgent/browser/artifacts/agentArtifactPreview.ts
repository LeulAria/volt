/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, Dimension, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../base/common/network.js';
import { isMacintosh, isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { EditorExtensionsRegistry } from '../../../../../editor/browser/editorExtensions.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { DiffEditorWidget } from '../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { MarkdownRenderer } from '../../../../../editor/browser/widget/markdownRenderer/browser/markdownRenderer.js';
import { IEditorOptions } from '../../../../../editor/common/config/editorOptions.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { artifactExtension, artifactKind, formatArtifactSize, isTextArtifact, IVoltArtifact, IVoltArtifactVersion, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { OfficeAnchor, OfficePin, OfficeSelection } from '../../common/officeProtocol.js';
import { columnName, DocxBlock, IOfficeRun, IPresentation, ISheet, ISlide, officeText, readDelimited, readDocx, readPptx, readXlsx } from '../../common/officeDocument.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { PdfEditor } from '../pdf/pdfEditor.js';
import { PdfEditorInput } from '../pdf/pdfEditorInput.js';
import { createVoltSegmented } from '../ui/segmented/voltSegmented.js';
import { IAgentArtifactActions } from './agentArtifactActions.js';
import { artifactKindIcon } from './agentArtifactInput.js';
import { artifactTypeLabel } from './agentArtifactModel.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { AgentOfficeCompare, AgentOfficeView, comparesInOffice, officeFits } from './agentOfficeView.js';
import { IOfficeRuntime } from './officeWebview.js';

/** Text read into the preview; the rest of a longer file is left out. */
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
/** A file the app's own protocol does not stream is read into memory, up to this size. */
const MAX_BLOB_BYTES = 512 * 1024 * 1024;
const MAX_OFFICE_BYTES = 100 * 1024 * 1024;
const MAX_TABLE_ROWS = 1_000;

/** How Word and PowerPoint name an alignment, where CSS has another word. */
const WORD_ALIGN: Readonly<Record<string, string>> = { both: 'justify', end: 'right' };
const SLIDE_ALIGN: Readonly<Record<string, string>> = { ctr: 'center', r: 'right', just: 'justify' };

/** `source` shows a text file as it is written. */
export type ArtifactPreviewMode = 'preview' | 'source';

/** Whether a version's text is worth switching to beside its preview. */
export function hasSourceView(name: string): boolean {
	return isTextArtifact(name) && artifactExtension(name) !== 'txt';
}

/** Whether two versions are compared as text (else they are shown side by side). */
export function comparesAsText(name: string): boolean {
	return isTextArtifact(name) || ['docx', 'xlsx', 'pptx'].includes(artifactExtension(name));
}

/** What of an artifact a comment can be about: the views that know what is selected in them. */
export function takesComments(name: string): boolean {
	return ['xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'docx', 'doc', 'pdf', 'md', 'markdown'].includes(artifactExtension(name));
}

/**
 * Shows one version of an artifact, or two against each other. Workbooks, decks, documents and PDFs open
 * in their editors (agentOfficeView.ts), loaded only then; images, video and audio in the page, Markdown
 * as replies draw it. Without the editors' extension, PDFs show in Chromium's viewer and Office files as
 * officeDocument.ts reads them. An older version always comes from the stored copy and cannot be edited.
 */
export class AgentArtifactPreview extends Disposable {

	private readonly shown = this._register(new MutableDisposable<DisposableStore>());
	private readonly layouts = new Set<() => void>();
	private markdownRenderer: MarkdownRenderer | undefined;
	/** What is on show, so an unrelated change does not start it again. */
	private key: string | undefined;
	private picking = false;
	/** The last edits of the text that was open before, on their way to the file. */
	private leaving: Promise<unknown> = Promise.resolve();
	private marker: ((anchor: OfficeAnchor) => void) | undefined;

	private readonly _onDidSelect = this._register(new Emitter<OfficeSelection | undefined>());
	readonly onDidSelect = this._onDidSelect.event;
	private readonly _onDidAsk = this._register(new Emitter<OfficeSelection>());
	readonly onDidAsk = this._onDidAsk.event;
	private readonly _onDidPickPin = this._register(new Emitter<number>());
	readonly onDidPickPin = this._onDidPickPin.event;
	/** What the bar shows of the editor (saving, undo) changed, or another editor opened. */
	private readonly _onDidChangeOffice = this._register(new Emitter<void>());
	readonly onDidChangeOffice = this._onDidChangeOffice.event;
	/** The artifact whose own file is open as text. */
	private editedSource: string | undefined;
	/** The editor on show, when the file has one. */
	office: AgentOfficeView | undefined;

	constructor(
		private readonly host: HTMLElement,
		private readonly group: IEditorGroup,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IAgentArtifactActions private readonly actions: IAgentArtifactActions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileService private readonly fileService: IFileService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IOfficeRuntime private readonly officeRuntime: IOfficeRuntime,
		@ITextModelService private readonly textModelService: ITextModelService,
		@ITextFileService private readonly textFileService: ITextFileService,
	) {
		super();
		const observer = new (getWindow(host).ResizeObserver)(() => this.layout());
		observer.observe(host);
		this._register(toDisposable(() => observer.disconnect()));
	}

	layout(): void {
		for (const layout of this.layouts) {
			layout();
		}
	}

	clear(): void {
		this.key = undefined;
		this.shown.clear();
		this.layouts.clear();
		this.marker = undefined;
		for (const child of [...this.host.children]) {
			// An editor on its way out stays until its last edits are saved, unseen.
			if (!child.classList.contains('volt-office-leaving')) {
				child.remove();
			}
		}
		this._onDidSelect.fire(undefined);
	}

	/** Select: what is clicked is picked to comment on. */
	pick(on: boolean): void {
		this.picking = on;
		this.host.classList.toggle('picking', on);
		this.office?.pick(on);
	}

	reveal(anchor: OfficeAnchor): void {
		this.office?.reveal(anchor);
		this.marker?.(anchor);
	}

	pins(pins: readonly OfficePin[]): void {
		this.office?.pins(pins);
	}

	show(artifact: IVoltArtifact, version: IVoltArtifactVersion, mode: ArtifactPreviewMode): void {
		if (mode === 'preview' && this.office?.adopt(artifact, version)) {
			this.key = `${version.id}:${mode}`;
			return;
		}
		if (mode === 'source' && this.editedSource === artifact.id && version.id === artifact.currentVersionId) {
			// The version it just made: the caret stays where it is.
			this.key = `${version.id}:${mode}`;
			return;
		}
		const store = this.start(`${version.id}:${mode}`);
		if (store) {
			void this.draw(append(this.host, $('.volt-artifact-pane')), artifact, version, mode, store);
		}
	}

	compare(artifact: IVoltArtifact, before: IVoltArtifactVersion, after: IVoltArtifactVersion): void {
		const store = this.start(`${before.id}:${after.id}`);
		if (!store) {
			return;
		}
		if (comparesAsText(before.fileName) && comparesAsText(after.fileName)) {
			void this.drawComparison(append(this.host, $('.volt-artifact-pane')), before, after, store);
			return;
		}
		const sides = append(this.host, $('.volt-artifact-sides'));
		for (const version of [before, after]) {
			const side = append(sides, $('.volt-artifact-side'));
			const caption = append(side, $('.volt-artifact-side-caption'));
			append(caption, $('span.volt-artifact-chip')).textContent = versionLabel(version);
			append(caption, $('span')).textContent = version.id === artifact.currentVersionId ? localize('voltArtifacts.current', "Current") : formatArtifactSize(version.size);
			void this.draw(append(side, $('.volt-artifact-pane')), artifact, version, 'preview', store);
		}
	}

	private start(key: string): DisposableStore | undefined {
		if (key === this.key) {
			return undefined;
		}
		this.clear();
		this.key = key;
		return this.shown.value = new DisposableStore();
	}

	private async draw(pane: HTMLElement, artifact: IVoltArtifact, version: IVoltArtifactVersion, mode: ArtifactPreviewMode, store: DisposableStore): Promise<void> {
		const resource = this.artifacts.versionResource(version);
		const extension = artifactExtension(version.fileName);
		pane.classList.add('loading');
		try {
			await this.leaving;
			// `csv` in its editor too: a sheet is easier to change than commas.
			const root = mode === 'preview' && officeFits(version) ? await this.officeRuntime.root() : undefined;
			if (store.isDisposed) {
				return;
			}
			if (root) {
				await this.drawOffice(pane, root, artifact, version, store);
			} else if (mode === 'source') {
				await this.drawSource(pane, artifact, version, store);
			} else if (extension === 'pdf' && !isWeb) {
				this.drawPdf(pane, resource, store);
			} else if (extension === 'md' || extension === 'markdown') {
				this.drawMarkdown(pane, await this.currentText(artifact, version), store);
			} else if (extension === 'csv' || extension === 'tsv') {
				this.drawSheets(pane, [readDelimited(await this.readText(resource), extension === 'tsv' ? '\t' : ',')], store);
			} else if (extension === 'docx' && version.size <= MAX_OFFICE_BYTES) {
				this.drawDocument(pane, await readDocx(await this.read(resource)), store);
			} else if (extension === 'xlsx' && version.size <= MAX_OFFICE_BYTES) {
				this.drawSheets(pane, await readXlsx(await this.read(resource)), store);
			} else if (extension === 'pptx' && version.size <= MAX_OFFICE_BYTES) {
				this.drawSlides(pane, await readPptx(await this.read(resource)), store);
			} else if (['image', 'video', 'audio'].includes(artifactKind(version.fileName) ?? '')) {
				await this.drawMedia(pane, resource, artifact, version, store);
			} else if (extension === 'pdf' && isWeb) {
				await this.drawPdfFrame(pane, resource, version, store);
			} else if (isTextArtifact(version.fileName)) {
				await this.drawSource(pane, artifact, version, store);
			} else {
				this.drawCard(pane, artifact, version, localize('voltArtifacts.noPreview', "Volt has no preview for this type of file."), store);
			}
		} catch {
			if (!store.isDisposed) {
				this.drawCard(pane, artifact, version, localize('voltArtifacts.unreadable', "This version could not be shown. The file may be damaged."), store);
			}
		} finally {
			pane.classList.remove('loading');
		}
	}

	private async read(resource: URI): Promise<Uint8Array> {
		return (await this.fileService.readFile(resource)).value.buffer;
	}

	private async readText(resource: URI): Promise<string> {
		return (await this.fileService.readFile(resource, { length: MAX_TEXT_BYTES })).value.toString();
	}

	/** An address the page can load the file from: streamed by the app where it can be, else a copy in memory. */
	private async mediaUrl(resource: URI, version: IVoltArtifactVersion, store: DisposableStore): Promise<string | undefined> {
		if (!isWeb && resource.scheme === Schemas.file && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'mp4'].includes(artifactExtension(version.fileName))) {
			return FileAccess.uriToBrowserUri(resource).toString(true);
		}
		if (version.size > MAX_BLOB_BYTES) {
			return undefined;
		}
		const url = URL.createObjectURL(new Blob([await this.read(resource) as Uint8Array<ArrayBuffer>], { type: version.mimeType }));
		if (store.isDisposed) {
			URL.revokeObjectURL(url);
			return undefined;
		}
		store.add(toDisposable(() => URL.revokeObjectURL(url)));
		return url;
	}

	/** The current version's text is the file's own, with what was typed since; an older one's is the stored copy. */
	async currentText(artifact: IVoltArtifact, version: IVoltArtifactVersion): Promise<string> {
		if (version.id === artifact.currentVersionId) {
			const text = await this.readText(this.artifacts.fileResource(artifact)).catch(() => undefined);
			if (text !== undefined) {
				return text;
			}
		}
		return this.readText(this.artifacts.versionResource(version));
	}

	//#region Editors

	private drawOffice(pane: HTMLElement, root: URI, artifact: IVoltArtifact, version: IVoltArtifactVersion, store: DisposableStore): Promise<void> {
		pane.classList.add('office');
		// Not in `store`: it may outlive the preview by a moment, to save.
		const view = this.office = this.instantiationService.createInstance(AgentOfficeView, pane, root, artifact, version);
		store.add(toDisposable(() => {
			if (this.office === view) {
				this.office = undefined;
			}
			// Whoever clears the preview draws the bar after it: told here, the bar would open this file again.
			view.release();
		}));
		store.add(view.onDidSelect(selection => this._onDidSelect.fire(selection)));
		store.add(view.onDidAsk(selection => this._onDidAsk.fire(selection)));
		store.add(view.onDidPickPin(number => this._onDidPickPin.fire(number)));
		store.add(view.onDidChangeState(() => this._onDidChangeOffice.fire()));
		view.pick(this.picking);
		this._onDidChangeOffice.fire();
		return new Promise((resolve, reject) => {
			store.add(view.onDidOpen(() => {
				resolve();
				this._onDidChangeOffice.fire();
			}));
			store.add(view.onDidFail(message => reject(new Error(message))));
			store.add(toDisposable(() => resolve()));
		});
	}

	private async drawComparison(pane: HTMLElement, before: IVoltArtifactVersion, after: IVoltArtifactVersion, store: DisposableStore): Promise<void> {
		const root = comparesInOffice(before.fileName) && comparesInOffice(after.fileName) ? await this.officeRuntime.root() : undefined;
		if (store.isDisposed) {
			return;
		}
		if (!root) {
			await this.drawDiff(pane, before, after, store);
			return;
		}
		pane.classList.add('loading', 'office');
		const compare = store.add(this.instantiationService.createInstance(AgentOfficeCompare, pane, root, { version: before, label: versionLabel(before) }, { version: after, label: versionLabel(after) }));
		store.add(compare.onDidOpen(() => pane.classList.remove('loading')));
		store.add(compare.onDidFail(() => {
			// Damaged, or more than the page can compare: their text still tells.
			pane.replaceChildren();
			pane.classList.remove('office');
			void this.drawDiff(pane, before, after, store);
		}));
	}

	//#endregion

	//#region PDF and media

	/** The PDF tab's own viewer, on the stored copy, without its strip of thumbnails: the panel is narrow. */
	private drawPdf(pane: HTMLElement, resource: URI, store: DisposableStore): void {
		const host = append(pane, $('.volt-artifact-fill'));
		const editor = store.add(this.instantiationService.createInstance(PdfEditor, this.group));
		editor.create(host);
		editor.setVisible(true);
		const input = store.add(this.instantiationService.createInstance(PdfEditorInput, resource.with({ fragment: 'navpanes=0' })));
		void editor.setInput(input, undefined, {}, CancellationToken.None);
		store.add(toDisposable(() => editor.clearInput()));
		this.fit(host, (width, height) => editor.layout(new Dimension(width, height)), store);
	}

	private async drawPdfFrame(pane: HTMLElement, resource: URI, version: IVoltArtifactVersion, store: DisposableStore): Promise<void> {
		const url = await this.mediaUrl(resource, version, store);
		if (url) {
			const frame = append(pane, $('iframe.volt-artifact-fill')) as HTMLIFrameElement;
			frame.title = version.fileName;
			frame.src = url;
		}
	}

	private async drawMedia(pane: HTMLElement, resource: URI, artifact: IVoltArtifact, version: IVoltArtifactVersion, store: DisposableStore): Promise<void> {
		const url = await this.mediaUrl(resource, version, store);
		if (store.isDisposed) {
			return;
		}
		const failed = () => {
			pane.replaceChildren();
			this.drawCard(pane, artifact, version, localize('voltArtifacts.cannotPlay', "This file could not be shown here."), store);
		};
		if (!url) {
			failed();
			return;
		}
		const kind = artifactKind(version.fileName);
		if (kind === 'image') {
			const stage = append(pane, $('.volt-artifact-image'));
			const image = append(stage, $('img')) as HTMLImageElement;
			image.alt = version.fileName;
			image.draggable = false;
			store.add(addDisposableListener(image, 'error', failed));
			store.add(addDisposableListener(image, 'load', () => {
				append(pane, $('.volt-artifact-facts')).textContent = image.naturalWidth ? `${image.naturalWidth} x ${image.naturalHeight}` : '';
			}));
			// A click switches between the whole picture and its real pixels.
			store.add(addDisposableListener(image, 'click', e => {
				const box = image.getBoundingClientRect();
				const at = { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height };
				if (!stage.classList.toggle('actual')) {
					return;
				}
				stage.scrollTo(at.x * image.offsetWidth - stage.clientWidth / 2, at.y * image.offsetHeight - stage.clientHeight / 2);
			}));
			image.src = url;
			return;
		}
		const player = append(pane, $(kind === 'video' ? 'video.volt-artifact-video' : 'audio.volt-artifact-audio')) as HTMLMediaElement;
		player.controls = true;
		player.preload = 'metadata';
		store.add(addDisposableListener(player, 'error', failed));
		store.add(toDisposable(() => {
			player.pause();
			player.removeAttribute('src');
			player.load();
		}));
		player.src = url;
	}

	//#endregion

	//#region Text

	private drawMarkdown(pane: HTMLElement, text: string, store: DisposableStore): void {
		if (store.isDisposed) {
			return;
		}
		this.markdownRenderer ??= this.instantiationService.createInstance(MarkdownRenderer, {});
		const page = append(append(pane, $('.volt-artifact-scroll')), $('.volt-artifact-page'));
		// Front matter is data about the document, not part of it.
		renderMarkdownInto(page, text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?\n/, ''), {
			markdownRenderer: this.markdownRenderer,
			store,
			blockState: {},
			onToggle: () => undefined,
			onScroll: () => undefined,
			instantiationService: this.instantiationService,
			languageService: this.languageService,
			onOpenUrl: url => void this.openerService.open(url),
		});
		this.selectText(pane, page, store);
	}

	/** Lets text of `page` be commented on: what is selected, or the block clicked with Select on. */
	private selectText(pane: HTMLElement, page: HTMLElement, store: DisposableStore): void {
		const win = getWindow(pane);
		const shorten = (text: string) => {
			const line = text.replace(/\s+/g, ' ').trim();
			return line.length > 600 ? `${line.slice(0, 597)}...` : line;
		};
		const headingOf = (node: Node | null) => {
			let element = node instanceof win.HTMLElement ? node : node?.parentElement ?? null;
			while (element && element.parentElement !== page && element !== page) {
				element = element.parentElement;
			}
			for (let at: Element | null = element; at && at !== page; at = at.previousElementSibling) {
				if (/^H[1-6]$/.test(at.tagName)) {
					return shorten(at.textContent ?? '').slice(0, 60);
				}
			}
			return undefined;
		};
		const tell = (quote: string, rect: DOMRect, node: Node | null, picked: boolean) => {
			const frame = this.host.getBoundingClientRect();
			this._onDidSelect.fire({
				label: headingOf(node) ?? localize('voltArtifacts.text', "Text"),
				quote,
				anchor: { type: 'text', quote: quote.slice(0, 120) },
				at: { x: rect.left - frame.left, y: rect.top - frame.top, w: rect.width, h: rect.height },
				picked,
			});
		};
		const blocks = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, table, img, svg';
		store.add(addDisposableListener(page, 'click', e => {
			const block = this.picking && e.target instanceof win.Element ? e.target.closest<HTMLElement>(blocks) : null;
			if (block) {
				e.preventDefault();
				e.stopPropagation();
				tell(shorten(block.textContent ?? '') || block.getAttribute('alt') || block.tagName.toLowerCase(), block.getBoundingClientRect(), block, true);
			}
		}, true));
		store.add(addDisposableListener(pane, 'mousedown', () => this._onDidSelect.fire(undefined)));
		store.add(addDisposableListener(win, 'mouseup', () => store.add(disposableTimeout(() => {
			const selected = win.getSelection();
			if (this.picking || !selected?.rangeCount || selected.isCollapsed || !page.contains(selected.anchorNode)) {
				return;
			}
			const quote = shorten(selected.toString());
			if (quote) {
				tell(quote, selected.getRangeAt(0).getBoundingClientRect(), selected.anchorNode, false);
			}
		}, 0))));
		this.marker = anchor => {
			if (anchor.type !== 'text') {
				return;
			}
			const wanted = anchor.quote.slice(0, 60);
			const block = [...page.querySelectorAll<HTMLElement>(blocks)].findLast(element => shorten(element.textContent ?? '').includes(wanted));
			if (block) {
				block.scrollIntoView({ block: 'center' });
				block.classList.add('volt-artifact-flash');
				store.add(disposableTimeout(() => block.classList.remove('volt-artifact-flash'), 1100));
			}
		};
	}

	private editorOptions(): IEditorOptions {
		return {
			...this.configurationService.getValue<IEditorOptions>('editor'),
			readOnly: true,
			domReadOnly: true,
			minimap: { enabled: false },
			wordWrap: 'on',
			lineNumbersMinChars: 3,
			glyphMargin: false,
			scrollBeyondLastLine: false,
			renderLineHighlight: 'none',
			overviewRulerBorder: false,
			fixedOverflowWidgets: true,
			automaticLayout: false,
			stickyScroll: { enabled: false },
			padding: { top: 12, bottom: 12 },
		};
	}

	private textModel(text: string, name: string, store: DisposableStore) {
		const uri = URI.from({ scheme: 'volt-artifact-text', path: `/${generateUuid()}/${name}` });
		return store.add(this.modelService.createModel(text, this.languageService.createByFilepathOrFirstLine(uri), uri, false));
	}

	/** The current version's source is the project's file, edited in place and saved as it is typed; an older one's is read-only. */
	private async drawSource(pane: HTMLElement, artifact: IVoltArtifact, version: IVoltArtifactVersion, store: DisposableStore): Promise<void> {
		const file = this.artifacts.fileResource(artifact);
		const live = version.id === artifact.currentVersionId && await this.fileService.exists(file).catch(() => false);
		const reference = live ? await this.textModelService.createModelReference(file).catch(() => undefined) : undefined;
		const text = reference ? '' : await this.readText(this.artifacts.versionResource(version));
		if (store.isDisposed) {
			reference?.dispose();
			return;
		}
		const host = append(pane, $('.volt-artifact-fill'));
		const editor = store.add(this.instantiationService.createInstance(CodeEditorWidget, host, { ...this.editorOptions(), ...(reference ? { readOnly: false, domReadOnly: false } : {}), ariaLabel: version.fileName }, {
			isSimpleWidget: false,
			contributions: EditorExtensionsRegistry.getEditorContributions(),
		}));
		this.fit(host, (width, height) => editor.layout({ width, height }), store);
		if (!reference) {
			editor.setModel(this.textModel(text, version.fileName, store));
			return;
		}
		editor.setModel(reference.object.textEditorModel);
		this.editedSource = artifact.id;
		let edited = false;
		const keep = async () => {
			if (edited) {
				edited = false;
				save.cancel();
				await this.textFileService.save(file);
				await this.artifacts.saveVersion(artifact, localize('voltArtifacts.editedHere', "Edited in Volt"));
			}
		};
		const save = store.add(new RunOnceScheduler(() => void this.textFileService.save(file), 800));
		store.add(editor.onDidChangeModelContent(e => {
			if (!e.isFlush) {
				edited = true;
				save.schedule();
			}
		}));
		// Cmd+S makes a version, as in the other editors.
		store.add(addDisposableListener(host, 'keydown', e => {
			if ((isMacintosh ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyS') {
				e.preventDefault();
				e.stopPropagation();
				void keep();
			}
		}, true));
		store.add(toDisposable(() => {
			this.editedSource = undefined;
			// One version for what was typed while it was open.
			this.leaving = keep().catch(() => undefined).finally(() => reference.dispose());
		}));
	}

	private async drawDiff(pane: HTMLElement, before: IVoltArtifactVersion, after: IVoltArtifactVersion, store: DisposableStore): Promise<void> {
		pane.classList.add('loading');
		try {
			const [original, modified] = await Promise.all([before, after].map(async version => {
				const resource = this.artifacts.versionResource(version);
				return isTextArtifact(version.fileName) ? this.readText(resource) : await officeText(artifactExtension(version.fileName), await this.read(resource)) ?? '';
			}));
			if (store.isDisposed) {
				return;
			}
			// An Office file is compared by its text, whatever its own name says.
			const name = (version: IVoltArtifactVersion) => isTextArtifact(version.fileName) ? version.fileName : `${version.fileName}.txt`;
			const host = append(pane, $('.volt-artifact-fill'));
			const contributions = { isSimpleWidget: false, contributions: EditorExtensionsRegistry.getEditorContributions() };
			const editor = store.add(this.instantiationService.createInstance(DiffEditorWidget, host, {
				...this.editorOptions(),
				renderSideBySide: true,
				useInlineViewWhenSpaceIsLimited: true,
				renderSideBySideInlineBreakpoint: 720,
				hideUnchangedRegions: { enabled: true },
				renderOverviewRuler: false,
				diffWordWrap: 'on',
				originalAriaLabel: versionLabel(before),
				modifiedAriaLabel: versionLabel(after),
			}, { originalEditor: contributions, modifiedEditor: contributions }));
			// The editor lets go of the models before they are disposed.
			const models = { original: this.textModel(original, name(before), store), modified: this.textModel(modified, name(after), store) };
			editor.setModel(models);
			this.fit(host, (width, height) => editor.layout({ width, height }), store);
			store.add(editor.onDidUpdateDiff(() => {
				const none = editor.getDiffComputationResult()?.identical;
				pane.querySelector('.volt-artifact-same')?.remove();
				if (none) {
					append(pane, $('.volt-artifact-same')).textContent = localize('voltArtifacts.sameText', "The text of these versions is the same.");
				}
			}));
		} catch {
			if (!store.isDisposed) {
				append(pane, $('.volt-artifact-same')).textContent = localize('voltArtifacts.cannotCompare', "These versions could not be compared.");
			}
		} finally {
			pane.classList.remove('loading');
		}
	}

	/** Lays `host` out now and whenever the preview changes size. */
	private fit(host: HTMLElement, layout: (width: number, height: number) => void, store: DisposableStore): void {
		const run = () => layout(host.clientWidth, host.clientHeight);
		this.layouts.add(run);
		store.add(toDisposable(() => this.layouts.delete(run)));
		run();
	}

	//#endregion

	//#region Office

	private image(image: { readonly bytes: Uint8Array; readonly mime: string }, store: DisposableStore): HTMLImageElement {
		const element = $('img') as HTMLImageElement;
		const url = URL.createObjectURL(new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mime }));
		store.add(toDisposable(() => URL.revokeObjectURL(url)));
		element.alt = '';
		element.src = url;
		return element;
	}

	private runs(parent: HTMLElement, runs: readonly IOfficeRun[], sized: (points: number) => string | undefined): void {
		for (const run of runs) {
			const span = append(parent, $(run.href ? 'a' : 'span'));
			span.textContent = run.text;
			span.classList.toggle('bold', !!run.bold);
			span.classList.toggle('italic', !!run.italic);
			span.classList.toggle('underline', !!run.underline);
			if (run.color) {
				span.style.color = run.color;
			}
			const size = run.size ? sized(run.size) : undefined;
			if (size) {
				span.style.fontSize = size;
			}
			if (run.href) {
				const href = run.href;
				this.shown.value?.add(addDisposableListener(span, 'click', e => {
					e.preventDefault();
					void this.openerService.open(href, { openExternal: true });
				}));
			}
		}
	}

	/** On a white sheet in every theme, as it prints: the document's colors were picked for paper. */
	private drawDocument(pane: HTMLElement, blocks: readonly DocxBlock[], store: DisposableStore): void {
		if (store.isDisposed) {
			return;
		}
		const paper = append(append(pane, $('.volt-artifact-scroll.desk')), $('.volt-artifact-paper'));
		const draw = (parent: HTMLElement, inside: readonly DocxBlock[]) => {
			const counters: number[] = [];
			let numbered: boolean | undefined;
			for (const block of inside) {
				if (block.type === 'table') {
					counters.length = 0;
					const body = append(append(parent, $('table')), $('tbody'));
					for (const row of block.rows) {
						const line = append(body, $('tr'));
						for (const cell of row) {
							draw(append(line, $('td')), cell);
						}
					}
					continue;
				}
				const element = append(parent, $(block.heading ? `h${block.heading}` : 'p'));
				if (block.align) {
					element.style.textAlign = WORD_ALIGN[block.align] ?? block.align;
				}
				if (block.list !== undefined) {
					// Bullets, then numbers: another list, counting from one.
					if (block.list === 0 && numbered !== !!block.numbered) {
						numbered = !!block.numbered;
						counters.length = 0;
					}
					element.classList.add('list');
					element.style.setProperty('--volt-artifact-level', String(block.list));
					counters.length = block.list + 1;
					counters[block.list] = (counters[block.list] ?? 0) + 1;
					append(element, $('span.marker')).textContent = block.numbered ? `${counters[block.list]}.` : '\u2022';
				} else {
					counters.length = 0;
				}
				this.runs(append(element, $('span.text')), block.runs, points => block.heading ? undefined : `${points}pt`);
				for (const image of block.images) {
					element.appendChild(this.image(image, store));
				}
			}
		};
		draw(paper, blocks);
	}

	private drawSheets(pane: HTMLElement, sheets: readonly ISheet[], store: DisposableStore): void {
		if (store.isDisposed) {
			return;
		}
		pane.classList.add('sheets');
		const scroll = append(pane, $('.volt-artifact-scroll'));
		scroll.tabIndex = 0;
		const show = (sheet: ISheet | undefined) => {
			scroll.replaceChildren();
			scroll.scrollTo(0, 0);
			const columns = Math.max(0, ...sheet?.rows.map(row => row.length) ?? []);
			if (!sheet || !columns) {
				append(scroll, $('.volt-artifact-empty')).textContent = localize('voltArtifacts.emptySheet', "This sheet is empty.");
				return;
			}
			const table = append(scroll, $('table.volt-artifact-grid'));
			const head = append(append(table, $('thead')), $('tr'));
			append(head, $('th.corner'));
			for (let column = 0; column < columns; column++) {
				append(head, $('th')).textContent = columnName(column);
			}
			const body = append(table, $('tbody'));
			for (const [index, row] of sheet.rows.slice(0, MAX_TABLE_ROWS).entries()) {
				const line = append(body, $('tr'));
				append(line, $('th')).textContent = String(index + 1);
				for (let column = 0; column < columns; column++) {
					const cell = append(line, $(sheet.numbers.has(`${index}:${column}`) ? 'td.number' : 'td'));
					cell.textContent = row[column] ?? '';
				}
			}
			if (sheet.truncated || sheet.rows.length > MAX_TABLE_ROWS) {
				append(scroll, $('.volt-artifact-empty')).textContent = localize('voltArtifacts.moreRows', "Only the first {0} rows are shown.", MAX_TABLE_ROWS.toLocaleString());
			}
		};
		if (sheets.length > 1) {
			const bar = append(pane, $('.volt-artifact-tabs'));
			const tabs = createVoltSegmented(bar, sheets.map((sheet, index) => ({ id: String(index), label: sheet.name })), '0', id => show(sheets[Number(id)]), store, 'small');
			getWindow(pane).requestAnimationFrame(() => tabs.sync());
		}
		show(sheets[0]);
	}

	private drawSlides(pane: HTMLElement, presentation: IPresentation, store: DisposableStore): void {
		if (store.isDisposed) {
			return;
		}
		const list = append(append(pane, $('.volt-artifact-scroll.desk')), $('.volt-artifact-slides'));
		for (const [index, slide] of presentation.slides.entries()) {
			const row = append(list, $('.volt-artifact-slide-row'));
			append(row, $('span.volt-artifact-slide-number')).textContent = String(index + 1);
			this.drawSlide(append(row, $('.volt-artifact-slide')), presentation, slide, store);
		}
	}

	/** Sizes are in the slide's own width (container units), so a slide scales as one picture. */
	private drawSlide(element: HTMLElement, presentation: IPresentation, slide: ISlide, store: DisposableStore): void {
		const points = (value: number) => `${value / presentation.width * 100}cqw`;
		element.style.aspectRatio = `${presentation.width} / ${presentation.height}`;
		element.style.background = slide.background ?? '#ffffff';
		element.style.color = slide.foreground;
		for (const shape of slide.shapes) {
			const box = append(element, $('.volt-artifact-shape'));
			box.style.left = `${shape.x * 100}%`;
			box.style.top = `${shape.y * 100}%`;
			box.style.width = `${shape.width * 100}%`;
			box.style.height = `${shape.height * 100}%`;
			box.style.fontSize = points(shape.fontSize);
			box.classList.toggle('round', !!shape.round);
			box.classList.toggle('middle', shape.anchor === 'ctr');
			box.classList.toggle('bottom', shape.anchor === 'b');
			if (shape.fill) {
				box.style.background = shape.fill;
			}
			if (shape.color) {
				box.style.color = shape.color;
			}
			if (shape.image) {
				box.appendChild(this.image(shape.image, store));
			}
			if (shape.table) {
				const body = append(append(box, $('table')), $('tbody'));
				for (const row of shape.table) {
					const line = append(body, $('tr'));
					for (const cell of row) {
						append(line, $('td')).textContent = cell;
					}
				}
			}
			for (const paragraph of shape.paragraphs) {
				const line = append(box, $('p'));
				line.classList.toggle('bullet', !!paragraph.bullet);
				line.style.setProperty('--volt-artifact-level', String(paragraph.level));
				if (paragraph.align) {
					line.style.textAlign = SLIDE_ALIGN[paragraph.align] ?? 'left';
				}
				this.runs(line, paragraph.runs, points);
			}
		}
	}

	//#endregion

	/** For a type with no preview: what it is, and the ways out. */
	private drawCard(pane: HTMLElement, artifact: IVoltArtifact, version: IVoltArtifactVersion, message: string, store: DisposableStore): void {
		const card = append(pane, $('.volt-artifact-card-empty'));
		card.appendChild(renderIcon(artifactKindIcon(artifact.kind)));
		append(card, $('.title')).textContent = version.fileName;
		append(card, $('.facts')).textContent = `${artifactTypeLabel({ name: version.fileName, kind: artifact.kind })} \u00b7 ${formatArtifactSize(version.size)}`;
		append(card, $('.message')).textContent = message;
		const buttons = append(card, $('.buttons'));
		if (!isWeb) {
			const open = store.add(createVoltButton(buttons, 'secondary'));
			open.label = localize('voltArtifacts.openApp', "Open in Default App");
			store.add(open.onDidClick(() => this.actions.openExternally(version)));
		}
		const download = store.add(createVoltButton(buttons, 'ghost'));
		download.label = localize('voltArtifacts.menu.download', "Download");
		store.add(download.onDidClick(() => this.actions.download(artifact, version)));
	}
}
