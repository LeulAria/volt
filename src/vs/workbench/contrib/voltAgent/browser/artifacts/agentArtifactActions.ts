/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction, Separator, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { isMacintosh, isWeb, isWindows } from '../../../../../base/common/platform.js';
import { basename, extname, dirname, joinPath } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { currentArtifactVersion, isPageFile, IVoltArtifact, IVoltArtifactVersion, versionFileName, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { isAgentToolEditorOpen, openInAgentTools, openInChatTools, revealAgentToolEditor } from '../workspace/agentSurfaceHost.js';
import { EXPORT_DECK_POWERPOINT_COMMAND_ID, PLAY_PAGE_COMMAND_ID } from './agentPageActions.js';
import { AgentArtifactInput, IArtifactView } from './agentArtifactInput.js';
import { ArtifactGrouping, ArtifactSorting, versionDescription, versionsNewestFirst } from './agentArtifactModel.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { markdownPrintPage } from './artifactPrint.js';
import { copyVoltLink } from '../links/voltLinkActions.js';
import type { AgentOfficeView } from './agentOfficeView.js';
import { IVoltVisualPreviewService } from '../../../../../platform/voltVisualPreview/common/voltVisualPreview.js';

export const IAgentArtifactActions = createDecorator<IAgentArtifactActions>('voltAgentArtifactActions');

export const REVEAL_LABEL = isWindows
	? localize('voltArtifacts.revealWindows', "Reveal in File Explorer")
	: isMacintosh ? localize('voltArtifacts.revealMac', "Reveal in Finder") : localize('voltArtifacts.reveal', "Open Containing Folder");

/** What can be done with an artifact, the same from the sidebar, a chat's card and the preview. */
export interface IAgentArtifactActions {
	readonly _serviceBrand: undefined;
	/** Shows it beside the chat, in the tab it has when it has one. `preserveFocus` leaves the keyboard where it is. */
	open(artifact: IVoltArtifact, view?: IArtifactView, sessionId?: string, preserveFocus?: boolean): Promise<void>;
	/** A web page runs in a browser tab beside the chat; false when its file is gone. */
	play(artifact: IVoltArtifact, sessionId?: string): Promise<boolean>;
	/** A deck saved as a PowerPoint file, which becomes an artifact of its own. */
	exportPowerPoint(artifact: IVoltArtifact): Promise<void>;
	openExternally(version: IVoltArtifactVersion): Promise<void>;
	reveal(artifact: IVoltArtifact): Promise<void>;
	download(artifact: IVoltArtifact, version?: IVoltArtifactVersion): Promise<void>;
	rename(artifact: IVoltArtifact): Promise<void>;
	restore(artifact: IVoltArtifact, version: IVoltArtifactVersion): Promise<boolean>;
	deleteVersion(artifact: IVoltArtifact, version: IVoltArtifactVersion): Promise<boolean>;
	deleteArtifact(artifact: IVoltArtifact): Promise<boolean>;
	/** Opens a copy of an old `.xls` or `.ppt` in the format it can be edited in, made beside it. */
	convert(artifact: IVoltArtifact, view: AgentOfficeView): Promise<void>;
	/** This text as a new file beside the artifact, with a history of its own. */
	saveAsArtifact(artifact: IVoltArtifact, text: string): Promise<void>;
	/** Markdown as a PDF on A4, saved where the user says. */
	printMarkdown(artifact: IVoltArtifact, version: IVoltArtifactVersion, text: string): Promise<void>;
	/** The context menu of an artifact, or of one of its versions. */
	menu(artifact: IVoltArtifact, version: IVoltArtifactVersion | undefined, sessionId?: string): IAction[];
	/** How the list is grouped and sorted. */
	listMenu(): IAction[];
}

class AgentArtifactActions implements IAgentArtifactActions {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IDialogService private readonly dialogService: IDialogService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
	) { }

	/** A web page runs in a browser tab beside the chat, from its own folder: its scripts and pictures are there. False when it is gone. */
	async play(artifact: IVoltArtifact, sessionId?: string): Promise<boolean> {
		return !!await this.commandService.executeCommand<boolean>(PLAY_PAGE_COMMAND_ID, this.artifacts.fileResource(artifact), sessionId, artifact.name);
	}

	/** A deck as a PowerPoint file beside it, listed with the chat's artifacts. */
	async exportPowerPoint(artifact: IVoltArtifact): Promise<void> {
		const target = await this.commandService.executeCommand<URI>(EXPORT_DECK_POWERPOINT_COMMAND_ID, this.artifacts.fileResource(artifact));
		if (target) {
			await this.artifacts.add(target, artifact, localize('voltArtifacts.exportedFrom', "Exported from {0}", artifact.name)).catch(() => undefined);
		}
	}

	async open(artifact: IVoltArtifact, view: IArtifactView = {}, sessionId?: string, preserveFocus = false): Promise<void> {
		if (isPageFile(artifact.name) && !Object.keys(view).length && await this.play(artifact, sessionId)) {
			return;
		}
		const input = this.instantiationService.createInstance(AgentArtifactInput, artifact.id, view, artifact.name);
		const shown = await this.show(input, sessionId, preserveFocus);
		// The tab was open already, on whatever it last showed.
		if (shown && shown !== input) {
			shown.view = { ...view, history: view.history ?? shown.view.history };
			input.dispose();
		}
	}

	private async show(input: AgentArtifactInput, sessionId: string | undefined, preserveFocus: boolean): Promise<AgentArtifactInput | undefined> {
		if (isAgentToolEditorOpen(input) && revealAgentToolEditor(input)) {
			return this.editorService.visibleEditorPanes.map(pane => pane.input).find((open): open is AgentArtifactInput => open instanceof AgentArtifactInput && open.artifactId === input.artifactId) ?? input;
		}
		const options = { pinned: true, preserveFocus };
		const opened = (sessionId ? openInChatTools(input, sessionId, options) : undefined)
			?? openInAgentTools(input, sessionId, options)
			?? this.editorService.openEditor(input, options);
		const pane = await opened;
		return pane?.input instanceof AgentArtifactInput ? pane.input : input;
	}

	async openExternally(version: IVoltArtifactVersion): Promise<void> {
		const artifact = this.artifacts.get(version.artifactId);
		// The current one is the project's own file, so what its app saves lands there.
		const file = artifact?.currentVersionId === version.id ? this.artifacts.fileResource(artifact) : undefined;
		const target = file && await this.fileService.exists(file).catch(() => false) ? file : this.artifacts.versionResource(version);
		await this.openerService.open(target, { openExternal: true });
	}

	async reveal(artifact: IVoltArtifact): Promise<void> {
		const file = this.artifacts.fileResource(artifact);
		if (!await this.fileService.exists(file).catch(() => false)) {
			this.notificationService.info(localize('voltArtifacts.fileGone', "{0} is no longer in the project. Restore a version to bring it back.", artifact.name));
			return;
		}
		await this.commandService.executeCommand('revealFileInOS', file);
	}

	async download(artifact: IVoltArtifact, version = currentArtifactVersion(artifact)): Promise<void> {
		await this.attempt(async () => {
			const name = versionFileName(artifact, version);
			const target = await this.fileDialogService.showSaveDialog({
				title: localize('voltArtifacts.saveTitle', "Download {0}", name),
				defaultUri: joinPath(await this.fileDialogService.defaultFilePath(), name),
				filters: [{ name: extname(this.artifacts.versionResource(version)).slice(1).toUpperCase(), extensions: [extname(this.artifacts.versionResource(version)).slice(1)] }],
			});
			if (target) {
				await this.artifacts.exportVersion(version, target);
			}
		});
	}

	async convert(artifact: IVoltArtifact, view: AgentOfficeView): Promise<void> {
		await this.attempt(async () => {
			const target = await view.convert();
			const made = target && await this.artifacts.add(target, artifact, localize('voltArtifacts.convertedFrom', "Converted from {0}", artifact.name));
			if (made) {
				await this.open(made);
			}
		});
	}

	async saveAsArtifact(artifact: IVoltArtifact, text: string): Promise<void> {
		await this.attempt(async () => {
			const file = this.artifacts.fileResource(artifact);
			const [, name, extension] = /^(.*?)(\.[^.]*)?$/.exec(basename(file))!;
			let target = file;
			for (let n = 2; await this.fileService.exists(target); n++) {
				target = joinPath(dirname(file), `${name} ${n}${extension ?? ''}`);
			}
			await this.fileService.writeFile(target, VSBuffer.fromString(text));
			const made = await this.artifacts.add(target, artifact, localize('voltArtifacts.savedFrom', "Saved from {0}", artifact.name));
			if (made) {
				await this.open(made);
			}
		});
	}

	async printMarkdown(artifact: IVoltArtifact, version: IVoltArtifactVersion, text: string): Promise<void> {
		await this.attempt(async () => {
			const printer = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltVisualPreviewService));
			if (!printer) {
				throw new Error(localize('voltArtifacts.noPrinter', "Printing as PDF needs the Volt desktop app."));
			}
			const name = `${versionFileName(artifact, version).replace(/\.[^.]+$/, '')}.pdf`;
			const target = await this.fileDialogService.showSaveDialog({
				title: localize('voltArtifacts.printTitle', "Print as PDF"),
				defaultUri: joinPath(await this.fileDialogService.defaultFilePath(), name),
				filters: [{ name: 'PDF', extensions: ['pdf'] }],
			});
			if (target) {
				const data = await printer.printPdf({ title: artifact.name, flow: true, pages: [{ html: markdownPrintPage(text, artifact.name, dirname(this.artifacts.fileResource(artifact))), width: 794, height: 1123 }] });
				await this.fileService.writeFile(target, data);
			}
		});
	}

	async rename(artifact: IVoltArtifact): Promise<void> {
		const dot = artifact.name.lastIndexOf('.');
		const name = await this.quickInputService.input({
			title: localize('voltArtifacts.renameTitle', "Rename Artifact"),
			prompt: localize('voltArtifacts.renamePrompt', "Renames the file in the project. Its versions stay with it."),
			value: artifact.name,
			valueSelection: [0, dot > 0 ? dot : artifact.name.length],
			validateInput: async value => value.trim() ? undefined : localize('voltArtifacts.nameRequired', "Write a name."),
		});
		if (name && name !== artifact.name) {
			await this.attempt(() => this.artifacts.rename(artifact.id, name));
		}
	}

	restore(artifact: IVoltArtifact, version: IVoltArtifactVersion): Promise<boolean> {
		// Nothing is lost: what is current now stays in the history, so there is nothing to confirm.
		return this.attempt(() => this.artifacts.restore(artifact.id, version.id));
	}

	async deleteVersion(artifact: IVoltArtifact, version: IVoltArtifactVersion): Promise<boolean> {
		const { confirmed } = await this.dialogService.confirm({
			type: 'warning',
			message: localize('voltArtifacts.deleteVersionMessage', "Delete {0} of {1}?", versionLabel(version), artifact.name),
			detail: localize('voltArtifacts.deleteVersionDetail', "\"{0}\" is deleted for good. The file and its other versions are not affected.", versionDescription(artifact, version)),
			primaryButton: localize('voltArtifacts.deleteVersionButton', "Delete Version"),
		});
		return confirmed && this.attempt(() => this.artifacts.deleteVersion(artifact.id, version.id));
	}

	async deleteArtifact(artifact: IVoltArtifact): Promise<boolean> {
		const file = this.artifacts.fileResource(artifact);
		const onDisk = await this.fileService.exists(file).catch(() => false);
		const { confirmed, checkboxChecked } = await this.dialogService.confirm({
			type: 'warning',
			message: localize('voltArtifacts.deleteMessage', "Delete {0} and its history?", artifact.name),
			detail: artifact.versions.length === 1
				? localize('voltArtifacts.deleteDetailOne', "Its stored version is deleted for good.")
				: localize('voltArtifacts.deleteDetail', "All {0} versions are deleted for good.", artifact.versions.length),
			primaryButton: localize('voltArtifacts.deleteButton', "Delete"),
			...(onDisk ? { checkbox: { label: localize('voltArtifacts.deleteFile', "Also move the file to the Trash"), checked: false } } : {}),
		});
		return confirmed && this.attempt(async () => {
			if (checkboxChecked && onDisk) {
				// First, so a file that cannot be moved leaves the history whole.
				await this.fileService.del(file, { useTrash: this.fileService.hasCapability(file, FileSystemProviderCapabilities.Trash) });
			}
			await this.artifacts.deleteArtifact(artifact.id);
		});
	}

	menu(artifact: IVoltArtifact, version: IVoltArtifactVersion | undefined, sessionId?: string): IAction[] {
		const current = currentArtifactVersion(artifact);
		const open = (view: IArtifactView) => this.open(artifact, view, sessionId);
		if (version) {
			const older = version.id !== current.id;
			return Separator.join(
				[
					toAction({ id: 'volt.artifacts.openVersion', label: localize('voltArtifacts.menu.open', "Open"), run: () => open(older ? { versionId: version.id } : {}) }),
					...(older ? [toAction({ id: 'volt.artifacts.compare', label: localize('voltArtifacts.menu.compareCurrent', "Compare with Current"), run: () => open({ compareWith: version.id }) })] : []),
				],
				[toAction({ id: 'volt.artifacts.downloadVersion', label: localize('voltArtifacts.menu.download', "Download"), run: () => this.download(artifact, version) })],
				older ? [
					toAction({ id: 'volt.artifacts.restoreVersion', label: localize('voltArtifacts.menu.restore', "Restore This Version"), run: () => this.restore(artifact, version) }),
					toAction({ id: 'volt.artifacts.deleteVersion', label: localize('voltArtifacts.menu.deleteVersion', "Delete Version"), run: () => this.deleteVersion(artifact, version) }),
				] : [],
			);
		}
		const earlier = versionsNewestFirst(artifact).filter(candidate => candidate.id !== current.id);
		const versionMenu = (id: string, label: string, run: (candidate: IVoltArtifactVersion) => unknown) => earlier.length
			? [new SubmenuAction(id, label, earlier.map(candidate => toAction({ id: `${id}.${candidate.id}`, label: `${versionLabel(candidate)}  ${versionDescription(artifact, candidate)}`, run: () => run(candidate) })))]
			: [];
		const page = isPageFile(artifact.name);
		return Separator.join(
			[
				page
					? toAction({ id: 'volt.artifacts.play', label: localize('voltArtifacts.menu.play', "Play"), run: () => this.play(artifact, sessionId) })
					: toAction({ id: 'volt.artifacts.open', label: localize('voltArtifacts.menu.open', "Open"), run: () => open({}) }),
				toAction({ id: 'volt.artifacts.history', label: localize('voltArtifacts.menu.history', "View Version History"), run: () => open({ history: true }) }),
			],
			page && !isWeb ? [toAction({ id: 'volt.artifacts.exportPowerPoint', label: localize('voltArtifacts.menu.exportPowerPoint', "Export as PowerPoint"), run: () => this.exportPowerPoint(artifact) })] : [],
			[
				...(isWeb ? [] : [toAction({ id: 'volt.artifacts.reveal', label: REVEAL_LABEL, run: () => this.reveal(artifact) })]),
				toAction({ id: 'volt.artifacts.download', label: localize('voltArtifacts.menu.download', "Download"), run: () => this.download(artifact) }),
				toAction({ id: 'volt.artifacts.copyLink', label: localize('voltArtifacts.menu.copyLink', "Copy Link"), run: () => this.instantiationService.invokeFunction(copyVoltLink, { kind: 'artifact', id: artifact.id }) }),
				toAction({ id: 'volt.artifacts.rename', label: localize('voltArtifacts.menu.rename', "Rename"), run: () => this.rename(artifact) }),
			],
			[
				...versionMenu('volt.artifacts.restore', localize('voltArtifacts.menu.restoreVersion', "Restore Version"), candidate => this.restore(artifact, candidate)),
				...versionMenu('volt.artifacts.deleteOne', localize('voltArtifacts.menu.deleteVersion', "Delete Version"), candidate => this.deleteVersion(artifact, candidate)),
			],
			[toAction({ id: 'volt.artifacts.delete', label: localize('voltArtifacts.menu.delete', "Delete Artifact"), run: () => this.deleteArtifact(artifact) })],
		);
	}

	listMenu(): IAction[] {
		const group = (id: ArtifactGrouping, label: string) => toAction({ id: `volt.artifacts.group.${id}`, label, checked: this.artifacts.grouping === id, run: () => this.artifacts.setGrouping(id) });
		const sort = (id: ArtifactSorting, label: string) => toAction({ id: `volt.artifacts.sort.${id}`, label, checked: this.artifacts.sorting === id, run: () => this.artifacts.setSorting(id) });
		return Separator.join(
			[
				group('folder', localize('voltArtifacts.group.folder', "Group by Folder")),
				group('type', localize('voltArtifacts.group.type', "Group by Type")),
				group('none', localize('voltArtifacts.group.none', "Flat List")),
			],
			[
				sort('modified', localize('voltArtifacts.sort.modified', "Sort by Last Changed")),
				sort('name', localize('voltArtifacts.sort.name', "Sort by Name")),
				sort('type', localize('voltArtifacts.sort.type', "Sort by Type")),
			],
		);
	}

	/** Runs `work`, saying why when it fails. */
	private async attempt(work: () => Promise<unknown>): Promise<boolean> {
		try {
			await work();
			return true;
		} catch (err) {
			this.notificationService.error(err instanceof Error ? err.message : String(err));
			return false;
		}
	}
}

registerSingleton(IAgentArtifactActions, AgentArtifactActions, InstantiationType.Delayed);
