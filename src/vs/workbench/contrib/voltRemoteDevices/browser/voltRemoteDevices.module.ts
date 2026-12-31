/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IVoltFeatureModule, IVoltFeatureModuleHost } from '../../voltCustomize/browser/voltFeatureModules.js';
import { IDevicesPage, IDevicesPageHost, IVoltRemoteDevicesModule, VoltConnectionKind } from '../common/voltRemoteDevices.js';
import { showAddDeviceModal } from './addDeviceModal.js';
import { DevicesPage } from './devicesPage.js';

/**
 * Volt Settings > Devices, as a module of the `volt.remote-devices` built-in extension. It
 * registers nothing: Settings asks it for the page. Pairing, tokens and tunnels stay core (the
 * agent server), so unloading it only takes the page away.
 */
class VoltRemoteDevicesModule implements IVoltFeatureModule, IVoltRemoteDevicesModule {

	activate(_host: IVoltFeatureModuleHost): void { }

	createDevicesPage(instantiationService: IInstantiationService, host: IDevicesPageHost): IDevicesPage {
		return new DevicesPage(instantiationService, host);
	}

	showAddDevice(instantiationService: IInstantiationService, container: HTMLElement, kind?: VoltConnectionKind, onPairedAndClosed?: () => void): void {
		let paired = false;
		showAddDeviceModal(container, instantiationService, {
			kind,
			onDidPair: () => { paired = true; },
			onDidClose: () => {
				if (paired) {
					onPairedAndClosed?.();
				}
			},
		});
	}
}

export const voltRemoteDevicesModule: IVoltFeatureModule & IVoltRemoteDevicesModule = new VoltRemoteDevicesModule();
