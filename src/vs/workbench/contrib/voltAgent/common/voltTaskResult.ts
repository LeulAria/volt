/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { speakableMarkdown, splitSentences } from './agentReadAloud.js';
import { IVoltTaskPullRequest } from './voltTask.js';

/** What a task's turn came to: the result card, the channel message and the phone all draw this. */
export interface IVoltTaskResult {
	/** What changed, in one or two plain sentences. Empty when the reply had no prose. */
	readonly summary: string;
	readonly changedFiles: readonly IVoltTaskChangedFile[];
	readonly checks: readonly IVoltTaskCheck[];
	readonly proof: readonly IVoltTaskProof[];
	readonly artifacts: readonly IVoltTaskArtifact[];
	readonly pullRequest?: IVoltTaskPullRequest;
	readonly decisions: readonly string[];
	/** Things done that cannot be undone (a pushed commit, a sent message). */
	readonly irreversible: readonly string[];
	readonly cost?: IVoltTaskCost;
}

export interface IVoltTaskChangedFile {
	readonly path: string;
	readonly added: number;
	readonly removed: number;
}

export interface IVoltTaskCheck {
	readonly name: string;
	readonly passed: boolean;
}

/** A screenshot or clip the agent attached (`attach_proof`). */
export interface IVoltTaskProof {
	readonly title: string;
	/** The stored picture or clip (`volt-attachment:…`). */
	readonly ref?: string;
}

export interface IVoltTaskArtifact {
	readonly id: string;
	readonly title: string;
}

export interface IVoltTaskCost {
	readonly usd?: number;
	readonly tokens?: number;
}

export interface IVoltTaskResultInput {
	/** The final reply, as markdown. */
	readonly reply: string;
	/** In the order they happened: a file edited twice adds up. */
	readonly changedFiles?: readonly IVoltTaskChangedFile[];
	/** In the order they ran: only a check's last run counts. */
	readonly checks?: readonly IVoltTaskCheck[];
	readonly proof?: readonly IVoltTaskProof[];
	readonly artifacts?: readonly IVoltTaskArtifact[];
	readonly pullRequest?: IVoltTaskPullRequest;
	readonly decisions?: readonly string[];
	readonly irreversible?: readonly string[];
	readonly cost?: IVoltTaskCost;
}

const SUMMARY_SENTENCES = 2;
const SUMMARY_CHARS = 400;
const SHOWN_FILES = 5;
const SHOWN_FAILED_CHECKS = 3;
const CHECK_NAME_CHARS = 60;

export function buildVoltTaskResult(input: IVoltTaskResultInput): IVoltTaskResult {
	const files = new Map<string, IVoltTaskChangedFile>();
	for (const file of input.changedFiles ?? []) {
		const known = files.get(file.path);
		files.set(file.path, { path: file.path, added: (known?.added ?? 0) + file.added, removed: (known?.removed ?? 0) + file.removed });
	}
	const checks = new Map<string, IVoltTaskCheck>();
	for (const check of input.checks ?? []) {
		checks.set(check.name, check);
	}
	return {
		summary: summarizeReply(input.reply),
		changedFiles: [...files.values()],
		checks: [...checks.values()],
		proof: input.proof ?? [],
		artifacts: [...new Map((input.artifacts ?? []).map(artifact => [artifact.id, artifact])).values()],
		...(input.pullRequest ? { pullRequest: input.pullRequest } : {}),
		decisions: distinctLines(input.decisions),
		irreversible: distinctLines(input.irreversible),
		...(input.cost ? { cost: input.cost } : {}),
	};
}

function distinctLines(lines: readonly string[] | undefined): string[] {
	return [...new Set((lines ?? []).map(line => line.trim()).filter(Boolean))];
}

/** The reply's first sentences as plain text: no headings, code blocks, link targets or markup. */
function summarizeReply(reply: string): string {
	const text = speakableMarkdown(reply.replace(/^\s{0,3}#{1,6}\s.*$/gm, ''));
	const sentences = text.split('\n').flatMap(line => splitSentences(line, SUMMARY_CHARS));
	return shorten(sentences.slice(0, SUMMARY_SENTENCES).join(' '), SUMMARY_CHARS);
}

/** `text` in at most `max` characters, cut between words with an ellipsis; never through a surrogate pair. */
function shorten(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	if (max < 2) {
		return '';
	}
	let cut = text.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	if (text[cut.length] !== ' ' && space > max / 2) {
		cut = cut.slice(0, space);
	}
	return `${cut.replace(/[\uD800-\uDBFF]$/, '').replace(/[\s.,;:]+$/, '')}…`;
}

export interface IVoltTaskResultMarkdownOptions {
	/** The app's message limit (`IVoltChannelCapabilities.maxLength`), counted on the markdown. */
	readonly maxLength: number;
	/** Where Open in Volt goes (`voltOpenUrl`). */
	readonly openUrl: string;
}

/**
 * The result message a chat app gets: what changed, checks, files, then Open in Volt. When it is too
 * long, file names go first, then the summary is cut, then whole lines go; the link always stays,
 * unless it alone does not fit.
 */
export function renderVoltTaskResultMarkdown(result: IVoltTaskResult, options: IVoltTaskResultMarkdownOptions): string {
	const { maxLength, openUrl } = options;
	const link = `[${localize('voltTask.result.open', "Open in Volt")}](${openUrl.replace(/[()\s]/g, character => character === '(' ? '%28' : character === ')' ? '%29' : encodeURIComponent(character))})`;
	const summary = result.summary || localize('voltTask.result.finished', "Finished.");
	if (link.length > maxLength) {
		return fitEscaped(summary, maxLength);
	}
	const checks = checksLine(result.checks);
	const facts = (withNames: boolean) => [checks, filesLine(result.changedFiles, withNames)].filter((line): line is string => !!line).join('\n');
	const join = (parts: readonly string[]) => parts.filter(Boolean).join('\n\n');
	const full = join([escapeText(summary), facts(true), link]);
	if (full.length <= maxLength) {
		return full;
	}
	for (const lines of [facts(false), checks ?? '', '']) {
		const room = maxLength - join([lines, link]).length - 2;
		const short = fitEscaped(summary, room);
		// A few characters of a sentence say nothing: give the summary room before the facts.
		if (short && (short.length >= 40 || short === escapeText(summary) || !lines)) {
			return join([short, lines, link]);
		}
	}
	return link;
}

/** Only what markup can start with inside a line: apps that show escapes as typed get few of them. */
function escapeText(text: string): string {
	return text.replace(/[\\`*_~[\]<]/g, '\\$&');
}

/** `text` shortened until it fits `max` with its escapes. */
function fitEscaped(text: string, max: number): string {
	let size = Math.min(text.length, Math.max(max, 0));
	let escaped = escapeText(shorten(text, size));
	while (escaped.length > max && size > 0) {
		size -= Math.max(1, Math.ceil((escaped.length - max) / 5));
		escaped = escapeText(shorten(text, Math.max(size, 0)));
	}
	return escaped;
}

function checksLine(checks: readonly IVoltTaskCheck[]): string | undefined {
	if (!checks.length) {
		return undefined;
	}
	const failed = checks.filter(check => !check.passed);
	const passed = checks.length - failed.length;
	if (!failed.length) {
		return localize('voltTask.result.checksPassed', "Checks: {0} passed", passed);
	}
	const names = failed.slice(0, SHOWN_FAILED_CHECKS).map(check => codeSpan(shorten(check.name, CHECK_NAME_CHARS)));
	if (failed.length > names.length) {
		names.push(localize('voltTask.result.more', "{0} more", failed.length - names.length));
	}
	return passed
		? localize('voltTask.result.checksMixed', "Checks: {0} passed, {1} failed ({2})", passed, failed.length, names.join(', '))
		: localize('voltTask.result.checksFailed', "Checks: {0} failed ({1})", failed.length, names.join(', '));
}

function filesLine(files: readonly IVoltTaskChangedFile[], withNames: boolean): string | undefined {
	if (!files.length) {
		return undefined;
	}
	const count = localize('voltTask.result.files', "Files changed: {0}", files.length);
	if (!withNames) {
		return count;
	}
	const names = files.slice(0, SHOWN_FILES).map(file => codeSpan(file.path.split(/[\\/]/).pop() || file.path));
	if (files.length > names.length) {
		names.push(localize('voltTask.result.more', "{0} more", files.length - names.length));
	}
	return `${count} (${names.join(', ')})`;
}

/** Inline code on one line; a backtick inside would end it. */
function codeSpan(text: string): string {
	return `\`${text.replace(/`/g, '\'').replace(/\s+/g, ' ').trim()}\``;
}
