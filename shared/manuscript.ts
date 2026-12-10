import { getSchema, type JSONContent, Mark, Node, Extension } from "@tiptap/core";
import { TableKit } from "@tiptap/extension-table";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import Document from "@tiptap/extension-document";
import StarterKit from "@tiptap/starter-kit";
import { z } from "zod";

const id = z.string().min(1);
const targetId = id.nullable();
const citeItems = z.array(z.strictObject({
  referenceId: id,
  locator: z.string().optional(),
  label: z.string().optional(),
})).min(1);
const figureData = z.strictObject({
  asset: z.string().min(1),
  alt: z.string(),
  caption: z.string(),
  /** Width as a percentage of the text column (schema v2). Omitted means full width. */
  width: z.number().int().min(10).max(100).optional(),
});
const reference = z.looseObject({ id, type: z.string().min(1) });

export type Reference = z.infer<typeof reference>;
export type CitationItem = z.infer<typeof citeItems>[number];

function validateWith(schema: z.ZodType) {
  return (value: unknown) => { schema.parse(value); };
}

function readNodeData(element: HTMLElement, attribute: string, schema: z.ZodType) {
  try {
    const raw = element.getAttribute(attribute);
    return raw === null ? false : schema.parse(JSON.parse(raw));
  } catch {
    return false;
  }
}

export const Citation = Node.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return { items: { isRequired: true, rendered: false, validate: validateWith(citeItems) } };
  },
  parseHTML() {
    return [{
      tag: "span[data-citation]",
      getAttrs(element) {
        const items = readNodeData(element, "data-citation", citeItems);
        return items === false ? false : { items };
      },
    }];
  },
  renderHTML({ node }) {
    const items = citeItems.parse(node.attrs.items);
    const labels = items.map(({ referenceId, locator }) => locator ? `${referenceId}, ${locator}` : referenceId);
    return ["span", { "data-citation": JSON.stringify(items) }, `[${labels.join("; ")}]`];
  },
});

const CrossReference = Node.create({
  name: "crossReference",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return { targetId: {
      isRequired: true,
      validate: validateWith(id),
      parseHTML: (element) => element.getAttribute("data-cross-reference"),
      renderHTML: (attrs) => ({ "data-cross-reference": attrs.targetId }),
    } };
  },
  parseHTML() { return [{ tag: "span[data-cross-reference]" }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", HTMLAttributes, `Reference to ${node.attrs.targetId}`];
  },
  addNodeView() {
    return ({ node, decorations }) => {
      const dom = document.createElement("span");
      dom.contentEditable = "false";

      function render(targetId: string, values: typeof decorations) {
        const reference = values.find(({ spec }) => typeof spec.label === "string")?.spec;
        dom.dataset.crossReference = targetId;
        dom.classList.toggle("missing-reference", !reference?.href);
        if (reference?.href) {
          const link = document.createElement("a");
          link.href = reference.href;
          link.textContent = reference.label;
          dom.replaceChildren(link);
        } else {
          dom.textContent = reference?.label ?? `Missing reference (${targetId})`;
        }
      }

      render(node.attrs.targetId, decorations);
      return {
        dom,
        update(next, values) {
          if (next.type !== node.type) return false;
          render(next.attrs.targetId, values);
          return true;
        },
        ignoreMutation: () => true,
      };
    };
  },
});

const Equation = Node.create({
  name: "equation",
  group: "block",
  content: "text*",
  code: true,
  marks: "",
  parseHTML() { return [{ tag: "pre[data-equation]", preserveWhitespace: "full" }]; },
  renderHTML({ HTMLAttributes }) {
    return ["pre", { ...HTMLAttributes, "data-equation": "" }, ["code", 0]];
  },
});

const Figure = Node.create({
  name: "figure",
  group: "block",
  atom: true,
  addAttributes() {
    return { data: { isRequired: true, rendered: false, validate: validateWith(figureData) } };
  },
  parseHTML() {
    return [{
      tag: "figure[data-figure]",
      getAttrs(element) {
        const data = readNodeData(element, "data-figure", figureData);
        return data === false ? false : { data };
      },
    }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const data = figureData.parse(node.attrs.data);
    const image: Record<string, string> = { class: "figure-asset", src: `/api/figures?path=${encodeURIComponent(data.asset)}`, alt: data.alt };
    if (data.width) image.style = `width: ${data.width}%`;
    return ["figure", { ...HTMLAttributes, "data-figure": JSON.stringify(data) },
      ["img", image],
      ["figcaption", data.caption],
    ];
  },
});

export const defaultAppendixTitle = "Appendix";

/**
 * Starts the appendix (schema v5). Sections after it are lettered A, B, C, their figures, tables and equations
 * are numbered A1, A2, and exports put the references before it. The document allows one, at the top level.
 */
export const Appendix = Node.create({
  name: "appendix",
  atom: true,
  selectable: true,
  addAttributes() {
    return { title: {
      default: defaultAppendixTitle,
      validate: validateWith(z.string().trim().min(1).max(120)),
      parseHTML: (element) => element.getAttribute("data-appendix")?.trim() || defaultAppendixTitle,
      renderHTML: (attrs) => ({ "data-appendix": attrs.title }),
    } };
  },
  parseHTML() { return [{ tag: "div[data-appendix]" }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ["div", HTMLAttributes, node.attrs.title];
  },
  addNodeView() {
    return ({ node: initial, getPos, editor }) => {
      let node = initial;
      const dom = document.createElement("div");
      dom.className = "appendix-break";
      dom.contentEditable = "false";
      const title = document.createElement("input");
      title.className = "appendix-title";
      title.setAttribute("aria-label", "Appendix title");
      title.maxLength = 120;
      title.value = node.attrs.title;
      title.readOnly = !editor.isEditable;
      const note = document.createElement("small");
      note.className = "appendix-note";
      note.textContent = "Sections below are lettered A, B, C. Exports put the references before the appendix.";
      dom.append(title, note);
      title.addEventListener("change", () => {
        const position = getPos();
        const value = title.value.trim().slice(0, 120) || defaultAppendixTitle;
        title.value = value;
        if (typeof position !== "number" || value === node.attrs.title || !editor.isEditable) return;
        editor.view.dispatch(editor.state.tr.setNodeAttribute(position, "title", value));
      });
      title.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          if (event.key === "Escape") title.value = node.attrs.title;
          title.blur();
          editor.commands.focus();
        }
      });
      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false;
          node = next;
          if (globalThis.document.activeElement !== title) title.value = next.attrs.title;
          title.readOnly = !editor.isEditable;
          return true;
        },
        stopEvent: (event) => event.target === title,
        ignoreMutation: () => true,
      };
    };
  },
});

/** The body, then optionally the appendix and what follows it. */
// The cursor may rest between two blocks that hold no text, such as two tables, so text can be typed
// there. ProseMirror otherwise allows that only where its default block is a paragraph, and here the
// optional appendix comes first.
const ManuscriptDocument = Document.extend({ content: "block+ (appendix block*)?", allowGapCursor: true });

/** Superscript and subscript exclude each other, like in Word. */
export const Superscript = Mark.create({
  name: "superscript",
  excludes: "subscript",
  parseHTML() { return [{ tag: "sup" }, { style: "vertical-align", getAttrs: (value) => value === "super" && null }]; },
  renderHTML() { return ["sup", 0]; },
});

export const Subscript = Mark.create({
  name: "subscript",
  excludes: "superscript",
  parseHTML() { return [{ tag: "sub" }, { style: "vertical-align", getAttrs: (value) => value === "sub" && null }]; },
  renderHTML() { return ["sub", 0]; },
});

/** A colour as six hexadecimal digits, such as #c62828. Exports write it in Word and LaTeX as is. */
export const hexColor = z.string().regex(/^#[0-9a-f]{6}$/u);
/** Font sizes offered in points, like Word's size list. Body text is 11 pt in exports. */
export const fontSizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24] as const;

/** Text colour (schema v4). Rendered with the colour inline so copying to other apps keeps it. */
export const TextColor = Mark.create({
  name: "textColor",
  addAttributes() {
    return { color: {
      default: null,
      validate: validateWith(hexColor),
      parseHTML: (element) => element.getAttribute("data-text-color"),
      // A dark theme may lighten the colour on screen; pasted into another app, the plain colour applies.
      renderHTML: (attrs) => ({ "data-text-color": attrs.color, style: `--text-color: ${attrs.color}; color: var(--text-color-view, ${attrs.color})` }),
    } };
  },
  // Only SciDoc's own spans: colours pasted from web pages are dropped by paste cleanup.
  parseHTML() { return [{ tag: "span[data-text-color]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", HTMLAttributes, 0]; },
});

/** Font size in points (schema v4), relative to the 11 pt body text so the page matches the export. */
export const FontSize = Mark.create({
  name: "fontSize",
  addAttributes() {
    return { size: {
      default: null,
      validate: validateWith(z.number().refine((size) => (fontSizes as readonly number[]).includes(size))),
      parseHTML: (element) => Number(element.getAttribute("data-font-size")),
      renderHTML: (attrs) => ({ "data-font-size": attrs.size, style: `font-size: ${Number(attrs.size) / 11}em` }),
    } };
  },
  parseHTML() { return [{ tag: "span[data-font-size]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", HTMLAttributes, 0]; },
  addKeyboardShortcuts() {
    // Word's Grow Font and Shrink Font: Ctrl+Shift+> and Ctrl+Shift+<.
    const step = (direction: 1 | -1) => () => {
      const current = Number(this.editor.getAttributes(this.name).size) || 11;
      const sizes: readonly number[] = fontSizes;
      const next = direction > 0 ? sizes.find((size) => size > current) : [...sizes].reverse().find((size) => size < current);
      if (next === undefined) return true;
      return next === 11 ? this.editor.commands.unsetMark(this.name) : this.editor.commands.setMark(this.name, { size: next });
    };
    return { "Mod->": step(1), "Mod-<": step(-1) };
  },
});

/** The highlight colour of the shortcut and the selection menu: yellow, like a highlighter pen. */
export const defaultHighlight = "#fff176";

/** A coloured highlight behind text (schema v4). */
export const Highlight = Mark.create({
  name: "highlight",
  addAttributes() {
    return { color: {
      default: null,
      validate: validateWith(hexColor),
      parseHTML: (element) => element.getAttribute("data-highlight"),
      renderHTML: (attrs) => ({ "data-highlight": attrs.color, style: `background-color: ${attrs.color}` }),
    } };
  },
  parseHTML() { return [{ tag: "mark[data-highlight]" }]; },
  renderHTML({ HTMLAttributes }) { return ["mark", HTMLAttributes, 0]; },
  addKeyboardShortcuts() {
    return { "Mod-Shift-h": () => this.editor.commands.toggleMark(this.name, { color: defaultHighlight }) };
  },
});

/** Inline LaTeX math, such as p < 0.05 written between dollar signs. The client renders it with KaTeX. */
export const InlineMath = Node.create({
  name: "inlineMath",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return { latex: {
      default: "",
      validate: "string",
      parseHTML: (element) => element.getAttribute("data-inline-math") ?? element.textContent ?? "",
      renderHTML: (attrs) => ({ "data-inline-math": attrs.latex }),
    } };
  },
  parseHTML() { return [{ tag: "span[data-inline-math]" }]; },
  renderHTML({ node, HTMLAttributes }) { return ["span", HTMLAttributes, node.attrs.latex]; },
});

/**
 * A footnote anchored where it is inserted. Its text is edited in place and may hold citations,
 * cross-references, and inline math, but not another footnote.
 */
export const Footnote = Node.create({
  name: "footnote",
  group: "inline",
  inline: true,
  content: "(text | citation | crossReference | inlineMath | hardBreak)*",
  defining: true,
  isolating: true,
  parseHTML() { return [{ tag: "span[data-footnote]" }]; },
  renderHTML() { return ["span", { "data-footnote": "", class: "footnote" }, 0]; },
});

/** Thread IDs are generated by the client so the anchor can be placed before the server answers. */
export const commentThreadId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u);

/**
 * Anchors a comment thread to a range of text (schema v3). The thread itself lives in comments.json.
 * Different threads may overlap, so the mark does not exclude itself; exports ignore it.
 */
export const CommentAnchor = Mark.create({
  name: "comment",
  inclusive: false,
  // Pressing Enter at the end of commented text must not carry the comment into the new paragraph.
  keepOnSplit: false,
  excludes: "",
  spanning: true,
  addAttributes() {
    return { threadId: {
      default: null,
      validate: validateWith(commentThreadId),
      parseHTML: (element) => element.getAttribute("data-comment-thread"),
      renderHTML: (attrs) => ({ "data-comment-thread": attrs.threadId }),
    } };
  },
  parseHTML() { return [{ tag: "span[data-comment-thread]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", HTMLAttributes, 0]; },
});

const ScientificAttributes = Extension.create({
  name: "scientificAttributes",
  addGlobalAttributes() {
    return [{
      types: ["heading", "equation", "figure", "table"],
      attributes: {
        id: {
          default: null,
          validate: validateWith(targetId),
          parseHTML: (element) => element.getAttribute("data-target-id"),
          renderHTML: (attrs) => attrs.id === null ? {} : { "data-target-id": attrs.id },
        },
      },
    }, {
      types: ["table"],
      attributes: {
        caption: {
          default: "",
          validate: "string",
          parseHTML: (element) => element.getAttribute("data-caption") ?? "",
          renderHTML: (attrs) => attrs.caption ? { "data-caption": attrs.caption } : {},
        },
      },
    }];
  },
});

export const manuscriptExtensions = [
  StarterKit.configure({ document: false, heading: { levels: [1, 2, 3] } }),
  ManuscriptDocument,
  Appendix,
  TableKit,
  ScientificAttributes,
  Citation,
  CrossReference,
  Equation,
  Figure,
  Superscript,
  Subscript,
  InlineMath,
  Footnote,
  CommentAnchor,
  TextColor,
  FontSize,
  Highlight,
];

export const manuscriptSchema = getSchema(manuscriptExtensions);

export function manuscriptDocument(document: JSONContent) {
  return ProseMirrorNode.fromJSON(manuscriptSchema, document);
}

export const citationStyleSchema = z.enum([
  "apa", "vancouver", "american-medical-association", "ieee", "nature",
  "american-chemical-society", "elsevier-harvard", "chicago-author-date", "modern-language-association",
]);

/** BCP 47 language tag, such as en-US or pt-BR. Drives spellcheck and the exported document language. */
export const languageTag = z.string().regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u);
export const defaultLanguage = "en-US";
export const currentSchemaVersion = 5;

const metadataV1 = z.strictObject({
  title: z.string(),
  authors: z.array(z.string().min(1)),
  abstract: z.string(),
});

/** ORCID iDs are four groups of four digits; the last character may be X. */
export const orcidId = z.string().regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/u);

/** An author with the details journals ask for on the title page (schema v4). */
export const authorSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  /** Degrees or titles, such as "MD, PhD". */
  degrees: z.string().trim().max(100).optional(),
  email: z.email().max(254).optional(),
  orcid: orcidId.optional(),
  /** Affiliations in order; authors sharing an affiliation use the same text, so exports number it once. */
  affiliations: z.array(z.string().trim().min(1).max(300)).max(10),
  corresponding: z.boolean().optional(),
});
export type Author = z.infer<typeof authorSchema>;

/**
 * Reads authors as stored in a live draft: a JSON list of authors, or (from older drafts) one name per line.
 * Invalid entries are dropped rather than failing the whole draft.
 */
export function parseAuthors(value: string): Author[] {
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    try {
      const list = JSON.parse(trimmed);
      if (Array.isArray(list)) return list.flatMap((entry) => {
        const parsed = authorSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      });
    } catch { /* fall back to names */ }
  }
  return trimmed.split("\n").map((name) => name.trim()).filter(Boolean).map((name) => ({ name, affiliations: [] }));
}

/** An author's affiliation numbers in ascending order, such as "1,3". */
export function affiliationMarks(author: Author, numbers: Map<string, number>) {
  return author.affiliations.map((affiliation) => numbers.get(affiliation) ?? 0).sort((a, b) => a - b).join(",");
}

/** Numbers affiliations in order of first appearance, as on a journal title page. */
export function numberAffiliations(authors: Author[]) {
  const numbers = new Map<string, number>();
  for (const author of authors) {
    for (const affiliation of author.affiliations) if (!numbers.has(affiliation)) numbers.set(affiliation, numbers.size + 1);
  }
  return numbers;
}

const snapshot = z.strictObject({
  schemaVersion: z.literal(currentSchemaVersion),
  citationStyle: citationStyleSchema.optional(),
  metadata: metadataV1.extend({ language: languageTag, authors: z.array(authorSchema) }),
  document: z.custom<JSONContent>((value) => typeof value === "object" && value !== null),
  references: z.array(reference),
});

export type ManuscriptSnapshot = z.infer<typeof snapshot>;
export type CitationStyle = z.infer<typeof citationStyleSchema>;

export function newManuscript(): ManuscriptSnapshot {
  return {
    schemaVersion: currentSchemaVersion,
    metadata: { title: "", authors: [], abstract: "", language: defaultLanguage },
    document: { type: "doc", content: [{ type: "paragraph" }] },
    references: [],
  };
}

/**
 * Upgrades an older snapshot to the current schema, one version at a time.
 * - 1 → 2 only adds content; the metadata gains the default document language.
 * - 2 → 3 only adds the comment anchor mark, so a version 2 document is already valid.
 * - 3 → 4 adds text colour, font size, and highlight marks, and turns author names into authors with details.
 * - 4 → 5 only adds the appendix, so a version 4 document is already valid.
 */
export function migrateManuscript(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  let current = value as { schemaVersion?: unknown; metadata?: unknown };
  if (current.schemaVersion === 1) {
    // A window opened before an upgrade may still label its snapshot version 1 while sending a language.
    const metadata = metadataV1.extend({ language: languageTag.optional() }).parse(current.metadata);
    current = { ...current, schemaVersion: 2, metadata: { ...metadata, language: metadata.language ?? defaultLanguage } };
  }
  if (current.schemaVersion === 2) current = { ...current, schemaVersion: 3 };
  if (current.schemaVersion === 3) {
    // Version 4 turns each author name into an author with details. A window opened before the upgrade
    // may label a snapshot version 3 while already sending authors with details, so keep those as they are.
    const metadata = current.metadata as { authors?: unknown } | undefined;
    const authors = Array.isArray(metadata?.authors)
      ? metadata.authors.map((author) => typeof author === "string" ? { name: author, affiliations: [] } : author)
      : metadata?.authors;
    current = { ...current, schemaVersion: 4, metadata: { ...metadata, authors } };
  }
  if (current.schemaVersion === 4) current = { ...current, schemaVersion: 5 };
  return current;
}

export function readManuscript(value: unknown): ManuscriptSnapshot {
  const parsed = snapshot.parse(migrateManuscript(value));
  const document = manuscriptDocument(parsed.document);
  if (document.type !== manuscriptSchema.topNodeType) {
    throw new Error("A manuscript document must start with a doc node.");
  }
  document.check();
  if (new Set(parsed.references.map(({ id }) => id)).size !== parsed.references.length) {
    throw new Error("Bibliography entry IDs must be unique.");
  }
  return { ...parsed, document: document.toJSON() };
}
