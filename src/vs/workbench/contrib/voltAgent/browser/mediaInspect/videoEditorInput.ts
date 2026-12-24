/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { basename, dirname, isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

export const VIDEO_EDITOR_ID = 'workbench.editor.voltVideo';
export const VIDEO_EDITOR_INPUT_ID = 'workbench.input.voltVideo';

/** The files the video tab opens. */
export const VIDEO_EDITOR_GLOB = '*.{mp4,mov,webm,m4v,MP4,MOV,WEBM,M4V}';

const VIDEO_MIMES: Readonly<Record<string, string>> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };

export function videoEditorMime(resource: URI): string | undefined {
	const ext = /\.([a-z0-9]+)$/i.exec(resource.path)?.[1].toLowerCase();
	return ext ? VIDEO_MIMES[ext] : undefined;
}

export function isVideoEditorResource(resource: URI): boolean {
	return videoEditorMime(resource) !== undefined;
}

/**
 * `play`: a plain player, as a video opened from the chat or the file tree shows. `edit`: the
 * timeline editor, when the user asks for it or an agent edits the video.
 */
export type VideoEditorMode = 'play' | 'edit';

/** A video file in Volt's video tab. Read-only: frames and clips go to the chat, the file stays as it is. */
export class VideoEditorInput extends EditorInput {

	static readonly ID = VIDEO_EDITOR_INPUT_ID;

	private readonly _onDidChangeMode = this._register(new Emitter<VideoEditorMode>());
	readonly onDidChangeMode: Event<VideoEditorMode> = this._onDidChangeMode.event;
	private _mode: VideoEditorMode;

	constructor(
		readonly resource: URI,
		mode: VideoEditorMode | undefined,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();
		this._mode = mode ?? 'play';
		this._register(this.labelService.onDidChangeFormatters(() => this._onDidChangeLabel.fire()));
	}

	get mode(): VideoEditorMode {
		return this._mode;
	}

	set mode(mode: VideoEditorMode) {
		if (mode !== this._mode) {
			this._mode = mode;
			this._onDidChangeMode.fire(mode);
		}
	}

	override get typeId(): string {
		return VideoEditorInput.ID;
	}

	override get editorId(): string {
		return VIDEO_EDITOR_ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Readonly;
	}

	override getName(): string {
		return basename(this.resource);
	}

	override getIcon(): ThemeIcon {
		return Codicon.deviceCameraVideo;
	}

	override getDescription(verbosity?: Verbosity): string | undefined {
		const folder = dirname(this.resource);
		switch (verbosity) {
			case Verbosity.SHORT:
				return basename(folder);
			case Verbosity.LONG:
				return this.labelService.getUriLabel(folder);
			default:
				return this.labelService.getUriLabel(folder, { relative: true });
		}
	}

	override getTitle(verbosity?: Verbosity): string {
		return verbosity === Verbosity.LONG ? this.labelService.getUriLabel(this.resource) : this.getName();
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		if (super.matches(other)) {
			return true;
		}
		return other instanceof VideoEditorInput && isEqual(other.resource, this.resource);
	}

	override toUntyped(): IUntypedEditorInput {
		return { resource: this.resource, options: { override: VIDEO_EDITOR_ID } };
	}
}

export class VideoEditorInputSerializer implements IEditorSerializer {

	canSerialize(editor: EditorInput): boolean {
		return editor instanceof VideoEditorInput;
	}

	serialize(editor: EditorInput): string | undefined {
		return editor instanceof VideoEditorInput ? JSON.stringify({ resource: editor.resource.toJSON(), mode: editor.mode }) : undefined;
	}

	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput | undefined {
		try {
			const data = JSON.parse(raw) as { resource?: unknown; mode?: unknown };
			if (!data.resource) {
				return undefined;
			}
			const resource = URI.revive(data.resource as URI);
			const mode: VideoEditorMode = data.mode === 'edit' ? 'edit' : 'play';
			return isVideoEditorResource(resource) ? instantiationService.createInstance(VideoEditorInput, resource, mode) : undefined;
		} catch {
			return undefined;
		}
	}
}
