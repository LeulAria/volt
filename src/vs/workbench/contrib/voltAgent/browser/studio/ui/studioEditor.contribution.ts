/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { URI, UriComponents } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../../browser/editor.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../../common/editor.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { STUDIO_HUMAN } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { shownAgentChat } from '../../editor/agentShownChat.js';
import { openMediaTab } from '../../mediaInspect/mediaTabChat.js';
import { agentToolsSessionOnScreen } from '../../workspace/agentSurfaceHost.js';
import { IAgentStudioService } from '../agentStudio.js';
import { StudioEditor } from './studioEditor.js';
import { isStudioResource, STUDIO_EDITOR_GLOB, STUDIO_EDITOR_ID, StudioEditorInput, StudioEditorInputSerializer } from './studioEditorInput.js';

/** Opens (or shows) a `.voltstudio` project in Volt Studio: a URI or a path, and optionally the chat to open it beside. */
export const VOLT_STUDIO_OPEN_COMMAND_ID = 'volt.studio.open';
/** Makes a Studio project from media files (URIs or paths) and opens it; optionally the chat to open it beside. */
export const VOLT_STUDIO_NEW_FROM_MEDIA_COMMAND_ID = 'volt.studio.newFromMedia';

type Target = URI | UriComponents | string;

function toUri(target: Target): URI {
	return typeof target === 'string' ? (/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? URI.parse(target) : URI.file(target)) : URI.revive(target);
}

/**
 * Shows a project's Studio tab beside a chat (never over it): the tab already open, else a new one
 * in `chatId`'s right panel, else in the panel of the chat on screen; a window with no chat gets a
 * normal editor.
 */
export async function openStudio(accessor: ServicesAccessor, target: Target, where?: string | { readonly chatId?: string; readonly preserveFocus?: boolean }): Promise<boolean> {
	// A chat id, or (from the studio_open tool) the chat and whether the tab may take the focus.
	const chatId = typeof where === 'string' ? where : where?.chatId;
	const preserveFocus = typeof where === 'object' && !!where?.preserveFocus;
	const editorService = accessor.get(IEditorService);
	const instantiationService = accessor.get(IInstantiationService);
	const resource = toUri(target);
	if (!isStudioResource(resource)) {
		return false;
	}
	const chat = chatId ?? agentToolsSessionOnScreen() ?? shownAgentChat();
	const pane = await openMediaTab(editorService, instantiationService.createInstance(StudioEditorInput, resource), STUDIO_EDITOR_ID, chat, preserveFocus ? { preserveFocus: true } : undefined);
	return !!pane;
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(StudioEditor, STUDIO_EDITOR_ID, localize('voltStudio.label', "Volt Studio")),
	[new SyncDescriptor(StudioEditorInput)]
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
	StudioEditorInput.ID,
	StudioEditorInputSerializer
);

/** `.voltstudio` files open in Volt Studio (the JSON stays one "Reopen Editor With..." away). */
class StudioEditorResolverContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltStudioEditorResolver';

	constructor(
		@IEditorResolverService editorResolverService: IEditorResolverService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(editorResolverService.registerEditor(
			STUDIO_EDITOR_GLOB,
			{
				id: STUDIO_EDITOR_ID,
				label: localize('voltStudio.label', "Volt Studio"),
				detail: localize('voltStudio.detail', "Edits the project on a multitrack timeline"),
				priority: RegisteredEditorPriority.default,
			},
			{ canSupportResource: resource => isStudioResource(resource), singlePerResource: false },
			{
				createEditorInput: ({ resource, options }) => ({
					editor: instantiationService.createInstance(StudioEditorInput, resource),
					options,
				}),
			},
		));
	}
}

registerWorkbenchContribution2(StudioEditorResolverContribution.ID, StudioEditorResolverContribution, WorkbenchPhase.BlockStartup);

CommandsRegistry.registerCommand({
	id: VOLT_STUDIO_OPEN_COMMAND_ID,
	visibility: 'internal',
	metadata: {
		description: localize('voltStudio.openCommand', "Open a Volt Studio project"),
		args: [
			{ name: 'resource', description: localize('voltStudio.openCommand.resource', "The project file's URI or path") },
			{ name: 'chatId', description: localize('voltStudio.openCommand.chat', "The chat to open it beside (default: the chat on screen)"), isOptional: true },
		],
	},
	handler: (accessor: ServicesAccessor, target: Target, where?: string | { readonly chatId?: string; readonly preserveFocus?: boolean }) => openStudio(accessor, target, where),
});

CommandsRegistry.registerCommand({
	id: VOLT_STUDIO_NEW_FROM_MEDIA_COMMAND_ID,
	visibility: 'internal',
	metadata: {
		description: localize('voltStudio.newCommand', "Make a Volt Studio project from media files and open it"),
		args: [
			{ name: 'media', description: localize('voltStudio.newCommand.media', "The media files: URIs or paths") },
			{ name: 'chatId', description: localize('voltStudio.openCommand.chat', "The chat to open it beside (default: the chat on screen)"), isOptional: true },
		],
	},
	handler: async (accessor: ServicesAccessor, media: Target | readonly Target[], chatId?: string): Promise<URI | undefined> => {
		const studio = accessor.get(IAgentStudioService);
		const notificationService = accessor.get(INotificationService);
		const instantiationService = accessor.get(IInstantiationService);
		const files = (Array.isArray(media) ? media : [media]).filter(item => !!item).map(item => toUri(item as Target));
		if (!files.length) {
			return undefined;
		}
		try {
			const project = await studio.create(files, { actor: STUDIO_HUMAN });
			await instantiationService.invokeFunction(openStudio, project, chatId);
			return project;
		} catch (err) {
			notificationService.warn(localize('voltStudio.newFailed', "Could not make a Studio project: {0}", err instanceof Error ? err.message : String(err)));
			return undefined;
		}
	},
});
