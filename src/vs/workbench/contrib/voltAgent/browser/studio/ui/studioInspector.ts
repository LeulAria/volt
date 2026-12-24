/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../media/agentStudioPanels.css';
import { $, addDisposableListener, append, clearNode, EventType, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IStudioOp, studioClipSounds } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { formatStudioDb, parseStudioDb, studioDbToGain, studioGainToDb, studioRgbToWheel, studioWheelToRgb } from '../../../../../services/voltRuntime/common/studio/studioMath.js';
import { formatStudioTime, IStudioAsset, IStudioClip, IStudioEffect, IStudioKeyframe, IStudioText, IStudioTrack, IStudioTransform, IStudioTransition, STUDIO_EFFECTS, STUDIO_IDENTITY_TRANSFORM, STUDIO_TRANSITIONS, studioClipEnd, StudioEase, StudioEffectType, StudioKeyframeProp, studioKeyframeValue, StudioTransitionType } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { showVoltMenu } from '../../ui/menu/voltMenu.js';
import { StudioActions } from './studioActions.js';
import { createStudioWheel } from './studioColorWheels.js';
import { IStudioEffectStackHost, showStudioEffectMenu, studioEffectDefaults, StudioEffectPick, StudioEffectStack } from './studioEffectStack.js';
import { IStudioSection, IStudioSliderOptions, STUDIO_DEGREES, STUDIO_DOT, STUDIO_GLYPHS, STUDIO_MIXED, STUDIO_TIMES, StudioControls } from './studioInspectorControls.js';
import { StudioSession } from './studioSession.js';

const EN_DASH = String.fromCharCode(0x2013);
const FOCUSABLE = 'input, textarea, button, [tabindex]';
/** Sections that start folded: the ones reached for least. */
const DEFAULT_COLLAPSED: ReadonlySet<string> = new Set(['crop']);

function micro(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

//#region Colour: one effect of each kind, owned by the Colour section

/** The effects the Colour section stands for, in the order they are put on a clip, each with the numbers that change nothing. */
const GRADE: readonly (readonly [StudioEffectType, Readonly<Record<string, number>>])[] = [
	['exposure', { stops: 0 }],
	['temperature', { value: 0 }],
	['tint', { value: 0 }],
	['contrast', { value: 1 }],
	['gamma', { value: 1 }],
	['tones', { highlights: 0, shadows: 0, whites: 0, blacks: 0 }],
	['wheels', { liftR: 0, liftG: 0, liftB: 0, gammaR: 0, gammaG: 0, gammaB: 0, gainR: 0, gainG: 0, gainB: 0 }],
	['curve', { amount: 0 }],
	['saturation', { value: 1 }],
	['hue', { degrees: 0 }],
	['lut', { intensity: 1 }],
];
const GRADE_TYPES: readonly StudioEffectType[] = GRADE.map(([type]) => type);
const GRADE_NEUTRAL = new Map<StudioEffectType, Readonly<Record<string, number>>>(GRADE);

/** The first effect of each Colour kind on a clip: the one the Colour section shows and changes. */
function gradeEffects(clip: IStudioClip): Map<StudioEffectType, IStudioEffect> {
	const found = new Map<StudioEffectType, IStudioEffect>();
	for (const effect of clip.effects ?? []) {
		if (GRADE_NEUTRAL.has(effect.type) && !found.has(effect.type)) {
			found.set(effect.type, effect);
		}
	}
	return found;
}

/** Where a new Colour effect goes among these effect types, so the Colour ones keep their order and come before the rest. */
function gradeIndex(types: readonly StudioEffectType[], type: StudioEffectType): number {
	const order = GRADE_TYPES.indexOf(type);
	let index = 0;
	types.forEach((candidate, at) => {
		const other = GRADE_TYPES.indexOf(candidate);
		if (other >= 0 && other < order) {
			index = at + 1;
		}
	});
	return index;
}

/** A Colour effect's numbers with a change laid over them. */
function gradeParams(clip: IStudioClip, type: StudioEffectType, patch: Readonly<Record<string, number>>): Record<string, number> {
	return { ...GRADE_NEUTRAL.get(type), ...gradeEffects(clip).get(type)?.params, ...patch };
}

function gradeIsNeutral(type: StudioEffectType, params: Readonly<Record<string, number>>): boolean {
	const neutral = GRADE_NEUTRAL.get(type) ?? {};
	return type !== 'lut' && Object.entries(neutral).every(([name, value]) => Math.abs((params[name] ?? value) - value) < 1e-6);
}

/**
 * The one operation a Colour control makes: the effect is added the first time it is moved off
 * its neutral value, changed after that, and removed when it is back at neutral, so the clip only
 * carries the effects that do something.
 */
function gradeOps(clip: IStudioClip, type: StudioEffectType, patch: Readonly<Record<string, number>>): IStudioOp[] {
	const existing = gradeEffects(clip).get(type);
	const params = gradeParams(clip, type, patch);
	if (gradeIsNeutral(type, params)) {
		return existing ? [{ type: 'remove_effect', clip: clip.id, id: existing.id }] : [];
	}
	if (existing) {
		return [{ type: 'update_effect', clip: clip.id, id: existing.id, params: patch }];
	}
	return [{ type: 'add_effect', clip: clip.id, effect: type, params, index: gradeIndex((clip.effects ?? []).map(effect => effect.type), type) }];
}

/** The clip as the preview should show it while a Colour control is dragged. */
function gradeLive(clip: IStudioClip, type: StudioEffectType, patch: Readonly<Record<string, number>>): IStudioClip {
	const existing = gradeEffects(clip).get(type);
	const params = gradeParams(clip, type, patch);
	if (existing) {
		return { ...clip, effects: clip.effects!.map(effect => effect.id === existing.id ? { ...effect, params } : effect) };
	}
	const effects = [...clip.effects ?? []];
	effects.splice(gradeIndex(effects.map(effect => effect.type), type), 0, { id: `live-${type}`, type, params });
	return { ...clip, effects };
}

//#endregion

//#region Words

const EASE_WORDS: Readonly<Record<StudioEase, () => string>> = {
	linear: () => localize('voltStudio.easeLinear', "Linear"),
	in: () => localize('voltStudio.easeIn', "Ease In"),
	out: () => localize('voltStudio.easeOut', "Ease Out"),
	inOut: () => localize('voltStudio.easeInOut', "Ease In-Out"),
	hold: () => localize('voltStudio.easeHold', "Hold"),
};
const EASES = Object.keys(EASE_WORDS) as StudioEase[];

const FRAMES: readonly (readonly [number, number, string])[] = [
	[1080, 1920, '9:16'],
	[1920, 1080, '16:9'],
	[1080, 1080, '1:1'],
	[1080, 1350, '4:5'],
	[3840, 2160, '16:9 4K'],
];
const LOUDNESS = [-14, -16, -23] as const;
const FONTS = ['Helvetica Neue', 'Arial', 'Avenir Next', 'Futura', 'Gill Sans', 'Verdana', 'Georgia', 'Times New Roman', 'Didot', 'Courier New', 'Menlo', 'Impact'] as const;

function formatPan(value: number): string {
	const amount = Math.round(Math.abs(value) * 100);
	return amount === 0 ? 'C' : `${value < 0 ? 'L' : 'R'}${amount}`;
}

function parsePan(text: string): number | undefined {
	const trimmed = text.trim().toLowerCase();
	if (trimmed === 'c' || trimmed === '0') {
		return 0;
	}
	const side = /^([lr])\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
	if (side) {
		return (side[1] === 'l' ? -1 : 1) * Math.min(100, Number(side[2])) / 100;
	}
	const value = Number(trimmed);
	return trimmed !== '' && Number.isFinite(value) ? Math.max(-100, Math.min(100, value)) / 100 : undefined;
}

const GAIN_FIELD = { format: (value: number) => formatStudioDb(studioGainToDb(value)), parse: (text: string) => { const db = parseStudioDb(text); return db === undefined ? undefined : studioDbToGain(db); }, unit: 'dB' } as const;

//#endregion

type TextPreset = 'none' | 'fade' | 'fadeUp' | 'slideIn' | 'pop' | 'inOut';

/**
 * The properties of what is selected, as controls: with nothing selected the project and its mix
 * bus; for a clip its place in the frame, timing, transitions, colour, effects, sound and words;
 * for several clips what they share. A control shows its value in the preview while it is dragged
 * and makes one operation when it is let go. The form is built again when what it shows changed,
 * never under a held control, a pressed button or a field being typed in.
 */
export class StudioInspector extends Disposable implements IStudioEffectStackHost {

	readonly element: HTMLElement;
	private readonly store = this._register(new DisposableStore());
	private readonly menu = this._register(new MutableDisposable<IDisposable>());
	private readonly flushTimer = this._register(new MutableDisposable<IDisposable>());
	private readonly press = this._register(new MutableDisposable<IDisposable>());
	private readonly retry = this._register(new MutableDisposable<IDisposable>());
	/** The effects each stack showed last, by clip and kind: one that is new is shown open. */
	private readonly knownEffects = new Map<string, ReadonlySet<string>>();
	private controls: StudioControls;
	/** What the form was built for; built again only when one of these changes. */
	private built: readonly unknown[] | undefined;
	private holds = 0;
	private pressed = false;
	private stale = false;
	/** Run when the playhead moves: fields of animated properties show the value there. */
	private timeHooks: (() => void)[] = [];
	private readonly collapsed = new Map<string, boolean>();
	private readonly openEffects = new Set<string>();
	private customLoudness = false;

	constructor(
		parent: HTMLElement,
		private readonly session: StudioSession,
		private readonly actions: StudioActions,
		private readonly onCrop: () => void,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
	) {
		super();
		this.element = append(parent, $('.volt-st-inspector'));
		this.controls = new StudioControls(this.store, contextViewService, this);
		this._register(session.onDidChangeState(() => this.render()));
		this._register(session.onDidChangeSelection(() => {
			// Something else was selected while a field was being typed in (a press on the timeline need not take the focus away): what was typed is committed, then the form follows the selection.
			const active = this.element.ownerDocument.activeElement;
			if (isHTMLElement(active) && this.element.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
				active.blur();
			}
			this.render();
		}));
		this._register(session.onDidChangeRange(() => this.render()));
		this._register(session.onDidChangeTime(() => {
			if (!this.busy()) {
				for (const hook of this.timeHooks) {
					hook();
				}
			}
		}));
		// A press inside the panel: nothing is rebuilt until it is let go (its click must land on what was pressed).
		this._register(addDisposableListener(this.element, EventType.POINTER_DOWN, () => {
			this.pressed = true;
			const done = new DisposableStore();
			const up = () => {
				done.dispose();
				this.pressed = false;
				this.flushSoon();
			};
			done.add(addDisposableListener(this.element.ownerDocument, EventType.POINTER_UP, up, true));
			done.add(addDisposableListener(this.element.ownerDocument, 'pointercancel', up, true));
			this.press.value = done;
		}, true));
		// A press anywhere else means nothing in here is held any more, whatever became of the release
		// (one lost to another window or to a cancelled gesture must not freeze the panel on what it showed).
		this._register(addDisposableListener(this.element.ownerDocument, EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (!isHTMLElement(e.target) || !this.element.contains(e.target)) {
				this.press.clear();
				this.pressed = false;
				this.holds = 0;
				this.flushSoon();
			}
		}, true));
		this._register(addDisposableListener(this.element, EventType.FOCUS_OUT, () => this.flushSoon()));
		this.render();
	}

	//#region When the form is built

	/** A field is being typed in, a control is held or a button is pressed: the form stays as it is. */
	private busy(): boolean {
		const active = this.element.ownerDocument.activeElement;
		const typing = !!active && this.element.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && !(active as HTMLInputElement).readOnly;
		// An open menu hangs from its button: rebuilding the button would close it.
		return this.holds > 0 || this.pressed || typing || !!this.element.querySelector('.volt-dropdown.open');
	}

	/** Catches up with what changed meanwhile, once the click or the blur that ended the wait has been handled. */
	private flushSoon(): void {
		if (!this.stale) {
			return;
		}
		this.flushTimer.value = disposableTimeout(() => {
			if (this.stale && !this.busy()) {
				this.render();
			}
		}, 0);
	}

	private key(): readonly unknown[] {
		const clips = this.session.selectedClips;
		const project = this.session.project;
		if (clips.length) {
			return ['clips', ...clips, ...clips.map(clip => project.tracks.find(track => track.id === clip.trackId)), project.fps, project.assets];
		}
		if (this.session.selection.size) {
			return ['pending'];
		}
		const range = this.session.range;
		return ['project', project.name, project.width, project.height, project.fps, project.background, JSON.stringify(project.master ?? null), this.customLoudness, project.tracks.length, project.clips.length, project.assets.length, this.session.duration, range?.from, range?.to];
	}

	private render(force = false): void {
		if (this.busy()) {
			// Looked at again shortly: not every way of letting go (a menu dismissed with Escape) passes through this panel.
			this.stale = true;
			this.retry.value = disposableTimeout(() => this.render(force), 250);
			return;
		}
		this.stale = false;
		this.retry.clear();
		const key = this.key();
		if (!force && this.built && key.length === this.built.length && key.every((part, index) => part === this.built![index])) {
			return;
		}
		// A different thing is shown from the top; the same thing stays where it was scrolled to.
		const same = !!this.built && this.built[0] === key[0] && (key[0] !== 'clips' || this.sameClips(this.built, key));
		const scroll = same ? this.element.scrollTop : 0;
		// A slider nudged with the arrow keys keeps the focus through the rebuild its change causes.
		const active = this.element.ownerDocument.activeElement;
		const focusAt = same && active && this.element.contains(active) ? Array.from(this.element.querySelectorAll(FOCUSABLE)).indexOf(active) : -1;
		const focusKind = active?.classList.item(0);
		this.built = key;
		this.menu.clear();
		this.store.clear();
		clearNode(this.element);
		this.timeHooks = [];
		this.controls = new StudioControls(this.store, this.contextViewService, this);
		const clips = this.session.selectedClips;
		if (clips.length === 1) {
			this.renderClip(clips[0]);
		} else if (clips.length > 1) {
			this.renderMany(clips);
		} else if (this.session.selection.size) {
			this.renderHeader('git-pull-request-draft', localize('voltStudio.proposal', "Proposal"), localize('voltStudio.proposalMeta', "Waiting for you"));
			this.controls.note(this.element, localize('voltStudio.proposalNote', "This clip is an agent's proposal. Accept it on the timeline (or in Activity) to make it part of the project."));
		} else {
			this.renderProject();
		}
		this.element.scrollTop = scroll;
		if (focusAt >= 0) {
			const again = this.element.querySelectorAll<HTMLElement>(FOCUSABLE)[focusAt];
			if (again && again.classList.item(0) === focusKind) {
				again.focus({ preventScroll: true });
			}
		}
	}

	private sameClips(before: readonly unknown[], after: readonly unknown[]): boolean {
		const ids = (key: readonly unknown[]) => key.filter((part): part is IStudioClip => !!part && typeof part === 'object' && 'trackId' in part && 'start' in part).map(clip => clip.id).join(',');
		return ids(before) === ids(after);
	}

	//#endregion

	//#region What the controls ask of the panel

	hold(): void {
		this.holds++;
	}

	release(): void {
		this.holds = Math.max(0, this.holds - 1);
		this.flushSoon();
	}

	cancelLive(): void {
		this.session.setLive(undefined);
	}

	isCollapsed(section: string): boolean {
		return this.collapsed.get(section) ?? DEFAULT_COLLAPSED.has(section);
	}

	setCollapsed(section: string, collapsed: boolean): void {
		this.collapsed.set(section, collapsed);
	}

	/** The one selected clip, as it is now. */
	clip(): IStudioClip | undefined {
		const clips = this.session.selectedClips;
		return clips.length === 1 ? clips[0] : undefined;
	}

	live(clip: IStudioClip): void {
		this.session.setLive(clip);
	}

	apply(...ops: IStudioOp[]): void {
		if (ops.length) {
			void this.session.apply(ops);
		} else {
			this.session.setLive(undefined);
		}
	}

	isOpen(effectId: string): boolean {
		return this.openEffects.has(effectId);
	}

	setOpen(effectId: string, open: boolean): void {
		if (open) {
			this.openEffects.add(effectId);
		} else {
			this.openEffects.delete(effectId);
		}
	}

	private fresh(id: string): IStudioClip | undefined {
		return this.session.project.clips.find(clip => clip.id === id);
	}

	//#endregion

	//#region Header

	/** What is selected: its kind, its name (typed over to rename it) and a line of facts. */
	private renderHeader(icon: string, name: string, meta: string, rename?: (value: string) => void): HTMLElement {
		const top = append(this.element, $('.volt-st-insp-top'));
		append(top, $(`span.volt-st-insp-kind.codicon.codicon-${icon}`));
		const id = append(top, $('.volt-st-insp-id'));
		if (rename) {
			const input = append(id, $('input.volt-st-insp-name')) as HTMLInputElement;
			input.type = 'text';
			input.spellcheck = false;
			input.value = name;
			input.setAttribute('aria-label', localize('voltStudio.name', "Name"));
			this.store.add(addDisposableListener(input, EventType.CHANGE, () => {
				if (input.value.trim() !== name) {
					rename(input.value.trim());
				}
			}));
			this.store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
				if (e.key === 'Enter') {
					input.blur();
				} else if (e.key === 'Escape') {
					input.value = name;
					input.blur();
				}
				e.stopPropagation();
			}));
		} else {
			append(id, $('.volt-st-insp-name')).textContent = name;
		}
		append(id, $('.volt-st-insp-meta')).textContent = meta;
		const actions = append(top, $('.volt-st-insp-top-actions'));
		this.controls.iconButton(actions, 'comment-discussion', localize('voltStudio.ask', "Ask Agent"), () => void this.actions.askAboutSelection());
		return actions;
	}

	//#endregion

	//#region Shared pieces

	/** A plain slider row. */
	private sliderRow(parent: HTMLElement, label: string, value: number, options: IStudioSliderOptions, commit: (value: number) => void, tip?: string) {
		const row = this.controls.row(parent, label, tip);
		return this.controls.slider(row.value, value, { title: label, ...options }, commit);
	}

	/**
	 * A slider row for a property that can be animated. Without keys it sets the fixed value. With
	 * keys it shows the value at the playhead and sets (or adds) the key there; the diamond adds or
	 * removes that key, the arrows step to the keys before and after, and a second row holds the
	 * key's easing and Clear.
	 */
	private keyedRow(parent: HTMLElement, clip: IStudioClip, prop: StudioKeyframeProp | undefined, label: string, fixed: number, options: IStudioSliderOptions, withFixed: (clip: IStudioClip, value: number) => IStudioClip, fixedOp: (value: number) => IStudioOp): void {
		const id = clip.id;
		const controls = this.controls;
		const tolerance = 0.5 / (this.session.project.fps || 30);
		const current = () => this.fresh(id) ?? clip;
		const local = (of: IStudioClip) => micro(Math.min(of.duration, Math.max(0, this.session.time - of.start)));
		const keysOf = (of: IStudioClip): readonly IStudioKeyframe[] => (prop ? of.keyframes?.[prop] : undefined) ?? [];
		const indexAt = (keys: readonly IStudioKeyframe[], t: number) => keys.findIndex(key => Math.abs(key.t - t) <= tolerance);
		const upsert = (keys: readonly IStudioKeyframe[], t: number, value: number): IStudioKeyframe[] => {
			const index = indexAt(keys, t);
			return index >= 0 ? keys.map((key, at) => at === index ? { ...key, value } : key) : [...keys, { t, value }].sort((a, b) => a.t - b.t);
		};
		const setKeys = (keys: readonly IStudioKeyframe[]) => this.apply({ type: 'set_keyframes', id, prop, keys: keys.length ? keys : null });

		const keys = keysOf(clip);
		const row = controls.row(parent, label);
		const slider = controls.slider(row.value, studioKeyframeValue(keys, local(clip)) ?? fixed, {
			title: label, ...options,
			live: value => {
				const now = current();
				const animated = keysOf(now);
				this.session.setLive(animated.length && prop ? { ...now, keyframes: { ...now.keyframes, [prop]: upsert(animated, local(now), value) } } : withFixed(now, value));
			},
		}, value => {
			const now = current();
			const animated = keysOf(now);
			if (animated.length) {
				setKeys(upsert(animated, local(now), value));
			} else {
				this.apply(fixedOp(value));
			}
		});
		const cluster = append(row.row, $('.volt-st-key'));
		if (!prop) {
			return;
		}
		const seek = (direction: -1 | 1) => {
			const now = current();
			const t = local(now);
			const ordered = keysOf(now);
			const target = direction < 0 ? [...ordered].reverse().find(key => key.t < t - tolerance) : ordered.find(key => key.t > t + tolerance);
			if (target) {
				this.session.seek(now.start + target.t);
			}
		};
		const previous = controls.iconButton(cluster, 'triangle-left', localize('voltStudio.keyPrevious', "Previous Keyframe"), () => seek(-1));
		const diamond = controls.iconButton(cluster, STUDIO_GLYPHS.keyOff, localize('voltStudio.keyToggle', "Add or Remove a Keyframe at the Playhead"), () => {
			const now = current();
			const t = local(now);
			const animated = keysOf(now);
			const index = indexAt(animated, t);
			if (index >= 0) {
				setKeys(animated.filter((_key, at) => at !== index));
			} else {
				setKeys(upsert(animated, t, studioKeyframeValue(animated, t) ?? fixed));
			}
		});
		diamond.element.appendChild(STUDIO_GLYPHS.keyOn());
		diamond.element.classList.add('volt-st-key-diamond');
		const next = controls.iconButton(cluster, 'triangle-right', localize('voltStudio.keyNext', "Next Keyframe"), () => seek(1));

		// The key under (or before) the playhead: its place among the keys, how it eases to the next, and Clear.
		let position: HTMLElement | undefined;
		let ease: { set(value: StudioEase): void } | undefined;
		const keyFor = (animated: readonly IStudioKeyframe[], t: number) => {
			const at = indexAt(animated, t);
			if (at >= 0) {
				return at;
			}
			let before = 0;
			animated.forEach((key, index) => {
				if (key.t <= t) {
					before = index;
				}
			});
			return before;
		};
		if (keys.length) {
			const sub = controls.row(parent, '');
			sub.row.classList.add('sub');
			position = sub.label;
			position.classList.add('volt-st-mono');
			ease = controls.dropdown<StudioEase>(sub.value, EASES.map(value => ({ id: value, label: EASE_WORDS[value]() })), keys[keyFor(keys, local(clip))].ease ?? 'inOut', localize('voltStudio.keyEase', "Easing from This Keyframe"), value => {
				const now = current();
				const animated = keysOf(now);
				if (animated.length) {
					const index = keyFor(animated, local(now));
					setKeys(animated.map((key, at) => at === index ? { t: key.t, value: key.value, ...(value !== 'inOut' ? { ease: value } : {}) } : key));
				}
			}, 180);
			controls.iconButton(sub.value, 'clear-all', localize('voltStudio.keyClear', "Clear Animation"), () => setKeys([]));
			append(sub.row, $('.volt-st-key'));
		}
		const refresh = () => {
			const now = current();
			const animated = keysOf(now);
			const t = local(now);
			const index = indexAt(animated, t);
			cluster.classList.toggle('animated', animated.length > 0);
			cluster.classList.toggle('on', index >= 0);
			previous.enabled = animated.some(key => key.t < t - tolerance);
			next.enabled = animated.some(key => key.t > t + tolerance);
			if (animated.length) {
				slider.set(studioKeyframeValue(animated, t) ?? fixed);
				const shown = keyFor(animated, t);
				if (position) {
					position.textContent = `${shown + 1}/${animated.length}`;
					setAgentTooltip(position, localize('voltStudio.keyPosition', "Keyframe {0} of {1}, at {2}", shown + 1, animated.length, formatStudioTime(now.start + animated[shown].t)));
				}
				ease?.set(animated[shown].ease ?? 'inOut');
			}
		};
		refresh();
		this.timeHooks.push(refresh);
	}

	private sectionReset(section: IStudioSection, tip: string, run: () => void): void {
		this.controls.iconButton(section.actions, 'discard', tip, run);
	}

	//#endregion

	//#region One clip

	private renderClip(clip: IStudioClip): void {
		const project = this.session.project;
		const track = project.tracks.find(candidate => candidate.id === clip.trackId);
		const asset = this.session.asset(clip);
		const id = clip.id;
		const audioOnly = track?.kind === 'audio';
		const sounds = studioClipSounds(project, clip);

		const icon = clip.text ? 'symbol-string' : audioOnly || asset?.kind === 'audio' ? 'unmute' : asset?.kind === 'image' ? 'file-media' : 'device-camera-video';
		const origin = clip.origin === 'agent' ? localize('voltStudio.originAgent', "made by an agent") : clip.origin === 'generated' ? localize('voltStudio.originGenerated', "generated") : clip.origin === 'imported' ? localize('voltStudio.originImported', "imported") : localize('voltStudio.originHuman', "made by you");
		const meta = [track?.name, `${formatStudioTime(clip.start)} ${EN_DASH} ${formatStudioTime(studioClipEnd(clip))}`, origin, track?.locked ? localize('voltStudio.lockedNote', "track locked") : undefined].filter(Boolean).join(STUDIO_DOT);
		this.renderHeader(icon, clip.label ?? clip.text?.content ?? asset?.name ?? clip.id, meta, value => this.apply({ type: 'set_clip', id, label: value }));

		if (clip.text) {
			this.renderText(clip, clip.text);
		}
		if (audioOnly) {
			this.renderAudio(clip);
			this.renderTiming(clip, asset);
			this.renderEffects(clip, 'audio');
			return;
		}
		this.renderTransform(clip);
		if (asset) {
			this.renderCrop(clip);
		}
		this.renderTiming(clip, asset);
		this.renderTransitions(clip);
		if (!clip.text) {
			this.renderColor(clip);
		}
		this.renderEffects(clip, 'video');
		if (sounds) {
			this.renderAudio(clip);
			this.renderEffects(clip, 'audio');
		}
	}

	private renderTransform(clip: IStudioClip): void {
		const id = clip.id;
		const t = clip.transform ?? STUDIO_IDENTITY_TRANSFORM;
		const controls = this.controls;
		const section = controls.section(this.element, 'transform', localize('voltStudio.transform', "Transform"));
		this.sectionReset(section, localize('voltStudio.resetTransform', "Reset Transform"), () => {
			const now = this.fresh(id) ?? clip;
			this.apply(
				{ type: 'set_transform', id, x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, flipH: false, flipV: false },
				...(['x', 'y', 'scale', 'rotate', 'opacity'] as const).filter(prop => now.keyframes?.[prop]?.length).map((prop): IStudioOp => ({ type: 'set_keyframes', id, prop, keys: null })),
			);
		});
		const body = section.body;
		const part = (patch: Partial<IStudioTransform>) => (of: IStudioClip): IStudioClip => ({ ...of, transform: { ...(of.transform ?? STUDIO_IDENTITY_TRANSFORM), ...patch } });
		// A text animates where it is and how solid it is; its size and angle are fixed.
		const turns = !clip.text;
		this.keyedRow(body, clip, 'x', localize('voltStudio.posXLabel', "Position X"), t.x, { min: -1, max: 1, step: 0.001, digits: 1, factor: 100, unit: '%', origin: 0, from: 0 }, (of, value) => part({ x: value })(of), value => ({ type: 'set_transform', id, x: value }));
		this.keyedRow(body, clip, 'y', localize('voltStudio.posYLabel', "Position Y"), t.y, { min: -1, max: 1, step: 0.001, digits: 1, factor: 100, unit: '%', origin: 0, from: 0 }, (of, value) => part({ y: value })(of), value => ({ type: 'set_transform', id, y: value }));
		this.keyedRow(body, clip, turns ? 'scale' : undefined, localize('voltStudio.scale', "Scale"), t.scale, { min: 0.05, max: 4, step: 0.01, digits: 0, factor: 100, unit: '%', origin: 1 }, (of, value) => part({ scale: value })(of), value => ({ type: 'set_transform', id, scale: value }));
		this.keyedRow(body, clip, turns ? 'rotate' : undefined, localize('voltStudio.rotation', "Rotation"), t.rotate, { min: -180, max: 180, step: 0.1, digits: 1, unit: STUDIO_DEGREES, origin: 0, from: 0 }, (of, value) => part({ rotate: value })(of), value => ({ type: 'set_transform', id, rotate: value }));
		this.keyedRow(body, clip, 'opacity', localize('voltStudio.opacity', "Opacity"), t.opacity, { min: 0, max: 1, step: 0.01, digits: 0, factor: 100, unit: '%' }, (of, value) => part({ opacity: value })(of), value => ({ type: 'set_transform', id, opacity: value }));
		const flip = controls.row(body, localize('voltStudio.flip', "Flip"));
		const well = controls.well(flip.value);
		controls.toggle(well, STUDIO_GLYPHS.flipH, localize('voltStudio.flipHTip', "Flip Horizontally"), !!t.flipH, next => this.apply({ type: 'set_transform', id, flipH: next }));
		controls.toggle(well, STUDIO_GLYPHS.flipV, localize('voltStudio.flipVTip', "Flip Vertically"), !!t.flipV, next => this.apply({ type: 'set_transform', id, flipV: next }));
	}

	/** Crop, as how much is taken off each side. */
	private renderCrop(clip: IStudioClip): void {
		const id = clip.id;
		const controls = this.controls;
		const crop = clip.transform?.crop ?? { x: 0, y: 0, w: 1, h: 1 };
		const sides = { left: crop.x, top: crop.y, right: Math.max(0, 1 - crop.x - crop.w), bottom: Math.max(0, 1 - crop.y - crop.h) };
		const section = controls.section(this.element, 'crop', localize('voltStudio.crop', "Crop"));
		section.element.classList.toggle('changed', !!clip.transform?.crop);
		this.sectionReset(section, localize('voltStudio.resetCrop', "Reset Crop"), () => this.apply({ type: 'set_transform', id, crop: null }));
		const from = (next: typeof sides) => {
			const w = Math.max(0.01, 1 - next.left - next.right);
			const h = Math.max(0.01, 1 - next.top - next.bottom);
			return next.left <= 0 && next.top <= 0 && next.right <= 0 && next.bottom <= 0 ? undefined : { x: next.left, y: next.top, w, h };
		};
		const field = (parent: HTMLElement, side: keyof typeof sides, tag: string, title: string) => {
			const opposite = side === 'left' ? sides.right : side === 'right' ? sides.left : side === 'top' ? sides.bottom : sides.top;
			controls.number(parent, sides[side], {
				min: 0, max: Math.max(0, 0.99 - opposite), step: 0.005, digits: 1, factor: 100, unit: '%', tag, title,
				live: value => {
					const now = this.fresh(id) ?? clip;
					const { crop: _crop, ...rest } = now.transform ?? STUDIO_IDENTITY_TRANSFORM;
					const next = from({ ...sides, [side]: value });
					this.session.setLive({ ...now, transform: { ...rest, ...(next ? { crop: next } : {}) } });
				},
			}, value => this.apply({ type: 'set_transform', id, crop: from({ ...sides, [side]: value }) ?? null }));
		};
		const horizontal = controls.row(section.body, localize('voltStudio.cropSides', "Left / Right"));
		field(horizontal.value, 'left', 'L', localize('voltStudio.cropLeft', "Cropped off the left"));
		field(horizontal.value, 'right', 'R', localize('voltStudio.cropRight', "Cropped off the right"));
		const vertical = controls.row(section.body, localize('voltStudio.cropEnds', "Top / Bottom"));
		field(vertical.value, 'top', 'T', localize('voltStudio.cropTop', "Cropped off the top"));
		field(vertical.value, 'bottom', 'B', localize('voltStudio.cropBottom', "Cropped off the bottom"));
		const buttons = controls.row(section.body, '');
		const onCanvas = this.store.add(createVoltButton(buttons.value, 'secondary'));
		onCanvas.label = localize('voltStudio.cropOnCanvas', "Crop on Canvas");
		this.store.add(onCanvas.onDidClick(() => this.onCrop()));
	}

	private renderTiming(clip: IStudioClip, asset: IStudioAsset | undefined): void {
		const id = clip.id;
		const controls = this.controls;
		const fps = this.session.project.fps || 30;
		const media = !!asset && asset.kind !== 'image';
		const section = controls.section(this.element, 'timing', media ? localize('voltStudio.speedDuration', "Speed & Duration") : localize('voltStudio.timing', "Timing"));
		const body = section.body;
		const times = controls.row(body, localize('voltStudio.startDuration', "Start / Length"));
		controls.number(times.value, clip.start, { min: 0, step: 1 / fps, digits: 2, unit: 's', tag: 'S', title: localize('voltStudio.start', "Start"), live: value => this.session.setLive({ ...(this.fresh(id) ?? clip), start: value }) }, value => this.apply({ type: 'move_clip', id, start: value }));
		controls.number(times.value, clip.duration, { min: 1 / fps, step: 1 / fps, digits: 2, unit: 's', tag: 'D', title: localize('voltStudio.duration', "Duration") }, value => this.apply({ type: 'trim_clip', id, end: (this.fresh(id) ?? clip).start + value }));
		if (media) {
			this.sliderRow(body, localize('voltStudio.inspSpeed', "Speed"), clip.speed, { min: 0.1, max: 4, step: 0.01, digits: 2, unit: STUDIO_TIMES, origin: 1 }, value => this.apply({ type: 'set_clip', id, speed: value }), localize('voltStudio.inspSpeedTip', "A new speed keeps the same stretch of media: the clip gets shorter or longer on the timeline."));
			const source = controls.row(body, localize('voltStudio.source', "Source"));
			controls.number(source.value, clip.in, { digits: 2, readOnly: true, unit: 's', tag: 'In', title: localize('voltStudio.sourceInTip', "Where in the media the clip starts. Trim the clip's start edge to change it.") }, () => undefined);
			controls.number(source.value, clip.in + clip.duration * clip.speed, { digits: 2, readOnly: true, unit: 's', tag: 'Out', title: localize('voltStudio.sourceOutTip', "Where in the media the clip ends.") }, () => undefined);
		}
	}

	private renderTransitions(clip: IStudioClip): void {
		const id = clip.id;
		const controls = this.controls;
		const section = controls.section(this.element, 'transitions', localize('voltStudio.transitions', "Transitions"));
		section.element.classList.toggle('changed', !!clip.transitionIn || !!clip.transitionOut);
		const types = Object.keys(STUDIO_TRANSITIONS) as StudioTransitionType[];
		const edge = (which: 'in' | 'out', label: string, transition: IStudioTransition | undefined) => {
			const row = controls.row(section.body, label);
			controls.dropdown<StudioTransitionType | 'none'>(row.value, [{ id: 'none', label: localize('voltStudio.transitionNone', "None") }, ...types.map(type => ({ id: type, label: STUDIO_TRANSITIONS[type] }))], transition?.type ?? 'none',
				which === 'in' ? localize('voltStudio.transitionInAria', "Transition In") : localize('voltStudio.transitionOutAria', "Transition Out"),
				value => this.apply({ type: 'set_transition', id, edge: which, transition: value === 'none' ? null : value }), 200);
			if (!transition) {
				return;
			}
			controls.number(row.value, transition.duration, { min: 0.05, max: clip.duration, step: 0.05, digits: 2, unit: 's', narrow: true, title: localize('voltStudio.transitionLength', "Transition length") }, value => this.apply({ type: 'set_transition', id, edge: which, duration: value }));
			const sub = controls.row(section.body, '');
			sub.row.classList.add('sub');
			const eases = EASES.filter(value => value !== 'hold');
			controls.dropdown<StudioEase>(sub.value, eases.map(value => ({ id: value, label: EASE_WORDS[value]() })), transition.ease ?? 'inOut', localize('voltStudio.transitionEase', "Transition Easing"), value => this.apply({ type: 'set_transition', id, edge: which, ease: value }), 180);
		};
		edge('in', localize('voltStudio.inspTransitionIn', "In"), clip.transitionIn);
		edge('out', localize('voltStudio.inspTransitionOut', "Out"), clip.transitionOut);
	}

	//#endregion

	//#region Colour

	private renderColor(clip: IStudioClip): void {
		const id = clip.id;
		const controls = this.controls;
		const grade = gradeEffects(clip);
		const current = () => this.fresh(id) ?? clip;
		const section = controls.section(this.element, 'color', localize('voltStudio.color', "Color"));
		section.element.classList.toggle('changed', grade.size > 0);
		const bypassed = grade.size > 0 && [...grade.values()].every(effect => effect.off);
		section.element.classList.toggle('bypassed', bypassed);
		if (grade.size) {
			const bypass = controls.iconButton(section.actions, bypassed ? 'eye-closed' : 'eye', bypassed ? localize('voltStudio.colorOn', "Turn Color On") : localize('voltStudio.colorBypass', "Bypass Color"), () => {
				this.apply(...[...gradeEffects(current()).values()].map((effect): IStudioOp => ({ type: 'update_effect', clip: id, id: effect.id, off: !bypassed })));
			});
			bypass.element.classList.toggle('active', bypassed);
			this.sectionReset(section, localize('voltStudio.resetColor', "Reset Color"), () => this.apply(...[...gradeEffects(current()).values()].map((effect): IStudioOp => ({ type: 'remove_effect', clip: id, id: effect.id }))));
		}
		const body = section.body;
		const value = (type: StudioEffectType, param: string) => grade.get(type)?.params[param] ?? GRADE_NEUTRAL.get(type)![param];
		const slider = (type: StudioEffectType, param: string, label: string, options: Partial<IStudioSliderOptions> = {}) => {
			const range = (STUDIO_EFFECTS[type].params as Record<string, readonly [number, number, number]>)[param];
			const neutral = GRADE_NEUTRAL.get(type)![param];
			this.sliderRow(body, label, value(type, param), {
				min: range[0], max: range[1], step: 0.01, digits: 2, origin: neutral, from: neutral, ...options,
				live: next => this.session.setLive(gradeLive(current(), type, { [param]: next })),
			}, next => this.apply(...gradeOps(current(), type, { [param]: next })));
		};
		const percent = { factor: 100, digits: 0, step: 0.01 } as const;
		slider('exposure', 'stops', localize('voltStudio.exposure', "Exposure"), { unit: 'EV' });
		slider('contrast', 'value', localize('voltStudio.contrast', "Contrast"), { min: 0, max: 2, ...percent });
		slider('saturation', 'value', localize('voltStudio.saturation', "Saturation"), { min: 0, max: 2, ...percent });
		slider('temperature', 'value', localize('voltStudio.temperature', "Temperature"), percent);
		slider('tint', 'value', localize('voltStudio.tint', "Tint"), percent);
		slider('hue', 'degrees', localize('voltStudio.hue', "Hue"), { step: 1, digits: 0, unit: STUDIO_DEGREES });
		slider('gamma', 'value', localize('voltStudio.gamma', "Gamma"), { min: 0.2, max: 2.5 });

		append(body, $('.volt-st-insp-sub')).textContent = localize('voltStudio.tones', "Tones");
		slider('tones', 'highlights', localize('voltStudio.highlights', "Highlights"), percent);
		slider('tones', 'shadows', localize('voltStudio.shadows', "Shadows"), percent);
		slider('tones', 'whites', localize('voltStudio.whites', "Whites"), percent);
		slider('tones', 'blacks', localize('voltStudio.blacks', "Blacks"), percent);

		append(body, $('.volt-st-insp-sub')).textContent = localize('voltStudio.wheels', "Wheels");
		const wheels = append(body, $('.volt-st-wheels'));
		for (const [range, label] of [['lift', localize('voltStudio.lift', "Lift")], ['gamma', localize('voltStudio.gammaWheel', "Gamma")], ['gain', localize('voltStudio.gain', "Gain")]] as const) {
			const patch = (wheel: { readonly x: number; readonly y: number; readonly master: number }) => {
				const [r, g, b] = studioWheelToRgb(wheel).map(channel => Math.round(channel * 1000) / 1000);
				return { [`${range}R`]: r, [`${range}G`]: g, [`${range}B`]: b };
			};
			createStudioWheel(wheels, this, this.store, {
				label,
				value: studioRgbToWheel(value('wheels', `${range}R`), value('wheels', `${range}G`), value('wheels', `${range}B`)),
				live: wheel => this.session.setLive(gradeLive(current(), 'wheels', patch(wheel))),
				commit: wheel => this.apply(...gradeOps(current(), 'wheels', patch(wheel))),
			});
		}

		append(body, $('.volt-st-insp-sub')).textContent = localize('voltStudio.curveLut', "Curve & LUT");
		slider('curve', 'amount', localize('voltStudio.curve', "Curve"), { ...percent, unit: undefined });
		const lut = grade.get('lut');
		const lutRow = controls.row(body, localize('voltStudio.lut', "LUT"));
		const pick = this.store.add(createVoltButton(lutRow.value, 'secondary'));
		pick.label = lut?.file ? lut.file.replace(/^.*[\\/]/, '') : localize('voltStudio.lutChoose', "Choose a .cube File");
		pick.element.classList.add('volt-st-file');
		setAgentTooltip(pick.element, lut?.file ?? localize('voltStudio.lutTip', "Apply a look-up table (.cube) to this clip"));
		this.store.add(pick.onDidClick(() => void this.pickLut(id)));
		if (lut) {
			controls.iconButton(lutRow.value, 'close', localize('voltStudio.lutRemove', "Remove LUT"), () => this.apply({ type: 'remove_effect', clip: id, id: lut.id }));
			this.sliderRow(body, localize('voltStudio.lutIntensity', "Intensity"), lut.params.intensity ?? 1, {
				min: 0, max: 1, ...percent, unit: '%', origin: 1,
				live: next => this.session.setLive(gradeLive(current(), 'lut', { intensity: next })),
			}, next => this.apply({ type: 'update_effect', clip: id, id: lut.id, params: { intensity: next } }));
		}
	}

	private async pickLut(clipId: string): Promise<void> {
		const files = await this.fileDialogService.showOpenDialog({
			title: localize('voltStudio.lutTitle', "Choose a LUT"),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			filters: [{ name: localize('voltStudio.lutFilter', "LUT"), extensions: ['cube'] }],
		});
		const clip = this.fresh(clipId);
		const file = files?.[0];
		if (!clip || !file) {
			return;
		}
		const path = file.scheme === Schemas.file ? file.fsPath : file.toString();
		const existing = gradeEffects(clip).get('lut');
		const types = (clip.effects ?? []).filter(effect => effect.id !== existing?.id).map(effect => effect.type);
		// An effect's file is set when it is added: another file is the old one out and a new one in, as one change.
		this.apply(
			...(existing ? [{ type: 'remove_effect', clip: clip.id, id: existing.id } satisfies IStudioOp] : []),
			{ type: 'add_effect', clip: clip.id, effect: 'lut', file: path, params: { intensity: existing?.params.intensity ?? 1 }, index: gradeIndex(types, 'lut') },
		);
	}

	//#endregion

	//#region Effects

	private renderEffects(clip: IStudioClip, kind: 'video' | 'audio'): void {
		const id = clip.id;
		const controls = this.controls;
		// The Colour section's own effects are shown there, not here.
		const owned = new Set(clip.text ? [] : [...gradeEffects(clip).values()].map(effect => effect.id));
		const effects = (clip.effects ?? []).filter(effect => STUDIO_EFFECTS[effect.type].kind === kind && !owned.has(effect.id));
		const known = this.knownEffects.get(`${id}:${kind}`);
		for (const effect of effects) {
			if (known && !known.has(effect.id)) {
				this.openEffects.add(effect.id);
			}
		}
		this.knownEffects.set(`${id}:${kind}`, new Set(effects.map(effect => effect.id)));
		const section = controls.section(this.element, `effects.${kind}`, kind === 'video' ? localize('voltStudio.effects', "Effects") : localize('voltStudio.audioEffects', "Audio Effects"));
		section.element.classList.toggle('changed', effects.length > 0);
		const add = controls.iconButton(section.actions, 'add', localize('voltStudio.addEffect', "Add Effect"), () => {
			this.menu.value = showStudioEffectMenu(this.contextViewService, add.element, kind, new Set<StudioEffectType>(clip.text ? ['lut'] : GRADE_TYPES), pick => this.addEffect(id, pick));
		});
		if (!effects.length) {
			controls.note(section.body, kind === 'video' ? localize('voltStudio.noEffects', "No effects. Add one, or a preset, with +.") : localize('voltStudio.noAudioEffects', "No audio effects. Add an equalizer, a compressor or a preset with +."));
			return;
		}
		this.store.add(this.instantiationService.createInstance(StudioEffectStack, section.body, effects, this, kind === 'video' ? localize('voltStudio.effectsAria', "Clip effects") : localize('voltStudio.audioEffectsAria', "Clip audio effects")));
	}

	/** One effect, or a preset's set of them, as one change. A preset's Colour effects go through the Colour section's own (changed when already there). */
	private addEffect(clipId: string, pick: StudioEffectPick): void {
		const clip = this.fresh(clipId);
		if (!clip) {
			return;
		}
		if ('effect' in pick) {
			this.apply({ type: 'add_effect', clip: clipId, effect: pick.effect });
			return;
		}
		const ops: IStudioOp[] = [];
		const types = (clip.effects ?? []).map(effect => effect.type);
		const grade = clip.text ? new Map<StudioEffectType, IStudioEffect>() : gradeEffects(clip);
		for (const [type, values] of pick.preset.effects) {
			const existing = grade.get(type);
			if (existing) {
				ops.push({ type: 'update_effect', clip: clipId, id: existing.id, params: values, off: false });
			} else if (GRADE_NEUTRAL.has(type) && !clip.text) {
				const index = gradeIndex(types, type);
				types.splice(index, 0, type);
				ops.push({ type: 'add_effect', clip: clipId, effect: type, params: { ...GRADE_NEUTRAL.get(type), ...values }, index });
			} else {
				types.push(type);
				ops.push({ type: 'add_effect', clip: clipId, effect: type, params: { ...studioEffectDefaults(type), ...values } });
			}
		}
		void this.session.apply(ops, pick.preset.label());
	}

	//#endregion

	//#region Sound

	private renderAudio(clip: IStudioClip): void {
		const id = clip.id;
		const controls = this.controls;
		const section = controls.section(this.element, 'audio', localize('voltStudio.audio', "Audio"));
		this.sectionReset(section, localize('voltStudio.resetAudio', "Reset Audio"), () => {
			const now = this.fresh(id) ?? clip;
			this.apply({ type: 'set_clip', id, volume: 1, pan: 0, audioFadeIn: 0, audioFadeOut: 0 }, ...(now.keyframes?.volume?.length ? [{ type: 'set_keyframes', id, prop: 'volume', keys: null } satisfies IStudioOp] : []));
		});
		const body = section.body;
		this.keyedRow(body, clip, 'volume', localize('voltStudio.volume', "Volume"), clip.volume, { min: 0, max: 2, step: 0.01, origin: 1, ...GAIN_FIELD }, (of, value) => ({ ...of, volume: value }), value => ({ type: 'set_clip', id, volume: value }));
		this.keyedRow(body, clip, undefined, localize('voltStudio.pan', "Pan"), clip.pan ?? 0, { min: -1, max: 1, step: 0.01, origin: 0, from: 0, format: formatPan, parse: parsePan }, (of, value) => ({ ...of, pan: value }), value => ({ type: 'set_clip', id, pan: value }));
		const fades = controls.row(body, localize('voltStudio.fades', "Fade In / Out"));
		controls.number(fades.value, clip.audioFadeIn ?? 0, { min: 0, max: clip.duration, step: 0.05, digits: 2, unit: 's', tag: 'In', title: localize('voltStudio.inspFadeIn', "Fade in, seconds"), live: value => this.session.setLive({ ...(this.fresh(id) ?? clip), audioFadeIn: value }) }, value => this.apply({ type: 'set_clip', id, audioFadeIn: value }));
		controls.number(fades.value, clip.audioFadeOut ?? 0, { min: 0, max: clip.duration, step: 0.05, digits: 2, unit: 's', tag: 'Out', title: localize('voltStudio.inspFadeOut', "Fade out, seconds"), live: value => this.session.setLive({ ...(this.fresh(id) ?? clip), audioFadeOut: value }) }, value => this.apply({ type: 'set_clip', id, audioFadeOut: value }));
		append(fades.row, $('.volt-st-key'));
	}

	//#endregion

	//#region Words

	private renderText(clip: IStudioClip, text: IStudioText): void {
		const id = clip.id;
		const controls = this.controls;
		const current = () => this.fresh(id) ?? clip;
		const section = controls.section(this.element, 'text', localize('voltStudio.text', "Text"));
		const animate = controls.iconButton(section.actions, 'play-circle', localize('voltStudio.textAnimate', "Animation Presets"), () => this.showTextPresets(id, animate.element));
		const body = section.body;
		const words = append(body, $('.volt-st-insp-row.block'));
		controls.text(words, text.content, value => this.apply({ type: 'set_text', id, content: value }), { multiline: true, ariaLabel: localize('voltStudio.words', "Words"), placeholder: localize('voltStudio.wordsPlaceholder', "Type the text") });

		const fonts: { id: string; label: string }[] = [
			...(text.font ? [] : [{ id: '', label: localize('voltStudio.fontDefault', "Default") }]),
			{ id: 'sans-serif', label: localize('voltStudio.fontSans', "System Sans") },
			{ id: 'serif', label: localize('voltStudio.fontSerif', "System Serif") },
			{ id: 'monospace', label: localize('voltStudio.fontMono', "System Mono") },
			...FONTS.map(font => ({ id: font as string, label: font as string })),
		];
		if (text.font && !fonts.some(font => font.id === text.font)) {
			fonts.unshift({ id: text.font, label: text.font.replace(/^.*[\\/]/, '') });
		}
		controls.dropdown<string>(controls.row(body, localize('voltStudio.font', "Font")).value, fonts, text.font ?? '', localize('voltStudio.fontAria', "Font"), font => font && this.apply({ type: 'set_text', id, font }), 220);
		this.sliderRow(body, localize('voltStudio.textSize', "Size"), text.size, {
			min: 0.02, max: 0.5, step: 0.001, digits: 1, factor: 100, unit: '%',
			live: value => this.session.setLive({ ...current(), text: { ...(current().text ?? text), size: value } }),
		}, value => this.apply({ type: 'set_text', id, size: value }), localize('voltStudio.textSizeTip', "The height of a line, as a share of the frame's height"));
		const style = controls.row(body, localize('voltStudio.textStyle', "Style"));
		const weight = controls.well(style.value);
		weight.classList.add('fit');
		controls.toggle(weight, STUDIO_GLYPHS.bold, localize('voltStudio.bold', "Bold"), !!text.bold, next => this.apply({ type: 'set_text', id, bold: next }));
		const align = controls.well(style.value);
		const aligned = text.align ?? 'center';
		controls.toggle(align, STUDIO_GLYPHS.alignLeft, localize('voltStudio.alignLeft', "Align Left"), aligned === 'left', () => this.apply({ type: 'set_text', id, align: 'left' }));
		controls.toggle(align, STUDIO_GLYPHS.alignCenter, localize('voltStudio.alignCenter', "Align Center"), aligned === 'center', () => this.apply({ type: 'set_text', id, align: 'center' }));
		controls.toggle(align, STUDIO_GLYPHS.alignRight, localize('voltStudio.alignRight', "Align Right"), aligned === 'right', () => this.apply({ type: 'set_text', id, align: 'right' }));
		controls.color(controls.row(body, localize('voltStudio.textColor', "Color")).value, text.color, value => value && this.apply({ type: 'set_text', id, color: value }), value => this.session.setLive({ ...current(), text: { ...(current().text ?? text), color: value } }));
		controls.color(controls.row(body, localize('voltStudio.textBackground', "Background")).value, text.background ?? '', value => this.apply({ type: 'set_text', id, background: value || null }), value => this.session.setLive({ ...current(), text: { ...(current().text ?? text), background: value } }));
	}

	private showTextPresets(clipId: string, anchor: HTMLElement): void {
		const items: [TextPreset, string, string][] = [
			['fade', localize('voltStudio.animFade', "Fade"), localize('voltStudio.animFadeTip', "Dissolves in and out")],
			['fadeUp', localize('voltStudio.animFadeUp', "Fade Up"), localize('voltStudio.animFadeUpTip', "Rises into place while it appears")],
			['slideIn', localize('voltStudio.animSlideIn', "Slide In"), localize('voltStudio.animSlideInTip', "Comes in from the left")],
			['pop', localize('voltStudio.animPop', "Pop"), localize('voltStudio.animPopTip', "A quick zoom in")],
			['inOut', localize('voltStudio.animInOut', "Fade In and Out"), localize('voltStudio.animInOutTip', "Opacity keyframes at both ends")],
		];
		this.menu.value = showVoltMenu<TextPreset>(this.contextViewService, {
			anchor,
			position: 'below',
			align: 'right',
			width: 240,
			ariaLabel: localize('voltStudio.textAnimate', "Animation Presets"),
			sections: [
				{ id: 'presets', title: localize('voltStudio.animPresets', "Animate"), items: items.map(([id, label, detail]) => ({ id, label, detail, data: id })) },
				{ id: 'clear', items: [{ id: 'none', label: localize('voltStudio.animNone', "Remove Animation"), data: 'none' }] },
			],
			onPick: item => this.applyTextPreset(clipId, item.data, item.label),
		});
	}

	/** A preset is nothing but transitions and keyframes: it replaces whatever animation the text had. */
	private applyTextPreset(clipId: string, preset: TextPreset, label: string): void {
		const clip = this.fresh(clipId);
		if (!clip) {
			return;
		}
		const id = clip.id;
		const t = clip.transform ?? STUDIO_IDENTITY_TRANSFORM;
		const length = micro(Math.min(0.5, clip.duration / 2));
		const keys = (prop: StudioKeyframeProp, list: IStudioKeyframe[] | null): IStudioOp => ({ type: 'set_keyframes', id, prop, keys: list });
		const transition = (edge: 'in' | 'out', type: StudioTransitionType | null, duration = length, ease?: StudioEase): IStudioOp => ({ type: 'set_transition', id, edge, transition: type, ...(type ? { duration, ...(ease ? { ease } : {}) } : {}) });
		const ops: IStudioOp[] = [keys('x', null), keys('y', null), keys('opacity', null), transition('in', null), transition('out', null)];
		switch (preset) {
			case 'fade':
				ops.splice(3, 2, transition('in', 'dissolve'), transition('out', 'dissolve'));
				break;
			case 'fadeUp':
				ops[1] = keys('y', [{ t: 0, value: Math.min(2, t.y + 0.06), ease: 'out' }, { t: length, value: t.y }]);
				ops[2] = keys('opacity', [{ t: 0, value: 0, ease: 'out' }, { t: length, value: t.opacity }]);
				break;
			case 'slideIn':
				ops[0] = keys('x', [{ t: 0, value: Math.max(-2, t.x - 0.6), ease: 'out' }, { t: length, value: t.x }]);
				ops[2] = keys('opacity', [{ t: 0, value: 0, ease: 'out' }, { t: micro(length / 2), value: t.opacity }]);
				break;
			case 'pop':
				ops[3] = transition('in', 'zoom', micro(Math.min(0.3, clip.duration / 2)), 'out');
				break;
			case 'inOut':
				ops[2] = keys('opacity', [{ t: 0, value: 0 }, { t: length, value: t.opacity }, { t: micro(clip.duration - length), value: t.opacity }, { t: clip.duration, value: 0 }]);
				break;
		}
		void this.session.apply(ops, preset === 'none' ? localize('voltStudio.animRemoved', "Removed text animation") : localize('voltStudio.animApplied', "Animated text: {0}", label));
	}

	//#endregion

	//#region Several clips, or none

	private renderMany(clips: readonly IStudioClip[]): void {
		const project = this.session.project;
		const controls = this.controls;
		const from = Math.min(...clips.map(clip => clip.start));
		const to = Math.max(...clips.map(studioClipEnd));
		this.renderHeader('layers', localize('voltStudio.manyClips', "{0} clips selected", clips.length), `${formatStudioTime(from)} ${EN_DASH} ${formatStudioTime(to)}`);
		const ids = clips.map(clip => clip.id);
		const now = () => ids.map(id => this.fresh(id)).filter((clip): clip is IStudioClip => !!clip);
		const track = (clip: IStudioClip): IStudioTrack | undefined => project.tracks.find(candidate => candidate.id === clip.trackId);
		const shared = (values: readonly number[]) => values.every(value => Math.abs(value - values[0]) < 1e-9);

		const section = controls.section(this.element, 'shared', localize('voltStudio.shared', "Shared"));
		const body = section.body;
		const field = (label: string, which: readonly IStudioClip[], read: (clip: IStudioClip) => number, options: IStudioSliderOptions, change: (clip: IStudioClip, value: number) => IStudioClip, op: (clip: IStudioClip, value: number) => IStudioOp) => {
			if (which.length < 2) {
				return false;
			}
			const values = which.map(read);
			const picked = new Set(which.map(clip => clip.id));
			this.sliderRow(body, label, values[0], {
				...options, mixed: !shared(values),
				live: value => {
					for (const clip of now().filter(candidate => picked.has(candidate.id))) {
						this.session.setLive(change(clip, value));
					}
				},
			}, value => this.apply(...now().filter(clip => picked.has(clip.id)).map(clip => op(clip, value))), which.length < clips.length ? localize('voltStudio.sharedSome', "Applies to {0} of the {1} clips", which.length, clips.length) : undefined);
			return true;
		};
		const sounding = clips.filter(clip => studioClipSounds(project, clip));
		const showing = clips.filter(clip => track(clip)?.kind !== 'audio');
		const timed = clips.filter(clip => { const asset = this.session.asset(clip); return !!asset && asset.kind !== 'image'; });
		const any = [
			field(localize('voltStudio.volume', "Volume"), sounding, clip => clip.volume, { min: 0, max: 2, step: 0.01, origin: 1, ...GAIN_FIELD }, (clip, value) => ({ ...clip, volume: value }), (clip, value) => ({ type: 'set_clip', id: clip.id, volume: value })),
			field(localize('voltStudio.opacity', "Opacity"), showing, clip => clip.transform?.opacity ?? 1, { min: 0, max: 1, step: 0.01, digits: 0, factor: 100, unit: '%' }, (clip, value) => ({ ...clip, transform: { ...(clip.transform ?? STUDIO_IDENTITY_TRANSFORM), opacity: value } }), (clip, value) => ({ type: 'set_transform', id: clip.id, opacity: value })),
			field(localize('voltStudio.inspSpeed', "Speed"), timed, clip => clip.speed, { min: 0.1, max: 4, step: 0.01, digits: 2, unit: STUDIO_TIMES, origin: 1 }, clip => clip, (clip, value) => ({ type: 'set_clip', id: clip.id, speed: value })),
		];
		if (!any.some(Boolean)) {
			controls.note(body, localize('voltStudio.sharedNone', "These clips have no property in common to set together."));
		} else if (clips.some(clip => clip.keyframes?.volume?.length || clip.keyframes?.opacity?.length)) {
			controls.note(body, localize('voltStudio.sharedAnimated', "Animated clips keep their keyframes; a value set here applies where they have none. {0} means the values differ.", STUDIO_MIXED));
		}
		const buttons = controls.row(this.element, '');
		buttons.row.classList.add('buttons');
		const duplicate = this.store.add(createVoltButton(buttons.value, 'secondary'));
		duplicate.label = localize('voltStudio.duplicate', "Duplicate");
		this.store.add(duplicate.onDidClick(() => void this.actions.duplicate()));
		const remove = this.store.add(createVoltButton(buttons.value, 'danger'));
		remove.label = localize('voltStudio.deleteClips', "Delete");
		this.store.add(remove.onDidClick(() => void this.actions.remove(false)));
	}

	private renderProject(): void {
		const project = this.session.project;
		const controls = this.controls;
		const facts = [`${project.width} ${STUDIO_TIMES} ${project.height}`, `${Math.round(project.fps * 1000) / 1000} fps`, formatStudioTime(this.session.duration)].join(STUDIO_DOT);
		this.renderHeader('settings-gear', project.name, facts, value => value && this.apply({ type: 'set_project', name: value }));

		const frame = controls.section(this.element, 'project', localize('voltStudio.project', "Project"));
		const preset = FRAMES.find(([width, height]) => width === project.width && height === project.height);
		type FrameId = `${number}x${number}` | 'custom';
		controls.dropdown<FrameId>(controls.row(frame.body, localize('voltStudio.frame', "Frame")).value, [
			...FRAMES.map(([width, height, ratio]) => ({ id: `${width}x${height}` as FrameId, label: `${ratio}${STUDIO_DOT}${width} ${STUDIO_TIMES} ${height}` })),
			...(preset ? [] : [{ id: 'custom' as FrameId, label: localize('voltStudio.frameCustom', "Custom") }]),
		], preset ? `${preset[0]}x${preset[1]}` as FrameId : 'custom', localize('voltStudio.frameAria', "Frame Size"), value => {
			const size = /^(\d+)x(\d+)$/.exec(value);
			if (size) {
				this.apply({ type: 'set_project', width: Number(size[1]), height: Number(size[2]) });
			}
		}, 220);
		const size = controls.row(frame.body, localize('voltStudio.frameSize', "Size"));
		controls.number(size.value, project.width, { min: 16, max: 8192, step: 2, digits: 0, tag: 'W', unit: 'px', title: localize('voltStudio.width', "Width, pixels") }, value => this.apply({ type: 'set_project', width: value }));
		controls.number(size.value, project.height, { min: 16, max: 8192, step: 2, digits: 0, tag: 'H', unit: 'px', title: localize('voltStudio.height', "Height, pixels") }, value => this.apply({ type: 'set_project', height: value }));
		const rate = controls.row(frame.body, localize('voltStudio.fps', "Frame rate"));
		controls.number(rate.value, project.fps, { min: 1, max: 240, step: 1, digits: 3, unit: 'fps' }, value => this.apply({ type: 'set_project', fps: value }));
		const rates = controls.well(rate.value);
		for (const fps of [24, 30, 60]) {
			const button = this.store.add(createVoltButton(rates, 'ghost'));
			button.label = String(fps);
			button.element.classList.add('volt-st-toggle', 'volt-st-mono');
			button.element.classList.toggle('active', Math.abs(project.fps - fps) < 0.01);
			this.store.add(button.onDidClick(() => this.apply({ type: 'set_project', fps })));
		}
		controls.color(controls.row(frame.body, localize('voltStudio.background', "Background")).value, project.background, value => /^#[0-9a-f]{6}$/i.test(value) && this.apply({ type: 'set_project', background: value }));
		controls.note(frame.body, localize('voltStudio.projectFacts', "{0} tracks, {1} clips, {2} media files", project.tracks.length, project.clips.length, project.assets.length));

		// The mix bus every sound ends in.
		const master = project.master ?? {};
		const bus = controls.section(this.element, 'master', localize('voltStudio.master', "Master"));
		bus.element.classList.toggle('changed', !!project.master);
		this.sliderRow(bus.body, localize('voltStudio.volume', "Volume"), master.volume ?? 1, { min: 0, max: 2, step: 0.01, origin: 1, ...GAIN_FIELD }, value => this.apply({ type: 'set_master', volume: value }));
		type LoudnessId = 'off' | 'custom' | `${number}`;
		const isPreset = master.loudness !== undefined && (LOUDNESS as readonly number[]).includes(master.loudness);
		const custom = master.loudness !== undefined && (this.customLoudness || !isPreset);
		const loudness = controls.row(bus.body, localize('voltStudio.loudness', "Loudness"), localize('voltStudio.loudnessTip', "The integrated loudness the export is brought to. -14 LUFS suits TikTok, Reels and YouTube; -16 podcasts; -23 broadcast."));
		controls.dropdown<LoudnessId>(loudness.value, [
			{ id: 'off', label: localize('voltStudio.loudnessOff', "Off"), description: localize('voltStudio.loudnessOffDesc', "The mix is exported as it is.") },
			{ id: '-14', label: '-14 LUFS', description: localize('voltStudio.loudness14', "Social video and streaming.") },
			{ id: '-16', label: '-16 LUFS', description: localize('voltStudio.loudness16', "Podcasts and spoken word.") },
			{ id: '-23', label: '-23 LUFS', description: localize('voltStudio.loudness23', "Broadcast (EBU R 128).") },
			{ id: 'custom', label: localize('voltStudio.loudnessCustom', "Custom") },
		], master.loudness === undefined ? 'off' : custom ? 'custom' : `${master.loudness}` as LoudnessId, localize('voltStudio.loudnessAria', "Loudness Target"), value => {
			this.customLoudness = value === 'custom';
			if (value === 'custom') {
				if (master.loudness === undefined) {
					this.apply({ type: 'set_master', loudness: -18 });
				} else {
					// Once the menu this came from has closed.
					this.built = undefined;
					this.stale = true;
					this.flushSoon();
				}
			} else {
				this.apply({ type: 'set_master', loudness: value === 'off' ? null : Number(value) });
			}
		}, 260);
		if (custom) {
			controls.number(loudness.value, master.loudness!, { min: -30, max: -8, step: 0.5, digits: 1, unit: 'LUFS', narrow: true, title: localize('voltStudio.loudnessValue', "Loudness target, LUFS") }, value => this.apply({ type: 'set_master', loudness: value }));
		}
		const limiter = controls.row(bus.body, localize('voltStudio.limiter', "Limiter"), localize('voltStudio.limiterTip', "A true-peak limiter at -1 dBTP on the export."));
		controls.switch(limiter.value, !!master.limiter, localize('voltStudio.limiterSwitch', "True-Peak Limiter"), next => this.apply({ type: 'set_master', limiter: next }));
		append(limiter.value, $('span.volt-st-insp-inline.volt-st-mono')).textContent = master.limiter ? '-1.0 dBTP' : '';

		const range = this.session.range;
		if (range) {
			const section = controls.section(this.element, 'range', localize('voltStudio.range', "Range"));
			controls.note(section.body, `${formatStudioTime(range.from)} ${EN_DASH} ${formatStudioTime(range.to)} (${formatStudioTime(range.to - range.from)})`).classList.add('volt-st-mono');
			const buttons = controls.row(section.body, '');
			buttons.row.classList.add('buttons');
			const cut = this.store.add(createVoltButton(buttons.value, 'secondary'));
			cut.label = localize('voltStudio.cutRange', "Cut Out and Close Gap");
			this.store.add(cut.onDidClick(() => void this.actions.remove(true)));
			const clear = this.store.add(createVoltButton(buttons.value, 'ghost'));
			clear.label = localize('voltStudio.inspClearRange', "Clear");
			this.store.add(clear.onDidClick(() => this.session.setRange(undefined)));
		} else {
			controls.note(this.element, localize('voltStudio.selectHint', "Select a clip to edit it. Shift-drag on the ruler marks a range.")).classList.add('hint');
		}
	}

	//#endregion
}
