#!/usr/bin/env node
// Captures the docs screenshots listed in scripts/shots/plans/<section>.json on a running docs instance
// (scripts/shots/launch.mjs) and writes public/docs/shots/<id>.webp. Usage, from the repo root:
//
//   node apps/docs/scripts/shots/plans/run.mjs [section ...] [--only <id>[,<id>]] [--port 9555]
//
// Each shot runs on its own CDP connection: a short reset (Escape, the Chats page), its scene, a pass that
// hides error cards (they never belong in the docs), then the capture. A shot that fails is reported and
// skipped; the rest still run. Look at every image before committing (see Privacy in the docs skill).
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const docs = resolve(here, "../../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const port = opt("port", "9555");
const only = (opt("only", "") || "").split(",").filter(Boolean);
const flags = new Set(["--only", "--port"]);
const sections = args.filter(
  (a, i) => !a.startsWith("--") && !flags.has(args[i - 1]),
);
const raw = "/private/tmp/vd/raw";
mkdirSync(raw, { recursive: true });

/** Every shot starts from the chat view with nothing open over it. */
const RESET = [
  { key: "Escape", after: 250 },
  { key: "Escape", after: 250 },
  { clickAt: [24, 53], after: 1200 },
];
/** Error cards (a rate limit, a failed request) are hidden and counted. */
const SCRUB = {
  eval: `(() => {
    const bad = /^(Something went wrong|Request ID: [0-9a-f-]{8,})/;
    let hidden = 0;
    for (const el of document.querySelectorAll('.monaco-workbench *')) {
      if (el.children.length > 3 || !bad.test((el.innerText || '').trim())) continue;
      let card = el;
      for (let i = 0; i < 6 && card.parentElement; i++) {
        const p = card.parentElement, cs = getComputedStyle(p);
        card = p;
        if (parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderRadius) > 0) break;
      }
      if (card.style.display !== 'none') { card.style.display = 'none'; hidden++; }
    }
    for (const el of document.querySelectorAll('.statusbar-item')) if (/Unsigned|helpers/i.test(el.innerText)) el.style.display = 'none';
    // the side toolbar's SYSTEM section is this machine's CPU, memory and disk, not the docs' business
    for (const el of document.querySelectorAll('.monaco-workbench *')) {
      if (el.children.length || el.textContent.trim().toUpperCase() !== 'SYSTEM') continue;
      let box = el;
      for (let i = 0; i < 6 && box.parentElement; i++) {
        box = box.parentElement;
        const t = box.innerText || '';
        if (/CONTEXT|PULL REQUESTS|ON SHOPFRONT/i.test(t)) break;
        if (/Disk|Memory/.test(t)) { box.style.visibility = 'hidden'; break; }
      }
    }
    // a home folder path or an email never goes public
    for (const el of document.querySelectorAll('.monaco-workbench *')) {
      if (el.children.length) continue;
      const t = el.textContent;
      const n = t.replace(new RegExp('/Users/[^/\\\\s]+', 'g'), '~').replace(new RegExp('[\\\\w.+-]+@[\\\\w-]+\\\\.[\\\\w.]+', 'g'), 'you@example.com');
      if (n !== t) el.textContent = n;
    }
    // hover tooltips outlive the pointer that opened them
    for (const el of document.querySelectorAll('.workbench-hover-container, .monaco-hover, .workbench-hover')) el.style.display = 'none';
    return 'SCRUB ' + hidden;
  })()`,
};

const plans = readdirSync(here)
  .filter((f) => f.endsWith(".json"))
  .filter(
    (f) => !sections.length || sections.includes(f.replace(/\.json$/, "")),
  )
  .map((f) => JSON.parse(readFileSync(join(here, f), "utf8")));

const done = [];
const failed = [];
for (const plan of plans) {
  for (const shot of plan.shots ?? []) {
    if (only.length && !only.includes(shot.id)) continue;
    const png = join(raw, `${shot.id.replace(/\//g, "__")}.png`);
    const scene = [
      { size: [1440, 900] },
      ...(shot.noReset ? [] : RESET),
      ...(shot.scene ?? []),
      { wait: 400 },
      SCRUB,
      { shot: png, ...(shot.clip ? { clip: shot.clip } : {}) },
      // `post`: steps after the shot that undo what the scene left running (a voice call, a menu)
      ...(shot.post ?? []),
    ];
    const file = join(raw, `${shot.id.replace(/\//g, "__")}.scene.json`);
    writeFileSync(file, JSON.stringify(scene, null, 2));
    process.stdout.write(`· ${shot.id} `);
    try {
      const log = execFileSync(
        "node",
        [join(docs, "scripts/shots/capture.mjs"), file, "--port", port],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 240000,
        },
      );
      const hid = Number(/SCRUB (\d+)/.exec(log)?.[1] ?? 0);
      const out = join(docs, "public/docs/shots", `${shot.id}.webp`);
      mkdirSync(dirname(out), { recursive: true });
      execFileSync("cwebp", ["-quiet", "-q", "88", png, "-o", out]);
      done.push(shot.id);
      console.log(hid ? `ok (hid ${hid} error card(s): look at it)` : "ok");
    } catch (error) {
      if (/no Volt window on that port/.test(error.stderr ?? "")) {
        console.log(
          "FAILED: the Volt window is gone. Relaunch launch.mjs and rerun from here.",
        );
        failed.push({ id: shot.id, page: shot.page, why: "window gone" });
        writeFileSync(
          join(raw, "report.json"),
          JSON.stringify({ done, failed }, null, 2),
        );
        process.exit(2);
      }
      const why =
        (error.stderr ?? "").split("\n").find((l) => /Error/.test(l)) ??
        String(error.message).split("\n")[0];
      failed.push({ id: shot.id, page: shot.page, why: why.trim() });
      console.log(`FAILED: ${why.trim()}`);
    }
  }
}
writeFileSync(
  join(raw, "report.json"),
  JSON.stringify({ done, failed }, null, 2),
);
console.log(
  `\n${done.length} captured, ${failed.length} failed${failed.length ? ` → ${join(raw, "report.json")}` : ""}`,
);
if (failed.length) process.exitCode = 1;
