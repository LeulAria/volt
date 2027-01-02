import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Kysely } from "kysely";
import { iceServers } from "./ice.ts";
import { limitBlocked, limitHit, limitState } from "./limits.ts";
import type { P2pDatabase } from "./schema.ts";
import {
  cleanName,
  controlPlaneProof,
  DEVICE_ID_PATTERN,
  deviceIdMatches,
  PAIRING_TTL_MS,
  PEER_PROTOCOL_VERSION,
  unb64u,
  verify,
} from "./shared.ts";

/**
 * The getvolt.dev control plane for Volt over P2P (docs/volt/p2p-getvolt.md §2–§4): desktop
 * sign-in, the account's devices, pairing tickets, ICE servers and HTTP signaling, at
 * `S/p2p/api/*`. The same routes, shapes and limits as apps/volt-web/src/server/app.mjs, over the
 * site's database and Better Auth. It introduces two devices; it never sees what they say to each
 * other, and it cannot pair a device by itself (the desktop checks the QR code's secret).
 */

const MAX_BODY_BYTES = 16 * 1024;
/** 64 signaling messages of up to 16 KiB each, with room for the envelope. */
const MAX_SIGNAL_BODY_BYTES = 64 * 16 * 1024 + 4096;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 2 * 60_000;
const DESKTOP_GRANT_TTL_MS = 2 * 60_000;
const SIGNAL_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MESSAGE_TTL_MS = 2 * 60_000;
/** A device is online while it polled within this long. */
export const ONLINE_WINDOW_MS = 35_000;
const MAX_OPEN_PAIRINGS = 5;
const MAX_DEVICES_PER_USER = 50;
const MAX_POLL_WAIT_S = 20;
const MAX_POLL_MESSAGES = 200;
const SIGNAL_MAX_BYTES = 16 * 1024;
const SIGNAL_BURST = 240;
const SIGNAL_BURST_WINDOW_MS = 10_000;
const MAX_SIGNAL_BATCH = 64;
const SID_PATTERN = /^[A-Za-z0-9_-]{8,40}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** Where a browser sign-in may land: the connect page or the account page, nothing else. */
const RETURN_PATH = /^\/(?:connect|account)$/;

const LIMITS = {
  signInStarts: { limit: 30, windowMs: 10 * 60_000 },
  grantFailures: { limit: 10, windowMs: 10 * 60_000 },
  claimFailures: { limit: 10, windowMs: 60_000 },
} as const;

export interface P2pUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
}

export interface BrowserSession {
  user: P2pUser;
  /** Better Auth's session id: what registration nonces are bound to. */
  sessionId: string;
  expiresAt: number;
}

/** What the control plane needs from the site's sign-in (Better Auth), so tests can stand in. */
export interface AuthBridge {
  googleConfigured(): boolean;
  session(request: Request): Promise<BrowserSession | undefined>;
  /** Better Auth's social sign-in answer: JSON `{ url }` plus the cookies its callback checks. */
  signInSocial(
    request: Request,
    callbackURL: string,
    errorCallbackURL: string,
  ): Promise<Response>;
  signOut(request: Request): Promise<Response>;
  /**
   * Local development only: whether this request may sign in as the local dev user, and doing it
   * (the answer carries the session cookie). Never available on a deployed site.
   */
  devSignInAvailable?(request: Request): boolean;
  devSignIn?(request: Request): Promise<Response>;
}

export interface P2pOptions {
  db: Kysely<P2pDatabase>;
  auth: AuthBridge;
  now?: () => number;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  /** How often a long poll looks for new messages. */
  pollIntervalMs?: number;
}

class HttpError extends Error {
  status: number;
  code: string;
  headers: Record<string, string> | undefined;
  constructor(
    status: number,
    code: string,
    message: string,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

interface Caller {
  user: P2pUser;
  bearer: boolean;
  /** What nonces are bound to: `b:<token hash>` for a desktop, `c:<session id>` for a browser. */
  sessionKey: string;
  /** The desktop token's hash (bearer only). */
  sessionHash?: string;
  /** The device a desktop token is bound to. */
  deviceId?: string;
  expiresAt: number;
}

interface SignalCaller {
  userId: string;
  deviceId: string;
}

/** Tokens are stored as hashes: a copy of the database signs nobody in. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** The S256 PKCE challenge of a verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function secretsEqual(a: string, b: string): boolean {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function json(
  body: unknown,
  status = 200,
  headers: HeadersInit = {},
): Response {
  const out = new Headers(headers);
  out.set("Content-Type", "application/json; charset=utf-8");
  out.set("Cache-Control", "no-store");
  out.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(body), { status, headers: out });
}

function redirect(location: string, setCookies: string[] = []): Response {
  const headers = new Headers({
    Location: location,
    "Cache-Control": "no-store",
  });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function publicUser(user: P2pUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image ?? null,
  };
}

/** The desktop's loopback sign-in parameters, checked as app.mjs `startGoogleSignIn` does. */
function desktopParams(input: {
  port: unknown;
  state: unknown;
  challenge: unknown;
}): { port: number; state: string; challenge: string } {
  const port = Number(input.port);
  const state = typeof input.state === "string" ? input.state : "";
  const challenge = typeof input.challenge === "string" ? input.challenge : "";
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !BASE64URL.test(state) ||
    state.length < 16 ||
    state.length > 128 ||
    !BASE64URL.test(challenge) ||
    challenge.length !== 43
  ) {
    throw new HttpError(
      400,
      "bad_request",
      "This sign-in link is not complete. Sign in from Volt again.",
    );
  }
  return { port, state, challenge };
}

export function createP2pHandler(options: P2pOptions) {
  const { db, auth } = options;
  const now = options.now ?? Date.now;
  const env = options.env ?? {};
  const fetchFn = options.fetch ?? fetch;
  const log = options.log ?? ((message: string) => console.warn(message));
  const pollIntervalMs = options.pollIntervalMs ?? 400;
  let prunedAt = 0;

  //#region Requests

  function originOf(request: Request): string {
    if (env.P2P_PUBLIC_URL?.trim())
      return new URL(env.P2P_PUBLIC_URL.trim()).origin;
    const url = new URL(request.url);
    const host = request.headers.get("X-Forwarded-Host") ?? url.host;
    const proto =
      request.headers.get("X-Forwarded-Proto")?.split(",")[0].trim() ??
      url.protocol.replace(/:$/, "");
    return `${proto}://${host}`;
  }

  /** A write from a page must come from this site's own pages: the cookie alone is not intent. */
  function sameOrigin(request: Request): boolean {
    const origin = request.headers.get("Origin");
    if (!origin) return false;
    try {
      const host =
        request.headers.get("X-Forwarded-Host") ??
        request.headers.get("Host") ??
        new URL(request.url).host;
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  function addressOf(request: Request): string {
    const real = request.headers.get("X-Real-IP");
    if (real && real.length < 64) return real;
    const forwarded = request.headers.get("X-Forwarded-For");
    if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64);
    return "local";
  }

  async function readJson(
    request: Request,
    max = MAX_BODY_BYTES,
  ): Promise<Record<string, unknown>> {
    if (
      !/^application\/json\b/i.test(request.headers.get("Content-Type") ?? "")
    ) {
      throw new HttpError(415, "unsupported_media_type", "Send JSON.");
    }
    const declared = Number(request.headers.get("Content-Length") ?? 0);
    if (declared > max)
      throw new HttpError(413, "too_large", "The request is too large.");
    const text = await request.text();
    if (Buffer.byteLength(text) > max)
      throw new HttpError(413, "too_large", "The request is too large.");
    try {
      const body = JSON.parse(text || "{}");
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new Error("not an object");
      return body as Record<string, unknown>;
    } catch {
      throw new HttpError(400, "bad_json", "The request is not JSON.");
    }
  }

  async function userById(id: string): Promise<P2pUser | undefined> {
    const row = await db
      .selectFrom("user")
      .select(["id", "email", "name", "image"])
      .where("id", "=", id)
      .executeTakeFirst();
    return row
      ? {
          id: row.id,
          email: row.email,
          name: row.name,
          image: row.image ?? null,
        }
      : undefined;
  }

  /**
   * Who is asking. A bearer token is a desktop's session; a cookie is a browser's (Better Auth),
   * and a cookie only counts for a request that changes something when the page that sent it is
   * ours.
   */
  async function authenticate(
    request: Request,
    need?: { write?: boolean },
  ): Promise<Caller> {
    const header = request.headers.get("Authorization");
    const bearer =
      header && /^Bearer\s+/i.test(header)
        ? header.replace(/^Bearer\s+/i, "").trim()
        : undefined;
    if (bearer) {
      const hash = hashToken(bearer);
      const row = await db
        .selectFrom("p2p_session")
        .selectAll()
        .where("hash", "=", hash)
        .executeTakeFirst();
      const user =
        row && Number(row.expires_at) > now()
          ? await userById(row.user_id)
          : undefined;
      if (!row || !user)
        throw new HttpError(401, "unauthorized", "Sign in to continue.");
      if (now() - Number(row.last_seen_at) > 60_000) {
        await db
          .updateTable("p2p_session")
          .set({ last_seen_at: now() })
          .where("hash", "=", hash)
          .execute();
      }
      return {
        user,
        bearer: true,
        sessionKey: `b:${hash}`,
        sessionHash: hash,
        ...(row.device_id ? { deviceId: row.device_id } : {}),
        expiresAt: Number(row.expires_at),
      };
    }
    const session = await auth.session(request);
    if (!session)
      throw new HttpError(401, "unauthorized", "Sign in to continue.");
    if (need?.write && !sameOrigin(request)) {
      throw new HttpError(
        403,
        "bad_origin",
        "This request did not come from getvolt.dev.",
      );
    }
    return {
      user: session.user,
      bearer: false,
      sessionKey: `c:${session.sessionId}`,
      expiresAt: session.expiresAt,
    };
  }

  /** A signaling token from `X-Volt-Signal`: 401 when it is gone, 403 when its device was removed. */
  async function authenticateSignal(request: Request): Promise<SignalCaller> {
    const token = request.headers.get("X-Volt-Signal")?.trim();
    const row = token
      ? await db
          .selectFrom("p2p_signal_token")
          .selectAll()
          .where("hash", "=", hashToken(token))
          .executeTakeFirst()
      : undefined;
    if (!row || Number(row.expires_at) <= now()) {
      throw new HttpError(
        401,
        "unauthorized",
        "Signaling ran out. Open it again.",
      );
    }
    const device = await db
      .selectFrom("p2p_device")
      .select(["user_id", "revoked_at"])
      .where("id", "=", row.device_id)
      .executeTakeFirst();
    if (!device || device.user_id !== row.user_id) {
      throw new HttpError(
        401,
        "unauthorized",
        "Signaling ran out. Open it again.",
      );
    }
    if (device.revoked_at) {
      throw new HttpError(
        403,
        "device_revoked",
        "This device was removed from your account. Pair it again.",
      );
    }
    return { userId: row.user_id, deviceId: row.device_id };
  }

  async function audit(entry: {
    userId?: string;
    deviceId?: string;
    source?: string;
    event: string;
    detail?: string;
  }) {
    await db
      .insertInto("p2p_audit")
      .values({
        at: now(),
        user_id: entry.userId ?? null,
        device_id: entry.deviceId ?? null,
        source: entry.source ?? null,
        event: entry.event,
        detail: entry.detail ?? null,
      })
      .execute();
  }

  async function rateLimited(
    key: string,
    limit: number,
    windowMs: number,
    message: string,
  ) {
    const blocked = await limitBlocked(db, key, limit, windowMs, now());
    if (blocked) {
      throw new HttpError(429, "rate_limited", message, {
        "Retry-After": String(blocked.retryAfter),
      });
    }
  }

  async function device(id: string) {
    return DEVICE_ID_PATTERN.test(id)
      ? await db
          .selectFrom("p2p_device")
          .selectAll()
          .where("id", "=", id)
          .executeTakeFirst()
      : undefined;
  }

  /** A nonce, single use: whoever deletes the row has it. */
  async function takeChallenge(nonce: string) {
    if (!nonce) return undefined;
    const row = await db
      .selectFrom("p2p_challenge")
      .selectAll()
      .where("nonce", "=", nonce)
      .executeTakeFirst();
    if (!row) return undefined;
    const taken = await db
      .deleteFrom("p2p_challenge")
      .where("nonce", "=", nonce)
      .executeTakeFirst();
    return Number(taken.numDeletedRows) === 1 ? row : undefined;
  }

  /** The account's devices that polled within the online window, not removed. */
  async function onlineOf(userId: string, except?: string): Promise<string[]> {
    const rows = await db
      .selectFrom("p2p_device")
      .select("id")
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .where("signal_seen_at", ">=", now() - ONLINE_WINDOW_MS)
      .orderBy("created_at", "asc")
      .execute();
    return rows.map((row) => row.id).filter((id) => id !== except);
  }

  async function queue(
    userId: string,
    toDevice: string,
    frame: object,
    fromDevice: string | null = null,
  ) {
    await db
      .insertInto("p2p_message")
      .values({
        user_id: userId,
        to_device: toDevice,
        from_device: fromDevice,
        body: JSON.stringify(frame),
        created_at: now(),
      })
      .execute();
    wakePolls(toDevice);
  }

  // Polls that wait in this server instance, by device. A message queued by
  // the same instance wakes them at once, so an offer and its answer do not
  // each sit out the rest of a look (`pollIntervalMs`): that wait is most of
  // what a reconnect spends in signaling. A poll held by another instance
  // finds the message on its next look, as before: the table stays the only
  // place a message lives, and this only ever makes delivery sooner.
  const pollWaiters = new Map<string, Set<() => void>>();
  function wakePolls(deviceId: string) {
    for (const wake of [...(pollWaiters.get(deviceId) ?? [])]) wake();
  }
  /** Resolves after `ms`, or sooner: a message for the device was queued here, or the request went away. */
  function untilNextLook(deviceId: string, ms: number, gone?: AbortSignal) {
    return new Promise<void>((resolve) => {
      let set = pollWaiters.get(deviceId);
      if (!set) {
        set = new Set();
        pollWaiters.set(deviceId, set);
      }
      const waiters = set;
      const done = () => {
        clearTimeout(timer);
        gone?.removeEventListener("abort", done);
        waiters.delete(done);
        if (!waiters.size && pollWaiters.get(deviceId) === waiters)
          pollWaiters.delete(deviceId);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
      gone?.addEventListener("abort", done, { once: true });
    });
  }

  /** Drops what ran out, at most once a minute per server instance. */
  async function maybePrune() {
    const at = now();
    if (at - prunedAt < 60_000) return;
    prunedAt = at;
    await db
      .deleteFrom("p2p_challenge")
      .where("expires_at", "<=", at)
      .execute();
    await db.deleteFrom("p2p_grant").where("expires_at", "<=", at).execute();
    await db
      .deleteFrom("p2p_signal_token")
      .where("expires_at", "<=", at)
      .execute();
    await db.deleteFrom("p2p_session").where("expires_at", "<=", at).execute();
    await db
      .deleteFrom("p2p_message")
      .where("created_at", "<", at - MESSAGE_TTL_MS)
      .execute();
    await db
      .deleteFrom("p2p_pairing")
      .where("expires_at", "<=", at - 24 * 60 * 60 * 1000)
      .execute();
    await db
      .deleteFrom("p2p_limit")
      .where("window_start", "<", at - 60 * 60 * 1000)
      .execute();
  }

  //#endregion

  //#region Sign-in

  async function startGoogleSignIn(
    request: Request,
    url: URL,
    address: string,
  ) {
    const params = url.searchParams;
    const origin = originOf(request);
    if (params.get("client") === "desktop") {
      // Volt on a computer: it listens on 127.0.0.1:<port> for the result and proves itself with
      // the verifier of `challenge` when it collects it. The person says yes on /desktop.
      const desktop = desktopParams({
        port: params.get("port"),
        state: params.get("state"),
        challenge: params.get("challenge"),
      });
      await rateLimited(
        `signin:${address}`,
        LIMITS.signInStarts.limit,
        LIMITS.signInStarts.windowMs,
        "Too many sign-ins. Try again in a few minutes.",
      );
      await limitHit(
        db,
        `signin:${address}`,
        LIMITS.signInStarts.windowMs,
        now(),
      );
      const next = new URL("/desktop", origin);
      next.search = new URLSearchParams({
        port: String(desktop.port),
        state: desktop.state,
        challenge: desktop.challenge,
      }).toString();
      return redirect(next.toString());
    }

    // A browser (the connect page): Better Auth's Google sign-in, back to the page.
    const returnTo = RETURN_PATH.test(params.get("return") ?? "")
      ? String(params.get("return"))
      : "/connect";
    const failed = (code: string) =>
      redirect(`${origin}${returnTo}?auth_error=${code}`);
    if (!auth.googleConfigured()) return failed("unavailable");
    const blocked = await limitBlocked(
      db,
      `signin:${address}`,
      LIMITS.signInStarts.limit,
      LIMITS.signInStarts.windowMs,
      now(),
    );
    if (blocked) return failed("rate_limited");
    await limitHit(
      db,
      `signin:${address}`,
      LIMITS.signInStarts.windowMs,
      now(),
    );
    const answer = await auth.signInSocial(
      request,
      returnTo,
      `${returnTo}?auth_error=failed`,
    );
    const body = (await answer.json().catch(() => null)) as {
      url?: unknown;
    } | null;
    if (!answer.ok || typeof body?.url !== "string") return failed("failed");
    return redirect(body.url, answer.headers.getSetCookie());
  }

  async function approveDesktop(request: Request, address: string) {
    const caller = await authenticate(request, { write: true });
    if (caller.bearer) {
      throw new HttpError(
        403,
        "bad_origin",
        "Approve this sign-in on getvolt.dev.",
      );
    }
    const body = await readJson(request);
    const desktop = desktopParams({
      port: body.port,
      state: body.state,
      challenge: body.challenge,
    });
    const code = newToken(32);
    await db
      .insertInto("p2p_grant")
      .values({
        code,
        user_id: caller.user.id,
        challenge: desktop.challenge,
        expires_at: now() + DESKTOP_GRANT_TTL_MS,
      })
      .execute();
    await audit({
      userId: caller.user.id,
      source: address,
      event: "login.desktop_granted",
    });
    const back = new URL(`http://127.0.0.1:${desktop.port}/callback`);
    back.search = new URLSearchParams({
      code,
      state: desktop.state,
    }).toString();
    return json({ redirect: back.toString() });
  }

  async function desktopToken(request: Request, address: string) {
    // Volt on a computer collects the session its browser sign-in made, with the PKCE verifier
    // only it holds. No page sends this: it carries no cookie and answers no Origin.
    if (request.headers.get("Origin") !== null) {
      throw new HttpError(
        403,
        "bad_origin",
        "This request did not come from Volt.",
      );
    }
    await rateLimited(
      `grant:${address}`,
      LIMITS.grantFailures.limit,
      LIMITS.grantFailures.windowMs,
      "Too many attempts. Sign in again in a few minutes.",
    );
    const body = await readJson(request);
    const code = typeof body.code === "string" ? body.code : "";
    const verifier = typeof body.verifier === "string" ? body.verifier : "";
    const grant = code
      ? await db
          .selectFrom("p2p_grant")
          .selectAll()
          .where("code", "=", code)
          .executeTakeFirst()
      : undefined;
    // Single use: whoever deletes the row has it.
    const taken = grant
      ? Number(
          (
            await db
              .deleteFrom("p2p_grant")
              .where("code", "=", code)
              .executeTakeFirst()
          ).numDeletedRows,
        ) === 1
      : false;
    const refuse = async (userId?: string) => {
      await limitHit(
        db,
        `grant:${address}`,
        LIMITS.grantFailures.windowMs,
        now(),
      );
      await audit({
        ...(userId ? { userId } : {}),
        source: address,
        event: "login.desktop_refused",
      });
      return new HttpError(
        400,
        "bad_grant",
        "This sign-in ran out or was already used. Sign in from Volt again.",
      );
    };
    if (
      !grant ||
      !taken ||
      Number(grant.expires_at) <= now() ||
      !BASE64URL.test(verifier) ||
      verifier.length < 43 ||
      verifier.length > 128 ||
      !secretsEqual(pkceChallenge(verifier), grant.challenge)
    ) {
      throw await refuse(grant?.user_id);
    }
    const user = await userById(grant.user_id);
    if (!user) throw await refuse();
    const token = newToken(32);
    const expiresAt = now() + SESSION_TTL_MS;
    await db
      .insertInto("p2p_session")
      .values({
        hash: hashToken(token),
        user_id: user.id,
        device_id: null,
        created_at: now(),
        expires_at: expiresAt,
        last_seen_at: now(),
      })
      .execute();
    await audit({ userId: user.id, source: address, event: "login.desktop" });
    return json({ user: publicUser(user), token, expiresAt });
  }

  async function logout(request: Request, address: string) {
    const caller = await authenticate(request, { write: true });
    if (caller.bearer && caller.sessionHash) {
      await db
        .deleteFrom("p2p_session")
        .where("hash", "=", caller.sessionHash)
        .execute();
      if (caller.deviceId) {
        await db
          .deleteFrom("p2p_signal_token")
          .where("device_id", "=", caller.deviceId)
          .execute();
      }
      await audit({
        userId: caller.user.id,
        ...(caller.deviceId ? { deviceId: caller.deviceId } : {}),
        source: address,
        event: "logout",
      });
      return json({ ok: true });
    }
    const answer = await auth.signOut(request);
    const headers = new Headers();
    for (const cookie of answer.headers.getSetCookie())
      headers.append("Set-Cookie", cookie);
    await audit({ userId: caller.user.id, source: address, event: "logout" });
    return json({ ok: true }, 200, headers);
  }

  //#endregion

  //#region Devices and pairing

  async function listDevices(request: Request) {
    const caller = await authenticate(request);
    const rows = await db
      .selectFrom("p2p_device")
      .selectAll()
      .where("user_id", "=", caller.user.id)
      .orderBy("created_at", "asc")
      .execute();
    const since = now() - ONLINE_WINDOW_MS;
    return json({
      devices: rows.map((row) => {
        const online =
          !row.revoked_at &&
          row.signal_seen_at != null &&
          Number(row.signal_seen_at) >= since;
        return {
          id: row.id,
          name: row.name,
          kind: row.kind,
          publicKey: row.public_key,
          ...(row.platform ? { platform: row.platform } : {}),
          createdAt: Number(row.created_at),
          ...(row.last_seen_at ? { lastSeenAt: Number(row.last_seen_at) } : {}),
          online,
          ...(row.revoked_at ? { revokedAt: Number(row.revoked_at) } : {}),
          ...(caller.deviceId === row.id ? { current: true } : {}),
        };
      }),
    });
  }

  async function registerDevice(request: Request, address: string) {
    const caller = await authenticate(request, { write: true });
    const { user } = caller;
    const body = await readJson(request);
    const id = String(body.id ?? "");
    const publicKey = String(body.publicKey ?? "");
    const nonce = String(body.nonce ?? "");
    const challenge = await takeChallenge(nonce);
    if (
      challenge?.purpose !== "register" ||
      challenge.session_key !== caller.sessionKey ||
      Number(challenge.expires_at) <= now()
    ) {
      throw new HttpError(
        400,
        "bad_challenge",
        "Ask for a new challenge and try again.",
      );
    }
    if (!(await deviceIdMatches(id, publicKey))) {
      throw new HttpError(
        400,
        "bad_device",
        "The device id does not match its key.",
      );
    }
    let proven = false;
    try {
      proven = await verify(
        unb64u(publicKey),
        unb64u(String(body.sig ?? "")),
        controlPlaneProof("register", id, nonce),
      );
    } catch {
      proven = false;
    }
    if (!proven) {
      await audit({
        userId: user.id,
        source: address,
        event: "device.bad_signature",
      });
      throw new HttpError(
        400,
        "bad_signature",
        "The device could not prove it holds its key.",
      );
    }
    // A desktop signs in with a bearer token and is a desktop; a page signs in with a cookie and is not.
    const kind = caller.bearer
      ? "desktop"
      : body.kind === "phone" || body.kind === "tablet"
        ? body.kind
        : "browser";
    const existing = await device(id);
    if (existing && existing.user_id !== user.id) {
      throw new HttpError(
        409,
        "device_taken",
        "This device belongs to another account.",
      );
    }
    if (existing?.revoked_at) {
      throw new HttpError(
        403,
        "device_revoked",
        "This device was removed from your account. Pair it again.",
      );
    }
    if (!existing) {
      const count = await db
        .selectFrom("p2p_device")
        .select((eb) => eb.fn.countAll<number>().as("n"))
        .where("user_id", "=", user.id)
        .where("revoked_at", "is", null)
        .executeTakeFirst();
      if (Number(count?.n ?? 0) >= MAX_DEVICES_PER_USER) {
        throw new HttpError(
          409,
          "too_many_devices",
          "Remove a device you no longer use, then try again.",
        );
      }
    }
    const name = cleanName(
      body.name,
      kind === "desktop" ? "Computer" : "Browser",
    );
    const platform =
      typeof body.platform === "string"
        ? cleanName(body.platform, "").slice(0, 40)
        : "";
    if (existing) {
      await db
        .updateTable("p2p_device")
        .set({ name, platform: platform || null, last_seen_at: now() })
        .where("id", "=", id)
        .execute();
    } else {
      await db
        .insertInto("p2p_device")
        .values({
          id,
          user_id: user.id,
          public_key: publicKey,
          name,
          kind,
          platform: platform || null,
          created_at: now(),
          last_seen_at: now(),
          signal_seen_at: null,
          revoked_at: null,
        })
        .execute();
      await audit({
        userId: user.id,
        deviceId: id,
        source: address,
        event: "device.registered",
        detail: `${kind} "${name}"`,
      });
    }
    if (caller.bearer && caller.sessionHash) {
      await db
        .updateTable("p2p_session")
        .set({ device_id: id })
        .where("hash", "=", caller.sessionHash)
        .execute();
    }
    const finalKind = existing?.kind ?? kind;
    return json({ id, name, kind: finalKind }, existing ? 200 : 201);
  }

  async function changeDevice(request: Request, id: string, address: string) {
    const { user } = await authenticate(request, { write: true });
    const row = await device(id);
    if (!row || row.user_id !== user.id)
      throw new HttpError(404, "not_found", "No such device.");
    if (request.method === "PATCH") {
      const body = await readJson(request);
      await db
        .updateTable("p2p_device")
        .set({ name: cleanName(body.name, row.name) })
        .where("id", "=", id)
        .execute();
      return json({ ok: true });
    }
    // Its sessions end now. Its signaling tokens stay until they run out, refused with 403
    // device_revoked, so the device learns it was removed instead of opening signaling again.
    await db
      .updateTable("p2p_device")
      .set({ revoked_at: now() })
      .where("id", "=", id)
      .where("revoked_at", "is", null)
      .execute();
    await db.deleteFrom("p2p_session").where("device_id", "=", id).execute();
    await db.deleteFrom("p2p_message").where("to_device", "=", id).execute();
    const others = await db
      .selectFrom("p2p_device")
      .select("id")
      .where("user_id", "=", user.id)
      .where("revoked_at", "is", null)
      .where("id", "!=", id)
      .execute();
    for (const other of others)
      await queue(user.id, other.id, { t: "revoked", deviceId: id });
    await audit({
      userId: user.id,
      deviceId: id,
      source: address,
      event: "device.revoked",
      detail: `${row.kind} "${row.name}"`,
    });
    return json({ ok: true });
  }

  async function createPairing(request: Request, address: string) {
    const caller = await authenticate(request, { write: true });
    const desktop =
      caller.bearer && caller.deviceId
        ? await device(caller.deviceId)
        : undefined;
    if (desktop?.kind !== "desktop" || desktop.revoked_at) {
      throw new HttpError(
        403,
        "not_a_desktop",
        "Only a computer makes pairing codes.",
      );
    }
    const open = await db
      .selectFrom("p2p_pairing")
      .select("expires_at")
      .where("user_id", "=", caller.user.id)
      .where("claimed_by", "is", null)
      .where("expires_at", ">", now())
      .orderBy("expires_at", "asc")
      .execute();
    if (open.length >= MAX_OPEN_PAIRINGS) {
      const retry = Math.max(
        1,
        Math.ceil((Number(open[0].expires_at) - now()) / 1000),
      );
      throw new HttpError(
        429,
        "too_many_pairings",
        "Too many pairing codes are open. Wait for one to run out.",
        { "Retry-After": String(retry) },
      );
    }
    const pairId = newToken(18);
    const expiresAt = now() + PAIRING_TTL_MS;
    await db
      .insertInto("p2p_pairing")
      .values({
        id: pairId,
        user_id: caller.user.id,
        desktop_id: desktop.id,
        created_at: now(),
        expires_at: expiresAt,
        claimed_by: null,
        claimed_at: null,
      })
      .execute();
    await audit({
      userId: caller.user.id,
      deviceId: desktop.id,
      source: address,
      event: "pairing.created",
    });
    const origin = originOf(request);
    return json(
      {
        pairId,
        expiresAt,
        publicUrl: `${origin}/p2p`,
        pairUrl: `${origin}/connect`,
      },
      201,
    );
  }

  async function claimPairing(
    request: Request,
    pairId: string,
    address: string,
  ) {
    const { user } = await authenticate(request, { write: true });
    const limitKey = `claim:${user.id}|${address}`;
    await rateLimited(
      limitKey,
      LIMITS.claimFailures.limit,
      LIMITS.claimFailures.windowMs,
      "Too many attempts. Wait a minute, then scan the code again.",
    );
    const failed = () =>
      limitHit(db, limitKey, LIMITS.claimFailures.windowMs, now());
    const body = await readJson(request);
    const deviceId = String(body.deviceId ?? "");
    const claimer = await device(deviceId);
    if (
      !claimer ||
      claimer.user_id !== user.id ||
      claimer.revoked_at ||
      claimer.kind === "desktop"
    ) {
      throw new HttpError(400, "bad_device", "Register this device first.");
    }
    const pairing = await db
      .selectFrom("p2p_pairing")
      .selectAll()
      .where("id", "=", pairId)
      .executeTakeFirst();
    // A code of another account answers like one that does not exist.
    if (!pairing || pairing.user_id !== user.id) {
      await failed();
      await audit({
        userId: user.id,
        deviceId,
        source: address,
        event: "pairing.unknown",
      });
      throw new HttpError(
        404,
        "unknown_pairing",
        "This pairing code is not for your account, or it does not exist. Make a new one on your computer.",
      );
    }
    if (Number(pairing.expires_at) <= now()) {
      await failed();
      await audit({
        userId: user.id,
        deviceId,
        source: address,
        event: "pairing.expired",
      });
      throw new HttpError(
        410,
        "pairing_expired",
        "This pairing code has run out. Make a new one on your computer.",
      );
    }
    const used = () =>
      new HttpError(
        409,
        "pairing_used",
        "This pairing code was already used. Make a new one on your computer.",
      );
    if (pairing.claimed_by && pairing.claimed_by !== deviceId) {
      await failed();
      await audit({
        userId: user.id,
        deviceId,
        source: address,
        event: "pairing.replayed",
      });
      throw used();
    }
    if (!pairing.claimed_by) {
      const claimed = await db
        .updateTable("p2p_pairing")
        .set({ claimed_by: deviceId, claimed_at: now() })
        .where("id", "=", pairId)
        .where("claimed_by", "is", null)
        .where("expires_at", ">", now())
        .executeTakeFirst();
      if (Number(claimed.numUpdatedRows) !== 1) throw used();
    }
    const desktop = await device(pairing.desktop_id);
    if (!desktop || desktop.revoked_at) {
      throw new HttpError(
        410,
        "desktop_gone",
        "That computer was removed from your account.",
      );
    }
    if (!pairing.claimed_by) {
      await audit({
        userId: user.id,
        deviceId,
        source: address,
        event: "pairing.claimed",
        detail: `for ${desktop.id}`,
      });
      await queue(user.id, desktop.id, {
        t: "pairing-claimed",
        pairId: pairing.id,
        deviceId,
        name: claimer.name,
      });
    }
    return json({
      desktop: {
        id: desktop.id,
        name: desktop.name,
        publicKey: desktop.public_key,
      },
      online: (await onlineOf(user.id)).includes(desktop.id),
    });
  }

  //#endregion

  //#region Signaling

  async function signalChallenge(request: Request) {
    const caller = await authenticate(request, { write: true });
    const body = await readJson(request);
    const row = await device(String(body.deviceId ?? ""));
    if (!row || row.user_id !== caller.user.id)
      throw new HttpError(404, "not_found", "No such device.");
    if (row.revoked_at) {
      throw new HttpError(
        403,
        "device_revoked",
        "This device was removed from your account. Pair it again.",
      );
    }
    const nonce = newToken(24);
    await db
      .insertInto("p2p_challenge")
      .values({
        nonce,
        session_key: caller.sessionKey,
        purpose: "signal",
        device_id: row.id,
        expires_at: now() + CHALLENGE_TTL_MS,
      })
      .execute();
    return json({ nonce });
  }

  async function signalOpen(request: Request, address: string) {
    const caller = await authenticate(request, { write: true });
    const body = await readJson(request);
    const deviceId = String(body.deviceId ?? "");
    const nonce = String(body.nonce ?? "");
    const challenge = await takeChallenge(nonce);
    if (
      challenge?.purpose !== "signal" ||
      challenge.session_key !== caller.sessionKey ||
      challenge.device_id !== deviceId ||
      Number(challenge.expires_at) <= now()
    ) {
      throw new HttpError(
        400,
        "bad_challenge",
        "Ask for a new challenge and try again.",
      );
    }
    const row = await device(deviceId);
    if (!row || row.user_id !== caller.user.id)
      throw new HttpError(404, "not_found", "No such device.");
    if (row.revoked_at) {
      throw new HttpError(
        403,
        "device_revoked",
        "This device was removed from your account. Pair it again.",
      );
    }
    let ok = false;
    try {
      ok = await verify(
        unb64u(row.public_key),
        unb64u(String(body.sig ?? "")),
        controlPlaneProof("signal", deviceId, nonce),
      );
    } catch {
      ok = false;
    }
    if (!ok) {
      await audit({
        userId: caller.user.id,
        deviceId,
        source: address,
        event: "signal.bad_signature",
      });
      throw new HttpError(
        400,
        "bad_signature",
        "The device could not prove it holds its key.",
      );
    }
    // One signaling token per device: opening again replaces the older ones.
    await db
      .deleteFrom("p2p_signal_token")
      .where("device_id", "=", deviceId)
      .execute();
    const token = newToken(32);
    const expiresAt = now() + SIGNAL_TOKEN_TTL_MS;
    await db
      .insertInto("p2p_signal_token")
      .values({
        hash: hashToken(token),
        user_id: caller.user.id,
        device_id: deviceId,
        expires_at: expiresAt,
      })
      .execute();
    await db
      .updateTable("p2p_device")
      .set({ signal_seen_at: now(), last_seen_at: now() })
      .where("id", "=", deviceId)
      .execute();
    return json({
      token,
      expiresAt,
      online: await onlineOf(caller.user.id, deviceId),
    });
  }

  async function signalPoll(request: Request, url: URL) {
    const who = await authenticateSignal(request);
    const afterRaw = Number(url.searchParams.get("after") ?? 0);
    const after = Number.isSafeInteger(afterRaw) && afterRaw > 0 ? afterRaw : 0;
    const waitRaw = Number(url.searchParams.get("wait") ?? 0);
    const wait = Number.isFinite(waitRaw)
      ? Math.min(MAX_POLL_WAIT_S, Math.max(0, waitRaw))
      : 0;
    // What the device has seen is acknowledged.
    if (after > 0) {
      await db
        .deleteFrom("p2p_message")
        .where("to_device", "=", who.deviceId)
        .where("id", "<=", after)
        .execute();
    }
    await db
      .updateTable("p2p_device")
      .set({ signal_seen_at: now(), last_seen_at: now() })
      .where("id", "=", who.deviceId)
      .execute();

    const deadline = performance.now() + wait * 1000;
    let rows: Array<{ id: number; body: string }> = [];
    for (;;) {
      rows = await db
        .selectFrom("p2p_message")
        .select(["id", "body"])
        .where("to_device", "=", who.deviceId)
        .where("id", ">", after)
        .where("created_at", ">=", now() - MESSAGE_TTL_MS)
        .orderBy("id", "asc")
        .limit(MAX_POLL_MESSAGES)
        .execute();
      if (
        rows.length ||
        performance.now() >= deadline ||
        request.signal?.aborted
      )
        break;
      await untilNextLook(
        who.deviceId,
        Math.min(pollIntervalMs, Math.max(0, deadline - performance.now())),
        request.signal,
      );
    }
    if (wait > 0) {
      await db
        .updateTable("p2p_device")
        .set({ signal_seen_at: now() })
        .where("id", "=", who.deviceId)
        .execute();
    }
    const messages: unknown[] = [];
    let cursor = after;
    for (const row of rows) {
      cursor = Math.max(cursor, Number(row.id));
      try {
        messages.push(JSON.parse(row.body));
      } catch {
        // a row we wrote ourselves; never unreadable, but never fatal either
      }
    }
    return json({
      messages,
      cursor,
      online: await onlineOf(who.userId, who.deviceId),
    });
  }

  async function signalSend(request: Request) {
    const who = await authenticateSignal(request);
    const body = await readJson(request, MAX_SIGNAL_BODY_BYTES);
    const list = body.messages;
    if (
      !Array.isArray(list) ||
      list.length < 1 ||
      list.length > MAX_SIGNAL_BATCH
    ) {
      throw new HttpError(
        400,
        "bad_request",
        `Send 1 to ${MAX_SIGNAL_BATCH} messages.`,
      );
    }
    const messages = list.map((entry) => {
      const message = (entry ?? {}) as Record<string, unknown>;
      if (
        typeof message.to !== "string" ||
        typeof message.sid !== "string" ||
        !SID_PATTERN.test(message.sid) ||
        !message.data ||
        typeof message.data !== "object"
      ) {
        throw new HttpError(
          400,
          "bad_request",
          "A signaling message needs to, sid and data.",
        );
      }
      if (Buffer.byteLength(JSON.stringify(message)) > SIGNAL_MAX_BYTES) {
        throw new HttpError(
          413,
          "too_large",
          "A signaling message is too large.",
        );
      }
      return { to: message.to, sid: message.sid, data: message.data };
    });
    const key = `signal:${who.deviceId}`;
    const state = await limitState(db, key, SIGNAL_BURST_WINDOW_MS, now());
    if (state.count + messages.length > SIGNAL_BURST) {
      throw new HttpError(429, "rate_limited", "Too many signaling messages.", {
        "Retry-After": String(Math.max(1, state.retryAfter)),
      });
    }
    await limitHit(db, key, SIGNAL_BURST_WINDOW_MS, now(), messages.length);

    // Only between two devices of one account that are both online, and never to a removed one.
    // The same answer for "not yours" and "not online": this is not a way to learn which ids exist.
    const reachable = new Map<string, boolean>();
    const since = now() - ONLINE_WINDOW_MS;
    const results: Array<{ ok: true } | { ok: false; code: "unavailable" }> =
      [];
    for (const message of messages) {
      let ok = reachable.get(message.to);
      if (ok === undefined) {
        const target = await device(message.to);
        ok = Boolean(
          target &&
            target.user_id === who.userId &&
            !target.revoked_at &&
            target.signal_seen_at != null &&
            Number(target.signal_seen_at) >= since,
        );
        reachable.set(message.to, ok);
      }
      if (!ok) {
        results.push({ ok: false, code: "unavailable" });
        continue;
      }
      await queue(
        who.userId,
        message.to,
        {
          t: "signal",
          from: who.deviceId,
          sid: message.sid,
          data: message.data,
        },
        who.deviceId,
      );
      results.push({ ok: true });
    }
    return json({ results });
  }

  //#endregion

  async function route(request: Request, url: URL): Promise<Response> {
    const path = url.pathname.replace(/^\/p2p(?=\/)/, "").replace(/\/+$/, "");
    const method = request.method;
    const address = addressOf(request);
    const is = (p: string, m: string) => path === p && method === m;

    if (is("/api/config", "GET")) {
      const origin = originOf(request);
      return json({
        publicUrl: `${origin}/p2p`,
        pairUrl: `${origin}/connect`,
        signIn: auth.googleConfigured() ? ["google"] : [],
        ...(auth.devSignInAvailable?.(request) ? { devSignIn: true } : {}),
        signup: "open",
        protocol: PEER_PROTOCOL_VERSION,
        pairingTtlMs: PAIRING_TTL_MS,
        signal: "http",
      });
    }
    if (is("/api/auth/dev", "POST")) {
      // Local development only; anywhere else this path does not exist.
      if (!auth.devSignIn || !auth.devSignInAvailable?.(request)) {
        throw new HttpError(404, "not_found", "Not found.");
      }
      if (!sameOrigin(request)) {
        throw new HttpError(
          403,
          "bad_origin",
          "This request did not come from this site.",
        );
      }
      return auth.devSignIn(request);
    }
    if (is("/api/auth/google/start", "GET"))
      return startGoogleSignIn(request, url, address);
    if (is("/api/auth/desktop/approve", "POST"))
      return approveDesktop(request, address);
    if (is("/api/auth/desktop/token", "POST"))
      return desktopToken(request, address);
    if (is("/api/auth/logout", "POST")) return logout(request, address);
    if (is("/api/auth/session", "GET")) {
      const caller = await authenticate(request);
      return json({
        user: publicUser(caller.user),
        expiresAt: caller.expiresAt,
      });
    }
    if (is("/api/devices/challenge", "GET")) {
      const caller = await authenticate(request);
      const nonce = newToken(24);
      await db
        .insertInto("p2p_challenge")
        .values({
          nonce,
          session_key: caller.sessionKey,
          purpose: "register",
          device_id: null,
          expires_at: now() + CHALLENGE_TTL_MS,
        })
        .execute();
      return json({ nonce });
    }
    if (is("/api/devices", "GET")) return listDevices(request);
    if (is("/api/devices", "POST")) return registerDevice(request, address);
    const deviceMatch = /^\/api\/devices\/([A-Za-z0-9_-]{22})$/.exec(path);
    if (deviceMatch && (method === "PATCH" || method === "DELETE"))
      return changeDevice(request, deviceMatch[1], address);
    if (is("/api/pairings", "POST")) return createPairing(request, address);
    const claimMatch = /^\/api\/pairings\/([A-Za-z0-9_-]{16,64})\/claim$/.exec(
      path,
    );
    if (claimMatch && method === "POST")
      return claimPairing(request, claimMatch[1], address);
    if (is("/api/ice", "GET")) {
      await authenticate(request);
      return json(await iceServers(env, fetchFn, log));
    }
    if (is("/api/signal/challenge", "POST")) return signalChallenge(request);
    if (is("/api/signal/open", "POST")) return signalOpen(request, address);
    if (is("/api/signal/poll", "GET")) return signalPoll(request, url);
    if (is("/api/signal/send", "POST")) return signalSend(request);
    throw new HttpError(404, "not_found", "Not found.");
  }

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      await maybePrune().catch((error) =>
        log(`[p2p] prune failed: ${String(error)}`),
      );
      return await route(request, url);
    } catch (error) {
      if (error instanceof HttpError) {
        return json(
          { error: error.code, message: error.message },
          error.status,
          error.headers,
        );
      }
      log(
        `[p2p] ${request.method} ${url.pathname} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
      return json({ error: "internal", message: "Something went wrong." }, 500);
    }
  };
}
