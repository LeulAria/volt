#!/usr/bin/env node
// Makes the demo project docs screenshots are taken in: a small web shop with a server, a cart with a
// bug, tests, a launch config and a short git history by made-up authors. Nothing private.
//   node demoProject.mjs /tmp/vd/shopfront
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("usage: demoProject.mjs <dir>");
const files = {
  "package.json":
    JSON.stringify(
      {
        name: "shopfront",
        version: "1.4.0",
        type: "module",
        scripts: { dev: "node server/index.js", test: "node --test test/*.test.js" },
      },
      null,
      2,
    ) + "\n",
  "README.md":
    "# Shopfront\n\nA small storefront: product list, cart and checkout.\n\n```sh\nnpm run dev   # http://localhost:3000\nnpm test\n```\n",
  "server/index.js": `import { createServer } from "node:http";\nimport { readFile } from "node:fs/promises";\nimport { products } from "./products.js";\n\nconst server = createServer(async (req, res) => {\n  if (req.url === "/api/products") {\n    res.setHeader("content-type", "application/json");\n    return res.end(JSON.stringify(products));\n  }\n  const page = await readFile(new URL("../public/index.html", import.meta.url));\n  res.setHeader("content-type", "text/html");\n  res.end(page);\n});\n\nconst port = Number(process.env.PORT) || 3000;\nserver.listen(port, () => console.log("Shopfront on http://localhost:" + port));\n`,
  "server/products.js": `export const products = [\n  { id: "mug", name: "Volt Mug", price: 14 },\n  { id: "tee", name: "Bolt Tee", price: 28 },\n  { id: "cap", name: "Night Cap", price: 22 },\n  { id: "pin", name: "Enamel Pin", price: 6 },\n];\n`,
  "src/cart.js": `export function subtotal(items) {\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0);\n}\n\nexport function applyCode(total, code) {\n  if (code === "SAVE20") {\n    // BUG: takes 20 off instead of 20%\n    return total - 20;\n  }\n  return total;\n}\n\nexport function shipping(total) {\n  return total >= 50 ? 0 : 4.5;\n}\n`,
  "src/format.js": `export const money = (n) => \`$\${n.toFixed(2)}\`;\n`,
  "test/cart.test.js": `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { subtotal, applyCode, shipping } from "../src/cart.js";\n\ntest("subtotal adds every line", () => {\n  assert.equal(subtotal([{ price: 14, qty: 2 }, { price: 6, qty: 1 }]), 34);\n});\n\ntest("SAVE20 takes 20 percent off", () => {\n  assert.equal(applyCode(50, "SAVE20"), 40);\n});\n\ntest("free shipping from 50", () => {\n  assert.equal(shipping(50), 0);\n});\n`,
  "public/index.html": `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Shopfront</title>\n<style>body{font:16px system-ui;margin:40px;background:#fafaf7;color:#111}ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(4,1fr);gap:16px}li{background:#fff;border:1px solid #e5e5e0;border-radius:12px;padding:20px}button{margin-top:12px;border:0;border-radius:8px;background:#111;color:#fff;padding:8px 14px}</style></head>\n<body><h1>Shopfront</h1><ul id="list"></ul>\n<script>fetch("/api/products").then(r=>r.json()).then(ps=>{list.innerHTML=ps.map(p=>\`<li><b>\${p.name}</b><div>$\${p.price}</div><button>Add to cart</button></li>\`).join("")})</script>\n</body></html>\n`,
  ".vscode/launch.json":
    JSON.stringify(
      {
        version: "0.2.0",
        configurations: [
          {
            type: "node",
            request: "launch",
            name: "Debug server",
            program: "${workspaceFolder}/server/index.js",
          },
        ],
      },
      null,
      2,
    ) + "\n",
  ".gitignore": "node_modules\n",
};
const authors = [
  ["Maya Chen", "maya@example.com"],
  ["Theo Park", "theo@example.com"],
  ["Ana Ruiz", "ana@example.com"],
];
const steps = [
  ["chore: start the shop", ["package.json", "README.md", ".gitignore"]],
  [
    "feat(server): serve the product list",
    ["server/index.js", "server/products.js"],
  ],
  ["feat(cart): subtotal and shipping", ["src/cart.js", "src/format.js"]],
  ["feat(web): product grid", ["public/index.html"]],
  ["test(cart): cover totals and codes", ["test/cart.test.js"]],
  ["chore: debug config", [".vscode/launch.json"]],
];
mkdirSync(dir, { recursive: true });
const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
git("init", "-q", "-b", "main");
steps.forEach(([message, names], i) => {
  for (const name of names) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), files[name]);
  }
  const [author, email] = authors[i % authors.length];
  const date = `2026-12-${String(10 + i * 2).padStart(2, "0")}T10:${10 + i}:00`;
  git("add", "-A");
  execFileSync(
    "git",
    [
      "-c",
      `user.name=${author}`,
      "-c",
      `user.email=${email}`,
      "commit",
      "-q",
      "-m",
      message,
    ],
    {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    },
  );
});
console.log(`demo project at ${dir}`);
