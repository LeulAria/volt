#---------------------------------------------------------------------------------------------
#  Copyright (c) Volt ADK. All rights reserved.
#  Licensed under the MIT License. See License.txt in the project root for license information.
#---------------------------------------------------------------------------------------------

"""Draws the dmg window's background: the site's hero (Axum at night) under the same pixel grid
getvolt.dev lays over it, an arrow from Volt to Applications and the install line.

Writes background.png (1x) and background@2x.png next to this file. The release does not run
this: it uses the committed PNGs, which dmgbuild joins into one HiDPI TIFF in the image.

    python3 -m pip install pillow
    python3 build/volt/release/dmg/background.py
"""

import math
import os
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..', '..', '..'))
HERO = os.path.join(ROOT, 'apps', 'docs', 'public', 'hero-backdrop.webp')

# Points; dmg-settings.py places the icons at these centers.
WIDTH, HEIGHT = 660, 420
APP_CENTER = (170, 190)
APPS_CENTER = (490, 190)
LABEL_Y = 352
LABEL = 'Drag Volt to Applications to install'
# Finder writes the icons' names in black under them (at text_size 13), whatever the appearance,
# so each name sits on a light plate: (center x, center y, width, height) in points.
NAME_PLATES = ((APP_CENTER[0], 265, 84, 22), (APPS_CENTER[0], 265, 124, 22))

# The crop of the 1672x941 hero: its tall obelisk stands between the two icons.
CROP_X, CROP_Y, CROP_W = 4, 80, 1036


def system_font(size: float, points: float, weight: int) -> ImageFont.FreeTypeFont:
	"""SF Pro (the site's and Volt's UI font) at `size` pixels, its optical size set for `points`."""
	for path in ('/System/Library/Fonts/SFNS.ttf', '/System/Library/Fonts/HelveticaNeue.ttc'):
		if os.path.exists(path):
			font = ImageFont.truetype(path, size=round(size))
			try:
				# SFNS axes in order: Width, Optical Size, GRAD, Weight.
				font.set_variation_by_axes([100, min(96, max(17, points)), 400, weight])
			except Exception:
				pass
			return font
	return ImageFont.load_default()


def photo(scale: int) -> Image.Image:
	hero = Image.open(HERO).convert('RGB')
	crop_h = CROP_W * HEIGHT / WIDTH
	box = (CROP_X, CROP_Y, CROP_X + CROP_W, round(CROP_Y + crop_h))
	image = hero.crop(box).resize((WIDTH * scale, HEIGHT * scale), Image.LANCZOS)
	# A little lift: the site shows it full screen; this window is small and the icons need room.
	return ImageEnhance.Brightness(image).enhance(1.08)


def pixel_grid(image: Image.Image, scale: int) -> Image.Image:
	"""getvolt.dev's .hero-pixels: 40% black over the photo, a 6px grid of 50% black lines."""
	overlay = Image.new('RGBA', image.size, (0, 0, 0, 0))
	draw = ImageDraw.Draw(overlay)
	draw.rectangle((0, 0, *image.size), fill=(0, 0, 0, round(0.30 * 255)))
	step = 6 * scale
	line = (0, 0, 0, round(0.42 * 255))
	for x in range(0, image.size[0], step):
		draw.rectangle((x, 0, x + max(1, scale // 2), image.size[1]), fill=line)
	for y in range(0, image.size[1], step):
		draw.rectangle((0, y, image.size[0], y + max(1, scale // 2)), fill=line)
	# Darker toward the bottom, where the install line sits.
	fade = Image.new('L', (1, image.size[1]))
	for y in range(image.size[1]):
		t = y / (image.size[1] - 1)
		fade.putpixel((0, y), round(max(0.0, t - 0.55) / 0.45 * 150))
	shade = Image.new('RGBA', image.size, (8, 10, 12, 255))
	shade.putalpha(fade.resize(image.size))
	return Image.alpha_composite(Image.alpha_composite(image.convert('RGBA'), overlay), shade)


def glow(image: Image.Image, center: tuple[float, float], radius: float, scale: int, alpha: int) -> Image.Image:
	"""A soft moonlit pool behind an icon so it lifts off the photo."""
	layer = Image.new('RGBA', image.size, (0, 0, 0, 0))
	draw = ImageDraw.Draw(layer)
	cx, cy = center[0] * scale, center[1] * scale
	r = radius * scale
	draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(255, 226, 186, alpha))
	layer = layer.filter(ImageFilter.GaussianBlur(r * 0.55))
	return Image.alpha_composite(image, layer)


def arrow(image: Image.Image, scale: int) -> Image.Image:
	"""A hand-drawn arc from Volt's icon to Applications, ending in an open arrowhead."""
	layer = Image.new('RGBA', image.size, (0, 0, 0, 0))
	draw = ImageDraw.Draw(layer)
	start = (APP_CENTER[0] + 74, APP_CENTER[1] - 30)
	end = (APPS_CENTER[0] - 80, APPS_CENTER[1] - 12)
	control = ((start[0] + end[0]) / 2, APP_CENTER[1] - 92)
	points = []
	steps = 90
	for i in range(steps + 1):
		t = i / steps
		x = (1 - t) ** 2 * start[0] + 2 * (1 - t) * t * control[0] + t ** 2 * end[0]
		y = (1 - t) ** 2 * start[1] + 2 * (1 - t) * t * control[1] + t ** 2 * end[1]
		points.append((x * scale, y * scale))
	width = round(3.2 * scale)
	draw.line(points, fill=(255, 255, 255, 235), width=width, joint='curve')
	for x, y in (points[0], points[-1]):
		r = width / 2
		draw.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, 235))
	# Arrowhead along the curve's last direction.
	(x1, y1), (x2, y2) = points[-4], points[-1]
	angle = math.atan2(y2 - y1, x2 - x1)
	head = 15 * scale
	for side in (-1, 1):
		a = angle + math.pi + side * 0.5
		tip = (x2 + head * math.cos(a), y2 + head * math.sin(a))
		draw.line([tip, (x2, y2)], fill=(255, 255, 255, 235), width=width)
		r = width / 2
		draw.ellipse((tip[0] - r, tip[1] - r, tip[0] + r, tip[1] + r), fill=(255, 255, 255, 235))
	shadow = layer.copy()
	shadow_alpha = shadow.getchannel('A').point(lambda v: round(v * 0.55))
	shadow = Image.new('RGBA', image.size, (0, 0, 0, 255))
	shadow.putalpha(shadow_alpha.filter(ImageFilter.GaussianBlur(4 * scale)))
	return Image.alpha_composite(Image.alpha_composite(image, shadow), layer)


def label(image: Image.Image, scale: int) -> Image.Image:
	layer = Image.new('RGBA', image.size, (0, 0, 0, 0))
	draw = ImageDraw.Draw(layer)
	font = system_font(17 * scale, 17, 590)
	box = draw.textbbox((0, 0), LABEL, font=font)
	x = (image.size[0] - (box[2] - box[0])) / 2 - box[0]
	y = LABEL_Y * scale - (box[3] - box[1]) / 2 - box[1]
	draw.text((x, y), LABEL, font=font, fill=(255, 255, 255, 245))
	shadow = Image.new('RGBA', image.size, (0, 0, 0, 255))
	shadow.putalpha(layer.getchannel('A').filter(ImageFilter.GaussianBlur(5 * scale)).point(lambda v: round(v * 0.8)))
	return Image.alpha_composite(Image.alpha_composite(image, shadow), layer)


def name_plates(image: Image.Image, scale: int) -> Image.Image:
	"""A light pill under each icon, so Finder's black icon names read on the night picture."""
	layer = Image.new('RGBA', image.size, (0, 0, 0, 0))
	draw = ImageDraw.Draw(layer)
	for cx, cy, w, h in NAME_PLATES:
		box = ((cx - w / 2) * scale, (cy - h / 2) * scale, (cx + w / 2) * scale, (cy + h / 2) * scale)
		draw.rounded_rectangle(box, radius=h / 2 * scale, fill=(242, 242, 244, 232))
	shadow = Image.new('RGBA', image.size, (0, 0, 0, 255))
	shadow.putalpha(layer.getchannel('A').filter(ImageFilter.GaussianBlur(4 * scale)).point(lambda v: round(v * 0.35)))
	return Image.alpha_composite(Image.alpha_composite(image, shadow), layer)


def render(scale: int) -> Image.Image:
	image = pixel_grid(photo(scale), scale)
	image = glow(image, APP_CENTER, 78, scale, 46)
	image = glow(image, APPS_CENTER, 78, scale, 46)
	image = arrow(image, scale)
	image = name_plates(image, scale)
	image = label(image, scale)
	return image.convert('RGB')


def main() -> None:
	if not os.path.exists(HERO):
		sys.exit(f'missing {HERO}')
	for scale, name in ((1, 'background.png'), (2, 'background@2x.png')):
		image = render(scale)
		image.save(os.path.join(HERE, name), dpi=(72 * scale, 72 * scale))
		print(f'wrote {name} {image.size[0]}x{image.size[1]}')


if __name__ == '__main__':
	main()
