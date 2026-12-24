/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { PdfEditor } from './pdfEditor.js';
import { isPdfViewerResource, PDF_EDITOR_ID, PdfEditorInput, PdfEditorInputSerializer } from './pdfEditorInput.js';

/** Opens a PDF file in Volt's PDF viewer: `volt.pdf.open` with a URI or a file path. */
export const VOLT_PDF_OPEN_COMMAND_ID = 'volt.pdf.open';

/**
 * Opens a PDF on this computer's disk in the PDF viewer, as a pinned editor tab. Returns false when
 * the resource is not one the viewer shows (not a `file:` resource, or not a `.pdf`).
 */
export async function openPdf(editorService: IEditorService, target: URI | UriComponents | string): Promise<boolean> {
	let resource: URI;
	if (typeof target === 'string') {
		resource = /^file:/i.test(target) ? URI.parse(target) : URI.file(target);
	} else {
		resource = URI.revive(target);
	}
	if (!isPdfViewerResource(resource)) {
		return false;
	}
	await editorService.openEditor({ resource, options: { override: PDF_EDITOR_ID, pinned: true } });
	return true;
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(PdfEditor, PDF_EDITOR_ID, localize('voltPdf.label', "PDF")),
	[new SyncDescriptor(PdfEditorInput)]
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
	PdfEditorInput.ID,
	PdfEditorInputSerializer
);

class PdfEditorResolverContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltPdfEditorResolver';

	constructor(
		@IEditorResolverService editorResolverService: IEditorResolverService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		if (isWeb) {
			// A browser tab has no `<webview>` and no `file:` access: PDFs keep the default handling.
			return;
		}
		this._register(editorResolverService.registerEditor(
			'*.{pdf,PDF,Pdf}',
			{
				id: PDF_EDITOR_ID,
				label: localize('voltPdf.label', "PDF"),
				detail: localize('voltPdf.detail', "Shows the PDF in an editor tab"),
				priority: RegisteredEditorPriority.default,
			},
			{ canSupportResource: resource => isPdfViewerResource(resource), singlePerResource: false },
			{
				createEditorInput: ({ resource, options }) => ({
					editor: instantiationService.createInstance(PdfEditorInput, resource),
					options,
				}),
			},
		));
	}
}

registerWorkbenchContribution2(PdfEditorResolverContribution.ID, PdfEditorResolverContribution, WorkbenchPhase.BlockStartup);

CommandsRegistry.registerCommand({
	id: VOLT_PDF_OPEN_COMMAND_ID,
	visibility: 'internal',
	metadata: {
		description: localize('voltPdf.open', "Open a PDF file in the PDF viewer"),
		args: [{ name: 'resource', description: localize('voltPdf.open.resource', "The file's URI or path") }],
	},
	handler: (accessor: ServicesAccessor, target: URI | UriComponents | string) => openPdf(accessor.get(IEditorService), target),
});
