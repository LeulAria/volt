/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, fork } from 'child_process';
import { existsSync } from 'fs';
import { VSBuffer } from '../../../base/common/buffer.js';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { FileAccess } from '../../../base/common/network.js';
import { basename, dirname, join } from '../../../base/common/path.js';
import { removeDangerousEnvVariables } from '../../../base/common/processes.js';
import { IPCClient, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { ILogService } from '../../log/common/log.js';
import { ILocalVoiceWorker, LOCAL_VOICE_WORKER_CHANNEL } from '../common/voltLocalVoice.js';
import { ILocalVoiceEngine, ILocalVoiceHost, LOCAL_VOICE_WORKER_ENTRY } from './voltLocalVoiceService.js';

/**
 * The binary that runs the engine. In the macOS app only the plugin helper may load a library
 * its makers signed (the utility process the desktop uses is that helper too); elsewhere, and in
 * plain Node, the process's own binary does.
 */
export function localVoiceEngineBinary(execPath = process.execPath, platform = process.platform, exists: (path: string) => boolean = existsSync): string {
	if (platform === 'darwin' && basename(dirname(execPath)) === 'MacOS') {
		const name = `${basename(dirname(dirname(dirname(execPath)))).replace(/\.app$/, '')} Helper (Plugin)`;
		const helper = join(dirname(dirname(execPath)), 'Frameworks', `${name}.app`, 'Contents', 'MacOS', name);
		if (exists(helper)) {
			return helper;
		}
	}
	return execPath;
}

function forkEngine(env: Record<string, string | undefined>, logService: ILogService): ILocalVoiceEngine {
	const store = new DisposableStore();
	const childEnv: Record<string, string | undefined> = {
		...env,
		ELECTRON_RUN_AS_NODE: '1',
		VSCODE_ESM_ENTRYPOINT: LOCAL_VOICE_WORKER_ENTRY,
		VSCODE_PARENT_PID: String(process.pid),
	};
	removeDangerousEnvVariables(childEnv);
	const child: ChildProcess = fork(FileAccess.asFileUri('bootstrap-fork').fsPath, [], { env: childEnv, execPath: localVoiceEngineBinary(), execArgv: [], silent: true });
	const onDidExit = store.add(new Emitter<string>());
	const onMessage = store.add(new Emitter<VSBuffer>());
	// As ipc.cp's client: messages are base64 over Node's IPC channel.
	child.on('message', message => {
		if (typeof message === 'string') {
			onMessage.fire(VSBuffer.wrap(Buffer.from(message, 'base64')));
		}
	});
	child.on('error', error => onDidExit.fire(`could not start (${error.message})`));
	child.on('exit', (code, signal) => onDidExit.fire(signal ? `was stopped by ${signal}` : `exited with code ${code}`));
	for (const stream of [child.stdout, child.stderr]) {
		stream?.setEncoding('utf8');
		stream?.on('data', (text: string) => logService.info(`[local voice] ${text.trimEnd()}`));
	}
	const client = store.add(new IPCClient({
		send: buffer => {
			if (child.connected) {
				child.send(Buffer.from(buffer.buffer.buffer, buffer.buffer.byteOffset, buffer.buffer.byteLength).toString('base64'));
			}
		},
		onMessage: onMessage.event,
	}, 'voltLocalVoice'));
	store.add(toDisposable(() => {
		child.removeAllListeners();
		child.kill();
	}));
	return {
		service: ProxyChannel.toService<ILocalVoiceWorker>(client.getChannel(LOCAL_VOICE_WORKER_CHANNEL)),
		onDidExit: onDidExit.event,
		dispose: () => store.dispose(),
	};
}

/** The agent server's side of the local voices: Node's own `fetch`, and the engine in a forked Node process. */
export function nodeLocalVoiceHost(logService: ILogService): ILocalVoiceHost {
	return {
		fetch: (url, signal) => fetch(url, { signal, redirect: 'follow' }),
		startEngine: env => forkEngine(env, logService),
	};
}
