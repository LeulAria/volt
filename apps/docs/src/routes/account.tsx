import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowRight,
  ArrowUpRight,
  LogOut,
  Plus,
  QrCode,
  Server,
  Trash2,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { YourDevices } from "@/components/account/yourDevices";
import { Avatar } from "@/components/landing/accountBits";
import { SiteFooter } from "@/components/landing/closing";
import {
  COLUMN,
  Eyebrow,
  Guides,
  SectionRule,
} from "@/components/landing/geometry";
import { focusRing } from "@/components/landing/install";
import { HEADING_INSET } from "@/components/landing/primitives";
import { SiteHeader } from "@/components/landing/siteHeader";
import { cn } from "@/lib/cn";
import { ogImageMeta } from "@/lib/seo";
import { type SiteUser, signOut, useSiteSession } from "@/lib/siteSession";
import { parseVoltAddress } from "@/lib/voltAddress";

export const Route = createFileRoute("/account")({
  component: AccountPage,
  head: () => ({
    meta: [
      { title: "Your account · Volt" },
      { name: "robots", content: "noindex" },
      ...ogImageMeta("/account"),
    ],
  }),
});

interface SavedVolt {
  id: string;
  name: string;
  address: string;
  createdAt: number;
}

const INPUT =
  "h-10 min-w-0 rounded-[6px] border bg-white/[0.03] px-3 text-[13px] text-white outline-none transition-colors placeholder:text-white/25 focus:border-white/45";
const PRIMARY = `inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[6px] bg-white px-4 text-[13px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-60 ${focusRing}`;
const QUIET = `inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[6px] border border-white/20 px-3 text-[12px] font-semibold text-white/85 transition-colors hover:border-white/35 hover:bg-white/5 hover:text-white disabled:opacity-50 ${focusRing}`;

/** Signed in only: who you are, your saved Volt addresses, and how to connect this browser. */
function AccountPage() {
  const user = useSiteSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (user === null) void navigate({ to: "/login", replace: true });
  }, [user, navigate]);

  return (
    <div className="home-page relative min-h-dvh overflow-x-clip bg-[#0a0d0c] font-sans text-white antialiased">
      <SiteHeader />
      <main className="relative">
        <Guides />
        <section
          className={cn(COLUMN, "relative pt-20 pb-24 md:pt-28 md:pb-32")}
        >
          <div className={cn(HEADING_INSET, "max-w-[760px] pr-4 md:pr-8")}>
            <Eyebrow>Account</Eyebrow>
            {user ? <Account user={user} /> : <AccountSkeleton />}
          </div>
        </section>
        <SectionRule />
        <SiteFooter />
      </main>
    </div>
  );
}

function AccountSkeleton() {
  return (
    <div aria-busy="true" className="mt-6 animate-pulse">
      <span className="sr-only">Loading your account</span>
      <div className="flex items-center gap-4">
        <div className="size-14 rounded-full bg-white/[0.08]" />
        <div className="flex-1">
          <div className="h-7 w-52 max-w-full rounded bg-white/[0.08]" />
          <div className="mt-2.5 h-4 w-40 max-w-full rounded bg-white/[0.05]" />
        </div>
      </div>
      <div className="mt-14 h-6 w-32 rounded bg-white/[0.08]" />
      <div className="mt-5 h-[124px] rounded-[6px] border border-white/[0.08] bg-white/[0.02]" />
    </div>
  );
}

function Account({ user }: { user: SiteUser }) {
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);

  async function leave() {
    setLeaving(true);
    await signOut();
    void navigate({ to: "/login", replace: true });
  }

  return (
    <>
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Avatar user={user} className="size-14 text-[22px]" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[28px] font-medium leading-[1.1] tracking-[-0.03em] text-white sm:text-[34px]">
            {user.name || user.email}
          </h1>
          <p className="mt-1.5 truncate text-[14px] text-white/50">
            {user.email}
          </p>
        </div>
        <button
          type="button"
          onClick={leave}
          disabled={leaving}
          className={QUIET}
        >
          <LogOut className="size-3.5" />
          Sign out
        </button>
      </div>

      <YourDevices />

      <YourVolts />

      <h2 className="mt-16 text-[22px] font-medium tracking-[-0.02em] text-white">
        Connect this browser to your Volt
      </h2>
      <div className="mt-5 grid grid-cols-1 gap-px border border-white/[0.08] bg-white/[0.08] md:grid-cols-3">
        {STEPS.map((step, index) => (
          <div key={step.title} className="bg-[#0a0d0c] p-5 md:p-6">
            <p className="font-mono text-[11px] text-white/35">
              {String(index + 1).padStart(2, "0")}
            </p>
            <h3 className="mt-2 flex items-center gap-2 text-[15px] font-semibold text-white">
              {step.icon}
              {step.title}
            </h3>
            <p className="mt-2 text-pretty text-[14px] leading-[1.65] text-white/55">
              {step.body}
            </p>
          </div>
        ))}
      </div>
      <Link
        to="/docs/$"
        params={{ _splat: "remote/web-and-phone" }}
        className={`mt-6 inline-flex items-center gap-1.5 rounded-md text-[14px] text-white/60 underline underline-offset-4 transition-colors hover:text-white ${focusRing}`}
      >
        Volt on the web and your phone
        <ArrowRight className="size-3.5" />
      </Link>
    </>
  );
}

const STEPS = [
  {
    title: "Get a code",
    icon: <QrCode className="size-4 text-white/60" />,
    body: (
      <>
        In Volt on your computer, open{" "}
        <strong className="font-medium text-white/85">
          Settings &gt; Devices &gt; Add Device
        </strong>
        . It shows a code and a QR code, valid for 10 minutes.
      </>
    ),
  },
  {
    title: "Open your Volt",
    icon: <ArrowUpRight className="size-4 text-white/60" />,
    body: "Choose Open next to one of your Volts above. That takes this browser to its sign-in page.",
  },
  {
    title: "Enter the code",
    icon: <Server className="size-4 text-white/60" />,
    body: "Type the code there, or scan the QR code with the Volt phone app. The browser is then paired with your Volt.",
  },
];

function YourVolts() {
  const [volts, setVolts] = useState<SavedVolt[] | undefined>();
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState("");
  const nameId = useId();
  const addressId = useId();
  const hintId = useId();

  /** Every answer of /api/volts is the list after the change. */
  async function call(input: string, init?: RequestInit): Promise<boolean> {
    try {
      const response = await fetch(input, {
        credentials: "same-origin",
        ...init,
      });
      const body = (await response.json().catch(() => null)) as {
        volts?: SavedVolt[];
        message?: string;
      } | null;
      if (!response.ok || !body?.volts) {
        setError(body?.message || "Your Volts are not available right now.");
        return false;
      }
      setVolts(body.volts);
      setError("");
      return true;
    } catch {
      setError("Could not reach the site. Check your connection.");
      return false;
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once, when the page opens
  useEffect(() => {
    void call("/api/volts").then((ok) => {
      if (!ok) setVolts((current) => current ?? []);
    });
  }, []);

  async function add(event: FormEvent) {
    event.preventDefault();
    const url = parseVoltAddress(address);
    if (!url) {
      setInvalid(true);
      return;
    }
    setBusy(true);
    const ok = await call("/api/volts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, address: url.href }),
    });
    setBusy(false);
    if (ok) {
      setName("");
      setAddress("");
    }
  }

  async function remove(volt: SavedVolt) {
    setRemoving(volt.id);
    await call(`/api/volts?id=${encodeURIComponent(volt.id)}`, {
      method: "DELETE",
    });
    setRemoving("");
  }

  return (
    <>
      <h2 className="mt-14 text-[22px] font-medium tracking-[-0.02em] text-white">
        Your Volts
      </h2>
      <p className="mt-2 text-pretty text-[14px] leading-[1.65] text-white/55">
        The addresses of your Volts: a relay, or a Volt you run in a browser.
        Open one from any browser you sign in on.
      </p>

      {volts === undefined ? (
        <div
          aria-busy="true"
          className="mt-5 animate-pulse border border-white/[0.08]"
        >
          <span className="sr-only">Loading your Volts</span>
          {[0, 1].map((row) => (
            <div
              key={row}
              className="flex items-center gap-3 border-white/[0.08] p-4 not-first:border-t"
            >
              <div className="size-8 rounded-[6px] bg-white/[0.06]" />
              <div className="flex-1">
                <div className="h-3.5 w-32 rounded bg-white/[0.08]" />
                <div className="mt-2 h-3 w-56 max-w-full rounded bg-white/[0.05]" />
              </div>
            </div>
          ))}
        </div>
      ) : volts.length === 0 ? (
        <div className="mt-5 border border-dashed border-white/[0.14] p-6 text-center">
          <Server className="mx-auto size-5 text-white/35" />
          <p className="mt-3 text-[14px] font-medium text-white/80">
            No Volts yet
          </p>
          <p className="mt-1 text-[13px] text-white/45">
            Add the address of your relay or your Volt below.
          </p>
        </div>
      ) : (
        <ul className="mt-5 border border-white/[0.08]">
          {volts.map((volt) => (
            <li
              key={volt.id}
              className="flex items-center gap-3 border-white/[0.08] p-3 not-first:border-t sm:p-4"
            >
              <span className="inline-grid size-8 shrink-0 place-items-center rounded-[6px] border border-white/[0.1] bg-white/[0.03] text-white/60">
                <Server className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-white">
                  {volt.name}
                </p>
                <p className="truncate font-mono text-[12px] text-white/45">
                  {volt.address}
                </p>
              </div>
              <button
                type="button"
                onClick={() => remove(volt)}
                disabled={removing === volt.id}
                title={`Remove ${volt.name}`}
                aria-label={`Remove ${volt.name}`}
                className={`inline-grid size-8 shrink-0 place-items-center rounded-[6px] text-white/45 transition-colors hover:bg-white/5 hover:text-red-300 disabled:opacity-50 ${focusRing}`}
              >
                <Trash2 className="size-4" />
              </button>
              <a
                href={volt.address}
                className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-white px-3 text-[12px] font-semibold text-black transition-opacity hover:opacity-90 ${focusRing}`}
              >
                Open
                <ArrowUpRight className="size-3.5" />
              </a>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={add} noValidate className="mt-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex flex-col sm:w-[180px]">
            <label
              htmlFor={nameId}
              className="text-[13px] font-medium text-white/70"
            >
              Name
            </label>
            <input
              id={nameId}
              name="volt-name"
              autoComplete="off"
              maxLength={60}
              placeholder="Work Mac"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={cn(INPUT, "mt-2 border-white/20")}
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <label
              htmlFor={addressId}
              className="text-[13px] font-medium text-white/70"
            >
              Address
            </label>
            <input
              id={addressId}
              type="url"
              inputMode="url"
              name="volt-address"
              autoComplete="off"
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
                INPUT,
                "mt-2 font-mono",
                invalid ? "border-red-400/70" : "border-white/20",
              )}
            />
          </div>
          <button type="submit" disabled={busy} className={PRIMARY}>
            <Plus className="size-4" />
            Add
          </button>
        </div>
        <p
          id={hintId}
          role={invalid || error ? "alert" : undefined}
          className={cn(
            "mt-2.5 text-pretty text-[13px] leading-[1.6]",
            invalid || error ? "text-red-300/90" : "text-white/40",
          )}
        >
          {invalid
            ? "Enter a web address that starts with http:// or https://."
            : error ||
              "Only the name and address are saved here. Each Volt still asks for its own access code."}
        </p>
      </form>
    </>
  );
}
