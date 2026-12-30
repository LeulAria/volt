/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ChannelFatalError, IChannelPart, VoltChannelBase } from '../channelKit.js';
import { IVoltChannelIO, IVoltChannelProvider, IVoltChannelSent } from '../voltChannels.js';

const REASON = localize('voltChannels.imessage.unavailable', "Apple has no public way for an app to receive iMessages: Messages can only be scripted to send, and reading its private database needs Full Disk Access and breaks with macOS updates. Use another app, such as Signal or Telegram.");

/** Listed so people find the reason. It never connects. */
class IMessageChannel extends VoltChannelBase {
	constructor(io: IVoltChannelIO) {
		super('imessage', 'iMessage', io, { maxLength: 1000 });
	}

	protected async run(): Promise<void> {
		throw new ChannelFatalError(REASON);
	}

	protected async post(_part: IChannelPart): Promise<IVoltChannelSent> {
		throw new Error(REASON);
	}
}

export const iMessageChannelProvider: IVoltChannelProvider = {
	descriptor: {
		kind: 'imessage',
		label: 'iMessage',
		description: localize('voltChannels.imessage.description', "Not available: Apple offers no public way to receive messages."),
		transport: 'outbound',
		fields: [],
		capabilities: { edit: false, buttons: false, threads: false, maxLength: 1000 },
		docs: '/docs/tools/chat-apps/imessage',
		preview: true,
		unavailable: REASON,
	},
	create: (_values, io) => new IMessageChannel(io),
};
