/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's window capture: every window and screen through Chromium's desktopCapturer. The
// tools, the commands and the recorder are shared with Volt in a browser (browser/capture/windowCapture.ts).

import { mainWindow } from '../../../../base/browser/window.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IVoltCaptureImage, IVoltCaptureService, IVoltCaptureSource } from '../../../../platform/voltCapture/common/voltCapture.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IVoltRecordingStatusService } from '../browser/capture/recordingStatus.js';
import { AbstractVoltWindowCaptureService, IFinishedRecording, IVoltWindowCaptureService } from '../browser/capture/windowCapture.js';

export { CAPTURE_WINDOW_COMMAND_ID, IVoltWindowCaptureService, RECORD_WINDOW_COMMAND_ID, STOP_RECORDING_COMMAND_ID } from '../browser/capture/windowCapture.js';
export type { IFinishedRecording } from '../browser/capture/windowCapture.js';

/** Chromium's desktop capture constraints for `getUserMedia` (not in the DOM typings). */
interface IDesktopVideoConstraints {
	readonly mandatory: {
		readonly chromeMediaSource: 'desktop';
		readonly chromeMediaSourceId: string;
		readonly maxWidth: number;
		readonly maxHeight: number;
		readonly maxFrameRate: number;
	};
}

export class VoltWindowCaptureService extends AbstractVoltWindowCaptureService {

	readonly revealLabel = isMacintosh ? localize('voltCapture.revealMac', "Reveal in Finder") : localize('voltCapture.reveal', "Show in Folder");

	constructor(
		@IVoltCaptureService private readonly captureService: IVoltCaptureService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IFileService fileService: IFileService,
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
		@IVoltRecordingStatusService status: IVoltRecordingStatusService,
		@ILogService logService: ILogService,
	) {
		super(fileService, status, logService);
	}

	listSources(): Promise<IVoltCaptureSource[]> {
		return this.captureService.listSources();
	}

	capture(source: IVoltCaptureSource, maxSide: number): Promise<IVoltCaptureImage> {
		return this.captureService.capture(source.id, maxSide);
	}

	sourcesNote(sources: readonly IVoltCaptureSource[]): string | undefined {
		return isMacintosh && !sources.some(source => !source.own && source.kind === 'window')
			? 'only Volt\'s own windows are listed. The user can allow Volt in System Settings > Privacy & Security > Screen & System Audio Recording to capture other apps.'
			: undefined;
	}

	reveal(recording: IFinishedRecording): Promise<void> {
		return this.nativeHostService.showItemInFolder(recording.path);
	}

	async resolveSource(query: string | undefined): Promise<IVoltCaptureSource> {
		const sources = await this.captureService.listSources();
		const value = query?.trim();
		if (!value) {
			const own = await this.captureService.sourceIdOfWindow(this.nativeHostService.windowId);
			const source = sources.find(candidate => candidate.id === own);
			if (source) {
				return source;
			}
			if (own) {
				return { id: own, name: 'Volt', kind: 'window', own: true };
			}
			throw new Error('This Volt window could not be found for capture.');
		}
		const exact = sources.find(source => source.id === value);
		if (exact) {
			return exact;
		}
		const lower = value.toLowerCase();
		const named = sources.filter(source => source.name.toLowerCase().includes(lower));
		if (named.length === 1) {
			return named[0];
		}
		if (named.length > 1) {
			const exactName = named.find(source => source.name.toLowerCase() === lower);
			if (exactName) {
				return exactName;
			}
			throw new Error(`"${value}" matches ${named.length} windows; pass an id:\n${named.slice(0, 20).map(source => `- ${source.name} (id: ${source.id})`).join('\n')}`);
		}
		throw new Error(`No window title contains "${value}". Call window_list.${isMacintosh && !sources.some(source => !source.own && source.kind === 'window') ? ' Only Volt\'s windows are listed: allow Volt in System Settings > Privacy & Security > Screen & System Audio Recording to see other apps.' : ''}`);
	}

	protected folder(): URI {
		return joinPath(this.environmentService.userHome, isMacintosh ? 'Movies' : 'Videos', 'Volt Recordings');
	}

	private async recordOwnWindow(): Promise<MediaStream | undefined> {
		try {
			await this.captureService.allowOwnDisplayCapture();
			return await mainWindow.navigator.mediaDevices.getDisplayMedia({ audio: false, video: true });
		} catch {
			return undefined;
		}
	}

	protected async openStream(source: IVoltCaptureSource): Promise<MediaStream> {
		const video: IDesktopVideoConstraints = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: source.id, maxWidth: 2560, maxHeight: 1600, maxFrameRate: 30 } };
		try {
			return await mainWindow.navigator.mediaDevices.getUserMedia({ audio: false, video: video as unknown as MediaTrackConstraints });
		} catch (err) {
			// This window can always record itself: Electron grants its own page without the OS permission.
			const own = source.own && await this.captureService.sourceIdOfWindow(this.nativeHostService.windowId) === source.id;
			const ownStream = own ? await this.recordOwnWindow() : undefined;
			if (!ownStream) {
				throw new Error(`Could not start recording ${source.name}: ${err instanceof Error ? err.message : String(err)}${isMacintosh ? '. Allow Volt in System Settings > Privacy & Security > Screen & System Audio Recording.' : ''}`);
			}
			return ownStream;
		}
	}
}

registerSingleton(IVoltWindowCaptureService, VoltWindowCaptureService, InstantiationType.Delayed);
