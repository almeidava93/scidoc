import { Table, TableKit, TableView, updateColumns } from "@tiptap/extension-table";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Decoration, EditorView } from "@tiptap/pm/view";

/** The label the structure plugin gives a table, such as "Table 2", passed on its node decoration. */
export const tableLabelSpec = "tableLabel";

function labelOf(decorations: readonly Decoration[]) {
  for (const decoration of decorations) {
    const label = (decoration.spec as Record<string, unknown>)[tableLabelSpec];
    if (typeof label === "string") return label;
  }
  return "Table";
}

/**
 * A table with its number and caption above it, as in the exports. The caption is typed into the table
 * itself, like Word's caption line, instead of into a toolbar.
 */
class CaptionedTableView extends TableView {
  caption: HTMLDivElement;
  label: HTMLSpanElement;
  input: HTMLTextAreaElement;
  editorView: EditorView;

  constructor(node: ProseMirrorNode, cellMinWidth: number, view: EditorView, getPos: () => number | undefined,
    decorations: readonly Decoration[], attributes: Record<string, unknown>) {
    super(node, cellMinWidth, view, attributes);
    this.editorView = view;
    this.caption = document.createElement("div");
    this.caption.className = "table-caption";
    this.caption.contentEditable = "false";
    this.label = this.caption.appendChild(document.createElement("span"));
    this.label.className = "table-label";
    this.input = this.caption.appendChild(document.createElement("textarea"));
    this.input.className = "table-caption-input";
    this.input.rows = 1;
    this.input.placeholder = "Add a caption";
    this.input.spellcheck = true;
    this.input.addEventListener("input", () => {
      const pos = getPos();
      if (pos === undefined || !view.editable) return;
      const current = view.state.doc.nodeAt(pos);
      if (current?.type.name !== "table") return;
      view.dispatch(view.state.tr.setNodeAttribute(pos, "caption", this.input.value.replace(/\s*\n\s*/gu, " ")));
      this.fit();
    });
    this.input.addEventListener("keydown", (event) => {
      // Enter leaves the caption for the table's first cell, since a caption is one paragraph.
      if (event.key !== "Enter" && !(event.key === "ArrowDown" && this.atEnd())) return;
      event.preventDefault();
      const pos = getPos();
      if (pos === undefined) return;
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 4))).scrollIntoView());
    });
    this.dom.insertBefore(this.caption, this.table);
    this.sync(node, decorations, view.editable);
  }

  atEnd() {
    return this.input.selectionStart === this.input.value.length;
  }

  /** Grows the caption box with its text, so long captions wrap like the exported ones. */
  fit() {
    this.input.style.height = "auto";
    this.input.style.height = `${this.input.scrollHeight}px`;
  }

  sync(node: ProseMirrorNode, decorations: readonly Decoration[], editable: boolean) {
    const label = labelOf(decorations);
    this.label.textContent = `${label}.`;
    this.input.setAttribute("aria-label", `${label} caption`);
    this.input.readOnly = !editable;
    const caption = String(node.attrs.caption ?? "");
    // The table's own attributes, as the schema renders them, since this view outlives attribute changes.
    if (caption) this.table.setAttribute("data-caption", caption);
    else this.table.removeAttribute("data-caption");
    if (node.attrs.id) this.table.setAttribute("data-target-id", node.attrs.id);
    else this.table.removeAttribute("data-target-id");
    if (this.input.value !== caption) {
      this.input.value = caption;
      requestAnimationFrame(() => this.fit());
    }
  }

  // Unlike Tiptap's view, a new caption or ID keeps this view, so the caption box keeps focus while typing.
  update(node: ProseMirrorNode, decorations?: readonly Decoration[]) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    updateColumns(node, this.colgroup, this.table, this.cellMinWidth);
    this.sync(node, decorations ?? [], this.editorView.editable);
    return true;
  }

  stopEvent(event: Event) {
    return this.caption.contains(event.target as Node);
  }

  ignoreMutation(mutation: Parameters<TableView["ignoreMutation"]>[0]) {
    return this.caption.contains(mutation.target) || super.ignoreMutation(mutation);
  }
}

/** Tables with an editable caption line; the shared schema's table, with a view for the editor. */
export const CaptionedTable = Table.extend({
  addNodeView() {
    return ({ node, view, getPos, decorations, HTMLAttributes }) =>
      new CaptionedTableView(node, this.options.cellMinWidth, view, getPos, decorations, HTMLAttributes);
  },
});

/** The table kit without its table, which CaptionedTable replaces. */
export const CaptionedTableKit = TableKit.configure({ table: false });
