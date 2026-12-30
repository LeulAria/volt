import { LINE_ICONS, type LineIconId } from "@/components/landing/lineIcons";
import { BOLT_PATH } from "@/lib/boltGeometry";
import { gsap } from "@/lib/gsap";

/*
 * The hero's opening: the tools Volt replaces and the models it runs fly in, settle along the bolt's
 * outline, and are taken in one by one as the outline draws through them. The icons live inside the
 * construction drawing's SVG (heroGeometry.tsx), so they scale with it. They are transparent in the
 * markup: reduced motion and the finished hero never show them.
 */

/** In the order the outline reaches them: from the upper tip, down the left side and back up. */
const ORDER: readonly LineIconId[] = [
  "figma",
  "claude",
  "vscode",
  "excalidraw",
  "openai",
  "postman",
  "n8n",
  "gemini",
  "cron",
  "premiere",
  "ollama",
  "notion",
  "chrome",
  "zapier",
  "terminal",
  "github",
  "llama",
  "docker",
];

const ACCENTS: Partial<Record<LineIconId, string>> = {
  figma: "#ff8a5a",
  claude: "#ffa074",
  n8n: "#ffa074",
  chrome: "#ff8a5a",
};

const FLIGHT = 1.4;
const STAGGER = 0.03;
const ABSORB = 0.5;
/** When the construction drawing starts, in seconds: as the first icons settle. */
export const DRAWING_START = 1.3;

/** The silhouette without the hole, which is the path's second contour. */
const SILHOUETTE = BOLT_PATH.slice(0, BOLT_PATH.indexOf("Z") + 1);

function pathOf(d: string) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  return path;
}

/** Progress at which a power2.inOut tween reaches `v`. */
const whenAt = (v: number) =>
  v < 0.5 ? Math.cbrt(2 * v) / 2 : 1 - Math.cbrt(2 * (1 - v)) / 2;

type Point = { x: number; y: number };

/** Where icon `i` starts (`reach` 1) or bends (less): a wide ellipse that stays above the headline. */
function around(i: number, turn: number, reach: number, centre: Point): Point {
  const a = (-90 - ((i + 1) / ORDER.length) * 360 + turn) * (Math.PI / 180);
  return {
    x: centre.x + Math.cos(a) * 1250 * reach,
    y: centre.y + Math.sin(a) * 500 * reach,
  };
}

/**
 * Plays the opening. `map` takes bolt coordinates into the drawing's, and `outline` is when the
 * outline (a power2.inOut DrawSVG tween over the whole path) starts drawing and for how long.
 */
export function playHeroIcons(
  svg: SVGSVGElement,
  map: (x: number, y: number) => Point,
  centre: Point,
  outline: { start: number; duration: number },
  /** Called once the last icon has been taken in. */
  onDone?: () => void,
) {
  const layer = svg.querySelector<SVGGElement>("[data-hero-icons]");
  if (!layer) return;
  const nodes = Array.from(layer.children) as SVGGElement[];
  const silhouette = pathOf(SILHOUETTE);
  const length = silhouette.getTotalLength();
  const total = pathOf(BOLT_PATH).getTotalLength();
  // The drawing is about 260px wide on phones, so its icons take more of it there.
  const size = window.matchMedia("(max-width: 767px)").matches ? 78 : 60;

  const tl = gsap.timeline({
    onComplete: () => {
      layer.setAttribute("display", "none");
      onDone?.();
    },
  });

  nodes.forEach((node, i) => {
    // One icon lands on each tip, where the two sides are too close for a pair; the last one closes it.
    const at = ((i + 1) / nodes.length) * length;
    const point = silhouette.getPointAtLength(at);
    const end = map(point.x, point.y);
    const wobble = (i * 7) % 5; // a fixed, uneven spread
    const start = around(i, 42 + wobble * 4, 1 - wobble * 0.05, centre);
    const bend = around(i, 12, 0.72, centre);
    const tilt = (i % 2 ? 1 : -1) * (18 + wobble * 7);
    const s = { fly: 0, absorb: 0 };

    const place = () => {
      const p = s.fly;
      const q = 1 - p;
      const x = q * q * start.x + 2 * q * p * bend.x + p * p * end.x;
      const y = q * q * start.y + 2 * q * p * bend.y + p * p * end.y;
      // Biggest mid-flight, then down to its resting size, then into the line.
      const scale =
        (size / 24) * (0.6 + 0.4 * p + 1.5 * p * q) * (1 - 0.75 * s.absorb);
      node.setAttribute(
        "transform",
        `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${(tilt * q).toFixed(2)}) scale(${scale.toFixed(4)}) translate(-12 -12)`,
      );
      node.setAttribute(
        "opacity",
        (Math.min(1, p * 1.5) * (1 - s.absorb)).toFixed(3),
      );
    };
    place();

    tl.to(
      s,
      { fly: 1, duration: FLIGHT, ease: "power3.out", onUpdate: place },
      0.15 + i * STAGGER,
    ).to(
      s,
      {
        absorb: 1,
        duration: ABSORB,
        ease: "power2.inOut",
        onUpdate: place,
      },
      // centred on the moment the line passes through
      outline.start + whenAt(at / total) * outline.duration - ABSORB / 2,
    );
  });

  // Motion turned off midway: back to the markup's transparent icons.
  return () => {
    tl.kill();
    layer.removeAttribute("display");
    for (const node of nodes) node.setAttribute("opacity", "0");
  };
}

/**
 * After the opening: hovering the drawing brings the icons back to where they settled on the
 * outline, popping in along it in the same order, and they fade again when the pointer leaves.
 * Returns the cleanup.
 */
export function hoverHeroIcons(
  svg: SVGSVGElement,
  map: (x: number, y: number) => Point,
) {
  const layer = svg.querySelector<SVGGElement>("[data-hero-icons]");
  const host = svg.parentElement;
  if (!layer || !host) return () => {};
  const nodes = Array.from(layer.children) as SVGGElement[];
  const silhouette = pathOf(SILHOUETTE);
  const length = silhouette.getTotalLength();
  const size = window.matchMedia("(max-width: 767px)").matches ? 78 : 60;

  const states = nodes.map((node, i) => {
    const point = silhouette.getPointAtLength(
      ((i + 1) / nodes.length) * length,
    );
    const end = map(point.x, point.y);
    const s = { v: 0 };
    const place = () => {
      const scale = (size / 24) * (0.7 + 0.3 * s.v);
      node.setAttribute(
        "transform",
        `translate(${end.x.toFixed(2)} ${end.y.toFixed(2)}) scale(${scale.toFixed(4)}) translate(-12 -12)`,
      );
      node.setAttribute("opacity", s.v.toFixed(3));
    };
    return { s, place };
  });

  const show = () => {
    layer.removeAttribute("display");
    gsap.to(
      states.map((st) => st.s),
      {
        v: 1,
        duration: 0.5,
        ease: "power3.out",
        stagger: 0.025,
        overwrite: true,
        onUpdate: () => {
          for (const st of states) st.place();
        },
      },
    );
  };
  const hide = () => {
    gsap.to(
      states.map((st) => st.s),
      {
        v: 0,
        duration: 0.35,
        ease: "power2.in",
        stagger: 0.012,
        overwrite: true,
        onUpdate: () => {
          for (const st of states) st.place();
        },
        onComplete: () => layer.setAttribute("display", "none"),
      },
    );
  };

  host.addEventListener("pointerenter", show);
  host.addEventListener("pointerleave", hide);
  return () => {
    host.removeEventListener("pointerenter", show);
    host.removeEventListener("pointerleave", hide);
    gsap.killTweensOf(states.map((st) => st.s));
  };
}

export function HeroIcons() {
  return (
    <g
      data-hero-icons
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ORDER.map((id) => (
        <g
          key={id}
          opacity={0}
          stroke={ACCENTS[id] ?? "currentColor"}
          strokeOpacity={ACCENTS[id] ? 0.9 : 0.6}
        >
          {LINE_ICONS[id].d.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
      ))}
    </g>
  );
}
