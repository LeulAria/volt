/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The render helper: Volt's own Electron started by the agent server as a real main process (not
// as Node), so the browser workbench gets what the desktop's main process does with hidden windows:
// measuring and screenshotting pages, printing PDFs, drawing films. It has no window of its own,
// listens on no port, and talks to the agent server over the pipe it was started with.

/** Set (to `1`) in the helper's environment: `src/main.ts` then runs the helper instead of the app. */
export const VOLT_RENDER_HELPER_ENV = 'VOLT_RENDER_HELPER';
/** The helper's own Chromium profile folder (never the app's: both may run at once). */
export const VOLT_RENDER_HELPER_DATA_ENV = 'VOLT_RENDER_HELPER_DATA';

/** The helper's own channel: `busy` answers whether it has a page open. */
export const VOLT_RENDER_HELPER_CONTROL_CHANNEL = 'voltRenderHelper';
