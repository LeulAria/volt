import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { gitConfig } from "@/lib/shared";
import { useSiteSession } from "@/lib/siteSession";
import { formatStars, useGithubStars } from "@/lib/useGithubStars";
import { latestVersion, useReleases } from "@/lib/useReleases";
import { Avatar } from "./accountBits";
import { focusRing, GithubMarkIcon } from "./install";
import { SiteMenu } from "./siteMenu";

const NAV_LINK = `rounded-md text-[15px] text-white/75 transition-colors duration-150 hover:text-white aria-[current=page]:text-white ${focusRing}`;
/** The filled pill: Download on wide screens, Log in on a phone, which cannot run the download. */
const PILL = `inline-flex h-9 items-center rounded-full bg-white px-[18px] text-[14.5px] font-medium text-[#0a0d0c] transition-colors duration-150 hover:bg-white/85 ${focusRing}`;
/** Log in: the square-cornered button the rest of the site uses (6px, like Download and the sign-in page). */
const LOGIN_BUTTON = `inline-flex h-9 items-center rounded-[6px] bg-white px-4 text-[14.5px] font-medium text-[#0a0d0c] transition-colors duration-150 hover:bg-white/85 ${focusRing}`;

/** True once the page has moved, when the bar needs its own background. */
function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const read = () => setScrolled(window.scrollY > 8);
    read();
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, []);
  return scrolled;
}

/**
 * The bar across the top of every page: the bolt and the name, then the pages, with GitHub (its star
 * count is in the tooltip), Log in (your avatar and name once signed in) and Download on the right.
 * It stays while the page scrolls, clear over the opening photo and dark glass after. Below md the
 * pages move into the menu sheet. `spacer` keeps its 64px in the flow.
 */
export function SiteHeader({ spacer = true }: { spacer?: boolean }) {
  const version = latestVersion(useReleases());
  const stars = useGithubStars();
  const user = useSiteSession();
  const scrolled = useScrolled();
  return (
    <>
      <header className="fixed inset-x-0 top-0 z-40">
        <div
          aria-hidden
          className={cn(
            "absolute inset-0 border-b border-white/[0.08] bg-[#0a0d0c]/75 backdrop-blur-xl transition-opacity duration-200 motion-reduce:transition-none",
            scrolled ? "opacity-100" : "opacity-0",
          )}
        />
        <div className="relative mx-auto flex h-16 w-full max-w-[1296px] items-center justify-between gap-4 px-4 sm:px-6 md:px-10 lg:px-12">
          <div className="flex min-w-0 items-center gap-9 lg:gap-12">
            <Link
              to="/"
              aria-label="Volt home"
              className={`inline-flex shrink-0 items-center gap-2.5 rounded-md text-[19px] font-semibold tracking-[-0.03em] text-white ${focusRing}`}
            >
              <img
                src="/volt-bolt.svg"
                alt=""
                width={360}
                height={552}
                className="h-6 w-auto"
              />
              Volt
            </Link>
            <nav
              aria-label="Site"
              className="flex items-center gap-6 max-md:hidden lg:gap-8"
            >
              {/* a section of the home page, so never the current page itself */}
              <Link
                to="/"
                hash="features"
                activeOptions={{ exact: true, includeHash: true }}
                className={NAV_LINK}
              >
                Features
              </Link>
              <Link to="/docs/$" params={{ _splat: "" }} className={NAV_LINK}>
                Docs
              </Link>
              <Link to="/changelog" className={NAV_LINK}>
                Changelog
              </Link>
              <Link to="/donors" className={NAV_LINK}>
                Support
              </Link>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2 md:gap-5">
            <a
              href={`https://github.com/${gitConfig.user}/${gitConfig.repo}`}
              target="_blank"
              rel="noreferrer"
              title={
                stars === null
                  ? "Volt on GitHub"
                  : `Volt on GitHub · ${formatStars(stars)} ${stars === 1 ? "star" : "stars"}`
              }
              aria-label={
                stars === null
                  ? "Volt on GitHub"
                  : `Volt on GitHub, ${stars.toLocaleString("en-US")} stars`
              }
              className={`inline-flex h-9 items-center gap-2 rounded-full text-[15px] text-white/75 transition-colors duration-150 hover:text-white max-md:hidden ${focusRing}`}
            >
              <GithubMarkIcon className="size-[19px] shrink-0" />
              {stars === null ? null : (
                <span className="tabular-nums" aria-hidden>
                  {formatStars(stars)}
                </span>
              )}
            </a>
            {user ? (
              <Link
                to="/account"
                title={`Your account: ${user.email}`}
                className={`inline-flex max-w-[180px] items-center gap-2 rounded-full text-[15px] text-white/85 transition-colors duration-150 hover:text-white ${focusRing}`}
              >
                <Avatar user={user} className="size-7 text-[12px]" />
                <span className="truncate max-sm:hidden">
                  {user.name.split(" ")[0] || user.email}
                </span>
                <span className="sr-only sm:hidden">Account</span>
              </Link>
            ) : (
              <>
                <Link to="/login" className={`${NAV_LINK} max-md:hidden`}>
                  Log in
                </Link>
                <Link to="/login" className={`${LOGIN_BUTTON} md:hidden`}>
                  Log in
                </Link>
              </>
            )}
            <Link to="/download" className={`${PILL} max-md:hidden`}>
              Download
            </Link>
            <SiteMenu version={version} stars={stars} />
          </div>
        </div>
      </header>
      {spacer ? <div aria-hidden className="h-16" /> : null}
    </>
  );
}
