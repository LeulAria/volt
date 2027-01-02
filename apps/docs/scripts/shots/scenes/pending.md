# Screenshot tags to put back

The pages do not name these shots yet, because the images do not exist. Once a shot is captured, put its tag back under the
heading given here and delete its entry. "No scene" means a scene has to be written first.

## Shots to retake

These images exist, but show the sidebar before the new icon column. Keep the tag and replace the image.

| Shot | Page and heading | What it must show |
| --- | --- | --- |
| `tools/fleet`, `tools/fleet-2`, `tools/fleet-3` | `tools/fleet.mdx`, introduction and Tracker | The Fleet header with the tab named Tracker and **Search Fleet** at its right end (the captures still say Issues and show a search per tab); take them in the seeded test window, never with a real tracker |
| `customize/skills-and-plugins` | `customize/skills-and-plugins.mdx`, introduction | The Library list with the Skills & Plugins page beside it |
| `get-started/window-tour` | `get-started/window-tour.mdx`, introduction | The agent window with Fleet first in the icon column (no Inbox icon) and the status bar along the bottom |
| `get-started/concepts` | `get-started/concepts.mdx`, introduction | The icon column with Fleet, Tasks, Pull Requests, Automations, Library, Usage and Extensions (no Inbox) |
| `agents/inbox` | `agents/inbox.mdx`, introduction | The Inbox list (opened with Volt: Show Inbox), with Fleet first in the icon column and no Inbox icon |
| `tools/fleet` | `tools/fleet.mdx`, introduction | Fleet, with its tray icon lit at the top of the icon column, and the Issues tab's filter row: **Search issues** on the left, **Filter**, a **Label** is **bug** chip and a **No agent yet** chip, and a priority set on a GitHub issue. Needs a seeded tracker: the shell's `gh` login leaks real issues into a test window |

## get-started/window-tour-2

`get-started/window-tour.mdx`, under **Status bar**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/window-tour-2.webp" alt="The status bar along the bottom of the agent window with the branch, errors and warnings, and Issue Trackers" caption="VS Code's status bar under the chat list and the chat." />
```

## agents/side-chats-and-subagents-4

`agents/side-chats-and-subagents.mdx`, under **Run a task in a subagent yourself**. No scene.

```mdx
<Screenshot src="/docs/shots/agents/side-chats-and-subagents-4.webp" alt="A Tasks card row with its Run in subagent and Run in new chat buttons and the Run in new chat tooltip" caption="Run a task in a subagent or a new chat from the Tasks card." />
```

| `tools/fleet-2` | `tools/fleet.mdx`, under **Rows and groups** | The Issues board with the thinner column scrollbar in its own gutter, clear of the cards |


## agents/voice-2

`agents/voice.mdx`, under **Start a call**. No scene.

```mdx
<Screenshot src="/docs/shots/agents/voice-2.webp" alt="A voice chat in progress, with the call tray above the composer" caption="A voice chat in progress." />
```

## agents/worktrees-and-run-groups-2

`agents/worktrees-and-run-groups.mdx`, under **Pick a winner**. Scene: `agents/worktrees-and-run-groups-2.json`.

```mdx
<Screenshot src="/docs/shots/agents/worktrees-and-run-groups-2.webp" alt="A model comparison with one card per run showing time, tokens, cost, files and lines" caption="A model comparison: one prompt, several runs, side by side." />
```

## customize/customize-volt-2

`customize/customize-volt.mdx`, under **Build your own in the Playground**. Scene: `customize/customize-volt-2.json`.

```mdx
<Screenshot src="/docs/shots/customize/customize-volt-2.webp" alt="A Playground window with its own chat and the Devtools tab listing the window's layers" caption="A Playground draft, with Devtools beside its chat." />
```

## customize/mcp-servers-2

`customize/mcp-servers.mdx`, under **Approve a project's MCP server**. Scene: `customize/mcp-servers-2.json`.

```mdx
<Screenshot src="/docs/shots/customize/mcp-servers-2.webp" alt="The approval card above the composer showing a project server's command and arguments, with Allow and Don't Allow" caption="Volt shows exactly what will run before it starts a project's server." />
```

## customize/skills-and-plugins-2

`customize/skills-and-plugins.mdx`, under **Example: block a command with a hook**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/skills-and-plugins-2.webp" alt="The Hooks section with its Execution Log listing recent hook runs and their results" caption="The Execution Log shows what each hook did." />
```

## get-started/concepts-2

`get-started/concepts.mdx`, under **Projects**. No scene: open **Project Settings** of a project with one extra folder and one
asset.

```mdx
<Screenshot src="/docs/shots/get-started/concepts-2.webp" alt="Folders and Assets in Project Settings, with the project's handle, a second folder and a PDF" caption="Folders and Assets: what a project's chats may also read." />
```

## get-started/ide-mode

`get-started/ide-mode.mdx`, in the introduction. Scene: `get-started/ide-mode.json`.

```mdx
<Screenshot src="/docs/shots/get-started/ide-mode.webp" alt="Volt in the IDE layout, with the Explorer, an open editor and the Agents side bar" caption="The IDE layout: the full VS Code workbench with your chats beside it." />
```

## remote/cloud-machines-2

`remote/cloud-machines.mdx`, under **2. Choose a size**. No scene.

```mdx
<Screenshot src="/docs/shots/remote/cloud-machines-2.webp" alt="The size picker for a new AWS machine, listing sizes with their hourly prices" caption="Pick a size. Prices are for your region." />
```

## remote/open-in-volt

`remote/open-in-volt.mdx`, under **What the page does**. No scene: open `/open#volt%3A%2F%2Finbox` on the site in a
browser without Volt and wait 2 seconds.

```mdx
<Screenshot src="/docs/shots/remote/open-in-volt.webp" alt="The getvolt.dev open page: Didn't open? with Try Again, Open in Browser and Get Volt" caption="The page tries the Volt app first, then offers the other ways in." />
```

## remote/remote-devices-2

`remote/remote-devices.mdx`, under **Steer a chat from your phone**. No scene.

```mdx
<Screenshot src="/docs/shots/remote/remote-devices-2.webp" alt="The Steer from your phone card above the composer with a QR code" caption="Scan the code to follow this chat on your phone." />
```

## security/sandbox-2

`security/sandbox.mdx`, under **When the sandbox blocks something**. Scene: `security/sandbox-2.json`.

```mdx
<Screenshot src="/docs/shots/security/sandbox-2.webp" alt="A Volt Guard card in a chat naming what was blocked, with buttons to allow or skip it" caption="A Volt Guard card says what was blocked and why." />
```

## tools/slack-and-telegram

`tools/slack-and-telegram.mdx`, under **Pair people**. No scene: it needs a connected bot and a person who wrote to it. Hide
real names and ids.

```mdx
<Screenshot src="/docs/shots/tools/slack-and-telegram.webp" alt="A pairing request in Volt with the person's name and code" caption="Approve the code to let someone in." />
```

## tools/slack-and-telegram-2

`tools/slack-and-telegram.mdx`, under **Example: fix a bug from a Slack thread**. No scene: take it in a Slack test workspace.

```mdx
<Screenshot src="/docs/shots/tools/slack-and-telegram-2.webp" alt="A Slack thread with a request to Volt, its working message, a question with two buttons and the result with Open in Volt" caption="One task, from the request to the result, in a Slack thread." />
```

## tools/tickets

`tools/tickets.mdx`, in the introduction. No scene.

```mdx
<Screenshot src="/docs/shots/tools/tickets.webp" alt="The Issues tab in Fleet with a tracker's issues listed by status" caption="Your tracker's issues in Volt." />
```

## tools/tickets-2

`tools/tickets.mdx`, under **The issue page**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/tickets-2.webp" alt="An issue's page with its description, details, chats and pull requests" caption="One issue, with the chats and pull requests that belong to it." />
```

## tools/tickets-3

`tools/tickets.mdx`, under **Move and assign many issues**. No scene: it needs a connected tracker with a few issues, one
of them with a finished chat.

```mdx
<Screenshot src="/docs/shots/tools/tickets-3.webp" alt="The Issues tab grouped by status, with chat marks on the rows and one row offering Move to In Review" caption="Grouped by status: drag issues between groups, or take the offered move." />
```

## workspace/browser-2

`workspace/browser.mdx`, under **Comment on a page**. Scene: `workspace/browser-2.json`.

```mdx
<Screenshot src="/docs/shots/workspace/browser-2.webp" alt="Design Mode on a page, with an element picked and a comment being written for the agent" caption="Design Mode: pick an element, then say what to change." />
```

## workspace/changes-and-review-2

`workspace/changes-and-review.mdx`, under **The Changes tab**. Scene: `workspace/changes-and-review-2.json`.

```mdx
<Screenshot src="/docs/shots/workspace/changes-and-review-2.webp" alt="The Changes tab beside a chat, with a diff, the scope menu and the Keep All and Undo All buttons" caption="The Changes tab beside the chat." />
```

## workspace/devices

`workspace/devices.mdx`, in the introduction. No scene.

```mdx
<Screenshot src="/docs/shots/workspace/devices.webp" alt="A running simulator in Volt's device panel beside a chat, with its controls rail" caption="A simulator beside the chat, with its controls." />
```

## workspace/library-2

`workspace/library.mdx`, under **Connected**. No scene: it needs a connected chat app and an MCP server.

```mdx
<Screenshot src="/docs/shots/workspace/library-2.webp" alt="The Connected group unfolded, with an MCP server, a connected chat app and Connect a Chat App" caption="Connected: servers, plugins, hooks and chat apps." />
```

## workspace/pr-review

`workspace/pr-review.mdx`, in the introduction. No scene.

```mdx
<Screenshot src="/docs/shots/workspace/pr-review.webp" alt="A pull request open in Volt, with its title, description, checks and merge readiness" caption="A pull request in Volt." />
```

## workspace/pr-review-2

`workspace/pr-review.mdx`, under **Tests**. No scene.

```mdx
<Screenshot src="/docs/shots/workspace/pr-review-2.webp" alt="A pull request's Tests tab with its recommended checks and verification lanes" caption="The Tests tab: choose what to check, then run it." />
```

## customize/appearance-3

`customize/appearance.mdx`, under **Set a chat background**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/appearance-3.webp" alt="The Chat Background section with Picture, Dim, Pixel Grid and Behind Conversations" caption="Pick a built-in picture or upload your own." />
```

## customize/customize-volt-3

`customize/customize-volt.mdx`, under **Switch the layout**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/customize-volt-3.webp" alt="The Switch Layout picker listing Volt, Focus, Review and VS Code" caption="Switch Layout… lists every layout." />
```

## customize/customize-volt-5

`customize/customize-volt.mdx`, under **Switch the look**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/customize-volt-5.webp" alt="The Switch Look picker listing None, Soft, Compact and Square" caption="Switch Look… lists every look." />
```

## customize/customize-volt-4

`customize/customize-volt.mdx`, under **Plugin Layout**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/customize-volt-4.webp" alt="The Plugin Layout page listing buttons, chips and menus with the place each one sits in" caption="Settings > Plugin Layout." />
```

## customize/mcp-servers-3

`customize/mcp-servers.mdx`, under **Turn it on**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/mcp-servers-3.webp" alt="The Connected agents page of Volt Settings with the Allow outside agents switch" caption="Settings > Connected agents." />
```

## customize/settings-2

`customize/settings.mdx`, under **Open Volt Settings**. No scene.

```mdx
<Screenshot src="/docs/shots/customize/settings-2.webp" alt="Volt Settings with All Settings > Volt open and Volt's own pages listed" caption="All Settings > Volt lists Volt's own pages." />
```

## get-started/ide-mode-2

`get-started/ide-mode.mdx`, under **Switch layouts**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/ide-mode-2.webp" alt="The command palette with Toggle Agent / IDE Layout typed and the View command listed" caption="Switch from the command palette in either layout." />
```

## get-started/ide-mode-3

`get-started/ide-mode.mdx`, under **Use chats in the IDE layout**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/ide-mode-3.webp" alt="The IDE layout with cart.js open and a new agent chat open as an editor tab" caption="A chat is an editor tab you can split beside code." />
```

## get-started/install-2

`get-started/install.mdx`, under **Use Volt from the terminal**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/install-2.webp" alt="Volt's command palette with Shell Command: Install 'volt' command in PATH listed" caption="Add the volt command from the command palette." />
```

## get-started/keyboard-shortcuts-2

`get-started/keyboard-shortcuts.mdx`, under **Change a key**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/keyboard-shortcuts-2.webp" alt="The Keyboard Shortcuts editor filtered to Toggle Right Panel, with the box that waits for the new key combination" caption="Press the new keys, then Enter." />
```

## get-started/quickstart-3

`get-started/quickstart.mdx`, under **2. Open a project**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/quickstart-3.webp" alt="The Open Workspace menu under the chat list header, with Local folders, New project, On This Mac and Git Repo" caption="Open Workspace: a local folder, a new project or a Git repository." />
```

## get-started/quickstart-4

`get-started/quickstart.mdx`, under **3. Start a chat**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/quickstart-4.webp" alt="The access menu open under the composer, listing Supervised, Auto-accept edits, Auto and Full access above the sandbox choices" caption="Pick Supervised to approve each command and edit." />
```

## get-started/quickstart-5

`get-started/quickstart.mdx`, under **6. Commit**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/quickstart-5.webp" alt="The commit review above the composer, with a drafted commit, its files and the Commit button" caption="Check the drafted commits before you make them." />
```

## get-started/window-tour-3

`get-started/window-tour.mdx`, under **Chat list**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/window-tour-3.webp" alt="The Filter and sort menu open from the chat list header" caption="Filter and sort the chat list." />
```

## get-started/window-tour-4

`get-started/window-tour.mdx`, under **Side toolbar**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/window-tour-4.webp" alt="The Show in side toolbar menu open beside a chat, with a check on each section that is shown" caption="Pick the sections you want." />
```

## get-started/window-tour-5

`get-started/window-tour.mdx`, under **Files sidebar**. No scene.

```mdx
<Screenshot src="/docs/shots/get-started/window-tour-5.webp" alt="The files sidebar open at the right edge on its Explorer tab, showing the demo project's files beside the chat" caption="The files sidebar on its Explorer tab." />
```

## reference/cli

`reference/cli.mdx`, under **Install the command**. No scene.

```mdx
<Screenshot src="/docs/shots/reference/cli.webp" alt="The Command Palette with Shell Command: Install 'volt' command in PATH selected" caption="Install the volt command from the Command Palette." />
```

## reference/host-tools

`reference/host-tools.mdx`, under **Example: the tools behind one request**. No scene.

```mdx
<Screenshot src="/docs/shots/reference/host-tools.webp" alt="A chat reply with the tool calls the agent made listed above its answer" caption="Tool calls show in the chat as the agent works." />
```

## reference/troubleshooting

`reference/troubleshooting.mdx`, under **Chats and agents**. No scene.

```mdx
<Screenshot src="/docs/shots/reference/troubleshooting.webp" alt="The access picker open above the composer, with Supervised, Auto-accept edits, Auto and Full access" caption="Change how often a chat asks in the access picker." />
```

## reference/troubleshooting-2

`reference/troubleshooting.mdx`, under **Find the logs**. No scene.

```mdx
<Screenshot src="/docs/shots/reference/troubleshooting-2.webp" alt="The Command Palette with Developer: Open Logs Folder typed in and selected" caption="Open the logs folder from the Command Palette." />
```

## remote/cloud-machines-3

`remote/cloud-machines.mdx`, under **Choose how machines connect**. No scene.

```mdx
<Screenshot src="/docs/shots/remote/cloud-machines-3.webp" alt="The How machines connect choices on the Cloud Machines page of Volt Settings" caption="Choose how a new machine reaches you." />
```

## remote/relay-2

`remote/relay.mdx`, under **Reach this computer from your phone**. No scene.

```mdx
<Screenshot src="/docs/shots/remote/relay-2.webp" alt="Add Device with Volt Relay selected and the step that asks for the relay's pairing link" caption="Add Device can use your relay to reach this computer from a phone." />
```

## remote/remote-devices-3

`remote/remote-devices.mdx`, under **Choose how it connects**. No scene.

```mdx
<Screenshot src="/docs/shots/remote/remote-devices-3.webp" alt="The ways to connect in Add Device: Volt Link, Same Wi-Fi, Volt Relay, Tailscale, Cloudflare Tunnel and SSH Tunnel" caption="Pick how the device reaches this computer." />
```

## remote/web-and-phone-2

`remote/web-and-phone.mdx`, under **Let other devices reach your computer**. No scene.

```mdx
<Screenshot src="/docs/shots/remote/web-and-phone-2.webp" alt="Add Device with Cloudflare Tunnel selected and its checklist, before the tunnel is started" caption="Add Device in Volt offers the same tunnels as volt-run." />
```

## security/access-and-permissions-3

`security/access-and-permissions.mdx`, under **Add an allow or deny rule**. No scene.

```mdx
<Screenshot src="/docs/shots/security/access-and-permissions-3.webp" alt="The Add a rule form on the Security page, filled in with shell, npm publish* and Deny" caption="A rule that stops agents from publishing a package." />
```

## security/access-and-permissions-4

`security/access-and-permissions.mdx`, under **Extensions**. No scene.

```mdx
<Screenshot src="/docs/shots/security/access-and-permissions-4.webp" alt="The Access page of Volt Settings with the Permissions list" caption="Volt Settings > Access lists who may do what." />
```

## security/privacy

`security/privacy.mdx`, under **Keep everything local**. No scene.

```mdx
<Screenshot src="/docs/shots/security/privacy.webp" alt="The Tab and Prediction page of Volt Settings with its on and off switch and options" caption="Volt Settings > Tab & Prediction." />
```

## security/sandbox-3

`security/sandbox.mdx`, under **Set the sandbox for a chat**. No scene.

```mdx
<Screenshot src="/docs/shots/security/sandbox-3.webp" alt="The access picker open above the composer, with Off, Workspace write, Read-only and Network access under Sandbox" caption="The sandbox level and the network switch." />
```

## security/sandbox-4

`security/sandbox.mdx`, under **Run outside the sandbox**. No scene.

```mdx
<Screenshot src="/docs/shots/security/sandbox-4.webp" alt="A Volt Guard card asking to type off to confirm, with the Turn Off Sandbox button" caption="Turning the sandbox off takes a typed confirmation." />
```

## tools/automations-3

`tools/automations.mdx`, under **Add a trigger**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/automations-3.webp" alt="The Add Trigger menu of a new automation with the Scheduled submenu open: Every few minutes, Hourly, Daily, Weekly, One time and Custom (cron)" caption="Pick when it runs." />
```

## tools/motion-2

`tools/motion.mdx`, under **Watch it and leave notes**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/motion-2.webp" alt="A deck made with Motion open as slides beside the chat that made it" caption="A deck opens as slides." />
```

## tools/studio-3

`tools/studio.mdx`, under **Ask from Studio**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/studio-3.webp" alt="The Agent menu open in Volt Studio, with ready requests such as Make a Rough Cut and Add Titles" caption="Ready requests in the Agent menu." />
```

## tools/volt-client-3

`tools/volt-client.mdx`, under **Send a request**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/volt-client-3.webp" alt="A GET request in Volt Client with its 200 response, time, size and JSON body" caption="A request and its response." />
```

## tools/volt-client-4

`tools/volt-client.mdx`, under **The ten request kinds**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/volt-client-4.webp" alt="The Kind of request menu open from the badge beside the URL box" caption="Change the kind from its badge." />
```

## tools/volt-client-5

`tools/volt-client.mdx`, under **Import**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/volt-client-5.webp" alt="The Import dialog with a pasted cURL command and the buttons Choose File, Cancel and Import" caption="Paste or drop what you have." />
```

## tools/workflows-3

`tools/workflows.mdx`, under **Build a workflow**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/workflows-3.webp" alt="The workflow builder with the Implement, test and review loop template as connected nodes on the canvas" caption="A workflow in the builder." />
```

## tools/workflows-4

`tools/workflows.mdx`, under **Nodes**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/workflows-4.webp" alt="The node panel open in the workflow builder with a search for shell" caption="Search for a node to add." />
```

## tools/workflows-5

`tools/workflows.mdx`, under **Run a workflow**. No scene.

```mdx
<Screenshot src="/docs/shots/tools/workflows-5.webp" alt="A simulated run in the workflow builder with the Executions panel listing its steps" caption="A simulated run in the Executions panel." />
```

## workspace/browser-3

`workspace/browser.mdx`, under **Browse**. No scene.

```mdx
<Screenshot src="/docs/shots/workspace/browser-3.webp" alt="The browser's More menu open over a page, with reload, zoom, appearance, screenshot and cookie items" caption="The browser's menu." />
```

## workspace/browser-4

`workspace/browser.mdx`, under **Inspect a page and test sizes**. No scene.

```mdx
<Screenshot src="/docs/shots/workspace/browser-4.webp" alt="Responsive Design Mode in Volt's browser: a page in a sized viewport with width, height and rotate controls" caption="Check a page at phone or tablet size." />
```

## workspace/terminals-and-run-3

`workspace/terminals-and-run.mdx`, under **Open a chat's terminals**. No scene.

```mdx
<Screenshot src="/docs/shots/workspace/terminals-and-run-3.webp" alt="The Terminals tab beside a chat, with the dev server the agent started and its output" caption="The Terminals tab." />
```

## tools/fleet-4

`tools/fleet.mdx`, under **The table**. Scene: `tools/fleet-4.json`. Needs a connected tracker with issues (a GitHub
account with the demo repository's issues is enough).

```mdx
<Screenshot src="/docs/shots/tools/fleet-4.webp" alt="Fleet's Issues tab as a table with Issue, Status, Priority, Repository, Assignee, Agent and Updated columns, sorted by Updated, and one issue open on the right with its status pills" caption="The table: sort or hide any column, click a row to see the issue." />
```

## tools/fleet-5

`tools/fleet.mdx`, under **New issue**. Scene: `tools/fleet-5.json`. Needs a connected tracker that can create issues.

```mdx
<Screenshot src="/docs/shots/tools/fleet-5.webp" alt="The New issue box on its second step: a preview card on the left, and Create in, Title, Description, Assignees, Labels, Priority and Start an agent on it on the right" caption="New issue: type one line, check the details, create." />

## tools/tickets-2

`tools/tickets.mdx`, under **Assignees**. Scene: `tools/tickets-2.json`.

```mdx
<Screenshot src="/docs/shots/tools/tickets-2.webp" alt="An issue page with the step bar, Start Agent beside its outlined More Actions button, and the Assignees picker open with an avatar on each person" caption="The issue page with the Assignees picker open." />

## tools/slack-and-telegram

`tools/slack-and-telegram.mdx`, under **The connect dialog**. No scene: open **Connect a Chat App** and click **Telegram**.

```mdx
<Screenshot src="/docs/shots/tools/slack-and-telegram.webp" alt="Telegram's form in the connect dialog: back arrow, Telegram logo and name with Beta and Works behind any router, the Bot token field and Connect" caption="Telegram's form, opened from the list of apps." />

## workspace/commits-and-pull-requests-3

`workspace/commits-and-pull-requests.mdx`, under **The sidebar's Pull Requests list**. Scene: `workspace/commits-and-pull-requests-3.json`.

```mdx
<Screenshot src="/docs/shots/workspace/commits-and-pull-requests-3.webp" alt="The sidebar's Pull Requests list: a search field and filter button above projects with their pull requests" caption="Search and filter pull requests across projects." />
```

## tools/tickets-4

`tools/tickets.mdx`, under **Manage connections**. Scene: `tools/tickets-4.json`.

```mdx
<Screenshot src="/docs/shots/tools/tickets-4.webp" alt="Settings > Integrations: issue trackers with their logos, status pills and outlined Connect buttons" caption="Issue Trackers in Settings." />
```

## Ticket cost

No scene. It needs a connected tracker with a parent issue, sub-issues, and chats that have spent something.

| Tag | Page and heading |
| --- | --- |
| `<Screenshot src="/docs/shots/tools/tickets-4.webp" alt="An issue's Agents list with a dollar figure at the end of each row, the sum in the heading, a Sub-issues list with each sub-issue's agents and cost, and Total with sub-issues" caption="What each agent, each sub-issue and the whole ticket cost." />` | `tools/tickets.mdx`, What a ticket cost |



## Fleet Tracker: ring status marks and column filters

No scene. The Tracker tab needs a connected tracker with made-up issues (a fresh profile has none, and the developer's own `gh` login shows real repositories). Retake `tools/fleet.webp` showing the ring status marks, the **Filter** button with its count, and a filtered column header.

| Tag | Page and heading |
| --- | --- |
| `<Screenshot src="/docs/shots/tools/fleet.webp" alt="Fleet's Tracker tab: issues with ring status marks, the Filter button showing one filter, and the Repository header marked as filtered" caption="The Tracker tab, filtered by repository." />` | `tools/fleet.mdx`, Tracker (replaces the current capture) |

## Volt Connect in Add Device and Steer from your phone

No scene. Both need a Volt signed in to a getvolt.dev demo account with its bridge online (a fresh profile is signed out, and a real account must not be shown). Blur or crop the QR code's link if it is live.

| Tag | Page and heading |
| --- | --- |
| `<Screenshot src="/docs/shots/remote/remote-devices-2.webp" alt="Add a device with Volt Connect picked first under Connect over, marked Recommended and Ready: the getvolt.dev QR code with New code in and Copy link on the left, and the steps Signed in to Volt, This computer is on getvolt.dev and Scan the code with your phone on the right" caption="Volt Connect in Add Device." />` | `remote/remote-devices.mdx`, Volt Connect |
| `<Screenshot src="/docs/shots/remote/remote-devices-3.webp" alt="The Steer from your phone card above a chat's text area showing the Volt Connect QR code, its hint and countdown, with Copy Link and More Ways" caption="Get Started shows the code in the card." />` | `remote/remote-devices.mdx`, Steer a chat from your phone |
| `<Screenshot src="/docs/shots/remote/volt-account-2.webp" alt="The account menu: Demo User with a flat initial on a solid circle, Connect a device, the Devices list with Chrome on Mac connected directly, Open getvolt.dev and Sign out" caption="A browser connected directly to this computer." />` | `remote/volt-account.mdx`, The account menu (replaces the current capture: the initial is now regular weight on a flat circle) |

## workspace/terminals-and-run: the waiting chip

No scene. It needs a chat whose agent ended its turn with a live `watch_job` (a check that prints a count, such as `3/16 jobs`) and a timer, so the chip shows a title, its progress and `+1`.

| Tag | Page and heading |
| --- | --- |
| `<Screenshot src="/docs/shots/workspace/terminals-and-run-2.webp" alt="The chip row above the composer: a waiting chip with a dot loader, Wait for CI on main, 3/16 jobs and +1" caption="What an idle chat still waits on." />` | `workspace/terminals-and-run.mdx`, The waiting chip |

## workspace/terminals-and-run: how a job row ends

No scene. It needs three ended job waits in one chat: one finished, one failed with a reason, and one whose check did not work.

| Tag | Page and heading |
| --- | --- |
| `<Screenshot src="/docs/shots/workspace/terminals-and-run-3.webp" alt="Three job rows under the agent's reply: a check mark and finished, an error mark and failed with its reason, and a muted row that stopped watching because its check did not work" caption="A job row says how it ended." />` | `workspace/terminals-and-run.mdx`, How a job row ends |

## reference/host-tools: a batch's calls

No scene. It needs a chat with a `tool_batch` row where one call failed, and the row's dialog open.

| Tag | Page and heading |
| --- | --- |
| `<Screenshot src="/docs/shots/reference/host-tools.webp" alt="The dialog of a Ran 3 tools together row: 2 of 3 worked, then Workspace status and Instant grep with check marks and Find files with an error mark and its reason" caption="Each call of a batch, with how it ended." />` | `reference/host-tools.mdx`, Tools about tools |

## get-started/window-tour-2: editor items only with a file

The `get-started/window-tour-2` shot above must be taken with the chat in focus: the bar shows the branch and the errors and warnings, and no `Ln, Col`, `Spaces`, encoding, language or keyboard layout item.

## Phone shots still to take

Taken on 2027-01-02 from the web rig at 393 wide (see the pages): `remote/web-and-phone-2` (retaken with the floating
bar and the Chats page), `-4` (Context Usage and Branch sheets), `-5` (Install Volt row and the page's offer), `-6`
(the status pill and a banner), `-7` (automations as cards) and `agents/context-and-compaction-3` (Session Usage).
These are still missing. None has a scene; each needs a phone-sized browser window (390 wide) on a seeded profile.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-8.webp" alt="Volt on a phone: the Inbox with its All, Needs you, Unread, Working and Failed tabs and one row per chat, and Chats with the search field, its tabs, a pinned chat and the recent ones" caption="The Inbox and Chats on a phone." />` | `remote/web-and-phone.mdx`, Home and the Inbox (superseded by `-17` and `-18` below) | One chat waiting on an approval, one working, one failed and two finished unread. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-9.webp" alt="The Explorer in the browser with the desktop's Material file icons" caption="The browser shows your desktop's file icons." />` | `remote/web-and-phone.mdx`, File icons | A project with several file types. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-10.webp" alt="Volt on a phone: the Changes sheet with lines added and removed as its figure and the Review, Commit & Push and More tiles, and the Pull Request sheet with its number, state, checks and the Open, Merge and Refresh tiles" caption="Changes and the chat's pull request as sheets." />` | `remote/web-and-phone.mdx`, Chips and cards as sheets | Uncommitted changes and a linked pull request. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-11.webp" alt="A model's options sheet on a phone with the Effort ruler: thin ticks, the High tick taller and in the accent colour, the level names under the ticks and the list of levels below" caption="Effort as a ruler to drag along." />` | `remote/web-and-phone.mdx`, Example: set a model's effort on a phone | A model with effort levels. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-12.webp" alt="Volt on a phone: a banner pulled down with a chat's question and a Reply field, and an open chat with a column of avatars on its right edge and one chat's name beside it" caption="Reply from a banner, and the rail of other chats." />` | `remote/web-and-phone.mdx`, What your agents are doing | Two chats with a turn running and one that stops on a question while another page is on screen. |

## Concentric pills

No scene. It needs a phone-sized browser window (390 wide) on a seeded profile, touch emulated so the workbench has
`volt-mobile-touch`, and a new chat with nothing typed.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-13.webp" alt="A new chat's composer on a phone: the row of chips for the project, the branch, the machine and the access above it, the round + and send buttons inside its corners, and the Plan New Idea and Multitask pills under it with no shortcut beside them" caption="Pills, chips and round buttons share one geometry." />` | `remote/web-and-phone.mdx`, Typing, selecting and scrolling | A project with a branch, so the chips row reads a project name, a branch, This machine and Full access. |

## Side toolbar sheet

No scene. It needs a phone-sized browser window (390 wide) on a seeded profile, a chat open with at least one turn, and
the side toolbar opened from the list icon in the title bar. The sheet must show the drag handle, the **On this window**
rows (Explorer, Terminal, Browser, Related Chats, Agent Resources, Run Script), **Ticket** with **Link a ticket** and
**Spin off a chat**, **Pull requests** with **Changes** and **All pull requests**, and **Context** with its share and bar.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-19.webp" alt="Volt on a phone: the chat's side toolbar as a bottom sheet, with On this window, Ticket, Pull requests and Context as headed groups of rows of one height, each with its icon and label in the same columns" caption="The chat's side toolbar as a sheet." />` | `remote/web-and-phone.mdx`, Chips and cards as sheets | A chat with a turn, in a project with a git repository. |

## Bottom bar and chat chrome

The phone's bottom bar is now a bar across the bottom edge with five labelled tabs (Home, Inbox, PRs, Automations,
Settings), a chat has the whole screen with a back button and no bar, and getvolt.dev's loading screen on a phone is
that chat screen. None of these has a scene; each needs a phone-sized browser window (390 wide) on a seeded profile.
`remote/web-and-phone-2` and `-6` still show the floating pill: retake both in the same session and update their `alt`.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-14.webp" alt="Volt on a phone: Home with the bottom bar across the bottom edge, its five tabs Home, Inbox, PRs, Automations and Settings as an icon over a name, Home bright and a count on the Inbox icon" caption="Home, with the bottom bar." />` | `remote/web-and-phone.mdx`, The bottom bar | Several chats, one of them waiting on an approval so the Inbox has a count. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-15.webp" alt="Volt on a phone: a chat on the whole screen, with the back button at the left of the title bar, the chat's title and its buttons, the transcript, the composer at the bottom edge and no bottom bar" caption="A chat has the whole screen and a back button." />` | `remote/web-and-phone.mdx`, A chat has the whole screen | A chat with a few turns, opened from Home. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-16.webp" alt="getvolt.dev loading on a phone: the new chat screen with the back button and New Agent in the title bar, the row of chips, the composer, no bottom bar, and a pill at the bottom that reads Connecting to Work Mac… on one line" caption="getvolt.dev while it connects to your computer." />` | `remote/web-and-phone.mdx`, A chat has the whole screen (after the paragraph on what getvolt.dev draws while it connects) | getvolt.dev reloaded on a paired phone, caught while it connects (throttle the network). |

## List then detail

Settings on a phone shows a list, then the page a row opens, with a back arrow and the page's name at the top
(`remote/web-and-phone.mdx`, Settings, "A list, then the page"). Neither shot has a scene; each needs a phone-sized
browser window (390 wide) on a seeded profile. Add the tags to the page once the shots exist.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-20.webp" alt="Volt on a phone: Settings, Extensions as a list of extensions with the number of settings of each, and one extension's settings as the next page with a back arrow and its name at the top" caption="Extensions as a list, then one extension's settings." />` | `remote/web-and-phone.mdx`, A list, then the page | Two or more extensions that add settings. Take the list, tap a row, take the page, and put the two side by side. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-21.webp" alt="Volt on a phone: Providers & Models with the search field right under the header, the line that says when the providers were checked with its refresh button, then Overview and the providers as plain rows" caption="Providers & Models, with the search on top." />` | `remote/web-and-phone.mdx`, A list, then the page | A few providers signed in, so the list has rows with status dots and model counts. |

## Usage, Extensions and Automations on a phone

The text is in `remote/web-and-phone.mdx`; the pages have no `<Screenshot>` tag for these yet. None has a scene: each
needs a phone-sized browser window (390 wide) on a seeded profile, opened from the web rig.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-22.webp" alt="Usage on a phone: Spent in the last 7 days with the amount under it, the Next reset and First to run dry cards side by side, and the chart of limits with one lane per limit" caption="Usage on a phone." />` | `remote/web-and-phone.mdx`, Usage | A profile with usage in the last 7 days and at least two limits, one of them in use. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-23.webp" alt="An automation's page on a phone: back, Save, Run Now and the menu in the top bar, the name, the switch with Inactive, the repository and By You, and the Triggers card with Every day at 3:00 PM, its time zone and Next run under it" caption="An automation's page on a phone." />` | `remote/web-and-phone.mdx`, Automations | A saved automation with one daily schedule trigger, on its **Settings** tab. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-24.webp" alt="Extensions on a phone: rows with an icon, a name, downloads and rating, a description and a publisher, an Install button and an Install Pre-Release button with its arrow, both as pills" caption="Extensions on a phone." />` | `remote/web-and-phone.mdx`, Extensions | A search with results, one of them with a pre-release. |

## Home and Inbox

The phone's Home and the Inbox's rows changed: Home now leads the chats (four count cards, the grouped card, the
Usage card and Recent), and an Inbox row carries a status icon and its word. No scene; each needs a phone-sized
browser window (390 wide) on a seeded profile. Home's Usage card reads the machine's real usage even on a fresh
profile: take the shot only while the card is the short one with no numbers, or cover the card before it is saved.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-17.webp" alt="Volt's Home on a phone: the title Home with Search and New Chat beside it, four cards for Needs you, Working, Unread and Pinned with their counts, a grouped card with All chats, Projects, Settled and Archived, the Usage card, and Recent with See all over five chats" caption="Home on a phone." />` | `remote/web-and-phone.mdx`, Home and the Inbox (after the Home table) | One chat waiting on a question, one working, two finished unread, one pinned, in two projects. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-18.webp" alt="Volt's Inbox on a phone: the All, Needs you, Unread, Working and Failed tabs, and rows with a status icon, the project and branch, Has a question, Failed and Done in their colours, the title, the latest reply and the model" caption="The Inbox on a phone." />` | `remote/web-and-phone.mdx`, The Inbox | One chat with a question, one waiting on an approval, one failed and two finished unread. |

## Segmented lists

The phone's lists are grouped cards now (`remote/web-and-phone.mdx`, The bottom bar, the paragraph "Lists on a phone
are grouped cards"): every row its own rounded surface with a thin gap to the next, the first and last row of a group
with the group's large corners, and the bottom bar's tab on screen bright and bold. The shots of Home
(17), the Inbox (18), Settings and the bar (2) show the old hairline rows and want retaking too. No scene; each needs a
phone-sized browser window (390 wide) on a seeded profile. Add the tags to the page once the shots exist.

| Tag | Page and heading | Needs |
| --- | --- | --- |
| `<Screenshot src="/docs/shots/remote/web-and-phone-25.webp" alt="Volt's Home on a phone with its lists as grouped cards: the four counts as one group of cards with an icon tile each, All chats, Projects, Settled and Archived as four rows with an icon tile each and a thin gap between them, the Usage card, and Recent with See all over chats as rows of one group, above the bottom bar with Home bright and bold" caption="Home on a phone: lists as grouped cards." />` | `remote/web-and-phone.mdx`, The bottom bar (after the paragraph on grouped cards) | One chat waiting on a question, one working, two finished unread, one pinned, in two projects. Take it while the Usage card is the short one with no numbers. |
| `<Screenshot src="/docs/shots/remote/web-and-phone-26.webp" alt="Volt's Settings on a phone with its lists as grouped cards: the account as one rounded row, then each section's pages as a group of rows under the section's name, the first and last row of a group with large corners" caption="Settings on a phone: each section a group of rows." />` | `remote/web-and-phone.mdx`, Settings | Signed in, so the account row shows a name; scrolled to show at least two sections. |

## Phone: no tools grid, no New chat tile

Settings on a phone has no grid of tools any more (they are in the title bar's **…** menu, with **More** at its end),
and the Context Usage sheet has two tiles, **Compact now** and **Details**. Retake the shot whose picture still shows
them; the tag already on the page stays as it is.

| Shot | Page and heading | Needs |
| --- | --- | --- |
| `web-and-phone-4.webp` | `remote/web-and-phone.mdx`, the composer's chips as sheets | A chat with a few turns; the Context Usage sheet open, then the Branch sheet. |

## Phone: tiles, stroke icons, pills and the tools page

`remote/web-and-phone.mdx` now describes the title bar's buttons as tiles with no history arrows, Home's icons on
tinted tiles, chips for every filter, pills for buttons and dropdowns, 44px Settings fields, the tools page's tab row
without the layout buttons, and Usage in one column. `web-and-phone-7.webp` (Automations) was retaken on 2027-01-02.
The shots below still show the round buttons, the pill of tabs and the old bar, and want retaking; each needs a
phone-sized browser window (390 wide) on a seeded profile with no real account, path or spend in it.

| Shot | Page and heading | Needs |
| --- | --- | --- |
| `web-and-phone-2.webp` | `remote/web-and-phone.mdx`, The bottom bar | A chat, the list of chats with its chips, Settings and the account sheet, side by side. |
| `web-and-phone-6.webp` | `remote/web-and-phone.mdx`, What your agents are doing | The list of chats with a working chat's pill over the bottom bar. |
| `web-and-phone-5.webp` | `remote/web-and-phone.mdx`, Install Volt on your phone | Settings with the Install Volt row, in the segmented list. |

## Phone: per-page headers, Threads, the Settings profile, gestures

`remote/web-and-phone.mdx` now describes each page's own header (no breadcrumbs), the Threads tab (the Inbox) with
the paper plane and Home with the inbox tray, Usage as the grouped card's last row, the search field atop the list of
chats, the Settings profile (account, computer, computers, devices, account actions), the grouped tools launcher and
the Gestures section. `web-and-phone-7.webp` (Automations) was retaken on 2027-01-02. Wanted, each in a phone-sized
window (390 wide) on a seeded profile with no real account, path or spend in it (Home's Usage row and the Usage page
read the machine's real spend: crop or cover them):

| Shot | Page and heading | Needs |
| --- | --- | --- |
| `web-and-phone-2.webp` | The bottom bar | A chat with its header, the list of chats with its search field, Settings with the profile, and the bar with Home and Threads. |
| `web-and-phone-27.webp` (new) | Settings | The profile signed in through getvolt.dev: the account card, the computer card, Computers and the computer's group. Needs a host page with an account. |
| `web-and-phone-28.webp` (new) | Gestures | A swipe between two tabs caught mid-way (a recorded frame), the next page sliding in. |

