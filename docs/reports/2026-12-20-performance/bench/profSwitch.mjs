// node profSwitch.mjs <port> <chats> <rounds>: CPU profile of warm switches among the N longest chats
import { createRequire } from 'node:module';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');
const [port, N, R] = process.argv.slice(2).map(Number);
const client = await CDP({ port, target: (await CDP.List({ port })).find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable();
const ev = async e => (await client.Runtime.evaluate({ expression: e, awaitPromise: true, returnByValue: true })).result.value;
const ids = process.env.VISIBLE ? await ev(`[...new Set([...document.querySelectorAll('.volt-agent-home-row.is-session[data-chat-id]')].filter(r => r.getBoundingClientRect().height > 0).map(r => r.dataset.chatId).filter(id => (globalThis.__bh.get(id)?.turnCount ?? 0) > 0))].slice(0, ${N})`) : await ev(`globalThis.__bh.list({}).filter(m => (m.turnCount ?? 0) > 0).sort((a, b) => b.turnCount - a.turnCount).slice(0, ${N}).map(m => m.id)`);
console.error('chats', ids.length);
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const id of ids) { await ev(`window.__switch(${JSON.stringify(id)})`); await sleep(300); }
await client.Profiler.enable(); await client.Profiler.setSamplingInterval({ interval: 200 }); await client.Profiler.start();
const times = [];
for (let r = 0; r < R; r++) for (const id of ids) { const t = await ev(`window.__switch(${JSON.stringify(id)})`); times.push(t.painted); await sleep(250); }
const { profile } = await client.Profiler.stop();
const byId = new Map(profile.nodes.map(n => [n.id, n])); const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const counts = new Map(); for (const s of profile.samples) counts.set(s, (counts.get(s) ?? 0) + 1);
const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
const name = n => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/out/vs/').pop()}:${n.callFrame.lineNumber + 1}`;
const self = new Map(), total = new Map();
for (const [id, c] of counts) { const k = name(byId.get(id)); self.set(k, (self.get(k) ?? 0) + c * dt); const seen = new Set(); let cur = id; while (cur !== undefined) { const kk = name(byId.get(cur)); if (!seen.has(kk)) { seen.add(kk); total.set(kk, (total.get(kk) ?? 0) + c * dt); } cur = parent.get(cur); } }
const n = times.length; const top = (m, k) => [...m].filter(([x]) => !/^\((root|program|idle|garbage)/.test(x)).sort((a, b) => b[1] - a[1]).slice(0, k).map(([x, v]) => `${(v / n).toFixed(1).padStart(6)}ms/switch  ${x}`).join('\n');
const s = [...times].sort((a, b) => a - b);
console.log(`switches=${n} painted p50=${Math.round(s[Math.floor(n * .5)])} p95=${Math.round(s[Math.floor(n * .95)])}`);
console.log('GC', ((self.get('(garbage collector) :0') ?? 0) / n).toFixed(1), 'ms/switch');
console.log('--- SELF'); console.log(top(self, 30)); console.log('--- TOTAL'); console.log(top(total, 45));
await client.close();
