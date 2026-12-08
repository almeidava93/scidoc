import { Extension, type Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { CitationItem, Reference } from "../../shared/manuscript.ts";
import { referenceInfo } from "./references.ts";

function citationDecorations(doc: Node, references: Map<string, Reference>) {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "citation") return;
    const items: CitationItem[] = node.attrs.items;
    const missing: string[] = [];
    const summary = items.map(({ referenceId }) => {
      const reference = references.get(referenceId);
      if (!reference) {
        missing.push(referenceId);
        return `Missing citation: ${referenceId}`;
      }
      return referenceInfo(reference).title;
    });
    decorations.push(Decoration.node(pos, pos + node.nodeSize, {
      title: summary.join("\n"),
      ...(missing.length ? { class: "missing-citation", "data-missing-citation": missing.join(" ") } : {}),
    }));
  });
  return DecorationSet.create(doc, decorations);
}

const key = new PluginKey<{ references: Map<string, Reference>; decorations: DecorationSet }>("citationPreview");

export const CitationPreview = Extension.create({
  name: "citationPreview",
  addProseMirrorPlugins() {
    return [new Plugin({
      key,
      state: {
        init: (_, state) => ({ references: new Map(), decorations: citationDecorations(state.doc, new Map()) }),
        apply(transaction, previous) {
          const updated: Reference[] | undefined = transaction.getMeta(key);
          if (!updated && !transaction.docChanged) return previous;
          const references = updated ? new Map(updated.map((reference) => [reference.id, reference])) : previous.references;
          return { references, decorations: citationDecorations(transaction.doc, references) };
        },
      },
      props: { decorations: (state) => key.getState(state)?.decorations },
    })];
  },
});

export function updateCitationReferences(editor: Editor, references: Reference[]) {
  editor.view.dispatch(editor.state.tr.setMeta(key, references));
}
