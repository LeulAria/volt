/**
 * Writes every page's share image to public/og (1200×630 PNG), before each build: `npm run og`.
 *
 * Site pages come from src/lib/ogPages.json, docs pages from content/docs. A page's image sits at its
 * own path (/docs/agents/chats → /og/docs/agents/chats.png); `ogImagePath` in src/lib/seo.ts builds the
 * same address. The background is drawn once, then each page's text is laid over its pixels.
 */

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { encodePng } from "./png.mjs";
import { wallpaperSvg } from "./wallpaper.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CONTENT = join(ROOT, "content/docs");
const OUT = join(ROOT, "public/og");
const W = 1200;
const H = 630;
/** The background is drawn this much larger, then averaged down. */
const SCALE = 2;
/** How far (in 1/255 steps) a background pixel may be from its exact colour; 0.5 is plain rounding. */
const KEEP = 0.8;
const PAD = 88;
const MAX_TITLE_WIDTH = 860;
const TRACKING = -0.035;
const TITLE_SIZES = [84, 80, 76, 72, 68, 64];

const font = (name) =>
  readFileSync(
    join(ROOT, `node_modules/geist/dist/fonts/geist-sans/Geist-${name}.ttf`),
  );
const FONTS = [
  { name: "Geist", weight: 500, style: "normal", data: font("Medium") },
  { name: "Geist", weight: 600, style: "normal", data: font("SemiBold") },
];

/** The bolt's outline, from public/volt-bolt.svg. */
const BOLT = readFileSync(join(ROOT, "public/volt-bolt.svg"), "utf8").match(
  /<path d="([^"]+)" fill="#FFFFFF"/,
)[1];

const h = (type, style, ...children) => ({
  type,
  props: { style, children: children.length === 1 ? children[0] : children },
});

function bolt(height) {
  return {
    type: "svg",
    props: {
      width: Math.round((height * 360) / 552),
      height,
      viewBox: "332 236 360 552",
      children: { type: "path", props: { d: BOLT, fill: "#fff" } },
    },
  };
}

const widths = new Map();

/** Width of `text` as a title at 1px font size. */
async function unitWidth(text) {
  if (!widths.has(text)) {
    let width = 0;
    await satori(
      h(
        "div",
        { display: "flex" },
        {
          type: "div",
          key: "measure",
          props: {
            style: {
              fontSize: 100,
              fontWeight: 600,
              letterSpacing: `${TRACKING}em`,
              whiteSpace: "nowrap",
            },
            children: text,
          },
        },
      ),
      {
        width: 10000,
        height: 200,
        fonts: FONTS,
        onNodeDetected: (node) => {
          if (node.key === "measure") width = node.width;
        },
      },
    );
    if (!width) throw new Error(`Could not measure "${text}"`);
    widths.set(text, width / 100);
  }
  return widths.get(text);
}

/** The most even way to set `words` in two lines, with the longer line's unit width. */
async function balance(words) {
  let best;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(...(await Promise.all(lines.map(unitWidth))));
    if (!best || width < best.width) best = { lines, width };
  }
  return best;
}

/** One line when it fits at full size, else two balanced ones; smaller, then cut, when it still doesn't. */
async function fitTitle(title) {
  const words = title.split(/\s+/);
  const single = await unitWidth(title);
  if (single * TITLE_SIZES[0] <= MAX_TITLE_WIDTH) {
    return { lines: [title], size: TITLE_SIZES[0] };
  }
  const smallest = TITLE_SIZES.at(-1);
  for (let end = words.length; end > 0; end--) {
    const kept = words.slice(0, end);
    if (end < words.length) {
      kept[end - 1] = `${kept[end - 1].replace(/[,.;:]$/, "")}…`;
    }
    const split = (await balance(kept)) ?? {
      lines: kept,
      width: await unitWidth(kept[0]),
    };
    const size = TITLE_SIZES.find((s) => split.width * s <= MAX_TITLE_WIDTH);
    if (size) return { lines: split.lines, size };
  }
  // A single word wider than the card: scale it down.
  return {
    lines: [title],
    size: Math.min(smallest, Math.floor(MAX_TITLE_WIDTH / single)),
  };
}

function titleBlock({ lines, size }) {
  return h(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      fontSize: size,
      fontWeight: 600,
      lineHeight: 1.06,
      letterSpacing: `${TRACKING}em`,
      // Optical alignment: large capitals carry more side bearing than the small text above.
      marginTop: "auto",
      marginLeft: -Math.round(size * 0.02),
    },
    ...lines.map((line) => h("div", { whiteSpace: "nowrap" }, line)),
  );
}

const address = h(
  "div",
  {
    marginTop: 52,
    fontSize: 26,
    fontWeight: 500,
    color: "rgba(255,255,255,0.6)",
  },
  "getvolt.dev",
);

function card(children) {
  return h(
    "div",
    {
      width: W,
      height: H,
      display: "flex",
      flexDirection: "column",
      boxSizing: "border-box",
      padding: `${PAD - 4}px ${PAD}px`,
      fontFamily: "Geist",
      color: "#fff",
    },
    ...children,
  );
}

async function pageCard({ eyebrow, title }) {
  const fitted = await fitTitle(title);
  if (!eyebrow) return card([bolt(108), titleBlock(fitted), address]);
  return card([
    h(
      "div",
      { display: "flex", alignItems: "center", gap: 14 },
      bolt(42),
      h(
        "div",
        { fontSize: 32, fontWeight: 600, letterSpacing: "-0.03em" },
        "Volt",
      ),
    ),
    h(
      "div",
      {
        display: "flex",
        flexDirection: "column",
        gap: 20,
        marginTop: "auto",
      },
      h(
        "div",
        { fontSize: 26, fontWeight: 500, color: "rgba(255,255,255,0.7)" },
        eyebrow,
      ),
      titleBlock(fitted),
    ),
    address,
  ]);
}

/** How much of the wallpaper shows at a point: dark where the text sits, clear on the right. */
function light(x, y) {
  const across = Math.min(1, Math.max(0, (x / W - 0.12) / 0.8));
  const eased = across * across * (3 - 2 * across);
  const down = (y / H) ** 2 * (1 - eased);
  return (0.5 + 0.5 * eased) * (1 - 0.3 * down);
}

/**
 * The wallpaper with its scrim, as RGB. No grain: at 1200×630 it nearly doubles every file, and the
 * networks compress it away.
 */
function renderBackground() {
  const image = new Resvg(wallpaperSvg(), {
    fitTo: { mode: "width", value: W * SCALE },
    font: { loadSystemFonts: false },
  }).render();
  const source = image.pixels;
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const shown = light(x, y) / (SCALE * SCALE);
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let sy = 0; sy < SCALE; sy++) {
          for (let sx = 0; sx < SCALE; sx++) {
            const at = (y * SCALE + sy) * image.width + x * SCALE + sx;
            sum += source[at * 4 + c];
          }
        }
        const value = sum * shown;
        const at = (y * W + x) * 3 + c;
        // Keep the pixel above while it is close enough: longer runs, a smaller file.
        const above = y > 0 ? rgb[at - W * 3] : -1;
        rgb[at] = Math.abs(value - above) < KEEP ? above : Math.round(value);
      }
    }
  }
  return rgb;
}

/** `overlay` is premultiplied RGBA, the way resvg returns it. */
function composite(background, overlay) {
  const rgb = Buffer.from(background);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) {
    const alpha = overlay[o + 3];
    if (alpha === 0) continue;
    const keep = 1 - alpha / 255;
    for (let c = 0; c < 3; c++) {
      rgb[i + c] = Math.min(
        255,
        Math.round(overlay[o + c] + rgb[i + c] * keep),
      );
    }
  }
  return rgb;
}

/** The title in an MDX file's frontmatter. */
function frontmatterTitle(file) {
  const matter = readFileSync(file, "utf8").match(
    /^---\r?\n([\s\S]*?)\r?\n---/,
  );
  const title = matter?.[1].match(/^title:\s*(.+?)\s*$/m)?.[1];
  if (!title) throw new Error(`No title in ${file}`);
  return title.replace(/^(["'])(.*)\1$/, "$2");
}

/** Every docs page but the home, which ogPages.json names. */
function docsPages() {
  const pages = {};
  for (const entry of readdirSync(CONTENT, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !entry.name.endsWith(".mdx")) continue;
    const file = join(entry.parentPath, entry.name);
    const slug = file
      .slice(CONTENT.length + 1, -".mdx".length)
      .replaceAll("\\", "/")
      .replace(/(^|\/)index$/, "");
    if (!slug) continue;
    const folder = slug.includes("/") ? slug.split("/")[0] : undefined;
    const section =
      folder &&
      JSON.parse(readFileSync(join(CONTENT, folder, "meta.json"), "utf8"))
        .title;
    pages[`/docs/${slug}`] = {
      eyebrow: section ? `Docs · ${section}` : "Docs",
      title: frontmatterTitle(file),
    };
  }
  return pages;
}

const started = performance.now();
const pages = {
  ...JSON.parse(readFileSync(join(ROOT, "src/lib/ogPages.json"), "utf8")),
  ...docsPages(),
};
const background = renderBackground();
rmSync(OUT, { recursive: true, force: true });
let largest = 0;
for (const [path, page] of Object.entries(pages)) {
  // The home page has a hand-made image: a real Volt window in a tilted tablet (scripts/og/home).
  if (path === "/") {
    const home = readFileSync(join(ROOT, "scripts/og/home/home.png"));
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "home.png"), home);
    continue;
  }
  const svg = await satori(await pageCard(page), {
    width: W,
    height: H,
    fonts: FONTS,
  });
  const overlay = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  const png = encodePng(composite(background, overlay.pixels), W, H);
  const file = join(OUT, `${path === "/" ? "home" : path.slice(1)}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, png);
  largest = Math.max(largest, png.length);
}
console.log(
  `og: ${Object.keys(pages).length} images in ${((performance.now() - started) / 1000).toFixed(1)}s, largest ${Math.round(largest / 1024)} KB`,
);
