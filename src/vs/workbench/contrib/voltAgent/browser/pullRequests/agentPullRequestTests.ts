/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentPullRequestTests.css';
import { $, addDisposableListener, append, EventHelper, getWindow, isMouseEvent } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { CountBadge } from '../../../../../base/browser/ui/countBadge/countBadge.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ProgressBar } from '../../../../../base/browser/ui/progressbar/progressbar.js';
import { Orientation } from '../../../../../base/browser/ui/sash/sash.js';
import { IView as ISplitViewView, LayoutPriority, SplitView } from '../../../../../base/browser/ui/splitview/splitview.js';
import { Checkbox } from '../../../../../base/browser/ui/toggle/toggle.js';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { defaultCheckboxStyles, defaultCountBadgeStyles, defaultInputBoxStyles, defaultProgressBarStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IVoltPrCheck, IVoltPullRequestDetail } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { AUTOMATE_BROWSER_COMMAND_ID, BROWSER_PAGE_URL_COMMAND_ID, IVoltHostToolResult } from '../../../../services/voltRuntime/common/hostTools.js';
import { prFileGroup } from '../../common/agentPrSummary.js';
import {
	buildCheckWhyPrompt,
	buildFixChecksPrompt,
	buildPrTestMapPrompt,
	buildUntestedPrompt,
	buildWriteTestPrompt,
	detectPrTestCommands,
	IPrRepoRoot,
	IPrTestGap,
	IPrTestMap,
	IPrTestsMeta,
	IPrTestSuite,
	parsePrTestMap,
	prCheckStats,
	PR_TEST_MARKER_CONTENTS,
	PR_TESTS_SYSTEM_PROMPT,
	prUntestedCode,
	sortPrChecks,
} from '../../common/agentPrTests.js';
import {
	buildLaneFixPrompt,
	buildLanePrompt,
	buildProofPrompt,
	buildProofRedoPrompt,
	buildVisualFixPrompt,
	buildVisualQaPrompt,
	buildPrPlanPrompt,
	IPrBlocker,
	IPrEnvVar,
	IPrRecommendation,
	IPrStack,
	IPrTestPlan,
	parsePrPlan,
	PrCaseLaneId,
	prEnvName,
	PR_PLAN_SYSTEM_PROMPT,
	PR_PROJECT_KINDS,
	PR_SCOPES,
	PrScope,
	prStacks,
	withVerifySkill,
	IPrBox,
	IPrCase,
	IPrLaneReport,
	IPrProofItem,
	IPrProofReport,
	IPrVisualFinding,
	IPrVisualReport,
	parsePrReport,
	PrAgentLaneId,
	PrLaneId,
	PrProjectKind,
	PrProofPreset,
	prLanesFor,
	prProjectKinds,
	PrReport,
	prReportBusy,
	prReportFile,
	PrViewportId,
	PR_AGENT_LANES,
	PR_LANE_STAGES,
	PR_PROOF_PRESETS,
	PR_PROOF_STAGES,
	PR_VIEWPORTS,
	PR_VISUAL_STAGES,
	buildAiModeGuide,
	buildPrSamplesPrompt,
	fallbackPrSamples,
	IPrTestSample,
	parsePrSamples,
	PR_SAMPLES_SYSTEM_PROMPT,
} from '../../common/agentPrVerify.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';
import { openMediaTab } from '../mediaInspect/mediaTabChat.js';
import { VIDEO_EDITOR_ID, VideoEditorInput } from '../mediaInspect/videoEditorInput.js';
import { bindTruncatedHoverTooltip, setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltHttpCollections } from '../../../voltHttp/browser/voltHttpCollections.js';
import { IHttpExchange } from '../../../voltHttp/browser/voltHttpService.js';
import { checkDuration, checkIcon, iconSpan } from './agentPullRequestUi.js';
import { setPrTestsRunning } from './agentPullRequestTestsRunning.js';

/** A changed file as the view has it: its patch list (IVoltPrFilePatch) or the detail's file list. */
export interface IPrTestsFileInput {
	readonly path: string;
	readonly additions: number;
	readonly deletions: number;
	/** `added`, `modified`, `deleted`... (`change` on the view's patches). */
	readonly status?: string;
	readonly change?: string;
	/** Unified hunks, when loaded: the Testing Map reads the tests' diffs. */
	readonly patch?: string;
}

export interface IPrTestsInput {
	/** `pr.key@headRefOid`: the Testing Map is kept per head. */
	readonly key: string;
	readonly pr: IVoltPullRequestDetail;
	/** Undefined while the files load. */
	readonly files: readonly IPrTestsFileInput[] | undefined;
	/** The repository's local clone, when there is one. */
	readonly folder: string | undefined;
	/** The model that writes the Testing Map, shown beside its button. */
	readonly modelLabel: string;
}

export interface IPrTestsHost {
	/** One answer from the model; the system prompt keeps it from answering as the chat-title writer. */
	generate(prompt: string, systemPrompt: string): Promise<string>;
	/** Puts `text` in the pull request's review chat, and sends it when `send`. */
	ask(text: string, send: boolean): void;
	/** The review chat while its panel is open: its browser tab is where Volt captures the screens. */
	reviewSession(): string | undefined;
	/** Draws the composer's model picker and the skill picker for Tests (the same ones AI Summary uses). */
	pickers(parent: HTMLElement, store: DisposableStore): void;
	/** The picked verification skill: its name and instructions (Volt's own when none is picked). */
	skill(): Promise<{ readonly name: string; readonly text: string }>;
	/** Shows the file in the Code tab. */
	reveal(path: string, line?: number): void;
	runInTerminal(commandLine: string, cwd: string): void;
	/** Re-runs the failed GitHub Actions runs of the head. */
	rerunFailed(): void;
	/** The Test Agent row: the review chat goes into `host` (the right of the lanes), or back where it was with `undefined`. */
	dockChat(host: HTMLElement | undefined): void;
	/** The docked chat's suggestions, over its composer; `undefined` takes them out. */
	chatAccessory(element: HTMLElement | undefined): void;
	/** Whether the review chat runs a turn now. */
	agentRunning(): boolean;
	/** The review chat started or ended a turn (fires often while it streams). */
	onAgentChange(listener: () => void): IDisposable;
	/** What the docked chat reads with each message about where its results go. */
	chatGuide(text: string): void;
	/** Draws the tab again (a Testing Map or the repository's files arrived). */
	rerender(): void;
}

//#region Caches across renders

type MapState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly map: IPrTestMap }
	| { readonly kind: 'error'; readonly message: string };

/** Testing Maps by `input.key`, across tab switches and reopened views. */
const testMaps = new Map<string, MapState>();
const MAX_MAPS = 30;

/** A clone's root files, read once per folder (undefined: still reading; null: unreadable). */
const repoRoots = new Map<string, IPrRepoRoot | null | undefined>();
const MAX_MARKER_BYTES = 256 * 1024;

/** The report folder of each `folder#number`, once found (the clone may itself be a worktree). */
const reportDirs = new Map<string, URI>();

/** The reports read so far, by report file URI. */
const reports = new Map<string, { readonly mtime: number; readonly report: PrReport }>();

/** Whether any lane's report in `dir` is still running, reading only the reports that changed. */
async function reportsBusy(fileService: IFileService, dir: URI): Promise<boolean> {
	const busy = await Promise.all(PR_AGENT_LANES.map(async lane => {
		const uri = URI.joinPath(dir, prReportFile(lane));
		const key = uri.toString();
		try {
			const stat = await fileService.stat(uri);
			const known = reports.get(key);
			if (known && known.mtime === stat.mtime) {
				return prReportBusy(known.report);
			}
			const report = parsePrReport((await fileService.readFile(uri)).value.toString(), lane);
			if (report) {
				reports.set(key, { mtime: stat.mtime, report });
			}
			return prReportBusy(report);
		} catch {
			return false;
		}
	}));
	return busy.some(Boolean);
}

type ReviewState = 'approved' | 'flagged';

/** The reviewer's verdict on each proof item, by `run`: kept in `proofs-review.json` beside the report. */
interface IProofReview {
	run: string;
	items: Record<string, { state: ReviewState; note?: string; sent?: boolean }>;
}

const reviews = new Map<string, IProofReview>();

/** A row of the lanes list: the Test Agent (the review chat), then the lanes. */
type RowId = PrLaneId | 'agent';

/** Which lane, fix and proof item each pull request had open, by `pr.key`. */
interface ISelection {
	lane?: RowId;
	finding?: number;
	shots?: 'before' | 'after';
	proof?: string;
	/** The proof request form is open over an existing proof. */
	asking?: boolean;
	presets?: PrProofPreset[];
	request?: string;
	/** Sections the reviewer folded, by title key. */
	folded?: string[];
	/** Test Plan recommendations the reviewer ticked, by id. */
	picked?: string[];
}

type PlanState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly plan: IPrTestPlan }
	| { readonly kind: 'error'; readonly message: string };

/** Test Plans by `input.key` (per head). */
const testPlans = new Map<string, PlanState>();

/** The clone's private environment values for the API lane, by folder (read once, written by the tab). */
const envValues = new Map<string, Record<string, string>>();

const selection = new Map<string, ISelection>();

/** The lanes' width, kept as the sash leaves it. */
let laneWidth = 260;

type SamplesState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly samples: readonly IPrTestSample[]; readonly fallback?: boolean };

/** The Test Agent's suggested requests by `input.key` (per head). */
const testSamples = new Map<string, SamplesState>();
/** The suggestions over the Test Agent's composer are folded to their header (kept across pull requests). */
let samplesFolded = false;
/** The suggestions were dismissed for these heads (`input.key`): Refresh in the lane's menu brings them back. */
const samplesDismissed = new Set<string>();
/** When the review chat started the turn it is running, as this tab saw it start. */
let agentSince: number | undefined;
/** The suggestions show this many rows, then scroll. */
const SAMPLES_VISIBLE_ROWS = 5;
const SAMPLE_ROW_HEIGHT = 32;

const POLL_MS = 1500;
const IDLE_POLL_MS = 6000;

//#endregion

//#region Lanes

interface ILaneSpec {
	readonly icon: ThemeIcon;
	readonly title: string;
	/** The suite the lane is, as the strategy slide names it. */
	readonly badge: string;
	readonly description: string;
	/** What a run does, step by step, shown before the first run. */
	readonly steps: readonly string[];
}

function laneSpec(lane: PrLaneId): ILaneSpec {
	switch (lane) {
		case 'visual': return {
			icon: Codicon.deviceMobile,
			title: localize('voltPrVerify.visual', "Visual QA"),
			badge: localize('voltPrVerify.visualBadge', "Phone · Tablet · Desktop"),
			description: localize('voltPrVerify.visualDesc', "Records the changed screens at three sizes, has a critic watch each one, and merges what they find into numbered fixes."),
			steps: [
				localize('voltPrVerify.visualStep1', "Starts the app from a temporary worktree of the head."),
				localize('voltPrVerify.visualStep2', "Records the changed screens at phone, tablet and desktop sizes."),
				localize('voltPrVerify.visualStep3', "A critic per screen looks for overlaps, clipping, overflow, contrast and console errors."),
				localize('voltPrVerify.visualStep4', "Their reports merge into numbered fixes, each shown before and after."),
			],
		};
		case 'proof': return {
			icon: Codicon.deviceCameraVideo,
			title: localize('voltPrVerify.proof', "Proof Recordings"),
			badge: localize('voltPrVerify.proofBadge', "Video & Screenshots"),
			description: localize('voltPrVerify.proofDesc', "Videos and screenshots that show the change working, so you can review it without running it."),
			steps: [],
		};
		case 'browser': return {
			icon: Codicon.browser,
			title: localize('voltPrVerify.browser', "Browser End-to-End"),
			badge: localize('voltPrVerify.browserBadge', "Browser E2E Tests"),
			description: localize('voltPrVerify.browserDesc', "Drives the flows this change touches in a real browser, with assertions on what the user sees."),
			steps: [
				localize('voltPrVerify.browserStep1', "Starts the app from a temporary worktree of the head."),
				localize('voltPrVerify.browserStep2', "Clicks and types through every changed flow in Volt's browser."),
				localize('voltPrVerify.browserStep3', "Covers the happy path, empty, long and wrong input, and going back."),
				localize('voltPrVerify.browserStep4', "Asserts no console errors, failed requests or overflow."),
			],
		};
		case 'cli': return {
			icon: Codicon.terminal,
			title: localize('voltPrVerify.cli', "Command Line End-to-End"),
			badge: localize('voltPrVerify.cliBadge', "tmux E2E Suites"),
			description: localize('voltPrVerify.cliDesc', "Drives the changed commands in a tmux session, the way a person at a terminal would."),
			steps: [
				localize('voltPrVerify.cliStep1', "Builds the CLI in a temporary worktree of the head."),
				localize('voltPrVerify.cliStep2', "Runs each changed command in tmux, prompts and progress output included."),
				localize('voltPrVerify.cliStep3', "Tries typical, edge and bad input, and piping."),
				localize('voltPrVerify.cliStep4', "Checks output, exit codes and error messages."),
			],
		};
		case 'data': return {
			icon: Codicon.database,
			title: localize('voltPrVerify.data', "Data and Volume"),
			badge: localize('voltPrVerify.dataBadge', "Diverse Data & Volume Suites"),
			description: localize('voltPrVerify.dataDesc', "Runs the changed data code over many kinds and volumes of data."),
			steps: [
				localize('voltPrVerify.dataStep1', "Generates empty, typical, edge-value and malformed data sets."),
				localize('voltPrVerify.dataStep2', "Adds a large set to show time and memory."),
				localize('voltPrVerify.dataStep3', "Applies and rolls back migrations on a copy."),
				localize('voltPrVerify.dataStep4', "Reports what each data set does and how long it takes."),
			],
		};
		case 'unit': return {
			icon: Codicon.beaker,
			title: localize('voltPrVerify.unit', "Unit and Integration"),
			badge: localize('voltPrVerify.unitBadge', "Repository Tests"),
			description: localize('voltPrVerify.unitDesc', "The repository's own suites, run on the head: the tests this change touches first."),
			steps: [
				localize('voltPrVerify.unitStep1', "Installs what the tests need in a temporary worktree of the head."),
				localize('voltPrVerify.unitStep2', "Runs the changed tests first, then the suites that cover the changed code."),
				localize('voltPrVerify.unitStep3', "Reports each failure with its assertion and file:line."),
			],
		};
		case 'plan': return {
			icon: Codicon.checklist,
			title: localize('voltPrVerify.plan', "Test Plan"),
			badge: localize('voltPrVerify.planBadge', "Coverage & Recommendations"),
			description: localize('voltPrVerify.planDesc', "What this change can affect beyond its own lines, and the checks it needs. You pick which ones run."),
			steps: [],
		};
		case 'api': return {
			icon: Codicon.symbolInterface,
			title: localize('voltPrVerify.api', "API"),
			badge: localize('voltPrVerify.apiBadge', "Volt Client Requests"),
			description: localize('voltPrVerify.apiDesc', "Every endpoint the change touches as a replayable request in Volt Client, with tokens minted into variables and your environment values."),
			steps: [
				localize('voltPrVerify.apiStep1', "Starts the server from a worktree of the head, with its database in a container when it needs one."),
				localize('voltPrVerify.apiStep2', "Writes a .http file: one request per endpoint, a login that mints the token into a variable, a test in each."),
				localize('voltPrVerify.apiStep3', "Reads hosts and secrets from your environment, never from the file; lists the values it needs below."),
				localize('voltPrVerify.apiStep4', "Sends every request and reports what came back; open the file in Volt Client to replay any of them."),
			],
		};
		case 'mobile': return {
			icon: Codicon.deviceMobile,
			title: localize('voltPrVerify.mobile', "Mobile"),
			badge: localize('voltPrVerify.mobileBadge', "Simulator & Emulator"),
			description: localize('voltPrVerify.mobileDesc', "Builds the app (Expo, React Native, Flutter, NativeScript, Swift, Kotlin, watchOS) and drives the changed screens on a simulator beside the chat."),
			steps: [
				localize('voltPrVerify.mobileStep1', "Finds the framework and builds the app from a worktree of the head."),
				localize('voltPrVerify.mobileStep2', "Boots an iOS simulator or Android emulator inside Volt and installs it."),
				localize('voltPrVerify.mobileStep3', "Taps, types and scrolls through the changed screens; runs the platform's own tests."),
				localize('voltPrVerify.mobileStep4', "Lists what needs a real device or a missing runtime (watchOS, Bluetooth, push) instead of guessing."),
			],
		};
		case 'services': return {
			icon: Codicon.server,
			title: localize('voltPrVerify.services', "Services in Containers"),
			badge: localize('voltPrVerify.servicesBadge', "Postgres · MongoDB · Redis · Kafka"),
			description: localize('voltPrVerify.servicesDesc', "Integration tests against real databases and queues started in throwaway containers."),
			steps: [
				localize('voltPrVerify.servicesStep1', "Finds the services the change talks to from its config, compose files and code."),
				localize('voltPrVerify.servicesStep2', "Starts each in a throwaway container, migrates and seeds it."),
				localize('voltPrVerify.servicesStep3', "Runs reads, writes, transactions, constraint violations and reconnects against them."),
				localize('voltPrVerify.servicesStep4', "Stops and removes every container it started."),
			],
		};
		case 'hardware': return {
			icon: Codicon.circuitBoard,
			title: localize('voltPrVerify.hardware', "Hardware Simulation"),
			badge: localize('voltPrVerify.hardwareBadge', "QEMU · Renode · Wokwi"),
			description: localize('voltPrVerify.hardwareDesc', "Firmware and hardware-facing code built with its toolchain and run in an emulator; what needs the board is listed for a person."),
			steps: [
				localize('voltPrVerify.hardwareStep1', "Builds with the project's toolchain (PlatformIO, Arduino CLI, Zephyr, ESP-IDF, CMake)."),
				localize('voltPrVerify.hardwareStep2', "Runs host-side tests and the firmware in an emulator when one fits."),
				localize('voltPrVerify.hardwareStep3', "Lists what needs the physical board, a sensor or an instrument."),
			],
		};
		case 'ci': return {
			icon: Codicon.githubAction,
			title: localize('voltPrVerify.ci', "Continuous Integration"),
			badge: localize('voltPrVerify.ciBadge', "GitHub Checks"),
			description: localize('voltPrVerify.ciDesc', "What the repository's CI reported on the latest commit."),
			steps: [],
		};
	}
}

const PRESETS: readonly PrProofPreset[] = ['walkthrough', 'screens', 'beforeAfter', 'repro'];

function presetSpec(preset: PrProofPreset): { readonly icon: ThemeIcon; readonly label: string; readonly detail: string } {
	switch (preset) {
		case 'walkthrough': return { icon: Codicon.deviceCameraVideo, label: localize('voltPrVerify.presetWalk', "Walkthrough Video"), detail: localize('voltPrVerify.presetWalkDetail', "Every changed flow, one chapter each") };
		case 'screens': return { icon: Codicon.deviceMobile, label: localize('voltPrVerify.presetScreens', "Every Screen"), detail: localize('voltPrVerify.presetScreensDetail', "Screenshots at phone, tablet and desktop") };
		case 'beforeAfter': return { icon: Codicon.compareChanges, label: localize('voltPrVerify.presetBeforeAfter', "Before and After"), detail: localize('voltPrVerify.presetBeforeAfterDetail', "Base branch beside the head") };
		case 'repro': return { icon: Codicon.bug, label: localize('voltPrVerify.presetRepro', "Bug Repro"), detail: localize('voltPrVerify.presetReproDetail', "The bug on base, gone on the head") };
	}
}

function kindLabel(kind: PrProjectKind): string {
	switch (kind) {
		case 'web': return localize('voltPrVerify.kindWeb', "Web UI");
		case 'mobile': return localize('voltPrVerify.kindMobile', "Mobile App");
		case 'watch': return localize('voltPrVerify.kindWatch', "watchOS / Wear OS");
		case 'api': return localize('voltPrVerify.kindApi', "API / Backend");
		case 'cli': return localize('voltPrVerify.kindCli', "CLI");
		case 'desktop': return localize('voltPrVerify.kindDesktop', "Desktop App");
		case 'data': return localize('voltPrVerify.kindData', "Data Pipeline");
		case 'services': return localize('voltPrVerify.kindServices', "Containers & Services");
		case 'hardware': return localize('voltPrVerify.kindHardware', "Hardware / Embedded");
		case 'library': return localize('voltPrVerify.kindLibrary', "Library");
	}
}

function kindIcon(kind: PrProjectKind): ThemeIcon {
	switch (kind) {
		case 'web': return Codicon.browser;
		case 'mobile': return Codicon.deviceMobile;
		case 'watch': return Codicon.watch;
		case 'api': return Codicon.symbolInterface;
		case 'cli': return Codicon.terminal;
		case 'desktop': return Codicon.window;
		case 'data': return Codicon.database;
		case 'services': return Codicon.server;
		case 'hardware': return Codicon.circuitBoard;
		case 'library': return Codicon.package;
	}
}

function kindHint(kind: PrProjectKind): string {
	switch (kind) {
		case 'web': return localize('voltPrVerify.kindWebHint', "Visual QA, browser end-to-end");
		case 'mobile': return localize('voltPrVerify.kindMobileHint', "Simulator and emulator runs");
		case 'watch': return localize('voltPrVerify.kindWatchHint', "Watch simulator runs");
		case 'api': return localize('voltPrVerify.kindApiHint', "Requests in Volt Client");
		case 'cli': return localize('voltPrVerify.kindCliHint', "tmux end-to-end");
		case 'desktop': return localize('voltPrVerify.kindDesktopHint', "Window recordings");
		case 'data': return localize('voltPrVerify.kindDataHint', "Varied data, containers");
		case 'services': return localize('voltPrVerify.kindServicesHint', "Postgres, MongoDB, Redis…");
		case 'hardware': return localize('voltPrVerify.kindHardwareHint', "Emulators");
		case 'library': return localize('voltPrVerify.kindLibraryHint', "Unit tests");
	}
}

function scopeLabel(scope: PrScope): string {
	switch (scope) {
		case 'pr': return localize('voltPrVerify.scopePr', "Pull Request");
		case 'feature': return localize('voltPrVerify.scopeFeature', "Feature");
		case 'integration': return localize('voltPrVerify.scopeIntegration', "Integration");
		case 'e2e': return localize('voltPrVerify.scopeE2e', "End to End");
	}
}

function scopeHint(scope: PrScope): string {
	switch (scope) {
		case 'pr': return localize('voltPrVerify.scopePrHint', "Only what the pull request changes");
		case 'feature': return localize('voltPrVerify.scopeFeatureHint', "The whole feature, callers and callees");
		case 'integration': return localize('voltPrVerify.scopeIntegrationHint', "With the real systems around it");
		case 'e2e': return localize('voltPrVerify.scopeE2eHint', "From a user's action to the result");
	}
}

/** A menu row's leading checkbox and icon, for a multi-select menu. */
function checkIcon2(checked: boolean, icon: ThemeIcon): () => HTMLElement {
	return () => {
		const box = $('span.volt-pr-verify-menu-check');
		const square = append(box, $(`span.square${checked ? '.on' : ''}`));
		if (checked) {
			square.appendChild(renderIcon(Codicon.check));
		}
		box.appendChild(renderIcon(icon));
		return box;
	};
}

function blockerIcon(blocker: IPrBlocker): ThemeIcon {
	switch (blocker.kind) {
		case 'secret': return Codicon.key;
		case 'device': return Codicon.deviceMobile;
		case 'service': return Codicon.server;
		case 'data': return Codicon.database;
		case 'tool': return Codicon.tools;
		case 'access': return Codicon.lock;
		default: return Codicon.question;
	}
}

function viewportLabel(id: PrViewportId): string {
	switch (id) {
		case 'phone': return localize('voltPrVerify.phone', "Phone");
		case 'tablet': return localize('voltPrVerify.tablet', "Tablet");
		case 'desktop': return localize('voltPrVerify.desktop', "Desktop");
	}
}

function stageLabel(stage: string): string {
	switch (stage) {
		case 'setup': return localize('voltPrVerify.stSetup', "Set up");
		case 'record': return localize('voltPrVerify.stRecord', "Record");
		case 'critique': return localize('voltPrVerify.stCritique', "AI critics");
		case 'merge': return localize('voltPrVerify.stMerge', "Merge reports");
		case 'fix': return localize('voltPrVerify.stFix', "Fix");
		case 'run': return localize('voltPrVerify.stRun', "Run cases");
		case 'report': return localize('voltPrVerify.stReport', "Report");
		case 'edit': return localize('voltPrVerify.stEdit', "Title and caption");
		default: return localize('voltPrVerify.stDone', "Done");
	}
}

function busyLabel(report: PrReport): string {
	return report.note || localize('voltPrVerify.busy', "{0}…", stageLabel(report.stage));
}

//#endregion

//#region Small helpers

function metaOf(pr: IVoltPullRequestDetail): IPrTestsMeta {
	return {
		repo: `${pr.repo.owner}/${pr.repo.name}`,
		number: pr.number,
		title: pr.title,
		body: pr.body,
		base: pr.baseRefName,
		head: pr.headRefName,
		headSha: pr.headRefOid,
		provider: pr.provider,
	};
}

function statusOf(file: IPrTestsFileInput): string | undefined {
	return file.status ?? file.change;
}

/** A control in a list row: the list must not take its press as picking the row. */
function quiet(element: HTMLElement, store: DisposableStore, run: () => void): void {
	store.add(addDisposableListener(element, 'mousedown', e => e.stopPropagation()));
	store.add(addDisposableListener(element, 'dblclick', e => e.stopPropagation()));
	store.add(addDisposableListener(element, 'click', e => {
		EventHelper.stop(e, true);
		run();
	}));
}

const SPIN_MS = 1000;

/**
 * An icon; a spinning one keeps its own square box (never shrunk or clipped by the text beside it)
 * and its phase across redraws, so a row drawn again on every report change keeps turning smoothly.
 */
function statusIcon(icon: ThemeIcon): HTMLElement {
	const node = renderIcon(icon);
	if (icon.id.endsWith('~spin')) {
		node.classList.add('volt-pr-verify-spin');
		node.style.animationDelay = `-${Date.now() % SPIN_MS}ms`;
	}
	return node;
}

const SPIN = ThemeIcon.modify(Codicon.loading, 'spin');

function iconButton(parent: HTMLElement, icon: ThemeIcon, tooltip: string, store: DisposableStore, run: () => void, enabled = true): HTMLButtonElement {
	const button = append(parent, $('button.volt-pr-icon-button.subtle')) as HTMLButtonElement;
	button.type = 'button';
	button.disabled = !enabled;
	button.appendChild(statusIcon(icon));
	button.setAttribute('aria-label', tooltip);
	setAgentTooltip(button, tooltip);
	quiet(button, store, run);
	return button;
}

/** Muted text after a label, as a VS Code list row's description. */
function pill(parent: HTMLElement, text: string, tone?: string): HTMLElement {
	const element = append(parent, $(`span.volt-pr-verify-desc${tone ? `.${tone}` : ''}`));
	element.textContent = text;
	return element;
}

function pathLabel(parent: HTMLElement, path: string, line?: number): HTMLElement {
	const label = append(parent, $('span.volt-pr-verify-path'));
	const slash = path.lastIndexOf('/');
	append(label, $('span.name')).textContent = (slash < 0 ? path : path.slice(slash + 1)) + (line ? `:${line}` : '');
	if (slash > 0) {
		append(label, $('span.dir')).textContent = path.slice(0, slash);
	}
	label.title = line ? `${path}:${line}` : path;
	return label;
}

function clock(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function mimeOf(path: string): string {
	const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
	switch (ext) {
		case 'webm': return 'video/webm';
		case 'mp4': case 'm4v': return 'video/mp4';
		case 'mov': return 'video/quicktime';
		case 'png': return 'image/png';
		case 'gif': return 'image/gif';
		case 'webp': return 'image/webp';
		default: return 'image/jpeg';
	}
}

interface IRowTemplate {
	readonly row: HTMLElement;
	readonly store: DisposableStore;
}

class RowRenderer<T> implements IListRenderer<T, IRowTemplate> {
	constructor(readonly templateId: string, private readonly draw: (item: T, row: HTMLElement, store: DisposableStore) => void) { }
	renderTemplate(container: HTMLElement): IRowTemplate {
		return { row: append(container, $('.volt-pr-verify-row')), store: new DisposableStore() };
	}
	renderElement(item: T, _index: number, template: IRowTemplate): void {
		template.store.clear();
		template.row.replaceChildren();
		template.row.className = 'volt-pr-verify-row';
		this.draw(item, template.row, template.store);
	}
	disposeTemplate(template: IRowTemplate): void {
		template.store.dispose();
	}
}

class RowDelegate<T> implements IListVirtualDelegate<T> {
	constructor(private readonly height: (item: T) => number, private readonly templateId: string) { }
	getHeight(item: T): number {
		return this.height(item);
	}
	getTemplateId(): string {
		return this.templateId;
	}
}

interface IListSpec<T> {
	readonly className: string;
	readonly items: readonly T[];
	readonly height: (item: T) => number;
	readonly ariaLabel: string;
	readonly getId: (item: T) => string;
	readonly getAriaLabel: (item: T) => string;
	readonly draw: (item: T, row: HTMLElement, store: DisposableStore) => void;
	readonly onOpen?: (item: T) => void;
	/** Scroll inside this many px instead of growing. */
	readonly maxHeight?: number;
}

//#endregion

interface ILaneState {
	readonly lane: RowId;
	readonly report?: PrReport;
	/** When the report last changed. */
	readonly at?: number;
}

interface IView {
	readonly input: IPrTestsInput;
	readonly kindsHost: HTMLElement;
	readonly actionsHost: HTMLElement;
	readonly lanes: WorkbenchList<ILaneState>;
	readonly detail: HTMLElement;
	readonly detailStore: DisposableStore;
	readonly headStore: DisposableStore;
	readonly progress: ProgressBar;
	/** The Test Agent row's pane: the review chat docks here, the width of everything right of the lanes. */
	readonly agentHost: HTMLElement;
	/** The suggested requests, over the docked chat's composer. */
	readonly samplesHost: HTMLElement;
	readonly samplesStore: DisposableStore;
	/** The review chat is docked in `agentHost` now. */
	agentShown: boolean;
}

const OPTIONS_KEY = 'volt.pullRequests.verify';

interface IVerifyOptions {
	autoFix: boolean;
	scope: PrScope;
	/** `owner/name` → kinds the user switched on or off. */
	kinds: Record<string, { on: PrProjectKind[]; off: PrProjectKind[] }>;
}

/**
 * The pull request view's Tests tab, after the "review AI-generated code" workflow: testing is
 * matched to what the project is (a UI gets visual QA at phone, tablet and desktop sizes and
 * browser end-to-end tests, a command line gets tmux runs, data code gets suites over many kinds
 * and volumes of data, everything gets proof recordings, its unit tests and CI). The review agent
 * runs each lane in a worktree of the head and reports into a JSON file the tab reads as it
 * changes; Volt captures the screens itself (visual QA's before and after, the proof's
 * screenshots) in the review chat's browser tab.
 */
export class AgentPullRequestTests extends Disposable {

	private disposed = false;
	private view: IView | undefined;
	private options: IVerifyOptions;
	/** Blob URLs of screenshots and videos by `uri#mtime`. */
	private readonly media = new Map<string, string>();
	/** Captures in flight, by key. */
	private readonly capturing = new Set<string>();

	constructor(
		private readonly host: IPrTestsHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IFileService private readonly fileService: IFileService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IEditorService private readonly editorService: IEditorService,
		@IVoltHttpCollections private readonly httpCollections: IVoltHttpCollections,
	) {
		super();
		this.options = this.readOptions();
		this._register(toDisposable(() => {
			this.disposed = true;
			for (const url of this.media.values()) {
				URL.revokeObjectURL(url);
			}
			this.media.clear();
		}));
	}

	//#region Options

	private readOptions(): IVerifyOptions {
		try {
			const stored = JSON.parse(this.storageService.get(OPTIONS_KEY, StorageScope.PROFILE) ?? '{}');
			// Older builds stored a Lanes | AI `mode` (and a suggestions height): read past them, they are dropped on the next save.
			return {
				autoFix: stored.autoFix === true,
				scope: PR_SCOPES.includes(stored.scope) ? stored.scope : 'pr',
				kinds: stored.kinds && typeof stored.kinds === 'object' ? stored.kinds : {},
			};
		} catch {
			return { autoFix: false, scope: 'pr', kinds: {} };
		}
	}

	private saveOptions(): void {
		this.storageService.store(OPTIONS_KEY, JSON.stringify(this.options), StorageScope.PROFILE, StorageTarget.USER);
	}

	//#endregion

	//#region Render

	render(parent: HTMLElement, input: IPrTestsInput, store: DisposableStore): void {
		const root = append(parent, $('.volt-pr-verify'));
		store.add(toDisposable(() => root.remove()));

		// The strategy, as a toolbar: what kind of project this is (so which lanes check it), Auto-fix, Run All.
		const head = append(root, $('.volt-pr-verify-head'));
		const kindsHost = append(head, $('.volt-pr-verify-kinds'));
		append(head, $('span.volt-pr-spacer'));
		// The model and skill every run uses: drawn once, so a report landing never closes an open picker.
		const pickersHost = append(head, $('.volt-pr-verify-pickers'));
		append(pickersHost, $('span.volt-pr-verify-head-label')).textContent = localize('voltPrVerify.runWith', "Run with");
		this.host.pickers(pickersHost, store);
		const actionsHost = append(head, $('.volt-pr-verify-head-actions'));

		// Lanes beside the chosen lane, in a split view with a sash, as VS Code's own views are.
		const split = append(root, $('.volt-pr-verify-split'));
		const lanesHost = $('.volt-pr-verify-lanes');
		const detailPane = $('.volt-pr-verify-detail-pane');
		const progressHost = append(detailPane, $('.volt-pr-verify-progress'));
		const progress = store.add(new ProgressBar(progressHost, defaultProgressBarStyles));
		const detail = append(detailPane, $('.volt-pr-verify-detail'));
		// The Test Agent row puts the review chat here, the whole width right of the lanes.
		const agentHost = append(detailPane, $('.volt-pr-verify-agent-chat'));
		agentHost.hidden = true;
		// Its suggestions go over the chat's composer, not beside it.
		const samplesHost = $('.volt-pr-suggest');

		const lanes = store.add(this.instantiationService.createInstance(WorkbenchList<ILaneState>, 'VoltPrVerifyLanes', lanesHost, new RowDelegate<ILaneState>(() => 44, 'lane'), [new RowRenderer<ILaneState>('lane', (state, row, rowStore) => this.drawLane(state, row, rowStore))], {
			identityProvider: { getId: state => state.lane },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltPrVerify.lanesAria', "Verification lanes"),
				getAriaLabel: state => `${state.lane === 'agent' ? localize('voltPrVerify.agentTitle', "Test Agent") : laneSpec(state.lane).title}: ${this.statusText(state).text}`,
			},
		}));
		store.add(lanes.onDidChangeSelection(e => {
			const lane = e.elements[0]?.lane;
			if (lane && lane !== this.selected(input).lane) {
				this.select(input, { lane, finding: undefined });
				this.drawDetail();
			}
		}));
		store.add(lanes.onContextMenu(e => {
			if (e.element) {
				const actions = this.laneMenu(input, e.element);
				if (actions.length) {
					this.contextMenuService.showContextMenu({ getAnchor: () => e.anchor, getActions: () => actions });
				}
			}
		}));
		const splitView = store.add(new SplitView(split, { orientation: Orientation.HORIZONTAL, proportionalLayout: false }));
		const lanesView: ISplitViewView = {
			element: lanesHost,
			minimumSize: 150,
			maximumSize: 480,
			priority: LayoutPriority.Low,
			onDidChange: Event.None,
			layout: width => lanes.layout(split.clientHeight, width),
		};
		const detailView: ISplitViewView = {
			element: detailPane,
			minimumSize: 260,
			maximumSize: Number.POSITIVE_INFINITY,
			priority: LayoutPriority.High,
			onDidChange: Event.None,
			layout: () => undefined,
		};
		splitView.addView(lanesView, laneWidth, 0, true);
		splitView.addView(detailView, 400, 1, true);
		store.add(splitView.onDidSashChange(() => {
			laneWidth = splitView.getViewSize(0);
		}));
		const layoutSplit = () => {
			if (split.clientWidth > 0) {
				splitView.layout(split.clientWidth);
				lanes.layout(split.clientHeight, splitView.getViewSize(0));
			}
		};
		const observer = new (getWindow(root).ResizeObserver)(layoutSplit);
		observer.observe(split);
		store.add(toDisposable(() => observer.disconnect()));

		const view: IView = { input, kindsHost, actionsHost, lanes, detail, progress, agentHost, samplesHost, agentShown: false, detailStore: store.add(new DisposableStore()), headStore: store.add(new DisposableStore()), samplesStore: store.add(new DisposableStore()) };
		this.view = view;
		store.add(toDisposable(() => {
			this.hideAgent(view);
			if (this.view === view) {
				this.view = undefined;
			}
		}));
		// The Test Agent row says when the chat starts or ends a turn (its events come with every streamed chunk).
		let agentBusy = this.host.agentRunning();
		store.add(this.host.onAgentChange(() => {
			const busy = this.host.agentRunning();
			if (busy !== agentBusy && this.view === view) {
				agentBusy = busy;
				agentSince = busy ? Date.now() : undefined;
				this.refreshLanes();
			}
		}));

		this.drawHead();
		this.refreshLanes();
		this.drawDetail();
		layoutSplit();
		// Where the chat's results go, read with every message while it is the Test Agent.
		void this.ensureReportDir(input).then(dir => {
			if (dir && this.view === view) {
				this.host.chatGuide(buildAiModeGuide(metaOf(input.pr), dir.fsPath, this.laneIds(input)));
			}
		});

		// The reports change while the agent works: read them again, faster while a run is going.
		let timer: ReturnType<typeof setTimeout> | undefined;
		const tick = async () => {
			timer = undefined;
			if (this.view !== view) {
				return;
			}
			await this.poll(view).catch(() => undefined);
			if (this.view === view) {
				const busy = PR_AGENT_LANES.some(lane => prReportBusy(this.reportOf(view.input, lane)));
				timer = setTimeout(tick, busy ? POLL_MS : IDLE_POLL_MS);
			}
		};
		void tick();
		store.add(toDisposable(() => timer && clearTimeout(timer)));
	}

	/** Set when the Tests tab is opened: its next paint selects the Test Agent row. */
	private agentNext = true;

	/** The Tests tab was opened: show the Test Agent first, whatever lane was picked last time. */
	openAtAgent(): void {
		this.agentNext = true;
	}

	private selected(input: IPrTestsInput): ISelection {
		return selection.get(input.pr.key) ?? {};
	}

	private select(input: IPrTestsInput, change: Partial<ISelection>): void {
		selection.set(input.pr.key, { ...this.selected(input), ...change });
	}

	//#endregion

	//#region Test Agent

	/** Sends to the review chat with the Test Agent row selected, so the chat is on screen when it answers. */
	private ask(text: string, send: boolean): void {
		const view = this.view;
		if (view && this.selected(view.input).lane !== 'agent') {
			this.select(view.input, { lane: 'agent', finding: undefined });
			this.refreshLanes();
			this.drawDetail();
		}
		this.host.ask(text, send);
	}

	/** The Test Agent row: the review chat takes the whole width right of the lanes, its suggestions over its composer. */
	private showAgent(view: IView): void {
		view.detail.hidden = true;
		view.agentHost.hidden = false;
		view.progress.stop().hide();
		if (view.agentShown) {
			return;
		}
		view.agentShown = true;
		this.host.dockChat(view.agentHost);
		this.host.chatAccessory(view.samplesHost);
		this.drawSamples();
		if (!testSamples.has(view.input.key) && view.input.files) {
			this.generateSamples(view.input);
		}
	}

	/** Another lane: its detail is back, and the review chat goes home (the Deep Dive panel). */
	private hideAgent(view: IView): void {
		view.agentHost.hidden = true;
		view.detail.hidden = false;
		if (!view.agentShown) {
			return;
		}
		view.agentShown = false;
		view.samplesStore.clear();
		view.samplesHost.replaceChildren();
		this.host.chatAccessory(undefined);
		this.host.dockChat(undefined);
	}

	private generateSamples(input: IPrTestsInput): void {
		const files = input.files;
		if (!files || testSamples.get(input.key)?.kind === 'loading') {
			return;
		}
		const key = input.key;
		testSamples.set(key, { kind: 'loading' });
		this.drawSamples();
		const lanes = this.laneIds(input);
		const prompt = buildPrSamplesPrompt(metaOf(input.pr), files.map(file => ({ path: file.path, additions: file.additions, deletions: file.deletions, patch: file.patch })), this.kinds(input).active, this.stacks(input), lanes);
		const fallback = () => testSamples.set(key, { kind: 'ready', samples: fallbackPrSamples(metaOf(input.pr), lanes), fallback: true });
		this.host.generate(prompt, PR_SAMPLES_SYSTEM_PROMPT).then(text => {
			const samples = parsePrSamples(text);
			if (samples) {
				testSamples.set(key, { kind: 'ready', samples });
			} else {
				fallback();
			}
		}, () => fallback()).finally(() => {
			if (!this.disposed && this.view?.input.key === key) {
				this.drawSamples();
			}
		});
	}

	/**
	 * The suggested requests over the Test Agent's composer, as a card of the composer's: a header
	 * (fold, refresh, dismiss), then a list of at most five rows that scrolls; a skeleton while the
	 * model writes them.
	 */
	private drawSamples(): void {
		const view = this.view;
		if (!view || !view.agentShown) {
			return;
		}
		const host = view.samplesHost;
		view.samplesStore.clear();
		host.replaceChildren();
		const store = view.samplesStore;
		const input = view.input;
		const dismissed = samplesDismissed.has(input.key);
		host.classList.toggle('dismissed', dismissed);
		if (dismissed) {
			return;
		}
		const state = testSamples.get(input.key);
		host.classList.toggle('folded', samplesFolded);

		const head = append(host, $('.volt-pr-suggest-head'));
		head.tabIndex = 0;
		head.setAttribute('role', 'button');
		head.setAttribute('aria-expanded', String(!samplesFolded));
		head.appendChild(renderIcon(samplesFolded ? Codicon.chevronRight : Codicon.chevronDown));
		append(head, $('span.volt-pr-suggest-title')).textContent = localize('voltPrVerify.suggestionsTitle', "Suggestions");
		if (state?.kind === 'ready') {
			append(head, $('span.volt-pr-suggest-count')).textContent = String(state.samples.length);
			if (state.fallback) {
				const note = pill(head, localize('voltPrVerify.samplesFallback', "general"));
				setAgentTooltip(note, localize('voltPrVerify.samplesFallbackTip', "The model did not write suggestions for this PR, so these are general ones. Refresh to try again."));
			}
		}
		append(head, $('span.volt-pr-spacer'));
		const aside = append(head, $('span.volt-pr-suggest-actions'));
		iconButton(aside, Codicon.refresh, localize('voltPrVerify.samplesRefresh', "Suggest Again with {0}", input.modelLabel), store, () => {
			testSamples.delete(input.key);
			this.generateSamples(input);
		}, !!input.files && state?.kind !== 'loading');
		iconButton(aside, Codicon.close, localize('voltPrVerify.samplesDismiss', "Hide Suggestions"), store, () => {
			samplesDismissed.add(input.key);
			this.drawSamples();
		});
		const flip = () => {
			samplesFolded = !samplesFolded;
			this.drawSamples();
		};
		store.add(addDisposableListener(head, 'click', e => {
			if (!(e.target as HTMLElement).closest('button')) {
				flip();
			}
		}));
		store.add(addDisposableListener(head, 'keydown', e => {
			if (e.target === head && (e.key === 'Enter' || e.key === ' ')) {
				e.preventDefault();
				flip();
			}
		}));
		if (samplesFolded) {
			return;
		}

		if (!state || state.kind === 'loading') {
			const skeleton = append(host, $('.volt-pr-suggest-skeleton'));
			skeleton.setAttribute('aria-busy', 'true');
			skeleton.setAttribute('aria-label', localize('voltPrVerify.samplesLoading', "Writing suggestions for this PR with {0}", input.modelLabel));
			// As tall as the rows that replace it: an icon, a title, a muted description, on one line.
			for (const [a, b] of [[28, 46], [22, 52], [32, 38]]) {
				const row = append(skeleton, $('.volt-pr-suggest-skeleton-row'));
				append(row, $('span.volt-pr-skeleton-line.icon'));
				append(row, $('span.volt-pr-skeleton-line')).style.width = `${a}%`;
				append(row, $('span.volt-pr-skeleton-line.thin')).style.width = `${b}%`;
			}
			return;
		}

		// A suggestion taken (sent or put in the composer to edit) folds the card, leaving room for the chat.
		// After the click: folding redraws the card, and the list must not go while it handles its own event.
		const fold = () => getWindow(host).setTimeout(() => {
			if (!samplesFolded) {
				samplesFolded = true;
				this.drawSamples();
			}
		}, 0);
		const list = this.list<IPrTestSample>(host, {
			className: 'volt-pr-suggest-list',
			items: state.samples,
			height: () => SAMPLE_ROW_HEIGHT,
			maxHeight: SAMPLES_VISIBLE_ROWS * SAMPLE_ROW_HEIGHT,
			ariaLabel: localize('voltPrVerify.samplesAria', "Suggested requests for the testing agent"),
			getId: sample => sample.id,
			getAriaLabel: sample => `${sample.title}: ${sample.detail}`,
			draw: (sample, row, rowStore) => {
				row.classList.add('sample');
				append(row, $('span.volt-pr-verify-lane-icon')).appendChild(renderIcon(this.sampleIcon(sample)));
				// One line: the title, then what it asks, muted (as a VS Code list row's label and description).
				const main = append(row, $('.volt-pr-suggest-main'));
				const title = append(main, $('span.volt-pr-suggest-label'));
				title.textContent = sample.title;
				// Only what the row cuts off, and only once the pointer rests on it.
				rowStore.add(bindTruncatedHoverTooltip(title, sample.title));
				const text = append(main, $('span.volt-pr-suggest-desc'));
				text.textContent = sample.detail || sample.request;
				rowStore.add(bindTruncatedHoverTooltip(text, sample.request));
				const actions = append(row, $('span.volt-pr-verify-lane-actions.sample-actions'));
				iconButton(actions, Codicon.edit, localize('voltPrVerify.sampleEdit', "Edit Before Sending"), rowStore, () => {
					this.ask(sample.request, false);
					fold();
				});
				iconButton(actions, Codicon.send, localize('voltPrVerify.sampleRun', "Send to the Agent"), rowStore, () => {
					void this.runSample(input, sample);
					fold();
				});
			},
		}, store);
		// One click (or Enter) sends, as a suggestion does; a double click does not send twice, and the row's buttons do their own thing.
		store.add(list.onDidOpen(e => {
			const event = e.browserEvent;
			const mouse = !!event && isMouseEvent(event);
			if (e.element && (!mouse || (event.type === 'click' && event.detail === 1 && !(event.target as HTMLElement | null)?.closest('button')))) {
				void this.runSample(input, e.element);
				fold();
			}
		}));
	}

	private sampleIcon(sample: IPrTestSample): ThemeIcon {
		return sample.lane === 'chat' ? Codicon.commentDiscussion : laneSpec(sample.lane).icon;
	}

	/**
	 * Runs a suggestion the way its lane runs, so the result lands in the tab: a lane run with the
	 * request as its focus, a proof, the Test Plan, or a plain question to the agent.
	 */
	private async runSample(input: IPrTestsInput, sample: IPrTestSample): Promise<void> {
		const lane = sample.lane;
		const shown = lane !== 'chat' && this.laneIds(input).includes(lane);
		if (lane === 'plan') {
			this.select(input, { lane: 'plan' });
			this.generatePlan(input);
			return;
		}
		if (!shown || !input.folder || !input.files) {
			await this.askWithSkill(sample.request);
			return;
		}
		// The agent stays on screen: its lane's row shows the run, and its report fills the lane.
		if (lane === 'proof') {
			await this.recordProof(input, sample.request);
		} else {
			await this.runLanes(input, [lane], new Map([[lane, [sample.request]]]));
		}
	}

	//#endregion

	//#region Strategy

	private kinds(input: IPrTestsInput): { detected: PrProjectKind[]; active: PrProjectKind[] } {
		const paths = (input.files ?? []).map(file => file.path);
		const root = input.folder ? this.repoRoot(input.folder) : undefined;
		const detected = prProjectKinds(paths, root ? root.names : undefined);
		const override = this.options.kinds[metaOf(input.pr).repo];
		const active = PR_PROJECT_KINDS.filter(kind => override?.on.includes(kind) || (detected.includes(kind) && !override?.off.includes(kind)));
		return { detected, active };
	}

	private toggleKind(input: IPrTestsInput, kind: PrProjectKind): void {
		const repo = metaOf(input.pr).repo;
		const { detected, active } = this.kinds(input);
		const entry = this.options.kinds[repo] ?? { on: [], off: [] };
		const on = new Set(entry.on), off = new Set(entry.off);
		if (active.includes(kind)) {
			on.delete(kind);
			if (detected.includes(kind)) {
				off.add(kind);
			}
		} else {
			off.delete(kind);
			if (!detected.includes(kind)) {
				on.add(kind);
			}
		}
		this.options.kinds[repo] = { on: [...on], off: [...off] };
		this.saveOptions();
		this.drawHead();
		this.refreshLanes();
		this.drawDetail();
	}

	private drawHead(): void {
		const view = this.view;
		if (!view) {
			return;
		}
		const { input, headStore } = view;
		headStore.clear();
		view.kindsHost.replaceChildren();
		view.actionsHost.replaceChildren();
		const { active } = this.kinds(input);
		// The project's kinds as one checkable menu, like a view's filter: they decide the lanes.
		const kinds = append(view.kindsHost, $('button.volt-pr-verify-kinds-button')) as HTMLButtonElement;
		kinds.type = 'button';
		kinds.setAttribute('aria-haspopup', 'menu');
		append(kinds, $('span.volt-pr-verify-head-label')).textContent = localize('voltPrVerify.project', "Project");
		append(kinds, $('span.value')).textContent = active.length ? active.map(kindLabel).join(', ') : localize('voltPrVerify.kindNone', "None");
		kinds.appendChild(renderIcon(Codicon.chevronDown));
		setAgentTooltip(kinds, localize('voltPrVerify.kindsTip', "What kind of project this is decides the lanes. Found from the changed files; change it here."));
		headStore.add(addDisposableListener(kinds, 'click', () => {
			const handle = showVoltMenu<PrProjectKind>(this.contextViewService, {
				anchor: kinds,
				ariaLabel: localize('voltPrVerify.project', "Project"),
				width: 340,
				maxListHeight: 420,
				sections: () => {
					const now = this.kinds(input);
					// A multi-select: a checkbox and an icon on every row; picking one keeps the menu open.
					return [{
						id: 'kinds',
						title: localize('voltPrVerify.kindsTitle', "What this project is (pick any)"),
						items: PR_PROJECT_KINDS.map(kind => ({
							id: kind,
							label: kindLabel(kind),
							detail: now.detected.includes(kind) ? localize('voltPrVerify.kindFound', "found") : kindHint(kind),
							icon: checkIcon2(now.active.includes(kind), kindIcon(kind)),
							keepOpen: true,
							data: kind,
						})),
					}];
				},
				onPick: item => {
					this.toggleKind(input, item.data);
					handle.refresh();
				},
			});
		}));
		const scope = append(view.kindsHost, $('button.volt-pr-verify-kinds-button')) as HTMLButtonElement;
		scope.type = 'button';
		scope.setAttribute('aria-haspopup', 'menu');
		append(scope, $('span.volt-pr-verify-head-label')).textContent = localize('voltPrVerify.scope', "Scope");
		append(scope, $('span.value')).textContent = scopeLabel(this.options.scope);
		scope.appendChild(renderIcon(Codicon.chevronDown));
		setAgentTooltip(scope, scopeHint(this.options.scope));
		headStore.add(addDisposableListener(scope, 'click', () => {
			showVoltMenu<PrScope>(this.contextViewService, {
				anchor: scope,
				ariaLabel: localize('voltPrVerify.scope', "Scope"),
				width: 320,
				sections: [{ id: 'scope', title: localize('voltPrVerify.scopeTitle', "How far every run reaches"), items: PR_SCOPES.map(id => ({ id, label: scopeLabel(id), detail: scopeHint(id), checked: this.options.scope === id, data: id })) }],
				onPick: item => {
					this.options.scope = item.data;
					this.saveOptions();
					this.drawHead();
				},
			});
		}));
		this.checkbox(view.actionsHost, localize('voltPrVerify.autoFix', "Auto-fix"), this.options.autoFix, localize('voltPrVerify.autoFixTip', "Checked: the agent fixes what it finds and checks each fix. Clear: it only reports, and you pick what to fix."), headStore, () => {
			this.options.autoFix = !this.options.autoFix;
			this.saveOptions();
		});

		const agentLanes = this.laneIds(input).filter((lane): lane is Exclude<PrAgentLaneId, 'proof'> => lane !== 'ci' && lane !== 'proof' && lane !== 'plan');
		const button = headStore.add(createVoltButton(view.actionsHost, 'primary', { supportIcons: true }));
		button.label = `$(${Codicon.runAll.id}) ${localize('voltPrVerify.runAll', "Run All")}`;
		button.element.classList.add('volt-pr-verify-button');
		button.enabled = !!input.folder && !!input.files && !agentLanes.some(lane => prReportBusy(this.reportOf(input, lane)));
		setAgentTooltip(button.element, input.folder
			? localize('voltPrVerify.runAllTip', "Run every test lane with the review agent, one after another")
			: this.needClone(input));
		headStore.add(button.onDidClick(() => void this.runLanes(input, agentLanes)));
	}

	/** A VS Code checkbox with its label, the whole label clickable. */
	private checkbox(parent: HTMLElement, label: string, checked: boolean, tooltip: string, store: DisposableStore, toggle: () => void, detected = false): Checkbox {
		const row = append(parent, $('label.volt-pr-verify-check'));
		const box = store.add(new Checkbox(label, checked, defaultCheckboxStyles));
		row.appendChild(box.domNode);
		const text = append(row, $('span'));
		text.textContent = label;
		if (detected) {
			row.classList.add('detected');
		}
		setAgentTooltip(row, tooltip);
		store.add(box.onChange(() => toggle()));
		store.add(addDisposableListener(text, 'click', e => {
			e.preventDefault();
			box.checked = !box.checked;
			toggle();
		}));
		return box;
	}

	/** Sends `text` to the review chat with the picked verification skill after it. */
	private async askWithSkill(text: string): Promise<void> {
		const skill = await this.host.skill().catch(() => undefined);
		this.ask(withVerifySkill(text, skill), true);
	}

	/** A lane's right-click menu, as a VS Code view's: run, open what it wrote, clear it. */
	private laneMenu(input: IPrTestsInput, state: ILaneState): IAction[] {
		const lane = state.lane;
		const action = (id: string, label: string, run: () => unknown, enabled = true): IAction => toAction({ id: `voltPrVerify.lane.${id}`, label, enabled, run: () => void run() });
		if (lane === 'agent') {
			const showSamples = () => {
				samplesDismissed.delete(input.key);
				samplesFolded = false;
				this.ask('', false);
				this.drawSamples();
			};
			return [
				action('suggestions', localize('voltPrVerify.showSuggestions', "Show Suggestions"), showSamples, samplesDismissed.has(input.key) || samplesFolded),
				action('suggestAgain', localize('voltPrVerify.suggestAgain', "Suggest Again"), () => {
					testSamples.delete(input.key);
					showSamples();
					this.generateSamples(input);
				}, !!input.files),
			];
		}
		if (lane === 'ci') {
			const failing = input.pr.checkRuns.filter(check => check.state === 'failure');
			return [
				action('rerun', localize('voltPrVerify.rerunFailed', "Re-run Failed"), () => this.host.rerunFailed(), failing.length > 0),
				action('fix', localize('voltPrVerify.fixFailing', "Fix Failing Checks"), () => this.askWithSkill(buildFixChecksPrompt(metaOf(input.pr), failing)), failing.length > 0),
				...(input.pr.url ? [new Separator(), action('open', localize('voltPrVerify.openChecks', "Open Checks on GitHub"), () => this.openerService.open(URI.parse(`${input.pr.url}/checks`)))] : []),
			];
		}
		if (lane === 'plan') {
			return [action('analyze', testPlans.get(input.key)?.kind === 'ready' ? localize('voltPrVerify.analyzeAgain', "Analyze Again") : localize('voltPrVerify.analyze', "Analyze Coverage"), () => this.generatePlan(input), !!input.files)];
		}
		const busy = prReportBusy(state.report);
		const canRun = !!input.folder && !!input.files && !busy;
		const dir = this.reportDirOf(input);
		const report = dir ? URI.joinPath(dir, prReportFile(lane)) : undefined;
		return [
			...(lane === 'proof'
				? [action('new', localize('voltPrVerify.newProof', "New Proof"), () => {
					this.select(input, { lane, asking: true });
					this.refreshLanes();
					this.drawDetail();
				}, canRun)]
				: [
					action('run', state.report ? localize('voltPrVerify.rerun', "Run Again") : localize('voltPrVerify.run', "Run"), () => this.rerun(input, lane), canRun),
					...(this.replayFile(input, lane) ? [action('runAgent', localize('voltPrVerify.rerunAgent', "Run Again with the Agent"), () => this.runLanes(input, [lane]), canRun)] : []),
					action('runFix', this.options.autoFix ? localize('voltPrVerify.runReportOnly', "Run, Report Only") : localize('voltPrVerify.runAutoFix', "Run and Auto-fix"), async () => {
						const before = this.options.autoFix;
						this.options.autoFix = !before;
						try {
							await this.runLanes(input, [lane]);
						} finally {
							this.options.autoFix = before;
						}
					}, canRun),
				]),
			action('follow', localize('voltPrVerify.follow', "Follow in Chat"), () => this.ask('', false), busy),
			new Separator(),
			action('openReport', localize('voltPrVerify.openReport', "Open the Report File"), () => report && this.openerService.open(report, { fromUserGesture: true }), !!state.report),
			action('copyPath', localize('voltPrVerify.copyReportPath', "Copy the Report Path"), () => report && this.clipboardService.writeText(report.fsPath), !!report),
			action('reveal', localize('voltPrVerify.revealFolder', "Reveal in Finder"), () => dir && this.commandService.executeCommand('revealFileInOS', report ?? dir), !!state.report),
			new Separator(),
			action('clear', localize('voltPrVerify.clear', "Clear Results"), async () => {
				if (report) {
					await this.fileService.del(report).catch(() => undefined);
					reports.delete(report.toString());
					this.drawHead();
					this.refreshLanes();
					this.drawDetail();
				}
			}, !!state.report && !busy),
		];
	}

	private isFolded(input: IPrTestsInput, title: string): boolean {
		return !!this.selected(input).folded?.includes(title);
	}

	private needClone(input: IPrTestsInput): string {
		return localize('voltPrVerify.needClone', "Add a local clone of {0} to Volt to run these here.", metaOf(input.pr).repo);
	}

	private laneIds(input: IPrTestsInput): PrLaneId[] {
		return prLanesFor(this.kinds(input).active);
	}

	//#endregion

	//#region Lane list

	private refreshLanes(): void {
		const view = this.view;
		if (!view) {
			return;
		}
		const dir = this.reportDirOf(view.input);
		const states: ILaneState[] = [{ lane: 'agent' }, ...this.laneIds(view.input).map(lane => {
			const known = lane !== 'ci' && lane !== 'plan' && dir ? reports.get(URI.joinPath(dir, prReportFile(lane)).toString()) : undefined;
			return { lane, report: known?.report, at: known?.mtime };
		})];
		// Opening the tab shows the Test Agent; later paints keep the lane the user picked.
		if (this.agentNext) {
			this.agentNext = false;
			if (this.selected(view.input).lane !== 'agent') {
				this.select(view.input, { lane: 'agent', finding: undefined });
			}
		}
		const chosen = this.selected(view.input).lane;
		const lane = states.find(state => state.lane === chosen)?.lane ?? states[0].lane;
		if (lane !== chosen) {
			this.select(view.input, { lane, finding: undefined });
		}
		view.lanes.splice(0, view.lanes.length, states);
		const index = states.findIndex(state => state.lane === lane);
		if (index >= 0) {
			view.lanes.setSelection([index]);
			view.lanes.setFocus([index]);
		}
	}

	private statusText(state: ILaneState): { text: string; icon: ThemeIcon; tone: string } {
		const view = this.view;
		if (state.lane === 'agent') {
			return this.host.agentRunning()
				? { text: localize('voltPrVerify.agentWorking', "Working"), icon: SPIN, tone: 'running' }
				: { text: localize('voltPrVerify.agentIdle', "Ask it to run, record or call anything"), icon: Codicon.commentDiscussion, tone: 'muted' };
		}
		if (state.lane === 'plan') {
			const plan = view ? testPlans.get(view.input.key) : undefined;
			if (plan?.kind === 'loading') {
				return { text: localize('voltPrVerify.analyzing', "Analyzing coverage…"), icon: ThemeIcon.modify(Codicon.loading, 'spin'), tone: 'running' };
			}
			if (plan?.kind === 'ready') {
				const count = plan.plan.recommendations.length;
				return { text: localize('voltPrVerify.nRecs', "{0} recommended checks · {1} risk", count, plan.plan.risk), icon: plan.plan.risk === 'high' ? Codicon.warning : Codicon.checklist, tone: plan.plan.risk === 'high' ? 'warn' : 'plain' };
			}
			return { text: plan?.kind === 'error' ? plan.message : localize('voltPrVerify.planNotRun', "Not analyzed"), icon: plan?.kind === 'error' ? Codicon.error : Codicon.circleLarge, tone: plan?.kind === 'error' ? 'fail' : 'muted' };
		}
		if (state.lane === 'ci') {
			const checks = view?.input.pr.checkRuns ?? [];
			if (!checks.length) {
				return { text: localize('voltPrVerify.ciNone', "No checks ran"), icon: Codicon.circleLarge, tone: 'muted' };
			}
			const stats = prCheckStats(checks);
			const parts = [
				stats.failing ? localize('voltPrVerify.nFailing', "{0} failing", stats.failing) : undefined,
				stats.running ? localize('voltPrVerify.nRunning', "{0} running", stats.running) : undefined,
				stats.passed ? localize('voltPrVerify.nPassed', "{0} passed", stats.passed) : undefined,
			].filter(Boolean).join(' · ');
			return stats.failing
				? { text: parts, icon: Codicon.error, tone: 'fail' }
				: stats.running ? { text: parts, icon: ThemeIcon.modify(Codicon.loading, 'spin'), tone: 'running' } : { text: parts, icon: Codicon.passFilled, tone: 'pass' };
		}
		const report = state.report;
		if (!report) {
			if (state.lane === 'unit' && view?.input.files) {
				const tests = view.input.files.filter(file => prFileGroup(file.path) === 'tests').length;
				return { text: tests ? localize('voltPrVerify.nTests', "Not run · {0} changed tests", tests) : localize('voltPrVerify.noTestsChanged', "Not run · no tests changed"), icon: Codicon.circleLarge, tone: tests ? 'muted' : 'warn' };
			}
			if (state.lane === 'proof') {
				return { text: localize('voltPrVerify.noProof', "No proof recorded"), icon: Codicon.circleLarge, tone: 'muted' };
			}
			return { text: localize('voltPrVerify.notRun', "Not run"), icon: Codicon.circleLarge, tone: 'muted' };
		}
		if (report.stage === 'failed') {
			return { text: report.error ?? localize('voltPrVerify.runFailed', "The run failed"), icon: Codicon.error, tone: 'fail' };
		}
		if (prReportBusy(report)) {
			return { text: busyLabel(report), icon: ThemeIcon.modify(Codicon.loading, 'spin'), tone: 'running' };
		}
		if (report.kind === 'proof') {
			const review = view ? this.reviewOf(view.input, report) : undefined;
			const flagged = report.items.filter(item => review?.items[item.id]?.state === 'flagged').length;
			const approved = report.items.filter(item => review?.items[item.id]?.state === 'approved').length;
			const videos = report.items.filter(item => item.kind === 'video').length;
			const text = [
				videos ? (videos === 1 ? localize('voltPrVerify.oneVideo', "1 video") : localize('voltPrVerify.nVideos', "{0} videos", videos)) : undefined,
				report.items.length - videos ? localize('voltPrVerify.nShots', "{0} screenshots", report.items.length - videos) : undefined,
				flagged ? localize('voltPrVerify.nFlagged', "{0} flagged", flagged) : approved === report.items.length && approved ? localize('voltPrVerify.allApproved', "approved") : undefined,
			].filter(Boolean).join(' · ') || localize('voltPrVerify.proofEmpty', "Nothing recorded");
			return flagged ? { text, icon: Codicon.warning, tone: 'warn' } : approved === report.items.length && approved ? { text, icon: Codicon.passFilled, tone: 'pass' } : { text, icon: Codicon.deviceCameraVideo, tone: 'plain' };
		}
		if (report.kind === 'visual') {
			const open = report.findings.filter(finding => finding.status === 'open' || finding.status === 'fixing').length;
			const fixed = report.findings.filter(finding => finding.status === 'fixed').length;
			if (!report.findings.length) {
				return { text: localize('voltPrVerify.noIssues', "No issues at any size"), icon: Codicon.passFilled, tone: 'pass' };
			}
			const text = [
				report.findings.length === 1 ? localize('voltPrVerify.oneFix', "1 fix") : localize('voltPrVerify.nFixes', "{0} fixes", report.findings.length),
				fixed ? localize('voltPrVerify.nFixed', "{0} fixed", fixed) : undefined,
			].filter(Boolean).join(' · ');
			return open ? { text, icon: Codicon.warning, tone: 'warn' } : { text, icon: Codicon.passFilled, tone: 'pass' };
		}
		const { passed, failed, skipped } = report.counts;
		const open = report.cases.filter(item => item.status === 'fail' && !item.fixed).length;
		const text = [
			passed ? localize('voltPrVerify.nPassed', "{0} passed", passed) : undefined,
			failed ? localize('voltPrVerify.nFailed', "{0} failed", failed) : undefined,
			skipped ? localize('voltPrVerify.nSkipped', "{0} skipped", skipped) : undefined,
		].filter(Boolean).join(' · ') || localize('voltPrVerify.noCases', "No cases");
		return open ? { text, icon: Codicon.error, tone: 'fail' } : { text, icon: Codicon.passFilled, tone: 'pass' };
	}

	/** The Test Agent row: the review chat, working (for how long) or waiting for a request. */
	private drawAgentRow(state: ILaneState, row: HTMLElement, store: DisposableStore): void {
		const status = this.statusText(state);
		row.classList.add('lane', 'lane-agent', `tone-${status.tone}`);
		// The Deep Dive header's icon: it is the same chat.
		append(row, $('span.volt-pr-verify-lane-icon')).appendChild(renderIcon(Codicon.telescope));
		const main = append(row, $('.volt-pr-verify-lane-main'));
		append(main, $('.volt-pr-verify-lane-title')).textContent = localize('voltPrVerify.agentTitle', "Test Agent");
		const line = append(main, $(`.volt-pr-verify-lane-status.${status.tone}`));
		line.appendChild(statusIcon(status.icon));
		const text = append(line, $('span.text'));
		text.textContent = status.text;
		store.add(bindTruncatedHoverTooltip(text, status.text));
		const since = agentSince;
		if (status.tone === 'running' && since !== undefined) {
			const elapsed = append(line, $('span.volt-pr-verify-when'));
			const tick = () => elapsed.textContent = clock((Date.now() - since) / 1000);
			tick();
			const win = getWindow(row);
			const handle = win.setInterval(tick, 1000);
			store.add(toDisposable(() => win.clearInterval(handle)));
		}
	}

	private drawLane(state: ILaneState, row: HTMLElement, store: DisposableStore): void {
		if (state.lane === 'agent') {
			this.drawAgentRow(state, row, store);
			return;
		}
		const spec = laneSpec(state.lane);
		const status = this.statusText(state);
		row.classList.add('lane', `lane-${state.lane}`);
		append(row, $('span.volt-pr-verify-lane-icon')).appendChild(renderIcon(spec.icon));
		row.classList.add(`tone-${status.tone}`);
		const main = append(row, $('.volt-pr-verify-lane-main'));
		append(main, $('.volt-pr-verify-lane-title')).textContent = spec.title;
		const line = append(main, $(`.volt-pr-verify-lane-status.${status.tone}`));
		line.appendChild(statusIcon(status.icon));
		const text = append(line, $('span.text'));
		text.textContent = status.text;
		store.add(bindTruncatedHoverTooltip(text, status.text));
		if (state.at && state.report && !prReportBusy(state.report)) {
			const when = append(line, $('span.volt-pr-verify-when'));
			when.textContent = fromNow(state.at, false);
			when.title = new Date(state.at).toLocaleString();
		}
		const view = this.view;
		if (state.lane !== 'ci' && state.lane !== 'proof' && state.lane !== 'plan' && view) {
			const lane = state.lane;
			const actions = append(row, $('span.volt-pr-verify-lane-actions'));
			const replay = !!this.replayFile(view.input, lane);
			iconButton(actions, state.report ? Codicon.debugRestart : Codicon.play, replay ? localize('voltPrVerify.rerunClient', "Run Again in Volt Client") : state.report ? localize('voltPrVerify.rerun', "Run Again") : localize('voltPrVerify.run', "Run"), store, () => void this.rerun(view.input, lane), !!view.input.folder && !prReportBusy(state.report));
		}
	}

	//#endregion

	//#region Detail

	private drawDetail(): void {
		const view = this.view;
		if (!view) {
			return;
		}
		const scroll = view.detail.scrollTop;
		view.detailStore.clear();
		view.detail.replaceChildren();
		const lane = this.selected(view.input).lane;
		if (!lane) {
			return;
		}
		if (lane === 'agent') {
			this.showAgent(view);
			return;
		}
		this.hideAgent(view);
		const spec = laneSpec(lane);
		const report = lane === 'ci' || lane === 'plan' ? undefined : this.reportOf(view.input, lane);
		const store = view.detailStore;
		const input = view.input;

		const head = append(view.detail, $('.volt-pr-verify-detail-head'));
		const titles = append(head, $('.volt-pr-verify-detail-titles'));
		const titleLine = append(titles, $('.volt-pr-verify-detail-title'));
		titleLine.appendChild(renderIcon(spec.icon));
		append(titleLine, $('span')).textContent = spec.title;
		pill(titleLine, spec.badge);
		append(titles, $('.volt-pr-verify-detail-desc')).textContent = spec.description;
		const actions = append(head, $('.volt-pr-verify-detail-actions'));
		if (prReportBusy(report)) {
			view.progress.infinite().show(0);
		} else {
			view.progress.stop().hide();
		}

		switch (lane) {
			case 'ci': this.drawCi(view.detail, actions, input, store); break;
			case 'plan': this.drawPlan(view.detail, actions, input, store); break;
			case 'visual': this.drawVisual(view.detail, actions, input, report?.kind === 'visual' ? report : undefined, store); break;
			case 'proof': this.drawProof(view.detail, actions, input, report?.kind === 'proof' ? report : undefined, store); break;
			default: this.drawAgentLane(view.detail, actions, input, lane, report?.kind === 'lane' ? report : undefined, store); break;
		}
		view.detail.scrollTop = scroll;
	}

	private actionButton(parent: HTMLElement, kind: 'primary' | 'secondary', icon: ThemeIcon, label: string, store: DisposableStore, run: () => void, enabled = true, tooltip?: string): void {
		const button = store.add(createVoltButton(parent, kind, { supportIcons: true }));
		button.label = `$(${icon.id}) ${label}`;
		button.enabled = enabled;
		button.element.classList.add('volt-pr-verify-button');
		if (tooltip) {
			setAgentTooltip(button.element, tooltip);
		}
		store.add(button.onDidClick(run));
	}

	private runButtons(actions: HTMLElement, input: IPrTestsInput, lane: Exclude<PrAgentLaneId, 'proof'>, report: PrReport | undefined, store: DisposableStore): void {
		const busy = prReportBusy(report);
		if (report) {
			iconButton(actions, Codicon.goToFile, localize('voltPrVerify.openReport', "Open the Report File"), store, () => void this.openReport(input, lane));
		}
		if (busy) {
			this.actionButton(actions, 'secondary', Codicon.commentDiscussion, localize('voltPrVerify.follow', "Follow in Chat"), store, () => this.ask('', false));
		}
		const replay = !!this.replayFile(input, lane);
		const tip = !input.folder ? this.needClone(input) : replay ? localize('voltPrVerify.rerunClientTip', "Sends the requests the agent wrote again in Volt Client, without the agent. Right-click the lane to run it with the agent again.") : undefined;
		this.actionButton(actions, report ? 'secondary' : 'primary', report ? Codicon.debugRestart : Codicon.play, report ? localize('voltPrVerify.rerun', "Run Again") : localize('voltPrVerify.run', "Run"), store, () => void this.rerun(input, lane), !!input.folder && (replay || !!input.files) && !busy, tip);
	}

	/** The stages as a breadcrumb: done, the one running, what is left. */
	private pipeline(parent: HTMLElement, stages: readonly string[], report: PrReport | undefined, skipFix: boolean): void {
		const strip = append(parent, $('.volt-pr-verify-pipeline'));
		strip.setAttribute('role', 'list');
		strip.classList.toggle('failed', report?.stage === 'failed');
		const shown = stages.filter(stage => stage !== 'done');
		const current = !report ? -1 : report.stage === 'done' ? shown.length : report.stage === 'failed' ? -1 : shown.indexOf(report.stage);
		shown.forEach((stage, index) => {
			if (index) {
				append(strip, $('span.volt-pr-verify-crumb-sep')).appendChild(renderIcon(Codicon.chevronRight));
			}
			let state = current < 0 ? 'pending' : index < current ? 'done' : index === current ? 'active' : 'pending';
			if (stage === 'fix' && skipFix && state === 'done') {
				state = 'skipped';
			}
			const crumb = append(strip, $(`span.volt-pr-verify-crumb.${state}`));
			crumb.setAttribute('role', 'listitem');
			crumb.appendChild(statusIcon(state === 'done' ? Codicon.passFilled : state === 'active' ? SPIN : state === 'skipped' ? Codicon.circleSlash : Codicon.circleLarge));
			append(crumb, $('span')).textContent = stageLabel(stage);
		});
	}

	private noteLine(parent: HTMLElement, report: PrReport | undefined): void {
		if (!report) {
			return;
		}
		if (report.stage === 'failed') {
			const line = append(parent, $('.volt-pr-verify-note.fail'));
			line.appendChild(renderIcon(Codicon.error));
			append(line, $('span')).textContent = report.error ?? localize('voltPrVerify.runFailed', "The run failed");
		} else if (prReportBusy(report)) {
			const line = append(parent, $('.volt-pr-verify-note'));
			line.appendChild(statusIcon(SPIN));
			append(line, $('span')).textContent = busyLabel(report);
		}
	}

	/** A pane header as VS Code's views draw it: twistie, title, count badge, actions; the row folds it. */
	private section(parent: HTMLElement, title: string, count?: number): { readonly body: HTMLElement; readonly aside: HTMLElement } {
		const view = this.view;
		const store = view?.detailStore;
		const key = title;
		const folded = !!view && !!this.selected(view.input).folded?.includes(key);
		const section = append(parent, $('section.volt-pr-verify-section'));
		section.classList.toggle('folded', folded);
		const head = append(section, $('.volt-pr-verify-section-head'));
		head.tabIndex = 0;
		head.setAttribute('role', 'button');
		head.setAttribute('aria-expanded', String(!folded));
		head.appendChild(renderIcon(folded ? Codicon.chevronRight : Codicon.chevronDown));
		append(head, $('span.volt-pr-verify-section-title')).textContent = title;
		if (count !== undefined && store) {
			store.add(new CountBadge(append(head, $('span.volt-pr-verify-badge')), { count }, defaultCountBadgeStyles));
		}
		append(head, $('span.volt-pr-spacer'));
		const aside = append(head, $('.volt-pr-verify-section-aside'));
		const body = append(section, $('.volt-pr-verify-section-body'));
		if (view && store) {
			const flip = () => {
				const now = new Set(this.selected(view.input).folded ?? []);
				if (now.has(key)) {
					now.delete(key);
				} else {
					now.add(key);
				}
				this.select(view.input, { folded: [...now] });
				this.drawDetail();
			};
			store.add(addDisposableListener(head, 'click', e => {
				if (!(e.target as HTMLElement).closest('button, a, input, textarea, .monaco-button')) {
					flip();
				}
			}));
			store.add(addDisposableListener(head, 'keydown', e => {
				if (e.target === head && (e.key === 'Enter' || e.key === ' ')) {
					e.preventDefault();
					flip();
				}
			}));
		}
		return { body, aside };
	}

	private list<T>(parent: HTMLElement, spec: IListSpec<T>, store: DisposableStore): WorkbenchList<T> {
		const host = append(parent, $(`.volt-pr-verify-list.${spec.className}`));
		const full = spec.items.reduce((sum, item) => sum + spec.height(item), 0);
		const height = spec.maxHeight ? Math.min(full, spec.maxHeight) : full;
		host.style.height = `${height}px`;
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<T>, spec.className, host, new RowDelegate<T>(spec.height, spec.className), [new RowRenderer<T>(spec.className, spec.draw)], {
			identityProvider: { getId: spec.getId },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: { getWidgetAriaLabel: () => spec.ariaLabel, getAriaLabel: spec.getAriaLabel },
		}));
		list.layout(height);
		list.splice(0, 0, [...spec.items]);
		if (spec.onOpen) {
			// A click selects (the stage, the compare view follow it); a double click or Enter opens.
			const open = spec.onOpen;
			store.add(list.onDidOpen(e => {
				const event = e.browserEvent;
				if (e.element && !(event && isMouseEvent(event) && event.type !== 'dblclick' && event.detail < 2)) {
					open(e.element);
				}
			}));
		}
		return list;
	}

	private steps(parent: HTMLElement, spec: ILaneSpec): void {
		if (!spec.steps.length) {
			return;
		}
		const list = append(parent, $('ol.volt-pr-verify-steps'));
		spec.steps.forEach((step, index) => {
			const item = append(list, $('li'));
			append(item, $('span.volt-pr-verify-step-n')).textContent = String(index + 1).padStart(2, '0');
			append(item, $('span')).textContent = step;
		});
	}

	//#endregion

	//#region Visual QA

	private drawVisual(parent: HTMLElement, actions: HTMLElement, input: IPrTestsInput, report: IPrVisualReport | undefined, store: DisposableStore): void {
		const open = report?.findings.filter(finding => finding.status === 'open') ?? [];
		if (report && open.length && !prReportBusy(report)) {
			this.actionButton(actions, 'primary', Codicon.wrench, localize('voltPrVerify.fixAll', "Fix All ({0})", open.length), store, () => this.fixVisual(input, report, []));
		}
		this.runButtons(actions, input, 'visual', report, store);

		this.pipeline(parent, PR_VISUAL_STAGES, report, !this.options.autoFix && !report?.findings.some(finding => finding.status === 'fixed'));
		this.noteLine(parent, report);

		// The screens: each size with its critic's verdict and its findings boxed.
		const chosen = this.selected(input);
		const fixedAny = !!report?.findings.some(finding => finding.status === 'fixed');
		const which = fixedAny && chosen.shots === 'after' ? 'after' : 'before';
		const screens = this.section(parent, localize('voltPrVerify.screens', "Screens"));
		if (fixedAny) {
			this.segmented(screens.aside, [['before', localize('voltPrVerify.before', "Before")], ['after', localize('voltPrVerify.after', "After")]], which, store, kind => {
				this.select(input, { shots: kind });
				this.drawDetail();
			});
		}
		if (report?.url) {
			const session = this.host.reviewSession();
			const again = iconButton(screens.aside, Codicon.refresh, session
				? localize('voltPrVerify.recapture', "Capture the Screens Again")
				: localize('voltPrVerify.recaptureNeedsChat', "Open the review chat (Deep Dive) to capture the screens again"), store, () => void this.captureVisual(input, report, which, which === 'after' ? report.findings.filter(finding => finding.status === 'fixed').map(finding => finding.id) : undefined), !!session);
			again.classList.toggle('busy', this.capturing.has(`${report.run}:${which}`));
		}
		const strip = append(screens.body, $('.volt-pr-verify-screens'));
		for (const viewport of PR_VIEWPORTS) {
			const card = append(strip, $(`.volt-pr-verify-screen.${viewport.id}`));
			const label = append(card, $('.volt-pr-verify-screen-label'));
			append(label, $('span.name')).textContent = viewportLabel(viewport.id);
			append(label, $('span.size')).textContent = `${viewport.width}×${viewport.height}`;
			const critic = report?.critics.find(item => item.viewport === viewport.id);
			const issues = report?.findings.filter(finding => finding.viewports.includes(viewport.id)) ?? [];
			if (critic?.status === 'running') {
				const busy = append(label, $('span.critic.running'));
				busy.appendChild(statusIcon(SPIN));
				append(busy, $('span')).textContent = localize('voltPrVerify.criticWatching', "Critic watching");
			} else if (critic?.status === 'done' || (report && ['merge', 'fix', 'done'].includes(report.stage))) {
				const count = Math.max(critic?.issues ?? 0, issues.length);
				append(label, $(`span.critic.${count ? 'warn' : 'pass'}`)).textContent = count
					? (count === 1 ? localize('voltPrVerify.oneIssue', "1 issue") : localize('voltPrVerify.nIssues', "{0} issues", count))
					: localize('voltPrVerify.clean', "Clean");
			}
			if (!label.querySelector('.critic')) {
				append(label, $('span.critic'));
			}
			const frame = append(card, $('.volt-pr-verify-frame'));
			frame.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
			const file = report ? this.shotUri(input, report.run, which, viewport.id) : undefined;
			if (file) {
				const boxed = which === 'before' ? issues.filter(finding => finding.box && finding.viewports[0] === viewport.id) : [];
				this.showImage(frame, file, viewport.width, boxed, store, id => {
					this.select(input, { finding: id });
					this.drawDetail();
				}, this.screenWaiting(report));
				store.add(addDisposableListener(frame, 'dblclick', () => this.lightbox(file, `${viewportLabel(viewport.id)} ${viewport.width}×${viewport.height}`)));
			} else {
				this.placeholder(frame, this.screenWaiting(report));
			}
		}

		if (!report) {
			const what = this.section(parent, localize('voltPrVerify.whatRuns', "What a Run Does"));
			this.steps(what.body, laneSpec('visual'));
			return;
		}

		// The merged fixes, numbered as the critics' reports merged them.
		const findings = report.findings;
		const fixes = this.section(parent, localize('voltPrVerify.fixes', "Fixes"), findings.length);
		if (!findings.length) {
			append(fixes.body, $('.volt-pr-verify-empty')).textContent = prReportBusy(report)
				? localize('voltPrVerify.fixesPending', "The critics' reports merge into fixes here.")
				: localize('voltPrVerify.fixesNone', "No problems at any size.");
			return;
		}
		const selectedId = chosen.finding !== undefined && findings.some(finding => finding.id === chosen.finding) ? chosen.finding : findings[0].id;
		const list = this.list<IPrVisualFinding>(fixes.body, {
			className: 'volt-pr-verify-fix-list',
			items: findings,
			height: () => 48,
			ariaLabel: localize('voltPrVerify.fixesAria', "Fixes"),
			getId: finding => String(finding.id),
			getAriaLabel: finding => `Fix ${finding.id}: ${finding.title}, ${finding.status}`,
			onOpen: finding => finding.file && this.host.reveal(finding.file, finding.line),
			draw: (finding, row, rowStore) => this.drawFinding(input, report, finding, row, rowStore),
		}, store);
		const index = findings.findIndex(finding => finding.id === selectedId);
		list.setSelection([index]);
		list.setFocus([index]);
		const compare = append(fixes.body, $('.volt-pr-verify-compare'));
		const compareStore = store.add(new DisposableStore());
		const drawCompare = (finding: IPrVisualFinding) => {
			compareStore.clear();
			compare.replaceChildren();
			this.drawCompare(compare, input, report, finding, compareStore);
		};
		drawCompare(findings[index]);
		store.add(list.onDidChangeSelection(e => {
			const finding = e.elements[0];
			if (finding) {
				this.select(input, { finding: finding.id });
				drawCompare(finding);
			}
		}));
	}

	/** Text tabs as VS Code's panel draws them: the open one underlined. */
	private segmented<T extends string>(parent: HTMLElement, options: readonly (readonly [T, string])[], value: T, store: DisposableStore, pick: (value: T) => void): void {
		const tabs = append(parent, $('.volt-pr-verify-tabs'));
		tabs.setAttribute('role', 'tablist');
		for (const [id, label] of options) {
			const tab = append(tabs, $('button.volt-pr-verify-tab')) as HTMLButtonElement;
			tab.type = 'button';
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-selected', String(value === id));
			tab.classList.toggle('on', value === id);
			tab.textContent = label;
			store.add(addDisposableListener(tab, 'mousedown', e => e.preventDefault()));
			quiet(tab, store, () => pick(id));
		}
	}

	private screenWaiting(report: PrReport | undefined): string {
		if (!report) {
			return localize('voltPrVerify.screenNotRun', "Captured on the first run");
		}
		if (report.stage === 'setup') {
			return localize('voltPrVerify.screenSetup', "Waiting for the app");
		}
		if (!this.host.reviewSession()) {
			return localize('voltPrVerify.screenNeedsChat', "Open the review chat to capture");
		}
		return prReportBusy(report) ? localize('voltPrVerify.screenRecording', "Capturing") : localize('voltPrVerify.screenNone', "Not captured");
	}

	private drawFinding(input: IPrTestsInput, report: IPrVisualReport, finding: IPrVisualFinding, row: HTMLElement, store: DisposableStore): void {
		row.classList.add('finding', `status-${finding.status}`);
		append(row, $(`span.volt-pr-verify-sev.${finding.severity}`)).title = finding.severity;
		append(row, $('span.volt-pr-verify-fix-n')).textContent = localize('voltPrVerify.fixN', "Fix {0}", finding.id);
		const main = append(row, $('.volt-pr-verify-main'));
		const line = append(main, $('.volt-pr-verify-line'));
		append(line, $('span.volt-pr-verify-name')).textContent = finding.title;
		pill(line, finding.viewports.map(viewportLabel).join(', '));
		const sub = append(main, $('.volt-pr-verify-sub'));
		sub.textContent = finding.status === 'fixed' && finding.fix ? finding.fix : finding.detail;
		sub.title = sub.textContent;
		const actions = append(row, $('span.volt-pr-verify-row-actions'));
		if (finding.file) {
			const file = finding.file;
			iconButton(actions, Codicon.goToFile, localize('voltPrVerify.showCode', "Show the Code"), store, () => this.host.reveal(file, finding.line));
		}
		iconButton(actions, Codicon.commentDiscussion, localize('voltPrVerify.askFinding', "Ask About This"), store, () => this.ask(`About Fix ${finding.id} ("${finding.title}") from the visual QA of pull request #${input.pr.number}: `, false));
		const state = append(row, $(`span.volt-pr-verify-state.${finding.status}`));
		switch (finding.status) {
			case 'fixed': state.appendChild(renderIcon(Codicon.check)); append(state, $('span')).textContent = localize('voltPrVerify.fixed', "Fixed"); break;
			case 'fixing': state.appendChild(statusIcon(SPIN)); append(state, $('span')).textContent = localize('voltPrVerify.fixing', "Fixing"); break;
			case 'wontfix': append(state, $('span')).textContent = localize('voltPrVerify.wontfix', "Won't fix"); break;
			default: {
				append(state, $('span')).textContent = localize('voltPrVerify.open', "Open");
				iconButton(actions, Codicon.wrench, localize('voltPrVerify.fixThis', "Fix This"), store, () => this.fixVisual(input, report, [finding.id]), !prReportBusy(report));
			}
		}
	}

	/** One fix, before and after, at its first size: the problem boxed on the before screen. */
	private drawCompare(parent: HTMLElement, input: IPrTestsInput, report: IPrVisualReport, finding: IPrVisualFinding, store: DisposableStore): void {
		const viewport = PR_VIEWPORTS.find(item => item.id === finding.viewports[0]) ?? PR_VIEWPORTS[2];
		const head = append(parent, $('.volt-pr-verify-compare-head'));
		append(head, $('span.volt-pr-verify-compare-title')).textContent = localize('voltPrVerify.compareTitle', "Fix {0} · {1}", finding.id, finding.title);
		append(head, $('span.volt-pr-verify-muted')).textContent = `${viewportLabel(viewport.id)} ${viewport.width}×${viewport.height}`;
		if (finding.detail) {
			append(parent, $('.volt-pr-verify-compare-detail')).textContent = finding.detail;
		}
		const pair = append(parent, $(`.volt-pr-verify-pair.${viewport.id}`));
		for (const kind of ['before', 'after'] as const) {
			const side = append(pair, $(`.volt-pr-verify-side.${kind}`));
			append(side, $('.volt-pr-verify-side-label')).textContent = kind === 'before' ? localize('voltPrVerify.before', "Before") : localize('voltPrVerify.after', "After");
			const frame = append(side, $('.volt-pr-verify-frame'));
			frame.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
			if (kind === 'after' && finding.status !== 'fixed') {
				this.placeholder(frame, finding.status === 'fixing' ? localize('voltPrVerify.afterFixing', "The agent is fixing it") : localize('voltPrVerify.afterPending', "Fix it to see the after"), finding.status === 'fixing' ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.wrench);
				continue;
			}
			const file = this.shotUri(input, report.run, kind, viewport.id);
			if (file) {
				this.showImage(frame, file, viewport.width, kind === 'before' && finding.box ? [finding] : [], store, undefined, this.screenWaiting(report), kind === 'after' ? finding.fix : undefined);
				store.add(addDisposableListener(frame, 'dblclick', () => this.lightbox(file, `${kind === 'before' ? 'Before' : 'After'} · Fix ${finding.id}`)));
			}
		}
	}

	private placeholder(frame: HTMLElement, text: string, icon: ThemeIcon = Codicon.deviceCameraVideo): void {
		const empty = append(frame, $('.volt-pr-verify-frame-empty'));
		empty.appendChild(renderIcon(icon));
		append(empty, $('span')).textContent = text;
	}

	/** A screenshot with findings boxed over it, the boxes scaled from CSS pixels of a `width`-wide viewport. */
	private showImage(frame: HTMLElement, file: URI, width: number, boxes: readonly IPrVisualFinding[], store: DisposableStore, onBox: ((id: number) => void) | undefined, missing: string, fixNote?: string): void {
		frame.classList.add('loading');
		const img = append(frame, $('img.volt-pr-verify-shot')) as HTMLImageElement;
		img.alt = '';
		img.draggable = false;
		for (const finding of boxes) {
			const box = finding.box as IPrBox;
			const mark = append(frame, $(`.volt-pr-verify-box.${finding.severity}`));
			mark.style.left = `${(box.x / width) * 100}%`;
			mark.style.top = `${(box.y / width) * 100}cqw`;
			mark.style.width = `${(box.w / width) * 100}%`;
			mark.style.height = `${(box.h / width) * 100}cqw`;
			append(mark, $('span.volt-pr-verify-box-tag')).textContent = boxes.length > 1 ? String(finding.id) : finding.title;
			mark.title = `Fix ${finding.id}: ${finding.title}`;
			if (onBox) {
				mark.classList.add('clickable');
				store.add(addDisposableListener(mark, 'click', () => onBox(finding.id)));
			}
		}
		if (fixNote) {
			const tag = append(frame, $('span.volt-pr-verify-fixed-tag'));
			tag.appendChild(renderIcon(Codicon.check));
			append(tag, $('span')).textContent = fixNote;
		}
		void this.mediaUrl(file).then(url => {
			if (store.isDisposed) {
				return;
			}
			frame.classList.remove('loading');
			if (url) {
				img.src = url;
			} else {
				img.remove();
				frame.querySelectorAll('.volt-pr-verify-box').forEach(box => box.remove());
				this.placeholder(frame, missing);
			}
		});
	}

	/** The image at full size over the tab; Escape or a click closes it. */
	private lightbox(file: URI, title: string): void {
		const view = this.view;
		if (!view) {
			return;
		}
		const store = view.detailStore.add(new DisposableStore());
		const overlay = append(view.detail.parentElement ?? view.detail, $('.volt-pr-verify-lightbox'));
		overlay.tabIndex = -1;
		const bar = append(overlay, $('.volt-pr-verify-lightbox-bar'));
		append(bar, $('span')).textContent = title;
		append(bar, $('span.volt-pr-spacer'));
		iconButton(bar, Codicon.folderOpened, localize('voltPrVerify.reveal', "Reveal in Finder"), store, () => void this.commandService.executeCommand('revealFileInOS', file));
		iconButton(bar, Codicon.close, localize('voltPrVerify.close', "Close"), store, () => store.dispose());
		const img = append(overlay, $('img')) as HTMLImageElement;
		img.alt = title;
		void this.mediaUrl(file).then(url => url && (img.src = url));
		store.add(toDisposable(() => overlay.remove()));
		store.add(addDisposableListener(overlay, 'click', e => e.target === overlay && store.dispose()));
		store.add(addDisposableListener(overlay, 'keydown', e => e.key === 'Escape' && store.dispose()));
		overlay.focus();
	}

	private fixVisual(input: IPrTestsInput, report: IPrVisualReport, ids: readonly number[]): void {
		const dir = this.reportDirOf(input);
		if (dir) {
			void this.askWithSkill(buildVisualFixPrompt(metaOf(input.pr), URI.joinPath(dir, prReportFile('visual')).fsPath, report, ids));
		}
	}

	//#endregion

	//#region Proofs

	private drawProof(parent: HTMLElement, actions: HTMLElement, input: IPrTestsInput, report: IPrProofReport | undefined, store: DisposableStore): void {
		const chosen = this.selected(input);
		const busy = prReportBusy(report);
		if (report) {
			iconButton(actions, Codicon.copy, localize('voltPrVerify.copyMarkdown', "Copy as Markdown for the Pull Request"), store, () => void this.clipboardService.writeText(this.proofMarkdown(input, report)));
			iconButton(actions, Codicon.folderOpened, localize('voltPrVerify.revealProofs', "Reveal the Proofs Folder"), store, () => {
				const dir = this.reportDirOf(input);
				if (dir) {
					void this.commandService.executeCommand('revealFileInOS', URI.joinPath(dir, 'proofs'));
				}
			});
			if (busy) {
				this.actionButton(actions, 'secondary', Codicon.commentDiscussion, localize('voltPrVerify.follow', "Follow in Chat"), store, () => this.ask('', false));
			} else {
				this.actionButton(actions, 'secondary', Codicon.add, localize('voltPrVerify.newProof', "New Proof"), store, () => {
					this.select(input, { asking: !chosen.asking });
					this.drawDetail();
				});
			}
		}
		if (!report || chosen.asking) {
			this.drawProofRequest(parent, input, store);
		}
		if (!report) {
			return;
		}

		this.pipeline(parent, PR_PROOF_STAGES, report, false);
		this.noteLine(parent, report);
		if (report.summary || report.request) {
			const intro = append(parent, $('.volt-pr-verify-proof-intro'));
			if (report.summary) {
				append(intro, $('.summary')).textContent = report.summary;
			}
			if (report.request) {
				append(intro, $('.request')).textContent = localize('voltPrVerify.asked', "Asked for: {0}", report.request);
			}
		}

		const items = report.items;
		if (!items.length) {
			append(parent, $('.volt-pr-verify-empty')).textContent = busy
				? localize('voltPrVerify.proofArriving', "Recordings show here as soon as each one exists.")
				: localize('voltPrVerify.proofNone', "The run recorded nothing.");
			return;
		}
		const review = this.reviewOf(input, report);
		const current = items.find(item => item.id === chosen.proof) ?? items[0];

		// The stage: the chosen recording large, its pair beside it, its chapters under it.
		const stage = append(parent, $('.volt-pr-verify-proof-stage'));
		const stageStore = store.add(new DisposableStore());
		const listHost = append(parent, $('.volt-pr-verify-proof-items'));
		const drawStage = (item: IPrProofItem) => {
			stageStore.clear();
			stage.replaceChildren();
			this.drawProofStage(stage, input, report, item, stageStore);
		};
		drawStage(current);

		const flagged = items.filter(item => review.items[item.id]?.state === 'flagged' && !review.items[item.id]?.sent);
		const section = this.section(listHost, localize('voltPrVerify.recordings', "Recordings"), items.length);
		if (flagged.length && !busy) {
			iconButton(section.aside, Codicon.send, localize('voltPrVerify.sendFlags', "Send {0} Flags to the Agent", flagged.length), store, () => this.sendFlags(input, report)).classList.add('attention');
		}
		if (items.some(item => !review.items[item.id])) {
			iconButton(section.aside, Codicon.checkAll, localize('voltPrVerify.approveAll', "Approve All"), store, () => void this.setReview(input, report, items.filter(item => !review.items[item.id]).map(item => item.id), 'approved'));
		}
		const list = this.list<IPrProofItem>(section.body, {
			className: 'volt-pr-verify-proof-list',
			items,
			height: () => 56,
			maxHeight: 56 * 8,
			ariaLabel: localize('voltPrVerify.recordings', "Recordings"),
			getId: item => item.id,
			getAriaLabel: item => `${item.kind} ${item.title}`,
			onOpen: item => void this.openProofItem(input, report, item),
			draw: (item, row, rowStore) => this.drawProofRow(input, report, review, item, row, rowStore),
		}, store);
		const index = items.indexOf(current);
		list.setSelection([index]);
		list.setFocus([index]);
		store.add(list.onDidChangeSelection(e => {
			const item = e.elements[0];
			if (item && item.id !== this.selected(input).proof) {
				this.select(input, { proof: item.id });
				drawStage(item);
			}
		}));
	}

	private drawProofRequest(parent: HTMLElement, input: IPrTestsInput, store: DisposableStore): void {
		const chosen = this.selected(input);
		const presets = new Set<PrProofPreset>(chosen.presets ?? ['walkthrough']);
		const section = this.section(parent, localize('voltPrVerify.askProof', "New Proof"));
		const box = append(section.body, $('.volt-pr-verify-proof-request'));
		// Each preset as one compact checkbox row: VS Code's checkbox, the label, then its description muted on the same line.
		for (const preset of PRESETS) {
			const spec = presetSpec(preset);
			const row = append(box, $('.volt-pr-verify-setting'));
			const check = store.add(new Checkbox(spec.label, presets.has(preset), defaultCheckboxStyles));
			row.appendChild(check.domNode);
			const text = append(row, $('.volt-pr-verify-setting-text'));
			append(text, $('span.volt-pr-verify-setting-title')).textContent = spec.label;
			const desc = append(text, $('span.volt-pr-verify-setting-desc'));
			desc.textContent = spec.detail;
			store.add(bindTruncatedHoverTooltip(desc, spec.detail));
			const flip = () => {
				if (check.checked) {
					presets.add(preset);
				} else {
					presets.delete(preset);
				}
				this.select(input, { presets: [...presets] });
			};
			store.add(check.onChange(flip));
			store.add(addDisposableListener(text, 'click', () => {
				check.checked = !check.checked;
				flip();
			}));
		}
		const label = append(box, $('.volt-pr-verify-field-label'));
		label.textContent = localize('voltPrVerify.proofMore', "Anything else the proof should show");
		const field = store.add(new InputBox(append(box, $('.volt-pr-verify-input')), this.contextViewService, {
			placeholder: localize('voltPrVerify.proofPlaceholder', "e.g. Show the empty cart, then add three items and check out on a phone"),
			ariaLabel: localize('voltPrVerify.proofMore', "Anything else the proof should show"),
			flexibleHeight: true,
			flexibleMaxHeight: 140,
			inputBoxStyles: defaultInputBoxStyles,
		}));
		field.value = chosen.request ?? '';
		store.add(field.onDidChange(value => this.select(input, { request: value })));
		const footer = append(box, $('.volt-pr-verify-proof-request-footer'));
		const record = () => {
			const parts = [...presets].map(preset => PR_PROOF_PRESETS[preset]);
			if (field.value.trim()) {
				parts.push(field.value.trim());
			}
			if (parts.length) {
				this.select(input, { asking: false, request: '' });
				void this.recordProof(input, parts.join(' Also: '));
			}
		};
		store.add(addDisposableListener(field.inputElement, 'keydown', e => {
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				record();
			}
		}));
		const where = input.folder
			? localize('voltPrVerify.proofWhere', "The review agent records videos of Volt's window and asks Volt for the screenshots. The files stay in the clone's .git folder.")
			: this.needClone(input);
		this.actionButton(footer, 'primary', Codicon.record, localize('voltPrVerify.recordProof', "Record Proof"), store, record, !!input.folder && !!input.files, where);
		// What happens on Record, as a hint under the button rather than a paragraph beside it.
		append(box, $('.volt-pr-verify-hint')).textContent = where;
	}

	private drawProofStage(stage: HTMLElement, input: IPrTestsInput, report: IPrProofReport, item: IPrProofItem, store: DisposableStore): void {
		const head = append(stage, $('.volt-pr-verify-proof-head'));
		const titles = append(head, $('.titles'));
		append(titles, $('.title')).textContent = item.title;
		if (item.caption) {
			append(titles, $('.caption')).textContent = item.caption;
		}
		const tools = append(head, $('.tools'));
		const file = this.proofFile(input, report, item);
		if (file) {
			if (item.kind === 'video') {
				iconButton(tools, Codicon.screenFull, localize('voltPrVerify.openVideoTab', "Open in the Video Editor (cut, crop, export) beside the chat"), store, () => void this.openVideo(file));
			} else {
				iconButton(tools, Codicon.screenFull, localize('voltPrVerify.fullSize', "Full Size"), store, () => this.lightbox(file, item.title));
			}
			iconButton(tools, Codicon.folderOpened, localize('voltPrVerify.reveal', "Reveal in Finder"), store, () => void this.commandService.executeCommand('revealFileInOS', file));
			iconButton(tools, Codicon.copy, localize('voltPrVerify.copyPath', "Copy Path"), store, () => void this.clipboardService.writeText(file.fsPath));
		}

		// A before/after pair shows side by side; anything else alone.
		const pair = item.group ? report.items.filter(other => other.group === item.group).sort((a, b) => (a.side === 'before' ? 0 : 1) - (b.side === 'before' ? 0 : 1)) : [item];
		const media = append(stage, $(`.volt-pr-verify-proof-media${pair.length > 1 ? '.pair' : ''}`));
		let video: HTMLVideoElement | undefined;
		for (const shown of pair) {
			const cell = append(media, $('.cell'));
			if (pair.length > 1) {
				append(cell, $(`.volt-pr-verify-side-label.${shown.side ?? ''}`)).textContent = shown.side === 'before' ? localize('voltPrVerify.beforeBase', "Before · base") : shown.side === 'after' ? localize('voltPrVerify.afterHead', "After · head") : shown.title;
			}
			const shownFile = this.proofFile(input, report, shown);
			const frame = append(cell, $(`.volt-pr-verify-frame.proof.${shown.kind}`));
			const viewport = PR_VIEWPORTS.find(entry => entry.id === shown.viewport);
			if (viewport && shown.kind === 'image') {
				frame.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
			}
			if (!shownFile) {
				this.placeholder(frame, shown.capture
					? (this.host.reviewSession() ? localize('voltPrVerify.capturePending', "Volt captures this once the agent finishes recording") : localize('voltPrVerify.captureNeedsChat', "Open the review chat so Volt can capture this"))
					: localize('voltPrVerify.fileMissing', "The agent has not saved this yet"), shown.capture ? Codicon.deviceCamera : Codicon.deviceCameraVideo);
				continue;
			}
			frame.classList.add('loading');
			if (shown.kind === 'video') {
				const element = append(frame, $('video')) as HTMLVideoElement;
				element.controls = true;
				element.preload = 'metadata';
				element.playsInline = true;
				if (shown === item) {
					video = element;
				}
				void this.mediaUrl(shownFile).then(url => {
					if (!store.isDisposed) {
						frame.classList.remove('loading');
						if (url) {
							element.src = url;
						} else {
							element.remove();
							this.placeholder(frame, localize('voltPrVerify.unreadable', "The file could not be read"));
						}
					}
				});
			} else {
				const img = append(frame, $('img.volt-pr-verify-shot')) as HTMLImageElement;
				img.alt = shown.title;
				store.add(addDisposableListener(frame, 'click', () => this.lightbox(shownFile, shown.title)));
				void this.mediaUrl(shownFile).then(url => {
					if (!store.isDisposed) {
						frame.classList.remove('loading');
						if (url) {
							img.src = url;
						}
					}
				});
			}
		}

		// Chapters: a list; opening one seeks the video, and the one playing stays selected.
		if (item.kind === 'video' && item.chapters.length) {
			const chapters = item.chapters;
			const list = this.list<{ at: number; label: string }>(stage, {
				className: 'volt-pr-verify-chapter-list',
				items: chapters,
				height: () => 26,
				maxHeight: 26 * 8,
				ariaLabel: localize('voltPrVerify.chapters', "Chapters"),
				getId: chapter => `${chapter.at}`,
				getAriaLabel: chapter => `${clock(chapter.at)} ${chapter.label}`,
				onOpen: chapter => {
					if (video) {
						video.currentTime = chapter.at;
						void video.play().catch(() => undefined);
					}
				},
				draw: (chapter, row) => {
					iconSpan(row, Codicon.play, 'muted');
					append(row, $('span.volt-pr-verify-at')).textContent = clock(chapter.at);
					append(row, $('span.volt-pr-verify-name')).textContent = chapter.label;
				},
			}, store);
			if (video) {
				const element = video;
				let last = -1;
				store.add(addDisposableListener(element, 'timeupdate', () => {
					let active = -1;
					chapters.forEach((chapter, i) => {
						if (element.currentTime + 0.25 >= chapter.at) {
							active = i;
						}
					});
					if (active !== last && active >= 0) {
						last = active;
						list.setSelection([active]);
					}
				}));
			}
		}

		// The verdict on this item: approve it, or flag it with a note the agent gets.
		const review = this.reviewOf(input, report);
		const verdict = review.items[item.id];
		const bar = append(stage, $('.volt-pr-verify-verdict'));
		this.actionButton(bar, verdict?.state === 'approved' ? 'primary' : 'secondary', verdict?.state === 'approved' ? Codicon.passFilled : Codicon.check, verdict?.state === 'approved' ? localize('voltPrVerify.approved', "Approved") : localize('voltPrVerify.approve', "Looks Right"), store, () => void this.setReview(input, report, [item.id], verdict?.state === 'approved' ? undefined : 'approved'));
		const note = store.add(new InputBox(append(bar, $('.volt-pr-verify-input.grow')), this.contextViewService, {
			placeholder: localize('voltPrVerify.flagPlaceholder', "What's wrong in this one? Enter flags it"),
			ariaLabel: localize('voltPrVerify.flagAria', "Flag note"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		note.value = verdict?.state === 'flagged' ? verdict.note ?? '' : '';
		const doFlag = () => void this.setReview(input, report, [item.id], 'flagged', note.value.trim());
		store.add(addDisposableListener(note.inputElement, 'keydown', e => {
			if (e.key === 'Enter') {
				e.preventDefault();
				doFlag();
			}
		}));
		this.actionButton(bar, 'secondary', Codicon.report, verdict?.state === 'flagged' ? (verdict.sent ? localize('voltPrVerify.flagSent', "Sent to Agent") : localize('voltPrVerify.flagged', "Flagged")) : localize('voltPrVerify.flag', "Flag"), store, doFlag);
	}

	private drawProofRow(input: IPrTestsInput, report: IPrProofReport, review: IProofReview, item: IPrProofItem, row: HTMLElement, store: DisposableStore): void {
		row.classList.add('proof');
		const thumb = append(row, $(`span.volt-pr-verify-thumb.${item.kind}`));
		const file = this.proofFile(input, report, item);
		if (item.kind === 'image' && file) {
			const img = append(thumb, $('img')) as HTMLImageElement;
			img.alt = '';
			void this.mediaUrl(file).then(url => url && !store.isDisposed && (img.src = url));
		} else {
			thumb.appendChild(renderIcon(item.kind === 'video' ? Codicon.play : Codicon.deviceCamera));
			if (!file) {
				thumb.classList.add('pending');
			}
		}
		const main = append(row, $('.volt-pr-verify-main'));
		const line = append(main, $('.volt-pr-verify-line'));
		append(line, $('span.volt-pr-verify-name')).textContent = item.title;
		pill(line, [
			item.viewport ? viewportLabel(item.viewport) : undefined,
			item.side === 'before' ? localize('voltPrVerify.beforeTag', "before") : item.side === 'after' ? localize('voltPrVerify.afterTag', "after") : undefined,
			item.kind === 'video' && item.chapters.length ? (item.chapters.length === 1 ? localize('voltPrVerify.oneChapter', "1 chapter") : localize('voltPrVerify.nChapters', "{0} chapters", item.chapters.length)) : undefined,
		].filter(Boolean).join(' · '));
		if (item.caption) {
			const sub = append(main, $('.volt-pr-verify-sub'));
			sub.textContent = item.caption;
			sub.title = item.caption;
		}
		const actions = append(row, $('span.volt-pr-verify-row-actions'));
		const verdict = review.items[item.id];
		iconButton(actions, Codicon.check, localize('voltPrVerify.approve', "Looks Right"), store, () => void this.setReview(input, report, [item.id], verdict?.state === 'approved' ? undefined : 'approved'));
		const state = append(row, $(`span.volt-pr-verify-verdict-tag${verdict ? `.${verdict.state}` : ''}`));
		if (verdict?.state === 'approved') {
			state.appendChild(renderIcon(Codicon.passFilled));
		} else if (verdict?.state === 'flagged') {
			state.appendChild(renderIcon(Codicon.report));
			state.title = verdict.note ?? '';
		}
	}

	/** The file of a proof item: the agent's path, or Volt's capture of it. */
	private proofFile(input: IPrTestsInput, report: IPrProofReport, item: IPrProofItem): URI | undefined {
		if (item.path) {
			return item.path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(item.path) ? URI.file(item.path) : input.folder ? URI.joinPath(URI.file(input.folder), item.path) : undefined;
		}
		const captured = this.captureUri(input, report, item);
		return captured && this.captured.has(captured.toString()) ? captured : undefined;
	}

	/** Captures Volt has written, so a proof row shows its image without waiting for a stat. */
	private readonly captured = new Set<string>();

	private captureUri(input: IPrTestsInput, report: IPrProofReport, item: IPrProofItem): URI | undefined {
		const dir = this.reportDirOf(input);
		return dir && item.capture ? URI.joinPath(dir, 'proofs', `${report.run.replace(/[^\w.-]/g, '_')}-${item.id.replace(/[^\w.-]/g, '_')}.jpg`) : undefined;
	}

	/** A video as a tab of the right panel beside the review chat: Volt's video editor, where it can be cut and exported. */
	private async openVideo(file: URI): Promise<void> {
		const input = this.instantiationService.createInstance(VideoEditorInput, file, 'play');
		await openMediaTab(this.editorService, input, VIDEO_EDITOR_ID, this.host.reviewSession());
	}

	private async openProofItem(input: IPrTestsInput, report: IPrProofReport, item: IPrProofItem): Promise<void> {
		const file = this.proofFile(input, report, item);
		if (!file) {
			return;
		}
		if (item.kind === 'video') {
			await this.openVideo(file);
		} else {
			this.lightbox(file, item.title);
		}
	}

	private reviewUri(input: IPrTestsInput): URI | undefined {
		const dir = this.reportDirOf(input);
		return dir ? URI.joinPath(dir, 'proofs-review.json') : undefined;
	}

	private reviewOf(input: IPrTestsInput, report: IPrProofReport): IProofReview {
		const uri = this.reviewUri(input);
		const known = uri ? reviews.get(uri.toString()) : undefined;
		return known && known.run === report.run ? known : { run: report.run, items: {} };
	}

	private async setReview(input: IPrTestsInput, report: IPrProofReport, ids: readonly string[], state: ReviewState | undefined, note?: string): Promise<void> {
		const uri = this.reviewUri(input);
		if (!uri) {
			return;
		}
		const review = this.reviewOf(input, report);
		const next: IProofReview = { run: report.run, items: { ...review.items } };
		for (const id of ids) {
			if (state) {
				next.items[id] = { state, note: state === 'flagged' ? note : undefined };
			} else {
				delete next.items[id];
			}
		}
		reviews.set(uri.toString(), next);
		await this.fileService.writeFile(uri, VSBuffer.fromString(JSON.stringify(next, undefined, '\t'))).catch(() => undefined);
		this.refreshLanes();
		this.drawDetail();
	}

	private sendFlags(input: IPrTestsInput, report: IPrProofReport): void {
		const dir = this.reportDirOf(input);
		const review = this.reviewOf(input, report);
		const flagged = report.items.filter(item => review.items[item.id]?.state === 'flagged' && !review.items[item.id]?.sent).map(item => ({ item, note: review.items[item.id].note ?? '' }));
		if (!dir || !flagged.length) {
			return;
		}
		void this.askWithSkill(buildProofRedoPrompt(metaOf(input.pr), URI.joinPath(dir, prReportFile('proof')).fsPath, report, flagged));
		const uri = this.reviewUri(input);
		if (uri) {
			const next: IProofReview = { run: report.run, items: { ...review.items } };
			for (const { item } of flagged) {
				next.items[item.id] = { ...next.items[item.id], sent: true };
			}
			reviews.set(uri.toString(), next);
			void this.fileService.writeFile(uri, VSBuffer.fromString(JSON.stringify(next, undefined, '\t'))).catch(() => undefined);
		}
		this.drawDetail();
	}

	private proofMarkdown(input: IPrTestsInput, report: IPrProofReport): string {
		const review = this.reviewOf(input, report);
		const lines = [`### Proof for #${input.pr.number}`, ''];
		if (report.summary) {
			lines.push(report.summary, '');
		}
		for (const item of report.items) {
			const verdict = review.items[item.id];
			const file = this.proofFile(input, report, item);
			lines.push(`- **${item.title}** (${item.kind}${item.viewport ? `, ${item.viewport}` : ''}${item.side ? `, ${item.side}` : ''})${verdict?.state === 'approved' ? ' ✓' : verdict?.state === 'flagged' ? ` ⚠ ${verdict.note ?? ''}` : ''}`);
			if (item.caption) {
				lines.push(`  ${item.caption}`);
			}
			for (const chapter of item.chapters) {
				lines.push(`  - ${clock(chapter.at)} ${chapter.label}`);
			}
			if (file) {
				lines.push(`  \`${file.fsPath}\``);
			}
		}
		return lines.join('\n');
	}

	private async recordProof(input: IPrTestsInput, request: string): Promise<void> {
		const dir = await this.ensureReportDir(input);
		if (!dir) {
			return;
		}
		const run = Date.now().toString(36);
		const reportPath = URI.joinPath(dir, prReportFile('proof'));
		const seed = { run, stage: 'setup', note: localize('voltPrVerify.waiting', "Waiting for the review agent"), request, items: [] };
		await this.fileService.writeFile(reportPath, VSBuffer.fromString(JSON.stringify(seed, undefined, '\t'))).catch(() => undefined);
		await this.fileService.createFolder(URI.joinPath(dir, 'proofs')).catch(() => undefined);
		const meta = metaOf(input.pr);
		const paths = (input.files ?? []).filter(file => statusOf(file) !== 'deleted' && statusOf(file) !== 'removed' && prFileGroup(file.path) !== 'tests').map(file => file.path);
		const previous = PR_AGENT_LANES.map(lane => this.reportOf(input, lane)?.worktree).find(Boolean);
		this.select(input, { proof: undefined });
		await this.poll(this.view);
		await this.askWithSkill(buildProofPrompt({ meta, reportPath: reportPath.fsPath, run, paths, worktree: previous }, request, URI.joinPath(dir, 'proofs').fsPath));
	}

	/** Fulfills the proof's screenshot requests once the agent stops recording (it would see its tab move). */
	private async captureProofs(input: IPrTestsInput, report: IPrProofReport): Promise<void> {
		if (!this.host.reviewSession() || (report.stage !== 'edit' && report.stage !== 'done')) {
			return;
		}
		for (const item of report.items) {
			const target = this.captureUri(input, report, item);
			if (!item.capture || item.path || !target || this.captured.has(target.toString())) {
				continue;
			}
			if (await this.fileService.exists(target)) {
				this.captured.add(target.toString());
				continue;
			}
			const key = `proof:${target.toString()}`;
			if (this.capturing.has(key)) {
				continue;
			}
			this.capturing.add(key);
			try {
				const { url, width, height, fullPage } = item.capture;
				const image = await this.captureOne(url, width, height, fullPage);
				if (image) {
					await this.fileService.writeFile(target, image);
					this.captured.add(target.toString());
				}
			} finally {
				this.capturing.delete(key);
			}
		}
	}

	//#endregion

	//#region Agent lanes

	private drawAgentLane(parent: HTMLElement, actions: HTMLElement, input: IPrTestsInput, lane: PrCaseLaneId, report: IPrLaneReport | undefined, store: DisposableStore): void {
		const failing = report?.cases.filter(item => item.status === 'fail' && !item.fixed) ?? [];
		if (report && failing.length && !prReportBusy(report)) {
			this.actionButton(actions, 'primary', Codicon.wrench, localize('voltPrVerify.fixFailures', "Fix Failures ({0})", failing.length), store, () => this.fixLane(input, lane, report, []));
		}
		this.runButtons(actions, input, lane, report, store);
		this.pipeline(parent, PR_LANE_STAGES, report, !this.options.autoFix && !report?.cases.some(item => item.fixed));
		this.noteLine(parent, report);

		if (report) {
			const stats = append(parent, $('.volt-pr-verify-stats'));
			this.stat(stats, report.counts.passed, localize('voltPrVerify.passed', "Passed"), 'pass');
			this.stat(stats, report.counts.failed, localize('voltPrVerify.failed', "Failed"), report.counts.failed ? 'fail' : 'muted');
			this.stat(stats, report.counts.skipped, localize('voltPrVerify.skipped', "Skipped"), 'muted');
			if (report.summary) {
				append(stats, $('.volt-pr-verify-summary')).textContent = report.summary;
			}
			if (report.commands.length) {
				const commands = this.section(parent, localize('voltPrVerify.commands', "Commands"), report.commands.length);
				if (!this.isFolded(input, localize('voltPrVerify.commands', "Commands"))) {
					this.list<string>(commands.body, {
						className: 'volt-pr-verify-command-list',
						items: report.commands,
						height: () => 26,
						ariaLabel: localize('voltPrVerify.commands', "Commands"),
						getId: command => command,
						getAriaLabel: command => command,
						onOpen: command => void this.clipboardService.writeText(command),
						draw: (command, row, rowStore) => {
							iconSpan(row, Codicon.terminal, 'muted');
							append(row, $('code.volt-pr-verify-code.full')).textContent = command;
							iconButton(append(row, $('span.volt-pr-verify-row-actions')), Codicon.copy, localize('voltPrVerify.copy', "Copy"), rowStore, () => void this.clipboardService.writeText(command));
						},
					}, store);
				}
			}
			const cases = [...report.cases].sort((a, b) => caseOrder(a) - caseOrder(b));
			const section = this.section(parent, localize('voltPrVerify.cases', "Cases"), report.counts.passed + report.counts.failed + report.counts.skipped || undefined);
			if (cases.length) {
				this.list<IPrCase>(section.body, {
					className: 'volt-pr-verify-case-list',
					items: cases,
					height: item => item.detail || item.file ? 42 : 28,
					ariaLabel: localize('voltPrVerify.cases', "Cases"),
					getId: item => item.name,
					getAriaLabel: item => `${item.name}: ${item.status}`,
					onOpen: item => item.file && this.host.reveal(item.file, item.line),
					draw: (item, row, rowStore) => this.drawCase(input, lane, report, item, row, rowStore),
				}, store);
			} else {
				append(section.body, $('.volt-pr-verify-empty')).textContent = prReportBusy(report)
					? localize('voltPrVerify.casesPending', "Cases show here as they run.")
					: localize('voltPrVerify.casesNone', "The run reported no cases.");
			}
		} else {
			const what = this.section(parent, localize('voltPrVerify.whatRuns', "What a Run Does"));
			this.steps(what.body, laneSpec(lane));
		}

		if (report && lane === 'api') {
			this.drawApiExtras(parent, input, report, store);
		}
		if (report) {
			this.drawBlocked(parent, input, report.blocked, store);
		}
		if (lane === 'unit') {
			this.drawUnitExtras(parent, input, store);
		}
	}

	/** One count of a result line, as the Testing view's summary writes it: icon, number, word. */
	private stat(parent: HTMLElement, value: number, label: string, tone: string): void {
		const item = append(parent, $(`span.volt-pr-verify-stat.${tone}`));
		item.appendChild(statusIcon(tone === 'pass' ? Codicon.passFilled : tone === 'fail' ? Codicon.error : tone === 'running' ? SPIN : Codicon.circleSlash));
		append(item, $('span.value')).textContent = String(value);
		append(item, $('span.label')).textContent = label.toLowerCase();
	}

	private drawCase(input: IPrTestsInput, lane: PrCaseLaneId, report: IPrLaneReport, item: IPrCase, row: HTMLElement, store: DisposableStore): void {
		row.classList.add('case', `status-${item.status}`);
		iconSpan(row, item.fixed ? Codicon.check : item.status === 'pass' ? Codicon.passFilled : item.status === 'fail' ? Codicon.error : Codicon.circleSlash, item.fixed || item.status === 'pass' ? 'check-success' : item.status === 'fail' ? 'check-failure' : 'muted');
		// The name has the row; where it is and what it said are the quieter second line.
		const main = append(row, $('.volt-pr-verify-main'));
		const line = append(main, $('.volt-pr-verify-line'));
		const name = append(line, $('span.volt-pr-verify-name'));
		name.textContent = item.name;
		store.add(bindTruncatedHoverTooltip(name, item.name));
		if (item.fixed) {
			pill(line, localize('voltPrVerify.fixedTag', "fixed"), 'pass');
		}
		if (item.file || item.detail) {
			const sub = append(main, $('.volt-pr-verify-sub.case-sub'));
			if (item.file) {
				const slash = item.file.lastIndexOf('/');
				const where = append(sub, $('span.where'));
				where.textContent = (slash < 0 ? item.file : item.file.slice(slash + 1)) + (item.line ? `:${item.line}` : '');
				setAgentTooltip(where, item.line ? `${item.file}:${item.line}` : item.file);
			}
			if (item.detail) {
				const detail = append(sub, $('span.detail'));
				detail.textContent = item.detail;
				store.add(bindTruncatedHoverTooltip(detail, item.detail));
			}
		}
		const actions = append(row, $('span.volt-pr-verify-row-actions'));
		if (item.status === 'fail' && !item.fixed && !prReportBusy(report)) {
			iconButton(actions, Codicon.wrench, localize('voltPrVerify.fixCase', "Fix This"), store, () => this.fixLane(input, lane, report, [item.name]));
		}
		if (item.ms !== undefined) {
			append(row, $('span.volt-pr-verify-ms')).textContent = item.ms >= 1000 ? `${(item.ms / 1000).toFixed(1)}s` : `${Math.round(item.ms)}ms`;
		}
	}

	private fixLane(input: IPrTestsInput, lane: PrCaseLaneId, report: IPrLaneReport, names: readonly string[]): void {
		const dir = this.reportDirOf(input);
		if (dir) {
			void this.askWithSkill(buildLaneFixPrompt(metaOf(input.pr), URI.joinPath(dir, prReportFile(lane)).fsPath, report, names));
		}
	}

	/** Unit lane: the tests the pull request changes, the code it changes without tests, and its Testing Map. */
	private drawUnitExtras(parent: HTMLElement, input: IPrTestsInput, store: DisposableStore): void {
		const files = input.files;
		if (!files) {
			return;
		}
		const meta = metaOf(input.pr);
		const tests = files.filter(file => prFileGroup(file.path) === 'tests');
		const untested = prUntestedCode(files.map(file => ({ ...file, status: statusOf(file) })), prFileGroup);
		const fileList = (items: readonly IPrTestsFileInput[], icon: ThemeIcon, untestedRow: boolean, body: HTMLElement) => this.list<IPrTestsFileInput>(body, {
			className: 'volt-pr-verify-file-list',
			items,
			height: () => 28,
			maxHeight: 28 * 8,
			ariaLabel: localize('voltPrVerify.files', "Files"),
			getId: file => file.path,
			getAriaLabel: file => file.path,
			onOpen: file => this.host.reveal(file.path),
			draw: (file, row, rowStore) => {
				iconSpan(row, icon, 'muted');
				pathLabel(row, file.path);
				const actions = append(row, $('span.volt-pr-verify-row-actions'));
				if (untestedRow) {
					iconButton(actions, Codicon.beaker, localize('voltPrVerify.writeTest', "Write a Test"), rowStore, () => this.ask(buildWriteTestPrompt(meta, { path: file.path, risk: localize('voltPrVerify.untestedRisk', "It changes without any test change."), suggestion: '' }), true));
				}
				const counts = append(row, $('span.volt-pr-verify-counts'));
				append(counts, $('span.add')).textContent = `+${file.additions}`;
				append(counts, $('span.del')).textContent = `\u2212${file.deletions}`;
			},
		}, store);

		const changed = this.section(parent, localize('voltPrVerify.changedTests', "Tests This Pull Request Changes"), tests.length);
		if (tests.length) {
			fileList(tests, Codicon.beaker, false, changed.body);
		} else {
			const warn = append(changed.body, $('.volt-pr-verify-empty.warn'));
			warn.appendChild(renderIcon(Codicon.warning));
			append(warn, $('span')).textContent = localize('voltPrVerify.noTests', "This pull request changes no tests.");
		}
		if (untested.length) {
			const section = this.section(parent, localize('voltPrVerify.untested', "Code Without Test Changes"), untested.length);
			iconButton(section.aside, Codicon.commentDiscussion, localize('voltPrVerify.askCoverage', "Ask About Coverage"), store, () => this.ask(buildUntestedPrompt(meta, untested.map(file => file.path)), true));
			fileList(untested, Codicon.fileCode, true, section.body);
		}

		const state = testMaps.get(input.key);
		const map = this.section(parent, localize('voltPrVerify.map', "Testing Map"));
		if (!state || state.kind === 'error') {
			append(map.body, $(`.volt-pr-verify-empty${state ? '.fail' : ''}`)).textContent = state?.kind === 'error'
				? state.message
				: localize('voltPrVerify.mapHint', "Which suites cover this change, what each verifies, how to run them and what is left untested. Written by {0}.", input.modelLabel);
			iconButton(map.aside, Codicon.beaker, localize('voltPrVerify.mapTestsWith', "Map Tests with {0}", input.modelLabel), store, () => this.generateMap(input), !!input.files);
			return;
		}
		if (state.kind === 'loading') {
			const line = append(map.body, $('.volt-pr-verify-note'));
			line.appendChild(statusIcon(SPIN));
			append(line, $('span')).textContent = localize('voltPrVerify.mapping', "Mapping with {0}", input.modelLabel);
			return;
		}
		iconButton(map.aside, Codicon.refresh, localize('voltPrVerify.remap', "Map Again"), store, () => this.generateMap(input));
		if (state.map.suites.length) {
			this.list<IPrTestSuite>(map.body, {
				className: 'volt-pr-verify-suite-list',
				items: state.map.suites,
				height: () => 46,
				ariaLabel: localize('voltPrVerify.suites', "Suites"),
				getId: suite => `${suite.kind}:${suite.name}`,
				getAriaLabel: suite => `${suite.name}: ${suite.verifies}`,
				onOpen: suite => suite.files[0] && this.host.reveal(suite.files[0]),
				draw: (suite, row, rowStore) => {
					pill(row, suite.kind, `kind-${suite.kind}`);
					const main = append(row, $('.volt-pr-verify-main'));
					const line = append(main, $('.volt-pr-verify-line'));
					append(line, $('span.volt-pr-verify-name')).textContent = suite.name;
					if (suite.run) {
						append(line, $('code.volt-pr-verify-code')).textContent = suite.run;
					}
					append(main, $('.volt-pr-verify-sub')).textContent = suite.verifies;
					if (suite.run) {
						const run = suite.run;
						iconButton(append(row, $('span.volt-pr-verify-row-actions')), Codicon.copy, localize('voltPrVerify.copy', "Copy"), rowStore, () => void this.clipboardService.writeText(run));
					}
				},
			}, store);
		}
		if (state.map.gaps.length) {
			this.list<IPrTestGap>(map.body, {
				className: 'volt-pr-verify-gap-list',
				items: state.map.gaps,
				height: () => 46,
				ariaLabel: localize('voltPrVerify.gaps', "Gaps"),
				getId: gap => `${gap.path}:${gap.risk}`,
				getAriaLabel: gap => `${gap.path}: ${gap.risk}`,
				onOpen: gap => this.host.reveal(gap.path),
				draw: (gap, row, rowStore) => {
					iconSpan(row, Codicon.warning, 'check-pending');
					const main = append(row, $('.volt-pr-verify-main'));
					pathLabel(append(main, $('.volt-pr-verify-line')), gap.path);
					append(main, $('.volt-pr-verify-sub')).textContent = gap.suggestion ? `${gap.risk} ${gap.suggestion}` : gap.risk;
					iconButton(append(row, $('span.volt-pr-verify-row-actions')), Codicon.beaker, localize('voltPrVerify.writeTest', "Write a Test"), rowStore, () => this.ask(buildWriteTestPrompt(meta, gap), true));
				},
			}, store);
		}
	}

	//#endregion

	//#region CI

	private drawCi(parent: HTMLElement, actions: HTMLElement, input: IPrTestsInput, store: DisposableStore): void {
		const { pr } = input;
		const meta = metaOf(pr);
		const checks = sortPrChecks(pr.checkRuns);
		const failing = checks.filter(check => check.state === 'failure');
		if (pr.url) {
			const url = pr.url;
			iconButton(actions, Codicon.linkExternal, localize('voltPrVerify.openChecks', "Open Checks on GitHub"), store, () => void this.openerService.open(URI.parse(`${url}/checks`)));
		}
		if (failing.length) {
			this.actionButton(actions, 'secondary', Codicon.debugRerun, localize('voltPrVerify.rerunFailed', "Re-run Failed"), store, () => this.host.rerunFailed());
			this.actionButton(actions, 'primary', Codicon.wrench, localize('voltPrVerify.fixFailing', "Fix Failing Checks"), store, () => this.ask(buildFixChecksPrompt(meta, failing), true));
		}
		if (!checks.length) {
			append(parent, $('.volt-pr-verify-empty')).textContent = pr.checks.total
				? localize('voltPrVerify.ciLoading', "{0} checks reported; their details are not loaded yet.", pr.checks.total)
				: localize('voltPrVerify.ciNoneLong', "No checks ran on the latest commit.");
			return;
		}
		const stats = prCheckStats(checks);
		const box = append(parent, $('.volt-pr-verify-stats'));
		this.stat(box, stats.passed, localize('voltPrVerify.passed', "Passed"), 'pass');
		this.stat(box, stats.failing, localize('voltPrVerify.failed', "Failed"), stats.failing ? 'fail' : 'muted');
		this.stat(box, stats.running, localize('voltPrVerify.running', "Running"), stats.running ? 'running' : 'muted');
		this.stat(box, stats.skipped, localize('voltPrVerify.skipped', "Skipped"), 'muted');
		const slowest = Math.max(1, ...checks.map(check => check.startedAt && check.completedAt ? check.completedAt - check.startedAt : 0));
		const section = this.section(parent, localize('voltPrVerify.checks', "Checks"), checks.length);
		this.list<IVoltPrCheck>(section.body, {
			className: 'volt-pr-verify-check-list',
			items: checks,
			height: check => check.summary ? 46 : 30,
			ariaLabel: localize('voltPrVerify.checks', "Checks"),
			getId: check => `${check.workflow ?? ''}/${check.name}`,
			getAriaLabel: check => `${check.name}: ${check.state}`,
			onOpen: check => check.url && void this.openerService.open(URI.parse(check.url)),
			draw: (check, row, rowStore) => {
				iconSpan(row, check.state === 'pending' ? ThemeIcon.modify(Codicon.loading, 'spin') : checkIcon(check.state), `check-${check.state}`);
				const main = append(row, $('.volt-pr-verify-main'));
				const line = append(main, $('.volt-pr-verify-line'));
				append(line, $('span.volt-pr-verify-name')).textContent = check.name;
				if (check.workflow) {
					append(line, $('span.volt-pr-verify-muted')).textContent = check.workflow;
				}
				if (check.required) {
					pill(line, localize('voltPrVerify.required', "required"), 'quiet');
				}
				if (check.summary) {
					append(main, $('.volt-pr-verify-sub')).textContent = check.summary;
				}
				const rowActions = append(row, $('span.volt-pr-verify-row-actions'));
				if (check.state === 'failure') {
					iconButton(rowActions, Codicon.question, localize('voltPrVerify.askWhy', "Ask Why"), rowStore, () => this.ask(buildCheckWhyPrompt(meta, check), true));
				}
				if (check.url) {
					const url = check.url;
					iconButton(rowActions, Codicon.output, localize('voltPrVerify.logs', "Open Logs"), rowStore, () => void this.openerService.open(URI.parse(url)));
				}
				const time = checkDuration(check);
				if (time) {
					const duration = append(row, $('span.volt-pr-verify-time'));
					const share = check.startedAt && check.completedAt ? (check.completedAt - check.startedAt) / slowest : 0;
					append(duration, $('span.bar')).style.width = `${Math.max(4, Math.round(share * 100))}%`;
					append(duration, $('span.text')).textContent = time;
				}
			},
		}, store);
	}

	//#endregion

	//#region Test Plan

	private stacks(input: IPrTestsInput): IPrStack[] {
		const root = input.folder ? this.repoRoot(input.folder) : undefined;
		return prStacks((input.files ?? []).map(file => file.path), root ? root.names : undefined);
	}

	private generatePlan(input: IPrTestsInput): void {
		const files = input.files;
		if (!files || testPlans.get(input.key)?.kind === 'loading') {
			return;
		}
		const key = input.key;
		testPlans.set(key, { kind: 'loading' });
		this.refreshLanes();
		this.drawDetail();
		const prompt = buildPrPlanPrompt(metaOf(input.pr), files.map(file => ({ path: file.path, additions: file.additions, deletions: file.deletions, patch: file.patch })), this.kinds(input).active, this.stacks(input));
		this.host.generate(prompt, PR_PLAN_SYSTEM_PROMPT).then(text => {
			const plan = parsePrPlan(text);
			testPlans.set(key, plan ? { kind: 'ready', plan } : { kind: 'error', message: localize('voltPrVerify.planUnreadable', "The model's answer held no plan. Try again, or pick another model.") });
			if (plan) {
				// The high-priority checks start ticked; nothing runs until Run Selected.
				this.select(input, { picked: plan.recommendations.filter(item => item.priority === 'high').map(item => item.id) });
			}
		}, error => {
			testPlans.set(key, { kind: 'error', message: toErrorMessage(error) });
		}).finally(() => {
			if (!this.disposed) {
				this.refreshLanes();
				this.drawDetail();
			}
		});
	}

	private drawPlan(parent: HTMLElement, actions: HTMLElement, input: IPrTestsInput, store: DisposableStore): void {
		const state = testPlans.get(input.key);
		const stacks = this.stacks(input);
		const kinds = this.kinds(input).active;
		const ready = state?.kind === 'ready' ? state.plan : undefined;
		this.actionButton(actions, ready ? 'secondary' : 'primary', ready ? Codicon.refresh : Codicon.checklist, ready ? localize('voltPrVerify.analyzeAgain', "Analyze Again") : localize('voltPrVerify.analyze', "Analyze Coverage"), store, () => this.generatePlan(input), !!input.files && state?.kind !== 'loading', localize('voltPrVerify.analyzeTip', "Ask {0} what this change can affect and which checks it needs", input.modelLabel));

		// What the plan works from: the project, its stack, the scope.
		const facts = append(parent, $('.volt-pr-verify-facts'));
		const fact = (label: string, value: string, icon: ThemeIcon) => {
			const item = append(facts, $('span.volt-pr-verify-fact'));
			item.appendChild(renderIcon(icon));
			append(item, $('span.label')).textContent = label;
			append(item, $('span.value')).textContent = value;
		};
		fact(localize('voltPrVerify.project', "Project"), kinds.map(kindLabel).join(', ') || localize('voltPrVerify.kindNone', "None"), Codicon.project);
		fact(localize('voltPrVerify.stack', "Stack"), stacks.map(stack => stack.label).join(', ') || localize('voltPrVerify.stackUnknown', "Not found"), Codicon.symbolNamespace);
		fact(localize('voltPrVerify.scope', "Scope"), scopeLabel(this.options.scope), Codicon.target);

		if (!state) {
			const what = this.section(parent, localize('voltPrVerify.planWhat', "What the Analysis Looks At"));
			const list = append(what.body, $('ol.volt-pr-verify-steps'));
			[
				localize('voltPrVerify.planStep1', "Callers of the changed code, other modules and services it reaches."),
				localize('voltPrVerify.planStep2', "The API contract and its clients, stored data and migrations, configuration."),
				localize('voltPrVerify.planStep3', "Other platforms the change shows on: web, mobile, watch, desktop."),
				localize('voltPrVerify.planStep4', "Checks to run for each, scoped to the PR, the feature, the integrations or end to end, and what cannot run here."),
			].forEach((step, index) => {
				const item = append(list, $('li'));
				append(item, $('span.volt-pr-verify-step-n')).textContent = String(index + 1).padStart(2, '0');
				append(item, $('span')).textContent = step;
			});
			return;
		}
		if (state.kind === 'loading') {
			const line = append(parent, $('.volt-pr-verify-note'));
			line.appendChild(statusIcon(SPIN));
			append(line, $('span')).textContent = localize('voltPrVerify.analyzingWith', "Analyzing with {0}…", input.modelLabel);
			return;
		}
		if (state.kind === 'error') {
			const line = append(parent, $('.volt-pr-verify-note.fail'));
			line.appendChild(renderIcon(Codicon.error));
			append(line, $('span')).textContent = state.message;
			return;
		}
		const plan = state.plan;
		const summary = append(parent, $('.volt-pr-verify-plan-summary'));
		append(summary, $(`span.volt-pr-verify-risk.${plan.risk}`)).textContent = localize('voltPrVerify.risk', "{0} risk", plan.risk);
		append(summary, $('span.text')).textContent = plan.summary;

		// The recommendations: tick the ones to run; Run Selected hands them to their lanes.
		const picked = new Set(this.selected(input).picked ?? []);
		const recs = this.section(parent, localize('voltPrVerify.recommended', "Recommended Checks"), plan.recommendations.length);
		const runSelected = () => {
			const chosen = plan.recommendations.filter(item => picked.has(item.id));
			void this.runRecommendations(input, chosen);
		};
		iconButton(recs.aside, Codicon.checkAll, localize('voltPrVerify.selectAll', "Select All"), store, () => {
			this.select(input, { picked: picked.size === plan.recommendations.length ? [] : plan.recommendations.map(item => item.id) });
			this.drawDetail();
		});
		const run = iconButton(recs.aside, Codicon.runAll, localize('voltPrVerify.runSelected', "Run the {0} Selected Checks", picked.size), store, runSelected, picked.size > 0 && !!input.folder);
		run.classList.add('attention');
		if (plan.recommendations.length) {
			this.list<IPrRecommendation>(recs.body, {
				className: 'volt-pr-verify-rec-list',
				items: plan.recommendations,
				height: () => 46,
				ariaLabel: localize('voltPrVerify.recommended', "Recommended Checks"),
				getId: item => item.id,
				getAriaLabel: item => `${item.title}, ${item.priority}, ${laneSpec(item.lane).title}`,
				onOpen: item => {
					this.select(input, { lane: item.lane });
					this.refreshLanes();
					this.drawDetail();
				},
				draw: (item, row, rowStore) => {
					const box = rowStore.add(new Checkbox(item.title, picked.has(item.id), defaultCheckboxStyles));
					row.appendChild(box.domNode);
					rowStore.add(addDisposableListener(box.domNode, 'mousedown', e => e.stopPropagation()));
					rowStore.add(box.onChange(() => {
						if (box.checked) {
							picked.add(item.id);
						} else {
							picked.delete(item.id);
						}
						this.select(input, { picked: [...picked] });
						run.disabled = !picked.size || !input.folder;
						setAgentTooltip(run, localize('voltPrVerify.runSelected', "Run the {0} Selected Checks", picked.size));
					}));
					append(row, $(`span.volt-pr-verify-sev.${item.priority}`)).title = item.priority;
					const main = append(row, $('.volt-pr-verify-main'));
					const line = append(main, $('.volt-pr-verify-line'));
					append(line, $('span.volt-pr-verify-name')).textContent = item.title;
					pill(line, `${laneSpec(item.lane).title} · ${scopeLabel(item.scope)}`);
					const why = append(main, $('.volt-pr-verify-sub'));
					why.textContent = item.why;
					why.title = item.why;
					iconSpan(row, laneSpec(item.lane).icon, 'muted');
				},
			}, store);
		}
		this.actionButton(append(recs.body, $('.volt-pr-verify-plan-run')), 'primary', Codicon.runAll, localize('voltPrVerify.runSelectedButton', "Run Selected ({0})", picked.size), store, runSelected, picked.size > 0 && !!input.folder, input.folder ? undefined : this.needClone(input));

		if (plan.areas.length) {
			const areas = this.section(parent, localize('voltPrVerify.areas', "What It Can Affect"), plan.areas.length);
			this.list(areas.body, {
				className: 'volt-pr-verify-area-list',
				items: plan.areas,
				height: () => 46,
				ariaLabel: localize('voltPrVerify.areas', "What It Can Affect"),
				getId: area => area.title,
				getAriaLabel: area => `${area.title}: ${area.why}`,
				onOpen: area => area.paths[0] && this.host.reveal(area.paths[0]),
				draw: (area, row) => {
					iconSpan(row, Codicon.references, 'muted');
					const main = append(row, $('.volt-pr-verify-main'));
					const line = append(main, $('.volt-pr-verify-line'));
					append(line, $('span.volt-pr-verify-name')).textContent = area.title;
					if (area.paths.length) {
						pill(line, area.paths.map(path => path.split('/').pop()).join(', '));
					}
					append(main, $('.volt-pr-verify-sub')).textContent = area.why;
				},
			}, store);
		}
		this.drawBlocked(parent, input, plan.blocked, store);
	}

	/** Ticked recommendations go to their lanes, each lane told what to cover; proofs become a proof request. */
	private async runRecommendations(input: IPrTestsInput, chosen: readonly IPrRecommendation[]): Promise<void> {
		const focus = new Map<PrAgentLaneId, string[]>();
		for (const item of chosen) {
			focus.set(item.lane, [...focus.get(item.lane) ?? [], `${item.title} (${scopeLabel(item.scope)}): ${item.why}`]);
		}
		const proof = focus.get('proof');
		const lanes = [...focus.keys()].filter((lane): lane is Exclude<PrAgentLaneId, 'proof'> => lane !== 'proof');
		if (lanes.length) {
			await this.runLanes(input, lanes, focus);
		}
		if (proof?.length) {
			await this.recordProof(input, proof.join(' Also: '));
		}
	}

	/** What could not be checked here, and what it would take: a value to set, or a question for the agent. */
	private drawBlocked(parent: HTMLElement, input: IPrTestsInput, blocked: readonly IPrBlocker[], store: DisposableStore): void {
		if (!blocked.length) {
			return;
		}
		const section = this.section(parent, localize('voltPrVerify.blocked', "Can't Check Here Yet"), blocked.length);
		const values = input.folder ? envValues.get(input.folder) ?? {} : {};
		this.list<IPrBlocker>(section.body, {
			className: 'volt-pr-verify-blocked-list',
			items: blocked,
			height: () => 46,
			ariaLabel: localize('voltPrVerify.blocked', "Can't Check Here Yet"),
			getId: item => `${item.kind}:${item.what}`,
			getAriaLabel: item => `${item.what}: needs ${item.needs}`,
			draw: (item, row, rowStore) => {
				iconSpan(row, blockerIcon(item), item.env && values[item.env] ? 'check-success' : 'check-pending');
				const main = append(row, $('.volt-pr-verify-main'));
				const line = append(main, $('.volt-pr-verify-line'));
				append(line, $('span.volt-pr-verify-name')).textContent = item.what;
				pill(line, item.kind);
				const needs = append(main, $('.volt-pr-verify-sub'));
				needs.textContent = item.env && values[item.env] ? localize('voltPrVerify.envSetNow', "{0} is set now: run the lane again.", item.env) : item.needs;
				needs.title = item.needs;
				const actionsBox = append(row, $('span.volt-pr-verify-row-actions.pinned'));
				if (item.env) {
					const env = item.env;
					iconButton(actionsBox, Codicon.key, localize('voltPrVerify.setValue', "Set {0}", env), rowStore, () => void this.promptEnv(input, env, item.kind === 'secret'), !!input.folder);
				}
				iconButton(actionsBox, Codicon.commentDiscussion, localize('voltPrVerify.askUnblock', "Ask the Agent How to Unblock This"), rowStore, () => this.ask(`In pull request #${input.pr.number}, this could not be checked: ${item.what}. It needs: ${item.needs}. How can I make it checkable here, or what is the closest check that runs without it?`, false));
			},
		}, store);
	}

	//#endregion

	//#region Environment (API lane)

	/** The clone's `http-client.private.env.json`, where the API lane's values live (never committed). */
	private envFile(input: IPrTestsInput): URI | undefined {
		return input.folder ? URI.joinPath(URI.file(input.folder), 'http-client.private.env.json') : undefined;
	}

	private async readEnv(input: IPrTestsInput): Promise<Record<string, string>> {
		const file = this.envFile(input);
		if (!file || !input.folder) {
			return {};
		}
		try {
			const json = JSON.parse((await this.fileService.readFile(file)).value.toString());
			const env = json?.[prEnvName(input.pr)];
			const values: Record<string, string> = {};
			if (env && typeof env === 'object') {
				for (const [key, value] of Object.entries(env)) {
					values[key] = typeof value === 'string' ? value : JSON.stringify(value);
				}
			}
			envValues.set(input.folder, values);
			return values;
		} catch {
			envValues.set(input.folder, {});
			return {};
		}
	}

	private async setEnv(input: IPrTestsInput, name: string, value: string): Promise<void> {
		const file = this.envFile(input);
		if (!file || !input.folder) {
			return;
		}
		let json: Record<string, Record<string, string>> = {};
		try {
			json = JSON.parse((await this.fileService.readFile(file)).value.toString()) ?? {};
		} catch {
			// a new file
		}
		const env = prEnvName(input.pr);
		json[env] = { ...(json[env] ?? {}), [name]: value };
		await this.fileService.writeFile(file, VSBuffer.fromString(JSON.stringify(json, undefined, '\t') + '\n'));
		await this.excludeFromGit(input.folder, 'http-client.private.env.json');
		envValues.set(input.folder, Object.fromEntries(Object.entries(json[env])));
		this.drawDetail();
	}

	/** Keeps a file the tab writes into the clone out of commits, through `.git/info/exclude`. */
	private async excludeFromGit(folder: string, name: string): Promise<void> {
		const exclude = URI.joinPath(URI.file(folder), '.git', 'info', 'exclude');
		try {
			const text = await this.fileService.readFile(exclude).then(content => content.value.toString(), () => '');
			if (!text.split(/\r?\n/).includes(name)) {
				await this.fileService.writeFile(exclude, VSBuffer.fromString(`${text.replace(/\n?$/, '\n')}${name}\n`));
			}
		} catch {
			// a clone that is a worktree has no .git folder of its own: the value still works
		}
	}

	private async promptEnv(input: IPrTestsInput, name: string, secret: boolean): Promise<void> {
		const values = await this.readEnv(input);
		const value = await this.quickInputService.input({
			title: localize('voltPrVerify.setEnvTitle', "{0} for pull request #{1}", name, input.pr.number),
			prompt: localize('voltPrVerify.setEnvPrompt', "Kept in the clone's http-client.private.env.json under \"{0}\", which git ignores. Volt Client and the agent read it from there.", prEnvName(input.pr)),
			value: secret ? '' : values[name] ?? '',
			password: secret,
			ignoreFocusLost: true,
		});
		if (value !== undefined) {
			await this.setEnv(input, name, value);
		}
	}

	/** The API lane: open its requests in Volt Client, and the values they read. */
	private drawApiExtras(parent: HTMLElement, input: IPrTestsInput, report: IPrLaneReport, store: DisposableStore): void {
		if (report.httpFile) {
			const file = report.httpFile;
			const bar = append(parent, $('.volt-pr-verify-api-bar'));
			bar.appendChild(renderIcon(Codicon.symbolInterface));
			const label = append(bar, $('span.volt-pr-verify-code.full'));
			label.textContent = file;
			label.title = file;
			this.actionButton(bar, 'primary', Codicon.linkExternal, localize('voltPrVerify.openClient', "Open in Volt Client"), store, () => void this.commandService.executeCommand('volt.http.openRequest', URI.file(file)), true, localize('voltPrVerify.openClientTip', "Replay, change and add requests in Volt Client; pick the \"{0}\" environment for the values below", prEnvName(input.pr)));
		}
		if (!report.env.length || !input.folder) {
			return;
		}
		const folder = input.folder;
		const known = envValues.get(folder);
		if (!known) {
			void this.readEnv(input).then(() => !store.isDisposed && this.drawDetail());
		}
		const values = known ?? {};
		const missing = report.env.filter(item => item.required && !values[item.name]).length;
		const section = this.section(parent, localize('voltPrVerify.environment', "Environment · {0}", prEnvName(input.pr)), report.env.length);
		if (missing) {
			pill(section.aside, localize('voltPrVerify.nMissing', "{0} missing", missing), 'warn');
		}
		iconButton(section.aside, Codicon.goToFile, localize('voltPrVerify.openEnvFile', "Open http-client.private.env.json"), store, () => {
			const file = this.envFile(input);
			if (file) {
				void this.openerService.open(file, { fromUserGesture: true });
			}
		});
		this.list<IPrEnvVar>(section.body, {
			className: 'volt-pr-verify-env-list',
			items: report.env,
			height: () => 40,
			ariaLabel: localize('voltPrVerify.environment', "Environment · {0}", prEnvName(input.pr)),
			getId: item => item.name,
			getAriaLabel: item => `${item.name}: ${values[item.name] ? 'set' : 'not set'}`,
			onOpen: item => void this.promptEnv(input, item.name, item.secret),
			draw: (item, row, rowStore) => {
				const set = !!values[item.name];
				iconSpan(row, item.secret ? Codicon.key : Codicon.symbolVariable, set ? 'check-success' : item.required ? 'check-pending' : 'muted');
				const main = append(row, $('.volt-pr-verify-main'));
				const line = append(main, $('.volt-pr-verify-line'));
				append(line, $('code.volt-pr-verify-code.env')).textContent = item.name;
				if (item.description) {
					pill(line, item.description);
				}
				append(row, $(`span.volt-pr-verify-env-value${set ? '.set' : ''}`)).textContent = set
					? (item.secret ? '••••••••' : values[item.name])
					: (item.required ? localize('voltPrVerify.envMissing', "not set") : localize('voltPrVerify.envOptional', "optional"));
				const box = append(row, $('span.volt-pr-verify-row-actions.pinned'));
				iconButton(box, Codicon.edit, localize('voltPrVerify.setValue', "Set {0}", item.name), rowStore, () => void this.promptEnv(input, item.name, item.secret));
			},
		}, store);
	}

	//#endregion

	//#region Runs and reports

	private async runLanes(input: IPrTestsInput, lanes: readonly Exclude<PrAgentLaneId, 'proof'>[], focus?: ReadonlyMap<PrAgentLaneId, readonly string[]>): Promise<void> {
		const dir = await this.ensureReportDir(input);
		if (!dir || !lanes.length) {
			return;
		}
		const meta = metaOf(input.pr);
		const paths = (input.files ?? []).filter(file => statusOf(file) !== 'deleted' && statusOf(file) !== 'removed').map(file => file.path);
		const previous = PR_AGENT_LANES.map(lane => this.reportOf(input, lane)?.worktree).find(Boolean);
		const run = Date.now().toString(36);
		const prompts: string[] = [];
		for (const lane of lanes) {
			const reportPath = URI.joinPath(dir, prReportFile(lane));
			// The lane shows as starting at once, before the agent's first write.
			const seed = lane === 'visual'
				? { run, stage: 'setup', note: localize('voltPrVerify.waiting', "Waiting for the review agent"), critics: PR_VIEWPORTS.map(viewport => ({ viewport: viewport.id, status: 'pending', issues: 0 })), findings: [] }
				: { run, stage: 'setup', note: localize('voltPrVerify.waiting', "Waiting for the review agent"), commands: [], counts: { passed: 0, failed: 0, skipped: 0 }, cases: [], blocked: [], env: [] };
			await this.fileService.writeFile(reportPath, VSBuffer.fromString(JSON.stringify(seed, undefined, '\t'))).catch(() => undefined);
			const lanePaths = lane === 'unit' ? paths.filter(path => prFileGroup(path) === 'tests') : paths.filter(path => prFileGroup(path) !== 'tests');
			const runInfo = { meta, reportPath: reportPath.fsPath, run, paths: lanePaths, worktree: previous, stacks: this.stacks(input), scope: this.options.scope, focus: focus?.get(lane) };
			prompts.push(lane === 'visual' ? buildVisualQaPrompt(runInfo, this.options.autoFix) : buildLanePrompt(lane, runInfo, this.options.autoFix));
		}
		await this.poll(this.view);
		const text = prompts.length === 1
			? prompts[0]
			: [
				`Verify pull request #${meta.number} in ${prompts.length} parts, one after another, each with its own report. Reuse one worktree for all of them.`,
				...prompts.map((prompt, index) => `\n---\n\n## Part ${index + 1}: ${laneSpec(lanes[index]).title}\n\n${prompt}`),
			].join('\n');
		await this.askWithSkill(text);
	}

	/** The API lane's requests file from an earlier run, when Run Again can replay it in Volt Client instead of asking the agent. */
	private replayFile(input: IPrTestsInput, lane: PrLaneId): string | undefined {
		if (lane !== 'api' || !input.folder) {
			return undefined;
		}
		const report = this.reportOf(input, 'api');
		return report?.kind === 'lane' && !prReportBusy(report) ? report.httpFile : undefined;
	}

	/** Run Again: the API lane replays its requests in Volt Client once the agent wrote them; every other lane asks the agent. */
	private rerun(input: IPrTestsInput, lane: Exclude<PrAgentLaneId, 'proof'>): Promise<void> {
		const report = this.reportOf(input, lane);
		return this.replayFile(input, lane) && report?.kind === 'lane' ? this.replayApi(input, report) : this.runLanes(input, [lane]);
	}

	/**
	 * Runs the API lane's `.http` file through Volt Client itself: it opens as a tab on the right
	 * and Volt Client sends every request (its environment, scripts and tests); each result lands in
	 * the lane's report as a case as it comes back. No agent turn.
	 */
	private async replayApi(input: IPrTestsInput, report: IPrLaneReport): Promise<void> {
		const dir = this.reportDirOf(input);
		const file = report.httpFile;
		if (!dir || !file || !input.folder) {
			return;
		}
		const uri = URI.file(file);
		const reportPath = URI.joinPath(dir, prReportFile('api'));
		const write = (next: IPrLaneReport) => this.fileService.writeFile(reportPath, VSBuffer.fromString(JSON.stringify(next, undefined, '\t'))).catch(() => undefined);
		const counts = (cases: readonly IPrCase[]) => ({ passed: cases.filter(item => item.status === 'pass').length, failed: cases.filter(item => item.status === 'fail').length, skipped: cases.filter(item => item.status === 'skip').length });
		const base: IPrLaneReport = { ...report, run: Date.now().toString(36), stage: 'run', note: localize('voltPrVerify.replaying', "Running the requests in Volt Client"), error: undefined, cases: [], counts: { passed: 0, failed: 0, skipped: 0 } };
		await write(base);
		await this.poll(this.view);
		// Volt Client on the right, as a tab: the requests show there as they are sent.
		void this.commandService.executeCommand('volt.http.openRequest', uri);
		const cases: IPrCase[] = [];
		try {
			const summary = await this.httpCollections.run(uri, {
				root: URI.file(input.folder),
				environment: prEnvName(input.pr),
				onProgress: result => {
					cases.push(replayCase(result.name, result.path, result.exchange, file));
					void write({ ...base, cases: [...cases], counts: counts(cases) }).then(() => this.poll(this.view));
				},
			});
			const final = summary.results.map(result => replayCase(result.name, result.path, result.exchange, file));
			const done = counts(final);
			await write({
				...base,
				stage: 'done',
				note: undefined,
				cases: final,
				counts: done,
				summary: localize('voltPrVerify.replayed', "Volt Client ran {0} requests: {1} passed, {2} failed.", final.length, done.passed, done.failed),
			});
		} catch (err) {
			await write({ ...base, stage: 'failed', note: undefined, cases, counts: counts(cases), error: localize('voltPrVerify.replayFailed', "Volt Client could not run {0}: {1}", file, toErrorMessage(err)) });
		}
		await this.poll(this.view);
	}

	/** `.git/volt-verify/pr-<n>/` of the clone; a clone that is itself a worktree uses its main `.git`. */
	private async ensureReportDir(input: IPrTestsInput): Promise<URI | undefined> {
		const folder = input.folder;
		if (!folder) {
			return undefined;
		}
		const key = `${folder}#${input.pr.number}`;
		const known = reportDirs.get(key);
		if (known) {
			return known;
		}
		const dotGit = URI.joinPath(URI.file(folder), '.git');
		let gitDir = dotGit;
		try {
			const stat = await this.fileService.stat(dotGit);
			if (stat.isFile) {
				const text = (await this.fileService.readFile(dotGit)).value.toString();
				const match = /^gitdir:\s*(.+)$/m.exec(text);
				if (match) {
					const target = match[1].trim();
					const linked = target.startsWith('/') ? URI.file(target) : URI.joinPath(URI.file(folder), target);
					// `<main>/.git/worktrees/<name>`: the shared folder is two levels up.
					gitDir = /\/worktrees\/[^/]+\/?$/.test(linked.path) ? URI.joinPath(linked, '..', '..') : linked;
				}
			}
		} catch {
			return undefined;
		}
		const dir = URI.joinPath(gitDir, 'volt-verify', `pr-${input.pr.number}`);
		reportDirs.set(key, dir);
		return dir;
	}

	private reportDirOf(input: IPrTestsInput): URI | undefined {
		return input.folder ? reportDirs.get(`${input.folder}#${input.pr.number}`) : undefined;
	}

	private reportOf(input: IPrTestsInput, lane: PrAgentLaneId): PrReport | undefined {
		const dir = this.reportDirOf(input);
		return dir ? reports.get(URI.joinPath(dir, prReportFile(lane)).toString())?.report : undefined;
	}

	private async openReport(input: IPrTestsInput, lane: PrAgentLaneId): Promise<void> {
		const dir = this.reportDirOf(input);
		if (dir) {
			await this.openerService.open(URI.joinPath(dir, prReportFile(lane)), { fromUserGesture: true });
		}
	}

	/** Reads the reports that changed, captures what they ask for, then redraws only what they show. */
	private async poll(view: IView | undefined): Promise<void> {
		if (!view || this.view !== view) {
			return;
		}
		const dir = await this.ensureReportDir(view.input);
		if (!dir || this.view !== view) {
			return;
		}
		const changed = new Set<PrAgentLaneId>();
		await Promise.all(PR_AGENT_LANES.map(async lane => {
			const uri = URI.joinPath(dir, prReportFile(lane));
			const key = uri.toString();
			try {
				const stat = await this.fileService.stat(uri);
				const known = reports.get(key);
				if (known && known.mtime === stat.mtime) {
					return;
				}
				const report = parsePrReport((await this.fileService.readFile(uri)).value.toString(), lane);
				if (report) {
					reports.set(key, { mtime: stat.mtime, report });
					changed.add(lane);
				}
			} catch {
				if (reports.delete(key)) {
					changed.add(lane);
				}
			}
		}));
		// The PR's Tests tab and its list row show a run going; once this tab is closed, its reports are checked from there.
		setPrTestsRunning(view.input.pr.key, PR_AGENT_LANES.some(lane => prReportBusy(this.reportOf(view.input, lane))), () => reportsBusy(this.fileService, dir));
		const reviewUri = this.reviewUri(view.input);
		if (reviewUri && !reviews.has(reviewUri.toString())) {
			try {
				const stored = JSON.parse((await this.fileService.readFile(reviewUri)).value.toString());
				if (stored && typeof stored.run === 'string' && stored.items && typeof stored.items === 'object') {
					reviews.set(reviewUri.toString(), stored);
					changed.add('proof');
				}
			} catch {
				reviews.set(reviewUri.toString(), { run: '', items: {} });
			}
		}
		if (this.view !== view) {
			return;
		}
		if (changed.size) {
			this.drawHead();
			this.refreshLanes();
			const lane = this.selected(view.input).lane;
			if (lane && lane !== 'ci' && lane !== 'plan' && lane !== 'agent' && changed.has(lane)) {
				this.drawDetail();
			}
		}
		const visual = this.reportOf(view.input, 'visual');
		if (visual?.kind === 'visual') {
			void this.visualWhenReady(view.input, visual);
		}
		const proof = this.reportOf(view.input, 'proof');
		if (proof?.kind === 'proof') {
			const before = this.captured.size;
			await this.captureProofs(view.input, proof);
			if (this.captured.size !== before && this.view === view && this.selected(view.input).lane === 'proof') {
				this.drawDetail();
			}
		}
	}

	//#endregion

	//#region Screens

	private shotUri(input: IPrTestsInput, run: string, kind: 'before' | 'after', viewport: PrViewportId): URI | undefined {
		const dir = this.reportDirOf(input);
		return dir ? URI.joinPath(dir, 'shots', `${run.replace(/[^\w.-]/g, '_')}-${kind}-${viewport}.jpg`) : undefined;
	}

	private markerUri(input: IPrTestsInput, run: string, kind: 'before' | 'after'): URI | undefined {
		const dir = this.reportDirOf(input);
		return dir ? URI.joinPath(dir, 'shots', `${run.replace(/[^\w.-]/g, '_')}-${kind}.json`) : undefined;
	}

	/**
	 * Captures the screens the critics judge once the app serves (before), and again once fixes
	 * land (after), in the review chat's own browser tab: its calls run one at a time with the
	 * agent's, and each capture puts the viewport back.
	 */
	private async visualWhenReady(input: IPrTestsInput, report: IPrVisualReport): Promise<void> {
		if (!report.url || !this.host.reviewSession()) {
			return;
		}
		if (['critique', 'merge', 'fix', 'done'].includes(report.stage)) {
			const marker = this.markerUri(input, report.run, 'before');
			if (marker && !await this.fileService.exists(marker)) {
				await this.captureVisual(input, report, 'before');
			}
		}
		const fixed = report.findings.filter(finding => finding.status === 'fixed').map(finding => finding.id).sort((a, b) => a - b);
		if (fixed.length && !report.findings.some(finding => finding.status === 'fixing')) {
			const marker = this.markerUri(input, report.run, 'after');
			let done: number[] = [];
			if (marker && await this.fileService.exists(marker)) {
				try {
					done = JSON.parse((await this.fileService.readFile(marker)).value.toString()).fixed ?? [];
				} catch {
					done = [];
				}
			}
			if (fixed.join(',') !== done.join(',')) {
				await this.captureVisual(input, report, 'after', fixed);
			}
		}
	}

	private async captureVisual(input: IPrTestsInput, report: IPrVisualReport, kind: 'before' | 'after', fixed?: readonly number[]): Promise<void> {
		const marker = this.markerUri(input, report.run, kind);
		const key = `${report.run}:${kind}`;
		if (!report.url || !marker || this.capturing.has(key)) {
			return;
		}
		this.capturing.add(key);
		try {
			for (const viewport of PR_VIEWPORTS) {
				const image = await this.captureOne(report.url, viewport.width, viewport.height, false);
				const file = this.shotUri(input, report.run, kind, viewport.id);
				if (image && file) {
					await this.fileService.writeFile(file, image);
				}
			}
			await this.fileService.writeFile(marker, VSBuffer.fromString(JSON.stringify({ at: Date.now(), fixed: fixed ?? [] })));
		} finally {
			this.capturing.delete(key);
		}
		if (this.view?.input.pr.key === input.pr.key && this.selected(input).lane === 'visual') {
			if (kind === 'after') {
				this.select(input, { shots: 'after' });
			}
			this.drawDetail();
		}
	}

	/** One screenshot of `url` at this viewport, in the review chat's browser tab. */
	private async captureOne(url: string, width: number, height: number, fullPage: boolean | undefined): Promise<VSBuffer | undefined> {
		const sessionId = this.host.reviewSession();
		if (!sessionId) {
			return undefined;
		}
		const browse = (tool: string, args: Record<string, unknown>) => this.commandService.executeCommand<IVoltHostToolResult>(AUTOMATE_BROWSER_COMMAND_ID, sessionId, tool, args).catch(err => ({ error: toErrorMessage(err) }));
		const current = await this.commandService.executeCommand<string | undefined>(BROWSER_PAGE_URL_COMMAND_ID, sessionId).catch(() => undefined);
		if (current !== url) {
			const opened = await browse('browser_navigate', { url });
			if (!opened || opened.error) {
				return undefined;
			}
		}
		let shot: IVoltHostToolResult | undefined;
		if (fullPage) {
			await browse('browser_resize', { width, height });
			shot = await browse('browser_screenshot', { full_page: true, max_side: 2400 });
			await browse('browser_resize', { reset: true });
		} else {
			shot = await browse('browser_screenshot', { widths: [width], height, max_side: 1600 });
		}
		const match = shot?.image ? /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(shot.image) : null;
		return match ? decodeBase64(match[1]) : undefined;
	}

	private async mediaUrl(file: URI): Promise<string | undefined> {
		try {
			const stat = await this.fileService.stat(file);
			const key = `${file.toString()}#${stat.mtime}`;
			const known = this.media.get(key);
			if (known) {
				return known;
			}
			const bytes = (await this.fileService.readFile(file)).value.buffer;
			if (this.disposed) {
				return undefined;
			}
			for (const [other, url] of this.media) {
				if (other.startsWith(`${file.toString()}#`)) {
					URL.revokeObjectURL(url);
					this.media.delete(other);
				}
			}
			const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeOf(file.path) }));
			this.media.set(key, url);
			return url;
		} catch {
			return undefined;
		}
	}

	//#endregion

	//#region Testing Map

	private generateMap(input: IPrTestsInput): void {
		const files = input.files;
		if (!files || testMaps.get(input.key)?.kind === 'loading') {
			return;
		}
		const key = input.key;
		testMaps.delete(key);
		testMaps.set(key, { kind: 'loading' });
		while (testMaps.size > MAX_MAPS) {
			testMaps.delete(testMaps.keys().next().value!);
		}
		const paths = files.map(file => file.path);
		const root = input.folder ? repoRoots.get(input.folder) ?? undefined : undefined;
		const commands = detectPrTestCommands(root, paths).map(command => command.command);
		const prompt = buildPrTestMapPrompt(metaOf(input.pr), files.map(file => ({
			path: file.path,
			additions: file.additions,
			deletions: file.deletions,
			status: statusOf(file),
			group: prFileGroup(file.path),
			patch: file.patch,
		})), commands);
		this.drawDetail();
		this.host.generate(prompt, PR_TESTS_SYSTEM_PROMPT).then(text => {
			const map = parsePrTestMap(text, paths);
			testMaps.set(key, map ? { kind: 'ready', map } : { kind: 'error', message: localize('voltPrVerify.mapUnreadable', "The model's answer held no Testing Map. Try again, or pick another model.") });
		}, error => {
			testMaps.set(key, { kind: 'error', message: toErrorMessage(error) });
		}).finally(() => {
			if (!this.disposed) {
				this.drawDetail();
			}
		});
	}

	//#endregion

	//#region Repository

	/** The clone's root files: read once per folder, then the strategy draws again. */
	private repoRoot(folder: string): IPrRepoRoot | null | undefined {
		if (repoRoots.has(folder)) {
			return repoRoots.get(folder);
		}
		repoRoots.set(folder, undefined);
		void this.readRepoRoot(folder).then(root => {
			repoRoots.set(folder, root);
			if (!this.disposed && this.view) {
				this.drawHead();
				this.refreshLanes();
			}
		});
		return undefined;
	}

	private async readRepoRoot(folder: string): Promise<IPrRepoRoot | null> {
		try {
			const uri = URI.file(folder);
			const stat = await this.fileService.resolve(uri);
			const names = new Set((stat.children ?? []).map(child => child.name));
			const contents: { [name: string]: string | undefined } = {};
			await Promise.all(PR_TEST_MARKER_CONTENTS.filter(name => names.has(name)).map(async name => {
				try {
					contents[name] = (await this.fileService.readFile(URI.joinPath(uri, name), { limits: { size: MAX_MARKER_BYTES } })).value.toString();
				} catch {
					// too large or unreadable: detection goes on without it
				}
			}));
			return { names, contents };
		} catch {
			return null;
		}
	}

	//#endregion
}

/**
 * One Volt Client send as an API case: its tests decide when it has any; otherwise a send that
 * failed, or answered 4xx/5xx without its name naming that status ("rejects with 401"), fails.
 */
function replayCase(name: string, path: readonly string[], exchange: IHttpExchange, file: string): IPrCase {
	const status = exchange.response?.status;
	const tests = exchange.tests ?? [];
	const failedTests = tests.filter(test => !test.passed && !test.skipped);
	const label = name || path.join(' / ') || `${exchange.method} ${exchange.url}`;
	const expected = status !== undefined && new RegExp(`\\b${status}\\b`).test(label);
	const failed = !!exchange.error || !!exchange.scriptError || failedTests.length > 0 || (!tests.length && (status === undefined || (status >= 400 && !expected)));
	const detail = exchange.error
		?? exchange.scriptError
		?? (failedTests.length ? failedTests.map(test => `${test.name}: ${test.error ?? 'failed'}`).join(' · ') : undefined)
		?? [`${exchange.method} ${status ?? '---'}`, tests.length ? localize('voltPrVerify.replayTests', "{0}/{1} tests", tests.length - failedTests.length, tests.length) : undefined].filter(Boolean).join(' · ');
	return {
		name: label,
		status: failed ? 'fail' : 'pass',
		detail,
		file,
		line: exchange.source?.line,
		ms: exchange.response?.durationMs,
	};
}

function caseOrder(item: IPrCase): number {
	return item.status === 'fail' && !item.fixed ? 0 : item.fixed ? 1 : item.status === 'skip' ? 2 : 3;
}
