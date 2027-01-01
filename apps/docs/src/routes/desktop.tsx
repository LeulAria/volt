import { createFileRoute } from "@tanstack/react-router";
import { CircleCheck, Laptop, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { DevSignIn } from "@/components/account/devSignIn";
import { Avatar, GoogleMark } from "@/components/landing/accountBits";
import { COLUMN, Guides } from "@/components/landing/geometry";
import { focusRing } from "@/components/landing/install";
import { PageBackdrop } from "@/components/landing/primitives";
import { SiteHeader } from "@/components/landing/siteHeader";
import { cn } from "@/lib/cn";
import {
  type SiteUser,
  signInWithGoogle,
  useSiteSession,
} from "@/lib/siteSession";

export const Route = createFileRoute("/desktop")({
  component: DesktopSignInPage,
  head: () => ({
    meta: [
      { title: "Sign in Volt on this computer · Volt" },
      { name: "robots", content: "noindex" },
    ],
  }),
});

/**
 * Volt on a computer signs in to the account here (docs/volt/p2p-getvolt.md §2): it opened
 * /p2p/api/auth/google/start, which sent the browser here with the loopback port, its state and its
 * PKCE challenge. Saying yes hands a one-time code to http://127.0.0.1:<port>/callback.
 */

interface DesktopParams {
  port: number;
  state: string;
  challenge: string;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** The same checks the server makes, so a broken link says so before anything is asked. */
function readParams(search: string): DesktopParams | undefined {
  const params = new URLSearchParams(search);
  const port = Number(params.get("port"));
  const state = params.get("state") ?? "";
  const challenge = params.get("challenge") ?? "";
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !BASE64URL.test(state) ||
    state.length < 16 ||
    state.length > 128 ||
    !BASE64URL.test(challenge) ||
    challenge.length !== 43
  )
    return undefined;
  return { port, state, challenge };
}

const CARD =
  "mx-auto w-full max-w-[440px] border border-white/[0.08] bg-[#0a0d0c] px-6 pt-7 pb-8 sm:px-8";
const TITLE = "text-[20px] font-medium tracking-[-0.02em] text-white";
const HINT = "mt-3 text-pretty text-[13.5px] leading-relaxed text-white/55";
const PRIMARY = `inline-flex h-11 flex-1 items-center justify-center gap-2.5 rounded-[6px] bg-white px-5 text-[14px] font-medium text-[#0a0d0c] transition-colors hover:bg-white/85 disabled:opacity-60 ${focusRing}`;
const SECONDARY = `inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-[6px] border border-white/20 px-5 text-[14px] font-medium text-white transition-colors hover:border-white/35 hover:bg-white/5 disabled:opacity-60 ${focusRing}`;

type Step =
  | { kind: "ask" }
  | { kind: "busy" }
  | { kind: "done" }
  | { kind: "cancelled" }
  | { kind: "error"; message: string };

function DesktopSignInPage() {
  const user = useSiteSession();
  /** `undefined` until the address is read in the browser, `null` when it is not a sign-in link. */
  const [params, setParams] = useState<DesktopParams | null | undefined>();

  useEffect(() => {
    setParams(readParams(window.location.search) ?? null);
  }, []);

  let body: ReactNode;
  if (params === undefined || user === undefined) body = <CardSkeleton />;
  else if (params === null)
    body = (
      <Notice
        icon={<TriangleAlert className="size-5 text-red-300/90" />}
        title="This sign-in link is not complete"
        text="Sign in again from Volt on your computer: it opens this page with everything it needs."
      />
    );
  else if (user === null) body = <SignedOut />;
  else body = <Confirm user={user} params={params} />;

  return (
    <div className="home-page relative min-h-dvh overflow-x-clip bg-[#0a0d0c] font-sans text-white antialiased">
      <SiteHeader />
      <main className="relative">
        <Guides />
        <div className="relative">
          <PageBackdrop src="/hero-backdrop.webp" position="50% 45%" />
          <section
            className={cn(
              COLUMN,
              "relative px-4 pt-20 pb-24 md:pt-28 md:pb-32",
            )}
          >
            {body}
          </section>
        </div>
      </main>
    </div>
  );
}

function CardSkeleton() {
  return (
    <div aria-busy="true" className={cn(CARD, "animate-pulse")}>
      <span className="sr-only">Loading</span>
      <div className="h-6 w-56 max-w-full rounded bg-white/[0.08]" />
      <div className="mt-6 flex items-center gap-3">
        <div className="size-11 rounded-full bg-white/[0.08]" />
        <div className="flex-1">
          <div className="h-4 w-32 rounded bg-white/[0.08]" />
          <div className="mt-2 h-3 w-44 rounded bg-white/[0.05]" />
        </div>
      </div>
      <div className="mt-7 h-11 rounded-[6px] bg-white/[0.06]" />
    </div>
  );
}

function Notice({
  icon,
  title,
  text,
}: {
  icon: ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className={CARD} role="status">
      {icon}
      <h1 className={cn(TITLE, "mt-3")}>{title}</h1>
      <p className={HINT}>{text}</p>
    </div>
  );
}

function SignedOut() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start() {
    setBusy(true);
    setError("");
    try {
      // Back to this same page, query and all, once Google has answered.
      await signInWithGoogle(window.location.pathname + window.location.search);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Google sign-in is not available.",
      );
      setBusy(false);
    }
  }

  return (
    <div className={CARD}>
      <Laptop className="size-5 text-white/60" />
      <h1 className={cn(TITLE, "mt-3")}>Sign in Volt on this computer</h1>
      <p className={HINT}>
        Volt on your computer asked to sign in to your getvolt.dev account.
        Continue with Google first.
      </p>
      <button
        type="button"
        onClick={start}
        disabled={busy}
        aria-busy={busy}
        className={cn(PRIMARY, "mt-6 w-full")}
      >
        <GoogleMark className="size-[18px]" />
        {busy ? "Opening Google…" : "Continue with Google"}
      </button>
      {error ? (
        <p role="alert" className="mt-3 text-[13px] text-red-300/90">
          {error}
        </p>
      ) : null}
      <DevSignIn />
    </div>
  );
}

function Confirm({ user, params }: { user: SiteUser; params: DesktopParams }) {
  const [step, setStep] = useState<Step>({ kind: "ask" });

  async function approve() {
    setStep({ kind: "busy" });
    try {
      const response = await fetch("/p2p/api/auth/desktop/approve", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const body = (await response.json().catch(() => null)) as {
        redirect?: string;
        message?: string;
      } | null;
      if (!response.ok || !body?.redirect) {
        setStep({
          kind: "error",
          message: body?.message || "Volt could not be signed in. Try again.",
        });
        return;
      }
      setStep({ kind: "done" });
      window.location.assign(body.redirect);
    } catch {
      setStep({
        kind: "error",
        message: "Could not reach getvolt.dev. Check your connection.",
      });
    }
  }

  /** Tells the computer's sign-in it was refused (RFC 8252 `error=access_denied`), so it stops waiting. */
  function cancel() {
    setStep({ kind: "cancelled" });
    const back = new URL(`http://127.0.0.1:${params.port}/callback`);
    back.search = new URLSearchParams({
      error: "access_denied",
      state: params.state,
    }).toString();
    window.location.assign(back.toString());
  }

  if (step.kind === "done")
    return (
      <Notice
        icon={<CircleCheck className="size-5 text-emerald-300/90" />}
        title="Volt is signed in"
        text="You can close this tab and go back to Volt on your computer."
      />
    );
  if (step.kind === "cancelled")
    return (
      <Notice
        icon={<Laptop className="size-5 text-white/60" />}
        title="Sign-in cancelled"
        text="Volt on this computer was not signed in. You can close this tab."
      />
    );

  const busy = step.kind === "busy";
  return (
    <div className={CARD}>
      <Laptop className="size-5 text-white/60" />
      <h1 className={cn(TITLE, "mt-3")}>Sign in Volt on this computer?</h1>
      <div className="mt-5 flex items-center gap-3">
        <Avatar user={user} className="size-11 text-[16px]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium text-white">
            {user.name || user.email}
          </p>
          <p className="truncate text-[12.5px] text-white/50">{user.email}</p>
        </div>
      </div>
      <p className={HINT}>
        Volt on this computer can then make pairing QR codes for your account
        and reach your other devices. Only say yes if you just asked Volt to
        sign in.
      </p>
      <div className="mt-6 flex gap-2.5">
        <button
          type="button"
          onClick={cancel}
          disabled={busy}
          className={SECONDARY}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={approve}
          disabled={busy}
          aria-busy={busy}
          className={PRIMARY}
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </div>
      {step.kind === "error" ? (
        <p role="alert" className="mt-3 text-[13px] text-red-300/90">
          {step.message}
        </p>
      ) : null}
    </div>
  );
}
