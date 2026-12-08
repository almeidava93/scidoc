import { plugins, type CSL } from "@citation-js/core";
import "@citation-js/plugin-csl";
import type { CitationItem, CitationStyle, Reference } from "../../shared/manuscript.ts";

const csl = plugins.config.get("@csl");
const styles = import.meta.glob<string>("./csl/*.csl", { eager: true, query: "?raw", import: "default" });
for (const [path, definition] of Object.entries(styles)) {
  csl.styles.add(path.slice("./csl/".length, -".csl".length), definition);
}

type Processor = {
  rebuildProcessorState(citations: {
    citationID: string;
    citationItems: { id: string; locator?: string; label?: CitationItem["label"] }[];
    properties: { noteIndex: number };
  }[], format: "html", uncitedIds: string[]): [string, number, string][];
  makeBibliography(): false | [{ bibstart: string; bibend: string }, string[]];
};

export function formatCitations(groups: CitationItem[][], references: Map<string, Reference>, style: CitationStyle) {
  const ids = new Map<string, string>();
  const data: CSL[] = [];
  const citations = groups.flatMap((group, index) => {
    const citationItems = group.flatMap(({ referenceId, locator, label }) => {
      const reference = references.get(referenceId);
      if (!reference) return [];
      let id = ids.get(referenceId);
      if (!id) {
        id = String(data.length + 1);
        ids.set(referenceId, id);
        data.push({ ...structuredClone(reference), id } as CSL);
      }
      return [{ id, locator, label }];
    });
    return citationItems.length ? [{ citationID: String(index), citationItems, properties: { noteIndex: 0 } }] : [];
  });

  const labels = new Map<number, string>();
  if (!citations.length) return { labels, bibliography: "" };

  const engine: Processor = csl.engine(data, style, "en-US", "html");
  for (const [id, , label] of engine.rebuildProcessorState(citations, "html", [])) {
    labels.set(Number(id), label);
  }
  const result = engine.makeBibliography();
  return { labels, bibliography: result ? result[0].bibstart + result[1].join("") + result[0].bibend : "" };
}
