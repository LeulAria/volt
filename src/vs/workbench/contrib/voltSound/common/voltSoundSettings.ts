/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { DEFAULT_SOUNDSCAPE, SoundscapeId, SOUNDSCAPES } from './soundIdentity.js';
import { SoundScene } from './soundDirector.js';

export const SOUND_ENABLED_SETTING = 'volt.sound.enabled';
export const SOUND_VOLUME_SETTING = 'volt.sound.volume';
export const SOUND_CUES_SETTING = 'volt.sound.cueVolume';
export const SOUND_MUTED_SETTING = 'volt.sound.muted';
export const SOUND_SOUNDSCAPE_SETTING = 'volt.sound.soundscape';
export const SOUND_SOURCE_SETTING = 'volt.sound.source';
export const SOUND_REST_SETTING = 'volt.sound.restAfterMinutes';
export const SOUND_DUCK_SETTING = 'volt.sound.quietForVoices';

export const TOGGLE_SOUND_COMMAND_ID = 'volt.sound.toggle';
export const MUTE_SOUND_COMMAND_ID = 'volt.sound.toggleMute';
export const NEXT_SOUNDSCAPE_COMMAND_ID = 'volt.sound.nextSoundscape';

export const SOUNDSCAPE_LABELS: Readonly<Record<SoundscapeId, { readonly label: string; readonly description: string }>> = {
	daylight: { label: localize('voltSound.daylight', "Daylight"), description: localize('voltSound.daylight.desc', "Felt piano over warm pads.") },
	dusk: { label: localize('voltSound.dusk', "Dusk"), description: localize('voltSound.dusk.desc', "Lower and darker, with slow strings.") },
	openAir: { label: localize('voltSound.openAir', "Open Air"), description: localize('voltSound.openAir.desc', "Moving air, bowed glass and a little piano.") },
	deepFocus: { label: localize('voltSound.deepFocus', "Deep Focus"), description: localize('voltSound.deepFocus.desc', "Pads and a soft pulse. No melody.") },
	cinema: { label: localize('voltSound.cinema', "Cinema"), description: localize('voltSound.cinema.desc', "Strings to the front, wide and slow.") },
};

export const SCENE_LABELS: Readonly<Record<SoundScene, string>> = {
	idle: localize('voltSound.scene.idle', "At rest"),
	thinking: localize('voltSound.scene.thinking', "Thinking"),
	exploring: localize('voltSound.scene.exploring', "Reading"),
	writing: localize('voltSound.scene.writing', "Writing"),
	executing: localize('voltSound.scene.executing', "Running commands"),
	browsing: localize('voltSound.scene.browsing', "Browsing"),
	parallel: localize('voltSound.scene.parallel', "Working in parallel"),
	longRunning: localize('voltSound.scene.longRunning', "A long run"),
	resolving: localize('voltSound.scene.resolving', "Finished"),
	trouble: localize('voltSound.scene.trouble', "Something failed"),
	waiting: localize('voltSound.scene.waiting', "Waiting for you"),
};

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	id: 'voltSound',
	title: localize('voltSound.settingsTitle', "Sound"),
	type: 'object',
	properties: {
		[SOUND_ENABLED_SETTING]: { type: 'boolean', default: true, description: localize('voltSound.enabled', "Play Volt's soundscape. It follows what your agents do. Play and pause in the title bar's player change this.") },
		[SOUND_VOLUME_SETTING]: { type: 'number', default: 50, minimum: 0, maximum: 100, description: localize('voltSound.volume', "How loud the music is.") },
		[SOUND_CUES_SETTING]: { type: 'number', default: 60, minimum: 0, maximum: 100, description: localize('voltSound.cues', "How loud the three cues are: an agent needs you, a turn finished, a turn failed. 0 turns them off.") },
		[SOUND_MUTED_SETTING]: { type: 'boolean', default: false, description: localize('voltSound.muted', "Mute the music and the cues, keeping their volumes.") },
		[SOUND_SOUNDSCAPE_SETTING]: {
			type: 'string', default: DEFAULT_SOUNDSCAPE, enum: SOUNDSCAPES.map(scape => scape.id),
			enumItemLabels: SOUNDSCAPES.map(scape => SOUNDSCAPE_LABELS[scape.id].label), enumDescriptions: SOUNDSCAPES.map(scape => SOUNDSCAPE_LABELS[scape.id].description),
			description: localize('voltSound.soundscape', "The soundscape chats play unless they have one of their own."),
		},
		[SOUND_SOURCE_SETTING]: {
			type: 'string', default: 'procedural', enum: ['procedural', 'library', 'ai'],
			enumDescriptions: [
				localize('voltSound.source.procedural', "Composed and played on this computer as you work. Never repeats, needs no network."),
				localize('voltSound.source.library', "Audio files you added in Settings > Sound."),
				localize('voltSound.source.ai', "Tracks you generated in Settings > Sound."),
			],
			description: localize('voltSound.source', "Where the music comes from. Without usable tracks, Volt composes it."),
		},
		[SOUND_REST_SETTING]: { type: 'number', default: 10, minimum: 0, maximum: 240, description: localize('voltSound.rest', "Minutes without a running agent after which the music fades out until the next one starts. 0 keeps it playing.") },
		[SOUND_DUCK_SETTING]: { type: 'boolean', default: true, description: localize('voltSound.duck', "Lower the music while Volt reads aloud or a video plays, and stop it while you dictate or are in a voice call.") },
	},
});
