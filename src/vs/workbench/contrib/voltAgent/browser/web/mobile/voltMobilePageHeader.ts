/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The left side of a phone's title bar: each page's own header. A bottom-bar destination's first
// page (Pull Requests, Automations) has its name as a large title and no Back; a page opened past
// or from one (a PR, an automation, Usage, notes) has Back and its title; a chat has its title after
// the chat's own Back (voltMobileChatChrome.ts, which mounts this beside it). The title is the
// title bar's last breadcrumb, or the open editor's name (agentTitlebarHeader.ts hides the crumbs
// on a phone, voltMobileWorkbench.css).

import { $, addDisposableListener, append, getWindow } from '../../../../../../base/browser/dom.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { AGENT_NAV_BACK_COMMAND_ID, canAgentNavGoBack } from '../../chrome/agentNav.contribution.js';
import { agentBreadcrumbs, onDidRenderAgentTitlebar } from '../../chrome/agentTitlebarHeader.js';
import { IVoltCrumb } from '../../chrome/voltBreadcrumbs.js';
import { AgentEditorInput } from '../../editor/agentEditorInput.js';
import { IVoltMobileDestination, MOBILE_CHAT_BACK_COMMAND_ID, renderStrokeIcon, VoltMobileDestinations, VoltMobileStrokeIcon } from './voltMobileNavigation.js';

/** Lucide's chevron-left: a chat's Back and a page's. */
export const MOBILE_CHEVRON_LEFT_ICON: VoltMobileStrokeIcon = [['path', { d: 'm15 18-6-6 6-6' }]];

/** What the header shows: a chat, a destination's first page, or a page past or from one. */
type PageKind = 'chat' | 'root' | 'detail';

interface IPageHeaderState {
	readonly kind: PageKind;
	readonly title: string;
	/** The nearest crumb before the last that goes somewhere: one level up, where Back leads first. */
	readonly up?: IVoltCrumb;
}

export class VoltMobilePageHeader extends Disposable {

	readonly element: HTMLElement;
	private readonly back: HTMLButtonElement;
	private readonly title: HTMLElement;
	private state: IPageHeaderState = { kind: 'root', title: '' };
	private frame: number | undefined;

	constructor(
		private readonly root: HTMLElement,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IEditorService editorService: IEditorService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
	) {
		super();
		this.element = $('.volt-mobile-page-header');
		// A round icon button (`volt-touch-icon`: the workbench's touch feedback presses and ripples it).
		this.back = append(this.element, $('button.volt-mobile-page-back.volt-touch-icon')) as HTMLButtonElement;
		this.back.type = 'button';
		this.back.setAttribute('aria-label', localize('voltMobile.page.back', "Back"));
		this.back.appendChild(renderStrokeIcon(this.back.ownerDocument, MOBILE_CHEVRON_LEFT_ICON, 'volt-mobile-page-back-icon'));
		this.title = append(this.element, $('span.volt-mobile-page-title'));
		this.title.setAttribute('role', 'heading');
		this.title.setAttribute('aria-level', '1');
		this._register(addDisposableListener(this.back, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.goBack();
		}));
		this._register(toDisposable(() => {
			this.element.remove();
			if (this.frame !== undefined) {
				getWindow(this.root).cancelAnimationFrame(this.frame);
			}
		}));

		// The title bar draws again when the page, its crumbs or the chat's name change.
		this._register(onDidRenderAgentTitlebar(() => this.update()));
		this._register(VoltMobileDestinations.onDidChangeActive(() => this.schedule()));
		this._register(editorService.onDidActiveEditorChange(() => this.schedule()));
		this._register(layoutService.onDidLayoutMainContainer(() => this.schedule()));
		this.update();
	}

	private schedule(): void {
		if (this.frame === undefined) {
			this.frame = getWindow(this.root).requestAnimationFrame(() => {
				this.frame = undefined;
				this.update();
			});
		}
	}

	private update(): void {
		const editor = this.editorGroupsService.mainPart.activeGroup?.activeEditor ?? undefined;
		const state = this.instantiationService.invokeFunction(accessor => this.read(accessor, editor));
		this.state = state;
		for (const kind of ['chat', 'root', 'detail'] as const) {
			this.element.classList.toggle(kind, state.kind === kind);
		}
		if (this.title.textContent !== state.title) {
			this.title.textContent = state.title;
		}
		// Back shows on a detail page only (voltMobileWorkbench.css keys on the kind's class).
		this.back.setAttribute('aria-hidden', String(state.kind !== 'detail'));
		this.back.tabIndex = state.kind === 'detail' ? 0 : -1;
	}

	private read(accessor: ServicesAccessor, editor: EditorInput | undefined): IPageHeaderState {
		const name = editor?.getName()?.replace(/\r?\n/g, ' ').trim() ?? '';
		if (editor instanceof AgentEditorInput) {
			return { kind: 'chat', title: name };
		}
		const destination = this.activeDestination(accessor);
		if (destination && this.isRoot(accessor, destination)) {
			return { kind: 'root', title: destination.label };
		}
		const crumbs = agentBreadcrumbs()?.items ?? [];
		const last = crumbs[crumbs.length - 1];
		let up: IVoltCrumb | undefined;
		for (let i = crumbs.length - 2; i >= 0 && !up; i--) {
			// A crumb with choices opens a picker; only a plain link goes up a level.
			if (crumbs[i].run && !crumbs[i].choices) {
				up = crumbs[i];
			}
		}
		return { kind: 'detail', title: last?.label || name, up };
	}

	/** The bar's lit tab, as the bar reads it: the first listed destination that is on screen. */
	private activeDestination(accessor: ServicesAccessor): IVoltMobileDestination | undefined {
		return VoltMobileDestinations.getAll().find(d => {
			if (d.primary || (d.when && !this.contextKeyService.contextMatchesRules(d.when))) {
				return false;
			}
			try {
				return d.isActive(accessor);
			} catch {
				return false;
			}
		});
	}

	private isRoot(accessor: ServicesAccessor, destination: IVoltMobileDestination): boolean {
		try {
			return destination.isRoot?.(accessor) ?? true;
		} catch {
			return false;
		}
	}

	/**
	 * One level up inside the page (an automation back to the list), else the window's history as
	 * its Back does, else the tab the page was opened from (Home when there is none).
	 */
	private goBack(): void {
		voltHaptic('tick');
		const up = this.state.up;
		if (up?.run) {
			up.run();
		} else if (canAgentNavGoBack()) {
			void this.commandService.executeCommand(AGENT_NAV_BACK_COMMAND_ID);
		} else {
			void this.commandService.executeCommand(MOBILE_CHAT_BACK_COMMAND_ID);
		}
	}
}
