/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, dirname, isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

export const PDF_EDITOR_ID = 'workbench.editor.voltPdf';
export const PDF_EDITOR_INPUT_ID = 'workbench.input.voltPdf';

/** The viewer shows files on this machine's disk only: the page is loaded from a `file:` URL. */
export function isPdfViewerResource(resource: URI): boolean {
	return resource.scheme === Schemas.file && /\.pdf$/i.test(resource.path);
}

/**
 * The `file:` URL Chromium loads for a file on disk. Every path segment is percent-encoded, so a
 * `#`, `?` or `%` in a file name stays part of the name; a Windows drive letter keeps its colon.
 */
export function pdfFileUrl(resource: URI): string {
	const path = resource.path.split('/').map(segment => encodeURIComponent(segment)).join('/').replace(/^\/([A-Za-z])%3A\//, '/$1:/');
	// A fragment is for the viewer (`navpanes=0`): a `#` in a file's name is in its path.
	return `file://${resource.authority}${path}${resource.fragment ? `#${resource.fragment}` : ''}`;
}

/** A PDF file shown by Chromium's own PDF viewer in an editor tab. Read-only: nothing to save. */
export class PdfEditorInput extends EditorInput {

	static readonly ID = PDF_EDITOR_INPUT_ID;

	constructor(
		readonly resource: URI,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();
		this._register(this.labelService.onDidChangeFormatters(() => this._onDidChangeLabel.fire()));
	}

	override get typeId(): string {
		return PdfEditorInput.ID;
	}

	override get editorId(): string {
		return PDF_EDITOR_ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Readonly;
	}

	override getName(): string {
		return basename(this.resource);
	}

	override getIcon(): ThemeIcon {
		return Codicon.filePdf;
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
		return other instanceof PdfEditorInput && isEqual(other.resource, this.resource);
	}

	override toUntyped(): IUntypedEditorInput {
		return { resource: this.resource, options: { override: PDF_EDITOR_ID } };
	}
}

export class PdfEditorInputSerializer implements IEditorSerializer {

	canSerialize(editor: EditorInput): boolean {
		return editor instanceof PdfEditorInput;
	}

	serialize(editor: EditorInput): string | undefined {
		return editor instanceof PdfEditorInput ? JSON.stringify({ resource: editor.resource.toJSON() }) : undefined;
	}

	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput | undefined {
		try {
			const data = JSON.parse(raw) as { resource?: unknown };
			if (!data.resource) {
				return undefined;
			}
			const resource = URI.revive(data.resource as URI);
			return isPdfViewerResource(resource) ? instantiationService.createInstance(PdfEditorInput, resource) : undefined;
		} catch {
			return undefined;
		}
	}
}
