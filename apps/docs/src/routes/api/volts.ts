import { createFileRoute } from "@tanstack/react-router";
import { parseVoltAddress } from "@/lib/voltAddress";

/**
 * A signed-in person's saved Volt addresses. GET lists them, POST { name, address } adds one,
 * DELETE ?id= removes one. Every query is scoped to the session's user.
 */

const MAX_VOLTS = 50;
const MAX_NAME = 60;
const MAX_ADDRESS = 2000;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A write must come from a page of this site: the session cookie alone is not proof of intent. */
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

async function handle(request: Request): Promise<Response> {
  try {
    const { sessionUser } = await import("@/server/siteAuth");
    const { getDb } = await import("@/server/siteDb");
    const user = await sessionUser(request);
    if (!user) return json({ message: "Sign in first." }, 401);
    const db = await getDb();

    const list = async () =>
      json({
        volts: (
          await db
            .selectFrom("site_volt")
            .select(["id", "name", "address", "created_at"])
            .where("user_id", "=", user.id)
            .orderBy("created_at", "asc")
            .execute()
        ).map((row) => ({
          id: row.id,
          name: row.name,
          address: row.address,
          createdAt: Number(row.created_at),
        })),
      });

    if (request.method === "GET") return list();
    if (!sameOrigin(request)) return json({ message: "Not allowed." }, 403);

    if (request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        name?: unknown;
        address?: unknown;
      } | null;
      const rawAddress = typeof body?.address === "string" ? body.address : "";
      const url =
        rawAddress.length <= MAX_ADDRESS
          ? parseVoltAddress(rawAddress)
          : undefined;
      if (!url)
        return json(
          {
            message:
              "Enter a web address that starts with http:// or https://.",
          },
          400,
        );
      const name =
        (typeof body?.name === "string" ? body.name : "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, MAX_NAME) || url.host;
      const existing = await db
        .selectFrom("site_volt")
        .select(["id", "address"])
        .where("user_id", "=", user.id)
        .execute();
      if (existing.some((row) => row.address === url.href))
        return json({ message: "That address is already in your list." }, 409);
      if (existing.length >= MAX_VOLTS)
        return json(
          { message: `You can save up to ${MAX_VOLTS} addresses.` },
          400,
        );
      await db
        .insertInto("site_volt")
        .values({
          id: crypto.randomUUID(),
          user_id: user.id,
          name,
          address: url.href,
          created_at: Date.now(),
        })
        .execute();
      return list();
    }

    if (request.method === "DELETE") {
      const id = new URL(request.url).searchParams.get("id") ?? "";
      await db
        .deleteFrom("site_volt")
        .where("user_id", "=", user.id)
        .where("id", "=", id)
        .execute();
      return list();
    }
    return json({ message: "Method not allowed." }, 405);
  } catch (error) {
    console.error("[volts]", error);
    return json({ message: "Your Volts are not available right now." }, 503);
  }
}

export const Route = createFileRoute("/api/volts")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
      DELETE: ({ request }) => handle(request),
    },
  },
});
