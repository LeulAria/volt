/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/voltIntro.css';
import { $, addDisposableListener, append, EventHelper, EventType, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { AppResourcePath, FileAccess } from '../../../../base/common/network.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IVoltAgentSession } from '../../../../platform/voltEditorImport/common/agentSessions.js';
import { IVoltEditorImportService, IVoltImportedEditor, IVoltImportedFolder } from '../../../../platform/voltEditorImport/common/voltEditorImport.js';
import { IVoltFsBrowseService } from '../../../../platform/voltFsBrowse/common/voltFsBrowse.js';
import { ICliAgentDefinition } from '../../../services/voltRuntime/browser/agents/cliAgents.js';
import { createBrandIcon } from '../../../services/voltRuntime/browser/providers/providerBrands.js';
import { IAgentHistoryService } from '../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService } from '../../../services/voltRuntime/common/runtime.js';
import { voltButtonClasses, VoltButtonKind } from '../../voltAgent/browser/chrome/voltButton.js';
import { createVoltGlyph } from '../../voltAgent/browser/composer/agentSkillHoverCard.js';
import { renderVoltMark } from '../../voltAgent/browser/remote/voltRemoteIntro.js';
import { AGENT_HOME_AUTO_SETTLE_DAYS_SETTING } from '../../voltAgent/common/agentHomeSettings.js';
import { IVoltFeatureModule, IVoltFeatureModuleService } from '../../voltCustomize/browser/voltFeatureModules.js';
import { IVoltFolderPickerService } from '../../voltProjects/browser/folderPickerService.js';
import { tildify } from '../../voltProjects/common/browsePath.js';
import { IVoltProjectsService, VoltProjectCommands } from '../../voltProjects/common/projects.js';
import { IVoltRemoteDevicesModule, REMOTE_DEVICES_FEATURE_ID } from '../../voltRemoteDevices/common/voltRemoteDevices.js';
import { AgentSetupService, IAgentSetupState } from './agentSetupService.js';
import { IImportProject, importChats, importedChatId, importProjects, ImportSelection } from './chatImport.js';
import { chatCount, IIntroImportView, IntroProjectTree } from './introProjectTree.js';

export type IntroStep = 'welcome' | 'agents' | 'projects' | 'pair';
export const INTRO_STEPS: readonly IntroStep[] = ['welcome', 'agents', 'projects', 'pair'];

/** Crops of real Volt screens from the docs, shown in the welcome reel. */
const SCREENS = 'vs/workbench/contrib/voltSetup/browser/media/intro';

export type IntroScreen = 'artifacts' | 'queue' | 'commits' | 'subagents' | 'graph' | 'browser' | 'compare' | 'fleet' | 'composer' | 'inbox';

/** The welcome reel: one Volt screen after another on a coloured card, a word for each, then the mark. */
export const INTRO_REEL: readonly { readonly screen: IntroScreen; readonly tone: string }[] = [
	{ screen: 'composer', tone: 'paper' },
	{ screen: 'artifacts', tone: 'lilac' },
	{ screen: 'subagents', tone: 'blue' },
	{ screen: 'compare', tone: 'blue' },
	{ screen: 'browser', tone: 'green' },
	{ screen: 'queue', tone: 'green' },
	{ screen: 'graph', tone: 'orange' },
	{ screen: 'inbox', tone: 'orange' },
	{ screen: 'commits', tone: 'paper' },
	{ screen: 'fleet', tone: 'black' },
];

function screenWord(screen: IntroScreen): string {
	switch (screen) {
		case 'artifacts': return localize('voltIntro.wordArtifacts', "Artifacts");
		case 'queue': return localize('voltIntro.wordQueue', "Queue");
		case 'commits': return localize('voltIntro.wordCommits', "Commits");
		case 'subagents': return localize('voltIntro.wordSubagents', "Subagents");
		case 'graph': return localize('voltIntro.wordGraph', "Git Graph");
		case 'browser': return localize('voltIntro.wordBrowser', "Browser");
		case 'compare': return localize('voltIntro.wordCompare', "Compare");
		case 'fleet': return localize('voltIntro.wordFleet', "Fleet");
		case 'composer': return localize('voltIntro.wordComposer', "Composer");
		case 'inbox': return localize('voltIntro.wordInbox', "Inbox");
	}
}

function screenUri(screen: IntroScreen): string {
	return FileAccess.asBrowserUri(`${SCREENS}/${screen}.webp` as AppResourcePath).toString(true);
}
/** How often a CLI is checked while its install or sign-in runs in the terminal. */
const WATCH_INTERVAL_MS = 3000;
/** A forgotten terminal stops being watched after this. */
const WATCH_LIMIT_MS = 15 * 60_000;
/** Projects ticked for import before the user chooses. */
const PRESELECT_LIMIT = 12;
const AGENT_HEIGHT = 54;

type AgentState = IAgentSetupState | 'checking';

interface IAway {
	readonly title: string;
	readonly detail: string;
	readonly command: string;
	/** The agent whose install or sign-in is being watched. */
	readonly agentId: string;
}

export interface IIntroAgentCounts {
	readonly ready: number;
	readonly signIn: number;
	readonly missing: number;
	readonly checking: number;
}

/** Ready (installed, and signed in or Volt can't tell), waiting for sign-in, not installed, still checking. */
export function countAgents(states: readonly AgentState[]): IIntroAgentCounts {
	let ready = 0, signIn = 0, missing = 0, checking = 0;
	for (const state of states) {
		if (state === 'checking') {
			checking++;
		} else if (!state.installed) {
			missing++;
		} else if (state.signIn.kind === 'signedOut') {
			signIn++;
		} else {
			ready++;
		}
	}
	return { ready, signIn, missing, checking };
}

/**
 * Recent folders from the other editors, each path once (the first editor that lists it wins),
 * only those still on disk. Most recent first within each editor, editors in the order given.
 */
export function recentFolders(editors: readonly IVoltImportedEditor[]): IVoltImportedFolder[] {
	const seen = new Set<string>();
	const folders: IVoltImportedFolder[] = [];
	for (const editor of editors) {
		for (const folder of editor.folders) {
			if (folder.exists && !seen.has(folder.path)) {
				seen.add(folder.path);
				folders.push(folder);
			}
		}
	}
	return folders;
}

let openIntro: VoltIntro | undefined;

/** First-run setup. Only CLI installation and sign-in need the workbench underneath. */
export class VoltIntro extends Disposable {

	private readonly agentSetup: AgentSetupService;
	private readonly states = new Map<string, AgentState>();
	private editors: readonly IVoltImportedEditor[] | undefined;
	private sessions: readonly IVoltAgentSession[] | undefined;
	private importable: readonly IImportProject[] = [];
	private readonly selection = new ImportSelection(path => this.isAdded(path));
	/** How the import list is filtered and what is open in it, kept while the page is drawn again. */
	private readonly importView: IIntroImportView = { by: 'projects', source: 'all', query: '', expanded: new Set() };
	/** Chats are being copied: the page stays as it is until they are in. */
	private importing = false;
	private importError = '';
	/** Opened for the projects step alone (Import Projects and Chats): it closes when that is done. */
	private single = false;
	private home = '';
	private changedAgents = false;
	private step: IntroStep = 'welcome';
	private away: IAway | undefined;
	private closed = false;

	private root!: HTMLElement;
	private bar!: HTMLElement;
	private backButton!: HTMLButtonElement;
	private skipButton!: HTMLButtonElement;
	private stage!: HTMLElement;
	private counter!: HTMLElement;
	private awayCard!: HTMLElement;
	/** The step's main button: Enter presses it. */
	private primary: HTMLButtonElement | undefined;
	/** Buttons and rows by their focus id, so a redraw puts the focus back where it was. */
	private readonly focusables = new Map<string, HTMLElement>();
	private readonly renderStore = this._register(new DisposableStore());
	private readonly awayStore = this._register(new DisposableStore());
	private readonly watch = this._register(new MutableDisposable());

	constructor(
		@ILayoutService private readonly layoutService: ILayoutService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IVoltProjectsService private readonly projects: IVoltProjectsService,
		@IVoltFolderPickerService private readonly folderPicker: IVoltFolderPickerService,
		@IVoltFsBrowseService private readonly fsBrowse: IVoltFsBrowseService,
		@IVoltEditorImportService private readonly editorImport: IVoltEditorImportService,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this.agentSetup = instantiationService.createInstance(AgentSetupService);
	}

	show(step: IntroStep = 'welcome', single = false): void {
		if (openIntro) {
			openIntro.returnFromAway();
			openIntro.setSingle(single);
			openIntro.goTo(step);
			this.dispose();
			return;
		}
		openIntro = this;
		this.mount();
		this.setSingle(single);
		this.detectAll();
		void Promise.all([
			this.editorImport.recentFolders().catch((): IVoltImportedEditor[] => []),
			this.editorImport.agentSessions().catch((): IVoltAgentSession[] => []),
			this.history.whenReady,
		]).then(([editors, sessions]) => this.loadedImports(editors, sessions));
		void this.fsBrowse.home().then(home => {
			this.home = home;
			this.rerender('projects');
		}).catch(() => undefined);
		this._register(this.projects.onDidChange(() => this.rerender('projects')));
		this.goTo(step);
	}

	private setSingle(single: boolean): void {
		this.single = single;
		this.root.classList.toggle('single', single);
		this.skipButton.textContent = single ? localize('voltIntro.close', "Close") : localize('voltIntro.skip', "Skip intro");
	}

	//#region Shell

	private mount(): void {
		const container = this.layoutService.mainContainer;
		this.root = append(container, $('.volt-intro'));
		this.root.classList.toggle('mac', isMacintosh);
		this.root.tabIndex = -1;
		this.root.setAttribute('role', 'dialog');
		this.root.setAttribute('aria-modal', 'true');
		this.root.setAttribute('aria-label', localize('voltIntro.aria', "Welcome to Volt"));
		this._register(toDisposable(() => this.root.remove()));
		// Toasts sit above modals (2545); while the intro fills the window they wait under it.
		container.classList.add('volt-intro-open');
		this._register(toDisposable(() => container.classList.remove('volt-intro-open')));

		const bar = append(this.root, $('.volt-intro-bar'));
		const back = append(bar, $('button.volt-intro-back')) as HTMLButtonElement;
		this.bar = bar;
		this.backButton = back;
		back.type = 'button';
		back.dataset.introFocus = 'back';
		back.classList.add(...voltButtonClasses('ghost'));
		back.append(renderIcon(Codicon.arrowLeft), localize('voltIntro.back', "Back"));
		this._register(addDisposableListener(back, 'click', () => this.back()));
		append(bar, $('.volt-intro-bar-spacer'));
		this.counter = append(bar, $('.volt-intro-counter'));
		const skip = append(bar, $('button.volt-intro-skip')) as HTMLButtonElement;
		skip.classList.add(...voltButtonClasses('ghost'));
		skip.type = 'button';
		this.skipButton = skip;
		this._register(addDisposableListener(skip, 'click', () => this.finish()));

		this.stage = append(this.root, $('.volt-intro-stage'));
		this.awayCard = append(this.root, $('.volt-intro-away'));

		this._register(addDisposableListener(this.root, EventType.KEY_DOWN, e => this.onKeyDown(new StandardKeyboardEvent(e))));
		getWindow(this.root).requestAnimationFrame(() => {
			this.root.classList.add('shown');
			this.root.focus();
		});
	}

	private onKeyDown(e: StandardKeyboardEvent): void {
		if (this.away) {
			return;
		}
		const target = e.target;
		const inControl = isHTMLElement(target) && !!target.closest('button, input, a, .monaco-list');
		if (e.keyCode === KeyCode.Escape) {
			EventHelper.stop(e, true);
			this.finish();
		} else if (e.keyCode === KeyCode.Enter && !inControl) {
			EventHelper.stop(e, true);
			if (this.primary && !this.primary.disabled) {
				this.primary.click();
			}
		} else if (e.keyCode === KeyCode.RightArrow && !inControl) {
			EventHelper.stop(e, true);
			this.next();
		} else if (e.keyCode === KeyCode.LeftArrow && !inControl) {
			EventHelper.stop(e, true);
			this.back();
		}
	}

	private goTo(step: IntroStep): void {
		const previous = this.step;
		// The agents and projects steps draw Back in their footer.
		if (step !== 'agents' && step !== 'projects') {
			this.bar.prepend(this.backButton);
		}
		this.step = step;
		this.render(INTRO_STEPS.indexOf(step) < INTRO_STEPS.indexOf(previous) ? 'back' : 'forward');
	}

	private next(): void {
		if (this.single) {
			this.finish();
			return;
		}
		const index = INTRO_STEPS.indexOf(this.step);
		if (index < INTRO_STEPS.length - 1) {
			this.goTo(INTRO_STEPS[index + 1]);
		}
	}

	private back(): void {
		if (this.single || this.importing) {
			return;
		}
		const index = INTRO_STEPS.indexOf(this.step);
		if (index > 0) {
			this.goTo(INTRO_STEPS[index - 1]);
		}
	}

	/** Draws the step again in place (a CLI check came back, a folder was ticked) when it is showing. */
	private rerender(...steps: IntroStep[]): void {
		if (!this.closed && !this.importing && steps.includes(this.step)) {
			this.render(undefined);
		}
	}

	finish(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		openIntro = undefined;
		this.watch.clear();
		if (this.changedAgents) {
			void this.runtime.refreshProviders();
		}
		this.root.classList.remove('shown');
		this.root.classList.add('leaving');
		this.layoutService.mainContainer.classList.remove('volt-intro-open');
		const window = getWindow(this.root);
		const handle = window.setTimeout(() => this.dispose(), 320);
		this._register(toDisposable(() => window.clearTimeout(handle)));
	}

	private render(direction: 'forward' | 'back' | undefined): void {
		if (this.closed) {
			return;
		}
		const index = INTRO_STEPS.indexOf(this.step);
		this.counter.textContent = localize('voltIntro.counter', "{0} / {1}", String(index + 1).padStart(2, '0'), String(INTRO_STEPS.length).padStart(2, '0'));
		const scrollTop = direction ? 0 : this.stage.scrollTop;
		const focused = direction ? undefined : (getWindow(this.root).document.activeElement as HTMLElement | null)?.dataset.introFocus;
		this.renderStore.clear();
		this.primary = undefined;
		this.focusables.clear();
		this.stage.replaceChildren();
		const page = append(this.stage, $('.volt-intro-step'));
		page.dataset.step = this.step;
		if (direction) {
			page.classList.add('enter', direction);
		}
		this.root.dataset.step = this.step;
		switch (this.step) {
			case 'welcome': this.renderWelcome(page); break;
			case 'agents': this.renderAgents(page); break;
			case 'projects': this.renderProjects(page); break;
			case 'pair': this.renderPair(page); break;
		}
		this.stage.scrollTop = scrollTop;
		if (focused) {
			this.focusables.get(focused)?.focus({ preventScroll: true });
		} else if (direction && !this.away) {
			this.root.focus({ preventScroll: true });
		}
	}

	//#endregion

	//#region Building blocks

	private head(page: HTMLElement, title: string, sub: string): void {
		const head = append(page, $('.volt-intro-head'));
		append(head, $('h1.volt-intro-title')).textContent = title;
		if (sub) {
			append(head, $('p.volt-intro-sub')).textContent = sub;
		}
	}

	private footer(page: HTMLElement): HTMLElement {
		return append(page, $('.volt-intro-actions'));
	}

	/** Back at the bottom left, opposite the step's main button. */
	private footerBack(footer: HTMLElement): void {
		footer.append(this.backButton);
		this.focusables.set('back', this.backButton);
	}

	/** A Volt screen, decoded off the main thread. */
	private screen(parent: HTMLElement, screen: IntroScreen): HTMLImageElement {
		const image = append(parent, $('img.volt-intro-screen')) as HTMLImageElement;
		image.alt = '';
		image.draggable = false;
		image.decoding = 'async';
		image.src = screenUri(screen);
		return image;
	}

	private button(parent: HTMLElement, label: string, run: () => void, kind: VoltButtonKind = 'secondary', options?: { icon?: ThemeIcon; id?: string; store?: DisposableStore }): HTMLButtonElement {
		const button = append(parent, $('button.volt-intro-button')) as HTMLButtonElement;
		button.type = 'button';
		button.classList.add(...voltButtonClasses(kind));
		if (kind === 'primary') {
			this.primary = button;
		}
		if (options?.id) {
			button.dataset.introFocus = options.id;
			this.focusables.set(options.id, button);
		}
		if (options?.icon) {
			button.appendChild(renderIcon(options.icon));
		}
		append(button, $('span.label')).textContent = label;
		(options?.store ?? this.renderStore).add(addDisposableListener(button, 'click', e => {
			EventHelper.stop(e, true);
			run();
		}));
		return button;
	}

	private agentStates(): AgentState[] {
		return this.agentSetup.definitions().map(def => this.states.get(def.id) ?? 'checking');
	}

	//#endregion

	//#region 01 Welcome

	private renderWelcome(page: HTMLElement): void {
		const reel = append(page, $('button.volt-intro-reel')) as HTMLButtonElement;
		reel.type = 'button';
		const cards = INTRO_REEL.map(frame => {
			const card = append(reel, $('span.reel-card'));
			card.classList.add(`tone-${frame.tone}`);
			card.dataset.screen = frame.screen;
			this.screen(card, frame.screen);
			append(card, $('span.word')).textContent = screenWord(frame.screen);
			return card;
		});
		renderVoltMark(append(reel, $('span.mark')), 96);
		const start = this.button(page, localize('voltIntro.getStarted', "Get started"), () => this.next(), 'primary');
		start.prepend(createVoltGlyph(start.ownerDocument));

		// Keep the cuts centred and give the opening and closing frames a little more time.
		const window = getWindow(page);
		const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
		let timer: number | undefined;
		const land = () => {
			window.clearTimeout(timer);
			cards.forEach(card => card.classList.remove('on'));
			delete reel.dataset.screen;
			reel.classList.add('landed');
			reel.disabled = motion.matches;
			reel.setAttribute('aria-label', localize('voltIntro.replay', "Replay the Volt intro"));
			start.hidden = false;
			this.primary = start;
		};
		const show = (index: number) => {
			const current = cards[index];
			reel.dataset.screen = INTRO_REEL[index].screen;
			cards.forEach(card => card.classList.toggle('on', card === current));
			const hold = index === 0 ? 380 : index === cards.length - 1 ? 340 : 200;
			timer = window.setTimeout(index === cards.length - 1 ? land : () => show(index + 1), hold);
		};
		const play = () => {
			if (motion.matches) {
				land();
				return;
			}
			start.hidden = true;
			this.primary = reel;
			reel.classList.remove('landed');
			reel.setAttribute('aria-label', localize('voltIntro.skipReel', "Skip animation"));
			show(0);
		};
		this.renderStore.add(toDisposable(() => window.clearTimeout(timer)));
		this.renderStore.add(addDisposableListener(reel, 'click', () => {
			if (start.hidden) {
				land();
				start.focus({ preventScroll: true });
			} else {
				play();
			}
		}));
		this.renderStore.add(addDisposableListener(motion, 'change', land));
		play();
	}

	//#endregion

	//#region 02 Agents

	private detectAll(): void {
		for (const def of this.agentSetup.definitions()) {
			void this.detectOne(def);
		}
	}

	private async detectOne(def: ICliAgentDefinition): Promise<IAgentSetupState> {
		if (!this.states.has(def.id)) {
			this.states.set(def.id, 'checking');
		}
		const state = await this.agentSetup.detect(def);
		this.states.set(def.id, state);
		this.rerender('agents');
		return state;
	}

	private renderAgents(page: HTMLElement): void {
		this.head(page, localize('voltIntro.agentsLead', "Choose your agents"), localize('voltIntro.agentsSub', "Turn on the agents you want in the model picker."));
		const counts = countAgents(this.agentStates());
		const status = append(page, $('.volt-intro-status'));
		append(status, $('span')).textContent = counts.checking
			? localize('voltIntro.checkingAgents', "Checking agents…")
			: localize('voltIntro.countReady', "{0} ready", counts.ready);
		this.button(status, localize('voltIntro.redetect', "Re-detect"), () => {
			this.states.clear();
			this.detectAll();
			this.render(undefined);
		}, 'ghost', { icon: Codicon.refresh, id: 'redetect' }).disabled = counts.checking > 0;

		const columns = append(page, $('.volt-intro-agent-columns'));
		const agents = this.agentSetup.definitions();
		const wide = getWindow(page).matchMedia('(min-width: 720px)');
		this.renderStore.add(addDisposableListener(wide, 'change', () => this.rerender('agents')));
		if (wide.matches && agents.length > 1) {
			const split = Math.ceil(agents.length / 2);
			this.renderAgentList(columns, agents.slice(0, split));
			this.renderAgentList(columns, agents.slice(split));
		} else {
			this.renderAgentList(columns, agents);
		}
		const footer = this.footer(page);
		this.footerBack(footer);
		this.button(footer, localize('voltIntro.continue', "Continue"), () => this.next(), 'primary');
	}

	private renderAgentList(parent: HTMLElement, agents: readonly ICliAgentDefinition[]): void {
		const host = append(parent, $('.volt-intro-agents'));
		host.style.height = `${agents.length * AGENT_HEIGHT}px`;
		const list = this.renderStore.add(this.instantiationService.createInstance(WorkbenchList<ICliAgentDefinition>, 'voltIntroAgents', host,
			{ getHeight: () => AGENT_HEIGHT, getTemplateId: () => 'agent' }, [{
				templateId: 'agent',
				renderTemplate: container => ({ row: append(container, $('.volt-intro-agent')), store: new DisposableStore() }),
				renderElement: (def, index, template) => {
					template.store.clear();
					template.row.replaceChildren();
					template.row.classList.toggle('last', index === agents.length - 1);
					this.renderAgent(template.row, def, this.states.get(def.id) ?? 'checking', template.store);
				},
				disposeTemplate: template => template.store.dispose(),
			}], {
			identityProvider: { getId: def => def.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltIntro.agentList', "Coding agents"),
				getAriaLabel: def => def.label,
			},
		}));
		const layout = () => list.layout(host.clientHeight, host.clientWidth);
		layout();
		list.splice(0, 0, [...agents]);
		const observer = new ResizeObserver(layout);
		observer.observe(host);
		this.renderStore.add(toDisposable(() => observer.disconnect()));
		this.renderStore.add(list.onDidOpen(e => {
			const target = e.browserEvent?.target;
			if (e.element && !(isHTMLElement(target) && target.closest('button'))) {
				// Only switches respond to the whole row. Terminal commands require an explicit click.
				this.focusables.get(`toggle-${e.element.id}`)?.click();
			}
		}));
	}

	private renderAgent(row: HTMLElement, def: ICliAgentDefinition, state: AgentState, store: DisposableStore): void {
		row.appendChild(createBrandIcon(def.id, 24));
		const text = append(row, $('.agent-text'));
		const name = append(text, $('.name'));
		name.textContent = def.label;
		if (def.earlyAccess) {
			append(name, $('span.badge')).textContent = localize('voltIntro.earlyAccess', "Early Access");
		}
		const status = append(text, $('.state'));
		if (state === 'checking') {
			status.textContent = localize('voltIntro.checking', "Checking…");
		} else if (!state.installed) {
			status.textContent = localize('voltIntro.notInstalled', "Not installed");
			if (this.agentSetup.installCommand(state)) {
				this.button(row, localize('voltIntro.setUp', "Set up"), () => void this.runAgent(state, 'install'), 'secondary', { store });
			} else if (state.info) {
				const docs = URI.parse(state.info.docsUrl);
				this.button(row, localize('voltIntro.installGuide', "Install guide"), () => void this.openerService.open(docs, { openExternal: true }), 'secondary', { store });
			}
		} else if (state.signIn.kind === 'signedOut') {
			status.textContent = localize('voltIntro.needsSignIn', "Needs sign-in");
			if (this.agentSetup.loginCommand(state)) {
				this.button(row, localize('voltIntro.signIn', "Sign in"), () => void this.runAgent(state, 'login'), 'secondary', { store });
			}
		} else {
			status.textContent = state.signIn.kind === 'signedIn'
				? (state.signIn.plan ? localize('voltIntro.connectedPlan', "Connected · {0}", state.signIn.plan) : localize('voltIntro.connected', "Connected"))
				: localize('voltIntro.installed', "Installed");
			// CLI profiles start enabled. Respect an explicit opt-out, including on re-detect.
			const profile = this.runtime.listProfiles().find(p => p.kind === 'agent' && p.providerId === def.id);
			if (profile) {
				const toggle = append(row, $('button.volt-settings-toggle')) as HTMLButtonElement;
				toggle.type = 'button';
				toggle.dataset.introFocus = `toggle-${def.id}`;
				this.focusables.set(toggle.dataset.introFocus, toggle);
				store.add(toDisposable(() => this.focusables.delete(`toggle-${def.id}`)));
				toggle.setAttribute('role', 'switch');
				toggle.setAttribute('aria-label', localize('voltIntro.showAgent', "Show {0} in the model picker", def.label));
				const sync = () => {
					const enabled = !!this.runtime.listProfiles().find(p => p.id === profile.id)?.enabled;
					toggle.classList.toggle('on', enabled);
					toggle.setAttribute('aria-checked', String(enabled));
				};
				sync();
				store.add(this.runtime.onDidChangeProfiles(sync));
				store.add(addDisposableListener(toggle, 'click', () => void this.runtime.setProfileEnabled(profile.id, !toggle.classList.contains('on'))));
			}
		}
	}

	private async runAgent(state: IAgentSetupState, action: 'install' | 'login'): Promise<void> {
		const command = action === 'install' ? this.agentSetup.installCommand(state) : this.agentSetup.loginCommand(state);
		if (!command) {
			return;
		}
		this.changedAgents = true;
		this.stepAside({
			title: action === 'install' ? localize('voltIntro.installing', "Installing {0}", state.label) : localize('voltIntro.signingIn', "Signing in to {0}", state.label),
			detail: localize('voltIntro.terminalHint', "Follow the prompts in the terminal. The intro comes back when it is done."),
			command,
			agentId: state.id,
		});
		let onClosed;
		try {
			onClosed = await this.agentSetup.runInTerminal(action, state.label, command);
		} catch {
			this.returnFromAway();
			return;
		}
		if (this.closed) {
			return;
		}
		const def = this.agentSetup.definitions().find(candidate => candidate.id === state.id)!;
		const store = new DisposableStore();
		const started = Date.now();
		const done = (next: IAgentSetupState) => action === 'install' ? next.installed : next.signIn.kind === 'signedIn';
		const window = getWindow(this.root);
		const handle = window.setInterval(() => {
			if (Date.now() - started > WATCH_LIMIT_MS) {
				this.watch.clear();
				return;
			}
			void this.detectOne(def).then(next => {
				if (!this.closed && this.away?.agentId === def.id && done(next)) {
					this.returnFromAway();
				}
			});
		}, WATCH_INTERVAL_MS);
		store.add(toDisposable(() => window.clearInterval(handle)));
		store.add(onClosed(() => void this.detectOne(def).then(() => {
			if (!this.closed && this.away?.agentId === def.id) {
				this.returnFromAway();
			}
		})));
		this.watch.value = store;
	}

	//#endregion

	//#region 03 Projects

	private loadedImports(editors: readonly IVoltImportedEditor[], sessions: readonly IVoltAgentSession[]): void {
		this.editors = editors;
		this.sessions = sessions;
		this.updateImportable();
		let ticked = 0;
		for (const project of this.importable) {
			if (ticked >= PRESELECT_LIMIT) {
				break;
			}
			if (project.chats.length || !this.isAdded(project.path)) {
				this.selection.setProject({ ...project, chats: project.chats.filter(chat => !chat.state?.archived) }, true);
				ticked++;
			}
		}
		this.rerender('projects');
	}

	/** What is left to import: chats already brought in are not listed again. */
	private updateImportable(): void {
		this.importable = importProjects(recentFolders(this.editors ?? []), (this.sessions ?? []).filter(session => !this.history.has(importedChatId(session))));
	}

	private autoSettleDays(): number {
		return this.configurationService.getValue<number>(AGENT_HOME_AUTO_SETTLE_DAYS_SETTING) ?? 0;
	}

	private isAdded(path: string): boolean {
		return !!this.projects.getByUri(URI.file(path));
	}

	private renderProjects(page: HTMLElement): void {
		const found = this.importable.length > 0;
		const chats = this.importable.some(project => project.chats.length);
		this.head(page, chats ? localize('voltIntro.importLead', "Bring your projects and chats") : localize('voltIntro.projectsLead', "Add your projects"), !this.sessions
			? localize('voltIntro.importReading', "Looking for projects and chats…")
			: chats ? ''
				: found ? localize('voltIntro.projectsSub', "Choose recent folders to add to your sidebar. Your files stay where they are.")
					: localize('voltIntro.projectsSubNone', "Open a local folder or clone a repository to start a chat."));

		const body = append(page, $('.volt-intro-projects'));
		const add = append(body, $('.volt-intro-add'));
		this.button(add, localize('voltIntro.folder', "Add folder"), () => void this.addFromThisMachine(), 'secondary', { icon: Codicon.folderOpened, id: 'add-local' });
		this.button(add, localize('voltIntro.gitUrl', "Git URL"), () => void this.commandService.executeCommand(VoltProjectCommands.cloneFromUrl), 'secondary', { icon: Codicon.link, id: 'add-url' });
		this.button(add, localize('voltIntro.github', "GitHub"), () => void this.commandService.executeCommand(VoltProjectCommands.cloneFromGitHub), 'secondary', { icon: Codicon.github, id: 'add-github' });

		const actions = this.footer(page);
		this.footerBack(actions);
		const error = append(actions, $('.volt-intro-error'));
		error.setAttribute('role', 'alert');
		error.textContent = this.importError;
		const skip = this.button(actions, localize('voltIntro.notNow', "Not now"), () => this.next(), 'ghost');
		const next = this.button(actions, '', () => void this.importSelected(page, next, skip), 'primary', { id: 'import' });
		const update = () => {
			const picked = this.selection.picked(this.importable);
			skip.hidden = !picked.folders.length && !picked.chats.length;
			next.textContent = this.importLabel(picked.folders.length, picked.chats.length);
		};
		if (found) {
			this.renderStore.add(this.instantiationService.createInstance(IntroProjectTree, body, {
				projects: this.importable,
				selection: this.selection,
				view: this.importView,
				autoSettleDays: this.autoSettleDays(),
				isAdded: path => this.isAdded(path),
				shortPath: path => this.home ? tildify(path, this.home) : path,
				onDidChange: update,
			}));
		}
		update();
	}

	private importLabel(projects: number, chats: number): string {
		const folders = projects === 1 ? localize('voltIntro.oneProject', "1 project") : localize('voltIntro.manyProjects', "{0} projects", projects);
		return projects && chats ? localize('voltIntro.importBoth', "Import {0}, {1}", folders, chatCount(chats))
			: projects ? localize('voltIntro.importOnly', "Import {0}", folders)
				: chats ? localize('voltIntro.importOnly', "Import {0}", chatCount(chats))
					: this.single ? localize('voltIntro.done', "Done") : localize('voltIntro.continue', "Continue");
	}

	private async importSelected(page: HTMLElement, next: HTMLButtonElement, skip: HTMLButtonElement): Promise<void> {
		const { folders, chats } = this.selection.picked(this.importable);
		this.importError = '';
		this.importing = true;
		for (const path of folders) {
			this.projects.add(URI.file(path), { source: 'local' });
		}
		let failed = 0;
		if (chats.length) {
			page.classList.add('importing');
			next.disabled = true;
			skip.hidden = true;
			const progress = (done: number) => next.textContent = localize('voltIntro.importProgress', "Importing {0} of {1}…", done, chats.length);
			progress(0);
			failed = (await importChats(chats, { reader: this.editorImport, history: this.history, projects: this.projects }, this.autoSettleDays(), progress)).failed;
		}
		this.importing = false;
		for (const project of this.importable) {
			this.selection.setProject(project, false);
		}
		this.updateImportable();
		if (failed) {
			this.importError = failed === 1 ? localize('voltIntro.importFailedOne', "1 chat couldn\u2019t be read. The others were imported.")
				: localize('voltIntro.importFailed', "{0} chats couldn\u2019t be read. The others were imported.", failed);
			this.rerender('projects');
		} else if (this.step === 'projects') {
			this.next();
		}
	}

	private async addFromThisMachine(): Promise<void> {
		const path = await this.folderPicker.pickFolder({
			title: localize('voltIntro.pickTitle', "Add a project"),
			subtitle: localize('voltIntro.pickSubtitle', "Choose a folder on this computer"),
			acceptLabel: localize('voltIntro.add', "Add"),
		});
		if (path) {
			this.projects.add(URI.file(path), { source: 'local' });
		}
	}

	//#endregion

	//#region 04 Pair

	private renderPair(page: HTMLElement): void {
		const devices = append(page, $('.volt-intro-devices'));
		devices.setAttribute('aria-hidden', 'true');
		renderVoltMark(append(devices, $('.laptop')), 42);
		append(devices, $('.phone')).appendChild(createVoltGlyph(page.ownerDocument));
		this.head(page, localize('voltIntro.pairLead', "Connect your phone"), localize('voltIntro.pairSub', "Scan a code to follow chats and approve changes from your phone."));
		const error = append(page, $('.volt-intro-error'));
		error.setAttribute('role', 'alert');
		const actions = this.footer(page);
		this.button(actions, localize('voltIntro.skipPair', "Skip"), () => this.finish());
		const connect = this.button(actions, localize('voltIntro.connect', "Connect Volt"), () => void this.openAddDevice(connect, error), 'primary');
	}

	private async openAddDevice(button: HTMLButtonElement, error: HTMLElement): Promise<void> {
		error.textContent = '';
		button.disabled = true;
		try {
			const modules = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltFeatureModuleService));
			const module = await modules.activate<IVoltFeatureModule & IVoltRemoteDevicesModule>(REMOTE_DEVICES_FEATURE_ID);
			if (this.closed || !button.isConnected) {
				return;
			}
			if (!module) {
				error.textContent = localize('voltIntro.noDevices', "Enable Remote Devices to pair a device.");
				return;
			}
			// The dialog restores focus to the opener when dismissed.
			button.disabled = false;
			button.focus();
			module.showAddDevice(this.instantiationService, this.layoutService.mainContainer, undefined, () => this.finish());
		} catch {
			error.textContent = localize('voltIntro.pairError', "Couldn\u2019t open device pairing. Try again.");
		} finally {
			button.disabled = false;
		}
	}

	//#endregion

	//#region Away

	/** Steps aside to a card in the corner while a terminal needs the window. */
	private stepAside(away: IAway): void {
		this.away = away;
		this.root.classList.add('away');
		this.layoutService.mainContainer.classList.remove('volt-intro-open');
		this.awayStore.clear();
		this.awayCard.replaceChildren();
		const head = append(this.awayCard, $('.away-head'));
		renderVoltMark(append(head, $('span.away-mark')), 18);
		append(head, $('span.title')).textContent = away.title;
		append(this.awayCard, $('code.away-command')).textContent = away.command;
		append(this.awayCard, $('.away-detail')).textContent = away.detail;
		const actions = append(this.awayCard, $('.away-actions'));
		const check = append(actions, $('button')) as HTMLButtonElement;
		check.type = 'button';
		check.classList.add(...voltButtonClasses('secondary'));
		check.textContent = localize('voltIntro.checkAgain', "Check again");
		this.awayStore.add(addDisposableListener(check, 'click', () => {
			const def = this.agentSetup.definitions().find(candidate => candidate.id === away.agentId);
			if (def) {
				void this.detectOne(def);
			}
		}));
		const back = append(actions, $('button')) as HTMLButtonElement;
		back.type = 'button';
		back.classList.add(...voltButtonClasses('primary'));
		back.textContent = localize('voltIntro.backToIntro', "Back to intro");
		this.awayStore.add(addDisposableListener(back, 'click', () => this.returnFromAway()));
	}

	returnFromAway(): void {
		if (!this.away) {
			return;
		}
		this.away = undefined;
		this.watch.clear();
		this.awayStore.clear();
		this.root.classList.remove('away');
		this.layoutService.mainContainer.classList.add('volt-intro-open');
		this.render(undefined);
		this.root.focus({ preventScroll: true });
	}

	//#endregion
}
