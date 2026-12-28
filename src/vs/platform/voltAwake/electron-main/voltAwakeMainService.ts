/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { app, BrowserWindow, powerMonitor, powerSaveBlocker, type WebContents } from 'electron';
import { Emitter } from '../../../base/common/event.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { AwakeThermalState } from '../common/voltAwake.js';
import { createLidBackend, IAwakePowerHost, toThermal, VoltAwakeService } from '../node/voltAwakeService.js';

/** The power source and heat from Electron's powerMonitor; idle sleep held off with its powerSaveBlocker. */
class ElectronPowerHost implements IAwakePowerHost {

	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;

	private thermalState: AwakeThermalState = readThermal();
	private blockerId: number | undefined;

	private readonly onPower = () => this._onDidChange.fire();
	private readonly onThermal = (details: { state?: string }) => {
		this.thermalState = toThermal(details?.state);
		this._onDidChange.fire();
	};

	constructor() {
		powerMonitor.on('on-ac', this.onPower);
		powerMonitor.on('on-battery', this.onPower);
		powerMonitor.on('thermal-state-change', this.onThermal);
	}

	isOnBattery(): boolean {
		return powerMonitor.isOnBatteryPower();
	}

	thermal(): AwakeThermalState {
		return this.thermalState;
	}

	setIdleBlocker(on: boolean): void {
		if (on && this.blockerId === undefined) {
			this.blockerId = powerSaveBlocker.start('prevent-app-suspension');
		} else if (!on && this.blockerId !== undefined) {
			powerSaveBlocker.stop(this.blockerId);
			this.blockerId = undefined;
		}
	}

	dispose(): void {
		powerMonitor.off('on-ac', this.onPower);
		powerMonitor.off('on-battery', this.onPower);
		powerMonitor.off('thermal-state-change', this.onThermal);
		this._onDidChange.dispose();
	}
}

/**
 * Lid-Closed Mode in the app's main process: every window reports its busy chats, and a window that closes or whose
 * renderer goes stops counting. The deciding and the holding are {@link VoltAwakeService}'s, shared with the agent server.
 */
export class VoltAwakeMainService extends VoltAwakeService {

	constructor(
		@ILogService logService: ILogService,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
	) {
		super(new ElectronPowerHost(), logService, createLidBackend(logService, 'volt'));

		const watch = (win: BrowserWindow) => {
			const id = win.id;
			win.once('closed', () => this.dropWindow(id));
		};
		BrowserWindow.getAllWindows().forEach(watch);
		const onCreated = (_event: unknown, win: BrowserWindow) => watch(win);
		const onGone = (_event: unknown, contents: WebContents) => {
			const win = BrowserWindow.fromWebContents(contents);
			if (win) {
				this.dropWindow(win.id);
			}
		};
		app.on('browser-window-created', onCreated);
		app.on('render-process-gone', onGone);
		this._register(toDisposable(() => {
			app.off('browser-window-created', onCreated);
			app.off('render-process-gone', onGone);
		}));

		this._register(lifecycleMainService.onWillShutdown(e => e.join('voltAwake', this.releaseAll())));
	}
}

function readThermal(): AwakeThermalState {
	try {
		return toThermal(powerMonitor.getCurrentThermalState());
	} catch {
		return 'unknown';
	}
}
