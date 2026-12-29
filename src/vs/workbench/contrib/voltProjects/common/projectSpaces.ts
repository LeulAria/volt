/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The model lives with the runtime: services cannot import from contrib, and the agent server reads it too.
export * from '../../../services/voltRuntime/common/projectSpaces.js';
