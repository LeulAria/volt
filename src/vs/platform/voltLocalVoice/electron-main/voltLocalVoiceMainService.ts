/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { net } from 'electron';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Client as MessagePortClient } from '../../../base/parts/ipc/electron-main/ipc.mp.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { NullTelemetryService } from '../../telemetry/common/telemetryUtils.js';
import { UtilityProcess } from '../../utilityProcess/electron-main/utilityProcess.js';
import { ILocalVoiceWorker, LOCAL_VOICE_WORKER_CHANNEL } from '../common/voltLocalVoice.js';
import { ILocalVoiceEngine, ILocalVoiceHost, LOCAL_VOICE_WORKER_ENTRY, VoltLocalVoiceService } from '../node/voltLocalVoiceService.js';

export { assertIntegrity } from '../node/voltLocalVoiceService.js';

/** The desktop's side of the local voices: Electron's network stack, and the engine in a utility process. */
function electronHost(lifecycleMainService: ILifecycleMainService, logService: ILogService): ILocalVoiceHost {
	return {
		fetch: (url, signal) => net.fetch(url, { signal }),
		startEngine: (env): ILocalVoiceEngine => {
			const store = new DisposableStore();
			const utilityProcess = store.add(new UtilityProcess(logService, NullTelemetryService, lifecycleMainService));
			utilityProcess.start({
				type: 'voltLocalVoice',
				name: 'volt-local-voice',
				entryPoint: LOCAL_VOICE_WORKER_ENTRY,
				// The addon is signed by its makers, not by Volt.
				allowLoadingUnsignedLibraries: true,
				env,
			});
			const client = store.add(new MessagePortClient(utilityProcess.connect(), 'voltLocalVoice'));
			const onDidExit = store.add(new Emitter<string>());
			store.add(utilityProcess.onExit(event => onDidExit.fire(`exited with code ${event.code}`)));
			store.add(utilityProcess.onCrash(event => onDidExit.fire(`crashed (${event.reason})`)));
			store.add(utilityProcess.onStderr(text => logService.info(`[local voice] ${text.trimEnd()}`)));
			store.add(utilityProcess.onStdout(text => logService.info(`[local voice] ${text.trimEnd()}`)));
			return {
				service: ProxyChannel.toService<ILocalVoiceWorker>(client.getChannel(LOCAL_VOICE_WORKER_CHANNEL)),
				onDidExit: onDidExit.event,
				dispose: () => {
					utilityProcess.kill();
					store.dispose();
				},
			};
		},
	};
}

/** The local voices in the desktop's main process. What it does is in {@link VoltLocalVoiceService}, which the agent server runs too. */
export class VoltLocalVoiceMainService extends VoltLocalVoiceService {

	constructor(
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@ILogService logService: ILogService,
	) {
		super(electronHost(lifecycleMainService, logService), logService);
	}
}
