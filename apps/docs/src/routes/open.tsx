import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { SiteFooter } from "@/components/landing/closing";
import { COLUMN, Guides, SectionRule } from "@/components/landing/geometry";
import { focusRing, InstallCommand } from "@/components/landing/install";
import { SiteHeader } from "@/components/landing/siteHeader";
import { cn } from "@/lib/cn";
import { sitePageMeta } from "@/lib/seo";
import { LOGIN_PAGE } from "@/lib/sitePages";
import { useSiteSession } from "@/lib/siteSession";
import { parseVoltAddress } from "@/lib/voltAddress";
import {
  appHref,
  describeTarget,
  isInAppBrowser,
  isPhone,
  OPEN_CHOICE_KEY,
  type OpenChoice,
  type OpenTarget,
  parseOpenTarget,
  readOpenChoice,
  shareUrl,
  wantsBrowser,
} from "@/lib/voltOpen";

/**
 * Opens a link to a place in Volt from apps that only send `https`: the app first, a browser as the way
 * out. The target is after the `#`, so it stays in this browser: no server and no analytics sees it.
 */
export const Route = createFileRoute("/open")({
  component: OpenPage,
  head: () => ({
    meta: [
      ...(sitePageMeta({
        title: "Open in Volt",
        description: "Opens a chat, a file or another place in Volt.",
        path: "/open",
      }) as Array<Record<string, unknown> & { title?: string }>),
      { name: "robots", content: "noindex" },
    ],
  }),
});

/** Still on this page after this long: the app did not open. */
const APP_TIMEOUT_MS = 1500;

type View =
  /** `failed`: the page is still in front after the app was tried. */
  | { kind: "app"; failed: boolean }
  | { kind: "browser" }
  | { kind: "inApp" }
  | { kind: "nothing" };

function saveChoice(choice: OpenChoice) {
  try {
    window.localStorage.setItem(OPEN_CHOICE_KEY, choice);
  } catch {
    /* storage is blocked: the choice holds for this page only */
  }
}

function savedChoice(): OpenChoice | undefined {
  try {
    return readOpenChoice(window.localStorage);
  } catch {
    return undefined;
  }
}

function OpenPage() {
  const [target, setTarget] = useState<OpenTarget>();
  // The page is prerendered without a target; until it is read, this is what most links show.
  const [view, setView] = useState<View>({ kind: "app", failed: false });
  const [attempt, setAttempt] = useState(0);
  const [remembered, setRemembered] = useState(false);

  useEffect(() => {
    const read = () => {
      const next = parseOpenTarget(window.location.hash);
      const choice = savedChoice();
      setTarget(next);
      setRemembered(choice === "browser");
      if (!next) setView({ kind: "nothing" });
      else if (wantsBrowser(window.location.search) || choice === "browser")
        setView({ kind: "browser" });
      else if (isInAppBrowser(navigator.userAgent)) setView({ kind: "inApp" });
      else {
        setView({ kind: "app", failed: false });
        setAttempt((count) => count + 1);
      }
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  // One try per link, and one per press of Try Again.
  useEffect(() => {
    if (!attempt || !target) return;
    window.location.href = appHref(
      target,
      isPhone(navigator.userAgent, navigator.maxTouchPoints),
    );
    const timer = window.setTimeout(() => {
      if (document.visibilityState === "visible")
        setView((current) =>
          current.kind === "app" ? { kind: "app", failed: true } : current,
        );
    }, APP_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [attempt, target]);

  const openInApp = () => {
    saveChoice("app");
    setRemembered(false);
    setView({ kind: "app", failed: false });
    setAttempt((count) => count + 1);
  };
  const openInBrowser = () => {
    saveChoice("browser");
    setRemembered(true);
    setView({ kind: "browser" });
  };

  return (
    <div className="home-page relative min-h-dvh overflow-x-clip bg-[#0a0d0c] font-sans text-white antialiased">
      <SiteHeader />
      <main className="relative">
        <Guides />
        <section
          className={cn(
            COLUMN,
            "relative flex min-h-[70dvh] flex-col items-center justify-center py-20 text-center",
          )}
        >
          <img
            src="/volt-icon-256.png"
            alt=""
            width={72}
            height={72}
            className="size-[72px]"
          />
          {view.kind === "app" ? (
            <Panel
              title={view.failed ? "Didn’t open?" : "Opening in Volt"}
              detail={target && describeTarget(target)}
              live
            >
              {view.failed ? (
                <Primary onClick={openInApp}>Try Again</Primary>
              ) : null}
              <Secondary onClick={openInBrowser}>Open in Browser</Secondary>
              {view.failed ? <GetVolt /> : null}
            </Panel>
          ) : view.kind === "inApp" && target ? (
            <InAppBrowser target={target} />
          ) : view.kind === "browser" ? (
            <Panel
              title="Open in your browser"
              detail={target && describeTarget(target)}
            >
              <BrowserWays />
              <p className="mt-4 w-full text-[13px] text-white/50">
                {remembered ? "This device opens Volt links here. " : null}
                <button
                  type="button"
                  onClick={openInApp}
                  className={`rounded text-white/80 underline underline-offset-4 hover:text-white ${focusRing}`}
                >
                  Open in the Volt app instead
                </button>
              </p>
            </Panel>
          ) : (
            <Panel
              title="Nothing to open"
              detail="This link doesn’t name a place in Volt. Copy it again from the chat or file."
            >
              <GetVolt />
            </Panel>
          )}
        </section>
        <SectionRule />
        <SiteFooter />
      </main>
    </div>
  );
}

function Panel({
  title,
  detail,
  live,
  children,
}: {
  title: string;
  detail?: string;
  live?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <h1
        aria-live={live ? "polite" : undefined}
        className="mt-7 text-balance text-[30px] font-semibold tracking-[-0.03em] text-white md:text-[38px]"
      >
        {title}
      </h1>
      {/* the line is there before the target is read, so nothing moves */}
      <p className="mt-3 min-h-6 max-w-[560px] break-words text-[15px] leading-6 text-white/60">
        {detail}
      </p>
      <div className="mt-7 flex w-full max-w-[560px] flex-wrap items-center justify-center gap-2.5">
        {children}
      </div>
    </>
  );
}

const BUTTON = `inline-flex h-11 items-center justify-center gap-2 rounded-[6px] px-5 text-[14px] font-medium transition-colors ${focusRing}`;
const PRIMARY = `${BUTTON} bg-white text-[#0a0d0c] hover:bg-white/85`;
const SECONDARY = `${BUTTON} border border-white/20 text-white hover:border-white/35 hover:bg-white/5`;

function Primary(props: { onClick: () => void; children: ReactNode }) {
  return <button type="button" className={PRIMARY} {...props} />;
}

function Secondary(props: { onClick: () => void; children: ReactNode }) {
  return <button type="button" className={SECONDARY} {...props} />;
}

function GetVolt() {
  return (
    <Link to="/download" className={SECONDARY}>
      Get Volt
    </Link>
  );
}

function InAppBrowser({ target }: { target: OpenTarget }) {
  const [copied, setCopied] = useState(false);
  const url = shareUrl(target);
  return (
    <Panel
      title="Open this in your browser"
      detail="This app’s own browser can’t open Volt. Copy the link and open it in Safari, Chrome or another browser."
    >
      <Primary
        onClick={() => {
          navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => undefined,
          );
        }}
      >
        <span aria-live="polite">{copied ? "Copied" : "Copy Link"}</span>
      </Primary>
      {/* clipboard access can be refused in these browsers: the link can still be selected */}
      <code className="mt-3 w-full select-all break-all text-[12px] text-white/50">
        {url}
      </code>
    </Panel>
  );
}

interface SavedVolt {
  id: string;
  name: string;
  address: string;
}

/**
 * Until a browser can reach a computer by itself, this leads to the person's own Volt addresses, or to how
 * to get one. The target isn't passed on: those pages can't open it yet.
 */
function BrowserWays() {
  const user = useSiteSession();
  const [volts, setVolts] = useState<SavedVolt[]>([]);

  useEffect(() => {
    let cancelled = false;
    const last = (): SavedVolt[] => {
      try {
        const url = parseVoltAddress(
          window.localStorage.getItem("volt.login.address") ?? "",
        );
        return url ? [{ id: url.href, name: url.host, address: url.href }] : [];
      } catch {
        return [];
      }
    };
    setVolts(last());
    if (user)
      fetch("/api/volts", { credentials: "same-origin" })
        .then((response) => (response.ok ? response.json() : { volts: [] }))
        .then((body: { volts: SavedVolt[] }) => {
          if (!cancelled && body.volts.length) setVolts(body.volts);
        })
        .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user]);

  if (volts.length)
    return (
      <ul className="w-full divide-y divide-white/[0.08] border-y border-white/[0.08] text-left">
        {volts.map((volt) => {
          const url = parseVoltAddress(volt.address);
          return url ? (
            <li key={volt.id}>
              <a
                href={url.href}
                className={`flex min-h-14 items-center gap-3 px-2 py-2 transition-colors hover:bg-white/5 ${focusRing}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium">
                    {volt.name}
                  </span>
                  <span className="block truncate text-[12px] text-white/50">
                    {url.host}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-white/60" />
              </a>
            </li>
          ) : null;
        })}
      </ul>
    );

  return (
    <div className="w-full text-left">
      <p className="mb-3 text-center text-[14px] leading-relaxed text-white/60">
        Start Volt in a browser on the computer the link is from, or go to its
        address.
      </p>
      <InstallCommand command={LOGIN_PAGE.command} />
      <div className="mt-4 flex flex-wrap justify-center gap-2.5">
        <Link to="/login" className={SECONDARY}>
          Enter Your Volt Address
        </Link>
        <Link
          to="/docs/$"
          params={{ _splat: LOGIN_PAGE.docsPath.replace("/docs/", "") }}
          className={SECONDARY}
        >
          Setup Steps
        </Link>
      </div>
    </div>
  );
}
