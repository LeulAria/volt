/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { ISearchService } from '../../../search/common/search.js';
import { IChatExec } from '../../common/execContext.js';
import { FileLedger } from '../../common/harness/fileLedger.js';
import { IVoltHostToolService } from '../../common/hostTools.js';
import { IVoltTool } from '../../common/tools/tool.js';
import { createBrowserTools } from './browserTool.js';
import { createCodeIndexNav } from './codeIndexNav.js';
import { CodeEditWriter, createCodeTools, ICodeIntelHost, ICodeNavIndex } from './codeTools.js';
import { confineCodeIntel, ICodeIntelRules } from './codeIntelConfinement.js';
import { withEditDiagnostics } from './editDiagnostics.js';
import { createFileTools, IFileToolHost, IToolDocuments, writeComputedEdit } from './fileTools.js';
import { fileToolSandbox } from './sandboxedFiles.js';
import { createGitTools } from './gitTools.js';
import { createIdeTools } from './ideTools.js';
import { createMetaTools, IMetaToolHost } from './metaTools.js';
import { VoltSearch } from '../search/voltSearch.js';
import { createSearchTools, ISearchIndex } from './searchTools.js';
import { createShellTools } from './shellTool.js';
import { createTerminalTools } from './terminalTool.js';
import { createWebTools } from './webTools.js';

export interface IBuiltinToolServices {
	readonly fileService: IFileService;
	readonly searchService: ISearchService;
	readonly requestService: IRequestService;
	readonly stdio: IVoltStdioService;
	readonly hostTools: IVoltHostToolService;
	readonly root: () => URI | undefined;
	readonly meta: IMetaToolHost;
	readonly ledger?: () => FileLedger | undefined;
	readonly documents?: IToolDocuments;
	readonly readRoots?: () => readonly URI[];
	/** Folders outside the workspace the user gave this chat to edit, through its project. */
	readonly writeRoots?: () => readonly URI[];
	readonly rulesFor?: (uri: URI) => string | undefined;
	readonly codeIntel?: ICodeIntelHost;
	/** Volt's unified search: the code index, FFF and ripgrep behind one API. */
	readonly search: VoltSearch;
	/** Volt's code index, for code_nav when language servers cannot answer. */
	readonly codeIndex?: ISearchIndex;
	/** Run shell commands through RTK when it is installed (Settings > Code Intelligence). */
	readonly rtk?: () => boolean;
	readonly rtkExclusions?: () => readonly string[];
	readonly spillDir?: () => string | undefined;
	readonly onLog?: (path: string) => void;
	/** Whose chat the shell and git tools run for, and its sandbox. */
	readonly exec: () => IChatExec;
}

/**
 * The fixed tool set, in a fixed order: the tool list is part of the cached prompt prefix, so
 * neither the order nor a description may change between requests of one conversation.
 */
export function createBuiltinTools(services: IBuiltinToolServices): IVoltTool[] {
	// The chat's sandbox at each call: a sandboxed chat's file and search tools get the host-tool gate's rules (SEC3-1).
	const sandbox = () => fileToolSandbox(services.exec(), services.hostTools, services.stdio, services.root());
	const files: IFileToolHost = {
		fileService: services.fileService,
		root: services.root,
		readRoots: services.readRoots,
		writeRoots: services.writeRoots,
		ledger: services.ledger,
		documents: services.documents,
		rulesFor: services.rulesFor,
		sandbox,
	};
	const codeIntel = services.codeIntel;
	// A sandboxed chat's language-server and code-index answers are cut to what its sandbox may read, and a
	// language-server edit is refused whole unless every file it changes is one the sandbox lets it write:
	// the rule the MCP code tools other agents call apply (B-15, DEV-SBX-12, 13, 16), judged at each call.
	const codeRules = (): ICodeIntelRules | undefined => {
		const confined = sandbox();
		return confined && {
			readRefusal: path => confined.refusal(URI.file(path), 'read'),
			writeRefusal: path => confined.refusal(URI.file(path), 'write'),
		};
	};
	const nav = services.codeIndex ? createCodeIndexNav(services.codeIndex) : undefined;
	// Language server edits are written like edit_file's: open buffers, ledger, change set (race-free for a sandboxed chat).
	const writeEdit: CodeEditWriter = (change, ctx) => writeComputedEdit(files, change.uri, change.before, change.after, ctx);
	const codeTools = (host: ICodeIntelHost, index: ICodeNavIndex | undefined) => createCodeTools(host, services.root, index, writeEdit);
	const diagnosticsHost = (host: ICodeIntelHost): ICodeIntelHost => {
		const rules = codeRules();
		return rules ? confineCodeIntel(host, undefined, rules).host : host;
	};
	return [
		// With language servers, writes answer with the file's errors (no extra diagnostics turn).
		...createFileTools(files).map(tool => codeIntel && (tool.name === 'edit_file' || tool.name === 'write_file') ? withEditDiagnostics(tool, () => diagnosticsHost(codeIntel), services.root) : tool),
		...createSearchTools(services.search, services.root, () => {
			const confined = sandbox();
			return confined ? { readRefusal: path => confined.refusal(URI.file(path), 'read') } : undefined;
		}),
		...(codeIntel ? codeTools(codeIntel, nav).map((tool): IVoltTool => ({
			...tool,
			execute: (args, ctx) => {
				const rules = codeRules();
				if (!rules) {
					return tool.execute(args, ctx);
				}
				const confined = confineCodeIntel(codeIntel, nav, rules);
				const same = codeTools(confined.host, confined.nav).find(candidate => candidate.name === tool.name);
				return same ? same.execute(args, ctx) : Promise.resolve({ callId: '', name: tool.name, kind: tool.kind, text: `${tool.name} is not available in this sandboxed chat.`, isError: true });
			},
		})) : []),
		...createShellTools({ stdio: services.stdio, root: services.root, spillDir: services.spillDir, onLog: services.onLog, hostTools: services.hostTools, rtk: services.rtk, rtkExclusions: services.rtkExclusions, exec: services.exec }),
		...createTerminalTools(services.hostTools),
		...createIdeTools(services.hostTools),
		...createGitTools(services.stdio, services.root, services.exec),
		...createWebTools(services.requestService),
		...createBrowserTools(services.hostTools),
		...createMetaTools(services.meta),
	];
}
