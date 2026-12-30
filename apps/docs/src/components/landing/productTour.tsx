import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import tour from "@/lib/tour.json";
import { focusRing } from "./install";

/*
 * "Click through volt.": the landing page's product tour, like cezar.run's. Real screens of Volt
 * working on Volt's own repository (captured by scripts/tour/tour.mjs, which also writes the
 * steps), one at a time in the tablet. Each step glides and zooms to its hotspot, a pointer moves
 * onto it, and a note says what it is. Click the screen or use the arrow keys to move on; while it
 * is in view and untouched it moves on by itself. Reduced motion: no autoplay, no movement.
 */

type Step = {
  screen: string;
  eyebrow: string;
  body: string;
  /** The hotspot's centre, in percent of the window. */
  at: [number, number];
  /** The hotspot's box, in percent of the window: x, y, width, height. */
  box: [number, number, number, number];
  zoom: number;
};
type Screen = {
  id: string;
  label?: string;
  /** The tab it belongs to; a picker shown closed and then open is two screens in one part. */
  part?: string;
  alt?: string;
  src: string;
};

const STEPS = tour.steps as Step[];
const SCREENS = tour.screens as Screen[];
const partOf = (screenId: string) => {
  const s = SCREENS.find((x) => x.id === screenId);
  return s?.part ?? s?.label ?? screenId;
};
/** The tabs: each part once, in tour order, with the step it starts at. */
const PARTS = STEPS.reduce<{ name: string; first: number }[]>(
  (acc, step, i) => {
    const name = partOf(step.screen);
    if (!acc.some((p) => p.name === name)) acc.push({ name, first: i });
    return acc;
  },
  [],
);
const AUTOPLAY_MS = 4800;

/** Where the zoomed window's top-left sits (fractions), keeping the hotspot as central as the edges allow. */
function view(step: Step) {
  const z = Math.max(1, step.zoom);
  const span = 1 / z;
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1 - span);
  return {
    z,
    left: clamp(step.at[0] / 100 - span / 2),
    top: clamp(step.at[1] / 100 - span / 2),
  };
}

export function ProductTour() {
  const [index, setIndex] = useState(0);
  const [touched, setTouched] = useState(false);
  const [inView, setInView] = useState(false);
  const [reduced, setReduced] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const partsRow = useRef<HTMLDivElement>(null);

  const step = STEPS[index];
  const { z, left, top } = view(step);
  // the hotspot on the screen after the zoom, in percent of the frame
  const point = [
    (step.at[0] / 100 - left) * z * 100,
    (step.at[1] / 100 - top) * z * 100,
  ];
  const screenIndex = SCREENS.findIndex((s) => s.id === step.screen);

  // A shared link to /#tour lands here. The router puts a fresh page at the top, so scroll once it has
  // settled, and again whenever the hash changes to #tour.
  useEffect(() => {
    const go = () => {
      if (window.location.hash !== "#tour") return;
      requestAnimationFrame(() =>
        document.getElementById("tour")?.scrollIntoView({ block: "start" }),
      );
    };
    const t = setTimeout(go, 150);
    window.addEventListener("hashchange", go);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", go);
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.45 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // moves on by itself while it is in view and nobody has touched it
  // biome-ignore lint/correctness/useExhaustiveDependencies: `index` restarts the timer on every step
  useEffect(() => {
    if (touched || reduced || !inView) return;
    const t = setTimeout(
      () => setIndex((i) => (i + 1) % STEPS.length),
      AUTOPLAY_MS,
    );
    return () => clearTimeout(t);
  }, [index, touched, reduced, inView]);

  // keep the current part's tab in view as the tour moves along a long row
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the step changes
  useEffect(() => {
    const row = partsRow.current;
    const tab = row?.querySelector<HTMLElement>("[data-current]");
    if (!row || !tab) return;
    const left = tab.offsetLeft - row.clientWidth / 2 + tab.clientWidth / 2;
    row.scrollTo({ left, behavior: reduced ? "auto" : "smooth" });
  }, [index, reduced]);

  const go = (next: number) => {
    setTouched(true);
    setIndex((next + STEPS.length) % STEPS.length);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === " " || e.key === "Enter") {
      e.preventDefault();
      go(index + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(index - 1);
    }
  };

  // the note goes beside the pointer, on whichever side has room
  const noteRight = point[0] < 58;
  const noteBelow = point[1] < 62;
  const motion = reduced
    ? ""
    : "transition-all duration-[900ms] ease-[cubic-bezier(0.65,0,0.35,1)]";

  return (
    <section
      id="tour"
      aria-label="Product tour"
      // the fixed header is 64px tall; /#tour lands with the tablet just below it
      className="relative z-10 scroll-mt-16 px-4 pt-6 pb-16 sm:px-6 md:px-10 md:pb-24"
    >
      <div className="mx-auto w-full max-w-[1120px]">
        <div>
          <Tablet>
            <div
              ref={root}
              className="absolute inset-0 overflow-hidden select-none"
            >
              {/* the screens, stacked; the current one shows, zoomed to its step */}
              <div
                className={cn("absolute inset-0 origin-top-left", motion)}
                style={{
                  transform: `scale(${z}) translate(${-left * 100}%, ${-top * 100}%)`,
                }}
              >
                {SCREENS.map((s, i) => (
                  <img
                    key={s.id}
                    src={s.src}
                    alt={i === screenIndex ? (s.alt ?? "") : ""}
                    aria-hidden={i !== screenIndex}
                    width={2880}
                    height={1800}
                    loading={i === 0 ? "eager" : "lazy"}
                    decoding="async"
                    draggable={false}
                    className={cn(
                      "absolute inset-0 size-full object-cover transition-opacity duration-500",
                      i === screenIndex ? "opacity-100" : "opacity-0",
                    )}
                  />
                ))}
              </div>

              {/* the pointer and its ring, on the hotspot */}
              <span
                aria-hidden
                className={cn("pointer-events-none absolute", motion)}
                style={{ left: `${point[0]}%`, top: `${point[1]}%` }}
              >
                <span
                  key={index}
                  className="absolute -top-5 -left-5 size-10 rounded-full border-2 border-[#ff8a5a]/80 motion-safe:animate-[tour-ring_1.6s_ease-out_infinite]"
                />
                <svg
                  aria-hidden
                  role="presentation"
                  viewBox="0 0 24 24"
                  className="absolute top-1 left-1 size-6 drop-shadow-[0_2px_6px_rgba(0,0,0,0.6)]"
                >
                  <path
                    d="M4 2.5v17.2l4.6-4.2 3 6.6 2.9-1.3-3-6.5h6.3z"
                    fill="#fff"
                    stroke="#0a0d0c"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>

              {/* the note */}
              <div
                key={`note-${index}`}
                className="pointer-events-none absolute w-[min(296px,46%)] rounded-[8px] border border-white/10 bg-[#16181a]/65 px-4 py-3.5 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl backdrop-saturate-150 motion-safe:animate-[tour-note_420ms_ease-out_both] max-sm:hidden"
                style={{
                  left: noteRight ? `calc(${point[0]}% + 34px)` : undefined,
                  right: noteRight
                    ? undefined
                    : `calc(${100 - point[0]}% + 34px)`,
                  top: noteBelow ? `calc(${point[1]}% + 18px)` : undefined,
                  bottom: noteBelow
                    ? undefined
                    : `calc(${100 - point[1]}% + 18px)`,
                }}
              >
                <p className="text-[14px] font-semibold leading-tight tracking-[-0.01em] text-white">
                  {step.eyebrow}
                </p>
                <p className="mt-1.5 text-pretty text-[13px] leading-[1.5] text-white/70">
                  {step.body}
                </p>
              </div>

              {/* the whole screen moves the tour on: a click, Enter, Space or the arrow keys */}
              <button
                type="button"
                aria-label={`Step ${index + 1} of ${STEPS.length}: ${step.eyebrow}. ${step.body} Click or use the arrow keys to move through the tour.`}
                onClick={() => go(index + 1)}
                onKeyDown={onKey}
                className={cn(
                  "absolute inset-0 size-full cursor-pointer bg-transparent",
                  focusRing,
                )}
              />
            </div>
          </Tablet>

          {/* phones: the note under the screen */}
          <div className="mt-4 sm:hidden" aria-live="polite">
            <p className="text-[15px] font-semibold leading-tight tracking-[-0.01em] text-white">
              {step.eyebrow}
            </p>
            <p className="mt-1.5 text-pretty text-[14px] leading-[1.5] text-white/70">
              {step.body}
            </p>
          </div>

          {/* the parts, the count and the arrows */}
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div
              ref={partsRow}
              role="tablist"
              aria-label="Tour parts"
              className="-mx-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(90deg,#000_calc(100%-40px),transparent)]"
            >
              {PARTS.map((p) => {
                const current = p.name === partOf(step.screen);
                return (
                  <button
                    key={p.name}
                    type="button"
                    role="tab"
                    aria-selected={current}
                    data-current={current || undefined}
                    onClick={() => go(p.first)}
                    className={cn(
                      "shrink-0 whitespace-nowrap rounded-[6px] px-3 py-1.5 text-[13px] font-medium transition-colors duration-150",
                      current
                        ? "bg-white/10 text-white"
                        : "text-white/50 hover:text-white/80",
                      focusRing,
                    )}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-3">
              <span
                className="font-mono text-[12px] tabular-nums text-white/45"
                aria-live="polite"
              >
                {index + 1} / {STEPS.length}
              </span>
              <TourButton label="Previous step" onClick={() => go(index - 1)}>
                ←
              </TourButton>
              <TourButton label="Next step" onClick={() => go(index + 1)}>
                →
              </TourButton>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function TourButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        "inline-grid size-9 place-items-center rounded-[6px] border border-white/15 text-[15px] text-white/80 transition-colors duration-150 hover:border-white/30 hover:bg-white/5 hover:text-white",
        focusRing,
      )}
    >
      {children}
    </button>
  );
}

/**
 * The tablet the tour sits in: a 16:10 screen (the window's own shape) inside a bezel of even width
 * (2.4% of the width), so the body is 1.555:1.
 */
function Tablet({ children }: { children: ReactNode }) {
  return (
    <div className="relative aspect-[1.555] w-full">
      <div
        aria-hidden
        className="absolute inset-0 rounded-[3.6%/5.6%] bg-[linear-gradient(150deg,#5b5f65_0%,#24262a_14%,#16171a_48%,#2e3035_86%,#55585e_100%)] shadow-[0_70px_160px_-40px_rgba(0,0,0,0.95),0_0_0_1px_rgba(255,255,255,0.06)]"
      >
        <div className="absolute inset-[0.55%] rounded-[3.1%/4.9%] bg-[#060607] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07),inset_0_1px_0_rgba(255,255,255,0.12)]" />
        <div className="absolute left-1/2 top-[1.85%] aspect-square w-[0.55%] -translate-x-1/2 rounded-full bg-[#1a1d22] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" />
        <div className="absolute -top-[0.45%] right-[9%] h-[0.7%] w-[5.5%] rounded-t-[3px] bg-[#3a3d42]" />
        <div className="absolute -top-[0.45%] right-[16%] h-[0.7%] w-[5.5%] rounded-t-[3px] bg-[#3a3d42]" />
      </div>
      <div className="absolute inset-[3.73%_2.4%] overflow-hidden rounded-[1.5%/2.4%] bg-[#070908]">
        {children}
      </div>
    </div>
  );
}
