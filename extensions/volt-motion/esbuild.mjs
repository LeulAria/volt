/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//@ts-check

// Puts what the motion server hands to a page into `dist`: the kit as it is written (agents read it),
// Three.js with the add-ons a scene uses, the MP4 writer and the fonts. Nothing is bundled into a film,
// so a page names plain modules ('three', 'volt/stage.js') and works offline.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const root = import.meta.dirname;
const modules = path.join(root, 'node_modules');
const outputRoot = process.argv.indexOf('--outputRoot');
const outDir = path.join(outputRoot >= 0 ? process.argv[outputRoot + 1] : root, 'dist');

/** The add-on folders a scene may import; the rest (editors, node graphs, sample files) stays out. */
const ADDONS = ['animation', 'controls', 'curves', 'environments', 'geometries', 'lights', 'lines', 'loaders', 'math', 'modifiers', 'objects', 'postprocessing', 'renderers', 'shaders', 'utils', 'libs/fflate.module.js', 'libs/meshopt_decoder.module.js', 'libs/tween.module.js', 'libs/lil-gui.module.min.js', 'textures', 'capabilities', 'csm', 'misc'];

/** Family, file, weights and style of each font. */
const FONTS = [
	['Inter', '@fontsource-variable/inter', 'inter', 'standard', '100 900'],
	['Inter Tight', '@fontsource-variable/inter-tight', 'inter-tight', 'wght', '100 900'],
	['Archivo', '@fontsource-variable/archivo', 'archivo', 'standard', '100 900', '62% 125%'],
	['Bricolage Grotesque', '@fontsource-variable/bricolage-grotesque', 'bricolage-grotesque', 'standard', '200 800', '75% 100%'],
	['Geist Mono', '@fontsource-variable/geist-mono', 'geist-mono', 'wght', '100 900'],
	['Anton', '@fontsource/anton', 'anton', '400', '400'],
	['Instrument Serif', '@fontsource/instrument-serif', 'instrument-serif', '400', '400'],
];

const banner = '/*---------------------------------------------------------------------------------------------\n *  Copyright (c) Volt ADK. All rights reserved.\n *  Licensed under the MIT License. See License.txt in the project root for license information.\n *--------------------------------------------------------------------------------------------*/\n';

async function build() {
	fs.rmSync(outDir, { recursive: true, force: true });
	fs.mkdirSync(path.join(outDir, 'fonts'), { recursive: true });
	fs.cpSync(path.join(root, 'kit'), path.join(outDir, 'kit'), { recursive: true });

	const three = path.join(modules, 'three');
	for (const name of ['three.core.js', 'three.module.js']) {
		const { code } = await esbuild.transform(fs.readFileSync(path.join(three, 'build', name), 'utf8'), { minify: true, format: 'esm', legalComments: 'inline' });
		fs.mkdirSync(path.join(outDir, 'three'), { recursive: true });
		fs.writeFileSync(path.join(outDir, 'three', name), code);
	}
	for (const name of ADDONS) {
		const from = path.join(three, 'examples', 'jsm', name);
		if (fs.existsSync(from)) { fs.cpSync(from, path.join(outDir, 'three', 'addons', name), { recursive: true }); }
	}
	// reveal.js as it ships: decks import it from here and need no network.
	fs.mkdirSync(path.join(outDir, 'reveal'), { recursive: true });
	for (const name of ['reveal.mjs', 'reveal.css', 'reset.css']) {
		fs.copyFileSync(path.join(modules, 'reveal.js', 'dist', name), path.join(outDir, 'reveal', name));
	}
	for (const name of ['notes', 'highlight', 'math', 'zoom', 'search']) {
		fs.copyFileSync(path.join(modules, 'reveal.js', 'dist', 'plugin', `${name}.mjs`), path.join(outDir, 'reveal', `${name}.mjs`));
	}
	await esbuild.build({ entryPoints: [path.join(modules, 'mp4-muxer', 'build', 'mp4-muxer.mjs')], bundle: true, minify: true, format: 'esm', outfile: path.join(outDir, 'kit', 'mp4.js') });

	// Babylon.js whole, for scenes written against it: import * as BABYLON from 'babylon'.
	fs.mkdirSync(path.join(outDir, 'babylon'), { recursive: true });
	fs.writeFileSync(path.join(outDir, 'babylon', 'entry.mjs'), 'export * from \'@babylonjs/core\';\n');
	await esbuild.build({ entryPoints: [path.join(outDir, 'babylon', 'entry.mjs')], bundle: true, minify: true, format: 'esm', outfile: path.join(outDir, 'babylon', 'babylon.js'), logLevel: 'error', nodePaths: [modules], absWorkingDir: root });
	fs.rmSync(path.join(outDir, 'babylon', 'entry.mjs'));

	// The path tracer, on the same Three.js the page has.
	await esbuild.build({
		entryPoints: [path.join(modules, 'three-gpu-pathtracer', 'src', 'index.js')], bundle: true, minify: true, format: 'esm', outfile: path.join(outDir, 'kit', 'pathtracer.js'), logLevel: 'error',
		plugins: [{ name: 'three', setup(build) {
			build.onResolve({ filter: /^three(\/|$)/ }, args => ({ path: args.path.replace('three/examples/jsm/', 'three/addons/'), external: true }));
		} }],
	});
	// The player's lists: VS Code's own list and tree widgets, from this repository.
	await esbuild.build({
		entryPoints: [path.join(root, 'list.ts')], bundle: true, minify: true, format: 'esm', outfile: path.join(outDir, 'kit', 'list.js'), logLevel: 'error',
		tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
	});
	// Every Lucide icon as its shapes, by the name on lucide.dev.
	const { icons } = await import('lucide');
	const shapes = Object.fromEntries(Object.entries(icons).map(([name, nodes]) => [name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase(), nodes.map(([tag, attributes]) => `<${tag} ${Object.entries(attributes).filter(([key]) => key !== 'key').map(([key, value]) => `${key}="${value}"`).join(' ')}/>`).join('')]));
	fs.writeFileSync(path.join(outDir, 'kit', 'icons.js'), `${banner}\nexport const shapes = ${JSON.stringify(shapes)};\n`);

	let css = banner;
	for (const [family, pkg, file, axes, weights, stretch] of FONTS) {
		const folder = path.join(modules, pkg, 'files');
		for (const subset of ['latin-ext', 'latin']) {
			for (const style of ['normal', 'italic']) {
				const name = `${file}-${subset}-${axes}-${style}.woff2`;
				if (!fs.existsSync(path.join(folder, name))) { continue; }
				fs.copyFileSync(path.join(folder, name), path.join(outDir, 'fonts', name));
				const range = subset === 'latin' ? 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' : 'U+0100-02BA,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
				css += `@font-face{font-family:'${family}';font-style:${style};font-weight:${weights};${stretch ? `font-stretch:${stretch};` : ''}src:url('./${name}') format('woff2');unicode-range:${range}}\n`;
			}
		}
	}
	fs.writeFileSync(path.join(outDir, 'fonts', 'fonts.css'), css);
	// The film player's editor draws VS Code's own icons: the codicon font Volt ships.
	fs.copyFileSync(path.join(root, '..', '..', 'src', 'vs', 'base', 'browser', 'ui', 'codicons', 'codicon', 'codicon.ttf'), path.join(outDir, 'fonts', 'codicon.ttf'));

	const notices = [['three', 'MIT'], ['reveal.js', 'MIT'], ['@babylonjs/core', 'Apache-2.0'], ['mp4-muxer', 'MIT'], ['three-gpu-pathtracer', 'MIT'], ['three-mesh-bvh', 'MIT'], ['lucide', 'ISC'], ...FONTS.map(font => [font[1], 'OFL-1.1'])].map(([name, license]) => {
		const folder = path.join(modules, name);
		const text = fs.readdirSync(folder).find(file => /^licen[cs]e/i.test(file));
		return `${name} (${license})\n\n${text ? fs.readFileSync(path.join(folder, text), 'utf8').trim() : ''}\n`;
	});
	fs.writeFileSync(path.join(outDir, 'ThirdPartyNotices.txt'), notices.join('\n---\n\n'));
}

await build();
if (process.argv.includes('--watch')) {
	fs.watch(path.join(root, 'kit'), () => fs.cpSync(path.join(root, 'kit'), path.join(outDir, 'kit'), { recursive: true }));
}
