/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../media/agentStudioPanels.css';
import { $, addDisposableListener, append, clearNode } from '../../../../../../base/browser/dom.js';
import { IListRenderer } from '../../../../../../base/browser/ui/list/list.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { IStudioProject, STUDIO_EFFECTS, STUDIO_TRANSITIONS } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { IStudioActor, IStudioChange, IStudioCheckpoint, IStudioEntry, StudioEntity, summarizeStudioEntry } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { createVoltDropdown } from '../../ui/dropdown/voltDropdown.js';
import { StudioActions } from './studioActions.js';
import { describeStudioChange } from './studioGeometry.js';
import { StudioLibrary } from './studioLibrary.js';
import { StudioMedia } from './studioMedia.js';
import { StudioSession } from './studioSession.js';

export type StudioSideTab = 'media' | 'activity';
type ActivityFilter = 'all' | 'agent' | 'mine' | 'proposals';

const DOT = ` ${String.fromCharCode(0xb7)} `;
const ARROW = String.fromCharCode(0x2192);
const ENTRY_ROW = 46;
const MAX_CHANGES = 40;
const MAX_KEYS = 14;

//#region How a change reads

const KEYFRAME_WORDS: Readonly<Record<string, () => string>> = {
	x: () => localize('voltStudio.kfPosition', "position"),
	y: () => localize('voltStudio.kfPosition', "position"),
	scale: () => localize('voltStudio.kfScale', "scale"),
	rotate: () => localize('voltStudio.kfRotation', "rotation"),
	opacity: () => localize('voltStudio.kfOpacity', "opacity"),
	volume: () => localize('voltStudio.kfVolume', "volume"),
};

function has(op: IStudioOp, field: string): boolean {
	return op[field] !== undefined;
}

/** How each kind of change reads in the Activity list, and its icon; said from what the operation carries where that tells more. */
const OP_WORDS: Readonly<Record<string, (op: IStudioOp) => readonly [icon: string, title: string]>> = {
	add_asset: () => ['file-media', localize('voltStudio.opAddAsset', "Imported media")],
	add_clip: op => has(op, 'text') && !has(op, 'asset') ? ['symbol-string', localize('voltStudio.opAddText', "Added text")] : ['add', localize('voltStudio.opAddClip', "Added clip")],
	add_effect: op => {
		const info = (STUDIO_EFFECTS as Readonly<Record<string, { readonly label: string } | undefined>>)[String(op.effect)];
		return ['wand', info ? localize('voltStudio.opAddNamedEffect', "Added {0}", info.label.toLowerCase()) : localize('voltStudio.opAddEffect', "Added effect")];
	},
	add_marker: () => ['bookmark', localize('voltStudio.opAddMarker', "Added marker")],
	add_track: () => ['layers', localize('voltStudio.opAddTrack', "Added track")],
	duplicate_clip: () => ['copy', localize('voltStudio.opDuplicate', "Duplicated clip")],
	move_clip: op => has(op, 'track') && !has(op, 'start') ? ['move', localize('voltStudio.opMoveTrack', "Moved clip to another track")] : ['move', localize('voltStudio.opMove', "Moved clip")],
	move_effect: () => ['list-ordered', localize('voltStudio.opMoveEffect', "Reordered effects")],
	remove_asset: () => ['trash', localize('voltStudio.opRemoveAsset', "Removed media")],
	remove_clip: op => op.ripple ? ['trash', localize('voltStudio.opRippleDelete', "Ripple deleted clip")] : ['trash', localize('voltStudio.opRemoveClip', "Removed clip")],
	remove_effect: () => ['trash', localize('voltStudio.opRemoveEffect', "Removed effect")],
	remove_marker: () => ['trash', localize('voltStudio.opRemoveMarker', "Removed marker")],
	remove_range: () => ['split-horizontal', localize('voltStudio.opRemoveRange', "Cut out a range")],
	remove_track: () => ['trash', localize('voltStudio.opRemoveTrack', "Removed track")],
	ripple_trim: () => ['arrow-both', localize('voltStudio.opRippleTrim', "Ripple trimmed clip")],
	roll_edit: () => ['arrow-swap', localize('voltStudio.opRoll', "Rolled cut")],
	slip_clip: () => ['arrow-swap', localize('voltStudio.opSlip', "Slipped clip")],
	slide_clip: () => ['arrow-both', localize('voltStudio.opSlide', "Slid clip")],
	set_clip: op => {
		if (has(op, 'speed')) {
			return ['dashboard', localize('voltStudio.opSpeed', "Changed speed")];
		}
		if (has(op, 'volume')) {
			return ['unmute', localize('voltStudio.opClipVolume', "Changed clip volume")];
		}
		if (has(op, 'pan')) {
			return ['unmute', localize('voltStudio.opClipPan', "Panned clip")];
		}
		if (has(op, 'audioFadeIn') || has(op, 'audioFadeOut')) {
			return ['unmute', localize('voltStudio.opClipFade', "Changed audio fade")];
		}
		if (has(op, 'label')) {
			return ['edit', localize('voltStudio.opClipLabel', "Renamed clip")];
		}
		if (op.group === null) {
			return ['group-by-ref-type', localize('voltStudio.opUngroup', "Ungrouped clip")];
		}
		if (has(op, 'group')) {
			return ['group-by-ref-type', localize('voltStudio.opGroup', "Grouped clip")];
		}
		return ['settings', localize('voltStudio.opSetClip', "Changed clip")];
	},
	set_keyframes: op => {
		const word = KEYFRAME_WORDS[String(op.prop)]?.() ?? String(op.prop);
		return op.keys === null || (Array.isArray(op.keys) && !op.keys.length)
			? ['circle-slash', localize('voltStudio.opKeysCleared', "Cleared {0} animation", word)]
			: ['pulse', localize('voltStudio.opKeys', "Animated {0}", word)];
	},
	set_master: op => {
		if (op.loudness === null) {
			return ['unmute', localize('voltStudio.opLoudnessOff', "Removed loudness target")];
		}
		if (has(op, 'loudness')) {
			return ['unmute', localize('voltStudio.opLoudness', "Set loudness target")];
		}
		if (typeof op.limiter === 'boolean') {
			return ['unmute', op.limiter ? localize('voltStudio.opLimiterOn', "Turned limiter on") : localize('voltStudio.opLimiterOff', "Turned limiter off")];
		}
		if (has(op, 'volume')) {
			return ['unmute', localize('voltStudio.opMasterVolume', "Changed master volume")];
		}
		return ['unmute', localize('voltStudio.opMaster', "Changed master bus")];
	},
	set_project: op => {
		if (has(op, 'width') || has(op, 'height')) {
			return ['screen-normal', localize('voltStudio.opFrame', "Changed frame size")];
		}
		if (has(op, 'fps')) {
			return ['settings-gear', localize('voltStudio.opFps', "Changed frame rate")];
		}
		if (has(op, 'name')) {
			return ['edit', localize('voltStudio.opRename', "Renamed project")];
		}
		if (has(op, 'background')) {
			return ['symbol-color', localize('voltStudio.opBackground', "Changed background")];
		}
		return ['settings-gear', localize('voltStudio.opSetProject', "Changed project settings")];
	},
	set_text: op => has(op, 'content') ? ['symbol-string', localize('voltStudio.opSetText', "Edited text")] : ['symbol-string', localize('voltStudio.opTextLook', "Restyled text")],
	set_transform: op => {
		if (op.crop === null) {
			return ['screen-full', localize('voltStudio.opCropClear', "Cleared crop")];
		}
		if (has(op, 'crop')) {
			return ['screen-full', localize('voltStudio.opCrop', "Cropped clip")];
		}
		return ['screen-full', localize('voltStudio.opTransform', "Transformed clip")];
	},
	set_transition: op => {
		if (op.transition === null || op.transition === '') {
			return ['circle-slash', localize('voltStudio.opTransitionOff', "Removed transition")];
		}
		// The transition's kind travels in `transition` (the operation's own `type` is taken).
		const label = (STUDIO_TRANSITIONS as Readonly<Record<string, string | undefined>>)[String(op.transition)];
		if (label) {
			return ['arrow-right', localize('voltStudio.opNamedTransition', "Added {0}", label.toLowerCase())];
		}
		return ['arrow-right', localize('voltStudio.opTransition', "Changed transition")];
	},
	split_clip: () => ['split-horizontal', localize('voltStudio.opSplit', "Split clip")],
	trim_clip: () => ['arrow-both', localize('voltStudio.opTrim', "Trimmed clip")],
	update_asset: op => has(op, 'path') ? ['link', localize('voltStudio.opRelink', "Relinked media")] : ['edit', localize('voltStudio.opRenameAsset', "Renamed media")],
	update_effect: op => typeof op.off === 'boolean' && !has(op, 'params')
		? ['wand', op.off ? localize('voltStudio.opEffectOff', "Turned effect off") : localize('voltStudio.opEffectOn', "Turned effect on")]
		: ['wand', localize('voltStudio.opEffect', "Adjusted effect")],
	update_marker: op => has(op, 'at') ? ['bookmark', localize('voltStudio.opMarkerMove', "Moved marker")] : ['bookmark', localize('voltStudio.opMarker', "Changed marker")],
	update_track: op => {
		if (typeof op.muted === 'boolean') {
			return ['layers', op.muted ? localize('voltStudio.opMute', "Muted track") : localize('voltStudio.opUnmute', "Unmuted track")];
		}
		if (typeof op.solo === 'boolean') {
			return ['layers', op.solo ? localize('voltStudio.opSolo', "Soloed track") : localize('voltStudio.opUnsolo', "Unsoloed track")];
		}
		if (typeof op.hidden === 'boolean') {
			return ['layers', op.hidden ? localize('voltStudio.opHide', "Hid track") : localize('voltStudio.opShow', "Showed track")];
		}
		if (typeof op.locked === 'boolean') {
			return ['layers', op.locked ? localize('voltStudio.opLock', "Locked track") : localize('voltStudio.opUnlock', "Unlocked track")];
		}
		if (has(op, 'volume')) {
			return ['layers', localize('voltStudio.opTrackVolume', "Changed track volume")];
		}
		if (has(op, 'pan')) {
			return ['layers', localize('voltStudio.opTrackPan', "Panned track")];
		}
		if (has(op, 'name')) {
			return ['layers', localize('voltStudio.opTrackName', "Renamed track")];
		}
		if (has(op, 'index')) {
			return ['layers', localize('voltStudio.opTrackOrder', "Reordered tracks")];
		}
		return ['layers', localize('voltStudio.opTrack', "Changed track")];
	},
};

/** One operation's icon and words. */
function opWords(op: IStudioOp): readonly [icon: string, title: string] {
	return OP_WORDS[op.type]?.(op) ?? ['history', op.type.replace(/_/g, ' ')];
}

/** An entry's icon and title: its note when it has one, else what it did first and how much more. */
function entryWords(entry: IStudioEntry): { readonly icon: string; readonly title: string } {
	const first = entry.ops[0] ? opWords(entry.ops[0]) : undefined;
	const icon = first?.[0] ?? 'history';
	if (entry.note) {
		return { icon, title: entry.note.charAt(0).toUpperCase() + entry.note.slice(1) };
	}
	if (!first) {
		return { icon, title: summarizeStudioEntry(entry) };
	}
	const more = entry.ops.length - 1;
	return { icon, title: more > 0 ? localize('voltStudio.opMore', "{0} and {1} more", first[1], more) : first[1] };
}

function actorName(actor: IStudioActor): string {
	return actor.kind === 'human' ? localize('voltStudio.you', "You") : actor.name ?? localize('voltStudio.agent', "Agent");
}

function timeAgo(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 45) {
		return localize('voltStudio.justNow', "just now");
	}
	if (seconds < 3600) {
		return localize('voltStudio.minutesAgo', "{0}m ago", Math.max(1, Math.round(seconds / 60)));
	}
	if (seconds < 86400) {
		return localize('voltStudio.hoursAgo', "{0}h ago", Math.round(seconds / 3600));
	}
	return localize('voltStudio.daysAgo', "{0}d ago", Math.round(seconds / 86400));
}

/** The word on an entry's chip: nothing for a plain applied change. */
function chipWord(entry: IStudioEntry): string {
	return entry.status === 'applied' && !entry.acceptedBy ? '' : statusWord(entry);
}

function statusWord(entry: IStudioEntry): string {
	switch (entry.status) {
		case 'proposed': return localize('voltStudio.statusProposed', "proposed");
		case 'rejected': return localize('voltStudio.statusRejected', "rejected");
		case 'undone': return localize('voltStudio.statusUndone', "undone");
		default: return entry.acceptedBy ? localize('voltStudio.statusAccepted', "accepted") : localize('voltStudio.statusApplied', "applied");
	}
}

function entityWord(entity: StudioEntity): string {
	switch (entity) {
		case 'project': return localize('voltStudio.entProject', "Project");
		case 'asset': return localize('voltStudio.entAsset', "Media");
		case 'track': return localize('voltStudio.entTrack', "Track");
		case 'clip': return localize('voltStudio.entClip', "Clip");
		case 'marker': return localize('voltStudio.entMarker', "Marker");
		default: return localize('voltStudio.entTrackOrder', "Track order");
	}
}

/** A value as the record shows it: numbers to the thousandth, long things cut. */
function showValue(value: unknown, max = 72): string {
	if (typeof value === 'number') {
		return String(Math.round(value * 1000) / 1000);
	}
	if (value === undefined) {
		return localize('voltStudio.valueNone', "none");
	}
	const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
	return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Which kind of thing an operation's field names, when it names one. */
function fieldEntity(type: string, field: string): StudioEntity | undefined {
	if (field === 'clip' || field === 'track' || field === 'asset') {
		return field;
	}
	if (field !== 'id' || /_effect$/.test(type) || type === 'set_project' || type === 'set_master' || type === 'remove_range') {
		return undefined;
	}
	return /_track$/.test(type) ? 'track' : /_marker$/.test(type) ? 'marker' : /_asset$/.test(type) ? 'asset' : 'clip';
}

/** A thing's name as a person knows it: from the project when it is still there, else from what the entry kept of it. */
function nameOf(project: IStudioProject, entry: IStudioEntry | undefined, entity: StudioEntity, id: string): string | undefined {
	const named = (thing: unknown): string | undefined => {
		if (!isRecord(thing)) {
			return undefined;
		}
		if (entity === 'clip') {
			const text = isRecord(thing.text) && typeof thing.text.content === 'string' ? thing.text.content : undefined;
			const asset = typeof thing.assetId === 'string' ? project.assets.find(candidate => candidate.id === thing.assetId)?.name : undefined;
			return (typeof thing.label === 'string' ? thing.label : undefined) ?? text ?? asset;
		}
		return typeof thing.name === 'string' ? thing.name : typeof thing.label === 'string' ? thing.label : undefined;
	};
	const list: readonly { readonly id: string }[] = entity === 'clip' ? project.clips : entity === 'track' ? project.tracks : entity === 'asset' ? project.assets : entity === 'marker' ? project.markers : [];
	const change = entry?.changes.find(candidate => candidate.entity === entity && candidate.id === id);
	return named(list.find(item => item.id === id)) ?? named(change?.after) ?? named(change?.before);
}

//#endregion

type HistoryRow = { readonly kind: 'entry'; readonly entry: IStudioEntry } | { readonly kind: 'checkpoint'; readonly checkpoint: IStudioCheckpoint };

interface IHistoryTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly detail: HTMLElement;
	readonly time: HTMLElement;
	readonly chip: HTMLElement;
}

function rowId(row: HistoryRow): string {
	return row.kind === 'entry' ? row.entry.id : `checkpoint:${row.checkpoint.id}`;
}

/**
 * The Studio tab's side lists. Media: the project's files (see {@link StudioLibrary}). Activity:
 * the project's history, newest first, as a record that can be audited: who made each change (you
 * or an agent, and from which chat), when, with which operations on what, and what each touched
 * thing was before and after; with the buttons to take a change back, or to accept or reject a
 * proposal. Checkpoints sit among the entries, each with Restore.
 */
export class StudioSidebar extends Disposable {

	readonly element: HTMLElement;
	private readonly tabButtons = new Map<StudioSideTab, Button>();
	private readonly library: StudioLibrary;
	private readonly activityPane: HTMLElement;
	private readonly history: WorkbenchList<HistoryRow>;
	private readonly detail: HTMLElement;
	private readonly detailStore = this._register(new DisposableStore());
	private readonly historyHost: HTMLElement;
	private readonly historyCount: HTMLElement;
	private readonly historyEmpty: HTMLElement;
	private filter: ActivityFilter = 'all';
	private tab: StudioSideTab = 'media';
	private picked: string | undefined;

	constructor(
		parent: HTMLElement,
		private readonly session: StudioSession,
		media: StudioMedia,
		private readonly actions: StudioActions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextViewService contextViewService: IContextViewService,
	) {
		super();
		this.element = append(parent, $('.volt-st-sidebar'));
		const tabs = append(this.element, $('.volt-st-tabs'));
		for (const [id, label] of [['media', localize('voltStudio.mediaTab', "Media")], ['activity', localize('voltStudio.activityTab', "Activity")]] as const) {
			const button = this._register(createVoltButton(tabs, 'ghost'));
			button.label = label;
			button.element.classList.add('volt-st-tab');
			this._register(button.onDidClick(() => this.show(id)));
			this.tabButtons.set(id, button);
		}

		// Media
		this.library = this._register(instantiationService.createInstance(StudioLibrary, this.element, session, media, actions));

		// Activity
		this.activityPane = append(this.element, $('.volt-st-side-pane.volt-st-activity'));
		const activityBar = append(this.activityPane, $('.volt-st-side-bar'));
		this.historyCount = append(activityBar, $('.volt-st-side-hint'));
		const filterHost = append(activityBar, $('.volt-st-side-filter'));
		createVoltDropdown<ActivityFilter>(filterHost, contextViewService, {
			options: [
				{ id: 'all', label: localize('voltStudio.filterAll', "All") },
				{ id: 'agent', label: localize('voltStudio.filterAgent', "Agent") },
				{ id: 'mine', label: localize('voltStudio.filterMine', "Mine") },
				{ id: 'proposals', label: localize('voltStudio.filterProposals', "Proposals") },
			],
			value: this.filter,
			ariaLabel: localize('voltStudio.filterChanges', "Show Changes"),
			width: 160,
			align: 'right',
			onChange: id => {
				this.filter = id;
				this.refresh();
			},
		}, this._store);
		this.historyEmpty = append(this.activityPane, $('.volt-st-activity-empty'));
		this.historyHost = append(this.activityPane, $('.volt-st-side-list'));
		const historyRenderer: IListRenderer<HistoryRow, IHistoryTemplate> = {
			templateId: 'history',
			renderTemplate: host => {
				const row = append(host, $('.volt-st-entry'));
				const icon = append(row, $('span.volt-st-entry-icon.codicon'));
				const text = append(row, $('.volt-st-entry-text'));
				const title = append(text, $('.volt-st-entry-title'));
				const detail = append(text, $('.volt-st-entry-detail'));
				const side = append(row, $('.volt-st-entry-side'));
				return { row, icon, title, detail, time: append(side, $('.volt-st-entry-time')), chip: append(side, $('.volt-st-entry-chip')) };
			},
			renderElement: (item, _index, template) => {
				if (item.kind === 'checkpoint') {
					template.row.className = 'volt-st-entry checkpoint';
					template.icon.className = 'volt-st-entry-icon codicon codicon-milestone';
					template.title.textContent = item.checkpoint.name;
					template.detail.textContent = `${localize('voltStudio.checkpointBy', "Checkpoint")}${DOT}${actorName(item.checkpoint.actor)}`;
					template.time.textContent = timeAgo(item.checkpoint.at);
					template.chip.hidden = true;
					return;
				}
				const entry = item.entry;
				template.row.className = `volt-st-entry ${entry.actor.kind} ${entry.status}`;
				const words = entryWords(entry);
				template.icon.className = `volt-st-entry-icon codicon codicon-${words.icon}`;
				template.title.textContent = words.title;
				template.detail.textContent = actorName(entry.actor);
				template.time.textContent = timeAgo(entry.at);
				template.chip.textContent = chipWord(entry);
				template.chip.hidden = !template.chip.textContent;
			},
			disposeTemplate: () => { },
		};
		this.history = this._register(instantiationService.createInstance(WorkbenchList<HistoryRow>, 'VoltStudioActivity', this.historyHost, { getHeight: () => ENTRY_ROW, getTemplateId: () => 'history' }, [historyRenderer], {
			identityProvider: { getId: rowId },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltStudio.activityAria', "Project history"),
				getAriaLabel: (row: HistoryRow) => row.kind === 'entry' ? `${actorName(row.entry.actor)}: ${entryWords(row.entry).title}, ${statusWord(row.entry)}` : row.checkpoint.name,
			},
		}));
		this._register(this.history.onDidChangeSelection(e => this.pick(e.elements[0])));
		this.detail = append(this.activityPane, $('.volt-st-entry-detail-pane.volt-st-audit'));
		this.detail.hidden = true;

		this._register(session.onDidChangeState(() => this.refresh()));
		this.show('media');
		this.refresh();
	}

	show(tab: StudioSideTab): void {
		const changed = this.tab !== tab;
		this.tab = tab;
		for (const [id, button] of this.tabButtons) {
			button.element.classList.toggle('active', id === tab);
		}
		this.library.element.hidden = tab !== 'media';
		this.activityPane.hidden = tab !== 'activity';
		if (changed && tab === 'media') {
			this.library.shownAgain();
		}
		this.layout();
	}

	layout(): void {
		if (this.tab === 'media') {
			this.library.layout();
		} else {
			this.history.layout(this.historyHost.clientHeight, this.historyHost.clientWidth);
		}
	}

	private refresh(): void {
		const state = this.session.state;
		const wanted = (actor: IStudioActor) => this.filter === 'all' || (this.filter === 'agent' ? actor.kind === 'agent' : this.filter === 'mine' && actor.kind === 'human');
		// Newest first, checkpoints where they were taken.
		const rows: HistoryRow[] = [
			...(state?.log ?? []).filter(entry => this.filter === 'proposals' ? entry.status === 'proposed' : wanted(entry.actor)).map((entry): HistoryRow => ({ kind: 'entry', entry })),
			...(state?.checkpoints ?? []).filter(checkpoint => wanted(checkpoint.actor)).map((checkpoint): HistoryRow => ({ kind: 'checkpoint', checkpoint })),
		].sort((a, b) => (b.kind === 'entry' ? b.entry.at : b.checkpoint.at) - (a.kind === 'entry' ? a.entry.at : a.checkpoint.at));
		this.history.splice(0, this.history.length, rows);
		this.historyCount.textContent = this.filter === 'proposals'
			? (rows.length === 1 ? localize('voltStudio.oneProposal', "1 proposal") : localize('voltStudio.proposals', "{0} proposals", rows.length))
			: (rows.length === 1 ? localize('voltStudio.oneChange', "1 change") : localize('voltStudio.changes', "{0} changes", rows.length));
		this.historyEmpty.hidden = rows.length > 0;
		this.historyHost.hidden = !rows.length;
		this.historyEmpty.textContent = this.filter === 'proposals' ? localize('voltStudio.noProposals', "No proposals are waiting.") : this.filter === 'all' ? localize('voltStudio.noChanges', "Nothing has changed yet.") : localize('voltStudio.noChangesHere', "No changes match.");
		const index = this.picked ? rows.findIndex(row => rowId(row) === this.picked) : -1;
		if (index >= 0) {
			this.history.setSelection([index]);
			this.pick(rows[index], false);
		} else {
			this.pick(undefined);
		}
	}

	/** A row was picked: its record is written out under the list, and its clips are selected on the timeline. */
	private pick(row: HistoryRow | undefined, select = true): void {
		const scroll = row && this.picked === rowId(row) ? this.detail.scrollTop : 0;
		this.detailStore.clear();
		clearNode(this.detail);
		this.detail.hidden = !row;
		this.picked = row ? rowId(row) : undefined;
		if (!row) {
			this.layout();
			return;
		}
		const buttons = append(this.detail, $('.volt-st-entry-buttons'));
		const button = (label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger', run: () => void) => {
			const made = this.detailStore.add(createVoltButton(buttons, kind));
			made.label = label;
			this.detailStore.add(made.onDidClick(run));
		};
		if (row.kind === 'checkpoint') {
			const checkpoint = row.checkpoint;
			button(localize('voltStudio.restore', "Restore"), 'secondary', () => void this.actions.restore(checkpoint.id));
			const facts = append(this.detail, $('.volt-st-audit-facts'));
			this.fact(facts, localize('voltStudio.auditCheckpoint', "Checkpoint"), checkpoint.id, true);
			this.fact(facts, localize('voltStudio.auditBy', "By"), actorName(checkpoint.actor));
			this.fact(facts, localize('voltStudio.auditWhen', "When"), new Date(checkpoint.at).toLocaleString(), true);
			this.fact(facts, localize('voltStudio.auditRevision', "Revision"), String(checkpoint.revision), true);
			this.fact(facts, localize('voltStudio.auditHolds', "Holds"), localize('voltStudio.checkpointHolds', "{0} clips on {1} tracks", checkpoint.project.clips.length, checkpoint.project.tracks.length));
			this.layout();
			return;
		}
		const entry = row.entry;
		if (entry.status === 'proposed') {
			button(localize('voltStudio.accept', "Accept"), 'primary', () => void this.actions.accept(entry.id));
			button(localize('voltStudio.reject', "Reject"), 'ghost', () => void this.actions.reject(entry.id));
		} else if (entry.status === 'applied') {
			button(localize('voltStudio.revertChange', "Revert This Change"), 'secondary', () => void this.actions.revert(entry.id));
		}
		if (entry.note) {
			append(this.detail, $('.volt-st-entry-line.note')).textContent = entry.note;
		}
		this.renderRecord(entry);
		this.detail.scrollTop = scroll;
		if (select) {
			// The clips it touched (those still there, and a proposal's own) light up on the timeline.
			const ids = entry.changes.filter(change => change.entity === 'clip').map(change => change.id);
			const present = new Set(this.session.view.clips.map(clip => clip.id));
			const pending = [...this.session.pending].filter(([, item]) => item.entryId === entry.id).map(([id]) => id);
			const found = [...new Set([...ids.filter(id => present.has(id)), ...pending])];
			if (found.length) {
				this.session.select(found);
				const first = this.session.view.clips.filter(clip => found.includes(clip.id)).sort((a, b) => a.start - b.start)[0];
				if (first && !this.session.playing) {
					this.session.seek(first.start, true);
				}
			}
		}
		this.layout();
	}

	private fact(parent: HTMLElement, key: string, value: string, mono = false): HTMLElement {
		append(parent, $('span.volt-st-audit-key')).textContent = key;
		const cell = append(parent, $(mono ? 'span.volt-st-audit-value.num' : 'span.volt-st-audit-value'));
		cell.textContent = value;
		return cell;
	}

	/** The entry as a record: who, when and in what state; each operation with its target and numbers; each touched thing before and after. */
	private renderRecord(entry: IStudioEntry): void {
		const project = this.session.view;
		const facts = append(this.detail, $('.volt-st-audit-facts'));
		this.fact(facts, localize('voltStudio.auditChange', "Change"), entry.id, true);
		this.fact(facts, localize('voltStudio.auditBy', "By"), entry.actor.kind === 'human' ? localize('voltStudio.you', "You") : `${actorName(entry.actor)} (${localize('voltStudio.auditAgent', "agent")})`);
		if (entry.actor.kind === 'agent') {
			this.fact(facts, localize('voltStudio.auditChat', "Chat"), entry.actor.id, true);
		}
		this.fact(facts, localize('voltStudio.auditWhen', "When"), new Date(entry.at).toLocaleString(), true);
		if (entry.revision !== undefined) {
			this.fact(facts, localize('voltStudio.auditRevision', "Revision"), String(entry.revision), true);
		}
		const status = this.fact(facts, localize('voltStudio.auditStatus', "Status"), entry.acceptedBy ? localize('voltStudio.auditAcceptedBy', "{0} by {1}", statusWord(entry), actorName(entry.acceptedBy)) : statusWord(entry));
		status.classList.add('status', entry.status);

		if (entry.ops.length) {
			append(this.detail, $('.volt-st-audit-head')).textContent = entry.ops.length === 1 ? localize('voltStudio.auditOneOp', "1 operation") : localize('voltStudio.auditOps', "{0} operations", entry.ops.length);
		}
		for (const op of entry.ops.slice(0, MAX_CHANGES)) {
			const block = append(this.detail, $('.volt-st-audit-op'));
			const head = append(block, $('.volt-st-audit-op-head'));
			append(head, $('span.volt-st-audit-op-title')).textContent = opWords(op)[1];
			append(head, $('span.volt-st-audit-op-type')).textContent = op.type;
			const grid = append(block, $('.volt-st-audit-facts'));
			for (const [field, value] of Object.entries(op)) {
				if (field === 'type' || value === undefined) {
					continue;
				}
				const entity = typeof value === 'string' ? fieldEntity(op.type, field) : undefined;
				const name = entity ? nameOf(project, entry, entity, value as string) : undefined;
				const cell = this.fact(grid, field, name && name !== value ? `${showValue(name, 40)}  ${value}` : showValue(value), true);
				if (entity) {
					cell.classList.add('target');
				}
			}
		}
		if (entry.ops.length > MAX_CHANGES) {
			append(this.detail, $('.volt-st-entry-line')).textContent = localize('voltStudio.moreChanges', "and {0} more", entry.ops.length - MAX_CHANGES);
		}

		if (entry.changes.length) {
			append(this.detail, $('.volt-st-audit-head')).textContent = `${localize('voltStudio.auditBefore', "Before")} ${ARROW} ${localize('voltStudio.auditAfter', "after")}`;
		}
		for (const change of entry.changes.slice(0, MAX_CHANGES)) {
			this.renderChange(project, entry, change);
		}
		if (entry.changes.length > MAX_CHANGES) {
			append(this.detail, $('.volt-st-entry-line')).textContent = localize('voltStudio.moreChanges', "and {0} more", entry.changes.length - MAX_CHANGES);
		}
	}

	private renderChange(project: IStudioProject, entry: IStudioEntry, change: IStudioChange): void {
		const block = append(this.detail, $('.volt-st-audit-op'));
		const head = append(block, $('.volt-st-audit-op-head'));
		const named = change.entity === 'project' || change.entity === 'trackOrder' ? undefined : nameOf(project, entry, change.entity, change.id);
		append(head, $('span.volt-st-audit-op-title')).textContent = named ? `${entityWord(change.entity)}${DOT}${showValue(named, 32)}` : entityWord(change.entity);
		const state = change.before === undefined ? localize('voltStudio.auditAdded', "added") : change.after === undefined ? localize('voltStudio.auditRemoved', "removed") : '';
		append(head, $('span.volt-st-audit-op-type')).textContent = [state, change.entity === 'project' || change.entity === 'trackOrder' ? '' : change.id].filter(Boolean).join('  ');
		if (change.before === undefined || change.after === undefined) {
			return;
		}
		const grid = append(block, $('.volt-st-audit-facts'));
		if (!isRecord(change.before) || !isRecord(change.after)) {
			this.fact(grid, localize('voltStudio.auditValue', "value"), describeStudioChange(change.before, change.after).replace('->', ARROW), true);
			return;
		}
		const before = change.before;
		const after = change.after;
		const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
		for (const key of keys.slice(0, MAX_KEYS)) {
			const cell = this.fact(grid, key, '', true);
			append(cell, $('span.volt-st-audit-before')).textContent = showValue(before[key], 48);
			append(cell, $('span.volt-st-audit-arrow')).textContent = ` ${ARROW} `;
			append(cell, $('span.volt-st-audit-after')).textContent = showValue(after[key], 48);
		}
		if (keys.length > MAX_KEYS) {
			this.fact(grid, '', localize('voltStudio.moreChanges', "and {0} more", keys.length - MAX_KEYS));
		}
	}

	/** Shows the Activity list (the top bar's proposals chip leads here). */
	showActivity(): void {
		this.show('activity');
	}

	/**
	 * For the pane that listens for drops on the whole sidebar. Files dropped on the Media tab are
	 * imported by the library, a progress row each; `handler` gets only a drop nothing could be read from.
	 */
	listenDrop(handler: (e: DragEvent) => void): void {
		this._register(addDisposableListener(this.library.element, 'dragover', e => e.preventDefault()));
		this._register(addDisposableListener(this.library.element, 'drop', e => this.library.drop(e, handler)));
	}
}
