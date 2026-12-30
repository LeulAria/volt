import { createFileRoute } from "@tanstack/react-router";
import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/source";

const server = createFromSource(source, {
  // https://docs.orama.com/docs/orama-js/supported-languages
  language: "english",
  // A page's `keywords` (synonyms and task phrases) are searched as one extra line of its text, so
  // "api key" or "local model" finds the provider pages even where the page never uses those words. The
  // description stays as written: it is the result's snippet.
  buildIndex(page) {
    const keywords = (page.data as { keywords?: string[] }).keywords ?? [];
    const data = page.data.structuredData;
    return {
      id: page.url,
      url: page.url,
      title: page.data.title ?? "",
      description: page.data.description,
      structuredData: keywords.length
        ? {
            ...data,
            contents: [
              ...data.contents,
              {
                heading: undefined,
                content: `Also known as: ${keywords.join(", ")}`,
              },
            ],
          }
        : data,
    };
  },
});

export const Route = createFileRoute("/api/search")({
  server: {
    handlers: {
      GET: () => server.staticGET(),
    },
  },
});
