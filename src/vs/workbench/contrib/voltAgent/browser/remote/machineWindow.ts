/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { machineIdOfAuthority } from '../../../../../platform/voltCloud/common/voltCloud.js';

/**
 * A machine window (remote authority `volt-machine+<id>`) is connected to a cloud machine the way a
 * VS Code remote window is to its host: its chats run on the machine, and the folders they name
 * (`file:///home/volt/work`) are the machine's, which this window reads as
 * `vscode-remote://volt-machine+<id>/home/volt/work`.
 */
export function isMachineWindow(remoteAuthority: string | undefined): boolean {
	return !!machineIdOfAuthority(remoteAuthority);
}

/** A folder a chat names, as this window's Explorer, editors and terminals reach it. */
export function toWindowFolder(folder: URI | undefined, remoteAuthority: string | undefined): URI | undefined {
	if (!folder || folder.scheme !== Schemas.file || !isMachineWindow(remoteAuthority) || !remoteAuthority) {
		return folder;
	}
	return folder.with({ scheme: Schemas.vscodeRemote, authority: remoteAuthority });
}
