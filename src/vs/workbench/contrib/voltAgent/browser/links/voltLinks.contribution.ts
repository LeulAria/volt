/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import Severity from '../../../../../base/common/severity.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, IPromptChoice } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IOpenURLOptions, IURLHandler, IURLService } from '../../../../../platform/url/common/url.js';
import { buildVoltLink, buildVoltOpenUrl, parseVoltLink, VOLT_OPEN_PAGE, VoltLink } from '../../../../../platform/voltLinks/common/voltLinks.js';
import { getLayoutMode, SET_AGENT_LAYOUT_MODE_COMMAND_ID } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../../common/editor.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltProjectRecord, IVoltSessionContextService, sessionBelongsToProject } from '../../../../services/voltRuntime/common/sessionContext.js';
import { resolveVoltLink, VoltLinkStep, voltLinkTicketRef } from '../../common/voltLinkResolver.js';
import { IAgentArtifactActions } from '../artifacts/agentArtifactActions.js';
import { IAgentArtifactService } from '../artifacts/agentArtifactService.js';
import { OPEN_AGENT_COMMAND_ID, OPEN_AGENT_CUSTOMIZE_COMMAND_ID } from '../editor/agentEditorInput.js';
import { OPEN_NOTES_IN_TOOLS_COMMAND_ID } from '../notes/notesInput.js';
import { openPullRequest } from '../pullRequests/agentPullRequestUi.js';
import { requestAgentTurnReveal } from '../search/agentTurnReveal.js';
import { IAgentTrackerService } from '../tickets/agentTrackers.js';
import { OPEN_TICKET_PAGE_COMMAND_ID } from '../tickets/agentTicketPageInput.js';
import { activateAgentProject } from '../workspace/agentPanels.js';
import { OPEN_AUTOMATIONS_IN_TOOLS_COMMAND_ID } from '../workspace/agentSurfaceMenu.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { OPEN_VOLT_LINK_COMMAND_ID, ownEnvironmentId, voltLinkScheme } from './voltLinkActions.js';

const OPEN_INBOX_COMMAND_ID = 'volt.inbox.open';
const FOCUS_CHAT_LIST_COMMAND_ID = 'voltAgent.focusAgentList';

/**
 * Opens `volt://` links: the chat, file, artifact, ticket, pull request, project, note or other place they name.
 * The system hands them to the window (which it has brought to the front); a link that started Volt
 * is held here until the chats are loaded. Links only navigate.
 */
export class VoltLinkHandler extends Disposable implements IWorkbenchContribution, IURLHandler {

	static readonly ID = 'workbench.contrib.voltLinks';

	/** Links on their way, so the same one is not opened twice (a start can deliver it more than once). */
	private readonly opening = new Set<string>();

	constructor(
		@IURLService urlService: IURLService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentWorkspaceService private readonly workspace: IAgentWorkspaceService,
		@IEditorGroupsService private readonly editorGroups: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IProductService private readonly productService: IProductService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
	) {
		super();
		this._register(urlService.registerHandler(this));
		this._register(CommandsRegistry.registerCommand(OPEN_VOLT_LINK_COMMAND_ID, (_accessor, href: unknown) => {
			const link = typeof href === 'string' ? parseVoltLink(href) : undefined;
			return link && this.open(link);
		}, 'internal'));
	}

	/** True at once for a Volt link: the system asks again when nobody took it, and this holds it itself. */
	async handleURL(uri: URI, options?: IOpenURLOptions): Promise<boolean> {
		// The link as it was written: a URI decodes and encodes it again.
		const link = (options?.originalUrl ? parseVoltLink(options.originalUrl) : undefined) ?? parseVoltLink(uri.toString());
		if (!link) {
			return false;
		}
		void this.open(link);
		return true;
	}

	async open(link: VoltLink): Promise<void> {
		const key = buildVoltLink(link);
		if (this.opening.has(key)) {
			return;
		}
		this.opening.add(key);
		try {
			const ownEnv = link.env ? await this.instantiationService.invokeFunction(ownEnvironmentId) : undefined;
			let step = this.resolve(link, ownEnv, false);
			if (step.kind === 'wait') {
				await Promise.all([this.lifecycleService.when(LifecyclePhase.Restored), this.history.whenReady]);
				step = this.resolve(link, ownEnv, true);
			}
			await this.follow(link, step);
		} catch (err) {
			this.notificationService.error(localize('voltLinks.failed', "The link could not be opened. {0}", err instanceof Error ? err.message : String(err)));
		} finally {
			this.opening.delete(key);
		}
	}

	private resolve(link: VoltLink, ownEnv: string | undefined, ready: boolean): VoltLinkStep {
		return resolveVoltLink(link, {
			ready,
			ownEnv,
			activeProject: this.sessionContext.activeProject?.id,
			hasProject: id => !!this.sessionContext.getProject(id),
			chat: id => {
				const session = this.history.get(id);
				if (!session) {
					return undefined;
				}
				const bound = this.sessionContext.bindingFor(id)?.projectId;
				const project = (bound ? this.sessionContext.getProject(bound) : undefined) ?? this.sessionContext.projects.find(candidate => sessionBelongsToProject(session, candidate));
				return { project: project?.id, folder: session.workspaceFolder };
			},
		});
	}

	private async follow(link: VoltLink, step: VoltLinkStep): Promise<void> {
		if (step.kind === 'otherComputer') {
			this.tellOtherComputer(link);
			return;
		}
		if (step.kind === 'missing') {
			this.tellMissing(step.what === 'chat'
				? localize('voltLinks.noChat', "This chat is no longer on this computer.")
				: localize('voltLinks.noProject', "The project of this link is not in Volt on this computer."));
			return;
		}
		if (step.kind !== 'open') {
			return;
		}
		if (getLayoutMode(this.layoutService) !== 'agent') {
			await this.commandService.executeCommand(SET_AGENT_LAYOUT_MODE_COMMAND_ID);
		}
		const project = step.reopenFolder
			? this.sessionContext.registerProject(folderUri(step.reopenFolder), step.chat ? this.history.get(step.chat)?.workspaceLabel : undefined)
			: step.project ? this.sessionContext.getProject(step.project) : undefined;
		if (project && step.chat) {
			this.sessionContext.selectProject(project.id);
		}
		if (step.chat) {
			if (link.kind === 'session' && link.turn) {
				requestAgentTurnReveal(step.chat, { turnId: link.turn, find: '', flash: true });
			}
			await this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, step.chat);
		} else if (project && (link.kind === 'project' || project.id !== this.sessionContext.activeProject?.id)) {
			await this.openProject(project);
		}
		switch (link.kind) {
			case 'file':
				return this.openFile(link, step.chat, project);
			case 'artifact':
				return this.openArtifact(link.id, link.version);
			case 'ticket':
				return this.openTicket(link.tracker, link.key);
			case 'pr':
				return this.instantiationService.invokeFunction(openPullRequest, { kind: 'pr', repo: { host: 'github.com', owner: link.owner, name: link.repo }, number: link.number });
			case 'note':
				await this.commandService.executeCommand(OPEN_NOTES_IN_TOOLS_COMMAND_ID, undefined, link.id);
				return;
			case 'automation':
				await this.commandService.executeCommand(OPEN_AUTOMATIONS_IN_TOOLS_COMMAND_ID);
				return;
			case 'memory':
			case 'skill':
				// Both are listed there, by name.
				await this.commandService.executeCommand(OPEN_AGENT_CUSTOMIZE_COMMAND_ID);
				return;
			case 'inbox':
				return this.openInbox();
		}
	}

	private openProject(project: IVoltProjectRecord): Promise<void> {
		return activateAgentProject(this.sessionContext, this.workspace, this.history, this.editorGroups, this.instantiationService, project.root, project.displayName);
	}

	private async openInbox(): Promise<void> {
		await this.commandService.executeCommand(CommandsRegistry.getCommand(OPEN_INBOX_COMMAND_ID) ? OPEN_INBOX_COMMAND_ID : FOCUS_CHAT_LIST_COMMAND_ID);
	}

	private async openFile(link: VoltLink & { readonly kind: 'file' }, chat: string | undefined, project: IVoltProjectRecord | undefined): Promise<void> {
		// A chat in its own worktree has its own copy of the file; a merged worktree is gone, the project is not.
		const worktree = chat ? this.history.get(chat)?.worktreePath : undefined;
		const roots = [worktree ? URI.file(worktree) : undefined, chat ? this.sessionContext.rootFor(chat) : undefined, project?.root];
		for (const root of roots) {
			const resource = root && joinPath(root, link.path);
			const stat = resource && await this.fileService.stat(resource).catch(() => undefined);
			if (resource && stat && !stat.isDirectory) {
				// A line means the text: Markdown otherwise opens as its preview.
				await this.editorService.openEditor({
					resource,
					options: {
						pinned: true,
						...(link.line ? { selection: { startLineNumber: link.line, startColumn: 1, endLineNumber: link.endLine ?? link.line, endColumn: 1 }, override: DEFAULT_EDITOR_ASSOCIATION.id } : {}),
					},
				});
				return;
			}
		}
		this.tellMissing(localize('voltLinks.noFile', "{0} is no longer in this project.", link.path), chat ? undefined : project);
	}

	private async openArtifact(id: string, version: number | undefined): Promise<void> {
		const { artifacts, actions } = this.instantiationService.invokeFunction(accessor => ({ artifacts: accessor.get(IAgentArtifactService), actions: accessor.get(IAgentArtifactActions) }));
		await artifacts.whenReady();
		const artifact = artifacts.get(id);
		const shown = version ? artifact?.versions.find(candidate => candidate.versionNumber === version) : undefined;
		if (!artifact || (version && !shown)) {
			this.tellMissing(artifact
				? localize('voltLinks.noVersion', "Version {0} of {1} was deleted.", version, artifact.name)
				: localize('voltLinks.noArtifact', "This artifact is no longer on this computer."));
			return;
		}
		const chat = artifact.sessionId && this.history.get(artifact.sessionId) ? artifact.sessionId : undefined;
		if (chat) {
			await this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, chat);
		}
		await actions.open(artifact, shown ? { versionId: shown.id } : undefined, chat);
	}

	private async openTicket(tracker: string, key: string): Promise<void> {
		const site = tracker === 'jira'
			? this.instantiationService.invokeFunction(accessor => accessor.get(IAgentTrackerService)).connections.find(connection => connection.provider === 'jira')?.host
			: undefined;
		const ref = voltLinkTicketRef(tracker, key, site);
		if (!ref) {
			this.tellMissing(tracker === 'jira'
				? localize('voltLinks.noJira', "Connect Jira in Volt to open {0}.", key)
				: localize('voltLinks.noTicket', "Volt can't find the ticket {0}.", key));
			return;
		}
		await this.commandService.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref });
	}

	/** One sentence, and somewhere to go instead. */
	private tellMissing(message: string, project = this.sessionContext.activeProject): void {
		const choices: IPromptChoice[] = [
			...(project ? [{ label: localize('voltLinks.openProject', "Open Project"), run: () => void this.openProject(project) }] : []),
			{ label: localize('voltLinks.goToInbox', "Go to Inbox"), run: () => void this.openInbox() },
		];
		this.notificationService.prompt(Severity.Info, message, choices);
	}

	private tellOtherComputer(link: VoltLink): void {
		this.notificationService.prompt(Severity.Info, localize('voltLinks.otherComputer', "This link is for Volt on another computer ({0}).", link.env), [{
			label: localize('voltLinks.openThere', "Open It There"),
			// `?browser`: the page must not hand the link straight back to this Volt.
			run: () => void this.openerService.open(buildVoltOpenUrl(link, voltLinkScheme(this.productService)).replace(VOLT_OPEN_PAGE, `${VOLT_OPEN_PAGE}?browser`), { openExternal: true }),
		}]);
	}
}

/** A chat's saved folder: a path, or a URI for a folder that is not on this disk. */
function folderUri(folder: string): URI {
	return /^[a-z][a-z0-9+.-]+:\/\//i.test(folder) ? URI.parse(folder) : URI.file(folder);
}

registerWorkbenchContribution2(VoltLinkHandler.ID, VoltLinkHandler, WorkbenchPhase.BlockRestore);
