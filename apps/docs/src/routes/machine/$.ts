import { createFileRoute } from "@tanstack/react-router";

/**
 * /machine/w<6 hex>/… is a computer's Volt workbench, answered by the service worker
 * (public/machine/sw.js) through the P2P link. A request that reaches the site instead has no
 * service worker behind it yet: it says where to open the computer from.
 */
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Open this computer from getvolt.dev/connect</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #0a0d0c; color: #fff;
    font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  main { max-width: 420px; padding: 24px; }
  h1 { font-size: 22px; font-weight: 500; letter-spacing: -0.02em; margin: 0 0 8px; }
  p { color: rgba(255,255,255,.6); margin: 0 0 20px; }
  a { display: inline-flex; align-items: center; height: 40px; padding: 0 16px; border-radius: 6px; font-weight: 600;
    font-size: 13px; text-decoration: none; margin-right: 8px; }
  .primary { background: #fff; color: #000; }
  .quiet { border: 1px solid rgba(255,255,255,.2); color: #fff; }
</style>
</head>
<body>
<main>
  <h1>Open this computer from getvolt.dev/connect</h1>
  <p>This address only works inside the connect page, which reaches your computer over a direct link. Open it from there, or choose Launch next to the computer on your account page.</p>
  <a class="primary" href="/connect" target="_top">Open connect</a>
  <a class="quiet" href="/account" target="_top">Your account</a>
</main>
</body>
</html>
`;

const answer = () =>
  new Response(PAGE, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });

export const Route = createFileRoute("/machine/$")({
  server: {
    handlers: {
      GET: answer,
      HEAD: answer,
    },
  },
});
