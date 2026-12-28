/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The page's own script and styles are inline; it talks only to this relay and the computer's https address. */
const CSP = [
	`default-src 'none'`,
	`style-src 'unsafe-inline'`,
	`script-src 'unsafe-inline'`,
	`connect-src 'self' https:`,
	`base-uri 'none'`,
	`form-action 'none'`,
	`frame-ancestors 'none'`,
].join('; ');

/**
 * What a computer's fixed link (`/c/<slug>#code=...`) opens. It asks this relay where the computer
 * is now, waits until that address answers as the same computer, and goes on to pair there. The
 * one-time code stays in the URL's fragment, so the relay never sees it. Nothing from the relay's
 * state is written into the page: the script reads it as JSON.
 */
export function sendConnectPage(res) {
	res.writeHead(200, {
		'content-type': 'text/html; charset=utf-8',
		'cache-control': 'no-store',
		'content-security-policy': CSP,
		'referrer-policy': 'no-referrer',
		'x-content-type-options': 'nosniff',
	});
	res.end(PAGE);
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="dark">
<title>Connect to Volt</title>
<style>
* { box-sizing: border-box; margin: 0; }
body { min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: #0b0b0c radial-gradient(#1c1c1f 1px, transparent 1.4px) 0 0 / 14px 14px; color: #f5f5f7; font: 15px/22px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { width: min(380px, 100%); padding: 32px 24px 24px; border: 1px solid #2a2a2d; border-radius: 16px; background: #141416; text-align: center; box-shadow: 0 30px 80px rgba(0, 0, 0, .6); }
.mark { width: 56px; height: 56px; margin-bottom: 20px; }
h1 { font-size: 20px; line-height: 26px; font-weight: 600; letter-spacing: -.01em; overflow-wrap: anywhere; }
p { margin-top: 6px; color: #a1a1a6; }
.status { display: inline-flex; align-items: center; gap: 8px; margin-top: 20px; color: #d1d1d6; font-size: 13px; }
.dot { width: 8px; height: 8px; border-radius: 4px; background: #8e8e93; }
.ready .dot { background: #30d158; }
.failed .dot { background: #ff9f0a; }
.actions { display: grid; gap: 8px; margin-top: 24px; }
.actions[hidden] { display: none; }
a { display: block; padding: 11px 16px; border-radius: 10px; border: 1px solid #3a3a3d; color: #f5f5f7; font-weight: 500; text-decoration: none; }
a.primary { background: #f5f5f7; border-color: #f5f5f7; color: #111; }
a:focus-visible { outline: 2px solid #6cb6ff; outline-offset: 2px; }
</style>
</head>
<body>
<main id="card">
<svg class="mark" viewBox="100 100 824 824" aria-hidden="true"><rect x="100" y="100" width="824" height="824" rx="190" fill="#0a0a0b" stroke="#333" stroke-width="6"/><path d="M561.9,243.1 L336.4,525.2 A13,13 0 0 0 345,546.2 L476,561.9 A8,8 0 0 1 482.9,571.6 L439.2,770 A13,13 0 0 0 462.1,780.9 L687.6,498.8 A13,13 0 0 0 679,477.8 L548,462.1 A8,8 0 0 1 541.1,452.4 L584.8,254 A13,13 0 0 0 561.9,243.1 Z" fill="#fff"/></svg>
<h1 id="title">Connecting to your computer</h1>
<p id="detail">Finding it through Volt Relay.</p>
<div class="status" role="status"><span class="dot"></span><span id="status">Looking for it</span></div>
<div class="actions" id="actions" hidden><a class="primary" id="app">Open in the Volt app</a><a id="web">Continue in this browser</a></div>
</main>
<script>
(function () {
	var $ = function (id) { return document.getElementById(id); };
	var card = $('card');
	var hash = location.hash;
	var phone = /iPhone|iPad|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
	var tries = 0;
	function say(state, title, detail, status) {
		card.className = state;
		$('title').textContent = title;
		$('detail').textContent = detail;
		$('status').textContent = status;
	}
	function again() { tries++; setTimeout(look, Math.min(8000, 1500 + tries * 500)); }
	function look() {
		fetch(location.pathname.replace(/\\/+$/, '') + '.json', { cache: 'no-store' }).then(function (res) {
			if (res.status === 404) {
				say('failed', 'This link no longer works', 'Open Add Device in Volt on your computer and scan the new code.', 'Not found');
				return;
			}
			return res.json().then(function (found) {
				if (!found.url || !found.online) {
					say('failed', found.name + ' is offline', 'Open Volt on it. This page connects as soon as it is back.', 'Waiting for it');
					return again();
				}
				say('', 'Connecting to ' + found.name, 'Finding it through Volt Relay.', 'Reaching it');
				return fetch(found.url + '/.well-known/volt/environment', { cache: 'no-store' }).then(function (res) { return res.json(); }).then(function (environment) {
					if (environment.environmentId !== found.environmentId) { throw new Error('another computer'); }
					ready(found);
				}).catch(again);
			});
		}).catch(function () {
			say('failed', 'No connection', 'Check that this device is online.', 'Trying again');
			again();
		});
	}
	function ready(found) {
		var target = found.url + '/pair' + hash;
		if (!phone) {
			say('ready', found.name, 'Opening Volt.', 'Connected');
			location.replace(target);
			return;
		}
		say('ready', found.name, 'Follow and steer its chats from here.', 'Ready');
		$('app').href = 'volt://pair?url=' + encodeURIComponent(location.href);
		$('web').href = target;
		$('actions').hidden = false;
	}
	look();
})();
</script>
</body>
</html>
`;
