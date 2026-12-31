/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Queue } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ITicketLogEntry, parseTicketLog } from '../../common/agentTicketContext.js';

export const IAgentTicketLogService = createDecorator<IAgentTicketLogService>('agentTicketLogService');

/** What agents recorded about tickets with `log_ticket`, kept in one JSON-lines file. */
export interface IAgentTicketLogService {
	readonly _serviceBrand: undefined;
	/** Fires with the ticket keys whose log changed. */
	readonly onDidChange: Event<readonly string[]>;
	readonly whenReady: Promise<void>;
	/** Every entry recorded about the ticket. `chatIds` narrows it to those chats. */
	entries(ticketKey: string, chatIds?: readonly string[]): readonly ITicketLogEntry[];
	record(entry: Omit<ITicketLogEntry, 'id' | 'at'> & { readonly at?: number }): Promise<ITicketLogEntry>;
}

/** Past this many entries the oldest are dropped when the file is next written whole. */
const MAX_ENTRIES = 20_000;

export class AgentTicketLogService extends Disposable implements IAgentTicketLogService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<readonly string[]>());
	readonly onDidChange = this._onDidChange.event;
	readonly whenReady: Promise<void>;

	private readonly file: URI;
	private list: ITicketLogEntry[] = [];
	private readonly writes = this._register(new Queue<void>());

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.file = joinPath(environmentService.userRoamingDataHome, 'voltTickets', 'log.jsonl');
		this.whenReady = this.load();
		// Another window recorded an entry: read the file again (this window's own writes add no new entry).
		this._register(this.fileService.watch(dirname(this.file)));
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.contains(this.file)) {
				void this.reload();
			}
		}));
	}

	private async load(): Promise<void> {
		try {
			const content = (await this.fileService.readFile(this.file)).value.toString();
			this.list = parseTicketLog(content);
		} catch {
			this.list = [];
		}
	}

	entries(ticketKey: string, chatIds?: readonly string[]): readonly ITicketLogEntry[] {
		const chats = chatIds?.length ? new Set(chatIds) : undefined;
		return this.list.filter(entry => entry.ticketKey === ticketKey && (!chats || chats.has(entry.chatId)));
	}

	private async reload(): Promise<void> {
		await this.whenReady;
		const before = new Set(this.list.map(entry => entry.id));
		await this.load();
		const changed = [...new Set(this.list.filter(entry => !before.has(entry.id)).map(entry => entry.ticketKey))];
		if (changed.length) {
			this._onDidChange.fire(changed);
		}
	}

	async record(input: Omit<ITicketLogEntry, 'id' | 'at'> & { readonly at?: number }): Promise<ITicketLogEntry> {
		await this.whenReady;
		const entry: ITicketLogEntry = { ...input, id: generateUuid(), at: input.at ?? Date.now() };
		this.list.push(entry);
		const trimmed = this.list.length > MAX_ENTRIES;
		if (trimmed) {
			this.list = this.list.slice(-MAX_ENTRIES);
		}
		await this.writes.queue(async () => {
			try {
				if (trimmed) {
					await this.fileService.writeFile(this.file, VSBuffer.fromString(this.list.map(one => JSON.stringify(one)).join('\n') + '\n'));
				} else {
					const old = await this.fileService.exists(this.file) ? (await this.fileService.readFile(this.file)).value.toString() : '';
					await this.fileService.writeFile(this.file, VSBuffer.fromString(`${old}${old && !old.endsWith('\n') ? '\n' : ''}${JSON.stringify(entry)}\n`));
				}
			} catch (error) {
				this.logService.error('[volt tickets] could not save the ticket log', error);
			}
		});
		this._onDidChange.fire([entry.ticketKey]);
		return entry;
	}
}
