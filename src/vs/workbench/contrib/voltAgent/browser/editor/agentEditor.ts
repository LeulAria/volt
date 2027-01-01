/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentEditor.css';
import '../media/agentComposerInput.css';
import { findLast, findLastIdx } from '../../../../../base/common/arraysFind.js';
import { $, addDisposableListener, append, Dimension, DragAndDropObserver, getWindow, isHTMLElement, isSVGElement, runAtThisOrScheduleAtNextAnimationFrame, scheduleAtNextAnimationFrame, scheduleAtNextAnimationFrameLate } from '../../../../../base/browser/dom.js';
import { isMacintosh, isWeb, isWindows } from '../../../../../base/common/platform.js';
import { Schemas } from '../../../../../base/common/network.js';
import { SET_IDE_LAYOUT_MODE_COMMAND_ID } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { isVideoEditorResource, VideoEditorInput } from '../mediaInspect/videoEditorInput.js';
import type { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../base/browser/ui/contextview/contextview.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { describeSystemService, type ISandboxDenial } from '../../../../../platform/voltSandbox/common/sandboxDenials.js';
import { IVoltSandboxSettings, sandboxWorkspaceRoots, withAllowedDomain, withWritableRoot } from '../../../../../platform/voltSandbox/common/sandboxPolicy.js';
import { folderGrantError } from '../../../../../platform/voltSandbox/common/sandboxInheritance.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { isSandboxRefusedMessage, sandboxRefusedReason } from '../../../../services/voltRuntime/common/access/sandboxRefusal.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DeferredPromise, disposableTimeout, raceTimeout, RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { presentContextViewAsSheet } from '../../../../../base/browser/ui/voltMobile/voltContextSheet.js';
import { basename, dirname, isAbsolute } from '../../../../../base/common/path.js';
import { isEqual, joinPath } from '../../../../../base/common/resources.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorExtensionsRegistry } from '../../../../../editor/browser/editorExtensions.js';
import { MarkdownRenderer } from '../blocks/voltMarkdownRenderer.js';
import { preloadMarkdownExtras } from '../blocks/agentMarkdown.js';
import { createDiagramViewer, diagramKind } from '../blocks/agentMermaid.js';
import { createMessageCopyIcon } from '../blocks/agentCodeBlock.js';
import { AgentChatBackdrop } from '../chat/agentChatBackground.js';
import { IAgentChatForkService } from '../orchestration/agentChatFork.js';
import { buildTranscriptRows, hasSignInNotice, ITranscriptSteer, TranscriptRow, withoutFailureNotice } from '../chrome/agentTranscript.js';
import { fallbackSubagentView, ITranscriptHost, LiveTranscript, renderTranscript, tickElapsed } from '../chrome/agentTranscriptView.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { mark } from '../../../../../base/common/performance.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { isWindowSnapshotShown, readSnapshotInput, removeWindowSnapshot } from '../../../../../platform/voltWindowSnapshot/browser/windowSnapshotPaint.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { DropIntoEditorController } from '../../../../../editor/contrib/dropOrPasteInto/browser/dropIntoEditorController.js';
import { InlineCompletionsController } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { IComposerPredictionContext, registerComposerContext } from '../../../../services/voltRuntime/common/prediction/composerContext.js';
import { IVoltPredictionService } from '../../../../services/voltRuntime/common/prediction.js';
import { IEditorOptions as ICodeEditorOptions } from '../../../../../editor/common/config/editorOptions.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../../editor/common/config/fontInfo.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ScrollType } from '../../../../../editor/common/editorCommon.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextResourceConfigurationService } from '../../../../../editor/common/services/textResourceConfiguration.js';
import { deepClone } from '../../../../../base/common/objects.js';
import { isObject } from '../../../../../base/common/types.js';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { Mimes } from '../../../../../base/common/mime.js';
import { localize } from '../../../../../nls.js';
import { CodeDataTransfers } from '../../../../../platform/dnd/browser/dnd.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { WORKSPACE_SNAPSHOT_COMMAND_ID } from '../../../../services/voltRuntime/common/harness/workspaceContext.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ACCESS_MODE_OPTIONS } from '../../../../services/voltRuntime/common/access/accessModes.js';
import { normalizeVoltMode, VoltMode } from '../../../../services/voltRuntime/common/modes.js';
import { IAgentRuntimeService, type IVoltCompactionPlan } from '../../../../services/voltRuntime/common/runtime.js';
import { isLiveTaskState, requestCaps } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { readableModelLabel } from '../../../../services/voltRuntime/common/models/modelMeta.js';
import { IAgentOrchestratorService, IOrchPrompt, IOrchQueueItem, IOrchSubmitResult, OrchDelivery, OrchEvent, readOrchLimits } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IVoltOptimisticService } from '../../../../services/voltRuntime/common/optimistic/voltOptimistic.js';
import { AgentQueueOverlay } from '../../common/agentQueueOverlay.js';
import { IAgentPromptHostOptions, IAgentThreadSourceHost, stashTurnDisplay } from '../orchestration/agentTurnHost.js';
import { peekTurnDisplay } from '../orchestration/agentTurnDisplays.js';
import { IAgentSubagentChatService } from '../orchestration/agentSubagentChats.js';
import { IAgentTaskMetaService } from '../jobs/agentTaskMeta.js';
import { IAgentTaskDelegationService } from '../jobs/agentTaskDelegation.js';
import { layerTasksCard } from '../composer/agentTasksModel.js';
import { AgentHistoryCodec, readActivityImage, resolveActivityImage } from '../history/agentHistoryCodec.js';
import { agentRow, dockModel, formatElapsed as formatOrchElapsed, isMultitaskTask } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { orchTasksOf } from '../../../../services/voltRuntime/common/orchestration/orchestratorQueries.js';
import { jobWakeEnd } from '../../../../services/voltRuntime/common/jobs/jobWatch.js';
import { harnessSubagentChatId, harnessTaskOfChat, isHarnessSubagentChatId } from '../../../../services/voltRuntime/common/orchestration/harnessSubagents.js';
import { createReportStackIcon, isLiveSubagentState, isResumableSubagent, isRetryableSubagentState, ISubagentCounts, ISubagentView, renderCursorSubagentRow, resumeSubagentTask, retryHarnessSubagent, subagentCounts, subagentCountsLabel, subagentStateIcon, subagentView } from '../chrome/agentSubagents.js';
import type { IVoltSendRequest } from '../../../../services/voltRuntime/common/session.js';
import { type IAgentQuestionResponse, questionResponseText } from '../../../../services/voltRuntime/common/questions.js';
import { AgentSessionStatus, IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { agentRunOnStorageKey, IAgentWorktreeService, normalizeAgentRunOn, runOnForPrompt } from '../../../../services/voltRuntime/common/git/agentWorktree.js';
import { IWorkspaceMoveSpec } from '../../../../services/voltRuntime/common/git/workspaceMove.js';
import { parseWorktreeList } from '../../../../services/voltRuntime/common/orchestration/agentThreadTools.js';
import { showAgentMoveMenu } from '../orchestration/agentMoveMenu.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IVoltProject, IVoltProjectsService, VoltProjectCommands } from '../../../voltProjects/common/projects.js';
import { createAccessIcon, createVoltGuardIcon, createWarningIcon } from '../chrome/accessIcons.js';
import { AgentAccessPicker } from '../context/agentAccessPicker.js';
import { AgentTerminalChips } from '../terminals/agentTerminalChips.js';
import { AgentWatchedTaskCard } from '../terminals/agentWatchedTaskCard.js';
import { AgentIdeCard } from '../ide/agentIdeCard.js';
import { IAgentTerminalsService } from '../terminals/agentTerminals.js';
import { mountAgentQuickOpenActions } from '../chrome/agentViewSidebars.js';
import { agentMessagePlainText, formatContextTokens, IContextUsageInput, resolveModelContextWindow } from '../context/agentContextUsage.js';
import { AgentContextUsageView, type IAgentCompactState, type IAgentStatusBranch } from '../context/agentContextUsageView.js';
import { setAgentContextReading } from '../context/agentContextMeter.js';
import { AgentBudgetCard } from '../context/agentBudgetCard.js';
import { AgentChatBudget } from '../context/agentChatBudget.js';
import { AgentModelPicker, type IModelOption } from '../picker/agentModelPicker.js';
import { cliLoginForNotice } from '../../../../services/voltRuntime/browser/agents/cliAgents.js';
import { createBrandIcon, providerFamilyLabel } from '../../../../services/voltRuntime/browser/providers/providerBrands.js';
import { IAgentCloudTasksService } from '../../../../services/voltRuntime/browser/cloud/agentCloudTasksService.js';
import { AgentCloudTaskMenu } from '../cloud/agentCloudTaskMenu.js';
import { CLOUD_AUTO, cloudAgentForFamily, cloudMachineStorageKey, cloudTaskHasResult, normalizeCloudMachine } from '../../../../services/voltRuntime/common/cloud/cloudTasks.js';
import { VOLT_CLOUD_RUN_PROMPT_COMMAND_ID } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { splitModelDisplayName } from '../../../../services/voltRuntime/common/models/modelOptions.js';
import { IAgentCustomizeService, IAgentSlashItem } from '../customize/agentCustomizeService.js';
import { AgentSkillHoverCard } from '../composer/agentSkillHoverCard.js';
import { IAgentRunGroupService, IRunGroupModel, validateRunSelection } from '../../../../services/voltRuntime/common/runGroups/runGroups.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltMemoryService, MEMORY_BODY_LIMIT, memoryDescriptionFromReply } from '../../../../services/voltRuntime/common/memory/voltMemory.js';
import { OPEN_RUN_GROUP_COMMAND_ID } from '../runGroups/agentRunGroupCommands.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../voltSettings/browser/voltSettingsEditorInput.js';
import { IVoltTrustService } from '../../../../services/voltTrust/common/voltTrust.js';
import { renderSandboxDenialCard } from './sandboxDenialCard.js';
import { voltButtonClasses } from '../chrome/voltButton.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ISearchService } from '../../../../services/search/common/search.js';
import { searchFilesAndFolders } from '../../../search/browser/searchFilesAndFolders.js';
import { AGENT_EDITOR_LINE_NUMBERS_SETTING, AgentEditorInput, NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID, OPEN_AGENT_SIDE_PANEL_COMMAND_ID } from './agentEditorInput.js';
import { OPEN_CONNECTED_AGENTS_COMMAND_ID } from '../orchestration/agentExternalCaller.js';
import { createAgentTitleActionViewItem } from './agentTitleActions.js';
import { hasUserInput, watchForUserInput } from './agentUserInput.js';
import { intentWantsPrewarm, openPrewarmDelay, PREWARM_INTENT_GAP_MS, PREWARM_ON_OPEN_MS } from './agentPrewarmIntent.js';
import { IAction } from '../../../../../base/common/actions.js';
import { IActionViewItem } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { IBaseActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { getSimpleCodeEditorWidgetOptions } from '../../../codeEditor/browser/simpleEditorOptions.js';
import { IVoltBrowserComments, REVEAL_BROWSER_ELEMENT_COMMAND_ID, revealBrowserElementOnHover } from '../preview/browserCommentStore.js';
import { REVEAL_VOLT_PART_COMMAND_ID, voltPartIdFromContext } from '../../../voltCustomize/common/voltCustomizeContext.js';
import { extractHttpUrl, extractLocalPreviewUrl, sanitizeBrowserUrl } from '../preview/localPreview.js';
import { completeStreamingBlocks } from './agentSessionController.js';
import { AgentSurfaceHost, agentSideChatParents } from '../workspace/agentSurfaceHost.js';
import { nativeScrollerTakesWheel, prefersReducedMotion, ThreadFollow } from './agentThreadScroll.js';
import { openAgentPanel } from '../workspace/agentPanels.js';
import { AgentPhoneChip } from '../composer/agentPhoneChip.js';
import { AgentComposerChips, shouldOfferScrollToBottom } from '../composer/agentComposerChips.js';
import { AgentPendingChanges, MINI_FILE_DIFF_VIEWER_ENABLED } from '../composer/agentPendingChanges.js';
import { FRESH_TEXT_CLASS, FRESH_TEXT_STEP_MS, FreshTextTracker, settleFreshText } from '../chrome/agentFreshText.js';
import { stepAnimationsLate } from '../chrome/agentLateAnimations.js';
import { reconcileChildren, TranscriptReuse } from '../chrome/agentTranscriptReuse.js';
import { IAgentPendingFile } from '../review/agentEditsService.js';
import { AgentCaretRest } from '../composer/agentCaretRest.js';
import { AgentComposerLists } from '../composer/agentComposerLists.js';
import { renderInlineMarkdown } from '../composer/agentInlineMarkdown.js';
import { fillBrandLink, splitTextLinks } from '../blocks/agentLinkLogos.js';
import { AgentPromptHistoryNavigator, IAgentPromptHistoryEntry, readStoredPrompts, rememberPrompt } from '../composer/agentPromptHistory.js';
import { AGENT_PROMPT_HISTORY_SETTING } from '../../common/agentComposerSettings.js';
import { AGENT_READ_ALOUD_SPEED_SETTING, AGENT_READ_ALOUD_VOICE_SETTING, clampReadAloudSpeed, speakableMarkdown } from '../../common/agentReadAloud.js';
import { agentReadAloud, canReadAloud, readAloudSource, readAloudVoices } from '../chat/agentReadAloud.js';
import { IVoltLocalVoiceService } from '../../../../../platform/voltLocalVoice/common/voltLocalVoice.js';
import { AGENT_TOOL_DENSITY_SETTING, readToolDensity } from '../../common/agentAppearanceSettings.js';
import { AgentComposerQueue, IAgentComposerQueueState, IAgentQueueEditContent, IAgentQueueEditSurface, IAgentQueueHost, queueRowActions, QueuePause } from '../composer/agentComposerQueue.js';
import { AgentTasksCard } from '../composer/agentTasksCard.js';
import { chatsFromDrop, draggedChats, isChatDrag } from '../home/agentChatSelection.js';
import { IAgentPinnedRulesService } from '../audit/agentPinnedRules.js';
import { renderTurnAuditCard } from '../audit/agentTurnAuditCard.js';
import { auditTurn, isEmptyAudit, ITurnAudit } from '../../../../services/voltRuntime/common/audit/turnAudit.js';
import { pinnedRulesKey } from '../../../../services/voltRuntime/common/audit/pinnedRules.js';
import { AGENT_TURN_AUDIT_SETTING } from '../../common/agentAuditSettings.js';
import { AgentJobWaitRows } from '../jobs/agentJobWaitRows.js';
import { AgentWaitingChip } from '../jobs/agentWaitingChip.js';
import { AgentStandingOrderRows } from '../automations/agentStandingOrderRows.js';
import { AgentQuestionTray } from '../composer/agentQuestionTray.js';
import { AgentComposerTraySlot } from '../composer/agentComposerTraySlot.js';
import { AgentThreadCards } from '../chrome/agentThreadCards.js';
import { OPEN_VOICE_CALL_TRANSCRIPT_COMMAND_ID, START_VOICE_CHAT_COMMAND_ID, VOICE_CHAT_ENABLED_SETTING, VOICE_CHAT_FEATURE_ID, VoiceChatActiveContext } from '../../../voltVoiceChat/common/voltVoiceChat.js';
import { COMMIT_REVIEW_FEATURE_ID, ICommitReviewModule } from '../../../voltCommitReview/common/voltCommitReview.js';
import { IVoltFeatureModule, IVoltFeatureModuleService } from '../../../voltCustomize/browser/voltFeatureModules.js';
import { AgentWorktreeSetupCard } from '../composer/agentWorktreeSetupCard.js';
import { AgentMcpApprovalCard } from '../composer/agentMcpApprovalCard.js';
import { AgentLimitChip } from '../composer/agentLimitChip.js';
import { AgentVoiceDictation } from '../composer/agentVoiceDictation.js';
import { AgentDictationText } from '../composer/agentDictationText.js';
import { PLANS_FOLDER, planDocument, planFileName } from '../../../../services/voltRuntime/common/plans.js';
import { AgentVoiceVisuals } from '../composer/agentVoiceVisuals.js';
import { IAgentWorktreeSetupService } from '../../../../services/voltRuntime/common/git/worktreeSetupPlan.js';
import { COMPACT_CHIP_THRESHOLD_SETTING, COMPACT_OLD_THREADS_SETTING, shouldCompactBeforeSend, shouldOfferCompactChip } from '../../../../services/voltRuntime/common/compaction.js';
import type { IVoltEvent } from '../../../../services/voltRuntime/common/events.js';
import { showHostToolDetail } from '../chrome/agentHostToolDetail.js';
import { agentEmptyComposerChips } from '../composer/agentSuggestChips.js';
import { createHomeAutomationsIcon, createHomeNewChatIcon, createQueueEditIcon } from '../home/agentHomeIcons.js';
import { AgentLandingChrome } from '../home/agentLandingChrome.js';
import { AgentLandingRecents } from '../home/agentLandingRecents.js';
import { IAgentThreadLifecycleService, needsBringBack } from '../home/agentThreadLifecycle.js';
import { AgentThreadSelectionActions } from './agentThreadSelectionActions.js';
import { clipForPrediction, clipPiecesForPrediction, composerDraftShape, lastLines } from './agentComposerDraft.js';
import { ICitationSource, ICitationTarget, registerCitationTarget, revealCitation, revealCitationInChats } from './agentCitationSource.js';
import { citationLabel, IAgentCitation } from '../composer/agentCitation.js';
import { formatAgentSwitch, takeAgentSwitchStart } from './agentSwitchTiming.js';
import { readFirstScreen, wasEmptyChat } from './agentFirstScreen.js';
import { setShownAgentChat, shownAgentChat } from './agentShownChat.js';
import { clearAgentChatSending, markAgentChatSending } from './agentSendingChats.js';
import { deferredHeadStart } from './agentThreadWindow.js';
import { AgentTurnNav, IAgentTurnNavTurn, turnNavPreview } from './agentTurnNav.js';
import { IAgentSessionChangesService } from '../review/agentSessionChangesService.js';
import { AgentChangesScope, agentTurnScope, messageFileChangesSignature } from '../review/agentSessionChanges.js';
import { adoptProjectForUnstartedSession, agentSessionNeedsScratch, attachSessionToProject } from '../workspace/agentShell.js';
import { AgentScratchFolders } from '../workspace/agentScratchProject.js';
import { isAgentPaletteKey } from './agentCommandPalette.js';
import { SHOW_AGENT_COMMANDS_COMMAND_ID } from './agentSessionCommands.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { AgentFindWidget, CONTEXT_IN_AGENT_INPUT, IAgentFindHost } from './agentFindWidget.js';
import { copyVoltLink, voltLinkPath } from '../links/voltLinkActions.js';
import { IAgentTurnReveal, onDidRequestAgentTurnReveal, takeAgentTurnReveal } from '../search/agentTurnReveal.js';
import { AgentScrollMemory } from './agentScrollMemory.js';
import { AgentThreadView } from './agentThreadView.js';
import { InputFirstGate, STREAM_FRAME_RESERVE_MS, TextFrameClock } from './agentInputFirst.js';
import { AgentTooltip, setAgentTooltip, setIconButtonTooltip } from '../chrome/agentTooltip.js';
import { renderHandoffDivider } from '../chrome/agentHandoffDivider.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { AgentPullRequestMentionCards } from '../pullRequests/agentPullRequestHoverCard.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { pullRequestOpenTarget } from '../composer/agentPullRequestMentions.js';
import { NEW_AUTOMATION_COMMAND_ID, OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { createModeIcon, ModeIconId } from '../chrome/agentModeIcons.js';
import { createNotesIcon, showAgentPlusMenu } from '../composer/agentPlusMenu.js';
import { OPEN_NOTES_IN_TOOLS_COMMAND_ID, OPEN_PLAN_IN_NOTES_COMMAND_ID } from '../notes/notesInput.js';
import { IVoltMenuHandle, IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { AgentMentionController, IAgentDisplayMention, IAgentImagePayload, IAgentMediaReference, IAgentMentionHost, browserMentionColor, cloneDisplayMentions, mentionIconClasses, setComposerClipData, videoDetail } from '../composer/agentMentions.js';
import { placeMessageMentions } from '../composer/agentMentionImages.js';
import { attachmentUploadBytes, IUploadPhase, shouldShowUploading, UPLOAD_HANDED_OVER_MAX_MS, UPLOAD_SLOW_MS, uploadOutlastsHandOff, uploadPhaseEnded } from '../composer/agentUploadPhase.js';
import { AgentImageStrip, formatImageSize, IAgentImageStripItem, imageThumbClass } from '../composer/agentImageAttachments.js';
import { AgentImageViewer, showAgentImageViewer } from '../composer/agentImageViewer.js';
import { VIDEO_EXTENSIONS } from '../composer/agentVideoAttachments.js';
import { fileChipDetail, isTextAttachment } from '../composer/agentFileAttachments.js';
import { AgentAttachmentStore, IAgentPreparedAttachment } from '../composer/agentAttachmentStore.js';
import { AgentVideoViewer, showAgentVideoViewer } from '../composer/agentVideoViewer.js';
import { MentionCodePreview } from '../composer/mentionCodePreview.js';
import { dayjs } from '../chrome/dayjs.js';
import { createTableCopyIcon, flashCopyIconSuccess, renderAgentBlock, IBlockRenderContext } from '../blocks/agentBlockRenderers.js';
import type { IProofFrameComment } from '../proof/agentProofCard.js';
import { adoptVisualFrames, parkVisualFrames } from '../visuals/agentVisuals.js';
import { OPEN_CANVAS_COMMAND_ID } from '../visuals/canvas/canvasCard.js';
import { AgentSegment, IAgentActivityItem, IAgentCompaction, IPlanBlock, isCompactCommand, SupervisionKind } from '../blocks/agentBlocks.js';
import { composerTasks, createdPlanPrompt, failureBody, failureSeverity, IAgentTodoStep, IRunEndTray, ITasksCard, ITasksCardItem, ITasksUpdatePending, ITurnFileChange, PLANNING_PHRASE, runEndTray, STATUS_ROTATE_MS, STATUS_SWAP_MS, streamingActivityLines, SupervisionAction, supervisionActions, supervisionTitle, TASKS_UPDATE_TIMEOUT_MS, todoChecklist, turnFileChanges } from '../chrome/agentTimeline.js';
import { AgentArtifactCard } from '../artifacts/agentArtifactCard.js';
import { EXPORT_DECK_POWERPOINT_COMMAND_ID, isPagePath, PLAY_PAGE_COMMAND_ID } from '../artifacts/agentPageActions.js';
import { IAgentArtifactService } from '../artifacts/agentArtifactService.js';
import { AgentTurnFilesTree, ITurnFilesMenuTarget } from './agentTurnFilesTree.js';
import { fitImageStripToOneRow } from './agentMessageImageRow.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../browser/labels.js';
import { chooseFileChangeDiffStyle } from '../../common/fileChangePreviewModel.js';
import type { IAgentRevertPreviewFile } from '../review/agentCheckpointService.js';
import { showAgentRevertPreview } from '../review/agentRevertPreview.js';
import { VOLT_FONT_FAMILY } from '../../common/agentTypography.js';
import { RUN_DEVICE_PICK_NOTE, runDeviceIntent } from '../../common/agentRunTargets.js';
import { IAgentRunService } from '../run/agentRunService.js';

/**
 * The Compact first chip shows from this fill on (setting `volt.agent.compactChipThreshold`), when
 * the meter turns amber: before Claude compacts on its own (about 83% of a 200K window), so the
 * user can pick the moment.
 */
const COMPACT_CHIP_PERCENT = 80;
/** How long the chip reads "Context compacted" before it goes. */
const COMPACT_DONE_MS = 2_500;
/** How long the Tasks card waits after the user's last move before it tells the agent the new order. */
const TASK_ORDER_NOTE_MS = 1_500;

/** A prompt the user sent opens an exchange (its card pins); a subagent report stays in the one above. */
function startsExchange(message: IAgentMessage): boolean {
	return message.kind === 'user' && message.origin !== 'notification';
}

function createSvgIcon(viewBox: string, pathD: string, extraClass?: string, stroke = false, strokeWidth = '1.5'): HTMLElement {
	const el = extraClass ? $(`span.volt-agent-svg-icon.${extraClass}`) : $('span.volt-agent-svg-icon');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', viewBox);
	const parts = viewBox.split(' ');
	svg.setAttribute('width', parts[2] || '24');
	svg.setAttribute('height', parts[3] || '24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', pathD);
	if (stroke) {
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', strokeWidth);
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
	} else {
		path.setAttribute('fill', 'currentColor');
	}
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

function createStopIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.stop');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 384 512');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M0 128c0-35.3 28.7-64 64-64h256c35.3 0 64 28.7 64 64v256c0 35.3-28.7 64-64 64H64c-35.3 0-64-28.7-64-64z');
	path.setAttribute('fill', 'currentColor');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

/** The "Start voice chat" glyph: six rounded bars on a 24px box, tallest third from the left. */
function createWaveformIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.waveform');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('fill', 'none');
	for (const d of ['M2 10v3', 'M6 6v11', 'M10 3v18', 'M14 8v7', 'M18 5v13', 'M22 10v3']) {
		const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		path.setAttribute('stroke', 'currentColor');
		// 1.8 on the 24px box draws 1.2px at 16px, the weight of the mic and send icons.
		path.setAttribute('stroke-width', '1.8');
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
		svg.appendChild(path);
	}
	el.appendChild(svg);
	return el;
}

/** A check, where Send's arrow sits: saves the queued message being edited. */
function createSaveEditIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.send.save-edit');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M5.5 12.5l4.5 4.5l8.5-9.5');
	path.setAttribute('fill', 'none');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '2');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

function createSendIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.send');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'm19.03 9.47l-6.145-6.145a1.26 1.26 0 0 0-1.77 0L4.97 9.47l1.06 1.06l5.22-5.22V21h1.5V5.31l5.22 5.22z');
	path.setAttribute('fill', 'currentColor');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.3');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

function isUnmodifiedEnter(e: IKeyboardEvent): boolean {
	return e.keyCode === KeyCode.Enter && !e.altKey && !e.metaKey && !e.ctrlKey;
}

/** Max monaco content height while editing a prior prompt. Extra lines scroll. */
const USER_EDIT_MAX_HEIGHT = 220;
/** A window that gets no frames (covered, minimized) goes on with a switch after this long. */
const SWITCH_FRAME_WAIT_MS = 50;
/**
 * Rendered threads kept for chats you switched away from, so switching back skips the rebuild.
 * Running chats are never closed, so with ten or more at work the user cycles through more chats
 * than the eight background panels: each would be evicted before its turn came round again.
 */
const MAX_STASHED_THREADS = 16;
/** Elements all parked threads may hold together; the least recently shown go first past it. */
const STASHED_ELEMENTS_BUDGET = 150_000;
/**
 * A thread parked this long is let go. A dozen of them hold about 100 MB, and drawing one again takes some
 * 30 ms more than showing it, so only those one is going back and forth between are worth keeping.
 */
const STASHED_THREAD_MAX_AGE_MS = 5 * 60_000;

/** Resolves after the next frame is painted: the next animation frame, then a task after it. */
function afterNextPaint(targetWindow: Window): Promise<void> {
	return new Promise(resolve => targetWindow.requestAnimationFrame(() => setTimeout(resolve, 0)));
}

/** On a machine with 4 GB or less, half as many parked threads and elements. */
function stashLimits(navigator: Navigator): { readonly threads: number; readonly elements: number } {
	const memory = (navigator as Navigator & { readonly deviceMemory?: number }).deviceMemory;
	return memory !== undefined && memory <= 4
		? { threads: MAX_STASHED_THREADS / 2, elements: STASHED_ELEMENTS_BUDGET / 2 }
		: { threads: MAX_STASHED_THREADS, elements: STASHED_ELEMENTS_BUDGET };
}
/**
 * A chat shown by a switch draws its last few exchanges at once. The ones above are drawn as the
 * reader scrolls toward them (or for find, an edit, a turn jump), never all in the background, so a
 * long chat costs the same to show, and to keep, as a short one.
 */
const HEAD_KEEP_EXCHANGES = 2;
/** Fewer exchanges than this above the kept ones are drawn at once. What the kept ones leave empty is filled right away (fillDrawnViewport). */
const HEAD_DEFER_MIN_EXCHANGES = 1;
/**
 * A chat following its end keeps at most this many exchanges drawn; past it the oldest go back to
 * the undrawn head (nodes and listeners freed), so a run that goes on for days stays a small DOM.
 */
const DRAWN_EXCHANGES_MAX = 40;
/** What a trim leaves drawn; the gap to the max keeps a running chat from trimming on every turn. */
const DRAWN_EXCHANGES_KEEP = 24;
/**
 * A frame's drawing time while the reader asked for the first message (Scroll Chat to Top): more
 * than the 12ms a scroll gets, as nothing else moves meanwhile, yet still about 30 frames a second.
 */
const HEAD_JUMP_FRAME_MS = 32;
/** Exchanges a chat parked by a switch keeps drawn while it follows its end. */
const STASHED_DRAWN_EXCHANGES = 12;
/** Shows the pane even if the first chat's history never finishes loading. */
const RESTORE_REVEAL_TIMEOUT_MS = 1500;
/**
 * The waits before the shown chat's history is read again after a read failed (the agent server dropped the
 * connection or was restarting): about half a minute in all, while the chat stays on screen.
 */
const HISTORY_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000];
/** An "ago" label older than this reads in hours or days, so the clock redoes it only every {@link AGO_OLD_SWEEP_MS}. */
const AGO_OLD_MS = 60 * 60_000;
const AGO_OLD_SWEEP_MS = 60_000;
/** The chat clock's pace while something on screen changes by the second (live counters), and otherwise ("ago" labels, in minutes). */
const CLOCK_FAST_MS = 1_000;
const CLOCK_SLOW_MS = 10_000;
/** How long the background picture's fade on a new chat's first send may run (420ms in agentChatBackground.css). */
const CHAT_BACKDROP_FADE_MS = 600;

/** The streaming reply as drawn: its turn element and the transcript that patches its rows. */
interface ILiveTurn {
	readonly message: IAgentAssistantMessage;
	readonly turn: HTMLElement;
	readonly transcript: LiveTranscript;
}

/** A chat's rendered thread, parked while another chat has the pane. */
interface IStashedThread {
	readonly input: AgentEditorInput;
	readonly messages: IAgentMessage[];
	/** Its transcript element, still in the scroller, hidden (`AgentThreadView.parkContent`): its layout is kept. */
	readonly content: HTMLElement;
	readonly settled: DisposableStore;
	readonly tail: DisposableStore;
	readonly tailExchange: HTMLElement | undefined;
	readonly tailTurns: Map<IAgentAssistantMessage, HTMLElement>;
	readonly tailFrom: number;
	readonly renderedCount: number;
	readonly settledMessages: readonly IAgentMessage[];
	/** The undrawn head as parked (see `headEnd`): scrolling up draws it as for a fresh switch. */
	readonly headEnd: number;
	readonly headExchanges: number;
	readonly headUsers: number;
	/** Cached rows of the parked tail; their listeners live with them. */
	readonly reuse: TranscriptReuse;
	/** Elements in `content`, counted against {@link STASHED_ELEMENTS_BUDGET}. */
	readonly elements: number;
	/** When it was parked, for {@link STASHED_THREAD_MAX_AGE_MS}. */
	readonly parkedAt: number;
	/** The chat changed while parked (a run kept going); its last exchange needs a redraw. */
	stale: boolean;
	readonly watch: DisposableStore;
}

function createPlusIcon(): HTMLElement {
	return createSvgIcon('0 0 14 14', 'M7 2.5v9M2.5 7h9', 'plus', true, '0.875');
}

function createOpenNewAgentIcon(): HTMLElement {
	return createStrokeIcon('open-new', [
		'M15 3h6v6',
		'M14 10l7-7',
		'M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5',
	]);
}

function createMicIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.mic');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 72 72');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('aria-hidden', 'true');
	const mic = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	mic.setAttribute('d', 'M52.251 34.646 57.501 34.727C57.339 45.515 49.239 54.134 38.625 55.352V65.354H33.375V55.331C22.128 53.927 14.499 43.826 14.499 34.688H19.749C19.749 42.05 26.439 50.252 36.045 50.252 45 50.252 52.119 43.397 52.251 34.646ZM35.999 6.646C41.699 6.646 46.337 11.284 46.337 16.981L46.307 34.654C46.307 40.351 41.684 44.989 35.999 44.989 30.302 44.989 25.664 40.351 25.664 34.654V16.981C25.664 11.284 30.302 6.646 35.999 6.646Z');
	mic.setAttribute('fill', 'currentColor');
	svg.appendChild(mic);
	el.appendChild(svg);
	return el;
}

/** Where the mic was drawn before the send button changed, so it can travel to where it is drawn after. */
interface IMicMotion {
	readonly rect: DOMRect;
	readonly color: string;
	/** The other toolbar buttons' left edges: they glide aside for the mic button instead of jumping. */
	readonly siblings: ReadonlyMap<Element, number>;
}

/** The mic slides out of the send button and the buttons beside it make room together. */
const MIC_MOTION: KeyframeAnimationOptions = { duration: 280, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };

function createChevronIcon(): HTMLElement {
	return createSvgIcon(
		'0 0 16 7',
		'M8 6.5a.47.47 0 0 1-.35-.15l-4.5-4.5c-.2-.2-.2-.51 0-.71s.51-.2.71 0l4.15 4.15l4.14-4.14c.2-.2.51-.2.71 0s.2.51 0 .71l-4.5 4.5c-.1.1-.23.15-.35.15Z',
		'chevron'
	);
}

function createExpandIcon(restored: boolean): HTMLElement {
	return createSvgIcon(
		'0 0 24 24',
		restored
			? 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7'
			: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
		'expand',
		true,
		'2',
	);
}

function createForkIcon(): HTMLElement {
	return createSvgIcon(
		'0 0 24 24',
		'M3 3L10.6575 9.80663C11.5114 10.5657 12 11.6537 12 12.7963V22M3 3V9M3 3H9M21 3L15 9M21 3V9M21 3H15',
		'fork',
		true,
		'1',
	);
}

function createStrokeIcon(extraClass: string, paths: readonly string[], strokeWidth = '1.5'): HTMLElement {
	const el = $(`span.volt-agent-svg-icon.${extraClass}`);
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of paths) {
		const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', strokeWidth);
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
		svg.appendChild(path);
	}
	el.appendChild(svg);
	return el;
}

/** How a chat embedded in another view (a pull request's Deep Dive and Test Agent) lays out its composer. */
export interface IAgentEditorEmbedLayout {
	/** The composer sits at the bottom with the started chat's footer under it, even before the first message (no centred landing). */
	readonly bottomComposer?: boolean;
	/** No project picker: the host decides where the chat works. */
	readonly hideProjectPicker?: boolean;
	/** No branch picker or branch pill: the host decides the branch. */
	readonly hideBranchPicker?: boolean;
	/** No tools strip (Quick Open Actions: files, terminal, browser, changes, run) on the chat's edge, and no room kept for it. */
	readonly hideToolsStrip?: boolean;
}

export interface IAgentUserMessage {
	kind: 'user';
	/** Turn id shared with the reply; also the key in durable history. */
	id?: string;
	text: string;
	agentText?: string;
	chips?: string[];
	mentions?: IAgentDisplayMention[];
	promptExpanded?: boolean;
	/** The mode the prompt ran in, so Try again repeats it even after the composer's mode changed. */
	mode?: string;
	/**
	 * Not typed by the user: `notification` is Volt waking the chat with its subagents' reports,
	 * `brief` is the task another chat delegated to this one. Drawn as a card, not a bubble.
	 */
	origin?: 'notification' | 'brief';
	/** `notification`: the subagent tasks whose reports it carries. */
	taskIds?: string[];
	/** The chat moved to another model before this turn: drawn as a "Context handoff" divider above it. */
	handoff?: { fromLabel?: string; toLabel: string; at: number; by: 'agent' | 'user'; reason?: string };
	/** What Volt handed the session that answered this turn (it had not seen the conversation, or missed turns of it). */
	contextHandoff?: IAgentContextHandoffInfo;
	/** Sent by a scheduled task, not typed now: drawn with a "Scheduled" divider above it. */
	scheduled?: { id: string; title: string; webhook?: boolean };
	/** Written by another chat's agent (a message, the task it launched, or a fork's first prompt): drawn with a "From" pill that opens that chat. */
	fromThread?: { id: string; title: string; kind: 'message' | 'launch' | 'fork' | 'merge' | 'continue' | 'voice'; external?: boolean };
}

/** A `context.handoff` as the transcript keeps it: the divider's numbers and the text that was sent. */
export type IAgentContextHandoffInfo = Omit<Extract<IVoltEvent, { type: 'context.handoff' }>, 'type'>;

export interface IAgentPromptDisplay {
	text: string;
	mentions?: IAgentDisplayMention[];
}

export interface IAgentDockTurn {
	kind: 'user' | 'agent';
	text: string;
	status?: string;
	streaming?: boolean;
}

export interface IAgentDockState {
	title: string;
	streaming: boolean;
	cancelled: boolean;
	status: string;
	startedAt?: number;
	endedAt?: number;
	durationMs?: number;
	turns: IAgentDockTurn[];
	/** While streaming: the step the agent is on ("Explored available tools") and how many came before it in its group. */
	activity?: { text: string; more: number };
}

/**
 * The browser dock's collapsed pill: the live step from the transcript ("Explored available
 * tools +2"), or the run's status when it is pinned ("Waiting for approval") or no step shows yet.
 */
function dockActivity(message: IAgentAssistantMessage, status: string): { text: string; more: number } {
	if (message.activity?.statusPinned) {
		return { text: status, more: 0 };
	}
	const rows = buildTranscriptRows(message.segments, message.text, true, message.steers);
	for (let i = rows.length - 1; i >= 0; i--) {
		const row = rows[i];
		if (row.kind === 'steps' && row.steps.length) {
			const step = row.steps[row.steps.length - 1];
			return { text: [step.action, step.detail].filter(Boolean).join(' '), more: row.steps.length - 1 };
		}
		if (row.kind === 'thought') {
			return { text: [row.step.action, row.step.detail].filter(Boolean).join(' '), more: 0 };
		}
		if (row.kind === 'markdown' && i === rows.length - 1) {
			break;
		}
	}
	return { text: status, more: 0 };
}

/** `/compact` with nothing else: sent by the Compact context chip, or typed alone. */
function isBareCompactCommand(message: IAgentUserMessage): boolean {
	return isCompactCommand(message.text) && message.text.trim() === '/compact' && !message.mentions?.length;
}

/** A reply whose only content is a context compaction (a `/compact` turn). */
function isCompactionOnlyReply(message: IAgentAssistantMessage): boolean {
	return message.segments.some(segment => segment.kind === 'compaction')
		&& message.segments.every(segment => segment.kind === 'compaction' || (segment.kind === 'text' && !segment.text.trim()));
}

export interface IAgentActivity {
	status: string;
	/** When set, the live line keeps this status instead of rotating back to "Thinking". */
	statusPinned?: boolean;
	expanded: boolean;
	streaming: boolean;
	items: IAgentActivityItem[];
	thinkingText?: string;
	shimmerStartedAt?: number;
	/** When the run last reported anything; a long silence reads "Taking longer than expected". */
	lastEventAt?: number;
}

export interface IAgentAssistantMessage {
	kind: 'agent';
	id?: string;
	title: string;
	steps: IAgentTodoStep[];
	/** When the agent last updated `steps` (a `plan` event, even an unchanged list): ends the Tasks card's "Updating tasks…" after a steer. */
	planAt?: number;
	changes?: string[];
	text?: string;
	segments: AgentSegment[];
	blockState: Record<string, { expanded: boolean }>;
	startedAt?: number;
	endedAt?: number;
	durationMs?: number;
	tokensIn?: number;
	tokensOut?: number;
	tokensCache?: number;
	tokensUsed?: number;
	tokensWindow?: number;
	/** `tokensUsed` is Claude's post-compaction figure: the kept summary, without the system prompt and tools. */
	usageExcludesPrompt?: boolean;
	/** On the chat's first reply: its first prompt-side `used` (system prompt, tools and the first message). */
	tokensBase?: number;
	/** Characters of tool output the transcript does not keep (reads, plans). Providers without usage are estimated from it. */
	toolOutputChars?: number;
	/** The model that answered: catalog ref, model id (for prices) and its label when the turn ran. */
	model?: IAgentTurnModel;
	/** Tokens the turn was billed for, every model call summed (the Session Usage panel). */
	spend?: IAgentTurnSpend;
	/** What the agent said the turn cost (the growth of Claude's session total), in US dollars. */
	costUsd?: number;
	/** The agent's running session cost after this turn; the next turn's cost is the growth past it. */
	sessionCostUsd?: number;
	cancelled?: boolean;
	/** Written in another app and imported: Volt saw none of its work, so it has nothing to check it against. */
	imported?: boolean;
	activity?: IAgentActivity;
	/** The runtime run that produced this reply; Cursor's error tray calls it the request id. */
	runId?: string;
	/** How the run ended. Undefined while running and for replies recorded before it existed. */
	outcome?: 'done' | 'failed' | 'stopped';
	/** The run's last error, shown verbatim in the failed turn's tray. */
	failure?: { message: string; retryable?: boolean };
	/** Messages the user steered the running agent with, and where in the reply they landed. */
	steers?: ITranscriptSteer[];
}

export interface IAgentTurnModel {
	ref: string;
	id?: string;
	label?: string;
}

/** `input` is uncached prompt tokens; cache reads and writes are the rest of the prompt. */
export interface IAgentTurnSpend {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** A prompt waiting behind the running turn. It keeps the mode it was queued in. */
interface IQueuedAgentPrompt {
	id: string;
	text: string;
	display?: IAgentPromptDisplay;
	mode?: string;
}

/** The end-of-turn "N Files Changed" card lists files as a tree instead of flat. */
const TURN_FILES_TREE_KEY = 'voltAgent.turnFiles.tree';
const REVERT_ON_EDIT_ALWAYS_KEY = 'voltAgent.checkpoint.revertOnEditAlways';

/** Checkpoint commands registered by the checkpoint service; the UI hides itself while they are missing. */
const CHECKPOINT_RESTORE_COMMAND = 'voltAgent.checkpoint.restore';
const CHECKPOINT_HAS_CHANGES_COMMAND = 'voltAgent.checkpoint.hasChangesSince';
const CHECKPOINT_REVERT_PREVIEW_COMMAND = 'voltAgent.checkpoint.revertPreview';

/** A model picked in the composer gets its agent started this soon (stepping through models starts none). */
const PREWARM_ON_MODEL_MS = 100;
/** Typing asks the runtime for a warm agent at most this often (it may have been taken or stopped since). */
const PREWARM_ON_TYPE_MS = 5000;
/** A prewarm asked for by typing starts this long after the key, so the key is drawn first. */
const PREWARM_AFTER_KEY_MS = 60;
/** The draft as the placeholder and the send button read it: nothing typed, only white space, or text. */
type ComposerFill = 'empty' | 'blank' | 'text';
/**
 * The chat a window restores at launch warms its agent, so a message sent right away gets its first word
 * as fast as in any warm chat; nobody has picked that chat yet, so the agent stops again if no keystroke
 * comes within this long (the composer's first keystroke keeps it).
 */
const UNTOUCHED_WARM_TTL_MS = 30_000;

export type IAgentMessage = IAgentUserMessage | IAgentAssistantMessage;

interface IModeOption {
	id: string;
	label: string;
	icon: ModeIconId;
	keybinding?: string;
	description?: string;
}

/** While a reply streams, the composer state and the dock are synced at most this often (the transcript redraws every frame). */
const DOCK_SYNC_STREAM_MS = 250;

/** Scroll syncs run after the frame's redraw (priority 0) and before the sticky-card pass. */
const SCROLL_SYNC_PRIORITY = -1000;

/** While a reply streams the context meter is redrawn at most this often; the turn's end redraws it at once. */
const CONTEXT_USAGE_STREAM_MS = 1_000;
/** How often typing recounts the draft in the context meter. */
const DRAFT_USAGE_MS = 150;

/** How long the composer's ghost text reuses the prompts it read; a send refreshes them at once. */
const PREDICTION_PROMPTS_TTL_MS = 10_000;

function* predictionTextPieces(segments: readonly AgentSegment[]): Iterable<string> {
	for (const segment of segments) {
		if (segment.kind === 'text') {
			yield segment.text;
		}
	}
}

/**
 * What a reply's run did, for the composer's ghost text: commands with their exit codes (and the
 * last lines of a failure), tools still running, errors, files changed. The next message is
 * usually about these ("the tests still fail in ...").
 */
function predictionActivity(segments: readonly AgentSegment[]): string[] {
	const out: string[] = [];
	for (const segment of segments) {
		if (segment.kind === 'notice') {
			if (segment.severity === 'error') {
				out.push(`Error: ${clipForPrediction(segment.title, 160)}`);
			}
			continue;
		}
		if (segment.kind !== 'block') {
			continue;
		}
		const block = segment.block;
		if (block.type === 'terminal') {
			const status = block.exitCode === undefined ? (block.status === 'streaming' ? ' (running)' : '') : ` (exit ${block.exitCode})`;
			const tail = block.exitCode ? `: ${clipForPrediction(lastLines(block.output, 2), 160)}` : '';
			out.push(`$ ${clipForPrediction(block.command, 100)}${status}${tail}`);
		} else if (block.type === 'tool' && block.status === 'streaming') {
			out.push(`Running ${clipForPrediction(block.title || block.name, 80)}`);
		} else if (block.type === 'error') {
			out.push(`Error: ${clipForPrediction(block.message, 160)}`);
		} else if (block.type === 'file') {
			out.push(`${block.verb} ${block.path}`);
		}
	}
	return out;
}

/** Accepts the predicted continuation showing in `editor`; false when none shows. */
function acceptGhostText(editor: ICodeEditor): boolean {
	const model = InlineCompletionsController.get(editor)?.model.get();
	if (!model?.inlineCompletionState.get()) {
		return false;
	}
	void model.accept(editor);
	return true;
}

/** Model silence (no tool running) after which the live line says the turn is taking longer than expected, as Cursor does. */
const SLOW_TURN_MS = 90_000;

/** The live line while a sent prompt's attachments are prepared, before the agent has the prompt. */
const UPLOADING_PHRASE = localize('voltAgent.uploading', "Uploading");
/** One turn of the ring beside it (agentTranscript.css). */
const UPLOAD_RING_MS = 800;

/** Silence after reply text, with the turn still running, before the live line shows again under the text. */
const TEXT_QUIET_MS = 1_500;

/** Supervisor tray buttons. Cursor's looping tray has none; these give the user a way forward. */
const SUPERVISION_ACTION_LABELS: Record<SupervisionAction, { readonly label: () => string; readonly tooltip: () => string }> = {
	continueDifferently: {
		label: () => localize('voltAgent.continueDifferently', "Continue differently"),
		tooltip: () => localize('voltAgent.continueDifferently.hint', "Tell the agent to stop repeating itself and try another way"),
	},
	resume: {
		label: () => localize('voltAgent.resume', "Resume"),
		tooltip: () => localize('voltAgent.resume.stallHint', "Stop the quiet turn and ask the agent to continue"),
	},
	continue: {
		label: () => localize('voltAgent.continue', "Continue"),
		tooltip: () => localize('voltAgent.continue.hint', "Keep going from where the run paused"),
	},
	stop: {
		label: () => localize('voltAgent.stop', "Stop"),
		tooltip: () => localize('voltAgent.stop.hint', "Stop the agent"),
	},
};

const MODE_OPTIONS: IModeOption[] = [
	{ id: 'Agent', label: 'Agent', icon: 'agent', description: 'Plan, build and edit end to end' },
	{ id: 'Plan', label: 'Plan', icon: 'plan', keybinding: 'Tab', description: 'Generate an implementation plan' },
	{ id: 'Debug', label: 'Debug', icon: 'debug', description: 'Pinpoint the root cause of an issue' },
	{ id: 'Multitask', label: 'Multitask', icon: 'multitask', description: 'Orchestrate multiple subagents in parallel' },
	{ id: 'Ask', label: 'Ask', icon: 'ask', description: 'Answer questions without making edits' },
];

function formatWorkedDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.round(ms / 1000));
	if (totalSeconds < 60) {
		return localize('voltAgent.workedSeconds', "Worked for {0}s", Math.max(1, totalSeconds));
	}
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return seconds
		? localize('voltAgent.workedMinutesSeconds', "Worked for {0}m {1}s", minutes, seconds)
		: localize('voltAgent.workedMinutes', "Worked for {0}m", minutes);
}

/** One user prompt's line-clamp measurement, split so a frame can batch the reads of many prompts. */
interface IPromptClampSync {
	/** Takes the clamp off so the whole text can be measured. */
	unclamp(): void;
	measure(): void;
	/** Puts the clamp back and applies what was measured. */
	apply(): void;
}

export class AgentEditor extends EditorPane implements IAgentFindHost, IAgentQueueHost {

	static readonly ID = AgentEditorInput.EditorID;

	/** The chat the user last worked in (focus or a click in it). Add to Chat from outside a chat prefers it. */
	private static lastUsedSession: string | undefined;

	static get lastUsedSessionId(): string | undefined {
		return AgentEditor.lastUsedSession;
	}

	private container!: HTMLElement;
	private editorMainEl!: HTMLElement;
	private threadView!: AgentThreadView;
	private visualParking!: HTMLElement;
	private turnNav!: AgentTurnNav;
	private jobWaitRows!: AgentJobWaitRows;
	/** "Waiting" in the composer's chip row: what the idle chat still waits on (jobs, watches, timers). */
	private waitingChip: AgentWaitingChip | undefined;
	private standingOrderRows!: AgentStandingOrderRows;
	private threadEl!: HTMLElement;
	private threadInner!: HTMLElement;
	/** The shown chat's exchanges, inside {@link threadInner} (the scroller): see `AgentThreadView.content`. */
	private get threadContent(): HTMLElement {
		return this.threadView.content;
	}
	/** "3 subagents running" at the end of the transcript while this chat's own turn is over (see syncAgentsTail). */
	private agentsTail: HTMLElement | undefined;
	private liveAgentCounts: ISubagentCounts | undefined;
	/** The predicted next message shown in the empty composer, and the chat it was predicted for. */
	private nextPrompt: { readonly text: string; readonly session: string } | undefined;
	private nextPromptEl: HTMLElement | undefined;
	private readonly nextPromptRun = this._register(new MutableDisposable());
	/** Whether the last streaming check saw a reply streaming: its end asks for the next message. */
	private sawStreaming = false;
	/** The latest prompt's turn, whose Stop shows while its run streams. */
	private latestUserTurn: HTMLElement | undefined;
	private threadScroll!: DomScrollableElement;
	private composerEl!: HTMLElement;
	private inputBox!: HTMLElement;
	private monacoHost!: HTMLElement;
	private placeholderEl!: HTMLElement;
	private toolbarEl!: HTMLElement;
	private plusButton!: HTMLButtonElement;
	private accessPicker: AgentAccessPicker | undefined;
	private modeButton!: HTMLButtonElement;
	private modelButton!: HTMLButtonElement;
	private openNewButton!: HTMLButtonElement;
	private readonly tooltip = this._register(new AgentTooltip());
	private toolbarStartEl!: HTMLElement;
	private toolbarEndEl!: HTMLElement;
	private zoomButton!: HTMLButtonElement;
	private contextUsageView!: AgentContextUsageView;
	private chatBudgetValue: AgentChatBudget | undefined;
	/** "The budget is reached. Continue?", docked above the composer. */
	private budgetCard: AgentBudgetCard | undefined;
	/** The chat budget (`volt.agent.chatBudgetUsd`): asks before a send from a chat over it, holds the queue mid-run. */
	private get chatBudget(): AgentChatBudget {
		return this.chatBudgetValue ??= this._register(this.instantiationService.createInstance(AgentChatBudget));
	}
	private attachButton!: HTMLButtonElement;
	/** Voice when the send button is not the mic: in follow-ups and while a draft is typed. */
	private micButton!: HTMLButtonElement;
	private sendButton!: HTMLButtonElement;
	/** The machine reason on the disabled Send button's tooltip, so a new state rewrites it. */
	private sendBlockShown: string | undefined;
	/** Turns shown on send, watched until the turn host adopts them (see `showPendingTurn`). */
	private readonly pendingTurnWatches = this._register(new DisposableMap<string, DisposableStore>());
	private readonly sendingWatches = this._register(new DisposableMap<string, DisposableStore>());
	/** Sent prompts whose attachments are still on their way to the agent, by turn id: their live line reads "Uploading". */
	private readonly uploadPhases = new Map<string, IUploadPhase>();
	/** Redraws for {@link uploadPhases}: when a slow upload starts to show, and when a silent one gives way. */
	private readonly uploadTimers = this._register(new DisposableMap<string, IDisposable>());
	/** Pending turns the user stopped before the orchestrator took them: stopped once it does. */
	private readonly stoppedPendingTurns = new Set<string>();

	private voiceDictation!: AgentVoiceDictation;

	/** The live transcript in the composer while dictating: each partial replaces it, the final text settles it. */
	private readonly dictatedText = new AgentDictationText(() => this.inputEditor);
	private suggestEl!: HTMLElement;
	private composerQueue!: AgentComposerQueue;
	/** The queued messages ticked while Start Multitasking is on; undefined when it is off. */
	private multitaskPick: readonly string[] | undefined;
	/** The agent's to-dos, above the chips like the Context Usage card. */
	private tasksCard: AgentTasksCard | undefined;
	/** A steer went into the running reply while the Tasks card showed a list: it reads "Updating tasks…" until the agent updates it. */
	private tasksUpdate: (ITasksUpdatePending & { readonly threadId: string; readonly steerId: string }) | undefined;
	/** Redraws the Tasks card when {@link tasksUpdate} times out. */
	private readonly tasksUpdateTimer = this._register(new MutableDisposable());
	private taskMeta: IAgentTaskMetaService | undefined;
	private taskDelegation: IAgentTaskDelegationService | undefined;
	/** Per chat: the open tasks' labels in the order the user dragged them into. */
	private readonly taskOrders = new Map<string, readonly string[]>();
	/** Sends the agent the new order once the user stops moving tasks. */
	private readonly taskOrderNote = this._register(new MutableDisposable());
	private pinnedRulesService: IAgentPinnedRulesService | undefined;
	/** Each finished reply's audit, kept until the reply or the chat's rules change. */
	private readonly turnAudits = new WeakMap<IAgentAssistantMessage, { readonly key: string; readonly audit: ITurnAudit }>();
	private questionTray!: AgentQuestionTray;
	/**
	 * Per open question: the composer already held a draft when it first showed. That draft is the
	 * user's next message, so answering leaves it in place instead of sending it as the answer's note.
	 */
	private readonly questionFoundDraft = new Map<string, boolean>();
	/** The commits the agent proposed (propose_commits), docked above the composer while the user reviews them. */
	/** The commit review's card and chip, while its module (volt.commit-review) is loaded. */
	private commitReviewSlot: AgentComposerTraySlot | undefined;
	/** The voice call's bar above the composer, filled by the voice chat module during a call. */
	private voiceChatSlot: AgentComposerTraySlot | undefined;
	/** Feature cards in the thread (a voice call's). */
	private threadCards: AgentThreadCards | undefined;
	/** Plugin views the user placed above the composer (voltPluginUi.contribution.ts fills it). */
	private pluginViewsSlot: AgentComposerTraySlot | undefined;
	/** A host's element above the chips (setComposerAccessory), and what follows its height. */
	private readonly composerAccessory: { element: HTMLElement | undefined; readonly store: DisposableStore } = { element: undefined, store: this._register(new DisposableStore()) };
	/** An embedding view's layout (setEmbeddedLayout); a normal chat has none. */
	private embedLayout: IAgentEditorEmbedLayout = {};
	private syncHasTurns: (() => void) | undefined;
	private composerChips!: AgentComposerChips;
	private pendingChanges!: AgentPendingChanges;
	// The fade's colour steps of every span share the document timeline's clock (see alignedFadeDelay),
	// and this editor steps them (scheduleFadeFrame): the spans' animations do not run on their own.
	private readonly freshText = new FreshTextTracker(document => {
		const time = document.timeline?.currentTime;
		return typeof time === 'number' ? time : undefined;
	}, () => this.scheduleFadeFrame());
	/** The next frame that steps the fades of streamed text. */
	private fadeFrame: IDisposable | undefined;
	private readonly suggestListeners = this._register(new DisposableStore());
	private sendKind: 'mic' | 'send' | 'voice' | 'save' = 'mic';
	/** "Editing" beside the +, while a queued message is open in this composer. */
	private queueEditChip: HTMLElement | undefined;
	/** Who wrote the prompt `submitPrompt` is sending (a voice call), for the pill above it. */
	private nextPromptSource: IAgentThreadSourceHost['fromThread'] | undefined;
	private submitting = false;
	/** A multi-model send is being started (cost check, worktrees). */
	private startingRunGroup = false;
	/** A chat without a project is getting its scratch folder; Send waits for it. */
	private makingScratchFolder = false;
	private cloneBanner: HTMLElement | undefined;
	/** Above the transcript when this chat is one run of a model comparison. */
	private runGroupBar: HTMLElement | undefined;
	/** The chat's servers and watchers, as chips at the top. */
	private terminalChips: AgentTerminalChips | undefined;
	private watchedTaskCard: AgentWatchedTaskCard | undefined;
	private ideCard: AgentIdeCard | undefined;
	private readonly runGroupBarStore = this._register(new MutableDisposable());
	/** Compact context was clicked and its turn has not started yet. */
	private compactRequested = false;
	private readonly compactRequestTimeout = this._register(new MutableDisposable());
	/** Waits for the thread to render before landing on a turn Search Chats picked. */
	private readonly turnRevealTimer = this._register(new MutableDisposable());
	/** Ends the background picture's fade after a new chat's first send. */
	private readonly backdropFade = this._register(new MutableDisposable());
	/** The chip showed a running compaction; when it ends, the chip says so for a moment. */
	private compactChipWasRunning = false;
	private readonly compactChipDone = this._register(new MutableDisposable());
	/** How full the meter last read. */
	private contextPercent = 0;
	/** Tokens the meter last read. */
	private contextUsedTokens = 0;
	/** The user armed (true) or disarmed (false) "Compact first" for the next send; undefined: the default (armed for old, large chats). */
	private compactFirst: boolean | undefined;
	private worktreeSetupCard: AgentWorktreeSetupCard | undefined;
	private mcpApprovalCard: AgentMcpApprovalCard | undefined;
	private limitChip: AgentLimitChip | undefined;
	private waitingForClone: string | undefined;
	/**
	 * Prompts and queue changes reach the orchestrator in the order they were made, even when
	 * freezing one takes longer: a prompt still on its way lands before it is edited, moved or removed.
	 */
	private submitChain: Promise<unknown> = Promise.resolve();
	/** Sends in {@link submitChain} that have not settled: a send goes out at once only when none is. */
	private submitsInFlight = 0;
	/** The draft's {@link composerDraftShape} at the composer's last layout. */
	private composerLaidOutShape: string | undefined;
	/** What the draft was when the placeholder and the send button were last drawn for it. */
	private composerFill: ComposerFill | undefined;
	/** Per chat: queue changes whose orchestrator call has not answered yet, shown in the card at once. */
	private readonly queueOverlays = new Map<string, AgentQueueOverlay>();
	/**
	 * Messages sent into the running reply (Steer) that it does not list yet, by turn id: drawn at
	 * once, and gone when the reply lists them, the queue takes them back, or the reply ends.
	 */
	private readonly pendingSteers = new Map<string, { readonly threadId: string; readonly replyId: string | undefined; readonly text: string; readonly mentions?: IAgentDisplayMention[]; readonly at: number }>();
	private subagentBar!: HTMLElement;
	private readonly subagentBarStore = this._register(new DisposableStore());
	private readonly onDidChangeSubagentChip = this._register(new Emitter<void>());
	private subagentBarKey = '';
	/** The harness subagent chat whose parent's agents were asked to load (once per chat). */
	private harnessParentLoaded: string | undefined;
	/** The agent handoff the composer's model already followed. */
	private followedHandoffAt: number | undefined;
	/** The follow-up draft (and composer width) whose text last wrapped out of the one-line pill. */
	private wrappedPillDraft: { value: string; width: number } | undefined;
	/** The draft is taller than the composer lets it grow: only then does its scrollbar show. */
	private inputOverflows = false;
	/** The chat and the stored model last followed by the composer. */
	private followedThreadModel: string | undefined;
	private displayCodec: AgentHistoryCodec | undefined;
	/** A queued prompt loaded into the composer for editing, and the draft it replaced. */
	/** A queued prompt open for editing; `surface` is the composer it is in when not this chat's own (the browser dock's). */
	private queueEdit: { readonly id: string; readonly stash: IAgentQueueEditContent; readonly surface?: IAgentQueueEditSurface } | undefined;
	/**
	 * Pause or Resume just clicked on the queue card, shown until the orchestrator's state has it (with
	 * the agent server that is a round trip). `settled`: the call came back first; the next change of the chat ends it.
	 */
	private queuePauseIntent: { readonly threadId: string; readonly paused: boolean; readonly settled?: boolean } | undefined;
	/** Arrow Up/Down through earlier prompts. */
	private readonly promptHistory = new AgentPromptHistoryNavigator();
	private prewarmTimer: IDisposable | undefined;
	/** When this editor last asked the runtime for a warm agent (see PREWARM_ON_TYPE_MS); 0 after a short-lived warm. */
	private prewarmedAt = 0;
	/** When a sign of intent short of a press or key (the pointer on the composer, the window to the front) last warmed the agent. */
	private intentWarmedAt = 0;
	/** When the pointer or the wheel in the chat last kept its live agent (see keepAgentForReader). */
	private readerKeptAt = 0;
	/** When the last chat this editor showed was opened by a click (see openPrewarmDelay). */
	private lastClickedOpenAt: number | undefined;
	/** An edited prompt is waiting on the "Revert files to this message?" dialog. */
	private committingEdit = false;
	private readonly _onDidChangeQueue = this._register(new Emitter<void>());
	readonly onDidChangeQueue: Event<void> = this._onDidChangeQueue.event;

	private inputEditor: ICodeEditor | undefined;
	/** Holds the composer's caret still once it has been left alone a while (see AgentCaretRest). */
	private caretRest: AgentCaretRest | undefined;
	private inputModel: ITextModel | undefined;
	private mentionController: AgentMentionController | undefined;
	private composerLists: AgentComposerLists | undefined;
	private readonly editorDisposables = this._register(new DisposableStore());

	private messages: IAgentMessage[] = [];
	/** Prompts the composer's ghost text learns from, read from storage at most every few seconds. */
	private predictionPrompts: { readonly at: number; readonly prompts: string[] } | undefined;
	private currentMode = MODE_OPTIONS[0].id;
	private readonly modelPicker: AgentModelPicker;
	private get currentModel(): string { return this.modelPicker.currentModel; }
	private get modelAuto(): boolean { return this.modelPicker.modelAuto; }
	private get catalog(): IModelOption[] { return this.modelPicker.catalog; }
	/** The model the composer sends on next; undefined on Auto. */
	composerModelRef(): string | undefined { return this.modelAuto ? undefined : (this.currentModel || undefined); }
	/** Runs this chat on a catalog model (a pull request's Tests tab picked it) without making it the default for new chats. */
	useChatModel(ref: string): boolean { return this.modelPicker.showRef(ref); }
	private plusMenu: IVoltMenuHandle | undefined;
	private eventDisposable: IDisposable | undefined;
	/** A redraw waiting for the next animation frame. */
	private renderHandle: IDisposable | undefined;
	/** A streamed redraw in the frame of a composer key waits one frame (see InputFirstGate). */
	private readonly inputFirst = this._register(new InputFirstGate((callback, priority) => scheduleAtNextAnimationFrame(getWindow(this.container), callback, priority)));
	/** A streamed redraw waits for a frame the fade paints text in anyway (see TextFrameClock). */
	private readonly textFrames = this._register(new TextFrameClock(
		callback => scheduleAtNextAnimationFrame(getWindow(this.container), callback),
		() => {
			const time = this.container.ownerDocument.timeline?.currentTime;
			return typeof time === 'number' ? time : undefined;
		},
		FRESH_TEXT_STEP_MS,
	));
	/** The pane width at the last layout; a prompt's clamp is measured once per width. */
	private layoutWidth = 0;
	/** Prompts whose line clamp is measured in the next frame, all together. */
	private pendingPromptClamps = new Set<IPromptClampSync>();
	private promptClampFrameQueued = false;
	private readonly promptClampFrame = this._register(new MutableDisposable());
	private readonly promptClamps = new WeakMap<IAgentUserMessage, { readonly width: number; readonly text: string; readonly multiline: boolean; readonly clamped: boolean }>();
	/** A sent prompt's text element and its chips, for copying the prompt with its chips. */
	private readonly userMessageTexts = new WeakMap<HTMLElement, IAgentUserMessage>();
	private readonly userChipMentions = new WeakMap<HTMLElement, IAgentDisplayMention>();
	/** Redraws a quiet, non-rotating live line when it should start reading "Taking longer than expected". */
	private slowTurnTimer: IDisposable | undefined;
	/** Redraws the live turn when its reply text has gone quiet, so the live line comes back. */
	private textQuietTimer: IDisposable | undefined;
	private dockSyncAt = 0;
	/** What this chat's subagent rows show (state, activity, report), so a task change redraws the transcript only when a row would change. */
	private ownTaskStates = '';
	private findWidget!: AgentFindWidget;
	private findMatches: HTMLElement[] = [];
	private currentFindIndex = 0;
	private composerZoomed = false;
	private composerHeight: number | undefined;
	private inputLayoutInProgress = false;
	private sessionTokensUsed: number | undefined;
	private sessionTokensWindow: number | undefined;
	private toolbarLayoutHandle: number | undefined;
	private stickToBottom = true;
	/** Glides the thread to its end while a pinned reply grows (see {@link syncThreadScroll}). */
	private threadFollow!: ThreadFollow;
	/** A scroll sync waiting for the end of this frame (or the next one); see {@link scheduleScrollSync}. */
	private scrollSyncFrame: IDisposable | undefined;
	private contextUsageTimer: IDisposable | undefined;
	private contextUsageAt = 0;
	/** What the changes service last got; see {@link publishSessionChanges}. */
	private publishedChanges: { readonly session: string; readonly messages: readonly IAgentMessage[]; readonly count: number; readonly live: string } | undefined;
	private scrollSyncToEnd = false;
	private threadResizeObserver: ResizeObserver | undefined;
	/** The live exchange the resize observer watches. */
	private observedTail: HTMLElement | undefined;
	/** Listeners of the turn being rendered. Points at `tailListeners` while the last exchange renders. */
	// eslint-disable-next-line local/code-no-potentially-unsafe-disposables -- replaced when a thread is stashed
	private settledListeners = new DisposableStore();
	/** The last exchange (user turn and reply) owns its own listeners so it can be redrawn alone. */
	// eslint-disable-next-line local/code-no-potentially-unsafe-disposables -- replaced when a thread is stashed
	private tailListeners = new DisposableStore();
	/** clearInput ran and no setInput has followed yet. */
	private clearTeardownPending = false;
	/** The chat whose turns are in `threadInner`. */
	private threadInput: AgentEditorInput | undefined;
	/**
	 * The chat whose messages, draft and composer the pane holds. Only it is written back: a chat
	 * handed the last chat's messages array would share it, and both chats' runs would patch it.
	 */
	private stateInput: AgentEditorInput | undefined;
	/** The chat in `threadInner` changed while another chat loaded, so its drawn turns are behind. */
	private threadBehind = false;
	/** The chat this pane told the Agents list and the title bar it shows (see agentShownChat.ts). */
	private shownSessionId: string | undefined;
	/** Keeps the shown chat's changes coming at full rate from the agent server (see IAgentSessionControl.watch). */
	private readonly shownWatch = this._register(new MutableDisposable());
	/** Least recently shown first. */
	private readonly stashedThreads = new Map<string, IStashedThread>();
	private readonly stashExpiry = this._register(new MutableDisposable());
	private renderingTail = false;
	/** The settled exchange being drawn: its listeners live in their own store (in `settledListeners`) so it can be redrawn alone. */
	private exchangeListeners: DisposableStore | undefined;
	private readonly exchangeStores = new WeakMap<HTMLElement, DisposableStore>();
	/** One live row being drawn (see LiveTranscript): its listeners go with the row. */
	private listenerOverride: DisposableStore | undefined;
	private get threadListeners(): DisposableStore {
		return this.listenerOverride ?? (this.renderingTail ? this.tailListeners : this.exchangeListeners ?? this.settledListeners);
	}
	/** Rows of the live exchange kept between streaming redraws (see agentTranscriptReuse.ts). */
	private reuse = new TranscriptReuse();
	/**
	 * The live exchange's reply turns, so a streaming redraw updates them in place. Only the live
	 * exchange: a map over every drawn turn kept dropped threads' DOM alive through their messages.
	 */
	private tailTurns = new Map<IAgentAssistantMessage, HTMLElement>();
	/** Nodes a tail redraw replaced; removed once live pages have been moved out of them. */
	private tailStale: Node[] | undefined;
	/** A full redraw (KaTeX loaded, a chat's subagents loaded) that waits for the running turn to end. */
	private fullRenderAfterStream = false;
	/** The streaming reply, kept mounted and patched frame by frame (see patchLiveTurn). */
	private liveTurn: ILiveTurn | undefined;
	private tailExchange: HTMLElement | undefined;
	private tailFrom = -1;
	private renderedCount = 0;
	private forkedTurnIds: Set<string> | undefined;
	/**
	 * Messages before this index are not drawn yet (see HEAD_KEEP_EXCHANGES); 0 when the whole thread
	 * is. DOM ordinals of exchanges and user turns skip the `headExchanges` and `headUsers` above it.
	 */
	private headEnd = 0;
	private headExchanges = 0;
	private headUsers = 0;
	private headGeneration = 0;
	/** setInput is focusing the composer of the chat it shows: not a sign a message is coming. */
	private focusingForSwitch = false;
	/** How the last shown chat's thread came back, for the switch timing line. */
	private threadRestore: 'stashed' | 'stale tail' | 'tail first' | 'full' | 'first screen' = 'full';
	/** Inside setInput's drawing of a chat: composer layouts wait for its end (see layoutInputEditor). */
	private switchingChat = false;
	/** The width the composer's text was last laid out at. */
	private composerTextWidth: number | undefined;
	/** The part of a switch that waits for the picked chat's first frame (see setInput); undefined once it ran. */
	private followSwitch: (() => void) | undefined;
	/** The load of the chat shown from its first screen, until its transcript replaced it (sends wait for it). */
	private firstScreenLoad: Promise<void> | undefined;
	private readonly headScrollDraw = this._register(new MutableDisposable());
	/** The messages drawn above the live exchange, so a new turn can tell they are unchanged and keep their DOM. */
	private settledMessages: readonly IAgentMessage[] = [];
	private readonly thinkingStore = this._register(new DisposableStore());
	private readonly exploreHitsTooltip = this._register(new AgentTooltip());
	private readonly markdownRenderer: MarkdownRenderer;
	private mentionPreview: MentionCodePreview | undefined;
	/** The card beside a `/skill` token in a sent message; made on first hover. */
	private skillHoverCard: AgentSkillHoverCard | undefined;
	private readonly clockTimer = this._register(new MutableDisposable());
	/** The clock ticks every second (else every {@link CLOCK_SLOW_MS}). */
	private clockFast = false;
	/** When "ago" labels over an hour old were last redone (once a minute). */
	private agoOldSweptAt = 0;
	private statusRotateTimer: IDisposable | undefined;
	private readonly statusMotion = new Map<string, { text: string; from?: string; started?: number }>();
	/** Replies that streamed in this editor: their "Worked for" fold starts open, as Cursor's does right after a run. */
	private readonly liveTurns = new WeakSet<IAgentAssistantMessage>();
	private editingUserIndex: number | undefined;
	private suppressEditDismiss = false;
	private suppressStartEdit = false;
	/** The prompt Read more opened; a press anywhere outside it folds it back. */
	private expandedPrompt: { readonly message: IAgentUserMessage; readonly bubble: HTMLElement } | undefined;
	private threadScrollFrozen = false;
	private applyingEditPin = false;
	private editAnchorTop: number | undefined;
	private editAnchorScrollTop: number | undefined;
	private threadPinGeneration = 0;
	private editComposerEl: HTMLElement | undefined;
	private editInputBox: HTMLElement | undefined;
	private editMonacoHost: HTMLElement | undefined;
	private editEditor: ICodeEditor | undefined;
	private editModel: ITextModel | undefined;
	private editMentionController: AgentMentionController | undefined;
	private editLists: AgentComposerLists | undefined;
	private editPlusButton: HTMLButtonElement | undefined;
	private editOpenNewButton: HTMLButtonElement | undefined;
	private editModelButton: HTMLButtonElement | undefined;
	private editSendButton: HTMLButtonElement | undefined;
	private readonly editEditorDisposables = this._register(new DisposableStore());
	private openedPreviewUrl: string | undefined;
	private surfaceHost!: AgentSurfaceHost;
	private landingChrome: AgentLandingChrome | undefined;
	private landingRecents: AgentLandingRecents | undefined;
	private restoringChat = false;
	private chatSaveTimer: number | undefined;
	/** Where each chat left its inner scrollers (cards, the question tray, long blocks). */
	private readonly scrollMemory = new AgentScrollMemory();
	/** Scrollers that moved since the last note of their positions. */
	private readonly movedScrollers = new Set<HTMLElement>();
	private readonly scrollNoteTimer = this._register(new MutableDisposable());
	private readonly scrollRestoreTimer = this._register(new MutableDisposable());
	/** Files Changed cards folded to their header, by turn: they stay folded when the thread draws again. */
	private readonly foldedTurnFiles = new Set<string>();
	private snapshotOverlay: HTMLElement | undefined;
	/** Redraws each "N Files Changed" card on screen, after the list / tree toggle. */
	private readonly turnFilesCards = new Set<() => void>();
	/** The cards' rows, built when a card comes on screen or find-in-chat needs their names. */
	private readonly turnFilesTrees = new Set<AgentTurnFilesTree>();
	private artifactService: IAgentArtifactService | undefined;
	/** Finished turns that have produced nothing yet, as far as is known. */
	private readonly waitingArtifactCards = new Set<() => void>();
	/** Artifacts whose versions are folded out in this chat's cards. */
	private readonly unfoldedArtifacts = new Set<string>();
	private readonly turnFileLabels: ResourceLabels;
	private readonly snapshotStore = this._register(new DisposableStore());
	private readonly _onDidChangeDock = this._register(new Emitter<void>());
	readonly onDidChangeDock: Event<void> = this._onDidChangeDock.event;
	/** The composer's status chip ("Worked for 39s", "Working...") was clicked; a dock shows or hides the transcript. */
	private readonly _onDidClickStatus = this._register(new Emitter<void>());
	readonly onDidClickStatus: Event<void> = this._onDidClickStatus.event;
	private readonly _onDidComposerSend = this._register(new Emitter<void>());
	readonly onDidComposerSend: Event<void> = this._onDidComposerSend.event;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ITextResourceConfigurationService private readonly textResourceConfigurationService: ITextResourceConfigurationService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentChatForkService private readonly forkService: IAgentChatForkService,
		@INotificationService private readonly notificationService: INotificationService,
		@IVoltLocalVoiceService private readonly localVoices: IVoltLocalVoiceService,
		@IAgentWorktreeSetupService private readonly worktreeSetup: IAgentWorktreeSetupService,
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ISearchService private readonly searchService: ISearchService,
		@ILogService private readonly logService: ILogService,
		@IAgentSessionChangesService private readonly sessionChanges: IAgentSessionChangesService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentCloudTasksService private readonly cloudTasks: IAgentCloudTasksService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentThreadLifecycleService private readonly threadLifecycle: IAgentThreadLifecycleService,
		@IAgentWorktreeService private readonly worktrees: IAgentWorktreeService,
		@IVoltProjectsService private readonly voltProjects: IVoltProjectsService,
		@IDialogService private readonly dialogService: IDialogService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IVoltMemoryService private readonly memory: IVoltMemoryService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
	) {
		super(AgentEditor.ID, group, telemetryService, themeService, storageService);
		this.markdownRenderer = this.instantiationService.createInstance(MarkdownRenderer, {});
		this.turnFileLabels = this._register(this.instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		// KaTeX and the diagram renderer load lazily; once math is ready, redraw replies written before it.
		void preloadMarkdownExtras(mainWindow).then(() => {
			if (this.container?.isConnected) {
				this.renderThreadUnlessStreaming();
			}
		});
		this.mentionPreview = this._register(this.instantiationService.createInstance(MentionCodePreview));
		this.modelPicker = this._register(this.instantiationService.createInstance(AgentModelPicker, {
			onDidChange: () => {
				if (this.modelButton) {
					this.updateModelButton();
					this.contextUsageView?.refresh();
				}
				// Another model is another agent: start it now, so the send after picking it is warm.
				this.schedulePrewarm(PREWARM_ON_MODEL_MS);
			},
			multi: { unavailableReason: () => this.runGroupUnavailableReason() },
			sandboxed: () => this.runtime.getSandboxSettings(this.sessionKey).level !== 'off',
		}));
		this._register(this.sessionContext.onDidChangeActiveProject(() => {
			this.renderSuggestChips();
			this.updateSendButton();
			this.renderCloneBanner();
		}));
		this._register(this.voltProjects.onDidChange(() => this.renderCloneBanner()));
		this._register(this.sessionContext.onDidChangeProjects(() => {
			this.renderSuggestChips();
			this.updateSendButton();
		}));
	}

	protected override createEditor(parent: HTMLElement): void {
		parent.classList.add('volt-agent-editor-instance');
		watchForUserInput(getWindow(parent));
		// The window coming to the front is the user coming back to the chat on screen: a short-lived warm.
		this._register(addDisposableListener(getWindow(parent), 'focus', () => this.prewarmOnIntent()));
		this.container = append(parent, $('.volt-agent-editor'));
		// The pointer moving or the wheel turning in the chat is the user reading it: its live agent stays for the follow-up.
		this._register(addDisposableListener(this.container, 'pointermove', () => this.keepAgentForReader(), { passive: true }));
		this._register(addDisposableListener(this.container, 'wheel', () => this.keepAgentForReader(), { passive: true }));
		this.container.dataset.mode = normalizeVoltMode(this.currentMode);
		// Until the first chat's history is read the thread is empty, which lays out the
		// new-chat landing for a few frames before the conversation replaces it.
		this.container.classList.add('restoring');
		this._register(disposableTimeout(() => this.container.classList.remove('restoring'), RESTORE_REVEAL_TIMEOUT_MS));
		const markUsed = () => AgentEditor.lastUsedSession = this.sessionKey;
		this._register(addDisposableListener(parent, 'focusin', markUsed));
		this._register(addDisposableListener(parent, 'pointerdown', markUsed, true));
		this._register(new DragAndDropObserver(parent, {
			onDragEnter: e => {
				this.blockWorkbenchFileDrop(e);
				this.surfaceHost?.onDragOver(e);
			},
			onDragOver: e => {
				this.blockWorkbenchFileDrop(e);
				this.surfaceHost?.onDragOver(e);
			},
			onDragLeave: () => this.surfaceHost?.clearDropFeedback(),
			onDragEnd: () => this.surfaceHost?.clearDropFeedback(),
			onDrop: e => {
				this.blockWorkbenchFileDrop(e);
				// Chats from the sidebar become mentions (the drop layer in bindAttachDrop takes them).
				if (isChatDrag(e.dataTransfer)) {
					return;
				}
				// Tabs and terminals dropped beside the chat, or anything dropped on its tools, open as tools.
				if (this.surfaceHost?.handleDrop(e)) {
					return;
				}
				if (this.editingUserIndex !== undefined && isHTMLElement(e.target) && e.target.closest('.volt-agent-edit-slot')) {
					void this.editMentionController?.handleExternalDrop(e);
					return;
				}
				this.ensureInputEditor();
				void this.mentionController?.handleExternalDrop(e);
			}
		}));
		this.bindAttachDrop();
		this.threadView = this._register(new AgentThreadView());
		// The transcript's scroller is not native: on a touch screen (the workbench in a phone or
		// tablet browser) it scrolls only if touches drive it.
		if (isWeb && getWindow(this.threadView.element).navigator.maxTouchPoints > 0) {
			this._register(this.threadView.enableTouchScrolling());
		}
		this.threadEl = this.threadView.element;
		this.threadInner = this.threadView.inner;
		this.threadCards = this._register(this.instantiationService.createInstance(AgentThreadCards, () => this.threadContent, () => this.messages, () => this.scheduleScrollSync()));
		this._register(settleFreshText(this.threadInner));
		// Desktop only: a pull request linked in a reply shows what it is on hover.
		if (this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentPullRequestService))) {
			this._register(this.instantiationService.createInstance(AgentPullRequestMentionCards, this.threadInner));
		}
		// Scroll events do not bubble: caught on the way down, noted a moment later (never per frame).
		this._register(addDisposableListener(this.container, 'scroll', e => this.onInnerScroll(e.target), { capture: true, passive: true }));
		// The status line's shimmer (and the to-do card's) is stepped from late frames too.
		this._register(stepAnimationsLate(getWindow(this.container)));
		// Live agent pages wait here (still loaded) while the thread is redrawn around them.
		this.visualParking = append(this.threadEl, $('.volt-agent-visual-parking'));
		// `has-turns` stands in for `.volt-agent-editor:has(.volt-agent-turn)`: a :has() on the chat restyles
		// all of it whenever the transcript adds a node, which made scrolling and streaming slow.
		// Exchanges are the thread's children and each gets its turn as it is added.
		// An embed with its composer at the bottom (setEmbeddedLayout) is laid out as a started chat from the start.
		const syncHasTurns = this.syncHasTurns = () => this.container.classList.toggle('has-turns', !!this.embedLayout.bottomComposer || !!this.threadContent.querySelector('.volt-agent-turn'));
		const turnsObserver = new MutationObserver(syncHasTurns);
		turnsObserver.observe(this.threadContent, { childList: true });
		// Each chat has its own transcript element (parked chats keep theirs, hidden): follow the shown one.
		this._register(this.threadView.onDidChangeContent(content => {
			turnsObserver.disconnect();
			turnsObserver.observe(content, { childList: true });
			// After the switch's task, as the observer would: a switch parks the chat it leaves (an empty transcript
			// shows for a moment) and shows the next one in the same task, and toggling `has-turns` off and on in
			// between restyled every element under it (an 89 ms style pass for a long chat).
			queueMicrotask(syncHasTurns);
		}));
		this._register(toDisposable(() => turnsObserver.disconnect()));
		syncHasTurns();
		this.threadScroll = this.threadView.scroll;
		const threadFollow = this.threadFollow = new ThreadFollow(this.threadScroll, this.threadEl, () => this.stickToBottom && !this.threadScrollFrozen && this.editingUserIndex === undefined);
		this._register(toDisposable(() => threadFollow.cancel()));
		this.turnNav = this._register(new AgentTurnNav(this.threadView));
		// Jobs the idle agent left running, under its last reply.
		this.jobWaitRows = this._register(this.instantiationService.createInstance(AgentJobWaitRows, () => this.threadContent, this.threadView.onDidChangeContent, () => this.scheduleScrollSync(this.stickToBottom)));
		// The chat's standing orders, just before them.
		this.standingOrderRows = this._register(this.instantiationService.createInstance(AgentStandingOrderRows, () => this.threadContent, this.threadView.onDidChangeContent, () => this.scheduleScrollSync(this.stickToBottom), () => this.jobWaitRows.element));
		this.turnNav.setUndrawn({ count: () => this.headUsers, draw: () => this.flushDeferredHead(), drawInFrames: done => this.drawHeadInFrames(done) });
		this._register(new AgentThreadSelectionActions(this.threadEl, {
			isVisible: () => this.isVisible(),
			onAddToChat: (text, source) => this.addChatSelection(text, this.sessionKey, source),
			onAddToSideChat: (text, source) => void this.addChatSelectionToSideChat(text, source),
		}));
		this._register(addDisposableListener(this.threadEl, 'copy', e => this.copyUserMessageSelection(e)));
		this._register(registerCitationTarget(this.citationTarget));
		this.editorMainEl = append(this.container, $('.volt-agent-editor-main'));
		// The chat background (Settings > Appearance), under everything in the column and up under the title bar.
		this._register(this.instantiationService.createInstance(AgentChatBackdrop, this.editorMainEl, this.container));
		this.runGroupBar = append(this.editorMainEl, $('.volt-agent-group-bar.hidden'));
		// A chat stopped at the provider's usage limit: when it resumes, or one click to resume it when the provider is back.
		// The first chip of the row above the composer (placed by AgentComposerChips).
		this.limitChip = this._register(this.instantiationService.createInstance(AgentLimitChip, {
			chatId: () => this.input instanceof AgentEditorInput ? this.input.sessionId : undefined,
			switchModel: anchor => this.modelPicker.show(anchor),
		}));
		// The chat's terminals: a chip in the row above the composer (placed by AgentComposerChips).
		this.terminalChips = this._register(this.instantiationService.createInstance(AgentTerminalChips, { chatId: () => this.runtime.chatFor(this.sessionKey) }));
		this.surfaceHost = this._register(this.instantiationService.createInstance(AgentSurfaceHost, this.container, this.editorMainEl));
		// A terminal opens beside this chat when it starts (once) and on a chip click.
		this._register(this.instantiationService.invokeFunction(accessor => accessor.get(IAgentTerminalsService)).onDidRequestReveal(e => {
			if (e.chatId !== this.runtime.chatFor(this.sessionKey)) {
				return;
			}
			this.surfaceHost.revealTerminal(e.instance, e.preserveFocus);
		}));
		append(this.editorMainEl, this.threadEl);
		this.threadView.rememberHome();
		// Only a toolbar no chat holds yet: a docked chat (Scratch, canvas) taking it from the open chat
		// would leave that chat's composer keeping room for a toolbar that is gone.
		const quickOpen = getWindow(this.container).document.querySelector('.volt-agent-quick-open-actions');
		if (isHTMLElement(quickOpen) && !quickOpen.closest('.volt-agent-editor')) {
			mountAgentQuickOpenActions(this.threadScroll.getDomNode(), quickOpen);
		}
		this.applyCodeFont();
		this._register(this.threadScroll.onScroll(e => {
			if (!this.threadScrollFrozen && !this.applyingEditPin) {
				const following = this.threadFollow.isWriting;
				const gap = e.scrollHeight - (e.scrollTop + e.height);
				// The reply grew under a reader at the end: the follow glide is on its way. Until it lands this
				// is not a scroll up, or the arrow blinks in and out with every streamed line.
				const grewAtEnd = this.stickToBottom && !e.scrollTopChanged && e.scrollHeightChanged;
				const movedUp = e.scrollTopChanged && e.scrollTop < e.oldScrollTop - 0.5;
				// A pinned reader who moves up (and is no longer at the end) lets go at once; one who is not
				// pinned is pinned again by moving to within 32px of the end, not by the reply growing. A native
				// scroll (anchoring as an exchange above lays out, find) is not always the reader: it keeps the
				// pin while it stays near the end.
				this.stickToBottom = following
					|| (this.threadView.isAdoptingNativeScroll ? gap <= 32
						: this.stickToBottom ? !(movedUp && gap > 1) : e.scrollTopChanged && gap <= 32);
				if (!this.stickToBottom) {
					this.threadFollow.cancel();
				}
				// Empty chats and a reader already at the end get no jump-back arrow.
				this.composerChips?.setScrolledUp(!following && !grewAtEnd && shouldOfferScrollToBottom(this.messages.length > 0, gap));
				if (!this.restoringChat) {
					this.scheduleChatSave();
				}
				if (this.editingUserIndex !== undefined) {
					const editing = this.threadContent.querySelector<HTMLElement>('.volt-agent-turn.user.editing');
					if (editing) {
						this.editAnchorTop = editing.getBoundingClientRect().top;
						this.editAnchorScrollTop = e.scrollTop;
					}
				}
				// Exchanges off screen are not laid out (content-visibility); one scrolled into view
				// takes its real height, so the scroll height is read again once this frame settles.
				if (e.scrollTopChanged && this.editingUserIndex === undefined && !following) {
					this.scheduleScrollSync();
				}
				// A reader heading up into exchanges not drawn yet gets them before reaching the top.
				if (e.scrollTopChanged && this.headEnd > 0 && !this.stickToBottom && e.scrollTop < e.height * 2) {
					this.drawHeadSoon();
				}
			}
			// The sticky pass itself runs once per frame (AgentThreadView listens to the same scroll).
		}));
		// A wheel anywhere over the chat scrolls the transcript. The message rail in the gutter, the
		// composer and the rows around it sit outside the transcript's scrollable and swallowed it.
		// What scrolls on its own (the scrollable itself, code, a menu, a list that can still move)
		// keeps its wheel. On the thread too, for when it is hosted outside this editor.
		const forwardWheel = (e: WheelEvent) => {
			const target = e.target;
			if (e.defaultPrevented || e.ctrlKey || this.threadScrollFrozen || !(isHTMLElement(target) || isSVGElement(target))
				|| this.threadScroll.getDomNode().contains(target)
				|| target.closest('[role="menu"], [role="listbox"], [role="dialog"], .monaco-menu-container')
				|| nativeScrollerTakesWheel(target, this.container, e.deltaX, e.deltaY)) {
				return;
			}
			// The same browser event the scrollable's own wheel listener gets.
			this.threadScroll.delegateScrollFromMouseWheelEvent(e as unknown as IMouseWheelEvent);
		};
		this._register(addDisposableListener(this.threadEl, 'wheel', forwardWheel));
		this._register(addDisposableListener(this.editorMainEl, 'wheel', forwardWheel));
		const threadWindow = getWindow(this.threadInner);
		// Also watches the live exchange, so a reply that grows on its own (a highlight, an image, a
		// diagram) is followed in the frame it grew, with the layout already done.
		const threadResizeObserver = this.threadResizeObserver = new threadWindow.ResizeObserver(() => {
			if (this.threadScrollFrozen) {
				return;
			}
			this.layoutEditEditor();
			this.syncThreadScroll();
		});
		threadResizeObserver.observe(this.threadEl);
		threadResizeObserver.observe(this.threadInner);
		this._register(toDisposable(() => threadResizeObserver.disconnect()));
		this._register(addDisposableListener(getWindow(this.container), 'pointerdown', e => this.onEditPointerDown(e), true));
		this._register(addDisposableListener(getWindow(this.container), 'pointerdown', e => this.foldExpandedPromptOutside(e), true));
		this._register(addDisposableListener(this.threadInner, 'click', e => this.onUserMessageClick(e)));
		this._register(addDisposableListener(getWindow(this.container), 'keydown', e => {
			if (e.key === 'Escape' && this.editingUserIndex !== undefined) {
				// Escape in an image, video or "+N" grid dialog closes the dialog, not the edit.
				if (isHTMLElement(e.target) && e.target.closest('.volt-agent-image-viewer-overlay')) {
					return;
				}
				e.preventDefault();
				this.cancelUserEdit();
			}
		}, true));
		// Cmd+K while reading the transcript opens the agent palette. Captured before the
		// keybinding service starts a chord; editors and inputs elsewhere keep their Cmd+K chords.
		this._register(addDisposableListener(getWindow(this.container), 'keydown', e => {
			if (isAgentPaletteKey(e) && this.ownsPaletteKey(e.target)) {
				e.preventDefault();
				e.stopPropagation();
				this.showAgentCommands();
			}
		}, true));
		this.composerEl = append(this.editorMainEl, $('.volt-agent-composer'));
		this.composerQueue = this._register(this.instantiationService.createInstance(AgentComposerQueue, {
			...queueRowActions(() => this),
			onMultitask: () => this.startMultitasking(),
			onMultitaskPick: ids => this.setMultitaskPick(ids),
			onPickModel: (id, anchor) => this.openQueuedModelMenu(id, anchor),
			renderModel: (ref, button) => this.renderQueuedModel(ref, button),
			onOpenAgent: view => this.openSubagent(view.key),
			onStopAgent: view => this.stopSubagentNow(view),
			onResumeAgent: view => this.resumeSubagent(view.key),
			onStopAllAgents: () => this.stopAllSubagents(),
			onOpenFile: path => void this.openWorkspaceFile(path),
		}));
		// The dock beside a follow-up chat lists its finished agents while it is open; the card above
		// the composer then shows only the working ones. The dock puts its state on this chat as classes.
		const syncAgentsInDock = () => {
			const classes = this.container.classList;
			this.composerQueue?.setAgentsInDock(classes.contains('follow-up') && classes.contains('has-quick-open') && classes.contains('quick-open-expanded')
				&& !classes.contains('quick-open-user-hidden') && !classes.contains('has-surfaces'));
		};
		const dockObserver = new MutationObserver(syncAgentsInDock);
		dockObserver.observe(this.container, { attributes: true, attributeFilter: ['class'] });
		this._register(toDisposable(() => dockObserver.disconnect()));
		syncAgentsInDock();
		this._register(this.orchestrator.onDidChange(change => {
			const ownTasks = change.tasks.some(taskId => this.orchestrator.getTask(taskId)?.parentId === this.sessionKey);
			if (ownTasks) {
				// A subagent's usage report: Session Usage's "By agent" rows and the chat budget follow.
				this.contextUsageView?.refreshSessionSoon();
			}
			// The prompt's Stop follows the turn and this chat's subagents, not only the stream.
			if (change.threads.includes(this.sessionKey) || ownTasks) {
				this.syncStreamingClass();
			}
			if (ownTasks && !change.threads.includes(this.sessionKey)) {
				// A subagent started, settled or waits: the agent server's task changes name no thread, so the
				// agents chip, the "N subagents running" card and the transcript rows follow the tasks themselves
				// (they lagged until the parent's own thread next changed, 25 s into a wait).
				this.syncAgentViews();
				// What a row shows: its state and its line (the latest activity, then the report or the error).
				const states = JSON.stringify(orchTasksOf(this.orchestrator.getState(), this.sessionKey).map(task => [task.id, task.state, task.activity, task.result?.length, task.error]));
				if (states !== this.ownTaskStates) {
					this.ownTaskStates = states;
					this.scheduleThreadRender();
				}
			}
			if (change.threads.includes(this.sessionKey)) {
				this.followAgentHandoff();
				this.followThreadModel();
				const intent = this.queuePauseIntent;
				if (intent && (intent.settled || this.queuePauseLanded(intent))) {
					this.queuePauseIntent = undefined;
				}
				this.syncQueueStack();
				this.updateSendButton();
				// A move (Project checkout or a worktree) rebinds the chat without a git event; the footer reads the binding again.
				this.contextUsageView?.refreshBranch();
				// Subagent rows and report cards read live task state; a steer still on its way may be back in the queue.
				if (change.tasks.length || this.pendingSteers.size) {
					this.scheduleThreadRender();
				}
			} else if (change.tasks.some(taskId => harnessSubagentChatId(taskId) === this.sessionKey)) {
				// A harness subagent's chat has no thread: its bar follows its task.
				this.renderSubagentBar();
				// Its error card offers Retry once the task has settled, which can land after the card drew.
				const last = this.messages.at(-1);
				if (last?.kind === 'agent' && (last.outcome === 'failed' || last.outcome === 'stopped' || last.cancelled)) {
					this.scheduleThreadRender();
				}
			}
		}));
		// "Open parent" shows only while the parent chat has no tab.
		this._register(this.editorService.onDidEditorsChange(() => this.renderSubagentBar()));
		this._register(this.browserComments().onDidChange(() => this.updateSendButton()));
		// A subagent's chat says whose it is and how it is doing: a chip at the start of the row above the composer.
		const subagentChip = this.subagentBar = $('button.volt-agent-composer-chip.volt-agent-subagent-bar.hidden');
		(subagentChip as HTMLButtonElement).type = 'button';
		// The commit review is opened and closed by its module (desktop only, like pull requests), which
		// fills this slot while it is loaded; shrunk, it is a chip in the row above the composer.
		this.commitReviewSlot = this._register(this.instantiationService.createInstance(AgentComposerTraySlot, COMMIT_REVIEW_FEATURE_ID, () => this.layoutInputEditor()));
		this.voiceChatSlot = this._register(this.instantiationService.createInstance(AgentComposerTraySlot, VOICE_CHAT_FEATURE_ID, () => this.layoutInputEditor()));
		this.pluginViewsSlot = this._register(this.instantiationService.createInstance(AgentComposerTraySlot, 'volt.pluginViews', () => this.layoutInputEditor()));
		this.composerChips = this._register(this.instantiationService.createInstance(AgentComposerChips, {
			commitReview: this.commitReviewSlot.chip,
			phone: this._register(this.instantiationService.createInstance(AgentPhoneChip)),
			agentRun: { element: subagentChip, get visible() { return !subagentChip.classList.contains('hidden'); }, onDidChange: this.onDidChangeSubagentChip.event },
			onChangesClick: () => void this.openSessionChanges(),
			onTerminalClick: () => this.surfaceHost.openTerminal(),
			onScrollToBottom: () => this.scrollThreadToEnd(),
			onCompactClick: () => this.toggleCompactFirst(),
			onStatusClick: () => {
				this.scrollThreadToEnd();
				this._onDidClickStatus.fire();
			},
			onAgentsClick: anchor => this.showAgentsMenu(anchor),
			onMultitaskPickCancel: () => this.composerQueue?.stopPicking(),
			multitaskInInput: true,
			terminalRuns: this.terminalChips,
			limitRun: this.limitChip,
			readOnlyChat: () => !!this.container?.classList.contains('subagent-chat'),
		}));
		// Two cards of one look: the agent's to-dos, then its subagents.
		const [taskMeta, taskDelegation] = this.instantiationService.invokeFunction(accessor => [accessor.get(IAgentTaskMetaService), accessor.get(IAgentTaskDelegationService)] as const);
		this.taskMeta = taskMeta;
		this.taskDelegation = taskDelegation;
		this.tasksCard = this._register(new AgentTasksCard(() => this.layoutInputEditor(), target => target.kind === 'file'
			? void this.openWorkspaceFile(target.path)
			: void this.commandService.executeCommand(OPEN_CANVAS_COMMAND_ID, target.id), {
			delegate: (item, kind, card) => this.delegateTask(item, kind, card),
			openDelegate: taskId => taskDelegation.open(this.sessionKey, taskId),
			reorder: labels => this.reorderTasks(labels),
		}));
		append(this.composerEl, this.tasksCard.element);
		// What the agent said about its list (which tasks stand alone, the order) and the tasks handed to other agents.
		this._register(Event.any(taskMeta.onDidChange, taskDelegation.onDidChange)(chatId => {
			if (chatId === this.sessionKey) {
				this.syncTasksCard();
				this._onDidChangeDock.fire();
			}
		}));
		// A rule pinned or unpinned changes what earlier turns are checked against.
		this._register(this.pins.onDidChange(chatId => {
			if (chatId === this.sessionKey && this.messages.length) {
				this.renderThread(this.stickToBottom);
			}
		}));
		// Long builds Volt watches for the agent (task_watch): their state and latest output.
		this.watchedTaskCard = this._register(this.instantiationService.createInstance(AgentWatchedTaskCard, () => this.layoutInputEditor()));
		append(this.composerEl, this.watchedTaskCard.element);
		// What the agent runs in the IDE (tests, debug sessions, tasks): state, details, Open/Stop.
		this.ideCard = this._register(this.instantiationService.createInstance(AgentIdeCard, () => this.layoutInputEditor()));
		append(this.composerEl, this.ideCard.element);
		append(this.composerEl, this.composerQueue.agentsElement);
		// The same run status chip the browser's dock shows ("Waiting for approval", "Worked 2m").
		this._register(this.onDidChangeDock(() => this.syncStatusChip()));
		this.pendingChanges = this._register(this.instantiationService.createInstance(AgentPendingChanges, {
			onOpenFile: file => this.openPendingFile(file),
			onReview: () => this.surfaceHost.openChanges('pending'),
		}));
		if (MINI_FILE_DIFF_VIEWER_ENABLED) {
			append(this.composerEl, this.pendingChanges.element);
		}
		this.landingChrome = this._register(this.instantiationService.createInstance(AgentLandingChrome, (folder: URI) => this.openLandingProject(folder)));
		this.landingChrome.setDraftContext({ prompt: () => this.inputModel?.getValue() ?? '', chatId: () => this.sessionKey });
		append(this.composerEl, this.landingChrome.element);
		const answerFiles = this.instantiationService.createInstance(AgentAttachmentStore);
		this.questionTray = this._register(new AgentQuestionTray({
			onSubmit: (requestId, response, media) => void this.answerQuestions(requestId, response, media),
			onLayout: () => this.layoutInputEditor(),
			attachments: {
				pickFiles: () => answerFiles.pickFiles(this.sessionContext.activeProject?.root),
				prepare: source => answerFiles.prepare(source),
			},
		}));
		this.budgetCard = this._register(this.instantiationService.createInstance(AgentBudgetCard, {
			chatId: () => this.input instanceof AgentEditorInput ? this.input.sessionId : undefined,
			chatBudget: this.chatBudget,
			onDidChangeLayout: () => this.layoutInputEditor(),
		}));
		append(this.composerEl, this.budgetCard.element);
		append(this.composerEl, this.questionTray.element);
		// Minimized, the queue and the questions wait as chips at the start of the chip row.
		this.composerChips?.addLeadChip(this.composerQueue.queueChip);
		this.composerChips?.addLeadChip(this.questionTray.chip);
		this.composerChips?.addLeadChip(this.budgetCard.chip);
		if (this.composerChips) {
			this.waitingChip = this._register(this.instantiationService.createInstance(AgentWaitingChip));
			this.waitingChip.setChat(this.sessionKey ? this.runtime.chatFor(this.sessionKey) : undefined);
			this.composerChips.addLeadChip(this.waitingChip);
		}
		this.commitReviewSlot?.mount(this.composerEl, this.questionTray.element);
		// The voice call's tray: above the chip row, which then stays in flow under it.
		this.voiceChatSlot?.mount(this.composerEl, this.questionTray.element);
		this.pluginViewsSlot?.mount(this.composerEl, this.questionTray.element);
		this._register(this.runtime.onDidChangeQuestions(sessionId => {
			if (sessionId === this.sessionKey) {
				this.syncQuestionTray();
			}
		}));
		// While the agent waits on questions, a letter typed into the empty composer picks that option.
		this._register(addDisposableListener(getWindow(this.container), 'keydown', e => {
			if (!this.questionTray.active || this.inputModel?.getValue() || !this.isVisible()) {
				return;
			}
			const target = e.target as HTMLElement | null;
			const doc = this.container.ownerDocument;
			if (target && target !== doc.body && !this.monacoHost.contains(target)) {
				return;
			}
			if (this.questionTray.handleKey(e)) {
				e.preventDefault();
				e.stopPropagation();
			}
		}, true));
		this.cloneBanner = append(this.composerEl, $('.volt-agent-clone-banner.hidden'));
		this.cloneBanner.setAttribute('role', 'status');
		this.renderCloneBanner();
		// A new worktree's setup steps (submodules, install scripts) with Cancel and Retry.
		this.worktreeSetupCard = this._register(this.instantiationService.createInstance(AgentWorktreeSetupCard, {
			onRetry: chatId => this.retryWorktreeSetup(chatId),
			onDidChangeHeight: () => this.layoutInputEditor(),
		}));
		append(this.composerEl, this.worktreeSetupCard.element);
		// A repository's own MCP servers wait here for the user's approval before they can start.
		this.mcpApprovalCard = this._register(this.instantiationService.createInstance(AgentMcpApprovalCard, {
			onDidDecide: () => this.prewarmAgent(),
			onDidChangeHeight: () => this.layoutInputEditor(),
		}));
		append(this.composerEl, this.mcpApprovalCard.element);
		append(this.composerEl, this.composerQueue.element);
		// The chips (run status, terminals, Changes) always sit last, right on top of the text area.
		append(this.composerEl, this.composerChips.element);
		this.voiceDictation = this._register(this.instantiationService.createInstance(AgentVoiceDictation));
		this.voiceDictation.textBefore = () => this.dictatedText.textBefore();
		this._register(this.voiceDictation.onDidChange(() => this.syncDictation()));
		const voiceContextKeys = this.instantiationService.invokeFunction(accessor => accessor.get(IContextKeyService));
		this._register(voiceContextKeys.onDidChangeContext(e => {
			if (e.affectsSome(new Set([VoiceChatActiveContext.key]))) {
				this.updateSendButton();
			}
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(VOICE_CHAT_ENABLED_SETTING)) {
				this.updateSendButton();
			}
		}));
		this._register(this.voiceDictation.onDidCommit(text => this.endDictatedText(text)));
		this._register(this.voiceDictation.onDidFail(message => this.notificationService.warn(message)));
		this.inputBox = append(this.composerEl, $('.volt-agent-input-box'));
		// Start Multitasking's "N to multitask" sits in the input, before the prompt.
		const multitaskToken = this.composerChips?.multitaskToken;
		if (multitaskToken) {
			append(this.inputBox, multitaskToken);
		}
		this.monacoHost = append(this.inputBox, $('.volt-agent-monaco.show-file-icons'));
		this.placeholderEl = append(this.monacoHost, $('.volt-agent-placeholder'));
		this.placeholderEl.setAttribute('aria-hidden', 'true');
		this.updateInputPlaceholder();

		this.toolbarEl = append(this.inputBox, $('.volt-agent-toolbar'));
		this.toolbarStartEl = append(this.toolbarEl, $('.volt-agent-toolbar-start'));
		this.toolbarEndEl = append(this.toolbarEl, $('.volt-agent-toolbar-end'));
		this.plusButton = append(this.toolbarStartEl, $('button.volt-agent-plus')) as HTMLButtonElement;
		setIconButtonTooltip(this.plusButton, localize('voltAgent.add', "Add"));
		this.plusButton.appendChild(createPlusIcon());
		// Editing a queued message: said here, beside the +, with an x that puts the composer back.
		this.queueEditChip = append(this.toolbarStartEl, $('span.volt-agent-editing-chip')) as HTMLElement;
		this.queueEditChip.hidden = true;
		this.queueEditChip.appendChild(createQueueEditIcon());
		append(this.queueEditChip, $('span.volt-agent-editing-chip-label')).textContent = localize('voltAgent.queue.editingChip', "Editing");
		const cancelQueueEdit = append(this.queueEditChip, $('button.volt-agent-editing-chip-cancel')) as HTMLButtonElement;
		cancelQueueEdit.type = 'button';
		cancelQueueEdit.setAttribute('aria-label', localize('voltAgent.queue.cancelEditLabel', "Cancel editing"));
		cancelQueueEdit.appendChild(renderIcon(Codicon.close));
		setAgentTooltip(cancelQueueEdit, localize('voltAgent.queue.cancelEditHint', "Cancel editing"), 'Esc');
		this._register(addDisposableListener(cancelQueueEdit, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.cancelQueueEdit();
		}));
		this.modeButton = append(this.toolbarStartEl, $('button.volt-agent-mode')) as HTMLButtonElement;
		this.modelButton = append(this.toolbarStartEl, $('button.volt-agent-model')) as HTMLButtonElement;
		this.openNewButton = append(this.toolbarStartEl, $('button.volt-agent-open-new')) as HTMLButtonElement;
		this.openNewButton.type = 'button';
		this.openNewButton.setAttribute('aria-label', localize('voltAgent.openInNewAgent', "Open in new agent"));
		this.openNewButton.appendChild(createOpenNewAgentIcon());
		append(this.openNewButton, $('span.volt-agent-open-new-label')).textContent = localize('voltAgent.openInNewAgentShort', "New agent");
		setAgentTooltip(this.openNewButton, localize('voltAgent.openInNewAgentHint', "Open this prompt in a new agent tab"));
		// The model button opens its picker on click and shows no card on hover: the label already names the model.

		this.updateModeButton();
		this.updateModelButton();

		this.zoomButton = append(this.toolbarEndEl, $('button.volt-agent-icon-btn.volt-agent-zoom-btn')) as HTMLButtonElement;
		this.updateZoomButton();
		const toolbarWindow = getWindow(this.toolbarEl);
		let inputBoxWidth = 0;
		const toolbarResizeObserver = new toolbarWindow.ResizeObserver(() => {
			this.scheduleToolbarLayout();
			// The composer can change width without this pane's layout() (a tab beside the chat
			// closing): lay the editor out again, or text keeps wrapping at the old width.
			const width = this.inputBox.clientWidth;
			// A switch that changed the width has laid the text out at the new one already.
			const laidOut = !!width && this.composerTextWidth === this.measureComposerTextWidth();
			// Cards above the prompt (the voice call's tray) take its width.
			this.composerEl.style.setProperty('--volt-agent-input-width', `${this.inputBox.offsetWidth}px`);
			if (width !== inputBoxWidth) {
				const first = !inputBoxWidth;
				inputBoxWidth = width;
				if (!first && width && !laidOut) {
					this.layoutInputEditor();
				}
			}
		});
		toolbarResizeObserver.observe(this.toolbarEl);
		toolbarResizeObserver.observe(this.inputBox);
		this._register(toDisposable(() => {
			toolbarResizeObserver.disconnect();
			if (this.toolbarLayoutHandle !== undefined) {
				toolbarWindow.cancelAnimationFrame(this.toolbarLayoutHandle);
				this.toolbarLayoutHandle = undefined;
			}
		}));

		this.attachButton = append(this.toolbarEndEl, $('button.volt-agent-icon-btn.volt-agent-attach-btn')) as HTMLButtonElement;
		setIconButtonTooltip(this.attachButton, localize('voltAgent.attach', "Add context"));
		this.attachButton.appendChild(renderIcon(Codicon.attach));

		// Notes beside the chat, for a longer, more detailed write-up than the composer suits (the + menu's Notes).
		const notesButton = append(this.toolbarEndEl, $('button.volt-agent-icon-btn.volt-agent-notes-btn')) as HTMLButtonElement;
		notesButton.type = 'button';
		setIconButtonTooltip(notesButton, localize('voltAgent.notes', "Notes"));
		notesButton.appendChild(createNotesIcon());
		this._register(addDisposableListener(notesButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(OPEN_NOTES_IN_TOOLS_COMMAND_ID, this.sessionKey);
		}));

		this.micButton = append(this.toolbarEndEl, $('button.volt-agent-icon-btn.volt-agent-mic-btn')) as HTMLButtonElement;
		this.micButton.type = 'button';
		setIconButtonTooltip(this.micButton, localize('voltAgent.voice', "Voice"));
		this.micButton.appendChild(createMicIcon());

		this.sendButton = append(this.toolbarEndEl, $('button.volt-agent-send')) as HTMLButtonElement;
		this.sendButton.type = 'button';
		this.updateSendButton();
		this._register(new AgentVoiceVisuals(this.inputBox, this.micButton, this.voiceDictation));

		this.contextUsageView = this._register(this.instantiationService.createInstance(AgentContextUsageView, {
			getUsageInput: () => this.contextUsageInput(),
			// Above the Changes / Commit & Push chips, which stay on the composer.
			getPanelAnchor: () => ({ parent: this.composerEl, before: this.composerChips.element }),
			getBranch: () => this.statusBranch(),
			openMoveMenu: anchor => void this.openMoveMenu(anchor),
			onWillOpenPanel: () => this.hidePlusMenu(),
			getSessionMessages: () => this.messages,
			getSessionModel: () => {
				const item = this.runtime.listCatalog().find(candidate => candidate.ref === this.currentModel);
				return this.currentModel ? { ref: this.currentModel, ...(item ? { id: item.id, label: item.label } : {}) } : undefined;
			},
			describeModel: ref => {
				const item = this.runtime.listCatalog().find(candidate => candidate.ref === ref);
				return item ? { id: item.id, label: item.label } : undefined;
			},
			revealTurn: turnId => {
				const index = this.messages.findIndex(message => message.kind === 'user' && message.id === turnId);
				this.userTurnAt(index)?.scrollIntoView({ block: 'start', inline: 'nearest' });
			},
			getSessionTasks: () => ({ chatId: this.sessionKey, tasks: Object.values(this.orchestrator.getState().tasks) }),
			openSessionAgent: (parentId, taskId) => void this.instantiationService.invokeFunction(accessor => accessor.get(IAgentSubagentChatService)).open(parentId, taskId),
			getChatBudget: () => this.chatBudget.budgetOf(this.sessionKey),
			onDidRefreshChatSpend: spend => this.chatBudget.onSpend(this.sessionKey, spend, {
				hasQueuedBehindRun: () => this.isStreaming() && this.queuedItems.length > 0 && this.orchestrator.getThread(this.sessionKey)?.pause !== 'user',
				pause: () => this.pauseQueue(),
				resume: chatId => chatId === this.sessionKey ? this.resumeQueue() : void this.orchestrator.dispatch({ type: 'queue.resume', threadId: chatId }),
			}),
			getSubagentBudget: () => {
				const spend = this.orchestrator.getThread(this.sessionKey)?.spend;
				const { budgetUsd } = requestCaps(spend, readOrchLimits(key => this.configurationService.getValue<unknown>(key)));
				return budgetUsd > 0 ? { budgetUsd, spentUsd: spend?.usd ?? 0 } : undefined;
			},
			getCompactState: () => this.compactState(),
			isCompacting: () => this.compactionRunning(),
			compact: () => this.compactContext(),
			// Nearly out of room: offer Compact context as a chip beside Changes.
			onDidRefresh: (percent, used, limit) => {
				this.contextPercent = percent;
				this.contextUsedTokens = used ?? 0;
				// The side toolbar's Context section shows the same reading (agentContextMeter.ts).
				setAgentContextReading(this.sessionKey, limit ? { percent, used: used ?? 0, limit } : undefined);
				this.syncCompactChip();
			},
		}));
		append(this.composerEl, this.contextUsageView.element);
		const accessPicker = this.accessPicker = this._register(this.instantiationService.createInstance(AgentAccessPicker, {
			sessionId: () => this.sessionKey,
			isAgent: () => this.activeIsAgent(),
			sandboxChanged: settings => {
				// Mid-run: the agent's process holds the old sandbox until it restarts, so the run moves
				// onto the new one now (the agent restarts under it and carries on from where it was).
				if (!this.isStreaming()) {
					return;
				}
				const level = settings.level === 'off'
					? localize('voltAgent.sandbox.offShort', "off")
					: settings.level === 'read-only' ? localize('voltAgent.sandbox.readOnlyShort', "read-only") : localize('voltAgent.sandbox.workspaceShort', "workspace write");
				this.continueTurn(
					localize('voltAgent.sandbox.changedMidRun.prompt', "The user changed this chat's sandbox to {0}{1} while you were working. Carry on with the task from where you left off.", level, settings.level !== 'off' ? (settings.network ? localize('voltAgent.sandbox.withNetwork', ", network on") : localize('voltAgent.sandbox.withoutNetwork', ", network off")) : ''),
					localize('voltAgent.sandbox.changedMidRun.display', "Sandbox changed, continue"));
			},
		}));
		// Permission first, then the branch. A new chat shows it above the composer instead, after
		// project, branch and machine; the landing row hides once the chat has turns (or is zoomed,
		// resized, hosted), and the picker goes back under the composer.
		const landing = this.landingChrome;
		const statusStart = this.contextUsageView.startElement;
		const placeAccess = () => {
			const onLanding = landing.element.offsetWidth > 0;
			if (onLanding && accessPicker.element.parentElement !== landing.element) {
				landing.element.appendChild(accessPicker.element);
			} else if (!onLanding && accessPicker.element.parentElement !== statusStart) {
				statusStart.prepend(accessPicker.element);
			}
			accessPicker.setInLandingRow(onLanding);
		};
		statusStart.prepend(accessPicker.element);
		const landingObserver = new (getWindow(this.container).ResizeObserver)(placeAccess);
		landingObserver.observe(landing.element);
		this._register(toDisposable(() => landingObserver.disconnect()));
		this._register(this.landingChrome.onDidChangeBranch(() => this.contextUsageView.refreshBranch()));
		// Send waits for a Run on machine that is still starting, and comes back when it is up.
		this._register(this.landingChrome.onDidChangeEnvironment(() => this.updateSendButton()));
		// The chat's worktree branch was renamed or switched (followWorktreeBranch): the pill follows.
		let shownBranch: string | undefined;
		this._register(this.history.onDidChange(() => {
			const branch = this.history.get(this.sessionKey)?.worktreeBranch;
			if (branch !== shownBranch) {
				shownBranch = branch;
				this.contextUsageView.refreshBranch();
			}
		}));
		this._register(this.history.onDidChange(() => {
			this.forkedTurnIds = undefined;
			this.syncForkButtons();
		}));
		// The agent may switch or rename the project checkout's branch (rename_branch, `git checkout -b`,
		// `git branch -m`) where no git event reaches the pill: read it again after its tools and runs.
		const branchRead = this._register(new RunOnceScheduler(() => {
			if (!this.runtime.getOrCreateSession(this.sessionKey).worktreePath) {
				void this.landingChrome?.refreshBranch();
			}
		}, 400));
		// The first send in Worktree mode makes the checkout just before the run starts.
		this._register(this.runtime.onDidEmit(e => {
			if (e.sessionId !== this.sessionKey) {
				return;
			}
			if (e.event.type === 'run.start' || e.event.type === 'notice') {
				this.contextUsageView.refreshBranch();
			} else if (e.event.type === 'tool.end' || e.event.type === 'run.end') {
				branchRead.schedule();
			}
		}));
		this.suggestEl = append(this.composerEl, $('.volt-agent-suggest'));
		this.renderSuggestChips();
		// Recent projects under the chips while the new chat has no project.
		this.landingRecents = this._register(this.instantiationService.createInstance(AgentLandingRecents, {
			hasProject: () => !!this.landingChrome?.projectRoot(),
			openProject: folder => this.openLandingProject(folder),
			ownsKey: e => {
				const target = e.target as HTMLElement | null;
				return this.isVisible() && (!target || target === this.container.ownerDocument.body || this.container.contains(target));
			},
			focusComposer: () => this.inputEditor?.focus(),
		}));
		append(this.composerEl, this.landingRecents.element);

		this.bindRuntimeSession();
		this.renderThread(true);
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENT_EDITOR_LINE_NUMBERS_SETTING) || e.affectsConfiguration('editor')) {
				this.applyCodeFont();
				this.updateComposerEditorOptions();
				this.layoutInputEditor();
			}
			if (e.affectsConfiguration(AGENT_TOOL_DENSITY_SETTING)) {
				this.renderThreadUnlessStreaming();
			}
		}));

		this.findWidget = this._register(this.instantiationService.createInstance(AgentFindWidget, this));
		this.container.appendChild(this.findWidget.getDomNode());
		// Search Chats asks a chat already on screen to land on a message; others take the request in setInput.
		this._register(onDidRequestAgentTurnReveal(sessionId => {
			if (this.input instanceof AgentEditorInput && this.input.sessionId === sessionId && this.messages.length) {
				this.revealRequestedTurn(sessionId);
			}
		}));

		// The text line is only 22px of the box: a click on the rest of it (padding, placeholder, toolbar gaps) focuses the input too.
		const blankSurfaces = new Set<EventTarget>([this.inputBox, this.monacoHost, this.placeholderEl, this.toolbarEl, this.toolbarStartEl, this.toolbarEndEl]);
		this._register(addDisposableListener(this.inputBox, 'mousedown', e => {
			if (e.button === 0 && e.target && blankSurfaces.has(e.target)) {
				e.preventDefault();
				this.inputEditor?.focus();
			}
		}));
		this._register(addDisposableListener(this.plusButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.showPlusMenu();
		}));
		this._register(addDisposableListener(this.modeButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if ((e.target as HTMLElement).closest('.volt-agent-mode-close')) {
				this.setMode('Agent');
				return;
			}
			this.showPlusMenu();
		}));
		this._register(addDisposableListener(this.modelButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.tooltip.hide();
			this.showModelDropdown();
		}));
		this._register(addDisposableListener(this.openNewButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.openEditInNewAgent();
		}));
		this._register(addDisposableListener(this.micButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.voiceDictation.toggle();
		}));
		this._register(addDisposableListener(this.sendButton, 'click', () => {
			if (this.sendKind === 'voice') {
				this.tooltip.hide();
				void this.commandService.executeCommand(START_VOICE_CHAT_COMMAND_ID, { sessionId: this.messages.length ? this.sessionKey : undefined });
				return;
			}
			if (this.sendKind === 'mic') {
				this.voiceDictation.toggle();
				return;
			}
			if (!this.composerCanSend()) {
				return;
			}
			this.send();
		}));
		this._register(addDisposableListener(this.zoomButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.toggleComposerZoom();
		}));
		this._register(addDisposableListener(this.attachButton, 'click', () => {
			this.ensureInputEditor();
			this.mentionController?.openFilePicker();
			this.inputEditor?.focus();
		}));
	}

	private selectedModel(): IModelOption | undefined {
		return this.modelPicker.selectedModel();
	}

	private modelContextWindow(model = this.selectedModel()): number {
		return resolveModelContextWindow(model, model ? this.runtime.getModelOptions(model.ref) : undefined);
	}

	private contextUsageInput(): Omit<IContextUsageInput, 'overhead'> {
		const selected = this.selectedModel();
		const catalog = this.runtime.listCatalog().filter(item => item.enabled);
		const nativeAgent = catalog.find(item => item.ref === this.currentModel)?.capabilities.nativeAgent;
		const hasTranscript = this.messages.length > 0;
		return {
			messages: this.messages,
			draft: this.inputModel?.getValue() ?? '',
			reportedUsed: hasTranscript ? this.sessionTokensUsed : undefined,
			reportedLimit: hasTranscript ? this.sessionTokensWindow : undefined,
			modelWindow: this.modelContextWindow(selected),
			modelName: selected?.name,
			nativeAgent,
			models: this.catalog.map(model => ({
				ref: model.ref,
				name: model.name,
				family: model.family,
				provider: providerFamilyLabel(model.providerId),
				window: this.modelContextWindow(model),
				active: model.ref === this.currentModel,
			})),
		};
	}

	/**
	 * The context meter re-reads the whole conversation; while a reply streams that runs at most
	 * every {@link CONTEXT_USAGE_STREAM_MS}, and right away otherwise (a turn's end included).
	 */
	private refreshContextUsage(): void {
		if (!this.isStreaming()) {
			this.contextUsageTimer?.dispose();
			this.contextUsageTimer = undefined;
			this.refreshContextUsageNow();
			return;
		}
		if (this.contextUsageTimer) {
			return;
		}
		const wait = CONTEXT_USAGE_STREAM_MS - (Date.now() - this.contextUsageAt);
		if (wait <= 0) {
			this.refreshContextUsageNow();
			return;
		}
		this.contextUsageTimer = disposableTimeout(() => {
			this.contextUsageTimer?.dispose();
			this.contextUsageTimer = undefined;
			this.refreshContextUsageNow();
		}, wait);
	}

	/**
	 * The draft counts toward the context meter: recounted at most every {@link DRAFT_USAGE_MS} while
	 * the user types, not on the keystroke (about 1 ms of every key, reading the model's options).
	 */
	private refreshContextUsageForDraft(): void {
		this.draftUsageTimer ??= disposableTimeout(() => {
			this.draftUsageTimer = undefined;
			this.refreshContextUsage();
		}, DRAFT_USAGE_MS);
	}

	private draftUsageTimer: IDisposable | undefined;

	private refreshContextUsageNow(): void {
		this.contextUsageAt = Date.now();
		this.contextUsageView?.refresh();
	}

	private activeIsAgent(): boolean {
		return this.runtime.listCatalog().find(item => item.ref === this.currentModel)?.kind === 'agent';
	}

	private updateModeButton(): void {
		// Another chat's mode is simply shown: the width animation reads the layout twice in the middle of a switch.
		const fromWidth = this.switchingChat ? 0 : this.modeButton.offsetWidth;
		this.modeButton.replaceChildren();
		const option = MODE_OPTIONS.find(item => item.id === this.currentMode) ?? MODE_OPTIONS[0];
		const chip = option.id !== 'Agent';
		this.modeButton.classList.toggle('hidden', !chip);
		this.modeButton.classList.toggle('chip', chip);
		if (chip) {
			this.modeButton.appendChild(createModeIcon(option.icon));
			const label = append(this.modeButton, $('span.volt-agent-mode-label'));
			label.textContent = option.label;
			const close = append(this.modeButton, $('button.volt-agent-mode-close')) as HTMLButtonElement;
			setAgentTooltip(close, localize('voltAgent.clearMode', "Back to Agent"));
			close.appendChild(renderIcon(Codicon.close));
		}
		setAgentTooltip(this.modeButton, chip
			? localize('voltAgent.modeChipHint', "{0} - click x or press Tab to return", option.label)
			: localize('voltAgent.modeCycleHint', "{0} - Tab / Shift+Tab for Plan", this.currentMode));
		this.container.dataset.mode = normalizeVoltMode(this.currentMode);
		this.animateChipWidth(this.modeButton, fromWidth);
		this.renderSuggestChips();
	}

	private animateChipWidth(chip: HTMLElement, fromWidth: number): void {
		chip.style.width = '';
		chip.style.maxWidth = '';
		const toWidth = fromWidth > 0 ? chip.offsetWidth : 0;
		if (fromWidth > 0 && fromWidth !== toWidth) {
			chip.style.maxWidth = `${fromWidth}px`;
			chip.getBoundingClientRect();
			chip.style.maxWidth = `${toWidth}px`;
			const clear = (e: TransitionEvent) => {
				if (e.target !== chip || e.propertyName !== 'max-width') {
					return;
				}
				chip.style.maxWidth = '';
				chip.removeEventListener('transitionend', clear);
			};
			chip.addEventListener('transitionend', clear);
		}
		this.scheduleToolbarLayout();
	}

	private scheduleToolbarLayout(): void {
		if (!this.toolbarEl || this.toolbarLayoutHandle !== undefined) {
			return;
		}
		const win = getWindow(this.toolbarEl);
		this.toolbarLayoutHandle = win.requestAnimationFrame(() => {
			this.toolbarLayoutHandle = undefined;
			this.layoutToolbar();
		});
	}

	/**
	 * Collapse the composer toolbar as width shrinks. The mode chip ("Multitask") goes icon-only first,
	 * then the model title truncates as one string down to 80px, then goes icon-only.
	 */
	private layoutToolbar(): void {
		const toolbar = this.toolbarEl;
		if (!toolbar || !this.toolbarStartEl || !this.toolbarEndEl) {
			return;
		}
		const win = getWindow(toolbar);
		const wasCompactMode = toolbar.classList.contains('compact-mode');
		toolbar.classList.remove('compact-mode', 'compact-model', 'compact-model-truncate', 'compact-model-icon', 'compact-access', 'compact-open-new', 'hide-zoom', 'hide-attach', 'toolbar-wrap');
		this.modeButton.style.removeProperty('width');
		this.modelButton.style.removeProperty('width');
		this.modeButton.style.removeProperty('max-width');
		this.modelButton.style.removeProperty('max-width');
		const modelLabel = this.modelButton.querySelector('.volt-agent-model-label') as HTMLElement | null;
		modelLabel?.style.removeProperty('width');
		modelLabel?.style.removeProperty('max-width');

		// The one-line follow-up pill lays the toolbar's groups out around the input (the toolbar is
		// display: contents, so it has no width of its own): keep room for the input there instead.
		if (this.inputBox.classList.contains('follow-up') && !this.inputBox.classList.contains('multiline')) {
			this.layoutPillToolbar(toolbar, wasCompactMode);
			return;
		}

		const styles = win.getComputedStyle(toolbar);
		const available = toolbar.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
		if (available <= 0) {
			return;
		}

		const gap = parseFloat(styles.columnGap || styles.gap) || 8;
		this.modeButton.style.minWidth = 'max-content';
		this.modelButton.style.minWidth = 'max-content';
		const startNatural = this.groupUsedWidth(this.toolbarStartEl);
		const endNatural = this.groupUsedWidth(this.toolbarEndEl);
		const modelNatural = this.modelButton.offsetWidth;
		this.modeButton.style.removeProperty('min-width');
		this.modelButton.style.removeProperty('min-width');

		let deficit = startNatural + endNatural + gap - available;
		if (deficit <= 0) {
			this.syncModelTooltip();
			return;
		}

		if (this.modeButton.classList.contains('chip')) {
			const modeNatural = this.modeButton.offsetWidth;
			toolbar.classList.add('compact-mode');
			deficit -= Math.max(0, modeNatural - this.modeButton.offsetWidth);
			if (deficit <= 0) {
				this.syncModelTooltip();
				return;
			}
		}

		const MODEL_LABEL_MIN = 80;
		if (modelLabel) {
			const labelNatural = modelLabel.scrollWidth;
			const chrome = Math.max(0, this.modelButton.offsetWidth - modelLabel.offsetWidth);
			const shrink = Math.min(deficit, Math.max(0, labelNatural - MODEL_LABEL_MIN));
			if (shrink > 0) {
				toolbar.classList.add('compact-model-truncate');
				const labelWidth = Math.max(MODEL_LABEL_MIN, labelNatural - shrink);
				modelLabel.style.width = `${labelWidth}px`;
				modelLabel.style.maxWidth = `${labelWidth}px`;
				this.modelButton.style.maxWidth = `${chrome + labelWidth}px`;
				deficit -= shrink;
			}
			if (deficit <= 0) {
				this.syncModelTooltip();
				return;
			}
		}

		toolbar.classList.add('compact-model-icon');
		this.syncModelTooltip();
		deficit -= Math.max(0, modelNatural - this.modelButton.offsetWidth);
		if (deficit <= 0) {
			return;
		}

		if (this.openNewButton && getWindow(this.openNewButton).getComputedStyle(this.openNewButton).display !== 'none') {
			const openNatural = this.openNewButton.offsetWidth;
			toolbar.classList.add('compact-open-new');
			deficit -= Math.max(0, openNatural - this.openNewButton.offsetWidth);
			if (deficit <= 0) {
				return;
			}
		}

		deficit -= this.zoomButton.offsetWidth + gap;
		toolbar.classList.add('hide-zoom');
		if (deficit <= 0) {
			return;
		}

		toolbar.classList.add('toolbar-wrap');
	}

	/** The pill: mode chip to its icon, then the model to its icon, while the input has under 120px. */
	private layoutPillToolbar(toolbar: HTMLElement, wasCompactMode: boolean): void {
		const PILL_INPUT_MIN = 120;
		const styles = getWindow(this.inputBox).getComputedStyle(this.inputBox);
		const available = this.inputBox.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
		if (available > 0) {
			const gap = parseFloat(styles.columnGap || styles.gap) || 0;
			const need = () => this.groupUsedWidth(this.toolbarStartEl) + this.groupUsedWidth(this.toolbarEndEl) + PILL_INPUT_MIN + gap * 2;
			if (need() > available && this.modeButton.classList.contains('chip')) {
				toolbar.classList.add('compact-mode');
			}
			if (need() > available) {
				toolbar.classList.add('compact-model-icon');
			}
		}
		this.syncModelTooltip();
		// The input's editor was laid out at the old width; it has to follow the chip.
		if (wasCompactMode !== toolbar.classList.contains('compact-mode')) {
			this.layoutInputEditor();
		}
	}

	private groupUsedWidth(group: HTMLElement): number {
		const kids = Array.from(group.children).filter(el => {
			return getWindow(el).getComputedStyle(el).display !== 'none';
		}) as HTMLElement[];
		if (!kids.length) {
			return 0;
		}
		const gap = parseFloat(getWindow(group).getComputedStyle(group).columnGap || getWindow(group).getComputedStyle(group).gap) || 8;
		return kids.reduce((sum, el) => sum + el.offsetWidth, 0) + gap * (kids.length - 1);
	}

	private syncModelTooltip(): void {
		this.modelButton.removeAttribute('title');
	}

	private updateZoomButton(): void {
		this.zoomButton.replaceChildren();
		this.zoomButton.appendChild(createExpandIcon(this.composerZoomed));
		setAgentTooltip(this.zoomButton, this.composerZoomed
			? localize('voltAgent.zoomOut', "Restore composer size")
			: localize('voltAgent.zoomIn', "Expand composer"));
	}

	private toggleComposerZoom(): void {
		this.setComposerZoomed(!this.composerZoomed);
		scheduleAtNextAnimationFrame(getWindow(this.container), () => this.layoutInputEditor());
		this.inputEditor?.focus();
	}

	private setComposerZoomed(zoomed: boolean): void {
		this.composerZoomed = zoomed;
		this.container.classList.toggle('zoomed', zoomed);
		if (!zoomed) {
			this.applyComposerHeight(undefined);
		} else {
			this.composerHeight = undefined;
			this.composerEl.style.height = '';
			this.composerEl.style.flex = '';
			this.container.classList.remove('resized');
			this.updateComposerEditorOptions();
			this.layoutInputEditor();
		}
		const input = this.input;
		if (input instanceof AgentEditorInput) {
			input.composerZoomed = zoomed;
			if (zoomed) {
				input.composerHeight = undefined;
			}
		}
		this.updateZoomButton();
		this.updateComposerEditorOptions();
	}

	private applyComposerHeight(height: number | undefined): void {
		if (height !== undefined) {
			const min = 140;
			const max = Math.max(min, this.container.clientHeight - 72);
			height = Math.min(max, Math.max(min, height));
		}
		this.composerHeight = height;
		if (height === undefined) {
			this.composerEl.style.height = '';
			this.composerEl.style.flex = '';
			this.container.classList.remove('resized');
		} else {
			this.composerEl.style.height = `${height}px`;
			this.composerEl.style.flex = '0 0 auto';
			this.container.classList.add('resized');
		}
		const input = this.input;
		if (input instanceof AgentEditorInput) {
			input.composerHeight = height;
		}
		this.updateComposerEditorOptions();
		this.layoutInputEditor();
	}

	private showAgentLineNumbers(): boolean {
		return this.configurationService.getValue<boolean>(AGENT_EDITOR_LINE_NUMBERS_SETTING) === true;
	}

	private codeFontFamily(): string {
		const configured = this.configurationService.getValue<string>('editor.fontFamily');
		return configured && configured !== 'default' ? configured : EDITOR_FONT_DEFAULTS.fontFamily;
	}

	private applyCodeFont(): void {
		const font = this.codeFontFamily();
		this.container?.style.setProperty('--volt-code-font', font);
		this.threadEl?.style.setProperty('--volt-code-font', font);
		this.threadInner?.style.setProperty('--volt-code-font', font);
	}

	private getWorkbenchEditorOptions(): ICodeEditorOptions {
		const value = this.textResourceConfigurationService.getValue<ICodeEditorOptions>(this.inputModel?.uri, 'editor');
		return isObject(value) ? deepClone(value) : Object.create(null) as ICodeEditorOptions;
	}

	private getAgentInputEditorOptions(forEdit = false): ICodeEditorOptions {
		const editorConfiguration = this.getWorkbenchEditorOptions();
		const expanded = !forEdit && (this.composerZoomed || this.composerHeight !== undefined);
		const showLineNumbers = this.showAgentLineNumbers();
		if (forEdit) {
			this.editMonacoHost?.classList.toggle('has-line-numbers', showLineNumbers);
		} else {
			this.monacoHost?.classList.toggle('has-line-numbers', showLineNumbers);
		}
		return {
			...editorConfiguration,
			fontFamily: VOLT_FONT_FAMILY,
			fontSize: 14,
			fontWeight: '300',
			lineHeight: 22,
			wordWrap: 'on',
			wordWrapOverride2: 'on',
			wrappingStrategy: 'advanced',
			wrappingIndent: 'none',
			cursorStyle: 'line',
			cursorWidth: 1,
			cursorBlinking: forEdit ? editorConfiguration.cursorBlinking : this.caretRest?.override() ?? editorConfiguration.cursorBlinking,
			renderLineHighlight: 'none',
			renderLineHighlightOnlyWhenFocus: false,
			guides: {
				indentation: false,
				highlightActiveIndentation: false,
				bracketPairs: false,
				bracketPairsHorizontal: false,
			},
			lineNumbers: showLineNumbers ? 'on' : 'off',
			lineNumbersMinChars: 1,
			lineDecorationsWidth: 0,
			glyphMargin: false,
			folding: false,
			overviewRulerLanes: expanded ? 3 : 0,
			fixedOverflowWidgets: true,
			automaticLayout: false,
			dropIntoEditor: { enabled: true },
			scrollBeyondLastLine: false,
			acceptSuggestionOnEnter: 'off',
			quickSuggestions: { other: 'off', comments: 'off', strings: 'off' },
			suggestOnTriggerCharacters: false,
			// Predictions of the message being typed; whether they run is the Tab & Prediction setting.
			inlineSuggest: { ...editorConfiguration.inlineSuggest, enabled: true, showToolbar: 'never' },
			ariaLabel: forEdit
				? localize('voltAgent.editAria', "Edit message")
				: localize('voltAgent.inputAria', "Agent input"),
			scrollbar: {
				// A draft that fits shows no scrollbar (a line's few pixels of padding made one flash beside it).
				vertical: forEdit || this.inputOverflows ? 'auto' : 'hidden',
				horizontal: 'hidden',
				verticalScrollbarSize: 10,
				useShadows: false,
				alwaysConsumeMouseWheel: false,
				handleMouseWheel: true,
			},
			...(expanded ? {} : { minimap: { enabled: false } }),
			stickyScroll: { enabled: false },
			editContext: false,
		};
	}

	private updateComposerEditorOptions(): void {
		this.inputEditor?.updateOptions(this.getAgentInputEditorOptions());
		this.editEditor?.updateOptions(this.getAgentInputEditorOptions(true));
	}

	private scheduleChatSave(): void {
		const sessionId = this.sessionKey;
		if (!sessionId || !this.surfaceHost) {
			return;
		}
		const scrollTop = this.threadScroll?.getScrollPosition().scrollTop;
		const win = getWindow(this.container);
		if (this.chatSaveTimer !== undefined) {
			win.clearTimeout(this.chatSaveTimer);
		}
		this.chatSaveTimer = win.setTimeout(() => {
			this.chatSaveTimer = undefined;
			this.surfaceHost.rememberChat(sessionId, { followTail: this.stickToBottom, scrollTop });
		}, 200);
	}

	private persistInputState(): void {
		const input = this.input;
		if (!(input instanceof AgentEditorInput) || input !== this.stateInput) {
			return;
		}
		input.messages = this.messages;
		input.contextUsed = this.messages.length ? this.sessionTokensUsed : undefined;
		input.contextWindow = this.messages.length ? this.sessionTokensWindow : undefined;
		if (this.inputModel) {
			input.draft = this.inputModel.getValue();
			input.draftMentions = this.mentionController?.displayMentions() ?? [];
			input.setHasUnsavedContent(!!input.draft.trim());
		}
		input.composerZoomed = this.composerZoomed;
		input.composerHeight = this.composerHeight;
		input.queueExpanded = this.queuedItems.length > 0;
		input.scheduleDraftSave();
	}

	/**
	 * Keeps where the composer of the chat being left was scrolled to, with its caret and selection, so
	 * coming back to the chat shows the draft where it was left (see {@link restoreComposerView}).
	 */
	private saveComposerView(): void {
		const input = this.stateInput;
		const state = this.inputEditor?.saveViewState();
		if (input && state && this.inputModel) {
			input.draftView = { draft: this.inputModel.getValue(), state };
		}
	}

	/** Puts the composer's scroll, caret and selection back for `input`'s draft. Runs after the switch's layout, so the scroll holds. */
	private restoreComposerView(input: AgentEditorInput): void {
		const view = input.draftView;
		if (view && this.inputEditor && this.inputModel?.getValue() === view.draft) {
			this.inputEditor.restoreViewState(view.state);
		}
	}

	private onInnerScroll(target: EventTarget | null): void {
		if (!isHTMLElement(target) || target === this.threadInner || this.switchingChat) {
			return;
		}
		this.movedScrollers.add(target);
		this.scrollNoteTimer.value ??= disposableTimeout(() => this.noteInnerScrolls(), 150);
	}

	/** Records where the scrollers that moved are, for the shown chat. */
	private noteInnerScrolls(): void {
		this.scrollNoteTimer.clear();
		const chat = this.stateInput?.sessionId;
		const moved = [...this.movedScrollers];
		this.movedScrollers.clear();
		if (!chat) {
			return;
		}
		for (const el of moved) {
			const key = this.innerScrollerKey(el);
			if (!key) {
				continue;
			}
			if (el.scrollTop > 0) {
				// Moved by hand (a scroller not drawn yet reports 0): it is not put back over that.
				this.scrollMemory.settle(key);
			}
			this.scrollMemory.record(chat, key, el.scrollTop);
		}
	}

	/** The shown chat's scrollers with `className`, in document order: not the composer's editors, not a parked chat's. */
	private innerScrollers(className: string): HTMLElement[] {
		const found: HTMLElement[] = [];
		for (const el of this.container.getElementsByClassName(className)) {
			if (isHTMLElement(el) && !el.closest('.parked, .monaco-editor')) {
				found.push(el);
			}
		}
		return found;
	}

	/** Names a scroller by its own Volt class and its place among the shown chat's elements of that class. */
	private innerScrollerKey(el: HTMLElement): string | undefined {
		if (!el.isConnected || el.closest('.parked, .monaco-editor')) {
			return undefined;
		}
		const className = [...el.classList].find(name => name.startsWith('volt-'));
		const index = className ? this.innerScrollers(className).indexOf(el) : -1;
		return index < 0 ? undefined : `${className}#${index}`;
	}

	/**
	 * Puts the shown chat's inner scrollers back where it left them. A card drawn after the switch
	 * cannot hold its position yet, so it is tried again a few times, then given up on.
	 */
	private restoreInnerScrolls(attempt = 0): void {
		for (const [key, scrollTop] of [...this.scrollMemory.waiting()]) {
			const at = key.lastIndexOf('#');
			const el = this.innerScrollers(key.slice(0, at))[Number(key.slice(at + 1))];
			if (el && el.scrollHeight - el.clientHeight >= scrollTop - 1) {
				el.scrollTop = scrollTop;
				this.scrollMemory.settle(key);
			}
		}
		const delays = [100, 300, 800];
		if (!this.scrollMemory.waiting().size || attempt >= delays.length) {
			this.scrollMemory.expire();
			this.scrollRestoreTimer.clear();
			return;
		}
		this.scrollRestoreTimer.value = disposableTimeout(() => this.restoreInnerScrolls(attempt + 1), delays[attempt]);
	}

	/** Shows chat `input` in the pane: its thread (from `firstScreen` while its transcript is still read), mode and draft. */
	private restoreInputState(input: AgentEditorInput, firstScreen?: IAgentMessage[]): void {
		this.saveComposerView();
		// Still the chat being left: what moved in it is noted before its cards are redrawn.
		this.noteInnerScrolls();
		this.scrollMemory.show(input.sessionId);
		this.clearFindHighlights();
		this.resetCompactChip();
		this.stashThread();
		this.thinkingStore.clear();
		this.messages = firstScreen ?? input.messages;
		this.stateInput = input;
		// A side chat with a conversation shows it; an empty one stays the compact composer.
		this.syncHostedChrome();
		this.sessionTokensUsed = input.contextUsed;
		this.sessionTokensWindow = input.contextWindow;
		this.editingUserIndex = undefined;
		this.queueEdit = undefined;
		this.syncQueueEditControls();
		this.promptHistory.reset();
		this.clearEditComposer();
		const chat = this.surfaceHost.chatView(input.sessionId);
		const followTail = chat.followTail !== false;
		this.stickToBottom = followTail;
		this.restoringChat = true;
		this.applyChatMode(input);
		this.syncComposerPlacement();
		const stashed = this.adoptStashedThread(input);
		if (!stashed || (stashed.stale && !this.canRenderTail() && !this.canAppendThread())) {
			// Following the end: the older exchanges are off screen and can wait for an idle moment.
			this.renderThread(followTail, followTail);
			this.threadRestore = this.headEnd > 0 ? 'tail first' : 'full';
		} else {
			this.threadRestore = stashed.stale ? 'stale tail' : 'stashed';
			if (stashed.stale) {
				this.renderThreadTail(followTail);
			}
			if (followTail) {
				this.fillDrawnViewport();
			}
			this.finishThreadRender(followTail);
			this.tickMeta();
		}
		this.threadInput = input;
		this.jobWaitRows.setChat(this.sessionKey);
		this.waitingChip?.setChat(this.sessionKey ? this.runtime.chatFor(this.sessionKey) : undefined);
		this.standingOrderRows.setChat(this.sessionKey);
		if (!followTail && chat.scrollTop !== undefined) {
			this.threadScroll.setScrollPosition({ scrollTop: chat.scrollTop });
		}
		this.restoringChat = false;
		// Taken first: setValue fires the content listener, which saves the composer's chips (the
		// last chat's, or none) over this chat's own, and its images were lost on the way back.
		const draft = input.draft;
		const draftMentions = input.draftMentions;
		this.mentionController?.clear();
		if (this.inputModel && this.inputModel.getValue() !== draft) {
			this.inputModel.setValue(draft);
		}
		this.mentionController?.restoreMentions(draftMentions);
		input.draft = draft;
		input.draftMentions = this.mentionController?.displayMentions() ?? draftMentions;
		this.setComposerZoomed(input.composerZoomed);
		this.migrateDraftQueue(input);
		this.syncQueueStack();
		this.updateSendButton();
		input.setHasUnsavedContent(!!input.draft.trim());
		this.updateInputPlaceholder();
		if (!this.switchingChat) {
			this.refreshContextUsage();
		}
	}

	/** A chat keeps its own mode; a new one starts in Agent, as Cursor's do, not in the last chat's Debug or Plan. */
	private applyChatMode(input: AgentEditorInput): void {
		const savedMode = input.chosenMode ?? input.restoredMode;
		const mode = (savedMode && MODE_OPTIONS.find(item => item.id.toLowerCase() === savedMode.toLowerCase())?.id) || MODE_OPTIONS[0].id;
		if (mode !== this.currentMode) {
			this.currentMode = mode;
			this.updateModeButton();
			this.updateInputPlaceholder();
			this.composerQueue?.setMode(mode);
		}
	}

	private inputPlaceholderText(): string {
		if (this.questionTray?.active) {
			return localize('voltAgent.questionDetailsPlaceholder', "Add more optional details...");
		}
		if (this.editingQueueHere) {
			return localize('voltAgent.queue.editingPlaceholder', "Editing queued message...");
		}
		if (this.currentMode === 'Plan') {
			return localize('voltAgent.planPlaceholder', "Plan changes");
		}
		if (this.currentMode === 'Debug') {
			return localize('voltAgent.debugPlaceholder', "Debug issue");
		}
		if (this.currentMode === 'Ask') {
			return localize('voltAgent.askPlaceholder', "Ask a question");
		}
		if (this.isMultitaskAgentChat()) {
			return localize('voltAgent.multitaskAgentPlaceholder', "Send a follow-up to this agent");
		}
		if (this.currentMode === 'Multitask') {
			return localize('voltAgent.multitaskPlaceholder', "Run subagents");
		}
		return this.isFollowUpComposer()
			? localize('voltAgent.followUpPlaceholder', "Send follow-up")
			: localize('voltAgent.inputPlaceholder', "Plan, Build, / for skills, @ for context");
	}

	private updateInputPlaceholder(): void {
		if (!this.placeholderEl) {
			return;
		}
		this.placeholderEl.textContent = this.inputPlaceholderText();
		const empty = !(this.inputModel?.getValue());
		// Typing replaces a suggested next message; another chat in this editor never shows this one's.
		if (this.nextPrompt && (!empty || this.nextPrompt.session !== this.sessionKey)) {
			this.clearNextPrompt();
		}
		this.placeholderEl.classList.toggle('hidden', !empty || !!this.nextPrompt);
	}

	// --- The next message, suggested when the agent is done -------------------------------------

	/**
	 * Once the agent's reply is done and nothing is typed, the prediction model guesses the user's
	 * next message ("nice. commit it and push"); it shows in the empty composer with a Tab chip, even
	 * before the composer is focused. Tab (or a click) takes it, typing replaces it.
	 */
	private requestNextPrompt(): void {
		this.nextPromptRun.clear();
		const session = this.sessionKey;
		const last = this.messages.at(-1);
		if (!last || last.kind !== 'agent' || this.hasDraft() || this.editingUserIndex !== undefined || this.container.classList.contains('subagent-chat')) {
			return;
		}
		const prediction = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltPredictionService));
		if (!prediction) {
			return;
		}
		const lastPrompt = [...this.messages].reverse().find(message => message.kind === 'user')?.text;
		const context = this.composerPredictionContext();
		const cts = new CancellationTokenSource();
		this.nextPromptRun.value = toDisposable(() => cts.dispose(true));
		void prediction.predictNextPrompt({ transcript: context.transcript, vocabulary: context.vocabulary, activity: context.activity, lastPrompt }, cts.token).then(text => {
			if (!text || cts.token.isCancellationRequested || this.sessionKey !== session || this.hasDraft() || this.isStreaming() || this.messages.at(-1) !== last) {
				return;
			}
			this.showNextPrompt(text);
		}, () => undefined);
	}

	private showNextPrompt(text: string): void {
		if (!this.monacoHost) {
			return;
		}
		this.nextPrompt = { text, session: this.sessionKey };
		if (!this.nextPromptEl) {
			// The placeholder's class too: it sits exactly where the placeholder does in every composer layout.
			const el = this.nextPromptEl = append(this.monacoHost, $('.volt-agent-placeholder.volt-agent-next-prompt'));
			// Only its Tab chip takes it on click. The text lets clicks through (CSS), so clicking the
			// composer just focuses it and the suggestion stays until Tab or typing.
			this._register(addDisposableListener(el, 'mousedown', e => {
				if (!(e.target instanceof Element) || !e.target.closest('.volt-agent-next-prompt-key')) {
					return;
				}
				e.preventDefault();
				this.acceptNextPrompt();
			}));
			this._register(toDisposable(() => el.remove()));
		}
		const el = this.nextPromptEl;
		el.replaceChildren();
		append(el, $('span.volt-agent-next-prompt-text')).textContent = text;
		const chip = append(el, $('span.volt-agent-next-prompt-key'));
		chip.textContent = localize('voltAgent.nextPrompt.key', "Tab");
		chip.setAttribute('role', 'button');
		chip.setAttribute('aria-label', localize('voltAgent.nextPrompt.aria', "Suggested message: {0}. Press Tab to use it", text));
		setAgentTooltip(chip, localize('voltAgent.nextPrompt.tip', "A guess at your next message. Press Tab or click here to use it; just type to write your own"));
		el.classList.remove('hidden');
		this.updateInputPlaceholder();
	}

	private clearNextPrompt(): void {
		this.nextPromptRun.clear();
		if (!this.nextPrompt) {
			return;
		}
		this.nextPrompt = undefined;
		this.nextPromptEl?.classList.add('hidden');
		this.updateInputPlaceholder();
	}

	/** Puts the suggested message in the composer, ready to send or edit. False when none shows. */
	private acceptNextPrompt(): boolean {
		const next = this.nextPrompt;
		if (!next || next.session !== this.sessionKey || this.hasDraft()) {
			return false;
		}
		this.clearNextPrompt();
		this.setComposerContent(next.text, undefined);
		this.inputEditor?.focus();
		return true;
	}

	private syncUnsavedState(): void {
		const input = this.input;
		if (!(input instanceof AgentEditorInput) || input !== this.stateInput) {
			return;
		}
		const draft = this.inputModel?.getValue() ?? '';
		input.draft = draft;
		input.draftMentions = this.mentionController?.displayMentions() ?? [];
		// The mode token alone (Alt+Enter) is not something the user wrote.
		input.setHasUnsavedContent(!!draft.trim() && !this.mentionController?.isModeOnlyDraft());
		input.scheduleDraftSave();
	}

	private updateModelButton(): void {
		this.renderModelButton(this.modelButton, true);
		if (this.editModelButton) {
			this.renderModelButton(this.editModelButton, false);
		}
		this.refreshContextUsage();
	}

	private renderModelButton(button: HTMLButtonElement, animate: boolean): void {
		// Catalog and profile events fire for more than the picked model (and while typing): only a
		// chip whose content really changed is rebuilt, so its hover and width transitions never restart.
		const next = button.ownerDocument.createElement('button');
		next.className = button.className;
		this.modelPicker.renderTrigger(next);
		next.appendChild(createChevronIcon());
		if (button.childElementCount && next.innerHTML === button.innerHTML && next.className === button.className) {
			return;
		}
		const fromWidth = animate ? button.offsetWidth : 0;
		button.className = next.className;
		button.replaceChildren(...next.childNodes);
		if (animate) {
			this.animateChipWidth(button, fromWidth);
		}
	}

	private showModelDropdown(anchor?: HTMLButtonElement): void {
		this.tooltip.hide();
		const target = anchor ?? this.modelButton;
		const focus = target === this.editModelButton
			? () => this.editEditor?.focus()
			: () => this.inputEditor?.focus();
		this.modelPicker.show(target, focus);
	}

	private cycleEffort(): void {
		this.modelPicker.cycleEffort();
	}

	private bindDropdownDismiss(store: DisposableStore, menu: HTMLElement, anchor: HTMLElement): void {
		const hideIfOutside = (target: EventTarget | null) => {
			if (!(target instanceof Node)) {
				return;
			}
			if (menu.contains(target) || anchor.contains(target)) {
				return;
			}
			this.contextViewService.hideContextView();
		};
		store.add(addDisposableListener(getWindow(menu).document, 'mousedown', e => hideIfOutside(e.target), true));
		store.add(addDisposableListener(getWindow(menu), 'keydown', e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				this.contextViewService.hideContextView();
				this.inputEditor?.focus();
			}
		}));
	}

	setMode(id: string): void {
		if (this.currentMode === id) {
			return;
		}
		this.currentMode = id;
		this.updateModeButton();
		this.updateInputPlaceholder();
		this.composerQueue?.setMode(id);
		if (this.input instanceof AgentEditorInput) {
			this.input.recordMode(normalizeVoltMode(id));
		}
	}

	private togglePlan(): void {
		this.setMode(this.currentMode === 'Plan' ? 'Agent' : 'Plan');
	}

	private hidePlusMenu(): void {
		this.plusMenu?.dispose();
		this.plusMenu = undefined;
	}

	private showPlusMenu(source: 'main' | 'edit' = 'main'): void {
		if (this.plusMenu) {
			this.hidePlusMenu();
			return;
		}
		this.tooltip.hide();
		this.contextUsageView?.hidePanels();
		const edit = source === 'edit' && !!this.editInputBox;
		const anchor = edit && this.editInputBox ? this.editInputBox : this.inputBox;
		const focusComposer = () => edit ? this.editEditor?.focus() : this.inputEditor?.focus();
		const selected = this.selectedModel();
		const handle: IVoltMenuHandle = showAgentPlusMenu(this.contextViewService, {
			anchor,
			// The chips float just above the prompt; the menu opens over them, not on them.
			above: () => !edit && this.composerChips.element.classList.contains('is-visible') && this.composerChips.element.offsetHeight ? this.composerChips.element : undefined,
			modes: MODE_OPTIONS,
			currentMode: this.currentMode,
			modeActions: edit ? [] : ['notes'],
			actions: edit ? ['files', 'attachFile', 'image', 'video', 'openFile', 'terminal', 'browser', 'model', 'mcp'] : ['files', 'attachFile', 'image', 'video', 'openFile', 'terminal', 'browser', 'model', 'mcp', 'schedule'],
			modelName: this.modelAuto
				? localize('voltAgent.auto', "Auto")
				: selected
					? [this.modelPicker.modelProviderLabel(selected), selected.name].filter(Boolean).join(' ') || undefined
					: undefined,
			onMode: id => {
				this.setMode(id);
				focusComposer();
			},
			onAction: action => {
				switch (action) {
					case 'notes':
						void this.commandService.executeCommand(OPEN_NOTES_IN_TOOLS_COMMAND_ID, this.sessionKey);
						return;
					case 'files':
						if (edit) {
							this.ensureEditComposer();
							this.editMentionController?.openFilePicker();
						} else {
							this.ensureInputEditor();
							this.mentionController?.openFilePicker();
						}
						focusComposer();
						return;
					case 'image':
					case 'video':
					case 'attachFile':
						void this.pickMedia(edit, action);
						return;
					case 'openFile':
						void this.surfaceHost.openFileFromDialog();
						return;
					case 'terminal':
						this.surfaceHost.openTerminal();
						return;
					case 'browser':
						this.surfaceHost.openBrowser();
						return;
					case 'model':
						scheduleAtNextAnimationFrame(getWindow(anchor), () => this.showModelDropdown(edit ? this.editModelButton : this.modelButton));
						return;
					case 'mcp':
						void this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID);
						return;
					case 'schedule':
						// The composer's text becomes the scheduled prompt; runs go to this chat by default.
						void this.commandService.executeCommand(NEW_AUTOMATION_COMMAND_ID, {
							threadId: this.sessionKey,
							prompt: this.inputModel?.getValue().trim() || undefined,
							mode: this.currentMode,
						});
						return;
				}
			},
			onHide: () => {
				if (this.plusMenu === handle) {
					this.plusMenu = undefined;
				}
			},
		});
		this.plusMenu = handle;
	}

	/** "+" > Image / Video / File...: pick files from disk and attach them at the cursor. */
	private async pickMedia(edit: boolean, kind: 'image' | 'video' | 'attachFile'): Promise<void> {
		const resources = await this.fileDialogService.showOpenDialog({
			title: kind === 'video' ? localize('voltAgent.pickVideosTitle', "Attach Videos")
				: kind === 'image' ? localize('voltAgent.pickImagesTitle', "Attach Images")
					: localize('voltAgent.pickFilesTitle', "Attach Files"),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: true,
			defaultUri: this.sessionContext.activeProject?.root ?? await this.fileDialogService.defaultFilePath(),
			filters: kind === 'video'
				? [{ name: localize('voltAgent.videoFilter', "Videos"), extensions: [...VIDEO_EXTENSIONS] }]
				: kind === 'image'
					// HEIC photos are converted to JPEG on the way in.
					? [{ name: localize('voltAgent.imageFilter', "Images"), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif'] }]
					: undefined,
		});
		if (!resources?.length) {
			return;
		}
		if (edit) {
			this.ensureEditComposer();
			await this.editMentionController?.addAttachmentFiles(resources);
			this.editEditor?.focus();
		} else {
			this.ensureInputEditor();
			await this.mentionController?.addAttachmentFiles(resources);
			this.inputEditor?.focus();
		}
	}

	private renderSuggestChips(): void {
		if (!this.suggestEl) {
			return;
		}
		this.suggestListeners.clear();
		this.suggestEl.replaceChildren();
		this.suggestEl.classList.toggle('hidden', this.isFollowUpComposer());
		if (this.isFollowUpComposer()) {
			return;
		}
		const chips = agentEmptyComposerChips({
			mode: this.currentMode,
		});
		for (const chipSpec of chips) {
			const chip = append(this.suggestEl, $('button.volt-agent-suggest-chip')) as HTMLButtonElement;
			append(chip, $('span.label')).textContent = chipSpec.label;
			if (chipSpec.kb) {
				append(chip, $('span.kb')).textContent = chipSpec.kb;
			}
			this.suggestListeners.add(addDisposableListener(chip, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				switch (chipSpec.id) {
					case 'plan':
						this.setMode('Plan');
						return;
					case 'multitask':
						this.setMode('Multitask');
						return;
					default: {
						const unexpected: never = chipSpec.id;
						return unexpected;
					}
				}
			}));
		}
	}

	private composerCanSend(): boolean {
		return !this.makingScratchFolder && !this.machineSendBlock();
	}

	/** A new chat whose Run on machine is not up (still starting, or gone): the reason Send waits. */
	private machineSendBlock(): string | undefined {
		return this.landingChrome && this.promptRunOn() === 'machine' ? this.landingChrome.machineSendBlock() : undefined;
	}

	/** The composer holds text or attachments. */
	private composerHasDraft(): boolean {
		return !!this.inputModel?.getValue().trim() || !!this.mentionController?.displayMentions().length;
	}

	private showAgentCommands(): void {
		void this.commandService.executeCommand(SHOW_AGENT_COMMANDS_COMMAND_ID, { sessionId: this.sessionKey, running: this.isStreaming() });
	}

	/**
	 * Whether Cmd+K pressed on `target` belongs to this chat: text in its transcript, or nothing
	 * focused while it is the active editor. Editors and inputs (a code block, a message being
	 * edited) keep the key; the composer handles it in its own key handler.
	 */
	private ownsPaletteKey(target: EventTarget | null): boolean {
		if (!this.isVisible() || !isHTMLElement(target)) {
			return false;
		}
		if (this.threadEl.contains(target)) {
			return !target.closest('.monaco-editor, input, textarea, select, [contenteditable="true"]');
		}
		const doc = this.container.ownerDocument;
		if (target !== doc.body && target !== doc.documentElement) {
			return false;
		}
		return !!this.group && this.editorGroupsService.activeGroup === this.group && this.group.activeEditorPane === this;
	}

	/**
	 * A chat with no project runs in a folder of its own, made on its first send. True while
	 * that folder is being made; the send runs again once the chat is bound to it.
	 */
	private startInScratchFolder(agentText = this.readComposer().agentText, then: () => void = () => this.send()): boolean {
		if (this.editingQueueHere || !agentSessionNeedsScratch(this.sessionContext, this.sessionKey, this.history.get(this.sessionKey), this.messages.length > 0)) {
			return false;
		}
		if (!agentText) {
			return false;
		}
		this.makingScratchFolder = true;
		this.updateSendButton();
		void this.instantiationService.createInstance(AgentScratchFolders).bind(this.sessionKey, agentText).then(project => {
			this.makingScratchFolder = false;
			this.updateSendButton();
			if (project && !this._store.isDisposed) {
				then();
			}
		});
		return true;
	}

	private setSearchableText(parent: HTMLElement, text: string): void {
		const span = append(parent, $('span.volt-agent-searchable'));
		span.textContent = text;
	}

	/**
	 * A piece of what the user typed, with its markdown (bold, italic, code...) styled. A pasted link
	 * shows as its URL in link colour, led by the site's logo for a known site (YouTube, GitHub,
	 * X...), and opens in the browser panel.
	 */
	private setUserMessageText(parent: HTMLElement, text: string): void {
		for (const part of splitTextLinks(text)) {
			if (typeof part === 'string') {
				const span = append(parent, $('span.volt-agent-searchable'));
				renderInlineMarkdown(span, part, (into, plain) => into.append(plain));
				continue;
			}
			const link = append(parent, $('span.volt-agent-searchable'));
			link.setAttribute('role', 'link');
			link.tabIndex = 0;
			fillBrandLink(link, part.url);
			const open = (e: MouseEvent | KeyboardEvent) => {
				e.preventDefault();
				e.stopPropagation();
				void this.openLocalPreview(part.url, true);
			};
			this.threadListeners.add(addDisposableListener(link, 'click', open));
			this.threadListeners.add(addDisposableListener(link, 'keydown', e => {
				if (e.key === 'Enter') {
					open(e);
				}
			}));
		}
	}

	private renderUserMessageText(parent: HTMLElement, message: IAgentUserMessage): void {
		const mentions = message.mentions?.filter(mention => mention.label) ?? [];
		const { text, placed } = placeMessageMentions(message.text, mentions);
		if (!placed.length) {
			this.setUserMessageText(parent, message.text);
			return;
		}
		let cursor = 0;
		for (const { index, mention } of placed) {
			if (index > cursor) {
				this.setUserMessageText(parent, text.slice(cursor, index));
			}
			const classes = ['volt-agent-inline-mention', 'show-file-icons', mention.kind];
			if (mention.kind === 'browser') {
				classes.push(`c${mention.accent ?? 0}`);
			}
			const chip = append(parent, $(`.${classes.join('.')}`));
			this.userChipMentions.set(chip, mention);
			if (mention.kind === 'browser') {
				chip.style.setProperty('--volt-mention-accent', browserMentionColor(mention.accent));
			}
			const icon = append(chip, $('span.volt-agent-mention-icon'));
			icon.classList.add(mention.kind);
			const imageBytes = mention.kind === 'image' && mention.image?.bytes?.byteLength ? mention.image.bytes : undefined;
			const iconClasses = imageBytes
				? ['volt-agent-mention-thumb', imageThumbClass(imageBytes, mention.image!.mime)]
				: mention.kind === 'video' && mention.video?.poster
					? ['volt-agent-mention-thumb', imageThumbClass(mention.video.poster, 'image/jpeg')]
					: mentionIconClasses(mention, this.modelService, this.languageService);
			if (iconClasses.length) {
				icon.classList.add(...iconClasses);
			}
			if (mention.kind === 'image' && !imageBytes) {
				this.loadMentionThumb(icon, mention, iconClasses);
			}
			if (mention.kind === 'browser') {
				icon.classList.add(`c${mention.accent ?? 0}`);
			}
			const pill = append(chip, $('span.volt-agent-mention-pill'));
			pill.classList.add(mention.kind);
			if (mention.kind === 'browser') {
				pill.classList.add(`c${mention.accent ?? 0}`);
			}
			this.setSearchableText(pill, mention.label);
			if (imageBytes) {
				append(chip, $('span.volt-agent-mention-size')).textContent = formatImageSize(imageBytes.byteLength);
			} else if (mention.kind === 'video' && mention.video) {
				append(chip, $('span.volt-agent-mention-size')).textContent = videoDetail(mention.video);
			} else if (mention.file) {
				append(chip, $('span.volt-agent-mention-size')).textContent = fileChipDetail(mention.file);
			}
			if (mention.resource && mention.range) {
				chip.setAttribute('data-preview', 'true');
				const comment = mentions.reduce((value, item) => value.split(item.label).join(''), text).replace(/\s+/g, ' ').trim();
				this.threadListeners.add(addDisposableListener(chip, 'mouseenter', () => {
					this.mentionPreview?.scheduleShow({ ...mention, comment }, { element: chip });
				}));
				this.threadListeners.add(addDisposableListener(chip, 'mouseleave', () => {
					this.mentionPreview?.scheduleHide();
				}));
				this.threadListeners.add(addDisposableListener(chip, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					void this.mentionPreview?.reveal(mention);
				}));
			} else if (imageBytes || (mention.kind === 'video' && mention.video)) {
				const mediaIndex = userMessageMedia(message).indexOf(mention);
				chip.setAttribute('data-open', 'true');
				this.threadListeners.add(addDisposableListener(chip, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					this.openMessageMedia(message, mediaIndex);
				}));
			} else if (mention.citation) {
				const citation = mention.citation;
				// The chip shows the comment when there is one; the hover always has the quote.
				setAgentTooltip(chip, citation.comment ? `${citationLabel({ quote: citation.quote })}\n${citation.comment}` : citation.quote);
				if (citation.messageId) {
					chip.setAttribute('data-open', 'true');
					this.threadListeners.add(addDisposableListener(chip, 'click', e => {
						e.preventDefault();
						e.stopPropagation();
						this.openCitation(citation, chip);
					}));
				}
			} else if (mention.kind === 'browser' && mention.value) {
				// A picked element: the browser beside the chat scrolls to it, on a click or a hover. A part
				// of Volt from the Playground devtools: the devtools open on it, on a click.
				const payload = mention.value;
				const partId = voltPartIdFromContext(payload);
				chip.setAttribute('data-open', 'true');
				if (!partId) {
					this.threadListeners.add(revealBrowserElementOnHover(chip, () => payload, this.commandService));
				}
				this.threadListeners.add(addDisposableListener(chip, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					void (partId
						? this.commandService.executeCommand(REVEAL_VOLT_PART_COMMAND_ID, partId)
						: this.commandService.executeCommand(REVEAL_BROWSER_ELEMENT_COMMAND_ID, payload));
				}));
			} else if (mention.kind === 'skill') {
				this.bindSkillChip(chip, mention);
			} else if (mention.kind === 'action' && mention.value) {
				// A button's prompt (Generate Draft Commits): the chip, and on hover what the agent was asked.
				setAgentTooltip(chip, mention.value);
			} else if (mention.kind === 'media') {
				// A part of a video or of a Studio project: on hover what the agent read, on a click the file.
				if (mention.value) {
					setAgentTooltip(chip, mention.value);
				}
				if (mention.resource) {
					const resource = URI.revive(mention.resource);
					chip.setAttribute('data-open', 'true');
					this.threadListeners.add(addDisposableListener(chip, 'click', e => {
						e.preventDefault();
						e.stopPropagation();
						this.surfaceHost.openFile(resource);
					}));
				}
			} else if (mention.kind === 'pullRequest') {
				// A `#45302` from the # menu: its title on hover, the pull request as a tab on a click.
				const target = pullRequestOpenTarget(mention);
				if (mention.pullRequest?.title) {
					setAgentTooltip(chip, `${mention.label} ${mention.pullRequest.title}`);
				}
				if (target) {
					chip.setAttribute('data-open', 'true');
					this.threadListeners.add(addDisposableListener(chip, 'click', e => {
						e.preventDefault();
						e.stopPropagation();
						void this.commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, target, this.sessionKey);
					}));
				}
			} else if (mention.resource && (mention.kind === 'file' || mention.kind === 'image')) {
				const resource = URI.revive(mention.resource);
				// An attached PDF or archive opens in its own app; text and project files beside the chat.
				const external = !!mention.file && !isTextAttachment(mention.file.name, mention.file.mime);
				chip.setAttribute('data-open', 'true');
				this.threadListeners.add(addDisposableListener(chip, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					if (external) {
						void this.instantiationService.invokeFunction(accessor => accessor.get(IOpenerService).open(resource, { openExternal: true }));
					} else {
						this.surfaceHost.openFile(resource);
					}
				}));
			}
			cursor = index + mention.label.length;
		}
		if (cursor < text.length) {
			this.setUserMessageText(parent, text.slice(cursor));
		} else if (cursor === 0) {
			this.setUserMessageText(parent, text);
		}
	}

	/**
	 * An image chip whose bytes were not kept, only its saved copy (an attachment reference or a
	 * path): the picture once read back; the image icon stays when it cannot be.
	 */
	private loadMentionThumb(icon: HTMLElement, mention: IAgentDisplayMention, placeholder: readonly string[]): void {
		const image = mention.image as (Partial<IAgentImagePayload> & { ref?: unknown }) | undefined;
		const ref = typeof image?.ref === 'string' ? image.ref : undefined;
		const path = typeof image?.path === 'string' ? image.path : undefined;
		if (!image || (!ref && !path)) {
			return;
		}
		const read: Promise<{ bytes: Uint8Array; mime: string } | undefined> = ref
			? this.history.getAttachment(ref)
			: this.fileService.readFile(URI.file(path!)).then(file => ({ bytes: file.value.buffer, mime: image.mime ?? 'image/png' }));
		void read.then(loaded => {
			if (loaded?.bytes.byteLength) {
				icon.classList.remove(...placeholder);
				icon.classList.add('volt-agent-mention-thumb', imageThumbClass(loaded.bytes, image.mime ?? loaded.mime));
			}
		}, () => undefined);
	}

	/**
	 * Copying from a sent prompt keeps its chips: the text goes on the clipboard as usual and as a
	 * composer clip, so pasting into a composer brings its images, files and mentions back. Only a
	 * selection inside one prompt; anything wider copies as plain text.
	 */
	private copyUserMessageSelection(e: ClipboardEvent): void {
		const selection = getWindow(this.threadEl).getSelection();
		if (!e.clipboardData || !selection || selection.isCollapsed || selection.rangeCount !== 1) {
			return;
		}
		const range = selection.getRangeAt(0);
		const common = range.commonAncestorContainer;
		const row = (isHTMLElement(common) ? common : common.parentElement)?.closest('.volt-agent-user-row');
		const textEl = row?.querySelector<HTMLElement>('.volt-agent-text');
		const message = textEl && this.userMessageTexts.get(textEl);
		if (!textEl || !message) {
			return;
		}
		const covered = (node: Node): [number, number] | undefined => {
			if (!range.intersectsNode(node)) {
				return undefined;
			}
			const from = node === range.startContainer ? range.startOffset : 0;
			const to = node === range.endContainer ? range.endOffset : node.nodeValue?.length ?? 0;
			return to > from ? [from, to] : undefined;
		};
		const textNodes = (root: Node): Text[] => {
			const nodes: Text[] = [];
			const walker = textEl.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				nodes.push(node as Text);
			}
			return nodes;
		};
		let text = '';
		let mentions: { offset: number; mention: IAgentDisplayMention }[] = [];
		let whole = true;
		const seenChips = new Set<HTMLElement>();
		for (const node of textNodes(textEl)) {
			const chip = node.parentElement?.closest<HTMLElement>('.volt-agent-inline-mention');
			if (!chip) {
				const part = covered(node);
				whole &&= !!part && part[0] === 0 && part[1] === node.data.length;
				text += part ? node.data.slice(part[0], part[1]) : '';
				continue;
			}
			if (seenChips.has(chip)) {
				continue;
			}
			seenChips.add(chip);
			// A chip whose whole name is selected copies as the chip; its size line is not part of the prompt.
			const pill = chip.querySelector('.volt-agent-mention-pill');
			const labelNodes = pill ? textNodes(pill) : [];
			const parts = labelNodes.map(covered);
			const mention = this.userChipMentions.get(chip);
			if (mention && labelNodes.length && parts.every((part, i) => part && part[0] === 0 && part[1] === labelNodes[i].data.length)) {
				mentions.push({ offset: text.length, mention });
				text += mention.label;
			} else {
				whole = false;
				text += labelNodes.map((node, i) => {
					const part = parts[i];
					return part ? node.data.slice(part[0], part[1]) : '';
				}).join('');
			}
		}
		if (!mentions.length) {
			return;
		}
		if (whole) {
			// The whole prompt copies as it was typed, markdown marks included.
			text = message.text;
			mentions = [];
			let cursor = 0;
			for (const mention of message.mentions ?? []) {
				const index = mention.label ? text.indexOf(mention.label, cursor) : -1;
				if (index >= 0) {
					mentions.push({ offset: index, mention });
					cursor = index + mention.label.length;
				}
			}
		}
		e.preventDefault();
		e.clipboardData.setData('text/plain', text);
		setComposerClipData(e.clipboardData, text, mentions);
	}

	/** A `/skill` token in a sent message: its card on hover, its file on click. */
	private bindSkillChip(chip: HTMLElement, mention: IAgentDisplayMention): void {
		const name = mention.value ?? mention.label.replace(/^\//, '');
		const resource = mention.resource ? URI.revive(mention.resource) : undefined;
		if (resource) {
			chip.setAttribute('data-open', 'true');
		}
		let lookup: Promise<IAgentSlashItem | undefined> | undefined;
		this.threadListeners.add(addDisposableListener(chip, 'mouseenter', () => {
			lookup ??= this.instantiationService.invokeFunction(accessor => accessor.get(IAgentCustomizeService)).findSlashItem(name);
			void lookup.then(item => {
				if (item && chip.isConnected && chip.matches(':hover')) {
					this.skillHoverCard ??= this._register(this.instantiationService.createInstance(AgentSkillHoverCard));
					this.skillHoverCard.scheduleShow(item, () => chip.isConnected ? chip.getBoundingClientRect() : undefined, `chip:${name}`);
				}
			});
		}));
		this.threadListeners.add(addDisposableListener(chip, 'mouseleave', () => this.skillHoverCard?.scheduleHide()));
		if (resource) {
			this.threadListeners.add(addDisposableListener(chip, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				this.skillHoverCard?.hide();
				this.surfaceHost.openFile(resource);
			}));
		}
	}

	/** A sent prompt's images and videos, large and read-only. */
	private openMessageMedia(message: IAgentUserMessage, mediaIndex: number): void {
		const target = userMessageMedia(message)[mediaIndex];
		const video = target?.kind === 'video' ? target.video : undefined;
		if (target && video) {
			const videos = userMessageMedia(message).filter(mention => mention.kind === 'video');
			showAgentVideoViewer(options => this.instantiationService.createInstance(AgentVideoViewer, options), {
				anchor: this.container,
				title: localize('voltAgent.attachedVideoTitle', "Attached video {0}", videos.indexOf(target) + 1),
				name: target.label,
				mime: video.mime,
				bytes: video.bytes,
				path: video.path,
			});
			return;
		}
		const images = userMessageMedia(message).filter(mention => mention.kind === 'image');
		const index = target ? images.indexOf(target) : -1;
		if (index < 0) {
			return;
		}
		showAgentImageViewer(options => this.instantiationService.createInstance(AgentImageViewer, options), {
			anchor: this.container,
			index,
			images: images.map((mention, i) => ({
				name: mention.label,
				title: localize('voltAgent.attachedImageTitle', "Attached image {0}", i + 1),
				bytes: mention.image!.bytes,
				mime: mention.image!.mime,
			})),
		});
	}

	/** `store` takes the cards' listeners: the thread's by default, a live row's own (LiveTranscript). */
	private blockRenderContext(message: IAgentAssistantMessage, store: DisposableStore = this.threadListeners): IBlockRenderContext {
		// The chat this reply belongs to: a page it showed talks to this chat, whatever the editor shows later.
		const chat = this.sessionKey;
		return {
			markdownRenderer: this.markdownRenderer,
			store,
			blockState: message.blockState,
			onToggle: id => this.toggleBlock(message, id),
			onScroll: () => this.scheduleScrollSync(),
			instantiationService: this.instantiationService,
			diffStyle: chooseFileChangeDiffStyle({
				surface: this.container.classList.contains('browser-hosted') ? 'browser' : 'sidebar',
			}),
			onOpenPath: (path, startLine, endLine) => void this.openWorkspaceFile(path, startLine, endLine),
			onPathMenu: (anchor, path, startLine, endLine) => void this.showPathMenu(anchor, path, startLine, endLine),
			onOpenUrl: url => void this.openLocalPreview(url, true),
			onTerminalMenu: (anchor, command) => this.showTerminalBlockMenu(anchor, command),
			...(this.isReadOnlyTaskChat() ? {} : { onRunInTerminal: (command: string) => this.surfaceHost.runCommand(command) }),
			onTableCopyMenu: (anchor, plain, markdown) => this.showTableCopyMenu(anchor, plain, markdown),
			onCopyText: text => void this.clipboardService.writeText(text),
			onAccessDecision: (requestId, effect, scope, pattern) => this.runtime.respondToAccessRequest(requestId, effect, scope, pattern),
			onBuildPlan: () => this.setMode('Agent'),
			onBuildCreatedPlan: plan => this.buildCreatedPlan(plan),
			onBuildPlanInWorktree: plan => this.buildPlanInWorktree(plan, message.id),
			onEditPlan: () => this.recordReply(message, true, 'done'),
			onRevisePlan: plan => this.revisePlan(plan),
			onSavePlan: plan => this.savePlanDocument(plan),
			onOpenPlanInNotes: plan => void this.commandService.executeCommand(OPEN_PLAN_IN_NOTES_COMMAND_ID, this.sessionKey, plan.callId ?? plan.id, plan.name, plan.markdown),
			streaming: !!message.activity?.streaming,
			languageService: this.languageService,
			onExpandDiagram: (svg, source) => this.showDiagramPreview(svg, source),
			onWheel: event => this.threadScroll.delegateScrollFromMouseWheelEvent(event),
			onExpandVisual: (title, content, store) => {
				this.showPreviewOverlay(title, content, true);
				this.snapshotStore.add(store);
			},
			sessionId: this.sessionKey,
			onPagePrompt: (text, page, send) => this.promptFromPage(text, page, send, chat),
			...(this.isReadOnlyTaskChat() ? {} : { onCommentOnFrame: (comment: IProofFrameComment) => this.commentOnFrame(comment, chat) }),
		};
	}

	/** Comment on Frame (a proof card): the frame joins this chat's composer, then the start of the comment, with the cursor after it. */
	private commentOnFrame(comment: IProofFrameComment, chat: string): void {
		if (chat !== this.sessionKey || !(this.input instanceof AgentEditorInput)) {
			return;
		}
		this.ensureInputEditor();
		const editor = this.inputEditor;
		const model = this.inputModel;
		if (!editor || !model || model.isDisposed() || !this.mentionController) {
			return;
		}
		const end = () => model.getFullModelRange().getEndPosition();
		if (model.getValue().trim()) {
			editor.executeEdits('volt-agent-proof-comment', [{ range: Range.fromPositions(end()), text: '\n\n' }]);
		}
		editor.setPosition(end());
		this.mentionController.addMediaMentions([{ kind: 'image', label: comment.name, image: { id: `image-${generateUuid()}`, mime: comment.mime, bytes: comment.bytes, name: comment.name } }]);
		editor.executeEdits('volt-agent-proof-comment', [{ range: Range.fromPositions(end()), text: comment.text }]);
		editor.setPosition(end());
		this.syncUnsavedState();
		this.updateSendButton();
		this.layoutInputEditor();
		editor.focus();
	}

	/**
	 * A page the agent showed (html_render) asked to talk to it: a button the user clicked sends the
	 * message now; anything else lands in the composer for the user to send.
	 */
	private promptFromPage(text: string, page: string, send: boolean, chat: string): void {
		const message = `${text}\n\n[Sent from the page "${page.replace(/"/g, '\'')}" you showed in this chat, when the user clicked in it.]`;
		if (chat !== this.sessionKey || !(this.input instanceof AgentEditorInput)) {
			// The page outlived its chat in this editor (a full-screen gallery while another chat opened,
			// or an emptied editor, whose key is then the window id): the pick goes to the page's own
			// chat, which comes back on screen to continue, never to a chat made from that key. A draft
			// has no composer here to land in.
			if (send) {
				const turnId = generateUuid();
				stashTurnDisplay(turnId, { text });
				void this.orchestrator.submit(chat, { text: message, display: { text } }, 'auto', turnId).then(result => {
					if (result.outcome === 'rejected') {
						this.logService.warn(`[volt agent] the orchestrator did not take the page's message: ${result.reason ?? 'rejected'}`);
					}
				}, err => this.logService.warn('[volt agent] sending the page\'s message failed', err));
				void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, chat);
			}
			return;
		}
		if (!send || this.isReadOnlyTaskChat()) {
			const existing = (this.input instanceof AgentEditorInput ? this.input.draft ?? '' : '').trim();
			this.prefillDraft(existing ? `${existing}\n\n${text}` : text);
			return;
		}
		this.stickToBottom = true;
		void this.submitToOrchestrator(message, { text }, this.currentMode, 'auto');
	}

	private flashTableCopyButton(anchor: HTMLElement): void {
		const slot = anchor.querySelector<HTMLElement>('.volt-agent-table-copy-icon');
		if (!slot) {
			return;
		}
		flashCopyIconSuccess(slot, getWindow(anchor), () => createTableCopyIcon(10, 12, 'copy-table'));
	}

	private showTableCopyMenu(anchor: HTMLElement, plain: string, markdown: string): void {
		if (anchor.classList.contains('open')) {
			this.contextViewService.hideContextView();
			return;
		}
		this.contextViewService.showContextView({
			getAnchor: () => anchor,
			anchorAlignment: AnchorAlignment.RIGHT,
			anchorPosition: AnchorPosition.ABOVE,
			onDOMEvent: (e: globalThis.Event) => {
				if (e.type !== 'click' || !(e.target instanceof Node)) {
					return;
				}
				const view = this.contextViewService.getContextViewElement();
				if (view.contains(e.target) || anchor.contains(e.target)) {
					return;
				}
				this.contextViewService.hideContextView();
			},
			render: container => {
				const store = new DisposableStore();
				store.add(presentContextViewAsSheet(container, () => this.contextViewService.hideContextView()));
				anchor.classList.add('open');
				store.add(toDisposable(() => anchor.classList.remove('open')));
				const menu = append(container, $('.volt-agent-dropdown.table-copy-menu'));
				const copyText = append(menu, $('button.volt-agent-dropdown-item')) as HTMLButtonElement;
				append(copyText, $('span.icon')).appendChild(createTableCopyIcon(10, 12, 'copy-table-menu'));
				append(copyText, $('span.label')).textContent = localize('voltAgent.tableCopyAsText', "Copy as text");
				copyText.disabled = !plain;
				store.add(addDisposableListener(copyText, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					if (plain) {
						void this.clipboardService.writeText(plain);
					}
					this.contextViewService.hideContextView();
					if (plain) {
						scheduleAtNextAnimationFrame(getWindow(anchor), () => this.flashTableCopyButton(anchor));
					}
				}));
				const copyMarkdown = append(menu, $('button.volt-agent-dropdown-item')) as HTMLButtonElement;
				append(copyMarkdown, $('span.icon')).appendChild(createTableCopyIcon(10, 12, 'copy-table-menu'));
				append(copyMarkdown, $('span.label')).textContent = localize('voltAgent.tableCopyAsMarkdown', "Copy as markdown");
				copyMarkdown.disabled = !markdown;
				store.add(addDisposableListener(copyMarkdown, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					if (markdown) {
						void this.clipboardService.writeText(markdown);
					}
					this.contextViewService.hideContextView();
					if (markdown) {
						scheduleAtNextAnimationFrame(getWindow(anchor), () => this.flashTableCopyButton(anchor));
					}
				}));
				this.bindDropdownDismiss(store, menu, anchor);
				store.add(toDisposable(() => menu.remove()));
				return store;
			}
		});
	}

	private showTerminalBlockMenu(anchor: HTMLElement, command: string): void {
		if (anchor.classList.contains('open')) {
			this.contextViewService.hideContextView();
			return;
		}
		this.contextViewService.showContextView({
			getAnchor: () => anchor,
			anchorAlignment: AnchorAlignment.RIGHT,
			anchorPosition: AnchorPosition.BELOW,
			onDOMEvent: (e: globalThis.Event) => {
				if (e.type !== 'click' || !(e.target instanceof Node)) {
					return;
				}
				const view = this.contextViewService.getContextViewElement();
				if (view.contains(e.target) || anchor.contains(e.target)) {
					return;
				}
				this.contextViewService.hideContextView();
			},
			render: container => {
				const store = new DisposableStore();
				store.add(presentContextViewAsSheet(container, () => this.contextViewService.hideContextView()));
				anchor.classList.add('open');
				store.add(toDisposable(() => anchor.classList.remove('open')));
				const menu = append(container, $('.volt-agent-dropdown.terminal-menu'));
				const heading = append(menu, $('div.volt-agent-dropdown-item.heading'));
				heading.textContent = localize('voltAgent.access', "Access");
				const selected = this.runtime.getAccessMode(this.sessionKey);
				for (const option of ACCESS_MODE_OPTIONS) {
					const item = append(menu, $('button.volt-agent-dropdown-item')) as HTMLButtonElement;
					const icon = append(item, $('span.icon'));
					icon.appendChild(createAccessIcon(option.id));
					append(item, $('span.label')).textContent = option.label;
					if (option.id === selected) {
						const check = append(item, $('span.check'));
						check.appendChild(renderIcon(Codicon.check));
					}
					store.add(addDisposableListener(item, 'click', e => {
						e.preventDefault();
						e.stopPropagation();
						void this.runtime.setAccessMode(option.id, this.sessionKey);
						this.contextViewService.hideContextView();
					}));
				}
				append(menu, $('div.volt-agent-dropdown-sep'));
				const copy = append(menu, $('button.volt-agent-dropdown-item')) as HTMLButtonElement;
				append(copy, $('span.label')).textContent = localize('voltAgent.copyCommand', "Copy Command");
				copy.disabled = !command;
				store.add(addDisposableListener(copy, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					if (!command) {
						return;
					}
					this.contextViewService.hideContextView();
					void this.clipboardService.writeText(command);
				}));
				this.bindDropdownDismiss(store, menu, anchor);
				store.add(toDisposable(() => menu.remove()));
				return store;
			}
		});
	}

	private toggleBlock(message: IAgentAssistantMessage, blockId: string): void {
		const expanded = !(message.blockState[blockId]?.expanded);
		message.blockState[blockId] = { expanded };
		for (const segment of message.segments) {
			if (segment.kind === 'block' && segment.block.id === blockId && 'expanded' in segment.block) {
				segment.block.expanded = expanded;
			}
		}
		this.rerenderExchangeOf(message);
	}

	/**
	 * Redraws only the exchange holding `message` (a fold opened or closed, a tray dismissed): the
	 * rest of the thread keeps its DOM, and a reply streaming below is not rebuilt. In the live
	 * exchange only the rows whose state changed are redrawn (see LiveTranscript).
	 */
	private rerenderExchangeOf(message: IAgentMessage): void {
		const index = this.messages.indexOf(message);
		if (index < 0 || this.editingUserIndex !== undefined || this.renderedCount !== this.messages.length || this.tailFrom < 0) {
			this.renderThread(this.stickToBottom);
			return;
		}
		// The same grouping as renderThread: an exchange runs from a message that starts one (or the first) to the next.
		let start = index;
		while (start > 0 && !startsExchange(this.messages[start])) {
			start--;
		}
		if (start >= this.tailFrom) {
			this.renderThreadTail(this.stickToBottom);
			return;
		}
		if (start < this.headEnd) {
			return; // not drawn yet: it is drawn from the message as it is now
		}
		let ordinal = -this.headExchanges;
		for (let i = 1; i <= start; i++) {
			if (startsExchange(this.messages[i])) {
				ordinal++;
			}
		}
		let end = start + 1;
		while (end < this.messages.length && !startsExchange(this.messages[end])) {
			end++;
		}
		const old = this.threadContent.children[ordinal];
		if (!isHTMLElement(old) || !old.classList.contains('volt-agent-exchange') || old === this.tailExchange) {
			this.renderThread(this.stickToBottom);
			return;
		}
		const fresh = $('.volt-agent-exchange');
		const store = this.settledListeners.add(new DisposableStore());
		this.exchangeListeners = store;
		try {
			for (let i = start; i < end; i++) {
				if (i === 0) {
					this.renderForkOrigin(fresh);
				}
				this.renderThreadMessage(fresh, this.messages[i], i);
			}
		} finally {
			this.exchangeListeners = undefined;
		}
		this.exchangeStores.set(fresh, store);
		// Fresh goes in before the old exchange leaves, so a live page can move across without reloading.
		old.before(fresh);
		adoptVisualFrames(fresh);
		old.remove();
		const previous = this.exchangeStores.get(old);
		if (previous) {
			this.settledListeners.delete(previous);
		}
		if (this.findWidget?.isVisible()) {
			this.applyFindHighlights(false);
		}
		this.scheduleScrollSync();
	}

	/** A full redraw now, or once the running turn ends: while a reply streams only its own exchange redraws. */
	private renderThreadUnlessStreaming(): void {
		if (this.isStreaming()) {
			this.fullRenderAfterStream = true;
			return;
		}
		this.renderThread(this.stickToBottom);
	}

	/** `deferHead`: a switch to this chat; a long thread draws its last exchanges now and the rest when idle. */
	private renderThread(scrollToEnd = false, deferHead = false): void {
		// A side chat hides its transcript until it has one. Show it before the turns are drawn.
		this.syncHostedChrome();
		// An open edit survives the redraw: its composer moves into the new slot, keeps its place on
		// screen (applyEditAnchor, from syncThreadScroll) and keeps the caret.
		const editing = this.editingUserIndex !== undefined ? this.threadContent.querySelector<HTMLElement>('.volt-agent-turn.user.editing') : null;
		const editHadFocus = !!editing && !!this.editEditor?.hasTextFocus();
		if (editing) {
			this.captureEditAnchor(editing);
		}
		this.renderThreadNow(scrollToEnd, deferHead && !editing);
		this.syncForkButtons();
		if (editHadFocus && this.editingUserIndex !== undefined) {
			this.focusEditEditor();
		}
	}

	private renderThreadNow(scrollToEnd: boolean, deferHead = false): void {
		this.resetDeferredHead();
		this.fullRenderAfterStream = false;
		this.settledListeners.clear();
		this.tailListeners.clear();
		this.reuse.dispose();
		this.reuse = new TranscriptReuse();
		this.liveTurn = undefined;
		this.renderingTail = false;
		this.tailExchange = undefined;
		this.tailFrom = -1;
		this.renderedCount = this.messages.length;
		this.settledMessages = [];
		this.tailTurns = new Map();
		parkVisualFrames(this.threadContent, this.visualParking);
		this.threadContent.replaceChildren();
		if (!this.messages.length) {
			this.editingUserIndex = undefined;
			this.clearEditComposer();
			this.sessionTokensUsed = undefined;
			this.sessionTokensWindow = undefined;
			this.turnNav.setTurns([]);
			this.composerChips?.setScrolledUp(false);
			this.syncComposerPlacement();
			this.refreshContextUsage();
			this.updateInputPlaceholder();
			this.layoutInputEditor();
			this.publishSessionChanges();
			this.syncTasksCard();
			this._onDidChangeDock.fire();
			return;
		}
		const tailFrom = this.lastExchangeStart();
		this.settledMessages = this.messages.slice(0, Math.max(0, tailFrom));
		const headEnd = deferHead ? deferredHeadStart(this.messages.length, index => startsExchange(this.messages[index]), HEAD_KEEP_EXCHANGES, HEAD_DEFER_MIN_EXCHANGES) : 0;
		if (headEnd > 0) {
			this.headEnd = headEnd;
			for (let index = 0; index < headEnd; index++) {
				if (index > 0 && startsExchange(this.messages[index])) {
					this.headExchanges++;
				}
				if (this.messages[index].kind === 'user') {
					this.headUsers++;
				}
			}
			// The exchange that starts at index 0 is one too.
			this.headExchanges++;
		}
		let exchange: HTMLElement | undefined;
		try {
			for (let index = headEnd; index < this.messages.length; index++) {
				const message = this.messages[index];
				if (startsExchange(message) || !exchange) {
					if (index === tailFrom) {
						this.renderingTail = true;
						this.exchangeListeners = undefined;
					}
					exchange = this.appendExchange();
					if (index === tailFrom) {
						this.tailExchange = exchange;
						this.tailFrom = tailFrom;
					} else {
						this.exchangeListeners = this.settledListeners.add(new DisposableStore());
						this.exchangeStores.set(exchange, this.exchangeListeners);
					}
				}
				if (index === 0) {
					this.renderForkOrigin(exchange);
				}
				this.renderThreadMessage(exchange, message, index);
			}
		} finally {
			this.renderingTail = false;
			this.exchangeListeners = undefined;
		}
		adoptVisualFrames(this.threadContent);
		this.observeTailExchange();
		this.fillDrawnViewport();
		this.finishThreadRender(scrollToEnd);
	}

	/** What is drawn fills the view twice over: older exchanges landing above it later must not move it. */
	private fillDrawnViewport(): void {
		if (this.headEnd <= 0) {
			return;
		}
		const viewport = this.threadScroll?.getDomNode().clientHeight ?? 0;
		while (this.headEnd > 0 && this.measureThreadContentHeight() < viewport * 2) {
			this.drawHead(() => false);
		}
	}

	/**
	 * Puts drawn exchanges above the last `keep` back into the undrawn head: their nodes and listeners
	 * go, live pages move to the parking lot, and scrolling up (or find, an edit, a turn jump) draws
	 * them again from the messages. Never the live exchange, and not while an edit or find holds nodes.
	 */
	private undrawHead(keep: number): void {
		const drawn = this.threadContent.children;
		let drop = drawn.length - Math.max(1, keep);
		if (drop <= 0 || this.editingUserIndex !== undefined || this.findWidget?.isVisible()) {
			return;
		}
		let start = this.headEnd;
		while (drop-- > 0) {
			const exchange = drawn[0];
			if (!isHTMLElement(exchange) || exchange === this.tailExchange || !exchange.classList.contains('volt-agent-exchange') || start >= this.messages.length) {
				break;
			}
			let end = start + 1;
			while (end < this.messages.length && !startsExchange(this.messages[end])) {
				end++;
			}
			if (this.tailFrom >= 0 && end > this.tailFrom) {
				break;
			}
			for (let index = start; index < end; index++) {
				if (this.messages[index].kind === 'user') {
					this.headUsers++;
				}
			}
			this.headExchanges++;
			parkVisualFrames(exchange, this.visualParking);
			const store = this.exchangeStores.get(exchange);
			if (store) {
				this.settledListeners.delete(store);
			}
			exchange.remove();
			start = end;
		}
		this.headEnd = start;
	}

	/** A chat following its end that drew past {@link DRAWN_EXCHANGES_MAX} drops back to {@link DRAWN_EXCHANGES_KEEP}. */
	private trimDrawnThread(): void {
		if (this.stickToBottom && this.threadContent.childElementCount > DRAWN_EXCHANGES_MAX) {
			this.undrawHead(DRAWN_EXCHANGES_KEEP);
		}
	}

	private resetDeferredHead(): void {
		this.headGeneration++;
		this.headScrollDraw.clear();
		this.headEnd = 0;
		this.headExchanges = 0;
		this.headUsers = 0;
	}

	/** Draws a frame's worth of the waiting exchanges, next frame (not inside the scroll that asked). */
	private drawHeadSoon(): void {
		if (this.headScrollDraw.value) {
			return;
		}
		const generation = this.headGeneration;
		this.headScrollDraw.value = scheduleAtNextAnimationFrame(getWindow(this.threadInner), () => {
			this.headScrollDraw.value = undefined;
			if (generation === this.headGeneration && this.headEnd > 0) {
				const until = Date.now() + 12;
				this.drawHead(() => Date.now() < until);
			}
		});
	}

	/**
	 * Draws every exchange still waiting above the drawn ones, {@link HEAD_JUMP_FRAME_MS} of them a
	 * frame with the view held still, then calls `done`: "Scroll Chat to Top" in a long chat. Gliding
	 * up while they were drawn on the way kept the view on what it showed (each drawn exchange pushes
	 * the scroll down), so one press landed a few hundred messages up and the first message took
	 * a press per few hundred. A chat switch (a new head generation) drops it.
	 */
	private drawHeadInFrames(done: () => void): void {
		const generation = this.headGeneration;
		const step = () => {
			this.headScrollDraw.value = undefined;
			if (generation !== this.headGeneration) {
				return;
			}
			if (this.headEnd > 0) {
				const until = Date.now() + HEAD_JUMP_FRAME_MS;
				this.drawHead(() => Date.now() < until);
			}
			if (this.headEnd > 0) {
				this.headScrollDraw.value = scheduleAtNextAnimationFrame(getWindow(this.threadInner), step);
			} else {
				done();
			}
		};
		this.headScrollDraw.value = scheduleAtNextAnimationFrame(getWindow(this.threadInner), step);
	}

	/** Draws every exchange still waiting above the drawn ones, now: for find, an edit, a jump to a turn. */
	private flushDeferredHead(): void {
		if (this.headEnd > 0) {
			this.drawHead(() => true);
		}
	}

	/**
	 * Draws the exchanges just above the drawn ones, at least one, while `more` says so. Content
	 * added above the viewport keeps what is on screen in place.
	 */
	private drawHead(more: () => boolean): void {
		const anchored = !this.stickToBottom && !!this.threadScroll;
		const heightBefore = anchored ? this.measureThreadContentHeight() : 0;
		const scrollTop = anchored ? this.threadScroll.getScrollPosition().scrollTop : 0;
		let anchor = this.threadContent.firstElementChild;
		do {
			let start = this.headEnd - 1;
			while (start > 0 && !startsExchange(this.messages[start])) {
				start--;
			}
			const exchange = $('.volt-agent-exchange');
			this.threadContent.insertBefore(exchange, anchor);
			const store = this.settledListeners.add(new DisposableStore());
			this.exchangeStores.set(exchange, store);
			this.exchangeListeners = store;
			try {
				for (let index = start; index < this.headEnd; index++) {
					if (index === 0) {
						this.renderForkOrigin(exchange);
					}
					this.renderThreadMessage(exchange, this.messages[index], index);
					if (this.messages[index].kind === 'user') {
						this.headUsers--;
					}
				}
			} finally {
				this.exchangeListeners = undefined;
			}
			adoptVisualFrames(exchange);
			this.headEnd = start;
			this.headExchanges--;
			anchor = exchange;
		} while (this.headEnd > 0 && more());
		if (anchored) {
			const grown = this.measureThreadContentHeight() - heightBefore;
			this.syncThreadScroll();
			if (grown > 0) {
				this.threadScroll.setScrollPosition({ scrollTop: scrollTop + grown });
				this.writeBackThreadScrollTop();
			}
		} else {
			this.scheduleScrollSync();
		}
		if (this.headEnd === 0 && this.findWidget?.isVisible()) {
			this.applyFindHighlights(false);
		}
	}

	/** The resize observer follows the live exchange (see createEditor). */
	private observeTailExchange(): void {
		const tail = this.tailExchange;
		if (tail === this.observedTail || !this.threadResizeObserver) {
			return;
		}
		if (this.observedTail) {
			this.threadResizeObserver.unobserve(this.observedTail);
		}
		this.observedTail = tail;
		if (tail) {
			this.threadResizeObserver.observe(tail);
		}
	}

	/** Layout and bookkeeping once `threadInner` holds the whole thread, freshly built or taken back from the stash. */
	private finishThreadRender(scrollToEnd: boolean): void {
		this.syncStreamingClass();
		this.turnNav.setTurns(this.navTurns());
		this.syncComposerPlacement();
		this.syncThreadScroll(scrollToEnd);
		scheduleAtNextAnimationFrame(getWindow(this.threadInner), () => {
			if (this.editingUserIndex !== undefined) {
				this.syncComposerPlacement();
				this.layoutInputEditor();
			}
			this.syncThreadScroll(scrollToEnd);
		});
		if (this.findWidget?.isVisible()) {
			this.applyFindHighlights(false);
		}
		if (!this.switchingChat) {
			// A switch does these once, after its first frame (setInput).
			this.refreshContextUsage();
			this.publishSessionChanges();
			this.syncTasksCard();
		}
		this.updateInputPlaceholder();
		this.layoutInputEditor();
		this.threadCards?.placeAll();
	}

	private renderThreadMessage(exchange: HTMLElement, message: IAgentMessage, index: number): void {
		const turn = append(exchange, $(`.volt-agent-turn.${message.kind}`));
		if (message.id) {
			// Quote chips find their reply by it (agentCitationSource.ts).
			turn.dataset.messageId = message.id;
		}
		if (message.kind === 'user') {
			if (this.editingUserIndex === index) {
				turn.classList.add('editing');
				append(turn, $('.volt-agent-edit-slot'));
			} else if (message.origin === 'notification') {
				renderHandoffDivider(turn, message, this.threadListeners);
				this.renderNotificationTurn(turn, message);
			} else if (isBareCompactCommand(message) && !message.handoff && this.replyCompacts(index)) {
				// Compact context, from the chip or typed alone: the reply's divider says it all.
				turn.classList.add('compact-command');
			} else {
				renderHandoffDivider(turn, message, this.threadListeners);
				if (message.origin === 'brief') {
					this.renderSubagentOfPill(turn);
				}
				if (message.scheduled) {
					this.renderScheduledPill(turn, message.scheduled);
				}
				if (message.fromThread) {
					this.renderFromThreadPill(turn, message.fromThread);
				}
				this.renderUserTurn(turn, message, index);
			}
		} else {
			if (this.renderingTail) {
				this.tailTurns.set(message, turn);
			}
			this.renderAgentTurn(turn, message);
		}
		this.threadCards?.afterTurn(turn, message, index);
	}

	/**
	 * Volt woke this chat with its subagents' reports: a quiet system row listing them (each opens
	 * its chat), not a bubble the user did not write.
	 */
	private renderNotificationTurn(turn: HTMLElement, message: IAgentUserMessage): void {
		turn.classList.add('notification');
		const row = append(turn, $('.volt-agent-notification-row'));
		const tasks = (message.taskIds ?? []).map(id => this.orchestrator.getTask(id)).filter((task): task is NonNullable<typeof task> => !!task);
		if (!tasks.length) {
			const head = append(row, $('.volt-agent-notification-head'));
			// A watched pull request woke the chat: its icon, and a click opens it.
			const prUrl = /^\[Volt\] (?:Update on|Volt stopped watching) pull request #\d+ \((https?:\/\/[^\s)]+)\)/.exec(message.agentText ?? '')?.[1];
			const restarted = (message.agentText ?? '').startsWith('[Volt] Volt restarted');
			// A job the agent left running ended (watch_job, or its own background command).
			const job = jobWakeEnd(message.agentText);
			if (job) {
				head.classList.add('job', job);
			}
			head.appendChild(renderIcon(prUrl ? Codicon.gitPullRequest : restarted ? Codicon.debugRestart : job === 'done' ? Codicon.passFilled : job === 'failed' ? Codicon.error : job ? Codicon.watch : Codicon.layers));
			append(head, $('span.volt-agent-notification-text')).textContent = message.text;
			if (prUrl) {
				head.classList.add('pull-request');
				setAgentTooltip(head, localize('voltAgent.notification.openPr', "Open the pull request"));
				this.threadListeners.add(addDisposableListener(head, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					void this.commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, prUrl, this.sessionKey);
				}));
			}
			return;
		}
		const list = append(row, $('.volt-agent-notification-list'));
		const now = Date.now();
		for (const task of tasks) {
			renderCursorSubagentRow(list, subagentView(agentRow(task), ref => this.providerOf(ref)), {
				store: this.threadListeners,
				now,
				tooltip: this.tooltip,
				// A report: the stack icon, no heading; a click opens the subagent's chat.
				mark: () => createReportStackIcon(list),
				onOpen: view => this.openSubagent(view.key),
			});
		}
	}

	/** The top of a subagent's chat: whose subagent it is, a click away from the parent. */
	private renderSubagentOfPill(turn: HTMLElement): void {
		const thread = this.orchestrator.getThread(this.sessionKey);
		const parentId = thread?.parentId ?? this.history.sessionParent(this.sessionKey);
		if (!parentId) {
			return;
		}
		const parentTitle = this.history.get(parentId)?.title ?? this.orchestrator.getThread(parentId)?.title ?? localize('voltAgent.subagentOf.untitled', "its parent chat");
		const divider = append(turn, $('.volt-agent-subagent-of'));
		const pill = append(divider, $('span.volt-agent-subagent-of-pill'));
		pill.appendChild(renderIcon(Codicon.hubot));
		append(pill, $('span.label')).textContent = localize('voltAgent.subagentOf', "Subagent of");
		append(pill, $('span.parent')).textContent = `· ${parentTitle}`;
	}

	/**
	 * "From · Release captain" above a message another chat's agent wrote (or "Launched by", "Forked
	 * by"); a click opens that chat.
	 */
	private renderFromThreadPill(turn: HTMLElement, from: NonNullable<IAgentUserMessage['fromThread']>): void {
		if (from.kind === 'voice') {
			this.renderVoicePill(turn, from.id);
			return;
		}
		const divider = append(turn, $('.volt-agent-subagent-of.from-thread'));
		const pill = append(divider, $('span.volt-agent-subagent-of-pill'));
		pill.appendChild(renderIcon(from.kind === 'fork' ? Codicon.repoForked : from.kind === 'merge' ? Codicon.gitMerge : from.kind === 'launch' ? Codicon.rocket : from.kind === 'continue' ? Codicon.export : Codicon.commentDiscussion));
		append(pill, $('span.label')).textContent = from.kind === 'fork'
			? localize('voltAgent.fromThread.fork', "Forked by")
			: from.kind === 'merge' ? localize('voltAgent.fromThread.merge', "Merged back by")
				: from.kind === 'launch' ? localize('voltAgent.fromThread.launch', "Started by")
					: from.kind === 'continue' ? localize('voltAgent.fromThread.continue', "Continued from") : localize('voltAgent.fromThread.message', "From");
		append(pill, $('span.parent')).textContent = `· ${from.external ? from.title : this.history.get(from.id)?.title || from.title}`;
		if (from.external) {
			// An agent outside Volt (Claude Code, Codex, …) the user connected: there is no chat to open.
			divider.classList.add('external');
			append(pill, $('span.volt-agent-external-tag')).textContent = localize('voltAgent.fromThread.externalTag', "external");
		}
		pill.setAttribute('role', 'button');
		pill.tabIndex = 0;
		setAgentTooltip(pill, from.external
			? localize('voltAgent.fromThread.external', "Written by {0}, an agent outside Volt that you connected, not by you. Click to see or revoke connected agents.", from.title)
			: from.kind === 'continue'
				? localize('voltAgent.fromThread.continueHint', "You sent this queued message to a new chat. Its agent got that chat's conversation as a condensed handoff. Click to open that chat.")
				: localize('voltAgent.fromThread.open', "Written by the agent of another chat, not by you. Click to open that chat."));
		const open = (e: UIEvent) => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(from.external ? OPEN_CONNECTED_AGENTS_COMMAND_ID : OPEN_AGENT_COMMAND_ID, from.id);
		};
		this.threadListeners.add(addDisposableListener(pill, 'click', open));
		this.threadListeners.add(addDisposableListener(pill, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				open(e);
			}
		}));
	}

	/** Cursor's "Sent by voice call" above a message a voice call's agent sent; it opens the call's transcript. */
	private renderVoicePill(turn: HTMLElement, callId: string): void {
		const divider = append(turn, $('.volt-agent-subagent-of.from-thread.from-voice'));
		const pill = append(divider, $('span.volt-agent-subagent-of-pill'));
		pill.appendChild(createWaveformIcon());
		append(pill, $('span.label')).textContent = localize('voltAgent.fromVoice', "Sent by voice call");
		pill.setAttribute('role', 'button');
		pill.tabIndex = 0;
		setAgentTooltip(pill, localize('voltAgent.fromVoiceHint', "Your voice call sent this. Click to see the call's transcript."));
		const open = (e: UIEvent) => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(OPEN_VOICE_CALL_TRANSCRIPT_COMMAND_ID, { callId, sessionId: this.sessionKey });
		};
		this.threadListeners.add(addDisposableListener(pill, 'click', open));
		this.threadListeners.add(addDisposableListener(pill, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				open(e);
			}
		}));
	}

	private forkFromTurn(turnId: string): void {
		this.forkService.forkChat(this.sessionKey, { throughTurnId: turnId, workspace: 'worktree', open: true })
			.catch(err => this.notificationService.error(localize('voltAgent.forkFailed', "Could not fork this chat: {0}", err instanceof Error ? err.message : String(err))));
	}

	/** The last turn of each fork cut from this chat. */
	private forkedTurns(): Set<string> {
		if (!this.forkedTurnIds) {
			this.forkedTurnIds = new Set();
			for (const session of this.history.list()) {
				const origin = session.forkOf;
				if (origin?.id === this.sessionKey && origin.lastTurn) {
					this.forkedTurnIds.add(origin.lastTurn);
				}
			}
		}
		return this.forkedTurnIds;
	}

	/** Once a fork is cut at the chat's last turn, its fork button hides until a new message follows it. */
	private forkHidden(turnId: string): boolean {
		return this.messages.at(-1)?.id === turnId && this.forkedTurns().has(turnId);
	}

	private syncForkButtons(): void {
		for (const button of this.threadContent.querySelectorAll<HTMLElement>('[data-fork-turn]')) {
			const turnId = button.dataset.forkTurn;
			button.classList.toggle('hidden', turnId !== undefined && this.forkHidden(turnId));
		}
	}

	/** On a forked chat's first turn: where it came from, and a way to merge its changes back. */
	private renderForkOrigin(exchange: HTMLElement): void {
		const origin = this.history.get(this.sessionKey)?.forkOf;
		if (!origin) {
			return;
		}
		const divider = append(exchange, $('.volt-agent-subagent-of.fork-origin'));
		const from = append(divider, $('span.volt-agent-subagent-of-pill'));
		from.appendChild(renderIcon(Codicon.repoForked));
		append(from, $('span.label')).textContent = localize('voltAgent.forkOrigin.from', "Forked from");
		append(from, $('span.parent')).textContent = `· ${this.history.get(origin.id)?.title || origin.title}`;
		from.setAttribute('role', 'button');
		from.tabIndex = 0;
		setAgentTooltip(from, localize('voltAgent.forkOrigin.open', "Open the chat this was forked from."));
		const openParent = (e: UIEvent) => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, origin.id);
		};
		this.threadListeners.add(addDisposableListener(from, 'click', openParent));
		this.threadListeners.add(addDisposableListener(from, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				openParent(e);
			}
		}));

		const merge = append(divider, $('span.volt-agent-subagent-of-pill'));
		merge.appendChild(renderIcon(Codicon.gitMerge));
		append(merge, $('span.label')).textContent = localize('voltAgent.forkOrigin.merge', "Merge back");
		merge.setAttribute('role', 'button');
		merge.tabIndex = 0;
		setAgentTooltip(merge, localize('voltAgent.forkOrigin.mergeTip', "Merge this chat's changes into the chat it was forked from, and tell that chat."));
		const mergeBack = (e: UIEvent) => {
			e.preventDefault();
			e.stopPropagation();
			this.mergeBackToParent();
		};
		this.threadListeners.add(addDisposableListener(merge, 'click', mergeBack));
		this.threadListeners.add(addDisposableListener(merge, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				mergeBack(e);
			}
		}));
	}

	private mergeBackToParent(): void {
		this.forkService.mergeBack(this.sessionKey, { apply: true })
			.catch(err => this.notificationService.error(localize('voltAgent.mergeBackFailed', "Could not merge this chat back: {0}", err instanceof Error ? err.message : String(err))));
	}

	/** "Scheduled · Daily CI check" above a prompt a scheduled task sent; a click opens the task list. */
	private renderScheduledPill(turn: HTMLElement, scheduled: NonNullable<IAgentUserMessage['scheduled']>): void {
		const divider = append(turn, $('.volt-agent-subagent-of.scheduled'));
		const pill = append(divider, $('span.volt-agent-subagent-of-pill'));
		pill.appendChild(scheduled.webhook ? renderIcon(Codicon.plug) : createHomeAutomationsIcon());
		append(pill, $('span.label')).textContent = scheduled.webhook ? localize('voltAgent.webhookRun', "Webhook") : localize('voltAgent.automationRun', "Automation");
		append(pill, $('span.parent')).textContent = `· ${scheduled.title}`;
		pill.setAttribute('role', 'button');
		pill.tabIndex = 0;
		setAgentTooltip(pill, localize('voltAgent.automationRun.open', "Sent by an automation. Click to open it."));
		this.threadListeners.add(addDisposableListener(pill, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID, scheduled.id);
		}));
	}

	/** The sent messages for the left rail; each reply is read only when its card opens. */
	private navTurns(): IAgentTurnNavTurn[] {
		const turns: IAgentTurnNavTurn[] = [];
		for (const [index, message] of this.messages.entries()) {
			if (message.kind !== 'user') {
				continue;
			}
			const next = this.messages[index + 1];
			turns.push({
				prompt: isBareCompactCommand(message) && this.replyCompacts(index)
					? localize('voltAgent.compactContext', "Compact context")
					: message.text.replace(/\s+/g, ' ').trim() || (message.chips ?? []).join(', '),
				reply: () => {
					if (next?.kind !== 'agent') {
						return undefined;
					}
					const markdown = next.segments.flatMap(segment => segment.kind === 'text' ? [segment.text] : []).join('\n\n') || next.text || '';
					return turnNavPreview(markdown) || undefined;
				},
			});
		}
		return turns;
	}

	/** Index of the message that starts the last exchange. */
	private lastExchangeStart(): number {
		for (let i = this.messages.length - 1; i >= 0; i--) {
			if (startsExchange(this.messages[i])) {
				return i;
			}
		}
		return this.messages.length ? 0 : -1;
	}

	/**
	 * Streaming redraw: only the last exchange is rebuilt; everything above it keeps its DOM,
	 * its rendered markdown, and its highlighted code. Frame cost no longer grows with the
	 * length of the conversation. Anything structural falls back to a full render.
	 */
	private canRenderTail(): boolean {
		const exchange = this.tailExchange;
		return !!exchange && exchange.isConnected && this.renderedCount === this.messages.length && this.editHoldsStill() && this.tailFrom === this.lastExchangeStart() && this.tailFrom >= 0;
	}

	/**
	 * No prompt is open for editing, or the one open is drawn: above the live exchange, or the live
	 * exchange's own prompt, whose turn the tail redraw keeps (redrawExchange). A reply streaming
	 * below then patches only its own exchange, so the edit and the thread around it hold still.
	 * Rebuilding the whole thread on every chunk instead moved the chat under the edit box and took
	 * the reader's scroll away.
	 */
	private editHoldsStill(): boolean {
		return this.editingUserIndex === undefined || this.tailFrom >= 0;
	}

	private renderThreadTail(scrollToEnd: boolean): void {
		const exchange = this.tailExchange;
		if (!exchange || !this.canRenderTail()) {
			if (this.canAppendThread()) {
				this.appendThread();
				this.trimDrawnThread();
				this.finishThreadRender(scrollToEnd);
			} else {
				this.renderThread(scrollToEnd);
			}
			return;
		}
		// A streaming reply is patched row by row (patchLiveTurn); otherwise the exchange is redrawn in place.
		if (!this.patchLiveTurn()) {
			this.tailListeners.clear();
			this.liveTurn = undefined;
			this.redrawExchange(exchange, this.tailFrom, this.messages.length);
			this.reuse.retain(new Set(this.messages.slice(this.tailFrom)));
			this.observeTailExchange();
		}
		this.syncStreamingClass();
		// One layout read, at the end of this frame (the resize observer follows growth after it).
		this.scheduleScrollSync(scrollToEnd);
		if (this.findWidget?.isVisible()) {
			this.applyFindHighlights(false);
		}
		this.refreshContextUsage();
		this.publishSessionChanges(true);
		this.syncTasksCard();
	}

	/**
	 * A new turn keeps the thread above it: the exchanges before the live one are untouched, the
	 * live one is redrawn in place (its reply is no longer the last), and the turns after it are
	 * appended. Rebuilding the whole thread here cost ~0.4 s at 20 turns. False when the drawn
	 * thread no longer matches the messages above the live exchange (a regenerate or an edit).
	 */
	private canAppendThread(): boolean {
		const exchange = this.tailExchange;
		const from = this.tailFrom;
		return !!exchange && exchange.parentNode === this.threadContent && !exchange.nextSibling && this.editHoldsStill()
			&& from >= 0 && from < this.messages.length && (from === 0 || startsExchange(this.messages[from]))
			&& this.settledMessages.length === from && this.settledMessages.every((message, index) => this.messages[index] === message);
	}

	private appendThread(): void {
		const exchange = this.tailExchange!;
		const starts = [this.tailFrom];
		for (let index = this.tailFrom + 1; index < this.messages.length; index++) {
			if (startsExchange(this.messages[index])) {
				starts.push(index);
			}
		}
		this.tailListeners.clear();
		this.redrawExchange(exchange, this.tailFrom, starts[1] ?? this.messages.length);
		this.reuse.retain(new Set(this.messages.slice(this.tailFrom, starts[1])));
		if (starts.length > 1) {
			// The old live exchange is settled now: its listeners and cached rows go with it (a full render, or rerenderExchangeOf).
			const settled = this.settledListeners.add(new DisposableStore());
			settled.add(this.tailListeners);
			settled.add(this.reuse);
			this.exchangeStores.set(exchange, settled);
			this.liveTurn = undefined;
			this.tailListeners = new DisposableStore();
			this.reuse = new TranscriptReuse();
			this.tailTurns = new Map();
			for (let k = 1; k < starts.length; k++) {
				const last = k === starts.length - 1;
				const element = this.appendExchange();
				this.renderingTail = last;
				if (!last) {
					this.exchangeListeners = this.settledListeners.add(new DisposableStore());
					this.exchangeStores.set(element, this.exchangeListeners);
				}
				try {
					for (let index = starts[k]; index < (starts[k + 1] ?? this.messages.length); index++) {
						this.renderThreadMessage(element, this.messages[index], index);
					}
				} finally {
					this.renderingTail = false;
					this.exchangeListeners = undefined;
				}
				adoptVisualFrames(element);
				if (last) {
					this.tailExchange = element;
					this.tailFrom = starts[k];
				}
			}
			this.settledMessages = this.messages.slice(0, this.tailFrom);
			this.observeTailExchange();
		}
		this.renderedCount = this.messages.length;
	}

	/** Redraws messages `from`..`to` into `exchange`, which is on screen, as the live exchange. */
	private redrawExchange(exchange: HTMLElement, from: number, to: number): void {
		this.renderingTail = true;
		// The exchange is updated in place: a reply already on screen keeps its turn element and only
		// its changed rows are drawn again (moving or replacing finished rows restyled them all and
		// restarted their fades). Other turns are drawn off-document and swapped in.
		const scratch = $('.volt-agent-exchange');
		const desired: Node[] = [];
		const stale: Node[] = [];
		const origin = exchange.querySelector(':scope > .volt-agent-subagent-of.fork-origin');
		if (origin && from === 0) {
			desired.push(origin);
		}
		// The prompt open for editing keeps its turn: the edit composer, its caret and its place stay.
		const editing = this.editingUserIndex !== undefined && this.editingUserIndex >= from && this.editingUserIndex < to
			? exchange.querySelector<HTMLElement>(':scope > .volt-agent-turn.user.editing')
			: null;
		this.tailStale = stale;
		try {
			for (let index = from; index < to; index++) {
				const message = this.messages[index];
				if (editing && index === this.editingUserIndex) {
					desired.push(editing);
					continue;
				}
				const turn = message.kind === 'agent' ? this.tailTurns.get(message) : undefined;
				if (message.kind === 'agent' && turn?.parentNode === exchange) {
					this.renderAgentTurn(turn, message);
					desired.push(turn);
					continue;
				}
				const from = scratch.childNodes.length;
				this.renderThreadMessage(scratch, message, index);
				desired.push(...Array.from(scratch.childNodes).slice(from));
			}
		} finally {
			this.renderingTail = false;
			this.tailStale = undefined;
		}
		const drawn = new Set(this.messages.slice(from, to));
		for (const message of this.tailTurns.keys()) {
			if (!drawn.has(message)) {
				this.tailTurns.delete(message);
			}
		}
		stale.push(...reconcileChildren(exchange, desired));
		// Live pages move out of the rows they were in before those rows go.
		adoptVisualFrames(exchange);
		for (const node of stale) {
			node.parentNode?.removeChild(node);
		}
		// An edit turn drawn fresh (none was on screen to keep) takes the composer into its slot.
		if (this.editingUserIndex !== undefined && !editing && this.editingUserIndex >= from && this.editingUserIndex < to) {
			this.syncComposerPlacement();
		}
	}

	/**
	 * Parks the shown chat's thread (nodes and listeners) where it is, hidden, so showing it again is a
	 * visibility flip that keeps its layout, not a rebuild or a re-inserted tree laid out from scratch.
	 */
	private stashThread(): void {
		const input = this.threadInput;
		const behind = this.threadBehind;
		this.threadInput = undefined;
		this.threadBehind = false;
		if (!input || input.isDisposed() || this.editingUserIndex !== undefined || !this.threadContent.firstChild || this.renderedCount !== this.messages.length) {
			this.resetDeferredHead();
			return;
		}
		// A chat following its end parks only its last exchanges: the rest are drawn again when scrolled to.
		if (this.stickToBottom) {
			this.undrawHead(STASHED_DRAWN_EXCHANGES);
		}
		const head = { headEnd: this.headEnd, headExchanges: this.headExchanges, headUsers: this.headUsers };
		this.resetDeferredHead();
		this.dropStashedThread(input.sessionId);
		parkVisualFrames(this.threadContent, this.visualParking);
		const elements = this.threadContent.getElementsByTagName('*').length;
		// A parked reply is drawn afresh if it changes; drop the fade so parked text does not fade in again.
		for (const span of this.threadContent.querySelectorAll(`.${FRESH_TEXT_CLASS}`)) {
			span.replaceWith(...span.childNodes);
		}
		const content = this.threadView.parkContent();
		const entry: IStashedThread = {
			input,
			messages: this.messages,
			content,
			settled: this.settledListeners,
			tail: this.tailListeners,
			tailExchange: this.tailExchange,
			tailTurns: this.tailTurns,
			tailFrom: this.tailFrom,
			renderedCount: this.renderedCount,
			settledMessages: this.settledMessages,
			...head,
			reuse: this.reuse,
			elements,
			parkedAt: Date.now(),
			// A redraw still queued, or a run event while another chat loaded, means the nodes are behind the messages.
			stale: this.renderHandle !== undefined || behind,
			watch: new DisposableStore(),
		};
		// The parked reply is drawn afresh when it comes back (its fades were dropped above).
		this.liveTurn = undefined;
		entry.watch.add(input.controller.onDidChange(() => entry.stale = true));
		entry.watch.add(input.onWillDispose(() => this.dropStashedThread(input.sessionId)));
		this.stashedThreads.set(input.sessionId, entry);
		this.settledListeners = new DisposableStore();
		this.tailListeners = new DisposableStore();
		this.reuse = new TranscriptReuse();
		this.tailExchange = undefined;
		this.tailFrom = -1;
		this.renderedCount = 0;
		this.settledMessages = [];
		this.tailTurns = new Map();
		let parked = 0;
		for (const stashed of this.stashedThreads.values()) {
			parked += stashed.elements;
		}
		const limits = stashLimits(getWindow(this.container).navigator);
		const now = Date.now();
		// Least recently shown first, so also oldest first.
		for (const [sessionId, stashed] of this.stashedThreads) {
			const expired = now - stashed.parkedAt > STASHED_THREAD_MAX_AGE_MS;
			if (stashed === entry || (!expired && this.stashedThreads.size <= limits.threads && parked <= limits.elements)) {
				break;
			}
			parked -= stashed.elements;
			this.dropStashedThread(sessionId);
		}
		this.scheduleStashExpiry();
	}

	/** Lets parked threads go once they are old, also when no further switch comes: a window left on one chat keeps no others drawn. */
	private scheduleStashExpiry(): void {
		// Least recently shown first, so the first one is the next to expire.
		const oldest = this.stashedThreads.values().next().value;
		if (!oldest) {
			this.stashExpiry.clear();
			return;
		}
		this.stashExpiry.value = disposableTimeout(() => {
			const now = Date.now();
			for (const [sessionId, stashed] of this.stashedThreads) {
				if (now - stashed.parkedAt < STASHED_THREAD_MAX_AGE_MS) {
					break;
				}
				this.dropStashedThread(sessionId);
			}
			this.scheduleStashExpiry();
		}, Math.max(0, oldest.parkedAt + STASHED_THREAD_MAX_AGE_MS - Date.now()));
	}

	/** Puts a parked thread back into `threadInner`. Undefined when there is none, or it no longer matches the chat. */
	private adoptStashedThread(input: AgentEditorInput): { readonly stale: boolean } | undefined {
		const entry = this.stashedThreads.get(input.sessionId);
		if (!entry) {
			return undefined;
		}
		this.stashedThreads.delete(input.sessionId);
		entry.watch.dispose();
		if (entry.input !== input || entry.messages !== input.messages || entry.renderedCount > input.messages.length) {
			entry.settled.dispose();
			entry.tail.dispose();
			entry.reuse.dispose();
			entry.content.remove();
			return undefined;
		}
		this.settledListeners.dispose();
		this.tailListeners.dispose();
		this.reuse.dispose();
		this.settledListeners = entry.settled;
		this.tailListeners = entry.tail;
		this.reuse = entry.reuse;
		this.threadView.unparkContent(entry.content);
		adoptVisualFrames(this.threadContent);
		this.tailExchange = entry.tailExchange;
		this.tailTurns = entry.tailTurns;
		this.tailFrom = entry.tailFrom;
		this.renderedCount = entry.renderedCount;
		this.settledMessages = entry.settledMessages;
		this.headEnd = entry.headEnd;
		this.headExchanges = entry.headExchanges;
		this.headUsers = entry.headUsers;
		this.observeTailExchange();
		return { stale: entry.stale };
	}

	private dropStashedThread(sessionId: string): void {
		const entry = this.stashedThreads.get(sessionId);
		if (!entry) {
			return;
		}
		this.stashedThreads.delete(sessionId);
		entry.watch.dispose();
		entry.settled.dispose();
		entry.tail.dispose();
		entry.reuse.dispose();
		if (entry.content !== this.threadContent) {
			entry.content.remove();
		}
	}

	/**
	 * Hands the transcript to the changes service. A streamed frame (`onlyIfFilesChanged`) only does
	 * when the live reply's file blocks changed: the service's own check walks every reply.
	 */
	private publishSessionChanges(onlyIfFilesChanged = false): void {
		const lastMessage = this.messages.at(-1);
		const live = lastMessage ? messageFileChangesSignature(lastMessage) : '';
		const published = this.publishedChanges;
		if (onlyIfFilesChanged && published && published.session === this.sessionKey && published.messages === this.messages && published.count === this.messages.length && published.live === live) {
			return;
		}
		this.publishedChanges = { session: this.sessionKey, messages: this.messages, count: this.messages.length, live };
		this.sessionChanges.setSessionTranscript(this.sessionKey, this.messages);
	}

	/** The chat's changes as a diff tab; its header switches scope and opens Source Control. */
	openSessionChanges(scope: AgentChangesScope = 'uncommitted'): Promise<void> {
		this.surfaceHost.openChanges(scope);
		return Promise.resolve();
	}

	/** Opens a file with pending agent edits at its first change, where Keep / Undo are drawn. */
	private openPendingFile(file: IAgentPendingFile): void {
		const first = file.changes[0];
		this.surfaceHost.openFile(file.uri, first ? { startLine: Math.max(1, first.modified.startLineNumber) } : undefined);
	}

	get sessionId(): string {
		return this.sessionKey;
	}

	private renderUserTurn(turn: HTMLElement, message: IAgentUserMessage, index: number): void {
		const editable = this.canEditUser(index);
		if (this.canResendCancelledUser(index)) {
			turn.classList.add('cancelled');
		}
		if (editable) {
			turn.classList.add('editable');
		}
		const row = append(turn, $('.volt-agent-user-row'));
		const bubble = append(row, $('.volt-agent-bubble'));
		if (/\n/.test(message.text) || !!message.chips?.length) {
			bubble.classList.add('multiline');
		}
		if (message.promptExpanded) {
			bubble.classList.add('prompt-expanded');
		} else if (message.text.split('\n').length > 2 || message.text.length > 160) {
			bubble.classList.add('clamped');
		}
		const clip = append(bubble, $('.volt-agent-user-clip'));
		const main = append(clip, $('.volt-agent-user-main'));
		const media = userMessageMedia(message);
		if (media.length) {
			// Pictures above the text: Stop keeps the corner rather than centering on one line.
			bubble.classList.add('multiline');
			const strip = this.threadListeners.add(new AgentImageStrip({ onOpen: i => this.openMessageMedia(message, i) }, 'in-message'));
			main.appendChild(strip.element);
			const stripItems = media.map((mention, i): IAgentImageStripItem => mention.video
				? { key: `${i}`, name: mention.label, bytes: mention.video.poster, mime: 'image/jpeg', size: mention.video.size, video: { duration: mention.video.duration } }
				: { key: `${i}`, name: mention.label, bytes: mention.image!.bytes, mime: mention.image!.mime, size: mention.image!.bytes.byteLength });
			strip.update(stripItems);
			// One row; "+N" on the last tile opens them all.
			this.threadListeners.add(fitImageStripToOneRow(strip, i => this.openMessageMedia(message, i)));
		}
		const text = append(main, $('.volt-agent-text'));
		this.userMessageTexts.set(text, message);
		this.renderUserMessageText(text, message);
		// Bottom-right of the first lines of a long prompt; CSS shows it only while the bubble is clamped.
		const readMore = append(clip, $('button.volt-agent-user-read-more')) as HTMLButtonElement;
		readMore.type = 'button';
		readMore.appendChild(createStrokeIcon('read-more', ['M4 6h16', 'M4 10h16', 'M4 14h16', 'M4 18h10']));
		append(readMore, $('span')).textContent = localize('voltAgent.readMore', "Read more");
		const applyClamp = (multiline: boolean, clamped: boolean) => {
			if (multiline) {
				bubble.classList.add('multiline');
			}
			bubble.classList.toggle('clamped', clamped);
			// Only while part of the prompt is hidden; a prompt shown whole has nothing more to show.
			setAgentTooltip(bubble, clamped ? localize('voltAgent.showFullPrompt', "Show full prompt") : undefined);
		};
		// In three steps, each run for every prompt of the thread before the next one starts (see
		// queuePromptClamp): unclamp, measure, apply.
		let wasClamped = false;
		let height = 0;
		let connected = false;
		const syncUserPromptClamp: IPromptClampSync = {
			unclamp: () => {
				if (!message.promptExpanded) {
					// Measured unclamped: the line clamp would hide the lines being counted.
					wasClamped = bubble.classList.contains('clamped');
					bubble.classList.remove('clamped');
				}
			},
			measure: () => {
				height = text.scrollHeight;
				connected = text.isConnected;
			},
			apply: () => {
				if (message.promptExpanded) {
					if (height > 30) {
						bubble.classList.add('multiline');
					}
					bubble.classList.remove('clamped');
					bubble.classList.add('prompt-expanded');
					setAgentTooltip(bubble, undefined);
					return;
				}
				bubble.classList.toggle('clamped', wasClamped);
				if (!height || !connected) {
					// Not laid out (a hidden pane, a panel still opening): keep the guess from the text and
					// measure on the next draw instead of caching "fits" and showing a long brief whole.
					return;
				}
				const measured = { width: this.layoutWidth, text: message.text, multiline: height > 30, clamped: height > 24 * 2 + 1 };
				this.promptClamps.set(message, measured);
				applyClamp(measured.multiline, measured.clamped);
			},
		};
		// The live exchange redraws the prompt many times a second; measure it once per width.
		const known = this.promptClamps.get(message);
		if (!message.promptExpanded && known && known.width === this.layoutWidth && known.text === message.text) {
			applyClamp(known.multiline, known.clamped);
		} else {
			this.queuePromptClamp(getWindow(text), syncUserPromptClamp);
		}
		if (message.chips?.length) {
			const chipRow = append(main, $('.volt-agent-chips'));
			for (const chip of message.chips) {
				const el = append(chipRow, $('.volt-agent-chip'));
				this.setSearchableText(el, chip);
			}
		}
		// A read-only subagent chat: its brief takes no stop-and-edit and no checkpoint restore.
		const readOnly = this.isReadOnlyTaskChat();
		// The latest prompt always carries Stop: it may be drawn before its run starts streaming, and a
		// settled message is not redrawn, so syncStreamingClass shows and hides it (the `running` class).
		const latest = !readOnly && this.isLatestUser(index);
		if (latest) {
			this.latestUserTurn = turn;
			turn.classList.toggle('running', this.isStreaming());
			const stop = append(bubble, $('button.volt-agent-user-stop')) as HTMLButtonElement;
			stop.type = 'button';
			stop.setAttribute('aria-label', localize('voltAgent.stop', "Stop"));
			setAgentTooltip(stop, localize('voltAgent.stop', "Stop"));
			stop.appendChild(createStopIcon());
			this.threadListeners.add(addDisposableListener(stop, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				this.stopAndEditPrompt();
			}));
		}
		if (!readOnly && message.id) {
			// One corner button (Cursor's restore glyph): previews the file changes made since this
			// message and reverts them if the user agrees. The chat stays as it is (editing the message
			// rewinds it). Drawn even while a run streams (hidden then, see syncStreamingClass): a
			// settled message is not redrawn when the run ends.
			const turnId = message.id;
			turn.classList.add('has-rewind');
			const rewind = append(bubble, $('button.volt-agent-user-restore')) as HTMLButtonElement;
			rewind.type = 'button';
			rewind.setAttribute('aria-label', localize('voltAgent.revertSince', "Revert Changes Since This Message"));
			setAgentTooltip(rewind, localize('voltAgent.revertSince.hint', "Revert the file changes made since this message"));
			rewind.appendChild(renderIcon(Codicon.discard));
			this.threadListeners.add(addDisposableListener(rewind, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				void this.revertFilesSince(turnId);
			}));
		}
	}

	/**
	 * The message's revert button: shows the file changes made since this message (the agent's
	 * hunks, as diffs) and puts the files back as they were before it once the user agrees. The
	 * chat and the composer are left alone.
	 */
	private async revertFilesSince(turnId: string): Promise<void> {
		if (this.isStreaming() || this.isReadOnlyTaskChat()) {
			return;
		}
		const sessionId = this.sessionKey;
		const userTurn = this.userTurnOf(turnId);
		if (!hasCommand(CHECKPOINT_RESTORE_COMMAND) || !hasCommand(CHECKPOINT_REVERT_PREVIEW_COMMAND)) {
			return;
		}
		const files = await this.commandService.executeCommand<readonly IAgentRevertPreviewFile[]>(CHECKPOINT_REVERT_PREVIEW_COMMAND, { sessionId, turnId, userTurn })
			.catch(err => { this.logService.warn('[volt agent] revert preview failed', err); return undefined; });
		if (this.sessionKey !== sessionId || this.isStreaming()) {
			return;
		}
		if (!files) {
			this.notificationService.info(localize('voltAgent.revertSince.noCheckpoint', "There is no checkpoint for this message. Checkpoints need the project to be a folder on this computer."));
			return;
		}
		if (!files.length) {
			this.notificationService.info(localize('voltAgent.revertSince.none', "No files changed since this message."));
			return;
		}
		const layoutService = this.instantiationService.invokeFunction(accessor => accessor.get(ILayoutService));
		const confirmed = await showAgentRevertPreview(this.instantiationService, layoutService, files);
		if (!confirmed || this.sessionKey !== sessionId || this.isStreaming()) {
			return;
		}
		await this.commandService.executeCommand<boolean>(CHECKPOINT_RESTORE_COMMAND, { sessionId, turnId, userTurn }).catch(err => this.logService.warn('[volt agent] revert files failed', err));
	}

	/**
	 * Cursor's "Revert files to this message?" before an earlier prompt is resubmitted: later turns
	 * are removed, and their file changes can be reverted to match or kept. Asked only when the
	 * checkpoint service says the files differ. Resolves false when the user cancels.
	 */
	private async confirmRevertForEdit(turnId: string | undefined): Promise<boolean> {
		if (!turnId || !hasCommand(CHECKPOINT_RESTORE_COMMAND) || !hasCommand(CHECKPOINT_HAS_CHANGES_COMMAND)) {
			return true;
		}
		const sessionId = this.sessionKey;
		const userTurn = this.userTurnOf(turnId);
		const changed = await this.commandService.executeCommand<boolean>(CHECKPOINT_HAS_CHANGES_COMMAND, { sessionId, turnId, userTurn }).catch(() => false);
		if (!changed) {
			return true;
		}
		let revert = this.storageService.getBoolean(REVERT_ON_EDIT_ALWAYS_KEY, StorageScope.APPLICATION, false);
		if (!revert) {
			const { result, checkboxChecked } = await this.dialogService.prompt<'revert' | 'keep' | 'cancel'>({
				message: localize('voltAgent.revertOnEdit.title', "Revert files to this message?"),
				detail: localize('voltAgent.revertOnEdit.detail', "Later messages in this chat will be removed. File changes after this message can be reverted so they match, or kept as they are."),
				buttons: [
					{ label: localize({ key: 'voltAgent.revertOnEdit.revert', comment: ['&& denotes a mnemonic'] }, "&&Revert Files"), run: () => 'revert' },
					{ label: localize({ key: 'voltAgent.revertOnEdit.keep', comment: ['&& denotes a mnemonic'] }, "&&Keep Files"), run: () => 'keep' },
				],
				cancelButton: { label: localize('voltAgent.revertOnEdit.cancel', "Cancel"), run: () => 'cancel' },
				checkbox: { label: localize('voltAgent.revertOnEdit.always', "Always revert") },
			});
			if (result === 'cancel') {
				return false;
			}
			revert = result === 'revert';
			if (revert && checkboxChecked) {
				this.storageService.store(REVERT_ON_EDIT_ALWAYS_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
			}
		}
		if (revert) {
			if (this.isStreaming()) {
				// The files must not change under the restore.
				if (this.input instanceof AgentEditorInput) {
					this.input.controller.skipCurrentRun();
				}
				this.stopAgent();
			}
			await this.commandService.executeCommand<boolean>(CHECKPOINT_RESTORE_COMMAND, { sessionId, turnId, userTurn }).catch(err => this.logService.warn('[volt agent] revert files failed', err));
		}
		return true;
	}

	private onUserMessageClick(e: MouseEvent): void {
		if (this.suppressStartEdit || this.editingUserIndex !== undefined || !isHTMLElement(e.target)) {
			return;
		}
		const readMore = e.target.closest('.volt-agent-user-read-more');
		if (readMore) {
			e.preventDefault();
			e.stopPropagation();
			const turn = readMore.closest('.volt-agent-turn.user');
			const index = turn ? this.indexOfUserTurn(turn) : undefined;
			const message = index !== undefined ? this.messages[index] : undefined;
			const bubble = readMore.closest('.volt-agent-bubble');
			if (message?.kind === 'user' && isHTMLElement(bubble)) {
				this.expandUserPrompt(message, bubble);
			}
			return;
		}
		if (e.target.closest('.volt-agent-edit-slot') || e.target.closest('.volt-agent-user-stop') || e.target.closest('.volt-agent-user-restore') || e.target.closest('.volt-agent-image-tile')) {
			return;
		}
		const turn = e.target.closest('.volt-agent-turn.user');
		if (!turn || !this.threadContent.contains(turn)) {
			return;
		}
		const index = this.indexOfUserTurn(turn);
		if (index === undefined) {
			return;
		}
		const message = this.messages[index];
		if (!message || message.kind !== 'user') {
			return;
		}
		// A clamped prompt opens first, as Read more does; the next click edits it.
		const bubble = turn.querySelector('.volt-agent-bubble');
		if (isHTMLElement(bubble) && bubble.classList.contains('clamped')) {
			e.preventDefault();
			e.stopPropagation();
			this.expandUserPrompt(message, bubble);
			return;
		}
		if (!this.canEditUser(index)) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		this.startUserEdit(index);
	}

	private expandUserPrompt(message: IAgentUserMessage, bubble: HTMLElement): void {
		if (this.expandedPrompt && this.expandedPrompt.message !== message) {
			this.foldExpandedPrompt();
		}
		message.promptExpanded = true;
		bubble.classList.remove('clamped');
		bubble.classList.add('prompt-expanded');
		setAgentTooltip(bubble, undefined);
		this.expandedPrompt = { message, bubble };
	}

	/** A press outside the opened prompt folds it to its first lines again; a press on it goes on to edit it. */
	private foldExpandedPromptOutside(e: PointerEvent): void {
		const open = this.expandedPrompt;
		if (!open || (isHTMLElement(e.target) && this.bubbleOf(open)?.contains(e.target))) {
			return;
		}
		this.foldExpandedPrompt();
	}

	private foldExpandedPrompt(): void {
		const open = this.expandedPrompt;
		this.expandedPrompt = undefined;
		if (!open) {
			return;
		}
		open.message.promptExpanded = false;
		const bubble = this.bubbleOf(open);
		if (!bubble) {
			return; // redrawn since: the next draw reads the flag
		}
		bubble.classList.remove('prompt-expanded');
		bubble.classList.toggle('clamped', this.promptClamps.get(open.message)?.clamped ?? true);
		setAgentTooltip(bubble, localize('voltAgent.showFullPrompt', "Show full prompt"));
	}

	/** The opened prompt's bubble on screen now: the live exchange may have drawn it again. */
	private bubbleOf(open: { readonly message: IAgentUserMessage; readonly bubble: HTMLElement }): HTMLElement | undefined {
		if (open.bubble.isConnected) {
			return open.bubble;
		}
		for (const turn of this.threadContent.querySelectorAll('.volt-agent-turn.user')) {
			const index = this.indexOfUserTurn(turn);
			const bubble = turn.querySelector('.volt-agent-bubble');
			if (index !== undefined && this.messages[index] === open.message && isHTMLElement(bubble)) {
				return bubble;
			}
		}
		return undefined;
	}

	private indexOfUserTurn(turn: Element): number | undefined {
		const drawn = Array.from(this.threadContent.querySelectorAll('.volt-agent-turn.user')).indexOf(turn);
		if (drawn < 0) {
			return undefined;
		}
		const ordinal = drawn + this.headUsers;
		let userOrdinal = -1;
		for (const [index, item] of this.messages.entries()) {
			if (item.kind !== 'user') {
				continue;
			}
			userOrdinal++;
			if (userOrdinal === ordinal) {
				return index;
			}
		}
		return undefined;
	}

	private isCancelledAgent(message: IAgentAssistantMessage): boolean {
		if (message.cancelled) {
			return true;
		}
		const status = message.activity?.status?.toLowerCase() ?? '';
		return /cancel|abort|stopp/.test(status);
	}

	/** The latest prompt the user sent: Volt's own rows after it (a restart, a plan continuation, subagent reports) do not take its Stop. */
	private isLatestUser(index: number): boolean {
		return !this.messages.slice(index + 1).some(startsExchange);
	}

	private canEditUser(index: number): boolean {
		const message = this.messages[index];
		// A subagent's chat is the parent's task: only the parent sends into it. A multitask agent's takes edits.
		return !!message && message.kind === 'user' && !this.isReadOnlyTaskChat();
	}

	private canResendCancelledUser(index: number): boolean {
		const next = this.messages[index + 1];
		return !!next && next.kind === 'agent' && this.isCancelledAgent(next) && !this.isStreaming() && this.isLatestUser(index);
	}

	private startUserEdit(index: number): void {
		if (this.suppressStartEdit || this.editingUserIndex === index) {
			return;
		}
		const message = this.messages[index];
		// The edit box shows the whole prompt; once the edit ends the message is back to its first lines.
		if (this.expandedPrompt?.message === message && message?.kind === 'user') {
			this.expandedPrompt = undefined;
			message.promptExpanded = false;
		}
		if (!message || message.kind !== 'user' || !this.canEditUser(index)) {
			return;
		}
		if (this.editingUserIndex !== undefined) {
			this.cancelUserEdit(false);
			this.suppressStartEdit = false;
		}
		const turn = this.userTurnAt(index);
		if (!turn) {
			return;
		}
		this.ensureEditComposer();
		this.contextUsageView?.hidePanels();
		this.hidePlusMenu();
		this.threadScrollFrozen = true;
		this.stickToBottom = false;
		this.suppressEditDismiss = true;
		this.captureEditAnchor(turn);
		const pill = turn.querySelector<HTMLElement>('.volt-agent-bubble')?.getBoundingClientRect();
		this.editingUserIndex = index;
		this.editMentionController?.clear();
		if (this.editModel && !this.editModel.isDisposed()) {
			this.editModel.setValue(message.text);
			this.editMentionController?.restoreMentions(message.mentions ?? []);
			const lastLine = this.editModel.getLineCount();
			this.editEditor?.setPosition({ lineNumber: lastLine, column: this.editModel.getLineMaxColumn(lastLine) });
			this.editEditor?.setScrollTop(0);
		}
		turn.replaceChildren();
		turn.classList.add('editing');
		turn.classList.remove('editable', 'cancelled', 'running');
		append(turn, $('.volt-agent-edit-slot'));
		this.syncComposerPlacement();
		this.layoutEditEditor();
		this.applyEditAnchor(turn);
		this.growEditBoxFrom(turn, pill);
		this.focusEditEditor();
		this.scheduleThreadPinRelease(turn);
	}

	/**
	 * The edit box opens out of the pill it replaces: it starts cut to the pill's shape at its top-right
	 * corner and grows to its own size. A clip, not a scale, so the text never stretches and the editor
	 * measures its real size throughout.
	 */
	private growEditBoxFrom(turn: HTMLElement, pill: DOMRect | undefined): void {
		const box = turn.querySelector<HTMLElement>('.volt-agent-edit-slot .volt-agent-input-box');
		if (!box || !pill?.width || getWindow(box).matchMedia('(prefers-reduced-motion: reduce)').matches) {
			return;
		}
		const to = box.getBoundingClientRect();
		const left = Math.max(0, to.width - pill.width);
		const bottom = Math.max(0, to.height - pill.height);
		if (!to.width || (!left && !bottom)) {
			return;
		}
		const radius = getWindow(box).getComputedStyle(box).borderTopLeftRadius || '20px';
		box.animate([
			{ clipPath: `inset(0 0 ${bottom}px ${left}px round ${radius})`, transform: 'scale(0.985)', opacity: 0.6 },
			{ clipPath: `inset(0 0 0 0 round ${radius})`, transform: 'none', opacity: 1 },
		], { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
	}

	/** The pill settles back in after an edit is dropped. */
	private settlePill(turn: HTMLElement): void {
		const bubble = turn.querySelector<HTMLElement>('.volt-agent-bubble');
		if (!bubble || getWindow(bubble).matchMedia('(prefers-reduced-motion: reduce)').matches) {
			return;
		}
		bubble.animate([
			{ transform: 'scale(1.04)', opacity: 0.6 },
			{ transform: 'none', opacity: 1 },
		], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
	}

	private onEditPointerDown(e: PointerEvent): void {
		if (this.suppressEditDismiss || this.editingUserIndex === undefined || !isHTMLElement(e.target)) {
			return;
		}
		if (e.target.closest('.volt-agent-edit-slot')
			|| e.target.closest('.volt-agent-edit-composer')
			|| e.target.closest('.volt-agent-input-box.editing')
			// The edit's own image, video or "+N" grid dialog.
			|| e.target.closest('.volt-agent-image-viewer-overlay')
			|| e.target.closest('.volt-agent-dropdown')
			|| e.target.closest('.volt-agent-plus-menu')
			|| e.target.closest('.monaco-context-view')
			|| e.target.closest('.context-view')
			|| e.target.closest('.suggest-widget')
			|| e.target.closest('.monaco-hover')) {
			return;
		}
		const other = e.target.closest('.volt-agent-turn.user');
		if (other && this.threadContent.contains(other)) {
			const ordinal = Array.from(this.threadContent.querySelectorAll('.volt-agent-turn.user')).indexOf(other) + this.headUsers;
			let userOrdinal = -1;
			for (const [index, item] of this.messages.entries()) {
				if (item.kind !== 'user') {
					continue;
				}
				userOrdinal++;
				if (userOrdinal === ordinal) {
					this.cancelUserEdit(false);
					this.suppressStartEdit = false;
					this.startUserEdit(index);
					return;
				}
			}
		}
		this.cancelUserEdit(false);
	}

	private cancelUserEdit(focusComposer = true): void {
		if (this.editingUserIndex === undefined) {
			return;
		}
		const index = this.editingUserIndex;
		const turn = this.threadContent.querySelector<HTMLElement>('.volt-agent-turn.user.editing') ?? this.userTurnAt(index);
		const message = this.messages[index];
		this.threadScrollFrozen = true;
		this.stickToBottom = false;
		this.suppressStartEdit = true;
		if (turn) {
			this.captureEditAnchor(turn);
		}
		this.editingUserIndex = undefined;
		this.clearEditComposer();
		this.editComposerEl?.remove();
		this.container.classList.remove('editing-user');
		if (turn && message?.kind === 'user') {
			turn.replaceChildren();
			turn.classList.remove('editing');
			this.renderUserTurn(turn, message, index);
			this.applyEditAnchor(turn);
			this.settlePill(turn);
		} else {
			this.renderThread(false);
		}
		this.scheduleThreadPinRelease(turn);
		if (focusComposer) {
			this.monacoHost?.querySelector('textarea')?.focus({ preventScroll: true });
		}
	}

	private async commitUserEdit(value: string, display?: IAgentPromptDisplay): Promise<void> {
		const index = this.editingUserIndex;
		if (index === undefined || this.committingEdit) {
			return;
		}
		const edited = this.messages[index];
		this.committingEdit = true;
		let proceed: boolean;
		try {
			proceed = await this.confirmRevertForEdit(edited?.kind === 'user' ? edited.id : undefined);
		} finally {
			this.committingEdit = false;
		}
		if (!proceed || this.editingUserIndex !== index || this.messages[index] !== edited) {
			return;
		}
		if (this.isStreaming()) {
			if (this.input instanceof AgentEditorInput) {
				this.input.controller.skipCurrentRun();
			}
			this.stopAgent();
		}
		this.editingUserIndex = undefined;
		this.clearEditComposer();
		const removed = this.messages[index];
		this.messages.splice(index);
		if (this.input instanceof AgentEditorInput) {
			this.input.recordTruncate(removed);
		}
		this.runtime.truncateSession(this.sessionKey, this.messages.filter(message => message.kind === 'user').length);
		this.syncComposerPlacement();
		this.dispatchPrompt(value, display, removed?.kind === 'user' ? removed.mode ?? this.currentMode : this.currentMode);
	}

	/** Keep the composer in the chat column so empty chats stay centered and threads pin it to the bottom. */
	private syncComposerPlacement(): void {
		const home = this.editorMainEl ?? this.container;
		if (this.composerEl.parentElement !== home) {
			const find = this.findWidget?.getDomNode();
			if (find?.parentElement === home) {
				home.insertBefore(this.composerEl, find);
			} else {
				home.appendChild(this.composerEl);
			}
		}
		const slot = this.threadContent?.querySelector<HTMLElement>('.volt-agent-edit-slot');
		const editing = this.editingUserIndex !== undefined && !!slot;
		this.container.classList.toggle('editing-user', editing);
		if (editing && slot && this.editComposerEl) {
			if (this.editComposerEl.parentElement !== slot) {
				// First in the slot: "Redo checkpoint" sits under the composer.
				slot.insertBefore(this.editComposerEl, slot.firstChild);
			}
			return;
		}
		this.editComposerEl?.remove();
	}

	private ensureEditComposer(): void {
		if (this.editEditor) {
			return;
		}

		this.editComposerEl = $('.volt-agent-composer.volt-agent-edit-composer');
		this.editInputBox = append(this.editComposerEl, $('.volt-agent-input-box.editing'));
		this.editMonacoHost = append(this.editInputBox, $('.volt-agent-monaco.show-file-icons'));
		const toolbar = append(this.editInputBox, $('.volt-agent-toolbar'));
		const start = append(toolbar, $('.volt-agent-toolbar-start'));
		const end = append(toolbar, $('.volt-agent-toolbar-end'));

		this.editPlusButton = append(start, $('button.volt-agent-plus')) as HTMLButtonElement;
		setIconButtonTooltip(this.editPlusButton, localize('voltAgent.add', "Add"));
		this.editPlusButton.appendChild(createPlusIcon());
		this.editEditorDisposables.add(addDisposableListener(this.editPlusButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.showPlusMenu('edit');
		}));

		this.editOpenNewButton = append(start, $('button.volt-agent-open-new')) as HTMLButtonElement;
		this.editOpenNewButton.type = 'button';
		this.editOpenNewButton.setAttribute('aria-label', localize('voltAgent.openInNewAgent', "Open in new agent"));
		this.editOpenNewButton.appendChild(createOpenNewAgentIcon());
		append(this.editOpenNewButton, $('span.volt-agent-open-new-label')).textContent = localize('voltAgent.openInNewAgentShort', "New agent");
		setAgentTooltip(this.editOpenNewButton, localize('voltAgent.openInNewAgentHint', "Open this prompt in a new agent tab"));
		this.editEditorDisposables.add(addDisposableListener(this.editOpenNewButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.openEditInNewAgent();
		}));

		this.editModelButton = append(end, $('button.volt-agent-model')) as HTMLButtonElement;
		this.renderModelButton(this.editModelButton, false);
		this.editEditorDisposables.add(addDisposableListener(this.editModelButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.tooltip.hide();
			this.showModelDropdown(this.editModelButton);
		}));

		this.editSendButton = append(end, $('button.volt-agent-send')) as HTMLButtonElement;
		this.editSendButton.type = 'button';
		this.editSendButton.appendChild(createSendIcon());
		setIconButtonTooltip(this.editSendButton, localize('voltAgent.send', "Send"));
		this.editEditorDisposables.add(addDisposableListener(this.editSendButton, 'click', () => this.sendUserEdit()));
		const editBlankSurfaces = new Set<EventTarget>([this.editInputBox, this.editMonacoHost, toolbar, start, end]);
		this.editEditorDisposables.add(addDisposableListener(this.editInputBox, 'mousedown', e => {
			if (e.button === 0 && e.target && editBlankSurfaces.has(e.target)) {
				e.preventDefault();
				this.editEditor?.focus();
			}
		}));

		const widgetOptions = getSimpleCodeEditorWidgetOptions();
		widgetOptions.contextKeyValues = { [CONTEXT_IN_AGENT_INPUT.key]: true };
		widgetOptions.contributions = [
			...(widgetOptions.contributions ?? []),
			// Ghost text: Volt predicts the rest of the message as it is typed.
			...EditorExtensionsRegistry.getSomeEditorContributions([DropIntoEditorController.ID, InlineCompletionsController.ID]),
		];
		this.editEditor = this.editEditorDisposables.add(this.instantiationService.createInstance(
			CodeEditorWidget,
			this.editMonacoHost,
			this.getAgentInputEditorOptions(true),
			widgetOptions
		));

		const modelUri = URI.from({ scheme: 'volt-agent-input', path: `edit-${this.sessionKey}-${Date.now()}` });
		this.editModel = this.modelService.createModel('', null, modelUri, true);
		this.editEditorDisposables.add(toDisposable(() => this.editModel?.dispose()));
		this.editEditor.setModel(this.editModel);
		this.editEditorDisposables.add(registerComposerContext(modelUri, () => this.composerPredictionContext()));
		this.editMentionController = this.editEditorDisposables.add(this.instantiationService.createInstance(AgentMentionController, this.editEditor));
		this.editMentionController.setHost(this.mentionHost(this.editInputBox));
		this.editLists = this.editEditorDisposables.add(new AgentComposerLists(this.editEditor));
		this.editMentionController.bindImageStrip(this.editInputBox, this.editMonacoHost);
		this.editEditorDisposables.add(this.editMentionController.onDidChangeMedia(() => this.layoutEditEditor()));
		const editWindow = getWindow(this.editMonacoHost);
		const editResize = new editWindow.ResizeObserver(() => this.layoutEditEditor());
		editResize.observe(this.editMonacoHost);
		this.editEditorDisposables.add(toDisposable(() => editResize.disconnect()));

		this.editEditorDisposables.add(this.editEditor.onDidChangeModelContent(() => this.layoutEditEditor()));
		this.editEditorDisposables.add(this.editEditor.onDidContentSizeChange(e => {
			if (e.contentHeightChanged) {
				this.layoutEditEditor();
			}
		}));
		this.editEditorDisposables.add(this.editEditor.onKeyDown(e => {
			// The @ panel already used this key (picked a row, closed itself on Escape).
			if (e.browserEvent.defaultPrevented) {
				return;
			}
			if (isUnmodifiedEnter(e)) {
				if (e.shiftKey) {
					if (this.editLists?.tryHandleEnter()) {
						e.preventDefault();
						e.stopPropagation();
					}
					return;
				}
				if (this.editMentionController?.isMenuOpen) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				this.sendUserEdit();
				return;
			}
			if (e.keyCode === KeyCode.Escape) {
				e.preventDefault();
				e.stopPropagation();
				this.cancelUserEdit();
				return;
			}
			if (e.keyCode === KeyCode.Tab && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && this.editEditor && acceptGhostText(this.editEditor)) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (e.keyCode === KeyCode.Enter && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				this.sendUserEdit();
			}
		}));
	}

	private clearEditComposer(): void {
		this.hidePlusMenu();
		this.editMentionController?.clear();
		if (this.editModel && !this.editModel.isDisposed()) {
			this.editModel.setValue('');
		}
	}

	private sendUserEdit(): void {
		if (this.editMentionController?.isMenuOpen || this.editingUserIndex === undefined) {
			return;
		}
		const media = this.editMentionController?.whenMediaReady();
		if (media) {
			void media.finally(() => this.sendUserEdit());
			return;
		}
		const displayText = this.editModel?.getValue() ?? '';
		const mentions = this.editMentionController?.displayMentions() ?? [];
		const agentText = (this.editMentionController?.serialize() || displayText).trim();
		if (!agentText) {
			return;
		}
		const display = mentions.length ? { text: displayText, mentions } : undefined;
		void this.commitUserEdit(agentText, display);
	}

	private layoutEditEditor(): void {
		if (!this.editEditor || !this.editMonacoHost || this.editingUserIndex === undefined) {
			return;
		}
		const lineHeight = 22;
		const next = getWindow(this.editMonacoHost).getComputedStyle(this.editMonacoHost);
		const padX = parseFloat(next.paddingLeft) + parseFloat(next.paddingRight);
		const padY = parseFloat(next.paddingTop) + parseFloat(next.paddingBottom);
		const width = Math.max(this.editMonacoHost.clientWidth - padX, 0);
		if (width <= 0) {
			scheduleAtNextAnimationFrame(getWindow(this.editMonacoHost), () => this.layoutEditEditor());
			return;
		}
		this.editEditor.layout({ width, height: 0 });
		const contentHeight = Math.min(Math.max(this.editEditor.getContentHeight(), lineHeight), this.editTextMaxHeight(next, padY));
		const nextHeight = `${contentHeight + padY}px`;
		if (this.editMonacoHost.style.height !== nextHeight) {
			this.editMonacoHost.style.height = nextHeight;
		}
		this.editEditor.layout({ width, height: contentHeight });
		this.applyEditAnchor();
	}

	/**
	 * The tallest the edit text may be: what the capped box has left after its padding, the image
	 * row and the toolbar. Laid out any taller, the box clips the last lines and they can't be
	 * scrolled to; at this height the editor scrolls them instead.
	 */
	private editTextMaxHeight(hostStyle: CSSStyleDeclaration, hostPadY: number): number {
		const box = this.editInputBox;
		const host = this.editMonacoHost;
		let max = USER_EDIT_MAX_HEIGHT;
		const hostMax = parseFloat(hostStyle.maxHeight);
		if (hostMax > 0) {
			max = Math.min(max, hostMax - hostPadY);
		}
		if (box && host) {
			const style = getWindow(box).getComputedStyle(box);
			const boxMax = parseFloat(style.maxHeight);
			if (boxMax > 0) {
				let rest = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) + hostPadY;
				for (const child of Array.from(box.children)) {
					if (child !== host && isHTMLElement(child)) {
						rest += child.offsetHeight;
					}
				}
				max = Math.min(max, boxMax - rest);
			}
		}
		return Math.max(max, 22);
	}

	/**
	 * The thread's content height: one read of `scrollHeight` (padding, gaps and the end spacer
	 * included). Exchanges skipped by content-visibility count at their remembered size.
	 */
	private measureThreadContentHeight(): number {
		return this.threadInner.scrollHeight;
	}

	private userTurnAt(index: number): HTMLElement | undefined {
		if (index >= 0 && index < this.headEnd) {
			this.flushDeferredHead();
		}
		let ordinal = -1 - this.headUsers;
		for (const [i, item] of this.messages.entries()) {
			if (item.kind !== 'user') {
				continue;
			}
			ordinal++;
			if (i === index) {
				return this.threadContent.querySelectorAll<HTMLElement>('.volt-agent-turn.user')[ordinal];
			}
		}
		return undefined;
	}

	private captureEditAnchor(turn: HTMLElement): void {
		this.editAnchorTop = turn.getBoundingClientRect().top;
		this.editAnchorScrollTop = this.threadScroll?.getScrollPosition().scrollTop;
	}

	private applyEditAnchor(turn?: HTMLElement | null): void {
		if (!this.threadScroll || (this.editAnchorTop === undefined && this.editAnchorScrollTop === undefined)) {
			return;
		}
		const target = turn
			?? this.threadContent.querySelector<HTMLElement>('.volt-agent-turn.user.editing')
			?? this.userTurnAt(this.editingUserIndex ?? -1);
		const viewport = this.threadScroll.getDomNode();
		this.threadScroll.setScrollDimensions({
			width: viewport.clientWidth,
			height: viewport.clientHeight,
			scrollWidth: this.threadInner.scrollWidth,
			scrollHeight: Math.max(viewport.clientHeight, this.measureThreadContentHeight()),
		});
		this.applyingEditPin = true;
		if (this.editAnchorScrollTop !== undefined) {
			this.threadScroll.setScrollPosition({ scrollTop: this.editAnchorScrollTop });
		}
		if (target?.isConnected && this.editAnchorTop !== undefined && !target.classList.contains('stuck')) {
			const delta = target.getBoundingClientRect().top - this.editAnchorTop;
			if (Math.abs(delta) > 0.5) {
				const next = Math.max(0, this.threadScroll.getScrollPosition().scrollTop + delta);
				this.threadScroll.setScrollPosition({ scrollTop: next });
				this.editAnchorScrollTop = next;
			}
		}
		this.applyingEditPin = false;
		this.threadView.syncStuckTurns();
	}

	private scheduleThreadPinRelease(turn?: HTMLElement | null): void {
		const generation = ++this.threadPinGeneration;
		scheduleAtNextAnimationFrame(getWindow(this.threadInner), () => {
			if (generation !== this.threadPinGeneration) {
				return;
			}
			this.layoutEditEditor();
			this.applyEditAnchor(turn);
			this.threadScrollFrozen = false;
			this.suppressEditDismiss = false;
			this.suppressStartEdit = false;
			if (this.editingUserIndex === undefined) {
				this.editAnchorTop = undefined;
				this.editAnchorScrollTop = undefined;
			}
		});
	}

	private focusEditEditor(): void {
		const textarea = this.editMonacoHost?.querySelector('textarea');
		if (textarea) {
			textarea.focus({ preventScroll: true });
			return;
		}
		this.editEditor?.focus();
	}

	/**
	 * Coalesces scroll syncs: blocks that changed size, redraws and scrolls all ask for one, and it
	 * runs once, after this frame's redraw (or in the next frame), with a single layout read.
	 */
	private scheduleScrollSync(scrollToEnd = false): void {
		this.scrollSyncToEnd ||= scrollToEnd;
		if (this.scrollSyncFrame || !this.threadInner) {
			return;
		}
		this.scrollSyncFrame = runAtThisOrScheduleAtNextAnimationFrame(getWindow(this.threadInner), () => {
			this.scrollSyncFrame = undefined;
			const toEnd = this.scrollSyncToEnd;
			this.scrollSyncToEnd = false;
			this.syncThreadScroll(toEnd);
		}, SCROLL_SYNC_PRIORITY);
	}

	private syncThreadScroll(scrollToEnd = false): void {
		if (!this.threadScroll || this.threadScrollFrozen) {
			return;
		}
		if (this.scrollSyncFrame) {
			// This sync does the pending one's work.
			scrollToEnd ||= this.scrollSyncToEnd;
			this.scrollSyncFrame.dispose();
			this.scrollSyncFrame = undefined;
			this.scrollSyncToEnd = false;
		}
		const viewport = this.threadScroll.getDomNode();
		const viewportHeight = viewport.clientHeight;
		const scrollHeight = Math.max(viewportHeight, this.measureThreadContentHeight());
		this.threadScroll.setScrollDimensions({
			width: viewport.clientWidth,
			height: viewportHeight,
			scrollWidth: this.threadInner.scrollWidth,
			scrollHeight,
		});
		if (this.editingUserIndex !== undefined) {
			this.applyEditAnchor();
			// A reply streaming under an open edit redraws the whole thread (nothing patches in place
			// while editing), so the same clamp below happens on every update: write it back here too,
			// or the chat jumps to the top while you type.
			this.writeBackThreadScrollTop();
			return;
		}
		if (scrollToEnd) {
			this.threadFollow.jumpToEnd();
			this.stickToBottom = true;
			this.composerChips?.setScrolledUp(false);
		} else if (this.stickToBottom) {
			// A pinned reply that grew: glide after it frame by frame rather than snap on every chunk.
			this.threadFollow.follow();
			this.composerChips?.setScrolledUp(false);
		}
		this.writeBackThreadScrollTop();
		this.threadView.scheduleSyncStuckTurns();
	}

	/**
	 * A redraw empties the thread for a moment, so the browser clamps the element's scrollTop (to 0
	 * in a short chat). The scrollable never moved, so it never writes it back; left alone, the
	 * clamp's scroll event reaches AgentThreadView's native-scroll catch-up as a scroll to the top,
	 * and the chat stops following the reply.
	 */
	private writeBackThreadScrollTop(): void {
		const scrollTop = this.threadScroll?.getScrollPosition().scrollTop;
		if (scrollTop !== undefined && Math.abs(this.threadInner.scrollTop - scrollTop) > 1) {
			this.threadInner.scrollTop = scrollTop;
		}
	}

	private scrollThreadToEnd(): void {
		this.stickToBottom = true;
		this.syncThreadScroll(true);
	}

	private renderAgentTurn(turn: HTMLElement, message: IAgentAssistantMessage): void {
		const streaming = !!message.activity?.streaming;
		// Redrawn in place (a streaming redraw): the rows are reconciled, everything around them is drawn again.
		const existing = turn.querySelector<HTMLElement>(':scope > .volt-agent-thread-body');
		if (existing) {
			for (const child of Array.from(turn.childNodes)) {
				if (child !== existing) {
					child.remove();
				}
			}
		}
		const body = existing ?? append(turn, $('.volt-agent-thread-body'));
		if (streaming && this.renderingTail && !this.listenerOverride && !message.changes?.length && message === this.messages.at(-1)) {
			// The live reply stays mounted: each later frame patches only the rows that changed (patchLiveTurn).
			// Rows an earlier pass drew in this body go once the live ones are in (live pages move across first).
			const previous = Array.from(body.childNodes);
			const live: ILiveTurn = { message, turn, transcript: this.tailListeners.add(new LiveTranscript(body)) };
			this.liveTurn = live;
			this.paintLiveTurn(live);
			if (this.tailStale) {
				this.tailStale.push(...previous);
			} else {
				for (const node of previous) {
					node.parentNode?.removeChild(node);
				}
			}
			return;
		}
		const ctx = this.blockRenderContext(message);
		// A finished turn lists its files once, in the end card (Cursor's "1 File Changed"), not per edit.
		const changedFiles = streaming ? [] : turnFileChanges(message.segments);
		if (streaming) {
			this.liveTurns.add(message);
		}
		const built = buildTranscriptRows(message.segments, message.text, streaming, streaming ? this.shownSteers(message) : message.steers, readToolDensity(this.configurationService));
		// A failed turn shows its error once, in the tray at its end.
		const rows = !streaming && message.outcome === 'failed' ? withoutFailureNotice(built, message.failure?.message) : built;
		const replies = renderTranscript(body, rows, this.transcriptHost(message, ctx), {
			reuse: this.renderingTail ? this.reuse.for(message) : undefined,
			stale: this.tailStale,
			streaming,
			status: streaming ? this.liveStatusPhrase(message) : undefined,
			workedMs: !streaming && message.startedAt && message.endedAt ? message.endedAt - message.startedAt : undefined,
			workedOpenByDefault: this.liveTurns.has(message),
			statusKey: String(message.startedAt ?? message.id ?? 'live'),
			// A running turn's to-dos live in the Tasks card on the composer; the turn keeps the folded summary after.
			todos: streaming ? undefined : todoChecklist(message.steps, false),
			elapsedSince: streaming ? message.startedAt : undefined,
		});
		if (streaming) {
			// Ticks the live elapsed time while the model is quiet between redraws.
			this.ensureClock();
		}
		this.freshText.apply(message, replies, streaming);
		// A read-only subagent chat offers no Try again or Resume: only the agent that delegated it runs its rounds.
		const tray = runEndTray(message, message === this.messages.at(-1) && !this.isReadOnlyTaskChat());
		// A reply that only compacted the chat is its divider: no footer, and its own "stopped" line.
		const compactionOnly = isCompactionOnlyReply(message);
		// A login failure already has the sign-in card (and its login button). The generic tray repeats it.
		if (tray && !(tray.kind === 'failed' && hasSignInNotice(rows)) && !(compactionOnly && tray.kind !== 'failed')) {
			this.renderRunEndTray(body, message, tray);
		}
		if (message.changes?.length) {
			const changes = append(body, $('.volt-agent-changes'));
			this.setSearchableText(append(changes, $('.volt-agent-changes-title')), localize('voltAgent.changes', "Changes"));
			for (const change of message.changes) {
				const row = append(changes, $('.volt-agent-change'));
				this.setSearchableText(row, change);
			}
		}
		if (!streaming) {
			if (!compactionOnly) {
				this.renderTurnAudit(turn, message);
				this.renderAgentFooter(turn, message);
			}
			this.renderArtifactCard(turn, message);
			if (changedFiles.length) {
				this.renderTurnFilesCard(turn, changedFiles, message);
			}
		}
	}

	/**
	 * Draws the streaming reply through its LiveTranscript: rows keep their DOM and listeners, and
	 * only the ones whose content changed since the last frame (normally the open markdown block and
	 * the live line) are drawn again. Each row's listeners live in its own store.
	 */
	private paintLiveTurn(live: ILiveTurn): void {
		const message = live.message;
		this.liveTurns.add(message);
		const rows = buildTranscriptRows(message.segments, message.text, true, this.shownSteers(message), readToolDensity(this.configurationService));
		// Text that stopped growing while the turn runs on (the model plans its next step, or waits on
		// a subagent): nothing on screen moves, so the live line shows again under the text.
		const quietFor = Date.now() - (message.activity?.lastEventAt ?? message.startedAt ?? Date.now());
		const textQuiet = quietFor >= TEXT_QUIET_MS;
		this.textQuietTimer?.dispose();
		this.textQuietTimer = textQuiet ? undefined : disposableTimeout(() => this.scheduleThreadRender(), TEXT_QUIET_MS - quietFor + 50);
		const parts = live.transcript.render(rows, store => this.transcriptHost(message, this.blockRenderContext(message, store), store), {
			streaming: true,
			status: this.liveStatusPhrase(message, textQuiet),
			textQuiet,
			workedOpenByDefault: true,
			statusKey: String(message.startedAt ?? message.id ?? 'live'),
			// A running turn's to-dos live in the Tasks card on the composer.
			todos: undefined,
			elapsedSince: message.startedAt,
		});
		// Ticks the live elapsed time while the model is quiet between redraws.
		this.ensureClock();
		this.freshText.applyParts(message, parts, true);
	}

	/**
	 * A streamed frame for the reply a LiveTranscript draws: its rows are patched in place, and the
	 * rest of the exchange (the sent card) is left alone. False when that reply is not the one on
	 * screen or no longer streams; the caller rebuilds the exchange then.
	 */
	private patchLiveTurn(): boolean {
		const live = this.liveTurn;
		const message = this.messages.at(-1);
		if (!live || live.transcript.isDisposed || live.message !== message || !live.message.activity?.streaming || live.message.changes?.length
			|| live.turn.parentElement !== this.tailExchange || !live.turn.isConnected) {
			return false;
		}
		this.paintLiveTurn(live);
		return true;
	}

	/** The live tail's phrase: the current action, or "Thinking" / "Planning next moves" in turn while the model is quiet. */
	private liveStatusPhrase(message: IAgentAssistantMessage, textQuiet = false): string {
		const activity = message.activity;
		if (activity) {
			activity.shimmerStartedAt ??= Date.now();
		}
		const anchor = activity?.shimmerStartedAt ?? Date.now();
		const now = Date.now();
		if (this.uploadingShown(message, now)) {
			this.statusRotateTimer?.dispose();
			this.statusRotateTimer = undefined;
			this.slowTurnTimer?.dispose();
			this.slowTurnTimer = undefined;
			return UPLOADING_PHRASE;
		}
		// "Writing" stays the status after the text stops; once it is quiet the model is thinking again.
		const status = textQuiet && activity?.status === localize('voltAgent.writing', "Writing") ? undefined : activity?.status;
		const lines = streamingActivityLines('', status, activity?.items ?? [], now, anchor, activity?.statusPinned === true);
		if (lines.rotate) {
			this.armStatusRotation(anchor);
		} else {
			this.statusRotateTimer?.dispose();
			this.statusRotateTimer = undefined;
		}
		// Only a quiet model, never a running tool: a long build or test keeps its own line.
		const quietFor = now - (activity?.lastEventAt ?? message.startedAt ?? now);
		const modelQuiet = lines.rotate || lines.phrase === PLANNING_PHRASE;
		if (modelQuiet && quietFor >= SLOW_TURN_MS) {
			return localize('voltAgent.takingLonger', "Taking longer than expected\u2026");
		}
		this.slowTurnTimer?.dispose();
		this.slowTurnTimer = modelQuiet && !lines.rotate
			? disposableTimeout(() => this.scheduleThreadRender(), SLOW_TURN_MS - quietFor + 50)
			: undefined;
		return lines.phrase;
	}

	/**
	 * A prompt sent with attachments shows as its turn at once, and its live line reads "Uploading"
	 * (see `agentUploadPhase.ts`) until the agent has it: Volt stores the attachments, hands the
	 * prompt to the orchestrator and encodes them for the model first.
	 */
	private beginUploadPhase(turnId: string, bytes: number): void {
		const phase: IUploadPhase = { since: Date.now(), bytes };
		this.uploadPhases.set(turnId, phase);
		if (!shouldShowUploading(phase, phase.since)) {
			// Not heavy: "Uploading" shows only if the preparation is still going after a moment.
			this.uploadTimers.set(turnId, disposableTimeout(() => {
				if (this.uploadPhases.has(turnId)) {
					this.scheduleThreadRender();
				}
			}, UPLOAD_SLOW_MS + 16));
		}
	}

	/** The orchestrator answered for the prompt: the phase ends, or goes on until the run's first event. */
	private handOverUploadPhase(turnId: string, started: boolean): void {
		const phase = this.uploadPhases.get(turnId);
		if (!phase) {
			return;
		}
		if (!started || !uploadOutlastsHandOff(phase)) {
			this.endUploadPhase(turnId);
			return;
		}
		phase.handedOverAt = Date.now();
		this.uploadTimers.set(turnId, disposableTimeout(() => {
			if (this.uploadPhases.has(turnId)) {
				this.scheduleThreadRender();
			}
		}, UPLOAD_HANDED_OVER_MAX_MS + 50));
	}

	private endUploadPhase(turnId: string): void {
		const phase = this.uploadPhases.get(turnId);
		this.uploadTimers.deleteAndDispose(turnId);
		if (this.uploadPhases.delete(turnId) && phase?.shown) {
			this.scheduleThreadRender();
		}
	}

	/** Whether `message`'s live line reads "Uploading" now. Ends the phase once its run reports anything. */
	private uploadingShown(message: IAgentAssistantMessage, now: number): boolean {
		const phase = message.id ? this.uploadPhases.get(message.id) : undefined;
		if (!message.id || !phase) {
			return false;
		}
		const runStarted = !message.activity?.streaming || message.activity.lastEventAt !== undefined || message.runId !== undefined || message.segments.length > 0;
		if (uploadPhaseEnded(phase, now, runStarted)) {
			this.uploadPhases.delete(message.id);
			this.uploadTimers.deleteAndDispose(message.id);
			return false;
		}
		if (!shouldShowUploading(phase, now)) {
			return false;
		}
		phase.shown = true;
		return true;
	}

	private transcriptHost(message: IAgentAssistantMessage, ctx: IBlockRenderContext, store: DisposableStore = this.threadListeners): ITranscriptHost {
		return {
			store,
			ctx,
			withStore: rowStore => this.transcriptHost(message, { ...ctx, store: rowStore }, rowStore),
			isExpanded: id => message.blockState[`tr:${id}`]?.expanded,
			setExpanded: (id, expanded) => {
				message.blockState[`tr:${id}`] = { expanded };
				this.rerenderExchangeOf(message);
			},
			openFile: (path, startLine, endLine) => void this.openWorkspaceFile(path, startLine, endLine),
			openStepItem: item => {
				if (item.browserTool) {
					void this.withActivityImage(item).then(shown => shown && showHostToolDetail(this.container, shown, ctx, url => this.surfaceHost.openBrowser(url, undefined, true)));
				} else if (item.image) {
					void this.withActivityImage(item).then(shown => shown && this.showSnapshotPreview(shown));
				} else if (item.path) {
					void this.openWorkspaceFile(item.path, item.startLine, item.endLine);
				}
			},
			resolveStepImage: item => this.stepImage(item),
			openStepImages: (items, index) => void this.showStepImages(items, index),
			renderStatus: (parent, key, text) => this.renderLiveStatus(parent, message, key, text),
			renderBlock: (parent, block) => renderAgentBlock(parent, block, ctx),
			// Trays add their listeners through threadListeners: point it at this host's store meanwhile.
			renderNotice: (parent, row) => this.withListeners(store, () => this.renderProviderNotice(parent, row, message)),
			setSearchableText: (el, text) => this.setSearchableText(el, text),
			// A message sent into the running turn draws its chips (a pasted image's thumbnail) as a sent prompt does.
			renderSteerText: (el, row) => row.mentions?.length || /\[(Image|Video)/.test(row.text)
				? this.withListeners(store, () => this.renderUserMessageText(el, { kind: 'user', id: row.id, text: row.text, ...(row.mentions?.length ? { mentions: row.mentions.slice() } : {}) }))
				: this.setSearchableText(el, row.text),
			bindSearchHits: (el, files) => store.add(this.exploreHitsTooltip.bind(el, () => files.map(path => ({
				label: basename(path),
				detail: tooltipDir(path),
				onClick: () => void this.openWorkspaceFile(path),
			})), { variant: 'files', placement: 'below' })),
			subagentView: (tool, live) => {
				const task = this.orchestrator.taskForToolCall(this.sessionKey, tool.callId);
				return task ? subagentView(agentRow(task), ref => this.providerOf(ref)) : fallbackSubagentView(tool, live);
			},
			// One delegate_task call that started several agents (a batch, or one brief on several models): a row each.
			subagentViews: tool => {
				const tasks = tool.callId ? this.orchestrator.tasksOf(this.sessionKey).filter(task => task.toolCallId === tool.callId) : [];
				return tasks.length > 1 ? tasks.map(task => subagentView(agentRow(task), ref => this.providerOf(ref))) : undefined;
			},
			openSubagent: view => this.openSubagent(view.key),
			stopSubagent: view => this.stopSubagentNow(view),
			resumeSubagent: view => this.resumeSubagent(view.key),
			subagentTooltip: this.tooltip,
		};
	}

	/** Runs `draw` with the thread's listeners going to `store` (a live row's own). */
	private withListeners<T>(store: DisposableStore, draw: () => T): T {
		const previous = this.listenerOverride;
		this.listenerOverride = store;
		try {
			return draw();
		} finally {
			this.listenerOverride = previous;
		}
	}

	private renderLiveStatus(parent: HTMLElement, message: IAgentAssistantMessage, key: string, text: string): void {
		const activity = message.activity;
		if (activity) {
			activity.shimmerStartedAt ??= Date.now();
		}
		const anchor = activity?.shimmerStartedAt ?? Date.now();
		const keyBase = String(message.startedAt ?? message.id ?? 'live');
		if (text === UPLOADING_PHRASE && message.id && this.uploadPhases.get(message.id)?.shown) {
			// A ring before "Uploading": a plain box that turns, in step with the page clock so a redraw does not restart it.
			const ring = append(parent, $('span.volt-tr-upload-ring'));
			ring.setAttribute('aria-hidden', 'true');
			ring.style.animationDelay = `${-(Date.now() % UPLOAD_RING_MS)}ms`;
		}
		this.renderStatusLine(parent, `${keyBase}:${key}`, text, anchor);
	}

	private renderStatusLine(parent: HTMLElement, key: string, text: string, shimmerAnchor: number, animate = true): void {
		const now = Date.now();
		const motion = animate ? this.statusMotion.get(key) : undefined;
		let from: string | undefined;
		let started = 0;
		if (animate && motion && motion.text !== text) {
			from = motion.text;
			started = now;
			this.statusMotion.set(key, { text, from, started });
		} else if (animate && motion?.from && motion.started !== undefined && motion.text === text && now - motion.started < STATUS_SWAP_MS) {
			from = motion.from;
			started = motion.started;
		} else if (animate) {
			this.statusMotion.set(key, { text });
		}
		const switching = !!from && from !== text;
		const swap = append(parent, $('.volt-agent-status-swap'));
		swap.classList.toggle('is-switching', switching);
		const paint = (value: string, role: 'out' | 'in' | 'still') => {
			const motionEl = append(swap, $(role === 'still' ? 'span.volt-agent-status-motion' : `span.volt-agent-status-motion.${role === 'out' ? 'phrase-out' : 'phrase-in'}`));
			if (switching) {
				motionEl.style.animationDelay = `${-(now - started)}ms`;
			}
			if (role === 'out') {
				motionEl.setAttribute('aria-hidden', 'true');
				// Gone once it has slid out: left in the grid, a longer old phrase kept the line as wide
				// as itself and pushed the timer away ("Thinking        · 5s") until the next redraw.
				motionEl.addEventListener('animationend', e => {
					if (e.target === motionEl) {
						motionEl.remove();
					}
				}, { once: true });
			}
			const status = append(motionEl, $('span.volt-agent-activity-progress.shimmer'));
			status.style.animationDelay = `${-((now - shimmerAnchor) % 900)}ms`;
			this.setSearchableText(status, value);
		};
		if (switching && from) {
			paint(from, 'out');
			paint(text, 'in');
		} else {
			paint(text, 'still');
		}
	}

	/**
	 * Redraws at the next phrase boundary when the model is quiet between tokens. Only the live
	 * exchange redraws, and in it only the status line changes (its row key holds the phrase).
	 */
	private armStatusRotation(anchor: number): void {
		const elapsed = (Date.now() - anchor) % STATUS_ROTATE_MS;
		const wait = Math.max(32, STATUS_ROTATE_MS - elapsed + 24);
		this.statusRotateTimer?.dispose();
		this.statusRotateTimer = disposableTimeout(() => {
			this.statusRotateTimer?.dispose();
			this.statusRotateTimer = undefined;
			if (this.isStreaming()) {
				this.scheduleThreadRender();
			}
		}, wait);
	}

	private cloudTaskMenu: AgentCloudTaskMenu | undefined;

	private renderProviderNotice(parent: HTMLElement, part: Extract<TranscriptRow, { kind: 'notice' }>, message: IAgentAssistantMessage): void {
		if (part.sandbox && !message.blockState[`tr:dismiss:${part.id}`]?.expanded) {
			this.renderSandboxTray(parent, part.sandbox, part.id, message, part.repeats);
			return;
		}
		if (part.supervision && !message.blockState[`tr:dismiss:${part.id}`]?.expanded) {
			this.renderSupervisionTray(parent, part, part.supervision, message);
			return;
		}
		if (part.cloudTask) {
			this.renderCloudResult(parent, part, part.cloudTask);
			return;
		}
		const notice = append(parent, $(`.volt-agent-provider-notice.severity-${part.severity}`));
		const title = append(notice, $('div.volt-agent-provider-notice-title'));
		this.setSearchableText(title, part.title);
		if (part.description) {
			const detail = append(notice, $('div.volt-agent-provider-notice-detail'));
			this.setSearchableText(detail, part.description);
		}
		this.renderLoginChip(parent, part);
	}

	/**
	 * What a cloud task changed, at the end of its turn: the files with their line counts, and the
	 * task's own actions while the relay still has it (Open Diff, Apply Locally). The lines come from
	 * the transcript, so the card reads the same after the task left the list.
	 */
	private renderCloudResult(parent: HTMLElement, part: Extract<TranscriptRow, { kind: 'notice' }>, taskId: string): void {
		const task = this.cloudTasks.tasks.find(candidate => candidate.id === taskId);
		const tray = append(parent, $('.volt-agent-run-tray.cloud-result'));
		const head = append(tray, $('.volt-agent-run-tray-head'));
		append(head, $('span.volt-agent-run-tray-icon')).appendChild(renderIcon(Codicon.cloud));
		this.setSearchableText(append(head, $('span.volt-agent-run-tray-title')), part.title);
		const branch = task?.result?.branch;
		if (branch) {
			this.setSearchableText(append(head, $('span.volt-agent-cloud-result-branch')), branch);
		}
		const files = (part.description ?? '').split('\n').filter(Boolean);
		if (files.length) {
			const list = append(tray, $('.volt-agent-cloud-result-files'));
			for (const line of files) {
				// allow-any-unicode-next-line
				const match = /^(.*?)\s{2}(\+\d+) (−\d+)$/.exec(line);
				const row = append(list, $('.volt-agent-cloud-result-file'));
				this.setSearchableText(append(row, $('span.volt-agent-cloud-result-path')), match ? match[1] : line);
				if (match) {
					append(row, $('span.volt-agent-cloud-result-added')).textContent = match[2];
					append(row, $('span.volt-agent-cloud-result-removed')).textContent = match[3];
				}
			}
		}
		if (!task) {
			return;
		}
		const hasResult = cloudTaskHasResult(task);
		if (!hasResult && !task.result?.patchBlob) {
			return;
		}
		const actions = append(tray, $('.volt-agent-run-tray-actions'));
		const menu = this.cloudTaskMenu ??= this.instantiationService.createInstance(AgentCloudTaskMenu);
		if (hasResult) {
			this.appendTrayButton(actions, localize('voltAgent.cloud.applyLocally', "Apply Locally"), localize('voltAgent.cloud.applyDetail', "A new worktree on {0}", task.result?.branch ?? ''), 'primary', () => void menu.run(task, 'apply'));
		}
		this.appendTrayButton(actions, localize('voltAgent.cloud.openDiff', "Open Diff"), localize('voltAgent.cloud.openDiffHint', "The patch the runner made, in an editor"), 'secondary', () => void menu.run(task, 'diff'));
	}

	/** White pill under a sign-in card. Click opens a terminal and runs that CLI's login. */
	private renderLoginChip(parent: HTMLElement, part: Extract<TranscriptRow, { kind: 'notice' }>): void {
		const login = cliLoginForNotice(part.title, part.description, this.activeProviderId());
		if (!login) {
			return;
		}
		const button = append(parent, $('button.volt-agent-login-chip')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(createBrandIcon(login.providerId, 16));
		const label = localize('voltAgent.cliLogin', "{0} login", login.label);
		this.setSearchableText(button, label);
		setAgentTooltip(button, localize('voltAgent.cliLogin.hint', "Open a terminal and run {0}", login.command));
		this.threadListeners.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.surfaceHost?.runLogin(login.command);
		}));
	}

	private activeProviderId(): string | undefined {
		return this.runtime.listCatalog().find(item => item.ref === this.currentModel)?.providerId;
	}

	/**
	 * A run supervisor's finding as a tray: what it saw, in the runtime's words, and what the user
	 * can do about it while it still matters (Continue differently, Resume, Continue, Stop).
	 */
	private renderSupervisionTray(parent: HTMLElement, part: Extract<TranscriptRow, { kind: 'notice' }>, kind: SupervisionKind, message: IAgentAssistantMessage): void {
		const isLast = message === this.messages.at(-1);
		const running = isLast && !!message.activity?.streaming;
		const tray = append(parent, $(`.volt-agent-run-tray.supervision.kind-${kind}`));
		tray.setAttribute('role', 'status');
		const head = append(tray, $('.volt-agent-run-tray-head'));
		const icon = append(head, $('span.volt-agent-run-tray-icon'));
		icon.appendChild(renderIcon(kind === 'loop' ? Codicon.sync : kind === 'stall' ? Codicon.watch : Codicon.debugPause));
		const heading = supervisionTitle(kind);
		this.setSearchableText(append(head, $('span.volt-agent-run-tray-title')), heading);
		this.appendTrayIconButton(head, Codicon.close, localize('voltAgent.tray.dismiss', "Dismiss"), () => {
			message.blockState[`tr:dismiss:${part.id}`] = { expanded: true };
			this.rerenderExchangeOf(message);
		});
		const detail = append(tray, $('.volt-agent-run-tray-detail'));
		// The runtime's own words; its title is dropped when it only repeats the heading ("Agent looping detected").
		this.setSearchableText(detail, [part.title.trim() === heading ? undefined : part.title, part.description].filter(Boolean).join('\n'));
		const actions = supervisionActions(kind, { running, isLast, failed: message.outcome === 'failed' });
		if (!actions.length) {
			return;
		}
		const row = append(tray, $('.volt-agent-run-tray-actions'));
		for (const action of actions) {
			const spec = SUPERVISION_ACTION_LABELS[action];
			this.appendTrayButton(row, spec.label(), spec.tooltip(), action === 'stop' ? 'secondary' : 'primary', () => this.runSupervisionAction(action, message));
		}
	}

	/** A refused write, read, host or launch, with the ways to let this chat through and retry the step. */
	private renderSandboxTray(parent: HTMLElement, denial: ISandboxDenial, partId: string, message: IAgentAssistantMessage, repeats = 1): void {
		const tray = append(parent, $('.volt-agent-run-tray.sandbox'));
		tray.setAttribute('role', 'status');
		const head = append(tray, $('.volt-agent-run-tray-head'));
		const icon = append(head, $('span.volt-agent-run-tray-icon'));
		icon.appendChild(createVoltGuardIcon());
		this.setSearchableText(append(head, $('span.volt-agent-run-tray-title')), localize('voltAgent.sandbox.title', "Volt Guard"));
		this.appendTrayIconButton(head, Codicon.close, localize('voltAgent.tray.dismiss', "Dismiss"), () => {
			message.blockState[`tr:dismiss:${partId}`] = { expanded: true };
			this.rerenderExchangeOf(message);
		});
		// What was blocked: the words plain, the host, path or program in the code font.
		const what = append(tray, $('.volt-agent-run-tray-detail.volt-sandbox-denial-title'));
		const TARGET = '\u0000';
		const [before, after] = this.sandboxDetail(denial, TARGET).split(TARGET);
		if (before) {
			this.setSearchableText(what, before);
		}
		if (after !== undefined) {
			// A macOS service goes by its name, in the title's own font.
			const service = denial.kind === 'launch' ? describeSystemService(denial.target) : undefined;
			const target = append(what, $(service ? 'span.volt-sandbox-denial-target.named' : 'span.volt-sandbox-denial-target'));
			target.title = denial.target;
			this.setSearchableText(target, service?.title ?? denial.target);
			if (after) {
				this.setSearchableText(what, after);
			}
		}
		// The same refusal again (an agent retrying) is one card that counts, never a stack of cards.
		if (repeats > 1) {
			this.setSearchableText(append(what, $('span.volt-sandbox-denial-repeats')), localize('voltAgent.sandbox.repeats', "{0} times", repeats));
		}
		// The card always asks, mid-run included: Allow is for the run that is going, so it matters most then.
		const settings = this.runtime.getSandboxSettings(this.sessionKey);
		const folder = denial.target.slice(0, denial.target.lastIndexOf('/')) || '/';
		// The denial card (P4): Skip / Allow for This Chat / Allow Once by the broker's record, budget-aware; Off only typed.
		renderSandboxDenialCard(tray, {
			denial,
			chatId: this.sessionKey,
			trust: this.instantiationService.invokeFunction(accessor => accessor.get(IVoltTrustService)),
			processId: () => this.runtime.sandboxProcessId?.(this.sessionKey),
			dismiss: () => {
				message.blockState[`tr:dismiss:${partId}`] = { expanded: true };
				this.rerenderExchangeOf(message);
			},
			retry: () => this.continueTurn(
				localize('voltAgent.sandbox.retry.prompt', "The sandbox blocked your last step. Its settings have changed; retry that step now."),
				localize('voltAgent.sandbox.retry.display', "Retry")),
			// Without the broker's record (the legacy proxy) the host joins the chat's allowed hosts, as
			// before. A denial read from a command's output gets no grant button (B-34).
			...(denial.kind === 'network' && !denial.denialId && denial.source === 'proxy' ? { allowHostSetting: () => this.retrySandboxed(withAllowedDomain(settings, denial.target)) } : {}),
			// The agent picks the path, so the folder is checked before it is granted (home, system, credentials, .git).
			...(denial.kind === 'write' && denial.source !== 'output' ? { allowFolder: () => void this.allowSandboxFolder(tray, settings, folder) } : {}),
			runOutside: () => this.retrySandboxed({ ...settings, level: 'off' }),
			openAccess: () => void this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'access'),
		}, this.threadListeners);
	}

	/** The card's title for a denial; `target` stands where the host, path or program goes. */
	private sandboxDetail(denial: ISandboxDenial, target: string): string {
		switch (denial.kind) {
			case 'network': return localize('voltAgent.sandbox.network', "Blocked {0}", target);
			case 'read': return localize('voltAgent.sandbox.read', "Blocked read of {0}", target);
			case 'launch': {
				const service = describeSystemService(denial.target);
				return service
					? localize('voltAgent.sandbox.service', "Blocked {0}: the agent tried to {1}", target, service.action)
					: localize('voltAgent.sandbox.launch', "Blocked opening {0}", target);
			}
			default: return localize('voltAgent.sandbox.write', "Blocked write to {0}", target);
		}
	}

	/** "Allow folder": granted and retried, or refused with the reason shown in the tray. */
	private async allowSandboxFolder(tray: HTMLElement, settings: IVoltSandboxSettings, folder: string): Promise<void> {
		const { home, userDataDir } = await this.instantiationService.invokeFunction(async accessor => ({
			home: (await accessor.get(IPathService).userHome({ preferLocal: true })).fsPath,
			userDataDir: dirname(accessor.get(IWorkbenchEnvironmentService).userRoamingDataHome.fsPath),
		}));
		const session = this.runtime.getOrCreateSession(this.sessionKey);
		const workspaceRoots = sandboxWorkspaceRoots(this.runtime.workingFolder(this.sessionKey), this.sessionContext.rootFor(this.sessionKey)?.fsPath, !!session.worktreePath);
		const refusal = folderGrantError(folder, { home, workspaceRoots, userDataDir });
		if (!refusal) {
			this.retrySandboxed(withWritableRoot(settings, folder));
			return;
		}
		if (!tray.isConnected) {
			return;
		}
		tray.querySelector('.volt-agent-run-tray-refusal')?.remove();
		const note = append(tray, $('.volt-agent-run-tray-detail.volt-agent-run-tray-refusal'));
		note.setAttribute('role', 'alert');
		this.setSearchableText(note, localize('voltAgent.sandbox.allowFolder.refused', "Not allowed: {0}", refusal));
	}

	private retrySandboxed(settings: IVoltSandboxSettings): void {
		void this.runtime.setSandboxSettings(this.sessionKey, settings).then(() => this.continueTurn(
			localize('voltAgent.sandbox.retry.prompt', "The sandbox blocked your last step. Its settings have changed; retry that step now."),
			localize('voltAgent.sandbox.retry.display', "Retry")));
	}

	private runSupervisionAction(action: SupervisionAction, message: IAgentAssistantMessage): void {
		switch (action) {
			case 'stop':
				this.stopAgent();
				return;
			case 'continueDifferently':
				this.continueTurn(
					localize('voltAgent.continueDifferently.prompt', "You are repeating the same steps without making progress. Stop repeating them. Say in one sentence why the last attempts did not work, then take a different approach. If something outside your control blocks you, say what it is and stop."),
					localize('voltAgent.continueDifferently.display', "Continue with a different approach"));
				return;
			case 'resume':
				this.continueTurn(this.resumePrompt(message), localize('voltAgent.resume.display', "Resume"));
				return;
			case 'continue':
				this.continueTurn(localize('voltAgent.continue.prompt', "Continue from where you paused."), localize('voltAgent.continue.display', "Continue"));
				return;
		}
	}

	/**
	 * The end of a turn that did not finish. Failed: Cursor's error tray (title, the exact error,
	 * "Request ID: ...", Copy Request ID) plus Try again and Resume on the newest turn. Stopped or
	 * interrupted: a quiet marker with the same two actions.
	 */
	private renderRunEndTray(parent: HTMLElement, message: IAgentAssistantMessage, tray: IRunEndTray): void {
		const retrySubagent = this.subagentRetry(message);
		if (tray.kind !== 'failed') {
			const marker = append(parent, $(`.volt-agent-run-marker.${tray.kind}`));
			const icon = append(marker, $('span.volt-agent-run-marker-icon'));
			icon.appendChild(renderIcon(tray.kind === 'stopped' ? Codicon.stopCircle : Codicon.debugDisconnect));
			this.setSearchableText(append(marker, $('span.volt-agent-run-marker-label')), tray.title);
			if (tray.canResume) {
				this.appendTrayButton(marker, localize('voltAgent.resume', "Resume"), localize('voltAgent.resume.hint', "Continue from what this turn already did"), 'text', () => this.continueTurn(this.resumePrompt(message), localize('voltAgent.resume.display', "Resume")));
			}
			if (tray.canRetry) {
				this.appendTrayButton(marker, localize('voltAgent.tryAgain', "Try again"), localize('voltAgent.tryAgain.hint', "Send this prompt again"), 'text', () => this.retryLastTurn());
			}
			if (retrySubagent) {
				this.appendTrayButton(marker, retrySubagent.label, retrySubagent.tooltip, 'text', retrySubagent.run);
			}
			return;
		}
		// The chat's error part: a severity icon and the title, the exact error (or what it means when
		// it only repeats the title), the run id, then what the user can do.
		const severity = failureSeverity(tray.detail);
		const card = append(parent, $(`.volt-agent-run-tray.failed.severity-${severity}`));
		card.setAttribute('role', 'alert');
		const head = append(card, $('.volt-agent-run-tray-head'));
		append(head, $('span.volt-agent-run-tray-icon')).appendChild(severity === 'warning' ? createWarningIcon() : renderIcon(Codicon.error));
		this.setSearchableText(append(head, $('span.volt-agent-run-tray-title')), tray.title);
		if (tray.requestId) {
			const requestId = tray.requestId;
			const copy = this.appendTrayIconButton(head, Codicon.copy, localize('voltAgent.copyRequestId', "Copy Request ID"), () => {
				void this.clipboardService.writeText(requestId).then(() => {
					copy.replaceChildren(renderIcon(Codicon.check));
					copy.classList.add('done');
					this.threadListeners.add(disposableTimeout(() => {
						if (copy.isConnected) {
							copy.replaceChildren(renderIcon(Codicon.copy));
							copy.classList.remove('done');
						}
					}, 1500));
				});
			});
		}
		const body = failureBody(tray.title, tray.detail);
		if (body) {
			this.setSearchableText(append(card, $('.volt-agent-run-tray-detail')), body);
		}
		if (tray.requestId) {
			const id = append(card, $('.volt-agent-run-tray-request'));
			append(id, $('span.label')).textContent = localize('voltAgent.requestIdLabel', "Request ID");
			this.setSearchableText(append(id, $('span.value')), tray.requestId);
		}
		const row = append(card, $('.volt-agent-run-tray-actions'));
		if (tray.canRetry) {
			this.appendTrayButton(row, localize('voltAgent.tryAgain', "Try again"), localize('voltAgent.tryAgain.hint', "Send this prompt again"), tray.canResume || tray.canContinueDifferently ? 'secondary' : 'primary', () => this.retryLastTurn());
		}
		if (tray.canContinueDifferently) {
			const spec = SUPERVISION_ACTION_LABELS.continueDifferently;
			this.appendTrayButton(row, spec.label(), spec.tooltip(), 'primary', () => this.runSupervisionAction('continueDifferently', message));
		}
		if (tray.canResume && tray.cause === 'budget') {
			const spec = SUPERVISION_ACTION_LABELS.continue;
			this.appendTrayButton(row, spec.label(), spec.tooltip(), 'primary', () => this.runSupervisionAction('continue', message));
		} else if (tray.canResume) {
			this.appendTrayButton(row, localize('voltAgent.resume', "Resume"), localize('voltAgent.resume.hint', "Continue from what this turn already did"), 'primary', () => this.continueTurn(this.resumePrompt(message), localize('voltAgent.resume.display', "Resume")));
		}
		if (retrySubagent) {
			this.appendTrayButton(row, retrySubagent.label, retrySubagent.tooltip, 'primary', retrySubagent.run);
		}
		this.appendSandboxRefusedActions(row, message);
		if (!row.childElementCount) {
			row.remove();
		}
	}

	/**
	 * The agent was refused its sandbox (none on this machine, or one it cannot enforce): Volt never
	 * runs it unconfined on its own. The user can turn the sandbox off for this chat, then try again.
	 */
	private appendSandboxRefusedActions(row: HTMLElement, message: IAgentAssistantMessage): void {
		const failure = message.failure?.message ?? '';
		if (!isSandboxRefusedMessage(failure) || message !== this.messages.at(-1) || this.isStreaming()) {
			return;
		}
		const settings = this.runtime.getSandboxSettings(this.sessionKey);
		if (settings.level !== 'off') {
			this.appendTrayButton(row, localize('voltAgent.sandbox.turnOff', "Turn off sandbox for this chat"), localize('voltAgent.sandbox.turnOff.hint', "The agent then runs without OS confinement: {0}", sandboxRefusedReason(failure)), 'primary', () => {
				void this.runtime.setSandboxSettings(this.sessionKey, { ...settings, level: 'off' }).then(() => this.rerenderExchangeOf(message));
			});
			return;
		}
		this.appendTrayButton(row, localize('voltAgent.tryAgain', "Try again"), localize('voltAgent.sandbox.tryAgain.hint', "Send this prompt again; the sandbox is off for this chat now"), 'primary', () => this.retryLastTurn());
	}

	/**
	 * Retry at the end of a read-only subagent chat whose task ended before finishing. A Volt
	 * subagent resumes in this chat; a harness's own (Claude's Task) cannot run again, so its brief
	 * goes to a new Volt subagent of the same parent, whose chat opens.
	 */
	private subagentRetry(message: IAgentAssistantMessage): { readonly label: string; readonly tooltip: string; readonly run: () => void } | undefined {
		if (!this.isReadOnlyTaskChat() || message !== this.messages.at(-1)) {
			return undefined;
		}
		const task = this.ownTask();
		if (!task || !isRetryableSubagentState(task.state)) {
			return undefined;
		}
		const label = localize('voltAgent.subagent.retry', "Retry");
		if (task.source === 'volt') {
			return { label, tooltip: localize('voltAgent.subagent.retryVoltHint', "Run it again: it continues where it stopped and reports to its parent"), run: () => this.resumeSubagent(task.id) };
		}
		if (!task.brief.trim()) {
			return undefined;
		}
		return {
			label,
			tooltip: localize('voltAgent.subagent.retryHarnessHint', "Run this task again as a new subagent; its report goes to the parent"),
			run: () => void retryHarnessSubagent(this.orchestrator, task.id).catch(() => undefined).then(retryId => {
				if (!retryId) {
					this.notificationService.warn(localize('voltAgent.subagent.retryFailed', "That subagent could not be run again."));
					return;
				}
				void this.instantiationService.invokeFunction(accessor => accessor.get(IAgentSubagentChatService)).open(task.parentId, retryId);
			}),
		};
	}

	/** A tray's button: Volt's own (primary, secondary, or ghost for a quiet text action). */
	private appendTrayButton(parent: HTMLElement, label: string, tooltip: string, variant: 'primary' | 'secondary' | 'text', run: () => void): HTMLButtonElement {
		const button = append(parent, $(`button.volt-agent-run-tray-btn.${variant}`)) as HTMLButtonElement;
		button.classList.add(...voltButtonClasses(variant === 'text' ? 'ghost' : variant));
		button.type = 'button';
		button.textContent = label;
		setAgentTooltip(button, tooltip);
		this.threadListeners.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			run();
		}));
		return button;
	}

	/** An icon action in a tray's header (Copy Request ID, Dismiss), as VS Code's toolbars draw them. */
	private appendTrayIconButton(head: HTMLElement, icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement {
		const button = append(head, $('button.volt-agent-run-tray-icon-btn')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		button.appendChild(renderIcon(icon));
		this.threadListeners.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			run();
		}));
		return button;
	}

	private resumePrompt(message: IAgentAssistantMessage): string {
		const failure = message.outcome === 'failed' ? message.failure?.message.trim() : undefined;
		return failure
			? localize('voltAgent.resume.promptFailed', "Continue where you left off. The previous turn ended with this error: {0}. Do not redo work that is already done.", failure)
			: localize('voltAgent.resume.prompt', "Continue where you left off. The previous turn stopped before it finished. Do not redo work that is already done.");
	}

	/**
	 * Sends a follow-up the user chose from a tray. While the agent runs it steers it (native) or
	 * stops it and goes first (ACP); otherwise it is the next turn.
	 */
	private continueTurn(agentText: string, displayText: string): void {
		const item: IQueuedAgentPrompt = { id: this.nextQueueId(), text: agentText, display: { text: displayText }, mode: this.currentMode };
		if (this.editingUserIndex !== undefined) {
			this.cancelUserEdit(false);
		}
		this.deliverNow(item);
	}

	/**
	 * Retry on the worktree setup card: the turn the setup held up runs again (its send retries the
	 * setup from the step that failed). Without such a turn, only the setup runs again.
	 */
	private retryWorktreeSetup(chatId: string): void {
		const last = this.messages.at(-1);
		if (chatId === this.sessionKey && !this.isStreaming() && last?.kind === 'agent' && (last.outcome === 'failed' || last.outcome === 'stopped')) {
			this.retryLastTurn();
			return;
		}
		void this.worktreeSetup.retry(chatId).catch(() => undefined);
	}

	/** Cursor's "Try again": the newest prompt runs again in place of the turn that failed or stopped. */
	/** A Draft Commits turn the user stopped leaves no trace: its prompt and its stopped reply go too. */
	private removeStoppedDraft(): void {
		// Only a loaded commit review has drafts (Draft Commits loads it).
		const commitReview = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltFeatureModuleService).getActive<IVoltFeatureModule & ICommitReviewModule>(COMMIT_REVIEW_FEATURE_ID));
		if (!commitReview?.plans.takeStoppedDraft(this.sessionKey)) {
			return;
		}
		const index = findLastIdx(this.messages, message => message.kind === 'user');
		const user = this.messages[index];
		if (user?.kind !== 'user' || !user.mentions?.some(mention => mention.kind === 'action')) {
			return;
		}
		this.messages.splice(index);
		if (this.input instanceof AgentEditorInput) {
			this.input.recordTruncate(user);
		}
		this.runtime.truncateSession(this.sessionKey, this.messages.filter(message => message.kind === 'user').length);
	}

	private retryLastTurn(): void {
		if (this.isStreaming()) {
			return;
		}
		const index = findLastIdx(this.messages, message => message.kind === 'user');
		const user = this.messages[index];
		if (user?.kind !== 'user') {
			return;
		}
		if (this.editingUserIndex !== undefined) {
			this.cancelUserEdit(false);
		}
		const value = (user.agentText ?? user.text).trim();
		if (!value) {
			return;
		}
		const display = user.mentions?.length || user.agentText ? { text: user.text, mentions: user.mentions } : undefined;
		this.messages.splice(index);
		if (this.input instanceof AgentEditorInput) {
			this.input.recordTruncate(user);
		}
		this.runtime.truncateSession(this.sessionKey, this.messages.filter(message => message.kind === 'user').length);
		this.dispatchPrompt(value, display, user.mode ?? this.currentMode);
	}

	/** The item with its snapshot readable by an `<img>` (stored ones are read from disk now). Undefined once the pane is gone. */
	private async withActivityImage(item: IAgentActivityItem): Promise<IAgentActivityItem | undefined> {
		const image = await resolveActivityImage(item.image, this.history).catch(() => undefined);
		if (this._store.isDisposed) {
			return undefined;
		}
		return image === item.image ? item : { ...item, image };
	}

	/** Stored pictures read for the transcript's media thumbnails, by reference: a redraw does not read the file again. */
	private readonly stepImages = new Map<string, Promise<string | undefined>>();

	private stepImage(item: IAgentActivityItem): Promise<string | undefined> {
		const ref = item.image;
		if (!ref || ref.startsWith('data:')) {
			return Promise.resolve(ref);
		}
		let read = this.stepImages.get(ref);
		if (!read) {
			read = resolveActivityImage(ref, this.history).catch(() => undefined);
			this.stepImages.set(ref, read);
			// A handful of sheets stay decoded, not every one a long chat made.
			if (this.stepImages.size > 24) {
				this.stepImages.delete(this.stepImages.keys().next().value!);
			}
		}
		return read;
	}

	/** The pictures of one media row (contact sheets, frames) in the image viewer, opened at `index`. */
	private async showStepImages(items: readonly IAgentActivityItem[], index: number): Promise<void> {
		const read = await Promise.all(items.map(item => readActivityImage(item.image, this.history).catch(() => undefined)));
		if (this._store.isDisposed) {
			return;
		}
		const images = items.flatMap((item, i) => {
			const image = read[i];
			if (!image) {
				return [];
			}
			const title = [item.label, item.detail ? basename(item.detail) : undefined].filter(Boolean).join(' ');
			return [{ at: i, name: `${(item.detail ? basename(item.detail) : item.browserTool) || 'picture'}.${image.mime === 'image/png' ? 'png' : 'jpg'}`, title, bytes: image.bytes, mime: image.mime }];
		});
		const at = images.findIndex(image => image.at === index);
		if (at < 0) {
			return;
		}
		showAgentImageViewer(options => this.instantiationService.createInstance(AgentImageViewer, options), { anchor: this.container, index: at, images });
	}

	private showSnapshotPreview(item: IAgentActivityItem): void {
		if (!item.image) {
			return;
		}
		const label = item.label || localize('voltAgent.tookSnapshot', "Took snapshot");
		const img = $('img.volt-agent-snapshot-image') as HTMLImageElement;
		img.src = item.image;
		img.alt = label;
		this.showPreviewOverlay(label, img);
	}

	/** Cursor's "Expand diagram", on a canvas that zooms and pans; it opens fitted to the dialog. */
	private showDiagramPreview(svg: SVGSVGElement, source: string): void {
		const store = new DisposableStore();
		const viewer = createDiagramViewer(svg, store);
		this.showPreviewOverlay(diagramKind(source).label, viewer, true);
		this.snapshotStore.add(store);
		viewer.focus();
	}

	private showPreviewOverlay(label: string, content: HTMLElement, wide = false): void {
		this.dismissSnapshotPreview();
		const win = getWindow(this.container);
		// Inside the workbench, not on <body>: the theme variables and UI font are set on
		// .monaco-workbench, and a diagram cloned out of the chat draws with them.
		const host = this.container.closest<HTMLElement>('.monaco-workbench') ?? win.document.body;
		const overlay = append(host, $('.volt-agent-snapshot-overlay'));
		overlay.tabIndex = -1;
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		const dialog = append(overlay, $('.volt-agent-snapshot-dialog'));
		dialog.classList.toggle('wide', wide);
		const head = append(dialog, $('.volt-agent-snapshot-head'));
		const title = append(head, $('span.volt-agent-snapshot-title'));
		title.textContent = label;
		const close = append(head, $('button.volt-agent-snapshot-close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltAgent.closeSnapshot', "Close"));
		close.appendChild(renderIcon(Codicon.close));
		dialog.appendChild(content);
		const dismiss = () => this.dismissSnapshotPreview();
		this.snapshotStore.add(addDisposableListener(close, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			dismiss();
		}));
		this.snapshotStore.add(addDisposableListener(overlay, 'click', e => {
			if (e.target === overlay) {
				dismiss();
			}
		}));
		this.snapshotStore.add(addDisposableListener(overlay, 'keydown', e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				dismiss();
			}
		}));
		this.snapshotOverlay = overlay;
		overlay.focus();
	}

	private dismissSnapshotPreview(): void {
		this.snapshotStore.clear();
		this.snapshotOverlay?.remove();
		this.snapshotOverlay = undefined;
	}

	private fillWorkedLine(line: HTMLElement, ms: number): void {
		let duration = line.querySelector<HTMLElement>('.volt-agent-worked-duration');
		if (!duration) {
			duration = append(line, $('span.volt-agent-worked-duration.volt-agent-searchable'));
		}
		const text = formatWorkedDuration(ms);
		if (duration.textContent !== text) {
			duration.textContent = text;
		}
		line.querySelector('.volt-agent-token-chip')?.remove();
	}

	/**
	 * Measures a drawn prompt's line clamp in the next frame, together with every other prompt queued
	 * for it: all are unclamped, then all measured, then all updated. Done one prompt at a time, each
	 * measurement follows a class change, so the browser lays the whole transcript out once per
	 * prompt of the chat being opened.
	 */
	private queuePromptClamp(targetWindow: Window, sync: IPromptClampSync): void {
		const queued = this.pendingPromptClamps;
		queued.add(sync);
		// A prompt drawn again before the frame leaves the queue with its other listeners.
		this.threadListeners.add(toDisposable(() => queued.delete(sync)));
		if (this.promptClampFrameQueued) {
			return;
		}
		this.promptClampFrameQueued = true;
		this.promptClampFrame.value = scheduleAtNextAnimationFrame(targetWindow, () => {
			this.promptClampFrameQueued = false;
			const prompts = [...this.pendingPromptClamps];
			this.pendingPromptClamps = new Set();
			for (const prompt of prompts) {
				prompt.unclamp();
			}
			for (const prompt of prompts) {
				prompt.measure();
			}
			for (const prompt of prompts) {
				prompt.apply();
			}
		});
	}

	/**
	 * The documents, images and media the turn produced, with their versions. A turn is looked at
	 * once it has ended, so its card may come a moment after the reply: its place is kept.
	 */
	private renderArtifactCard(parent: HTMLElement, message: IAgentAssistantMessage): void {
		const turnId = this.userTurnIdBefore(message);
		if (!turnId) {
			return;
		}
		if (!this.artifactService) {
			this.artifactService = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentArtifactService));
			this._register(this.artifactService.onDidChange(() => {
				for (const draw of [...this.waitingArtifactCards]) {
					draw();
				}
			}));
		}
		const service = this.artifactService;
		const sessionId = this.sessionKey;
		const host = append(parent, $('.volt-artifact-card'));
		host.hidden = true;
		const listeners = this.threadListeners;
		const draw = () => {
			if (service.ofTurn(sessionId, turnId).length) {
				this.waitingArtifactCards.delete(draw);
				listeners.add(this.instantiationService.createInstance(AgentArtifactCard, host, sessionId, turnId, this.turnFileLabels, this.unfoldedArtifacts));
			}
		};
		this.waitingArtifactCards.add(draw);
		listeners.add(toDisposable(() => this.waitingArtifactCards.delete(draw)));
		draw();
	}

	private renderTurnFilesCard(parent: HTMLElement, files: readonly ITurnFileChange[], message: IAgentAssistantMessage): void {
		// show-file-icons: the file icon theme only draws inside it.
		const card = append(parent, $('.volt-agent-turn-files.show-file-icons'));
		const header = append(card, $('.volt-agent-turn-files-header'));
		// A chevron leads the header: it folds the card to that line and opens it again, as a VS Code section header.
		const foldKey = this.userTurnIdBefore(message) ?? files.map(file => file.path).join('\n');
		const fold = append(header, $('button.volt-agent-turn-files-fold')) as HTMLButtonElement;
		fold.type = 'button';
		const paintFold = () => {
			const folded = this.foldedTurnFiles.has(foldKey);
			card.classList.toggle('folded', folded);
			fold.replaceChildren(renderIcon(folded ? Codicon.chevronRight : Codicon.chevronDown));
			fold.setAttribute('aria-expanded', String(!folded));
			const label = folded ? localize('voltAgent.turnFiles.expand', "Show Files") : localize('voltAgent.turnFiles.collapse', "Hide Files");
			fold.setAttribute('aria-label', label);
			setAgentTooltip(fold, label);
		};
		paintFold();
		// The whole header folds the card, chevron and title alike; the view toggle and Review keep their own clicks.
		this.threadListeners.add(addDisposableListener(header, 'click', e => {
			const target = e.target as HTMLElement | null;
			if (target?.closest('.volt-agent-turn-files-view, .volt-agent-turn-files-review')) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			if (!this.foldedTurnFiles.delete(foldKey)) {
				this.foldedTurnFiles.add(foldKey);
			}
			paintFold();
		}));
		append(header, $('span.volt-agent-turn-files-title')).textContent = files.length === 1
			? localize('voltAgent.oneFileChanged', "1 File Changed")
			: localize('voltAgent.filesChanged', "{0} Files Changed", files.length);
		const viewToggle = append(header, $('button.volt-agent-turn-files-view')) as HTMLButtonElement;
		viewToggle.type = 'button';
		const review = append(header, $('button.volt-agent-turn-files-review.icon-only')) as HTMLButtonElement;
		review.type = 'button';
		// An icon beside the view toggle: the turn's changes, opened in the right panel.
		const reviewLabel = localize('voltAgent.reviewChanges', "Review Changes");
		review.setAttribute('aria-label', reviewLabel);
		setAgentTooltip(review, reviewLabel);
		review.appendChild(createTurnFilesReviewIcon(review.ownerDocument));
		this.threadListeners.add(addDisposableListener(review, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.surfaceHost.openChanges('lastTurn');
		}));
		const turnId = this.userTurnIdBefore(message);
		const rows = this.threadListeners.add(this.instantiationService.createInstance(
			AgentTurnFilesTree,
			append(card, $('.volt-agent-turn-files-rows')),
			this.turnFileLabels,
			(path: string) => void this.openTurnFileDiff(path, turnId),
			(target: ITurnFilesMenuTarget, at: { readonly x: number; readonly y: number }) => this.showTurnFileMenu(target, at, card, turnId),
			(path: string) => void this.playPage(path),
		));
		const render = () => {
			const tree = this.storageService.getBoolean(TURN_FILES_TREE_KEY, StorageScope.APPLICATION, false);
			const label = tree
				? localize('voltAgent.turnFiles.viewList', "View as List")
				: localize('voltAgent.turnFiles.viewTree', "View as Tree");
			viewToggle.replaceChildren(renderIcon(tree ? Codicon.listFlat : Codicon.listTree));
			viewToggle.setAttribute('aria-label', label);
			viewToggle.setAttribute('aria-pressed', String(tree));
			setAgentTooltip(viewToggle, label);
			rows.setFiles(shown, tree);
		};
		// The tool calls' counts are a guess (a replace-all edit reports one occurrence); the turn's
		// snapshots have the real ones. Read once the card is on screen: an old chat has many cards.
		let shown = files;
		if (turnId) {
			const sessionId = this.sessionKey;
			const scope = agentTurnScope(turnId);
			let uris: Promise<(URI | undefined)[]> | undefined;
			const refine = async () => {
				uris ??= Promise.all(files.map(file => this.resolveWorkspaceFile(file.path)));
				const resolved = await uris;
				const next = files.map((file, index) => {
					const uri = resolved[index];
					const stats = uri && this.sessionChanges.getFileStats(sessionId, scope, uri);
					return stats && (stats.additions || stats.deletions) ? { ...file, additions: stats.additions, deletions: stats.deletions } : file;
				});
				if (next.some((file, index) => file.additions !== shown[index].additions || file.deletions !== shown[index].deletions)) {
					shown = next;
					render();
				}
			};
			const win = getWindow(card);
			const observer = new win.IntersectionObserver(entries => {
				if (entries.some(entry => entry.isIntersecting)) {
					observer.disconnect();
					void refine();
					this.threadListeners.add(this.sessionChanges.onDidChange(changed => {
						if (changed === sessionId) {
							void refine();
						}
					}));
				}
			});
			observer.observe(card);
			this.threadListeners.add(toDisposable(() => observer.disconnect()));
		}
		// Every card follows the same choice, so a toggle redraws the others too.
		this.turnFilesCards.add(render);
		this.turnFilesTrees.add(rows);
		this.threadListeners.add(toDisposable(() => {
			this.turnFilesCards.delete(render);
			this.turnFilesTrees.delete(rows);
		}));
		this.threadListeners.add(addDisposableListener(viewToggle, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			const tree = !this.storageService.getBoolean(TURN_FILES_TREE_KEY, StorageScope.APPLICATION, false);
			this.storageService.store(TURN_FILES_TREE_KEY, tree, StorageScope.APPLICATION, StorageTarget.USER);
			for (const redraw of this.turnFilesCards) {
				redraw();
			}
		}));
		render();
	}

	/** Saves a reply as a user-scope note; every later chat, in any provider, gets it in its memory index. */
	private async rememberMessage(message: IAgentAssistantMessage): Promise<void> {
		const text = agentMessagePlainText(message).trim();
		if (!text) {
			return;
		}
		const description = memoryDescriptionFromReply(text);
		const name = await this.quickInputService.input({
			prompt: localize('voltAgent.rememberPrompt', "Remember this reply in Volt memory"),
			placeHolder: localize('voltAgent.rememberPlaceholder', "Name the note, e.g. Prefers small diffs"),
			value: description.slice(0, 60),
			validateInput: async value => value.trim() ? undefined : localize('voltAgent.rememberNameRequired', "Write a short name."),
		});
		if (name === undefined) {
			return;
		}
		try {
			const saved = await this.memory.write({ name: name.trim(), description, body: text.slice(0, MEMORY_BODY_LIMIT) });
			this.notificationService.info(localize('voltAgent.rememberSaved', "Saved \"{0}\" to memory. New chats will recall it.", saved.name));
		} catch (err) {
			this.notificationService.error(err instanceof Error ? err.message : String(err));
		}
	}

	private get pins(): IAgentPinnedRulesService {
		this.pinnedRulesService ??= this.instantiationService.invokeFunction(accessor => accessor.get(IAgentPinnedRulesService));
		return this.pinnedRulesService;
	}

	/**
	 * The turn audit under a finished reply: its claims against what it did, what it did that no
	 * checkpoint undoes, and the pinned rules it broke. Read from the stored reply, so an old chat
	 * shows it too. Nothing is drawn for a turn with none of the three.
	 */
	private renderTurnAudit(turn: HTMLElement, message: IAgentAssistantMessage): void {
		if (this.configurationService.getValue<boolean>(AGENT_TURN_AUDIT_SETTING) === false || message.outcome === 'stopped' || message.cancelled || message.imported) {
			return;
		}
		const rules = this.pins.rules(this.sessionKey);
		const key = `${message.segments.length}:${message.endedAt ?? 0}:${pinnedRulesKey(rules)}`;
		let cached = this.turnAudits.get(message);
		if (cached?.key !== key) {
			const root = this.surfaceHost.executionRoot()?.fsPath ?? this.sessionContext.rootFor(this.sessionKey)?.fsPath;
			const home = this.instantiationService.invokeFunction(accessor => accessor.get(IPathService)).resolvedUserHome?.fsPath;
			cached = {
				key,
				audit: auditTurn(message.segments, {
					rules,
					...(root ? { root } : {}),
					...(home ? { home } : {}),
					hasReceipt: message.segments.some(segment => segment.kind === 'block' && segment.block.type === 'receipt'),
				}),
			};
			this.turnAudits.set(message, cached);
		}
		if (isEmptyAudit(cached.audit)) {
			return;
		}
		renderTurnAuditCard(turn, cached.audit, {
			expanded: !!message.blockState['audit']?.expanded,
			store: this.threadListeners,
			onToggle: expanded => {
				message.blockState['audit'] = { expanded };
				this.rerenderExchangeOf(message);
			},
			onReveal: callId => this.revealToolCall(message, callId),
		});
	}

	/** Shows the tool call an audit row rests on: opens the reply's work if it is folded, then scrolls to the call's card. */
	private revealToolCall(message: IAgentAssistantMessage, callId: string): void {
		const find = () => {
			const turns = this.threadEl?.querySelectorAll<HTMLElement>('.volt-agent-turn.agent') ?? [];
			for (const turn of turns) {
				if (turn.dataset.messageId === message.id) {
					for (const card of turn.querySelectorAll<HTMLElement>('[data-call-id]')) {
						if (card.dataset.callId === callId) {
							return card;
						}
					}
				}
			}
			return undefined;
		};
		let card = find();
		if (!card && !message.blockState['tr:worked']?.expanded) {
			message.blockState['tr:worked'] = { expanded: true };
			this.rerenderExchangeOf(message);
			card = find();
		}
		if (!card) {
			return;
		}
		card.scrollIntoView({ block: 'center', inline: 'nearest' });
		card.classList.add('volt-agent-audit-revealed');
		const target = card;
		this.threadListeners.add(disposableTimeout(() => target.classList.remove('volt-agent-audit-revealed'), 1600));
	}

	private renderAgentFooter(turn: HTMLElement, message: IAgentAssistantMessage): void {
		const footer = append(turn, $('.volt-agent-footer'));
		const copyLabel = localize('voltAgent.copyMessage', "Copy Message");
		const copiedLabel = localize('voltAgent.copied', "Copied");
		const forkLabel = localize('voltAgent.forkChat', "Fork Chat");

		const copyButton = append(footer, $('button.volt-agent-footer-btn')) as HTMLButtonElement;
		copyButton.setAttribute('aria-label', copyLabel);
		setAgentTooltip(copyButton, copyLabel);
		copyButton.appendChild(createMessageCopyIcon());
		this.threadListeners.add(addDisposableListener(copyButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.clipboardService.writeText(agentMessagePlainText(message)).then(() => {
				copyButton.replaceChildren(renderIcon(Codicon.check));
				setAgentTooltip(copyButton, copiedLabel);
				copyButton.classList.add('copied');
				this.threadListeners.add(disposableTimeout(() => {
					if (!copyButton.isConnected) {
						return;
					}
					copyButton.replaceChildren(createMessageCopyIcon());
					setAgentTooltip(copyButton, copyLabel);
					copyButton.classList.remove('copied');
				}, 1500));
			});
		}));

		if (message.id) {
			const turnId = message.id;
			const forkButton = append(footer, $('button.volt-agent-footer-btn')) as HTMLButtonElement;
			forkButton.dataset.forkTurn = turnId;
			forkButton.classList.toggle('hidden', this.forkHidden(turnId));
			forkButton.setAttribute('aria-label', forkLabel);
			setAgentTooltip(forkButton, forkLabel);
			forkButton.appendChild(createForkIcon());
			this.threadListeners.add(addDisposableListener(forkButton, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				this.forkFromTurn(turnId);
			}));
		}

		// Read Aloud: the picked voice speaks the reply's prose; the same button stops it.
		const win = getWindow(this.container);
		const spoken = readAloudSource(message);
		if (canReadAloud(win) && speakableMarkdown(spoken)) {
			void readAloudVoices(win);
			const readLabel = localize('voltAgent.readAloud', "Read Aloud");
			const stopLabel = localize('voltAgent.stopReading', "Stop Reading");
			const readButton = append(footer, $('button.volt-agent-footer-btn')) as HTMLButtonElement;
			// The id outlives a redraw that rebuilds the message objects.
			const readingKey = message.id ?? message;
			const show = () => {
				const reading = agentReadAloud.isReading(readingKey);
				readButton.replaceChildren(renderIcon(reading ? Codicon.debugStop : Codicon.unmute));
				readButton.setAttribute('aria-label', reading ? stopLabel : readLabel);
				readButton.classList.toggle('reading', reading);
				setAgentTooltip(readButton, reading ? stopLabel : readLabel);
			};
			show();
			this.threadListeners.add(agentReadAloud.onDidChange(show));
			const readOptions = () => ({
				voice: this.configurationService.getValue<string>(AGENT_READ_ALOUD_VOICE_SETTING) || undefined,
				rate: clampReadAloudSpeed(this.configurationService.getValue(AGENT_READ_ALOUD_SPEED_SETTING)),
				localVoices: this.localVoices,
				onError: (message: string) => this.notificationService.warn(localize('voltAgent.readAloudLocalFailed', "The downloaded voice could not read this: {0}", message)),
			});
			// A downloaded voice's engine loads while the pointer is on its way to the click.
			this.threadListeners.add(addDisposableListener(readButton, 'pointerenter', () => agentReadAloud.warm(readOptions())));
			this.threadListeners.add(addDisposableListener(readButton, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				agentReadAloud.toggle(win, readingKey, spoken, readOptions());
			}));
		}

		const rememberLabel = localize('voltAgent.rememberMessage', "Remember");
		const rememberButton = append(footer, $('button.volt-agent-footer-btn')) as HTMLButtonElement;
		rememberButton.setAttribute('aria-label', rememberLabel);
		setAgentTooltip(rememberButton, rememberLabel);
		rememberButton.appendChild(renderIcon(Codicon.bookmark));
		this.threadListeners.add(addDisposableListener(rememberButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.rememberMessage(message);
		}));

		const when = message.endedAt ?? message.startedAt;
		if (when) {
			const ago = append(footer, $('span.volt-agent-ago'));
			ago.dataset.endedAt = String(when);
			this.setSearchableText(ago, dayjs(when).fromNow());
			this.ensureClock();
		}
	}

	/**
	 * Starts the chat clock, or moves it to its one-second pace when it was slow: something just drawn (a live
	 * counter, a fresh "ago" label) may change within the second.
	 */
	private ensureClock(): void {
		if (this.clockTimer.value && this.clockFast) {
			return;
		}
		this.scheduleClock(CLOCK_FAST_MS);
	}

	/**
	 * The clock ticks every second while something drawn changes by the second (a run's counters, "a few seconds
	 * ago"), and every {@link CLOCK_SLOW_MS} otherwise: a chat left alone showed only labels in minutes and hours,
	 * yet woke the window every second for them (round 4, A6).
	 */
	private scheduleClock(ms: number): void {
		const win = getWindow(this.container);
		this.clockFast = ms <= CLOCK_FAST_MS;
		const id = win.setTimeout(() => {
			const fast = this.tickMeta();
			this.scheduleClock(fast ? CLOCK_FAST_MS : CLOCK_SLOW_MS);
		}, ms);
		this.clockTimer.value = toDisposable(() => win.clearTimeout(id));
	}

	/** Redraws the thread's time labels; true while one of them changes by the second. */
	private tickMeta(): boolean {
		if (!this.threadInner) {
			return false;
		}
		// Rewriting each label, even with the same text, laid a 1,000-turn chat out again every second
		// while it sat idle; now a label is written only when its text changes, the lookups are live
		// collections (cached until nodes change), and labels over an hour old, which change by the
		// hour, are redone once a minute.
		const now = Date.now();
		const sweepOld = now - this.agoOldSweptAt >= AGO_OLD_SWEEP_MS;
		if (sweepOld) {
			this.agoOldSweptAt = now;
		}
		let fast = tickElapsed(this.threadContent, now) > 0;
		for (const el of this.threadContent.getElementsByClassName('volt-agent-worked')) {
			if (!isHTMLElement(el)) {
				continue;
			}
			const started = Number(el.dataset.startedAt);
			if (!Number.isFinite(started)) {
				continue;
			}
			fast ||= !el.dataset.endedAt;
			const ended = el.dataset.endedAt ? Number(el.dataset.endedAt) : now;
			this.fillWorkedLine(el, ended - started);
		}
		for (const el of this.threadContent.getElementsByClassName('volt-agent-ago')) {
			if (!isHTMLElement(el)) {
				continue;
			}
			const when = Number(el.dataset.endedAt);
			if (!Number.isFinite(when) || (!sweepOld && now - when > AGO_OLD_MS)) {
				continue;
			}
			// An "ago" label reads "just now" for its first minute and changes by the minute after (dayjs.ts), so no
			// label needs the second's pace: only live counters do.
			const text = el.querySelector('.volt-agent-searchable') ?? el;
			const label = dayjs(when).fromNow();
			if (text.textContent !== label) {
				text.textContent = label;
			}
		}
		return fast;
	}

	/** A row of a turn's "Files Changed" card: that turn's diff, scrolled to the file. No snapshot of it: the file itself. */
	private async openTurnFileDiff(path: string, turnId: string | undefined): Promise<void> {
		const resource = await this.resolveWorkspaceFile(path);
		const sessionId = this.sessionKey;
		const scope = turnId ? agentTurnScope(turnId) : 'lastTurn';
		const item = resource && sessionId ? this.sessionChanges.getMultiDiffItems(sessionId, scope)
			.find(item => isEqual(item.goToFileUri ?? item.modifiedUri ?? item.originalUri, resource)) : undefined;
		if (item) {
			this.surfaceHost.openChanges(scope, { original: item.originalUri, modified: item.modifiedUri });
			return;
		}
		await this.openWorkspaceFile(path);
	}

	/**
	 * A file path in the chat: Open (a tab beside the chat, in the file's own viewer), Edit Video for a
	 * video, Open in Editor (the IDE layout), the OS file manager, and Copy Path.
	 */
	private async showPathMenu(anchor: HTMLElement, path: string, startLine?: number, endLine?: number, row?: { readonly openChanges: () => void; readonly onHide: () => void }): Promise<void> {
		// A page address is no file: it opens in the browser tab as before.
		if (extractLocalPreviewUrl(path) ?? extractHttpUrl(path)) {
			await this.openWorkspaceFile(path, startLine, endLine);
			return;
		}
		const resource = await this.resolveWorkspaceFile(path);
		if (!resource) {
			row?.onHide();
			this.notificationService.info(localize('voltAgent.pathMenu.missing', "{0} was not found. It may have been moved or deleted.", path));
			return;
		}
		if (!anchor.isConnected) {
			return;
		}
		type PathAction = 'play' | 'changes' | 'open' | 'editVideo' | 'editor' | 'pptx' | 'reveal' | 'copy' | 'copyLink';
		const local = resource.scheme === Schemas.file;
		const linkPath = voltLinkPath(this.surfaceHost.executionRoot(), resource);
		const page = local && isPagePath(resource.path);
		const revealLabel = this.revealInOsLabel();
		const items: IVoltMenuItem<PathAction>[] = [
			...(page ? [{ id: 'play', label: localize('voltAgent.pathMenu.play', "Play"), icon: Codicon.play, data: 'play' as const }] : []),
			...(row ? [{ id: 'changes', label: localize('voltAgent.pathMenu.changes', "Open Changes"), icon: Codicon.diffMultiple, data: 'changes' as const }] : []),
			{ id: 'open', label: localize('voltAgent.pathMenu.open', "Open"), icon: Codicon.goToFile, data: 'open' },
			...(isVideoEditorResource(resource) ? [{ id: 'editVideo', label: localize('voltAgent.pathMenu.editVideo', "Edit Video"), icon: Codicon.deviceCameraVideo, data: 'editVideo' as const }] : []),
			{ id: 'editor', label: localize('voltAgent.pathMenu.editor', "Open in Editor"), icon: Codicon.layout, data: 'editor' },
		];
		const more: IVoltMenuItem<PathAction>[] = [
			...(page && !isWeb ? [{ id: 'pptx', label: localize('voltAgent.pathMenu.exportPowerPoint', "Export as PowerPoint"), icon: Codicon.export, data: 'pptx' as const }] : []),
			...(local && !isWeb ? [{ id: 'reveal', label: revealLabel, icon: Codicon.folderOpened, data: 'reveal' as const }] : []),
			{ id: 'copy', label: localize('voltAgent.pathMenu.copy', "Copy Path"), icon: Codicon.copy, data: 'copy' },
			...(linkPath ? [{ id: 'copyLink', label: localize('voltAgent.pathMenu.copyLink', "Copy Link"), icon: Codicon.link, data: 'copyLink' as const }] : []),
		];
		const reveal = startLine ? { startLine, endLine } : undefined;
		showVoltMenu<PathAction>(this.contextViewService, {
			anchor,
			position: 'below',
			align: 'left',
			width: 220,
			ariaLabel: localize('voltAgent.pathMenu.aria', "Open {0}", basename(resource.path)),
			sections: [{ id: 'open', items }, { id: 'more', items: more }],
			...(row ? { onHide: row.onHide } : {}),
			onPick: async item => {
				switch (item.data) {
					case 'play':
						await this.commandService.executeCommand(PLAY_PAGE_COMMAND_ID, resource, this.sessionKey);
						break;
					case 'pptx':
						await this.commandService.executeCommand(EXPORT_DECK_POWERPOINT_COMMAND_ID, resource);
						break;
					case 'changes':
						row?.openChanges();
						break;
					case 'open':
						this.surfaceHost.openFile(resource, reveal);
						break;
					case 'editVideo': {
						const input = await this.surfaceHost.openFileTab(resource);
						if (input instanceof VideoEditorInput) {
							input.mode = 'edit';
						}
						break;
					}
					case 'editor':
						await this.commandService.executeCommand(SET_IDE_LAYOUT_MODE_COMMAND_ID);
						await this.editorService.openEditor({
							resource,
							options: { pinned: true, ...(startLine ? { selection: { startLineNumber: startLine, startColumn: 1, endLineNumber: endLine ?? startLine, endColumn: 1 } } : {}) },
						});
						break;
					case 'reveal':
						await this.commandService.executeCommand('revealFileInOS', resource);
						break;
					case 'copy':
						await this.clipboardService.writeText(local ? resource.fsPath : resource.toString());
						break;
					case 'copyLink':
						if (linkPath) {
							await this.instantiationService.invokeFunction(copyVoltLink, { kind: 'file', path: linkPath, project: this.sessionContext.bindingFor(this.sessionKey)?.projectId, chat: this.sessionKey, line: startLine, endLine });
						}
						break;
				}
			},
		});
	}

	/** A web page the chat made, running in a browser tab beside it. */
	private async playPage(path: string): Promise<void> {
		const resource = await this.resolveWorkspaceFile(path);
		if (!resource || !await this.commandService.executeCommand<boolean>(PLAY_PAGE_COMMAND_ID, resource, this.sessionKey)) {
			this.notificationService.info(localize('voltAgent.pathMenu.missing', "{0} was not found. It may have been moved or deleted.", path));
		}
	}

	/** The OS file manager's name in "show this file there". */
	private revealInOsLabel(): string {
		return isMacintosh
			? localize('voltAgent.pathMenu.revealMac', "Reveal in Finder")
			: isWindows ? localize('voltAgent.pathMenu.revealWindows', "Reveal in File Explorer") : localize('voltAgent.pathMenu.revealLinux', "Open Containing Folder");
	}

	/** Right-click on a row of a turn's "Files Changed" card: the path menu at the pointer, led by the file's diff. */
	private showTurnFileMenu(target: ITurnFilesMenuTarget, at: { readonly x: number; readonly y: number }, card: HTMLElement, turnId: string | undefined): void {
		// The menu hangs off an element, so a point gets a 1px one for as long as the menu is up.
		const anchor = append(card.closest<HTMLElement>('.monaco-workbench') ?? card.ownerDocument.body, $('div'));
		anchor.style.cssText = `position:fixed;width:1px;height:1px;pointer-events:none;left:${at.x}px;top:${at.y}px`;
		const onHide = () => anchor.remove();
		if (target.kind === 'file') {
			void this.showPathMenu(anchor, target.path, undefined, undefined, { openChanges: () => void this.openTurnFileDiff(target.path, turnId), onHide });
			return;
		}
		const local = target.uri.scheme === Schemas.file;
		showVoltMenu<'reveal' | 'copy'>(this.contextViewService, {
			anchor,
			position: 'below',
			align: 'left',
			gap: 2,
			width: 220,
			ariaLabel: basename(target.uri.path),
			sections: [{
				id: 'folder',
				items: [
					...(local && !isWeb ? [{ id: 'reveal', label: this.revealInOsLabel(), icon: Codicon.folderOpened, data: 'reveal' as const }] : []),
					{ id: 'copy', label: localize('voltAgent.pathMenu.copy', "Copy Path"), icon: Codicon.copy, data: 'copy' as const },
				],
			}],
			onHide,
			onPick: async item => {
				if (item.data === 'reveal') {
					await this.commandService.executeCommand('revealFileInOS', target.uri);
				} else {
					await this.clipboardService.writeText(local ? target.uri.fsPath : target.uri.toString());
				}
			},
		});
	}

	private async openWorkspaceFile(path: string, startLine?: number, endLine?: number): Promise<void> {
		const preview = extractLocalPreviewUrl(path) ?? extractHttpUrl(path);
		if (preview) {
			await this.openLocalPreview(preview, true);
			return;
		}
		const resource = await this.resolveWorkspaceFile(path);
		if (!resource) {
			return;
		}
		this.surfaceHost.openFile(resource, startLine ? { startLine, endLine } : undefined);
	}

	/** @ mentions search the chat's project and open clicked files as tools tabs. */
	private mentionHost(anchor: HTMLElement): IAgentMentionHost {
		return {
			anchor,
			root: () => this.surfaceHost.executionRoot(),
			openResource: (resource, range) => this.surfaceHost.openFile(resource, range ? { startLine: range.startLineNumber, endLine: range.endLineNumber } : undefined),
			sessionId: () => this.sessionKey,
			openCitation: (citation, chip) => this.openCitation(citation, chip ?? anchor),
			openModelPicker: () => this.showModelDropdown(),
			currentModelLabel: () => {
				const selected = this.modelPicker.selectedModel();
				return selected ? splitModelDisplayName(selected.name).name : undefined;
			},
		};
	}

	private async resolveWorkspaceFile(path: string): Promise<URI | undefined> {
		const trimmed = path.replace(/^["'`]+|["'`]+$/g, '').trim();
		if (!trimmed) {
			return undefined;
		}

		if (/^https?:\/\//i.test(trimmed)) {
			return undefined;
		}

		const candidates: URI[] = [];
		// `~/Downloads/clip.mp4`: agents name files outside the project from the home folder.
		const homeRelative = /^~(?:[\\/]|$)/.test(trimmed) ? trimmed.slice(1).replace(/^[\\/]+/, '') : undefined;
		if (homeRelative !== undefined) {
			const pathService = this.instantiationService.invokeFunction(accessor => accessor.get(IPathService));
			const home = await pathService.userHome({ preferLocal: true });
			const uri = homeRelative ? joinPath(home, homeRelative) : home;
			return await this.fileService.exists(uri) ? uri : undefined;
		}
		try {
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
				candidates.push(URI.parse(trimmed));
			}
		} catch {
			// ignore invalid URIs
		}
		if (isAbsolute(trimmed)) {
			candidates.push(URI.file(trimmed));
		}
		const sessionRoot = this.surfaceHost.executionRoot();
		if (sessionRoot) {
			candidates.push(joinPath(sessionRoot, trimmed.replace(/^\.\//, '')));
		}
		for (const folder of this.workspaceContextService.getWorkspace().folders) {
			candidates.push(joinPath(folder.uri, trimmed.replace(/^\.\//, '')));
		}

		const seen = new Set<string>();
		for (const uri of candidates) {
			const key = uri.toString();
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			if (await this.fileService.exists(uri)) {
				return uri;
			}
		}

		const name = basename(trimmed);
		const folder = this.workspaceContextService.getWorkspace().folders[0];
		if (!folder || !name) {
			return undefined;
		}
		try {
			const result = await searchFilesAndFolders(folder.uri, name, false, undefined, undefined, this.configurationService, this.searchService);
			return result.files.find(file => basename(file.path) === name) ?? result.files[0];
		} catch {
			return undefined;
		}
	}

	/** Adds `text` under what the composer holds, keeping its tokens (a note's selection, Add to Chat). */
	appendToDraft(text: string): void {
		this.ensureInputEditor();
		const model = this.inputModel;
		if (!model || model.isDisposed() || !text.trim()) {
			return;
		}
		const line = model.getLineCount();
		const column = model.getLineMaxColumn(line);
		model.applyEdits([{ range: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column }, text: `${model.getValue().trim() ? '\n\n' : ''}${text}` }]);
		const lastLine = model.getLineCount();
		this.inputEditor?.setPosition({ lineNumber: lastLine, column: model.getLineMaxColumn(lastLine) });
		this.syncUnsavedState();
		this.updateSendButton();
		this.layoutInputEditor();
		this.inputEditor?.focus();
	}

	/** Replaces the composer draft. Used by the prediction one-shot when it escalates to the agent. */
	prefillDraft(text: string, mentions?: readonly IAgentDisplayMention[]): void {
		this.ensureInputEditor();
		if (this.inputModel && !this.inputModel.isDisposed()) {
			this.mentionController?.clear();
			this.inputModel.setValue(text);
			if (mentions?.length) {
				this.mentionController?.restoreMentions(mentions);
			}
			const lastLine = this.inputModel.getLineCount();
			this.inputEditor?.setPosition({ lineNumber: lastLine, column: this.inputModel.getLineMaxColumn(lastLine) });
		}
		this.syncUnsavedState();
		this.updateSendButton();
		this.layoutInputEditor();
		this.inputEditor?.focus();
	}

	/**
	 * The new agent's project picker: a chat keeps the project it was bound to, so the folder
	 * gets a new chat in this panel, with what was typed so far, and the unsent one closes.
	 */
	private async openLandingProject(folder: URI): Promise<void> {
		const previous = this.input;
		if (!(previous instanceof AgentEditorInput)) {
			return;
		}
		const group = this.group;
		const text = this.inputModel?.getValue() ?? '';
		const mentions = cloneDisplayMentions(this.mentionController?.displayMentions() ?? []);
		const [workspace, labelService] = this.instantiationService.invokeFunction(accessor => [accessor.get(IAgentWorkspaceService), accessor.get(ILabelService)] as const);
		const project = this.sessionContext.registerProject(folder, labelService.getUriBasenameLabel(folder));
		this.sessionContext.selectProject(project.id);
		const next = this.instantiationService.createInstance(AgentEditorInput, AgentEditorInput.getNewEditorUri());
		next.draft = text;
		next.draftMentions = mentions;
		next.setHasUnsavedContent(!!text.trim() || mentions.length > 0);
		next.scheduleDraftSave();
		const pane = await group.openEditor(next, { pinned: true });
		attachSessionToProject(this.sessionContext, workspace, this.history, next.sessionId, project);
		if (pane instanceof AgentEditor) {
			pane.prefillDraft(text, mentions);
		}
		if (!previous.isDisposed() && !previous.messages.length && previous !== next) {
			// The draft moved to the new chat; closing must not ask to save it.
			await previous.revert(group.id);
			await group.closeEditor(previous, { preserveFocus: true });
		}
	}

	private async openEditInNewAgent(): Promise<void> {
		if (this.editingUserIndex === undefined) {
			return;
		}
		this.hidePlusMenu();
		const text = this.editModel?.getValue() ?? '';
		const mentions = cloneDisplayMentions(this.editMentionController?.displayMentions() ?? []);
		const next = this.instantiationService.createInstance(AgentEditorInput, AgentEditorInput.getNewEditorUri());
		next.draft = text;
		next.draftMentions = mentions;
		next.setHasUnsavedContent(!!text.trim() || mentions.length > 0);
		next.scheduleDraftSave();
		const pane = await this.group.openEditor(next, { pinned: true });
		if (pane instanceof AgentEditor) {
			pane.prefillDraft(text, mentions);
		}
		if (pane !== this && this.editingUserIndex !== undefined) {
			this.cancelUserEdit(false);
		}
	}

	submitPrompt(text: string, display?: IAgentPromptDisplay, source?: IAgentThreadSourceHost['fromThread']): void {
		const value = text.trim();
		if (!value) {
			return;
		}
		this.nextPromptSource = source;
		this.ensureInputEditor();
		if (this.isStreaming()) {
			this.enqueuePrompt(value, display);
			return;
		}
		// A prompt sent from outside the composer (the browser's Message Volt, thread_send) into a chat
		// with no project gets the chat's own folder first, as the composer's Send does: an agent needs
		// an absolute working folder (LeulAria/volt#82).
		if (this.startInScratchFolder(value, () => this.dispatchPrompt(value, display))) {
			return;
		}
		this.dispatchPrompt(value, display);
	}

	/** The to-dos the composer's Tasks card shows, if any. */
	getTasksCard(): ITasksCard | undefined {
		const pending = this.tasksUpdate?.threadId === this.sessionKey ? this.tasksUpdate : undefined;
		const card = composerTasks(this.messages, pending);
		if (pending && !card?.updating) {
			// The agent updated its list (or the run ended, or the wait timed out): back to the list.
			this.endTasksUpdate();
		}
		if (!card) {
			return undefined;
		}
		const chatId = this.sessionKey;
		const meta = this.taskMeta?.get(chatId);
		const delegations = this.taskDelegation?.get(chatId);
		const order = this.taskOrders.get(chatId);
		return meta || delegations?.length || order?.length ? layerTasksCard(card, { meta, delegations, order }) : card;
	}

	/** Run in subagent / Run in new chat on a Tasks card row. */
	private async delegateTask(item: ITasksCardItem, kind: 'subagent' | 'chat', card: ITasksCard): Promise<boolean> {
		const service = this.taskDelegation;
		if (!service) {
			return false;
		}
		const lastReply = findLast(this.messages, (message): message is IAgentAssistantMessage => message.kind === 'agent' && !!message.text?.trim())?.text;
		const delegation = await service.delegate({
			parentId: this.sessionKey,
			item,
			kind,
			items: card.items.map(other => ({ label: other.label, state: other.state })),
			requests: this.messages.flatMap(message => message.kind === 'user' && message.text.trim() ? [message.text] : []),
			...(lastReply ? { lastReply } : {}),
		});
		if (!delegation) {
			this.notificationService.warn(localize('voltAgent.tasks.delegateFailed', "Could not hand \"{0}\" to another agent.", item.label));
		}
		return !!delegation;
	}

	/** The user dragged the open tasks into another order: the card shows it now, and the running agent hears it. */
	private reorderTasks(labels: readonly string[]): void {
		const chatId = this.sessionKey;
		this.taskOrders.set(chatId, labels);
		this.syncTasksCard();
		this._onDidChangeDock.fire();
		// One note for a run of moves (Alt+Down three times), once the user settles.
		this.taskOrderNote.value = disposableTimeout(() => void this.taskDelegation?.sendOrder(chatId, this.taskOrders.get(chatId) ?? labels), TASK_ORDER_NOTE_MS);
	}

	private syncTasksCard(): void {
		this.tasksCard?.set(this.getTasksCard());
	}

	/**
	 * A steer (`steerId`) is on its way into the running reply: while the card shows a list, it reads
	 * "Updating tasks…" until the agent's next to-do update, the run ending, or a minute.
	 */
	private beginTasksUpdate(threadId: string, steerId: string): void {
		const reply = threadId === this.sessionKey ? this.messages.at(-1) : undefined;
		if (reply?.kind !== 'agent' || !reply.activity?.streaming || !composerTasks(this.messages)) {
			return;
		}
		const until = Date.now() + TASKS_UPDATE_TIMEOUT_MS;
		this.tasksUpdate = { threadId, steerId, replyId: reply.id, planAt: reply.planAt, until };
		// A little past `until`: a timer may fire a hair before the clock reaches it.
		this.tasksUpdateTimer.value = disposableTimeout(() => {
			this.syncTasksCard();
			this._onDidChangeDock.fire();
		}, TASKS_UPDATE_TIMEOUT_MS + 100);
		this.syncTasksCard();
		this._onDidChangeDock.fire();
	}

	/** Ends "Updating tasks…"; with `steerId`, only when it is that steer's (the agent refused it). */
	private endTasksUpdate(steerId?: string): void {
		if (!this.tasksUpdate || (steerId !== undefined && this.tasksUpdate.steerId !== steerId)) {
			return;
		}
		this.tasksUpdate = undefined;
		this.tasksUpdateTimer.clear();
		if (steerId !== undefined) {
			this.syncTasksCard();
			this._onDidChangeDock.fire();
		}
	}

	/** The queue's Start Multitasking: Multitask mode, and the queued messages (all, or `ids`) start now, each as its own agent. */
	startMultitasking(ids?: readonly string[]): void {
		this.setMode('Multitask');
		// They leave the queue now; their agents show once the orchestrator has started them.
		const threadId = this.sessionKey;
		const overlay = this.queueOverlay(threadId);
		const shown = (ids ?? this.queuedItems.map(item => item.id)).map(id => overlay.remove(id));
		this.queueCommand(threadId, () => this.orchestrator.multitaskQueue(threadId, ids), () => shown.forEach(undo => undo()));
	}

	/** Start Multitasking is on (the queue's rows are checkboxes): the chip counts the ticked ones and Send starts them. */
	private setMultitaskPick(ids: readonly string[] | undefined): void {
		this.multitaskPick = ids;
		this.composerChips?.setMultitaskPick(ids?.length);
		// The token in the input takes room from the editor: lay it out again.
		this.layoutInputEditor();
		this.updateSendButton();
	}

	/** The queued message the queue's model picker is bound to; the picker reads and sets its model. */
	private queuedModelTarget: string | undefined;
	private queuedModelPickerInstance: AgentModelPicker | undefined;
	/** The rows wait while the picker is open: redrawing them would pull its anchor out from under it. */
	private queuedModelPickerOpen = false;

	/** The composer's model picker, bound to one queued message: its Default row follows this chat's model. */
	private get queuedModelPicker(): AgentModelPicker {
		this.queuedModelPickerInstance ??= this._register(this.instantiationService.createInstance(AgentModelPicker, {
			binding: {
				get: () => this.queuedItems.find(item => item.id === this.queuedModelTarget)?.prompt.modelRef,
				set: ref => {
					if (this.queuedModelTarget) {
						this.setQueuedModel(this.queuedModelTarget, ref);
					}
				},
				autoLabel: localize('voltAgent.queue.defaultModel', "Default model"),
				autoDescription: localize('voltAgent.queue.defaultModelDesc', "The model this chat runs on"),
			},
			position: AnchorPosition.ABOVE,
			// Effort or speed edited in the picker: the rows' triggers show it once it closes.
			onDidChange: () => {
				if (!this.queuedModelPickerOpen) {
					this.syncQueueStack();
				}
			},
			sandboxed: () => this.runtime.getSandboxSettings(this.sessionKey).level !== 'off',
		}));
		return this.queuedModelPickerInstance;
	}

	/** Configure: the model a picked queued message's agent runs with, from the composer's model picker. */
	private openQueuedModelMenu(itemId: string, anchor: HTMLElement): void {
		this.queuedModelTarget = itemId;
		this.queuedModelPickerOpen = true;
		this.queuedModelPicker.show(anchor, () => {
			this.queuedModelPickerOpen = false;
			this.syncQueueStack();
		});
	}

	/** A queued row's model trigger, drawn like the composer's: brand icon, name and effort. */
	private renderQueuedModel(ref: string | undefined, button: HTMLElement): void {
		const picker = this.queuedModelPicker;
		const target = this.queuedModelTarget;
		this.queuedModelTarget = this.queuedItems.find(item => item.prompt.modelRef === ref)?.id;
		picker.syncCatalog();
		if (ref && !picker.selectedModel()) {
			// A model no longer in the catalog: its ref, as before.
			append(button, $('span.volt-agent-model-label')).textContent = this.queuedModelLabel(ref) ?? ref;
		} else {
			picker.renderTrigger(button);
		}
		this.queuedModelTarget = target;
		picker.syncCatalog();
	}

	private setQueuedModel(itemId: string, ref: string | undefined): void {
		const item = this.queuedItems.find(queued => queued.id === itemId);
		if (!item || item.prompt.modelRef === ref) {
			return;
		}
		const threadId = this.sessionKey;
		this.queueCommand(threadId, async () => {
			// The orchestrator's copy, read once the changes before this one landed (its display is the stored one).
			const current = this.orchestrator.getThread(threadId)?.queue.find(queued => queued.id === itemId) ?? item;
			await this.orchestrator.dispatch({ type: 'queue.update', threadId, itemId, prompt: { ...current.prompt, modelRef: ref } });
		}, this.queueOverlay(threadId).edit(itemId, { ...item.prompt, modelRef: ref }));
	}

	private queuedModelLabel(ref: string | undefined): string | undefined {
		if (!ref) {
			return undefined;
		}
		const model = this.catalog.find(candidate => candidate.ref === ref);
		// With its options (effort, speed), so a row redraws when they change in the picker.
		return model ? this.modelPicker.modelTitle(model) : ref;
	}

	getPromptQueue(): readonly { id: string; text: string; display?: IAgentPromptDisplay }[] {
		return this.queuedItems.map(item => ({ id: item.id, text: item.prompt.text, display: { text: queuedPreview(item) } }));
	}

	stopRun(): void {
		this.stopAndEditPrompt();
	}

	/** A user's Stop hands the prompt back for editing, as Cursor turns it into a composer again. */
	private stopAndEditPrompt(): void {
		const wasStreaming = this.isStreaming();
		if (this.queuedItems.length) {
			this.interruptAndDrain();
			return;
		}
		this.stopAgent();
		if (!wasStreaming) {
			return;
		}
		const index = findLastIdx(this.messages, startsExchange);
		if (index >= 0) {
			getWindow(this.container).requestAnimationFrame(() => this.startUserEdit(index));
		}
	}

	isEditingUser(): boolean {
		return this.editingUserIndex !== undefined;
	}

	getThreadView(): AgentThreadView | undefined {
		return this.threadView;
	}

	/**
	 * A host's own element in the composer, above the chips and the text area, laid out with the
	 * cards there (the pull request Tests tab's suggestions while it docks this chat); `undefined`
	 * takes it out. The host owns and styles it; the composer only follows its height.
	 */
	setComposerAccessory(element: HTMLElement | undefined): void {
		if (this.composerAccessory.element === element) {
			return;
		}
		this.composerAccessory.store.clear();
		this.composerAccessory.element?.remove();
		this.composerAccessory.element = element;
		if (element && this.composerEl) {
			element.classList.add('volt-agent-composer-accessory');
			this.composerEl.insertBefore(element, this.composerChips?.element ?? this.inputBox ?? null);
			const observer = new (getWindow(element).ResizeObserver)(() => this.layoutInputEditor());
			observer.observe(element);
			this.composerAccessory.store.add(toDisposable(() => observer.disconnect()));
		}
		this.layoutInputEditor();
	}

	/**
	 * For a chat embedded in another view (a pull request's Deep Dive and Test Agent; normal chats
	 * never call it): the composer at the bottom with its footer even before the first message, the
	 * machine and access pickers in that footer, and the project and branch pickers left out when the
	 * host decides them. Call after `create`.
	 */
	setEmbeddedLayout(layout: IAgentEditorEmbedLayout): void {
		this.embedLayout = layout;
		this.container.classList.toggle('embed-bottom-composer', !!layout.bottomComposer);
		this.container.classList.toggle('embed-no-project', !!layout.hideProjectPicker);
		this.container.classList.toggle('embed-no-branch', !!layout.hideBranchPicker);
		this.container.classList.toggle('embed-no-tools', !!layout.hideToolsStrip);
		this.syncHasTurns?.();
		// A bottom composer is the one-row follow-up composer from the start (it grows as text is typed).
		this.syncFollowUpComposer((this.inputModel?.getLineCount() ?? 1) > 1);
		// The new chat's picker row (project, branch, machine, then access) goes under the composer, as a started chat's footer.
		const landing = this.landingChrome;
		const footer = this.contextUsageView?.startElement;
		if (landing && footer) {
			if (layout.bottomComposer) {
				if (landing.element.parentElement !== footer) {
					footer.prepend(landing.element);
				}
			} else if (landing.element.parentElement !== this.composerEl) {
				this.composerEl.insertBefore(landing.element, this.questionTray?.element ?? null);
			}
		}
		this.layoutInputEditor();
	}

	setBrowserHosted(hosted: boolean): void {
		if (this.container.classList.contains('browser-hosted') === hosted) {
			return;
		}
		this.container.classList.toggle('browser-hosted', hosted);
		this.syncFollowUpComposer((this.inputModel?.getLineCount() ?? 1) > 1);
		this.updateInputPlaceholder();
	}

	layoutThread(): void {
		this.syncThreadScroll(this.stickToBottom);
	}

	private syncStatusChip(): void {
		const state = this.getDockState();
		this.composerChips?.setStatus({ label: state.status, working: state.streaming });
		this.syncCompactChip();
	}

	getDockState(): IAgentDockState {
		const firstUser = this.messages.find((message): message is IAgentUserMessage => message.kind === 'user');
		const lastAgent = [...this.messages].reverse().find((message): message is IAgentAssistantMessage => message.kind === 'agent');
		const streaming = this.isStreaming();
		const startedAt = lastAgent?.startedAt;
		const endedAt = lastAgent?.endedAt;
		const durationMs = lastAgent?.durationMs ?? (startedAt ? (endedAt ?? Date.now()) - startedAt : undefined);
		const activity = lastAgent?.activity;
		// The transcript tail's own words: the raw status is the last tool's title, past tense
		// ("Waited for tasks" beside the tail's "Waiting · 37s").
		const status = streaming
			? (activity?.status ? streamingActivityLines('', activity.status, activity.items ?? [], Date.now(), activity.shimmerStartedAt ?? Date.now(), activity.statusPinned === true).phrase : localize('voltAgent.working', "Working"))
			: lastAgent?.cancelled
				? localize('voltAgent.cancelled', "Cancelled")
				: durationMs !== undefined
					? formatWorkedDuration(durationMs)
					: '';
		const title = (firstUser?.text ?? '').trim().split('\n')[0] || localize('voltAgent.chat', "Agent");
		return {
			title: title.length > 64 ? `${title.slice(0, 61)}...` : title,
			streaming,
			cancelled: !!lastAgent?.cancelled,
			status,
			startedAt,
			endedAt,
			durationMs,
			turns: this.messages.length ? [{ kind: 'user', text: '' }] : [],
			activity: streaming && lastAgent ? dockActivity(lastAgent, status) : undefined,
		};
	}

	addSelectionMention(resource: URI, selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }): void {
		this.ensureInputEditor();
		const startLineNumber = selection.startLineNumber;
		let endLineNumber = selection.endLineNumber;
		if (selection.endColumn === 1 && endLineNumber > startLineNumber) {
			endLineNumber -= 1;
		}
		if (endLineNumber < startLineNumber) {
			endLineNumber = startLineNumber;
		}
		this.mentionController?.addResourceMention(resource, { startLineNumber, endLineNumber });
		this.inputEditor?.focus();
	}

	/**
	 * A chip for lines of a file at the end of the draft (on a line of its own under any text), the
	 * cursor after it to type about them. `value` is what the agent reads in the chip's place.
	 */
	appendResourceMention(resource: URI, range: { startLineNumber: number; endLineNumber: number }, value?: string): void {
		this.ensureInputEditor();
		const model = this.inputModel;
		if (!model || model.isDisposed()) {
			return;
		}
		const line = model.getLineCount();
		if (model.getLineContent(line).trim()) {
			const column = model.getLineMaxColumn(line);
			model.applyEdits([{ range: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column }, text: '\n' }]);
		}
		const lastLine = model.getLineCount();
		this.inputEditor?.setPosition({ lineNumber: lastLine, column: model.getLineMaxColumn(lastLine) });
		this.mentionController?.addResourceMention(resource, range, value);
		this.syncUnsavedState();
		this.updateSendButton();
		this.layoutInputEditor();
		this.inputEditor?.focus();
	}

	sendSelectionToChat(resource: URI, selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }, comment?: string): void {
		this.addSelectionMention(resource, selection);
		const text = comment?.trim();
		if (text && this.inputEditor && this.inputModel && !this.inputModel.isDisposed()) {
			const pos = this.inputEditor.getPosition() ?? this.inputModel.getFullModelRange().getEndPosition();
			this.inputEditor.executeEdits('volt-inline-comment', [{
				range: { startLineNumber: pos.lineNumber, startColumn: pos.column, endLineNumber: pos.lineNumber, endColumn: pos.column },
				text,
			}]);
		}
		this.send();
	}

	/** Text selected in a chat transcript (this one or another), added as a quoted chip. */
	addChatSelection(text: string, agentId: string, source?: ICitationSource): void {
		this.ensureInputEditor();
		this.mentionController?.addChatSelectionMention(text, agentId, source);
		this.inputEditor?.focus();
	}

	/**
	 * A frame, a clip or a project picked in the video tab or the Studio: a chip at the cursor that
	 * stands for the reference the agent reads, then `text` (a request the user can send as it is)
	 * typed after it, then its pictures as image chips. A plain string is typed as it is.
	 */
	async addMediaReference(reference: (IAgentMediaReference & { readonly text?: string }) | string, images: readonly URI[]): Promise<void> {
		this.ensureInputEditor();
		const editor = this.inputEditor;
		const model = editor?.getModel();
		if (!editor || !model) {
			return;
		}
		// Typed at the cursor, a space apart from what is before it; the cursor ends after it.
		const type = (text: string) => {
			const note = text.replace(/\s+/g, ' ').trim();
			if (!note) {
				return;
			}
			const at = editor.getPosition() ?? model.getFullModelRange().getEndPosition();
			const before = at.column > 1 ? model.getValueInRange({ startLineNumber: at.lineNumber, startColumn: at.column - 1, endLineNumber: at.lineNumber, endColumn: at.column }) : '';
			const typed = `${before && !/\s/.test(before) ? ' ' : ''}${note} `;
			editor.executeEdits('volt-media-reference', [{ range: { startLineNumber: at.lineNumber, startColumn: at.column, endLineNumber: at.lineNumber, endColumn: at.column }, text: typed }]);
			editor.setPosition({ lineNumber: at.lineNumber, column: at.column + typed.length });
		};
		if (typeof reference === 'string') {
			type(reference);
		} else {
			// Without the chip the agent still gets the reference: typed out.
			if (!this.mentionController?.addMediaReferenceMention(reference)) {
				type(reference.value);
			}
			if (reference.text) {
				type(reference.text);
			}
		}
		await this.mentionController?.addAttachmentFiles(images);
		editor.focus();
	}

	private async addChatSelectionToSideChat(text: string, source: ICitationSource | undefined): Promise<void> {
		const agentId = this.sessionKey;
		const pane = await this.surfaceHost.openSideChat();
		if (pane instanceof AgentEditor) {
			pane.addChatSelection(text, agentId, source);
		}
	}

	/** This chat's transcript, for quote chips here or in its side chat. Only a chat on screen can show one. */
	private readonly citationTarget: ICitationTarget = {
		sessionId: () => this.sessionKey,
		reveal: citation => {
			if (!this.isVisible()) {
				return false;
			}
			if (!revealCitation(this.threadContent, citation)) {
				// The quoted reply may sit above the drawn exchanges.
				if (this.headEnd <= 0) {
					return false;
				}
				this.flushDeferredHead();
				if (!revealCitation(this.threadContent, citation)) {
					return false;
				}
			}
			this.scheduleScrollSync();
			return true;
		},
	};

	/** A quote chip was clicked: show its words in the reply, or say they are gone. */
	private openCitation(citation: IAgentCitation, anchor: HTMLElement): void {
		if (revealCitationInChats(citation, this.citationTarget)) {
			return;
		}
		this.tooltip.show(anchor, [{ label: localize('voltAgent.citationNotFound', "Source not found. The reply changed or is no longer in this chat; the quote is kept as written.") }]);
		const win = getWindow(anchor);
		const timer = win.setTimeout(() => this.tooltip.hide(), 3000);
		this.threadListeners.add(toDisposable(() => win.clearTimeout(timer)));
	}

	/** Images as attachment chips in the composer (a device screenshot). */
	async addImageAttachments(images: readonly URI[]): Promise<void> {
		this.ensureInputEditor();
		await this.mentionController?.addAttachmentFiles(images);
		this.inputEditor?.focus();
	}

	async addResourceMentions(resources: readonly URI[]): Promise<void> {
		this.ensureInputEditor();
		await this.mentionController?.addResourceMentions(resources);
		this.inputEditor?.focus();
	}

	/** A context chip (a part of Volt from the Playground devtools): shows `label`, sends `value`. */
	addContextMention(label: string, value: string): boolean {
		this.ensureInputEditor();
		const added = !!this.mentionController?.addBrowserMention(label, value);
		this.inputEditor?.focus();
		return added;
	}

	private ensureInputEditor(): void {
		if (this.inputEditor) {
			return;
		}

		const widgetOptions = getSimpleCodeEditorWidgetOptions();
		widgetOptions.contextKeyValues = { [CONTEXT_IN_AGENT_INPUT.key]: true };
		widgetOptions.contributions = [
			...(widgetOptions.contributions ?? []),
			// Ghost text: Volt predicts the rest of the message as it is typed.
			...EditorExtensionsRegistry.getSomeEditorContributions([DropIntoEditorController.ID, InlineCompletionsController.ID]),
		];
		this.inputEditor = this.editorDisposables.add(this.instantiationService.createInstance(
			CodeEditorWidget,
			this.monacoHost,
			this.getAgentInputEditorOptions(),
			widgetOptions
		));

		const modelUri = URI.from({ scheme: 'volt-agent-input', path: `input-${this.sessionKey}-${Date.now()}` });
		this.inputModel = this.modelService.createModel('', null, modelUri, true);
		this.inputEditor.setModel(this.inputModel);
		this.caretRest = this.editorDisposables.add(new AgentCaretRest(this.inputEditor, () => this.getWorkbenchEditorOptions().cursorBlinking));
		this.editorDisposables.add(registerComposerContext(modelUri, () => this.composerPredictionContext()));
		this.mentionController = this.editorDisposables.add(this.instantiationService.createInstance(AgentMentionController, this.inputEditor));
		this.mentionController.setHost(this.mentionHost(this.inputBox));
		this.composerLists = this.editorDisposables.add(new AgentComposerLists(this.inputEditor));
		this.mentionController.bindImageStrip(this.inputBox, this.monacoHost);
		this.editorDisposables.add(this.mentionController.onDidChangeMedia(() => {
			this.layoutInputEditor();
			this.updateSendButton();
		}));

		this.editorDisposables.add(this.inputEditor.onDidFocusEditorText(() => {
			this.inputBox.classList.add('focused');
			// Focus means a message is coming: start a CLI agent now so the first send skips its cold start.
			// A switch focuses the composer too; then the open timer decides (see schedulePrewarm).
			// Not the focus a window gives its restored chat at launch: nobody picked that chat yet.
			if (!this.focusingForSwitch && hasUserInput(getWindow(this.inputBox))) {
				this.prewarmAgent();
			}
		}));
		this.editorDisposables.add(this.inputEditor.onDidBlurEditorText(() => this.inputBox.classList.remove('focused')));
		// The pointer reaching the composer comes before the click into it: a short-lived warm starts here.
		this.editorDisposables.add(addDisposableListener(this.inputBox, 'pointerenter', () => this.prewarmOnIntent()));
		this.editorDisposables.add(this.inputEditor.onDidChangeModelContent(e => {
			// A key typed (or a paste): not a send clearing the composer or a draft put back (setValue),
			// whose frame should show the thread's change with it.
			if (!e.isFlush) {
				this.inputFirst.noteKey();
			}
			// The draft is read once for everything below: each read builds the whole text again.
			const draft = this.inputModel?.getValue() ?? '';
			// Typing is the surest sign a message is coming: make sure an agent is (still) warm. Asked
			// for once this key is on screen, not in its task: the ask reads the chat's git status and
			// its MCP approvals and calls the runtime, which in a window on the agent server are calls
			// set up and encoded while the key waits to be drawn.
			if (draft && Date.now() - this.prewarmedAt > PREWARM_ON_TYPE_MS && !this.isStreaming()) {
				this.prewarmedAt = Date.now();
				this.schedulePrewarm(PREWARM_AFTER_KEY_MS);
			}
			// A taller or shorter draft lays the composer out from onDidContentSizeChange below. A key that
			// changes neither the height nor the draft's shape changes nothing to lay out: the full pass (two
			// editor layouts and the reads around them) cost about 19 ms of every keystroke.
			if (composerDraftShape(draft) !== this.composerLaidOutShape) {
				this.layoutInputEditor();
			}
			// The placeholder reads the draft as empty or not, the send button as blank or not. A key
			// that changes neither leaves both as they are: drawing them again (the queue's state, the
			// browser comments, a context key, the mic's tooltip) was work on every key typed.
			const fill: ComposerFill = !draft ? 'empty' : draft.trim() ? 'text' : 'blank';
			if (e.isFlush || fill !== this.composerFill || this.nextPrompt) {
				this.composerFill = fill;
				this.updateInputPlaceholder();
				this.updateSendButton();
			}
			this.syncUnsavedState();
			this.refreshContextUsageForDraft();
			if (!e.isFlush) {
				this.revealInputCaret();
			}
		}));
		this.editorDisposables.add(this.inputEditor.onDidContentSizeChange(e => {
			if (e.contentHeightChanged) {
				this.layoutInputEditor();
				this.revealInputCaret();
			}
		}));
		this.editorDisposables.add(this.inputEditor.onKeyUp(e => {
			if (e.keyCode === KeyCode.Space || e.keyCode === KeyCode.Meta || e.keyCode === KeyCode.Ctrl || e.keyCode === KeyCode.Shift) {
				this.voiceDictation.endHold();
			}
		}));
		this.editorDisposables.add(this.inputEditor.onKeyDown(e => {
			// The @ panel already used this key (picked a row, moved the selection).
			if (e.browserEvent.defaultPrevented) {
				return;
			}
			if (isUnmodifiedEnter(e)) {
				if (e.shiftKey) {
					if (this.composerLists?.tryHandleEnter()) {
						e.preventDefault();
						e.stopPropagation();
					}
					return;
				}
				if (this.mentionController?.isMenuOpen) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				if (this.composerCanSend()) {
					this.send();
				}
				return;
			}
			if (e.keyCode === KeyCode.KeyF && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
				e.preventDefault();
				this.revealFind();
				return;
			}
			if (isAgentPaletteKey(e.browserEvent)) {
				// The composer has no use for the editor's Cmd+K chords; the chat's own commands take it.
				e.preventDefault();
				e.stopPropagation();
				this.showAgentCommands();
				return;
			}
			if (e.keyCode === KeyCode.KeyL && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				void this.commandService.executeCommand(OPEN_AGENT_SIDE_PANEL_COMMAND_ID);
				return;
			}
			if (e.keyCode === KeyCode.Tab && !e.altKey && !e.metaKey && !e.ctrlKey) {
				if (this.mentionController?.isMenuOpen) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				// Tab takes the suggested next message or a predicted continuation when one shows; otherwise it switches to Plan.
				if (!e.shiftKey && (this.acceptNextPrompt() || (this.inputEditor && acceptGhostText(this.inputEditor)))) {
					return;
				}
				this.togglePlan();
				return;
			}
			if (e.keyCode === KeyCode.Slash && (e.metaKey || e.ctrlKey) && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				if (e.shiftKey) {
					this.cycleEffort();
				} else {
					this.tooltip.hide();
					this.showModelDropdown();
				}
				return;
			}
			if ((e.keyCode === KeyCode.UpArrow || e.keyCode === KeyCode.DownArrow) && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
				const recalled = this.promptToRecall(e.keyCode === KeyCode.UpArrow);
				if (recalled) {
					// Consume the key before the text changes: setting it re-delivers the key to later listeners.
					e.preventDefault();
					e.stopPropagation();
					this.setComposerContent(recalled.text, recalled.mentions);
				}
				return;
			}
			if (e.keyCode === KeyCode.Escape && this.nextPrompt && !this.hasDraft()) {
				e.preventDefault();
				e.stopPropagation();
				this.clearNextPrompt();
				return;
			}
			if (e.keyCode === KeyCode.Escape && this.voiceDictation.active) {
				e.preventDefault();
				e.stopPropagation();
				this.voiceDictation.cancel();
				return;
			}
			if (e.keyCode === KeyCode.Space && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				this.voiceDictation.beginHold();
				return;
			}
			if (e.keyCode === KeyCode.Escape && this.editingUserIndex !== undefined) {
				e.preventDefault();
				e.stopPropagation();
				this.cancelUserEdit();
				return;
			}
			if (e.keyCode === KeyCode.Escape && this.editingQueueHere) {
				e.preventDefault();
				e.stopPropagation();
				this.cancelQueueEdit();
				return;
			}
			if (e.keyCode === KeyCode.Enter && (e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey) {
				// Cmd+Alt+Enter: send, leave this chat working in the background, and start a new one (T3).
				e.preventDefault();
				e.stopPropagation();
				this.sendAndStartNewChat();
				return;
			}
			if (e.keyCode === KeyCode.Enter && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				if (this.composerCanSend()) {
					// Enter queues behind a running agent; Cmd+Enter sends now (steers or interrupts it).
					this.sendComposerNow();
				}
			}
		}));
		this.updateComposerEditorOptions();
		this.updateInputPlaceholder();
	}

	/**
	 * The prompt Arrow Up/Down puts in the composer, or undefined to let the key move the caret. Up
	 * starts from an empty composer or the very start of the text; while a recalled prompt is untouched,
	 * Up on its first line goes older and Down on its last line goes newer, then back to the draft.
	 */
	private promptToRecall(up: boolean): IAgentPromptHistoryEntry | undefined {
		const editor = this.inputEditor;
		const model = this.inputModel;
		if (!editor || !model || this.editingQueueHere || this.mentionController?.isMenuOpen || !this.promptHistoryEnabled()) {
			return undefined;
		}
		const selection = editor.getSelection();
		if (!selection?.isEmpty()) {
			return undefined;
		}
		const text = model.getValue();
		const browsing = this.promptHistory.isBrowsing(text);
		if (!up) {
			return browsing && selection.startLineNumber === model.getLineCount() ? this.promptHistory.newer(text) : undefined;
		}
		if (selection.startLineNumber !== 1 || !(browsing || !text || selection.startColumn === 1)) {
			return undefined;
		}
		return this.promptHistory.older(
			{ text, mentions: cloneDisplayMentions(this.mentionController?.displayMentions() ?? []) },
			() => this.promptHistoryEntries(),
		);
	}

	/**
	 * What the composer's ghost text knows about this chat: its last messages, the prompts sent
	 * before, and the names in play. Read on each keystroke, so the stored prompts are cached.
	 */
	private composerPredictionContext(): IComposerPredictionContext {
		const transcript: string[] = [];
		const names = new Set<string>();
		const activity: string[] = [];
		for (const message of this.messages.slice(-8)) {
			if (message.kind === 'user') {
				transcript.push(`User: ${clipForPrediction(message.text, 400)}`);
				for (const mention of message.mentions ?? []) {
					names.add(mention.label);
				}
				continue;
			}
			// A streaming reply has no text yet: its segments are read only as far as the cut needs.
			const text = message.text ? clipForPrediction(message.text, 600) : clipPiecesForPrediction(predictionTextPieces(message.segments), 600);
			if (text) {
				transcript.push(`Agent: ${text}`);
			}
			for (const path of message.changes ?? []) {
				names.add(basename(path));
			}
			activity.push(...predictionActivity(message.segments));
		}
		const folder = this.workspaceContextService.getWorkspace().folders[0];
		if (folder) {
			names.add(folder.name);
		}
		const now = Date.now();
		if (!this.predictionPrompts || now - this.predictionPrompts.at > PREDICTION_PROMPTS_TTL_MS) {
			this.predictionPrompts = { at: now, prompts: this.promptHistoryEntries().map(entry => entry.text) };
		}
		// The last reply's activity matters most; older lines only while there is room.
		return { transcript, prompts: this.predictionPrompts.prompts, vocabulary: [...names], activity: activity.slice(-8) };
	}

	/** This chat's prompts, newest first, then prompts sent from other chats. */
	private promptHistoryEntries(): IAgentPromptHistoryEntry[] {
		const own: IAgentPromptHistoryEntry[] = [];
		for (let i = this.messages.length - 1; i >= 0; i--) {
			const message = this.messages[i];
			if (message.kind === 'user') {
				own.push({ text: message.text, mentions: message.mentions });
			}
		}
		return [...own, ...readStoredPrompts(this.storageService)];
	}

	private promptHistoryEnabled(): boolean {
		return this.configurationService.getValue<boolean>(AGENT_PROMPT_HISTORY_SETTING) !== false;
	}

	private rememberSentPrompt(agentText: string, display: IAgentPromptDisplay | undefined): void {
		this.promptHistory.reset();
		this.predictionPrompts = undefined;
		if (this.promptHistoryEnabled()) {
			rememberPrompt(this.storageService, { text: display?.text.trim() || agentText, mentions: display?.mentions });
		}
	}

	submitComposer(): void {
		if (this.editingUserIndex !== undefined && this.editEditor?.hasTextFocus()) {
			if (this.editMentionController?.isMenuOpen) {
				return;
			}
			this.sendUserEdit();
			return;
		}
		if (this.mentionController?.isMenuOpen) {
			return;
		}
		if (!this.composerCanSend()) {
			return;
		}
		this.send();
	}

	private send(): void {
		this.followSwitch?.();
		if (this.questionTray?.active) {
			// Enter answers the question on screen; the composer text rides along as extra details.
			this.questionTray.advance();
			return;
		}
		if (this.submitting || !this.composerCanSend() || this.isReadOnlyTaskChat()) {
			return;
		}
		// A side chat with no project of its own sends in its parent's project, not a new scratch folder.
		this.surfaceHost.ensureSideChatProject();
		if (this.voiceDictation?.active) {
			this.sendAfterDictation();
			return;
		}
		// A video just attached is still being cut into stills; send once they are ready.
		const media = this.mentionController?.whenMediaReady();
		if (media) {
			this.submitting = true;
			void media.finally(() => {
				this.submitting = false;
				this.send();
			});
			return;
		}
		// A chat on its first screen sends once its transcript is read (the send goes after the real last turn).
		const loading = this.firstScreenLoad;
		if (loading) {
			this.submitting = true;
			void loading.finally(() => {
				if (this.firstScreenLoad === loading) {
					this.firstScreenLoad = undefined;
				}
				this.submitting = false;
				this.send();
			});
			return;
		}
		if (this.startInScratchFolder()) {
			return;
		}
		this.submitting = true;
		try {
			this.doSend();
		} finally {
			this.submitting = false;
		}
	}

	/**
	 * Sending ends a dictation: the mic stops at once, the recognizer's last words land in the draft
	 * (cancelling the partial instead would drop them, and everything from an engine with no partials),
	 * and then the draft goes out once. Sends in the meantime are ignored. Escape while it waits, or a
	 * transcript that failed with nothing heard, keeps the draft unsent; so does switching chats.
	 */
	private sendAfterDictation(): void {
		const sessionKey = this.sessionKey;
		this.submitting = true;
		void this.voiceDictation.finishForSend().then(sent => {
			this.submitting = false;
			if (sent && this.sessionKey === sessionKey && !this.voiceDictation.active && !this._store.isDisposed) {
				this.send();
			}
		});
	}

	/** Why this composer cannot send one prompt to several models now; undefined when it can. */
	private runGroupUnavailableReason(): string | undefined {
		if (!this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentRunGroupService))) {
			return localize('voltAgent.multiDesktop', "Comparing models needs the desktop app.");
		}
		if (this.isSubagentChat() || this.messages.length) {
			return localize('voltAgent.multiNewChat', "Compare models from a new chat: each model gets its own chat and worktree.");
		}
		const project = this.sessionContext.activeProject;
		if (!project || project.root.scheme !== 'file') {
			return localize('voltAgent.multiNoProject', "Open a git project to compare models: each one runs in its own worktree.");
		}
		return undefined;
	}

	/**
	 * Sends the prompt to every picked model: after a cost and usage-limit check, the run group
	 * service makes a chat, a branch and a worktree per model and starts them all through the
	 * orchestrator. The composer clears once the group exists, and the compare view opens.
	 */
	private async startRunGroup(text: string, display: IAgentPromptDisplay | undefined): Promise<void> {
		if (this.startingRunGroup) {
			return;
		}
		const [service, notifications] = this.instantiationService.invokeFunction(accessor => [accessor.getIfExists(IAgentRunGroupService), accessor.get(INotificationService)] as const);
		const reason = this.runGroupUnavailableReason();
		const project = this.sessionContext.activeProject;
		if (reason || !service || !project) {
			notifications.info(reason ?? localize('voltAgent.multiNoProject', "Open a git project to compare models: each one runs in its own worktree."));
			return;
		}
		const models: IRunGroupModel[] = (this.modelPicker.multiModels() ?? []).map(model => ({
			ref: model.ref,
			label: [this.modelPicker.modelProviderLabel(model), splitModelDisplayName(model.name).name].filter(Boolean).join(' '),
			family: model.family,
			options: this.runtime.getModelOptions(model.ref),
		}));
		const check = validateRunSelection(models);
		if (!check.ok) {
			notifications.info(check.reason ?? '');
			this.showModelDropdown();
			return;
		}
		this.startingRunGroup = true;
		try {
			const estimate = await raceTimeout(service.estimate(models), 3000);
			if (estimate?.warnings.length) {
				const { confirmed } = await this.dialogService.confirm({
					type: 'warning',
					message: localize('voltAgent.multiWarn', "Start {0} runs at once?", models.length),
					detail: [
						...estimate.warnings.map(warning => warning.message),
						estimate.unknown.length ? localize('voltAgent.multiUnknownCost', "No cost history for {0}.", estimate.unknown.join(', ')) : '',
					].filter(Boolean).join('\n'),
					primaryButton: localize('voltAgent.multiStart', "Start {0} Runs", models.length),
				});
				if (!confirmed) {
					return;
				}
			}
			const target = this.landingChrome?.getWorktreeTarget();
			const baseRef = target?.kind === 'branch' ? target.name : undefined;
			const frozen = display ? await this.freezeDisplay(display) : undefined;
			const group = await service.start({
				prompt: { text, ...(frozen !== undefined ? { display: frozen } : {}), mode: this.currentMode },
				...(display ? { liveDisplay: display } : {}),
				models,
				repoRoot: project.root.fsPath,
				projectId: project.id,
				...(baseRef ? { baseRef } : {}),
			});
			this.rememberSentPrompt(text, display);
			this.modelPicker.rememberMulti();
			this.clearComposer();
			this.updateSendButton();
			await this.commandService.executeCommand(OPEN_RUN_GROUP_COMMAND_ID, group.id);
		} catch (err) {
			notifications.error(localize('voltAgent.multiFailed', "Could not start the runs: {0}", err instanceof Error ? err.message : String(err)));
		} finally {
			this.startingRunGroup = false;
		}
	}

	private browserComments(): IVoltBrowserComments {
		return this.instantiationService.invokeFunction(accessor => accessor.get(IVoltBrowserComments));
	}

	/** The browser comments ticked for this chat, put ahead of the message (they stay pinned, marked sent). */
	private takeBrowserComments(agentText: string, display: IAgentPromptDisplay | undefined): { agentText: string; display: IAgentPromptDisplay | undefined } {
		const message = this.browserComments().take({ sessionId: this.sessionId });
		if (!message) {
			return { agentText, display };
		}
		const typed = display?.text ?? this.inputModel?.getValue() ?? '';
		return {
			agentText: agentText ? `${message.agentText}\n\n${agentText}` : message.agentText,
			display: { text: typed.trim() ? `${message.displayText}\n${typed}` : message.displayText, mentions: [...message.mentions, ...display?.mentions ?? []] },
		};
	}

	/** What the composer holds: the text the agent reads, and what the bubble shows. */
	private readComposer(): { agentText: string; display: IAgentPromptDisplay | undefined } {
		const displayText = this.inputModel?.getValue() ?? '';
		const mentions = this.mentionController?.displayMentions() ?? [];
		const agentText = (this.mentionController?.serialize() || displayText).trim();
		return { agentText, display: mentions.length ? { text: displayText, mentions } : undefined };
	}

	/**
	 * "Run it on iOS": the agent hears that the user is picking the device, and Volt shows its
	 * device picker as the turn starts. Not when the prompt already names a device (`/device`).
	 */
	private withDevicePick(agentText: string, display: IAgentPromptDisplay | undefined, typed: string): { agentText: string; display: IAgentPromptDisplay | undefined } {
		const platforms = runDeviceIntent(typed);
		const runService = platforms && !agentText.includes('<attached_device') ? this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentRunService)) : undefined;
		if (!platforms || !runService) {
			return { agentText, display };
		}
		const sessionId = this.sessionKey;
		// After this keystroke, so Enter does not accept the picker's first row.
		setTimeout(() => void runService.pickChatDevice(sessionId, platforms), 0);
		// The bubble shows what was typed, not the note.
		return { agentText: `${agentText}\n\n${RUN_DEVICE_PICK_NOTE}`, display: display ?? { text: typed } };
	}

	private doSend(): void {
		let { agentText, display } = this.readComposer();
		if (agentText && !this.editingQueueHere) {
			({ agentText, display } = this.withDevicePick(agentText, display, this.inputModel?.getValue() ?? ''));
		}
		if (this.editingQueueHere) {
			// The composer holds a queued prompt being edited: Enter saves it back into the queue.
			if (agentText) {
				this.commitQueueEdit(agentText, display);
			} else {
				this.cancelQueueEdit();
			}
			return;
		}
		if (agentText) {
			// Over the chat's budget: the message waits in the composer until the user answers.
			const chatId = this.sessionKey;
			if (this.chatBudget.holdSend(chatId, this.contextUsageView?.chatSpend(), () => chatId === this.sessionKey && this.doSend())) {
				return;
			}
		}
		if (this.editingUserIndex !== undefined && agentText) {
			this.cancelUserEdit(false);
		}
		// Comments left in this chat's browser tab go with the message, ahead of what was typed.
		const comments = this.browserComments().pending({ sessionId: this.sessionId }).length > 0;
		const picked = this.multitaskPick;
		if (picked) {
			// Start Multitasking is on: Send starts the ticked queued messages, each as its own agent.
			// Typed words still go to this chat as usual.
			this.composerQueue?.stopPicking();
			if (picked.length) {
				this.startMultitasking(picked);
			}
			if (!agentText && !comments) {
				return;
			}
		}
		const withComments = () => ({ agentText, display } = this.takeBrowserComments(agentText, display));
		if ((agentText || comments) && this.modelPicker.isMulti() && !this.messages.length && !this.isStreaming()) {
			// Several models picked: one chat and one worktree per model, grouped for comparison.
			withComments();
			void this.startRunGroup(agentText, display);
			return;
		}
		if (agentText) {
			this.rememberSentPrompt(agentText, display);
		}
		const cloning = this.cloningProject();
		if (this.isStreaming() || cloning) {
			if (cloning) {
				// The prompt runs as soon as the files are there.
				void this.orchestrator.dispatch({ type: 'thread.block', threadId: this.sessionKey, reason: 'cloning' });
				this.waitForClone(cloning.id);
			}
			if (agentText || comments) {
				withComments();
				this.enqueuePrompt(agentText, display);
			}
			return;
		}
		if (!agentText && !comments) {
			return;
		}
		if (!this.messages.length && this.landingChrome?.worktreeNeedsCommit()) {
			// The first send would fail to make the worktree: the prompt stays in the composer.
			void this.landingChrome.confirmWorktreeReady().then(ready => {
				if (ready) {
					this.send();
				}
			});
			return;
		}
		if (!this.messages.length) {
			this.adoptVisibleProject();
			// The new chat's background picture fades as the conversation starts, instead of cutting out.
			this.container.classList.add('backdrop-animate');
			this.backdropFade.value = disposableTimeout(() => this.container.classList.remove('backdrop-animate'), CHAT_BACKDROP_FADE_MS);
		}
		withComments();
		this._onDidComposerSend.fire();
		if (this.compactOffered() && this.compactFirstArmed() && !isCompactCommand(agentText)) {
			// "Compact first": the compaction is its own turn, and the prompt queues behind it.
			this.compactFirst = undefined;
			this.compactRequested = true;
			this.compactRequestTimeout.value = disposableTimeout(() => {
				this.compactRequested = false;
				this.syncCompactChip();
			}, 30_000);
			this.syncCompactChip();
			void this.submitToOrchestrator('/compact', undefined, this.currentMode, 'queue');
		}
		this.dispatchPrompt(agentText, display);
	}

	/**
	 * Sends the prompt like Enter, then opens a new chat in the same project once the composer has
	 * taken the text (a send can wait for a video's stills or a scratch folder first).
	 */
	private sendAndStartNewChat(): void {
		const model = this.inputModel;
		if (!model || !this.composerCanSend() || this.questionTray?.active || this.editingQueueHere || this.editingUserIndex !== undefined) {
			return;
		}
		this.send();
		const open = () => void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
		if (model.isDisposed() || !model.getValue().trim()) {
			open();
			return;
		}
		const store = new DisposableStore();
		const done = (opened: boolean) => {
			store.dispose();
			if (opened) {
				open();
			}
		};
		store.add(model.onDidChangeContent(() => {
			if (!model.getValue().trim()) {
				done(true);
			}
		}));
		store.add(disposableTimeout(() => done(false), 15_000));
		this.editorDisposables.add(store);
	}

	/**
	 * Cmd+Enter while the agent runs: Cursor's "Steer" when the agent takes messages between steps
	 * (native models read them from their inbox without stopping), else "Send now", which stops the
	 * agent and sends this prompt first. Idle, it is a normal send.
	 */
	private sendComposerNow(): void {
		if (!this.isStreaming() || this.editingQueueHere || this.questionTray?.active || this.cloningProject()) {
			this.send();
			return;
		}
		const { agentText, display } = this.readComposer();
		if (!agentText) {
			return;
		}
		if (this.editingUserIndex !== undefined) {
			this.cancelUserEdit(false);
		}
		this.rememberSentPrompt(agentText, display);
		this.clearComposer();
		this.updateSendButton();
		this.deliverNow({ id: this.nextQueueId(), text: agentText, display, mode: this.currentMode });
	}

	/** The first prompt runs in the project the composer shows, not one a restored chat was bound to before. */
	private adoptVisibleProject(): void {
		const project = this.sessionContext.activeProject;
		if (!project || !(this.input instanceof AgentEditorInput) || this.input.messages.length) {
			return;
		}
		const [workspace] = this.instantiationService.invokeFunction(accessor => [accessor.get(IAgentWorkspaceService)] as const);
		adoptProjectForUnstartedSession(this.sessionContext, workspace, this.history, this.input.sessionId, project);
	}

	/** Sends `text` as the next user message, or queues it behind the running turn. */
	private enqueueOrSendText(text: string, display?: IAgentPromptDisplay): void {
		if (this.isStreaming() || this.cloningProject()) {
			this.enqueuePrompt(text, display, false);
			return;
		}
		this.dispatchPrompt(text, display);
	}

	/** Build on a plan card: Agent mode, with the plan's text in the prompt (Cursor attaches the plan file). */
	private buildCreatedPlan(plan: IPlanBlock): void {
		this.setMode('Agent');
		const prompt = createdPlanPrompt(plan);
		this.enqueueOrSendText(prompt.text, { text: prompt.display });
	}

	/** Approve a plan in its own worktree chat: it forks from the plan's reply, starts in Agent mode on the composer's model, with the plan as its prompt. */
	private buildPlanInWorktree(plan: IPlanBlock, turnId: string | undefined): void {
		const prompt = createdPlanPrompt(plan);
		// The model the composer shows now runs the worktree chat, so the user can pick another model before approving.
		const selected = this.selectedModel();
		const model = selected ? { ref: selected.ref, label: selected.name } : undefined;
		this.forkService.forkChat(this.sessionKey, { throughTurnId: turnId, workspace: 'worktree', mode: 'Agent', message: prompt.text, open: true, ...(model ? { model } : {}) })
			.catch(err => this.notificationService.error(localize('voltAgent.planWorktreeFailed', "Could not start the worktree chat: {0}", err instanceof Error ? err.message : String(err))));
	}

	/** Whether this pane shows chat `sessionId`. */
	showsSession(sessionId: string): boolean {
		return this.input instanceof AgentEditorInput && (this.input.sessionId === sessionId || this.sessionKey === sessionId);
	}

	/**
	 * A plan edited in Notes: the plan card takes the note's Markdown, and with `approve` the plan is
	 * built as Approve & implement does. False when this chat has no such plan.
	 */
	applyPlanNote(planId: string, markdown: string, approve: boolean): boolean {
		for (const message of this.messages) {
			if (message.kind !== 'agent') {
				continue;
			}
			for (const segment of message.segments) {
				if (segment.kind !== 'block' || segment.block.type !== 'plan' || (segment.block.callId !== planId && segment.block.id !== planId)) {
					continue;
				}
				const plan = segment.block;
				// The note starts with the plan's name as its title; the card shows the name itself.
				const heading = /^#\s+(.+)\n+/.exec(markdown);
				const body = (heading && plan.name && heading[1].trim() === plan.name.trim() ? markdown.slice(heading[0].length) : markdown).trim();
				if (body && body !== plan.markdown) {
					plan.markdown = body;
					this.recordReply(message, true, 'done');
					this.renderThread();
				}
				if (approve) {
					this.buildCreatedPlan(plan);
				}
				return true;
			}
		}
		return false;
	}

	/** Plan mode again, with the composer ready for the feedback; the agent answers with a new propose_plan. */
	private revisePlan(plan: IPlanBlock): void {
		this.setMode('Plan');
		const about = plan.name ? localize('voltAgent.plan.reviseNamed', "the plan \"{0}\"", plan.name) : localize('voltAgent.plan.revisePlain', "the plan");
		const existing = (this.input instanceof AgentEditorInput ? this.input.draft ?? '' : '').trim();
		const text = localize('voltAgent.plan.reviseDraft', "Revise {0}: ", about);
		this.prefillDraft(existing ? `${existing}\n\n${text}` : text);
	}

	/** Writes the plan under `.volt/plans` in the chat's folder and resolves to its path, relative to that folder. */
	private async savePlanDocument(plan: IPlanBlock): Promise<string | undefined> {
		const root = this.surfaceHost.executionRoot();
		if (!root) {
			return undefined;
		}
		const folder = joinPath(root, PLANS_FOLDER);
		const taken = new Set(await this.fileService.resolve(folder).then(stat => (stat.children ?? []).map(child => child.name), () => [] as string[]));
		const name = planFileName(plan.name, taken);
		await this.fileService.writeFile(joinPath(folder, name), VSBuffer.fromString(planDocument({ title: plan.name, markdown: plan.markdown, openQuestions: plan.openQuestions ?? [] })));
		return `${PLANS_FOLDER}/${name}`;
	}

	private nextQueueId(): string {
		return `q-${Date.now()}-${generateUuid().slice(0, 8)}`;
	}

	/** `fromComposer`: the text came from the composer, which is cleared and keeps focus. */
	private enqueuePrompt(text: string, display?: IAgentPromptDisplay, fromComposer = true): void {
		const turnId = generateUuid();
		const queued = this.submitToOrchestrator(text, display, this.currentMode, 'queue', turnId);
		// Multitask mode means "run this beside the busy agent": the message starts now as its own
		// agent, as the queue's Start Multitasking would, instead of waiting in the queue.
		if (this.currentMode === 'Multitask' && !this.isMultitaskAgentChat() && !this.cloningProject()) {
			void queued.then(ok => ok ? this.orchestrator.multitaskQueue(this.sessionKey, [turnId]) : 0)
				.catch(err => this.logService.warn('[volt agent] could not start the message as a multitask agent', err));
		}
		if (fromComposer) {
			this.clearComposer();
		}
		this.updateInputPlaceholder();
		this.updateSendButton();
		this.syncQueueStack();
		this.persistInputState();
		if (fromComposer) {
			this.inputEditor?.focus();
		}
	}

	/** The run request for a prompt: the chosen model and options, the checkout, and the prompt's images. */
	/**
	 * The composer's model, options and checkout choice for a prompt. No image bytes: the prompt's
	 * images go with its display (uploaded once, after the pending turn is drawn), and encoding them
	 * here, twice per send, held Enter's task for a second with a dozen photos.
	 */
	private sendRequest(value: string, mode: string): IVoltSendRequest {
		const runOn = this.promptRunOn();
		return {
			text: value,
			mode: normalizeVoltMode(mode) as VoltMode,
			providerRef: this.modelAuto ? undefined : (this.currentModel || undefined),
			options: this.modelAuto || !this.currentModel ? undefined : this.runtime.getModelOptions(this.currentModel),
			runOn,
			worktreeTarget: runOn === 'worktree' ? this.landingChrome?.getWorktreeTarget() : undefined,
		};
	}

	/** Where the next prompt runs. */
	private promptRunOn() {
		// A scratch folder is not a git repository, so it has no worktrees.
		const binding = this.sessionContext.bindingFor(this.sessionKey);
		const scratch = !!binding && !!this.sessionContext.getProject(binding.projectId)?.scratch;
		const location = scratch ? 'same-branch' : normalizeAgentRunOn(this.storageService.get(agentRunOnStorageKey(this.sessionContext.activeProject?.id), StorageScope.APPLICATION));
		// The project's location is where a new chat starts; a follow-up stays on the chat's own checkout.
		return runOnForPrompt(location, (this.orchestrator.getThread(this.sessionKey)?.turns ?? 0) > 0);
	}

	/**
	 * Cloud location: the prompt becomes a cloud task on the chosen runner (Auto: the least loaded
	 * one). It runs beside the chats and shows in the sidebar's Cloud group until it is applied.
	 */
	private async sendToCloud(value: string): Promise<boolean> {
		const binding = this.sessionContext.bindingFor(this.sessionKey);
		const project = (binding ? this.sessionContext.getProject(binding.projectId) : undefined) ?? this.sessionContext.activeProject;
		const selected = this.modelPicker.selectedModel();
		const model = this.runtime.listCatalog().find(item => item.ref === selected?.ref);
		const agent = cloudAgentForFamily(selected?.family);
		if (!project || project.scratch) {
			this.notificationService.error(localize('voltAgent.cloud.needsProject', "A cloud run needs a project folder."));
			return false;
		}
		if (!agent) {
			this.notificationService.error(localize('voltAgent.cloud.needsAgent', "Cloud runs use a Claude Code or Codex model. Pick one in the model picker."));
			return false;
		}
		const machine = normalizeCloudMachine(this.storageService.get(cloudMachineStorageKey(project.id), StorageScope.APPLICATION));
		try {
			const task = await this.cloudTasks.send({
				repoRoot: project.root.fsPath,
				prompt: value,
				title: value.split('\n')[0].slice(0, 120),
				agent,
				model: model?.id,
				...(machine !== CLOUD_AUTO ? { machineId: machine } : {}),
				chatId: this.sessionKey,
			});
			this.notificationService.info(localize('voltAgent.cloud.sent', "Sent to the cloud: {0}", task.title));
			return true;
		} catch (err) {
			this.notificationService.error(localize('voltAgent.cloud.sendFailed', "Could not start the cloud run: {0}", err instanceof Error ? err.message : String(err)));
			return false;
		}
	}

	/**
	 * Sends a prompt as the chat's next turn. The orchestrator owns the turn from here: it starts it
	 * now, or queues it behind the running one, and the session controller adds the messages when
	 * the turn starts (`turnStart`), whether or not this panel still shows the chat.
	 * `mode`: the mode the prompt was written in (a queued or retried prompt), else the composer's.
	 */
	private dispatchPrompt(value: string, display?: IAgentPromptDisplay, mode = this.currentMode): void {
		this.thinkingStore.clear();
		this.clearComposer();
		this.updateSendButton();
		this.stickToBottom = true;
		this.inputEditor?.focus();
		this.submitToOrchestrator(value, display, mode, 'auto');
	}

	/** Whether the chat's agent offers `/compact`, and why it cannot run right now. */
	private compactState(): IAgentCompactState | undefined {
		if (!this.compactPlan() || this.isReadOnlyTaskChat()) {
			return undefined;
		}
		if (this.compactionRunning()) {
			return { running: true, blockedReason: localize('voltAgent.compactRunning', "The agent is compacting the conversation") };
		}
		return this.isStreaming() || this.cloningProject()
			? { blockedReason: localize('voltAgent.compactBusy', "Compacting is unavailable while the agent is working") }
			: {};
	}

	/** A compaction is under way in this chat (a `/compact` turn or the agent's own), or was just asked for. */
	private compactionRunning(): boolean {
		if (this.compactRequested) {
			return true;
		}
		const last = this.messages.at(-1);
		return last?.kind === 'agent' && !!last.activity?.streaming
			&& last.segments.some(segment => segment.kind === 'compaction' && segment.compaction.status === 'running');
	}

	/** The reply to the prompt at `index` shows a compaction (its divider stands in for the prompt). */
	private replyCompacts(index: number): boolean {
		const reply = this.messages[index + 1];
		return reply?.kind === 'agent' && reply.segments.some(segment => segment.kind === 'compaction');
	}

	/** The newest compaction in the chat. */
	private lastCompaction(): IAgentCompaction | undefined {
		for (let i = this.messages.length - 1; i >= 0; i--) {
			const message = this.messages[i];
			if (message.kind === 'agent') {
				const found = findLast(message.segments, segment => segment.kind === 'compaction');
				if (found?.kind === 'compaction') {
					return found.compaction;
				}
			}
		}
		return undefined;
	}

	/** How `/compact` would run for the composer's model: the agent's own, or Volt's handoff summary. */
	private compactPlan(): IVoltCompactionPlan | undefined {
		return this.runtime.compactionPlan(this.sessionKey, this.modelAuto ? undefined : (this.currentModel || undefined));
	}

	/** Whether the next send compacts first: the user's choice, else on for old, large chats (their cache has expired). */
	private compactFirstArmed(): boolean {
		return this.compactFirst ?? this.compactsBeforeSend('');
	}

	/** The chip offers "Compact first" now: the meter is past the threshold, or the chat is old and large. */
	private compactOffered(): boolean {
		const state = this.compactState();
		if (!state || state.blockedReason) {
			return false;
		}
		const threshold = this.configurationService.getValue<number>(COMPACT_CHIP_THRESHOLD_SETTING);
		const percent = typeof threshold === 'number' && threshold > 0 && threshold <= 100 ? threshold : COMPACT_CHIP_PERCENT;
		const plan = this.compactPlan();
		return shouldOfferCompactChip({ usedTokens: this.contextUsedTokens, percentFull: this.contextPercent, thresholdPercent: percent, compactedTokens: plan?.kind === 'handoff' ? plan.tokens : undefined })
			|| this.compactsBeforeSend('');
	}

	private toggleCompactFirst(): void {
		this.compactFirst = !this.compactFirstArmed();
		this.syncCompactChip();
	}

	/** The chip's hover: what compacting will do with this chat on this model. */
	private compactChipTooltip(armed: boolean, plan: IVoltCompactionPlan | undefined): string {
		const tokens = formatContextTokens(this.contextUsedTokens);
		const what = plan?.kind === 'handoff'
			? localize('voltAgent.compactFirst.handoff', "Volt condenses the {0}-token conversation to about {1} (recent turns verbatim, older turns summarized, tool calls as one-liners, edits as file paths) and starts a fresh {2} session with it. No model call.", tokens, formatContextTokens(plan.tokens ?? 0), plan.label ?? localize('voltAgent.compactFirst.agent', "agent"))
			: localize('voltAgent.compactFirst.native', "{0} summarizes the {1}-token conversation with its own /compact; your message then runs on the summary.", plan?.label ?? localize('voltAgent.compactFirst.theAgent', "The agent"), tokens);
		return armed
			? localize('voltAgent.compactFirst.armed', "Your next message compacts first. {0}\nClick to send with the full history.", what)
			: localize('voltAgent.compactFirst.offered', "The context is {0}% full. Click to compact before your next message: {1}", Math.round(this.contextPercent), what);
	}

	/**
	 * The Compact first chip: offered once the window is nearly full (a click arms it for the next
	 * send), the dots and the token count while a compaction runs, then the drop ("162K → 21K") for
	 * a moment.
	 */
	private syncCompactChip(): void {
		const chips = this.composerChips;
		if (!chips) {
			return;
		}
		if (this.compactionRunning()) {
			this.compactChipWasRunning = true;
			this.compactChipDone.clear();
			const pre = this.lastCompaction()?.preTokens ?? this.contextUsedTokens;
			chips.setCompactState('running', { ...(pre ? { count: formatContextTokens(pre) } : {}) });
			return;
		}
		if (this.compactChipWasRunning) {
			this.compactChipWasRunning = false;
			const last = this.lastCompaction();
			if (last?.status === 'completed') {
				const drop = last.preTokens && last.postTokens !== undefined ? `${formatContextTokens(last.preTokens)} → ${formatContextTokens(last.postTokens)}` : undefined;
				chips.setCompactState('done', { ...(drop ? { count: drop } : {}) });
				this.compactChipDone.value = disposableTimeout(() => {
					this.compactChipDone.clear();
					this.syncCompactChip();
				}, COMPACT_DONE_MS);
				return;
			}
		}
		if (this.compactChipDone.value) {
			return;
		}
		if (!this.compactOffered()) {
			chips.setCompactState('hidden');
			return;
		}
		const armed = this.compactFirstArmed();
		chips.setCompactState(armed ? 'armed' : 'offered', {
			...(this.contextUsedTokens ? { count: localize('voltAgent.compactFirst.count', "{0} tokens", formatContextTokens(this.contextUsedTokens)) } : {}),
			tooltip: this.compactChipTooltip(armed, this.compactPlan()),
		});
	}

	/** Forgets the last chat's compaction: the chip and meter describe the chat on screen. */
	private resetCompactChip(): void {
		this.compactRequested = false;
		this.compactRequestTimeout.clear();
		this.compactChipWasRunning = false;
		this.compactChipDone.clear();
		this.compactFirst = undefined;
	}

	/** T3's "Resume with less context": see `shouldCompactBeforeSend`. */
	private compactsBeforeSend(text: string): boolean {
		const last = findLast(this.messages, message => message.kind === 'agent');
		const state = this.compactState();
		return shouldCompactBeforeSend({
			enabled: this.configurationService.getValue<boolean>(COMPACT_OLD_THREADS_SETTING) === true,
			lastActivityAt: last?.kind === 'agent' ? last.endedAt ?? last.startedAt : undefined,
			usedTokens: last?.kind === 'agent' ? last.tokensUsed ?? ((last.tokensIn ?? 0) + (last.tokensCache ?? 0)) : undefined,
			now: Date.now(),
			canCompact: !!state && !state.blockedReason,
			text,
		});
	}

	/** Runs the agent's own `/compact` as the next turn. Unlike a send, the composer draft stays. */
	private compactContext(): void {
		const state = this.compactState();
		if (!state || state.blockedReason) {
			return;
		}
		// The chip turns into "Compacting context" now; the turn starts after the orchestrator and the checkpoint.
		const sessionKey = this.sessionKey;
		const settle = () => {
			if (this.compactRequested && this.sessionKey === sessionKey) {
				this.compactRequested = false;
				this.compactRequestTimeout.clear();
				this.syncCompactChip();
				this.refreshContextUsage();
			}
		};
		this.compactRequested = true;
		this.compactRequestTimeout.value = disposableTimeout(settle, 30_000);
		this.syncCompactChip();
		this.refreshContextUsage();
		this.thinkingStore.clear();
		this.stickToBottom = true;
		void this.submitToOrchestrator('/compact', undefined, this.currentMode, 'auto').then(accepted => {
			if (!accepted) {
				settle();
			}
		});
	}

	/** Hands a prompt to the orchestrator with the composer's model, options and checkout choice. Resolves whether it took it. */
	private submitToOrchestrator(value: string, display: IAgentPromptDisplay | undefined, mode: string, delivery: OrchDelivery, turnId = generateUuid()): Promise<boolean> {
		const request = this.sendRequest(value, mode);
		if (request.runOn === 'cloud') {
			return this.sendToCloud(value);
		}
		if (request.runOn === 'machine') {
			// The chat runs on the cloud machine, in a window connected to it (as a VS Code remote window).
			return this.commandService.executeCommand<boolean>(VOLT_CLOUD_RUN_PROMPT_COMMAND_ID, { chatId: this.sessionKey, prompt: value, target: this.landingChrome?.getMachineTarget() }).then(sent => !!sent, () => false);
		}
		const input = this.input instanceof AgentEditorInput ? this.input : undefined;
		const threadId = this.sessionKey;
		input?.recordMode(normalizeVoltMode(this.currentMode));
		stashTurnDisplay(turnId, display);
		// Sending to a settled or archived chat brings it back; until then it does not run.
		const broughtBack = this.threadLifecycle.bringBack(threadId);
		const source = this.nextPromptSource;
		this.nextPromptSource = undefined;
		// Only rules the user pinned themselves (the Pin a Rule command) go with the prompt. Sent even
		// when there are none, so a session that still holds earlier rules drops them.
		const pinned = this.pins.rules(threadId).map(rule => rule.text);
		const host: IAgentPromptHostOptions & Partial<IAgentThreadSourceHost> = {
			pinnedRules: pinned,
			...(request.runOn ? { runOn: request.runOn } : {}),
			...(request.worktreeTarget ? { worktreeTarget: request.worktreeTarget } : {}),
			...(source ? { fromThread: source } : {}),
		};
		const prompt: IOrchPrompt = {
			text: value,
			mode,
			...(request.providerRef ? { modelRef: request.providerRef } : {}),
			...(request.options ? { options: request.options } : {}),
			...(Object.keys(host).length ? { host } : {}),
		};
		// The prompt goes to the agent server before the pending turn is drawn: drawing it (and the
		// layout it forces) held the send back by a large part of Enter's task, and the server and the
		// agent waited for that. Only when nothing has to happen first: no earlier send still on its
		// way (prompts go out in order), no chat to bring back, no mentions to freeze.
		const sentAtOnce = !display && this.submitsInFlight === 0 && !needsBringBack(this.orchestrator.getThread(threadId)?.blocked, this.history.get(threadId))
			? this.orchestrator.submit(threadId, prompt, delivery, turnId)
			: undefined;
		sentAtOnce?.catch(() => undefined);
		// With attachments, the pending turn's live line reads "Uploading" while they are prepared.
		const uploadBytes = delivery !== 'queue' ? attachmentUploadBytes(display?.mentions) : 0;
		if (uploadBytes > 0) {
			this.beginUploadPhase(turnId, uploadBytes);
		}
		const pending = delivery !== 'queue' ? this.showPendingTurn(input, threadId, turnId, value, display, mode) : undefined;
		if (!pending) {
			this.endUploadPhase(turnId);
		}
		// The attachments are stored once the pending turn is on screen: storing them encodes each one
		// (megabytes of base64 per photo), and done first it kept the sent prompt off screen meanwhile.
		const frozen = display ? afterNextPaint(getWindow(this.container)).then(() => this.freezeDisplay(display)) : undefined;
		// The Agents list moves the chat to Working now, not after the agent server's answer.
		const turnsBeforeSend = pending ? this.history.get(threadId)?.turnCount ?? 0 : undefined;
		if (pending) {
			markAgentChatSending(threadId, display?.text ?? value);
		}
		let startedHere = false;
		// Until the orchestrator answers (a round trip to the agent server), the prompt shows where it is going.
		const shown = pending ? undefined : this.showPendingDelivery(threadId, turnId, display ? { ...prompt, display: { text: display.text } } : prompt, display, delivery);
		this.submitsInFlight++;
		const submitted = this.submitChain.then(async () => {
			await broughtBack;
			const result = await (sentAtOnce ?? this.orchestrator.submit(threadId, display ? { ...prompt, display: await frozen } : prompt, delivery, turnId));
			startedHere = result.outcome === 'started';
			const stopped = this.stoppedPendingTurns.has(turnId);
			this.handOverUploadPhase(turnId, startedHere);
			pending?.settle(startedHere);
			shown?.(result.outcome);
			if (result.outcome === 'rejected') {
				this.logService.warn(`[volt agent] the orchestrator did not take the prompt: ${result.reason ?? 'rejected'}`);
				if (!stopped) {
					this.returnUnsentPrompt(threadId, value, display, result.reason);
				}
				return false;
			}
			return true;
		}).catch(err => {
			// A failed send takes its "Uploading" line with it: the pending rows go, as for any send.
			const stopped = this.stoppedPendingTurns.has(turnId);
			this.endUploadPhase(turnId);
			pending?.settle(false);
			shown?.(undefined);
			this.logService.warn('[volt agent] sending the prompt failed', err);
			if (!stopped) {
				this.returnUnsentPrompt(threadId, value, display, err instanceof Error ? err.message : String(err));
			}
			return false;
		}).finally(() => {
			this.submitsInFlight--;
			if (turnsBeforeSend !== undefined) {
				this.settleSending(threadId, turnsBeforeSend, startedHere);
			}
		});
		this.submitChain = submitted.then(() => undefined);
		return submitted;
	}

	/**
	 * A prompt that did not go out is never lost without a word: it goes back into the composer
	 * (when the chat is still on screen and nothing was typed since) and a notification says why.
	 */
	private returnUnsentPrompt(threadId: string, value: string, display: IAgentPromptDisplay | undefined, reason: string | undefined): void {
		if (this._store.isDisposed) {
			return;
		}
		const model = this.inputModel;
		const restored = threadId === this.sessionKey && !!model && !model.isDisposed() && !model.getValue().trim();
		if (restored) {
			this.setComposerContent(display?.text ?? value, display?.mentions);
			this.layoutInputEditor();
		}
		const why = reason?.trim() || localize('voltAgent.sendFailed.unknown', "The agent server did not take it.");
		this.notificationService.warn(restored
			? localize('voltAgent.sendFailed.restored', "Your message was not sent: {0} It is back in the composer; send it again.", why)
			: localize('voltAgent.sendFailed', "Your message was not sent: {0}", why));
	}

	/**
	 * Ends a send's "sending" mark once the chat's record has the turn (the turn host records it after
	 * the orchestrator starts it), or at once when the prompt did not start.
	 */
	private settleSending(threadId: string, turnsBefore: number, started: boolean): void {
		const recorded = () => (this.history.get(threadId)?.turnCount ?? 0) > turnsBefore;
		if (!started || recorded()) {
			this.sendingWatches.deleteAndDispose(threadId);
			clearAgentChatSending(threadId);
			return;
		}
		const watch = new DisposableStore();
		const done = () => {
			this.sendingWatches.deleteAndDispose(threadId);
			clearAgentChatSending(threadId);
		};
		watch.add(this.history.onDidChange(() => recorded() && done()));
		watch.add(disposableTimeout(done, 30_000));
		watch.add(toDisposable(() => clearAgentChatSending(threadId)));
		this.sendingWatches.set(threadId, watch);
	}

	/**
	 * Shows a prompt where the orchestrator will put it, before it answers: a queue row (at the end,
	 * or first when Send now stops the agent for it), or a line in the running reply when the agent
	 * takes it mid-turn. The returned function hands over to the orchestrator's answer.
	 */
	private showPendingDelivery(threadId: string, turnId: string, prompt: IOrchPrompt, display: IAgentPromptDisplay | undefined, delivery: OrchDelivery): ((outcome: IOrchSubmitResult['outcome'] | undefined) => void) | undefined {
		const thread = this.orchestrator.getThread(threadId);
		const busy = !!thread?.active || threadId === this.sessionKey && this.isStreaming();
		const waits = !!thread?.blocked || !!thread?.moving;
		const settle = (undo: () => void) => () => {
			undo();
			if (this.queueOverlays.get(threadId)?.isEmpty) {
				this.queueOverlays.delete(threadId);
			}
			if (threadId === this.sessionKey) {
				this.syncQueueStack();
			}
		};
		if (delivery === 'queue' || waits || (delivery === 'auto' && busy)) {
			return settle(this.queueOverlay(threadId).add({ id: turnId, prompt, at: Date.now() }));
		}
		if (delivery !== 'now' || !busy) {
			return undefined;
		}
		const reply = threadId === this.sessionKey ? this.messages.at(-1) : undefined;
		if (this.canSteer() && reply?.kind === 'agent' && reply.activity?.streaming) {
			this.pendingSteers.set(turnId, {
				threadId,
				replyId: reply.id,
				text: display?.text.trim() || prompt.text,
				...(display?.text.trim() && display.mentions?.length ? { mentions: display.mentions } : {}),
				at: reply.segments.length,
			});
			this.scheduleThreadRender();
			this.beginTasksUpdate(threadId, turnId);
			// Steered: the line stays until the reply lists it (or the queue takes it back).
			return outcome => {
				if (outcome !== 'steered') {
					this.endTasksUpdate(turnId);
					if (this.pendingSteers.delete(turnId)) {
						this.scheduleThreadRender();
					}
				}
			};
		}
		return settle(this.queueOverlay(threadId).add({ id: turnId, prompt, at: Date.now() }, true));
	}

	/**
	 * The reply's steers, with the ones still on their way to it after them. A pending one goes once
	 * the reply lists it, the queue took it back (the agent refused it), or another reply runs.
	 */
	private shownSteers(message: IAgentAssistantMessage): IAgentAssistantMessage['steers'] {
		if (!this.pendingSteers.size || !message.activity?.streaming) {
			return message.steers;
		}
		const recorded = (message.steers ?? []).map(steer => steer.text);
		const queue = this.orchestrator.getThread(this.sessionKey)?.queue ?? [];
		const extra: NonNullable<IAgentAssistantMessage['steers']> = [];
		for (const [turnId, steer] of this.pendingSteers) {
			if (steer.threadId !== this.sessionKey) {
				continue;
			}
			const landed = recorded.indexOf(steer.text);
			if (landed >= 0 || steer.replyId !== message.id || queue.some(item => item.id === turnId)) {
				if (landed >= 0) {
					recorded.splice(landed, 1);
				}
				this.pendingSteers.delete(turnId);
				continue;
			}
			extra.push({ text: steer.text, at: Math.min(steer.at, message.segments.length), ...(steer.mentions ? { mentions: steer.mentions } : {}) });
		}
		return extra.length ? [...message.steers ?? [], ...extra] : message.steers;
	}

	/**
	 * Shows a prompt sent to an idle chat as its turn at once ({@link IAgentSessionControl.showPendingTurn}),
	 * instead of after the orchestrator's write, the chat load and the checkpoint. `settle` says
	 * whether the orchestrator started it: if not, the rows go; if so, they stay until the turn host
	 * adopts them, or go when the turn ends before it did (stopped, or it could not start).
	 */
	/** `fromQueue`: a queued prompt sent now, which starts on an idle chat whatever else waits in its queue. */
	private showPendingTurn(input: AgentEditorInput | undefined, threadId: string, turnId: string, text: string, display: IAgentPromptDisplay | undefined, mode: string, fromQueue = false): { settle(started: boolean): void } | undefined {
		const controller = input?.controller;
		const thread = this.orchestrator.getThread(threadId);
		if (!controller?.showPendingTurn || thread?.active || (!fromQueue && (thread?.queue.length || thread?.pause)) || thread?.moving || thread?.blocked) {
			return undefined;
		}
		controller.showPendingTurn({ turnId, text, ...(display ? { display } : {}), mode });
		const watch = new DisposableStore();
		this.pendingTurnWatches.set(turnId, watch);
		const drop = () => {
			this.pendingTurnWatches.deleteAndDispose(turnId);
			controller.dropPendingTurn?.(turnId);
		};
		return {
			settle: started => {
				if (this.stoppedPendingTurns.delete(turnId)) {
					drop();
					if (started) {
						void this.orchestrator.cancel(threadId, { cascade: 'turn' });
					}
					return;
				}
				if (!started || this.orchestrator.getThread(threadId)?.active?.id !== turnId) {
					drop();
					return;
				}
				// Adopted by `beginTurn` once the turn host runs: dropping an adopted turn does nothing.
				watch.add(this.orchestrator.onDidChange(change => {
					if (change.threads.includes(threadId) && this.orchestrator.getThread(threadId)?.active?.id !== turnId) {
						drop();
					}
				}));
				watch.add(disposableTimeout(drop, 10 * 60_000));
			},
		};
	}

	/** The display as history stores it (attachments by reference), so a queued prompt survives a restart. */
	private freezeDisplay(display: IAgentPromptDisplay | undefined): Promise<unknown> {
		if (!display) {
			return Promise.resolve(undefined);
		}
		this.displayCodec ??= new AgentHistoryCodec(this.history);
		return this.displayCodec.freezeMentions(display.mentions).then(mentions => ({ text: display.text, ...(mentions?.length ? { mentions } : {}) }), () => ({ text: display.text }));
	}

	/** A queued prompt's display with live mentions, for editing it in the composer. */
	private async thawQueuedDisplay(item: IOrchQueueItem): Promise<IAgentPromptDisplay | undefined> {
		const stored = item.prompt.display as { text?: unknown; mentions?: unknown } | undefined;
		if (!stored || typeof stored.text !== 'string') {
			return undefined;
		}
		this.displayCodec ??= new AgentHistoryCodec(this.history);
		const mentions = await this.displayCodec.thawMentions(stored.mentions).catch(() => undefined);
		return { text: stored.text, ...(mentions?.length ? { mentions } : {}) };
	}

	/** Prompts queued before the orchestrator owned queues (saved with the draft) move into it once. */
	private migrateDraftQueue(input: AgentEditorInput): void {
		const legacy = Array.isArray(input.promptQueue) ? input.promptQueue.slice() : [];
		if (!legacy.length) {
			return;
		}
		input.promptQueue = [];
		input.scheduleDraftSave();
		for (const item of legacy) {
			this.submitToOrchestrator(item.text, item.display, item.mode ?? this.currentMode, 'queue', item.id);
		}
	}

	/**
	 * In an agent's chat: "Multitask · <model> · Running 5m 31s · Send follow-ups here · Stop · Open
	 * parent" (T3). A subagent's chat is read only: no composer, no edits, its rounds come from the
	 * agent that delegated it. A multitask agent's keeps the composer: a message is another round of
	 * its task (it waits for the running one, or steers it), and the new report goes to the parent.
	 */
	private renderSubagentBar(): void {
		if (!this.subagentBar) {
			return;
		}
		const thread = this.orchestrator.getThread(this.sessionKey);
		const task = this.ownTask();
		// A harness subagent's chat has no thread of its own: its task names the parent.
		const parentId = thread?.parentId ?? (task?.source === 'harness' ? task.parentId : undefined);
		const multitask = !!task && isMultitaskTask(task);
		const harnessChat = isHarnessSubagentChatId(this.sessionKey);
		if (harnessChat && !task && this.harnessParentLoaded !== this.sessionKey) {
			// Reopened before its parent's agents were loaded: load them (once), then the bar shows.
			this.harnessParentLoaded = this.sessionKey;
			const parent = this.history.sessionParent(this.sessionKey);
			if (parent) {
				void this.orchestrator.ensureThreadLoaded(parent).then(() => this.renderSubagentBar());
			}
		}
		const wasReadOnly = this.container.classList.contains('subagent-chat');
		if (wasReadOnly !== this.container.classList.toggle('subagent-chat', (!!task && !multitask) || harnessChat)) {
			// The composer chips drop Commit & Push and the pull request in a read-only chat.
			this.onDidChangeSubagentChip.fire();
		}
		// A read-only chat's access and branch pickers show the parent's settings and change nothing
		// (agentSubagents.css dims them and turns off their pointer).
		const lockPickers = (!!task && !multitask) || harnessChat;
		for (const picker of this.composerEl?.querySelectorAll<HTMLElement>('.volt-agent-status-start > *') ?? []) {
			if (lockPickers) {
				picker.setAttribute('aria-disabled', 'true');
				picker.tabIndex = -1;
			} else if (picker.getAttribute('aria-disabled') === 'true') {
				picker.removeAttribute('aria-disabled');
				picker.removeAttribute('tabindex');
			}
		}
		this.container.classList.toggle('multitask-chat', multitask);
		const parentOpen = !!parentId && this.isChatOpen(parentId);
		const key = task ? JSON.stringify([this.sessionKey, task.state, task.modelLabel, task.startedAt, task.endedAt, task.waitingOn, parentOpen, multitask]) : '';
		if (key === this.subagentBarKey) {
			return;
		}
		this.subagentBarKey = key;
		this.subagentBarStore.clear();
		const bar = this.subagentBar;
		const wasShown = !bar.classList.contains('hidden');
		bar.replaceChildren();
		bar.classList.toggle('hidden', !task || !parentId);
		if (wasShown !== !bar.classList.contains('hidden')) {
			this.onDidChangeSubagentChip.fire();
		}
		if (!task || !parentId) {
			return;
		}
		const view = subagentView(agentRow(task), ref => this.providerOf(ref));
		const live = isLiveSubagentState(view.state);
		// The model it runs on ("Multitasking" before it, in blue, for a multitask chat; "Subagent" only
		// when no model is known). State and clock are in the tooltip; Stop, Resume, Restart and Open
		// parent are in the menu a click opens.
		// A harness's subagent (Claude's Task) runs on its parent's model unless the call named one,
		// and names it only when it returns: until then, the parent's.
		const parentModel = !view.modelLabel && task.source === 'harness' ? this.orchestrator.getThread(parentId)?.modelRef : undefined;
		const parentItem = parentModel ? this.runtime.listCatalog().find(item => item.ref === parentModel) : undefined;
		const modelLabel = view.modelLabel ?? readableModelLabel(parentItem?.label);
		const providerId = view.modelLabel ? view.providerId : parentItem?.providerId;
		if (multitask || !modelLabel) {
			append(bar, $('span.label')).textContent = multitask
				? (live ? localize('voltAgent.subagentBar.multitasking', "Multitasking") : localize('voltAgent.subagentBar.multitask', "Multitask"))
				: localize('voltAgent.subagentBar.subagent', "Subagent");
		}
		if (modelLabel) {
			const model = append(bar, $('span.model'));
			if (providerId) {
				model.appendChild(createBrandIcon(providerId, 12));
			}
			append(model, $('span.model-name')).textContent = modelLabel;
		}
		const note = multitask
			? (live ? localize('voltAgent.subagentBar.followUps', "Send follow-ups here") : localize('voltAgent.subagentBar.continue', "Reported · a message continues it"))
			: (live ? localize('voltAgent.subagentBar.readOnlyLive', "Read only · runs on its own") : localize('voltAgent.subagentBar.readOnlyDone', "Read only · reported to its parent"));
		const elapsed = view.startedAt !== undefined ? formatOrchElapsed((view.endedAt ?? Date.now()) - view.startedAt) : undefined;
		setAgentTooltip(bar, [view.modelLabel, [view.stateLabel, elapsed].filter(Boolean).join(' '), note].filter(Boolean).join(' · '));
		if (view.state === 'queued') {
			// Not started yet (a dependency still runs, or every slot is taken): say so, shimmering, until it starts.
			const waiting = append(bar, $('span.state.waiting.volt-agent-activity-label.shimmer'));
			waiting.textContent = view.detail ?? localize('voltAgent.subagentBar.waitingToStart', "Waiting to start");
		}

		type BarAction = 'stop' | 'resume' | 'restart' | 'parent';
		const items: IVoltMenuItem<BarAction>[] = [];
		const harness = task.source === 'harness';
		if (live && (view.cancellable || harness)) {
			items.push({ id: 'stop', label: localize('voltAgent.subagentBar.stop', "Stop"), icon: Codicon.debugStop, tooltip: harness ? localize('voltAgent.subagentBar.stopTurnHint', "Stop the agent turn that runs it") : localize('voltAgent.subagentBar.stopHint', "Stop this agent now"), data: 'stop' });
		}
		if (isResumableSubagent(view)) {
			items.push({ id: 'resume', label: localize('voltAgent.subagentBar.resume', "Resume"), icon: Codicon.play, tooltip: localize('voltAgent.subagentBar.resumeHint', "Resume: it continues where it stopped"), data: 'resume' });
		}
		if (multitask && (view.state === 'failed' || view.state === 'cancelled' || view.state === 'interrupted')) {
			// Runs its last round again (a limit hit, a crash, a stop); the new report goes to the parent.
			items.push({ id: 'restart', label: localize('voltAgent.subagentBar.restart', "Restart"), icon: Codicon.debugRestart, tooltip: localize('voltAgent.subagentBar.restartHint', "Run its last message again"), data: 'restart' });
		}
		// Nested in the parent's right panel, or the parent has a tab already: nothing to open.
		if (!parentOpen) {
			items.push({ id: 'parent', label: localize('voltAgent.subagentBar.openParent', "Open parent"), icon: Codicon.arrowUp, data: 'parent' });
		}
		bar.classList.toggle('has-menu', items.length > 0);
		const taskId = task.id;
		// Stop (while it runs) and Resume (once stopped) sit on the bar itself, not only in its menu.
		const inline = items.find(item => item.data === 'stop') ?? items.find(item => item.data === 'resume');
		if (inline) {
			const action = append(bar, $('span.volt-agent-subagent-bar-action'));
			action.classList.add(inline.data);
			action.setAttribute('role', 'button');
			action.tabIndex = 0;
			action.appendChild(renderIcon(inline.data === 'stop' ? Codicon.debugStop : Codicon.debugContinue));
			append(action, $('span')).textContent = inline.label;
			setAgentTooltip(action, inline.tooltip);
			const run = (e: UIEvent) => {
				e.preventDefault();
				e.stopPropagation();
				if (inline.data === 'stop') {
					void (harness
						? this.orchestrator.cancel(parentId, { cascade: 'turn' })
						: this.orchestrator.dispatch({ type: 'task.cancel', taskId, reason: 'The user stopped it.' }));
				} else {
					this.resumeSubagent(taskId);
				}
			};
			this.subagentBarStore.add(addDisposableListener(action, 'click', run));
			this.subagentBarStore.add(addDisposableListener(action, 'keydown', e => {
				if (e.key === 'Enter' || e.key === ' ') {
					run(e);
				}
			}));
		}
		this.subagentBarStore.add(addDisposableListener(bar, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (!items.length) {
				return;
			}
			showVoltMenu<BarAction>(this.contextViewService, {
				anchor: bar,
				position: 'above',
				align: 'left',
				width: 200,
				ariaLabel: multitask ? localize('voltAgent.subagentBar.multitaskMenu', "Multitask") : localize('voltAgent.subagentBar.subagentMenu', "Subagent"),
				sections: [{ id: 'actions', items }],
				onPick: picked => {
					switch (picked.data) {
						case 'stop':
							// Stops now: its run is cancelled and the task ends. A harness's own subagent ends with the turn that runs it.
							void (harness
								? this.orchestrator.cancel(parentId, { cascade: 'turn' })
								: this.orchestrator.dispatch({ type: 'task.cancel', taskId, reason: 'The user stopped it.' }));
							return;
						case 'resume':
							this.resumeSubagent(taskId);
							return;
						case 'restart':
							this.retryLastTurn();
							return;
						case 'parent':
							void openAgentPanel(this.editorGroupsService, this.instantiationService, parentId);
							return;
					}
				},
			});
		}));
	}

	/** A chat with a tab in the main panel, or the chat whose right panel holds this one. */
	private isChatOpen(sessionId: string): boolean {
		if (agentSideChatParents().get(this.sessionKey) === sessionId && this.container.closest('.volt-agent-tools-area')) {
			return true;
		}
		return this.editorGroupsService.mainPart.groups.some(group => group.editors.some(editor => editor instanceof AgentEditorInput && editor.sessionId === sessionId));
	}

	/**
	 * A chat's stored model is its own: a scheduled or webhook run on Grok shows Grok in its chat,
	 * not the app's default. Follows the stored model when it changes; a pick not yet sent stays put.
	 */
	private followThreadModel(): void {
		const stored = this.orchestrator.getThread(this.sessionKey)?.modelRef;
		const refs = stored ? [stored] : this.importedChatModels();
		const ref = refs.at(0);
		const followed = `${this.sessionKey}\n${ref}`;
		if (!ref || followed === this.followedThreadModel) {
			return;
		}
		this.followedThreadModel = followed;
		// The picker shows some agents' models as one entry with variants: not every ref is one it lists.
		if (refs.some(candidate => this.modelPicker.showRef(candidate))) {
			this.updateModelButton();
		}
	}

	/** An imported chat that has not gone on in Volt opens on the agent it came from, which can carry on its session. */
	private importedChatModels(): string[] {
		const origin = this.history.get(this.sessionKey)?.importedFrom;
		const providerId = origin?.providerId ?? origin?.resume?.providerId;
		if (!providerId) {
			return [];
		}
		const models = this.runtime.listCatalog().filter(item => item.kind === 'agent' && item.providerId === providerId && item.enabled);
		return [...models.filter(item => item.id === origin?.model), ...models].map(item => item.ref);
	}

	/** An agent handed this chat to another model: the composer follows, so the next prompt goes there too. */
	private followAgentHandoff(): void {
		const thread = this.orchestrator.getThread(this.sessionKey);
		const latest = thread?.handoffs.at(-1);
		if (!latest || latest.by !== 'agent' || this.followedHandoffAt === latest.at) {
			return;
		}
		this.followedHandoffAt = latest.at;
		if (this.modelPicker.selectRef(latest.to)) {
			this.updateModelButton();
		}
	}

	private syncHostedChrome(): void {
		// A board's or canvas's own chat dock (toolless) keeps the chat's composer (the follow-up pill), even in a right panel.
		if (this.container?.closest('.volt-agent-tools-area') && !this.container.closest('.volt-agent-toolless')) {
			// Empty side chats are a composer. Once a message is sent, the conversation stays on screen
			// here: hiding it made Send look like it did nothing.
			const readable = this.messages.length > 0 || (this.input instanceof AgentEditorInput && this.input.showTranscriptInTools);
			this.setBrowserHosted(!this.isSubagentChat() && !readable);
		}
	}

	/** Keeps this chat's transcript on screen in another chat's right panel (a chat opened to be read, like a commit's explanation). */
	showTranscriptInTools(): void {
		if (this.input instanceof AgentEditorInput) {
			this.input.showTranscriptInTools = true;
		}
		this.syncHostedChrome();
	}

	/** This chat runs a task another chat delegated. */
	private isSubagentChat(): boolean {
		return !!this.orchestrator.getThread(this.sessionKey)?.taskId || isHarnessSubagentChatId(this.sessionKey);
	}

	/** The task this chat runs, when another chat delegated it (or the harness subagent whose chat this is). */
	private ownTask() {
		const taskId = this.orchestrator.getThread(this.sessionKey)?.taskId;
		return taskId ? this.orchestrator.getTask(taskId) : harnessTaskOfChat(this.orchestrator.getState().tasks, this.sessionKey);
	}

	/** A multitask agent's chat: the user drives it too (follow-ups, edits); its reports still go to the parent. */
	private isMultitaskAgentChat(): boolean {
		const task = this.ownTask();
		return !!task && isMultitaskTask(task);
	}

	/** A subagent's chat: watched, not driven. Only the agent that delegated it sends its rounds. */
	private isReadOnlyTaskChat(): boolean {
		return this.isSubagentChat() && !this.isMultitaskAgentChat();
	}

	/** Stops an agent at once: a Volt agent's run is cancelled; a harness's own stops with the turn that runs it. */
	/** Resume on a failed or stopped agent: another round of its task, briefed to continue; says so when it cannot. */
	private resumeSubagent(taskId: string): void {
		void resumeSubagentTask(this.orchestrator, taskId).then(ok => ok, () => false).then(ok => {
			if (!ok) {
				this.notificationService.warn(localize('voltAgent.subagent.resumeFailed', "That agent could not be resumed. Open its chat and send it a message to continue."));
			}
		});
	}

	private stopSubagentNow(view: ISubagentView): void {
		const task = this.orchestrator.getTask(view.key);
		if (!task) {
			return;
		}
		if (task.source === 'harness') {
			void this.orchestrator.cancel(task.parentId, { cascade: 'turn' });
			return;
		}
		void this.orchestrator.dispatch({ type: 'task.cancel', taskId: task.id, reason: 'The user stopped it.' });
	}

	/** The composer's agents card and chip, from this chat's live tasks. */
	private syncComposerAgents(): void {
		if (!this.composerQueue) {
			return;
		}
		const dock = dockModel(this.orchestrator.getState(), this.sessionKey);
		const agentViews = dock.agents.map(row => subagentView(row, ref => this.providerOf(ref)));
		this.composerQueue.setAgents({ views: agentViews, conflicts: dock.conflicts });
		this.syncAgentsChip(agentViews);
	}

	/** "3 multitasks running" above the text area while this chat's agents work. */
	private syncAgentsChip(views: readonly ISubagentView[]): void {
		const counts = subagentCounts(views);
		const live = counts.multitask + counts.subagents;
		this.liveAgentCounts = live ? counts : undefined;
		this.syncAgentsTail();
		if (!live) {
			this.composerChips?.setAgents(undefined);
			return;
		}
		this.composerChips?.setAgents({ label: subagentCountsLabel(counts), live, waiting: counts.waiting });
	}

	/** A new exchange goes in before the agents line, which stays the transcript's last row. */
	private appendExchange(): HTMLElement {
		const exchange = $('.volt-agent-exchange');
		if (this.agentsTail?.parentElement === this.threadContent) {
			this.threadContent.insertBefore(exchange, this.agentsTail);
		} else {
			this.threadContent.appendChild(exchange);
		}
		return exchange;
	}

	/**
	 * The chat's own turn is over (stopped, failed or done) but its agents still run: the end of the
	 * transcript says so, shimmering like a live status, so the chat never looks idle while work goes
	 * on. A click lists the agents (as the composer's agents chip does).
	 */
	private syncAgentsTail(): void {
		const counts = this.liveAgentCounts;
		const show = !!counts && !!this.messages.length && !this.isStreaming();
		if (!show) {
			this.agentsTail?.remove();
			return;
		}
		if (!this.agentsTail) {
			const tail = this.agentsTail = $('button.volt-agent-agents-tail');
			tail.setAttribute('type', 'button');
			this._register(addDisposableListener(tail, 'click', e => {
				e.preventDefault();
				this.showAgentsMenu(tail);
			}));
			this._register(toDisposable(() => tail.remove()));
		}
		const tail = this.agentsTail;
		const label = subagentCountsLabel(counts);
		const waiting = counts.waiting ? localize('voltAgent.agentsTail.waiting', "{0} waiting on you", counts.waiting) : undefined;
		const text = waiting ? `${label} \u00b7 ${waiting}` : label;
		if (tail.dataset.text !== text) {
			tail.dataset.text = text;
			tail.replaceChildren();
			tail.classList.toggle('waiting', !!waiting);
			append(tail, $('span.volt-agent-activity-progress.shimmer')).textContent = text;
			tail.setAttribute('aria-label', localize('voltAgent.agentsTail.aria', "{0}. Show them", text));
			setAgentTooltip(tail, localize('voltAgent.agentsTail.tip', "Your agents are still working. Click to see them"));
		}
		if (tail.parentElement !== this.threadContent || tail !== this.threadContent.lastElementChild) {
			this.threadContent.appendChild(tail);
		}
	}

	/** The agents chip's list: this chat's multitask agents and subagents; a pick opens one beside the chat. */
	private showAgentsMenu(anchor: HTMLElement): void {
		type AgentPick = { readonly kind: 'open'; readonly key: string } | { readonly kind: 'resume'; readonly key: string } | { readonly kind: 'file'; readonly path: string } | { readonly kind: 'stopAll' };
		const now = Date.now();
		const dock = dockModel(this.orchestrator.getState(), this.sessionKey);
		const views = dock.agents.map(row => subagentView(row, ref => this.providerOf(ref)));
		const item = (view: ISubagentView): IVoltMenuItem<AgentPick> => ({
			id: view.key,
			label: view.title,
			detail: [view.modelLabel ?? view.kindLabel, view.startedAt !== undefined ? formatOrchElapsed((view.endedAt ?? now) - view.startedAt) : undefined].filter(Boolean).join(' \u00b7 '),
			...(view.state === 'running' ? {} : { badge: view.stateLabel }),
			// Working or waiting to start: the New Chat plane, still (no spinner).
			icon: view.state === 'running' || view.state === 'queued' ? createHomeNewChatIcon : subagentStateIcon(view.state),
			disabled: !view.openable,
			// What a pick does, on the hovered row: send follow-ups (the plane), or watch a read-only chat.
			...(view.openable ? { trailingIcon: view.readOnly ? Codicon.eye : createHomeNewChatIcon, trailingOnHover: true } : {}),
			tooltip: view.openable
				? (view.readOnly ? localize('voltAgent.agentsMenu.watch', "Watch its chat (read only)") : localize('voltAgent.agentsMenu.open', "Open its chat to send follow-ups"))
				: localize('voltAgent.agentsMenu.harness', "Runs inside the agent's turn"),
			data: { kind: 'open', key: view.key },
			...(isResumableSubagent(view) ? { action: { icon: Codicon.play, tooltip: localize('voltAgent.agentsMenu.resume', "Resume: it continues where it stopped"), data: { kind: 'resume', key: view.key } } } : {}),
		});
		const multitasks = views.filter(view => view.multitask);
		const subagents = views.filter(view => !view.multitask);
		const sections: IVoltMenuSection<AgentPick>[] = [];
		if (multitasks.length) {
			sections.push({ id: 'multitasks', title: localize('voltAgent.agentsMenu.multitasks', "Multitasks"), items: multitasks.map(item) });
		}
		if (subagents.length) {
			sections.push({ id: 'subagents', title: localize('voltAgent.agentsMenu.subagents', "Subagents"), items: subagents.map(item) });
		}
		if (dock.conflicts.length) {
			// Two live agents in one checkout changed the same file: one can overwrite the other.
			sections.push({
				id: 'conflicts',
				title: localize('voltAgent.agentsMenu.conflicts', "Editing the same files"),
				items: dock.conflicts.map(conflict => ({
					id: `conflict:${conflict.path}`,
					label: conflict.path.split(/[\\/]/).pop() || conflict.path,
					detail: conflict.titles.map(title => title.split(/\s+[\u2014\u2013-]\s+|:\s/)[0].trim() || title).join(', '),
					icon: Codicon.warning,
					tooltip: localize('voltAgent.agentsMenu.conflictOpen', "Open {0}", conflict.path),
					data: { kind: 'file', path: conflict.path },
				})),
			});
		}
		const stoppable = views.filter(view => isLiveSubagentState(view.state) && (view.cancellable || view.stopsTurn)).length;
		const footer: IVoltMenuItem<AgentPick>[] = [];
		if (stoppable) {
			footer.push({ id: 'stopAll', label: localize('voltAgent.agentsMenu.stopAll', "Stop All Agents"), icon: Codicon.debugStop, badge: String(stoppable), data: { kind: 'stopAll' } });
		}
		showVoltMenu<AgentPick>(this.contextViewService, {
			anchor,
			position: 'above',
			align: 'left',
			width: 320,
			ariaLabel: localize('voltAgent.agentsMenu', "Agents"),
			className: 'volt-agent-agents-menu',
			sections,
			footer,
			emptyMessage: localize('voltAgent.agentsMenu.empty', "No agents are running."),
			onPick: picked => {
				const data = picked.data;
				if (data.kind === 'open') {
					this.openSubagent(data.key);
				} else if (data.kind === 'resume') {
					this.resumeSubagent(data.key);
				} else if (data.kind === 'file') {
					void this.openWorkspaceFile(data.path);
				} else {
					this.stopAllSubagents();
				}
			},
		});
	}

	/** The harness behind a catalog ref, for its mark on a subagent's avatar. */
	private providerOf(modelRef: string | undefined): string | undefined {
		const ref = modelRef ?? this.orchestrator.getThread(this.sessionKey)?.modelRef;
		return ref ? this.runtime.listCatalog().find(item => item.ref === ref)?.providerId : undefined;
	}

	/** A subagent's chat opens in this chat's right panel, as a tab, streaming as it works. */
	private openSubagent(taskId: string): void {
		// A harness's own subagent opens the read-only chat Volt keeps for it.
		void this.instantiationService.invokeFunction(accessor => accessor.get(IAgentSubagentChatService)).open(this.sessionKey, taskId);
	}

	/** Every live agent of this chat stops now; the harness's own stop with the turn that runs them. */
	private stopAllSubagents(): void {
		let harness = false;
		for (const task of this.orchestrator.tasksOf(this.sessionKey)) {
			if (!isLiveSubagentState(task.state)) {
				continue;
			}
			if (task.source === 'volt') {
				void this.orchestrator.dispatch({ type: 'task.cancel', taskId: task.id, reason: 'The user stopped all subagents.' });
			} else {
				harness = true;
			}
		}
		if (harness) {
			void this.orchestrator.cancel(this.sessionKey, { cascade: 'turn' });
		}
	}

	/** This chat's queue as the card shows it: the orchestrator's, with this window's changes still on their way. */
	private get queuedItems(): readonly IOrchQueueItem[] {
		const queue = this.orchestrator.getThread(this.sessionKey)?.queue ?? [];
		return this.queueOverlays.get(this.sessionKey)?.apply(queue) ?? queue;
	}

	private queueOverlay(threadId: string): AgentQueueOverlay {
		let overlay = this.queueOverlays.get(threadId);
		if (!overlay) {
			// In the window's optimistic store, under the chat's id: every view of the chat shows the changes.
			const optimistic = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltOptimisticService));
			overlay = optimistic ? new AgentQueueOverlay(optimistic.store<readonly IOrchQueueItem[]>('orch.queue'), threadId) : new AgentQueueOverlay();
			this.queueOverlays.set(threadId, overlay);
		}
		return overlay;
	}

	/**
	 * Sends a queue change after the prompts and changes before it. The card shows it now (`shown`,
	 * from the overlay) and the orchestrator's answer takes over when the call settles.
	 */
	private queueCommand(threadId: string, run: () => Promise<unknown>, shown?: () => void): void {
		if (threadId === this.sessionKey) {
			this.syncQueueStack();
		}
		this.submitChain = this.submitChain.then(run).catch(err => this.logService.warn('[volt agent] the queue change failed', err)).finally(() => {
			shown?.();
			if (this.queueOverlays.get(threadId)?.isEmpty) {
				this.queueOverlays.delete(threadId);
			}
			if (threadId === this.sessionKey) {
				this.syncQueueStack();
			}
		});
	}

	/** The 0-based position of a user message among the user messages: the checkpoint fallback key. */
	/** The id of the user message `message` answers: its turn's checkpoint key. */
	private userTurnIdBefore(message: IAgentAssistantMessage): string | undefined {
		const index = this.messages.indexOf(message);
		for (let i = index - 1; i >= 0; i--) {
			const candidate = this.messages[i];
			if (candidate.kind === 'user') {
				return candidate.id;
			}
		}
		return undefined;
	}

	private userTurnOf(turnId: string): number | undefined {
		let ordinal = 0;
		for (const message of this.messages) {
			if (message.kind !== 'user') {
				continue;
			}
			if (message.id === turnId) {
				return ordinal;
			}
			ordinal++;
		}
		return undefined;
	}

	/**
	 * Hands a message to the running agent now: an agent that reads messages between steps takes
	 * it without stopping (the reply shows where it landed); any other is stopped and the prompt
	 * goes first. Idle, it is a normal send. The orchestrator decides which.
	 */
	private deliverNow(item: IQueuedAgentPrompt): void {
		if (!this.isStreaming()) {
			this.dispatchPrompt(item.text, item.display, item.mode);
			return;
		}
		this.submitToOrchestrator(item.text, item.display, item.mode ?? this.currentMode, 'now', item.id);
	}

	/** The running agent reads messages between steps (the native loop's inbox, or a run the orchestrator marked steerable). */
	private canSteer(): boolean {
		const thread = this.orchestrator.getThread(this.sessionKey);
		if (thread?.active?.steerable && thread.active.phase === 'running') {
			return true;
		}
		const session = this.runtime.getOrCreateSession(this.sessionKey);
		const run = session.activeRun;
		if (!run || (run.status !== 'running' && run.status !== 'waiting')) {
			return false;
		}
		return this.runtime.canSteer(this.sessionKey);
	}

	/** Stops the agent; the orchestrator sends the head of the queue once the stop has landed. */
	private interruptAndDrain(): void {
		this.stopAgent();
	}

	/** Snapshot a reply into durable history; partial snapshots are throttled by the input. */
	private recordReply(reply: IAgentAssistantMessage, final: boolean, status: AgentSessionStatus): void {
		const input = this.input;
		if (input instanceof AgentEditorInput) {
			input.recordAssistant(reply, final, status, agentMessagePlainText(reply));
		}
	}

	private stopAgent(): void {
		const last = this.messages.at(-1);
		const controller = this.input instanceof AgentEditorInput ? this.input.controller : undefined;
		const pendingId = last?.kind === 'agent' ? last.id : undefined;
		if (pendingId && controller?.isPendingTurn?.(pendingId)) {
			// Stopped before the orchestrator took the prompt: nothing ran, so nothing is recorded. The
			// rows go, and the turn stops the moment it starts (see `showPendingTurn`).
			this.stoppedPendingTurns.add(pendingId);
			controller.dropPendingTurn?.(pendingId);
			this.updateSendButton();
			void this.orchestrator.cancel(this.sessionKey, { cascade: 'turn' });
			return;
		}
		if (last?.kind === 'agent' && last.activity?.streaming) {
			last.cancelled = true;
			last.outcome = 'stopped';
			last.activity.streaming = false;
			last.activity.expanded = false;
			last.activity.status = localize('voltAgent.cancelled', "Cancelled");
			last.endedAt = Date.now();
			last.startedAt ??= last.endedAt;
			last.durationMs = Math.max(0, last.endedAt - last.startedAt);
			completeStreamingBlocks(last, true);
			this.updateSendButton();
			this.renderThread(this.stickToBottom);
			this._onDidChangeDock.fire();
			this.recordReply(last, true, 'cancelled');
		}
		// Stopping a turn stops the subagents it started, as a harness's own subagents stop with it.
		// With no turn running, Stop is for the subagents still at work.
		const idle = !this.orchestrator.getThread(this.sessionKey)?.active;
		void this.orchestrator.cancel(this.sessionKey, { cascade: idle ? 'all' : 'turn' });
	}

	/**
	 * Lets the queue run again after it paused (the user's Pause, an error, a restart). The orchestrator
	 * drains queues on its own otherwise: after every turn, whether or not a panel shows the chat.
	 */
	private drainPromptQueue(): void {
		// A Pause the state does not show yet is undone too.
		if (this.orchestrator.getThread(this.sessionKey)?.pause || (this.queuePauseIntent?.threadId === this.sessionKey && this.queuePauseIntent.paused)) {
			const threadId = this.sessionKey;
			this.queuePauseIntent = { threadId, paused: false };
			this.settleQueuePause(threadId, this.threadLifecycle.bringBack(threadId).then(() => this.orchestrator.dispatch({ type: 'queue.resume', threadId })));
		}
		this.syncQueueStack();
		this.updateSendButton();
	}

	/** The queue card's Pause: what is queued waits for Resume, even once the running turn ends. */
	pauseQueue(): void {
		const threadId = this.sessionKey;
		if (this.orchestrator.getThread(threadId)?.pause === 'user') {
			return;
		}
		this.queuePauseIntent = { threadId, paused: true };
		this.settleQueuePause(threadId, this.orchestrator.dispatch({ type: 'queue.pause', threadId, reason: 'user' }));
		this.syncQueueStack();
	}

	/** The orchestrator's state shows the Pause or Resume the user clicked. */
	private queuePauseLanded(intent: { readonly threadId: string; readonly paused: boolean }): boolean {
		const pause = this.orchestrator.getThread(intent.threadId)?.pause;
		return intent.paused ? pause === 'user' : !pause;
	}

	/** Ends the click's local state once its command came back: at once when the state shows it (or nothing changed), else at the chat's next change. */
	private settleQueuePause(threadId: string, dispatched: Promise<readonly OrchEvent[]>): void {
		const done = (events: readonly OrchEvent[] | undefined) => {
			const intent = this.queuePauseIntent;
			if (intent?.threadId !== threadId) {
				return;
			}
			if (events?.length && !this.queuePauseLanded(intent)) {
				this.queuePauseIntent = { ...intent, settled: true };
				return;
			}
			this.queuePauseIntent = undefined;
			if (!this._store.isDisposed) {
				this.syncQueueStack();
				this.updateSendButton();
			}
		};
		dispatched.then(done, err => {
			this.logService.warn('[volt agent] pausing or resuming the queue failed', err);
			done(undefined);
		});
	}

	/**
	 * Why queued prompts wait for the user. The user's pause shows while a turn runs too (its end is
	 * when the pause holds the queue); the others only while nothing runs.
	 */
	private queuePause(): QueuePause | undefined {
		const thread = this.orchestrator.getThread(this.sessionKey);
		// Prompts, or subagent reports, are waiting on the user.
		const waiting = this.queuedItems.length || this.orchestrator.tasksOf(this.sessionKey).some(task => task.delivery === 'pending');
		if (!waiting) {
			return undefined;
		}
		const intent = this.queuePauseIntent?.threadId === this.sessionKey ? this.queuePauseIntent : undefined;
		if (intent) {
			return intent.paused ? 'user' : undefined;
		}
		const pause = thread?.pause;
		if (pause === 'user') {
			return 'user';
		}
		if (this.isStreaming()) {
			return undefined;
		}
		return pause === 'failed' ? 'failed' : pause === 'interrupted' ? 'interrupted' : pause === 'wakeups' ? 'wakeups' : pause ? 'stopped' : undefined;
	}

	/** The queue card's state, for this chat's card and for the browser dock's. */
	queueState(): IAgentComposerQueueState {
		const running = this.isStreaming();
		return {
			paused: this.queuePause(),
			editingId: this.queueEdit?.id,
			running,
			steer: running && this.canSteer(),
		};
	}

	/** A queued prompt is open for editing in this chat's own composer (not the dock's). */
	/** The Editing chip and the check on the send button follow the edit; the content it loads or restores may not change. */
	private syncQueueEditControls(): void {
		if (this.sendButton) {
			this.updateSendButton();
		}
	}

	private get editingQueueHere(): boolean {
		return !!this.queueEdit && !this.queueEdit.surface;
	}

	resumeQueue(): void {
		this.drainPromptQueue();
	}

	sendQueuedNow(id: string): void {
		const item = this.queuedItems.find(queued => queued.id === id);
		if (!item || this.queueEdit?.id === id) {
			return;
		}
		const threadId = this.sessionKey;
		const canSteer = this.canSteer();
		const overlay = this.queueOverlay(threadId);
		const stored = item.prompt.display as { text?: unknown } | undefined;
		const storedText = typeof stored?.text === 'string' ? stored.text : undefined;
		const live = storedText !== undefined ? peekTurnDisplay(id) : undefined;
		const display: IAgentPromptDisplay | undefined = storedText !== undefined ? { text: storedText, ...(live?.text === storedText && live.mentions?.length ? { mentions: live.mentions } : {}) } : undefined;
		const reply = this.messages.at(-1);
		let shown: () => void;
		let pending: { settle(started: boolean): void } | undefined;
		if (canSteer && reply?.kind === 'agent' && reply.activity?.streaming) {
			// The agent takes it mid-turn: it leaves the queue for the running reply now.
			this.pendingSteers.set(id, {
				threadId,
				replyId: reply.id,
				text: display?.text.trim() || item.prompt.text,
				...(display?.text.trim() && display.mentions?.length ? { mentions: display.mentions } : {}),
				at: reply.segments.length,
			});
			this.scheduleThreadRender();
			this.beginTasksUpdate(threadId, id);
			shown = overlay.remove(id);
		} else if (this.isStreaming()) {
			// The agent stops for it: it waits first in the queue until the stop lands.
			shown = overlay.reorder([id]);
		} else {
			// Nothing runs: it starts now, shown as its turn at once.
			shown = overlay.remove(id);
			pending = this.showPendingTurn(this.input instanceof AgentEditorInput ? this.input : undefined, threadId, id, item.prompt.text, display, item.prompt.mode ?? this.currentMode, true);
		}
		this.queueCommand(threadId, async () => {
			let steered = false;
			let started = false;
			try {
				await this.threadLifecycle.bringBack(threadId);
				const events = await this.orchestrator.dispatch({ type: 'queue.sendNow', threadId, itemId: id, canSteer });
				steered = events.some(event => event.type === 'turn.steered');
				started = events.some(event => event.type === 'turn.dispatched' && event.turn.id === id);
			} finally {
				pending?.settle(started);
				if (!steered) {
					this.endTasksUpdate(id);
					if (this.pendingSteers.delete(id)) {
						this.scheduleThreadRender();
					}
				}
			}
		}, shown);
	}

	/** The queued message leaves this chat for a new one, whose agent starts briefed with this conversation, condensed. */
	sendQueuedToNewChat(id: string): void {
		if (!this.queuedItems.some(item => item.id === id) || this.queueEdit?.id === id) {
			return;
		}
		this.forkService.continueInNewChat(this.sessionKey, id)
			.catch(err => this.notificationService.error(localize('voltAgent.queue.newChatFailed', "Could not send the message to a new chat: {0}", err instanceof Error ? err.message : String(err))));
	}

	/**
	 * Cursor's "Edit queued message": the prompt moves into the composer; Enter puts it back changed.
	 * `surface` is a composer standing in for this chat's (the browser dock's); it then commits or
	 * cancels with {@link commitQueueEdit} / {@link cancelQueueEdit}.
	 */
	editQueuedPrompt(id: string, surface?: IAgentQueueEditSurface): void {
		const item = this.queuedItems.find(queued => queued.id === id);
		if (!item) {
			return;
		}
		if (this.queueEdit && this.queueEdit.surface !== surface) {
			// Open in the other composer: its draft goes back there first.
			this.cancelQueueEdit();
		}
		if (!surface) {
			this.ensureInputEditor();
			if (this.editingUserIndex !== undefined) {
				this.cancelUserEdit(false);
			}
		}
		const stash = this.queueEdit?.stash ?? (surface ? surface.content() : {
			text: this.inputModel?.getValue() ?? '',
			mentions: cloneDisplayMentions(this.mentionController?.displayMentions() ?? []),
		});
		const previous = this.queueEdit;
		this.queueEdit = { id, stash, ...(surface ? { surface } : {}) };
		this.syncQueueEditControls();
		const threadId = this.sessionKey;
		if (previous && previous.id !== id) {
			this.queueCommand(threadId, () => this.orchestrator.dispatch({ type: 'queue.hold', threadId, itemId: previous.id, held: false }));
		}
		// Held: the orchestrator skips it while it is open here. After a prompt still on its way, so it lands first.
		this.queueCommand(threadId, () => this.orchestrator.dispatch({ type: 'queue.hold', threadId, itemId: id, held: true }));
		// In the composer now: the text, and the chips it was sent with while this window still has them.
		const stored = item.prompt.display as { text?: unknown; mentions?: unknown } | undefined;
		const storedText = typeof stored?.text === 'string' ? stored.text : undefined;
		const live = storedText !== undefined ? peekTurnDisplay(id) : undefined;
		const shown = live?.text === storedText ? live : undefined;
		this.setEditContent(surface, shown?.text ?? storedText ?? item.prompt.text, shown?.mentions);
		this.syncQueueStack();
		if (surface) {
			surface.focus();
		} else {
			this.inputEditor?.focus();
		}
		if (!shown && Array.isArray(stored?.mentions) && stored.mentions.length) {
			// Its pictures and files are read back from the history: their chips go on when they arrive.
			void this.thawQueuedDisplay(item).then(display => {
				if (this.queueEdit?.id === id && this.queueEdit.surface === surface && display?.mentions?.length) {
					this.attachEditMentions(surface, display.mentions);
				}
			});
		}
	}

	/** Chips read back for the queued prompt being edited, over their labels in the text (unless chips were added meanwhile). */
	private attachEditMentions(surface: IAgentQueueEditSurface | undefined, mentions: readonly IAgentDisplayMention[]): void {
		if (surface) {
			const current = surface.content();
			if (!current.mentions.length) {
				surface.setContent(current.text, mentions);
			}
			return;
		}
		if (!this.mentionController || this.mentionController.displayMentions().length) {
			return;
		}
		this.mentionController.restoreMentions(mentions);
		this.syncUnsavedState();
		this.updateSendButton();
		this.layoutInputEditor();
	}

	/** The queued prompt being edited in `surface` (undefined: this chat's composer), if any. */
	queueEditIn(surface: IAgentQueueEditSurface | undefined): string | undefined {
		return this.queueEdit && this.queueEdit.surface === surface ? this.queueEdit.id : undefined;
	}

	private setEditContent(surface: IAgentQueueEditSurface | undefined, text: string, mentions: readonly IAgentDisplayMention[] | undefined): void {
		if (surface) {
			surface.setContent(text, mentions);
		} else {
			this.setComposerContent(text, mentions);
		}
	}

	commitQueueEdit(agentText: string, display: IAgentPromptDisplay | undefined): void {
		const edit = this.queueEdit;
		if (!edit) {
			return;
		}
		this.queueEdit = undefined;
		this.syncQueueEditControls();
		const threadId = this.sessionKey;
		const item = this.queuedItems.find(queued => queued.id === edit.id);
		this.setEditContent(edit.surface, edit.stash.text, edit.stash.mentions);
		if (item) {
			stashTurnDisplay(item.id, display);
			const frozen = this.freezeDisplay(display);
			const shown: IOrchPrompt = { ...item.prompt, text: agentText, display: display ? { text: display.text } : undefined };
			// The row shows the new text now; the orchestrator's copy follows when the update lands.
			this.queueCommand(threadId, async () => {
				const current = this.orchestrator.getThread(threadId)?.queue.find(queued => queued.id === item.id) ?? item;
				const prompt: IOrchPrompt = { ...current.prompt, text: agentText, display: display ? await frozen : undefined };
				await this.orchestrator.dispatch({ type: 'queue.update', threadId, itemId: item.id, prompt });
			}, this.queueOverlay(threadId).edit(item.id, shown));
		} else {
			// It was sent or removed while being edited: keep the new text as a queued prompt.
			this.submitToOrchestrator(agentText, display, this.currentMode, 'queue');
			this.syncQueueStack();
		}
		if (!edit.surface) {
			this.persistInputState();
		}
	}

	cancelQueueEdit(): void {
		const edit = this.queueEdit;
		if (!edit) {
			return;
		}
		this.queueEdit = undefined;
		this.syncQueueEditControls();
		const threadId = this.sessionKey;
		this.setEditContent(edit.surface, edit.stash.text, edit.stash.mentions);
		this.queueCommand(threadId, () => this.orchestrator.dispatch({ type: 'queue.hold', threadId, itemId: edit.id, held: false }));
	}

	private setComposerContent(text: string, mentions: readonly IAgentDisplayMention[] | undefined): void {
		this.ensureInputEditor();
		if (!this.inputModel || this.inputModel.isDisposed()) {
			return;
		}
		this.mentionController?.clear();
		this.inputModel.setValue(text);
		if (mentions?.length) {
			this.mentionController?.restoreMentions(mentions);
		}
		const lastLine = this.inputModel.getLineCount();
		this.inputEditor?.setPosition({ lineNumber: lastLine, column: this.inputModel.getLineMaxColumn(lastLine) });
		this.syncUnsavedState();
		this.updateInputPlaceholder();
		this.updateSendButton();
		this.layoutInputEditor();
	}

	private hasDraft(): boolean {
		return !!(this.inputModel?.getValue().trim());
	}

	private syncDictation(): void {
		const active = this.voiceDictation.active;
		if (active) {
			this.writeDictatedText(this.voiceDictation.partial);
		} else if (this.dictatedText.writing) {
			// Cancelled or failed: take the partial transcript back out.
			this.endDictatedText('');
		}
		if (this.micButton.classList.contains('recording') !== active) {
			this.micButton.classList.toggle('recording', active);
			setIconButtonTooltip(this.micButton, active ? localize('voltAgent.voiceStop', "Stop dictation") : localize('voltAgent.voice', "Voice"));
			this.updateSendButton();
		}
	}

	private writeDictatedText(text: string): void {
		this.ensureInputEditor();
		this.dictatedText.write(text);
	}

	/** Settles dictation with its final text, or removes the partial when `text` is empty. */
	private endDictatedText(text: string): void {
		this.dictatedText.end(text);
	}

	private updateSendButton(): void {
		this.composerQueue?.setState(this.queueState());
		const canSend = this.composerCanSend();
		// While dictating, the mic button shows the waveform and the send button stays send.
		const comments = this.browserComments().pending({ sessionId: this.sessionId }).length > 0;
		// Without dictation (a browser that cannot listen) there is no mic: the button stays send.
		const dictation = this.voiceDictation?.available ?? true;
		const quiet = !this.hasDraft() && !comments && !this.multitaskPick?.length && !this.voiceDictation?.active;
		// Cursor's composer: an empty box offers a voice chat (the waveform), with the mic beside it.
		// During a call it stays, live: clicking it shows the call.
		const voice = quiet && canSend && this.voiceChatOffered() && !this.isStreaming();
		// During a call the voice holds the mic (Cursor hides dictation then): the button is Send.
		const inCall = this.voiceCallActive();
		// Editing a queued message: the button saves it back to the queue (a check), it sends nothing.
		const editing = this.editingQueueHere;
		if (this.queueEditChip) {
			this.queueEditChip.hidden = !editing;
		}
		const kind: 'mic' | 'send' | 'voice' | 'save' = editing ? 'save' : voice ? 'voice' : !dictation || inCall || this.isFollowUpComposer() || !quiet ? 'send' : 'mic';
		this.sendButton.classList.toggle('live', kind === 'voice' && inCall);
		this.sendButton.disabled = !canSend;
		this.sendButton.classList.toggle('disabled', !canSend);
		const motion = this.sendKind !== kind && this.sendButton.childElementCount ? this.captureMicMotion() : undefined;
		this.micButton.hidden = kind === 'mic' || !dictation;
		// The call holds the microphone: dictation waits (Cursor: "Voice chat is using the microphone").
		this.micButton.disabled = inCall;
		this.micButton.classList.toggle('disabled', inCall);
		setIconButtonTooltip(this.micButton, inCall ? localize('voltAgent.voiceHeldByCall', "Voice chat is using the microphone") : this.voiceDictation?.active ? localize('voltAgent.voiceStop', "Stop dictation") : localize('voltAgent.voice', "Voice"));
		this.sendButton.classList.toggle('voice', kind === 'voice');
		const block = canSend ? undefined : this.machineSendBlock();
		if (this.sendKind === kind && this.sendBlockShown === block && this.sendButton.childElementCount) {
			this.sendButton.classList.remove('stop');
			return;
		}
		this.sendKind = kind;
		this.sendBlockShown = block;
		this.sendButton.replaceChildren();
		this.sendButton.classList.remove('stop');
		setIconButtonTooltip(this.sendButton, !canSend
			? block ?? localize('voltAgent.makingScratchFolder', "Making a folder for this chat...")
			: kind === 'save'
				? localize('voltAgent.queue.saveEdit', "Save queued message")
				: kind === 'send'
					? localize('voltAgent.send', "Send")
					: kind === 'voice'
						? inCall ? localize('voltAgent.voiceChatLive', "Voice chat in progress") : localize('voltAgent.startVoiceChat', "Start voice chat")
						: localize('voltAgent.voice', "Voice"));
		this.sendButton.setAttribute('aria-label', block ?? (kind === 'save' ? localize('voltAgent.queue.saveEdit', "Save queued message") : kind === 'voice' ? (inCall ? localize('voltAgent.voiceChatLive', "Voice chat in progress") : localize('voltAgent.startVoiceChat', "Start voice chat")) : kind === 'send' ? localize('voltAgent.send', "Send") : localize('voltAgent.voice', "Voice")));
		this.sendButton.appendChild(kind === 'save' ? createSaveEditIcon() : kind === 'send' ? createSendIcon() : kind === 'voice' ? createWaveformIcon() : createMicIcon());
		if (motion) {
			this.playMicMotion(motion);
		}
	}

	/** The mic on screen: the send button's while it is the mic, else the mic button's glyph (its waveform pill while recording). */
	private shownMic(): HTMLElement | undefined {
		if (this.sendKind === 'mic') {
			return this.sendButton.querySelector<HTMLElement>('.volt-agent-svg-icon.mic') ?? undefined;
		}
		if (this.micButton.hidden) {
			return undefined;
		}
		return this.micButton.classList.contains('recording') ? this.micButton : this.micButton.querySelector<HTMLElement>('.volt-agent-svg-icon.mic') ?? undefined;
	}

	private captureMicMotion(): IMicMotion | undefined {
		const mic = this.shownMic();
		const rect = mic?.getBoundingClientRect();
		if (!mic || !rect?.width || prefersReducedMotion(mic)) {
			return undefined;
		}
		const siblings = new Map<Element, number>();
		for (const child of this.toolbarEndEl.children) {
			if (child !== this.micButton && child !== this.sendButton) {
				siblings.set(child, child.getBoundingClientRect().left);
			}
		}
		return { rect, color: getWindow(mic).getComputedStyle(mic).color, siblings };
	}

	/** Moves the mic from where it was: out of the send button to the left once a draft is typed, back in when it is cleared. */
	private playMicMotion(motion: IMicMotion): void {
		const mic = this.shownMic();
		const rect = mic?.getBoundingClientRect();
		if (!mic || !rect?.width) {
			return;
		}
		const dx = motion.rect.left + motion.rect.width / 2 - (rect.left + rect.width / 2);
		const dy = motion.rect.top + motion.rect.height / 2 - (rect.top + rect.height / 2);
		// The recording pill is another shape than the glyph it leaves from: it grows in place of scaling.
		const pill = mic === this.micButton;
		const color = getWindow(mic).getComputedStyle(mic).color;
		// Its color changes off the white button: the faint toolbar gray is lost over it.
		const leaving = this.sendKind === 'send';
		mic.animate([
			{ offset: 0, transform: `translate(${dx}px, ${dy}px) scale(${pill ? 0.6 : motion.rect.width / rect.width})`, color: motion.color, opacity: pill ? 0 : 1 },
			{ offset: leaving ? 0.7 : 0.35, color: leaving ? motion.color : color },
			{ offset: 1, transform: 'none', color, opacity: 1 },
		], MIC_MOTION);
		for (const [sibling, left] of motion.siblings) {
			const shift = left - sibling.getBoundingClientRect().left;
			if (shift) {
				sibling.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], MIC_MOTION);
			}
		}
		if (this.sendKind === 'send') {
			// The arrow takes the mic's place once it has left.
			this.sendButton.firstElementChild?.animate([{ opacity: 0, transform: 'scale(0.4)' }, { opacity: 1, transform: 'none' }], { ...MIC_MOTION, duration: 220, delay: 70, fill: 'backwards' });
		}
	}

	removeQueuedPrompt(id: string): void {
		if (this.queueEdit?.id === id) {
			this.cancelQueueEdit();
		}
		const threadId = this.sessionKey;
		this.queueCommand(threadId, () => this.orchestrator.dispatch({ type: 'queue.remove', threadId, itemId: id }), this.queueOverlay(threadId).remove(id));
	}

	reorderQueuedPrompts(ids: readonly string[]): void {
		const threadId = this.sessionKey;
		this.queueCommand(threadId, () => this.orchestrator.dispatch({ type: 'queue.reorder', threadId, ids }), this.queueOverlay(threadId).reorder(ids));
	}

	clearPromptQueue(): void {
		this.cancelQueueEdit();
		const threadId = this.sessionKey;
		const overlay = this.queueOverlay(threadId);
		const shown = this.queuedItems.map(item => overlay.remove(item.id));
		this.queueCommand(threadId, () => this.orchestrator.dispatch({ type: 'queue.clear', threadId }), () => shown.forEach(undo => undo()));
	}

	/** The agent's oldest open questions for this chat, docked above the composer. */
	private syncQuestionTray(): void {
		if (!this.questionTray) {
			return;
		}
		const wasActive = this.questionTray.active;
		this.questionTray.setRequest(this.runtime.getPendingQuestions(this.sessionKey)[0]);
		const requestId = this.questionTray.requestId;
		if (requestId && !this.questionFoundDraft.has(requestId)) {
			this.questionFoundDraft.set(requestId, this.composerHasDraft());
		}
		if (wasActive !== this.questionTray.active) {
			this.updateInputPlaceholder();
			if (this.questionTray.active) {
				this.inputEditor?.focus();
			}
		}
	}

	private async answerQuestions(requestId: string, response: IAgentQuestionResponse, media: readonly IAgentPreparedAttachment[]): Promise<void> {
		if (response.outcome === 'cancelled') {
			// Dismissed: nothing is sent and the composer keeps its draft (T3 dismisses without restarting the agent).
			this.questionFoundDraft.delete(requestId);
			this.runtime.respondToQuestions(requestId, response);
			return;
		}
		// Files and videos just attached in the composer are still being saved; their paths go in the note.
		await this.mentionController?.whenMediaReady();
		if (!this.runtime.getPendingQuestions(this.sessionKey).some(item => item.id === requestId)) {
			return;
		}
		// Only text written after the question showed is its note; a draft that was already there stays put.
		const foundDraft = this.questionFoundDraft.get(requestId) ?? false;
		this.questionFoundDraft.delete(requestId);
		const note = foundDraft ? '' : (this.mentionController?.serialize() || this.inputModel?.getValue() || '').trim();
		const composerImages = note ? cloneDisplayMentions(this.mentionController?.displayMentions() ?? []).filter(mention => mention.kind === 'image' || mention.kind === 'video') : [];
		if (note) {
			this.clearComposer();
		}
		const request = this.runtime.getPendingQuestions(this.sessionKey).find(item => item.id === requestId);
		const answered = note ? { ...response, note } : response;
		if (!this.runtime.respondToQuestions(requestId, answered) && request) {
			// The agent stopped waiting (its turn ended): the answers go to it as the next message,
			// with the attached pictures as images.
			const text = questionResponseText(request, answered);
			const mentions: IAgentDisplayMention[] = [
				...composerImages,
				...media.filter(item => item.bytes).map((item): IAgentDisplayMention => ({ kind: 'image', label: item.name, image: { id: item.id, mime: item.mime, bytes: item.bytes!, name: item.name, path: item.path } })),
			];
			this.enqueueOrSendText(text, mentions.length ? { text, mentions } : undefined);
		}
	}

	private syncQueueStack(): void {
		this.syncQuestionTray();
		this.budgetCard?.refresh();
		this.commitReviewSlot?.setSession(this.sessionKey);
		this.voiceChatSlot?.setSession(this.sessionKey);
		this.threadCards?.setSession(this.sessionKey);
		this.pluginViewsSlot?.setSession(this.sessionKey);
		this.watchedTaskCard?.setChat(this.sessionKey ? this.runtime.chatFor(this.sessionKey) : undefined);
		this.ideCard?.setChat(this.sessionKey ? this.runtime.chatFor(this.sessionKey) : undefined);
		if (!this.composerQueue) {
			return;
		}
		this.composerQueue.setMode(this.currentMode);
		if (!this.queuedModelPickerOpen) {
			this.composerQueue.setQueue(this.queuedItems.map(item => ({
				id: item.id,
				text: item.prompt.text,
				preview: queuedPreview(item),
				modelRef: item.prompt.modelRef,
				modelLabel: this.queuedModelLabel(item.prompt.modelRef),
			})));
		}
		this.syncAgentViews();
		this.composerQueue.setState(this.queueState());
		this.updateInputPlaceholder();
		this._onDidChangeQueue.fire();
	}

	/** The subagent bar, the "N subagents running" card and the agents chip, from the orchestrator's tasks. */
	private syncAgentViews(): void {
		this.renderSubagentBar();
		this.syncComposerAgents();
	}

	private clearComposer(): void {
		this.mentionController?.clear();
		if (this.inputModel && !this.inputModel.isDisposed()) {
			this.inputModel.setValue('');
		}
		this.inputEditor?.setPosition({ lineNumber: 1, column: 1 });
		this.inputEditor?.setScrollTop(0);
		this.composerHeight = undefined;
		this.composerEl.style.height = '';
		this.composerEl.style.flex = '';
		this.container.classList.remove('resized');
		const input = this.input;
		if (input instanceof AgentEditorInput) {
			input.draft = '';
			input.composerHeight = undefined;
			input.setHasUnsavedContent(false);
		}
		this.updateInputPlaceholder();
		this.updateComposerEditorOptions();
		this.layoutInputEditor();
		// A skill kept on with Alt+Enter goes back into the emptied composer.
		this.mentionController?.reseedMode();
	}

	/** A turn is live: its reply streams, or the orchestrator is starting one for this chat. */
	/** Checkpoint restore and rewind are off while a run streams; one class hides them on every message. */
	private syncStreamingClass(): void {
		const streaming = this.isStreaming();
		this.threadInner.classList.toggle('streaming', streaming);
		this.syncAgentsTail();
		if (streaming !== this.sawStreaming) {
			this.sawStreaming = streaming;
			if (streaming) {
				this.clearNextPrompt();
			} else {
				this.requestNextPrompt();
			}
		}
		// A thread taken back from the stash still holds its own latest prompt.
		if (!this.latestUserTurn || !this.threadContent.contains(this.latestUserTurn)) {
			this.latestUserTurn = [...this.threadContent.querySelectorAll<HTMLElement>('.volt-agent-turn.user')].reverse().find(turn => !!turn.querySelector('.volt-agent-user-stop'));
		}
		this.latestUserTurn?.classList.toggle('running', this.hasStoppableWork());
	}

	/**
	 * What the prompt's Stop can end, as the sidebar sees it working: a reply streaming, a turn the
	 * orchestrator has under way (a restart or a wake-up the panel has not drawn yet), or Volt
	 * subagents this chat started that are still at work.
	 */
	private hasStoppableWork(): boolean {
		if (this.isStreaming()) {
			return true;
		}
		const active = this.orchestrator.getThread(this.sessionKey)?.active;
		if (active) {
			return active.phase !== 'cancelling';
		}
		return this.orchestrator.tasksOf(this.sessionKey).some(task => task.source === 'volt' && isLiveTaskState(task.state));
	}

	private isStreaming(): boolean {
		const last = this.messages.at(-1);
		if (last?.kind === 'agent' && !!last.activity?.streaming) {
			return true;
		}
		const active = this.orchestrator.getThread(this.sessionKey)?.active;
		return !!active && active.phase === 'dispatching';
	}

	/**
	 * Run events are reduced by the input's session controller even while this
	 * panel shows another chat. The panel only redraws and drives the composer.
	 */
	private bindRuntimeSession(): void {
		this.eventDisposable?.dispose();
		this.eventDisposable = undefined;
		// Permissions and terminals are per chat: show this chat's.
		this.accessPicker?.render();
		this.terminalChips?.render();
		const input = this.input;
		if (!(input instanceof AgentEditorInput)) {
			return;
		}
		const controller = input.controller;
		this.eventDisposable = controller.onDidChange(change => {
			if (this.input !== input) {
				// Another chat is loading: this one stays on screen until then, and is parked as behind its run.
				this.threadBehind ||= this.threadInput === input;
				return;
			}
			switch (change.kind) {
				case 'usage':
					this.sessionTokensUsed = input.contextUsed;
					this.sessionTokensWindow = input.contextWindow;
					this.refreshContextUsage();
					this.scheduleThreadRender();
					break;
				case 'render':
					this.scheduleThreadRender();
					break;
				case 'activity':
					// Nothing drawn changed (more reasoning under "Thinking"); the meter counts it.
					this.refreshContextUsage();
					break;
				case 'turnStart':
					// A `/compact` turn now shows its own running compaction.
					this.compactRequested = false;
					this.compactRequestTimeout.clear();
					// The first send in a side chat: the transcript was hidden until this turn existed.
					this.syncHostedChrome();
					// A turn this panel sent, or one the orchestrator started (queue, subagent report).
					this._onDidChangeDock.fire();
					this.stickToBottom = true;
					if (this.canAppendThread()) {
						this.appendThread();
						this.finishThreadRender(true);
					} else {
						this.renderThread(true);
					}
					this.scrollThreadToEnd();
					this.updateSendButton();
					this.syncQueueStack();
					break;
				case 'runEnd':
					this.compactRequested = false;
					this.compactRequestTimeout.clear();
					this.syncCompactChip();
					if (change.aborted) {
						this.removeStoppedDraft();
					}
					// The orchestrator sends the next queued prompt itself; after an error the queue waits.
					if (this.fullRenderAfterStream && !this.isStreaming()) {
						this.renderThread(this.stickToBottom);
					} else {
						this.scheduleThreadRender();
					}
					this.updateSendButton();
					this.syncQueueStack();
					break;
			}
		});
		// Already loaded: the thread on screen was drawn with it, so a switch keeps its stashed or tail-first draw.
		const wasLoaded = !!this.orchestrator.getThread(input.sessionId);
		void this.orchestrator.ensureThreadLoaded(input.sessionId).then(() => {
			if (this.input === input) {
				this.syncHostedChrome();
				this.syncQueueStack();
				this.updateSendButton();
				// Rows of finished turns read their subagents from the chat's loaded orchestration.
				if (!wasLoaded && (this.orchestrator.tasksOf(input.sessionId).length || this.orchestrator.getThread(input.sessionId)?.parentId)) {
					this.renderThreadUnlessStreaming();
				}
			}
		});
	}

	private async openLocalPreview(url: string, force = false): Promise<void> {
		const clean = sanitizeBrowserUrl(url) ?? extractLocalPreviewUrl(url) ?? extractHttpUrl(url) ?? url;
		if (!force && this.openedPreviewUrl === clean) {
			return;
		}
		this.openedPreviewUrl = clean;
		url = clean;
		let title = localize('voltBrowser.local', "Local");
		try {
			title = new URL(url).hostname;
		} catch {
			// keep fallback
		}
		this.surfaceHost.openBrowser(url, title, true);
	}

	/**
	 * Steps the fades of streamed text frame by frame until the last one is over. The frames are asked
	 * for late in the refresh interval (see STREAM_FRAME_RESERVE_MS), the ones that change no colour later
	 * still, so a key typed in the composer does not wait behind them.
	 */
	private scheduleFadeFrame(): void {
		if (this.fadeFrame || this._store.isDisposed) {
			return;
		}
		this.fadeFrame = scheduleAtNextAnimationFrameLate(getWindow(this.container), () => {
			this.fadeFrame = undefined;
			const time = this.container.ownerDocument.timeline?.currentTime;
			if (typeof time === 'number' ? this.freshText.step(time) : this.freshText.hasDrivenFades) {
				this.scheduleFadeFrame();
			}
		}, 0, this.textFrames.nextFrameReserveMs());
	}

	/**
	 * Redraws at the next animation frame, at most once per frame however many events arrived. A
	 * streamed frame only patches the live reply's changed rows (patchLiveTurn) and reads the layout
	 * once, so the reply can follow the model every frame. The composer state and the dock (status
	 * chip, browser dock) are synced at most every {@link DOCK_SYNC_STREAM_MS} while it streams.
	 */
	private scheduleThreadRender(): void {
		if (this.renderHandle !== undefined) {
			return;
		}
		const win = getWindow(this.threadInner);
		// While streamed text fades its frames run late in the refresh interval (scheduleFadeFrame) and
		// the paint joins them; a paint asked for at the refresh would bring the frame forward again.
		// A reply's first words (nothing fading yet) are asked for at once.
		const schedule = () => this.isStreaming() && this.freshText.isFading()
			? scheduleAtNextAnimationFrameLate(win, paint, 0, STREAM_FRAME_RESERVE_MS)
			: scheduleAtNextAnimationFrame(win, paint);
		const paint = () => {
			// The frame that draws a key typed in the composer does not also patch the streaming reply:
			// the reply is drawn one frame later, so the key's echo waits for the composer's work only.
			// Nor does a frame between two of the fade's colour steps, while a fade runs: text is painted in
			// the step frames only. A reply's first words (nothing fading yet) are drawn at once.
			if (this.isStreaming() && (this.inputFirst.shouldYield() || (this.freshText.isFading() && this.textFrames.shouldWait()))) {
				this.renderHandle = schedule();
				return;
			}
			this.renderHandle = undefined;
			// Tool arguments streamed since the last frame are parsed once, here.
			if (this.input instanceof AgentEditorInput) {
				this.input.controller.flushStreamedInput?.();
			}
			const now = Date.now();
			// While another chat loads the pane still holds this one: nothing is saved or synced to the dock.
			const syncDock = this.input === this.stateInput && (!this.isStreaming() || now - this.dockSyncAt >= DOCK_SYNC_STREAM_MS);
			if (syncDock) {
				this.dockSyncAt = now;
				this.persistInputState();
			}
			// Not a jump to the end: a pinned reader is followed by the glide (syncThreadScroll).
			this.renderThreadTail(false);
			if (syncDock) {
				this._onDidChangeDock.fire();
			}
		};
		this.renderHandle = schedule();
	}

	/**
	 * Dragging files over the chat dims it under "Drop files to attach". The layer takes the drop
	 * (so the composer's own editor never sees it) and gives it to the composer being written in.
	 * Other drags (terminals, text) pass through to the tools drop zones.
	 */
	private bindAttachDrop(): void {
		const overlay = append(this.container, $('.volt-agent-drop-overlay'));
		const pill = append(overlay, $('.volt-agent-drop-overlay-pill'));
		pill.appendChild(createStrokeIcon('paperclip', ['M16 6v9.5a3.5 3.5 0 0 1-7 0V6a2.5 2.5 0 0 1 5 0v9']));
		const pillLabel = append(pill, $('span'));
		const attachLabel = localize('voltAgent.dropToAttach', "Drop files to attach");
		pillLabel.textContent = attachLabel;
		const show = (on: boolean) => this.container.classList.toggle('drop-target', on);
		/** Chats dragged out of the sidebar, other than this one: a drop mentions them here. */
		const chatsOver = (e: DragEvent) => isChatDrag(e.dataTransfer) && !this.isReadOnlyTaskChat();
		const hover = (e: DragEvent) => {
			if (chatsOver(e)) {
				const count = (draggedChats() ?? []).filter(chat => chat.id !== this.sessionKey).length;
				pillLabel.textContent = count > 1
					? localize('voltAgent.dropToMentionChats', "Mention {0} chats", count)
					: localize('voltAgent.dropToMentionChat', "Mention chat");
			} else if (isAttachDrag(e)) {
				pillLabel.textContent = attachLabel;
			} else {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) {
				e.dataTransfer.dropEffect = 'copy';
			}
			show(true);
		};
		this._register(new DragAndDropObserver(this.container, {
			onDragEnter: hover,
			onDragOver: hover,
			onDragLeave: () => show(false),
			onDragEnd: () => show(false),
			onDrop: e => {
				show(false);
				if (chatsOver(e)) {
					e.preventDefault();
					e.stopPropagation();
					const chats = (chatsFromDrop(e.dataTransfer) ?? []).filter(chat => chat.id !== this.sessionKey);
					if (chats.length) {
						const editing = this.editingUserIndex !== undefined ? this.editMentionController : undefined;
						if (!editing) {
							this.ensureInputEditor();
						}
						(editing ?? this.mentionController)?.addChatMentions(chats);
						if (!editing) {
							this.inputEditor?.focus();
						}
					}
					return;
				}
				if (!isAttachDrag(e)) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				if (this.editingUserIndex !== undefined && this.editMentionController) {
					void this.editMentionController.handleExternalDrop(e);
					return;
				}
				this.ensureInputEditor();
				void this.mentionController?.handleExternalDrop(e);
			},
		}));
	}

	private blockWorkbenchFileDrop(e: DragEvent): void {
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'copy';
		}
	}

	/**
	 * Keeps the caret's line in view as the draft grows past the height cap. Runs after the layout: the
	 * layout measures at height 0 and other widths, which moves the scroll the editor made for the key.
	 */
	private revealInputCaret(): void {
		const caret = this.inputEditor?.getPosition();
		// While the layout is measuring, the editor has no height to scroll in; its caller reveals after it.
		if (caret && !this.inputLayoutInProgress && !this.switchingChat && this.inputEditor!.hasTextFocus()) {
			this.inputEditor!.revealPosition(caret, ScrollType.Immediate);
		}
	}

	private layoutInputEditor(): void {
		if (!this.threadScrollFrozen) {
			this.scheduleScrollSync();
		}
		this.scheduleToolbarLayout();
		if (this.switchingChat) {
			// A switch lays the composer out once, at its end (setInput): each pass reads its size (a forced
			// layout) and lays the editor out (writes), so three passes in one switch laid the window out three times.
			return;
		}
		if (!this.inputEditor || this.inputLayoutInProgress) {
			this.layoutEditEditor();
			return;
		}
		this.inputLayoutInProgress = true;
		try {
			this.doLayoutInputEditor();
		} finally {
			this.inputLayoutInProgress = false;
		}
		this.layoutEditEditor();
	}

	/** The voice chat button shows while the feature is on (live while a call runs). */
	private voiceChatOffered(): boolean {
		return !this.container?.classList.contains('browser-hosted') && this.configurationService.getValue<boolean>(VOICE_CHAT_ENABLED_SETTING) !== false;
	}

	private voiceCallActive(): boolean {
		const contextKeys = this.instantiationService.invokeFunction(accessor => accessor.get(IContextKeyService));
		return !!contextKeys.getContextKeyValue<boolean>(VoiceChatActiveContext.key);
	}

	private isFollowUpComposer(): boolean {
		if (this.container?.classList.contains('browser-hosted')) {
			return false;
		}
		// An embed with its composer at the bottom (setEmbeddedLayout) starts as a started chat's one-row composer.
		return this.messages.length > 0 || !!this.embedLayout.bottomComposer;
	}

	private placeModelButton(onRight: boolean): void {
		if (onRight) {
			if (this.modelButton.parentElement !== this.toolbarEndEl) {
				this.toolbarEndEl.insertBefore(this.modelButton, this.toolbarEndEl.firstChild);
			}
			return;
		}
		if (this.modelButton.parentElement !== this.toolbarStartEl) {
			this.toolbarStartEl.appendChild(this.modelButton);
		}
	}

	private syncFollowUpComposer(multiline: boolean): void {
		const followUp = this.isFollowUpComposer();
		const wasFollowUp = this.inputBox.classList.contains('follow-up');
		this.inputBox.classList.remove('editing');
		this.composerQueue?.element.classList.remove('hidden');
		this.inputBox.classList.toggle('follow-up', followUp);
		this.container.classList.toggle('follow-up', followUp);
		this.inputBox.classList.toggle('multiline', followUp && multiline);
		// For the composer's own rules, without a :has() on it (typing would restyle the whole composer).
		this.composerEl.classList.toggle('follow-up', followUp);
		this.composerEl.classList.toggle('follow-up-single-line', followUp && !multiline);
		this.placeModelButton(followUp && !multiline);
		this.composerChips.setNewChat(this.messages.length === 0);
		if (wasFollowUp !== followUp) {
			this.renderSuggestChips();
		}
	}

	/** The width the composer's text has now. */
	private measureComposerTextWidth(styles = getWindow(this.monacoHost).getComputedStyle(this.monacoHost)): number {
		return Math.max(this.monacoHost.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight), 0);
	}

	private doLayoutInputEditor(): void {
		if (!this.inputEditor) {
			return;
		}
		this.composerLaidOutShape = composerDraftShape(this.inputModel?.getValue() ?? '');
		const empty = !(this.inputModel?.getValue().trim());
		if (empty && !this.composerZoomed && this.composerHeight !== undefined) {
			this.composerHeight = undefined;
			this.composerEl.style.height = '';
			this.composerEl.style.flex = '';
			this.container.classList.remove('resized');
			const input = this.input;
			if (input instanceof AgentEditorInput) {
				input.composerHeight = undefined;
			}
			this.updateComposerEditorOptions();
		}
		if (this.composerZoomed || this.composerHeight !== undefined) {
			this.syncFollowUpComposer(true);
			this.monacoHost.style.height = '';
			const nextStyles = getWindow(this.monacoHost).getComputedStyle(this.monacoHost);
			const nextPadX = parseFloat(nextStyles.paddingLeft) + parseFloat(nextStyles.paddingRight);
			const nextPadY = parseFloat(nextStyles.paddingTop) + parseFloat(nextStyles.paddingBottom);
			const height = Math.max(this.monacoHost.clientHeight - nextPadY, 48);
			this.inputEditor.layout({ width: Math.max(this.monacoHost.clientWidth - nextPadX, 0), height });
			// A zoomed or resized composer is a fixed box: its scrollbar shows whenever the text is longer.
			if (!this.inputOverflows) {
				this.inputOverflows = true;
				this.inputEditor.updateOptions({ scrollbar: { vertical: 'auto' } });
			}
			return;
		}
		const lineHeight = 22;
		const value = this.inputModel?.getValue() ?? '';
		const hasNewline = value.includes('\n');
		const measure = () => {
			const next = getWindow(this.monacoHost).getComputedStyle(this.monacoHost);
			const nextWidth = this.composerTextWidth = this.measureComposerTextWidth(next);
			this.inputEditor!.layout({ width: nextWidth, height: 0 });
			return { next, nextWidth, rawHeight: this.inputEditor!.getContentHeight() };
		};
		const apply = (measured: { next: CSSStyleDeclaration; nextWidth: number; rawHeight: number }, maxHeight: number, scrolls = true) => {
			const contentHeight = Math.min(Math.max(measured.rawHeight, lineHeight), maxHeight);
			const padBottomTop = parseFloat(measured.next.paddingTop) + parseFloat(measured.next.paddingBottom);
			this.monacoHost.style.height = `${contentHeight + padBottomTop}px`;
			this.inputEditor!.layout({ width: measured.nextWidth, height: contentHeight });
			// The one-line pill clips a line's padding, not text: it never scrolls.
			const overflows = scrolls && measured.rawHeight > maxHeight + 1;
			if (overflows !== this.inputOverflows) {
				this.inputOverflows = overflows;
				this.inputEditor!.updateOptions({ scrollbar: { vertical: overflows ? 'auto' : 'hidden' } });
			}
			if (!overflows && this.inputEditor!.getScrollTop() !== 0) {
				this.inputEditor!.setScrollTop(0);
			}
		};
		if (!this.isFollowUpComposer()) {
			this.syncFollowUpComposer(hasNewline);
			apply(measure(), 180);
			return;
		}
		// The compact pill holds a single line. Measuring in the pill layout keeps
		// the decision stable: text that wraps there grows into the full composer,
		// and deleting back to one line returns to the pill.
		// Images sit above the text, so they need the full composer.
		// Text that already wrapped out of the pill keeps wrapping as it grows at the same width, so
		// it skips the pill measure: that pass moves the model chip out and back on every keystroke.
		const width = this.inputBox.clientWidth;
		const wrapped = this.wrappedPillDraft;
		const stillWrapped = !!wrapped && wrapped.width === width && value.startsWith(wrapped.value) && this.inputBox.classList.contains('multiline');
		if (!hasNewline && !this.mentionController?.hasMedia && !stillWrapped) {
			this.syncFollowUpComposer(false);
			const compact = measure();
			if (compact.rawHeight <= lineHeight * 1.5) {
				this.wrappedPillDraft = undefined;
				apply(compact, lineHeight, false);
				return;
			}
			this.wrappedPillDraft = { value, width };
		} else if (!stillWrapped) {
			this.wrappedPillDraft = undefined;
		}
		this.syncFollowUpComposer(true);
		apply(measure(), 180);
	}

	/** The panel is narrow: let the tab bar shrink instead of overflowing. */
	override get minimumWidth(): number {
		return 120;
	}

	override getActionViewItem(action: IAction, options: IBaseActionViewItemOptions): IActionViewItem | undefined {
		return createAgentTitleActionViewItem(
			this.instantiationService,
			action,
			options,
			this.commandService,
			this.contextViewService,
			this.input instanceof AgentEditorInput ? this.input.sessionId : undefined,
		);
	}

	override async setInput(input: AgentEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		const started = performance.now();
		const clickedAt = takeAgentSwitchStart(started);
		this.clearTeardownPending = false;
		// A queued prompt open for editing goes back untouched; the composer keeps the chat's own draft.
		this.cancelQueueEdit();
		this.persistInputState();
		// The chat's history is read before the pane takes it. Until then the last chat stays whole
		// (thread, composer, tools, its row in the Agents list), and none of it is written into this one.
		// A chat not read yet whose first screen a window kept (agentFirstScreen.ts) is drawn from that at
		// once, and from its transcript when that is read. A screen kept before the chat last changed is not used.
		// A chat left empty is drawn empty the same way.
		const changedAt = input.isLoaded ? undefined : this.history.get(input.sessionId)?.updatedAt;
		const firstScreen = input.isLoaded ? undefined : readFirstScreen<IAgentMessage>(this.storageService, input.sessionId, changedAt)
			?? (wasEmptyChat(this.storageService, input.sessionId, changedAt) ? [] : undefined);
		const read = input.ensureLoaded().then(() => true, err => {
			// A broken history entry must never block opening the editor.
			this.logService.warn('[volt agent] failed to load session history', err);
			return false;
		});
		const readNow = firstScreen ? true : await read;
		if (token.isCancellationRequested) {
			return;
		}
		// The agent server sends a chat no window shows its changes about once a second: this one
		// gets them at full rate while it is shown. It is drawn now, from what the window has (a
		// second old at most); what it missed comes right after as one more streamed change.
		const watch = input.controller.watch?.();
		const loaded = performance.now();
		if (this.input !== input) {
			this.landingChrome?.resetWorktreeTarget();
		}
		// The dock beside the chat finds the chat it sits in by this.
		this.container.dataset.sessionId = input.sessionId;
		this.surfaceHost.present(input.sessionId);
		this.shownWatch.value = watch;
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || this.input !== input) {
			return;
		}
		// One pane shows every agent tab: the banner follows the tab's project.
		this.renderCloneBanner();
		this.worktreeSetupCard?.setChat(this.sessionKey);
		this.refreshMcpApprovals();
		this.limitChip?.render();
		this.ensureInputEditor();
		this.switchingChat = true;
		let drawn: number;
		try {
			this.restoreInputState(input, firstScreen);
			if (firstScreen) {
				// A failed read keeps the first screen up while the history is read again, never an empty chat.
				const loading = read.then(ok => ok || this.retryHistoryLoad(input));
				this.firstScreenLoad = loading.then(() => undefined);
				this.threadRestore = 'first screen';
				void loading.then(ok => ok && this.drawOverFirstScreen(input, firstScreen));
			} else {
				this.firstScreenLoad = undefined;
				if (!readNow) {
					// Drawn empty for now: the transcript replaces it once a read gets through, unless a message went first.
					const shown = this.messages;
					void this.retryHistoryLoad(input).then(ok => ok && !shown.length && this.drawOverFirstScreen(input, shown));
				}
			}
			drawn = performance.now();
			this.followThreadModel();
			this.container.classList.remove('restoring');
			this.composerChips.setSessionId(this.sessionKey);
			this.composerChips.setNewChat(this.messages.length === 0);
			this.renderRunGroupBar();
			this.syncStatusChip();
			this.syncTasksCard();
			this.bindRuntimeSession();
			this.renderSuggestChips();
			this.landingRecents?.refresh();
			this.updateSendButton();
		} finally {
			this.switchingChat = false;
		}
		this.layoutInputEditor();
		if (!options?.preserveFocus) {
			this.focusingForSwitch = true;
			try {
				this.inputEditor?.focus();
			} finally {
				this.focusingForSwitch = false;
			}
		}
		this.restoreComposerView(input);
		this.restoreInnerScrolls();
		// The chat is drawn: its frame goes out now. What follows it (the title bar, the Agents list, the side toolbar, its
		// changes) reads and writes the window's layout over and over, which kept the picked chat off the screen for
		// longer than drawing it took. It runs right after that frame, or before a message is sent.
		const followed = new DeferredPromise<void>();
		this.followSwitch = () => {
			this.followSwitch = undefined;
			void followed.complete();
			if (this.input !== input || this._store.isDisposed) {
				return;
			}
			this.publishShownChat(input.sessionId);
			this.pendingChanges.setSessionId(this.sessionKey);
			this.publishSessionChanges();
			this.refreshContextUsage();
			this.contextUsageView.refreshBranch();
		};
		const followSwitch = this.followSwitch;
		if (clickedAt !== undefined && !isWindowSnapshotShown(getWindow(this.container).document)) {
			await Promise.race([raceTimeout(afterNextPaint(getWindow(this.container)), SWITCH_FRAME_WAIT_MS), followed.p]);
			if (token.isCancellationRequested || this.input !== input || this._store.isDisposed) {
				return;
			}
		}
		if (this.followSwitch === followSwitch) {
			this.followSwitch();
		}
		// A chat clicked open warms its agent at once (a stopped agent's resume takes about a second); a programmatic
		// open, or clicks stepping through chats, wait out the open timer. A chat drawn from its first screen is not
		// read yet (its model, mode and folder come with the transcript): its agent is warmed once the transcript
		// replaces the first screen (drawOverFirstScreen).
		if (!firstScreen) {
			this.schedulePrewarm(openPrewarmDelay(clickedAt, this.lastClickedOpenAt));
		}
		this.lastClickedOpenAt = clickedAt ?? this.lastClickedOpenAt;
		this.revealRequestedTurn(input.sessionId);
		this.takeOverWindowSnapshot();
		this.logSwitchTiming(input, clickedAt ?? started, clickedAt !== undefined, started, loaded, drawn);
	}

	/**
	 * The window started with a picture of the screen it left (see IVoltWindowSnapshot): the chat is
	 * drawn now, so it takes over. What was typed into the picture's composer moves into this one,
	 * with its selection, and an Enter pressed there sends.
	 */
	private takeOverWindowSnapshot(): void {
		const window = getWindow(this.container);
		if (window !== mainWindow || !isWindowSnapshotShown(window.document) || this.shownSessionId === undefined) {
			return;
		}
		const typed = readSnapshotInput(window.document);
		const model = this.inputModel;
		if (typed && model && this.inputEditor) {
			if (typed.changed) {
				model.setValue(typed.text);
				const start = model.getPositionAt(typed.selectionStart);
				const end = model.getPositionAt(typed.selectionEnd);
				this.inputEditor.setSelection(Range.fromPositions(start, end));
			}
			if (typed.focused) {
				this.inputEditor.focus();
			}
		}
		// Removed in the frame that paints this chat, after the editors' own frame work.
		scheduleAtNextAnimationFrame(window, () => {
			if (removeWindowSnapshot(window.document)) {
				mark('code/voltDidHandOffWindowSnapshot');
			}
			if (typed?.send && this.input) {
				this.send();
			}
		});
	}

	/** The composer as the window's snapshot keeps it: its box, its text lines and its draft. */
	windowSnapshotComposer(): { readonly editor: HTMLElement; readonly linesElement: HTMLElement | undefined; readonly text: string; readonly placeholder: string; readonly placeholderElement?: HTMLElement } | undefined {
		const editor = this.inputEditor?.getDomNode();
		if (!editor || !this.inputModel || !this.monacoHost.isConnected) {
			return undefined;
		}
		return {
			editor: this.monacoHost,
			linesElement: editor.querySelector<HTMLElement>('.view-lines') ?? undefined,
			text: this.inputModel.getValue(),
			placeholder: this.inputPlaceholderText(),
			placeholderElement: this.placeholderEl,
		};
	}

	/**
	 * The transcript of a chat drawn from its first screen has been read: it replaces the first screen, in one task,
	 * with what came with it (mode, draft, context). Nothing happens when the pane moved on in the meantime.
	 */
	private drawOverFirstScreen(input: AgentEditorInput, firstScreen: IAgentMessage[]): void {
		if (this.firstScreenLoad && this.stateInput === input) {
			this.firstScreenLoad = undefined;
		}
		if (this.input !== input || this.stateInput !== input || this.messages !== firstScreen || this._store.isDisposed) {
			return;
		}
		this.messages = input.messages;
		this.sessionTokensUsed = input.contextUsed;
		this.sessionTokensWindow = input.contextWindow;
		this.applyChatMode(input);
		this.renderThread(this.stickToBottom, this.stickToBottom);
		if (this.inputModel && !this.inputModel.getValue() && input.draft) {
			const draft = input.draft;
			const mentions = input.draftMentions;
			this.inputModel.setValue(draft);
			this.mentionController?.restoreMentions(mentions);
			input.draft = draft;
			input.draftMentions = this.mentionController?.displayMentions() ?? mentions;
			// The question tray synced over the still-empty first screen; this draft predates its question.
			const requestId = this.questionTray?.requestId;
			if (requestId) {
				this.questionFoundDraft.set(requestId, true);
			}
		}
		this.migrateDraftQueue(input);
		this.syncQueueStack();
		this.composerChips.setNewChat(this.messages.length === 0);
		this.syncStatusChip();
		this.publishSessionChanges();
		this.syncTasksCard();
		this.renderSuggestChips();
		this.updateSendButton();
		this.updateInputPlaceholder();
		this.refreshContextUsage();
		this.schedulePrewarm();
	}

	/**
	 * The shown chat's history could not be read (the agent server dropped the connection, or was restarting):
	 * it is read again after each of {@link HISTORY_RETRY_DELAYS_MS} while the chat stays on screen. True once read;
	 * false when the pane moved on or every read failed (the next open of the chat reads it again).
	 */
	private async retryHistoryLoad(input: AgentEditorInput): Promise<boolean> {
		for (const delay of HISTORY_RETRY_DELAYS_MS) {
			await timeout(delay);
			if (this.input !== input || input.isDisposed() || this._store.isDisposed) {
				return false;
			}
			try {
				await input.ensureLoaded();
				this.logService.info(`[volt agent] read session history of ${input.sessionId} after a failed read`);
				return true;
			} catch (err) {
				this.logService.warn('[volt agent] failed to load session history again', err);
			}
		}
		return false;
	}

	/**
	 * Tells the Agents list and the title bar which chat is on screen, in the same task that drew it.
	 * Only the agent panel's own pane does: not a chat docked in a board, a canvas or a browser.
	 */
	private publishShownChat(sessionId: string | undefined): void {
		const group = this.group;
		const panel = !!group && group.activeEditorPane === this && this.editorGroupsService.mainPart.getGroup(group.id) === group;
		if (sessionId !== undefined && !panel) {
			return;
		}
		if (sessionId === undefined && (this.shownSessionId === undefined || shownAgentChat() !== this.shownSessionId)) {
			this.shownSessionId = undefined;
			return;
		}
		if (sessionId !== undefined && sessionId !== this.shownSessionId) {
			// A reply being read aloud belongs to the chat that was left: its Stop button is gone from view.
			agentReadAloud.stop();
		}
		this.shownSessionId = sessionId;
		setShownAgentChat(sessionId);
	}

	/** One line per chat shown: where the time went, to the frame after it was drawn. */
	private logSwitchTiming(input: AgentEditorInput, origin: number, fromClick: boolean, started: number, loaded: number, drawn: number): void {
		const how = this.threadRestore;
		const window = getWindow(this.container);
		scheduleAtNextAnimationFrame(window, () => scheduleAtNextAnimationFrame(window, () => {
			if (this.input !== input) {
				return;
			}
			this.logService.info(`[volt switch] ${input.sessionId}: ${formatAgentSwitch({ load: loaded - started, draw: drawn - loaded, how, onScreen: performance.now() - origin, fromClick })}`);
		}));
	}

	/** Lands on the message Search Chats picked, its matched words highlighted by the find widget. */
	private revealRequestedTurn(sessionId: string): void {
		const reveal = takeAgentTurnReveal(sessionId);
		if (reveal) {
			this.revealTurnMatch(reveal, 0);
		}
	}

	private revealTurnMatch(reveal: IAgentTurnReveal, attempt: number): void {
		const index = this.messages.findIndex(message => message.kind === 'user' && message.id === reveal.turnId);
		const turn = index >= 0 ? this.userTurnAt(index) : undefined;
		if (!turn && attempt < 20) {
			// The thread renders a moment after the chat loads.
			this.turnRevealTimer.value = disposableTimeout(() => this.revealTurnMatch(reveal, attempt + 1), 50);
			return;
		}
		if (reveal.find) {
			this.findWidget.reveal(reveal.find, false);
			// The widget went to the chat's first match; start from the picked turn instead.
			const at = turn ? this.findMatches.findIndex(match => turn.compareDocumentPosition(match) & Node.DOCUMENT_POSITION_FOLLOWING) : -1;
			if (at >= 0) {
				this.currentFindIndex = at;
				this.highlightCurrentMatch();
				void this.findWidget.updateResultCount();
				return;
			}
		}
		turn?.scrollIntoView({ block: 'start', inline: 'nearest' });
		if (turn && reveal.flash) {
			turn.classList.add('volt-artifact-flash');
			this.turnRevealTimer.value = disposableTimeout(() => turn.classList.remove('volt-artifact-flash'), 1200);
		}
	}

	/**
	 * Opening a chat starts its CLI agent shortly after, not only when the composer is focused, so a
	 * send from a driver or a quick click skips the cold start (spawn, initialize, session/new).
	 * No-op for native models; the runtime caps idle agents.
	 */
	private schedulePrewarm(delay = PREWARM_ON_OPEN_MS): void {
		this.prewarmTimer?.dispose();
		this.prewarmTimer = disposableTimeout(() => {
			this.prewarmTimer?.dispose();
			this.prewarmTimer = undefined;
			if (this.isVisible() && !this.isStreaming() && this.composerCanSend() && this.container) {
				// A chat only restored with the window (no key or click yet) warms for a short while only (see UNTOUCHED_WARM_TTL_MS).
				this.prewarmAgent(hasUserInput(getWindow(this.container)) ? undefined : UNTOUCHED_WARM_TTL_MS);
			}
		}, delay);
	}

	/**
	 * A sign that a message may come that is not a press or a key: the pointer reaching the composer, the window
	 * coming to the front. A chat whose agent is stopped starts it now, short-lived (UNTOUCHED_WARM_TTL_MS): the
	 * click and the keys that follow keep it, and nothing stays up if they never come.
	 */
	private prewarmOnIntent(): void {
		const now = Date.now();
		if (!intentWantsPrewarm(now, this.intentWarmedAt, this.prewarmedAt) || !this.container || !this.isVisible() || this.isStreaming() || !this.composerCanSend()) {
			return;
		}
		this.intentWarmedAt = now;
		this.prewarmAgent(UNTOUCHED_WARM_TTL_MS);
	}

	/**
	 * The user reading the chat (the pointer moving, the wheel turning in it) keeps its live agent: its 20 s idle
	 * stop counts from now, so a follow-up typed after reading the reply finds it up. Starts nothing for a chat
	 * whose agent is stopped (reading an old chat costs no agent); asks at most every PREWARM_INTENT_GAP_MS.
	 */
	private keepAgentForReader(): void {
		const now = Date.now();
		if (now - this.readerKeptAt < PREWARM_INTENT_GAP_MS || !this.isVisible() || this.isStreaming()) {
			return;
		}
		this.readerKeptAt = now;
		this.runtime.prewarmAgent(this.sessionKey, this.modelAuto ? undefined : (this.currentModel || undefined), normalizeVoltMode(this.currentMode) as VoltMode, { keepOnly: true });
	}

	/** With `ttlMs`, the warm agent stops after that long unless a later prewarm (the user acting) keeps it. */
	private prewarmAgent(ttlMs?: number): void {
		// A short-lived warm is followed by a full one on the first keystroke.
		this.prewarmedAt = ttlMs === undefined ? Date.now() : 0;
		// The turn's workspace summary (its git status) is read now too, so the send finds it ready.
		void this.commandService.executeCommand(WORKSPACE_SNAPSHOT_COMMAND_ID, this.sessionKey).catch(() => undefined);
		this.runtime.prewarmAgent(this.sessionKey, this.modelAuto ? undefined : (this.currentModel || undefined), normalizeVoltMode(this.currentMode) as VoltMode, ttlMs === undefined ? undefined : { ttlMs });
		this.refreshMcpApprovals();
	}

	/** The chat's project MCP servers waiting for approval, for the model and mode the composer would send with. */
	private refreshMcpApprovals(): void {
		this.mcpApprovalCard?.refresh(this.sessionKey, this.modelAuto ? undefined : (this.currentModel || undefined), normalizeVoltMode(this.currentMode) as VoltMode);
	}

	override clearInput(): void {
		this.cancelQueueEdit();
		this.prewarmTimer?.dispose();
		this.prewarmTimer = undefined;
		this.persistInputState();
		this.saveComposerView();
		const input = this.input;
		if (input instanceof AgentEditorInput) {
			// The chat being left forgets its composer zoom and height, as it always has.
			input.composerZoomed = false;
			input.composerHeight = undefined;
		}
		super.clearInput();
		// Switching chats calls setInput straight after this. Hiding the tools and resetting the
		// composer first would lay the pane out twice, so only a pane left empty gets the teardown.
		this.clearTeardownPending = true;
		queueMicrotask(() => {
			if (!this.clearTeardownPending || this._store.isDisposed) {
				return;
			}
			this.clearTeardownPending = false;
			this.surfaceHost.present(undefined);
			this.setComposerZoomed(false);
			this.publishShownChat(undefined);
			this.shownWatch.clear();
		});
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		// A hidden pane shows no chat: the agent server goes back to sending its changes now and then.
		const input = this.input;
		this.shownWatch.value = visible && input instanceof AgentEditorInput && input === this.stateInput ? input.controller.watch?.() : undefined;
	}

	override layout(dimension: Dimension): void {
		// A side chat opened in another chat's tools uses the compact chat chrome; a subagent's chat
		// keeps its transcript there, since it is opened to watch the subagent work.
		this.syncHostedChrome();
		// Only the main chat shows the background picture: not one in another chat's tools or in a board's dock.
		this.container.classList.toggle('backdrop-host', !this.container.closest('.volt-agent-tools-area, .volt-agent-toolless'));
		this.container.style.height = `${dimension.height}px`;
		this.layoutWidth = dimension.width;
		this.surfaceHost.layout(dimension);
		this.layoutInputEditor();
		this.syncThreadScroll();
		this.findWidget?.layout(dimension.width);
	}

	override focus(): void {
		if (this.editingUserIndex !== undefined) {
			this.editEditor?.focus();
			return;
		}
		this.inputEditor?.focus();
	}

	override getControl(): ICodeEditor | undefined {
		return this.inputEditor;
	}

	revealFind(): void {
		this.findWidget.reveal();
	}

	hideFind(): void {
		this.findWidget.hide();
	}

	findNext(): void {
		this.findWidget.show();
		this.findWidget.find(false);
	}

	findPrevious(): void {
		this.findWidget.show();
		this.findWidget.find(true);
	}

	get findState() {
		return this.findWidget.state;
	}

	findInThread(previous: boolean): void {
		this.applyFindHighlights(true, previous);
	}

	findFirstInThread(): void {
		this.currentFindIndex = 0;
		this.applyFindHighlights(false);
	}

	onFindQueryChanged(): boolean {
		this.currentFindIndex = 0;
		return this.applyFindHighlights(false);
	}

	getFindResultCount(): { resultIndex: number; resultCount: number } {
		return {
			resultIndex: this.findMatches.length ? this.currentFindIndex : 0,
			resultCount: this.findMatches.length,
		};
	}

	getSelectedThreadText(): string | undefined {
		const selection = getWindow(this.threadEl).getSelection();
		if (!selection || selection.isCollapsed || !selection.rangeCount) {
			return undefined;
		}
		const text = selection.toString();
		if (!text || text.includes('\n')) {
			return undefined;
		}
		const node = selection.anchorNode;
		if (!node || !this.threadEl.contains(node)) {
			return undefined;
		}
		return text;
	}

	focusAfterFindClosed(): void {
		this.clearFindHighlights();
		this.inputEditor?.focus();
	}

	private applyFindHighlights(move: boolean, previous = false): boolean {
		const query = this.findWidget?.getQuery() ?? '';
		this.clearFindHighlights();
		if (!query) {
			return false;
		}
		this.flushDeferredHead();

		const regex = this.buildFindRegex(query);
		if (!regex) {
			return false;
		}
		for (const tree of this.turnFilesTrees) {
			tree.drawIn(this.threadContent);
		}

		const textNodes: Text[] = [];
		for (const root of this.threadContent.querySelectorAll('.volt-agent-searchable')) {
			const walker = this.threadInner.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			let current: Node | null;
			while ((current = walker.nextNode())) {
				if (current.textContent) {
					textNodes.push(current as Text);
				}
			}
		}

		const matches: HTMLElement[] = [];
		for (const textNode of textNodes) {
			const text = textNode.data;
			regex.lastIndex = 0;
			const ranges: { start: number; end: number }[] = [];
			let match: RegExpExecArray | null;
			while ((match = regex.exec(text)) !== null) {
				if (!match[0].length) {
					regex.lastIndex++;
					continue;
				}
				ranges.push({ start: match.index, end: match.index + match[0].length });
			}
			if (!ranges.length || !textNode.parentNode) {
				continue;
			}

			const fragment = this.threadInner.ownerDocument.createDocumentFragment();
			let last = 0;
			for (const range of ranges) {
				if (range.start > last) {
					fragment.appendChild(this.threadInner.ownerDocument.createTextNode(text.slice(last, range.start)));
				}
				const mark = this.threadInner.ownerDocument.createElement('span');
				mark.className = 'volt-agent-find-match';
				mark.textContent = text.slice(range.start, range.end);
				matches.push(mark);
				fragment.appendChild(mark);
				last = range.end;
			}
			if (last < text.length) {
				fragment.appendChild(this.threadInner.ownerDocument.createTextNode(text.slice(last)));
			}
			textNode.parentNode.replaceChild(fragment, textNode);
		}

		this.findMatches = matches;
		if (!matches.length) {
			this.currentFindIndex = 0;
			return false;
		}

		if (move) {
			this.currentFindIndex = previous
				? (this.currentFindIndex - 1 + matches.length) % matches.length
				: (this.currentFindIndex + 1) % matches.length;
		} else {
			this.currentFindIndex = Math.min(this.currentFindIndex, matches.length - 1);
		}

		this.highlightCurrentMatch();
		return true;
	}

	private highlightCurrentMatch(): void {
		for (const [index, el] of this.findMatches.entries()) {
			el.classList.toggle('volt-agent-find-match-current', index === this.currentFindIndex);
		}
		this.findMatches[this.currentFindIndex]?.scrollIntoView({ block: 'center', inline: 'nearest' });
		this.scheduleScrollSync();
	}

	private clearFindHighlights(): void {
		for (const match of this.findMatches) {
			const parent = match.parentNode;
			if (!parent) {
				continue;
			}
			parent.replaceChild(this.threadInner.ownerDocument.createTextNode(match.textContent ?? ''), match);
			parent.normalize();
		}
		this.findMatches = [];
	}

	private buildFindRegex(query: string): RegExp | undefined {
		try {
			const flags = this.findWidget.getCaseSensitive() ? 'g' : 'gi';
			let source = this.findWidget.getRegex() ? query : escapeRegExpCharacters(query);
			if (this.findWidget.getWholeWord()) {
				source = `\\b${source}\\b`;
			}
			return new RegExp(source, flags);
		} catch {
			return undefined;
		}
	}

	override dispose(): void {
		this.publishShownChat(undefined);
		agentReadAloud.stop();
		for (const sessionId of [...this.stashedThreads.keys()]) {
			this.dropStashedThread(sessionId);
		}
		this.settledListeners.dispose();
		this.tailListeners.dispose();
		this.reuse.dispose();
		this.eventDisposable?.dispose();
		this.clockTimer.clear();
		this.statusRotateTimer?.dispose();
		this.renderHandle?.dispose();
		this.fadeFrame?.dispose();
		this.slowTurnTimer?.dispose();
		this.textQuietTimer?.dispose();
		this.contextUsageTimer?.dispose();
		this.draftUsageTimer?.dispose();
		this.scrollSyncFrame?.dispose();
		this.prewarmTimer?.dispose();
		this.dismissSnapshotPreview();
		if (this.inputModel && !this.inputModel.isDisposed()) {
			this.inputModel.dispose();
		}
		super.dispose();
	}

	/** The project this agent runs in: its bound project, else the active one. */
	private boundProjectId(): string | undefined {
		const input = this.input instanceof AgentEditorInput ? this.input : undefined;
		return (input ? this.sessionContext.bindingFor(input.sessionId)?.projectId : undefined) ?? this.sessionContext.activeProject?.id;
	}

	private cloningProject(): IVoltProject | undefined {
		const id = this.boundProjectId();
		const project = id ? this.voltProjects.get(id) : undefined;
		return project?.state.kind === 'cloning' ? project : undefined;
	}

	private waitForClone(projectId: string): void {
		if (this.waitingForClone === projectId) {
			return;
		}
		this.waitingForClone = projectId;
		const threadId = this.sessionKey;
		void this.voltProjects.whenReady(projectId).then(ready => {
			this.waitingForClone = undefined;
			if (!ready) {
				// The files never came: what was queued waits for the user instead of failing at once.
				void this.orchestrator.dispatch({ type: 'queue.pause', threadId, reason: 'stopped' });
			}
			void this.orchestrator.dispatch({ type: 'thread.block', threadId, reason: undefined });
			if (this._store.isDisposed) {
				return;
			}
			this.renderCloneBanner();
			this.updateSendButton();
		});
	}

	/** "Cloning volt… 42%" above the composer while the project's files arrive. */
	private renderCloneBanner(): void {
		const banner = this.cloneBanner;
		if (!banner) {
			return;
		}
		const id = this.boundProjectId();
		const project = id ? this.voltProjects.get(id) : undefined;
		const state = project?.state;
		banner.classList.toggle('hidden', !project || !state || state.kind === 'ready');
		banner.classList.toggle('error', state?.kind === 'error');
		if (!project || !state || state.kind === 'ready') {
			banner.replaceChildren();
			delete banner.dataset.kind;
			return;
		}
		// Progress ticks only change the text: rebuilding the spinner each tick restarts its animation.
		if (banner.dataset.kind !== state.kind) {
			banner.dataset.kind = state.kind;
			banner.replaceChildren();
			append(banner, $('span.icon')).appendChild(renderIcon(state.kind === 'cloning' ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.warning));
			append(banner, $('span.text'));
			(append(banner, $('button.action')) as HTMLButtonElement).type = 'button';
		}
		const text = banner.querySelector<HTMLElement>('.text')!;
		const action = banner.querySelector<HTMLButtonElement>('.action')!;
		if (state.kind === 'cloning') {
			text.textContent = this.queuedItems.length
				? localize('voltAgent.cloningQueued', "Cloning {0}... {1}% · your prompt runs when it finishes", project.name, state.percent)
				: localize('voltAgent.cloning', "Cloning {0}... {1}%", project.name, state.percent);
			text.title = state.message ?? '';
			action.textContent = localize('voltAgent.cancelClone', "Cancel");
			action.onclick = () => void this.commandService.executeCommand(VoltProjectCommands.cancelClone, project.id);
		} else {
			text.textContent = localize('voltAgent.cloneFailedBanner', "Could not clone {0}: {1}", project.name, state.message);
			text.title = state.message;
			action.textContent = localize('voltAgent.retryClone', "Retry");
			action.onclick = () => void this.commandService.executeCommand(VoltProjectCommands.retryClone, project.id);
		}
	}

	/** Above the transcript when this chat is one run of a model comparison: a way back to it. */
	private renderRunGroupBar(): void {
		const bar = this.runGroupBar;
		if (!bar) {
			return;
		}
		const service = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentRunGroupService));
		if (service && !this.runGroupBarStore.value) {
			this.runGroupBarStore.value = service.onDidChange(() => this.renderRunGroupBar());
		}
		const group = service?.groupOf(this.sessionKey);
		bar.classList.toggle('hidden', !group);
		bar.replaceChildren();
		if (!group) {
			return;
		}
		const back = append(bar, $('button.volt-agent-group-back')) as HTMLButtonElement;
		back.type = 'button';
		back.appendChild(renderIcon(Codicon.layers));
		append(back, $('span')).textContent = localize('voltAgent.backToCompare', "Compare · {0}", group.title);
		setAgentTooltip(back, localize('voltAgent.backToCompareTooltip', "Back to the comparison"));
		back.onclick = () => void this.commandService.executeCommand(OPEN_RUN_GROUP_COMMAND_ID, group.id);
	}

	/** The chat's own worktree once it has one, else the project's checkout. */
	private statusBranch(): IAgentStatusBranch {
		const session = this.runtime.getOrCreateSession(this.sessionKey);
		if (session.worktreePath) {
			return { name: session.worktreeBranch, worktree: true, path: session.worktreePath };
		}
		const branch = this.landingChrome?.getBranch() ?? {};
		return { name: branch.name, detached: branch.detached, worktree: false };
	}

	private async openMoveMenu(anchor: HTMLElement): Promise<void> {
		const root = this.sessionContext.rootFor(this.sessionKey);
		if (!root) {
			return;
		}
		const listing = await this.worktrees.git(root.fsPath, ['worktree', 'list', '--porcelain']);
		if (listing.exitCode !== 0) {
			this.notificationService.warn(listing.stderr.trim() || localize('voltAgent.move.noWorktrees', "Could not list this project's worktrees."));
			return;
		}
		showAgentMoveMenu(this.contextViewService, anchor, {
			current: this.runtime.workingFolder(this.sessionKey),
			worktrees: parseWorktreeList(listing.stdout),
			onPick: spec => void this.moveChat(spec),
		});
	}

	private async moveChat(spec: IWorkspaceMoveSpec): Promise<void> {
		const result = await this.orchestrator.move(this.sessionKey, spec, { by: 'user' });
		if (result.outcome === 'rejected') {
			this.notificationService.warn(result.reason ?? localize('voltAgent.move.rejected', "This chat cannot move now."));
		} else if (result.outcome === 'queued') {
			this.notificationService.info(localize('voltAgent.move.queued', "The chat moves when its current turn ends."));
		}
	}

	/** The chat this pane shows (a new chat's id before its first message). */
	get chatSessionKey(): string {
		return this.sessionKey;
	}

	chatIsEmpty(): boolean {
		return this.messages.length === 0;
	}

	private get sessionKey(): string {
		const path = (this.input as AgentEditorInput | undefined)?.resource.path ?? String(getWindow(this.container).vscodeWindowId);
		return path.replace(/\//g, '') || 'agent';
	}
}

const ATTACH_DRAG_TYPES: readonly string[] = [DataTransfers.FILES, DataTransfers.RESOURCES, CodeDataTransfers.EDITORS, CodeDataTransfers.FILES, Mimes.uriList];

/** Files from the OS, or files and tabs dragged inside the app; not text. */
function isAttachDrag(e: DragEvent): boolean {
	const types = e.dataTransfer?.types ?? [];
	return ATTACH_DRAG_TYPES.some(type => types.includes(type));
}

/** The pasted, dropped and picked images and videos of a sent prompt, in text order. */
function userMessageMedia(message: IAgentUserMessage): IAgentDisplayMention[] {
	return message.mentions?.filter(mention => (mention.kind === 'image' && !!mention.image?.bytes?.byteLength) || (mention.kind === 'video' && !!mention.video)) ?? [];
}

/** What the queue row shows: the text the user typed, not the agent-facing serialization. */
function queuedPreview(item: IOrchQueueItem): string {
	const display = item.prompt.display as { text?: unknown } | undefined;
	return typeof display?.text === 'string' && display.text.trim() ? display.text : item.prompt.text;
}

/** The checkpoint service registers its commands when it loads; until then the checkpoint UI stays hidden. */
function hasCommand(id: string): boolean {
	return !!CommandsRegistry.getCommand(id);
}

function tooltipDir(path: string): string | undefined {
	const folder = dirname(path.replace(/\\/g, '/'));
	return !folder || folder === '.' ? undefined : folder;
}

/** Review Changes: a sheet with a plus over a minus, a second sheet behind it, in the header's icon colour. */
function createTurnFilesReviewIcon(doc: Document): SVGSVGElement {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = doc.createElementNS(ns, 'svg');
	svg.classList.add('volt-agent-turn-files-review-icon');
	for (const [name, value] of Object.entries({ width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
		svg.setAttribute(name, value);
	}
	for (const d of ['M6 7h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z', 'M8 3h10a2 2 0 0 1 2 2v12', 'M10 10.5v4M8 12.5h4', 'M8 17.5h4']) {
		const path = doc.createElementNS(ns, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}
