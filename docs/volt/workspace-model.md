# Volt workspace model: one Task, four places, many doors

Status: draft 1 (Fable 5.2), awaiting review. Base: `53e3a2adb8f`.
Inputs: the owner's spec "Volt: one clear workspace, reachable from anywhere" (sections 1 to 11), the research notes on the interface model, and the owner's request for connectors, faster tickets, projects with several folders, and a master agent.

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
