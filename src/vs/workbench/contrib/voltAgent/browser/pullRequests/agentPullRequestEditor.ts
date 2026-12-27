/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentPullRequests.css';
import { $, append, Dimension } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { AgentPullRequestCreateView } from './agentPullRequestCreateView.js';
import { AGENT_PULL_REQUEST_EDITOR_ID, AgentPullRequestEditorInput } from './agentPullRequestEditorInput.js';
import { AgentPullRequestView } from './agentPullRequestView.js';
import { AgentSurfaceHost } from '../workspace/agentSurfaceHost.js';

/** The pull request page's own right panel (a page's id, not a chat's: the `volt-` prefix says so). */
const PULL_REQUEST_TOOLS_ID = 'volt-pull-request-tools';

export class AgentPullRequestEditor extends EditorPane {

	static readonly ID = AGENT_PULL_REQUEST_EDITOR_ID;

	private frame!: HTMLElement;
	private container!: HTMLElement;
	private surfaceHost: AgentSurfaceHost | undefined;
	private readonly view = this._register(new MutableDisposable<AgentPullRequestView>());
	private readonly createView = this._register(new MutableDisposable<AgentPullRequestCreateView>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(AgentPullRequestEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected createEditor(parent: HTMLElement): void {
		this.frame = append(parent, $('.volt-pr-editor-frame'));
		this.container = append(this.frame, $('.volt-pr-editor'));
		// As a main page the pull request has a right panel of its own (like Git Graph's and Skills &
		// Plugins'): what it opens (Volt Client, files) shows there as tabs, beside the page. Inside a
		// chat's tools the page is nested, and opens go to that chat's panel instead.
		this.surfaceHost = this._register(this.instantiationService.createInstance(AgentSurfaceHost, this.frame, this.container));
		this.surfaceHost.lazySession = PULL_REQUEST_TOOLS_ID;
	}

	override async setInput(input: AgentPullRequestEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		if (input.target.kind === 'new') {
			this.view.clear();
			if (!this.createView.value) {
				const view = this.instantiationService.createInstance(AgentPullRequestCreateView, this.container);
				view.onDidCreate(pr => {
					const current = this.input;
					if (!(current instanceof AgentPullRequestEditorInput)) {
						return;
					}
					const next = this.instantiationService.createInstance(AgentPullRequestEditorInput, { kind: 'pr', repo: pr.repo, number: pr.number }, current.sessionId);
					void this.group.replaceEditors([{ editor: current, replacement: next, options: { pinned: true } }]);
				});
				this.createView.value = view;
			}
			this.createView.value.setTarget(input.target.folder, input.sessionId);
			return;
		}
		this.createView.clear();
		if (!this.view.value) {
			this.view.value = this.instantiationService.createInstance(AgentPullRequestView, this.container);
		}
		this.view.value.setInput(input);
		this.view.value.setVisible(this.isVisible());
	}

	override clearInput(): void {
		this.view.value?.setInput(undefined);
		this.view.value?.setVisible(false);
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.view.value?.setVisible(visible);
		if (visible) {
			void this.createView.value?.refreshIfStale();
		}
	}

	/** Opening the tab again (it was already open) reads it again. */
	override setOptions(options: IEditorOptions | undefined): void {
		super.setOptions(options);
		void this.createView.value?.refreshIfStale();
		void this.view.value?.load(false);
	}

	override focus(): void {
		super.focus();
		this.view.value?.focus();
	}

	layout(dimension: Dimension): void {
		// The frame takes the editor's size; the right panel takes its share and the page the rest.
		this.frame.style.width = `${dimension.width}px`;
		this.frame.style.height = `${dimension.height}px`;
		this.surfaceHost?.layout(dimension);
	}
}
