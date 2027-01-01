import {
  ArrowRight,
  CameraOff,
  Globe,
  Laptop,
  MonitorSmartphone,
  Play,
  ScanQrCode,
  Smartphone,
  Tablet,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { focusRing } from "@/components/landing/install";
import { cn } from "@/lib/cn";

/**
 * The account's Volt over P2P devices (docs/volt/p2p-getvolt.md): computers that signed in from
 * Volt, and the browsers and phones paired with them. A computer opens from here in the connect
 * page (`/connect#d=<id>`); any device can be removed. Scan QR reads a computer's pairing code.
 */

interface Device {
  id: string;
  name: string;
  kind: "desktop" | "browser" | "phone" | "tablet" | string;
  platform?: string;
  createdAt: number;
  lastSeenAt?: number;
  online: boolean;
  revokedAt?: number;
}

const PRIMARY_SMALL = `inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-white px-3 text-[12px] font-semibold text-black transition-opacity hover:opacity-90 ${focusRing}`;
const QUIET = `inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[6px] border border-white/20 px-3 text-[12px] font-semibold text-white/85 transition-colors hover:border-white/35 hover:bg-white/5 hover:text-white disabled:opacity-50 ${focusRing}`;
const INPUT =
  "h-10 min-w-0 rounded-[6px] border border-white/20 bg-white/[0.03] px-3 text-[13px] text-white outline-none transition-colors placeholder:text-white/25 focus:border-white/45";

const KIND_LABEL: Record<string, string> = {
  desktop: "Computer",
  browser: "Browser",
  phone: "Phone",
  tablet: "Tablet",
};

function KindIcon({ kind }: { kind: string }) {
  const Icon =
    kind === "desktop"
      ? Laptop
      : kind === "phone"
        ? Smartphone
        : kind === "tablet"
          ? Tablet
          : Globe;
  return <Icon className="size-4" />;
}

function lastSeen(at: number | undefined): string {
  if (!at) return "Never connected";
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "Seen just now";
  if (minutes < 60) return `Seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Seen ${hours} h ago`;
  return `Seen ${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/**
 * What a scanned or pasted code opens: a web address as it is, and a `volt://pair?url=…` link
 * (the app's own QR format) as the address inside it. Undefined for anything else.
 */
export function pairingTarget(value: string): string | undefined {
  const text = value.trim();
  const web = (candidate: string | null) => {
    if (!candidate) return undefined;
    try {
      const url = new URL(candidate);
      return url.protocol === "https:" || url.protocol === "http:"
        ? url.href
        : undefined;
    } catch {
      return undefined;
    }
  };
  if (/^volt:\/\/pair\b/i.test(text)) {
    try {
      return web(new URL(text).searchParams.get("url"));
    } catch {
      return undefined;
    }
  }
  return web(text);
}

export function YourDevices() {
  const [devices, setDevices] = useState<Device[] | undefined>();
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState("");
  const [scanning, setScanning] = useState(false);

  async function load(): Promise<void> {
    try {
      const response = await fetch("/p2p/api/devices", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const body = (await response.json().catch(() => null)) as {
        devices?: Device[];
        message?: string;
      } | null;
      if (!response.ok || !body?.devices) {
        setError(body?.message || "Your devices are not available right now.");
        setDevices((current) => current ?? []);
        return;
      }
      setDevices(body.devices.filter((device) => !device.revokedAt));
      setError("");
    } catch {
      setError("Could not reach the site. Check your connection.");
      setDevices((current) => current ?? []);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads when the page opens, then keeps the online dots fresh
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function remove(device: Device) {
    if (
      !window.confirm(
        `Remove ${device.name}? It is signed out and has to be paired again.`,
      )
    )
      return;
    setRemoving(device.id);
    try {
      const response = await fetch(
        `/p2p/api/devices/${encodeURIComponent(device.id)}`,
        { method: "DELETE", credentials: "same-origin" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        setError(body?.message || "That device could not be removed.");
      }
    } catch {
      setError("Could not reach the site. Check your connection.");
    }
    await load();
    setRemoving("");
  }

  return (
    <>
      <div className="mt-14 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-[22px] font-medium tracking-[-0.02em] text-white">
          Your devices
        </h2>
        <button
          type="button"
          onClick={() => setScanning(true)}
          className={QUIET}
        >
          <ScanQrCode className="size-3.5" />
          Scan QR
        </button>
      </div>
      <p className="mt-2 text-pretty text-[14px] leading-[1.65] text-white/55">
        Computers signed in from Volt, and the browsers and phones paired with
        them. Launch a computer to open its Volt here, over a direct link.
      </p>

      {devices === undefined ? (
        <div
          aria-busy="true"
          className="mt-5 animate-pulse border border-white/[0.08]"
        >
          <span className="sr-only">Loading your devices</span>
          {[0, 1].map((row) => (
            <div
              key={row}
              className="flex items-center gap-3 border-white/[0.08] p-4 not-first:border-t"
            >
              <div className="size-8 rounded-[6px] bg-white/[0.06]" />
              <div className="flex-1">
                <div className="h-3.5 w-32 rounded bg-white/[0.08]" />
                <div className="mt-2 h-3 w-44 max-w-full rounded bg-white/[0.05]" />
              </div>
            </div>
          ))}
        </div>
      ) : devices.length === 0 ? (
        <div className="mt-5 border border-dashed border-white/[0.14] p-6 text-center">
          <MonitorSmartphone className="mx-auto size-5 text-white/35" />
          <p className="mt-3 text-[14px] font-medium text-white/80">
            No devices yet
          </p>
          <p className="mt-1 text-[13px] text-white/45">
            Sign in from Volt on your computer, then scan its QR code here.
          </p>
        </div>
      ) : (
        <ul className="mt-5 border border-white/[0.08]">
          {devices.map((device) => (
            <li
              key={device.id}
              className="flex items-center gap-3 border-white/[0.08] p-3 not-first:border-t sm:p-4"
            >
              <span className="relative inline-grid size-8 shrink-0 place-items-center rounded-[6px] border border-white/[0.1] bg-white/[0.03] text-white/60">
                <KindIcon kind={device.kind} />
                <span
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-[#0a0d0c]",
                    device.online ? "bg-emerald-400" : "bg-white/25",
                  )}
                />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-white">
                  {device.name}
                </p>
                <p className="truncate text-[12px] text-white/45">
                  {KIND_LABEL[device.kind] ?? "Device"}
                  {device.platform ? ` · ${device.platform}` : ""}
                  {" · "}
                  {device.online ? (
                    <span className="text-emerald-300/90">Online</span>
                  ) : (
                    lastSeen(device.lastSeenAt)
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => remove(device)}
                disabled={removing === device.id}
                title={`Remove ${device.name}`}
                aria-label={`Remove ${device.name}`}
                className={`inline-grid size-8 shrink-0 place-items-center rounded-[6px] text-white/45 transition-colors hover:bg-white/5 hover:text-red-300 disabled:opacity-50 ${focusRing}`}
              >
                <Trash2 className="size-4" />
              </button>
              {device.kind === "desktop" ? (
                <a
                  href={`/connect#d=${encodeURIComponent(device.id)}`}
                  className={PRIMARY_SMALL}
                >
                  <Play className="size-3.5" />
                  Launch
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="mt-2.5 text-[13px] text-red-300/90">
          {error}
        </p>
      ) : null}
      {scanning ? <ScanSheet onClose={() => setScanning(false)} /> : null}
    </>
  );
}

interface Detector {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}
type DetectorConstructor = {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
};

/** The camera, reading QR codes: BarcodeDetector where the browser has one, jsQR elsewhere. */
function ScanSheet({ onClose }: { onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cameraError, setCameraError] = useState("");
  const [pasted, setPasted] = useState("");
  const [invalid, setInvalid] = useState("");
  const titleId = useId();
  const inputId = useId();

  function open(value: string): boolean {
    const target = pairingTarget(value);
    if (!target) {
      setInvalid("That is not a Volt pairing code or link.");
      return false;
    }
    window.location.assign(target);
    return true;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the camera starts once, when the sheet opens
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "This browser cannot use the camera here. Paste the link instead.",
        );
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
      } catch {
        setCameraError(
          "The camera is blocked or not there. Allow it, or paste the link instead.",
        );
        return;
      }
      if (stopped) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play().catch(() => undefined);

      const Native = (globalThis as { BarcodeDetector?: DetectorConstructor })
        .BarcodeDetector;
      let detect: (() => Promise<string | undefined>) | undefined;
      if (
        Native &&
        (
          await Native.getSupportedFormats?.().catch((): string[] => [])
        )?.includes("qr_code")
      ) {
        const detector = new Native({ formats: ["qr_code"] });
        detect = async () => (await detector.detect(video))[0]?.rawValue;
      } else {
        const { default: jsQR } = await import("jsqr");
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true });
        detect = async () => {
          if (!context || !video.videoWidth) return undefined;
          // Decoding a smaller frame is faster and reads a phone-sized QR code just as well.
          const scale = Math.min(1, 640 / video.videoWidth);
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const frame = context.getImageData(0, 0, canvas.width, canvas.height);
          return (
            jsQR(frame.data, frame.width, frame.height, {
              inversionAttempts: "dontInvert",
            })?.data ?? undefined
          );
        };
      }

      const tick = async () => {
        if (stopped) return;
        try {
          const value = await detect?.();
          if (value && pairingTarget(value)) {
            stopped = true;
            open(value);
            return;
          }
          if (value) setInvalid("That QR code is not a Volt pairing code.");
        } catch {
          // a frame that could not be read; the next one may
        }
        timer = window.setTimeout(tick, 250);
      };
      void tick();
    }

    void start();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function submit(event: FormEvent) {
    event.preventDefault();
    open(pasted);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center">
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-[440px] border border-white/[0.1] bg-[#0a0d0c] p-5 sm:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <h2
            id={titleId}
            className="text-[17px] font-medium tracking-[-0.01em] text-white"
          >
            Scan your computer's QR code
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={`inline-grid size-8 place-items-center rounded-[6px] text-white/55 transition-colors hover:bg-white/5 hover:text-white ${focusRing}`}
          >
            <X className="size-4" />
          </button>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-white/50">
          In Volt on your computer, open your account and choose Connect a
          device.
        </p>
        <div className="mt-4 grid aspect-square w-full place-items-center overflow-hidden rounded-[6px] border border-white/[0.08] bg-black">
          {cameraError ? (
            <div className="px-6 text-center">
              <CameraOff className="mx-auto size-5 text-white/40" />
              <p className="mt-3 text-[13px] text-white/60">{cameraError}</p>
            </div>
          ) : (
            <video
              ref={videoRef}
              muted
              playsInline
              className="size-full object-cover"
            />
          )}
        </div>
        <form onSubmit={submit} noValidate className="mt-4">
          <label
            htmlFor={inputId}
            className="text-[13px] font-medium text-white/70"
          >
            Or paste the link
          </label>
          <div className="mt-2 flex gap-2">
            <input
              id={inputId}
              type="url"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="https://getvolt.dev/connect#…"
              value={pasted}
              onChange={(event) => {
                setPasted(event.target.value);
                setInvalid("");
              }}
              aria-invalid={Boolean(invalid)}
              className={cn(
                INPUT,
                "flex-1 font-mono text-[16px] sm:text-[13px]",
              )}
            />
            <button
              type="submit"
              className={cn(PRIMARY_SMALL, "h-10 px-4 text-[13px]")}
            >
              Open
              <ArrowRight className="size-3.5" />
            </button>
          </div>
          {invalid ? (
            <p role="alert" className="mt-2 text-[13px] text-red-300/90">
              {invalid}
            </p>
          ) : null}
        </form>
      </div>
    </div>
  );
}
