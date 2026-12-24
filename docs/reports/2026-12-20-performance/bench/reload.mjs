// node reload.mjs <port>   (Cmd+R for the workbench window)
const t = (await (await fetch(`http://127.0.0.1:${process.argv[2]}/json`)).json()).find(t => t.type === 'page' && /workbench/.test(t.url));
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
ws.send(JSON.stringify({ id: 1, method: 'Page.reload', params: { ignoreCache: true } }));
await new Promise(r => setTimeout(r, 500));
ws.close();
