import { createRequire } from 'node:module';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');
const [port, N] = [Number(process.argv[2]), Number(process.argv[3] ?? 4)];
const client = await CDP({ port, target: (await CDP.List({ port })).find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable();
const ev = async e => (await client.Runtime.evaluate({ expression: e, awaitPromise: true, returnByValue: true })).result.value;
const ids = await ev(`globalThis.__bh.list({}).filter(m => m.turnCount > 0).sort((a, b) => b.turnCount - a.turnCount).slice(0, ${N}).map(m => m.id)`);
for (const id of ids) { await ev(`window.__switch(${JSON.stringify(id)})`); await new Promise(r => setTimeout(r, 300)); }
const events = [];
client.Tracing.dataCollected(({ value }) => events.push(...value));
const done = new Promise(r => client.Tracing.tracingComplete(r));
await client.Tracing.start({ categories: 'devtools.timeline,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' });
for (const id of ids) { await ev(`window.__switch(${JSON.stringify(id)})`); await new Promise(r => setTimeout(r, 300)); }
await client.Tracing.end(); await done;
const pick = events.filter(e => (e.name === 'Layout' || e.name === 'UpdateLayoutTree' || e.name === 'RecalculateStyles' || e.name === 'Paint' || e.name === 'PrePaint') && e.dur);
const agg = {};
for (const e of pick) { const k = e.name; (agg[k] ||= { n: 0, ms: 0, maxMs: 0 }); agg[k].n++; agg[k].ms += e.dur / 1000; agg[k].maxMs = Math.max(agg[k].maxMs, e.dur / 1000); }
console.log('per', ids.length, 'switches:', JSON.stringify(Object.fromEntries(Object.entries(agg).map(([k, v]) => [k, { n: v.n, ms: Math.round(v.ms), max: Math.round(v.maxMs) }]))));
const layouts = pick.filter(e => e.name === 'Layout').sort((a, b) => b.dur - a.dur).slice(0, 6);
for (const l of layouts) console.log('Layout', Math.round(l.dur / 1000) + 'ms', JSON.stringify(l.args?.beginData ?? {}).slice(0, 160));
const styles = pick.filter(e => e.name === 'UpdateLayoutTree').sort((a, b) => b.dur - a.dur).slice(0, 4);
for (const l of styles) console.log('Style', Math.round(l.dur / 1000) + 'ms', JSON.stringify(l.args?.elementCount ?? l.args ?? {}).slice(0, 160));
await client.close();
