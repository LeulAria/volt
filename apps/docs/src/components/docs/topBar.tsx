import { TryVoltButton } from "@/components/download/tryVolt";

("use client");

import { Link } from "@tanstack/react-router";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { ThemeSwitch } from "fumadocs-ui/layouts/shared/slots/theme-switch";
import { Search } from "lucide-react";
import {
  DISCORD_URL,
  DiscordIcon,
  GithubMarkIcon,
  REPO_URL,
} from "@/components/landing/install";
import { cn } from "@/lib/cn";
import { formatStars, useGithubStars } from "@/lib/useGithubStars";

/** The bolt and the name. White on dark, ink on light: the file is a white bolt. */
export function DocsBrand() {
  return (
    <span className="docs-brand">
      <img src="/volt-bolt.svg" alt="" width={360} height={552} />
      Volt
    </span>
  );
}

/** The phone header's title (fumadocs links it to the docs home). */
export function DocsNavTitle() {
  return (
    <>
      <DocsBrand />
      <span className="docs-brand-docs">Docs</span>
    </>
  );
}

/** A box that opens search. The same dialog as ⌘K. */
export function DocsSearchButton({
  label = "Search docs",
  className,
}: {
  label?: string;
  className?: string;
}) {
  const { enabled, hotKey, setOpenSearch } = useSearchContext();
  if (!enabled) return null;
  return (
    <button
      type="button"
      className={cn("docs-search", className)}
      onClick={() => setOpenSearch(true)}
    >
      <Search aria-hidden="true" />
      <span className="docs-search-label">{label}</span>
      <kbd>
        {hotKey.map((key) => (
          <span key={String(key.key)}>{key.display}</span>
        ))}
      </kbd>
    </button>
  );
}

/**
 * The bar across the docs from md up: the bolt back to the site, search, GitHub with its stars, the
 * theme and Download. Below md fumadocs' own bar takes over (menu and search buttons).
 */
export function DocsTopBar() {
  const stars = useGithubStars();
  return (
    <header className="docs-bar">
      <div className="docs-bar-side">
        <Link to="/" aria-label="Volt home" className="docs-bar-home">
          <DocsBrand />
        </Link>
        <Link
          to="/docs/$"
          params={{ _splat: "" }}
          className="docs-brand-docs docs-bar-link"
        >
          Docs
        </Link>
      </div>
      <div className="docs-bar-side docs-bar-end">
        <DocsSearchButton />
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noreferrer noopener"
          aria-label="Volt on Discord"
          title="Volt on Discord"
          className="docs-bar-icon"
        >
          <DiscordIcon className="size-[18px]" />
        </a>
        <a
          href={REPO_URL}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={
            stars === null
              ? "Volt on GitHub"
              : `Volt on GitHub, ${stars.toLocaleString("en-US")} ${stars === 1 ? "star" : "stars"}`
          }
          title="Volt on GitHub"
          className="docs-bar-icon"
        >
          <GithubMarkIcon className="size-[17px]" />
          {stars === null ? null : (
            <span className="tabular-nums" aria-hidden="true">
              {formatStars(stars)}
            </span>
          )}
        </a>
        <ThemeSwitch className="docs-bar-theme" />
        <TryVoltButton bare className="docs-bar-quick" />
        <Link to="/download" className="docs-bar-download">
          Download
        </Link>
      </div>
    </header>
  );
}
