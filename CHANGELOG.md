# Changelog

All notable changes to Volt are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Volt uses [semantic versioning](https://semver.org/)
while it is below 1.0: expect the minor version to carry breaking changes.

Volt is built on VS Code (Code - OSS 1.105). Changes to that base come from upstream and are not listed here.
Download a build from [Releases](https://github.com/LeulAria/volt/releases). From 0.0.4, Mac builds are signed with an Apple
Developer ID and notarized.

## [0.0.8] - 2026-12-28

A release about where agents run and what they hand back. Cloud machines run a chat on a machine in your own AWS
account or on a computer you already own, in a window whose files and terminals are the machine's, and Fleet gains a
Machines tab with chat import. Tickets connect Linear, Jira, GitHub, GitLab and Trello to chats, and the pull request
view gains test runs, Deep Dive and a Visualizer. Agents' output is kept as versioned artifacts, with office documents
edited in Volt and decks exported as PowerPoint, Motion makes films, decks and 3D scenes from code, a soundscape
follows your agents, and one tool engine stands between every model and Volt's tools. Volt in a browser has every
desktop feature, `npx volt-run` opens tunnels and manages devices, and the documentation site is rebuilt.

### Highlights

- **Cloud machines.** Run a chat on a machine in your own AWS account, or on a computer you already own. Run on lists
  your machines and New AWS Machine, with sizes grouped by family, live prices and the size that fits the prompt
  marked. The chat opens in a window connected to the machine: its agent server, Explorer and terminals are the
  machine's, and this computer's provider keys are never handed to it. A new machine has no inbound network rules and
  connects out through Volt Relay or Tailscale.
- **Machines in Fleet.** A Machines tab lists where chats can run besides this computer, with each machine's state,
  region, size, price and running time. Bring a machine's chats home into this computer's history, and bring its code
  home as a git bundle with its history.
- **Tickets.** Connect Linear, Jira, GitHub, GitLab or Trello. Link a ticket to a chat, start an agent on an issue,
  spin off linked chats, and browse issues as a list or a board on Fleet's Issues tab. An issue page shows its fields,
  its chats and where the work stands: Not started, In progress, In review or Merged.
- **Pull request review.** The PR view gains a Tests tab that plans and runs checks in a temporary worktree of the
  head, Deep Dive to ask about the change and follow the agent through the diff, a Visualizer that draws the change as
  an architecture map you can go into, and a panel of review skills.
- **Artifacts and office documents.** Reports, sheets, decks, pictures and videos an agent produces are kept as
  artifacts with every version, listed in the reply and under the chat. Word, Excel and PowerPoint files preview and
  edit in Volt, versions compare and restore, and a deck exports as PowerPoint.
- **Motion.** Agents make films, promo videos, product shots, decks on reveal.js, posters, social cards and 3D scenes
  from code, show them live beside the chat, check them and render them to MP4, PNG or PDF.
- **Sound.** A soundscape that follows what your agents do, composed on this computer, with cues when an agent needs
  you, a turn finishes or a turn fails, your own audio files, and a player in the title bar.
- **A tool engine.** Every tool call passes through one engine, whichever model made it: it puts right arguments that
  can only be meant one way, answers a call that just failed twice the same way without running it again, retries a
  dropped connection and keeps long results readable in parts.
- **Volt in a browser has every desktop feature.** The web workbench (your Volt address, or `npx volt-run`) now has
  the desktop's pages and tools, and `npx volt-run` opens Cloudflare and SSH tunnels, shows the pairing QR code Add a
  Device shows, and lists and removes paired devices.
- **New documentation site.** The docs are rebuilt into sections (Get Started, Agents and Chats, Workspace, Tools,
  Remote and Cloud, Customize, Security, Reference), with a step-by-step cloud machines guide.

### Added

**Cloud machines**

- Cloud machines are disposable EC2 instances that run Volt's own agent server. Volt launches them through the AWS
  CLI with a persisted launch lifecycle, idempotency tokens and reconcile by tag, and checks user data for credentials
  before it is sent.
- Run on has a Cloud Machines section: the machines Volt launched, New AWS Machine, and Connect a Computer. Picking a
  size launches it at once, and its steps show in the chat's side toolbar.
- A machine window works like a VS Code remote window: files, terminals, search and port forwarding come from the
  machine. `localhost` in its browser is the machine's, with each port forwarded to this computer when first opened.
- Machines connect through Volt Relay or Tailscale. Volt uses Tailscale when a join key is saved and Volt Relay
  otherwise, and a setup and launch popover walks through both.
- Volt Settings has a Cloud Machines page: four ways to connect AWS (a CloudFormation role among them), Check Setup
  with the exact fix for each failed check, your machines with their actions, and defaults.
- A machine's lifetime can be a number of hours, with Extend 1h, or Never. A lifetime is enforced inside the machine
  and by Volt.
- Sign Claude in on the machine from a quick input at the top of its window, with no terminal.
- Bring Code to This Mac clones the machine's project as a git bundle with its history. Only tracked changes are
  committed on the way, so untracked files such as `.env` stay on the machine.
- Fleet's Machines tab lists machines with State, Region, Size, Price, Launched and running time, and the dock shows
  the machine a chat runs on.
- Bring a machine's chats home: the archive is checked, unpacked into a private folder and copied into this
  computer's chat history.
- Each machine is reached through a loopback tunnel that speaks TLS pinned to the machine's certificate and admits
  single-use tickets. Secrets are encrypted with the OS keychain, and machine records hold none.
- New machines build bubblewrap 0.13.1 (checksum-pinned), since Volt's sandbox refuses Ubuntu 24.04's 0.9.0.

**Tickets**

- Volt: Connect Issue Tracker connects Linear, Jira, GitHub, GitLab or Trello. A connection's health reads Connected,
  Sign-in expired, Rate limited, or Unreachable.
- Link a Ticket to This Chat takes a ticket URL or a key such as `#12` or `ENG-12`. The agent reads it with the
  `read_ticket` tool.
- Several chats can work on one ticket. Each linked chat shows whether it is Working, Needs you, has a reply to read
  or is Idle, and Spin Off starts another chat on the same ticket in the same project.
- Fleet's Issues tab lists the issues of your connected trackers as a list or a board, and marks the ones an agent is
  working on or waiting on you for.
- The issue page changes status, assignee, priority, labels and the due date in place, and starts an agent on the
  ticket.
- Volt Settings has an Integrations page for tracker connections. Automation rules act on a ticket when work on it
  starts, a pull request opens, it merges or it fails, and Volt recognizes a ticket in a chat's branch or pull request.

**Pull requests**

- Tests tab: a review agent plans and runs checks for the pull request, with coverage, recommendations and proof
  recordings.
- Deep Dive: ask anything about the change. Ask About This asks about one file, Explain This PR walks through the
  diff, and Follow in Chat scrolls the diff to the files the agent names.
- Visualizer: Generate Map draws the change as an architecture map, each level generated when you open it, with
  Changed only, Isolate, Hide, Show the Code and a Review order.
- A skills panel picks the review skill, and a per-file summary mode shows one line per file instead of its code.

**Artifacts, office documents and Motion**

- At the end of each turn Volt keeps the files the turn produced as artifacts, grouped as Documents, Spreadsheets,
  Presentations, Images, Videos, Audio and Other. One turn makes one version of a file.
- An artifact opens in its own editor with Show Preview and Show Source, View Version History, Compare with Current
  and Restore. How It Was Made says which request and steps made a version and what its checks said.
- Markdown and office documents are edited in place. Spreadsheets show their sheets with Export Sheet as CSV, and
  slide decks step through their slides.
- Export a deck as PowerPoint. Agents work with office files through `office_read`, `office_edit`, `office_file` and
  `office_help`.
- Comment on an artifact as in the browser: select part of it, write the comment or Ask the Agent About This, and
  send the batch to the artifact's chat.
- Motion: a piece is an `.html` file in your project that draws a film, a scene or a set of pages with code. Films
  open in a player with a timeline, decks open as slides, and scenes open to play.
- Motion templates cover films, decks, cards, brochures, product shots, worlds and games, with Three.js and
  Babylon.js for 3D. A check reads a film whole and a deck slide by slide, and the agent fixes what it lists.

**Fleet and the sidebar**

- Background processes: things agents started that keep running are listed in Fleet with their state (Starting,
  Running, Ready, Needs input, Agent is fixing it, Stopping), the chat, running time and exit code. A process that has
  printed nothing for a while is marked quiet.
- Ask about the fleet in an Ask panel, and agents read the fleet with `fleet_status`.
- The sidebar's Chats, Pull Requests, Automations and Fleet icons carry a count badge of what you have not seen.
- Fleet sits below Chats in the icon column.
- A project's scripts are listed in the sidebar, found from its build tool or package manager (npm, Deno, Go, Cargo,
  Python, Make, Just, Gradle, Maven, .NET, Flutter, Swift, Rails, Docker Compose and more).
- Artifacts and surfaces have their own folds under a chat, and a side chat has its own icon.

**Agents and chats**

- Tool engine: argument repair, an answer for a call that just failed twice the same way, one run for two equal reads
  made at once, a retry for a dropped connection, `tool_output` to read more of a long result, `tool_batch` to plan
  batches and `tool_report` to measure tool use.
- Tool calls draw in a new tool use view, block headers stay in view as you scroll a long reply, and documents an
  agent wrote show as cards in the reply.
- Agent questions are answered in a tray above the composer.
- A run popup shows a run's steps, and a budget card asks what to do when a chat's budget is reached.
- Models can be routed by role for subagents.
- Run Script opens a popup with My Executions.
- `volt.agent.terminals.openOnStart` opens a terminal as soon as an agent or Run Script starts it. Off, it runs in
  the background and opens from its chip.
- Terminal output is highlighted, and a chat remembers where you had scrolled to.

**Sound**

- The music changes as agents read, edit and run, and never repeats. Soundscapes set its style, per chat if you
  like.
- The source is Volt's own composer, audio files you add in Settings > Sound, or tracks you generate there.
- Cue volume (`volt.sound.cueVolume`) sets the loudness of the three cues. The music rests after a set time with no
  running agent and gets quieter while Volt reads aloud or a video plays.

**Voice, Volt Client and settings**

- Speech, the local voice line, voice chat and Read Aloud have updates to dictation, voices and the call tray.
- Volt Client's AI composer can be collapsed, and stops a request that is running.
- Providers have an Update button in settings, and the workspace trust dialog and setup are redrawn.

**Web and mobile**

- In a browser, the agents' visual tools draw on the computer: charts, HTML renders and previews, mockups, screens, the
  design canvas with PDF export, Motion films and playground pages.
- The in-app browser works in a browser: pages run in a browser engine on the computer and draw in the Browser tab,
  local ports open through the server, and the agents' browser tools drive it.
- Cloud machines work in a browser: launch, Run on, Fleet > Machines, Remove with saving code and chats, Bring Code and
  Claude sign-in, and a machine's window opens as a tab through the server.
- Lid-Closed Mode, downloaded voices and Read Aloud, Connected agents, simulators and emulators, computer use and the
  System meters run on the computer for a browser too.
- In a browser: window capture and recordings for attach_proof, Copy Image, the unread count in the tab title and icon,
  Open in New Window as a scoped tab, diagnostics, an instant first paint from the last screen, and a reload when a
  checkout's server restarts.
- `npm run volt-web-parity` fails the build when the desktop registers a Volt feature the web does not answer.
- `npx volt-run --tunnel cloudflare` and `--ssh <server>` open the tunnels Add a Device offers, with
  `npx volt-run tunnel` and `tunnel stop` to show and close them.
- `npx volt-run pair` prints the links, QR code and code that Add a Device shows, and `npx volt-run devices` lists
  paired devices and removes one.
- `npx volt-run status` shows open tunnels and paired devices, and `--log <level>` sets the agent server's log level.
- The phone app has a welcome screen.

**Documentation**

- The docs site is reorganized into sections with a new sidebar, callouts, steps, tabs and cards. Old URLs redirect
  to their new paths.
- New pages cover cloud machines, Volt Relay, remote devices, tickets, Motion, sound, artifacts and pull request
  review.
- The site has login and account pages with Google sign-in and a list of your Volt addresses, and a showcase grid.

### Changed

- New chats start with Full access, bounded by the chat's sandbox. Supervised was the default before. A default you
  already picked stays.
- The Usage list is a tree, with General holding its parts.
- `npx volt-run` starts the agent server with the flags Volt's own windows use, and treats `localhost` as
  `127.0.0.1`, so Volt's windows do not restart a server it started.
- A foreground `npx volt-run` ends with exit code 0 when the server is stopped on purpose.
- The agent server, the sandbox and the host MCP tools have updates for machine windows and artifacts.
- `grill-me` and `grilling` agent skills are added to the repository, and new CSS variables are registered for the
  build's checks.

### Fixed

- A remote window that reached a Volt server over its TLS listener crashed the whole server (SIGSEGV) as soon as the
  extension host started. Such connections now use the pipe relay the server already uses on Windows.
- Search on the docs site indexes page text only: self-closing components no longer show their attributes in
  results.
- The docs' SSH port-forward steps for `npx volt-run` now include the pairing code the address asks for.

### Known limitations

- macOS is the platform Volt is developed and tested on. Windows and Linux builds come from CI and have had little
  testing.
- Cloud machines launch from Volt on macOS, into AWS only, and need the AWS CLI signed in. A machine with the
  lifetime Never bills until you stop or terminate it.
- In a browser, Volt Client's OAuth sign-in opens the provider in a tab and asks you to paste the callback (the desktop
  watches its own sign-in window), and there is no see-through window material, heap snapshot command or Keep Next
  Window Ready.
- The sandbox is off on Windows, and Windows has no sandboxed extension host.
- Native models' `web_fetch` and `web_search` do not yet follow a chat's network rules.
- Volt Studio does not render on Windows.
- The downloaded voices have only been run on macOS.
- Update-signing checks are in the code but not enforced until keys are pinned.
- The iOS app is a simulator build (it runs in the iOS Simulator on Apple silicon) until iOS release signing is set up.
  The Android app is signed for release, with an `.aab` for Google Play.

## [0.0.7] - 2026-12-16

A sandbox around every new chat, agents you can check and steer, and new places to make things. New chats on macOS and
Linux run in an OS sandbox, and third-party extensions run in a sandboxed host with integrity checks and held updates. A
Turn audit checks each finished reply against what the agent ran, and Fleet gathers every chat that waits on you. Volt
Studio edits video and audio with your agents, Canvas pages become documents, slides and PDFs, agents draw live
components in their replies, and Notes keeps rich notes that agents read and write. Voice chat and Read Aloud let you
talk with your agents, Volt Client turns the HTTP client into a full API tool, a new sidebar puts every page one icon
away, plugins can place their own UI anywhere in the window, and GitHub Copilot and VS Code's built-in AI are removed.

### Highlights

- **A sandbox around every new chat.** On macOS and Linux a new chat starts in a workspace-write OS sandbox (Seatbelt,
  or bubblewrap with seccomp and Landlock), with its terminals, checks, workflows and MCP servers inside it. Third-party
  extensions run in a sandboxed host, their files are checked against their install-time hashes, and an update that
  changes publisher or adds permissions waits for your approval.
- **Check and steer your agents.** A Turn audit under each reply matches its claims ("tests pass", "committed") against
  what the turn ran and lists what no checkpoint undoes. Fleet shows every agent and a Needs you inbox you answer in
  place, rules you state are pinned to the chat, "every 10 minutes" becomes a standing order, and a chat budget asks
  before it is overspent.
- **Volt Studio.** A video and audio editor you share with agents: a timeline with ripple, roll, slip and slide,
  keyframes, transitions, colour, audio effects and loudness meters, with every change recorded so you can undo, review
  or revert an agent's edits.
- **Canvas documents.** Proposals, reports, decks and posts as A4, Letter, 16:9 slide or square pages on the canvas,
  with kept versions and PDF or PNG export.
- **Live components in replies.** Agents show their work as 29 native components (progress, stages, tables, logs,
  approvals, media) that update in place while they work and tell the agent what you clicked.
- **Notes.** A Notes page with rich text, checklists, tables, images and drawings. Send a note to a chat, edit an
  agent's plan in Notes, and let agents write and read notes.
- **Voice chat and Read Aloud.** A realtime call with your agents on desktop, web and the phone app, with or without an
  API key, and replies read aloud by 38 voices that run on your computer.
- **Volt Client.** The HTTP client becomes an API tool: collections in `.http` files, ten request kinds, tests,
  automations, load tests and security scans, all usable by agents.
- **A new sidebar.** A Linear-style icon column for Chats, Usage, Pull Requests, Automations, Skills & Plugins and
  Extensions, chat groups you drag chats into, and multi-select with one menu for many chats.
- **Make Volt yours.** Looks and layouts are files that apply live, plugins can put buttons and views in 12 places in
  the window, and you can drag any button, Volt's own too, to where you want it.

### Performance

| | 0.0.6 | 0.0.7 |
| --- | ---: | ---: |
| Idle CPU | 1.70% | 0.69% |
| Relaunch to Ready | 944 ms | 773 ms |
| Prompt tokens for "hi" | 14.1K | 12.2K |
| Agent sandbox startup on macOS | about 510 ms | about 40 ms |

Measured on dev builds during the orchestration and performance rounds; the reports are in
`docs/reports/2026-11-12-orch-devenv`. With a downloaded fast voice, a voice call's greeting starts 0.19 s after the
click (M4 Max).

### Added

**Sandbox and security**
- New chats on macOS and Linux start in a workspace-write sandbox. A chat's sandbox is fixed at its first agent start,
  so chats that already ran stay as they were until you change them.
- Commands Volt runs for a chat (terminals, checks, workflows, MCP servers, test runs, job checks) run inside that
  chat's sandbox, under a supervisor shown in Settings > Security.
- One Policy Authority makes every permission decision, with grants kept in `~/.volt/trust/grants.json`. Permission
  screens: a denial card, an install sheet, an Access page.
- A network broker per chat: a route and token for each, DNS-rebinding and private-address blocks, budgets, and tunnels
  that close when access is revoked.
- A sandboxed chat cannot plant files that unsandboxed tools run later (skills, MCP and editor configs, git config and
  hooks). With the network on, only ssh's config, known hosts and public keys are readable in `~/.ssh`; with it off,
  nothing there is.
- Packaged builds flip Electron's fuses, and a paired device is pinned by its certificate fingerprint, which the Add
  Device window shows. Plain HTTP to other devices is refused.

**Agent oversight**
- Turn audit: under each finished reply, a card matches the answer's claims ("tests pass", "committed", "updated
  `x.ts`") against what the turn ran: backed, failed, ran before the last edit, or no evidence. A row opens the tool
  call it rests on.
- The Turn audit also lists what no checkpoint undoes (pushes, deploys, publishes, database writes, deletes outside the
  project, requests that write), and destructive commands ask in every access mode, with the reason and no Always.
- Pinned rules: a rule you state in a prompt ("never touch the migrations folder") shows above the composer, is sent to
  the agent again after a compaction, and each turn is checked against it.
- Standing orders: "send a status here every 10 minutes" becomes an automation that targets the chat, shown in a strip
  with the schedule, next run, last result, Pause, Run Now and Stop.
- Fleet: a page that takes the whole window, with one row per agent (task, project, changed files, state), a warning
  when two chats change the same file, and a Needs you inbox of approvals, questions and failed runs, longest wait
  first, answered in place. A sidebar button carries the count.
- Session Usage has By agent and By tool sections, and `volt.agent.chatBudgetUsd` sets a chat budget: once the chat has
  spent it, the next message waits and asks.
- `attach_proof` puts a screenshot or clip and the page's console errors on the reply as a proof card. Comment on Frame
  drops a frame into the composer.
- The Keep/Undo widget names the turn and the agent's reason for each hunk, and pull request descriptions get a "Why (by
  agent turn)" section.

**Volt Studio and media**
- Volt Studio projects (`.voltstudio`): a timeline with ripple, roll, slip and slide tools, blade, snapping, markers,
  keyframes, transitions, waveforms with fade handles, and track mute, solo and lock.
- A monitor with safe-area guides, loop, speed, before/after and full screen; an inspector for transform, crop, speed,
  colour wheels, curves, LUTs and effect stacks; a media library, and an Activity log with a revert for each change.
- Sound: a live mix with peak, LUFS and spectrum meters, audio effects (EQ, filters, compressor, limiter, gate, reverb,
  delay, noise reduction, pitch) and a master bus with a loudness target.
- Agents edit the same project through the `studio_*` tools, with proposals you accept or reject, and `studio_analyze`
  measures loudness, peaks, silences and scene cuts. Renders run through ffmpeg.
- Footage the app cannot play (ProRes, HEVC) gets a preview copy, so agent-made clips show in the monitor.
- A Video tab (cuts, crop, export, Add Frame/Clip to Chat) and a PDF tab, and `media_inspect` for agents.

**Canvas documents**
- Document (A4, Letter), slide (16:9) and square pages, laid out as a spread on light paper and printable at their size.
  Pages stream in as sheets while the agent writes them.
- Export a PDF of every page or this page, or PNGs of one page or each page. Agents export with `canvas_export`, which
  saves into the project by default.
- A Versions menu lists every kept version; an older one opens read-only with Restore, and a restore lands as a new
  version so nothing newer is lost.
- A Pages menu, All Pages or One Page with previous and next (arrow keys), and Fit or Fill.

**Live components in replies**
- 29 components in six groups (layout, text and facts, progress, data, actions and approvals, media and files) that
  agents draw with `ui_render`, update in place with `ui_update` and `ui_activity`, and read your clicks from with
  `ui_await`.
- `ui_ask` asks a question in the reply as a pick, a form or a confirmation, with what it is about shown above it.
- Long logs and tables stay fast (a 2,000-line log keeps a few dozen rows on screen), and a component that fails to draw
  becomes one line while the rest stays.
- Agents send no markup or script, buttons open only web links and files, and an approval is decided only by your click.
- Volt: Show Live Workspace Demos plays five examples: disk cleanup, a deployment, a test run with fixes, a video export
  and an automation.

**Notes**
- A Notes page: headings, lists, checklists, quotes, tables, code, links, colours and highlights, images and drawings,
  with pinned notes and search.
- Send a note to a new chat or into the chat beside it, or copy and export it as Markdown.
- Edit in Notes opens a chat's plan as a note: what you change there changes the plan, and Approve & Implement starts
  it.
- Agents write and read notes with `note_write` and `note_read`, and the chat shows a note card that opens the note
  beside it.

**Sidebar and chats**
- The agent window's sidebar has an icon column: Chats, Usage, Pull Requests, Automations, Skills & Plugins and
  Extensions, with Check for Updates and Settings at the bottom. Extensions' side bars sit in it too.
- Each icon swaps the chat list for its own list: Pull Requests with search and filters, Automations with New
  Automation, Usage (providers, Activity, Breakdown, Insights, Accounts), a Skills & Plugins tree of plugins, MCP
  servers, skills, rules and hooks that open beside the page, and Extensions with popular ones when none are installed.
- Chat groups: right-click to create one, name it inline, drag chats in and out, Move to Group, rename and delete. The
  list can group by two levels, and groups reorder by drag.
- Shift-click and Cmd-click (Ctrl-click on Windows and Linux) select several chats. One right-click menu replies to all
  of them, opens them in a new window, pins, archives (with one Undo) and more, and dragging the selection into a
  composer mentions them all.
- Open Project Chats in New Window on a chat row moves the chat's project and all its chats to a new window.
- The chat's side toolbar has System (CPU, memory, disk), Context, Progress and Background sections, and a chat's Open
  Tabs lists only that chat's tabs.

**Agents and chats**
- Agents see the rest of Volt: `fleet_status` lists every project with its chats, dev servers, ports, browser pages and
  running commands; `fleet_find` finds the chats that changed or discussed something; `thread_inspect` reads one chat's
  record and environment; `thread_group` names groups of chats.
- A chat launched from other chats gets a digest of them, and a chat tagged with @ tells the agent how to read and
  continue it.
- Timers: `timer_set` shows a live countdown and sends the agent its note when it fires (once, repeating, or after a
  list of waits). A `progress` tool shows how far long work has got.
- Tag pull requests with `#` in the composer.
- The queued messages and questions trays fold into a chip, and a queued message can be edited in place.
- Add to Chat on a line of a review diff (drag for several lines).
- Large sends show an Uploading state, and the agent's own terminal commands come first in the Run menu.
- Job waits: with `watch_job` an idle agent hands Volt a check for a long build, benchmark or deploy. Volt runs it on a
  timer, shows a "Watching job" row and wakes the agent when the job ends.
- The queued messages card has Pause and Resume. A paused queue sends nothing when the turn ends.
- Related Chats: a tab in the Explorer sidebar with the chats of the open chat's project, the same groups as the left
  list, search and New Chat.
- One window per chat, Select Chats, and Open Project in New Window.
- A next-message suggestion with a Tab chip, and "N subagents running" at the end of the transcript.
- A turn that was running when the agent server stopped continues its own agent session after the restart.
- Orchestra works in sandboxed chats: team members start sandboxed at least as strictly as their lead.
- Code intelligence for agents: `code_nav` impact, body and structural search on a tree-sitter index, and errors
  returned with each edit.
- Chat backgrounds in Settings > Appearance > Chat Background: Orbit (animated), Volt, Halftone, four photos or your own
  image, with Dim, Pixel Grid and Behind Conversations.
- A settled chat's row has Move Out of Settled.
- A failed MCP server says why on hover, and a server that wants a sign-in reads "Needs sign-in" instead of "Error".

**Voice**
- Voice chat: an empty composer shows a mic and a waveform button. A call has a tray with a clock, live waveform, Mute,
  Settings, View transcript and Hang up, and the thread shows a card for each call.
- The voice agent sends work to the chat's agent, steers a running turn, starts a chat from an empty composer, and
  speaks results when a turn finishes or needs a decision.
- "On This Computer": voice chat without a key. Dictation hears you, the chat's own agent answers, and a downloaded
  voice reads the reply. Automatic uses it when neither xAI nor OpenAI has a key.
- Read Aloud under each reply reads the prose, skips code blocks, and says file names and paths the way a developer
  does.
- Two optional voice downloads into `~/.volt/voices`: fast voices (85 MB, 10 voices, a sentence in 60 to 220 ms) and
  expressive voices (132 MB, 28 American and British voices).
- One Voice page in Settings for voice chat, Read Aloud, the downloads and dictation, with a sample for every voice.
- Pressing Send while dictating waits for the last words and sends one message. Only you end a dictation.

**Volt Client**
- Collections in `.http` files: folders, environments, variables, 14 auth types (OAuth 2.0, Digest, Hawk, AWS, NTLM and
  more), cookies, and Postman, OpenAPI and cURL import.
- Request kinds: HTTP, GraphQL, WebSocket, SSE, Socket.IO, MQTT, gRPC, MCP and more, with code snippets in many
  languages.
- Scripts and tests with per-test detail, plus AI-written tests, docs and edits using the chat's model. Edit with AI
  sits on top, names its model and can send the request.
- Automations: ordered request flows with conditions, repeats, data rows and teardown.
- Performance: load tests over HTTP, WebSocket and SSE with profiles, limits, charts and history.
- Security: passive checks and opt-in active probes, only for hosts you tick, with findings, AI triage and reports.
- Requests are sent from the main process, so local APIs without CORS headers answer and every response header shows.
- Agents use all of it through `ide http`. A sandboxed chat follows its network rules and cannot run a scan.

**Extensions and plugins**
- Third-party extensions run in a sandboxed extension host by default on macOS and Linux. One that cannot be sandboxed
  asks once before it runs without it.
- The install scan flags invisible code (GlassWorm, Trojan Source) as high risk.
- Integrity lock: an extension whose files changed since install does not start.
- Updates are held for approval when the publisher changes, the verified or signature status gets worse, or the update
  adds permissions or high-risk code.
- 30 Volt features are built-in extensions that turn on or off without a reload, and third-party extensions get a
  `vscode.volt` API with declared capabilities and one-time consent.
- A sandboxed host for Volt-native plugins; Memory is the first plugin.
- Plugins can put buttons, chips and menus in 12 slots (the title bars, the sidebar header and footer, the activity bar,
  the chat's side toolbar, the composer chips, the right panel launcher and more), and views as a right panel tab, a
  page, a popover, a card above the composer or a sidebar section.
- Drag any button to another slot, or right-click it for Move To, Open In and Hide. Settings > Plugin Layout lists every
  button and view with a place and an icon picker.
- Settings > Plugins draws each plugin's settings as Volt's own rows, and plugin views get the Volt kit, so they look
  like Volt unless they opt out.

**Customize Volt**
- A look (`look.json`) sets sizes and theme colors; a layout (`layout.json`) sets the sidebars, chat width, right-panel
  tabs and slots. Files live in `~/.volt/customize`, and a bad file never breaks the window.
- The agent sidebar's header and footer buttons are slot items a layout can move, reorder or hide, and there is an
  optional VS Code-style activity bar.
- Playground: each draft is an extension folder with its own git repo. A flask in the title bar has Develop, Preview,
  Review Changes, Apply to My Volt and Install as Extension.
- A Devtools tab beside the Playground chat: Layers, Variables and an Inspect element picker. Drag a layer into the chat
  to hand the agent that part.
- Volt: Reset Customizations (Cmd+Option+Shift+Escape) undoes everything.

**Browser**
- Import Cookies from Another Browser, in the browser's menu: pick a Chrome, Arc, Brave, Edge, Safari or Firefox profile
  and tick its sites. Only the ticked sites' cookies are copied, and listing the sites asks for no keychain access.
- Agents ask for a sign-in with `browser_import_cookies`: the same dialog names the sites and why, and the agent gets
  only site names and counts, never cookie values. `volt.browser.agentCookieImport` sets ask, allow or off, and
  sandboxed chats are refused.

**Right panel, terminals, devices and Scratch**
- The right panel's expand button opens a layout menu: Fill Window, Arrange Beside Chat, move to the left, right, top or
  bottom (kept for every chat), and Open in New Window, each with a Ctrl+Option+Cmd shortcut.
- The empty right panel lists what it can open.
- A chip for a command an agent runs in the background opens it in the chat's Terminals tab as a read-only terminal that
  follows the output. The tab opens by itself once when an agent starts a terminal.
- Device previews open only beside the chat whose agent used the device. `/device` lists iOS Simulators, Android
  Emulators and connected devices, and "Run the app on iOS" asks which device as the turn starts.
- Android emulators boot without their window, and Simulator.app stays hidden while Volt shows the simulator.
- Excalidraw drawings on the Scratch board, and Scratch boards as files and in @ mentions.

**Git and pull requests**
- Hovering an open pull request shows Merge, or Fix Conflicts when it has conflicts.
- Squash and Merge shows its spinner inside the button.
- Labels are a colored dot and the name, and the row's second line shows one thing between the author and the age.
- The pull request list loads more as you scroll and tries again when GitHub answers with a gateway error.

**Web and mobile**
- The phone app is the real workbench in a shell, with phone navigation, sheets and phone-sized rows.
- Voice chat in the browser and on the phone: the phone runs only the audio, and the agent server runs the tools.
- Volt Client in the browser workbench and the phone app sends through the computer, so WebSocket, SSE, Socket.IO, MQTT,
  gRPC and load tests work there too.
- On a phone, Providers & Models is a list, and each provider or model opens as its own page.
- The browser workbench shows Volt's icon in the tab and on the home screen, and its sign-in page looks like the phone
  app's Connect screen.

**IDE layout**
- The empty editor lists everything the agent window's tools pane lists (New Agent, File, Terminal, Browser, Device,
  Changes, Git Graph, Scratch, Canvas, Automations, Workflows), each with its shortcut.
- The activity bar has 16px icons without highlight boxes.

### Changed

- **Breaking:** GitHub Copilot and VS Code's built-in AI are removed (about 178,000 lines), with `vscode.chat`,
  `vscode.lm`, `vscode.ai` and `vscode.interactive`. A third-party extension that calls them without checking fails to
  activate. Volt's own agent and MCP support are not affected.
- Supervised is the default access mode for new profiles and new chats. A default you already picked stays.
- Cmd+, (Ctrl+, on Windows and Linux) opens Volt Settings. VS Code's settings are under All Settings.
- The sidebar's bottom row of buttons moved into the icon column, and Usage is its own page instead of a Settings
  section. Settings keeps the icon column beside it.
- Volt compacts a chat only when its context is full or you ask. `volt.agent.compactOldThreads` is off by default, so an
  old chat no longer gets a `/compact` turn before your next prompt.
- When you steer a running chat, its Tasks card shows that the agent is updating the list until the new list arrives.
- A task the agent marks as independent has Run in subagent and Run in new chat: another agent takes it with a brief and
  the chat's context, and the card shows who is running it and when it is done. Lists in free order reorder by drag or
  Alt+Up/Down, and the agent is told the new order.
- The phone app groups settings and lists into rounded cards, ripples on every tap target, and moves menus into bottom
  sheets.
- The files sidebar is now the Explorer sidebar. Its tabs run Explorer, Search, Source Control, Pull Requests, Related
  Chats (Ctrl+Option+1 to 5).
- Pull request rows and a new chat's pickers show no tooltips on hover.
- Merge moved from the side panel's Pull requests group to hover in the list.
- Several chats can share one worktree checkout, and the worktree limits never remove the checkout of an open chat used
  in the last three days.
- The release notes page draws each release in its own blueprint colour.
- The README opens with a demo video, and the website has photo backdrops and a release rail on its changelog.
- CI: main's failing checks are fixed, and the release build no longer fails on macOS runners with an older SDK or when
  GitHub throttles a download.

### Fixed

- Claude Code's own background subagents never showed as running in the chat's side toolbar; they now do, and move to
  Previous agents when they finish.
- Installing Claude Code, Cursor, Antigravity or Kimi from Settings on Windows failed with `'irm' is not recognized`:
  the PowerShell install commands now run in PowerShell from any shell, and Volt finds `agy` in `%LOCALAPPDATA%\agy\bin`
  ([#110](https://github.com/LeulAria/volt/issues/110)).
- Answering an agent's question sent the message you were drafting in the composer as the answer's note and cleared it.
  A draft that was there before the question now stays.
- A tab moved into its own window had an empty status bar and a title bar you could not drag.
- Undo after archiving, pinning, settling or snoozing a chat did nothing when the agent server keeps chat history.
- Codex chats could be named after one of Volt's own prompt notes ("[Volt] If this depends on current or external
  facts..."). Such a name is refused, and chats saved with one show their first prompt instead.
- A terminal could get its login or run command before its shell was ready.
- Run targets and terminal folders were lost on restart.
- Close to the Right was missing from the right panel's tab menu.
- Starring a model in the model picker moved the rows under the pointer.
- Usage listed only the providers with usage in the chosen range, not every signed-in one.
- An agent waiting on another chat could get "(no reply text)", dev servers were missed on a busy machine, and Volt's
  own processes were listed as dev servers.
- A chat could open as an empty new-chat screen after one failed history read. The read is now tried again, and the
  first screen stays.
- A chat whose worktree folder was deleted failed with git's "already used by worktree". It now works in the checkout
  that holds its branch.
- The worktree limits removed a chat's clean checkout minutes after its last message.
- Device previews could open in another project's window.
- In full screen the title bar kept a gap for traffic lights that were not there.
- After switching from Agent to IDE, the title and status bars stayed see-through until the next theme change.
- In a narrow tab, the Changes header's controls overlapped and ran into the next pane, and the workflows library's
  title was squeezed into a thin column.
- A prompt from the browser's "Message Volt" in a chat with no project had no folder.
- Claude Code chats on Opus 5.5 could stall for six minutes at a time while thinking.
- A table in an earlier chat answer lost its right border.
- Tooltips stayed open after their anchor moved away, and menus with no room on the right ran off the window.
- The PR chip could fall back to Source Control instead of the Pull Requests tab.

### Known limitations

- macOS is the platform Volt is developed and tested on. Windows and Linux builds come from CI and have had little
  testing; computer use on Windows has not yet run on a real Windows machine.
- The sandbox is off on Windows, and Windows has no sandboxed extension host. Git Bash is refused inside a sandbox
  there.
- Native models' `web_fetch` and `web_search` do not yet follow a chat's network rules.
- Sandboxed chats cannot create standing orders, or search and read other chats.
- The destructive-command confirm applies when the agent asks Volt before it runs a command. A harness that runs
  commands without asking is not stopped; its commands still show in the Turn audit afterwards.
- Volt Studio does not render on Windows. Its gate, pitch, noise reduction and loudness target apply on export only, and
  its meters show sample peak, not true peak.
- The web and phone apps do not draw live components in replies yet.
- The downloaded voices have only been run on macOS.
- Update-signing checks are in the code but not enforced until keys are pinned.
- The iOS app is a simulator build (it runs in the iOS Simulator on Apple silicon) until iOS release signing is set up.
  The Android app is signed for release, with an `.aab` for Google Play.

## [0.0.6] - 2026-11-04

A hundred agents at once, a calendar for Automations, and run and debug in the agent window. The agent window keeps the
right chat on screen with 100+ agents at work, Automations get Day, Week and Month views and a visual Workflows builder, and
apps run and debug from the agent window. Pull requests get a full page, phones pair over Wi-Fi, Tailscale, Cloudflare or
SSH, and computer use works on macOS, Windows and Linux.

### Highlights

- **100+ agents at once.** Switching chats always shows the chat you picked, with its project, branch, files and terminals.
  With 110 agents streaming, the window gets 27 times less transcript traffic and a chat's transcript arrives in 30 ms
  instead of 311 ms (median).
- **Automations calendar and Workflows.** List, Day, Week and Month views you can schedule from, every-few-minutes
  schedules, and a visual Workflows builder with YAML, templates and run history.
- **Run and debug in the agent window.** Run rows for your project's scripts and launch configs, a device picker, the debug
  toolbar, and browser DevTools docked under the page.
- **Volt in the browser.** The browser client is now the real workbench served by the agent server, with a sign-in page and
  device pairing.
- **Pull Requests page.** A full-page view with search, filters and grouping, and merged pull requests show as merged within
  seconds.
- **Remote Control.** Add Device pairs a phone or browser over the same Wi-Fi, Tailscale, a Cloudflare Tunnel or an SSH
  tunnel, with a QR code or an 8-character code.
- **Computer use everywhere.** The `desktop_*` tools run on macOS, Windows and Linux, read windows with about half the
  tokens, and can draw.
- **A new release notes page.** The version drawn as a blueprint, a short summary, then every detail.

### Performance

| With 110 agents streaming | 0.0.5 | 0.0.6 |
| --- | ---: | ---: |
| Transcript traffic to the window | 675 KB/s | 25 KB/s |
| Updates to the window | 485/s | 98/s |
| Agent server CPU | 16.8% | 11.9% |
| Wait for a chat's transcript on switch (median / p90) | 311 / 1,126 ms | 30 / 471 ms |

Measured on one dev instance with 110 chats streaming from test agents, the same chats back to back. The window's renderer
now costs the same with 110 chats streaming as with one.

Also faster:
- The agent server starts warm in about 0.35 s instead of 0.6 to 1.2 s (Node compile cache), and the first browser load
  after a server start no longer waits about 5 s for compression.
- Computer use reads a window in 3,247 tokens instead of 6,702 (five common apps), a 10-step Calculator flow takes about
  140 ms a step instead of 302 ms, and a 1,000 px drag takes 270 ms instead of 2.1 s.
- The folder picker draws `node_modules` (894 folders) in 28 ms.

### Added

**Agents and chats**
- Chats nobody looks at update once a second; the chats on screen update every 50 ms. Updates are sent as small edits,
  streamed text is joined per chat, and a reconnect reopens chats four at a time, the one on screen first.
- Titles say what the chat's task is (a verb, the thing and the goal, 3 to 7 words), a vague first message is titled again
  from the first two messages, and the title bar shows six words. Chats on providers with no cheap one-shot mode (Cursor,
  Grok, OpenCode) get their title from another signed-in provider.
- Each agent tab has a ... menu with Open in New Window, Rename and Archive. Rename edits the title in its row.
- Drag chats into your own order (Sort > Manual), per profile and synced across windows. Draft now sits above Pinned.
- Watched tasks: `task_watch` runs a long command (a build, a bundle, `docker build`) and gives the agent control back. On a
  failure Volt wakes the agent with the error, runs the command again after its fix, and stops after 3 identical failures,
  5 attempts or 2 hours. A live card shows each watch with its output, attempts and Run Again / Stop Watching.
- Queue changes (send, Send now, edit, reorder, remove, Start Multitasking) show in the card at once and keep their order.
  On the agent server, a prompt sent to an idle chat shows as its turn right away.
- Recent projects under a new chat's composer (Cmd+1 to Cmd+3), including folders Claude Code has worked in.
- New project asks where the project goes, and remembers it; the Git URL, GitLab and Bitbucket clone prompts get the same
  row. The folder picker looks like the Explorer: file icon theme icons, files listed dimmed after the folders
  (`volt.projects.folderPickerShowFiles`), 28px rows.

**Automations and Workflows**
- Automations has List, Day, Week and Month views. Day shows a lane per automation with runs coloured by result, Week an
  hour grid, Month a six-week grid. Click an empty time to schedule a new automation, a template, or another time for an
  existing one. A Filter menu, keyboard navigation (arrows, T, D, W, M) and a Next Run column.
- One-time schedules, "Every few minutes" (1 minute to 12 hours) and cron presets; weekly and monthly cron schedules show
  on the right days.
- The instructions box works like the composer: voice, `/` skills with automation snippets, `@` tools, the model picker
  and a Workflow picker. A `/skill` in the instructions loads that skill when the run starts. Save shows Saved, and Cmd+S
  saves.
- Workflows: a visual node builder with square-routed edges, a minimap, an Add node panel, a node inspector, a YAML tab
  kept in sync, undo and revision history. The engine checks the graph, simulates, runs step by step, retries and cancels.
  A library with a template gallery and an executions panel with logs. A pasted or imported workflow lists the exact
  commands it would run before you accept it.
- 30 more automation templates, in new Docs & Release, Team Updates and Monitoring categories.

**Run, debug and the browser**
- Run rows under "On <project>" in the chat's side toolbar: detected npm, pnpm and yarn scripts, Flutter, Expo, React
  Native, Django, Go and Cargo, `launch.json` entries, recent debug configurations and extension debuggers, plus "Let Agent
  Debug and Run the App".
- A device row and picker for Flutter, React Native and Expo (booted and offline simulators and emulators, Volt Browser).
- Extension status bar items (for example Live Server's Go Live) show in the side toolbar. The debug toolbar sits under Run,
  or floats in the title bar when the side toolbar is collapsed. `volt.agent.statusBar.visible` brings the bottom status
  bar back.
- Local addresses from runs, debug sessions and extensions open in Volt's browser.
- Toggle Developer Tools and Inspect Element dock DevTools under the page in a resizable pane.
- Browser annotations: Send with the chat open puts the annotation in that chat's composer; sent annotations stay as
  numbered pins; holding the pointer on an element chip scrolls the browser to it.

**Git and pull requests**
- A Pull Requests button in the agent sidebar opens a full-page view: search, a repository menu, filter chips, and a filter
  menu (grouping, order, status, checks, review, involvement, author, label, size, updated, Has Conflicts, Linked to Chats)
  that is saved. Opening a pull request shows it with its own sidebar and Back.
- Suggest branch names: a sparkle on a chat's worktree branch offers four AI names from the chat, its commits and its
  changes; Confirm renames the branch and the chats on it.
- PR Summary lists the newest commits (Show All) and shows checks as a list.

**Devices and Remote Control**
- A Remote Control intro the first time you pair a phone or browser.
- Add Device in Settings > Devices: Same Wi-Fi, Tailscale, Cloudflare Tunnel or SSH Tunnel, each with its checklist, then a
  QR code with the Volt logo or an 8-character code that renews while the dialog is open. Addresses stay blurred until
  hovered. SSH works both ways (`ssh -R` through your server, `ssh -L` from another computer), and Volt can install
  `cloudflared`.
- Device previews in 3D for every iPhone, iPad and Android phone, tablet and foldable, with a controls rail (Home, Back,
  Recents, Rotate, appearance, text size, screenshot, 3D or flat, Duo postures, fold). With the right panel closed the
  running device floats over the chat, and several devices can be open as tabs.

**Web and mobile**
- The browser client is the real workbench served by the agent server, with a sign-in page (automatic on the same
  computer, or a pairing link or code). The React web app is gone.
- Settings > Devices pairs phones and browsers and lists paired devices.
- Mobile: a Pull Requests tab, adding a project by browsing the computer's folders, layouts for tablets and foldables (a
  tab rail, two columns, split at the hinge), a bundled diff viewer and Monaco for files, the desktop's file icons and app
  icon, iOS 27 support, and chat polish (Files Changed card, sticky pinned prompt, model picker with favourites).
- The Android and iOS apps are built by the release workflows and attached to the release.

**Computer use**
- The `desktop_*` tools run on macOS, Windows (UI Automation) and Linux (AT-SPI) through one protocol, and turn off with
  `volt.computerUse.enabled`.
- `draw` takes lines, polygons, rectangles, circles, ellipses, arcs, stars and SVG paths in one step; also `drag A to B`,
  `hover`, clipboard paste for long text and `screenshot: true`.
- Actions wait for the app's own change events instead of polling, and snapshots are smaller: only the focused element is
  marked, rows are named in reading order, repeated and offscreen elements are pruned, and Electron apps expose their trees.

### Changed

- New installs and new chats default to **Supervised** access (ask before edits and commands). A value already saved in
  Settings is left alone. This matches the README.
- Agents open Review Draft Commits only when you ask for draft commits, use `/draft-commit` or ask to review them. "Commit
  and open a PR" just commits; the Commit, Push & PR button still asks.
- New Agent always opens a fresh chat (`volt.agent.composer.restoreUnsentDraft` brings back the old behaviour).
- Quick pick lists (Cmd+P, Cmd+Shift+P, pickers) have 26px edge-to-edge rows and quieter group labels.
- Volt submenus open beside their parent menu instead of over it.
- Release notes open as a page with the version drawn as a blueprint, a short summary and the details; Help > Show Release
  Notes opens this version's notes instead of the GitHub releases page.
- Mermaid diagrams show their card with "Drawing..." while they stream, and the model picker's loading state matches it.
- The website has a Support page, a download count and an agent flow diagram, and uses Apple's system fonts.
- Pull requests now run CI: lint, type checks, unit tests, the app builds and a free AI review.
- Building the mobile app locally reuses its native build: about 5 s instead of 8 to 10 minutes when only JavaScript
  changed, and a release build repacks in under 20 s.

### Fixed

- With 10+ agents running, switching chats could show one chat's transcript under another's highlight and stay mixed up,
  and the branch pill could keep the previous project's branch for seconds.
- Turns started without an id (automations, agent-launched threads and forks, run groups, `/compact`, PR-review fixes, the
  Scratch board) lost their reply when the agent server restarted.
- The Trajectory panel was empty for Claude Code, Codex and Cursor chats: it now records one request per answer, with tool
  calls, context size and subagents. A finished request no longer stays on "Streaming".
- A merged pull request could show as Open for over a minute.
- Commit review showed only the first line of a failing pre-commit hook. It now shows the hook's real reason and offers
  Commit Without Hooks; Commit is disabled while it runs.
- PR links from `gh pr create` link as soon as the URL prints, merge across windows and refresh after a push; the branch
  pill follows `rename_branch`.
- A chat could keep saying Working after its turn ended.
- Source Control showed "spawn git ENOENT" when a chat's worktree folder was missing; it now waits for the folder, names it
  and offers Try Again, and git always finds the system folders on its PATH.
- An unsent worktree chat showed the main checkout's changes, and the Changes tab used the wrong folder.
- Keep or Undo on a hunk was lost if the window reloaded or quit within half a second.
- Inline comment edits whose reply wrapped short code in a fence after a lead-in line applied the whole reply.
- Clicking Edit or Remove on a queued message could be lost while the agent streamed.
- Mobile Connect rejected addresses with spaces or commas from phone keyboards, and pasted pairing links.
- Tunnel traffic is served on its own loopback listener, so it never gets the automatic sign-in that this computer gets.

### Known limitations

- macOS is the platform Volt is developed and tested on. Windows and Linux builds come from CI and have had little testing;
  computer use on Windows has not yet run on a real Windows machine.
- The iOS app is a simulator build (it runs in the iOS Simulator on Apple silicon) until iOS release signing is set up. The
  Android app is signed for release, with an `.aab` for Google Play.

## [0.0.5] - 2026-10-31

Commits by the hunk, a model for each multitask, and a working Trajectory panel. Draft commits can now split one file
across commits, review diffs can undo a single hunk, Start Multitasking can give each queued message its own model, and the
Trajectory panel shows runs from the agent server again.

### Highlights

- **Hunk-level draft commits.** The agent can split one file across commits by hunk, and Review Draft Commits opens at once
  with a live spinner and Cancel.
- **Revert a hunk.** An undo button beside each hunk in a review diff puts it back and saves the file.
- **A model for each multitask.** Start Multitasking's Configure toggle picks the model each picked queued message starts on.
- **Trajectory works with the agent server.** The Trajectory panel shows the model requests of runs in the agent server,
  and it updates while a reply streams.

### Added

- Start Multitasking has a Configure toggle that picks a model for each picked queued message.
- Generate Draft Commits starts the review right away (spinner, Cancel), and the agent can split one file across commits
  by hunk. The review is now called Review Draft Commits, with blue checkboxes, header buttons, per-commit diffs and a
  composer chip.
- An undo button beside each hunk in review diffs reverts that hunk and saves the file.
- Settings lists have a search for each column.

### Changed

- The title bar's panel, files and right panel toggles use one outline icon set at the same size as the other title bar
  icons.
- The side toolbar's settings button looks like Collapse and shows whenever the toolbar is hovered. It stays while its
  menu is open.
- The footer update button, the outlined PR Merge button and square Models rows match the rest of Volt. Tab & Prediction
  no longer shows a sparkle icon.
- Review diffs have brighter line numbers, and Add to Chat from them no longer opens a closed sidebar.

### Fixed

- The Trajectory panel said "No model requests recorded" for every chat while agents ran in the agent server (the
  default). Windows and the web client now read the agent server's trajectories.
- In Agent mode, a message phrased as a question could not edit files or run commands, so the agent replied that it could
  only answer. Only Ask and Plan are read-only now.
- Claude turns close their finished tasks before they end, and the Tasks card no longer brings back an older reply's list.
- Waiting tools (`await_commits`, `await_answers`, `terminal_wait` and the others) can repeat without being stopped as a
  loop. Loop, stall and budget findings a run recovered from stay in the trajectory; the chat shows one only when it ended
  the run.

## [0.0.4] - 2026-10-31

Signed on Mac, much lighter, and agents that prove they are done. Volt for Mac is now signed with an Apple Developer ID and
notarized, so it opens like any other app and updates itself. Volt uses about a third of the memory it did, New Window opens
at once, and agents keep running in an agent server when windows close. This release also brings Agent Resources, Claude's
plugin marketplace, a Git Graph, commit review and proof of done.

### Highlights

- **Signed, notarized and self-updating on Mac.** No Open Anyway step. Updates download in the background and install with
  Restart to Update in the title bar.
- **About a third of the memory.** Volt went from about 1.9 GB to about 700 MB and from 16 to 23 processes to 7, and it uses
  a fraction of the CPU at startup and idle (see Performance).
- **New Window in about a tenth of a second.** New Window and Open in New Window used to take about 4 s; Volt now keeps the
  next window loaded once you have used one.
- **Agents outside the window.** Agents, terminals and automations run in the agent server, so they keep going when a
  window closes or reloads.
- **Agent Resources.** One page for every agent's instructions, skills, MCP servers and plugins, and Volt's own harness
  settings, with Claude's official plugin marketplace built in.
- **Proof of done.** An agent's "done" is checked against what ran after its last edit, with a receipt under the answer.
- **Git Graph and commit review.** A graph tab with agent attribution and inline blame on by default, and agent-proposed
  commits you check before Volt makes them.

### Performance

| | 0.0.3 | 0.0.4 |
| --- | ---: | ---: |
| Memory, whole app | about 1,940 MB | about 700 MB |
| Processes | 16 to 23 | 7 |
| New Window / Open in New Window, click to chat on screen | about 4 s | about 0.1 s |

Memory is the macOS footprint of all of Volt's processes, the figure Activity Monitor shows, as the median of benchmark
rounds on an Apple silicon Mac with a fresh profile and a small project. New Window was timed from the click to the chat
drawn in the new window. Your numbers depend on your projects, extensions and agents.

What changed:
- Agents, the chat agent prewarm, the Tab and dictation predictor, the code index and the usage scan start when first needed
  instead of at launch. The predictor stops again after 10 idle minutes.
- The file watcher runs in the shared process, one per window, instead of a process per window.
- Window transparency is opt-in (`volt.appearance.windowTransparency`, in Settings > Appearance). Off, the agent window is
  solid and uses less GPU memory.
- Volt keeps the next window loaded out of sight (`volt.window.keepNextWindowReady`), but only once you have used New Window,
  and remembers that across restarts.
- CLI version and sign-in checks are reused for 30 minutes and model lists refresh every 6 hours. Refresh on the Providers
  page still does both right away.
- Agent Resources render only what changed, nothing while hidden, and watch only the files they list.
- The Settings page rebuilds its sticky headers' backdrop once, after the page settles.

### Added

**Agents**
- Proof of done: each native run gets a short contract from its request (your criteria, the project's own check, the change
  itself). Substantial runs that finish with a gap go back with the command that closes it (`volt.agent.evidenceGate`), an
  optional second opinion settles what nothing could run (`volt.agent.proofReview`), and a receipt card shows each item on
  desktop, web and mobile. Live runs also keep lessons, evidence checks and the prompt cache warm.
- Agents run in the agent server by default. Terminals, automations (webhooks included) and editor state live there and
  survive restarts; windows answer approval checks, serve code intelligence and can cancel forwarded tools. The server shuts
  down when idle.
- Commit review: the agent splits changes into Conventional Commits with `propose_commits`. Check, rename or regenerate each
  one and open its diff before Commit, Commit & Push, or Commit, Push & PR. Placeholder worktree branches get a real name
  first (`rename_branch`).
- Send a queued message to a new chat: it starts in the same project, checkout, model and mode with a condensed handoff of
  this conversation, and a "Continued from" pill links back.
- Trajectory panel next to the Terminal: each model request of a native run on a waterfall, with what was sent and returned,
  usage, cache hits, time to first token and why a prompt-cache prefix broke.
- Vercel fx as an agent provider (Early Access), with its own tab in the model picker, install and sign-in setup, and Volt
  answering its permission requests.
- `/scratch` in a chat that already has turns starts a new chat; Start Multitasking's count sits in the input.

**Agent Resources**
- An Agent Resources page and side toolbar section for instructions, skills, MCP servers and plugins across every scope and
  harness, found by what they are and where they live, with a hover file tree and a files sidebar filter. Also under Manage.
- Harness control center for Volt's own agent settings.
- Claude's official plugin marketplace, built in. Search ranks names first, and Added shows right after install.

**Scratch**
- `scratch_draw` draws icon-card architecture diagrams: groups, cards and numbered links routed around boxes.
- Agents draw pages and free-form sketches, shown in the chat.
- Cmd+C, Cmd+X and Cmd+V copy, cut and paste shapes, and Copy as PNG works.

**Git and pull requests**
- Git Graph tab (Ctrl+Option+G): VS Code's graph in a table with branch, message, agent, changes, author, date and SHA;
  filters, search (`author:`, `path:`, `after:`, `before:`), an activity strip you can drag to pick a date range, and Revert
  Commit.
- Agent logos from `Co-authored-by` trailers in the graph and blame. Inline blame is on by default, with agent, branch and
  history links in its hover.
- Pull requests view: search ranked by match as you type, a sort menu and keyboard navigation. Both hover cards list a
  chat's pull requests.
- Find Issues in the Changes header, exact edit counts, and pending changes listed first.

**Workbench**
- Settings lists VS Code's own settings categories beside Volt's pages, and Appearance lists installed themes. An empty agent
  window opens New Agent instead of the editor watermark.
- The title bar shows an available update: Downloading over a progress line, then Restart to Update.
- Ctrl+Option+1 to 4 open Explorer, Source Control, Pull Requests and Search in the files sidebar.
- Drag a chat into Settled, Working, Pinned or Snoozed in the sidebar, and open a project's chats in a new window.
- Clicking a browser annotation chip scrolls the page to its element, and every chat's browser-access choice can be read and
  replaced.

**Web and mobile**
- The web and mobile chats draw like the desktop transcript, with streamed replies that settle the same way.
- Mobile gets agent terminals, the desktop's approval card and composer, and the context meter; the web app shows the chat's
  live terminals from its header.
- A plan waiting for approval reads as the plan, with Build and Keep planning.

### Changed

- Mac builds are signed with an Apple Developer ID and notarized, and install updates by themselves.
- Light, Midnight and Abyss themes polished, with theme dropdowns in Appearance.
- The dot loader draws crisp 2px dots and animates by brightness only.
- Search matches in Volt menus are blue instead of bold. Slash menu rows are VS Code list rows, and skills show as inline
  tokens.
- The model picker drops its compare toggle from the provider bar; Shift-click still compares models.
- Side chats are listed as normal rows in the sidebar, with less indent under a project.
- The website and docs drop the step-by-step Mac install guide.

### Fixed

- The agent server crashed at launch, so no agent ran in it, and packaged builds could not load `cookie`.
- A message sent into a running turn carries its pictures to the agent, and steered images show their chip.
- Editing a prompt while its reply streams no longer stops scrolling or jumps to the top.
- Checking out a branch a chat worktree holds moves that worktree to its own branch, and chats follow their worktree's branch
  after a rename or checkout.
- Approval requests reach web and mobile from the first one.
- Title and commit-message generation retry with the chat's own model, and a title that is only a tag is refused and repaired.
- Codex calls to Volt's tools show as tool rows, not shell commands, and the live line comes back when reply text goes quiet.
- Pull requests find `gh` when Volt is opened from the Dock, and the checks menu opens on every click.
- The agent title bar hides items as it narrows instead of overlapping them.
- Images in the composer stay on one row so the text stays editable, and composer icons line up.
- The right panel's empty tab bar no longer starts a window drag.
- The Providers detail pane scrolls at the window's edge, and question cards keep a steady Other row while you type.
- Scratch copy and paste, and page picks that stay in their chat.
- Processes started by agents are recorded, so orphans are stopped after a crash.

### Known limitations

- Volt 0.0.3 and older were not signed, so they cannot install 0.0.4 by themselves: they show the update and open the
  download. Replace the app once; settings and chats stay.
- Windows installers are not code-signed yet.

## [0.0.3] - 2026-10-25

Scratch, subagent budgets and a calmer right panel. This release brings Scratch, a whiteboard that agents draw on; budgets
and handoff contracts for subagents; agents that keep out of a browser tab you are using; windows with their own chats; and
the web and mobile apps catching up with the desktop.

### Highlights

- **Scratch, a whiteboard for you and your agents.** Sketch, write and diagram on an infinite board, then ask an agent about
  what you selected. The agent draws its answer back as a diagram beside your drawing, and its chat opens in a dock at the
  bottom of the board.
- **Subagents with budgets and contracts.** Each delegated task carries a goal, constraints, the files it owns and when it is
  done. A request has a spending cap, tasks can wait for each other, and a task can fall back to another model.
- **Agents keep out of your browser tab.** If you are typing, commenting or designing in a tab, an agent opens its own
  *Agent* tab beside it instead of taking yours over.
- **A New Window with its own chats.** A second window lists only the chats and projects started in it and hands them back
  to the main window when it closes.
- **Web and mobile catch up.** The mobile app is laid out like the GitHub app, with source control and pull requests, and the
  workbench in a browser fits phones, tablets and touch screens.

### Added

**Scratch**
- A full-page whiteboard opened from the notebook icon before New Chat: shapes, arrows, freehand, text, sticky notes, images,
  frames and a shape library, in a hand-drawn style with a board theme that follows light or dark.
- Diagrams from Mermaid, with elbow connectors that route around each other and swimlanes for subgraphs.
- *Ask Agent* on a selection (or Cmd+Enter). Agents read the board and draw back into a titled frame with `scratch_read` and
  `scratch_draw`, and a dashed outline with a chip marks each run. Drag a chip to move the whole diagram; click it to open the
  run's chat in the dock.
- Each run is its own chat thread, and every chat from one board shares one project.
- The agent dock opens with only the text box. *Worked for…* shows the transcript, *Collapse to Chip* folds it away, and a
  press on the board closes the dock.
- Comments on the board, numbered pins sent together, as on the design canvas.
- Hovering a shape greys out everything not connected to it, toggled from the toolbar.
- One properties row for colours, stroke, arrows, text, opacity and arrange.
- Boards save on their own across windows, with snapshots every ten minutes and a 30-day trash.
- A *Canvas & Scratch* settings page.

**Agents and chats**
- Subagent handoff contracts (goal, constraints, files, done when) with fixed report headings, a summary of the parent's
  context, `after` dependencies, `fallback_models`, `model: "auto"`, and a spending budget per request
  (`volt.agent.multitask.budgetUsd`, `budgetTokens`).
- *Start Multitasking* is a toggle: tick which queued messages start as parallel agents.
- Copy a prompt with its chips (images and files included) and paste it into any composer.
- *Next Agent Tab* and *Previous Agent Tab* commands, `@` mentions for Scratch boards and design canvases, and a row in the
  chat toolbar that opens the chat's board.
- Links in replies lead with their site's logo, and the composer styles inline markdown as you type.
- The model button's hover card shows the picked effort, speed and context.
- Retries show in the live status line (*Reconnecting to Claude, attempt 3 of 10*) instead of stacking rows.

**Right panel**
- Opening the right panel with no tabs lists what can open there (File, Terminal, Browser, Device, Changes, Scratch, Canvas,
  Automations, New Side Chat) with their shortcuts, instead of opening a browser. Each opens as a tab; File opens the Explorer.
  The empty panel is see-through like the chat, and closing its last tab leaves it open on that list. With the files
  sidebar open, *Open Right Panel* brings the panel back beside it.
- In the agent layout, ⌃⌥ and the first letter opens each of them in the right panel: ⌃⌥F File, ⌃⌥T Terminal, ⌃⌥B Browser,
  ⌃⌥D Device, ⌃⌥C Changes, ⌃⌥S Scratch, ⌃⌥V Canvas, ⌃⌥A Automations, ⌃⌥N New Side Chat (Ctrl+Alt+Shift on Windows and Linux).
- Automations can open as a right-panel tab, from that list or the + menu.

**Browser and canvas**
- An agent that finds you busy in a tab works in its own *Agent · …* tab underneath, with a notice to view it, and a *Refresh*
  when it changed the app.
- A browser floating over the chat lays pages out at desktop width and scales them down, so sites show their desktop layout.
- The design canvas gets a shared comment composer and more room.

**Usage and accounts**
- The Usage page lists every saved Claude account's limits, then the other accounts whose limits Volt read (Codex, Cursor…).
- A limits card on the Usage button, with account names blurred until you reveal them.

**Windows, home and look**
- A New Window keeps its own chats, projects and layout until it closes.
- A simpler Open Workspace menu: recents, folders, New project, On This Mac and Git Repo.
- A Volt About sheet in place of the stock dialog, and a laptop icon for *This Mac*.
- The empty editor's watermark and the small app mark are the app icon's folded bolt on its own, in grey, without the
  square around it. The right panel's list and + menu draw every icon in the same line style.
- Text is smoothed by default (*Font Smoothing: antialiased*).
- The setup wizard can be skipped from any step.
- Marks in the image viewer can be moved and resized.
- The iPhone Duo's hinge folds while it streams live.

**Web, mobile and the agent server**
- Mobile: Home, Inbox, Projects and You tabs; project pages; source control with Commit, Pull and Push; pull requests with
  checks, Merge and comments; dictation, attachments, `@` and `/` pickers, chat tabs and subagents in the chat screen.
- Web: the browser workbench fits phones, tablets and touch screens, and dictates with the browser's speech recognition.
- The agent server serves git, pull requests and the `/` menu to the web and mobile apps, which now use Volt's app icon.

### Changed

- Source Control shows only the chat's own repository, not the parent checkout, nested repositories or other worktrees.
- MCP tools read in words in the transcript, whatever name the agent gives them.
- The install script (`install.sh`) exists and works on macOS and Linux, checking each download's SHA-256.

### Fixed

- The agent server starts again: no browser-only imports, and hooks and folder trust are registered. It never trusts a folder,
  so a repository's own hooks never run unattended, and its timed jobs run without a window.
- Stopping terminals show the row's loader.
- The title bar reads the computer's name in a way that also works in the web build.

### Known limitations

- macOS builds are still not signed with an Apple Developer ID or notarized, and Windows installers are not code-signed. See
  the [install guide](docs/install/README.md).
- Windows and Linux builds have had little testing. Scratch, the web and mobile apps and the agent server are new and may change.

## [0.0.2] - 2026-10-18

The first build you can download from GitHub Releases for macOS, Windows and Linux. It brings multi-agent work
(subagents, plan mode, forks, worktrees, sandboxes), a code index that agents search, an in-app browser with a design
mode, Git views for branches and worktrees, several Claude accounts, and a good deal of speed work.

### Highlights

- **Design mode in the in-app browser.** Click an element or drag an area and tell the agent what to change. A pick is named
  after its React or Vue component and goes with a picture of what you chose. *Batch edits* holds several annotations as
  numbered pins and sends them together.
- **Subagents you can steer.** Resume a stopped subagent, retry a failed one, read a harness subagent's chat, and see what each one
  changed in the turn's review.
- **Plan mode with a plan card.** An agent proposes a plan you approve, revise, edit or save, and can carry it out in a new worktree chat.
- **A code index for agents.** Volt indexes your open projects in the background, so `grep`, `glob`, `find_symbol` and
  `instant_grep` answer from an index and agents spend less time searching.
- **Several Claude accounts.** Sign in to more than one Claude login and switch by hand, or let Volt move to another account near a limit.
- **Git views.** Branches, Remotes, Tags and Worktrees sit in Source Control beside Commits and Stashes.
- **Faster.** Switching chats is near-instant, chat memory is bounded, and small requests take a shorter loop.

### Added

**Agents and orchestration**
- Plan mode proposes a plan card you approve, revise, edit or save; approve it into a new worktree chat.
- Fork a chat from any turn and merge its changes back. Move a live chat to another worktree from the branch menu or the command palette.
- Multitask agents in the side toolbar, *Start Multitasking*, read-only chats for harness subagents (Claude, Codex, Cursor) and
  Cursor-style subagent rows.
- Resume a Volt subagent that failed, was stopped or was cut off; Retry a harness subagent that failed.
- Per-chat sandbox level and network (macOS Seatbelt, Linux Landlock), blocked writes and hosts shown in the transcript with retry actions.
- Chats park at a usage limit and resume when the provider is back, and survive sleep. A usage-limit chip sits at the top of the chat and a
  countdown shows in the sidebar.
- Durable agents and durable schedules (wall-clock timer, exactly-once slots, retries), self-healing turns, and *keep working*
  rescue for long runs.
- Automations with more triggers, including webhooks (through Volt Relay), GitLab, Jira and Atlassian.
- Volt's orchestrator is available to outside agents as an OAuth MCP server, and agents can run other chats.
- Memory: saved notes in user and project scope, *Remember* on a reply, and import from `CLAUDE.md`, `AGENTS.md` and Claude Code notes.
- Search chats by title instantly and by message content with ranked results; recall past chats and save learned skills.
- Lock files across tool batches so parallel tool calls don't collide.
- Hooks and file-defined subagents for Volt's own agent, and a slash menu for skills, commands, subagents and rules.
- A *Customize* page that finds skills, subagents, rules, hooks, MCP servers and plugins across your agents, with a marketplace
  (including skills.sh) and a preview and source editor.
- Budgeted context handoff when a chat switches models, and warm sessions to switch back to. *Compact first* appears only when a summary would help.
- OpenCode 2 and Pi agents; Grok models; limit detection for their wording.

**Code intelligence**
- A code index built in its own worker process (symbols, trigram regex search, ripgrep fallback), served to the app and the agent server.
- `grep` and `glob` answer from the index, `code_nav` falls back to it when language servers are off, and CLI agents get `instant_grep`
  and `find_symbol`.
- A language server budget across projects, optional RTK for common dev commands, and a *Code Intelligence* settings page.

**Browser, canvas and devices**
- Design mode in the in-app browser: pick elements or draw an area, climb to parents with Up and Down, hold Fn to use the page,
  and annotate with images, videos and files.
- *Batch edits* for annotations in the browser and on the canvas, with a numbered pin per annotation and a *Send* button that lists them.
- A design canvas: a board of live screens for agents, with versioned history, a Designs list, one agent chat per canvas, and a built-in
  UI kit for rendered pages (devices, flows, prototypes).
- Computer use for agents: `browser_run`, act scripts, headless pages, a CDP console, a devtools tool, desktop control and
  playgrounds. Screenshots come with an element list of refs and boxes.
- Devices: live simulator streaming, the Duo viewer, an Android UI reader, device UI tools, and Device Studio 3D frames.
- Screen and mockup galleries, with *Open on Canvas*.

**Git and pull requests**
- Branches, Remotes, Tags and Worktrees views in Source Control. Checkout, merge, rebase, rename, delete, publish, fetch, push tags and
  open or remove worktrees from the views; Commits gain checkout, branch here, tag here and cherry-pick.
- Pull requests on GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps, and sign-in to those hosts.
- Stacked pull request branches with restack and retargeting.
- Automatic pull request review in a hidden review chat, with review markers in the Code diff and findings posted as review comments.
- Settings for the branch prefix, attribution on agent commits and PRs, PR link behaviour, and worktree cleanup limits
  (Volt now trims checkouts under `~/.volt/worktrees` in the background).
- One Cursor-style branch dropdown for every branch picker; the branch menu sits under the changes header.

**Accounts and usage**
- Several Claude logins, switched by hand or near a limit; the account in use reads the same limits as the Usage page.
- Pooled limits across accounts and machines, limit resets, OpenCode Go and Grok usage, custom prices, and a *Session Usage* panel.
- Usage-limit warnings once per window, and billed tokens that include subagents.

**Writing and prediction**
- Live on-device dictation in the composer with a waveform mic button, in the browser's design prompt too.
- A Cursor-style *Tab* settings page: partial accepts, comments, whitespace-only edits and auto imports. Tab and composer ghost text are
  faster and more aware of your codebase.

**Settings and look**
- New pages: *Appearance* (conversations, colors, typography, high contrast, motion), *Git & PRs*, *Worktrees*, *Code Intelligence*,
  *Beta*, and a Cursor-style *Tab* page.
- Tool call density (compact, standard, detailed), code block word wrap and themed diff backgrounds in chats.
- New lightning-bolt app icons for each channel, and the VOLT wordmark in the agent title bar.

**Web, mobile and relay (early)**
- An agent server that runs agents in the background (`volt.agentServer.enabled`), with one-time pairing codes for phones and browsers.
- Volt's workbench in a browser tab, and mobile and web apps on a shared client core, with Live Activities and widgets on iOS.
- Volt Relay: self-hosted cloud tasks and runners, with Auto placement that picks the least loaded machine.
- Volt Govern, an enterprise control plane.

**Releases and updates**
- Stable, Beta and Nightly channels, each its own app that installs next to the others. Volt can offer another channel's app to install
  beside the running one on macOS and Windows.

### Changed

- The chat list is a set of panes like Source Control's: each group (Pinned, Today, Working, Done, Settled, projects, Cloud) folds on its own,
  and open groups share the height.
- Each file edit in a reply is its own card with a peek of its diff. Tools read in words (*Started terminal*) rather than raw MCP names.
- The Tasks, subagents, Context and Session Usage cards open over the chat like a popover instead of pushing it.
- The agent toolbar shrinks to its rail beside open tools instead of hiding.
- Undo All and Keep All appear in the Changes header, and the turns view lists what each subagent changed.
- Claude Code sessions start with Volt's working rules (batch independent tool calls, use the file tools, wait without polling),
  and each subagent gets the same rules.
- Smaller macOS and Linux packages, and a faster build (product compiles with `tsgo`, lint runs in parallel with a content cache).

### Performance

- Instant chat switching with a keyboard-driven agent list, bounded chat memory, and a chat's agent started only after a short dwell.
- Native transcripts stay on disk until a chat runs, a sent prompt is written after the frame that shows it, and switching to the IDE layout no
  longer waits on the folder move.
- A shorter loop for small native requests, and verification in proportion to the task.
- One prewarmed agent at a time, cached ACP adapters launched without `npx`, and CLI probes run once at startup.
- A streaming reply is redrawn in place, code cards get a Monaco editor only when they come on screen, and a hidden refresh spinner no longer
  keeps an idle window drawing.
- Subagents that edit code start editing sooner, and a running subagent no longer shows its parent as stalled.
- Claude's thinking stays valid and compacts from the prompt cache.

### Fixed

- `cursor-agent` can reach Volt's host MCP server again.
- The multi-file diff no longer ends a row short of a file's trailing blank line.
- Claude account switching: a manual switch onto a full account no longer blocks automatic switching, and logins changed outside Volt are noticed.
- A canvas with no project no longer fails every turn with "`cwd` must be an absolute path".
- Inline code in a long run of words no longer takes seconds to classify.
- A stale Git `.lock` file is treated as a locked repository, and Volt offers to remove it.
- The first-run setup opens once per machine, not once per profile, and shows on fresh installs.
- Ollama native tool-call messages and a real context window; oversized host MCP bodies no longer break the client with `EPIPE`.
- Forks leave nothing half-made, merge-back waits for a busy parent, and a model switch-back cancels cleanly.
- The usage scan no longer keeps every transcript's text in memory, and dropped chats' DOM no longer stays alive through their replies.

### Known limitations

- **macOS builds are not signed with an Apple Developer ID or notarized.** macOS asks you to approve the first launch, and Volt cannot
  install updates by itself on macOS; it offers the new download instead. See the [install guide](docs/install/README.md).
- Windows installers are not code-signed, so SmartScreen shows a warning.
- macOS is the platform Volt is developed and tested on. Windows and Linux builds are produced by CI but have had little testing.
- The agent server, web, mobile, Relay and Govern pieces are early and may change.

## [0.0.1] - 2026-10-06

The first tagged build of Volt, which added the release pipeline with Stable, Beta and Nightly channels. It was never published to
GitHub Releases.

[0.0.8]: https://github.com/LeulAria/volt/releases/tag/v0.0.8
[0.0.7]: https://github.com/LeulAria/volt/releases/tag/v0.0.7
[0.0.6]: https://github.com/LeulAria/volt/releases/tag/v0.0.6
[0.0.5]: https://github.com/LeulAria/volt/releases/tag/v0.0.5
[0.0.4]: https://github.com/LeulAria/volt/releases/tag/v0.0.4
[0.0.3]: https://github.com/LeulAria/volt/releases/tag/v0.0.3
[0.0.2]: https://github.com/LeulAria/volt/releases/tag/v0.0.2
[0.0.1]: https://github.com/LeulAria/volt/commit/7cc39172
