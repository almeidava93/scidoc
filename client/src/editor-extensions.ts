import type { AnyExtension } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import UniqueID from "@tiptap/extension-unique-id";
import { Placeholder } from "@tiptap/extensions";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { Citation, manuscriptExtensions } from "../../shared/manuscript.ts";
import { manuscriptOnly, NoteDocument } from "../../shared/reference-notes.ts";
import { CitationNode } from "./CitationNode.tsx";
import { CitationPreview } from "./citation-preview.ts";
import { AISuggestions } from "./shell/aiCheck.ts";
import { CommentAnchorMark } from "./shell/comments.ts";
import { EquationPreview } from "./shell/equations.ts";
import { FindReplace } from "./shell/find.ts";
import { PasteCleanup } from "./shell/paste.ts";
import { Proofing } from "./shell/proofing.ts";
import { FootnoteNode, InlineMathNode, SubscriptMark, SuperscriptMark } from "./shell/scientific.tsx";
import { SlashCommands } from "./shell/SlashMenu.tsx";
import { CaptionedTable, CaptionedTableKit } from "./shell/tableView.ts";
import { ManuscriptStructure, NoteStructure } from "./structure.ts";

// The shared schema has no browser code; the editor swaps in versions with shortcuts and KaTeX views.
const clientVersions = new Map<string, AnyExtension>([
  ["superscript", SuperscriptMark], ["subscript", SubscriptMark], ["inlineMath", InlineMathNode], ["footnote", FootnoteNode],
  ["comment", CommentAnchorMark], ["tableKit", CaptionedTableKit],
]);
const schema = manuscriptExtensions.filter((extension) => extension !== Citation).map((extension) =>
  // Links open from the link card instead of on click, so clicking a link places the cursor like in Docs.
  extension.name === "starterKit" ? extension.configure({ link: { openOnClick: false } }) : clientVersions.get(extension.name) ?? extension);

/** What the manuscript and the reference notes both write with. */
const writing = (structure: AnyExtension, ...reviewing: AnyExtension[]): AnyExtension[] => [
  Citation.extend({
    addNodeView: () => ReactNodeViewRenderer(CitationNode, {
      // Citation numbering can change even when the citation node itself is unchanged.
      update: ({ updateProps }) => {
        updateProps();
        return true;
      },
    }),
  }),
  // The shared schema already defines and validates the ID attribute.
  UniqueID.extend({ addGlobalAttributes: () => [] }).configure({ types: ["heading", "equation", "figure", "table"] }),
  // Columns resize by dragging the borders between them; the table keeps the page width.
  CaptionedTable.configure({ resizable: true, lastColumnResizable: false }),
  structure,
  Proofing,
  ...reviewing,
  CitationPreview,
  SlashCommands,
  FindReplace,
  PasteCleanup,
  EquationPreview,
];

const placeholder = (text: string) => Placeholder.configure({
  placeholder: ({ node }) => node.type.name === "heading" ? "Heading" : text,
});

export const manuscriptEditorExtensions: AnyExtension[] = [
  ...schema, ...writing(ManuscriptStructure, AISuggestions), placeholder("Start writing, or type # and a space for a heading"),
];

/** A reference note's editor: the manuscript's, without the appendix, comments, numbering and AI suggestions. */
export const noteEditorExtensions: AnyExtension[] = [
  NoteDocument, ...schema.filter(({ name }) => !manuscriptOnly.includes(name)), ...writing(NoteStructure),
  placeholder("Why does this reference matter?"),
];

/** Keys both editors handle themselves: Ctrl+K for a link and Ctrl+\ to clear formatting. */
export function editorKeys(openLink: () => void) {
  return (view: EditorView, event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey)) return false;
    // Ctrl+Alt combinations are handled for the whole window, in App.
    if (event.altKey) return false;
    if (event.key.toLowerCase() === "k") { openLink(); return true; }
    if (event.key === "\\") {
      const { from, to } = view.state.selection;
      view.dispatch(view.state.tr.removeMark(from, to).setStoredMarks([]));
      return true;
    }
    return false;
  };
}
