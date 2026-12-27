/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { artifactVersionOf, currentArtifactVersion, IVoltArtifact, IVoltArtifactVersion, versionLabel, VoltArtifactKind } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { OfficeAnchor } from '../../common/officeProtocol.js';
import { IAgentArtifactService } from './agentArtifactService.js';

export const AGENT_ARTIFACT_EDITOR_ID = 'workbench.editor.voltArtifact';
const AGENT_ARTIFACT_INPUT_ID = 'workbench.input.voltArtifact';

/** What an artifact's tab shows. No `versionId` follows the current version as new ones are made. */
export interface IArtifactView {
	/** Shown once it is open: a range, a slide, a page. */
	readonly at?: OfficeAnchor;
	readonly versionId?: string;
	/** Compared with this earlier version. */
	readonly compareWith?: string;
	/** The version list beside the preview. */
	readonly history?: boolean;
}

export function artifactKindIcon(kind: VoltArtifactKind): ThemeIcon {
	switch (kind) {
		case 'document': return Codicon.fileText;
		case 'spreadsheet': return Codicon.table;
		case 'presentation': return Codicon.preview;
		case 'image': return Codicon.fileMedia;
		case 'video': return Codicon.deviceCameraVideo;
		case 'audio': return Codicon.unmute;
		case 'other': return Codicon.file;
	}
}

/** One artifact in a tab, by its id: the tab outlives a rename, a move and a deleted file. */
export class AgentArtifactInput extends EditorInput {

	static readonly ID = AGENT_ARTIFACT_INPUT_ID;

	private readonly _onDidChangeView = this._register(new Emitter<void>());
	readonly onDidChangeView = this._onDidChangeView.event;

	/** Named after the file, for the tab's file icon; nothing reads it. */
	readonly resource: URI;
	private name: string;

	constructor(
		readonly artifactId: string,
		private _view: IArtifactView,
		name: string | undefined,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
	) {
		super();
		this.name = artifacts.get(artifactId)?.name ?? name ?? localize('voltArtifacts.tab', "Artifact");
		this.resource = URI.from({ scheme: 'volt-artifact', path: `/${artifactId}/${this.name}` });
		this._register(artifacts.onDidChange(() => {
			const now = artifacts.get(artifactId)?.name;
			if (now && now !== this.name) {
				this.name = now;
				this._onDidChangeLabel.fire();
			}
		}));
	}

	get view(): IArtifactView {
		return this._view;
	}

	set view(view: IArtifactView) {
		this._view = view;
		this._onDidChangeView.fire();
		this._onDidChangeLabel.fire();
	}

	get artifact(): IVoltArtifact | undefined {
		return this.artifacts.get(this.artifactId);
	}

	/** The version on show: the one picked, or the current one (also when the picked one was deleted). */
	get version(): IVoltArtifactVersion | undefined {
		const artifact = this.artifact;
		return artifact && (artifactVersionOf(artifact, this._view.versionId) ?? currentArtifactVersion(artifact));
	}

	override get typeId(): string {
		return AgentArtifactInput.ID;
	}

	override get editorId(): string {
		return AGENT_ARTIFACT_EDITOR_ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Readonly;
	}

	override getName(): string {
		return this.name;
	}

	override getDescription(): string | undefined {
		const artifact = this.artifact;
		const version = this.version;
		return artifact && version && version.id !== artifact.currentVersionId ? versionLabel(version) : undefined;
	}

	override getTitle(verbosity?: Verbosity): string {
		return verbosity === Verbosity.LONG ? this.artifact?.originalPath ?? this.name : this.name;
	}

	override getIcon(): ThemeIcon | undefined {
		return artifactKindIcon(this.artifact?.kind ?? 'other');
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof AgentArtifactInput && other.artifactId === this.artifactId);
	}
}

export class AgentArtifactInputSerializer implements IEditorSerializer {

	canSerialize(editor: EditorInput): boolean {
		return editor instanceof AgentArtifactInput;
	}

	serialize(editor: EditorInput): string | undefined {
		return editor instanceof AgentArtifactInput ? JSON.stringify({ id: editor.artifactId, name: editor.getName(), view: editor.view }) : undefined;
	}

	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput | undefined {
		try {
			const data = JSON.parse(raw) as { id?: unknown; name?: unknown; view?: IArtifactView };
			return typeof data.id === 'string' ? instantiationService.createInstance(AgentArtifactInput, data.id, data.view ?? {}, typeof data.name === 'string' ? data.name : undefined) : undefined;
		} catch {
			return undefined;
		}
	}
}
