import { defineConfig, defineDocs } from "fumadocs-mdx/config";

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
});

export default defineConfig({
  mdxOptions: {
    // Search text comes from prose and headings. Without this, a self-closing component such as
    // <Card title=... href=... /> is indexed as one block of its attributes ("card title: ... href: ...").
    remarkStructureOptions: { mdxTypes: () => false },
  },
});
