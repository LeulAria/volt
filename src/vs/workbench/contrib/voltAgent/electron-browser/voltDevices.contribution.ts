/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltVoiceChatService, VOLT_VOICE_CHAT_CHANNEL_NAME } from '../../../../platform/voltVoiceChat/common/voltVoiceChat.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltCaptureService, VOLT_CAPTURE_CHANNEL_NAME } from '../../../../platform/voltCapture/common/voltCapture.js';
import { IVoltDevicesService, VOLT_DEVICES_CHANNEL_NAME } from '../../../../platform/voltDevices/common/voltDevices.js';
import { IVoltSpeechService, VOLT_SPEECH_CHANNEL_NAME } from '../../../../platform/voltSpeech/common/voltSpeech.js';
import { IVoltLocalVoiceService, VOLT_LOCAL_VOICE_CHANNEL_NAME } from '../../../../platform/voltLocalVoice/common/voltLocalVoice.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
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

export { OPEN_DEVICE_PREVIEW_COMMAND_ID } from '../browser/workspace/agentSurfaceMenu.js';

/**
 * A build from sources may compile Volt's native helpers at runtime and runs them unsigned (the
 * unsigned helpers developer mode, see helperIntegrity.ts). The status bar says so for as long as
 * the window runs; packaged builds run only the signed helpers in their bundle and show nothing.
 */
class VoltUnsignedHelpersBadge extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltUnsignedHelpersBadge';

	constructor(
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IStatusbarService statusbarService: IStatusbarService,
	) {
		super();
		if (environmentService.isBuilt) {
			return;
		}
		const text = localize('voltHelpers.unsigned', "Unsigned helpers");
		this._register(statusbarService.addEntry({
			name: text,
			text: `$(unverified) ${text}`,
			ariaLabel: text,
			tooltip: localize('voltHelpers.unsignedTooltip', "Developer mode: Volt runs from sources, so its native helpers (speech, desktop control) may be compiled here and are not signed. Packaged builds run only signed helpers from the app bundle, checked before every launch."),
			kind: 'warning',
		}, VoltUnsignedHelpersBadge.ID, StatusbarAlignment.LEFT, -1000));
	}
}

registerWorkbenchContribution2(VoltUnsignedHelpersBadge.ID, VoltUnsignedHelpersBadge, WorkbenchPhase.AfterRestored);
