import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { DocsSidebarLinks } from "@/components/docs/sidebar";
import { DocsNavTitle } from "@/components/docs/topBar";
import { DISCORD_URL, DiscordIcon } from "@/components/landing/install";
import { appName, docsRoute, gitConfig } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      // JSX supported
      title: appName,
    },
    links: [
      {
        type: "icon",
        label: "Volt on Discord",
        text: "Discord",
        url: DISCORD_URL,
        icon: <DiscordIcon />,
        external: true,
      },
    ],
    githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
  };
}

/** The docs' own: the bolt with "Docs" in the phone bar, and the site links above the sections. */
export function docsOptions(): BaseLayoutProps {
  const base = baseOptions();
  return {
    ...base,
    nav: { title: <DocsNavTitle />, url: docsRoute },
    links: [
      { type: "custom", children: <DocsSidebarLinks /> },
      ...(base.links ?? []),
    ],
  };
}
