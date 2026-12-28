/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Window screenshots and recordings, for the desktop app and for Volt in a browser: the window_*
// host tools, the commands, and the recorder that saves a WebM. Where the pictures come from is
// the service each one registers (the desktop's desktopCapturer, the browser's getDisplayMedia).

import { getActiveWindow } from '../../../../../base/browser/dom.js';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltCaptureImage, IVoltCaptureSource } from '../../../../../platform/voltCapture/common/voltCapture.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { scaleScreenshot } from '../../../../services/voltRuntime/browser/host/imageCodec.js';
import { FINISHED_RECORDING_COMMAND_ID, IProofRecording } from '../../../../services/voltRuntime/common/audit/proofClip.js';
import { CAPTURE_TOOLS, VoltCaptureToolName } from '../../../../services/voltRuntime/common/deviceTools.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IVoltRecording, IVoltRecordingStatusService } from './recordingStatus.js';

export const IVoltWindowCaptureService = createDecorator<IVoltWindowCaptureService>('voltWindowCaptureService');

export const CAPTURE_WINDOW_COMMAND_ID = 'volt.capture.window';
export const RECORD_WINDOW_COMMAND_ID = 'volt.capture.recordWindow';
export const STOP_RECORDING_COMMAND_ID = 'volt.capture.stopRecording';

export interface IFinishedRecording {
	readonly id: string;
	readonly path: string;
	readonly label: string;
	readonly durationMs: number;
	readonly bytes: number;
}

export interface IVoltRecordingOptions {
	readonly maxSeconds: number;
	readonly by: 'agent' | 'user';
	readonly sessionId?: string;
}

export interface IVoltWindowCaptureService {
	readonly _serviceBrand: undefined;
	listSources(): Promise<IVoltCaptureSource[]>;
	/** A window by source id or by text in its title; undefined is this Volt window. */
	resolveSource(query: string | undefined): Promise<IVoltCaptureSource>;
	/** A PNG of the source, its longest side at most `maxSide` pixels. */
	capture(source: IVoltCaptureSource, maxSide: number): Promise<IVoltCaptureImage>;
	startRecording(source: IVoltCaptureSource, options: IVoltRecordingOptions): Promise<IVoltRecording>;
	stopRecording(id: string): Promise<IFinishedRecording>;
	/** Resolves once the recording ends (stopped from anywhere, or at its time limit) and is saved. */
	whenFinished(id: string): Promise<IFinishedRecording>;
	latestRecording(sessionId?: string): string | undefined;
	/** A line for window_list about what is missing from the list and how to get it, if anything. */
	sourcesNote(sources: readonly IVoltCaptureSource[]): string | undefined;
	/** The button that shows a saved recording ("Reveal in Finder", "Open Recording"). */
	readonly revealLabel: string;
	reveal(recording: IFinishedRecording): Promise<void>;
}

export const MAX_RECORD_SECONDS = 600;
const RECORDER_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

interface IActiveRecording {
	readonly recording: IVoltRecording;
	readonly finished: Promise<IFinishedRecording>;
	readonly sessionId?: string;
}

export function recordingSlug(value: string): string {
	return value.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'window';
}

export function recordingStamp(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`;
}

/** The file a recording of `label` started at `startedAt` is saved as, in `folder`. */
export function recordingFile(folder: URI, startedAt: number, label: string): URI {
	return joinPath(folder, `${recordingStamp(new Date(startedAt))} ${recordingSlug(label)}.webm`);
}

/**
 * Records a source's video stream into a WebM file. Subclasses say where the stream comes from and
 * where recordings are kept.
 */
export abstract class AbstractVoltWindowCaptureService extends Disposable implements IVoltWindowCaptureService {

	declare readonly _serviceBrand: undefined;

	private readonly active = new Map<string, IActiveRecording>();
	private readonly finished = new Map<string, IFinishedRecording>();
	private readonly latest = new Map<string, string>();
	private readonly _onDidFinish = this._register(new Emitter<IFinishedRecording>());
	readonly onDidFinish = this._onDidFinish.event;

	constructor(
		protected readonly fileService: IFileService,
		protected readonly status: IVoltRecordingStatusService,
		protected readonly logService: ILogService,
	) {
		super();
		this._register({ dispose: () => this.active.forEach(entry => void entry.recording.stop()) });
	}

	abstract listSources(): Promise<IVoltCaptureSource[]>;
	abstract resolveSource(query: string | undefined): Promise<IVoltCaptureSource>;
	abstract capture(source: IVoltCaptureSource, maxSide: number): Promise<IVoltCaptureImage>;
	abstract sourcesNote(sources: readonly IVoltCaptureSource[]): string | undefined;
	abstract readonly revealLabel: string;
	abstract reveal(recording: IFinishedRecording): Promise<void>;

	/** The video of `source`; rejects with what the user can do about it. */
	protected abstract openStream(source: IVoltCaptureSource, options: IVoltRecordingOptions): Promise<MediaStream>;
	/** Where recordings are saved. */
	protected abstract folder(): URI | Promise<URI>;

	async startRecording(source: IVoltCaptureSource, options: IVoltRecordingOptions): Promise<IVoltRecording> {
		const stream = await this.openStream(source, options);
		const mimeType = RECORDER_TYPES.find(type => MediaRecorder.isTypeSupported(type)) ?? '';
		const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
		const chunks: Blob[] = [];
		recorder.ondataavailable = event => {
			if (event.data.size) {
				chunks.push(event.data);
			}
		};
		const id = generateUuid().slice(0, 8);
		const startedAt = Date.now();
		const seconds = Math.max(1, Math.min(MAX_RECORD_SECONDS, options.maxSeconds));
		const win = getActiveWindow();
		const stopped = new Promise<void>(resolve => recorder.onstop = () => resolve());
		// The window or screen went away (closed, display unplugged, sharing stopped): finish what was recorded.
		stream.getVideoTracks()[0]?.addEventListener('ended', () => void recording.stop());
		const finished = stopped.then(async (): Promise<IFinishedRecording> => {
			win.clearTimeout(stopTimer);
			stream.getTracks().forEach(track => track.stop());
			registration.dispose();
			this.active.delete(id);
			const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
			const target = recordingFile(await this.folder(), startedAt, source.name);
			await this.fileService.writeFile(target, VSBuffer.wrap(new Uint8Array(await blob.arrayBuffer())));
			const done: IFinishedRecording = { id, path: target.fsPath, label: source.name, durationMs: Date.now() - startedAt, bytes: blob.size };
			this.finished.set(id, done);
			this._onDidFinish.fire(done);
			this.logService.info(`[volt-capture] saved recording ${done.path} (${Math.round(done.durationMs / 1000)}s)`);
			return done;
		});
		const recording: IVoltRecording = {
			id,
			label: source.name,
			startedAt,
			by: options.by,
			sessionId: options.sessionId,
			ownWindow: source.own,
			stop: async () => {
				if (recorder.state !== 'inactive') {
					recorder.stop();
				}
				await finished.catch(() => undefined);
			},
		};
		recorder.start(1000);
		// Read by `finished` once the recorder stops, which is always after these lines ran.
		const registration: IDisposable = this.status.add(recording);
		const stopTimer = win.setTimeout(() => void recording.stop(), seconds * 1000);
		this.active.set(id, { recording, finished, sessionId: options.sessionId });
		if (options.sessionId) {
			this.latest.set(options.sessionId, id);
		}
		this.latest.set('', id);
		return recording;
	}

	async stopRecording(id: string): Promise<IFinishedRecording> {
		const done = this.finished.get(id);
		if (done) {
			return done;
		}
		const active = this.active.get(id);
		if (!active) {
			throw new Error(`No recording with id ${id}.`);
		}
		await active.recording.stop();
		return active.finished;
	}

	whenFinished(id: string): Promise<IFinishedRecording> {
		const done = this.finished.get(id);
		if (done) {
			return Promise.resolve(done);
		}
		const active = this.active.get(id);
		return active ? active.finished : Promise.reject(new Error(`No recording with id ${id}.`));
	}

	latestRecording(sessionId?: string): string | undefined {
		return this.latest.get(sessionId ?? '') ?? this.latest.get('');
	}
}

function sizeText(bytes: number): string {
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Runs one window_* host tool against the window's capture service. */
export async function invokeWindowCaptureTool(windows: IVoltWindowCaptureService, name: VoltCaptureToolName, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
	const window = typeof args.window === 'string' ? args.window : undefined;
	switch (name) {
		case 'window_list': {
			const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
			const sources = (await windows.listSources()).filter(source => !filter || source.name.toLowerCase().includes(filter));
			const lines = ['### Windows and screens', ...sources.map(source => `- ${source.name} (id: ${source.id})${source.kind === 'screen' ? ' · screen' : ''}${source.own ? ' · Volt' : ''}`)];
			const note = windows.sourcesNote(sources);
			if (note) {
				lines.push(`- Note: ${note}`);
			}
			return { text: lines.join('\n') };
		}
		case 'window_capture': {
			const source = await windows.resolveSource(window);
			const maxSide = Math.max(256, Math.min(2560, typeof args.max_side === 'number' ? args.max_side : 1280));
			const image = await windows.capture(source, maxSide);
			const shot = await scaleScreenshot(`data:image/png;base64,${image.pngBase64}`, { maxSide, format: 'jpeg', quality: 0.85 });
			return { text: `### Captured ${image.source.name}\n- ${shot.width}×${shot.height} (${image.method})`, image: shot.dataUrl };
		}
		case 'window_record_start': {
			const source = await windows.resolveSource(window);
			const maxSeconds = typeof args.max_seconds === 'number' ? args.max_seconds : 60;
			const recording = await windows.startRecording(source, { maxSeconds, by: 'agent', sessionId: call?.sessionId });
			return { text: `### Recording ${source.name}\n- recording_id: ${recording.id}\n- Stops by itself after ${Math.min(MAX_RECORD_SECONDS, Math.max(1, maxSeconds))}s; call window_record_stop when done.` };
		}
		case 'window_record_stop': {
			const id = (typeof args.recording_id === 'string' && args.recording_id) || windows.latestRecording(call?.sessionId);
			if (!id) {
				return { error: 'No recording to stop. Start one with window_record_start.' };
			}
			const done = await windows.stopRecording(id);
			return { text: `### Saved recording of ${done.label}\n- Path: ${done.path}\n- Length: ${(done.durationMs / 1000).toFixed(1)}s, ${sizeText(done.bytes)} (WebM)\n- recording_id: ${done.id} (attach_proof takes this id or the path and shows the clip on your reply)` };
		}
	}
}

/** Serves the window_* host tools. */
class VoltWindowCaptureContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltWindowCapture';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IVoltWindowCaptureService windows: IVoltWindowCaptureService,
	) {
		super();
		this._register(hostTools.registerToolProvider({
			tools: CAPTURE_TOOLS,
			invoke: (name, args, call) => invokeWindowCaptureTool(windows, name as VoltCaptureToolName, args, call).catch(err => ({ error: err instanceof Error ? err.message : String(err) })),
		}));
	}
}

registerWorkbenchContribution2(VoltWindowCaptureContribution.ID, VoltWindowCaptureContribution, WorkbenchPhase.AfterRestored);

// attach_proof (browser/proof/agentProofService.ts) asks for a finished recording by id, or the chat's latest.
CommandsRegistry.registerCommand(FINISHED_RECORDING_COMMAND_ID, async (accessor: ServicesAccessor, recordingId?: string, sessionId?: string): Promise<IProofRecording | undefined> => {
	const windows = accessor.get(IVoltWindowCaptureService);
	const id = recordingId || windows.latestRecording(sessionId);
	if (!id) {
		return undefined;
	}
	// A recording still running is stopped: the agent asked for its clip.
	const done = await windows.stopRecording(id).catch(() => undefined);
	return done ? { id: done.id, path: done.path, durationMs: done.durationMs, bytes: done.bytes } : undefined;
}, 'internal');

interface ISourcePick extends IQuickPickItem {
	readonly source: IVoltCaptureSource;
}

async function pickSource(accessor: ServicesAccessor, placeholder: string): Promise<IVoltCaptureSource | undefined> {
	const windows = accessor.get(IVoltWindowCaptureService);
	const quickInput = accessor.get(IQuickInputService);
	const sources = windows.listSources().then(list => list.map((source): ISourcePick => ({
		label: source.name,
		description: source.kind === 'screen' ? localize('voltCapture.screen', "Screen") : source.own ? 'Volt' : undefined,
		source,
	})));
	const picked = await quickInput.pick(sources, { placeHolder: placeholder, matchOnDescription: true });
	return picked?.source;
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: CAPTURE_WINDOW_COMMAND_ID, visibility: 'internal', title: localize2('voltCapture.captureWindow', "Capture Window Screenshot…"), category: localize2('volt', "Volt"), f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const windows = accessor.get(IVoltWindowCaptureService);
		const notifications = accessor.get(INotificationService);
		const source = await pickSource(accessor, localize('voltCapture.pickCapture', "Window or screen to capture"));
		if (!source) {
			return;
		}
		try {
			const image = await windows.capture(source, 4096);
			const win = getActiveWindow() as Window & typeof globalThis;
			await win.navigator.clipboard.write([new win.ClipboardItem({ 'image/png': new Blob([decodeBase64(image.pngBase64).buffer as Uint8Array<ArrayBuffer>], { type: 'image/png' }) })]);
			notifications.info(localize('voltCapture.copied', "Screenshot of {0} copied to the clipboard ({1}×{2}).", image.source.name, image.width, image.height));
		} catch (err) {
			notifications.error(err instanceof Error ? err.message : String(err));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: RECORD_WINDOW_COMMAND_ID, visibility: 'internal', title: localize2('voltCapture.recordWindow', "Record Window…"), category: localize2('volt', "Volt"), f1: true });
	}
	async run(accessor: ServicesAccessor, sourceId?: string): Promise<void> {
		const windows = accessor.get(IVoltWindowCaptureService);
		const notifications = accessor.get(INotificationService);
		const source = sourceId ? await windows.resolveSource(sourceId).catch(() => undefined) : await pickSource(accessor, localize('voltCapture.pickRecord', "Window or screen to record"));
		if (!source) {
			return;
		}
		try {
			const recording = await windows.startRecording(source, { maxSeconds: MAX_RECORD_SECONDS, by: 'user' });
			const done = await windows.whenFinished(recording.id).then(undefined, () => undefined);
			if (done) {
				notifications.prompt(Severity.Info, localize('voltCapture.saved', "Saved a {0}s recording of {1}.", Math.round(done.durationMs / 1000), done.label), [{
					label: windows.revealLabel,
					run: () => void windows.reveal(done),
				}]);
			}
		} catch (err) {
			notifications.error(err instanceof Error ? err.message : String(err));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: STOP_RECORDING_COMMAND_ID, visibility: 'internal', title: localize2('voltCapture.stopRecording', "Stop Recording"), category: localize2('volt', "Volt"), f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await Promise.all(accessor.get(IVoltRecordingStatusService).recordings.map(recording => recording.stop()));
	}
});
