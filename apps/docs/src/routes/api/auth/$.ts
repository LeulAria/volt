import { createFileRoute } from "@tanstack/react-router";

/**
 * Better Auth's endpoints: /api/auth/sign-in/social, /api/auth/callback/google,
 * /api/auth/get-session, /api/auth/sign-out, /api/auth/ok and the rest. The server code is loaded
 * here, on a request, so none of it reaches the browser bundle or a prerender.
 */
async function handle(request: Request): Promise<Response> {
  try {
    const { getAuth } = await import("@/server/siteAuth");
    return await (await getAuth()).handler(request);
  } catch (error) {
    console.error("[auth]", error);
    return Response.json(
      { message: "Sign-in is not available right now." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
    },
  },
});
