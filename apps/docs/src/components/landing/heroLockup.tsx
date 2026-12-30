import { useRef } from "react";
import { gsap, REDUCED, useGSAP } from "@/lib/gsap";

/** The bolt's outline from /volt-bolt.svg (viewBox 332 236 360 552). */
const BOLT =
  "M561.9,243.1 L336.4,525.2 A13,13 0 0 0 345.0,546.2 L476.0,561.9 A8,8 0 0 1 482.9,571.6 L439.2,770.0 A13,13 0 0 0 462.1,780.9 L687.6,498.8 A13,13 0 0 0 679.0,477.8 L548.0,462.1 A8,8 0 0 1 541.1,452.4 L584.8,254.0 A13,13 0 0 0 561.9,243.1 Z";

/** The bolt's fold (the lighter facet in /volt-bolt.svg), cut in dark like Cursor's arrow. */
const FOLD = "M539.2,461.0 L702.2,480.6 L462.9,662.4 Z";
const FOLD_INK = "#0b0d0f";

/** What the lockup says, in turn. */
const WORDS = [
  "volt ade",
  "agentic tasks",
  "any model",
  "agent orchestration",
  "sandboxed env",
  "24/7 automations",
];

/** Copies of the bolt behind its face, the same white, so mid-turn it reads as one solid shape. */
const LAYERS = 10;
const DEPTH_EM = 0.09;
/** The tracking every word settles to, and how wide a new word comes in before it tightens. */
const TRACK = 0.01;
const TRACK_IN = 0.08;
/** Seconds each word is held. */
const HOLD = 2.6;

/**
 * Like cursor.com's hero lockup, matched frame by frame: a white bolt with its fold cut in dark
 * (as Cursor's cube has its arrow) beside a bold lowercase word. At each change the bolt turns in
 * 3D on Cursor's timing: it tilts and the fold narrows, turns away as a plain white silhouette,
 * the fold sweeps back in from the other side, and it settles. As it turns, the next word comes in where the lockup stands, so a longer
 * word runs out to the right (left to right, never from both sides), and the lockup then glides
 * back to centre. On load it holds still a moment first. Reduced motion keeps the first word, still.
 */
export function HeroLockup() {
  const root = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      const el = root.current;
      if (!el) return;
      const q = gsap.utils.selector(el);
      const bolt = q<HTMLElement>("[data-bolt]")[0];
      const text = q<HTMLElement>("[data-word]")[0];
      if (!bolt || !text) return;

      gsap.matchMedia().add(`not ${REDUCED}`, () => {
        const tl = gsap.timeline({ repeat: -1, delay: 1.1 });
        WORDS.forEach((_, i) => {
          const next = WORDS[(i + 1) % WORDS.length];
          const at = tl.duration();
          tl
            // the bolt, timed to Cursor's 1.5 s cube turn: it tilts and the fold narrows...
            .to(
              bolt,
              {
                rotateY: 65,
                rotateX: 8,
                rotateZ: -14,
                duration: 0.4,
                ease: "power2.in",
              },
              at,
            )
            // ...turns away as a plain white silhouette...
            .to(
              bolt,
              {
                rotateY: 255,
                rotateX: 28,
                rotateZ: -6,
                duration: 0.5,
                ease: "none",
              },
              at + 0.4,
            )
            // ...the fold sweeps back in from the other side...
            .to(
              bolt,
              {
                rotateY: 350,
                rotateX: 4,
                rotateZ: 3,
                duration: 0.3,
                ease: "power2.out",
              },
              at + 0.9,
            )
            // ...and it settles into its pose
            .to(
              bolt,
              {
                rotateY: 360,
                rotateX: 0,
                rotateZ: 0,
                duration: 0.3,
                ease: "power1.out",
              },
              at + 1.2,
            )
            .set(bolt, { rotateY: 0 })
            // the next word comes in where the lockup stands, so it runs out to the right; then
            // the whole lockup glides back to centre while the letters pull in a touch
            .call(
              () => {
                const before = el.getBoundingClientRect().left;
                text.textContent = next;
                text.style.letterSpacing = `${TRACK_IN}em`;
                gsap.set(el, { x: 0 });
                const after = el.getBoundingClientRect().left;
                gsap.fromTo(
                  el,
                  { x: before - after },
                  { x: 0, duration: 1.05, ease: "power3.inOut" },
                );
                gsap.to(text, {
                  letterSpacing: `${TRACK}em`,
                  duration: 0.7,
                  ease: "power2.out",
                });
              },
              undefined,
              at + 0.42,
            )
            .to({}, { duration: HOLD });
        });

        return () => {
          tl.kill();
          gsap.killTweensOf([el, text]);
          text.textContent = WORDS[0];
          gsap.set([bolt, text, el], { clearProps: "all" });
        };
      });
    },
    { scope: root },
  );

  return (
    <div
      ref={root}
      aria-hidden
      className="flex items-center justify-center gap-[0.3em] font-sans text-[28px] font-bold leading-none text-white select-none sm:text-[44px] md:text-[clamp(48px,5.2vw,84px)]"
    >
      <div className="[perspective:600px]">
        <div
          data-bolt
          className="relative h-[0.98em] w-[0.64em] [transform-style:preserve-3d]"
        >
          {/* the body: plain white all through, so mid-turn it is one white silhouette */}
          {Array.from({ length: LAYERS }, (_, i) => (
            <svg
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed stack of identical layers
              key={i}
              aria-hidden
              role="presentation"
              viewBox="332 236 360 552"
              fill="currentColor"
              className="absolute inset-0 size-full"
              style={{
                transform: `translateZ(${-(((i + 1) / LAYERS) * DEPTH_EM).toFixed(4)}em)`,
              }}
            >
              <path d={BOLT} />
            </svg>
          ))}
          {/* the face: white with its fold cut in dark, like the arrow in Cursor's cube; it is
              hidden from behind, so the fold goes as the bolt turns away and comes back with it */}
          <svg
            aria-hidden
            role="presentation"
            viewBox="332 236 360 552"
            className="absolute inset-0 size-full [backface-visibility:hidden]"
            style={{ transform: "translateZ(0.002em)" }}
          >
            <defs>
              <clipPath id="hero-bolt-clip">
                <path d={BOLT} />
              </clipPath>
            </defs>
            <path d={BOLT} fill="currentColor" />
            <path d={FOLD} fill={FOLD_INK} clipPath="url(#hero-bolt-clip)" />
          </svg>
        </div>
      </div>

      <span
        data-word
        className="whitespace-pre"
        style={{ letterSpacing: `${TRACK}em` }}
      >
        {WORDS[0]}
      </span>
    </div>
  );
}
