# Scenes waiting to be captured

Shots the docs should have but do not have yet: `scenes/<section>/<page>.json` makes
`public/docs/shots/<section>/<page>.webp`. They were written from the code and have **not been run yet**, so expect to
adjust a label or a wait.

The pages do not name these shots, because `npm run check:shots` fails on a `<Screenshot>` with no image.
[pending.md](pending.md) keeps each tag and the heading it goes under, and also lists the shots that still need a scene.
Once a shot is captured, put its tag back, then delete its scene and its entry there.

```sh
node apps/docs/scripts/shots/launch.mjs --port 9561 --root /private/tmp/vd-shots
node apps/docs/scripts/shots/capture.mjs apps/docs/scripts/shots/scenes/workspace/git-graph-2.json --port 9561
cwebp -q 88 /private/tmp/vd-shots/raw/workspace/git-graph-2.png -o apps/docs/public/docs/shots/workspace/git-graph-2.webp
node apps/docs/scripts/shots/manifest.mjs
node apps/docs/scripts/shots/launch.mjs --stop --root /private/tmp/vd-shots
```

Some need something in the demo project (`/private/tmp/vd-shots/shopfront`) or a click by hand first:

| Scene | Before it |
| --- | --- |
| Any scene that sends a prompt | A signed-in agent |
| `agents/worktrees-and-run-groups-2` | Send the SAVE20 prompt to two or more models and open the comparison |
| `customize/customize-volt-2` | The Playground is a second window; `capture.mjs` takes the first workbench it finds |
| `customize/mcp-servers-2` | A `.mcp.json` that defines a server named `shop-docs` |
| `tools/automations-2` | Two or three automations with a schedule, and a finished run |
| `tools/tickets-2` | A connected GitHub tracker (demo repository) and one of its issues open on its page |
| `tools/studio-2` | A short `demo.mp4` with nothing private in it |
| `tools/volt-client-2` | An `api.http` with a request to `localhost:3000/api/products` and tests, and `npm run dev` running |
| `workspace/browser-2` | `npm run dev` running |

Run `get-started/install` first, on the new profile, and `get-started/ide-mode` last: it leaves the window in the IDE
layout.
