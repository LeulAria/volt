/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { autoRunModelRef, resolveRunModelRef } from '../../../services/voltRuntime/common/models/modelAccess.js';
import type { VoltMode } from '../../../services/voltRuntime/common/modes.js';
import type { IAgentRuntimeService } from '../../../services/voltRuntime/common/runtime.js';
import { AGENT_DEFAULT_MODEL_SETTING } from './agentComposerSettings.js';

/**
 * The model a run Volt starts on its own gets (see `resolveRunModelRef` for the order), read from the
 * runtime and the settings as they are now. Undefined: no usable model is connected.
 */
export function runModelRef(
	runtime: Pick<IAgentRuntimeService, 'getActiveCatalogRef' | 'getTaskModels' | 'listCatalog'>,
	configurationService: Pick<IConfigurationService, 'getValue'>,
	run: { readonly explicit?: string; readonly chat?: string; readonly mode?: VoltMode },
): string | undefined {
	const catalog = runtime.listCatalog();
	return resolveRunModelRef({
		explicit: run.explicit,
		chat: run.chat,
		lastUsed: runtime.getActiveCatalogRef(),
		defaultModel: configurationService.getValue<string>(AGENT_DEFAULT_MODEL_SETTING) || undefined,
		auto: autoRunModelRef(run.mode ?? 'agent', runtime.getTaskModels(), catalog),
	}, catalog);
}
