import { useEffect, useRef } from "react";

/**
 * The docs home's picture: a book of Volt screens on a pale table. It opens, the pages turn one at
 * a time, then it riffles shut and starts again. The leaves are plain DOM: each one turns on the
 * spine (its left edge) and carries two pages, the right page of one spread on its front and the
 * left page of the next on its back. Reduced motion shows one open spread and stays.
 */

type Page =
  | { kind: "cover" }
  | { kind: "inside" }
  | { kind: "contents" }
  | { kind: "bleed"; src: string; position?: string }
  | { kind: "inset"; src: string; label: string; title: string; text: string }
  | { kind: "color"; src: string; tone: "blue" | "red" | "ink" }
  | { kind: "note"; number: string; title: string; text: string }
  | { kind: "back" };

const BOOK = "/showcase/book/";

/** The site's bolt (a white SVG); CSS turns it ink where the page needs it. */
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

/** Spreads after the cover, left page then right page. */
const SPREADS: readonly (readonly [Page, Page])[] = [
  [{ kind: "inside" }, { kind: "contents" }],
  [
    { kind: "bleed", src: `${BOOK}sidebar.webp`, position: "0 0" },
    {
      kind: "note",
      number: "01",
      title: "Chats",
      text: "Every chat keeps its subagents, side chats, scripts and artifacts under it in the sidebar.",
    },
  ],
  [
    { kind: "bleed", src: `${BOOK}studio.webp`, position: "20% 0" },
    { kind: "bleed", src: `${BOOK}composer.webp`, position: "0 100%" },
  ],
  [
    {
      kind: "inset",
      src: `${BOOK}pulls.webp`,
      label: "02",
      title: "Pull requests",
      text: "Yours, review requested and ready to merge, with checks and linked chats.",
    },
    { kind: "bleed", src: `${BOOK}client.webp`, position: "0 0" },
  ],
  [
    { kind: "bleed", src: `${BOOK}scratch.webp`, position: "70% 0" },
    { kind: "color", src: `${BOOK}toolbar.webp`, tone: "blue" },
  ],
  [
    {
      kind: "inset",
      src: `${BOOK}pr-filters.webp`,
      label: "03",
      title: "Filters",
      text: "Group, order and filter by status, checks, review, size and more.",
    },
    { kind: "bleed", src: `${BOOK}device.webp`, position: "60% 50%" },
  ],
  [
    { kind: "bleed", src: `${BOOK}source-control.webp`, position: "100% 0" },
    { kind: "bleed", src: `${BOOK}git-graph.webp`, position: "40% 0" },
  ],
  [
    { kind: "color", src: `${BOOK}queue.webp`, tone: "red" },
    {
      kind: "inset",
      src: `${BOOK}subagents.webp`,
      label: "04",
      title: "Subagents",
      text: "Six agents on one task, each with its model, its state and what it needs from you.",
    },
  ],
];

const CONTENTS: readonly [string, string][] = [
  ["Chats", "03"],
  ["Pull requests", "07"],
  ["Volt Client", "08"],
  ["Scratch", "09"],
  ["Devices", "12"],
  ["Git Graph", "14"],
  ["Subagents", "16"],
];

/** Leaf k: front is the cover or the right page of spread k-1, back is the left page of spread k. */
const LEAVES: readonly (readonly [Page, Page])[] = SPREADS.map(
  (spread, index) => [
    index === 0 ? { kind: "cover" } : SPREADS[index - 1][1],
    spread[0],
  ],
);
/** Under every leaf: the last spread's right page. */
const BASE: Page = SPREADS[SPREADS.length - 1][1];

/** Timings, in ms. */
const TURN = 1100;
const HOLD = 1500;
const COVER_HOLD = 1600;
const END_HOLD = 1800;
const RIFFLE_STEP = 90;
const RIFFLE_TURN = 650;
/** The spread shown, open and still, when motion is reduced. */
const STILL_SPREAD = 3;

function PageFace({ page, number }: { page: Page; number: number }) {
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
        </div>
      );
    case "inside":
      return (
        <div className="book-page book-inside">
          <VoltBolt className="book-inside-mark" />
        </div>
      );
    case "contents":
      return (
        <div className="book-page book-paper book-contents">
          <ul>
            {CONTENTS.map(([title, page]) => (
              <li key={title}>
                <span>{title}</span>
                <span>{page}</span>
              </li>
            ))}
          </ul>
          <span className="book-folio">{number}</span>
        </div>
      );
    case "bleed":
      return (
        <div className="book-page book-bleed">
          <img
            src={page.src}
            alt=""
            decoding="async"
            style={{ objectPosition: page.position }}
          />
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
          <span className="book-folio">{number}</span>
        </div>
      );
    case "color":
      return (
        <div className={`book-page book-color book-tone-${page.tone}`}>
          <img src={page.src} alt="" decoding="async" />
        </div>
      );
    case "note":
      return (
        <div className="book-page book-paper book-note">
          <p className="book-note-number">{page.number}</p>
          <p className="book-note-title">{page.title}</p>
          <p className="book-text">{page.text}</p>
          <span className="book-folio">{number}</span>
        </div>
      );
    case "back":
      return <div className="book-page book-inside" />;
  }
}

export function HomeBook() {
  const bookRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const book = bookRef.current;
    if (!book) {
      return;
    }
    const leaves = [...book.querySelectorAll<HTMLElement>(".book-leaf")];
    const count = leaves.length;
    const turn = (index: number, turned: boolean, ms: number, order = 0) => {
      const leaf = leaves[index];
      leaf.style.transitionDuration = `${ms}ms`;
      leaf.style.setProperty("--book-turn", `${ms}ms`);
      leaf.style.zIndex = String(200 + order);
      leaf.classList.add("moving");
      leaf.classList.toggle("turned", turned);
      window.setTimeout(() => {
        leaf.classList.remove("moving");
        // At rest: turned leaves stack up left to right, the rest down from the cover.
        leaf.style.zIndex = String(turned ? index + 1 : count - index);
      }, ms);
    };
    leaves.forEach((leaf, index) => {
      leaf.style.zIndex = String(count - index);
    });

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      book.classList.add("open", "still");
      for (let index = 0; index < STILL_SPREAD; index++) {
        leaves[index].classList.add("turned");
        leaves[index].style.zIndex = String(index + 1);
      }
      return;
    }

    // One pass of the loop as a list of steps: what to do, then how long until the next.
    const steps: [() => void, number][] = [[() => undefined, COVER_HOLD]];
    for (let index = 0; index < count; index++) {
      steps.push([
        () => {
          if (index === 0) {
            book.classList.add("open");
          }
          turn(index, true, TURN);
        },
        TURN + (index === count - 1 ? END_HOLD : HOLD),
      ]);
    }
    steps.push([
      () => {
        for (let index = count - 1; index >= 0; index--) {
          const order = count - index;
          window.setTimeout(() => {
            turn(index, false, RIFFLE_TURN, order);
            if (index === 0) {
              book.classList.remove("open");
            }
          }, order * RIFFLE_STEP);
        }
      },
      count * RIFFLE_STEP + RIFFLE_TURN + 400,
    ]);

    let step = 0;
    let timer: number | undefined;
    let visible = false;
    const run = () => {
      const [action, wait] = steps[step];
      action();
      step = (step + 1) % steps.length;
      timer = window.setTimeout(run, wait);
    };
    // Turn pages only while the book is on screen; it picks up where it stopped.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !visible) {
        visible = true;
        timer = window.setTimeout(run, 400);
      } else if (!entry.isIntersecting && visible) {
        visible = false;
        window.clearTimeout(timer);
      }
    });
    observer.observe(book);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  let folio = 1;
  return (
    <div className="book-table">
      <div ref={bookRef} className="book">
        <div className="book-shadow" />
        <div className="book-base">
          <PageFace page={BASE} number={SPREADS.length * 2 + 1} />
        </div>
        {LEAVES.map(([front, back]) => {
          const frontNumber = folio++;
          const backNumber = folio++;
          return (
            <div key={frontNumber} className="book-leaf">
              <div className="book-face front">
                <PageFace page={front} number={frontNumber} />
              </div>
              <div className="book-face back">
                <PageFace page={back} number={backNumber} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
