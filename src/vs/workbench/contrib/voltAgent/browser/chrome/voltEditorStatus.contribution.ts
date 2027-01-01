/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/voltEditorStatus.css';
import { getWindowById } from '../../../../../base/browser/dom.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { NO_FILE_EDITOR_CLASS, showsEditorStatus } from './voltEditorStatus.js';

/**
 * Follows one editor part's active editor (the main window's, or an auxiliary window's own) and
 * marks its window's workbench while that is no file (see {@link showsEditorStatus}).
 *
 * The entries stay VS Code's: editorStatus.ts still makes and updates them. They are hidden with a
 * class, not with `IStatusbarService.updateEntryVisibility`: that call writes the user's own list
 * of hidden entries (`workbench.statusbar.hidden`, kept in the profile and synced), so showing one
 * again would undo an entry the user hid themselves, and a window closed while the chat had focus
 * would leave them hidden everywhere.
 */
class EditorStatusVisibility extends Disposable {

	constructor(
		private readonly container: HTMLElement,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super();
		const paneListener = this._register(new MutableDisposable());
		const update = () => {
			const pane = this.editorService.activeEditorPane;
			this.container.classList.toggle(NO_FILE_EDITOR_CLASS, !showsEditorStatus(pane));
			// A pane may get its editor after it became active (a diff that loads its two sides).
			paneListener.value = pane?.onDidChangeControl(() => this.container.classList.toggle(NO_FILE_EDITOR_CLASS, !showsEditorStatus(pane)));
		};
		this._register(this.editorService.onDidActiveEditorChange(update));
		this._register(toDisposable(() => this.container.classList.remove(NO_FILE_EDITOR_CLASS)));
		update();
	}
}

/** One follower per editor part, as VS Code's own editor status has (`EditorStatusContribution`). */
export class VoltEditorStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltEditorStatus';

	constructor(
		@IEditorGroupsService private readonly editorGroupService: IEditorGroupsService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
	) {
		super();
		for (const part of editorGroupService.parts) {
			this.follow(part);
		}
		this._register(editorGroupService.onDidCreateAuxiliaryEditorPart(part => this.follow(part)));
	}

	private follow(part: IEditorPart): void {
		const targetWindow = getWindowById(part.windowId, true).window;
		const disposables = new DisposableStore();
		this._register(disposables);
		Event.once(part.onWillDispose)(() => {
			disposables.dispose();
			this._store.delete(disposables);
		});
		const scoped = this.editorGroupService.getScopedInstantiationService(part);
		disposables.add(scoped.createInstance(EditorStatusVisibility, this.layoutService.getContainer(targetWindow)));
	}
}

registerWorkbenchContribution2(VoltEditorStatusContribution.ID, VoltEditorStatusContribution, WorkbenchPhase.AfterRestored);
