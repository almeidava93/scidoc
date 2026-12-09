import { InputRule, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import katex from "katex";
import { useEffect, useRef, useState } from "react";
import { Footnote, InlineMath, Subscript, Superscript } from "../../../shared/manuscript.ts";

const editInlineMathEvent = "scidoc-edit-inline-math";
type EditRequest = { pos: number | null };

/** Opens the inline math editor for the node at `pos`, or for a new formula when `pos` is null. */
export function editInlineMath(pos: number | null = null) {
  window.dispatchEvent(new CustomEvent<EditRequest>(editInlineMathEvent, { detail: { pos } }));
}

export function renderInlineMath(latex: string) {
  return katex.renderToString(latex, { displayMode: false, throwOnError: false, output: "htmlAndMathml", strict: "ignore" });
}

export const SuperscriptMark = Superscript.extend({
  addKeyboardShortcuts() {
    return { "Mod-.": () => this.editor.commands.toggleMark(this.name) };
  },
});

export const SubscriptMark = Subscript.extend({
  addKeyboardShortcuts() {
    return { "Mod-,": () => this.editor.commands.toggleMark(this.name) };
  },
});

/** Inline math rendered with KaTeX. Type $x^2$ to create one; click it to edit the LaTeX. */
export const InlineMathNode = InlineMath.extend({
  addInputRules() {
    // An opening $ followed by a non-space, and a closing $ preceded by a non-space, so "$5 and $10" stays text.
    return [new InputRule({
      find: /(^|[\s(])\$([^$\s](?:[^$]*[^$\s])?)\$$/u,
      handler: ({ state, range, match }) => {
        const latex = match[2] ?? "";
        const start = range.from + (match[1]?.length ?? 0);
        state.tr.replaceWith(start, range.to, this.type.create({ latex })).insertText(" ");
      },
    })];
  },
  addNodeView() {
    return ({ node, getPos }) => {
      const dom = document.createElement("span");
      dom.className = "inline-math";
      dom.contentEditable = "false";
      dom.setAttribute("role", "button");
      dom.tabIndex = -1;
      function render(latex: string) {
        dom.dataset.inlineMath = latex;
        dom.setAttribute("aria-label", latex ? `Inline math: ${latex}. Click to edit.` : "Empty inline math. Click to edit.");
        if (latex.trim()) dom.innerHTML = renderInlineMath(latex);
        else dom.textContent = "math";
        dom.classList.toggle("empty", !latex.trim());
      }
      render(node.attrs.latex);
      dom.addEventListener("click", () => {
        const pos = getPos();
        if (typeof pos === "number") editInlineMath(pos);
      });
      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false;
          render(next.attrs.latex);
          return true;
        },
        ignoreMutation: () => true,
      };
    };
  },
});

const footnotePlaceholder = "Footnote text";

export const FootnoteNode = Footnote.extend({
  addKeyboardShortcuts() {
    // The positions just inside and just after a footnote share one caret spot, so the arrows step out explicitly.
    const leave = (direction: "before" | "after") => () => {
      const { selection, doc } = this.editor.state;
      const { $from } = selection;
      if (!selection.empty || $from.parent.type !== this.type) return false;
      const atEdge = direction === "after" ? $from.parentOffset === $from.parent.content.size : $from.parentOffset === 0;
      if (!atEdge) return false;
      const target = direction === "after" ? $from.after() : $from.before();
      this.editor.view.dispatch(this.editor.state.tr.setSelection(TextSelection.create(doc, target)));
      return true;
    };
    return {
      "Mod-Alt-f": () => insertFootnote(this.editor),
      ArrowRight: leave("after"),
      ArrowLeft: leave("before"),
      Escape: () => {
        const { $from } = this.editor.state.selection;
        if ($from.parent.type !== this.type) return false;
        this.editor.view.dispatch(this.editor.state.tr.setSelection(TextSelection.create(this.editor.state.doc, $from.after())));
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    // Browsers cannot place the caret in an empty inline element, so a footnote whose text is deleted is removed.
    const type = this.type;
    return [new Plugin({
      key: new PluginKey("footnoteBoundary"),
      props: {
        handleDOMEvents: {
          // Browsers handle a footnote's inline element badly: typing over all of its text removes the
          // element, and at its end the caret stays inside even when the selection is just after it.
          // Insert typed text through the editor instead, before the browser changes the page.
          beforeinput(view, event) {
            const input = event as InputEvent;
            if (input.inputType !== "insertText" || !input.data) return false;
            const { selection } = view.state;
            const { $from, $to } = selection;
            const inside = $from.parent.type === type && $from.sameParent($to);
            const after = selection.empty && $from.nodeBefore?.type === type;
            if (!inside && !after) return false;
            event.preventDefault();
            view.dispatch(view.state.tr.insertText(input.data, selection.from, selection.to).scrollIntoView());
            return true;
          },
        },
      },
    }), new Plugin({
      key: new PluginKey("emptyFootnotes"),
      appendTransaction: (transactions, _, state) => {
        if (!transactions.some((transaction) => transaction.docChanged)) return null;
        const empty: number[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type.name === "footnote" && node.content.size === 0) empty.push(pos);
          return !node.isInline;
        });
        if (!empty.length) return null;
        const transaction = state.tr;
        for (const pos of empty.reverse()) transaction.delete(pos, pos + 2);
        return transaction;
      },
    })];
  },
});

/** Inserts a footnote at the cursor with its placeholder text selected, so typing replaces it. */
export function insertFootnote(editor: Editor) {
  const { state, view } = editor;
  const type = state.schema.nodes.footnote;
  if (!type) return false;
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 0; depth--) if ($from.node(depth).type === type) return false;
  if (!$from.parent.canReplaceWith($from.index(), $from.index(), type)) return false;
  const transaction = state.tr.replaceSelectionWith(type.create(null, state.schema.text(footnotePlaceholder)), false);
  const end = transaction.selection.from - 1;
  const start = end - footnotePlaceholder.length;
  view.dispatch(transaction.setSelection(TextSelection.create(transaction.doc, start, end)).scrollIntoView());
  view.focus();
  return true;
}

/** Small dialog for writing or editing an inline formula, with a live KaTeX preview. */
export function InlineMathDialog({ editor }: { editor: Editor }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [request, setRequest] = useState<EditRequest | null>(null);
  const [latex, setLatex] = useState("");

  useEffect(() => {
    function open(event: Event) {
      const { pos } = (event as CustomEvent<EditRequest>).detail;
      const node = pos === null ? null : editor.state.doc.nodeAt(pos);
      setLatex(node?.type.name === "inlineMath" ? String(node.attrs.latex) : "");
      setRequest({ pos: node?.type.name === "inlineMath" ? pos : null });
    }
    window.addEventListener(editInlineMathEvent, open);
    return () => window.removeEventListener(editInlineMathEvent, open);
  }, [editor]);

  useEffect(() => { if (request) dialog.current?.showModal(); }, [request]);
  if (!request) return null;

  function apply(source = latex) {
    const type = editor.state.schema.nodes.inlineMath;
    if (!type || !request) return;
    const value = source.trim();
    const { tr } = editor.state;
    if (request.pos === null) {
      if (value) tr.replaceSelectionWith(type.create({ latex: value }), false);
    } else if (value) {
      tr.setNodeMarkup(request.pos, undefined, { latex: value });
      tr.setSelection(NodeSelection.create(tr.doc, request.pos));
    } else {
      tr.delete(request.pos, request.pos + 1);
    }
    editor.view.dispatch(tr);
    dialog.current?.close();
  }

  return (
    <dialog ref={dialog} className="small-dialog" aria-labelledby="inline-math-title"
      onClose={() => { setRequest(null); editor.commands.focus(); }}>
      <form method="dialog" onSubmit={(event) => { event.preventDefault(); apply(); }}>
        <h2 id="inline-math-title">{request.pos === null ? "Insert inline math" : "Edit inline math"}</h2>
        <label>LaTeX<input value={latex} placeholder="p < 0.05" autoComplete="off" spellCheck={false}
          onChange={(event) => setLatex(event.target.value)} /></label>
        <output className="inline-math-preview" aria-label="Preview"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output is generated from the user's own LaTeX with trust disabled.
          dangerouslySetInnerHTML={{ __html: latex.trim() ? renderInlineMath(latex) : "" }} />
        <p className="hint">Tip: type a formula between dollar signs in the text, such as $x^2$, to insert it directly.</p>
        <div className="dialog-actions">
          {request.pos !== null && <button type="button" className="danger-button" onClick={() => apply("")}>Remove</button>}
          <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="primary-button">{request.pos === null ? "Insert" : "Apply"}</button>
        </div>
      </form>
    </dialog>
  );
}
