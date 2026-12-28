import { createFileRoute } from "@tanstack/react-router";
import { markdownResponse, pageMarkdown } from "@/lib/agentMarkdown";

/** /login as Markdown, for agents (also what `Accept: text/markdown` on /login returns). */
export const Route = createFileRoute("/login.md")({
  server: {
    handlers: {
      GET: async () => markdownResponse((await pageMarkdown("/login")) ?? ""),
    },
  },
});
