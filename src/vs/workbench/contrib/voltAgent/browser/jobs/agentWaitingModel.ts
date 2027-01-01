/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { formatTimerCountdown } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { formatJobClock } from '../../../../services/voltRuntime/common/jobs/jobWatch.js';
import { isWatchLive } from '../../../../services/voltRuntime/common/terminals/watchedTasks.js';
import type { IAgentPrLink } from '../../common/agentPullRequests.js';
import type { IWatchedTaskView } from '../terminals/agentWatchedTasks.js';
import type { IAgentJobWait } from './agentJobWaits.js';
import type { IAgentTimer } from './agentTimers.js';

/**
 * - `job`: a job Volt checks for the agent (watch_job), or a command the agent left running.
 * - `task`: a command Volt runs again until it passes (task_watch).
 * - `pullRequest`: a pull request Volt watches for the chat (watch_pull_request).
 * - `timer`: a timer the agent set for itself (timer_set).
 */
export type AgentWaitKind = 'job' | 'task' | 'pullRequest' | 'timer';

/** One thing an idle chat still waits on, as the composer's waiting chip shows it. */
export interface IAgentWait {
	readonly kind: AgentWaitKind;
	/** Its id in the service that owns it (a job, watched task or timer id; a pull request's key). */
	readonly id: string;
	readonly title: string;
	/** How far along it says it is, in its own words: "3/16 jobs", "40%", "2/5 checks". */
	readonly progress?: string;
	/** When the wait began: its clock, while it says nothing of its progress. */
	readonly since: number;
	/** A timer: when it fires next (a countdown in place of the clock). */
	readonly until?: number;
	/** A timer whose command runs right now. */
	readonly firing?: boolean;
	/** It has output to open (an agent's background command, a watched task's terminal). */
	readonly openable?: boolean;
}

/** What the chat's services know of its waits. Each list is the owning service's own, read as it is. */
export interface IAgentWaitSources {
	readonly jobs: readonly IAgentJobWait[];
	readonly tasks: readonly IWatchedTaskView[];
	readonly pullRequests: readonly IAgentPrLink[];
	readonly timers: readonly IAgentTimer[];
}

/** A check's own line stands in the chip up to this length; a longer one gives way to the share it names. */
const PROGRESS_TEXT_MAX = 24;

/** "3/16 jobs" when the check's line is that short, else "19%"; undefined while the job says nothing of its progress. */
export function jobProgressText(job: Pick<IAgentJobWait, 'line' | 'progress'>): string | undefined {
	if (job.progress === undefined) {
		return undefined;
	}
	const line = job.line?.trim();
	return line && line.length <= PROGRESS_TEXT_MAX ? line : `${Math.round(job.progress * 100)}%`;
}

/** "2/5 checks" while a watched pull request's checks still run. */
function checksProgressText(link: IAgentPrLink): string | undefined {
	const checks = link.snapshot?.checks;
	return checks && checks.total > 0 && checks.pending > 0
		? localize('voltAgent.waiting.checks', "{0}/{1} checks", checks.total - checks.pending, checks.total)
		: undefined;
}

/**
 * Everything an idle chat waits on, the one that says most first: jobs and watched tasks (work in
 * progress, oldest first), then watched pull requests, then timers (the next to fire first). Ended
 * jobs and tasks are no waits: they have their own rows and cards.
 */
export function collectAgentWaits(sources: IAgentWaitSources): IAgentWait[] {
	const jobs = sources.jobs
		.filter(job => job.state === 'running')
		.map((job): IAgentWait => {
			const progress = jobProgressText(job);
			return { kind: 'job', id: job.id, title: job.title, since: job.startedAt, ...(progress ? { progress } : {}), ...(job.source === 'agent-task' ? { openable: true } : {}) };
		});
	const tasks = sources.tasks
		.filter(task => isWatchLive(task.state))
		.map((task): IAgentWait => {
			const attempt = task.attempts.length;
			const progress = task.state === 'fixing'
				? localize('voltAgent.waiting.fixing', "fixing, attempt {0}/{1}", Math.max(1, attempt), task.maxAttempts)
				: attempt > 1 ? localize('voltAgent.waiting.attempt', "attempt {0}/{1}", attempt, task.maxAttempts) : undefined;
			return { kind: 'task', id: task.id, title: task.title, since: task.startedAt, ...(progress ? { progress } : {}), ...(task.terminalId ? { openable: true } : {}) };
		});
	const work = [...jobs, ...tasks].sort((a, b) => a.since - b.since);
	const pullRequests = sources.pullRequests
		.filter(link => !!link.watch)
		.map((link): IAgentWait => {
			const progress = checksProgressText(link);
			return { kind: 'pullRequest', id: link.key, title: localize('voltAgent.waiting.pullRequest', "Watching pull request #{0}", link.number), since: link.watch!.startedAt, ...(progress ? { progress } : {}) };
		})
		.sort((a, b) => a.since - b.since);
	const timers = [...sources.timers]
		.sort((a, b) => a.nextAt - b.nextAt)
		.map((timer): IAgentWait => ({ kind: 'timer', id: timer.id, title: timer.title, since: timer.waitFrom, until: timer.nextAt, ...(timer.state === 'running' ? { firing: true } : {}) }));
	return [...work, ...pullRequests, ...timers];
}

/**
 * The muted text after a wait's title: its own progress, a timer's countdown, else how long it has
 * run. Empty for a watched pull request with no checks running: it is watched until it merges, and
 * a clock counting days says nothing.
 */
export function agentWaitStatus(wait: IAgentWait, now: number): string {
	if (wait.progress) {
		return wait.progress;
	}
	if (wait.until !== undefined) {
		return wait.firing
			? localize('voltAgent.waiting.timerRunning', "running")
			: localize('voltAgent.waiting.timerIn', "in {0}", formatTimerCountdown(wait.until - now));
	}
	return wait.kind === 'pullRequest' ? '' : formatJobClock(now - wait.since);
}

/** What its stop does, said before the click: stopping a wait is not stopping the work. */
export function agentWaitStopLabel(wait: IAgentWait): string {
	switch (wait.kind) {
		case 'job': return localize('voltAgent.waiting.stopJob', "Stop waiting (the job keeps running, and the agent is not told when it ends)");
		case 'task': return localize('voltAgent.waiting.stopTask', "Stop the task (nothing runs it again)");
		case 'pullRequest': return localize('voltAgent.waiting.stopPullRequest', "Stop watching the pull request");
		case 'timer': return localize('voltAgent.waiting.stopTimer', "Cancel timer (it never fires again)");
	}
}

/** The chip for a screen reader: "Waiting: Deploy to staging, 3/16 jobs, and 2 more". */
export function agentWaitSummary(waits: readonly IAgentWait[], now: number): string {
	const first = waits[0];
	if (!first) {
		return '';
	}
	const more = waits.length - 1;
	const what = [first.title, agentWaitStatus(first, now)].filter(part => !!part).join(', ');
	return more > 0
		? localize('voltAgent.waiting.summaryMore', "Waiting: {0}, and {1} more", what, more)
		: localize('voltAgent.waiting.summary', "Waiting: {0}", what);
}
