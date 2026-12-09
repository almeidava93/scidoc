import { getSchema, type JSONContent, Mark, Node, Extension } from "@tiptap/core";
import { TableKit } from "@tiptap/extension-table";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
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
  StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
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
export const currentSchemaVersion = 3;

const metadataV1 = z.strictObject({
  title: z.string(),
  authors: z.array(z.string().min(1)),
  abstract: z.string(),
});

const snapshot = z.strictObject({
  schemaVersion: z.literal(currentSchemaVersion),
  citationStyle: citationStyleSchema.optional(),
  metadata: metadataV1.extend({ language: languageTag }),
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
