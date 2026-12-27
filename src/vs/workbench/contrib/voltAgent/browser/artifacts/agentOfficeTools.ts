/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentArtifacts.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { disposableTimeout, SequencerByKey } from '../../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isAbsolute } from '../../../../../base/common/path.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { artifactExtension, artifactMime } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolProvider, IVoltHostToolResult, IVoltHostToolService, OFFICE_EDIT_TOOL_NAME, OFFICE_FILE_TOOL_NAME, OFFICE_HELP_TOOL_NAME, OFFICE_READ_TOOL_NAME } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { OfficeAnchor, OfficeToolCall, ViewMessage } from '../../common/officeProtocol.js';
import { IAgentArtifactActions } from './agentArtifactActions.js';
import { versionDescription, versionsNewestFirst } from './agentArtifactModel.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { flushOpenOffice } from './agentOfficeView.js';
import { IOfficeRuntime, OfficeWebview } from './officeWebview.js';

const FORMATS = ['xlsx', 'pptx', 'docx', 'pdf'] as const;
type Format = typeof FORMATS[number];

const MAX_BYTES = 64 * 1024 * 1024;
const CALL_TIMEOUT_MS = 90_000;
/** The engine's page is let go when no agent has used it for this long. */
const IDLE_MS = 3 * 60_000;

const PATH = { type: 'string', description: 'The .xlsx, .pptx, .docx or .pdf file, absolute or relative to the project.' };

/** Holds the steps most requests need, so the first call can be the edit. */
const EDIT_DESCRIPTION = `Change a real .xlsx, .pptx, .docx or .pdf in place, or make one (create: true). Steps run in order, all or none; put everything in ONE call. Formulas, formatting, charts and all you do not touch stay as they are, and the user can keep editing every cell, shape and chart. Use it instead of openpyxl, python-pptx, python-docx or PDF scripts: it is faster and loses nothing. If the file is open in Volt the user sees it change at once; each turn's work becomes a version they can go back to.
Excel: {"do":"setCells","args":{"sheet":"Sales","cells":{"A1":"Month","B2":"=SUM(B3:B9)","C2":"12%"}}} \u00b7 {"do":"addSheet","args":{"name":"Summary"}} \u00b7 {"do":"applyStyle","args":{"sheet":"Sales","ranges":"A1:H1","patch":{"font":{"bold":true,"color":{"rgb":"FFFFFF"}},"fill":{"type":"pattern","pattern":"solid","fgColor":{"rgb":"1F4E79"}},"numFmt":"$#,##0","alignment":{"horizontal":"center"}}}} \u00b7 {"do":"chart","args":{"sheet":"Summary","type":"column","title":"Revenue","categories":"Summary!A4:A7","series":[{"name":"Revenue","values":"Summary!B4:B7"}],"at":"F2:M18"}} \u00b7 {"do":"pivot","args":{"sheet":"Pivot","at":"A3","source":"Sales!A1:H49","rows":["Region"],"columns":["Status"],"values":[{"field":"Revenue","summary":"sum"}]}} \u00b7 {"do":"setColumnWidth","args":{"sheet":"Sales","cols":[0,1],"width":"auto"}} \u00b7 {"do":"setFreeze","args":{"sheet":"Sales","freeze":{"rows":1,"cols":0}}}. The answer names every formula that has an error.
PowerPoint, a NEW deck: one step, create: true: {"do":"deck","args":{"style":"editorial","brand":"Lumen","accent":"#A93B22","slides":[{"layout":"cover","title":"Wake to light.","text":"...","image":{"$file":"cover.png"}},{"layout":"number","title":"...","value":"$60M","label":"...","items":[{"value":"40M","label":"homes"}]},{"layout":"chart","title":"The second year pays for the first","chart":{"type":"column","categories":["Y1","Y2"],"series":[{"name":"Revenue","values":[1.8,6]}],"format":"$0.0\"M\""},"value":"55%","label":"margin"},{"layout":"close","title":"..."}]}}. It sets type, grid and charts like a design studio and embeds the fonts; never build a new deck box by box. Styles paper, noir, editorial, swiss, dusk; layouts cover, section, statement, number, split, points, chart, steps, timeline, compare, table, quote, grid, image, gallery, money, close (fields: office_help pptx).
PowerPoint, an existing deck (slides from 0; pixels, 1280 x 720): add_slide {insertAfterIndex} \u00b7 add_element {slideIndex,type:"text"|"shape"|"image"|"table"|"connector",x,y,width,height,text,fontSize,bold,fontColor,fillColor,shapeType,imageData:{"$file":"logo.png"}} \u00b7 update_element {slideIndex,elementId,...} \u00b7 create_chart {slideIndex,chartType,x,y,width,height,title,categories,series:[{name,values}]} \u00b7 replace_text \u00b7 update_slide_properties {slideIndex,notes,backgroundColor} \u00b7 apply_theme_preset \u00b7 delete_slides \u00b7 reorder_slides. Set look to the slides you changed.
PDF (pages from 1; points from the top left): highlight {text,note} \u00b7 replaceText {find,replace} \u00b7 text \u00b7 image {file:{"$file":"x.png"}} \u00b7 fillForm {fields} \u00b7 deletePages \u00b7 movePage \u00b7 merge {file:{"$file":"b.pdf"}} \u00b7 watermark \u00b7 pageNumbers.
Everything else: office_help.`;

export const OFFICE_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: OFFICE_HELP_TOOL_NAME,
		title: 'Office help',
		group: 'visuals',
		description: 'What office_edit and office_read can do with a format, with ready examples: Excel (cells, formulas, charts, pivot tables, slicers, conditional formats, validation, tables, names, sheets), PowerPoint (slides, text, shapes, tables, charts, SmartArt, themes, notes, animations), Word and PDF (text, highlights, comments, forms, pages, merging). The common steps are in the description of office_edit: call this only for the others. Pass `query` with step names for their exact parameters.',
		inputSchema: {
			type: 'object',
			properties: {
				format: { type: 'string', enum: [...FORMATS] },
				query: { type: 'string', description: 'Step names, e.g. "addConditionalFormat insertSlicer" or "add_element create_chart".' },
			},
			required: ['format'],
		},
	},
	{
		name: OFFICE_READ_TOOL_NAME,
		title: 'Read Office file',
		group: 'visuals',
		description: 'Read a workbook, deck, Word document or PDF as structured data: sheets, cells, formulas and names; slides with every element\'s id, position and text; paragraphs. Without `tool` it gives an overview. `tool` with `input` reads one part (xlsx_read_range, get_slide, find_text ...), and { "tool": "picture", "input": { "slideIndex": 0 } } (a PDF: { "page": 1 }) shows you a slide or page. What the user has typed in an open tab is included.',
		inputSchema: {
			type: 'object',
			properties: { path: PATH, tool: { type: 'string' }, input: { type: 'object' } },
			required: ['path'],
		},
	},
	{
		name: OFFICE_EDIT_TOOL_NAME,
		title: 'Edit Office file',
		group: 'visuals',
		description: EDIT_DESCRIPTION,
		inputSchema: {
			type: 'object',
			properties: {
				path: PATH,
				steps: {
					type: 'array',
					items: { type: 'object', properties: { do: { type: 'string', description: 'The step, e.g. "setCells", "chart", "pivot", "add_slide".' }, args: { type: 'object' } }, required: ['do'] },
				},
				create: { type: 'boolean', description: 'Make a new file. Refused when it exists.' },
				look: { type: 'array', items: { type: 'integer' }, description: 'Slides (from 0) or PDF pages (from 1) to get a picture of in the answer: check your work without another call.' },
			},
			required: ['path', 'steps'],
		},
		approvalInReadOnlyModes: 'changes a document',
	},
	{
		name: OFFICE_FILE_TOOL_NAME,
		title: 'Office file',
		group: 'visuals',
		description: 'What else the user can do with a sheet, deck, Word file or PDF in Volt: op "show" opens it beside the chat at a place (at: { "sheet": "Summary", "ref": "B2:D9" } | { "slide": 2 } | { "page": 3 }); "versions" lists its history; "restore" brings one back as a new version; "compare" opens two side by side; "export" writes a PDF, CSV or PNG (to: "pdf" | "csv" | "png", out: file path; png takes at, csv takes sheet).',
		inputSchema: {
			type: 'object',
			properties: {
				op: { type: 'string', enum: ['show', 'versions', 'restore', 'compare', 'export'] },
				path: PATH,
				at: { type: 'object' },
				version: { type: 'integer', description: 'The number of a version, for show, restore and compare.' },
				with: { type: 'integer', description: 'compare: the other version (default: the current one).' },
				to: { type: 'string', enum: ['pdf', 'csv', 'png'] },
				out: { type: 'string' },
			},
			required: ['op', 'path'],
		},
	},
];

/** Runs the editors' engine for agents in a page of its own, off the window's thread. */
class OfficeEngine extends Disposable {

	private readonly page = this._register(new MutableDisposable<DisposableStore>());
	private readonly idle = this._register(new MutableDisposable());
	private webview: OfficeWebview | undefined;
	private readonly calls = new Map<number, (message: Extract<ViewMessage, { type: 'tool-result' }>) => void>();
	private next = 0;

	constructor(
		@IOfficeRuntime private readonly runtime: IOfficeRuntime,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
	}

	/** Has the page up before the first call asks for it. */
	async warm(): Promise<void> {
		if (!this.webview && await this.runtime.root()) {
			await this.run({ op: 'help', format: 'xlsx' });
		}
	}

	async run(call: OfficeToolCall, bytes?: Uint8Array): Promise<Extract<ViewMessage, { type: 'tool-result' }>> {
		const root = await this.runtime.root();
		if (!root) {
			return { type: 'tool-result', id: 0, error: 'The "Sheets, slides and documents" feature is turned off in Volt. Use a script instead.' };
		}
		this.idle.clear();
		if (!this.webview) {
			const store = this.page.value = new DisposableStore();
			const host = append(mainWindow.document.body, $('.volt-office-engine'));
			store.add(toDisposable(() => {
				host.remove();
				this.webview = undefined;
			}));
			this.webview = store.add(this.instantiationService.createInstance(OfficeWebview, host, root));
			store.add(this.webview.onDidReceive(message => {
				if (message.type === 'tool-result') {
					this.calls.get(message.id)?.(message);
				}
			}));
		}
		const id = ++this.next;
		const webview = this.webview;
		return new Promise(resolve => {
			const done = (message: Extract<ViewMessage, { type: 'tool-result' }>) => {
				timer.dispose();
				this.calls.delete(id);
				if (!this.calls.size) {
					this.idle.value = disposableTimeout(() => this.page.clear(), IDLE_MS);
				}
				resolve(message);
			};
			const timer = disposableTimeout(() => {
				// Stuck, or a file that never ends: the next call gets a fresh page.
				this.page.clear();
				done({ type: 'tool-result', id, error: 'The file took too long to work with.' });
			}, CALL_TIMEOUT_MS);
			this.calls.set(id, done);
			webview.post({ type: 'tool', id, call, ...(bytes ? { bytes } : {}) });
		});
	}
}

/** Serves office_help, office_read and office_edit: agents change the workbook or deck itself, not a copy a script wrote. */
export class OfficeToolProvider extends Disposable implements IVoltHostToolProvider {

	readonly tools = OFFICE_TOOLS;
	private readonly engine: OfficeEngine;
	/** One change at a time to a file. */
	private readonly files = new SequencerByKey<string>();
	/** The stamp of the copy the engine keeps of a file: with it, a call sends no bytes and parses nothing. */
	private readonly stamps = new Map<string, string>();

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IFileService private readonly fileService: IFileService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IPathService private readonly pathService: IPathService,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IAgentArtifactActions private readonly actions: IAgentArtifactActions,
	) {
		super();
		this.engine = this._register(instantiationService.createInstance(OfficeEngine));
	}

	async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		try {
			switch (name) {
				case OFFICE_HELP_TOOL_NAME: return await this.help(args);
				case OFFICE_READ_TOOL_NAME: return await this.read(args, call);
				case OFFICE_EDIT_TOOL_NAME: return await this.edit(args, call);
				case OFFICE_FILE_TOOL_NAME: return await this.manage(args, call);
			}
			return { error: `Unknown tool ${name}` };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	warm(): void {
		void this.engine.warm().catch(() => undefined);
	}

	private async help(args: Record<string, unknown>): Promise<IVoltHostToolResult> {
		const format = FORMATS.find(candidate => candidate === args.format);
		if (!format) {
			return { error: `format is one of ${FORMATS.join(', ')}.` };
		}
		const { text, error } = await this.engine.run({ op: 'help', format, ...(typeof args.query === 'string' ? { query: args.query } : {}) });
		return error ? { error } : { text };
	}

	private async file(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<{ readonly uri: URI; readonly format: Format }> {
		const uri = await this.resolve(args.path, call);
		const format = FORMATS.find(candidate => candidate === artifactExtension(uri.path));
		if (!format) {
			throw new Error(`${uri.fsPath} is not a .xlsx, .pptx, .docx or .pdf file.`);
		}
		return { uri, format };
	}

	private async resolve(value: unknown, call: IVoltHostToolCall | undefined): Promise<URI> {
		const raw = typeof value === 'string' ? value.trim() : '';
		if (!raw) {
			throw new Error('Pass the file as path.');
		}
		const home = await this.pathService.userHome();
		let path = raw.startsWith('~/') ? joinPath(home, raw.slice(2)).fsPath : raw;
		if (!isAbsolute(path)) {
			const folder = call?.cwd ?? (call?.sessionId ? this.runtime.getOrCreateSession(this.runtime.chatFor(call.sessionId)).worktreePath : undefined) ?? this.workspace.getWorkspace().folders[0]?.uri.fsPath;
			if (!folder) {
				throw new Error('This chat has no project: pass an absolute path.');
			}
			path = joinPath(URI.file(folder), path).fsPath;
		}
		return URI.file(path);
	}

	/** `{ "$file": "logo.png" }` anywhere in the steps becomes that file's content. */
	private async inline(value: unknown, call: IVoltHostToolCall | undefined): Promise<unknown> {
		if (Array.isArray(value)) {
			return Promise.all(value.map(item => this.inline(item, call)));
		}
		if (!value || typeof value !== 'object') {
			return value;
		}
		const file = (value as { $file?: unknown }).$file;
		if (typeof file === 'string') {
			const uri = await this.resolve(file, call);
			return `data:${artifactMime(uri.path)};base64,${encodeBase64(VSBuffer.wrap(await this.bytes(uri)))}`;
		}
		return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await this.inline(item, call)])));
	}

	/** Runs a call on a file as it is now, sending its bytes only when the engine has no copy of them. */
	private async on(uri: URI, call: OfficeToolCall) {
		await flushOpenOffice(uri);
		const stat = await this.fileService.stat(uri).catch(() => undefined);
		const key = uri.toString();
		const stamp = `${stat?.mtime}:${stat?.size}`;
		if (this.stamps.get(key) === stamp) {
			const result = await this.engine.run({ ...call, key });
			if (!result.missing) {
				return result;
			}
		}
		const bytes = await this.bytes(uri);
		this.stamps.set(key, stamp);
		return this.engine.run({ ...call, key }, bytes);
	}

	private async bytes(uri: URI): Promise<Uint8Array> {
		const stat = await this.fileService.stat(uri).catch(() => undefined);
		if (!stat?.isFile) {
			throw new Error(`There is no file ${uri.fsPath}. office_edit with "create": true makes one.`);
		}
		if (stat.size > MAX_BYTES) {
			throw new Error(`${uri.fsPath} is larger than ${MAX_BYTES / 1024 / 1024} MB.`);
		}
		return (await this.fileService.readFile(uri)).value.buffer;
	}

	private async read(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const { uri, format } = await this.file(args, call);
		return answer(await this.on(uri, { op: 'read', format, ...(typeof args.tool === 'string' && args.tool ? { tool: args.tool } : {}), input: parsed(args.input) }));
	}

	private async edit(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const { uri, format } = await this.file(args, call);
		const steps = parsed(args.steps);
		if (!Array.isArray(steps) || (!steps.length && args.create !== true) || steps.some(step => typeof step?.do !== 'string')) {
			return { error: 'steps is a list of { "do": <name>, "args": { ... } }. office_help lists them.' };
		}
		return this.files.queue(uri.toString(), async () => {
			const exists = await this.fileService.exists(uri);
			if (args.create === true && exists) {
				return { error: `${uri.fsPath} exists already. Leave create out to change it.` };
			}
			const look = Array.isArray(args.look) ? args.look.map(Number).filter(Number.isInteger) : [];
			const request = { format, steps: await this.inline(steps, call) as OfficeToolCall['steps'], ...(look.length ? { look } : {}) };
			const result = args.create === true ? await this.engine.run({ op: 'create', ...request, key: uri.toString() }) : await this.on(uri, { op: 'edit', ...request });
			if (result.error || !result.bytes) {
				this.stamps.delete(uri.toString());
				return { error: result.error ?? 'Nothing was made.' };
			}
			if (call?.token?.isCancellationRequested) {
				this.stamps.delete(uri.toString());
				return { error: 'Cancelled: nothing was written.' };
			}
			const written = await this.fileService.writeFile(uri, VSBuffer.wrap(result.bytes));
			this.stamps.set(uri.toString(), `${written.mtime}:${written.size}`);
			return {
				...answer({ ...result, text: `${exists ? 'Changed' : 'Made'} ${uri.fsPath}\n${result.text ?? ''}` }),
				changes: [{ uri, kind: exists ? 'edit' : 'create', existed: exists }],
			};
		});
	}

	private async manage(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const uri = await this.resolve(args.path, call);
		const chat = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		if (args.op === 'export') {
			const { format } = await this.file(args, call);
			const to = args.to === 'csv' || args.to === 'png' ? args.to : 'pdf';
			const out = args.out ? await this.resolve(args.out, call) : uri.with({ path: uri.path.replace(/\.[^./]+$/, `.${to}`) });
			const at = parsed(args.at) as { slide?: unknown; page?: unknown; sheet?: unknown } | undefined;
			const result = await this.on(uri, { op: 'export', format, to, input: { at: at?.slide ?? at?.page, sheet: at?.sheet } });
			if (result.error || !result.bytes) {
				return { error: result.error ?? 'Nothing was written.' };
			}
			const existed = await this.fileService.exists(out);
			await this.fileService.writeFile(out, VSBuffer.wrap(result.bytes));
			return { text: `Wrote ${out.fsPath}`, changes: [{ uri: out, kind: existed ? 'edit' : 'create', existed }] };
		}
		await this.artifacts.whenReady();
		if (!await this.fileService.exists(uri)) {
			return { error: `There is no file ${uri.fsPath}.` };
		}
		const real = await this.fileService.realpath(uri).catch(() => undefined) ?? uri;
		const place = parsed(args.at) as { sheet?: string; ref?: string; slide?: number; page?: number } | undefined;
		const anchor: OfficeAnchor | undefined = place?.ref ? { type: 'cells', sheet: place.sheet ?? '', ref: place.ref }
			: typeof place?.slide === 'number' ? { type: 'shape', slide: place.slide }
				: typeof place?.page === 'number' ? { type: 'region', page: place.page, x: 0, y: 0, w: 1, h: 0.02 } : undefined;
		const artifact = this.artifacts.atPath(real.fsPath);
		if (!artifact) {
			if (args.op !== 'show') {
				return { error: 'It has no versions yet: the first is kept when your turn ends.' };
			}
			// Its history starts with this turn, once it is done: the tab opens then.
			const waiting = new DisposableStore();
			waiting.add(this.artifacts.onDidChange(() => {
				const made = this.artifacts.atPath(real.fsPath);
				if (made) {
					waiting.dispose();
					void this.actions.open(made, anchor ? { at: anchor } : {}, chat, true);
				}
			}));
			waiting.add(disposableTimeout(() => waiting.dispose(), 20 * 60_000));
			this._register(waiting);
			return { text: `${basename(uri)} opens beside the chat when your turn ends.` };
		}
		const numbered = (value: unknown) => {
			const version = artifact.versions.find(candidate => candidate.versionNumber === Number(value));
			if (!version) {
				throw new Error(`There is no version ${String(value)}. It has ${artifact.versions.map(candidate => `v${candidate.versionNumber}`).join(', ')}.`);
			}
			return version;
		};
		switch (args.op) {
			case 'show': {
				await this.actions.open(artifact, { ...(args.version ? { versionId: numbered(args.version).id } : {}), ...(anchor ? { at: anchor } : {}) }, chat, true);
				return { text: `${artifact.name} is open beside the chat.` };
			}
			case 'versions':
				return { text: versionsNewestFirst(artifact).map(version => `v${version.versionNumber}${version.id === artifact.currentVersionId ? ' (current)' : ''} ${new Date(version.createdAt).toISOString()} ${versionDescription(artifact, version)}`).join('\n') };
			case 'restore': {
				const version = numbered(args.version);
				await this.artifacts.restore(artifact.id, version.id);
				return { text: `v${version.versionNumber} is current again, as a new version. Nothing was removed.` };
			}
			case 'compare': {
				const version = numbered(args.version);
				await this.actions.open(artifact, { compareWith: version.id, ...(args.with ? { versionId: numbered(args.with).id } : {}) }, chat, true);
				return { text: 'The comparison is open beside the chat.' };
			}
		}
		return { error: 'op is show, versions, restore, compare or export.' };
	}
}

function answer(result: Extract<ViewMessage, { type: 'tool-result' }>): IVoltHostToolResult {
	return result.error ? { error: result.error } : { text: result.text, ...(result.image ? { image: result.image.replace(/^data:image\/png;base64,/, '') } : {}) };
}

/** Some clients send a nested argument as JSON text. */
function parsed(value: unknown): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

class OfficeToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltOfficeTools';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
	) {
		super();
		const provider = this._register(instantiationService.createInstance(OfficeToolProvider));
		this._register(hostTools.registerToolProvider(provider));
		// The engine is up by the time an agent asked about such a file makes its first call.
		this._register(runtime.onDidEmit(({ event }) => {
			if (event.type === 'lane' && event.signals.includes('office')) {
				provider.warm();
			}
		}));
	}
}

// Before any agent connects, like the visual tools.
registerWorkbenchContribution2(OfficeToolsContribution.ID, OfficeToolsContribution, WorkbenchPhase.BlockRestore);
