/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { encodeBase64 } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltExecResult, IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { chatExec } from '../../../../services/voltRuntime/common/execContext.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { isSandboxed } from '../../../../services/voltRuntime/common/hostToolSandbox.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import {
	addMediaSeen, audioAnalysisScript, describeAudioAnalysis, describeMediaSeen, describePdfFacts, describeSceneCuts, describeVideoFacts, ffprobeScript, formatMediaSize, formatMediaTimestamp, frameFileName, imageScript,
	IMediaCacheEntry, IMediaInspectArgs, IMediaSeen, isAudioMediaPath, IVideoFacts, loudnessSegments, MEDIA_INSPECT_TOOL_NAME, MEDIA_INSPECT_TOOLS, MEDIA_SHEET_NAME, mediaCacheKey, mediaKindOf, mergeMediaRanges,
	missingBinaryMessage, normalizeMediaArgs, pageFileName, parseAudioAnalysis, parseFfprobe, parseFfprobeAudio, parseMediaCache, parseMediaInspectArgs, parseMediaScriptOutput, parseMediaTimestamp, parsePdfInfo,
	parseSceneCuts, pdfInfoScript, pdfPagesScript, planPdfPages, planVideoFrames, rememberMedia, sceneCutsScript, shCommand, shotStarts, videoFramesScript,
} from '../../../../services/voltRuntime/common/tools/mediaInspect.js';

/** Reading a file's streams, and grabbing up to 16 frames of a long 4K video. */
const PROBE_TIMEOUT_MS = 30_000;
const FRAMES_TIMEOUT_MS = 180_000;
/** A contact sheet larger than this is not sent as a picture (its file is still listed). */
const MAX_SHEET_BYTES = 6 * 1024 * 1024;
const OUTPUT_CHARS = 8_000;
/** Finding the silences or the shots of a long video reads all of it. */
const ANALYSIS_TIMEOUT_MS = 300_000;
const CACHE_KEY = 'volt.agent.mediaCache';
const CACHE_SAVE_MS = 1_000;

/** The file a call is about, as the cache tells one version of it from another. */
interface IMediaFile {
	readonly path: string;
	readonly mtime: number;
	readonly size: number;
}

/** What one look made: the answer, and what to keep of it. */
interface IInspected {
	readonly result: IVoltHostToolResult;
	/** The picture the model sees, as a file. */
	readonly image?: string;
	readonly files?: readonly string[];
	readonly seen?: IMediaSeen;
	readonly duration?: number;
}

export const IAgentMediaInspectService = createDecorator<IAgentMediaInspectService>('agentMediaInspectService');

/**
 * media_inspect: lets an agent look into a video, a PDF or an image. Runs ffprobe/ffmpeg and
 * poppler in the chat's shell (and its sandbox), and hands back the facts, a labelled contact sheet
 * the model sees, and the saved frames' paths.
 */
export interface IAgentMediaInspectService {
	readonly _serviceBrand: undefined;
	/** A video file's facts from ffprobe, run for the chat of `call` (in its sandbox) or for the user; an error says why not (ffprobe missing: how to install it). */
	probeVideo(path: string, call?: IVoltHostToolCall): Promise<IVideoFacts | { readonly error: string }>;
	/** Runs a POSIX shell script as media_inspect runs its own: for the chat of `call`, in its sandbox when it has one. */
	runScript(script: string, options: { readonly timeoutMs: number; readonly id?: string; readonly background?: boolean; readonly cwd?: string }, call?: IVoltHostToolCall): Promise<IVoltExecResult>;
	/** A sound file's length (and whether a file has sound at all), from ffprobe. */
	probeAudio(path: string, call?: IVoltHostToolCall): Promise<{ readonly duration: number; readonly hasAudio: boolean } | { readonly error: string }>;
	/**
	 * A kept answer (media_inspect's, a Studio frame's): undefined when the question is new or a
	 * picture it made is gone from the temp folder. Keys say what was asked of which version of what.
	 */
	cacheGet(key: string): Promise<IMediaCacheEntry | undefined>;
	/** Keeps an answer's files (paths, never their bytes) and text for the next time it is asked. */
	cachePut(key: string, files: readonly string[], more?: Pick<IMediaCacheEntry, 'text' | 'image' | 'seen' | 'duration'>): void;
	/** The stretches (seconds, joined) of the file at absolute `path` that the chat's agent has looked at with media_inspect. */
	seenRanges(chatId: string, path: string): readonly { readonly from: number; readonly to: number }[];
	readonly onDidChangeSeen: Event<{ readonly chatId: string; readonly path: string }>;
}

function isAbsolutePath(path: string): boolean {
	return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path);
}

function tail(text: string, max = 600): string {
	const clean = text.replace(/\r/g, '').trim();
	return clean.length > max ? clean.slice(-max) : clean;
}

export class AgentMediaInspectService extends Disposable implements IAgentMediaInspectService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeSeen = this._register(new Emitter<{ readonly chatId: string; readonly path: string }>());
	readonly onDidChangeSeen: Event<{ readonly chatId: string; readonly path: string }> = this._onDidChangeSeen.event;

	/** Oldest first. */
	private readonly cache = new Map<string, IMediaCacheEntry>();
	private readonly cacheSaver: RunOnceScheduler;
	/** Chat, then file: the looks its agent took. Kept while the chat exists; not across a reload. */
	private readonly seen = new Map<string, Map<string, { readonly looks: IMediaSeen[]; readonly duration: number }>>();

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IStorageService private readonly storage: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		for (const entry of parseMediaCache(storage.get(CACHE_KEY, StorageScope.WORKSPACE))) {
			this.cache.set(entry.key, entry);
		}
		this.cacheSaver = this._register(new RunOnceScheduler(() => this.saveCache(), CACHE_SAVE_MS));
		this._register(storage.onWillSaveState(() => {
			if (this.cacheSaver.isScheduled()) {
				this.saveCache();
			}
		}));
		// A chat that is gone takes what it saw with it.
		this._register(history.onDidChange(() => {
			for (const chatId of [...this.seen.keys()]) {
				if (!this.history.get(chatId)) {
					this.seen.delete(chatId);
				}
			}
		}));
		this._register(hostTools.registerToolProvider({
			tools: MEDIA_INSPECT_TOOLS,
			invoke: (name, args, call) => this.invoke(name, args, call),
		}));
	}

	private async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		if (name !== MEDIA_INSPECT_TOOL_NAME) {
			return { error: `Unknown tool ${name}` };
		}
		try {
			return await this.inspect(args, call);
		} catch (err) {
			this.logService.warn('[volt media] media_inspect failed', err);
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	async probeVideo(path: string, call?: IVoltHostToolCall): Promise<IVideoFacts | { readonly error: string }> {
		if (isWindows) {
			return { error: 'Volt reads video files with ffprobe on macOS and Linux only in this version.' };
		}
		try {
			const probe = await this.run(ffprobeScript(path), PROBE_TIMEOUT_MS, call, undefined);
			const failed = this.failure(probe, 'ffprobe');
			if (failed) {
				return { error: failed.error ?? 'ffprobe failed.' };
			}
			return parseFfprobe(probe.stdout) ?? { error: `${path} has no video stream ffprobe can read.` };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	runScript(script: string, options: { readonly timeoutMs: number; readonly id?: string; readonly background?: boolean; readonly cwd?: string }, call?: IVoltHostToolCall): Promise<IVoltExecResult> {
		return this.run(script, options.timeoutMs, call, options.cwd, options);
	}

	async probeAudio(path: string, call?: IVoltHostToolCall): Promise<{ readonly duration: number; readonly hasAudio: boolean } | { readonly error: string }> {
		if (isWindows) {
			return { error: 'Volt reads media files with ffprobe on macOS and Linux only in this version.' };
		}
		try {
			const probe = await this.run(ffprobeScript(path), PROBE_TIMEOUT_MS, call, undefined);
			const failed = this.failure(probe, 'ffprobe');
			if (failed) {
				return { error: failed.error ?? 'ffprobe failed.' };
			}
			return parseFfprobeAudio(probe.stdout) ?? { error: `${path} has nothing ffprobe can read.` };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	//#region The cache, and what each chat saw

	async cacheGet(key: string): Promise<IMediaCacheEntry | undefined> {
		const entry = this.cache.get(key);
		if (!entry) {
			return undefined;
		}
		// The temp folder is emptied behind Volt's back: an answer whose pictures are gone is asked again.
		const there = await Promise.all(entry.files.map(file => this.fileService.exists(URI.file(file)).catch(() => false)));
		if (there.includes(false)) {
			this.cache.delete(key);
			this.cacheSaver.schedule();
			return undefined;
		}
		return entry;
	}

	cachePut(key: string, files: readonly string[], more?: Pick<IMediaCacheEntry, 'text' | 'image' | 'seen' | 'duration'>): void {
		rememberMedia(this.cache, { key, files: [...files], ...more });
		this.cacheSaver.schedule();
	}

	private saveCache(): void {
		this.cacheSaver.cancel();
		if (this.cache.size) {
			this.storage.store(CACHE_KEY, JSON.stringify([...this.cache.values()]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(CACHE_KEY, StorageScope.WORKSPACE);
		}
	}

	seenRanges(chatId: string, path: string): readonly { readonly from: number; readonly to: number }[] {
		return mergeMediaRanges(this.seen.get(chatId)?.get(path)?.looks ?? []);
	}

	/** Notes the look for the call's chat, and returns the line that tells the agent what it has seen of the file. */
	private noteSeen(call: IVoltHostToolCall | undefined, path: string, look: IMediaSeen | undefined, duration: number | undefined): string | undefined {
		let chatId: string | undefined;
		try {
			chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		} catch {
			chatId = call?.sessionId;
		}
		if (!chatId || !look) {
			return undefined;
		}
		let files = this.seen.get(chatId);
		if (!files) {
			files = new Map();
			this.seen.set(chatId, files);
		}
		const before = files.get(path);
		const next = { looks: addMediaSeen(before?.looks ?? [], look), duration: duration ?? before?.duration ?? 0 };
		files.set(path, next);
		this._onDidChangeSeen.fire({ chatId, path });
		return describeMediaSeen(next.looks, next.duration);
	}

	/** A text-only finding about a stretch of a file (its silences, its shots), worked out once per version of the file. */
	private async finding(file: IMediaFile, what: string, work: () => Promise<string | undefined>): Promise<string | undefined> {
		const key = mediaCacheKey(file.path, file.mtime, file.size, what);
		const kept = await this.cacheGet(key);
		if (kept?.text !== undefined) {
			return kept.text;
		}
		const text = await work();
		if (text !== undefined) {
			this.cachePut(key, [], { text });
		}
		return text;
	}

	//#endregion

	private async inspect(raw: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const args = parseMediaInspectArgs(raw);
		if ('error' in args) {
			return { error: args.error };
		}
		if (isWindows) {
			return { error: 'media_inspect runs on macOS and Linux in this version of Volt. On Windows, use ffprobe and ffmpeg (or pdftoppm) in the terminal.' };
		}
		const cwd = call?.cwd ?? this.workspace.getWorkspace().folders[0]?.uri.fsPath;
		const value = /^file:\/\//i.test(args.path) ? URI.parse(args.path).fsPath : args.path;
		if (!isAbsolutePath(value) && !cwd) {
			return { error: `${value} is relative and no folder is open; pass an absolute path.` };
		}
		const uri = isAbsolutePath(value) ? URI.file(value) : URI.joinPath(URI.file(cwd!), value);
		const path = uri.fsPath;
		const kind = mediaKindOf(path);
		const sound = !kind && isAudioMediaPath(path);
		if (!kind && !sound) {
			return { error: `media_inspect reads videos (mp4, mov, webm, m4v, mkv, avi, gif), PDFs, images and (with \`audio\`) sound files; ${basename(uri)} is none of those.` };
		}
		let file: IMediaFile;
		try {
			const stat = await this.fileService.stat(uri);
			if (stat.isDirectory) {
				return { error: `${path} is a folder.` };
			}
			file = { path, mtime: stat.mtime, size: stat.size };
		} catch {
			return { error: `No such file: ${path}` };
		}
		// Asked before of this very file: the answer is kept, nothing is extracted again.
		const key = mediaCacheKey(path, file.mtime, file.size, normalizeMediaArgs(args));
		const kept = await this.cacheGet(key);
		if (kept?.text) {
			const image = kept.image ? await this.dataUrl(kept.image) : undefined;
			if (!kept.image || image) {
				return { text: [kept.text, '(cached: this was asked before, nothing was extracted again.)', this.noteSeen(call, path, kept.seen, kept.duration)].filter(Boolean).join('\n'), ...(image ? { image } : {}) };
			}
		}
		const run = (script: string, timeoutMs: number) => this.run(script, timeoutMs, call, cwd);
		const made = sound ? await this.inspectSound(file, args, run)
			: kind === 'video' ? await this.inspectVideo(file, args, run)
				: kind === 'pdf' ? await this.inspectPdf(path, args, file.size, run)
					: await this.inspectImage(path, args, file.size, run);
		const text = made.result.text;
		if (made.result.error || !text) {
			return made.result;
		}
		this.cachePut(key, made.files ?? [], { text, ...(made.image ? { image: made.image } : {}), ...(made.seen ? { seen: made.seen } : {}), ...(made.duration !== undefined ? { duration: made.duration } : {}) });
		const image = made.image ? await this.dataUrl(made.image) : undefined;
		return { text: [text, this.noteSeen(call, path, made.seen, made.duration)].filter(Boolean).join('\n'), ...(image ? { image } : {}) };
	}

	//#region Kinds

	/** The stretch `from`..`to` asks for, inside a file `duration` long. */
	private stretch(args: IMediaInspectArgs, duration: number): { readonly from: number; readonly to: number } {
		const from = Math.min(Math.max(0, (args.at ? undefined : parseMediaTimestamp(args.from)) ?? 0), duration);
		const to = Math.min(Math.max(from, (args.at ? undefined : parseMediaTimestamp(args.to)) ?? duration), duration);
		return { from, to: to > from ? to : duration };
	}

	/** Where the sound of a stretch is silent and how loud it is, as text. */
	private soundOf(file: IMediaFile, from: number, to: number, run: (script: string, timeoutMs: number) => Promise<IVoltExecResult>): Promise<string | undefined> {
		const duration = to - from;
		return this.finding(file, `sound;from=${from.toFixed(3)};to=${to.toFixed(3)}`, async () => {
			const segments = loudnessSegments(duration);
			const ran = await run(audioAnalysisScript({ path: file.path, from, duration, segments }), ANALYSIS_TIMEOUT_MS);
			const analysis = this.failure(ran, 'ffmpeg') ? undefined : parseAudioAnalysis(ran.stdout, from, duration, segments);
			return analysis ? describeAudioAnalysis(analysis, from, duration) : undefined;
		});
	}

	private async inspectSound(file: IMediaFile, args: IMediaInspectArgs, run: (script: string, timeoutMs: number) => Promise<IVoltExecResult>): Promise<IInspected> {
		const probe = await run(ffprobeScript(file.path), PROBE_TIMEOUT_MS);
		const failed = this.failure(probe, 'ffprobe');
		if (failed) {
			return { result: failed };
		}
		const facts = parseFfprobeAudio(probe.stdout);
		if (!facts?.hasAudio || !(facts.duration > 0)) {
			return { result: { error: `${file.path} has no sound ffprobe can read.` } };
		}
		const { from, to } = this.stretch(args, facts.duration);
		const sound = await this.soundOf(file, from, to, run);
		if (!sound) {
			return { result: { error: `${file.path}: sound, ${formatMediaTimestamp(facts.duration)} long. ffmpeg could not measure it.` } };
		}
		return {
			result: { text: [`${file.path}: sound, ${formatMediaTimestamp(facts.duration)} long (${Math.round(facts.duration * 100) / 100} s), ${formatMediaSize(file.size)}. Nothing of it is sent to you; this is what was measured.`, sound].join('\n') },
			seen: { from, to, frames: 0, audio: true }, duration: facts.duration,
		};
	}

	private async inspectVideo(file: IMediaFile, args: IMediaInspectArgs, run: (script: string, timeoutMs: number) => Promise<IVoltExecResult>): Promise<IInspected> {
		const path = file.path;
		const probe = await run(ffprobeScript(path), PROBE_TIMEOUT_MS);
		const failed = this.failure(probe, 'ffprobe');
		if (failed) {
			return { result: failed };
		}
		const facts = parseFfprobe(probe.stdout);
		if (!facts) {
			return { result: { error: `${path} has no video stream ffprobe can read.${probe.stderr.trim() ? ` ffprobe said: ${tail(probe.stderr)}` : ''}` } };
		}
		const { from, to } = this.stretch(args, facts.duration);
		const extra: string[] = [];
		// The shots first: without `at`, the frames shown are the first of each.
		let starts: number[] | undefined;
		if (args.scenes && to > from) {
			const found = await this.finding(file, `scenes;from=${from.toFixed(3)};to=${to.toFixed(3)}`, async () => {
				const ran = await run(sceneCutsScript({ path, from, duration: to - from }), ANALYSIS_TIMEOUT_MS);
				const cuts = this.failure(ran, 'ffmpeg') ? undefined : parseSceneCuts(ran.stdout, from);
				return cuts ? JSON.stringify(cuts) : undefined;
			});
			if (found) {
				const cuts = JSON.parse(found) as { cuts: number[]; more: boolean };
				extra.push(describeSceneCuts(cuts, from, to));
				starts = shotStarts(cuts.cuts, from, args.count);
			} else {
				extra.push('ffmpeg could not look for shot changes in this file.');
			}
		}
		if (args.audio) {
			extra.push(!facts.audio ? 'The file has no audio stream.' : to > from ? await this.soundOf(file, from, to, run) ?? 'ffmpeg could not measure the sound.' : 'The file does not say how long it is, so its sound was not measured.');
		}
		const last = Math.max(0, facts.duration - 0.05);
		const plan = starts && !args.at ? { times: starts.map(time => Math.round(Math.min(time, last) * 1000) / 1000), notes: [`The frames are the first of each shot${starts.length < 2 ? ' (one shot)' : ''}.`] } : planVideoFrames(args, facts.duration);
		if ('error' in plan) {
			return { result: { error: `${plan.error} The video: ${describeVideoFacts(facts)}.` } };
		}
		const id = generateUuid().slice(0, 8);
		const made = await run(videoFramesScript({ id, path, times: plan.times, width: args.width }), FRAMES_TIMEOUT_MS);
		const broken = this.failure(made, 'ffmpeg');
		if (broken) {
			return { result: broken };
		}
		const output = parseMediaScriptOutput(made.stdout);
		const frames = plan.times.map((time, index) => ({ label: formatMediaTimestamp(time), file: output.files.find(file => file.endsWith(`/${frameFileName(index, time)}`)) }));
		const got = frames.filter(frame => frame.file);
		const lines = [`${path}: video, ${describeVideoFacts(facts)}.`];
		if (!got.length) {
			return { result: { error: `${lines[0]} ffmpeg could not grab a frame from it.${made.stderr.trim() ? ` It said: ${tail(made.stderr)}` : ''}` } };
		}
		const shown = await this.result(lines, frames, 'frame', 'time', output.files, [...plan.notes, ...extra], args.width);
		// What this look covered: the stretch asked for, or from the first to the last time picked.
		const looked = args.at || (starts && !args.at) ? { from: Math.min(...plan.times), to: Math.max(...plan.times) } : { from, to };
		return { ...shown, seen: { ...(args.scenes && starts ? { from, to } : looked), frames: got.length, ...(args.audio ? { audio: true } : {}), ...(args.scenes ? { scenes: true } : {}) }, duration: facts.duration };
	}

	private async inspectPdf(path: string, args: IMediaInspectArgs, size: number | undefined, run: (script: string, timeoutMs: number) => Promise<IVoltExecResult>): Promise<IInspected> {
		const info = await run(pdfInfoScript(path), PROBE_TIMEOUT_MS);
		const failed = this.failure(info, 'pdfinfo');
		if (failed) {
			return { result: failed };
		}
		const facts = parsePdfInfo(info.stdout);
		if (!facts) {
			// Without poppler a Mac asks Spotlight for the page count, which has none for a file it has not indexed.
			const viaSpotlight = /^Pages:/m.test(info.stdout) && !/^PDF version:/m.test(info.stdout);
			return { result: { error: viaSpotlight ? `Could not count the pages of ${path}. ${missingBinaryMessage('pdfinfo')}` : `Could not read ${path} as a PDF.${info.combined.trim() ? ` pdfinfo said: ${tail(info.combined)}` : ''}` } };
		}
		const plan = planPdfPages(args, facts.pages);
		if ('error' in plan) {
			return { result: { error: `${plan.error} The PDF: ${describePdfFacts(facts, size)}.` } };
		}
		const id = generateUuid().slice(0, 8);
		const made = await run(pdfPagesScript({ id, path, pages: plan.pages, width: args.width, aspect: facts.aspect }), FRAMES_TIMEOUT_MS);
		const output = parseMediaScriptOutput(made.stdout);
		const notes = [...plan.notes];
		let pages = plan.pages.map(page => ({ label: `p${page}`, file: output.files.find(file => file.endsWith(`/${pageFileName(page)}`)) }));
		const lines = [`${path}: PDF, ${describePdfFacts(facts, size)}.`];
		if (output.missing === 'pdftoppm') {
			// Quick Look drew the first page; poppler draws any.
			const first = output.files.find(file => file.endsWith(`/${pageFileName(1)}`));
			if (!first) {
				return { result: { error: `${lines[0]} ${missingBinaryMessage('pdftoppm')}` } };
			}
			pages = [{ label: 'p1', file: first }];
			notes.push(`Only page 1 is shown: ${missingBinaryMessage('pdftoppm')}`);
		} else if (!pages.some(page => page.file)) {
			return { result: { error: `${lines[0]} pdftoppm could not draw its pages.${made.combined.trim() ? ` It said: ${tail(made.combined)}` : ''}` } };
		}
		return this.result(lines, pages, 'page', 'page number', output.files, notes, args.width);
	}

	private async inspectImage(path: string, args: IMediaInspectArgs, size: number | undefined, run: (script: string, timeoutMs: number) => Promise<IVoltExecResult>): Promise<IInspected> {
		const id = generateUuid().slice(0, 8);
		const [probe, made] = await Promise.all([run(ffprobeScript(path), PROBE_TIMEOUT_MS), run(imageScript({ id, path, width: args.width }), PROBE_TIMEOUT_MS)]);
		const broken = this.failure(made, 'ffmpeg');
		if (broken) {
			return { result: broken };
		}
		const output = parseMediaScriptOutput(made.stdout);
		const facts = probe.exitCode === 0 ? parseFfprobe(probe.stdout) : undefined;
		const width = facts?.width || Number(output.facts.get('Width')) || undefined;
		const height = facts?.height || Number(output.facts.get('Height')) || undefined;
		const described = [
			width && height ? `${width}x${height}` : undefined,
			facts?.codec,
			facts?.pixelFormat,
			size !== undefined ? formatMediaSize(size) : undefined,
		].filter(Boolean).join(', ');
		const file = output.files[0];
		if (!file) {
			return { result: { error: `${path}: image${described ? `, ${described}` : ''}. It could not be decoded.${made.stderr.trim() ? ` ${tail(made.stderr)}` : ''}` } };
		}
		return {
			result: { text: [`${path}: image${described ? `, ${described}` : ''}.`, `The picture is the image scaled to at most ${args.width} px wide, saved as ${file}.`, 'For exact colours, block bounds and text bands of a design image, use image_inspect.'].join('\n') },
			image: file, files: [file],
		};
	}

	//#endregion

	/** The facts, the list of saved pictures, and the contact sheet (or the one picture) for the model to see. */
	private async result(lines: string[], items: readonly { readonly label: string; readonly file: string | undefined }[], noun: 'frame' | 'page', labelled: string, files: readonly string[], notes: string[], width: number): Promise<IInspected> {
		const got = items.filter(item => item.file);
		const sheet = files.find(file => file.endsWith(`/${MEDIA_SHEET_NAME}`));
		let shown = sheet ?? got[0]?.file;
		if (sheet && got[0]?.file && !(await this.sendable(sheet))) {
			shown = got[0].file;
			notes.push(`The contact sheet is too large to send; the picture is the first ${noun} only.`);
		} else if (!sheet && got.length > 1) {
			notes.push(`No contact sheet could be made (it needs ffmpeg); the picture is the first ${noun} only. Read the other files to see them.`);
		}
		if (sheet && shown === sheet) {
			lines.push(got.length === 1
				? `The picture is that ${noun}, labelled with its ${labelled}.`
				: `The picture is a contact sheet of ${got.length} ${noun}s in this order, left to right then top to bottom, each labelled with its ${labelled}:`);
		} else {
			lines.push(`Saved ${got.length} ${noun}${got.length === 1 ? '' : 's'}:`);
		}
		items.forEach((item, index) => lines.push(`${index + 1}. ${item.label}  ${item.file ?? `(no ${noun} could be read here)`}`));
		if (sheet) {
			lines.push(`Contact sheet: ${sheet}`);
		}
		lines.push(...notes);
		lines.push(`Each file is one ${noun} at up to ${width} px: read a file to see it larger, or call again with \`at\`, \`from\`/\`to\` or a bigger \`width\` to look closer.`);
		return { result: { text: lines.join('\n') }, ...(shown ? { image: shown } : {}), files: [...files] };
	}

	/** Whether a picture is small enough to send to the model. */
	private async sendable(path: string): Promise<boolean> {
		try {
			return (await this.fileService.stat(URI.file(path))).size <= MAX_SHEET_BYTES;
		} catch {
			return false;
		}
	}

	/** A picture file as a data URL; undefined when it is missing or too large to send. */
	private async dataUrl(path: string): Promise<string | undefined> {
		try {
			const file = await this.fileService.readFile(URI.file(path), { limits: { size: MAX_SHEET_BYTES } });
			return `data:image/jpeg;base64,${encodeBase64(file.value)}`;
		} catch (err) {
			this.logService.warn(`[volt media] could not read ${path}`, err);
			return undefined;
		}
	}

	/** Why a script did not do its work, as a tool error; undefined when it ran. */
	private failure(result: IVoltExecResult, binary: string): IVoltHostToolResult | undefined {
		if (result.refused) {
			return { error: `Volt could not run ${binary}: ${result.refused.reason}` };
		}
		const missing = parseMediaScriptOutput(result.stdout).missing;
		if (missing && result.exitCode === 127) {
			return { error: missingBinaryMessage(missing) };
		}
		if (result.timedOut) {
			return { error: `${binary} took too long and was stopped. Ask for fewer frames, a smaller \`width\`, or a shorter \`from\`..\`to\` part.` };
		}
		if (result.exitCode !== 0) {
			return { error: `${binary} failed (exit ${result.exitCode ?? 'none'}): ${tail(result.stderr || result.combined) || 'no output'}` };
		}
		return undefined;
	}

	/** Runs a script as the chat's shell does: in the chat's sandbox when it has one. */
	private run(script: string, timeoutMs: number, call: IVoltHostToolCall | undefined, cwd: string | undefined, job?: { readonly id?: string; readonly background?: boolean }): Promise<IVoltExecResult> {
		let chatId: string | undefined;
		let recorded: ReturnType<IAgentRuntimeService['chatExec']> | undefined;
		try {
			chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
			recorded = chatId ? this.runtime.chatExec(chatId, 'agent-shell') : undefined;
		} catch (err) {
			// A sandboxed tool call names its sandbox itself (below). Without one this is the video tab beside a chat the runtime does not know yet: it runs as Volt's own work.
			if (isSandboxed(call?.sandbox)) {
				throw err;
			}
			chatId = undefined;
		}
		const exec = isSandboxed(call?.sandbox)
			? chatExec(chatId, call.sandbox, recorded?.sandbox?.workspaceRoots ?? (cwd ? [cwd] : []), 'agent-shell')
			: recorded ?? chatExec(undefined, undefined, [], 'agent-shell');
		return this.stdio.exec({ id: job?.id ?? `media-${generateUuid().slice(0, 8)}`, command: shCommand(script), cwd, timeoutMs, inlineChars: OUTPUT_CHARS, ...(job?.background ? { background: true, backgroundWaitMs: 300 } : {}), ...exec });
	}
}

registerSingleton(IAgentMediaInspectService, AgentMediaInspectService, InstantiationType.Delayed);

/** Serves media_inspect from the start, before any chat asks for it. */
class AgentMediaInspectContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentMediaInspect';
	constructor(@IAgentMediaInspectService _service: IAgentMediaInspectService) { }
}

registerWorkbenchContribution2(AgentMediaInspectContribution.ID, AgentMediaInspectContribution, WorkbenchPhase.AfterRestored);
