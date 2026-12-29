import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { Inline } from "@/components/inlineMarkdown";
import { Avatar, GoogleMark } from "@/components/landing/accountBits";
import { SiteFooter } from "@/components/landing/closing";
import { COLUMN, Guides, SectionRule } from "@/components/landing/geometry";
import { focusRing, InstallCommand } from "@/components/landing/install";
import { PageBackdrop } from "@/components/landing/primitives";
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

/** Sign in with Google for a list of your Volts, or go straight to one Volt by its address. */
function LoginPage() {
  const [local, relay] = LOGIN_PAGE.ways;
  return (
    <div className="home-page relative min-h-dvh overflow-x-clip bg-[#0a0d0c] font-sans text-white antialiased">
      <SiteHeader />
      <main className="relative">
        <Guides />
        <div className="relative">
          <PageBackdrop
            src="/hero-backdrop.webp"
            position="50% 45%"
            dim={0.55}
          />
          <section
            className={cn(
              COLUMN,
              "relative flex justify-center pt-12 pb-20 md:pt-20 md:pb-28",
            )}
          >
            <div className="w-full max-w-[440px] rounded-[24px] border border-white/[0.12] bg-[#0b0e0d]/90 p-6 shadow-[0_40px_120px_-30px_rgba(0,0,0,0.9)] backdrop-blur-xl sm:p-9">
              <img
                src="/volt-bolt.svg"
                alt=""
                width={360}
                height={552}
                className="mx-auto h-11 w-auto"
              />
              <h1 className="mt-5 text-balance text-center text-[28px] font-semibold leading-[1.1] tracking-[-0.03em] text-white sm:text-[32px]">
                {LOGIN_PAGE.title}
              </h1>
              <p className="mt-3 text-balance text-center text-[15px] leading-[1.6] text-white/60">
                {LOGIN_PAGE.description}
              </p>

              <GoogleSignIn />

              <div
                className="mt-7 flex items-center gap-3 text-[12.5px] text-white/45"
                aria-hidden
              >
                <span className="h-px flex-1 bg-white/[0.1]" />
                or go straight to one Volt
                <span className="h-px flex-1 bg-white/[0.1]" />
              </div>

              <AddressForm />
            </div>
          </section>
        </div>

        <section className={cn(COLUMN, "relative pt-4 pb-24 md:pb-32")}>
          <div className="mx-auto max-w-[880px]">
            <h2 className="text-center text-[26px] font-semibold tracking-[-0.025em] text-white md:text-[32px]">
              No address yet?
            </h2>
            <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-col rounded-[20px] border border-white/[0.08] bg-[#101312] p-6">
                <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-white">
                  {local.title}
                </h3>
                <p className="mt-2 mb-5 text-pretty text-[14.5px] leading-[1.6] text-white/55">
                  <Inline text={local.body} />
                </p>
                <InstallCommand
                  command={LOGIN_PAGE.command}
                  className="mt-auto"
                />
              </div>
              <div className="flex flex-col rounded-[20px] border border-white/[0.08] bg-[#101312] p-6">
                <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-white">
                  {relay.title}
                </h3>
                <p className="mt-2 text-pretty text-[14.5px] leading-[1.6] text-white/55">
                  <Inline text={relay.body} />
                </p>
              </div>
            </div>
            <div className="mt-8 text-center">
              <Link
                to="/docs/$"
                params={{ _splat: LOGIN_PAGE.docsPath.replace("/docs/", "") }}
                className={`inline-flex items-center gap-1.5 rounded-md text-[14.5px] text-white/60 transition-colors hover:text-white ${focusRing}`}
              >
                Volt on the web and your phone
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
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
      <div className="mt-7 flex items-center gap-3 rounded-[14px] border border-white/[0.12] bg-white/[0.03] p-3">
        <Avatar user={user} className="size-9 text-[14px]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium text-white">
            {user.name || user.email}
          </p>
          <p className="truncate text-[12px] text-white/45">{user.email}</p>
        </div>
        <Link
          to="/account"
          className={`inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-white px-4 text-[13px] font-semibold text-black transition-opacity hover:opacity-90 ${focusRing}`}
        >
          Your Volts
          <ArrowRight className="size-4" />
        </Link>
      </div>
    );

  async function start() {
    setBusy(true);
    setError("");
    try {
      await signInWithGoogle("/account");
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
    <div className="mt-7">
      <button
        type="button"
        onClick={start}
        disabled={busy}
        aria-busy={busy}
        className={`inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full bg-white px-5 text-[15px] font-medium text-[#0a0d0c] transition-colors hover:bg-white/85 disabled:opacity-60 ${focusRing}`}
      >
        <GoogleMark className="size-[18px]" />
        {busy ? "Opening Google…" : "Continue with Google"}
      </button>
      <p
        role={error ? "alert" : undefined}
        className={cn(
          "mt-3 text-balance text-center text-[13px] leading-[1.55]",
          error ? "text-red-300/90" : "text-white/50",
        )}
      >
        {error ||
          "Keeps a list of your Volt addresses, so any browser is one click from your agents. Your code and chats stay on your own Volt."}
      </p>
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
    <form onSubmit={submit} noValidate className="mt-6">
      <label
        htmlFor={inputId}
        className="block text-[13px] font-medium text-white/70"
      >
        Your Volt address
      </label>
      <div className="mt-2 flex flex-col gap-2.5">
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
            "h-12 w-full min-w-0 rounded-[14px] border bg-white/[0.04] px-4 font-mono text-[16px] sm:text-[13.5px] text-white outline-none transition-colors placeholder:text-white/35 focus:border-white/45",
            invalid ? "border-red-400/70" : "border-white/15",
          )}
        />
        <button
          type="submit"
          className={`inline-flex h-12 w-full items-center justify-center gap-2 rounded-full border border-white/20 px-5 text-[15px] font-medium text-white transition-colors hover:border-white/35 hover:bg-white/5 ${focusRing}`}
        >
          Continue
          <ArrowRight className="size-4" />
        </button>
      </div>
      <p
        id={hintId}
        role={invalid ? "alert" : undefined}
        className={cn(
          "mt-3 text-pretty text-[13px] leading-[1.55]",
          invalid ? "text-red-300/90" : "text-white/50",
        )}
      >
        {invalid
          ? "Enter a web address that starts with http:// or https://."
          : `Use ${LOGIN_PAGE.localAddress} for Volt on this computer. It asks for your access code, and the address is saved in this browser only.`}
      </p>
    </form>
  );
}
