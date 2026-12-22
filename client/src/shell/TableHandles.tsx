import { cellAround } from "@tiptap/pm/tables";
import { type Editor, useEditorState } from "@tiptap/react";
import { type PointerEvent as ReactPointerEvent, useEffect, useState } from "react";
import { PopupMenu } from "./ContextMenu.tsx";
import { Icon } from "./Icon.tsx";
import {
  activeCell, appendColumn, appendRow, cellItems, cellPlace, columnItems, hasHeaderColumn, hasHeaderRow, moveColumn, moveRow,
  rowItems, selectColumn, selectRow, type TableInfo, tableAt,
} from "./tableActions.ts";

type Box = { top: number; left: number; width: number; height: number };
type Hovered = { pos: number; row: number; column: number };
type Kind = "row" | "column";
type Menu = { kind: Kind | "cell"; index: number; x: number; y: number };
type Drop = { kind: Kind; box: Box };

/** A rectangle on the screen, in the canvas's scrolling coordinates, where the handles are drawn. */
function within(canvas: HTMLElement, rect: DOMRect): Box {
  const frame = canvas.getBoundingClientRect();
  return { top: rect.top - frame.top + canvas.scrollTop, left: rect.left - frame.left + canvas.scrollLeft, width: rect.width, height: rect.height };
}

function cellElement(editor: Editor, table: TableInfo, offset: number) {
  return editor.view.nodeDOM(table.pos + 1 + offset) as HTMLElement | null;
}

/** The screen edges of each row, from the row's own element. */
function rowEdges(editor: Editor, table: TableInfo) {
  const element = editor.view.nodeDOM(table.pos) as HTMLElement | null;
  const rows = element?.querySelectorAll("tr") ?? [];
  return [...rows].map((row) => row.getBoundingClientRect()).map(({ top, bottom }) => ({ start: top, end: bottom }));
}

/** The screen edges of each column, from a cell that fills just that column. */
function columnEdges(editor: Editor, table: TableInfo) {
  const { map } = table;
  return Array.from({ length: map.width }, (_, column) => {
    for (let row = 0; row < map.height; row++) {
      const offset = map.map[row * map.width + column];
      if (table.node.nodeAt(offset)?.attrs.colspan !== 1) continue;
      const rect = cellElement(editor, table, offset)?.getBoundingClientRect();
      if (rect) return { start: rect.left, end: rect.right };
    }
    // Every cell in this column spans others too: share the first one's width evenly.
    const offset = map.map[column];
    const rect = cellElement(editor, table, offset)?.getBoundingClientRect();
    const span = Number(table.node.nodeAt(offset)?.attrs.colspan ?? 1);
    const first = map.findCell(offset).left;
    const width = (rect?.width ?? 0) / span;
    return { start: (rect?.left ?? 0) + width * (column - first), end: (rect?.left ?? 0) + width * (column - first + 1) };
  });
}

/**
 * Handles on the table under the pointer, as in Google Docs and Notion: a handle on the left edge of the
 * row and on the top edge of the column. Click one to select the row or column and open its options, or
 * drag it to move the row or column. Bars below and beside the table add a row or a column, and the
 * button in the corner of the current cell opens the cell's options, such as merging the selected cells.
 */
export function TableHandles({ editor, canvas }: { editor: Editor; canvas: HTMLElement }) {
  const [hovered, setHovered] = useState<Hovered | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [, setLayout] = useState(0);
  const current = useEditorState({ editor, selector: ({ editor }) => editor.isEditable ? activeCell(editor) : null });

  useEffect(() => {
    function track(event: MouseEvent) {
      const target = event.target as HTMLElement;
      if (target.closest?.(".table-handle, .table-add, .menu-popup") || event.buttons) return;
      const cell = target.closest?.("td, th");
      if (!cell || !editor.view.dom.contains(cell) || !editor.isEditable) {
        setHovered((previous) => previous && null);
        return;
      }
      const $cell = cellAround(editor.state.doc.resolve(editor.view.posAtDOM(cell, 0)));
      const table = $cell && tableAt(editor, $cell.pos + 1);
      if (!$cell || !table) return;
      const { row, column } = cellPlace(table, $cell.pos);
      setHovered((previous) => previous?.pos === table.pos && previous.row === row && previous.column === column
        ? previous : { pos: table.pos, row, column });
    }
    const leave = () => setHovered(null);
    const relayout = () => setLayout((count) => count + 1);
    canvas.addEventListener("mousemove", track);
    canvas.addEventListener("mouseleave", leave);
    editor.on("update", leave);
    editor.on("update", relayout);
    window.addEventListener("resize", relayout);
    return () => {
      canvas.removeEventListener("mousemove", track);
      canvas.removeEventListener("mouseleave", leave);
      editor.off("update", leave);
      editor.off("update", relayout);
      window.removeEventListener("resize", relayout);
    };
  }, [editor, canvas]);

  const table = hovered && tableAt(editor, hovered.pos + 1);
  const tableElement = table && editor.view.nodeDOM(table.pos) as HTMLElement | null;
  const tableRect = tableElement?.querySelector("table")?.getBoundingClientRect();
  const tableBox = tableRect && within(canvas, tableRect);
  const rows = table ? rowEdges(editor, table) : [];
  const columns = table ? columnEdges(editor, table) : [];
  const cellBox = current !== null && current !== undefined && (editor.view.nodeDOM(current) as HTMLElement | null)?.getBoundingClientRect();

  function openMenu(kind: Kind, index: number, anchor: HTMLElement) {
    const info = tableAt(editor, (hovered?.pos ?? 0) + 1);
    if (!info) return;
    if (kind === "row") selectRow(editor, info, index);
    else selectColumn(editor, info, index);
    const rect = anchor.getBoundingClientRect();
    setMenu({ kind, index, x: kind === "row" ? rect.right + 4 : rect.left, y: kind === "row" ? rect.top : rect.bottom + 4 });
  }

  function startDrag(kind: Kind, index: number, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const anchor = event.currentTarget;
    const info = tableAt(editor, (hovered?.pos ?? 0) + 1);
    if (!info) return;
    // A header row or column stays first.
    const lowest = (kind === "row" ? hasHeaderRow(info) : hasHeaderColumn(info)) ? 1 : 0;
    const start = { x: event.clientX, y: event.clientY };
    let moving = false;
    let target = index;
    function move(event: PointerEvent) {
      if (!moving && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
      if (!moving && index < lowest) return;
      moving = true;
      // Measured on each move, since the page can scroll while dragging.
      const edges = info ? (kind === "row" ? rowEdges(editor, info) : columnEdges(editor, info)) : [];
      const point = kind === "row" ? event.clientY : event.clientX;
      const found = edges.findIndex(({ end }) => point < end);
      target = Math.max(lowest, found < 0 ? edges.length - 1 : found);
      const edge = target > index ? edges[target].end : edges[target].start;
      const box = tableElement?.querySelector("table")?.getBoundingClientRect();
      if (!box) return;
      setDrop({ kind, box: within(canvas, kind === "row"
        ? new DOMRect(box.left, edge - 1, box.width, 2) : new DOMRect(edge - 1, box.top, 2, box.height)) });
    }
    function up() {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrop(null);
      if (!moving) { openMenu(kind, index, anchor); return; }
      if (target !== index && info) (kind === "row" ? moveRow : moveColumn)(editor, info, index, target);
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const menuItems = menu && (menu.kind === "cell" ? cellItems(editor)
    : (() => {
      const info = tableAt(editor, editor.state.selection.from);
      if (!info) return [];
      return menu.kind === "row" ? rowItems(editor, info, menu.index) : columnItems(editor, info, menu.index);
    })());
  const menuName = menu && (menu.kind === "cell" ? "Cell options" : `${menu.kind === "row" ? "Row" : "Column"} ${menu.index + 1} options`);

  return (
    <>
      {table && tableBox && hovered && rows[hovered.row] && columns[hovered.column] && <>
        <button type="button" className="table-handle row-handle" tabIndex={-1} aria-label={`Row ${hovered.row + 1}: drag to move, or click for options`}
          title="Drag to move · Click for options" onPointerDown={(event) => startDrag("row", hovered.row, event)}
          style={{ left: tableBox.left - 7, top: within(canvas, new DOMRect(0, (rows[hovered.row].start + rows[hovered.row].end) / 2 - 13, 0, 0)).top, width: 14, height: 26 }}>
          <Icon name="grip" size={14} />
        </button>
        <button type="button" className="table-handle column-handle" tabIndex={-1} aria-label={`Column ${hovered.column + 1}: drag to move, or click for options`}
          title="Drag to move · Click for options" onPointerDown={(event) => startDrag("column", hovered.column, event)}
          style={{ left: within(canvas, new DOMRect((columns[hovered.column].start + columns[hovered.column].end) / 2 - 13, 0, 0, 0)).left, top: tableBox.top - 7, width: 26, height: 14 }}>
          <Icon name="gripHorizontal" size={14} />
        </button>
        <button type="button" className="table-add add-row" tabIndex={-1} aria-label="Add a row" title="Add a row"
          onMouseDown={(event) => event.preventDefault()} onClick={() => appendRow(editor, table)}
          style={{ left: tableBox.left, top: tableBox.top + tableBox.height + 3, width: tableBox.width }}>
          <Icon name="plus" size={12} />
        </button>
        <button type="button" className="table-add add-column" tabIndex={-1} aria-label="Add a column" title="Add a column"
          onMouseDown={(event) => event.preventDefault()} onClick={() => appendColumn(editor, table)}
          style={{ left: tableBox.left + tableBox.width + 3, top: tableBox.top, height: tableBox.height }}>
          <Icon name="plus" size={12} />
        </button>
      </>}
      {cellBox && <button type="button" className="table-handle cell-handle" tabIndex={-1} aria-label="Cell options" title="Cell options: merge, split, insert, delete"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setMenu({ kind: "cell", index: 0, x: rect.left, y: rect.bottom + 4 }); }}
        style={{ ...within(canvas, cellBox), left: within(canvas, cellBox).left + cellBox.width - 20, top: within(canvas, cellBox).top + 3, width: 16, height: 16 }}>
        <Icon name="chevronDown" size={12} />
      </button>}
      {drop && <div className="table-drop" style={drop.box} />}
      {menu && menuItems && <PopupMenu restoreFocus={() => editor.view.focus()} items={menuItems} x={menu.x} y={menu.y} label={menuName ?? "Table options"}
        className="context-menu table-menu" onClose={() => setMenu(null)} />}
    </>
  );
}
