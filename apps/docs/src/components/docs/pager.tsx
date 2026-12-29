"use client";
import { usePathname } from "fumadocs-core/framework";
import Link from "fumadocs-core/link";
import type * as PageTree from "fumadocs-core/page-tree";
import { useFooterItems } from "fumadocs-ui/utils/use-footer-items";
import { ArrowLeft, ArrowRight } from "lucide-react";

function trimSlash(url: string): string {
  return url.length > 1 && url.endsWith("/") ? url.slice(0, -1) : url;
}

function PagerCard({
  item,
  direction,
}: {
  item: PageTree.Item;
  direction: "previous" | "next";
}) {
  const next = direction === "next";
  return (
    <Link
      href={item.url}
      rel={next ? "next" : "prev"}
      className={next ? "docs-pager-card docs-pager-next" : "docs-pager-card"}
    >
      <span className="docs-pager-label">
        {next ? null : <ArrowLeft aria-hidden="true" />}
        {next ? "Next" : "Previous"}
        {next ? <ArrowRight aria-hidden="true" /> : null}
      </span>
      <span className="docs-pager-title">{item.name}</span>
    </Link>
  );
}

/** Previous and next page, in sidebar order. */
export function DocsPager() {
  const pages = useFooterItems();
  const pathname = trimSlash(usePathname());
  const index = pages.findIndex((page) => trimSlash(page.url) === pathname);
  if (index === -1) return null;
  const previous = pages[index - 1];
  const next = pages[index + 1];
  if (!previous && !next) return null;
  return (
    <nav aria-label="Previous and next page" className="docs-pager">
      {previous ? <PagerCard item={previous} direction="previous" /> : null}
      {next ? <PagerCard item={next} direction="next" /> : null}
    </nav>
  );
}
