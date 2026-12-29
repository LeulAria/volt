"use client";
import { create } from "@orama/orama";
import { useDocsSearch } from "fumadocs-core/search/client";
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogFooter,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SharedProps,
} from "fumadocs-ui/components/dialog/search";
import { useI18n } from "fumadocs-ui/contexts/i18n";

function initOrama() {
  return create({
    schema: { _: "string" },
    // https://docs.orama.com/docs/orama-js/supported-languages
    language: "english",
  });
}

function NoResults() {
  return (
    <div className="px-4 py-10 text-center text-sm text-fd-muted-foreground">
      <p className="font-medium text-fd-foreground">No results</p>
      <p className="mt-1">
        Try a setting ID such as <code>volt.agent</code>, a feature name, or
        fewer words.
      </p>
    </div>
  );
}

/**
 * Docs search (⌘K / Ctrl+K). The index is the prerendered /api/search file: every page's title,
 * description, headings and text, searched in the browser with Orama. A result shows its section and
 * page above the matching heading or sentence.
 */
export default function DefaultSearchDialog(props: SharedProps) {
  const { locale } = useI18n(); // (optional) for i18n
  const { search, setSearch, query } = useDocsSearch({
    type: "static",
    initOrama,
    locale,
  });

  return (
    <SearchDialog
      search={search}
      onSearchChange={setSearch}
      isLoading={query.isLoading}
      {...props}
    >
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput placeholder="Search the Volt docs" />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList
          items={query.data !== "empty" ? query.data : null}
          Empty={NoResults}
        />
        <SearchDialogFooter className="flex items-center gap-4 border-t text-xs text-fd-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <kbd className="docs-key">↑</kbd>
            <kbd className="docs-key">↓</kbd>
            Move
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="docs-key">↵</kbd>
            Open
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="docs-key">Esc</kbd>
            Close
          </span>
          <span className="ms-auto max-sm:hidden">
            Titles, headings and page text
          </span>
        </SearchDialogFooter>
      </SearchDialogContent>
    </SearchDialog>
  );
}
