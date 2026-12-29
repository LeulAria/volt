/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { buildVoltOpenUrl, isSafeVoltLinkPath, VOLT_LINK_SCHEMES, VoltLinkScheme, VoltLinkTarget } from '../../../../../platform/voltLinks/common/voltLinks.js';
import { agentServerEnabled, IAgentServerClientService } from '../../../../services/voltAgentServer/common/agentServerClient.js';

/** Copies the link to a chat: the argument is the chat's id, else the chat on screen. */
export const COPY_CHAT_LINK_COMMAND_ID = 'voltAgent.copyChatLink';
/** Opens a `volt://` link from inside Volt. */
export const OPEN_VOLT_LINK_COMMAND_ID = 'voltAgent.openLink';

/** The server answers at once when it is up; a link never waits longer for its name. */
const ENVIRONMENT_TIMEOUT_MS = 3000;

let environment: string | undefined;

/** This computer, as links name it; undefined without an agent server (its links open wherever they are clicked). */
export async function ownEnvironmentId(accessor: ServicesAccessor): Promise<string | undefined> {
	if (environment || !agentServerEnabled(accessor.get(IConfigurationService))) {
		return environment;
	}
	const info = accessor.get(IAgentServerClientService).call<{ readonly environmentId?: string }>('server.info').catch(() => undefined);
	environment = (await Promise.race([info, timeout(ENVIRONMENT_TIMEOUT_MS)]))?.environmentId;
	return environment;
}

/** The scheme that opens this release channel. */
export function voltLinkScheme(productService: IProductService): VoltLinkScheme {
	return VOLT_LINK_SCHEMES.find(scheme => scheme === productService.urlProtocol) ?? 'volt';
}

/** Copies the link chat apps can send. */
export async function copyVoltLink(accessor: ServicesAccessor, target: VoltLinkTarget): Promise<void> {
	const clipboard = accessor.get(IClipboardService);
	const scheme = voltLinkScheme(accessor.get(IProductService));
	const env = await ownEnvironmentId(accessor);
	await clipboard.writeText(buildVoltOpenUrl({ ...target, ...(env ? { env } : {}) }, scheme));
}

/** `resource` as a link writes it: inside `root`, or undefined when it is not. */
export function voltLinkPath(root: URI | undefined, resource: URI): string | undefined {
	const path = root && relativePath(root, resource);
	return path && isSafeVoltLinkPath(path) ? path : undefined;
}
