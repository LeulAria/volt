/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../../base/common/codicons.js';
import { basename, dirname, isEqual } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../../common/editor.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { STUDIO_FILE_EXTENSION } from '../../../../../services/voltRuntime/common/studio/studioProject.js';

export const STUDIO_EDITOR_ID = 'workbench.editor.voltStudio';
export const STUDIO_EDITOR_INPUT_ID = 'workbench.input.voltStudio';
export const STUDIO_EDITOR_GLOB = `*${STUDIO_FILE_EXTENSION}`;

export function isStudioResource(resource: URI): boolean {
	return resource.path.toLowerCase().endsWith(STUDIO_FILE_EXTENSION);
}

/**
 * A `.voltstudio` project in Volt Studio. Nothing to save from the tab: every change is written to
 * the file by the Studio service as it is made.
 */
export class StudioEditorInput extends EditorInput {

	static readonly ID = STUDIO_EDITOR_INPUT_ID;

	constructor(
		readonly resource: URI,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();
		this._register(this.labelService.onDidChangeFormatters(() => this._onDidChangeLabel.fire()));
	}

	override get typeId(): string {
		return StudioEditorInput.ID;
	}

	override get editorId(): string {
		return STUDIO_EDITOR_ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Readonly;
	}

	override getName(): string {
		return basename(this.resource).replace(/\.voltstudio$/i, '');
	}

	override getIcon(): ThemeIcon {
		return Codicon.layers;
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
		return other instanceof StudioEditorInput && isEqual(other.resource, this.resource);
	}

	override toUntyped(): IUntypedEditorInput {
		return { resource: this.resource, options: { override: STUDIO_EDITOR_ID } };
	}
}

export class StudioEditorInputSerializer implements IEditorSerializer {

	canSerialize(editor: EditorInput): boolean {
		return editor instanceof StudioEditorInput;
	}

	serialize(editor: EditorInput): string | undefined {
		return editor instanceof StudioEditorInput ? JSON.stringify({ resource: editor.resource.toJSON() }) : undefined;
	}

	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput | undefined {
		try {
			const data = JSON.parse(raw) as { resource?: unknown };
			if (!data.resource) {
				return undefined;
			}
			const resource = URI.revive(data.resource as URI);
			return isStudioResource(resource) ? instantiationService.createInstance(StudioEditorInput, resource) : undefined;
		} catch {
			return undefined;
		}
	}
}
