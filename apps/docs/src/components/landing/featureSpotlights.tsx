import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type TouchEvent,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { gsap, REDUCED, useGSAP } from "@/lib/gsap";
import { focusRing } from "./install";
import { Reveal } from "./primitives";

type Spotlight = {
  eyebrow: string;
  title: string;
  body: string[];
  docs: string;
  /** File name in /showcase/spotlight, without the extension. */
  image: string;
  alt: string;
} & (
  | {
      /** A shot with its own wallpaper: it fills the stage, cropped around this `object-position`. */
      cover: string;
    }
  | {
      /** A bare window or panel: it floats over this photo, placed by `panel`. */
      backdrop: string;
      panel: CSSProperties;
    }
);

const SPOTLIGHTS: Spotlight[] = [
  {
    eyebrow: "Agents",
    title: "Run any agent.",
    body: [
      "Claude Code, Codex, Cursor, Grok and more work side by side in one window, each on the plan you already pay for.",
      "Fold a chat open to see everything it is running: subagents, side chats, scripts, and every file it made with its versions.",
    ],
    docs: "/docs/agents/chats",
    image: "any-agent",
    alt: "Volt's sidebar with a working chat folded open into subagents, side chats, scripts and artifacts, beside the chat itself",
    cover: "0% 0%",
  },
  {
    eyebrow: "Studio",
    title: "A film studio in your chat.",
    body: [
      "Ask for a launch video and watch it play beside the chat, with its beats, frames, motion and sound on a timeline.",
      "Point at a frame, ask for a change, and export the MP4 when it looks right.",
    ],
    docs: "/docs/tools/motion",
    image: "studio",
    alt: "A 12-second launch film playing beside the chat that made it, with a timeline of beats, frames, motion and sound",
    backdrop: "/support-backdrop.webp",
    panel: {
      width: "118%",
      right: "5%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "1.2% / 1.9%",
    },
  },
  {
    eyebrow: "Debugger",
    title: "Your agent, debugging live.",
    body: [
      "Agents set breakpoints, step through your code and read real values instead of guessing from the source.",
      "You see the same paused line in the editor, and you can step, continue or stop at any point.",
    ],
    docs: "/docs/agents/modes-and-access",
    image: "debugging",
    alt: "An agent paused at a breakpoint in cart.ts, with Stop Debugging and Continue in the chat and the test run in the terminal",
    backdrop: "/changelog-backdrop.webp",
    panel: {
      width: "112%",
      left: "6%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "1.3% / 2%",
    },
  },
  {
    eyebrow: "Automations",
    title: "Agents that run on a schedule.",
    body: [
      "Start an agent every 15 minutes, every weekday at nine, or the moment a pull request opens.",
      "The day view shows what ran, what failed and what is next, with the pull request each run opened.",
    ],
    docs: "/docs/tools/automations",
    image: "automations",
    alt: "The Automations day view: scheduled runs on a timeline, with upcoming, succeeded and failed counts and links to pull requests",
    cover: "0% 50%",
  },
  {
    eyebrow: "Multitask",
    title: "Queue multiple tasks.",
    body: [
      "Keep typing while the agent works. Every message waits its turn, and you can edit, reorder or drop it.",
      "Or press Start Multitasking and give each one its own agent, on the model you pick, all at once.",
    ],
    docs: "/docs/agents/queue-and-steering",
    image: "queue",
    alt: "18 queued messages selected above the composer, each with its model, and a Start Multitasking button",
    backdrop: "/download-backdrop.webp",
    panel: {
      width: "82%",
      left: "9%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "14px",
    },
  },
  {
    eyebrow: "Volt Client",
    title: "Replace your Postman.",
    body: [
      "HTTP, GraphQL, gRPC, WebSocket, MCP and more, in a client that sits beside your chat.",
      "Requests are files in your project, so your agents read, edit and send the same ones. Bring your Postman collections with you.",
    ],
    docs: "/docs/tools/volt-client",
    image: "volt-client",
    alt: "Volt Client beside a chat, with a request collection and buttons for HTTP, GraphQL, AI, MCP, gRPC, WebSocket and more",
    cover: "100% 50%",
  },
  {
    eyebrow: "Subagents",
    title: "Agent orchestration.",
    body: [
      "One agent splits the job and hands the parts to others, on different models if you like.",
      "Follow each one live, open any of them, and let the next round start by itself when the last one is in.",
    ],
    docs: "/docs/agents/side-chats-and-subagents",
    image: "orchestration",
    alt: "A chat running a second round of five subagents on different models, each with its current step and running time",
    backdrop: "/support-backdrop.webp",
    panel: {
      width: "100%",
      left: "7%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "14px",
    },
  },
  {
    eyebrow: "Models",
    title: "Any model provider.",
    body: [
      "Use the coding agents you already have, add an API key, or run a model on your own machine.",
      "Switch from the composer, star the ones you use most, and set how hard each one thinks.",
    ],
    docs: "/docs/agents/models-and-providers",
    image: "models",
    alt: "The model picker open over the composer, with a tab for each provider and a list of models",
    backdrop: "/changelog-backdrop.webp",
    panel: {
      width: "86%",
      left: "7%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "14px",
    },
  },
  {
    eyebrow: "Git Graph",
    title: "Your Git lens and history.",
    body: [
      "Every branch and commit on one graph, with the agent that wrote each commit next to it.",
      "Drag across the timeline to pick a range, then ask an agent to explain or review what you find.",
    ],
    docs: "/docs/workspace/git-graph",
    image: "git-graph",
    alt: "The Git Graph with a date range selected on the timeline, commits marked with the agent that wrote them, and one commit's details",
    cover: "0% 50%",
  },
  {
    eyebrow: "Scratch",
    title: "Draw it with your agent.",
    body: [
      "Sketch on an endless whiteboard and ask about what you selected. The agent draws its answer beside yours.",
      "Diagrams stay editable, so you can move a box, reroute an arrow and send it back.",
    ],
    docs: "/docs/workspace/scratch",
    image: "scratch",
    alt: "A Scratch board with a colour-coded architecture diagram an agent drew, beside the chat that asked for it",
    backdrop: "/download-backdrop.webp",
    panel: {
      width: "118%",
      right: "5%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "10px",
    },
  },
  {
    eyebrow: "Pull requests",
    title: "Track every PR.",
    body: [
      "Each chat carries the pull requests it opened, with their state, right in the sidebar.",
      "Hover one for its branch, folder and pull requests, then open, review and merge without leaving Volt.",
    ],
    docs: "/docs/workspace/commits-and-pull-requests",
    image: "pull-requests",
    alt: "Chats in the sidebar with their pull request numbers, and a card showing one chat's branch, folder and two pull requests",
    backdrop: "/support-backdrop.webp",
    panel: {
      width: "94%",
      left: "6%",
      top: "50%",
      translate: "0 -50%",
      borderRadius: "14px 0 0 14px",
    },
  },
];

const COUNT = SPOTLIGHTS.length;
const wrap = (i: number) => (i + COUNT) % COUNT;
const FULL = "inset(0% 0% 0% 0%)";

const navButton = `inline-flex size-11 items-center justify-center rounded-[6px] border border-white/20 text-white transition-[background-color,border-color,scale] duration-150 hover:border-white/40 hover:bg-white/5 active:scale-95 ${focusRing}`;

/**
 * One feature at a time, laid out like atom-editor.cc: the words on the left half and the picture
 * on the right, running off the page's edge. Previous and Next swap the feature. The words and the
 * picture leave and arrive separately: the words roll through line masks, the old picture tips back
 * and the new one wipes in over it.
 */
export function FeatureSpotlights() {
  const root = useRef<HTMLElement>(null);
  const timeline = useRef<gsap.core.Timeline | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [index, setIndex] = useState(0);
  // pictures load one step ahead in both directions, and stay loaded
  const [loaded, setLoaded] = useState(() => new Set([0, 1, COUNT - 1]));
  const { contextSafe } = useGSAP({ scope: root });

  const go = contextSafe((dir: 1 | -1) => {
    const el = root.current;
    if (!el) return;
    const next = wrap(index + dir);
    const find = (kind: string, i: number) =>
      el.querySelector<HTMLElement>(`[data-${kind}="${i}"]`);
    const oldText = find("text", index);
    const newText = find("text", next);
    const oldShot = find("shot", index);
    const newShot = find("shot", next);
    if (!oldText || !newText || !oldShot || !newShot) return;

    // a click mid-swap lands the running one first
    timeline.current?.progress(1);
    setIndex(next);
    setLoaded((s) => new Set([...s, next, wrap(next + dir)]));

    if (window.matchMedia(REDUCED).matches) {
      gsap.set([oldText, oldShot], { autoAlpha: 0 });
      gsap.set([newText, newShot], { autoAlpha: 1 });
      return;
    }

    const words = (n: HTMLElement) => n.querySelectorAll("[data-word]");
    const lines = (n: HTMLElement) => n.querySelectorAll("[data-line]");
    const inner = newShot.querySelector("[data-inner]");
    const panel = newShot.querySelector("[data-panel]");

    gsap.set(oldShot, { zIndex: 1 });
    gsap.set(newShot, { zIndex: 2 });

    const tl = gsap.timeline({
      onComplete: () => {
        timeline.current = null;
        gsap.set([oldText, oldShot], { autoAlpha: 0 });
        gsap.set(
          [
            oldShot,
            newShot,
            inner,
            panel,
            ...words(oldText),
            ...lines(oldText),
            ...words(newText),
            ...lines(newText),
          ].filter(Boolean),
          { clearProps: "transform,filter,clipPath,zIndex,opacity" },
        );
        gsap.set([oldText, oldShot], { autoAlpha: 0 });
        gsap.set([newText, newShot], { autoAlpha: 1 });
      },
    });
    timeline.current = tl;

    // the words leave: the title rolls out of its mask, the rest lifts off into a blur
    tl.to(
      words(oldText),
      {
        yPercent: -115 * dir,
        duration: 0.45,
        ease: "power3.in",
        stagger: 0.025,
      },
      0,
    )
      .to(
        lines(oldText),
        {
          y: -18 * dir,
          opacity: 0,
          filter: "blur(6px)",
          duration: 0.35,
          ease: "power2.in",
          stagger: 0.03,
        },
        0,
      )
      .set(oldText, { autoAlpha: 0 })
      // the words arrive, once the picture is on its way in
      .set(newText, { autoAlpha: 1 }, 0.5)
      .fromTo(
        words(newText),
        { yPercent: 115 * dir, rotate: 5 * dir },
        { yPercent: 0, rotate: 0, duration: 1, stagger: 0.055 },
        0.5,
      )
      .fromTo(
        lines(newText),
        { y: 26 * dir, opacity: 0, filter: "blur(8px)" },
        {
          y: 0,
          opacity: 1,
          filter: "blur(0px)",
          duration: 0.9,
          stagger: 0.07,
        },
        0.62,
      );

    // the old picture tips back into the page
    tl.to(
      oldShot,
      {
        xPercent: -9 * dir,
        scale: 0.9,
        rotateY: 14 * dir,
        opacity: 0,
        duration: 0.8,
        ease: "power2.inOut",
      },
      0,
    );
    // the new one wipes in over it, its photo settling as the edge passes
    tl.set(newShot, { autoAlpha: 1 }, 0.18).fromTo(
      newShot,
      {
        clipPath: dir > 0 ? "inset(0% 0% 0% 100%)" : "inset(0% 100% 0% 0%)",
      },
      { clipPath: FULL, duration: 1.05, ease: "expo.inOut" },
      0.18,
    );
    if (inner) {
      tl.fromTo(
        inner,
        { scale: 1.22, xPercent: 10 * dir },
        { scale: 1, xPercent: 0, duration: 1.45, ease: "expo.out" },
        0.5,
      );
    }
    if (panel) {
      tl.fromTo(
        panel,
        { y: 90, scale: 0.94, opacity: 0 },
        { y: 0, scale: 1, opacity: 1, duration: 1.15, ease: "expo.out" },
        0.78,
      );
    }
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    go(e.key === "ArrowRight" ? 1 : -1);
  };
  const onTouchStart = (e: TouchEvent) => {
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchEnd = (e: TouchEvent) => {
    const from = touch.current;
    touch.current = null;
    if (!from) return;
    const dx = e.changedTouches[0].clientX - from.x;
    const dy = e.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      go(dx < 0 ? 1 : -1);
    }
  };

  return (
    <section
      ref={root}
      aria-label="Volt up close"
      aria-roledescription="carousel"
      className="relative overflow-x-clip bg-[#0a0d0c] py-12 md:py-20"
    >
      <div className="flex flex-col gap-10 md:flex-row md:items-center md:gap-0">
        {/* the words, inset to the page's column on their outer side */}
        <Reveal className="px-4 sm:px-6 md:w-1/2 md:px-0 md:pr-16 md:pl-[max(2.5rem,calc((100vw-1200px)/2))] lg:pr-24">
          {/* every feature's words share one cell, so the buttons below never move */}
          <div className="grid max-w-[480px]">
            {SPOTLIGHTS.map((s, i) => (
              <SpotlightText key={s.image} spotlight={s} i={i} />
            ))}
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would announce these as form fields */}
          <div
            role="group"
            aria-label="Choose a feature"
            onKeyDown={onKeyDown}
            className="mt-10 flex items-center gap-2"
          >
            <button
              type="button"
              aria-label="Previous feature"
              onClick={() => go(-1)}
              className={navButton}
            >
              <ArrowLeft size={18} strokeWidth={1.75} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next feature"
              onClick={() => go(1)}
              className={navButton}
            >
              <ArrowRight size={18} strokeWidth={1.75} aria-hidden />
            </button>
            <span
              aria-hidden
              className="ml-3 text-[13px] text-white/45 tabular-nums"
            >
              <span className="text-white">{index + 1}</span> / {COUNT}
            </span>
          </div>
          <p aria-live="polite" className="sr-only">
            {`${SPOTLIGHTS[index].title} ${index + 1} of ${COUNT}`}
          </p>
        </Reveal>

        {/* the pictures, flush with the page's edge from md */}
        <Reveal delay={0.1} y={48} className="px-4 sm:px-6 md:w-1/2 md:px-0">
          <div
            onTouchStart={onTouchStart}
            onTouchEnd={onTouchEnd}
            className="relative aspect-[1254/1034] max-h-[820px] w-full touch-pan-y [perspective:1400px]"
          >
            {SPOTLIGHTS.map((s, i) => (
              <SpotlightShot
                key={s.image}
                spotlight={s}
                i={i}
                load={loaded.has(i)}
              />
            ))}
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function SpotlightText({
  spotlight: s,
  i,
}: {
  spotlight: Spotlight;
  i: number;
}) {
  return (
    <div
      data-text={i}
      className={cn("[grid-area:1/1]", i > 0 && "invisible opacity-0")}
    >
      <p
        data-line
        className="text-[14px] font-medium text-white/45 md:text-[15px]"
      >
        {s.eyebrow}
      </p>
      <h2
        aria-label={s.title}
        className="mt-3 text-balance text-[32px] font-semibold leading-[1.06] tracking-[-0.03em] text-white sm:text-[40px] md:text-[44px]"
      >
        {s.title.split(" ").map((word, w) => (
          // the padding keeps descenders inside the mask
          <span key={word} aria-hidden>
            {w > 0 ? " " : null}
            <span className="-mb-[0.16em] inline-block overflow-hidden pb-[0.16em] align-top">
              <span data-word className="inline-block origin-bottom-left">
                {word}
              </span>
            </span>
          </span>
        ))}
      </h2>
      {s.body.map((p) => (
        <p
          key={p}
          data-line
          className="mt-5 text-pretty text-[15px] leading-[1.65] text-white/60 md:text-[16px]"
        >
          {p}
        </p>
      ))}
      <div data-line className="mt-8">
        <a
          href={s.docs}
          className={`inline-flex h-10 items-center rounded-[6px] bg-white px-4 text-[13.5px] font-bold text-[#0a0d0c] transition-colors duration-150 hover:bg-white/85 ${focusRing}`}
        >
          Learn more<span className="sr-only"> about {s.eyebrow}</span>
        </a>
      </div>
    </div>
  );
}

function SpotlightShot({
  spotlight: s,
  i,
  load,
}: {
  spotlight: Spotlight;
  i: number;
  load: boolean;
}) {
  const src = `/showcase/spotlight/${s.image}.webp`;
  return (
    <div
      data-shot={i}
      className={cn(
        "absolute inset-0 overflow-hidden rounded-[14px] bg-[#141414] md:rounded-r-none",
        i > 0 && "invisible opacity-0",
      )}
    >
      {!load ? null : "cover" in s ? (
        <img
          data-inner
          src={src}
          alt={s.alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="absolute inset-0 size-full select-none object-cover"
          style={{ objectPosition: s.cover }}
        />
      ) : (
        <>
          <img
            data-inner
            src={s.backdrop}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            className="absolute inset-0 size-full select-none object-cover"
          />
          {/* placed by the outer box, so the entrance can move the picture itself */}
          <div
            className="absolute"
            style={{ ...s.panel, borderRadius: undefined }}
          >
            <img
              data-panel
              src={src}
              alt={s.alt}
              loading="lazy"
              decoding="async"
              draggable={false}
              className="block h-auto w-full select-none shadow-[0_30px_80px_-20px_rgba(0,0,0,0.85)] ring-1 ring-white/15"
              style={{ borderRadius: s.panel.borderRadius }}
            />
          </div>
        </>
      )}
    </div>
  );
}
