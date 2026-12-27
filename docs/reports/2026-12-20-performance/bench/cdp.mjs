// node cdp.mjs <port> eval '<js>'  |  node cdp.mjs <port> shot <file.png>   (the workbench window of a dev instance)
const [port, op, arg] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = targets.find(t => t.type === 'page' && t.title && !/blank/.test(t.url)) ?? targets.find(t => t.type === 'page');
if (!target) { console.error('no page'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const waits = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); waits.get(m.id)?.(m); });
const send = (method, params = {}) => new Promise(r => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
if (op === 'eval') {
	const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true });
	console.log(r.result?.exceptionDetails ? 'EXC ' + JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails) : typeof r.result?.result?.value === 'string' ? r.result.result.value : JSON.stringify(r.result?.result?.value));
} else if (op === 'shot') {
	const r = await send('Page.captureScreenshot', { format: 'png' });
	(await import('node:fs')).writeFileSync(arg, Buffer.from(r.result.data, 'base64')); console.log(arg);
}
ws.close();
