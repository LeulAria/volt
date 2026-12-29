/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltPluginUiService } from '../../../voltCustomize/browser/voltPluginUi.js';
import { IVoltFeatureService } from '../../../voltCustomize/common/voltFeatures.js';
import { IVoltSlotService, VOLT_ADDITIONAL_VIEWS, VOLT_SLOT_ITEMS } from '../../../voltCustomize/common/voltSlots.js';
import { OPEN_AGENT_USAGE_COMMAND_ID } from '../../../voltUsage/common/voltUsage.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IAgentFleetProcessesService } from '../fleet/agentFleetProcesses.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { AGENT_FOOTER_ACTIONS, AgentFooterAction } from './agentHomeFooterActions.js';
import { AgentHomeSection, AgentHomeSections } from './agentHomeSections.js';
import { watchRailCount } from './agentRailBadges.js';

/** Mission Control's page; its icon stays out of the column while nothing registers the command. */
export const OPEN_MISSION_CONTROL_COMMAND_ID = 'volt.missionControl.open';

/** The note that some icons moved under Additional Views was read (or never needed). */
const HINT_DISMISSED_KEY = 'volt.agent.iconColumn.hintDismissed';

/** `gap` of the column's groups (agentHomePane.css). */
const ITEM_GAP = 2;
/** Least room between the top group and Settings. */
const GROUP_GAP = 8;

/** An Additional View: the footer action that names and draws it, and the list it shows in the sidebar. */
const ADDITIONAL_VIEW_ACTIONS: Readonly<Record<string, { readonly action: AgentFooterAction; readonly section?: AgentHomeSection }>> = {
	'volt.fleet': { action: 'fleet' },
	'volt.usage': { action: 'usage', section: 'usage' },
	'volt.pullRequestsPage': { action: 'pullRequests', section: 'pullRequests' },
	'volt.customize': { action: 'customize', section: 'customize' },
};

/** How many of the column's items fit in `available`, keeping room for "..." when it shows. */
export function iconColumnVisibleCount(heights: readonly number[], gap: number, available: number, moreHeight: number, moreShown: boolean): number {
	const all = heights.reduce((sum, height) => sum + height + gap, moreShown ? moreHeight : -gap);
	if (all <= available) {
		return heights.length;
	}
	let used = moreHeight;
	let count = 0;
	for (const height of heights) {
		used += height + gap;
		if (used > available) {
			break;
		}
		count++;
	}
	return count;
}

/** The item an arrow key, Home or End moves to; undefined for any other key. */
export function iconColumnMove(key: string, index: number, count: number): number | undefined {
	switch (key) {
		case 'ArrowDown': return count ? (index + 1) % count : undefined;
		case 'ArrowUp': return count ? (Math.max(index, 0) + count - 1) % count : undefined;
		case 'Home': return count ? 0 : undefined;
		case 'End': return count ? count - 1 : undefined;
		default: return undefined;
	}
}

export interface IAgentIconColumnHost {
	readonly bar: HTMLElement;
	/** Where the top group's items end; what the column adds goes before it. */
	readonly topMarker: Comment;
	readonly bottom: HTMLElement;
	readonly sections: AgentHomeSections;
	readonly pluginUi: IVoltPluginUiService | undefined;
	/** The one-time note goes above it. */
	footer(): HTMLElement | undefined;
}

type MoreMenuPick = { readonly kind: 'view'; readonly id: string } | { readonly kind: 'item'; readonly button: HTMLElement };

/**
 * What the agent list's icon column does beyond its icons (agentHomePane.ts draws those): "..." with
 * the Additional Views and whatever a short window has no room for, one tab stop with arrow keys,
 * and the menu that picks which icons show.
 */
export class AgentIconColumn extends Disposable {

	private more: HTMLButtonElement | undefined;
	private current: HTMLElement | undefined;
	private pullRequestNews = 0;
	private hint: HTMLElement | undefined;

	constructor(
		private readonly host: IAgentIconColumnHost,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@IVoltSlotService private readonly slotService: IVoltSlotService,
		@IVoltFeatureService private readonly features: IVoltFeatureService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		const { bar, bottom } = host;
		const window = getWindow(bar);
		const resize = new window.ResizeObserver(() => this.layout());
		resize.observe(bar);
		resize.observe(bottom);
		this._register(toDisposable(() => resize.disconnect()));
		// Badges, lit icons and the update button come and go by themselves; "..." and the tab stop follow.
		const changes = new window.MutationObserver(() => this.sync());
		changes.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
		this._register(toDisposable(() => changes.disconnect()));
		this._register(host.sections.onDidChange(() => this.sync()));
		this._register(addDisposableListener(bar, 'keydown', e => this.onKeyDown(e)));
		this._register(addDisposableListener(bar, 'focusin', e => {
			const item = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.volt-agent-activity-item') : null;
			if (item) {
				this.current = item;
				this.syncTabStops();
			}
		}));
		// An icon of Volt's has its own menu and stops the event; the rest of the column picks its icons.
		this._register(addDisposableListener(bar, 'contextmenu', e => {
			if (e.defaultPrevented || !host.pluginUi) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.showColumnMenu(host.pluginUi, { x: e.clientX, y: e.clientY });
		}));
		void this.history.whenReady.then(() => this.offerHint(), () => undefined);
	}

	/** Adds "..." after the icons just drawn; `store` ends with them. */
	render(store: DisposableStore): void {
		const more = this.more = $('button.volt-agent-activity-item.volt-agent-activity-more.hidden') as HTMLButtonElement;
		more.type = 'button';
		more.setAttribute('aria-haspopup', 'menu');
		more.setAttribute('aria-label', localize('voltAgent.iconColumn.more', "Additional Views"));
		setAgentTooltip(more, localize('voltAgent.iconColumn.more', "Additional Views"), undefined, undefined, 'end');
		more.appendChild(renderIcon(Codicon.ellipsis));
		append(more, $('span.volt-agent-activity-dot.hidden')).setAttribute('aria-hidden', 'true');
		store.add(addDisposableListener(more, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.dismissHint();
			this.showMoreMenu(more);
		}));
		this.host.topMarker.parentNode?.insertBefore(more, this.host.topMarker);
		store.add(toDisposable(() => {
			more.remove();
			this.more = undefined;
		}));

		this.pullRequestNews = 0;
		const views = this.additionalViews();
		if (views.includes('volt.pullRequestsPage')) {
			watchRailCount(getWindow(more), 'pullRequests', '', this.instantiationService, store, count => {
				this.pullRequestNews = count;
				this.sync();
			});
		}
		const processes = views.includes('volt.fleet') ? this.fleetProcesses() : undefined;
		if (processes) {
			store.add(processes.onDidChange(() => this.sync()));
		}
		this.layout();
	}

	private fleetProcesses(): IAgentFleetProcessesService | undefined {
		return this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentFleetProcessesService));
	}

	/** Whether a view's feature is on, so a menu may offer it. */
	isOn(id: string): boolean {
		return this.features.isOn('item', id) && (id !== 'volt.missionControl' || !!CommandsRegistry.getCommand(OPEN_MISSION_CONTROL_COMMAND_ID));
	}

	/** The Additional Views no slot shows. */
	private additionalViews(): string[] {
		const placed = new Set(Object.entries(this.slotService.placement).flatMap(([slot, items]) => slot === 'hidden' ? [] : items));
		return VOLT_ADDITIONAL_VIEWS.filter(id => !placed.has(id) && this.isOn(id));
	}

	private openView(id: string): void {
		const view = ADDITIONAL_VIEW_ACTIONS[id];
		if (!view) {
			return;
		}
		if (view.section) {
			this.host.sections.show(view.section);
		}
		// The public Usage command loads its module when nothing has yet.
		void this.commandService.executeCommand(id === 'volt.usage' ? OPEN_AGENT_USAGE_COMMAND_ID : AGENT_FOOTER_ACTIONS[view.action].command);
	}

	// --- Layout --------------------------------------------------------------------------------

	private topItems(): HTMLElement[] {
		return [...this.host.topMarker.parentElement?.children ?? []].filter((child): child is HTMLElement => isHTMLElement(child) && child !== this.more);
	}

	private overflowed(): HTMLElement[] {
		return this.topItems().filter(item => item.classList.contains('overflowed') && item.classList.contains('volt-agent-activity-item'));
	}

	/** Hides the icons a short window has no room for, last first; "..." lists them. */
	private layout(): void {
		const { bar, bottom } = this.host;
		const more = this.more;
		if (!more || !bar.clientHeight) {
			return;
		}
		const items = this.topItems();
		for (const item of items) {
			item.classList.remove('overflowed');
		}
		const hasViews = this.additionalViews().length > 0;
		more.classList.remove('hidden');
		const style = getWindow(bar).getComputedStyle(bar);
		const available = bar.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - bottom.offsetHeight - GROUP_GAP;
		let visible = iconColumnVisibleCount(items.map(item => item.offsetHeight), ITEM_GAP, available, more.offsetHeight, hasViews);
		// A line with nothing under it separates nothing.
		if (visible > 0 && visible < items.length && items[visible - 1].classList.contains('volt-agent-activity-separator')) {
			visible--;
		}
		items.forEach((item, index) => item.classList.toggle('overflowed', index >= visible));
		more.classList.toggle('hidden', !hasViews && visible >= items.length);
		this.sync();
	}

	private sync(): void {
		const more = this.more;
		if (!more) {
			return;
		}
		const overflowed = this.overflowed();
		const views = this.additionalViews();
		const news = this.pullRequestNews > 0
			// Chats that wait on the user are the Inbox's to count; Fleet adds only its finished processes.
			|| (views.includes('volt.fleet') && (this.fleetProcesses()?.unseenCount ?? 0) > 0)
			|| overflowed.some(item => !!item.querySelector('.volt-agent-footer-badge:not(.hidden)'));
		more.querySelector('.volt-agent-activity-dot')?.classList.toggle('hidden', !news);
		const label = news ? localize('voltAgent.iconColumn.moreNews', "Additional Views, something new") : localize('voltAgent.iconColumn.more', "Additional Views");
		if (more.getAttribute('aria-label') !== label) {
			more.setAttribute('aria-label', label);
		}
		const section = this.host.sections.section;
		more.classList.toggle('active', overflowed.some(item => item.classList.contains('active')) || views.some(id => ADDITIONAL_VIEW_ACTIONS[id]?.section === section));
		this.syncTabStops();
	}

	// --- Keyboard ------------------------------------------------------------------------------

	private focusable(): HTMLElement[] {
		return [...this.host.bar.querySelectorAll<HTMLElement>('.volt-agent-activity-item')].filter(item => !item.closest('.overflowed, .hidden'));
	}

	/** One tab stop for the whole column: the icon last focused, else the lit one. */
	private syncTabStops(): void {
		const items = this.focusable();
		const current = this.current && items.includes(this.current) ? this.current : items.find(item => item.classList.contains('active')) ?? items[0];
		for (const item of items) {
			const tabIndex = item === current ? 0 : -1;
			if (item.tabIndex !== tabIndex || !item.hasAttribute('tabindex')) {
				item.tabIndex = tabIndex;
			}
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
			return;
		}
		const items = this.focusable();
		const target = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.volt-agent-activity-item') : null;
		const next = iconColumnMove(e.key, target ? items.indexOf(target) : -1, items.length);
		if (next !== undefined) {
			e.preventDefault();
			e.stopPropagation();
			items[next].focus();
		}
	}

	// --- Menus ---------------------------------------------------------------------------------

	private showMoreMenu(anchor: HTMLElement): void {
		const overflowed = this.overflowed().map((button, index): IVoltMenuItem<MoreMenuPick> => {
			const icon = button.firstElementChild;
			return {
				id: button.dataset.voltItem ?? button.dataset.voltContainer ?? `overflow-${index}`,
				label: button.getAttribute('aria-label') ?? '',
				...(icon ? { icon: () => icon.cloneNode(true) as HTMLElement } : {}),
				data: { kind: 'item', button },
			};
		});
		const views = this.additionalViews().map((id): IVoltMenuItem<MoreMenuPick> => {
			const action = AGENT_FOOTER_ACTIONS[ADDITIONAL_VIEW_ACTIONS[id].action];
			return { id, label: action.label, icon: () => action.icon() as HTMLElement, data: { kind: 'view', id } };
		});
		showVoltMenu<MoreMenuPick>(this.contextViewService, {
			anchor,
			ariaLabel: localize('voltAgent.iconColumn.more', "Additional Views"),
			sections: [
				...(overflowed.length ? [{ id: 'overflow', items: overflowed }] : []),
				...(views.length ? [{ id: 'views', items: views }] : []),
			],
			onPick: item => {
				if (item.data.kind === 'view') {
					this.openView(item.data.id);
				} else {
					item.data.button.click();
				}
			},
		});
	}

	/** Every icon the column can hold, checked while it shows, and the way back to Volt's own order. */
	private showColumnMenu(pluginUi: IVoltPluginUiService, anchor: { x: number; y: number }): void {
		const placement = this.slotService.placement;
		const shown = new Set([...placement['activityBar.top'], ...placement['activityBar.bottom']]);
		const own = VOLT_SLOT_ITEMS.filter(item => item.defaultSlot === 'activityBar.top' || item.defaultSlot === 'activityBar.bottom').map(item => item.id);
		const ids = [...own, ...VOLT_ADDITIONAL_VIEWS];
		const labels = new Map(this.slotService.items.map(item => [item.id, item.label]));
		const toggle = (id: string): IAction => toAction({
			id: `volt.iconColumn.toggle.${id}`,
			label: ADDITIONAL_VIEW_ACTIONS[id] ? AGENT_FOOTER_ACTIONS[ADDITIONAL_VIEW_ACTIONS[id].action].label : labels.get(id) ?? id,
			checked: shown.has(id),
			run: () => {
				if (shown.has(id)) {
					return pluginUi.moveItem(id, 'hidden');
				}
				if (id === 'volt.settings') {
					return pluginUi.moveItem(id, 'activityBar.bottom');
				}
				// Back where Volt has it: before the next of its neighbours that shows.
				return pluginUi.moveItem(id, 'activityBar.top', ids.slice(ids.indexOf(id) + 1).find(next => placement['activityBar.top'].includes(next)));
			},
		});
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				...[...ids, ...[...shown].filter(id => !ids.includes(id))].filter(id => this.isOn(id)).map(toggle),
				new Separator(),
				toAction({ id: 'volt.iconColumn.reset', label: localize('voltAgent.iconColumn.reset', "Reset Icon Column"), run: () => pluginUi.resetIconColumn() }),
			],
		});
	}

	// --- The one-time note ---------------------------------------------------------------------

	/** Someone who used Volt before looks for the icons that moved; a new user has nothing to unlearn. */
	private offerHint(): void {
		if (this._store.isDisposed || this.storageService.getBoolean(HINT_DISMISSED_KEY, StorageScope.PROFILE, false)) {
			return;
		}
		if (!this.history.list().length) {
			this.dismissHint();
			return;
		}
		const footer = this.host.footer();
		if (!footer || !this.additionalViews().length) {
			return;
		}
		const hint = this.hint = $('.volt-agent-icon-column-hint');
		hint.setAttribute('role', 'status');
		append(hint, $('span.text')).textContent = localize('voltAgent.iconColumn.hint', "Fleet, Usage, Pull Requests and Skills & Plugins are now under Additional Views (the three dots).");
		const button = this._register(createVoltButton(hint, 'ghost'));
		button.label = localize('voltAgent.iconColumn.hintDone', "Got It");
		this._register(button.onDidClick(() => this.dismissHint()));
		footer.before(hint);
		this._register(toDisposable(() => hint.remove()));
	}

	private dismissHint(): void {
		this.hint?.remove();
		this.hint = undefined;
		this.storageService.store(HINT_DISMISSED_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
	}
}
