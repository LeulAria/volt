/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Agent UI: the components an agent may compose into an interface inside its reply (ui_render),
 * each with a typed schema Volt checks before anything is drawn. An agent names components and
 * fills their props; it never sends markup or script. The window owns drawing and interaction
 * (contrib/voltAgent/browser/agentUi), this file owns what a valid component is.
 *
 * A node is written flat: `{ "type": "stat", "id": "free", "label": "Free", "value": "212 GB" }`,
 * with `children` on the components that take them.
 */

export type UiCategory = 'layout' | 'content' | 'progress' | 'data' | 'actions' | 'media';

export const UI_CATEGORIES: readonly { readonly id: UiCategory; readonly label: string }[] = [
	{ id: 'layout', label: 'Layout' },
	{ id: 'content', label: 'Text and facts' },
	{ id: 'progress', label: 'Progress and execution' },
	{ id: 'data', label: 'Data and analysis' },
	{ id: 'actions', label: 'Actions and approvals' },
	{ id: 'media', label: 'Media and files' },
];

/** The lifecycle of a piece of work the agent shows (`activity`, `status`). */
export const UI_ACTIVITY_STATES = ['queued', 'preparing', 'running', 'waiting_input', 'awaiting_approval', 'paused', 'completed', 'failed', 'cancelled'] as const;
export type UiActivityState = typeof UI_ACTIVITY_STATES[number];

export const UI_STEP_STATES = ['pending', 'running', 'done', 'failed', 'skipped'] as const;
export type UiStepState = typeof UI_STEP_STATES[number];

export const UI_TONES = ['neutral', 'info', 'success', 'warning', 'danger', 'accent'] as const;
export type UiTone = typeof UI_TONES[number];

/** Words agents use for a state, read as the one Volt draws. */
const ENUM_ALIASES: Readonly<Record<string, string>> = {
	success: 'completed', succeeded: 'completed', complete: 'completed', finished: 'completed', done: 'completed', ok: 'completed',
	error: 'failed', errored: 'failed', failure: 'failed',
	canceled: 'cancelled', aborted: 'cancelled', stopped: 'cancelled',
	in_progress: 'running', active: 'running', working: 'running', started: 'running',
	pending: 'queued', waiting: 'waiting_input', needs_input: 'waiting_input', input: 'waiting_input',
	approval: 'awaiting_approval', needs_approval: 'awaiting_approval', starting: 'preparing',
};
const STEP_ALIASES: Readonly<Record<string, string>> = {
	completed: 'done', complete: 'done', success: 'done', passed: 'done', ok: 'done', finished: 'done',
	in_progress: 'running', active: 'running', current: 'running', working: 'running',
	error: 'failed', failure: 'failed', queued: 'pending', waiting: 'pending', todo: 'pending', skip: 'skipped',
};
const TONE_ALIASES: Readonly<Record<string, string>> = {
	error: 'danger', red: 'danger', destructive: 'danger', critical: 'danger', bad: 'danger',
	green: 'success', good: 'success', ok: 'success', positive: 'success',
	yellow: 'warning', orange: 'warning', warn: 'warning', caution: 'warning',
	blue: 'info', muted: 'neutral', default: 'neutral', gray: 'neutral', grey: 'neutral', primary: 'accent',
};

//#region Prop specs

export type UiPropSpec =
	| { readonly kind: 'string'; readonly description: string; readonly required?: boolean; readonly max?: number }
	| { readonly kind: 'number'; readonly description: string; readonly required?: boolean; readonly min?: number; readonly max?: number }
	| { readonly kind: 'boolean'; readonly description: string; readonly required?: boolean }
	| { readonly kind: 'enum'; readonly description: string; readonly required?: boolean; readonly values: readonly string[]; readonly aliases?: Readonly<Record<string, string>> }
	| { readonly kind: 'list'; readonly description: string; readonly required?: boolean; readonly of: UiPropSpec; readonly max: number }
	/** `primary`: the field a bare string stands for (`"Build"` for `{ "label": "Build" }`). */
	| { readonly kind: 'object'; readonly description: string; readonly required?: boolean; readonly fields: Readonly<Record<string, UiPropSpec>>; readonly primary?: string }
	/** A string, a number or a boolean, kept as given (a table cell, a form value). */
	| { readonly kind: 'scalar'; readonly description: string; readonly required?: boolean }
	/** A record of scalars (a table row). */
	| { readonly kind: 'record'; readonly description: string; readonly required?: boolean }
	/** Plain JSON handed to another Volt engine that checks it itself (a chart spec). */
	| { readonly kind: 'json'; readonly description: string; readonly required?: boolean };

const str = (description: string, max = 200, required = false): UiPropSpec => ({ kind: 'string', description, max, ...(required ? { required } : {}) });
const req = (description: string, max = 200): UiPropSpec => str(description, max, true);
const num = (description: string, min?: number, max?: number): UiPropSpec => ({ kind: 'number', description, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
const bool = (description: string): UiPropSpec => ({ kind: 'boolean', description });
const oneOf = (description: string, values: readonly string[], aliases?: Readonly<Record<string, string>>, required = false): UiPropSpec => ({ kind: 'enum', description, values, ...(aliases ? { aliases } : {}), ...(required ? { required } : {}) });
const list = (description: string, of: UiPropSpec, max: number, required = false): UiPropSpec => ({ kind: 'list', description, of, max, ...(required ? { required } : {}) });
const obj = (description: string, fields: Readonly<Record<string, UiPropSpec>>, primary?: string): UiPropSpec => ({ kind: 'object', description, fields, ...(primary ? { primary } : {}) });

const tone = (description = 'Color meaning.') => oneOf(description, UI_TONES, TONE_ALIASES);
const icon = () => str('A codicon name, e.g. "rocket", "database", "beaker", "trash", "cloud-upload".', 40);
const activityState = (required = false) => oneOf('Where the work stands.', UI_ACTIVITY_STATES, ENUM_ALIASES, required);
const STEP = obj('A stage.', {
	label: req('A few words.', 80),
	state: oneOf('Set to override what `current` implies.', UI_STEP_STATES, STEP_ALIASES),
	detail: str('What happened or is happening in it.', 140),
	duration: str('How long it took, as text ("12s"). Volt times stages itself when `current` moves.', 20),
}, 'label');
const ACTION = obj('A button on the row.', {
	id: req('Comes back in the event.', 60),
	label: req('The button text.', 40),
	variant: oneOf('Look.', ['primary', 'secondary', 'ghost', 'danger']),
}, 'label');

//#endregion

//#region Components

export interface IUiNodeInput {
	readonly type: string;
	readonly id?: string;
	readonly children?: readonly IUiNodeInput[];
	readonly [prop: string]: unknown;
}

export interface IUiComponentSpec {
	readonly type: string;
	/** Raised when a prop changes meaning; a stored node keeps the version it was written with. */
	readonly version: number;
	readonly category: UiCategory;
	readonly summary: string;
	readonly props: Readonly<Record<string, UiPropSpec>>;
	/** Takes child components. */
	readonly children?: boolean;
	/** What the user can do with it, and what the agent then receives (ui_await). */
	readonly events?: Readonly<Record<string, string>>;
	/** Props only ui_update `log` grows; kept out of `set`. */
	readonly example: IUiNodeInput;
}

const COMPONENTS: readonly IUiComponentSpec[] = [
	// --- Layout ---
	{
		type: 'stack', version: 1, category: 'layout', children: true,
		summary: 'Children one under another. The usual root of a surface.',
		props: { gap: oneOf('Space between children.', ['tight', 'normal', 'loose']) },
		example: { type: 'stack', children: [{ type: 'text', variant: 'title', text: 'Disk usage' }, { type: 'text', text: '412 GB of 500 GB used' }] },
	},
	{
		type: 'row', version: 1, category: 'layout', children: true,
		summary: 'Children side by side, wrapping when the chat is narrow. Buttons, badges, stats.',
		props: { align: oneOf('How children sit across the row.', ['start', 'center', 'end', 'between']) },
		example: { type: 'row', children: [{ type: 'button', label: 'Deploy', action: 'deploy', variant: 'primary' }, { type: 'button', label: 'Cancel', action: 'cancel', variant: 'ghost' }] },
	},
	{
		type: 'grid', version: 1, category: 'layout', children: true,
		summary: 'Equal columns that reflow with the chat width. Stat cards, small panels.',
		props: { columns: num('Columns when there is room (2 to 4).', 2, 4) },
		example: { type: 'grid', columns: 3, children: [{ type: 'stat', label: 'Passed', value: '212', tone: 'success' }, { type: 'stat', label: 'Failed', value: '3', tone: 'danger' }, { type: 'stat', label: 'Skipped', value: '5' }] },
	},
	{
		type: 'section', version: 1, category: 'layout', children: true,
		summary: 'A titled group the user can fold. Detail that should not be open by default goes in a collapsed one.',
		props: {
			title: req('The heading.', 80),
			detail: str('Muted text beside the title (a count, a total).', 80),
			icon: icon(),
			collapsed: bool('Starts folded.'),
		},
		example: { type: 'section', title: 'Largest folders', detail: '8 over 1 GB', collapsed: true, children: [{ type: 'text', text: '...' }] },
	},
	{
		type: 'divider', version: 1, category: 'layout',
		summary: 'A hairline between groups.',
		props: {},
		example: { type: 'divider' },
	},
	// --- Content ---
	{
		type: 'text', version: 1, category: 'content',
		summary: 'A line or paragraph of plain text.',
		props: {
			text: req('The text. Plain: no markdown or markup.', 2000),
			variant: oneOf('title: a heading. muted: secondary. caption: small. code: monospace.', ['title', 'body', 'muted', 'caption', 'code']),
			tone: tone(),
		},
		example: { type: 'text', variant: 'muted', text: 'Scanned 184,220 files in 6.2s' },
	},
	{
		type: 'badge', version: 1, category: 'content',
		summary: 'A small label: an environment, a branch, a result.',
		props: { label: req('One to three words.', 40), tone: tone(), icon: icon() },
		example: { type: 'badge', label: 'production', tone: 'warning', icon: 'globe' },
	},
	{
		type: 'keyvalue', version: 1, category: 'content',
		summary: 'Label and value pairs: environment, configuration, export settings, a summary of facts.',
		props: {
			items: list('The pairs.', obj('A pair.', {
				label: req('What it is.', 60),
				value: req('Its value.', 400),
				tone: tone(),
				mono: bool('Draw the value in the code font (a path, a hash, a URL).'),
				copy: bool('Offer to copy the value.'),
				href: str('Opens when the value is clicked: an http(s) URL or a file path.', 600),
			}), 40, true),
			columns: num('Unset or 2: a grid of cells, label above value. 1: one pair per line, for long values.', 1, 2),
		},
		example: { type: 'keyvalue', items: [{ label: 'Environment', value: 'production' }, { label: 'Commit', value: 'a41c9e2', mono: true, copy: true }, { label: 'URL', value: 'https://app.example.com', href: 'https://app.example.com' }] },
	},
	{
		type: 'callout', version: 1, category: 'content', children: true,
		summary: 'A note that stands out: a recommendation, a warning, a result. Children (buttons) sit under its text.',
		props: { title: str('Short heading.', 100), text: req('The note.', 800), tone: tone(), icon: icon() },
		example: { type: 'callout', tone: 'info', title: 'Recommendation', text: 'Xcode DerivedData is safe to delete; it is rebuilt on the next build.' },
	},
	{
		type: 'code', version: 1, category: 'content',
		summary: 'A block of code or command output that does not change. For output that streams use `log`.',
		props: { text: req('The code.', 20000), title: str('What it is (a file name, a command).', 120), language: str('Language id, for the label.', 30) },
		example: { type: 'code', title: 'vercel.json', language: 'json', text: '{ "regions": ["fra1"] }' },
	},
	// --- Progress and execution ---
	{
		type: 'activity', version: 1, category: 'progress', children: true,
		summary: 'A piece of work with a lifecycle: a compact row (icon, title, state, time) that opens into stages, a live log and its children. Several can run at once, each updated by its id.',
		props: {
			title: req('What is being done, e.g. "Deploying to production".', 100),
			state: activityState(),
			icon: icon(),
			note: str('What is happening now, a few words.', 140),
			percent: num('How far along, 0 to 100, when known.', 0, 100),
			eta: num('Seconds left, when the estimate is reliable.', 0),
			steps: list('Its stages in order.', STEP, 20),
			current: num('The stage it is on, from 1. Stages before it show as done.', 0),
			lines: list('Log lines so far. Add more with the `log` op.', str('A line.', 2000), 2000),
			expanded: bool('Open or folded. Unset: open while live when it has stages, folded once completed.'),
			cancellable: bool('Shows Cancel while live. The click arrives as a `cancel` event; cancelling is the agent\'s to do.'),
			retryable: bool('Shows Retry once failed or cancelled. The click arrives as a `retry` event.'),
			background: bool('The work goes on after the turn ends (a watched job, a timer), so the row stays live then.'),
			summary: str('One line shown beside the title once it ends (a URL, a count).', 200),
		},
		events: {
			cancel: 'The user pressed Cancel. Nothing was stopped: stop the work, then set state "cancelled".',
			retry: 'The user pressed Retry on a failed or cancelled activity.',
			continue: 'The user pressed Continue on an activity that was live when its turn ended.',
		},
		example: {
			type: 'activity', id: 'deploy', title: 'Deploying to production', icon: 'rocket', state: 'running', cancellable: true,
			steps: ['Prepare', 'Build', 'Run tests', 'Upload', 'Verify'], current: 2, note: 'Bundling 412 modules',
		},
	},
	{
		type: 'progress', version: 1, category: 'progress',
		summary: 'A progress bar with a label. Without `value` it shows that work is going on, not how far.',
		props: {
			label: str('What is progressing.', 100),
			value: num('0 to 100.', 0, 100),
			detail: str('Beside the percentage, e.g. "frame 2,140 of 9,000".', 100),
			eta: num('Seconds left, when the estimate is reliable.', 0),
			tone: tone(),
		},
		example: { type: 'progress', id: 'upload', label: 'Uploading artifacts', value: 42, detail: '31 of 74 files' },
	},
	{
		type: 'steps', version: 1, category: 'progress',
		summary: 'A timeline of stages with a state each (a pipeline, a checklist).',
		props: {
			items: list('The stages.', STEP, 30, true),
			current: num('The stage in progress, from 1; earlier ones show as done. Leave out when every item has its own `state`.', 0),
		},
		example: { type: 'steps', id: 'ci', items: [{ label: 'Lint', state: 'done', duration: '8s' }, { label: 'Unit tests', state: 'running', detail: '212 of 640' }, { label: 'E2E', state: 'pending' }] },
	},
	{
		type: 'status', version: 1, category: 'progress',
		summary: 'One compact line: a state mark, a label, a detail. A service, a job, a check.',
		props: { label: req('What it is.', 100), state: activityState(true), detail: str('Muted text after the label.', 140) },
		example: { type: 'status', id: 'api', label: 'api.example.com', state: 'completed', detail: '200 in 84 ms' },
	},
	{
		type: 'log', version: 1, category: 'progress',
		summary: 'Output that streams: build logs, test output, a terminal. Append with ui_update `{ "op": "log", "id": ..., "lines": [...] }`; it follows the newest line.',
		props: {
			title: str('What is logging (a command).', 120),
			lines: list('Lines so far.', str('A line.', 2000), 2000),
			variant: oneOf('terminal: a command\'s output on the terminal surface.', ['log', 'terminal']),
			rows: num('Lines shown before it scrolls (4 to 24).', 4, 24),
		},
		example: { type: 'log', id: 'build-log', title: 'npm run build', variant: 'terminal', lines: ['> vite build', 'transforming (412) src/main.ts'] },
	},
	// --- Data and analysis ---
	{
		type: 'stat', version: 1, category: 'data',
		summary: 'One number that matters, with its label. Put several in a `grid` or `row`.',
		props: {
			label: req('What is measured.', 60),
			value: req('The number as text, e.g. "412", "38.2".', 40),
			unit: str('After the value, small: "GB", "ms", "%".', 12),
			delta: str('The change, e.g. "+12%", "-3.1 GB".', 30),
			detail: str('A muted line under the value.', 100),
			tone: tone('Colors the value.'),
			icon: icon(),
		},
		example: { type: 'stat', label: 'Reclaimable', value: '48.2', unit: 'GB', tone: 'success', detail: '6 recommendations' },
	},
	{
		type: 'breakdown', version: 1, category: 'data',
		summary: 'Parts of a whole as one segmented bar with a legend: storage by kind, tests by result, time by stage.',
		props: {
			title: str('What is broken down.', 100),
			segments: list('The parts, largest first reads best.', obj('A part.', {
				label: req('Its name.', 60),
				value: { kind: 'number', description: 'Its size, in the same unit as the others.', required: true, min: 0 },
				display: str('How the value reads, e.g. "182 GB". Unset: the number and `unit`.', 30),
				tone: tone('A meaning color; unset parts take chart colors in order.'),
			}), 12, true),
			total: num('The whole, when the parts do not add up to it (free space is what is left).', 0),
			unit: str('After numbers: "GB", "tests".', 12),
			rest: str('The name of what is left of `total`, e.g. "Free".', 40),
		},
		example: { type: 'breakdown', title: 'Macintosh HD', unit: 'GB', total: 500, rest: 'Free', segments: [{ label: 'Apps', value: 96 }, { label: 'Developer', value: 142 }, { label: 'Media', value: 88 }, { label: 'System', value: 61 }] },
	},
	{
		type: 'chart', version: 1, category: 'data',
		summary: 'A native Volt chart from a render_chart spec (line, area, bar, stacked, donut, treemap, heatmap, scatter, ranked). The same spec render_chart takes.',
		props: { spec: { kind: 'json', description: 'The chart spec, as render_chart takes it: { "type": "bar", "title": ..., "x": [...], "series": [{ "name": ..., "data": [...] }] }.', required: true } },
		example: { type: 'chart', spec: { type: 'treemap', title: 'Disk by folder', unit: 'GB', data: [{ name: 'Developer', value: 142 }, { name: 'Apps', value: 96 }] } },
	},
	{
		type: 'table', version: 1, category: 'data',
		summary: 'Rows and columns: files and folders, tests, packages, services. Rows can carry buttons.',
		props: {
			columns: list('The columns.', obj('A column.', {
				key: req('The field of each row it shows.', 40),
				label: req('Its heading.', 40),
				align: oneOf('Numbers read best right-aligned.', ['left', 'right']),
				format: oneOf('How values are written: bytes (1536 as "1.5 KB"), number (grouped), percent, duration (ms as "1m 4s"), code (monospace).', ['text', 'bytes', 'number', 'percent', 'duration', 'code']),
				width: num('Share of the width (1 to 6); unset columns share evenly.', 1, 6),
			}), 8, true),
			rows: list('The rows: objects keyed by the columns\' `key`. A row may have an `id`.', { kind: 'record', description: 'A row.' }, 500, true),
			actions: list('Buttons at the end of every row.', ACTION, 3),
			shown: num('Rows shown before the table scrolls (3 to 16).', 3, 16),
		},
		events: { action: 'The user pressed a row\'s button: `value` has the `action` id and the row (`row` index from 0, `id` when the row has one).' },
		example: {
			type: 'table', id: 'folders',
			columns: [{ key: 'path', label: 'Folder', format: 'code', width: 3 }, { key: 'size', label: 'Size', format: 'bytes', align: 'right' }, { key: 'age', label: 'Last used' }],
			rows: [{ id: 'dd', path: '~/Library/Developer/Xcode/DerivedData', size: 38654705664, age: '3 weeks ago' }, { id: 'nm', path: '~/code/old-app/node_modules', size: 2147483648, age: '8 months ago' }],
			actions: [{ id: 'clean', label: 'Clean' }],
		},
	},
	{
		type: 'list', version: 1, category: 'data',
		summary: 'Items with a title, a detail and a value each: recommendations, findings, ranked results, queue entries, history. An item can carry a meter and buttons, and the list can be selectable.',
		props: {
			items: list('The items.', obj('An item.', {
				id: str('Comes back in events. Unset: its position.', 60),
				title: req('The main line.', 140),
				detail: str('A muted second line.', 240),
				value: str('At the end of the row: a size, a count, a time.', 40),
				meter: num('A thin bar under the row, 0 to 100 (its share of the largest).', 0, 100),
				tone: tone('Colors the icon and the meter.'),
				icon: icon(),
				badge: str('A small label after the title.', 30),
				actions: list('Buttons on the row.', ACTION, 2),
				done: bool('Its action was carried out: the row reads as finished and its buttons go.'),
			}, 'title'), 200, true),
			ranked: bool('Number the items.'),
			select: oneOf('Lets the user tick items; the picked ids arrive as a `select` event when they press the list\'s button.', ['none', 'multiple']),
			submit_label: str('The button under a selectable list, e.g. "Clean Selected".', 40),
			selected: list('Item ids ticked to begin with.', str('An item id.', 60), 200),
			shown: num('Rows shown before the list scrolls (3 to 14).', 3, 14),
		},
		events: {
			action: 'The user pressed an item\'s button: `value` is { item, action }.',
			select: 'The user confirmed a selection: `value` is the list of item ids.',
		},
		example: {
			type: 'list', id: 'cleanup', select: 'multiple', submit_label: 'Clean Selected', selected: ['derived'],
			items: [
				{ id: 'derived', title: 'Xcode DerivedData', detail: 'Rebuilt on the next build', value: '36 GB', meter: 100, icon: 'tools' },
				{ id: 'docker', title: 'Unused Docker images', detail: '14 images, none used in 30 days', value: '9.4 GB', meter: 26, icon: 'package' },
			],
		},
	},
	{
		type: 'compare', version: 1, category: 'data',
		summary: 'Before and after, side by side: a cleanup, an optimization, a fix.',
		props: {
			before_label: str('Heading of the first column. Default "Before".', 30),
			after_label: str('Heading of the second column. Default "After".', 30),
			items: list('What is compared.', obj('A measure.', {
				label: req('What is measured.', 60),
				before: req('Its value before.', 40),
				after: req('Its value after.', 40),
				delta: str('The change, e.g. "-48 GB".', 30),
				tone: tone('Colors the change: success for an improvement, danger for a regression.'),
			}), 12, true),
		},
		example: { type: 'compare', items: [{ label: 'Free space', before: '38 GB', after: '86 GB', delta: '+48 GB', tone: 'success' }, { label: 'Largest folder', before: '36 GB', after: '4.1 GB' }] },
	},
	// --- Actions and approvals ---
	{
		type: 'button', version: 1, category: 'actions',
		summary: 'A button. Pressing it only tells the agent (a `press` event); what happens next is the agent\'s to do.',
		props: {
			label: req('One to three words, a verb first.', 40),
			action: str('What the press is called in the event. Unset: the button\'s id.', 60),
			variant: oneOf('primary: the main action, one per group. danger: destructive.', ['primary', 'secondary', 'ghost', 'danger']),
			icon: icon(),
			state: oneOf('busy: the agent is acting on it. done / failed: how that ended. Set it back to idle to allow another press.', ['idle', 'busy', 'done', 'failed']),
			disabled: bool('Cannot be pressed.'),
			href: str('Opens an http(s) URL or a file path instead of sending an event.', 600),
		},
		events: { press: 'The user pressed it. The button shows as busy until the agent sets its `state`.' },
		example: { type: 'button', id: 'rollback', label: 'Roll Back', action: 'rollback', variant: 'secondary', icon: 'history' },
	},
	{
		type: 'approval', version: 1, category: 'actions', children: true,
		summary: 'Asks the user to approve or decline something consequential before the agent does it. Showing it runs nothing; only the user\'s click decides, once. Children show what is being approved.',
		props: {
			title: req('What is being asked, e.g. "Delete 6 folders (48.2 GB)?".', 140),
			detail: str('What will happen and what cannot be undone.', 600),
			items: list('The exact things affected, one per line (paths, services).', str('A thing.', 300), 30),
			destructive: bool('Data is deleted or cannot be brought back: the approve button is red.'),
			require_text: str('The user must type this word before approving (e.g. "delete", the environment name).', 40),
			approve_label: str('Default "Approve".', 30),
			deny_label: str('Default "Decline".', 30),
			state: oneOf('withdrawn: the question no longer applies; its buttons go.', ['pending', 'withdrawn']),
		},
		events: {
			approve: 'The user approved. Only then may the agent carry it out.',
			deny: 'The user declined. Do not carry it out.',
		},
		example: {
			type: 'approval', id: 'confirm-clean', title: 'Delete 2 folders (45.4 GB)?', destructive: true, approve_label: 'Delete',
			detail: 'These are moved to nowhere: they cannot be restored.', items: ['~/Library/Developer/Xcode/DerivedData', '~/Library/Caches/com.docker.docker'],
		},
	},
	{
		type: 'choice', version: 1, category: 'actions',
		summary: 'Options the user picks from: an environment, which tests to run, a trigger. One or several.',
		props: {
			title: str('The question.', 140),
			detail: str('What the answer decides, a sentence under the question.', 400),
			options: list('What can be picked.', obj('An option.', {
				id: req('Comes back in the event.', 60),
				label: req('Its name.', 80),
				detail: str('What picking it means.', 200),
				icon: icon(),
			}, 'label'), 12, true),
			multiple: bool('Several can be picked.'),
			value: list('Option ids picked to begin with.', str('An option id.', 60), 12),
			submit_label: str('Default "Continue".', 30),
		},
		events: { select: 'The user confirmed: `value` is the list of picked option ids.' },
		example: { type: 'choice', id: 'env', title: 'Deploy to', options: [{ id: 'staging', label: 'Staging', detail: 'staging.example.com' }, { id: 'production', label: 'Production', detail: 'app.example.com' }], value: ['staging'] },
	},
	{
		type: 'toggle', version: 1, category: 'actions',
		summary: 'A switch for one setting. Each flip arrives as a `toggle` event.',
		props: { label: req('What it turns on.', 100), detail: str('What on means.', 200), value: bool('On to begin with.'), disabled: bool('Cannot be changed.') },
		events: { toggle: 'The user flipped it: `value` is true or false.' },
		example: { type: 'toggle', id: 'notify', label: 'Notify me when it fails', value: true },
	},
	{
		type: 'form', version: 1, category: 'actions',
		summary: 'Fields the user fills and submits together: export settings, a schedule, configuration.',
		props: {
			title: str('What is being set up.', 140),
			fields: list('The fields.', obj('A field.', {
				id: req('Its key in the submitted values.', 60),
				label: req('Its name.', 80),
				kind: oneOf('text, number, select (pick one of `options`), toggle, time (HH:MM).', ['text', 'number', 'select', 'toggle', 'time'], undefined, true),
				value: { kind: 'scalar', description: 'What it starts with.' },
				options: list('For select: what can be picked.', obj('An option.', { id: req('Its value.', 60), label: req('Its name.', 80), detail: str('What it means.', 160) }, 'label'), 30),
				placeholder: str('Shown while a text field is empty.', 80),
				detail: str('A hint under the label.', 160),
				unit: str('After a number: "fps", "Mbps".', 12),
				min: num('Smallest number allowed.'),
				max: num('Largest number allowed.'),
				required: bool('Must be filled to submit.'),
			}), 16, true),
			submit_label: str('Default "Save".', 30),
			cancel_label: str('Shows a second button that sends `cancel`.', 30),
		},
		events: {
			submit: 'The user submitted: `value` is an object of field id to value.',
			cancel: 'The user pressed the cancel button.',
		},
		example: {
			type: 'form', id: 'export', title: 'Export settings', submit_label: 'Export',
			fields: [
				{ id: 'resolution', label: 'Resolution', kind: 'select', value: '2160p', options: [{ id: '1080p', label: '1080p' }, { id: '2160p', label: '4K (2160p)' }] },
				{ id: 'fps', label: 'Frame rate', kind: 'number', value: 30, unit: 'fps', min: 1, max: 120 },
				{ id: 'audio', label: 'Include audio', kind: 'toggle', value: true },
			],
		},
	},
	// --- Media and files ---
	{
		type: 'media', version: 1, category: 'media',
		summary: 'A preview of an image, a video, an audio file or a PDF in the chat\'s workspace: a render, an export, a generated image, a report. A PDF shows as a card that opens it in Volt\'s PDF tab.',
		props: {
			path: req('The file, absolute or relative to the chat\'s folder.', 600),
			kind: oneOf('Unset: by the file\'s extension.', ['image', 'video', 'audio', 'pdf']),
			caption: str('Under the preview.', 200),
		},
		example: { type: 'media', path: 'renders/promo-4k.mp4', caption: 'promo-4k.mp4, 3840 x 2160, 01:12' },
	},
	{
		type: 'gallery', version: 1, category: 'media',
		summary: 'Several images side by side, each opening larger on a click: generated or edited photos, screenshots, design variants, frames of a video.',
		props: {
			items: list('The images.', obj('An image.', {
				path: req('The image file, absolute or relative to the chat\'s folder.', 600),
				caption: str('Under the image: what it is, its size.', 140),
			}, 'path'), 12, true),
			columns: num('Images per row when there is room (1 to 4). Unset: as many as fit.', 1, 4),
		},
		example: { type: 'gallery', items: [{ path: 'public/hero-customer.webp', caption: 'Customer page hero, 1600 x 900' }, { path: 'public/hero-owner.webp', caption: 'Owner page hero, 1600 x 900' }] },
	},
	{
		type: 'file', version: 1, category: 'media',
		summary: 'A file or folder as a row that opens it: an output, a report, a config.',
		props: { path: req('The file or folder, absolute or relative to the chat\'s folder.', 600), label: str('Shown instead of the file name.', 100), detail: str('Muted text: a size, what it is.', 140) },
		example: { type: 'file', path: 'renders/promo-4k.mp4', detail: '1.8 GB' },
	},
];

const BY_TYPE: ReadonlyMap<string, IUiComponentSpec> = new Map(COMPONENTS.map(component => [component.type, component]));

/** Names agents reach for, read as the component Volt has. */
const TYPE_ALIASES: Readonly<Record<string, string>> = {
	column: 'stack', vstack: 'stack', container: 'stack', card: 'stack', group: 'stack',
	hstack: 'row', actions: 'row', buttons: 'row',
	stats: 'grid', metrics: 'grid',
	heading: 'text', paragraph: 'text', label: 'text', title: 'text',
	tag: 'badge', chip: 'badge', pill: 'badge',
	key_value: 'keyvalue', keyvalues: 'keyvalue', kv: 'keyvalue', facts: 'keyvalue', properties: 'keyvalue',
	alert: 'callout', note: 'callout', recommendation: 'callout', banner: 'callout',
	task: 'activity', job: 'activity', operation: 'activity',
	progress_bar: 'progress', progressbar: 'progress',
	timeline: 'steps', stepper: 'steps', stages: 'steps',
	logs: 'log', terminal: 'log', output: 'log',
	metric: 'stat', statistic: 'stat',
	storage: 'breakdown', segments: 'breakdown', meter: 'breakdown',
	ranked_list: 'list', recommendations: 'list',
	comparison: 'compare', before_after: 'compare',
	confirmation: 'approval', confirm: 'approval',
	choices: 'choice', options: 'choice', select: 'choice',
	switch: 'toggle', checkbox: 'toggle',
	image: 'media', video: 'media', audio: 'media', preview: 'media', pdf: 'media', document: 'media',
	images: 'gallery', photos: 'gallery', assets: 'gallery', screenshots: 'gallery',
};

export function uiComponents(): readonly IUiComponentSpec[] {
	return COMPONENTS;
}

export function uiComponent(type: string): IUiComponentSpec | undefined {
	const id = type.trim().toLowerCase().replace(/[\s-]+/g, '_');
	return BY_TYPE.get(id) ?? BY_TYPE.get(TYPE_ALIASES[id] ?? '');
}

//#endregion

//#region Validation

/** A surface holds this many components, this deep. */
export const MAX_UI_NODES = 400;
export const MAX_UI_DEPTH = 8;
/** Log lines kept per `log` or `activity`; older ones are dropped. */
export const MAX_UI_LOG_LINES = 2000;

/** A validated component, as stored and drawn. Children are ids into the surface's node map. */
export interface IUiNode {
	readonly id: string;
	readonly type: string;
	readonly v: number;
	readonly props: Readonly<Record<string, unknown>>;
	readonly children?: readonly string[];
	readonly meta?: IUiNodeMeta;
}

/** What Volt records about a node itself; never set by the agent. */
export interface IUiNodeMeta {
	/** An activity: when it first went live, when it ended, when its current stage began, how long each stage took (ms, by index). */
	readonly startedAt?: number;
	readonly endedAt?: number;
	readonly stepAt?: number;
	readonly took?: readonly (number | null)[];
	/** What the user asked of it that the agent has not answered yet. */
	readonly requested?: 'cancel' | 'retry' | 'continue';
	/** Its turn ended (or Volt restarted) while it was live: drawn still, with Continue. */
	readonly stalled?: boolean;
	/** Log lines dropped from the start, so line numbers stay true. */
	readonly dropped?: number;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/;
const RESERVED = new Set(['type', 'id', 'children', 'props', 'op', 'surface']);

function fail(path: string, message: string): { readonly error: string } {
	return { error: `${path}: ${message}` };
}

function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, Math.max(0, max - 3))}...` : text;
}

/** One prop's value as Volt stores it, or why it is not valid. */
export function checkProp(spec: UiPropSpec, value: unknown, path: string): { readonly value: unknown } | { readonly error: string } {
	switch (spec.kind) {
		case 'string': {
			if (typeof value === 'number' || typeof value === 'boolean') {
				value = String(value);
			}
			if (typeof value !== 'string') {
				return fail(path, 'expected text');
			}
			// Control characters (but tab and newline) never reach the DOM or a log.
			return { value: cut(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''), spec.max ?? 200) };
		}
		case 'number': {
			const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value.trim().replace(/%$/, '')) : value;
			if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
				return fail(path, 'expected a number');
			}
			return { value: Math.min(spec.max ?? Number.MAX_SAFE_INTEGER, Math.max(spec.min ?? -Number.MAX_SAFE_INTEGER, parsed)) };
		}
		case 'boolean':
			if (typeof value === 'boolean') {
				return { value };
			}
			if (value === 'true' || value === 'false') {
				return { value: value === 'true' };
			}
			return fail(path, 'expected true or false');
		case 'enum': {
			const raw = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
			const found = spec.values.includes(raw) ? raw : spec.aliases?.[raw];
			if (!found || !spec.values.includes(found)) {
				return fail(path, `expected one of ${spec.values.join(', ')}`);
			}
			return { value: found };
		}
		case 'scalar':
			if (typeof value === 'string') {
				return { value: cut(value, 2000) };
			}
			if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
				return { value };
			}
			return fail(path, 'expected text, a number or true/false');
		case 'record': {
			if (!value || typeof value !== 'object' || Array.isArray(value)) {
				return fail(path, 'expected an object');
			}
			const out: Record<string, unknown> = {};
			for (const [key, cell] of Object.entries(value).slice(0, 24)) {
				if (cell === null || cell === undefined) {
					continue;
				}
				const checked = checkProp({ kind: 'scalar', description: '' }, typeof cell === 'object' ? JSON.stringify(cell) : cell, `${path}.${key}`);
				if ('error' in checked) {
					return checked;
				}
				out[key] = checked.value;
			}
			return { value: out };
		}
		case 'json': {
			if (!value || typeof value !== 'object') {
				return fail(path, 'expected an object');
			}
			let text: string;
			try {
				text = JSON.stringify(value);
			} catch {
				return fail(path, 'is not plain JSON');
			}
			if (text.length > 200_000) {
				return fail(path, 'is too large');
			}
			return { value: JSON.parse(text) };
		}
		case 'list': {
			// One item given bare is a list of one.
			const items = Array.isArray(value) ? value : value === undefined || value === null ? undefined : [value];
			if (!items) {
				return fail(path, 'expected a list');
			}
			const out: unknown[] = [];
			for (let i = 0; i < Math.min(items.length, spec.max); i++) {
				const checked = checkProp(spec.of, items[i], `${path}[${i}]`);
				if ('error' in checked) {
					return checked;
				}
				out.push(checked.value);
			}
			return { value: out };
		}
		case 'object': {
			if (spec.primary && (typeof value === 'string' || typeof value === 'number')) {
				value = { [spec.primary]: value };
			}
			if (!value || typeof value !== 'object' || Array.isArray(value)) {
				return fail(path, 'expected an object');
			}
			const record = value as Record<string, unknown>;
			const out: Record<string, unknown> = {};
			for (const [key, field] of Object.entries(spec.fields)) {
				// `name` and `text` are what agents write where Volt says `label` or `title`.
				// An option or an action written without an id is known by its name.
				const given = record[key] ?? (key === 'label' ? record.name ?? record.title ?? record.text : key === 'title' ? record.label ?? record.name ?? record.text
					: key === 'id' && field.required ? (spec.fields.value ? undefined : record.value) ?? record.key ?? record.label ?? record.title ?? record.name : undefined);
				if (given === undefined || given === null) {
					if (field.required) {
						return fail(`${path}.${key}`, 'is required');
					}
					continue;
				}
				const checked = checkProp(field, given, `${path}.${key}`);
				if ('error' in checked) {
					return checked;
				}
				out[key] = checked.value;
			}
			return { value: out };
		}
	}
}

/** The props of `input` (flat, or under `props`), without the keys that are not props. */
function givenProps(input: Record<string, unknown>): Record<string, unknown> {
	const nested = input.props && typeof input.props === 'object' && !Array.isArray(input.props) ? input.props as Record<string, unknown> : {};
	const flat: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input)) {
		if (!RESERVED.has(key)) {
			flat[key] = value;
		}
	}
	return { ...nested, ...flat };
}

/**
 * A component's props as stored. `partial`: an update, where required props may be absent and
 * `null` removes a prop. Unknown props are left out and named in `ignored`.
 */
export function checkProps(component: IUiComponentSpec, given: Readonly<Record<string, unknown>>, path: string, partial: boolean, ignored: string[]): { readonly props: Record<string, unknown>; readonly removed: readonly string[] } | { readonly error: string } {
	const props: Record<string, unknown> = {};
	const removed: string[] = [];
	for (const [key, value] of Object.entries(given)) {
		const spec = component.props[key];
		if (!spec) {
			ignored.push(`${path}.${key}`);
			continue;
		}
		if (value === null || value === undefined) {
			if (partial && value === null) {
				if (spec.required) {
					return fail(`${path}.${key}`, 'is required and cannot be removed');
				}
				removed.push(key);
			}
			continue;
		}
		const checked = checkProp(spec, value, `${path}.${key}`);
		if ('error' in checked) {
			return checked;
		}
		props[key] = checked.value;
	}
	if (!partial) {
		for (const [key, spec] of Object.entries(component.props)) {
			if (spec.required && props[key] === undefined) {
				return fail(`${path}.${key}`, `is required (${spec.description})`);
			}
		}
	}
	return { props, removed };
}

export interface IUiTreeResult {
	readonly root: string;
	/** The tree's nodes, parents before children. */
	readonly nodes: readonly IUiNode[];
	/** Props that are not part of their component, left out. */
	readonly ignored: readonly string[];
}

/**
 * Checks a tree the agent sent and flattens it. `taken`: ids already used in the surface (a node
 * without an id gets a free one; a given id that is taken is an error). `room`: how many more
 * nodes the surface may hold.
 */
export function checkTree(input: unknown, taken: ReadonlySet<string>, room: number = MAX_UI_NODES, path = 'tree', depth = 1): IUiTreeResult | { readonly error: string } {
	const used = new Set(taken);
	const nodes: IUiNode[] = [];
	const ignored: string[] = [];
	const counters = new Map<string, number>();

	const visit = (raw: unknown, at: string, level: number): string | { readonly error: string } => {
		// A bare string among children is a line of text.
		if (typeof raw === 'string') {
			raw = { type: 'text', text: raw };
		}
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			return fail(at, 'expected a component object like { "type": "text", "text": "..." }');
		}
		const record = raw as Record<string, unknown>;
		const type = typeof record.type === 'string' ? record.type : typeof record.component === 'string' ? record.component : '';
		const component = uiComponent(type);
		if (!component) {
			return fail(`${at}.type`, type ? `"${type}" is not a component. Components: ${COMPONENTS.map(c => c.type).join(', ')}` : `is required. Components: ${COMPONENTS.map(c => c.type).join(', ')}`);
		}
		if (level > MAX_UI_DEPTH) {
			return fail(at, `is nested deeper than ${MAX_UI_DEPTH} levels`);
		}
		if (nodes.length >= room) {
			return fail(at, `the surface would hold more than ${MAX_UI_NODES} components`);
		}
		let id: string;
		if (record.id !== undefined && record.id !== null && record.id !== '') {
			id = String(record.id);
			if (!ID_RE.test(id)) {
				return fail(`${at}.id`, 'is letters, digits, "-", "_", "." or ":", up to 60 characters');
			}
			if (used.has(id)) {
				return fail(`${at}.id`, `"${id}" is already used in this surface`);
			}
		} else {
			let n = counters.get(component.type) ?? 0;
			do {
				id = `${component.type}-${++n}`;
			} while (used.has(id));
			counters.set(component.type, n);
		}
		used.add(id);
		const given = givenProps(record);
		delete given.component;
		const checked = checkProps(component, given, at, false, ignored);
		if ('error' in checked) {
			return checked;
		}
		const index = nodes.length;
		nodes.push({ id, type: component.type, v: component.version, props: checked.props });
		const rawChildren = record.children;
		if (rawChildren !== undefined && rawChildren !== null) {
			if (!component.children) {
				return fail(`${at}.children`, `${component.type} takes no children`);
			}
			if (!Array.isArray(rawChildren)) {
				return fail(`${at}.children`, 'expected a list of components');
			}
			const children: string[] = [];
			for (let i = 0; i < rawChildren.length; i++) {
				const child = visit(rawChildren[i], `${at}.children[${i}]`, level + 1);
				if (typeof child !== 'string') {
					return child;
				}
				children.push(child);
			}
			nodes[index] = { ...nodes[index], children };
		}
		return id;
	};

	const root = visit(input, path, depth);
	return typeof root === 'string' ? { root, nodes, ignored } : root;
}

//#endregion

//#region Discovery

function propSchema(spec: UiPropSpec): Record<string, unknown> {
	switch (spec.kind) {
		case 'string': return { type: 'string', description: spec.description, ...(spec.max ? { maxLength: spec.max } : {}) };
		case 'number': return { type: 'number', description: spec.description, ...(spec.min !== undefined ? { minimum: spec.min } : {}), ...(spec.max !== undefined ? { maximum: spec.max } : {}) };
		case 'boolean': return { type: 'boolean', description: spec.description };
		case 'enum': return { type: 'string', enum: spec.values, description: spec.description };
		case 'scalar': return { type: ['string', 'number', 'boolean'], description: spec.description };
		case 'record': return { type: 'object', description: spec.description };
		case 'json': return { type: 'object', description: spec.description };
		case 'list': return { type: 'array', description: spec.description, maxItems: spec.max, items: propSchema(spec.of) };
		case 'object': return {
			type: 'object', description: spec.description,
			properties: Object.fromEntries(Object.entries(spec.fields).map(([key, field]) => [key, propSchema(field)])),
			required: Object.entries(spec.fields).filter(([, field]) => field.required).map(([key]) => key),
		};
	}
}

/** A component's JSON schema, its events and an example: what ui_components answers for one component. */
export function uiComponentSchema(component: IUiComponentSpec): Record<string, unknown> {
	return {
		type: component.type,
		version: component.version,
		category: component.category,
		summary: component.summary,
		children: !!component.children,
		props: {
			type: 'object',
			properties: Object.fromEntries(Object.entries(component.props).map(([key, spec]) => [key, propSchema(spec)])),
			required: Object.entries(component.props).filter(([, spec]) => spec.required).map(([key]) => key),
		},
		...(component.events ? { events: component.events } : {}),
		example: component.example,
	};
}

/** The catalog as text: one line per component, by category. What ui_components answers with no arguments. */
export function uiCatalogText(category?: string): string {
	const lines: string[] = [];
	for (const group of UI_CATEGORIES) {
		if (category && group.id !== category) {
			continue;
		}
		lines.push(`${group.label}:`);
		for (const component of COMPONENTS.filter(item => item.category === group.id)) {
			const required = Object.entries(component.props).filter(([, spec]) => spec.required).map(([key]) => key);
			const optional = Object.keys(component.props).filter(key => !required.includes(key));
			const events = component.events ? ` Events: ${Object.keys(component.events).join(', ')}.` : '';
			lines.push(`- ${component.type}${component.children ? ' (children)' : ''}: ${component.summary} Props: ${[...required.map(key => `${key}*`), ...optional].join(', ') || 'none'}.${events}`);
		}
	}
	return lines.join('\n');
}

//#endregion
