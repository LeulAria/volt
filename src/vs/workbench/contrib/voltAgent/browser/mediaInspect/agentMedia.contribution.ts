/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// media_inspect: the agents' way to look into a video, a PDF or an image.
import './agentMediaInspect.js';
// The video tab's edits, and the agents' video_* tools.
import './agentVideoEdit.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { VideoEditor } from './videoEditor.js';
import { isVideoEditorResource, VIDEO_EDITOR_GLOB, VIDEO_EDITOR_ID, VideoEditorInput, VideoEditorInputSerializer } from './videoEditorInput.js';

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(VideoEditor, VIDEO_EDITOR_ID, localize('voltVideo.label', "Video")),
	[new SyncDescriptor(VideoEditorInput)]
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
	VideoEditorInput.ID,
	VideoEditorInputSerializer
);

/**
 * Video files open in Volt's video tab: a player with frame stepping and an in/out range, whose
 * frames and clips go to the chat. `default` priority puts it ahead of the built-in media preview
 * (`builtin`), which stays under "Reopen Editor With...".
 */
class VideoEditorResolverContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltVideoEditorResolver';

	constructor(
		@IEditorResolverService editorResolverService: IEditorResolverService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(editorResolverService.registerEditor(
			VIDEO_EDITOR_GLOB,
			{
				id: VIDEO_EDITOR_ID,
				label: localize('voltVideo.label', "Video"),
				detail: localize('voltVideo.detail', "Plays the video; frames and clips can be added to the chat"),
				priority: RegisteredEditorPriority.default,
			},
			{ canSupportResource: resource => isVideoEditorResource(resource), singlePerResource: false },
			{
				createEditorInput: ({ resource, options }) => ({
					editor: instantiationService.createInstance(VideoEditorInput, resource, 'play'),
					options,
				}),
			},
		));
	}
}

registerWorkbenchContribution2(VideoEditorResolverContribution.ID, VideoEditorResolverContribution, WorkbenchPhase.BlockStartup);
