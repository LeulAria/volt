/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../../base/browser/dom.js';
import { disposableTimeout, RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable, DisposableMap, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isAbsolute } from '../../../../../base/common/path.js';
import { basename, dirname, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IVoltMotionNote, IVoltMotionPage, IVoltMotionResult, IVoltMotionService, IVoltMotionStep, VoltMotionJob } from '../../../../../platform/voltMotion/common/voltMotion.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IVoltHostFileChange, IVoltHostToolCall, IVoltHostToolProvider, IVoltHostToolResult } from '../../../../services/voltRuntime/common/hostTools.js';
import { MOTION_GUIDE_TOPICS, motionGuide, motionGuideUsesKit } from '../../../../services/voltRuntime/common/motion/motionGuides.js';
import { MOTION_CHECK_USES, describeSpeed, filmNoteBlock, motionOutput, MOTION_ASSETS_TOOL_NAME, MOTION_GUIDE_TOOL_NAME, MOTION_OPEN_TOOL_NAME, MOTION_RENDER_KINDS, MOTION_RENDER_TOOL_NAME, MOTION_TEMPLATES, MOTION_TOOLS } from '../../../../services/voltRuntime/common/motion/motionTools.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { localize } from '../../../../../nls.js';
import { soundQuiet } from '../../../voltSound/common/soundQuiet.js';
import { promptChat } from '../artifacts/agentArtifactComments.js';
import type { IAgentDisplayMention } from '../composer/agentMentions.js';
import { IVoltBrowserComments } from '../preview/browserCommentStore.js';
import { VoltBrowserEditorInput } from '../preview/browserEditorInput.js';
import { agentToolsSessionOnScreen, openInChatTools } from '../workspace/agentSurfaceHost.js';

/** The theme colors the film player draws with (extensions/volt-motion/kit/player.js). */
const PLAYER_COLORS = [
	'foreground', 'descriptionForeground', 'icon-foreground', 'editor-background', 'panel-background', 'panel-border', 'focusBorder', 'sash-hoverBorder',
	'list-hoverBackground', 'list-activeSelectionBackground', 'list-activeSelectionForeground', 'toolbar-hoverBackground', 'inputOption-activeBackground',
	'input-background', 'input-border', 'input-foreground', 'input-placeholderForeground', 'sideBarSectionHeader-background', 'sideBarSectionHeader-foreground',
	'editorHoverWidget-background', 'editorHoverWidget-border', 'widget-shadow', 'badge-background', 'badge-foreground', 'testing-iconPassed',
	'editorWarning-foreground', 'editorError-foreground', 'editorInfo-foreground', 'panelTitle-activeForeground', 'panelTitle-inactiveForeground', 'panelTitle-activeBorder',
	'scrollbarSlider-background', 'scrollbarSlider-hoverBackground', 'gitDecoration-modifiedResourceForeground', 'chat-requestBorder',
	'keybindingLabel-background', 'keybindingLabel-foreground', 'keybindingLabel-border', 'charts-blue', 'charts-yellow', 'charts-orange', 'charts-green', 'charts-purple',
];
/** The built-in extension that holds the kit; disabling it turns the tools off. */
const MOTION_EXTENSION_ID = 'volt.motion';
/** Some agents give up on a tool after 60 s: a longer render answers before that and is asked for again. */
const ANSWER_WITHIN_MS = 45_000;
const KEEP_RESULT_MS = 15 * 60_000;

interface IRender {
	readonly id: string;
	readonly out?: URI;
	readonly existed: boolean;
	readonly page: IVoltMotionPage;
	done: number;
	total: number;
	what?: 'frames' | 'samples' | 'waiting';
	settled?: boolean;
	readonly result: Promise<IVoltMotionResult>;
}

/**
 * The films opened in a player, by address: their file and the chat that opened them, which their
 * notes go to. Kept for the window's life: the provider is made again when tools re-register.
 */
const films = new Map<string, { readonly uri: URI; readonly chat: string | undefined }>();

/** Serves motion_guide, motion_open and motion_render. */
export class MotionToolProvider extends Disposable implements IVoltHostToolProvider {

	readonly tools = MOTION_TOOLS;
	private readonly renders = new Map<string, IRender>();
	private readonly forgetting = this._register(new DisposableMap<string>());
	/** The last check of each page and what the file was then: a video of it can say whether it passed. */
	/** Chats that have the kit's functions in their context already. */
	private readonly kitRead = new Set<string>();
	/** Volt's own music is away while a film plays. */
	private readonly quiet = this._register(new MutableDisposable());
	private readonly quietEnd = this._register(new RunOnceScheduler(() => this.quiet.clear(), 7_000));
	/** The new theme's variables are on the window a moment after the event. */
	private readonly themeSoon = this._register(new RunOnceScheduler(() => this.sendTheme(), 200));
	private readonly checks = new Map<string, { readonly mtime: number; readonly problems: readonly string[]; readonly facts: readonly string[] }>();

	constructor(
		@IVoltMotionService private readonly motion: IVoltMotionService,
		@IFileService private readonly fileService: IFileService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IPathService private readonly pathService: IPathService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@IVoltBrowserComments private readonly comments: IVoltBrowserComments,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IThemeService themeService: IThemeService,
		@ILayoutService private readonly layoutService: ILayoutService,
	) {
		super();
		this._register(themeService.onDidColorThemeChange(() => this.themeSoon.schedule()));
		this.themeSoon.schedule();
		this._register(this.motion.onDidPlay(playing => {
			if (playing) {
				this.quiet.value ??= soundQuiet.hold('away');
				// A tab that was closed says nothing more: its hold runs out.
				this.quietEnd.schedule();
			} else {
				this.quietEnd.cancel();
				this.quiet.clear();
			}
		}));
		this._register(this.motion.onDidNote(note => void this.note(note)));
		this._register(this.motion.onDidProgress(progress => {
			const render = this.renders.get(progress.id);
			if (render) {
				render.done = progress.done;
				render.total = progress.total;
				render.what = progress.what;
			}
		}));
	}

	async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		try {
			switch (name) {
				case MOTION_GUIDE_TOOL_NAME: {
					// The kit's functions are two thousand tokens: a chat reads them once, however many guides it opens.
					const topic = String(args.topic), chat = call?.sessionId;
					const text = motionGuide(topic, { kit: topic === 'kit' || !chat || !this.kitRead.has(chat) });
					if (text && chat && (topic === 'kit' || motionGuideUsesKit(topic))) {
						this.kitRead.add(chat);
					}
					return text ? { text } : { error: `topic is one of ${MOTION_GUIDE_TOPICS.join(', ')}.` };
				}
				case MOTION_ASSETS_TOOL_NAME: return await this.assets(args, call);
				case MOTION_OPEN_TOOL_NAME: return await this.open(args, call);
				case MOTION_RENDER_TOOL_NAME: return await this.render(args, call);
			}
			return { error: `Unknown tool ${name}` };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	/** The film player is a page of its own: it is given the colors and the font this window has. */
	private sendTheme(): void {
		const style = getWindow(this.layoutService.mainContainer).getComputedStyle(this.layoutService.mainContainer);
		const variables = Object.fromEntries(PLAYER_COLORS.map(name => [`--vscode-${name}`, style.getPropertyValue(`--vscode-${name}`).trim()]).filter(([, value]) => value));
		this.motion.setTheme({ ...variables, '--volt-font': style.fontFamily }).catch(err => this.logService.warn('[volt motion] the player did not get the theme', err));
	}

	private async kit(): Promise<URI> {
		await this.extensionService.whenInstalledExtensionsRegistered();
		const extension = await this.extensionService.getExtension(MOTION_EXTENSION_ID);
		const kit = extension && joinPath(extension.extensionLocation, 'dist');
		if (!kit) {
			throw new Error('The "Motion and 3D" feature is turned off in Volt.');
		}
		if (!await this.fileService.exists(joinPath(kit, 'kit', 'runtime.js'))) {
			throw new Error('The motion kit was not built: run `node esbuild.mjs` in extensions/volt-motion.');
		}
		return kit;
	}

	private async resolve(value: unknown, call: IVoltHostToolCall | undefined): Promise<URI> {
		const raw = typeof value === 'string' ? value.trim() : '';
		if (!raw) {
			throw new Error('Pass the .html file as path.');
		}
		if (raw.startsWith('~/')) {
			return joinPath(await this.pathService.userHome(), raw.slice(2));
		}
		if (isAbsolute(raw)) {
			return URI.file(raw);
		}
		const folder = call?.cwd ?? (call?.sessionId ? this.runtime.getOrCreateSession(this.runtime.chatFor(call.sessionId)).worktreePath : undefined) ?? this.workspace.getWorkspace().folders[0]?.uri.fsPath;
		if (!folder) {
			throw new Error('This chat has no project: pass an absolute path.');
		}
		return joinPath(URI.file(folder), raw);
	}

	private async page(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<{ readonly uri: URI; readonly page: IVoltMotionPage }> {
		const uri = await this.resolve(args.path, call);
		if (!/\.html?$/i.test(uri.path)) {
			throw new Error(`${uri.fsPath} is not an .html page.`);
		}
		const size = (value: unknown) => typeof value === 'number' && value > 0 ? value : undefined;
		return { uri, page: { file: uri.fsPath, kit: (await this.kit()).fsPath, width: size(args.width), height: size(args.height), duration: size(args.duration), fps: size(args.fps) } };
	}

	private async assets(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const list = (value: unknown): string[] => (Array.isArray(value) ? value as unknown[] : typeof value === 'string' && value ? value.startsWith('[') ? JSON.parse(value) as unknown[] : [value] : []).filter((item): item is string => typeof item === 'string');
		const kind = (['model', 'material', 'light'] as const).find(candidate => candidate === args.kind);
		switch (args.op) {
			case 'look': {
				const urls = list(args.urls ?? args.url);
				if (!urls.length) {
					return { error: 'look needs urls: pages with photos of the thing, from a web search.' };
				}
				const folder = joinPath(await this.resolve(typeof args.out === 'string' ? args.out : '.', call), '.motion', 'refs');
				const seen = await this.motion.look(urls, folder.fsPath);
				return {
					text: [seen.pictures.length ? `${seen.pictures.length} photos, numbered in the picture (read a file to see it large):\n${seen.pictures.map((picture, i) => `${i + 1}. ${picture.file} ${picture.width}x${picture.height}, ${picture.page}`).join('\n')}\nNote before you build: proportions, parts and how they meet, materials and their wear, where the light comes from, how bright parts fall off, what stands around it. They belong to their owners: study them, never publish them.` : 'No photos came from these pages.', ...seen.failed].join('\n'),
					...(seen.sheet ? { image: seen.sheet } : {}),
				};
			}
			case 'find': {
				if (!kind || typeof args.query !== 'string') {
					return { error: 'find needs kind (model, material, light) and query.' };
				}
				const { assets, sheet } = await this.motion.findAssets(kind, args.query);
				return assets.length ? { text: `${assets.map(asset => `${asset.id}${asset.size ? ` (${asset.size.join(' x ')} m)` : ''}: ${asset.tags.join(', ')}`).join('\n')}\nAll CC0. Take one with { "op": "get", "kind": "${kind}", "id": "..." }.`, ...(sheet ? { image: sheet } : {}) } : { text: `Nothing for "${args.query}". Try one plain word (wood, vase, studio), or build it.` };
			}
			case 'get': {
				if (!kind || typeof args.id !== 'string') {
					return { error: 'get needs kind and id, from find.' };
				}
				const folder = await this.resolve(typeof args.out === 'string' && args.out ? args.out : 'assets', call);
				const got = await this.motion.getAsset(kind, args.id, folder.fsPath, typeof args.detail === 'string' ? args.detail : undefined);
				const use = kind === 'model' ? `await model('assets/${args.id}/${args.id}.gltf', { size: 1 })` : kind === 'material' ? `await material('assets/${args.id}', { repeat: 2 })` : `view.useLight(await hdri('assets/${args.id}/${args.id}.hdr'), { strength: 1, turn: 0 })`;
				return { text: `Wrote ${got.path} (${got.files.length} files, ${(got.bytes / 1024 / 1024).toFixed(1)} MB, CC0). From volt/assets.js: ${use}, by its path from the page.` };
			}
			case 'capture': {
				const [url] = list(args.url ?? args.urls);
				if (!url) {
					return { error: 'capture needs url.' };
				}
				const number = (value: unknown) => typeof value === 'number' ? value : undefined;
				const name = /^https?:/.test(url) ? new URL(url).hostname.replace(/^www\./, '').replace(/[^\w.-]/g, '') : 'page';
				const out = await this.resolve(typeof args.out === 'string' && args.out ? args.out : `assets/${name}.png`, call);
				if (!/\.png$/i.test(out.path)) {
					return { error: 'out for capture ends in .png.' };
				}
				const existed = await this.fileService.exists(out);
				const shot = await this.motion.capturePage({ url, out: out.fsPath, width: number(args.width), height: number(args.height), scale: number(args.scale) ?? 3, fullPage: args.full === true, ...(typeof args.dark === 'boolean' ? { dark: args.dark } : {}), parts: list(args.parts) });
				return {
					text: `Wrote ${shot.path}: ${shot.width}x${shot.height} page pixels at ${shot.scale}x. Its parts, in page pixels (x y width height):\n${shot.parts.map(part => `${part.name}${part.text ? ` "${part.text}"` : ''} ${part.x} ${part.y} ${part.width} ${part.height}`).join('\n')}`,
					image: shot.picture, changes: [{ uri: out, kind: existed ? 'edit' : 'create', existed }],
				};
			}
		}
		return { error: 'op is look, find, get or capture.' };
	}

	/**
	 * A note pinned on a film in its player: sent to the chat that opened the film now, or kept with the
	 * comments its composer sends together. The agent reads which moment, where, the beat and the frame.
	 */
	private async note(note: IVoltMotionNote): Promise<void> {
		// A film opened before the window restarted is not in the list: the server names its file, and the
		// note goes to the chat whose side panel shows it.
		const known = films.get(note.address);
		const film = known ?? (note.file ? { uri: URI.file(note.file), chat: agentToolsSessionOnScreen() } : undefined);
		this.logService.info(`[volt motion] note on ${note.address}: ${film ? `${film.uri.fsPath} for chat ${film.chat ?? '(none on screen)'}${known ? '' : ' (not opened here)'}` : 'no film or file to go with it'}`);
		if (!film) {
			this.notificationService.info(localize('voltMotion.noteUnknown', "Volt could not tell which film this note is about. Ask an agent to open the film with motion_open, then add the note again."));
			return;
		}
		const name = basename(film.uri).replace(/\.html?$/i, '');
		const { label, payload } = filmNoteBlock(film.uri.fsPath, name, note);
		const frame = note.frame ? decodeBase64(note.frame).buffer : undefined;
		const mentions: IAgentDisplayMention[] = [
			{ kind: 'file', label, resource: film.uri, value: payload },
			...(frame ? [{ kind: 'image' as const, label: `${label}.jpg`, image: { id: generateUuid(), mime: 'image/jpeg', bytes: frame, name: `${name}-${note.t.toFixed(2)}.jpg` } }] : []),
		];
		const prompt = `${payload}\n${note.text}`, displayText = `${label} ${note.text}`;
		const keep = () => this.comments.add({
			viewId: `artifact:film:${film.uri.toString()}`,
			sessionId: film.chat,
			url: film.uri.fsPath,
			refs: [{ label, payload, bounds: { x: note.x ?? 0, y: note.y ?? 0, w: 0, h: 0 }, ...(frame ? { image: { bytes: frame, mime: 'image/jpeg' } } : {}) }],
			text: note.text,
			prompt,
			displayText,
			mentions,
		});
		if (!note.send) {
			keep();
			return;
		}
		if (!await promptChat(film.chat, prompt, { text: displayText, mentions })) {
			keep();
			this.notificationService.info(localize('voltMotion.noteKept', "Open a chat to send this to. The note is kept with your comments."));
		}
	}

	private async open(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const { uri, page } = await this.page(args, call);
		const exists = await this.fileService.exists(uri);
		let wrote: string | undefined;
		if (args.template !== undefined) {
			const template = MOTION_TEMPLATES.find(name => name === args.template);
			if (!template) {
				return { error: `template is one of ${MOTION_TEMPLATES.join(', ')}.` };
			}
			if (exists) {
				return { error: `${uri.fsPath} exists already. Leave template out to open it, or give a new path.` };
			}
			const { value } = await this.fileService.readFile(joinPath(await this.kit(), 'kit', 'templates', `${template}.html`));
			await this.fileService.writeFile(uri, value);
			wrote = value.toString();
		} else if (!exists) {
			return { error: `There is no file ${uri.fsPath}. Pass template (${MOTION_TEMPLATES.join(', ')}) to start one.` };
		}
		const at = typeof args.at === 'number' ? args.at : undefined;
		const address = await this.motion.address(page);
		const url = at === undefined ? address : `${address}?t=${at}`;
		const tab = this.editorService.editors.find((editor): editor is VoltBrowserEditorInput => editor instanceof VoltBrowserEditorInput && editor.url.split('?')[0] === address);
		const input = tab ?? this.instantiationService.createInstance(VoltBrowserEditorInput, VoltBrowserEditorInput.getNewEditorUri());
		if (!tab) {
			input.url = url;
			input.setTitle(basename(uri).replace(/\.html?$/i, ''));
		}
		films.set(address, { uri, chat: call?.sessionId ?? films.get(address)?.chat });
		const chat = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		await ((chat ? openInChatTools(input, chat, { preserveFocus: true }) : undefined) ?? this.editorService.openEditor(input, { preserveFocus: true, pinned: true }));
		return {
			text: `${wrote ? `Wrote ${uri.fsPath} from the "${String(args.template)}" template and opened it` : `${basename(uri)} is open`} beside the chat (${address}).${wrote ? `\n\n${wrote}` : ''}`,
			...(wrote ? { changes: [{ uri, kind: 'create' as const, existed: false }] } : {}),
		};
	}

	private async render(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		if (typeof args.job === 'string') {
			const render = this.renders.get(args.job);
			return render ? this.answer(render, call) : { error: `There is no render ${args.job}: it was finished and read, or Volt restarted.` };
		}
		const kind = MOTION_RENDER_KINDS.find(candidate => candidate === args.kind);
		if (!kind) {
			return { error: `kind is one of ${MOTION_RENDER_KINDS.join(', ')}.` };
		}
		const { uri, page } = await this.page(args, call);
		if (!await this.fileService.exists(uri)) {
			return { error: `There is no file ${uri.fsPath}.` };
		}
		const out = kind === 'image' || kind === 'video' || kind === 'site' ? args.out ? await this.resolve(args.out, call) : URI.file(motionOutput(uri.fsPath, kind)) : undefined;
		if (kind === 'site') {
			return this.site(uri, out!);
		}
		if (out && !(kind === 'video' ? /\.mp4$/i : /\.(?:png|pdf)$/i).test(out.path)) {
			return { error: `out for ${kind} ends in ${kind === 'video' ? '.mp4' : '.png, or .pdf for pages to print'}.` };
		}
		const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
		const listed = <T>(value: unknown): T[] | undefined => Array.isArray(value) ? value : typeof value === 'string' && value.startsWith('[') ? JSON.parse(value) : undefined;
		const job: VoltMotionJob = kind === 'sheet' ? { kind, times: listed<number>(args.times)?.map(Number).filter(Number.isFinite), count: number(args.count) }
			: kind === 'check' ? { kind, at: number(args.at), slices: number(args.slices), use: MOTION_CHECK_USES.find(use => use === args.use) }
				: kind === 'image' ? { kind, at: number(args.at), scale: number(args.scale), slices: number(args.slices), out: out!.fsPath }
					: kind === 'play' ? { kind, script: listed<IVoltMotionStep>(args.script), seconds: Math.min(40, number(args.seconds) ?? 4) }
						: { kind, out: out!.fsPath, from: number(args.from), to: number(args.to), fps: number(args.fps), scale: number(args.scale), samples: args.draft === true ? 1 : number(args.blur), loudness: number(args.loudness), draft: args.draft === true };
		// A page rendered again was changed since: what is still being drawn of it is of no use to anyone, and
		// would keep the GPU from this render and from every other chat's for minutes.
		for (const [earlier, running] of this.renders) {
			if (running.page.file === page.file && !running.settled) {
				void this.motion.cancel(earlier);
				this.renders.delete(earlier);
				this.forgetting.deleteAndDispose(earlier);
			}
		}
		const id = generateUuid().slice(0, 8);
		const render: IRender = { id, out, existed: !!out && await this.fileService.exists(out), page, done: 0, total: 0, result: this.motion.run(id, page, job) };
		render.result.then(() => { render.settled = true; }, () => { render.settled = true; });
		this.renders.set(id, render);
		const stopping = call?.token?.onCancellationRequested(() => void this.motion.cancel(id));
		try {
			return await this.answer(render, call);
		} finally {
			stopping?.dispose();
		}
	}

	private async answer(render: IRender, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const result = await Promise.race([render.result.catch(err => err instanceof Error ? err : new Error(String(err))), timeout(ANSWER_WITHIN_MS).then(() => undefined)]);
		if (!result) {
			// It goes on whether or not the agent comes back; what it made is kept for a while.
			this.forgetting.set(render.id, disposableTimeout(() => this.renders.delete(render.id), KEEP_RESULT_MS * 4));
			const where = render.what === 'waiting' ? 'waiting for another render to finish (they take turns on the GPU)'
				: render.what === 'samples' && render.total ? `tracing light, ${Math.round(render.done / render.total * 100)}% of this pass (each light of a Shot is one pass, and is kept for next time)`
					: render.total ? `frame ${render.done} of ${render.total}` : 'starting';
			return { text: `Rendering: ${where}. It goes on by itself; call ${MOTION_RENDER_TOOL_NAME} { "kind": "video", "job": "${render.id}" } to wait for it.` };
		}
		this.renders.delete(render.id);
		this.forgetting.deleteAndDispose(render.id);
		if (result instanceof Error) {
			return { error: result.message };
		}
		const { about } = result;
		const lines: string[] = [];
		const source = URI.file(render.page.file);
		const mtime = (await this.fileService.stat(source).catch(() => undefined))?.mtime ?? 0;
		if (result.check) {
			const { problems, facts } = result.check;
			this.checks.set(render.page.file, { mtime, problems, facts });
			lines.push(problems.length ? `${problems.length} to fix:\n${problems.map((problem, i) => `${i + 1}. ${problem}`).join('\n')}` : 'Nothing to fix was found.', ...facts);
		}
		if (result.times) {
			lines.push(`${result.times.length === 1 ? `Second ${result.times[0].toFixed(2)}` : `${result.times.length} frames, left to right then down: ${result.times.map(time => time.toFixed(2)).join(', ')} s`} of ${about.duration} s, ${about.width}x${about.height}.`);
		}
		if (result.play) {
			lines.push(describeSpeed(result.play), ...(result.play.info ? [JSON.stringify(result.play.info)] : []), ...(result.pictures?.length ? [`Pictures at ${result.pictures.map(picture => `${picture.at?.toFixed(1)} s`).join(', ')}.`] : []));
		}
		const changes: IVoltHostFileChange[] = [];
		if (result.file && render.out) {
			const { file } = result;
			if (file.pages) {
				changes.push({ uri: render.out, kind: render.existed ? 'edit' : 'create', existed: render.existed });
				lines.push(`A PDF of ${file.pages} page${file.pages === 1 ? '' : 's'}, each ${file.paper}.`);
			} else if (file.slices) {
				changes.push(...file.slices.map(path => ({ uri: URI.file(path), kind: 'create' as const, existed: false })));
				lines.push(`${file.slices.length} pictures, in posting order: ${file.slices.join(', ')}`);
			} else {
				changes.push({ uri: render.out, kind: render.existed ? 'edit' : 'create', existed: render.existed });
			}
			lines.push(`Wrote ${file.path}: ${file.width}x${file.height}${file.frames ? `, ${file.frames} frames at ${file.fps} fps, ${file.samples === 1 ? 'no motion blur' : `${file.samples} moments per frame`}` : ''}, ${(file.bytes / 1024 / 1024).toFixed(1)} MB, in ${(result.ms / 1000).toFixed(0)} s.`);
			if (file.sound === 'inside') {
				lines.push(`Sound: ${file.loudness?.toFixed(1)} LUFS, peak ${file.peak?.toFixed(1)} dB.`);
			} else if (file.silent) {
				lines.push(`The video has NO SOUND: ${file.silent}. The mix is beside it as .wav.`);
			}
			const check = this.checks.get(render.page.file);
			const checked = check && check.mtime === mtime ? check : undefined;
			lines.push(`From ${render.page.file}.`);
			if (checked) {
				// The history shows these lines as they are (artifactMade.ts).
				lines.push(...checked.facts, checked.problems.length ? `Checked: ${checked.problems.length} left as they are:` : 'Checked: nothing to fix.', ...checked.problems.map((problem, i) => `${i + 1}. ${problem}`));
			} else if (file.frames) {
				lines.push('Not checked in this state: run kind "check" and fix what it finds.');
			}
		}
		if (result.console.length) {
			lines.push(`The page logged:\n${result.console.join('\n')}`);
		}
		const [first, ...others] = result.pictures ?? [];
		if (others.length && call?.sessionId) {
			// A tool answers with one picture: the rest are read from files.
			const folder = joinPath(dirname(source), '.motion');
			const paths = await Promise.all(others.map(async (picture, i) => {
				const file = joinPath(folder, `shot-${i + 2}.png`);
				await this.fileService.writeFile(file, VSBuffer.wrap(Uint8Array.from(atob(picture.data), c => c.charCodeAt(0))));
				return file.fsPath;
			}));
			lines.push(`The picture here is the first; read the others: ${paths.join(', ')}`);
		}
		return { text: lines.join('\n'), ...(first ? { image: first.data } : {}), ...(changes.length ? { changes } : {}) };
	}

	/** The page, the files beside it and the parts of the kit it uses, as a folder any web host can serve. */
	private async site(page: URI, out: URI): Promise<IVoltHostToolResult> {
		const kit = await this.kit(), folder = dirname(page);
		if (out.fsPath === folder.fsPath || folder.fsPath.startsWith(`${out.fsPath}/`)) {
			return { error: 'out must be a folder of its own.' };
		}
		if (await this.fileService.exists(out) && !await this.fileService.exists(joinPath(out, 'volt-kit'))) {
			return { error: `${out.fsPath} exists and was not made by this tool. Give another folder as out.` };
		}
		const html = (await this.fileService.readFile(page)).value.toString();
		const imports = { imports: { 'three': './volt-kit/three/three.module.js', 'three/addons/': './volt-kit/three/addons/', 'volt/': './volt-kit/kit/', 'reveal.js': './volt-kit/reveal/reveal.mjs', 'reveal.js/plugin/': './volt-kit/reveal/', 'babylon': './volt-kit/babylon/babylon.js', '@babylonjs/core': './volt-kit/babylon/babylon.js' } };
		const head = `<script src="./volt-kit/kit/runtime.js"></script><script type="importmap">${JSON.stringify(imports)}</script>`;
		const at = /<head[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
		await this.fileService.createFolder(out);
		await this.fileService.writeFile(joinPath(out, 'index.html'), VSBuffer.fromString(at ? html.slice(0, at.index + at[0].length) + head + html.slice(at.index + at[0].length) : head + html));
		await this.fileService.copy(kit, joinPath(out, 'volt-kit'), true);
		// Files the page names, from its own folder only.
		const named = new Set([...html.matchAll(/["'(]\.?\/?((?:[\w@ -]+\/)*[\w@ .-]+\.(?:png|jpe?g|webp|avif|svg|gif|mp4|webm|mp3|wav|m4a|glb|gltf|hdr|woff2?|ttf|css|m?js|json))["')]/gi)].map(match => match[1]));
		let copied = 0;
		for (const name of named) {
			const from = joinPath(folder, name);
			if (!name.startsWith('volt/') && !name.startsWith('three') && await this.fileService.exists(from)) {
				await this.fileService.copy(from, joinPath(out, name), true);
				copied++;
			}
		}
		return { text: `Wrote ${out.fsPath}: index.html, the kit and ${copied} file${copied === 1 ? '' : 's'} the page names. It runs on any web host (not by opening the file: browsers block modules there).`, changes: [{ uri: joinPath(out, 'index.html'), kind: 'create', existed: false }] };
	}
}
