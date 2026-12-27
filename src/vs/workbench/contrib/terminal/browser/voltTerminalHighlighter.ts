/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const VOLT_TERMINAL_HIGHLIGHT_SETTING = 'volt.terminal.highlightOutput';

/** Longer lines (minified code, data) stay as they are. */
const MAX_LINE = 1000;
/** Past this much output in a second (a build pouring out its log) the rest of it stays plain. */
const MAX_PER_SECOND = 256 * 1024;

const RED = 31, GREEN = 32, YELLOW = 33, BLUE = 34, MAGENTA = 35, CYAN = 36, GREY = 90;

/** What a line is made of, tried in this order at each place. */
const TOKENS: readonly (readonly [color: number, source: string])[] = [
	// 2026-12-27T10:00:00.123Z, 10:00:00
	[GREY, String.raw`\[?\b\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d)?(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?)?\]?|\[?\b\d\d:\d\d:\d\d(?:[.,]\d+)?\b\]?`],
	[CYAN, String.raw`\b(?:https?|wss?|file):\/\/[^\s"'<>` + '`' + String.raw`)\]},]+`],
	// "key": then any other quoted text
	[BLUE, String.raw`(?<!\w)"(?:[^"\\]|\\.)*"(?=\s*:)|(?<!\w)'(?:[^'\\]|\\.)*'(?=\s*:)`],
	[GREEN, String.raw`(?<!\w)"(?:[^"\\]|\\.)*"(?!\w)|(?<!\w)'(?:[^'\\]|\\.)*'(?!\w)`],
	// /abs/path, ./rel, ~/home, src/file.ts:12:3, file.ts:12
	[CYAN, String.raw`(?<![\w./])(?:~|\.{1,2})?\/[\w@.+-]+(?:\/[\w@.+-]+)*(?::\d+){0,2}|(?<![\w./-])[\w@.+-]+(?:\/[\w@.+-]+)*\/[\w@+-][\w@.+-]*\.\w{1,8}(?::\d+){0,2}|(?<![\w./-])[\w@-][\w@.-]*\.[a-zA-Z]\w{0,7}(?::\d+){1,2}`],
	[RED, String.raw`(?<!\b0 )\b(?:[Ee]rrors?|ERRORS?|ERR!?|[Ff]ail(?:ed|ure|ures|ing)?|FAIL(?:ED|URE)?|[Ff]atal|FATAL|[Pp]anic|[Ee]xception|[A-Z]\w*(?:Error|Exception)|(?:[Pp]ermission |[Aa]ccess )denied|EACCES|EADDRINUSE|ECONN\w+|ENOENT|EPERM|ETIMEDOUT)(?!\w)|[\u2716\u2717\u2718\u274c]`],
	[YELLOW, String.raw`\b(?:[Ww]arn(?:ing|ings)?|WARN(?:ING|INGS)?|[Dd]eprecated|DEPRECATED|[Ss]kipped|SKIP(?:PED)?)\b|\u26a0`],
	[GREEN, String.raw`\b(?:[Ss]uccess(?:ful|fully)?|SUCCESS|[Pp]ass(?:ed|ing)?|PASS(?:ED)?|[Dd]one|DONE|[Rr]eady|OK)\b|[\u2713\u2714\u2705]`],
	[MAGENTA, String.raw`\b(?:true|false|null|undefined|None|True|False|nil|GET|POST|PUT|PATCH|DELETE)\b`],
	// --flag, -f
	[BLUE, String.raw`(?<=^|\s)--?[a-zA-Z][\w-]*`],
	// Local: http://…, exit code: 1
	[BLUE, String.raw`(?<=^\s*(?:[>+|-]\s+)?)[A-Za-z_][\w.-]*(?=:(?:\s|$))`],
	[YELLOW, String.raw`(?<![\w.#-])\d+(?:[.,]\d+)*(?:%|(?:ms|s|m|h|kB|KB|MB|GB|B)\b)?(?![\w-])`],
];
const TOKEN_RE = new RegExp(TOKENS.map(([, source]) => `(${source})`).join('|'), 'g');

/** Colors one plain line. Only colors are added: the text, and so the cursor, stays the same. */
export function highlightTerminalLine(line: string): string {
	return line.replace(TOKEN_RE, (text, ...groups) => {
		const index = TOKENS.findIndex((_, i) => groups[i] !== undefined);
		return `\x1b[${TOKENS[index][0]}m${text}\x1b[39m`;
	});
}

const enum State { Text, Escape, Csi, String, StringEscape }

/**
 * Colors the output of programs that print none (most do not when an agent or a pipe runs them),
 * on its way to the screen. A line is colored only when it arrives whole, in the default color and
 * without escape sequences of its own, so what a program or the shell draws itself, a line being
 * typed and full-screen programs are left alone. Links, copying and what agents read see the same text.
 */
export class VoltTerminalHighlighter {

	private _state = State.Text;
	private _csi = '';
	/** The program picked a color and has not gone back to the default one. */
	private _colored = false;
	private _fullScreen = false;
	private _atLineStart = true;
	private _windowStart = 0;
	private _windowSize = 0;

	transform(data: string, now = Date.now()): string {
		if (now - this._windowStart > 1000) {
			this._windowStart = now;
			this._windowSize = 0;
		}
		this._windowSize += data.length;
		const plain = this._windowSize > MAX_PER_SECOND;
		let out = '';
		let i = 0;
		while (i < data.length) {
			if (this._state === State.Text) {
				const escape = data.indexOf('\x1b', i);
				const end = escape < 0 ? data.length : escape;
				if (end > i) {
					out += this._text(data.slice(i, end), plain);
				}
				if (escape >= 0) {
					out += '\x1b';
					this._state = State.Escape;
				}
				i = end + 1;
				continue;
			}
			const char = data[i++];
			out += char;
			this._control(char);
		}
		return out;
	}

	private _control(char: string): void {
		switch (this._state) {
			case State.Escape:
				this._csi = '';
				if (char === 'c') {
					this._colored = this._fullScreen = false;
				}
				// Titles, links, images and shell integration marks run to a BEL or ESC \, newlines included.
				this._state = char === '[' ? State.Csi : /[\]PX^_]/.test(char) ? State.String : /[ -/]/.test(char) ? State.Escape : State.Text;
				break;
			case State.Csi:
				if (char >= '@' && char <= '~') {
					this._sequence(char, this._csi);
					this._state = State.Text;
				} else {
					this._csi += char;
				}
				break;
			case State.String:
				this._state = char === '\x07' ? State.Text : char === '\x1b' ? State.StringEscape : State.String;
				break;
			case State.StringEscape:
				this._state = char === '\\' ? State.Text : char === '\x1b' ? State.StringEscape : State.String;
				break;
		}
	}

	private _sequence(final: string, params: string): void {
		if (final === 'm' && !/^[<=>?]/.test(params)) {
			this._colored = nextColored(params, this._colored);
		} else if ((final === 'h' || final === 'l') && /^\?(?:.*;)?(?:47|1047|1049)(?:;|$)/.test(params)) {
			this._fullScreen = final === 'h';
		}
	}

	private _text(run: string, plain: boolean): string {
		const last = run.lastIndexOf('\n') + 1;
		let out = run;
		if (last && !plain && !this._colored && !this._fullScreen) {
			out = run.slice(0, last).split('\n').map((line, index) => {
				const text = line.endsWith('\r') ? line.slice(0, -1) : line;
				const whole = index > 0 || this._atLineStart;
				return whole && text && text.length <= MAX_LINE && !text.includes('\r') && !text.includes('\b') ? highlightTerminalLine(text) + line.slice(text.length) : line;
			}).join('\n') + run.slice(last);
		}
		this._atLineStart = last === run.length;
		return out;
	}
}

/** Whether text after this SGR sequence is still in a style of the program's own. */
function nextColored(params: string, colored: boolean): boolean {
	const codes = params.split(/[;:]/).map(code => Number(code) || 0);
	for (let i = 0; i < codes.length; i++) {
		const code = codes[i];
		if (code === 0 || code === 39) {
			colored = false;
		} else if (code === 38 || code === 48 || code === 58) {
			// The color itself follows: 5;n or 2;r;g;b.
			colored ||= code === 38;
			i += codes[i + 1] === 5 ? 2 : 4;
		} else if (code === 2 || code === 7 || code >= 30 && code <= 37 || code >= 90 && code <= 97) {
			colored = true;
		}
	}
	return colored;
}
