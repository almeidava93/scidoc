import { getSchema, type JSONContent, Node, Extension } from "@tiptap/core";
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
    return ["figure", { ...HTMLAttributes, "data-figure": JSON.stringify(data) },
      ["img", { class: "figure-asset", src: `/api/figures?path=${encodeURIComponent(data.asset)}`, alt: data.alt }],
      ["figcaption", data.caption],
    ];
  },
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
];

export const manuscriptSchema = getSchema(manuscriptExtensions);

export function manuscriptDocument(document: JSONContent) {
  return ProseMirrorNode.fromJSON(manuscriptSchema, document);
}

export const citationStyleSchema = z.enum([
  "apa", "vancouver", "american-medical-association", "ieee", "nature",
  "american-chemical-society", "elsevier-harvard", "chicago-author-date", "modern-language-association",
]);

const snapshot = z.strictObject({
  schemaVersion: z.literal(1),
  citationStyle: citationStyleSchema.optional(),
  metadata: z.strictObject({
    title: z.string(),
    authors: z.array(z.string().min(1)),
    abstract: z.string(),
  }),
  document: z.custom<JSONContent>((value) => typeof value === "object" && value !== null),
  references: z.array(reference),
});

export type ManuscriptSnapshot = z.infer<typeof snapshot>;
export type CitationStyle = z.infer<typeof citationStyleSchema>;

export function newManuscript(): ManuscriptSnapshot {
  return {
    schemaVersion: 1,
    metadata: { title: "", authors: [], abstract: "" },
    document: { type: "doc", content: [{ type: "paragraph" }] },
    references: [],
  };
}

export function readManuscript(value: unknown): ManuscriptSnapshot {
  const parsed = snapshot.parse(value);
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
