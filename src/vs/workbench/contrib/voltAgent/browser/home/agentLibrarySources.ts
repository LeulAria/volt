/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import type { VoltChannelKind, VoltChannelState } from '../../../../../platform/voltChannels/common/voltChannels.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { boardDisplayTitle } from '../../common/scratchBoard/scratchIndex.js';
import { IAgentArtifactActions } from '../artifacts/agentArtifactActions.js';
import { IAgentArtifactService } from '../artifacts/agentArtifactService.js';
import { IAgentCustomizeService } from '../customize/agentCustomizeService.js';
import { OPEN_NOTES_IN_TOOLS_COMMAND_ID } from '../notes/notesInput.js';
import { IVoltNotesService } from '../notes/notesService.js';
import { OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, OPEN_SCRATCH_BOARD_COMMAND_ID } from '../scratchBoard/scratchBoardInput.js';
import { IScratchBoardService } from '../scratchBoard/scratchBoardService.js';
import { IScratchSessionLinks } from '../scratchBoard/scratchSessionLinks.js';
import { OPEN_CANVAS_COMMAND_ID } from '../visuals/canvas/canvasCard.js';
import { IVoltCanvasService } from '../visuals/canvas/canvasService.js';
import { agentToolsSessionOnScreen } from '../workspace/agentSurfaceHost.js';
import { ILibraryItem, ILibrarySourceState, LIBRARY_SOURCES, LibrarySourceId } from './agentLibraryModel.js';

/** `(kind?: VoltChannelKind)`: connects a chat app, or opens the one connected. Registered where Volt has chat apps. */
export const CONNECT_CHANNEL_COMMAND_ID = 'volt.channels.connect';

/** What the Library reads of the chat apps service. */
interface ILibraryChannelsService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	getState(): Promise<{ readonly connections: readonly { readonly kind: VoltChannelKind; readonly label: string; readonly state: VoltChannelState }[] }>;
}

/** The chat apps service by its id: a window without chat apps has none registered, and none are listed. */
const IVoltChannelsService = createDecorator<ILibraryChannelsService>('voltChannelsService');

/** A first read quicker than this says nothing about loading. */
const SLOW_MS = 400;

function connectionNote(state: VoltChannelState): string {
	switch (state.kind) {
		case 'connected': return state.account;
		case 'connecting': return localize('voltAgent.library.connecting', "Connecting");
		case 'retrying': return localize('voltAgent.library.retrying', "Reconnecting");
		case 'error': return localize('voltAgent.library.connectionError', "Not working");
		case 'off': return localize('voltAgent.library.off', "Off");
	}
}

/**
 * Reads what the Library lists from the services that own it. A source is read when asked for, then
 * again after its service says it changed; nothing is stored here.
 */
export class AgentLibrarySources extends Disposable {

	private readonly states: Record<LibrarySourceId, ILibrarySourceState>;
	/** Builds a source's items again from what was read, with the chats' and projects' names as they are now. */
	private readonly build = new Map<LibrarySourceId, () => ILibraryItem[]>();
	private readonly reads = new Map<LibrarySourceId, number>();
	private readonly slowTimer = this._register(new MutableDisposable());
	private _slow = false;
	private readonly channels: ILibraryChannelsService | undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	constructor(
		private readonly openFile: (resource: URI) => unknown,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IAgentArtifactActions private readonly artifactActions: IAgentArtifactActions,
		@IVoltCanvasService private readonly canvases: IVoltCanvasService,
		@IScratchBoardService private readonly boards: IScratchBoardService,
		@IScratchSessionLinks private readonly boardLinks: IScratchSessionLinks,
		@IVoltNotesService private readonly notes: IVoltNotesService,
		@IAgentCustomizeService private readonly customize: IAgentCustomizeService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.states = Object.fromEntries(LIBRARY_SOURCES.map(source => [source, { status: 'idle', items: [] }])) as unknown as Record<LibrarySourceId, ILibrarySourceState>;

		this.rereadOn('artifacts', artifacts.onDidChange);
		this.rereadOn('designs', Event.filter(canvases.onDidChange, change => change.kind === 'doc', this._store));
		this.rereadOn('boards', boards.onDidChangeIndex);
		this.rereadOn('notes', notes.onDidChangeIndex);
		this.rereadOn('customize', customize.onDidChange);
		this.channels = instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltChannelsService));
		if (this.channels) {
			this.rereadOn('chatApps', this.channels.onDidChange);
		}
		this.rereadOn('chatApps', Event.filter(CommandsRegistry.onDidRegisterCommand, id => id === CONNECT_CHANNEL_COMMAND_ID, this._store));

		// A renamed or deleted chat changes only what the rows say: nothing is read for it.
		const rename = this._register(new RunOnceScheduler(() => this.rebuild(), 500));
		this._register(history.onDidChange(() => rename.schedule()));
		this._register(boardLinks.onDidChange(() => rename.schedule()));
	}

	get all(): Readonly<Record<LibrarySourceId, ILibrarySourceState>> {
		return this.states;
	}

	/** A read has gone on long enough to say so. */
	get slow(): boolean {
		return this._slow;
	}

	get canConnectChatApp(): boolean {
		return !!CommandsRegistry.getCommand(CONNECT_CHANNEL_COMMAND_ID);
	}

	private rereadOn(source: LibrarySourceId, event: Event<unknown>): void {
		const reread = this._register(new RunOnceScheduler(() => void this.load(source), 250));
		this._register(event(() => {
			if (this.states[source].status !== 'idle') {
				reread.schedule();
			}
		}));
	}

	/** Reads `source` now. Its last items stay until the answer is here, and when there is none. */
	async load(source: LibrarySourceId): Promise<void> {
		const read = (this.reads.get(source) ?? 0) + 1;
		this.reads.set(source, read);
		this.set(source, { status: 'loading', items: this.states[source].items });
		let next: ILibrarySourceState;
		try {
			const build = await this.read(source);
			this.build.set(source, build);
			next = { status: 'ready', items: build() };
		} catch (error) {
			this.logService.warn(`[volt library] could not read ${source}`, error);
			next = { status: 'error', items: this.states[source].items };
		}
		if (!this._store.isDisposed && this.reads.get(source) === read) {
			this.set(source, next);
		}
	}

	private set(source: LibrarySourceId, state: ILibrarySourceState): void {
		this.states[source] = state;
		if (!LIBRARY_SOURCES.some(id => this.states[id].status === 'loading')) {
			this.slowTimer.clear();
			this._slow = false;
		} else if (!this._slow && !this.slowTimer.value) {
			this.slowTimer.value = disposableTimeout(() => {
				this._slow = true;
				this._onDidChange.fire();
			}, SLOW_MS);
		}
		this._onDidChange.fire();
	}

	private rebuild(): void {
		const words = (items: readonly ILibraryItem[]) => items.map(item => `${item.project ?? ''}\n${item.chat?.id ?? ''}\n${item.chat?.title ?? ''}`).join('\n');
		let changed = false;
		for (const [source, build] of this.build) {
			const before = this.states[source];
			const items = build();
			if (words(items) !== words(before.items)) {
				this.states[source] = { ...before, items };
				changed = true;
			}
		}
		if (changed) {
			this._onDidChange.fire();
		}
	}

	private async read(source: LibrarySourceId): Promise<() => ILibraryItem[]> {
		switch (source) {
			case 'artifacts': {
				const [all] = await Promise.all([this.artifacts.listAll(), this.history.whenReady]);
				return () => all.map(artifact => ({
					id: artifact.id,
					kind: 'artifact',
					artifact: artifact.kind,
					label: artifact.name,
					updatedAt: artifact.updatedAt,
					...this.origin(artifact.sessionId, artifact.rootPath ? basename(artifact.rootPath) : undefined),
					// Beside the chat on screen, not in the tabs of the chat that made it.
					open: preserveFocus => this.artifactActions.open(artifact, {}, agentToolsSessionOnScreen(), preserveFocus),
				}));
			}
			case 'designs': {
				const [all] = await Promise.all([this.canvases.listAll(), this.history.whenReady]);
				return () => all.map(doc => ({
					id: doc.id,
					kind: 'design',
					label: doc.title,
					updatedAt: doc.updatedAt,
					...this.origin(doc.chat),
					open: () => this.commandService.executeCommand(OPEN_CANVAS_COMMAND_ID, doc.id),
				}));
			}
			case 'boards': {
				await Promise.all([this.boards.whenReady, this.history.whenReady]);
				const all = this.boards.index.boards.filter(board => !board.deleted && !board.archived);
				return () => {
					// Newest chat first: a board with more than one names the last.
					const chats = new Map<string, string>();
					for (const chat of this.history.list({ includeArchived: true })) {
						const board = this.boardLinks.boardFor(chat.id);
						if (board && !chats.has(board)) {
							chats.set(board, chat.id);
						}
					}
					return all.map(board => ({
						id: board.id,
						kind: 'board',
						label: boardDisplayTitle(board),
						updatedAt: board.edited,
						...this.origin(chats.get(board.id), board.projectId ? this.projectName(board.projectId) : undefined),
						open: async () => {
							// No chat named: only looking at a board does not make it this chat's own.
							if (!await this.commandService.executeCommand<boolean>(OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, undefined, board.id)) {
								await this.commandService.executeCommand(OPEN_SCRATCH_BOARD_COMMAND_ID, board.id);
							}
						},
					}));
				};
			}
			case 'notes': {
				await Promise.all([this.notes.whenReady, this.history.whenReady]);
				const all = this.notes.index.notes.filter(note => !note.deleted);
				return () => all.map(note => ({
					id: note.id,
					kind: 'note',
					label: note.title.trim() || localize('voltAgent.library.untitledNote', "Untitled"),
					updatedAt: note.edited,
					...this.origin(note.sessionId ?? note.plan?.sessionId),
					open: () => this.commandService.executeCommand(OPEN_NOTES_IN_TOOLS_COMMAND_ID, undefined, note.id),
				}));
			}
			case 'chatApps': {
				const all = await this.channels?.getState();
				return () => (all?.connections ?? []).map(connection => ({
					id: connection.kind,
					kind: 'chatApp',
					label: connection.label,
					note: connectionNote(connection.state),
					open: () => this.canConnectChatApp ? this.commandService.executeCommand(CONNECT_CHANNEL_COMMAND_ID, connection.kind) : undefined,
				}));
			}
			case 'customize': {
				// What ships with Volt is not something the user installed.
				const all = (await this.customize.getItems()).filter(item => item.origin !== 'builtin');
				return () => all.map(item => ({
					id: `${item.resource.toString()}:${item.name}`,
					kind: item.kind,
					label: item.name,
					open: () => this.openFile(item.resource),
				}));
			}
		}
	}

	/** The project and the chat something was made in. A deleted chat is not named: there is nowhere to go. */
	private origin(sessionId: string | undefined, project?: string): Pick<ILibraryItem, 'project' | 'chat'> {
		const chat = sessionId ? this.history.get(sessionId) : undefined;
		const bound = sessionId ? this.sessionContext.bindingFor(sessionId)?.projectId : undefined;
		// A chat without a project has a scratch folder, which has no name worth showing.
		const name = bound ? this.projectName(bound) : project ?? chat?.workspaceLabel;
		return {
			...(name ? { project: name } : {}),
			...(chat ? { chat: { id: chat.id, title: chat.title || localize('voltAgent.library.untitledChat', "Untitled chat") } } : {}),
		};
	}

	private projectName(id: string): string | undefined {
		const project = this.sessionContext.getProject(id);
		return project && !project.scratch ? project.displayName : undefined;
	}
}
