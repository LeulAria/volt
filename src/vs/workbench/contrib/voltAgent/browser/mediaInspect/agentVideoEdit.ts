/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { ffmpegRunScript, formatMediaTimestamp, IVideoFacts, mediaKindOf, missingBinaryMessage, parseMediaScriptOutput } from '../../../../services/voltRuntime/common/tools/mediaInspect.js';
import {
	applyVideoEditArgs, describeVideoEdit, editedDuration, EMPTY_VIDEO_EDIT, ffmpegExportArgs, isEmptyVideoEdit, IVideoEdit, IVideoEditHistory, normalizeVideoEdit, parseFfmpegProgress,
	parseVideoEditApplyArgs, parseVideoRanges, pushVideoEdit, redoVideoEdit, suggestedVideoCuts, suggestVideoCuts, undoVideoEdit, VIDEO_EDIT_APPLY_TOOL_NAME, VIDEO_EDIT_READ_TOOL_NAME,
	VIDEO_EDIT_TOOLS, VIDEO_SUGGEST_CUTS_TOOL_NAME, videoEditHistory, videoExportPath,
} from '../../../../services/voltRuntime/common/tools/videoEdit.js';
import { openMediaTab } from './mediaTabChat.js';
import { IAgentMediaInspectService } from './agentMediaInspect.js';
import { isVideoEditorResource, VIDEO_EDITOR_ID, VideoEditorInput } from './videoEditorInput.js';

const STORAGE_KEY = 'volt.agent.videoEdits';
/** Files whose edit is kept; the one changed longest ago goes first. */
const MAX_FILES = 50;
const SAVE_MS = 800;
/** An export of a long video at crf 18 can take this long. */
const EXPORT_TIMEOUT_MS = 60 * 60_000;
/** Suggestions one call may carry. */
const MAX_SUGGESTIONS = 100;

/** An export under way, or how the last one ended. */
export interface IVideoExportState {
	readonly running: boolean;
	/** 0..1 of the result written; undefined until ffmpeg first reports. */
	readonly progress: number | undefined;
	readonly startedAt: number;
	readonly output: string;
}

export type VideoExportResult = { readonly path: string; readonly duration: number } | { readonly error: string } | { readonly cancelled: true };

export const IAgentVideoEditService = createDecorator<IAgentVideoEditService>('agentVideoEditService');

/**
 * Each video file's edit (cuts, suggestions, crop, mute), kept with the workspace and never written
 * next to the file. The video tab draws and changes it; agents propose cuts, read it and change it
 * through the video_* tools; Export writes the result to a new file with ffmpeg.
 */
export interface IAgentVideoEditService {
	readonly _serviceBrand: undefined;
	/** A file's edit changed (fires with its path). */
	readonly onDidChange: Event<string>;
	/** A file's export started, moved on or ended (fires with its path). */
	readonly onDidChangeExport: Event<string>;
	get(path: string): IVideoEdit;
	/** Sets the file's edit; the one before it can be come back to with {@link undo}. */
	update(path: string, edit: IVideoEdit): void;
	canUndo(path: string): boolean;
	canRedo(path: string): boolean;
	undo(path: string): void;
	redo(path: string): void;
	/** The file's facts from ffprobe, asked once per file until {@link forgetFacts}. */
	facts(path: string, call?: IVoltHostToolCall): Promise<IVideoFacts | { readonly error: string }>;
	/** The file was written again: its facts are read anew. */
	forgetFacts(path: string): void;
	exportState(path: string): IVideoExportState | undefined;
	/** Writes the edit to `<name>.edit.mp4` beside the source. `call`: whose shell (and sandbox) ffmpeg runs in. */
	export(path: string, call?: IVoltHostToolCall): Promise<VideoExportResult>;
	cancelExport(path: string): void;
}

function isAbsolutePath(path: string): boolean {
	return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path);
}

interface IExportRun {
	readonly id: string;
	state: IVideoExportState;
	cancelled: boolean;
}

export class AgentVideoEditService extends Disposable implements IAgentVideoEditService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange: Event<string> = this._onDidChange.event;
	private readonly _onDidChangeExport = this._register(new Emitter<string>());
	readonly onDidChangeExport: Event<string> = this._onDidChangeExport.event;

	/** In the order they were last changed: the first is the first to be forgotten. */
	private readonly edits = new Map<string, IVideoEdit>();
	private readonly histories = new Map<string, IVideoEditHistory>();
	private readonly knownFacts = new Map<string, Promise<IVideoFacts | { readonly error: string }>>();
	private readonly exports = new Map<string, IExportRun>();
	private readonly saver: RunOnceScheduler;

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@IAgentMediaInspectService private readonly media: IAgentMediaInspectService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IStorageService private readonly storage: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IEditorService private readonly editorService: IEditorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.load();
		this.saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));
		this._register(storage.onWillSaveState(() => this.save()));
		this._register(hostTools.registerToolProvider({
			tools: VIDEO_EDIT_TOOLS,
			invoke: (name, args, call) => this.invoke(name, args, call),
		}));
	}

	//#region The edits

	get(path: string): IVideoEdit {
		return this.edits.get(path) ?? EMPTY_VIDEO_EDIT;
	}

	update(path: string, edit: IVideoEdit): void {
		const history = this.histories.get(path) ?? videoEditHistory(this.get(path));
		const next = pushVideoEdit(history, edit);
		if (next !== history) {
			this.histories.set(path, next);
			this.set(path, next.present);
		}
	}

	canUndo(path: string): boolean {
		return !!this.histories.get(path)?.past.length;
	}

	canRedo(path: string): boolean {
		return !!this.histories.get(path)?.future.length;
	}

	undo(path: string): void {
		this.step(path, undoVideoEdit);
	}

	redo(path: string): void {
		this.step(path, redoVideoEdit);
	}

	private step(path: string, move: (history: IVideoEditHistory) => IVideoEditHistory): void {
		const history = this.histories.get(path);
		const next = history ? move(history) : undefined;
		if (history && next && next !== history) {
			this.histories.set(path, next);
			this.set(path, next.present);
		}
	}

	private set(path: string, edit: IVideoEdit): void {
		this.edits.delete(path);
		if (!isEmptyVideoEdit(edit)) {
			this.edits.set(path, edit);
			for (const oldest of this.edits.keys()) {
				if (this.edits.size <= MAX_FILES) {
					break;
				}
				this.edits.delete(oldest);
				this.histories.delete(oldest);
			}
		}
		if (!this.saver.isScheduled()) {
			this.saver.schedule();
		}
		this._onDidChange.fire(path);
	}

	private load(): void {
		const raw = this.storage.get(STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return;
		}
		try {
			const stored = JSON.parse(raw) as unknown;
			for (const [path, value] of Object.entries(stored && typeof stored === 'object' ? stored : {}).slice(-MAX_FILES)) {
				const edit = normalizeVideoEdit(value);
				if (!isEmptyVideoEdit(edit)) {
					this.edits.set(path, edit);
				}
			}
		} catch {
			// Unreadable: start with no edits.
		}
	}

	private save(): void {
		this.saver.cancel();
		if (this.edits.size) {
			this.storage.store(STORAGE_KEY, JSON.stringify(Object.fromEntries(this.edits)), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}

	//#endregion

	//#region Facts and export

	facts(path: string, call?: IVoltHostToolCall): Promise<IVideoFacts | { readonly error: string }> {
		let known = this.knownFacts.get(path);
		if (!known) {
			known = this.media.probeVideo(path, call);
			this.knownFacts.set(path, known);
			// A failure (ffprobe not installed yet) is asked again next time.
			void known.then(facts => {
				if ('error' in facts && this.knownFacts.get(path) === known) {
					this.knownFacts.delete(path);
				}
			});
		}
		return known;
	}

	forgetFacts(path: string): void {
		this.knownFacts.delete(path);
	}

	exportState(path: string): IVideoExportState | undefined {
		return this.exports.get(path)?.state;
	}

	cancelExport(path: string): void {
		const run = this.exports.get(path);
		if (run?.state.running) {
			run.cancelled = true;
			void this.stdio.cancelExec(run.id).catch(() => undefined);
		}
	}

	async export(path: string, call?: IVoltHostToolCall): Promise<VideoExportResult> {
		if (isWindows) {
			return { error: 'Export runs on macOS and Linux in this version of Volt.' };
		}
		if (this.exports.get(path)?.state.running) {
			return { error: 'This video is already being exported.' };
		}
		const facts = await this.facts(path, call);
		if ('error' in facts) {
			return facts;
		}
		const edit = normalizeVideoEdit(this.get(path), facts.duration);
		const target = await this.freeExportPath(path);
		const plan = ffmpegExportArgs(edit, { duration: facts.duration, width: facts.width, height: facts.height, hasAudio: !!facts.audio }, path, target);
		if ('error' in plan) {
			return plan;
		}
		const run: IExportRun = { id: `video-export-${generateUuid().slice(0, 8)}`, cancelled: false, state: { running: true, progress: undefined, startedAt: Date.now(), output: target } };
		this.exports.set(path, run);
		this._onDidChangeExport.fire(path);
		const finish = (result: VideoExportResult): VideoExportResult => {
			run.state = { ...run.state, running: false };
			this._onDidChangeExport.fire(path);
			if (!('path' in result)) {
				// A stopped ffmpeg leaves half a file.
				void this.fileService.del(URI.file(target)).catch(() => undefined);
			}
			return result;
		};
		try {
			let log = '';
			const read = (text: string) => {
				if (!text) {
					return;
				}
				log = (log + text).slice(-8_000);
				const progress = parseFfmpegProgress(log);
				if (progress && plan.duration > 0) {
					const fraction = Math.min(1, progress.seconds / plan.duration);
					if (run.state.progress === undefined || fraction - run.state.progress >= 0.005 || progress.done) {
						run.state = { ...run.state, progress: fraction };
						this._onDidChangeExport.fire(path);
					}
				}
			};
			const first = await this.media.runScript(ffmpegRunScript(plan.args), { timeoutMs: EXPORT_TIMEOUT_MS, id: run.id, background: true }, call);
			if (first.refused) {
				return finish({ error: `Volt could not run ffmpeg: ${first.refused.reason}` });
			}
			let exitCode = first.exitCode;
			read(first.combined);
			if (first.running) {
				let offset = 0;
				log = '';
				for (; ;) {
					const next = await this.stdio.jobWait(run.id, 700, undefined, offset);
					if (!next) {
						exitCode = null;
						break;
					}
					read(next.output);
					offset = next.offset;
					if (!next.running) {
						exitCode = next.exitCode;
						break;
					}
				}
			}
			if (run.cancelled) {
				return finish({ cancelled: true });
			}
			const missing = parseMediaScriptOutput(log).missing;
			if (missing && exitCode === 127) {
				return finish({ error: missingBinaryMessage(missing) });
			}
			if (exitCode !== 0) {
				const said = log.split('\n').filter(line => line.trim() && !/^[a-z_0-9]+=/.test(line.trim())).slice(-6).join('\n').trim();
				return finish({ error: `ffmpeg could not export the video (exit ${exitCode ?? 'none'}).${said ? ` It said: ${said.slice(-600)}` : ''}` });
			}
			return finish({ path: target, duration: plan.duration });
		} catch (err) {
			this.logService.warn('[volt video] export failed', err);
			return finish(run.cancelled ? { cancelled: true } : { error: err instanceof Error ? err.message : String(err) });
		}
	}

	/** `<name>.edit.mp4` beside the source, or the first `.edit-N.mp4` that is not there yet. */
	private async freeExportPath(path: string): Promise<string> {
		for (let attempt = 1; attempt < 200; attempt++) {
			const candidate = videoExportPath(path, attempt);
			if (candidate !== path && !(await this.fileService.exists(URI.file(candidate)))) {
				return candidate;
			}
		}
		return videoExportPath(path, Date.now());
	}

	//#endregion

	//#region The agents' tools

	private async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		try {
			const raw = typeof args.path === 'string' ? args.path.trim() : '';
			if (!raw) {
				return { error: 'Pass `path`: the video file.' };
			}
			const cwd = call?.cwd ?? this.workspace.getWorkspace().folders[0]?.uri.fsPath;
			const value = /^file:\/\//i.test(raw) ? URI.parse(raw).fsPath : raw;
			if (!isAbsolutePath(value) && !cwd) {
				return { error: `${value} is relative and no folder is open; pass an absolute path.` };
			}
			const uri = isAbsolutePath(value) ? URI.file(value) : URI.joinPath(URI.file(cwd!), value);
			const path = uri.fsPath;
			if (mediaKindOf(path) !== 'video') {
				return { error: `${path} is not a video file.` };
			}
			if (!(await this.fileService.exists(uri))) {
				return { error: `No such file: ${path}` };
			}
			const facts = await this.facts(path, call);
			if ('error' in facts) {
				return { error: facts.error };
			}
			if (!(facts.duration > 0)) {
				return { error: `${path} does not say how long it is, so it cannot be cut here.` };
			}
			switch (name) {
				case VIDEO_SUGGEST_CUTS_TOOL_NAME: return await this.suggest(uri, args, facts, call);
				case VIDEO_EDIT_READ_TOOL_NAME: return { text: describeVideoEdit(path, normalizeVideoEdit(this.get(path), facts.duration), facts) };
				case VIDEO_EDIT_APPLY_TOOL_NAME: return await this.apply(uri, args, facts, call);
			}
			return { error: `Unknown tool ${name}` };
		} catch (err) {
			this.logService.warn(`[volt video] ${name} failed`, err);
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	private async suggest(uri: URI, args: Record<string, unknown>, facts: IVideoFacts, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const path = uri.fsPath;
		const ranges = parseVideoRanges(args.cuts, 'cuts', MAX_SUGGESTIONS);
		if ('error' in ranges) {
			return { error: ranges.error };
		}
		if (!ranges.length) {
			return { error: 'Pass `cuts`: the parts to suggest cutting, each { from, to, reason }.' };
		}
		const outside = ranges.filter(range => range.from >= facts.duration).length;
		const before = normalizeVideoEdit(this.get(path), facts.duration);
		const next = suggestVideoCuts(before, ranges, facts.duration);
		this.update(path, next);
		const shown = suggestedVideoCuts(next).filter(cut => cut.source === 'agent').length;
		const opened = await this.reveal(uri, call);
		if (!shown) {
			return { error: `None of those parts are inside the video, which is ${formatMediaTimestamp(facts.duration)} long.` };
		}
		return {
			text: [
				`${shown} suggested cut${shown === 1 ? ' is' : 's are'} shown in red on the timeline of ${path}${opened ? ', open in the video tab' : ' (the user opens the file to see them)'}.`,
				outside ? `${outside} part${outside === 1 ? ' was' : 's were'} past the end (${formatMediaTimestamp(facts.duration)}) and left out.` : '',
				`The user decides by clicking each one (Remove or Keep); nothing is cut until then. Tell them in a line what you suggested; call ${VIDEO_EDIT_READ_TOOL_NAME} later to see what they decided.`,
			].filter(Boolean).join(' '),
		};
	}

	private async apply(uri: URI, raw: Record<string, unknown>, facts: IVideoFacts, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const path = uri.fsPath;
		const args = parseVideoEditApplyArgs(raw);
		if ('error' in args) {
			return { error: args.error };
		}
		const before = normalizeVideoEdit(this.get(path), facts.duration);
		const next = applyVideoEditArgs(before, args, facts.duration);
		this.update(path, next);
		const lines = [`${path}: the result is now ${formatMediaTimestamp(editedDuration(next, facts.duration))} long (source ${formatMediaTimestamp(facts.duration)}); the user sees the edit on the video tab's timeline and can undo it.`];
		if (!args.export) {
			await this.reveal(uri, call);
			lines.push(`The file itself is unchanged: call ${VIDEO_EDIT_APPLY_TOOL_NAME} with \`export: true\` to write the result, or let the user press Export.`);
			return { text: lines.join(' ') };
		}
		const result = await this.export(path, call);
		if ('error' in result) {
			return { error: `${lines[0]} But the export failed: ${result.error}` };
		}
		if ('cancelled' in result) {
			return { error: `${lines[0]} The user cancelled the export.` };
		}
		lines.push(`Exported to ${result.path} (${formatMediaTimestamp(result.duration)}). The source file is unchanged.`);
		return { text: lines.join(' ') };
	}

	/** Shows the file's video tab: the one already open, or a new one beside the chat. */
	private async reveal(uri: URI, call: IVoltHostToolCall | undefined): Promise<boolean> {
		if (!isVideoEditorResource(uri)) {
			return false;
		}
		try {
			const chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
			// Beside the chat whose agent asked, never over it.
			const pane = await openMediaTab(this.editorService, this.instantiationService.createInstance(VideoEditorInput, uri, 'edit'), VIDEO_EDITOR_ID, chatId, { preserveFocus: true });
			// A tab already open as a player shows the timeline the agent's edit lands on.
			if (pane?.input instanceof VideoEditorInput) {
				pane.input.mode = 'edit';
			}
			return !!pane;
		} catch (err) {
			this.logService.warn('[volt video] could not open the video tab', err);
			return false;
		}
	}

	//#endregion
}

registerSingleton(IAgentVideoEditService, AgentVideoEditService, InstantiationType.Delayed);

/** Serves the video_* tools from the start, before any video tab is open. */
class AgentVideoEditContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentVideoEdit';
	constructor(@IAgentVideoEditService _service: IAgentVideoEditService) { }
}

registerWorkbenchContribution2(AgentVideoEditContribution.ID, AgentVideoEditContribution, WorkbenchPhase.AfterRestored);
