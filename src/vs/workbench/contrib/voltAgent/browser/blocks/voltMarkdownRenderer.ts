/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MarkdownRenderOptions, renderMarkdown } from '../../../../../base/browser/markdownRenderer.js';
import { createTrustedTypesPolicy } from '../../../../../base/browser/trustedTypes.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { openLinkFromMarkdown } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { PLAINTEXT_LANGUAGE_ID } from '../../../../../editor/common/languages/modesRegistry.js';
import { tokenizeToString } from '../../../../../editor/common/languages/textToHtmlTokenizer.js';
import { applyFontInfo } from '../../../../../editor/browser/config/domFontInfo.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import '../media/renderedMarkdown.css';

export interface IMarkdownRenderResult extends IDisposable {
	readonly element: HTMLElement;
}

export interface IMarkdownRendererOptions {
	readonly editor?: ICodeEditor;
	readonly codeBlockFontFamily?: string;
	readonly codeBlockFontSize?: string;
}

/**
 * Volt's chat markdown renderer: code blocks are drawn with the editor's tokenizer.
 *
 * VS Code 1.106 replaced this class with IMarkdownRendererService. Volt keeps its own copy so the chat's
 * code block markup and fonts stay as they are when upstream changes that service.
 */
export class MarkdownRenderer {

	private static _ttpTokenizer = createTrustedTypesPolicy('tokenizeToString', {
		createHTML(html: string) {
			return html;
		}
	});

	constructor(
		private readonly _options: IMarkdownRendererOptions,
		@ILanguageService private readonly _languageService: ILanguageService,
		@IOpenerService private readonly _openerService: IOpenerService,
	) { }

	render(markdown: IMarkdownString, options?: MarkdownRenderOptions, outElement?: HTMLElement): IMarkdownRenderResult {
		const rendered = renderMarkdown(markdown, {
			codeBlockRenderer: (alias, value) => this.renderCodeBlock(alias, value),
			actionHandler: (link, mdStr) => this.openMarkdownLink(link, mdStr),
			...options,
		}, outElement);
		rendered.element.classList.add('rendered-markdown');
		return rendered;
	}

	private async renderCodeBlock(languageAlias: string | undefined, value: string): Promise<HTMLElement> {
		// In markdown,
		// it is possible that we stumble upon language aliases (e.g.js instead of javascript)
		// it is possible no alias is given in which case we fall back to the current editor lang
		let languageId: string | undefined | null;
		if (languageAlias) {
			languageId = this._languageService.getLanguageIdByLanguageName(languageAlias);
		} else if (this._options.editor) {
			languageId = this._options.editor.getModel()?.getLanguageId();
		}
		if (!languageId) {
			languageId = PLAINTEXT_LANGUAGE_ID;
		}
		const html = await tokenizeToString(this._languageService, value, languageId);

		const element = document.createElement('span');

		element.innerHTML = (MarkdownRenderer._ttpTokenizer?.createHTML(html) ?? html) as string;

		// use "good" font
		if (this._options.editor) {
			const fontInfo = this._options.editor.getOption(EditorOption.fontInfo);
			applyFontInfo(element, fontInfo);
		} else if (this._options.codeBlockFontFamily) {
			element.style.fontFamily = this._options.codeBlockFontFamily;
		}

		if (this._options.codeBlockFontSize !== undefined) {
			element.style.fontSize = this._options.codeBlockFontSize;
		}

		return element;
	}

	protected async openMarkdownLink(link: string, markdown: IMarkdownString) {
		await openLinkFromMarkdown(this._openerService, link, markdown.isTrusted);
	}
}
