// node switchBench.mjs <port> [--chats N] [--rounds R] [--out file.json]
// Chat switch benchmark on a Volt window: opens the N longest chats in turn (cold), then cycles
// through them R more times (warm). Each switch is timed in the page from the open command to the
// frame that shows the new chat (container sessionId + its transcript rows present), plus long tasks
// during the switch. Prewarm is turned off so no agent process starts.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');

const args = process.argv.slice(2);
const port = Number(args[0]);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const N = Number(opt('chats', '12'));
const R = Number(opt('rounds', '3'));
const out = opt('out', undefined);

const targets = await CDP.List({ port });
const client = await CDP({ port, target: targets.find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable();
const ev = async expression => {
	const r = await client.Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) { throw new Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails)); }
	return r.result.value;
};

// Modules are imported from the page's own code path (a frozen copy of out/ in /tmp/vperf-app).
const ids = await ev(`(async () => {
	const OUT = location.href.replace(/vs\\/code\\/.*$/, 'vs/');
	if (!globalThis.__vtkInst) { return 'grab first'; }
	const { AgentEditor } = await import(OUT + 'workbench/contrib/voltAgent/browser/editor/agentEditor.js');
	AgentEditor.prototype.prewarmAgent = function () { };
	AgentEditor.prototype.prewarmOnIntent = function () { };
	const { IAgentHistoryService } = await import(OUT + 'workbench/services/voltRuntime/common/history/agentHistory.js');
	const history = globalThis.__vtkInst.invokeFunction(a => a.get(IAgentHistoryService));
	globalThis.__bh = history;
	return history.list({}).filter(m => (m.turnCount ?? 0) > 0).sort((a, b) => (b.turnCount ?? 0) - (a.turnCount ?? 0)).slice(0, ${N}).map(m => ({ id: m.id, turns: m.turnCount }));
})()`);
if (!Array.isArray(ids)) { console.error(ids); process.exit(1); }

await ev(`(() => {
	window.__long = [];
	if (!window.__lo) { window.__lo = new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }); window.__lo.observe({ type: 'longtask' }); }
	window.__switch = (id) => new Promise(resolve => {
		const cmd = globalThis.__vtk.commands;
		const t0 = performance.now();
		window.__long = [];
		cmd.executeCommand('workbench.action.voltAgent.openSession', id);
		const check = () => {
			const pane = [...document.querySelectorAll('[data-session-id]')].find(e => e.dataset.sessionId === id && e.getBoundingClientRect().width > 0);
			const turns = pane ? pane.querySelectorAll('.volt-agent-turn').length : 0;
			if (pane && turns > 0) {
				const drawn = performance.now();
				requestAnimationFrame(() => setTimeout(() => {
					const painted = performance.now();
					const long = window.__long.filter(([s]) => s >= t0);
					resolve({ drawn: drawn - t0, painted: painted - t0, turnsDom: turns, nodes: pane.getElementsByTagName('*').length, longCount: long.length, longMax: Math.max(0, ...long.map(l => l[1])), longSum: long.reduce((s, l) => s + l[1], 0) });
				}, 0));
			} else if (performance.now() - t0 > 15000) {
				resolve({ timeout: true, drawn: 15000, painted: 15000 });
			} else {
				requestAnimationFrame(check);
			}
		};
		requestAnimationFrame(check);
	});
	return 'ok';
})()`);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
for (let round = 0; round <= R; round++) {
	for (const { id, turns } of ids) {
		const r = await ev(`window.__switch(${JSON.stringify(id)})`);
		results.push({ round, kind: round === 0 ? 'cold' : 'warm', id, turns, ...r });
		await sleep(400);
	}
}
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]) : null; };
for (const kind of ['cold', 'warm']) {
	const rs = results.filter(r => r.kind === kind && !r.timeout);
	const p = rs.map(r => r.painted);
	console.log(`${kind.padEnd(5)} n=${rs.length} painted p50=${pct(p, .5)} p95=${pct(p, .95)} p99=${pct(p, .99)} max=${pct(p, 1)} | long tasks/switch avg=${(rs.reduce((s, r) => s + r.longCount, 0) / rs.length).toFixed(1)} max=${Math.round(Math.max(...rs.map(r => r.longMax)))} | timeouts=${results.filter(r => r.kind === kind && r.timeout).length}`);
}
if (out) { fs.writeFileSync(out, JSON.stringify({ ids, results }, null, 1)); }
await client.close();
