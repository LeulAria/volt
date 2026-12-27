/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../../base/common/network.js';
import { basename } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { formatStudioTime, IStudioAsset, IStudioClip, studioClipEnd, StudioTrackKind } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { STUDIO_HUMAN, studioProposals } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { MEDIA_INSPECT_TOOL_NAME } from '../../../../../services/voltRuntime/common/tools/mediaInspect.js';
import { chatOwningTab, chatPaneForTab } from '../../mediaInspect/mediaTabChat.js';
import { studioSourceTime, studioSplitOps, studioTrackFor, studioTrackTakesAsset } from './studioGeometry.js';
import { StudioSession } from './studioSession.js';

const MEDIA_EXTENSIONS = ['mp4', 'mov', 'webm', 'm4v', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'png', 'jpg', 'jpeg', 'gif', 'webp'];

/** For chip labels (`intro.mp4 [dot] 0:07.50[dash]0:11.20`): by code, the sources stay ASCII. */
const EN_DASH = String.fromCharCode(0x2013);
const MIDDLE_DOT = String.fromCharCode(0xb7);

/** A name short enough for a chip. */
function shortName(name: string, max = 32): string {
	const flat = name.replace(/\s+/g, ' ').trim();
	return flat.length <= max ? flat : `${flat.slice(0, max - 3)}...`;
}

/** What a comment on a project is about: the chip, and what the agent reads in its place. */
export interface IStudioReference {
	readonly label: string;
	readonly value: string;
}

/** The requests the Studio's Agent menu offers. */
export type StudioAgentRequest = 'rough' | 'silence' | 'titles' | 'vertical' | 'sound' | 'ad' | 'review';

/**
 * What the user can do to a Studio project from anywhere in its tab (a key, a toolbar button, a
 * menu, a drop): each ends as operations handed to the session, never as a change made here.
 */
export class StudioActions {

	/** Opens the box to write in beside what is selected; the chat's composer takes the reference without it. */
	askBox: ((reference: IStudioReference) => void) | undefined;

	constructor(
		private readonly session: StudioSession,
		private readonly group: () => IEditorGroup | undefined,
		@IEditorService private readonly editorService: IEditorService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@ILabelService private readonly labelService: ILabelService,
	) { }

	/** The chat whose right panel holds this tab. */
	chat(): string | undefined {
		return chatOwningTab(this.group(), this.editorService);
	}

	//#region Editing

	/** Delete: the ruler's range when there is one, else the selected clips. `ripple` closes the gap. */
	async remove(ripple: boolean): Promise<void> {
		const range = this.session.range;
		if (range) {
			if (await this.session.apply([{ type: 'remove_range', from: range.from, to: range.to, ripple }])) {
				this.session.setRange(undefined);
				this.session.seek(range.from);
			}
			return;
		}
		// Later clips first: with ripple, removing one must not move another that is still to go.
		const clips = this.session.selectedClips.sort((a, b) => b.start - a.start);
		await this.session.apply(clips.map(clip => ({ type: 'remove_clip', id: clip.id, ...(ripple ? { ripple: true } : {}) })));
	}

	split(): Promise<boolean> {
		return this.session.apply(studioSplitOps(this.session.project, this.session.time, this.session.selection));
	}

	duplicate(): Promise<boolean> {
		return this.session.apply(this.session.selectedClips.map(clip => ({ type: 'duplicate_clip', id: clip.id })));
	}

	addMarker(): Promise<boolean> {
		return this.session.apply([{ type: 'add_marker', at: this.session.time, label: localize('voltStudio.markerName', "Marker {0}", this.session.project.markers.length + 1) }]);
	}

	addTrack(kind: StudioTrackKind): Promise<boolean> {
		return this.session.apply([{ type: 'add_track', kind }]);
	}

	/** A text at the playhead, on the first text track; a text track is made when there is none. */
	addText(): Promise<boolean> {
		return this.session.apply(this.placeOps(undefined, undefined, this.session.time, localize('voltStudio.newText', "Text")));
	}

	/** The operations that put an asset (or `text`) at `start` on `trackId`, or on a track that can take it (made when none can). */
	private placeOps(asset: IStudioAsset | undefined, trackId: string | undefined, start: number, text?: string): IStudioOp[] {
		const project = this.session.project;
		const wanted = trackId ? project.tracks.find(track => track.id === trackId) : undefined;
		const track = wanted && !wanted.locked && studioTrackTakesAsset(wanted.kind, asset?.kind) ? wanted : studioTrackFor(project, asset?.kind);
		const ops: IStudioOp[] = [];
		let target = track?.id;
		if (!target) {
			target = `track-${generateUuid().slice(0, 6)}`;
			ops.push({ type: 'add_track', kind: asset ? (asset.kind === 'audio' ? 'audio' : 'video') : 'text', id: target });
		}
		ops.push({ type: 'add_clip', track: target, start: Math.max(0, start), ...(asset ? { asset: asset.id } : { text: text ?? '' }) });
		return ops;
	}

	placeAsset(asset: IStudioAsset, trackId: string | undefined, start: number): Promise<boolean> {
		return this.session.apply(this.placeOps(asset, trackId, start));
	}

	/** Brings files into the project; with `at`, each also goes on the timeline there (one after the other). */
	async importFiles(files: readonly URI[], at?: { readonly trackId: string | undefined; readonly start: number }): Promise<void> {
		let start = at?.start ?? 0;
		for (const file of files) {
			const known = this.session.project.assets.find(asset => this.session.assetUri(asset).toString() === file.toString());
			const asset = known ?? await this.session.studio.importAsset(this.session.resource, file, STUDIO_HUMAN);
			if ('error' in asset) {
				this.notificationService.warn(asset.error);
				continue;
			}
			if (at && await this.placeAsset(asset, at.trackId, start)) {
				start += asset.duration ?? 4;
			}
		}
	}

	async pickAndImport(): Promise<void> {
		const files = await this.fileDialogService.showOpenDialog({
			title: localize('voltStudio.importTitle', "Import Media"),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: true,
			filters: [{ name: localize('voltStudio.mediaFilter', "Media"), extensions: MEDIA_EXTENSIONS }],
		});
		if (files?.length) {
			await this.importFiles(files);
		}
	}

	//#endregion

	//#region Proposals and checkpoints

	accept(entryId: string): Promise<boolean> {
		return this.session.run(this.session.studio.acceptProposal(this.session.resource, entryId, STUDIO_HUMAN));
	}

	reject(entryId: string): Promise<boolean> {
		return this.session.run(this.session.studio.rejectProposal(this.session.resource, entryId));
	}

	async acceptAll(): Promise<void> {
		// Oldest first, as they were proposed: a later one may build on an earlier one.
		for (const entry of this.session.state ? studioProposals(this.session.state) : []) {
			if (!(await this.accept(entry.id))) {
				break;
			}
		}
	}

	async rejectAll(): Promise<void> {
		for (const entry of this.session.state ? studioProposals(this.session.state) : []) {
			await this.reject(entry.id);
		}
	}

	revert(entryId: string): Promise<boolean> {
		return this.session.run(this.session.studio.revert(this.session.resource, entryId, STUDIO_HUMAN));
	}

	async checkpoint(): Promise<void> {
		const name = await this.quickInputService.input({
			prompt: localize('voltStudio.checkpointPrompt', "Name this checkpoint, to come back to the project as it is now"),
			value: localize('voltStudio.checkpointName', "Checkpoint {0}", (this.session.state?.checkpoints.length ?? 0) + 1),
		});
		if (name?.trim()) {
			await this.session.studio.checkpoint(this.session.resource, name.trim(), STUDIO_HUMAN);
		}
	}

	restore(checkpointId: string): Promise<boolean> {
		return this.session.run(this.session.studio.restoreCheckpoint(this.session.resource, checkpointId, STUDIO_HUMAN));
	}

	//#endregion

	//#region To the chat

	private path(resource: URI): string {
		return resource.scheme === Schemas.file ? resource.fsPath : this.labelService.getUriLabel(resource);
	}

	private clipName(clip: IStudioClip): string {
		return clip.label ?? clip.text?.content ?? this.session.asset(clip)?.name ?? clip.id;
	}

	/** One clip as an agent should be pointed at it: its id, where it is, and the part of its source it shows. */
	private clipReference(clip: IStudioClip): string {
		const track = this.session.project.tracks.find(candidate => candidate.id === clip.trackId);
		const asset = this.session.asset(clip);
		const where = `${formatStudioTime(clip.start)}-${formatStudioTime(studioClipEnd(clip))}${track ? ` on ${track.name}` : ''}`;
		if (!asset || asset.kind === 'image') {
			return `clip ${clip.id} ("${this.clipName(clip)}", ${where})`;
		}
		const from = studioSourceTime(clip, clip.start);
		const to = studioSourceTime(clip, studioClipEnd(clip));
		return `clip ${clip.id} ("${this.clipName(clip)}", ${where}; source ${this.path(this.session.assetUri(asset))} ${formatStudioTime(from)}-${formatStudioTime(to)}, look at just this part with ${MEDIA_INSPECT_TOOL_NAME} from/to)`;
	}

	/**
	 * Asks what to do with what is selected (clips, or the ruler's range), in a box beside it. The agent gets names and times, never the media:
	 * it reads the part itself. Written the same in every language: the agent reads it as a reference.
	 */
	async askAboutSelection(): Promise<void> {
		const project = this.path(this.session.resource);
		const range = this.session.range;
		const clips = this.session.selectedClips;
		const dot = ` ${MIDDLE_DOT} `;
		const span = (from: number, to: number) => `${formatStudioTime(from)}${EN_DASH}${formatStudioTime(to)}`;
		let value: string;
		let label: string;
		if (clips.length) {
			value = `In ${project}, ${clips.slice(0, 8).map(clip => this.clipReference(clip)).join('; ')}${clips.length > 8 ? `; and ${clips.length - 8} more selected clips` : ''}: `;
			const times = span(Math.min(...clips.map(clip => clip.start)), Math.max(...clips.map(clip => studioClipEnd(clip))));
			label = clips.length === 1
				? `${shortName(this.clipName(clips[0]))}${dot}${times}`
				: `${localize('voltStudio.chipClips', "{0} clips", clips.length)}${dot}${times}`;
		} else if (range) {
			value = `In ${project}, the timeline from ${formatStudioTime(range.from)} to ${formatStudioTime(range.to)} (work on just this part): `;
			label = `${this.projectName()}${dot}${span(range.from, range.to)}`;
		} else {
			value = `In ${project}, at ${formatStudioTime(this.session.time)} on the timeline: `;
			label = `${this.projectName()}${dot}${localize('voltStudio.chipAt', "at {0}", formatStudioTime(this.session.time))}`;
		}
		if (this.askBox) {
			this.askBox({ label, value });
			return;
		}
		await this.toChat({ label, value });
	}

	/** A request about the whole project, for the user to finish. */
	async askToEdit(): Promise<void> {
		await this.toChat({
			label: this.projectName(),
			value: `Edit the Studio project ${this.path(this.session.resource)} with the studio_* tools (read the project first; to see its media start with one ${MEDIA_INSPECT_TOOL_NAME} overview, then zoom into ranges; audio: true for sound): `,
		});
	}

	/**
	 * A ready-made request about the whole project (see STUDIO_AGENT_REQUESTS), for the user to send
	 * or add to: the project as a chip (how to read and change it, for the agent), then the request
	 * in words a person reads.
	 */
	async askPreset(id: StudioAgentRequest): Promise<void> {
		// Tool names and the path are for the agent: the same in every language.
		const project = this.path(this.session.resource);
		const read = `Read the Studio project ${project} with studio_read; to see its media start with one ${MEDIA_INSPECT_TOOL_NAME} overview (audio: true), then zoom into ranges. Change it with studio_apply, and say what you are doing with its working_on.`;
		// `how`: the operations that do it, for the agent (in the chip). `ask`: what the user reads and sends.
		const requests: Record<StudioAgentRequest, { readonly how?: string; readonly ask: string }> = {
			rough: {
				ask: 'Make a rough cut: keep the strongest moments in a sensible order, drop repeats and dead air, and tell me what you kept and why.',
			},
			silence: {
				how: 'To cut a stretch out use remove_range, closing the gap.',
				ask: 'Remove the silent stretches and dead air, keeping a short breath around speech.',
			},
			titles: {
				how: 'For a title use add_clip with text on a text track, and set_text for its look.',
				ask: 'Add titles: an opening title, and short lines where they help. Keep them readable and inside the frame.',
			},
			vertical: {
				how: 'To reframe use set_project (1080x1920), then set_transform scale and position, or crop, per clip; check a frame of each clip with studio_render.',
				ask: 'Reframe the project for phones (9:16) so the subject stays in frame, and check a frame of each clip.',
			},
			sound: {
				ask: 'Balance the sound: even out clip volumes, bring music under any voice, and add short fades at cuts and at the start and end.',
			},
			ad: {
				how: 'Render a frame of each section with studio_render to check it before you finish.',
				ask: 'Polish it as an advert: a hook in the first two seconds, tight pacing, clean titles, a closing call to action, balanced sound with fades.',
			},
			review: {
				how: 'Leave each suggestion as a proposal: studio_apply with propose: true and a note.',
				ask: 'Review the edit and leave your suggestions as proposals for me to accept or reject on the timeline.',
			},
		};
		const request = requests[id];
		await this.toChat({ label: this.projectName(), value: `${read}${request.how ? ` ${request.how}` : ''} What to do: `, text: request.ask });
	}

	/** The project's file name, as its chip shows it. */
	private projectName(): string {
		return shortName(basename(this.session.resource));
	}

	/**
	 * A chip in the composer of the chat this tab belongs to (else of the chat shown), with `text`
	 * typed after it; else the whole reference on the clipboard.
	 */
	private async toChat(reference: { readonly label: string; readonly value: string; readonly text?: string }): Promise<void> {
		const pane = chatPaneForTab(this.group(), this.editorService);
		try {
			if (pane) {
				await pane.addMediaReference({ ...reference, resource: this.session.resource }, []);
				return;
			}
		} catch {
			// Falls through to the clipboard.
		}
		await this.clipboardService.writeText(`${reference.value}${reference.text ?? ''}`);
		this.notificationService.info(localize('voltStudio.copied', "No chat is open beside {0}, so the reference was copied to the clipboard.", basename(this.session.resource)));
	}

	//#endregion
}
