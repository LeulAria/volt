/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { app, BrowserWindow } from 'electron';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { IServerChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Server } from '../../../base/parts/ipc/node/ipc.cp.js';
import { ConsoleLogger } from '../../log/common/log.js';
import { LogService } from '../../log/common/logService.js';
import { VOLT_MOTION_CHANNEL_NAME } from '../../voltMotion/common/voltMotion.js';
import { VoltMotionMainService } from '../../voltMotion/electron-main/voltMotionMainService.js';
import { VOLT_VISUAL_PREVIEW_CHANNEL_NAME } from '../../voltVisualPreview/common/voltVisualPreview.js';
import { VoltVisualPreviewMainService } from '../../voltVisualPreview/electron-main/voltVisualPreviewMainService.js';
import { VOLT_RENDER_HELPER_CONTROL_CHANNEL, VOLT_RENDER_HELPER_DATA_ENV } from '../common/voltRenderHelper.js';

/**
 * The agent server's render helper (see common/voltRenderHelper.ts): the desktop main process's
 * page and film services, unchanged, in an Electron of their own with no window. `src/main.ts`
 * calls it once Electron is ready, having set what must be set before that (the profile folder
 * from --user-data-dir, the switches for a machine with no screen).
 */
export async function runRenderHelper(): Promise<void> {
	const dataDir = process.env[VOLT_RENDER_HELPER_DATA_ENV];
	if (!dataDir || typeof process.send !== 'function') {
		// Only the agent server starts it, with a pipe to answer on.
		app.exit(64);
		return;
	}
	// No menu, no Dock icon, and closing its last hidden window is not quitting.
	app.dock?.hide();
	app.on('window-all-closed', () => { /* stays for the next page */ });
	// The agent server went away: so does this.
	process.on('disconnect', () => app.exit(0));

	const store = new DisposableStore();
	const logService = store.add(new LogService(new ConsoleLogger()));
	const server = store.add(new Server('voltRenderHelper'));
	const preview = new VoltVisualPreviewMainService(logService);
	server.registerChannel(VOLT_VISUAL_PREVIEW_CHANNEL_NAME, ProxyChannel.fromService(preview, store));
	// The film server remembers its port and folders here, so a film open in a tab survives a restart.
	const motion = store.add(new VoltMotionMainService(logService, { userDataPath: dataDir }));
	server.registerChannel(VOLT_MOTION_CHANNEL_NAME, ProxyChannel.fromService(motion, store));
	const control: IServerChannel<string> = {
		call: async <T>(_ctx: string, command: string): Promise<T> => {
			if (command === 'busy') {
				return (BrowserWindow.getAllWindows().length > 0) as T;
			}
			throw new Error(`Unknown command ${command}`);
		},
		listen: (_ctx: string, event: string) => {
			throw new Error(`Unknown event ${event}`);
		},
	};
	server.registerChannel(VOLT_RENDER_HELPER_CONTROL_CHANNEL, control);
	logService.info(`[volt render helper] ready (pid ${process.pid}, profile ${app.getPath('userData')})`);
}
