import { type CSSProperties, useEffect, useRef, useState } from "react";

/**
 * The docs home's picture: a white book of Volt screens. It rests closed, its cover opens, the pages
 * turn one at a time, then it riffles shut and starts again, like a print mock-up film.
 *
 * Two flat pages (left and right) show the spread at rest. A turn is drawn by one more leaf laid over
 * them, cut into vertical strips that each turn a little more than the one before, so the paper bends
 * as it lifts and settles. Each strip shades with its angle, and the lifted page casts a shadow on the
 * page under it. Reduced motion shows one open spread and stays.
 */

type Page =
  | { kind: "cover" }
  | { kind: "inside" }
  | { kind: "contents" }
  | { kind: "bleed"; src: string; position?: string }
  | { kind: "plate"; src: string; caption: string }
  | { kind: "inset"; src: string; label: string; title: string; text: string }
  | { kind: "note"; number: string; title: string; text: string };

const BOOK = "/showcase/book/";

/** Every page in order: the cover, then each spread's left and right page. */
const PAGES: readonly Page[] = [
  { kind: "cover" },
  { kind: "inside" },
  { kind: "contents" },
  { kind: "bleed", src: `${BOOK}sidebar.webp`, position: "0 0" },
  {
    kind: "note",
    number: "01",
    title: "Chats",
    text: "Every chat keeps its subagents, side chats, scripts and artifacts under it in the sidebar.",
  },
  { kind: "bleed", src: `${BOOK}studio.webp`, position: "20% 0" },
  { kind: "bleed", src: `${BOOK}composer.webp`, position: "0 100%" },
  {
    kind: "inset",
    src: `${BOOK}pulls.webp`,
    label: "02",
    title: "Pull requests",
    text: "Yours, review requested and ready to merge, with checks and linked chats.",
  },
  { kind: "bleed", src: `${BOOK}client.webp`, position: "0 0" },
  { kind: "bleed", src: `${BOOK}scratch.webp`, position: "70% 0" },
  {
    kind: "plate",
    src: `${BOOK}toolbar.webp`,
    caption: "The side toolbar: subagents, this window, pull requests.",
  },
  {
    kind: "inset",
    src: `${BOOK}pr-filters.webp`,
    label: "03",
    title: "Filters",
    text: "Group, order and filter by status, checks, review, size and more.",
  },
  { kind: "bleed", src: `${BOOK}device.webp`, position: "60% 50%" },
  { kind: "bleed", src: `${BOOK}source-control.webp`, position: "100% 0" },
  { kind: "bleed", src: `${BOOK}git-graph.webp`, position: "40% 0" },
  {
    kind: "plate",
    src: `${BOOK}queue.webp`,
    caption: "Queued messages wait their turn.",
  },
  {
    kind: "inset",
    src: `${BOOK}subagents.webp`,
    label: "04",
    title: "Subagents",
    text: "Six agents on one task, each with its model, its state and what it needs from you.",
  },
];

/** Spreads after the cover: spread k has page 2k-1 on the left and page 2k on the right. */
const SPREADS = (PAGES.length - 1) / 2;
const leftOf = (spread: number) => (spread > 0 ? 2 * spread - 1 : -1);
const rightOf = (spread: number) => 2 * spread;

const CONTENTS: readonly [string, string][] = [
  ["Chats", "03"],
  ["Pull requests", "07"],
  ["Volt Client", "08"],
  ["Scratch", "09"],
  ["Devices", "12"],
  ["Git Graph", "14"],
  ["Subagents", "16"],
];

/** Strips a turning leaf is cut into: more bend smoothly, fewer cost less. */
const STRIPS = 12;
/** How far the free edge leads the spine at the middle of a turn, in degrees. */
const CURL = 64;

/** Timings, in ms. */
const COVER_HOLD = 1700;
const COVER_TURN = 1150;
const TURN = 1050;
const HOLD = 1500;
const END_HOLD = 1900;
const RIFFLE = 300;
const CLOSE_TURN = 900;
const CLOSED_HOLD = 900;
/** The spread shown, open and still, when motion is reduced. */
const STILL_SPREAD = 3;

/** The site's bolt (a white SVG); CSS turns it ink on the paper. */
function VoltBolt({ className }: { className: string }) {
  return (
    <img
      src="/volt-bolt.svg"
      alt=""
      width={360}
      height={552}
      className={className}
    />
  );
}

function PageFace({ index }: { index: number }) {
  const page = PAGES[index];
  if (!page) {
    return null;
  }
  const folio = index > 1 ? <span className="book-folio">{index}</span> : null;
  switch (page.kind) {
    case "cover":
      return (
        <div className="book-page book-cover">
          <VoltBolt className="book-cover-mark" />
          <p className="book-cover-title">
            <span>Learn</span>
            <span className="book-ink">Volt</span>
            <span className="book-sky">Docs</span>
          </p>
          <span className="book-cover-foot">Volt · Documentation</span>
        </div>
      );
    case "inside":
      return (
        <div className="book-page book-paper book-inside">
          <VoltBolt className="book-inside-mark" />
        </div>
      );
    case "contents":
      return (
        <div className="book-page book-paper book-contents">
          <ul>
            {CONTENTS.map(([title, at]) => (
              <li key={title}>
                <span>{title}</span>
                <span>{at}</span>
              </li>
            ))}
          </ul>
          {folio}
        </div>
      );
    case "bleed":
      return (
        <div className="book-page book-paper book-bleed">
          <img
            src={page.src}
            alt=""
            decoding="async"
            style={{ objectPosition: page.position }}
          />
        </div>
      );
    case "plate":
      return (
        <div className="book-page book-paper book-plate">
          <div className="book-plate-shot">
            <img src={page.src} alt="" decoding="async" />
          </div>
          <p className="book-plate-caption">{page.caption}</p>
          {folio}
        </div>
      );
    case "inset":
      return (
        <div className="book-page book-paper book-inset">
          <div className="book-inset-shot">
            <img src={page.src} alt="" decoding="async" />
          </div>
          <p className="book-label">{page.label}</p>
          <p className="book-title">{page.title}</p>
          <p className="book-text">{page.text}</p>
          {folio}
        </div>
      );
    case "note":
      return (
        <div className="book-page book-paper book-note">
          <p className="book-note-number">{page.number}</p>
          <p className="book-note-title">{page.title}</p>
          <p className="book-text">{page.text}</p>
          {folio}
        </div>
      );
  }
}

interface ITurn {
  /** The page on the turning leaf's front (it starts on the right). */
  readonly front: number;
  /** The page on its back (it ends on the left). */
  readonly back: number;
  /** 1 turns right to left, -1 back again. */
  readonly direction: 1 | -1;
}

/**
 * The turning leaf: strips nested one in the next, each holding its slice of both pages. Strip i's
 * front shows the front page from i/N across; its back shows the back page mirrored, so it reads
 * right once the leaf lies on the left.
 */
function Leaf({
  turn,
  strips,
  shades,
}: {
  turn: ITurn;
  strips: React.MutableRefObject<(HTMLDivElement | null)[]>;
  shades: React.MutableRefObject<(HTMLDivElement | null)[]>;
}) {
  const strip = (i: number): React.ReactNode => (
    <div
      className="book-strip"
      ref={(element) => {
        strips.current[i] = element;
      }}
    >
      <div className="book-slice front">
        <div className="book-slice-page" style={{ left: `${-i * 100}%` }}>
          <PageFace index={turn.front} />
        </div>
        <div
          className="book-slice-shade"
          ref={(element) => {
            shades.current[2 * i] = element;
          }}
        />
      </div>
      <div className="book-slice back">
        <div
          className="book-slice-page"
          style={{ left: `${-(STRIPS - 1 - i) * 100}%` }}
        >
          <PageFace index={turn.back} />
        </div>
        <div
          className="book-slice-shade"
          ref={(element) => {
            shades.current[2 * i + 1] = element;
          }}
        />
      </div>
      {i + 1 < STRIPS ? strip(i + 1) : null}
    </div>
  );
  return (
    <div
      className="book-leaf"
      style={{ "--book-strips": STRIPS } as CSSProperties}
    >
      {strip(0)}
    </div>
  );
}

const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

export function HomeBook() {
  const bookRef = useRef<HTMLDivElement>(null);
  const castLeft = useRef<HTMLDivElement>(null);
  const castRight = useRef<HTMLDivElement>(null);
  const strips = useRef<(HTMLDivElement | null)[]>([]);
  const shades = useRef<(HTMLDivElement | null)[]>([]);
  const [left, setLeft] = useState(-1);
  const [right, setRight] = useState(0);
  const [open, setOpen] = useState(false);
  const [turn, setTurn] = useState<ITurn | undefined>(undefined);
  /** The leaf's turn, resolved when its strips are in the page and the animation can start. */
  const mounted = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    if (turn) {
      mounted.current?.();
    }
  }, [turn]);

  useEffect(() => {
    const book = bookRef.current;
    if (!book) {
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setLeft(leftOf(STILL_SPREAD));
      setRight(rightOf(STILL_SPREAD));
      setOpen(true);
      return;
    }

    let stopped = false;
    let visible = false;
    let wake: (() => void) | undefined;
    let frame = 0;
    const timers = new Set<number>();
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const handle = window.setTimeout(() => {
          timers.delete(handle);
          resolve();
        }, ms);
        timers.add(handle);
      });
    /** Waits while the book is off screen; the film picks up where it stopped. */
    const onScreen = () =>
      visible || stopped
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            wake = resolve;
          });

    /** Lays the strips at progress p (0: flat on the right, 1: flat on the left). */
    const pose = (p: number, direction: 1 | -1) => {
      const spine = -180 * p;
      const lead = direction * CURL * Math.sin(Math.PI * p);
      const step = -lead / STRIPS;
      // Each strip's angle; its own turn is the difference from the one before.
      const angles: number[] = [];
      let angle = 0;
      for (let i = 0; i < STRIPS; i++) {
        const own = i === 0 ? spine + step : step;
        angle += own;
        angles.push(angle);
        const element = strips.current[i];
        if (element) {
          element.style.transform = `rotateY(${own}deg)`;
        }
      }
      // Light from above: a face darkens as it stands up toward the line of sight. Each strip's
      // shade runs from its own to the next one's, so the bend reads as one smooth sheet.
      const tilt = (a: number) =>
        Math.min(1, Math.abs(Math.sin((a * Math.PI) / 180)));
      const frontShade = (a: number) => (a > -90 ? tilt(a) * 0.28 : 0);
      const backShade = (a: number) => (a <= -90 ? tilt(a) * 0.26 : 0);
      for (let i = 0; i < STRIPS; i++) {
        const here = angles[i];
        const next = angles[Math.min(STRIPS - 1, i + 1)];
        const front = shades.current[2 * i];
        const back = shades.current[2 * i + 1];
        if (front) {
          front.style.background = `linear-gradient(90deg, rgba(20,20,20,${frontShade(here)}), rgba(20,20,20,${frontShade(next)}))`;
        }
        if (back) {
          // The back is turned over: its left edge is the strip's far side.
          back.style.background = `linear-gradient(90deg, rgba(20,20,20,${backShade(next)}), rgba(20,20,20,${backShade(here)}))`;
        }
      }
      // The lifted page's shadow on the page it uncovers or is about to cover.
      const edge = Math.cos((angle * Math.PI) / 180);
      const strength = 0.32 * Math.sin(Math.PI * p);
      const band = (reach: number, toward: "right" | "left") =>
        `linear-gradient(to ${toward}, rgba(0,0,0,${strength}) 0%, rgba(0,0,0,${strength * 0.55}) ${reach * 100}%, rgba(0,0,0,0) ${Math.min(100, reach * 100 + 18)}%)`;
      if (castRight.current) {
        castRight.current.style.background =
          edge > 0 ? band(edge, "right") : "none";
      }
      if (castLeft.current) {
        castLeft.current.style.background =
          edge <= 0 ? band(-edge, "left") : "none";
      }
    };

    const animate = (ms: number, from: number, to: number, direction: 1 | -1) =>
      new Promise<void>((resolve) => {
        const start = performance.now();
        const tick = (now: number) => {
          if (stopped) {
            resolve();
            return;
          }
          const t = Math.min(1, (now - start) / ms);
          pose(from + (to - from) * easeInOut(t), direction);
          if (t < 1) {
            frame = requestAnimationFrame(tick);
          } else {
            resolve();
          }
        };
        frame = requestAnimationFrame(tick);
      });

    /** Shows a leaf with these pages and waits until React has put its strips in the page. */
    const mount = (next: ITurn) =>
      new Promise<void>((resolve) => {
        mounted.current = () => {
          mounted.current = undefined;
          resolve();
        };
        setTurn(next);
      });

    const turnForward = async (spread: number, ms: number) => {
      const next: ITurn = {
        front: rightOf(spread),
        back: leftOf(spread + 1),
        direction: 1,
      };
      await mount(next);
      pose(0, 1);
      // Under the lifting page: the next right page.
      setRight(rightOf(spread + 1));
      await animate(ms, 0, 1, 1);
      setLeft(leftOf(spread + 1));
      setTurn(undefined);
      pose(0, 1);
    };

    const turnBack = async (spread: number, ms: number) => {
      const next: ITurn = {
        front: rightOf(spread - 1),
        back: leftOf(spread),
        direction: -1,
      };
      await mount(next);
      pose(1, -1);
      setLeft(leftOf(spread - 1));
      await animate(ms, 1, 0, -1);
      setRight(rightOf(spread - 1));
      setTurn(undefined);
      pose(0, 1);
    };

    const film = async () => {
      while (!stopped) {
        await onScreen();
        await sleep(COVER_HOLD);
        setOpen(true);
        await turnForward(0, COVER_TURN);
        for (let spread = 1; spread < SPREADS && !stopped; spread++) {
          await sleep(HOLD);
          await onScreen();
          await turnForward(spread, TURN);
        }
        await sleep(END_HOLD);
        await onScreen();
        for (let spread = SPREADS; spread > 1 && !stopped; spread--) {
          await turnBack(spread, RIFFLE);
        }
        setOpen(false);
        await turnBack(1, CLOSE_TURN);
        await sleep(CLOSED_HOLD);
      }
    };

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && wake) {
        const resume = wake;
        wake = undefined;
        resume();
      }
    });
    observer.observe(book);
    void film();
    return () => {
      stopped = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const handle of timers) {
        window.clearTimeout(handle);
      }
      wake?.();
    };
  }, []);

  return (
    <div className="book-table">
      <div ref={bookRef} className={open ? "book open" : "book"}>
        <div className="book-shadow" />
        <div
          className={left >= 0 ? "book-side left has-page" : "book-side left"}
        >
          {left >= 0 ? <PageFace index={left} /> : null}
          <div ref={castLeft} className="book-cast" />
        </div>
        <div
          className={right === 0 ? "book-side right closed" : "book-side right"}
        >
          <PageFace index={right} />
          <div ref={castRight} className="book-cast" />
        </div>
        {turn ? <Leaf turn={turn} strips={strips} shades={shades} /> : null}
      </div>
    </div>
  );
}
