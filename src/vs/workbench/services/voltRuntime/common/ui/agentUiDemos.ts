/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { UI_ACTIVITY_TOOL_NAME, UI_AWAIT_TOOL_NAME, UI_RENDER_TOOL_NAME, UI_UPDATE_TOOL_NAME } from './agentUiTools.js';

/**
 * Five workflows played through the agent UI tools exactly as an agent would call them: every
 * step below is a ui_render, ui_update, ui_activity or ui_await call with the arguments an agent
 * sends, and what the user clicks comes back as the text ui_await answers. The work itself (a
 * disk scan, a deploy, a test run, a render) is simulated with made-up numbers; nothing on the
 * machine is read or changed. The demo page (agentUiDemoPage.ts) and the tests run these.
 */

export interface IUiDemoEvent {
	readonly surface: string;
	readonly id: string;
	readonly component: string;
	readonly event: string;
	readonly value?: unknown;
}

export interface IUiDemoDriver {
	/** Calls a ui_* tool; rejects with the tool's error. */
	call(name: string, args: Record<string, unknown>): Promise<string>;
	/** Simulated work. Rejects when the demo is stopped. */
	sleep(ms: number): Promise<void>;
	/** A line of the agent's own reply text between surfaces. */
	say(text: string): void;
	/** A real image file the demo may show, when the host can make one. */
	asset(name: string): Promise<string | undefined>;
}

export interface IUiDemo {
	readonly id: string;
	readonly title: string;
	readonly prompt: string;
	run(driver: IUiDemoDriver): Promise<void>;
}

/** What ui_await answered, read back the way an agent reads it. */
export function parseUiDemoEvents(text: string): IUiDemoEvent[] {
	const events: IUiDemoEvent[] = [];
	for (const line of text.split('\n')) {
		const match = /surface=(\S+) id=(\S+) component=(\S+) event=(\S+)(?: value=(.*))?$/.exec(line);
		if (match) {
			let value: unknown;
			try {
				value = match[5] === undefined ? undefined : JSON.parse(match[5]);
			} catch {
				value = match[5];
			}
			events.push({ surface: match[1], id: match[2], component: match[3], event: match[4], ...(value !== undefined ? { value } : {}) });
		}
	}
	return events;
}

const render = (driver: IUiDemoDriver, id: string, title: string, tree: Record<string, unknown>) => driver.call(UI_RENDER_TOOL_NAME, { id, title, tree });
const update = (driver: IUiDemoDriver, ...ops: Record<string, unknown>[]) => driver.call(UI_UPDATE_TOOL_NAME, { ops });
const activity = (driver: IUiDemoDriver, args: Record<string, unknown>) => driver.call(UI_ACTIVITY_TOOL_NAME, args);
/** What the user did since the last look, without waiting. */
const poll = async (driver: IUiDemoDriver) => parseUiDemoEvents(await driver.call(UI_AWAIT_TOOL_NAME, { wait: false }));
/** Waits for the user, as an agent does: ui_await again while it answers STILL WAITING. */
async function user(driver: IUiDemoDriver): Promise<IUiDemoEvent[]> {
	for (; ;) {
		const events = parseUiDemoEvents(await driver.call(UI_AWAIT_TOOL_NAME, {}));
		if (events.length) {
			return events;
		}
		await driver.sleep(0);
	}
}

const GB = 1024 * 1024 * 1024;

//#region Disk

interface ICleanup { readonly id: string; readonly title: string; readonly detail: string; readonly gb: number; readonly path: string; readonly icon: string }

const CLEANUPS: readonly ICleanup[] = [
	{ id: 'derived', title: 'Xcode DerivedData', detail: 'Build products; rebuilt on the next build', gb: 36.1, path: '~/Library/Developer/Xcode/DerivedData', icon: 'tools' },
	{ id: 'docker', title: 'Unused Docker images', detail: '14 images, none used in 30 days', gb: 9.4, path: '~/Library/Containers/com.docker.docker/Data', icon: 'package' },
	{ id: 'simulators', title: 'Old iOS simulators', detail: 'Runtimes for iOS 15 and 16', gb: 7.8, path: '~/Library/Developer/CoreSimulator/Devices', icon: 'device-mobile' },
	{ id: 'node', title: 'node_modules in archived projects', detail: '23 folders in ~/code/archive, untouched for 8 months', gb: 5.2, path: '~/code/archive/**/node_modules', icon: 'folder-library' },
	{ id: 'caches', title: 'Package manager caches', detail: 'npm, pnpm and Homebrew downloads', gb: 3.6, path: '~/Library/Caches/{npm,pnpm,Homebrew}', icon: 'archive' },
	{ id: 'trash', title: 'Trash', detail: '412 items', gb: 2.1, path: '~/.Trash', icon: 'trash' },
];

const gb = (value: number) => `${value.toFixed(1)} GB`;

function cleanupItems(done: ReadonlySet<string>): Record<string, unknown>[] {
	const largest = CLEANUPS[0].gb;
	return CLEANUPS.map(item => ({
		id: item.id, title: item.title, detail: item.detail, value: gb(item.gb), meter: Math.round(item.gb / largest * 100), icon: item.icon,
		...(done.has(item.id) ? { done: true } : { actions: [{ id: 'clean', label: 'Clean' }] }),
	}));
}

async function disk(driver: IUiDemoDriver): Promise<void> {
	driver.say('I\'ll scan the startup volume and show what is using space.');
	await render(driver, 'disk', 'Disk analysis', {
		type: 'stack', id: 'disk-root', children: [
			{ type: 'activity', id: 'scan', title: 'Scanning Macintosh HD', icon: 'search', state: 'running', steps: ['Read volumes', 'Measure folders', 'Find reclaimable space'], current: 1, note: 'APFS container disk3' },
		],
	});
	await driver.sleep(900);
	await activity(driver, { id: 'scan', current: 2, percent: 8, note: '/Applications', log: ['$ du -sk /Applications ~/Library ~/code ~/Movies', '96.2G  /Applications'] });
	const measured: [string, number, string][] = [['~/Library', 38, '142.4G  ~/Library'], ['~/code', 64, '58.0G   ~/code'], ['~/Movies', 86, '88.3G   ~/Movies'], ['/System', 100, '61.1G   /System']];
	for (const [folder, percent, line] of measured) {
		await driver.sleep(650);
		await activity(driver, { id: 'scan', percent, note: folder, log: line });
	}
	await activity(driver, { id: 'scan', current: 3, note: 'Matching known caches and build products' });
	await driver.sleep(900);
	const total = CLEANUPS.reduce((sum, item) => sum + item.gb, 0);
	await activity(driver, { id: 'scan', state: 'completed', summary: '184,220 files in 4 folders' });
	await update(driver, {
		op: 'append', id: 'disk-root', children: [
			{ type: 'breakdown', id: 'usage', title: 'Macintosh HD', unit: 'GB', total: 500, rest: 'Free', segments: [{ label: 'Developer', value: 142 }, { label: 'Apps', value: 96 }, { label: 'Media', value: 88 }, { label: 'System', value: 61 }] },
			{
				type: 'grid', columns: 3, children: [
					{ type: 'stat', id: 'used', label: 'Used', value: '387', unit: 'GB', detail: '77% of 500 GB' },
					{ type: 'stat', id: 'free', label: 'Free', value: '113', unit: 'GB' },
					{ type: 'stat', id: 'reclaim', label: 'Reclaimable', value: total.toFixed(1), unit: 'GB', tone: 'success', detail: `${CLEANUPS.length} recommendations` },
				],
			},
			{
				type: 'section', id: 'largest', title: 'Largest folders and files', detail: '8 over 2 GB', collapsed: true, children: [{
					type: 'table', id: 'folders', shown: 8,
					columns: [{ key: 'path', label: 'Path', format: 'code', width: 4 }, { key: 'size', label: 'Size', format: 'bytes', align: 'right' }, { key: 'used', label: 'Last used', width: 2 }],
					rows: [
						{ path: '~/Library/Developer/Xcode/DerivedData', size: 36.1 * GB, used: '3 weeks ago' },
						{ path: '~/Movies/Screen Recordings', size: 31.4 * GB, used: 'yesterday' },
						{ path: '/Applications/Xcode.app', size: 17.9 * GB, used: 'today' },
						{ path: '~/Library/Containers/com.docker.docker', size: 15.2 * GB, used: 'today' },
						{ path: '~/Movies/Final Cut Backups', size: 12.8 * GB, used: '5 months ago' },
						{ path: '~/Library/Developer/CoreSimulator', size: 11.6 * GB, used: '2 months ago' },
						{ path: '~/code/archive', size: 9.3 * GB, used: '8 months ago' },
						{ path: '~/Downloads/ubuntu-24.04.iso', size: 5.7 * GB, used: '1 year ago' },
					],
				}],
			},
			{ type: 'text', id: 'recommend-title', variant: 'title', text: 'Safe to clean' },
			{ type: 'list', id: 'cleanup', select: 'multiple', submit_label: 'Clean Selected', selected: ['derived', 'docker', 'caches'], items: cleanupItems(new Set()) },
		],
	});
	driver.say('Six things can go without losing work. Tick what you want removed, or clean one at a time. Nothing is deleted until you confirm.');

	const done = new Set<string>();
	for (; done.size < CLEANUPS.length;) {
		const event = (await user(driver)).find(item => item.id === 'cleanup' || item.id === 'confirm');
		if (!event || event.id !== 'cleanup') {
			continue;
		}
		const wanted = (event.event === 'select' ? event.value as string[] : [(event.value as { item: string }).item]).filter(id => !done.has(id));
		const chosen = CLEANUPS.filter(item => wanted.includes(item.id));
		if (!chosen.length) {
			continue;
		}
		const size = chosen.reduce((sum, item) => sum + item.gb, 0);
		await update(driver, {
			op: 'append', id: 'disk-root', children: [{
				type: 'approval', id: 'confirm', destructive: true, approve_label: 'Delete', deny_label: 'Keep Everything',
				title: `Delete ${chosen.length} ${chosen.length === 1 ? 'item' : 'items'} (${gb(size)})?`,
				detail: 'These are removed for good, not moved to the Trash.', items: chosen.map(item => item.path),
			}],
		});
		const decision = (await user(driver)).find(item => item.id === 'confirm');
		if (decision?.event !== 'approve') {
			await update(driver, { op: 'replace', id: 'confirm', node: { type: 'callout', id: 'kept', tone: 'neutral', icon: 'circle-slash', text: 'Nothing was deleted.' } });
			await driver.sleep(1200);
			await update(driver, { op: 'remove', id: 'kept' }, { op: 'replace', id: 'cleanup', node: { type: 'list', select: 'multiple', submit_label: 'Clean Selected', items: cleanupItems(done) } });
			continue;
		}
		await update(driver, { op: 'replace', id: 'confirm', node: { type: 'activity', id: 'clean', title: `Cleaning ${chosen.length} ${chosen.length === 1 ? 'item' : 'items'}`, icon: 'trash', steps: chosen.map(item => item.title), current: 1, percent: 0 } });
		for (let i = 0; i < chosen.length; i++) {
			await activity(driver, { id: 'clean', current: i + 1, percent: Math.round(i / chosen.length * 100), note: chosen[i].path, log: `rm -rf ${chosen[i].path}` });
			await driver.sleep(800);
			done.add(chosen[i].id);
			await update(driver, { id: 'cleanup', items: cleanupItems(done) });
		}
		const freed = CLEANUPS.filter(item => done.has(item.id)).reduce((sum, item) => sum + item.gb, 0);
		await activity(driver, { id: 'clean', state: 'completed', summary: `${gb(size)} freed` });
		await update(driver,
			{ id: 'free', value: (113 + freed).toFixed(1), delta: `+${freed.toFixed(1)} GB`, tone: 'success' },
			{ id: 'used', value: (387 - freed).toFixed(1), detail: `${Math.round((387 - freed) / 5)}% of 500 GB` },
			{ id: 'reclaim', value: (total - freed).toFixed(1), detail: `${CLEANUPS.length - done.size} left` },
			{ id: 'usage', segments: [{ label: 'Developer', value: Math.max(60, 142 - freed) }, { label: 'Apps', value: 96 }, { label: 'Media', value: 88 }, { label: 'System', value: 61 }] },
			{
				op: 'replace', id: 'clean', node: {
					type: 'stack', id: `report-${done.size}`, gap: 'tight', children: [
						{ type: 'text', variant: 'title', text: 'Cleanup report' },
						{ type: 'compare', items: [{ label: 'Free space', before: '113.0 GB', after: gb(113 + freed), delta: `+${gb(freed)}`, tone: 'success' }, { label: 'Used', before: '387.0 GB', after: gb(387 - freed) }, { label: 'Items removed', before: '0', after: String(done.size) }] },
					],
				},
			},
			{ op: 'replace', id: 'cleanup', node: { type: 'list', select: 'multiple', submit_label: 'Clean Selected', items: cleanupItems(done) } },
		);
		driver.say(`Done: ${gb(freed)} freed so far.`);
	}
}

//#endregion

//#region Deployment

const BUILD_LOG = ['> acme-web@2.14.0 build', '> vite build', 'vite v7.1.2 building for production...', 'transforming (412) src/main.tsx', 'rendering chunks (38)...', 'dist/assets/index-BdK2x9.js   412.81 kB | gzip: 128.40 kB', 'dist/assets/vendor-Q1mz0c.js  188.02 kB | gzip:  61.77 kB', 'built in 14.21s'];

async function deploy(driver: IUiDemoDriver): Promise<void> {
	driver.say('Here is what would go out. Pick where it goes.');
	await render(driver, 'deploy', 'Production deployment', {
		type: 'stack', id: 'deploy-root', children: [
			{ type: 'keyvalue', id: 'env', columns: 2, items: [{ label: 'Project', value: 'acme-web' }, { label: 'Branch', value: 'main', mono: true }, { label: 'Commit', value: 'a41c9e2', mono: true, copy: true }, { label: 'Author', value: 'Leul A.' }, { label: 'Region', value: 'fra1' }, { label: 'Runtime', value: 'Node 22' }] },
			{ type: 'choice', id: 'target', title: 'Deploy to', value: ['production'], submit_label: 'Continue', options: [{ id: 'staging', label: 'Staging', detail: 'staging.acme.dev, no approval needed', icon: 'beaker' }, { id: 'production', label: 'Production', detail: 'app.acme.dev, replaces the live site', icon: 'globe' }] },
			{ type: 'toggle', id: 'flaky', label: 'Demo: fail the first health check', detail: 'Shows the failed state and Retry', value: false },
		],
	});
	let failFirst = false;
	let target = 'production';
	for (; ;) {
		const events = await user(driver);
		const flip = events.filter(event => event.id === 'flaky').pop();
		if (flip) {
			failFirst = flip.value === true;
		}
		const picked = events.find(event => event.id === 'target');
		if (picked) {
			target = (picked.value as string[])[0];
			break;
		}
	}
	const host = target === 'production' ? 'app.acme.dev' : 'staging.acme.dev';
	if (target === 'production') {
		await update(driver, { op: 'remove', id: 'flaky' }, {
			op: 'append', id: 'deploy-root', children: [{
				type: 'approval', id: 'go', title: 'Deploy main (a41c9e2) to production?', detail: 'This replaces the live site for every user. The previous deployment stays available for rollback.',
				items: ['app.acme.dev  <-  main@a41c9e2', '3 database migrations pending: none'], require_text: 'production', approve_label: 'Deploy',
			}],
		});
		const decision = (await user(driver)).find(event => event.id === 'go');
		if (decision?.event !== 'approve') {
			await update(driver, { op: 'append', id: 'deploy-root', children: [{ type: 'callout', tone: 'neutral', icon: 'circle-slash', text: 'Deployment declined. Nothing was built or published.' }] });
			driver.say('Understood, nothing was deployed.');
			return;
		}
	} else {
		await update(driver, { op: 'remove', id: 'flaky' });
	}

	const steps = ['Prepare deployment', 'Build application', 'Run tests', 'Upload artifacts', 'Deploy infrastructure', 'Verify deployment'];
	await activity(driver, { id: 'deploying', parent: 'deploy-root', title: `Deploying to ${target}`, icon: 'rocket', cancellable: true, retryable: true, steps, current: 1, note: 'Resolving build settings', log: `Deploying acme-web to ${host} (fra1)` });
	const cancelled = async (): Promise<boolean> => {
		if ((await poll(driver)).some(event => event.id === 'deploying' && event.event === 'cancel')) {
			await activity(driver, { id: 'deploying', state: 'cancelled', summary: 'Stopped before anything went live', log: 'Cancelled by the user. The live site was not changed.' });
			driver.say('Cancelled. The live site was not touched.');
			return true;
		}
		return false;
	};
	await driver.sleep(900);
	if (await cancelled()) {
		return;
	}
	await activity(driver, { id: 'deploying', current: 2, note: 'vite build', log: BUILD_LOG.slice(0, 3) });
	for (let i = 3; i < BUILD_LOG.length; i++) {
		await driver.sleep(500);
		await activity(driver, { id: 'deploying', percent: Math.round(i / BUILD_LOG.length * 40), note: i < 5 ? 'Bundling 412 modules' : 'Writing chunks', log: BUILD_LOG[i] });
		if (await cancelled()) {
			return;
		}
	}
	await activity(driver, {
		id: 'deploying', current: 3, percent: 42, note: '0 of 640 tests',
		children: [{ type: 'breakdown', id: 'deploy-tests', title: 'Tests', unit: 'tests', total: 640, rest: 'Not run', segments: [{ label: 'Passed', value: 0, tone: 'success' }, { label: 'Failed', value: 0, tone: 'danger' }, { label: 'Skipped', value: 0, tone: 'neutral' }] }],
	});
	for (const ran of [160, 320, 480, 640]) {
		await driver.sleep(550);
		await update(driver,
			{ id: 'deploying', percent: 42 + Math.round(ran / 640 * 18), note: `${ran} of 640 tests`, log: `PASS  ${ran} tests` },
			{ id: 'deploy-tests', segments: [{ label: 'Passed', value: ran - Math.min(5, Math.round(ran / 128)), tone: 'success' }, { label: 'Failed', value: 0, tone: 'danger' }, { label: 'Skipped', value: Math.min(5, Math.round(ran / 128)), tone: 'neutral' }] });
		if (await cancelled()) {
			return;
		}
	}
	await activity(driver, { id: 'deploying', current: 4, percent: 62, note: '0 of 74 files', children: [{ type: 'progress', id: 'upload', label: 'Uploading artifacts', value: 0, detail: '0 of 74 files' }] });
	for (const sent of [18, 41, 60, 74]) {
		await driver.sleep(500);
		await update(driver, { id: 'upload', value: Math.round(sent / 74 * 100), detail: `${sent} of 74 files \u00b7 ${(sent * 0.41).toFixed(1)} MB`, eta: Math.round((74 - sent) / 20) }, { id: 'deploying', percent: 62 + Math.round(sent / 74 * 16), note: `${sent} of 74 files` });
		if (await cancelled()) {
			return;
		}
	}
	await activity(driver, { id: 'deploying', current: 5, percent: 82, note: 'Promoting build to fra1', log: ['Uploaded 74 files (30.4 MB)', 'Provisioning 2 functions, 1 edge config'], children: [] });
	await driver.sleep(1100);
	await activity(driver, { id: 'deploying', current: 6, percent: 94, note: `GET https://${host}/healthz`, log: `Checking https://${host}/healthz` });
	await driver.sleep(900);
	if (failFirst) {
		await activity(driver, { id: 'deploying', state: 'failed', note: 'Health check returned 503', log: ['healthz: 503 Service Unavailable (attempt 3 of 3)', 'Traffic stays on the previous deployment.'] });
		driver.say('The new build did not pass its health check, so traffic stayed on the previous deployment. You can retry.');
		for (; ;) {
			if ((await user(driver)).some(event => event.id === 'deploying' && event.event === 'retry')) {
				break;
			}
		}
		await activity(driver, { id: 'deploying', state: 'running', current: 6, percent: 94, note: 'Checking again', log: 'Retrying health check' });
		await driver.sleep(1200);
	}
	await activity(driver, {
		id: 'deploying', state: 'completed', summary: `https://${host}`, log: ['healthz: 200 OK in 84 ms', `Live at https://${host}`],
		children: [
			{ type: 'keyvalue', columns: 2, items: [{ label: 'URL', value: `https://${host}`, href: `https://${host}`, copy: true }, { label: 'Deployment', value: 'dpl_8Hq2Lm', mono: true, copy: true }, { label: 'Build', value: '14.2s' }, { label: 'Tests', value: '635 passed, 5 skipped', tone: 'success' }] },
			{ type: 'row', children: [{ type: 'button', id: 'open-site', label: 'Open Site', href: `https://${host}`, variant: 'primary', icon: 'link-external' }, { type: 'button', id: 'rollback', label: 'Roll Back', action: 'rollback', icon: 'history' }] },
		],
	});
	driver.say(`Deployed. ${host} is serving a41c9e2.`);
	for (; ;) {
		if (!(await user(driver)).some(event => event.id === 'rollback')) {
			continue;
		}
		await update(driver, { op: 'append', id: 'deploy-root', children: [{ type: 'approval', id: 'undo', title: `Roll ${host} back to the previous deployment?`, detail: 'Traffic moves back to dpl_7Tg1Kd (main@9c02f1b).', approve_label: 'Roll Back' }] });
		const decision = (await user(driver)).find(event => event.id === 'undo');
		if (decision?.event === 'approve') {
			await update(driver, { op: 'replace', id: 'undo', node: { type: 'activity', id: 'rolling', title: 'Rolling back', icon: 'history', note: 'Moving traffic to dpl_7Tg1Kd' } }, { id: 'rollback', state: 'busy' });
			await driver.sleep(1400);
			await update(driver, { id: 'rolling', state: 'completed', summary: 'Serving main@9c02f1b' }, { id: 'rollback', state: 'done', disabled: true });
			driver.say('Rolled back.');
			return;
		}
		await update(driver, { op: 'remove', id: 'undo' }, { id: 'rollback', state: 'idle' });
	}
}

//#endregion

//#region Tests

interface IFailure { readonly id: string; readonly title: string; readonly detail: string; readonly file: string; readonly fix: string }

const FAILURES: readonly IFailure[] = [
	{ id: 'cart', title: 'cart > applies a discount code', detail: 'expected 90, received 100 (src/cart.test.ts:42)', file: 'src/cart.ts', fix: 'Discount was applied after tax' },
	{ id: 'tax', title: 'tax > rounds half cents up', detail: 'expected 1.13, received 1.12 (src/tax.test.ts:18)', file: 'src/tax.ts', fix: 'Math.floor replaced with a half-up round' },
	{ id: 'session', title: 'session > expires after 30 minutes', detail: 'timed out after 5000 ms (src/session.test.ts:77)', file: 'src/session.ts', fix: 'Timer compared seconds with milliseconds' },
];

const counts = (passed: number, failed: number, skipped: number) => [{ label: 'Passed', value: passed, tone: 'success' }, { label: 'Failed', value: failed, tone: 'danger' }, { label: 'Skipped', value: skipped, tone: 'neutral' }];

async function tests(driver: IUiDemoDriver): Promise<void> {
	driver.say('Which suites should I run?');
	await render(driver, 'tests', 'Test run', {
		type: 'stack', id: 'tests-root', children: [
			{ type: 'choice', id: 'suites', title: 'Suites to run', multiple: true, value: ['unit', 'integration'], submit_label: 'Run Tests', options: [{ id: 'unit', label: 'Unit', detail: '486 tests, about 20s', icon: 'beaker' }, { id: 'integration', label: 'Integration', detail: '154 tests, about 45s', icon: 'plug' }, { id: 'e2e', label: 'End to end', detail: '38 tests, about 4 min', icon: 'browser' }] },
		],
	});
	for (; ;) {
		if ((await user(driver)).some(event => event.id === 'suites')) {
			break;
		}
	}
	const total = 640;
	await update(driver, {
		op: 'append', id: 'tests-root', children: [
			{ type: 'activity', id: 'run', title: 'Running tests', icon: 'beaker', cancellable: true, percent: 0, note: `0 of ${total}` },
			{ type: 'breakdown', id: 'results', unit: 'tests', total, rest: 'Not run', segments: counts(0, 0, 0) },
			{ type: 'section', id: 'output', title: 'Output', detail: 'vitest run', collapsed: false, children: [{ type: 'log', id: 'test-log', variant: 'terminal', title: 'npx vitest run', rows: 7, lines: [' RUN  v3.2.4 /Users/you/code/shop', ''] }] },
		],
	});
	const files = ['src/price.test.ts (48)', 'src/cart.test.ts (61)', 'src/tax.test.ts (37)', 'src/catalog.test.ts (112)', 'src/session.test.ts (44)', 'src/checkout.test.ts (96)', 'src/api/orders.test.ts (154)', 'src/ui/format.test.ts (88)'];
	const failAt: Record<number, IFailure> = { 1: FAILURES[0], 2: FAILURES[1], 4: FAILURES[2] };
	let ran = 0;
	let failed = 0;
	for (let i = 0; i < files.length; i++) {
		await driver.sleep(520);
		if ((await poll(driver)).some(event => event.id === 'run' && event.event === 'cancel')) {
			await activity(driver, { id: 'run', state: 'cancelled', summary: `Stopped at ${ran} of ${total}` });
			driver.say('Stopped the run.');
			return;
		}
		ran = Math.round((i + 1) / files.length * total);
		const failure = failAt[i];
		failed += failure ? 1 : 0;
		const skipped = Math.min(5, i);
		await update(driver,
			{ id: 'run', percent: Math.round(ran / total * 100), note: `${ran} of ${total}`, eta: Math.round((files.length - i - 1) * 0.6) },
			{ id: 'results', segments: counts(ran - failed - skipped, failed, skipped) },
			{ op: 'log', id: 'test-log', lines: failure ? [` FAIL  ${files[i]}`, `   x ${failure.title}`, `     ${failure.detail}`] : [` PASS  ${files[i]}`] });
	}
	await update(driver,
		{ id: 'run', state: 'failed', summary: `${failed} failed, ${total - failed - 5} passed, 5 skipped`, note: `${failed} tests failed` },
		{ op: 'log', id: 'test-log', lines: ['', ` Test Files  3 failed | 5 passed (8)`, `      Tests  ${failed} failed | ${total - failed - 5} passed | 5 skipped (${total})`] },
		{ id: 'output', collapsed: true },
		{ op: 'append', id: 'tests-root', children: [{ type: 'list', id: 'failures', items: FAILURES.map(item => ({ id: item.id, title: item.title, detail: item.detail, tone: 'danger', icon: 'error', badge: item.file })) }] });
	driver.say('Three tests fail. I\'ll fix them one at a time.');
	await activity(driver, { id: 'fix', parent: 'tests-root', title: 'Fixing 3 failing tests', icon: 'wrench', steps: FAILURES.map(item => item.file), current: 1 });
	const fixed = new Set<string>();
	for (let i = 0; i < FAILURES.length; i++) {
		await activity(driver, { id: 'fix', current: i + 1, note: 'Reading the failing assertion' });
		await driver.sleep(700);
		await activity(driver, { id: 'fix', note: FAILURES[i].fix });
		await driver.sleep(800);
		fixed.add(FAILURES[i].id);
		await update(driver, { id: 'failures', items: FAILURES.map(item => fixed.has(item.id) ? { id: item.id, title: item.title, detail: item.fix, done: true, badge: item.file } : { id: item.id, title: item.title, detail: item.detail, tone: 'danger', icon: 'error', badge: item.file }) });
	}
	await activity(driver, { id: 'fix', state: 'completed', summary: '3 files changed' });
	await activity(driver, { id: 'rerun', parent: 'tests-root', title: 'Running the tests again', icon: 'beaker', percent: 0, note: `0 of ${total}` });
	for (const part of [0.25, 0.5, 0.75, 1]) {
		await driver.sleep(500);
		const now = Math.round(total * part);
		await update(driver, { id: 'rerun', percent: Math.round(part * 100), note: `${now} of ${total}` }, { id: 'results', segments: counts(Math.max(0, now - 5), 0, Math.min(5, now)) }, { op: 'log', id: 'test-log', lines: ` PASS  rerun ${now}/${total}` });
	}
	await update(driver,
		{ id: 'rerun', state: 'completed', summary: `${total - 5} passed, 5 skipped` },
		{
			op: 'append', id: 'tests-root', children: [
				{ type: 'grid', columns: 4, children: [{ type: 'stat', label: 'Passed', value: String(total - 5), tone: 'success', delta: '+3' }, { type: 'stat', label: 'Failed', value: '0', delta: '-3' }, { type: 'stat', label: 'Skipped', value: '5' }, { type: 'stat', label: 'Duration', value: '18.4', unit: 's' }] },
				{ type: 'callout', tone: 'success', icon: 'check', title: 'All tests pass', text: 'Fixed src/cart.ts, src/tax.ts and src/session.ts. The 5 skipped tests are marked todo in the suite.' },
			],
		});
	driver.say('All green.');
}

//#endregion

//#region Video

async function video(driver: IUiDemoDriver): Promise<void> {
	driver.say('These are the settings I\'d use for a 4K export. Change what you like.');
	await render(driver, 'export', 'Video export', {
		type: 'stack', id: 'export-root', children: [
			{ type: 'keyvalue', columns: 2, items: [{ label: 'Source', value: 'promo-final.voltstudio', mono: true }, { label: 'Duration', value: '01:12' }, { label: 'Timeline', value: '1920 x 1080, 30 fps' }, { label: 'Audio', value: 'Stereo, 48 kHz' }] },
			{
				type: 'form', id: 'settings', title: 'Export settings', submit_label: 'Export', fields: [
					{ id: 'resolution', label: 'Resolution', kind: 'select', value: '2160p', options: [{ id: '1080p', label: '1080p', detail: '1920 x 1080' }, { id: '1440p', label: '1440p', detail: '2560 x 1440' }, { id: '2160p', label: '4K', detail: '3840 x 2160' }] },
					{ id: 'codec', label: 'Format', kind: 'select', value: 'h265', options: [{ id: 'h264', label: 'H.264 (.mp4)', detail: 'Plays everywhere' }, { id: 'h265', label: 'HEVC (.mp4)', detail: 'Half the size at the same quality' }, { id: 'prores', label: 'ProRes 422 (.mov)', detail: 'For further editing' }] },
					{ id: 'fps', label: 'Frame rate', kind: 'number', value: 30, unit: 'fps', min: 12, max: 120, required: true },
					{ id: 'bitrate', label: 'Bitrate', kind: 'number', value: 45, unit: 'Mbps', min: 4, max: 200, detail: 'YouTube suggests 35 to 45 for 4K' },
					{ id: 'audio', label: 'Include audio', kind: 'toggle', value: true },
				],
			},
		],
	});
	let settings: Record<string, unknown> = {};
	for (; ;) {
		const sent = (await user(driver)).find(event => event.id === 'settings' && event.event === 'submit');
		if (sent) {
			settings = sent.value as Record<string, unknown>;
			break;
		}
	}
	const fps = Number(settings.fps) || 30;
	const frames = 72 * fps;
	const size = settings.resolution === '1080p' ? '1920 x 1080' : settings.resolution === '1440p' ? '2560 x 1440' : '3840 x 2160';
	const ext = settings.codec === 'prores' ? 'mov' : 'mp4';
	const stages = ['Decode source', 'Render frames', 'Encode video', ...(settings.audio === false ? [] : ['Mux audio'])];
	await update(driver, {
		op: 'append', id: 'export-root', children: [
			{ type: 'activity', id: 'render', title: `Rendering ${size}`, icon: 'device-camera-video', cancellable: true, steps: stages, current: 1, percent: 0, note: 'Opening promo-final.voltstudio' },
			{ type: 'grid', id: 'render-stats', columns: 4, children: [{ type: 'stat', id: 'st-frames', label: 'Frames', value: '0', detail: `of ${frames.toLocaleString()}` }, { type: 'stat', id: 'st-speed', label: 'Speed', value: '0', unit: 'fps' }, { type: 'stat', id: 'st-size', label: 'Output', value: '0', unit: 'MB' }, { type: 'stat', id: 'st-dropped', label: 'Dropped', value: '0', tone: 'success' }] },
		],
	});
	await driver.sleep(800);
	await activity(driver, { id: 'render', current: 2 });
	const megabytes = (Number(settings.bitrate) || 45) * 72 / 8;
	for (let step = 1; step <= 10; step++) {
		await driver.sleep(480);
		if ((await poll(driver)).some(event => event.id === 'render' && event.event === 'cancel')) {
			await activity(driver, { id: 'render', state: 'cancelled', summary: 'Partial file removed' });
			driver.say('Export cancelled; the partial file was removed.');
			return;
		}
		const frame = Math.round(frames * step / 10);
		const speed = 10.8 + (step % 3) * 0.9;
		await update(driver,
			{ id: 'render', current: step > 7 ? 3 : 2, percent: step * 9, eta: Math.round((frames - frame) / speed / 6), note: `frame ${frame.toLocaleString()} of ${frames.toLocaleString()}` },
			{ id: 'st-frames', value: frame.toLocaleString() }, { id: 'st-speed', value: speed.toFixed(1) }, { id: 'st-size', value: Math.round(megabytes * step / 10).toLocaleString() });
	}
	if (settings.audio !== false) {
		await activity(driver, { id: 'render', current: stages.length, percent: 96, note: 'AAC 320 kbps' });
		await driver.sleep(700);
	}
	const path = await driver.asset('promo-4k-poster.png');
	const output = `~/Movies/Volt Exports/promo-4k.${ext}`;
	await activity(driver, {
		id: 'render', state: 'completed', summary: `promo-4k.${ext}`,
		children: [
			...(path ? [{ type: 'media', path, caption: `Poster frame at 00:04 \u00b7 ${size}` }] : []),
			{ type: 'keyvalue', columns: 2, items: [{ label: 'Output', value: output, mono: true, copy: true }, { label: 'Size', value: `${Math.round(megabytes)} MB` }, { label: 'Video', value: `${size}, ${fps} fps, ${String(settings.codec ?? 'h265').toUpperCase()}` }, { label: 'Audio', value: settings.audio === false ? 'None' : 'AAC, stereo, 48 kHz' }] },
			...(path ? [{ type: 'file', path, label: 'promo-4k-poster.png', detail: 'Poster frame' }] : []),
		],
	});
	await update(driver, { op: 'remove', id: 'render-stats' });
	driver.say(`Exported to ${output}.`);
}

//#endregion

//#region Automation

async function automation(driver: IUiDemoDriver): Promise<void> {
	driver.say('Let\'s set it up. What should start it?');
	await render(driver, 'automation', 'Morning project check', {
		type: 'stack', id: 'auto-root', children: [
			{ type: 'choice', id: 'trigger', title: 'Trigger', value: ['schedule'], submit_label: 'Continue', options: [{ id: 'schedule', label: 'On a schedule', detail: 'At a set time on the days you pick', icon: 'calendar' }, { id: 'push', label: 'When main changes', detail: 'After each push to the default branch', icon: 'git-commit' }, { id: 'pr', label: 'When a pull request opens', detail: 'Checks the branch before review', icon: 'git-pull-request' }] },
		],
	});
	let trigger = 'schedule';
	for (; ;) {
		const picked = (await user(driver)).find(event => event.id === 'trigger');
		if (picked) {
			trigger = (picked.value as string[])[0];
			break;
		}
	}
	await update(driver, {
		op: 'append', id: 'auto-root', children: [{
			type: 'form', id: 'schedule', title: trigger === 'schedule' ? 'Schedule and conditions' : 'Conditions', submit_label: 'Review', fields: [
				...(trigger === 'schedule' ? [
					{ id: 'time', label: 'Time', kind: 'time', value: '08:30', required: true },
					{ id: 'days', label: 'Days', kind: 'select', value: 'weekdays', options: [{ id: 'daily', label: 'Every day' }, { id: 'weekdays', label: 'Weekdays' }, { id: 'monday', label: 'Mondays' }] },
				] : []),
				{ id: 'checks', label: 'What to check', kind: 'select', value: 'full', options: [{ id: 'full', label: 'Tests, lint and outdated packages' }, { id: 'tests', label: 'Tests only' }, { id: 'deps', label: 'Outdated and vulnerable packages' }] },
				{ id: 'only_changes', label: 'Only when there are new commits', kind: 'toggle', value: true, detail: 'Skips the run on quiet days' },
				{ id: 'notify', label: 'Notify me only when something fails', kind: 'toggle', value: true },
			],
		}],
	});
	let config: Record<string, unknown> = {};
	for (; ;) {
		const sent = (await user(driver)).find(event => event.id === 'schedule' && event.event === 'submit');
		if (sent) {
			config = sent.value as Record<string, unknown>;
			break;
		}
	}
	const days = config.days === 'daily' ? 'every day' : config.days === 'monday' ? 'every Monday' : 'weekdays';
	const when = trigger === 'schedule' ? `${days} at ${config.time ?? '08:30'}` : trigger === 'push' ? 'after each push to main' : 'when a pull request opens';
	const commands = config.checks === 'tests' ? ['npm test'] : config.checks === 'deps' ? ['npm outdated', 'npm audit'] : ['npm test', 'npm run lint', 'npm outdated'];
	await update(driver, {
		op: 'append', id: 'auto-root', children: [{
			type: 'approval', id: 'create', title: 'Create "Morning project check"?', approve_label: 'Create Automation', deny_label: 'Not Now',
			detail: `Runs ${when} in this project${config.only_changes ? ', only when there are new commits' : ''}. It can do what is listed here and nothing else.`,
			items: ['Read files in this project', ...commands.map(command => `Run: ${command}`), config.notify ? 'Notify you when a check fails' : 'Notify you after every run'],
			children: [{ type: 'keyvalue', columns: 2, items: [{ label: 'Trigger', value: when }, { label: 'Model', value: 'Same as this chat' }, { label: 'Sandbox', value: 'Read-only, no network', tone: 'success' }, { label: 'Runs as', value: 'A new chat in this project' }] }],
		}],
	});
	const decision = (await user(driver)).find(event => event.id === 'create');
	if (decision?.event !== 'approve') {
		await update(driver, { op: 'append', id: 'auto-root', children: [{ type: 'callout', tone: 'neutral', icon: 'circle-slash', text: 'Not created. Your choices above are kept if you change your mind.' }] });
		driver.say('No automation was created.');
		return;
	}
	await activity(driver, { id: 'creating', parent: 'auto-root', title: 'Creating automation', icon: 'zap', note: 'Saving the schedule' });
	await driver.sleep(900);
	await activity(driver, { id: 'creating', state: 'completed', summary: 'Morning project check' });
	await update(driver, {
		op: 'replace', id: 'creating', node: {
			type: 'stack', id: 'created', gap: 'tight', children: [
				{ type: 'callout', tone: 'success', icon: 'check', title: 'Automation created', text: `"Morning project check" runs ${when}.` },
				{ type: 'keyvalue', id: 'next', columns: 2, items: [{ label: 'Next run', value: trigger === 'schedule' ? `Tomorrow at ${config.time ?? '08:30'}` : 'On the next event' }, { label: 'Last run', value: 'Never' }, { label: 'Checks', value: commands.join(', '), mono: true }, { label: 'Status', value: 'Enabled', tone: 'success' }] },
				{ type: 'row', align: 'between', children: [{ type: 'toggle', id: 'enabled', label: 'Enabled', value: true }, { type: 'button', id: 'run-now', label: 'Run Now', action: 'run', icon: 'play' }] },
			],
		},
	});
	driver.say('It is set up. You can pause it or run it once now.');
	for (; ;) {
		for (const event of await user(driver)) {
			if (event.id === 'enabled') {
				await update(driver, { id: 'next', items: [{ label: 'Next run', value: event.value ? (trigger === 'schedule' ? `Tomorrow at ${config.time ?? '08:30'}` : 'On the next event') : 'Paused' }, { label: 'Last run', value: 'Never' }, { label: 'Checks', value: commands.join(', '), mono: true }, { label: 'Status', value: event.value ? 'Enabled' : 'Paused', tone: event.value ? 'success' : 'warning' }] });
			} else if (event.id === 'run-now') {
				await activity(driver, { id: 'first-run', parent: 'created', title: 'Running "Morning project check"', icon: 'play', steps: commands, current: 1 });
				for (let i = 0; i < commands.length; i++) {
					await activity(driver, { id: 'first-run', current: i + 1, log: `$ ${commands[i]}` });
					await driver.sleep(800);
				}
				await activity(driver, { id: 'first-run', state: 'completed', summary: 'All checks passed' });
				await update(driver, { id: 'run-now', state: 'done', disabled: true });
				return;
			}
		}
	}
}

//#endregion

export const UI_DEMOS: readonly IUiDemo[] = [
	{ id: 'disk', title: 'Disk analysis', prompt: 'Analyze my disk and tell me what I can clean.', run: disk },
	{ id: 'deploy', title: 'Production deployment', prompt: 'Deploy this project to production.', run: deploy },
	{ id: 'tests', title: 'Test execution', prompt: 'Run the test suite and fix the failing tests.', run: tests },
	{ id: 'video', title: 'Video rendering', prompt: 'Export this video in 4K.', run: video },
	{ id: 'automation', title: 'Automation', prompt: 'Create an automation that checks my project every morning.', run: automation },
];
