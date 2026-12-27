/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltHostToolInfo } from '../hostTools.js';

export const TOOL_FIND_NAME = 'tool_find';
export const TOOL_BATCH_NAME = 'tool_batch';
export const TOOL_OUTPUT_NAME = 'tool_output';
export const TOOL_REPORT_NAME = 'tool_report';
export const TOOL_BATCH_LIMIT = 20;

export const TOOL_INTEL_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: TOOL_FIND_NAME, title: 'Find a Tool', group: 'core',
		description: 'Finds the right tool for a job: ranks Volt\'s tools, your skills and the command line programs installed here by how well they fit, how reliably they worked and what this chat may use, and gives the arguments of the best ones. Give `task` in plain words ("who calls this function", "fill in a form and check the result"), or `name` for one tool\'s full help.',
		inputSchema: { type: 'object', properties: { task: { type: 'string', description: 'The job, in a few words.' }, name: { type: 'string', description: 'One tool: its full description and schema.' }, limit: { type: 'integer', description: 'How many. Default 5, at most 12.' } } },
	},
	{
		name: TOOL_BATCH_NAME, title: 'Run Several Tools', group: 'core',
		description: 'Runs several Volt tools in one call: those that do not depend on each other at the same time, the others in order. Use it whenever the next calls are known already (read five files\' symbols, look up three things, change then check). `calls`: [{ "id": "a", "tool": "find_symbol", "args": { "query": "Foo" } }, { "id": "b", "tool": "code_nav", "args": { "op": "callers", "symbol": "Foo" } }]. A string "{{a}}" in args is what call a returned, "{{a.items.0.path}}" a field of it when it is JSON; b then waits for a. `after` makes one wait without using the result. Calls that change something keep their order. Permissions apply to each call as if made alone.',
		inputSchema: {
			type: 'object', required: ['calls'],
			properties: {
				calls: { type: 'array', description: `At most ${TOOL_BATCH_LIMIT}.`, items: { type: 'object', required: ['tool'], properties: { id: { type: 'string' }, tool: { type: 'string' }, args: { type: 'object' }, after: { type: 'array', items: { type: 'string' } } } } },
				deadline_s: { type: 'integer', description: 'Calls not started by then are skipped. Default 50, at most 300.' },
				stop_on_error: { type: 'boolean', description: 'Skip what has not started once one fails. Without it only the calls that needed the failed one are skipped.' },
			},
		},
	},
	{
		name: TOOL_OUTPUT_NAME, title: 'Read a Long Result', group: 'core',
		description: 'Reads more of a result that was too long to return whole (it named an id): the lines that match `grep`, or `lines` lines from line `from`.',
		inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, grep: { type: 'string', description: 'Plain text to look for, any case.' }, from: { type: 'integer', description: 'First line, from 1.' }, lines: { type: 'integer', description: 'Default 200.' } } },
	},
	{
		name: TOOL_REPORT_NAME, title: 'Tool Use Report', group: 'core',
		description: 'How tools have been used, measured: calls, failures by cause, time, what was repeated, which tool was chosen and why, and what Volt repaired, shared or learned. For this chat, or `scope` "all".',
		inputSchema: { type: 'object', properties: { scope: { type: 'string', enum: ['chat', 'all'] }, format: { type: 'string', enum: ['text', 'json'] } } },
	},
];
