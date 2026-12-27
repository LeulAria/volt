/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { formatArtifactSize, IVoltArtifact, IVoltArtifactVersion, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IAgentArtifactActions } from './agentArtifactActions.js';
import { versionDescription, versionsNewestFirst } from './agentArtifactModel.js';

const ROW_HEIGHT = 48;

interface IVersionRow {
	readonly artifact: IVoltArtifact;
	readonly version: IVoltArtifactVersion;
}

interface IVersionTemplate {
	readonly container: HTMLElement;
	readonly mark: HTMLElement;
	readonly number: HTMLElement;
	readonly description: HTMLElement;
	readonly badge: HTMLElement;
	readonly facts: HTMLElement;
}

/** "Just now", "5 min ago", "Oct 2": when something was made, as short as it can be said. */
export function artifactTime(at: number): string {
	if (Date.now() - at < 60_000) {
		return localize('voltArtifacts.justNow', "just now");
	}
	const days = (Date.now() - at) / 86_400_000;
	return days < 7 ? fromNow(at, true) : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) });
}

class VersionRenderer implements IListRenderer<IVersionRow, IVersionTemplate> {

	readonly templateId = 'artifactVersion';

	renderTemplate(container: HTMLElement): IVersionTemplate {
		container.classList.add('volt-artifact-version-row');
		const mark = append(container, $('span.mark'));
		const text = append(container, $('.text'));
		const line = append(text, $('.line'));
		return {
			container, mark,
			number: append(line, $('span.number')),
			description: append(line, $('span.description')),
			facts: append(text, $('.facts')),
			badge: append(container, $('span.badge')),
		};
	}

	renderElement({ artifact, version }: IVersionRow, _index: number, template: IVersionTemplate): void {
		const current = version.id === artifact.currentVersionId;
		template.container.classList.toggle('current', current);
		template.container.classList.toggle('oldest', version === artifact.versions[0]);
		template.container.classList.toggle('newest', version === artifact.versions[artifact.versions.length - 1]);
		template.mark.replaceChildren(renderIcon(current ? Codicon.circleFilled : Codicon.circle));
		template.number.textContent = versionLabel(version);
		template.description.textContent = versionDescription(artifact, version);
		template.description.title = versionDescription(artifact, version);
		template.facts.textContent = `${artifactTime(version.createdAt)} \u00b7 ${formatArtifactSize(version.size)}`;
		template.facts.title = new Date(version.createdAt).toLocaleString();
		template.badge.textContent = current ? localize('voltArtifacts.current', "Current") : '';
	}

	disposeTemplate(): void { }
}

/** An artifact's history as a list, newest first, joined by a line as commits are in a graph. */
export class AgentArtifactVersionList extends Disposable {

	private readonly _onDidPick = this._register(new Emitter<IVoltArtifactVersion>());
	readonly onDidPick = this._onDidPick.event;

	private readonly list: WorkbenchList<IVersionRow>;
	private rows: IVersionRow[] = [];
	private showing = false;

	constructor(
		private readonly host: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IAgentArtifactActions actions: IAgentArtifactActions,
	) {
		super();
		host.classList.add('volt-artifact-versions');
		const delegate: IListVirtualDelegate<IVersionRow> = { getHeight: () => ROW_HEIGHT, getTemplateId: () => 'artifactVersion' };
		this.list = this._register(instantiationService.createInstance(WorkbenchList<IVersionRow>, 'ArtifactVersions', host, delegate, [new VersionRenderer()], {
			identityProvider: { getId: row => row.version.id },
			multipleSelectionSupport: false,
			setRowLineHeight: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltArtifacts.history', "Version History"),
				getAriaLabel: ({ artifact, version }) => localize('voltArtifacts.versionAria', "{0}, {1}, {2}", versionLabel(version), versionDescription(artifact, version), artifactTime(version.createdAt)),
			},
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: ({ artifact, version }) => `${versionLabel(version)} ${versionDescription(artifact, version)}` },
		}));
		this._register(this.list.onDidChangeSelection(e => {
			const row = e.elements[0];
			if (row && !this.showing) {
				this._onDidPick.fire(row.version);
			}
		}));
		this._register(this.list.onContextMenu(e => {
			const row = e.element;
			if (row) {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				contextMenuService.showContextMenu({
					getAnchor: () => isHTMLElement(e.anchor) ? e.anchor : { x: e.anchor.posx, y: e.anchor.posy },
					getActions: () => actions.menu(row.artifact, row.version),
				});
			}
		}));
	}

	/** Lists `artifact`'s versions with `shown` selected. */
	show(artifact: IVoltArtifact, shown: IVoltArtifactVersion): void {
		this.showing = true;
		try {
			this.rows = versionsNewestFirst(artifact).map(version => ({ artifact, version }));
			this.list.splice(0, this.list.length, this.rows);
			const index = this.rows.findIndex(row => row.version.id === shown.id);
			this.list.setSelection(index < 0 ? [] : [index]);
			this.list.setFocus(index < 0 ? [] : [index]);
			if (index >= 0) {
				this.list.reveal(index);
			}
		} finally {
			this.showing = false;
		}
	}

	layout(): void {
		this.list.layout(this.host.clientHeight, this.host.clientWidth);
	}
}
