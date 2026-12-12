/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { IListRenderer } from '../../../../../../base/browser/ui/list/list.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { IStudioEqParams, studioCompressorOut, studioEqResponse, studioFrequencyToUnit, studioLogFrequencies, studioUnitToFrequency } from '../../../../../services/voltRuntime/common/studio/studioMath.js';
import { IStudioClip, IStudioEffect, IStudioEffectInfo, STUDIO_EFFECTS, StudioEffectRange, StudioEffectType } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { IVoltMenuSection, showVoltMenu } from '../../ui/menu/voltMenu.js';
import { IStudioControlHost, IStudioNumberHandle, IStudioSliderHandle, StudioControls } from './studioInspectorControls.js';

//#region What there is to add

const GROUP_WORDS: Readonly<Record<IStudioEffectInfo['group'], () => string>> = {
	color: () => localize('voltStudio.fxGroupColor', "Color"),
	look: () => localize('voltStudio.fxGroupLook', "Look"),
	fade: () => localize('voltStudio.fxGroupFade', "Fade"),
	tone: () => localize('voltStudio.fxGroupTone', "Tone"),
	dynamics: () => localize('voltStudio.fxGroupDynamics', "Dynamics"),
	space: () => localize('voltStudio.fxGroupSpace', "Space"),
	repair: () => localize('voltStudio.fxGroupRepair', "Repair"),
};

/** A parameter's name as a label, where its key does not read well on its own. */
const PARAM_WORDS: Readonly<Record<string, () => string>> = {
	value: () => localize('voltStudio.paramAmount', "Amount"),
	amount: () => localize('voltStudio.paramAmount', "Amount"),
	stops: () => localize('voltStudio.paramStops', "Stops"),
	degrees: () => localize('voltStudio.paramDegrees', "Angle"),
	radius: () => localize('voltStudio.paramRadius', "Radius"),
	seconds: () => localize('voltStudio.paramLength', "Length"),
	freq: () => localize('voltStudio.paramFrequency', "Frequency"),
	semitones: () => localize('voltStudio.paramSemitones', "Semitones"),
	drive: () => localize('voltStudio.paramDrive', "Drive"),
	threshold: () => localize('voltStudio.paramThreshold', "Threshold"),
	ratio: () => localize('voltStudio.paramRatio', "Ratio"),
	attack: () => localize('voltStudio.paramAttack', "Attack"),
	release: () => localize('voltStudio.paramRelease', "Release"),
	makeup: () => localize('voltStudio.paramMakeup', "Make-up"),
	ceiling: () => localize('voltStudio.paramCeiling', "Ceiling"),
	target: () => localize('voltStudio.paramTarget', "Target"),
	mix: () => localize('voltStudio.paramMix', "Mix"),
	size: () => localize('voltStudio.paramSize', "Size"),
	time: () => localize('voltStudio.paramTime', "Time"),
	feedback: () => localize('voltStudio.paramFeedback', "Feedback"),
	intensity: () => localize('voltStudio.paramIntensity', "Intensity"),
	highlights: () => localize('voltStudio.paramHighlights', "Highlights"),
	shadows: () => localize('voltStudio.paramShadows', "Shadows"),
	whites: () => localize('voltStudio.paramWhites', "Whites"),
	blacks: () => localize('voltStudio.paramBlacks', "Blacks"),
};

export function studioParamLabel(name: string): string {
	const known = PARAM_WORDS[name];
	if (known) {
		return known();
	}
	const spaced = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** How a parameter's range is stepped and written: fine for a small range, whole numbers for a wide one. */
export function studioParamShape(range: StudioEffectRange): { readonly step: number; readonly digits: number } {
	const span = range[1] - range[0];
	return span <= 6 ? { step: 0.01, digits: 2 } : span <= 60 ? { step: 0.1, digits: 1 } : { step: 1, digits: 0 };
}

function paramSpec(type: StudioEffectType): Readonly<Record<string, StudioEffectRange>> {
	return STUDIO_EFFECTS[type].params;
}

function paramUnits(type: StudioEffectType): Readonly<Record<string, string>> {
	return (STUDIO_EFFECTS[type] as IStudioEffectInfo).units ?? {};
}

/** An effect's numbers as the table has them when it is added. */
export function studioEffectDefaults(type: StudioEffectType): Record<string, number> {
	return Object.fromEntries(Object.entries(paramSpec(type)).map(([name, range]) => [name, range[2]]));
}

/** A ready-made set of effects, added together. */
export interface IStudioEffectPreset {
	readonly id: string;
	readonly kind: 'video' | 'audio';
	readonly label: () => string;
	readonly description: () => string;
	readonly effects: readonly (readonly [StudioEffectType, Readonly<Record<string, number>>])[];
}

export const STUDIO_EFFECT_PRESETS: readonly IStudioEffectPreset[] = [
	{
		id: 'cinematic', kind: 'video',
		label: () => localize('voltStudio.presetCinematic', "Cinematic"),
		description: () => localize('voltStudio.presetCinematicDesc', "Soft contrast curve, muted color, vignette, a little grain"),
		effects: [['contrast', { value: 1.1 }], ['saturation', { value: 0.88 }], ['temperature', { value: 0.08 }], ['curve', { amount: 0.35 }], ['vignette', { amount: 0.35 }], ['grain', { amount: 0.12 }]],
	},
	{
		id: 'punchy', kind: 'video',
		label: () => localize('voltStudio.presetPunchy', "Punchy"),
		description: () => localize('voltStudio.presetPunchyDesc', "More contrast and color, sharper"),
		effects: [['contrast', { value: 1.25 }], ['saturation', { value: 1.3 }], ['curve', { amount: 0.2 }], ['sharpen', { amount: 0.8 }]],
	},
	{
		id: 'warm', kind: 'video',
		label: () => localize('voltStudio.presetWarm', "Warm"),
		description: () => localize('voltStudio.presetWarmDesc', "Warmer white balance, slightly brighter and richer"),
		effects: [['exposure', { stops: 0.15 }], ['temperature', { value: 0.3 }], ['tint', { value: 0.04 }], ['saturation', { value: 1.1 }]],
	},
	{
		id: 'cleanVoice', kind: 'audio',
		label: () => localize('voltStudio.presetCleanVoice', "Clean Voice"),
		description: () => localize('voltStudio.presetCleanVoiceDesc', "High-pass at 80 Hz, gentle compression, presence lift"),
		effects: [['highpass', { freq: 80 }], ['compressor', { threshold: -20, ratio: 3, attack: 10, release: 150, makeup: 3 }], ['eq', { low: -2, mid: 3, high: 1.5, lowFreq: 120, midFreq: 3200, highFreq: 9000 }]],
	},
	{
		id: 'radio', kind: 'audio',
		label: () => localize('voltStudio.presetRadio', "Radio"),
		description: () => localize('voltStudio.presetRadioDesc', "Narrow band, some grit, squeezed hard"),
		effects: [['highpass', { freq: 320 }], ['lowpass', { freq: 3400 }], ['distortion', { drive: 0.25 }], ['compressor', { threshold: -24, ratio: 6, attack: 5, release: 120, makeup: 6 }]],
	},
	{
		id: 'loudMaster', kind: 'audio',
		label: () => localize('voltStudio.presetLoudMaster', "Loud Master"),
		description: () => localize('voltStudio.presetLoudMasterDesc', "Glue compression, -14 LUFS, limited at -1 dB"),
		effects: [['compressor', { threshold: -16, ratio: 4, attack: 15, release: 200, makeup: 4 }], ['normalize', { target: -14 }], ['limiter', { ceiling: -1 }]],
	},
];

export type StudioEffectPick = { readonly effect: StudioEffectType } | { readonly preset: IStudioEffectPreset };

/** The "+" menu of an effect stack: presets first, then the effects of its kind by group. */
export function showStudioEffectMenu(contextViewService: IContextViewService, anchor: HTMLElement, kind: 'video' | 'audio', hidden: ReadonlySet<StudioEffectType>, onPick: (pick: StudioEffectPick) => void): IDisposable {
	const sections: IVoltMenuSection<StudioEffectPick>[] = [{
		id: 'presets',
		title: localize('voltStudio.fxPresets', "Presets"),
		items: STUDIO_EFFECT_PRESETS.filter(preset => preset.kind === kind).map(preset => ({ id: `preset:${preset.id}`, label: preset.label(), tooltip: preset.description(), data: { preset } })),
	}];
	const types = (Object.keys(STUDIO_EFFECTS) as StudioEffectType[]).filter(type => STUDIO_EFFECTS[type].kind === kind && !hidden.has(type));
	for (const group of Object.keys(GROUP_WORDS) as IStudioEffectInfo['group'][]) {
		const items = types.filter(type => STUDIO_EFFECTS[type].group === group);
		if (items.length) {
			sections.push({ id: group, title: GROUP_WORDS[group](), items: items.map(type => ({ id: type, label: STUDIO_EFFECTS[type].label, data: { effect: type } })) });
		}
	}
	return showVoltMenu<StudioEffectPick>(contextViewService, {
		anchor,
		position: 'below',
		align: 'right',
		width: 220,
		ariaLabel: localize('voltStudio.addEffectAria', "Add Effect"),
		sections,
		onPick: item => onPick(item.data),
	});
}

//#endregion

//#region Drawings

interface IGraph {
	readonly canvas: HTMLCanvasElement;
	draw(): void;
}

function graphContext(canvas: HTMLCanvasElement, height: number): { readonly ctx: CanvasRenderingContext2D; readonly width: number; readonly ink: string; readonly accent: string } | undefined {
	const window = getWindow(canvas);
	const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
	// In a folded section nothing has a width yet: the panel's own, less the graph's margins.
	const panel = canvas.closest('.volt-st-inspector')?.clientWidth;
	const width = Math.max(120, Math.round(canvas.clientWidth || (panel ? panel - 24 : 252)));
	if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
	}
	const ctx = canvas.getContext('2d');
	if (!ctx) {
		return undefined;
	}
	const style = window.getComputedStyle(canvas);
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	ctx.clearRect(0, 0, width, height);
	return { ctx, width, ink: style.color || 'rgb(204, 204, 204)', accent: style.getPropertyValue('--volt-st-blue').trim() || '#3794ff' };
}

const EQ_HEIGHT = 96;
const EQ_DB = 24;
const EQ_BANDS = [['low', 'lowFreq'], ['mid', 'midFreq'], ['high', 'highFreq']] as const;
const COMPRESSOR_HEIGHT = 72;
const COMPRESSOR_FLOOR = -60;

//#endregion

/** What the stack needs from the inspector. */
export interface IStudioEffectStackHost extends IStudioControlHost {
	/** The clip as it is now (never the one a row was drawn for). */
	clip(): IStudioClip | undefined;
	/** Shows the clip this way in the preview until the next change. */
	live(clip: IStudioClip): void;
	apply(...ops: IStudioOp[]): void;
	isOpen(effectId: string): boolean;
	setOpen(effectId: string, open: boolean): void;
}

interface IEffectTemplate {
	readonly row: HTMLElement;
	readonly head: HTMLElement;
	readonly grip: HTMLElement;
	readonly eye: HTMLElement;
	readonly twistie: HTMLElement;
	readonly name: HTMLElement;
	readonly detail: HTMLElement;
	readonly actions: HTMLElement;
	readonly body: HTMLElement;
	readonly store: DisposableStore;
}

const HEAD_HEIGHT = 28;
const PARAM_ROW = 28;
const BODY_PAD = 8;

/**
 * A clip's effects of one kind (picture or sound) as a list, in the order they apply: each row has
 * a handle to reorder it (or Alt+Up / Alt+Down), an eye to switch it off, its name, and Reset and
 * Remove; opening a row shows its numbers as controls. The equalizer draws its real response with
 * a dot per band to drag; the compressor its transfer curve.
 */
export class StudioEffectStack extends Disposable {

	readonly element: HTMLElement;
	private readonly list: WorkbenchList<IStudioEffect>;
	private readonly line: HTMLElement;
	private readonly drag = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		parent: HTMLElement,
		private readonly effects: readonly IStudioEffect[],
		private readonly host: IStudioEffectStackHost,
		ariaLabel: string,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.element = append(parent, $('.volt-st-fx-list'));
		const listHost = append(this.element, $('.volt-st-fx-host'));
		this.line = append(this.element, $('.volt-st-fx-line'));
		this.line.hidden = true;
		const renderer: IListRenderer<IStudioEffect, IEffectTemplate> = {
			templateId: 'effect',
			renderTemplate: container => {
				const row = append(container, $('.volt-st-fx'));
				const head = append(row, $('.volt-st-fx-head'));
				const grip = append(head, $('span.volt-st-fx-grip.codicon.codicon-gripper'));
				const eye = append(head, $('.volt-st-fx-eye'));
				const twistie = append(head, $('span.volt-st-fx-twistie.codicon.codicon-chevron-right'));
				const name = append(head, $('span.volt-st-fx-name'));
				const detail = append(head, $('span.volt-st-fx-detail'));
				const actions = append(head, $('.volt-st-fx-actions'));
				const body = append(row, $('.volt-st-fx-body'));
				return { row, head, grip, eye, twistie, name, detail, actions, body, store: new DisposableStore() };
			},
			renderElement: (effect, index, template) => this.renderRow(effect, index, template),
			disposeElement: (_effect, _index, template) => template.store.clear(),
			disposeTemplate: template => template.store.dispose(),
		};
		this.list = this._register(instantiationService.createInstance(WorkbenchList<IStudioEffect>, 'VoltStudioEffects', listHost, { getHeight: effect => this.height(effect), getTemplateId: () => 'effect' }, [renderer], {
			identityProvider: { getId: (effect: IStudioEffect) => effect.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			setRowLineHeight: false,
			// The list is as tall as its rows: the wheel belongs to the panel around it.
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => ariaLabel,
				getAriaLabel: (effect: IStudioEffect) => `${STUDIO_EFFECTS[effect.type].label}${effect.off ? `, ${localize('voltStudio.effectOffAria', "off")}` : ''}`,
			},
		}));
		// A row is only ever acted on, never left selected: a tall open row would sit in the selection colour.
		this._register(this.list.onDidChangeSelection(e => {
			if (e.elements.length) {
				this.list.setSelection([]);
			}
		}));
		// Enter, or a click on the row's header, opens and closes it.
		this._register(this.list.onDidOpen(e => {
			const target = e.browserEvent?.target as HTMLElement | undefined;
			// A click lands inside a row (the header opens it; its buttons, its handle and its controls do not); a key lands on the list.
			const inRow = !!target && typeof target.closest === 'function' && !!target.closest('.volt-st-fx');
			if (!e.element || (inRow && (!target!.closest('.volt-st-fx-head') || target!.closest('.volt-button') || target!.closest('.volt-st-fx-grip')))) {
				return;
			}
			this.toggleOpen(e.element);
		}));
		this._register(this.list.onKeyDown(e => {
			const focused = this.list.getFocusedElements()[0];
			if (!focused || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			const from = this.effects.findIndex(effect => effect.id === focused.id);
			this.move(focused, e.key === 'ArrowUp' ? from - 1 : from + 2);
		}));
		this.layout();
		this.list.splice(0, 0, [...this.effects]);
	}

	private hasBody(effect: IStudioEffect): boolean {
		return Object.keys(paramSpec(effect.type)).length > 0;
	}

	private height(effect: IStudioEffect): number {
		if (!this.host.isOpen(effect.id) || !this.hasBody(effect)) {
			return HEAD_HEIGHT;
		}
		const count = Object.keys(paramSpec(effect.type)).length;
		if (effect.type === 'eq') {
			return HEAD_HEIGHT + EQ_HEIGHT + 4 + EQ_BANDS.length * PARAM_ROW + BODY_PAD;
		}
		return HEAD_HEIGHT + (effect.type === 'compressor' ? COMPRESSOR_HEIGHT + 4 : 0) + count * PARAM_ROW + BODY_PAD;
	}

	private layout(): void {
		const total = this.effects.reduce((sum, effect) => sum + this.height(effect), 0);
		this.element.style.height = `${total}px`;
		this.list.layout(total);
	}

	private toggleOpen(effect: IStudioEffect): void {
		if (!this.hasBody(effect)) {
			return;
		}
		this.host.setOpen(effect.id, !this.host.isOpen(effect.id));
		const index = this.effects.findIndex(candidate => candidate.id === effect.id);
		this.layout();
		// The same element again: its height is asked for anew and its row drawn open or shut.
		this.list.splice(index, 1, [effect]);
		this.list.setFocus([index]);
	}

	//#region A row

	private renderRow(effect: IStudioEffect, _index: number, template: IEffectTemplate): void {
		template.store.clear();
		clearNode(template.eye);
		clearNode(template.actions);
		clearNode(template.body);
		const info: IStudioEffectInfo = STUDIO_EFFECTS[effect.type];
		const open = this.host.isOpen(effect.id) && this.hasBody(effect);
		const controls = new StudioControls(template.store, this.contextViewService, this.host);
		template.row.classList.toggle('off', !!effect.off);
		template.row.classList.toggle('open', open);
		template.row.classList.toggle('leaf', !this.hasBody(effect));
		template.name.textContent = info.label;
		template.detail.textContent = effect.file ? effect.file.replace(/^.*[\\/]/, '') : '';
		template.detail.hidden = !effect.file;
		setAgentTooltip(template.detail, effect.file);
		setAgentTooltip(template.grip, localize('voltStudio.fxReorder', "Drag to reorder (effects apply top to bottom)"));
		const id = effect.id;
		const clipId = this.host.clip()?.id;
		if (!clipId) {
			return;
		}
		controls.iconButton(template.eye, effect.off ? 'eye-closed' : 'eye', effect.off ? localize('voltStudio.fxEnable', "Turn On") : localize('voltStudio.fxDisable', "Turn Off"), () => this.host.apply({ type: 'update_effect', clip: clipId, id, off: !effect.off }));
		if (this.hasBody(effect)) {
			controls.iconButton(template.actions, 'discard', localize('voltStudio.fxReset', "Reset to Defaults"), () => this.host.apply({ type: 'update_effect', clip: clipId, id, params: studioEffectDefaults(effect.type) }));
		}
		controls.iconButton(template.actions, 'close', localize('voltStudio.removeEffect', "Remove Effect"), () => this.host.apply({ type: 'remove_effect', clip: clipId, id }));
		template.store.add(addDisposableListener(template.grip, EventType.POINTER_DOWN, (down: PointerEvent) => this.startReorder(effect, template.grip, down)));
		if (open) {
			this.renderBody(effect, template.body, controls);
		}
	}

	private renderBody(effect: IStudioEffect, body: HTMLElement, controls: StudioControls): void {
		const spec = paramSpec(effect.type);
		const units = paramUnits(effect.type);
		const params: Record<string, number> = { ...studioEffectDefaults(effect.type), ...effect.params };
		const id = effect.id;
		const live = () => {
			const clip = this.host.clip();
			if (clip) {
				this.host.live({ ...clip, effects: clip.effects?.map(candidate => candidate.id === id ? { ...candidate, params: { ...params } } : candidate) });
			}
		};
		const commit = (patch: Record<string, number>) => {
			const clip = this.host.clip();
			if (clip) {
				this.host.apply({ type: 'update_effect', clip: clip.id, id, params: patch });
			}
		};
		let graph: IGraph | undefined;
		const sliders = new Map<string, IStudioSliderHandle>();
		const fields = new Map<string, IStudioNumberHandle>();

		if (effect.type === 'eq') {
			graph = this.eqGraph(body, params, controls.store, () => {
				for (const [name, field] of fields) {
					field.set(params[name]);
				}
				live();
			}, commit);
			// A band a row: its gain and its frequency, both to scrub or type.
			const bandWords = [localize('voltStudio.eqLow', "Low"), localize('voltStudio.eqMid', "Mid"), localize('voltStudio.eqHigh', "High")];
			EQ_BANDS.forEach(([gain, freq], index) => {
				const row = controls.row(body, bandWords[index]);
				for (const name of [gain, freq]) {
					const range = spec[name];
					const isFreq = name === freq;
					fields.set(name, controls.number(row.value, params[name], {
						min: range[0], max: range[1], step: isFreq ? Math.max(1, Math.round(range[2] / 50)) : 0.1, digits: isFreq ? 0 : 1, unit: units[name],
						tag: isFreq ? 'F' : 'G', title: isFreq ? localize('voltStudio.eqFreqTip', "{0} band frequency", bandWords[index]) : localize('voltStudio.eqGainTip', "{0} band gain", bandWords[index]),
						live: value => {
							params[name] = value;
							graph?.draw();
							live();
						},
					}, value => {
						params[name] = value;
						graph?.draw();
						commit({ [name]: value });
					}));
				}
			});
			return;
		}

		if (effect.type === 'compressor') {
			graph = this.compressorGraph(body, params);
		}
		for (const [name, range] of Object.entries(spec)) {
			const shape = studioParamShape(range);
			const isFreq = units[name] === 'Hz';
			const row = controls.row(body, studioParamLabel(name));
			sliders.set(name, controls.slider(row.value, params[name], {
				min: range[0], max: range[1], step: shape.step, digits: isFreq ? 0 : shape.digits, unit: units[name], origin: range[2], log: isFreq,
				from: range[0] < 0 && range[1] > 0 ? 0 : undefined,
				title: studioParamLabel(name),
				live: value => {
					params[name] = value;
					graph?.draw();
					live();
				},
			}, value => {
				params[name] = value;
				graph?.draw();
				commit({ [name]: value });
			}));
		}
	}

	//#endregion

	//#region Drawings

	/** The equalizer's response from 20 Hz to 20 kHz, +/-24 dB, with a dot per band: across is its frequency, up its gain. */
	private eqGraph(parent: HTMLElement, params: Record<string, number>, store: DisposableStore, onLive: () => void, commit: (patch: Record<string, number>) => void): IGraph {
		const canvas = append(parent, $('canvas.volt-st-graph.eq')) as HTMLCanvasElement;
		canvas.style.height = `${EQ_HEIGHT}px`;
		canvas.setAttribute('role', 'img');
		canvas.setAttribute('aria-label', localize('voltStudio.eqGraphAria', "Equalizer response"));
		setAgentTooltip(canvas, localize('voltStudio.eqGraphTip', "Drag a band's dot: across for frequency, up and down for gain. Double-click a dot to flatten it."));
		const spec = paramSpec('eq');
		let held = -1;
		let width = 236;
		const x = (freq: number) => studioFrequencyToUnit(freq) * width;
		const y = (db: number) => EQ_HEIGHT / 2 - Math.max(-EQ_DB, Math.min(EQ_DB, db)) / EQ_DB * (EQ_HEIGHT / 2 - 6);
		const draw = () => {
			const g = graphContext(canvas, EQ_HEIGHT);
			if (!g) {
				return;
			}
			const { ctx, ink, accent } = g;
			width = g.width;
			// Decades and 12 dB lines, faint; the 0 dB line a little less so.
			ctx.strokeStyle = ink;
			ctx.lineWidth = 1;
			ctx.globalAlpha = 0.08;
			ctx.beginPath();
			for (const freq of [100, 1000, 10000]) {
				ctx.moveTo(Math.round(x(freq)) + 0.5, 0);
				ctx.lineTo(Math.round(x(freq)) + 0.5, EQ_HEIGHT);
			}
			for (const db of [-12, 12]) {
				ctx.moveTo(0, Math.round(y(db)) + 0.5);
				ctx.lineTo(width, Math.round(y(db)) + 0.5);
			}
			ctx.stroke();
			ctx.globalAlpha = 0.2;
			ctx.beginPath();
			ctx.moveTo(0, Math.round(y(0)) + 0.5);
			ctx.lineTo(width, Math.round(y(0)) + 0.5);
			ctx.stroke();
			const freqs = studioLogFrequencies(Math.max(2, Math.round(width / 2)));
			const response = studioEqResponse(params as unknown as IStudioEqParams, freqs);
			ctx.beginPath();
			response.forEach((db, index) => {
				const px = index / (freqs.length - 1) * width;
				if (index === 0) {
					ctx.moveTo(px, y(db));
				} else {
					ctx.lineTo(px, y(db));
				}
			});
			ctx.globalAlpha = 0.9;
			ctx.lineWidth = 1.5;
			ctx.lineJoin = 'round';
			ctx.stroke();
			// What it lifts or cuts, shaded towards the 0 dB line.
			ctx.lineTo(width, y(0));
			ctx.lineTo(0, y(0));
			ctx.closePath();
			ctx.globalAlpha = 0.1;
			ctx.fillStyle = accent;
			ctx.fill();
			EQ_BANDS.forEach(([gain, freq], index) => {
				const px = x(params[freq]);
				const py = y(params[gain]);
				ctx.globalAlpha = 1;
				ctx.fillStyle = index === held ? accent : ink;
				ctx.beginPath();
				ctx.arc(px, py, index === held ? 4.5 : 3.5, 0, Math.PI * 2);
				ctx.fill();
			});
			ctx.globalAlpha = 1;
		};
		const nearest = (e: PointerEvent): number => {
			const box = canvas.getBoundingClientRect();
			let best = -1;
			let distance = 14;
			EQ_BANDS.forEach(([gain, freq], index) => {
				const d = Math.hypot(e.clientX - box.left - x(params[freq]), e.clientY - box.top - y(params[gain]));
				if (d < distance) {
					distance = d;
					best = index;
				}
			});
			return best;
		};
		const drag = store.add(new MutableDisposable<DisposableStore>());
		store.add(addDisposableListener(canvas, EventType.POINTER_DOWN, (down: PointerEvent) => {
			// Measured again: the panel may have been a different width when this was last drawn.
			draw();
			const band = nearest(down);
			if (down.button !== 0 || band < 0) {
				return;
			}
			down.preventDefault();
			const [gain, freq] = EQ_BANDS[band];
			if (down.detail >= 2) {
				if (params[gain] !== 0) {
					params[gain] = 0;
					draw();
					onLive();
					commit({ [gain]: 0 });
				}
				return;
			}
			canvas.setPointerCapture(down.pointerId);
			const listeners = drag.value = new DisposableStore();
			const start = { gain: params[gain], freq: params[freq] };
			const startUnit = studioFrequencyToUnit(start.freq);
			held = band;
			this.host.hold();
			draw();
			listeners.add(addDisposableListener(canvas, EventType.POINTER_MOVE, (e: PointerEvent) => {
				const fine = e.shiftKey ? 0.25 : 1;
				const nextFreq = studioUnitToFrequency(Math.min(1, Math.max(0, startUnit + (e.clientX - down.clientX) / width * fine)));
				const nextGain = start.gain - (e.clientY - down.clientY) / (EQ_HEIGHT / 2 - 6) * EQ_DB * fine;
				params[freq] = Math.round(Math.min(spec[freq][1], Math.max(spec[freq][0], nextFreq)));
				// It catches on flat.
				params[gain] = Math.abs(nextGain) < 0.4 ? 0 : Math.round(Math.min(spec[gain][1], Math.max(spec[gain][0], nextGain)) * 10) / 10;
				draw();
				onLive();
			}));
			const up = () => {
				drag.clear();
				held = -1;
				draw();
				if (params[gain] !== start.gain || params[freq] !== start.freq) {
					commit({ [gain]: params[gain], [freq]: params[freq] });
				} else {
					this.host.cancelLive();
				}
				this.host.release();
			};
			listeners.add(addDisposableListener(canvas, EventType.POINTER_UP, up));
			listeners.add(addDisposableListener(canvas, 'pointercancel', up));
		}));
		store.add(addDisposableListener(canvas, EventType.POINTER_MOVE, (e: PointerEvent) => {
			if (held < 0) {
				canvas.classList.toggle('over', nearest(e) >= 0);
			}
		}));
		draw();
		return { canvas, draw };
	}

	/** The compressor's transfer curve: level in across, level out up, from -60 dB to 0. */
	private compressorGraph(parent: HTMLElement, params: Record<string, number>): IGraph {
		const canvas = append(parent, $('canvas.volt-st-graph.compressor')) as HTMLCanvasElement;
		canvas.style.height = `${COMPRESSOR_HEIGHT}px`;
		canvas.setAttribute('role', 'img');
		canvas.setAttribute('aria-label', localize('voltStudio.compressorGraphAria', "Compressor transfer curve"));
		const draw = () => {
			const g = graphContext(canvas, COMPRESSOR_HEIGHT);
			if (!g) {
				return;
			}
			const { ctx, width, ink, accent } = g;
			// A square plot at the left; the numbers that matter beside it.
			const side = COMPRESSOR_HEIGHT - 8;
			const left = 4;
			const top = 4;
			const px = (db: number) => left + (Math.max(COMPRESSOR_FLOOR, Math.min(0, db)) - COMPRESSOR_FLOOR) / -COMPRESSOR_FLOOR * side;
			const py = (db: number) => top + side - (Math.max(COMPRESSOR_FLOOR, Math.min(0, db)) - COMPRESSOR_FLOOR) / -COMPRESSOR_FLOOR * side;
			ctx.strokeStyle = ink;
			ctx.lineWidth = 1;
			ctx.globalAlpha = 0.14;
			ctx.strokeRect(left + 0.5, top + 0.5, side, side);
			// One to one, and where the squeeze begins.
			ctx.beginPath();
			ctx.moveTo(px(COMPRESSOR_FLOOR), py(COMPRESSOR_FLOOR));
			ctx.lineTo(px(0), py(0));
			ctx.moveTo(Math.round(px(params.threshold)) + 0.5, top);
			ctx.lineTo(Math.round(px(params.threshold)) + 0.5, top + side);
			ctx.stroke();
			ctx.globalAlpha = 0.9;
			ctx.lineWidth = 1.5;
			ctx.lineJoin = 'round';
			ctx.beginPath();
			for (let db = COMPRESSOR_FLOOR; db <= 0; db += 1) {
				const out = studioCompressorOut(db, params.threshold, params.ratio, params.makeup);
				if (db === COMPRESSOR_FLOOR) {
					ctx.moveTo(px(db), py(out));
				} else {
					ctx.lineTo(px(db), py(out));
				}
			}
			ctx.stroke();
			ctx.globalAlpha = 1;
			ctx.fillStyle = accent;
			ctx.beginPath();
			ctx.arc(px(params.threshold), py(studioCompressorOut(params.threshold, params.threshold, params.ratio, params.makeup)), 3, 0, Math.PI * 2);
			ctx.fill();
			// How much a full-level sound is turned down.
			const reduction = studioCompressorOut(0, params.threshold, params.ratio, 0);
			const style = getWindow(canvas).getComputedStyle(canvas);
			ctx.font = `10px ${style.getPropertyValue('--volt-st-mono').trim() || 'monospace'}`;
			ctx.textBaseline = 'top';
			ctx.fillStyle = ink;
			const lines: [string, string][] = [
				[localize('voltStudio.compressorRatio', "Ratio"), `${Math.round(params.ratio * 10) / 10}:1`],
				[localize('voltStudio.compressorReduction', "Reduction at 0 dB"), `${Math.round(reduction * 10) / 10} dB`],
				[localize('voltStudio.compressorOut', "Out at 0 dB"), `${Math.round((reduction + params.makeup) * 10) / 10} dB`],
			];
			const textLeft = left + side + 12;
			if (width - textLeft > 90) {
				lines.forEach(([label, value], index) => {
					ctx.globalAlpha = 0.5;
					ctx.fillText(label, textLeft, top + 6 + index * 18, width - textLeft - 60);
					ctx.globalAlpha = 0.9;
					ctx.textAlign = 'right';
					ctx.fillText(value, width - 4, top + 6 + index * 18);
					ctx.textAlign = 'left';
				});
			}
			ctx.globalAlpha = 1;
		};
		draw();
		return { canvas, draw };
	}

	//#endregion

	//#region Order

	/** Where an effect of this stack goes among all of the clip's effects, for a slot among the stack's own rows. */
	private move(effect: IStudioEffect, slot: number): void {
		const clip = this.host.clip();
		const from = this.effects.findIndex(candidate => candidate.id === effect.id);
		const target = Math.max(0, Math.min(this.effects.length, slot));
		if (!clip?.effects || from < 0 || target === from || target === from + 1) {
			return;
		}
		const mine = this.effects.filter(candidate => candidate.id !== effect.id);
		const all = clip.effects.filter(candidate => candidate.id !== effect.id);
		const place = target > from ? target - 1 : target;
		let index: number;
		if (place < mine.length) {
			index = all.findIndex(candidate => candidate.id === mine[place].id);
		} else {
			const last = mine.length ? all.findIndex(candidate => candidate.id === mine[mine.length - 1].id) : -1;
			index = last >= 0 ? last + 1 : all.length;
		}
		if (index >= 0) {
			this.host.apply({ type: 'move_effect', clip: clip.id, id: effect.id, index });
		}
	}

	private startReorder(effect: IStudioEffect, grip: HTMLElement, down: PointerEvent): void {
		if (down.button !== 0 || this.effects.length < 2) {
			return;
		}
		down.preventDefault();
		down.stopPropagation();
		grip.setPointerCapture(down.pointerId);
		const listeners = this.drag.value = new DisposableStore();
		// Each row's top edge, and the bottom of the last.
		const edges = [0];
		for (const candidate of this.effects) {
			edges.push(edges[edges.length - 1] + this.height(candidate));
		}
		const box = this.element.getBoundingClientRect();
		const from = this.effects.findIndex(candidate => candidate.id === effect.id);
		let slot = from;
		this.host.hold();
		this.element.classList.add('reordering');
		listeners.add(addDisposableListener(grip, EventType.POINTER_MOVE, (e: PointerEvent) => {
			const y = e.clientY - box.top;
			let best = 0;
			for (let i = 0; i < edges.length; i++) {
				if (Math.abs(edges[i] - y) < Math.abs(edges[best] - y)) {
					best = i;
				}
			}
			slot = best;
			const moves = slot !== from && slot !== from + 1;
			this.line.hidden = !moves;
			this.line.style.transform = `translateY(${edges[slot] - 1}px)`;
		}));
		const up = () => {
			this.drag.clear();
			this.line.hidden = true;
			this.element.classList.remove('reordering');
			this.host.release();
			this.move(effect, slot);
		};
		listeners.add(addDisposableListener(grip, EventType.POINTER_UP, up));
		listeners.add(addDisposableListener(grip, 'pointercancel', up));
	}

	//#endregion
}
