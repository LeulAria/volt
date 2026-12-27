// node countSwitch.mjs <port> <chats> <rounds>: per warm switch, layout and style-recalc counts (CDP Performance metrics) and composer layout passes
import { createRequire } from 'node:module';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');
const [port, N, R] = process.argv.slice(2).map(Number);
const client = await CDP({ port, target: (await CDP.List({ port })).find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable(); await client.Performance.enable();
const ev = async e => (await client.Runtime.evaluate({ expression: e, awaitPromise: true, returnByValue: true })).result.value;
await ev(`(async () => { const OUT = location.href.replace(/vs\\/code\\/.*$/, 'vs/'); const { AgentEditor } = await import(OUT + 'workbench/contrib/voltAgent/browser/editor/agentEditor.js'); const P = AgentEditor.prototype; window.__dl = 0; if (!P.__dlw) { P.__dlw = true; const o = P.doLayoutInputEditor; P.doLayoutInputEditor = function () { window.__dl++; return o.apply(this, arguments); }; } return 1; })()`);
const ids = await ev(`globalThis.__bh.list({}).filter(m => (m.turnCount ?? 0) > 0).sort((a, b) => b.turnCount - a.turnCount).slice(0, ${N}).map(m => m.id)`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const id of ids) { await ev(`window.__switch(${JSON.stringify(id)})`); await sleep(300); }
const metric = async () => Object.fromEntries((await client.Performance.getMetrics()).metrics.map(m => [m.name, m.value]));
const rows = [];
for (let r = 0; r < R; r++) for (const id of ids) {
	await sleep(300);
	await ev('window.__dl = 0');
	const a = await metric();
	await ev(`window.__switch(${JSON.stringify(id)})`);
	const b = await metric();
	rows.push({ layouts: b.LayoutCount - a.LayoutCount, styles: b.RecalcStyleCount - a.RecalcStyleCount, composer: await ev('window.__dl') });
}
const med = k => { const s = rows.map(r => r[k]).sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const avg = k => (rows.reduce((t, r) => t + r[k], 0) / rows.length).toFixed(1);
console.log(`switches=${rows.length} layouts median=${med('layouts')} avg=${avg('layouts')} | style passes median=${med('styles')} avg=${avg('styles')} | composer layout passes median=${med('composer')} avg=${avg('composer')}`);
await client.close();
