/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isVoltCompact } from '../../../../../base/browser/ui/voltMobile/voltViewport.js';

/** A row of a list in the chat's side toolbar, under a mouse. */
const DOCK_LIST_ROW_HEIGHT = 26;
/** The same row in the phone's sheet: as tall as the sheet's other rows (voltMobileWorkbench.css). */
const DOCK_LIST_ROW_HEIGHT_PHONE = 52;

/**
 * The height of a row in one of the side toolbar's lists (a ticket's chats and "Spin off a chat",
 * a chat's other pull requests). On a phone the toolbar is a sheet, and a list's rows are as tall
 * as the rows around them. Read when the rows are drawn: a list draws them again when the toolbar
 * opens (`layout()` on its control).
 */
export function dockListRowHeight(): number {
	return isVoltCompact() ? DOCK_LIST_ROW_HEIGHT_PHONE : DOCK_LIST_ROW_HEIGHT;
}
