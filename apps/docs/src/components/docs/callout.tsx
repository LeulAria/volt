import {
  CircleAlert,
  CircleCheck,
  Info,
  Lightbulb,
  TriangleAlert,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

type CalloutKind = "info" | "tip" | "warning" | "error" | "success";

const KINDS: Record<
  CalloutKind,
  { label: string; icon: typeof Info; tone: string }
> = {
  info: { label: "Note", icon: Info, tone: "docs-callout-info" },
  tip: { label: "Tip", icon: Lightbulb, tone: "docs-callout-tip" },
  warning: {
    label: "Important",
    icon: TriangleAlert,
    tone: "docs-callout-warning",
  },
  error: { label: "Caution", icon: CircleAlert, tone: "docs-callout-error" },
  success: { label: "Done", icon: CircleCheck, tone: "docs-callout-success" },
};

function kindOf(type: string | undefined): CalloutKind {
  if (type === "warn" || type === "warning") return "warning";
  if (type === "error" || type === "danger") return "error";
  if (type === "tip" || type === "idea") return "tip";
  if (type === "success") return "success";
  return "info";
}

export interface CalloutProps
  extends Omit<ComponentProps<"div">, "title" | "children"> {
  /** `info` (default), `tip`, `warn`, `error` or `success`. */
  type?: string;
  title?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
}

/**
 * A note, tip, warning or caution: a tinted box with the kind's icon beside its title. With no title,
 * the icon sits beside the text.
 */
export function Callout({
  type,
  title,
  icon,
  children,
  className,
  ...props
}: CalloutProps) {
  const kind = KINDS[kindOf(type)];
  const Icon = kind.icon;
  return (
    <div
      role="note"
      aria-label={typeof title === "string" ? title : kind.label}
      className={cn("docs-callout", kind.tone, className)}
      {...props}
    >
      <span className="docs-callout-icon" aria-hidden="true">
        {icon ?? <Icon />}
      </span>
      <div className="docs-callout-body">
        {title ? <p className="docs-callout-title">{title}</p> : null}
        <div className="docs-callout-text prose-no-margin">{children}</div>
      </div>
    </div>
  );
}
