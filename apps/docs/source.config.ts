import { remarkMdxMermaid } from "fumadocs-core/mdx-plugins";
import {
  defineConfig,
  defineDocs,
  frontmatterSchema,
} from "fumadocs-mdx/config";
import { z } from "zod";

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    // `keywords`: words people search for that are not in the title (fed to the search index)
    schema: frontmatterSchema.extend({
      keywords: z.array(z.string()).optional(),
    }),
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
});

export default defineConfig({
  mdxOptions: {
    // ```mermaid code blocks become <Mermaid chart="..." /> (components/docs/mermaid.tsx), drawn as diagrams.
    remarkPlugins: [remarkMdxMermaid],
    // Search text comes from prose and headings. Without this, a self-closing component such as
    // <Card title=... href=... /> is indexed as one block of its attributes ("card title: ... href: ...").
    remarkStructureOptions: { mdxTypes: () => false },
  },
});
