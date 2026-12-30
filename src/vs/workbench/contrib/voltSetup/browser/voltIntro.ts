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
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IVoltEditorImportService, IVoltImportedEditor, IVoltImportedFolder } from '../../../../platform/voltEditorImport/common/voltEditorImport.js';
import { IVoltFsBrowseService } from '../../../../platform/voltFsBrowse/common/voltFsBrowse.js';
import { ICliAgentDefinition } from '../../../services/voltRuntime/browser/agents/cliAgents.js';
import { createBrandIcon } from '../../../services/voltRuntime/browser/providers/providerBrands.js';
import { IAgentRuntimeService, OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../services/voltRuntime/common/runtime.js';
import { setAgentTooltip } from '../../voltAgent/browser/chrome/agentTooltip.js';
import { voltButtonClasses, VoltButtonKind } from '../../voltAgent/browser/chrome/voltButton.js';
import { renderVoltMark } from '../../voltAgent/browser/remote/voltRemoteIntro.js';
import { IVoltFolderPickerService } from '../../voltProjects/browser/folderPickerService.js';
import { tildify } from '../../voltProjects/common/browsePath.js';
import { IVoltProjectsService, VoltProjectCommands } from '../../voltProjects/common/projects.js';
import { AgentSetupService, IAgentSetupState } from './agentSetupService.js';

export type IntroStep = 'welcome' | 'agents' | 'projects' | 'parallel' | 'phone' | 'pair' | 'done';

export const INTRO_STEPS: readonly IntroStep[] = ['welcome', 'agents', 'projects', 'parallel', 'phone', 'pair', 'done'];

/** The site's hero (getvolt.dev): Axum at night. The same file is the Axum chat background. */
const BACKDROP = 'vs/workbench/contrib/voltAgent/browser/media/chatBackgrounds/axum.webp';
/** How often a CLI is checked while its install or sign-in runs in the terminal. */
const WATCH_INTERVAL_MS = 3000;
/** A forgotten terminal stops being watched after this. */
const WATCH_LIMIT_MS = 15 * 60_000;
/** Recent folders ticked for import before the user chooses. */
const PRESELECT_LIMIT = 12;
/** Folder rows shown before "Choose which" opens the whole list. */
const COLLAPSED_ROWS = 4;

type AgentState = IAgentSetupState | 'checking';

interface IAway {
	readonly title: string;
	readonly detail: string;
	readonly command?: string;
	/** The agent whose install or sign-in is being watched. */
	readonly agentId?: string;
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

/** "Five" for the headline up to ten, digits after. */
function spelled(count: number): string {
	const words = [
		localize('voltIntro.n0', "None"), localize('voltIntro.n1', "One"), localize('voltIntro.n2', "Two"), localize('voltIntro.n3', "Three"),
		localize('voltIntro.n4', "Four"), localize('voltIntro.n5', "Five"), localize('voltIntro.n6', "Six"), localize('voltIntro.n7', "Seven"),
		localize('voltIntro.n8', "Eight"), localize('voltIntro.n9', "Nine"), localize('voltIntro.n10', "Ten"),
	];
	return words[count] ?? String(count);
}

let openIntro: VoltIntro | undefined;

/**
 * The first-run intro: a full-window tour over the site's hero picture. It finds the agent CLIs
 * on this machine (install and sign in run in a terminal while the intro steps aside), imports
 * the recent folders of VS Code, Cursor and the like as projects, shows what Volt does with them,
 * offers to pair a phone, and ends on opening a project. Every step can be skipped; "Volt: Show
 * Intro" opens it again.
 */
export class VoltIntro extends Disposable {

	private readonly agentSetup: AgentSetupService;
	private readonly states = new Map<string, AgentState>();
	private editors: readonly IVoltImportedEditor[] | undefined;
	private folders: IVoltImportedFolder[] = [];
	private readonly selected = new Set<string>();
	private preselected = false;
	private choosing = false;
	private imported: number | undefined;
	private home = '';
	private changedAgents = false;
	private step: IntroStep = 'welcome';
	private away: IAway | undefined;
	private closed = false;

	private root!: HTMLElement;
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
		@IInstantiationService instantiationService: IInstantiationService,
		@IVoltProjectsService private readonly projects: IVoltProjectsService,
		@IVoltFolderPickerService private readonly folderPicker: IVoltFolderPickerService,
		@IVoltFsBrowseService private readonly fsBrowse: IVoltFsBrowseService,
		@IVoltEditorImportService private readonly editorImport: IVoltEditorImportService,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
	) {
		super();
		this.agentSetup = instantiationService.createInstance(AgentSetupService);
	}

	show(step: IntroStep = 'welcome'): void {
		if (openIntro) {
			openIntro.returnFromAway();
			openIntro.goTo(step);
			this.dispose();
			return;
		}
		openIntro = this;
		this.mount();
		this.detectAll();
		void this.editorImport.recentFolders().then(editors => this.loadedEditors(editors), () => this.loadedEditors([]));
		void this.fsBrowse.home().then(home => {
			this.home = home;
			this.rerender('projects');
		}).catch(() => undefined);
		this._register(this.projects.onDidChange(() => this.rerender('projects', 'done')));
		this.goTo(step);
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

		const photo = append(this.root, $('img.volt-intro-photo')) as HTMLImageElement;
		photo.alt = '';
		photo.draggable = false;
		photo.decoding = 'async';
		photo.src = FileAccess.asBrowserUri(BACKDROP as AppResourcePath).toString(true);
		append(this.root, $('.volt-intro-pixels'));
		append(this.root, $('.volt-intro-shade'));
		const frame = append(this.root, $('.volt-intro-frame'));
		append(frame, $('.guide.left'));
		append(frame, $('.guide.right'));

		const bar = append(this.root, $('.volt-intro-bar'));
		const brand = append(bar, $('.volt-intro-brand'));
		renderVoltMark(brand, 18);
		append(brand, $('span')).textContent = localize('voltIntro.brand', "Volt");
		append(bar, $('.volt-intro-bar-spacer'));
		this.counter = append(bar, $('.volt-intro-counter'));
		const skip = append(bar, $('button.volt-intro-skip')) as HTMLButtonElement;
		skip.type = 'button';
		skip.textContent = localize('voltIntro.skip', "Skip intro");
		setAgentTooltip(skip, localize('voltIntro.skipHint', "Run \"Volt: Show Intro\" to see it again."));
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
		const inControl = isHTMLElement(target) && !!target.closest('button, input, a, [role="checkbox"]') && target !== this.root;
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
		this.step = step;
		this.render(INTRO_STEPS.indexOf(step) < INTRO_STEPS.indexOf(previous) ? 'back' : 'forward');
	}

	private next(): void {
		const index = INTRO_STEPS.indexOf(this.step);
		if (index < INTRO_STEPS.length - 1) {
			this.goTo(INTRO_STEPS[index + 1]);
		}
	}

	private back(): void {
		const index = INTRO_STEPS.indexOf(this.step);
		if (index > 0) {
			this.goTo(INTRO_STEPS[index - 1]);
		}
	}

	/** Draws the step again in place (a CLI check came back, a folder was ticked) when it is showing. */
	private rerender(...steps: IntroStep[]): void {
		if (!this.closed && steps.includes(this.step)) {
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
			case 'parallel': this.renderParallel(page); break;
			case 'phone': this.renderPhone(page); break;
			case 'pair': this.renderPair(page); break;
			case 'done': this.renderDone(page); break;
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

	/** The step's head: number, a quiet line over a bright one, the line under them, the buttons. */
	private head(page: HTMLElement, options: { num?: string; quiet: string; lead: string; sub: string; actionsBelow?: boolean }): { head: HTMLElement; actions: HTMLElement } {
		const head = append(page, $('.volt-intro-head'));
		head.classList.toggle('actions-below', !!options.actionsBelow);
		const text = append(head, $('.volt-intro-text'));
		if (options.num) {
			append(text, $('.volt-intro-num')).textContent = options.num;
		}
		const title = append(text, $('h1.volt-intro-title'));
		append(title, $('span.quiet')).textContent = options.quiet;
		append(title, $('span.lead')).textContent = options.lead;
		append(text, $('p.volt-intro-sub')).textContent = options.sub;
		const actions = append(options.actionsBelow ? text : head, $('.volt-intro-actions'));
		append(page, $('.volt-intro-rule'));
		return { head, actions };
	}

	private stepNumber(optional = false): string {
		const num = String(INTRO_STEPS.indexOf(this.step) + 1).padStart(2, '0');
		return optional ? localize('voltIntro.optionalNum', "{0} · optional", num) : num;
	}

	/**
	 * A pill button. The primary one shows the Return glyph and Enter presses it; `notDefault` draws it white
	 * without that (a card's own action, like Sign in).
	 */
	private button(parent: HTMLElement, label: string, run: () => void, kind: VoltButtonKind | 'link' = 'secondary', options?: { enabled?: boolean; icon?: ThemeIcon; busy?: boolean; id?: string; notDefault?: boolean }): HTMLButtonElement {
		const isDefault = kind === 'primary' && !options?.notDefault;
		const button = append(parent, $('button.volt-intro-button')) as HTMLButtonElement;
		button.type = 'button';
		if (kind === 'link') {
			button.classList.add('volt-intro-link');
		} else {
			button.classList.add(...voltButtonClasses(kind));
		}
		if (isDefault) {
			button.classList.add('volt-intro-primary');
			this.primary = button;
		}
		if (options?.id) {
			button.dataset.introFocus = options.id;
			this.focusables.set(options.id, button);
		}
		if (options?.busy) {
			append(button, $('span.volt-intro-spin')).appendChild(renderIcon(Codicon.loading));
		} else if (options?.icon) {
			button.appendChild(renderIcon(options.icon));
		}
		append(button, $('span.label')).textContent = label;
		if (isDefault) {
			append(button, $('span.volt-intro-enter')).textContent = '\u21B5';
		}
		button.disabled = options?.enabled === false;
		this.renderStore.add(addDisposableListener(button, 'click', e => {
			EventHelper.stop(e, true);
			run();
		}));
		return button;
	}

	private backAndContinue(actions: HTMLElement, continueLabel = localize('voltIntro.continue', "Continue")): void {
		this.button(actions, localize('voltIntro.back', "Back"), () => this.back());
		this.button(actions, continueLabel, () => this.next(), 'primary');
	}

	private agentStates(): AgentState[] {
		return this.agentSetup.definitions().map(def => this.states.get(def.id) ?? 'checking');
	}

	/** The Volt mark with every agent around it; agents ready on this machine are wired to it. */
	private renderOrbit(parent: HTMLElement): void {
		const orbit = append(parent, $('.volt-intro-orbit'));
		append(orbit, $('.ring.outer'));
		append(orbit, $('.ring.inner'));
		const defs = this.agentSetup.definitions();
		const count = defs.length;
		defs.forEach((def, index) => {
			// From the top, clockwise.
			const angle = -Math.PI / 2 + (index / count) * Math.PI * 2;
			const state = this.states.get(def.id);
			const ready = !!state && state !== 'checking' && state.installed;
			if (ready) {
				const line = append(orbit, $('.wire'));
				line.style.setProperty('--intro-angle', `${angle}rad`);
				line.style.setProperty('--intro-delay', `${0.35 + index * 0.06}s`);
				append(line, $('.pulse')).style.animationDelay = `${1.2 + index * 0.37}s`;
			}
			const tile = append(orbit, $('.tile'));
			tile.classList.toggle('ready', ready);
			tile.style.setProperty('--intro-x', `${50 + Math.cos(angle) * 38}%`);
			tile.style.setProperty('--intro-y', `${50 + Math.sin(angle) * 38}%`);
			tile.style.setProperty('--intro-delay', `${0.15 + index * 0.06}s`);
			tile.style.setProperty('--intro-float', `${(index % 4) * 1.3}s`);
			tile.appendChild(createBrandIcon(def.id, 26));
			setAgentTooltip(tile, def.label);
		});
		const center = append(orbit, $('.center'));
		renderVoltMark(center, 120);
	}

	//#endregion

	//#region 01 Welcome

	private renderWelcome(page: HTMLElement): void {
		const { actions } = this.head(page, {
			quiet: localize('voltIntro.welcomeQuiet', "Meet Volt,"),
			lead: localize('voltIntro.welcomeLead', "every agent in one workspace"),
			sub: localize('voltIntro.welcomeSub', "Claude Code, Codex, Cursor and more, side by side on your Mac, on your phone and in the cloud."),
			actionsBelow: true,
		});
		this.button(actions, localize('voltIntro.getStarted', "Get started"), () => this.next(), 'primary');
		this.renderOrbit(append(page, $('.volt-intro-body.center')));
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
		this.rerender('welcome', 'agents', 'done');
		return state;
	}

	private renderAgents(page: HTMLElement): void {
		const counts = countAgents(this.agentStates());
		const lead = counts.checking && !counts.ready
			? localize('voltIntro.agentsChecking', "Looking for them on this machine")
			: counts.ready === 0
				? localize('voltIntro.agentsNone', "Set up the first one here")
				: counts.ready === 1
					? localize('voltIntro.agentsOne', "One is ready on this machine")
					: localize('voltIntro.agentsMany', "{0} are ready on this machine", spelled(counts.ready));
		const { actions } = this.head(page, {
			num: this.stepNumber(),
			quiet: localize('voltIntro.agentsQuiet', "Bring your agents."),
			lead,
			sub: localize('voltIntro.agentsSub', "Volt runs the agent CLIs installed here, each with its own login, models and limits. Sign in to any that need it, or set up the rest later from Settings."),
		});
		this.backAndContinue(actions);

		const body = append(page, $('.volt-intro-body'));
		const status = append(body, $('.volt-intro-status'));
		const parts = [
			localize('voltIntro.countReady', "{0} ready", counts.ready),
			...(counts.signIn ? [localize('voltIntro.countSignIn', "{0} need sign-in", counts.signIn)] : []),
			...(counts.missing ? [localize('voltIntro.countMissing', "{0} not installed", counts.missing)] : []),
			...(counts.checking ? [localize('voltIntro.countChecking', "{0} checking", counts.checking)] : []),
		];
		append(status, $('span')).textContent = parts.join(' · ');
		this.button(status, localize('voltIntro.redetect', "Re-detect"), () => {
			this.states.clear();
			this.detectAll();
			this.render(undefined);
		}, 'link', { icon: Codicon.refresh, id: 'redetect' });

		const grid = append(body, $('.volt-intro-agents'));
		for (const def of this.agentSetup.definitions()) {
			this.renderAgentCard(grid, def, this.states.get(def.id));
		}
	}

	private renderAgentCard(grid: HTMLElement, def: ICliAgentDefinition, state: AgentState | undefined): void {
		const card = append(grid, $('.volt-intro-agent'));
		const top = append(card, $('.top'));
		append(top, $('.icon')).appendChild(createBrandIcon(def.id, 28));
		if (def.earlyAccess) {
			append(top, $('span.badge')).textContent = localize('voltIntro.earlyAccess', "Early Access");
		}
		const name = append(card, $('.name'));
		name.textContent = def.label;
		const status = append(card, $('.state'));
		const dot = append(status, $('span.dot'));
		const label = append(status, $('span'));
		const actions = append(card, $('.actions'));
		if (!state || state === 'checking') {
			card.classList.add('checking');
			dot.classList.add('checking');
			label.textContent = localize('voltIntro.checking', "Checking…");
			return;
		}
		if (state.path) {
			setAgentTooltip(name, state.version ? `${state.path} · ${state.version}` : state.path);
		}
		if (!state.installed) {
			card.classList.add('missing');
			dot.classList.add('missing');
			label.textContent = localize('voltIntro.notInstalled', "Not installed");
			const install = this.agentSetup.installCommand(state);
			if (install) {
				const button = this.button(actions, localize('voltIntro.setUp', "Set up"), () => void this.runAgent(state, 'install'), 'link', { id: `install-${def.id}` });
				button.appendChild(renderIcon(Codicon.chevronRight));
				setAgentTooltip(button, localize('voltIntro.installHint', "Runs {0} in a terminal", install));
			} else if (state.info) {
				const docs = state.info.docsUrl;
				const button = this.button(actions, localize('voltIntro.installGuide', "Install guide"), () => void this.openerService.open(URI.parse(docs), { openExternal: true }), 'link', { id: `docs-${def.id}` });
				button.appendChild(renderIcon(Codicon.linkExternal));
			}
			return;
		}
		const login = this.agentSetup.loginCommand(state);
		if (state.signIn.kind === 'signedOut') {
			card.classList.add('warn');
			dot.classList.add('warn');
			label.textContent = localize('voltIntro.needsSignIn', "Needs sign-in");
			if (login) {
				const button = this.button(actions, localize('voltIntro.signIn', "Sign in"), () => void this.runAgent(state, 'login'), 'primary', { id: `login-${def.id}`, notDefault: true });
				button.classList.add('small');
				setAgentTooltip(button, localize('voltIntro.signInHint', "Runs {0} in a terminal", login));
			}
			return;
		}
		card.classList.add('ready');
		dot.classList.add('ready');
		label.textContent = state.signIn.kind === 'signedIn'
			? (state.signIn.plan ? localize('voltIntro.connectedPlan', "Connected · {0}", state.signIn.plan) : localize('voltIntro.connected', "Connected"))
			: localize('voltIntro.installed', "Installed");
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

	private loadedEditors(editors: readonly IVoltImportedEditor[]): void {
		this.editors = editors;
		this.folders = recentFolders(editors);
		if (!this.preselected) {
			this.preselected = true;
			for (const folder of this.folders) {
				if (this.selected.size >= PRESELECT_LIMIT) {
					break;
				}
				if (!this.isAdded(folder.path)) {
					this.selected.add(folder.path);
				}
			}
		}
		this.rerender('projects');
	}

	private isAdded(path: string): boolean {
		return !!this.projects.getByUri(URI.file(path));
	}

	private renderProjects(page: HTMLElement): void {
		const editors = this.editors;
		const found = this.folders.length;
		const toImport = [...this.selected].filter(path => !this.isAdded(path)).length;
		const sources = (editors ?? []).filter(editor => editor.folders.some(folder => folder.exists)).map(editor => editor.label);
		const lead = !editors
			? localize('voltIntro.projectsReading', "Looking for recent folders")
			: found === 0
				? localize('voltIntro.projectsNone', "Add the folders you work in")
				: found === 1
					? localize('voltIntro.projectsOne', "One project is already on this machine.")
					: localize('voltIntro.projectsMany', "{0} projects are already on this machine.", found);
		const sub = found === 1
			? localize('voltIntro.projectsSubOne', "Volt found it in {0}. The folder stays where it is; nothing is copied or changed.", sources.join(', '))
			: found
				? localize('voltIntro.projectsSub', "Volt found them in {0}. Folders stay where they are; nothing is copied or changed.", sources.join(', '))
				: localize('voltIntro.projectsSubNone', "Chats start in a project. Pick a folder on this machine, clone a Git URL, or clone from GitHub.");
		const { actions } = this.head(page, {
			num: this.stepNumber(),
			quiet: localize('voltIntro.projectsQuiet', "Bring your work."),
			lead,
			sub,
			actionsBelow: true,
		});
		this.button(actions, localize('voltIntro.back', "Back"), () => this.back());
		if (found && this.imported === undefined) {
			this.button(actions, this.choosing ? localize('voltIntro.chooseDone', "Done choosing") : localize('voltIntro.chooseWhich', "Choose which"), () => {
				this.choosing = !this.choosing;
				this.render(undefined);
			}, 'secondary', { id: 'choose' });
			this.button(actions, localize('voltIntro.notNow', "Not now"), () => this.next());
			this.button(actions, toImport === 1 ? localize('voltIntro.importOne', "Import 1 project") : localize('voltIntro.importMany', "Import {0} projects", toImport), () => this.importSelected(), 'primary', { enabled: toImport > 0 });
		} else {
			this.button(actions, localize('voltIntro.continue', "Continue"), () => this.next(), 'primary');
		}

		const body = append(page, $('.volt-intro-body.narrow'));
		if (editors && editors.length) {
			const cards = append(body, $('.volt-intro-sources'));
			for (const editor of editors) {
				const present = editor.folders.filter(folder => folder.exists).length;
				if (!present) {
					continue;
				}
				const card = append(cards, $('.volt-intro-source'));
				const title = append(card, $('.title'));
				title.appendChild(renderIcon(editor.id === 'vscode' ? Codicon.vscode : editor.id === 'vscodeInsiders' ? Codicon.vscodeInsiders : Codicon.window));
				append(title, $('span')).textContent = editor.label;
				append(card, $('.count')).textContent = present === 1 ? localize('voltIntro.folderOne', "1 recent folder") : localize('voltIntro.folderMany', "{0} recent folders", present);
			}
		}

		if (found) {
			this.renderFolderList(body);
		}

		const add = append(body, $('.volt-intro-add'));
		append(add, $('span')).textContent = localize('voltIntro.orAdd', "Or add one:");
		this.button(add, isMacintosh ? localize('voltIntro.thisMac', "This Mac") : localize('voltIntro.thisPC', "This PC"), () => void this.addFromThisMachine(), 'link', { icon: Codicon.folderOpened, id: 'add-local' });
		this.button(add, localize('voltIntro.gitUrl', "Git URL"), () => void this.commandService.executeCommand(VoltProjectCommands.cloneFromUrl), 'link', { icon: Codicon.link, id: 'add-url' });
		this.button(add, localize('voltIntro.github', "GitHub"), () => void this.commandService.executeCommand(VoltProjectCommands.cloneFromGitHub), 'link', { icon: Codicon.github, id: 'add-github' });

		if (this.imported !== undefined) {
			const done = append(body, $('.volt-intro-result'));
			done.appendChild(renderIcon(Codicon.check));
			append(done, $('span')).textContent = this.imported === 1
				? localize('voltIntro.importedOne', "1 project added. Its chats start from the sidebar.")
				: localize('voltIntro.importedMany', "{0} projects added. Their chats start from the sidebar.", this.imported);
		}
		append(body, $('.volt-intro-note')).textContent = localize('voltIntro.projectsLater', "You can also do this later: Add Project in the sidebar, or \"Volt: Set Up Agents and Projects\" from the Command Palette.");
	}

	private renderFolderList(body: HTMLElement): void {
		const list = append(body, $('.volt-intro-folders'));
		list.classList.toggle('choosing', this.choosing);
		const shown = this.choosing ? this.folders : this.folders.filter(folder => this.selected.has(folder.path) || this.isAdded(folder.path)).slice(0, COLLAPSED_ROWS);
		const rows = shown.length ? shown : this.folders.slice(0, COLLAPSED_ROWS);
		for (const folder of rows) {
			const added = this.isAdded(folder.path);
			const checked = added || this.selected.has(folder.path);
			const row = append(list, $('button.volt-intro-folder')) as HTMLButtonElement;
			row.type = 'button';
			row.dataset.introFocus = `folder:${folder.path}`;
			this.focusables.set(row.dataset.introFocus, row);
			row.setAttribute('role', 'checkbox');
			row.setAttribute('aria-checked', String(checked));
			row.disabled = added;
			row.classList.toggle('checked', checked);
			const box = append(row, $('span.check'));
			if (checked) {
				box.appendChild(renderIcon(Codicon.check));
			}
			append(row, $('span.name')).textContent = folder.name;
			append(row, $('span.path')).textContent = this.home ? tildify(folder.path, this.home) : folder.path;
			const tail = append(row, $('span.tail'));
			if (added) {
				tail.textContent = localize('voltIntro.inVolt', "In Volt");
			} else if (folder.gitRepo) {
				tail.appendChild(renderIcon(Codicon.repo));
				append(tail, $('span')).textContent = localize('voltIntro.git', "Git");
			}
			this.renderStore.add(addDisposableListener(row, 'click', () => {
				if (this.selected.has(folder.path)) {
					this.selected.delete(folder.path);
				} else {
					this.selected.add(folder.path);
				}
				this.render(undefined);
			}));
		}
		if (!this.choosing) {
			const rest = this.folders.length - rows.length;
			const selectedRest = [...this.selected].filter(path => !rows.some(folder => folder.path === path)).length;
			if (rest > 0) {
				const more = append(list, $('.volt-intro-more'));
				more.textContent = selectedRest
					? localize('voltIntro.moreSelected', "{0} more selected · {1} not selected", selectedRest, rest - selectedRest)
					: localize('voltIntro.moreNotSelected', "{0} more, not selected", rest);
			}
		}
	}

	private importSelected(): void {
		let added = 0;
		for (const path of this.selected) {
			if (!this.isAdded(path)) {
				this.projects.add(URI.file(path), { source: 'local' });
				added++;
			}
		}
		this.selected.clear();
		this.choosing = false;
		this.imported = (this.imported ?? 0) + added;
		this.render(undefined);
	}

	private async addFromThisMachine(): Promise<string | undefined> {
		const path = await this.folderPicker.pickFolder({
			title: localize('voltIntro.pickTitle', "Add a project"),
			subtitle: localize('voltIntro.pickSubtitle', "Choose a folder on this computer"),
			acceptLabel: localize('voltIntro.add', "Add"),
		});
		if (path) {
			this.projects.add(URI.file(path), { source: 'local' });
		}
		return path;
	}

	//#endregion

	//#region 04 Parallel

	private renderParallel(page: HTMLElement): void {
		const { actions } = this.head(page, {
			num: this.stepNumber(),
			quiet: localize('voltIntro.parallelQuiet', "Run them all at once."),
			lead: localize('voltIntro.parallelLead', "Every task gets its own worktree"),
			sub: localize('voltIntro.parallelSub', "Review the diff, run the tests, check the page and open the pull request without leaving Volt."),
		});
		this.backAndContinue(actions);
		const scene = append(append(page, $('.volt-intro-body.center')), $('.volt-intro-scene.parallel'));

		// The chats, each on its own branch.
		const chats = append(scene, $('.volt-intro-card.chats'));
		this.windowDots(append(chats, $('.card-bar')));
		append(chats, $('.card-caption')).textContent = localize('voltIntro.sceneProject', "shop-web · 4 running");
		const rows: { title: string; agent: string; branch: string; state: 'ready' | 'running' | 'ask'; meta: string }[] = [
			{ title: localize('voltIntro.chat1', "Fix the checkout redirect"), agent: 'claude-code', branch: 'fix-checkout', state: 'ready', meta: localize('voltIntro.ready', "Ready") },
			{ title: localize('voltIntro.chat2', "Retry failed webhooks"), agent: 'codex', branch: 'webhook-retry', state: 'running', meta: '2m' },
			{ title: localize('voltIntro.chat3', "Move search to Postgres"), agent: 'cursor-acp', branch: 'pg-search', state: 'running', meta: '6m' },
			{ title: localize('voltIntro.chat4', "Seed the staging data"), agent: 'opencode', branch: 'seed', state: 'ask', meta: localize('voltIntro.ask', "Ask") },
		];
		rows.forEach((spec, index) => {
			const row = append(chats, $('.chat-row'));
			row.classList.add(spec.state);
			row.style.setProperty('--intro-delay', `${0.25 + index * 0.08}s`);
			append(row, $('span.state-icon')).appendChild(renderIcon(spec.state === 'ready' ? Codicon.passFilled : spec.state === 'ask' ? Codicon.warning : Codicon.loading));
			const text = append(row, $('.text'));
			append(text, $('.title')).textContent = spec.title;
			const meta = append(text, $('.meta'));
			meta.appendChild(createBrandIcon(spec.agent, 12));
			append(meta, $('span')).textContent = `${this.agentLabel(spec.agent)} · ${spec.branch}`;
			append(row, $('span.when')).textContent = spec.meta;
		});

		// Its diff and test run.
		const diff = append(scene, $('.volt-intro-card.diff'));
		const diffHead = append(diff, $('.card-head'));
		append(diffHead, $('span.file')).textContent = 'src/checkout/redirect.ts';
		const stat = append(diffHead, $('span.stat'));
		append(stat, $('span.add')).textContent = '+18';
		append(stat, $('span.del')).textContent = '\u22127';
		const code = append(diff, $('.code'));
		const lines: [' ' | '+' | '-', string][] = [
			[' ', 'const params = new URL(req.url).searchParams'],
			['-', 'if (params.get("state") !== session.state) {'],
			['+', 'const state = decodeURIComponent(params.get("state") ?? "")'],
			['+', 'if (state !== session.state) {'],
			[' ', '  return redirect("/cart?error=state")'],
			[' ', '}'],
		];
		for (const [kind, text] of lines) {
			const line = append(code, $('.line'));
			line.classList.toggle('add', kind === '+');
			line.classList.toggle('del', kind === '-');
			append(line, $('span.sign')).textContent = kind === ' ' ? '' : kind === '-' ? '\u2212' : '+';
			append(line, $('span')).textContent = text;
		}
		const diffFoot = append(diff, $('.card-foot'));
		const tests = append(diffFoot, $('span.tests'));
		tests.appendChild(renderIcon(Codicon.passFilled));
		append(tests, $('span')).textContent = localize('voltIntro.testsPassed', "24 tests passed");
		append(diffFoot, $('span.fake-button')).textContent = localize('voltIntro.openPr', "Open PR");

		// The page it changed, checked in Volt's browser.
		const browser = append(scene, $('.volt-intro-card.browser'));
		const browserBar = append(browser, $('.card-bar'));
		this.windowDots(browserBar);
		append(browserBar, $('span.url')).textContent = 'localhost:3000/cart';
		const pageBody = append(browser, $('.page'));
		append(pageBody, $('.page-logo'));
		append(pageBody, $('.page-field'));
		append(pageBody, $('.page-field'));
		append(pageBody, $('.page-submit'));
		const check = append(browser, $('.check-pill'));
		check.appendChild(renderIcon(Codicon.check));
		append(check, $('span')).textContent = localize('voltIntro.checkoutWorks', "Checkout works");
	}

	private windowDots(parent: HTMLElement): void {
		const dots = append(parent, $('span.dots'));
		append(dots, $('i'));
		append(dots, $('i'));
		append(dots, $('i'));
	}

	private agentLabel(id: string): string {
		return this.agentSetup.definitions().find(def => def.id === id)?.label ?? id;
	}

	//#endregion

	//#region 05 Phone

	private renderPhone(page: HTMLElement): void {
		const { actions } = this.head(page, {
			num: this.stepNumber(),
			quiet: isMacintosh ? localize('voltIntro.phoneQuiet', "Your Mac, in your pocket.") : localize('voltIntro.phoneQuietPC', "Your computer, in your pocket."),
			lead: localize('voltIntro.phoneLead', "Step away, keep going"),
			sub: localize('voltIntro.phoneSub', "Volt on your phone picks up any chat and answers approvals, wherever you are."),
		});
		this.backAndContinue(actions);
		const scene = append(append(page, $('.volt-intro-body.center')), $('.volt-intro-scene.phone'));

		const ask = append(scene, $('.volt-intro-card.approval'));
		const askBar = append(ask, $('.card-bar'));
		this.windowDots(askBar);
		append(askBar, $('span.title')).textContent = localize('voltIntro.chat4', "Seed the staging data");
		const agent = append(askBar, $('span.agent'));
		agent.appendChild(createBrandIcon('opencode', 12));
		append(agent, $('span')).textContent = this.agentLabel('opencode');
		append(ask, $('p.message')).textContent = localize('voltIntro.approvalMessage', "The schema is ready. I need to run the migration against staging before seeding.");
		const box = append(ask, $('.approval-box'));
		append(box, $('.approval-title')).textContent = localize('voltIntro.approvalNeeded', "Approval needed");
		append(box, $('code')).textContent = '$ bun run db:migrate --env staging';
		const buttons = append(box, $('.approval-buttons'));
		append(buttons, $('span.fake-button.primary')).textContent = localize('voltIntro.approve', "Approve");
		append(buttons, $('span.fake-button')).textContent = localize('voltIntro.deny', "Deny");

		const link = append(scene, $('.volt-intro-remote'));
		append(link, $('span.dash'));
		append(link, $('span.pill')).textContent = localize('voltIntro.remote', "remote");
		append(link, $('span.dash'));

		const phone = append(scene, $('.volt-intro-phone'));
		const screen = append(phone, $('.screen'));
		const status = append(screen, $('.status'));
		append(status, $('span.time')).textContent = '9:41';
		append(status, $('span.island'));
		const signal = append(status, $('span.signal'));
		signal.appendChild(renderIcon(Codicon.radioTower));
		append(signal, $('span.battery'));
		const note = append(screen, $('.notification'));
		renderVoltMark(append(note, $('.app')), 30);
		const noteText = append(note, $('.text'));
		const noteHead = append(noteText, $('.head'));
		append(noteHead, $('strong')).textContent = localize('voltIntro.noteTitle', "Seed the staging data needs you");
		append(noteHead, $('span')).textContent = localize('voltIntro.now', "now");
		append(noteText, $('.body')).textContent = localize('voltIntro.noteBody', "OpenCode wants to run a migration. Approve?");
		append(screen, $('.phone-title')).textContent = localize('voltIntro.phoneHome', "Chats");
		append(screen, $('.phone-sub')).textContent = localize('voltIntro.phoneGreeting', "Good evening. 4 running on your Mac.");
		const tiles = append(screen, $('.phone-tiles'));
		const tile = (icon: ThemeIcon, label: string, count: string, tone?: string) => {
			const element = append(tiles, $('.phone-tile'));
			if (tone) {
				element.classList.add(tone);
			}
			element.appendChild(renderIcon(icon));
			const text = append(element, $('span'));
			text.textContent = label;
			if (count) {
				append(text, $('em')).textContent = ` ${count}`;
			}
		};
		tile(Codicon.pulse, localize('voltIntro.tileActivity', "Activity"), '');
		tile(Codicon.bell, localize('voltIntro.tileNeedsYou', "Needs you"), '1', 'warn');
		tile(Codicon.loading, localize('voltIntro.tileRunning', "Running"), '3');
		tile(Codicon.passFilled, localize('voltIntro.tileReview', "Ready for review"), '1', 'ok');
	}

	//#endregion

	//#region 06 Pair

	private renderPair(page: HTMLElement): void {
		const { actions } = this.head(page, {
			num: this.stepNumber(true),
			quiet: localize('voltIntro.pairQuiet', "Pair to go remote."),
			lead: localize('voltIntro.pairLead', "Only needed for your phone"),
			sub: localize('voltIntro.pairSub', "Everything else works without an account. You can pair a device later from Settings > Devices."),
		});
		this.button(actions, localize('voltIntro.back', "Back"), () => this.back());
		this.button(actions, localize('voltIntro.notNow', "Not now"), () => this.next(), 'primary');

		const scene = append(append(page, $('.volt-intro-body.center')), $('.volt-intro-scene.pair'));
		const left = append(scene, $('.volt-intro-card.side'));
		append(left, $('.side-title')).textContent = localize('voltIntro.pairing', "Pairing");
		for (const line of [
			localize('voltIntro.pairLine1', "Links this computer to your phone"),
			localize('voltIntro.pairLine2', "Over Wi-Fi, Volt Link, Tailscale or SSH"),
			localize('voltIntro.pairLine3', "Unpair any device from Settings"),
		]) {
			append(left, $('.side-line')).textContent = line;
		}

		const center = append(scene, $('.volt-intro-card.pair-card'));
		const title = append(center, $('.pair-title'));
		renderVoltMark(title, 28);
		append(title, $('span')).textContent = localize('voltIntro.pairCardTitle', "Pair a device");
		const pair = this.button(center, localize('voltIntro.addDevice', "Add Device"), () => void this.openAddDevice(), 'primary', { icon: Codicon.deviceMobile, id: 'add-device', notDefault: true });
		pair.classList.add('wide');
		append(center, $('.pair-hint')).textContent = localize('voltIntro.pairHint', "Shows a QR code. Scan it with the Volt app on your phone.");

		const right = append(scene, $('.volt-intro-card.side.light'));
		append(right, $('.side-title')).textContent = isMacintosh ? localize('voltIntro.staysMac', "Stays on this Mac") : localize('voltIntro.staysPC', "Stays on this computer");
		for (const line of [
			localize('voltIntro.stays1', "Your agents and their logins"),
			localize('voltIntro.stays2', "Repositories and worktrees"),
			localize('voltIntro.stays3', "Every command and tool call"),
		]) {
			const row = append(right, $('.side-line'));
			row.appendChild(renderIcon(Codicon.check));
			append(row, $('span')).textContent = line;
		}
	}

	private async openAddDevice(): Promise<void> {
		this.stepAside({
			title: localize('voltIntro.pairingTitle', "Pairing a device"),
			detail: localize('voltIntro.pairingDetail', "Finish in Add Device, then come back to the intro."),
		});
		await this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'devices:add');
	}

	//#endregion

	//#region 07 Done

	private renderDone(page: HTMLElement): void {
		const { head, actions } = this.head(page, {
			quiet: localize('voltIntro.doneQuiet', "You're all set."),
			lead: localize('voltIntro.doneLead', "Open a project to start"),
			sub: localize('voltIntro.doneSub', "Point Volt at a folder and start a chat in it. Everything you saw lives in the sidebar."),
			actionsBelow: true,
		});
		const projects = this.projects.list();
		this.button(actions, localize('voltIntro.openProject', "Open a project"), () => void this.openProject(), 'primary', { id: 'open-project' });
		this.button(actions, localize('voltIntro.explore', "Explore first"), () => this.finish());
		this.button(actions, localize('voltIntro.back', "Back"), () => this.back(), 'ghost');

		const summary = append(head, $('.volt-intro-summary'));
		const counts = countAgents(this.agentStates());
		const line = (ok: boolean, label: string, value: string) => {
			const row = append(summary, $('.summary-row'));
			row.classList.toggle('ok', ok);
			append(row, $('span.mark')).appendChild(renderIcon(ok ? Codicon.check : Codicon.dash));
			append(row, $('span.label')).textContent = label;
			append(row, $('span.value')).textContent = value;
		};
		line(counts.ready > 0, localize('voltIntro.sumAgents', "Agents"), [
			localize('voltIntro.sumReady', "{0} ready", counts.ready),
			...(counts.signIn ? [localize('voltIntro.sumSignIn', "{0} need sign-in", counts.signIn)] : []),
		].join(' · '));
		line(projects.length > 0, localize('voltIntro.sumProjects', "Projects"), projects.length === 1 ? localize('voltIntro.sumProjectOne', "1 in Volt") : localize('voltIntro.sumProjectMany', "{0} in Volt", projects.length));
		line(false, localize('voltIntro.sumPhone', "Phone"), localize('voltIntro.sumPhoneValue', "Pair anytime in Settings"));

		this.renderOrbit(append(page, $('.volt-intro-body.center')));
	}

	/** Picks a folder, adds it as a project, closes the intro and opens a chat in it. */
	private async openProject(): Promise<void> {
		const path = await this.addFromThisMachine();
		const project = path ? this.projects.getByUri(URI.file(path)) : undefined;
		if (!project) {
			return;
		}
		this.finish();
		await this.projects.open(project.id);
	}

	//#endregion

	//#region Away

	/** Steps aside to a card in the corner while a terminal or Settings needs the window. */
	private stepAside(away: IAway): void {
		this.away = away;
		this.root.classList.add('away');
		this.layoutService.mainContainer.classList.remove('volt-intro-open');
		this.awayStore.clear();
		this.awayCard.replaceChildren();
		const head = append(this.awayCard, $('.away-head'));
		renderVoltMark(append(head, $('span.away-mark')), 18);
		append(head, $('span.title')).textContent = away.title;
		if (away.command) {
			append(this.awayCard, $('code.away-command')).textContent = away.command;
		}
		append(this.awayCard, $('.away-detail')).textContent = away.detail;
		const actions = append(this.awayCard, $('.away-actions'));
		if (away.agentId) {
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
		}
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
