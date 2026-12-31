import { ImageZoom } from "fumadocs-ui/components/image-zoom";
import shots from "@/lib/docShots.json";

const SIZES: Record<string, readonly number[]> = shots;
const MAX_HEIGHT = 620;

/**
 * A real screenshot of Volt in a docs page, in a quiet frame with an optional caption. Shots live in
 * public/docs/shots/<section>/<name>.webp and are listed in src/lib/docShots.json
 * (scripts/shots/manifest.mjs). A src that is not listed renders nothing, so a page can name a shot
 * before it exists. See .claude/skills/volt-docs-sync for how shots are taken.
 */
export function Screenshot({
  src,
  alt,
  caption,
}: {
  src: string;
  alt: string;
  caption?: string;
}) {
  const size = SIZES[src];
  if (!size) return null;
  return (
    <figure className="docs-shot not-prose">
      {/* Not a link to the file: the build's prerender crawler follows links, fetches the image as a
          page and overwrites the static file with a text copy (the live images broke that way). */}
      {/* The frame's width comes from the shot's known size, not the image's intrinsic size: with
          fit-content a lazy image that had not loaded yet laid out at a fraction of the column. A tall
          crop (a menu, a panel) is capped at MAX_HEIGHT so it stays a readable size. A click opens it
          at full size over the page; another click, Esc or a scroll closes it. */}
      <div
        className="docs-shot-frame"
        style={{
          width: `min(100%, ${Math.round((MAX_HEIGHT * size[0]) / size[1])}px)`,
        }}
      >
        <ImageZoom src={src} alt={alt}>
          <img
            src={src}
            alt={alt}
            width={size[0]}
            height={size[1]}
            loading="lazy"
            decoding="async"
          />
        </ImageZoom>
      </div>
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}
