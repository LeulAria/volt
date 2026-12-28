import {
  createFileRoute,
  Link,
  notFound,
  redirect,
} from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { staticFunctionMiddleware } from "@tanstack/start-static-server-functions";
import browserCollections from "collections/browser";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import { MessageSquareWarning, SquarePen } from "lucide-react";
import { Suspense } from "react";
import {
  DocsSidebarFooter,
  docsSidebarComponents,
} from "@/components/docs/sidebar";
import { getMDXComponents } from "@/components/mdx";
import { DOCS_REDIRECTS } from "@/lib/docsSections";
import { baseOptions } from "@/lib/layout.shared";
import { docsPageLinks, docsPageMeta, docsPagePath } from "@/lib/seo";
import { gitConfig } from "@/lib/shared";
import { getPageMarkdownUrl, source } from "@/lib/source";

export const Route = createFileRoute("/docs/$")({
  component: Page,
  loader: async ({ params }) => {
    // Pages that moved into sections (the host also redirects these: vite.config.ts).
    const moved = DOCS_REDIRECTS[(params._splat ?? "").replace(/\/$/, "")];
    if (moved) {
      throw redirect({
        to: "/docs/$",
        params: { _splat: moved },
        statusCode: 308,
        replace: true,
      });
    }
    const slugs = params._splat?.split("/").filter(Boolean) ?? [];
    const data = await loader({ data: slugs });
    await clientLoader.preload(data.path);
    return data;
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const slugPath = docsPagePath(loaderData.slugs);
    return {
      meta: [
        ...docsPageMeta({
          pageTitle: loaderData.seoTitle,
          pageDescription: loaderData.seoDescription,
          slugPath,
        }),
      ] as Array<Record<string, unknown> & { title?: string }>,
      links: [...docsPageLinks(slugPath)],
    };
  },
});

const loader = createServerFn({
  method: "GET",
})
  .inputValidator((slugs: string[]) => slugs)
  .middleware([staticFunctionMiddleware])
  .handler(async ({ data: slugs }) => {
    const page = source.getPage(slugs);
    if (!page) throw notFound();

    const seoTitle = page.data.title?.trim() || "Documentation";
    const seoDescription =
      page.data.description?.trim() ||
      "Documentation for Volt — the agentic development workspace, editor, Git, and AI coding agents.";

    return {
      path: page.path,
      markdownUrl: getPageMarkdownUrl(page).url,
      pageTree: await source.serializePageTree(source.getPageTree()),
      slugs,
      seoTitle,
      seoDescription,
    };
  });

/** Where the docs' MDX files live in the repository. */
const DOCS_CONTENT_DIR = "apps/docs/content/docs";

function LaunchLoopBadge() {
  return (
    <a
      href="https://www.launchandloop.com/product/volt"
      target="_blank"
      rel="dofollow noopener"
      className="mt-8 inline-block"
    >
      <img
        src="https://www.launchandloop.com/api/badge/volt?theme=dark"
        alt="Volt on Launch & Loop"
        width={170}
        height={46}
      />
    </a>
  );
}

const clientLoader = browserCollections.docs.createClientLoader({
  component(
    { toc, frontmatter, default: MDX },
    // you can define props for the component
    {
      markdownUrl,
      path,
    }: {
      markdownUrl: string;
      path: string;
    },
  ) {
    const repoUrl = `https://github.com/${gitConfig.user}/${gitConfig.repo}`;
    const file = `${DOCS_CONTENT_DIR}/${path}`;
    const githubUrl = `${repoUrl}/blob/${gitConfig.branch}/${file}`;
    const editUrl = `${repoUrl}/edit/${gitConfig.branch}/${file}`;
    return (
      <DocsPage
        toc={toc}
        className="docs-article max-w-[856px]"
        breadcrumb={{ includeSeparator: true }}
        tableOfContent={{ style: "clerk" }}
        footer={{ children: <LaunchLoopBadge /> }}
      >
        <DocsTitle>{frontmatter.title}</DocsTitle>
        <DocsDescription className="docs-lead">
          {frontmatter.description}
        </DocsDescription>
        <div className="flex flex-row flex-wrap items-center gap-2 border-b pb-5">
          <MarkdownCopyButton markdownUrl={markdownUrl} />
          <ViewOptionsPopover markdownUrl={markdownUrl} githubUrl={githubUrl} />
        </div>
        <DocsBody className="docs-body">
          <MDX components={getMDXComponents()} />
        </DocsBody>
        <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-2 border-t pt-5 text-sm text-fd-muted-foreground">
          <a
            href={editUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1.5 transition-colors hover:text-fd-foreground"
          >
            <SquarePen className="size-3.5" aria-hidden="true" />
            Edit this page on GitHub
          </a>
          <a
            href={`${repoUrl}/issues/new`}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1.5 transition-colors hover:text-fd-foreground"
          >
            <MessageSquareWarning className="size-3.5" aria-hidden="true" />
            Report a problem with this page
          </a>
        </div>
      </DocsPage>
    );
  },
});

function Page() {
  const loaderData = Route.useLoaderData();
  // Loader always resolves before this route renders; head() may run without loaderData.
  const { pageTree, path, markdownUrl } = useFumadocsLoader(
    loaderData as NonNullable<typeof loaderData>,
  );

  return (
    <DocsLayout
      {...baseOptions()}
      tree={pageTree}
      sidebar={{
        defaultOpenLevel: 1,
        className: "docs-sidebar",
        components: docsSidebarComponents,
        footer: <DocsSidebarFooter />,
      }}
    >
      <Link to={markdownUrl} hidden />
      <Suspense>
        {clientLoader.useContent(path, { markdownUrl, path })}
      </Suspense>
    </DocsLayout>
  );
}
