import { Accordion, Accordions } from "fumadocs-ui/components/accordion";
import { File, Files, Folder } from "fumadocs-ui/components/files";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import { ImageZoom } from "fumadocs-ui/components/image-zoom";
import { TypeTable } from "fumadocs-ui/components/type-table";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import type { ComponentProps } from "react";
import { Callout } from "@/components/docs/callout";
import {
  BetaNote,
  ProviderChips,
  SectionCard,
  SectionCards,
  StartStep,
  StartSteps,
  TaskFinder,
} from "@/components/docs/homeSections";
import { Mermaid } from "@/components/docs/mermaid";
import { ProviderGrid } from "@/components/docs/providerGrid";
import { Screenshot } from "@/components/docs/screenshot";

/**
 * Every docs page can use these without importing them: the defaults (Callout, Cards/Card, code
 * blocks, tables, headings) plus Steps/Step, Tabs/Tab, Accordions/Accordion, Files/Folder/File and
 * TypeTable, Screenshot (components/docs/screenshot.tsx), ProviderGrid (components/docs/providerGrid.tsx) and the docs
 * home's SectionCards/SectionCard, StartSteps/StartStep, ProviderChips and TaskFinder (components/docs/homeSections.tsx).
 * Callout is the site's own (components/docs/callout.tsx).
 */
export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    // Any image in a page opens at full size on a click.
    img: (props) => (
      <ImageZoom {...(props as ComponentProps<typeof ImageZoom>)} />
    ),
    Accordion,
    Accordions,
    Callout,
    File,
    BetaNote,
    Files,
    Folder,
    Mermaid,
    ProviderChips,
    ProviderGrid,
    Screenshot,
    SectionCard,
    SectionCards,
    StartStep,
    StartSteps,
    Step,
    Steps,
    Tab,
    Tabs,
    TaskFinder,
    TypeTable,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
