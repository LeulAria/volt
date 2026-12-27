// node click.mjs <port> '<js returning {x,y}>'   (a real mouse click at the point the script returns)
const [port, js] = process.argv.slice(2);
const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && /workbench/.test(t.url));
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const waits = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); waits.get(m.id)?.(m); });
const send = (method, params = {}) => new Promise(r => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const r = await send('Runtime.evaluate', { expression: js, returnByValue: true });
const p = r.result?.result?.value;
if (!p) { console.log('no point'); process.exit(1); }
for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
	await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
console.log('clicked', JSON.stringify(p));
ws.close();
