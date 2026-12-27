/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { posix } from '../../../../../base/common/path.js';
import { splitLines } from '../../../../../base/common/strings.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { renderMarkdown } from '../../../../../base/browser/markdownRenderer.js';
import { localize } from '../../../../../nls.js';
import { EditorExtensionsRegistry } from '../../../../../editor/browser/editorExtensions.js';
import { CodeEditorWidget, ICodeEditorWidgetOptions } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../../editor/common/config/editorOptions.js';
import { MINIMUM_LINE_HEIGHT } from '../../../../../editor/common/config/fontInfo.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { PLAINTEXT_LANGUAGE_ID } from '../../../../../editor/common/languages/modesRegistry.js';
import { ILanguageIdCodec, IState, ITokenizationSupport, TokenizationRegistry } from '../../../../../editor/common/languages.js';
import { LineTokens } from '../../../../../editor/common/tokens/lineTokens.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ContextMenuController } from '../../../../../editor/contrib/contextmenu/browser/contextmenu.js';
import { ViewportSemanticTokensContribution } from '../../../../../editor/contrib/semanticTokens/browser/viewportSemanticTokens.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { MenuPreventer } from '../../../codeEditor/browser/menuPreventer.js';
import { SelectionClipboardContributionID } from '../../../codeEditor/browser/selectionClipboard.js';
import { getSimpleEditorOptions } from '../../../codeEditor/browser/simpleEditorOptions.js';
import { AGENT_CODE_WRAP_SETTING } from '../../common/agentAppearanceSettings.js';

export interface ICodeCardOptions {
	readonly store: DisposableStore;
	readonly languageService?: ILanguageService;
	/** When set, the card body is a read-only Monaco editor (the editor's font, indent, and colours). */
	readonly instantiationService?: IInstantiationService;
	readonly onCopyText?: (text: string) => void;
	/** Called after async highlighting changed the block's size. */
	readonly onDidChangeSize?: () => void;
	/** Opens a cited file at its lines, from the header of a ```start:end:path card. */
	readonly onOpenPath?: (path: string, startLine?: number, endLine?: number) => void;
	/** Icon theme classes for the cited file. */
	readonly fileIconClasses?: (path: string) => readonly string[];
	/** Runs a shell block in the chat's terminal; absent while the reply still streams. */
	readonly onRunInTerminal?: (command: string) => void;
	/** The fence is still streaming in: it is drawn again with more text in a moment. */
	readonly streaming?: boolean;
}

const SHELL_LANGS = new Set(['sh', 'bash', 'zsh', 'fish', 'shell', 'console', 'powershell', 'pwsh']);

/**
 * The command a shell block runs, or undefined when it should not offer Run (T3's rule): empty,
 * ending in a line continuation, or holding control or invisible format characters that could make
 * what is shown differ from what the terminal receives. A `$ ` prompt prefix is dropped.
 */
export function runnableShellCommand(language: string | undefined, code: string): string | undefined {
	if (!SHELL_LANGS.has((language ?? '').trim().toLowerCase())) {
		return undefined;
	}
	const command = code.replace(/\n$/, '').split('\n').map(line => line.replace(/^\$ /, '')).join('\n').trim();
	if (!command || command.endsWith('\\') || /[\p{Cc}\p{Cf}]/u.test(command.replace(/[\n\t]/g, ''))) {
		return undefined;
	}
	return command;
}

/** A code reference the way Cursor's agents write one: ```12:40:src/app.ts */
export interface ICodeCitation {
	readonly path: string;
	readonly startLine: number;
	readonly endLine: number;
}

export function parseCodeCitation(info: string | undefined): ICodeCitation | undefined {
	const match = /^(\d+):(\d+):(.+)$/.exec((info ?? '').trim());
	if (!match) {
		return undefined;
	}
	const startLine = Number(match[1]);
	return { path: match[3], startLine, endLine: Math.max(startLine, Number(match[2])) };
}

function dedent(text: string): string {
	const lines = text.split('\n');
	let common: string | undefined;
	for (const line of lines) {
		if (!line.trim()) {
			continue;
		}
		const indent = /^[ \t]*/.exec(line)![0];
		if (common === undefined || !indent.startsWith(common)) {
			let i = 0;
			while (common !== undefined && i < common.length && i < indent.length && common[i] === indent[i]) {
				i++;
			}
			common = common === undefined ? indent : common.slice(0, i);
		}
		if (!common) {
			return text;
		}
	}
	return common ? lines.map(line => line.startsWith(common!) ? line.slice(common!.length) : line.trimStart()).join('\n') : text;
}

/** The highlighter's alias for a cited file: its extension, or its name (Dockerfile, Makefile). */
function citationLanguage(path: string): string {
	const name = posix.basename(path).toLowerCase();
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1) : name;
}

export interface ICodeCardAction {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly run: () => void;
}

/** Highlighted lines keyed by language and source. Streaming re-renders hit this every frame. */
const highlightCache = new Map<string, Node[][]>();
const HIGHLIGHT_CACHE_MAX = 300;
/** The last highlight per language, so a growing streamed block keeps its earlier colours. */
const lastHighlight = new Map<string, { code: string; lines: Node[][] }>();

const DIFF_LANGS = new Set(['diff', 'patch']);

/** Aliases whose streaming card has a highlight in flight: a growing fence asks again once it is done. */
const streamingHighlights = new Set<string>();

/**
 * Cursor's code card: a bordered card, no language label, and a copy button that appears on hover.
 * The body is static highlighted HTML (the tokenizer's theme colours, the editor's font, size and tab
 * width), not an editor: a card costs a few elements, lays out at once at its real width, and a
 * streamed redraw does not build a widget. The body scrolls sideways instead of wrapping.
 */
export function renderCodeCard(parent: HTMLElement, language: string | undefined, code: string, options: ICodeCardOptions): HTMLElement {
	const citation = parseCodeCitation(language);
	// A cited snippet comes from the middle of a file; its shared indentation is noise.
	const text = citation ? dedent(code.replace(/\n$/, '')) : code.replace(/\n$/, '');
	const lang = citation ? citationLanguage(citation.path) : (language ?? '').trim().toLowerCase();
	if (!citation && (DIFF_LANGS.has(lang) || (!lang && looksLikeUnifiedDiff(text)))) {
		return renderDiffCard(parent, text, options);
	}
	if (!citation && isProseFence(lang, text)) {
		return renderDocumentCard(parent, lang, text, options);
	}
	const command = options.onRunInTerminal ? runnableShellCommand(lang, text) : undefined;
	const run = options.onRunInTerminal;
	const actions: ICodeCardAction[] = command && run
		? [{ label: localize('voltAgent.runInTerminal', "Run in terminal"), icon: Codicon.play, run: () => run(command) }]
		: [];
	// A cited snippet has its own header (the file); every other card names its language.
	const shell = createCodeCardShell(parent, options, actions, text, citation ? undefined : codeCardTitle(lang, options));
	shell.card.dataset.lang = lang || 'text';
	if (citation) {
		renderCitationHeader(shell.card, citation, options);
	}
	const codeEl = append(shell.scroll, $('code.volt-md-code.volt-agent-searchable'));
	applyEditorFont(codeEl, options);
	const key = `${lang}\n${text}`;
	const cached = highlightCache.get(key);
	if (cached) {
		appendLines(codeEl, cloneLines(cached));
		return shell.card;
	}
	// Lines unchanged since the last highlight keep their colours until this one lands.
	appendLines(codeEl, provisionalLines(lang, text));
	if (options.languageService && lang && !PLAIN_ALIASES.has(lang)) {
		// A fence still streaming re-tokenizes at most one version at a time; frames in between
		// show the colours of the last one (provisionalLines).
		if (options.streaming && streamingHighlights.has(lang)) {
			return shell.card;
		}
		if (options.streaming) {
			streamingHighlights.add(lang);
		}
		const settle = () => {
			if (options.streaming) {
				streamingHighlights.delete(lang);
			}
		};
		highlight(options.languageService, lang, text).then(lines => {
			settle();
			if (!shell.card.isConnected) {
				return;
			}
			codeEl.replaceChildren();
			appendLines(codeEl, cloneLines(lines));
			options.onDidChangeSize?.();
		}, () => {
			settle();
			/* keep plain text */
		});
	}
	return shell.card;
}

const MARKDOWN_LANGS = new Set(['markdown', 'md', 'prompt']);
const TEXT_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext']);

/**
 * A fence that holds writing, not code: a ```markdown or ```prompt block, or a plain one whose lines
 * read as prose (headings, bullets, sentences). It is drawn as a document, wrapped and in the UI
 * font, instead of a monospace card that scrolls sideways.
 */
export function isProseFence(language: string | undefined, text: string): boolean {
	const lang = (language ?? '').trim().toLowerCase();
	if (MARKDOWN_LANGS.has(lang)) {
		return !!text.trim();
	}
	if (!TEXT_LANGS.has(lang)) {
		return false;
	}
	const lines = text.split('\n').filter(line => line.trim());
	if (lines.length < 3) {
		return false;
	}
	// Trees, tables and drawings keep their columns; code and logs keep the code card.
	if (/[\u2500-\u257f]/.test(text) || /^\s*\|.*\|\s*$/m.test(text)) {
		return false;
	}
	let structure = 0;
	let prose = 0;
	let code = 0;
	for (const line of lines) {
		const trimmed = line.trim();
		if (/^(#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(trimmed)) {
			structure++;
		}
		if (/[;{}]$|=>|^\$ |^(import|export|const|let|var|function|def|class|return|if|for|while)\b|^<\/?[a-z][\w-]*[\s>]|^\s*[\]\[{}()]+,?$/.test(trimmed) || /^ {4,}\S/.test(line) && !/^\s+[-*+]\s/.test(line)) {
			code++;
		} else if (trimmed.split(/\s+/).length >= 4) {
			prose++;
		}
	}
	return code <= lines.length * 0.1 && structure >= 2 && (prose + structure) >= lines.length * 0.7;
}

/**
 * A prose fence as a document: a sticky header with a bold title and a copy button, and the text
 * rendered as markdown (headings, real bullets, wrapped lines) in the UI font. The title is the
 * heading written right above the fence (moved into the card), else the fence's own first heading.
 */
function renderDocumentCard(parent: HTMLElement, lang: string, text: string, options: ICodeCardOptions): HTMLElement {
	return createDocumentCard(parent, lang, text, options).card;
}

/** The fence's own leading heading (the card's title) and the text after it. */
function splitDocumentHeading(text: string): { heading: string | undefined; body: string } {
	const first = /^\s*#{1,3}\s+(.+?)\s*#*\s*(?:\n|$)/.exec(text);
	return first ? { heading: first[1], body: text.slice(first[0].length) } : { heading: undefined, body: text };
}

interface IDocumentCard {
	readonly card: HTMLElement;
	/** Draws the body again for more text (a fence still streaming); the header stays. */
	setText(text: string): void;
}

/** {@link renderDocumentCard}, with a body that can be drawn again as the fence grows. */
function createDocumentCard(parent: HTMLElement, lang: string, initialText: string, options: ICodeCardOptions): IDocumentCard {
	const card = append(parent, $('.volt-md-doc-card.volt-md-sticky-card'));
	card.dataset.lang = lang || 'text';
	let text = initialText;
	const { heading } = splitDocumentHeading(text);
	const fallback = lang === 'prompt' ? localize('voltAgent.docPrompt', "Prompt") : MARKDOWN_LANGS.has(lang) ? localize('voltAgent.docMarkdown', "Markdown") : localize('voltAgent.docText', "Text");
	// Copy reads the text at click time: a streaming card's text grows after the header is built.
	const { title } = appendCardHeader(card, heading ?? fallback, options, [], () => text);
	let adopted = false;
	if (!heading) {
		// The card is drawn before it is attached (a hover card attaches frames later): a few tries.
		const win = getWindow(parent);
		let tries = 0;
		const adopt = () => {
			adopted = adoptHeadingAbove(card, title);
			if (!adopted && !card.isConnected && ++tries < 6) {
				options.store.add(scheduleAtNextAnimationFrame(win, adopt));
			}
		};
		options.store.add(scheduleAtNextAnimationFrame(win, adopt));
	}
	const content = append(card, $('.volt-md-doc-body.volt-agent-markdown.volt-agent-searchable'));
	const rendered = options.store.add(new MutableDisposable());
	const draw = () => {
		const split = splitDocumentHeading(text);
		if (split.heading && !adopted) {
			title.textContent = split.heading;
		}
		content.replaceChildren();
		rendered.value = renderMarkdown(new MarkdownString(split.heading ? split.body : text), {
			codeBlockRendererSync: (languageId, value) => {
				const host = $('div.volt-md-code-host');
				renderCodeCard(host, languageId, value, options);
				return host;
			},
		}, content);
	};
	draw();
	return {
		card,
		setText: next => {
			if (next !== text) {
				text = next;
				draw();
			}
		},
	};
}

/**
 * The heading written right above the card (nothing between them) becomes its title and is hidden.
 * In a reply the card is a block of its own and the heading is the last element of the text block
 * before it, a few wrappers down (reply > markdown > chunk > h2).
 */
function adoptHeadingAbove(card: HTMLElement, title: HTMLElement): boolean {
	if (!card.isConnected) {
		return false;
	}
	let el: Element | null = card;
	while (el && !el.previousElementSibling && !el.matches('.volt-agent-thread-body, .volt-agent-turn')) {
		el = el.parentElement;
	}
	let previous = el && !el.matches('.volt-agent-thread-body, .volt-agent-turn') ? el.previousElementSibling : null;
	for (let depth = 0; previous && depth < 6 && previous.tagName === 'DIV' && previous.lastElementChild && !previous.matches('.volt-md-doc-card, .volt-md-code-block, .volt-md-code-host'); depth++) {
		previous = previous.lastElementChild;
	}
	if (previous && /^H[1-6]$/.test(previous.tagName) && previous.textContent?.trim()) {
		title.textContent = previous.textContent.trim();
		previous.classList.add('volt-md-doc-adopted-heading');
		return true;
	}
	return false;
}

/** A fence {@link LiveCodeCard} can grow in place: a plain code or diff card, not a cited snippet, a file or a chart. */
export function isLiveCodeFence(language: string | undefined, path: string | undefined): boolean {
	return !path && !parseCodeCitation(language);
}

interface ILiveCodeLine {
	readonly kind: DiffKind | 'code';
	readonly text: string;
	readonly el: HTMLElement;
	/** The line's token nodes once coloured (empty for an empty line); undefined while plain. */
	nodes: Node[] | undefined;
}

/**
 * A code fence while it streams, drawn once and grown in place. {@link renderCodeCard} rebuilt the
 * card and re-tokenized the whole fence on every chunk (twenty times a second, for every line it
 * had so far). Here the card shell and the lines above the first changed one keep their DOM; only
 * the changed tail is drawn again, and it is coloured from the tokenizer's state at the end of the
 * line before it, so a chunk costs a line or two of tokenizing. The coloured lines are kept in the
 * highlight cache under the key the final card uses, so when the fence closes {@link renderCodeCard}
 * draws them at once, in the same colours.
 */
export class LiveCodeCard implements IDisposable {

	readonly element: HTMLElement;
	private readonly store = new DisposableStore();
	private shell: ICodeCardShell | undefined;
	private body: HTMLElement | undefined;
	/** Set while the fence is drawn as a document (prose) instead of code lines. */
	private document: IDocumentCard | undefined;
	private lang = '';
	private diff = false;
	/** The alias the lines are coloured as: the fence's language, or the one guessed from a diff. */
	private highlightLang = '';
	private text: string | undefined;
	private lines: ILiveCodeLine[] = [];
	/** The tokenizer's state after each line, for colouring the tail from where it changed. */
	private states: IState[] = [];
	/** The tokenizer for `highlightLang`: undefined while not asked or pending, null when there is none. */
	private tokenizer: ITokenizationSupport | null | undefined;
	private tokenizerAsked = false;
	private cacheKey: string | undefined;
	private disposed = false;

	constructor(private options: ICodeCardOptions) {
		this.element = $('.volt-agent-block.code');
	}

	update(language: string | undefined, code: string, options: ICodeCardOptions): void {
		this.options = options;
		const text = code.replace(/\n$/, '');
		const lang = (language ?? '').trim().toLowerCase();
		// Writing, not code (```markdown, ```prompt, or plain text that reads as prose): the document card
		// the finished fence becomes, its text growing in place. Once a document, it stays one while it streams.
		if (this.document && lang === this.lang ? true : !DIFF_LANGS.has(lang) && isProseFence(lang, text)) {
			if (!this.document || lang !== this.lang) {
				this.store.clear();
				this.element.replaceChildren();
				this.shell = undefined;
				this.lines = [];
				this.states = [];
				this.forgetCache();
				this.lang = lang;
				this.text = text;
				this.document = createDocumentCard(this.element, lang, text, { ...this.options, store: this.store });
			} else {
				this.document.setText(text);
			}
			return;
		}
		this.document = undefined;
		const diff = DIFF_LANGS.has(lang) || (!lang && looksLikeUnifiedDiff(text));
		if (!this.shell || lang !== this.lang || diff !== this.diff) {
			this.rebuild(lang, diff);
		}
		if (text === this.text) {
			return;
		}
		this.text = text;
		const rows: { kind: DiffKind | 'code'; text: string }[] = diff
			? text.split('\n').map(line => classifyDiffLine(line))
			: text.split('\n').map(line => ({ kind: 'code', text: line }));
		const highlightLang = diff ? guessDiffLanguage(rows.map(row => row.text)) : lang;
		let keep = 0;
		if (highlightLang !== this.highlightLang) {
			// The guess for a diff changed with more lines: ask for that tokenizer and colour everything again.
			this.highlightLang = highlightLang;
			this.tokenizer = undefined;
			this.tokenizerAsked = false;
			this.states = [];
		} else {
			while (keep < this.lines.length && keep < rows.length && this.lines[keep].kind === rows[keep].kind && this.lines[keep].text === rows[keep].text) {
				keep++;
			}
		}
		for (const line of this.lines.splice(keep)) {
			line.el.remove();
		}
		this.states.length = Math.min(this.states.length, keep);
		for (let index = keep; index < rows.length; index++) {
			const row = rows[index];
			const el = this.diff ? $(`div.volt-md-diff-line.${row.kind}`) : $('div.volt-md-code-line');
			const line: ILiveCodeLine = { kind: row.kind, text: row.text, el, nodes: undefined };
			this.setLineContent(line, undefined);
			this.body!.appendChild(el);
			this.lines.push(line);
		}
		this.colour(keep);
	}

	private rebuild(lang: string, diff: boolean): void {
		this.store.clear();
		this.element.replaceChildren();
		this.lang = lang;
		this.diff = diff;
		this.text = undefined;
		this.lines = [];
		this.states = [];
		this.forgetCache();
		this.shell = createCodeCardShell(this.element, { ...this.options, store: this.store }, [], () => this.text ?? '', diff ? localize('voltAgent.diffTitle', "Diff") : codeCardTitle(lang, this.options));
		this.shell.card.dataset.lang = lang || 'text';
		if (diff) {
			this.shell.card.classList.add('diff');
			this.body = append(this.shell.scroll, $('code.volt-md-code.volt-md-diff.volt-agent-searchable'));
		} else {
			this.body = append(this.shell.scroll, $('code.volt-md-code.volt-agent-searchable'));
			applyEditorFont(this.body, this.options);
		}
	}

	/** Colours the lines from `from` on, from the state the line before left; plain until the tokenizer is there. */
	private colour(from: number): void {
		const support = this.tokenizerSupport();
		const codec = this.options.languageService?.languageIdCodec;
		if (!support || !codec) {
			return;
		}
		let state = from > 0 ? this.states[from - 1] : support.getInitialState();
		for (let index = from; index < this.lines.length; index++) {
			const line = this.lines[index];
			if (line.kind === 'meta') {
				// A hunk header or file line is not code: it stays plain and does not move the tokenizer.
				this.states[index] = state;
				line.nodes = [];
				continue;
			}
			const result = colourLine(support, codec, line.text, state);
			this.setLineContent(line, result.nodes);
			state = result.state;
			this.states[index] = state;
		}
		this.remember();
	}

	private setLineContent(line: ILiveCodeLine, nodes: Node[] | undefined): void {
		line.nodes = nodes;
		const target = this.diff ? (line.el.firstElementChild as HTMLElement | null) ?? append(line.el, $('span.volt-md-diff-text')) : line.el;
		if (nodes?.length) {
			target.replaceChildren(...nodes);
		} else {
			// allow-any-unicode-next-line
			target.textContent = line.text || '​';
		}
	}

	private tokenizerSupport(): ITokenizationSupport | undefined {
		if (this.tokenizer !== undefined) {
			return this.tokenizer ?? undefined;
		}
		const languageService = this.options.languageService;
		const alias = this.highlightLang;
		if (!languageService || !alias || PLAIN_ALIASES.has(alias)) {
			this.tokenizer = null;
			return undefined;
		}
		if (this.tokenizerAsked) {
			return undefined;
		}
		this.tokenizerAsked = true;
		void languageIdFor(languageService, alias)
			.then(async id => id && await tokenizerFor(languageService, id) ? TokenizationRegistry.get(id) : null)
			.then(support => {
				if (this.disposed || alias !== this.highlightLang) {
					return;
				}
				this.tokenizer = support;
				if (support) {
					this.states = [];
					this.colour(0);
					this.options.onDidChangeSize?.();
				}
			}, () => {
				if (!this.disposed && alias === this.highlightLang) {
					this.tokenizer = null;
				}
			});
		return undefined;
	}

	/** The coloured lines go into the highlight cache under the final card's key (its node arrays, cloned on use). */
	private remember(): void {
		this.forgetCache();
		if (this.text === undefined || !this.highlightLang || this.lines.some(line => line.nodes === undefined)) {
			return;
		}
		const key = `${this.highlightLang}\n${this.diff ? this.lines.map(line => line.text).join('\n') : this.text}`;
		highlightCache.set(key, this.lines.map(line => line.nodes!));
		this.cacheKey = key;
	}

	private forgetCache(): void {
		if (this.cacheKey !== undefined) {
			highlightCache.delete(this.cacheKey);
			this.cacheKey = undefined;
		}
	}

	dispose(): void {
		this.disposed = true;
		// The last version stays cached: the finished card is drawn from it.
		this.store.dispose();
	}
}

/**
 * `editor.lineHeight` in pixels, read the way the editor reads it (BareFontInfo): 0 is 1.5 times the
 * font size, and a value under 8 is a multiple of it (the phone's default is 1.55, which as pixels
 * stacked every line of a card on the first).
 */
export function resolveEditorLineHeight(configured: number | undefined, fontSize: number): number {
	let lineHeight = typeof configured === 'number' && configured > 0 ? configured : 1.5 * fontSize;
	if (lineHeight < MINIMUM_LINE_HEIGHT) {
		lineHeight *= fontSize;
	}
	return Math.max(MINIMUM_LINE_HEIGHT, Math.round(lineHeight));
}

/** The workbench editor's font size, line height and tab width on a static card (the family comes from `--volt-code-font`). */
function applyEditorFont(codeEl: HTMLElement, options: ICodeCardOptions): void {
	const font = options.instantiationService?.invokeFunction(accessor => {
		const configurationService = accessor.get(IConfigurationService);
		const fontSize = configurationService.getValue<number>('editor.fontSize') || EDITOR_FONT_DEFAULTS.fontSize;
		const lineHeight = resolveEditorLineHeight(configurationService.getValue<number>('editor.lineHeight'), fontSize);
		const tabSize = configurationService.getValue<number>('editor.tabSize') || 4;
		return { fontSize, lineHeight, tabSize };
	});
	if (!font) {
		return;
	}
	codeEl.style.fontSize = `${font.fontSize}px`;
	codeEl.style.lineHeight = `${font.lineHeight}px`;
	codeEl.style.tabSize = String(font.tabSize);
	codeEl.style.setProperty('--volt-md-code-line-height', `${font.lineHeight}px`);
}

/** The header on a cited snippet: file icon, name, "Ln a-b"; clicking opens the file there. */
function renderCitationHeader(card: HTMLElement, citation: ICodeCitation, options: ICodeCardOptions): void {
	const header = $('button.volt-md-code-citation.show-file-icons') as HTMLButtonElement;
	header.type = 'button';
	const icon = append(header, $('span.volt-md-code-citation-icon'));
	icon.classList.add(...(options.fileIconClasses?.(citation.path) ?? []));
	append(header, $('span.volt-md-code-citation-name')).textContent = posix.basename(citation.path);
	const lines = citation.startLine === citation.endLine
		? localize('voltAgent.citationLine', "Ln {0}", citation.startLine)
		: localize('voltAgent.citationLines', "Ln {0}\u2013{1}", citation.startLine, citation.endLine);
	append(header, $('span.volt-md-code-citation-lines')).textContent = lines;
	header.setAttribute('aria-label', localize('voltAgent.openCitation', "Open {0}, {1}", citation.path, lines));
	const open = options.onOpenPath;
	if (open) {
		options.store.add(addDisposableListener(header, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			open(citation.path, citation.startLine, citation.endLine);
		}));
	} else {
		header.disabled = true;
	}
	// The file header is this card's sticky header.
	header.classList.add('volt-md-sticky-head');
	card.classList.add('has-citation', 'has-head', 'volt-md-sticky-card');
	card.insertBefore(header, card.firstChild);
}

export interface ICodeCardShell {
	readonly card: HTMLElement;
	readonly content: HTMLElement;
	readonly scroll: HTMLElement;
	readonly overlay: HTMLElement;
}

/**
 * The header every block in a reply shares (code, diffs, prose documents): a bold title, the block's
 * actions and Copy at the far end. It sticks below the pinned sent card while its block scrolls past
 * (agentMarkdown.css `.volt-md-sticky-head`; AgentThreadView cuts the reply at it).
 */
function appendCardHeader(card: HTMLElement, titleText: string, options: ICodeCardOptions, actions: readonly ICodeCardAction[], copyText: string | (() => string)): { header: HTMLElement; title: HTMLElement } {
	const header = append(card, $('.volt-md-doc-header.volt-md-sticky-head'));
	const title = append(header, $('span.volt-md-doc-title'));
	title.textContent = titleText;
	for (const action of actions) {
		const button = append(header, $('button.volt-md-doc-copy')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', action.label);
		append(button, $('span.volt-md-icon-swap')).appendChild(renderIcon(action.icon));
		append(button, $('span.volt-md-doc-copy-label')).textContent = action.label;
		options.store.add(addDisposableListener(button, 'mousedown', e => e.stopPropagation()));
		options.store.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			action.run();
		}));
	}
	if (options.onCopyText) {
		const copy = append(header, $('button.volt-md-doc-copy')) as HTMLButtonElement;
		copy.type = 'button';
		copy.setAttribute('aria-label', localize('voltAgent.copyText', "Copy"));
		const iconSlot = append(copy, $('span.volt-md-icon-swap'));
		iconSlot.appendChild(createCodeCopyIcon());
		const label = append(copy, $('span.volt-md-doc-copy-label'));
		label.textContent = localize('voltAgent.copyText', "Copy");
		options.store.add(addDisposableListener(copy, 'mousedown', e => e.stopPropagation()));
		options.store.add(addDisposableListener(copy, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			options.onCopyText?.(typeof copyText === 'string' ? copyText : copyText());
			iconSlot.replaceChildren(createCodeCheckIcon());
			label.textContent = localize('voltAgent.copied', "Copied");
			copy.classList.add('copied');
			getWindow(copy).setTimeout(() => {
				copy.classList.remove('copied');
				iconSlot.replaceChildren(createCodeCopyIcon());
				label.textContent = localize('voltAgent.copyText', "Copy");
			}, 1400);
		}));
	}
	return { header, title };
}

/** What a code card's header calls its language: the workbench's name for it ("TypeScript"), else the fence's own word. */
function codeCardTitle(lang: string, options: ICodeCardOptions): string {
	if (!lang || PLAIN_ALIASES.has(lang)) {
		return localize('voltAgent.docText', "Text");
	}
	const id = options.languageService ? resolveLanguageId(options.languageService, lang) : undefined;
	return (id && options.languageService?.getLanguageName(id)) || LANGUAGE_TITLES[lang] || lang;
}

/**
 * Names for the usual fence words, for when the workbench does not know the language yet: languages
 * come from extensions, which register after a restored reply is first drawn.
 */
const LANGUAGE_TITLES: Record<string, string> = {
	ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TypeScript JSX', js: 'JavaScript', javascript: 'JavaScript', jsx: 'JavaScript JSX',
	mjs: 'JavaScript', cjs: 'JavaScript', json: 'JSON', jsonc: 'JSON with Comments', json5: 'JSON5', html: 'HTML', css: 'CSS', scss: 'SCSS', less: 'Less',
	py: 'Python', python: 'Python', rb: 'Ruby', ruby: 'Ruby', go: 'Go', rs: 'Rust', rust: 'Rust', java: 'Java', kt: 'Kotlin', kotlin: 'Kotlin',
	swift: 'Swift', dart: 'Dart', c: 'C', h: 'C', cpp: 'C++', 'c++': 'C++', cc: 'C++', cs: 'C#', csharp: 'C#', php: 'PHP', lua: 'Lua', r: 'R',
	sh: 'Shell', bash: 'Bash', zsh: 'Zsh', fish: 'Fish', shell: 'Shell', shellscript: 'Shell', powershell: 'PowerShell', pwsh: 'PowerShell', bat: 'Batch',
	sql: 'SQL', graphql: 'GraphQL', gql: 'GraphQL', yaml: 'YAML', yml: 'YAML', toml: 'TOML', ini: 'INI', xml: 'XML', svg: 'SVG',
	md: 'Markdown', markdown: 'Markdown', dockerfile: 'Dockerfile', docker: 'Dockerfile', makefile: 'Makefile', make: 'Makefile',
	http: 'HTTP', proto: 'Protocol Buffers', tf: 'Terraform', hcl: 'HCL', vue: 'Vue', svelte: 'Svelte', astro: 'Astro', diff: 'Diff', patch: 'Diff',
};

/**
 * The card frame shared by code, diff and diagram blocks: border and a sideways scroller. With a
 * `title` it has the shared sticky header (title, actions, Copy); without one, tools that show on hover.
 */
export function createCodeCardShell(parent: HTMLElement, options: ICodeCardOptions, actions: readonly ICodeCardAction[], copyText: string | (() => string), title?: string): ICodeCardShell {
	const card = append(parent, $('.volt-md-code-block'));
	if (title !== undefined) {
		card.classList.add('has-head', 'volt-md-sticky-card');
		appendCardHeader(card, title, options, actions, copyText);
		const body = append(card, $('.volt-md-code-block-content'));
		const tools = append(body, $('.volt-md-code-block-overlay'));
		return { card, content: body, scroll: append(body, $('.volt-md-code-scroll')), overlay: tools };
	}
	const content = append(card, $('.volt-md-code-block-content'));
	const overlay = append(content, $('.volt-md-code-block-overlay'));
	for (const action of actions) {
		const button = append(overlay, $('button.volt-md-icon-button')) as HTMLButtonElement;
		button.type = 'button';
		button.title = action.label;
		button.setAttribute('aria-label', action.label);
		button.appendChild(renderIcon(action.icon));
		options.store.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			action.run();
		}));
	}
	if (options.onCopyText) {
		const copy = append(overlay, $('button.volt-md-icon-button.copy')) as HTMLButtonElement;
		copy.type = 'button';
		copy.title = localize('voltAgent.copyCode', "Copy code");
		copy.setAttribute('aria-label', copy.title);
		const iconSlot = append(copy, $('span.volt-md-icon-swap'));
		iconSlot.appendChild(createCodeCopyIcon());
		options.store.add(addDisposableListener(copy, 'mousedown', e => e.stopPropagation()));
		options.store.add(addDisposableListener(copy, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			options.onCopyText?.(typeof copyText === 'string' ? copyText : copyText());
			iconSlot.replaceChildren(createCodeCheckIcon());
			copy.classList.add('copied');
			getWindow(copy).setTimeout(() => {
				copy.classList.remove('copied');
				iconSlot.replaceChildren(createCodeCopyIcon());
			}, 1400);
		}));
	}
	const scroll = append(content, $('.volt-md-code-scroll'));
	return { card, content, scroll, overlay };
}

/**
 * The chat's copy glyph (a reply's footer, diagram cards): two overlapping rounded squares drawn
 * with a hairline; the button's CSS sets its size and stroke.
 */
export function createMessageCopyIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.copy');
	const doc = el.ownerDocument;
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
	rect.setAttribute('width', '14');
	rect.setAttribute('height', '14');
	rect.setAttribute('x', '8');
	rect.setAttribute('y', '8');
	rect.setAttribute('rx', '2');
	rect.setAttribute('ry', '2');
	const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2');
	svg.appendChild(rect);
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

/** Two overlapping rounded squares, the copy glyph on a code card. No button outline. */
function createCodeCopyIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.copy');
	const doc = el.ownerDocument;
	const svg = strokeSvg(el);
	const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
	rect.setAttribute('width', '14');
	rect.setAttribute('height', '14');
	rect.setAttribute('x', '8');
	rect.setAttribute('y', '8');
	rect.setAttribute('rx', '2');
	rect.setAttribute('ry', '2');
	strokeShape(rect);
	const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2');
	strokeShape(path);
	svg.appendChild(rect);
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

function createCodeCheckIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.check');
	const svg = strokeSvg(el);
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M20 6 9 17l-5-5');
	strokeShape(path);
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

function strokeSvg(el: HTMLElement): SVGSVGElement {
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	return svg;
}

function strokeShape(shape: SVGElement): void {
	shape.setAttribute('fill', 'none');
	shape.setAttribute('stroke', 'currentColor');
	shape.setAttribute('stroke-width', '1.5');
	shape.setAttribute('stroke-linecap', 'round');
	shape.setAttribute('stroke-linejoin', 'round');
}

/**
 * A read-only Monaco editor in the card, so tabs, indent guides, and token colours are the
 * workbench editor's. Returns false when there is no instantiation service (plain HTML fallback).
 * `display` is for diagram sources: a line-number gutter, their own top/bottom padding (so the
 * gutter spans the card body) and no indent guides. Chat code cards keep the defaults.
 */
export function mountMonacoCode(scroll: HTMLElement, text: string, alias: string, options: ICodeCardOptions, display: { readonly lineNumbers?: boolean; readonly padding?: number; readonly indentGuides?: boolean } = {}): boolean {
	const instantiationService = options.instantiationService;
	if (!instantiationService) {
		return false;
	}
	const host = append(scroll, $('.volt-md-code-editor'));
	try {
		instantiationService.invokeFunction(accessor => {
			const configurationService = accessor.get(IConfigurationService);
			const modelService = accessor.get(IModelService);
			const languageService = options.languageService ?? accessor.get(ILanguageService);
			const fontFamily = configurationService.getValue<string>('editor.fontFamily');
			const fontSize = configurationService.getValue<number>('editor.fontSize') || EDITOR_FONT_DEFAULTS.fontSize;
			const lineHeight = resolveEditorLineHeight(configurationService.getValue<number>('editor.lineHeight'), fontSize);
			const lineCount = Math.max(1, text.split('\n').length);
			const padding = display.padding ?? 6;
			host.style.height = `${lineCount * lineHeight + padding * 2}px`;

			const widgetOptions: ICodeEditorWidgetOptions = {
				isSimpleWidget: true,
				contributions: EditorExtensionsRegistry.getSomeEditorContributions([
					MenuPreventer.ID,
					SelectionClipboardContributionID,
					ContextMenuController.ID,
					ViewportSemanticTokensContribution.ID,
				]),
			};
			const editor = instantiationService.createInstance(
				CodeEditorWidget,
				host,
				{
					...getSimpleEditorOptions(configurationService),
					readOnly: true,
					domReadOnly: true,
					lineNumbers: display.lineNumbers ? 'on' : 'off',
					glyphMargin: false,
					folding: false,
					lineDecorationsWidth: display.lineNumbers ? 14 : 0,
					lineNumbersMinChars: display.lineNumbers ? 2 : 0,
					minimap: { enabled: false },
					scrollBeyondLastLine: false,
					wordWrap: configurationService.getValue<boolean>(AGENT_CODE_WRAP_SETTING) ? 'on' : 'off',
					renderLineHighlight: 'none',
					renderLineHighlightOnlyWhenFocus: false,
					overviewRulerLanes: 0,
					hideCursorInOverviewRuler: true,
					cursorWidth: 0,
					matchBrackets: 'never',
					selectionHighlight: false,
					occurrencesHighlight: 'off',
					links: false,
					contextmenu: false,
					stickyScroll: { enabled: false },
					mouseWheelZoom: false,
					automaticLayout: false,
					padding: { top: padding, bottom: padding },
					scrollbar: {
						vertical: 'hidden',
						horizontal: 'auto',
						verticalScrollbarSize: 0,
						horizontalScrollbarSize: 6,
						alwaysConsumeMouseWheel: false,
						handleMouseWheel: false,
						useShadows: false,
					},
					guides: {
						indentation: display.indentGuides !== false && configurationService.getValue<boolean>('editor.guides.indentation') !== false,
						highlightActiveIndentation: false,
						bracketPairs: false,
						bracketPairsHorizontal: false,
						highlightActiveBracketPair: false,
					},
					bracketPairColorization: {
						enabled: configurationService.getValue<boolean>('editor.bracketPairColorization.enabled') !== false,
					},
					renderWhitespace: configurationService.getValue<'none' | 'boundary' | 'selection' | 'trailing' | 'all'>('editor.renderWhitespace'),
					fontLigatures: configurationService.getValue<boolean | string>('editor.fontLigatures'),
					fontFamily: !fontFamily || fontFamily === 'default' ? EDITOR_FONT_DEFAULTS.fontFamily : fontFamily,
					fontSize,
					fontWeight: configurationService.getValue<string>('editor.fontWeight') || EDITOR_FONT_DEFAULTS.fontWeight,
					lineHeight,
					letterSpacing: configurationService.getValue<number>('editor.letterSpacing') ?? EDITOR_FONT_DEFAULTS.letterSpacing,
					ariaLabel: localize('voltAgent.codeCard', "Code"),
				},
				widgetOptions,
			);

			const languageId = alias && !PLAIN_ALIASES.has(alias) ? resolveLanguageId(languageService, alias) : undefined;
			if (languageId) {
				languageService.requestRichLanguageFeatures(languageId);
			}
			const resource = URI.from({ scheme: 'volt-md-code', path: `/${generateUuid()}` });
			const model = modelService.createModel(
				text,
				languageService.createById(languageId ?? PLAINTEXT_LANGUAGE_ID),
				resource,
				true,
			);
			// Model first so the store disposes the editor before the model.
			options.store.add(model);
			options.store.add(editor);
			editor.setModel(model);
			if (alias && !languageId && !PLAIN_ALIASES.has(alias)) {
				void languageIdFor(languageService, alias).then(id => {
					if (id && !model.isDisposed() && model.getLanguageId() !== id) {
						languageService.requestRichLanguageFeatures(id);
						model.setLanguage(id);
					}
				});
			}

			let lastWidth = -1;
			let lastHeight = -1;
			const layout = () => {
				const win = getWindow(host);
				const style = win.getComputedStyle(host);
				const pad = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
				const width = Math.floor(host.clientWidth - pad);
				if (width <= 0) {
					return;
				}
				const height = Math.max(lineHeight + padding * 2, Math.ceil(editor.getContentHeight()));
				if (width === lastWidth && height === lastHeight) {
					return;
				}
				const heightChanged = height !== lastHeight;
				lastWidth = width;
				lastHeight = height;
				host.style.height = `${height}px`;
				editor.layout({ width, height });
				if (heightChanged) {
					options.onDidChangeSize?.();
				}
			};
			const win = getWindow(host);
			options.store.add(editor.onDidContentSizeChange(() => layout()));
			options.store.add(configurationService.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(AGENT_CODE_WRAP_SETTING)) {
					editor.updateOptions({ wordWrap: configurationService.getValue<boolean>(AGENT_CODE_WRAP_SETTING) ? 'on' : 'off' });
				}
			}));
			const observer = new win.ResizeObserver(() => layout());
			observer.observe(host);
			options.store.add(toDisposable(() => observer.disconnect()));
			options.store.add(scheduleAtNextAnimationFrame(win, () => layout()));
			layout();
		});
		return true;
	} catch {
		host.remove();
		return false;
	}
}

/**
 * Highlighted spans for each line of `text`, for callers that lay lines out themselves
 * (the inline edit diff). `alias` is a fence language or a file extension.
 */
export function highlightCodeLines(languageService: ILanguageService, alias: string, text: string): { sync?: Node[][]; done: Promise<Node[][]> } {
	const cached = highlightCache.get(`${alias}\n${text}`);
	if (cached) {
		return { sync: cloneLines(cached), done: Promise.resolve(cloneLines(cached)) };
	}
	return { done: highlight(languageService, alias, text).then(cloneLines) };
}

/** Cursor draws a ```diff fence as code lines tinted green/red with a strip at the left edge, without the +/- column. */
function renderDiffCard(parent: HTMLElement, text: string, options: ICodeCardOptions): HTMLElement {
	const shell = createCodeCardShell(parent, options, [], text, localize('voltAgent.diffTitle', "Diff"));
	shell.card.classList.add('diff');
	const body = append(shell.scroll, $('code.volt-md-code.volt-md-diff.volt-agent-searchable'));
	const rows = text.split('\n').map(line => classifyDiffLine(line));
	const codeLines = rows.map(row => row.text);
	const lang = guessDiffLanguage(codeLines);
	const fill = (lines: readonly Node[][]) => {
		body.replaceChildren();
		rows.forEach((row, index) => {
			const line = append(body, $(`div.volt-md-diff-line.${row.kind}`));
			const content = append(line, $('span.volt-md-diff-text'));
			const nodes = row.kind === 'meta' ? [] : (lines[index] ?? []);
			if (nodes.length) {
				for (const node of nodes) {
					content.appendChild(node);
				}
			} else {
				// allow-any-unicode-next-line
				content.textContent = row.text || '​';
			}
		});
	};
	const key = `${lang}\n${codeLines.join('\n')}`;
	const cached = highlightCache.get(key);
	fill(cached ? cloneLines(cached) : []);
	if (!cached && options.languageService && lang) {
		highlight(options.languageService, lang, codeLines.join('\n')).then(lines => {
			if (shell.card.isConnected) {
				fill(cloneLines(lines));
				options.onDidChangeSize?.();
			}
		}, () => { /* keep plain text */ });
	}
	return shell.card;
}

type DiffKind = 'added' | 'removed' | 'context' | 'meta';

export function classifyDiffLine(line: string): { kind: DiffKind; text: string } {
	if (/^(\+\+\+|---)\s/.test(line) || /^@@.*@@/.test(line) || /^diff --git /.test(line) || /^index [0-9a-f]+\.\.[0-9a-f]+/.test(line)) {
		return { kind: 'meta', text: line };
	}
	if (line.startsWith('+')) {
		return { kind: 'added', text: line.slice(1) };
	}
	if (line.startsWith('-')) {
		return { kind: 'removed', text: line.slice(1) };
	}
	return { kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line };
}

export function looksLikeUnifiedDiff(text: string): boolean {
	const lines = text.split('\n');
	return lines.length > 1 && /^(---|\+\+\+|@@) /.test(lines[0]) && lines.some(line => /^@@ .* @@/.test(line));
}

/** Diff fences carry no language; most agent diffs are C-like source, which TypeScript colours sensibly. */
function guessDiffLanguage(lines: readonly string[]): string {
	const sample = lines.join('\n');
	if (/^\s*(def |import \w+$|from \w+ import|class \w+:)/m.test(sample)) {
		return 'python';
	}
	if (/[;{}]|=>|\bconst\b|\bfunction\b|\blet\b|\bexport\b/.test(sample)) {
		return 'typescript';
	}
	return '';
}

function resolveLanguageId(languageService: ILanguageService, alias: string): string | undefined {
	const normalized = LANGUAGE_ALIASES[alias] ?? alias;
	const byName = languageService.getLanguageIdByLanguageName(normalized);
	if (byName && byName !== PLAINTEXT_LANGUAGE_ID) {
		return byName;
	}
	if (languageService.isRegisteredLanguageId(normalized)) {
		return normalized;
	}
	const guessed = languageService.guessLanguageIdByFilepathOrFirstLine(URI.file(`/code.${normalized}`));
	return guessed && guessed !== 'unknown' && guessed !== PLAINTEXT_LANGUAGE_ID ? guessed : undefined;
}

/**
 * Languages come from extensions, which register after restored replies first render.
 * Wait (briefly) for the registry to learn the alias instead of giving up on colour.
 */
async function resolveLanguageIdWhenReady(languageService: ILanguageService, alias: string): Promise<string | undefined> {
	const deadline = Date.now() + 20000;
	let id = resolveLanguageId(languageService, alias);
	while (!id && Date.now() < deadline) {
		await Promise.race([Event.toPromise(languageService.onDidChange), timeout(1000)]);
		id = resolveLanguageId(languageService, alias);
	}
	return id;
}

const LANGUAGE_ALIASES: Record<string, string> = {
	ts: 'typescript',
	tsx: 'typescriptreact',
	js: 'javascript',
	jsx: 'javascriptreact',
	mjs: 'javascript',
	cjs: 'javascript',
	py: 'python',
	sh: 'shellscript',
	bash: 'shellscript',
	zsh: 'shellscript',
	shell: 'shellscript',
	console: 'shellscript',
	terminal: 'shellscript',
	yml: 'yaml',
	md: 'markdown',
	rs: 'rust',
	rb: 'ruby',
	kt: 'kotlin',
	cs: 'csharp',
	'c++': 'cpp',
	jsonc: 'jsonc',
	html: 'html',
	golang: 'go',
};

export async function highlight(languageService: ILanguageService, alias: string, text: string): Promise<Node[][]> {
	const key = `${alias}\n${text}`;
	const cached = highlightCache.get(key);
	if (cached) {
		return cached;
	}
	const languageId = await languageIdFor(languageService, alias);
	const support = languageId && await tokenizerFor(languageService, languageId) ? await TokenizationRegistry.getOrCreate(languageId) : undefined;
	if (!support) {
		throw new Error(`No tokenizer for ${alias}`);
	}
	const lines = await colourLines(support, languageService.languageIdCodec, splitLines(text));
	highlightCache.set(key, lines);
	lastHighlight.set(alias, { code: text, lines });
	if (highlightCache.size > HIGHLIGHT_CACHE_MAX) {
		const first = highlightCache.keys().next().value;
		if (first !== undefined) {
			highlightCache.delete(first);
		}
	}
	return lines;
}

/** Fences that name no language worth colouring. */
const PLAIN_ALIASES = new Set(['text', 'txt', 'plain', 'plaintext', 'output', 'console', 'log', 'none', 'nohighlight']);

/**
 * One lookup per alias and one tokenizer wait per language, shared by every card. A streaming
 * card re-renders many times a second with new text; each render waiting on its own would pile
 * up listeners on the language registry for as long as the wait lasts.
 */
const languageIds = new Map<string, Promise<string | undefined>>();
const tokenizers = new Map<string, Promise<boolean>>();

function languageIdFor(languageService: ILanguageService, alias: string): Promise<string | undefined> {
	if (PLAIN_ALIASES.has(alias)) {
		return Promise.resolve(undefined);
	}
	let request = languageIds.get(alias);
	if (!request) {
		// A miss is forgotten once settled, so a language an extension adds later still colours.
		request = resolveLanguageIdWhenReady(languageService, alias).then(id => {
			if (!id) {
				languageIds.delete(alias);
			}
			return id;
		});
		languageIds.set(alias, request);
	}
	return request;
}

function tokenizerFor(languageService: ILanguageService, languageId: string): Promise<boolean> {
	let request = tokenizers.get(languageId);
	if (!request) {
		request = waitForTokenizer(languageService, languageId).then(ready => {
			if (!ready) {
				tokenizers.delete(languageId);
			}
			return ready;
		});
		tokenizers.set(languageId, request);
	}
	return request;
}

/**
 * Resolves the language's tokenizer. Replies restored at startup render before extensions
 * register their grammars, so keep asking for a while instead of caching uncoloured text.
 */
async function waitForTokenizer(languageService: ILanguageService, languageId: string): Promise<boolean> {
	// TextMate registers a language's tokenizer only once something asks for its basic features.
	languageService.requestBasicLanguageFeatures(languageId);
	for (let attempt = 0; attempt < 50; attempt++) {
		if (await TokenizationRegistry.getOrCreate(languageId)) {
			return true;
		}
		await timeout(400);
	}
	return false;
}

/** One line's token spans, and the tokenizer's state after it. */
function colourLine(support: ITokenizationSupport, codec: ILanguageIdCodec, text: string, state: IState): { nodes: Node[]; state: IState } {
	const result = support.tokenizeEncoded(text, true, state);
	if (!text) {
		return { nodes: [], state: result.endState };
	}
	LineTokens.convertToEndOffset(result.tokens, text.length);
	const tokens = new LineTokens(result.tokens, text, codec).inflate();
	const nodes: Node[] = [];
	let start = 0;
	for (let token = 0, count = tokens.getCount(); token < count; token++) {
		const end = tokens.getEndOffset(token);
		const span = document.createElement('span');
		span.className = tokens.getClassName(token);
		span.textContent = text.substring(start, end);
		nodes.push(span);
		start = end;
	}
	return { nodes: compactTokens(nodes), state: result.endState };
}

/** How long colouring runs before typing, scrolling and painting get their turn. */
const COLOUR_SLICE_MS = 6;
/**
 * When the current slice is spent; undefined between tasks. All blocks share it: opening a chat asks
 * for every block at once, and a slice each would add up to the same long task.
 */
let colourSliceEnd: number | undefined;

/** Resolves at once while the slice lasts, else in a later task. */
async function nextColourSlice(): Promise<void> {
	while (colourSliceEnd !== undefined && performance.now() >= colourSliceEnd) {
		await timeout(0);
	}
	if (colourSliceEnd === undefined) {
		colourSliceEnd = performance.now() + COLOUR_SLICE_MS;
		setTimeout(() => colourSliceEnd = undefined, 0);
	}
}

/** The token spans of every line, coloured a slice at a time so a long block never holds up a frame. */
export async function colourLines(support: ITokenizationSupport, codec: ILanguageIdCodec, texts: readonly string[]): Promise<Node[][]> {
	const lines: Node[][] = [];
	let state = support.getInitialState();
	for (const text of texts) {
		if (colourSliceEnd === undefined || performance.now() >= colourSliceEnd) {
			await nextColourSlice();
		}
		const line = colourLine(support, codec, text, state);
		lines.push(line.nodes);
		state = line.state;
	}
	return lines;
}

/**
 * The tokenizer emits a span per token, whitespace included, so a code line of ten words is twenty
 * spans. Whitespace joins the span before it (unless that one is underlined or struck through) and
 * neighbours with the same classes merge: the same colours with about half the DOM nodes.
 */
export function compactTokens(nodes: Node[]): Node[] {
	const out: Node[] = [];
	for (const node of nodes) {
		const previous = out.at(-1);
		if (isHTMLElement(previous) && isHTMLElement(node) && previous.tagName === 'SPAN' && node.tagName === 'SPAN' && previous.childElementCount === 0 && node.childElementCount === 0) {
			const text = node.textContent ?? '';
			const decorated = /\bmtk[us]\b/.test(previous.className);
			if (previous.className === node.className || (!text.trim() && !decorated)) {
				previous.textContent = (previous.textContent ?? '') + text;
				continue;
			}
		}
		out.push(node);
	}
	return out;
}

/** While a new highlight is pending, reuse the colours of the lines that have not changed since the last one. */
function provisionalLines(alias: string, text: string): Node[][] {
	const lines = text.split('\n');
	const previous = lastHighlight.get(alias);
	if (!previous || !previous.lines.length) {
		return lines.map(line => [document.createTextNode(line)]);
	}
	const oldLines = previous.code.split('\n');
	return lines.map((line, index) => index < oldLines.length - 1 && oldLines[index] === line && previous.lines[index]
		? previous.lines[index].map(node => node.cloneNode(true))
		: [document.createTextNode(line)]);
}

function cloneLines(lines: readonly Node[][]): Node[][] {
	return lines.map(line => line.map(node => node.cloneNode(true)));
}

function appendLines(codeEl: HTMLElement, lines: Node[][]): void {
	for (const nodes of lines) {
		const line = append(codeEl, $('div.volt-md-code-line'));
		if (!nodes.length || (nodes.length === 1 && !nodes[0].textContent)) {
			// allow-any-unicode-next-line
			line.textContent = '​';
			continue;
		}
		for (const node of nodes) {
			line.appendChild(node);
		}
	}
}
