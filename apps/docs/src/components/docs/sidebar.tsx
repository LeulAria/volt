"use client";
import { usePathname } from "fumadocs-core/framework";
import type * as PageTree from "fumadocs-core/page-tree";
import {
  SidebarFolder,
  SidebarFolderContent,
  SidebarFolderLink,
  SidebarFolderTrigger,
  SidebarItem,
  useFolderDepth,
} from "fumadocs-ui/components/sidebar/base";
import type { SidebarPageTreeComponents } from "fumadocs-ui/components/sidebar/page-tree";
import { useTreePath } from "fumadocs-ui/contexts/tree";
import {
  BookOpen,
  Bot,
  Cloud,
  Home,
  LayoutPanelLeft,
  type LucideIcon,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  Wrench,
} from "lucide-react";
import type { ReactNode } from "react";
import { appVersion, docsRoute } from "@/lib/shared";

/**
 * The docs sidebar's rows. fumadocs lays the sidebar out (search box, scroll area, footer, the
 * mobile drawer) and calls these for each node of the page tree; the look is in app.css under
 * "Docs sidebar" (.docs-nav-*).
 *
 * A top-level folder is a section: a small uppercase label with an icon that folds its pages.
 * A page is a 32px row; the open page has aria-current and a filled background.
 */

/** Section folder (content/docs/<folder>) → its icon. */
const SECTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  "get-started": Rocket,
  agents: Bot,
  workspace: LayoutPanelLeft,
  tools: Wrench,
  remote: Cloud,
  customize: SlidersHorizontal,
  security: ShieldCheck,
  reference: BookOpen,
};

function trimSlash(url: string): string {
  return url.length > 1 && url.endsWith("/") ? url.slice(0, -1) : url;
}

function isCurrent(url: string, pathname: string): boolean {
  return trimSlash(url) === trimSlash(pathname);
}

/** The content folder a section holds, read from its first page's address. */
function sectionFolder(folder: PageTree.Folder): string | undefined {
  const first = firstPageUrl(folder);
  if (!first?.startsWith(`${docsRoute}/`)) return undefined;
  return first.slice(docsRoute.length + 1).split("/")[0];
}

function firstPageUrl(folder: PageTree.Folder): string | undefined {
  if (folder.index) return folder.index.url;
  for (const child of folder.children) {
    if (child.type === "page") return child.url;
    if (child.type === "folder") {
      const url = firstPageUrl(child);
      if (url) return url;
    }
  }
  return undefined;
}

/** A fixed 16px slot, so labels line up whether or not a page has an icon. */
function IconSlot({ children }: { children?: ReactNode }) {
  return (
    <span className="docs-nav-icon" aria-hidden="true">
      {children}
    </span>
  );
}

function Item({ item }: { item: PageTree.Item }) {
  const pathname = usePathname();
  const depth = useFolderDepth();
  const active = isCurrent(item.url, pathname);
  const isHome = depth === 0 && isCurrent(item.url, docsRoute);

  return (
    <SidebarItem
      href={item.url}
      external={item.external}
      active={active}
      aria-current={active ? "page" : undefined}
      className={isHome ? "docs-nav-item docs-nav-home" : "docs-nav-item"}
      icon={<IconSlot>{isHome ? <Home /> : item.icon}</IconSlot>}
    >
      <span className="docs-nav-label">{isHome ? "Docs home" : item.name}</span>
    </SidebarItem>
  );
}

function Folder({
  item,
  children,
}: {
  item: PageTree.Folder;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const path = useTreePath();
  const depth = useFolderDepth();
  const inPath = path.includes(item);

  if (depth === 0) {
    const SectionIcon = SECTION_ICONS[sectionFolder(item) ?? ""];
    return (
      <SidebarFolder
        active={inPath}
        defaultOpen={item.defaultOpen ?? true}
        className="docs-nav-section"
      >
        <SidebarFolderTrigger className="docs-nav-heading">
          <IconSlot>{SectionIcon ? <SectionIcon /> : item.icon}</IconSlot>
          <span className="docs-nav-label">{item.name}</span>
        </SidebarFolderTrigger>
        <SidebarFolderContent>
          <div className="docs-nav-list">{children}</div>
        </SidebarFolderContent>
      </SidebarFolder>
    );
  }

  const indexActive = item.index ? isCurrent(item.index.url, pathname) : false;
  return (
    <SidebarFolder
      active={inPath}
      defaultOpen={item.defaultOpen}
      collapsible={item.collapsible}
      className="docs-nav-group"
    >
      {item.index ? (
        <SidebarFolderLink
          href={item.index.url}
          external={item.index.external}
          active={indexActive}
          aria-current={indexActive ? "page" : undefined}
          className="docs-nav-item"
        >
          <IconSlot>{item.icon}</IconSlot>
          <span className="docs-nav-label">{item.name}</span>
        </SidebarFolderLink>
      ) : (
        <SidebarFolderTrigger className="docs-nav-item">
          <IconSlot>{item.icon}</IconSlot>
          <span className="docs-nav-label">{item.name}</span>
        </SidebarFolderTrigger>
      )}
      <SidebarFolderContent>
        <div className="docs-nav-list docs-nav-nested">{children}</div>
      </SidebarFolderContent>
    </SidebarFolder>
  );
}

function Separator({ item }: { item: PageTree.Separator }) {
  return (
    <p className="docs-nav-separator">
      {item.icon ? <IconSlot>{item.icon}</IconSlot> : null}
      {item.name}
    </p>
  );
}

export const docsSidebarComponents: SidebarPageTreeComponents = {
  Item,
  Folder,
  Separator,
};

/** Under the footer's icon row: the version these docs describe, linked to what changed in it. */
export function DocsSidebarFooter() {
  return (
    <a href="/changelog" className="docs-nav-version">
      <Tag aria-hidden="true" />
      <span>Volt {appVersion}</span>
      <span className="docs-nav-version-hint">Changelog</span>
    </a>
  );
}
