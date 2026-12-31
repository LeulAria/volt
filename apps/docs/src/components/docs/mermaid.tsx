import { useEffect, useId, useState } from "react";

/** Follows the `dark` class fumadocs puts on <html>, so the diagram redraws when the theme flips. */
function useIsDark() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setDark(root.classList.contains("dark"));
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/**
 * Draws a ```mermaid code block as a diagram (remarkMdxMermaid in source.config.ts turns the block into
 * <Mermaid chart="..." />). Mermaid only runs in the browser, so it is loaded on first use; until it has
 * drawn, and if it fails, the source shows as a plain code block.
 */
export function Mermaid({ chart }: { chart: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const dark = useIsDark();
  const [svg, setSvg] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { default: mermaid } = await import("mermaid");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "neutral",
          fontFamily: "inherit",
          flowchart: { curve: "basis", padding: 12 },
        });
        const { svg } = await mermaid.render(
          `mermaid-${id}-${dark ? "d" : "l"}`,
          chart,
        );
        if (!cancelled) setSvg(svg);
      } catch {
        if (!cancelled) setSvg(undefined);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chart, dark, id]);

  if (!svg) {
    return (
      <pre className="docs-mermaid docs-mermaid-source not-prose">
        <code>{chart}</code>
      </pre>
    );
  }
  return (
    <figure
      className="docs-mermaid not-prose"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: mermaid's own SVG output, rendered with securityLevel "strict" from the page's source
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
