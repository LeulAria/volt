import { type CSSProperties, type ReactNode, useRef } from "react";
import { cn } from "@/lib/cn";
import { gsap, REDUCED, useGSAP } from "@/lib/gsap";

const SHOT = {
  src: "/showcase/volt-window.webp",
  alt: "Volt's agent window: chats grouped in the sidebar, an agent's finished turn with its subagents and changed files, and the Changes panel open on the right",
  width: 3200,
  height: 2000,
};

/** Where the pinned version runs; phones and reduced motion get the plain framed screenshot. */
const PINNED = `(min-width: 768px) and (not ${REDUCED})`;

/**
 * Right under the hero: a glowing horizon rises over it, and in the dark under its rim a line drawing
 * of the Volt window comes up tilted, straightens, and turns into the real window as the rim passes.
 * One scrubbed timeline on a sticky stage; only transforms, opacity and one clip-path move.
 */
export function VoltReveal() {
  const root = useRef<HTMLElement>(null);

  useGSAP(
    () => {
      gsap.matchMedia().add(PINNED, () => {
        const q = gsap.utils.selector(root);
        gsap.set(q("[data-reveal-stage]"), { autoAlpha: 1 });
        gsap
          .timeline({
            defaults: { ease: "none" },
            scrollTrigger: {
              trigger: root.current,
              start: "top top",
              end: "bottom bottom",
              scrub: 0.6,
            },
          })
          // the horizon comes up from below the fold and covers the hero; --rise is its top edge in
          // dvh, shared by the disc and the clip that keeps the drawing inside it
          .fromTo(
            q("[data-reveal-stage]"),
            { "--rise": 100 },
            { "--rise": -40, ease: "power1.inOut", duration: 0.5 },
            0,
          )
          .fromTo(
            q("[data-reveal-rim]"),
            // dark while the horizon waits below the fold, so the hero's foot stays clean
            { autoAlpha: 0 },
            { autoAlpha: 1, ease: "power1.in", duration: 0.16 },
            0.02,
          )
          .to(q("[data-reveal-rim]"), { autoAlpha: 0, duration: 0.18 }, 0.42)
          // the drawing rises with it, tilted back, and straightens
          .fromTo(
            q("[data-reveal-window]"),
            { rotateX: 58, scale: 0.72, yPercent: 46 },
            {
              rotateX: 0,
              scale: 1,
              yPercent: 0,
              ease: "power2.out",
              duration: 0.55,
            },
            0.04,
          )
          .fromTo(
            q("[data-wire]"),
            { autoAlpha: 0 },
            { autoAlpha: 1, stagger: 0.012, duration: 0.1 },
            0.06,
          )
          // the real window develops over the drawing, top to bottom, as the rim passes
          .fromTo(
            q("[data-reveal-shot]"),
            { clipPath: "inset(0% 0% 100% 0%)" },
            {
              clipPath: "inset(0% 0% 0% 0%)",
              ease: "power1.inOut",
              duration: 0.22,
            },
            0.4,
          )
          // the drawn tablet turns solid as the screen fills, and the drawing fades
          .fromTo(
            q("[data-reveal-chassis]"),
            { autoAlpha: 0 },
            { autoAlpha: 1, duration: 0.14 },
            0.36,
          )
          .to(
            q("[data-reveal-wires], [data-reveal-outline]"),
            { autoAlpha: 0, duration: 0.12 },
            0.5,
          )
          // then it comes a little closer and holds
          .to(
            q("[data-reveal-window]"),
            { scale: 1.04, ease: "power1.inOut", duration: 0.25 },
            0.62,
          )
          .to({}, { duration: 0.12 });
      });
    },
    { scope: root },
  );

  return (
    <section
      ref={root}
      aria-label="The Volt window"
      className="relative z-10 md:pointer-events-none md:-mt-[100dvh] md:h-[340dvh] motion-reduce:md:mt-0 motion-reduce:md:h-auto"
    >
      {/* pinned stage, from md */}
      <div
        data-reveal-stage
        className="pointer-events-none sticky top-0 hidden h-dvh overflow-hidden md:block motion-reduce:md:hidden"
        style={{ visibility: "hidden", "--rise": 100 } as CSSProperties}
      >
        <div
          data-reveal-disc
          className="absolute left-1/2 top-0 h-[190dvh] w-[230vw] will-change-transform"
          style={{ transform: "translate(-50%, calc(var(--rise) * 1dvh))" }}
        >
          {/* the dark body of the horizon, with the drawing inside it */}
          <div className="absolute inset-0 overflow-hidden rounded-[50%] bg-[#070908]">
            <div
              aria-hidden
              className="absolute inset-0 rounded-[50%] bg-[radial-gradient(50%_22%_at_50%_0%,rgba(255,122,64,0.22),transparent_75%)]"
            />
          </div>
          {/* its glowing rim */}
          <div
            data-reveal-rim
            aria-hidden
            className="absolute inset-0 rounded-[50%] shadow-[0_-1px_0_0_rgba(255,214,190,0.95),0_-6px_22px_2px_rgba(255,150,96,0.8),0_-30px_90px_14px_rgba(255,104,48,0.42),0_-70px_160px_24px_rgba(255,84,30,0.14)]"
          />
        </div>

        <div
          className="absolute inset-0 flex flex-col items-center justify-center px-10 [perspective:1600px]"
          // the same ellipse as the disc (230vw x 190dvh), so nothing shows above its rim
          style={{
            clipPath:
              "ellipse(115vw 95dvh at 50% calc(var(--rise) * 1dvh + 95dvh))",
          }}
        >
          <div
            data-reveal-window
            className="relative w-[min(1240px,88vw,calc((100dvh-80px)*1.555))] origin-[50%_70%] will-change-transform"
          >
            <Tablet>
              <Wireframe />
              <img
                data-reveal-shot
                src={SHOT.src}
                alt={SHOT.alt}
                width={SHOT.width}
                height={SHOT.height}
                decoding="async"
                draggable={false}
                className="absolute inset-0 size-full select-none object-cover"
              />
            </Tablet>
          </div>
        </div>
      </div>

      {/* phones and reduced motion: the tablet, still */}
      <div className="px-4 py-16 sm:px-6 md:hidden motion-reduce:md:block motion-reduce:md:py-24">
        <div className="mx-auto max-w-[1080px]">
          <Tablet still>
            <img
              src={SHOT.src}
              alt={SHOT.alt}
              width={SHOT.width}
              height={SHOT.height}
              loading="lazy"
              decoding="async"
              className="absolute inset-0 size-full object-cover"
            />
          </Tablet>
        </div>
      </div>
    </section>
  );
}

const LINE = "border border-[#ffb08a]/70";

/**
 * A large tablet around the window. The screen is 16:10 like the screenshot; the bezel is the same
 * width on every side (2.4% of the width), so the body is 1.555:1. Its outline is what the drawing
 * shows first (`data-reveal-outline`); the metal and glass (`data-reveal-chassis`) fade in over it.
 */
function Tablet({ children, still }: { children: ReactNode; still?: boolean }) {
  return (
    <div className="relative aspect-[1.555] w-full">
      {still ? null : (
        <div
          data-reveal-outline
          aria-hidden
          className="absolute inset-0 rounded-[3.6%/5.6%] border border-[#ffb08a]/70"
        />
      )}
      <div
        data-reveal-chassis
        aria-hidden
        className="absolute inset-0 rounded-[3.6%/5.6%] bg-[linear-gradient(150deg,#5b5f65_0%,#24262a_14%,#16171a_48%,#2e3035_86%,#55585e_100%)] shadow-[0_70px_160px_-40px_rgba(0,0,0,0.95),0_0_0_1px_rgba(255,255,255,0.06)]"
        style={still ? undefined : { visibility: "hidden" }}
      >
        {/* the black glass over the bezel, inside a thin metal band */}
        <div className="absolute inset-[0.55%_0.55%_0.55%_0.55%] rounded-[3.1%/4.9%] bg-[#060607] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07),inset_0_1px_0_rgba(255,255,255,0.12)]" />
        {/* camera */}
        <div className="absolute left-1/2 top-[1.85%] aspect-square w-[0.55%] -translate-x-1/2 rounded-full bg-[#1a1d22] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" />
        {/* top buttons */}
        <div className="absolute -top-[0.45%] right-[9%] h-[0.7%] w-[5.5%] rounded-t-[3px] bg-[#3a3d42]" />
        <div className="absolute -top-[0.45%] right-[16%] h-[0.7%] w-[5.5%] rounded-t-[3px] bg-[#3a3d42]" />
      </div>
      <div className="absolute inset-[3.73%_2.4%] overflow-hidden rounded-[1.5%/2.4%] bg-[#070908]">
        {children}
      </div>
    </div>
  );
}

/** Row widths in percent (0 in the transcript is a card); the ids only key the rows. */
const SIDEBAR_ROWS = [72, 58, 80, 64, 50, 76, 60, 68, 54].map(
  (width, row) => [`side${row}`, width] as const,
);
const TRANSCRIPT_LINES = [94, 88, 97, 70, 0, 91, 84, 60].map(
  (width, row) => [`line${row}`, width] as const,
);
const TREE_ROWS = [66, 80, 52, 74, 60, 86, 48, 70].map(
  (width, row) => [`tree${row}`, width, row % 3] as const,
);

/** The Volt window as a line drawing: title bar, sidebar, transcript, composer and the right panel. */
function Wireframe() {
  return (
    <div
      data-reveal-wires
      aria-hidden
      className={cn("absolute inset-0 overflow-hidden bg-[#070908]/60")}
    >
      <div
        data-wire
        className="absolute inset-x-0 top-0 flex h-[5%] items-center gap-[0.6%] border-b border-[#ffb08a]/50 pl-[1.4%]"
      >
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            className={cn("aspect-square h-[38%] rounded-full", LINE)}
          />
        ))}
      </div>
      {/* sidebar */}
      <div className="absolute bottom-0 left-0 top-[5%] w-[19%] border-r border-[#ffb08a]/50 p-[1.2%]">
        <div data-wire className={cn("h-[4.5%] w-full rounded-[5px]", LINE)} />
        {SIDEBAR_ROWS.map(([id, width]) => (
          <div
            key={id}
            data-wire
            className="mt-[9%] h-[2%] rounded-full bg-[#ffb08a]/40"
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
      {/* transcript */}
      <div className="absolute bottom-[19%] left-[23%] right-[29%] top-[10%]">
        <div
          data-wire
          className={cn("ml-auto h-[11%] w-[62%] rounded-[8px]", LINE)}
        />
        {TRANSCRIPT_LINES.map(([id, width]) =>
          width ? (
            <div
              key={id}
              data-wire
              className="mt-[3.2%] h-[2.6%] rounded-full bg-[#ffb08a]/36"
              style={{ width: `${width}%` }}
            />
          ) : (
            <div
              key={id}
              data-wire
              className={cn("mt-[4%] h-[20%] w-full rounded-[8px]", LINE)}
            />
          ),
        )}
      </div>
      {/* composer */}
      <div
        data-wire
        className={cn(
          "absolute bottom-[4%] left-[23%] right-[29%] h-[11%] rounded-[12px]",
          LINE,
        )}
      />
      {/* right panel */}
      <div className="absolute bottom-0 right-0 top-[5%] w-[25%] border-l border-[#ffb08a]/50 p-[1.4%]">
        <div className="flex gap-[6%]">
          {[0, 1, 2].map((tab) => (
            <div
              key={tab}
              data-wire
              className={cn("h-[2.4dvh] w-[26%] rounded-[5px]", LINE)}
            />
          ))}
        </div>
        {TREE_ROWS.map(([id, width, depth]) => (
          <div
            key={id}
            data-wire
            className="mt-[10%] h-[1.6%] rounded-full bg-[#ffb08a]/36"
            style={{ width: `${width}%`, marginLeft: `${depth * 8}%` }}
          />
        ))}
      </div>
    </div>
  );
}
