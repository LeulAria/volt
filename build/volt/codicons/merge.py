#!/usr/bin/env python3
"""Volt's icon font: the glyphs Volt has always drawn, plus the icons upstream added since.

VS Code redrew many codicons after 1.105. Volt keeps its look, so every codepoint of volt-base.ttf (the font of
VS Code 1.105 as Volt shipped it) keeps its outline, and only codepoints that font does not have come from
@vscode/codicons. Run it after updating that package:

    pip install fonttools
    python3 build/volt/codicons/merge.py
"""
import os
from fontTools.ttLib import TTFont
from fontTools.pens.ttGlyphPen import TTGlyphPen

HERE = os.path.dirname(os.path.abspath(__file__))
UPSTREAM = os.path.join(HERE, '..', '..', '..', 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.ttf')
# Names upstream moved to a codepoint of their own: they keep the icon they had (git-branch, file-text).
MOVED = {0xec6f: 0xea68, 0xec5e: 0xea7b}

base, font = TTFont(os.path.join(HERE, 'volt-base.ttf')), TTFont(UPSTREAM)
assert base['head'].unitsPerEm == font['head'].unitsPerEm
base_cmap, glyphs = base.getBestCmap(), base.getGlyphSet()
wanted = {**base_cmap, **{to: base_cmap[at] for to, at in MOVED.items()}}
order = list(font.getGlyphOrder())
for codepoint, name in wanted.items():
	target = f'volt_{codepoint:x}'
	order.append(target)
	font.setGlyphOrder(order)
	pen = TTGlyphPen(None)
	glyphs[name].draw(pen)
	glyph = pen.glyph()
	font['glyf'][target] = glyph
	glyph.recalcBounds(font['glyf'])
	# The left bearing has to be the outline's own left edge, or renderers shift the glyph.
	font['hmtx'][target] = (base['hmtx'][name][0], getattr(glyph, 'xMin', 0))
	for table in font['cmap'].tables:
		if table.format in (4, 12):
			table.cmap[codepoint] = target
for table in font['cmap'].tables:
	if table.format not in (4, 12):
		table.cmap = {}
font['cmap'].tables = [table for table in font['cmap'].tables if table.format in (4, 12)]
for table in ('fpgm', 'prep', 'cvt ', 'GSUB'):
	if table in font:
		del font[table]
font.save(os.path.join(HERE, 'codicon.ttf'))
print(f'kept {len(wanted)} icons, added {len([c for c in font.getBestCmap() if c not in wanted])}')
