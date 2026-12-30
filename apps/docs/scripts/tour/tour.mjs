#!/usr/bin/env node
// Captures the landing page's product tour ("Click through volt") from a real Volt run on Volt's own
// repository, so the tour can be rebuilt for every release with one command:
//
//   node apps/docs/scripts/tour/tour.mjs [--keep] [--port 9566] [--root /private/tmp/vtour]
//                                        [--only compose,graph] [--reuse]
//
// --only recaptures just those screens and keeps the rest of src/lib/tour.json as it is; --reuse
// drives a test instance that is already running (from an earlier --keep) instead of starting one.
//
// From the repo root, with the dev build compiled (`out/` current) and the Grok CLI logged in. It
//   1. clones this repo into <root>/volt (a throwaway copy: the agent's edit never touches your tree),
//   2. starts a fresh Volt test instance on it (launch.mjs; a real window on your desktop, don't type in it),
//   3. runs each screen's scene through capture.mjs: a real agent turn, its diff, Git Graph, a merged PR,
//   4. records where each step's hotspot is (capture.mjs `mark` steps), so the tour follows UI changes,
//   5. writes public/tour/<screen>.webp and src/lib/tour.json, which the landing page's tour reads,
//   6. stops the instance (--keep leaves it running to look around).
// Look at every image before committing: the PR screen shows a real pull request from GitHub.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const repo = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const docs = join(repo, "apps/docs");
const shots = join(docs, "scripts/shots");
const root = resolve(opt("root", "/private/tmp/vtour"));
const port = opt("port", "9566");
const project = join(root, "volt");
const raw = join(root, "raw");
const scenes = join(root, "scenes");
const SIZE = [1440, 900];
const ONLY = opt("only", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const REUSE = args.includes("--reuse");

/**
 * Runs before every mark and shot: error cards (a rate limit, a failed request) never belong in the
 * tour, so they are hidden, and the count is printed so a bad take can be redone.
 */
const SCRUB = {
  eval: `(() => {
    const bad = /^(Something went wrong|Request ID: [0-9a-f-]{8,})/;
    let hidden = 0;
    for (const el of document.querySelectorAll('.monaco-workbench *')) {
      if (el.children.length > 3 || !bad.test((el.innerText || '').trim())) continue;
      let card = el;
      for (let i = 0; i < 6 && card.parentElement; i++) {
        const p = card.parentElement, cs = getComputedStyle(p);
        card = p;
        if (parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderRadius) > 0) break;
      }
      if (card.style.display !== 'none') { card.style.display = 'none'; hidden++; }
    }
    return 'SCRUB ' + hidden;
  })()`,
};

/** What the agent is asked to do in the tour: small, real and checkable in under a minute. */
const PROMPT =
  "Add a --help flag to apps/docs/scripts/shots/launch.mjs that prints its usage and exits, then run it to check.";
/** The merged pull request the last screen opens, by its title. */
const PR_TITLE =
  "feat(agent-ui): native components agents compose, update and act on in a reply";
const SETTINGS = {
  "window.dialogStyle": "custom",
  "workbench.startupEditor": "none",
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "security.workspace.trust.enabled": false,
  "extensions.ignoreRecommendations": true,
  "workbench.tips.enabled": false,
  "volt.agent.defaultModel": "agent:seed-grok:grok-4.7",
};

const WORKBENCH_TEXT =
  "(document.querySelector('.monaco-workbench')?.innerText || '')";
const AWAY = { move: [200, 700] };
const CLEAR = {
  palette: "Notifications: Clear All Notifications",
  optional: true,
  after: 600,
};

/** Opens a menu, then moves the pointer off it so no hover card covers the shot. */
const settle = (ms = 600) => [AWAY, { wait: ms }];
/** The left rail's pages, by their icon's place in the 1440×900 window (their names also match other text). */
const RAIL = {
  chats: { clickAt: [24, 53], after: 1800 },
  fleet: { clickAt: [24, 84], after: 2500 },
  prs: { clickAt: [24, 144], after: 4000 },
  automations: { clickAt: [24, 174], after: 2500 },
};
const CLOSE = { key: "Escape", after: 500 };
/** Hides status bar warnings that only this dev build shows. */
const TIDY = {
  eval: `(() => { for (const el of document.querySelectorAll('.statusbar-item')) if (/Unsigned|helpers/i.test(el.innerText)) el.style.display = 'none'; return 1 })()`,
};
/** The prompt for the canvas screen: a small UI the agent designs from scratch. */
const CANVAS_PROMPT =
  "Design a tic-tac-toe game UI on the canvas: a 3×3 board with a few X and O moves played, whose turn it is, a score bar for X, O and draws, and a New Game button. Dark theme, one desktop frame.";

/**
 * The tour, screen by screen and in tour order. `scene` gets the window to the screen (capture.mjs
 * steps, run in this order on one window, so a scene starts where the last one ended); each step's
 * `mark` finds its hotspot on the shot, and `zoom` is how far the tour moves in on it (1 is the whole
 * window). Screens with the same `part` share a tab: a picker shown closed, then open.
 * `optional` screens (a live agent turn that may not finish) are left out when they fail.
 */
const SCREENS = [
  {
    id: "compose",
    part: "Ask",
    alt: "Volt's new chat on Volt's own repository: the prompt to add a --help flag to launch.mjs typed in the composer, with the model, the main branch, This Mac and Full access around it",
    scene: [
      { waitFor: `/Plan New Idea/.test(${WORKBENCH_TEXT})`, timeout: 120000 },
      { wait: 3000 },
      CLEAR,
      { click: "Plan, Build, / for skills, @ for context" },
      { type: PROMPT },
      { move: [1300, 120] },
      { wait: 700 },
    ],
    steps: [
      {
        // the composer is an editor whose text isn't in innerText, so mark its box
        mark: { selector: ".volt-agent-input-box" },
        zoom: 1.6,
        eyebrow: "Describe it",
        body: "Type what you want done, in plain words. Here it's Volt's own repo.",
      },
      {
        mark: { find: "Grok 4.7" },
        zoom: 2,
        eyebrow: "Any model",
        body: "Click the model to pick another one.",
      },
    ],
  },
  {
    id: "compose-model",
    part: "Ask",
    alt: "The model picker open over the composer: tabs for each provider, with Claude's models listed, Opus 5.6 to Haiku 4.5",
    scene: [
      { click: "Grok 4.7", after: 1200 },
      // Claude's tab has the longest list
      { click: "Claude", in: ".monaco-workbench", optional: true, after: 900 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "Opus 5.6 Medium" },
        zoom: 1.7,
        eyebrow: "Claude, Codex, Grok, Gemini",
        body: "Every provider has a tab, on the plan you already pay for. Star the ones you use.",
      },
    ],
  },
  {
    id: "compose-where",
    part: "Ask",
    alt: "The Run on menu open: This Mac, New Worktree, New AWS Machine, Connect a Computer and Volt Relay",
    // pick Sonnet in the open picker (the tour's turns run on it), which also closes the picker
    scene: [
      { click: "Sonnet 5.6 Medium", after: 1500 },
      CLOSE,
      { click: "This Mac", after: 1200 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "New Worktree" },
        zoom: 1.8,
        eyebrow: "Where it runs",
        body: "This Mac, a fresh worktree, an AWS machine or another computer you own.",
      },
    ],
  },
  {
    id: "compose-aws",
    part: "Ask",
    alt: "New AWS Machine's menu beside the Run on menu: search a size, or set up AWS machines",
    scene: [{ hover: "New AWS Machine", after: 1500 }],
    steps: [
      {
        mark: { match: "^Set Up AWS Machines" },
        zoom: 1.8,
        eyebrow: "A machine in the cloud",
        body: "Start an AWS machine by size, billed by the hour, and the chat runs there.",
      },
    ],
  },
  {
    id: "compose-access",
    part: "Ask",
    alt: "The access menu open: Supervised, Auto-accept edits, Auto and Full access, then the sandbox choices",
    scene: [CLOSE, CLOSE, { click: "Full access", after: 1200 }, ...settle()],
    steps: [
      {
        mark: { find: "Supervised" },
        zoom: 1.6,
        eyebrow: "How much it may do",
        body: "Ask before every command, accept edits, or let it run. A sandbox keeps writes in the project.",
      },
    ],
  },
  {
    id: "compose-branch",
    part: "Ask",
    alt: "The branch menu open: create a branch, check one out, and the repository's branches and tags",
    scene: [
      CLOSE,
      {
        click: "main",
        in: ".monaco-workbench",
        optional: true,
        after: 1200,
      },
      ...settle(),
    ],
    steps: [
      {
        mark: { match: "^Create new branch" },
        zoom: 1.7,
        eyebrow: "Any branch",
        body: "Start on a branch, make a new one, or check out a tag.",
      },
    ],
  },
  {
    id: "turn",
    part: "Watch",
    alt: "The agent's finished turn: the files it explored, its two edits to launch.mjs as inline diffs, the commands it ran, its check, and a 1 File Changed card above Commit & Push",
    scene: [
      CLOSE,
      { click: "Send" },
      { wait: 8000 },
      {
        waitFor: `!/Working|Thinking/.test(${WORKBENCH_TEXT}.slice(0, 20000))`,
        timeout: 360000,
      },
      { wait: 3000 },
      CLEAR,
      // the side toolbar's System stats are this Mac's, not the tour's
      { click: "SYSTEM", optional: true, after: 500 },
      ...settle(900),
    ],
    steps: [
      {
        // "Ran 2 commands" or "Explored 1 search, ran 2 commands"
        mark: { match: "[Rr]an \\d+ commands?$", optional: true },
        zoom: 1.5,
        eyebrow: "Watch it work",
        body: "Every file it reads, command it runs and edit it makes shows up as it happens.",
      },
      {
        mark: { match: "^\\d+ Files? Changed$" },
        zoom: 1.6,
        eyebrow: "What changed",
        body: "Each turn ends with the files it touched, ready to review.",
      },
      {
        mark: { find: "Commit & Push" },
        zoom: 1.8,
        eyebrow: "Ship it",
        body: "Commit, push and open the pull request without leaving the chat.",
      },
    ],
  },
  {
    id: "diff",
    part: "Review",
    alt: "The turn's review panel beside the chat: the diff of launch.mjs with Undo All, Keep All, Find Issues and Commit & Push",
    scene: [{ click: "Review Changes", after: 3500 }, ...settle(1000)],
    steps: [
      {
        mark: { find: "Keep All" },
        zoom: 1.5,
        eyebrow: "Review the diff",
        body: "Keep the turn's changes or undo them, file by file.",
      },
      {
        mark: { find: "Find Issues" },
        zoom: 1.7,
        eyebrow: "Catch issues first",
        body: "Find Issues has an agent read the diff before you commit.",
      },
    ],
  },
  {
    id: "files",
    part: "Files",
    alt: "The file tree beside the chat with apps/docs open, and a source file open in the editor",
    scene: [
      // the tour's chat, with the file tree open on its Explorer tab and every folder collapsed
      { clickMatch: "^Add --help flag", optional: true, after: 2000 },
      { click: "Show Explorer Sidebar", optional: true, after: 2000 },
      {
        click: "Explorer",
        in: ".monaco-workbench",
        optional: true,
        after: 1200,
      },
      // Go to File opens it, and the tree expands to it ("docs" and "scripts" also sit at the root)
      { key: "Cmd+P", after: 600 },
      { type: "apps/docs/scripts/shots/launch.mjs" },
      { wait: 1500 },
      { key: "Enter", after: 3000 },
      TIDY,
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "launch.mjs" },
        zoom: 1.5,
        eyebrow: "Every file, one click away",
        body: "Browse the project beside the chat and open any file in the editor.",
      },
    ],
  },
  {
    id: "graph",
    part: "History",
    alt: "Git Graph on Volt's repository: commit activity by week, then branches, merges and commit messages with their authors",
    scene: [
      RAIL.chats,
      // close the file tree the last screen opened
      { click: "Hide Explorer Sidebar", optional: true, after: 800 },
      { palette: "Git Graph", after: 3000 },
      // the graph fills in as git answers; wait for a screenful of commits
      {
        waitFor: `[...document.querySelectorAll('.monaco-workbench *')].filter(e => e.children.length === 0 && /^(feat|fix|style|docs|chore|refactor|perf|test|Merge)\\b/.test(e.textContent)).length > 15`,
        timeout: 60000,
      },
      ...settle(1500),
    ],
    steps: [
      {
        mark: { match: "^All Branches$" },
        zoom: 1.35,
        eyebrow: "Your whole history",
        body: "Git Graph shows every branch and commit, who wrote it and which agent helped.",
      },
    ],
  },
  {
    id: "graph-commit",
    part: "History",
    alt: "A commit open in Git Graph: its author, message, the file it changed, and Open Changes, Explain and Review",
    scene: [
      { clickMatch: "^(feat|fix|style|docs)\\(", after: 2500 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "Explain" },
        zoom: 1.7,
        eyebrow: "Ask about any commit",
        body: "Open a commit to see its files, then have an agent explain or review it.",
      },
    ],
  },
  {
    id: "pr",
    part: "Pull requests",
    alt: "Volt's pull request view on merged pull request #118: its title, branch, 16 checks passing, the Summary, Code, Timeline, AI Summary, Visualizer and Tests tabs, and Deep Dive",
    scene: [
      CLOSE,
      RAIL.prs,
      { click: "Merged", after: 2000 },
      // a fresh profile syncs the list from GitHub first
      {
        waitFor: `${WORKBENCH_TEXT}.includes(${JSON.stringify(PR_TITLE)})`,
        timeout: 90000,
      },
      { click: PR_TITLE, after: 7000 },
      { move: [1300, 860] },
      { wait: 1200 },
    ],
    steps: [
      {
        mark: { match: "^\\d+ checks passing$" },
        zoom: 1.6,
        eyebrow: "Pull requests, inside",
        body: "Checks, code, timeline and tests for every pull request, next to your chats.",
      },
      {
        mark: { find: "AI Summary" },
        zoom: 1.8,
        eyebrow: "Understand any change",
        body: "AI Summary, Visualizer and Deep Dive explain a pull request before you merge it.",
      },
    ],
  },
  {
    id: "pr-summary",
    part: "Pull requests",
    optional: true,
    alt: "The pull request's AI Summary: what it changes, how, and what to check, written by an agent",
    scene: [
      { click: "AI Summary", after: 3000 },
      { click: "Summarize", after: 3000 },
      // the summary is written by a model; give it time, then shoot whatever it has
      {
        waitFor: `!/Summarizing/.test(${WORKBENCH_TEXT}) && (${WORKBENCH_TEXT}.match(/Not summarized yet/g) || []).length < 4`,
        timeout: 240000,
      },
      { move: [1300, 860] },
      { wait: 1200 },
    ],
    steps: [
      {
        mark: { find: "AI Summary" },
        zoom: 1.4,
        eyebrow: "A summary you can trust",
        body: "What the pull request changes and what to check, before you read a line of code.",
      },
    ],
  },
  {
    id: "canvas",
    part: "Canvas",
    optional: true,
    alt: "A tic-tac-toe game UI the agent designed on Volt's canvas, beside the chat that asked for it",
    scene: [
      RAIL.chats,
      { click: "Hide Explorer Sidebar", optional: true, after: 800 },
      { click: "New Chat (⌘N)", after: 2500 },
      { clickMatch: "^(Grok|Sonnet|Opus|Haiku|Fable) \\d", after: 1200 },
      { click: "Claude", in: ".monaco-workbench", optional: true, after: 900 },
      { click: "Sonnet 5.6 Medium", after: 1200 },
      { click: "Plan, Build, / for skills, @ for context" },
      { type: CANVAS_PROMPT },
      { click: "Send" },
      { wait: 10000 },
      {
        waitFor: `!/Working|Thinking/.test(${WORKBENCH_TEXT}.slice(0, 20000))`,
        timeout: 420000,
      },
      { wait: 4000 },
      CLEAR,
      // the canvas card, whole and in the middle of the transcript
      {
        eval: "(() => { const t = [...document.querySelectorAll('.monaco-workbench *')].find(e => e.children.length === 0 && /^Tic-tac-toe$/i.test(e.textContent.trim())); t?.scrollIntoView({ block: 'center' }); return !!t })()",
      },
      ...settle(1000),
    ],
    steps: [
      {
        mark: { selector: "iframe, webview, .volt-canvas", optional: true },
        zoom: 1.3,
        eyebrow: "Design on a canvas",
        body: "Ask for screens and the agent draws them as real UI you can click, move and comment on.",
      },
    ],
  },
  {
    id: "sidebar",
    part: "Sidebar",
    alt: "The chat sidebar's Filter and sort menu: grouping, ordering, and filters for status, pull request, environment and source",
    scene: [
      CLOSE,
      RAIL.chats,
      { click: "Filter and sort", after: 1200 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "Grouping" },
        zoom: 1.6,
        eyebrow: "Find any chat",
        body: "Group and filter chats by status, pull request, machine or source; artifacts sit under the chat that made them.",
      },
    ],
  },
  {
    id: "browser",
    part: "Browser",
    alt: "getvolt.dev open in Volt's browser in comment mode: the hero heading selected with a note for the agent",
    scene: [
      RAIL.chats,
      // the toolbar positions below assume the file panel is closed
      { click: "Hide Explorer Sidebar", optional: true, after: 800 },
      { palette: "Open Browser", after: 3500 },
      // the address bar of the browser that opened in the right panel
      { clickAt: [1150, 57], after: 500 },
      { type: "getvolt.dev" },
      { key: "Enter", after: 8000 },
      ...settle(),
    ],
    steps: [
      {
        mark: { selector: "webview", optional: true },
        zoom: 1.4,
        eyebrow: "A browser beside the chat",
        body: "Open your site next to the agent that builds it. Here it's getvolt.dev.",
      },
    ],
  },
  {
    id: "browser-comment",
    part: "Browser",
    alt: "A comment on getvolt.dev's hero heading in Volt's browser, with the note typed in the comment composer",
    scene: [
      // comment mode: the pen in the browser toolbar (it has no label)
      { clickAt: [1317, 57], after: 1500 },
      { clickAt: [1300, 700], after: 1500 },
      { type: "Make this heading say what Volt does in one line" },
      { wait: 800 },
    ],
    steps: [
      {
        mark: { match: "^Make this heading say", optional: true },
        zoom: 1.6,
        eyebrow: "Point at it",
        body: "Click anything on the page and say what to change; the agent gets the element and your note.",
      },
    ],
  },
  {
    id: "machines",
    part: "Machines",
    alt: "Fleet's Machines tab: running machines, spend and hours, and Add a Machine with New AWS Machine and Connect a Computer",
    scene: [
      CLOSE,
      CLOSE,
      RAIL.fleet,
      { click: "Machines", after: 2000 },
      ...settle(),
    ],
    steps: [
      {
        mark: { match: "^New AWS Machine" },
        zoom: 1.5,
        eyebrow: "Your fleet",
        body: "Every machine your agents run on, what it costs, and a new one in two clicks.",
      },
    ],
  },
  {
    id: "machines-connect",
    part: "Machines",
    alt: "Connect a Computer: copy npx volt-run --host 0.0.0.0, run it on the other computer, and open its pairing link here",
    scene: [{ click: "Connect a Computer…", after: 2500 }, ...settle()],
    steps: [
      {
        mark: { match: "^Copy the Command" },
        zoom: 1.6,
        eyebrow: "Your own computers",
        body: "Run one command on another Mac, PC or server, or your phone, and pair it here.",
      },
    ],
  },
  {
    id: "issues",
    part: "Issues",
    alt: "Fleet's Issues tab on Volt's GitHub issues: four open issues in Backlog, with the selected issue's status, assignee and progress beside them",
    scene: [
      CLOSE,
      RAIL.fleet,
      { click: "Issues", after: 3000 },
      // only Volt's own repository
      { click: "All repositories", after: 1200 },
      { clickMatch: "^LeulAria/volt$", after: 1500 },
      { clickMatch: "^Tab prediction spends", after: 1800 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "Start Agent" },
        zoom: 1.5,
        eyebrow: "Issues, with agents",
        body: "GitHub, Linear, Jira and more in one list. Start an agent on any issue and follow it to a pull request.",
      },
    ],
  },
  {
    id: "issue-detail",
    part: "Issues",
    alt: "An issue open in full: its description, status and the agent, branch and pull request that work on it",
    scene: [{ click: "Show Detail", after: 2500 }, ...settle()],
    steps: [
      {
        mark: { match: "^Tab prediction spends", optional: true },
        zoom: 1.3,
        eyebrow: "The whole story",
        body: "Open an issue to read it, then see the chat, machine, branch and pull request that came from it.",
      },
    ],
  },
  {
    id: "automations",
    part: "Automations",
    alt: "Volt's Automations page in Week view: a calendar of scheduled agents, with Workflows and New Automation",
    scene: [
      CLOSE,
      RAIL.automations,
      { click: "Week", after: 2000 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "Week" },
        zoom: 1.4,
        eyebrow: "Agents on a schedule",
        body: "See every scheduled agent on a calendar. Click a slot to schedule one there.",
      },
    ],
  },
  {
    id: "automation-trigger",
    part: "Automations",
    alt: "A new automation's trigger menu: Scheduled, GitHub, GitLab, Slack, Microsoft Teams, Sentry, Linear, Jira and more",
    scene: [
      CLOSE,
      RAIL.automations,
      // the list page may still be scrolled down from the calendar
      {
        eval: "(() => { for (const el of document.querySelectorAll('.monaco-workbench *')) if (el.scrollTop > 0) el.scrollTop = 0; return 1 })()",
      },
      { click: "New Automation", after: 2500 },
      { click: "Add Trigger", after: 1500 },
      { click: "Scheduled", after: 1500 },
    ],
    steps: [
      {
        mark: { find: "Daily" },
        zoom: 1.5,
        eyebrow: "Daily, weekly or on an event",
        body: "Run it every morning, every Monday, or when a PR opens, a Sentry issue fires or a ticket moves.",
      },
    ],
  },
  {
    id: "automation-schedule",
    part: "Automations",
    alt: "A new automation with two triggers, every day at 09:00 and every week, and its instructions for the agent",
    scene: [
      { click: "Daily", after: 1800 },
      { click: "Add Trigger", after: 1500 },
      { click: "Scheduled", after: 1200 },
      { click: "Weekly", after: 1800 },
      // the instructions box is an editor: focus its text area
      {
        eval: "(() => { const ta = [...document.querySelectorAll('.monaco-workbench textarea')].filter(t => t.getBoundingClientRect().width > 0).pop(); ta?.focus(); return !!ta })()",
      },
      {
        type: "Read yesterday's merged pull requests and post a short summary of what shipped.",
      },
      ...settle(),
    ],
    steps: [
      {
        mark: { match: "^Every day$", optional: true },
        zoom: 1.6,
        eyebrow: "Set it and forget it",
        body: "Pick when it runs, tell the agent what to do, and it works while you're away.",
      },
    ],
  },
  {
    id: "workflows",
    part: "Automations",
    alt: "Volt's Workflows page: chain agents, checks and git steps on a canvas, with templates to start from",
    scene: [
      CLOSE,
      CLOSE,
      RAIL.automations,
      // the last screen left an unsaved automation; leave it
      { click: "Discard", optional: true, after: 1200 },
      {
        eval: "(() => { for (const el of document.querySelectorAll('.monaco-workbench *')) if (el.scrollTop > 0) el.scrollTop = 0; return 1 })()",
      },
      { click: "Workflows", after: 2500 },
      { click: "Templates", after: 1500 },
      ...settle(),
    ],
    steps: [
      {
        mark: { find: "Templates" },
        zoom: 1.4,
        eyebrow: "Workflows",
        body: "Chain agents, checks and git steps on a canvas, then run them by hand or from an automation.",
      },
    ],
  },
];

const run = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, { encoding: "utf8", ...opts });

/**
 * Stops the test instance and waits until nothing uses its profile. launch.mjs --stop can miss a
 * window, and a second launch on the same profile only hands over to it.
 */
function stopInstance() {
  const ud = join(root, "ud");
  try {
    run("node", [join(shots, "launch.mjs"), "--stop", "--root", root]);
  } catch {}
  for (let i = 0; i < 20; i++) {
    try {
      run("pkill", ["-f", `user-data-dir=${ud}`]);
    } catch {
      return; // nothing left to stop
    }
    execFileSync("sleep", ["1"]);
  }
}

const live = () => {
  try {
    return / — volt"/.test(
      run("curl", ["-s", "--max-time", "3", `localhost:${port}/json/list`]),
    );
  } catch {
    return false;
  }
};
if (REUSE && !live())
  throw new Error(`--reuse: no test instance on port ${port}`);
if (!REUSE) {
  // 1. a fresh copy of this repo, its remote on GitHub so the pull request views work
  rmSync(project, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  run("git", ["clone", "-q", "--depth", "200", `file://${repo}`, project]);
  const origin = run("git", ["-C", repo, "remote", "get-url", "origin"]).trim();
  run("git", ["-C", project, "remote", "set-url", "origin", origin]);

  // 2. a fresh profile and the test instance; it is stopped however the run ends (unless --keep)
  stopInstance();
  process.on("exit", () => {
    if (!args.includes("--keep")) stopInstance();
  });
  rmSync(join(root, "ud"), {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 500,
  });
  mkdirSync(join(root, "ud/User"), { recursive: true });
  writeFileSync(
    join(root, "ud/User/settings.json"),
    `${JSON.stringify(SETTINGS, null, 2)}\n`,
  );
  // Tab prediction runs on the same Grok account and uses up its free quota before the tour's own
  // turns (they then stop with "Rate limited"), so it starts off in the tour's profile.
  mkdirSync(join(root, "ud/User/globalStorage"), { recursive: true });
  run("sqlite3", [
    join(root, "ud/User/globalStorage/state.vscdb"),
    `CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB); INSERT INTO ItemTable VALUES ('volt.prediction.settings', '{"enabled":false}');`,
  ]);
  run("node", [
    join(shots, "launch.mjs"),
    "--root",
    root,
    "--port",
    port,
    "--project",
    project,
  ]);
  // The window first loads under its file URL, then swaps to the workbench ("New Agent — volt"); a
  // connection made before the swap is dropped, so wait for the real title and let it settle.
  for (let i = 0; i < 120; i++) {
    try {
      if (/ — volt"/.test(run("curl", ["-s", `localhost:${port}/json/list`])))
        break;
    } catch {}
    execFileSync("sleep", ["1"]);
  }
  execFileSync("sleep", ["6"]);
} else {
  process.on("exit", () => {
    if (!args.includes("--keep")) stopInstance();
  });
}

// 3-4. each screen: its scene, its marks, its shot
mkdirSync(raw, { recursive: true });
mkdirSync(scenes, { recursive: true });
const out = join(docs, "public/tour");
mkdirSync(out, { recursive: true });
const tourFile = join(docs, "src/lib/tour.json");
const previous =
  ONLY.length && existsSync(tourFile)
    ? JSON.parse(readFileSync(tourFile, "utf8"))
    : null;
const tour = { size: SIZE, screens: [], steps: [] };
const failed = [];
const pct = (n, of) => Math.round((n / of) * 10000) / 100;

for (const screen of SCREENS) {
  if (ONLY.length && !ONLY.includes(screen.id)) {
    // keep what the last run captured for this screen
    const kept = previous?.screens.find((s) => s.id === screen.id);
    if (kept) {
      tour.screens.push({
        ...kept,
        label: screen.label,
        part: screen.part ?? screen.label,
        alt: screen.alt,
      });
      tour.steps.push(...previous.steps.filter((s) => s.screen === screen.id));
    }
    continue;
  }
  const png = join(raw, `${screen.id}.png`);
  const scene = [
    { size: SIZE },
    ...screen.scene,
    SCRUB,
    ...screen.steps.map((s, i) => ({ mark: `${screen.id}-${i}`, ...s.mark })),
    SCRUB,
    { shot: png },
  ];
  const file = join(scenes, `${screen.id}.json`);
  writeFileSync(file, JSON.stringify(scene, null, 2));
  console.log(`· ${screen.id}`);
  let log;
  for (let attempt = 1; ; attempt++) {
    try {
      log = run("node", [join(shots, "capture.mjs"), file, "--port", port], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      break;
    } catch (error) {
      // a dropped connection (the window reloading) is worth one more try; anything else is not
      if (
        attempt > 1 ||
        !/WebSocket connection closed/.test(error.stderr ?? "")
      ) {
        // a live agent turn that did not finish leaves its screen out instead of the whole tour
        // any screen that fails is left out and reported, so one run shows every problem
        failed.push(screen.id);
        const why = (error.stderr ?? "")
          .split("\n")
          .find((l) => /Error/.test(l));
        console.log(`  skipped ${screen.id}: ${why ?? "failed"}`);
        break;
      }
      console.log(`  connection dropped, retrying ${screen.id}`);
      execFileSync("sleep", ["6"]);
    }
  }
  if (!log) continue;
  const scrubbed = log
    .split("\n")
    .map((l) => /SCRUB (\d+)/.exec(l)?.[1])
    .filter(Boolean)
    .reduce((a, n) => a + Number(n), 0);
  if (scrubbed)
    console.log(
      `  hid ${scrubbed} error card(s) on ${screen.id}: look at the shot`,
    );
  const marks = Object.fromEntries(
    log
      .split("\n")
      .filter((l) => l.startsWith("MARK "))
      .map((l) => JSON.parse(l.slice(5)))
      .map((m) => [m.id, m.rect]),
  );
  const webp = join(out, `${screen.id}.webp`);
  run("cwebp", ["-quiet", "-q", "88", png, "-o", webp]);
  tour.screens.push({
    id: screen.id,
    label: screen.label,
    // screens with the same part share one tab in the tour (a picker shown closed, then open)
    part: screen.part ?? screen.label,
    alt: screen.alt,
    src: `/tour/${screen.id}.webp`,
  });
  screen.steps.forEach((s, i) => {
    const r = marks[`${screen.id}-${i}`];
    if (!r) {
      console.log(`  skipped step ${i}: its mark was not found`);
      return;
    }
    const [x, y, w, h] = r;
    tour.steps.push({
      screen: screen.id,
      eyebrow: s.eyebrow,
      body: s.body,
      // the hotspot's centre and box, in percent of the window
      at: [pct(x + w / 2, SIZE[0]), pct(y + h / 2, SIZE[1])],
      box: [pct(x, SIZE[0]), pct(y, SIZE[1]), pct(w, SIZE[0]), pct(h, SIZE[1])],
      zoom: s.zoom,
    });
  });
}

// 5. what the landing page reads
writeFileSync(tourFile, `${JSON.stringify(tour, null, 2)}\n`);
// in Biome's format, so a recapture passes the docs lint as written
try {
  execFileSync("npx", ["biome", "format", "--write", tourFile], {
    cwd: docs,
    stdio: "ignore",
  });
} catch {}
console.log(
  `${tour.screens.length} screens, ${tour.steps.length} steps → public/tour, src/lib/tour.json`,
);

if (failed.length) {
  console.log(`FAILED screens: ${failed.join(", ")} (left out of the tour)`);
  process.exitCode = 1;
}
// 6. the exit handler above stops the instance
console.log(
  args.includes("--keep")
    ? `test instance left running on port ${port}`
    : "test instance stopped",
);
