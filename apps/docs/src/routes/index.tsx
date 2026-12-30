import { createFileRoute } from "@tanstack/react-router";
import { useRef } from "react";
import { ComposerPrompt } from "@/components/composerPrompt";
import { DynamicText } from "@/components/dynamicText";
import { AgentFlow } from "@/components/landing/agentFlow";
import { AgentIde } from "@/components/landing/agentIde";
import { AgentShowcase } from "@/components/landing/agentShowcase";
import { ClosingCta, SiteFooter } from "@/components/landing/closing";
import { FeatureSpotlights } from "@/components/landing/featureSpotlights";
import { Guides, SectionRule } from "@/components/landing/geometry";
import { HeroGeometry } from "@/components/landing/heroGeometry";
import { DownloadButtons, InstallTabs } from "@/components/landing/install";
import { Models } from "@/components/landing/models";
import { PagePlace, PhotoPlace, PLACES } from "@/components/landing/photoPlace";
import { ProductTour } from "@/components/landing/productTour";
import { SiteHeader } from "@/components/landing/siteHeader";
import { WorkspaceScale } from "@/components/landing/workspaceScale";
import { gsap, REDUCED, SplitText, useGSAP } from "@/lib/gsap";
import { homeRouteLinks, homeRouteMeta } from "@/lib/seo";
import { downloadsLabel, latestVersion, useReleases } from "@/lib/useReleases";

export const Route = createFileRoute("/")({
  component: Home,
  head: () => ({
    // TanStack Router supports `title` and `script:ld+json` in meta; types are narrower than runtime.
    meta: [...homeRouteMeta()] as Array<
      Record<string, unknown> & { title?: string }
    >,
    links: [...homeRouteLinks()],
  }),
});

function Home() {
  const root = useRef<HTMLDivElement>(null);
  const releases = useReleases();
  const version = latestVersion(releases);
  const downloads = downloadsLabel(releases);

  // Opening sequence: the wordmark rises letter by letter, then the rest follows. The header stays still.
  useGSAP(
    () => {
      gsap.matchMedia().add(`not ${REDUCED}`, () => {
        const word = root.current?.querySelector("[data-hero-word]");
        const line = root.current?.querySelector("[data-hero-line]");
        if (!word || !line) return;
        const chars = SplitText.create(word, { type: "chars", mask: "chars" });
        const lines = SplitText.create(line, { type: "lines", mask: "lines" });
        gsap
          .timeline({
            delay: 0.3,
            defaults: { duration: 1.3, ease: "expo.out" },
          })
          .set("[data-hero='title']", { autoAlpha: 1 }, 0.1)
          .from(
            chars.chars,
            { yPercent: 110, stagger: 0.07, duration: 1.4 },
            0.15,
          )
          .from(lines.lines, { yPercent: 110 }, 0.4)
          .fromTo(
            "[data-hero='rest']",
            { autoAlpha: 0, y: 20 },
            { autoAlpha: 1, y: 0, stagger: 0.1 },
            0.6,
          );
      });
    },
    { scope: root },
  );

  return (
    <div
      ref={root}
      className="home-page relative min-h-dvh overflow-x-clip bg-[#0a0d0c] font-sans text-white antialiased"
    >
      <div
        aria-hidden
        className="scroll-progress pointer-events-none fixed inset-x-0 top-0 z-50 h-px bg-[#ff8a5a]"
      />
      <SiteHeader spacer={false} />
      <section className="home-shell relative min-h-dvh md:h-svh md:min-h-0 md:overflow-hidden">
        <img
          src="/changelog-backdrop.webp"
          alt=""
          width={1672}
          height={941}
          fetchPriority="high"
          decoding="async"
          draggable={false}
          // the same treatment as Changelog's backdrop: the photo at full strength under .hero-pixels
          className="pointer-events-none absolute inset-0 size-full select-none object-cover object-[31%_50%] md:object-center"
        />
        <div className="hero-pixels" aria-hidden />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-40 bg-gradient-to-b from-transparent to-[#0a0d0c]"
        />
        <div className="relative z-10 flex min-h-dvh flex-col md:h-svh md:min-h-0 md:overflow-hidden">
          {/* the fixed header's room */}
          <div aria-hidden className="h-16 shrink-0" />

          <div className="relative z-0 flex min-h-0 flex-1 flex-col">
            {/* The room between the header and the wordmark. The drawing is centred in it and sized from
                its height, so it never reaches either: its lines span 1.12x the box (89cqh). The
                negative margin takes in the blank line above the wordmark. */}
            {/* Below md the hero grows with its content, so the box has no height of its own to size
                from (cqh reads 0 there): phones get a plain width and room for the drawing's lines. */}
            <div className="relative z-0 -mb-8 flex min-h-[300px] flex-1 items-center justify-center md:min-h-0 md:[container-type:size]">
              {/* the glowing ring behind it (.hero-ring in app.css) */}
              <div aria-hidden className="hero-ring" />
              <div className="relative aspect-square w-[min(62vw,262px)] shrink-0 md:w-[min(75vw,49svh,680px,89cqh)]">
                <HeroGeometry />
              </div>
            </div>

            <div className="relative z-20 flex shrink-0 flex-col px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-[max(2.5rem,env(safe-area-inset-bottom))] md:px-10 md:pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:px-12">
              <div className="mx-auto w-full max-w-[1200px]">
                <div className="flex flex-col">
                  <div className="min-w-0">
                    <div data-hero="title" className="relative">
                      <h1 className="font-sans font-semibold tracking-tight">
                        <div className="h-[40px] min-h-[36px]">
                          <DynamicText />
                        </div>
                        <span
                          data-hero-word
                          className="inline-flex shrink-0 items-center font-sans text-4xl font-semibold tracking-[0.01em] text-white sm:text-5xl md:text-7xl"
                        >
                          volt
                        </span>
                        <div className="flex flex-col gap-2">
                          <span
                            data-hero-line
                            className="mt-2 block max-w-xl text-balance text-[20px] leading-tight tracking-[-0.02em] text-white md:text-[32px] md:leading-[1.15]"
                          >
                            Your agentic IDE running 24/7.
                          </span>
                        </div>
                      </h1>
                      {/* its name shares the wordmark's baseline and ends on the column's edge */}
                      <PhotoPlace
                        place={PLACES.lalibela}
                        compact
                        className="absolute top-5 -right-3 sm:top-7 md:hidden"
                      />
                    </div>

                    <div data-hero="rest">
                      <div className="mt-3 w-full text-[14px] leading-relaxed text-white md:text-[15px] md:leading-normal">
                        <p className="max-w-xl text-pretty">
                          Run Claude Code, Codex and more side by side, locally
                          or in the cloud.
                          <br className="hidden sm:block" /> Plan, build, debug,
                          design and ship with them in one workspace.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div data-hero="rest" className="mt-6 w-full min-w-0">
                  <div className="flex w-full min-w-0 items-end gap-8">
                    {/* Below md: 2 lines (curl, then platforms), 44px controls. md+: one 36px line. */}
                    <div className="flex w-full min-w-0 flex-col gap-2.5 md:w-auto md:shrink-0 md:flex-row md:items-end">
                      {/* npx (Volt in a browser) or desktop (the app's install script) */}
                      <InstallTabs
                        className="md:w-[300px] lg:w-[260px] xl:w-[300px]"
                        boxClassName="max-md:h-11 max-md:[&_button]:h-8"
                      />

                      {/* Mac + Win + Linux — single row; Mac grows, platform icons fixed size */}
                      <div className="w-full min-w-0 md:w-auto md:shrink-0">
                        <DownloadButtons />
                      </div>
                    </div>

                    {/* takes what the controls leave, and ends on the column's edge */}
                    <div className="hidden min-w-0 flex-1 justify-end lg:flex">
                      <ComposerPrompt />
                    </div>
                  </div>
                </div>

                <p
                  data-hero="rest"
                  className="mt-5 flex max-w-xl items-center gap-2 text-pretty text-[12px] leading-relaxed text-white/40 tabular-nums md:mt-4"
                >
                  <span
                    className="relative inline-flex size-1.5 shrink-0"
                    aria-hidden
                  >
                    <span className="absolute inset-0 animate-ping rounded-full bg-[#3ecf8e] opacity-60" />
                    <span className="relative size-1.5 rounded-full bg-[#3ecf8e]" />
                  </span>
                  {version ? `Public beta • Volt v${version}` : "Public beta"}
                  {downloads ? ` • ${downloads}` : null}
                </p>
              </div>
            </div>
          </div>
        </div>
        {/* From md; from lg lifted over the composer row. Phones get it beside the wordmark. The link's
            own 12px padding hangs outside the column, so the name ends on the column's edge. */}
        <PagePlace
          place={PLACES.lalibela}
          intro
          className="max-md:hidden lg:bottom-[124px] [&_a]:-mr-3"
        />
      </section>

      <ProductTour />

      <main className="relative">
        <Guides />
        <Models />
        <FeatureSpotlights />
        <AgentShowcase />
        <AgentFlow />
        <AgentIde />
        <WorkspaceScale />
        <SectionRule className="-mt-px" />
        <ClosingCta />
        <SectionRule />
        <SiteFooter />
      </main>
    </div>
  );
}
