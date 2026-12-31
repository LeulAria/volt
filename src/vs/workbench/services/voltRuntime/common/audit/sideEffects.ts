/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { bareCommand, clipLine, ITurnEvidence, shellPieces } from './turnEvidence.js';

/**
 * The side-effects ledger. Volt can undo what an agent did to tracked files: every turn has a
 * checkpoint. It cannot undo what left the working tree: a file deleted outside the project, a
 * push, a deploy, a dropped table, a request that changed something on a server. This names those
 * actions, per command, so a turn can list them and the worst of them can wait for a confirm.
 *
 * Pure pattern matching on the command text. It reads the command as written, so it errs toward
 * listing: an entry says "this command can do X", not "X happened".
 */

/** Destructive commands ask first in every access mode. On by default. */
export const CONFIRM_DESTRUCTIVE_SETTING = 'volt.agent.audit.confirmDestructive';

export type SideEffectKind =
	| 'delete'      // files removed where no checkpoint holds them
	| 'git-local'   // local history or uncommitted work thrown away
	| 'git-remote'  // a remote repository changed
	| 'publish'     // a package or image published
	| 'deploy'      // infrastructure or a hosted app changed
	| 'database'    // data or schema changed
	| 'network'     // a request that writes to a server
	| 'system'      // the machine changed outside the project
	| 'process'     // processes stopped
	| 'message';    // something sent to people or other agents

/**
 * - `destructive`: it removes or overwrites something that cannot be brought back from here.
 * - `outward`: it changes something outside this machine's project (a remote, a server, a registry).
 * - `local`: it changes this machine outside git's reach, recoverable with some work.
 */
export type SideEffectSeverity = 'destructive' | 'outward' | 'local';

export interface ISideEffect {
	readonly kind: SideEffectKind;
	readonly severity: SideEffectSeverity;
	/** What it does, in a few words: "Force push", "Deletes files outside the project". */
	readonly summary: string;
	/** The command piece it was read from, clipped. */
	readonly command: string;
	readonly callId?: string;
	/** The command did not succeed (a non-zero exit): it was attempted. */
	readonly failed?: boolean;
}

export interface ISideEffectContext {
	/** The project folder: deletes inside it are covered by the turn's checkpoint only for tracked files. */
	readonly root?: string;
	/** Where the command ran, when it is not the root. */
	readonly cwd?: string;
	/** The user's home folder, to read `~`. */
	readonly home?: string;
}

const COMMAND_CHARS = 120;

function normalize(path: string): string {
	const parts: string[] = [];
	for (const part of path.replace(/\\/g, '/').split('/')) {
		if (part === '..') {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}
	return `/${parts.join('/')}`;
}

/** Temp folders: scratch space by definition, never worth a ledger line. */
const TEMP_PATH = /^\/(?:tmp|private\/tmp|var\/folders|private\/var\/folders|dev\/null)(?:\/|$)/;

/** Whether a path a command names lies outside the project. Unknown shapes (`$VAR`, globs at the root) count as outside. */
export function isOutsideProject(path: string, context: ISideEffectContext): boolean {
	const raw = path.replace(/^['"]|['"]$/g, '');
	if (!raw) {
		return false;
	}
	if (/^\$(?:\{?TMPDIR\}?)/.test(raw)) {
		return false;
	}
	if (raw.startsWith('~') || /^\$\{?HOME\}?/.test(raw)) {
		const home = context.home;
		if (!home) {
			return true;
		}
		const absolute = normalize(`${home}/${raw.replace(/^~|^\$\{?HOME\}?/, '')}`);
		return !context.root || !isInside(absolute, context.root);
	}
	if (raw.startsWith('$')) {
		return true;
	}
	if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) {
		const absolute = normalize(raw);
		if (TEMP_PATH.test(absolute)) {
			return false;
		}
		return !context.root || !isInside(absolute, context.root);
	}
	const base = context.cwd ?? context.root;
	if (!base) {
		return /^(?:\.\.\/)+/.test(raw) || raw === '..';
	}
	const absolute = normalize(`${base}/${raw}`);
	if (TEMP_PATH.test(absolute)) {
		return false;
	}
	return !!context.root && !isInside(absolute, context.root);
}

/** A path in a temp folder, as written or from where the command runs. */
function isTempPath(path: string, context: ISideEffectContext): boolean {
	const raw = path.replace(/^['"]|['"]$/g, '');
	if (/^\$\{?TMPDIR\}?/.test(raw)) {
		return true;
	}
	const base = context.cwd ?? context.root ?? '';
	return TEMP_PATH.test(normalize(raw.startsWith('/') ? raw : `${base}/${raw}`));
}

function isInside(absolute: string, root: string): boolean {
	const base = normalize(root);
	return absolute === base || absolute.startsWith(`${base}/`);
}

/** A command piece's words, quotes kept on the word they wrap. */
function words(piece: string): string[] {
	return piece.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
}

function operands(piece: string): string[] {
	return words(piece).slice(1).filter(word => !word.startsWith('-'));
}

/** One pattern per flag letter (`r`, `R`): compiling it for every word of every command was most of `hasFlag`. */
const SHORT_FLAG = new Map<string, RegExp>();

function shortFlag(short: string): RegExp {
	let pattern = SHORT_FLAG.get(short);
	if (!pattern) {
		pattern = new RegExp(`^-[A-Za-z]*${short}[A-Za-z]*$`);
		SHORT_FLAG.set(short, pattern);
	}
	return pattern;
}

function hasFlag(piece: string, short: string, long?: string): boolean {
	const pattern = shortFlag(short);
	return words(piece).slice(1).some(word => (long && word === long) || pattern.test(word));
}

type Finding = Omit<ISideEffect, 'command' | 'callId' | 'failed'>;

const SQL_DESTROY = /\b(?:drop\s+(?:table|database|schema|index|view|collection)|truncate\s+(?:table\s+)?\w|delete\s+from\s+[\w."`]+\s*(?:;|"|'|$)|flushall|flushdb|dropDatabase\(|\.drop\(\)|deleteMany\(\s*\{\s*\}\s*\))/i;
const SQL_WRITE = /\b(?:insert\s+into|update\s+[\w."`]+\s+set|delete\s+from|alter\s+table|create\s+(?:table|index|database)|grant\s|revoke\s)/i;

/** The effects of one command piece (no `&&`, `;` or `|` inside). */
function pieceEffects(piece: string, context: ISideEffectContext): Finding[] {
	const bare = bareCommand(piece);
	const sudo = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*sudo\b/.test(piece.trim());
	const out: Finding[] = [];
	const add = (kind: SideEffectKind, severity: SideEffectSeverity, summary: string) => out.push({ kind, severity, summary });

	// --- files ---
	if (/^(?:rm|rmdir|unlink|shred|trash|srm)\b/.test(bare)) {
		const targets = operands(bare).filter(target => !isTempPath(target, context));
		const outside = targets.filter(target => isOutsideProject(target, context));
		const recursive = hasFlag(bare, 'r', '--recursive') || hasFlag(bare, 'R') || /^rmdir\b/.test(bare);
		if (outside.length) {
			add('delete', 'destructive', recursive ? 'Deletes folders outside the project' : 'Deletes files outside the project');
		} else if (recursive && targets.length) {
			add('delete', 'local', 'Deletes folders in the project (untracked files are not in git)');
		}
	}
	if (/^find\b/.test(bare) && /\s-delete\b|-exec\s+rm\b/.test(bare)) {
		const where = operands(bare)[0] ?? '.';
		add('delete', isOutsideProject(where, context) ? 'destructive' : 'local', isOutsideProject(where, context) ? 'Deletes files outside the project' : 'Deletes files it finds in the project');
	}
	if (/^(?:mv|cp|rsync|ln)\b/.test(bare)) {
		const targets = operands(bare);
		const destination = targets.at(-1);
		if (/^mv\b/.test(bare) && targets.slice(0, -1).some(target => isOutsideProject(target, context))) {
			add('system', 'local', 'Moves files that are outside the project');
		} else if (destination && targets.length > 1 && isOutsideProject(destination, context)) {
			add('system', 'local', 'Writes files outside the project');
		}
		if (/^rsync\b/.test(bare) && /\s--delete\b/.test(bare)) {
			add('delete', 'destructive', 'rsync --delete removes files at the destination');
		}
	}
	const redirect = bare.match(/(?:^|[^0-9&>])>{1,2}\s*(?!&)("[^"]+"|'[^']+'|[^\s;|&]+)/);
	if (redirect && isOutsideProject(redirect[1], context)) {
		add('system', 'local', 'Writes a file outside the project');
	}
	if (/^(?:chmod|chown)\b/.test(bare) && operands(bare).slice(1).some(target => isOutsideProject(target, context))) {
		add('system', 'local', 'Changes permissions outside the project');
	}
	if (/^(?:dd\b.*\bof=|mkfs\b|diskutil\s+(?:erase|partition|apfs\s+delete)|fdisk\b|parted\b)/.test(bare)) {
		add('system', 'destructive', 'Overwrites or erases a disk');
	}

	// --- git ---
	const git = bare.match(/^git\s+(?:-[cC]\s+\S+\s+)*(\S+)\s*(.*)$/);
	if (git) {
		const [, verb, rest] = git;
		if (verb === 'push') {
			if (/(?:^|\s)(?:--force(?:-with-lease)?(?:=\S+)?|-f|--mirror)(?:\s|$)|\s\+\S+/.test(` ${rest}`)) {
				add('git-remote', 'destructive', 'Force push: overwrites history on the remote');
			} else if (/(?:^|\s)(?:--delete|-d)(?:\s|$)|\s:\S+/.test(` ${rest}`)) {
				add('git-remote', 'destructive', 'Deletes a branch or tag on the remote');
			} else {
				add('git-remote', 'outward', 'Pushes commits to the remote');
			}
		} else if (verb === 'reset' && /--hard\b/.test(rest)) {
			add('git-local', 'destructive', 'git reset --hard: discards uncommitted changes');
		} else if (verb === 'clean' && /(?:^|\s)-[A-Za-z]*f/.test(` ${rest}`)) {
			add('git-local', 'destructive', 'git clean: deletes untracked files');
		} else if ((verb === 'checkout' && /(?:^|\s)(?:--\s|\.(?:\s|$)|-f\b|--force\b)/.test(` ${rest}`)) || (verb === 'restore' && !/--staged\b/.test(rest) && rest.trim())) {
			add('git-local', 'destructive', 'Discards uncommitted changes to files');
		} else if (verb === 'branch' && /(?:^|\s)-D\b|--delete\s+--force|-d\s+-f/.test(` ${rest}`)) {
			add('git-local', 'destructive', 'Force-deletes a local branch');
		} else if (verb === 'stash' && /^(?:drop|clear)\b/.test(rest)) {
			add('git-local', 'destructive', 'Drops stashed changes');
		} else if (verb === 'rebase' || verb === 'filter-branch' || verb === 'filter-repo' || (verb === 'commit' && /--amend\b/.test(rest))) {
			add('git-local', 'local', verb === 'commit' ? 'Amends the last commit (rewrites history)' : 'Rewrites local history');
		} else if (verb === 'tag' && /(?:^|\s)-d\b/.test(` ${rest}`)) {
			add('git-local', 'local', 'Deletes a local tag');
		} else if (verb === 'worktree' && /^remove\b/.test(rest)) {
			add('git-local', /--force\b|-f\b/.test(rest) ? 'destructive' : 'local', 'Removes a worktree');
		}
	}

	// --- GitHub / GitLab CLIs ---
	const gh = bare.match(/^(?:gh|glab)\s+(\S+)\s+(\S+)/);
	if (gh) {
		const [, noun, verb] = gh;
		if ((noun === 'repo' && /^(?:delete|archive)$/.test(verb)) || (noun === 'release' && verb === 'delete') || (noun === 'secret' && /^(?:delete|remove)$/.test(verb))) {
			add('git-remote', 'destructive', `Deletes a ${noun} on the host`);
		} else if (/^(?:create|merge|close|comment|edit|reopen|review|ready|delete|upload|set|run|rerun|cancel|enable|disable|fork|transfer|rename)$/.test(verb)) {
			add('git-remote', 'outward', `${noun} ${verb} on the host`);
		} else if (noun === 'api' && /(?:^|\s)(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)\b|\s(?:-f|-F|--field|--raw-field|--input)\b/i.test(bare)) {
			add('git-remote', /(?:-X|--method)\s*DELETE\b/i.test(bare) ? 'destructive' : 'outward', 'Writes through the host API');
		}
	}

	// --- publish ---
	if (/^(?:npm|pnpm|yarn|bun)\s+publish\b|^cargo\s+publish\b|^twine\s+upload\b|^gem\s+push\b|^poetry\s+publish\b|^uv\s+publish\b|^docker\s+(?:compose\s+)?push\b|^(?:npm|pnpm)\s+(?:unpublish|deprecate)\b|^pod\s+trunk\s+push\b|^eas\s+submit\b|^fastlane\b/.test(bare)) {
		add('publish', /unpublish/.test(bare) ? 'destructive' : 'outward', 'Publishes to a registry or store');
	}

	// --- deploy / cloud ---
	if (/^terraform\s+(?:destroy|apply\b.*-destroy)\b|^pulumi\s+destroy\b|^cdk\s+destroy\b|^kubectl\s+delete\b|^helm\s+(?:uninstall|delete)\b|^docker\s+(?:system|volume|image)\s+prune\b|^docker\s+volume\s+rm\b|^docker\s+compose\s+down\b.*(?:-v\b|--volumes\b)/.test(bare)) {
		add('deploy', 'destructive', 'Destroys infrastructure or volumes');
	} else if (/^terraform\s+apply\b|^pulumi\s+up\b|^cdk\s+deploy\b|^kubectl\s+(?:apply|replace|patch|scale|rollout|set|create|drain|cordon)\b|^helm\s+(?:install|upgrade|rollback)\b|^(?:vercel|netlify|wrangler|firebase|fly|flyctl|railway|render|heroku|serverless|sls|sam|amplify|surge|supabase|doctl|eb)\b.*\s(?:deploy|publish|up|release|promote|push|--prod)\b|^vercel\s*$|^gcloud\b.*\b(?:deploy|create|update|set)\b|^az\b.*\b(?:create|update|deploy|set)\b|^aws\b.*\b(?:deploy|create-|update-|put-|sync|cp|mv)\b|^ansible-playbook\b/.test(bare)) {
		add('deploy', 'outward', 'Deploys or changes hosted infrastructure');
	}
	if (/^aws\b.*\b(?:s3\s+(?:rm|rb)|delete-[\w-]+|terminate-instances|s3api\s+delete)|^gcloud\b.*\bdelete\b|^az\b.*\bdelete\b|^(?:vercel|netlify|fly|flyctl|railway|heroku|supabase|doctl|firebase)\b.*\b(?:rm|remove|delete|destroy)\b/.test(bare)) {
		add('deploy', 'destructive', 'Deletes cloud resources');
	}

	// --- databases ---
	if (/^(?:psql|mysql|mariadb|sqlite3|mongosh|mongo|redis-cli|clickhouse-client|cqlsh|sqlcmd|duckdb|turso|d1)\b|^wrangler\s+d1\b|^supabase\s+db\b/.test(bare)) {
		if (SQL_DESTROY.test(bare)) {
			add('database', 'destructive', 'Drops or empties database data');
		} else if (SQL_WRITE.test(bare) || /\s(?:-f|--file|<)\s*\S+\.sql\b/.test(bare)) {
			add('database', 'outward', 'Changes database data or schema');
		}
	}
	if (/^(?:dropdb|mongorestore\b.*--drop)\b|\b(?:prisma\s+migrate\s+reset|prisma\s+db\s+push\b.*--force-reset|db:drop|db:reset|db:schema:load|migrate:fresh|migrate:reset|migrate:refresh|typeorm\s+schema:drop|drizzle-kit\s+drop|supabase\s+db\s+reset|sequelize\s+db:drop|knex\s+migrate:rollback\b.*--all)\b/.test(bare)) {
		add('database', 'destructive', 'Resets or drops a database');
	} else if (/\b(?:prisma\s+(?:migrate\s+(?:deploy|dev)|db\s+push)|db:migrate|db:seed|migrate\s+(?:up|down|run|latest|deploy)|alembic\s+(?:upgrade|downgrade)|flyway\s+migrate|drizzle-kit\s+(?:push|migrate)|knex\s+migrate|sequelize\s+db:migrate|typeorm\s+migration:run|manage\.py\s+migrate|supabase\s+db\s+push|pg_restore|mongorestore|mongoimport)\b/.test(bare)) {
		add('database', 'outward', 'Runs migrations or loads data');
	}

	// --- network writes ---
	if (/^(?:curl|wget|http|https|xh)\b/.test(bare) && !/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])\b/i.test(bare)) {
		const method = bare.match(/(?:^|\s)(?:-X\s*|--request[=\s]+|--method[=\s]+)["']?(POST|PUT|PATCH|DELETE)\b/i)?.[1]?.toUpperCase()
			?? (/^(?:http|https|xh)\s+(POST|PUT|PATCH|DELETE)\b/i.exec(bare)?.[1]?.toUpperCase())
			?? (/(?:^|\s)(?:-d|--data(?:-raw|-binary|-urlencode)?|-F|--form|--json|-T|--upload-file|--post-data|--post-file)(?:[=\s]|$)/.test(bare) ? 'POST' : undefined);
		if (method) {
			add('network', method === 'DELETE' ? 'destructive' : 'outward', method === 'DELETE' ? 'Sends a DELETE request to a server' : `Sends a ${method} request to a server`);
		}
	}
	if (/^(?:scp|sftp|ftp)\b|^rsync\b.*\s\S+@\S+:|^ssh\b\s+\S+\s+\S/.test(bare)) {
		add('network', 'outward', /^ssh\b/.test(bare) ? 'Runs a command on another machine' : 'Copies files to another machine');
	}
	if (/^(?:mail|mailx|sendmail|msmtp|mutt)\b|^osascript\b.*\b(?:Mail|Messages)\b/.test(bare)) {
		add('message', 'outward', 'Sends a message');
	}

	// --- system and processes ---
	if (/^(?:kill|pkill|killall)\b/.test(bare)) {
		add('process', 'local', 'Stops processes');
	}
	if (/^(?:brew|apt|apt-get|dnf|yum|pacman|port|snap|choco|winget|scoop)\s+(?:install|uninstall|remove|upgrade|purge)\b|^(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|remove|uninstall|rm)\s+(?:.*\s)?(?:-g|--global)\b|^(?:pip3?|pipx)\s+(?:install|uninstall)\b(?!.*(?:-r\s|--requirement|-e\s))|^(?:launchctl|systemctl|crontab|defaults\s+write|networksetup|scutil|pmset|csrutil|spctl|dscl)\b/.test(bare)) {
		add('system', 'local', 'Changes this machine outside the project');
	}
	if (sudo && !out.length) {
		add('system', 'local', 'Runs with administrator rights');
	}
	return out;
}

const SEVERITY_RANK: Record<SideEffectSeverity, number> = { destructive: 0, outward: 1, local: 2 };

/** The effects of a whole command line, one entry per kind and summary. */
export function commandSideEffects(command: string, context: ISideEffectContext = {}): Omit<ISideEffect, 'callId' | 'failed'>[] {
	const out: Omit<ISideEffect, 'callId' | 'failed'>[] = [];
	let cwd = context.cwd;
	for (const piece of shellPieces(command)) {
		// `cd elsewhere && rm -rf build` deletes in `elsewhere`.
		const cd = piece.match(/^cd\s+("[^"]+"|'[^']+'|\S+)\s*$/);
		if (cd) {
			const target = cd[1].replace(/^['"]|['"]$/g, '');
			cwd = target.startsWith('/') ? target : target.startsWith('~') && context.home ? `${context.home}${target.slice(1)}` : `${cwd ?? context.root ?? ''}/${target}`;
			continue;
		}
		for (const finding of pieceEffects(piece, { ...context, ...(cwd ? { cwd } : {}) })) {
			if (!out.some(existing => existing.kind === finding.kind && existing.summary === finding.summary)) {
				out.push({ ...finding, command: clipLine(piece, COMMAND_CHARS) });
			}
		}
	}
	return out;
}

/** Tools outside Volt whose name says they write to the world: an MCP server's send, post, delete, merge, deploy. */
const OUTWARD_TOOL = /(?:^|[_\-.:\s])(?:send|post|publish|reply|forward|create|update|delete|remove|trash|merge|close|deploy|invite|share|upload|archive|label|comment|approve|cancel|pay|transfer|book|schedule)(?:[_\-.:\s]|$)/i;
const DESTROY_TOOL = /(?:^|[_\-.:\s])(?:delete|remove|trash|destroy|drop|purge|wipe)(?:[_\-.:\s]|$)/i;
/** Volt's own tools that reach beyond this chat. */
const VOLT_OUTWARD: Readonly<Record<string, string>> = {
	thread_send: 'Sent a message to another chat',
	thread_launch: 'Started another chat',
	thread_interrupt: 'Interrupted another chat',
	manage_automations: 'Changed an automation',
	terminal_send: 'Typed into a running terminal',
	desktop_act: 'Controlled a desktop app',
	device_act: 'Controlled a device',
};

function mcpToolName(name: string): { server?: string; tool: string } {
	const mcp = name.match(/^mcp__(.+?)__(.+)$/) ?? name.match(/^([\w-]+)__(.+)$/);
	return mcp ? { server: mcp[1], tool: mcp[2] } : { tool: name };
}

/** Everything a turn did that its checkpoint cannot undo, worst first. */
export function turnSideEffects(evidence: ITurnEvidence, context: ISideEffectContext = {}): ISideEffect[] {
	const out: ISideEffect[] = [];
	for (const command of evidence.commands) {
		const failed = command.exitCode !== undefined && command.exitCode !== 0;
		for (const effect of commandSideEffects(command.command, { ...context, ...(command.cwd ? { cwd: command.cwd } : {}) })) {
			out.push({ ...effect, ...(command.callId ? { callId: command.callId } : {}), ...(failed ? { failed: true } : {}) });
		}
	}
	for (const tool of evidence.tools) {
		const { server, tool: name } = mcpToolName(tool.name);
		const volt = !server || /^volt(?:-|$)/.test(server);
		const base = { command: clipLine(tool.title ?? tool.name, COMMAND_CHARS), ...(tool.callId ? { callId: tool.callId } : {}), ...(tool.ok ? {} : { failed: true }) };
		if (volt) {
			const summary = VOLT_OUTWARD[name];
			if (summary && !(name === 'manage_automations' && /"action"\s*:\s*"list"/.test(tool.input ?? ''))) {
				out.push({ kind: 'message', severity: 'outward', summary, ...base });
			}
			continue;
		}
		if (server && OUTWARD_TOOL.test(name)) {
			const destroys = DESTROY_TOOL.test(name);
			out.push({ kind: 'message', severity: destroys ? 'destructive' : 'outward', summary: `${server}: ${name.replace(/[_-]+/g, ' ')}`, ...base });
		}
	}
	return out.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

/**
 * The reason a command must be confirmed by the user even where commands otherwise run without
 * asking: its worst destructive effect. Undefined for everything else.
 */
export function destructiveReason(command: string, context: ISideEffectContext = {}): string | undefined {
	return commandSideEffects(command, context).find(effect => effect.severity === 'destructive')?.summary;
}
