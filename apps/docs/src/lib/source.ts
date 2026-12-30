import { docs } from "collections/server";
import { type InferPageType, loader } from "fumadocs-core/source";
import { lucideIconsPlugin } from "fumadocs-core/source/lucide-icons";
import { createElement } from "react";
import { BrandIcon } from "@/components/docs/providerGrid";
import { docsSectionTitle } from "./docsSections";
import { docsContentRoute, docsRoute } from "./shared";

type IconNode = { icon?: unknown };

/** Resolves `brand:<id>` page icons to the provider's mark before the lucide plugin sees them. */
function brandIconsPlugin() {
  const replace = <T extends IconNode>(node: T): T => {
    if (typeof node.icon === "string" && node.icon.startsWith("brand:")) {
      node.icon = createElement(BrandIcon, { id: node.icon.slice(6) });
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
  // `icon: brand:<id>` (provider pages) is the provider's mark; any other name is a lucide icon
  plugins: [brandIconsPlugin(), lucideIconsPlugin()],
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
