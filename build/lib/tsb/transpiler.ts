/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import esbuild from 'esbuild';
import ts from 'typescript';
import threads from 'node:worker_threads';
import path from 'node:path';
import Vinyl from 'vinyl';
import { cpus } from 'node:os';
import { getTargetStringFromTsConfig } from '../tsconfigUtils.ts';

interface TranspileReq {
	readonly tsSrcs: string[];
	readonly options: ts.TranspileOptions;
}

interface TranspileRes {
	readonly jsSrcs: string[];
	readonly diagnostics: ts.Diagnostic[][];
}

function transpile(tsSrc: string, options: ts.TranspileOptions): { jsSrc: string; diag: ts.Diagnostic[] } {

	const isAmd = /\n(import|export)/m.test(tsSrc);
	if (!isAmd && options.compilerOptions?.module === ts.ModuleKind.AMD) {
		// enforce NONE module-system for not-amd cases
		options = { ...options, ...{ compilerOptions: { ...options.compilerOptions, module: ts.ModuleKind.None } } };
	}
	const out = ts.transpileModule(tsSrc, options);
	return {
		jsSrc: out.outputText,
		diag: out.diagnostics ?? []
	};
}

if (!threads.isMainThread) {
	// WORKER
	threads.parentPort?.addListener('message', (req: TranspileReq) => {
		const res: TranspileRes = {
			jsSrcs: [],
			diagnostics: []
		};
		for (const tsSrc of req.tsSrcs) {
			const out = transpile(tsSrc, req.options);
			res.jsSrcs.push(out.jsSrc);
			res.diagnostics.push(out.diag);
		}
		threads.parentPort!.postMessage(res);
	});
}

class OutputFileNameOracle {

	readonly getOutputFileName: (name: string) => string;

	constructor(cmdLine: ts.ParsedCommandLine, configFilePath: string) {
		// very complicated logic to re-use TS internal functions to know the output path
		// given a TS input path and its config
		type InternalTsApi = typeof ts & {
			normalizePath(path: string): string;
			getOutputFileNames(commandLine: ts.ParsedCommandLine, inputFileName: string, ignoreCase: boolean): readonly string[];
		};
		this.getOutputFileName = (file) => {
			try {

				// windows: path-sep normalizing
				file = (ts as InternalTsApi).normalizePath(file);

				if (!cmdLine.options.configFilePath) {
					// this is needed for the INTERNAL getOutputFileNames-call below...
					cmdLine.options.configFilePath = configFilePath;
				}
				const isDts = file.endsWith('.d.ts');
				if (isDts) {
					file = file.slice(0, -5) + '.ts';
					cmdLine.fileNames.push(file);
				}
				const outfile = (ts as InternalTsApi).getOutputFileNames(cmdLine, file, true)[0];
				if (isDts) {
					cmdLine.fileNames.pop();
				}
				return outfile;

			} catch (err) {
				console.error(file, cmdLine.fileNames);
				console.error(err);
				throw err;
			}
		};
	}
}

class TranspileWorker {

	private static pool = 1;

	readonly id = TranspileWorker.pool++;

	private _worker = new threads.Worker(import.meta.filename);
	private _pending?: [resolve: Function, reject: Function, file: Vinyl[], options: ts.TranspileOptions, t1: number];
	private _durations: number[] = [];

	constructor(outFileFn: (fileName: string) => string) {

		this._worker.addListener('message', (res: TranspileRes) => {
			if (!this._pending) {
				console.error('RECEIVING data WITHOUT request');
				return;
			}

			const [resolve, reject, files, options, t1] = this._pending;

			const outFiles: Vinyl[] = [];
			const diag: ts.Diagnostic[] = [];

			for (let i = 0; i < res.jsSrcs.length; i++) {
				// inputs and outputs are aligned across the arrays
				const file = files[i];
				const jsSrc = res.jsSrcs[i];
				const diag = res.diagnostics[i];

				if (diag.length > 0) {
					diag.push(...diag);
					continue;
				}
				const SuffixTypes = {
					Dts: 5,
					Ts: 3,
					Unknown: 0
				} as const;
				const suffixLen = file.path.endsWith('.d.ts') ? SuffixTypes.Dts
					: file.path.endsWith('.ts') ? SuffixTypes.Ts
						: SuffixTypes.Unknown;

				// check if output of a DTS-files isn't just "empty" and iff so
				// skip this file
				if (suffixLen === SuffixTypes.Dts && _isDefaultEmpty(jsSrc)) {
					continue;
				}

				const outBase = options.compilerOptions?.outDir ?? file.base;
				const outPath = outFileFn(file.path);

				outFiles.push(new Vinyl({
					path: outPath,
					base: outBase,
					contents: Buffer.from(jsSrc),
				}));
			}

			this._pending = undefined;
			this._durations.push(Date.now() - t1);

			if (diag.length > 0) {
				reject(diag);
			} else {
				resolve(outFiles);
			}
		});
	}

	terminate() {
		// console.log(`Worker#${this.id} ENDS after ${this._durations.length} jobs (total: ${this._durations.reduce((p, c) => p + c, 0)}, avg: ${this._durations.reduce((p, c) => p + c, 0) / this._durations.length})`);
		this._worker.terminate();
	}

	get isBusy() {
		return this._pending !== undefined;
	}

	next(files: Vinyl[], options: ts.TranspileOptions) {
		if (this._pending !== undefined) {
			throw new Error('BUSY');
		}
		return new Promise<Vinyl[]>((resolve, reject) => {
			this._pending = [resolve, reject, files, options, Date.now()];
			const req: TranspileReq = {
				options,
				tsSrcs: files.map(file => String(file.contents))
			};
			this._worker.postMessage(req);
		});
	}
}

export interface ITranspiler {
	onOutfile?: (file: Vinyl) => void;
	join(): Promise<void>;
	transpile(file: Vinyl): void;
}

export class TscTranspiler implements ITranspiler {

	static P = Math.floor(cpus().length * .5);

	private readonly _outputFileNames: OutputFileNameOracle;


	public onOutfile?: (file: Vinyl) => void;

	private _workerPool: TranspileWorker[] = [];
	private _queue: Vinyl[] = [];
	private _allJobs: Promise<unknown>[] = [];

	private readonly _logFn: (topic: string, message: string) => void;
	private readonly _onError: (err: any) => void;
	private readonly _cmdLine: ts.ParsedCommandLine;

	constructor(
		logFn: (topic: string, message: string) => void,
		onError: (err: any) => void,
		configFilePath: string,
		cmdLine: ts.ParsedCommandLine
	) {
		this._logFn = logFn;
		this._onError = onError;
		this._cmdLine = cmdLine;
		this._logFn('Transpile', `will use ${TscTranspiler.P} transpile worker`);
		this._outputFileNames = new OutputFileNameOracle(this._cmdLine, configFilePath);
	}

	async join() {
		// wait for all penindg jobs
		this._consumeQueue();
		await Promise.allSettled(this._allJobs);
		this._allJobs.length = 0;

		// terminate all worker
		this._workerPool.forEach(w => w.terminate());
		this._workerPool.length = 0;
	}


	transpile(file: Vinyl) {

		if (this._cmdLine.options.noEmit) {
			// not doing ANYTHING here
			return;
		}

		const newLen = this._queue.push(file);
		if (newLen > TscTranspiler.P ** 2) {
			this._consumeQueue();
		}
	}

	private _consumeQueue(): void {

		if (this._queue.length === 0) {
			// no work...
			return;
		}

		// kinda LAZYily create workers
		if (this._workerPool.length === 0) {
			for (let i = 0; i < TscTranspiler.P; i++) {
				this._workerPool.push(new TranspileWorker(file => this._outputFileNames.getOutputFileName(file)));
			}
		}

		const freeWorker = this._workerPool.filter(w => !w.isBusy);
		if (freeWorker.length === 0) {
			// OK, they will pick up work themselves
			return;
		}

		for (const worker of freeWorker) {
			if (this._queue.length === 0) {
				break;
			}

			const job = new Promise(resolve => {

				const consume = () => {
					const files = this._queue.splice(0, TscTranspiler.P);
					if (files.length === 0) {
						// DONE
						resolve(undefined);
						return;
					}
					// work on the NEXT file
					// const [inFile, outFn] = req;
					worker.next(files, { compilerOptions: this._cmdLine.options }).then(outFiles => {
						if (this.onOutfile) {
							outFiles.map(this.onOutfile, this);
						}
						consume();
					}).catch(err => {
						this._onError(err);
					});
				};

				consume();
			});

			this._allJobs.push(job);
		}
	}
}

export class ESBuildTranspiler implements ITranspiler {

	private readonly _outputFileNames: OutputFileNameOracle;
	private _jobs: Promise<any>[] = [];

	onOutfile?: ((file: Vinyl) => void) | undefined;

	private readonly _transformOpts: esbuild.TransformOptions;
	private readonly _logFn: (topic: string, message: string) => void;
	private readonly _onError: (err: any) => void;
	private readonly _cmdLine: ts.ParsedCommandLine;
	private readonly _isExtension: boolean;

	constructor(
		logFn: (topic: string, message: string) => void,
		onError: (err: any) => void,
		configFilePath: string,
		cmdLine: ts.ParsedCommandLine
	) {
		this._logFn = logFn;
		this._onError = onError;
		this._cmdLine = cmdLine;
		this._logFn('Transpile', `will use ESBuild to transpile source files`);
		this._outputFileNames = new OutputFileNameOracle(this._cmdLine, configFilePath);

		// Determine whether this project is a built-in extension by looking for an `extensions`
		// path *segment* (not a substring, so a checkout/worktree folder whose name merely contains
		// "extensions" is not mistaken for the `extensions/` directory).
		this._isExtension = configFilePath.split(path.sep).includes('extensions');

		const target = getTargetStringFromTsConfig(configFilePath);

		this._transformOpts = {
			target: [target],
			platform: this._isExtension ? 'node' : undefined,
			loader: 'ts',
			sourcemap: 'inline',
			tsconfigRaw: JSON.stringify({
				compilerOptions: {
					...this._cmdLine.options,
				}
			}),
			supported: {
				'class-static-blocks': false, // SEE https://github.com/evanw/esbuild/issues/3823,
				'class-field': !this._isExtension
			}
		};
	}

	async join(): Promise<void> {
		const jobs = this._jobs.slice();
		this._jobs.length = 0;
		await Promise.allSettled(jobs);
	}

	transpile(file: Vinyl): void {
		if (!(file.contents instanceof Buffer)) {
			throw Error('file.contents must be a Buffer');
		}
		const t1 = Date.now();
		const format = this.getModuleFormat(file.path);
		const nodeModules = this._cmdLine.options.module === ts.ModuleKind.Node16 || this._cmdLine.options.module === ts.ModuleKind.NodeNext;
		this._jobs.push(esbuild.transform(file.contents, {
			...this._transformOpts,
			format,
			supported: { ...this._transformOpts.supported, 'dynamic-import': format !== 'cjs' || nodeModules },
			sourcefile: file.path,
		}).then(result => {

			// check if output of a DTS-files isn't just "empty" and iff so
			// skip this file
			if (file.path.endsWith('.d.ts') && _isDefaultEmpty(result.code)) {
				return;
			}

			const outBase = this._cmdLine.options.outDir ?? file.base;
			const outPath = this._outputFileNames.getOutputFileName(file.path);

			this.onOutfile!(new Vinyl({
				path: outPath,
				base: outBase,
				contents: Buffer.from(result.code),
			}));

			this._logFn('Transpile', `esbuild took ${Date.now() - t1}ms for ${file.path}`);

		}).catch(err => {
			this._onError(err);
		}));
	}

	private getModuleFormat(filePath: string): 'cjs' | 'esm' {
		if (!this._isExtension) {
			return 'esm';
		}
		if (filePath.endsWith('.mts')) {
			return 'esm';
		}
		if (filePath.endsWith('.cts')) {
			return 'cjs';
		}
		const moduleKind = this._cmdLine.options.module ?? ts.ModuleKind.CommonJS;
		if (moduleKind === ts.ModuleKind.Node16 || moduleKind === ts.ModuleKind.NodeNext) {
			return ts.getImpliedNodeFormatForFile(filePath, undefined, ts.sys, this._cmdLine.options) === ts.ModuleKind.CommonJS ? 'cjs' : 'esm';
		}
		return moduleKind === ts.ModuleKind.CommonJS ? 'cjs' : 'esm';
	}
}

type OxcModule = typeof import('oxc-transform');
type RolldownUtils = typeof import('rolldown/utils');

let oxcModule: Promise<OxcModule> | undefined;
let rolldownUtils: Promise<RolldownUtils> | undefined;

function loadOxc(): Promise<OxcModule> {
	return oxcModule ??= import('oxc-transform');
}

function loadRolldownUtils(): Promise<RolldownUtils> {
	return rolldownUtils ??= import('rolldown/utils');
}

function inlineSourcemap(code: string, map: { mappings?: string } | undefined): string {
	if (!map?.mappings) {
		return code;
	}
	const encoded = Buffer.from(JSON.stringify(map)).toString('base64');
	return `${code}\n//# sourceMappingURL=data:application/json;base64,${encoded}`;
}

// Oxc's legacy decorator transform imports helpers from `@oxc-project/runtime`.
// Workbench modules are native ESM, so that bare specifier never resolves.
// Bodies match TypeScript's `__decorate`, `__param`, and `__metadata` emit helpers.
const oxcRuntimeHelperBodies: Record<string, (localName: string) => string> = {
	decorate(localName: string): string {
		return [
			`function ${localName}(decorators, target, key, desc) {`,
			`\tvar c = arguments.length, r = c < 3 ? target : desc === null ? (desc = Object.getOwnPropertyDescriptor(target, key)) : desc, d;`,
			`\tif (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);`,
			`\telse for (var i = decorators.length - 1; i >= 0; i--) if ((d = decorators[i])) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;`,
			`\treturn c > 3 && r && Object.defineProperty(target, key, r), r;`,
			`}`,
		].join('\n');
	},
	decorateParam(localName: string): string {
		return `function ${localName}(paramIndex, decorator) {\n\treturn function (target, key) { decorator(target, key, paramIndex); };\n}`;
	},
	decorateMetadata(localName: string): string {
		return `function ${localName}(k, v) {\n\tif (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);\n}`;
	},
};

export function inlineOxcRuntimeHelpers(code: string): string {
	const bodies: string[] = [];
	const rewritten = code.replace(/^[ \t]*import\s+([A-Za-z_$][\w$]*)\s+from\s+["']@oxc-project\/runtime\/helpers\/([A-Za-z0-9_]+)["'];?[ \t]*\r?$/gm, (_match, localName: string, helperName: string) => {
		const createBody = oxcRuntimeHelperBodies[helperName];
		if (!createBody) {
			throw new Error(`Oxc emitted unsupported runtime helper "@oxc-project/runtime/helpers/${helperName}".`);
		}
		bodies.push(createBody(localName));
		return '';
	});
	if (rewritten.includes('@oxc-project/runtime/')) {
		throw new Error('Oxc emitted a @oxc-project/runtime import that could not be inlined.');
	}
	if (bodies.length === 0) {
		return code;
	}
	return `${rewritten}\n${bodies.join('\n')}\n`;
}

export class OxcTranspiler implements ITranspiler {

	private readonly _logFn: (topic: string, message: string) => void;
	private readonly _onError: (err: any) => void;
	private readonly _cmdLine: ts.ParsedCommandLine;
	private readonly _outputFileNames: OutputFileNameOracle;
	private readonly _jobs: Promise<unknown>[] = [];
	private readonly _isExtension: boolean;

	onOutfile?: ((file: Vinyl) => void) | undefined;

	constructor(
		logFn: (topic: string, message: string) => void,
		onError: (err: any) => void,
		configFilePath: string,
		cmdLine: ts.ParsedCommandLine
	) {
		this._logFn = logFn;
		this._onError = onError;
		this._cmdLine = cmdLine;
		logFn('Transpile', `will use Oxc to transpile source files`);
		this._outputFileNames = new OutputFileNameOracle(cmdLine, configFilePath);
		this._isExtension = configFilePath.includes('extensions');
	}

	async join(): Promise<void> {
		const jobs = this._jobs.slice();
		this._jobs.length = 0;
		await Promise.allSettled(jobs);
	}

	transpile(file: Vinyl): void {
		if (!(file.contents instanceof Buffer)) {
			throw Error('file.contents must be a Buffer');
		}
		const t1 = Date.now();
		const source = file.contents.toString('utf8');
		this._jobs.push(loadOxc().then(({ transformSync }) => {
			const result = transformSync(file.path, source, {
				lang: file.path.endsWith('.tsx') ? 'tsx' : file.path.endsWith('.d.ts') ? 'dts' : 'ts',
				sourceType: this._isExtension ? 'commonjs' : 'module',
				sourcemap: true,
				target: 'es2022',
				decorator: { legacy: true },
				typescript: {
					onlyRemoveTypeImports: false,
					removeClassFieldsWithoutInitializer: true,
					optimizeConstEnums: false,
				},
				assumptions: {
					setPublicClassFields: true,
				},
			});
			const fatal = result.errors.filter(error => error.severity === 'Error');
			if (fatal.length > 0 && !result.code) {
				throw new Error(fatal.map(error => error.message).join('\n'));
			}
			if (file.path.endsWith('.d.ts') && _isDefaultEmpty(result.code)) {
				return;
			}
			const outBase = this._cmdLine.options.outDir ?? file.base;
			const outPath = this._outputFileNames.getOutputFileName(file.path);
			this.onOutfile!(new Vinyl({
				path: outPath,
				base: outBase,
				contents: Buffer.from(inlineSourcemap(inlineOxcRuntimeHelpers(result.code), result.map)),
			}));
			this._logFn('Transpile', `oxc took ${Date.now() - t1}ms for ${file.path}`);
		}).catch(err => {
			this._onError(err);
		}));
	}
}

export class RolldownTranspiler implements ITranspiler {

	private readonly _logFn: (topic: string, message: string) => void;
	private readonly _onError: (err: any) => void;
	private readonly _cmdLine: ts.ParsedCommandLine;
	private readonly _outputFileNames: OutputFileNameOracle;
	private readonly _jobs: Promise<unknown>[] = [];
	private readonly _isExtension: boolean;
	private readonly _configFilePath: string;

	onOutfile?: ((file: Vinyl) => void) | undefined;

	constructor(
		logFn: (topic: string, message: string) => void,
		onError: (err: any) => void,
		configFilePath: string,
		cmdLine: ts.ParsedCommandLine
	) {
		this._logFn = logFn;
		this._onError = onError;
		this._cmdLine = cmdLine;
		logFn('Transpile', `will use Rolldown/Oxc to transpile source files`);
		this._outputFileNames = new OutputFileNameOracle(cmdLine, configFilePath);
		this._isExtension = configFilePath.includes('extensions');
		this._configFilePath = configFilePath;
	}

	async join(): Promise<void> {
		const jobs = this._jobs.slice();
		this._jobs.length = 0;
		await Promise.allSettled(jobs);
	}

	transpile(file: Vinyl): void {
		if (!(file.contents instanceof Buffer)) {
			throw Error('file.contents must be a Buffer');
		}
		const t1 = Date.now();
		const source = file.contents.toString('utf8');
		this._jobs.push(loadRolldownUtils().then(({ transformSync }) => {
			const result = transformSync(file.path, source, {
				sourcemap: true,
				tsconfig: this._configFilePath,
				target: 'es2022',
				sourceType: this._isExtension ? 'commonjs' : 'module',
			} as Parameters<RolldownUtils['transformSync']>[2]);
			if (result.errors?.length && !result.code) {
				throw new Error(result.errors.map((error: { message?: string } | string) => typeof error === 'string' ? error : error.message ?? String(error)).join('\n'));
			}
			if (file.path.endsWith('.d.ts') && _isDefaultEmpty(result.code)) {
				return;
			}
			const outBase = this._cmdLine.options.outDir ?? file.base;
			const outPath = this._outputFileNames.getOutputFileName(file.path);
			this.onOutfile!(new Vinyl({
				path: outPath,
				base: outBase,
				contents: Buffer.from(inlineSourcemap(result.code, result.map)),
			}));
			this._logFn('Transpile', `rolldown took ${Date.now() - t1}ms for ${file.path}`);
		}).catch(err => {
			this._onError(err);
		}));
	}
}

function _isDefaultEmpty(src: string): boolean {
	return src
		.replace('"use strict";', '')
		.replace(/\/\/# sourceMappingURL.*^/, '')
		.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1')
		.trim().length === 0;
}
