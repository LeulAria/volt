import { createFileRoute } from "@tanstack/react-router";
import { androidAssetLinks, appLinksResponse } from "@/lib/appLinks";

export const Route = createFileRoute("/.well-known/assetlinks.json")({
  server: {
    handlers: {
      GET: () =>
        appLinksResponse(androidAssetLinks(process.env.ANDROID_CERT_SHA256)),
    },
  },
});
