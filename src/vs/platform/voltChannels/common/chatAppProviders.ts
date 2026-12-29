/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { blueskyChannelProvider } from './channels/bluesky.js';
import { discordChannelProvider } from './channels/discord.js';
import { gmailChannelProvider } from './channels/gmail.js';
import { googleChatChannelProvider } from './channels/googlechat.js';
import { iMessageChannelProvider } from './channels/imessage.js';
import { ircChannelProvider } from './channels/irc.js';
import { lineChannelProvider } from './channels/line.js';
import { mastodonChannelProvider } from './channels/mastodon.js';
import { matrixChannelProvider } from './channels/matrix.js';
import { mattermostChannelProvider } from './channels/mattermost.js';
import { messengerChannelProvider } from './channels/messenger.js';
import { ntfyChannelProvider } from './channels/ntfy.js';
import { rocketChatChannelProvider } from './channels/rocketchat.js';
import { signalChannelProvider } from './channels/signal.js';
import { teamsChannelProvider } from './channels/teams.js';
import { twitchChannelProvider } from './channels/twitch.js';
import { whatsAppChannelProvider } from './channels/whatsapp.js';
import { zulipChannelProvider } from './channels/zulip.js';
import { IVoltChannelProvider } from './voltChannels.js';

/** Every chat app besides Telegram and Slack, in the order they are offered. */
export const CHAT_APP_PROVIDERS: readonly IVoltChannelProvider[] = [
	discordChannelProvider,
	gmailChannelProvider,
	whatsAppChannelProvider,
	teamsChannelProvider,
	googleChatChannelProvider,
	signalChannelProvider,
	matrixChannelProvider,
	mattermostChannelProvider,
	zulipChannelProvider,
	rocketChatChannelProvider,
	lineChannelProvider,
	messengerChannelProvider,
	ircChannelProvider,
	twitchChannelProvider,
	mastodonChannelProvider,
	blueskyChannelProvider,
	ntfyChannelProvider,
	iMessageChannelProvider,
];
