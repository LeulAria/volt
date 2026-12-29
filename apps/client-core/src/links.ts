/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's own parser and builder for `volt://` links. It imports nothing, so the phone uses
// the same file instead of a copy (Metro watches its folder: apps/mobile/metro.config.js).
export * from '../../../src/vs/platform/voltLinks/common/voltLinks';
