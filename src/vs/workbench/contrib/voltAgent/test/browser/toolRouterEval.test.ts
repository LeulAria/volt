/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltHostToolInfo, VOLT_HOST_TOOLS } from '../../../../services/voltRuntime/common/hostTools.js';
import { CODE_INTELLIGENCE_TOOLS } from '../../../../services/voltRuntime/common/codeIntelligence.js';
import { DESKTOP_TOOLS } from '../../../../services/voltRuntime/common/desktopTools.js';
import { CAPTURE_TOOLS, DEVICE_TOOLS } from '../../../../services/voltRuntime/common/deviceTools.js';
import { IDE_TOOLS } from '../../../../services/voltRuntime/common/ide/ideTools.js';
import { PROGRESS_TOOLS } from '../../../../services/voltRuntime/common/jobs/agentProgress.js';
import { TIMER_TOOLS } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { JOB_WATCH_TOOLS } from '../../../../services/voltRuntime/common/jobs/jobWatch.js';
import { VOLT_MEMORY_TOOLS } from '../../../../services/voltRuntime/common/memory/voltMemory.js';
import { MOTION_TOOLS } from '../../../../services/voltRuntime/common/motion/motionTools.js';
import { AGENT_TASK_TOOLS } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { THREAD_TOOLS } from '../../../../services/voltRuntime/common/orchestration/agentThreadTools.js';
import { ORCHESTRA_TOOLS } from '../../../../services/voltRuntime/common/orchestration/orchestra.js';
import { PLAYGROUND_TOOLS } from '../../../../services/voltRuntime/common/playgroundTools.js';
import { STUDIO_TOOLS } from '../../../../services/voltRuntime/common/studio/studioTools.js';
import { TERMINAL_TOOLS } from '../../../../services/voltRuntime/common/terminalTools.js';
import { WATCHED_TASK_TOOLS } from '../../../../services/voltRuntime/common/terminals/watchedTasks.js';
import { MEDIA_INSPECT_TOOLS } from '../../../../services/voltRuntime/common/tools/mediaInspect.js';
import { VIDEO_EDIT_TOOLS } from '../../../../services/voltRuntime/common/tools/videoEdit.js';
import { UI_TOOLS } from '../../../../services/voltRuntime/common/ui/agentUiTools.js';
import { newLedger } from '../../../../services/voltRuntime/common/toolIntel/toolLedger.js';
import { slimTool } from '../../../../services/voltRuntime/common/toolIntel/toolListing.js';
import { catalogEntry, routeTools } from '../../../../services/voltRuntime/common/toolIntel/toolRouter.js';
import { OFFICE_TOOLS } from '../../browser/artifacts/agentOfficeTools.js';
import { AUTOMATION_TOOLS } from '../../browser/automations/automationService.js';
import { NOTE_TOOLS } from '../../browser/notes/notesAgentTools.js';
import { PULL_REQUEST_TOOLS } from '../../browser/pullRequests/agentPullRequestService.js';
import { SCRATCH_TOOLS } from '../../browser/scratchBoard/scratchAgentTools.js';
import { TRACKER_WRITE_TOOLS } from '../../browser/tickets/agentTrackerAutomation.js';
import { TICKET_TOOLS } from '../../browser/tickets/agentTicketService.js';
import { GALLERY_TOOLS } from '../../browser/visuals/agentGalleryTools.js';
import { VISUAL_TOOLS } from '../../browser/visuals/agentVisualTools.js';
import { CANVAS_TOOLS } from '../../browser/visuals/canvas/canvasTools.js';

const ALL: readonly IVoltHostToolInfo[] = [...new Map([
	VOLT_HOST_TOOLS, CODE_INTELLIGENCE_TOOLS, DESKTOP_TOOLS, CAPTURE_TOOLS, DEVICE_TOOLS, IDE_TOOLS, PROGRESS_TOOLS, TIMER_TOOLS, JOB_WATCH_TOOLS, VOLT_MEMORY_TOOLS, MOTION_TOOLS, AGENT_TASK_TOOLS as readonly IVoltHostToolInfo[], THREAD_TOOLS,
	ORCHESTRA_TOOLS, PLAYGROUND_TOOLS, STUDIO_TOOLS, TERMINAL_TOOLS, WATCHED_TASK_TOOLS, MEDIA_INSPECT_TOOLS, VIDEO_EDIT_TOOLS, UI_TOOLS, AUTOMATION_TOOLS, NOTE_TOOLS, PULL_REQUEST_TOOLS, SCRATCH_TOOLS, TRACKER_WRITE_TOOLS, TICKET_TOOLS, GALLERY_TOOLS, VISUAL_TOOLS, CANVAS_TOOLS, OFFICE_TOOLS,
].flat().map(tool => [tool.name, tool])).values()];

/** A task as someone would say it, and the tools that are right for it. */
type Case = readonly [string, ...string[]];

/** The router's words and jobs (toolJobs.ts) were written with these in sight. */
const TUNED: readonly Case[] = [
	['who calls this function', 'code_nav'], ['find where the class UserStore is declared', 'find_symbol'], ['search the code for a string', 'instant_grep'], ['find a file by part of its name', 'find_files'],
	['rename a symbol everywhere in the project', 'code_action'], ['are there type errors in the file I just changed', 'diagnostics'], ['run the unit tests of one file', 'tests'], ['set a breakpoint and look at a variable', 'debug'],
	['query the sqlite database', 'ide'], ['send an http request to the local api', 'ide'], ['start the dev server and keep it running', 'terminal_start'], ['read the output of the running server', 'terminal_output'],
	['fill in the login form in the browser and check the result', 'browser_act', 'browser_run', 'browser_type'], ['take a screenshot of the page', 'browser_screenshot'], ['check the page for accessibility problems', 'browser_audit'], ['make the api return an error on the page', 'browser_mock'],
	['what exact color is this button in the design image', 'image_inspect'], ['compare the page with the design', 'browser_compare_image'], ['draw a bar chart of monthly sales', 'render_chart'], ['make a pitch deck in powerpoint', 'office_edit'],
	['read the numbers in an excel file', 'office_read'], ['make a short launch film', 'motion_open', 'motion_render', 'motion_guide'], ['cut the silent parts out of a video', 'video_edit_apply', 'video_suggest_cuts', 'studio_apply'], ['ask the user which of three options they want', 'ask_question', 'ui_ask'],
	['hand a piece of work to a subagent', 'delegate_task'], ['start another chat on a different model', 'thread_launch'], ['what did an earlier chat say about the cache', 'thread_search'], ['send a message to another chat', 'thread_send'],
	['tap a button in the ios simulator', 'device_act', 'device_tap'], ['install the app on the emulator', 'device_install_app'], ['click something in a mac app', 'desktop_act'], ['record a clip of a window', 'window_record_start'],
	['link the pull request I opened', 'link_pull_request'], ['read the ticket ENG-42', 'read_ticket'], ['remind me in ten minutes', 'timer_set'], ['run this every morning', 'automation', 'manage_automations'],
	['remember that we use pnpm here', 'memory_write'], ['write a note with the meeting points', 'note_write'], ['sketch the architecture on a whiteboard', 'scratch_draw', 'canvas_render'], ['tell me when the background build finishes', 'watch_job', 'task_watch', 'terminal_wait'],
	['which classes implement this interface', 'code_nav'], ['everything that would break if I change this method', 'code_nav'], ['list the methods named render', 'find_symbol'], ['look for TODO comments in the source', 'instant_grep'],
	['open localhost 3000 in the browser', 'browser_navigate'], ['see the errors the page printed in the console', 'browser_console_messages'], ['how does the site look on a phone screen', 'browser_resize', 'browser_emulate', 'device_snapshot'], ['which requests did the page make', 'browser_network'],
	['profile the slow function', 'ide'], ['stop the process on the terminal', 'terminal_stop'], ['type into a running terminal prompt', 'terminal_send'], ['make sure docker is running', 'docker_ensure'],
	['show an interactive dashboard in my reply', 'html_render', 'html_preview', 'canvas_render'], ['how long is this mp4 and does it have sound', 'media_inspect'], ['turn the word document into a pdf', 'office_file', 'office_edit'], ['find photos of a real espresso machine to study', 'motion_assets'],
	['which models can I use', 'list_models', 'orchestrator_capabilities'], ['wait for the subagents to finish', 'wait_tasks'], ['stop a subagent', 'cancel_task'], ['post a comment on the issue', 'comment_ticket'],
	['take a picture of the simulator screen', 'device_screenshot'], ['boot an iphone simulator', 'device_boot'], ['what do you know about this project from before', 'memory_list', 'memory_read'], ['show the user how far the work is', 'progress', 'ui_activity'],
];

/**
 * Written by another agent from the tools' names and first sentences alone, without seeing the router: how
 * well it does on tasks nobody wrote it for. Leave the router's words alone when one of these misses.
 */
const HELD_OUT: readonly Case[] = [
	['Where is the UserSession class defined?', 'find_symbol', 'code_nav', 'instant_grep'],
	['Who calls parseConfig anywhere in the codebase?', 'code_nav'],
	['Look for every TODO comment that mentions billing', 'instant_grep'],
	['Locate that file named something like authMiddlewre', 'find_files'],
	['Any type errors after my last edit?', 'diagnostics'],
	['Rename fetchUser to loadUser across all files safely', 'code_action'],
	['Run the unit suite for the cart module', 'tests'],
	['Pause inside the reducer and show me the local variables', 'debug'],
	['Kick off the build script declared in package.json', 'tasks', 'task_watch'],
	['Spin up the dev server so I can watch it', 'terminal_start'],
	['What has the dev server logged so far?', 'terminal_output', 'terminal_list'],
	['Hold on until the server prints that it is listening', 'terminal_wait'],
	['Kill the watcher process we launched earlier', 'terminal_stop', 'terminal_list'],
	['Is Docker even up? Get it going if not', 'docker_ensure'],
	['Do the long xcodebuild and tell me when it is done', 'task_watch'],
	['Load localhost:3000 beside the chat', 'browser_navigate'],
	['Fill the signup form, submit, and confirm the welcome page shows', 'browser_act', 'browser_run'],
	['Are there any JavaScript errors logged on this page?', 'browser_console_messages', 'browser_status'],
	['Which API calls on this page came back with a 500?', 'browser_network', 'browser_status'],
	['Let me see how the pricing page looks right now', 'browser_screenshot'],
	['Does the header break at phone width?', 'browser_resize', 'browser_act'],
	['See how the page behaves in dark mode on slow 3G', 'browser_emulate'],
	['Make the orders endpoint return nothing so we see the empty state', 'browser_mock'],
	['Does the settings page have contrast or missing label problems?', 'browser_audit'],
	['How far off is the page from the design PNG?', 'browser_compare_image'],
	['What exact hex colours and paddings does this mockup file use?', 'image_inspect'],
	['Change the button colour in the stylesheet and confirm it shows up', 'browser_run'],
	['Get the auth token value out of localStorage on the page', 'browser_evaluate', 'browser_devtools'],
	['Quickly prototype a pricing card without touching the repo', 'playground_create'],
	['Which buttons and fields exist on the current web page?', 'browser_snapshot'],
	['Start up the iPhone 16 simulator', 'device_boot', 'device_list'],
	['Put the new apk on the Android emulator', 'device_install_app'],
	['Log in on the simulator then open the profile tab', 'device_act'],
	['Grab a picture of what the emulator is showing', 'device_screenshot', 'window_capture'],
	['Film the Simulator window while I walk through the demo', 'window_record_start', 'window_list'],
	['Press the Export button in the Keynote app that is open', 'desktop_act', 'desktop_snapshot'],
	['Remember for future sessions that this repo uses pnpm', 'memory_write'],
	['What did we jot down in earlier sessions?', 'memory_list'],
	['Keep this release recipe so future chats can repeat it', 'skill_write', 'memory_write'],
	['Ping me again in twenty minutes to recheck the deploy', 'timer_set', 'watch_job'],
	['Keep an eye on the benchmark I left running in the background', 'watch_job'],
	['Wake me when the PR goes red or gets reviewed', 'watch_pull_request'],
	['Let the user pick between Postgres and SQLite', 'ask_question', 'ui_ask'],
	['Lay out the steps for sign-off before I start coding', 'propose_plan'],
	['Farm out each package\'s migration to parallel helpers', 'delegate_task', 'spawn_team'],
	['Has the helper I sent off finished yet?', 'task_status', 'wait_tasks'],
	['Get three different AIs to debate monorepo versus polyrepo', 'council'],
	['Did any previous conversation talk about the rate limiter bug?', 'thread_search', 'fleet_find'],
	['Open a separate chat to do the docs pull request', 'thread_launch'],
	['Which branch is this chat on, and is anything uncommitted?', 'worktree_status'],
	['Put a new branch on top of this one for part two', 'stack_branch'],
	['The base branch got amended; rebase everything sitting above it', 'restack_stack', 'stack_status'],
	['What does issue ENG-412 actually say?', 'read_ticket'],
	['File a bug in Linear for the flaky checkout test', 'create_ticket'],
	['Move the ticket over to In Review', 'update_ticket'],
	['What\'s on my plate in Jira?', 'list_tickets'],
	['Plot the benchmark timings as a bar graph in the reply', 'render_chart', 'html_render'],
	['Add a totals row with a SUM formula to budget.xlsx', 'office_edit', 'office_help'],
	['What\'s on slide four of the pitch deck?', 'office_read'],
	['Trim the first five seconds off the screen recording', 'video_edit_apply'],
];

function score(cases: readonly Case[]): { readonly first: number; readonly three: number; readonly missed: string[] } {
	let first = 0, three = 0;
	const missed: string[] = [];
	for (const [task, ...right] of cases) {
		const found = routeTools(task, ALL.map(catalogEntry), { ledger: newLedger() }, 3).map(item => item.entry.name);
		if (right.includes(found[0])) { first++; }
		if (found.some(name => right.includes(name))) { three++; } else { missed.push(`${task}: ${found.join(', ')}`); }
	}
	return { first: first / cases.length, three: three / cases.length, missed };
}

suite('Volt tool router evaluation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every tool a case names exists', () => {
		const names = new Set(ALL.map(tool => tool.name));
		assert.deepStrictEqual([...TUNED, ...HELD_OUT].flatMap(([, ...right]) => right).filter(name => !names.has(name)), []);
	});

	test('names the right tool for a task said in plain words', () => {
		const tuned = score(TUNED), held = score(HELD_OUT);
		const report = ` ${ALL.length} tools. Tuned: first ${(tuned.first * 100).toFixed(0)}%, in three ${(tuned.three * 100).toFixed(0)}%. Held out: first ${(held.first * 100).toFixed(0)}%, in three ${(held.three * 100).toFixed(0)}%.${[...tuned.missed, ...held.missed].map(line => `\n  missed: ${line}`).join('')}`;
		assert.ok(tuned.first >= 0.85 && tuned.three >= 0.95 && held.first >= 0.55 && held.three >= 0.75, report);
	});

	test('the slim list keeps every tool, its arguments and their options, in far fewer words', () => {
		const slim = ALL.map(tool => ({ tool, slim: slimTool(tool) }));
		const size = (parts: readonly object[]) => JSON.stringify(parts).length;
		const before = size(ALL.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))), after = size(slim.map(({ tool, slim: short }) => ({ name: tool.name, description: short?.description ?? tool.description, inputSchema: short?.inputSchema ?? tool.inputSchema })));
		const report = `${before} characters in full, ${after} slim (${(100 - after / before * 100).toFixed(0)}% less, about ${Math.round((before - after) / 4000)}k tokens).`;
		assert.ok(after < before * 0.6, report);
		for (const { tool, slim: short } of slim) {
			const keys = (schema: object | undefined) => Object.keys((schema as { properties?: object } | undefined)?.properties ?? {});
			if (short) {
				assert.deepStrictEqual(keys(short.inputSchema), keys(tool.inputSchema), tool.name);
				assert.deepStrictEqual((short.inputSchema as { required?: string[] }).required ?? [], (tool.inputSchema as { required?: string[] }).required ?? [], tool.name);
			}
		}
	});
});
