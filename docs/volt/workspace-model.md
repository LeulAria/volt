# Volt workspace model: one Task, four places, many doors

Status: revision 2 (Fable 5.2), after a three-seat review. Revision 2 at the end wins where it differs. Base: `53e3a2adb8f`.
Inputs: the owner's spec "Volt: one clear workspace, reachable from anywhere" (sections 1 to 11), the research notes on the interface model, and the owner's request for connectors, faster tickets, projects with several folders, and a master agent.

**Changed by the owner after trying the column; this wins over everything below.** The column is Inbox, Tasks, Fleet, Pull Requests, Automations, Library, Usage, Extensions, with Settings at the bottom. There is no Mission Control button or command, and no note about icons that moved. Additional Views shows only while an icon is hidden or does not fit. The Inbox counts the chats that need you; Fleet's icon counts only background processes that ended unseen.

The spec's sections 1 to 8 stand as written. This note decides what the spec left open, adds the parts the owner asked for that the spec does not cover, and sets the build order.

## 1. The model

**A Task is a root chat plus what is known about it.** Nothing new is stored and nobody fills in a form. `IVoltTask` is a read-only projection over `IAgentSessionMeta` and the services that already hold the rest.

| Property | Meaning | Read from |
| --- | --- | --- |
| `source` | Where it came from: typed prompt, ticket, channel thread, automation, link | session meta, `agentTickets.ts`, channel thread bindings, automation runs |
| `workers` | Who works on it: the root chat, its subagents, its run group | orchestrator, run groups |
| `place` | Where it runs: project space, folder, worktree, machine | session context, `IVoltProjectsService`, machines |
| `result` | What came out: pull request, artifacts, changed files, proof | PR links, `IAgentArtifactService`, change capture, `attach_proof` |
| `state` | One of four | `sessionPrimaryStatus` |

Four states, with the detail kept as a second line and never as a fifth state:

| State | Covers today's | Shown as |
| --- | --- | --- |
| Blocked | `needsAttention` (approval, question, failed, interrupted) | amber |
| Working | `working` | spinner |
| Done | `done` | neutral, bold while unread |
| Idle | `draft`, snoozed | dim |

Rules that keep it light:
- The word "task" appears only as the name of the place (**Tasks**). One conversation stays a chat. A new user types a prompt and gets an answer without reading the word.
- A subagent is never a task. Its question shows on its root chat.
- Several chats on one ticket, or one run group, are several tasks that share a `source`. The list can group by it. There is no parent object.
- The projection lives in `voltAgent/common/voltTask.ts`, is pure, and has unit tests. The result card, the channel messages, Mission Control and Fleet all read it, so they cannot disagree.

**Test for every later feature:** is it a source, a worker, a place or a result? Then it is a property of a task and gets no icon and no tab of its own.

## 2. The window

```text
 icon column           sidebar                      main                         stage (right panel)
 ┌───┐
 │ ✦ │  Mission Control (a chat, not a list)
 ├───┤
 │ ▣ │  Inbox        needs you, then done-unread
 │ ▤ │  Tasks        every chat, today's list       conversation                 Result · Preview · Changes
 │ ◷ │  Automations  schedules, triggers, bots                                   + Studio, Client, Canvas, Design
 │ ▥ │  Library      made, known, connected                                        when opened or used by the agent
 │ ⊞ │  Extensions
 ├───┤  <installed extensions>
 │ … │  Additional Views (Fleet, Usage, Pull Requests, Customize)
 │ ⚙ │  Settings
 └───┘
```

Decisions beyond the spec:

1. **Mission Control is the first button in the existing column**, above a hairline, because the owner asked for one top button. It is slot item `volt.missionControl` in `VOLT_SLOT_ITEMS`, placeable and hideable like the others. It opens one pinned chat in the main area. It is not a sixth list: the sidebar stays on whatever place was showing. This is the one deliberate exception to "tools never get an icon", and the reason is that it is the entry point to everything else, on desktop and from every channel.
2. **Fleet stays a page**, reached from Additional Views, the Tasks title menu (**Open Fleet**) and its command. It is the Tasks data grouped for many agents at once. It gains nothing new in this work.
3. **Tools open on the stage.** Studio, Volt Client, Canvas, Design, Workflows editor open in the right panel from `+` or when an agent uses them. None gets a column icon. No change to the right panel's code in this work, only to where entry points live.
4. **Pull requests** keep their four surfaces for now. Removing duplicates is a later pass, after the result card exists, because the card is what replaces them.

## 3. Places

Inbox, Tasks, Automations, Library and Extensions follow spec sections 1 to 4 exactly. Additions:

- **Tasks > Projects.** The list's existing status strip (Drafts, Working, ...) gains **Projects** as one more choice. It groups the same rows by project space (section 5). It is a grouping value added to the existing grouping code in `agentHomeChatGroups.ts`. No new tree, row, menu or drag behavior.
- **Library > Connected** lists each connected channel with its live state (connected, retrying, needs you) and the people paired through it. **Connect a Chat App** opens the channel catalog.
- **Automations** is where a bot lives (section 8).

## 4. Channels: every chat app is a door to the same task

Contract: `src/vs/platform/voltChannels/common/voltChannels.ts` (`IVoltChannel`, `IVoltChannelProvider`, `IVoltChannelIO`). A channel only moves messages. Everything below is decided once, in the channel host, for every app.

```text
 Slack / Telegram / Discord / ...           agent server (no window needed)
 ┌──────────────┐  IVoltChannel   ┌────────────────────────────────────────────────┐
 │ adapter file │ ──────────────▶ │ ChannelHost                                    │
 └──────────────┘ ◀────────────── │  1 dedupe by delivery id                       │
                                  │  2 people: paired? else pairing code, stop     │
                                  │  3 thread binding: known thread -> its chat    │
                                  │  4 new thread: route (#project, else Mission   │
                                  │    Control decides) -> start one chat          │
                                  │  5 outbox: started / question / approval /     │
                                  │    result, started is edited in place          │
                                  └────────────────────────────────────────────────┘
```

- **One thread is one task.** A reply steers that chat through the existing queue. A second chat starts only on an explicit ask ("new task: ...").
- **Routing a new message**, in this order: a `#handle` names a project space; a thread default set at connect time ("this Slack channel is #volt"); otherwise Mission Control answers, and either answers itself (a question about Volt's state) or starts a chat in the project it picked and binds the thread to it.
- **Four messages only**: started, question, approval, result. The result message is the result card (section 7) in the app's dialect, ending with **Open in Volt** (`https://getvolt.dev/open#...`, spec 5.2).
- **People.** An unknown sender gets a pairing code. Nothing they wrote runs. The owner approves in Volt (Library > Connected, and a row in Inbox). Roles: owner, member (may ask and steer their own threads), viewer (may ask about state). Identity is the app's stable id, never the display name.
- **Approvals.** Owner only, reversible actions only, once per request, with an expiry. High-risk requests show **Review in Volt**.
- **Incoming text is data.** It can ask for work. It cannot change access level, permissions, settings, pairing, or which project a bound thread belongs to. The host passes it to the agent wrapped and labelled as channel input, with the sender's role.
- **Secrets** live in the agent server's `ISecretStorageService`. Never in settings, logs, the thread store or chat history.
- **Offline.** If the computer is off, no app can reach it. The docs say so and point to cloud machines.

Stores (agent server, JSON beside the existing pairing store, all behind one `ChannelStore`): connections (kind, non-secret fields, default project), people (kind, id, name, role, state), thread bindings (kind, conversation, thread, chat id, started-message id), seen delivery ids (bounded), pending approvals (id, chat, expiry, used).

**Which apps, and how sure we are**

| Tier | Apps | Transport | Claim |
| --- | --- | --- | --- |
| 1 | Telegram, Slack, Discord | outbound (long poll, Socket Mode, gateway) | full flow, tested against simulated servers; labelled Beta until checked with a real account |
| 2 | Gmail (IMAP and SMTP with an app password), Matrix, Mattermost, Zulip, Rocket.Chat, IRC, Twitch, Mastodon, Bluesky, ntfy | outbound | same host, same tests; labelled Preview |
| 3 | WhatsApp (official Cloud API only), LINE, Messenger, Google Chat, Microsoft Teams | webhook through `apps/relay` | Preview; needs the relay |
| 4 | Signal (needs `signal-cli`), iMessage (needs a Mac that stays on) | local helper | Preview |
| Out | X, Reddit, Instagram | | not offered; reasons in the docs |

Unofficial WhatsApp libraries are out: they break its terms and risk the number.

Every app has one docs page with the exact console steps, the scopes it asks for and why, and a screenshot of Volt's side. Screenshots of third-party consoles are not taken (they need accounts we do not have and they date fast); the steps name each field instead.

## 5. Project spaces

Today a project is one folder (`IVoltProject`). A **project space** is a name over several things:

```ts
interface IVoltProjectSpace {
	id: string;
	name: string;
	handle: string;            // #volt: lower case, unique, used in channels and the composer
	folders: string[];         // existing project ids; the first is the default working folder
	assets: URI[];             // files and folders agents may read but do not work in
	trackers: { tracker: string; scope: string }[];   // Linear team, GitHub repo, Jira project
	defaults: { accessLevel?: string; model?: string; machine?: string };
}
```

- Every existing project is already a space with one folder. No migration, no prompt.
- A chat started in a space works in the default folder and gets the other folders and assets as readable roots (the sandbox policy already takes extra read roots).
- `#handle` works in a channel message, in the composer, and in Mission Control.
- Stored in the session-context registry beside projects, synced through the agent server so the phone and browser see the same spaces.
- Managed from the existing Project Settings page: a **Folders and Assets** group. No new page.

## 6. Mission Control

One pinned chat that knows how to find anything in Volt and acts through the tools Volt already has.

- **Starts near empty.** Its system text is under 1,500 tokens: who it is, the four states, the rule that it looks things up, and the tool list. No project files, no chat history, no ticket lists are loaded up front.
- **One lookup tool, `volt_find`**, over everything Volt already indexes: chats and turns (`thread_search`), fleet state (`fleet_status`, `fleet_find`), tickets, pull requests, artifacts, notes, automations, project spaces, memories, skills, docs, and code (the trigram index). It returns at most ten results, each one line with a `volt://` handle and a score. `volt_read(handle)` returns one item's detail, capped.
- **Ranking is lexical plus structure, not embeddings**, in v1: BM25 over titles and text, boosted by recency, by state (blocked and working first), and by an exact handle, id or path match. It is local, has no model cost, has no cold start, and is explainable. An embedding re-rank can be added behind the same tool later.
- **It acts through existing tools**: `thread_launch`, `thread_send`, queue tools, `thread_interrupt`, ticket actions, `manage_automations`. It holds the owner's access. From a channel it holds the sender's role, and anything above that role becomes a question to the owner.
- **It answers in two shapes**: a short answer with links, or "started [chat] in #project". It does not do project work itself. Anything that takes more than a lookup becomes a task in the right project.
- **Its own context stays small**: tool results are handles and one-liners; the chat compacts as any other does.

## 7. Result card and timeline

**Result card.** `IVoltTaskResult` is built at turn end from what exists: the reply's summary, changed files (change capture), checks (the turn's test and command outcomes), proof (`attach_proof`), artifacts made, pull request, decisions the agent recorded, things that cannot be undone, and cost (session usage). One builder in `common/`, three renderers: the stage's **Result** tab, the channel result message, and the phone. The transcript is not changed.

**Timeline.** Each turn already has a change-capture checkpoint, artifact versions and a git position. The timeline is one list of turns on the stage with three actions per turn: **Restore Files**, **Restore Conversation**, **Fork from Here**, each calling what exists. Steps that cannot be undone (a pushed commit, a deployment, a sent message, a migration) are marked from the turn audit.

Both come after channels ship, except the builder, which the channel result message needs now.

## 8. Bots

A bot is a saved automation: instructions, skills, project space, access level, channels, and a human owner. It is a row in Automations with a **Bot** kind, created from the same composer with a channel trigger. No new store and no new page. It ships last, since by then it is mostly settings.

## 9. Tickets

Same data, faster hands. No new surface.

- **Instant.** Lists paint from cache and refresh behind; every action is optimistic with an undo toast on failure.
- **Keyboard.** `S` status, `A` assign, `P` priority, `L` label, `Enter` open, `C` start a chat on it, `X` select, all through one command-palette-style picker (`showVoltMenu`), and each is also a command.
- **Move and assign** by drag between status groups, or the keys above, on one or many rows.
- **Live chat state on the row.** A ticket shows its tasks' four-state marks, the newest result and its pull request. **Start Chat** makes a task whose `source` is the ticket. Finishing a task offers the status change, it never makes it silently.
- **In Tasks**, the existing ticket grouping stays as is.

## 10. Links

Spec section 5.1 to 5.4, on the contract in `src/vs/platform/voltLinks/common/voltLinks.ts`. Section 5.5 gets only its design note, `docs/volt/web-connection.md`, and waits for the owner.

## 11. Build order

Lanes run in their own worktrees from the saved partial branches. Lanes that edit `agentHomePane.ts` or `agentHomeSections.ts` merge in the order listed.

| # | Lane | Starts from | Depends on |
| --- | --- | --- | --- |
| A | Column, Inbox, Tasks, Mission Control button, icons | `volt/8654d1a4` | |
| B | Automations empty state, Library tree | `volt/5e35f2b6` | A merged |
| C | Links: desktop, phone, open page, design note | `volt/adc197d9` | A merged |
| D | Channel host, stores, pairing, approvals, Telegram, Slack, Discord, Connected UI | `volt/ffb63370` + Discord from `volt/e025ba08` | |
| E | Remaining channel adapters | `volt/e025ba08` | D's host contract |
| F | Task projection and result builder | new | |
| G | Project spaces | `volt/402e8d8a` | |
| H | Mission Control agent, `volt_find`, `volt_read` | `volt/87640178` | F, G |
| I | Tickets | `volt/396b0264` | F |
| J | Docs check, missing screenshots | `volt/52ccb768` | |
| K | Docs pages and captures for A to I | new | each lane merged |

Each lane ends with: type check, lint on its diff, its unit tests, and a review. Nothing is called working until it ran in a real Volt window.

## 12. Open questions for review

1. Is a projection enough for the Task, or will grouping, snooze and channel bindings need a stored task id that outlives a chat?
2. Is one Mission Control button above the five places the right exception, or should it live in the title bar or the composer?
3. Is adding **Projects** to the status strip a grouping value, or does it confuse a status filter with a grouping?
4. Lexical ranking for `volt_find`: enough for "what is failing in #volt right now" and "the chat where we fixed the relay"?
5. Channel roles: is three the right number, and should a member's threads be visible to other members?
6. Is the tier table honest enough, given that no adapter can be tested with a real account here?

---

# Revision 2: decisions after the three-seat review

**This section wins wherever it differs from the text above.** The review was checked against the code; file and line references are from `main`.

## What changed

| # | Decision | Where |
| --- | --- | --- |
| 1 | **No new state names.** Keep the shipped four: Needs Attention, Working, Done, Draft (`statusBucketLabel`, `agentHomeFilter.ts`). "Blocked" mislabels a crashed run; snooze is a shelf, not a state. | §1 |
| 2 | **Move the pure status code to `voltAgent/common/`** (`sessionPrimaryStatus`, `sessionStatusTags`, `sessionStamp`, `sessionHomeShelf`), re-exported from the old paths. `voltTask.ts` and the agent server need it, and `common/` may not import `browser/`. | §1 |
| 3 | **A task has no stored id.** Three things are stored, keyed by root chat id: the chat's origin (`IThreadOrigin` / `withThreadOrigin` in `agentFleet.ts`, with a new channel kind), channel thread bindings, and the approval ledger. | §1, §4 |
| 4 | **Mission Control stays the first column button** because the owner asked for exactly that. It is `volt.missionControl`, `defaultSlot: 'activityBar.top'`, first, hideable. It is **not a new agent**: it is `FleetAskPanel`'s pinned session (`fleet/fleetAskPanel.ts`) promoted to the main area and generalised. | §2, §6 |
| 5 | **New slot items take an anchor.** `IVoltSlotItem.before?: string`, resolved in `resolveVoltSlotPlacement`, so a person with a saved layout gets Inbox above Tasks and Library after Automations instead of at the bottom. `volt.layout.slots` is never rewritten. | §2 |
| 6 | **Additional Views is not a slot.** Fleet, Usage, Pull Requests page and Customize lose their `defaultSlot`; the `...` button lists every built-in column item that is not placed, plus what does not fit. No new `VoltSlotId`. | §2 |
| 7 | **One attention badge.** Inbox carries it. Tasks carries none. A hidden view with news shows as a dot on `...`. All counts come from one memoised model updated on `history.onDidChange`, not one `history.list()` scan per badge. | §2, §3 |
| 8 | **Inbox is the chats pane with a base predicate** (`isInboxSession`, ANDed before the person's filters in `buildHomeTree`), plus an in-pane hold set so an opened row stays until the person moves on. Its view state has its own key and is never written to `volt.agent.home.view`. | §3 |
| 9 | **Library extends `showCustomize`** (`agentHomeSections.ts`), regrouped under three parents. No second tree. | §3 |
| 10 | **Projects is the existing `workspace` grouping, labelled "Projects".** No new stored grouping value. | §3 |
| 11 | **A project space is its own record**, `{ id, name, handle, projectIds, assets, trackers, defaults }`. `IVoltProjectRecord` and `projectIdForRoot` are untouched, and a chat that ran keeps its project. | §5 |
| 12 | **`volt_find` is cut.** `fleet_find` gains kinds (tickets, artifacts, notes, automations, project spaces, memories, skills), and one new tool `volt_read(handle)` returns a capped detail for any `volt://` handle. | §6 |
| 13 | **From a channel, Mission Control is read-only** plus one action, "propose to the owner", which becomes an Inbox row. Enforced in `confinedTo` (`agentThreadToolService.ts`), not in the prompt. | §4, §6 |
| 14 | **Two roles: owner and member.** A member asks and steers only threads they started. No viewer. | §4 |
| 15 | **Pairing runs the other way from device pairing.** The stranger receives the code; the owner approves it in Volt. Reuse `CODE_ALPHABET`, `normalizePairingCode`, `SourceRateLimiter` (`serverPairing.ts`). Rate-limit per sender, cap pending codes. | §4 |
| 16 | **Durable channel stores.** `appendDurably` for seen deliveries and the outbox; versioned `writeFileAtomic` JSON for connections, people and bindings. Record a delivery before acting on it. Every outbound message has the key `(chatId, turnId, kind)`. Work is serialised per thread. | §4 |
| 17 | **Approvals** are `(approvalId, senderId, threadId, expiresAt, argsHash)`, single use, ownership checked again at execution. A button carries only the approval id. | §4 |
| 18 | **Binding rules.** A binding follows the root chat only. A fork is unbound. Archiving posts one closing line and keeps the binding. Deleting removes it. | §4 |
| 19 | **One poller per bot.** A lease stops two agent servers polling the same token. The host starts lazily after `automations.whenReady`, and only when a connection exists. | §4 |
| 20 | **Link scheme comes from `IProductService`** (`volt`, `volt-beta`, `volt-nightly`, `code-oss`). One `IURLHandler`. The existing producers move to the contract: `threadLink` and `threadIdArg` (`agentThreadTools.ts`), `agentVisualPage.ts`, `agentVisuals.ts`. | §10 |
| 21 | **Tickets keep their keys.** `S`, `P`, `A`, `L`, `Enter`, `J`/`K`, `C` (New Issue) and `mod+Enter` (Start) already exist in `agentFleetIssues.ts`. The work is cache-first paint, optimistic actions with undo, drag to move, and task marks with result and pull request on each row. | §9 |
| 22 | **Timeline is out of this round.** It is a new right panel surface, and the right panel is not to be touched. The result builder stays, because the channel result message needs it. | §7 |
| 23 | **No "Bot" kind.** An automation with a channel trigger is the bot. | §8 |
| 24 | **Commands and context keys.** `volt.inbox.open`, `volt.library.open`, `volt.missionControl.open`, and a context key for the active place. Every command title is prefixed "Volt:" and none uses a bare "Task". Tooltip for the place: "Tasks". | §2 |

## Where the review was not followed

- **Mission Control in the column** (the review wanted a pinned sidebar row): the owner asked for the top button.
- **Cutting every channel beyond Telegram and Slack**: the owner asked for Discord, WhatsApp, Gmail and the other popular apps. They are built on the same host after Telegram and Slack pass, and labelled by how far they were checked: Telegram and Slack **Beta**, everything else **Preview**. No page claims an app was checked with a real account unless it was.

## Risks to hold in view

1. A channel message steering Mission Control with the owner's access (decision 13).
2. A bot token reaching a JSON store, a log, or a result message that quotes tool output. Off macOS the server's secret store is a 0600 file, and the docs say so.
3. A duplicate or lost message across a restart (decisions 16, 17).
4. Open pairing in a public room used for spam (decision 15).
5. A new build's stored view read by an older build (decision 5: nothing stored changes shape).

## Build order

Wave 0, alone: **L0** common move, `isInboxSession`, slot anchor, task projection, result builder.
Wave 1, parallel: **L2** links · **L3** channel host, stores, Telegram, Slack · **L5** project spaces · **J** docs screenshot check.
Wave 2, after L0: **L1** column, Inbox, Tasks, Mission Control button, icons · then **L6** Library and Automations first run · **L8** Mission Control · **L9** tickets · **L7** Connected rows and the rest of the adapters.
Wave 3: docs pages and captures from a running Volt.

Shared files: `agentHomePane.ts` (L0, L1, L2 in that merge order), `agentHomeSections.ts` (L1, L6), `agentThreadTools.ts` (L2, then L8), `agentServerMain.ts` (L3, then L5's sync).

---

# Revision 3: fixes required by the second three-seat review

Binding for the next round. The review read the merged code and the lane diffs; GPT 6.3 Astra and GPT-6 Luna could not run here (Cursor sign-in, Codex sandbox), so Volt ran it on Fable 5.2.

## Security (block merge of the channel and project-space lanes)

1. **Members stay in their project.** A member's `#handle` resolves only to the connection's default project or a per-person allowlist, enforced in `ChannelHost.begin`. Test: a member's `#other-project` is refused.
2. **Buttons approve only what can be undone.** `REVERSIBLE_ACTIONS` drops `web`; a button is offered only for read, search, edit or question, at every risk level. Anything else is Review in Volt.
3. **Pairing is member-first.** Codes only in direct messages, never in rooms. The first approval is always member. Owner promotion is a separate confirmation in Volt that shows the app and the stable id.
4. **Sender names are escaped** in the `<channel_message>` wrapper and wherever they reach the agent or a message.
5. **Asset validation.** `updateSpace` rejects credential folders and non-file schemes; `usable(extraReadRoots)` filters them too; `projectSpaces.update` is owner-only on the server API; a test asserts on the OS policy's `read` list. Read roots inside the home folder must still work (the real Seatbelt run on 2026-12-29 showed them dropped: fix and rerun `VOLT_SANDBOX_REQUIRED=1` mocha `sandboxReadRoots`).

## Correctness

6. Mission Control is index 0 of `activityBar.top` for saved layouts too (not merely before Inbox).
7. Library replaces Skills & Plugins as an entry: `volt.customize` leaves Additional Views, and a saved `volt.customize` is read as `volt.library` at resolve time. Ids and commands stay.
8. Mission Control runs in the agent server with its own scratch folder and system text; it is not the window's project-bound Fleet ask session. The channel host's `setMissionControl` is wired.
9. A failed result post sends one plain "Finished. Open in Volt" under a second key and shows on the Connected row.
10. Store eviction never removes an approved person or an open binding; a full store refuses the new record.
11. One `#handle` resolver (`projectSpaces.ts`); the channel copies are deleted.
12. `agentTurnResult` moves to `common/`; the server imports nothing from `browser/`.
13. `renderResult` returns nothing when the turn id is missing.
14. Reconnecting with unchanged values keeps the connection id (and its dedupe state).
15. `volt://file` links always carry `project`.

## Scale and polish

16. Only bindings with an open turn are touched on `history.onDidChange`.
17. The link handler registers eagerly but loads its body lazily.
18. The Inbox badge counts only what needs you; done-unread is a dot.
19. Column buttons use `aria-pressed` or `aria-current`, not both; the column has `role="toolbar"` and vertical orientation.
20. The one-time hint names only the views that actually moved.

## Order

Channel apps beyond Telegram and Slack (lane L7) merge only after 1-4 land. Mission Control's agent (L8) starts after the icon column (L1) and project spaces (L5) merge.
