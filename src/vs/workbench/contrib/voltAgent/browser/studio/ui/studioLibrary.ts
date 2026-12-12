/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../media/agentStudioPanels.css';
import { $, addDisposableListener, append, clearNode, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { IListRenderer } from '../../../../../../base/browser/ui/list/list.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { basename, dirname, joinPath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { extractEditorsDropData } from '../../../../../../platform/dnd/browser/dnd.js';
import { ByteSize, IFileService } from '../../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { formatStudioTime, IStudioAsset } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { STUDIO_HUMAN } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { createVoltDropdown } from '../../ui/dropdown/voltDropdown.js';
import { showVoltMenu } from '../../ui/menu/voltMenu.js';
import { StudioActions } from './studioActions.js';
import { StudioMedia } from './studioMedia.js';
import { StudioSession } from './studioSession.js';
import { STUDIO_ASSET_MIME } from './studioTimeline.js';

type LibraryView = 'grid' | 'list';
type LibraryKind = 'all' | IStudioAsset['kind'];
type LibrarySort = 'name' | 'duration' | 'added' | 'type';
type LibraryMenu = 'relinkFolder' | 'removeUnused' | 'recheck';

/** The same files the Import dialog of the tab's actions offers. */
const MEDIA_EXTENSIONS = ['mp4', 'mov', 'webm', 'm4v', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'png', 'jpg', 'jpeg', 'gif', 'webp'];
const VIEW_KEY = 'voltStudio.library.view';
const SORT_KEY = 'voltStudio.library.sort';
const ASSET_ROW = 40;
const IMPORT_ROW = 24;
const MAX_IMPORT_ROWS = 5;
/** A thumbnail's size in CSS pixels; its canvas has this times the screen's pixel ratio. */
const THUMB_WIDTH = 128;
const THUMB_HEIGHT = 72;
const FAILED_IMPORT_MS = 10_000;
const TIMES = String.fromCharCode(0xd7);
const KIND_ORDER: Readonly<Record<IStudioAsset['kind'], number>> = { video: 0, audio: 1, image: 2 };
const KIND_ICONS: Readonly<Record<IStudioAsset['kind'], string>> = { video: 'device-camera-video', audio: 'unmute', image: 'file-media' };

function kindWord(kind: IStudioAsset['kind']): string {
	switch (kind) {
		case 'video': return localize('voltStudio.kindVideo', "Video");
		case 'audio': return localize('voltStudio.kindAudio', "Audio");
		default: return localize('voltStudio.kindImage', "Image");
	}
}

function originWord(asset: IStudioAsset): string {
	switch (asset.origin) {
		case 'generated': return localize('voltStudio.libOriginGenerated', "Generated");
		case 'agent': return localize('voltStudio.libOriginAgent', "Added by an agent");
		case 'human': return localize('voltStudio.libOriginHuman', "Added by you");
		default: return localize('voltStudio.libOriginImported', "Imported");
	}
}

function usedWord(count: number): string {
	return count === 0 ? localize('voltStudio.libUnused', "Unused") : count === 1 ? localize('voltStudio.libUsedOnce', "1 clip") : localize('voltStudio.libUsedMany', "{0} clips", count);
}

interface IFact {
	readonly text: string;
	/** A number: drawn in the mono font. */
	readonly num?: boolean;
	readonly warn?: boolean;
}

/** What is known of an asset's file, a fact at a time; only what the project holds. */
function assetFacts(asset: IStudioAsset): { readonly picture: IFact[]; readonly sound: IFact[] } {
	const picture: IFact[] = [{ text: kindWord(asset.kind) }];
	if (asset.duration !== undefined && asset.kind !== 'image') {
		picture.push({ text: formatStudioTime(asset.duration), num: true });
	}
	if (asset.width && asset.height) {
		picture.push({ text: `${asset.width} ${TIMES} ${asset.height}`, num: true });
	}
	if (asset.fps && asset.kind === 'video') {
		picture.push({ text: `${Math.round(asset.fps * 100) / 100} fps`, num: true });
	}
	const sound: IFact[] = [];
	if (asset.codec) {
		sound.push({ text: asset.codec, num: true });
	}
	if (asset.channels) {
		sound.push(asset.channels === 1 ? { text: localize('voltStudio.libMono', "Mono") } : asset.channels === 2 ? { text: localize('voltStudio.libStereo', "Stereo") } : { text: `${asset.channels} ch`, num: true });
	}
	if (asset.sampleRate) {
		sound.push({ text: `${Math.round(asset.sampleRate / 100) / 10} kHz`, num: true });
	}
	if (asset.size !== undefined) {
		sound.push({ text: ByteSize.formatSize(asset.size), num: true });
	}
	return { picture, sound };
}

interface IImportItem {
	readonly id: string;
	readonly file: URI;
	readonly name: string;
	state: 'waiting' | 'importing' | 'failed';
	error?: string;
}

interface IAssetRowTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly detail: HTMLElement;
	readonly length: HTMLElement;
	readonly use: HTMLElement;
	current: IStudioAsset | undefined;
}

interface IImportRowTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly status: HTMLElement;
}

interface ITile {
	readonly asset: IStudioAsset;
	readonly element: HTMLElement;
	readonly canvas: HTMLCanvasElement;
	readonly glyph: HTMLElement;
}

/**
 * The Media tab: the project's files as thumbnails or as a list, searched, filtered and sorted;
 * each can be dragged onto a lane (or opened, to land at the playhead). Files that are no longer
 * on disk are marked and can be pointed at where they went; files no clip uses can be cleared out.
 * Importing (the button, or a drop) shows a row per file until it is in.
 */
export class StudioLibrary extends Disposable {

	readonly element: HTMLElement;
	private readonly missingBar: HTMLElement;
	private readonly missingText: HTMLElement;
	private readonly missingButton: Button;
	private readonly importHost: HTMLElement;
	private readonly imports: WorkbenchList<IImportItem>;
	private readonly empty: HTMLElement;
	private readonly none: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly list: WorkbenchList<IStudioAsset>;
	private readonly foot: HTMLElement;
	private readonly footName: HTMLElement;
	private readonly footLines: HTMLElement[] = [];
	private readonly footRelink: Button;
	private readonly footRemove: Button;
	private readonly viewButtons = new Map<LibraryView, Button>();
	private readonly gridStore = this._register(new DisposableStore());
	private readonly menu = this._register(new MutableDisposable<IDisposable>());
	private readonly tiles = new Map<string, ITile>();
	private readonly queue: IImportItem[] = [];
	private importing = false;
	private made = 0;
	/** Whether each asset's file is there, by its address; unknown until looked at. */
	private readonly present = new Map<string, boolean>();
	private readonly checker = this._register(new RunOnceScheduler(() => void this.check(false), 250));
	private readonly failedClear = this._register(new RunOnceScheduler(() => this.clearFailed(), FAILED_IMPORT_MS));
	private usage = new Map<string, number>();
	private shown: IStudioAsset[] = [];
	private signature = '';
	private view: LibraryView;
	private kind: LibraryKind = 'all';
	private sort: LibrarySort;
	private query = '';
	private selectedId: string | undefined;
	private hoverId: string | undefined;
	private dragDepth = 0;

	constructor(
		parent: HTMLElement,
		private readonly session: StudioSession,
		private readonly media: StudioMedia,
		private readonly actions: StudioActions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.view = storageService.get(VIEW_KEY, StorageScope.PROFILE) === 'list' ? 'list' : 'grid';
		const sort = storageService.get(SORT_KEY, StorageScope.PROFILE);
		this.sort = sort === 'name' || sort === 'duration' || sort === 'type' ? sort : 'added';

		this.element = append(parent, $('.volt-st-side-pane.volt-st-lib'));

		// Search, import, and the rest behind a menu.
		const bar = append(this.element, $('.volt-st-lib-bar'));
		const search = append(bar, $('.volt-st-lib-search'));
		append(search, $('span.volt-st-lib-search-icon.codicon.codicon-search'));
		const input = append(search, $('input.volt-st-lib-input')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.placeholder = localize('voltStudio.libSearch', "Search media");
		input.setAttribute('aria-label', localize('voltStudio.libSearch', "Search media"));
		this._register(addDisposableListener(input, EventType.INPUT, () => {
			this.query = input.value.trim().toLowerCase();
			this.refresh();
		}));
		this._register(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Escape' && input.value) {
				input.value = '';
				this.query = '';
				this.refresh();
			}
			// The tab's own keys (space, delete, J K L) are not for a field being typed in.
			e.stopPropagation();
		}));
		const importButton = this.iconButton(bar, 'add', localize('voltStudio.import', "Import Media"));
		this._register(importButton.onDidClick(() => void this.pickAndImport()));
		const more = this.iconButton(bar, 'ellipsis', localize('voltStudio.libMore', "More"));
		this._register(more.onDidClick(() => this.showMenu(more.element)));

		// What is listed, in what order, and how.
		const second = append(this.element, $('.volt-st-lib-bar.second'));
		createVoltDropdown<LibraryKind>(second, contextViewService, {
			options: [
				{ id: 'all', label: localize('voltStudio.libAll', "All") },
				{ id: 'video', label: localize('voltStudio.kindVideo', "Video") },
				{ id: 'audio', label: localize('voltStudio.kindAudio', "Audio") },
				{ id: 'image', label: localize('voltStudio.kindImage', "Image") },
			],
			value: this.kind,
			ariaLabel: localize('voltStudio.libKind', "Show Media of Type"),
			width: 160,
			onChange: kind => {
				this.kind = kind;
				this.refresh();
			},
		}, this._store);
		createVoltDropdown<LibrarySort>(second, contextViewService, {
			options: [
				{ id: 'added', label: localize('voltStudio.libSortAdded', "Date added") },
				{ id: 'name', label: localize('voltStudio.libSortName', "Name") },
				{ id: 'duration', label: localize('voltStudio.libSortDuration', "Duration") },
				{ id: 'type', label: localize('voltStudio.libSortType', "Type") },
			],
			value: this.sort,
			ariaLabel: localize('voltStudio.libSort', "Sort Media By"),
			width: 160,
			onChange: next => {
				this.sort = next;
				this.storageService.store(SORT_KEY, next, StorageScope.PROFILE, StorageTarget.USER);
				this.refresh();
			},
		}, this._store);
		const well = append(second, $('.volt-st-lib-well'));
		for (const [view, icon, label] of [['grid', 'extensions', localize('voltStudio.libGrid', "Thumbnails")], ['list', 'list-flat', localize('voltStudio.libList', "List")]] as const) {
			const button = this.iconButton(well, icon, label);
			button.element.classList.add('volt-st-lib-view');
			this._register(button.onDidClick(() => this.setView(view)));
			this.viewButtons.set(view, button);
		}

		// Files that are gone, and where to look for them.
		this.missingBar = append(this.element, $('.volt-st-lib-missing'));
		append(this.missingBar, $('span.volt-st-lib-missing-icon.codicon.codicon-warning'));
		this.missingText = append(this.missingBar, $('span.volt-st-lib-missing-text'));
		this.missingButton = this._register(createVoltButton(this.missingBar, 'ghost'));
		this._register(this.missingButton.onDidClick(() => {
			const missing = this.missing();
			void (missing.length === 1 ? this.relink(missing[0]) : this.relinkInFolder());
		}));

		// Files on their way in.
		this.importHost = append(this.element, $('.volt-st-lib-imports'));
		this.importHost.hidden = true;
		const importRenderer: IListRenderer<IImportItem, IImportRowTemplate> = {
			templateId: 'import',
			renderTemplate: host => {
				const row = append(host, $('.volt-st-lib-import'));
				const icon = append(row, $('span.volt-st-lib-import-icon'));
				return { row, icon, name: append(row, $('span.volt-st-lib-import-name')), status: append(row, $('span.volt-st-lib-import-status')) };
			},
			renderElement: (item, _index, template) => {
				template.row.className = `volt-st-lib-import ${item.state}`;
				clearNode(template.icon);
				// The box turns, not the glyph's own drawing.
				const glyph = item.state === 'importing' ? 'loading' : item.state === 'failed' ? 'error' : 'circle-outline';
				append(template.icon, $(`span.volt-st-lib-import-glyph.codicon.codicon-${glyph}`));
				template.name.textContent = item.name;
				template.status.textContent = item.state === 'importing' ? localize('voltStudio.libImporting', "Importing") : item.state === 'failed' ? item.error ?? localize('voltStudio.libFailed', "Failed") : localize('voltStudio.libWaiting', "Waiting");
				setAgentTooltip(template.row, item.state === 'failed' ? `${item.error ?? ''} ${localize('voltStudio.libDismiss', "(open to dismiss)")}`.trim() : item.file.fsPath);
			},
			disposeTemplate: () => { },
		};
		this.imports = this._register(instantiationService.createInstance(WorkbenchList<IImportItem>, 'VoltStudioImports', this.importHost, { getHeight: () => IMPORT_ROW, getTemplateId: () => 'import' }, [importRenderer], {
			identityProvider: { getId: (item: IImportItem) => item.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltStudio.libImportsAria', "Files being imported"),
				getAriaLabel: (item: IImportItem) => `${item.name}: ${item.state === 'failed' ? item.error ?? '' : item.state}`,
			},
		}));
		this._register(this.imports.onDidOpen(e => {
			if (e.element?.state === 'failed') {
				this.queue.splice(this.queue.indexOf(e.element), 1);
				this.renderImports();
			}
		}));

		// Nothing imported yet: what to do, in the list's place.
		this.empty = append(this.element, $('.volt-st-side-empty'));
		append(this.empty, $('span.codicon.codicon-file-media'));
		append(this.empty, $('.volt-st-side-empty-title')).textContent = localize('voltStudio.mediaEmpty', "No media yet");
		append(this.empty, $('.volt-st-side-empty-text')).textContent = localize('voltStudio.mediaEmptyText', "Drop video, audio or images here, or import them.");
		const emptyImport = this._register(createVoltButton(this.empty, 'secondary'));
		emptyImport.label = localize('voltStudio.import', "Import Media");
		this._register(emptyImport.onDidClick(() => void this.pickAndImport()));
		this.none = append(this.element, $('.volt-st-lib-none'));
		this.none.textContent = localize('voltStudio.libNone', "No media matches.");

		// Thumbnails.
		this.grid = append(this.element, $('.volt-st-lib-grid'));
		this.grid.setAttribute('role', 'listbox');
		this.grid.setAttribute('aria-label', localize('voltStudio.mediaAria', "Project media"));

		// The same files as rows.
		this.listHost = append(this.element, $('.volt-st-side-list.volt-st-lib-list'));
		const assetRenderer: IListRenderer<IStudioAsset, IAssetRowTemplate> = {
			templateId: 'asset',
			renderTemplate: host => {
				const row = append(host, $('.volt-st-asset.volt-st-lib-row'));
				row.draggable = true;
				const icon = append(row, $('span.volt-st-lib-row-icon'));
				const text = append(row, $('.volt-st-asset-text'));
				const name = append(text, $('.volt-st-asset-name'));
				const detail = append(text, $('.volt-st-asset-detail'));
				const side = append(row, $('.volt-st-lib-row-side'));
				const template: IAssetRowTemplate = { row, icon, name, detail, length: append(side, $('span.volt-st-lib-row-length')), use: append(side, $('span.volt-st-lib-row-use')), current: undefined };
				row.addEventListener('dragstart', e => this.startDrag(e, template.current));
				return template;
			},
			renderElement: (asset, _index, template) => {
				template.current = asset;
				const missing = this.isMissing(asset);
				const used = this.usage.get(asset.id) ?? 0;
				template.row.classList.toggle('missing', missing);
				template.row.classList.toggle('unused', !used);
				clearNode(template.icon);
				append(template.icon, $(`span.volt-st-lib-row-glyph.codicon.codicon-${missing ? 'warning' : KIND_ICONS[asset.kind]}`));
				template.name.textContent = asset.name;
				const facts = assetFacts(asset);
				const length = asset.duration !== undefined && asset.kind !== 'image' ? formatStudioTime(asset.duration) : '';
				// The glyph says the kind and the side says the length: the line under the name holds the rest.
				const rest = [...facts.picture.slice(1).filter(fact => fact.text !== length), ...facts.sound].map(fact => fact.text).join('  ');
				template.detail.textContent = missing ? localize('voltStudio.libMissingFile', "File not found") : rest || kindWord(asset.kind);
				template.detail.classList.toggle('num', !missing && !!rest);
				template.length.textContent = length;
				template.use.textContent = usedWord(used);
				setAgentTooltip(template.row, localize('voltStudio.assetTip', "Drag onto a track, or double-click to place at the playhead"));
			},
			disposeTemplate: () => { },
		};
		this.list = this._register(instantiationService.createInstance(WorkbenchList<IStudioAsset>, 'VoltStudioMedia', this.listHost, { getHeight: () => ASSET_ROW, getTemplateId: () => 'asset' }, [assetRenderer], {
			identityProvider: { getId: (asset: IStudioAsset) => asset.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			// A click picks a file (its details show below); Enter or a double click places it.
			openOnSingleClick: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltStudio.mediaAria', "Project media"),
				getAriaLabel: (asset: IStudioAsset) => `${asset.name}, ${kindWord(asset.kind)}${this.isMissing(asset) ? `, ${localize('voltStudio.libMissingFile', "File not found")}` : ''}`,
			},
		}));
		this._register(this.list.onDidOpen(e => {
			if (e.element) {
				this.place(e.element);
			}
		}));
		this._register(this.list.onDidChangeSelection(e => {
			if (this.view === 'list') {
				this.selectedId = e.elements[0]?.id;
				this.renderFoot();
			}
		}));
		this._register(this.list.onMouseOver(e => this.hover(e.element?.id)));
		this._register(this.list.onMouseOut(() => this.hover(undefined)));

		// What is known of the file pointed at, or picked.
		this.foot = append(this.element, $('.volt-st-lib-foot'));
		const footHead = append(this.foot, $('.volt-st-lib-foot-head'));
		this.footName = append(footHead, $('span.volt-st-lib-foot-name'));
		this.footRelink = this.iconButton(footHead, 'link', localize('voltStudio.libRelink', "Relink"));
		this._register(this.footRelink.onDidClick(() => {
			const asset = this.focused();
			if (asset) {
				void this.relink(asset);
			}
		}));
		this.footRemove = this.iconButton(footHead, 'trash', localize('voltStudio.libRemove', "Remove from Project"));
		this._register(this.footRemove.onDidClick(() => {
			const asset = this.focused();
			if (asset && !this.usage.get(asset.id)) {
				void this.session.apply([{ type: 'remove_asset', id: asset.id }]);
			}
		}));
		for (let i = 0; i < 4; i++) {
			this.footLines.push(append(this.foot, $('.volt-st-lib-foot-line')));
		}

		// Files dragged in from outside: the pane says it will take them.
		append(this.element, $('.volt-st-lib-drop')).textContent = localize('voltStudio.libDrop', "Drop to import");
		const outside = (e: DragEvent) => !!e.dataTransfer && !e.dataTransfer.types.includes(STUDIO_ASSET_MIME);
		this._register(addDisposableListener(this.element, 'dragenter', (e: DragEvent) => {
			if (outside(e)) {
				this.dragDepth++;
				this.element.classList.add('dropping');
			}
		}));
		this._register(addDisposableListener(this.element, 'dragleave', (e: DragEvent) => {
			if (outside(e)) {
				this.dragDepth = Math.max(0, this.dragDepth - 1);
				this.element.classList.toggle('dropping', this.dragDepth > 0);
			}
		}));

		this._register(session.onDidChangeState(() => {
			this.checker.schedule();
			this.refresh();
		}));
		this._register(media.onDidUpdate(id => this.drawTile(id)));
		// A file may have come back, or gone, while the window was not looked at.
		this._register(addDisposableListener(getWindow(this.element), 'focus', () => void this.check(true)));
		this.setView(this.view, false);
		this.refresh();
		void this.check(false);
	}

	private iconButton(parent: HTMLElement, icon: string, label: string): Button {
		const button = this._register(createVoltButton(parent, 'ghost', { supportIcons: true, ariaLabel: label }));
		button.label = `$(${icon})`;
		button.element.classList.add('volt-st-icon');
		setAgentTooltip(button.element, label);
		return button;
	}

	//#region What is listed

	private setView(view: LibraryView, store = true): void {
		this.view = view;
		if (store) {
			this.storageService.store(VIEW_KEY, view, StorageScope.PROFILE, StorageTarget.USER);
		}
		for (const [id, button] of this.viewButtons) {
			button.element.classList.toggle('active', id === view);
			button.element.setAttribute('aria-pressed', String(id === view));
		}
		this.signature = '';
		this.refresh();
	}

	private isMissing(asset: IStudioAsset): boolean {
		return this.present.get(this.session.assetUri(asset).toString()) === false;
	}

	private missing(): IStudioAsset[] {
		return this.session.project.assets.filter(asset => this.isMissing(asset));
	}

	private unused(): IStudioAsset[] {
		return this.session.project.assets.filter(asset => !this.usage.get(asset.id));
	}

	/** The file the footer is about: the one pointed at, else the one picked. */
	private focused(): IStudioAsset | undefined {
		const assets = this.session.project.assets;
		return assets.find(asset => asset.id === this.hoverId) ?? assets.find(asset => asset.id === this.selectedId);
	}

	private refresh(): void {
		const project = this.session.project;
		const usage = new Map<string, number>();
		for (const clip of project.clips) {
			if (clip.assetId) {
				usage.set(clip.assetId, (usage.get(clip.assetId) ?? 0) + 1);
			}
		}
		this.usage = usage;
		const added = new Map(project.assets.map((asset, index) => [asset.id, index]));
		const shown = project.assets.filter(asset => (this.kind === 'all' || asset.kind === this.kind) && (!this.query || asset.name.toLowerCase().includes(this.query)));
		const byName = (a: IStudioAsset, b: IStudioAsset) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
		shown.sort((a, b) => {
			switch (this.sort) {
				case 'name': return byName(a, b);
				case 'duration': return (b.duration ?? 0) - (a.duration ?? 0) || byName(a, b);
				case 'type': return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byName(a, b);
				// Newest first.
				default: return (added.get(b.id) ?? 0) - (added.get(a.id) ?? 0);
			}
		});
		this.shown = shown;
		if (this.selectedId && !project.assets.some(asset => asset.id === this.selectedId)) {
			this.selectedId = undefined;
		}

		const none = !project.assets.length;
		this.empty.hidden = !none;
		this.none.hidden = none || shown.length > 0;
		this.grid.hidden = none || !shown.length || this.view !== 'grid';
		this.listHost.hidden = none || !shown.length || this.view !== 'list';
		this.foot.hidden = none;

		const missing = this.missing();
		this.missingBar.hidden = !missing.length;
		if (missing.length) {
			this.missingText.textContent = missing.length === 1 ? localize('voltStudio.libOneMissing', "1 file is missing") : localize('voltStudio.libManyMissing', "{0} files are missing", missing.length);
			this.missingButton.label = missing.length === 1 ? localize('voltStudio.libRelink', "Relink") : localize('voltStudio.libRelinkFolder', "Relink All in Folder");
		}

		const signature = `${this.view}|${shown.map(asset => `${asset.id}:${asset.name}:${asset.path}:${asset.duration ?? ''}:${asset.size ?? ''}:${usage.get(asset.id) ?? 0}:${this.isMissing(asset) ? 1 : 0}`).join('|')}`;
		if (signature !== this.signature) {
			this.signature = signature;
			if (this.view === 'grid') {
				this.list.splice(0, this.list.length, []);
				this.renderGrid();
			} else {
				this.gridStore.clear();
				this.tiles.clear();
				clearNode(this.grid);
				this.list.splice(0, this.list.length, shown);
				const index = this.selectedId ? shown.findIndex(asset => asset.id === this.selectedId) : -1;
				this.list.setSelection(index >= 0 ? [index] : []);
			}
		}
		this.renderFoot();
		this.layout();
	}

	layout(): void {
		if (!this.importHost.hidden) {
			this.imports.layout(this.importHost.clientHeight, this.importHost.clientWidth);
		}
		if (!this.listHost.hidden) {
			this.list.layout(this.listHost.clientHeight, this.listHost.clientWidth);
		}
	}

	/** The Media tab came to the front: files are looked for again. */
	shownAgain(): void {
		void this.check(true);
		this.layout();
	}

	//#endregion

	//#region Thumbnails

	private renderGrid(): void {
		this.gridStore.clear();
		this.tiles.clear();
		clearNode(this.grid);
		for (const asset of this.shown) {
			const missing = this.isMissing(asset);
			const used = this.usage.get(asset.id) ?? 0;
			const element = append(this.grid, $('.volt-st-lib-tile'));
			element.draggable = true;
			element.tabIndex = 0;
			element.setAttribute('role', 'option');
			element.setAttribute('aria-label', asset.name);
			element.classList.toggle('selected', asset.id === this.selectedId);
			element.classList.toggle('missing', missing);
			element.classList.toggle('unused', !used);
			const frame = append(element, $('.volt-st-lib-frame'));
			const canvas = append(frame, $('canvas.volt-st-lib-thumb')) as HTMLCanvasElement;
			const glyph = append(frame, $('span.volt-st-lib-glyph'));
			append(glyph, $(`span.volt-st-lib-glyph-icon.codicon.codicon-${KIND_ICONS[asset.kind]}`));
			if (asset.duration !== undefined && asset.kind !== 'image') {
				append(frame, $('span.volt-st-lib-length')).textContent = formatStudioTime(asset.duration);
			}
			if (missing) {
				const warn = append(frame, $('span.volt-st-lib-warn'));
				append(warn, $('span.volt-st-lib-warn-icon.codicon.codicon-warning'));
			}
			const caption = append(element, $('.volt-st-lib-caption'));
			if (used) {
				append(caption, $('span.volt-st-lib-used'));
			}
			append(caption, $('span.volt-st-lib-name')).textContent = asset.name;
			setAgentTooltip(element, missing
				? localize('voltStudio.libMissingTip', "File not found. Select it and relink it below.")
				: localize('voltStudio.assetTip', "Drag onto a track, or double-click to place at the playhead"));
			this.gridStore.add(addDisposableListener(element, 'dragstart', (e: DragEvent) => this.startDrag(e, asset)));
			this.gridStore.add(addDisposableListener(element, EventType.CLICK, () => this.select(asset.id)));
			this.gridStore.add(addDisposableListener(element, EventType.FOCUS, () => this.select(asset.id)));
			this.gridStore.add(addDisposableListener(element, EventType.DBLCLICK, () => this.place(asset)));
			this.gridStore.add(addDisposableListener(element, EventType.MOUSE_ENTER, () => this.hover(asset.id)));
			this.gridStore.add(addDisposableListener(element, EventType.MOUSE_LEAVE, () => this.hover(undefined)));
			this.gridStore.add(addDisposableListener(element, EventType.KEY_DOWN, (e: KeyboardEvent) => this.tileKey(e, asset, element)));
			this.tiles.set(asset.id, { asset, element, canvas, glyph });
			this.drawTile(asset.id);
		}
	}

	private tileKey(e: KeyboardEvent, asset: IStudioAsset, element: HTMLElement): void {
		if (e.key === 'Enter') {
			e.preventDefault();
			e.stopPropagation();
			this.place(asset);
			return;
		}
		const tiles = [...this.tiles.values()].map(tile => tile.element);
		const at = tiles.indexOf(element);
		// As many to a row as share the first one's top.
		const columns = Math.max(1, tiles.filter(tile => tile.offsetTop === tiles[0].offsetTop).length);
		const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? columns : e.key === 'ArrowUp' ? -columns : 0;
		const next = step ? tiles[at + step] : undefined;
		if (step) {
			e.preventDefault();
			e.stopPropagation();
			next?.focus();
		}
	}

	/** Draws an asset's thumbnail: a still, the picture, or the sound's shape. The kind's glyph stands in until there is one. */
	private drawTile(id: string): void {
		const tile = this.tiles.get(id);
		if (!tile) {
			return;
		}
		const drawn = !this.isMissing(tile.asset) && this.draw(tile.canvas, tile.asset);
		tile.canvas.hidden = !drawn;
		tile.glyph.hidden = drawn;
	}

	private draw(canvas: HTMLCanvasElement, asset: IStudioAsset): boolean {
		const window = getWindow(canvas);
		const ratio = Math.min(2, window.devicePixelRatio || 1);
		const width = Math.round(THUMB_WIDTH * ratio);
		const height = Math.round(THUMB_HEIGHT * ratio);
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
		const ctx = canvas.getContext('2d');
		if (!ctx) {
			return false;
		}
		ctx.clearRect(0, 0, width, height);
		if (asset.kind === 'audio') {
			const peaks = this.media.peaks(asset);
			if (!peaks || peaks === 'none' || !peaks.max.length) {
				return false;
			}
			ctx.fillStyle = window.getComputedStyle(canvas).getPropertyValue('--volt-wave').trim() || '#7f86f5';
			const bar = Math.max(1, Math.round(ratio));
			const pitch = bar * 2;
			const columns = Math.floor(width / pitch);
			const middle = height / 2;
			const reach = middle * 0.84;
			for (let column = 0; column < columns; column++) {
				const from = Math.floor(column / columns * peaks.max.length);
				const to = Math.max(from + 1, Math.floor((column + 1) / columns * peaks.max.length));
				let low = 0;
				let high = 0;
				for (let i = from; i < to && i < peaks.max.length; i++) {
					low = Math.min(low, peaks.min[i]);
					high = Math.max(high, peaks.max[i]);
				}
				const top = middle - Math.min(1, high) * reach;
				const bottom = middle - Math.max(-1, low) * reach;
				ctx.fillRect(column * pitch, Math.min(top, middle - ratio / 2), bar, Math.max(ratio, bottom - top));
			}
			return true;
		}
		const picture = asset.kind === 'image' ? this.media.image(asset) : this.media.still(asset, Math.min(1, (asset.duration ?? 0) / 2));
		if (!picture) {
			return false;
		}
		const w = 'naturalWidth' in picture ? picture.naturalWidth : picture.width;
		const h = 'naturalHeight' in picture ? picture.naturalHeight : picture.height;
		if (!w || !h) {
			return false;
		}
		const scale = Math.max(width / w, height / h);
		ctx.drawImage(picture, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale);
		return true;
	}

	//#endregion

	//#region Picking, placing, dragging

	private select(id: string): void {
		if (this.selectedId === id) {
			return;
		}
		this.tiles.get(this.selectedId ?? '')?.element.classList.remove('selected');
		this.selectedId = id;
		this.tiles.get(id)?.element.classList.add('selected');
		this.renderFoot();
	}

	private hover(id: string | undefined): void {
		if (this.hoverId !== id) {
			this.hoverId = id;
			this.renderFoot();
		}
	}

	private place(asset: IStudioAsset): void {
		void this.actions.placeAsset(asset, undefined, this.session.time);
	}

	/** What the timeline's lanes read when an asset is dropped on them. */
	private startDrag(e: DragEvent, asset: IStudioAsset | undefined): void {
		if (asset && e.dataTransfer) {
			e.dataTransfer.setData(STUDIO_ASSET_MIME, asset.id);
			e.dataTransfer.effectAllowed = 'copy';
		}
	}

	private renderFoot(): void {
		const asset = this.focused();
		const line = (index: number, facts: readonly IFact[], title?: string) => {
			const host = this.footLines[index];
			clearNode(host);
			for (const fact of facts) {
				const span = append(host, $('span.volt-st-lib-fact'));
				span.textContent = fact.text;
				span.classList.toggle('num', !!fact.num);
				span.classList.toggle('warn', !!fact.warn);
			}
			setAgentTooltip(host, title);
		};
		if (!asset) {
			const assets = this.session.project.assets;
			const unused = this.unused().length;
			const missing = this.missing().length;
			this.footName.textContent = assets.length === 1 ? localize('voltStudio.oneFile', "1 file") : localize('voltStudio.files', "{0} files", assets.length);
			this.footRelink.element.hidden = true;
			this.footRemove.element.hidden = true;
			line(0, this.shown.length !== assets.length ? [{ text: localize('voltStudio.libShowing', "{0} shown", this.shown.length) }] : []);
			line(1, [
				...(unused ? [{ text: localize('voltStudio.libUnusedCount', "{0} unused", unused) }] : []),
				...(missing ? [{ text: localize('voltStudio.libMissingCount', "{0} missing", missing), warn: true }] : []),
			]);
			line(2, []);
			line(3, [{ text: localize('voltStudio.libFootHint', "Select a file to see its details.") }]);
			return;
		}
		const missing = this.isMissing(asset);
		const used = this.usage.get(asset.id) ?? 0;
		const facts = assetFacts(asset);
		const path = this.pathOf(this.session.assetUri(asset));
		this.footName.textContent = asset.name;
		this.footRelink.element.hidden = false;
		this.footRelink.element.classList.toggle('warn', missing);
		this.footRemove.element.hidden = used > 0;
		line(0, facts.picture);
		line(1, facts.sound);
		line(2, [
			...(missing ? [{ text: localize('voltStudio.libMissingFile', "File not found"), warn: true }] : []),
			{ text: originWord(asset) },
			{ text: used ? localize('voltStudio.libUsedBy', "Used by {0}", usedWord(used)) : usedWord(0) },
		]);
		line(3, [{ text: path, num: true }], path);
	}

	//#endregion

	//#region Importing

	private async pickAndImport(): Promise<void> {
		const files = await this.fileDialogService.showOpenDialog({
			title: localize('voltStudio.importTitle', "Import Media"),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: true,
			filters: [{ name: localize('voltStudio.mediaFilter', "Media"), extensions: MEDIA_EXTENSIONS }],
		});
		if (files?.length) {
			await this.importFiles(files);
		}
	}

	/** Files dropped on the pane are imported here, a row each; `fallback` gets a drop nothing could be read from. */
	drop(e: DragEvent, fallback: (e: DragEvent) => void): void {
		this.dragDepth = 0;
		this.element.classList.remove('dropping');
		if (e.dataTransfer?.types.includes(STUDIO_ASSET_MIME)) {
			// One of the library's own files, let go over the library.
			e.preventDefault();
			return;
		}
		const files = extractEditorsDropData(e).map(item => item.resource).filter((resource): resource is URI => !!resource);
		if (!files.length) {
			fallback(e);
			return;
		}
		e.preventDefault();
		void this.importFiles(files);
	}

	/** Brings files into the project one after the other, each shown as a row until it is in. */
	async importFiles(files: readonly URI[]): Promise<void> {
		for (const file of files) {
			if (!this.queue.some(item => item.state !== 'failed' && item.file.toString() === file.toString())) {
				this.queue.push({ id: `import-${++this.made}`, file, name: basename(file), state: 'waiting' });
			}
		}
		this.renderImports();
		if (this.importing) {
			return;
		}
		this.importing = true;
		try {
			for (; ;) {
				const item = this.queue.find(candidate => candidate.state === 'waiting');
				if (!item) {
					break;
				}
				const known = this.session.project.assets.find(asset => this.session.assetUri(asset).toString() === item.file.toString());
				if (known) {
					this.queue.splice(this.queue.indexOf(item), 1);
					this.selectedId = known.id;
					this.renderImports();
					continue;
				}
				item.state = 'importing';
				this.renderImports();
				let result: IStudioAsset | { readonly error: string };
				try {
					result = await this.session.studio.importAsset(this.session.resource, item.file, STUDIO_HUMAN);
				} catch (err) {
					result = { error: err instanceof Error ? err.message : String(err) };
				}
				if (this._store.isDisposed) {
					return;
				}
				if ('error' in result) {
					item.state = 'failed';
					item.error = result.error;
				} else {
					this.queue.splice(this.queue.indexOf(item), 1);
					this.selectedId = result.id;
				}
				this.renderImports();
			}
		} finally {
			this.importing = false;
		}
		if (this.queue.some(item => item.state === 'failed')) {
			this.failedClear.schedule();
		}
		this.signature = '';
		this.refresh();
	}

	private clearFailed(): void {
		for (let i = this.queue.length - 1; i >= 0; i--) {
			if (this.queue[i].state === 'failed') {
				this.queue.splice(i, 1);
			}
		}
		this.renderImports();
	}

	private renderImports(): void {
		const rows = Math.min(MAX_IMPORT_ROWS, this.queue.length);
		this.importHost.hidden = !rows;
		this.importHost.style.height = `${rows * IMPORT_ROW}px`;
		this.imports.layout(rows * IMPORT_ROW, this.importHost.clientWidth || undefined);
		this.imports.splice(0, this.imports.length, [...this.queue]);
		this.layout();
	}

	//#endregion

	//#region Missing and unused files

	/** Looks for each asset's file; `again` also for the ones already looked at. */
	private async check(again: boolean): Promise<void> {
		const assets = [...this.session.project.assets];
		const seen = new Set<string>();
		let changed = false;
		await Promise.all(assets.map(async asset => {
			const uri = this.session.assetUri(asset);
			const key = uri.toString();
			seen.add(key);
			if (!again && this.present.has(key)) {
				return;
			}
			let there = true;
			try {
				there = await this.fileService.exists(uri);
			} catch {
				// A place that cannot be asked is not called missing.
			}
			if (this.present.get(key) !== there) {
				changed = changed || this.present.get(key) !== undefined || !there;
				this.present.set(key, there);
			}
		}));
		for (const key of [...this.present.keys()]) {
			if (!seen.has(key)) {
				this.present.delete(key);
			}
		}
		if (changed && !this._store.isDisposed) {
			this.signature = '';
			this.refresh();
		}
	}

	/** A file's address as an asset's `path` holds it. */
	private pathOf(uri: URI): string {
		return uri.scheme === Schemas.file ? uri.fsPath : uri.path;
	}

	private async relink(asset: IStudioAsset): Promise<void> {
		const picked = await this.fileDialogService.showOpenDialog({
			title: localize('voltStudio.libRelinkTitle', "Relink {0}", asset.name),
			openLabel: localize('voltStudio.libRelink', "Relink"),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			defaultUri: dirname(this.session.assetUri(asset)),
			filters: [{ name: localize('voltStudio.mediaFilter', "Media"), extensions: MEDIA_EXTENSIONS }],
		});
		if (picked?.length && await this.session.apply([{ type: 'update_asset', id: asset.id, path: this.pathOf(picked[0]) }], localize('voltStudio.libRelinkNote', "Relinked {0}", asset.name))) {
			void this.check(true);
		}
	}

	/** Every missing file whose name is found in the picked folder is pointed there, as one change. */
	private async relinkInFolder(): Promise<void> {
		const missing = this.missing();
		if (!missing.length) {
			return;
		}
		const picked = await this.fileDialogService.showOpenDialog({
			title: localize('voltStudio.libRelinkFolderTitle', "Folder With the Missing Media"),
			openLabel: localize('voltStudio.libRelinkFolderOpen', "Look Here"),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
		});
		const folder = picked?.[0];
		if (!folder) {
			return;
		}
		const ops: IStudioOp[] = [];
		await Promise.all(missing.map(async asset => {
			const candidate = joinPath(folder, basename(this.session.assetUri(asset)));
			try {
				if (await this.fileService.exists(candidate)) {
					ops.push({ type: 'update_asset', id: asset.id, path: this.pathOf(candidate) });
				}
			} catch {
				// Not there.
			}
		}));
		if (!ops.length) {
			this.notificationService.info(localize('voltStudio.libRelinkNone', "None of the missing files are in {0}.", basename(folder)));
			return;
		}
		if (await this.session.apply(ops, ops.length === 1 ? localize('voltStudio.libRelinkedOne', "Relinked 1 file") : localize('voltStudio.libRelinkedMany', "Relinked {0} files", ops.length))) {
			if (ops.length < missing.length) {
				this.notificationService.info(localize('voltStudio.libRelinkSome', "Relinked {0} of {1} missing files; the rest are not in {2}.", ops.length, missing.length, basename(folder)));
			}
			void this.check(true);
		}
	}

	private removeUnused(): void {
		const unused = this.unused();
		void this.session.apply(unused.map(asset => ({ type: 'remove_asset', id: asset.id })), localize('voltStudio.libRemovedUnused', "Removed unused media"));
	}

	private showMenu(anchor: HTMLElement): void {
		const missing = this.missing().length;
		const unused = this.unused().length;
		this.menu.value = showVoltMenu<LibraryMenu>(this.contextViewService, {
			anchor,
			position: 'below',
			align: 'right',
			width: 240,
			ariaLabel: localize('voltStudio.libMore', "More"),
			sections: [{
				id: 'files',
				items: [
					{ id: 'relinkFolder', label: localize('voltStudio.libRelinkFolderItem', "Relink Missing in Folder"), disabled: !missing, badge: missing ? String(missing) : undefined, data: 'relinkFolder' },
					{ id: 'recheck', label: localize('voltStudio.libRecheck', "Check for Missing Files"), data: 'recheck' },
				],
			}, {
				id: 'unused',
				items: [
					{ id: 'removeUnused', label: localize('voltStudio.libRemoveUnused', "Remove Unused Media"), disabled: !unused, badge: unused ? String(unused) : undefined, data: 'removeUnused' },
				],
			}],
			onPick: item => {
				if (item.data === 'relinkFolder') {
					void this.relinkInFolder();
				} else if (item.data === 'removeUnused') {
					this.removeUnused();
				} else {
					void this.check(true);
				}
			},
		});
	}

	//#endregion
}
