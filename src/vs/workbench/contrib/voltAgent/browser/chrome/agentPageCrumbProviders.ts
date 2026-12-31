/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, dirname, extname, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService, ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { groupNotes } from '../../common/notes/notesModel.js';
import { boardDisplayTitle, organizeIndex } from '../../common/scratchBoard/scratchIndex.js';
import { AgentArtifactInput } from '../artifacts/agentArtifactInput.js';
import { AgentCustomizationKind, kindInfo } from '../customize/agentCustomize.js';
import { IAgentCustomizeService } from '../customize/agentCustomizeService.js';
import { AGENT_SKILL_EDITOR_ID, AgentSkillEditorInput } from '../customize/agentSkillEditorInput.js';
import { NEW_NOTE_COMMAND_ID, NotesEditorInput, OPEN_NOTES_COMMAND_ID } from '../notes/notesInput.js';
import { IVoltNotesService } from '../notes/notesService.js';
import { AgentPullRequestEditorInput } from '../pullRequests/agentPullRequestEditorInput.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { openPullRequest, prStateIcon } from '../pullRequests/agentPullRequestUi.js';
import { AgentRunGroupEditorInput } from '../runGroups/agentRunGroupEditor.js';
import { NEW_SCRATCH_BOARD_COMMAND_ID, OPEN_SCRATCH_BOARD_COMMAND_ID, ScratchBoardEditorInput } from '../scratchBoard/scratchBoardInput.js';
import { IScratchBoardService } from '../scratchBoard/scratchBoardService.js';
import { StudioEditorInput } from '../studio/ui/studioEditorInput.js';
import { CanvasEditorInput } from '../visuals/canvas/canvasEditor.js';
import { IVoltCanvasService } from '../visuals/canvas/canvasService.js';
import { IVoltCrumb, IVoltCrumbChoice, IVoltCrumbContext, VoltCrumbProviders } from './voltBreadcrumbs.js';
import { agentPageCrumb } from './voltPageCrumbs.js';

/**
 * The breadcrumbs of the pages that do not draw their own: Scratch, Notes, a skill's editor, a pull
 * request's tab, a canvas, a Studio project, a comparison and an artifact. Each service is asked for
 * only once a page that needs it is on screen, so nothing here loads boards or notes at startup.
 */
export class AgentPageCrumbProviders extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAgentPageCrumbProviders';

	private readonly _onDidChange = this._register(new Emitter<void>());
	/** What the trail on screen follows. */
	private readonly watching = this._register(new MutableDisposable());
	private watched: EditorInput | undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IEditorService private readonly editorService: IEditorService,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
		this._register(VoltCrumbProviders.register({
			onDidChange: this._onDidChange.event,
			provide: context => this.provide(context),
		}));
	}

	private service<T>(id: ServiceIdentifier<T>): T {
		return this.instantiationService.invokeFunction(accessor => accessor.get(id));
	}

	private watch(input: EditorInput, ...events: Event<unknown>[]): void {
		if (this.watched !== input) {
			this.watched = input;
			this.watching.value = Event.any(...events)(() => this._onDidChange.fire());
		}
	}

	private provide(context: IVoltCrumbContext): readonly IVoltCrumb[] | undefined {
		const input = context.input;
		const project = context.project ? [context.project] : [];
		if (input instanceof ScratchBoardEditorInput) {
			return [...project, ...this.scratch(input)];
		}
		if (input instanceof NotesEditorInput) {
			return this.notes(input);
		}
		if (input instanceof AgentSkillEditorInput) {
			return this.skill(input);
		}
		if (input instanceof AgentPullRequestEditorInput) {
			return this.pullRequest(input);
		}
		if (input instanceof CanvasEditorInput) {
			return [...project, ...this.canvas(input)];
		}
		if (input instanceof StudioEditorInput) {
			return [...project, ...this.studio(input)];
		}
		if (input instanceof AgentRunGroupEditorInput) {
			return [...project, { id: 'runGroup', label: input.getName(), icon: Codicon.splitHorizontal }];
		}
		if (input instanceof AgentArtifactInput) {
			return [...project, { id: 'artifacts', label: localize('voltPageCrumbs.artifacts', "Artifacts"), icon: Codicon.package }, { id: 'artifact', label: input.getName() }];
		}
		this.watched = undefined;
		this.watching.clear();
		return undefined;
	}

	//#region Scratch and Notes

	private scratch(input: ScratchBoardEditorInput): IVoltCrumb[] {
		const boards = this.service(IScratchBoardService);
		this.watch(input, boards.onDidChangeIndex, input.onDidChangeBoard);
		const open = input.boardId ? boards.getBoard(input.boardId) : undefined;
		return [
			{ id: 'scratch', label: localize('voltPageCrumbs.scratch', "Scratch"), icon: Codicon.edit },
			{
				id: 'scratch:board',
				label: open ? boardDisplayTitle(open) : localize('voltPageCrumbs.boards', "Boards"),
				choices: () => {
					const organized = organizeIndex(boards.index);
					const all = [...organized.pinned, ...organized.folders.flatMap(entry => entry.boards), ...organized.boards];
					const seen = new Set<string>();
					return [
						...all.filter(board => !seen.has(board.id) && !!seen.add(board.id))
							.sort((a, b) => b.edited - a.edited)
							.map((board): IVoltCrumbChoice => ({
								id: board.id,
								label: boardDisplayTitle(board),
								description: fromNow(board.edited, true),
								icon: board.pinned ? Codicon.pinned : Codicon.edit,
								current: board.id === input.boardId,
								run: () => void this.commands.executeCommand(OPEN_SCRATCH_BOARD_COMMAND_ID, board.id),
							})),
						{ id: 'new', label: localize('voltPageCrumbs.newBoard', "New Board"), icon: Codicon.add, run: () => void this.commands.executeCommand(NEW_SCRATCH_BOARD_COMMAND_ID) },
					];
				},
			},
		];
	}

	private notes(input: NotesEditorInput): IVoltCrumb[] {
		const notes = this.service(IVoltNotesService);
		this.watch(input, notes.onDidChangeIndex, input.onDidChangeNote);
		const untitled = localize('voltPageCrumbs.untitledNote', "Untitled");
		const open = input.noteId ? notes.index.notes.find(note => note.id === input.noteId) : undefined;
		return [
			{ id: 'notes', label: localize('voltPageCrumbs.notes', "Notes"), icon: Codicon.note },
			{
				id: 'notes:note',
				label: open ? open.title || untitled : localize('voltPageCrumbs.allNotes', "All Notes"),
				choices: () => [
					...groupNotes(notes.index, '', Date.now()).flatMap(entry => entry.notes).map((note): IVoltCrumbChoice => ({
						id: note.id,
						label: note.title || untitled,
						description: fromNow(note.edited, true),
						icon: note.pinned ? Codicon.pinned : Codicon.note,
						current: note.id === input.noteId,
						run: () => void this.commands.executeCommand(OPEN_NOTES_COMMAND_ID, note.id),
					})),
					{ id: 'new', label: localize('voltPageCrumbs.newNote', "New Note"), icon: Codicon.add, run: () => void this.commands.executeCommand(NEW_NOTE_COMMAND_ID) },
				],
			},
		];
	}

	//#endregion

	//#region Library

	private skill(input: AgentSkillEditorInput): IVoltCrumb[] {
		const customize = this.service(IAgentCustomizeService);
		this.watch(input, customize.onDidChange);
		const item = customize.items.find(candidate => isEqual(candidate.resource, input.resource));
		const file = basename(input.resource);
		return [
			agentPageCrumb(this.commands, 'library'),
			{
				id: 'library:item',
				// A skill is named by its folder; its file is always SKILL.md.
				label: item?.name ?? (file.toLowerCase() === 'skill.md' ? basename(dirname(input.resource)) : file),
				icon: kindInfo(input.kind).icon,
				tooltip: input.resource.fsPath,
				choices: () => this.skillChoices(input.kind, input.resource),
			},
		];
	}

	private async skillChoices(kind: AgentCustomizationKind, current: URI): Promise<IVoltCrumbChoice[]> {
		const items = await this.service(IAgentCustomizeService).getItems();
		return items.filter(item => item.kind === kind)
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((item): IVoltCrumbChoice => ({
				id: item.resource.toString(),
				label: item.name,
				description: item.description,
				icon: kindInfo(kind).icon,
				current: isEqual(item.resource, current),
				run: () => void this.editorService.openEditor({ resource: item.resource, options: { override: AGENT_SKILL_EDITOR_ID, pinned: true } }),
			}));
	}

	//#endregion

	//#region Pull requests, canvases and Studio

	private pullRequest(input: AgentPullRequestEditorInput): IVoltCrumb[] {
		const pullRequests = this.service(IAgentPullRequestService);
		this.watch(input, pullRequests.onDidChange);
		const target = input.target;
		const links = input.sessionId ? pullRequests.links(input.sessionId) : [];
		const open = target.kind === 'pr' ? links.find(link => link.number === target.number && link.repo.owner === target.repo.owner && link.repo.name === target.repo.name) : undefined;
		const snapshot = open && pullRequests.snapshot(open.key);
		return [
			agentPageCrumb(this.commands, 'pullRequests'),
			{
				id: 'pullRequests:pr',
				label: input.getName(),
				icon: snapshot ? prStateIcon(snapshot.state) : Codicon.gitPullRequest,
				// The other pull requests of the same chat.
				choices: links.some(link => link !== open) ? () => links.map((link): IVoltCrumbChoice => {
					const pr = pullRequests.snapshot(link.key);
					return {
						id: link.key,
						label: pr ? localize('voltPageCrumbs.pr', "#{0} {1}", link.number, pr.title) : `#${link.number}`,
						description: `${link.repo.owner}/${link.repo.name}`,
						icon: pr ? prStateIcon(pr.state) : Codicon.gitPullRequest,
						current: link === open,
						run: () => void this.instantiationService.invokeFunction(openPullRequest, { kind: 'pr', repo: link.repo, number: link.number }, input.sessionId),
					};
				}) : undefined,
			},
		];
	}

	private canvas(input: CanvasEditorInput): IVoltCrumb[] {
		const canvases = this.service(IVoltCanvasService);
		this.watch(input, canvases.onDidChange);
		return [
			{ id: 'canvas', label: localize('voltPageCrumbs.canvas', "Canvas"), icon: Codicon.symbolColor },
			{
				id: 'canvas:doc',
				label: input.getName(),
				choices: async () => (await canvases.listAll()).map((doc): IVoltCrumbChoice => ({
					id: doc.id,
					label: doc.title,
					description: doc.subtitle,
					icon: Codicon.symbolColor,
					current: doc.id === input.canvasId,
					run: () => void this.editorService.openEditor(new CanvasEditorInput(doc.id, doc.title), { pinned: true }),
				})),
			},
		];
	}

	private studio(input: StudioEditorInput): IVoltCrumb[] {
		this.watch(input, input.onDidChangeLabel);
		const resource = input.resource;
		return [
			{ id: 'studio', label: localize('voltPageCrumbs.studio', "Studio"), icon: Codicon.deviceCameraVideo },
			{
				id: 'studio:project',
				label: input.getName(),
				tooltip: resource.fsPath,
				choices: async () => {
					// The projects beside this one; a folder that cannot be read offers just this one.
					const stat = await this.fileService.resolve(dirname(resource)).catch(() => undefined);
					const files = (stat?.children ?? []).filter(child => !child.isDirectory && extname(child.resource) === extname(resource)).map(child => child.resource);
					return (files.length ? files : [resource])
						.sort((a, b) => basename(a).localeCompare(basename(b)))
						.map((file): IVoltCrumbChoice => ({
							id: file.toString(),
							label: basename(file),
							icon: Codicon.deviceCameraVideo,
							current: isEqual(file, resource),
							run: () => void this.editorService.openEditor({ resource: file, options: { pinned: true } }),
						}));
				},
			},
		];
	}

	//#endregion
}
