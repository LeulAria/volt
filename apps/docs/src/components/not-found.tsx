import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bot,
  Boxes,
  Rocket,
} from "lucide-react";
import { DocsSearchButton, DocsTopBar } from "@/components/docs/topBar";

/** Where a lost reader most likely wanted to go. */
const QUICK_LINKS = [
  {
    splat: "get-started/quickstart",
    title: "Quickstart",
    line: "Your first agent turn in five minutes.",
    icon: Rocket,
  },
  {
    splat: "providers",
    title: "Providers",
    line: "Claude, Codex, Gemini, local models and more.",
    icon: Boxes,
  },
  {
    splat: "agents/chats",
    title: "Agents",
    line: "Chats, the composer, modes and the queue.",
    icon: Bot,
  },
  {
    splat: "",
    title: "Docs home",
    line: "Every section, from setup to reference.",
    icon: BookOpen,
  },
] as const;

/**
 * The 404: the docs' own bar and palette, a big 4·bolt·4 over a fading grid, the path that missed in
 * a little terminal, search, and the pages people usually want.
 */
export function NotFound() {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <div className="docs-shell">
      <DocsTopBar />
      <main className="nf">
        <div className="nf-grid" aria-hidden="true" />
        <div className="nf-glow" aria-hidden="true" />

        <div className="nf-inner">
          <h1 className="nf-code" aria-label="404">
            <span aria-hidden="true">4</span>
            <span className="nf-zero" aria-hidden="true">
              <span className="nf-zero-ring" />
              <img src="/volt-bolt.svg" alt="" width={360} height={552} />
            </span>
            <span aria-hidden="true">4</span>
          </h1>

          <p className="nf-eyebrow">Page not found</p>
          <h2 className="nf-title">This page took a different branch.</h2>
          <p className="nf-lead">
            It may have moved, been renamed, or never existed. Search the docs
            or pick up from one of the pages below.
          </p>

          <div
            className="nf-term"
            role="img"
            aria-label={`No page at ${pathname}`}
          >
            <div className="nf-term-bar" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            <div className="nf-term-body" aria-hidden="true">
              <p>
                <span className="nf-term-prompt">$</span> volt open{" "}
                <span className="nf-term-path">{pathname}</span>
              </p>
              <p className="nf-term-err">✗ 404 · no page at this path</p>
              <p>
                <span className="nf-term-prompt">$</span>
                <span className="nf-term-caret" />
              </p>
            </div>
          </div>

          <div className="nf-actions">
            <DocsSearchButton
              label="Search the docs"
              className="docs-search-large nf-search"
            />
            <div className="nf-buttons">
              <button
                type="button"
                className="nf-btn"
                onClick={() => router.history.back()}
              >
                <ArrowLeft aria-hidden="true" />
                Go back
              </button>
              <Link
                to="/docs/$"
                params={{ _splat: "" }}
                className="nf-btn nf-btn-primary"
              >
                Docs home
                <ArrowRight aria-hidden="true" />
              </Link>
            </div>
          </div>

          <nav className="nf-links" aria-label="Popular pages">
            {QUICK_LINKS.map(({ splat, title, line, icon: Icon }) => (
              <Link
                key={title}
                to="/docs/$"
                params={{ _splat: splat }}
                className="nf-link"
              >
                <span className="nf-link-icon">
                  <Icon aria-hidden="true" />
                </span>
                <span className="nf-link-text">
                  <span className="nf-link-title">{title}</span>
                  <span className="nf-link-line">{line}</span>
                </span>
                <ArrowRight className="nf-link-arrow" aria-hidden="true" />
              </Link>
            ))}
          </nav>
        </div>
      </main>
    </div>
  );
}
