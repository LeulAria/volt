/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, Dimension } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { NOTES_EDITOR_ID, NotesEditorInput } from './notesInput.js';
import { NotesPage } from './notesPage.js';

/** The Notes tab: the window's page in place of the chat, or a tab beside one. */
export class NotesEditor extends EditorPane {

	static readonly ID = NOTES_EDITOR_ID;

	private page: NotesPage | undefined;
	private container: HTMLElement | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(NotesEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		const container = this.container = append(parent, $('.vn-editor'));
		this.page = this._register(this.instantiationService.createInstance(NotesPage, container, {
			onDidOpenNote: (noteId: string) => {
				if (this.input instanceof NotesEditorInput) {
					this.input.noteId = noteId;
				}
			},
		}));
	}

	override async setInput(input: NotesEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested) {
			await this.page?.show(input.noteId);
		}
	}

	/** Shows another note in the open tab. */
	async openNote(noteId: string): Promise<void> {
		await this.page?.show(noteId);
	}

	async newNote(): Promise<void> {
		await this.page?.createAndOpen();
	}

	override layout(dimension: Dimension): void {
		if (this.container) {
			this.container.style.width = `${dimension.width}px`;
			this.container.style.height = `${dimension.height}px`;
		}
		this.page?.layout(dimension.width, dimension.height);
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.page?.setVisible(visible);
	}

	override focus(): void {
		super.focus();
		this.page?.focus();
	}
}
