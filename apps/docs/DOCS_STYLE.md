# How Volt's docs are written

The bar: someone lands on a page from search, gets the answer in the first screen, and can scan the rest. Brief, clear,
complete. Facts come from the code and the running app, never from memory.

## Page shape

```mdx
---
title: Fleet
description: >-
  One sentence that says what the page covers, with the words people search for (it is the search snippet).
icon: LayoutDashboard            # a lucide-react icon name, or brand:<id> on provider pages
keywords: [agents overview, running agents, background processes, dashboard]
---

Two sentences at most: what it is and why you would use it.

<Screenshot src="/docs/shots/tools/fleet.webp" alt="exactly what the shot shows" caption="one short line" />

## Open it            ← how to reach it: the click path, the command, the shortcut
## Use it             ← the main jobs, one short subsection each, image next to the text it explains
## Example: <job>     ← one real scenario: the exact prompt or clicks, and what the user sees
## Settings           ← table: Setting | Default | What it does
## Next steps         ← <Cards> with 2–4 related pages
```

Not every page needs every heading; keep the order.

## Rules

- **Lead with the answer.** First paragraph = what it is. No "In this page we will…", no history, no marketing.
- **Short.** One idea per sentence, 2–4 sentences per paragraph. Cut repetition; say a thing once and link to it elsewhere.
  Aim for about half the length of a wordy page without losing a single fact, setting, label or command.
- **Scannable.** Tables for lists of options, actions, statuses and settings. `<Steps>` for ordered clicks. Bullets for
  3+ parallel items. A callout only for something that would surprise or hurt the reader.
- **Exact labels.** UI labels in **bold**, exactly as the app shows them (look them up in `src/vs/**` `localize(...)`
  strings). Commands, files, settings and prompts in `code`. Shortcuts as `<kbd>⌘</kbd><kbd>K</kbd>`.
- **Images where they explain.** Wherever text describes something on screen (a panel, a menu, a dialog, a card, a
  before/after), put a screenshot right after that text. See "Screenshots" below.
- **Searchable.** `description` uses the words a person would type. `keywords` lists 4–8 synonyms and task phrases
  ("api key", "sign in", "local model") that are not already in the title. Headings are task-shaped ("Add an API key",
  not "API keys").
- **Links.** Link the first mention of another feature to its page. Relative docs links: `/docs/<section>/<page>#anchor`.
- **Keep what works.** Keep every existing `<Screenshot>`, `## Example:` section, table of settings and link target unless
  it is wrong. Never invent a feature, label, default or command. If unsure, leave the existing wording.
- **Tone.** Plain, direct, second person. No exclamation marks, no "simply", "just", "easy", "powerful", "seamless".

## Screenshots

Shots are real captures from a fresh Volt dev instance (`scripts/shots/launch.mjs`, the demo repo `shopfront`), taken by
`scripts/shots/capture.mjs` from a plan file. See `scripts/shots/plans/README.md`.

- Name: `/docs/shots/<section>/<page>.webp`, then `<page>-2.webp`, `<page>-3.webp`… Never reuse a name with a different
  picture.
- `alt` says exactly what is visible. `caption` is one short line, or nothing.
- Privacy: no real email, account, token, home path or private project. Never plan shots of the Usage page, Agent
  Resources, Skills/MCP lists or Containers: they show the machine owner's real data.
