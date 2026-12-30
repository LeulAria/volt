/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { slackChannel } from './channels/slack.js';
import { telegramChannel } from './channels/telegram.js';
import { CHAT_APP_PROVIDERS } from './chatAppProviders.js';
import { IVoltChannelProvider } from './voltChannels.js';

/** Every chat app Volt can connect, in the order Settings lists them. A new app is one import and one line. */
export const VOLT_CHANNEL_PROVIDERS: readonly IVoltChannelProvider[] = [
	telegramChannel,
	slackChannel,
	...CHAT_APP_PROVIDERS,
];

export function channelProvider(kind: string): IVoltChannelProvider | undefined {
	return VOLT_CHANNEL_PROVIDERS.find(provider => provider.descriptor.kind === kind);
}
