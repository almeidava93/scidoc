/**
 * The parts of a document the AI can propose changes to, by id. The main text is rich: blocks, formatting, citations
 * and cross-references, edited in the editor. The others are plain text kept beside it, such as a manuscript's title
 * and abstract. A future document format declares its own list; the chat's tools take a field id, so they need no
 * change.
 */
export interface DocumentField {
  id: string;
  /** As the author sees it, such as "Title". */
  name: string;
  kind: "rich" | "plain";
  /** For plain fields: whether the text may have line breaks. */
  multiline: boolean;
  /** For the model: what belongs in it. */
  description: string;
}

export const bodyField = "body";

export const manuscriptFields: DocumentField[] = [
  { id: bodyField, name: "Main text", kind: "rich", multiline: true, description: "the main text: sections, paragraphs, tables, figures and equations" },
  { id: "title", name: "Title", kind: "plain", multiline: false, description: "the manuscript's title, one line of plain text" },
  { id: "abstract", name: "Abstract", kind: "plain", multiline: true, description: "the abstract, plain text without formatting, citations or cross-references" },
];

export const documentField = (id: string) => manuscriptFields.find((field) => field.id === id);
