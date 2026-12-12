/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { basename, dirname, extname, joinPath, relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { FileChangeType, IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IStudioOp } from '../../../../services/voltRuntime/common/studio/studioOps.js';
import { createStudioProject, IStudioAsset, IStudioProject, STUDIO_FILE_EXTENSION, StudioAssetKind } from '../../../../services/voltRuntime/common/studio/studioProject.js';
import { IStudioSheetSpec, parseStudioAnalysis, STUDIO_SHEET_NAME, studioAnalysisArgs, studioAnalysisScript, studioContactSheetPlan, studioFfmpegArgs, studioTempScript } from '../../../../services/voltRuntime/common/studio/studioRender.js';
import {
	acceptStudioProposal, addStudioCheckpoint, applyStudioOps, createStudioState, describeStudio, IStudioActor, IStudioApplyResult, IStudioState, parseStudioState, previewStudioProposals, redoStudio,
	rejectStudioProposal, restoreStudioCheckpoint, revertStudioEntry, serializeStudioState, STUDIO_HUMAN, studioProposals, undoStudio, IStudioViewState,
} from '../../../../services/voltRuntime/common/studio/studioState.js';
import {
	describeStudioCapabilities, parseStudioAudioFacts, STUDIO_ANALYZE_TOOL_NAME, STUDIO_APPLY_TOOL_NAME, STUDIO_CAPABILITIES_TOOL_NAME, STUDIO_HISTORY_TOOL_NAME, STUDIO_OPEN_COMMAND_ID, STUDIO_OPEN_TOOL_NAME, STUDIO_READ_TOOL_NAME,
	STUDIO_RENDER_TOOL_NAME, STUDIO_TOOLS, studioAssetKindOf, studioExportPath, studioProjectPathFor,
} from '../../../../services/voltRuntime/common/studio/studioTools.js';
import { ffmpegRunScript, ffprobeScript, formatMediaTimestamp, MEDIA_OUT_MARK, missingBinaryMessage, parseMediaScriptOutput, parseMediaTimestamp, parseSceneCuts, sceneCutsScript } from '../../../../services/voltRuntime/common/tools/mediaInspect.js';
import { parseFfmpegProgress } from '../../../../services/voltRuntime/common/tools/videoEdit.js';
import { IAgentMediaInspectService } from '../mediaInspect/agentMediaInspect.js';
import { IAgentStudioService, IStudioActivity, IStudioApplyOptions, IStudioRenderJob, IStudioRenderRequest } from './agentStudio.js';

const SAVE_MS = 400;
/** How long "an agent is working on these clips" stays on the timeline without a change from it. */
const ACTIVITY_MS = 8_000;
/** After an agent's change: its clips stay marked this long, so the user sees where it worked. */
const TOUCHED_MS = 6_000;
const EXPORT_TIMEOUT_MS = 60 * 60_000;
const FRAME_TIMEOUT_MS = 180_000;
/** The longest side of a preview copy. */
const PROXY_SIZE = 1280;
/** A tool call waits this long for a preview or an export; a longer one keeps running and is asked about again. */
const TOOL_WAIT_MS = 45_000;
/** A picture larger than this is not sent to the model (its path is). */
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

function isAbsolutePath(path: string): boolean {
	return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path);
}

interface IOpenProject {
	readonly resource: URI;
	state: IStudioState;
	/** The file's text as this window last wrote or read it: a change on disk that differs is someone else's. */
	written: string | undefined;
	readonly saver: RunOnceScheduler;
	readonly store: DisposableStore;
	activities: (IStudioActivity & { readonly timer: IDisposable })[];
	renders: RenderJob[];
}

type RenderResult = { readonly output: URI } | { readonly error: string };

class RenderJob implements IStudioRenderJob {
	readonly progressEmitter = new Emitter<number>();
	readonly onDidProgress = this.progressEmitter.event;
	result!: Promise<RenderResult>;
	progress = 0;
	cancelled = false;
	/** Where an export is being written. */
	output: URI | undefined;
	constructor(readonly id: string, readonly request: IStudioRenderRequest, private readonly stop: () => void) { }
	cancel(): void {
		if (!this.cancelled) {
			this.cancelled = true;
			this.stop();
		}
	}
}

/**
 * The window's open Studio projects. A person's timeline and the agents' studio_* tools change a
 * project through the same `apply`, so every change is checked, written to the history, saved to
 * the `.voltstudio` file and shown to everyone looking at it. Renders run ffmpeg in the chat's
 * shell (and sandbox), as the video tab's export does.
 */
export class AgentStudioService extends Disposable implements IAgentStudioService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<URI>());
	readonly onDidChange: Event<URI> = this._onDidChange.event;
	private readonly _onDidChangeActivity = this._register(new Emitter<URI>());
	readonly onDidChangeActivity: Event<URI> = this._onDidChangeActivity.event;
	private readonly _onDidChangeRenders = this._register(new Emitter<URI>());
	readonly onDidChangeRenders: Event<URI> = this._onDidChangeRenders.event;

	private readonly projects = new ResourceMap<IOpenProject>();
	private readonly opening = new ResourceMap<Promise<IStudioState>>();
	private readonly proxies = new ResourceMap<Promise<URI | undefined>>();

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@IAgentMediaInspectService private readonly media: IAgentMediaInspectService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IFileService private readonly fileService: IFileService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(hostTools.registerToolProvider({
			tools: STUDIO_TOOLS,
			invoke: (name, args, call) => this.invoke(name, args, call),
		}));
		this._register(fileService.onDidFilesChange(event => {
			for (const project of this.projects.values()) {
				if (event.contains(project.resource, FileChangeType.UPDATED, FileChangeType.ADDED)) {
					void this.reload(project);
				}
			}
		}));
		this._register(lifecycleService.onWillShutdown(e => e.join(this.flush(), { id: 'voltStudio', label: localize('voltStudio.saving', "Saving Studio projects") })));
	}

	override dispose(): void {
		for (const project of this.projects.values()) {
			project.store.dispose();
		}
		super.dispose();
	}

	//#region Open, save, reload

	get(resource: URI): IStudioState | undefined {
		return this.projects.get(resource)?.state;
	}

	open(resource: URI): Promise<IStudioState> {
		const open = this.projects.get(resource);
		if (open) {
			return Promise.resolve(open.state);
		}
		let pending = this.opening.get(resource);
		if (!pending) {
			pending = this.read(resource).finally(() => this.opening.delete(resource));
			this.opening.set(resource, pending);
		}
		return pending;
	}

	private async read(resource: URI): Promise<IStudioState> {
		let text: string;
		try {
			text = (await this.fileService.readFile(resource)).value.toString();
		} catch {
			throw new Error(localize('voltStudio.missing', "There is no Studio project at {0}.", resource.fsPath));
		}
		const state = parseStudioState(text);
		if (!state) {
			throw new Error(localize('voltStudio.invalid', "{0} is not a Studio project this version of Volt can read.", resource.fsPath));
		}
		return this.adopt(resource, state, text).state;
	}

	private adopt(resource: URI, state: IStudioState, written: string | undefined): IOpenProject {
		const store = new DisposableStore();
		const project: IOpenProject = {
			resource, state, written, store,
			saver: store.add(new RunOnceScheduler(() => void this.save(project), SAVE_MS)),
			activities: [], renders: [],
		};
		try {
			store.add(this.fileService.watch(resource));
		} catch {
			// A file system that cannot be watched: outside edits are seen on the next open.
		}
		this.projects.set(resource, project);
		return project;
	}

	private async save(project: IOpenProject): Promise<void> {
		project.saver.cancel();
		const text = serializeStudioState(project.state);
		if (text === project.written) {
			return;
		}
		// Set first: the watcher's event for this very write must not read as someone else's edit.
		project.written = text;
		try {
			await this.fileService.writeFile(project.resource, VSBuffer.fromString(text));
		} catch (err) {
			project.written = undefined;
			this.logService.warn(`[volt studio] could not save ${project.resource.fsPath}`, err);
		}
	}

	private async flush(): Promise<void> {
		await Promise.all([...this.projects.values()].filter(project => project.saver.isScheduled()).map(project => this.save(project)));
	}

	/** The file changed on disk (an agent's own edit, git): take it, unless it is what this window wrote or a change here is still unsaved. */
	private async reload(project: IOpenProject): Promise<void> {
		if (project.saver.isScheduled()) {
			return;
		}
		try {
			const text = (await this.fileService.readFile(project.resource)).value.toString();
			if (text === project.written || project.saver.isScheduled()) {
				return;
			}
			const state = parseStudioState(text);
			if (state) {
				project.state = state;
				project.written = text;
				this._onDidChange.fire(project.resource);
			}
		} catch {
			// Deleted or half written: the state in memory stays, and the next change writes it again.
		}
	}

	private async project(resource: URI): Promise<IOpenProject> {
		await this.open(resource);
		return this.projects.get(resource)!;
	}

	/** Fresh ids for one change: unlike anything in the project, its history, or each other. */
	private ids(state: IStudioState): (prefix: string) => string {
		const taken = new Set<string>();
		const add = (project: IStudioProject) => {
			for (const item of [...project.assets, ...project.tracks, ...project.clips, ...project.markers]) {
				taken.add(item.id);
			}
			for (const clip of project.clips) {
				clip.effects?.forEach(effect => taken.add(effect.id));
			}
		};
		add(state.project);
		state.log.forEach(entry => taken.add(entry.id));
		state.checkpoints.forEach(checkpoint => taken.add(checkpoint.id));
		return prefix => {
			for (; ;) {
				const id = `${prefix}-${generateUuid().replace(/-/g, '').slice(0, 6)}`;
				if (!taken.has(id)) {
					taken.add(id);
					return id;
				}
			}
		};
	}

	/** Takes the result of a pure change: keeps the new state, saves it soon, tells everyone. */
	private commit(project: IOpenProject, result: IStudioApplyResult, actor?: IStudioActor): IStudioApplyResult {
		if (result.state !== project.state) {
			project.state = result.state;
			project.saver.schedule();
			this._onDidChange.fire(project.resource);
		}
		if (actor) {
			this.clearActivity(project, actor);
		}
		return result;
	}

	//#endregion

	//#region Media

	assetUri(resource: URI, asset: IStudioAsset): URI {
		return isAbsolutePath(asset.path) ? resource.with({ path: URI.file(asset.path).path }) : joinPath(dirname(resource), asset.path);
	}

	/** What the file says about itself, as add_asset's fields. */
	private async probe(file: URI, kind: StudioAssetKind, call: IVoltHostToolCall | undefined): Promise<Record<string, unknown>> {
		if (kind === 'audio') {
			// The length, and with it the codec, the channels, the rate and the file's size, from one ffprobe run.
			const probed = await this.media.runScript(ffprobeScript(file.fsPath), { timeoutMs: 30_000 }, call);
			const read = probed.exitCode === 0 && !probed.refused ? parseStudioAudioFacts(probed.stdout) : undefined;
			if (read) {
				return read;
			}
			const facts = await this.media.probeAudio(file.fsPath, call);
			return 'error' in facts ? {} : { ...(facts.duration > 0 ? { duration: facts.duration } : {}) };
		}
		const facts = await this.media.probeVideo(file.fsPath, call);
		if ('error' in facts) {
			return {};
		}
		return {
			...(facts.width && facts.height ? { width: facts.width, height: facts.height } : {}),
			...(kind === 'video' ? { ...(facts.duration > 0 ? { duration: facts.duration } : {}), ...(facts.fps ? { fps: facts.fps } : {}), hasAudio: !!facts.audio } : {}),
			...(facts.codec ? { codec: facts.codec } : {}),
			...(kind === 'video' && facts.audio?.channels ? { channels: facts.audio.channels } : {}),
			...(kind === 'video' && facts.audio?.sampleRate ? { sampleRate: facts.audio.sampleRate } : {}),
			...(facts.sizeBytes ? { size: facts.sizeBytes } : {}),
		};
	}

	/** An asset's path as the project stores it: relative when the file is in the project's folder. */
	private storedPath(resource: URI, file: URI): string {
		const relative = relativePath(dirname(resource), file);
		return relative && !relative.startsWith('..') ? relative : file.fsPath;
	}

	/** add_asset operations with the file's facts filled in where the caller left them out. */
	private async enrich(resource: URI, ops: readonly IStudioOp[], call: IVoltHostToolCall | undefined): Promise<readonly IStudioOp[]> {
		// update_asset with a path (a relink) is read the same way: the new file's facts replace the old one's.
		const reads = (op: IStudioOp | undefined) => (op?.type === 'add_asset' || op?.type === 'update_asset') && typeof op.path === 'string' && !!op.path.trim();
		if (isWindows || !ops.some(reads)) {
			return ops;
		}
		return Promise.all(ops.map(async op => {
			if (!reads(op)) {
				return op;
			}
			const path = (op.path as string).trim();
			const file = isAbsolutePath(path) ? URI.file(path) : joinPath(dirname(resource), path);
			if (op.type === 'update_asset') {
				const relinked = this.projects.get(resource)?.state.project.assets.find(asset => asset.id === op.id);
				try {
					return relinked && op.duration === undefined && await this.fileService.exists(file) ? { ...(await this.probe(file, relinked.kind, call)), ...op, path: this.storedPath(resource, file) } : op;
				} catch {
					return op;
				}
			}
			const kind = (typeof op.kind === 'string' ? op.kind : studioAssetKindOf(path)) as StudioAssetKind | undefined;
			if (!kind || (op.duration !== undefined && op.width !== undefined) || (kind === 'audio' && op.duration !== undefined)) {
				return kind && op.kind === undefined ? { ...op, kind } : op;
			}
			try {
				if (!(await this.fileService.exists(file))) {
					return { ...op, kind };
				}
				return { ...(await this.probe(file, kind, call)), ...op, kind, path: this.storedPath(resource, file) };
			} catch {
				return { ...op, kind };
			}
		}));
	}

	async create(media: readonly URI[], options?: { readonly target?: URI; readonly name?: string; readonly actor?: IStudioActor }, call?: IVoltHostToolCall): Promise<URI> {
		const kinds = media.map(file => studioAssetKindOf(file.path));
		const unknown = media.find((_, index) => !kinds[index]);
		if (unknown) {
			throw new Error(localize('voltStudio.notMedia', "{0} is not a video, audio or image file Studio can place.", unknown.fsPath));
		}
		let target = options?.target;
		if (target) {
			if (await this.fileService.exists(target)) {
				throw new Error(localize('voltStudio.exists', "{0} already exists.", target.fsPath));
			}
		} else {
			if (!media.length) {
				throw new Error(localize('voltStudio.noMedia', "Give media files, or where to make the project."));
			}
			for (let attempt = 1; !target; attempt++) {
				const candidate = media[0].with({ path: studioProjectPathFor(media[0].path, attempt) });
				if (attempt > 200 || !(await this.fileService.exists(candidate))) {
					target = candidate;
				}
			}
		}
		const actor = options?.actor ?? STUDIO_HUMAN;
		const facts = isWindows ? media.map(() => ({})) : await Promise.all(media.map((file, index) => this.probe(file, kinds[index]!, call).catch(() => ({}))));
		const firstVideo = facts.find((_, index) => kinds[index] === 'video') as { width?: number; height?: number; fps?: number } | undefined;
		const even = (value: number | undefined) => value ? Math.max(2, Math.round(value / 2) * 2) : undefined;
		const empty = createStudioState(createStudioProject(`studio-${generateUuid().slice(0, 8)}`, options?.name?.trim() || basename(target).replace(/\.[^.]+$/, ''), { width: even(firstVideo?.width), height: even(firstVideo?.height), fps: firstVideo?.fps }));
		const newId = this.ids(empty);
		const ops: IStudioOp[] = [{ type: 'add_track', id: 'video-1', kind: 'video', name: 'Video 1' }];
		if (kinds.includes('audio')) {
			ops.push({ type: 'add_track', id: 'audio-1', kind: 'audio', name: 'Audio 1' });
		}
		media.forEach((file, index) => {
			const id = newId('asset');
			ops.push({ type: 'add_asset', id, kind: kinds[index]!, path: this.storedPath(target, file), ...facts[index] });
			ops.push({ type: 'add_clip', track: kinds[index] === 'audio' ? 'audio-1' : 'video-1', asset: id });
		});
		const made = applyStudioOps(empty, ops, { actor, note: media.length ? `Made from ${media.length} file${media.length === 1 ? '' : 's'}` : 'New project', now: Date.now(), newId });
		if (made.error) {
			throw new Error(made.error);
		}
		const text = serializeStudioState(made.state);
		await this.fileService.writeFile(target, VSBuffer.fromString(text));
		this.projects.get(target)?.store.dispose();
		this.adopt(target, made.state, text);
		this._onDidChange.fire(target);
		return target;
	}

	async importAsset(resource: URI, file: URI, actor: IStudioActor): Promise<IStudioAsset | { readonly error: string }> {
		const kind = studioAssetKindOf(file.path);
		if (!kind) {
			return { error: localize('voltStudio.notMedia', "{0} is not a video, audio or image file Studio can place.", file.fsPath) };
		}
		try {
			const result = await this.applyAs(resource, [{ type: 'add_asset', kind, path: file.fsPath }], { actor, note: `Imported ${basename(file)}` }, undefined);
			const added = result.entry?.changes.find(change => change.entity === 'asset' && change.before === undefined)?.after as IStudioAsset | undefined;
			return added ?? { error: result.error ?? localize('voltStudio.importFailed', "Could not import {0}.", file.fsPath) };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	//#endregion

	//#region Changes

	apply(resource: URI, ops: readonly IStudioOp[], options: IStudioApplyOptions): Promise<IStudioApplyResult> {
		return this.applyAs(resource, ops, options, undefined);
	}

	private async applyAs(resource: URI, ops: readonly IStudioOp[], options: IStudioApplyOptions, call: IVoltHostToolCall | undefined): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		const ready = await this.enrich(resource, ops, call);
		return this.commit(project, applyStudioOps(project.state, ready, { ...options, now: Date.now(), newId: this.ids(project.state) }), options.actor);
	}

	async undo(resource: URI, by: IStudioActor): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		// A person undoes the latest change, whoever made it; an agent only its own.
		return this.commit(project, undoStudio(project.state, by, Date.now(), by.kind === 'agent' ? by : undefined), by);
	}

	async redo(resource: URI, by: IStudioActor): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		return this.commit(project, redoStudio(project.state, by, Date.now()), by);
	}

	async revert(resource: URI, entryId: string, by: IStudioActor): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		return this.commit(project, revertStudioEntry(project.state, entryId, by, Date.now()), by);
	}

	async acceptProposal(resource: URI, entryId: string, by: IStudioActor): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		return this.commit(project, acceptStudioProposal(project.state, entryId, by, Date.now(), this.ids(project.state)));
	}

	async rejectProposal(resource: URI, entryId: string): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		return this.commit(project, rejectStudioProposal(project.state, entryId));
	}

	async checkpoint(resource: URI, name: string, by: IStudioActor): Promise<void> {
		const project = await this.project(resource);
		this.commit(project, { state: addStudioCheckpoint(project.state, name, by, Date.now(), this.ids(project.state)('cp')) });
	}

	async restoreCheckpoint(resource: URI, checkpointId: string, by: IStudioActor): Promise<IStudioApplyResult> {
		const project = await this.project(resource);
		return this.commit(project, restoreStudioCheckpoint(project.state, checkpointId, by, Date.now(), this.ids(project.state)), by);
	}

	//#endregion

	//#region Activity

	activity(resource: URI): readonly IStudioActivity[] {
		return this.projects.get(resource)?.activities ?? [];
	}

	announce(activity: Omit<IStudioActivity, 'until'> & { readonly forMs?: number }): void {
		const project = this.projects.get(activity.resource);
		if (!project) {
			return;
		}
		const forMs = Math.min(Math.max(activity.forMs ?? ACTIVITY_MS, 500), 10 * 60_000);
		for (const old of project.activities.filter(candidate => candidate.actor.id === activity.actor.id)) {
			old.timer.dispose();
		}
		const entry = {
			resource: activity.resource, actor: activity.actor, label: activity.label, clipIds: activity.clipIds, trackIds: activity.trackIds, until: Date.now() + forMs,
			timer: disposableTimeout(() => {
				project.activities = project.activities.filter(candidate => candidate !== entry);
				this._onDidChangeActivity.fire(project.resource);
			}, forMs, project.store),
		};
		project.activities = [...project.activities.filter(candidate => candidate.actor.id !== activity.actor.id), entry];
		this._onDidChangeActivity.fire(project.resource);
	}

	private clearActivity(project: IOpenProject, actor: IStudioActor): void {
		const mine = project.activities.filter(candidate => candidate.actor.id === actor.id);
		if (mine.length) {
			mine.forEach(entry => entry.timer.dispose());
			project.activities = project.activities.filter(candidate => candidate.actor.id !== actor.id);
			this._onDidChangeActivity.fire(project.resource);
		}
	}

	//#endregion

	//#region Renders

	previewProxy(file: URI, chatId?: string): Promise<URI | undefined> {
		let made = this.proxies.get(file);
		if (!made) {
			made = this.makeProxy(file, chatId ? { sessionId: chatId } : undefined).catch(err => {
				this.logService.warn('[volt studio] preview copy failed', err);
				return undefined;
			});
			this.proxies.set(file, made);
			// A failure is tried again the next time it is asked for.
			void made.then(proxy => {
				if (!proxy) {
					this.proxies.delete(file);
				}
			});
		}
		return made;
	}

	private async makeProxy(file: URI, call: IVoltHostToolCall | undefined): Promise<URI | undefined> {
		if (isWindows) {
			return undefined;
		}
		const stat = await this.fileService.stat(file);
		const key = `studio-proxy|${file.fsPath}|${stat.mtime}|${stat.size}|${PROXY_SIZE}`;
		const cached = await this.media.cacheGet(key);
		if (cached?.files[0]) {
			return URI.file(cached.files[0]);
		}
		const id = `studio-proxy-${generateUuid().slice(0, 8)}`;
		// Short keyframe distance: the preview seeks all the time.
		const args = ['-y', '-i', file.fsPath, '-map', '0:v:0', '-map', '0:a:0?',
			'-vf', `scale=w='min(${PROXY_SIZE},iw)':h='min(${PROXY_SIZE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
			'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-g', '10', '-movflags', '+faststart',
			'-c:a', 'aac', '-b:a', '192k', '-ar', '48000', 'proxy.mp4'];
		const made = await this.media.runScript(studioTempScript(id, [args]), { timeoutMs: EXPORT_TIMEOUT_MS, id }, call);
		const folder = parseMediaScriptOutput(made.combined).out;
		if (made.refused || made.exitCode !== 0 || !folder) {
			this.logService.warn('[volt studio] preview copy: ffmpeg failed', made.refused?.reason ?? (made.stderr || made.combined).slice(-400));
			return undefined;
		}
		const output = `${folder}/proxy.mp4`;
		this.media.cachePut(key, [output]);
		return URI.file(output);
	}

	renders(resource: URI): readonly IStudioRenderJob[] {
		return this.projects.get(resource)?.renders ?? [];
	}

	render(resource: URI, request: IStudioRenderRequest, chatId?: string): IStudioRenderJob {
		return this.startRender(resource, request, chatId ? { sessionId: chatId } : undefined);
	}

	private startRender(resource: URI, request: IStudioRenderRequest, call: IVoltHostToolCall | undefined): RenderJob {
		const id = `studio-render-${generateUuid().slice(0, 8)}`;
		const job = new RenderJob(id, request, () => void this.stdio.cancelExec(id).catch(() => undefined));
		const listed = (project: IOpenProject | undefined, add: boolean) => {
			if (project) {
				project.renders = add ? [...project.renders, job] : project.renders.filter(candidate => candidate !== job);
				this._onDidChangeRenders.fire(resource);
			}
		};
		listed(this.projects.get(resource), true);
		job.result = (async (): Promise<RenderResult> => {
			try {
				const project = await this.project(resource);
				if (!project.renders.includes(job)) {
					listed(project, true);
				}
				return await this.runRender(project, job, call);
			} catch (err) {
				this.logService.warn('[volt studio] render failed', err);
				return { error: err instanceof Error ? err.message : String(err) };
			} finally {
				listed(this.projects.get(resource), false);
				job.progressEmitter.dispose();
			}
		})();
		return job;
	}

	/** The project a render draws: with the waiting proposals as if accepted, when asked. */
	private renderProject(project: IOpenProject, withProposals: boolean | undefined): IStudioProject {
		if (!withProposals || !studioProposals(project.state).length) {
			return project.state.project;
		}
		const preview = previewStudioProposals(project.state, this.ids(project.state));
		// The preview keeps removed clips (the timeline strikes them out); the picture must not.
		return { ...preview.project, clips: preview.project.clips.filter(clip => preview.pending.get(clip.id)?.kind !== 'removed') };
	}

	/** What tells one picture of the project from another: its revision, the proposals drawn, and what was asked. */
	private renderKey(project: IOpenProject, what: string, withProposals: boolean | undefined, args: unknown): string {
		const proposals = withProposals ? studioProposals(project.state).map(entry => entry.id).join(',') : '';
		return `studio|${project.resource.fsPath}|${project.state.project.id}|${project.state.revision}|${proposals}|${what}|${JSON.stringify(args)}`;
	}

	private async runRender(project: IOpenProject, job: RenderJob, call: IVoltHostToolCall | undefined): Promise<RenderResult> {
		if (isWindows) {
			return { error: localize('voltStudio.noWindows', "Studio renders on macOS and Linux in this version of Volt.") };
		}
		const request = job.request;
		const resource = project.resource;
		const source = this.renderProject(project, request.withProposals);
		const assetPath = (asset: IStudioAsset) => this.assetUri(resource, asset).fsPath;
		const temp = request.kind !== 'export';
		const key = request.kind === 'frame' ? this.renderKey(project, 'frame', request.withProposals, [request.at ?? 0, request.size ?? 0]) : undefined;
		if (key) {
			const cached = await this.media.cacheGet(key);
			if (cached?.files[0]) {
				return { output: URI.file(cached.files[0]) };
			}
		}
		let target: URI | undefined;
		if (!temp) {
			target = request.output ?? await this.freeExport(resource, source.name);
			job.output = target;
		}
		const name = request.kind === 'frame' ? 'frame.jpg' : 'preview.mp4';
		const plan = studioFfmpegArgs(source, { kind: request.kind, at: request.at, from: request.from, to: request.to, size: request.size }, assetPath, target ? target.fsPath : name, path => this.effectFile(resource, path));
		if ('error' in plan) {
			return plan;
		}
		const fail = (error: string): RenderResult => {
			if (target) {
				// A stopped ffmpeg leaves half a file.
				void this.fileService.del(target).catch(() => undefined);
			}
			return { error };
		};
		let log = '';
		let folder: string | undefined;
		const read = (text: string) => {
			if (!text) {
				return;
			}
			folder ??= parseMediaScriptOutput(text).out;
			log = (log + text).slice(-8_000);
			const progress = parseFfmpegProgress(log);
			if (progress && plan.duration > 0) {
				const fraction = Math.min(1, progress.seconds / plan.duration);
				if (fraction - job.progress >= 0.005 || (progress.done && job.progress < 1)) {
					job.progress = progress.done ? 1 : fraction;
					job.progressEmitter.fire(job.progress);
					this._onDidChangeRenders.fire(resource);
				}
			}
		};
		const script = temp ? studioTempScript(job.id, [plan.args], true) : ffmpegRunScript(plan.args);
		const first = await this.media.runScript(script, { timeoutMs: temp && request.kind === 'frame' ? FRAME_TIMEOUT_MS : EXPORT_TIMEOUT_MS, id: job.id, background: true }, call);
		if (first.refused) {
			return fail(`Volt could not run ffmpeg: ${first.refused.reason}`);
		}
		let exitCode = first.exitCode;
		read(first.combined);
		if (first.running) {
			let offset = 0;
			log = '';
			for (; ;) {
				const next = await this.stdio.jobWait(job.id, 700, undefined, offset);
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
		if (job.cancelled) {
			return fail(localize('voltStudio.cancelled', "The render was cancelled."));
		}
		const missing = parseMediaScriptOutput(log).missing;
		if (missing && exitCode === 127) {
			return fail(missingBinaryMessage(missing).replace(/media_inspect/g, 'Studio'));
		}
		if (exitCode !== 0) {
			const said = log.split('\n').filter(line => line.trim() && !/^[a-z_0-9]+=/.test(line.trim()) && !line.startsWith(MEDIA_OUT_MARK)).slice(-6).join('\n').trim();
			return fail(`ffmpeg could not render the project (exit ${exitCode ?? 'none'}).${said ? ` It said: ${said.slice(-600)}` : ''}`);
		}
		if (target) {
			return { output: target };
		}
		if (!folder) {
			return { error: 'The render finished, but Volt could not find where it was written.' };
		}
		const output = `${folder}/${name}`;
		if (key) {
			this.media.cachePut(key, [output]);
		}
		return { output: URI.file(output) };
	}

	/** `<name>.mp4` beside the project, or the first `-N` that is not there yet. */
	private async freeExport(resource: URI, name: string): Promise<URI> {
		const stem = name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || basename(resource).replace(/\.[^.]+$/, '');
		const base = joinPath(dirname(resource), `${stem}${STUDIO_FILE_EXTENSION}`);
		for (let attempt = 1; attempt < 200; attempt++) {
			const candidate = base.with({ path: studioExportPath(base.path, attempt) });
			if (!(await this.fileService.exists(candidate))) {
				return candidate;
			}
		}
		return base.with({ path: studioExportPath(base.path, Date.now()) });
	}

	//#endregion

	//#region The agents' tools

	private actorOf(call: IVoltHostToolCall | undefined): { readonly actor: IStudioActor; readonly chatId: string | undefined } {
		let chatId: string | undefined;
		try {
			chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		} catch {
			chatId = call?.sessionId;
		}
		const title = chatId ? this.history.get(chatId)?.title?.trim() : undefined;
		return { chatId, actor: { kind: 'agent', id: chatId ?? call?.external?.name ?? 'agent', name: title || 'Agent' } };
	}

	private resolve(raw: unknown, call: IVoltHostToolCall | undefined): URI | { readonly error: string } {
		const text = typeof raw === 'string' ? raw.trim() : '';
		if (!text) {
			return { error: 'Pass a file path.' };
		}
		const value = /^file:\/\//i.test(text) ? URI.parse(text).fsPath : text;
		if (isAbsolutePath(value)) {
			return URI.file(value);
		}
		const cwd = call?.cwd ?? this.workspace.getWorkspace().folders[0]?.uri.fsPath;
		return cwd ? joinPath(URI.file(cwd), value) : { error: `${value} is relative and no folder is open; pass an absolute path.` };
	}

	private async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		try {
			if (name === STUDIO_CAPABILITIES_TOOL_NAME) {
				return { text: describeStudioCapabilities() };
			}
			if (name === STUDIO_OPEN_TOOL_NAME) {
				return await this.toolOpen(args, call);
			}
			// One project open and none named: that one.
			const only = this.projects.size === 1 ? [...this.projects.keys()][0] : undefined;
			const resource = args.project === undefined && only ? only : this.resolve(args.project, call);
			if ('error' in resource) {
				return { error: `Pass \`project\`: the .voltstudio file. ${resource.error}` };
			}
			let state: IStudioState;
			try {
				state = await this.open(resource);
			} catch (err) {
				return { error: `${err instanceof Error ? err.message : String(err)} Open or make one with ${STUDIO_OPEN_TOOL_NAME}.` };
			}
			switch (name) {
				case STUDIO_READ_TOOL_NAME: return {
					text: JSON.stringify({
						path: resource.fsPath,
						...describeStudio(state, { from: parseMediaTimestamp(args.from), to: parseMediaTimestamp(args.to), history: typeof args.history === 'number' ? Math.max(0, Math.min(100, Math.round(args.history))) : undefined, view: this.views.get(resource) }),
					}),
				};
				case STUDIO_ANALYZE_TOOL_NAME: return await this.toolAnalyze(resource, args, call);
				case STUDIO_APPLY_TOOL_NAME: return await this.toolApply(resource, args, call);
				case STUDIO_HISTORY_TOOL_NAME: return await this.toolHistory(resource, args, call);
				case STUDIO_RENDER_TOOL_NAME: return await this.toolRender(resource, args, call);
			}
			return { error: `Unknown tool ${name}` };
		} catch (err) {
			this.logService.warn(`[volt studio] ${name} failed`, err);
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	private async toolOpen(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const { actor, chatId } = this.actorOf(call);
		const media: URI[] = [];
		for (const item of Array.isArray(args.media) ? args.media : []) {
			const file = this.resolve(item, call);
			if ('error' in file) {
				return { error: `\`media\`: ${file.error}` };
			}
			if (!(await this.fileService.exists(file))) {
				return { error: `No such file: ${file.fsPath}` };
			}
			media.push(file);
		}
		let resource: URI;
		let made = false;
		if (typeof args.path === 'string' && args.path.trim()) {
			const given = this.resolve(args.path, call);
			if ('error' in given) {
				return given;
			}
			resource = extname(given) ? given : given.with({ path: `${given.path}${STUDIO_FILE_EXTENSION}` });
			if (!(await this.fileService.exists(resource))) {
				resource = await this.create(media, { target: resource, name: typeof args.name === 'string' ? args.name : undefined, actor }, call);
				made = true;
			} else if (media.length) {
				return { error: `${resource.fsPath} already exists. Open it without \`media\` and add the files with ${STUDIO_APPLY_TOOL_NAME} (add_asset, add_clip), or pass another \`path\`.` };
			}
		} else if (media.length) {
			resource = await this.create(media, { name: typeof args.name === 'string' ? args.name : undefined, actor }, call);
			made = true;
		} else {
			return { error: 'Pass `path` (a .voltstudio file to open, or where to make one) or `media` (files to make a project from).' };
		}
		const state = await this.open(resource);
		let shown = false;
		if (CommandsRegistry.getCommand(STUDIO_OPEN_COMMAND_ID)) {
			try {
				await this.commandService.executeCommand(STUDIO_OPEN_COMMAND_ID, resource, { chatId, preserveFocus: true });
				shown = true;
			} catch (err) {
				this.logService.warn('[volt studio] could not show the project', err);
			}
		}
		return {
			text: [
				`${made ? 'Made' : 'Opened'} ${resource.fsPath}${shown ? ', shown in a Studio tab' : ''}. Pass this path as \`project\`.`,
				JSON.stringify(describeStudio(state, { history: 0 })),
			].join('\n'),
		};
	}

	private async toolApply(resource: URI, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		let raw = args.ops;
		if (typeof raw === 'string') {
			try {
				raw = JSON.parse(raw);
			} catch {
				return { error: '`ops` must be a list of operations: [{ "type": "...", ... }].' };
			}
		}
		const ops = (Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : []) as IStudioOp[];
		if (!ops.length || ops.some(op => !op || typeof op !== 'object' || typeof op.type !== 'string')) {
			return { error: `Pass \`ops\`: a list of { type, ...fields }. ${STUDIO_CAPABILITIES_TOOL_NAME} lists the operations.` };
		}
		const { actor } = this.actorOf(call);
		const note = typeof args.note === 'string' && args.note.trim() ? args.note.trim().slice(0, 200) : undefined;
		const label = typeof args.working_on === 'string' && args.working_on.trim() ? args.working_on.trim().slice(0, 80) : note ?? 'Editing';
		const before = this.projects.get(resource)!.state.project;
		const named = (fields: readonly string[], known: readonly { readonly id: string }[]) => [...new Set(ops.flatMap(op => fields.map(field => op[field])).filter((id): id is string => typeof id === 'string' && known.some(item => item.id === id)))];
		this.announce({ resource, actor, label, clipIds: named(['id', 'clip'], before.clips), trackIds: named(['track', 'id'], before.tracks) });
		const result = await this.applyAs(resource, ops, { actor, note, propose: args.propose === true, base: typeof args.base === 'number' ? args.base : undefined }, call);
		if (result.error || !result.entry) {
			return { error: [result.error ?? 'Nothing changed.', result.conflicts?.length ? `Conflicts: ${JSON.stringify(result.conflicts)}` : '', `The project is at revision ${result.state.revision}.`].filter(Boolean).join(' ') };
		}
		const entry = result.entry;
		const ids = (kind: 'made' | 'changed' | 'removed') => entry.changes
			.filter(change => change.entity !== 'project' && change.entity !== 'trackOrder' && (kind === 'made' ? change.before === undefined : kind === 'removed' ? change.after === undefined : change.before !== undefined && change.after !== undefined))
			.map(change => `${change.entity} ${change.id}`);
		// The clips it touched stay marked for a moment, so the user sees where the agent worked.
		const after = result.state.project;
		const touched = entry.changes.filter(change => change.entity === 'clip' && after.clips.some(clip => clip.id === change.id)).map(change => change.id);
		if (touched.length && entry.status === 'applied') {
			this.announce({ resource, actor, label, clipIds: touched, trackIds: [], forMs: TOUCHED_MS });
		}
		return {
			text: JSON.stringify({
				status: entry.status === 'proposed' ? 'proposed: shown on the timeline for the user to accept or reject; not part of the project yet' : 'applied',
				entry: entry.id,
				revision: result.state.revision,
				...(ids('made').length ? { made: ids('made') } : {}),
				...(ids('changed').length ? { changed: ids('changed') } : {}),
				...(ids('removed').length ? { removed: ids('removed') } : {}),
			}),
		};
	}

	private async toolHistory(resource: URI, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const { actor } = this.actorOf(call);
		const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'list';
		const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
		const done = (result: IStudioApplyResult, what: string): IVoltHostToolResult => result.error
			? { error: result.error }
			: { text: JSON.stringify({ status: what, ...(result.entry ? { entry: result.entry.id } : {}), revision: result.state.revision }) };
		switch (action) {
			case 'list': {
				const state = this.projects.get(resource)!.state;
				const described = describeStudio(state, { history: 30 });
				return {
					text: JSON.stringify({
						revision: state.revision,
						entries: described.recent ?? [],
						...(described.waitingForUser ? { waitingForUser: described.waitingForUser } : {}),
						checkpoints: state.checkpoints.map(checkpoint => ({ id: checkpoint.id, name: checkpoint.name, revision: checkpoint.revision })),
					}),
				};
			}
			case 'undo': return done(await this.undo(resource, actor), 'undone');
			case 'revert': {
				const entry = text(args.entry);
				return entry ? done(await this.revert(resource, entry, actor), 'reverted') : { error: 'Pass `entry`: the id of the change to take back (see `list`).' };
			}
			case 'checkpoint': {
				await this.checkpoint(resource, text(args.name) ?? '', actor);
				const made = this.projects.get(resource)!.state.checkpoints.at(-1);
				return { text: JSON.stringify({ status: 'saved', checkpoint: made?.id, name: made?.name, revision: made?.revision }) };
			}
			case 'restore': {
				const checkpoint = text(args.checkpoint);
				return checkpoint ? done(await this.restoreCheckpoint(resource, checkpoint, actor), 'restored') : { error: 'Pass `checkpoint`: its id (see `list`).' };
			}
		}
		return { error: '`action` is list, undo, revert, checkpoint or restore.' };
	}

	private async toolRender(resource: URI, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const kind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : '';
		const time = (value: unknown, field: string): number | undefined | { readonly error: string } => {
			if (value === undefined || value === null || value === '') {
				return undefined;
			}
			return parseMediaTimestamp(value) ?? { error: `\`${field}\` is a timeline time: seconds, or "0:05".` };
		};
		const at = time(args.at, 'at');
		const from = time(args.from, 'from');
		const to = time(args.to, 'to');
		for (const value of [at, from, to]) {
			if (typeof value === 'object') {
				return value;
			}
		}
		const size = typeof args.size === 'number' && args.size > 0 ? Math.round(args.size) : undefined;
		const withProposals = args.with_proposals === true;
		const project = this.projects.get(resource)!;
		switch (kind) {
			case 'frame': {
				const result = await this.startRender(resource, { kind: 'frame', at: at as number | undefined, size, withProposals }, call).result;
				if ('error' in result) {
					return result;
				}
				const image = await this.dataUrl(result.output);
				return { text: `The composed frame at ${formatMediaTimestamp(at as number | undefined ?? 0)} of ${resource.fsPath} (revision ${project.state.revision}), saved as ${result.output.fsPath}.`, ...(image ? { image } : {}) };
			}
			case 'sheet':
				return await this.toolSheet(project, { from: from as number | undefined, to: to as number | undefined, count: typeof args.count === 'number' ? args.count : undefined, size }, withProposals, call);
			case 'preview':
			case 'export': {
				// One of a kind at a time: a second call waits for the one already running.
				const running = project.renders.find(job => job.request.kind === kind);
				const job = running ?? this.startRender(resource, kind === 'export'
					? { kind, from: from as number | undefined, to: to as number | undefined, withProposals, output: resource.with({ path: await this.freeToolExport(resource) }) }
					: { kind, from: from as number | undefined, to: to as number | undefined, size, withProposals }, call);
				const result = await Promise.race([job.result, timeout(TOOL_WAIT_MS).then(() => undefined)]);
				if (!result) {
					return { text: `Still rendering: ${Math.round(job.progress * 100)}% done${job.output ? `, writing ${job.output.fsPath}` : ''}. It keeps running in Volt; call ${STUDIO_RENDER_TOOL_NAME} again with the same \`kind\` to wait for it.` };
				}
				if ('error' in result) {
					return result;
				}
				return { text: `${kind === 'export' ? 'Exported' : 'Rendered a preview'} to ${result.output.fsPath}${running ? '' : ` (revision ${project.state.revision})`}. Check it with media_inspect if you need to see it.` };
			}
		}
		return { error: '`kind` is frame, sheet, preview or export.' };
	}

	/** `<project file name>.mp4` beside the project: the path the sandbox was told an export writes. */
	private async freeToolExport(resource: URI): Promise<string> {
		for (let attempt = 1; attempt < 200; attempt++) {
			const candidate = studioExportPath(resource.path, attempt);
			if (!(await this.fileService.exists(resource.with({ path: candidate })))) {
				return candidate;
			}
		}
		return studioExportPath(resource.path, Date.now());
	}

	private async toolSheet(project: IOpenProject, spec: IStudioSheetSpec, withProposals: boolean, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		if (isWindows) {
			return { error: 'Studio renders on macOS and Linux in this version of Volt.' };
		}
		const resource = project.resource;
		const plan = studioContactSheetPlan(this.renderProject(project, withProposals), spec, asset => this.assetUri(resource, asset).fsPath, path => this.effectFile(resource, path));
		if ('error' in plan) {
			return plan;
		}
		const describe = (sheet: string, cached: boolean) => `A contact sheet of ${plan.times.length} composed frame${plan.times.length === 1 ? '' : 's'} of ${resource.fsPath} (revision ${project.state.revision}), left to right then top to bottom, each labelled with its timeline time: ${plan.times.map(formatMediaTimestamp).join(', ')}. Saved as ${sheet}${cached ? ' (cached)' : ''}.`;
		const key = this.renderKey(project, 'sheet', withProposals, [plan.times, spec.size ?? 0]);
		const cached = await this.media.cacheGet(key);
		if (cached?.files[0]) {
			const image = await this.dataUrl(URI.file(cached.files[0]));
			if (image) {
				return { text: describe(cached.files[0], true), image };
			}
		}
		const made = await this.media.runScript(studioTempScript(`studio-sheet-${generateUuid().slice(0, 8)}`, plan.commands), { timeoutMs: FRAME_TIMEOUT_MS }, call);
		if (made.refused) {
			return { error: `Volt could not run ffmpeg: ${made.refused.reason}` };
		}
		const output = parseMediaScriptOutput(made.stdout);
		if (output.missing && made.exitCode === 127) {
			return { error: missingBinaryMessage(output.missing).replace(/media_inspect/g, STUDIO_RENDER_TOOL_NAME) };
		}
		if (made.exitCode !== 0 || !output.out) {
			return { error: `ffmpeg could not render the frames (exit ${made.exitCode ?? 'none'}): ${(made.stderr || made.combined).trim().slice(-600) || 'no output'}` };
		}
		const sheet = `${output.out}/${STUDIO_SHEET_NAME}`;
		const image = await this.dataUrl(URI.file(sheet));
		if (!image) {
			return { error: `The frames were rendered into ${output.out}, but the sheet could not be read.` };
		}
		this.media.cachePut(key, [sheet]);
		return { text: describe(sheet, false), image };
	}

	/** Where an effect's file (a LUT) is on disk: its path as it is, or beside the project file. */
	private effectFile(resource: URI, path: string): string {
		return isAbsolutePath(path) ? path : joinPath(dirname(resource), path).fsPath;
	}

	/** What the person looking at a project has under the playhead and selected, for studio_read's `view`. Kept in memory only. */
	private readonly views = new ResourceMap<IStudioViewState>();

	setViewState(resource: URI, view: IStudioViewState | undefined): void {
		if (view && (view.time !== undefined || view.selection?.length)) {
			this.views.set(resource, { ...(view.time !== undefined ? { time: view.time } : {}), ...(view.selection?.length ? { selection: [...view.selection] } : {}) });
		} else {
			this.views.delete(resource);
		}
	}

	viewState(resource: URI): IStudioViewState | undefined {
		return this.views.get(resource);
	}

	/** studio_analyze: the mix measured as it would be exported, its silences, and shot changes of the timeline or of one asset. */
	private async toolAnalyze(resource: URI, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		if (isWindows) {
			return { error: 'Studio measures on macOS and Linux in this version of Volt.' };
		}
		const project = this.projects.get(resource)!;
		const source = project.state.project;
		const times: (number | undefined)[] = [];
		for (const field of ['from', 'to']) {
			const value = args[field];
			const time = value === undefined || value === null || value === '' ? undefined : parseMediaTimestamp(value);
			if (time === undefined && value !== undefined && value !== null && value !== '') {
				return { error: `\`${field}\` is a timeline time: seconds, or "0:05".` };
			}
			times.push(time);
		}
		const [from, to] = times;
		const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
		const failed = (ran: { readonly refused?: { readonly reason: string }; readonly exitCode: number | null; readonly stdout: string }): IVoltHostToolResult | undefined => {
			if (ran.refused) {
				return { error: `Volt could not run ffmpeg: ${ran.refused.reason}` };
			}
			const missing = parseMediaScriptOutput(ran.stdout).missing;
			return missing && ran.exitCode === 127 ? { error: missingBinaryMessage(missing).replace(/media_inspect/g, STUDIO_ANALYZE_TOOL_NAME) } : undefined;
		};
		const assetId = typeof args.asset === 'string' && args.asset.trim() ? args.asset.trim() : undefined;
		if (assetId) {
			const asset = source.assets.find(candidate => candidate.id === assetId);
			if (!asset) {
				return { error: `There is no asset ${assetId}. Assets: ${source.assets.map(candidate => candidate.id).join(', ') || 'none'}.` };
			}
			if (asset.kind !== 'video') {
				return { error: `${assetId} is ${asset.kind === 'audio' ? 'a sound' : 'an image'}: only a video has shot changes.` };
			}
			const start = from ?? 0;
			const file = this.assetUri(resource, asset).fsPath;
			const ran = await this.media.runScript(sceneCutsScript({ path: file, from: start, duration: to !== undefined ? Math.max(0, to - start) : undefined }), { timeoutMs: 10 * 60_000 }, call);
			const found = failed(ran) ? undefined : parseSceneCuts(ran.stdout, start);
			if (!found) {
				return failed(ran) ?? { error: `ffmpeg could not read ${file}.` };
			}
			return { text: JSON.stringify({ asset: asset.id, file, from: start, ...(to !== undefined ? { to } : {}), scenes: { of: asset.id, cuts: found.cuts, ...(found.more ? { more: true } : {}) } }) };
		}
		const scenes = args.scenes === true;
		const plan = studioAnalysisArgs(source, { from, to, sound: true, scenes, silenceDb: number(args.silence_db), silenceSeconds: number(args.silence_seconds) }, asset => this.assetUri(resource, asset).fsPath, path => this.effectFile(resource, path));
		if ('error' in plan) {
			return plan;
		}
		const ran = await this.media.runScript(studioAnalysisScript(plan), { timeoutMs: scenes ? 10 * 60_000 : FRAME_TIMEOUT_MS }, call);
		const refused = failed(ran);
		if (refused) {
			return refused;
		}
		const measured = parseStudioAnalysis(ran.stdout, plan.from, plan.duration);
		if ('error' in measured) {
			return measured;
		}
		const target = source.master?.loudness;
		const loud = measured.loudness;
		const round = (value: number) => Math.round(value * 1000) / 1000;
		return {
			text: JSON.stringify({
				project: resource.fsPath,
				revision: project.state.revision,
				from: round(plan.from), to: round(plan.from + plan.duration),
				loudness: loud ? {
					integratedLufs: loud.integrated ?? null,
					rangeLu: loud.range ?? null,
					truePeakDbtp: loud.truePeak ?? null,
					...(target !== undefined ? { targetLufs: target, ...(loud.integrated !== undefined ? { offTargetLu: Math.round((loud.integrated - target) * 10) / 10 } : {}) } : {}),
					limiter: !!source.master?.limiter,
					momentaryLufs: loud.momentary,
				} : null,
				silences: measured.silences,
				...(scenes ? { scenes: { of: 'timeline', cuts: measured.cuts, ...(measured.moreCuts ? { more: true } : {}) } } : {}),
			}),
		};
	}

	private async dataUrl(file: URI): Promise<string | undefined> {
		try {
			const read = await this.fileService.readFile(file, { limits: { size: MAX_IMAGE_BYTES } });
			return `data:image/${/\.png$/i.test(file.path) ? 'png' : 'jpeg'};base64,${encodeBase64(read.value)}`;
		} catch (err) {
			this.logService.warn(`[volt studio] could not read ${file.fsPath}`, err);
			return undefined;
		}
	}

	//#endregion
}

registerSingleton(IAgentStudioService, AgentStudioService, InstantiationType.Delayed);

/** Serves the studio_* tools from the start, before any Studio tab is open. */
class AgentStudioContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentStudio';
	constructor(@IAgentStudioService _service: IAgentStudioService) { }
}

registerWorkbenchContribution2(AgentStudioContribution.ID, AgentStudioContribution, WorkbenchPhase.AfterRestored);
