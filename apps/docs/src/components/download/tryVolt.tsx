import { Link } from "@tanstack/react-router";
import { Check, Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { focusRing } from "@/components/landing/install";
import { cn } from "@/lib/cn";
import { useDialog } from "./useDialog";

const NEEDS_NODE = "Node.js 20 or newer";

/** The package runners that start `volt-run` without installing it. Logos from Aria Icons. */
const RUNNERS = [
  {
    id: "npx",
    logo: "/icons/pm/npm.svg",
    command: "npx volt-run",
    needs: NEEDS_NODE,
  },
  {
    id: "pnpm",
    logo: "/icons/pm/pnpm.svg",
    command: "pnpm dlx volt-run",
    needs: NEEDS_NODE,
  },
  {
    id: "bunx",
    logo: "/icons/pm/bun.svg",
    command: "bunx volt-run",
    needs: NEEDS_NODE,
  },
  {
    id: "yarn",
    logo: "/icons/pm/yarn.svg",
    command: "yarn dlx volt-run",
    // Yarn 1 has no `dlx`
    needs: "Node.js 20 and Yarn 2, or newer",
  },
] as const;

/**
 * Next to the download buttons: run Volt from npm instead, with the command in a dialog.
 * `iconOnly` shows just the npm logo and takes its whole look from `className`; `bare` keeps the
 * label but also takes its whole look from `className` (the site and docs headers).
 */
export function TryVoltButton({
  className,
  iconOnly = false,
  bare = false,
}: {
  className?: string;
  iconOnly?: boolean;
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        title={iconOnly ? "Quick Try with npm" : undefined}
        aria-label={iconOnly ? "Quick Try with npm" : undefined}
        className={cn(
          className,
          !iconOnly &&
            !bare &&
            "border border-white/25 bg-black/55 text-white transition-colors hover:border-white/45 hover:bg-black/75",
          focusRing,
        )}
      >
        <img
          src="/icons/pm/npm.svg"
          alt=""
          width={36}
          height={14}
          className={cn(
            "shrink-0",
            iconOnly
              ? "h-auto w-7 md:w-6"
              : bare
                ? "h-3 w-[31px]"
                : "h-3.5 w-9",
          )}
        />
        {iconOnly ? null : <span className="truncate">Quick Try</span>}
      </button>
      <TryVoltDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Same shell as DownloadDialog, so the two buttons side by side open the same kind of dialog. */
function TryVoltDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const { mounted, shown } = useDialog({
    open,
    onClose,
    panel,
    initialFocus: copyButton,
  });
  const [runnerId, setRunnerId] =
    useState<(typeof RUNNERS)[number]["id"]>("npx");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!mounted) return null;
  const runner = RUNNERS.find((r) => r.id === runnerId) ?? RUNNERS[0];

  async function copy() {
    try {
      await navigator.clipboard.writeText(runner.command);
      setCopied(true);
    } catch {
      /* the command stays selectable */
    }
  }

  // On body: the hero animates its blocks with transforms, which would trap a fixed overlay.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end justify-center p-0 sm:items-center sm:p-6">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close"
        onClick={onClose}
        className={cn(
          "absolute inset-0 cursor-default bg-black/60 transition-opacity duration-200 motion-reduce:transition-none",
          shown ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="try-volt-title"
        className={cn(
          "relative max-h-dvh w-full max-w-[480px] overflow-y-auto rounded-t-[14px] border border-white/10 bg-[#0c1010] text-left font-sans text-white shadow-2xl transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none sm:max-h-full sm:rounded-[12px]",
          shown ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0",
        )}
      >
        <header className="flex items-start justify-between gap-4 px-6 pt-6">
          <div className="min-w-0">
            <img
              src="/icons/pm/npm.svg"
              alt="npm"
              width={72}
              height={28}
              className="h-7 w-[72px]"
            />
            <h3
              id="try-volt-title"
              className="mt-4 text-[18px] font-semibold leading-tight sm:text-[19px] tracking-[-0.02em]"
            >
              Run Volt in your browser
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={`-mt-1.5 -mr-2 inline-grid size-9 shrink-0 place-items-center rounded-[6px] text-white/60 transition-colors hover:bg-white/8 hover:text-white ${focusRing}`}
          >
            <X className="size-5" />
          </button>
        </header>

        <p className="mx-6 mt-2 text-pretty text-[14px] leading-[1.65] text-white/60">
          Paste one command in a terminal. Volt opens in a browser tab, with the
          same agents, files, and terminals as the desktop app.
        </p>

        {/* the runners and the command they give, as one box */}
        <div className="mx-6 mt-6 overflow-hidden rounded-[8px] border border-white/10">
          <div
            role="tablist"
            aria-label="Package manager"
            className="grid grid-cols-4 divide-x divide-white/10 border-b border-white/10"
          >
            {RUNNERS.map((r) => (
              <button
                key={r.id}
                type="button"
                role="tab"
                id={`try-volt-tab-${r.id}`}
                aria-selected={r.id === runner.id}
                aria-controls="try-volt-command"
                onClick={() => {
                  setRunnerId(r.id);
                  setCopied(false);
                }}
                className={cn(
                  "group inline-flex h-11 min-w-0 items-center justify-center gap-2 text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:ring-inset",
                  r.id === runner.id
                    ? "bg-white/[0.07] text-white"
                    : "text-white/50 hover:bg-white/[0.03] hover:text-white/85",
                )}
              >
                <img
                  src={r.logo}
                  alt=""
                  width={16}
                  height={16}
                  className={cn(
                    "h-4 shrink-0 object-contain transition-opacity duration-150",
                    // npm's logo is a wordmark, 18:7
                    r.id === "npx" ? "w-7" : "w-4",
                    r.id === runner.id
                      ? "opacity-100"
                      : "opacity-55 group-hover:opacity-90",
                  )}
                />
                {r.id}
              </button>
            ))}
          </div>
          <div
            id="try-volt-command"
            role="tabpanel"
            aria-labelledby={`try-volt-tab-${runner.id}`}
            className="flex h-16 items-center gap-3 bg-black/30 px-4 font-mono text-[14px] sm:text-[15px]"
          >
            <span aria-hidden className="text-emerald-400/90 select-none">
              &gt;_
            </span>
            <code className="whitespace-nowrap font-mono text-white">
              {runner.command}
            </code>
          </div>
        </div>

        <dl className="mx-6 mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-[13px] leading-[1.55]">
          <dt className="text-white/45">Needs</dt>
          <dd className="text-white/85">{runner.needs}</dd>
          <dt className="text-white/45">Runs</dt>
          <dd className="text-pretty text-white/85">
            The Volt on this computer, or a copy it downloads once
          </dd>
          <dt className="text-white/45">Stop</dt>
          <dd className="text-white/85">Ctrl+C. Your chats are saved.</dd>
        </dl>

        <div className="mt-7 flex flex-col-reverse gap-2 border-t border-white/10 px-6 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Link
            to="/docs/$"
            params={{ _splat: "remote/web-and-phone" }}
            className={`inline-flex h-10 items-center justify-center rounded-[6px] border border-white/20 px-4 text-[13px] font-semibold text-white transition-colors hover:border-white/35 hover:bg-white/5 max-sm:w-full ${focusRing}`}
          >
            Read the guide
          </Link>
          <button
            ref={copyButton}
            type="button"
            onClick={copy}
            className={`inline-flex h-10 items-center justify-center gap-2 rounded-[6px] bg-white px-4 text-[13px] font-semibold text-black transition-opacity hover:opacity-90 max-sm:w-full sm:min-w-[148px] ${focusRing}`}
          >
            {copied ? (
              <Check className="size-4" />
            ) : (
              <Copy className="size-4" />
            )}
            <span aria-live="polite">{copied ? "Copied" : "Copy command"}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
