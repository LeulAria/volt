import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/cn";
import {
  PROVIDERS,
  type ProviderGroup,
  type ProviderLogo,
  providerById,
} from "./providerLogos";

/** A provider's mark, inline so mono marks take the text colour in both themes. */
export function BrandIcon({
  id,
  className,
}: {
  id: string;
  className?: string;
}) {
  const p = providerById(id);
  if (!p) return null;
  return <BrandSvg p={p} className={className} />;
}

function BrandSvg({ p, className }: { p: ProviderLogo; className?: string }) {
  return (
    <svg
      viewBox={p.viewBox}
      aria-hidden
      className={cn("shrink-0", className)}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static, trusted marks from providerLogos.ts
      dangerouslySetInnerHTML={{ __html: p.svg }}
    />
  );
}

/**
 * The provider pages as a grid of marks (Synara-style): name and how Volt reaches each one, linking to
 * its guide. `group` picks coding agents or API and local models.
 */
export function ProviderGrid({ group }: { group: ProviderGroup }) {
  const items = PROVIDERS.filter((p) => p.group === group);
  return (
    <div className="docs-provider-grid not-prose">
      {items.map((p) => (
        <Link
          key={p.id}
          to="/docs/$"
          params={{ _splat: `providers/${p.id}` }}
          className="docs-provider-cell"
        >
          <BrandSvg p={p} className="mb-[0.85rem] size-9" />
          <span className="docs-provider-name">{p.name}</span>
          <span className="docs-provider-via">{p.via}</span>
        </Link>
      ))}
    </div>
  );
}
