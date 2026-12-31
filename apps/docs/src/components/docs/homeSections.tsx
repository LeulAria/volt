import Link from "fumadocs-core/link";
import {
  AppWindow,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  Bug,
  CalendarClock,
  Clapperboard,
  Cloud,
  Compass,
  Download,
  FolderGit2,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Globe,
  Inbox,
  Keyboard,
  LayoutDashboard,
  Library,
  LifeBuoy,
  Link2,
  ListOrdered,
  type LucideIcon,
  MessagesSquare,
  Plug,
  Puzzle,
  Rocket,
  Search,
  Send,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  SquareTerminal,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/cn";
import { HUGE_ICONS } from "@/lib/hugeIcons";
import { appVersion, gitConfig } from "@/lib/shared";
import { BrandIcon } from "./providerGrid";
import { providerById } from "./providerLogos";

/** The icons the docs home may name in MDX (`icon="Rocket"`); unknown names fall back to BookOpen. */
const ICONS: Record<string, LucideIcon> = {
  AppWindow,
  BookOpen,
  Bot,
  Bug,
  CalendarClock,
  Clapperboard,
  Cloud,
  Compass,
  Download,
  FolderGit2,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Globe,
  Inbox,
  Keyboard,
  LayoutDashboard,
  Library,
  LifeBuoy,
  Link2,
  ListOrdered,
  MessagesSquare,
  Plug,
  Puzzle,
  Rocket,
  Send,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  SquareTerminal,
  Users,
  Wrench,
};

function Icon({ name, className }: { name: string; className?: string }) {
  const Glyph = ICONS[name] ?? BookOpen;
  return <Glyph aria-hidden className={className} />;
}

/** A Hugeicons glyph from lib/hugeIcons.ts (1.5px stroke, currentColor); unknown names fall back to BookOpen. */
function HugeGlyph({ name, className }: { name: string; className?: string }) {
  const body = HUGE_ICONS[name] ?? HUGE_ICONS.BookOpen;
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={className}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static Hugeicons body from hugeIcons.ts
      dangerouslySetInnerHTML={{ __html: body }}
    />
  );
}

/* ------------------------------------------------------------------------------------------- */
/* Section cards                                                                                */
/* ------------------------------------------------------------------------------------------- */

/** The docs' sections as a 3 × 3 grid of cards (2 columns with a wide last card, 1 on a phone). */
export function SectionCards({ children }: { children: ReactNode }) {
  return (
    <div className="docs-home-cq not-prose">
      <div className="docs-sc-grid">{children}</div>
    </div>
  );
}

/**
 * One section: an icon, its title (the whole card is the link), a line on what is in it and a few
 * pages to jump straight to. `links` is a list of `[label, href]`.
 */
export function SectionCard({
  title,
  href,
  icon,
  description,
  links = [],
}: {
  title: string;
  href: string;
  icon: string;
  description: string;
  links?: readonly (readonly [string, string])[];
}) {
  return (
    <div className="docs-sc">
      <div className="docs-sc-head">
        <span className="docs-sc-icon">
          <HugeGlyph name={icon} />
        </span>
        <HugeGlyph name="ArrowUpRight" className="docs-sc-arrow" />
      </div>
      <Link
        href={href}
        className="docs-sc-title"
        {...(/^https?:/.test(href)
          ? { target: "_blank", rel: "noreferrer noopener" }
          : {})}
      >
        {title}
      </Link>
      <p className="docs-sc-text">{description}</p>
      {links.length ? (
        <ul className="docs-sc-links">
          {links.map(([label, to]) => (
            <li key={to}>
              <Link href={to}>{label}</Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------- */
/* New to Volt                                                                                  */
/* ------------------------------------------------------------------------------------------- */

/** Numbered first steps as cards joined by a line. */
export function StartSteps({ children }: { children: ReactNode }) {
  return (
    <div className="docs-home-cq not-prose">
      <ol className="docs-ss">{children}</ol>
    </div>
  );
}

export function StartStep({
  title,
  href,
  icon,
  children,
}: {
  title: string;
  href: string;
  icon: string;
  children: ReactNode;
}) {
  return (
    <li className="docs-ss-step">
      <Link href={href} className="docs-ss-card">
        <span className="docs-ss-top">
          <span className="docs-ss-num" aria-hidden />
          <span className="docs-ss-icon">
            <Icon name={icon} />
          </span>
        </span>
        <span className="docs-ss-title">
          {title}
          <ArrowRight aria-hidden className="docs-ss-arrow" />
        </span>
        <span className="docs-ss-text">{children}</span>
      </Link>
    </li>
  );
}

/* ------------------------------------------------------------------------------------------- */
/* Connect a provider                                                                           */
/* ------------------------------------------------------------------------------------------- */

/**
 * Provider guides as logo chips, one labelled row per kind (agents, API keys, local models).
 * `ids` are the provider page slugs from providerLogos.ts; `early` marks early-access ones and
 * `extra` is a last, unlinked chip ("any ACP agent").
 */
export function ProviderChips({
  title,
  icon,
  ids,
  early = [],
  extra,
}: {
  title: string;
  icon: string;
  ids: readonly string[];
  early?: readonly string[];
  extra?: string;
}) {
  return (
    <div className="docs-home-cq docs-pc-wrap not-prose">
      <div className="docs-pc">
        <p className="docs-pc-label">
          <Icon name={icon} />
          {title}
        </p>
        <ul className="docs-pc-chips">
          {ids.map((id) => {
            const p = providerById(id);
            if (!p) return null;
            return (
              <li key={id}>
                <Link href={`/docs/providers/${id}`} className="docs-pc-chip">
                  <span className="docs-pc-logo">
                    <BrandIcon id={id} className="size-[18px]" />
                  </span>
                  <span>{p.name}</span>
                  {early.includes(id) ? (
                    <span className="docs-pc-tag">Early access</span>
                  ) : null}
                </Link>
              </li>
            );
          })}
          {extra ? (
            <li>
              <span className="docs-pc-chip docs-pc-extra">{extra}</span>
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------- */
/* Popular tasks                                                                                */
/* ------------------------------------------------------------------------------------------- */

export interface PopularTask {
  /** What the reader wants to do, after "I want to". */
  task: string;
  /** The page's name. */
  page: string;
  href: string;
  icon: string;
}

/** "I want to …" rows with a filter box: type a word and only the matching tasks stay. */
export function TaskFinder({ tasks }: { tasks: readonly PopularTask[] }) {
  const [query, setQuery] = useState("");
  const inputId = useId();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length
    ? tasks.filter((t) => {
        const text = `${t.task} ${t.page}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
    : tasks;

  return (
    <div className="docs-tf docs-home-cq not-prose">
      <div className="docs-tf-search">
        <Search aria-hidden className="docs-tf-search-icon" />
        <label htmlFor={inputId} className="sr-only">
          Filter tasks
        </label>
        <input
          id={inputId}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="I want to…"
          autoComplete="off"
          spellCheck={false}
        />
        {query ? (
          <button
            type="button"
            className="docs-tf-clear"
            aria-label="Clear the filter"
            onClick={() => setQuery("")}
          >
            <X aria-hidden />
          </button>
        ) : (
          <span className="docs-tf-count">{tasks.length} tasks</span>
        )}
      </div>
      {shown.length ? (
        <ul className="docs-tf-list">
          {shown.map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="docs-tf-row">
                <span className="docs-tf-icon">
                  <Icon name={t.icon} />
                </span>
                <span className="docs-tf-copy">
                  <span className="docs-tf-task">{t.task}</span>
                  <span className="docs-tf-page">{t.page}</span>
                </span>
                <ArrowRight aria-hidden className="docs-tf-arrow" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className={cn("docs-tf-empty")}>
          No task matches “{query}”. Search the whole docs from the top of the
          page.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------- */
/* Public beta                                                                                  */
/* ------------------------------------------------------------------------------------------- */

/** Where Volt stands, as a card: the beta badge with the version, what that means, and the changelog. */
export function BetaNote({ children }: { children: ReactNode }) {
  const repo = `https://github.com/${gitConfig.user}/${gitConfig.repo}`;
  return (
    <aside className="docs-beta not-prose" aria-label="Public beta">
      <div className="docs-beta-main">
        <span className="docs-beta-badge">
          <i aria-hidden />
          Public beta · v{appVersion}
        </span>
        <div className="docs-beta-text">{children}</div>
      </div>
      <div className="docs-beta-actions">
        <Link href="/changelog" className="docs-beta-button">
          Changelog
          <ArrowRight aria-hidden />
        </Link>
        <a
          href={`${repo}/releases`}
          target="_blank"
          rel="noreferrer noopener"
          className="docs-beta-button quiet"
        >
          Releases
          <ArrowUpRight aria-hidden />
        </a>
      </div>
    </aside>
  );
}
