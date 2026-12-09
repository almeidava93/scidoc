import { Extension } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import katex from "katex";

const rendered = new Map<string, string>();

export function renderEquation(source: string) {
  let html = rendered.get(source);
  if (html === undefined) {
    html = katex.renderToString(source, { displayMode: true, throwOnError: false, output: "htmlAndMathml", strict: "ignore" });
    if (rendered.size > 500) rendered.clear();
    rendered.set(source, html);
  }
  return html;
}

function decorations(state: EditorState) {
  const { doc, selection } = state;
  const items: Decoration[] = [];
  doc.descendants((node: DocumentNode, pos: number) => {
    if (node.type.name !== "equation") return !node.isTextblock;
    const end = pos + node.nodeSize;
    const editing = selection.from > pos && selection.to < end;
    if (!editing) items.push(Decoration.node(pos, end, { class: "equation-source collapsed" }));
    const source = node.textContent;
    items.push(Decoration.widget(end, (view) => {
      const preview = document.createElement("div");
      preview.className = `equation-preview${editing ? " editing" : ""}${source.trim() ? "" : " empty"}`;
      preview.contentEditable = "false";
      preview.setAttribute("role", "button");
      preview.setAttribute("aria-label", source.trim() ? `Edit equation: ${source}` : "Write an equation in LaTeX");
      if (source.trim()) preview.innerHTML = renderEquation(source);
      else preview.textContent = "Click to write an equation in LaTeX, for example E = mc^2";
      preview.addEventListener("mousedown", (event) => {
        event.preventDefault();
        const position = Math.min(end - 1, view.state.doc.content.size);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
        view.focus();
      });
      return preview;
    }, { side: -1, key: `equation:${pos}:${editing}:${source}`, ignoreSelection: true, stopEvent: () => true }));
    return false;
  });
  return DecorationSet.create(doc, items);
}

const key = new PluginKey<DecorationSet>("equations");

/** Shows equations rendered with KaTeX and reveals their LaTeX source while the cursor is inside. */
export const EquationPreview = Extension.create({
  name: "equationPreview",
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state) => decorations(state),
        apply: (transaction, previous, _, state) => transaction.docChanged || transaction.selectionSet ? decorations(state) : previous,
      },
      props: { decorations: (state) => key.getState(state) },
    })];
  },
});
