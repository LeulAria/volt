// Tests for check.mjs, on a small docs app made in a temp folder. Run with `npm run test:shots`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkShots, screenshots } from "./check.mjs";

function check(t, { page, files = [], manifest = {} }) {
  const root = mkdtempSync(join(tmpdir(), "doc-shots-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write("content/docs/tools/page.mdx", page);
  write("src/lib/docShots.json", JSON.stringify(manifest));
  for (const src of files) write(`public${src}`, "x");
  return checkShots(root);
}

const A = "/docs/shots/tools/a.webp";
const PAGE = `# Page\n\n<Screenshot\n  src="${A}"\n  alt="A > B"\n/>\n`;

test("passes when the file and the manifest entry are there", (t) => {
  assert.deepEqual(
    check(t, { page: PAGE, files: [A], manifest: { [A]: [1, 1] } }),
    [],
  );
});

test("reports a screenshot with no file", (t) => {
  assert.deepEqual(check(t, { page: PAGE, manifest: { [A]: [1, 1] } }), [
    `content/docs/tools/page.mdx:3: no file public${A}`,
    `src/lib/docShots.json: no file public${A}`,
  ]);
});

test("reports a screenshot that is not in the manifest", (t) => {
  assert.deepEqual(check(t, { page: PAGE, files: [A] }), [
    `content/docs/tools/page.mdx:3: ${A} is not in src/lib/docShots.json`,
  ]);
});

test("reports a manifest entry with no file, used or not", (t) => {
  assert.deepEqual(check(t, { page: "# Page\n", manifest: { [A]: [1, 1] } }), [
    `src/lib/docShots.json: no file public${A}`,
  ]);
});

test("reads every way of writing src and skips code and comments", () => {
  const mdx = [
    `<Screenshot alt="x" src='${A}' />`,
    `<Screenshot src={"${A}"} alt="x" />`,
    "<Screenshot src={shot} />",
    "```mdx",
    '<Screenshot src="/docs/shots/example.webp" />',
    "```",
    '`<Screenshot src="/inline.webp" />`',
    '{/* <Screenshot src="/later.webp" /> */}',
  ].join("\n");
  assert.deepEqual(screenshots(mdx), [
    { src: A, line: 1 },
    { src: A, line: 2 },
    { src: null, line: 3 },
  ]);
});
