// node scrollBench.mjs <port> <sessionId> [ticks] [deltaY]: wheel-scrolls the shown chat upward with real input events, 60/s,
// and records frame intervals, long tasks, and how many exchanges got drawn on the way (deferred head)
import { createRequire } from 'node:module';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');
const [port, id, ticksArg, dyArg] = process.argv.slice(2);
const ticks = Number(ticksArg ?? 240), dy = Number(dyArg ?? -120);
const client = await CDP({ port: Number(port), target: (await CDP.List({ port: Number(port) })).find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable();
const ev = async e => { const r = await client.Runtime.evaluate({ expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
await ev(`window.__switch(${JSON.stringify(id)})`);
await new Promise(r => setTimeout(r, 1500));
const box = await ev(`(() => { const pane = [...document.querySelectorAll('[data-session-id]')].find(e => e.dataset.sessionId === ${JSON.stringify(id)} && e.getBoundingClientRect().width > 0); const t = pane.querySelector('.volt-agent-turn'); const sc = t.closest('.monaco-scrollable-element') || t.parentElement; const r = sc.getBoundingClientRect(); window.__sc = sc; return { x: r.x + r.width / 2, y: r.y + r.height / 2, turns: pane.querySelectorAll('.volt-agent-turn').length, nodes: pane.getElementsByTagName('*').length }; })()`);
await ev(`(() => { window.__frames = []; window.__long2 = []; window.__stop = false; let last = performance.now(); const f = now => { window.__frames.push(now - last); last = now; if (!window.__stop) requestAnimationFrame(f); }; requestAnimationFrame(f); window.__lo2?.disconnect(); window.__lo2 = new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long2.push(e.duration); }); window.__lo2.observe({ type: 'longtask' }); return 1; })()`);
await client.Performance.enable(); const m0 = (await client.Performance.getMetrics()).metrics;
await client.Profiler.enable(); await client.Profiler.setSamplingInterval({ interval: 200 }); await client.Profiler.start();
const t0 = Date.now();
for (let i = 0; i < ticks; i++) {
	await client.Input.dispatchMouseEvent({ type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: dy });
	const next = t0 + (i + 1) * (1000 / 60); const wait = next - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
await new Promise(r => setTimeout(r, 300));
const m1 = (await client.Performance.getMetrics()).metrics;
const { profile } = await client.Profiler.stop();
{ const byId = new Map(profile.nodes.map(n => [n.id, n])); const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const counts = new Map(); for (const s of profile.samples) counts.set(s, (counts.get(s) ?? 0) + 1);
const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
const name = n => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/out/vs/').pop()}:${n.callFrame.lineNumber + 1}`;
const self = new Map(), total = new Map();
for (const [id, c] of counts) { const k = name(byId.get(id)); self.set(k, (self.get(k) ?? 0) + c * dt); const seen = new Set(); let cur = id; while (cur !== undefined) { const kk = name(byId.get(cur)); if (!seen.has(kk)) { seen.add(kk); total.set(kk, (total.get(kk) ?? 0) + c * dt); } cur = parent.get(cur); } }
const top = (m, k) => [...m].filter(([x]) => !/^\((root|program|idle)/.test(x)).sort((a, b) => b[1] - a[1]).slice(0, k).map(([x, v]) => `${Math.round(v).toString().padStart(6)}ms  ${x}`).join('\n');
console.log('--- SELF\n' + top(self, 22) + '\n--- TOTAL\n' + top(total, 30)); }
const res = await ev(`(() => { window.__stop = true; const f = window.__frames.slice(2); const s = [...f].sort((a, b) => a - b); const pane = [...document.querySelectorAll('[data-session-id]')].find(e => e.dataset.sessionId === ${JSON.stringify(id)} && e.getBoundingClientRect().width > 0); return { frames: f.length, p50: s[Math.floor(s.length * .5)], p95: s[Math.floor(s.length * .95)], p99: s[Math.floor(s.length * .99)], max: s.at(-1), over16: f.filter(x => x > 17.5).length, over33: f.filter(x => x > 34).length, long: window.__long2.length, longMax: Math.max(0, ...window.__long2), turnsAfter: pane.querySelectorAll('.volt-agent-turn').length, nodesAfter: pane.getElementsByTagName('*').length }; })()`);
const d = k => { const a = m0.find(m => m.name === k)?.value ?? 0, b = m1.find(m => m.name === k)?.value ?? 0; return +(b - a).toFixed(3); };
console.log(JSON.stringify({ before: box, ...res, wallS: (Date.now() - t0) / 1000, scriptS: d('ScriptDuration'), layoutS: d('LayoutDuration'), styleS: d('RecalcStyleDuration'), layouts: d('LayoutCount'), styles: d('RecalcStyleCount') }));
await client.close();
