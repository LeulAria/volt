# Docs screenshots

Real captures of Volt for the docs, taken from a throwaway dev instance over CDP. The rule for when to take them is
`.agents/skills/volt-docs-sync/SKILL.md`.

## 1. Start the test instance

From the repo root, with the dev build compiled (`out/` current):

```sh
node apps/docs/scripts/shots/launch.mjs                 # /tmp/vd: fresh profile, demo project, CDP port 9555
node apps/docs/scripts/shots/launch.mjs --stop          # stop it (and its agent server)
```

- `--project` takes another folder, `--port` another CDP port, `--root` another scratch folder.
- The demo project (`demoProject.mjs`) is a small shop with a cart bug (`SAVE20` takes $20 off, not 20%), tests, a launch
  config and a short history by made-up authors. Good first prompt: "Fix the SAVE20 bug in src/cart.js and run npm test".
- Open projects by their real path: on macOS `/tmp` is a symlink, so pass `--project /private/tmp/vd/shopfront`, or Git
  views show no changes.
- The window is a real window on your desktop. Say which one is the test window, and don't type into it while a scene runs.

## 2. Capture

A scene is a JSON array of steps (the full list is at the top of `capture.mjs`):

```json
[
  { "palette": "Agent: Open Scratch", "after": 2500 },
  { "move": [1100, 700] },
  { "shot": "/tmp/vd/raw/workspace/scratch.png" }
]
```

```sh
node apps/docs/scripts/shots/capture.mjs scene.json
```

- The viewport is 1440x900 CSS px at 2x, so shots are 2880x1800. `clip` takes CSS px.
- `click` matches visible text or `aria-label`; when text is split across elements, look up the element with `eval` and
  use `clickAt`. Add `"optional": true` to keep going when something is missing.
- After clicking a sidebar row, `move` the pointer away: its hover card stays open and covers the chat.
- Wait for the agent with `{ "waitFor": "!/Working \\d/.test(document.querySelector('.monaco-workbench').innerText)", "timeout": 240000 }`.
- Fill a surface with real content first (ask the agent to draw a board, write a note, run the server) instead of
  shooting an empty state.

## The landing page tour

The home page's "Click through volt." tour is captured the same way, by one script that runs a real agent turn on a
throwaway clone of this repo and writes `public/tour/*.webp` and `src/lib/tour.json` (screens, step text, hotspots):

```sh
node apps/docs/scripts/tour/tour.mjs            # --keep leaves the test window open
```

Re-run it for each release. The step text, the prompt and the pull request it opens are at the top of `tour.mjs`.

## 3. Publish

```sh
cwebp -q 88 /tmp/vd/raw/workspace/scratch.png -o apps/docs/public/docs/shots/workspace/scratch.webp
node apps/docs/scripts/shots/manifest.mjs
```

`npm run check:shots` (in `apps/docs`, also run by CI) fails when a page names a shot that has no file or no manifest entry.

Then add `<Screenshot src="/docs/shots/workspace/scratch.webp" alt="..." caption="..." />` to the page, with an `alt` that
describes exactly what the shot shows. Look at every shot before committing (see Privacy in the skill).

Never link to a shot file (`<a href="/docs/shots/...">`): the build's prerender crawler follows the link, renders the
image as a page and overwrites the static file with a broken text copy. After `npm run build`, `cmp` a few files in
`public/docs/shots` against `.output/public/docs/shots`.
