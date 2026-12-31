/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What one finished reply did, read from its stored segments: the commands it ran, the files it
 * changed, the tools it called, and what it said at the end. The turn audit (claim check, the
 * side-effects ledger, pinned rule checks) works from this record alone, so it needs nothing the
 * transcript does not already keep and reads the same for a chat reopened a week later.
 */

export interface ITurnCommand {
	readonly command: string;
	readonly cwd?: string;
	readonly exitCode?: number;
	readonly output?: string;
	readonly callId?: string;
	/** Position among the reply's segments: what ran before or after what. */
	readonly order: number;
	/** The call had not ended when the reply was read. */
	readonly running?: boolean;
}

export interface ITurnFile {
	readonly path: string;
	readonly verb: string;
	readonly callId?: string;
	readonly order: number;
}

export interface ITurnTool {
	readonly name: string;
	readonly title?: string;
	readonly input?: string;
	readonly ok: boolean;
	readonly callId?: string;
	readonly order: number;
}

export interface ITurnEvidence {
	/** What the agent said after its last action: the answer its claims are read from. */
	readonly finalText: string;
	readonly commands: readonly ITurnCommand[];
	readonly files: readonly ITurnFile[];
	readonly tools: readonly ITurnTool[];
}

/** The parts of a stored reply segment the audit reads. A structural subset of the transcript's segment type. */
export interface IEvidenceSegment {
	readonly kind: string;
	readonly text?: string;
	readonly block?: {
		readonly type: string;
		readonly status?: string;
		readonly callId?: string;
		readonly command?: string;
		readonly cwd?: string;
		readonly output?: string;
		readonly exitCode?: number;
		readonly path?: string;
		readonly verb?: string;
		readonly name?: string;
		readonly title?: string;
		readonly input?: string;
	};
	readonly item?: {
		readonly kind?: string;
		readonly toolName?: string;
		readonly toolTitle?: string;
		readonly browserTool?: string;
		readonly label?: string;
		readonly input?: string;
		readonly error?: string;
		readonly callId?: string;
		readonly hidden?: boolean;
	};
}

/** Reads a reply's segments into the record the audit works from. */
export function turnEvidence(segments: readonly IEvidenceSegment[]): ITurnEvidence {
	const commands: ITurnCommand[] = [];
	const files: ITurnFile[] = [];
	const tools: ITurnTool[] = [];
	let lastAction = -1;
	segments.forEach((segment, order) => {
		if (segment.kind === 'block' && segment.block) {
			const block = segment.block;
			if (block.type === 'terminal' && block.command) {
				commands.push({
					command: block.command,
					...(block.cwd ? { cwd: block.cwd } : {}),
					...(block.exitCode !== undefined ? { exitCode: block.exitCode } : {}),
					...(block.output ? { output: block.output } : {}),
					...(block.callId ? { callId: block.callId } : {}),
					order,
					...(block.status === 'streaming' ? { running: true } : {}),
				});
				lastAction = order;
			} else if (block.type === 'file' && block.path) {
				files.push({ path: block.path, verb: block.verb ?? 'Edited', ...(block.callId ? { callId: block.callId } : {}), order });
				lastAction = order;
			} else if (block.type === 'tool' && block.name) {
				tools.push({
					name: block.name,
					...(block.title ? { title: block.title } : {}),
					...(block.input ? { input: block.input } : {}),
					ok: block.status !== 'error',
					...(block.callId ? { callId: block.callId } : {}),
					order,
				});
				lastAction = order;
			}
		} else if (segment.kind === 'activity' && segment.item) {
			const item = segment.item;
			const name = item.browserTool ?? item.toolName ?? item.toolTitle;
			if (name) {
				tools.push({
					name,
					...(item.toolTitle ? { title: item.toolTitle } : {}),
					...(item.input ? { input: item.input } : {}),
					ok: !item.error,
					...(item.callId ? { callId: item.callId } : {}),
					order,
				});
			}
			lastAction = order;
		}
	});
	const texts = segments.map((segment, order) => segment.kind === 'text' && segment.text?.trim() ? { order, text: segment.text } : undefined).filter(text => !!text);
	const after = texts.filter(text => text.order > lastAction);
	const finalText = (after.length ? after : texts.slice(-1)).map(text => text.text).join('\n\n');
	return { finalText, commands, files, tools };
}

/**
 * A command line cut at `&&`, `||`, `;`, `|` and newlines outside quotes. Quoted text stays in its
 * piece, so SQL passed to `psql -c "..."` or a commit message is still there to read.
 */
export function shellPieces(command: string): string[] {
	// Every character but a separator lands in the piece it was read in, so a piece is a slice of
	// the command: no per-character string building (2.3x faster on 2,500 real commands; the audit runs
	// this for every command of every drawn turn).
	const pieces: string[] = [];
	const length = command.length;
	let start = 0;
	let quote = 0;
	for (let i = 0; i < length; i++) {
		const code = command.charCodeAt(i);
		if (quote) {
			if (code === 92 /* \ */ && quote === 34 /* " */ && i + 1 < length) {
				i++;
			} else if (code === quote) {
				quote = 0;
			}
			continue;
		}
		if (code === 39 /* ' */ || code === 34 /* " */) {
			quote = code;
			continue;
		}
		if (code === 92 /* \ */ && i + 1 < length) {
			i++;
			continue;
		}
		if (code === 59 /* ; */ || code === 10 /* \n */ || code === 124 /* | */ || code === 38 /* & */) {
			// `2>&1`, `&>` and `>&` are redirections, not separators.
			if (code === 38 && ((i > 0 && command.charCodeAt(i - 1) === 62 /* > */) || command.charCodeAt(i + 1) === 62)) {
				continue;
			}
			const end = i;
			if (command.charCodeAt(i + 1) === code) {
				i++;
			}
			const piece = command.slice(start, end).trim();
			if (piece) {
				pieces.push(piece);
			}
			start = i + 1;
		}
	}
	const last = command.slice(start).trim();
	if (last) {
		pieces.push(last);
	}
	return pieces;
}

/** A command piece without what runs it: leading `VAR=value`, `sudo`, `env`, `time`, `nohup`, `command`, and a `cd x &&` already cut off. */
export function bareCommand(piece: string): string {
	let rest = piece.trim().replace(/^[({]\s*/, '');
	for (let i = 0; i < 6; i++) {
		const next = rest
			.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/, '')
			.replace(/^(?:sudo(?:\s+-[A-Za-z]+)*|env|time|nohup|command|exec|npx|bunx|pnpm\s+dlx|pnpm\s+exec|yarn\s+dlx)\s+/, '');
		if (next === rest) {
			break;
		}
		rest = next;
	}
	return rest;
}

/** Text clipped to `max` characters on one line. */
export function clipLine(text: string, max: number): string {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}\u2026` : line;
}

/** Same path, whichever of the two is absolute or relative: one ends with the other on a `/` boundary. */
export function samePath(a: string, b: string): boolean {
	const left = a.replace(/\\/g, '/').replace(/^\.\//, '');
	const right = b.replace(/\\/g, '/').replace(/^\.\//, '');
	if (left === right) {
		return true;
	}
	const [long, short] = left.length >= right.length ? [left, right] : [right, left];
	return !!short && long.endsWith(`/${short.replace(/^\/+/, '')}`);
}
