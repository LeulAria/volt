import type { SVGProps } from "react";

/*
 * One outlined icon set for the tools Volt replaces and the models it runs: a 24px grid, a 2px round
 * stroke, no fills. Most paths are Tabler Icons (MIT, tabler.io/icons); Claude, Gemini, Ollama,
 * Postman, n8n and Excalidraw have no Tabler glyph, so they are drawn here in the same style.
 * The hero's opening (heroIcons.tsx) and the footer marquee both draw from this list.
 */

export type LineIconId = keyof typeof LINE_ICONS;

type LineIconDef = {
  label: string;
  /** What it is in Volt's story: an app Volt replaces, or a model it runs. */
  kind: "tool" | "model";
  /** For tools: the part of Volt that does its job. */
  in?: string;
  d: readonly string[];
};

export const LINE_ICONS = {
  figma: {
    label: "Figma",
    kind: "tool",
    in: "Design Canvas",
    d: [
      "M15 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
      "M6 3m0 3a3 3 0 0 1 3 -3h6a3 3 0 0 1 3 3v0a3 3 0 0 1 -3 3h-6a3 3 0 0 1 -3 -3z",
      "M9 9a3 3 0 0 0 0 6h3m-3 0a3 3 0 1 0 3 3v-15",
    ],
  },
  vscode: {
    label: "VS Code",
    kind: "tool",
    in: "the editor",
    d: [
      "M16 3v18l4 -2.5v-13z",
      "M9.165 13.903l-4.165 3.597l-2 -1l4.333 -4.5m1.735 -1.802l6.932 -7.198v5l-4.795 4.141",
      "M16 16.5l-11 -10l-2 1l13 13.5",
    ],
  },
  excalidraw: {
    label: "Excalidraw",
    kind: "tool",
    in: "Canvas",
    d: [
      "M14 4l6 6l-8 8h-6v-6z",
      "M12 6l6 6",
      "M3 21c1.5 -1 3 -1 4.5 0s3 1 4.5 0",
    ],
  },
  postman: {
    label: "Postman",
    kind: "tool",
    in: "Volt Client",
    d: ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M9 15l6 -6", "M11 9h4v4"],
  },
  n8n: {
    label: "n8n",
    kind: "tool",
    in: "Workflows",
    d: [
      "M4 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
      "M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
      "M20 7m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
      "M20 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
      "M6 12h4",
      "M13.7 11l4.6 -3",
      "M13.7 13l4.6 3",
    ],
  },
  cron: {
    label: "cron",
    kind: "tool",
    in: "Automations",
    d: ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 7v5l3 3"],
  },
  premiere: {
    label: "Premiere Pro",
    kind: "tool",
    in: "Studio",
    d: [
      "M12.893 4.514l7.977 14a.993 .993 0 0 1 -.394 1.365a1.04 1.04 0 0 1 -.5 .127h-3.476l-4.5 -8l-2.5 4h1.5l2 4h-8.977c-.565 0 -1.023 -.45 -1.023 -1c0 -.171 .045 -.34 .13 -.49l7.977 -13.993a1.034 1.034 0 0 1 1.786 0z",
    ],
  },
  notion: {
    label: "Notion",
    kind: "tool",
    in: "Notes",
    d: [
      "M11 17.5v-6.5h.5l4 6h.5v-6.5",
      "M19.077 20.071l-11.53 .887a1 1 0 0 1 -.876 -.397l-2.471 -3.294a1 1 0 0 1 -.2 -.6v-10.741a1 1 0 0 1 .923 -.997l11.389 -.876a2 2 0 0 1 1.262 .33l1.535 1.023a2 2 0 0 1 .891 1.664v12.004a1 1 0 0 1 -.923 .997z",
      "M4.5 5.5l2.5 2.5",
      "M20 7l-13 1v12.5",
    ],
  },
  chrome: {
    label: "Chrome",
    kind: "tool",
    in: "the browser",
    d: [
      "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
      "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
      "M12 9h8.4",
      "M14.598 13.5l-4.2 7.275",
      "M9.402 13.5l-4.2 -7.275",
    ],
  },
  terminal: {
    label: "Terminal",
    kind: "tool",
    in: "terminals",
    d: [
      "M8 9l3 3l-3 3",
      "M13 15l3 0",
      "M3 4m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z",
    ],
  },
  github: {
    label: "GitHub",
    kind: "tool",
    in: "pull requests",
    d: [
      "M9 19c-4.3 1.4 -4.3 -2.5 -6 -3m12 5v-3.5c0 -1 .1 -1.4 -.5 -2c2.8 -.3 5.5 -1.4 5.5 -6a4.6 4.6 0 0 0 -1.3 -3.2a4.2 4.2 0 0 0 -.1 -3.2s-1.1 -.3 -3.5 1.3a12.3 12.3 0 0 0 -6.2 0c-2.4 -1.6 -3.5 -1.3 -3.5 -1.3a4.2 4.2 0 0 0 -.1 3.2a4.6 4.6 0 0 0 -1.3 3.2c0 4.6 2.7 5.7 5.5 6c-.6 .6 -.6 1.2 -.5 2v3.5",
    ],
  },
  docker: {
    label: "Docker",
    kind: "tool",
    in: "containers",
    d: [
      "M22 12.54c-1.804 -.345 -2.701 -1.08 -3.523 -2.94c-.487 .696 -1.102 1.568 -.92 2.4c.028 .238 -.32 1 -.557 1h-14c0 5.208 3.164 7 6.196 7c4.124 .022 7.828 -1.376 9.854 -5c1.146 -.101 2.296 -1.505 2.95 -2.46z",
      "M5 10h3v3h-3z",
      "M8 10h3v3h-3z",
      "M11 10h3v3h-3z",
      "M8 7h3v3h-3z",
      "M11 7h3v3h-3z",
      "M11 4h3v3h-3z",
    ],
  },
  claude: {
    label: "Claude",
    kind: "model",
    d: [
      "M12 3v5.5",
      "M12 15.5v5.5",
      "M3 12h5.5",
      "M15.5 12h5.5",
      "M5.6 5.6l3.9 3.9",
      "M14.5 14.5l3.9 3.9",
      "M18.4 5.6l-3.9 3.9",
      "M9.5 14.5l-3.9 3.9",
    ],
  },
  openai: {
    label: "OpenAI Codex",
    kind: "model",
    d: [
      "M11.217 19.384a3.501 3.501 0 0 0 6.783 -1.217v-5.167l-6 -3.35",
      "M5.214 15.014a3.501 3.501 0 0 0 4.446 5.266l4.34 -2.534v-6.946",
      "M6 7.63c-1.391 -.236 -2.787 .395 -3.534 1.689a3.474 3.474 0 0 0 1.271 4.745l4.263 2.514l6 -3.348",
      "M12.783 4.616a3.501 3.501 0 0 0 -6.783 1.217v5.067l6 3.45",
      "M18.786 8.986a3.501 3.501 0 0 0 -4.446 -5.266l-4.34 2.534v6.946",
      "M18 16.302c1.391 .236 2.787 -.395 3.534 -1.689a3.474 3.474 0 0 0 -1.271 -4.745l-4.308 -2.514l-5.955 3.42",
    ],
  },
  gemini: {
    label: "Gemini",
    kind: "model",
    d: [
      "M12 3c.6 4.6 3.4 8.4 9 9c-5.6 .6 -8.4 4.4 -9 9c-.6 -4.6 -3.4 -8.4 -9 -9c5.6 -.6 8.4 -4.4 9 -9z",
    ],
  },
  ollama: {
    label: "Ollama",
    kind: "model",
    d: [
      "M8 8.5v-4a1.5 1.5 0 0 1 3 0v2.5",
      "M13 7v-2.5a1.5 1.5 0 0 1 3 0v4",
      "M6 21v-6a6 6 0 0 1 12 0v6",
      "M10 14h.01",
      "M14 14h.01",
      "M10.5 17.5h3",
    ],
  },
  grok: {
    label: "Grok",
    kind: "model",
    d: [
      "M4 4l11.733 16h4.267l-11.733 -16z",
      "M4 20l6.768 -6.768m2.46 -2.46l6.772 -6.772",
    ],
  },
  llama: {
    label: "Llama",
    kind: "model",
    d: [
      "M12 10.174c1.766 -2.784 3.315 -4.174 4.648 -4.174c2 0 3.263 2.213 4 5.217c.704 2.869 .5 6.783 -2 6.783c-1.114 0 -2.648 -1.565 -4.148 -3.652a27.627 27.627 0 0 1 -2.5 -4.174z",
      "M12 10.174c-1.766 -2.784 -3.315 -4.174 -4.648 -4.174c-2 0 -3.263 2.213 -4 5.217c-.704 2.869 -.5 6.783 2 6.783c1.114 0 2.648 -1.565 4.148 -3.652c1 -1.391 1.833 -2.783 2.5 -4.174z",
    ],
  },
} satisfies Record<string, LineIconDef>;

export const TOOL_ICONS = (Object.keys(LINE_ICONS) as LineIconId[]).filter(
  (id) => LINE_ICONS[id].kind === "tool",
);
export const MODEL_ICONS = (Object.keys(LINE_ICONS) as LineIconId[]).filter(
  (id) => LINE_ICONS[id].kind === "model",
);

/** One icon from the set, drawn with currentColor. Decorative unless given a `title`. */
export function LineIcon({
  id,
  title,
  strokeWidth = 1.75,
  ...props
}: { id: LineIconId; title?: string } & SVGProps<SVGSVGElement>) {
  const icon = LINE_ICONS[id];
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      {...props}
    >
      {icon.d.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
