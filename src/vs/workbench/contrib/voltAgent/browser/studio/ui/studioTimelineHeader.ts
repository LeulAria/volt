/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { IStudioTrack, StudioTrackKind } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { studioPanLabel, studioVolumeDb } from './studioTimelineMath.js';

const KIND_ICONS: Readonly<Record<StudioTrackKind, string>> = { video: 'device-camera-video', overlay: 'file-media', text: 'symbol-string', audio: 'unmute' };

export type StudioTrackToggle = 'muted' | 'solo' | 'locked' | 'hidden';

/** What a track header asks of the timeline it sits in. */
export interface IStudioTrackHeaderHost {
	apply(ops: readonly IStudioOp[]): void;
	/** A toggle was clicked: the timeline flips it for the track and for the tracks grouped with it. */
	toggle(track: IStudioTrack, field: StudioTrackToggle): void;
	/** Words beside the pointer while a control is dragged; undefined takes them away. */
	readout(event: { readonly clientX: number; readonly clientY: number } | undefined, text?: string): void;
	/** The header's bottom edge was dragged (or double-clicked: undefined, back to the kind's height). */
	resize(trackId: string, height: number | undefined): void;
	laneHeight(trackId: string): number;
}

/** Whether a track of this kind sounds (and so has mute, solo, a fader and a pan). */
export function studioTrackSounds(kind: StudioTrackKind): boolean {
	return kind === 'audio' || kind === 'video';
}

/**
 * One track's header, as a mixer strip laid on its side: kind and name (double-click renames),
 * small square mute, solo, lock and eye toggles, and for a track that sounds a fader and a pan.
 * Dragging a control shows it live and makes one operation on release. The bottom edge resizes the lane.
 */
export class StudioTrackHeader extends Disposable {

	readonly element: HTMLElement;
	private readonly groupBar: HTMLElement;
	private readonly name: HTMLElement;
	private readonly mix: HTMLElement;
	private readonly toggles = new Map<StudioTrackToggle, Button>();
	private readonly fader: HTMLElement;
	private readonly faderFill: HTMLElement;
	private readonly faderThumb: HTMLElement;
	private readonly pan: HTMLElement;
	private readonly panThumb: HTMLElement;
	private dragging = false;
	private renaming = false;
	private endRename: (() => void) | undefined;

	constructor(parent: HTMLElement, public track: IStudioTrack, private readonly host: IStudioTrackHeaderHost) {
		super();
		this.element = append(parent, $('.volt-stl-head'));
		this.groupBar = append(this.element, $('.volt-stl-head-group'));
		const main = append(this.element, $('.volt-stl-head-main'));
		const top = append(main, $('.volt-stl-head-top'));
		const kind = append(top, $('span.volt-stl-head-kind.codicon'));
		kind.classList.add(`codicon-${KIND_ICONS[track.kind]}`);
		this.name = append(top, $('span.volt-stl-head-name'));
		this._register(addDisposableListener(this.name, EventType.DBLCLICK, () => this.rename()));
		const toggles = append(top, $('.volt-stl-toggles'));
		const sounds = studioTrackSounds(track.kind);
		const add = (field: StudioTrackToggle, label: string) => {
			const button = this._register(createVoltButton(toggles, 'ghost', { supportIcons: true }));
			button.label = label;
			button.element.classList.add('volt-stl-toggle', field);
			this._register(button.onDidClick(() => this.host.toggle(this.track, field)));
			this.toggles.set(field, button);
		};
		if (sounds) {
			add('muted', 'M');
			add('solo', 'S');
		}
		add('locked', '$(unlock)');
		if (track.kind !== 'audio') {
			add('hidden', '$(eye)');
		}

		this.mix = append(main, $('.volt-stl-head-mix'));
		this.mix.hidden = !sounds;
		this.fader = append(this.mix, $('.volt-stl-fader'));
		this.fader.setAttribute('role', 'slider');
		this.fader.setAttribute('aria-valuemin', '0');
		this.fader.setAttribute('aria-valuemax', '2');
		append(this.fader, $('.volt-stl-fader-rail'));
		this.faderFill = append(this.fader, $('.volt-stl-fader-fill'));
		append(this.fader, $('.volt-stl-fader-unity'));
		this.faderThumb = append(this.fader, $('.volt-stl-fader-thumb'));
		this.pan = append(this.mix, $('.volt-stl-pan'));
		this.pan.setAttribute('role', 'slider');
		this.pan.setAttribute('aria-valuemin', '-1');
		this.pan.setAttribute('aria-valuemax', '1');
		append(this.pan, $('.volt-stl-pan-rail'));
		append(this.pan, $('.volt-stl-pan-centre'));
		this.panThumb = append(this.pan, $('.volt-stl-pan-thumb'));
		// The fader: 0 to 2 with 1 in the middle, where it catches. The pan: left to right, catching at the centre.
		this.slider(this.fader, fraction => {
			const volume = Math.round(fraction * 200) / 100;
			return Math.abs(volume - 1) < 0.05 ? 1 : volume;
		}, volume => {
			this.showVolume(volume);
			return studioVolumeDb(volume);
		}, volume => ({ type: 'update_track', id: this.track.id, volume }), 1);
		this.slider(this.pan, fraction => {
			const pan = Math.round((fraction * 2 - 1) * 100) / 100;
			return Math.abs(pan) < 0.08 ? 0 : pan;
		}, pan => {
			this.showPan(pan);
			return studioPanLabel(pan);
		}, pan => ({ type: 'update_track', id: this.track.id, pan }), 0);

		const edge = append(this.element, $('.volt-stl-head-resize'));
		this._register(addDisposableListener(edge, EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button !== 0) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			edge.setPointerCapture(e.pointerId);
			const from = this.host.laneHeight(this.track.id);
			const startY = e.clientY;
			const move = addDisposableListener(edge, EventType.POINTER_MOVE, (moved: PointerEvent) => this.host.resize(this.track.id, from + moved.clientY - startY));
			const end = () => {
				move.dispose();
				up.dispose();
				cancel.dispose();
			};
			const up = addDisposableListener(edge, EventType.POINTER_UP, end);
			const cancel = addDisposableListener(edge, 'pointercancel', end);
		}));
		this._register(addDisposableListener(edge, EventType.DBLCLICK, () => this.host.resize(this.track.id, undefined)));
		this.update(track, undefined);
	}

	/**
	 * A slider dragged by the pointer: `read` turns where the pointer is along it (0 to 1) into a
	 * value, `show` draws the value and says it in words, and letting go makes `op`. A double-click
	 * goes back to `rest`.
	 */
	private slider(element: HTMLElement, read: (fraction: number) => number, show: (value: number) => string, op: (value: number) => IStudioOp, rest: number): void {
		this._register(addDisposableListener(element, EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button !== 0 || this.track.locked) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			element.setPointerCapture(e.pointerId);
			const box = element.getBoundingClientRect();
			let value: number | undefined;
			const at = (event: PointerEvent) => {
				value = read(Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width))));
				this.host.readout(event, show(value));
			};
			this.dragging = true;
			at(e);
			const move = addDisposableListener(element, EventType.POINTER_MOVE, at);
			const end = (commit: boolean) => {
				move.dispose();
				up.dispose();
				cancel.dispose();
				this.dragging = false;
				this.host.readout(undefined);
				if (commit && value !== undefined) {
					this.host.apply([op(value)]);
				} else {
					this.update(this.track, undefined);
				}
			};
			const up = addDisposableListener(element, EventType.POINTER_UP, () => end(true));
			const cancel = addDisposableListener(element, 'pointercancel', () => end(false));
		}));
		this._register(addDisposableListener(element, EventType.DBLCLICK, () => {
			if (!this.track.locked) {
				this.host.apply([op(rest)]);
			}
		}));
	}

	private showVolume(volume: number): void {
		const percent = Math.min(100, Math.max(0, volume * 50));
		this.faderFill.style.width = `${percent}%`;
		this.faderThumb.style.left = `${percent}%`;
		this.fader.setAttribute('aria-valuenow', String(volume));
	}

	private showPan(pan: number): void {
		this.panThumb.style.left = `${Math.min(100, Math.max(0, (pan + 1) * 50))}%`;
		this.pan.setAttribute('aria-valuenow', String(pan));
	}

	/** The name as a field: Enter or leaving it renames the track, Escape does not. */
	private rename(): void {
		if (this.renaming) {
			return;
		}
		this.renaming = true;
		const input = $('input.volt-stl-head-input') as HTMLInputElement;
		input.type = 'text';
		input.value = this.track.name;
		input.setAttribute('aria-label', localize('voltStudio.renameTrack', "Track name"));
		this.name.replaceWith(input);
		input.focus();
		input.select();
		let done = false;
		const finish = (commit: boolean) => {
			if (done) {
				return;
			}
			done = true;
			this.renaming = false;
			keys.dispose();
			blur.dispose();
			const name = input.value.trim();
			input.replaceWith(this.name);
			if (commit && name && name !== this.track.name) {
				this.host.apply([{ type: 'update_track', id: this.track.id, name }]);
			}
		};
		const keys = addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			e.stopPropagation();
			if (e.key === 'Enter') {
				finish(true);
			} else if (e.key === 'Escape') {
				finish(false);
			}
		});
		const blur = addDisposableListener(input, EventType.BLUR, () => finish(true));
		this.endRename = () => finish(false);
	}

	override dispose(): void {
		this.endRename?.();
		super.dispose();
	}

	/** Starts renaming, as the header's menu does. */
	startRename(): void {
		this.rename();
	}

	/**
	 * Draws the track as it is now. `group` is where it sits in its group's run of rows (undefined
	 * when it is in none): the group's place among the project's groups, and whether this row
	 * starts or ends the run.
	 */
	update(track: IStudioTrack, group: { readonly index: number; readonly first: boolean; readonly last: boolean } | undefined): void {
		this.track = track;
		if (this.name.textContent !== track.name) {
			this.name.textContent = track.name;
		}
		const set = (field: StudioTrackToggle, on: boolean, label: string, text?: string) => {
			const button = this.toggles.get(field);
			if (!button) {
				return;
			}
			if (text && button.label !== text) {
				button.label = text;
			}
			button.element.classList.toggle('on', on);
			button.element.setAttribute('aria-pressed', String(on));
			button.element.setAttribute('aria-label', label);
			setAgentTooltip(button.element, label);
		};
		set('muted', !!track.muted, track.muted ? localize('voltStudio.unmuteTrack', "Unmute {0}", track.name) : localize('voltStudio.muteTrack', "Mute {0}", track.name));
		set('solo', !!track.solo, track.solo ? localize('voltStudio.unsoloTrack', "Unsolo {0}", track.name) : localize('voltStudio.soloTrack', "Solo {0}", track.name));
		set('locked', !!track.locked, track.locked ? localize('voltStudio.unlockTrack', "Unlock {0}", track.name) : localize('voltStudio.lockTrack', "Lock {0}", track.name), track.locked ? '$(lock)' : '$(unlock)');
		set('hidden', !!track.hidden, track.hidden ? localize('voltStudio.showTrack', "Show {0}", track.name) : localize('voltStudio.hideTrack', "Hide {0}", track.name), track.hidden ? '$(eye-closed)' : '$(eye)');
		if (!this.dragging) {
			const volume = track.volume ?? 1;
			const pan = track.pan ?? 0;
			this.showVolume(volume);
			this.showPan(pan);
			setAgentTooltip(this.fader, localize('voltStudio.trackVolume', "{0} volume: {1}. Drag to change; double-click for 0 dB", track.name, studioVolumeDb(volume)));
			setAgentTooltip(this.pan, localize('voltStudio.trackPan', "{0} pan: {1}. Drag to change; double-click to centre", track.name, studioPanLabel(pan)));
		}
		setAgentTooltip(this.name, localize('voltStudio.trackNameTip', "{0}. Double-click to rename", track.name));
		this.element.classList.toggle('locked', !!track.locked);
		this.groupBar.className = `volt-stl-head-group${group ? ` in g${group.index % 4}${group.first ? ' first' : ''}${group.last ? ' last' : ''}` : ''}`;
		if (group && track.group) {
			setAgentTooltip(this.groupBar, localize('voltStudio.trackGroupTip', "Group {0}: muted, soloed, locked and hidden together", track.group));
		} else {
			setAgentTooltip(this.groupBar, undefined);
		}
	}

	/** A lane too short for two lines keeps the fader and pan out of the way. */
	setHeight(height: number): void {
		this.element.classList.toggle('short', height < 44);
	}
}
