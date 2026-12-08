import { isDeepStrictEqual } from "node:util";
import type { Node } from "@tiptap/pm/model";
import { manuscriptDocument, type CitationItem, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { collectTargets } from "../shared/structure.ts";

type Section = { title: string; number: string; level: number; content: Node[] };

function sections(snapshot: ManuscriptSnapshot) {
  const doc = manuscriptDocument(snapshot.document);
  const targets = collectTargets(doc);
  const result = new Map<string, Section>();
  let section = { title: "Before the first section", number: "", level: 0, content: [] as Node[] };
  let headingIndex = 0;

  doc.forEach((block) => {
    if (block.type.name === "heading") {
      const target = targets.get(block.attrs.id);
      headingIndex++;
      section = {
        title: block.textContent || "Untitled section",
        number: target?.number ?? "",
        level: block.attrs.level,
        content: [block],
      };
      const key = `id:${block.attrs.id}`;
      result.set(block.attrs.id && !result.has(key) ? key : `heading:${headingIndex}`, section);
    } else {
      section.content.push(block);
      if (!headingIndex) result.set("preamble", section);
    }
  });
  return result;
}

function preview(section?: Section) {
  if (!section) return null;
  return {
    title: section.title,
    number: section.number,
    text: section.content.slice(section.level ? 1 : 0).map((block) => block.textBetween(0, block.content.size, "\n", (inline) => {
      switch (inline.type.name) {
        case "citation": return `[${(inline.attrs.items as CitationItem[]).map(({ referenceId, locator }) =>
          [referenceId, locator].filter(Boolean).join(", ")).join("; ")}]`;
        case "crossReference": return `[Link to ${inline.attrs.targetId}]`;
        case "figure": return `[Figure: ${inline.attrs.data.caption || inline.attrs.data.alt}]`;
        case "hardBreak": return "\n";
        default: return "";
      }
    }) || (block.type.name === "figure" ? `[Figure: ${block.attrs.data.caption || block.attrs.data.alt}]` : "")).join("\n\n"),
  };
}

export function compareManuscripts(version: ManuscriptSnapshot, saved: ManuscriptSnapshot) {
  const before = sections(version);
  const after = sections(saved);
  const changes = [...new Set([...after.keys(), ...before.keys()])].flatMap((id) => {
    const previous = before.get(id);
    const current = after.get(id);
    const moved = Boolean(previous && current && previous.number !== current.number);
    const edited = Boolean(previous && current && !isDeepStrictEqual(
      previous.content.map((block) => block.toJSON()), current.content.map((block) => block.toJSON()),
    ));
    if (previous && current && !moved && !edited) return [];
    return [{
      id,
      change: !previous ? "Added" : !current ? "Removed" : moved && edited ? "Moved and edited" : moved ? "Moved" : "Edited",
      before: preview(previous),
      after: preview(current),
    }];
  });
  return {
    changes,
    metadataChanged: !isDeepStrictEqual(version.metadata, saved.metadata),
    referencesChanged: !isDeepStrictEqual(version.references, saved.references),
    citationStyleChanged: (version.citationStyle ?? "apa") !== (saved.citationStyle ?? "apa"),
  };
}
