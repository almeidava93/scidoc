import { Table, TableKit, TableView, updateColumns } from "@tiptap/extension-table";
import { GapCursor } from "@tiptap/pm/gapcursor";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { columnResizingPluginKey, TableMap } from "@tiptap/pm/tables";
import type { Decoration, EditorView } from "@tiptap/pm/view";
import { columnPixels, columnShares } from "../../../shared/tables.ts";

/** The label the structure plugin gives a table, such as "Table 2", passed on its node decoration. */
export const tableLabelSpec = "tableLabel";

function labelOf(decorations: readonly Decoration[]) {
  for (const decoration of decorations) {
    const label = (decoration.spec as Record<string, unknown>)[tableLabelSpec];
    if (typeof label === "string") return label;
  }
  return "Table";
}

/** Each column's width in pixels, if every column has one. */
function setWidths(node: ProseMirrorNode) {
  const widths = columnPixels(node);
  return widths.length && widths.every((width) => width > 0) ? widths : null;
}

/**
 * Sizes the columns. Once columns have been resized, their widths are shares of the page, as in the
 * exports, so the table always spans the text width; until then the columns are equal.
 */
function sizeColumns(node: ProseMirrorNode, colgroup: HTMLTableColElement, table: HTMLTableElement, cellMinWidth: number) {
  updateColumns(node, colgroup, table, cellMinWidth);
  if (!columnPixels(node).some((width) => width > 0)) return;
  const cols = [...colgroup.children] as HTMLElement[];
  columnShares(node).forEach((share, index) => { if (cols[index]) cols[index].style.width = `${(share * 100).toFixed(3)}%`; });
  table.style.width = "";
  table.style.minWidth = "";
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
    sizeColumns(node, this.colgroup, this.table, cellMinWidth);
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
    sizeColumns(node, this.colgroup, this.table, this.cellMinWidth);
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

/** The table element that shows the table starting at a position. */
function tableElement(view: EditorView, start: number) {
  let element: Node | null = view.domAtPos(start).node;
  while (element && element.nodeName !== "TABLE") element = element.parentNode;
  return element as HTMLTableElement | null;
}

/**
 * When a column border is dragged:
 * - before the first resize of a table, every column gets its current width, so dragging one border
 *   changes that column alone, as in Word and Google Docs;
 * - while dragging, the column to the right of the border gives up or takes the difference, so the table
 *   keeps the page width, matching what balanceColumns saves when the border is let go.
 */
const measureColumns = new Plugin({
  props: {
    handleDOMEvents: {
      mousedown(view, event) {
        const handle = columnResizingPluginKey.getState(view.state)?.activeHandle ?? -1;
        if (handle < 0 || event.button !== 0) return false;
        const $cell = view.state.doc.resolve(handle);
        const table = $cell.node(-1);
        if (table?.type.name !== "table") return false;
        const start = $cell.start(-1);
        const element = tableElement(view, start);
        const map = TableMap.get(table);
        let widths = setWidths(table);
        if (!widths) {
          const row = element?.rows[0];
          if (!row) return false;
          widths = [...row.cells].flatMap((cell) => Array.from({ length: cell.colSpan }, () => Math.round(cell.offsetWidth / cell.colSpan)));
          if (widths.length !== map.width) return false;
          const tr = view.state.tr;
          for (const offset of new Set(map.map)) {
            const cell = table.nodeAt(offset);
            const rect = map.findCell(offset);
            if (cell) tr.setNodeMarkup(start + offset, undefined, { ...cell.attrs, colwidth: widths.slice(rect.left, rect.right) });
          }
          view.dispatch(tr);
        }
        // The border dragged is the right edge of the handle's cell.
        const column = map.findCell(handle - start).right - 1;
        const fixed = widths;
        const total = fixed.reduce((sum, width) => sum + width, 0);
        const startX = event.clientX;
        const shown = element?.getBoundingClientRect().width || total;
        const preview = (moved: MouseEvent) => requestAnimationFrame(() => {
          if (!element || column + 1 >= fixed.length || !columnResizingPluginKey.getState(view.state)?.dragging) return;
          const pair = fixed[column] + fixed[column + 1];
          const width = Math.min(pair - 25, Math.max(25, fixed[column] + (moved.clientX - startX) * total / shown));
          const cols = [...element.querySelectorAll(":scope > colgroup > col")] as HTMLElement[];
          fixed.forEach((value, index) => {
            const next = index === column ? width : index === column + 1 ? pair - width : value;
            if (cols[index]) cols[index].style.width = `${(next / total * 100).toFixed(3)}%`;
          });
          element.style.width = "";
          element.style.minWidth = "";
        });
        const stop = () => { window.removeEventListener("mousemove", preview); window.removeEventListener("mouseup", stop); };
        window.addEventListener("mousemove", preview);
        window.addEventListener("mouseup", stop);
        // Resizing itself carries on in the column-resizing plugin, which saves the width on mouse up.
        return false;
      },
    },
  },
});

/**
 * When a column is resized, the column to its right gives up or takes the difference, as in Word, so the
 * other columns keep their widths and the table keeps the page width.
 */
const balanceColumns = new Plugin({
  appendTransaction(transactions, oldState, newState) {
    if (!transactions.some((tr) => tr.docChanged) || oldState.doc.content.size !== newState.doc.content.size) return null;
    const tr = newState.tr;
    newState.doc.descendants((table, pos) => {
      if (table.type.name !== "table") return true;
      const previous = oldState.doc.nodeAt(pos);
      const before = previous?.type.name === "table" ? setWidths(previous) : null;
      const after = setWidths(table);
      if (!before || !after || before.length !== after.length) return false;
      const changed = after.flatMap((width, column) => width !== before[column] ? [column] : []);
      const column = changed[0];
      if (changed.length !== 1 || column === undefined || column + 1 >= after.length) return false;
      const minimum = 25;
      const next = Math.max(minimum, before[column + 1] - (after[column] - before[column]));
      const widths = [...after];
      widths[column + 1] = next;
      widths[column] = before[column] + before[column + 1] - next;
      const map = TableMap.get(table);
      for (const offset of new Set(map.map)) {
        const cell = table.nodeAt(offset);
        const rect = map.findCell(offset);
        if (cell && rect.left <= column + 1 && rect.right > column) {
          tr.setNodeMarkup(pos + 1 + offset, undefined, { ...cell.attrs, colwidth: widths.slice(rect.left, rect.right) });
        }
      }
      return false;
    });
    return tr.docChanged ? tr : null;
  },
});

/**
 * The place just before or after a table where there is no paragraph to type in, such as between two
 * tables or after a table that ends the document; null where a paragraph is already there.
 */
function gapBeside(doc: ProseMirrorNode, tablePos: number, after: boolean) {
  const table = doc.nodeAt(tablePos);
  if (!table) return null;
  const $gap = doc.resolve(after ? tablePos + table.nodeSize : tablePos);
  const neighbour = after ? $gap.nodeAfter : $gap.nodeBefore;
  if (neighbour?.isTextblock) return null;
  // A paragraph can start here, so typing at the cursor has somewhere to go.
  return $gap.parent.contentMatchAt($gap.index()).matchType(doc.type.schema.nodes.paragraph) ? $gap : null;
}

/** The table holding a position, with its depth, if any. */
function tableDepthAt($pos: ResolvedPos) {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === "table") return depth;
  return null;
}

/**
 * Lets the cursor rest between two tables, or beside a table with no paragraph next to it, so text can
 * be written there: typing or Enter at that cursor starts a paragraph.
 * - The down arrow on a table's last row, or the up arrow on its first, stops beside the table instead
 *   of jumping into the next table.
 * - A click in the space between the tables puts the cursor there.
 */
const tableGaps = new Plugin({
  props: {
    handleKeyDown(view, event) {
      if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
      const down = event.key === "ArrowDown";
      const { selection } = view.state;
      if (!(selection instanceof TextSelection) || !selection.empty) return false;
      const $head = selection.$head;
      const depth = tableDepthAt($head);
      // Only from a paragraph directly in a cell: the cell's first or last one, on its first or last line.
      if (depth === null || $head.depth !== depth + 3) return false;
      const cell = $head.node(depth + 2);
      if ($head.index(depth + 2) !== (down ? cell.childCount - 1 : 0) || !view.endOfTextblock(down ? "down" : "up")) return false;
      const table = $head.node(depth);
      const map = TableMap.get(table);
      const rect = map.findCell($head.before(depth + 2) - $head.start(depth));
      if (down ? rect.bottom !== map.height : rect.top !== 0) return false;
      const $gap = gapBeside(view.state.doc, $head.before(depth), down);
      if (!$gap) return false;
      view.dispatch(view.state.tr.setSelection(new GapCursor($gap)).scrollIntoView());
      return true;
    },
    handleDOMEvents: {
      mousedown(view, event) {
        if (event.button !== 0 || !view.editable) return false;
        const target = event.target as Element | null;
        if (target?.closest("table, .table-caption")) return false;
        let found: ResolvedPos | null = null;
        view.state.doc.descendants((node, pos) => {
          if (found) return false;
          if (node.type.name !== "table") return true;
          const element = view.nodeDOM(pos);
          if (!(element instanceof HTMLElement)) return false;
          const box = element.getBoundingClientRect();
          if (event.clientX < box.left || event.clientX > box.right) return false;
          // The space above the table's caption, down to the block before it, or below the table.
          const tableBox = element.querySelector("table")?.getBoundingClientRect() ?? box;
          const previous = element.previousElementSibling?.getBoundingClientRect();
          const next = element.nextElementSibling?.getBoundingClientRect();
          if (event.clientY < box.top + 12 && event.clientY >= (previous?.bottom ?? box.top - 24)) found = gapBeside(view.state.doc, pos, false);
          else if (event.clientY > tableBox.bottom && event.clientY <= (next?.top ?? tableBox.bottom + 24)) found = gapBeside(view.state.doc, pos, true);
          return false;
        });
        if (!found) return false;
        event.preventDefault();
        view.focus();
        view.dispatch(view.state.tr.setSelection(new GapCursor(found)));
        return true;
      },
    },
  },
});

/**
 * Tables with an editable caption line and resizable columns; the shared schema's table, with a view for
 * the editor. The exports keep each column's share of the width.
 */
export const CaptionedTable = Table.extend({
  addProseMirrorPlugins() {
    return [tableGaps, measureColumns, balanceColumns, ...(this.parent?.() ?? [])];
  },
  addNodeView() {
    return ({ node, view, getPos, decorations, HTMLAttributes }) =>
      new CaptionedTableView(node, this.options.cellMinWidth, view, getPos, decorations, HTMLAttributes);
  },
});

/** The table kit without its table, which CaptionedTable replaces. */
export const CaptionedTableKit = TableKit.configure({ table: false });
