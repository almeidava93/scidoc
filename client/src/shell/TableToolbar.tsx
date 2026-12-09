import { type Editor, useEditorState } from "@tiptap/react";

function currentTable(editor: Editor) {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "table") return node;
  }
  return null;
}

/** Contextual table controls, shown while the cursor is in a table (like Word's Table Layout tab). */
export function TableToolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      const table = currentTable(editor);
      if (!table) return null;
      const can = editor.can();
      return {
        caption: String(table.attrs.caption ?? ""),
        mergeCells: can.mergeCells(),
        splitCell: can.splitCell(),
        deleteRow: can.deleteRow(),
        deleteColumn: can.deleteColumn(),
        header: table.firstChild?.firstChild?.type.name === "tableHeader",
      };
    },
  });
  if (!state) return null;
  const run = () => editor.chain().focus();

  return (
    <fieldset className="table-toolbar">
      <legend>Table</legend>
      <div className="toolbar-group">
        <button type="button" onClick={() => run().addRowBefore().run()}>Row above</button>
        <button type="button" onClick={() => run().addRowAfter().run()}>Row below</button>
        <button type="button" onClick={() => run().addColumnBefore().run()}>Column left</button>
        <button type="button" onClick={() => run().addColumnAfter().run()}>Column right</button>
      </div>
      <div className="toolbar-group">
        <button type="button" disabled={!state.deleteRow} onClick={() => run().deleteRow().run()}>Delete row</button>
        <button type="button" disabled={!state.deleteColumn} onClick={() => run().deleteColumn().run()}>Delete column</button>
      </div>
      <div className="toolbar-group">
        <button type="button" aria-pressed={state.header} onClick={() => run().toggleHeaderRow().run()}>Header row</button>
        <button type="button" disabled={!state.mergeCells} onClick={() => run().mergeCells().run()}>Merge cells</button>
        <button type="button" disabled={!state.splitCell} onClick={() => run().splitCell().run()}>Split cell</button>
      </div>
      <label className="table-caption">Caption
        <input value={state.caption} placeholder="Describe the table" onChange={(event) =>
          editor.chain().updateAttributes("table", { caption: event.target.value }).run()} />
      </label>
      <div className="toolbar-group">
        <button type="button" className="danger-button" onClick={() => run().deleteTable().run()}>Delete table</button>
      </div>
    </fieldset>
  );
}
