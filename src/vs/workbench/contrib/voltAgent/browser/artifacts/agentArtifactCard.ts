/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentArtifacts.css';
import { $, addDisposableListener, append, EventHelper, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { currentArtifactVersion, isPageFile, IVoltArtifact, IVoltArtifactVersion, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IResourceLabel, ResourceLabels } from '../../../../browser/labels.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IAgentArtifactActions } from './agentArtifactActions.js';
import { artifactTypeLabel, versionDescription, versionsNewestFirst } from './agentArtifactModel.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { artifactTime } from './agentArtifactVersions.js';

const ARTIFACT_HEIGHT = 48;
const VERSION_HEIGHT = 26;
/** A longer history scrolls inside the card. */
const MAX_HEIGHT = 420;

type CardElement =
	| { readonly type: 'artifact'; readonly artifact: IVoltArtifact; /** What this reply left. */ readonly made: IVoltArtifactVersion; /** The number of what it left, deleted since. */ readonly deleted?: number }
	| { readonly type: 'version'; readonly artifact: IVoltArtifact; readonly version: IVoltArtifactVersion; readonly made: boolean };

interface ICardTemplate {
	readonly row: HTMLElement;
	readonly store: DisposableStore;
}

interface IArtifactTemplate extends ICardTemplate {
	readonly label: IResourceLabel;
	readonly facts: HTMLElement;
	readonly buttons: HTMLElement;
}

class ArtifactRenderer implements ITreeRenderer<CardElement, void, IArtifactTemplate> {

	static readonly ID = 'artifact';
	readonly templateId = ArtifactRenderer.ID;

	constructor(
		private readonly labels: ResourceLabels,
		private readonly toggleHistory: (element: CardElement) => void,
		private readonly service: IAgentArtifactService,
		private readonly actions: IAgentArtifactActions,
		private readonly open: (artifact: IVoltArtifact, version?: IVoltArtifactVersion) => void,
		private readonly play: (artifact: IVoltArtifact) => void,
	) { }

	renderTemplate(container: HTMLElement): IArtifactTemplate {
		const row = append(container, $('.volt-artifact-card-row'));
		const text = append(row, $('.text'));
		const label = this.labels.create(text, { supportHighlights: false });
		return { row, label, facts: append(text, $('.facts')), buttons: append(row, $('.buttons')), store: new DisposableStore() };
	}

	renderElement(node: ITreeNode<CardElement, void>, _index: number, template: IArtifactTemplate): void {
		template.store.clear();
		const element = node.element;
		if (element.type !== 'artifact') {
			return;
		}
		const { artifact, made, deleted } = element;
		template.label.setResource({ resource: this.service.fileResource(artifact), name: artifact.name }, { fileKind: FileKind.FILE, title: artifact.originalPath, extraClasses: ['volt-agent-searchable'] });
		const newer = currentArtifactVersion(artifact).versionNumber - made.versionNumber;
		template.facts.textContent = [
			artifactTypeLabel(artifact),
			deleted ? localize('voltArtifacts.card.deleted', "Version {0} deleted", deleted) : localize('voltArtifacts.card.version', "Version {0}", made.versionNumber),
			// A reply further up: its version is not the one to look at any more.
			newer > 0 || deleted ? localize('voltArtifacts.card.newer', "{0} is current", versionLabel(currentArtifactVersion(artifact)))
				: made.versionNumber === 1 ? localize('voltArtifacts.card.created', "Created {0}", artifactTime(made.createdAt)) : localize('voltArtifacts.card.updated', "Updated {0}", artifactTime(made.createdAt)),
		].join(' \u00b7 ');
		template.buttons.replaceChildren();
		if (isPageFile(artifact.name)) {
			this.button(template, Codicon.play, localize('voltArtifacts.play', "Play"), () => this.play(artifact));
		}
		this.button(template, Codicon.eye, localize('voltArtifacts.preview', "Preview"), () => this.open(artifact, made));
		this.button(template, Codicon.desktopDownload, localize('voltArtifacts.menu.download', "Download"), () => this.actions.download(artifact, made));
		const history = this.button(template, node.collapsed ? Codicon.history : Codicon.chevronUp, localize('voltArtifacts.history', "Version History"), () => this.toggleHistory(element));
		history.setAttribute('aria-expanded', String(!node.collapsed));
		if (artifact.versions.length > 1) {
			append(history, $('span.count')).textContent = String(artifact.versions.length);
		}
	}

	private button(template: IArtifactTemplate, icon: ThemeIcon, label: string, run: () => unknown): HTMLButtonElement {
		const button = append(template.buttons, $('button.volt-artifact-icon')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		for (const type of ['mousedown', 'dblclick']) {
			template.store.add(addDisposableListener(button, type, e => e.stopPropagation()));
		}
		template.store.add(addDisposableListener(button, 'click', e => {
			EventHelper.stop(e, true);
			void run();
		}));
		return button;
	}

	disposeTemplate(template: IArtifactTemplate): void {
		template.store.dispose();
		template.label.dispose();
	}
}

interface IVersionTemplate extends ICardTemplate {
	readonly number: HTMLElement;
	readonly description: HTMLElement;
	readonly time: HTMLElement;
	readonly mark: HTMLElement;
}

class CardVersionRenderer implements ITreeRenderer<CardElement, void, IVersionTemplate> {

	static readonly ID = 'version';
	readonly templateId = CardVersionRenderer.ID;

	renderTemplate(container: HTMLElement): IVersionTemplate {
		const row = append(container, $('.volt-artifact-card-version'));
		return { row, mark: append(row, $('span.mark')), number: append(row, $('span.number')), description: append(row, $('span.description')), time: append(row, $('span.time')), store: new DisposableStore() };
	}

	renderElement(node: ITreeNode<CardElement, void>, _index: number, template: IVersionTemplate): void {
		const element = node.element;
		if (element.type !== 'version') {
			return;
		}
		const { artifact, version } = element;
		const current = version.id === artifact.currentVersionId;
		template.row.classList.toggle('current', current);
		template.row.classList.toggle('made', element.made);
		template.mark.replaceChildren(renderIcon(current ? Codicon.circleFilled : Codicon.circle));
		template.number.textContent = versionLabel(version);
		template.description.textContent = versionDescription(artifact, version);
		template.time.textContent = current ? localize('voltArtifacts.current', "Current") : artifactTime(version.createdAt);
	}

	disposeTemplate(template: IVersionTemplate): void {
		template.store.dispose();
	}
}

/**
 * The files a reply produced, under it: each with Preview, Download and its history, which folds
 * out in place. Rows name artifacts by id, so a card far up a chat still opens a file that was
 * renamed, changed or deleted since.
 */
export class AgentArtifactCard extends Disposable {

	private readonly tree: WorkbenchObjectTree<CardElement>;
	private readonly rows: HTMLElement;
	private readonly title: HTMLElement;
	private key = '';

	constructor(
		private readonly element: HTMLElement,
		private readonly sessionId: string,
		private readonly messageId: string,
		labels: ResourceLabels,
		/** Artifacts whose history the user unfolded here, and the cards folded to their header (`card:<message>`), kept by the chat across redraws. */
		private readonly unfolded: Set<string>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IAgentArtifactService private readonly service: IAgentArtifactService,
		@IAgentArtifactActions private readonly actions: IAgentArtifactActions,
	) {
		super();
		element.classList.add('volt-artifact-card', 'show-file-icons');
		this.title = this.createHeader();
		this.rows = append(element, $('.volt-artifact-card-rows'));
		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<CardElement>, 'AgentArtifactCard', this.rows,
			{
				getHeight: (row: CardElement) => row.type === 'artifact' ? ARTIFACT_HEIGHT : VERSION_HEIGHT,
				getTemplateId: (row: CardElement) => row.type === 'artifact' ? ArtifactRenderer.ID : CardVersionRenderer.ID,
			},
			[
				new ArtifactRenderer(labels, row => this.tree.toggleCollapsed(row), service, actions, (artifact, version) => this.open(artifact, version), artifact => void actions.play(artifact, sessionId)),
				new CardVersionRenderer(),
			],
			{
				identityProvider: { getId: (row: CardElement) => row.type === 'artifact' ? row.artifact.id : row.version.id },
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('voltArtifacts.card.aria', "Artifacts"),
					getAriaLabel: (row: CardElement) => row.type === 'artifact'
						? localize('voltArtifacts.card.rowAria', "{0}, version {1}", row.artifact.name, row.made.versionNumber)
						: localize('voltArtifacts.versionAria', "{0}, {1}, {2}", versionLabel(row.version), versionDescription(row.artifact, row.version), artifactTime(row.version.createdAt)),
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (row: CardElement) => row.type === 'artifact' ? row.artifact.name : versionLabel(row.version) },
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				hideTwistiesOfChildlessElements: true,
				renderIndentGuides: RenderIndentGuides.None,
				// A row opens; its history folds out by its own button (or Right on the keyboard).
				expandOnlyOnTwistieClick: true,
				// The wheel goes to the chat once the card has no further to scroll.
				alwaysConsumeMouseWheel: false,
			}
		));
		this._register(this.tree.onDidOpen(e => {
			const row = e.element;
			if (row) {
				this.open(row.artifact, row.type === 'artifact' ? row.made : row.version);
			}
		}));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const row = e.node.element;
			if (row?.type === 'artifact') {
				if (e.node.collapsed) {
					this.unfolded.delete(row.artifact.id);
				} else {
					this.unfolded.add(row.artifact.id);
				}
				this.tree.rerender(row);
			}
			this.layout();
		}));
		this._register(this.tree.onContextMenu(e => {
			const row = e.element;
			if (row) {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				contextMenuService.showContextMenu({
					getAnchor: () => isHTMLElement(e.anchor) ? e.anchor : { x: e.anchor.posx, y: e.anchor.posy },
					getActions: () => this.actions.menu(row.artifact, row.type === 'version' ? row.version : undefined, this.sessionId),
				});
			}
		}));
		this._register(service.onDidChange(() => this.update()));
		this.update();
	}

	/** The Files Changed card's header (agentEditor.css): a chevron and the count; a click anywhere on it folds the card. */
	private createHeader(): HTMLElement {
		const header = append(this.element, $('.volt-agent-turn-files-header'));
		const fold = append(header, $('button.volt-agent-turn-files-fold')) as HTMLButtonElement;
		fold.type = 'button';
		const title = append(header, $('span.volt-agent-turn-files-title'));
		const key = `card:${this.messageId}`;
		const paint = () => {
			const folded = this.unfolded.has(key);
			this.element.classList.toggle('folded', folded);
			fold.replaceChildren(renderIcon(folded ? Codicon.chevronRight : Codicon.chevronDown));
			fold.setAttribute('aria-expanded', String(!folded));
			const label = folded ? localize('voltArtifacts.card.expand', "Show Artifacts") : localize('voltArtifacts.card.collapse', "Hide Artifacts");
			fold.setAttribute('aria-label', label);
			setAgentTooltip(fold, label);
		};
		paint();
		this._register(addDisposableListener(header, 'click', e => {
			EventHelper.stop(e, true);
			if (!this.unfolded.delete(key)) {
				this.unfolded.add(key);
			}
			paint();
			this.layout();
		}));
		return title;
	}

	private open(artifact: IVoltArtifact, version?: IVoltArtifactVersion): void {
		const older = version && version.id !== artifact.currentVersionId;
		void this.actions.open(artifact, older ? { versionId: version.id } : {}, this.sessionId);
	}

	private update(): void {
		const made = this.service.ofTurn(this.sessionId, this.messageId);
		const key = JSON.stringify(made.map(({ artifact, version, deleted }) => [artifact.id, artifact.name, artifact.originalPath, version.id, deleted, artifact.versions.map(candidate => candidate.id)]));
		if (key === this.key) {
			return;
		}
		this.key = key;
		this.element.hidden = !made.length;
		this.title.textContent = made.length === 1 ? localize('voltArtifacts.card.one', "1 Artifact") : localize('voltArtifacts.card.many', "{0} Artifacts", made.length);
		this.tree.setChildren(null, made.map(({ artifact, version, deleted }): IObjectTreeElement<CardElement> => ({
			element: { type: 'artifact', artifact, made: version, ...(deleted ? { deleted } : {}) },
			collapsible: true,
			collapsed: !this.unfolded.has(artifact.id),
			children: versionsNewestFirst(artifact).map(candidate => ({ element: { type: 'version' as const, artifact, version: candidate, made: !deleted && candidate.id === version.id } })),
		})));
		this.layout();
	}

	private layout(): void {
		const height = Math.min(this.tree.contentHeight, MAX_HEIGHT);
		this.rows.style.height = `${height}px`;
		this.tree.layout(height);
	}
}
