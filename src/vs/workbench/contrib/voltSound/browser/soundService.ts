/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IAgentOrchestratorService } from '../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../services/voltRuntime/common/runtime.js';
import { agentReadAloud } from '../../voltAgent/browser/chat/agentReadAloud.js';
import { VoiceChatActiveContext } from '../../voltVoiceChat/common/voltVoiceChat.js';
import { advance, createDirector, direct, IDirectorState, ISoundAgent, ISoundEvent, soundTarget, SoundScene } from '../common/soundDirector.js';
import { toSoundEvents } from '../common/soundEvents.js';
import { clamp, ISoundscape, SOUND_ENGINE_VERSION, soundscape, SOUNDSCAPES, SoundscapeId, volumeGain } from '../common/soundIdentity.js';
import { appendLog, ISoundLogEntry, parseLog, SoundSourceKind } from '../common/soundLedger.js';
import { SoundCueKind } from '../common/soundScore.js';
import { quietest, SoundQuiet, soundQuiet } from '../common/soundQuiet.js';
import { SOUND_CUES_SETTING, SOUND_DUCK_SETTING, SOUND_ENABLED_SETTING, SOUND_MUTED_SETTING, SOUND_REST_SETTING, SOUND_SOUNDSCAPE_SETTING, SOUND_SOURCE_SETTING, SOUND_VOLUME_SETTING } from '../common/voltSoundSettings.js';
import { SoundAssets } from './soundAssets.js';
import { EngineState, SoundEngine } from './soundEngine.js';
import { ISoundTrack } from './soundPerformer.js';
import { SoundWindows } from './soundWindows.js';

export const IVoltSoundService = createDecorator<IVoltSoundService>('voltSoundService');

export interface ISoundAgentView {
	readonly id: string;
	readonly title: string | undefined;
	readonly activity: ISoundAgent['activity'];
	readonly running: boolean;
	readonly waiting: boolean;
	readonly subagent: boolean;
	/** Its place in the stereo field. */
	readonly seat: number;
	/** 0-1.5; 0 is muted. */
	readonly level: number;
	/** The chat's own soundscape, when it has one. */
	readonly soundscape: SoundscapeId | undefined;
}

export interface ISoundSnapshot {
	readonly engine: EngineState;
	readonly scene: SoundScene;
	/** What plays now: a chat's own soundscape goes before the default. */
	readonly soundscape: SoundscapeId;
	readonly source: SoundSourceKind;
	readonly resting: boolean;
	readonly quiet: SoundQuiet;
	readonly agents: readonly ISoundAgentView[];
}

export interface IVoltSoundService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly snapshot: ISoundSnapshot;
	/** This window makes the sound; another one does otherwise. */
	readonly playsHere: boolean;
	/** The live signal, while this window plays. */
	readonly analyser: AnalyserNode | undefined;
	readonly log: readonly ISoundLogEntry[];
	readonly assets: SoundAssets;
	readonly enabled: boolean;
	setEnabled(enabled: boolean): void;
	set(setting: string, value: unknown): Promise<void>;
	setAgentLevel(id: string, level: number): void;
	setChatSoundscape(id: string, scape: SoundscapeId | undefined): void;
	clearLog(): void;
	/** Something an agent did. */
	hear(event: ISoundEvent): void;
	/** Plays a cue now, so the user knows it when it comes. */
	previewCue(kind: SoundCueKind): void;
}

type WindowMessage =
	| { readonly type: 'event'; readonly event: ISoundEvent }
	| { readonly type: 'quiet'; readonly window: string; readonly quiet: SoundQuiet }
	| { readonly type: 'snapshot'; readonly snapshot: ISoundSnapshot }
	| { readonly type: 'choices' }
	| { readonly type: 'hello' };

const LOG_KEY = 'volt.sound.log';
const CHOICES_KEY = 'volt.sound.chats';
const MAX_CHOICES = 200;
const STEP_MS = 500;

interface IChatChoice { readonly level?: number; readonly scape?: SoundscapeId }

/** Whether what plays makes no sound: Chromium counts a video's decoded audio, and asks a page if it is heard. */
function isSilent(target: EventTarget): boolean {
	const media = target as { readonly webkitAudioDecodedByteCount?: number; isCurrentlyAudible?(): boolean };
	try {
		return media.webkitAudioDecodedByteCount === 0 || media.isCurrentlyAudible?.() === false;
	} catch {
		return true;
	}
}

/** Listens to the runtime, directs, and keeps the engine doing what the user asked for. */
export class VoltSoundService extends Disposable implements IVoltSoundService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	readonly assets: SoundAssets;
	private readonly engine: SoundEngine;
	private readonly windows: SoundWindows<WindowMessage>;
	private readonly windowId = `${Date.now()}:${Math.random()}`;
	private readonly otherQuiet = new Map<string, SoundQuiet>();
	private readonly holds = this._register(new MutableDisposable());
	private readonly reading = this._register(new MutableDisposable());
	private readonly playing = new Map<EventTarget, IDisposable>();

	private director: IDirectorState = createDirector(Date.now());
	/** The message each chat is streaming. */
	private readonly streaming = new Map<string, string>();
	private readonly step = this._register(new RunOnceScheduler(() => this.advance(), STEP_MS));
	private _snapshot: ISoundSnapshot;
	private snapshotKey = '';
	private _log: readonly ISoundLogEntry[];
	private readonly saveLog = this._register(new RunOnceScheduler(() => this.storeLog(), 3_000));
	private choices: Record<string, IChatChoice>;
	private readonly tellChoices = this._register(new RunOnceScheduler(() => this.windows.send({ type: 'choices' }), 1_500));
	private tracks: readonly ISoundTrack[] = [];
	private tracksGeneration = 0;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IStorageService private readonly storage: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IWorkbenchEnvironmentService environment: IWorkbenchEnvironmentService,
	) {
		super();
		this._log = parseLog(storage.get(LOG_KEY, StorageScope.PROFILE));
		this.choices = this.readChoices();
		this._snapshot = { engine: 'off', scene: 'idle', soundscape: this.defaultScape().id, source: 'procedural', resting: false, quiet: 'none', agents: [] };
		this.assets = this._register(instantiationService.createInstance(SoundAssets, joinPath(environment.userRoamingDataHome, 'volt-sound'), (entry: Omit<ISoundLogEntry, 'at'>) => this.note(entry)));
		this.engine = this._register(new SoundEngine(mainWindow, {
			onSection: (section, scape, seed) => this.note({ kind: 'composition', text: `Section ${section.harmony.index}`, data: { soundscape: scape.id, seed, bpm: Math.round(section.bpm * 10) / 10, notes: section.notes.length, engine: SOUND_ENGINE_VERSION } }),
			onNote: (kind, text) => this.note({ kind, text, data: { engine: SOUND_ENGINE_VERSION } }),
		}));
		this._register(this.engine.onDidChangeState(state => {
			if (state === 'blocked') { this.note({ kind: 'engine', text: 'Waiting for a click or key before the system allows sound' }); }
			this.publish();
		}));

		this.windows = this._register(new SoundWindows<WindowMessage>(mainWindow, 'volt-sound'));
		this._register(this.windows.onDidLead(() => {
			// What the window that played before wrote while this one waited.
			this._log = parseLog(storage.get(LOG_KEY, StorageScope.PROFILE));
			this.windows.send({ type: 'hello' });
			this.refresh();
		}));
		this._register(this.windows.onDidReceive(message => this.onMessage(message)));
		this.windows.send({ type: 'hello' });

		this._register(runtime.onDidEmit(envelope => {
			for (const event of toSoundEvents(envelope)) {
				// A streamed message arrives in hundreds of pieces; the first one says it all.
				if (event.kind === 'activity') {
					if (this.streaming.get(event.session) === event.id) { continue; }
					this.streaming.set(event.session, event.id);
				} else if (event.kind === 'turn.done' || event.kind === 'turn.failed' || event.kind === 'turn.stopped') {
					this.streaming.delete(event.session);
				}
				this.hear(this.describe(event));
			}
		}));
		this._register(configuration.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('volt.sound')) {
				if (e.affectsConfiguration(SOUND_ENABLED_SETTING) && this.enabled) { this.engine.forgive(); }
				for (const key of [SOUND_ENABLED_SETTING, SOUND_SOUNDSCAPE_SETTING, SOUND_SOURCE_SETTING, SOUND_MUTED_SETTING, SOUND_VOLUME_SETTING, SOUND_CUES_SETTING]) {
					if (this.windows.leads && e.affectsConfiguration(key)) { this.note({ kind: 'preference', text: `${key} = ${String(configuration.getValue(key))}` }); }
				}
				if (e.affectsConfiguration(SOUND_SOURCE_SETTING)) { this.loadTracks(); }
				this.refresh();
			}
		}));
		this._register(this.assets.onDidChange(() => this.loadTracks()));

		this.listenForVoices();
		this._register(storage.onWillSaveState(() => this.storeLog()));
		this.loadTracks();
		this.refresh();
	}

	//#region Quiet

	/** Everything in this window that speaks, plays or listens. */
	private listenForVoices(): void {
		const active = new Set([VoiceChatActiveContext.key]);
		const call = () => {
			const on = this.contextKeys.getContextKeyValue<boolean>(VoiceChatActiveContext.key) === true;
			if (on !== !!this.holds.value) { this.holds.value = on ? soundQuiet.hold('away') : undefined; }
		};
		this._register(this.contextKeys.onDidChangeContext(e => { if (e.affectsSome(active)) { call(); } }));
		call();
		this._register(agentReadAloud.onDidChange(() => {
			const on = agentReadAloud.reading;
			if (on !== !!this.reading.value) { this.reading.value = on ? soundQuiet.hold('under') : undefined; }
		}));
		// Videos in chats and pages in browser tabs: neither event bubbles, both are caught on the way down.
		const start = (e: globalThis.Event) => {
			const { target } = e;
			if (target && !this.playing.has(target) && !(target instanceof mainWindow.HTMLMediaElement && (target.muted || target.volume === 0))) {
				const hold = soundQuiet.hold('away');
				this.playing.set(target, hold);
				// A clip without sound, or a page that plays muted, needs no quiet. A page whose sound comes
				// from Web Audio says when it starts and never when it stops: it is asked again while it holds.
				const check = () => {
					if (this.playing.get(target) !== hold) { return; }
					if (isSilent(target)) {
						this.playing.delete(target);
						hold.dispose();
					} else if (!(target instanceof mainWindow.HTMLMediaElement)) {
						mainWindow.setTimeout(check, 2_500);
					}
				};
				mainWindow.setTimeout(check, 700);
			}
		};
		const stop = (e: globalThis.Event) => {
			if (e.target) {
				this.playing.get(e.target)?.dispose();
				this.playing.delete(e.target);
			}
		};
		for (const type of ['play', 'media-started-playing']) { this._register(addDisposableListener(mainWindow.document, type, start, true)); }
		for (const type of ['pause', 'ended', 'emptied', 'media-paused', 'did-start-navigation', 'destroyed']) { this._register(addDisposableListener(mainWindow.document, type, stop, true)); }
		this._register(soundQuiet.onDidChange(() => {
			this.windows.send({ type: 'quiet', window: this.windowId, quiet: soundQuiet.current });
			this.refresh();
		}));
	}

	private quiet(): SoundQuiet {
		// An element removed while it played never says it paused.
		for (const [target, hold] of this.playing) {
			if (target instanceof mainWindow.Node && !target.isConnected && !(target instanceof mainWindow.HTMLMediaElement && !target.paused)) {
				this.playing.delete(target);
				queueMicrotask(() => hold.dispose());
			}
		}
		return this.configuration.getValue<boolean>(SOUND_DUCK_SETTING) === false ? 'none' : quietest([soundQuiet.current, ...this.otherQuiet.values()]);
	}

	//#endregion
	//#region Events

	/** Names the chat and its parent as the orchestrator knows them. */
	private describe(event: ISoundEvent): ISoundEvent {
		if (event.kind !== 'turn.start' || event.parent) {
			return event;
		}
		const thread = this.orchestrator.getThread(event.session);
		const title = (thread?.taskId ? this.orchestrator.getTask(thread.taskId)?.title : undefined) ?? thread?.title;
		return { ...event, ...(thread?.parentId ? { parent: thread.parentId } : {}), ...(title ? { title } : {}) };
	}

	hear(event: ISoundEvent): void {
		// Every window that shows a chat hears its events; the one that plays counts each once.
		if (!this.windows.leads) {
			this.windows.send({ type: 'event', event });
			return;
		}
		this.director = direct(this.director, event);
		if (!this.step.isScheduled()) {
			this.step.schedule(20);
		}
	}

	private onMessage(message: WindowMessage): void {
		switch (message.type) {
			case 'event':
				if (this.windows.leads) { this.hear(message.event); }
				break;
			case 'quiet':
				if (message.quiet === 'none') { this.otherQuiet.delete(message.window); } else { this.otherQuiet.set(message.window, message.quiet); }
				if (this.windows.leads) { this.refresh(); }
				break;
			case 'snapshot':
				if (!this.windows.leads) {
					this._snapshot = message.snapshot;
					this._onDidChange.fire();
				}
				break;
			case 'choices':
				this.choices = this.readChoices();
				this.refresh();
				break;
			case 'hello':
				if (soundQuiet.current !== 'none') { this.windows.send({ type: 'quiet', window: this.windowId, quiet: soundQuiet.current }); }
				if (this.windows.leads) { this.windows.send({ type: 'snapshot', snapshot: this._snapshot }); }
				break;
		}
	}

	private advance(): void {
		if (!this.windows.leads) {
			return;
		}
		const before = this.director.scene;
		const { state, cue } = advance(this.director, Date.now());
		this.director = state;
		if (state.scene !== before) {
			this.note({ kind: 'scene', text: `${before} to ${state.scene}`, data: { agents: Object.keys(state.agents).length } });
		}
		if (cue && this.enabled && !this.muted) {
			this.note({ kind: 'cue', text: cue.kind, data: { session: cue.session } });
			this.refresh();
			this.engine.cue(cue);
		}
		this.refresh();
	}

	//#endregion

	/** Brings the engine and everyone who watches up to date. */
	private refresh(): void {
		if (!this.windows.leads) {
			this._onDidChange.fire();
			return;
		}
		const quiet = this.quiet(), music = this.number(SOUND_VOLUME_SETTING, 50), cues = this.number(SOUND_CUES_SETTING, 60);
		const on = this.enabled && !this.muted;
		const resting = this.resting();
		const scape = this.currentScape();
		this.engine.update({
			music: on && music > 0 && !resting, cues: on && cues > 0, musicVolume: volumeGain(music), cueVolume: volumeGain(cues), quiet, scape, tracks: this.tracks,
		}, soundTarget(this.director, id => this.choices[id]?.level ?? 1));
		this.publish();
		// Time only matters while something plays or runs; otherwise nothing here wakes up.
		if ((on && !resting) || Object.keys(this.director.agents).length) {
			if (!this.step.isScheduled()) { this.step.schedule(); }
		}
	}

	private resting(): boolean {
		const minutes = this.number(SOUND_REST_SETTING, 10, 240);
		return minutes > 0 && !Object.values(this.director.agents).some(agent => agent.running) && Date.now() - this.director.activeAt > minutes * 60_000;
	}

	private publish(): void {
		if (!this.windows.leads) {
			return;
		}
		const { director } = this;
		const snapshot: ISoundSnapshot = {
			engine: this.engine.state, scene: director.scene, soundscape: this.currentScape().id, source: this.tracks.length ? this.source() : 'procedural', resting: this.resting(), quiet: this.quiet(),
			agents: Object.values(director.agents).sort((a, b) => a.seat - b.seat).map(agent => ({
				id: agent.id, title: agent.title, activity: agent.activity, running: agent.running, waiting: agent.waiting, subagent: !!agent.parent, seat: agent.seat,
				level: this.choices[agent.id]?.level ?? 1, soundscape: this.choices[agent.id]?.scape,
			})),
		};
		const key = JSON.stringify(snapshot);
		if (key !== this.snapshotKey) {
			this.snapshotKey = key;
			this._snapshot = snapshot;
			this.windows.send({ type: 'snapshot', snapshot });
			this._onDidChange.fire();
		}
	}

	get snapshot(): ISoundSnapshot { return this._snapshot; }
	get playsHere(): boolean { return this.windows.leads; }
	get analyser(): AnalyserNode | undefined { return this.engine.analyser; }

	//#region Choices

	get enabled(): boolean { return this.configuration.getValue<boolean>(SOUND_ENABLED_SETTING) !== false; }
	private get muted(): boolean { return this.configuration.getValue<boolean>(SOUND_MUTED_SETTING) === true; }

	private number(key: string, fallback: number, most = 100): number {
		const value = Number(this.configuration.getValue(key) ?? fallback);
		return Number.isFinite(value) ? clamp(value, 0, most) : fallback;
	}

	private source(): SoundSourceKind {
		const value = this.configuration.getValue<string>(SOUND_SOURCE_SETTING);
		return value === 'library' || value === 'ai' ? value : 'procedural';
	}

	private defaultScape(): ISoundscape {
		return soundscape(this.configuration.getValue<string>(SOUND_SOUNDSCAPE_SETTING));
	}

	/** The chat that started last among those running with a soundscape of their own, else the default. */
	private currentScape(): ISoundscape {
		const own = Object.values(this.director.agents).filter(agent => agent.running && this.choices[agent.id]?.scape).sort((a, b) => b.turnSince - a.turnSince)[0];
		return own ? soundscape(this.choices[own.id].scape) : this.defaultScape();
	}

	setEnabled(enabled: boolean): void {
		if (enabled) {
			this.engine.forgive();
			// Pressing play after a long rest means now.
			this.director = { ...this.director, activeAt: Date.now() };
		}
		if (enabled !== this.enabled) {
			void this.set(SOUND_ENABLED_SETTING, enabled);
		} else {
			this.refresh();
		}
	}

	async set(setting: string, value: unknown): Promise<void> {
		try {
			await this.configuration.updateValue(setting, value, ConfigurationTarget.USER);
		} catch (error) {
			this.logService.warn('[sound] could not save a setting', error);
		}
	}

	previewCue(kind: SoundCueKind): void {
		this.engine.cue({ kind, session: 'preview', at: Date.now(), level: 1 });
	}

	private readChoices(): Record<string, IChatChoice> {
		const stored = this.storage.getObject<Record<string, IChatChoice>>(CHOICES_KEY, StorageScope.PROFILE, {});
		return Object.fromEntries(Object.entries(stored ?? {}).filter(([, choice]) => choice && typeof choice === 'object').map(([id, choice]) => [id, {
			...(Number.isFinite(choice.level) ? { level: clamp(choice.level!, 0, 1.5) } : {}), ...(SOUNDSCAPES.some(scape => scape.id === choice.scape) ? { scape: choice.scape } : {}),
		}]));
	}

	private choose(id: string, change: IChatChoice): void {
		const { [id]: before, ...rest } = this.choices;
		this.choices = Object.fromEntries([...Object.entries(rest).slice(-MAX_CHOICES), [id, { ...before, ...change }]]);
		this.storage.store(CHOICES_KEY, JSON.stringify(this.choices), StorageScope.PROFILE, StorageTarget.MACHINE);
		// Storage reaches the other windows a moment later.
		this.tellChoices.schedule();
		this.refresh();
	}

	setAgentLevel(id: string, level: number): void {
		this.choose(id, { level: clamp(level, 0, 1.5) });
	}

	setChatSoundscape(id: string, scape: SoundscapeId | undefined): void {
		this.note({ kind: 'preference', text: scape ? `Chat plays ${scape}` : 'Chat plays the default', data: { session: id } });
		this.choose(id, { scape });
	}

	private loadTracks(): void {
		const source = this.source(), generation = ++this.tracksGeneration;
		if (source === 'procedural') {
			this.assets.release();
			this.tracks = [];
			this.refresh();
			return;
		}
		void this.assets.tracks(source).then(tracks => {
			if (generation === this.tracksGeneration && !this._store.isDisposed) {
				this.tracks = tracks;
				this.refresh();
			}
		});
	}

	//#endregion
	//#region Log

	get log(): readonly ISoundLogEntry[] { return this._log; }

	private note(entry: Omit<ISoundLogEntry, 'at'>): void {
		this._log = appendLog(this._log, { at: Date.now(), ...entry });
		if (entry.kind === 'failure') {
			this.logService.warn(`[sound] ${entry.text}`);
		}
		this.saveLog.schedule();
	}

	private storeLog(): void {
		// Only the window that plays has something to say; the others would write an old copy over it.
		if (this.windows.leads) {
			this.storage.store(LOG_KEY, JSON.stringify(this._log), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	clearLog(): void {
		this._log = [];
		this.storeLog();
		this._onDidChange.fire();
	}

	//#endregion
}
