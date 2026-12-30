/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IVoltMotionAsset, IVoltMotionCapture, IVoltMotionCaptureRequest, IVoltMotionLook, IVoltMotionNote, IVoltMotionPage, IVoltMotionProgress, IVoltMotionResult, IVoltMotionService, VoltMotionAssetKind, VoltMotionJob } from '../common/voltMotion.js';
import { MotionEngine } from './motionEngine.js';
import { MotionLookups } from './motionLookups.js';

export class VoltMotionMainService extends Disposable implements IVoltMotionService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidProgress = this._register(new Emitter<IVoltMotionProgress>());
	readonly onDidProgress = this._onDidProgress.event;
	private readonly _onDidNote = this._register(new Emitter<IVoltMotionNote>());
	readonly onDidNote = this._onDidNote.event;

	private readonly _onDidPlay = this._register(new Emitter<boolean>());
	readonly onDidPlay = this._onDidPlay.event;

	private readonly engine: MotionEngine;
	private readonly lookups = new MotionLookups();

	/** `environmentService`: where the film server keeps its memory (the agent server's render helper gives its own folder). */
	constructor(@ILogService logService: ILogService, @IEnvironmentMainService environmentService: Pick<IEnvironmentMainService, 'userDataPath'>) {
		super();
		this.engine = new MotionEngine(progress => this._onDidProgress.fire(progress), text => logService.info(text), note => {
			logService.info(`[volt motion] note at ${note.t.toFixed(2)} s on ${note.address} (${note.send ? 'send' : 'keep'})`);
			this._onDidNote.fire(note);
		}, join(environmentService.userDataPath, 'volt-motion.json'), playing => this._onDidPlay.fire(playing));
		this._register(toDisposable(() => this.engine.dispose()));
	}

	address(page: IVoltMotionPage): Promise<string> {
		return this.engine.address(page);
	}

	async setTheme(variables: Readonly<Record<string, string>>): Promise<void> {
		this.engine.setTheme(variables);
	}

	run(id: string, page: IVoltMotionPage, job: VoltMotionJob): Promise<IVoltMotionResult> {
		return this.engine.run(id, page, job);
	}

	findAssets(kind: VoltMotionAssetKind, query: string, limit?: number): Promise<{ readonly assets: readonly IVoltMotionAsset[]; readonly sheet?: string }> {
		return this.lookups.find(kind, query, limit);
	}

	getAsset(kind: VoltMotionAssetKind, id: string, folder: string, detail?: string): Promise<{ readonly path: string; readonly files: readonly string[]; readonly bytes: number }> {
		return this.lookups.get(kind, id, folder, detail);
	}

	look(urls: readonly string[], folder: string, limit?: number): Promise<IVoltMotionLook> {
		return this.lookups.look(urls, folder, limit);
	}

	capturePage(request: IVoltMotionCaptureRequest): Promise<IVoltMotionCapture> {
		return this.lookups.capture(request);
	}

	async cancel(id: string): Promise<void> {
		this.engine.cancel(id);
	}
}
