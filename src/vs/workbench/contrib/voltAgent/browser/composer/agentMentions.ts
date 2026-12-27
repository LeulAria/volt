/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, DragAndDropObserver, getDomNodePagePosition, getWindow } from '../../../../../base/browser/dom.js';
import { IKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { compareFileNamesDefault } from '../../../../../base/common/comparers.js';
import { IMatch, matchesFuzzy } from '../../../../../base/common/filters.js';
import { compareItemsByFuzzyScore, FuzzyScorerCache, IItemAccessor, prepareQuery, scoreItemFuzzy } from '../../../../../base/common/fuzzyScorer.js';
import { IExpression, match as glob } from '../../../../../base/common/glob.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/path.js';
import { dirname, isEqual, isEqualOrParent, relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ICodeEditor, IEditorMouseEvent, MouseTargetType } from '../../../../../editor/browser/editorBrowser.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { IPosition } from '../../../../../editor/common/core/position.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { IModelDeltaDecoration, TrackedRangeStickiness } from '../../../../../editor/common/model.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService, ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { extractEditorsDropData, getPathForFile } from '../../../../../platform/dnd/browser/dnd.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { EditorResourceAccessor } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IHistoryService } from '../../../../services/history/common/history.js';
import { ISearchService } from '../../../../services/search/common/search.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService, IVoltMcpServerStatus } from '../../../../services/voltRuntime/common/runtime.js';
import { attachmentSavedLine, fileTypeLabel, formatAttachmentSize, MAX_FILE_ATTACHMENT_BYTES } from '../../../../services/voltRuntime/common/fileAttachments.js';
import { extensionForMime } from '../../../../services/voltRuntime/common/history/agentHistoryLog.js';
import { searchFilesAndFolders } from '../../../search/browser/searchFilesAndFolders.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { compactSessionAge } from '../home/agentHomeModel.js';
import { AgentMentionMenu, AgentMentionMenuContent, AgentMentionRow, IAgentMentionFileRow, IAgentMentionSearch, IAgentMentionTreeEntry } from './agentMentionMenu.js';
import { MentionCodePreview } from './mentionCodePreview.js';
import { AgentAttachmentStore } from './agentAttachmentStore.js';
import { attachmentRoute, countLines, fileChipDetail, heicJpegName, IAgentFilePayload, isTextAttachment, largePasteBytes, PASTED_TEXT_NAME, shouldFoldPaste, storageMime } from './agentFileAttachments.js';
import { fileToolBlock, IFileToolGroup } from '../../common/fileTools.js';
import { formatLineCount, guessPastedLanguage, pastedFileName } from '../../common/agentPastedText.js';
import { AGENT_LARGE_PASTE_SETTING } from '../../common/agentComposerSettings.js';
import { PastedTextPreview } from './agentPastedTextPreview.js';
import { AgentImageStrip, formatImageSize, imageExtension, imageThumbClass } from './agentImageAttachments.js';
import { fitImageStripToOneRow } from '../editor/agentMessageImageRow.js';
import { AgentImageViewer, showAgentImageViewer } from './agentImageViewer.js';
import { citationLabel, IAgentCitation, serializeChatSelection, withCitationComment } from './agentCitation.js';
import { showCitationCommentEditor } from './agentCitationComment.js';
import { STUDIO_FILE_EXTENSION } from '../../../../services/voltRuntime/common/studio/studioProject.js';
import { IAgentTerminalQuote, serializeTerminalSelection, terminalQuoteLabel, terminalQuoteSource } from './agentTerminalQuote.js';
import { IAgentTerminalCopyService } from '../terminals/agentTerminalCopy.js';
import { formatDuration, IAgentVideoFrame, ITimeRange, mapRangesToSource, MAX_VIDEO_BYTES, normalizeVideoMime, probeVideo, rangesDuration, videoExtensionForMime, videoMimeForExtension } from './agentVideoAttachments.js';
import { AgentVideoViewer, IAgentVideoClip, showAgentVideoViewer } from './agentVideoViewer.js';
import { IAgentCustomizeService, IAgentSlashItem } from '../customize/agentCustomizeService.js';
import { CANVAS_ENABLED_SETTING, SCRATCH_ENABLED_SETTING } from '../../common/canvasScratchSettings.js';
import { describeForAgent } from '../../common/scratchBoard/scratchDescribe.js';
import { boardDisplayTitle } from '../../common/scratchBoard/scratchIndex.js';
import { IScratchBoardService } from '../scratchBoard/scratchBoardService.js';
import { OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, OPEN_SCRATCH_BOARD_COMMAND_ID, ScratchBoardEditorInput } from '../scratchBoard/scratchBoardInput.js';
import { IScratchSessionLinks } from '../scratchBoard/scratchSessionLinks.js';
import { OPEN_CANVAS_COMMAND_ID } from '../visuals/canvas/canvasCard.js';
import { REVEAL_BROWSER_ELEMENT_COMMAND_ID } from '../preview/browserCommentStore.js';
import { IVoltCanvasService } from '../visuals/canvas/canvasService.js';
import { IAgentDevicesService, IDeviceTarget, IHostDevices } from '../devices/agentDevicesService.js';
import { OPEN_DEVICE_PREVIEW_COMMAND_ID } from '../workspace/agentSurfaceMenu.js';
import { describeDevice } from '../../common/agentDevices.js';
import { agentMentionBlock, IOrchestraMachine, LOCAL_MACHINE_ID, localMachine, machineMentionBlock, MENTION_COUNCIL_VALUE, MENTION_TEAM_VALUE, ORCHESTRA_FEATURE_ID, runnerMachine } from '../../../../services/voltRuntime/common/orchestration/orchestra.js';
import { attachedChatBlock } from '../../../../services/voltRuntime/common/orchestration/agentFleet.js';
import { ORCH_MACHINE_CAPACITY_SETTING, parseMachineCapacity } from '../../../../services/voltRuntime/common/orchestration/machineCapacity.js';
import { IAgentCloudTasksService } from '../../../../services/voltRuntime/browser/cloud/agentCloudTasksService.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../voltSettings/browser/voltSettingsEditorInput.js';
import type { ICanvasDoc } from '../visuals/canvas/canvasModel.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { AgentSlashMenu, rankSlashItems } from './agentSlashMenu.js';
import { AgentSkillHoverCard } from './agentSkillHoverCard.js';
import { decodeVoltContextDrag, REVEAL_VOLT_PART_COMMAND_ID, VOLT_CONTEXT_MIME, voltPartIdFromContext } from '../../../voltCustomize/common/voltCustomizeContext.js';
import { IVoltFeatureService } from '../../../voltCustomize/common/voltFeatures.js';
import { IVoltQueryCache } from '../../../../services/voltRuntime/browser/queryCache.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { listQuery, repoQuery } from '../pullRequests/agentPullRequestsViewPane.js';
import { prStateIcon } from '../pullRequests/agentPullRequestUi.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { visibleLinks } from '../../common/agentPullRequests.js';
import { filterPullRequests, IAgentMentionPullRequest, mentionTokenBefore, mergePullRequestLists, pullRequestMentionText, pullRequestOpenTarget, pullRequestWebUrl } from './agentPullRequestMentions.js';

export type { IAgentMentionPullRequest } from './agentPullRequestMentions.js';

/**
 * `action`: a prompt Volt sent for a button (Generate Draft Commits); the chip stands for it and `value` holds the prompt.
 * `pullRequest`: a `#123` picked from the `#` menu; `value` holds its URL.
 * `tool`: something an agent can do to the file a comment is on (see fileTools.ts); `value` holds how.
 * `media`: a part of a video or of a Studio project the user pointed the chat at; `value` holds the reference the agent reads.
 */
export type AgentMentionKind = 'file' | 'folder' | 'terminal' | 'chat' | 'branch' | 'browser' | 'image' | 'video' | 'mcp' | 'selection' | 'skill' | 'scratch' | 'canvas' | 'action' | 'device' | 'machine' | 'agent' | 'media' | 'pullRequest' | 'tool';

/**
 * What the video tab or the Studio points a chat at: a clip, a range, a frame, a whole file or
 * project. The composer shows `label` on a chip; the agent reads `value` in its place.
 */
export interface IAgentMediaReference {
	/** Short, for a person: a clip's name and its times, or a file's name. */
	readonly label: string;
	/** The reference as the agent reads it: paths, clip ids, times, the tools to look with. */
	readonly value: string;
	/** The video or the Studio project; clicking the chip opens it. A Studio project gets the Studio's icon. */
	readonly resource?: URI;
}

export interface IAgentImagePayload {
	id: string;
	mime: string;
	bytes: Uint8Array;
	/** The file name shown on the chip (`image.png`). */
	name?: string;
	/** Where a copy is saved on disk, so the agent's tools can open the file. */
	path?: string;
	/**
	 * The stored attachment these bytes were read from, on an image loaded from a chat's history.
	 * The agent server sends such an image to a window as this reference instead of its bytes.
	 */
	ref?: string;
}

/**
 * A video in the prompt. Models take images, not video, so the agent gets stills spread over the
 * clip plus the clip's path for its tools.
 */
export interface IAgentVideoPayload {
	id: string;
	mime: string;
	name: string;
	/** Size of the clip in bytes. */
	size: number;
	/** The clip in memory. Left out after a reload, when the viewer reads `path`. */
	bytes?: Uint8Array;
	/** The clip on disk: the dropped file, or a saved copy of a pasted or trimmed one. */
	path?: string;
	duration?: number;
	/** A small still for the chip and the strip. */
	poster?: Uint8Array;
	/** Stills spread over the clip, sent to the model as images. */
	frames?: readonly IAgentVideoFrame[];
	/** For an edited clip: the parts of the original file it is made of, in order. */
	trim?: { segments: readonly ITimeRange[]; sourceName: string };
}

export interface IAgentMention {
	id: string;
	kind: AgentMentionKind;
	label: string;
	value?: string;
	accent?: number;
	decorationId?: string;
	resource?: URI;
	range?: { startLineNumber: number; endLineNumber: number };
	image?: IAgentImagePayload;
	video?: IAgentVideoPayload;
	/** A file attached to the prompt (kind `file`): saved in the attachment store, not a project path. */
	file?: IAgentFilePayload;
	/** `selection` only: where the quote came from and the user's comment on it. */
	citation?: IAgentCitation;
	/** `terminal` only: text copied out of a terminal, and which terminal (`value` holds the block the agent reads). */
	terminalQuote?: IAgentTerminalQuote;
	/** `skill` only: the `/` entry the token stands for (`value` holds its name). */
	slash?: IAgentSlashItem;
	/** `skill` only: kept on for every message (picked with Alt+Enter). */
	mode?: boolean;
	/** `pullRequest` only: the pull request the chip stands for. */
	pullRequest?: IAgentMentionPullRequest;
}

export const BROWSER_MENTION_COLORS = ['#89b4fa', '#a6e3a1', '#94e2d5', '#fab387', '#74c7ec', '#cba6f7', '#f9e2af', '#f5c2e7'] as const;
const BROWSER_MENTION_ACCENTS = BROWSER_MENTION_COLORS.length;

export function browserMentionColor(accent = 0): string {
	return BROWSER_MENTION_COLORS[((accent % BROWSER_MENTION_ACCENTS) + BROWSER_MENTION_ACCENTS) % BROWSER_MENTION_ACCENTS];
}

export interface IAgentDisplayMention {
	label: string;
	accent?: number;
	kind: AgentMentionKind;
	value?: string;
	resource?: URI;
	range?: { startLineNumber: number; endLineNumber: number };
	image?: IAgentImagePayload;
	video?: IAgentVideoPayload;
	file?: IAgentFilePayload;
	citation?: IAgentCitation;
	terminalQuote?: IAgentTerminalQuote;
	pullRequest?: IAgentMentionPullRequest;
}

function toDisplayMention(mention: IAgentMention): IAgentDisplayMention {
	return {
		label: mention.label,
		accent: mention.accent,
		kind: mention.kind,
		value: mention.value,
		resource: mention.resource,
		range: mention.range,
		image: mention.image,
		video: mention.video,
		file: mention.file,
		citation: mention.citation,
		terminalQuote: mention.terminalQuote,
		pullRequest: mention.pullRequest,
	};
}

export { imageAttachmentsFromMentions, resourceAttachmentsFromMentions, videoFrameName } from './agentMentionImages.js';
export type { IAgentImageAttachment } from './agentMentionImages.js';

/** @ Agents and @ Machines go with the Orchestra feature's tools while `volt.orchestra` is off. */
export function orchestraMentionsShown(features: IVoltFeatureService | undefined): boolean {
	return features?.isEnabled(ORCHESTRA_FEATURE_ID) !== false;
}

/**
 * `[Image #1 "image.png" is saved at: /path]` for each image in a prompt, a line per video
 * naming its stills, and `[File #1 "report.pdf" (PDF, 2.1 MB) is saved at: /path]` per attached
 * file. The model gets the pixels as image blocks; the paths let its tools open the files (copy
 * one into the repo, cut a video with ffmpeg, read a folded paste, unzip an archive).
 */
export function attachmentPathLines(mentions: readonly IAgentDisplayMention[]): string[] {
	const lines: string[] = [];
	let images = 0;
	let videos = 0;
	let files = 0;
	for (const mention of mentions) {
		const fsPath = mention.resource?.scheme === 'file' ? mention.resource.fsPath : undefined;
		if (mention.file) {
			files += 1;
			const file = mention.file;
			const line = attachmentSavedLine({ kind: 'file', name: mention.label, size: file.size, mime: file.mime, path: file.path, pasted: file.pasted, lines: file.lines, languageLabel: file.languageLabel }, files);
			if (line) {
				lines.push(line);
			}
		} else if (mention.kind === 'image' && mention.image) {
			images += 1;
			const path = mention.image.path ?? fsPath;
			if (path) {
				lines.push(`[Image #${images} "${mention.label}" is saved at: ${path}]`);
			}
		} else if (mention.kind === 'video' && mention.video) {
			videos += 1;
			const video = mention.video;
			const path = video.path ?? fsPath;
			const facts: string[] = [];
			if (video.duration) {
				facts.push(`${video.duration.toFixed(1)}s`);
			}
			if (video.trim?.segments.length) {
				// allow-any-unicode-next-line
				const parts = video.trim.segments.map(part => `${formatDuration(part.start, true)}–${formatDuration(part.end, true)}`);
				facts.push(parts.length === 1
					? `cut from ${parts[0]} of "${video.trim.sourceName}"`
					: `joined from ${parts.join(', ')} of "${video.trim.sourceName}"`);
			}
			const stills = video.frames?.length
				? `. Stills at ${video.frames.map(frame => formatDuration(frame.time, true)).join(', ')} are attached as images`
				: '';
			lines.push(`[Video #${videos} "${mention.label}"${facts.length ? ` (${facts.join(', ')})` : ''}${path ? ` is saved at: ${path}` : ''}${stills}]`);
		}
	}
	return lines;
}

/** Copies mention metadata and image bytes so another composer can own the payload. */
export function cloneDisplayMentions(mentions: readonly IAgentDisplayMention[]): IAgentDisplayMention[] {
	return mentions.map(mention => ({
		label: mention.label,
		accent: mention.accent,
		kind: mention.kind,
		value: mention.value,
		resource: mention.resource,
		range: mention.range ? { ...mention.range } : undefined,
		image: mention.image ? {
			id: mention.image.id,
			mime: mention.image.mime,
			bytes: mention.image.bytes.slice(),
			name: mention.image.name,
			path: mention.image.path,
		} : undefined,
		// Videos are large and never changed in place (an edit makes a new payload), so the bytes are shared.
		video: mention.video ? { ...mention.video } : undefined,
		file: mention.file ? { ...mention.file } : undefined,
		citation: mention.citation ? { ...mention.citation } : undefined,
		terminalQuote: mention.terminalQuote ? { ...mention.terminalQuote } : undefined,
		pullRequest: mention.pullRequest ? { ...mention.pullRequest, repo: { ...mention.pullRequest.repo } } : undefined,
	}));
}

/** What the composer that owns a mention controller lends it. */
export interface IAgentMentionHost {
	/** The composer box; the @ panel spans its width. */
	readonly anchor?: HTMLElement;
	/** Project root: files are searched here and mention paths are relative to it. */
	root?(): URI | undefined;
	/** Opens a clicked file mention. Default: the active editor group. */
	openResource?(resource: URI, range?: { startLineNumber: number; endLineNumber: number }): void;
	/** The chat this composer belongs to; left out of the Chats list. */
	sessionId?(): string | undefined;
	/** Shows a cited quote in its reply. False when the reply or the words are gone. */
	openCitation?(citation: IAgentCitation, chip: HTMLElement | undefined): void;
	/** What agents can do to the file this composer comments on: `@` lists it first. */
	fileTools?(): readonly IFileToolGroup[];
	/** `/model`: opens the chat's model picker. */
	openModelPicker?(): void;
	/** The chat's model as the `/model` row shows it ("Grok 4.7"). */
	currentModelLabel?(): string | undefined;
}

/** `pullRequests`: what `#` opens, on its own (no Back, no categories). */
type MentionMenuView = 'root' | 'more' | 'files' | 'computer' | 'terminals' | 'chats' | 'boards' | 'canvases' | 'devices' | 'machines' | 'agents' | 'pullRequests' | DeviceMenuKind;

/** The device kinds `/device` and @ Devices open as submenus. */
type DeviceMenuKind = 'devices:ios' | 'devices:android' | 'devices:physical';

/** An entry of the folder This Mac shows. */
interface IComputerEntry {
	readonly resource: URI;
	readonly name: string;
	readonly isDirectory: boolean;
}

/** Listed first in the home folder, in this order. */
const HOME_FIRST = ['Desktop', 'Documents', 'Downloads'];
const THIS_MACHINE = isMacintosh ? localize('voltAgent.mention.thisMac', "This Mac") : localize('voltAgent.mention.thisPC', "This PC");

interface IMentionFile {
	readonly resource: URI;
	readonly kind: FileKind;
}

const MAX_FILE_ITEMS = 30;
const MAX_RECENT_ITEMS = 5;
const MAX_CHAT_ITEMS = 50;
/** Pull requests the `#` menu lists at most. */
const MAX_PULL_REQUEST_ITEMS = 50;
/** Boards matching what was typed after @, listed above the files. */
const MAX_ROOT_BOARD_ITEMS = 4;
/** An agent chat in the @ menu and on its chip: a paper plane drawn by CSS (agentEditor.css), not a codicon glyph. */
export const AgentChatMentionIcon = ThemeIcon.fromId('volt-agent-chat');
const MENU_SEARCH_DEBOUNCE_MS = 80;
/** A referenced chat is sent along, cut from the start past this size. */
const MAX_CHAT_CONTEXT_CHARS = 24_000;
/** A referenced terminal sends its last lines. */
const MAX_TERMINAL_LINES = 80;
/**
 * Commands the `/` menu runs. The ids live in agentEditorInput.ts and agentUsageEditor.ts, which
 * are not imported here: they pull in the whole editor.
 */
const CUSTOMIZE_COMMAND_ID = 'workbench.action.voltAgent.customize';
const USAGE_COMMAND_ID = 'workbench.action.voltAgent.usage';
const NEW_AGENT_COMMAND_ID = 'workbench.action.newAgent';
/** Stands in for the rest of the message in a command's text until the prompt is sent. */
const SLASH_ARGS_MARK = '\u0000ARGS\u0000';

/**
 * How a `/` token reads in the text the agent gets. Never a bare leading `/name`: CLI agents (Claude
 * Code, Codex) take that for one of their own commands. The instructions follow the prompt.
 */
function slashTagFor(item: Pick<IAgentSlashItem, 'name' | 'type'>): string {
	const word = item.type === 'builtin-command' ? 'command' : item.type;
	return `[/${item.name} ${word}]`;
}

/** Keeps the rows whose label contains the query, with the match highlighted. */
function filterRows(rows: readonly AgentMentionRow[], query: string): AgentMentionRow[] {
	return rows.flatMap(row => {
		if (row.kind !== 'item') {
			return [];
		}
		const labelMatches = matchesFuzzy(query, row.label);
		return labelMatches ? [{ ...row, labelMatches }] : [];
	});
}

function chipText(label: string): string {
	return label;
}

/**
 * Composer text with its chips, put on the clipboard beside the plain text. Pasting it into any
 * composer (another chat, another window) brings the chips back, images and files included.
 */
const COMPOSER_CLIP_MIME = 'application/vnd.volt.composer-clip+json';

interface IComposerClip {
	readonly version: 1;
	/** The copied text with each chip's label where the chip was. */
	readonly text: string;
	/** Where each chip's label starts in `text`. */
	readonly mentions: readonly { readonly offset: number; readonly mention: IAgentDisplayMention }[];
}

function encodeComposerClip(clip: IComposerClip): string {
	return JSON.stringify(clip, (_key, value) => value instanceof Uint8Array ? { $bytes: encodeBase64(VSBuffer.wrap(value)) } : value);
}

/**
 * Puts text and its chips on the clipboard as a composer clip, which any composer pastes back as
 * chips. Used by the composer's own copy and by copying a sent prompt out of the chat.
 */
export function setComposerClipData(data: DataTransfer, text: string, mentions: readonly { readonly offset: number; readonly mention: IAgentDisplayMention }[]): void {
	data.setData(COMPOSER_CLIP_MIME, encodeComposerClip({
		version: 1,
		text,
		// A video with a saved copy is pasted from that file, not carried in the clipboard.
		mentions: mentions.map(({ offset, mention }) => ({ offset, mention: mention.video?.path ? { ...mention, video: { ...mention.video, bytes: undefined } } : mention })),
	}));
}

function decodeComposerClip(raw: string): IComposerClip | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const clip = JSON.parse(raw, (_key, value) => value && typeof value === 'object' && typeof value.$bytes === 'string' && Object.keys(value).length === 1
			? decodeBase64(value.$bytes).buffer
			: value);
		return clip?.version === 1 && typeof clip.text === 'string' && Array.isArray(clip.mentions) ? clip : undefined;
	} catch {
		return undefined;
	}
}

export function mentionIconClasses(
	mention: Pick<IAgentDisplayMention, 'kind' | 'resource' | 'file'>,
	modelService: IModelService,
	languageService: ILanguageService,
): string[] {
	if (mention.file) {
		// By the name the user knows (the saved copy is named by its hash); a folded paste by its guessed type.
		const name = mention.file.pasted ? `pasted-text.${extensionForMime(mention.file.mime)}` : mention.file.name;
		return getIconClasses(modelService, languageService, URI.file(`/${name}`), FileKind.FILE);
	}
	if (mention.kind === 'folder') {
		return getIconClasses(modelService, languageService, mention.resource, FileKind.FOLDER);
	}
	if (mention.kind === 'file' || (mention.kind === 'image' && mention.resource)) {
		return getIconClasses(modelService, languageService, mention.resource, FileKind.FILE);
	}
	if (mention.kind === 'selection' || mention.kind === 'skill') {
		// A quote is drawn by CSS (a chat bubble); a `/skill` token has no icon.
		return [];
	}
	if (mention.kind === 'media') {
		// A Studio project by the Studio's icon, anything else as a video. `studio` picks the glyph in CSS.
		const studio = !!mention.resource && URI.revive(mention.resource).path.toLowerCase().endsWith(STUDIO_FILE_EXTENSION);
		return studio ? ['codicon', `codicon-${Codicon.layers.id}`, 'studio'] : ['codicon', `codicon-${Codicon.deviceCameraVideo.id}`];
	}
	const icon = mention.kind === 'image' ? Codicon.fileMedia
		: mention.kind === 'video' ? Codicon.deviceCameraVideo
			: mention.kind === 'terminal' ? Codicon.terminal
				: mention.kind === 'chat' ? AgentChatMentionIcon
					: mention.kind === 'mcp' ? Codicon.server
						: mention.kind === 'branch' ? Codicon.gitBranch
							: mention.kind === 'browser' ? Codicon.inspect
								: mention.kind === 'scratch' ? Codicon.notebook
									: mention.kind === 'canvas' ? Codicon.symbolColor
										: mention.kind === 'action' ? Codicon.gitCommit
											: mention.kind === 'device' ? Codicon.deviceMobile
												: mention.kind === 'machine' ? Codicon.server
													: mention.kind === 'agent' ? Codicon.hubot
														: mention.kind === 'pullRequest' ? Codicon.gitPullRequest
															: mention.kind === 'tool' ? Codicon.tools
																: Codicon.globe;
	return ['codicon', `codicon-${icon.id}`];
}

/** The whole quote, the comment, and what clicking does. */
function citationHover(citation: IAgentCitation): MarkdownString {
	const hover = new MarkdownString();
	for (const line of citation.quote.trim().split('\n')) {
		hover.appendMarkdown('> ');
		hover.appendText(line);
		hover.appendMarkdown('\n');
	}
	if (citation.comment) {
		hover.appendMarkdown('\n\n');
		hover.appendText(citation.comment);
	}
	hover.appendMarkdown('\n\n');
	hover.appendText(citation.messageId
		? localize('voltAgent.citationHoverHint', "Click to show it in the reply. Pencil to comment.")
		: localize('voltAgent.citationHoverHintNoSource', "Pencil to comment."));
	return hover;
}

/** The copied lines and the terminal they came from. */
function terminalQuoteHover(quote: IAgentTerminalQuote): MarkdownString {
	const hover = new MarkdownString();
	const lines = quote.text.replace(/\r\n?/g, '\n').trimEnd().split('\n');
	for (const line of lines.slice(0, 12)) {
		hover.appendMarkdown('> ');
		hover.appendText(line);
		hover.appendMarkdown('\n');
	}
	if (lines.length > 12) {
		hover.appendMarkdown('> ');
		hover.appendText(localize('voltAgent.terminalQuoteMore', "... {0} more lines", lines.length - 12));
		hover.appendMarkdown('\n');
	}
	hover.appendMarkdown('\n\n');
	hover.appendText(localize('voltAgent.terminalQuoteFrom', "Copied from terminal {0}", terminalQuoteSource(quote)));
	return hover;
}

/** `0:09 · 3.2 MB`, or just the size until the video is decoded. */
export function videoDetail(video: Pick<IAgentVideoPayload, 'duration' | 'size'>): string {
	return [video.duration ? formatDuration(video.duration) : undefined, formatImageSize(video.size)].filter(Boolean).join(' · ');
}

function truncateLabel(name: string, max = 22): string {
	return name.length <= max ? name : `${name.slice(0, Math.max(0, max - 3))}...`;
}

export class AgentMentionController extends Disposable {

	private readonly mentions: IAgentMention[] = [];
	private readonly mentionCatalog: IAgentMention[] = [];
	private readonly _onDidChangeMedia = this._register(new Emitter<void>());
	/** An image or video was added, removed or edited. */
	readonly onDidChangeMedia: Event<void> = this._onDidChangeMedia.event;
	private mediaKeys = '';
	private readonly imageStrips: AgentImageStrip[] = [];
	/** Videos still being decoded for their stills; a send waits for them. */
	private readonly videoPreparations = new Map<IAgentVideoPayload, Promise<void>>();
	/** Attached files still being saved; a send waits for their paths. */
	private readonly filePreparations = new Map<IAgentFilePayload, Promise<void>>();
	private readonly attachmentStore: AgentAttachmentStore;
	private host: IAgentMentionHost = {};
	private readonly mentionMenu: AgentMentionMenu;
	private menuView: MentionMenuView = 'root';
	private pendingMenuView: MentionMenuView | undefined;
	/** `line:column` of the @ the panel is for. */
	private menuToken: string | undefined;
	/** Escape closed the panel for this @; typing more will not reopen it. */
	private dismissedToken: string | undefined;
	private menuRange: IRange | undefined;
	private menuQuery = '';
	/** Typed in the Files & Folders search field; undefined while the @ text in the composer is the query. */
	private filesQuery: string | undefined;
	/** The Files & Folders view just opened: its search field takes focus on the next paint. */
	private focusMenuSearch = false;
	/** This Mac: the user's home, the folder shown (home until the user goes in), and its entries once read. */
	private computerHome: URI | undefined;
	private computerFolder: URI | undefined;
	private computerEntries: readonly IComputerEntry[] | 'error' | undefined;
	private computerLoading: URI | undefined;
	private menuTyped = false;
	private menuRefreshQueued = false;
	private menuGeneration = 0;
	/** The panel used the current keystroke; later handlers of it (the Enter send keybinding) must skip it. */
	private menuKeyConsumed = false;
	private menuSearchTimer: ReturnType<typeof setTimeout> | undefined;
	private searchCts: CancellationTokenSource | undefined;
	/** MCP servers for the open panel; fetched when it opens on the root list. */
	private mcpServers: readonly IVoltMcpServerStatus[] | undefined;
	/** Transcripts of referenced chats, by session id. */
	private readonly chatContexts = new Map<string, string>();
	/** Unsent text of draft chats for the Chats list, by session id; read when the list first shows them. */
	private readonly draftTexts = new Map<string, string | undefined>();
	/** What a referenced Scratch board or design canvas holds, by `kind:id`, read when it is picked. */
	private readonly surfaceContexts = new Map<string, string>();
	/** The design canvases for the @ menu's Canvases list; read when that list opens. */
	private canvasDocs: readonly ICanvasDoc[] | undefined;
	/** Simulators and emulators for the Devices view; undefined until first listed. */
	private deviceLists: readonly IHostDevices[] | undefined;
	/** This machine and the remote servers, read when the Machines list opens. */
	private machines: readonly IOrchestraMachine[] | undefined;
	/** The `#` menu's pull requests (the chat's linked ones first), read for the `#` token in `pullRequestToken`. */
	private pullRequestItems: readonly IAgentMentionPullRequest[] = [];
	private pullRequestToken: string | undefined;
	private lastDropAt = 0;
	private hoveredMentionId: string | undefined;
	private insertingMention = false;
	onDidHoverMention: ((mention: IAgentMention | undefined) => void) | undefined;
	onDidRemoveMention: ((mention: IAgentMention) => void) | undefined;
	private readonly codePreview: MentionCodePreview;
	private readonly pastePreview: PastedTextPreview;
	private readonly slashMenu: AgentSlashMenu;
	private readonly skillHover: AgentSkillHoverCard;
	/** The `/` entries: loaded on first use, dropped when skills change on disk. */
	private slashItems: readonly IAgentSlashItem[] | undefined;
	private slashItemsLoading: Promise<readonly IAgentSlashItem[]> | undefined;
	/** `line:column` of the `/` the menu is for. */
	private slashToken: string | undefined;
	/** Escape closed the menu for this `/`; typing more will not reopen it. */
	private slashDismissedToken: string | undefined;
	private slashRange: IRange | undefined;
	private slashQuery = '';
	private slashGeneration = 0;
	/** What a used entry sends with the prompt, by entry id: alone, and with the rest of the message. */
	private readonly slashPrompts = new Map<string, { readonly plain?: string; readonly withArgs?: string }>();
	private readonly slashPreparations = new Map<string, Promise<void>>();
	/** The entry kept on for every message (picked with Alt+Enter); put back into the composer after each send. */
	private modeItem: IAgentSlashItem | undefined;

	constructor(
		private readonly editor: ICodeEditor,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ISearchService private readonly searchService: ISearchService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IHistoryService private readonly historyService: IHistoryService,
		@ILabelService private readonly labelService: ILabelService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentHistoryService private readonly agentHistory: IAgentHistoryService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@INotificationService private readonly notificationService: INotificationService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IAgentCustomizeService private readonly customize: IAgentCustomizeService,
		@IPathService private readonly pathService: IPathService,
		@IAgentTerminalCopyService private readonly terminalCopy: IAgentTerminalCopyService,
	) {
		super();
		this.attachmentStore = instantiationService.createInstance(AgentAttachmentStore);
		this.codePreview = this._register(instantiationService.createInstance(MentionCodePreview));
		this.pastePreview = this._register(instantiationService.createInstance(PastedTextPreview));
		this.mentionMenu = this._register(instantiationService.createInstance(AgentMentionMenu, {
			anchor: () => this.host.anchor,
			cursor: () => this.getCursorAnchor(),
			open: resource => this.openBeside(resource),
			onDidHide: () => this.closeMentionMenu(),
		}));
		this.slashMenu = this._register(instantiationService.createInstance(AgentSlashMenu, {
			anchor: () => this.host.anchor,
			cursor: () => this.getCursorAnchor(),
			pick: (item: IAgentSlashItem, asMode: boolean) => this.pickSlash(item, asMode),
			onDidHide: () => { this.slashGeneration++; },
		}));
		this.skillHover = this._register(instantiationService.createInstance(AgentSkillHoverCard));
		this._register(this.customize.onDidChange(() => {
			// A skill was added, edited or removed: list and resolve again from disk.
			this.slashItems = undefined;
			this.slashItemsLoading = undefined;
			this.slashPrompts.clear();
			if (this.slashMenu.isVisible) {
				this.paintSlashMenu();
			}
			this.refreshSlashMentions();
		}));
		this._register(toDisposable(() => {
			clearTimeout(this.menuSearchTimer);
			this.searchCts?.dispose(true);
		}));
		this.registerListeners();
	}

	setHost(host: IAgentMentionHost): void {
		this.host = host;
	}

	private get disposed(): boolean {
		return this._store.isDisposed;
	}

	bindDropTarget(target: HTMLElement): void {
		this._register(new DragAndDropObserver(target, {
			onDragEnter: e => this.onDragHover(e, target, true),
			onDragOver: e => this.onDragHover(e, target, true),
			onDragLeave: () => target.classList.remove('drop-target'),
			onDrop: e => {
				e.preventDefault();
				e.stopPropagation();
				target.classList.remove('drop-target');
				void this.handleExternalDrop(e);
			}
		}));
	}

	handleExternalDrop(e: DragEvent): Promise<void> {
		return this.handleDrop(e, this.editor.getTargetAtClientPoint(e.clientX, e.clientY)?.position ?? this.editor.getPosition() ?? undefined);
	}

	getImages(): IAgentImagePayload[] {
		return this.imageMentions().map(m => m.image!);
	}

	/** The image and video chips in the order they appear in the text. */
	private mediaMentions(): IAgentMention[] {
		const model = this.editor.getModel();
		if (!model) {
			return [];
		}
		return this.mentions
			.filter(mention => ((mention.kind === 'image' && mention.image) || (mention.kind === 'video' && mention.video)) && mention.decorationId)
			.map(mention => ({ mention, range: model.getDecorationRange(mention.decorationId!) }))
			.filter((item): item is { mention: IAgentMention; range: Range } => !!item.range)
			.sort((a, b) => Range.compareRangesUsingStarts(a.range, b.range))
			.map(item => item.mention);
	}

	/** Attached files in the order they appear in the text. */
	private fileMentions(): IAgentMention[] {
		const model = this.editor.getModel();
		if (!model) {
			return [];
		}
		return this.mentions
			.filter(mention => mention.file && mention.decorationId)
			.map(mention => ({ mention, range: model.getDecorationRange(mention.decorationId!) }))
			.filter((item): item is { mention: IAgentMention; range: Range } => !!item.range)
			.sort((a, b) => Range.compareRangesUsingStarts(a.range, b.range))
			.map(item => item.mention);
	}

	private imageMentions(): IAgentMention[] {
		return this.mediaMentions().filter(mention => mention.kind === 'image');
	}

	private videoMentions(): IAgentMention[] {
		return this.mediaMentions().filter(mention => mention.kind === 'video');
	}

	/**
	 * Square previews of the prompt's images and videos, inserted into `parent` before `before`.
	 * Clicking an image opens it to mark up; clicking a video opens it to trim. One row, so many
	 * images never push the text out of the box: "+N" on the last tile opens them all.
	 */
	bindImageStrip(parent: HTMLElement, before: HTMLElement | null): void {
		const strip = this._register(new AgentImageStrip({
			onOpen: index => this.openMedia(index),
			onRemove: index => {
				const mention = this.mediaMentions()[index];
				if (mention) {
					this.removeMention(mention);
				}
			},
		}));
		parent.insertBefore(strip.element, before);
		this.imageStrips.push(strip);
		this._register(fitImageStripToOneRow(strip, index => this.openMedia(index)));
		this.syncImageStrip(strip);
	}

	get hasMedia(): boolean {
		return this.mediaMentions().length > 0;
	}

	/** Resolves once every attached video has its stills and every attached file is saved; undefined when none is pending. */
	whenMediaReady(): Promise<void> | undefined {
		const pending = [...this.videoPreparations.values(), ...this.filePreparations.values(), ...this.slashPreparations.values()];
		return pending.length ? Promise.all(pending).then(() => undefined) : undefined;
	}

	private syncImageStrip(strip: AgentImageStrip): void {
		strip.update(this.mediaMentions().map(mention => {
			const video = mention.video;
			if (mention.kind === 'video' && video) {
				return {
					key: `${mention.id}:${video.size}:${video.poster ? 1 : 0}:${video.duration ?? ''}`,
					name: mention.label,
					bytes: video.poster,
					mime: 'image/jpeg',
					size: video.size,
					video: { duration: video.duration },
				};
			}
			const image = mention.image!;
			return {
				key: `${mention.id}:${image.bytes.byteLength}:${image.path ?? ''}`,
				name: mention.label,
				bytes: image.bytes,
				mime: image.mime,
				size: image.bytes.byteLength,
			};
		}));
	}

	/** Re-renders the strips and tells the composer when the set of images and videos changed. */
	private notifyImages(): void {
		const mentions = this.mediaMentions();
		const keys = mentions.map(mention => `${mention.id}:${mention.image?.bytes.byteLength ?? mention.video?.size}`).join('|');
		for (const strip of this.imageStrips) {
			this.syncImageStrip(strip);
		}
		if (keys !== this.mediaKeys) {
			this.mediaKeys = keys;
			this._onDidChangeMedia.fire();
		}
	}

	/** Opens the `index`th image or video of the strip. */
	openMedia(index: number): void {
		const mention = this.mediaMentions()[index];
		if (mention?.kind === 'video') {
			this.openVideoViewer(mention);
		} else if (mention) {
			this.openImageViewer(this.imageMentions().indexOf(mention));
		}
	}

	private openVideoViewer(mention: IAgentMention): void {
		const video = mention.video;
		const anchor = this.host.anchor ?? this.editor.getDomNode();
		if (!video || !anchor) {
			return;
		}
		showAgentVideoViewer(options => this.instantiationService.createInstance(AgentVideoViewer, options), {
			anchor,
			title: localize('voltAgent.attachedVideoTitle', "Attached video {0}", Math.max(1, this.videoMentions().indexOf(mention) + 1)),
			name: mention.label,
			mime: video.mime,
			bytes: video.bytes,
			path: video.path,
			onTrim: clip => this.applyVideoTrim(mention, clip),
			onCaptureFrame: frame => this.addVideoFrame(mention, frame),
			onDidClose: () => this.editor.focus(),
		});
	}

	/** Swaps a video for the clip made in the viewer (trimmed, parts deleted); it is decoded and saved again. */
	private applyVideoTrim(mention: IAgentMention, clip: IAgentVideoClip): void {
		const previous = mention.video;
		if (!previous || !this.mentions.includes(mention)) {
			return;
		}
		// Name the parts in the original file, even when this clip was already an edit.
		const source = previous.trim?.segments ?? [{ start: 0, end: previous.duration ?? Number.MAX_SAFE_INTEGER }];
		const video: IAgentVideoPayload = {
			id: previous.id,
			name: previous.name,
			mime: clip.mime,
			size: clip.bytes.byteLength,
			bytes: clip.bytes,
			duration: rangesDuration(clip.segments),
			trim: { segments: mapRangesToSource(clip.segments, source), sourceName: previous.trim?.sourceName ?? previous.name },
		};
		mention.video = video;
		// The clip is no longer the dropped file.
		mention.resource = undefined;
		this.refreshMentionDecoration(mention);
		this.notifyImages();
		this.prepareVideo(video);
	}

	/** A still picked in the video viewer joins the prompt as an image. */
	private addVideoFrame(mention: IAgentMention, frame: { readonly bytes: Uint8Array; readonly mime: string; readonly time: number }): void {
		const range = this.cursorRangeAfterSpacer();
		if (range) {
			const stem = mention.label.replace(/\.[^.]+$/, '') || 'video';
			this.insertImage(frame.bytes, frame.mime, range, `${stem} @ ${formatDuration(frame.time, true)}.png`);
		}
	}

	/**
	 * Decodes a clip for its length, poster and the stills sent with the prompt, and saves a copy
	 * when it has no file of its own. A send waits for this (see {@link whenMediaReady}).
	 */
	private prepareVideo(video: IAgentVideoPayload): void {
		if (this.videoPreparations.has(video)) {
			return;
		}
		const node = this.editor.getDomNode();
		const targetWindow = node ? getWindow(node) : mainWindow;
		const work = (async () => {
			const bytes = video.bytes ?? (video.path ? await this.fileService.readFile(URI.file(video.path)).then(file => file.value.buffer, () => undefined) : undefined);
			if (!bytes) {
				return;
			}
			const save = video.path ? Promise.resolve() : this.agentHistory.putAttachment(bytes, video.mime).then(ref => {
				video.path = this.agentHistory.attachmentResource(ref)?.fsPath;
			}, () => undefined);
			const probe = video.frames ? Promise.resolve() : probeVideo(targetWindow, bytes, video.mime).then(result => {
				video.duration = result.duration || video.duration;
				video.poster = result.poster;
				video.frames = result.frames;
			}, () => {
				// Not decodable here (an unsupported codec): the agent still gets the path.
				video.frames = [];
			});
			await Promise.all([save, probe]);
		})();
		this.videoPreparations.set(video, work);
		void work.finally(() => {
			this.videoPreparations.delete(video);
			// Restoring a draft makes new mentions around the same payload; refresh whichever holds it now.
			const holders = this.mentions.filter(current => current.video === video);
			holders.forEach(current => this.refreshMentionDecoration(current));
			if (holders.length) {
				this.notifyImages();
			}
		});
	}

	private notifyVideoTooLarge(name: string, size: number): void {
		this.notificationService.info(localize('voltAgent.videoTooLarge', "{0} is {1}. Videos up to {2} can be previewed and trimmed; it is referenced at its location instead.", name, formatImageSize(size), formatImageSize(MAX_VIDEO_BYTES)));
	}

	openImageViewer(index: number): void {
		const mentions = this.imageMentions();
		if (!mentions[index]) {
			return;
		}
		const anchor = this.host.anchor ?? this.editor.getDomNode();
		if (!anchor) {
			return;
		}
		showAgentImageViewer(options => this.instantiationService.createInstance(AgentImageViewer, options), {
			anchor,
			index,
			images: mentions.map((mention, i) => ({
				name: mention.label,
				title: localize('voltAgent.attachedImageTitle', "Attached image {0}", i + 1),
				bytes: mention.image!.bytes,
				mime: mention.image!.mime,
			})),
			onSave: (i, bytes, mime) => {
				const mention = mentions[i];
				if (mention?.image && this.mentions.includes(mention)) {
					// The edit replaces the pixels; a dropped file's own path no longer matches them.
					mention.image = { id: mention.image.id, name: mention.image.name, mime, bytes };
					mention.resource = undefined;
					this.persistImage(mention.image);
					this.refreshMentionDecoration(mention);
					this.notifyImages();
				}
			},
			onDidClose: () => this.editor.focus(),
		});
	}

	/**
	 * Attaches files picked from disk ("+" > Image, Video or File...) at the cursor: images and
	 * videos get their chips, project files an `@path` mention and anything else a file
	 * attachment (see {@link attachmentRoute}).
	 */
	async addAttachmentFiles(resources: readonly URI[]): Promise<void> {
		for (const resource of resources) {
			const range = this.cursorRangeAfterSpacer();
			if (!range) {
				return;
			}
			await this.insertResource(resource, range, undefined, true);
		}
	}

	/** Lets the composer pick a file for the tray and the "+" menu without its own store. */
	get attachments(): AgentAttachmentStore {
		return this.attachmentStore;
	}

	/** Saves a copy under the agent history's attachments, for the path line sent with the prompt. */
	private persistImage(image: IAgentImagePayload): void {
		const bytes = image.bytes;
		void this.agentHistory.putAttachment(bytes, image.mime).then(ref => {
			// A later edit may have replaced the bytes.
			if (image.bytes === bytes) {
				image.path = this.agentHistory.attachmentResource(ref)?.fsPath;
				this.notifyImages();
			}
		}, () => undefined);
	}

	displayMentions(): IAgentDisplayMention[] {
		const model = this.editor.getModel();
		const items = this.mentions
			.map(mention => {
				const range = mention.decorationId && model ? model.getDecorationRange(mention.decorationId) : undefined;
				return range ? { mention, offset: model!.getOffsetAt(range.getStartPosition()) } : undefined;
			})
			.filter((item): item is { mention: IAgentMention; offset: number } => !!item)
			.sort((a, b) => a.offset - b.offset);
		return items.map(({ mention }) => toDisplayMention(mention));
	}

	restoreMentions(mentions: readonly IAgentDisplayMention[]): void {
		const model = this.editor.getModel();
		if (!model) {
			return;
		}
		this.clear();
		this.attachMentions(mentions, 0);
	}

	/** Chips over the labels of `mentions`, in order, in the text from `offset` on. */
	attachMentions(mentions: readonly IAgentDisplayMention[], offset: number): void {
		const model = this.editor.getModel();
		if (!model || !mentions.length) {
			return;
		}
		let cursor = offset;
		const text = model.getValue();
		for (const item of mentions) {
			if (!item.label) {
				continue;
			}
			const index = text.indexOf(item.label, cursor);
			if (index < 0) {
				continue;
			}
			this.attachMentionAt(item, index);
			cursor = index + item.label.length;
		}
		this.notifyImages();
	}

	/** A chip for a saved (or pasted) mention over its label, which starts at `offset` in the text. */
	private attachMentionAt(item: IAgentDisplayMention, offset: number): void {
		const model = this.editor.getModel();
		if (!model) {
			return;
		}
		const start = model.getPositionAt(offset);
		const end = model.getPositionAt(offset + item.label.length);
		const mention: IAgentMention = {
			id: `${item.kind}:${generateUuid()}`,
			kind: item.kind,
			label: item.label,
			accent: item.accent,
			value: item.value,
			resource: item.resource ? URI.revive(item.resource) : undefined,
			range: item.range,
			image: item.image,
			video: item.video,
			file: item.file,
			citation: item.citation,
			terminalQuote: item.terminalQuote,
			pullRequest: item.pullRequest,
		};
		this.addDecoration(mention, {
			startLineNumber: start.lineNumber,
			startColumn: start.column,
			endLineNumber: end.lineNumber,
			endColumn: end.column,
		});
		this.mentions.push(mention);
		this.mentionCatalog.push(mention);
		if (mention.kind === 'chat' && mention.value) {
			void this.loadChatContext(mention.value);
		}
		if ((mention.kind === 'scratch' || mention.kind === 'canvas') && mention.value) {
			void this.loadSurfaceContext(mention.kind, mention.value);
		}
		if (mention.kind === 'skill') {
			this.attachSlashItem(mention);
		}
		if (mention.image && !mention.image.path) {
			this.persistImage(mention.image);
		}
		if (mention.video && (!mention.video.path || !mention.video.frames)) {
			this.prepareVideo(mention.video);
		}
	}

	serialize(): string {
		const model = this.editor.getModel();
		if (!model) {
			return '';
		}
		let text = model.getValue();
		const replacements = this.mentions
			.map(mention => {
				const range = mention.decorationId ? model.getDecorationRange(mention.decorationId) : undefined;
				return range ? { mention, range } : undefined;
			})
			.filter((item): item is { mention: IAgentMention; range: Range } => !!item)
			.sort((a, b) => model.getOffsetAt(b.range.getStartPosition()) - model.getOffsetAt(a.range.getStartPosition()));
		// The rest of the message, without its `/` tokens: what a command's `$ARGUMENTS` stands for.
		let args = text;
		for (const { mention, range } of replacements) {
			const start = model.getOffsetAt(range.getStartPosition());
			const end = model.getOffsetAt(range.getEndPosition());
			text = `${text.slice(0, start)}${this.tagValueFor(mention)}${text.slice(end)}`;
			if (mention.kind === 'skill') {
				args = `${args.slice(0, start)}${args.slice(end)}`;
			}
		}
		const typed = this.typedSlash(text, replacements.some(item => item.mention.kind === 'skill' && model.getOffsetAt(item.range.getStartPosition()) === 0));
		if (typed) {
			text = `${slashTagFor(typed.item)}${text.slice(typed.length)}`;
			args = args.slice(typed.length);
		}
		const blocks = this.contextBlocks(replacements.map(item => item.mention).reverse(), args.trim(), typed?.item);
		const mediaLines = attachmentPathLines(this.displayMentions()).join('\n');
		return [text.trim(), ...blocks, mediaLines].filter(Boolean).join('\n\n');
	}

	clear(): void {
		const model = this.editor.getModel();
		const oldIds = this.mentions.map(mention => mention.decorationId).filter((id): id is string => !!id);
		const removed = this.mentions.slice();
		this.mentions.length = 0;
		this.mentionCatalog.length = 0;
		if (model && oldIds.length) {
			model.deltaDecorations(oldIds, []);
		}
		for (const mention of removed) {
			this.onDidRemoveMention?.(mention);
		}
		this.notifyImages();
	}

	/** Images, videos and files from a saved draft, added again at the cursor (a reopened comment). */
	addMediaMentions(mentions: readonly IAgentDisplayMention[]): void {
		for (const item of mentions) {
			if (!item.image && !item.video && !item.file) {
				continue;
			}
			this.insertMention({ id: `${item.kind}:${generateUuid()}`, kind: item.kind, label: item.label, image: item.image, video: item.video, file: item.file }, this.cursorRangeAfterSpacer() ?? this.cursorRange());
		}
		this.notifyImages();
	}

	/** Chats dropped on the composer from the sidebar: one `@chat` mention each, at the cursor, in the order given. */
	addChatMentions(chats: readonly { readonly id: string; readonly title: string }[]): void {
		this.insertingMention = true;
		try {
			for (const chat of chats) {
				// The same chat twice says nothing more.
				if (this.mentions.some(mention => mention.kind === 'chat' && mention.value === chat.id)) {
					continue;
				}
				const range = this.cursorRangeAfterSpacer() ?? this.cursorRange();
				void this.loadChatContext(chat.id);
				this.insertMention({ id: generateUuid(), kind: 'chat', label: truncateLabel(chat.title, 40), value: chat.id }, range);
			}
		} finally {
			this.insertingMention = false;
		}
	}

	addBrowserMention(label: string, value?: string): IAgentMention | undefined {
		this.insertingMention = true;
		try {
			const insertRange = this.cursorRangeAfterSpacer();
			if (!insertRange) {
				return undefined;
			}
			const accent = this.mentions.filter(mention => mention.kind === 'browser').length % BROWSER_MENTION_ACCENTS;
			const mention: IAgentMention = {
				id: `browser:${generateUuid()}`,
				kind: 'browser',
				label: truncateLabel(label, 28),
				value,
				accent,
			};
			this.insertMention(mention, insertRange);
			return mention;
		} finally {
			this.insertingMention = false;
		}
	}

	/**
	 * Text selected in a chat transcript, sent as a `chat_selection` block in place of the chip.
	 * With a source (one assistant reply), the chip leads back to the quoted words.
	 */
	addChatSelectionMention(text: string, agentId: string, source?: Omit<IAgentCitation, 'agentId' | 'comment'>): void {
		const insertRange = this.cursorRangeAfterSpacer();
		if (!insertRange) {
			return;
		}
		const citation: IAgentCitation = { ...source, agentId, quote: source?.quote ?? text.trim() };
		this.insertMention({
			id: `selection:${generateUuid()}`,
			kind: 'selection',
			label: citationLabel(citation),
			value: serializeChatSelection(citation),
			citation,
		}, insertRange);
	}

	/** Text copied out of a terminal, sent as a `terminal_selection` block naming the terminal. Replaces the selection. */
	addTerminalQuoteMention(quote: IAgentTerminalQuote): void {
		const selection = this.editor.getSelection();
		if (selection && !selection.isEmpty()) {
			this.editor.executeEdits('volt-agent-terminal-quote', [{ range: selection, text: '' }]);
		}
		const insertRange = this.cursorRangeAfterSpacer();
		if (!insertRange) {
			return;
		}
		this.insertMention({
			id: `terminal-quote:${generateUuid()}`,
			kind: 'terminal',
			label: terminalQuoteLabel(quote),
			value: serializeTerminalSelection(quote),
			terminalQuote: quote,
		}, insertRange);
	}

	/**
	 * A part of a video or of a Studio project, as a chip: the agent reads `value` in the chip's
	 * place. The cursor ends after the chip, for the user to say what they want done. False when
	 * there is nowhere to put it.
	 */
	addMediaReferenceMention(reference: IAgentMediaReference): boolean {
		const insertRange = this.cursorRangeAfterSpacer();
		const label = reference.label.replace(/\s+/g, ' ').trim();
		const value = reference.value.replace(/\s+/g, ' ').trim();
		if (!insertRange || !label || !value) {
			return false;
		}
		this.insertMention({
			id: `media:${generateUuid()}`,
			kind: 'media',
			label,
			value,
			resource: reference.resource,
		}, insertRange);
		return true;
	}

	/** Opens the comment editor on a quote chip (its pencil). */
	private editCitationComment(mention: IAgentMention, anchor: HTMLElement): void {
		const citation = mention.citation;
		if (!citation) {
			return;
		}
		showCitationCommentEditor(this.contextViewService, {
			anchor,
			quote: citation.quote,
			comment: citation.comment,
			onSave: comment => {
				this.setCitationComment(mention, comment);
				this.editor.focus();
			},
			onHide: () => this.editor.focus(),
		});
	}

	/** A new comment changes the chip's text (the comment shows in place of the quote). */
	private setCitationComment(mention: IAgentMention, comment: string): void {
		const model = this.editor.getModel();
		const range = mention.decorationId && model ? model.getDecorationRange(mention.decorationId) : undefined;
		if (!model || !range || !mention.citation) {
			return;
		}
		const citation = withCitationComment(mention.citation, comment);
		const label = citationLabel(citation);
		mention.citation = citation;
		mention.value = serializeChatSelection(citation);
		if (label === mention.label) {
			this.addDecoration(mention, range);
			return;
		}
		const wasInserting = this.insertingMention;
		this.insertingMention = true;
		try {
			this.editor.executeEdits('volt-agent-citation-comment', [{ range, text: label }]);
			mention.label = label;
			this.addDecoration(mention, {
				startLineNumber: range.startLineNumber,
				startColumn: range.startColumn,
				endLineNumber: range.startLineNumber,
				endColumn: range.startColumn + label.length,
			});
		} finally {
			this.insertingMention = wasInserting;
		}
	}

	/** `value`: what the agent reads in the chip's place instead of `@path:lines` (the quoted code, for a file it cannot open). */
	addResourceMention(resource: URI, range?: { startLineNumber: number; endLineNumber: number }, value?: string): void {
		const insertRange = this.cursorRangeAfterSpacer();
		if (!insertRange) {
			return;
		}
		const start = range?.startLineNumber;
		const end = range?.endLineNumber;
		const rangeLabel = start && end
			? (start === end ? `${start}` : `${start}-${end}`)
			: undefined;
		const name = basename(resource.path) || resource.path;
		this.insertMention({
			id: `${resource.toString()}:${rangeLabel ?? 'file'}:${generateUuid()}`,
			kind: 'file',
			label: rangeLabel ? `${truncateLabel(name)} (${rangeLabel})` : truncateLabel(name),
			resource,
			range: start && end ? { startLineNumber: start, endLineNumber: end } : undefined,
			...(value ? { value } : {}),
		}, insertRange);
	}

	async addResourceMentions(resources: readonly URI[]): Promise<void> {
		for (const resource of resources) {
			if (this.hasWholeResourceMention(resource)) {
				continue;
			}
			const insertRange = this.cursorRangeAfterSpacer();
			if (!insertRange) {
				return;
			}
			await this.insertResource(resource, insertRange);
		}
	}

	private hasWholeResourceMention(resource: URI): boolean {
		return this.mentions.some(mention => !mention.range && mention.resource?.toString() === resource.toString());
	}

	/**
	 * Chips must not be glued to preceding text, so pad the cursor with a space when needed.
	 */
	private cursorRangeAfterSpacer(): IRange | undefined {
		const model = this.editor.getModel();
		if (!model) {
			return undefined;
		}
		const position = this.editor.getPosition() ?? model.getFullModelRange().getEndPosition();
		let startColumn = position.column;
		if (startColumn > 1) {
			const before = model.getValueInRange({
				startLineNumber: position.lineNumber,
				startColumn: startColumn - 1,
				endLineNumber: position.lineNumber,
				endColumn: startColumn,
			});
			if (before && before !== ' ' && before !== '\t') {
				this.editor.executeEdits('volt-agent-mention-space', [{
					range: {
						startLineNumber: position.lineNumber,
						startColumn,
						endLineNumber: position.lineNumber,
						endColumn: startColumn,
					},
					text: ' ',
				}]);
				startColumn += 1;
			}
		}
		return {
			startLineNumber: position.lineNumber,
			startColumn,
			endLineNumber: position.lineNumber,
			endColumn: startColumn,
		};
	}

	/** True while the @ or / menu shows, and for the rest of a keystroke it consumed (Enter that picked a row closes it). */
	get isMenuOpen(): boolean {
		return this.mentionMenu.isVisible || this.slashMenu.isVisible || this.menuKeyConsumed;
	}

	/** Types an @ at the cursor and opens the panel on Files & Folders. */
	openFilePicker(): void {
		this.openMenuOn('files');
	}

	/** Types an @ at the cursor and opens the panel on Devices (`/device`). */
	openDevicePicker(): void {
		this.openMenuOn('devices');
	}

	private registerListeners(): void {
		const domNode = this.editor.getDomNode();
		if (domNode) {
			domNode.classList.add('show-file-icons');
			// Capture: Monaco's own paste handler would type an image's file name before ours runs.
			this._register(addDisposableListener(domNode, 'paste', e => this.handlePaste(e), true));
			this._register(addDisposableListener(domNode, 'copy', e => this.handleCopy(e)));
			this._register(addDisposableListener(domNode, 'cut', e => this.handleCopy(e)));
		}

		this._register(this.editor.onDropIntoEditor(e => {
			e.event.preventDefault();
			e.event.stopPropagation();
			void this.handleDrop(e.event, e.position);
		}));

		this._register(this.editor.onMouseMove(e => {
			const mention = this.mentionFromMouse(e);
			this.setHoveredMention(mention);
			if (mention?.resource && mention.range) {
				this.codePreview.scheduleShow(mention, { x: e.event.posx, y: e.event.posy });
			} else {
				this.codePreview.scheduleHide();
			}
			if (mention?.kind === 'skill' && mention.slash) {
				this.skillHover.scheduleShow(mention.slash, () => this.tokenRect(mention), mention.id);
			} else {
				this.skillHover.scheduleHide();
			}
		}));
		this._register(this.editor.onMouseLeave(() => {
			this.setHoveredMention(undefined);
			this.codePreview.scheduleHide();
			this.skillHover.scheduleHide();
		}));

		this._register(this.editor.onMouseDown(e => {
			if (!e.event.leftButton) {
				return;
			}
			const mention = this.mentionFromMouse(e);
			if (mention && this.isMentionIconTarget(e)) {
				e.event.preventDefault();
				e.event.stopPropagation();
				this.removeMention(mention);
			} else if (mention?.citation && e.target.element?.classList.contains('volt-agent-mention-edit')) {
				e.event.preventDefault();
				e.event.stopPropagation();
				this.editCitationComment(mention, e.target.element);
			}
		}));

		this._register(this.editor.onMouseUp(e => {
			if (!e.event.leftButton || e.event.detail > 1) {
				return;
			}
			const mention = this.mentionFromMouse(e);
			if (!mention || this.isMentionIconTarget(e) || e.target.element?.classList.contains('volt-agent-mention-edit')) {
				return;
			}
			if (this.editor.getSelection() && !this.editor.getSelection()?.isEmpty()) {
				return;
			}
			if (mention.file?.pasted) {
				this.showPastedTextPreview(mention, { x: e.event.posx, y: e.event.posy });
			} else if (mention.file) {
				this.openFileAttachment(mention.file);
			} else if (mention.kind === 'image' && mention.image) {
				const index = this.imageMentions().indexOf(mention);
				if (index >= 0) {
					this.openImageViewer(index);
				}
			} else if (mention.kind === 'video' && mention.video) {
				this.openVideoViewer(mention);
			} else if (mention.kind === 'file' || mention.kind === 'folder' || mention.kind === 'scratch' || mention.kind === 'canvas' || mention.kind === 'media') {
				void this.openMention(mention);
			} else if (mention.kind === 'browser' && voltPartIdFromContext(mention.value)) {
				// A part of Volt from the Playground devtools: the devtools open on it.
				void this.commandService.executeCommand(REVEAL_VOLT_PART_COMMAND_ID, voltPartIdFromContext(mention.value));
			} else if (mention.kind === 'browser' && mention.value) {
				// A picked element: the browser scrolls to it.
				void this.commandService.executeCommand(REVEAL_BROWSER_ELEMENT_COMMAND_ID, mention.value);
			} else if (mention.citation) {
				this.host.openCitation?.(mention.citation, e.target.element ?? undefined);
			} else if (mention.kind === 'skill' && mention.resource) {
				// A skill, command, subagent or rule file opens in its editor; built-ins have no file.
				this.skillHover.hide();
				this.openBeside(mention.resource);
			} else if (mention.kind === 'pullRequest') {
				// The pull request opens as a tab beside the chat.
				const target = pullRequestOpenTarget(mention);
				if (target) {
					void this.commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, target, this.host.sessionId?.());
				}
			}
		}));

		this._register(this.editor.onDidChangeModelContent(() => {
			this.syncMentionRanges();
			this.scheduleMenuRefresh(true);
		}));
		this._register(this.editor.onDidChangeCursorPosition(() => {
			if (this.mentionMenu.isVisible || this.slashMenu.isVisible) {
				this.scheduleMenuRefresh(false);
			}
		}));
		this._register(this.editor.onDidBlurEditorText(() => {
			// Pressing a row focuses the panel's list: hand focus back and keep the panel for the click.
			// Anything else means the user left the composer.
			setTimeout(() => {
				// The Files & Folders search field took the keyboard on purpose.
				if (this.disposed || this.mentionMenu.searchFocused) {
					return;
				}
				if (this.mentionMenu.containsFocus || this.slashMenu.containsFocus) {
					this.editor.focus();
				} else if (!this.editor.hasTextFocus()) {
					this.closeMentionMenu();
					this.closeSlashMenu();
					this.skillHover.hide();
				}
			}, 0);
		}));

		this._register(this.editor.onKeyDown(e => {
			const consume = () => {
				// Before the action runs: its edit flushes the editor's queued events, which delivers
				// this same keystroke to the composer's own handlers (Enter would send).
				e.preventDefault();
				e.stopPropagation();
				this.menuKeyConsumed = true;
				setTimeout(() => this.menuKeyConsumed = false, 0);
			};
			if (this.slashMenu.isVisible && this.handleSlashKey(e, consume)) {
				return;
			}
			if (this.mentionMenu.isVisible && this.handleMenuKey(e, consume)) {
				return;
			}
			if (e.keyCode === KeyCode.Backspace || e.keyCode === KeyCode.Delete) {
				this.tryDeleteMention(e, e.keyCode === KeyCode.Delete);
			}
			if (e.keyCode === KeyCode.KeyV && e.shiftKey && !e.altKey && (isMacintosh ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) {
				// Paste as plain text: a large paste stays editable in the composer instead of folding.
				e.preventDefault();
				e.stopPropagation();
				void this.clipboardService.readText().then(text => {
					if (text && !this.disposed) {
						this.editor.trigger('keyboard', 'paste', { text, pasteOnNewLine: false, multicursorText: null, mode: null });
					}
				});
			}
		}));
	}

	private onDragHover(e: DragEvent, target: HTMLElement, hovering: boolean): void {
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'copy';
		}
		target.classList.toggle('drop-target', hovering);
	}

	private findMentionAt(position: IPosition): IAgentMention | undefined {
		const model = this.editor.getModel();
		if (!model) {
			return undefined;
		}
		for (const mention of this.mentions) {
			if (!mention.decorationId) {
				continue;
			}
			const range = model.getDecorationRange(mention.decorationId);
			if (range && Range.containsPosition(range, position)) {
				return mention;
			}
		}
		return undefined;
	}

	private async openMention(mention: IAgentMention): Promise<void> {
		// A board or canvas opens beside the chat, like the + menu's.
		if (mention.kind === 'scratch' && mention.value) {
			const sessionId = this.host.sessionId?.();
			await (sessionId
				? this.commandService.executeCommand(OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, sessionId, mention.value)
				: this.commandService.executeCommand(OPEN_SCRATCH_BOARD_COMMAND_ID, mention.value));
			return;
		}
		if (mention.kind === 'canvas' && mention.value) {
			await this.commandService.executeCommand(OPEN_CANVAS_COMMAND_ID, mention.value);
			return;
		}
		const resource = mention.resource;
		if (!resource) {
			return;
		}
		if (mention.kind === 'folder') {
			await this.commandService.executeCommand('revealInExplorer', resource);
			return;
		}
		if (this.host.openResource) {
			this.host.openResource(resource, mention.range);
			return;
		}
		await this.editorService.openEditor({
			resource,
			options: {
				pinned: true,
				revealIfOpened: true,
				selection: mention.range ? {
					startLineNumber: mention.range.startLineNumber,
					startColumn: 1,
					endLineNumber: mention.range.endLineNumber,
					endColumn: Number.MAX_SAFE_INTEGER,
				} : undefined,
			},
		});
	}

	private cursorRange(): IRange {
		const pos = this.editor.getPosition() ?? { lineNumber: 1, column: 1 };
		return { startLineNumber: pos.lineNumber, startColumn: pos.column, endLineNumber: pos.lineNumber, endColumn: pos.column };
	}

	/** The `@query` (or `#query`, a pull request) token before the cursor, at the start of a word. */
	private getAtQuery(): { trigger: '@' | '#'; query: string; range: IRange } | undefined {
		const model = this.editor.getModel();
		const pos = this.editor.getPosition();
		if (!model || !pos) {
			return undefined;
		}
		const before = model.getLineContent(pos.lineNumber).slice(0, pos.column - 1);
		const token = mentionTokenBefore(before);
		if (!token) {
			return undefined;
		}
		const startColumn = pos.column - token.length;
		return {
			trigger: token.trigger,
			query: token.query,
			range: { startLineNumber: pos.lineNumber, startColumn, endLineNumber: pos.lineNumber, endColumn: pos.column }
		};
	}

	private scheduleMenuRefresh(typed: boolean): void {
		this.menuTyped ||= typed;
		if (this.menuRefreshQueued) {
			return;
		}
		this.menuRefreshQueued = true;
		// After the edit settles: the content event fires before the cursor lands after the typed character.
		queueMicrotask(() => {
			this.menuRefreshQueued = false;
			const allowOpen = this.menuTyped;
			this.menuTyped = false;
			if (!this.disposed) {
				this.refreshMentionMenu(allowOpen);
				if (allowOpen) {
					this.tokenizeTypedSlash();
				}
				this.refreshSlashMenu(allowOpen);
			}
		});
	}

	/**
	 * Opens, updates, or closes the @ panel from the `@query` token before the cursor.
	 * Only typing opens it; moving the cursor can only update or close it.
	 */
	private refreshMentionMenu(allowOpen: boolean): void {
		const at = this.insertingMention ? undefined : this.getAtQuery();
		if (!at) {
			this.menuToken = undefined;
			this.dismissedToken = undefined;
			this.pullRequestToken = undefined;
			this.closeMentionMenu();
			return;
		}
		if (!this.editor.hasTextFocus()) {
			this.closeMentionMenu();
			return;
		}
		const token = `${at.trigger}${at.range.startLineNumber}:${at.range.startColumn}`;
		if (token !== this.menuToken) {
			if (!allowOpen) {
				this.closeMentionMenu();
				return;
			}
			this.menuToken = token;
			this.menuView = at.trigger === '#' ? 'pullRequests' : this.pendingMenuView ?? 'root';
			this.filesQuery = undefined;
			this.focusMenuSearch = this.menuView === 'files';
		}
		this.pendingMenuView = undefined;
		if (this.menuView === 'pullRequests' && this.pullRequestToken !== token) {
			this.loadPullRequests(token);
		}
		if (this.dismissedToken === token || (!this.mentionMenu.isVisible && !allowOpen)) {
			this.closeMentionMenu();
			return;
		}
		if (at.query !== this.menuQuery) {
			// Typed after the @ again: the composer's text is the query once more.
			this.filesQuery = undefined;
		}
		this.menuRange = at.range;
		this.menuQuery = at.query;
		this.paintMentionMenu();
	}

	private closeMentionMenu(): void {
		this.menuGeneration++;
		clearTimeout(this.menuSearchTimer);
		this.searchCts?.dispose(true);
		this.searchCts = undefined;
		this.mcpServers = undefined;
		this.filesQuery = undefined;
		this.focusMenuSearch = false;
		// This Mac starts at home again next time, read afresh.
		this.computerFolder = undefined;
		this.computerEntries = undefined;
		// The search field goes with the panel: typing carries on in the composer.
		const searchFocused = this.mentionMenu.searchFocused;
		this.mentionMenu.hide();
		if (searchFocused) {
			this.editor.focus();
		}
	}

	private paintMentionMenu(): void {
		const generation = ++this.menuGeneration;
		const view = this.menuView;
		const searchable = view === 'files' || view === 'computer';
		const query = searchable && this.filesQuery !== undefined ? this.filesQuery : this.menuQuery;
		let focusSearch = this.focusMenuSearch;
		this.focusMenuSearch = false;
		clearTimeout(this.menuSearchTimer);
		this.searchCts?.dispose(true);
		this.searchCts = undefined;
		if (view === 'pullRequests') {
			// Nothing to pick (no GitHub repository, no pull requests, none matching): no panel, and `#` stays plain text.
			const rows = this.pullRequestRows(query);
			if (rows.length) {
				this.mentionMenu.show({ kind: 'list', rows });
			} else {
				this.mentionMenu.hide();
			}
			return;
		}
		const searches = !!query && (view === 'root' || view === 'files');
		let found: readonly IMentionFile[] | undefined = searches ? undefined : [];
		const paint = () => {
			const content = this.menuContent(view, query, found);
			// Files & Folders gets a search field, focused when the view opens; later paints leave focus alone.
			this.mentionMenu.show(searchable ? { ...content, search: this.menuSearch(view, query, focusSearch) } : content);
			focusSearch = false;
		};
		paint();
		if (view === 'root' && !this.mcpServers) {
			this.mcpServers = [];
			void this.runtime.listMcpServers(this.searchRoot()).then(servers => {
				if (generation === this.menuGeneration && this.mentionMenu.isVisible) {
					this.mcpServers = servers;
					paint();
				}
			}, () => undefined);
		}
		if (view === 'computer' && this.computerEntries === undefined) {
			void this.loadComputerFolder();
		}
		if (!searches) {
			return;
		}
		this.menuSearchTimer = setTimeout(() => {
			const cts = this.searchCts = new CancellationTokenSource();
			void this.searchWorkspace(query, cts.token).then(files => {
				if (generation === this.menuGeneration && this.mentionMenu.isVisible) {
					found = files;
					paint();
				}
			});
		}, MENU_SEARCH_DEBOUNCE_MS);
	}

	/**
	 * Up / Down / Enter / Tab / Escape drive the panel while it is open (Left / Right open and close
	 * folders in the file tree); the editor keeps focus. Calls `consume` before acting on a key it takes.
	 */
	private handleMenuKey(e: IKeyboardEvent, consume: () => void): boolean {
		if (e.altKey || e.metaKey || e.ctrlKey) {
			return false;
		}
		switch (e.keyCode) {
			case KeyCode.DownArrow:
				consume();
				this.mentionMenu.move(1);
				return true;
			case KeyCode.UpArrow:
				consume();
				this.mentionMenu.move(-1);
				return true;
			case KeyCode.RightArrow:
			case KeyCode.LeftArrow:
				if (this.menuView === 'computer') {
					return this.handleComputerArrow(e.keyCode === KeyCode.RightArrow, consume);
				}
				if (!this.mentionMenu.isTree) {
					return false;
				}
				consume();
				if (e.keyCode === KeyCode.RightArrow) {
					this.mentionMenu.expand();
				} else {
					this.mentionMenu.collapse();
				}
				return true;
			case KeyCode.Enter:
			case KeyCode.Tab:
				if (e.shiftKey) {
					return false;
				}
				if (!this.mentionMenu.hasSelection) {
					// Nothing to pick: let Enter send and Tab do its usual thing.
					this.dismissedToken = this.menuToken;
					this.closeMentionMenu();
					return false;
				}
				consume();
				this.mentionMenu.accept();
				return true;
			case KeyCode.Escape:
				consume();
				if (this.menuView !== 'root' && this.menuView !== 'pullRequests') {
					this.menuBack();
				} else {
					this.dismissedToken = this.menuToken;
					this.closeMentionMenu();
				}
				return true;
			case KeyCode.Backspace:
				// The `#` list has no level above it: Backspace deletes the `#`.
				if (this.menuView !== 'root' && this.menuView !== 'pullRequests' && !this.menuQuery) {
					consume();
					this.menuBack();
					return true;
				}
				return false;
		}
		return false;
	}

	/** The Files & Folders search field: its text filters the tree into the workspace search, like @text. */
	private menuSearch(view: MentionMenuView, value: string, focus: boolean): IAgentMentionSearch {
		const folder = view === 'computer' ? this.computerFolder : undefined;
		return {
			value,
			placeholder: view !== 'computer'
				? localize('voltAgent.mention.searchFiles', "Search files and folders")
				: folder && !(this.computerHome && isEqual(folder, this.computerHome))
					? localize('voltAgent.mention.searchFolder', "Search {0}", basename(folder.path) || folder.path)
					: localize('voltAgent.mention.searchHome', "Search home folder"),
			focus,
			onInput: text => {
				this.filesQuery = text;
				this.paintMentionMenu();
			},
			onKeyDown: e => this.handleMenuSearchKey(e),
			onBlur: () => setTimeout(() => {
				if (this.disposed || !this.mentionMenu.isVisible || this.mentionMenu.searchFocused) {
					return;
				}
				if (this.mentionMenu.containsFocus) {
					// A press on a row focuses the panel's list: the field keeps the keyboard.
					this.mentionMenu.focusSearch();
				} else if (!this.editor.hasTextFocus()) {
					this.closeMentionMenu();
				}
			}, 0),
		};
	}

	/** Keys in the search field: Esc (or Backspace when empty) goes back, the rest drive the panel as from the composer. */
	private handleMenuSearchKey(e: IKeyboardEvent): void {
		const consume = () => {
			e.preventDefault();
			e.stopPropagation();
		};
		const back = e.keyCode === KeyCode.Escape || (e.keyCode === KeyCode.Backspace && !(this.filesQuery ?? this.menuQuery));
		if (back && !e.altKey && !e.metaKey && !e.ctrlKey) {
			consume();
			this.menuBack();
			return;
		}
		if (e.keyCode === KeyCode.Escape || e.keyCode === KeyCode.Backspace) {
			return;
		}
		this.handleMenuKey(e, consume);
		if (!this.mentionMenu.isVisible && !this.editor.hasTextFocus()) {
			this.editor.focus();
		}
	}

	/** Back one level: This Mac goes up a folder until it reaches home; every other view goes to the main list. */
	private menuBack(): void {
		const home = this.computerHome;
		const folder = this.computerFolder;
		if (this.menuView === 'computer' && home && folder && !isEqual(folder, home) && isEqualOrParent(folder, home)) {
			this.openComputer(dirname(folder));
			return;
		}
		this.setMenuView('root');
	}

	//#region This Mac

	/** This Mac at `folder`, or at the user's home. Each folder starts with an empty search. */
	private openComputer(folder: URI | undefined): void {
		this.computerFolder = folder;
		this.computerEntries = undefined;
		if (this.menuView !== 'computer') {
			this.setMenuView('computer');
			return;
		}
		this.filesQuery = '';
		this.paintMentionMenu();
	}

	/** Right opens the focused folder; Left goes up while the search is empty (otherwise it moves the caret). */
	private handleComputerArrow(right: boolean, consume: () => void): boolean {
		if (right) {
			const row = this.mentionMenu.focusedRow;
			if (row?.kind !== 'file' || !row.submenu) {
				return false;
			}
			consume();
			row.run();
			return true;
		}
		if (this.filesQuery ?? this.menuQuery) {
			return false;
		}
		consume();
		this.menuBack();
		return true;
	}

	/** `~/Documents` under home (a full path on Windows, where `~` means nothing). */
	private computerLabel(folder: URI): string {
		const inHome = this.computerHome && !isWindows ? relativePath(this.computerHome, folder) : undefined;
		return inHome === undefined ? this.labelService.getUriLabel(folder) : inHome ? `~/${inHome}` : '~';
	}

	/** Reads the folder shown (home the first time) and repaints if the user is still there. */
	private async loadComputerFolder(): Promise<void> {
		const home = this.computerHome ??= await this.pathService.userHome({ preferLocal: true });
		const folder = this.computerFolder ??= home;
		if (this.computerLoading && isEqual(this.computerLoading, folder)) {
			return;
		}
		this.computerLoading = folder;
		let entries: readonly IComputerEntry[] | 'error';
		try {
			const stat = await this.fileService.resolve(folder, { resolveMetadata: false });
			entries = (stat.children ?? []).map(child => ({ resource: child.resource, name: child.name, isDirectory: child.isDirectory }));
		} catch {
			entries = 'error'; // no permission (macOS asks per folder) or gone
		}
		if (this.computerLoading === folder) {
			this.computerLoading = undefined;
		}
		if (this.disposed || this.menuView !== 'computer' || !this.mentionMenu.isVisible || !isEqual(this.computerFolder, folder)) {
			return;
		}
		this.computerEntries = entries;
		this.paintMentionMenu();
	}

	/**
	 * Back (with the folder's path), Add this folder, then the folder's entries: Desktop, Documents and
	 * Downloads first at home, folders before files. The search filters this folder only; dot entries
	 * show only for a search that starts with a dot.
	 */
	private computerRows(query: string): AgentMentionRow[] {
		const home = this.computerHome;
		const folder = this.computerFolder ?? home;
		const atHome = !folder || !home || isEqual(folder, home);
		const rows: AgentMentionRow[] = [{
			kind: 'item',
			id: 'back',
			label: localize('voltAgent.mention.back', "Back"),
			description: folder ? this.computerLabel(folder) : THIS_MACHINE,
			icon: Codicon.arrowLeft,
			trailing: localize('voltAgent.mention.esc', "Esc"),
			passive: true,
			run: () => this.menuBack(),
		}];
		if (folder && !atHome && !query) {
			rows.push({
				kind: 'item',
				id: 'computer:add',
				label: localize('voltAgent.mention.addFolder', "Add {0}", basename(folder.path)),
				description: localize('voltAgent.mention.thisFolder', "This folder"),
				icon: Codicon.add,
				passive: true,
				run: () => this.pickResource({ resource: folder, kind: FileKind.FOLDER }, true),
			});
		}
		const entries = this.computerEntries;
		if (entries === undefined || entries === 'error') {
			rows.push(this.message(entries === 'error'
				? localize('voltAgent.mention.cannotReadFolder', "Can't read this folder")
				: localize('voltAgent.mention.loadingFolder', "Loading...")));
			return rows;
		}
		const showHidden = query.startsWith('.');
		const rank = (entry: IComputerEntry) => {
			const index = atHome ? HOME_FIRST.indexOf(entry.name) : -1;
			return index < 0 ? HOME_FIRST.length : index;
		};
		const matched = entries
			.filter(entry => showHidden || !entry.name.startsWith('.'))
			.map(entry => ({ entry, labelMatches: query ? matchesFuzzy(query, entry.name, true) : undefined }))
			.filter(item => !query || !!item.labelMatches)
			.sort((a, b) => rank(a.entry) - rank(b.entry)
				|| (a.entry.isDirectory !== b.entry.isDirectory ? (a.entry.isDirectory ? -1 : 1) : compareFileNamesDefault(a.entry.name, b.entry.name)));
		if (!matched.length) {
			rows.push(this.message(query
				? localize('voltAgent.mention.noMatchingEntries', "Nothing here matches")
				: localize('voltAgent.mention.emptyFolder', "Empty folder")));
			return rows;
		}
		for (const { entry, labelMatches } of matched) {
			const file: IMentionFile = { resource: entry.resource, kind: entry.isDirectory ? FileKind.FOLDER : FileKind.FILE };
			rows.push({
				kind: 'file',
				id: entry.resource.toString(),
				resource: entry.resource,
				fileKind: file.kind,
				labelMatches: labelMatches ?? undefined,
				submenu: entry.isDirectory,
				// A folder's row goes in; its hover button adds it without going in.
				action: entry.isDirectory ? { icon: Codicon.add, title: localize('voltAgent.addToChat', "Add to Chat"), run: () => this.pickResource(file, true) } : undefined,
				run: entry.isDirectory ? () => this.openComputer(entry.resource) : () => this.pickResource(file, true),
			});
		}
		return rows;
	}

	//#endregion

	//#region Slash menu

	/** The `/query` token before the cursor, at the start of a line or after a space; not inside a token. */
	private getSlashQuery(): { query: string; range: IRange } | undefined {
		const model = this.editor.getModel();
		const pos = this.editor.getPosition();
		const selection = this.editor.getSelection();
		if (!model || !pos || (selection && !selection.isEmpty())) {
			return undefined;
		}
		const before = model.getLineContent(pos.lineNumber).slice(0, pos.column - 1);
		const match = /(^|\s)(\/[^\s/]*)$/.exec(before);
		if (!match) {
			return undefined;
		}
		const token = match[2];
		const startColumn = pos.column - token.length;
		if (this.findMentionAt({ lineNumber: pos.lineNumber, column: startColumn + 1 })) {
			return undefined;
		}
		return {
			query: token.slice(1),
			range: { startLineNumber: pos.lineNumber, startColumn, endLineNumber: pos.lineNumber, endColumn: pos.column },
		};
	}

	/** Opens, updates, or closes the `/` menu from the token before the cursor. Only typing opens it. */
	private refreshSlashMenu(allowOpen: boolean): void {
		const slash = this.insertingMention || this.mentionMenu.isVisible ? undefined : this.getSlashQuery();
		if (!slash) {
			this.slashToken = undefined;
			this.slashDismissedToken = undefined;
			this.closeSlashMenu();
			return;
		}
		if (!this.editor.hasTextFocus()) {
			this.closeSlashMenu();
			return;
		}
		const token = `${slash.range.startLineNumber}:${slash.range.startColumn}`;
		if (token !== this.slashToken) {
			if (!allowOpen) {
				this.closeSlashMenu();
				return;
			}
			this.slashToken = token;
		}
		if (this.slashDismissedToken === token || (!this.slashMenu.isVisible && !allowOpen)) {
			this.closeSlashMenu();
			return;
		}
		this.slashRange = slash.range;
		this.slashQuery = slash.query;
		this.paintSlashMenu();
	}

	private closeSlashMenu(): void {
		this.slashGeneration++;
		this.slashMenu.hide();
	}

	private paintSlashMenu(): void {
		const generation = ++this.slashGeneration;
		const items = this.slashItems;
		if (!items) {
			void this.ensureSlashItems().then(() => {
				if (generation === this.slashGeneration && this.slashToken && !this.disposed) {
					this.paintSlashMenu();
				}
			});
			return;
		}
		const rows = rankSlashItems(items, this.slashQuery, item => item.command === 'model' ? this.host.currentModelLabel?.() || item.summary : item.summary);
		if (!rows.length) {
			// Nothing matches: the menu gets out of the way until the query matches again.
			this.slashMenu.hide();
			return;
		}
		this.slashMenu.show(rows);
	}

	private ensureSlashItems(): Promise<readonly IAgentSlashItem[]> {
		if (this.slashItems) {
			return Promise.resolve(this.slashItems);
		}
		if (!this.slashItemsLoading) {
			const loading: Promise<readonly IAgentSlashItem[]> = this.customize.getSlashItems().then(items => {
				if (this.slashItemsLoading === loading) {
					this.slashItems = items;
				}
				return items;
			}, () => {
				if (this.slashItemsLoading === loading) {
					this.slashItemsLoading = undefined;
				}
				return [];
			});
			this.slashItemsLoading = loading;
		}
		return this.slashItemsLoading;
	}

	/** Up / Down / Enter / Tab / Escape drive the menu; Alt+Enter picks the entry as a mode. */
	private handleSlashKey(e: IKeyboardEvent, consume: () => void): boolean {
		if (e.metaKey || e.ctrlKey) {
			return false;
		}
		if (e.altKey) {
			if (e.keyCode === KeyCode.Enter && !e.shiftKey && this.slashMenu.hasSelection) {
				consume();
				this.slashMenu.accept(true);
				return true;
			}
			return false;
		}
		switch (e.keyCode) {
			case KeyCode.DownArrow:
				consume();
				this.slashMenu.move(1);
				return true;
			case KeyCode.UpArrow:
				consume();
				this.slashMenu.move(-1);
				return true;
			case KeyCode.Enter:
			case KeyCode.Tab:
				if (e.shiftKey) {
					return false;
				}
				if (!this.slashMenu.hasSelection) {
					this.slashDismissedToken = this.slashToken;
					this.closeSlashMenu();
					return false;
				}
				consume();
				this.slashMenu.accept(false);
				return true;
			case KeyCode.Escape:
				consume();
				this.slashDismissedToken = this.slashToken;
				this.closeSlashMenu();
				return true;
		}
		return false;
	}

	private pickSlash(item: IAgentSlashItem, asMode: boolean): void {
		const range = this.slashRange;
		this.slashToken = undefined;
		this.closeSlashMenu();
		if (!range) {
			return;
		}
		if (item.type === 'builtin-command') {
			// A command acts at once; the typed `/query` goes away.
			this.editor.executeEdits('volt-agent-slash', [{ range: Range.lift(range), text: '' }]);
			this.editor.focus();
			// After this keystroke: the picker or page it opens must not receive it.
			setTimeout(() => this.runSlashCommand(item), 0);
			return;
		}
		const mention = this.slashMention(item, asMode);
		if (asMode) {
			// One mode at a time: an older mode token stays as a one-off use.
			for (const other of this.mentions) {
				other.mode = undefined;
			}
			this.modeItem = item;
		}
		this.insertMention(mention, range);
		this.prepareSlashPrompt(item);
	}

	private runSlashCommand(item: IAgentSlashItem): void {
		if (this.disposed) {
			return;
		}
		switch (item.command) {
			case 'model':
				this.host.openModelPicker?.();
				return;
			case 'customize':
				void this.commandService.executeCommand(CUSTOMIZE_COMMAND_ID);
				return;
			case 'new-chat':
				void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
				return;
			case 'usage':
				void this.commandService.executeCommand(USAGE_COMMAND_ID);
				return;
			case 'device':
				this.openMenuOn('devices');
				return;
		}
	}

	/** Types an @ at the cursor and opens the panel on `view` (Files & Folders, Devices). */
	private openMenuOn(view: MentionMenuView): void {
		this.editor.focus();
		if (view === 'devices') {
			void this.loadDevices();
		}
		if (this.getAtQuery()?.trigger === '@') {
			this.dismissedToken = undefined;
			this.menuToken = undefined;
			this.pendingMenuView = view;
			this.refreshMentionMenu(true);
			return;
		}
		const range = this.cursorRangeAfterSpacer();
		if (!range) {
			return;
		}
		this.pendingMenuView = view;
		const cursor = new Selection(range.startLineNumber, range.startColumn + 1, range.startLineNumber, range.startColumn + 1);
		this.editor.executeEdits('volt-agent-mention-at', [{ range: Range.lift(range), text: '@' }], [cursor]);
	}

	private slashMention(item: IAgentSlashItem, mode: boolean): IAgentMention {
		return {
			id: `skill:${generateUuid()}`,
			kind: 'skill',
			label: `/${item.name}`,
			value: item.name,
			resource: item.resource,
			slash: item,
			mode: mode || undefined,
		};
	}

	/** Reads what the entry sends ahead of time: serialize() runs synchronously at send. */
	private prepareSlashPrompt(item: IAgentSlashItem): void {
		if (item.type === 'builtin-command' || this.slashPrompts.has(item.id) || this.slashPreparations.has(item.id)) {
			return;
		}
		const pending = Promise.all([
			this.customize.resolveSlashPrompt(item),
			this.customize.resolveSlashPrompt(item, SLASH_ARGS_MARK),
		]).then(([plain, withArgs]) => {
			this.slashPrompts.set(item.id, { plain, withArgs });
		}, () => undefined).finally(() => this.slashPreparations.delete(item.id));
		this.slashPreparations.set(item.id, pending);
	}

	/** A restored token finds its entry again by name, then reads what it sends. */
	private attachSlashItem(mention: IAgentMention): void {
		const name = (mention.value ?? mention.label.replace(/^\//, '')).toLowerCase();
		const key = `attach:${mention.id}`;
		const pending = this.ensureSlashItems().then(items => {
			const item = items.find(candidate => candidate.name.toLowerCase() === name);
			if (item && !this.disposed) {
				mention.slash = item;
				mention.resource = item.resource;
				this.prepareSlashPrompt(item);
			}
		}).finally(() => this.slashPreparations.delete(key));
		this.slashPreparations.set(key, pending);
	}

	/** Skills changed on disk: the tokens in the composer pick up the new definitions. */
	private refreshSlashMentions(): void {
		for (const mention of this.mentions) {
			if (mention.kind === 'skill') {
				this.attachSlashItem(mention);
			}
		}
	}

	/**
	 * A known `/name` typed out in full and followed by a space becomes a token, as if picked from the
	 * menu. A plain `/name` at the start of the message has its instructions read in advance too.
	 */
	private tokenizeTypedSlash(): void {
		const model = this.editor.getModel();
		const pos = this.editor.getPosition();
		const items = this.slashItems;
		if (this.insertingMention || !model || !pos || !items) {
			return;
		}
		const find = (name: string) => items.find(candidate => candidate.type !== 'builtin-command' && candidate.name.toLowerCase() === name.toLowerCase());
		const leading = /^\s*\/([\w.:-]+)(?=\s|$)/.exec(model.getLineContent(1));
		const leadingItem = leading ? find(leading[1]) : undefined;
		if (leadingItem) {
			this.prepareSlashPrompt(leadingItem);
		}
		const before = model.getLineContent(pos.lineNumber).slice(0, pos.column - 1);
		const match = /(^|\s)\/([\w.:-]+) $/.exec(before);
		const item = match ? find(match[2]) : undefined;
		if (!match || !item) {
			return;
		}
		const startColumn = pos.column - match[2].length - 2;
		if (this.findMentionAt({ lineNumber: pos.lineNumber, column: startColumn + 1 })) {
			return;
		}
		this.insertMention(this.slashMention(item, false), { startLineNumber: pos.lineNumber, startColumn, endLineNumber: pos.lineNumber, endColumn: pos.column });
		this.prepareSlashPrompt(item);
	}

	/** A plain-text `/name` at the start of the message that names a known entry whose instructions are ready. */
	private typedSlash(text: string, coveredByToken: boolean): { item: IAgentSlashItem; length: number } | undefined {
		if (coveredByToken || !this.slashItems) {
			return undefined;
		}
		const match = /^\s*\/([\w.:-]+)(?=\s|$)/.exec(text);
		if (!match) {
			return undefined;
		}
		const name = match[1].toLowerCase();
		const item = this.slashItems.find(candidate => candidate.type !== 'builtin-command' && candidate.name.toLowerCase() === name);
		return item && this.slashPrompts.has(item.id) ? { item, length: match[0].length } : undefined;
	}

	/** The token's box on screen, for the hover card. */
	private tokenRect(mention: IAgentMention): DOMRect | undefined {
		const model = this.editor.getModel();
		const node = this.editor.getDomNode();
		const range = mention.decorationId && model ? model.getDecorationRange(mention.decorationId) : undefined;
		if (!range || !node) {
			return undefined;
		}
		const start = this.editor.getScrolledVisiblePosition(range.getStartPosition());
		const end = this.editor.getScrolledVisiblePosition(range.getEndPosition());
		if (!start || !end) {
			return undefined;
		}
		const box = node.getBoundingClientRect();
		return new DOMRect(box.left + start.left, box.top + start.top, Math.max(1, end.left - start.left), start.height);
	}

	/** Deleting the mode token turns the mode off. */
	private endModeIf(mention: IAgentMention): void {
		if (mention.kind === 'skill' && mention.mode) {
			this.modeItem = undefined;
		}
		if (mention.kind === 'skill') {
			this.skillHover.hide();
		}
	}

	/** The entry kept on for every message (Alt+Enter), if any. */
	get modeSkill(): IAgentSlashItem | undefined {
		return this.modeItem;
	}

	/** The composer holds only the mode token: nothing the user wrote. */
	isModeOnlyDraft(): boolean {
		const value = this.editor.getModel()?.getValue().trim();
		return !!this.modeItem && value === `/${this.modeItem.name}`;
	}

	/** After a send emptied the composer: puts the mode token back at the start. */
	reseedMode(): void {
		const item = this.modeItem;
		const model = this.editor.getModel();
		if (!item || !model || model.getValueLength() > 0) {
			return;
		}
		this.insertMention(this.slashMention(item, true), { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 });
		this.prepareSlashPrompt(item);
	}

	//#endregion

	private setMenuView(view: MentionMenuView): void {
		this.menuView = view;
		this.filesQuery = undefined;
		this.focusMenuSearch = view === 'files' || view === 'computer';
		if (this.mentionMenu.containsFocus) {
			// Back clicked while the search field (or the list under it) had the keyboard: the panel follows the composer's @.
			this.editor.focus();
		}
		const range = this.menuRange;
		if (range && this.menuQuery) {
			// The typed text picked the category; the sub list starts unfiltered.
			const cursor = new Selection(range.startLineNumber, range.startColumn + 1, range.startLineNumber, range.startColumn + 1);
			this.editor.executeEdits('volt-agent-mention-view', [{ range: Range.lift(range), text: '@' }], [cursor]);
			return;
		}
		this.refreshMentionMenu(true);
	}

	private menuContent(view: MentionMenuView, query: string, searched: readonly IMentionFile[] | undefined): AgentMentionMenuContent {
		const back: AgentMentionRow = {
			kind: 'item',
			id: 'back',
			label: localize('voltAgent.mention.back', "Back"),
			icon: Codicon.arrowLeft,
			trailing: localize('voltAgent.mention.esc', "Esc"),
			passive: true,
			run: () => this.setMenuView('root'),
		};
		const searching = searched === undefined;

		if (view === 'files') {
			const root = this.searchRoot();
			if (!query && root) {
				const recent = this.fileRows('', [], MAX_RECENT_ITEMS);
				return {
					kind: 'tree',
					tree: {
						root,
						top: [back],
						bottom: recent.length ? [
							{ kind: 'separator', id: 'recent:sep' },
							{ kind: 'header', id: 'recent', title: localize('voltAgent.mention.recent', "Recent") },
							...recent.map(row => ({ ...row, id: `recent:${row.id}` })),
						] : [],
						children: folder => this.treeChildren(folder),
						pick: entry => this.pickResource({ resource: entry.resource, kind: entry.isDirectory ? FileKind.FOLDER : FileKind.FILE }),
					},
				};
			}
			const files = this.fileRows(query, searched, MAX_FILE_ITEMS);
			return {
				kind: 'list',
				rows: [back, ...(files.length ? files : [this.message(searching
					? localize('voltAgent.mention.searching', "Searching...")
					: query ? localize('voltAgent.mention.noFiles', "No matching files") : localize('voltAgent.mention.noRecentFiles', "Type to search files"))])],
			};
		}

		if (view === 'computer') {
			return { kind: 'list', rows: this.computerRows(query) };
		}

		if (view === 'terminals') {
			const terminals = this.terminalRows(query);
			return { kind: 'list', rows: [back, ...(terminals.length ? terminals : [this.message(localize('voltAgent.mention.noTerminals', "No open terminals"))])] };
		}

		if (view === 'chats') {
			const chats = this.chatRows(query);
			return { kind: 'list', rows: [back, ...(chats.length ? chats : [this.message(query ? localize('voltAgent.mention.noMatchingChats', "No matching chats") : localize('voltAgent.mention.noChats', "No other chats in this project"))])] };
		}

		if (view === 'boards') {
			const boards = this.boardRows(query);
			return { kind: 'list', rows: [back, ...(boards.length ? boards : [this.message(query ? localize('voltAgent.mention.noMatchingBoards', "No matching boards") : localize('voltAgent.mention.noBoards', "No Scratch boards yet"))])] };
		}

		if (view === 'canvases') {
			const canvases = this.canvasRows(query);
			return {
				kind: 'list', rows: [back, ...(canvases.length ? canvases : [this.message(this.canvasDocs === undefined
					? localize('voltAgent.mention.loadingCanvases', "Loading...")
					: query ? localize('voltAgent.mention.noMatchingCanvases', "No matching canvases") : localize('voltAgent.mention.noCanvases', "No design canvases yet"))])],
			};
		}

		if (view === 'devices') {
			return { kind: 'list', rows: [back, ...this.deviceKindRows(query)] };
		}

		if (view === 'devices:ios' || view === 'devices:android' || view === 'devices:physical') {
			const up: AgentMentionRow = { ...back, run: () => this.setMenuView('devices') };
			const devices = this.deviceRows(view, query);
			return {
				kind: 'list', rows: [up, ...(devices.length ? devices : [this.message(this.deviceLists === undefined
					? localize('voltAgent.mention.loadingDevices', "Loading...")
					: query ? localize('voltAgent.mention.noMatchingDevices', "No matching devices")
						: view === 'devices:ios' ? localize('voltAgent.mention.noSimulators', "No iOS simulators. Install one in Xcode > Settings > Components.")
							: view === 'devices:android' ? localize('voltAgent.mention.noEmulators', "No Android emulators. Create one in Android Studio > Device Manager.")
								: localize('voltAgent.mention.noPhysical', "No phone or tablet is connected"))])],
			};
		}

		// Orchestra off (even with its submenu open): the top level, without @ Agents and @ Machines.
		const orchestraShown = orchestraMentionsShown(this.surfaceService(IVoltFeatureService));
		if (view === 'agents' && orchestraShown) {
			const agents = this.agentRows(query);
			return { kind: 'list', rows: [back, ...(agents.length ? agents : [this.message(query ? localize('voltAgent.mention.noMatchingAgents', "No matching agents") : localize('voltAgent.mention.noAgents', "No agents connected. Sign in to a provider in Settings > Providers."))])] };
		}

		if (view === 'machines' && orchestraShown) {
			const machines = this.machineRows(query);
			return {
				kind: 'list', rows: [back, ...(machines.length ? machines : [this.message(this.machines === undefined
					? localize('voltAgent.mention.loadingMachines', "Loading...")
					: localize('voltAgent.mention.noMatchingMachines', "No matching machines"))])],
			};
		}

		const categories: AgentMentionRow[] = [
			{ kind: 'item', id: 'files', label: localize('voltAgent.mention.files', "Files & Folders"), icon: Codicon.folder, submenu: true, run: () => this.setMenuView('files') },
			// Who and where: agents of any provider (and a team or council of them), and the machines work can run on.
			...(!orchestraShown ? [] : [
				{ kind: 'item' as const, id: 'agents', label: localize('voltAgent.mention.agents', "Agents"), description: localize('voltAgent.mention.agentsDetail', "Models, a team, a council"), icon: Codicon.hubot, submenu: true, run: () => this.setMenuView('agents') },
				{ kind: 'item' as const, id: 'machines', label: localize('voltAgent.mention.machines', "Machines"), description: localize('voltAgent.mention.machinesDetail', "Where the work runs"), icon: Codicon.server, submenu: true, run: () => this.openMachinesView() },
			]),
			...(this.surfaceService(IAgentDevicesService) ? [{ kind: 'item' as const, id: 'devices', label: localize('voltAgent.mention.devices', "Devices"), icon: Codicon.deviceMobile, submenu: true, run: () => this.openDevicesView() }] : []),
			{ kind: 'item', id: 'computer', label: THIS_MACHINE, icon: Codicon.deviceDesktop, submenu: true, run: () => this.openComputer(undefined) },
			{ kind: 'item', id: 'terminals', label: localize('voltAgent.mention.terminals', "Terminals"), icon: Codicon.terminal, submenu: true, run: () => this.setMenuView('terminals') },
			{ kind: 'item', id: 'chats', label: localize('voltAgent.mention.chats', "Chats"), icon: AgentChatMentionIcon, submenu: true, run: () => this.setMenuView('chats') },
			// The surfaces beside a chat: a board or a canvas goes to the agent with what is on it.
			...(this.surfaceOff(SCRATCH_ENABLED_SETTING) ? [] : [{ kind: 'item' as const, id: 'boards', label: localize('voltAgent.mention.boards', "Scratch Boards"), icon: Codicon.notebook, submenu: true, run: () => this.setMenuView('boards') }]),
			...(this.surfaceOff(CANVAS_ENABLED_SETTING) ? [] : [{ kind: 'item' as const, id: 'canvases', label: localize('voltAgent.mention.canvases', "Canvases"), icon: Codicon.symbolColor, submenu: true, run: () => this.openCanvasesView() }]),
			{
				kind: 'item',
				id: 'branch',
				label: localize('voltAgent.mention.branch', "Branch"),
				description: localize('voltAgent.mention.branchDetail', "Reference the current branch diff"),
				icon: Codicon.gitBranch,
				run: () => this.pickMention({ id: generateUuid(), kind: 'branch', label: 'Branch' }),
			},
			{
				kind: 'item',
				id: 'browser',
				label: localize('voltAgent.mention.browser', "Browser"),
				description: localize('voltAgent.mention.browserDetail', "Enable browser tools"),
				icon: Codicon.globe,
				run: () => this.pickMention({ id: generateUuid(), kind: 'browser', label: 'Browser' }),
			},
		];
		const tools = this.fileToolRows(query);
		if (tools.length && !query && view === 'root') {
			// On a file, what can be done to it comes first; the rest is one step away.
			return {
				kind: 'list', rows: [...tools, { kind: 'separator', id: 'tools:sep' }, {
					kind: 'item', id: 'more', label: localize('voltAgent.mention.more', "Files, Chats and More"), icon: Codicon.ellipsis, submenu: true, run: () => this.setMenuView('more'),
				}],
			};
		}
		const shown = query ? filterRows(categories, query) : view === 'more' ? [back, ...categories] : categories;
		// Below the categories: the connected MCP servers, or recent files when there are none.
		const servers = this.mcpRows(query);
		// A typed name finds Scratch boards here too, like files, without opening their list.
		const boards = query && !this.surfaceOff(SCRATCH_ENABLED_SETTING) ? this.boardRows(query, MAX_ROOT_BOARD_ITEMS) : [];
		const files = servers.length && !query ? [] : this.fileRows(query, searched, query ? MAX_FILE_ITEMS : MAX_RECENT_ITEMS);
		const rest = [...servers, ...boards, ...files];
		const rows: AgentMentionRow[] = query ? [...tools, ...shown] : [...shown];
		if (rest.length) {
			if (rows.length) {
				rows.push({ kind: 'separator', id: 'sep' });
			}
			rows.push(...rest);
		}
		if (!rows.length) {
			rows.push(this.message(searching ? localize('voltAgent.mention.searching', "Searching...") : localize('voltAgent.mention.noResults', "No results")));
		}
		return { kind: 'list', rows };
	}

	private message(text: string): AgentMentionRow {
		return { kind: 'message', id: 'message', text };
	}

	/** What agents can do to the file under this comment, by group; a query searches names and details. */
	private fileToolRows(query: string): AgentMentionRow[] {
		const rows: AgentMentionRow[] = [];
		for (const group of this.host.fileTools?.() ?? []) {
			const items = group.tools.flatMap((tool): AgentMentionRow[] => {
				const labelMatches = query ? matchesFuzzy(query, tool.label, true) : undefined;
				if (query && !labelMatches && !(tool.detail && matchesFuzzy(query, tool.detail, true))) {
					return [];
				}
				return [{
					kind: 'item', id: `tool:${tool.id}`, label: tool.label, labelMatches: labelMatches ?? undefined, description: tool.detail, icon: tool.icon,
					run: () => this.pickMention({ id: generateUuid(), kind: 'tool', label: tool.label, value: tool.how }),
				}];
			});
			if (items.length) {
				rows.push(...(query ? [] : [{ kind: 'header' as const, id: `tools:${group.title}`, title: group.title }]), ...items);
			}
		}
		return rows;
	}

	private mcpRows(query: string): AgentMentionRow[] {
		const rows: AgentMentionRow[] = [];
		for (const server of this.mcpServers ?? []) {
			const labelMatches = query ? matchesFuzzy(query, server.name, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({
				kind: 'item',
				id: `mcp:${server.name}`,
				label: server.name,
				labelMatches: labelMatches ?? undefined,
				description: server.scope === 'project'
					? localize('voltAgent.mention.projectMcp', "Project MCP server")
					: localize('voltAgent.mention.userMcp', "User MCP server"),
				icon: Codicon.server,
				trailing: server.state === 'ready' ? localize('voltAgent.mention.mcpReady', "Ready")
					: server.state === 'error' ? (server.needsAuth ? localize('voltAgent.mention.mcpNeedsAuth', "Needs sign-in") : localize('voltAgent.mention.mcpError', "Error"))
						: server.state === 'connecting' ? localize('voltAgent.mention.mcpConnecting', "Connecting...")
							: undefined,
				trailingTone: server.state === 'error' ? (server.needsAuth ? 'warning' : 'error') : undefined,
				trailingTitle: server.state === 'error' ? server.error : undefined,
				run: () => this.pickMention({ id: generateUuid(), kind: 'mcp', label: server.name }),
			});
		}
		return rows;
	}

	//#region # Pull requests

	/**
	 * Reads the `#` menu's pull requests for `token`: the chat's linked ones at once, then the
	 * repository's open ones from the query cache the Pull Requests sidebar fills (cached lists show
	 * at once; a stale one is fetched again behind them).
	 */
	private loadPullRequests(token: string): void {
		this.pullRequestToken = token;
		const pullRequests = this.surfaceService(IAgentPullRequestService);
		const sessionId = this.host.sessionId?.();
		const linked: IAgentMentionPullRequest[] = pullRequests && sessionId
			? visibleLinks(pullRequests.links(sessionId)).map(link => ({
				repo: link.repo,
				number: link.number,
				url: link.url || pullRequestWebUrl(link.repo, link.number),
				title: link.snapshot?.title ?? '',
				state: link.snapshot?.state,
			}))
			: [];
		this.pullRequestItems = linked;
		void this.readPullRequestList(sessionId).then(listed => {
			if (this.disposed || this.pullRequestToken !== token || !listed.length) {
				return;
			}
			this.pullRequestItems = mergePullRequestLists(linked, listed);
			if (this.menuToken === token && this.menuView === 'pullRequests' && this.dismissedToken !== token && this.editor.hasTextFocus()) {
				this.paintMentionMenu();
			}
		});
	}

	/** The open pull requests of the chat's GitHub repository; none for another host or a folder without one. */
	private async readPullRequestList(sessionId: string | undefined): Promise<IAgentMentionPullRequest[]> {
		const pullRequests = this.surfaceService(IAgentPullRequestService);
		const cache = this.surfaceService(IVoltQueryCache);
		if (!pullRequests || !cache) {
			return [];
		}
		const root = this.searchRoot();
		const folder = (sessionId ? pullRequests.folderFor(sessionId) : undefined) ?? (root?.scheme === 'file' ? root.fsPath : undefined);
		if (!folder) {
			return [];
		}
		try {
			const repo = await cache.read(repoQuery(pullRequests, folder));
			if (!repo || repo.provider !== 'github') {
				return [];
			}
			const page = await cache.read(listQuery(pullRequests, repo, 'open'));
			return page.pullRequests.map(pr => ({ repo: pr.repo, number: pr.number, url: pr.url, title: pr.title, state: pr.state }));
		} catch {
			// Signed out, offline, no gh: the menu stays closed and `#` is plain text.
			return [];
		}
	}

	/** `#45302` in bold, then the title; the icon says open, draft, merged or closed. */
	private pullRequestRows(query: string): AgentMentionRow[] {
		return filterPullRequests(this.pullRequestItems, query, MAX_PULL_REQUEST_ITEMS).map(({ pr, titleMatches }) => ({
			kind: 'item',
			id: `pr:${pr.repo.host}/${pr.repo.owner}/${pr.repo.name}#${pr.number}`,
			badge: `#${pr.number}`,
			label: pr.title,
			labelMatches: titleMatches,
			icon: prStateIcon(pr.state ?? 'open'),
			run: () => this.pickMention({ id: generateUuid(), kind: 'pullRequest', label: `#${pr.number}`, value: pr.url, pullRequest: pr }),
		}));
	}

	//#endregion

	private terminalRows(query: string): AgentMentionRow[] {
		const rows: AgentMentionRow[] = [];
		for (const instance of this.terminalService.instances) {
			const labelMatches = query ? matchesFuzzy(query, instance.title, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({
				kind: 'item',
				id: `terminal:${instance.instanceId}`,
				label: instance.title,
				labelMatches: labelMatches ?? undefined,
				icon: Codicon.terminal,
				run: () => this.pickMention({ id: generateUuid(), kind: 'terminal', label: truncateLabel(instance.title, 40), resource: instance.resource }),
			});
		}
		return rows;
	}

	/** Other chats of this project, drafts included, newest first, with their age like the sidebar. */
	private chatRows(query: string): AgentMentionRow[] {
		const root = this.searchRoot()?.fsPath;
		const current = this.host.sessionId?.();
		const now = Date.now();
		const rows: AgentMentionRow[] = [];
		const sessions = this.agentHistory.list({ inWindow: true })
			.filter(session => session.id !== current && (session.turnCount > 0 || session.hasDraft)
				&& (!root || session.workspaceFolder === root || !!session.workspaceFolders?.includes(root)))
			.sort((a, b) => b.updatedAt - a.updatedAt);
		for (const session of sessions) {
			const draft = session.turnCount === 0;
			if (draft && !this.draftTexts.has(session.id)) {
				this.loadDraftText(session.id);
			}
			const title = session.title || session.preview || (draft ? this.draftTexts.get(session.id) : undefined)
				|| (draft ? localize('voltAgent.mention.untitledDraft', "New Chat") : localize('voltAgent.mention.untitledChat', "Untitled chat"));
			const labelMatches = query ? matchesFuzzy(query, title, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({
				kind: 'item',
				id: `chat:${session.id}`,
				label: title,
				labelMatches: labelMatches ?? undefined,
				icon: AgentChatMentionIcon,
				description: draft ? localize('voltAgent.mention.draft', "Draft") : compactSessionAge(session.updatedAt, now),
				run: () => {
					void this.loadChatContext(session.id);
					this.pickMention({ id: generateUuid(), kind: 'chat', label: truncateLabel(title, 40), value: session.id });
				},
			});
			if (rows.length >= MAX_CHAT_ITEMS) {
				break;
			}
		}
		return rows;
	}

	/** A draft chat's unsent text, one line, as its name in the Chats list; drawn again once read. */
	private loadDraftText(sessionId: string): void {
		this.draftTexts.set(sessionId, undefined);
		void this.agentHistory.open(sessionId).loadDraft().then(draft => {
			const text = draft?.text.replace(/\s+/g, ' ').trim();
			if (!text) {
				return;
			}
			this.draftTexts.set(sessionId, text);
			if (this.menuView === 'chats') {
				this.refreshMentionMenu(false);
			}
		}, () => { /* no draft file: the row keeps its fallback name */ });
	}

	/** Settings > Canvas & Scratch turned the surface off: no way to mention it either. */
	private surfaceOff(setting: string): boolean {
		return this.configurationService.getValue(setting) === false;
	}

	/** Optional: the board and canvas services are not in every workbench (tests, the web build's slices). */
	private surfaceService<T>(id: ServiceIdentifier<T>): T | undefined {
		return this.instantiationService.invokeFunction(accessor => accessor.getIfExists(id));
	}

	/** Scratch boards: the ones open in a tab and this chat's own first, then the last edited. */
	private boardRows(query: string, limit = MAX_CHAT_ITEMS): AgentMentionRow[] {
		const boards = this.surfaceService(IScratchBoardService);
		if (!boards) {
			return [];
		}
		const open = new Set([this.editorService.activeEditor, ...this.editorService.visibleEditors]
			.flatMap(input => input instanceof ScratchBoardEditorInput && input.boardId ? [input.boardId] : []));
		const sessionId = this.host.sessionId?.();
		const own = sessionId ? this.surfaceService(IScratchSessionLinks)?.boardFor(sessionId) : undefined;
		const rank = (id: string) => open.has(id) ? 2 : id === own ? 1 : 0;
		const now = Date.now();
		const rows: AgentMentionRow[] = [];
		const metas = boards.index.boards.filter(meta => !meta.deleted && !meta.archived)
			.sort((a, b) => rank(b.id) - rank(a.id) || (b.edited || b.created) - (a.edited || a.created));
		for (const meta of metas) {
			const title = boardDisplayTitle(meta);
			const labelMatches = query ? matchesFuzzy(query, title, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({
				kind: 'item',
				id: `board:${meta.id}`,
				label: title,
				labelMatches: labelMatches ?? undefined,
				icon: Codicon.notebook,
				description: compactSessionAge(meta.edited || meta.created, now),
				trailing: open.has(meta.id) ? localize('voltAgent.mention.boardOpen', "Open") : meta.id === own ? localize('voltAgent.mention.boardThisChat', "This chat") : undefined,
				run: () => {
					void this.loadSurfaceContext('scratch', meta.id);
					this.pickMention({ id: generateUuid(), kind: 'scratch', label: truncateLabel(title, 40), value: meta.id });
				},
			});
			if (rows.length >= limit) {
				break;
			}
		}
		return rows;
	}

	private openDevicesView(): void {
		this.setMenuView('devices');
		void this.loadDevices();
	}

	/** Simulators and emulators, listed when the Devices view opens, then drawn again. */
	private async loadDevices(): Promise<void> {
		const devices = this.surfaceService(IAgentDevicesService);
		if (!devices) {
			this.deviceLists = [];
			return;
		}
		this.deviceLists = devices.cached().length ? devices.cached() : this.deviceLists;
		const lists = await devices.list(true).catch(() => [] as readonly IHostDevices[]);
		this.deviceLists = lists;
		if (this.mentionMenu.isVisible && this.menuView.startsWith('devices')) {
			this.refreshMentionMenu(false);
		}
	}

	private devicesOfKind(kind: DeviceMenuKind): { target: IDeviceTarget; key: string }[] {
		const devices = this.surfaceService(IAgentDevicesService);
		const found: { target: IDeviceTarget; key: string }[] = [];
		for (const entry of this.deviceLists ?? []) {
			for (const device of entry.devices) {
				const matches = kind === 'devices:physical' ? device.kind === 'physical'
					: device.kind !== 'physical' && device.platform === (kind === 'devices:ios' ? 'ios' : 'android');
				if (matches && devices) {
					const target = { host: entry.host, device };
					found.push({ target, key: devices.keyOf(target) });
				}
			}
		}
		// Running ones first, like Xcode's and Android Studio's device menus.
		return found.sort((a, b) => Number(b.target.device.state === 'booted') - Number(a.target.device.state === 'booted'));
	}

	/** iOS Simulators, Android Emulators, Connected Devices: each opens its own list. */
	private deviceKindRows(query: string): AgentMentionRow[] {
		const kinds: { view: DeviceMenuKind; label: string; icon: ThemeIcon }[] = [
			{ view: 'devices:ios', label: localize('voltAgent.mention.iosSimulators', "iOS Simulators"), icon: Codicon.deviceMobile },
			{ view: 'devices:android', label: localize('voltAgent.mention.androidEmulators', "Android Emulators"), icon: Codicon.deviceMobile },
			{ view: 'devices:physical', label: localize('voltAgent.mention.physicalDevices', "Connected Devices"), icon: Codicon.plug },
		];
		const rows: AgentMentionRow[] = kinds.map(kind => {
			const all = this.devicesOfKind(kind.view);
			const running = all.filter(entry => entry.target.device.state === 'booted').length;
			return {
				kind: 'item' as const,
				id: kind.view,
				label: kind.label,
				icon: kind.icon,
				description: this.deviceLists === undefined ? undefined
					: running ? localize('voltAgent.mention.devicesRunning', "{0} running", running)
						: all.length ? localize('voltAgent.mention.devicesCount', "{0} available", all.length) : localize('voltAgent.mention.devicesNone', "None"),
				submenu: true,
				run: () => this.setMenuView(kind.view),
			};
		});
		// Typing after `/device` searches every device at once.
		if (query) {
			const matches = (['devices:ios', 'devices:android', 'devices:physical'] as const).flatMap(view => this.deviceRows(view, query));
			return [...filterRows(rows, query), ...(matches.length ? [{ kind: 'separator' as const, id: 'devices:sep' }, ...matches] : [])];
		}
		return rows;
	}

	private deviceRows(view: DeviceMenuKind, query: string): AgentMentionRow[] {
		const rows: AgentMentionRow[] = [];
		const local = this.surfaceService(IAgentDevicesService)?.hosts()[0]?.id;
		for (const { target, key } of this.devicesOfKind(view)) {
			const { device, host } = target;
			const labelMatches = query ? matchesFuzzy(query, device.name, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			const running = device.state === 'booted';
			const facts = [device.runtime, host.id !== local ? host.label : undefined].filter(Boolean).join(' · ');
			rows.push({
				kind: 'item',
				id: `device:${key}`,
				label: device.name,
				labelMatches: labelMatches ?? undefined,
				icon: device.kind === 'physical' ? Codicon.plug : Codicon.deviceMobile,
				description: facts || undefined,
				trailing: running ? localize('voltAgent.mention.deviceRunning', "Running") : device.state === 'booting' ? localize('voltAgent.mention.deviceBooting', "Booting") : undefined,
				run: () => this.pickDevice(target, key),
			});
		}
		return rows;
	}

	/** The chip goes in the prompt; the device starts (headless) and opens beside this chat at once. */
	private pickDevice(target: IDeviceTarget, key: string): void {
		this.pickMention({ id: generateUuid(), kind: 'device', label: truncateLabel(target.device.name, 40), value: key });
		const devices = this.surfaceService(IAgentDevicesService);
		const sessionId = this.host.sessionId?.();
		if (sessionId) {
			devices?.attachToChat(sessionId, key);
		}
		const open = () => void this.commandService.executeCommand(OPEN_DEVICE_PREVIEW_COMMAND_ID, key, sessionId);
		if (devices && target.device.state !== 'booted' && target.device.state !== 'booting' && target.device.kind !== 'physical') {
			// Opened once the boot started, so the tab shows it booting rather than shut down.
			void devices.boot(target, undefined, { waitUntilReady: false }).then(open, err => this.notificationService.warn(localize('voltAgent.mention.bootFailed', "Could not start {0}: {1}", target.device.name, err instanceof Error ? err.message : String(err))));
			return;
		}
		open();
	}

	/** Team and Council first, then every connected model by provider. */
	private agentRows(query: string): AgentMentionRow[] {
		const rows: AgentMentionRow[] = [];
		const ways = [
			{ value: MENTION_TEAM_VALUE, label: localize('voltAgent.mention.team', "Team"), detail: localize('voltAgent.mention.teamDetail', "Many agents splitting the work"), icon: Codicon.organization },
			{ value: MENTION_COUNCIL_VALUE, label: localize('voltAgent.mention.council', "Council"), detail: localize('voltAgent.mention.councilDetail', "Models from different providers decide together"), icon: Codicon.law },
		];
		for (const way of ways) {
			const labelMatches = query ? matchesFuzzy(query, way.label, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({ kind: 'item', id: `agent:${way.value}`, label: way.label, labelMatches: labelMatches ?? undefined, description: way.detail, icon: way.icon, run: () => this.pickMention({ id: generateUuid(), kind: 'agent', label: way.label, value: way.value }) });
		}
		const items = this.runtime.listCatalog().filter(item => item.enabled);
		let lastProvider: string | undefined;
		for (const item of items) {
			const text = `${item.label} ${item.qualifier ?? ''} ${item.providerId}`;
			const labelMatches = query ? matchesFuzzy(query, item.label, true) : undefined;
			if (query && !labelMatches && !matchesFuzzy(query, text, true)) {
				continue;
			}
			if (item.providerId !== lastProvider) {
				rows.push({ kind: 'header', id: `agents:${item.providerId}`, title: item.providerId });
				lastProvider = item.providerId;
			}
			rows.push({
				kind: 'item',
				id: `agent:${item.ref}`,
				label: item.label,
				labelMatches: labelMatches ?? undefined,
				description: [item.qualifier, item.kind === 'agent' ? localize('voltAgent.mention.harness', "agent") : localize('voltAgent.mention.api', "model API")].filter(Boolean).join(' · '),
				icon: Codicon.hubot,
				run: () => this.pickMention({ id: generateUuid(), kind: 'agent', label: truncateLabel(item.label, 40), value: item.ref }),
			});
			if (rows.length >= MAX_CHAT_ITEMS * 2) {
				break;
			}
		}
		return rows;
	}

	/** The Machines list: this machine at once, the remote servers once the relay answers. */
	private openMachinesView(): void {
		this.setMenuView('machines');
		const capacity = parseMachineCapacity(this.configurationService.getValue<unknown>(ORCH_MACHINE_CAPACITY_SETTING));
		const local = localMachine(THIS_MACHINE, capacity, 0);
		this.machines = undefined;
		const cloud = this.surfaceService(IAgentCloudTasksService);
		const done = (list: readonly IOrchestraMachine[]) => {
			this.machines = list;
			if (this.menuView === 'machines') {
				this.refreshMentionMenu(false);
			}
		};
		if (!cloud) {
			done([local]);
			return;
		}
		const timeout = new Promise<[]>(resolve => setTimeout(() => resolve([]), 4_000));
		void Promise.race([cloud.runners(), timeout]).then(
			runners => done([local, ...runners.map(machine => runnerMachine(machine, Date.now()))]),
			() => done([local]),
		);
	}

	private machineRows(query: string): AgentMentionRow[] {
		const rows: AgentMentionRow[] = [];
		for (const machine of this.machines ?? []) {
			const labelMatches = query ? matchesFuzzy(query, machine.name, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({
				kind: 'item',
				id: `machine:${machine.id}`,
				label: machine.name,
				labelMatches: labelMatches ?? undefined,
				description: machine.detail || undefined,
				icon: machine.kind === 'local' ? Codicon.deviceDesktop : Codicon.server,
				trailing: machine.kind === 'local' ? undefined : machine.online ? localize('voltAgent.mention.online', "Online") : localize('voltAgent.mention.offline', "Offline"),
				run: () => this.pickMention({ id: generateUuid(), kind: 'machine', label: truncateLabel(machine.name, 40), value: machine.id }),
			});
		}
		if (this.machines && !query) {
			rows.push({ kind: 'separator', id: 'machines:sep' }, {
				kind: 'item',
				id: 'machines:add',
				label: localize('voltAgent.mention.addMachine', "Add Remote Server..."),
				icon: Codicon.add,
				passive: true,
				run: () => {
					this.closeMentionMenu();
					void this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'orchestration');
				},
			});
		}
		return rows;
	}

	/** The Canvases list: read from disk when it opens, then drawn again. */
	private openCanvasesView(): void {
		this.setMenuView('canvases');
		const canvases = this.surfaceService(IVoltCanvasService);
		if (!canvases) {
			this.canvasDocs = [];
			return;
		}
		void canvases.listAll().then(docs => {
			this.canvasDocs = docs;
			if (this.menuView === 'canvases') {
				this.refreshMentionMenu(false);
			}
		}, () => this.canvasDocs = []);
	}

	/** Design canvases, the last changed first; this chat's own lead. */
	private canvasRows(query: string): AgentMentionRow[] {
		const current = this.host.sessionId?.();
		const now = Date.now();
		const docs = [...this.canvasDocs ?? []].sort((a, b) => Number(b.chat === current) - Number(a.chat === current) || b.updatedAt - a.updatedAt);
		const rows: AgentMentionRow[] = [];
		for (const doc of docs) {
			const labelMatches = query ? matchesFuzzy(query, doc.title, true) : undefined;
			if (query && !labelMatches) {
				continue;
			}
			rows.push({
				kind: 'item',
				id: `canvas:${doc.id}`,
				label: doc.title,
				labelMatches: labelMatches ?? undefined,
				icon: Codicon.symbolColor,
				description: compactSessionAge(doc.updatedAt, now),
				run: () => {
					void this.loadSurfaceContext('canvas', doc.id);
					this.pickMention({ id: generateUuid(), kind: 'canvas', label: truncateLabel(doc.title, 40), value: doc.id });
				},
			});
			if (rows.length >= MAX_CHAT_ITEMS) {
				break;
			}
		}
		return rows;
	}

	/**
	 * Reads what a mentioned board or canvas holds once, so sending can attach it without waiting:
	 * a board's text, diagram and frames as the agent reads them; a canvas's frames and comments.
	 */
	private async loadSurfaceContext(kind: 'scratch' | 'canvas', id: string): Promise<void> {
		const key = `${kind}:${id}`;
		if (this.surfaceContexts.has(key)) {
			return;
		}
		try {
			if (kind === 'scratch') {
				const boards = this.surfaceService(IScratchBoardService);
				const meta = boards?.getBoard(id);
				const doc = meta ? await boards!.readBoardDocument(id) : undefined;
				if (meta && doc) {
					const text = doc.elements.length ? describeForAgent(doc.elements, { boardTitle: boardDisplayTitle(meta), whole: true }) : 'The board is empty.';
					this.surfaceContexts.set(key, text.length > MAX_CHAT_CONTEXT_CHARS ? `${text.slice(0, MAX_CHAT_CONTEXT_CHARS)}\n...` : text);
				}
				return;
			}
			const doc = await this.surfaceService(IVoltCanvasService)?.get(id);
			if (doc) {
				const frames = doc.frames.map(frame => `- ${frame.id}: ${frame.name} (${frame.kind})`);
				const open = doc.comments.filter(comment => comment.status !== 'resolved').length;
				this.surfaceContexts.set(key, [
					`Design canvas "${doc.title}", version ${doc.version}, ${doc.frames.length} frame${doc.frames.length === 1 ? '' : 's'}${open ? `, ${open} open comment${open === 1 ? '' : 's'}` : ''}.`,
					...frames,
				].join('\n'));
			}
		} catch {
			// Unreadable: the mention still names the surface and its id.
		}
	}

	/** Recently opened files first, then the workspace search, ranked like Quick Open. */
	private fileRows(query: string, searched: readonly IMentionFile[] | undefined, limit: number): IAgentMentionFileRow[] {
		const seen = new Set<string>();
		const candidates: IMentionFile[] = [];
		const add = (file: IMentionFile) => {
			const key = file.resource.toString();
			if (!seen.has(key)) {
				seen.add(key);
				candidates.push(file);
			}
		};
		for (const item of this.historyService.getHistory()) {
			const resource = EditorResourceAccessor.getOriginalUri(item);
			if (resource && this.fileService.hasProvider(resource)) {
				add({ resource, kind: FileKind.FILE });
			}
		}
		for (const file of searched ?? []) {
			add(file);
		}

		let ranked: { file: IMentionFile; labelMatch?: IMatch[] }[];
		if (query) {
			const prepared = prepareQuery(query);
			const cache: FuzzyScorerCache = Object.create(null) as FuzzyScorerCache;
			const accessor: IItemAccessor<IMentionFile> = {
				getItemLabel: file => basename(file.resource.path),
				getItemDescription: file => this.folderLabel(file.resource),
				getItemPath: file => file.resource.fsPath,
			};
			ranked = candidates
				.map(file => ({ file, score: scoreItemFuzzy(file, prepared, true, accessor, cache) }))
				.filter(item => item.score.score > 0)
				.sort((a, b) => compareItemsByFuzzyScore(a.file, b.file, prepared, true, accessor, cache))
				.map(item => ({ file: item.file, labelMatch: item.score.labelMatch }));
		} else {
			ranked = candidates.map(file => ({ file }));
		}

		return ranked.slice(0, limit).map(({ file, labelMatch }) => ({
			kind: 'file',
			id: file.resource.toString(),
			resource: file.resource,
			fileKind: file.kind,
			labelMatches: labelMatch,
			description: this.folderLabel(file.resource) || undefined,
			run: () => this.pickResource(file),
		}));
	}

	/** A folder's children like the explorer: folders first, natural name order, `files.exclude` hidden. */
	private async treeChildren(folder: URI): Promise<IAgentMentionTreeEntry[]> {
		const stat = await this.fileService.resolve(folder, { resolveMetadata: false });
		const root = this.searchRoot();
		const excludes = this.configurationService.getValue<IExpression>('files.exclude', { resource: folder }) ?? {};
		return (stat.children ?? [])
			.filter(child => !glob(excludes, (root && relativePath(root, child.resource)) || child.name))
			.sort((a, b) => a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : compareFileNamesDefault(a.name, b.name))
			.map(child => ({ resource: child.resource, isDirectory: child.isDirectory }));
	}

	/** Folder of a file, relative to the project when inside it (`src/app`), else a home-relative path. */
	private folderLabel(resource: URI): string {
		const folder = dirname(resource);
		const root = this.searchRoot();
		if (root && isEqualOrParent(folder, root)) {
			return relativePath(root, folder) ?? '';
		}
		return this.labelService.getUriLabel(folder, { relative: true });
	}

	private pickMention(mention: IAgentMention): void {
		const range = this.menuRange;
		this.menuToken = undefined;
		this.closeMentionMenu();
		if (range) {
			this.insertMention(mention, range);
		}
	}

	/** `attaching`: from outside the project (This Mac), a file is copied in like a dropped one. */
	private pickResource(file: IMentionFile, attaching = false): void {
		const range = this.menuRange;
		this.menuToken = undefined;
		this.closeMentionMenu();
		if (range) {
			void this.insertResource(file.resource, range, file.kind, attaching);
		}
	}

	/** The hover button on a file row. */
	private openBeside(resource: URI): void {
		if (this.host.openResource) {
			this.host.openResource(resource);
		} else {
			void this.editorService.openEditor({ resource, options: { pinned: true, revealIfOpened: true } });
		}
	}

	private searchRoot(): URI | undefined {
		return this.host.root?.() ?? this.workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	private async searchWorkspace(query: string, token: CancellationToken): Promise<IMentionFile[]> {
		const root = this.searchRoot();
		if (!root) {
			return [];
		}
		try {
			const result = await searchFilesAndFolders(root, query, true, token, undefined, this.configurationService, this.searchService);
			return [
				...result.folders.map(resource => ({ resource, kind: FileKind.FOLDER })),
				...result.files.map(resource => ({ resource, kind: FileKind.FILE })),
			];
		} catch {
			return []; // cancelled or failed search
		}
	}

	/** Loads a past chat's transcript once, so sending can attach it without waiting. */
	private async loadChatContext(sessionId: string): Promise<void> {
		if (this.chatContexts.has(sessionId)) {
			return;
		}
		try {
			const handle = this.agentHistory.open(sessionId);
			const transcript = await handle.load();
			const parts: string[] = [];
			for (const turn of transcript.turns) {
				parts.push(`User: ${turn.user.text.trim()}`);
				if (turn.assistant?.text.trim()) {
					parts.push(`Assistant: ${turn.assistant.text.trim()}`);
				}
			}
			// A draft chat has no turns yet: what the user is writing there is what it holds.
			const draft = parts.length ? undefined : (await handle.loadDraft())?.text.trim();
			if (draft) {
				parts.push(`Unsent draft: ${draft}`);
			}
			const text = parts.join('\n\n');
			// Keep the end: the latest turns say where the chat landed.
			this.chatContexts.set(sessionId, text.length > MAX_CHAT_CONTEXT_CHARS ? `...\n${text.slice(-MAX_CHAT_CONTEXT_CHARS)}` : text);
		} catch {
			// A missing log: the mention still names the chat.
		}
	}

	/**
	 * What a chat, terminal or `/` mention stands for, appended after the prompt. `args` is the rest
	 * of the message (a command's `$ARGUMENTS`); `typed` is an entry named by plain text at the start.
	 */
	private contextBlocks(mentions: readonly IAgentMention[], args = '', typed?: IAgentSlashItem): string[] {
		const blocks: string[] = [];
		const seen = new Set<string>();
		const slashBlock = (item: IAgentSlashItem) => {
			const prompt = this.slashPrompts.get(item.id);
			const block = args ? prompt?.withArgs?.split(SLASH_ARGS_MARK).join(args) : prompt?.plain;
			if (block && !seen.has(`slash:${item.id}`)) {
				seen.add(`slash:${item.id}`);
				blocks.push(block);
			}
		};
		if (typed) {
			slashBlock(typed);
		}
		for (const mention of mentions) {
			if (mention.kind === 'skill') {
				if (mention.slash) {
					slashBlock(mention.slash);
				}
				continue;
			}
			const key = `${mention.kind}:${mention.value ?? mention.resource?.toString() ?? mention.label}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			if (mention.kind === 'chat' && mention.value) {
				// Who the chat is and how to reach it go with the transcript: its agent, checkout and tools
				// (thread_read / thread_inspect / thread_send / thread_fork) are one call away.
				const transcript = this.chatContexts.get(mention.value);
				const meta = this.agentHistory.get(mention.value);
				blocks.push(attachedChatBlock({
					id: mention.value,
					title: meta?.title || mention.label,
					status: meta?.status,
					model: meta?.model,
					project: meta?.workspaceLabel,
					checkout: meta?.worktreePath ?? meta?.workspaceFolder,
					branch: meta?.worktreeBranch,
					turns: meta?.turnCount,
					clipped: transcript?.startsWith('...\n'),
				}, transcript));
			} else if (mention.kind === 'terminal' && mention.resource) {
				const output = this.terminalOutput(mention.resource);
				if (output) {
					blocks.push(`<attached_terminal name="${mention.label}">\n${output}\n</attached_terminal>`);
				}
			} else if (mention.kind === 'scratch' && mention.value) {
				// The board itself, and how to answer on it: the agent draws there, not in the chat.
				const content = this.surfaceContexts.get(`scratch:${mention.value}`);
				blocks.push(`<attached_scratch_board title="${mention.label}" boardId="${mention.value}">\n${content ? `${content}\n\n` : ''}Answer on this board: read it with scratch_read and draw with scratch_draw (boardId "${mention.value}"; pass a frame's id as replace to redraw it).\n</attached_scratch_board>`);
			} else if (mention.kind === 'device' && mention.value) {
				const target = this.surfaceService(IAgentDevicesService)?.find(mention.value);
				const id = target?.device.id ?? mention.value.split('/').slice(2).join('/');
				const facts = target ? describeDevice(target.device, target.host.label).replace(/^- /, '') : mention.label;
				const runId = target?.device.platform === 'android' ? target.device.serial ?? id : id;
				blocks.push(`<attached_device name="${mention.label}" id="${id}">\n${facts}\nThe user picked this device for this chat. Volt started it headless and shows it beside this chat; do not open Simulator.app or an emulator window. Use the device_* tools with device "${id}" (they default to it in this chat), and run the app on it by this id (for example \`flutter run -d ${runId}\`).\n</attached_device>`);
			} else if (mention.kind === 'machine' && mention.value) {
				const machine = this.machines?.find(candidate => candidate.id === mention.value)
					?? (mention.value === LOCAL_MACHINE_ID ? localMachine(THIS_MACHINE, parseMachineCapacity(this.configurationService.getValue<unknown>(ORCH_MACHINE_CAPACITY_SETTING)), 0) : undefined);
				// A sandboxed chat's work stays on this machine: the block says so instead of pointing at machine_run.
				const sessionId = this.host.sessionId?.();
				const sandboxed = !!sessionId && this.runtime.getSandboxSettings(sessionId).level !== 'off';
				blocks.push(machineMentionBlock(machine ?? { id: mention.value, name: mention.label, kind: 'runner', online: true, detail: '' }, sandboxed));
			} else if (mention.kind === 'agent') {
				// A team or council works with the models mentioned beside it.
				const models = mentions.filter(other => other.kind === 'agent' && other.value && other.value !== MENTION_TEAM_VALUE && other.value !== MENTION_COUNCIL_VALUE).map(other => other.value!);
				const way = mentions.some(other => other.kind === 'agent' && (other.value === MENTION_TEAM_VALUE || other.value === MENTION_COUNCIL_VALUE));
				if (mention.value === MENTION_TEAM_VALUE || mention.value === MENTION_COUNCIL_VALUE || !way) {
					blocks.push(agentMentionBlock(mention, models));
				}
			} else if (mention.kind === 'tool' && mention.value) {
				blocks.push(fileToolBlock(mention.label, mention.value));
			} else if (mention.kind === 'canvas' && mention.value) {
				const content = this.surfaceContexts.get(`canvas:${mention.value}`);
				blocks.push(`<attached_canvas title="${mention.label}" canvasId="${mention.value}">\n${content ? `${content}\n\n` : ''}Work on this canvas: read it with canvas_read and change it with canvas_update (id "${mention.value}") rather than making a new one.\n</attached_canvas>`);
			}
		}
		return blocks;
	}

	private terminalOutput(resource: URI): string | undefined {
		const lines: string[] = [];
		const iterator = this.terminalService.getInstanceFromResource(resource)?.xterm?.getBufferReverseIterator();
		if (!iterator) {
			return undefined;
		}
		for (const line of iterator) {
			lines.push(line);
			if (lines.length >= MAX_TERMINAL_LINES) {
				break;
			}
		}
		return lines.reverse().join('\n').trim() || undefined;
	}

	private getCursorAnchor(): { x: number; y: number; width: number; height: number } {
		const pos = this.editor.getPosition() ?? { lineNumber: 1, column: 1 };
		const visible = this.editor.getScrolledVisiblePosition(pos);
		const node = this.editor.getDomNode();
		if (!visible || !node) {
			return { x: 0, y: 0, width: 1, height: 1 };
		}
		const page = getDomNodePagePosition(node);
		return {
			x: page.left + visible.left,
			y: page.top + visible.top,
			width: 1,
			height: visible.height
		};
	}

	/**
	 * `attaching`: the user dropped, pasted or picked the file to attach it, rather than naming it
	 * from the @ panel. Then a file from outside the project is copied in as an attachment and an
	 * image type no model takes is called out (see {@link attachmentRoute}).
	 */
	private async insertResource(resource: URI, replaceRange: IRange, fileKind?: FileKind, attaching = false): Promise<void> {
		const name = basename(resource.path) || resource.path;
		const route = fileKind === FileKind.FOLDER ? undefined : attachmentRoute(name, undefined);
		if (route === 'image') {
			await this.insertImageFromUri(resource, replaceRange);
			return;
		}
		if (route === 'heic') {
			await this.insertHeicFromUri(resource, replaceRange);
			return;
		}
		if (route === 'video') {
			await this.insertVideoFromUri(resource, replaceRange);
			return;
		}
		let kind: AgentMentionKind = fileKind === FileKind.FOLDER ? 'folder' : 'file';
		if (fileKind === undefined) {
			try {
				const stat = await this.fileService.stat(resource);
				kind = stat.isDirectory ? 'folder' : 'file';
			} catch {
				kind = 'file';
			}
		}
		if (attaching && kind === 'file' && !this.isProjectResource(resource)) {
			await this.attachFileFromUri(resource, replaceRange, route === 'otherImage');
			return;
		}
		if (attaching && route === 'otherImage') {
			this.attachmentStore.notifyNotSentAsImage(name);
		}
		this.insertMention({
			id: resource.toString(),
			kind,
			label: truncateLabel(basename(resource.path) || resource.path),
			resource,
		}, replaceRange);
	}

	/** Inside the project (or a workspace folder): the agent reads it there, so it stays a mention. */
	private isProjectResource(resource: URI): boolean {
		const root = this.searchRoot();
		return (!!root && isEqualOrParent(resource, root)) || this.workspaceContextService.isInsideWorkspace(resource);
	}

	/** A file from outside the project: copied into the attachment store, or referenced in place past the limit. */
	private async attachFileFromUri(resource: URI, replaceRange: IRange, notAnImage: boolean): Promise<void> {
		const name = basename(resource.path) || resource.path;
		const asMention = () => this.insertMention({ id: resource.toString(), kind: 'file', label: truncateLabel(name), resource }, replaceRange);
		let size: number | undefined;
		try {
			size = (await this.fileService.stat(resource)).size;
		} catch {
			// Unreadable: a plain mention still names it.
		}
		if (size === undefined) {
			asMention();
			return;
		}
		if (size > MAX_FILE_ATTACHMENT_BYTES) {
			this.attachmentStore.notifyTooLarge(name, size, true);
			asMention();
			return;
		}
		if (notAnImage) {
			this.attachmentStore.notifyNotSentAsImage(name);
		}
		this.insertFileAttachment(name, undefined, size, replaceRange, resource);
	}

	/**
	 * A file without a path of its own (a pasted file, a browser drag) or with one: routed like
	 * {@link insertResource} with `attaching`, reading the bytes only when it must be copied.
	 * `range` undefined: wherever the cursor is once the bytes are read (a paste).
	 */
	private async attachBlob(file: File, range: IRange | undefined): Promise<void> {
		const at = () => range ?? this.cursorRange();
		const path = getPathForFile(file);
		if (path) {
			await this.insertResource(URI.file(path), at(), undefined, true);
			return;
		}
		const route = attachmentRoute(file.name, file.type);
		const name = file.name || (route === 'image' || route === 'heic' ? `image.${imageExtension(file.type || 'image/png')}` : 'file');
		if (route === 'video' && file.size <= MAX_VIDEO_BYTES) {
			this.insertVideo(new Uint8Array(await file.arrayBuffer()), file.type || videoMimeForExtension(name.split('.').pop() ?? '') || 'video/mp4', at(), file.name);
			return;
		}
		if (route === 'image') {
			this.insertImage(new Uint8Array(await file.arrayBuffer()), file.type || storageMime(name, undefined), at(), file.name);
			return;
		}
		if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
			this.attachmentStore.notifyTooLarge(name, file.size, false);
			return;
		}
		const bytes = new Uint8Array(await file.arrayBuffer());
		if (route === 'heic') {
			await this.insertHeic(bytes, name, at());
			return;
		}
		if (route === 'otherImage') {
			this.attachmentStore.notifyNotSentAsImage(name);
		}
		this.insertFileAttachment(name, file.type, file.size, at(), bytes);
	}

	private async insertHeicFromUri(resource: URI, replaceRange: IRange): Promise<void> {
		const name = basename(resource.path);
		try {
			const file = await this.fileService.readFile(resource);
			await this.insertHeic(file.value.buffer, name, replaceRange);
		} catch {
			this.insertMention({ id: resource.toString(), kind: 'file', label: truncateLabel(name), resource }, replaceRange);
		}
	}

	/** A HEIC/HEIF photo joins as a JPEG image; when it cannot be converted, as a file. */
	private async insertHeic(bytes: Uint8Array, name: string, replaceRange: IRange): Promise<void> {
		const jpeg = await this.attachmentStore.heicToJpeg(bytes);
		if (this.disposed) {
			return;
		}
		if (jpeg) {
			this.insertImage(jpeg.bytes, 'image/jpeg', replaceRange, heicJpegName(name));
			return;
		}
		this.attachmentStore.notifyHeicFailed(name);
		this.insertFileAttachment(name, 'image/heic', bytes.byteLength, replaceRange, bytes);
	}

	/** A file chip; the copy is saved in the background and a send waits for it (see {@link whenMediaReady}). */
	private insertFileAttachment(name: string, mime: string | undefined, size: number, replaceRange: IRange, source: Uint8Array | URI, extra?: Pick<IAgentFilePayload, 'pasted' | 'lines' | 'language' | 'languageLabel'>): void {
		const id = `file-${generateUuid()}`;
		const label = this.uniqueMediaName(name || 'file');
		// A folded paste arrives with the type of its guessed language already.
		const file: IAgentFilePayload = { id, name: label, mime: extra?.pasted && mime ? mime : storageMime(name, mime), size, ...extra };
		this.insertMention({ id, kind: 'file', label, file }, replaceRange);
		this.prepareFile(file, source);
	}

	private prepareFile(file: IAgentFilePayload, source: Uint8Array | URI): void {
		const work = (async () => {
			const bytes = URI.isUri(source) ? (await this.fileService.readFile(source)).value.buffer : source;
			file.path = await this.attachmentStore.save(bytes, file.mime);
		})().catch(() => undefined);
		this.filePreparations.set(file, work);
		void work.finally(() => {
			this.filePreparations.delete(file);
			if (this.disposed) {
				return;
			}
			const holders = this.mentionCatalog.filter(mention => mention.file === file);
			if (!file.path) {
				this.attachmentStore.notifySaveFailed(file.name);
				holders.forEach(mention => this.removeMention(mention));
				return;
			}
			for (const mention of holders) {
				// The saved copy: what the chip opens and the transcript shows.
				mention.resource = URI.file(file.path);
				this.refreshMentionDecoration(mention);
			}
		});
	}

	/** Pasted text past the fold limit: a `Pasted text` chip in place of the text. */
	private foldPastedText(text: string): void {
		const selection = this.editor.getSelection();
		if (selection && !selection.isEmpty()) {
			this.editor.executeEdits('volt-agent-paste-fold', [{ range: selection, text: '' }]);
		}
		const range = this.cursorRangeAfterSpacer();
		if (!range) {
			return;
		}
		const bytes = new TextEncoder().encode(text);
		const language = guessPastedLanguage(text);
		// Saved as `….json` / `….log`: the chip's icon, the preview and the agent's tools all see the type.
		this.insertFileAttachment(PASTED_TEXT_NAME, storageMime(pastedFileName(language), 'text/plain'), bytes.byteLength, range, bytes, { pasted: true, lines: countLines(text), language: language.id, languageLabel: language.label });
	}

	/** A folded paste's text: from memory while it is being saved, else from its saved copy. */
	private async pastedText(file: IAgentFilePayload): Promise<string | undefined> {
		await this.filePreparations.get(file);
		if (!file.path) {
			return undefined;
		}
		try {
			return (await this.fileService.readFile(URI.file(file.path))).value.toString();
		} catch {
			return undefined;
		}
	}

	/** The folded paste's chip goes back to being text in the composer, where it was. */
	async unfoldPastedText(mention: IAgentMention): Promise<boolean> {
		const file = mention.file;
		const model = this.editor.getModel();
		if (!file?.pasted || !model || !mention.decorationId) {
			return false;
		}
		const text = await this.pastedText(file);
		const range = text !== undefined && mention.decorationId ? model.getDecorationRange(mention.decorationId) : undefined;
		if (text === undefined || !range || this.disposed) {
			return false;
		}
		this.pastePreview.hide();
		this.insertingMention = true;
		try {
			const end = text.length ? model.getPositionAt(model.getOffsetAt(range.getStartPosition()) + text.length) : range.getStartPosition();
			this.editor.executeEdits('volt-agent-paste-unfold', [{ range, text }], [new Selection(end.lineNumber, end.column, end.lineNumber, end.column)]);
			model.deltaDecorations([mention.decorationId], []);
			mention.decorationId = undefined;
			for (const list of [this.mentions, this.mentionCatalog]) {
				const index = list.indexOf(mention);
				if (index >= 0) {
					list.splice(index, 1);
				}
			}
		} finally {
			this.insertingMention = false;
		}
		this.onDidRemoveMention?.(mention);
		this.editor.focus();
		return true;
	}

	/** Click on a folded paste: the text in a preview, with Paste as text, Open in editor and Remove. */
	private showPastedTextPreview(mention: IAgentMention, anchor: { x: number; y: number }): void {
		const file = mention.file;
		if (!file) {
			return;
		}
		void this.pastedText(file).then(text => {
			if (text === undefined || this.disposed || !this.mentions.includes(mention)) {
				return;
			}
			this.pastePreview.show({
				title: PASTED_TEXT_NAME,
				facts: [file.languageLabel && file.language !== 'plaintext' ? file.languageLabel : undefined, formatAttachmentSize(file.size), file.lines !== undefined ? formatLineCount(file.lines) : undefined].filter((part): part is string => !!part),
				text,
				language: file.language ?? 'plaintext',
				anchor,
				onUnfold: () => void this.unfoldPastedText(mention),
				onOpen: () => this.openFileAttachment(file),
				onRemove: () => this.removeMention(mention),
				onHide: () => this.editor.focus(),
			});
		});
	}

	/** Text opens in an editor; PDFs, archives and the rest in their own app. */
	private openFileAttachment(file: IAgentFilePayload): void {
		if (!file.path) {
			return;
		}
		const resource = URI.file(file.path);
		// A paste is text whatever its language's extension maps to (.ts reads as video/mp2t).
		if (!file.pasted && !isTextAttachment(file.name, file.mime)) {
			void this.openerService.open(resource, { openExternal: true });
		} else if (this.host.openResource) {
			this.host.openResource(resource);
		} else {
			void this.editorService.openEditor({ resource, options: { pinned: true } });
		}
	}

	private async insertImageFromUri(resource: URI, replaceRange: IRange): Promise<void> {
		try {
			const file = await this.fileService.readFile(resource);
			this.insertImage(file.value.buffer, this.mimeFor(resource), replaceRange, basename(resource.path), resource);
		} catch {
			this.insertMention({
				id: resource.toString(),
				kind: 'file',
				label: truncateLabel(basename(resource.path)),
				resource,
			}, replaceRange);
		}
	}

	/** A video from disk keeps its path; one past {@link MAX_VIDEO_BYTES} becomes a plain file mention. */
	private async insertVideoFromUri(resource: URI, replaceRange: IRange): Promise<void> {
		const name = basename(resource.path);
		const asFile = () => this.insertMention({ id: resource.toString(), kind: 'file', label: truncateLabel(name), resource }, replaceRange);
		try {
			const stat = await this.fileService.stat(resource);
			if (stat.size !== undefined && stat.size > MAX_VIDEO_BYTES) {
				this.notifyVideoTooLarge(name, stat.size);
				asFile();
				return;
			}
			const file = await this.fileService.readFile(resource);
			this.insertVideo(file.value.buffer, videoMimeForExtension(name.split('.').pop() ?? '') ?? 'video/mp4', replaceRange, name, resource);
		} catch {
			asFile();
		}
	}

	private insertVideo(bytes: Uint8Array, mime: string, replaceRange: IRange, fileName: string | undefined, resource?: URI): void {
		const id = `video-${generateUuid()}`;
		const type = normalizeVideoMime(mime);
		const name = this.uniqueMediaName(fileName || `video.${videoExtensionForMime(type)}`);
		const video: IAgentVideoPayload = {
			id,
			mime: type,
			name,
			size: bytes.byteLength,
			bytes,
			path: resource?.scheme === 'file' ? resource.fsPath : undefined,
		};
		const mention: IAgentMention = { id, kind: 'video', label: name, resource, video };
		this.insertMention(mention, replaceRange);
		this.prepareVideo(video);
	}

	private insertImage(bytes: Uint8Array, mime: string, replaceRange: IRange, fileName: string | undefined, resource?: URI): void {
		const id = `image-${generateUuid()}`;
		const name = this.uniqueMediaName(fileName || `image.${imageExtension(mime)}`);
		const image: IAgentImagePayload = { id, mime, bytes, name };
		this.insertMention({
			id,
			kind: 'image',
			label: name,
			resource,
			image,
		}, replaceRange);
		this.persistImage(image);
	}

	/** Pasted screenshots are all `image.png`; number repeats so the text can tell them apart. */
	private uniqueMediaName(fileName: string, alsoTaken: readonly string[] = []): string {
		const name = truncateLabel(fileName, 40);
		const taken = new Set(this.mentions.filter(mention => mention.kind === 'image' || mention.kind === 'video' || mention.file).map(mention => mention.label));
		alsoTaken.forEach(label => taken.add(label));
		if (!taken.has(name)) {
			return name;
		}
		const dot = name.lastIndexOf('.');
		const stem = dot > 0 ? name.slice(0, dot) : name;
		const ext = dot > 0 ? name.slice(dot) : '';
		for (let n = 2; ; n++) {
			const candidate = `${stem} (${n})${ext}`;
			if (!taken.has(candidate)) {
				return candidate;
			}
		}
	}

	private mimeFor(resource: URI): string {
		const ext = basename(resource.path).split('.').pop()?.toLowerCase();
		if (ext === 'jpg' || ext === 'jpeg') {
			return 'image/jpeg';
		}
		if (ext === 'svg') {
			return 'image/svg+xml';
		}
		return ext ? `image/${ext}` : 'image/png';
	}

	private insertMention(mention: IAgentMention, replaceRange: IRange): void {
		const model = this.editor.getModel();
		if (!model) {
			return;
		}
		const text = `${chipText(mention.label)} `;
		const alreadyInserting = this.insertingMention;
		this.insertingMention = true;
		try {
			const start = { lineNumber: replaceRange.startLineNumber, column: replaceRange.startColumn };
			const endColumn = start.column + chipText(mention.label).length;
			const cursor = new Selection(start.lineNumber, endColumn + 1, start.lineNumber, endColumn + 1);
			this.editor.executeEdits('volt-agent-mention', [{
				range: Range.lift(replaceRange),
				text,
			}], [cursor]);
			this.addDecoration(mention, {
				startLineNumber: start.lineNumber,
				startColumn: start.column,
				endLineNumber: start.lineNumber,
				endColumn
			});
			this.mentions.push(mention);
			this.mentionCatalog.push(mention);
			this.editor.setSelections([cursor]);
			this.editor.focus();
		} finally {
			if (!alreadyInserting) {
				this.insertingMention = false;
			}
		}
		if (mention.kind === 'image' || mention.kind === 'video') {
			this.notifyImages();
		}
	}

	private addDecoration(mention: IAgentMention, range: IRange): void {
		const model = this.editor.getModel();
		if (!model) {
			return;
		}
		const oldIds = mention.decorationId ? [mention.decorationId] : [];
		const [pillId] = model.deltaDecorations(oldIds, this.decorationsFor(mention, range));
		mention.decorationId = pillId;
	}

	private decorationsFor(mention: IAgentMention, range: IRange): IModelDeltaDecoration[] {
		const hovered = this.hoveredMentionId === mention.id;
		const hoverClass = hovered ? ' hovered' : '';
		const accentClass = mention.kind === 'browser' ? ` c${mention.accent ?? 0}` : '';
		const detail = this.mediaDetail(mention);
		if (mention.kind === 'skill') {
			// Orange text, no icon; the card beside it is drawn by AgentSkillHoverCard.
			return [{
				range,
				options: {
					description: 'volt-agent-mention',
					inlineClassName: `volt-agent-mention-pill skill${mention.resource ? '' : ' builtin'}${hoverClass}`,
					inlineClassNameAffectsLetterSpacing: true,
					stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
				}
			}];
		}
		return [
			{
				range,
				options: {
					description: 'volt-agent-mention',
					inlineClassName: `volt-agent-mention-pill ${mention.kind}${accentClass}${hoverClass}${detail ? ' has-detail' : ''}`,
					inlineClassNameAffectsLetterSpacing: true,
					before: {
						content: '\u00a0',
						inlineClassName: `volt-agent-mention-icon ${mention.kind}${accentClass}${hoverClass} ${this.iconClassesFor(mention).join(' ')}`,
						inlineClassNameAffectsLetterSpacing: true,
						attachedData: { mentionId: mention.id },
					},
					after: detail ? {
						content: `\u00a0${detail}`,
						inlineClassName: `volt-agent-mention-size${hoverClass}`,
						inlineClassNameAffectsLetterSpacing: true,
						attachedData: { mentionId: mention.id },
					} : mention.citation ? {
						// The quote's pencil: add or change the comment.
						content: '\u00a0',
						inlineClassName: `volt-agent-mention-edit codicon codicon-edit${hoverClass}`,
						inlineClassNameAffectsLetterSpacing: true,
						attachedData: { mentionId: mention.id },
					} : undefined,
					stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
					hoverMessage: mention.resource && mention.range ? undefined : this.hoverFor(mention),
				}
			}
		];
	}

	private iconClassesFor(mention: IAgentMention): string[] {
		// The chip shows the picture itself, or a still of the video.
		if (mention.kind === 'image' && mention.image) {
			return ['volt-agent-mention-thumb', imageThumbClass(mention.image.bytes, mention.image.mime)];
		}
		if (mention.kind === 'video' && mention.video?.poster) {
			return ['volt-agent-mention-thumb', imageThumbClass(mention.video.poster, 'image/jpeg')];
		}
		return mentionIconClasses(mention, this.modelService, this.languageService);
	}

	/** `141 KB` after an image chip, `0:09 · 3.2 MB` after a video chip. */
	private mediaDetail(mention: IAgentMention): string | undefined {
		if (mention.kind === 'image' && mention.image) {
			return formatImageSize(mention.image.bytes.byteLength);
		}
		if (mention.kind === 'video' && mention.video) {
			return videoDetail(mention.video);
		}
		if (mention.file) {
			return fileChipDetail(mention.file);
		}
		return undefined;
	}

	private mentionFromMouse(e: IEditorMouseEvent): IAgentMention | undefined {
		const attached = e.target.type === MouseTargetType.CONTENT_TEXT
			? (e.target.detail.injectedText?.options.attachedData as { mentionId?: string } | undefined)?.mentionId
			: undefined;
		if (attached) {
			const fromData = this.mentions.find(mention => mention.id === attached);
			if (fromData) {
				return fromData;
			}
		}
		if (e.target.element && this.elementHasMentionIcon(e.target.element)) {
			return this.mentions.find(mention => mention.id === this.hoveredMentionId)
				?? (e.target.position ? this.findMentionAt(e.target.position) : undefined);
		}
		if (e.target.position) {
			return this.findMentionAt(e.target.position);
		}
		return this.mentions.find(mention => mention.id === this.hoveredMentionId);
	}

	private isMentionIconTarget(e: IEditorMouseEvent): boolean {
		return !!e.target.element && this.elementHasMentionIcon(e.target.element);
	}

	private elementHasMentionIcon(element: HTMLElement): boolean {
		let current: HTMLElement | null = element;
		while (current) {
			if (current.classList.contains('volt-agent-mention-icon')) {
				return true;
			}
			current = current.parentElement;
		}
		return false;
	}

	private setHoveredMention(mention: IAgentMention | undefined): void {
		const next = mention?.id;
		if (this.hoveredMentionId === next) {
			return;
		}
		const previous = this.mentions.find(item => item.id === this.hoveredMentionId);
		this.hoveredMentionId = next;
		if (previous) {
			this.refreshMentionDecoration(previous);
		}
		if (mention) {
			this.refreshMentionDecoration(mention);
		}
		this.onDidHoverMention?.(mention);
	}

	private refreshMentionDecoration(mention: IAgentMention): void {
		const model = this.editor.getModel();
		if (!model || !mention.decorationId) {
			return;
		}
		const range = model.getDecorationRange(mention.decorationId);
		if (!range) {
			return;
		}
		this.addDecoration(mention, range);
	}

	private removeMention(mention: IAgentMention): void {
		const model = this.editor.getModel();
		if (!model || !mention.decorationId) {
			return;
		}
		const range = model.getDecorationRange(mention.decorationId);
		if (!range) {
			return;
		}
		let deleteRange: IRange = range;
		if (model.getValueInRange({
			startLineNumber: range.endLineNumber,
			startColumn: range.endColumn,
			endLineNumber: range.endLineNumber,
			endColumn: range.endColumn + 1
		}) === ' ') {
			deleteRange = new Range(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn + 1);
		}
		this.editor.executeEdits('volt-agent-mention-delete', [{ range: deleteRange, text: '' }]);
		model.deltaDecorations([mention.decorationId], []);
		mention.decorationId = undefined;
		const index = this.mentions.indexOf(mention);
		if (index >= 0) {
			this.mentions.splice(index, 1);
		}
		const catalogIndex = this.mentionCatalog.indexOf(mention);
		if (catalogIndex >= 0) {
			this.mentionCatalog.splice(catalogIndex, 1);
		}
		if (this.hoveredMentionId === mention.id) {
			this.hoveredMentionId = undefined;
			this.onDidHoverMention?.(undefined);
		}
		this.endModeIf(mention);
		this.onDidRemoveMention?.(mention);
		if (mention.kind === 'image' || mention.kind === 'video') {
			this.notifyImages();
		}
	}

	private tagValueFor(mention: IAgentMention): string {
		if (mention.file) {
			// The saved path follows the prompt (see attachmentPathLines), numbered the same way.
			const number = this.fileMentions().indexOf(mention) + 1;
			return number > 0 ? `[File #${number}: ${mention.label}]` : `[File: ${mention.label}]`;
		}
		if (mention.kind === 'image' && mention.image) {
			// The pixels and the saved path follow the prompt, numbered the same way.
			const number = this.imageMentions().indexOf(mention) + 1;
			return number > 0 ? `[Image #${number}: ${mention.label}]` : `[Image: ${mention.label}]`;
		}
		if (mention.kind === 'video' && mention.video) {
			const number = this.videoMentions().indexOf(mention) + 1;
			return number > 0 ? `[Video #${number}: ${mention.label}]` : `[Video: ${mention.label}]`;
		}
		if (mention.kind === 'skill') {
			return slashTagFor(mention.slash ?? { name: mention.label.replace(/^\//, ''), type: 'skill' });
		}
		if (mention.terminalQuote) {
			return mention.value ?? serializeTerminalSelection(mention.terminalQuote);
		}
		if (mention.kind === 'pullRequest') {
			// `#45302 "title" (url)`: the agent can read it with gh or open the link.
			const number = Number(mention.label.replace(/^#/, ''));
			return pullRequestMentionText(mention.pullRequest ?? { number, url: mention.value ?? '', title: '' });
		}
		// Named references; a chat's or terminal's content follows the prompt (see contextBlocks).
		if (mention.kind === 'chat' || mention.kind === 'terminal' || mention.kind === 'mcp' || mention.kind === 'scratch' || mention.kind === 'canvas' || mention.kind === 'device' || mention.kind === 'machine' || mention.kind === 'agent') {
			return `@${mention.kind}/${mention.label}`;
		}
		if (mention.kind === 'tool') {
			return mention.label;
		}
		if (mention.value) {
			return mention.value;
		}
		if (mention.resource) {
			const path = this.mentionPath(mention.resource);
			if (mention.range) {
				const { startLineNumber, endLineNumber } = mention.range;
				const lines = startLineNumber === endLineNumber ? `${startLineNumber}` : `${startLineNumber}-${endLineNumber}`;
				return `@${path}:${lines}`;
			}
			return `@${path}`;
		}
		return `@${mention.label}`;
	}

	/** `src/app/main.ts` for project files (what the agent resolves from its cwd), else the full path. */
	private mentionPath(resource: URI): string {
		const root = this.searchRoot();
		const relative = root && isEqualOrParent(resource, root) ? relativePath(root, resource) : undefined;
		return relative || this.labelService.getUriLabel(resource, { relative: true, noPrefix: true, separator: '/' });
	}

	private hoverFor(mention: IAgentMention): MarkdownString {
		if (mention.kind === 'image' && mention.image) {
			// allow-any-unicode-next-line
			return new MarkdownString(localize('voltAgent.imageChipHover', "{0} · {1} — click to open", mention.label, formatImageSize(mention.image.bytes.byteLength)));
		}
		if (mention.file?.pasted) {
			return new MarkdownString(localize('voltAgent.pastedChipHover', "{0} · {1} · {2}. Click to preview it or turn it back into text", mention.label, mention.file.languageLabel ?? localize('voltAgent.pastedTextKind', "Text"), formatAttachmentSize(mention.file.size)));
		}
		if (mention.file) {
			return new MarkdownString(localize('voltAgent.fileChipHover', "{0} · {1} · {2}. Click to open", mention.label, fileTypeLabel(mention.file.name, mention.file.mime), formatAttachmentSize(mention.file.size)));
		}
		if (mention.kind === 'video' && mention.video) {
			// allow-any-unicode-next-line
			return new MarkdownString(localize('voltAgent.videoChipHover', "{0} · {1} — click to trim, cut out parts or pick a frame", mention.label, videoDetail(mention.video)));
		}
		if (mention.citation) {
			return citationHover(mention.citation);
		}
		if (mention.terminalQuote) {
			return terminalQuoteHover(mention.terminalQuote);
		}
		if (mention.kind === 'media' && mention.value) {
			// What the agent reads in the chip's place; as text, its paths are not markdown.
			return new MarkdownString().appendText(mention.value);
		}
		if (mention.kind === 'pullRequest') {
			const hover = new MarkdownString();
			hover.appendText(mention.pullRequest?.title ? `${mention.label} ${mention.pullRequest.title}` : mention.label);
			hover.appendMarkdown('\n\n');
			hover.appendText(localize('voltAgent.pullRequestChipHover', "Click to open the pull request"));
			return hover;
		}
		return new MarkdownString(this.tagValueFor(mention));
	}

	private handleCopy(e: ClipboardEvent): void {
		const model = this.editor.getModel();
		const selection = this.editor.getSelection();
		if (!model || !selection || selection.isEmpty() || !e.clipboardData) {
			return;
		}
		const selected = model.getValueInRange(selection);
		const selectionStart = model.getOffsetAt(selection.getStartPosition());
		const chips = this.mentions
			.map(mention => {
				const range = mention.decorationId ? model.getDecorationRange(mention.decorationId) : undefined;
				return range && Range.areIntersecting(range, selection)
					? { mention, start: model.getOffsetAt(range.getStartPosition()) - selectionStart, end: model.getOffsetAt(range.getEndPosition()) - selectionStart }
					: undefined;
			})
			.filter((item): item is { mention: IAgentMention; start: number; end: number } => !!item)
			.sort((a, b) => a.start - b.start);
		if (!chips.length) {
			return;
		}
		// The plain text spells each chip out; the clip keeps whole chips as chips.
		let text = '';
		let clipText = '';
		const clipMentions: { offset: number; mention: IAgentDisplayMention }[] = [];
		let cursor = 0;
		for (const { mention, start, end } of chips) {
			const from = Math.max(0, start);
			const to = Math.min(selected.length, end);
			if (to <= from || from < cursor) {
				continue;
			}
			const between = selected.slice(cursor, from);
			const tag = this.tagValueFor(mention);
			text += between + tag;
			clipText += between;
			if (start >= 0 && end <= selected.length) {
				clipMentions.push({ offset: clipText.length, mention: toDisplayMention(mention) });
				clipText += selected.slice(from, to);
			} else {
				clipText += tag;
			}
			cursor = to;
		}
		text += selected.slice(cursor);
		clipText += selected.slice(cursor);
		e.preventDefault();
		e.stopPropagation();
		e.clipboardData.setData('text/plain', text);
		if (clipMentions.length) {
			setComposerClipData(e.clipboardData, clipText, clipMentions);
		}
	}

	/** Text copied out of a composer, its chips added back over their labels. */
	private pasteComposerClip(clip: IComposerClip): void {
		const model = this.editor.getModel();
		const selection = this.editor.getSelection();
		if (!model || !selection) {
			return;
		}
		// Images, videos and files are renamed like new ones when this composer already has the name.
		let text = '';
		let cursor = 0;
		const placed: { offset: number; mention: IAgentDisplayMention }[] = [];
		for (const { offset, mention } of [...clip.mentions].sort((a, b) => a.offset - b.offset)) {
			if (!mention?.label || offset < cursor || clip.text.slice(offset, offset + mention.label.length) !== mention.label) {
				continue;
			}
			text += clip.text.slice(cursor, offset);
			const media = mention.kind === 'image' || mention.kind === 'video' || !!mention.file;
			const label = media ? this.uniqueMediaName(mention.label, placed.map(item => item.mention.label)) : mention.label;
			const image = mention.image && { ...mention.image, id: `image-${generateUuid()}`, name: label };
			placed.push({ offset: text.length, mention: { ...mention, label, image } });
			text += label;
			cursor = offset + mention.label.length;
		}
		text += clip.text.slice(cursor);
		const start = model.getOffsetAt(selection.getStartPosition());
		const alreadyInserting = this.insertingMention;
		this.insertingMention = true;
		try {
			this.editor.executeEdits('volt-agent-paste', [{ range: selection, text }]);
			for (const { offset, mention } of placed) {
				this.attachMentionAt(mention, start + offset);
			}
		} finally {
			if (!alreadyInserting) {
				this.insertingMention = false;
			}
		}
		const end = model.getPositionAt(start + text.length);
		this.editor.setPosition(end);
		this.editor.revealPosition(end);
		this.notifyImages();
	}

	private syncMentionRanges(): void {
		if (this.insertingMention) {
			return;
		}
		const model = this.editor.getModel();
		if (!model) {
			return;
		}
		const dropped: IAgentMention[] = [];
		for (let i = this.mentions.length - 1; i >= 0; i--) {
			const mention = this.mentions[i];
			if (!mention.decorationId) {
				this.mentions.splice(i, 1);
				dropped.push(mention);
				continue;
			}
			const range = model.getDecorationRange(mention.decorationId);
			if (!range || model.getValueInRange(range) !== chipText(mention.label)) {
				model.deltaDecorations([mention.decorationId], []);
				mention.decorationId = undefined;
				this.mentions.splice(i, 1);
				dropped.push(mention);
			}
		}
		this.reattachMentions();
		for (const mention of dropped) {
			if (!this.mentions.includes(mention)) {
				this.endModeIf(mention);
				this.onDidRemoveMention?.(mention);
			}
		}
		this.notifyImages();
	}

	private reattachMentions(): void {
		const model = this.editor.getModel();
		if (!model) {
			return;
		}
		const used: IRange[] = [];
		for (const mention of this.mentions) {
			if (!mention.decorationId) {
				continue;
			}
			const range = model.getDecorationRange(mention.decorationId);
			if (range) {
				used.push(range);
			}
		}
		for (const mention of this.mentionCatalog) {
			if (this.mentions.includes(mention) && mention.decorationId) {
				continue;
			}
			const range = this.findUnusedLabelRange(chipText(mention.label), used);
			if (!range || used.some(existing => Range.areIntersecting(existing, range))) {
				continue;
			}
			this.addDecoration(mention, range);
			if (!this.mentions.includes(mention)) {
				this.mentions.push(mention);
			}
			used.push(range);
		}
	}

	private findUnusedLabelRange(label: string, used: IRange[]): IRange | undefined {
		const model = this.editor.getModel();
		if (!model || !label) {
			return undefined;
		}
		const lineCount = model.getLineCount();
		for (let lineNumber = 1; lineNumber <= lineCount; lineNumber++) {
			const line = model.getLineContent(lineNumber);
			let from = 0;
			while (from <= line.length - label.length) {
				const index = line.indexOf(label, from);
				if (index < 0) {
					break;
				}
				const range = new Range(lineNumber, index + 1, lineNumber, index + 1 + label.length);
				if (!used.some(existing => Range.areIntersecting(existing, range))) {
					return range;
				}
				from = index + label.length;
			}
		}
		return undefined;
	}

	private tryDeleteMention(e: { preventDefault(): void }, forward: boolean): void {
		const model = this.editor.getModel();
		const pos = this.editor.getPosition();
		const selection = this.editor.getSelection();
		if (!model || !pos) {
			return;
		}
		if (selection && !selection.isEmpty()) {
			const overlapping = this.mentions.find(mention => {
				if (!mention.decorationId) {
					return false;
				}
				const range = model.getDecorationRange(mention.decorationId);
				return !!range && Range.areIntersecting(range, selection);
			});
			if (overlapping) {
				e.preventDefault();
				this.removeMention(overlapping);
			}
			return;
		}
		for (const mention of this.mentions) {
			if (!mention.decorationId) {
				continue;
			}
			const range = model.getDecorationRange(mention.decorationId);
			if (!range || range.startLineNumber !== pos.lineNumber) {
				continue;
			}
			const hasTrailingSpace = model.getValueInRange({
				startLineNumber: range.endLineNumber,
				startColumn: range.endColumn,
				endLineNumber: range.endLineNumber,
				endColumn: range.endColumn + 1
			}) === ' ';
			const inside = pos.column > range.startColumn && pos.column < range.endColumn;
			const atStart = pos.column === range.startColumn;
			const atEnd = pos.column === range.endColumn;
			const afterSpace = hasTrailingSpace && pos.column === range.endColumn + 1;
			const shouldDelete = forward
				? atStart || inside
				: inside || atEnd || afterSpace;
			if (shouldDelete) {
				e.preventDefault();
				this.removeMention(mention);
				return;
			}
		}
	}

	private async handleDrop(e: DragEvent, position: IPosition | undefined): Promise<void> {
		const now = Date.now();
		if (now - this.lastDropAt < 80) {
			return;
		}
		this.lastDropAt = now;
		// A part of Volt dragged from the Playground devtools: a chip that sends its context block.
		const part = decodeVoltContextDrag(e.dataTransfer?.getData(VOLT_CONTEXT_MIME));
		if (part) {
			this.addBrowserMention(part.label, part.value);
			return;
		}
		const insertAt = position ?? this.editor.getPosition() ?? { lineNumber: 1, column: 1 };
		const range: IRange = { startLineNumber: insertAt.lineNumber, startColumn: insertAt.column, endLineNumber: insertAt.lineNumber, endColumn: insertAt.column };
		const editors = extractEditorsDropData(e);
		if (editors.length) {
			for (const editor of editors) {
				if (editor.resource) {
					await this.insertResource(editor.resource, range, undefined, true);
				}
			}
			return;
		}
		const files = e.dataTransfer?.files;
		if (!files?.length) {
			return;
		}
		for (const file of Array.from(files)) {
			await this.attachBlob(file, range);
		}
	}

	/**
	 * Files on the clipboard (a screenshot, a file copied in Finder) are attached; text past
	 * the fold limit becomes a `Pasted text` attachment (⌘⇧V pastes it as text instead).
	 */
	private handlePaste(e: ClipboardEvent): void {
		const data = e.clipboardData;
		if (!data) {
			return;
		}
		const files = Array.from(data.items ?? [])
			.filter(item => item.kind === 'file')
			.map(item => item.getAsFile())
			.filter((file): file is File => !!file);
		if (files.length) {
			e.preventDefault();
			e.stopPropagation();
			void (async () => {
				for (const file of files) {
					await this.attachBlob(file, undefined);
				}
			})();
			return;
		}
		// Copied out of a composer: the chips come back (Cmd+Shift+V pastes the plain text).
		const clip = decodeComposerClip(data.getData(COMPOSER_CLIP_MIME));
		if (clip?.mentions.length) {
			e.preventDefault();
			e.stopPropagation();
			this.pasteComposerClip(clip);
			return;
		}
		const text = data.getData('text/plain');
		const model = this.editor.getModel();
		if (!text || !model) {
			return;
		}
		// Copied out of a terminal: a chip that tells the agent which terminal (Cmd+Shift+V pastes it as text).
		const quote = this.terminalCopy.sourceOf(text);
		if (quote) {
			e.preventDefault();
			e.stopPropagation();
			this.addTerminalQuoteMention(quote);
			return;
		}
		const replaced = (this.editor.getSelections() ?? []).reduce((sum, selection) => sum + model.getValueLengthInRange(selection), 0);
		if (!shouldFoldPaste(text, model.getValueLength(), replaced, largePasteBytes(this.configurationService.getValue(AGENT_LARGE_PASTE_SETTING)))) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		this.foldPastedText(text);
	}
}
