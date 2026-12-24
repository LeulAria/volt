/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/pdfEditor.css';
import { addDisposableListener, Dimension } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { isPdfViewerResource, PDF_EDITOR_ID, PdfEditorInput, pdfFileUrl } from './pdfEditorInput.js';

/**
 * The viewer's own session, apart from the in-app browser's cookies and sign-ins. The name is one
 * the main process lets a `<webview>` attach in (`isBrowserGuestPartition`), where it also loses any
 * preload script and Node option and gets the browser's permission rules.
 */
const PDF_PARTITION = 'persist:volt-browser-pdf';

/** A changed file is shown again after the writes settle. */
const RELOAD_DELAY_MS = 400;

/** The parts of Electron's `<webview>` element the viewer uses. */
interface IPdfWebview extends HTMLElement {
	src: string;
	reload?(): void;
	stop?(): void;
	loadURL?(url: string): Promise<void>;
}

/** Whether the guest is on the file it was given: fragments, escaping and letter case aside. */
function isSamePage(url: string, expected: string): boolean {
	const plain = (value: string) => {
		const hash = value.indexOf('#');
		const page = hash === -1 ? value : value.slice(0, hash);
		try {
			return decodeURIComponent(page).toLowerCase();
		} catch {
			return page.toLowerCase();
		}
	};
	return plain(url) === plain(expected);
}

/**
 * Shows a PDF file with Chromium's built-in PDF viewer (its toolbar has zoom, pages, print and
 * download) in a `<webview>` that fills the editor. The page gets no Node, no popups and no way to
 * leave the file: a link in the document opens in the user's browser and the file is shown again.
 */
export class PdfEditor extends EditorPane {

	static readonly ID = PDF_EDITOR_ID;

	private root!: HTMLElement;
	private message!: HTMLElement;
	private webview: IPdfWebview | undefined;
	/** The `file:` URL the webview is meant to show; anything else it navigates to is undone. */
	private shownUrl: string | undefined;
	private readonly webviewStore = this._register(new DisposableStore());
	private readonly inputStore = this._register(new DisposableStore());
	private readonly reloadScheduler = this._register(new RunOnceScheduler(() => this.webview?.reload?.(), RELOAD_DELAY_MS));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super(PdfEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = parent.ownerDocument.createElement('div');
		this.root.className = 'volt-pdf-editor';
		this.message = parent.ownerDocument.createElement('div');
		this.message.className = 'volt-pdf-message';
		this.message.hidden = true;
		this.root.appendChild(this.message);
		parent.appendChild(this.root);
	}

	override async setInput(input: PdfEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		this.inputStore.clear();
		this.reloadScheduler.cancel();
		const resource = input.resource;
		if (isWeb || !isPdfViewerResource(resource)) {
			this.showMessage(localize('voltPdf.unsupported', "PDF files open here only from this computer's disk, in the desktop app."));
			return;
		}
		this.show(resource);
		this.inputStore.add(this.fileService.watch(resource));
		this.inputStore.add(this.fileService.onDidFilesChange(e => {
			if (e.contains(resource)) {
				this.reloadScheduler.schedule();
			}
		}));
	}

	override clearInput(): void {
		this.inputStore.clear();
		this.reloadScheduler.cancel();
		this.shownUrl = undefined;
		this.disposeWebview();
		super.clearInput();
	}

	private show(resource: URI): void {
		const url = pdfFileUrl(resource);
		this.message.hidden = true;
		if (this.webview && this.shownUrl === url) {
			return;
		}
		this.shownUrl = url;
		// A new guest per file: the viewer keeps no history to go back to another document.
		this.disposeWebview();
		const webview = this.root.ownerDocument.createElement('webview') as IPdfWebview;
		webview.setAttribute('partition', PDF_PARTITION);
		// Chromium's PDF viewer is a plugin. No `allowpopups`, no `nodeintegration`, no preload.
		webview.setAttribute('plugins', 'true');
		webview.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no');
		webview.setAttribute('src', url);
		this.webviewStore.add(addDisposableListener(webview, 'will-navigate', e => this.onWillNavigate((e as Event & { url?: string }).url)));
		this.webviewStore.add(addDisposableListener(webview, 'did-navigate', e => this.onDidNavigate((e as Event & { url?: string }).url)));
		this.webviewStore.add(addDisposableListener(webview, 'did-fail-load', e => {
			const failure = e as Event & { errorCode?: number; isMainFrame?: boolean };
			// -3 is an aborted load (a reload or a navigation in its place), not a failure.
			if (failure.isMainFrame && failure.errorCode !== -3) {
				this.showMessage(localize('voltPdf.failed', "This PDF could not be shown. The file may have been moved or deleted."));
			}
		}));
		this.webview = webview;
		this.root.appendChild(webview);
	}

	/** A link in the document: the guest stays on its file, and a web link goes to the user's browser. */
	private onWillNavigate(url: string | undefined): void {
		const expected = this.shownUrl;
		if (!url || !expected || isSamePage(url, expected)) {
			return;
		}
		this.webview?.stop?.();
		if (/^https?:/i.test(url)) {
			void this.openerService.open(URI.parse(url), { openExternal: true });
		}
	}

	/** The guest left its file all the same (the navigation was not stopped in time): show the file again. */
	private onDidNavigate(url: string | undefined): void {
		const expected = this.shownUrl;
		const webview = this.webview;
		if (!url || !expected || !webview || isSamePage(url, expected)) {
			return;
		}
		if (webview.loadURL) {
			webview.loadURL(expected).catch(() => undefined);
		} else {
			webview.src = expected;
		}
	}

	private showMessage(text: string): void {
		this.shownUrl = undefined;
		this.disposeWebview();
		this.message.textContent = text;
		this.message.hidden = false;
	}

	private disposeWebview(): void {
		this.webviewStore.clear();
		this.webview?.remove();
		this.webview = undefined;
	}

	override focus(): void {
		super.focus();
		this.webview?.focus();
	}

	override layout(dimension: Dimension): void {
		// The webview fills the root through CSS; the root follows the editor's size.
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
	}

	override dispose(): void {
		this.disposeWebview();
		super.dispose();
	}
}
