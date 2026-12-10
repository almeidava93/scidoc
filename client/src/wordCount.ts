import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/** Words as word processors count them: "COVID-19", "don't" and "3.5" are one word each. */
export const countWords = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0;

export type WordCounts = {
  /** Body paragraphs, lists and quotes before the appendix: what journals limit. */
  main: number;
  /** Characters of the main text, without spaces. */
  mainCharacters: number;
  headings: number;
  tables: number;
  footnotes: number;
  equations: number;
  /** Everything after the appendix marker. */
  appendix: number;
  /** Every word in the editor; the title and abstract are kept apart from it. */
  total: number;
};

type Part = Exclude<keyof WordCounts, "mainCharacters" | "total">;

/**
 * A text block's own text, and the text of its footnotes apart. Citations, cross-references and maths
 * count as spaces, as journals leave out citations and the reference list.
 */
function blockText(block: ProseMirrorNode) {
  let text = "";
  let notes = "";
  block.forEach((child) => {
    if (child.isText) text += child.text;
    else if (child.type.name === "footnote") {
      notes += ` ${child.textContent}`;
      text += " ";
    } else text += " ";
  });
  return { text, notes };
}

/**
 * Counts the manuscript's words by part. The main text leaves out headings, tables, figure and table
 * captions, equations and code, footnotes, citations and the appendix; the abstract is not in the editor.
 */
export function wordCounts(doc: ProseMirrorNode): WordCounts {
  const counts: WordCounts = { main: 0, mainCharacters: 0, headings: 0, tables: 0, footnotes: 0, equations: 0, appendix: 0, total: 0 };
  const add = (part: Part, words: number) => {
    counts[part] += words;
    counts.total += words;
  };

  function visit(node: ProseMirrorNode, appendix: boolean) {
    if (node.type.name === "table") {
      add(appendix ? "appendix" : "tables", countWords(node.textBetween(0, node.content.size, " ", " ")));
      return;
    }
    if (node.isTextblock) {
      const { text, notes } = blockText(node);
      const name = node.type.name;
      const part: Part = appendix ? "appendix" : name === "heading" ? "headings" : name === "equation" || name === "codeBlock" ? "equations" : "main";
      add(part, countWords(text));
      add(appendix ? "appendix" : "footnotes", countWords(notes));
      if (part === "main") counts.mainCharacters += text.replace(/\s/gu, "").length;
      return;
    }
    node.forEach((child) => { visit(child, appendix); });
  }

  let appendix = false;
  doc.forEach((child) => {
    if (child.type.name === "appendix") {
      appendix = true;
      return;
    }
    visit(child, appendix);
  });
  return counts;
}
