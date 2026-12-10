import { type Editor, useEditorState } from "@tiptap/react";
import { currentTable, tableCommands, hasHeaderColumn, hasHeaderRow } from "./tableActions.ts";
import { ToolButton } from "./Toolbar.tsx";

/**
 * Table controls, shown while the cursor is in a table, as icons with their names on hover like Google
 * Docs, so they fit on one line. The caption is edited above the table itself.
 */
export function TableToolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      const table = currentTable(editor);
      if (!table) return null;
      const can = editor.can();
      return {
        mergeCells: can.mergeCells(),
        splitCell: can.splitCell(),
        deleteRow: can.deleteRow(),
        deleteColumn: can.deleteColumn(),
        headerRow: hasHeaderRow(table),
        headerColumn: hasHeaderColumn(table),
      };
    },
  });
  if (!state) return null;
  const run = tableCommands(editor);

  return (
    <fieldset className="table-toolbar" aria-label="Table">
      <legend>Table</legend>
      <div className="toolbar-group">
        <ToolButton icon="rowAbove" label="Insert row above" onClick={() => run.addRowBefore()} />
        <ToolButton icon="rowBelow" label="Insert row below" onClick={() => run.addRowAfter()} />
        <ToolButton icon="columnLeft" label="Insert column left" onClick={() => run.addColumnBefore()} />
        <ToolButton icon="columnRight" label="Insert column right" onClick={() => run.addColumnAfter()} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="deleteRow" label="Delete row" disabled={!state.deleteRow} onClick={() => run.deleteRow()} />
        <ToolButton icon="deleteColumn" label="Delete column" disabled={!state.deleteColumn} onClick={() => run.deleteColumn()} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="mergeCells" label="Merge cells" disabled={!state.mergeCells} onClick={() => run.mergeCells()} />
        <ToolButton icon="splitCell" label="Split cell" disabled={!state.splitCell} onClick={() => run.splitCell()} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="headerRow" label="Header row" active={state.headerRow} onClick={() => run.toggleHeaderRow()} />
        <ToolButton icon="headerColumn" label="Header column" active={state.headerColumn} onClick={() => run.toggleHeaderColumn()} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="trash" label="Delete table" onClick={() => run.deleteTable()} />
      </div>
    </fieldset>
  );
}
