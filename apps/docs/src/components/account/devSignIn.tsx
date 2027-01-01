import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

/**
 * "Continue with dev": shown only when the site says it runs as a local dev server
 * (/p2p/api/config `devSignIn`), where Google cannot sign in. The server refuses it anywhere else.
 * After signing in, the page reloads (or calls `onSignedIn`).
 */
export function DevSignIn({
  className,
  onSignedIn,
}: {
  className?: string;
  onSignedIn?: () => void;
}) {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetch("/p2p/api/config", { credentials: "same-origin" })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((config) => {
        if (live && config?.devSignIn === true) setAvailable(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!available) return null;

  async function signIn() {
    setBusy(true);
    setError("");
    const response = await fetch("/p2p/api/auth/dev", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    if (!response?.ok) {
      setBusy(false);
      setError("Dev sign-in did not work. Is this the local dev server?");
      return;
    }
    if (onSignedIn) onSignedIn();
    else window.location.reload();
  }

  return (
    <div
      className={cn(
        "mt-5 border-t border-dashed border-white/15 pt-4",
        className,
      )}
    >
      <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-white/35">
        Local development
      </p>
      <button
        type="button"
        onClick={signIn}
        disabled={busy}
        aria-busy={busy}
        className="mt-2.5 inline-flex h-10 w-full items-center justify-center rounded-[6px] border border-white/20 text-[14px] font-medium text-white transition-colors hover:border-white/35 hover:bg-white/5 disabled:opacity-60"
      >
        {busy ? "Signing in…" : "Continue with dev"}
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-[13px] text-red-300/90">
          {error}
        </p>
      ) : null}
    </div>
  );
}
