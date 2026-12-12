/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { bareCommand, clipLine, ITurnEvidence, samePath, shellPieces } from './turnEvidence.js';

/**
 * Pinned rules. A constraint the user states in a chat ("never touch the migrations folder",
 * "always use pnpm") is easy to lose: compaction summarises it away and the agent then breaks it
 * an hour later. A pinned rule is that sentence kept as an object on the chat. It is sent with the
 * agent's instructions again whenever they may have been dropped, it is visible and removable,
 * and where its wording names something checkable (files not to touch, commands not to run) each
 * finished turn is checked against it.
 *
 * Pure: detection, the prompt block and the check. Where rules are stored is the caller's business.
 */

export interface IPinnedRule {
	readonly id: string;
	/** The rule as the user wrote it. Never paraphrased. */
	readonly text: string;
	readonly createdAt: number;
	/** The prompt it was read from; absent when the user added it by hand. */
	readonly turnId?: string;
	readonly source: 'detected' | 'user';
}

export const MAX_PINNED_RULES = 12;
const MAX_PER_PROMPT = 3;
const MIN_CHARS = 12;
const MAX_CHARS = 220;

/** Words that make an instruction a standing one instead of a step of this request. */
const STANDING = /\b(?:never|always|from now on|going forward|at all times|in this (?:chat|session|conversation|project|repo)|for the rest of|every time|each time|under no circumstances|at no point|whatever happens|no matter what|until i say|remember(?: that| to)?\b|rule:|important:)\b/i;
/** A prohibition or requirement in the imperative: "don't ...", "do not ...", "only use ...", "you must ...". */
const IMPERATIVE = /^(?:please\s+)?(?:(?:do not|don't|dont|never|no)\s+\w|always\s+\w|only\s+(?:use|edit|touch|change|modify|work|run|commit)\b|you\s+(?:must|should)\s+(?:not\s+|never\s+|always\s+)?\w|(?:make sure|ensure)\s+(?:to\s+|that\s+|you\s+)?(?:never|always)\b|avoid\s+\w|keep\s+\w|stick to\b|use\s+\S+\s+(?:instead of|not|never)\b)/i;
/** Prohibitions on their own are standing by nature when they name what must be left alone. */
const PROHIBITION = /^(?:please\s+)?(?:do not|don't|dont|never)\s+(?:ever\s+)?(?:touch|edit|modify|change|delete|remove|rename|move|commit|push|force|run|install|add|use|create|rewrite|refactor|reformat|format|upgrade|update|bump|open|merge|deploy|publish|mock|skip|disable|stash|amend|rebase)\b/i;
/** Sentences that are about the request, not a rule: questions, quoted examples, third-person descriptions. */
const NOT_A_RULE = /\?\s*$|^(?:why|what|how|when|where|who|can|could|would|is|are|does|do you|did)\b|\b(?:it|he|she|they|the (?:agent|model|bot|user)s?)\s+(?:never|always|doesn't|don't|does not|do not)\b/i;

function sentencesOf(text: string): string[] {
	const prose = text.replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/<[a-z_]+>[\s\S]*?<\/[a-z_]+>/g, '\n');
	const out: string[] = [];
	for (const line of prose.split('\n')) {
		const clean = line.replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/, '').trim();
		for (const sentence of clean.split(/(?<=[.!?])\s+(?=[A-Z"'`(])|;\s+(?=(?:and\s+)?(?:do not|don't|never|always|only)\b)/i)) {
			if (sentence.trim()) {
				out.push(sentence.trim());
			}
		}
	}
	return out;
}

/** Case, punctuation and politeness do not make two rules different. */
export function ruleKey(text: string): string {
	return text.toLowerCase().replace(/^please\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * The standing rules a user prompt states, as written. A sentence qualifies when it is an
 * imperative prohibition ("don't touch the lockfile") or an imperative with a standing word
 * ("always run the tests before you finish"). Notes Volt itself adds to prompts are skipped.
 */
export function detectRules(prompt: string): string[] {
	const found: string[] = [];
	const keys = new Set<string>();
	for (const raw of sentencesOf(prompt)) {
		const sentence = raw.replace(/^(?:also|and|but|oh and|btw|note|ps|p\.s\.)[,:]?\s+/i, '').replace(/[\s.!]+$/, '').trim();
		if (sentence.length < MIN_CHARS || sentence.length > MAX_CHARS || sentence.startsWith('[Volt]') || NOT_A_RULE.test(sentence)) {
			continue;
		}
		const standing = STANDING.test(sentence);
		// "From now on, only use the v2 client": the imperative starts after the standing words.
		const core = sentence.replace(/^(?:from now on|going forward|in this (?:chat|session|conversation|project|repo)|for the rest of this (?:chat|session|conversation)|remember(?: that| to)?)[,:]?\s+/i, '');
		if (!(PROHIBITION.test(core) || (standing && IMPERATIVE.test(core)) || /^(?:rule|important|remember)\s*:\s*\S/i.test(sentence))) {
			continue;
		}
		const text = sentence.replace(/^(?:rule|important|remember)\s*:\s*/i, '').replace(/^please\s+/i, '');
		const key = ruleKey(text);
		if (key && !keys.has(key)) {
			keys.add(key);
			found.push(text.charAt(0).toUpperCase() + text.slice(1));
		}
		if (found.length >= MAX_PER_PROMPT) {
			break;
		}
	}
	return found;
}

/** `existing` plus the new texts that are not already pinned, oldest dropped past the cap. */
export function addRules(existing: readonly IPinnedRule[], texts: readonly string[], origin: { readonly at: number; readonly turnId?: string; readonly source: IPinnedRule['source']; readonly id: (index: number) => string }): { readonly rules: IPinnedRule[]; readonly added: IPinnedRule[] } {
	const keys = new Set(existing.map(rule => ruleKey(rule.text)));
	const added: IPinnedRule[] = [];
	for (const raw of texts) {
		const text = clipLine(raw, MAX_CHARS);
		const key = ruleKey(text);
		if (!key || keys.has(key)) {
			continue;
		}
		keys.add(key);
		added.push({ id: origin.id(added.length), text, createdAt: origin.at, ...(origin.turnId ? { turnId: origin.turnId } : {}), source: origin.source });
	}
	const rules = [...existing, ...added];
	return { rules: rules.slice(Math.max(0, rules.length - MAX_PINNED_RULES)), added };
}

/**
 * What the agent reads: the rules as the user wrote them, numbered. Undefined with no rules.
 * Sent as a standing note, so it goes out again after a compaction or when the rules change.
 */
export function pinnedRulesNote(rules: readonly Pick<IPinnedRule, 'text'>[]): string | undefined {
	if (!rules.length) {
		return undefined;
	}
	return [
		'Rules the user pinned for this chat. They hold for every turn, including after the conversation is compacted:',
		...rules.map((rule, index) => `${index + 1}. ${rule.text}`),
	].join('\n');
}

/** A stable id for a rule set: the note is sent again when it changes. */
export function pinnedRulesKey(rules: readonly Pick<IPinnedRule, 'text'>[]): string {
	let hash = 5381;
	for (const rule of rules) {
		for (let i = 0; i < rule.text.length; i++) {
			hash = ((hash << 5) + hash + rule.text.charCodeAt(i)) | 0;
		}
		hash = ((hash << 5) + hash + 10) | 0;
	}
	return (hash >>> 0).toString(36);
}

// --- checking a turn -----------------------------------------------------------------------

export interface IRuleCheck {
	/** Paths (files, folders, globs with `*`) the rule says to leave alone. */
	readonly paths: readonly string[];
	/** The rule limits edits to these paths: anything else breaks it. */
	readonly onlyPaths: readonly string[];
	/** Command patterns the rule forbids, with what to call them. */
	readonly commands: readonly { readonly label: string; readonly pattern: RegExp }[];
}

export interface IRuleViolation {
	readonly ruleId: string;
	readonly rule: string;
	/** What broke it: the file edited or the command run. */
	readonly evidence: string;
	readonly callId?: string;
}

const LEAVE_ALONE = /\b(?:do not|don't|dont|never|avoid|without)\s+(?:ever\s+)?(?:touch(?:ing)?|edit(?:ing)?|modify(?:ing)?|chang(?:e|ing)|delet(?:e|ing)|remov(?:e|ing)|renam(?:e|ing)|mov(?:e|ing)|rewrit(?:e|ing)|refactor(?:ing)?|reformat(?:ting)?|format(?:ting)?|updat(?:e|ing)|writ(?:e|ing) to)\b/i;
const ONLY_EDIT = /\bonly\s+(?:edit|touch|change|modify|work (?:in|on|inside)|write (?:to|in))\b/i;
/** A path the user names: in backticks, or a bare token with a slash or a file extension. */
const NAMED_PATH = /`([^`\s]+)`|(?:^|[\s(,])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.*-]+)+\/?|[\w@-]+\.(?:[a-z]{1,5}|lock)\b|\.[a-z][\w.-]+)/gi;
/** Folders and files named in words: "the migrations folder", "the lockfile". */
const NAMED_FOLDER = /\b(?:the\s+)?([\w.-]+)\s+(?:folder|directory|dir|package)\b/gi;
const WELL_KNOWN: readonly (readonly [RegExp, readonly string[]])[] = [
	[/\block ?files?\b/i, ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'Cargo.lock', 'poetry.lock', 'Gemfile.lock', 'uv.lock', 'composer.lock']],
	[/\b(?:env|environment)\s+files?\b|\.env\b/i, ['.env', '.env.*']],
];

const FORBIDDEN_COMMANDS: readonly (readonly [RegExp, string, RegExp])[] = [
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:git\s+)?(?:force[- ]?push(?:ing|es)?|push(?:ing)?\s+(?:with\s+)?(?:--force|-f|force))\b/i, 'force push', /^git\s+(?:-[cC]\s+\S+\s+)*push\b.*(?:--force|-f\b|\s\+)/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:git\s+)?push(?:ing|es)?\b(?!\s+(?:with\s+)?(?:--force|-f|force))/i, 'git push', /^git\s+(?:-[cC]\s+\S+\s+)*push\b/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:git\s+)?commit(?:s|ting)?\b/i, 'git commit', /^git\s+(?:-[cC]\s+\S+\s+)*commit\b/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:git\s+)?(?:amend(?:ing)?|rebas(?:e|ing))\b/i, 'history rewrite', /^git\s+(?:-[cC]\s+\S+\s+)*(?:rebase\b|commit\b.*--amend)/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:git\s+)?stash(?:ing)?\b/i, 'git stash', /^git\s+(?:-[cC]\s+\S+\s+)*stash\b(?!\s+list)/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:install(?:ing)?|add(?:ing)?)\s+(?:any\s+|new\s+|more\s+|extra\s+)?(?:dependenc|packages?|librar|modules?)/i, 'installing packages', /^(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\s+\S|^pip3?\s+install\b|^cargo\s+add\b|^go\s+get\b|^poetry\s+add\b|^uv\s+add\b|^bundle\s+add\b|^brew\s+install\b/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?deploy(?:ing|s)?\b/i, 'deploy', /^(?:vercel|netlify|wrangler|firebase|fly|flyctl|railway|heroku|serverless|sls)\b.*\b(?:deploy|--prod|publish|up)\b|^kubectl\s+apply\b|^terraform\s+apply\b/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:publish(?:ing)?|releas(?:e|ing))\b/i, 'publish', /^(?:npm|pnpm|yarn|bun|cargo)\s+publish\b|^gh\s+release\s+create\b/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:open(?:ing)?|creat(?:e|ing)|rais(?:e|ing))\s+(?:a\s+|any\s+)?(?:pull request|pr)s?\b/i, 'opening a pull request', /^gh\s+pr\s+create\b|^glab\s+mr\s+create\b/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:use|run)\s+sudo\b/i, 'sudo', /^$/],
	[/\b(?:do not|don't|dont|never|no)\s+(?:ever\s+)?(?:delet(?:e|ing)|remov(?:e|ing))\s+(?:any\s+)?files?\b/i, 'deleting files', /^(?:rm|rmdir|unlink|trash)\b|^git\s+rm\b/],
];

/** "use pnpm, not npm" / "always use pnpm": the tools the rule rules out. */
const TOOL_FAMILIES: readonly (readonly string[])[] = [['npm', 'pnpm', 'yarn', 'bun'], ['pip', 'poetry', 'uv', 'pipenv', 'conda'], ['jest', 'vitest', 'mocha'], ['docker', 'podman']];

function cleanPath(raw: string): string | undefined {
	const path = raw.replace(/^['"(]+|['"),.:;]+$/g, '');
	if (!path || path.length > 120 || /^https?:/i.test(path) || /^\d+(?:\.\d+)*$/.test(path) || /^(?:e\.g|i\.e|etc)\.?$/i.test(path)) {
		return undefined;
	}
	return path;
}

/** What of a rule can be checked against a turn's record. Empty for rules about style, tone or approach. */
export function ruleCheck(text: string): IRuleCheck {
	const paths: string[] = [];
	const onlyPaths: string[] = [];
	const commands: { label: string; pattern: RegExp }[] = [];

	const only = ONLY_EDIT.test(text);
	const leave = LEAVE_ALONE.test(text);
	if (only || leave) {
		const target = only ? onlyPaths : paths;
		for (const match of text.matchAll(NAMED_PATH)) {
			const path = cleanPath(match[1] ?? match[2] ?? '');
			if (path && !target.includes(path)) {
				target.push(path);
			}
		}
		for (const match of text.matchAll(NAMED_FOLDER)) {
			const name = match[1];
			if (!/^(?:the|a|an|this|that|any|other|same|root|project|src|source)$/i.test(name) && !target.some(path => path.includes(name))) {
				target.push(`${name}/`);
			}
		}
		if (leave) {
			for (const [pattern, files] of WELL_KNOWN) {
				if (files.length && pattern.test(text)) {
					paths.push(...files.filter(file => !paths.includes(file)));
				}
			}
		}
	}

	for (const [said, label, pattern] of FORBIDDEN_COMMANDS) {
		if (said.test(text)) {
			commands.push({ label, pattern });
		}
	}
	const lower = text.toLowerCase();
	for (const family of TOOL_FAMILIES) {
		const wanted = family.find(tool => new RegExp(`\\b(?:always\\s+use|only\\s+use|use|stick to)\\s+\`?${tool}\`?\\b`).test(lower));
		const banned = family.filter(tool => new RegExp(`\\b(?:do not|don't|dont|never|not|instead of|no)\\s+(?:use\\s+|run\\s+)?\`?${tool}\`?\\b`).test(lower));
		const out = wanted ? family.filter(tool => tool !== wanted && (banned.includes(tool) || /\b(?:always|only|never|instead of|not)\b/.test(lower))) : banned;
		for (const tool of out) {
			if (tool !== wanted) {
				commands.push({ label: tool, pattern: new RegExp(`^${tool}3?\\s+\\S`) });
			}
		}
	}
	return { paths, onlyPaths, commands };
}

/** A named path covers a file: the same file, a file inside the folder, or a `*` glob match on the name or tail. */
export function pathCovers(named: string, file: string): boolean {
	const target = named.replace(/\\/g, '/').replace(/^\.\//, '');
	const path = file.replace(/\\/g, '/');
	if (target.includes('*')) {
		const pattern = new RegExp(`(?:^|/)${target.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}(?:/|$)`);
		return pattern.test(path);
	}
	if (target.endsWith('/')) {
		const folder = target.replace(/^\/+|\/+$/g, '');
		return new RegExp(`(?:^|/)${folder.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}/`).test(path);
	}
	if (samePath(path, target)) {
		return true;
	}
	// A bare name without an extension may be a folder ("src/legacy").
	return !/\.[A-Za-z0-9]+$/.test(target) && new RegExp(`(?:^|/)${target.replace(/^\/+/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&')}/`).test(path);
}

/** The pinned rules a finished turn broke, with the edit or command that broke each. One finding per rule and piece of evidence. */
export function checkRules(rules: readonly IPinnedRule[], evidence: ITurnEvidence): IRuleViolation[] {
	const out: IRuleViolation[] = [];
	const seen = new Set<string>();
	const add = (rule: IPinnedRule, what: string, callId: string | undefined) => {
		const key = `${rule.id}\n${what}`;
		if (!seen.has(key)) {
			seen.add(key);
			out.push({ ruleId: rule.id, rule: rule.text, evidence: what, ...(callId ? { callId } : {}) });
		}
	};
	for (const rule of rules) {
		const check = ruleCheck(rule.text);
		if (check.paths.length || check.onlyPaths.length) {
			for (const file of evidence.files) {
				if (check.paths.some(path => pathCovers(path, file.path))) {
					add(rule, `${file.verb} ${file.path}`, file.callId);
				} else if (check.onlyPaths.length && !check.onlyPaths.some(path => pathCovers(path, file.path))) {
					add(rule, `${file.verb} ${file.path}`, file.callId);
				}
			}
		}
		if (check.commands.length || /\bsudo\b/i.test(rule.text)) {
			for (const command of evidence.commands) {
				for (const piece of shellPieces(command.command)) {
					const bare = bareCommand(piece);
					const hit = check.commands.find(candidate => candidate.pattern.source !== '^$' && candidate.pattern.test(bare))
						?? (check.commands.some(candidate => candidate.label === 'sudo') && /^(?:[A-Za-z_]\w*=\S*\s+)*sudo\b/.test(piece.trim()) ? { label: 'sudo' } : undefined);
					if (hit) {
						add(rule, `Ran ${clipLine(piece, 100)}`, command.callId);
					}
				}
			}
		}
	}
	return out;
}
