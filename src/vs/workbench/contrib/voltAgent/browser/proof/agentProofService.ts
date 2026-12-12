/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isLinux, isMacintosh } from '../../../../../base/common/platform.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import {
	ATTACH_PROOF_TOOL_NAME, FINISHED_RECORDING_COMMAND_ID, IProofArgs, IProofConsole, IProofDocument, IProofRecording, IProofVideo, isProofPathAllowed, MAX_STORED_VIDEO_BYTES,
	parseConsoleText, parseProofArgs, PROOF_TOOLS, proofResultText, proofVideoMime, resolveProofPath, summarizeConsole, UNREAD_CONSOLE,
} from '../../../../services/voltRuntime/common/audit/proofClip.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { AUTOMATE_BROWSER_COMMAND_ID, BROWSER_PAGE_URL_COMMAND_ID, IVoltBrowserAutomationOptions, IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { sandboxBrowserUrlRefusal } from '../../../../services/voltRuntime/common/hostToolSandbox.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';

export const IAgentProofService = createDecorator<IAgentProofService>('voltAgentProofService');

/**
 * Serves attach_proof: captures the chat's in-app browser page and its console, stores a recorded
 * clip with the chat's attachments, and answers with a `proof` visual the reply draws as a card
 * (agentProofCard.ts). Everything the card needs is in the stored document, so it draws the same
 * after a reload.
 */
export interface IAgentProofService {
	readonly _serviceBrand: undefined;
	/** Builds and stores the proof for `call`'s chat. */
	attach(args: Readonly<Record<string, unknown>>, call: IVoltHostToolCall): Promise<IVoltHostToolResult>;
}

interface IPageProof {
	readonly url?: string;
	readonly image?: string;
	readonly console: IProofConsole;
	/** Parts asked for that were left out, and why. */
	readonly left: readonly string[];
}

export class AgentProofService extends Disposable implements IAgentProofService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(hostTools.registerToolProvider({
			tools: PROOF_TOOLS,
			invoke: (name, args, call) => this.invoke(name, args, call),
		}));
	}

	private async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		if (name !== ATTACH_PROOF_TOOL_NAME) {
			return { error: `Unknown tool ${name}` };
		}
		if (!call?.sessionId || !this.runtime.chatFor(call.sessionId)) {
			return { error: `${name} only works from a Volt chat.` };
		}
		try {
			return await this.attach(args, call);
		} catch (err) {
			this.logService.warn(`[volt proof] ${name} failed`, err);
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	async attach(args: Readonly<Record<string, unknown>>, call: IVoltHostToolCall): Promise<IVoltHostToolResult> {
		const parsed = parseProofArgs(args);
		if ('error' in parsed) {
			return { error: parsed.error };
		}
		const video = await this.video(parsed, call);
		if (video && 'error' in video) {
			return { error: video.error };
		}
		const page = await this.page(parsed, call);
		if (call.token?.isCancellationRequested) {
			return { error: 'Cancelled.' };
		}
		if (!video && !page.image && page.console.unread) {
			return { error: `Nothing was attached: ${page.left.join(' ') || 'there was no screenshot, clip or console to attach.'}` };
		}
		const doc: IProofDocument = {
			title: parsed.title,
			...(parsed.note ? { note: parsed.note } : {}),
			at: Date.now(),
			...(page.url ? { url: page.url } : {}),
			...(page.image ? { image: page.image } : {}),
			...(video ? { video } : {}),
			console: page.console,
		};
		const ref = await this.history.putAttachment(VSBuffer.fromString(JSON.stringify(doc)).buffer, 'application/json');
		return { text: proofResultText(doc, page.left), visual: { kind: 'proof', ref, title: doc.title } };
	}

	//#region The clip

	private recordingsFolder(): URI {
		return joinPath(this.pathService.userHome({ preferLocal: true }), isMacintosh ? 'Movies' : 'Videos', 'Volt Recordings');
	}

	private async video(args: IProofArgs, call: IVoltHostToolCall): Promise<IProofVideo | { readonly error: string } | undefined> {
		if (args.recordingId) {
			const recording = await this.commandService.executeCommand<IProofRecording | undefined>(FINISHED_RECORDING_COMMAND_ID, args.recordingId, call.sessionId).catch(() => undefined);
			if (!recording) {
				return { error: `No recording with id ${args.recordingId} in this window. Pass the file as "video_path" (window_record_stop returns it).` };
			}
			// The agent named an id, not a file: a sandboxed chat's read rule judges the file behind it.
			const refused = await call.readRefusal?.(recording.path);
			if (refused) {
				return { error: `The recording was not attached: ${refused}` };
			}
			return this.store(recording.path, recording.durationMs);
		}
		if (!args.videoPath) {
			return undefined;
		}
		const cwd = call.cwd ?? this.workspace.getWorkspace().folders[0]?.uri.fsPath;
		const path = resolveProofPath(args.videoPath, cwd);
		const roots = [this.recordingsFolder().fsPath, cwd, ...this.workspace.getWorkspace().folders.map(folder => folder.uri.fsPath)];
		if (!path || !isProofPathAllowed(path, roots, !isLinux)) {
			return { error: `"video_path" is a file inside the Volt Recordings folder (${this.recordingsFolder().fsPath}) or this chat's workspace; got ${args.videoPath}.` };
		}
		return this.store(path, undefined);
	}

	/** The clip at `path` stored with the chat's attachments, or only its path when it is too large to keep a copy. */
	private async store(path: string, durationMs: number | undefined): Promise<IProofVideo | { readonly error: string }> {
		const resource = URI.file(path);
		const mime = proofVideoMime(path);
		if (!mime) {
			return { error: `${path} is not a .webm or .mp4 file.` };
		}
		let bytes: number;
		try {
			const stat = await this.fileService.stat(resource);
			if (!stat.isFile) {
				return { error: `${path} is not a file.` };
			}
			bytes = stat.size;
		} catch {
			return { error: `${path} does not exist.` };
		}
		if (!bytes) {
			return { error: `${path} is empty.` };
		}
		const facts = { path, bytes, ...(durationMs ? { durationMs } : {}) };
		if (bytes > MAX_STORED_VIDEO_BYTES) {
			return facts;
		}
		const content = await this.fileService.readFile(resource);
		const ref = await this.history.putAttachment(content.value.buffer, mime);
		return { ref, ...facts };
	}

	//#endregion

	//#region The page

	private async page(args: IProofArgs, call: IVoltHostToolCall): Promise<IPageProof> {
		if (!args.screenshot && !args.console) {
			return { console: UNREAD_CONSOLE, left: [] };
		}
		const sessionId = call.sessionId!;
		const wanted = [args.screenshot ? 'screenshot' : '', args.console ? 'console' : ''].filter(Boolean).join(' or ');
		const url = await this.commandService.executeCommand<string | undefined>(BROWSER_PAGE_URL_COMMAND_ID, sessionId).catch(() => undefined);
		if (!url || url === 'about:blank') {
			return { console: UNREAD_CONSOLE, left: [`no page is open in this chat's in-app browser, so there is no ${wanted} (browser_navigate opens one).`] };
		}
		// The rule the browser tools follow: what a page a sandboxed chat may not open shows stays with Volt.
		const refused = sandboxBrowserUrlRefusal(call.sandbox, url);
		if (refused) {
			return { console: UNREAD_CONSOLE, left: [`the page this chat's browser shows is not one its sandbox allows (${refused}), so there is no ${wanted}.`] };
		}
		const options: IVoltBrowserAutomationOptions = { token: call.token ?? CancellationToken.None, cwd: call.cwd };
		const left: string[] = [];
		let image: string | undefined;
		if (args.screenshot) {
			const shot = await this.browser(sessionId, 'browser_screenshot', { ax: 'off' }, options);
			image = shot.image ? await this.storeImage(shot.image) : undefined;
			if (!image) {
				left.push(`the screenshot: ${shot.error ?? 'the page could not be captured.'}`);
			}
		}
		let summary = UNREAD_CONSOLE;
		if (args.console) {
			const read = await this.browser(sessionId, 'browser_console_messages', { errorsOnly: true }, options);
			if (read.text !== undefined) {
				summary = summarizeConsole(parseConsoleText(read.text));
			} else {
				left.push(`the console: ${read.error ?? 'it could not be read.'}`);
			}
		}
		return { url, ...(image ? { image } : {}), console: summary, left };
	}

	private async browser(sessionId: string, tool: 'browser_screenshot' | 'browser_console_messages', args: Record<string, unknown>, options: IVoltBrowserAutomationOptions): Promise<IVoltHostToolResult> {
		try {
			return await this.commandService.executeCommand<IVoltHostToolResult>(AUTOMATE_BROWSER_COMMAND_ID, sessionId, tool, args, options) ?? { error: 'The in-app browser is not available in this window.' };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	/** A `data:` image stored with the chat's attachments. */
	private async storeImage(dataUrl: string): Promise<string | undefined> {
		const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl);
		if (!match) {
			return undefined;
		}
		return this.history.putAttachment(decodeBase64(match[2]).buffer, match[1].toLowerCase());
	}

	//#endregion
}

registerSingleton(IAgentProofService, AgentProofService, InstantiationType.Delayed);

/** Serves attach_proof from the start, before any chat draws a card. */
class AgentProofContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentProof';
	constructor(@IAgentProofService _service: IAgentProofService) { }
}

registerWorkbenchContribution2(AgentProofContribution.ID, AgentProofContribution, WorkbenchPhase.AfterRestored);
