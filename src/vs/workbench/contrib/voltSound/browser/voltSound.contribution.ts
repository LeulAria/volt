/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { SOUNDSCAPES } from '../common/soundIdentity.js';
import { MUTE_SOUND_COMMAND_ID, NEXT_SOUNDSCAPE_COMMAND_ID, SOUND_MUTED_SETTING, SOUND_SOUNDSCAPE_SETTING, TOGGLE_SOUND_COMMAND_ID } from '../common/voltSoundSettings.js';
import { SoundPlayerContribution } from './soundPlayer.js';
import { IVoltSoundService, VoltSoundService } from './soundService.js';

registerSingleton(IVoltSoundService, VoltSoundService, InstantiationType.Delayed);

/** The player, and through it the engine, once the window is up. Automated tests stay silent. */
class SoundStarter extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltSound';

	constructor(@IInstantiationService instantiationService: IInstantiationService, @IWorkbenchEnvironmentService environment: IWorkbenchEnvironmentService) {
		super();
		if (!environment.enableSmokeTestDriver && !environment.extensionTestsLocationURI) {
			this._register(instantiationService.createInstance(SoundPlayerContribution));
		}
	}
}
registerWorkbenchContribution2(SoundStarter.ID, SoundStarter, WorkbenchPhase.Eventually);

registerAction2(class extends Action2 {
	constructor() { super({ id: TOGGLE_SOUND_COMMAND_ID, visibility: 'internal', title: localize2('voltSound.toggle', "Play or Pause Sound"), category: Categories.View, f1: true }); }
	run(accessor: ServicesAccessor): void {
		const sound = accessor.get(IVoltSoundService);
		sound.setEnabled(!sound.enabled);
	}
});

registerAction2(class extends Action2 {
	constructor() { super({ id: MUTE_SOUND_COMMAND_ID, visibility: 'internal', title: localize2('voltSound.toggleMute', "Mute or Unmute Sound"), category: Categories.View, f1: true }); }
	run(accessor: ServicesAccessor): void {
		void accessor.get(IVoltSoundService).set(SOUND_MUTED_SETTING, accessor.get(IConfigurationService).getValue(SOUND_MUTED_SETTING) !== true);
	}
});

registerAction2(class extends Action2 {
	constructor() { super({ id: NEXT_SOUNDSCAPE_COMMAND_ID, visibility: 'internal', title: localize2('voltSound.next', "Next Soundscape"), category: Categories.View, f1: true }); }
	run(accessor: ServicesAccessor): void {
		const at = SOUNDSCAPES.findIndex(scape => scape.id === accessor.get(IConfigurationService).getValue(SOUND_SOUNDSCAPE_SETTING));
		void accessor.get(IVoltSoundService).set(SOUND_SOUNDSCAPE_SETTING, SOUNDSCAPES[(at + 1) % SOUNDSCAPES.length].id);
	}
});
