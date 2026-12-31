/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveWindow } from '../../../../base/browser/dom.js';
import { Color } from '../../../../base/common/color.js';
import { BugIndicatingError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { IReference, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { CursorColumns } from '../../../common/core/cursorColumns.js';
import type { ViewConfigurationChangedEvent, ViewDecorationsChangedEvent, ViewFlushedEvent, ViewLineMappingChangedEvent, ViewLinesChangedEvent, ViewLinesDeletedEvent, ViewLinesInsertedEvent, ViewThemeChangedEvent, ViewTokensChangedEvent, ViewZonesChangedEvent } from '../../../common/viewEvents.js';
import type { ViewportData } from '../../../common/viewLayout/viewLinesViewportData.js';
import type { ViewContext } from '../../../common/viewModel/viewContext.js';
import type { ViewLineOptions } from '../../viewParts/viewLines/viewLineOptions.js';
import type { ITextureAtlasPageGlyph } from '../atlas/atlas.js';
import { createContentSegmenter, type IContentSegmenter } from '../contentSegmenter.js';
import { BindingId } from '../gpu.js';
import { GPULifecycle } from '../gpuDisposable.js';
import { quadVertices } from '../gpuUtils.js';
import { GlyphRasterizer, SUB_PIXEL_POSITIONS } from '../raster/glyphRasterizer.js';
import { ViewGpuContext } from '../viewGpuContext.js';
import { BaseRenderStrategy } from './baseRenderStrategy.js';
import { fullFileRenderStrategyWgsl } from './fullFileRenderStrategy.wgsl.js';

const enum CellBufferInfo {
	FloatsPerEntry = 6,
	BytesPerEntry = CellBufferInfo.FloatsPerEntry * 4,
	Offset_X = 0,
	Offset_Y = 1,
	Offset_Unused1 = 2,
	Offset_Unused2 = 3,
	GlyphIndex = 4,
	TextureIndex = 5,
}

/** Glyphs the buffers hold at first: a screen of code has 1,500 to 4,000. They double when it is not enough. */
const INITIAL_CELL_CAPACITY = 4096;

/** What an inline decoration's class changes about the glyphs it covers. */
interface IDecorationStyle {
	color?: number;
	bold?: boolean;
	opacity?: number;
	strikethrough?: boolean;
	strikethroughThickness?: number;
	strikethroughColor?: number;
}

/**
 * Draws the glyphs of the viewport's lines. The glyphs are packed one after the other (no cell per
 * column), so the buffers, the upload and the instances drawn grow with the text on the screen and not
 * with the widest line there may be. A frame that only scrolls within the lines of the last one writes
 * the scroll offset and nothing else.
 */
export class ViewportRenderStrategy extends BaseRenderStrategy {
	/**
	 * The hard cap for line columns that can be rendered by the GPU renderer.
	 */
	static readonly maxSupportedColumns = 2000;

	readonly type = 'viewport';
	readonly wgsl: string = fullFileRenderStrategyWgsl;

	private readonly _cellBuffer = this._register(new MutableDisposable<IReference<GPUBuffer>>());
	private _cells = new Float32Array(INITIAL_CELL_CAPACITY * CellBufferInfo.FloatsPerEntry);
	/** The last frame's glyphs: lines that are still on screen are copied from here, not packed again. */
	private _previousCells = new Float32Array(INITIAL_CELL_CAPACITY * CellBufferInfo.FloatsPerEntry);
	/** Where each line starts in {@link _cells}, and the end of the last one. */
	private _lineOffsets: number[] = [];
	private _previousLineOffsets: number[] = [];
	private _cellCount = 0;

	private readonly _scrollOffsetBindBuffer: GPUBuffer;
	private readonly _scrollOffset = new Float32Array(2);

	/** The packed glyphs are those of these lines, as they are now. */
	private _upToDate = false;
	private _startLineNumber = 0;
	private _endLineNumber = 0;
	private _bigNumbersDelta = 0;
	private _options: ViewLineOptions | undefined;

	/** By `inlineClassName`; what a class looks like changes with the theme only. */
	private readonly _decorationStyles = new Map<string, IDecorationStyle>();

	get bindGroupEntries(): GPUBindGroupEntry[] {
		return [
			{ binding: BindingId.Cells, resource: { buffer: this._cellBuffer.value!.object } },
			{ binding: BindingId.ScrollOffset, resource: { buffer: this._scrollOffsetBindBuffer } }
		];
	}

	private readonly _onDidChangeBindGroupEntries = this._register(new Emitter<void>());
	readonly onDidChangeBindGroupEntries = this._onDidChangeBindGroupEntries.event;

	constructor(
		context: ViewContext,
		viewGpuContext: ViewGpuContext,
		device: GPUDevice,
		glyphRasterizer: { value: GlyphRasterizer },
	) {
		super(context, viewGpuContext, device, glyphRasterizer);

		this._createCellBuffer();
		this._scrollOffsetBindBuffer = this._register(GPULifecycle.createBuffer(this._device, {
			label: 'Monaco scroll offset buffer',
			size: this._scrollOffset.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		})).object;
	}

	private _createCellBuffer(): void {
		// The size of the glyphs' array, which only grows
		this._cellBuffer.value = GPULifecycle.createBuffer(this._device, {
			label: 'Monaco viewport cell buffer',
			size: this._cells.byteLength,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		this._onDidChangeBindGroupEntries.fire();
	}

	// #region Event handlers

	// Anything that may change a glyph or where a line is makes the next frame pack the lines again.
	// Scrolling does not: the frame compares the lines it shows with those packed.

	private _invalidate(): boolean {
		this._upToDate = false;
		return true;
	}

	public override onConfigurationChanged(e: ViewConfigurationChangedEvent): boolean { return this._invalidate(); }
	public override onDecorationsChanged(e: ViewDecorationsChangedEvent): boolean { return this._invalidate(); }
	public override onFlushed(e: ViewFlushedEvent): boolean { return this._invalidate(); }
	public override onTokensChanged(e: ViewTokensChangedEvent): boolean { return this._invalidate(); }
	public override onLinesDeleted(e: ViewLinesDeletedEvent): boolean { return this._invalidate(); }
	public override onLinesInserted(e: ViewLinesInsertedEvent): boolean { return this._invalidate(); }
	public override onLinesChanged(e: ViewLinesChangedEvent): boolean { return this._invalidate(); }
	public override onLineMappingChanged(e: ViewLineMappingChangedEvent): boolean { return this._invalidate(); }
	public override onZonesChanged(e: ViewZonesChangedEvent): boolean { return this._invalidate(); }
	public override onThemeChanged(e: ViewThemeChangedEvent): boolean {
		this._decorationStyles.clear();
		return this._invalidate();
	}

	// #endregion

	reset(): void {
		this._invalidate();
	}

	update(viewportData: ViewportData, viewLineOptions: ViewLineOptions): number {
		const dpr = getActiveWindow().devicePixelRatio;

		// Offsets in the viewport data are relative to `bigNumbersDelta`, so that they stay small
		// (and exact as 32 bit floats) deep into a long file: the scroll offset is, too.
		const scrollLeft = this._context.viewLayout.getCurrentScrollLeft() * dpr;
		const scrollTop = (this._context.viewLayout.getCurrentScrollTop() - viewportData.bigNumbersDelta) * dpr;
		this._scrollOffset[0] = scrollLeft;
		this._scrollOffset[1] = scrollTop;
		this._device.queue.writeBuffer(this._scrollOffsetBindBuffer, 0, this._scrollOffset);

		const sameLines = this._upToDate && viewportData.bigNumbersDelta === this._bigNumbersDelta && !!this._options?.equals(viewLineOptions);
		if (!sameLines || viewportData.startLineNumber !== this._startLineNumber || viewportData.endLineNumber !== this._endLineNumber) {
			// Set first: rasterizing a glyph can empty a full atlas, which asks for another pass.
			this._upToDate = true;
			this._pack(viewportData, viewLineOptions, dpr, sameLines);
			if (!this._upToDate) {
				this._upToDate = true;
				this._pack(viewportData, viewLineOptions, dpr, false);
			}
			this._startLineNumber = viewportData.startLineNumber;
			this._endLineNumber = viewportData.endLineNumber;
			this._bigNumbersDelta = viewportData.bigNumbersDelta;
			this._options = viewLineOptions;
			if (this._cells.byteLength > this._cellBuffer.value!.object.size) {
				this._createCellBuffer();
			}
			if (this._cellCount > 0) {
				this._device.queue.writeBuffer(this._cellBuffer.value!.object, 0, this._cells, 0, this._cellCount * CellBufferInfo.FloatsPerEntry);
			}
		}
		return this._cellCount;
	}

	/** `reuse`: the lines packed for the last frame are as they were, so those still shown are copied. */
	private _pack(viewportData: ViewportData, viewLineOptions: ViewLineOptions, dpr: number, reuse: boolean): void {
		// IMPORTANT: This is a hot function: no allocation per glyph.
		const atlas = this._viewGpuContext.atlas;
		const rasterizer = this.glyphRasterizer;
		const spaceWidth = viewLineOptions.spaceWidth * dpr;
		const lineHeight = viewportData.lineHeight * dpr;
		const noDecorationStyleSetId = ViewGpuContext.decorationStyleCache.getOrCreateEntry(undefined, undefined, undefined, undefined, undefined, undefined);
		const previousCells = this._cells;
		const previousLineOffsets = this._lineOffsets;
		let cells = this._previousCells;
		const lineOffsets = this._previousLineOffsets;
		this._previousCells = previousCells;
		this._previousLineOffsets = previousLineOffsets;
		this._cells = cells;
		this._lineOffsets = lineOffsets;
		lineOffsets.length = 0;
		let offset = 0;

		for (let y = viewportData.startLineNumber; y <= viewportData.endLineNumber; y++) {

			lineOffsets.push(offset);

			if (reuse && y >= this._startLineNumber && y <= this._endLineNumber) {
				const start = previousLineOffsets[y - this._startLineNumber];
				const end = previousLineOffsets[y - this._startLineNumber + 1];
				if (offset + end - start > cells.length) {
					cells = this._cells = grow(cells, offset, offset + end - start);
				}
				cells.set(previousCells.subarray(start, end), offset);
				offset += end - start;
				continue;
			}

			// Only attempt to render lines that the GPU renderer can handle
			if (!this._viewGpuContext.canRender(viewLineOptions, viewportData, y)) {
				continue;
			}

			const lineData = viewportData.getViewLineRenderingData(y);
			const lineTop = viewportData.relativeVerticalOffset[y - viewportData.startLineNumber] * dpr;
			const content = lineData.content;
			const monospace = lineData.isBasicASCII && viewLineOptions.useMonospaceOptimizations;
			const contentSegmenter: IContentSegmenter | undefined = monospace ? undefined : createContentSegmenter(lineData, viewLineOptions);
			const decorations = lineData.inlineDecorations;
			const tokens = lineData.tokens;

			// A line has at most a glyph per column
			const needed = offset + Math.min(content.length, ViewportRenderStrategy.maxSupportedColumns) * CellBufferInfo.FloatsPerEntry;
			if (needed > cells.length) {
				cells = this._cells = grow(cells, offset, needed);
			}

			let charWidth = spaceWidth;
			let tabXOffset = 0;
			let absoluteOffsetX = (lineData.minColumn - 1) * charWidth;
			let tokenStartIndex = lineData.minColumn - 1;

			for (let tokenIndex = 0, tokensLen = tokens.getCount(); tokenIndex < tokensLen; tokenIndex++) {
				const tokenEndIndex = Math.min(tokens.getEndOffset(tokenIndex), ViewportRenderStrategy.maxSupportedColumns);
				if (tokenEndIndex <= tokenStartIndex) {
					// The faux indent part of the line should have no token type
					continue;
				}

				const tokenMetadata = tokens.getMetadata(tokenIndex);
				let glyphsStyleSetId = noDecorationStyleSetId;
				let glyphs = atlas.getAsciiGlyphs(rasterizer, tokenMetadata, glyphsStyleSetId);

				for (let x = tokenStartIndex; x < tokenEndIndex; x++) {
					const chars = monospace ? content[x] : contentSegmenter!.getSegmentAtIndex(x);
					if (chars === undefined) {
						continue;
					}

					if (chars === '\t') {
						// Find the pixel offset between the current position and the next tab stop
						const offsetBefore = x + tabXOffset;
						tabXOffset = CursorColumns.nextRenderTabStop(x + tabXOffset, lineData.tabSize);
						absoluteOffsetX += spaceWidth * (tabXOffset - offsetBefore);
						// Convert back to offset excluding x and the current character
						tabXOffset -= x + 1;
						continue;
					}

					if (!monospace) {
						charWidth = rasterizer.getTextMetrics(chars).width;
					}

					if (chars === ' ') {
						absoluteOffsetX += charWidth;
						continue;
					}

					let decorationStyleSetId = noDecorationStyleSetId;
					if (decorations.length > 0) {
						let color: number | undefined;
						let bold: boolean | undefined;
						let opacity: number | undefined;
						let strikethrough: boolean | undefined;
						let strikethroughThickness: number | undefined;
						let strikethroughColor: number | undefined;
						let decorated = false;
						for (let i = 0; i < decorations.length; i++) {
							// This is Range.strictContainsPosition except it works at the cell level,
							// it's also inlined to avoid overhead.
							const range = decorations[i].range;
							if (
								(y < range.startLineNumber || y > range.endLineNumber) ||
								(y === range.startLineNumber && x < range.startColumn - 1) ||
								(y === range.endLineNumber && x >= range.endColumn - 1)
							) {
								continue;
							}
							const style = this._getDecorationStyle(decorations[i].inlineClassName);
							decorated = true;
							color = style.color ?? color;
							bold = style.bold ?? bold;
							opacity = style.opacity ?? opacity;
							strikethrough = style.strikethrough ?? strikethrough;
							strikethroughThickness = style.strikethroughThickness ?? strikethroughThickness;
							strikethroughColor = style.strikethroughColor ?? strikethroughColor;
						}
						if (decorated) {
							decorationStyleSetId = ViewGpuContext.decorationStyleCache.getOrCreateEntry(color, bold, opacity, strikethrough, strikethroughThickness, strikethroughColor);
						}
					}

					// Half a step more, so that the position used is the nearest one (as Skia does)
					const glyphX = absoluteOffsetX + 0.5 / SUB_PIXEL_POSITIONS;
					const glyphColumn = Math.floor(glyphX);
					let glyph: Readonly<ITextureAtlasPageGlyph> | undefined;
					const code = chars.length === 1 ? chars.charCodeAt(0) : 128;
					if (code < 128) {
						if (decorationStyleSetId !== glyphsStyleSetId) {
							glyphsStyleSetId = decorationStyleSetId;
							glyphs = atlas.getAsciiGlyphs(rasterizer, tokenMetadata, decorationStyleSetId);
						}
						const index = code * SUB_PIXEL_POSITIONS + Math.floor((glyphX - glyphColumn) * SUB_PIXEL_POSITIONS);
						glyph = glyphs[index];
						if (!glyph) {
							glyph = atlas.getGlyph(rasterizer, chars, tokenMetadata, decorationStyleSetId, glyphX);
							// Rasterizing may have emptied the atlas, and this table with it
							glyphs = atlas.getAsciiGlyphs(rasterizer, tokenMetadata, decorationStyleSetId);
							glyphs[index] = glyph;
						}
					} else {
						glyph = atlas.getGlyph(rasterizer, chars, tokenMetadata, decorationStyleSetId, glyphX);
					}

					cells[offset + CellBufferInfo.Offset_X] = glyphColumn;
					cells[offset + CellBufferInfo.Offset_Y] = Math.round(
						// Top of layout box (includes line height)
						lineTop +

						// Delta from top of layout box (includes line height) to top of the inline box (no line height)
						Math.floor((lineHeight - (glyph.fontBoundingBoxAscent + glyph.fontBoundingBoxDescent)) / 2) +

						// Delta from top of inline box (no line height) to top of glyph origin. If the glyph was drawn
						// with a top baseline for example, this ends up drawing the glyph correctly using the alphabetical
						// baseline.
						glyph.fontBoundingBoxAscent
					);
					cells[offset + CellBufferInfo.GlyphIndex] = glyph.glyphIndex;
					cells[offset + CellBufferInfo.TextureIndex] = glyph.pageIndex;
					offset += CellBufferInfo.FloatsPerEntry;

					// Adjust the x pixel offset for the next character
					absoluteOffsetX += charWidth;
				}

				tokenStartIndex = tokenEndIndex;
			}
		}

		lineOffsets.push(offset);
		this._cellCount = offset / CellBufferInfo.FloatsPerEntry;
	}

	private _getDecorationStyle(inlineClassName: string): IDecorationStyle {
		let result = this._decorationStyles.get(inlineClassName);
		if (!result) {
			result = this._readDecorationStyle(inlineClassName);
			this._decorationStyles.set(inlineClassName, result);
		}
		return result;
	}

	/** Reads what `canRender` accepted: only the properties it allows can occur here. */
	private _readDecorationStyle(inlineClassName: string): IDecorationStyle {
		const result: IDecorationStyle = {};
		const canvas = this._viewGpuContext.canvas.domNode;
		for (const rule of ViewGpuContext.decorationCssRuleExtractor.getStyleRules(canvas, inlineClassName)) {
			for (const property of rule.style) {
				const value = rule.styleMap.get(property)?.toString() ?? '';
				switch (property) {
					case 'color': {
						const parsedColor = Color.Format.CSS.parse(ViewGpuContext.resolveCssColor(canvas, value));
						if (!parsedColor) {
							throw new BugIndicatingError('Invalid color format ' + value);
						}
						result.color = parsedColor.toNumber32Bit();
						break;
					}
					case 'font-weight':
						result.bold = parseCssFontWeight(value) >= 600;
						break;
					case 'opacity':
						result.opacity = parseCssOpacity(value);
						break;
					case 'text-decoration':
					case 'text-decoration-line':
						if (value === 'line-through') {
							result.strikethrough = true;
						}
						break;
					case 'text-decoration-thickness': {
						const match = value.match(/^(\d+(?:\.\d+)?)px$/);
						if (match) {
							result.strikethroughThickness = parseFloat(match[1]);
						}
						break;
					}
					case 'text-decoration-color': {
						const parsedColor = Color.Format.CSS.parse(ViewGpuContext.resolveCssColor(canvas, value));
						if (parsedColor) {
							result.strikethroughColor = parsedColor.toNumber32Bit();
						}
						break;
					}
					case 'text-decoration-style':
						// These are validated in canRender and use default behavior
						break;
					default: throw new BugIndicatingError('Unexpected inline decoration style');
				}
			}
		}
		return result;
	}

	draw(pass: GPURenderPassEncoder, viewportData: ViewportData): void {
		if (this._cellCount > 0) {
			pass.draw(quadVertices.length / 2, this._cellCount);
		}
	}
}

function grow(cells: Float32Array<ArrayBuffer>, used: number, needed: number): Float32Array<ArrayBuffer> {
	const grown = new Float32Array(Math.max(needed, cells.length * 2));
	grown.set(cells.subarray(0, used));
	return grown;
}

function parseCssFontWeight(value: string) {
	switch (value) {
		case 'lighter':
		case 'normal': return 400;
		case 'bolder':
		case 'bold': return 700;
	}
	return parseInt(value);
}

function parseCssOpacity(value: string): number {
	if (value.endsWith('%')) {
		return parseFloat(value.substring(0, value.length - 1)) / 100;
	}
	if (value.match(/^\d+(?:\.\d*)/)) {
		return parseFloat(value);
	}
	return 1;
}
