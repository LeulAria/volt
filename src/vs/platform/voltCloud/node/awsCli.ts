/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs the AWS CLI: argument arrays only (never a shell), JSON out, errors classified and
// stripped of anything that looks like a credential. Access keys reach the CLI only through its
// environment, never its arguments.

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { delimiter, join } from '../../../base/common/path.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import { buildCatalog, parseOfferings, parsePrice, pricingFilters, shortlistTypeNames } from '../common/cloudCatalog.js';
import { redactCredentials } from '../common/cloudBootstrap.js';
import type { ICloudInstanceType } from '../common/voltCloud.js';

export interface IProcessResult {
	/** The exit code; undefined when the process could not run or was killed. */
	readonly code: number | undefined;
	readonly stdout: string;
	readonly stderr: string;
	/** `ENOENT` when the program is not installed, `ETIMEDOUT` when it ran out of time. */
	readonly errorCode?: string;
}

export interface IProcessOptions {
	readonly env?: NodeJS.ProcessEnv;
	readonly input?: string;
	readonly timeoutMs?: number;
	readonly token?: CancellationToken;
	readonly maxBuffer?: number;
}

/** Runs a program with arguments. Injectable, so tests never start a process. */
export type ProcessRunner = (file: string, args: readonly string[], options: IProcessOptions) => Promise<IProcessResult>;

/** Where command-line tools live when the app was opened from the Finder (whose PATH has none of them). */
const TOOL_DIRS = process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin'];

/** The environment's PATH with the usual tool folders added. */
export function toolPath(env: NodeJS.ProcessEnv = process.env): string {
	const dirs = (env['PATH'] ?? '').split(delimiter).filter(Boolean);
	for (const dir of TOOL_DIRS) {
		if (!dirs.includes(dir)) {
			dirs.push(dir);
		}
	}
	return dirs.join(delimiter);
}

/** The full path of a program on the tool path, or undefined. */
export async function findExecutable(name: string, extraDirs: readonly string[] = []): Promise<string | undefined> {
	const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name];
	for (const dir of [...toolPath().split(delimiter), ...extraDirs]) {
		for (const candidate of names) {
			const file = join(dir, candidate);
			try {
				await fs.access(file, fs.constants.X_OK);
				return file;
			} catch {
				// not here
			}
		}
	}
	return undefined;
}

export const runProcess: ProcessRunner = (file, args, options) => {
	return new Promise<IProcessResult>(resolve => {
		if (options.token?.isCancellationRequested) {
			resolve({ code: undefined, stdout: '', stderr: 'Cancelled', errorCode: 'ECANCELED' });
			return;
		}
		const child = execFile(file, [...args], {
			env: options.env,
			timeout: options.timeoutMs ?? 60_000,
			maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
			windowsHide: true,
			encoding: 'utf8',
		}, (error, stdout, stderr) => {
			listener?.dispose();
			if (!error) {
				resolve({ code: 0, stdout, stderr });
				return;
			}
			const failure = error as NodeJS.ErrnoException & { killed?: boolean; code?: string | number };
			const errorCode = typeof failure.code === 'string' ? failure.code : failure.killed ? 'ETIMEDOUT' : undefined;
			resolve({ code: typeof failure.code === 'number' ? failure.code : undefined, stdout, stderr: stderr || failure.message, errorCode });
		});
		const listener = options.token?.onCancellationRequested(() => child.kill());
		if (options.input !== undefined) {
			child.stdin?.end(options.input);
		}
	});
};

export type AwsErrorKind =
	/** The caller may not do this; `action` says what (`iam:PassRole`). */
	| 'denied'
	| 'expiredToken'
	| 'noCredentials'
	| 'invalidClientTokenId'
	| 'throttled'
	/** `--dry-run` and the call would have worked. */
	| 'dryRunOk'
	/** What was asked about does not exist. */
	| 'notFound'
	| 'notInstalled'
	| 'timeout'
	| 'other';

export interface IAwsErrorInfo {
	readonly kind: AwsErrorKind;
	/** The service's error code (`UnauthorizedOperation`, `NoSuchEntity`). */
	readonly code?: string;
	/** For `denied`: the action, e.g. `ec2:RunInstances`. */
	readonly action?: string;
	/** Redacted, one line. */
	readonly message: string;
}

export class AwsCliError extends Error implements IAwsErrorInfo {
	readonly kind: AwsErrorKind;
	readonly code?: string;
	readonly action?: string;

	constructor(info: IAwsErrorInfo) {
		super(info.message);
		this.name = 'AwsCliError';
		this.kind = info.kind;
		this.code = info.code;
		this.action = info.action;
	}
}

export function isAwsError(error: unknown, kind?: AwsErrorKind): error is AwsCliError {
	return error instanceof AwsCliError && (kind === undefined || error.kind === kind);
}

/** `ec2 run-instances` → `ec2:RunInstances`: the action a command needs, when the message does not say. */
export function actionOfCommand(args: readonly string[]): string | undefined {
	const words = args.filter(arg => !arg.startsWith('-'));
	if (words.length < 2 || !/^[a-z0-9-]+$/.test(words[0]) || !/^[a-z0-9-]+$/.test(words[1])) {
		return undefined;
	}
	const service = words[0] === 'resourcegroupstaggingapi' ? 'tag' : words[0];
	return `${service}:${words[1].split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('')}`;
}

/** What went wrong, from the CLI's error text. */
export function classifyAwsError(stderr: string, args: readonly string[] = [], secrets: readonly string[] = []): IAwsErrorInfo {
	const text = redactCredentials(stderr, secrets).trim();
	const message = text.replace(/\s+/g, ' ').slice(0, 600) || 'The AWS CLI failed without a message.';
	const code = /An error occurred \(([A-Za-z0-9_.]+)\)/.exec(text)?.[1];

	if (code === 'DryRunOperation') {
		return { kind: 'dryRunOk', code, message };
	}
	if (code && /^(AccessDenied\w*|UnauthorizedOperation|AuthorizationError\w*|AccessDeniedException|Client\.UnauthorizedOperation)$/.test(code) || /is not authorized to perform/i.test(text)) {
		const action = /not authorized to perform:?\s+([A-Za-z0-9-]+:[A-Za-z0-9*]+)/i.exec(text)?.[1] ?? actionOfCommand(args);
		return { kind: 'denied', code, action, message };
	}
	if (code && /^(ExpiredToken\w*|RequestExpired|TokenRefreshRequired)$/.test(code) || /token (?:has|is) expired|sso session .* (?:expired|invalid)|Error when retrieving token from sso|Your session has expired/i.test(text)) {
		return { kind: 'expiredToken', code, message };
	}
	if (/Unable to locate credentials|NoCredentials|could not be found\s*$|The config profile \(.*\) could not be found|Partial credentials found/i.test(text)) {
		return { kind: 'noCredentials', code, message };
	}
	if (code && /^(InvalidClientTokenId|UnrecognizedClientException|AuthFailure|SignatureDoesNotMatch|InvalidAccessKeyId)$/.test(code)) {
		return { kind: 'invalidClientTokenId', code, message };
	}
	if (code && /^(Throttling\w*|ThrottlingException|RequestLimitExceeded|TooManyRequestsException|RequestThrottled\w*)$/.test(code) || /Rate exceeded/i.test(text)) {
		return { kind: 'throttled', code, message };
	}
	if (code && /(NotFound|NoSuchEntity|ParameterNotFound|ResourceNotFoundException|NoSuchKey)/.test(code) || (code === 'ValidationError' && /does not exist/i.test(text))) {
		return { kind: 'notFound', code, message };
	}
	return { kind: 'other', code, message };
}

export interface IAwsOptions {
	readonly profile?: string;
	readonly region?: string;
	/** Added to the CLI's environment; the only way access keys are passed. */
	readonly env?: Record<string, string>;
	readonly input?: string;
	readonly timeoutMs?: number;
	readonly token?: CancellationToken;
	/** Return stdout as text instead of parsing JSON (for commands that have no JSON output). */
	readonly text?: boolean;
	/** The program to run (default `aws` from the tool path). */
	readonly file?: string;
	readonly runner?: ProcessRunner;
	/** Waits between throttling retries, for tests. */
	readonly retryDelayMs?: number;
	/** Values that must never appear in an error (keys Volt holds), on top of the pattern scan. */
	readonly secrets?: readonly string[];
	readonly log?: (message: string) => void;
}

const THROTTLE_RETRIES = 3;

/**
 * Runs `aws <args>` and resolves its JSON (or its text with `text`). Rejects with an AwsCliError.
 * Throttling is retried three times, backing off.
 */
export async function runAws(args: readonly string[], o: IAwsOptions = {}): Promise<unknown> {
	const full = [...args, '--no-cli-pager'];
	if (!o.text) {
		full.push('--output', 'json');
	}
	if (o.profile) {
		full.push('--profile', o.profile);
	}
	if (o.region) {
		full.push('--region', o.region);
	}
	const env: NodeJS.ProcessEnv = { ...process.env, ...o.env, AWS_PAGER: '', PATH: toolPath() };
	if (o.env?.['AWS_ACCESS_KEY_ID']) {
		// Pasted keys are the whole identity: a profile or a stale session token must not mix in.
		delete env['AWS_PROFILE'];
		if (!o.env['AWS_SESSION_TOKEN']) {
			delete env['AWS_SESSION_TOKEN'];
		}
	}
	const secrets = [...(o.secrets ?? []), ...Object.entries(o.env ?? {}).filter(([key]) => /SECRET|TOKEN|ACCESS_KEY/i.test(key)).map(([, value]) => value)];
	const runner = o.runner ?? runProcess;
	const command = redactCredentials(`aws ${args.slice(0, 2).join(' ')}`, secrets);

	for (let attempt = 0; ; attempt++) {
		const result = await runner(o.file ?? 'aws', full, { env, input: o.input, timeoutMs: o.timeoutMs, token: o.token });
		if (result.code === 0) {
			if (o.text) {
				return result.stdout;
			}
			const body = result.stdout.trim();
			if (!body) {
				return undefined;
			}
			try {
				return JSON.parse(body);
			} catch {
				throw new AwsCliError({ kind: 'other', message: `${command} did not answer with JSON.` });
			}
		}
		if (result.errorCode === 'ENOENT') {
			throw new AwsCliError({ kind: 'notInstalled', message: 'The AWS CLI is not installed.' });
		}
		if (result.errorCode === 'ETIMEDOUT') {
			throw new AwsCliError({ kind: 'timeout', message: `${command} did not answer in time.` });
		}
		const info = classifyAwsError(result.stderr || result.stdout, args, secrets);
		if (info.kind === 'throttled' && attempt < THROTTLE_RETRIES && !o.token?.isCancellationRequested) {
			o.log?.(`[volt cloud] ${command} was throttled; retry ${attempt + 1} of ${THROTTLE_RETRIES}`);
			await new Promise<void>(resolve => setTimeout(resolve, (o.retryDelayMs ?? 800) * 2 ** attempt));
			continue;
		}
		if (info.kind !== 'dryRunOk' && info.kind !== 'notFound') {
			o.log?.(`[volt cloud] ${command} failed (${info.kind}${info.action ? ` ${info.action}` : ''}): ${info.message}`);
		}
		throw new AwsCliError(info);
	}
}

/** Runs `tasks` with at most `limit` at once, keeping their order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await task(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

/**
 * The shortlist for a region with its prices, from the account: which shortlisted types the region
 * offers, their sizes, and each one's on-demand Linux price. A price that cannot be read (the Price
 * List API needs `pricing:GetProducts`) is left out; the types still come back.
 */
export async function fetchCatalog(region: string, o: IAwsOptions = {}): Promise<ICloudInstanceType[]> {
	const options: IAwsOptions = { ...o, region };
	const offerings = await runAws(['ec2', 'describe-instance-type-offerings', '--location-type', 'region', '--filters', `Name=instance-type,Values=${shortlistTypeNames().join(',')}`], options);
	const offered = [...parseOfferings(offerings)];
	if (!offered.length) {
		return [];
	}
	const prices = new Map<string, number>();
	const [instanceTypes] = await Promise.all([
		runAws(['ec2', 'describe-instance-types', '--instance-types', ...offered], options),
		// The Price List API lives in us-east-1 and answers for every region.
		mapLimit(offered, 6, async type => {
			try {
				const price = parsePrice(await runAws(['pricing', 'get-products', '--service-code', 'AmazonEC2', '--filters', ...pricingFilters(type, region), '--max-results', '1'], { ...o, region: 'us-east-1' }));
				if (price !== undefined) {
					prices.set(type, price);
				}
			} catch {
				// no price for this one
			}
		}),
	]);
	return buildCatalog(instanceTypes, offerings, prices);
}
