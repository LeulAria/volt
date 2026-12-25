/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import {
	buildPrVizPrompt,
	buildPrVizQuestion,
	IPrVisualizerSource,
	IPrVizEdge,
	IPrVizGraph,
	IPrVizLayout,
	IPrVizNode,
	IPrVizRect,
	layoutPrVizGraph,
	parsePrVizGraph,
	PR_VIZ_SYSTEM_PROMPT,
	PrVizChange,
	prVizCacheKey,
	prVizEdgeMiddle,
	prVizEdgePath,
	prVizFindStaleSource,
	prVizKeyIsWithin,
	prVizLevelOf,
	PrVizLevel,
	prVizModelKey,
	PrVizNodeKind,
	prVizNodeStats,
} from '../../common/agentPrVisualizer.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';

/**
 * The pull request view's Visualizer tab: the change as a graph a model writes one level at a
 * time. The architecture comes first; a component, a file and a function are each generated
 * when the reviewer goes into them, and every generated level is kept, so going back, forward or
 * to another tab never asks the model again.
 */

export interface IPrVisualizerDelegate {
	/** One model answer for `prompt`; undefined when no model answered. The host picks the model. */
	generate(prompt: string, systemPrompt: string): Promise<string | undefined>;
	/** The model the host's picker shows (its ref keys the cache; its label shows in the empty state). Undefined: none available. */
	model(): { readonly ref: string; readonly label: string } | undefined;
	/** Show this file's change in the Code tab, at `line` of its new side when given. */
	openFile(path: string, line?: number): void;
	/** Send a question to the review chat on the right. */
	ask(text: string): void;
	/** The review skill the host's skill picker shows (keys the cache; shows in the empty state). Undefined or empty: none. */
	skillName?(): string | undefined;
	/** That skill's instructions, sent with every generation as the reviewer's skill. */
	skillInstructions?(): Promise<string | undefined>;
}

//#region Icons (24x24 strokes, stroke-width 1)

/** One stroke of an icon: its path, and optionally a faded opacity or a dash pattern. */
type IconStroke = string | { readonly d: string; readonly opacity?: number; readonly dash?: number };

/** The empty state's mark: two nodes joined through a diamond, the routes faded. */
const ICON_MAP: readonly IconStroke[] = [
	{ d: 'M9 12H8.5C6.567 12 5 10.433 5 8.5C5 6.567 6.56687 5 8.49987 5H14', opacity: 0.25 },
	{ d: 'M10 19H15.5C17.433 19 19 17.433 19 15.5C19 13.567 17.4336 12 15.5006 12H15', opacity: 0.25 },
	'M3 19C3 18.535 3 18.3025 3.05111 18.1118C3.18981 17.5941 3.59413 17.1898 4.11177 17.0511C4.30252 17 4.53501 17 5 17H8C8.46499 17 8.69748 17 8.88823 17.0511C9.40587 17.1898 9.81019 17.5941 9.94889 18.1118C10 18.3025 10 18.535 10 19C10 19.465 10 19.6975 9.94889 19.8882C9.81019 20.4059 9.40587 20.8102 8.88823 20.9489C8.69748 21 8.46499 21 8 21H5C4.53501 21 4.30252 21 4.11177 20.9489C3.59413 20.8102 3.18981 20.4059 3.05111 19.8882C3 19.6975 3 19.465 3 19Z',
	'M14 5C14 4.53501 14 4.30252 14.0511 4.11177C14.1898 3.59413 14.5941 3.18981 15.1118 3.05111C15.3025 3 15.535 3 16 3H19C19.465 3 19.6975 3 19.8882 3.05111C20.4059 3.18981 20.8102 3.59413 20.9489 4.11177C21 4.30252 21 4.53501 21 5C21 5.46499 21 5.69748 20.9489 5.88823C20.8102 6.40587 20.4059 6.81019 19.8882 6.94889C19.6975 7 19.465 7 19 7H16C15.535 7 15.3025 7 15.1118 6.94889C14.5941 6.81019 14.1898 6.40587 14.0511 5.88823C14 5.69748 14 5.46499 14 5Z',
	{ d: 'M10 19H15.5C17.433 19 19 17.433 19 15.5C19 13.567 17.4336 12 15.5006 12H15', dash: 18 },
	{ d: 'M9 12H8.5C6.567 12 5 10.433 5 8.5C5 6.567 6.56687 5 8.49987 5H14', dash: 18 },
	'M10.6325 10.467C11.277 9.82235 11.5993 9.50001 11.9998 9.5C12.4003 9.49999 12.7226 9.82229 13.3672 10.4669L13.5332 10.6329C14.1777 11.2774 14.5 11.5997 14.5 12.0002C14.5 12.4007 14.1777 12.723 13.5331 13.3675L13.3673 13.5333C12.7227 14.1778 12.4005 14.5 12 14.5C11.5996 14.5 11.2773 14.1778 10.6328 13.5333L10.4669 13.3674C9.82231 12.7229 9.50003 12.4007 9.5 12.0002C9.49997 11.5997 9.82221 11.2774 10.4667 10.6329L10.6325 10.467Z',
];
/** Lucide `play`: starts the generation. */
const ICON_START: readonly IconStroke[] = ['M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z'];
/** Lucide `rotate-ccw`: tries again. */
const ICON_RETRY: readonly IconStroke[] = ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'];
/** Lucide `log-in`: goes inside a node. */
const ICON_ENTER: readonly IconStroke[] = ['M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4', 'm10 17 5-5-5-5', 'M15 12H3'];
/** Zoom out and in: a magnifier with a minus, and with a plus. */
const ICON_ZOOM_OUT: readonly IconStroke[] = ['M14 11H8M21 21L17 17M19 11C19 15.4183 15.4183 19 11 19C6.58172 19 3 15.4183 3 11C3 6.58172 6.58172 3 11 3C15.4183 3 19 6.58172 19 11Z'];
const ICON_ZOOM_IN: readonly IconStroke[] = ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'M21 21L16.65 16.65', 'M11 8V14', 'M8 11H14'];
/** Lucide `scan`: fit the level in view. */
const ICON_FIT: readonly IconStroke[] = ['M3 7V5a2 2 0 0 1 2-2h2', 'M17 3h2a2 2 0 0 1 2 2v2', 'M21 17v2a2 2 0 0 1-2 2h-2', 'M7 21H5a2 2 0 0 1-2-2v-2'];

type VizIcon = ThemeIcon | readonly IconStroke[];

/** A codicon, or an inline stroke icon (currentColor, stroke-width 1). */
function vizIcon(icon: VizIcon): HTMLElement {
	if (ThemeIcon.isThemeIcon(icon)) {
		return renderIcon(icon);
	}
	const el = $('span.volt-pr-viz-svg');
	const svg = el.ownerDocument.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const stroke of icon) {
		const path = el.ownerDocument.createElementNS(SVG_NS, 'path');
		if (typeof stroke === 'string') {
			path.setAttribute('d', stroke);
		} else {
			path.setAttribute('d', stroke.d);
			if (stroke.opacity !== undefined) {
				path.setAttribute('opacity', String(stroke.opacity));
			}
			if (stroke.dash !== undefined) {
				path.setAttribute('stroke-dasharray', String(stroke.dash));
				path.setAttribute('stroke-dashoffset', '0');
			}
		}
		svg.appendChild(path);
	}
	el.appendChild(svg);
	return el;
}

//#endregion

/** The loading skeleton, in its own 668 x 248 design space: three lanes of cards and the edges between them. */
const SKELETON_W = 668;
const SKELETON_H = 248;
const SKELETON_CARD_W = 180;
const SKELETON_CARD_H = 68;
const SKELETON_CARDS: readonly (readonly [number, number])[] = [
	[0, 45], [0, 135],
	[244, 0], [244, 90], [244, 180],
	[488, 45], [488, 135],
];
const SKELETON_EDGES: readonly (readonly [number, number])[] = [[0, 2], [0, 3], [1, 3], [1, 4], [2, 5], [3, 5], [3, 6], [4, 6]];

//#region What outlives a widget

type GenerationFailure = 'no-answer' | 'invalid' | 'error';
interface IGeneration {
	readonly graph?: IPrVizGraph;
	readonly failure?: GenerationFailure;
}

interface IViewState {
	x: number;
	y: number;
	k: number;
	selected?: string;
	/** The node whose neighbourhood is all that shows. */
	isolate?: string;
	readonly hidden: Set<string>;
	/** Whether the level was framed once: a level that was is restored as the reviewer left it. */
	fitted: boolean;
}

/** Every generated level, by {@link prVizCacheKey}: survives tab switches and the view being rebuilt. */
const graphs = new Map<string, IPrVizGraph>();
/** Generations running, by the same key: a second ask for a level joins the first. */
const inflight = new Map<string, Promise<IGeneration>>();
/** Pan, zoom, selection and hidden nodes of each level seen. */
const viewStates = new Map<string, IViewState>();
/** The level the reviewer was on, by the architecture's key. */
const lastPaths = new Map<string, readonly string[]>();

//#endregion

const MIN_ZOOM = 0.35;
const MAX_ZOOM = 2;
const FIT_PADDING = 32;
/** Fit never shrinks cards below this: the level pans instead. */
const FIT_MIN_ZOOM = 0.85;
/** Where a level too large for the view starts from the view's edge. */
const FIT_EDGE = 24;
const TRANSITION_MS = 260;
const GLIDE_MS = 240;
/** After a level change, zooming does not change level again for this long. */
const SEMANTIC_ZOOM_COOLDOWN_MS = 700;
const ROW_HEIGHT = 26;
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Below this width the details pane goes under the graph. */
const NARROW_WIDTH = 640;

interface IEdgeView {
	readonly edge: IPrVizEdge;
	readonly path: SVGPathElement;
	readonly label?: HTMLElement;
}

interface ILevelView {
	readonly key: string;
	readonly path: readonly string[];
	readonly graph: IPrVizGraph;
	readonly layout: IPrVizLayout;
	readonly rects: ReadonlyMap<string, IPrVizRect>;
	readonly byId: ReadonlyMap<string, IPrVizNode>;
	readonly stage: HTMLElement;
	readonly world: HTMLElement;
	readonly nodes: ReadonlyMap<string, HTMLElement>;
	readonly edges: readonly IEdgeView[];
	readonly neighbours: ReadonlyMap<string, ReadonlySet<string>>;
	readonly state: IViewState;
	readonly marker: string;
	readonly litMarker: string;
	/** What the highlight lit, to unlight only that. */
	lit: Element[];
	highlighted?: string;
	readonly glide: MutableDisposable<IDisposable>;
}

interface IVizRow {
	readonly id: string;
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly description?: string;
	readonly mono?: boolean;
	readonly change?: PrVizChange;
	readonly aria: string;
	readonly run: () => void;
}

interface IVizRowTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly description: HTMLElement;
}

class VizRowRenderer implements IListRenderer<IVizRow, IVizRowTemplate> {
	static readonly TEMPLATE_ID = 'voltPrVizRow';
	readonly templateId = VizRowRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IVizRowTemplate {
		const row = append(container, $('.volt-pr-viz-row'));
		return {
			row,
			icon: append(row, $('span.volt-pr-viz-row-icon')),
			label: append(row, $('span.volt-pr-viz-row-label')),
			description: append(row, $('span.volt-pr-viz-row-description')),
		};
	}

	renderElement(item: IVizRow, _index: number, template: IVizRowTemplate): void {
		template.icon.replaceChildren(renderIcon(item.icon));
		template.icon.className = `volt-pr-viz-row-icon${item.change ? ` ${item.change}` : ''}`;
		template.label.textContent = item.label;
		template.label.classList.toggle('mono', !!item.mono);
		template.description.textContent = item.description ?? '';
	}

	disposeTemplate(): void { }
}

class RowDelegate implements IListVirtualDelegate<IVizRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return VizRowRenderer.TEMPLATE_ID;
	}
}

function kindIcon(kind: PrVizNodeKind): ThemeIcon {
	switch (kind) {
		case 'module': return Codicon.symbolNamespace;
		case 'service': return Codicon.server;
		case 'integration': return Codicon.plug;
		case 'ui': return Codicon.browser;
		case 'data': return Codicon.database;
		case 'config': return Codicon.gear;
		case 'test': return Codicon.beaker;
		case 'file': return Codicon.file;
		case 'class': return Codicon.symbolClass;
		case 'interface': return Codicon.symbolInterface;
		case 'type': return Codicon.symbolStructure;
		case 'function':
		case 'method': return Codicon.symbolMethod;
		case 'field': return Codicon.symbolField;
		case 'call': return Codicon.callOutgoing;
		case 'condition': return Codicon.gitCompare;
		case 'data-flow': return Codicon.arrowSwap;
		case 'external': return Codicon.linkExternal;
		default: return Codicon.circleOutline;
	}
}

function kindLabel(kind: PrVizNodeKind): string {
	switch (kind) {
		case 'module': return localize('voltPr.viz.kind.module', "Module");
		case 'service': return localize('voltPr.viz.kind.service', "Service");
		case 'integration': return localize('voltPr.viz.kind.integration', "Integration");
		case 'ui': return localize('voltPr.viz.kind.ui', "Interface");
		case 'data': return localize('voltPr.viz.kind.data', "Data");
		case 'config': return localize('voltPr.viz.kind.config', "Configuration");
		case 'test': return localize('voltPr.viz.kind.test', "Tests");
		case 'file': return localize('voltPr.viz.kind.file', "File");
		case 'class': return localize('voltPr.viz.kind.class', "Class");
		case 'interface': return localize('voltPr.viz.kind.interface', "Interface type");
		case 'type': return localize('voltPr.viz.kind.type', "Type");
		case 'function': return localize('voltPr.viz.kind.function', "Function");
		case 'method': return localize('voltPr.viz.kind.method', "Method");
		case 'field': return localize('voltPr.viz.kind.field', "Field");
		case 'call': return localize('voltPr.viz.kind.call', "Call");
		case 'condition': return localize('voltPr.viz.kind.condition', "Condition");
		case 'data-flow': return localize('voltPr.viz.kind.dataFlow', "Data flow");
		case 'external': return localize('voltPr.viz.kind.external', "External");
		default: return localize('voltPr.viz.kind.other', "Element");
	}
}

function changeLabel(change: PrVizChange): string {
	switch (change) {
		case 'added': return localize('voltPr.viz.change.added', "Added");
		case 'modified': return localize('voltPr.viz.change.modified', "Modified");
		case 'removed': return localize('voltPr.viz.change.removed', "Removed");
		default: return localize('voltPr.viz.change.unchanged', "Unchanged");
	}
}

function levelLabel(level: PrVizLevel): string {
	switch (level) {
		case 1: return localize('voltPr.viz.level.architecture', "Architecture");
		case 2: return localize('voltPr.viz.level.component', "Component");
		case 3: return localize('voltPr.viz.level.implementation', "Implementation");
		default: return localize('voltPr.viz.level.detail', "Deep detail");
	}
}

function isCode(kind: PrVizNodeKind): boolean {
	return kind === 'file' || kind === 'class' || kind === 'interface' || kind === 'type' || kind === 'function' || kind === 'method' || kind === 'field' || kind === 'call';
}

function statsText(additions: number, deletions: number): string {
	return `+${additions} \u2212${deletions}`;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((segment, index) => segment === b[index]);
}

let instances = 0;

export class AgentPullRequestVisualizer extends Disposable {

	readonly element: HTMLElement;
	/** An empty slot at the start of the toolbar: the host mounts the model dropdown in it. */
	readonly controls: HTMLElement;

	private readonly instance = ++instances;
	private ids = 0;
	private disposed = false;

	private readonly crumbs: HTMLElement;
	private readonly backButton: HTMLButtonElement;
	private readonly stateMark: HTMLElement;
	private readonly tools: HTMLElement;
	private readonly filterInput: HTMLInputElement;
	private readonly changedButton: HTMLButtonElement;
	private readonly isolateButton: HTMLButtonElement;
	private readonly hideButton: HTMLButtonElement;
	private readonly hiddenChip: HTMLButtonElement;
	private readonly previousButton: HTMLButtonElement;
	private readonly nextButton: HTMLButtonElement;
	private readonly stepCount: HTMLElement;
	private readonly zoomLevel: HTMLElement;
	private readonly canvas: HTMLElement;
	private readonly overlay: HTMLElement;
	private readonly notice: HTMLElement;
	private readonly details: HTMLElement;

	private readonly overlayStore = this._register(new DisposableStore());
	private readonly noticeStore = this._register(new DisposableStore());
	private readonly detailsStore = this._register(new DisposableStore());
	private readonly crumbStore = this._register(new DisposableStore());
	private readonly dragStore = this._register(new DisposableStore());
	private readonly transition = this._register(new MutableDisposable());
	private readonly frame = this._register(new MutableDisposable());

	private source: IPrVisualizerSource | undefined;
	/** The source key the shown graph is cached under: an earlier head's while it is outdated. */
	private graphSource = '';
	private modelRef = '';
	private outdated = false;
	private path: readonly string[] = [];
	private readonly views = new Map<string, ILevelView>();
	private active: ILevelView | undefined;
	/** Levels this widget asked for and is waiting on. */
	private readonly waiting = new Set<string>();
	/** The level to go into once it is generated: the last one the reviewer asked to explore. */
	private pendingEnter: string | undefined;
	/** The level generated last: marked "generated" rather than "cached" while it shows. */
	private freshKey: string | undefined;

	private changedOnly = false;
	private filterText = '';
	private dragMoved = false;
	private semanticLockUntil = 0;

	constructor(
		private readonly delegate: IPrVisualizerDelegate,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.element = $('.volt-pr-viz');
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'application');
		this.element.setAttribute('aria-label', localize('voltPr.viz.aria', "Pull request visualizer"));

		// First row: the host's model picker, where the reviewer is, and how fresh the level is.
		const bar = append(this.element, $('.volt-pr-viz-toolbar'));
		this.controls = append(bar, $('.volt-pr-viz-controls'));
		this.backButton = this.iconButton(bar, Codicon.arrowLeft, localize('voltPr.viz.back', "Back to the level above"), () => this.goUp());
		this.crumbs = append(bar, $('nav.volt-pr-viz-crumbs'));
		this.crumbs.setAttribute('aria-label', localize('voltPr.viz.crumbsAria', "Levels"));
		this.stateMark = append(bar, $('.volt-pr-viz-state'));
		this.stateMark.setAttribute('role', 'status');

		// Second row: what shows, the guided review, and the zoom.
		this.tools = append(this.element, $('.volt-pr-viz-toolbar.volt-pr-viz-tools'));
		const filter = append(this.tools, $('label.volt-pr-viz-filter'));
		filter.appendChild(renderIcon(Codicon.search));
		this.filterInput = append(filter, $('input')) as HTMLInputElement;
		this.filterInput.type = 'text';
		this.filterInput.spellcheck = false;
		this.filterInput.placeholder = localize('voltPr.viz.filter', "Filter nodes");
		this.filterInput.setAttribute('aria-label', localize('voltPr.viz.filterAria', "Filter nodes by name"));
		this._register(addDisposableListener(this.filterInput, 'input', () => {
			this.filterText = this.filterInput.value.trim().toLowerCase();
			this.applyVisibility(true);
		}));
		this.changedButton = this.iconButton(this.tools, Codicon.diff, localize('voltPr.viz.changedOnlyTip', "Hide what the pull request does not change"), () => {
			this.changedOnly = !this.changedOnly;
			this.applyVisibility(true);
		}, localize('voltPr.viz.changedOnly', "Changed only"));
		this.isolateButton = this.iconButton(this.tools, Codicon.target, localize('voltPr.viz.isolateTip', "Show only the selected node and what it connects to"), () => this.toggleIsolate(), localize('voltPr.viz.isolate', "Isolate"));
		this.hideButton = this.iconButton(this.tools, Codicon.eyeClosed, localize('voltPr.viz.hideTip', "Hide the selected node"), () => this.hideSelected(), localize('voltPr.viz.hide', "Hide"));
		this.hiddenChip = append(this.tools, $('button.volt-pr-viz-chip')) as HTMLButtonElement;
		this.hiddenChip.type = 'button';
		this._register(addDisposableListener(this.hiddenChip, 'click', () => this.showAll()));
		append(this.tools, $('.volt-pr-viz-spacer'));
		const guide = append(this.tools, $('.volt-pr-viz-guide'));
		this.previousButton = this.iconButton(guide, Codicon.chevronLeft, localize('voltPr.viz.previous', "Previous step of the review"), () => this.step(-1));
		this.stepCount = append(guide, $('span.volt-pr-viz-step'));
		this.nextButton = this.iconButton(guide, Codicon.chevronRight, localize('voltPr.viz.next', "Next step of the review"), () => this.step(1));
		const zoom = append(this.tools, $('.volt-pr-viz-zoom'));
		this.iconButton(zoom, ICON_ZOOM_OUT, localize('voltPr.viz.zoomOut', "Zoom out"), () => this.zoomBy(1 / 1.25));
		this.zoomLevel = append(zoom, $('span.volt-pr-viz-zoom-level'));
		this.zoomLevel.setAttribute('aria-live', 'off');
		this.zoomLevel.textContent = '100%';
		this.iconButton(zoom, ICON_ZOOM_IN, localize('voltPr.viz.zoomIn', "Zoom in"), () => this.zoomBy(1.25));
		this.iconButton(zoom, ICON_FIT, localize('voltPr.viz.fit', "Fit the level in view"), () => this.fit(true));

		const body = append(this.element, $('.volt-pr-viz-body'));
		this.canvas = append(body, $('.volt-pr-viz-canvas'));
		this.overlay = append(this.canvas, $('.volt-pr-viz-overlay'));
		this.notice = append(this.canvas, $('.volt-pr-viz-notice'));
		this.notice.setAttribute('role', 'alert');
		this.details = append(body, $('.volt-pr-viz-details'));

		this.registerCanvas();
		this._register(addDisposableListener(this.element, 'keydown', e => this.onKeyDown(e)));
		this._register(toDisposable(() => {
			this.disposed = true;
			for (const view of this.views.values()) {
				view.glide.dispose();
			}
			this.views.clear();
		}));
		this.show();
	}

	//#region Host API

	setSource(source: IPrVisualizerSource | undefined): void {
		const sameKey = source?.key === this.source?.key;
		// The same pull request may come back with more (summaries, diffs): later prompts use them.
		this.source = source;
		if (!sameKey) {
			this.show();
		}
	}

	modelChanged(): void {
		this.show();
	}

	/**
	 * The host's review skill changed. Each skill keeps its own graphs: the levels generated under
	 * the new skill show when cached, else the empty state names the new skill and generates on ask.
	 */
	skillChanged(): void {
		this.show();
	}

	layout(width: number, height: number): void {
		this.element.style.width = `${width}px`;
		this.element.style.height = `${height}px`;
		this.element.classList.toggle('narrow', width < NARROW_WIDTH);
		if (this.active && !this.active.state.fitted) {
			this.fit(false);
		}
	}

	//#endregion

	//#region What shows

	/** The skill the host picked, when any. */
	private skillName(): string | undefined {
		return this.delegate.skillName?.()?.trim() || undefined;
	}

	/** The model part of the cache keys: the model and the review skill. */
	private modelKey(): string {
		const model = this.delegate.model();
		return model ? prVizModelKey(model.ref, this.skillName()) : '';
	}

	/** "Opus 5.5 \u00B7 review-skill": what generates, for the loading caption. */
	private generatorLabel(): string | undefined {
		const model = this.delegate.model();
		if (!model) {
			return undefined;
		}
		const skill = this.skillName();
		return skill ? `${model.label} \u00B7 ${skill}` : model.label;
	}

	private key(path: readonly string[]): string {
		return prVizCacheKey(this.graphSource, this.modelRef, path);
	}

	/** Decides what the widget shows for the source and model it has now. */
	private show(): void {
		this.clearViews();
		this.pendingEnter = undefined;
		this.freshKey = undefined;
		this.outdated = false;
		this.setNotice(undefined);
		const source = this.source;
		const model = this.delegate.model();
		this.modelRef = this.modelKey();
		this.graphSource = source?.key ?? '';
		if (!source) {
			this.showOverlay('none');
			return;
		}
		const root = this.key([]);
		if (graphs.has(root)) {
			this.enterCached();
			return;
		}
		if (inflight.has(root)) {
			this.generateRoot();
			return;
		}
		const stale = model ? prVizFindStaleSource(graphs.keys(), source.key, this.modelRef) : undefined;
		if (stale) {
			this.graphSource = stale;
			this.outdated = true;
			this.enterCached();
			return;
		}
		this.showOverlay('empty');
	}

	/** Goes to the level the reviewer was on last (as deep as it is still cached). */
	private enterCached(): void {
		const wanted = lastPaths.get(this.key([])) ?? [];
		let path: readonly string[] = [];
		for (let depth = 1; depth <= wanted.length; depth++) {
			const candidate = wanted.slice(0, depth);
			if (!graphs.has(this.key(candidate))) {
				break;
			}
			path = candidate;
		}
		this.showOverlay(undefined);
		this.navigate(path, 'none');
	}

	private clearViews(): void {
		this.transition.clear();
		for (const view of this.views.values()) {
			view.glide.dispose();
			view.stage.remove();
		}
		this.views.clear();
		this.active = undefined;
		this.path = [];
	}

	/** The overlay over the canvas: nothing generated yet, the architecture being generated, or it failed. */
	private showOverlay(kind: 'none' | 'empty' | 'loading' | 'failed' | undefined, failure?: GenerationFailure): void {
		this.overlayStore.clear();
		this.overlay.replaceChildren();
		this.overlay.className = `volt-pr-viz-overlay${kind ? ` ${kind}` : ''}`;
		this.element.classList.toggle('no-graph', !!kind);
		if (!kind) {
			return;
		}
		this.renderCrumbs();
		this.updateToolbar();
		this.details.replaceChildren();
		this.detailsStore.clear();
		const model = this.delegate.model();
		if (kind === 'loading') {
			this.renderSkeleton();
			const caption = append(this.overlay, $('.volt-pr-viz-overlay-caption'));
			caption.setAttribute('role', 'status');
			caption.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
			const generator = this.generatorLabel();
			append(caption, $('span')).textContent = generator
				? localize('voltPr.viz.loadingWith', "Mapping the architecture with {0}", generator)
				: localize('voltPr.viz.loading', "Mapping the architecture");
			return;
		}
		const card = append(this.overlay, $('.volt-pr-viz-empty'));
		const mark = append(card, $('.volt-pr-viz-empty-icon'));
		mark.appendChild(vizIcon(kind === 'failed' ? Codicon.warning : ICON_MAP));
		const title = append(card, $('.volt-pr-viz-empty-title'));
		const text = append(card, $('.volt-pr-viz-empty-text'));
		if (kind === 'none') {
			title.textContent = localize('voltPr.viz.noSource', "No pull request to visualize");
			text.textContent = localize('voltPr.viz.noSourceText', "Open a pull request with changed files to map it.");
			return;
		}
		if (kind === 'failed') {
			title.textContent = localize('voltPr.viz.failedTitle', "The architecture could not be generated");
			text.textContent = this.failureText(failure);
		} else {
			title.textContent = localize('voltPr.viz.emptyTitle', "Visualize this pull request");
			text.textContent = localize('voltPr.viz.emptyText', "See the change as an architecture map, then go into any component, file or function. Each level is generated when you open it.");
			// The three levels a reviewer goes through.
			const steps = append(card, $('.volt-pr-viz-empty-steps'));
			steps.setAttribute('aria-hidden', 'true');
			[
				localize('voltPr.viz.stepArchitecture', "Architecture"),
				localize('voltPr.viz.stepComponents', "Components"),
				localize('voltPr.viz.stepCode', "Code"),
			].forEach((label, index) => {
				if (index) {
					append(steps, $('span.volt-pr-viz-empty-step-line'));
				}
				const step = append(steps, $('span.volt-pr-viz-empty-step'));
				append(step, $('span.volt-pr-viz-empty-step-dot'));
				append(step, $('span')).textContent = label;
			});
		}
		// The model and skill pickers are in the toolbar; only a missing model is said here.
		if (!model) {
			append(card, $('.volt-pr-viz-empty-model')).textContent = localize('voltPr.viz.noModel', "No model is available. Pick one in the toolbar.");
		}
		const button = this.overlayStore.add(createVoltButton(card, 'primary', { ariaLabel: kind === 'failed' ? localize('voltPr.viz.retryAria', "Try generating the map again") : localize('voltPr.viz.generateAria', "Generate the architecture map") }));
		button.element.classList.add('volt-pr-viz-generate');
		button.label = kind === 'failed' ? localize('voltPr.viz.tryAgain', "Try Again") : localize('voltPr.viz.generateMap', "Generate Map");
		button.element.prepend(vizIcon(kind === 'failed' ? ICON_RETRY : ICON_START));
		button.enabled = !!model;
		this.overlayStore.add(button.onDidClick(() => this.generateRoot()));
	}

	/**
	 * The loading skeleton: three lanes of cards joined by dashed edges whose dashes flow towards
	 * the next lane. All HTML (edges are rotated boxes), animated by transform and opacity only.
	 */
	private renderSkeleton(): void {
		const skeleton = append(this.overlay, $('.volt-pr-viz-skeleton'));
		skeleton.setAttribute('aria-hidden', 'true');
		const pct = (value: number, of: number) => `${(value / of) * 100}%`;
		SKELETON_EDGES.forEach(([from, to], index) => {
			const [x1, y1] = SKELETON_CARDS[from];
			const [x2, y2] = SKELETON_CARDS[to];
			const ax = x1 + SKELETON_CARD_W;
			const ay = y1 + SKELETON_CARD_H / 2;
			const dx = x2 - ax;
			const dy = y2 + SKELETON_CARD_H / 2 - ay;
			const edge = append(skeleton, $('.volt-pr-viz-skeleton-edge'));
			edge.style.left = pct(ax, SKELETON_W);
			edge.style.top = pct(ay, SKELETON_H);
			edge.style.width = pct(Math.hypot(dx, dy), SKELETON_W);
			edge.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
			edge.style.animationDelay = `${120 + index * 70}ms`;
			append(edge, $('.volt-pr-viz-skeleton-dash'));
		});
		SKELETON_CARDS.forEach(([x, y], index) => {
			const card = append(skeleton, $('.volt-pr-viz-skeleton-card'));
			card.style.left = pct(x, SKELETON_W);
			card.style.top = pct(y, SKELETON_H);
			card.style.width = pct(SKELETON_CARD_W, SKELETON_W);
			card.style.height = pct(SKELETON_CARD_H, SKELETON_H);
			// Lane by lane: the shimmer and the entrance travel the way the edges flow.
			const lane = x / 244;
			card.style.animationDelay = `${index * 60}ms`;
			card.style.setProperty('--volt-pr-viz-shimmer-delay', `${lane * 220 + (index % 2) * 90}ms`);
			const head = append(card, $('.volt-pr-viz-skeleton-head'));
			append(head, $('.volt-pr-viz-skeleton-chip'));
			append(head, $('.volt-pr-viz-skeleton-line.short'));
			append(card, $('.volt-pr-viz-skeleton-line'));
		});
	}

	private failureText(failure: GenerationFailure | undefined): string {
		switch (failure) {
			case 'no-answer': return localize('voltPr.viz.failNoAnswer', "The model did not answer. Check that it is available, or pick another one.");
			case 'invalid': return localize('voltPr.viz.failInvalid', "The model's answer was not a graph. Try again, or pick another model.");
			default: return localize('voltPr.viz.failError', "The request failed. Try again.");
		}
	}

	private setNotice(message: string | undefined, retry?: () => void): void {
		this.noticeStore.clear();
		this.notice.replaceChildren();
		this.notice.classList.toggle('visible', !!message);
		if (!message) {
			return;
		}
		this.notice.appendChild(renderIcon(Codicon.warning));
		append(this.notice, $('span.volt-pr-viz-notice-text')).textContent = message;
		if (retry) {
			const again = append(this.notice, $('button.volt-pr-button.secondary')) as HTMLButtonElement;
			again.type = 'button';
			again.textContent = localize('voltPr.viz.retry', "Retry");
			this.noticeStore.add(addDisposableListener(again, 'click', () => {
				this.setNotice(undefined);
				retry();
			}));
		}
		const close = this.iconButton(this.notice, Codicon.close, localize('voltPr.viz.dismiss', "Dismiss"), () => this.setNotice(undefined), undefined, this.noticeStore);
		close.classList.add('subtle');
	}

	//#endregion

	//#region Generation

	/** The explored nodes from the architecture down to the level of `path`. */
	private chain(path: readonly string[]): IPrVizNode[] | undefined {
		const chain: IPrVizNode[] = [];
		for (let depth = 0; depth < path.length; depth++) {
			const node = graphs.get(this.key(path.slice(0, depth)))?.nodes.find(candidate => candidate.id === path[depth]);
			if (!node) {
				return undefined;
			}
			chain.push(node);
		}
		return chain;
	}

	/** One generation per level at a time, whoever asks: a second ask joins the first. */
	private request(path: readonly string[]): Promise<IGeneration> {
		const key = this.key(path);
		const running = inflight.get(key);
		if (running) {
			return running;
		}
		const source = this.source;
		const chain = this.chain(path);
		if (!source || !chain) {
			return Promise.resolve({ failure: 'error' });
		}
		const explanation = graphs.get(this.key([]))?.explanation;
		const paths = source.files.map(file => file.path);
		const level = prVizLevelOf(path.length);
		const delegate = this.delegate;
		const withSkill = !!this.skillName();
		const promise = (async (): Promise<IGeneration> => {
			try {
				const skill = withSkill ? await delegate.skillInstructions?.().catch(() => undefined) : undefined;
				const prompt = buildPrVizPrompt(source, chain, explanation, skill);
				const raw = await delegate.generate(prompt, PR_VIZ_SYSTEM_PROMPT);
				if (!raw) {
					return { failure: 'no-answer' };
				}
				const graph = parsePrVizGraph(raw, level, paths);
				if (!graph) {
					return { failure: 'invalid' };
				}
				graphs.set(key, graph);
				return { graph };
			} catch {
				return { failure: 'error' };
			} finally {
				inflight.delete(key);
			}
		})();
		inflight.set(key, promise);
		return promise;
	}

	private generateRoot(): void {
		if (!this.source) {
			return;
		}
		// A refresh of an outdated graph generates for the head the pull request has now.
		this.clearViews();
		this.outdated = false;
		this.graphSource = this.source.key;
		this.modelRef = this.modelKey();
		const key = this.key([]);
		this.showOverlay('loading');
		this.request([]).then(result => {
			if (this.disposed || this.key([]) !== key || this.active) {
				return;
			}
			if (!result.graph) {
				this.showOverlay('failed', result.failure);
				return;
			}
			this.freshKey = key;
			this.showOverlay(undefined);
			this.navigate([], 'none');
		});
	}

	/** Goes into `node` of the level on screen: from the cache, else once the model wrote it. */
	private explore(id: string): void {
		const view = this.active;
		const node = view?.byId.get(id);
		if (!view || !node || !node.expandable) {
			return;
		}
		const path = [...view.path, id];
		const key = this.key(path);
		if (graphs.has(key)) {
			this.navigate(path, 'in');
			return;
		}
		this.pendingEnter = key;
		if (this.waiting.has(key)) {
			return;
		}
		this.waiting.add(key);
		this.setNotice(undefined);
		view.nodes.get(id)?.classList.add('loading');
		this.renderDetails();
		this.request(path).then(result => {
			this.waiting.delete(key);
			if (this.disposed || this.views.get(view.key) !== view) {
				return;
			}
			view.nodes.get(id)?.classList.remove('loading');
			if (result.graph) {
				view.nodes.get(id)?.classList.add('explored');
				if (this.pendingEnter === key && this.active === view) {
					this.freshKey = key;
					this.navigate(path, 'in');
					return;
				}
			} else if (this.active === view) {
				if (this.pendingEnter === key) {
					this.pendingEnter = undefined;
				}
				this.setNotice(localize('voltPr.viz.levelFailed', "Could not generate \"{0}\". {1}", node.label, this.failureText(result.failure)), () => {
					if (this.active === view) {
						this.explore(id);
					}
				});
			}
			if (this.active === view) {
				this.renderDetails();
			}
		});
	}

	/** Drops the level of `path` and what is below it, then generates it again. Nothing else is asked again. */
	private regenerate(path: readonly string[]): void {
		const target = this.key(path);
		if (!path.length) {
			this.drop(target);
			this.generateRoot();
			return;
		}
		const parent = path.slice(0, -1);
		if (this.path.length >= path.length && samePath(this.path.slice(0, path.length), path)) {
			this.navigate(parent, 'out');
		}
		this.drop(target);
		if (this.active && samePath(this.active.path, parent)) {
			this.active.nodes.get(path[path.length - 1])?.classList.remove('explored');
			this.explore(path[path.length - 1]);
		}
	}

	private drop(ancestor: string): void {
		for (const key of [...graphs.keys()]) {
			if (prVizKeyIsWithin(key, ancestor)) {
				graphs.delete(key);
			}
		}
		for (const key of [...viewStates.keys()]) {
			if (prVizKeyIsWithin(key, ancestor)) {
				viewStates.delete(key);
			}
		}
		for (const [key, view] of [...this.views]) {
			if (prVizKeyIsWithin(key, ancestor)) {
				view.glide.dispose();
				view.stage.remove();
				this.views.delete(key);
				if (this.active === view) {
					this.active = undefined;
				}
			}
		}
	}

	//#endregion

	//#region Levels

	/** Shows the cached level of `path`; its nodes are built once and kept. */
	private navigate(path: readonly string[], direction: 'in' | 'out' | 'none'): void {
		const key = this.key(path);
		const graph = graphs.get(key);
		if (!graph) {
			return;
		}
		const previous = this.active;
		if (previous && previous.key !== key && this.freshKey === previous.key) {
			this.freshKey = undefined;
		}
		const view = this.views.get(key) ?? this.buildView(key, path, graph);
		this.pendingEnter = undefined;
		this.semanticLockUntil = Date.now() + SEMANTIC_ZOOM_COOLDOWN_MS;
		this.setNotice(undefined);
		this.path = path;
		lastPaths.set(this.key([]), path);

		// Where the levels meet on screen: the node gone into, or come out of.
		let origin: { x: number; y: number } | undefined;
		if (previous && direction === 'in') {
			origin = this.screenCentre(previous, path[path.length - 1]);
		}
		this.active = view;
		this.applyVisibility(false);
		if (!view.state.fitted) {
			this.fit(false);
		} else {
			this.applyTransform(view);
		}
		if (previous && direction === 'out') {
			origin = this.screenCentre(view, previous.path[previous.path.length - 1]);
			if (!view.state.selected && view.byId.has(previous.path[previous.path.length - 1])) {
				view.state.selected = previous.path[previous.path.length - 1];
			}
		}
		this.swapStages(previous, view, direction, origin);
		this.syncSelection(view);
		this.renderCrumbs();
		this.updateToolbar();
		this.renderDetails();
	}

	private goUp(): void {
		if (this.active && this.path.length) {
			this.navigate(this.path.slice(0, -1), 'out');
		}
	}

	private screenCentre(view: ILevelView, id: string): { x: number; y: number } | undefined {
		const rect = view.rects.get(id);
		return rect ? { x: view.state.x + (rect.x + rect.width / 2) * view.state.k, y: view.state.y + (rect.y + rect.height / 2) * view.state.k } : undefined;
	}

	private reducedMotion(): boolean {
		return !!this.element.closest('.monaco-workbench.monaco-reduce-motion');
	}

	/** The level change: going in, the node grows into its level; going out, the level shrinks back into its node. */
	private swapStages(previous: ILevelView | undefined, next: ILevelView, direction: 'in' | 'out' | 'none', origin: { x: number; y: number } | undefined): void {
		this.transition.clear();
		const settle = () => {
			for (const view of this.views.values()) {
				view.stage.classList.remove('animating', 'small', 'large');
				view.stage.style.display = view === this.active ? '' : 'none';
			}
		};
		if (!previous || previous === next || direction === 'none' || this.reducedMotion()) {
			settle();
			return;
		}
		settle();
		const at = origin ?? { x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 };
		previous.stage.style.display = '';
		for (const stage of [previous.stage, next.stage]) {
			stage.style.transformOrigin = `${Math.round(at.x)}px ${Math.round(at.y)}px`;
		}
		next.stage.classList.add(direction === 'in' ? 'small' : 'large');
		// The start of the transition has to be laid out before its end is set.
		void next.stage.offsetWidth;
		next.stage.classList.add('animating');
		next.stage.classList.remove('small', 'large');
		previous.stage.classList.add('animating', direction === 'in' ? 'large' : 'small');
		this.transition.value = disposableTimeout(settle, TRANSITION_MS);
	}

	private buildView(key: string, path: readonly string[], graph: IPrVizGraph): ILevelView {
		const layout = layoutPrVizGraph(graph.nodes.map(node => node.id), graph.edges);
		const rects = new Map(layout.nodes.map(rect => [rect.id, rect]));
		const byId = new Map(graph.nodes.map(node => [node.id, node]));
		const stage = $('.volt-pr-viz-stage');
		stage.style.display = 'none';
		const world = append(stage, $('.volt-pr-viz-world'));
		const marker = `volt-pr-viz-arrow-${this.instance}-${++this.ids}`;
		const litMarker = `${marker}-lit`;

		const doc = this.element.ownerDocument;
		const svg = doc.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('class', 'volt-pr-viz-edges');
		svg.setAttribute('width', String(Math.max(1, layout.width)));
		svg.setAttribute('height', String(Math.max(1, layout.height)));
		svg.setAttribute('aria-hidden', 'true');
		const defs = svg.appendChild(doc.createElementNS(SVG_NS, 'defs'));
		for (const [id, className] of [[marker, 'volt-pr-viz-arrow'], [litMarker, 'volt-pr-viz-arrow lit']]) {
			const element = defs.appendChild(doc.createElementNS(SVG_NS, 'marker'));
			element.setAttribute('id', id);
			element.setAttribute('viewBox', '0 0 8 8');
			element.setAttribute('markerWidth', '7');
			element.setAttribute('markerHeight', '7');
			element.setAttribute('refX', '7');
			element.setAttribute('refY', '4');
			element.setAttribute('orient', 'auto');
			const head = element.appendChild(doc.createElementNS(SVG_NS, 'path'));
			head.setAttribute('d', 'M 0 0.5 L 8 4 L 0 7.5 z');
			head.setAttribute('class', className);
		}
		world.appendChild(svg);

		const kinds = new Map(graph.edges.map(edge => [`${edge.from}>${edge.to}`, edge]));
		const edges: IEdgeView[] = [];
		const neighbours = new Map<string, Set<string>>(graph.nodes.map(node => [node.id, new Set<string>()]));
		for (const route of layout.edges) {
			const edge = kinds.get(`${route.from}>${route.to}`);
			if (!edge) {
				continue;
			}
			neighbours.get(edge.from)!.add(edge.to);
			neighbours.get(edge.to)!.add(edge.from);
			const pathElement = svg.appendChild(doc.createElementNS(SVG_NS, 'path'));
			pathElement.setAttribute('class', `volt-pr-viz-edge ${edge.kind}`);
			pathElement.setAttribute('d', prVizEdgePath(route.points));
			pathElement.setAttribute('marker-end', `url(#${marker})`);
			let label: HTMLElement | undefined;
			if (edge.label) {
				const middle = prVizEdgeMiddle(route.points);
				label = append(world, $('span.volt-pr-viz-edge-label'));
				label.textContent = edge.label;
				label.style.left = `${Math.round(middle.x)}px`;
				label.style.top = `${Math.round(middle.y)}px`;
			}
			edges.push({ edge, path: pathElement, label });
		}

		const source = this.source;
		const nodes = new Map<string, HTMLElement>();
		for (const node of graph.nodes) {
			const rect = rects.get(node.id)!;
			const card = append(world, $(`.volt-pr-viz-node.${node.change}`));
			card.id = `volt-pr-viz-node-${this.instance}-${++this.ids}`;
			card.dataset.node = node.id;
			card.style.left = `${rect.x}px`;
			card.style.top = `${rect.y}px`;
			card.style.width = `${rect.width}px`;
			card.style.height = `${rect.height}px`;
			card.setAttribute('role', 'button');
			card.setAttribute('aria-label', node.summary
				? localize('voltPr.viz.nodeAria', "{0}, {1}, {2}. {3}", node.label, kindLabel(node.kind), changeLabel(node.change), node.summary)
				: localize('voltPr.viz.nodeAriaShort', "{0}, {1}, {2}", node.label, kindLabel(node.kind), changeLabel(node.change)));
			const head = append(card, $('.volt-pr-viz-node-head'));
			append(head, $('span.volt-pr-viz-kind')).appendChild(renderIcon(kindIcon(node.kind)));
			const label = append(head, $('span.volt-pr-viz-label'));
			label.textContent = node.label;
			label.classList.toggle('mono', isCode(node.kind));
			if (node.expandable) {
				card.classList.add('expandable');
				const chevron = append(head, $('span.volt-pr-viz-chevron'));
				chevron.appendChild(renderIcon(Codicon.chevronRight));
				chevron.dataset.explore = node.id;
				if (graphs.has(prVizCacheKey(this.graphSource, this.modelRef, [...path, node.id]))) {
					card.classList.add('explored');
				}
			}
			append(card, $('.volt-pr-viz-node-summary')).textContent = node.summary;
			const foot = append(card, $('.volt-pr-viz-node-foot'));
			append(foot, $(`span.volt-pr-viz-badge.${node.change}`)).textContent = changeLabel(node.change);
			const stats = prVizNodeStats(node, graph.level, source?.files ?? []);
			if (stats && (stats.additions || stats.deletions)) {
				const stat = append(foot, $('span.volt-pr-viz-stat'));
				append(stat, $('span.add')).textContent = `+${stats.additions}`;
				append(stat, $('span.del')).textContent = `\u2212${stats.deletions}`;
			}
			if (node.files.length > 1) {
				append(foot, $('span.volt-pr-viz-node-files')).textContent = localize('voltPr.viz.fileCount', "{0} files", node.files.length);
			}
			nodes.set(node.id, card);
		}

		let state = viewStates.get(key);
		if (!state) {
			state = { x: 0, y: 0, k: 1, hidden: new Set(), fitted: false };
			viewStates.set(key, state);
		}
		if (state.selected && !byId.has(state.selected)) {
			state.selected = undefined;
		}
		const view: ILevelView = { key, path, graph, layout, rects, byId, stage, world, nodes, edges, neighbours, state, marker, litMarker, lit: [], glide: new MutableDisposable() };
		this.canvas.insertBefore(stage, this.overlay);
		this.views.set(key, view);
		return view;
	}

	//#endregion

	//#region Pan and zoom

	private registerCanvas(): void {
		const canvas = this.canvas;
		const nodeOf = (target: EventTarget | null) => (target as HTMLElement | null)?.closest?.<HTMLElement>('.volt-pr-viz-node')?.dataset.node;
		const inChrome = (target: EventTarget | null) => !!(target as HTMLElement | null)?.closest?.('.volt-pr-viz-overlay, .volt-pr-viz-notice');

		this._register(addDisposableListener(canvas, 'mousedown', e => {
			const view = this.active;
			if (!view || e.button !== 0 || inChrome(e.target)) {
				return;
			}
			this.element.focus({ preventScroll: true });
			e.preventDefault();
			this.dragMoved = false;
			const from = { x: e.clientX, y: e.clientY, viewX: view.state.x, viewY: view.state.y };
			const targetWindow = getWindow(canvas);
			this.dragStore.clear();
			this.dragStore.add(addDisposableListener(targetWindow, 'mousemove', move => {
				const dx = move.clientX - from.x;
				const dy = move.clientY - from.y;
				if (!this.dragMoved && Math.abs(dx) + Math.abs(dy) < 4) {
					return;
				}
				if (!this.dragMoved) {
					this.dragMoved = true;
					canvas.classList.add('panning');
					this.stopGlide(view);
				}
				view.state.x = from.viewX + dx;
				view.state.y = from.viewY + dy;
				this.scheduleTransform();
			}));
			this.dragStore.add(addDisposableListener(targetWindow, 'mouseup', () => {
				this.dragStore.clear();
				canvas.classList.remove('panning');
				// The click that ends a drag comes right after; one that ended elsewhere never comes.
				targetWindow.setTimeout(() => this.dragMoved = false, 0);
			}));
		}));

		this._register(addDisposableListener(canvas, 'click', e => {
			if (this.dragMoved) {
				this.dragMoved = false;
				return;
			}
			if (!this.active || inChrome(e.target)) {
				return;
			}
			const explore = (e.target as HTMLElement).closest<HTMLElement>('.volt-pr-viz-chevron')?.dataset.explore;
			if (explore) {
				this.select(explore);
				this.explore(explore);
				return;
			}
			this.select(nodeOf(e.target));
		}));

		this._register(addDisposableListener(canvas, 'dblclick', e => {
			const id = nodeOf(e.target);
			if (id && !inChrome(e.target)) {
				this.explore(id);
			}
		}));

		this._register(addDisposableListener(canvas, 'mouseover', e => {
			const view = this.active;
			if (!view || this.dragMoved) {
				return;
			}
			this.highlight(view, nodeOf(e.target) ?? view.state.selected);
		}));
		this._register(addDisposableListener(canvas, 'mouseleave', () => {
			if (this.active) {
				this.highlight(this.active, this.active.state.selected);
			}
		}));

		this._register(addDisposableListener(canvas, 'wheel', e => {
			const view = this.active;
			if (!view || inChrome(e.target)) {
				return;
			}
			e.preventDefault();
			this.stopGlide(view);
			if (!(e.ctrlKey || e.metaKey)) {
				view.state.x -= e.deltaX;
				view.state.y -= e.deltaY;
				this.scheduleTransform();
				return;
			}
			// A pinch arrives as small ctrl+wheel deltas, a mouse wheel as large ones.
			const delta = Math.max(-30, Math.min(30, e.deltaY));
			const wanted = view.state.k * Math.exp(-delta * 0.01);
			if (Date.now() > this.semanticLockUntil) {
				// Semantic zoom: past the closest zoom over a node goes into it, past the farthest goes out.
				const over = nodeOf(e.target);
				if (wanted > MAX_ZOOM * 1.02 && over && view.byId.get(over)?.expandable) {
					this.semanticLockUntil = Date.now() + SEMANTIC_ZOOM_COOLDOWN_MS;
					this.select(over);
					this.explore(over);
					return;
				}
				if (wanted < MIN_ZOOM * 0.98 && view.path.length) {
					this.goUp();
					return;
				}
			}
			const bounds = canvas.getBoundingClientRect();
			this.zoomTo(view, wanted, e.clientX - bounds.left, e.clientY - bounds.top);
		}, { passive: false }));
	}

	private zoomTo(view: ILevelView, wanted: number, px: number, py: number): void {
		const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, wanted));
		const state = view.state;
		if (k === state.k) {
			return;
		}
		const worldX = (px - state.x) / state.k;
		const worldY = (py - state.y) / state.k;
		state.k = k;
		state.x = px - worldX * k;
		state.y = py - worldY * k;
		this.scheduleTransform();
	}

	private zoomBy(factor: number): void {
		const view = this.active;
		if (view) {
			this.glide(view);
			this.zoomTo(view, view.state.k * factor, this.canvas.clientWidth / 2, this.canvas.clientHeight / 2);
		}
	}

	/** Frames what shows of the level. */
	private fit(animated: boolean): void {
		const view = this.active;
		const width = this.canvas.clientWidth;
		const height = this.canvas.clientHeight;
		if (!view || !width || !height) {
			return;
		}
		let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
		for (const [id, rect] of view.rects) {
			if (view.nodes.get(id)?.classList.contains('hidden')) {
				continue;
			}
			left = Math.min(left, rect.x);
			top = Math.min(top, rect.y);
			right = Math.max(right, rect.x + rect.width);
			bottom = Math.max(bottom, rect.y + rect.height);
		}
		if (left === Infinity) {
			left = 0; top = 0; right = Math.max(1, view.layout.width); bottom = Math.max(1, view.layout.height);
		}
		// Cards stay readable: a level wider than the view starts at its first layer and pans, it is not shrunk to fit.
		const k = Math.max(MIN_ZOOM, FIT_MIN_ZOOM, Math.min(1, (width - FIT_PADDING * 2) / (right - left), (height - FIT_PADDING * 2) / (bottom - top)));
		view.state.k = k;
		// What does not fit starts on the first node of the review order (the change itself), kept inside the level's edges.
		const first = [...view.byId.values()].filter(node => !view.nodes.get(node.id)?.classList.contains('hidden')).sort((a, b) => a.order - b.order)[0];
		const lead = first ? view.rects.get(first.id) : undefined;
		const place = (size: number, low: number, high: number, mid: number | undefined) => {
			if ((high - low) * k <= size - FIT_EDGE * 2) {
				return (size - (high - low) * k) / 2 - low * k;
			}
			const centred = size / 2 - (mid ?? low) * k;
			return Math.max(size - FIT_EDGE - high * k, Math.min(FIT_EDGE - low * k, centred));
		};
		view.state.x = place(width, left, right, lead ? lead.x + lead.width / 2 : undefined);
		view.state.y = place(height, top, bottom, lead ? lead.y + lead.height / 2 : undefined);
		view.state.fitted = true;
		if (animated) {
			this.glide(view);
		}
		this.applyTransform(view);
	}

	private centre(view: ILevelView, id: string): void {
		const rect = view.rects.get(id);
		const width = this.canvas.clientWidth;
		const height = this.canvas.clientHeight;
		if (!rect || !width || !height) {
			return;
		}
		const k = Math.max(view.state.k, 0.7);
		view.state.k = k;
		view.state.x = width / 2 - (rect.x + rect.width / 2) * k;
		view.state.y = height / 2 - (rect.y + rect.height / 2) * k;
		this.glide(view);
		this.applyTransform(view);
	}

	/** The next transform change eases instead of jumping. */
	private glide(view: ILevelView): void {
		if (this.reducedMotion()) {
			return;
		}
		view.world.classList.add('gliding');
		view.glide.value = disposableTimeout(() => view.world.classList.remove('gliding'), GLIDE_MS);
	}

	private stopGlide(view: ILevelView): void {
		view.glide.clear();
		view.world.classList.remove('gliding');
	}

	/** Pan and zoom only move the one wrapper, once a frame. */
	private scheduleTransform(): void {
		if (this.frame.value) {
			return;
		}
		this.frame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
			this.frame.clear();
			if (this.active) {
				this.applyTransform(this.active);
			}
		});
	}

	private applyTransform(view: ILevelView): void {
		const { x, y, k } = view.state;
		view.world.style.transform = `translate(${Math.round(x * 10) / 10}px, ${Math.round(y * 10) / 10}px) scale(${Math.round(k * 1000) / 1000})`;
		// Far out, cards keep their name and drop the rest.
		view.world.classList.toggle('far', k < 0.55);
		if (view === this.active) {
			this.zoomLevel.textContent = `${Math.round(k * 100)}%`;
		}
	}

	//#endregion

	//#region Selection, highlight, what shows

	private select(id: string | undefined, centre = false): void {
		const view = this.active;
		if (!view || (id && !view.byId.has(id))) {
			return;
		}
		if (view.state.selected !== id) {
			view.state.selected = id;
			this.syncSelection(view);
			this.updateToolbar();
			this.renderDetails();
		}
		if (id && centre) {
			this.centre(view, id);
		}
	}

	private syncSelection(view: ILevelView): void {
		const selected = view.state.selected;
		for (const [id, card] of view.nodes) {
			card.classList.toggle('selected', id === selected);
		}
		const card = selected ? view.nodes.get(selected) : undefined;
		if (card) {
			this.element.setAttribute('aria-activedescendant', card.id);
		} else {
			this.element.removeAttribute('aria-activedescendant');
		}
		this.highlight(view, selected);
	}

	/** Lights `id`, its edges and its neighbours and dims the rest; only what changes is touched. */
	private highlight(view: ILevelView, id: string | undefined): void {
		if (view.highlighted === id) {
			return;
		}
		view.highlighted = id;
		for (const element of view.lit) {
			element.classList.remove('lit');
			if (element.namespaceURI === SVG_NS) {
				element.setAttribute('marker-end', `url(#${view.marker})`);
			}
		}
		view.lit = [];
		view.world.classList.toggle('dimmed', !!id);
		if (!id) {
			return;
		}
		const light = (element: Element | undefined) => {
			if (element) {
				element.classList.add('lit');
				view.lit.push(element);
			}
		};
		light(view.nodes.get(id));
		for (const neighbour of view.neighbours.get(id) ?? []) {
			light(view.nodes.get(neighbour));
		}
		for (const edge of view.edges) {
			if (edge.edge.from === id || edge.edge.to === id) {
				light(edge.path);
				edge.path.setAttribute('marker-end', `url(#${view.litMarker})`);
				light(edge.label);
			}
		}
	}

	private isVisible(view: ILevelView, node: IPrVizNode): boolean {
		const state = view.state;
		if (state.hidden.has(node.id)) {
			return false;
		}
		if (state.isolate) {
			return node.id === state.isolate || !!view.neighbours.get(state.isolate)?.has(node.id);
		}
		if (this.changedOnly && node.change === 'unchanged') {
			return false;
		}
		return !this.filterText || node.label.toLowerCase().includes(this.filterText);
	}

	private visibleNodes(view: ILevelView): IPrVizNode[] {
		return view.graph.nodes.filter(node => !view.nodes.get(node.id)?.classList.contains('hidden'));
	}

	/** Applies the toggles, the filter and the hidden nodes to the level on screen: classes only, nothing is rebuilt. */
	private applyVisibility(refit: boolean): void {
		const view = this.active;
		if (!view) {
			this.updateToolbar();
			return;
		}
		if (view.state.isolate && (!view.byId.has(view.state.isolate) || view.state.hidden.has(view.state.isolate))) {
			view.state.isolate = undefined;
		}
		const shown = new Set<string>();
		for (const node of view.graph.nodes) {
			const visible = this.isVisible(view, node);
			view.nodes.get(node.id)!.classList.toggle('hidden', !visible);
			if (visible) {
				shown.add(node.id);
			}
		}
		for (const edge of view.edges) {
			const visible = shown.has(edge.edge.from) && shown.has(edge.edge.to);
			edge.path.classList.toggle('hidden', !visible);
			edge.label?.classList.toggle('hidden', !visible);
		}
		if (view.state.selected && !shown.has(view.state.selected)) {
			view.state.selected = undefined;
			this.syncSelection(view);
			this.renderDetails();
		}
		this.updateToolbar();
		if (refit) {
			this.fit(true);
			// The review order in the details lists what shows.
			if (!view.state.selected) {
				this.renderDetails();
			}
		}
	}

	private toggleIsolate(): void {
		const view = this.active;
		if (!view) {
			return;
		}
		view.state.isolate = view.state.isolate ? undefined : view.state.selected;
		this.applyVisibility(true);
	}

	private hideSelected(): void {
		const view = this.active;
		const selected = view?.state.selected;
		if (!view || !selected) {
			return;
		}
		view.state.hidden.add(selected);
		this.applyVisibility(false);
	}

	private showAll(): void {
		const view = this.active;
		if (view) {
			view.state.hidden.clear();
			this.applyVisibility(true);
		}
	}

	/** Guided review: the level's nodes in the order the model gave, one at a time. */
	private step(delta: number): void {
		const view = this.active;
		if (!view) {
			return;
		}
		const nodes = this.visibleNodes(view);
		if (!nodes.length) {
			return;
		}
		const at = nodes.findIndex(node => node.id === view.state.selected);
		const next = at < 0 ? (delta > 0 ? 0 : nodes.length - 1) : Math.max(0, Math.min(nodes.length - 1, at + delta));
		this.select(nodes[next].id, true);
	}

	//#endregion

	//#region Toolbar and breadcrumbs

	private iconButton(parent: HTMLElement, icon: VizIcon, tooltip: string, run: () => void, label?: string, store: DisposableStore = this._store): HTMLButtonElement {
		const button = append(parent, $(label ? 'button.volt-pr-icon-button.text' : 'button.volt-pr-icon-button')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(vizIcon(icon));
		if (label) {
			append(button, $('span')).textContent = label;
		}
		button.setAttribute('aria-label', label ?? tooltip);
		setAgentTooltip(button, tooltip);
		store.add(addDisposableListener(button, 'click', run));
		return button;
	}

	private toggle(button: HTMLButtonElement, on: boolean, enabled: boolean): void {
		button.classList.toggle('active', on);
		button.setAttribute('aria-pressed', String(on));
		button.disabled = !enabled;
	}

	private updateToolbar(): void {
		const view = this.active;
		const selected = view?.state.selected;
		this.backButton.disabled = !view || !this.path.length;
		this.toggle(this.changedButton, this.changedOnly, !!view);
		this.toggle(this.isolateButton, !!view?.state.isolate, !!view && (!!selected || !!view.state.isolate));
		this.toggle(this.hideButton, false, !!selected);
		this.hideButton.removeAttribute('aria-pressed');
		const hidden = view?.state.hidden.size ?? 0;
		this.hiddenChip.classList.toggle('visible', hidden > 0);
		this.hiddenChip.textContent = hidden > 0 ? localize('voltPr.viz.hiddenChip', "{0} hidden \u00B7 Show all", hidden) : '';
		const nodes = view ? this.visibleNodes(view) : [];
		const at = nodes.findIndex(node => node.id === selected);
		this.stepCount.textContent = `${at < 0 ? '-' : at + 1} / ${nodes.length}`;
		this.previousButton.disabled = !nodes.length || at === 0;
		this.nextButton.disabled = !nodes.length || at === nodes.length - 1;

		this.stateMark.replaceChildren();
		this.stateMark.className = 'volt-pr-viz-state';
		if (!view) {
			return;
		}
		if (this.outdated) {
			this.stateMark.classList.add('outdated');
			this.stateMark.appendChild(renderIcon(Codicon.warning));
			append(this.stateMark, $('span')).textContent = localize('voltPr.viz.outdated', "Outdated");
			setAgentTooltip(this.stateMark, localize('voltPr.viz.outdatedTip', "The pull request changed since this was generated"));
			const refresh = append(this.stateMark, $('button.volt-pr-button.secondary')) as HTMLButtonElement;
			refresh.type = 'button';
			refresh.textContent = localize('voltPr.viz.refresh', "Refresh");
			refresh.onclick = () => this.generateRoot();
		} else if (this.freshKey === view.key) {
			this.stateMark.classList.add('fresh');
			this.stateMark.appendChild(renderIcon(Codicon.check));
			append(this.stateMark, $('span')).textContent = localize('voltPr.viz.generated', "Generated just now");
			setAgentTooltip(this.stateMark, undefined);
		} else {
			this.stateMark.classList.add('cached');
			this.stateMark.appendChild(renderIcon(Codicon.history));
			append(this.stateMark, $('span')).textContent = localize('voltPr.viz.cached', "Cached");
			setAgentTooltip(this.stateMark, localize('voltPr.viz.cachedTip', "Shown from what was generated earlier; the model was not asked again"));
		}
	}

	private renderCrumbs(): void {
		this.crumbStore.clear();
		this.crumbs.replaceChildren();
		const source = this.source;
		if (!source) {
			return;
		}
		const chain = this.active ? this.chain(this.path) ?? [] : [];
		const labels = [`${source.meta.repo}#${source.meta.number}`, ...chain.map(node => node.label)];
		labels.forEach((label, depth) => {
			if (depth) {
				append(this.crumbs, $('span.volt-pr-viz-crumb-separator')).appendChild(renderIcon(Codicon.chevronRight));
			}
			const crumb = append(this.crumbs, $('button.volt-pr-viz-crumb')) as HTMLButtonElement;
			crumb.type = 'button';
			crumb.textContent = label;
			const last = depth === labels.length - 1;
			crumb.classList.toggle('current', last);
			if (last) {
				crumb.setAttribute('aria-current', 'location');
			} else {
				this.crumbStore.add(addDisposableListener(crumb, 'click', () => this.navigate(this.path.slice(0, depth), 'out')));
			}
		});
	}

	//#endregion

	//#region Details

	private mountList(parent: HTMLElement, ariaLabel: string, rows: readonly IVizRow[]): void {
		const host = append(parent, $('.volt-pr-viz-list'));
		const height = rows.length * ROW_HEIGHT;
		host.style.height = `${height}px`;
		const list = this.detailsStore.add(this.instantiationService.createInstance(WorkbenchList<IVizRow>, 'voltPrVizList', host, new RowDelegate(), [new VizRowRenderer()], {
			identityProvider: { getId: (row: IVizRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			// The rows never scroll by themselves: a wheel over them scrolls the pane.
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => ariaLabel,
				getAriaLabel: (row: IVizRow) => row.aria,
			},
		}));
		list.layout(height);
		list.splice(0, 0, [...rows]);
		this.detailsStore.add(list.onDidOpen(e => e.element?.run()));
	}

	private section(title: string): HTMLElement {
		const section = append(this.details, $('.volt-pr-viz-section'));
		append(section, $('.volt-pr-viz-section-title')).textContent = title;
		return section;
	}

	private actionButton(parent: HTMLElement, kind: 'primary' | 'secondary' | 'ghost', icon: VizIcon | undefined, label: string, run: () => void): HTMLButtonElement {
		const button = append(parent, $(`button.volt-pr-button.${kind}`)) as HTMLButtonElement;
		button.type = 'button';
		if (icon) {
			button.appendChild(vizIcon(icon));
		}
		append(button, $('span')).textContent = label;
		this.detailsStore.add(addDisposableListener(button, 'click', run));
		return button;
	}

	/** The pane on the right: the selected node, else the level itself and its review order. */
	private renderDetails(): void {
		this.detailsStore.clear();
		this.details.replaceChildren();
		const view = this.active;
		if (!view) {
			return;
		}
		const node = view.state.selected ? view.byId.get(view.state.selected) : undefined;
		if (node) {
			this.renderNodeDetails(view, node);
		} else {
			this.renderLevelDetails(view);
		}
	}

	private renderLevelDetails(view: ILevelView): void {
		const chain = this.chain(view.path) ?? [];
		const head = append(this.details, $('.volt-pr-viz-details-head'));
		append(head, $('span.volt-pr-viz-tag')).textContent = levelLabel(view.graph.level);
		append(this.details, $('.volt-pr-viz-details-title')).textContent = chain.length ? chain[chain.length - 1].label : (this.source?.meta.title ?? '');
		if (view.graph.explanation) {
			append(this.details, $('.volt-pr-viz-details-text')).textContent = view.graph.explanation;
		}
		const actions = append(this.details, $('.volt-pr-viz-actions'));
		this.actionButton(actions, 'ghost', Codicon.refresh, localize('voltPr.viz.regenerateLevel', "Regenerate this level"), () => this.regenerate(view.path));

		const nodes = this.visibleNodes(view);
		if (nodes.length) {
			const section = this.section(localize('voltPr.viz.reviewOrder', "Review order"));
			this.mountList(section, localize('voltPr.viz.reviewOrderAria', "Nodes in review order"), nodes.map(item => ({
				id: item.id,
				icon: kindIcon(item.kind),
				label: item.label,
				description: item.summary,
				mono: isCode(item.kind),
				change: item.change,
				aria: `${item.label}, ${changeLabel(item.change)}`,
				run: () => this.select(item.id, true),
			})));
		}
	}

	private renderNodeDetails(view: ILevelView, node: IPrVizNode): void {
		const childPath = [...view.path, node.id];
		const childKey = this.key(childPath);
		const head = append(this.details, $('.volt-pr-viz-details-head'));
		append(head, $('span.volt-pr-viz-kind')).appendChild(renderIcon(kindIcon(node.kind)));
		append(head, $('span.volt-pr-viz-tag')).textContent = kindLabel(node.kind);
		append(head, $(`span.volt-pr-viz-badge.${node.change}`)).textContent = changeLabel(node.change);
		const stats = prVizNodeStats(node, view.graph.level, this.source?.files ?? []);
		if (stats && (stats.additions || stats.deletions)) {
			const stat = append(head, $('span.volt-pr-viz-stat'));
			append(stat, $('span.add')).textContent = `+${stats.additions}`;
			append(stat, $('span.del')).textContent = `\u2212${stats.deletions}`;
		}
		append(head, $('.volt-pr-viz-spacer'));
		this.iconButton(head, Codicon.close, localize('voltPr.viz.deselect', "Close"), () => this.select(undefined), undefined, this.detailsStore).classList.add('subtle');

		const title = append(this.details, $('.volt-pr-viz-details-title'));
		title.textContent = node.label;
		title.classList.toggle('mono', isCode(node.kind));
		if (node.path) {
			append(this.details, $('.volt-pr-viz-details-path')).textContent = node.line ? `${node.path}:${node.line}` : node.path;
		}
		if (node.summary) {
			append(this.details, $('.volt-pr-viz-details-text')).textContent = node.summary;
		}
		if (node.responsibilities.length) {
			const list = append(this.section(localize('voltPr.viz.responsibilities', "Responsibilities")), $('ul.volt-pr-viz-points'));
			for (const responsibility of node.responsibilities) {
				append(list, $('li')).textContent = responsibility;
			}
		}

		const actions = append(this.details, $('.volt-pr-viz-actions'));
		if (node.expandable) {
			const waiting = this.waiting.has(childKey);
			const cached = graphs.has(childKey);
			const explore = this.actionButton(actions, 'primary', waiting ? ThemeIcon.modify(Codicon.loading, 'spin') : ICON_ENTER,
				waiting ? localize('voltPr.viz.generating', "Generating") : localize('voltPr.viz.explore', "Explore"), () => this.explore(node.id));
			explore.disabled = waiting;
			setAgentTooltip(explore, cached
				? localize('voltPr.viz.exploreCachedTip', "Open what was generated for it")
				: localize('voltPr.viz.exploreTip', "Generate what is inside it"), 'Enter');
			if (cached) {
				this.actionButton(actions, 'ghost', Codicon.refresh, localize('voltPr.viz.regenerate', "Regenerate"), () => this.regenerate(childPath));
			}
		}
		const path = node.path;
		if (path) {
			this.actionButton(actions, 'secondary', Codicon.goToFile, localize('voltPr.viz.openInCode', "Open in Code"), () => this.delegate.openFile(path, node.line));
		}
		this.actionButton(actions, 'secondary', Codicon.comment, localize('voltPr.viz.ask', "Ask"), () => this.delegate.ask(buildPrVizQuestion(node, this.chain(view.path) ?? [])));

		if (node.files.length) {
			const known = new Map((this.source?.files ?? []).map(file => [file.path, file]));
			const section = this.section(localize('voltPr.viz.files', "Files ({0})", node.files.length));
			this.mountList(section, localize('voltPr.viz.filesAria', "Files of this node"), node.files.map(file => {
				const info = known.get(file);
				const slash = file.lastIndexOf('/');
				return {
					id: file,
					icon: Codicon.file,
					label: file.slice(slash + 1),
					description: info ? `${statsText(info.additions, info.deletions)}  ${file.slice(0, Math.max(0, slash))}` : file.slice(0, Math.max(0, slash)),
					mono: true,
					aria: file,
					run: () => this.delegate.openFile(file, file === node.path ? node.line : undefined),
				};
			}));
		}

		const relations: IVizRow[] = [];
		for (const { edge } of view.edges) {
			const outgoing = edge.from === node.id;
			if (!outgoing && edge.to !== node.id) {
				continue;
			}
			const other = view.byId.get(outgoing ? edge.to : edge.from);
			if (!other) {
				continue;
			}
			relations.push({
				id: `${edge.from}>${edge.to}`,
				icon: outgoing ? Codicon.arrowRight : Codicon.arrowLeft,
				label: other.label,
				description: edge.label,
				mono: isCode(other.kind),
				change: other.change,
				aria: outgoing
					? localize('voltPr.viz.relationOut', "To {0}", other.label)
					: localize('voltPr.viz.relationIn', "From {0}", other.label),
				run: () => {
					if (view.state.hidden.delete(other.id)) {
						this.applyVisibility(false);
					}
					this.select(other.id, true);
				},
			});
		}
		if (relations.length) {
			// Outgoing first, each in the graph's order.
			relations.sort((a, b) => Number(b.icon === Codicon.arrowRight) - Number(a.icon === Codicon.arrowRight));
			this.mountList(this.section(localize('voltPr.viz.relations', "Relations ({0})", relations.length)), localize('voltPr.viz.relationsAria', "Relations of this node"), relations);
		}
	}

	//#endregion

	//#region Keyboard

	/** The visible node nearest to the selected one in a direction; along its edges first when moving sideways. */
	private neighbourToward(view: ILevelView, from: string, dx: number, dy: number): string | undefined {
		const origin = view.rects.get(from);
		if (!origin) {
			return undefined;
		}
		const linked = view.neighbours.get(from);
		let best: string | undefined;
		let bestScore = Infinity;
		for (const node of this.visibleNodes(view)) {
			const rect = view.rects.get(node.id);
			if (!rect || node.id === from) {
				continue;
			}
			const offsetX = rect.x - origin.x;
			const offsetY = rect.y - origin.y;
			const along = dx ? offsetX * dx : offsetY * dy;
			if (along <= 0) {
				continue;
			}
			const across = Math.abs(dx ? offsetY : offsetX);
			const score = along + across * 2 - (dx && linked?.has(node.id) ? 10_000 : 0);
			if (score < bestScore) {
				bestScore = score;
				best = node.id;
			}
		}
		return best;
	}

	private onKeyDown(e: KeyboardEvent): void {
		const target = e.target as HTMLElement;
		if (target === this.filterInput) {
			if (e.key === 'Escape' && this.filterInput.value) {
				e.preventDefault();
				e.stopPropagation();
				this.filterInput.value = '';
				this.filterText = '';
				this.applyVisibility(true);
			}
			return;
		}
		const view = this.active;
		if (!view || e.altKey || e.ctrlKey || e.metaKey) {
			return;
		}
		// Buttons, the details' lists and the host's picker keep their own keys.
		if (e.key !== 'Escape' && target !== this.element && !this.canvas.contains(target)) {
			return;
		}
		let handled = true;
		const selected = view.state.selected;
		switch (e.key) {
			case 'ArrowRight':
			case 'ArrowLeft':
			case 'ArrowUp':
			case 'ArrowDown': {
				const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
				const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
				const next = selected ? this.neighbourToward(view, selected, dx, dy) : this.visibleNodes(view)[0]?.id;
				if (next) {
					this.select(next);
					this.reveal(view, next);
				}
				break;
			}
			case 'Enter':
				if (selected) {
					this.explore(selected);
				}
				break;
			case 'Escape':
				if (view.state.isolate) {
					this.toggleIsolate();
				} else if (this.path.length) {
					this.goUp();
				} else if (selected) {
					this.select(undefined);
				} else {
					handled = false;
				}
				break;
			case '+':
			case '=':
				this.zoomBy(1.25);
				break;
			case '-':
			case '_':
				this.zoomBy(1 / 1.25);
				break;
			case '0':
				this.fit(true);
				break;
			default:
				handled = false;
		}
		if (handled) {
			e.preventDefault();
			e.stopPropagation();
		}
	}

	/** Brings a node into view when the keyboard selected it off screen. */
	private reveal(view: ILevelView, id: string): void {
		const rect = view.rects.get(id);
		if (!rect) {
			return;
		}
		const { x, y, k } = view.state;
		const left = x + rect.x * k;
		const top = y + rect.y * k;
		if (left < 0 || top < 0 || left + rect.width * k > this.canvas.clientWidth || top + rect.height * k > this.canvas.clientHeight) {
			this.centre(view, id);
		}
	}

	//#endregion
}
