/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/voltSound.css';
import { $, append, getWindow } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';
import { createVoltDropdown } from '../../voltAgent/browser/ui/dropdown/voltDropdown.js';
import { IVoltSettingsPageKit } from '../../voltCustomize/browser/voltFeatureModules.js';
import { SOUNDSCAPES, SoundscapeId } from '../common/soundIdentity.js';
import { generationCost, ISoundAsset, ISoundLogEntry, SoundLogKind, SoundSourceKind } from '../common/soundLedger.js';
import { SoundCueKind } from '../common/soundScore.js';
import { SOUND_CUES_SETTING, SOUND_DUCK_SETTING, SOUND_MUTED_SETTING, SOUND_REST_SETTING, SOUND_SOUNDSCAPE_SETTING, SOUND_SOURCE_SETTING, SOUND_VOLUME_SETTING, SOUNDSCAPE_LABELS } from '../common/voltSoundSettings.js';
import { createSoundSlider, settled } from './soundPlayer.js';
import { SOUND_FILE_EXTENSIONS } from './soundAssets.js';
import { DEFAULT_MUSIC_PROMPT, IMusicProvider, MUSIC_PROVIDERS } from './soundProviders.js';
import { IVoltSoundService } from './soundService.js';

interface ILine {
	readonly id: string;
	readonly icon: ThemeIcon;
	readonly main: string;
	readonly more: string;
	readonly asset?: ISoundAsset;
}

const LINE_HEIGHT = 30;

class LineDelegate implements IListVirtualDelegate<ILine> {
	getHeight(): number { return LINE_HEIGHT; }
	getTemplateId(): string { return 'line'; }
}

class LineRenderer implements IListRenderer<ILine, { readonly icon: HTMLElement; readonly main: HTMLElement; readonly more: HTMLElement }> {
	readonly templateId = 'line';
	renderTemplate(container: HTMLElement) {
		const row = append(container, $('.volt-sound-settings-row'));
		return { icon: append(row, $('span.volt-sound-agent-icon')), main: append(row, $('span.volt-sound-settings-main')), more: append(row, $('span.volt-sound-settings-more')) };
	}
	renderElement(line: ILine, _index: number, template: ReturnType<LineRenderer['renderTemplate']>): void {
		template.icon.replaceChildren(renderIcon(line.icon));
		template.main.textContent = line.main;
		template.more.textContent = line.more;
	}
	disposeTemplate(): void { }
}

const LOG_ICONS: Readonly<Record<SoundLogKind, ThemeIcon>> = {
	engine: Codicon.pulse, scene: Codicon.symbolColor, cue: Codicon.bell, composition: Codicon.music, generation: Codicon.cloudDownload, asset: Codicon.fileMedia, preference: Codicon.settingsGear, failure: Codicon.warning,
};

/** Volt Settings > Sound: playback, where the music comes from, the tracks with their provenance, and what happened. */
export function renderSoundSettingsPage(instantiationService: IInstantiationService, kit: IVoltSettingsPageKit): void {
	instantiationService.createInstance(SoundSettingsPage, kit).render();
}

class SoundSettingsPage {
	constructor(
		private readonly kit: IVoltSettingsPageKit,
		@IVoltSoundService private readonly sound: IVoltSoundService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextViewService private readonly contextViews: IContextViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IDialogService private readonly dialogs: IDialogService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IProgressService private readonly progress: IProgressService,
	) { }

	render(): void {
		const { kit } = this;
		kit.pageHead(localize('voltSound.pageTitle', "Sound"), localize('voltSound.pageLead', "Quiet music that follows your agents: fuller as they work, open when they finish, and a short phrase when one needs you."));
		kit.store.add(this.sound.assets.onDidChange(() => kit.isCurrent() && kit.rerender()));
		this.renderPlayback();
		this.renderCues();
		this.renderSource();
		this.renderTracks();
		this.renderHistory();
	}

	private async set(key: string, value: unknown): Promise<void> {
		await this.sound.set(key, value);
		if (this.kit.isCurrent()) { this.kit.rerender(); }
	}

	private volume(host: HTMLElement, key: string, label: string): void {
		const value = append(host, $('span.volt-sound-settings-value'));
		const now = Number(this.configuration.getValue(key)) || 0;
		value.textContent = String(now);
		const write = settled(getWindow(host), next => void this.sound.set(key, next), this.kit.store);
		createSoundSlider(host, label, now, next => {
			value.textContent = String(next);
			write(next);
		}, this.kit.store);
	}

	private button(host: HTMLElement, icon: string, label: string, run: () => unknown, enabled = true): void {
		const button = this.kit.store.add(createVoltButton(host, 'outline', { supportIcons: true }));
		button.label = `$(${icon}) ${label}`;
		button.enabled = enabled;
		this.kit.store.add(button.onDidClick(() => void Promise.resolve(run()).catch(error => this.notifications.error(error instanceof Error ? error.message : String(error)))));
	}

	private renderPlayback(): void {
		const { kit, sound } = this;
		kit.sectionLabel(localize('voltSound.playback', "Playback"));
		const group = kit.settingsGroup();
		const play = localize('voltSound.playRow', "Play the soundscape");
		kit.settingRow(group, play, localize('voltSound.playRowDesc', "The same as play and pause in the title bar's player. Paused stays paused, also after a restart."), host => kit.toggle(host, sound.enabled, play, () => {
			sound.setEnabled(!sound.enabled);
		}));
		kit.settingRow(group, localize('voltSound.soundscapeLabel', "Soundscape"), localize('voltSound.soundscapeDesc', "One sound in different light. A chat can have its own: pick it beside the chat in the player."), host => {
			createVoltDropdown<SoundscapeId>(host, this.contextViews, {
				options: SOUNDSCAPES.map(({ id }) => ({ id, ...SOUNDSCAPE_LABELS[id] })), value: this.configuration.getValue<SoundscapeId>(SOUND_SOUNDSCAPE_SETTING),
				ariaLabel: localize('voltSound.soundscapeLabel', "Soundscape"), onChange: id => void sound.set(SOUND_SOUNDSCAPE_SETTING, id),
			}, kit.store);
		});
		kit.settingRow(group, localize('voltSound.musicVolume', "Music volume"), undefined, host => this.volume(host, SOUND_VOLUME_SETTING, localize('voltSound.musicVolume', "Music volume")));
		const muted = this.configuration.getValue<boolean>(SOUND_MUTED_SETTING) === true, mute = localize('voltSound.muteRow', "Mute everything");
		kit.settingRow(group, mute, localize('voltSound.muteRowDesc', "Silences music and cues and keeps their volumes."), host => kit.toggle(host, muted, mute, () => void this.set(SOUND_MUTED_SETTING, !muted)));
		const rest = Number(this.configuration.getValue(SOUND_REST_SETTING)) || 0;
		kit.settingRow(group, localize('voltSound.restRow', "Rest after"), localize('voltSound.restRowDesc', "With no agent running for this long, the music fades out until one starts. 0 keeps it playing."), host => kit.stepper(host, String(rest), localize('voltSound.minutes', "min"), next => {
			const value = Math.min(240, Math.max(0, Math.round(next)));
			void sound.set(SOUND_REST_SETTING, value);
			return value;
		}, 5));
		const duck = this.configuration.getValue<boolean>(SOUND_DUCK_SETTING) !== false, quiet = localize('voltSound.quietRow', "Make room for voices");
		kit.settingRow(group, quiet, localize('voltSound.quietRowDesc', "Lower the music under Read Aloud, and stop it during dictation, voice calls and videos."), host => kit.toggle(host, duck, quiet, () => void this.set(SOUND_DUCK_SETTING, !duck)));
	}

	private renderCues(): void {
		const { kit } = this;
		kit.sectionLabel(localize('voltSound.cuesLabel', "Cues"));
		const group = kit.settingsGroup();
		kit.settingRow(group, localize('voltSound.cueVolume', "Cue volume"), localize('voltSound.cueVolumeDesc', "Three moments speak, in the key of the music and never close together. Everything else only colours the music."), host => this.volume(host, SOUND_CUES_SETTING, localize('voltSound.cueVolume', "Cue volume")));
		kit.settingRow(group, localize('voltSound.hearCues', "Hear them"), localize('voltSound.hearCuesDesc', "They play here while the sound is on."), host => {
			const buttons = append(host, $('.volt-sound-settings-buttons'));
			const cues: readonly (readonly [SoundCueKind, string, string])[] = [
				['approval', 'bell', localize('voltSound.cue.approval', "Needs You")], ['finished', 'check', localize('voltSound.cue.finished', "Finished")], ['failure', 'warning', localize('voltSound.cue.failure', "Failed")],
			];
			for (const [kind, icon, label] of cues) { this.button(buttons, icon, label, () => this.sound.previewCue(kind), this.sound.enabled && this.sound.playsHere); }
		});
	}

	private renderSource(): void {
		const { kit, sound } = this;
		kit.sectionLabel(localize('voltSound.sourceLabel', "Source"));
		const group = kit.settingsGroup();
		kit.settingRow(group, localize('voltSound.sourceRow', "Music from"), localize('voltSound.sourceRowDesc', "Volt's own music needs no network and answers to your agents. Tracks play as they are, and only the cues and the quiet moments follow the work."), host => {
			createVoltDropdown<SoundSourceKind>(host, this.contextViews, {
				options: [
					{ id: 'procedural', label: localize('voltSound.source.composed', "Composed by Volt"), description: localize('voltSound.source.composedDesc', "Written and played on this computer as you work."), icon: Codicon.vm },
					{ id: 'library', label: localize('voltSound.source.files', "My Audio Files"), description: localize('voltSound.source.filesDesc', "The files you added below."), icon: Codicon.fileMedia },
					{ id: 'ai', label: localize('voltSound.source.generated', "Generated Tracks"), description: localize('voltSound.source.generatedDesc', "Tracks you asked an AI provider for."), icon: Codicon.cloudDownload },
				],
				value: this.configuration.getValue<SoundSourceKind>(SOUND_SOURCE_SETTING), ariaLabel: localize('voltSound.sourceRow', "Music from"), onChange: id => void this.set(SOUND_SOURCE_SETTING, id),
			}, kit.store);
		});
		kit.settingRow(group, localize('voltSound.addFile', "Add an audio file"), localize('voltSound.addFileDesc', "Volt asks for its licence, checks it for clipping and clicks, and levels it with the rest. The original is not changed."), host => this.button(host, 'add', localize('voltSound.addFileButton', "Add File"), () => this.addFile()));
		for (const provider of MUSIC_PROVIDERS) {
			kit.settingRow(group, provider.label, localize('voltSound.providerDesc', "Makes a track when you ask, with your own key and at your cost (about ${0} for three minutes). Your prompt goes to the provider, nothing else.", provider.estimate({ prompt: '', seconds: 180 }).toFixed(2)), host => {
				const buttons = append(host, $('.volt-sound-settings-buttons'));
				void sound.assets.hasKey(provider).then(has => {
					if (kit.store.isDisposed || !buttons.isConnected) { return; }
					this.button(buttons, 'key', has ? localize('voltSound.changeKey', "Change Key") : localize('voltSound.addKey', "Add Key"), () => this.askKey(provider));
					if (has) { this.button(buttons, 'cloud-download', localize('voltSound.generate', "Generate"), () => this.generate(provider)); }
				});
			});
		}
	}

	private async addFile(): Promise<void> {
		const [file] = await this.fileDialogs.showOpenDialog({ canSelectFiles: true, canSelectMany: false, title: localize('voltSound.pickFile', "Add an Audio File"), filters: [{ name: localize('voltSound.audioFiles', "Audio"), extensions: [...SOUND_FILE_EXTENSIONS] }] }) ?? [];
		if (!file) { return; }
		const other = localize('voltSound.license.other', "Another licence");
		const picked = await this.quickInput.pick([
			{ label: localize('voltSound.license.own', "I made it, or own the rights") }, { label: localize('voltSound.license.bought', "Licensed to me"), description: localize('voltSound.license.boughtDesc', "bought or subscribed") },
			{ label: 'CC0 1.0', description: localize('voltSound.license.publicDomain', "public domain") }, { label: 'CC BY 4.0' }, { label: 'CC BY-SA 4.0' }, { label: 'CC BY-NC 4.0' }, { label: other },
		], { placeHolder: localize('voltSound.whichLicense', "What licence is this audio under?") });
		const license = picked?.label === other ? await this.quickInput.input({ prompt: localize('voltSound.licenseName', "The licence's name or address") }) : picked?.label;
		if (!license?.trim()) { return; }
		const attribution = await this.quickInput.input({ prompt: localize('voltSound.whoMadeIt', "Who made it, or where is it from? (optional, kept with the track)") });
		if (attribution === undefined) { return; }
		await this.progress.withProgress({ location: ProgressLocation.Notification, title: localize('voltSound.checking', "Checking the audio") }, () => this.sound.assets.importFile(file, license.trim(), attribution.trim() || undefined));
	}

	private async askKey(provider: IMusicProvider): Promise<void> {
		const key = await this.quickInput.input({ password: true, prompt: localize('voltSound.keyPrompt', "{0} API key, from {1}. It is kept in this computer's secret storage. Leave empty to remove it.", provider.label, provider.keyUrl) });
		if (key !== undefined) { await this.sound.assets.setKey(provider, key.trim() || undefined); }
	}

	private async generate(provider: IMusicProvider): Promise<void> {
		const prompt = await this.quickInput.input({ value: DEFAULT_MUSIC_PROMPT, prompt: localize('voltSound.describe', "Describe the track") });
		if (!prompt?.trim()) { return; }
		const [least, most] = provider.seconds;
		const minutes = await this.quickInput.pick([60, 120, 180, 300].filter(seconds => seconds >= least && seconds <= most).map(seconds => ({
			label: localize('voltSound.minutesLong', "{0} min", seconds / 60), description: localize('voltSound.about', "about ${0}", provider.estimate({ prompt, seconds }).toFixed(2)), seconds,
		})), { placeHolder: localize('voltSound.howLong', "How long?") });
		if (!minutes) { return; }
		const title = await this.quickInput.input({ value: localize('voltSound.trackName', "Volt Ambient"), prompt: localize('voltSound.nameIt', "Name it. The same name again adds a version; earlier ones stay.") });
		if (!title?.trim()) { return; }
		const { confirmed } = await this.dialogs.confirm({
			message: localize('voltSound.confirmCost', "Generate {0} with {1}?", minutes.label, provider.label), detail: localize('voltSound.confirmCostDetail', "{0} charges your account about ${1}, also if the track does not pass Volt's checks.", provider.label, provider.estimate({ prompt, seconds: minutes.seconds }).toFixed(2)), primaryButton: localize('voltSound.generate', "Generate"),
		});
		if (!confirmed) { return; }
		await this.progress.withProgress({ location: ProgressLocation.Notification, title: localize('voltSound.generating', "{0} is making \"{1}\"", provider.label, title.trim()) }, () => this.sound.assets.generate(provider, { prompt: prompt.trim(), seconds: minutes.seconds }, title.trim(), CancellationToken.None));
	}

	private list(id: string, label: string, lines: readonly ILine[], open?: (line: ILine) => void): void {
		const { kit } = this;
		const host = append(kit.settingsGroup(), $('.volt-sound-settings-list'));
		const list = kit.store.add(this.instantiationService.createInstance(WorkbenchList<ILine>, id, host, new LineDelegate(), [new LineRenderer()], {
			identityProvider: { getId: (line: ILine) => line.id }, multipleSelectionSupport: false, horizontalScrolling: false, alwaysConsumeMouseWheel: false,
			accessibilityProvider: { getWidgetAriaLabel: () => label, getAriaLabel: (line: ILine) => `${line.main}, ${line.more}` },
		}));
		const height = Math.min(lines.length, 10) * LINE_HEIGHT;
		host.style.height = `${height}px`;
		list.layout(height);
		list.splice(0, 0, lines);
		if (open) { kit.store.add(list.onDidOpen(e => { if (e.element) { open(e.element); } })); }
	}

	private renderTracks(): void {
		const all = this.sound.assets.assets, shown = all.filter(asset => !asset.retired);
		if (!shown.length) { return; }
		const cost = generationCost(all);
		this.kit.sectionLabel(cost ? localize('voltSound.tracksCost', "Tracks (${0} spent on generation)", cost.toFixed(2)) : localize('voltSound.tracks', "Tracks"));
		this.list('VoltSoundTracks', localize('voltSound.tracks', "Tracks"), [...shown].reverse().map(asset => ({
			id: `${asset.id}:${asset.version}`, icon: asset.source === 'ai' ? Codicon.cloudDownload : Codicon.fileMedia, asset,
			main: asset.version > 1 ? localize('voltSound.version', "{0}, version {1}", asset.title, asset.version) : asset.title, more: [duration(asset.seconds), asset.license].join(' · '),
		})), line => void this.showTrack(line.asset!));
	}

	private async showTrack(asset: ISoundAsset): Promise<void> {
		const { report } = asset;
		const facts: readonly (readonly [string, string | undefined])[] = [
			[localize('voltSound.fact.license', "Licence"), asset.license], [localize('voltSound.fact.from', "From"), asset.attribution], [localize('voltSound.fact.model', "Model"), asset.model], [localize('voltSound.fact.prompt', "Prompt"), asset.prompt],
			[localize('voltSound.fact.cost', "Cost"), asset.costUsd === undefined ? undefined : `$${asset.costUsd.toFixed(2)}`], [localize('voltSound.fact.added', "Added"), new Date(asset.addedAt).toLocaleString()],
			[localize('voltSound.fact.measured', "Measured"), localize('voltSound.fact.measuredValue', "{0} LUFS, peak {1} dBTP", report.integrated.toFixed(1), report.truePeak.toFixed(1))], [localize('voltSound.fact.hash', "SHA-256"), asset.hash],
		];
		await this.dialogs.prompt({
			message: localize('voltSound.version', "{0}, version {1}", asset.title, asset.version), detail: facts.filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`).join('\n'),
			buttons: [{ label: localize('voltSound.removeTrack', "Remove Track"), run: () => this.sound.assets.remove(asset) }], cancelButton: localize('voltSound.close', "Close"),
		});
	}

	private renderHistory(): void {
		const { log } = this.sound;
		if (!log.length) { return; }
		this.kit.sectionLabel(localize('voltSound.history', "History"));
		this.list('VoltSoundHistory', localize('voltSound.history', "History"), log.slice(-200).reverse().map((entry, i) => ({ id: `${entry.at}:${i}`, icon: LOG_ICONS[entry.kind], main: logText(entry), more: `${logData(entry)}${fromNow(entry.at, true)}` })));
		const group = this.kit.settingsGroup();
		this.kit.settingRow(group, localize('voltSound.clear', "Clear history"), localize('voltSound.clearDesc', "The last 500 events, kept on this computer only."), host => this.button(host, 'trash', localize('voltSound.clearButton', "Clear"), () => {
			this.sound.clearLog();
			this.kit.rerender();
		}));
	}
}

function duration(seconds: number): string {
	return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
}

function logText(entry: ISoundLogEntry): string {
	return entry.kind === 'scene' ? localize('voltSound.log.scene', "Scene: {0}", entry.text) : entry.kind === 'cue' ? localize('voltSound.log.cue', "Cue: {0}", entry.text) : entry.text;
}

function logData(entry: ISoundLogEntry): string {
	const data = Object.entries(entry.data ?? {}).filter(([key]) => key !== 'session' && key !== 'hash').map(([key, value]) => `${key} ${value}`).join(', ');
	return data ? `${data} · ` : '';
}
