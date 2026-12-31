#---------------------------------------------------------------------------------------------
#  Copyright (c) Volt ADK. All rights reserved.
#  Licensed under the MIT License. See License.txt in the project root for license information.
#---------------------------------------------------------------------------------------------

# dmgbuild settings for Volt's dmg: the app and an Applications link over background.png
# (dmgbuild pairs it with background@2x.png; background.py draws both; the icon centers here match the arrow in it).
#   python3 -m dmgbuild -s settings.py -D app=/path/Volt.app -D background=<this dir>/background.png "Volt" out.dmg
# `defines` is dmgbuild's: the -D values (it runs this file without __file__, so the path comes in).

import os.path

app = defines['app']  # noqa: F821 (dmgbuild supplies it)
app_name = os.path.basename(app)

format = 'ULMO'
filesystem = 'HFS+'
files = [app]
symlinks = {'Applications': '/Applications'}
hide_extensions = [app_name]

background = defines['background']  # noqa: F821
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False

# The background is 660x420 points; the window's origin is where it first opens on screen.
window_rect = ((200, 160), (660, 420))
default_view = 'icon-view'
icon_size = 112
text_size = 13
icon_locations = {
	app_name: (170, 190),
	'Applications': (490, 190),
}
