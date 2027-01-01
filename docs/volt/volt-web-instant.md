# Volt on getvolt.dev: instant launch, kept files, offline states

How `getvolt.dev/connect` opens Volt from a computer without downloading it again, what it keeps in the
browser, how that copy is updated, and what each browser supports. The wire contract between the page, its
workers and the computer is in [p2p-getvolt.md](p2p-getvolt.md); this document is the design and the evidence.

Written 2027-01-01. Numbers are from a local rig (site and a dev build of Volt on one Mac, Volt's in-app
browser as the client). Nothing here was measured on Safari, Firefox, iOS or Android: see
[What is not verified](#what-is-not-verified).

## 1. What was wrong

Measured before any change, on a repeat launch (`#d=<computer>` already paired, everything "cached"):

| Step | When (ms after navigation) |
| --- | --- |
| The page's own files (from its worker) | 2 |
| The workbench frame starts loading | 582 to 1,035 |
| Volt usable (`code/didStartWorkbench`) | 5,627 to 7,352 (median 6,264) |

Three causes, in order of cost:

1. **The cache did not work.** The worker took any HTML page under a computer's path for "the workbench" and
   read a build name from it. The extension host's frame is such a page, and carries none, so every launch
   computed two names (`dev-1.150.0`, then `dev-0`) and each deleted the other's cache. 383 of about 5,000 files
   survived a launch; the rest came over the connection again: **5,224 requests per launch**.
2. **Nothing started before the connection was up.** The frame's address was set only after a chain of steps
   that each waited for the one before: the site's session, a device challenge, a device registration, the
   signaling configuration, the signal challenge, the signal open, the relay's addresses, then WebRTC and the
   handshake. Seven round trips to the site in a row (eight when no computer is named in the address) before
   the first byte of Volt was asked for.
3. **Files crossed the connection uncompressed.** `Accept-Encoding` was not passed through, so a first launch
   moved about four times the bytes it needed to.

A fourth, found while fixing these: pressing **Reload** on a workbench-worker update waited for an event that
never comes (the page is not that worker's own client), so the button spun forever.

## 2. The design

Two workers, each keeping one thing, and a page that starts everything it can at once.

```
getvolt.dev/connect            the page: Volt's frame drawn in CSS, the connect card, the account menu
  /connect-sw.js  (scope /connect)   keeps the page and the files it loads
  /machine/sw.js  (scope /machine/)  answers everything under /machine/w<6 hex>/ : the computer's workbench
        kept: the workbench's page and static files, one generation per computer and Volt build
        not kept: the computer's API, its sockets, previews, anything with a Range
```

### What is kept, and where

| What | Where | Why there |
| --- | --- | --- |
| The page, its script, styles, icon, manifest | Cache Storage `volt-connect-<version>` | Request and response pairs, served by a worker without the network |
| The workbench's page and static files | Cache Storage `volt-wb-<machine>-<build>` | Same; one cache per generation makes an update a new cache, not edits to a live one |
| Which generation a computer is on | Cache Storage `volt-wb-meta` | The worker reads it when the browser starts it again; a worker has no `localStorage` |
| The device key, paired computers, device tokens | IndexedDB `volt-web` (already there) | Structured data and a non-extractable `CryptoKey` |
| Who was signed in last, the last computer, the signaling transport | `localStorage` | Read synchronously at the first line of the launch |
| The relay's addresses | `sessionStorage`, until they expire | Short-lived credentials: this tab only |
| The workbench's own state (layout, open editors, settings) | IndexedDB, by VS Code's web workbench | Unchanged: it already restores itself |

A computer's files are never shared with another computer's page, even for the same Volt build. Each paired
computer is trusted on its own; sharing a cache between them would let one computer's files run in a session
with another. The cost is one copy per computer.

### A repeat launch

```
0 ms   the page, from /connect-sw.js's copy
       who was signed in last, the device key, the computer   (all local)
       ├─ the workbench's worker is asked: do you keep this computer's page?  yes:
       │     the frame is pointed at the workbench now; its page and files come from the browser
       ├─ the site is asked who is signed in            (beside the launch, not before it)
       └─ signaling opens, WebRTC connects, the handshake runs
link up  the workbench's sockets and API calls, which waited for it, go through
         the worker asks the computer for the page as it is now, and (dev build) which files changed
drawn + link up   the workbench takes the window
```

The workbench is shown only once it has drawn itself **and** the connection is up. A connection proves the
account's session and this browser's key to the computer; a workbench without one has nothing of the
computer's to show, and the page does not pretend otherwise.

### Generations and updates

A generation is one Volt build on one computer: `volt-wb-<machine>-<build>`. The build comes from the
workbench page's own configuration and from no other page.

- **Release builds** name their commit. Their files live under `/code/<quality>-<commit>/static/`, never
  change, and are never asked for again.
- **Dev builds** have no commit and their files change in place. After a launch the worker sends one request,
  `POST /code/static-check`, naming every kept file with the tag of its copy; the computer answers with the ones
  that changed and only those are fetched. 4,966 files are checked in about 130 ms. A Volt from before this
  request existed answers 404 and each file is asked after on its own.

When the computer's Volt is not what the browser kept, the worker tells the page, and the page decides:

| The workbench is | What happens |
| --- | --- |
| Still starting (nobody has used it) | It starts over on the new files, once per launch |
| In use | Nothing is reloaded. An alert offers **Reload** |
| Refused by the computer (this browser is signed out of it) | The kept page is dropped and what the computer says is shown |

A new build is written to a new cache beside the old one. A page still running the old build keeps getting
its own files from the old cache; what the computer answers for the old build's names now is another build's,
and is not kept. The old cache goes once no open page runs on it.

### The page's own updates

`/connect-sw.js` carries the SHA-256 of each file it keeps. On a deploy the new worker installs beside the old
one: a file the old version already keeps with that hash is copied, one the browser's HTTP cache has is
confirmed (`cache: 'no-cache'`), and only the rest is downloaded and checked against its hash. A deploy that is
half out fails the install; the old version keeps serving, whole, and the next check resumes from what
arrived. Installed, the new worker waits for **Reload**. Other tabs reload with the one that pressed it
(BroadcastChannel): a tab left on the old page would talk to the new worker.

### Failure handling

| What goes wrong | What the design does |
| --- | --- |
| The connection drops mid-file | The body fails, or is shorter than the computer said: nothing is kept |
| The browser has no room (`QuotaExceededError`) | Other computers' and older builds' copies are cleared and the write is tried once; after that the file is served but not kept, and the page says so once |
| The browser cleared everything | Nothing kept means the first-launch path; the page says "needs a connection" only when there is also no network |
| The browser stopped the worker | It reads its generation back from `volt-wb-meta` and asks its windows who holds the computer |
| The host page is busy (it shares a thread with the workbench it loads) | It is waited for while its window exists: a request is never sent twice |
| A starting workbench shows no sign of life for 16 s with the connection up (no file asked for, no request or socket to the computer, no progress mark) | It is started again once from what is kept; if it is silent for a further minute, the card says it did not start |
| The site does not answer the session check | The launch goes on as the remembered account; it reaches the computer only if the site's session still stands, which signaling checks |
| The site says signed out | The launch is dropped, the kept pages are forgotten, the sign-in card is shown |

### Offline

With no network the page, Volt's frame and the account menu still open from the browser's copy, and the
workbench's program starts loading from it. The status line says **You're offline. Volt connects when the
network is back.** The workbench itself is not shown: agents, terminals and files are on the computer. Retries
use exponential backoff with jitter (signaling and the link, 20 s ceiling) and an `online` or
`visibilitychange` event retries at once.

### Security

- Kept files are the workbench's program. A computer's **page** also carries the computer's settings and
  VS Code's connection token; sign-out deletes the kept pages with the device tokens, and keeps the program.
- The device token never reaches a worker or the frame. The host page adds it to each request.
- The control plane (`/p2p/api`) is never kept, by either worker. Only `GET` of static files is.
- A `Cache-Control: no-store` answer is not kept.
- `POST /code/static-check` needs the signed-in session and the page's own `Origin`, reads nothing but
  whether the workbench's own files changed, and is limited to 8,000 paths and 2 MB.

## 3. Technology choices

Every API is feature-detected; the fallback is in the last column.

| API | Used for | Without it |
| --- | --- | --- |
| Service Worker | Answering the page's and the workbench's requests from the browser | The page says this browser cannot run Volt here (some private windows, in-app browsers) |
| Cache Storage | The kept files | Same as above (it ships with service workers) |
| IndexedDB | Keys, computers, tokens | The page cannot pair |
| `DecompressionStream` | Undoing gzip on bodies from the link | Bodies are asked for uncompressed |
| `StorageManager.persist` / `estimate` | Asking the browser to keep the files; showing how much is kept | The browser decides alone; the menu shows no size |
| Permissions API (`persistent-storage`) | Knowing whether `persist()` would prompt | `persist()` is only called on the person's own click |
| BroadcastChannel | Sign-out and **Reload** reach every tab | Each tab finds out on its next request |
| Web Locks | One tab applies an update at a time | Tabs apply without a lock |
| Web App Manifest, `beforeinstallprompt` | Installing Volt as an app; the **Install Volt** menu item | The browser's own menu (Safari: **Add to Dock** / **Add to Home Screen**) |
| `env(safe-area-inset-*)` | Keeping Volt clear of a phone's notch and home indicator | Zero insets |

Considered and not used:

| Option | Why not |
| --- | --- |
| **Workbox** | Its precache is a build-time list fetched from the network with `fetch`. The workbench's files are discovered at run time, per computer and build, and arrive through a MessageChannel to the page that holds a WebRTC connection. That leaves the 3 KB page worker, which needs copy-forward and hash checks Workbox's precache does not do. A dependency for neither. |
| **OPFS** | Volt on getvolt.dev is a view of the computer's workspace. There are no local files to keep; program files are request and response pairs, which is what Cache Storage is for. |
| **Background Sync** | Chromium only. The page has no writes to queue: edits live in the workbench, which reconnects by itself. |
| **Navigation Preload** | It starts a network request beside the worker. `/connect` is answered from the browser, so that request would download what is already kept; under `/machine/` it would reach the site, which has nothing there. |
| **A pack file for small modules** | Measured first: serving 4,577 kept files through the worker takes about 1 s; the rest of a dev launch is the browser compiling 96 MB of unbundled JavaScript. A pack would also lose the browser's code cache for scripts served straight from Cache Storage. |
| **Showing the kept workbench offline** | It would show a workbench that cannot reach its agents, terminals or files, before the account and this browser were proven to the computer. |

## 4. Browser support

From MDN browser-compat-data 8.1.14 (2026-12-17). "No" means the fallback in section 3 applies.

| API | Chrome / Edge | Firefox | Safari (macOS, iOS) |
| --- | --- | --- | --- |
| Service Worker, Cache Storage | 40 / 17 | 44 | 11.1 / 11.3 |
| `FetchEvent.resultingClientId` | 72 | 65 | 16 |
| `StorageManager.persist` | 55 / 79 | 57 | 15.2 |
| `StorageManager.estimate` | 61 / 79 | 57 | 17 |
| Web Locks | 69 / 79 | 96 | 15.4 |
| BroadcastChannel | 54 / 79 | 38 | 15.4 |
| `DecompressionStream` | 80 | 113 | 16.4 |
| `beforeinstallprompt` | 44 / 79 | No | No |
| Background Sync | 49 / 79 | No | No |
| Navigation Preload | 59 / 18 | 99 | 15.4 |
| `env(safe-area-inset-*)` | 69 / 79 | 65 | 11.1 / 11.3 |

The build targets `chrome110`, `safari16`, `firefox115`, so the oldest supported Safari lacks
`DecompressionStream` (16.0 to 16.3) and `StorageManager.estimate` (16.x): both are optional.

### Nothing kept is permanent

The browser may clear what is kept. The page never says otherwise: the account menu reads **The browser may
clear it when it needs room** unless the browser has said it will not.

- **Best effort is the default.** Data stays while the origin is under quota, the device has room and the
  person does not clear it ([MDN, storage quotas and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)).
- **Safari clears script-written storage, service workers and their caches included, after seven days of
  Safari use without a visit to the site.** A web app added to the Home Screen has its own counter and WebKit
  does not expect it to be cleared ([WebKit, 2020](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/)).
- **Safari evicts whole origins, least recently used first**, when over its overall quota or under storage
  pressure; an origin with an open page or in persistent mode may be skipped. WebKit grants `persist()` by
  heuristics such as being opened as a Home Screen web app ([WebKit, 2023](https://webkit.org/blog/14403/updates-to-storage-policy/)).
- **Chromium grants `persist()` silently by heuristics** (installed or bookmarked, notification permission);
  **Firefox asks the person** ([web.dev, persistent storage](https://web.dev/articles/persistent-storage)). So the
  page calls `persist()` by itself only where the Permissions API already says `granted` or the page is an
  installed app, and otherwise leaves it to **Keep Volt's files in this browser** in the account menu.
- **Private windows** may use other quotas and usually drop everything when they close (MDN, same page).
- **Quotas:** Chromium up to 60% of the disk per origin; Firefox the smaller of 10% of the disk or 10 GiB in
  best effort; Safari about 60% of the disk for a browser app, and a `QuotaExceededError` at the limit (MDN and
  WebKit, same pages). The write path handles that error.

### Installing

Chromium offers install when the page is served over HTTPS with a manifest that has a name, 192 and 512 px
icons, a `start_url` and a standalone `display`, after some engagement; its automatic prompt still wants a
worker with a `fetch` handler ([web.dev](https://web.dev/articles/install-criteria), [Chrome, 2023](https://developer.chrome.com/blog/update-install-criteria)).
Safari and Firefox fire no `beforeinstallprompt`: there the install is the browser's own menu. The manifest's
`start_url` and `id` are `/connect`, its scope is the site.

## 5. Measurements

Local rig: the site on `localhost`, a dev build of Volt (4,966 static files, about 109 MB kept, unbundled
with inline source maps), Volt's in-app browser. Times are milliseconds after navigation start.

| Repeat launch | Before | After |
| --- | --- | --- |
| First paint of the page | not recorded | 56 |
| The workbench frame starts loading | 582 to 1,035 | 32 to 88 |
| Volt usable (revealed) | 5,627 to 7,352 (3 runs) | 1,743 to 4,830 (4 runs: 1,743, 4,775, 4,802, 4,830) |
| Requests over the connection | about 5,224 | 7 |
| Round trips to the site before the connection starts | 7 or 8, one after another | 2, one after another (the rest beside them or remembered) |

What the numbers do and do not say:

- The 1.7 s run reloaded shortly after a launch, with the browser's in-memory compile cache still warm. The
  4.8 s runs are the honest cold figure for this **dev** build: about 1 s serving files from the browser, the
  rest compiling them. A release build is bundled and minified and should be well under that; it was not
  measured, because release builds cannot connect yet.
- The rig's network is a loopback. The savings that depend on latency (5,224 requests to 7, eight serial
  round trips to two, gzip on a first launch) are larger on a real network than the table shows, and were not
  measured on one.
- One launch during testing stalled for 50 s with the connection up and nothing drawn, and did not happen
  again in the next six. The cause was not found. The watchdog in section 2 (start over after 16 s without a
  sign of life) was added for it.

Budgets, held by tests:

| Budget | Test |
| --- | --- |
| A repeat launch sends nothing over the connection before it is up | `machineWorker.test.mjs` |
| After it is up: one request for the page, one more for a dev build's changes | same |
| An update of the page downloads only files whose content changed | `connectWorker.test.mjs` |
| The page's script is at most 200 KiB and its styles 32 KiB, minified | `shellBudget.test.mjs` |

## 6. Tests

`apps/volt-web/test` runs the two workers' real source in a small browser (`workerSupport.mjs`: Cache Storage
with a quota, clients, a host page, a computer).

| File | Covers |
| --- | --- |
| `machineWorker.test.mjs` (20) | First launch, repeat launch with nothing over the link, release and dev builds, the extension-host-frame regression, changed files, changed settings, a new build beside the old one, a dropped connection, a short body, a full browser, sign-out on the computer, no answer from the link, orphans, forgetting, a busy host page, a closed one, what is never kept, two computers |
| `connectWorker.test.mjs` (7) | First install, opening without a network, an update that downloads only what changed, a half-out deploy, an install without a network, what is left to the network, cleanup |
| `machineCache.test.mjs` (13) | Build names, page signatures, paths, which requests may be kept |
| `serverStaticCheck.test.ts` (6) | The computer's answer to "which files changed" |

### What is not verified

- Safari, Firefox, iOS and Android: nothing here ran on them.
- An installed app (Chromium, Safari, iOS): the manifest and the install item were not exercised.
- The offline state in a browser: covered by the worker tests, not looked at on screen.
- A release build of Volt, and a real network between the browser and the computer.
- `navigator.storage.persist()` outcomes in any browser.
- Camera QR scanning, and the TURN relay (unchanged by this work).
