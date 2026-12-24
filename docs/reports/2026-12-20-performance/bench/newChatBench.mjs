import { createRequire } from 'node:module';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');
const port = Number(process.argv[2]); const n = Number(process.argv[3] ?? 10);
const client = await CDP({ port, target: (await CDP.List({ port })).find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable();
const ev = async e => (await client.Runtime.evaluate({ expression: e, awaitPromise: true, returnByValue: true })).result.value;
const times = [];
await client.Profiler.enable(); await client.Profiler.setSamplingInterval({ interval: 200 }); await client.Profiler.start();
const ids = await ev(`JSON.stringify(globalThis.__bh.list({}).sort((a,b)=>b.turnCount-a.turnCount).slice(0,3).map(m=>m.id))`);
for (let i = 0; i < n; i++) {
	await ev(`window.__switch(${JSON.stringify(JSON.parse(ids)[i % 3])})`); await new Promise(r => setTimeout(r, 500));
	const b = await ev(`(() => { const b = document.querySelector('[aria-label^="New Chat"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
	await ev(`(() => { window.__nc = undefined; const t0 = performance.now(); window.__ncT0 = t0; const before = document.title; const check = () => { const ed = [...document.querySelectorAll('[data-session-id]')].find(e => e.getBoundingClientRect().width > 0); const landing = ed && !ed.querySelector('.volt-agent-turn') && document.activeElement?.closest?.('.monaco-editor'); if (landing) { requestAnimationFrame(() => setTimeout(() => window.__nc = performance.now() - t0, 0)); } else if (performance.now() - t0 < 5000) requestAnimationFrame(check); }; addEventListener('pointerdown', function h() { removeEventListener('pointerdown', h, true); window.__ncT0 = performance.now(); }, true); requestAnimationFrame(check); return 1; })()`);
	for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: b.x, y: b.y, button: 'left', clickCount: 1 });
	await new Promise(r => setTimeout(r, 800));
	times.push(await ev('window.__nc'));
}
const { profile } = await client.Profiler.stop();
{ const byId = new Map(profile.nodes.map(n => [n.id, n])); const parent = new Map(); for (const nn of profile.nodes) for (const c of nn.children ?? []) parent.set(c, nn.id);
const counts = new Map(); for (const x of profile.samples) counts.set(x, (counts.get(x) ?? 0) + 1);
const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
const name = nn => `${nn.callFrame.functionName || '(anon)'} ${nn.callFrame.url.split('/out/vs/').pop()}:${nn.callFrame.lineNumber + 1}`;
const total = new Map(), self = new Map();
for (const [id, c] of counts) { const k = name(byId.get(id)); self.set(k, (self.get(k) ?? 0) + c * dt); const seen = new Set(); let cur = id; while (cur !== undefined) { const kk = name(byId.get(cur)); if (!seen.has(kk)) { seen.add(kk); total.set(kk, (total.get(kk) ?? 0) + c * dt); } cur = parent.get(cur); } }
const top = (m, k) => [...m].filter(([x]) => !/^\((root|program|idle)/.test(x) && !/switch|__switch/.test(x)).sort((a, b) => b[1] - a[1]).slice(0, k).map(([x, v]) => `${(v / n).toFixed(1).padStart(6)}ms/iter  ${x}`).join('\n');
console.log('--- SELF\n' + top(self, 18) + '\n--- TOTAL\n' + top(total, 40)); }
const s = times.filter(x => x != null).sort((a, b) => a - b);
console.log('new chat ready (click -> empty composer painted & focused): n=' + s.length, 'p50=' + Math.round(s[Math.floor(s.length / 2)]), 'p95=' + Math.round(s[Math.floor(s.length * .95)]), 'all=' + JSON.stringify(times.map(x => x && Math.round(x))));
await client.close();
