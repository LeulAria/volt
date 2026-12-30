#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
// Drives the docs test instance (launch.mjs) over CDP and saves screenshots. One run = one scene file:
//   node capture.mjs <scene.json> [--port 9555]
// A scene is a JSON array of steps, run in order on one connection:
//   { "size": [1440, 900] }            viewport in CSS px, captured at 2x (default 1440x900)
//   { "palette": "Open Scratch" }       runs a command from the Command Palette
//   { "click": "New Chat" }             clicks the smallest visible element whose text or aria-label matches
//   { "click": "Send", "in": ".css" }   ...inside a selector; "nth": 1 for the second match; "right": true;
//                                       "optional": true goes on when it is not found
//   { "clickAt": [x, y] }               clicks a point in CSS px
//   { "clickMatch": "^feat\\(" }          clicks the smallest visible element whose text matches the regex
//                                       ("optional": true goes on when nothing matches)
//   { "hover": "Changes" }              moves the pointer onto it
//   { "move": [x, y] }                  moves the pointer, e.g. off a row whose hover card would cover the shot
//   { "type": "hello" }                 inserts text into the focused element
//   { "key": "Enter" } / { "key": "Cmd+K" } / { "key": "Escape" }
//   { "eval": "document.title" }        runs JS in the page and prints the result
//   { "waitFor": "!!document.querySelector('.x')", "timeout": 20000 }
//   { "wait": 800 }
//   { "shot": "public/docs/shots/workspace/scratch.png", "clip": ".selector" | [x, y, w, h], "pad": 0 }
//   { "mark": "send", "find": "Send" | "selector": ".css" | "match": "^Ran \\d+ commands?$" }
//                                       prints `MARK {"id","rect":[x,y,w,h],"size":[w,h]}` for the element
//                                       (text match as in click, or a selector), so the tour script can
//                                       place its hotspots on the shot that follows
// Convert shots to WebP with `cwebp -q 90 in.png -o out.webp`, then run manifest.mjs.
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const CDP = createRequire(`${repo}/package.json`)("chrome-remote-interface");
const args = process.argv.slice(2);
const port = Number(
  args.includes("--port") ? args[args.indexOf("--port") + 1] : 9555,
);
const scene = JSON.parse(readFileSync(args[0], "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await CDP.List({ port });
const target =
  targets.find(
    (t) => t.type === "page" && /workbench/.test(t.url) && t.title,
  ) ?? targets.find((t) => t.type === "page");
if (!target) throw new Error("no Volt window on that port");
const client = await CDP({ port, target });
const { Runtime, Input, Page, Emulation } = client;
await Page.enable();

async function evaluate(expression) {
  const r = await Runtime.evaluate({
    expression: `(() => { return (${expression}); })()`,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails)
    throw new Error(
      r.exceptionDetails.exception?.description ?? r.exceptionDetails.text,
    );
  return r.result.value;
}

// The window is transparent (macOS vibrancy); a capture composites it over white without this.
const OPAQUE = `(() => { for (const el of [document.documentElement, document.body, document.querySelector('.monaco-workbench')]) if (el) el.style.setProperty('background-color', getComputedStyle(document.querySelector('.monaco-workbench') ?? document.body).getPropertyValue('--vscode-editor-background') || '#181818', 'important'); return true })()`;

const FIND = (text, within, nth) => `(() => {
  const want = ${JSON.stringify(text)}.toLowerCase();
  const root = ${within ? `document.querySelector(${JSON.stringify(within)})` : "document"};
  if (!root) return null;
  const hits = [];
  const loose = [];
  for (const el of root.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) continue;
    const label = (el.getAttribute('aria-label') || '').toLowerCase();
    const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim().toLowerCase();
    const all = (el.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) continue;
    if (label === want || own === want || (all === want && el.children.length <= 3)) hits.push(r);
    else if (all.replace(/s+/g, ' ').includes(want) && all.length < want.length + 40) loose.push(r);
  }
  if (!hits.length) hits.push(...loose);
  hits.sort((a, b) => a.width * a.height - b.width * b.height);
  const r = hits[${nth ?? 0}];
  return r ? [r.left + r.width / 2, r.top + r.height / 2] : null;
})()`;

/** The smallest visible element whose text matches a regular expression, as [x, y, w, h]. */
const MATCH = (source) => `(() => {
  const re = new RegExp(${JSON.stringify(source)});
  const hits = [];
  for (const el of document.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.children.length > 4) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) continue;
    if (re.test((el.innerText || '').replace(/\\s+/g, ' ').trim())) hits.push(r);
  }
  hits.sort((a, b) => a.width * a.height - b.width * b.height);
  const r = hits[0];
  return r ? [r.left, r.top, r.width, r.height] : null;
})()`;

const MODS = { Alt: 1, Ctrl: 2, Cmd: 4, Meta: 4, Shift: 8 };
async function key(combo) {
  const parts = combo.split("+");
  const name = parts.pop();
  const modifiers = parts.reduce((m, p) => m | (MODS[p] ?? 0), 0);
  const named = {
    Enter: [13, "\r"],
    Escape: [27, ""],
    Tab: [9, "\t"],
    Backspace: [8, ""],
    ArrowDown: [40, ""],
    ArrowUp: [38, ""],
    ArrowLeft: [37, ""],
    ArrowRight: [39, ""],
    Space: [32, " "],
    F1: [112, ""],
  };
  const [code, text] = named[name] ?? [
    name.toUpperCase().charCodeAt(0),
    modifiers & ~8 ? "" : name,
  ];
  const base = {
    modifiers,
    windowsVirtualKeyCode: code,
    key: name.length === 1 ? name : name,
    code: name.length === 1 ? `Key${name.toUpperCase()}` : name,
  };
  await Input.dispatchKeyEvent({
    type: text ? "keyDown" : "rawKeyDown",
    text,
    ...base,
  });
  await Input.dispatchKeyEvent({ type: "keyUp", ...base });
}

async function click([x, y], right = false) {
  await Input.dispatchMouseEvent({ type: "mouseMoved", x, y });
  await sleep(60);
  const button = right ? "right" : "left";
  await Input.dispatchMouseEvent({
    type: "mousePressed",
    x,
    y,
    button,
    clickCount: 1,
  });
  await Input.dispatchMouseEvent({
    type: "mouseReleased",
    x,
    y,
    button,
    clickCount: 1,
  });
}

let size = [1440, 900];
async function setSize() {
  await Emulation.setDeviceMetricsOverride({
    width: size[0],
    height: size[1],
    deviceScaleFactor: 2,
    mobile: false,
  });
  await evaluate(OPAQUE);
}
await setSize();

for (const step of scene) {
  if (step.size) {
    size = step.size;
    await setSize();
    await sleep(400);
  } else if (step.palette) {
    await key("Cmd+Shift+P");
    await sleep(350);
    await Input.insertText({ text: step.palette });
    await sleep(700);
    await key("Enter");
    await sleep(step.after ?? 900);
  } else if (step.click || step.hover) {
    const text = step.click ?? step.hover;
    let at = null;
    for (let i = 0; i < 25 && !at; i++) {
      at = await evaluate(FIND(text, step.in, step.nth));
      if (!at) await sleep(200);
    }
    if (!at) {
      if (step.optional) {
        console.log(`skipped, not found: ${text}`);
        continue;
      }
      throw new Error(`not found: ${text}`);
    }
    if (step.hover)
      await Input.dispatchMouseEvent({
        type: "mouseMoved",
        x: at[0],
        y: at[1],
      });
    else await click(at, step.right);
    await sleep(step.after ?? 600);
  } else if (step.clickMatch) {
    let rect = null;
    for (let i = 0; i < 25 && !rect; i++) {
      rect = await evaluate(MATCH(step.clickMatch));
      if (!rect) await sleep(200);
    }
    if (!rect) {
      if (!step.optional) throw new Error(`no match: ${step.clickMatch}`);
      console.log(`skipped, no match: ${step.clickMatch}`);
      continue;
    }
    await click([rect[0] + rect[2] / 2, rect[1] + rect[3] / 2], step.right);
    await sleep(step.after ?? 600);
  } else if (step.clickAt) {
    await click(step.clickAt, step.right);
    await sleep(step.after ?? 600);
  } else if (step.type) {
    await Input.insertText({ text: step.type });
    await sleep(300);
  } else if (step.key) {
    await key(step.key);
    await sleep(step.after ?? 400);
  } else if (step.eval) console.log(JSON.stringify(await evaluate(step.eval)));
  else if (step.waitFor) {
    const end = Date.now() + (step.timeout ?? 15000);
    while (!(await evaluate(step.waitFor))) {
      if (Date.now() > end) throw new Error(`timed out: ${step.waitFor}`);
      await sleep(300);
    }
  } else if (step.mark) {
    let rect = null;
    for (let i = 0; i < 25 && !rect; i++) {
      rect = await evaluate(
        step.match
          ? MATCH(step.match)
          : step.selector
            ? `(() => { const el = [...document.querySelectorAll(${JSON.stringify(step.selector)})].filter(e => e.getBoundingClientRect().width)[${step.nth ?? 0}]; const r = el?.getBoundingClientRect(); return r ? [r.left, r.top, r.width, r.height] : null })()`
            : `(() => { const at = ${FIND(step.find, step.in, step.nth)}; if (!at) return null; let el = document.elementFromPoint(at[0], at[1]); const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] })()`,
      );
      if (!rect) await sleep(200);
    }
    if (!rect && !step.optional)
      throw new Error(
        `mark not found: ${step.find ?? step.selector ?? step.match}`,
      );
    if (rect)
      console.log(
        `MARK ${JSON.stringify({ id: step.mark, rect: rect.map((n) => Math.round(n)), size })}`,
      );
  } else if (step.wait) await sleep(step.wait);
  else if (step.shot) {
    await evaluate(OPAQUE);
    let clip;
    if (typeof step.clip === "string") {
      const r = await evaluate(
        `(() => { const r = document.querySelector(${JSON.stringify(step.clip)})?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height] })()`,
      );
      if (!r) throw new Error(`no element for clip ${step.clip}`);
      const p = step.pad ?? 0;
      clip = {
        x: Math.max(0, r[0] - p),
        y: Math.max(0, r[1] - p),
        width: r[2] + 2 * p,
        height: r[3] + 2 * p,
        scale: 1,
      };
    } else if (Array.isArray(step.clip))
      clip = {
        x: step.clip[0],
        y: step.clip[1],
        width: step.clip[2],
        height: step.clip[3],
        scale: 1,
      };
    const { data } = await Page.captureScreenshot({
      format: "png",
      ...(clip ? { clip } : {}),
      captureBeyondViewport: false,
    });
    const out = resolve(step.shot);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(data, "base64"));
    console.log(`saved ${out}`);
  }
}
await client.close();
