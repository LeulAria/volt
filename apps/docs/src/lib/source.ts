import { docs } from "collections/server";
import { type InferPageType, loader } from "fumadocs-core/source";
import { lucideIconsPlugin } from "fumadocs-core/source/lucide-icons";
import { docsSectionTitle } from "./docsSections";
import { docsContentRoute, docsRoute } from "./shared";

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: docsRoute,
  plugins: [lucideIconsPlugin()],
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
