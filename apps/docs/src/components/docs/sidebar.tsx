"use client";
import { useRouterState } from "@tanstack/react-router";
import Link from "fumadocs-core/link";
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
import type { ReactNode } from "react";
import { appVersion, docsRoute } from "@/lib/shared";
import { NavIcon } from "./navIcon";

/**
 * The docs sidebar's rows. fumadocs lays the sidebar out (scroll area, footer, the mobile drawer)
 * and calls these for each node of the page tree; the look is in app.css under "Docs sidebar"
 * (.docs-nav-*).
 *
 * A top-level folder is a section: a plain label that folds its pages. A page is a 32px row; the
 * open page has aria-current and a filled background.
 */

function trimSlash(url: string): string {
  return url.length > 1 && url.endsWith("/") ? url.slice(0, -1) : url;
}

function normalize(url: string): string {
  let path = url.split(/[?#]/)[0] ?? url;
  try {
    path = decodeURI(path);
  } catch {
    // A malformed escape: compare it as written.
  }
  return trimSlash(path);
}

function isCurrent(url: string, pathname: string): boolean {
  return normalize(url) === normalize(pathname);
}

/**
 * The address the router is on now. fumadocs' usePathname keeps answering the previous page for
 * as long as the router reports a load in progress, so the open page's row could stay unlit
 * (Fleet, after moving to it) until something else re-rendered the sidebar.
 */
function useCurrentPath(): string {
  return useRouterState({ select: (state) => state.location.pathname });
}

/** Whether the open page is this folder's index or anywhere inside it. */
function folderHolds(folder: PageTree.Folder, pathname: string): boolean {
  if (folder.index && isCurrent(folder.index.url, pathname)) return true;
  return folder.children.some((node) =>
    node.type === "page"
      ? isCurrent(node.url, pathname)
      : node.type === "folder" && folderHolds(node, pathname),
  );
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
  const pathname = useCurrentPath();
  const depth = useFolderDepth();
  const active = isCurrent(item.url, pathname);
  // The docs home is with the site links on top (DocsSidebarLinks).
  if (depth === 0 && isCurrent(item.url, docsRoute)) return null;

  return (
    <SidebarItem
      href={item.url}
      external={item.external}
      active={active}
      aria-current={active ? "page" : undefined}
      className="docs-nav-item"
      icon={<IconSlot>{item.icon}</IconSlot>}
    >
      <span className="docs-nav-label">{item.name}</span>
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
  const pathname = useCurrentPath();
  const depth = useFolderDepth();
  const inPath = folderHolds(item, pathname);

  if (depth === 0) {
    return (
      <SidebarFolder
        active={inPath}
        defaultOpen={item.defaultOpen ?? true}
        className="docs-nav-section"
      >
        <SidebarFolderTrigger className="docs-nav-heading">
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

/** Above the sections: back to the site, and the docs home. */
export function DocsSidebarLinks() {
  const onHome = isCurrent(useCurrentPath(), docsRoute);
  return (
    <div className="docs-nav-list">
      <Link href="/" className="docs-nav-item">
        <IconSlot>
          <NavIcon name="ArrowLeft" />
        </IconSlot>
        <span className="docs-nav-label">Volt home</span>
      </Link>
      <Link
        href={docsRoute}
        className="docs-nav-item"
        data-active={onHome}
        aria-current={onHome ? "page" : undefined}
      >
        <IconSlot>
          <NavIcon name="House" />
        </IconSlot>
        <span className="docs-nav-label">Docs home</span>
      </Link>
    </div>
  );
}

/** Under the footer's icon row: the version these docs describe, linked to what changed in it. */
export function DocsSidebarFooter() {
  return (
    <a href="/changelog" className="docs-nav-version">
      <span className="docs-nav-version-mark" aria-hidden="true">
        <NavIcon name="Sparkles" />
      </span>
      <span className="docs-nav-version-text">
        <span className="docs-nav-version-name">Volt {appVersion}</span>
        <span className="docs-nav-version-hint">What changed</span>
      </span>
      <NavIcon
        name="ChevronRight"
        tone={false}
        className="docs-nav-version-arrow"
      />
    </a>
  );
}
