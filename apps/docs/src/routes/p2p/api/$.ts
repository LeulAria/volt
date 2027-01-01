import { createFileRoute } from "@tanstack/react-router";

/**
 * Volt over P2P's control plane at /p2p/api/* (docs/volt/p2p-getvolt.md): desktop sign-in,
 * devices, pairing tickets, ICE servers and HTTP signaling. The logic is in
 * src/server/p2p/controlPlane.ts, loaded here on a request so none of it reaches the browser.
 */
async function handle(request: Request): Promise<Response> {
  try {
    const { handleP2p } = await import("@/server/p2p/site");
    return await handleP2p(request);
  } catch (error) {
    console.error("[p2p]", error);
    return Response.json(
      {
        error: "unavailable",
        message: "Volt over P2P is not available right now.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const Route = createFileRoute("/p2p/api/$")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
      PATCH: ({ request }) => handle(request),
      DELETE: ({ request }) => handle(request),
    },
  },
});
