import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/** Each column's width in pixels as resized in the editor, or 0 where a column has none. */
export function columnPixels(table: ProseMirrorNode) {
  const widths: number[] = [];
  table.firstChild?.forEach((cell) => {
    const colwidth: unknown = cell.attrs.colwidth;
    for (let span = 0; span < Number(cell.attrs.colspan ?? 1); span++) widths.push(Array.isArray(colwidth) ? Number(colwidth[span]) || 0 : 0);
  });
  return widths;
}

/**
 * Each column's share of the table's width, the same in the editor and in the exports. Tables whose
 * columns were never resized share the width equally. A column added after resizing has no width yet,
 * so it gets the average of the others.
 */
export function columnShares(table: ProseMirrorNode) {
  const widths = columnPixels(table);
  const set = widths.filter((width) => width > 0);
  if (!set.length) return widths.map(() => 1 / widths.length);
  const average = set.reduce((sum, width) => sum + width, 0) / set.length;
  const filled = widths.map((width) => width > 0 ? width : average);
  const total = filled.reduce((sum, width) => sum + width, 0);
  return filled.map((width) => width / total);
}
