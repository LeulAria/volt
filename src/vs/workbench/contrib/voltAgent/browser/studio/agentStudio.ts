/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStudioOp } from '../../../../services/voltRuntime/common/studio/studioOps.js';
import { IStudioAsset } from '../../../../services/voltRuntime/common/studio/studioProject.js';
import { IStudioActor, IStudioApplyResult, IStudioState, IStudioViewState } from '../../../../services/voltRuntime/common/studio/studioState.js';

/**
 * Volt Studio in a window: the open `.voltstudio` projects, and the one door every change goes
 * through. The timeline a person drags and the tools an agent calls both end in `apply` here, so
 * each change is checked, written to the project's history with who made it, saved to the file, and
 * shown to everyone looking at the project.
 */
export const IAgentStudioService = createDecorator<IAgentStudioService>('agentStudioService');

/** An agent is working on these clips right now: the timeline marks them until `until`. */
export interface IStudioActivity {
	readonly resource: URI;
	readonly actor: IStudioActor;
	/** What it is doing, in a few words ("Trimming the intro"). */
	readonly label: string;
	readonly clipIds: readonly string[];
	readonly trackIds: readonly string[];
	readonly until: number;
}

export type StudioRenderKind = 'export' | 'preview' | 'frame';

export interface IStudioRenderRequest {
	readonly kind: StudioRenderKind;
	/** `frame`: the timeline time to draw. */
	readonly at?: number;
	/** `preview` and `export`: the stretch to render (default: all of it). */
	readonly from?: number;
	readonly to?: number;
	/** Longest side of a preview or frame, in pixels (an export uses the project's frame). */
	readonly size?: number;
	/** Where an export goes (default: `<project name>.mp4` beside the project, never over an existing file). */
	readonly output?: URI;
	/** Draw waiting proposals as if accepted. */
	readonly withProposals?: boolean;
}

export interface IStudioRenderJob {
	readonly id: string;
	readonly request: IStudioRenderRequest;
	/** 0 to 1. */
	readonly onDidProgress: Event<number>;
	readonly result: Promise<{ readonly output: URI } | { readonly error: string }>;
	cancel(): void;
}

export interface IStudioApplyOptions {
	readonly actor: IStudioActor;
	readonly note?: string;
	readonly propose?: boolean;
	readonly base?: number;
}

export interface IAgentStudioService {
	readonly _serviceBrand: undefined;

	/** A project's state changed (a change, an undo, a proposal, a checkpoint). */
	readonly onDidChange: Event<URI>;
	/** An agent started or finished touching clips. */
	readonly onDidChangeActivity: Event<URI>;
	/** A render started, moved or ended. */
	readonly onDidChangeRenders: Event<URI>;

	/** Reads the project file and keeps it open; the same state object is returned until it changes. */
	open(resource: URI): Promise<IStudioState>;
	/** An open project's state. */
	get(resource: URI): IStudioState | undefined;
	/**
	 * A new project file with these media files on its timeline (video and images on a video track,
	 * audio on an audio track), sized to the first video. `target` defaults to `<first name>.voltstudio`
	 * beside the first file, never over an existing one.
	 */
	create(media: readonly URI[], options?: { readonly target?: URI; readonly name?: string; readonly actor?: IStudioActor }): Promise<URI>;
	/** Probes a media file and adds it to the project's assets (no clip). */
	importAsset(resource: URI, file: URI, actor: IStudioActor): Promise<IStudioAsset | { readonly error: string }>;

	apply(resource: URI, ops: readonly IStudioOp[], options: IStudioApplyOptions): Promise<IStudioApplyResult>;
	undo(resource: URI, by: IStudioActor): Promise<IStudioApplyResult>;
	redo(resource: URI, by: IStudioActor): Promise<IStudioApplyResult>;
	/** Takes back one entry of the history. */
	revert(resource: URI, entryId: string, by: IStudioActor): Promise<IStudioApplyResult>;
	acceptProposal(resource: URI, entryId: string, by: IStudioActor): Promise<IStudioApplyResult>;
	rejectProposal(resource: URI, entryId: string): Promise<IStudioApplyResult>;
	checkpoint(resource: URI, name: string, by: IStudioActor): Promise<void>;
	restoreCheckpoint(resource: URI, checkpointId: string, by: IStudioActor): Promise<IStudioApplyResult>;

	/** What agents are touching now. */
	activity(resource: URI): readonly IStudioActivity[];
	/** An agent says what it is working on (shown on the timeline for a few seconds, or until its next change). */
	announce(activity: Omit<IStudioActivity, 'until'> & { readonly forMs?: number }): void;

	/** Where the person looking at the project is: the playhead and the selected clips, told to agents by studio_read. */
	setViewState(resource: URI, view: IStudioViewState | undefined): void;
	viewState(resource: URI): IStudioViewState | undefined;

	/** The file an asset's path points at. */
	assetUri(resource: URI, asset: IStudioAsset): URI;

	/**
	 * A small H.264 copy of a video the app cannot play itself (ProRes, HEVC, most `.mov`), made
	 * once per version of the file and kept: what the preview and the filmstrips show instead.
	 * Undefined when it could not be made. Exports always read the original.
	 */
	previewProxy(file: URI, chatId?: string): Promise<URI | undefined>;

	render(resource: URI, request: IStudioRenderRequest, chatId?: string): IStudioRenderJob;
	renders(resource: URI): readonly IStudioRenderJob[];
}
