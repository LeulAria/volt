/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { Disposable, IDisposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { localize } from '../../../nls.js';
import { AgentServerMethod } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { IAgentHistoryService } from '../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { MISSION_CONTROL_NAMESPACE, MISSION_CONTROL_ROLE, MISSION_CONTROL_SESSION_METHOD, parseMissionControlRecord, serializeMissionControlRecord, setSessionRole } from '../../../workbench/services/voltRuntime/common/orchestration/missionControl.js';

export interface IMissionControlProtocol {
	registerMethods(namespace: string, methods: Record<string, AgentServerMethod>): IDisposable;
}

export interface IServerMissionControlOptions {
	/** The agent server's data dir. */
	readonly dir: string;
	/** Puts the chat in a folder that belongs to no project, the way chats without a project are. */
	readonly bindScratch: (sessionId: string, folder: string) => void;
}

/**
 * Mission Control's chat, owned by the server: it is there with no window open, and every window and
 * chat app reaches the same one. Its id is kept in the server's data dir, its folder beside it.
 */
export class ServerMissionControl extends Disposable {

	readonly sessionId: string;
	private ready: Promise<string> | undefined;

	constructor(
		protocol: IMissionControlProtocol,
		private readonly options: IServerMissionControlOptions,
		private readonly history: Pick<IAgentHistoryService, 'whenReady' | 'get' | 'open' | 'setArchived'>,
	) {
		super();
		// Read at once: a turn left in its queue may start before anything asks for the chat.
		this.sessionId = this.readId() ?? this.newId();
		this._register(setSessionRole(this.sessionId, MISSION_CONTROL_ROLE));
		this._register(protocol.registerMethods(MISSION_CONTROL_NAMESPACE, {
			// The user's paired devices use every chat, this one too.
			[MISSION_CONTROL_SESSION_METHOD]: () => this.session(),
		}));
	}

	/** The chat, made on first use and brought back when it was archived. */
	async session(): Promise<string> {
		this.ready ??= this.prepare();
		try {
			await this.ready;
		} catch (err) {
			this.ready = undefined;
			throw err;
		}
		if (this.history.get(this.sessionId)?.archived) {
			await this.history.setArchived(this.sessionId, false);
		}
		return this.sessionId;
	}

	private async prepare(): Promise<string> {
		await this.history.whenReady;
		const folder = join(this.options.dir, 'mission-control');
		mkdirSync(folder, { recursive: true });
		this.options.bindScratch(this.sessionId, folder);
		if (!this.history.get(this.sessionId)?.title) {
			this.history.open(this.sessionId).setMeta({ title: localize('voltMissionControl.title', "Mission Control"), mode: 'Agent' });
		}
		return this.sessionId;
	}

	private get file(): string {
		return join(this.options.dir, 'mission-control.json');
	}

	private readId(): string | undefined {
		try {
			return parseMissionControlRecord(readFileSync(this.file, 'utf8'))?.sessionId;
		} catch {
			return undefined;
		}
	}

	private newId(): string {
		const sessionId = `agent-${randomUUID()}`;
		mkdirSync(this.options.dir, { recursive: true });
		const partial = `${this.file}.tmp`;
		writeFileSync(partial, serializeMissionControlRecord({ sessionId }), { mode: 0o600 });
		renameSync(partial, this.file);
		return sessionId;
	}
}
