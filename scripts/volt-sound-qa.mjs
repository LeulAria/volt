/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Renders Volt's agent soundscapes offline and measures them: every scene, every soundscape, a
// change of soundscape and a scripted working session, through the same performer and mixer the app
// plays with. Writes MP3 samples, a spectrogram of each and report.json; exits 1 when a mix fails.
//
//   node scripts/volt-sound-qa.mjs [--out <compiled out folder>] [--to <folder>] [--seconds 180] [--only <name>] [--no-samples] [--wav]

import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;

if (!process.versions.electron) {
	const name = JSON.parse(fs.readFileSync(path.join(root, 'product.json'), 'utf8')).nameLong;
	const binary = process.platform === 'darwin' ? `${name}.app/Contents/MacOS/Electron` : process.platform === 'win32' ? `${name}.exe` : JSON.parse(fs.readFileSync(path.join(root, 'product.json'), 'utf8')).applicationName;
	const { ELECTRON_RUN_AS_NODE: _asNode, ...env } = process.env;
	const run = spawnSync(path.join(root, '.build', 'electron', binary), [fileURLToPath(import.meta.url), ...args], { stdio: 'inherit', env });
	process.exit(run.status ?? 1);
}

const { app, BrowserWindow } = await import('electron');
const out = path.resolve(option('--out', path.join(root, 'out')));
const to = path.resolve(option('--to', path.join(root, '.build', 'sound-samples')));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'volt-sound-qa-'));
app.setPath('userData', work);
fs.mkdirSync(to, { recursive: true });

/** Runs in the page: `modules` is the compiled voltSound folder. */
async function measure({ modules, to, seconds, only, samples }) {
	const fs = require('fs'), path = require('path');
	const load = file => import(`${modules}/${file}`);
	const [{ renderSound, sceneTarget, encodeWav }, { judge, spectra }, { createDirector, direct, advance, soundTarget, SOUND_SCENES }, { SOUNDSCAPES, soundscape, SOUND_IDENTITY }] = await Promise.all([
		load('browser/soundRender.js'), load('common/soundAnalysis.js'), load('common/soundDirector.js'), load('common/soundIdentity.js'),
	]);
	const { target } = SOUND_IDENTITY.loudness;

	const jobs = [
		...SOUND_SCENES.map((scene, i) => ({ name: `scene-${scene}`, seconds, scape: soundscape('daylight'), seed: 100 + i, target: () => sceneTarget(scene), limits: { integrated: [target - 5, target + 2] } })),
		...SOUNDSCAPES.map((scape, i) => ({ name: `soundscape-${scape.id}`, seconds, scape, seed: 200 + i, target: at => sceneTarget(['thinking', 'exploring', 'writing', 'executing'][Math.floor(at / 45) % 4]), limits: { integrated: [target - 5, target + 2] } })),
		{
			name: 'crossing-soundscapes', seconds: Math.max(150, seconds), scape: SOUNDSCAPES[0], seed: 301, target: () => sceneTarget('writing'), limits: { integrated: [target - 5, target + 2] },
			before: (at, performer) => { if (at && at % 30 === 0) { performer.setSoundscape(SOUNDSCAPES[(at / 30) % SOUNDSCAPES.length]); } },
		},
		session(),
	].filter(job => !only || job.name.includes(only));

	/** Twenty minutes of work told in five: two chats, subagents, an approval, a failure, an end. */
	function session() {
		let state = createDirector(0), next = 0;
		const due = [];
		const at = (time, session, kind, more) => ({ id: `${session}:${kind}:${time}`, at: time * 1000, session, kind, ...more });
		const tool = (time, long, session, activity, error) => [{ id: `${session}:${time}:start`, at: time * 1000, session, kind: 'tool.start', activity }, { id: `${session}:${time}:${error ? 'error' : 'end'}`, at: (time + long) * 1000, session, kind: error ? 'tool.error' : 'tool.end' }];
		const feed = [
			at(12, 'a', 'turn.start'), at(13, 'a', 'activity', { activity: 'think' }),
			...[22, 25, 27, 30, 33, 38, 41].flatMap(t => tool(t, 1.5, 'a', 'explore')), at(45, 'a', 'activity', { activity: 'write' }),
			...[48, 56, 63, 70].flatMap(t => tool(t, 4, 'a', 'write')), ...tool(80, 14, 'a', 'execute'), at(96, 'a', 'approval.ask'), at(110, 'a', 'approval.done'),
			...tool(112, 20, 'a', 'execute'), at(120, 'b', 'turn.start'), at(124, 'c', 'turn.start', { parent: 'b' }), at(126, 'd', 'turn.start', { parent: 'b' }),
			...[128, 134, 140, 150].flatMap(t => [...tool(t, 3, 'c', 'browse'), ...tool(t + 1, 4, 'd', 'write')]), at(165, 'c', 'turn.done', { parent: 'b' }), at(170, 'd', 'turn.done', { parent: 'b' }),
			at(180, 'a', 'turn.done'), ...[186, 189, 192].flatMap(t => tool(t, 2, 'b', 'execute', true)), at(205, 'b', 'turn.failed'),
			at(240, 'a', 'turn.start'), ...[243, 247, 252, 258].flatMap(t => tool(t, 3, 'a', 'write')), at(270, 'a', 'turn.done'),
		].sort((x, y) => x.at - y.at);
		return {
			name: 'session', seconds: 320, scape: soundscape('daylight'), seed: 401, limits: {}, log: [],
			target(time) {
				while (next < feed.length && feed[next].at <= time * 1000) { state = direct(state, feed[next++]); }
				const step = advance(state, time * 1000);
				if (step.state.scene !== state.scene || step.cue) { this.log.push(`${time}s ${step.state.scene}${step.cue ? ` cue:${step.cue.kind}` : ''}`); }
				state = step.state;
				if (step.cue) { due.push(step.cue); }
				return soundTarget(state);
			},
			cues: () => due.splice(0),
		};
	}

	function draw(buffer, clicks) {
		const width = 1400, height = 620, canvas = document.createElement('canvas');
		canvas.width = width; canvas.height = height;
		const g = canvas.getContext('2d'), left = buffer.getChannelData(0), right = buffer.getChannelData(1), rate = buffer.sampleRate;
		g.fillStyle = '#0b0d12'; g.fillRect(0, 0, width, height);
		g.fillStyle = '#7fb4d8';
		for (let x = 0; x < width; x++) {
			let low = 0, high = 0;
			for (let i = Math.floor(x / width * left.length), end = Math.floor((x + 1) / width * left.length); i < end; i++) { low = Math.min(low, left[i], right[i]); high = Math.max(high, left[i], right[i]); }
			g.fillRect(x, 60 - high * 140, 1, Math.max(1, (high - low) * 140));
		}
		const mono = left.map((v, i) => (v + right[i]) / 2), size = 8192, top = 120, tall = height - top, image = g.createImageData(width, tall);
		let column = 0;
		spectra(mono, size, Math.max(1, Math.floor((mono.length - size) / width)), power => {
			if (column >= width) { return; }
			for (let y = 0; y < tall; y++) {
				const f = 30 * Math.pow(16000 / 30, 1 - y / tall), db = 10 * Math.log10(power[Math.round(f * size / rate)] + 1e-14), k = Math.max(0, Math.min(1, (db + 105) / 70)), p = (y * width + column) * 4;
				image.data[p] = 255 * Math.min(1, k * 1.7) * k; image.data[p + 1] = 220 * k * k; image.data[p + 2] = 60 + 150 * Math.sin(k * Math.PI) ; image.data[p + 3] = 255;
			}
			column++;
		});
		g.putImageData(image, 0, top);
		g.fillStyle = '#fff'; g.font = '11px sans-serif';
		for (const f of [60, 250, 800, 2000, 5000, 10000]) { g.fillText(`${f} Hz`, 4, top + tall * (1 - Math.log(f / 30) / Math.log(16000 / 30))); }
		for (let s = 0; s < buffer.duration; s += 30) { g.fillText(`${s} s`, s / buffer.duration * width, height - 4); }
		g.fillStyle = '#ff5050';
		for (const at of clicks) { g.fillRect((at + 4) / buffer.duration * width, 0, 1, 118); }
		return Buffer.from(canvas.toDataURL('image/png').split(',')[1], 'base64');
	}

	const results = [];
	for (const job of jobs) {
		const { buffer, report, took, sections, correction } = await renderSound(job);
		const wrong = judge(report, job.limits);
		results.push({ name: job.name, wrong, report, correction, renderMs: Math.round(took), sections: sections.length, ...(job.log ? { log: job.log } : {}) });
		const f = (v, d = 1) => v.toFixed(d);
		console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${job.name.padEnd(24)} ${f(report.integrated)} LUFS  st ${f(report.shortTermMax)}  tp ${f(report.truePeak)}  clicks ${report.clicks.length}  harsh ${f(report.harshness)}  mono ${f(report.monoLoss)}  low ${f(report.lowCorrelation, 2)}  hiss ${f(report.noiseFloor)}  rep ${f(report.repetition, 2)}  key ${f(report.outOfKey * 100)}%  [${Object.values(report.balance).map(v => f(v, 0)).join(' ')}]  level ${f(correction)}  ${f(took / 1000)}s${wrong.length ? `\n     ${wrong.join('; ')}` : ''}`);
		if (job.log) { console.log(`     ${job.log.join(' | ')}`); }
		if (samples) {
			fs.writeFileSync(path.join(to, `${job.name}.wav`), encodeWav(buffer));
			fs.writeFileSync(path.join(to, `${job.name}.png`), draw(buffer, report.clicks));
		}
	}
	return results;
}

// Not awaited at the top: Electron is ready only once this module has run.
app.whenReady().then(async () => {
	let status = 1;
	try {
		const page = path.join(work, 'qa.html');
		fs.writeFileSync(page, '<!doctype html><title>Volt sound checks</title>');
		const window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, webSecurity: false, backgroundThrottling: false } });
		window.webContents.on('console-message', event => console.log(event.message));
		await window.loadFile(page);
		const settings = { modules: pathToFileURL(path.join(out, 'vs/workbench/contrib/voltSound')).href, to, seconds: Number(option('--seconds', '180')), only: option('--only'), samples: !args.includes('--no-samples') };
		const results = await window.webContents.executeJavaScript(`(${measure})(${JSON.stringify(settings)})`);
		fs.writeFileSync(path.join(to, 'report.json'), JSON.stringify(results, null, '\t'));
		if (settings.samples) {
			for (const { name } of results) {
				try {
					execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(to, `${name}.wav`), '-b:a', '192k', path.join(to, `${name}.mp3`)]);
					if (!args.includes('--wav')) { fs.rmSync(path.join(to, `${name}.wav`)); }
				} catch { /* without ffmpeg the WAV stays */ }
			}
		}
		const failed = results.filter(result => result.wrong.length);
		console.log(failed.length ? `${failed.length} of ${results.length} mixes failed.` : `All ${results.length} mixes pass. Samples in ${path.relative(process.cwd(), to)}.`);
		status = failed.length ? 1 : 0;
	} catch (error) {
		console.error(error);
	}
	fs.rmSync(work, { recursive: true, force: true });
	app.exit(status);
});
