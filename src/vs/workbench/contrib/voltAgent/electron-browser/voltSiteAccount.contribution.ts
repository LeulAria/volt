/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IVoltAgentServerMainService } from '../../../../platform/voltAgentServer/common/agentServerService.js';
import { IVoltSiteAccountMainService, IVoltSiteAccountService, VOLT_SITE_ACCOUNT_CHANNEL_NAME, VOLT_SITE_CONNECT_COMMAND_ID, VOLT_SITE_DEFAULT_URL, VOLT_SITE_URL_SETTING, VoltSiteAccountClient } from '../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ensureServerMode } from './agentServerClient.contribution.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'volt.account',
	title: localize('voltAccount', "Volt Account"),
	type: 'object',
	properties: {
		[VOLT_SITE_URL_SETTING]: {
			type: 'string',
			default: VOLT_SITE_DEFAULT_URL,
			scope: ConfigurationScope.APPLICATION,
			description: localize('voltAccount.siteUrl', "The Volt website this computer signs in to, so your phone or any browser can reach it over a direct, encrypted link. Change it only to test a local copy of the site (for example http://localhost:3000)."),
		},
	},
});

/** The account over the main process's channel. */
class DesktopVoltSiteAccountService extends VoltSiteAccountClient {
	constructor(@IMainProcessService mainProcessService: IMainProcessService) {
		super(ProxyChannel.toService<IVoltSiteAccountMainService>(mainProcessService.getChannel(VOLT_SITE_ACCOUNT_CHANNEL_NAME)));
	}
}

registerSingleton(IVoltSiteAccountService, DesktopVoltSiteAccountService, InstantiationType.Delayed);

/**
 * After a sign-in: devices reach this computer through the agent server, so turn it on when it is
 * off (asks, then restarts Volt), start it, then the bridge. Resolves whether the bridge could start.
 */
CommandsRegistry.registerCommand(VOLT_SITE_CONNECT_COMMAND_ID, async (accessor): Promise<boolean> => {
	const configurationService = accessor.get(IConfigurationService);
	const dialogs = accessor.get(IDialogService);
	const host = accessor.get(IHostService);
	const mainService = accessor.get(IVoltAgentServerMainService);
	const account = accessor.get(IVoltSiteAccountService);
	if (!await ensureServerMode(configurationService, dialogs, host)) {
		return false;
	}
	await mainService.ensureRunning();
	await account.startBridge();
	return true;
}, 'internal');
