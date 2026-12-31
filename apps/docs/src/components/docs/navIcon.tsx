import { icons, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "@/lib/cn";

/**
 * The docs sidebar's line icons: lucide, the set Aria Icons (icons.leularia.com) serves as
 * `aria:lucide:<name>`, drawn with a 1.3px line at 16px. Each icon has its own colour (TONE), so
 * the column reads at a glance instead of as one grey stripe.
 *
 * A page picks one with frontmatter `icon: <LucideName>` (PascalCase, e.g. GitBranch) or meta.json
 * `"icon": "aria:lucide:<kebab-name>"`. Give a new icon a colour in TONE_BY_ICON; one it doesn't
 * list gets a stable colour from its name.
 */

const TONE = {
  blue: "#3b82f6",
  sky: "#0ea5e9",
  cyan: "#06b6d4",
  teal: "#14b8a6",
  emerald: "#10b981",
  green: "#22c55e",
  lime: "#84cc16",
  amber: "#f59e0b",
  orange: "#f97316",
  red: "#ef4444",
  rose: "#f43f5e",
  pink: "#ec4899",
  fuchsia: "#d946ef",
  violet: "#8b5cf6",
  indigo: "#6366f1",
} as const;

type Tone = keyof typeof TONE;

const TONE_BY_ICON: Record<string, Tone> = {
  // Get started
  Rocket: "orange",
  Zap: "amber",
  ArrowDownToLine: "sky",
  BookOpen: "indigo",
  Library: "indigo",
  // Chats and agents
  MessagesSquare: "blue",
  MessageSquare: "blue",
  Inbox: "blue",
  UserRound: "blue",
  Mic: "red",
  AudioLines: "pink",
  Radio: "red",
  // Git
  GitBranch: "orange",
  GitPullRequest: "violet",
  GitPullRequestArrow: "violet",
  FileDiff: "emerald",
  ListChecks: "green",
  // Workspace
  PanelsTopLeft: "blue",
  LayoutDashboard: "violet",
  LayoutGrid: "indigo",
  Frame: "fuchsia",
  PenTool: "pink",
  PenLine: "pink",
  NotebookPen: "amber",
  Palette: "rose",
  Film: "rose",
  Clapperboard: "red",
  Globe: "cyan",
  Smartphone: "pink",
  Terminal: "green",
  SquareTerminal: "green",
  Code: "cyan",
  Cpu: "teal",
  Gauge: "lime",
  ChartColumn: "emerald",
  CalendarClock: "orange",
  Ticket: "rose",
  // Tools and customizing
  Wrench: "orange",
  Workflow: "fuchsia",
  Puzzle: "fuchsia",
  Plug: "teal",
  Network: "cyan",
  Blocks: "violet",
  Boxes: "amber",
  Box: "amber",
  Package: "amber",
  Settings: "indigo",
  Keyboard: "violet",
  ListOrdered: "teal",
  Link: "sky",
  Cloud: "sky",
  // Security and help
  ShieldCheck: "emerald",
  Lock: "amber",
  KeyRound: "amber",
  LifeBuoy: "red",
  CircleHelp: "sky",
  // The sidebar's own rows
  ArrowLeft: "sky",
  House: "blue",
  Sparkles: "violet",
};

const TONE_NAMES = Object.keys(TONE) as Tone[];

function toneFor(name: string): string {
  const tone = TONE_BY_ICON[name];
  if (tone) return TONE[tone];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONE[TONE_NAMES[h % TONE_NAMES.length]];
}

/** `GitBranch` or `aria:lucide:git-branch` to lucide's export name, or undefined if it has none. */
export function lucideName(icon: string): string | undefined {
  let name = icon;
  if (icon.startsWith("aria:lucide:")) {
    name = icon
      .slice("aria:lucide:".length)
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("");
  }
  return name in icons ? name : undefined;
}

export function NavIcon({
  name,
  className,
  tone = true,
}: {
  /** A lucide export name (PascalCase). */
  name: string;
  className?: string;
  /** false: draw it in the text's colour. */
  tone?: boolean;
}) {
  const Icon: LucideIcon | undefined = icons[name as keyof typeof icons];
  if (!Icon) return null;
  return (
    <Icon
      size={16}
      strokeWidth={1.3}
      absoluteStrokeWidth
      aria-hidden
      data-nav-icon={name}
      className={cn("docs-nav-glyph", className)}
      style={
        tone
          ? ({ "--docs-icon-tone": toneFor(name) } as CSSProperties)
          : undefined
      }
    />
  );
}
