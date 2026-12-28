/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's Open in New Window: a native window, whose scope the main process holds ready.
// The commands and the one-window-per-chat rules are shared with Volt in a browser
// (browser/window/agentOpenInNewWindow.ts).

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IVoltWindowScopesService, KEEP_NEXT_WINDOW_READY_SETTING } from '../../../../platform/voltWindowScope/common/voltWindowScope.js';
import { setVoltNewWindowOpener } from '../browser/window/agentOpenInNewWindow.js';

setVoltNewWindowOpener(async (accessor, start, prepare) => {
	const scopes = accessor.get(IVoltWindowScopesService);
	const nativeHostService = accessor.get(INativeHostService);
	await prepare?.();
	await scopes.prepareWindow(start);
	await nativeHostService.openWindow({ forceReuseWindow: false });
});

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'volt.window',
	title: localize('voltWindow.configTitle', "Windows"),
	type: 'object',
	properties: {
		[KEEP_NEXT_WINDOW_READY_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('voltWindow.keepNextWindowReady', "Keeps the next window loaded out of sight, so New Window and Open in New Window show at once. Uses the memory of one more window."),
		},
	},
});
