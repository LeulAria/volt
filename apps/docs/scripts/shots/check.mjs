#!/usr/bin/env node
// Checks that every docs screenshot exists. <Screenshot> renders nothing for a src that is not in
// src/lib/docShots.json, with no error, so a missing shot is invisible on the site. This fails when
//   - a <Screenshot> has no literal src, or its src has no file under public/ or no manifest entry
//   - the manifest names a file that is not there
//   node scripts/shots/check.mjs [docs app folder]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Removes what is not rendered (code fences, comments), keeping line numbers. */
function rendered(mdx) {
  const blank = (s) => s.replace(/[^\n]/g, "");
  return mdx
    .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[ \t]*$/gm, blank)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/`[^`\n]*`/g, blank);
}

/** Every <Screenshot> in a page: its src (null when it has no literal one) and its line. */
export function screenshots(mdx) {
  const text = rendered(mdx);
  return [...text.matchAll(/<Screenshot\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g)].map(
    (m) => ({
      src:
        m[0]
          .match(/\ssrc=\{?\s*(?:"([^"]+)"|'([^']+)')/)
          ?.slice(1)
          .find(Boolean) ?? null,
      line: text.slice(0, m.index).split("\n").length,
    }),
  );
}

/** One line per problem; empty when every shot is there. */
export function checkShots(root) {
  const content = join(root, "content/docs");
  const manifest = JSON.parse(
    readFileSync(join(root, "src/lib/docShots.json"), "utf8"),
  );
  const hasFile = (src) => existsSync(join(root, "public", src));
  const problems = [];
  const pages = readdirSync(content, { recursive: true })
    .filter((name) => /\.mdx?$/.test(name))
    .sort();
  for (const page of pages) {
    const file = join(content, page);
    for (const { src, line } of screenshots(readFileSync(file, "utf8"))) {
      const at = `${relative(root, file)}:${line}`;
      if (!src) {
        problems.push(`${at}: <Screenshot> has no literal src`);
        continue;
      }
      if (!hasFile(src)) problems.push(`${at}: no file public${src}`);
      if (!Object.hasOwn(manifest, src))
        problems.push(`${at}: ${src} is not in src/lib/docShots.json`);
    }
  }
  for (const src of Object.keys(manifest))
    if (!hasFile(src))
      problems.push(`src/lib/docShots.json: no file public${src}`);
  return problems;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = resolve(
    process.argv[2] ?? fileURLToPath(new URL("../..", import.meta.url)),
  );
  const problems = checkShots(root);
  if (problems.length) {
    console.error(problems.join("\n"));
    console.error(
      `\n${problems.length} screenshot problem(s). Take the shot and run scripts/shots/manifest.mjs, or remove the tag. See scripts/shots/README.md.`,
    );
    process.exit(1);
  }
  console.log("Every docs screenshot has a file and a manifest entry.");
}
