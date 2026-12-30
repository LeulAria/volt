/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJsonSchema, normalizeArgs, validateArgs } from '../harness/toolPolicy.js';
import { ToolFailureClass } from './toolLedger.js';

/** What a failed call's error says went wrong. The order matters: a refusal is a refusal whatever else it mentions. */
const SIGNS: readonly (readonly [ToolFailureClass, RegExp])[] = [
	['cancelled', /^cancell?ed\b|\bwas (?:cancelled|stopped by the user)\b|\baborted by\b/i],
	['denied', /\bnot allowed?\b|\bdid not allow\b|\bdoes not allow\b|\bdenied\b|\bdeclined\b|\bneeds? (?:the user's )?approval\b|\bsandbox(?:ed)?\b|\bpermission\b|\bforbidden\b|\bread-only mode\b|\bEACCES\b|\bEPERM\b|\bturned off\b|\bnot run: (?!.*(?:missing|expected))/i],
	['unknown-tool', /^unknown tool\b/i],
	['timeout', /\btimed? ?out\b|\bdid not answer in time\b|\bdeadline\b|\bETIMEDOUT\b/i],
	['arguments', /\bmissing\b|\brequired\b|\bexpected (?:an?|one of)\b|\binvalid\b|\bis one of\b|\bmust be\b|\bneeds? (?:a |an |the )?[\w`]+(?:,| and| or|:|\.|$)|^pass (?:the|a|an|either|one)\b|\bunknown (?:op|field|argument|option|kind|action)\b|\bnot valid json\b|\bcould not be parsed\b/i],
	['not-found', /\bnot found\b|\bno such\b|\bdoes not exist\b|\bthere is no\b|\bENOENT\b|\bno (?:match|symbol|file|result)/i],
	['conflict', /\balready (?:exists|running|open)\b|\bexists already\b|\bchanged since\b|\bconflict\b|\bEADDRINUSE\b|\bin use\b/i],
	['unavailable', /\bnot available\b|\bunavailable\b|\bnot (?:installed|connected|running|ready|configured|signed in)\b|\bECONNREFUSED\b|\bconnection\b|\boffline\b|\brate limit|\btoo many requests\b|\b(?:429|502|503)\b/i],
];
export function classifyFailure(error: string): ToolFailureClass {
	const start = error.slice(0, 600);
	return SIGNS.find(([, sign]) => sign.test(start))?.[0] ?? 'internal';
}

/** `path*: string, op*: look|find, limit: integer`: what a tool takes, in one line. */
export function signature(schema: object | undefined): string {
	const { properties = {}, required = [] } = (schema ?? {}) as IJsonSchema & { properties?: Record<string, IJsonSchema>; required?: readonly string[] };
	return Object.entries(properties).map(([name, raw]) => {
		const value = raw as IJsonSchema, options = (value.enum ?? []).filter(item => typeof item === 'string');
		return `${name}${required.includes(name) ? '*' : ''}: ${options.length && options.length <= 24 ? options.join('|') : value.type ?? 'any'}`;
	}).join(', ');
}

export interface IRepair {
	readonly args: Record<string, unknown>;
	/** What was put right, in words. */
	readonly fixes: readonly string[];
	/** What is still wrong. */
	readonly issues: readonly string[];
}

/**
 * Puts right what can only be meant one way: an argument under a name agents use for it, a number or list
 * sent as text, an option in another case. Never guesses a value.
 */
export function repairArgs(schema: object | undefined, args: Record<string, unknown>, rename: (wrong: string) => string | undefined): IRepair {
	const shape = schema as (IJsonSchema & { properties?: Record<string, IJsonSchema> }) | undefined, properties = shape?.properties;
	if (!properties) {
		return { args, fixes: [], issues: [] };
	}
	const fixes: string[] = [];
	const known = (name: string) => Object.prototype.hasOwnProperty.call(properties, name);
	const named: Record<string, unknown> = { ...args };
	for (const wrong of Object.keys(args)) {
		if (known(wrong)) { continue; }
		const plain = wrong.toLowerCase().replace(/[^a-z0-9]/g, '');
		const right = Object.keys(properties).find(name => name.toLowerCase().replace(/[^a-z0-9]/g, '') === plain) ?? rename(wrong);
		if (right && known(right) && named[right] === undefined) {
			named[right] = named[wrong];
			delete named[wrong];
			fixes.push(`${wrong} is ${right}`);
		}
	}
	const next = normalizeArgs(schema, named) as Record<string, unknown>;
	for (const [name, value] of Object.entries(next)) {
		const options = known(name) ? properties[name].enum : undefined;
		if (typeof value === 'string' && options && !options.includes(value)) {
			const same = options.filter(option => typeof option === 'string' && option.toLowerCase().replace(/[^a-z0-9]/g, '') === value.toLowerCase().replace(/[^a-z0-9]/g, ''));
			if (same.length === 1) {
				next[name] = same[0];
				fixes.push(`${name} "${value}" is "${String(same[0])}"`);
			}
		}
		if (value !== named[name] && Object.prototype.hasOwnProperty.call(named, name) && typeof named[name] !== typeof next[name]) { fixes.push(`${name} read as ${Array.isArray(next[name]) ? 'a list' : typeof next[name]}`); }
	}
	for (const name of Object.keys(named)) {
		if (!Object.prototype.hasOwnProperty.call(next, name)) { fixes.push(`${name} read under the tool's own name for it`); }
	}
	return { args: next, fixes, issues: validateArgs(schema, next).issues.map(issue => `${issue.path === '$' ? '' : `${issue.path}: `}${issue.message}`) };
}

/** Names close to one that does not exist. */
export function closestNames(name: string, names: readonly string[], limit = 3): string[] {
	const parts = new Set(name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
	return names.map(candidate => {
		const own = candidate.toLowerCase().split('_'), shared = own.filter(part => parts.has(part)).length;
		return { candidate, score: shared / Math.max(own.length, parts.size) + (distance(name.toLowerCase(), candidate) <= 2 ? 1 : 0) };
	}).filter(item => item.score >= 0.34).sort((a, b) => b.score - a.score || a.candidate.localeCompare(b.candidate)).slice(0, limit).map(item => item.candidate);
}

function distance(a: string, b: string): number {
	if (Math.abs(a.length - b.length) > 2) {
		return 3;
	}
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) { next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))); }
		row = next;
	}
	return row[b.length];
}
