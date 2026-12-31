/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CLAUDE_SESSION_OPTIONS, CLAUDE_SESSION_TITLE, claudeLazyToolsPlugin, claudeWorkRulesMeta, isClaudePlaceholderTitle } from '../../common/harness/claudeWorkRules.js';
import { isVoltNoteTitle } from '../../common/history/agentHistoryLog.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { bareTaskToolName } from '../../common/orchestration/agentTasks.js';
import { raceTimeout, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IAccessDecision, IAccessGate, IAccessRequest, ICompiledPolicy } from '../../common/access/accessTypes.js';
import { IProviderAccessBridge } from '../../common/access/providerAccessBridge.js';
import { classifyRisk } from '../../common/access/riskClassifier.js';
import { compactionEventsFromAcpUpdate } from '../../common/acpCompaction.js';
import { IAcpNotice, noticesFromAcpPayload, noticesFromAcpUpdate } from '../../common/acpNotices.js';
import { acpModeForVoltMode, collectAcpToolDiffs, collectAcpToolInput, collectAcpToolLocations, IAcpSessionMode } from '../../common/acpToolInput.js';
import { IVoltEvent } from '../../common/events.js';
import { parseTokenUsage, withoutPlaceholderWindow } from '../../common/tokenUsage.js';
import { VoltMode } from '../../common/modes.js';
import { IProviderProfile } from '../../common/profiles.js';
import { IAgentMessage, IAgentProvider, IAgentSandboxStart, IAgentSessionHandle, IAgentStartRequest, IDetectResult, IModelImage, IModelInfo, subagentProfile } from '../../common/providers.js';
import { isSandboxUnavailableError, sandboxPlatformUnavailable, sandboxUnavailableError } from '../../common/access/sandboxRefusal.js';
import { DEFAULT_ACP_CAPABILITIES } from '../../common/capabilities.js';
import { IVoltExecContext, IVoltSandboxEvent, IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { voltExec } from '../../common/execContext.js';
import { codexSandboxValue, IVoltSandboxRequest, loopbackPort, sandboxLaunchKey, sandboxStrategy, SandboxStrategy } from '../../../../../platform/voltSandbox/common/sandboxPolicy.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { isAbsolute } from '../../../../../base/common/path.js';
import { isVoltHostTool, IVoltHostToolService, IVoltMcpServer, SUBAGENT_HOST_TOOL_GROUPS, VoltHostToolGroup } from '../../common/hostTools.js';
import { isVoltReadOnlyHostTool } from '../../common/hostToolSandbox.js';
import { AgentQuestionDraft, cursorAskQuestionResult, elicitationResult, elicitationToQuestions, IAgentQuestionResponse, parseQuestionDraft } from '../../common/questions.js';
import { mapAcpToolKind } from '../../common/harness/workLog.js';
import { ACP_IDLE_TIMINGS, ACP_STALL_NOTICE_TITLE, declaredToolWaitMs, IdleWatchdog, IIdleStageInfo, IIdleWatchdogTimings, IWatchdogClock, realWatchdogClock } from '../../common/harness/acpStall.js';
import { ACP_RUN_BUDGET, BUDGET_NOTICE_TITLE, IRunSupervisorOptions, RunSupervisor, SupervisorDirective } from '../../common/harness/supervisor.js';
import { acpResourceBlock, AcpResourcePromptBlock } from '../../common/fileAttachments.js';
import { isCursorPlanWall, isCursorPlanWallPrefix, isCursorTransientError, nextCursorFallback, normalizeCursorModelId } from '../../common/harness/cursorQuota.js';
import { turnWriteGate } from '../../common/turnWriteGate.js';
import { accessBridgeFor } from './bridges/accessBridges.js';
import { AcpJsonRpcClient, AcpRequestAbandonedError, IAcpIncomingRequest } from './acpJsonRpc.js';
import { listClaudeModels } from './claudeCatalog.js';
import { acpAdapterOutdated, acpLaunchFor, acpSharedHostEntry, cliAgentDefinition, forgetAcpAdapterBin, listAntigravityModels, listFxModels, listGrokModels, listOpenCodeModels, resolveAcpAdapterBin } from './cliAgents.js';
import { listCodexModels } from './codexAppServer.js';
import { sandboxRefusalLikely } from '../../common/sandboxDenialCheck.js';
import { resolveAntigravityCliModelLabel } from '../../common/models/antigravityModels.js';
import { IModelOptionDescriptor, MODEL_OPTION_REASONING, unionDescriptors } from '../../common/models/modelOptions.js';
import { advertisedModelVariant, applyContextWindowSuffix, applyOptionsToParameterizedId, configUpdatesForOptions, descriptorsFromAcpModel, flattenChoices, formatAgentModelLabel, IAcpAvailableModel, IAcpConfigOption, IAcpModelMeta, isModelConfigOption, metadataForAcpModel, parseParameterizedModelId } from './acpModels.js';

/** `initialize`'s `agentCapabilities.mcpCapabilities`: the MCP transports the agent can connect to. */
type IAcpMcpCapabilities = { http?: boolean; sse?: boolean };

interface IAcpSession {
	handle: IAgentSessionHandle;
	client: AcpJsonRpcClient;
	processId: string;
	configOptions?: IAcpConfigOption[];
	modes?: IAcpSessionMode[];
	/** The read-only mode switched on for a Plan or Ask turn; undefined while the access policy decides. */
	voltModeId?: string;
	policy?: ICompiledPolicy;
	sandbox?: IAgentSandboxStart;
	voltSessionId?: string;
	runId?: string;
	mode?: VoltMode;
	currentModel?: string;
	/** The agent's current session mode, so an unchanged `session/set_mode` is not sent again. */
	currentModeId?: string;
	/** The agent accepts `image` prompt blocks (`promptCapabilities.image`). */
	promptImages?: boolean;
	/** The agent takes `resource` prompt blocks with the file's text (`promptCapabilities.embeddedContext`). */
	promptEmbedded?: boolean;
	/** Slash commands from the agent's last `available_commands_update`, without the slash. */
	commands?: ReadonlySet<string>;
	/**
	 * The prompt turn in flight. `session/update` notifications and agent requests route here, and
	 * only here: a cancelled turn that is still winding down never sees the next turn's updates.
	 */
	turn?: AcpPromptTurn;
	/** Settles once the last `session/prompt` has been answered or abandoned. The next prompt waits for it. */
	settling?: Promise<void>;
	/** The to-do list as it changed between turns (a background subagent's TaskUpdate): the next turn starts from it. */
	pendingPlan?: Extract<IVoltEvent, { type: 'plan' }>;
	/** Volt's lead sent with the last prompt: an agent title cut from it is not the chat's title. */
	lastLead?: string;
	/** Claude's adapter has reported the model's real context window (see `withoutPlaceholderWindow`). */
	windowKnown?: boolean;
	/** Sandbox warnings and denials from before a turn ran (a spawn's `partial` warning): the next turn shows them. */
	pendingSandbox?: IVoltSandboxEvent[];
	/** The config overlay merge of the last turn (`syncSandboxStateAfterTurn`); the next prompt waits for it. */
	stateSync?: Promise<void>;
	/** Notices that came after a turn ended (what that merge kept in the chat): the next turn shows them. */
	pendingNotices?: IAcpNotice[];
	/** Pool key of the setup this session was started with (spares are matched on it). */
	setupKey?: string;
	/** The host MCP servers `session/new` connected (JSON), and what they were derived from. */
	hostMcp?: { readonly sessionId?: string; readonly capabilities?: IAcpMcpCapabilities; readonly servers: string; readonly groups?: readonly VoltHostToolGroup[] };
	/** The agent takes `_session/steering`: a message goes into the running turn without stopping it (Claude, Codex). */
	steering?: boolean;
	/** The agent takes `session/resume` (`sessionCapabilities.resume`): the conversation can continue in another folder. */
	resumable?: boolean;
	/** The harness's own subagents of this session, by child session id (native) or Task call id (Cursor). */
	children?: Map<string, IAcpChild>;
	/** Tool calls that only control a native subagent (Claude's Agent call): their updates are not tool rows. */
	subagentCalls?: Set<string>;
	/** Subagents that ended between turns: the next turn reports their end, so their cards and chats settle. */
	pendingSubagentEnds?: Extract<IVoltEvent, { type: 'subagent.completed' }>[];
	/** Background work the agent started (Claude's `run_in_background` Bash), by task id. Outlives turns. */
	backgroundTasks?: Map<string, IAcpBackgroundTask>;
	/**
	 * A text-only session (`IAgentStartRequest.textOnly`). `ownPrompt`: it runs on Volt's system prompt
	 * with no tools, so Volt's modes and access policy have nothing to switch.
	 */
	textOnly?: { readonly ownPrompt: boolean };
	/** A read of the OS sandbox's refusals is under way (`checkSandboxDenials`); `again`: one more after it, from then; `done`: all of them read. */
	sandboxCheck?: { again?: number; readonly done: Promise<void> };
	/** When each running tool call of a sandboxed agent started (a refusal check reads only its time). */
	toolStarts?: Map<string, number>;
}

/** States of an AIR async task; the last three are final. */
export type AcpBackgroundTaskState = 'running' | 'completed' | 'failed' | 'stopped';

/**
 * Background work an agent runs past the tool call that started it (Claude's `run_in_background`
 * Bash), from the AIR `async_task_*` session updates. Reported whether or not a turn is running.
 */
export interface IAcpBackgroundTask {
	/** The Volt chat (undefined until the session ran a turn for one). */
	readonly sessionId: string | undefined;
	/** The agent's session id. */
	readonly providerSessionId: string;
	readonly taskId: string;
	readonly name?: string;
	readonly description?: string;
	readonly taskType?: string;
	readonly state: AcpBackgroundTaskState;
	/** How it ended, once it did. */
	readonly summary?: string;
	/** The file the agent writes the task's output to. */
	readonly outputFilePath?: string;
	/** The tool call that started it. */
	readonly toolCallId?: string;
}

/** A harness subagent Volt has seen start: what its card shows and what its report is. */
interface IAcpChild {
	readonly title: string;
	parentToolCallId?: string;
	/** The child's own messages; the last one is its report. */
	text: string;
	ended?: boolean;
	/** Pauses the current turn's quiet clock while the child runs: a subagent in a long command prints nothing for minutes. */
	hold?: { dispose(): void };
}

/** A session started ahead of time that no chat owns yet. */
interface IAcpSpare {
	readonly key: string;
	/** The chat the spare was started for (its host MCP URL names it). */
	readonly sessionId: string | undefined;
	readonly startedAt: number;
	readonly session: Promise<IAcpSession>;
	expiry?: ReturnType<typeof setTimeout>;
	/** When `expiry` stops the spare. */
	expiresAt?: number;
}

/** Knobs for supervision; tests swap the clock and shorten the timings. */
export interface IAcpSupervisionOptions {
	readonly idle?: IIdleWatchdogTimings;
	readonly clock?: IWatchdogClock;
	readonly supervisor?: IRunSupervisorOptions;
	/** How long a cancelled `session/prompt` may take to answer before Volt stops waiting. */
	readonly cancelLingerMs?: number;
}

type TurnFollowUp = { readonly reason: 'stall' | 'steer'; readonly prompt: IAcpPromptBlock[] };

type IAcpPromptBlock = { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string } | AcpResourcePromptBlock;

/** One `send()`: the event queue the generator drains plus the state supervision needs. */
class AcpPromptTurn {
	private readonly queue: IVoltEvent[] = [];
	private waiting: (() => void) | undefined;
	/** `run.end` is queued; nothing else is accepted. */
	ended = false;
	/** The prompt loop returned; the generator stops once the queue is empty. */
	private done = false;
	userCancelled = false;
	followUp: TurnFollowUp | undefined;
	/** What the in-flight `session/prompt` sent; a stall before any activity sends it again. */
	lastPrompt: IAcpPromptBlock[] = [];
	/** The in-flight `session/prompt`: cancelling it abandons the reply. */
	promptCts: CancellationTokenSource | undefined;
	/** `session/cancel` already went out for the in-flight prompt. */
	cancelSentFor: CancellationTokenSource | undefined;
	assistant = '';
	usedTools = false;
	held: IVoltEvent[] = [];
	readonly seenNotices = new Set<string>();
	watchdog!: IdleWatchdog;
	supervisor!: RunSupervisor;

	constructor(readonly runId: string) { }

	push(event: IVoltEvent): void {
		if (this.ended) {
			return;
		}
		if (event.type === 'run.end') {
			this.ended = true;
		}
		this.queue.push(event);
		this.wake();
	}

	finish(): void {
		this.done = true;
		this.wake();
	}

	async next(): Promise<IVoltEvent | undefined> {
		while (!this.queue.length) {
			if (this.done || this.ended) {
				return undefined;
			}
			await new Promise<void>(resolve => { this.waiting = resolve; });
			this.waiting = undefined;
		}
		return this.queue.shift();
	}

	/** Linger timers stay armed: the next turn waits on them if the agent never answers its cancel. */
	dispose(): void {
		this.watchdog?.dispose();
	}

	private wake(): void {
		this.waiting?.();
	}
}

export interface IAcpFileWrite {
	readonly sessionId: string;
	readonly runId: string;
	readonly uri: URI;
	/** The file's text before this write; undefined when the write created it. */
	readonly before: string | undefined;
}

interface ISessionNewResponse {
	sessionId: string;
	modes?: { currentModeId?: string; availableModes?: IAcpSessionMode[] };
	configOptions?: IAcpConfigOption[];
	models?: { availableModels?: IAcpAvailableModel[]; currentModelId?: string };
}

/** Opting in makes Cursor expose per model reasoning, context, and fast toggles. */
/**
 * Session-failure titles are the sentence the CLI shows for a limit, retry, or sign-in.
 * Notices stay off: with that capability the adapter drops info-level lines instead of sending them.
 */
const ACP_CLIENT_CAPABILITIES = {
	fs: { readTextFile: true, writeTextFile: true },
	terminal: false,
	// Form elicitations are how Claude's AskUserQuestion (and Codex's request-user-input) reach the question tray.
	elicitation: { form: {} },
	// Compaction as its own entity (`compaction_update`): Claude and Codex then report when it starts and ends,
	// the summary they kept and the tokens before and after, instead of a generic "Compact conversation" tool call.
	session: { compaction: {} },
	_meta: {
		parameterizedModelPicker: true,
		jetbrains: {
			air: {
				version: 1,
				// Native subagent sessions: Claude and Codex announce each subagent, stream its own
				// updates under its session id, and report how it ended (.aInsp/research/cursor-subagents-protocol.md section 2.4).
				// Async tasks: Claude reports `run_in_background` commands as `async_task_*` updates (see onDidChangeBackgroundTasks).
				capabilities: ['sessionFailure', 'nativeSubagentSessions', 'asyncTasks'],
			},
		},
	},
};

const MODEL_PROBE_TIMEOUT_MS = 8000;
/** The longest the next prompt waits for the last turn's config overlay merge (`syncSandboxStateAfterTurn`). */
const SANDBOX_STATE_SYNC_WAIT_MS = 3_000;
/** A merge slower than this is logged: it holds up a follow-up prompt that comes quickly. */
const SANDBOX_STATE_SYNC_SLOW_MS = 1_000;
const MAX_TRANSPORT_RESUMES = 2;
const TRANSPORT_RESUME_DELAY_MS = 1500;

/** Cursor waits 6 s for a soft-cancelled stream to end before cutting it (`softCancelLingerMs`). */
const PROMPT_CANCEL_LINGER_MS = 6_000;
/**
 * A text-only session's next request waits on its cancelled one: a prediction nobody wants any more
 * is cut loose after this long, so the next keystroke's request goes out.
 */
const TEXT_ONLY_CANCEL_LINGER_MS = 750;
/** A spare session nobody adopted is stopped after this long; its process holds a model connection. */
const SPARE_TTL_MS = 10 * 60_000;
const MAX_SPARES = 2;
/** Sandbox events kept per session (or spawn) until a turn shows them. */
const MAX_PENDING_SANDBOX_EVENTS = 20;
/** A failed call whose start Volt did not see: its refusal check reads this far back. */
const SANDBOX_CHECK_LOOKBACK_MS = 2 * 60_000;
/** A background command that failed may have been refused any time since it started. */
const SANDBOX_BACKGROUND_LOOKBACK_MS = 15 * 60_000;
/** How long a turn's end waits for a refusal read still under way (`log show` takes 0.8-2.6 s here). */
const SANDBOX_CHECK_END_WAIT_MS = 4_000;
const MAX_TRACKED_TOOL_STARTS = 200;
/** Spawn ids whose sandbox events wait for a session; older ones are dropped first. */
const MAX_EARLY_SANDBOX_SPAWNS = 16;

const STALL_RESUME_TEXT = 'Your previous response stopped making progress and was interrupted. Continue exactly where you left off; do not repeat work that is already done.';

/** A CLI that has not answered `initialize` by now is not going to. */
const ACP_INITIALIZE_TIMEOUT_MS = 45_000;
/** `session/new` connects the session's MCP servers (cursor-agent waits up to 60s for each). */
const ACP_SESSION_NEW_TIMEOUT_MS = 120_000;
/**
 * `session/set_mode` and `session/set_config_option`: a quick write on the agent's side. One that
 * never answers fails like a rejected option (the session keeps the agent's own default) instead of
 * holding the chat on "Thinking" before the prompt's watchdog even exists.
 */
const ACP_CONFIG_TIMEOUT_MS = 30_000;

/** Past this much text Cursor's reply is no plan-wall banner (that is one short line); it stops being re-checked per chunk. */
const CURSOR_WALL_SCAN_CHARS = 2048;

/** How long a `which` answer is kept: a found CLI for a while, a missing one briefly (it may be installed any moment). */
const WHICH_FOUND_TTL_MS = 10 * 60_000;
const WHICH_MISSING_TTL_MS = 30_000;
const whichAnswers = new WeakMap<IVoltStdioService, Map<string, { until: number; readonly path: Promise<string | undefined> }>>();

/** `stdio.which`, cached per command: every new session asked again before, a process spawn each time. */
function cachedWhich(stdio: IVoltStdioService, command: string): Promise<string | undefined> {
	let answers = whichAnswers.get(stdio);
	if (!answers) {
		answers = new Map();
		whichAnswers.set(stdio, answers);
	}
	const cached = answers.get(command);
	if (cached && Date.now() < cached.until) {
		return cached.path;
	}
	const entry = { until: Date.now() + WHICH_FOUND_TTL_MS, path: stdio.which(command).catch(() => undefined) };
	void entry.path.then(path => {
		if (!path) {
			entry.until = Math.min(entry.until, Date.now() + WHICH_MISSING_TTL_MS);
		}
	});
	answers.set(command, entry);
	return entry.path;
}

/** The CLI's link to its backend failed, not the model: `RetriableError: Connection stalled`, `[unavailable] PING timed out`, `ECONNRESET`. */
/**
 * A session failure that says the agent process behind the adapter is gone: claude-agent-acp's
 * `transport_lost` / `worker_shutdown`, category `connection` at severity `error`. The same category
 * at severity `warning` is a retry in progress ("Reconnecting to Claude, attempt 1 of 10.": the CLI
 * retrying a dropped API connection itself, ADEMark C5), which must stay a notice: failing the turn
 * on it threw the retry away and restarted the agent into the same outage (round 6, C5 run 1).
 */
export function isLostAgentProcess(notice: { readonly severity: string; readonly failure?: { readonly category: string } }): boolean {
	return notice.failure?.category === 'connection' && notice.severity === 'error';
}

export function isAgentTransportError(message: string): boolean {
	return /RetriableError|Connection stalled|PING timed out|ECONNRESET|ETIMEDOUT|socket hang up|\[(unavailable|aborted|deadline_exceeded)\]/i.test(message);
}

export type AcpQuestionAsker = (sessionId: string, runId: string, draft: AgentQuestionDraft) => Promise<IAgentQuestionResponse>;

/**
 * A permission prompt for one of Volt's own MCP tools (`volt-browser_click: browser_click`,
 * `mcp__volt__ask_question`, Grok's `volt__find_symbol`). Volt judges those calls itself (the host
 * tool gate: sandbox rules, approval in read-only modes), so the agent's own prompt is answered here.
 * The code tools and the Scratch board were missing: in a Supervised chat every code_nav,
 * instant_grep and diagnostics call stopped on a "Run mcp__volt__code_nav?" card, and "Always Run"
 * could not be saved (Claude writes it to the project's `.claude/settings.local.json`, which the
 * sandbox protects).
 */
export function isVoltHostToolPermission(params: unknown): boolean {
	const toolCall = (params as { toolCall?: { title?: unknown; rawInput?: { providerIdentifier?: unknown; toolName?: unknown } } } | undefined)?.toolCall;
	if (!toolCall) {
		return false;
	}
	const known = (name: string) => isVoltHostTool(name) || !!bareTaskToolName(name) || isVoltReadOnlyHostTool(name);
	const raw = toolCall.rawInput;
	if (raw && raw.providerIdentifier === 'volt' && typeof raw.toolName === 'string') {
		return known(raw.toolName);
	}
	const title = typeof toolCall.title === 'string' ? toolCall.title.trim() : '';
	// Without the code tools here, Grok's find_symbol in a council seat (Ask mode) was judged a shell
	// command, refused as "User rejected", and Grok ended its turn: the seat came back cancelled.
	return /^(volt[-:]|mcp__volt__|volt__)/i.test(title) && known(title);
}

function allowOncePermission(params: unknown): unknown {
	const options = (params as { options?: { optionId?: string; kind?: string }[] } | undefined)?.options ?? [];
	const allow = options.find(option => option.kind === 'allow_once') ?? options.find(option => option.kind === 'allow_always') ?? options[0];
	return allow?.optionId ? { outcome: { outcome: 'selected', optionId: allow.optionId } } : { outcome: { outcome: 'cancelled' } };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => setTimeout(() => reject(new Error('ACP request timed out')), ms)),
	]);
}

/** Whether an agent's session title is the start of Volt's lead (an agent cuts its title from the first prompt block). */
export function isTitleFromLead(title: string, lead: string): boolean {
	const flat = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
	const head = flat(title).replace(/(\.\.\.|…)$/, '').trim();
	return head.length >= 6 && flat(lead).startsWith(head);
}

/** Dead resumable sessions remembered until their handle is disposed (see `diedResumable`). */
const MAX_DIED_RESUMABLE = 256;

export class AcpAgentProvider implements IAgentProvider {

	private readonly sessions = new Map<string, IAcpSession>();
	/**
	 * Handles of resumable sessions whose process died under them (the adapter crashed or was killed):
	 * the session is gone from `sessions`, but its transcript is on disk and a new process can continue
	 * it (see `canResume`). Bounded; an entry goes when its handle is disposed.
	 */
	private readonly diedResumable = new Set<string>();
	private readonly bridge: IProviderAccessBridge;
	private gate: IAccessGate | undefined;
	private writeObserver: ((write: IAcpFileWrite) => void) | undefined;
	private questionAsker: AcpQuestionAsker | undefined;
	private supervision: IAcpSupervisionOptions = {};
	private readonly spares = new Map<string, IAcpSpare>();
	/** Every live agent process of this provider (spares too), by spawn id: where its sandbox events go. */
	private readonly byProcess = new Map<string, IAcpSession>();
	/**
	 * Sandbox events for a spawn id no session holds yet. The stdio layer warns about `partial`
	 * isolation as it spawns, before `spawn` has even answered; these wait for the session.
	 */
	private readonly earlySandboxEvents = new Map<string, IVoltSandboxEvent[]>();
	/**
	 * Live agent processes started in the OS sandbox, and ones started without it. A file request
	 * from a process in neither (gone, or never ours) is answered as a sandboxed one: refused.
	 */
	private readonly sandboxedProcesses = new Set<string>();
	private readonly unconfinedProcesses = new Set<string>();
	/** Spawns in flight: only while one is, an unknown spawn id may be one of ours. */
	private spawning = 0;
	private claudePluginsRoot: (() => Promise<URI | undefined>) | undefined;
	private lazyToolsPlugin: Promise<string | undefined> | undefined;
	private readonly _onDidChangeBackgroundTasks = new Emitter<IAcpBackgroundTask>();
	/**
	 * A background task of one of this provider's sessions started, reported progress or ended,
	 * with its full current state. Fires between turns too: the tasks outlive the turn that started them.
	 */
	readonly onDidChangeBackgroundTasks: Event<IAcpBackgroundTask> = this._onDidChangeBackgroundTasks.event;

	constructor(
		readonly id: string,
		readonly label: string,
		private readonly defaultCommand: string,
		private readonly defaultArgs: string[],
		private readonly stdio: IVoltStdioService,
		private readonly workspace: IWorkspaceContextService,
		private readonly fileService: IFileService,
		private readonly logService: ILogService,
		private readonly hostTools?: IVoltHostToolService,
	) {
		this.bridge = accessBridgeFor(id);
		this.stdio.onSandboxEvent?.(event => this.onSandboxEvent(event));
	}

	setAccessGate(gate: IAccessGate): void {
		this.gate = gate;
	}

	/** Answers `cursor/ask_question` and form elicitations with the question tray. */
	setQuestionAsker(asker: AcpQuestionAsker): void {
		this.questionAsker = asker;
	}

	/** Overrides the idle watchdog, run supervisor and clock (tests; future settings). */
	setSupervisionOptions(options: IAcpSupervisionOptions): void {
		this.supervision = options;
	}

	/** Told about every `fs/write_text_file` the agent routes through Volt, with the text it replaced. */
	setFileWriteObserver(observer: (write: IAcpFileWrite) => void): void {
		this.writeObserver = observer;
	}

	setRunContext(session: IAgentSessionHandle, context: { sessionId: string; runId: string; mode: VoltMode }): void {
		const live = this.sessions.get(session.id);
		if (!live) {
			return;
		}
		live.voltSessionId = context.sessionId;
		live.runId = context.runId;
		live.mode = context.mode;
	}

	async allowSandboxDomains(session: IAgentSessionHandle, domains: readonly string[]): Promise<void> {
		const live = this.sessions.get(session.id);
		if (live) {
			await this.stdio.allowSandboxDomains?.(live.processId, domains);
		}
	}

	sandboxProcessId(session: IAgentSessionHandle): string | undefined {
		return this.sessions.get(session.id)?.processId;
	}

	async applyAccessPolicy(session: IAgentSessionHandle, policy: ICompiledPolicy): Promise<void> {
		const live = this.sessions.get(session.id);
		if (!live) {
			return;
		}
		live.policy = policy;
		if (live.voltModeId) {
			// A Plan or Ask turn holds the read-only mode; the policy applies again when it ends.
			return;
		}
		const sessionId = live.handle.providerSessionId ?? live.handle.id;
		const config = this.bridge.translate(policy, { configOptions: live.configOptions, modes: live.modes });
		const strategy = this.sandboxStrategyOf(live);
		// Codex's own sandbox switches off inside Volt's (its `mode` and `sandbox` values). Other agents'
		// options of those names mean other things: Claude's `mode` is its permission mode.
		const updates = (config.configOptions ?? []).map(update => ({ id: update.id, value: this.id === 'codex' ? codexSandboxValue(update.id, update.value, strategy) : update.value }));
		// Independent settings (permission mode, approval policy, sandbox, session mode) go out together
		// instead of one round trip after another; values the session already has are not sent at all.
		const applied = await Promise.all([
			...updates.map(update => this.setConfigOption(live, sessionId, update.id, update.value)),
			config.sessionModeId ? this.setMode(live, sessionId, config.sessionModeId) : Promise.resolve(true),
		]);
		// Replies that crossed may each list the options as they were before the other write.
		updates.forEach((update, i) => {
			if (applied[i]) {
				markConfigValue(live, update.id, update.value);
			}
		});
	}

	/** `session/set_mode`, skipped when the agent is already in that mode. */
	private async setMode(live: IAcpSession, sessionId: string, modeId: string): Promise<boolean> {
		if (live.currentModeId === modeId) {
			return true;
		}
		try {
			await live.client.request('session/set_mode', { sessionId, modeId }, ACP_CONFIG_TIMEOUT_MS);
			live.currentModeId = modeId;
			return true;
		} catch (err) {
			this.logService.trace('[ACP] session/set_mode failed', err);
			return false;
		}
	}

	async detect(profile: IProviderProfile): Promise<IDetectResult> {
		const command = profile.command || this.defaultCommand;
		const path = await this.stdio.which(command);
		return {
			available: !!path,
			version: path,
			authenticated: !!path,
			detail: path ? `Found ${command} at ${path}` : `${command} not found on PATH`,
		};
	}

	/**
	 * Asks the CLI what it can run. Cursor answers the `cursor/list_available_models` extension
	 * with per model config options; other agents expose a `model` select or an
	 * `availableModels` list on the new session. An agent that answers none of these has no
	 * catalog. A signed-out or missing CLI contributes nothing, so the picker does not invent a row.
	 */
	async listModels(profile: IProviderProfile): Promise<IModelInfo[]> {
		if (this.id === 'codex') {
			return listCodexModels(this.stdio, profile.command || this.defaultCommand).catch(() => []);
		}
		if (this.id === 'claude-code') {
			return listClaudeModels(this.stdio).catch(() => []);
		}
		if (this.id === 'antigravity') {
			const listed = await listAntigravityModels(this.stdio, profile.command || this.defaultCommand).catch(() => []);
			if (listed.length) {
				return listed;
			}
		}
		if (this.id === 'opencode') {
			const listed = await this.probeAcpModels(profile);
			return listed.length ? listed : listOpenCodeModels(this.stdio, profile.command || this.defaultCommand).catch(() => []);
		}
		if (this.id === 'grok') {
			const listed = await this.probeAcpModels(profile);
			return listed.length ? listed : listGrokModels(this.stdio, profile.command || this.defaultCommand).catch(() => []);
		}
		if (this.id === 'fx') {
			// Never an ACP probe: fx keeps every session it opens in ~/.fx/sessions.
			return listFxModels(this.stdio, profile.command || this.defaultCommand).catch(() => []);
		}
		return this.probeAcpModels(profile);
	}

	private probeAcpModels(profile: IProviderProfile): Promise<IModelInfo[]> {
		return this.probe(profile, async (client, session) => {
			const listed = await withTimeout(
				client.request<{ models?: IAcpAvailableModel[] }>('cursor/list_available_models', {}),
				MODEL_PROBE_TIMEOUT_MS,
			).catch(() => undefined);
			if (listed?.models?.length) {
				return this.collapseModels(listed.models.map(model => {
					const value = model.value ?? '';
					const { base, params } = parseParameterizedModelId(value);
					return this.toModelInfo(
						value,
						formatAgentModelLabel(this.label, base || model.name, model.name),
						descriptorsFromAcpModel(model, params, [], this.id, base || value, model.name),
						undefined,
						metadataForAcpModel(model, params, this.id, base || value, model.name),
					);
				}));
			}

			const shared = descriptorsFromAcpModel(
				{ name: this.label, configOptions: session?.configOptions?.filter(option => !isModelConfigOption(option)) },
				{},
				[],
				this.id,
			);

			const modelOption = session?.configOptions?.find(isModelConfigOption);
			const choices = flattenChoices(modelOption);
			if (choices.length) {
				return this.collapseModels(choices.map(choice => this.fromParameterized(choice.value, choice.name, shared)));
			}

			return this.collapseModels((session?.models?.availableModels ?? []).map(model => {
				return this.fromParameterized(model.value ?? model.modelId ?? '', model.name, shared, model);
			}));
		}).catch(() => []);
	}

	async start(req: IAgentStartRequest): Promise<IAgentSessionHandle> {
		const adopted = await this.adoptSpare(req);
		if (adopted) {
			return adopted.handle;
		}
		const live = await this.createOrResume(req);
		this.sessions.set(live.handle.id, live);
		return live.handle;
	}

	/**
	 * `createSession`, continuing `req.resumeSessionId` when it is set. A session the agent cannot
	 * resume (its transcript is gone, the agent has no `session/resume`) starts new instead: the
	 * handle then has no `resumed`, and the runtime briefs it with a recap as before.
	 */
	private async createOrResume(req: IAgentStartRequest): Promise<IAcpSession> {
		if (!req.resumeSessionId) {
			return this.createSession(req);
		}
		try {
			return await this.createSession(req);
		} catch (err) {
			if (isSandboxUnavailableError(err)) {
				throw err;
			}
			this.logService.info(`[ACP] ${this.id} could not resume ${req.resumeSessionId}; starting a new session: ${err instanceof Error ? err.message : String(err)}`);
			return this.createSession({ ...req, resumeSessionId: undefined, resumeStateKey: undefined, resumeImported: undefined });
		}
	}

	/**
	 * The agent can continue this session in a new process (`session/resume`) after it was stopped.
	 * With `died`, the question is asked about a session whose process is already gone mid-turn: its
	 * transcript is on disk, so a session that could resume still can, and nothing it ran lives on.
	 */
	canResume(session: IAgentSessionHandle, died = false): boolean {
		const live = this.sessions.get(session.id);
		if (died && (!live || live.client.isDead)) {
			return live ? live.resumable === true && !live.textOnly : this.diedResumable.has(session.id);
		}
		if (!live || live.resumable !== true || live.textOnly || live.client.isDead) {
			return false;
		}
		// Work the process still does between turns (a `run_in_background` command, a background
		// subagent) would end with it: such a session is not stopped to be resumed.
		const background = [...live.backgroundTasks?.values() ?? []].some(task => task.state === 'running')
			|| [...live.children?.values() ?? []].some(child => !child.ended);
		return !background;
	}

	/**
	 * Moves a session to another folder without losing what the agent knows: a new process in
	 * `req.cwd` resumes the conversation (`session/resume`, which Claude's and Codex's adapters
	 * advertise as `sessionCapabilities.resume`; both find their transcript by session id, not by
	 * folder). `session/load` is not used: it replays the whole history as updates. The old process
	 * goes only once the new one has the session.
	 */
	async resumeIn(session: IAgentSessionHandle, req: IAgentStartRequest): Promise<IAgentSessionHandle | undefined> {
		const old = this.sessions.get(session.id);
		if (!old || old.turn || !old.resumable || old.client.isDead) {
			return undefined;
		}
		let live: IAcpSession;
		try {
			// Its transcript is in the overlay the old process ran with (a pooled spare's is the pool's).
			live = await this.createSession(old.handle.stateKey ? { ...req, resumeStateKey: old.handle.stateKey } : req, old.handle.providerSessionId ?? old.handle.id);
		} catch (err) {
			this.logService.info(`[ACP] ${this.id} could not resume ${session.id} in ${req.cwd}: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		}
		// The ids may match: drop the old entry before the new one takes the key.
		if (this.sessions.get(session.id) === old) {
			this.sessions.delete(session.id);
		}
		this.sessions.set(live.handle.id, live);
		live.commands = old.commands;
		void this.stopSession(old);
		return live.handle;
	}

	/**
	 * Starts a session for `req` ahead of time (spawn, `initialize`, `session/new`, model and
	 * options) and parks it. The next {@link start} with the same setup adopts it instantly instead
	 * of paying the cold start (about 5 s for cursor-agent's `session/new` alone). One spare per
	 * setup; an unadopted spare is stopped after `ttlMs` ({@link SPARE_TTL_MS} by default). Asking
	 * again with a longer `ttlMs` (a short-lived spare, then the user acts) extends its life to that.
	 *
	 * The setup includes the host MCP servers, whose URL names the chat. A spare made for chat A is
	 * not handed to chat B, so pass the `sessionId` the spare is meant for. Spares parked for other
	 * chats are stopped first: prewarming follows the chat in view, and an agent process (with its
	 * adapter and MCP servers) costs several hundred MB, so clicking through old chats must not
	 * leave one running per chat visited.
	 */
	prewarmSpare(req: IAgentStartRequest, ttlMs = SPARE_TTL_MS): Promise<void> {
		const key = this.setupKey(req);
		const existing = this.spares.get(key);
		if (existing) {
			this.expireSpare(key, existing, ttlMs);
			return existing.session.then(() => undefined, () => undefined);
		}
		this.releaseSpares(req.sessionId);
		while (this.spares.size >= MAX_SPARES) {
			const [oldestKey, oldest] = [...this.spares.entries()].sort((x, y) => x[1].startedAt - y[1].startedAt)[0];
			this.dropSpare(oldestKey, oldest);
		}
		const spare: IAcpSpare = { key, sessionId: req.sessionId, startedAt: Date.now(), session: this.createOrResume(req) };
		this.spares.set(key, spare);
		this.expireSpare(key, spare, ttlMs);
		return spare.session.then(live => {
			live.client.whenDead(() => this.forgetSpare(key, spare));
		}, err => {
			this.forgetSpare(key, spare);
			this.logService.trace('[ACP] spare session failed', err);
		});
	}

	/** Stops the spare `ttlMs` after it started, unless it was already due later. */
	private expireSpare(key: string, spare: IAcpSpare, ttlMs: number): void {
		const at = spare.startedAt + ttlMs;
		if (spare.expiresAt !== undefined && spare.expiresAt >= at) {
			return;
		}
		clearTimeout(spare.expiry);
		spare.expiresAt = at;
		spare.expiry = setTimeout(() => {
			if (this.spares.get(key) === spare) {
				this.dropSpare(key, spare);
			}
		}, Math.max(0, at - Date.now()));
	}

	/** True when a spare for this setup is parked or starting. */
	hasSpare(req: IAgentStartRequest): boolean {
		return this.spares.has(this.setupKey(req));
	}

	/** Stops the spares parked for chats other than `keepSessionId`. */
	releaseSpares(keepSessionId: string | undefined): void {
		for (const [key, spare] of [...this.spares.entries()]) {
			if (spare.sessionId !== keepSessionId) {
				this.dropSpare(key, spare);
			}
		}
	}

	/** Stops every parked spare. */
	async disposeSpares(): Promise<void> {
		const all = [...this.spares.entries()];
		for (const [key, spare] of all) {
			this.forgetSpare(key, spare);
		}
		await Promise.all(all.map(([, spare]) => spare.session.then(live => this.stopSession(live), () => undefined)));
	}

	private dropSpare(key: string, spare: IAcpSpare): void {
		this.forgetSpare(key, spare);
		void spare.session.then(live => this.stopSession(live), () => undefined);
	}

	private forgetSpare(key: string, spare: IAcpSpare): void {
		clearTimeout(spare.expiry);
		if (this.spares.get(key) === spare) {
			this.spares.delete(key);
		}
	}

	private async adoptSpare(req: IAgentStartRequest): Promise<IAcpSession | undefined> {
		const key = this.setupKey(req);
		const spare = this.spares.get(key);
		if (!spare) {
			return undefined;
		}
		this.forgetSpare(key, spare);
		const live = await spare.session.catch(() => undefined);
		if (!live || live.client.isDead) {
			return undefined;
		}
		this.sessions.set(live.handle.id, live);
		return live;
	}

	private async stopSession(live: IAcpSession): Promise<void> {
		this.endBackgroundTasks(live, 'Ended when its agent stopped');
		live.client.dispose();
		this.forgetProcess(live.processId);
		await this.stdio.kill(live.processId).catch(() => undefined);
	}

	private forgetProcess(processId: string): void {
		this.byProcess.delete(processId);
		this.earlySandboxEvents.delete(processId);
		// A request that still arrives from it is then judged as from an unknown, possibly sandboxed, process.
		this.sandboxedProcesses.delete(processId);
		this.unconfinedProcesses.delete(processId);
	}

	/** Everything that makes two sessions interchangeable before their first prompt. */
	private setupKey(req: IAgentStartRequest): string {
		const cwd = req.cwd || req.profile.cwd || this.workspace.getWorkspace().folders[0]?.uri.fsPath || '';
		return JSON.stringify([
			this.id,
			req.profile.command || this.defaultCommand,
			this.startArgs(req),
			cwd,
			req.modelId ?? '',
			Object.entries(req.options ?? {}).sort(([x], [y]) => x.localeCompare(y)),
			req.textOnly ? req.textOnly.systemPrompt : this.hostTools?.getMcpServers(req.sessionId, hostToolOptions(req)) ?? [],
			sandboxLaunchKey(req.sandbox?.settings),
			subagentProfile(req.subagent) ?? false,
			// A spare that continues one chat's conversation serves only that chat's start.
			req.resumeSessionId ?? '',
		]);
	}

	/** Claude's adapter takes a whole system prompt and the SDK's options on `session/new` (`_meta`). */
	takesSystemPrompt(): boolean {
		return this.id === 'claude-code';
	}

	/**
	 * `session/new`'s `_meta` for a text-only session: the request's system prompt in place of
	 * Claude Code's, no built-in tools, user MCP servers, hooks, project settings or saved
	 * transcript, and no extended thinking. Undefined for agents that take none of it.
	 */
	private textOnlyMeta(req: IAgentStartRequest): Record<string, unknown> | undefined {
		if (!req.textOnly || !this.takesSystemPrompt()) {
			return undefined;
		}
		return {
			systemPrompt: req.textOnly.systemPrompt,
			claudeCode: {
				options: {
					tools: [],
					settingSources: ['user'],
					settings: { disableAllHooks: true },
					strictMcpConfig: true,
					persistSession: false,
					thinking: { type: 'disabled' },
					effort: 'low',
					// No title or next-prompt call of Claude Code's own for a title, prediction or summary.
					title: CLAUDE_SESSION_TITLE,
					...CLAUDE_SESSION_OPTIONS,
					// An agent entry without a model list would run the account's default (often Opus).
					...(req.modelId ? optionalModel(this.claudeModel(req)) : { model: 'haiku' }),
				},
			},
		};
	}

	/**
	 * `_meta` for `session/new` and `session/resume`: a text-only session's prompt, or for every
	 * other Claude Code session Volt's working rules (batched steps, file tools, no polling) for
	 * the main agent and, through a SubagentStart hook, for each subagent it starts. `voltAsks`: the
	 * session has Volt's ask_question.
	 */
	private sessionMeta(req: IAgentStartRequest, voltAsks: boolean, lazyToolsPlugin: string | undefined): Record<string, unknown> | undefined {
		if (req.textOnly) {
			return this.textOnlyMeta(req);
		}
		// Edits are checked by the window's language servers through the volt MCP server. Not gated on the
		// window's tools being listed now: warm sessions start before the window registers them, and a
		// hook whose tool is missing only fails quietly (the model never sees it).
		const editChecks = voltAsks;
		return this.takesSystemPrompt() ? claudeWorkRulesMeta(this.claudeModel(req), { subagent: subagentProfile(req.subagent), voltAsks, lazyToolsPlugin, editChecks }) : undefined;
	}

	/**
	 * Where Volt writes the Claude Code plugins it passes to its sessions (`~/.volt/claude-plugins`).
	 * Set by the runtime; without it, or off the local disk, sessions start without them.
	 */
	setClaudePluginsRoot(root: () => Promise<URI | undefined>): void {
		this.claudePluginsRoot = root;
		if (this.takesSystemPrompt()) {
			// Written before the first chat needs it.
			void this.lazyToolsPluginPath();
		}
	}

	/**
	 * The folder of {@link claudeLazyToolsPlugin} for a main chat's session, written once per
	 * content (the folder is named after it). Undefined, and the tools stay loaded, when it cannot be written.
	 */
	private lazyToolsPluginPath(): Promise<string | undefined> {
		const rootOf = this.claudePluginsRoot;
		if (!this.takesSystemPrompt() || !rootOf) {
			return Promise.resolve(undefined);
		}
		this.lazyToolsPlugin ??= (async () => {
			try {
				const root = await rootOf();
				if (root?.scheme !== Schemas.file) {
					return undefined;
				}
				const plugin = claudeLazyToolsPlugin();
				const dir = joinPath(root, plugin.name);
				const [last] = plugin.files.at(-1)!;
				if (!await this.fileService.exists(joinPath(dir, ...last.split('/')))) {
					for (const [path, text] of plugin.files) {
						await this.fileService.writeFile(joinPath(dir, ...path.split('/')), VSBuffer.fromString(text));
					}
				}
				return dir.fsPath;
			} catch (err) {
				this.logService.warn(`[volt] could not write Claude Code's lazy-tools plugin; its tools stay loaded: ${err instanceof Error ? err.message : String(err)}`);
				this.lazyToolsPlugin = undefined;
				return undefined;
			}
		})();
		return this.lazyToolsPlugin;
	}

	/**
	 * The exact model a Claude Code session starts on, sent with `session/new`. Its adapter's model
	 * picker lists only aliases (default, opus[1m], sonnet, haiku): `session/set_config_option` with
	 * `claude-sonnet-5-5` fails and the session silently stays on the account's default (Opus), and
	 * one it maps to an alias runs that alias's newest model. `_meta` takes the id itself.
	 */
	private claudeModel(req: IAgentStartRequest): string | undefined {
		if (this.id !== 'claude-code' || !req.modelId || req.modelId.trim().toLowerCase() === 'default') {
			return undefined;
		}
		return applyContextWindowSuffix(applyOptionsToParameterizedId(req.modelId, req.options), req.options);
	}

	/** Spawns the agent and opens a session; with `resume` (or `req.resumeSessionId`), continues that session (in `req.cwd`) instead of a new one. */
	private async createSession(req: IAgentStartRequest, resume = req.resumeSessionId): Promise<IAcpSession> {
		// Where a cold start's time goes (launch command, spawn with the sandbox, initialize, session/new, setup), for the log line below.
		const started = Date.now();
		const steps: number[] = [];
		const step = () => steps.push(Date.now());
		const { command, args } = await this.launchFor(req.profile, this.startArgs(req));
		step();
		const cwd = acpSessionCwd(req.cwd || req.profile.cwd || this.workspace.getWorkspace().folders[0]?.uri.fsPath, !!req.textOnly);
		if (!cwd) {
			// ACP agents refuse a session without an absolute folder ("Invalid params: `cwd` must be an
			// absolute path"): say what is missing instead (LeulAria/volt#82).
			throw new Error('This chat has no project folder. Open a folder or start the chat in a project, then send again.');
		}
		const env = cliAgentDefinition(this.id)?.acpEnv;
		const settings = req.sandbox?.settings;
		if (settings && settings.level !== 'off' && sandboxStrategy(this.id, settings.level, this.sandboxPlatform()) === 'none') {
			// No OS sandbox here (Windows): a sandboxed chat is refused, never run unconfined.
			throw sandboxUnavailableError(sandboxPlatformUnavailable(this.sandboxPlatform()) ?? `${this.label} cannot run in an OS sandbox on this machine.`);
		}
		const sandbox = this.sandboxRequest(req);
		let processId: string;
		this.spawning++;
		try {
			// Rejects with a SandboxUnavailableError when the sandbox cannot be enforced; the runtime shows it.
			// `sandboxed` follows the wrap: an agent whose strategy is its own sandbox gets no Volt wrap here (sandboxStrategy).
			const context: IVoltExecContext = { principal: req.sessionId ? `chat:${req.sessionId}` : 'volt', reason: 'agent', sandboxed: !!sandbox };
			// Claude's adapter is served from one process for every chat; this chat's CLI still starts in its own sandbox.
			const sharedEntry = acpSharedHostEntry(cliAgentDefinition(this.id), { command, args });
			processId = await this.stdio.spawn({ command, args, cwd, ...(env ? { env: { ...env } } : {}), ...(sandbox ? { sandbox } : {}), context, ...(sharedEntry ? { acpHost: { entry: sharedEntry } } : {}) });
		} finally {
			this.spawning--;
		}
		step();
		// Ours now: its events wait here through initialize and session/new.
		if (!this.earlySandboxEvents.has(processId)) {
			this.earlySandboxEvents.set(processId, []);
		}
		(sandbox ? this.sandboxedProcesses : this.unconfinedProcesses).add(processId);
		const client = new AcpJsonRpcClient(this.stdio, processId);
		this.bindClientRequests(client);
		client.whenDead(() => {
			for (const [id, session] of this.sessions) {
				if (session.client === client) {
					this.endBackgroundTasks(session, 'Ended when its agent exited');
					if (session.resumable === true && !session.textOnly) {
						this.diedResumable.add(id);
						if (this.diedResumable.size > MAX_DIED_RESUMABLE) {
							this.diedResumable.delete(this.diedResumable.values().next().value!);
						}
					}
					this.sessions.delete(id);
				}
			}
			this.forgetProcess(processId);
			// Its listeners filter every stdout chunk of every process: a dead client lets go of them,
			// after the other death handlers (a spare's) have run.
			queueMicrotask(() => {
				client.dispose();
				void this.stdio.kill(processId).catch(() => undefined);
			});
		});

		// Setup that never answers would leave the chat on "Thinking" with nothing to show for it:
		// the prompt watchdog only starts once there is a session. Bound it, and stop the process.
		let initialized: {
			agentCapabilities?: {
				session?: { _meta?: unknown; modes?: { availableModes?: { id: string; name?: string }[] } };
				sessionCapabilities?: { resume?: unknown };
				mcpCapabilities?: IAcpMcpCapabilities;
				promptCapabilities?: { image?: boolean; embeddedContext?: boolean };
			};
			configOptions?: IAcpConfigOption[];
		};
		let created: ISessionNewResponse;
		let hostMcp: IAcpSession['hostMcp'];
		try {
			initialized = await client.request('initialize', {
				protocolVersion: 1,
				clientCapabilities: ACP_CLIENT_CAPABILITIES,
				clientInfo: { name: 'volt', title: 'Volt', version: '0.1.0' },
			}, ACP_INITIALIZE_TIMEOUT_MS);
			step();
			const capabilities = initialized.agentCapabilities?.mcpCapabilities;
			// A text-only session never calls Volt's tools: no server, and nothing to go stale.
			const groups = hostToolOptions(req)?.groups;
			const mcpServers = req.textOnly ? [] : this.hostMcpServers(req.sessionId, capabilities, groups);
			hostMcp = req.textOnly ? undefined : { sessionId: req.sessionId, capabilities, servers: JSON.stringify(mcpServers), ...(groups ? { groups } : {}) };
			// Volt's ask_question reaches the same question tray as Claude's AskUserQuestion: with it, the built-in goes.
			const voltAsks = mcpServers.length > 0 && (!groups || groups.includes('core'));
			const lazyToolsPlugin = req.textOnly || subagentProfile(req.subagent) ? undefined : await this.lazyToolsPluginPath();
			if (resume) {
				if (!initialized.agentCapabilities?.sessionCapabilities?.resume) {
					throw new Error('the agent cannot resume sessions');
				}
				const meta = this.sessionMeta(req, voltAsks, lazyToolsPlugin);
				const resumed = await client.request<Partial<ISessionNewResponse>>('session/resume', { sessionId: resume, cwd, mcpServers, ...(meta ? { _meta: meta } : {}) }, ACP_SESSION_NEW_TIMEOUT_MS);
				created = { ...resumed, sessionId: resumed?.sessionId ?? resume };
			} else {
				const meta = this.sessionMeta(req, voltAsks, lazyToolsPlugin);
				created = await client.request<ISessionNewResponse>('session/new', { cwd, mcpServers, ...(meta ? { _meta: meta } : {}) }, ACP_SESSION_NEW_TIMEOUT_MS);
			}
			step();
		} catch (err) {
			client.dispose();
			this.forgetProcess(processId);
			void this.stdio.kill(processId);
			throw err;
		}

		const handle: IAgentSessionHandle = {
			id: created.sessionId,
			providerSessionId: created.sessionId,
			...(resume ? { resumed: true } : {}),
			...(sandbox?.stateKey ? { stateKey: sandbox.stateKey } : {}),
		};
		const live: IAcpSession = {
			handle,
			client,
			processId,
			configOptions: created.configOptions ?? initialized.configOptions,
			modes: created.modes?.availableModes ?? initialized.agentCapabilities?.session?.modes?.availableModes,
			// fx reports `ask` on a new or loaded session but runs its saved permission mode until a
			// client sets one, so its first mode write must not be skipped as already current.
			currentModeId: this.id === 'fx' ? undefined : created.modes?.currentModeId,
			promptImages: initialized.agentCapabilities?.promptCapabilities?.image === true,
			promptEmbedded: initialized.agentCapabilities?.promptCapabilities?.embeddedContext === true,
			setupKey: this.setupKey(req),
			sandbox: req.sandbox,
			hostMcp,
			steering: (initialized as { _meta?: { steering?: { supported?: unknown } } })._meta?.steering?.supported === true,
			resumable: !!initialized.agentCapabilities?.sessionCapabilities?.resume,
			...(req.textOnly ? { textOnly: { ownPrompt: this.takesSystemPrompt() } } : {}),
		};
		// What the sandbox said while the process started waits for the session's first turn.
		const early = this.earlySandboxEvents.get(processId);
		this.earlySandboxEvents.delete(processId);
		if (early?.length) {
			live.pendingSandbox = early;
		}
		if (!client.isDead) {
			this.byProcess.set(processId, live);
		}
		// One listener for the life of the session; it routes to whichever turn is current.
		client.handleNotifications(note => {
			if (note.method === 'session/update') {
				this.onSessionUpdate(live, note.params);
			}
		});
		try {
			await this.applySelection(live, req);
		} catch (err) {
			await this.stopSession(live);
			throw err;
		}
		// What the agent actually runs, for model-variant parity checks against its own CLI.
		const config = (live.configOptions ?? []).filter(option => option.id !== 'mode').map(option => `${option.id}=${String(option.currentValue ?? '')}`).join(' ');
		step();
		const [launched, spawned, initDone, sessionDone, ready] = steps.map(at => at - started);
		const timing = `launch ${launched}ms, spawn ${spawned - launched}ms, initialize ${initDone - spawned}ms, ${resume ? 'session/resume' : 'session/new'} ${sessionDone - initDone}ms, setup ${ready - sessionDone}ms`;
		// A `data:` preload (claudeAcpPatch.ts) is kilobytes of base64: logged by its kind only.
		const shown = args.map(arg => arg.startsWith('data:') ? `${arg.slice(0, arg.indexOf(',') + 1)}...` : arg);
		this.logService.info(`[ACP] ${this.id} session ${handle.id}: ${command} ${shown.join(' ')} | ${config} | ${timing}`);
		return live;
	}

	/**
	 * A session whose host MCP servers are no longer the current ones (it started before the
	 * window's server was up, or the server restarted on another port) cannot reach Volt's tools,
	 * render_chart included. It counts as dead, so the next turn starts a new one with the recap.
	 */
	isLive(session: IAgentSessionHandle): boolean {
		const live = this.sessions.get(session.id);
		return !!live && !live.client.isDead
			&& (!live.hostMcp || JSON.stringify(this.hostMcpServers(live.hostMcp.sessionId, live.hostMcp.capabilities, live.hostMcp.groups)) === live.hostMcp.servers);
	}

	private hostMcpServers(sessionId: string | undefined, capabilities: IAcpMcpCapabilities | undefined, groups?: readonly VoltHostToolGroup[]): IVoltMcpServer[] {
		return acceptedMcpServers(this.hostTools?.getMcpServers(sessionId, groups ? { groups } : undefined) ?? [], capabilities);
	}

	/** The OS wrapper for this agent process; undefined when the chat is unconfined or the agent sandboxes itself. */
	private sandboxRequest(req: IAgentStartRequest): IVoltSandboxRequest | undefined {
		const sandbox = req.sandbox;
		const settings = sandbox?.settings;
		if (!sandbox || !settings || settings.level === 'off' || sandboxStrategy(this.id, settings.level, this.sandboxPlatform()) !== 'wrap') {
			return undefined;
		}
		return {
			level: settings.level,
			network: settings.network,
			providerId: this.id,
			workspaceRoots: sandbox.workspaceRoots,
			...(settings.extraWritableRoots?.length ? { extraWritableRoots: settings.extraWritableRoots } : {}),
			...(settings.extraReadRoots?.length ? { extraReadRoots: settings.extraReadRoots } : {}),
			...(settings.allowedDomains?.length ? { allowedDomains: settings.allowedDomains } : {}),
			...(settings.listenPorts?.length ? { listenPorts: settings.listenPorts } : {}),
			loopbackPorts: (this.hostTools?.getMcpServers(req.sessionId, hostToolOptions(req)) ?? []).map(server => loopbackPort(server.url)).filter((port): port is number => port !== undefined),
			// The chat's own copy of the CLI's config (B-05): what the agent changes there stays in this chat.
			// A resumed session goes on in the copy that holds its transcript (a pooled spare's copy, then adopted by this chat).
			stateKey: req.resumeStateKey ?? req.sessionId ?? 'default',
			...(req.resumeImported && req.resumeSessionId ? { importSession: req.resumeSessionId } : {}),
		};
	}

	/**
	 * After a turn: what the agent changed in its config overlay goes back to the user's config only
	 * for the allowed keys (session ids, counters); everything else is listed in the next turn.
	 *
	 * It runs after the turn has ended, never before its `run.end`: the merge takes a lock on the
	 * user's own config, and every turn of a subagent that edits files waited out its 3 s cap here
	 * before its report could go up (harness bench round 3). The next prompt of the session waits
	 * for it (`send`), so a turn never starts while the last one's state is still being merged.
	 */
	private syncSandboxStateAfterTurn(live: IAcpSession): void {
		if (!live.sandbox || live.sandbox.settings.level === 'off' || !this.stdio.syncSandboxState) {
			return;
		}
		const started = Date.now();
		const sync = (async () => {
			try {
				const result = await raceTimeout(this.stdio.syncSandboxState!(live.processId), SANDBOX_STATE_SYNC_WAIT_MS);
				const took = Date.now() - started;
				if (took >= SANDBOX_STATE_SYNC_SLOW_MS) {
					this.logService.info(`[ACP] sandbox state sync took ${took}ms${result ? '' : ' (gave up waiting)'}`);
				}
				if (result?.dropped.length) {
					const shown = result.dropped.slice(0, 8).join(', ');
					(live.pendingNotices ??= []).push({
						severity: 'info',
						title: 'Sandbox kept config changes in this chat',
						description: `The agent changed ${this.label}'s own settings (${shown}${result.dropped.length > 8 ? `, and ${result.dropped.length - 8} more` : ''}). They stay in this chat's sandbox and were not applied to your ${this.label} config. Make such changes from a chat with the sandbox off, or in ${this.label} itself.`,
					});
				}
			} catch (err) {
				this.logService.warn('[ACP] sandbox state sync failed', err);
			}
		})();
		live.stateSync = sync;
		void sync.finally(() => {
			if (live.stateSync === sync) {
				live.stateSync = undefined;
			}
		});
	}

	private sandboxStrategyOf(session: IAcpSession): SandboxStrategy {
		const settings = session.sandbox?.settings;
		return settings ? sandboxStrategy(this.id, settings.level, this.sandboxPlatform()) : 'none';
	}

	private sandboxPlatform(): string {
		return isWindows ? 'win32' : isMacintosh ? 'darwin' : 'linux';
	}

	private async sandboxBlocks(session: IAcpSession, path: string, access: 'read' | 'write'): Promise<boolean> {
		return this.stdio.sandboxAllows !== undefined && !await this.stdio.sandboxAllows(session.processId, path, access);
	}

	/**
	 * `fs/read_text_file` and `fs/write_text_file` from a sandboxed agent (or one Volt cannot place):
	 * the access policy, then the stdio service's file broker, which checks the sandbox on the real
	 * path and opens the file without following a symlink (B-17). Nothing is read or written through
	 * the file service, which follows links.
	 */
	private async answerSandboxedFs(client: AcpJsonRpcClient, live: IAcpSession | undefined, turn: AcpPromptTurn | undefined, requestId: string | number, uri: URI, access: 'read' | 'write', params: { content?: string; line?: number; limit?: number }): Promise<void> {
		const deny = async (reason: string) => {
			if (live && turn) {
				this.pushActivity(live, turn, { type: 'sandbox.denial', denial: { kind: access, target: uri.fsPath, source: 'volt' } });
			}
			await client.respondError(requestId, `Blocked by Volt sandbox: ${uri.fsPath} (${reason})`);
		};
		if (!live) {
			// No chat is bound to this process (not yet, or no longer): nothing to judge the request by.
			await deny('this agent process is not bound to a chat');
			return;
		}
		if (uri.scheme !== Schemas.file || !this.stdio.sandboxReadFile || !this.stdio.sandboxWriteFile) {
			await deny('Volt can only open local files for a sandboxed agent');
			return;
		}
		const [allowed] = await Promise.all([
			this.authorizeFs(live, turn, access === 'write' ? 'edit' : 'read', uri.fsPath),
			// The turn's checkpoint, taken while the prompt already runs, must not see this write.
			access === 'write' ? turnWriteGate(live.voltSessionId) : undefined,
		]);
		if (!allowed) {
			await client.respondError(requestId, 'Blocked by Volt access policy');
			return;
		}
		if (access === 'read') {
			const read = await this.stdio.sandboxReadFile(live.processId, uri.fsPath);
			if (!read.ok) {
				await deny(read.reason);
				return;
			}
			await client.respond(requestId, { content: sliceLines(read.content ?? '', params.line, params.limit) });
			return;
		}
		const content = params.content ?? '';
		const written = await this.stdio.sandboxWriteFile(live.processId, uri.fsPath, content);
		if (!written.ok) {
			await deny(written.reason);
			return;
		}
		await client.respond(requestId, {});
		const before = written.content;
		if (live.voltSessionId) {
			this.writeObserver?.({ sessionId: live.voltSessionId, runId: live.runId ?? '', uri, before });
		}
		if (turn) {
			this.applyDirectives(live, turn, turn.supervisor.observeWrite(uri.fsPath, before, content));
		}
	}

	private onSandboxEvent(event: IVoltSandboxEvent): void {
		const session = this.byProcess.get(event.id);
		if (!session) {
			// Before the session exists (often before `spawn` answers): kept for it, within bounds, as
			// the id may belong to another provider's spawn.
			if (this.spawning > 0 || this.earlySandboxEvents.has(event.id)) {
				const list = this.earlySandboxEvents.get(event.id) ?? [];
				if (list.length < MAX_PENDING_SANDBOX_EVENTS) {
					list.push(event);
				}
				this.earlySandboxEvents.set(event.id, list);
				while (this.earlySandboxEvents.size > MAX_EARLY_SANDBOX_SPAWNS) {
					this.earlySandboxEvents.delete(this.earlySandboxEvents.keys().next().value!);
				}
			}
			return;
		}
		const turn = session.turn && !session.turn.ended ? session.turn : undefined;
		if (!turn) {
			// Between turns (a spare, or a session before its first prompt): the next turn shows it.
			session.pendingSandbox ??= [];
			if (session.pendingSandbox.length < MAX_PENDING_SANDBOX_EVENTS) {
				session.pendingSandbox.push(event);
			}
			return;
		}
		this.deliverSandboxEvent(session, turn, event);
	}

	/**
	 * A sandboxed agent's tool call that failed, or whose output reads like a refusal: the OS's
	 * refusals are read now and arrive as `sandbox.denial` cards (onSandboxEvent). Volt no longer
	 * watches the kernel log the whole time a sandboxed agent lives (0.9-2.1 % of a core at rest).
	 * The read covers the call's own time (its start, when seen): its cost grows with the window.
	 * One read at a time per agent; calls during a read make one more after it.
	 */
	private checkSandboxAfterTool(live: IAcpSession, callId: string | undefined, result: unknown, error: string | undefined): void {
		const started = callId ? live.toolStarts?.get(callId) : undefined;
		if (callId) {
			live.toolStarts?.delete(callId);
		}
		if (!this.sandboxedProcesses.has(live.processId) || !this.stdio.checkSandboxDenials || !sandboxRefusalLikely(result, error)) {
			return;
		}
		const since = started ?? Date.now() - SANDBOX_CHECK_LOOKBACK_MS;
		if (live.sandboxCheck) {
			live.sandboxCheck.again = Math.min(live.sandboxCheck.again ?? Infinity, since);
			return;
		}
		let settle!: () => void;
		const state: { again?: number; done: Promise<void> } = live.sandboxCheck = { done: new Promise<void>(resolve => settle = resolve) };
		const read = (from: number): void => {
			void this.stdio.checkSandboxDenials!(live.processId, from).catch(() => undefined).finally(() => {
				const again = state.again;
				if (again !== undefined && this.sandboxedProcesses.has(live.processId)) {
					state.again = undefined;
					read(again);
				} else {
					if (live.sandboxCheck === state) {
						live.sandboxCheck = undefined;
					}
					settle();
				}
			});
		};
		read(since);
	}

	/**
	 * A turn that ends while its refusals are being read waits for them (at most
	 * {@link SANDBOX_CHECK_END_WAIT_MS}), so the "Blocked by the sandbox" card lands in the turn whose
	 * command was refused rather than in the next one. Only turns with a failed command wait.
	 */
	private async settleSandboxCheck(live: IAcpSession): Promise<void> {
		const pending = live.sandboxCheck?.done;
		if (pending) {
			await Promise.race([pending, timeout(SANDBOX_CHECK_END_WAIT_MS)]);
		}
	}

	/** Records when a sandboxed agent's tool call started, so a refusal check reads only its time. */
	private noteToolStart(live: IAcpSession, callId: string): void {
		if (!this.sandboxedProcesses.has(live.processId)) {
			return;
		}
		const starts = live.toolStarts ??= new Map();
		starts.set(callId, Date.now());
		if (starts.size > MAX_TRACKED_TOOL_STARTS) {
			starts.delete(starts.keys().next().value!);
		}
	}

	private deliverSandboxEvent(session: IAcpSession, turn: AcpPromptTurn, event: IVoltSandboxEvent): void {
		if (event.denial) {
			this.pushActivity(session, turn, { type: 'sandbox.denial', denial: event.denial });
		} else if (event.warning) {
			this.pushActivity(session, turn, { type: 'notice', severity: 'warning', title: 'Sandbox', description: event.warning });
		} else if (event.note) {
			this.pushActivity(session, turn, { type: 'notice', severity: 'info', title: event.note.title, description: event.note.detail });
		}
	}

	private async launchFor(profile: IProviderProfile, args: string[]): Promise<{ command: string; args: string[] }> {
		const command = profile.command || this.defaultCommand;
		const def = cliAgentDefinition(this.id);
		const adapter = def?.acpAdapter;
		// The path `which` found (a global install) runs through Volt's preload like npx's copy (see acpLaunchFor).
		let adapterOnPath: string | false = (!!adapter && def.commands.includes(command) && await cachedWhich(this.stdio, adapter.command)) || false;
		if (adapter && adapterOnPath && acpAdapterOutdated(adapter, await this.installedAdapterVersion(adapterOnPath))) {
			// An old global install would hold Claude Code at its version: the pinned one runs instead.
			this.logService.info(`[voltRuntime] ${adapterOnPath} is older than ${adapter.package}; using the pinned version`);
			adapterOnPath = false;
		}
		let adapterBin: string | undefined;
		if (adapter && def.commands.includes(command) && !adapterOnPath) {
			// The copy npx installed, run directly instead of through npx on every spawn.
			adapterBin = await resolveAcpAdapterBin(this.stdio, adapter);
			if (adapterBin && !await this.fileService.exists(URI.file(adapterBin)).catch(() => false)) {
				forgetAcpAdapterBin(this.stdio, adapter);
				adapterBin = undefined;
			}
		}
		return acpLaunchFor(def, command, args, adapterOnPath, adapterBin);
	}

	/** The version of a globally installed adapter (its bin links to `<package>/dist/index.js`), or undefined when it cannot be read. */
	private async installedAdapterVersion(bin: string): Promise<string | undefined> {
		try {
			const entry = await this.fileService.realpath(URI.file(bin));
			const manifest = entry && await this.fileService.readFile(joinPath(entry, '../../package.json'));
			const version = manifest && (JSON.parse(manifest.value.toString()) as { version?: unknown }).version;
			return typeof version === 'string' ? version : undefined;
		} catch {
			return undefined;
		}
	}

	private startArgs(req: IAgentStartRequest): string[] {
		const args = req.profile.args?.length ? [...req.profile.args] : [...this.defaultArgs];
		// Antigravity's model is set on the session (`applySelection`, its `model` config option): `agy acp`
		// 1.5 has no --model flag and exits at once with one ("flags provided but not defined: -model").
		if (this.id === 'cursor-acp') {
			const model = this.cursorModelArg(req);
			const acp = args.lastIndexOf('acp');
			if (acp >= 0) {
				args.splice(acp, 0, '--model', model);
			} else {
				args.push('--model', model);
			}
		}
		return args;
	}

	/** Cursor's CLI default is whatever is in ~/.cursor/cli-config.json - often a premium row that ACP then paywalls. Pin Auto unless the user picked something else. */
	private cursorModelArg(req: IAgentStartRequest): string {
		const selected = normalizeCursorModelId(req.modelId);
		if (!selected) {
			return 'auto';
		}
		return applyContextWindowSuffix(applyOptionsToParameterizedId(selected, req.options), req.options);
	}

	private antigravityModelLabel(req: IAgentStartRequest): string {
		const effort = typeof req.options?.[MODEL_OPTION_REASONING] === 'string' ? req.options[MODEL_OPTION_REASONING] : undefined;
		return resolveAntigravityCliModelLabel(req.modelId ?? '', effort);
	}

	/**
	 * Pushes the picked model and its options onto a freshly created session. Each
	 * `session/set_config_option` costs cursor-agent about 2 s even when nothing changes, so values
	 * the session already has are skipped.
	 */
	private async applySelection(session: IAcpSession, req: IAgentStartRequest): Promise<void> {
		const sessionId = session.handle.providerSessionId ?? session.handle.id;
		const modelConfigId = session.configOptions?.find(isModelConfigOption)?.id ?? 'model';
		const exact = this.claudeModel(req);
		if (exact) {
			// It started on this model (`session/new` `_meta`); a write here could only swap in an alias.
			session.currentModel = exact;
		} else if (this.id === 'cursor-acp' && !req.modelId) {
			await this.setConfigOption(session, sessionId, modelConfigId, 'auto');
		} else if (req.modelId) {
			const selected = this.id === 'antigravity'
				? this.antigravityModelLabel(req)
				: this.id === 'cursor-acp'
					? this.cursorModelArg(req)
					: req.modelId;
			const reconstructed = applyContextWindowSuffix(applyOptionsToParameterizedId(selected, req.options), req.options);
			let applied = await this.setConfigOption(session, sessionId, modelConfigId, reconstructed);
			if (!applied && reconstructed !== req.modelId) {
				applied = await this.setConfigOption(session, sessionId, modelConfigId, req.modelId);
			}
			// Otherwise the session silently stays on the agent's default model.
			const variant = applied ? undefined : advertisedModelVariant(session.configOptions?.find(option => option.id === modelConfigId), req.modelId);
			if (variant) {
				await this.setConfigOption(session, sessionId, modelConfigId, variant);
			}
		}
		// Sequential on purpose: the agent rebuilds the model variant on each write, and two writes in
		// flight at once can each start from the old variant and undo the other.
		for (const update of configUpdatesForOptions(session.configOptions, req.options)) {
			await this.setConfigOption(session, sessionId, update.configId, update.value);
		}
	}

	private async setConfigOption(session: IAcpSession, sessionId: string, configId: string, value: string | boolean): Promise<boolean> {
		const isModel = configId === 'model' || isModelConfigOption({ id: configId, name: configId });
		if (configValueIsCurrent(session.configOptions?.find(option => option.id === configId), value)) {
			if (isModel && typeof value === 'string') {
				session.currentModel = value;
			}
			return true;
		}
		const params = typeof value === 'boolean'
			? { sessionId, configId, type: 'boolean', value }
			: { sessionId, configId, value };
		try {
			const response = await session.client.request<{ configOptions?: IAcpConfigOption[] }>('session/set_config_option', params, ACP_CONFIG_TIMEOUT_MS);
			if (response?.configOptions) {
				session.configOptions = response.configOptions;
			} else {
				// Without the new list the old one would still read the previous value, and the write would go out again next time.
				markConfigValue(session, configId, value);
			}
			if (typeof value === 'string' && isModel) {
				session.currentModel = value;
				// The adapter seeds the new model's window with its placeholder again.
				session.windowKnown = false;
			}
			return true;
		} catch (err) {
			// Agents that predate the parameterized picker reject unknown config ids; the session
			// still works with its own defaults, so this is logged rather than fatal.
			this.logService.trace(`[ACP] set_config_option ${configId} failed`, err);
			return false;
		}
	}

	private fromParameterized(id: string, rawName: string, shared: IModelOptionDescriptor[], source?: IAcpAvailableModel): IModelInfo {
		const { base, params } = parseParameterizedModelId(id);
		return this.toModelInfo(
			id,
			formatAgentModelLabel(this.label, base || rawName, rawName),
			descriptorsFromAcpModel(source, params, shared, this.id, base || id, rawName),
			undefined,
			source
				? metadataForAcpModel(source, params, this.id, base || id, rawName)
				: metadataForAcpModel({ name: rawName }, params, this.id, base || id, rawName),
		);
	}

	/**
	 * Cursor advertises one row per baked-in combo. Collapse those to one model per base slug so
	 * the picker can show Effort / Fast instead of "grok-4.6 High - Fast" as a dead label.
	 */
	private collapseModels(models: IModelInfo[]): IModelInfo[] {
		const seen = new Map<string, IModelInfo>();
		const order: string[] = [];
		for (const model of models) {
			const { base } = parseParameterizedModelId(model.id);
			const key = base || model.id;
			const existing = seen.get(key);
			if (!existing) {
				seen.set(key, model);
				order.push(key);
				continue;
			}
			seen.set(key, {
				...existing,
				description: existing.description ?? model.description,
				contextLabel: existing.contextLabel ?? model.contextLabel,
				capabilities: existing.contextLabel ? existing.capabilities : model.capabilities,
				optionDescriptors: unionDescriptors(existing.optionDescriptors ?? [], model.optionDescriptors ?? []),
			});
		}
		return order.map(key => seen.get(key)!);
	}

	private toModelInfo(id: string, label: string, optionDescriptors: IModelOptionDescriptor[], detail?: string, meta?: IAcpModelMeta): IModelInfo {
		const contextWindow = meta?.contextWindow ?? DEFAULT_ACP_CAPABILITIES.contextWindow;
		return {
			id: id.trim(),
			label: label.trim() || id.trim(),
			capabilities: { ...DEFAULT_ACP_CAPABILITIES, contextWindow },
			...(optionDescriptors.length ? { optionDescriptors } : {}),
			...(detail ? { detail } : {}),
			...(meta?.description ? { description: meta.description } : {}),
			...(meta?.contextLabel ? { contextLabel: meta.contextLabel } : {}),
		};
	}

	/** Spawns a throwaway session purely to interrogate the agent, then tears it down. */
	private async probe<T>(profile: IProviderProfile, use: (client: AcpJsonRpcClient, session: ISessionNewResponse | undefined) => Promise<T>): Promise<T> {
		const command = profile.command || this.defaultCommand;
		if (!await this.stdio.which(command)) {
			throw new Error(`${command} is not installed`);
		}
		const launch = await this.launchFor(profile, profile.args?.length ? [...profile.args] : [...this.defaultArgs]);
		const cwd = acpSessionCwd(profile.cwd || this.workspace.getWorkspace().folders[0]?.uri.fsPath, true);
		// For no chat: Volt asks what the agent offers. What the CLI loads from its own state is the agent state overlay's (B-05).
		const processId = await this.stdio.spawn({ command: launch.command, args: launch.args, cwd, ...voltExec('probe') });
		const client = new AcpJsonRpcClient(this.stdio, processId);
		try {
			await withTimeout(client.request('initialize', {
				protocolVersion: 1,
				clientCapabilities: ACP_CLIENT_CAPABILITIES,
				clientInfo: { name: 'volt', title: 'Volt', version: '0.1.0' },
			}), MODEL_PROBE_TIMEOUT_MS);
			const session = await withTimeout(
				client.request<ISessionNewResponse>('session/new', { cwd: cwd ?? '', mcpServers: [] }),
				MODEL_PROBE_TIMEOUT_MS,
			).catch(() => undefined);
			return await use(client, session);
		} finally {
			client.dispose();
			await this.stdio.kill(processId).catch(() => undefined);
		}
	}

	async *send(session: IAgentSessionHandle, msg: IAgentMessage, _profile: IProviderProfile, token: CancellationToken): AsyncIterable<IVoltEvent> {
		const live = this.sessions.get(session.id);
		if (!live || live.client.isDead) {
			yield { type: 'error', message: 'ACP session is not running. Reconnect the agent in Volt Settings.', retryable: true };
			return;
		}

		// One turn per session. A turn still winding down (cancelled, or the user sent again) is
		// ended now, so it stops receiving updates, and its prompt settles before the new one goes out.
		const previous = live.turn;
		if (previous) {
			this.endTurn(live, previous, 'abort');
		}
		await live.settling;
		await live.stateSync;
		if (token.isCancellationRequested || live.client.isDead) {
			yield { type: 'run.end', runId: session.id, reason: token.isCancellationRequested ? 'abort' : 'fail' };
			return;
		}

		const turn = new AcpPromptTurn(session.id);
		const clock = this.supervision.clock ?? realWatchdogClock;
		turn.watchdog = new IdleWatchdog(info => this.onIdle(live, turn, info), this.supervision.idle ?? ACP_IDLE_TIMINGS, clock);
		turn.supervisor = new RunSupervisor({ budget: ACP_RUN_BUDGET, ...this.supervision.supervisor, startedAt: clock.now() });
		live.turn = turn;
		for (const child of live.children?.values() ?? []) {
			if (!child.ended) {
				// A subagent from an earlier turn still runs: this turn waits on it too.
				child.hold?.dispose();
				child.hold = turn.watchdog.pause();
			}
		}
		const pendingPlan = live.pendingPlan;
		live.pendingPlan = undefined;
		if (pendingPlan) {
			this.pushActivity(live, turn, pendingPlan);
		}
		const pendingSandbox = live.pendingSandbox;
		live.pendingSandbox = undefined;
		for (const event of pendingSandbox ?? []) {
			this.deliverSandboxEvent(live, turn, event);
		}
		const pendingNotices = live.pendingNotices;
		live.pendingNotices = undefined;
		for (const notice of pendingNotices ?? []) {
			this.pushNotice(live, turn, notice);
		}
		const pendingEnds = live.pendingSubagentEnds;
		live.pendingSubagentEnds = undefined;
		for (const end of pendingEnds ?? []) {
			this.pushActivity(live, turn, end);
		}
		const cancel = token.onCancellationRequested(() => this.cancelTurn(live, turn, 'user'));
		// Not awaited at the end: once `run.end` is out, a cancelled prompt may still be settling.
		void this.runTurn(live, turn, msg, token)
			.catch(err => this.endTurn(live, turn, 'fail', { message: err instanceof Error ? err.message : String(err), retryable: true }))
			.finally(() => turn.finish());

		try {
			for (let event = await turn.next(); event; event = await turn.next()) {
				yield event;
			}
		} finally {
			cancel.dispose();
			if (!turn.ended) {
				// The consumer stopped listening mid-turn; don't leave the agent working for nobody.
				this.endTurn(live, turn, 'abort');
			}
			turn.dispose();
			if (live.turn === turn) {
				live.turn = undefined;
			}
		}
	}

	/** Routes one `session/update` to the current turn, holding Cursor's plan-wall text until it is clear. */
	private onSessionUpdate(live: IAcpSession, params: unknown): void {
		const commands = availableCommandsUpdate(params);
		if (commands) {
			live.commands = commands;
		}
		const modeUpdate = currentModeUpdate(params);
		if (modeUpdate) {
			live.currentModeId = modeUpdate;
			if (live.voltModeId && modeUpdate !== live.voltModeId) {
				// The agent left the read-only mode itself, e.g. the user approved its plan.
				live.voltModeId = undefined;
			}
		}
		const configOptions = configOptionsUpdate(params, live.handle.providerSessionId ?? live.handle.id);
		if (configOptions) {
			// Kept current so an unchanged value is never written again (Claude reports every change it makes).
			live.configOptions = configOptions;
		}
		const task = backgroundTaskUpdate(params);
		if (task) {
			// Not the turn's: a background command runs on after its turn, and its updates arrive between turns.
			this.onBackgroundTaskUpdate(live, task.kind, task.update);
			if (task.kind === 'state' && task.update.state === 'failed') {
				const id = `background:${String(task.update.asyncTaskId)}`;
				(live.toolStarts ??= new Map()).set(id, Date.now() - SANDBOX_BACKGROUND_LOOKBACK_MS);
				this.checkSandboxAfterTool(live, id, undefined, 'failed');
			}
			return;
		}
		const turn = live.turn;
		if (!turn || turn.ended) {
			// A subagent can end between turns (a background one outlives the turn that launched it): the
			// next turn must not wait on it, and reports its end so its card and chat settle.
			const body = params as { sessionId?: unknown; update?: { sessionUpdate?: unknown; subagentSessionId?: unknown; state?: unknown } } | undefined;
			const ended = body?.update;
			if (ended?.sessionUpdate === 'subagent_state_update' && typeof ended.subagentSessionId === 'string') {
				const child = live.children?.get(ended.subagentSessionId);
				if (child && !child.ended) {
					child.ended = true;
					child.hold?.dispose();
					child.hold = undefined;
					(live.pendingSubagentEnds ??= []).push(subagentEndEvent(ended.subagentSessionId, child, ended.state));
				}
			} else if (typeof body?.sessionId === 'string' && body.sessionId !== (live.handle.providerSessionId ?? live.handle.id)) {
				// A background child keeps writing between turns: its report is the text it ends with.
				const child = live.children?.get(body.sessionId);
				if (child && !child.ended) {
					for (const event of this.mapUpdate(params)) {
						if (event.type === 'text.delta' && event.delta) {
							child.text += event.delta;
						}
					}
				}
			}
			if (isChatPlanUpdate(params, live.handle.providerSessionId ?? live.handle.id)) {
				live.pendingPlan = this.mapUpdate(params).find((event): event is Extract<IVoltEvent, { type: 'plan' }> => event.type === 'plan');
			}
			return;
		}
		if (this.routeSubagentUpdate(live, turn, params)) {
			return;
		}
		for (let event of this.mapUpdate(params)) {
			if (event.type === 'usage' && this.id === 'claude-code') {
				const checked = withoutPlaceholderWindow(event, !!live.windowKnown);
				live.windowKnown = checked.known;
				event = checked.event;
			}
			if (event.type === 'notice') {
				this.pushNotice(live, turn, event);
				if (isLostAgentProcess(event)) {
					// The agent process behind the adapter died (killed, crashed): claude-agent-acp reports
					// `transport_lost`, then answers the prompt as if the turn had ended, and the chat sat idle on
					// a half-done task (ADEMark C4, round 6). It is the process death it is: the turn fails as a
					// dead process does, and the runtime restarts the agent and sends the prompt again
					// (`isAcpTurnRestartable`).
					this.logService.info(`[ACP] ${this.id} lost its agent process mid-turn: ${event.title}`);
					this.endTurn(live, turn, 'fail', { message: `ACP session is not running: ${event.title}`, retryable: true });
					return;
				}
				continue;
			}
			if (event.type === 'tool.start') {
				this.noteToolStart(live, event.callId);
			} else if (event.type === 'tool.end') {
				this.checkSandboxAfterTool(live, event.callId, event.result, event.error);
			}
			// Claude Code titles a session from its first prompt block, which is Volt's lead when one was sent
			// ("[Volt] This looks like a question..."): Volt's own title from the user's words stays.
			if (event.type === 'title' && live.lastLead && isTitleFromLead(event.text, live.lastLead)) {
				continue;
			}
			if (event.type === 'tool.start') {
				turn.usedTools = true;
				this.flushHeld(turn);
			}
			if (this.id === 'cursor-acp' && event.type === 'text.delta' && event.delta) {
				turn.assistant += event.delta;
				// Bounded: re-reading the whole reply on every chunk made a long answer quadratic.
				if (!turn.usedTools && turn.assistant.length <= CURSOR_WALL_SCAN_CHARS && isCursorPlanWallPrefix(turn.assistant)) {
					turn.held.push(event);
					turn.watchdog.modelOutput();
					continue;
				}
				this.flushHeld(turn);
			}
			this.pushActivity(live, turn, event);
		}
	}

	/** Background tasks of a session the agent has reported, oldest first; finished ones included. */
	/** Stops one background task without cancelling the turn (Claude's `_session/async_task/stop`). */
	async stopBackgroundTask(providerSessionId: string, taskId: string): Promise<void> {
		const live = [...this.sessions.values()].find(candidate => (candidate.handle.providerSessionId ?? candidate.handle.id) === providerSessionId);
		if (!live || live.client.isDead) {
			return;
		}
		await live.client.request('_session/async_task/stop', { sessionId: providerSessionId, asyncTaskId: taskId }, ACP_CONFIG_TIMEOUT_MS);
	}

	getBackgroundTasks(session: IAgentSessionHandle): readonly IAcpBackgroundTask[] {
		return [...this.sessions.get(session.id)?.backgroundTasks?.values() ?? []];
	}

	/**
	 * The agent process is going away, and its background commands with it (Claude kills its
	 * background shells on exit): it will never report their end, so Volt does. Without this a chat
	 * shows a command "running in the background" for hours after it is gone.
	 */
	private endBackgroundTasks(live: IAcpSession, summary: string): void {
		for (const task of live.backgroundTasks?.values() ?? []) {
			if (task.state !== 'running') {
				continue;
			}
			const ended: IAcpBackgroundTask = { ...task, state: 'stopped', summary: task.summary ?? summary };
			live.backgroundTasks!.set(task.taskId, ended);
			this._onDidChangeBackgroundTasks.fire(ended);
		}
	}

	/** Folds one `async_task_*` update into the session's task and announces the result. */
	private onBackgroundTaskUpdate(live: IAcpSession, kind: 'spawned' | 'progress' | 'state', update: Record<string, unknown>): void {
		const taskId = String(update.asyncTaskId);
		const tasks = live.backgroundTasks ??= new Map<string, IAcpBackgroundTask>();
		const previous = tasks.get(taskId);
		if (!previous && kind !== 'spawned') {
			// Progress of a task Volt never saw start (it began before this client attached).
			return;
		}
		const state = update.state;
		const next: IAcpBackgroundTask = {
			...previous,
			sessionId: previous?.sessionId ?? live.voltSessionId,
			providerSessionId: live.handle.providerSessionId ?? live.handle.id,
			taskId,
			...(nonBlank(update.name) ? { name: nonBlank(update.name) } : {}),
			...(nonBlank(update.description) ? { description: nonBlank(update.description) } : {}),
			...(nonBlank(update.taskType) ? { taskType: nonBlank(update.taskType) } : {}),
			...(nonBlank(update.outputFilePath) ? { outputFilePath: nonBlank(update.outputFilePath) } : {}),
			...(nonBlank(update.toolCallId) ? { toolCallId: nonBlank(update.toolCallId) } : {}),
			...(nonBlank(update.summary) ? { summary: nonBlank(update.summary) } : {}),
			state: kind === 'state' && (state === 'completed' || state === 'failed' || state === 'stopped' || state === 'running') ? state : previous?.state ?? 'running',
		};
		tasks.set(taskId, next);
		this._onDidChangeBackgroundTasks.fire(next);
	}

	/**
	 * Native subagents (Claude, Codex): `subagent_spawned` / `subagent_state_update` on the parent
	 * session, the child's own updates under its session id, and the parent's Agent call that only
	 * carries the launch. True when the update was a subagent's and must not reach the parent's steps.
	 */
	private routeSubagentUpdate(live: IAcpSession, turn: AcpPromptTurn, params: unknown): boolean {
		const body = params as { sessionId?: unknown; update?: Record<string, unknown> } | undefined;
		const update = body?.update;
		if (!update) {
			return false;
		}
		const kind = String(update.sessionUpdate ?? '');
		const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
		const root = live.handle.providerSessionId ?? live.handle.id;
		const children = live.children ??= new Map<string, IAcpChild>();
		if (kind === 'subagent_spawned' && typeof update.subagentSessionId === 'string') {
			const childId = update.subagentSessionId;
			const title = typeof update.name === 'string' && update.name.trim() ? update.name.trim() : 'Subagent';
			if (!children.has(childId)) {
				children.set(childId, { title, text: '', hold: turn.watchdog.pause() });
				this.pushActivity(live, turn, {
					type: 'subagent.spawned',
					childId,
					title,
					...(typeof update.task === 'string' && update.task.trim() ? { prompt: update.task.trim() } : {}),
					source: this.id === 'codex-acp' ? 'codex' : this.id.startsWith('claude') ? 'claude' : 'acp',
				});
			}
			return true;
		}
		if (kind === 'subagent_state_update' && typeof update.subagentSessionId === 'string') {
			const child = children.get(update.subagentSessionId);
			if (child && !child.ended) {
				child.ended = true;
				child.hold?.dispose();
				child.hold = undefined;
				this.pushActivity(live, turn, subagentEndEvent(update.subagentSessionId, child, update.state));
			}
			return true;
		}
		if (sessionId && sessionId !== root) {
			// A child's own update: keep it out of the parent's steps and its loop/stall supervision.
			const child = children.get(sessionId);
			turn.watchdog.activity();
			// Claude keeps one task list per session: a subagent's TaskUpdate sends the whole chat's list, so the parent's Tasks card takes it too.
			const sharedPlan = isChatPlanUpdate(params, root);
			for (const event of this.mapUpdate(params)) {
				if (event.type === 'tool.start') {
					this.noteToolStart(live, event.callId);
				} else if (event.type === 'tool.end') {
					this.checkSandboxAfterTool(live, event.callId, event.result, event.error);
				}
				if (event.type === 'text.delta' && event.delta && child) {
					child.text += event.delta;
				}
				if (event.type === 'plan' && sharedPlan) {
					this.pushActivity(live, turn, event);
				}
				if (event.type === 'tool.start') {
					turn.push({ type: 'subagent.update', childId: sessionId, activity: event.title || event.name });
				}
				// Usage goes to the subagent's own chat (its Session Usage card); the parent ignores
				// subagent events, and its own billed total already covers the child.
				if (event.type !== 'notice') {
					turn.push({ type: 'subagent.event', childId: sessionId, event });
				}
			}
			return true;
		}
		// The parent's Agent call learns which child it launched (Claude's toolResponse.agentId).
		const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : undefined;
		if (toolCallId) {
			const meta = (update._meta as { claudeCode?: { toolResponse?: { agentId?: unknown; resolvedModel?: unknown } } } | undefined)?.claudeCode?.toolResponse;
			const agentId = typeof meta?.agentId === 'string' ? meta.agentId : undefined;
			const child = agentId ? children.get(agentId) : undefined;
			if (child && agentId) {
				(live.subagentCalls ??= new Set()).add(toolCallId);
				if (!child.parentToolCallId) {
					child.parentToolCallId = toolCallId;
					this.pushActivity(live, turn, {
						type: 'subagent.update',
						childId: agentId,
						parentToolCallId: toolCallId,
						...(typeof meta?.resolvedModel === 'string' ? { model: meta.resolvedModel } : {}),
					});
				}
				return true;
			}
			if (live.subagentCalls?.has(toolCallId)) {
				return true;
			}
		}
		return false;
	}

	/** Delivers agent activity: feeds the idle watchdog and the run supervisor, then acts on what they decide. */
	private pushActivity(live: IAcpSession, turn: AcpPromptTurn, event: IVoltEvent): void {
		if (turn.ended) {
			return;
		}
		switch (event.type) {
			case 'tool.start':
				turn.watchdog.toolStarted(event.callId, declaredToolWaitMs(event.input));
				break;
			case 'tool.input.delta': {
				const declared = event.append ? undefined : declaredToolWaitMs(event.delta);
				if (declared) {
					turn.watchdog.toolDeclared(event.callId, declared);
				}
				turn.watchdog.activity();
				break;
			}
			case 'tool.end':
				turn.watchdog.toolEnded(event.callId);
				break;
			case 'text.delta':
			case 'reasoning.delta':
				turn.watchdog.modelOutput();
				break;
			case 'context.compaction':
				// Summarizing a long chat is quiet for a minute or more: it waits like a running tool.
				if (event.status === 'running') {
					turn.watchdog.toolStarted(`compaction:${event.id}`);
				} else if (event.status) {
					turn.watchdog.toolEnded(`compaction:${event.id}`);
				} else {
					turn.watchdog.activity();
				}
				break;
			default:
				turn.watchdog.activity();
		}
		turn.push(event);
		this.applyDirectives(live, turn, turn.supervisor.observe(event, (this.supervision.clock ?? realWatchdogClock).now()));
	}

	private pushNotice(live: IAcpSession, turn: AcpPromptTurn, notice: IAcpNotice): void {
		const title = notice.title.trim();
		const key = title.toLowerCase();
		if (!title || turn.seenNotices.has(key)) {
			return;
		}
		turn.seenNotices.add(key);
		this.pushActivity(live, turn, {
			type: 'notice',
			severity: notice.severity,
			title,
			...(notice.description ? { description: notice.description } : {}),
			...(notice.resetAt !== undefined ? { resetAt: notice.resetAt } : {}),
			...(notice.rateLimit ? { rateLimit: notice.rateLimit } : {}),
		});
	}

	private flushHeld(turn: AcpPromptTurn): void {
		const held = turn.held;
		turn.held = [];
		for (const event of held) {
			turn.push(event);
		}
	}

	private applyDirectives(live: IAcpSession, turn: AcpPromptTurn, directives: readonly SupervisorDirective[]): void {
		for (const directive of directives) {
			if (turn.ended) {
				return;
			}
			switch (directive.kind) {
				case 'notice':
					turn.push({ type: 'notice', severity: directive.severity, title: directive.title, ...(directive.description ? { description: directive.description } : {}) });
					break;
				case 'steer':
					// Cursor has no cross-step loop check at all; here the agent gets one short correction.
					turn.push({ type: 'notice', severity: 'warning', title: directive.title, description: directive.description });
					this.logService.info(`[ACP] steering ${this.id}: ${directive.signal.kind} x${directive.signal.count} ${directive.signal.label}`);
					turn.followUp = { reason: 'steer', prompt: [{ type: 'text', text: directive.text }] };
					this.cancelTurn(live, turn, 'steer');
					break;
				case 'stop':
					this.logService.info(`[ACP] stopping ${this.id}: ${directive.reason}`);
					if (directive.reason === 'budget') {
						// A safety stop, not a failure: the run ends at its budget and Volt continues it in a
						// fresh one at once (Keep working), as it does a native run at its step limit.
						turn.push({ type: 'notice', severity: 'info', title: BUDGET_NOTICE_TITLE, description: directive.message });
						this.endTurn(live, turn, 'done', undefined, 'steps');
						break;
					}
					this.endTurn(live, turn, 'fail', { message: directive.message, retryable: directive.retryable });
					break;
			}
		}
	}

	private onIdle(live: IAcpSession, turn: AcpPromptTurn, info: IIdleStageInfo): void {
		// A text-only request has its caller's own deadline; asking a prediction to "continue" helps nobody.
		if (turn.ended || live.textOnly) {
			return;
		}
		const quiet = formatQuiet(info.quietMs);
		this.applyDirectives(live, turn, turn.supervisor.tick((this.supervision.clock ?? realWatchdogClock).now()));
		if (turn.ended) {
			return;
		}
		this.logService.info(`[ACP] ${this.id} quiet for ${quiet} (${info.owner}): ${info.stage}`);
		if (info.stage === 'notice') {
			turn.push({
				type: 'notice',
				severity: 'info',
				title: ACP_STALL_NOTICE_TITLE,
				description: info.owner === 'tool' ? `A tool has been running for ${quiet} without reporting back.` : `No activity from the agent for ${quiet}.`,
			});
			return;
		}
		if (info.stage === 'recover') {
			if (!turn.promptCts) {
				return;
			}
			turn.watchdog.recovered();
			// A prompt that never produced anything is sent again; one that stalled midway is resumed.
			turn.followUp = { reason: 'stall', prompt: info.neverActive ? turn.lastPrompt : [{ type: 'text', text: STALL_RESUME_TEXT }] };
			turn.push({ type: 'retry', attempt: info.recoveries + 1, delayMs: 0, message: `The agent has been quiet for ${quiet}. Interrupting it and asking it to continue.` });
			this.cancelTurn(live, turn, 'recover');
			return;
		}
		// Cursor's own retries cover its transport; this covers an agent that is alive but stuck.
		const message = info.neverActive
			? `ACP agent produced no activity for ${quiet}. The prompt stalled and the turn was stopped.`
			: `The agent stopped responding: no activity for ${quiet}${info.recoveries ? ', even after Volt asked it to continue' : ''}. Retry to pick the turn up from here.`;
		this.endTurn(live, turn, 'fail', { message, retryable: true });
	}

	/** Sends the prompt (again, after a fallback, resume, recovery or steer) until the turn ends. */
	private async runTurn(live: IAcpSession, turn: AcpPromptTurn, msg: IAgentMessage, token: CancellationToken): Promise<void> {
		const sessionId = live.handle.providerSessionId ?? live.handle.id;
		const modelConfigId = live.configOptions?.find(isModelConfigOption)?.id ?? 'model';
		const holdPlanWall = this.id === 'cursor-acp';
		const tried: string[] = live.currentModel ? [live.currentModel] : [];
		if (!live.textOnly?.ownPrompt) {
			await this.applyVoltMode(live, sessionId, msg.mode);
		}
		let body = this.promptBlocks(live, msg);
		let resumes = 0;

		while (!turn.ended) {
			if (token.isCancellationRequested || turn.userCancelled) {
				// Stopped before this prompt went out (during mode setup or a resume delay).
				this.endTurn(live, turn, 'abort');
				return;
			}
			const outcome = await this.promptOnce(live, turn, sessionId, body);
			if (turn.ended) {
				return;
			}
			const followUp = turn.followUp as TurnFollowUp | undefined;
			turn.followUp = undefined;
			const stopReason = 'result' in outcome ? outcome.result?.stopReason : undefined;
			if (followUp && !token.isCancellationRequested && !turn.userCancelled && !live.client.isDead && (!('result' in outcome) || stopReason === 'cancelled')) {
				// Volt interrupted the agent itself (stall recovery or loop steer): carry on with the follow-up.
				this.flushHeld(turn);
				body = followUp.prompt;
				continue;
			}

			if ('result' in outcome) {
				const result = outcome.result;
				if (holdPlanWall && !turn.usedTools && !token.isCancellationRequested && isCursorPlanWall(turn.assistant)) {
					const fallback = nextCursorFallback(tried);
					if (fallback) {
						const wall = turn.assistant.trim();
						if (wall) {
							this.pushNotice(live, turn, { severity: 'warning', title: wall });
						}
						tried.push(fallback);
						turn.held = [];
						turn.assistant = '';
						turn.usedTools = false;
						await this.setConfigOption(live, sessionId, modelConfigId, fallback);
						turn.push({ type: 'model.reported', provider: this.id, model: fallback });
						turn.push({
							type: 'retry',
							attempt: tried.length,
							delayMs: 0,
							message: `Cursor blocked that model. Retrying with ${fallback === 'auto' ? 'Auto' : 'Composer 2.5'}.`,
						});
						continue;
					}
				}
				this.flushHeld(turn);
				const notices = noticesFromAcpPayload(result);
				for (const notice of notices) {
					this.pushNotice(live, turn, notice);
				}
				const lost = notices.find(isLostAgentProcess);
				if (lost && result?.stopReason !== 'cancelled' && !turn.userCancelled) {
					// claude-agent-acp attaches a `transport_lost` session failure to the prompt response when its
					// Claude process died mid-turn (killed, crashed), and the response reads as a normal end of turn.
					// Left as "done", the chat sat idle on a half-done task (ADEMark C4, round 6). It is the process
					// death it is: the turn fails as a dead process does, and the runtime restarts the agent and sends
					// the prompt again (`isAcpTurnRestartable`).
					this.logService.info(`[ACP] ${this.id} lost its agent process mid-turn: ${lost.title}`);
					this.endTurn(live, turn, 'fail', { message: `ACP session is not running: ${lost.title}`, retryable: true });
					return;
				}
				const usage = parseTokenUsage(result);
				if (usage) {
					turn.push(usage);
				}
				// Off the turn's path: the run ends now and the next prompt waits for the merge (see `stateSync`).
				this.syncSandboxStateAfterTurn(live);
				await this.settleSandboxCheck(live);
				this.endTurn(live, turn, result?.stopReason === 'cancelled' || turn.userCancelled ? 'abort' : 'done');
				return;
			}

			const err = outcome.error;
			if (err instanceof AcpRequestAbandonedError) {
				// Volt stopped waiting: the user's cancel went unanswered, or the turn was ended elsewhere.
				this.endTurn(live, turn, 'abort');
				return;
			}
			const message = err instanceof Error ? err.message : String(err);
			if (holdPlanWall && !live.client.isDead && !token.isCancellationRequested && isCursorTransientError(message)) {
				const fallback = nextCursorFallback(tried);
				if (fallback) {
					tried.push(fallback);
					turn.held = [];
					turn.assistant = '';
					turn.usedTools = false;
					await this.setConfigOption(live, sessionId, modelConfigId, fallback);
					turn.push({ type: 'model.reported', provider: this.id, model: fallback });
					turn.push({
						type: 'retry',
						attempt: tried.length,
						delayMs: 0,
						message: `Cursor hit an internal error. Retrying with ${fallback === 'auto' ? 'Auto' : 'Composer 2.5'}.`,
					});
					continue;
				}
			}
			if (!live.client.isDead && !token.isCancellationRequested && resumes < MAX_TRANSPORT_RESUMES && isAgentTransportError(message)) {
				// The CLI lost its connection mid-turn ("Connection stalled", "PING timed out"). Its session
				// still holds the conversation, so pick the turn up again instead of ending it on an error.
				resumes++;
				this.flushHeld(turn);
				turn.push({ type: 'retry', attempt: resumes, delayMs: TRANSPORT_RESUME_DELAY_MS, message: `The agent's connection dropped (${message.replace(/^.*?Error:\s*/, '')}). Resuming the turn.` });
				await timeout(TRANSPORT_RESUME_DELAY_MS * resumes);
				if (!token.isCancellationRequested && !live.client.isDead && !turn.ended) {
					body = [{ type: 'text', text: 'Your previous response was interrupted by a connection error. Continue exactly where you left off; do not repeat work that is already done.' }];
					continue;
				}
			}
			this.endTurn(live, turn, token.isCancellationRequested || turn.userCancelled ? 'abort' : 'fail', { message, retryable: true });
			return;
		}
	}

	/** One `session/prompt`. The reply can be abandoned through `turn.promptCts` (stall, superseded turn). */
	private async promptOnce(live: IAcpSession, turn: AcpPromptTurn, sessionId: string, body: IAcpPromptBlock[]): Promise<{ result: { stopReason?: string; usage?: unknown } | undefined } | { error: unknown }> {
		const cts = new CancellationTokenSource();
		turn.promptCts = cts;
		turn.cancelSentFor = undefined;
		turn.followUp = undefined;
		turn.lastPrompt = body;
		const request = live.client.request<{ stopReason?: string; usage?: unknown }>('session/prompt', { sessionId, prompt: body }, { token: cts.token });
		live.settling = request.then(() => undefined, () => undefined);
		try {
			return { result: await request };
		} catch (error) {
			return { error };
		} finally {
			if (turn.promptCts === cts) {
				turn.promptCts = undefined;
			}
			cts.dispose();
		}
	}

	/**
	 * The single cancel path: user Stop (token and `interrupt()` both land here), stall recovery,
	 * loop steering and ending a turn. At most one `session/cancel` per prompt. An agent must answer
	 * a cancelled prompt with `stopReason: "cancelled"`; one that does not is cut loose after the linger.
	 */
	private cancelTurn(live: IAcpSession, turn: AcpPromptTurn, why: 'user' | 'recover' | 'steer' | 'end'): void {
		if (why === 'user') {
			turn.userCancelled = true;
		}
		const cts = turn.promptCts;
		if (!cts || turn.cancelSentFor === cts) {
			return;
		}
		turn.cancelSentFor = cts;
		void live.client.notify('session/cancel', { sessionId: live.handle.providerSessionId ?? live.handle.id }).catch(() => undefined);
		const clock = this.supervision.clock ?? realWatchdogClock;
		clock.setTimeout(() => cts.cancel(), this.supervision.cancelLingerMs ?? (live.textOnly ? TEXT_ONLY_CANCEL_LINGER_MS : PROMPT_CANCEL_LINGER_MS));
	}

	/** Queues the turn's last events. A prompt still in flight is cancelled; the next turn waits for it to settle. */
	private endTurn(live: IAcpSession, turn: AcpPromptTurn, reason: 'done' | 'abort' | 'fail', error?: { message: string; retryable: boolean }, incomplete?: 'steps'): void {
		if (turn.ended) {
			return;
		}
		this.flushHeld(turn);
		if (error) {
			turn.push({ type: 'error', message: error.message, retryable: error.retryable });
		}
		turn.push({ type: 'run.end', runId: turn.runId, reason, ...(incomplete ? { incomplete } : {}) });
		turn.watchdog.dispose();
		if (turn.promptCts) {
			this.cancelTurn(live, turn, 'end');
		}
		if (live.turn === turn) {
			live.turn = undefined;
		}
	}

	private promptBlocks(live: IAcpSession, msg: IAgentMessage): IAcpPromptBlock[] {
		// A slash command only runs when it opens the prompt, so it goes without the lead.
		const command = /^\/([\w:-]+)(?:\s|$)/.exec(msg.text)?.[1];
		const lead = command && live.commands?.has(command) ? undefined : msg.lead;
		// Volt's lead is its own block, so the user's words reach the model as they typed them (as Claude
		// Code sends its reminders): gateways and replay tools that match on the user's text still see it.
		const blocks: IAcpPromptBlock[] = lead ? [{ type: 'text', text: lead }, { type: 'text', text: msg.text }] : [{ type: 'text', text: msg.text }];
		live.lastLead = lead;
		// `images` arrives structurally until `IAgentMessage` declares it (WP5).
		const images = (msg as IAgentMessage & { images?: readonly IModelImage[] }).images;
		if (live.promptImages && images?.length) {
			for (const image of images) {
				blocks.push({ type: 'image', mimeType: image.mediaType, data: image.data });
			}
		}
		for (const resource of msg.resources ?? []) {
			blocks.push(acpResourceBlock(resource, !!live.promptEmbedded));
		}
		if (msg.resources?.length) {
			this.logService.info(`[ACP] ${this.id} prompt resources: ${blocks.filter(block => block.type === 'resource' || block.type === 'resource_link').map(block => block.type).join(', ')}`);
		}
		return blocks;
	}

	/**
	 * Plan and Ask must not edit, so they run in the agent's own read-only mode when it has one.
	 * Leaving them hands the mode back to the access policy.
	 */
	private async applyVoltMode(live: IAcpSession, sessionId: string, mode: VoltMode): Promise<void> {
		const target = acpModeForVoltMode(mode, live.modes);
		if (target === live.voltModeId) {
			return;
		}
		if (target) {
			if (await this.setMode(live, sessionId, target)) {
				live.voltModeId = target;
			}
			return;
		}
		live.voltModeId = undefined;
		if (live.policy) {
			await this.applyAccessPolicy(live.handle, live.policy);
		} else {
			const fallback = live.modes?.find(candidate => candidate.id === 'default' || candidate.id === 'agent')?.id;
			if (fallback) {
				await this.setMode(live, sessionId, fallback);
			}
		}
	}

	/** The agent advertised `/name` in its `available_commands_update` (Claude's `/compact`). */
	supportsCommand(session: IAgentSessionHandle, name: string): boolean {
		const live = this.sessions.get(session.id);
		return !!live && !live.client.isDead && !!live.commands?.has(name);
	}

	/** The running turn takes messages without stopping (`_session/steering`). */
	canSteer(session: IAgentSessionHandle): boolean {
		const live = this.sessions.get(session.id);
		return !!live?.steering && !!live.turn && !live.turn.ended;
	}

	/** Puts `text` into the running turn. False when the agent refused (no turn, or it wants a new prompt). */
	async steer(session: IAgentSessionHandle, text: string, images?: readonly IModelImage[]): Promise<boolean> {
		const live = this.sessions.get(session.id);
		const turn = live?.turn;
		if (!live?.steering || !turn || turn.ended) {
			return false;
		}
		const blocks: IAcpPromptBlock[] = [{ type: 'text', text }];
		if (live.promptImages) {
			for (const image of images ?? []) {
				blocks.push({ type: 'image', mimeType: image.mediaType, data: image.data });
			}
		}
		try {
			const result = await live.client.request<{ outcome?: string }>('_session/steering', {
				sessionId: live.handle.providerSessionId ?? live.handle.id,
				prompt: blocks,
				_meta: { steering: { idleBehavior: 'promptRequired' } },
			}, 10_000);
			if (result?.outcome === 'injected') {
				turn.watchdog.activity();
				return true;
			}
		} catch (err) {
			this.logService.info(`[ACP] ${this.id} steering failed`, err);
		}
		return false;
	}

	async interrupt(session: IAgentSessionHandle): Promise<void> {
		const live = this.sessions.get(session.id);
		const turn = live?.turn;
		if (live && turn && !turn.ended) {
			this.cancelTurn(live, turn, 'user');
		}
	}

	async dispose(session: IAgentSessionHandle): Promise<void> {
		const live = this.sessions.get(session.id);
		this.diedResumable.delete(session.id);
		if (!live) {
			return;
		}
		this.sessions.delete(session.id);
		if (live.turn) {
			this.endTurn(live, live.turn, 'abort');
		}
		// A subagent is often closed right after its last turn: let that turn's config merge finish
		// (it is capped at SANDBOX_STATE_SYNC_WAIT_MS) before the sandbox and its overlay go away.
		await live.stateSync;
		await this.stopSession(live);
	}

	private mapUpdate(params: unknown): IVoltEvent[] {
		const body = params as { update?: Record<string, unknown>; sessionUpdate?: string };
		const update = (body.update ?? body) as Record<string, unknown>;
		const kind = String(update.sessionUpdate ?? update.type ?? '');
		const compaction = compactionEventsFromAcpUpdate(update);
		if (compaction) {
			return compaction;
		}
		const events: IVoltEvent[] = [];
		if (kind === 'agent_message_chunk' || kind === 'agent_message') {
			const text = this.contentText(update.content);
			if (text) {
				events.push({ type: 'text.delta', id: String(update.messageId ?? 'acp-text'), delta: text });
			}
		} else if (kind === 'agent_thought_chunk' || kind === 'agent_thought') {
			const text = this.contentText(update.content);
			if (text) {
				events.push({ type: 'reasoning.delta', id: String(update.messageId ?? 'acp-think'), delta: text });
			}
		} else if (kind === 'plan') {
			const entries = (update.entries as { content?: string; status?: string; priority?: string }[] | undefined) ?? [];
			events.push({
				type: 'plan',
				entries: entries.map(e => ({
					content: e.content ?? '',
					status: e.status === 'completed' || e.status === 'in_progress' ? e.status : 'pending',
					priority: e.priority,
				})),
			});
		} else if (kind === 'tool_call') {
			const title = typeof update.title === 'string' ? update.title : undefined;
			const toolKind = typeof update.kind === 'string' ? update.kind : undefined;
			const input = collectAcpToolInput(update);
			const locations = collectAcpToolLocations(update);
			const diffs = collectAcpToolDiffs(update);
			events.push({
				type: 'tool.start',
				callId: String(update.toolCallId ?? 'tool'),
				name: String(title || (toolKind && toolKind !== 'other' ? toolKind : undefined) || 'tool'),
				title,
				input,
				cwd: this.toolCwd(input),
				kind: mapAcpToolKind(toolKind),
				...(locations.length ? { locations } : {}),
				...(diffs.length ? { diffs } : {}),
			});
			const status = String(update.status ?? '');
			if (status === 'completed' || status === 'failed') {
				// Some agents report a call that already finished in its first `tool_call`.
				events.push({
					type: 'tool.end',
					callId: String(update.toolCallId ?? 'tool'),
					result: update.content ?? update.rawOutput ?? update.output,
					error: status === 'failed' ? 'Tool failed' : undefined,
					...(diffs.length ? { diffs } : {}),
				});
			}
		} else if (kind === 'tool_call_update') {
			const status = String(update.status ?? '');
			const callId = String(update.toolCallId ?? 'tool');
			const input = collectAcpToolInput(update);
			if (input) {
				events.push({ type: 'tool.input.delta', callId, delta: input });
			}
			const title = typeof update.title === 'string' && update.title.trim() ? update.title : undefined;
			const toolKind = typeof update.kind === 'string' ? mapAcpToolKind(update.kind) : undefined;
			const locations = collectAcpToolLocations(update);
			const diffs = collectAcpToolDiffs(update);
			if (title || toolKind || locations.length || diffs.length) {
				events.push({
					type: 'tool.update',
					callId,
					...(title ? { title } : {}),
					...(toolKind ? { kind: toolKind } : {}),
					...(locations.length ? { locations } : {}),
					...(diffs.length ? { diffs } : {}),
				});
			}
			if (status === 'completed' || status === 'failed') {
				const rawError = (update.rawOutput as { error?: unknown } | undefined)?.error;
				events.push({
					type: 'tool.end',
					callId,
					result: update.content ?? update.rawOutput ?? update.output,
					error: status === 'failed' ? 'Tool failed' : typeof rawError === 'string' && rawError.trim() ? rawError.trim() : undefined,
					...(diffs.length ? { diffs } : {}),
				});
			}
		} else if (kind === 'session_info_update') {
			const title = typeof update.title === 'string' ? update.title.trim() : '';
			// Volt's own fixed session title (claudeWorkRules) is not a name for the chat, nor is one of
			// Volt's prompt notes an agent took as the first line.
			if (title && !isClaudePlaceholderTitle(title) && !isVoltNoteTitle(title)) {
				events.push({ type: 'title', text: title });
			}
		} else if (kind === 'usage_update' || kind === 'state_update') {
			const usage = parseTokenUsage(update.usage ?? update);
			if (usage) {
				events.push(usage);
			}
		}
		const nestedUsage = kind === 'usage_update' || kind === 'state_update' ? undefined : parseTokenUsage(update.usage);
		if (nestedUsage) {
			events.push(nestedUsage);
		}
		for (const notice of noticesFromAcpUpdate(update)) {
			events.push({
				type: 'notice',
				severity: notice.severity,
				title: notice.title,
				...(notice.description ? { description: notice.description } : {}),
				...(notice.resetAt !== undefined ? { resetAt: notice.resetAt } : {}),
				...(notice.rateLimit ? { rateLimit: notice.rateLimit } : {}),
				...(notice.failure ? { failure: notice.failure } : {}),
			});
		}
		return events;
	}

	/** The working folder a tool call's input names; `input` is its {@link collectAcpToolInput}, built once by the caller. */
	private toolCwd(input: string | undefined): string | undefined {
		// A cheap scan first: most inputs (a whole file for a Write) name no folder and need no parse.
		if (!input || !/"(cwd|workdir|working_directory|workingDirectory)"\s*:/.test(input)) {
			return undefined;
		}
		try {
			const o = JSON.parse(input) as Record<string, unknown>;
			if (!o || typeof o !== 'object') {
				return undefined;
			}
			for (const key of ['cwd', 'workdir', 'working_directory', 'workingDirectory']) {
				if (typeof o[key] === 'string' && o[key]) {
					return o[key] as string;
				}
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	private contentText(content: unknown): string {
		if (!content) {
			return '';
		}
		if (typeof content === 'string') {
			return content;
		}
		if (typeof content === 'object' && content && 'text' in content) {
			return String((content as { text?: string }).text ?? '');
		}
		return '';
	}

	private bindClientRequests(client: AcpJsonRpcClient): void {
		client.handleRequests(async req => {
			const received = Date.now();
			const live = this.sessionForClient(client);
			const turn = live?.turn && !live.turn.ended ? live.turn : undefined;
			// An agent asking Volt something is alive and working.
			turn?.watchdog.activity();
			try {
				await this.answerRequest(client, live, turn, req);
			} catch (err) {
				this.logService.error('[ACP]', err);
				await client.respondError(req.id, err instanceof Error ? err.message : String(err)).catch(() => undefined);
			} finally {
				this.logService.trace(`[ACP] ${req.method} answered in ${Date.now() - received}ms`);
			}
		});
	}

	private async answerRequest(client: AcpJsonRpcClient, live: IAcpSession | undefined, turn: AcpPromptTurn | undefined, req: IAcpIncomingRequest): Promise<void> {
		if (req.method === 'fs/read_text_file' || req.method === 'fs/write_text_file') {
			const params = req.params as { path?: string; uri?: string; file?: string; content?: string; line?: number; limit?: number };
			const path = params.uri || params.path || params.file;
			const uri = this.toUri(path);
			if (!uri) {
				await client.respondError(req.id, 'Missing path');
				return;
			}
			const write = req.method === 'fs/write_text_file';
			const access = write ? 'write' : 'read';
			// A sandboxed agent's files go through the sandbox's file broker: checked on the real path and
			// opened without following a symlink anywhere in it, so a folder swapped for a link between
			// the check and the open cannot redirect the write (B-17). A process Volt cannot place (no
			// session bound to it yet, or gone) is refused unless it was started unconfined (INV-13), and so
			// is a chat Volt should be wrapping whose process it did not wrap. An agent in its own sandbox
			// (Codex `native`) keeps the checked path below.
			const sandboxed = this.sandboxedProcesses.has(client.processId)
				|| !this.unconfinedProcesses.has(client.processId)
				|| (!!live && this.sandboxStrategyOf(live) === 'wrap');
			if (sandboxed) {
				await this.answerSandboxedFs(client, live, turn, req.id, uri, access, params);
				return;
			}
			// The access check and the read are independent: run them together instead of back to back.
			// Reading has no side effects, so a denied request just drops what was read.
			const [allowed, current] = await Promise.all([
				this.authorizeFs(live, turn, write ? 'edit' : 'read', path ?? uri.fsPath),
				write
					? this.fileService.readFile(uri).then(file => file.value.toString(), () => undefined)
					: this.readTextFile(uri, params.line, params.limit).then(text => ({ text }), (error: unknown) => ({ error })),
				// The turn's checkpoint, taken while the prompt already runs, must not see this write.
				write ? turnWriteGate(live?.voltSessionId) : undefined,
			]);
			if (!allowed) {
				await client.respondError(req.id, 'Blocked by Volt access policy');
				return;
			}
			if (live && await this.sandboxBlocks(live, uri.fsPath, access)) {
				if (turn) {
					this.pushActivity(live, turn, { type: 'sandbox.denial', denial: { kind: access, target: uri.fsPath, source: 'volt' } });
				}
				await client.respondError(req.id, `Blocked by Volt sandbox: ${uri.fsPath}`);
				return;
			}
			if (!write) {
				const read = current as { text: string } | { error: unknown };
				if ('error' in read) {
					throw read.error;
				}
				await client.respond(req.id, { content: read.text });
				return;
			}
			const before = current as string | undefined;
			await this.fileService.writeFile(uri, VSBuffer.fromString(params.content ?? ''));
			await client.respond(req.id, {});
			if (live?.voltSessionId) {
				this.writeObserver?.({ sessionId: live.voltSessionId, runId: live.runId ?? '', uri, before });
			}
			if (live && turn) {
				this.applyDirectives(live, turn, turn.supervisor.observeWrite(uri.fsPath, before, params.content ?? ''));
			}
			return;
		}
		if (req.method === 'session/request_permission' && isVoltHostToolPermission(req.params)) {
			// Volt's own MCP tools (questions, the in-app browser) act inside Volt: asking the
			// user before every click of a test run would make them useless.
			await turnWriteGate(live?.voltSessionId);
			await client.respond(req.id, allowOncePermission(req.params));
			return;
		}
		if (req.method === 'cursor/task') {
			// Cursor reports a finished Task here: which model ran it, its id and how long it took.
			const params = req.params as { toolCallId?: unknown; model?: unknown; agentId?: unknown; durationMs?: unknown } | undefined;
			if (live && turn && typeof params?.toolCallId === 'string') {
				this.pushActivity(live, turn, {
					type: 'subagent.update',
					childId: params.toolCallId,
					...(typeof params.model === 'string' && params.model ? { model: params.model } : {}),
				});
			}
			await client.respond(req.id, {});
			return;
		}
		if (req.method === 'cursor/update_todos') {
			// Cursor's to-do tool: its list arrives here, not as an ACP plan update.
			if (live && turn) {
				this.pushActivity(live, turn, planFromCursorTodos(req.params));
			}
			await client.respond(req.id, {});
			return;
		}
		if (req.method === 'cursor/ask_question' || req.method === 'elicitation/create') {
			// The user owns the clock while the question tray is open.
			const paused = turn?.watchdog.pause();
			try {
				await client.respond(req.id, await this.answerQuestions(live, req.method, req.params));
			} finally {
				paused?.dispose();
			}
			return;
		}
		if (req.method === 'session/request_permission' && !turn) {
			// No turn is running: a request left over from a cancelled one (Cursor sends them late) is refused.
			await client.respond(req.id, this.bridge.toNativeResponse({ requestId: '', effect: 'deny', scope: 'once' }, req.params));
			return;
		}
		if (req.method === 'session/request_permission') {
			const request = this.bridge.normalize(req.method, req.params, {
				sessionId: live?.voltSessionId ?? '',
				runId: live?.runId ?? '',
				providerId: this.id,
			});
			if (!request || !this.gate) {
				await client.respond(req.id, this.bridge.toNativeResponse({ requestId: '', effect: 'deny', scope: 'once' }, req.params));
				return;
			}
			// The edit or command runs once it is allowed: the answer also waits for the turn's checkpoint.
			const [decision] = await Promise.all([this.evaluateGate(turn, request), turnWriteGate(live?.voltSessionId)]);
			await client.respond(req.id, this.bridge.toNativeResponse(decision, req.params));
			return;
		}
		await client.respondError(req.id, `Unsupported method ${req.method}`);
	}

	/**
	 * Policy and memoised answers come back synchronously and are used as is; a Promise means the
	 * user is being asked, so the idle watchdog pauses until they answer.
	 */
	private async evaluateGate(turn: AcpPromptTurn | undefined, request: IAccessRequest): Promise<IAccessDecision> {
		const decision = this.gate!.evaluate(request);
		if (!(decision instanceof Promise)) {
			return decision;
		}
		const paused = turn?.watchdog.pause();
		try {
			return await decision;
		} finally {
			paused?.dispose();
		}
	}

	private async answerQuestions(live: IAcpSession | undefined, method: string, params: unknown): Promise<unknown> {
		const cursor = method === 'cursor/ask_question';
		const draft = cursor ? parseQuestionDraft(params) : elicitationToQuestions(params);
		if (!draft || !this.questionAsker || !live?.voltSessionId) {
			// Unanswerable here: Cursor falls back to its permission prompts, Claude to a plain question.
			return cursor ? { outcome: { outcome: 'skipped', reason: 'Volt could not show these questions' } } : { action: 'decline' };
		}
		const response = await this.questionAsker(live.voltSessionId, live.runId ?? '', draft);
		return cursor ? cursorAskQuestionResult(draft, response) : elicitationResult(draft, response);
	}

	private sessionForClient(client: AcpJsonRpcClient): IAcpSession | undefined {
		for (const session of this.sessions.values()) {
			if (session.client === client) {
				return session;
			}
		}
		return undefined;
	}

	private async authorizeFs(live: IAcpSession | undefined, turn: AcpPromptTurn | undefined, action: 'read' | 'edit', path: string): Promise<boolean> {
		if (!this.gate) {
			return action === 'read';
		}
		const decision = await this.evaluateGate(turn, {
			id: generateUuid(),
			sessionId: live?.voltSessionId ?? '',
			runId: live?.runId ?? '',
			providerId: this.id,
			action,
			resource: { type: 'file', value: path },
			risk: classifyRisk(action, path),
			preview: { title: action === 'edit' ? 'Edit' : 'Read', detail: path },
			createdAt: Date.now(),
		});
		return decision.effect === 'allow';
	}

	private async readTextFile(uri: URI, line?: number, limit?: number): Promise<string> {
		const file = await this.fileService.readFile(uri);
		return sliceLines(file.value.toString(), line, limit);
	}

	private toUri(pathOrUri: string | undefined): URI | undefined {
		if (!pathOrUri) {
			return undefined;
		}
		return pathOrUri.includes('://') ? URI.parse(pathOrUri) : URI.file(pathOrUri);
	}
}

/** `fs/read_text_file`'s `line` (1-based) and `limit`, and the 256KB cap. */
function sliceLines(text: string, line?: number, limit?: number): string {
	if (line || limit) {
		const lines = text.split('\n');
		const start = Math.max(0, (typeof line === 'number' && line > 0 ? line : 1) - 1);
		const end = typeof limit === 'number' && limit > 0 ? start + limit : lines.length;
		text = lines.slice(start, end).join('\n');
	}
	const max = 256_000;
	return text.length > max ? `${text.slice(0, max)}\n\n[truncated after 256KB]` : text;
}

function availableCommandsUpdate(params: unknown): ReadonlySet<string> | undefined {
	const update = (params as { update?: { sessionUpdate?: string; availableCommands?: unknown } } | undefined)?.update;
	if (update?.sessionUpdate !== 'available_commands_update' || !Array.isArray(update.availableCommands)) {
		return undefined;
	}
	const names = (update.availableCommands as readonly ({ name?: unknown } | null)[])
		.map(command => typeof command?.name === 'string' ? command.name.replace(/^\//, '').trim() : '')
		.filter(Boolean);
	return new Set(names);
}

function currentModeUpdate(params: unknown): string | undefined {
	const body = params as { update?: { sessionUpdate?: string; currentModeId?: unknown } } | undefined;
	const update = body?.update;
	return update?.sessionUpdate === 'current_mode_update' && typeof update.currentModeId === 'string' ? update.currentModeId : undefined;
}

/** How a native subagent ended (`subagent_state_update`'s state), with its last words as its report. */
function subagentEndEvent(childId: string, child: Pick<IAcpChild, 'text'>, rawState: unknown): Extract<IVoltEvent, { type: 'subagent.completed' }> {
	const state = String(rawState ?? 'completed');
	const status = state === 'failed' ? 'failed' : state === 'cancelled' || state === 'disconnected' ? 'cancelled' : 'completed';
	return {
		type: 'subagent.completed',
		childId,
		status,
		...(child.text.trim() ? { result: child.text.trim() } : {}),
		...(status === 'failed' ? { error: `The subagent ${state}.` } : {}),
	};
}

/** The options a `config_option_update` lists, when it is the session's own (not a subagent's). */
function configOptionsUpdate(params: unknown, rootSessionId: string): IAcpConfigOption[] | undefined {
	const body = params as { sessionId?: unknown; update?: { sessionUpdate?: string; configOptions?: unknown } } | undefined;
	const update = body?.update;
	if (update?.sessionUpdate !== 'config_option_update' || !Array.isArray(update.configOptions) || (typeof body?.sessionId === 'string' && body.sessionId !== rootSessionId)) {
		return undefined;
	}
	return (update.configOptions as unknown[]).filter((option): option is IAcpConfigOption => !!option && typeof (option as { id?: unknown }).id === 'string');
}

/**
 * A `plan` update that arrived with no turn running and still belongs to the chat: the session's own,
 * or a Claude subagent's (Claude keeps one task list per session). Another agent's child plan stays its own.
 */
function isChatPlanUpdate(params: unknown, root: string): boolean {
	const body = params as { sessionId?: unknown; update?: Record<string, unknown> } | undefined;
	const update = body?.update;
	if (update?.sessionUpdate !== 'plan') {
		return false;
	}
	return typeof body?.sessionId !== 'string' || body.sessionId === root || !!(update._meta as { claudeCode?: unknown } | undefined)?.claudeCode;
}

/** `cursor/update_todos` params as a Volt plan event. */
export function planFromCursorTodos(params: unknown): Extract<IVoltEvent, { type: 'plan' }> {
	const todos = (params as { todos?: { content?: string; status?: string }[] } | undefined)?.todos ?? [];
	return {
		type: 'plan',
		entries: todos.map(todo => {
			const status = String(todo.status ?? '').toLowerCase().replace(/^todo_status_/, '');
			return {
				content: todo.content ?? '',
				status: status === 'completed' ? 'completed' : status === 'in_progress' ? 'in_progress' : 'pending',
			};
		}),
	};
}

/** A Volt subagent's agent gets only its profile's host tool groups (`SUBAGENT_HOST_TOOL_GROUPS`); everyone else all of them. */
export function hostToolOptions(req: Pick<IAgentStartRequest, 'subagent' | 'textOnly'>): { readonly groups: readonly VoltHostToolGroup[] } | undefined {
	const profile = req.textOnly ? undefined : subagentProfile(req.subagent);
	return profile ? { groups: SUBAGENT_HOST_TOOL_GROUPS[profile] } : undefined;
}

/**
 * Volt's host MCP server is HTTP. Agents declare HTTP support in `mcpCapabilities.http`; one that
 * does not would reject the whole `session/new` over a transport it cannot speak.
 */
export function acceptedMcpServers(servers: readonly IVoltMcpServer[], capabilities: IAcpMcpCapabilities | undefined): IVoltMcpServer[] {
	return servers.filter(server => server.type !== 'http' || capabilities?.http === true);
}

/** The session already holds this value (Cursor's Auto is the `default` choice). */
export function configValueIsCurrent(option: IAcpConfigOption | undefined, value: string | boolean): boolean {
	if (!option || option.currentValue === undefined || option.currentValue === null) {
		return false;
	}
	const current = String(option.currentValue).trim().toLowerCase();
	const wanted = String(value).trim().toLowerCase();
	if (current === wanted) {
		return true;
	}
	if (wanted === 'auto' && current === 'default') {
		return flattenChoices(option).some(choice => choice.value === 'default' && /^auto$/i.test(choice.name.trim()));
	}
	return false;
}

/** Records a value the agent accepted in the session's copy of its options. */
function markConfigValue(session: IAcpSession, configId: string, value: string | boolean): void {
	const options = session.configOptions;
	if (options?.some(option => option.id === configId && !configValueIsCurrent(option, value))) {
		session.configOptions = options.map(option => option.id === configId ? { ...option, currentValue: value } : option);
	}
}

/** One AIR `async_task_*` update; undefined for any other update. */
function backgroundTaskUpdate(params: unknown): { readonly kind: 'spawned' | 'progress' | 'state'; readonly update: Record<string, unknown> } | undefined {
	const update = (params as { update?: Record<string, unknown> } | undefined)?.update;
	const kind = update?.sessionUpdate;
	if (!update || typeof update.asyncTaskId !== 'string' || !update.asyncTaskId) {
		return undefined;
	}
	return kind === 'async_task_spawned' ? { kind: 'spawned', update }
		: kind === 'async_task_progress' ? { kind: 'progress', update }
			: kind === 'async_task_state_update' ? { kind: 'state', update }
				: undefined;
}

function nonBlank(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function optionalModel(model: string | undefined): { model?: string } {
	return model ? { model } : {};
}

function formatQuiet(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 120) {
		return `${seconds} s`;
	}
	return `${Math.round(seconds / 60)} min`;
}

/**
 * The folder an ACP session opens in: ACP requires an absolute path. `neutral` work (a text-only
 * run, a probe) reads no project, so with no folder it runs in `/tmp`, as Volt's own prompts do;
 * a chat with no absolute folder gets undefined and is refused with a reason.
 */
export function acpSessionCwd(cwd: string | undefined, neutral: boolean): string | undefined {
	if (cwd && isAbsolute(cwd)) {
		return cwd;
	}
	return neutral && !isWindows ? '/tmp' : undefined;
}
