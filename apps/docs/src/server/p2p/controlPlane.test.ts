// Tests for the getvolt.dev P2P control plane, against a temporary SQLite database.
// Run with `npm run test:p2p` (Node 22.18+ runs the TypeScript directly).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { NodeSqliteDialect } from "@better-auth/kysely-adapter/node-sqlite-dialect";
import { Kysely } from "kysely";
import {
  type AuthBridge,
  createP2pHandler,
  newToken,
  pkceChallenge,
} from "./controlPlane.ts";
import { iceServers } from "./ice.ts";
import { migrateP2p, type P2pDatabase } from "./schema.ts";
import { b64u, controlPlaneProof, deviceIdOf } from "./shared.ts";

const SITE = "http://site.test";

// biome-ignore lint/suspicious/noExplicitAny: answers are read field by field in the assertions
type Json = Record<string, any>;

async function setup(
  t: { after(fn: () => unknown): void },
  extra: {
    env?: Record<string, string>;
    fetch?: typeof fetch;
    pollIntervalMs?: number;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "p2p-test-"));
  const database = new DatabaseSync(join(dir, "site.db"));
  const db = new Kysely<P2pDatabase>({
    dialect: new NodeSqliteDialect({ database }),
  });
  t.after(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });
  await db.schema
    .createTable("user")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("name", "text", (c) => c.notNull())
    .addColumn("email", "text", (c) => c.notNull())
    .addColumn("image", "text")
    .execute();
  await migrateP2p(db);
  await migrateP2p(db); // idempotent
  for (const id of ["alice", "bob"]) {
    await db
      .insertInto("user")
      .values({ id, name: id, email: `${id}@example.com`, image: null })
      .execute();
  }

  const clock = { t: 1_800_000_000_000 };
  const auth: AuthBridge = {
    googleConfigured: () => true,
    async session(request) {
      const match = /test-session=(\w+)/.exec(
        request.headers.get("Cookie") ?? "",
      );
      if (!match) return undefined;
      const user = await db
        .selectFrom("user")
        .selectAll()
        .where("id", "=", match[1])
        .executeTakeFirst();
      return user
        ? { user, sessionId: `s-${user.id}`, expiresAt: clock.t + 1000 }
        : undefined;
    },
    async signInSocial() {
      return Response.json(
        {
          url: "https://accounts.google.com/o/oauth2/auth?x=1",
          redirect: true,
        },
        { headers: { "Set-Cookie": "volt-site.state=abc; Path=/" } },
      );
    },
    async signOut() {
      return Response.json(
        { success: true },
        { headers: { "Set-Cookie": "volt-site.session_token=; Max-Age=0" } },
      );
    },
  };
  const handle = createP2pHandler({
    db,
    auth,
    now: () => clock.t,
    env: extra.env ?? {},
    fetch: extra.fetch,
    log: () => {},
    pollIntervalMs: extra.pollIntervalMs ?? 20,
  });

  async function call(
    method: string,
    path: string,
    options: {
      body?: unknown;
      user?: string;
      bearer?: string;
      signal?: string;
      origin?: string | null;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ status: number; body: Json; headers: Headers }> {
    const headers = new Headers(options.headers);
    if (options.user) headers.set("Cookie", `test-session=${options.user}`);
    if (options.bearer)
      headers.set("Authorization", `Bearer ${options.bearer}`);
    if (options.signal) headers.set("X-Volt-Signal", options.signal);
    const origin =
      options.origin === undefined
        ? options.user && method !== "GET"
          ? SITE
          : null
        : options.origin;
    if (origin) headers.set("Origin", origin);
    if (options.body !== undefined)
      headers.set("Content-Type", "application/json");
    const response = await handle(
      new Request(`${SITE}/p2p${path}`, {
        method,
        headers,
        ...(options.body !== undefined
          ? { body: JSON.stringify(options.body) }
          : {}),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      body: text ? JSON.parse(text) : {},
      headers: response.headers,
    };
  }

  /** A device key pair, its id and a signer. */
  async function identity() {
    const keys = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const raw = new Uint8Array(
      await crypto.subtle.exportKey("raw", keys.publicKey),
    );
    const id = await deviceIdOf(raw);
    const sign = async (
      purpose: "register" | "signal",
      nonce: string,
      as = id,
    ) =>
      b64u(
        new Uint8Array(
          await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            keys.privateKey,
            controlPlaneProof(purpose, as, nonce) as BufferSource,
          ),
        ),
      );
    return { id, publicKey: b64u(raw), sign };
  }

  type Who = { user?: string; bearer?: string };

  async function register(who: Who, kind = "browser", name = "Test device") {
    const device = await identity();
    const { body: challenge } = await call(
      "GET",
      "/api/devices/challenge",
      who,
    );
    const result = await call("POST", "/api/devices", {
      ...who,
      body: {
        id: device.id,
        publicKey: device.publicKey,
        name,
        kind,
        platform: "test",
        nonce: challenge.nonce,
        sig: await device.sign("register", challenge.nonce),
      },
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return device;
  }

  /** The whole desktop sign-in: approve in the browser, collect with the verifier. */
  async function desktopLogin(user: string) {
    const verifier = newToken(48);
    const approved = await call("POST", "/api/auth/desktop/approve", {
      user,
      body: {
        port: 53123,
        state: newToken(16),
        challenge: pkceChallenge(verifier),
      },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const code = new URL(approved.body.redirect).searchParams.get("code");
    const token = await call("POST", "/api/auth/desktop/token", {
      body: { code, verifier },
    });
    assert.equal(token.status, 200, JSON.stringify(token.body));
    return token.body.token as string;
  }

  async function openSignal(
    who: Who,
    device: Awaited<ReturnType<typeof identity>>,
  ) {
    const challenge = await call("POST", "/api/signal/challenge", {
      ...who,
      body: { deviceId: device.id },
    });
    assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    const opened = await call("POST", "/api/signal/open", {
      ...who,
      body: {
        deviceId: device.id,
        nonce: challenge.body.nonce,
        sig: await device.sign("signal", challenge.body.nonce),
      },
    });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    return opened.body as {
      token: string;
      expiresAt: number;
      online: string[];
    };
  }

  return {
    db,
    auth,
    clock,
    call,
    identity,
    register,
    desktopLogin,
    openSignal,
  };
}

test("config has the contract's shape", async (t) => {
  const { call } = await setup(t);
  const { status, body } = await call("GET", "/api/config");
  assert.equal(status, 200);
  assert.deepEqual(body, {
    publicUrl: `${SITE}/p2p`,
    pairUrl: `${SITE}/connect`,
    signIn: ["google"],
    signup: "open",
    protocol: 1,
    pairingTtlMs: 5 * 60_000,
    signal: "http",
  });
  assert.equal((await call("GET", "/api/nope")).status, 404);
});

test("dev sign-in: only where the site allows it, only from its own pages", async (t) => {
  const { auth, call } = await setup(t);
  // A site without it (production): the path does not exist, the config does not mention it.
  assert.equal(
    (await call("POST", "/api/auth/dev", { origin: SITE })).status,
    404,
  );
  assert.equal((await call("GET", "/api/config")).body.devSignIn, undefined);

  let allowed = true;
  auth.devSignInAvailable = () => allowed;
  auth.devSignIn = async () =>
    Response.json(
      { ok: true },
      { headers: { "Set-Cookie": "volt-site.session_token=dev; Path=/" } },
    );
  assert.equal((await call("GET", "/api/config")).body.devSignIn, true);
  assert.equal(
    (await call("POST", "/api/auth/dev", { origin: null })).status,
    403,
  );
  assert.equal(
    (await call("POST", "/api/auth/dev", { origin: "https://evil.test" }))
      .status,
    403,
  );
  const ok = await call("POST", "/api/auth/dev", { origin: SITE });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("Set-Cookie") ?? "", /session_token=dev/);

  // The bridge says no for this request (not this computer, a deployed build): gone again.
  allowed = false;
  assert.equal(
    (await call("POST", "/api/auth/dev", { origin: SITE })).status,
    404,
  );
  assert.equal((await call("GET", "/api/config")).body.devSignIn, undefined);
});

test("google/start sends a desktop to /desktop and a browser to Google", async (t) => {
  const { call } = await setup(t);
  const challenge = pkceChallenge(newToken(48));
  const state = newToken(16);
  const desktop = await call(
    "GET",
    `/api/auth/google/start?client=desktop&port=53123&state=${state}&challenge=${challenge}`,
  );
  assert.equal(desktop.status, 302);
  const location = new URL(desktop.headers.get("Location") ?? "");
  assert.equal(location.pathname, "/desktop");
  assert.equal(location.searchParams.get("state"), state);
  assert.equal(location.searchParams.get("challenge"), challenge);
  assert.equal(location.searchParams.get("port"), "53123");

  const bad = await call(
    "GET",
    `/api/auth/google/start?client=desktop&port=80&state=${state}&challenge=${challenge}`,
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "bad_request");

  const browser = await call("GET", "/api/auth/google/start?return=/connect");
  assert.equal(browser.status, 302);
  assert.match(
    browser.headers.get("Location") ?? "",
    /^https:\/\/accounts\.google\.com/,
  );
  assert.match(browser.headers.get("Set-Cookie") ?? "", /volt-site\.state=abc/);
});

test("desktop grant: single use, expires, refuses an Origin, rate limited", async (t) => {
  const { call, clock } = await setup(t);
  const verifier = newToken(48);
  const body = {
    port: 53123,
    state: newToken(16),
    challenge: pkceChallenge(verifier),
  };

  assert.equal(
    (
      await call("POST", "/api/auth/desktop/approve", {
        user: "alice",
        body,
        origin: null,
      })
    ).body.error,
    "bad_origin",
  );
  assert.equal(
    (
      await call("POST", "/api/auth/desktop/approve", {
        user: "alice",
        body,
        origin: "https://evil.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("POST", "/api/auth/desktop/approve", { body })).status,
    401,
  );

  const approve = async () => {
    const { status, body: answer } = await call(
      "POST",
      "/api/auth/desktop/approve",
      {
        user: "alice",
        body,
      },
    );
    assert.equal(status, 200);
    const redirect = new URL(answer.redirect);
    assert.equal(redirect.origin, "http://127.0.0.1:53123");
    assert.equal(redirect.pathname, "/callback");
    assert.equal(redirect.searchParams.get("state"), body.state);
    return redirect.searchParams.get("code") ?? "";
  };

  // An Origin header: a page sent it, refused before the code is touched.
  const code = await approve();
  const fromPage = await call("POST", "/api/auth/desktop/token", {
    body: { code, verifier },
    origin: SITE,
  });
  assert.equal(fromPage.status, 403);
  assert.equal(fromPage.body.error, "bad_origin");

  const ok = await call("POST", "/api/auth/desktop/token", {
    body: { code, verifier },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.email, "alice@example.com");
  assert.ok(ok.body.token.length >= 43);
  assert.equal(ok.body.expiresAt, clock.t + 30 * 24 * 60 * 60 * 1000);

  const session = await call("GET", "/api/auth/session", {
    bearer: ok.body.token,
  });
  assert.equal(session.status, 200);
  assert.equal(session.body.user.id, "alice");

  const again = await call("POST", "/api/auth/desktop/token", {
    body: { code, verifier },
  });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, "bad_grant");

  const wrongVerifier = await call("POST", "/api/auth/desktop/token", {
    body: { code: await approve(), verifier: newToken(48) },
  });
  assert.equal(wrongVerifier.status, 400);

  const late = await approve();
  clock.t += 2 * 60_000 + 1;
  assert.equal(
    (
      await call("POST", "/api/auth/desktop/token", {
        body: { code: late, verifier },
      })
    ).status,
    400,
  );

  // Ten failures from one address in ten minutes, then 429.
  for (let i = 0; i < 7; i++) {
    await call("POST", "/api/auth/desktop/token", {
      body: { code: "nope", verifier },
    });
  }
  const limited = await call("POST", "/api/auth/desktop/token", {
    body: { code: await approve(), verifier },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("Retry-After")) > 0);

  const logout = await call("POST", "/api/auth/logout", {
    bearer: ok.body.token,
  });
  assert.deepEqual(logout.body, { ok: true });
  assert.equal(
    (await call("GET", "/api/auth/session", { bearer: ok.body.token })).status,
    401,
  );
});

test("device registration checks the key, the signature and the nonce", async (t) => {
  const { call, identity, register, desktopLogin } = await setup(t);
  const device = await identity();
  const other = await identity();
  const nonce = async () =>
    (await call("GET", "/api/devices/challenge", { user: "alice" })).body
      .nonce as string;

  const post = (body: Json, who: Json = { user: "alice" }) =>
    call("POST", "/api/devices", { ...who, body });

  let n = await nonce();
  let result = await post({
    id: device.id,
    publicKey: device.publicKey,
    nonce: n,
    sig: await other.sign("register", n, device.id),
  });
  assert.equal(result.status, 400);
  assert.equal(result.body.error, "bad_signature");

  n = await nonce();
  result = await post({
    id: other.id,
    publicKey: device.publicKey,
    nonce: n,
    sig: await device.sign("register", n, other.id),
  });
  assert.equal(result.body.error, "bad_device");

  n = await nonce();
  const good = {
    id: device.id,
    publicKey: device.publicKey,
    name: "Phone",
    kind: "phone",
    nonce: n,
    sig: await device.sign("register", n),
  };
  result = await post(good, { user: "alice", origin: null });
  assert.equal(result.status, 403);
  assert.equal(result.body.error, "bad_origin");
  // The Origin is checked before the body is read, so the refused request left the nonce unused.
  result = await post(good);
  assert.equal(result.status, 201);
  assert.deepEqual(result.body, {
    id: device.id,
    name: "Phone",
    kind: "phone",
  });
  result = await post(good);
  assert.equal(result.body.error, "bad_challenge");

  // Another session's nonce does not count.
  n = (await call("GET", "/api/devices/challenge", { user: "bob" })).body.nonce;
  result = await post({
    ...good,
    nonce: n,
    sig: await device.sign("register", n),
  });
  assert.equal(result.body.error, "bad_challenge");

  // Known again: 200. Another account: 409.
  n = await nonce();
  result = await post({
    ...good,
    nonce: n,
    sig: await device.sign("register", n),
  });
  assert.equal(result.status, 200);
  n = (await call("GET", "/api/devices/challenge", { user: "bob" })).body.nonce;
  result = await post(
    { ...good, nonce: n, sig: await device.sign("register", n) },
    { user: "bob" },
  );
  assert.equal(result.status, 409);

  // A bearer session registers a desktop and is bound to it.
  const token = await desktopLogin("alice");
  const desktop = await register({ bearer: token }, "phone", "Mac");
  const list = await call("GET", "/api/devices", { bearer: token });
  const mac = list.body.devices.find((d: Json) => d.id === desktop.id);
  assert.equal(mac.kind, "desktop");
  assert.equal(mac.current, true);
  assert.equal(mac.online, false);
  assert.equal(mac.platform, "test");
  const browserList = await call("GET", "/api/devices", { user: "alice" });
  assert.equal(browserList.body.devices.length, 2);
  assert.equal(
    browserList.body.devices.some((d: Json) => d.current),
    false,
  );

  // Rename and remove.
  assert.equal(
    (
      await call("PATCH", `/api/devices/${device.id}`, {
        user: "alice",
        body: { name: "Pixel" },
      })
    ).status,
    200,
  );
  assert.equal(
    (await call("DELETE", `/api/devices/${device.id}`, { user: "bob" })).status,
    404,
  );
  assert.equal(
    (await call("DELETE", `/api/devices/${desktop.id}`, { user: "alice" }))
      .status,
    200,
  );
  assert.equal(
    (await call("GET", "/api/auth/session", { bearer: token })).status,
    401,
  );
});

test("pairing claims: other account 404, expired 410, replay 409", async (t) => {
  const { call, clock, register, desktopLogin, openSignal } = await setup(t);
  const token = await desktopLogin("alice");
  const desktop = await register({ bearer: token }, "desktop", "Mac");
  const phone = await register({ user: "alice" }, "phone", "Phone");
  const tablet = await register({ user: "alice" }, "tablet", "Tablet");
  const bobPhone = await register({ user: "bob" }, "phone", "Bob");

  assert.equal(
    (await call("POST", "/api/pairings", { user: "alice", body: {} })).body
      .error,
    "not_a_desktop",
  );
  const pairing = await call("POST", "/api/pairings", {
    bearer: token,
    body: {},
  });
  assert.equal(pairing.status, 201);
  assert.equal(pairing.body.publicUrl, `${SITE}/p2p`);
  assert.equal(pairing.body.pairUrl, `${SITE}/connect`);
  assert.equal(pairing.body.expiresAt, clock.t + 5 * 60_000);
  const pairId = pairing.body.pairId as string;
  assert.equal(pairId.length, 24);

  const claim = (user: string, deviceId: string, id = pairId) =>
    call("POST", `/api/pairings/${id}/claim`, { user, body: { deviceId } });

  const foreign = await claim("bob", bobPhone.id);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.error, "unknown_pairing");

  assert.equal((await claim("alice", desktop.id)).body.error, "bad_device");

  const signal = await openSignal({ bearer: token }, desktop);
  const claimed = await claim("alice", phone.id);
  assert.equal(claimed.status, 200);
  assert.deepEqual(claimed.body, {
    desktop: { id: desktop.id, name: "Mac", publicKey: desktop.publicKey },
    online: true,
  });
  assert.equal((await claim("alice", phone.id)).status, 200); // the same device again
  const replay = await claim("alice", tablet.id);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, "pairing_used");

  // The desktop hears of the claim once.
  const polled = await call("GET", "/api/signal/poll?after=0&wait=0", {
    signal: signal.token,
  });
  assert.deepEqual(polled.body.messages, [
    { t: "pairing-claimed", pairId, deviceId: phone.id, name: "Phone" },
  ]);

  const second = await call("POST", "/api/pairings", {
    bearer: token,
    body: {},
  });
  clock.t += 5 * 60_000;
  const expired = await claim("alice", tablet.id, second.body.pairId);
  assert.equal(expired.status, 410);
  assert.equal(expired.body.error, "pairing_expired");

  // At most five open codes.
  for (let i = 0; i < 5; i++) {
    assert.equal(
      (await call("POST", "/api/pairings", { bearer: token, body: {} })).status,
      201,
    );
  }
  const tooMany = await call("POST", "/api/pairings", {
    bearer: token,
    body: {},
  });
  assert.equal(tooMany.status, 429);
  assert.ok(tooMany.headers.get("Retry-After"));
});

test("signaling: open, send, poll, ack, presence, refusals", async (t) => {
  const { db, call, clock, register, desktopLogin, openSignal } =
    await setup(t);
  const token = await desktopLogin("alice");
  const desktop = await register({ bearer: token }, "desktop", "Mac");
  const phone = await register({ user: "alice" }, "phone", "Phone");
  const bobPhone = await register({ user: "bob" }, "phone", "Bob");

  const desk = await openSignal({ bearer: token }, desktop);
  assert.deepEqual(desk.online, []);
  assert.equal(desk.expiresAt, clock.t + 12 * 60 * 60 * 1000);
  const mobile = await openSignal({ user: "alice" }, phone);
  assert.deepEqual(mobile.online, [desktop.id]);
  const bob = await openSignal({ user: "bob" }, bobPhone);

  // Bad signature, and a challenge for another account's device.
  const challenge = await call("POST", "/api/signal/challenge", {
    user: "alice",
    body: { deviceId: phone.id },
  });
  const badSig = await call("POST", "/api/signal/open", {
    user: "alice",
    body: {
      deviceId: phone.id,
      nonce: challenge.body.nonce,
      sig: await desktop.sign("signal", challenge.body.nonce, phone.id),
    },
  });
  assert.equal(badSig.body.error, "bad_signature");
  assert.equal(
    (
      await call("POST", "/api/signal/challenge", {
        user: "alice",
        body: { deviceId: bobPhone.id },
      })
    ).status,
    404,
  );

  const send = (signal: string, messages: unknown[]) =>
    call("POST", "/api/signal/send", { signal, body: { messages } });

  const sent = await send(mobile.token, [
    { to: desktop.id, sid: "session-1", data: { type: "offer", sdp: "v=0" } },
    { to: bobPhone.id, sid: "session-1", data: { type: "offer" } },
    { to: "AAAAAAAAAAAAAAAAAAAAAA", sid: "session-1", data: {} },
  ]);
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body.results, [
    { ok: true },
    { ok: false, code: "unavailable" },
    { ok: false, code: "unavailable" },
  ]);

  const first = await call("GET", "/api/signal/poll?after=0&wait=0", {
    signal: desk.token,
  });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.messages, [
    {
      t: "signal",
      from: phone.id,
      sid: "session-1",
      data: { type: "offer", sdp: "v=0" },
    },
  ]);
  assert.deepEqual(first.body.online, [phone.id]);
  assert.ok(first.body.cursor > 0);
  // Not acknowledged yet: delivered again.
  const again = await call("GET", "/api/signal/poll?after=0&wait=0", {
    signal: desk.token,
  });
  assert.equal(again.body.messages.length, 1);
  // Acknowledged: gone.
  const acked = await call(
    "GET",
    `/api/signal/poll?after=${first.body.cursor}&wait=0`,
    {
      signal: desk.token,
    },
  );
  assert.deepEqual(acked.body.messages, []);
  assert.equal(acked.body.cursor, first.body.cursor);
  assert.equal(await countMessages(), 0);

  // Bob cannot reach alice's desktop.
  assert.deepEqual(
    (await send(bob.token, [{ to: desktop.id, sid: "session-2", data: {} }]))
      .body.results,
    [{ ok: false, code: "unavailable" }],
  );

  // Malformed sid: the whole request is refused.
  assert.equal(
    (await send(mobile.token, [{ to: desktop.id, sid: "x", data: {} }])).status,
    400,
  );
  assert.equal((await send(mobile.token, [])).status, 400);

  // A long poll returns as soon as a message arrives.
  const started = performance.now();
  const waiting = call(
    "GET",
    `/api/signal/poll?after=${first.body.cursor}&wait=10`,
    {
      signal: desk.token,
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  await send(mobile.token, [
    { to: desktop.id, sid: "session-1", data: { candidate: "c" } },
  ]);
  const woke = await waiting;
  assert.ok(performance.now() - started < 3000, "returned early");
  assert.equal(woke.body.messages.length, 1);
  assert.equal(woke.body.messages[0].data.candidate, "c");

  // A device that stopped polling is offline, and unavailable.
  clock.t += 36_000;
  await call("GET", "/api/signal/poll?wait=0", { signal: mobile.token });
  assert.deepEqual(
    (await send(mobile.token, [{ to: desktop.id, sid: "session-3", data: {} }]))
      .body.results,
    [{ ok: false, code: "unavailable" }],
  );
  const listed = await call("GET", "/api/devices", { user: "alice" });
  assert.equal(
    listed.body.devices.find((d: Json) => d.id === phone.id).online,
    true,
  );
  assert.equal(
    listed.body.devices.find((d: Json) => d.id === desktop.id).online,
    false,
  );

  // Opening again replaces the older token.
  const reopened = await openSignal({ user: "alice" }, phone);
  assert.equal(
    (await call("GET", "/api/signal/poll?wait=0", { signal: mobile.token }))
      .status,
    401,
  );
  assert.equal(
    (await call("GET", "/api/signal/poll?wait=0", { signal: "nope" })).status,
    401,
  );

  // Burst limit: 240 messages in ten seconds.
  const batch = Array.from({ length: 64 }, (_, i) => ({
    to: desktop.id,
    sid: `burst-${String(i).padStart(4, "0")}`,
    data: {},
  }));
  for (let i = 0; i < 3; i++)
    assert.equal((await send(reopened.token, batch)).status, 200);
  const limited = await send(reopened.token, batch);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("Retry-After")) > 0);

  // Removing the desktop: its signaling answers 403, the phone hears of it.
  await call("GET", "/api/signal/poll?wait=0", { signal: desk.token });
  assert.equal(
    (await call("DELETE", `/api/devices/${desktop.id}`, { user: "alice" }))
      .status,
    200,
  );
  const revoked = await call("GET", "/api/signal/poll?wait=0", {
    signal: desk.token,
  });
  assert.equal(revoked.status, 403);
  assert.equal(revoked.body.error, "device_revoked");
  assert.equal(
    (await send(desk.token, [{ to: phone.id, sid: "session-4", data: {} }]))
      .status,
    403,
  );
  const told = await call("GET", "/api/signal/poll?wait=0", {
    signal: reopened.token,
  });
  assert.deepEqual(told.body.messages.at(-1), {
    t: "revoked",
    deviceId: desktop.id,
  });
  const reChallenge = await call("POST", "/api/signal/challenge", {
    user: "alice",
    body: { deviceId: desktop.id },
  });
  assert.equal(reChallenge.status, 403);
  assert.equal(reChallenge.body.error, "device_revoked");

  async function countMessages() {
    const row = await db
      .selectFrom("p2p_message")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("to_device", "=", desktop.id)
      .executeTakeFirst();
    return Number(row?.n ?? 0);
  }
});

test("signaling: a message queued here wakes a waiting poll before its next look", async (t) => {
  // Looks a minute apart: only the wake-up can return the poll in time.
  const { call, register, desktopLogin, openSignal } = await setup(t, {
    pollIntervalMs: 60_000,
  });
  const token = await desktopLogin("alice");
  const desktop = await register({ bearer: token }, "desktop", "Mac");
  const phone = await register({ user: "alice" }, "phone", "Phone");
  const desk = await openSignal({ bearer: token }, desktop);
  const mobile = await openSignal({ user: "alice" }, phone);

  const started = performance.now();
  const waiting = call("GET", "/api/signal/poll?after=0&wait=20", {
    signal: desk.token,
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const sent = await call("POST", "/api/signal/send", {
    signal: mobile.token,
    body: {
      messages: [
        {
          to: desktop.id,
          sid: "session-1",
          data: { type: "offer", sdp: "v=0" },
        },
      ],
    },
  });
  assert.deepEqual(sent.body.results, [{ ok: true }]);
  const woke = await waiting;
  assert.ok(
    performance.now() - started < 2000,
    "the poll returned with the message, not at its next look",
  );
  assert.equal(woke.body.messages.length, 1);
  assert.equal(woke.body.messages[0].data.type, "offer");

  // A poll for another device is not woken by it, and still ends by its own wait.
  const other = call("GET", "/api/signal/poll?after=0&wait=1", {
    signal: mobile.token,
  });
  await call("POST", "/api/signal/send", {
    signal: mobile.token,
    body: {
      messages: [
        { to: desktop.id, sid: "session-1", data: { candidate: "c" } },
      ],
    },
  });
  const quiet = await other;
  assert.equal(quiet.status, 200);
  assert.deepEqual(quiet.body.messages, []);
});

test("ice: STUN by default, Cloudflare TURN when configured, :53 dropped", async () => {
  const none = await iceServers({}, fetch, () => {});
  assert.deepEqual(none, {
    iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }],
    ttl: 3600,
  });

  let asked: { url: string; init: RequestInit } | undefined;
  const fake = (async (url: string, init: RequestInit) => {
    asked = { url, init };
    return Response.json({
      iceServers: [
        {
          urls: [
            "stun:stun.cloudflare.com:3478",
            "stun:stun.cloudflare.com:53",
          ],
        },
        {
          urls: [
            "turn:turn.cloudflare.com:3478?transport=udp",
            "turn:turn.cloudflare.com:53?transport=udp",
            "turns:turn.cloudflare.com:443?transport=tcp",
          ],
          username: "u",
          credential: "c",
        },
      ],
    });
  }) as unknown as typeof fetch;
  const withTurn = await iceServers(
    {
      CLOUDFLARE_TURN_KEY_ID: "key1",
      CLOUDFLARE_TURN_API_TOKEN: "tok",
      P2P_STUN: "stun:a:1, stun:b:2",
    },
    fake,
    () => {},
  );
  assert.equal(
    asked?.url,
    "https://rtc.live.cloudflare.com/v1/turn/keys/key1/credentials/generate-ice-servers",
  );
  assert.equal(
    new Headers(asked?.init.headers).get("Authorization"),
    "Bearer tok",
  );
  assert.deepEqual(JSON.parse(String(asked?.init.body)), { ttl: 3600 });
  assert.deepEqual(withTurn.iceServers, [
    { urls: ["stun:a:1", "stun:b:2"] },
    { urls: ["stun:stun.cloudflare.com:3478"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "u",
      credential: "c",
    },
  ]);

  const failing = (async () =>
    new Response("no", { status: 500 })) as unknown as typeof fetch;
  const fallback = await iceServers(
    { CLOUDFLARE_TURN_KEY_ID: "k", CLOUDFLARE_TURN_API_TOKEN: "t" },
    failing,
    () => {},
  );
  assert.equal(fallback.iceServers.length, 1);
});

test("ice route needs a session", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("GET", "/api/ice")).status, 401);
  const ok = await call("GET", "/api/ice", { user: "alice" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.iceServers[0].urls[0], "stun:stun.cloudflare.com:3478");
});
