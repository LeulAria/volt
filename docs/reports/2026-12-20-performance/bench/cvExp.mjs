// Experiment: cost to show a parked chat. (a) re-insert a detached clone + layout (today's stash),
// (b) keep the clone attached with content-visibility:hidden and flip it to visible + layout,
// (c) display:none -> block. Clones the shown chat's .volt-agent-thread-inner inside its own parent.
import { createRequire } from 'node:module';
const require = createRequire('/Users/leularia/Desktop/VOLT/volt/package.json');
const CDP = require('chrome-remote-interface');
const [port, id] = process.argv.slice(2);
const client = await CDP({ port: Number(port), target: (await CDP.List({ port: Number(port) })).find(t => t.type === 'page' && /workbench/.test(t.url)) });
await client.Runtime.enable();
const ev = async e => { const r = await client.Runtime.evaluate({ expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
await ev(`window.__switch(${JSON.stringify(id)})`);
await new Promise(r => setTimeout(r, 1500));
const out = await ev(`(async () => {
	const pane = [...document.querySelectorAll('[data-session-id]')].find(e => e.dataset.sessionId === ${JSON.stringify(id)} && e.getBoundingClientRect().width > 0);
	const inner = pane.querySelector('.volt-agent-thread-inner');
	const parent = inner.parentElement;
	const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
	const res = { a: [], b: [], c: [], nodes: inner.getElementsByTagName('*').length };
	const measure = el => { el.getBoundingClientRect(); el.lastElementChild?.getBoundingClientRect(); };
	inner.style.display = 'none';
	for (let i = 0; i < 8; i++) {
		// (a) detached fragment re-attached
		const a = inner.cloneNode(true); a.style.display = ''; a.classList.add('cv-exp');
		const frag = document.createDocumentFragment(); frag.append(a);
		await frame();
		let t = performance.now(); parent.append(frag); measure(a); res.a.push(performance.now() - t);
		await frame(); a.remove();
		// (b) attached, content-visibility hidden (laid out once while visible, then hidden), then shown
		const b = inner.cloneNode(true); b.style.display = ''; b.classList.add('cv-exp');
		parent.append(b); measure(b); b.style.contentVisibility = 'hidden'; await frame(); await frame();
		t = performance.now(); b.style.contentVisibility = 'visible'; measure(b); res.b.push(performance.now() - t);
		await frame(); b.remove();
		// (d) as (b) plus the inert attribute toggled with it
		const d = inner.cloneNode(true); d.style.display = ''; d.classList.add('cv-exp');
		parent.append(d); measure(d); d.style.contentVisibility = 'hidden'; d.inert = true; await frame(); await frame();
		t = performance.now(); d.style.contentVisibility = 'visible'; d.inert = false; measure(d); (res.d ||= []).push(performance.now() - t);
		await frame(); d.remove();
		// (c) attached, display none, then shown
		const c = inner.cloneNode(true); c.style.display = ''; c.classList.add('cv-exp');
		parent.append(c); measure(c); c.style.display = 'none'; await frame(); await frame();
		t = performance.now(); c.style.display = ''; measure(c); res.c.push(performance.now() - t);
		await frame(); c.remove();
	}
	inner.style.display = '';
	const med = a => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(2); };
	return { nodes: res.nodes, reattach_ms: med(res.a), cvHiddenToVisible_ms: med(res.b), displayNoneToBlock_ms: med(res.c), cvPlusInert_ms: med(res.d), raw: { a: res.a.map(x => +x.toFixed(1)), b: res.b.map(x => +x.toFixed(1)), c: res.c.map(x => +x.toFixed(1)) } };
})()`);
console.log(JSON.stringify(out));
await client.close();
