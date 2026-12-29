/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventHelper } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { equals } from '../../../../base/common/arrays.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { assetName, IVoltProjectSpace, IVoltProjectSpacesService, MAX_SPACE_HANDLE, MAX_SPACE_NAME, normalizeHandle } from '../../../services/voltRuntime/common/projectSpaces.js';
import { canonicalProjectRoot, IVoltSessionContextService } from '../../../services/voltRuntime/common/sessionContext.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';

const ROW_HEIGHT = 44;
/** Rows shown before the list scrolls. */
const VISIBLE_ROWS = 6;

interface ISpaceRow {
	readonly kind: 'default' | 'folder' | 'asset';
	readonly uri: URI;
	readonly name: string;
	readonly path: string;
}

function kindLabel(kind: ISpaceRow['kind']): string {
	switch (kind) {
		case 'default': return localize('voltProjectSpace.default', "Default");
		case 'folder': return localize('voltProjectSpace.folder', "Folder");
		case 'asset': return localize('voltProjectSpace.asset', "Asset");
	}
}

class SpaceRowDelegate implements IListVirtualDelegate<ISpaceRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return SpaceRowRenderer.TEMPLATE_ID;
	}
}

interface ISpaceRowTemplate {
	readonly name: HTMLElement;
	readonly path: HTMLElement;
	readonly kind: HTMLElement;
	readonly remove: HTMLElement;
	readonly store: DisposableStore;
}

class SpaceRowRenderer implements IListRenderer<ISpaceRow, ISpaceRowTemplate> {
	static readonly TEMPLATE_ID = 'voltProjectSpaceRow';
	readonly templateId = SpaceRowRenderer.TEMPLATE_ID;

	constructor(private readonly onRemove: (row: ISpaceRow) => void) { }

	renderTemplate(container: HTMLElement): ISpaceRowTemplate {
		const row = append(container, $('.volt-project-space-row'));
		const copy = append(row, $('.copy'));
		const name = append(copy, $('.name'));
		const path = append(copy, $('.path'));
		const kind = append(row, $('span.kind'));
		// A span, not a button: the row is the list's.
		const remove = append(row, $('span.remove'));
		remove.setAttribute('role', 'button');
		remove.appendChild(renderIcon(Codicon.close));
		return { name, path, kind, remove, store: new DisposableStore() };
	}

	renderElement(row: ISpaceRow, _index: number, template: ISpaceRowTemplate): void {
		template.store.clear();
		template.name.textContent = row.name;
		template.path.textContent = row.path;
		template.path.title = row.path;
		template.kind.textContent = kindLabel(row.kind);
		const removable = row.kind !== 'default';
		template.remove.classList.toggle('hidden', !removable);
		if (!removable) {
			return;
		}
		template.remove.setAttribute('aria-label', localize('voltProjectSpace.remove', "Remove {0}", row.name));
		for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
			template.store.add(addDisposableListener(template.remove, type, e => EventHelper.stop(e, true)));
		}
		template.store.add(addDisposableListener(template.remove, 'click', e => {
			EventHelper.stop(e, true);
			this.onRemove(row);
		}));
	}

	disposeTemplate(template: ISpaceRowTemplate): void {
		template.store.dispose();
	}
}

/** Project Settings' "Folders and Assets": the project's name, its `#handle`, and what its chats may read besides the default folder. */
export class ProjectSpaceSection extends Disposable {

	private readonly name: HTMLInputElement;
	private readonly handle: HTMLInputElement;
	private readonly error: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly list: WorkbenchList<ISpaceRow>;
	/** The folders after the default one, and the assets, as edited here; kept with {@link save}. */
	private folders: URI[];
	private assets: URI[];

	constructor(
		parent: HTMLElement,
		private readonly space: IVoltProjectSpace,
		private readonly root: URI,
		@IInstantiationService instantiationService: IInstantiationService,
		@IVoltProjectSpacesService private readonly projectSpaces: IVoltProjectSpacesService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();
		this.folders = this.savedFolders();
		this.assets = [...space.assets];

		append(parent, $('.volt-setup-section')).textContent = localize('voltProjectSpace.title', "Folders and Assets");
		const group = append(parent, $('.volt-project-settings-group.volt-project-space'));
		this.name = this.field(group, localize('voltProjectSpace.name', "Name"), undefined, space.name, MAX_SPACE_NAME);
		this.handle = this.field(group, localize('voltProjectSpace.handle', "Handle"), localize('voltProjectSpace.handleDesc', "Type # and the handle to name this project in a message."), `#${space.handle}`, MAX_SPACE_HANDLE + 1);

		this.listHost = append(group, $('.volt-project-space-list'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<ISpaceRow>, 'VoltProjectSpace', this.listHost, new SpaceRowDelegate(), [new SpaceRowRenderer(row => this.remove(row))], {
			identityProvider: { getId: (row: ISpaceRow) => `${row.kind}:${row.uri.toString()}` },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltProjectSpace.title', "Folders and Assets"),
				getAriaLabel: (row: ISpaceRow) => `${row.name}, ${kindLabel(row.kind)}, ${row.path}`,
			},
		}));
		this._register(this.list.onKeyDown(e => {
			const event = new StandardKeyboardEvent(e);
			const row = this.list.getFocusedElements()[0];
			if (row && (event.keyCode === KeyCode.Delete || event.keyCode === KeyCode.Backspace)) {
				event.preventDefault();
				event.stopPropagation();
				this.remove(row);
			}
		}));

		const actions = append(group, $('.volt-project-space-actions'));
		const addFolder = this._register(createVoltButton(actions));
		addFolder.label = localize('voltProjectSpace.addFolder', "Add Folder");
		this._register(addFolder.onDidClick(() => this.add('folder')));
		const addAsset = this._register(createVoltButton(actions));
		addAsset.label = localize('voltProjectSpace.addAsset', "Add Asset");
		this._register(addAsset.onDidClick(() => this.add('asset')));

		append(parent, $('.volt-project-settings-hint')).textContent = localize('voltProjectSpace.hint', "Chats work in the default folder. They can read the other folders and assets, but not change them.");
		this.error = append(parent, $('.volt-project-settings-source.warn'));
		this.error.setAttribute('role', 'alert');
		this._register(addDisposableListener(this.name, 'input', () => this.validate()));
		this._register(addDisposableListener(this.handle, 'input', () => this.validate()));
		this.renderList();
	}

	/** Stores what changed. Rejects, with the reason shown in the section, when it can't be. */
	async save(): Promise<void> {
		const name = this.name.value.trim();
		const handle = normalizeHandle(this.handle.value);
		const sameFolders = equals(this.folders, this.savedFolders(), isEqual);
		const sameAssets = equals(this.assets, this.space.assets, isEqual);
		if (name === this.space.name && handle === this.space.handle && sameFolders && sameAssets) {
			return;
		}
		try {
			await this.projectSpaces.update(this.space.id, {
				name,
				handle: handle ?? '',
				...(sameFolders ? {} : { projectIds: [this.space.projectIds[0], ...this.folders.map(folder => this.sessionContext.registerProject(folder).id)] }),
				...(sameAssets ? {} : { assets: this.assets }),
			});
		} catch (err) {
			this.error.textContent = err instanceof Error ? err.message : String(err);
			this.error.scrollIntoView({ block: 'nearest' });
			throw err;
		}
	}

	private savedFolders(): URI[] {
		return this.space.projectIds.slice(1).flatMap(id => this.sessionContext.getProject(id)?.root ?? []);
	}

	private validate(): void {
		const handle = normalizeHandle(this.handle.value);
		const owner = this.projectSpaces.spaces.find(space => space.id !== this.space.id && space.handle === handle);
		this.error.textContent = !this.name.value.trim() ? localize('voltProjectSpace.noName', "Enter a name for the project.")
			: !handle ? localize('voltProjectSpace.noHandle', "Enter a handle for the project.")
				: owner ? localize('voltProjectSpace.taken', "#{0} is already the handle of {1}.", handle, owner.name)
					: handle !== this.handle.value.trim().replace(/^#/, '') ? localize('voltProjectSpace.savedAs', "Saved as #{0}.", handle)
						: '';
	}

	private async add(kind: 'folder' | 'asset'): Promise<void> {
		const picked = await this.fileDialogService.showOpenDialog({
			title: kind === 'folder' ? localize('voltProjectSpace.pickFolder', "Add Folder to Project") : localize('voltProjectSpace.pickAsset', "Add Asset to Project"),
			openLabel: localize('voltProjectSpace.pick', "Add"),
			canSelectFolders: true,
			canSelectFiles: kind === 'asset',
			canSelectMany: true,
			defaultUri: this.root,
		});
		if (!picked || this._store.isDisposed) {
			return;
		}
		for (const uri of picked.map(canonicalProjectRoot)) {
			if (![this.root, ...this.folders, ...this.assets].some(known => isEqual(known, uri))) {
				(kind === 'folder' ? this.folders : this.assets).push(uri);
			}
		}
		this.renderList();
	}

	private remove(row: ISpaceRow): void {
		if (row.kind === 'folder') {
			this.folders = this.folders.filter(uri => !isEqual(uri, row.uri));
		} else if (row.kind === 'asset') {
			this.assets = this.assets.filter(uri => !isEqual(uri, row.uri));
		}
		this.renderList();
	}

	private renderList(): void {
		const row = (kind: ISpaceRow['kind'], uri: URI): ISpaceRow => ({ kind, uri, name: assetName(uri), path: this.labelService.getUriLabel(uri, { relative: false }) });
		const rows = [row('default', this.root), ...this.folders.map(uri => row('folder', uri)), ...this.assets.map(uri => row('asset', uri))];
		const height = Math.min(rows.length, VISIBLE_ROWS) * ROW_HEIGHT;
		this.listHost.style.height = `${height}px`;
		this.list.layout(height);
		this.list.splice(0, this.list.length, rows);
	}

	private field(parent: HTMLElement, title: string, desc: string | undefined, value: string, maxLength: number): HTMLInputElement {
		const row = append(parent, $('.volt-project-settings-row'));
		const copy = append(row, $('.copy'));
		append(copy, $('.title')).textContent = title;
		if (desc) {
			append(copy, $('.desc')).textContent = desc;
		}
		const input = append(append(row, $('.control')), $('input.volt-project-space-input')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.maxLength = maxLength;
		input.value = value;
		input.setAttribute('aria-label', title);
		return input;
	}
}
