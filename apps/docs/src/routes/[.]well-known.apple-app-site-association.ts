import { createFileRoute } from "@tanstack/react-router";
import { appLinksResponse, appleAppSiteAssociation } from "@/lib/appLinks";

export const Route = createFileRoute("/.well-known/apple-app-site-association")(
  {
    server: {
      handlers: {
        GET: () =>
          appLinksResponse(appleAppSiteAssociation(process.env.APPLE_TEAM_ID)),
      },
    },
  },
);
