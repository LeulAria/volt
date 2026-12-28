/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import readline from 'node:readline';

/**
 * Parses `--flag value` / `--flag=value` arguments. `spec` maps a flag name to 'string',
 * 'list' (repeatable) or 'bool'. Returns `{ flags, positional }`. Throws on an unknown flag.
 */
export function parseArgs(argv, spec) {
	const flags = {};
	const positional = [];
	for (const [name, kind] of Object.entries(spec)) {
		if (kind === 'list') { flags[name] = []; }
	}
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '-' || !arg.startsWith('--')) { positional.push(arg); continue; }
		const eq = arg.indexOf('=');
		const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
		const kind = spec[name];
		if (!kind) { throw new Error(`unknown option --${name}`); }
		if (kind === 'bool') { flags[name] = true; continue; }
		const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
		if (value === undefined) { throw new Error(`--${name} needs a value`); }
		if (kind === 'list') { flags[name].push(value); } else { flags[name] = value; }
	}
	return { flags, positional };
}

/** One JSON line on stdout. */
export function emitStdout(obj) {
	process.stdout.write(JSON.stringify(obj) + '\n');
}

/** A log line on stderr. Callers never pass secrets. */
export function log(message) {
	process.stderr.write(`[volt-link] ${message}\n`);
}

/** Calls `onCommand(obj)` for each JSON line on stdin; `onEnd()` when stdin closes. */
export function readCommands(onCommand, onEnd, onBad) {
	const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
	rl.on('line', line => {
		const text = line.trim();
		if (!text) { return; }
		let obj;
		try { obj = JSON.parse(text); } catch { onBad?.('stdin line is not JSON'); return; }
		if (obj === null || typeof obj !== 'object') { onBad?.('stdin line is not a JSON object'); return; }
		onCommand(obj);
	});
	rl.on('close', () => onEnd?.());
	return rl;
}

/** The first line of stdin (a ticket passed without touching argv). */
export function readFirstStdinLine() {
	return new Promise((resolve, reject) => {
		let buf = '';
		const onData = chunk => {
			buf += chunk;
			const nl = buf.indexOf('\n');
			if (nl === -1) { if (buf.length > 8192) { done(new Error('ticket line too long')); } return; }
			const rest = buf.slice(nl + 1);
			done(undefined, buf.slice(0, nl).trim());
			if (rest) { process.stdin.unshift(Buffer.from(rest, 'utf8')); }
		};
		const onEnd = () => done(buf.trim() ? undefined : new Error('no ticket on stdin'), buf.trim());
		const done = (err, value) => {
			process.stdin.off('data', onData);
			process.stdin.off('end', onEnd);
			process.stdin.pause();
			if (err) { reject(err); } else { resolve(value); }
		};
		process.stdin.setEncoding('utf8');
		process.stdin.on('data', onData);
		process.stdin.on('end', onEnd);
	});
}

/** `{ host: '127.0.0.1', port }` of `127.0.0.1:PORT` (or `localhost:PORT`). Any other host is refused. */
export function parseLoopback(text, { allowZero = false } = {}) {
	const m = /^(127\.0\.0\.1|localhost):(\d{1,5})$/.exec(String(text ?? ''));
	if (!m) { throw new Error('address must be 127.0.0.1:PORT'); }
	const port = Number(m[2]);
	if (port > 65535 || (port === 0 && !allowZero)) { throw new Error('port out of range'); }
	return { host: '127.0.0.1', port };
}

/** A valid target name (`volt`, `ssh`, `port:N`) or a thrown error. */
export function checkTarget(target) {
	if (target === 'volt' || target === 'ssh') { return target; }
	const m = /^port:(\d{1,5})$/.exec(String(target ?? ''));
	if (m && Number(m[1]) >= 1 && Number(m[1]) <= 65535) { return `port:${Number(m[1])}`; }
	throw new Error('target must be volt, ssh or port:N');
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Rejects with `message` when `promise` is not settled within `ms`. */
export function withTimeout(promise, ms, message) {
	let timer;
	const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function errorText(err) {
	return String(err?.message ?? err).replace(/\s+/g, ' ').slice(0, 200);
}
