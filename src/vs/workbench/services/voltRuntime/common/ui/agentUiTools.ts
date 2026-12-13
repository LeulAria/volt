/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';
import { IUiNodeInput, UI_ACTIVITY_STATES, uiCatalogText, uiComponent, uiComponents, uiComponentSchema } from './agentUiComponents.js';
import { logLines } from './agentUiState.js';

/**
 * Agent UI tools: how an agent shows and drives native Volt components in its reply.
 *
 * - `ui_components`: what exists (catalog, one component's schema and example, whole recipes).
 * - `ui_render`: shows a tree of components as a surface in the reply.
 * - `ui_update`: changes components by id (props, log lines, children), a few at a time.
 * - `ui_activity`: one call to start or move a piece of work (state, stage, progress, log).
 * - `ui_ask`: one question to the user in the reply, with what they need to see beside it.
 * - `ui_await`: what the user did with the components (pressed, picked, approved, submitted).
 * - `ui_read`: a surface as it stands, with what the user set.
 *
 * The window's service (contrib/voltAgent/browser/agentUi/agentUiService.ts) serves them.
 */
export const UI_COMPONENTS_TOOL_NAME = 'ui_components';
export const UI_RENDER_TOOL_NAME = 'ui_render';
export const UI_UPDATE_TOOL_NAME = 'ui_update';
export const UI_ACTIVITY_TOOL_NAME = 'ui_activity';
export const UI_ASK_TOOL_NAME = 'ui_ask';
export const UI_AWAIT_TOOL_NAME = 'ui_await';
export const UI_READ_TOOL_NAME = 'ui_read';

export const UI_TOOL_NAMES = [UI_COMPONENTS_TOOL_NAME, UI_RENDER_TOOL_NAME, UI_UPDATE_TOOL_NAME, UI_ACTIVITY_TOOL_NAME, UI_ASK_TOOL_NAME, UI_AWAIT_TOOL_NAME, UI_READ_TOOL_NAME] as const;

export function isUiToolName(name: string): boolean {
	return (UI_TOOL_NAMES as readonly string[]).includes(name);
}

/** The scheme of a surface's ref in the transcript (`volt-ui:<surface id>`). */
export const UI_SURFACE_REF_PREFIX = 'volt-ui:';

/** How long ui_await holds a call before answering "still waiting" (agents' MCP clients give up at 60 s). */
export const UI_AWAIT_MS = 45_000;

const COMPONENT_NAMES = uiComponents().map(component => component.type).join(', ');

export const UI_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: UI_COMPONENTS_TOOL_NAME,
		title: 'Reading UI components',
		group: 'visuals',
		description: `Lists the native components ui_render draws, or gives one component's props schema, events and an example. Components: ${COMPONENT_NAMES}. \`recipe\` returns a whole composed example (disk_cleanup, deployment, test_run, media_export, automation).`,
		inputSchema: {
			type: 'object',
			properties: {
				component: { type: 'string', description: 'A component name: its schema, events and example. Several separated by commas.' },
				category: { type: 'string', enum: ['layout', 'content', 'progress', 'data', 'actions', 'media'], description: 'Only the catalog of one category.' },
				recipe: { type: 'string', enum: ['disk_cleanup', 'deployment', 'test_run', 'media_export', 'automation', 'asset_review', 'code_review', 'service_health', 'package_install'], description: 'A complete example tree for a kind of task, with the calls that update it.' },
			},
		},
	},
	{
		name: UI_RENDER_TOOL_NAME,
		title: 'Showing an interface',
		group: 'visuals',
		description: 'Shows native Volt components in the reply as one surface: `tree` is a component with `children`, written flat, e.g. {"type":"stack","children":[{"type":"activity","id":"scan","title":"Scanning disk","state":"running"},{"type":"breakdown","id":"usage","segments":[...]}]}. Give an `id` to every component you will update or that the user acts on. The surface stays in the chat and is restored when the chat is reopened; ui_update changes it in place. Rendering an `approval`, `button`, `choice`, `form` or `toggle` performs nothing: what the user does with it arrives through ui_await. Calling it again with the same `id` replaces that surface. ui_components lists every component and its props.',
		inputSchema: {
			type: 'object',
			properties: {
				tree: { type: 'object', description: 'The root component (usually a "stack") with its children.' },
				id: { type: 'string', description: 'A name for the surface, e.g. "deploy". Unset: made from the title.' },
				title: { type: 'string', description: 'What the surface is, two to five words. Read by screen readers and shown in the transcript trail.' },
			},
			required: ['tree'],
		},
	},
	{
		name: UI_UPDATE_TOOL_NAME,
		title: 'Updating an interface',
		group: 'visuals',
		description: 'Changes components already shown, by id, without redrawing the rest. `ops` is a list; each has the component `id` and one of: props to merge ({"id":"upload","value":64}; null removes a prop), {"op":"log","id":"build-log","lines":["..."]} to append output, {"op":"append","id":"root","children":[...]} to add components (`before`: a sibling id), {"op":"replace","id":"x","node":{...}}, {"op":"remove","id":"x"}. All ops apply together or none do. `surface` is only needed when two surfaces of the chat use the same component id.',
		inputSchema: {
			type: 'object',
			properties: {
				ops: { type: 'array', items: { type: 'object' }, description: 'The changes, in order.' },
				surface: { type: 'string', description: 'The surface id ui_render returned.' },
			},
			required: ['ops'],
		},
	},
	{
		name: UI_ACTIVITY_TOOL_NAME,
		title: 'Updating an activity',
		group: 'visuals',
		description: `Starts or moves one piece of work shown as an activity row: a first call with a new \`id\` and a \`title\` shows it (as its own surface, or inside \`parent\`); later calls with the same \`id\` change only what they name. States: ${UI_ACTIVITY_STATES.join(', ')}. Several activities can be live at once, each with its own id. The same as an \`activity\` component updated with ui_update, in one call.`,
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string', description: 'The activity\'s id, e.g. "tests".' },
				title: { type: 'string', description: 'What is being done. Needed on the first call.' },
				state: { type: 'string', enum: [...UI_ACTIVITY_STATES], description: 'Where it stands. Starts as running.' },
				steps: { type: 'array', items: { type: 'string' }, description: 'Its stages in order, a few words each.' },
				current: { type: 'integer', description: 'The stage it is on, from 1.' },
				note: { type: 'string', description: 'What is happening now, a few words.' },
				percent: { type: 'number', description: 'How far along, 0 to 100, when known.' },
				eta: { type: 'number', description: 'Seconds left, when the estimate is reliable.' },
				log: { description: 'Output to append to its live log: text or a list of lines.' },
				summary: { type: 'string', description: 'One line beside the title once it ends (a URL, a count).' },
				icon: { type: 'string', description: 'A codicon name.' },
				cancellable: { type: 'boolean', description: 'Shows Cancel; the click arrives through ui_await.' },
				retryable: { type: 'boolean', description: 'Shows Retry once failed or cancelled.' },
				background: { type: 'boolean', description: 'The work goes on after this turn ends.' },
				children: { type: 'array', items: { type: 'object' }, description: 'Components shown inside it (results, actions); replaces what it held.' },
				parent: { type: 'string', description: 'On the first call: the id of a container already shown to put it in.' },
				surface: { type: 'string', description: 'The surface, when ids repeat across surfaces.' },
			},
			required: ['id'],
		},
	},
	{
		name: UI_ASK_TOOL_NAME,
		title: 'Asking in the reply',
		group: 'visuals',
		description: 'Asks the user one question inside the reply, where what the question is about can be shown with it: `context` takes components drawn above the question (a gallery of the images to choose between, a table of what would change, a compare, a code block). Give `options` for a pick (one, or several with `multiple`), `fields` for values to fill in, or `confirm` for a yes or no (with `destructive`, `items`, `require_text` as on an approval). It returns as soon as the question is shown; the answer arrives through ui_await. ask_question is the other way to ask: a tray above the composer, for quick questions with nothing to look at.',
		inputSchema: {
			type: 'object',
			properties: {
				question: { type: 'string', description: 'The question, one line.' },
				detail: { type: 'string', description: 'What the answer decides, a sentence.' },
				options: { type: 'array', items: { type: 'object' }, description: 'What can be picked: { id, label, detail, icon } each, or plain strings.' },
				multiple: { type: 'boolean', description: 'Several options can be picked.' },
				value: { type: 'array', items: { type: 'string' }, description: 'Option ids picked to begin with (a recommendation).' },
				fields: { type: 'array', items: { type: 'object' }, description: 'Values to fill in: { id, label, kind: text|number|select|toggle|time, value, options, unit, min, max, required } each.' },
				confirm: { description: 'true for a yes or no, or { destructive, items, require_text, approve_label, deny_label }.' },
				submit_label: { type: 'string', description: 'The button, e.g. "Use This One".' },
				context: { type: 'array', items: { type: 'object' }, description: 'Components shown above the question, as in ui_render.' },
				id: { type: 'string', description: 'A name for the question; its answer comes back under this id. Unset: made from the question.' },
				parent: { type: 'string', description: 'The id of a container already shown to put the question in, instead of a new surface.' },
			},
			required: ['question'],
		},
	},
	{
		name: UI_AWAIT_TOOL_NAME,
		title: 'Waiting for the user',
		group: 'visuals',
		description: 'Returns what the user did with the components of this chat since the last call: buttons pressed, options picked, approvals approved or declined, forms submitted, Cancel or Retry on an activity. Waits up to 45 seconds when nothing happened yet, then answers STILL WAITING; call it again to keep waiting. Each action is returned once. If the turn ends first, Volt starts a new turn with the action when the user acts.',
		inputSchema: {
			type: 'object',
			properties: {
				surface: { type: 'string', description: 'Only actions on this surface.' },
				wait: { type: 'boolean', description: 'false: answer at once with what there is.' },
			},
		},
	},
	{
		name: UI_READ_TOOL_NAME,
		title: 'Reading an interface',
		group: 'visuals',
		description: 'A surface as it stands now: its components by id, activity and button states, and what the user set (picked options, toggles, form values, approval decisions). With no `surface`: every surface of this chat.',
		inputSchema: {
			type: 'object',
			properties: { surface: { type: 'string', description: 'The surface id.' } },
		},
	},
];

//#region ui_activity

const ACTIVITY_PROPS = ['title', 'state', 'steps', 'current', 'note', 'percent', 'eta', 'summary', 'icon', 'cancellable', 'retryable', 'background', 'expanded'] as const;

export interface IUiActivityCall {
	readonly id: string;
	readonly surface?: string;
	readonly parent?: string;
	/** The props the call names. */
	readonly props: Readonly<Record<string, unknown>>;
	readonly lines?: readonly string[];
	readonly children?: readonly unknown[];
}

/** A ui_activity call read into what it sets. */
export function readActivityCall(args: Readonly<Record<string, unknown>>): IUiActivityCall | { readonly error: string } {
	const id = typeof args.id === 'string' ? args.id.trim() : typeof args.id === 'number' ? String(args.id) : '';
	if (!id) {
		return { error: '`id` is required: a short name for the activity, e.g. "deploy".' };
	}
	const props: Record<string, unknown> = {};
	for (const key of ACTIVITY_PROPS) {
		if (args[key] !== undefined) {
			props[key] = args[key];
		}
	}
	// `status` and `progress` are what agents also call these.
	if (props.state === undefined && typeof args.status === 'string') {
		props.state = args.status;
	}
	if (props.percent === undefined && typeof args.progress === 'number') {
		props.percent = args.progress;
	}
	const lines = args.log !== undefined && args.log !== null ? logLines(args.log) : undefined;
	if (args.log !== undefined && args.log !== null && !lines) {
		return { error: '`log` is text or a list of lines.' };
	}
	if (args.children !== undefined && args.children !== null && !Array.isArray(args.children)) {
		return { error: '`children` is a list of components.' };
	}
	return {
		id,
		...(typeof args.surface === 'string' && args.surface ? { surface: args.surface } : {}),
		...(typeof args.parent === 'string' && args.parent ? { parent: args.parent } : {}),
		props,
		...(lines?.length ? { lines } : {}),
		...(Array.isArray(args.children) ? { children: args.children } : {}),
	};
}

//#endregion

//#region ui_ask

export interface IUiAskCall {
	/** The id of the component that takes the answer. */
	readonly id: string;
	readonly title: string;
	readonly parent?: string;
	/** The components to show: the context, then the question. */
	readonly nodes: readonly Record<string, unknown>[];
}

/** A ui_ask call as the components it shows: its context, then a choice, a form or an approval. */
export function readAskCall(args: Readonly<Record<string, unknown>>): IUiAskCall | { readonly error: string } {
	const question = typeof args.question === 'string' && args.question.trim() ? args.question.trim() : typeof args.title === 'string' ? args.title.trim() : '';
	if (!question) {
		return { error: '`question` is required: what you are asking, one line.' };
	}
	const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : `ask-${question.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'question'}`;
	const detail = typeof args.detail === 'string' && args.detail.trim() ? { detail: args.detail } : {};
	const label = typeof args.submit_label === 'string' && args.submit_label.trim() ? args.submit_label : undefined;
	const context = args.context === undefined || args.context === null ? [] : Array.isArray(args.context) ? args.context : [args.context];
	const kinds = [Array.isArray(args.options) && args.options.length > 0, Array.isArray(args.fields) && args.fields.length > 0, args.confirm !== undefined && args.confirm !== null && args.confirm !== false].filter(Boolean).length;
	if (kinds !== 1) {
		return { error: 'Give one of `options` (a pick), `fields` (values to fill in) or `confirm` (a yes or no).' };
	}
	let node: Record<string, unknown>;
	if (Array.isArray(args.options) && args.options.length) {
		node = { type: 'choice', id, title: question, ...detail, options: args.options, ...(args.multiple === true ? { multiple: true } : {}), ...(Array.isArray(args.value) ? { value: args.value } : typeof args.value === 'string' ? { value: [args.value] } : {}), ...(label ? { submit_label: label } : {}) };
	} else if (Array.isArray(args.fields) && args.fields.length) {
		node = { type: 'form', id, title: question, fields: args.fields, ...(label ? { submit_label: label } : {}) };
	} else {
		const confirm = args.confirm && typeof args.confirm === 'object' && !Array.isArray(args.confirm) ? args.confirm as Record<string, unknown> : {};
		node = { type: 'approval', id, title: question, ...detail, ...confirm, ...(label && confirm.approve_label === undefined ? { approve_label: label } : {}) };
	}
	return {
		id,
		title: question.slice(0, 80),
		...(typeof args.parent === 'string' && args.parent ? { parent: args.parent } : {}),
		nodes: [...context as Record<string, unknown>[], node],
	};
}

//#endregion

//#region ui_components

export interface IUiRecipe {
	readonly id: string;
	readonly title: string;
	/** The prompt it answers. */
	readonly prompt: string;
	readonly tree: IUiNodeInput;
	/** The calls that move it on, as an agent would make them. */
	readonly then: readonly string[];
}

/** Whole interfaces composed from the same components, one per kind of task. */
export const UI_RECIPES: readonly IUiRecipe[] = [
	{
		id: 'disk_cleanup', title: 'Disk analysis and cleanup', prompt: 'Analyze my disk and tell me what I can clean.',
		tree: {
			type: 'stack', id: 'disk', children: [
				{ type: 'activity', id: 'scan', title: 'Scanning disk', icon: 'search', state: 'running', steps: ['Read volumes', 'Measure folders', 'Find reclaimable space'], current: 1 },
				{ type: 'breakdown', id: 'usage', title: 'Macintosh HD', unit: 'GB', total: 500, rest: 'Free', segments: [{ label: 'Developer', value: 142 }, { label: 'Apps', value: 96 }, { label: 'Media', value: 88 }, { label: 'System', value: 61 }] },
				{ type: 'grid', columns: 3, children: [{ type: 'stat', label: 'Used', value: '387', unit: 'GB' }, { type: 'stat', label: 'Free', value: '113', unit: 'GB' }, { type: 'stat', id: 'reclaim', label: 'Reclaimable', value: '48.2', unit: 'GB', tone: 'success' }] },
				{ type: 'section', title: 'Largest folders', collapsed: true, children: [{ type: 'table', id: 'folders', columns: [{ key: 'path', label: 'Folder', format: 'code', width: 3 }, { key: 'size', label: 'Size', format: 'bytes', align: 'right' }], rows: [{ path: '~/Library/Developer/Xcode/DerivedData', size: 38654705664 }] }] },
				{ type: 'list', id: 'cleanup', select: 'multiple', submit_label: 'Clean Selected', items: [{ id: 'derived', title: 'Xcode DerivedData', detail: 'Rebuilt on the next build', value: '36 GB', meter: 100, icon: 'tools' }] },
			],
		},
		then: [
			'ui_await -> { id: "cleanup", event: "select", value: ["derived"] }',
			'ui_update { ops: [{ op: "append", id: "disk", children: [{ type: "approval", id: "confirm", title: "Delete 1 folder (36 GB)?", destructive: true, approve_label: "Delete", items: ["~/Library/Developer/Xcode/DerivedData"] }] }] }',
			'ui_await -> { id: "confirm", event: "approve" }  (only now delete)',
			'ui_update { ops: [{ op: "replace", id: "confirm", node: { type: "compare", items: [{ label: "Free space", before: "113 GB", after: "149 GB", delta: "+36 GB", tone: "success" }] } }] }',
		],
	},
	{
		id: 'deployment', title: 'Production deployment', prompt: 'Deploy this project to production.',
		tree: {
			type: 'stack', id: 'deploy-ui', children: [
				{ type: 'keyvalue', columns: 2, items: [{ label: 'Environment', value: 'production' }, { label: 'Branch', value: 'main', mono: true }, { label: 'Commit', value: 'a41c9e2', mono: true, copy: true }, { label: 'Region', value: 'fra1' }] },
				{ type: 'approval', id: 'go', title: 'Deploy main to production?', detail: 'Replaces the live site.', require_text: 'production', approve_label: 'Deploy' },
			],
		},
		then: [
			'ui_await -> { id: "go", event: "approve" }',
			'ui_activity { id: "deploy", parent: "deploy-ui", title: "Deploying to production", icon: "rocket", cancellable: true, retryable: true, steps: ["Prepare", "Build", "Run tests", "Upload", "Deploy", "Verify"] }',
			'ui_activity { id: "deploy", current: 2, note: "Bundling 412 modules", log: ["> vite build", "..."] }',
			'ui_activity { id: "deploy", state: "completed", summary: "https://app.example.com", children: [{ type: "row", children: [{ type: "button", label: "Open Site", href: "https://app.example.com", variant: "primary" }, { type: "button", id: "rollback", label: "Roll Back", action: "rollback" }] }] }',
		],
	},
	{
		id: 'test_run', title: 'Test run and fixes', prompt: 'Run the test suite and fix the failing tests.',
		tree: {
			type: 'stack', id: 'tests-ui', children: [
				{ type: 'activity', id: 'tests', title: 'Running tests', icon: 'beaker', state: 'running', note: '0 of 640', percent: 0, cancellable: true },
				{ type: 'breakdown', id: 'results', unit: 'tests', segments: [{ label: 'Passed', value: 0, tone: 'success' }, { label: 'Failed', value: 0, tone: 'danger' }, { label: 'Skipped', value: 0, tone: 'neutral' }] },
				{ type: 'section', id: 'output', title: 'Output', collapsed: true, children: [{ type: 'log', id: 'test-log', variant: 'terminal', title: 'npm test' }] },
			],
		},
		then: [
			'ui_update { ops: [{ id: "tests", percent: 48, note: "307 of 640" }, { id: "results", segments: [...] }, { op: "log", id: "test-log", lines: ["PASS src/cart.test.ts"] }] }',
			'ui_update { ops: [{ op: "append", id: "tests-ui", children: [{ type: "list", id: "failures", items: [{ id: "f1", title: "cart > applies a discount code", detail: "expected 90, received 100 (src/cart.test.ts:42)", tone: "danger", icon: "error" }] }] }] }',
			'ui_activity { id: "fix", parent: "tests-ui", title: "Fixing 3 failing tests", icon: "wrench", steps: ["cart.test.ts", "tax.test.ts", "session.test.ts"] }',
			'ui_update { ops: [{ id: "failures", items: [{ id: "f1", title: "cart > applies a discount code", done: true }] }] }',
		],
	},
	{
		id: 'media_export', title: 'Video export', prompt: 'Export this video in 4K.',
		tree: {
			type: 'stack', id: 'export-ui', children: [
				{
					type: 'form', id: 'settings', title: 'Export settings', submit_label: 'Export', fields: [
						{ id: 'resolution', label: 'Resolution', kind: 'select', value: '2160p', options: [{ id: '1080p', label: '1080p' }, { id: '2160p', label: '4K (2160p)' }] },
						{ id: 'codec', label: 'Format', kind: 'select', value: 'h265', options: [{ id: 'h264', label: 'H.264 (.mp4)' }, { id: 'h265', label: 'HEVC (.mp4)' }, { id: 'prores', label: 'ProRes 422 (.mov)' }] },
						{ id: 'fps', label: 'Frame rate', kind: 'number', value: 30, unit: 'fps', min: 1, max: 120 },
						{ id: 'audio', label: 'Include audio', kind: 'toggle', value: true },
					]
				},
			],
		},
		then: [
			'ui_await -> { id: "settings", event: "submit", value: { resolution: "2160p", codec: "h265", fps: 30, audio: true } }',
			'ui_activity { id: "render", parent: "export-ui", title: "Rendering 4K export", icon: "device-camera-video", cancellable: true, steps: ["Decode", "Render frames", "Encode", "Mux audio"], current: 2, percent: 12, eta: 190, note: "frame 260 of 2,160" }',
			'ui_update { ops: [{ op: "append", id: "export-ui", children: [{ type: "grid", columns: 3, children: [{ type: "stat", id: "fps-now", label: "Speed", value: "11.4", unit: "fps" }, { type: "stat", id: "frames", label: "Frames", value: "260" }, { type: "stat", id: "size", label: "Output", value: "214", unit: "MB" }] }] }] }',
			'ui_activity { id: "render", state: "completed", summary: "renders/promo-4k.mp4", children: [{ type: "media", path: "renders/promo-4k.mp4" }, { type: "file", path: "renders/promo-4k.mp4", detail: "1.8 GB" }] }',
		],
	},
	{
		id: 'automation', title: 'Scheduled automation', prompt: 'Create an automation that checks my project every morning.',
		tree: {
			type: 'stack', id: 'automation-ui', children: [
				{ type: 'choice', id: 'trigger', title: 'Trigger', options: [{ id: 'schedule', label: 'On a schedule', detail: 'At a set time', icon: 'calendar' }, { id: 'push', label: 'On push', detail: 'When main changes', icon: 'git-commit' }], value: ['schedule'] },
				{
					type: 'form', id: 'schedule', title: 'Schedule', submit_label: 'Review', fields: [
						{ id: 'time', label: 'Time', kind: 'time', value: '08:30', required: true },
						{ id: 'days', label: 'Days', kind: 'select', value: 'weekdays', options: [{ id: 'daily', label: 'Every day' }, { id: 'weekdays', label: 'Weekdays' }] },
						{ id: 'only_changes', label: 'Only when there are new commits', kind: 'toggle', value: true },
					]
				},
			],
		},
		then: [
			'ui_await -> { id: "schedule", event: "submit", value: { time: "08:30", days: "weekdays", only_changes: true } }',
			'ui_update { ops: [{ op: "append", id: "automation-ui", children: [{ type: "approval", id: "create", title: "Create \\"Morning project check\\"?", detail: "Runs weekdays at 08:30 with read access to this project and the terminal.", items: ["Read files in this project", "Run npm test and npm run lint"], approve_label: "Create" }] }] }',
			'ui_await -> { id: "create", event: "approve" }  (only now create it, e.g. with manage_automations)',
			'ui_update { ops: [{ op: "replace", id: "create", node: { type: "callout", tone: "success", icon: "check", title: "Automation created", text: "Next run: tomorrow at 08:30." } }] }',
		],
	},
	{
		id: 'asset_review', title: 'Generated assets to pick from', prompt: 'Make two hero photos for the landing pages.',
		tree: {
			type: 'stack', id: 'assets-ui', children: [
				{ type: 'gallery', id: 'heroes', columns: 2, items: [{ path: 'public/hero-customer.webp', caption: 'Customer page, 1600 x 900, 184 KB' }, { path: 'public/hero-owner.webp', caption: 'Owner page, 1600 x 900, 201 KB' }] },
				{ type: 'choice', id: 'keep', title: 'Use these on the two landing pages?', detail: 'They replace the shared backdrop on those two pages only.', options: [{ id: 'both', label: 'Use both' }, { id: 'redo', label: 'Make them again', detail: 'Tell me what to change' }], value: ['both'] },
			],
		},
		then: [
			'The same in one call: ui_ask { question: "Use these on the two landing pages?", options: [...], context: [{ type: "gallery", items: [...] }] }',
			'ui_await -> { id: "keep", event: "select", value: ["both"] }',
			'ui_update { ops: [{ op: "append", id: "assets-ui", children: [{ type: "file", path: "src/pages/index.astro", detail: "Hero image and framing changed" }] }] }',
		],
	},
	{
		id: 'code_review', title: 'Review findings', prompt: 'Review this pull request.',
		tree: {
			type: 'stack', id: 'review-ui', children: [
				{ type: 'keyvalue', items: [{ label: 'Pull request', value: '#214 Add discount codes', href: 'https://github.com/acme/shop/pull/214' }, { label: 'Changed', value: '9 files, +312 -48' }, { label: 'Checks', value: '5 passed, 1 failed', tone: 'danger' }] },
				{ type: 'breakdown', id: 'severity', unit: 'findings', segments: [{ label: 'Must fix', value: 2, tone: 'danger' }, { label: 'Should fix', value: 3, tone: 'warning' }, { label: 'Notes', value: 4, tone: 'neutral' }] },
				{
					type: 'list', id: 'findings', items: [
						{ id: 'f1', title: 'Discount applied after tax', detail: 'src/cart.ts:88, the total is wrong for every taxed order', badge: 'Must fix', tone: 'danger', icon: 'error', actions: [{ id: 'fix', label: 'Fix' }, { id: 'show', label: 'Show' }] },
						{ id: 'f2', title: 'Code lookup is case sensitive', detail: 'src/codes.ts:21', badge: 'Should fix', tone: 'warning', icon: 'warning', actions: [{ id: 'fix', label: 'Fix' }] },
					]
				},
			],
		},
		then: [
			'ui_await -> { id: "findings", event: "action", value: { item: "f1", action: "fix" } }',
			'ui_activity { id: "fix-f1", parent: "review-ui", title: "Fixing: discount applied after tax", icon: "wrench" }',
			'ui_update { ops: [{ id: "findings", items: [{ id: "f1", title: "Discount applied after tax", detail: "Fixed in src/cart.ts", done: true }, ...] }] }',
		],
	},
	{
		id: 'service_health', title: 'Services and environment', prompt: 'Is staging healthy?',
		tree: {
			type: 'stack', id: 'health-ui', children: [
				{ type: 'grid', columns: 3, children: [{ type: 'stat', label: 'Uptime, 7 days', value: '99.94', unit: '%', tone: 'success' }, { type: 'stat', label: 'p95 latency', value: '212', unit: 'ms' }, { type: 'stat', label: 'Error rate', value: '0.8', unit: '%', tone: 'warning', delta: '+0.5%' }] },
				{
					type: 'section', title: 'Services', detail: '4 of 5 healthy', children: [
						{ type: 'status', id: 'api', label: 'api', state: 'completed', detail: '200 in 84 ms' },
						{ type: 'status', id: 'worker', label: 'worker', state: 'failed', detail: 'restarting, 3 crashes in 10 min' },
						{ type: 'status', id: 'db', label: 'postgres', state: 'completed', detail: '41 of 100 connections' },
					]
				},
				{ type: 'section', title: 'worker logs', collapsed: true, children: [{ type: 'log', id: 'worker-log', variant: 'terminal', title: 'kubectl logs deploy/worker --tail 50' }] },
				{ type: 'row', children: [{ type: 'button', id: 'restart', label: 'Restart worker', action: 'restart-worker' }, { type: 'button', label: 'Open Dashboard', href: 'https://grafana.acme.dev/d/staging', variant: 'ghost' }] },
			],
		},
		then: [
			'ui_update { ops: [{ op: "log", id: "worker-log", lines: ["Error: connect ECONNREFUSED redis:6379"] }] }',
			'ui_await -> { id: "restart", event: "press", value: "restart-worker" }',
			'ui_update { ops: [{ id: "worker", state: "running", detail: "restarting" }, { id: "restart", state: "busy" }] }',
		],
	},
	{
		id: 'package_install', title: 'Several things at once', prompt: 'Set up the project.',
		tree: {
			type: 'stack', id: 'setup-ui', gap: 'tight', children: [
				{ type: 'activity', id: 'deps', title: 'Installing 412 packages', icon: 'package', percent: 30, note: 'pnpm install' },
				{ type: 'activity', id: 'db', title: 'Starting Postgres', icon: 'database', state: 'preparing', note: 'docker compose up db' },
				{ type: 'activity', id: 'env', title: 'Environment', icon: 'key', state: 'waiting_input', note: '2 values missing' },
			],
		},
		then: [
			'Each activity moves on its own: ui_activity { id: "deps", percent: 80 }, ui_activity { id: "db", state: "completed", summary: "localhost:5432" }',
			'ui_ask { question: "Values for .env.local", fields: [{ id: "STRIPE_KEY", label: "Stripe test key", kind: "text", required: true }], parent: "setup-ui" }',
		],
	},
];

/** What ui_components answers. */
export function uiComponentsReply(args: Readonly<Record<string, unknown>>): { readonly text: string } | { readonly error: string } {
	if (typeof args.recipe === 'string' && args.recipe.trim()) {
		const wanted = args.recipe.trim().toLowerCase().replace(/[\s-]+/g, '_');
		const recipe = UI_RECIPES.find(item => item.id === wanted);
		if (!recipe) {
			return { error: `No recipe "${args.recipe}". Recipes: ${UI_RECIPES.map(item => item.id).join(', ')}.` };
		}
		return { text: [`${recipe.title} ("${recipe.prompt}")`, 'ui_render tree:', JSON.stringify(recipe.tree), 'Then:', ...recipe.then.map(step => `- ${step}`)].join('\n') };
	}
	if (typeof args.component === 'string' && args.component.trim()) {
		const out: string[] = [];
		for (const name of args.component.split(',').map(part => part.trim()).filter(Boolean).slice(0, 8)) {
			const component = uiComponent(name);
			if (!component) {
				return { error: `"${name}" is not a component. Components: ${COMPONENT_NAMES}.` };
			}
			out.push(JSON.stringify(uiComponentSchema(component)));
		}
		return { text: out.join('\n') };
	}
	const category = typeof args.category === 'string' ? args.category.trim().toLowerCase() : undefined;
	return {
		text: [
			uiCatalogText(category),
			'',
			'A component is written flat: { "type": ..., "id": ..., <props>, "children": [...] }. Props marked * are required.',
			'ui_components { "component": "activity" } gives a component\'s full schema and an example; { "recipe": "deployment" } a whole composed interface.',
		].join('\n'),
	};
}

//#endregion
