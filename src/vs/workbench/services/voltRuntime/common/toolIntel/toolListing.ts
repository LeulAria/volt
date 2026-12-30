/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltHostToolInfo } from '../hostTools.js';
import { IJsonSchema } from '../harness/toolPolicy.js';

/**
 * The tool list for agents that put every schema in front of the model (Codex, Cursor and others; Claude
 * Code loads schemas when it needs them). Every tool stays in the list and is called by its own name. The
 * ones most work starts with keep their full text; the others say in a sentence what they do and what they
 * take, and tool_find gives the rest.
 */

export const TOOL_SLIM_LISTS_SETTING = 'volt.agent.tools.slimLists';

/** Listed in full whoever asks. */
const FULL = new Set(['browser_act', 'browser_run', 'browser_navigate', 'browser_snapshot', 'terminal_start', 'image_inspect', 'delegate_task', 'wait_tasks', 'message_task', 'link_pull_request', 'render_chart', 'html_render']);

export function listedInFull(tool: IVoltHostToolInfo): boolean {
	return tool.group === 'core' || !!tool.alwaysLoad || FULL.has(tool.name);
}

/** The schema's names, types and options, without its prose. */
function bare(schema: IJsonSchema | undefined, depth = 0): object {
	if (!schema || typeof schema !== 'object') {
		return {};
	}
	const { type, required, items, additionalProperties } = schema, options = schema.enum;
	return {
		...(type !== undefined ? { type } : {}), ...(options ? { enum: options } : {}), ...(additionalProperties !== undefined ? { additionalProperties } : {}),
		...(schema.properties ? depth < 2 ? { properties: Object.fromEntries(Object.entries(schema.properties).map(([name, value]) => [name, bare(value as IJsonSchema, depth + 1)])) } : {} : {}),
		...(required?.length && depth < 2 ? { required } : {}), ...(items ? { items: bare(items as IJsonSchema, depth + 1) } : {}),
	};
}

export interface ISlimTool { readonly description: string; readonly inputSchema: object }

export function slimTool(tool: IVoltHostToolInfo): ISlimTool | undefined {
	if (listedInFull(tool)) {
		return undefined;
	}
	const first = /^[\s\S]{20,}?[.](?=\s|$)/.exec(tool.description)?.[0] ?? tool.description;
	const description = `${first.length > 220 ? `${first.slice(0, 217).trimEnd()}...` : first} Full help: tool_find { "name": "${tool.name}" }.`;
	return { description: description.length < tool.description.length ? description : tool.description, inputSchema: bare(tool.inputSchema as IJsonSchema) };
}
