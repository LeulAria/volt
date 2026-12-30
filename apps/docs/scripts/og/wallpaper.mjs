/**
 * The share images' background: an original wallpaper in the palette of the one behind the Artifacts
 * card (violet, indigo, royal blue, teal, sage). Overlapping sheets of colour, each falling off
 * from a crisp or a soft edge.
 * generate.mjs darkens the left, where the text sits.
 */

const W = 1200;
const H = 630;

/**
 * The sheets, right to left. Each covers everything left of an edge that runs from `bottom` (x at the
 * lower side) to `top` (x at the upper side); `edge` is its colour at that edge, `deep` is
 * the colour `reach` further in, and `blur` softens the edge: crisp and soft ones take turns.
 */
const SHEETS = [
  {
    bottom: 1080,
    top: 1420,
    edge: "#97c096",
    deep: "#579ca3",
    reach: 260,
    blur: 16,
  },
  {
    bottom: 905,
    top: 1235,
    edge: "#66aaa6",
    deep: "#306cb5",
    reach: 270,
    blur: 0.7,
  },
  {
    bottom: 800,
    top: 1070,
    edge: "#3f86c0",
    deep: "#2b56b8",
    reach: 170,
    blur: 20,
  },
  {
    bottom: 560,
    top: 985,
    edge: "#3a74c6",
    deep: "#2d21a7",
    reach: 300,
    blur: 0.7,
  },
  {
    bottom: 400,
    top: 730,
    edge: "#3b2fbd",
    deep: "#290475",
    reach: 340,
    blur: 26,
  },
  {
    bottom: 60,
    top: 560,
    edge: "#3f1fae",
    deep: "#260472",
    reach: 420,
    blur: 0.7,
  },
];

/** An edge as a long S-curve, continued past both sides so the blur never shows an end. */
function edgePath({ bottom, top }) {
  const span = top - bottom;
  return `M${bottom - 60},${H + 80} C${bottom + span * 0.12},${H * 0.7} ${bottom + span * 0.42},${H * 0.42} ${top + 70},-80`;
}

function sheet(spec, index) {
  const middle = (spec.bottom + spec.top) / 2;
  // Across the sheet, at right angles to its edge.
  const dx = -0.88 * spec.reach;
  const dy = -0.47 * spec.reach;
  const area = `${edgePath(spec)} L-400,-80 L-400,${H + 80} Z`;
  return {
    defs: `<linearGradient id="s${index}" gradientUnits="userSpaceOnUse" x1="${middle}" y1="${H / 2}" x2="${middle + dx}" y2="${H / 2 + dy}">
  <stop offset="0" stop-color="${spec.edge}"/><stop offset="1" stop-color="${spec.deep}"/></linearGradient>
<filter id="e${index}" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${spec.blur}"/></filter>`,
    // A soft shadow on the sheet behind, then the sheet.
    body: `<path d="${area}" fill="#0b0440" opacity="0.3" filter="url(#shadow)"/>
<path d="${area}" fill="url(#s${index})" filter="url(#e${index})"/>`,
  };
}

export function wallpaperSvg() {
  const sheets = SHEETS.map(sheet);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="26"/></filter>
<filter id="glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="90"/></filter>
<linearGradient id="base" x1="0.7" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#6fae9f"/><stop offset="1" stop-color="#b4d09a"/></linearGradient>
${sheets.map((s) => s.defs).join("\n")}
</defs>
<rect width="${W}" height="${H}" fill="url(#base)"/>
${sheets.map((s) => s.body).join("\n")}
<ellipse cx="120" cy="-60" rx="330" ry="120" fill="#306cb5" opacity="0.5" filter="url(#glow)"/>
</svg>`;
}
