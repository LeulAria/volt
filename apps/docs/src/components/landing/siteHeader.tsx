import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/cn";
import { gitConfig } from "@/lib/shared";
import { useSiteSession } from "@/lib/siteSession";
import { formatStars, useGithubStars } from "@/lib/useGithubStars";
import {
  GITHUB_RELEASES_URL,
  latestVersion,
  useReleases,
} from "@/lib/useReleases";
import { Avatar } from "./accountBits";
import { focusRing, GithubMarkIcon } from "./install";
import { SiteMenu } from "./siteMenu";

const LOGIN =
  "inline-flex h-6 items-center justify-center rounded-[6px] border border-white/20 px-2.5 leading-none text-[12px] font-semibold text-white/85 transition-colors duration-150 hover:border-white/35 hover:bg-white/5 hover:text-white";
const TEXT_LINK =
  "inline-flex h-6 items-center justify-center rounded-md px-2 leading-none text-[12px] font-medium text-white/65 transition-colors duration-150 hover:text-white";

/** The Volt bolt, the beta label with the newest GitHub release, Docs / Changelog / Download / Support as text links, the Log in button (your avatar and name, linking to /account, once signed in) and the GitHub icon (its star count is in the tooltip). Below md the text links move into the menu sheet. */
export function SiteHeader({ className }: { className?: string }) {
  const version = latestVersion(useReleases());
  const stars = useGithubStars();
  const user = useSiteSession();
  return (
    <header
      className={cn(
        "relative z-20 mx-auto flex w-full max-w-[1296px] shrink-0 items-center justify-end gap-1.5 px-4 pt-4 sm:px-6 sm:pt-5 md:px-10 lg:px-12",
        className,
      )}
    >
      <Link
        to="/"
        aria-label="Volt home"
        className={`mr-auto inline-flex items-center gap-2 rounded-md ${focusRing}`}
      >
        <img
          src="/volt-bolt.svg"
          alt=""
          width={360}
          height={552}
          className="h-7 w-auto"
        />
      </Link>
      <a
        href={GITHUB_RELEASES_URL}
        target="_blank"
        rel="noreferrer"
        title="Volt releases on GitHub"
        aria-label={
          version
            ? `Public beta, version ${version}: releases on GitHub`
            : "Public beta: releases on GitHub"
        }
        className={`inline-flex h-6 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-center text-[12px] font-medium text-white/65 transition-colors duration-150 hover:text-white sm:gap-2 ${focusRing}`}
      >
        <span className="inline-flex items-center leading-none">
          Public beta
        </span>
        {version ? (
          <>
            <span
              className="inline-block h-2.5 w-px shrink-0 self-center bg-white/20"
              aria-hidden
            />
            <span className="inline-flex items-center pt-px font-mono text-[10px] font-semibold leading-none tracking-normal text-white/55">
              v{version}
            </span>
          </>
        ) : null}
      </a>
      <Link
        to="/docs/$"
        params={{ _splat: "" }}
        className={`${TEXT_LINK} max-md:hidden ${focusRing}`}
      >
        Docs
      </Link>
      <Link
        to="/changelog"
        className={`${TEXT_LINK} max-md:hidden ${focusRing}`}
      >
        Changelog
      </Link>
      <Link
        to="/download"
        className={`${TEXT_LINK} max-md:hidden ${focusRing}`}
      >
        Download
      </Link>
      <Link to="/donors" className={`${TEXT_LINK} max-md:hidden ${focusRing}`}>
        Support
      </Link>
      {user ? (
        <Link
          to="/account"
          title={`Your account: ${user.email}`}
          className={`inline-flex h-6 max-w-[160px] items-center gap-1.5 rounded-full border border-white/20 py-0 pr-2.5 pl-0.5 text-[12px] font-semibold leading-none text-white/85 transition-colors duration-150 hover:border-white/35 hover:bg-white/5 hover:text-white ${focusRing}`}
        >
          <Avatar user={user} className="size-[18px] text-[10px]" />
          <span className="truncate max-sm:hidden">
            {user.name.split(" ")[0] || user.email}
          </span>
          <span className="sm:hidden">Account</span>
        </Link>
      ) : (
        <Link
          to="/login"
          title="Log in to your Volt"
          className={`${LOGIN} ${focusRing}`}
        >
          Log in
        </Link>
      )}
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
        className={`inline-grid size-6 place-items-center rounded-md text-white/65 transition-colors duration-150 hover:text-white ${focusRing}`}
      >
        <GithubMarkIcon className="size-4" />
      </a>
      <SiteMenu version={version} stars={stars} />
    </header>
  );
}
