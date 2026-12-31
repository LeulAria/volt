import type { CSSProperties } from "react";
import { BOX_CHAT_ICONS } from "@/lib/boxIcons";
import { cn } from "@/lib/cn";

/** Each app's brand colour, for its mark in the sidebar (a mid tone where the brand's is near black). */
const CHAT_TONE: Record<string, string> = {
  slack: "#e01e5a",
  discord: "#5865f2",
  telegram: "#26a5e4",
  whatsapp: "#25d366",
  messenger: "#0866ff",
  microsoftteams: "#6264a7",
  mastodon: "#6364ff",
  gmail: "#ea4335",
  twitch: "#9146ff",
  imessage: "#34c759",
  irc: "#64748b",
  ntfy: "#338574",
  zulip: "#6492fe",
  signal: "#3b45fd",
  rocketchat: "#f5455c",
  mattermost: "#1e6fd9",
  matrix: "#0dbd8b",
  line: "#06c755",
  googlechat: "#00ac47",
  bluesky: "#0085ff",
};

/**
 * A chat app's mark in its brand colour (CHAT_TONE). Boxicons' logo when it
 * has one (lib/boxIcons.ts, from Aria Icons' BoxIcons set); otherwise the app's mark from
 * public/icons/chat-apps/<id>.svg (Simple Icons, CC0), drawn as a mask so it takes the text colour.
 * Frontmatter `icon: chat:<id>` puts it in the docs sidebar.
 */
export function ChatAppIcon({
  id,
  className,
}: {
  id: string;
  className?: string;
}) {
  const body = BOX_CHAT_ICONS[id];
  const tone = CHAT_TONE[id];
  const toneStyle = tone ? ({ color: tone } as CSSProperties) : undefined;
  if (body) {
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className={cn("docs-chat-icon", className)}
        style={toneStyle}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static Boxicons body from boxIcons.ts
        dangerouslySetInnerHTML={{ __html: body }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn("docs-chat-icon docs-chat-icon-mask", className)}
      style={
        {
          ...toneStyle,
          "--docs-chat-mark": `url(/icons/chat-apps/${id}.svg)`,
        } as CSSProperties
      }
    />
  );
}
