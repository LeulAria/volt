/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { append, $, getWindow } from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { isDark } from '../../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWebviewElement, IWebviewService, WebviewContentPurpose } from '../../../webview/browser/webview.js';
import { asWebviewUri, webviewRootResourceAuthority } from '../../../webview/common/webview.js';
import { HostMessage, ViewMessage } from '../../common/officeProtocol.js';

/** The built-in extension that holds the editors; disabling it turns them off. */
export const OFFICE_EXTENSION_ID = 'volt.office';

export const IOfficeRuntime = createDecorator<IOfficeRuntime>('voltOfficeRuntime');

export interface IOfficeRuntime {
	readonly _serviceBrand: undefined;
	/** Where the editors' files are; undefined when the extension is off or was not built. */
	root(): Promise<URI | undefined>;
}

class OfficeRuntime implements IOfficeRuntime {
	declare readonly _serviceBrand: undefined;

	constructor(@IExtensionService private readonly extensionService: IExtensionService) { }

	async root(): Promise<URI | undefined> {
		await this.extensionService.whenInstalledExtensionsRegistered();
		const extension = await this.extensionService.getExtension(OFFICE_EXTENSION_ID);
		return extension ? joinPath(extension.extensionLocation, 'dist') : undefined;
	}
}

registerSingleton(IOfficeRuntime, OfficeRuntime, InstantiationType.Delayed);

/**
 * One page of the editors (extensions/volt-office): it loads only the editor the file it is given needs,
 * in a process of its own, and goes with this object. It reaches no network and no file: bytes come and go as messages.
 */
export class OfficeWebview extends Disposable {

	private readonly _onDidReceive = this._register(new Emitter<ViewMessage>());
	readonly onDidReceive = this._onDidReceive.event;

	private readonly webview: IWebviewElement;
	private readonly ready = new DeferredPromise<void>();

	constructor(
		parent: HTMLElement,
		root: URI,
		@IWebviewService webviewService: IWebviewService,
		@IThemeService private readonly themeService: IThemeService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		const host = append(parent, $('.volt-office-host'));
		this._register(toDisposable(() => host.remove()));
		this.webview = this._register(webviewService.createWebviewElement({
			title: localize('voltOffice.page', "Document"),
			origin: `volt-office-${generateUuid()}`,
			options: { enableFindWidget: false, purpose: WebviewContentPurpose.CustomEditor, tryRestoreScrollPosition: false },
			contentOptions: { allowScripts: true, allowForms: true, localResourceRoots: [root] },
			extension: undefined,
		}));
		this._register(this.webview.onMessage(event => {
			const message = event.message as ViewMessage;
			if (message?.type === 'ready') {
				void this.ready.complete();
			}
			this._onDidReceive.fire(message);
		}));
		this._register(themeService.onDidColorThemeChange(theme => this.post({ type: 'theme', dark: isDark(theme.type) })));
		const remote = { isRemote: !!environmentService.remoteAuthority, authority: environmentService.remoteAuthority };
		const file = (name: string) => asWebviewUri(joinPath(root, name), remote).toString(true);
		const source = `https://*.${webviewRootResourceAuthority}`;
		const policy = [
			`default-src 'none'`,
			`script-src ${source} blob: 'wasm-unsafe-eval'`,
			`style-src ${source} blob: 'unsafe-inline'`,
			`img-src ${source} data: blob:`,
			`media-src data: blob:`,
			`font-src ${source} data: blob:`,
			`connect-src ${source} data: blob:`,
			`worker-src blob:`,
			`frame-src 'self' blob:`,
		].join('; ');
		this.webview.setHtml(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><link rel="stylesheet" href="${file('main.css')}"></head><body><div id="root"></div><script type="module" src="${file('main.js')}"></script></body></html>`);
		this.webview.mountTo(host, getWindow(host));
	}

	get dark(): boolean {
		return isDark(this.themeService.getColorTheme().type);
	}

	/** Sent once the page listens. */
	post(message: HostMessage): void {
		void this.ready.p.then(() => this._store.isDisposed ? undefined : this.webview.postMessage(message));
	}

	focus(): void {
		this.webview.focus();
	}
}
