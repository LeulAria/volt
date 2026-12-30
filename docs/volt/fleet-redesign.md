# Fleet redesign: one layout for Issues, Agents and Machines

Status: built 2026-12-30 (Issues, Agents and Machines on the kit; docs in `apps/docs/content/docs/tools/fleet.mdx`).
Differences from the plan below: the Issues tab adds an "Agent working" quick filter; Merge from the panel is not
offered (Volt has no merge feature); the issue page keeps its editable property rows; Machines has no disk meter
(Volt Relay reports none). Owner's request (2026-12-30): "this page looks shit, improve it", with references:
billables.app (Tasks, Workflows, Files, Meetings, Transactions), a sidebar with a second panel for
hierarchy, the T3 Code thread details panel, and a delivery card with a stepper.

## What is wrong today

- Issue rows spend their width on noise: `---` for a missing priority, the word `Open` for every backlog
  issue, a seven-dash progress meter that says nothing the status glyph does not, while titles are cut at
  40 characters.
- The toolbar is five controls of equal weight (Filter, All trackers, List, By progress, All repositories),
  plus two unexplained icons. Nothing tells you how much work there is or where it stands.
- The detail panel is mostly air: a tall vertical list of six steps, "Connections" with one row, and a
  pale filled button at the bottom.
- The three tabs look like three products: Issues is edge to edge, Agents is rounded cards and icon tiles,
  Machines is its own thing.

## The layout (every tab)

```
 Fleet   Issues 8   Agents 3   Machines 1                         synced 1m  ⟳  💬     page header (unchanged)
 ≡ List  ▥ Board                          Filter ▾  Group: Progress ▾  ⌕  ⌨  + New Issue     bar, 40px
 Open        Needs you     Agents working   In review      Done, last 7 days                stat strip
 8           0             0                0              0
 2 with an   nothing waits on you  ...                                                       (label, number, line)
 (Mine) (Needs you) (No agent yet) (Has a PR)  | Tracker is GitHub ×  Clear      8 of 8 issues   chip bar, 40px
 ▾ ◌ Backlog 8                                                     8 open · none with an agent   group header
   ◌  #127  Devices is missing from Volt Settings' sidebar   bug         volt   (L)  Dec 30       rows, 36px
```

The pieces live in `contrib/voltAgent/browser/fleet/fleetKit.ts` (+ `media/fleetKit.css`):

| Piece | Function | Notes |
| --- | --- | --- |
| Bar | `createFleetBar(parent)` → `{ element, start, end }` | 40px, hairline under it. Views go in `start`, tools in `end`. |
| View tabs | `createFleetViewTabs(parent, store, { views, value, ariaLabel, onChange })` | Quiet tabs, the shown one on a soft fill, arrow keys. |
| Icon button | `createFleetIconButton(parent, store, icon, label, onClick, keybinding?)` | 26px square, for search, shortcuts. |
| Stat strip | `createFleetStatStrip(parent, store, { cells, ariaLabel, onClick? })` → `update(id, { value, sub, tone })`, `setPressed(id)` | Flat cells split by hairlines; no background. A click applies the filter the cell counts. |
| Chip bar | `createFleetChipBar(parent, store, { chips, ariaLabel, onToggle, onClear })` → `setPressed`, `setPills`, `setCount`, `setChipHidden` | One-click filters, rules in force as removable pills, Clear, "8 of 12 issues". |
| Section label | `appendFleetSection(parent, label, meta?)` | "Agents · 1 running". |
| Property row | `appendFleetProp(parent, icon, name)` → value element | Icon, name, value; 28px. |
| Meter | `appendFleetMeter(parent, icon, name, fraction, text)` | CPU, memory, disk, context. |
| Stepper | `appendFleetStepper(parent, store, steps, onPick?, picked?)` | Stops on a line with a label under each. |

Rules that hold everywhere: lists are VS Code lists or trees, edge to edge (rows have no margin; the list
has no padding around it); buttons are `createVoltButton`, menus `createVoltDropdown` / `showVoltMenu` or the
context menu service, never native `<select>`; no `backdrop-filter`; no broad `:has()` or `[class*=]` on big
containers; no coloured bars on a row's left edge; system UI font, the code font only for branches and
paths; secondary buttons are outlined/dark grey with a leading codicon, never pale filled blocks.

## Issues tab

**Bar.** Views: List, Board. Tools: Filter (menu with submenus: Tracker, Repository, Label, Assignee,
Priority when any tracker has one), Group (Progress, Status, Assignee), search (opens the existing filter
input in place, `/` and Cmd+F focus it), shortcuts (`?`), New Issue (secondary button with its icon).
"Connect a Tracker" stays when there are no connections. The tracker marks + synced time move into the Filter
menu header or the page header's synced line; they no longer sit in the bar.

**Stat strip.** Open (`n` · "k with an agent"), Needs you (tone bad), Agents working (tone active,
"across r repositories"), In review (open PRs, "checks passing on m"), Done, last 7 days ("w the week
before"). A click on Needs you, Agents working or In review presses the matching chip.

**Chip bar.** Mine (assigned to the signed-in account), Needs you, No agent yet, Has a pull request,
Bugs (a label named bug/defect, hidden when none). Filter menu choices show as pills: "Tracker is GitHub",
"Repository is volt", "Label is enhancement". Count: "8 of 12 issues".

**Rows (36px).** status glyph · priority icon (only when the issue has one; the column collapses when no
shown issue has one) · key (`#127`, muted, fixed width from the widest key) · title (takes the room) ·
up to two label chips (+n) · then right-aligned: what is happening (only when something is: "Working 4m",
"Needs you", "PR #131", "Checks failed"; on hover in Backlog a "Start agent" button) · place (repository or
project, muted, hidden when the view shows only one) · assignee avatars · updated (`1h`, `Dec 30`,
`Oct 2024`). The seven-dash pipe and the word "Open" are gone from rows.

**Group header (32px).** chevron · stage glyph · name · count · right: a one-line summary ("2 agents
working", "1 waiting on review").

**Board.** Columns are the workflow stages. Header: glyph, name, count. Cards: title (two lines max),
`#127 · volt` muted, footer: labels, assignee, agent state, date. Columns sit on a very soft fill with 8px
corners; a muted hint "Drop a card on Agent to start one" above them.

**Detail panel** (organised like the T3 thread panel):

1. Head: tracker mark, `#127`, place; right: Open as Page (⤢), Open in GitHub (↗), close (×).
2. Title, 15px semibold, wraps.
3. Stepper: Backlog → Agent → Test → Review → Pull request → Done, from `ticketWorkflow`. Under it one
   line: "Backlog · since 1h" and what happens next ("Start an agent; the description and comments go
   with it"). Clicking a stop shows that step's facts in that line (like the delivery card's stops).
4. Actions: the one primary action from `AgentFleetIssueActions` (Start agent / Approve and open PR / Ask
   agent to fix / Review and merge) as a secondary button with its codicon, plus a `⋯` menu with the rest.
5. Properties (`appendFleetProp`): Status (tracker state), Priority (if any), Assignee, Labels, Repository,
   Branch (if any), Machine (if any), Updated, Created.
6. Description: the issue body, rendered markdown, clamped to ~10 lines with Show more.
7. Work: section "Agents · 1 running" with the chats (title, state, time); "Pull requests" with PR rows
   (`#131 title`, checks, Merge when ready). The empty case is one muted line, not a heading.

No sticky bottom button bar.

**Full page** (Enter or ⤢): breadcrumb "Issues / #127", previous/next arrows with "3 of 8", close;
content centred at 760px with the same parts in the same order.

## Agents tab

**Bar.** Views: All, Needs you, Working, Subagents, Queue, Background (each with its count). Tools:
search, Stop All Agents and Stop Background (secondary, shown only when something runs).

**Stat strip.** Working, Needs you (bad), Background (running · finished), Finished today, Changed files.

**Chip bar.** This project, Has changes, Failed. Count: "5 of 9".

**Lists.** The existing groups (Needs you, Agents, Subagents, Queue, Background) become edge-to-edge
sections with 32px group headers like the Issues list (no rounded cards, no tile icons). Rows are 36px
in the Issues row language: state glyph · title · project (muted) · model · elapsed or when · actions on
hover. Background rows keep opening to their facts + output tail; the process detail panel takes the
T3 organisation (properties, then output).

## Machines tab

**Bar.** Views: All, Running, Stopped (the existing status filters) + provider filter in the Filter menu.
Tools: search, New Machine (secondary).

**Stat strip.** Running, Agents on machines, Starting, Spend today (when the provider reports a price),
This computer (online/offline).

**Rows.** state dot · name · type · region · agents · uptime · CPU/memory mini bars when known.
**Detail panel:** head, properties, meters (CPU, Memory, Disk via `appendFleetMeter`), chats on it,
actions (Stop, Terminate, Connect) in one row plus `⋯`.

## Not in this change

Saved views ("+ View"), Calendar/Gantt/Workload views, natural-language filters, column footers with sums.
They are worth doing later; the layout leaves room for them in the bar.
