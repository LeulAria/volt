/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//@ts-check

// Bundles the editors the artifact tab loads (src/main.ts) into `dist`: a few files per editor, so a sheet
// never loads the slides' code, with rare features (a pivot dialog, an exporter) in files of their own.
// Rolldown and not esbuild: esbuild splits this engine into hundreds of small files. Also writes `dist/api.json`, the workbook operations agents can
// call with their TypeScript signatures, read from the engine's own type declarations.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { rolldown } from 'rolldown';

const root = import.meta.dirname;
const modules = path.join(root, 'node_modules');
const srcDir = path.join(root, 'src');
const ts = /** @type {typeof import('typescript')} */ (createRequire(path.join(root, '../../package.json'))('typescript'));

/** The engine's worker scripts: it asks for them by name beside the chunk that needs them. */
const workers = fs.readdirSync(path.join(modules, 'ooxml-ui', 'dist')).filter(name => name.endsWith('-worker.js'));

/** `name -> { sig, doc }` for each edit method, and `name -> text` for the types they use. */
function engineApi() {
	const folder = path.join(modules, 'ooxml-core', 'dist', 'xlsx');
	/** @type {Record<string, { sig: string, doc?: string }>} */
	const methods = {};
	/** @type {Record<string, string>} */
	const types = {};
	const visitFile = (/** @type {string} */ file) => {
		const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		for (const node of source.statements) {
			if (ts.isInterfaceDeclaration(node) && node.name.text === 'EditSession') {
				for (const member of node.members) {
					if (ts.isMethodSignature(member)) {
						const name = member.name.getText();
						const doc = ts.getJSDocCommentsAndTags(member).map(part => typeof part.comment === 'string' ? part.comment : '').join(' ').replace(/\s+/g, ' ').trim();
						methods[name] = { sig: member.getText().replace(/import\('[^']+'\)\./g, '').replace(/\s+/g, ' ').replace(/;$/, ''), ...(doc ? { doc } : {}) };
					}
				}
			} else if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && !types[node.name.text]) {
				const text = node.getText().replace(/^export (declare )?/, '').replace(/import\('[^']+'\)\./g, '').replace(/[ \t]+/g, ' ');
				if (text.length < 6000) {
					types[node.name.text] = text;
				}
			}
		}
	};
	const walk = (/** @type {string} */ dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
			if (entry.isDirectory()) {
				walk(path.join(dir, entry.name));
			} else if (entry.name.endsWith('.d.ts')) {
				visitFile(path.join(dir, entry.name));
			}
		}
	};
	walk(folder);
	// Only the types reachable from a method.
	/** @type {Record<string, string>} */
	const used = {};
	const reach = (/** @type {string} */ text) => {
		for (const [name] of text.matchAll(/\b[A-Z]\w+\b/g)) {
			if (types[name] && !used[name]) {
				used[name] = types[name];
				reach(types[name]);
			}
		}
	};
	Object.values(methods).forEach(method => reach(method.sig));
	return { methods, types: used };
}

/**
 * Functions only Google Sheets has are written as Excel's (src/googleFormulas.ts) at the one place every
 * typed, pasted or scripted formula goes through. A new engine version that moved it fails the build.
 */
let patched = 0;
/** @type {import('rolldown').Plugin} */
const googleFormulas = {
	name: 'volt-google-formulas',
	transform: {
		filter: { id: /(ooxml-core|ooxml-ui|pptx-vanilla-viewer)[\\/]dist[\\/].*\.m?js$/, code: /return \{ value: null, formula: text\d*\.slice\(1\) \}/ },
		handler(code, id) {
			patched += /[\\/]xlsx[\\/]/.test(id) ? 1 : 0;
			return { code: code.replace(/return \{ value: null, formula: (text\d*)\.slice\(1\) \}/g, 'return { value: null, formula: globalThis.voltFormula ? globalThis.voltFormula($1.slice(1)) : $1.slice(1) }'), map: null };
		},
	},
};

/**
 * The editors grow their buttons to finger size in a narrow page. Beside a chat the page is narrow and the
 * hand is on a mouse, so those rules keep only their other condition: a touch screen.
 * @type {import('rolldown').Plugin}
 */
const mouseSizes = {
	name: 'volt-mouse-sizes',
	transform: {
		filter: { id: /(ooxml-core|ooxml-ui|pptx-vanilla-viewer)[\\/]dist[\\/].*\.m?js$/, code: /pointer: ?coarse|max-width: 767px/ },
		handler(code) {
			return { code: code.replace(/@media \(pointer: ?coarse\), ?\((?:max-)?width[^)]*\)/g, '@media (pointer: coarse)').replace(/@media \((?:max-)?width[^)]*\), ?\(pointer: ?coarse\)/g, '@media (pointer: coarse)').replace(/@media \(max-width: 767px\)(, \(max-width: 1023px\) and \(max-height: 520px\))?/g, '@media (pointer: coarse) and (max-width: 767px)'), map: null };
		},
	},
};

/** @param {string} outDir */
function postBuild(outDir) {
	if (!patched) {
		throw new Error('The engine reads typed formulas somewhere else now: see googleFormulas in esbuild.mjs.');
	}
	fs.writeFileSync(path.join(outDir, 'api.json'), JSON.stringify(engineApi()));
	fs.copyFileSync(path.join(srcDir, 'main.css'), path.join(outDir, 'main.css'));
	const pdf = path.join(modules, 'pdfjs-dist');
	fs.copyFileSync(path.join(pdf, 'legacy', 'build', 'pdf.worker.min.mjs'), path.join(outDir, 'pdf.worker.js'));
	for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
		fs.cpSync(path.join(pdf, folder), path.join(outDir, folder), { recursive: true });
	}
	// The licences of what was bundled ship with it.
	const licenses = fs.readdirSync(modules, { withFileTypes: true })
		.flatMap(entry => entry.name.startsWith('@') ? fs.readdirSync(path.join(modules, entry.name)).map(name => `${entry.name}/${name}`) : entry.isDirectory() && !entry.name.startsWith('.') ? [entry.name] : [])
		.map(name => {
			const folder = path.join(modules, name);
			const files = fs.readdirSync(folder).filter(file => /^(licen[cs]e|notice|third-party-licenses)/i.test(file) && fs.statSync(path.join(folder, file)).isFile());
			return files.length ? `${'='.repeat(80)}\n${name}\n${'='.repeat(80)}\n${files.map(file => fs.readFileSync(path.join(folder, file), 'utf8').trim()).join('\n\n')}\n` : '';
		});
	fs.writeFileSync(path.join(outDir, 'ThirdPartyNotices.txt'), licenses.filter(Boolean).join('\n'));
}

const outputRoot = process.argv.indexOf('--outputRoot');
const outDir = path.join(outputRoot >= 0 ? process.argv[outputRoot + 1] : root, 'dist');

const EDITORS = ['sheet', 'slides', 'doc', 'pdf', 'tools'];
/** @type {Map<string, Set<string>> | undefined} */
let reached;

/**
 * The file a module goes in: named for the editors that need it to open (`sheet~doc`), so an editor loads
 * nothing it does not use. A module only a dialog or an exporter asks for stays in a file of its own.
 * @param {string} id
 * @param {import('rolldown').ChunkingContext} context
 */
function editorsOf(id, context) {
	if (!reached) {
		reached = new Map();
		for (const name of EDITORS) {
			const queue = [path.join(srcDir, `${name}.ts`)];
			const seen = new Set(queue);
			for (let next = queue.pop(); next; next = queue.pop()) {
				const names = reached.get(next) ?? new Set();
				reached.set(next, names.add(name));
				for (const imported of context.getModuleInfo(next)?.importedIds ?? []) {
					if (!seen.has(imported)) {
						seen.add(imported);
						queue.push(imported);
					}
				}
			}
		}
	}
	const names = reached.get(id);
	return names && !path.dirname(id).startsWith(srcDir) ? [...names].join('~') : null;
}

async function build() {
	patched = 0;
	reached = undefined;
	const bundle = await rolldown({
		input: {
			...Object.fromEntries(['main', 'sheet', 'slides', 'doc', 'pdf', 'compare', 'tools'].map(name => [name, path.join(srcDir, `${name}.ts`)])),
			...Object.fromEntries(workers.map(name => [name.replace(/\.js$/, ''), path.join(modules, 'ooxml-ui', 'dist', name)])),
		},
		platform: 'browser',
		plugins: [googleFormulas, mouseSizes],
		preserveEntrySignatures: 'allow-extension',
		moduleTypes: { '.woff2': 'asset', '.ttf': 'asset' },
		external: [/^(html2canvas|canvg|ai|three|yjs-webrtc|y-webrtc|y-websocket|react|vue|solid-js|node-forge|@napi-rs\/canvas)(\/|$)/, /^node:/],
		transform: { target: 'es2024', define: { 'process.env.NODE_ENV': '"production"' } },
		logLevel: 'silent',
	});
	// A build leaves no file of an earlier one behind.
	fs.rmSync(outDir, { recursive: true, force: true });
	await bundle.write({
		dir: outDir,
		format: 'esm',
		minify: true,
		strictExecutionOrder: true,
		entryFileNames: '[name].js',
		chunkFileNames: '[name]-[hash].js',
		assetFileNames: '[name]-[hash][extname]',
		codeSplitting: {
			includeDependenciesRecursively: false,
			groups: [{ debugName: 'editors', name: (id, context) => editorsOf(id, context) }],
		},
	});
	await bundle.close();
	postBuild(outDir);
}

if (process.argv.includes('--watch')) {
	await build().catch(err => console.error(err));
	const watcher = await import('@parcel/watcher');
	watcher.subscribe(srcDir, () => build().catch(err => console.error(err)));
} else {
	await build().catch(err => {
		console.error(err);
		process.exit(1);
	});
}
