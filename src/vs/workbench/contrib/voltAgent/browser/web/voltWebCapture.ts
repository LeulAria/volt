/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Window capture for Volt in a browser: the tab captures itself (or what the user picks) with the
// browser's own sharing prompt (`getDisplayMedia`). The tools, the commands and the recorder are
// the desktop's (browser/capture/windowCapture.ts); recordings are saved on the computer, in the
// folder the desktop app uses.

import { mainWindow } from '../../../../../base/browser/window.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { fitSize, IVoltCaptureImage, IVoltCaptureSource } from '../../../../../platform/voltCapture/common/voltCapture.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { IVoltRecordingStatusService } from '../capture/recordingStatus.js';
import { AbstractVoltWindowCaptureService, IFinishedRecording, IVoltRecordingOptions, IVoltWindowCaptureService } from '../capture/windowCapture.js';

/** This tab. */
export const WEB_TAB_SOURCE_ID = 'tab';
/** Whatever the user picks in the browser's sharing prompt (another tab, a window, a screen). */
export const WEB_PICK_SOURCE_ID = 'pick';

/** How long a request to share waits for the user's click. */
const ASK_TIMEOUT_MS = 120_000;

/** `getDisplayMedia` options newer than the DOM typings. */
interface IDisplayMediaOptions extends DisplayMediaStreamOptions {
	preferCurrentTab?: boolean;
	selfBrowserSurface?: 'include' | 'exclude';
	surfaceSwitching?: 'include' | 'exclude';
	monitorTypeSurfaces?: 'include' | 'exclude';
}

/** The sources a browser tab offers: itself, and the browser's own picker. */
export function webCaptureSources(title: string): IVoltCaptureSource[] {
	return [
		{ id: WEB_TAB_SOURCE_ID, name: title.trim() || 'Volt', kind: 'window', own: true },
		{ id: WEB_PICK_SOURCE_ID, name: 'Another tab, window or screen (the user picks it in the browser\'s prompt)', kind: 'screen', own: false },
	];
}

/** As the desktop resolves a source: nothing is this tab, else an id or text in the name. */
export function resolveWebCaptureSource(sources: readonly IVoltCaptureSource[], query: string | undefined): IVoltCaptureSource {
	const value = query?.trim();
	if (!value) {
		return sources[0];
	}
	const lower = value.toLowerCase();
	const found = sources.find(source => source.id === value) ?? sources.find(source => source.name.toLowerCase().includes(lower));
	if (found) {
		return found;
	}
	throw new Error(`No window title contains "${value}". Volt runs in a browser tab here: it captures this tab (omit \`window\`), or what the user picks in the browser's prompt (window: "${WEB_PICK_SOURCE_ID}").`);
}

/** What `getDisplayMedia` is asked for: this tab offered first for the tab itself, the picker otherwise. */
export function displayMediaOptions(source: IVoltCaptureSource): IDisplayMediaOptions {
	return source.own
		? { audio: false, video: { frameRate: 30 }, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude' }
		: { audio: false, video: { frameRate: 30 }, selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'include' };
}

/** The browser refused because no click led to the request: asking again from a button works. */
export function needsUserGesture(error: unknown, activeGesture: boolean | undefined): boolean {
	const name = (error as { name?: string } | undefined)?.name;
	return name === 'InvalidStateError' || name === 'InvalidAccessError' || (name === 'NotAllowedError' && activeGesture === false);
}

function captureError(what: string, error: unknown): Error {
	const name = (error as { name?: string } | undefined)?.name;
	if (name === 'NotAllowedError') {
		return new Error(`${what}: the user did not allow the browser to share the screen.`);
	}
	return new Error(`${what}: ${error instanceof Error ? error.message : String(error)}`);
}

export class WebWindowCaptureService extends AbstractVoltWindowCaptureService {

	readonly revealLabel = localize('volt.web.capture.open', "Open Recording");

	constructor(
		@IFileService fileService: IFileService,
		@IVoltRecordingStatusService status: IVoltRecordingStatusService,
		@ILogService logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IPathService private readonly pathService: IPathService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super(fileService, status, logService);
	}

	async listSources(): Promise<IVoltCaptureSource[]> {
		return webCaptureSources(mainWindow.document.title);
	}

	async resolveSource(query: string | undefined): Promise<IVoltCaptureSource> {
		return resolveWebCaptureSource(await this.listSources(), query);
	}

	sourcesNote(): string | undefined {
		return 'Volt runs in a browser tab here. The browser asks the user before each capture; other apps are captured only when the user picks them in that prompt.';
	}

	async reveal(recording: IFinishedRecording): Promise<void> {
		const home = await this.pathService.userHome();
		await this.openerService.open(home.with({ path: URI.file(recording.path).path }));
	}

	/** `~/Movies/Volt Recordings` on a Mac, `~/Videos/Volt Recordings` elsewhere: where the desktop app saves them. */
	protected async folder(): Promise<URI> {
		const [home, environment] = await Promise.all([this.pathService.userHome(), this.remoteAgentService.getEnvironment().catch(() => null)]);
		return joinPath(home, environment?.os === OperatingSystem.Macintosh ? 'Movies' : 'Videos', 'Volt Recordings');
	}

	protected openStream(source: IVoltCaptureSource, options: IVoltRecordingOptions): Promise<MediaStream> {
		return this.share(source, `Could not start recording ${source.name}`, options.by === 'agent'
			? localize('volt.web.capture.askRecord', "An agent wants to record {0}.", source.own ? localize('volt.web.capture.thisTab', "this tab") : localize('volt.web.capture.aWindow', "a window you pick"))
			: localize('volt.web.capture.askRecordUser', "Your browser needs a click to start recording."));
	}

	async capture(source: IVoltCaptureSource, maxSide: number): Promise<IVoltCaptureImage> {
		const stream = await this.share(source, `Could not capture ${source.name}`, localize('volt.web.capture.askShot', "An agent wants a screenshot of {0}.", source.own ? localize('volt.web.capture.thisTab', "this tab") : localize('volt.web.capture.aWindow', "a window you pick")));
		try {
			const doc = mainWindow.document;
			const video = doc.createElement('video');
			video.muted = true;
			video.playsInline = true;
			video.srcObject = stream;
			await video.play();
			// A frame after the browser's sharing prompt is gone from the picture.
			await new Promise<void>(resolve => mainWindow.setTimeout(resolve, 250));
			const width = video.videoWidth, height = video.videoHeight;
			if (!width || !height) {
				throw new Error('the browser gave no picture');
			}
			const size = fitSize(width, height, maxSide);
			const canvas = doc.createElement('canvas');
			canvas.width = size.width;
			canvas.height = size.height;
			canvas.getContext('2d')!.drawImage(video, 0, 0, size.width, size.height);
			video.srcObject = null;
			const dataUrl = canvas.toDataURL('image/png');
			return { pngBase64: dataUrl.slice(dataUrl.indexOf(',') + 1), width: size.width, height: size.height, source, method: 'getDisplayMedia' };
		} catch (err) {
			throw captureError(`Could not capture ${source.name}`, err);
		} finally {
			stream.getTracks().forEach(track => track.stop());
		}
	}

	/**
	 * Asks the browser to share `source`. A browser only shows its sharing prompt after a click, and
	 * an agent's tool call is not one: then a notification asks first, and its button is the click.
	 */
	private async share(source: IVoltCaptureSource, what: string, why: string): Promise<MediaStream> {
		const devices = mainWindow.navigator.mediaDevices as MediaDevices | undefined;
		if (typeof devices?.getDisplayMedia !== 'function') {
			throw new Error(`${what}: this browser cannot share its screen (phones and tablets cannot; on a page not served over HTTPS or localhost no browser can).`);
		}
		const ask = () => devices.getDisplayMedia(displayMediaOptions(source));
		const active = (mainWindow.navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive;
		if (active !== false) {
			try {
				return await ask();
			} catch (err) {
				if (!needsUserGesture(err, active)) {
					throw captureError(what, err);
				}
			}
		}
		return new Promise<MediaStream>((resolve, reject) => {
			let settled = false;
			const settle = (run: () => void) => {
				if (!settled) {
					settled = true;
					mainWindow.clearTimeout(timer);
					handle.close();
					run();
				}
			};
			const handle = this.notificationService.prompt(Severity.Info, why, [{
				label: localize('volt.web.capture.allow', "Share"),
				run: () => void ask().then(stream => settle(() => resolve(stream)), err => settle(() => reject(captureError(what, err)))),
			}], { sticky: true, onCancel: () => settle(() => reject(new Error(`${what}: the user dismissed the request.`))) });
			const timer = mainWindow.setTimeout(() => settle(() => reject(new Error(`${what}: nobody answered the request in this browser tab.`))), ASK_TIMEOUT_MS);
		});
	}
}

registerSingleton(IVoltWindowCaptureService, WebWindowCaptureService, InstantiationType.Delayed);
