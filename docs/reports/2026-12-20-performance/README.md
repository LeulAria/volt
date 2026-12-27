# Volt performance audit: tab switching, scrolling, new chats (2026-12-20)

Investigation, plan, and Phase 1 (P1-P4) implemented and measured: see section 8.

All numbers come from a Volt dev build (`out/`, the user's main checkout), measured over CDP in a test
window whose profile is a copy of the user's real chats (394 chats, 997 turns, the longest 192 turns),
without the orchestrator state (nothing resumed or sent) and with agent prewarming switched off.
The display is 120 Hz (8.3 ms frames). Scripts are in `bench/`; see "Reproduce" at the end.

## 1. What Volt actually is (architecture as measured)

The brief assumes React. Volt has no React: the agent UI is VS Code workbench code writing the DOM
directly (`AgentEditor` in `contrib/voltAgent/browser/editor/agentEditor.ts`, ~11k lines).

- **One pane, many chats.** Every agent tab is an `AgentEditorInput` shown by a single reused
  `AgentEditor` pane, as VS Code reuses one text-editor pane per group.
  `AgentEditor.setInput` (`agentEditor.ts:10456`) swaps the chat in.
- **Agents run in a separate agent server process.** The window holds transcripts through
  `RemoteAgentSessionControl` (`session.open` + patches); turns and history live in the server.
- **Parked threads ("stash").** On leaving a chat, its transcript DOM is moved into a
  `DocumentFragment` with its listeners (`stashThread`, `agentEditor.ts:4529`); coming back re-inserts
  it (`adoptStashedThread`). Up to 16 chats / 150k elements / 15 minutes
  (`MAX_STASHED_THREADS`, `STASHED_ELEMENTS_BUDGET`).
- **Background panels.** Separately, `MAX_BACKGROUND_AGENT_PANELS = 8` (`workspace/agentPanels.ts:45`)
  keeps 8 left-behind chats open; older ones are closed by `agentPanelsToRelease`, which disposes
  their input.
- **Long chats.** A switch draws the last 6 exchanges and defers the head (`HEAD_KEEP_EXCHANGES`);
  off-screen exchanges already use `content-visibility: auto` (`agentEditor.css:482`).
- **Scrolling.** The transcript scrolls through VS Code's `ScrollableElement` (JS wheel handling on the
  main thread) plus per-frame work: `syncStuckTurns` (sticky prompt cards, fade edges) and the turn
  navigator (`agentTurnNav.ts`).
- **Switch telemetry already exists.** Each switch logs `[volt switch] load / draw / on screen` to
  `renderer.log`; this audit used it.

## 2. Baselines

### From the user's own window (renderer.log, real use, 358 switches)

| Switch kind | n | on screen p50 | p95 | draw p50 / p95 |
|---|---:|---:|---:|---:|
| stashed (parked view reused) | 78 | 83 ms | 688 ms | 27 / 145 ms |
| full (redrawn) | 204 | 178 ms | 23 s* | 57 / 240 ms |
| first screen (cold window) | 67 | 387 ms | 36 s* | 188 / 940 ms |

\* tails include today's agent-server crash loop (fixed separately); excluded from targets.

Even a reused view's p95 (688 ms) is far above its draw time (145 ms): the time goes to work after the draw.

### Benchmark window (copy of the user's chats)

| Operation | p50 | p95 | p99 | Target |
|---|---:|---:|---:|---:|
| Warm switch, 12 long chats in rotation | 163 ms | 260 ms | 299 ms | < 50 ms |
| Warm switch, 6 chats (every revisit hits the stash) | 60 ms | 190 ms | — | < 50 ms |
| Cold switch (first open of a long chat) | 188 ms | 504 ms | — | < 150 ms |
| New chat (click → empty composer painted, focused) | 382 ms | 529 ms | — | < 50 ms |
| Sent prompt visible, 24 photos × 4 MB (after today's fix) | 174 ms | — | — | < 100 ms |
| Sent prompt visible, 195 KB text | < 100 ms | — | — | < 100 ms |
| Scroll 192-turn chat, 240 wheel ticks | frame p50 8.4 ms | 35.8 ms | 95.5 ms | p99 ≤ 16.7 ms |

Scroll run detail: 63 frames over 17.5 ms and 30 over 34 ms in 7 s; 12 long tasks (max 132 ms);
1.4 s of script and 213 forced layouts. A second run: 0.69 s script, 210 forced layouts in 4.4 s.

Memory after cycling 12 long chats: renderer JS heap 230 MB, 24k DOM nodes, 6.5k listeners; app RSS
1.19 GB (dev build; dev modules carry inline source maps, so packaged builds are lower).

## 3. Bottleneck inventory (evidence)

| # | Bottleneck | Evidence | Root cause |
|---|---|---|---|
| B1 | Revisits beyond 9 chats always redraw | 12-chat rotation: 55 of 77 switches "full", stash hit once | `agentPanelsToRelease` closes inputs past 8 background panels; input disposal drops the stashed view (`onWillDispose → dropStashedThread`) although the stash allows 16 |
| B2 | Re-inserting a parked view costs a full style + layout | cache-hit profile: `syncThreadScroll` 52 ms/switch self (forced layout), `getBoundingClientRect` 19.5 ms | the fragment's nodes have no layout boxes; the first geometry read lays the whole chat out |
| B3 | Full redraw builds a VS Code tree per files card | full-switch profile: `renderTurnFilesCard` 47.7 ms/switch, `WorkbenchCompressibleObjectTree` construction 27 ms | a `WorkbenchCompressibleObjectTree` (with list, model, listeners) is created for every turn's file card while drawing |
| B4 | Sidebar list re-splices on every switch | `AgentHomePane.refresh` 22 ms/switch (cache hit), 148 ms in the new-chat path | the shown-chat change triggers a whole tree `setChildren` for 394 chats instead of re-rendering two rows |
| B5 | Layout thrash after a switch / new chat | new chat: titlebar `fit` → `overflows` 132 ms, composer `measure` 145 ms, `voltChartsRuntime.isLightTheme` 93 ms, `isWindowNarrow` 27 ms | geometry/computed-style reads interleaved with writes; each read after a write forces layout again (titlebar fit loops levels) |
| B6 | Per-frame layout reads while scrolling | scroll profile: `syncStuckTurns` 497 ms total (getBoundingClientRect 508 ms self), turn nav `rectAt` 110 ms; 210 layouts / 4.4 s | sticky-card and turn-nav state recomputed from element rects every scrolled frame |
| B7 | Scrolling is main-thread scrolling | `ScrollableElement` handles wheel in JS (`onMouseWheel` 101 ms) | wheel → JS → `setScrollPosition` → DOM write; a busy main thread (streaming, a switch) stalls scrolling. Native overflow scrolling runs on the compositor thread |
| B8 | Dev build inflates every number | `trackDisposable` 9–43 ms per switch/new chat | `GCBasedDisposableTracker` (leak tracking) runs only in dev; final numbers must come from a packaged build |

## 4. Experiments run for this plan

**E1. Showing a parked chat: re-insert vs `content-visibility: hidden` vs `display: none`** (`bench/cvExp.mjs`,
real chat DOM cloned in place, median of 8):

| Chat (elements) | re-insert fragment (today) | `content-visibility: hidden → visible` | `display: none → block` |
|---:|---:|---:|---:|
| 6,004 (all 384 turns drawn) | 582 ms | 2.9 ms | 355 ms |
| 834 | 9.2 ms | 0.6 ms | 5.4 ms |
| 1,318 | 1.9 ms | 0.7 ms | 1.9 ms |

A hidden-but-attached subtree keeps its layout, so showing it is a paint, not a layout: 3–200× on this
step. (Real stashes undraw to 12 exchanges, so the 582 ms case overstates today's cost; the measured
in-situ cost of that step is the ~52 ms in B2.)

**E2. Stash hit vs miss** (`bench/switchBench.mjs`): warm p50 60 ms when every revisit hits, 163 ms when
the rotation exceeds the 8-panel cap.

## 5. Plan (prioritized)

Each item lists the bottleneck, change, expected effect, complexity and risks. "Measured" means a
number from this audit; "estimate" is labelled as such and must be confirmed by the benchmark before
any claim.

### Phase 1: instant warm switching (highest impact, contained in `agentEditor.ts` / `agentPanels.ts`)

**P1. Park chats attached and hidden instead of detached** (B2, E1)
- Change: keep each parked thread's root in the scroll container as a sibling with
  `content-visibility: hidden` (plus `inert`, `aria-hidden`), swap visibility on switch; keep the
  existing budget/LRU eviction (16 chats / 150k elements / 15 min), evicting to a fragment or dropping.
- Expected: the re-insert step 52 ms → ~1–3 ms (measured E1 ratio); warm switch p50 60 → ~20 ms
  (estimate).
- Complexity: medium. Code paths touching `threadInner` assume one child root; observers
  (`observeTailExchange`, IntersectionObservers, sticky cards) must target the shown root only.
- Risks: retained layout objects cost memory per parked chat (to measure; budget may need lowering);
  hidden roots must stay out of find, focus and the accessibility tree (`inert`); stale parked views
  still redraw via the existing `stale` flag.

**P2. Decouple the parked view from the input's lifetime** (B1)
- Change: key the stash by session id and validate on adopt by transcript identity/version instead of
  dropping on `onWillDispose`; or raise `MAX_BACKGROUND_AGENT_PANELS` to the stash size and make both
  memory-aware (`navigator.deviceMemory`, element budget).
- Expected: 12-chat rotation p50 163 → ~60 ms today (measured hit/miss gap), ~20 ms with P1 (estimate).
- Complexity: low–medium. Risk: a parked view outliving its input must never be adopted by a
  different input with a different transcript (session isolation): adopt only on an exact session-id
  and message-array/version match, as `adoptStashedThread` already checks.

**P3. Remove forced layouts from the switch path** (B5)
- Change: one read phase then one write phase per frame for `syncThreadScroll`, `syncUserPromptClamp`,
  composer `measure`, titlebar `fit`; cache the composer's measured height per chat and the titlebar
  fit level per (title, width); compute `isLightTheme` from the theme service, not `getComputedStyle`.
- Expected: tens of ms on cache hits and up to ~100+ ms on new chats (attributed self time above);
  exact gain only after the read/write split, because forced-layout time moves between readers.
- Complexity: medium; many small sites. Risk: layout bugs when a cached measure goes stale (resize,
  zoom, font change must invalidate).

**P4. Sidebar: update rows, not the tree** (B4)
- Change: on shown-chat change, re-render the old and new rows (`rerender(element)`) and move focus;
  keep `setChildren` for real model changes. `scheduleRefresh` already debounces; the shown-chat path
  calls `refreshNextFrame`.
- Expected: ~22 ms per warm switch, more on new chat (measured self/total).
- Complexity: low. Risk: highlight desync, the bug PR #61 fixed; follow `onDidChangeShownAgentChat`
  only.

### Phase 2: cold switches and new chats

**P5. Lazy files-card trees** (B3): draw the turn's file list as static rows; create the
`WorkbenchCompressibleObjectTree` on first hover/focus/expand or when the card scrolls into view.
Expected: up to ~48 ms per full draw of a chat with file cards (measured). Risk: keyboard navigation
and context menus must still work on first interaction.

**P6. Ready-made new chat**: keep one empty chat view built and laid out in the background (as
`volt.window.keepNextWindowReady` does for windows), so New Chat is a swap; skip the titlebar fit loop
and the sidebar full refresh on that path. Target < 50 ms (382 ms today, measured). Risk: the spare
must take the current project/model/branch at click time.

**P7. Cold-open budget**: `first screen` and `tail first` already exist; profile a cold open of the
192-turn chat on a packaged build and remove what remains above 150 ms.

### Phase 3: scrolling

**P8. No layout reads per scrolled frame** (B6): sticky-card and fade state from an
`IntersectionObserver` on sentinels and from heights cached at draw time; turn navigator from cached
offsets refreshed on resize/redraw. Expected: removes ~0.7–1.4 s script and ~210 forced layouts per
5–7 s of scrolling (measured); frame p95/p99 to be re-measured.

**P9. Compositor scrolling for the transcript** (B7): replace the JS-driven `ScrollableElement` on the
transcript with native `overflow-y: auto` (passive listeners only, styled overlay scrollbar), as the
existing `adoptNativeScroll` partly does. Expected: scrolling keeps the display rate while the main
thread is busy. Not measured yet: build a prototype and run `scrollBench.mjs` with a synthetic
main-thread load (and while a reply streams) before deciding. Risk: VS Code scrollbar look,
smooth-scroll behaviour, the follow-tail logic and `stickToBottom`.

### Phase 4: measurement, budgets, telemetry

**P10. Benchmarks in the repo + budgets**: move `bench/*.mjs` into `build/volt/perf/` next to
`startupBench.mjs` / `workloadBench.mjs`; budgets: warm switch p95 < 50 ms, cold switch p95 < 150 ms,
new chat < 50 ms, scroll frame p99 < 17 ms, prompt visible < 100 ms; run on a packaged build
(`vscode-darwin-arm64-min`) because of B8.

**P11. Local performance panel, telemetry off by default**: today `telemetry.telemetryLevel` defaults to
`on` but the product has no telemetry endpoint, so nothing is sent; the setting misleads. Add a Volt
"Share anonymous performance metrics" setting, default off, that only ever sends aggregate timings
(switch/new-chat/scroll p50/p95, no prompts, code, paths or chat titles), and a local view of the same
numbers from the `[volt switch]` lines that works with it off.

### Considered and deprioritized for now (not measured in this pass)

- Startup (Hyperlane-style deferral): use `build/volt/perf/startupBench.mjs` on a packaged build first.
- Worktrees (Worktrunk-style copy-on-write `node_modules`): only if worktree creation shows up in the
  new-chat path; it did not in this benchmark (no project worktree was created).
- Indexing (Cursor-style Merkle trees): Volt's code index runs in the agent server; no switch or
  scroll profile showed it.
- `workbench.experimental.usePerformanceMode`: not in this source tree or VS Code's documentation; the
  only mention found is a DEV Community post. Not applied.
- Extension host, terminals, git, IPC latency at 100 concurrent agents: earlier work (PR #61) covered
  agent-server patch rates; not re-measured here.

## 6. What "10,000×" can mean here

End-to-end, a switch cannot get faster than one frame (8.3 ms at 120 Hz). From 163 ms (12-chat p50)
that is at most ~20×; from 382 ms for a new chat ~45×. The large ratios are per step: re-inserting a
parked 6k-element chat (582 ms) vs flipping `content-visibility` (2.9 ms) is 200× (E1). The research
could not reach the referenced X post or video (blocked by a network proxy); the author's nearest
public work (ZeroKit) draws the whole UI with Metal and reports 111 FPS scrubbing a 100 MB transcript,
which is a different rendering architecture from an Electron DOM app.

## 7. Reproduce

1. Profile: copy `~/Library/Application Support/code-oss-dev/User/agentSessions` and `settings.json`
   into `/tmp/vperf-ud/User/` (no `voltOrchestrator`, no `globalStorage`).
2. `VSCODE_SKIP_PRELAUNCH=1 ./scripts/code.sh --user-data-dir /tmp/vperf-ud --remote-debugging-port=9971 --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-background-timer-throttling`
3. `node bench/cdp.mjs 9971 eval "$(cat bench/grab.js)" & node bench/keys.mjs 9971 F1 Escape` (grabs services).
4. `node bench/switchBench.mjs 9971 --chats 12 --rounds 3`, `node bench/profSwitch.mjs 9971 6 4`,
   `node bench/scrollBench.mjs 9971 <longest chat id>`, `node bench/cvExp.mjs 9971 <chat id>`,
   `node bench/newChatBench.mjs 9971 10`.
   Only compare runs from the same session back to back (GPU and agent-server state drift).

## 8. Phase 1 results (implemented)

Measured A/B back to back in the same benchmark window, on a frozen copy of `out/` in `/tmp/vperf-app`
(the dev agent server restarts whenever `out/` changes, and other sessions were compiling into it).
The machine was shared with other benchmarks (load average 20+ late in the session), so wall times
vary between runs; compare rows within a table, not with section 2.

**Warm switch, rotation of the 12 longest chats** (`bench/ab2.sh`, 36 switches per run, two runs each):

| Build | p50 | p95 | p99 | Parked view reused |
|---|---:|---:|---:|---|
| Original (cap 8) | 299 / 426 ms | 1,916 / 1,864 ms | 2,780 / 2,898 ms | 1 of 77 |
| P2 (cap 15) | 162 / 146 ms | 531 / 560 ms | 2,195 / 754 ms | 36 of 36 |
| P1 + P2 | 69 / 51 ms | 188 / 92 ms | 192 / 104 ms | 36 of 36 |

**P1 (park attached, hidden)**: the largest style pass of a switch went 89 ms → 15 ms and layouts are
≤ 1 ms each (trace). A first version moved the parked element back to the front (`insertBefore`) and
made switches slower (the move drops the layout); a second showed `has-turns` toggling off and on
inside a switch, restyling the whole chat. Both are fixed and covered by comments.

**P4 (unchanged sidebar tree not set again)**, switching among chats visible in the sidebar
(`VISIBLE=1 bench/profSwitch.mjs`): sidebar work 34 ms → 0.6 ms per switch (refresh 21.7 ms + layout
12.5 ms before). No effect when the shown chat is past a group's first page: the tree then pins it
into the page, so it really changes.

**P3 (one composer layout per switch)**, load-independent counts per warm switch (`bench/countSwitch.mjs`):

| | composer layout passes | forced layouts | style passes |
|---|---:|---:|---:|
| before | 3.3 | 23 | 34.6 |
| after | 1.0 | 16 | 22.9 |

**Memory** with 15 chats parked (16 cycled): JS heap 235 MB, 35k DOM nodes, renderer RSS 786 MB (dev
build). The old fragment stash after cycling 12 chats: JS heap 230 MB. Renderer RSS was not A/B'd.

**Correctness checks** (benchmark window): across 18 switches exactly one transcript is shown, every
parked one is `inert`, `aria-hidden` and 0 px tall, the same element comes back for each chat and no two
chats share one; the shown chat's queries see 19 sent messages while 316 sit parked in the same
scroller. Scrolling the 192-turn chat pins its prompt; no pinned marks remain in parked chats.

**Tests**: all 124 voltAgent browser test files, 1011 passing, 1 failing (the sidebar's ticket-grouping
test in `agentHomeModel.test.ts`; that file carries 165 uncommitted lines of earlier ticket work, and this
change only adds an optional field to its row type). New test: a parked transcript stays in the
scroller, hidden and out of reach, and shows again as it was.

**Changes**
- `workspace/agentPanels.ts`: `MAX_BACKGROUND_AGENT_PANELS` 8 → 15 (halved at ≤ 4 GB), startup
  preload kept at 8; `agentIdeWorkspace.ts` uses the same limit.
- `editor/agentThreadView.ts`: per-chat `content` element, `parkContent` / `unparkContent`,
  `onDidChangeContent`; sticky-card and exchange reads use the shown content.
- `editor/agentEditor.ts`: transcript reads/writes go to `threadContent`; the stash parks the element
  in place; `has-turns` re-checked after the switch's task; one composer layout per switch.
- `editor/agentTurnNav.ts`, `jobs/agentJobWaitRows.ts`, `automations/agentStandingOrderRows.ts`: follow
  the shown chat's content.
- `media/agentEditor.css`: `.volt-agent-thread-chat` carries the gap and child rules; parked ones are
  `content-visibility: hidden`.
- `home/agentHomePane.ts`: an unchanged tree is not set again.
- `editor/agentThreadWindow.ts`: `keepExchangeHeights` removed (it existed because parked exchanges left
  the document; they no longer do).

**Behaviour changes callers may notice**: up to 15 left chats stay open in the background (was 8), so
more transcripts stay in memory and keep receiving server patches at the background rate (1 s);
`AgentJobWaitRows` and `AgentStandingOrderRows` constructors take a getter and a change event instead
of an element; `AgentThreadView.inner` is the scroller, and exchanges now live in `content`.
