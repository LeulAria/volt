/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, getActiveWindow } from '../../../base/browser/dom.js';
import { createFastDomNode, type FastDomNode } from '../../../base/browser/fastDomNode.js';
import { Color } from '../../../base/common/color.js';
import { BugIndicatingError } from '../../../base/common/errors.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { ViewportData } from '../../common/viewLayout/viewLinesViewportData.js';
import type { ViewLineOptions } from '../viewParts/viewLines/viewLineOptions.js';
import { observableValue, runOnChange, type IObservable, type ISettableObservable } from '../../../base/common/observable.js';
import * as strings from '../../../base/common/strings.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { AtlasGpuResources } from './atlas/atlasGpuResources.js';
import { TextureAtlas } from './atlas/textureAtlas.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { GPULifecycle } from './gpuDisposable.js';
import { ensureNonNullable, observeDevicePixelDimensions } from './gpuUtils.js';
import { RectangleRenderer } from './rectangleRenderer.js';
import type { ViewContext } from '../../common/viewModel/viewContext.js';
import { DecorationCssRuleExtractor } from './css/decorationCssRuleExtractor.js';
import { FontStyle, TokenMetadata } from '../../common/encodedTokenAttributes.js';
import type { IViewLineTokens } from '../../common/tokens/lineTokens.js';
import { EditorFontLigatures, EditorFontVariations, editorGpuAcceleration, EditorOption, type IComputedEditorOptions } from '../../common/config/editorOptions.js';
import { DecorationStyleCache } from './css/decorationStyleCache.js';
import { InlineDecorationType } from '../../common/viewModel/inlineDecorations.js';

export class ViewGpuContext extends Disposable {
	/**
	 * The hard cap for line columns rendered by the GPU renderer.
	 */
	readonly maxGpuCols = 2000;

	readonly canvas: FastDomNode<HTMLCanvasElement>;
	readonly ctx: GPUCanvasContext;

	static device: Promise<GPUDevice> | undefined;
	static deviceSync: GPUDevice | undefined;

	/**
	 * Asks for the window's GPU device, once. Editors draw with the DOM until it is there (then
	 * {@link deviceSync} is set), and again when there is none or it is lost: the GPU process restarted,
	 * a driver was updated. No editor is ever left without text.
	 */
	static requestDevice(instantiationService: IInstantiationService): Promise<GPUDevice> {
		return ViewGpuContext.device ??= GPULifecycle.requestDevice().then(ref => {
			const device = ref.object;
			ViewGpuContext._atlas = instantiationService.createInstance(TextureAtlas, device.limits.maxTextureDimension2D, undefined, ViewGpuContext.decorationStyleCache);
			ViewGpuContext.deviceSync = device;
			void device.lost.then(() => editorGpuAcceleration.disableGpu());
			return device;
		}).catch(err => {
			editorGpuAcceleration.disableGpu();
			throw err;
		});
	}

	readonly rectangleRenderer: RectangleRenderer;

	private static readonly _decorationCssRuleExtractor = new DecorationCssRuleExtractor();
	static get decorationCssRuleExtractor(): DecorationCssRuleExtractor {
		return ViewGpuContext._decorationCssRuleExtractor;
	}

	private static readonly _decorationStyleCache = new DecorationStyleCache();
	static get decorationStyleCache(): DecorationStyleCache {
		return ViewGpuContext._decorationStyleCache;
	}

	private static _atlas: TextureAtlas | undefined;

	/**
	 * The shared texture atlas to use across all views.
	 *
	 * @throws if called before the GPU device is resolved
	 */
	static get atlas(): TextureAtlas {
		if (!ViewGpuContext._atlas) {
			throw new BugIndicatingError('Cannot call ViewGpuContext.textureAtlas before device is resolved');
		}
		return ViewGpuContext._atlas;
	}
	/**
	 * The shared texture atlas to use across all views. This is a convenience alias for
	 * {@link ViewGpuContext.atlas}.
	 *
	 * @throws if called before the GPU device is resolved
	 */
	get atlas(): TextureAtlas {
		return ViewGpuContext.atlas;
	}

	private static _atlasResources: AtlasGpuResources | undefined;

	/** The shared atlas as the GPU has it (a texture and where the glyphs are). */
	static get atlasResources(): AtlasGpuResources {
		return ViewGpuContext._atlasResources ??= new AtlasGpuResources(ViewGpuContext.deviceSync!, ViewGpuContext.atlas);
	}

	/** A `var(--name)` as the color it stands for in the editor; any other value as it is. */
	static resolveCssColor(canvas: HTMLCanvasElement, value: string): string {
		const variable = /^var\((--[^,)]+)(?:,\s*(?:initial|inherit))?\)$/.exec(value);
		return variable ? ViewGpuContext.decorationCssRuleExtractor.resolveCssVariable(canvas, variable[1]) : value;
	}

	/** Glyphs are drawn one by one at the font's regular width: ligatures, spacing and font weights need the DOM. */
	static supportsFont(options: IComputedEditorOptions): boolean {
		const fontInfo = options.get(EditorOption.fontInfo);
		return (
			(fontInfo.fontFeatureSettings === EditorFontLigatures.OFF || fontInfo.fontFeatureSettings === 'normal') &&
			fontInfo.fontVariationSettings === EditorFontVariations.OFF &&
			fontInfo.letterSpacing === 0 &&
			(fontInfo.fontWeight === 'normal' || fontInfo.fontWeight === '400')
		);
	}

	readonly canvasDevicePixelDimensions: IObservable<{ width: number; height: number }>;
	readonly devicePixelRatio: IObservable<number>;
	readonly contentLeft: IObservable<number>;
	private readonly _contentLeft: ISettableObservable<number>;

	private _canRenderFor: ViewportData | undefined;
	private readonly _canRenderResults: (boolean | undefined)[] = [];

	constructor(
		private readonly _context: ViewContext,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IThemeService private readonly _themeService: IThemeService,
	) {
		super();

		this.canvas = createFastDomNode(document.createElement('canvas'));
		this.canvas.setClassName('editorCanvas');

		this.ctx = ensureNonNullable(this.canvas.domNode.getContext('webgpu'));

		const dprObs = observableValue(this, getActiveWindow().devicePixelRatio);
		this._register(addDisposableListener(getActiveWindow(), 'resize', () => {
			dprObs.set(getActiveWindow().devicePixelRatio, undefined);
		}));
		this.devicePixelRatio = dprObs;
		this._register(runOnChange(this.devicePixelRatio, () => ViewGpuContext._atlas?.clear()));

		// Clear decoration CSS caches when theme changes as CSS variables may have different values
		this._register(this._themeService.onDidColorThemeChange(() => {
			ViewGpuContext.decorationCssRuleExtractor.clear();
			ViewGpuContext._atlas?.clear();
		}));

		const canvasDevicePixelDimensions = observableValue(this, { width: this.canvas.domNode.width, height: this.canvas.domNode.height });
		this._register(observeDevicePixelDimensions(
			this.canvas.domNode,
			getActiveWindow(),
			(width, height) => {
				this.canvas.domNode.width = width;
				this.canvas.domNode.height = height;
				canvasDevicePixelDimensions.set({ width, height }, undefined);
			}
		));
		this.canvasDevicePixelDimensions = canvasDevicePixelDimensions;

		this._contentLeft = observableValue(this, this._context.configuration.options.get(EditorOption.layoutInfo).contentLeft);
		this.contentLeft = this._contentLeft;

		this.rectangleRenderer = this._register(this._instantiationService.createInstance(RectangleRenderer, this._context, this.contentLeft, this.devicePixelRatio, this.canvas.domNode, this.ctx, ViewGpuContext.requestDevice(this._instantiationService)));
	}

	/** The editor's layout may have changed: the gutter's width moves the text, and clips it. */
	updateLayout(): void {
		this._contentLeft.set(this._context.configuration.options.get(EditorOption.layoutInfo).contentLeft, undefined);
	}

	/**
	 * This method determines which lines can be and are allowed to be rendered using the GPU
	 * renderer. Eventually this should trend all lines, except maybe exceptional cases like
	 * decorations that use class names.
	 */
	public canRender(options: ViewLineOptions, viewportData: ViewportData, lineNumber: number): boolean {
		// The text, its DOM fallback, the line widths and the pointer all ask, several times a frame
		if (viewportData !== this._canRenderFor) {
			this._canRenderFor = viewportData;
			this._canRenderResults.length = 0;
		}
		return this._canRenderResults[lineNumber - viewportData.startLineNumber] ??= this._canRender(options, viewportData, lineNumber);
	}

	private _canRender(options: ViewLineOptions, viewportData: ViewportData, lineNumber: number): boolean {
		if (!ViewGpuContext.supportsFont(this._context.configuration.options)) {
			return false;
		}

		const data = viewportData.getViewLineRenderingData(lineNumber);

		// Check if the line has simple attributes that aren't supported
		if (
			hasUnderlineOrStrikethrough(data.tokens) ||
			(options.renderControlCharacters && CONTROL_CHARACTERS.test(data.content)) ||
			data.containsRTL ||
			data.maxColumn > this.maxGpuCols ||
			requiresDomFullwidthCharacterRendering(options, data.content)
		) {
			return false;
		}

		// Check if all inline decorations are supported
		if (data.inlineDecorations.length > 0) {
			let supported = true;
			for (const decoration of data.inlineDecorations) {
				if (decoration.type !== InlineDecorationType.Regular) {
					supported = false;
					break;
				}
				const styleRules = ViewGpuContext._decorationCssRuleExtractor.getStyleRules(this.canvas.domNode, decoration.inlineClassName);
				supported &&= styleRules.every(rule => {
					// Pseudo classes aren't supported currently
					if (rule.selectorText.includes(':')) {
						return false;
					}
					for (const r of rule.style) {
						if (!supportsCssRule(r, rule.style, this.canvas.domNode)) {
							return false;
						}
					}
					return true;
				});
				if (!supported) {
					break;
				}
			}
			return supported;
		}

		return true;
	}

	/**
	 * Like {@link canRender} but returns detailed information about why the line cannot be rendered.
	 */
	public canRenderDetailed(options: ViewLineOptions, viewportData: ViewportData, lineNumber: number): string[] {
		const data = viewportData.getViewLineRenderingData(lineNumber);
		const reasons: string[] = [];
		if (!ViewGpuContext.supportsFont(this._context.configuration.options)) {
			reasons.push('font settings (ligatures, variations, letter spacing or weight)');
		}
		if (hasUnderlineOrStrikethrough(data.tokens)) {
			reasons.push('underlined or struck through tokens');
		}
		if (data.containsRTL) {
			reasons.push('containsRTL');
		}
		if (data.maxColumn > this.maxGpuCols) {
			reasons.push('maxColumn > maxGpuCols');
		}
		if (requiresDomFullwidthCharacterRendering(options, data.content)) {
			reasons.push('useTwoCellFullwidthCharacters');
		}
		if (data.inlineDecorations.length > 0) {
			let supported = true;
			const problemTypes: InlineDecorationType[] = [];
			const problemSelectors: string[] = [];
			const problemRules: string[] = [];
			for (const decoration of data.inlineDecorations) {
				if (decoration.type !== InlineDecorationType.Regular) {
					problemTypes.push(decoration.type);
					supported = false;
					continue;
				}
				const styleRules = ViewGpuContext._decorationCssRuleExtractor.getStyleRules(this.canvas.domNode, decoration.inlineClassName);
				supported &&= styleRules.every(rule => {
					// Pseudo classes aren't supported currently
					if (rule.selectorText.includes(':')) {
						problemSelectors.push(rule.selectorText);
						return false;
					}
					for (const r of rule.style) {
						if (!supportsCssRule(r, rule.style, this.canvas.domNode)) {
							// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
							problemRules.push(`${r}: ${rule.style[r as any]}`);
							return false;
						}
					}
					return true;
				});
				if (!supported) {
					continue;
				}
			}
			if (problemTypes.length > 0) {
				reasons.push(`inlineDecorations with unsupported types (${problemTypes.map(e => `\`${e}\``).join(', ')})`);
			}
			if (problemRules.length > 0) {
				reasons.push(`inlineDecorations with unsupported CSS rules (${problemRules.map(e => `\`${e}\``).join(', ')})`);
			}
			if (problemSelectors.length > 0) {
				reasons.push(`inlineDecorations with unsupported CSS selectors (${problemSelectors.map(e => `\`${e}\``).join(', ')})`);
			}
		}
		return reasons;
	}
}

/** Characters the DOM draws a symbol for (`editor.renderControlCharacters`); a tab is not one of them. */
const CONTROL_CHARACTERS = /[\x00-\x08\x0A-\x1F\x7F\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

function hasUnderlineOrStrikethrough(tokens: IViewLineTokens): boolean {
	for (let i = 0, count = tokens.getCount(); i < count; i++) {
		if (TokenMetadata.getFontStyle(tokens.getMetadata(i)) & (FontStyle.Underline | FontStyle.Strikethrough)) {
			return true;
		}
	}
	return false;
}

function requiresDomFullwidthCharacterRendering(options: ViewLineOptions, content: string): boolean {
	if (!options.useTwoCellFullwidthCharacters) {
		return false;
	}
	const limit = options.stopRenderingLineAfter === -1 ? content.length : Math.min(options.stopRenderingLineAfter, content.length);
	for (let offset = 0; offset < limit; offset++) {
		if (strings.isFullWidthCharacter(content.charCodeAt(offset))) {
			return true;
		}
	}
	return false;
}

/**
 * A list of supported decoration CSS rules that can be used in the GPU renderer.
 */
const gpuSupportedDecorationCssRules = [
	'color',
	'font-weight',
	'opacity',
	'text-decoration',
	'text-decoration-color',
	'text-decoration-line',
	'text-decoration-style',
	'text-decoration-thickness',
];

function supportsCssRule(rule: string, style: CSSStyleDeclaration, canvas: HTMLCanvasElement) {
	if (!gpuSupportedDecorationCssRules.includes(rule)) {
		return false;
	}
	// Check for values that aren't supported
	switch (rule) {
		case 'color': {
			// Parsed when the glyph is drawn: a value that cannot be (color-mix, hsl from...) needs the DOM
			const value = style.getPropertyValue(rule);
			return Color.Format.CSS.parse(ViewGpuContext.resolveCssColor(canvas, value)) !== null;
		}
		case 'text-decoration':
		case 'text-decoration-line': {
			const value = style.getPropertyValue(rule);
			// Only line-through is supported currently
			return value === 'line-through';
		}
		case 'text-decoration-color': {
			const value = style.getPropertyValue(rule);
			// Support var(--something, initial/inherit) which falls back to currentcolor
			if (/^var\(--[^,]+,\s*(?:initial|inherit)\)$/.test(value)) {
				return true;
			}
			// Support parsed color values
			return Color.Format.CSS.parse(value) !== null;
		}
		case 'text-decoration-style': {
			const value = style.getPropertyValue(rule);
			// Only 'initial' (solid) is supported
			return value === 'initial';
		}
		case 'text-decoration-thickness': {
			const value = style.getPropertyValue(rule);
			// Only pixel values and 'initial' are supported
			return value === 'initial' || /^\d+(\.\d+)?px$/.test(value);
		}
		default: return true;
	}
}
