import Link from "fumadocs-core/link";
import type { ReactNode } from "react";
import { DocsSearchButton } from "@/components/docs/topBar";
import { BrandIcon } from "@/components/landing/brandIcons";
import { appVersion } from "@/lib/shared";

/** Pages people open most, under the search box. */
const SHORTCUTS: readonly { label: string; href: string }[] = [
  { label: "Quickstart", href: "/docs/get-started/quickstart" },
  { label: "Chats", href: "/docs/agents/chats" },
  { label: "Git worktrees", href: "/docs/agents/worktrees-and-run-groups" },
  { label: "Cloud machines", href: "/docs/remote/cloud-machines" },
  { label: "MCP servers", href: "/docs/customize/mcp-servers" },
  {
    label: "Keyboard shortcuts",
    href: "/docs/get-started/keyboard-shortcuts",
  },
  { label: "Troubleshooting", href: "/docs/reference/troubleshooting" },
];

function InstallDrawing() {
  return (
    <div className="docs-draw-window">
      <span className="docs-draw-dots">
        <i />
        <i />
        <i />
      </span>
      <span className="docs-draw-file">Volt {appVersion}</span>
      <span className="docs-draw-progress">
        <i />
      </span>
      <span className="docs-draw-button">Open Volt</span>
    </div>
  );
}

function AgentsDrawing() {
  return (
    <div className="docs-draw-agents">
      <span>
        <BrandIcon id="codex" size={26} />
      </span>
      <span>
        <BrandIcon id="claude" size={32} />
      </span>
      <span>
        <BrandIcon id="opencode" size={26} />
      </span>
    </div>
  );
}

function ParallelDrawing() {
  return (
    <div className="docs-draw-rows">
      <span>
        Fix login redirect<b>+42</b>
      </span>
      <span>
        Add billing webhooks<b>+118</b>
      </span>
      <span>
        Remove the old client<b className="docs-draw-minus">−96</b>
      </span>
    </div>
  );
}

const PATHS: readonly {
  eyebrow: string;
  title: string;
  text: string;
  link: string;
  href: string;
  drawing: ReactNode;
}[] = [
  {
    eyebrow: "Path 01",
    title: "Install and run your first chat",
    text: "Download Volt, open a project, send a prompt and review the diff.",
    link: "Quickstart",
    href: "/docs/get-started/quickstart",
    drawing: <InstallDrawing />,
  },
  {
    eyebrow: "Path 02",
    title: "Connect your agents",
    text: "Sign in to Claude Code, Codex or any supported agent with your own account.",
    link: "Models and providers",
    href: "/docs/agents/models-and-providers",
    drawing: <AgentsDrawing />,
  },
  {
    eyebrow: "Path 03",
    title: "Run agents in parallel",
    text: "Give each chat its own Git worktree, so agents never overwrite each other.",
    link: "Worktrees and run groups",
    href: "/docs/agents/worktrees-and-run-groups",
    drawing: <ParallelDrawing />,
  },
];

/** The top of /docs: what the docs are for, search, and three ways in. The page's own text follows. */
export function DocsHomeIntro() {
  return (
    <>
      <section className="docs-home-hero">
        <div className="docs-home-copy">
          <p className="docs-eyebrow">Documentation</p>
          <h1>
            <span>Learn Volt.</span>{" "}
            <span className="docs-home-muted">
              Install it, connect your agents, ship in parallel.
            </span>
          </h1>
          <p className="docs-home-lead">
            Volt puts your coding agents, your code, Git, a browser and a
            terminal in one window. These docs cover version {appVersion}.
          </p>
          <DocsSearchButton
            label="Search the docs"
            className="docs-search-large"
          />
          <ul className="docs-home-chips">
            {SHORTCUTS.map((shortcut) => (
              <li key={shortcut.href}>
                <Link href={shortcut.href}>{shortcut.label}</Link>
              </li>
            ))}
          </ul>
        </div>
        <div className="docs-home-stage" aria-hidden="true">
          <img
            src="/showcase/volt-window-sidebar.webp"
            alt=""
            width={1500}
            height={1241}
          />
        </div>
      </section>

      <section aria-labelledby="docs-paths">
        <h2 id="docs-paths" className="docs-home-heading">
          <span>Three ways in.</span>{" "}
          <span className="docs-home-muted">
            Pick the one that matches where you are today.
          </span>
        </h2>
        <div className="docs-paths">
          {PATHS.map((path) => (
            <Link key={path.href} href={path.href} className="docs-path">
              <span className="docs-path-stage" aria-hidden="true">
                {path.drawing}
              </span>
              <span className="docs-eyebrow">{path.eyebrow}</span>
              <span className="docs-path-title">{path.title}</span>
              <span className="docs-path-text">{path.text}</span>
              <span className="docs-path-link">
                {path.link} <span aria-hidden="true">›</span>
              </span>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
