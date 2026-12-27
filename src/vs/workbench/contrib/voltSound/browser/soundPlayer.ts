/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/voltSound.css';
import { $, addDisposableListener, append, getWindow, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { onDidChangeLayoutMode } from '../../../browser/parts/titlebar/layoutModeSwitch.js';
import { createHomeSearchIcon } from '../../voltAgent/browser/home/agentHomeIcons.js';
import { setAgentTooltip } from '../../voltAgent/browser/chrome/agentTooltip.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';
import { createVoltDropdown } from '../../voltAgent/browser/ui/dropdown/voltDropdown.js';
import { showVoltMenu } from '../../voltAgent/browser/ui/menu/voltMenu.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../voltSettings/browser/voltSettingsEditorInput.js';
import { SoundActivity } from '../common/soundDirector.js';
import { SOUND_IDENTITY, SOUNDSCAPES, SoundscapeId } from '../common/soundIdentity.js';
import { SCENE_LABELS, SOUND_CUES_SETTING, SOUND_MUTED_SETTING, SOUND_SOUNDSCAPE_SETTING, SOUND_VOLUME_SETTING, SOUNDSCAPE_LABELS } from '../common/voltSoundSettings.js';
import { ISoundAgentView, IVoltSoundService } from './soundService.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Five strokes of a waveform, in the weight of the title bar's other icons. */
export function createSoundGlyph(doc: Document): SVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	for (const [name, value] of Object.entries({ viewBox: '0 0 16 16', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) {
		svg.setAttribute(name, value);
	}
	for (const d of ['M2.5 7v2', 'M5.25 5v6', 'M8 2.75v10.5', 'M10.75 5.5v5', 'M13.5 7v2']) {
		const path = doc.createElementNS(SVG_NS, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}

/** A 0-100 slider. `onInput` follows the drag. */
export function createSoundSlider(parent: HTMLElement, label: string, value: number, onInput: (value: number) => void, store: DisposableStore, most = 100): HTMLInputElement {
	const input = append(parent, $('input.volt-sound-slider')) as HTMLInputElement;
	input.type = 'range';
	input.min = '0';
	input.max = String(most);
	input.step = '1';
	input.value = String(value);
	input.setAttribute('aria-label', label);
	const paint = () => input.style.setProperty('--volt-sound-fill', `${Number(input.value) / most * 100}%`);
	paint();
	store.add(addDisposableListener(input, 'input', () => {
		paint();
		onInput(Number(input.value));
	}));
	return input;
}

/** Drags fire many changes a second; a setting is written once they pause. */
export function settled(win: Window, write: (value: number) => void, store: DisposableStore): (value: number) => void {
	let handle: number | undefined, last: number | undefined;
	const flush = () => {
		if (last !== undefined) {
			write(last);
			last = undefined;
		}
	};
	store.add(toDisposable(() => {
		win.clearTimeout(handle);
		flush();
	}));
	return value => {
		last = value;
		win.clearTimeout(handle);
		handle = win.setTimeout(flush, 120);
	};
}

function sceneLine(sound: IVoltSoundService): string {
	const { snapshot } = sound;
	if (!sound.enabled) { return localize('voltSound.paused', "Paused"); }
	if (snapshot.engine === 'blocked') { return localize('voltSound.blocked', "Starts with your next click"); }
	if (snapshot.engine === 'failed') { return localize('voltSound.failed', "Sound is unavailable. Press play to try again."); }
	if (snapshot.quiet === 'away') { return localize('voltSound.away', "Quiet while something else plays"); }
	if (snapshot.resting) { return localize('voltSound.resting', "Resting until an agent starts"); }
	const running = snapshot.agents.filter(agent => agent.running).length;
	return running > 1 ? localize('voltSound.sceneAgents', "{0}, {1} agents", SCENE_LABELS[snapshot.scene], running) : SCENE_LABELS[snapshot.scene];
}

/**
 * The player in the title bar: one button, faded while nothing plays, that opens the panel with
 * play and pause and everything else.
 */
export class SoundPlayerContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltSoundPlayer';

	private readonly root = $('.volt-sound-entry');
	private readonly open: HTMLButtonElement;
	private readonly panel = this._register(new MutableDisposable<SoundPanel>());

	constructor(
		@IVoltSoundService private readonly sound: IVoltSoundService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.open = append(this.root, $('button.volt-sound-open.volt-titlebar-control')) as HTMLButtonElement;
		this.open.type = 'button';
		this.open.appendChild(createSoundGlyph(this.root.ownerDocument));
		this.open.setAttribute('aria-haspopup', 'dialog');
		this.open.setAttribute('aria-expanded', 'false');
		this._register(addDisposableListener(this.open, 'click', e => {
			e.stopPropagation();
			this.togglePanel();
		}));
		this._register(toDisposable(() => this.root.remove()));
		this._register(sound.onDidChange(() => this.render()));
		// The bar's right column is rebuilt with the layout.
		this._register(layoutService.onDidLayoutMainContainer(() => this.mount()));
		this._register(onDidChangeLayoutMode(() => this.mount()));
		this.mount();
		this.render();
	}

	/** Left of the update entry, which itself stays next to the window's toggles. */
	private mount(): void {
		const right = this.layoutService.mainContainer.querySelector<HTMLElement>('.part.titlebar > .titlebar-container > .titlebar-right');
		if (!right) {
			return;
		}
		const before = right.querySelector<HTMLElement>(':scope > .volt-update-titlebar-entry') ?? right.querySelector<HTMLElement>(':scope > .volt-agent-titlebar-toggles') ?? right.firstElementChild;
		if (before !== this.root && this.root.nextElementSibling !== before) {
			right.insertBefore(this.root, before);
		} else if (!before) {
			right.append(this.root);
		}
	}

	private render(): void {
		const { enabled, snapshot } = this.sound;
		const player = localize('voltSound.player', "Sound: {0}, {1}", SOUNDSCAPE_LABELS[snapshot.soundscape].label, sceneLine(this.sound));
		this.open.setAttribute('aria-label', player);
		setAgentTooltip(this.open, player, undefined, undefined, 'below');
		this.root.classList.toggle('off', !enabled || snapshot.engine !== 'playing');
	}

	private togglePanel(): void {
		if (this.panel.value) {
			this.panel.clear();
			return;
		}
		const panel = this.instantiationService.createInstance(SoundPanel, this.open, () => this.panel.clear());
		panel.addDisposable(toDisposable(() => this.open.setAttribute('aria-expanded', 'false')));
		this.open.setAttribute('aria-expanded', 'true');
		this.panel.value = panel;
	}
}

const ACTIVITY: Readonly<Record<SoundActivity, { readonly icon: ThemeIcon | (() => HTMLElement); readonly label: string }>> = {
	think: { icon: Codicon.lightbulb, label: localize('voltSound.activity.think', "Thinking") },
	// The search icon of the sidebar.
	explore: { icon: createHomeSearchIcon, label: localize('voltSound.activity.explore', "Reading") },
	write: { icon: Codicon.edit, label: localize('voltSound.activity.write', "Writing") },
	execute: { icon: Codicon.terminal, label: localize('voltSound.activity.execute', "Running") },
	browse: { icon: Codicon.globe, label: localize('voltSound.activity.browse', "Browsing") },
	delegate: { icon: Codicon.organization, label: localize('voltSound.activity.delegate', "Delegating") },
};

const ROW_HEIGHT = 34;
const MAX_ROWS = 5;

class AgentRowDelegate implements IListVirtualDelegate<ISoundAgentView> {
	getHeight(): number { return ROW_HEIGHT; }
	getTemplateId(): string { return 'agent'; }
}

interface IAgentRowTemplate {
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly activity: HTMLElement;
	readonly controls: HTMLElement;
	readonly store: DisposableStore;
}

class AgentRowRenderer implements IListRenderer<ISoundAgentView, IAgentRowTemplate> {
	readonly templateId = 'agent';

	constructor(private readonly sound: IVoltSoundService, private readonly pickSoundscape: (agent: ISoundAgentView, anchor: HTMLElement) => void) { }

	renderTemplate(container: HTMLElement): IAgentRowTemplate {
		const row = append(container, $('.volt-sound-agent'));
		const icon = append(row, $('span.volt-sound-agent-icon')), title = append(row, $('span.volt-sound-agent-title')), activity = append(row, $('span.volt-sound-agent-activity')), controls = append(row, $('.volt-sound-agent-controls'));
		return { icon, title, activity, controls, store: new DisposableStore() };
	}

	renderElement(agent: ISoundAgentView, _index: number, template: IAgentRowTemplate): void {
		const { store, controls } = template;
		store.clear();
		controls.replaceChildren();
		const { icon, label } = ACTIVITY[agent.activity];
		template.icon.replaceChildren(agent.waiting ? renderIcon(Codicon.bell) : !agent.running ? renderIcon(Codicon.check) : typeof icon === 'function' ? icon() : renderIcon(icon));
		template.title.textContent = agentTitle(agent);
		template.activity.textContent = agent.waiting ? localize('voltSound.needsYou', "Needs you") : agent.running ? label : localize('voltSound.done', "Done");
		// The row's own mouse handling would take a drag for a selection.
		for (const type of ['mousedown', 'pointerdown', 'click', 'dblclick']) { store.add(addDisposableListener(controls, type, e => e.stopPropagation())); }

		if (!agent.subagent) {
			const pick = append(controls, $('button.volt-sound-icon-button')) as HTMLButtonElement;
			pick.type = 'button';
			pick.appendChild(renderIcon(Codicon.music));
			pick.classList.toggle('chosen', !!agent.soundscape);
			const text = agent.soundscape ? localize('voltSound.chatPlays', "This chat plays {0}", SOUNDSCAPE_LABELS[agent.soundscape].label) : localize('voltSound.chatSoundscape', "Soundscape for This Chat");
			pick.setAttribute('aria-label', text);
			setAgentTooltip(pick, text);
			store.add(addDisposableListener(pick, 'click', () => this.pickSoundscape(agent, pick)));
		}
		let level = agent.level, before = level || 1;
		const mute = append(controls, $('button.volt-sound-icon-button')) as HTMLButtonElement;
		mute.type = 'button';
		const paint = () => {
			const text = level ? localize('voltSound.muteAgent', "Mute {0}", agentTitle(agent)) : localize('voltSound.unmuteAgent', "Unmute {0}", agentTitle(agent));
			mute.replaceChildren(renderIcon(level ? Codicon.unmute : Codicon.mute));
			mute.setAttribute('aria-label', text);
			setAgentTooltip(mute, text);
		};
		paint();
		const slider = createSoundSlider(controls, localize('voltSound.agentLevel', "Level of {0}", agentTitle(agent)), Math.round(level * 100), value => {
			level = value / 100;
			before = level || before;
			paint();
			this.sound.setAgentLevel(agent.id, level);
		}, store, 150);
		store.add(addDisposableListener(mute, 'click', () => {
			level = level ? 0 : before;
			slider.value = String(Math.round(level * 100));
			slider.style.setProperty('--volt-sound-fill', `${level / 1.5 * 100}%`);
			paint();
			this.sound.setAgentLevel(agent.id, level);
		}));
	}

	disposeTemplate(template: IAgentRowTemplate): void {
		template.store.dispose();
	}
}

function agentTitle(agent: ISoundAgentView): string {
	return agent.title || (agent.subagent ? localize('voltSound.subagent', "Subagent") : localize('voltSound.chat', "Chat"));
}

/** What the player button opens. Not a context view: its own menus are, and only one shows at a time. */
class SoundPanel extends Disposable {
	private readonly root: HTMLElement;
	private readonly title: HTMLElement;
	private readonly scene: HTMLElement;
	private readonly play: HTMLButtonElement;
	private readonly mute: HTMLButtonElement;
	private readonly agentsHost: HTMLElement;
	private readonly list: WorkbenchList<ISoundAgentView>;
	private readonly elsewhere: HTMLElement;
	private rowsKey = '';

	constructor(
		private readonly anchor: HTMLElement,
		close: () => void,
		@IVoltSoundService private readonly sound: IVoltSoundService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextViewService private readonly contextViews: IContextViewService,
		@ICommandService commands: ICommandService,
		@ILayoutService layoutService: ILayoutService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAccessibilityService accessibility: IAccessibilityService,
	) {
		super();
		const win = getWindow(anchor);
		const root = this.root = append(layoutService.mainContainer, $('.volt-sound-panel'));
		this._register(toDisposable(() => root.remove()));
		root.setAttribute('role', 'dialog');
		root.setAttribute('aria-label', localize('voltSound.panel', "Sound"));
		root.tabIndex = -1;

		const head = append(root, $('.volt-sound-head'));
		const words = append(head, $('.volt-sound-words'));
		this.title = append(words, $('.volt-sound-title'));
		this.scene = append(words, $('.volt-sound-scene'));
		this.scene.setAttribute('role', 'status');
		this.play = append(head, $('button.volt-sound-icon-button.large')) as HTMLButtonElement;
		this.play.type = 'button';
		this._register(addDisposableListener(this.play, 'click', () => sound.setEnabled(!sound.enabled)));

		const canvas = append(root, $('canvas.volt-sound-canvas')) as HTMLCanvasElement;
		canvas.setAttribute('aria-hidden', 'true');
		this._register(new SoundVisual(canvas, sound, () => accessibility.isMotionReduced()));
		this.elsewhere = append(root, $('.volt-sound-note'));
		this.elsewhere.textContent = localize('voltSound.elsewhere', "Playing in another Volt window. The controls here work for it too.");

		const controls = append(root, $('.volt-sound-controls'));
		const row = (label: string) => {
			const line = append(controls, $('.volt-sound-row'));
			append(line, $('span.volt-sound-label')).textContent = label;
			return line;
		};
		const scape = row(localize('voltSound.soundscapeLabel', "Soundscape"));
		const dropdown = createVoltDropdown<SoundscapeId>(scape, contextViews, {
			options: SOUNDSCAPES.map(({ id }) => ({ id, ...SOUNDSCAPE_LABELS[id] })),
			value: this.chosen(), ariaLabel: localize('voltSound.soundscapeLabel', "Soundscape"), align: 'right', width: 300,
			onChange: id => void sound.set(SOUND_SOUNDSCAPE_SETTING, id),
		}, this._store);
		const music = row(localize('voltSound.music', "Music"));
		this.mute = append(music, $('button.volt-sound-icon-button')) as HTMLButtonElement;
		this.mute.type = 'button';
		this._register(addDisposableListener(this.mute, 'click', () => void sound.set(SOUND_MUTED_SETTING, !this.muted())));
		const musicSlider = createSoundSlider(music, localize('voltSound.musicVolume', "Music volume"), this.number(SOUND_VOLUME_SETTING), settled(win, value => void sound.set(SOUND_VOLUME_SETTING, value), this._store), this._store);
		const cues = row(localize('voltSound.cuesLabel', "Cues"));
		const cueSlider = createSoundSlider(cues, localize('voltSound.cueVolume', "Cue volume"), this.number(SOUND_CUES_SETTING), settled(win, value => void sound.set(SOUND_CUES_SETTING, value), this._store), this._store);

		this.agentsHost = append(root, $('.volt-sound-agents'));
		append(this.agentsHost, $('.volt-sound-agents-head')).textContent = localize('voltSound.agents', "Agents");
		const listHost = append(this.agentsHost, $('.volt-sound-agent-list'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<ISoundAgentView>, 'VoltSoundAgents', listHost, new AgentRowDelegate(), [new AgentRowRenderer(sound, (agent, from) => this.pickSoundscape(agent, from))], {
			identityProvider: { getId: (agent: ISoundAgentView) => agent.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: { getWidgetAriaLabel: () => localize('voltSound.agentsAria', "Agents in the music"), getAriaLabel: (agent: ISoundAgentView) => agentTitle(agent) },
		}));

		const foot = append(root, $('.volt-sound-foot'));
		const settings = this._register(createVoltButton(foot, 'outline', { supportIcons: true }));
		settings.label = `$(settings-gear) ${localize('voltSound.settings', "Sound Settings")}`;
		this._register(settings.onDidClick(() => {
			close();
			void commands.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'sound');
		}));

		this._register(sound.onDidChange(() => {
			dropdown.set(this.chosen());
			// Not the slider under the user's hand.
			for (const [slider, key] of [[musicSlider, SOUND_VOLUME_SETTING], [cueSlider, SOUND_CUES_SETTING]] as const) {
				if (win.document.activeElement !== slider) {
					slider.value = String(this.number(key));
					slider.style.setProperty('--volt-sound-fill', `${this.number(key)}%`);
				}
			}
			this.render();
		}));
		this._register(addDisposableListener(win.document, 'mousedown', e => {
			if (e.target instanceof win.Node && !root.contains(e.target) && !anchor.parentElement?.contains(e.target) && !contextViews.getContextViewElement().contains(e.target)) {
				close();
			}
		}, true));
		this._register(addDisposableListener(root, 'keydown', e => {
			if (new StandardKeyboardEvent(e).equals(KeyCode.Escape)) {
				e.preventDefault();
				e.stopPropagation();
				close();
				anchor.focus();
			}
		}));
		this._register(addDisposableListener(win, 'resize', () => this.place()));
		this.render();
		this.place();
		root.focus();
	}

	addDisposable(disposable: { dispose(): void }): void {
		this._register(disposable);
	}

	private place(): void {
		const box = this.anchor.getBoundingClientRect(), win = getWindow(this.anchor);
		this.root.style.top = `${Math.round(box.bottom + 6)}px`;
		this.root.style.right = `${Math.max(8, Math.round(win.innerWidth - box.right - 40))}px`;
	}

	private number(key: string): number { return Number(this.configuration.getValue(key)) || 0; }
	private muted(): boolean { return this.configuration.getValue<boolean>(SOUND_MUTED_SETTING) === true; }
	private chosen(): SoundscapeId { return this.configuration.getValue<SoundscapeId>(SOUND_SOUNDSCAPE_SETTING); }

	private render(): void {
		const { snapshot, enabled } = this.sound;
		this.title.textContent = SOUNDSCAPE_LABELS[snapshot.soundscape].label;
		this.scene.textContent = this.muted() && enabled ? localize('voltSound.mutedLine', "Muted") : sceneLine(this.sound);
		const play = enabled ? localize('voltSound.pause', "Pause Sound") : localize('voltSound.play', "Play Sound");
		this.play.replaceChildren(renderIcon(enabled ? Codicon.debugPause : Codicon.play));
		this.play.setAttribute('aria-label', play);
		const mute = this.muted() ? localize('voltSound.unmute', "Unmute") : localize('voltSound.mute', "Mute");
		this.mute.replaceChildren(renderIcon(this.muted() ? Codicon.mute : Codicon.unmute));
		this.mute.setAttribute('aria-label', mute);
		setAgentTooltip(this.mute, mute);
		this.elsewhere.hidden = this.sound.playsHere || !enabled;

		const { agents } = snapshot;
		this.agentsHost.hidden = !agents.length;
		// Levels are drawn by the row itself: redrawing it would drop a slider being dragged.
		const key = JSON.stringify(agents.map(({ level: _level, ...agent }) => agent));
		if (key !== this.rowsKey) {
			this.rowsKey = key;
			const height = Math.min(agents.length, MAX_ROWS) * ROW_HEIGHT;
			this.list.getHTMLElement().parentElement!.style.height = `${height}px`;
			this.list.layout(height);
			this.list.splice(0, this.list.length, agents);
		}
	}

	private pickSoundscape(agent: ISoundAgentView, anchor: HTMLElement): void {
		showVoltMenu<SoundscapeId | 'default'>(this.contextViews, {
			anchor, position: 'below', align: 'right', width: 280, ariaLabel: localize('voltSound.chatSoundscape', "Soundscape for This Chat"),
			sections: [{
				id: 'soundscapes',
				items: [
					{ id: 'default', label: localize('voltSound.useDefault', "Default"), checked: !agent.soundscape, data: 'default' },
					...SOUNDSCAPES.map(({ id }) => ({ id, label: SOUNDSCAPE_LABELS[id].label, subtitle: SOUNDSCAPE_LABELS[id].description, checked: agent.soundscape === id, data: id })),
				],
			}],
			onPick: item => this.sound.setChatSoundscape(agent.id, item.data === 'default' ? undefined : item.data),
		});
	}
}

const BANDS = 56;

/**
 * The live signal as a quiet line of bars, with each agent as a dot at its place between the
 * ears. Draws only while the panel is open, and once and for all when nothing plays.
 */
class SoundVisual extends Disposable {
	private readonly frame = this._register(new MutableDisposable());
	private readonly levels = new Float32Array(BANDS);
	private spectrum = new Uint8Array(0);
	private drawnAt = 0;

	constructor(private readonly canvas: HTMLCanvasElement, private readonly sound: IVoltSoundService, private readonly still: () => boolean) {
		super();
		this._register(sound.onDidChange(() => this.next()));
		this.next();
	}

	private next(): void {
		if (!this.frame.value) {
			this.frame.value = scheduleAtNextAnimationFrame(getWindow(this.canvas), () => {
				this.frame.clear();
				this.draw();
			});
		}
	}

	private draw(): void {
		const { canvas } = this, win = getWindow(canvas), now = win.performance.now();
		const { analyser } = this.sound;
		// Thirty frames a second are plenty for something this slow; two when motion is reduced.
		if (analyser && now - this.drawnAt < (this.still() ? 500 : 30)) {
			this.next();
			return;
		}
		this.drawnAt = now;
		const ratio = win.devicePixelRatio || 1, width = canvas.clientWidth, height = canvas.clientHeight;
		if (!width) {
			return;
		}
		if (canvas.width !== Math.round(width * ratio)) {
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
		}
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		let moving = !!analyser;
		if (analyser) {
			if (this.spectrum.length !== analyser.frequencyBinCount) { this.spectrum = new Uint8Array(analyser.frequencyBinCount); }
			analyser.getByteFrequencyData(this.spectrum);
		}
		const perBin = analyser ? analyser.context.sampleRate / analyser.fftSize : 1;
		for (let i = 0; i < BANDS; i++) {
			let level = 0;
			if (analyser) {
				const from = 70 * Math.pow(60, i / BANDS), to = 70 * Math.pow(60, (i + 1) / BANDS);
				const first = Math.floor(from / perBin), last = Math.max(first + 1, Math.ceil(to / perBin));
				for (let bin = first; bin < last; bin++) { level = Math.max(level, this.spectrum[bin] / 255); }
				level *= 0.62 + 0.5 * i / BANDS;
			}
			this.levels[i] += (level - this.levels[i]) * (level > this.levels[i] ? 0.4 : 0.14);
			moving ||= this.levels[i] > 0.01;
		}
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		context.clearRect(0, 0, width, height);
		context.fillStyle = win.getComputedStyle(canvas).color;
		const step = width / BANDS, middle = height / 2 - 3;
		for (let i = 0; i < BANDS; i++) {
			// The low end sits in the middle and spreads outwards, as it does in the room.
			const slot = i % 2 ? BANDS / 2 + (i - 1) / 2 : BANDS / 2 - 1 - i / 2;
			const tall = Math.max(2, this.levels[i] * (height - 16));
			context.globalAlpha = 0.28 + this.levels[i] * 0.6;
			context.beginPath();
			context.roundRect(slot * step + step * 0.22, middle - tall / 2, step * 0.56, tall, step * 0.28);
			context.fill();
		}
		for (const agent of this.sound.snapshot.agents) {
			if (!agent.running) { continue; }
			context.globalAlpha = agent.level ? 0.9 : 0.3;
			context.beginPath();
			context.arc(width * (0.5 + SOUND_IDENTITY.seats[agent.seat % SOUND_IDENTITY.seats.length] * 0.55), height - 4, 2, 0, Math.PI * 2);
			context.fill();
		}
		context.globalAlpha = 1;
		if (moving) { this.next(); }
	}
}
