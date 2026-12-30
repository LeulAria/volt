import { cn } from "@/lib/cn";

/** Marks drawn in black that need flipping in the dark theme. */
const MONO = new Set(["matrix", "irc"]);

/**
 * A chat app's mark from public/icons/chat-apps/<id>.svg (Simple Icons, CC0; IRC is a plain hash).
 * Frontmatter `icon: chat:<id>` puts it in the docs sidebar.
 */
export function ChatAppIcon({
  id,
  className,
}: {
  id: string;
  className?: string;
}) {
  return (
    <img
      src={`/icons/chat-apps/${id}.svg`}
      alt=""
      aria-hidden
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      className={cn(
        "docs-chat-icon",
        MONO.has(id) && "docs-chat-icon-mono",
        className,
      )}
    />
  );
}
