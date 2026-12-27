// node keys.mjs <port> <key>...   (dispatches key presses to the workbench window: F1, Escape)
const [port, ...keys] = process.argv.slice(2);
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && /workbench/.test(t.url));
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0;
const codes = { F1: 112, Escape: 27 };
for (const key of keys) {
	for (const type of ['rawKeyDown', 'keyUp']) {
		ws.send(JSON.stringify({ id: ++id, method: 'Input.dispatchKeyEvent', params: { type, key, code: key, windowsVirtualKeyCode: codes[key] } }));
	}
	await new Promise(r => setTimeout(r, 400));
}
ws.close();
