import { docs } from "collections/server";
import { type InferPageType, loader } from "fumadocs-core/source";
import { createElement } from "react";
import { ChatAppIcon } from "@/components/docs/chatAppIcon";
import { lucideName, NavIcon } from "@/components/docs/navIcon";
import { BrandIcon } from "@/components/docs/providerGrid";
import { VoltIcon } from "@/components/docs/voltIcons";
import { docsSectionTitle } from "./docsSections";
import { docsContentRoute, docsRoute } from "./shared";

type IconNode = { icon?: unknown };

/**
 * Resolves `brand:<id>` page icons to the provider's mark, `chat:<id>` to a chat app's mark
 * (chatAppIcon.tsx), `volt:<id>` to voltIcons.tsx, and any lucide name (`GitBranch`, or
 * `aria:lucide:git-branch`) to a coloured 1.3px line icon (navIcon.tsx).
 */
function brandIconsPlugin() {
  const replace = <T extends IconNode>(node: T): T => {
    if (typeof node.icon === "string" && node.icon.startsWith("brand:")) {
      node.icon = createElement(BrandIcon, { id: node.icon.slice(6) });
    } else if (typeof node.icon === "string" && node.icon.startsWith("chat:")) {
      node.icon = createElement(ChatAppIcon, { id: node.icon.slice(5) });
    } else if (typeof node.icon === "string" && node.icon.startsWith("volt:")) {
      node.icon = createElement(VoltIcon, { id: node.icon.slice(5) });
    } else if (typeof node.icon === "string") {
      const name = lucideName(node.icon);
      node.icon = name ? createElement(NavIcon, { name }) : undefined;
    }
    return node;
  };
  return {
    name: "volt:brand-icons",
    transformPageTree: { file: replace, folder: replace, separator: replace },
  };
}

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: docsRoute,
  // `icon: brand:<id>` (provider pages) is the provider's mark, `chat:<id>` a chat app's; any other name is a coloured lucide line icon (navIcon.tsx)
  plugins: [brandIconsPlugin()],
  pageTree: {
    transformers: [
      {
        // A section's name in the sidebar, the breadcrumb and search results comes from
        // docsSections.ts, whatever its folder's meta.json says.
        folder(node, folderPath) {
          const title = docsSectionTitle(folderPath);
          return title ? { ...node, name: title } : node;
        },
      },
    ],
  },
});

export function getPageMarkdownUrl(page: InferPageType<typeof source>) {
  const segments = [...page.slugs, "content.md"];

  return {
    segments,
    url: `${docsContentRoute}/${segments.join("/")}`,
  };
}

export async function getLLMText(page: InferPageType<typeof source>) {
  const processed = await page.data.getText("processed");

  return `# ${page.data.title} (${page.url})

${processed}`;
}
