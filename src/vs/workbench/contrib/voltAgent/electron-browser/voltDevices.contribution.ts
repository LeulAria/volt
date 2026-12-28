/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltVoiceChatService, VOLT_VOICE_CHAT_CHANNEL_NAME } from '../../../../platform/voltVoiceChat/common/voltVoiceChat.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltCaptureService, VOLT_CAPTURE_CHANNEL_NAME } from '../../../../platform/voltCapture/common/voltCapture.js';
import { IVoltDevicesService, VOLT_DEVICES_CHANNEL_NAME } from '../../../../platform/voltDevices/common/voltDevices.js';
import { IVoltSpeechService, VOLT_SPEECH_CHANNEL_NAME } from '../../../../platform/voltSpeech/common/voltSpeech.js';
import { IVoltLocalVoiceService, VOLT_LOCAL_VOICE_CHANNEL_NAME } from '../../../../platform/voltLocalVoice/common/voltLocalVoice.js';
import '../browser/preview/browserCookieImport.js';
import '../browser/workspace/agentWorkspaceContext.js';
import './voltWindowCapture.js';

registerMainProcessRemoteService(IVoltDevicesService, VOLT_DEVICES_CHANNEL_NAME);
registerMainProcessRemoteService(IVoltCaptureService, VOLT_CAPTURE_CHANNEL_NAME);
// The desktop engines can always try: `isAvailable` is answered here, not sent to a main process that has no such method.
registerMainProcessRemoteService(IVoltSpeechService, VOLT_SPEECH_CHANNEL_NAME, { proxyOptions: { properties: new Map([['isAvailable', undefined]]) } });
registerMainProcessRemoteService(IVoltVoiceChatService, VOLT_VOICE_CHAT_CHANNEL_NAME);
registerMainProcessRemoteService(IVoltLocalVoiceService, VOLT_LOCAL_VOICE_CHANNEL_NAME);

// The device preview, its settings and the agents' device_* tools: shared with the workbench in a browser.
import '../browser/devices/agentDevices.contribution.js';
// The "Unsigned helpers" status bar notice of a build from sources: shared too.
import '../browser/devices/voltUnsignedHelpersBadge.js';

export { OPEN_DEVICE_PREVIEW_COMMAND_ID } from '../browser/workspace/agentSurfaceMenu.js';
