import { Extension, type Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { CitationItem, CitationStyle, Reference } from "../../shared/manuscript.ts";
import { formatCitations } from "./citation-format.ts";

type PreviewOptions = { references: Reference[]; style: CitationStyle };
type Preview = {
  options: PreviewOptions;
  signature: string;
  references: Map<string, Reference>;
  formatted: ReturnType<typeof formatCitations>;
  decorations: DecorationSet;
};

function buildPreview(doc: Node, options: PreviewOptions, previous?: Preview) {
  const citations: { items: CitationItem[]; pos: number; size: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "citation") citations.push({ items: node.attrs.items, pos, size: node.nodeSize });
  });
  const groups = citations.map(({ items }) => items);
  const signature = JSON.stringify(groups);
  const references = previous?.options === options
    ? previous.references
    : new Map(options.references.map((reference) => [reference.id, reference]));
  const formatted = previous?.options === options && previous.signature === signature
    ? previous.formatted
    : formatCitations(groups, references, options.style);
  const decorations = citations.map(({ items, pos, size }, index) => {
    const citationReferences = items.map(({ referenceId }) => references.get(referenceId));
    return Decoration.node(pos, pos + size, {}, {
      citationReferences,
      citationHtml: formatted.labels.get(index),
    });
  });
  return { options, signature, references, formatted, decorations: DecorationSet.create(doc, decorations) };
}

const key = new PluginKey<Preview>("citationPreview");

export const CitationPreview = Extension.create({
  name: "citationPreview",
  addProseMirrorPlugins() {
    return [new Plugin({
      key,
      state: {
        init: (_, state) => buildPreview(state.doc, { references: [], style: "apa" }),
        apply(transaction, previous) {
          const updated: PreviewOptions | undefined = transaction.getMeta(key);
          if (!updated && !transaction.docChanged) return previous;
          return buildPreview(transaction.doc, updated ?? previous.options, previous);
        },
      },
      props: { decorations: (state) => key.getState(state)?.decorations },
    })];
  },
});

export function updateCitationPreview(editor: Editor, options: PreviewOptions) {
  editor.view.dispatch(editor.state.tr.setMeta(key, options));
}

export function getBibliography(editor: Editor) {
  return key.getState(editor.state)?.formatted.bibliography ?? "";
}

/** Each citation's formatted text, such as "(Silva, 2021)" or "[3]", by its position in the document. */
export function citationTexts(editor: Editor) {
  const preview = key.getState(editor.state);
  const texts = new Map<number, string>();
  let index = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "citation") return;
    const html = preview?.formatted.labels.get(index++);
    if (html) texts.set(pos, new DOMParser().parseFromString(html, "text/html").body.textContent?.trim() ?? "");
  });
  return texts;
}
