# Screenshot plans

One JSON file per docs section (`<section>.json`). Each lists the shots its pages use and how to reach each screen, so the
docs images can be recaptured for every release:

```sh
node apps/docs/scripts/shots/launch.mjs --project /private/tmp/vd/shopfront   # fresh profile, demo repo, CDP 9555
node apps/docs/scripts/shots/plans/run.mjs [section ...] [--only <shot id>]    # capture → public/docs/shots/*.webp
node apps/docs/scripts/shots/manifest.mjs
```

```json
{
  "section": "workspace",
  "shots": [
    {
      "id": "workspace/scratch-2",
      "page": "workspace/scratch.mdx",
      "alt": "The Scratch board with a sticky note and an arrow drawn beside the chat",
      "caption": "Draw beside the chat.",
      "scene": [
        { "palette": "Agent: Open Scratch", "after": 2500 },
        { "move": [1100, 700] }
      ],
      "clip": null
    }
  ]
}
```

- `id` is the file under `public/docs/shots/` without `.webp`; the page uses `<Screenshot src="/docs/shots/<id>.webp" …>`.
- `scene` is a list of `capture.mjs` steps (see the top of `scripts/shots/capture.mjs`): `palette`, `click` (exact text
  or aria-label), `clickMatch` (regex), `clickAt`, `hover`, `move`, `type`, `key`, `wait`, `waitFor`, `eval`. Each scene
  starts from the chat view with the demo project open, so begin it with whatever gets you to the screen. End it with a
  `move` off the hotspot so no hover card covers the shot.
- `post` (optional) runs after the shot: undo what the scene left running, e.g. hang up a voice call.
- `clip` crops to `[x, y, w, h]` in CSS px of the 1440×900 window, or a CSS selector; `null` shoots the whole window.
- Prefer real content over empty states: ask the agent for something (`type` a prompt, `click` "Send", `waitFor` it to
  finish) before shooting a card or a surface.
