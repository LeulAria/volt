import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { DevSignIn } from "@/components/account/devSignIn";
import { Inline } from "@/components/inlineMarkdown";
import { Avatar, GoogleMark } from "@/components/landing/accountBits";
import { SiteFooter } from "@/components/landing/closing";
import { COLUMN, Guides, SectionRule } from "@/components/landing/geometry";
import { focusRing, InstallCommand } from "@/components/landing/install";
import { HEADING_INSET, PageBackdrop } from "@/components/landing/primitives";
import { SiteHeader } from "@/components/landing/siteHeader";
import { cn } from "@/lib/cn";
import { sitePageLinks, sitePageMeta } from "@/lib/seo";
import { LOGIN_PAGE } from "@/lib/sitePages";
import { signInWithGoogle, useSiteSession } from "@/lib/siteSession";
import { parseVoltAddress } from "@/lib/voltAddress";

export const Route = createFileRoute("/login")({
  component: LoginPage,
  head: () => ({
    meta: sitePageMeta({
      title: LOGIN_PAGE.eyebrow,
      description: LOGIN_PAGE.description,
      path: LOGIN_PAGE.path,
    }) as Array<Record<string, unknown> & { title?: string }>,
    links: sitePageLinks(LOGIN_PAGE.path),
  }),
});

/** Where the last address is kept, in this browser only. */
const STORAGE_KEY = "volt.login.address";

/** Hairline grid shared with the download and donors pages: 1px gaps over a tinted backdrop. */
const GRID =
  "grid grid-cols-1 gap-px border-y border-white/[0.08] border-x border-x-transparent bg-white/[0.08] bg-clip-padding max-md:border-x-white/[0.08] md:grid-cols-2";
const CELL =
  "flex min-w-0 flex-col bg-[#0a0d0c] px-5 pt-7 pb-8 sm:px-6 md:px-8";
const CELL_TITLE = "text-[15.5px] font-medium tracking-[-0.01em] text-white";
const HINT = "mt-4 text-pretty text-[13.5px] leading-relaxed";

/** Sign in with Google for a list of your Volts, or go straight to one Volt by its address. */
function LoginPage() {
  const [local, relay] = LOGIN_PAGE.ways;
  return (
    <div className="home-page relative min-h-dvh overflow-x-clip bg-[#0a0d0c] font-sans text-white antialiased">
      <SiteHeader />
      <main className="relative">
        <Guides />
        <div className="relative">
          <PageBackdrop src="/hero-backdrop.webp" position="50% 45%" />
          <section
            className={cn(COLUMN, "relative pt-20 pb-20 md:pt-28 md:pb-28")}
          >
            <div className={HEADING_INSET}>
              {/* phones go straight to the sign-in card; the title stays for screen readers */}
              <h1 className="text-balance text-[40px] font-medium leading-[1.02] tracking-[-0.03em] text-white max-md:sr-only sm:text-[56px] md:text-[68px]">
                {LOGIN_PAGE.title}
              </h1>
              <p className="mt-5 max-w-xl text-pretty text-[15px] leading-[1.65] text-white max-md:hidden md:text-[17px]">
                {LOGIN_PAGE.description}
              </p>
            </div>
            <div className={cn(GRID, "mt-10 md:mt-12")}>
              <GoogleSignIn />
              <AddressForm />
            </div>
          </section>
        </div>

        <SectionRule />
        <section
          aria-labelledby="no-address-title"
          className={cn(COLUMN, "relative pt-16 pb-24 md:pt-20 md:pb-32")}
        >
          <h2
            id="no-address-title"
            className={cn(
              HEADING_INSET,
              "text-[24px] font-medium tracking-[-0.025em] text-white md:text-[30px]",
            )}
          >
            No address yet?
          </h2>
          <div className={cn(GRID, "mt-10")}>
            <div className={CELL}>
              <h3 className={CELL_TITLE}>{local.title}</h3>
              <p className="mt-2 mb-6 text-pretty text-[13.5px] leading-relaxed text-white/50">
                <Inline text={local.body} />
              </p>
              <InstallCommand
                command={LOGIN_PAGE.command}
                className="mt-auto"
              />
            </div>
            <div className={CELL}>
              <h3 className={CELL_TITLE}>{relay.title}</h3>
              <p className="mt-2 text-pretty text-[13.5px] leading-relaxed text-white/50">
                <Inline text={relay.body} />
              </p>
            </div>
          </div>
          <div className={cn(HEADING_INSET, "mt-8")}>
            <Link
              to="/docs/$"
              params={{ _splat: LOGIN_PAGE.docsPath.replace("/docs/", "") }}
              className={`inline-flex items-center gap-1 rounded text-[13px] text-white/70 underline-offset-4 transition-colors hover:text-white hover:underline ${focusRing}`}
            >
              Volt on the web and your phone
              <ArrowRight className="size-3.5" />
            </Link>
          </div>
        </section>
        <SectionRule />
        <SiteFooter />
      </main>
    </div>
  );
}

/** The primary action: Google, then /account. Signed in already, it offers the account instead. */
function GoogleSignIn() {
  const user = useSiteSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("error"))
      setError("Google sign-in did not finish. Try again.");
  }, []);

  if (user)
    return (
      <div className={CELL}>
        <h2 className={CELL_TITLE}>Signed in</h2>
        <div className="mt-5 flex min-h-11 items-center gap-3">
          <Avatar user={user} className="size-9 text-[14px]" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium text-white">
              {user.name || user.email}
            </p>
            <p className="truncate text-[12px] text-white/50">{user.email}</p>
          </div>
          <Link
            to="/account"
            className={`inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-[6px] bg-white px-5 text-[14px] font-medium text-[#0a0d0c] transition-colors hover:bg-white/85 ${focusRing}`}
          >
            Your Volts
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    );

  async function start() {
    setBusy(true);
    setError("");
    try {
      await signInWithGoogle("/connect");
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
    <div className={CELL}>
      <h2 className={CELL_TITLE}>Sign in with Google</h2>
      <button
        type="button"
        onClick={start}
        disabled={busy}
        aria-busy={busy}
        className={`mt-5 inline-flex h-11 w-full shrink-0 items-center justify-center gap-2.5 rounded-[6px] bg-white px-5 text-[14px] font-medium text-[#0a0d0c] transition-colors hover:bg-white/85 disabled:opacity-60 ${focusRing}`}
      >
        <GoogleMark className="size-[18px]" />
        {busy ? "Opening Google…" : "Continue with Google"}
      </button>
      <p
        role={error ? "alert" : undefined}
        className={cn(HINT, error ? "text-red-300/90" : "text-white/50")}
      >
        {error ||
          "Keeps a list of your Volt addresses, so any browser is one click from your agents. Your code and chats stay on your own Volt."}
      </p>
      <DevSignIn
        onSignedIn={() => {
          window.location.assign("/connect");
        }}
      />
    </div>
  );
}

function AddressForm() {
  const [address, setAddress] = useState("");
  const [invalid, setInvalid] = useState(false);
  const inputId = useId();
  const hintId = useId();

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) setAddress((current) => current || saved);
    } catch {
      /* storage is blocked: nothing to restore */
    }
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const url = parseVoltAddress(address);
    if (!url) {
      setInvalid(true);
      return;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, url.href);
    } catch {
      /* storage is blocked: go anyway */
    }
    window.location.assign(url.href);
  }

  return (
    <form onSubmit={submit} noValidate className={CELL}>
      <h2 className={CELL_TITLE}>Go straight to one Volt</h2>
      {/* the heading and the example say it on screen, and the field lines up with Google's button */}
      <label htmlFor={inputId} className="sr-only">
        Your Volt address
      </label>
      <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
        <input
          id={inputId}
          type="url"
          inputMode="url"
          name="volt-address"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://your-relay.example.com"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setInvalid(false);
          }}
          aria-invalid={invalid}
          aria-describedby={hintId}
          className={cn(
            // 16px on phones, so iOS doesn't zoom into the field
            "h-11 w-full min-w-0 shrink-0 rounded-[6px] border bg-transparent px-3.5 text-[16px] text-white outline-none transition-colors placeholder:text-white/35 focus:border-white/45 sm:flex-1 sm:shrink sm:text-[13px]",
            invalid ? "border-red-400/70" : "border-white/15",
          )}
        />
        <button
          type="submit"
          className={`inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-[6px] border border-white/20 px-5 text-[14px] font-medium text-white transition-colors hover:border-white/35 hover:bg-white/5 sm:w-auto ${focusRing}`}
        >
          Continue
          <ArrowRight className="size-4" />
        </button>
      </div>
      <p
        id={hintId}
        role={invalid ? "alert" : undefined}
        className={cn(HINT, invalid ? "text-red-300/90" : "text-white/50")}
      >
        {invalid
          ? "Enter a web address that starts with http:// or https://."
          : `Use ${LOGIN_PAGE.localAddress} for Volt on this computer. It asks for your access code, and the address is saved in this browser only.`}
      </p>
    </form>
  );
}
