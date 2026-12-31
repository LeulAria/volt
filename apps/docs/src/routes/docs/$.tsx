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
  PageBreadcrumb,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import { ArrowDownToLine, MessageSquareWarning, SquarePen } from "lucide-react";
import { Suspense } from "react";
import { DocsHomeIntro } from "@/components/docs/home";
import { DocsPager } from "@/components/docs/pager";
import {
  DocsSidebarFooter,
  docsSidebarComponents,
} from "@/components/docs/sidebar";
import { DocsTopBar } from "@/components/docs/topBar";
import { TryVoltButton } from "@/components/download/tryVolt";
import { getMDXComponents } from "@/components/mdx";
import { DOCS_REDIRECTS } from "@/lib/docsSections";
import { docsOptions } from "@/lib/layout.shared";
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
/** The docs home, in that folder. */
const DOCS_HOME_FILE = "index.mdx";
/** The install page, which has a download button under its description. */
const DOCS_INSTALL_FILE = "get-started/install.mdx";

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
    const feedback = (
      <div className="docs-feedback">
        <a href={editUrl} target="_blank" rel="noreferrer noopener">
          <SquarePen aria-hidden="true" />
          Edit this page on GitHub
        </a>
        <a
          href={`${repoUrl}/issues/new`}
          target="_blank"
          rel="noreferrer noopener"
        >
          <MessageSquareWarning aria-hidden="true" />
          Report a problem with this page
        </a>
      </div>
    );

    // The docs home opens with its own title, search and three ways in, across the full width.
    if (path === DOCS_HOME_FILE) {
      return (
        <DocsPage
          full
          className="docs-article docs-home max-w-[1168px]"
          breadcrumb={{ enabled: false }}
          tableOfContentPopover={{ enabled: false }}
          footer={{ enabled: false }}
        >
          <DocsHomeIntro />
          <DocsBody className="docs-body docs-home-body">
            <MDX components={getMDXComponents()} />
          </DocsBody>
          {/* The home is the first page: Next leads on to Install Volt. */}
          <div className="docs-home-pager">
            <DocsPager />
          </div>
          {feedback}
        </DocsPage>
      );
    }

    return (
      <DocsPage
        toc={toc}
        className="docs-article max-w-[752px] xl:max-w-[784px]"
        breadcrumb={{ enabled: false }}
        footer={{ component: <DocsPager /> }}
      >
        <header className="docs-head">
          <div className="docs-head-top">
            <div className="docs-head-title">
              <PageBreadcrumb className="docs-eyebrow" />
              <DocsTitle>{frontmatter.title}</DocsTitle>
            </div>
            <div className="docs-actions">
              <MarkdownCopyButton markdownUrl={markdownUrl} />
              <ViewOptionsPopover
                markdownUrl={markdownUrl}
                githubUrl={githubUrl}
              />
            </div>
          </div>
          <DocsDescription className="docs-lead">
            {frontmatter.description}
          </DocsDescription>
          {path === DOCS_INSTALL_FILE ? (
            <div className="docs-head-cta">
              <Link to="/download" className="docs-head-download">
                <ArrowDownToLine aria-hidden="true" className="size-4" />
                Download Volt
              </Link>
              {/* Or run it from npm without installing: the same dialog as the download page. */}
              <TryVoltButton bare className="docs-head-quick" />
            </div>
          ) : null}
        </header>
        <DocsBody className="docs-body">
          <MDX components={getMDXComponents()} />
        </DocsBody>
        {feedback}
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
    <div className="docs-shell">
      <DocsTopBar />
      <DocsLayout
        {...docsOptions()}
        tree={pageTree}
        sidebar={{
          defaultOpenLevel: 1,
          collapsible: false,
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
    </div>
  );
}
