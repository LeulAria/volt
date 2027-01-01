import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import mdx from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defineConfig, type Plugin } from "vite";
import { DOCS_REDIRECTS } from "./src/lib/docsSections";

const SILENT_WARNINGS = new Set([
  "MODULE_LEVEL_DIRECTIVE",
  // Nitro's defaults
  "EVAL",
  "CIRCULAR_DEPENDENCY",
  "THIS_IS_UNDEFINED",
  "EMPTY_BUNDLE",
]);

/**
 * `virtual:changelog`: the repository's CHANGELOG.md as a string, for /changelog. A plain
 * `?raw` import would go through the MDX plugin, which claims every .md file.
 */
function changelogSource(): Plugin {
  const id = "virtual:changelog";
  const file = fileURLToPath(new URL("../../CHANGELOG.md", import.meta.url));
  return {
    name: "volt-changelog",
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load(resolved) {
      if (resolved !== `\0${id}`) return undefined;
      this.addWatchFile(file);
      return `export default ${JSON.stringify(readFileSync(file, "utf8"))};`;
    },
  };
}

/**
 * `Accept: text/markdown` on a page serves its Markdown file (an agent asking for `/` gets
 * `/index.md`). Unknown pages fall through to the server, whose middleware (src/start.ts) answers a
 * Markdown 404. Every page varies by Accept, so caches keep the HTML and Markdown apart.
 */
const WANTS_MARKDOWN = [
  { type: "header" as const, key: "accept", value: ".*text/markdown.*" },
];
const MARKDOWN_ROUTES = [
  { src: "^/$", has: WANTS_MARKDOWN, dest: "/index.md" },
  {
    src: "^/(download|changelog|about|contact|privacy|donors|login)/?$",
    has: WANTS_MARKDOWN,
    dest: "/$1.md",
  },
  { src: "^/docs/?$", has: WANTS_MARKDOWN, dest: "/llms.mdx/docs/content.md" },
  {
    src: "^/docs/(.+?)/?$",
    has: WANTS_MARKDOWN,
    dest: "/llms.mdx/docs/$1/content.md",
  },
  {
    src: "^/(?!api/|assets/|_)[^.]*$",
    headers: { Vary: "Accept" },
    continue: true,
  },
];

/**
 * Volt over P2P's static parts (built from apps/volt-web): the connect page is
 * public/connect/index.html at /connect and /connect/, and the workbench service worker may
 * control /machine/ and is always asked again. These run before Vercel's filesystem phase; the
 * dev server does the same in `p2pStatic()`. Any other /machine/… path falls through to the
 * server route src/routes/machine/$.ts.
 */
const P2P_ROUTES: Array<{
  src: string;
  dest?: string;
  headers: Record<string, string>;
  continue?: boolean;
}> = [
  {
    src: "^/connect/?$",
    dest: "/connect/index.html",
    headers: { "Cache-Control": "no-cache" },
  },
  {
    src: "^/machine/(sw|ws-shim)\\.js$",
    headers: {
      "Service-Worker-Allowed": "/machine/",
      "Cache-Control": "no-cache",
    },
    continue: true,
  },
  {
    // /connect's own service worker: asked again on every check, so a deploy shows "Reload" soon.
    src: "^/connect-sw\\.js$",
    headers: { "Cache-Control": "no-cache" },
    continue: true,
  },
];

function p2pStatic(): Plugin {
  return {
    name: "volt-p2p-static",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const [path, query] = (req.url ?? "").split("?");
        if (path === "/connect" || path === "/connect/") {
          req.url = `/connect/index.html${query ? `?${query}` : ""}`;
          res.setHeader("Cache-Control", "no-cache");
        } else if (
          path === "/machine/sw.js" ||
          path === "/machine/ws-shim.js"
        ) {
          res.setHeader("Service-Worker-Allowed", "/machine/");
          res.setHeader("Cache-Control", "no-cache");
        } else if (path === "/connect-sw.js") {
          res.setHeader("Cache-Control", "no-cache");
        }
        next();
      });
    },
  };
}

/** Pages that moved into sections: the old address answers with a permanent redirect. */
const DOCS_REDIRECT_ROUTES = Object.entries(DOCS_REDIRECTS).map(
  ([from, to]) => ({
    src: `^/docs/${from}/?$`,
    status: 308,
    headers: { Location: `/docs/${to}` },
  }),
);

export default defineConfig({
  server: {
    port: 3000,
    // /open runs the desktop's own link parser (src/lib/voltOpen.ts).
    fs: { allow: [".", "../../src/vs/platform/voltLinks/common"] },
  },
  plugins: [
    changelogSource(),
    p2pStatic(),
    mdx(await import("./source.config")),
    tailwindcss(),
    tanstackStart({
      spa: {
        enabled: true,
        prerender: {
          enabled: true,
          crawlLinks: true,
        },
      },

      pages: [
        {
          path: "/docs",
        },
        {
          path: "/download",
        },
        {
          path: "/changelog",
        },
        {
          path: "/api/search",
        },
        {
          path: "llms-full.txt",
        },
        {
          path: "llms.txt",
        },
        { path: "/about" },
        { path: "/contact" },
        { path: "/privacy" },
        { path: "/donors" },
        { path: "/login" },
        { path: "/open" },
        // Markdown versions of the site's pages, for agents (src/lib/agentMarkdown.ts). Not /index.md:
        // the home page has no prerendered index.html, so a static index.md would be what Vercel serves
        // at `/` to browsers too. The server function answers /index.md instead.
        { path: "/download.md" },
        { path: "/changelog.md" },
        { path: "/about.md" },
        { path: "/contact.md" },
        { path: "/privacy.md" },
        { path: "/donors.md" },
        { path: "/login.md" },
        { path: "/sitemap.xml" },
        { path: "/openapi.json" },
      ],
    }),
    react(),
    // please see https://tanstack.com/start/latest/docs/framework/react/guide/hosting#nitro for guides on hosting
    // Bundle tslib. Node resolves its "import" condition to modules/index.js, which Nitro's
    // tracer does not copy, so prerender crashes with ERR_MODULE_NOT_FOUND.
    nitro({
      noExternals: ["tslib"],
      // Vercel serves prerendered pages before any function runs, so content negotiation happens in its
      // router: these routes come before Nitro's own (defu puts them first) and its filesystem phase.
      vercel: {
        config: {
          version: 3,
          routes: [...P2P_ROUTES, ...DOCS_REDIRECT_ROUTES, ...MARKDOWN_ROUTES],
        },
      },
      rolldownConfig: {
        // The server bundle pulls in framer-motion, Radix, and next-themes, which all start with
        // `"use client"`. That directive means nothing on the server, so rolldown's notice about
        // dropping it is noise. This replaces Nitro's handler, so its own ignore list is kept.
        onwarn(warning, warn) {
          if (SILENT_WARNINGS.has(warning.code ?? "")) return;
          warn(warning);
        },
      },
    }),
  ],
  resolve: {
    tsconfigPaths: true,
    alias: {
      tslib: "tslib/tslib.es6.js",
    },
  },
});
