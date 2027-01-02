/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Volt's workbench on phones and touch screens (the browser only). The window takes two classes
// the web stylesheet keys on: `volt-web-phone` below a phone's width and `volt-web-touch` without
// hover. On a phone the title bar keeps the chat's own controls and moves the rest into a "…"
// menu; on a tablet the agents drawer opens and closes with a swipe.

import './mobile/voltMobileWorkbench.contribution.js';
import { $, addDisposableListener, getWindow } from '../../../../../base/browser/dom.js';
import { findHorizontalScroller } from '../../../../../base/browser/ui/voltMobile/voltDragScroll.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { TOGGLE_MOBILE_TERMINAL_COMMAND_ID } from './mobile/voltMobileNavigation.js';
import { showMobileMorePage } from './mobile/voltMobileMore.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NEW_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { AGENT_HOME_NEW_CHAT_ICON_PATH } from '../home/agentHomeIcons.js';

/** The width below which the window lays out for a phone (agentSurfaceHost.ts lays the tools over the chat below it too). */
const PHONE_QUERY = '(max-width: 600px)';
const TOUCH_QUERY = '(hover: none)';

/** How far a finger moves before the drawer opens or closes. */
const SWIPE_DISTANCE = 56;

interface IOverflowControl {
	readonly selector: string;
	readonly icon: ThemeIcon;
	/** The row's name when the control's own label says less on a phone. */
	readonly label?: (control: HTMLElement) => string;
	/** Runs instead of clicking the control (a phone opens it its own way). */
	readonly command?: string;
}

/**
 * Title bar controls a phone moves into the "…" menu (hidden by voltWorkbenchWeb.css), in menu order:
 * the chat's search, its open tabs and files (the right panel), the terminal, and the IDE layout.
 */
const OVERFLOW_CONTROLS: readonly IOverflowControl[] = [
	{ selector: '.volt-agent-primary-header-search', icon: Codicon.search },
	{ selector: '.volt-agent-right-panel-toggle', icon: Codicon.layoutSidebarRight, label: () => localize('voltWeb.openTabs', "Open Tabs") },
	{ selector: '.volt-agent-files-panel-toggle', icon: Codicon.files, label: () => localize('voltWeb.files', "Files") },
	{
		selector: '.volt-agent-bottom-panel-toggle',
		icon: Codicon.terminal,
		label: control => control.getAttribute('aria-expanded') === 'true' ? localize('voltWeb.closeTerminal', "Close Terminal") : localize('voltWeb.terminal', "Terminal"),
		command: TOGGLE_MOBILE_TERMINAL_COMMAND_ID,
	},
	{ selector: '.volt-agent-switch-to-ide', icon: Codicon.code },
];

class VoltWebTouchContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltWebTouch';

	private readonly more: HTMLButtonElement;
	/** A phone's New Agent: the first segment of the title bar's group, More the last (voltMobileWorkbench.css). */
	private readonly newAgent: HTMLButtonElement;

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		const root = layoutService.mainContainer;
		this.trackQuery(root, PHONE_QUERY, 'volt-web-phone');
		this.trackQuery(root, TOUCH_QUERY, 'volt-web-touch');

		this.more = $('button.volt-agent-titlebar-toggle.volt-web-titlebar-more.volt-titlebar-control') as HTMLButtonElement;
		this.more.type = 'button';
		this.more.appendChild(renderIcon(Codicon.ellipsis));
		this.more.setAttribute('aria-label', localize('voltWeb.titlebarMore', "More Actions"));
		this.more.setAttribute('aria-haspopup', 'menu');
		this._register(toDisposable(() => this.more.remove()));
		this._register(addDisposableListener(this.more, 'click', () => this.showMore()));

		this.newAgent = $('button.volt-agent-titlebar-toggle.volt-mobile-titlebar-new.volt-titlebar-control') as HTMLButtonElement;
		this.newAgent.type = 'button';
		this.newAgent.appendChild(createNewAgentIcon(this.newAgent.ownerDocument));
		this.newAgent.setAttribute('aria-label', localize('voltWeb.newAgent', "New Agent"));
		this._register(toDisposable(() => this.newAgent.remove()));
		this._register(addDisposableListener(this.newAgent, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
		}));
		// The title bar's toggles are built by the agent layout once it is up; the button joins them then.
		this._register(layoutService.onDidLayoutMainContainer(() => this.mountMore()));
		this.mountMore();

		this.installDrawerSwipe(root);
	}

	private trackQuery(root: HTMLElement, query: string, className: string): void {
		const list = getWindow(root).matchMedia(query);
		const sync = () => root.classList.toggle(className, list.matches);
		sync();
		list.addEventListener('change', sync);
		this._register(toDisposable(() => {
			list.removeEventListener('change', sync);
			root.classList.remove(className);
		}));
	}

	private mountMore(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the agent layout draws the title bar's toggles
		const toggles = this.layoutService.mainContainer.querySelector<HTMLElement>('.part.titlebar .volt-agent-titlebar-toggles');
		if (toggles && this.more.parentElement !== toggles) {
			toggles.appendChild(this.more);
		}
		if (toggles && toggles.firstElementChild !== this.newAgent) {
			toggles.prepend(this.newAgent);
		}
	}

	private showMore(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the title bar and its controls are the agent layout's
		const titlebar = this.layoutService.mainContainer.querySelector<HTMLElement>('.part.titlebar');
		const items: IVoltMenuItem<{ readonly control: HTMLElement; readonly command?: string }>[] = [];
		const phone = this.layoutService.mainContainer.classList.contains('volt-mobile-phone');
		for (const { selector, icon, label: labelFor, command } of OVERFLOW_CONTROLS) {
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- mirrors the layout's own controls by their class
			const control = titlebar?.querySelector<HTMLElement>(selector);
			const own = control?.getAttribute('aria-label');
			if (control && own) {
				const label = labelFor?.(control) ?? own;
				items.push({ id: selector, label, icon, disabled: control.classList.contains('is-disabled') || control.hasAttribute('disabled'), data: { control, command: phone ? command : undefined } });
			}
		}
		// A phone's last row opens the More page: Search, Source Control, Extensions, the command palette and the rest.
		const all: IVoltMenuItem<{ readonly control?: HTMLElement; readonly command?: string; readonly morePage?: boolean }>[] = phone
			? [...items, { id: 'volt.mobile.morePage', label: localize('voltWeb.morePage', "More"), icon: Codicon.ellipsis, data: { morePage: true } }]
			: items;
		if (!all.length) {
			return;
		}
		showVoltMenu(this.contextViewService, {
			anchor: this.more,
			align: 'right',
			ariaLabel: localize('voltWeb.titlebarMore', "More Actions"),
			sections: [{ id: 'titlebar', items: all }],
			onPick: item => {
				if (item.data.morePage) {
					this.instantiationService.invokeFunction(showMobileMorePage);
				} else if (item.data.command) {
					void this.commandService.executeCommand(item.data.command);
				} else {
					item.data.control?.click();
				}
			},
		});
	}

	/**
	 * The agents list as a drawer: a swipe to the right over the chat opens it, one to the left over
	 * the list closes it, as the scrim's tap does. Whatever scrolls sideways, and text being edited or
	 * selected, keeps its own drag. A phone has no drawer: its lists are tabs of the bottom bar (Home,
	 * Inbox), and a swipe from the left edge over a chat goes back to them (voltMobileChatChrome.ts).
	 */
	private installDrawerSwipe(root: HTMLElement): void {
		let start: { readonly x: number; readonly y: number; readonly open: boolean } | undefined;
		this._register(addDisposableListener(root, 'touchstart', (e: TouchEvent) => {
			start = undefined;
			const target = e.target as HTMLElement | null;
			if (e.touches.length !== 1 || !target || root.classList.contains('volt-mobile-phone')) {
				return;
			}
			const open = root.classList.contains('volt-agent-drawer-open');
			const over = open ? target.closest('.part.auxiliarybar')
				: root.classList.contains('volt-agent-drawer-mode') && target.closest('.part.editor') && !target.closest('.volt-agent-tools-area, .monaco-editor, .xterm, iframe, input, textarea') && !findHorizontalScroller(target, root);
			if (over) {
				start = { x: e.touches[0].clientX, y: e.touches[0].clientY, open };
			}
		}, { passive: true }));
		this._register(addDisposableListener(root, 'touchend', (e: TouchEvent) => {
			const touch = e.changedTouches[0];
			const from = start;
			start = undefined;
			if (!from || !touch || (!from.open && getWindow(root).getSelection()?.isCollapsed === false)) {
				return;
			}
			const dx = touch.clientX - from.x;
			const dy = touch.clientY - from.y;
			if (Math.abs(dx) > SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.5 && (from.open ? dx < 0 : dx > 0)) {
				this.layoutService.setPartHidden(from.open, Parts.AUXILIARYBAR_PART);
			}
		}, { passive: true }));
		this._register(addDisposableListener(root, 'touchcancel', () => start = undefined, { passive: true }));
	}
}

/**
 * The paper plane of the sidebar's New Chat row (agentTitlebarHeader.ts draws the desktop's): the
 * view box is cropped so the plane fills the icon's box as the other segments' icons do.
 */
function createNewAgentIcon(doc: Document): SVGSVGElement {
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '1.1 1.1 21.8 21.8');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', AGENT_HOME_NEW_CHAT_ICON_PATH);
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.36');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	return svg;
}

registerWorkbenchContribution2(VoltWebTouchContribution.ID, VoltWebTouchContribution, WorkbenchPhase.AfterRestored);
