/**
 * The files Apple and Android read before they let the phone app open `https://getvolt.dev/open`.
 * They name who signed the app, which only the release setup knows (docs/releasing.md), so the ids come
 * from the environment and the files don't exist without them.
 */

const APP_ID = "com.voltadk.volt";

export function appleAppSiteAssociation(teamId: string | undefined) {
  const team = teamId?.trim();
  if (!team || !/^[A-Z0-9]{10}$/.test(team)) return undefined;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${team}.${APP_ID}`],
          components: [
            // `?browser` asks for the page, not the app.
            { "/": "/open", "?": { browser: "*" }, exclude: true },
            { "/": "/open" },
          ],
        },
      ],
    },
  };
}

export function androidAssetLinks(fingerprints: string | undefined) {
  const certs = (fingerprints ?? "")
    .split(",")
    .map((cert) => cert.replace(/[^0-9a-f]/gi, "").toUpperCase())
    .filter((cert) => cert.length === 64)
    .map((cert) => (cert.match(/../g) ?? []).join(":"));
  if (!certs.length) return undefined;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: APP_ID,
        sha256_cert_fingerprints: certs,
      },
    },
  ];
}

/** The file as JSON (Apple's has no extension to tell its type from), or a 404. */
export function appLinksResponse(body: unknown): Response {
  return body
    ? Response.json(body, {
        headers: { "Cache-Control": "public, max-age=3600" },
      })
    : new Response("Not found", { status: 404 });
}
