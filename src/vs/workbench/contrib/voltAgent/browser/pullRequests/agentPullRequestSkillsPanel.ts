/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IVoltFeatureModule, IVoltFeatureModuleService } from '../../../voltCustomize/browser/voltFeatureModules.js';
import { ISkillsEmbeddedPage, IVoltSkillsModule, SKILLS_FEATURE_ID } from '../../../voltSkills/common/voltSkills.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';

const WIDTH_KEY = 'volt.pullRequests.skillsPanelWidth';
const DEFAULT_WIDTH = 480;
const MIN_WIDTH = 360;
/** The pull request keeps at least this much beside the panel; less and the panel takes the view. */
const MIN_MAIN_WIDTH = 380;

export interface IPrSkillsPanelDelegate {
	/** Makes a review skill from Volt's own (the AI Summary's template) and opens it. */
	newReviewSkill(): void;
	/** The panel opened, closed or was resized. */
	didChange(): void;
}

/**
 * Customize's Skills page in a panel on the pull request view's right: the user adds, browses and
 * edits the skills that the AI Summary and the Visualizer can follow without leaving the review.
 * It is the real Skills & Plugins page (the feature module's), not a copy.
 */
export class AgentPullRequestSkillsPanel extends Disposable {

	private readonly element: HTMLElement;
	private readonly sash: HTMLElement;
	private readonly pageHost: HTMLElement;
	private readonly pageStore = this._register(new DisposableStore());
	private page: ISkillsEmbeddedPage | undefined;
	private loading: Promise<ISkillsEmbeddedPage | undefined> | undefined;
	private opened = false;
	private width: number;

	constructor(
		private readonly parent: HTMLElement,
		private readonly delegate: IPrSkillsPanelDelegate,
		@IVoltFeatureModuleService private readonly modules: IVoltFeatureModuleService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.width = storageService.getNumber(WIDTH_KEY, StorageScope.PROFILE, DEFAULT_WIDTH);

		this.sash = append(parent, $('.volt-pr-dive-sash'));
		this.sash.setAttribute('role', 'separator');
		this.sash.setAttribute('aria-orientation', 'vertical');
		this.element = append(parent, $('.volt-pr-dive.volt-pr-skills'));
		this.element.setAttribute('role', 'complementary');
		this.element.setAttribute('aria-label', localize('voltPr.skills.aria', "Review skills"));
		this.sash.hidden = true;
		this.element.hidden = true;
		this._register(toDisposable(() => {
			this.sash.remove();
			this.element.remove();
		}));

		const head = append(this.element, $('.volt-pr-dive-head'));
		append(head, $('span.volt-pr-dive-icon')).appendChild(renderIcon(Codicon.book));
		append(head, $('span.volt-pr-dive-title')).textContent = localize('voltPr.skills.title', "Review Skills");
		append(head, $('.volt-pr-spacer'));
		const action = (icon: ThemeIcon, label: string, run: () => void): void => {
			const button = append(head, $('button.volt-pr-icon-button.subtle')) as HTMLButtonElement;
			button.type = 'button';
			button.appendChild(renderIcon(icon));
			button.setAttribute('aria-label', label);
			setAgentTooltip(button, label);
			this._register(addDisposableListener(button, 'click', e => {
				e.stopPropagation();
				run();
			}));
		};
		action(Codicon.add, localize('voltPr.skills.newReview', "New Review Skill from volt-review-skill"), () => this.delegate.newReviewSkill());
		action(Codicon.close, localize('voltPr.skills.close', "Close"), () => this.close());
		this.pageHost = append(this.element, $('.volt-pr-skills-page'));

		this._register(addDisposableListener(this.sash, 'pointerdown', e => this.startResize(e)));
		this._register(addDisposableListener(this.sash, 'dblclick', () => this.setWidth(DEFAULT_WIDTH, true)));
		const resized = new (getWindow(parent).ResizeObserver)(() => this.layout());
		resized.observe(parent);
		this._register(toDisposable(() => resized.disconnect()));
		this._register(this.modules.onDidChange(feature => {
			if (feature === SKILLS_FEATURE_ID && !this.modules.isActive(feature)) {
				// The module unloaded and took its page with it.
				this.page = undefined;
				this.pageStore.clear();
			}
		}));
	}

	get isOpen(): boolean {
		return this.opened;
	}

	/** Opens the panel on the Skills list. */
	open(): void {
		const wasOpen = this.opened;
		this.opened = true;
		this.sash.hidden = false;
		this.element.hidden = false;
		void this.load().then(page => {
			if (page && this.opened) {
				page.setVisible(true);
				page.restoreSkillList({ search: '', kind: 'skill', resourceScope: 'all', excluded: [], expanded: [], scrollTop: 0 });
				this.layout();
			}
		});
		if (!wasOpen) {
			this.layout();
			this.delegate.didChange();
		}
	}

	close(): void {
		if (!this.opened) {
			return;
		}
		this.opened = false;
		this.page?.setVisible(false);
		this.sash.hidden = true;
		this.element.hidden = true;
		this.parent.classList.remove('deep-dive-only');
		this.delegate.didChange();
	}

	toggle(): void {
		if (this.opened) {
			this.close();
		} else {
			this.open();
		}
	}

	/** The view was hidden or shown. */
	setVisible(visible: boolean): void {
		if (this.opened) {
			this.page?.setVisible(visible);
		}
	}

	private load(): Promise<ISkillsEmbeddedPage | undefined> {
		if (this.page) {
			return Promise.resolve(this.page);
		}
		this.loading ??= this.modules.activate<IVoltFeatureModule & IVoltSkillsModule>(SKILLS_FEATURE_ID).then(module => {
			this.loading = undefined;
			if (!module || this._store.isDisposed) {
				return undefined;
			}
			if (!this.page) {
				this.page = module.createEmbeddedPage(this.pageHost, this.editorGroupsService.activeGroup);
				this.pageStore.add(this.page);
			}
			return this.page;
		}, error => {
			this.loading = undefined;
			this.logService.error('[volt pr] the Skills page did not load', error);
			append(this.pageHost, $('.muted.volt-pr-empty')).textContent = localize('voltPr.skills.failed', "Skills & Plugins is turned off or did not load.");
			return undefined;
		});
		return this.loading;
	}

	private setWidth(width: number, remember: boolean): void {
		this.width = Math.max(MIN_WIDTH, Math.round(width));
		if (remember) {
			this.storageService.store(WIDTH_KEY, this.width, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		this.layout();
		this.delegate.didChange();
	}

	private startResize(e: PointerEvent): void {
		if (e.button !== 0) {
			return;
		}
		e.preventDefault();
		const startX = e.clientX;
		const startWidth = this.element.getBoundingClientRect().width;
		const store = new DisposableStore();
		this.sash.setPointerCapture(e.pointerId);
		this.sash.classList.add('active');
		store.add(addDisposableListener(this.sash, 'pointermove', move => this.setWidth(startWidth + startX - move.clientX, false)));
		const end = () => {
			this.sash.classList.remove('active');
			this.setWidth(this.width, true);
			store.dispose();
		};
		store.add(addDisposableListener(this.sash, 'pointerup', end));
		store.add(addDisposableListener(this.sash, 'pointercancel', end));
	}

	layout(): void {
		if (!this.opened) {
			return;
		}
		const total = this.parent.clientWidth;
		const only = total > 0 && total < MIN_WIDTH + MIN_MAIN_WIDTH;
		this.parent.classList.toggle('deep-dive-only', only);
		const width = only ? total : Math.min(this.width, Math.max(MIN_WIDTH, total - MIN_MAIN_WIDTH));
		this.element.style.width = only ? '' : `${width}px`;
		const w = this.pageHost.clientWidth;
		const h = this.pageHost.clientHeight;
		if (this.page && w > 0 && h > 0) {
			this.page.layout(w, h);
		}
	}
}
