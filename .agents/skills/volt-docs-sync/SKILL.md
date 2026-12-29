---
name: volt-docs-sync
description: Load whenever you add, change or remove a user-facing Volt feature (UI, command, setting, shortcut, agent tool), before you call the work done. Covers updating the website docs in the same change - which page in apps/docs/content/docs, what to write, a real use-case example, and a fresh screenshot captured from a running Volt.
---

# Volt docs sync

A feature is not done until the website docs describe it and show it. The docs change ships in the same commit or PR as the
feature, never as a follow-up.

## When it applies

- Applies: a new, changed, renamed or removed page, panel, button, menu item, command, shortcut, setting or agent tool, or
  a default or flow that now behaves differently for the user.
- Does not apply: refactors, tests, CI, performance work and bug fixes that leave the documented behaviour and the UI as
  they were.
- Removed a feature? Remove its section, its shots and the links to it.

## 1. Find the page

Pages are `apps/docs/content/docs/<section>/<page>.mdx`. The sections are `get-started`, `agents`, `workspace`, `tools`,
`customize`, `remote`, `security` and `reference`.

- Search `apps/docs/content/docs` for the feature's name, its UI labels and its command. Update every page that mentions it,
  not only the main one (`get-started/keyboard-shortcuts.mdx`, `customize/settings.mdx` and `reference/host-tools.mdx` often do).
- If no page fits, add `<page>.mdx` with `title`, `description` and `icon` frontmatter like its neighbours, and add
  `"<page>"` to `pages` in that section's `meta.json`. The order there is the order in the nav.

## 2. Write it

Cover these, in this order:

1. What it is and why you would use it, in one or two sentences.
2. How to open and use it. Take labels, commands and shortcuts from the code or the running UI, not from memory.
3. `## Example: <the job it does>`: one concrete scenario, the exact prompt or clicks, and the result the user sees.
4. The settings it adds: name, values, default.

Style: plain, short sentences. UI labels in **bold**, tools, files and prompts in `code`. Match the existing pages: tables for
lists of actions, `<Steps>` for ordered clicks, `<Cards>` under **Next steps**. Describe only what works today.

An example section looks like this:

```mdx
## Example: turn a bug report into a checklist

You have a long bug report and want to work through it in order.

1. Run **Open Notes Beside Chat**.
2. Send: `Read the bug report I attached and write a note with one checklist item per bug.`
3. The chat shows a note card. Click it to open the checklist beside the chat.
```

## 3. Capture a fresh screenshot

Every feature gets at least one real capture from a running Volt with your change in it. Never use a mockup, a generated
image or an old shot. When the UI of a documented feature changes, replace its shot.

Read `apps/docs/scripts/shots/README.md` for the exact usage of the tools, then:

1. Start a throwaway instance with `apps/docs/scripts/shots/launch.mjs`: a Volt dev build with a fresh profile, a demo repo
   and a CDP port.
2. Drive it with `apps/docs/scripts/shots/capture.mjs`. It connects over CDP, sets a 1440x900 viewport at 2x, runs commands
   from the Command Palette, clicks by text and saves a PNG.
3. Get the feature into a useful state first: real content in it, no empty state, no loading spinner, no stray toast. Use
   the dark theme. Shoot the whole Volt window, or a tight crop when the feature is small.
4. Convert it: `cwebp -q 90 <shot>.png -o apps/docs/public/docs/shots/<section>/<page>.webp`. Further shots for the same page
   are `<page>-2.webp`, `<page>-3.webp`. Keep the PNG out of the repo.
5. Put it in the page, next to the text it illustrates. `<Screenshot>` is global, so it needs no import:

   ```mdx
   <Screenshot src="/docs/shots/<section>/<page>.webp" alt="what it shows" caption="one short line" />
   ```

6. Run `node apps/docs/scripts/shots/manifest.mjs`. It writes each shot's size to `apps/docs/src/lib/docShots.json`. A `src`
   that is not in that file renders nothing, with no error.
7. Run `npm run check:shots` in `apps/docs`. It fails when a `<Screenshot>` has no image file or no entry in
   `docShots.json`, or when `docShots.json` names a missing file. CI runs it too.

If you cannot run Volt where you are, write the docs anyway, without the `<Screenshot>` tag (the check fails on a tag with no
image), and say plainly that the screenshot is missing. Put a scene for it in `apps/docs/scripts/shots/scenes/` and its tag in
`scenes/pending.md`, so a later capture pass can add it. Do not reuse an outdated shot to fill the gap.

### Privacy

The shots are public. Use the fresh profile and the demo repo only, never your own profile or project. No real email, account
name, AWS account number, token, home folder path or private project may be visible. Open every final image and look at all
of it, including the sidebar, the title bar and terminal prompts, before it is committed.

A fresh profile does not isolate everything. The Usage page reads your real Claude logs (real spend), and Agent Resources,
Skills and MCP list your global `~/.claude`, `~/.cursor` and `~/.codex` files. Crop those shots to what is safe, or skip them.

## Checklist

- [ ] Every page that mentions the feature is updated; a new page is in its `meta.json`.
- [ ] The page has an `## Example: ...` section with a real scenario.
- [ ] A fresh shot is in `apps/docs/public/docs/shots/`, in the page, and in `docShots.json`.
- [ ] You opened each shot and it shows nothing private.
- [ ] `cd apps/docs && npm run check:shots && npx tsc --noEmit && npm run build` passes.
- [ ] You looked at the page in a browser at desktop and mobile (375px) widths, and the shot renders at both.
- [ ] The docs files are in the same commit or PR as the feature.
