import { CellSelection, cellAround, moveTableColumn, moveTableRow, TableMap } from "@tiptap/pm/tables";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import type { MenuItem } from "./MenuBar.tsx";

/** A table in the document: the node, the position before it, and its grid of cells. */
export type TableInfo = { node: ProseMirrorNode; pos: number; map: TableMap };

export function tableAt(editor: Editor, pos: number): TableInfo | null {
  const $pos = editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size));
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === "table") return { node, pos: $pos.before(depth), map: TableMap.get(node) };
  }
  return null;
}

/** The table around the cursor or the selected cells. */
export function currentTable(editor: Editor) {
  return tableAt(editor, editor.state.selection.from);
}

/** The row and column a cell starts at. */
export function cellPlace(table: TableInfo, cellPos: number) {
  const rect = table.map.findCell(cellPos - table.pos - 1);
  return { row: rect.top, column: rect.left };
}

/** The cell that holds the cursor, or the last cell of a cell selection. */
export function activeCell(editor: Editor) {
  const { selection } = editor.state;
  if (selection instanceof CellSelection) return selection.$headCell.pos;
  const $cell = cellAround(selection.$head);
  return $cell ? $cell.pos : null;
}

/** The position of the cell at a row and column, counting merged cells once. */
function cellPos(table: TableInfo, row: number, column: number) {
  return table.pos + 1 + table.map.map[row * table.map.width + column];
}

export function selectRow(editor: Editor, table: TableInfo, row: number) {
  const { doc } = editor.state;
  const selection = CellSelection.rowSelection(doc.resolve(cellPos(table, row, 0)), doc.resolve(cellPos(table, row, table.map.width - 1)));
  editor.view.dispatch(editor.state.tr.setSelection(selection));
}

export function selectColumn(editor: Editor, table: TableInfo, column: number) {
  const { doc } = editor.state;
  const selection = CellSelection.colSelection(doc.resolve(cellPos(table, 0, column)), doc.resolve(cellPos(table, table.map.height - 1, column)));
  editor.view.dispatch(editor.state.tr.setSelection(selection));
}

/** Moves a row, keeping it selected. Rows that cross merged cells can't move and return false. */
export function moveRow(editor: Editor, table: TableInfo, from: number, to: number) {
  const moved = moveTableRow({ from, to, pos: table.pos + 1 })(editor.state, editor.view.dispatch);
  editor.view.focus();
  return moved;
}

export function moveColumn(editor: Editor, table: TableInfo, from: number, to: number) {
  const moved = moveTableColumn({ from, to, pos: table.pos + 1 })(editor.state, editor.view.dispatch);
  editor.view.focus();
  return moved;
}

function hasHeaderRow(table: TableInfo) {
  const row = table.node.firstChild;
  return Boolean(row?.childCount) && Array.from({ length: row?.childCount ?? 0 }, (_, index) => row?.child(index).type.name).every((name) => name === "tableHeader");
}

function hasHeaderColumn(table: TableInfo) {
  return Array.from({ length: table.node.childCount }, (_, index) => table.node.child(index).firstChild?.type.name).every((name) => name === "tableHeader");
}

/**
 * Table commands that act on the current selection, then return focus to the manuscript. Focusing first
 * can turn a selection of cells back into a cursor, so focus comes last.
 */
export function tableCommands(editor: Editor) {
  const run = (command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => () => command(editor.chain()).focus().run();
  return {
    addRowBefore: run((chain) => chain.addRowBefore()),
    addRowAfter: run((chain) => chain.addRowAfter()),
    addColumnBefore: run((chain) => chain.addColumnBefore()),
    addColumnAfter: run((chain) => chain.addColumnAfter()),
    deleteRow: run((chain) => chain.deleteRow()),
    deleteColumn: run((chain) => chain.deleteColumn()),
    deleteTable: run((chain) => chain.deleteTable()),
    mergeCells: run((chain) => chain.mergeCells()),
    splitCell: run((chain) => chain.splitCell()),
    toggleHeaderRow: run((chain) => chain.toggleHeaderRow()),
    toggleHeaderColumn: run((chain) => chain.toggleHeaderColumn()),
  };
}

/** Options for a row, opened from its handle: the row is selected first, so the commands act on it. */
export function rowItems(editor: Editor, table: TableInfo, row: number): MenuItem[] {
  const run = tableCommands(editor);
  const header = hasHeaderRow(table);
  const last = table.map.height - 1;
  // The header row stays first: body rows move below it, and it doesn't move.
  const lowest = header ? 1 : 0;
  return [
    { label: "Insert row above", onSelect: () => run.addRowBefore() },
    { label: "Insert row below", onSelect: () => run.addRowAfter() },
    { separator: true },
    { label: "Move row up", disabled: row <= lowest, onSelect: () => moveRow(editor, table, row, row - 1) },
    { label: "Move row down", disabled: row < lowest || row >= last, onSelect: () => moveRow(editor, table, row, row + 1) },
    { separator: true },
    { label: header ? "Remove header row" : "Make header row", disabled: row !== 0, onSelect: () => run.toggleHeaderRow() },
    { label: "Delete row", disabled: table.map.height < 2, onSelect: () => run.deleteRow() },
  ];
}

export function columnItems(editor: Editor, table: TableInfo, column: number): MenuItem[] {
  const run = tableCommands(editor);
  const header = hasHeaderColumn(table);
  const last = table.map.width - 1;
  const lowest = header ? 1 : 0;
  return [
    { label: "Insert column left", onSelect: () => run.addColumnBefore() },
    { label: "Insert column right", onSelect: () => run.addColumnAfter() },
    { separator: true },
    { label: "Move column left", disabled: column <= lowest, onSelect: () => moveColumn(editor, table, column, column - 1) },
    { label: "Move column right", disabled: column < lowest || column >= last, onSelect: () => moveColumn(editor, table, column, column + 1) },
    { separator: true },
    { label: header ? "Remove header column" : "Make header column", disabled: column !== 0, onSelect: () => run.toggleHeaderColumn() },
    { label: "Delete column", disabled: table.map.width < 2, onSelect: () => run.deleteColumn() },
  ];
}

/** Options for the cell with the cursor or the selected cells, as in the table's right-click menu. */
export function cellItems(editor: Editor): MenuItem[] {
  const run = tableCommands(editor);
  const can = editor.can();
  return [
    { label: "Merge cells", disabled: !can.mergeCells(), onSelect: () => run.mergeCells() },
    { label: "Split cell", disabled: !can.splitCell(), onSelect: () => run.splitCell() },
    { separator: true },
    { label: "Insert row above", onSelect: () => run.addRowBefore() },
    { label: "Insert row below", onSelect: () => run.addRowAfter() },
    { label: "Insert column left", onSelect: () => run.addColumnBefore() },
    { label: "Insert column right", onSelect: () => run.addColumnAfter() },
    { separator: true },
    { label: "Delete row", disabled: !can.deleteRow(), onSelect: () => run.deleteRow() },
    { label: "Delete column", disabled: !can.deleteColumn(), onSelect: () => run.deleteColumn() },
    { label: "Delete table", onSelect: () => run.deleteTable() },
  ];
}

/** Adds a row at the end of a table, or a column at its right edge, and puts the cursor in its first cell. */
export function appendRow(editor: Editor, table: TableInfo) {
  const last = cellPos(table, table.map.height - 1, 0);
  editor.chain().setTextSelection(last + 2).addRowAfter().run();
  const updated = tableAt(editor, table.pos + 1);
  if (updated) editor.chain().focus().setTextSelection(cellPos(updated, updated.map.height - 1, 0) + 2).run();
}

export function appendColumn(editor: Editor, table: TableInfo) {
  const last = cellPos(table, 0, table.map.width - 1);
  editor.chain().setTextSelection(last + 2).addColumnAfter().run();
  const updated = tableAt(editor, table.pos + 1);
  if (updated) editor.chain().focus().setTextSelection(cellPos(updated, 0, updated.map.width - 1) + 2).run();
}

export { hasHeaderColumn, hasHeaderRow };
