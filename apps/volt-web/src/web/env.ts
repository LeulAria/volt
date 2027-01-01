/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Where this build of the page runs, set by scripts/build-web.mjs:
//
//   Volt Web (`npm run build`)        the page at `/`, the control plane at `/api`, Volt's own UI for a computer
//   getvolt.dev (`npm run build:site`) the page at `/connect`, the control plane at `/p2p/api`, the
//                                      computer's real workbench in a frame (served over the peer connection)

declare const __VOLT_SITE__: boolean;
declare const __VOLT_API_BASE__: string;
declare const __VOLT_APP_PATH__: string;

/** Built for getvolt.dev. */
export const SITE: boolean = __VOLT_SITE__;
/** The control plane's base path on this origin (`/p2p` on the site, `''` on a Volt Web server). */
export const API_BASE: string = __VOLT_API_BASE__;
/** The page's own path (`/connect` on the site, `''` on a Volt Web server); its files are under it. */
export const APP_PATH: string = __VOLT_APP_PATH__;
